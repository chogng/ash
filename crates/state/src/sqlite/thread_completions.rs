use ash_protocol::ContentDigest;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::Turn;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use ash_thread_store::ThreadStoreError;
use sqlx::Row;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "thread-completions",
    &[Migration::sql(
        1,
        include_str!("../../migrations/thread-completions/0001_pending_completions.sql"),
    )],
);

/// An immutable delivery snapshot, retained until the application acknowledges its work.
/// It survives history rewrites and deletion without becoming another readable Thread model.
#[derive(Debug)]
pub struct ThreadCompletion {
    pub id: i64,
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn: Turn,
}

pub(super) async fn migrate(
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), ThreadStoreError> {
    MIGRATOR
        .run_async(connection)
        .await
        .map_err(ThreadStoreError::Storage)
}

pub(super) async fn stage(
    connection: &mut sqlx::SqliteConnection,
    session_id: &SessionId,
    thread_id: &ThreadId,
    sequence: u64,
    turn: &Turn,
) -> Result<(), ThreadStoreError> {
    let json = serde_json::to_string(turn).map_err(error)?;
    let digest = ContentDigest::sha256(json.as_bytes());
    sqlx::query(
        "INSERT OR IGNORE INTO pending_thread_completions
         (thread_id, sequence, session_id, turn_json, turn_digest) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(thread_id.as_str())
    .bind(super::connection::to_sql_integer(sequence).map_err(error)?)
    .bind(session_id.as_str())
    .bind(&json)
    .bind(digest.as_str())
    .execute(&mut *connection)
    .await
    .map_err(error)?;
    Ok(())
}

pub(super) async fn pending(
    connection: &mut sqlx::SqliteConnection,
    after_id: i64,
) -> Result<Vec<ThreadCompletion>, ThreadStoreError> {
    let rows = sqlx::query(
        "SELECT id, session_id, thread_id, turn_json, turn_digest
         FROM pending_thread_completions WHERE id > ?1 ORDER BY id LIMIT 64",
    )
    .bind(&after_id)
    .fetch_all(&mut *connection)
    .await
    .map(|rows| {
        rows.into_iter()
            .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                Ok((
                    row.try_get::<i64, _>(0)?,
                    row.try_get::<String, _>(1)?,
                    row.try_get::<String, _>(2)?,
                    row.try_get::<String, _>(3)?,
                    row.try_get::<String, _>(4)?,
                ))
            })
    })
    .map_err(error)?;
    rows.map(|row| {
        let (id, session, thread, json, digest) = row.map_err(error)?;
        if ContentDigest::sha256(json.as_bytes()).as_str() != digest {
            return Err(error("Thread completion snapshot digest mismatch"));
        }
        Ok(ThreadCompletion {
            id,
            session_id: SessionId::new(session).map_err(error)?,
            thread_id: ThreadId::new(thread).map_err(error)?,
            turn: serde_json::from_str(&json).map_err(error)?,
        })
    })
    .collect()
}

pub(super) async fn acknowledge(
    connection: &mut sqlx::SqliteConnection,
    id: i64,
) -> Result<(), ThreadStoreError> {
    sqlx::query("DELETE FROM pending_thread_completions WHERE id = ?1")
        .bind(&id)
        .execute(&mut *connection)
        .await
        .map_err(error)?;
    Ok(())
}

fn error(error: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Storage(error.to_string())
}

#[cfg(test)]
#[path = "thread_completions_tests.rs"]
mod tests;

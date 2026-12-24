use ash_sqlite::Database;
use ash_sqlite::SqliteDurability;
use async_utils::CancellationToken;
use protocol::SessionId;
use protocol::ThreadId;
use serde::Serialize;
use sqlx::Connection;
use std::path::Path;

const MAX_NOTE_BYTES: usize = 1_000_000;
const MAX_THREAD_BYTES: i64 = 8_000_000;

const MIGRATOR: ash_sqlite::Migrator<'_> = ash_sqlite::Migrator::new(
    "history-notes",
    &[ash_sqlite::Migration::sql(
        1,
        include_str!("../migrations/0001_history_notes.sql"),
    )],
);

#[derive(Serialize)]
pub struct Note {
    pub path: String,
    pub revision: i64,
    pub body: String,
}

/// Durable task notes isolated by Session and Thread, with optimistic write concurrency.
pub struct NotesStore {
    database: Database,
}
impl NotesStore {
    pub async fn open(path: &Path) -> Result<Self, String> {
        Self::from_database(Database::open(path, SqliteDurability::Durable).await?).await
    }
    pub async fn in_memory() -> Result<Self, String> {
        Self::from_database(Database::memory(SqliteDurability::Durable).await?).await
    }
    async fn from_database(database: Database) -> Result<Self, String> {
        database.migrate(&MIGRATOR).await?;
        Ok(Self { database })
    }
    pub async fn list(&self, session: &SessionId, thread: &ThreadId) -> Result<Vec<Note>, String> {
        let rows=sqlx::query_as::<_,(String,i64,String)>(
 "SELECT path, revision, body FROM task_notes WHERE session=?1 AND thread=?2 ORDER BY path")
 .bind(session.as_str()).bind(thread.as_str()).fetch_all(&mut *self.database.lock().await).await.map_err(|e|e.to_string())?;
        Ok(rows
            .into_iter()
            .map(|(path, revision, body)| Note {
                path,
                revision,
                body,
            })
            .collect())
    }
    pub async fn write(
        &self,
        session: &SessionId,
        thread: &ThreadId,
        path: &str,
        body: &str,
        expected_revision: i64,
        cancellation: &CancellationToken,
    ) -> Result<Note, String> {
        validate_path(path)?;
        if expected_revision < 0 {
            return Err("note revision must be non-negative".into());
        }
        if body.len() > MAX_NOTE_BYTES {
            return Err("note exceeds 1 MB".into());
        }
        cancellation.check().map_err(|e| e.reason().to_string())?;
        let mut db = self.database.lock().await;
        let mut tx = db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|e| e.to_string())?;
        let revision = sqlx::query_scalar::<_, i64>(
            "SELECT revision FROM task_notes WHERE session=?1 AND thread=?2 AND path=?3",
        )
        .bind(session.as_str())
        .bind(thread.as_str())
        .bind(path)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        if revision.unwrap_or(0) != expected_revision {
            return Err("note revision conflict; read the current note before writing".into());
        }
        let revision = expected_revision
            .checked_add(1)
            .filter(|revision| *revision > 0)
            .ok_or("note revision overflow")?;
        let (count, bytes) = sqlx::query_as::<_, (i64, i64)>(
            "SELECT COUNT(*), COALESCE(SUM(length(CAST(body AS BLOB))),0)  FROM task_notes
             WHERE session=?1 AND thread=?2 AND path != ?3",
        )
        .bind(session.as_str())
        .bind(thread.as_str())
        .bind(path)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        if count >= 128 || bytes + body.len() as i64 > MAX_THREAD_BYTES {
            return Err("task notes capacity exceeded".into());
        }
        cancellation.check().map_err(|e| e.reason().to_string())?;
        sqlx::query(
            "INSERT INTO task_notes VALUES (?1,?2,?3,?4,?5) ON CONFLICT(session,thread,path)
             DO UPDATE SET revision=excluded.revision,body=excluded.body",
        )
        .bind(session.as_str())
        .bind(thread.as_str())
        .bind(path)
        .bind(revision)
        .bind(body)
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        cancellation.check().map_err(|e| e.reason().to_string())?;
        tx.commit().await.map_err(|e| e.to_string())?;
        Ok(Note {
            path: path.into(),
            revision,
            body: body.into(),
        })
    }
    pub async fn delete_session(&self, session: &SessionId) -> Result<(), String> {
        sqlx::query("DELETE FROM task_notes WHERE session=?1")
            .bind(session.as_str())
            .execute(&mut *self.database.lock().await)
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}
fn validate_path(path: &str) -> Result<(), String> {
    if path.len() > 256
        || path.contains('\\')
        || path.chars().any(char::is_control)
        || path
            .split('/')
            .any(|part| part.is_empty() || matches!(part, "." | ".."))
    {
        return Err("note path must be a bounded relative virtual path".into());
    }
    Ok(())
}

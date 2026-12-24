use super::connection::from_sql_integer;
use super::connection::to_sql_integer;
use super::thread::storage_error;
use ash_environment_id::EnvironmentIdMap;
use ash_environment_id::EnvironmentIdPair;
use ash_environment_id::RegisteredEnvironmentId;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_thread_store::ThreadEventPage;
use ash_thread_store::ThreadStoreError;
use async_lock::Mutex;
use async_lock::MutexGuard;
use sqlx::Connection;
use sqlx::SqliteConnection;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::sqlite::SqliteSynchronous;
use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

/// One lazy SQLx connection per access mode. Schema creation and private
/// file permissions belong to the original database opener.
#[derive(Default)]
pub(super) struct ThreadQueries(Mutex<Option<SqliteConnection>>);
impl ThreadQueries {
    pub(super) async fn connection(
        &self,
        path: &Path,
    ) -> Result<MutexGuard<'_, Option<SqliteConnection>>, ThreadStoreError> {
        let mut slot = self.0.lock().await;
        if slot.is_none() {
            let options = SqliteConnectOptions::new()
                .filename(path)
                .create_if_missing(false)
                .foreign_keys(true)
                .busy_timeout(Duration::from_secs(5))
                .synchronous(SqliteSynchronous::Full);
            *slot = Some(
                SqliteConnection::connect_with(&options)
                    .await
                    .map_err(storage_error)?,
            );
        }
        Ok(slot)
    }

    pub(super) async fn load_range(
        &self,
        path: &Path,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ThreadEventPage, ThreadStoreError> {
        if !(1..=500).contains(&limit) {
            return Err(ThreadStoreError::InvalidBatch(
                "event range limit must be 1..500".into(),
            ));
        }

        let mut slot = self.connection(path).await?;
        let mut transaction = slot
            .as_mut()
            .expect("initialized connection")
            .begin()
            .await
            .map_err(storage_error)?;
        let current_sequence = sqlx::query_scalar::<_, i64>(
            "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
        )
        .bind(thread_id.as_str())
        .fetch_optional(&mut *transaction)
        .await
        .map_err(storage_error)?
        .map(from_sql_integer)
        .transpose()
        .map_err(ThreadStoreError::Storage)?
        .unwrap_or_default();
        if after > current_sequence {
            return Err(ThreadStoreError::InvalidBatch(
                "event cursor exceeds committed history".into(),
            ));
        }

        type EventRow = (i64, String, u32, String, String);
        let rows = sqlx::query_as::<_, EventRow>(
            "SELECT events.sequence, events.event_id, events.schema_version,
                    records.record_json, records.digest
                 FROM thread_events AS events
               JOIN history_records AS records ON records.digest = events.record_digest
                 WHERE events.thread_id = ?1 AND events.sequence > ?2
              ORDER BY events.sequence LIMIT ?3",
        )
        .bind(thread_id.as_str())
        .bind(to_sql_integer(after).map_err(ThreadStoreError::Storage)?)
        .bind(limit as i64)
        .fetch_all(&mut *transaction)
        .await
        .map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)?;
        drop(slot);
        let mut events = Vec::with_capacity(rows.len());
        for (sequence, event_id, schema_version, envelope, digest) in rows {
            let sequence = from_sql_integer(sequence).map_err(ThreadStoreError::Storage)?;
            let event = super::history::decode_record(&envelope, &digest)?;
            if sequence != after + events.len() as u64 + 1
                || event.sequence != sequence
                || event.event_id.0 != event_id
                || event.schema_version != schema_version
                || event.thread_id != *thread_id
                || event.event.thread_id() != thread_id
            {
                return Err(ThreadStoreError::Storage(
                    "Thread event range disagrees with its committed envelope".into(),
                ));
            }
            events.push(event);
        }
        if events.len() as u64 != (current_sequence - after).min(limit as u64) {
            return Err(ThreadStoreError::Storage(
                "Thread event range has a missing committed record".into(),
            ));
        }

        Ok(ThreadEventPage {
            events,
            current_sequence,
        })
    }

    pub(super) async fn environment_ids(
        &self,
        path: &Path,
        session: &SessionId,
        registered: &[RegisteredEnvironmentId],
    ) -> Result<Vec<EnvironmentIdPair>, ThreadStoreError> {
        let mut slot = self.connection(path).await?;
        let connection = slot.as_mut().expect("initialized connection");
        if let Some(ids) = read_ids(connection, session).await?
            && let Some(pairs) = registered.iter().map(|id| ids.lookup(id)).collect()
        {
            return Ok(pairs);
        }
        let mut tx = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let mut ids = read_ids(&mut tx, session).await?.unwrap_or_default();
        let pairs = registered
            .iter()
            .cloned()
            .map(|id| ids.get_or_assign(id))
            .collect();
        sqlx::query(
            "INSERT INTO session_environment_ids(session_id, mapping_json) VALUES (?1, ?2)
 ON CONFLICT(session_id) DO UPDATE SET mapping_json = excluded.mapping_json",
        )
        .bind(session.as_str())
        .bind(serde_json::to_string(&ids).map_err(storage_error)?)
        .execute(&mut *tx)
        .await
        .map_err(storage_error)?;
        tx.commit().await.map_err(storage_error)?;
        Ok(pairs)
    }

    pub(super) async fn disabled_mcp_servers(
        &self,
        path: &Path,
        session: &SessionId,
    ) -> Result<BTreeSet<String>, ThreadStoreError> {
        let mut slot = self.connection(path).await?;
        let rows = sqlx::query_scalar::<_, String>(
            "SELECT server_id FROM session_disabled_mcp_servers WHERE session_id = ?1",
        )
        .bind(session.as_str())
        .fetch_all(slot.as_mut().expect("initialized connection"))
        .await
        .map_err(storage_error)?;
        Ok(rows.into_iter().collect())
    }

    pub(super) async fn set_session_mcp_enabled(
        &self,
        path: &Path,
        session: &SessionId,
        server: &str,
        enabled: bool,
    ) -> Result<(), ThreadStoreError> {
        let mut slot = self.connection(path).await?;
        let query = if enabled {
            sqlx::query(
                "DELETE FROM session_disabled_mcp_servers WHERE session_id = ?1 AND server_id = ?2",
            )
        } else {
            sqlx::query(
                "INSERT INTO session_disabled_mcp_servers(session_id, server_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING",
            )
        };
        query
            .bind(session.as_str())
            .bind(server)
            .execute(slot.as_mut().expect("initialized connection"))
            .await
            .map_err(storage_error)?;
        Ok(())
    }
}
async fn read_ids(
    connection: &mut SqliteConnection,
    session: &SessionId,
) -> Result<Option<EnvironmentIdMap>, ThreadStoreError> {
    let json = sqlx::query_scalar::<_, Option<String>>(
        "SELECT ids.mapping_json FROM thread_catalog AS root
         LEFT JOIN session_environment_ids AS ids USING(session_id)
         WHERE root.thread_id = ?1 AND root.session_id = ?1",
    )
    .bind(session.as_str())
    .fetch_one(connection)
    .await
    .map_err(storage_error)?;
    json.map(|json| serde_json::from_str(&json).map_err(storage_error))
        .transpose()
}

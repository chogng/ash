//! Persistent Profile accounting. Only live appends and standalone responses incur usage.

use super::connection::from_sql_integer;
use super::connection::open;
use super::connection::to_sql_integer;
use super::thread_queries::ThreadQueries;
use ash_protocol::ModelUsageLabel;
use ash_protocol::ModelUsageSessionStatus;
use ash_protocol::SessionAccess;
use ash_protocol::SessionId;
use ash_usage_store::ModelUsageEvent;
use ash_usage_store::UsageStore;
use ash_usage_store::UsageStoreError;
use futures_lite::StreamExt;
use sqlx::Connection;
use sqlx::Row;
use std::path::Path;

/// Standalone Profile usage port on the shared state database.
pub struct SqliteUsageStore {
    connection: ash_sqlite::Database,
    writer: ThreadQueries,
    path: std::path::PathBuf,
}

impl SqliteUsageStore {
    pub async fn open(path: impl AsRef<Path>) -> Result<Self, UsageStoreError> {
        let path = std::path::absolute(path).map_err(storage_error)?;
        let db = open(&path).await.map_err(UsageStoreError)?;
        let mut connection = db.lock().await;
        migrate(&mut connection).await?;
        drop(connection);
        Ok(Self {
            connection: db,
            writer: ThreadQueries::default(),
            path,
        })
    }
}

pub(super) async fn migrate(
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), UsageStoreError> {
    ash_sqlite::Migrator::new(
        "thread-usage-index",
        &[ash_sqlite::Migration::sql(
            5,
            include_str!("../../migrations/thread-usage-index/0005_usage_labels.sql"),
        )],
    )
    .run_async(connection)
    .await
    .map_err(UsageStoreError)
}

fn storage_error(error: impl std::fmt::Display) -> UsageStoreError {
    UsageStoreError(error.to_string())
}

fn access_name(access: SessionAccess) -> &'static str {
    match access {
        SessionAccess::Profile => "profile",
        SessionAccess::Workspace => "workspace",
    }
}

pub(super) async fn track_session(
    connection: &mut sqlx::SqliteConnection,
    session: &ash_protocol::Session,
) -> Result<(), UsageStoreError> {
    let created = session
        .threads
        .iter()
        .find(|thread| thread.thread_id.as_str() == session.session_id.as_str())
        .or_else(|| session.threads.first())
        .ok_or_else(|| UsageStoreError("missing session root".into()))?
        .created_at_unix_ms;
    sqlx::query(
        "INSERT INTO profile_usage_labels(session_id, created_at_ms, archived) VALUES (?1, ?2, ?3)
         ON CONFLICT(session_id) DO UPDATE SET archived=excluded.archived
         WHERE archived <> excluded.archived",
    )
    .bind(session.session_id.as_str())
    .bind(to_sql_integer(created).map_err(storage_error)?)
    .bind(session.status == ash_protocol::SessionStatus::Archived)
    .execute(&mut *connection)
    .await
    .map_err(storage_error)?;
    Ok(())
}

pub(super) async fn forget_session(
    connection: &mut sqlx::SqliteConnection,
    session: &SessionId,
) -> Result<(), UsageStoreError> {
    sqlx::query(
        "UPDATE profile_usage_labels SET session_id = NULL, archived = 0,
         deleted_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE session_id = ?1",
    )
    .bind(session.as_str())
    .execute(&mut *connection)
    .await
    .map_err(storage_error)?;
    Ok(())
}

fn label(row: &sqlx::sqlite::SqliteRow, offset: usize) -> sqlx::Result<ModelUsageLabel> {
    let timestamp = |index, value| {
        u64::try_from(value).map_err(|_| {
            sqlx::Error::Decode(format!("invalid timestamp in column {index}: {value}").into())
        })
    };
    let deleted_at_unix_ms = row
        .try_get::<Option<i64>, _>(offset + 3)?
        .map(|value| timestamp(offset + 3, value))
        .transpose()?;
    let status = if deleted_at_unix_ms.is_some() {
        ModelUsageSessionStatus::Deleted
    } else if row.try_get::<bool, _>(offset + 2)? {
        ModelUsageSessionStatus::Archived
    } else {
        ModelUsageSessionStatus::Active
    };
    Ok(ModelUsageLabel {
        id: row.try_get(offset)?,
        created_at_unix_ms: timestamp(offset + 1, row.try_get(offset + 1)?)?,
        status,
        deleted_at_unix_ms,
    })
}

pub(super) async fn session_label(
    connection: &mut sqlx::SqliteConnection,
    session: &SessionId,
) -> Result<Option<ModelUsageLabel>, UsageStoreError> {
    sqlx::query(
        "SELECT id, created_at_ms, archived, deleted_at_ms FROM profile_usage_labels WHERE session_id = ?1",
    ).bind(session.as_str()).try_map(|row:sqlx::sqlite::SqliteRow| label(&row, 0)).fetch_optional(&mut *connection).await.map_err(storage_error)
}

pub(super) async fn clear(connection: &mut sqlx::SqliteConnection) -> Result<u64, UsageStoreError> {
    let mut tx = connection
        .begin_with("BEGIN IMMEDIATE")
        .await
        .map_err(storage_error)?;
    let removed = sqlx::query("DELETE FROM profile_model_usage")
        .execute(&mut *tx)
        .await
        .map(|result| result.rows_affected())
        .map_err(storage_error)?;
    sqlx::query("DELETE FROM profile_usage_labels WHERE session_id IS NULL")
        .execute(&mut *tx)
        .await
        .map_err(storage_error)?;
    tx.commit().await.map_err(storage_error)?;
    Ok(removed as u64)
}

pub(super) async fn record(
    writer: &ThreadQueries,
    path: &Path,
    access: SessionAccess,
    event: &ModelUsageEvent,
) -> Result<(), UsageStoreError> {
    let mut slot = writer.connection(path).await.map_err(storage_error)?;
    insert_event(
        None,
        slot.as_mut().expect("initialized connection"),
        access,
        event,
    )
    .await
}

/// Journal events resolve the live Session label inside their transaction.
/// Standalone calls may instead carry a previously captured label ID.
pub(super) async fn insert_event(
    session: Option<&SessionId>,
    connection: &mut sqlx::SqliteConnection,
    access: SessionAccess,
    event: &ModelUsageEvent,
) -> Result<(), UsageStoreError> {
    sqlx::query(
        "INSERT INTO profile_model_usage
         (completed_at_ms, access, purpose_json, provider, model, usage_json, label_id,
            invocation_id, reference_cost_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6,
         CASE WHEN ?7 IS NOT NULL THEN
         (SELECT id FROM profile_usage_labels WHERE session_id = ?7)
         ELSE (SELECT id FROM profile_usage_labels WHERE id = ?10) END, ?8, ?9)
         ON CONFLICT(invocation_id) DO NOTHING",
    )
    .bind(to_sql_integer(event.completed_at_ms).map_err(storage_error)?)
    .bind(access_name(access))
    .bind(serde_json::to_string(&event.purpose).map_err(storage_error)?)
    .bind(
        event
            .provider
            .as_ref()
            .map(ash_protocol::ProviderId::as_str),
    )
    .bind(event.model.as_ref().map(ash_protocol::ModelId::as_str))
    .bind(
        event
            .usage
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(storage_error)?,
    )
    .bind(session.map(SessionId::as_str))
    .bind(event.invocation_id.as_ref().map(|id| id.as_str()))
    .bind(
        event
            .reference_cost
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(storage_error)?,
    )
    .bind(event.label.as_ref().map(|label| label.id.as_str()))
    .execute(&mut *connection)
    .await
    .map_err(storage_error)?;
    Ok(())
}

#[async_trait::async_trait]
impl UsageStore for SqliteUsageStore {
    async fn session_label(
        &self,
        session: &SessionId,
    ) -> Result<Option<ModelUsageLabel>, UsageStoreError> {
        let mut connection = self.connection.lock().await;
        session_label(&mut connection, session).await
    }

    async fn clear_usage(&self) -> Result<u64, UsageStoreError> {
        let mut connection = self.connection.lock().await;
        clear(&mut connection).await
    }

    async fn record_usage(
        &self,
        access: SessionAccess,
        event: ModelUsageEvent,
    ) -> Result<(), UsageStoreError> {
        record(&self.writer, &self.path, access, &event).await
    }

    async fn visit_model_usage(
        &self,
        range: std::ops::Range<u64>,
        access: Option<SessionAccess>,
        visit: &mut (dyn FnMut(ModelUsageEvent) -> Result<(), UsageStoreError> + Send),
    ) -> Result<(), UsageStoreError> {
        let mut connection = self.connection.lock().await;
        visit_range(&mut connection, range, access, visit).await
    }
}

pub(super) async fn visit_range(
    connection: &mut sqlx::SqliteConnection,
    range: std::ops::Range<u64>,
    access: Option<SessionAccess>,
    visit: &mut (dyn FnMut(ModelUsageEvent) -> Result<(), UsageStoreError> + Send),
) -> Result<(), UsageStoreError> {
    let access = access.map(access_name);
    let mut rows = sqlx::query(
        "SELECT completed_at_ms, usage_json, provider, model, purpose_json,
                    invocation_id, reference_cost_json, l.id, l.created_at_ms, l.archived, l.deleted_at_ms
             FROM profile_model_usage u LEFT JOIN profile_usage_labels l ON l.id = u.label_id
             WHERE completed_at_ms >= ?1 AND completed_at_ms < ?2
             AND (?3 IS NULL OR access = ?3)",
    ).bind(to_sql_integer(range.start).map_err(storage_error)?).bind(to_sql_integer(range.end).map_err(storage_error)?).bind(&access).fetch(&mut *connection);
    while let Some(row) = rows.try_next().await.map_err(storage_error)? {
        let time =
            from_sql_integer(row.try_get(0).map_err(storage_error)?).map_err(storage_error)?;
        let json: Option<String> = row.try_get(1).map_err(storage_error)?;
        let usage = json
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(storage_error)?;
        visit(ModelUsageEvent {
            invocation_id: row
                .try_get::<Option<String>, _>(5)
                .map_err(storage_error)?
                .map(ash_protocol::ModelInvocationId::new)
                .transpose()
                .map_err(storage_error)?,
            reference_cost: row
                .try_get::<Option<String>, _>(6)
                .map_err(storage_error)?
                .map(|json| serde_json::from_str(&json))
                .transpose()
                .map_err(storage_error)?,
            label: if row
                .try_get::<Option<String>, _>(7)
                .map_err(storage_error)?
                .is_none()
            {
                None
            } else {
                Some(label(&row, 7).map_err(storage_error)?)
            },
            purpose: serde_json::from_str(&row.try_get::<String, _>(4).map_err(storage_error)?)
                .map_err(storage_error)?,
            completed_at_ms: time,
            provider: row
                .try_get::<Option<String>, _>(2)
                .map_err(storage_error)?
                .map(ash_protocol::ProviderId::new)
                .transpose()
                .map_err(storage_error)?,
            model: row
                .try_get::<Option<String>, _>(3)
                .map_err(storage_error)?
                .map(ash_protocol::ModelId::new)
                .transpose()
                .map_err(storage_error)?,
            usage,
        })?;
    }
    Ok(())
}

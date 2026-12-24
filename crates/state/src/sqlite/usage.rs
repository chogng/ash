//! Persistent Profile accounting. Only live appends and standalone responses incur usage.

use super::connection::from_sql_integer;
use super::connection::open;
use super::connection::to_sql_integer;
use ash_protocol::ModelUsageLabel;
use ash_protocol::ModelUsageSessionStatus;
use ash_protocol::SessionAccess;
use ash_protocol::SessionId;
use ash_usage_store::ModelUsageEvent;
use ash_usage_store::UsageStore;
use ash_usage_store::UsageStoreError;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::params;
use std::path::Path;
use std::sync::Mutex;

/// Standalone Profile usage port on the shared state database.
pub struct SqliteUsageStore {
    connection: Mutex<Connection>,
}

impl SqliteUsageStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, UsageStoreError> {
        let mut connection = open(path.as_ref()).map_err(UsageStoreError)?;
        migrate(&mut connection)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }
}

pub(super) fn migrate(connection: &mut Connection) -> Result<(), UsageStoreError> {
    ash_sqlite::Migrator::new(
        "thread-usage-index",
        &[ash_sqlite::Migration::sql(
            5,
            include_str!("../../migrations/thread-usage-index/0005_usage_labels.sql"),
        )],
    )
    .run(connection)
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

pub(super) fn track_session(
    connection: &Connection,
    session: &ash_protocol::Session,
) -> Result<(), UsageStoreError> {
    let created = session
        .threads
        .iter()
        .find(|thread| thread.thread_id.as_str() == session.session_id.as_str())
        .or_else(|| session.threads.first())
        .ok_or_else(|| UsageStoreError("missing session root".into()))?
        .created_at_unix_ms;
    connection.execute(
        "INSERT INTO profile_usage_labels(session_id, created_at_ms, archived) VALUES (?1, ?2, ?3)
         ON CONFLICT(session_id) DO UPDATE SET archived=excluded.archived
         WHERE archived <> excluded.archived",
        params![session.session_id.as_str(), to_sql_integer(created).map_err(storage_error)?, session.status == ash_protocol::SessionStatus::Archived],
    ).map_err(storage_error)?;
    Ok(())
}

pub(super) fn forget_session(
    connection: &Connection,
    session: &SessionId,
) -> Result<(), UsageStoreError> {
    connection
        .execute(
            "UPDATE profile_usage_labels SET session_id = NULL, archived = 0,
         deleted_at_ms = CAST(unixepoch('subsec') * 1000 AS INTEGER) WHERE session_id = ?1",
            [session.as_str()],
        )
        .map_err(storage_error)?;
    Ok(())
}

fn label(row: &rusqlite::Row<'_>, offset: usize) -> rusqlite::Result<ModelUsageLabel> {
    let timestamp = |index, value| {
        u64::try_from(value).map_err(|_| rusqlite::Error::IntegralValueOutOfRange(index, value))
    };
    let deleted_at_unix_ms = row
        .get::<_, Option<i64>>(offset + 3)?
        .map(|value| timestamp(offset + 3, value))
        .transpose()?;
    let status = if deleted_at_unix_ms.is_some() {
        ModelUsageSessionStatus::Deleted
    } else if row.get::<_, bool>(offset + 2)? {
        ModelUsageSessionStatus::Archived
    } else {
        ModelUsageSessionStatus::Active
    };
    Ok(ModelUsageLabel {
        id: row.get(offset)?,
        created_at_unix_ms: timestamp(offset + 1, row.get(offset + 1)?)?,
        status,
        deleted_at_unix_ms,
    })
}

pub(super) fn session_label(
    connection: &Connection,
    session: &SessionId,
) -> Result<Option<ModelUsageLabel>, UsageStoreError> {
    connection.query_row(
        "SELECT id, created_at_ms, archived, deleted_at_ms FROM profile_usage_labels WHERE session_id = ?1",
        [session.as_str()], |row| label(row, 0),
    ).optional().map_err(storage_error)
}

pub(super) fn clear(connection: &mut Connection) -> Result<u64, UsageStoreError> {
    let tx = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let removed = tx
        .execute("DELETE FROM profile_model_usage", [])
        .map_err(storage_error)?;
    tx.execute(
        "DELETE FROM profile_usage_labels WHERE session_id IS NULL",
        [],
    )
    .map_err(storage_error)?;
    tx.commit().map_err(storage_error)?;
    Ok(removed as u64)
}

/// Conversation appends reuse their transaction. Standalone calls commit a single row.
pub(super) fn insert(
    connection: &Connection,
    access: SessionAccess,
    event: &ModelUsageEvent,
) -> Result<(), UsageStoreError> {
    connection
        .execute(
            "INSERT INTO profile_model_usage
             (completed_at_ms, access, purpose_json, provider, model, usage_json, label_id, invocation_id, reference_cost_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6,
               (SELECT id FROM profile_usage_labels WHERE id = ?7), ?8, ?9)
             ON CONFLICT(invocation_id) DO NOTHING",
            params![
                to_sql_integer(event.completed_at_ms).map_err(storage_error)?,
                access_name(access),
                serde_json::to_string(&event.purpose).map_err(storage_error)?,
                event
                    .provider
                    .as_ref()
                    .map(ash_protocol::ProviderId::as_str),
                event.model.as_ref().map(ash_protocol::ModelId::as_str),
                event
                    .usage
                    .as_ref()
                    .map(serde_json::to_string)
                    .transpose()
                    .map_err(storage_error)?,
                event.label.as_ref().map(|label| &label.id),
                event.invocation_id.as_ref().map(|id| id.as_str()),
                event.reference_cost.as_ref().map(serde_json::to_string).transpose().map_err(storage_error)?,
            ],
        )
        .map_err(storage_error)?;
    Ok(())
}

impl UsageStore for SqliteUsageStore {
    fn session_label(
        &self,
        session: &SessionId,
    ) -> Result<Option<ModelUsageLabel>, UsageStoreError> {
        let connection = self.connection.lock().map_err(storage_error)?;
        session_label(&connection, session)
    }

    fn clear_usage(&self) -> Result<u64, UsageStoreError> {
        let mut connection = self.connection.lock().map_err(storage_error)?;
        clear(&mut connection)
    }

    fn record_usage(
        &self,
        access: SessionAccess,
        event: ModelUsageEvent,
    ) -> Result<(), UsageStoreError> {
        let connection = self.connection.lock().map_err(storage_error)?;
        insert(&connection, access, &event)
    }

    fn visit_model_usage(
        &self,
        range: std::ops::Range<u64>,
        access: Option<SessionAccess>,
        visit: &mut dyn FnMut(ModelUsageEvent) -> Result<(), UsageStoreError>,
    ) -> Result<(), UsageStoreError> {
        let connection = self.connection.lock().map_err(storage_error)?;
        visit_range(&connection, range, access, visit)
    }
}

pub(super) fn visit_range(
    connection: &Connection,
    range: std::ops::Range<u64>,
    access: Option<SessionAccess>,
    visit: &mut dyn FnMut(ModelUsageEvent) -> Result<(), UsageStoreError>,
) -> Result<(), UsageStoreError> {
    let mut statement = connection
        .prepare(
            "SELECT completed_at_ms, usage_json, provider, model, purpose_json,
                    invocation_id, reference_cost_json, l.id, l.created_at_ms, l.archived, l.deleted_at_ms
             FROM profile_model_usage u LEFT JOIN profile_usage_labels l ON l.id = u.label_id
             WHERE completed_at_ms >= ?1 AND completed_at_ms < ?2
             AND (?3 IS NULL OR access = ?3)",
        )
        .map_err(storage_error)?;
    let access = access.map(access_name);
    let mut rows = statement
        .query(params![
            to_sql_integer(range.start).map_err(storage_error)?,
            to_sql_integer(range.end).map_err(storage_error)?,
            access
        ])
        .map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        let time = from_sql_integer(row.get(0).map_err(storage_error)?).map_err(storage_error)?;
        let json: Option<String> = row.get(1).map_err(storage_error)?;
        let usage = json
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(storage_error)?;
        visit(ModelUsageEvent {
            invocation_id: row
                .get::<_, Option<String>>(5)
                .map_err(storage_error)?
                .map(ash_protocol::ModelInvocationId::new)
                .transpose()
                .map_err(storage_error)?,
            reference_cost: row
                .get::<_, Option<String>>(6)
                .map_err(storage_error)?
                .map(|json| serde_json::from_str(&json))
                .transpose()
                .map_err(storage_error)?,
            label: if matches!(
                row.get_ref(7).map_err(storage_error)?,
                rusqlite::types::ValueRef::Null
            ) {
                None
            } else {
                Some(label(row, 7).map_err(storage_error)?)
            },
            purpose: serde_json::from_str(&row.get::<_, String>(4).map_err(storage_error)?)
                .map_err(storage_error)?,
            completed_at_ms: time,
            provider: row
                .get::<_, Option<String>>(2)
                .map_err(storage_error)?
                .map(ash_protocol::ProviderId::new)
                .transpose()
                .map_err(storage_error)?,
            model: row
                .get::<_, Option<String>>(3)
                .map_err(storage_error)?
                .map(ash_protocol::ModelId::new)
                .transpose()
                .map_err(storage_error)?,
            usage,
        })?;
    }
    Ok(())
}

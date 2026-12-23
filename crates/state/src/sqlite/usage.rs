//! Persistent Profile accounting. Only live appends and standalone responses incur usage.

use super::connection::from_sql_integer;
use super::connection::open;
use super::connection::to_sql_integer;
use ash_protocol::SessionAccess;
use ash_usage_store::ModelUsageEvent;
use ash_usage_store::UsageStore;
use ash_usage_store::UsageStoreError;
use rusqlite::Connection;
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
        &[
            ash_sqlite::Migration::sql(
                1,
                include_str!("../../migrations/thread-usage-index/0001_model_usage.sql"),
            ),
            ash_sqlite::Migration::sql(
                2,
                include_str!("../../migrations/thread-usage-index/0002_model_identity.sql"),
            ),
            ash_sqlite::Migration::sql(
                3,
                include_str!("../../migrations/thread-usage-index/0003_background_usage.sql"),
            ),
            ash_sqlite::Migration::sql(
                4,
                include_str!("../../migrations/thread-usage-index/0004_profile_usage.sql"),
            ),
        ],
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

/// Conversation appends reuse their transaction. Standalone calls commit a single row.
pub(super) fn insert(
    connection: &Connection,
    access: SessionAccess,
    event: &ModelUsageEvent,
) -> Result<(), UsageStoreError> {
    connection
        .execute(
            "INSERT INTO profile_model_usage
             (completed_at_ms, access, purpose_json, provider, model, usage_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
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
            ],
        )
        .map_err(storage_error)?;
    Ok(())
}

impl UsageStore for SqliteUsageStore {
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
            "SELECT completed_at_ms, usage_json, provider, model, purpose_json
             FROM profile_model_usage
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

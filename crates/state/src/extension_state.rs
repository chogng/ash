use crate::SqliteDurability;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use serde_json::Value;
use sqlx::Connection;
use sqlx::Row;
use std::collections::BTreeMap;
use std::path::Path;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "extension_state",
    &[
        Migration::sql(
            1,
            include_str!("../migrations/extension_state/0001_extension_state.sql"),
        ),
        Migration::sql(
            2,
            include_str!("../migrations/extension_state/0002_remove_revision.sql"),
        ),
    ],
);

const MAX_KEYS: usize = 256;
const MAX_BYTES: usize = 256 * 1024;

#[derive(Debug)]
pub enum ExtensionStateError {
    Invalid,
    QuotaExceeded,
    Retired,
    Storage(String),
}
impl std::fmt::Display for ExtensionStateError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid => formatter.write_str("invalid extension state"),
            Self::QuotaExceeded => formatter.write_str("extension state quota exceeded"),
            Self::Retired => formatter.write_str("extension state access retired"),
            Self::Storage(detail) => write!(formatter, "extension state unavailable: {detail}"),
        }
    }
}
impl std::error::Error for ExtensionStateError {}

/// Profile-local state shared across extension instances, windows and backend processes.
/// SQLite is authoritative; the store does not retain a second copy of namespace values.
pub struct SqliteExtensionStateStore {
    connection: ash_sqlite::Database,
}

impl SqliteExtensionStateStore {
    pub async fn open(path: &Path) -> Result<Self, ExtensionStateError> {
        let db = ash_sqlite::Database::open(path, SqliteDurability::Durable)
            .await
            .map_err(ExtensionStateError::Storage)?;
        let mut connection = db.lock().await;
        MIGRATOR
            .run_async(&mut connection)
            .await
            .map_err(ExtensionStateError::Storage)?;
        drop(connection);
        Ok(Self { connection: db })
    }

    pub async fn get(
        &self,
        namespace: &str,
        key: &str,
    ) -> Result<Option<Value>, ExtensionStateError> {
        validate_address(namespace, key)?;
        let mut connection = self.connection.lock().await;
        Ok(read(&mut connection, namespace).await?.remove(key))
    }

    /// Update one key in the latest namespace under a write transaction. None deletes;
    /// Some(Null) stores JSON null. Check admission after the lock and before commit.
    pub async fn update(
        &self,
        namespace: &str,
        key: &str,
        value: Option<&Value>,
        admitted: impl Fn() -> bool,
    ) -> Result<(), ExtensionStateError> {
        validate_address(namespace, key)?;
        if let Some(value) = value {
            validate_value(value, 0)?;
        }
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage)?;
        if !admitted() {
            return Err(ExtensionStateError::Retired);
        }
        let mut values = read(&mut transaction, namespace).await?;
        match value {
            Some(value) => {
                values.insert(key.into(), value.clone());
            }
            None => {
                values.remove(key);
            }
        }
        let json = serde_json::to_string(&values).map_err(storage)?;
        if values.len() > MAX_KEYS || json.len() > MAX_BYTES {
            return Err(ExtensionStateError::QuotaExceeded);
        }
        sqlx::query(
                "INSERT INTO extension_state VALUES (?1, ?2) ON CONFLICT(namespace) DO UPDATE SET values_json=excluded.values_json",
            ).bind(&namespace).bind(&json).execute(&mut *transaction).await.map_err(storage)?;
        if !admitted() {
            return Err(ExtensionStateError::Retired);
        }
        transaction.commit().await.map_err(storage)?;
        Ok(())
    }
}

async fn read(
    connection: &mut sqlx::SqliteConnection,
    namespace: &str,
) -> Result<BTreeMap<String, Value>, ExtensionStateError> {
    let json: Option<String> =
        sqlx::query("SELECT values_json FROM extension_state WHERE namespace=?1")
            .bind(&namespace)
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
            .fetch_optional(&mut *connection)
            .await
            .map_err(storage)?;
    let Some(json) = json else {
        return Ok(BTreeMap::new());
    };
    if json.len() > MAX_BYTES {
        return Err(ExtensionStateError::QuotaExceeded);
    }
    let values: BTreeMap<String, Value> = serde_json::from_str(&json).map_err(storage)?;
    if values.len() > MAX_KEYS {
        return Err(ExtensionStateError::QuotaExceeded);
    }
    for (key, value) in &values {
        validate_address(namespace, key)?;
        validate_value(value, 0)?;
    }
    Ok(values)
}
fn validate_address(namespace: &str, key: &str) -> Result<(), ExtensionStateError> {
    if namespace.is_empty()
        || namespace.len() > 4096
        || namespace.chars().any(char::is_control)
        || key.is_empty()
        || key.len() > 1024
        || key.chars().any(char::is_control)
    {
        return Err(ExtensionStateError::Invalid);
    }
    Ok(())
}
fn validate_value(value: &Value, depth: usize) -> Result<(), ExtensionStateError> {
    if depth >= 64 && (value.is_array() || value.is_object()) {
        return Err(ExtensionStateError::Invalid);
    }
    match value {
        Value::Array(values) => {
            for value in values {
                validate_value(value, depth + 1)?;
            }
        }
        Value::Object(values) => {
            for value in values.values() {
                validate_value(value, depth + 1)?;
            }
        }
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
    Ok(())
}
fn storage(error: impl std::fmt::Display) -> ExtensionStateError {
    ExtensionStateError::Storage(error.to_string())
}

#[cfg(test)]
#[path = "extension_state_tests.rs"]
mod tests;

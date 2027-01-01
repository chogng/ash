pub mod archive;
mod writers;

use ash_sqlite::Database;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use ash_sqlite::SqliteDurability;
use sqlx::Connection;
use sqlx::Row;
use std::fmt;
use std::path::Path;
use std::path::PathBuf;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;
pub use writers::ArtifactWriter;
pub use writers::ArtifactWriters;
pub use writers::NativeLease;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "artifact-catalog",
    &[
        Migration::sql(1, include_str!("../migrations/0001_artifact_catalog.sql")),
        Migration::sql(
            2,
            "CREATE UNIQUE INDEX IF NOT EXISTS artifact_catalog_source ON artifact_catalog (
 client_id,provider_id,COALESCE(account_id,''),session_id,thread_id,item_id,part_id);",
        ),
    ],
);
pub const NATIVE_ARTIFACT_CLIENT: &str = "ash-native";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactSource {
    pub provider_id: String,
    pub account_id: Option<String>,
    pub session_id: String,
    pub thread_id: String,
    pub item_id: String,
    pub part_id: String,
}

/// A reference to content already saved by its file-service owner. Neither this
/// descriptor nor its source grants permission to read or write the resource.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactRegistration {
    pub id: String,
    pub resource: String,
    pub title: String,
    pub content_type: String,
    pub source: ArtifactSource,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArtifactRecord {
    pub file: ArtifactRegistration,
    /// Unix milliseconds assigned by the store on first registration.
    pub created_at: i64,
}

/// Retries preserve the first record, including its title and creation time.
pub enum ArtifactRegistrationOutcome {
    Created(ArtifactRecord),
    Existing(ArtifactRecord),
}

#[derive(Debug)]
pub enum ArtifactCatalogError {
    Invalid,
    Conflict,
    Storage(String),
}

impl fmt::Display for ArtifactCatalogError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid => formatter.write_str("invalid artifact registration"),
            Self::Conflict => formatter.write_str("artifact identity conflicts"),
            Self::Storage(detail) => formatter.write_str(detail),
        }
    }
}

impl std::error::Error for ArtifactCatalogError {}

/// Profile-wide durable references, isolated by the UI storage namespace.
/// After publication, only the file provider owns the document body.
pub struct SqliteArtifactCatalog {
    connection: Database,
    path: PathBuf,
}

impl SqliteArtifactCatalog {
    pub async fn open(path: &Path) -> Result<Self, ArtifactCatalogError> {
        let connection = Database::open(path, SqliteDurability::Durable)
            .await
            .map_err(ArtifactCatalogError::Storage)?;
        connection
            .migrate(&MIGRATOR)
            .await
            .map_err(ArtifactCatalogError::Storage)?;
        Ok(Self {
            connection,
            path: path.to_owned(),
        })
    }

    pub fn register(
        &self,
        client_id: &str,
        file: &ArtifactRegistration,
    ) -> Result<ArtifactRegistrationOutcome, ArtifactCatalogError> {
        ash_async_utils::block_on(self.register_async(client_id, file))
    }

    pub async fn register_async(
        &self,
        client_id: &str,
        file: &ArtifactRegistration,
    ) -> Result<ArtifactRegistrationOutcome, ArtifactCatalogError> {
        validate_client_id(client_id)?;
        if client_id == NATIVE_ARTIFACT_CLIENT {
            return Err(ArtifactCatalogError::Invalid);
        }
        self.register_reference(client_id, file).await
    }

    /// Registers an application's create-only native publication. External clients cannot
    /// select this namespace through `register`.
    pub fn register_native(
        &self,
        file: &ArtifactRegistration,
    ) -> Result<ArtifactRegistrationOutcome, ArtifactCatalogError> {
        if file.source.account_id.is_some() {
            return Err(ArtifactCatalogError::Invalid);
        }
        ash_async_utils::block_on(self.register_reference(NATIVE_ARTIFACT_CLIENT, file))
    }

    async fn register_reference(
        &self,
        client_id: &str,
        file: &ArtifactRegistration,
    ) -> Result<ArtifactRegistrationOutcome, ArtifactCatalogError> {
        validate_registration(file)?;
        let mut connection = self.connection.lock().await;
        // Separate store instances/processes share the same uniqueness and retry
        // decision; a Rust mutex alone cannot protect profile-wide registration.
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let source = &file.source;
        let created_at = unix_millis()?;
        let inserted = sqlx::query(
            "INSERT INTO artifact_catalog (client_id, id, resource, title, content_type,
                 provider_id, account_id, session_id, thread_id, item_id, part_id,
                 created_at)              VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                 ?11, ?12)              ON CONFLICT DO NOTHING",
        )
        .bind(client_id)
        .bind(&file.id)
        .bind(&file.resource)
        .bind(&file.title)
        .bind(&file.content_type)
        .bind(&source.provider_id)
        .bind(&source.account_id)
        .bind(&source.session_id)
        .bind(&source.thread_id)
        .bind(&source.item_id)
        .bind(&source.part_id)
        .bind(created_at)
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        if inserted.rows_affected() == 0 {
            let current = sqlx::query(
                "SELECT id, resource, title, content_type, provider_id, account_id,
                     session_id, thread_id, item_id, part_id, created_at
                     FROM artifact_catalog WHERE client_id = ?1 AND id = ?2",
            )
            .bind(client_id)
            .bind(&file.id)
            .try_map(read_record)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(storage_error)?;
            return match current {
                Some(current)
                    if current.file.resource == file.resource
                        && current.file.source == file.source =>
                {
                    Ok(ArtifactRegistrationOutcome::Existing(current))
                }
                _ => Err(ArtifactCatalogError::Conflict),
            };
        }
        transaction.commit().await.map_err(storage_error)?;
        Ok(ArtifactRegistrationOutcome::Created(ArtifactRecord {
            file: file.clone(),
            created_at,
        }))
    }

    /// The profile database is also used by domain-specific, one-way upgrade readers.
    pub fn database_path(&self) -> &Path {
        &self.path
    }

    pub fn native_resource(
        &self,
        id: &str,
    ) -> Result<Option<ArtifactRecord>, ArtifactCatalogError> {
        ash_async_utils::block_on(async {
            validate_file_id(id)?;
            let mut connection = self.connection.lock().await;
            sqlx::query(
                "SELECT id, resource, title, content_type, provider_id, account_id,
                 session_id, thread_id, item_id, part_id, created_at FROM artifact_catalog
                 WHERE client_id = ?1 AND id = ?2",
            )
            .bind(NATIVE_ARTIFACT_CLIENT)
            .bind(id)
            .try_map(read_record)
            .fetch_optional(&mut *connection)
            .await
            .map_err(storage_error)
        })
    }

    /// Hold the write transaction until the owner removes the file. A failed unlink
    /// keeps the catalog entry available for retry.
    pub fn remove_native(
        &self,
        session_id: &str,
        id: &str,
        remove: impl FnOnce(&ArtifactRegistration) -> Result<(), ArtifactCatalogError>,
    ) -> Result<bool, ArtifactCatalogError> {
        ash_async_utils::block_on(async {
            validate_file_id(id)?;
            let mut connection = self.connection.lock().await;
            let mut transaction = connection
                .begin_with("BEGIN IMMEDIATE")
                .await
                .map_err(storage_error)?;
            let record = sqlx::query(
                "SELECT id, resource, title, content_type, provider_id, account_id,
                 session_id, thread_id, item_id, part_id, created_at              FROM
                 artifact_catalog WHERE client_id = ?1 AND id = ?2 AND session_id = ?3
                 AND NOT EXISTS (SELECT 1 FROM artifact_catalog other WHERE other.resource =
                 artifact_catalog.resource                              AND (other.client_id
                 != ?1 OR other.id != ?2))",
            )
            .bind(NATIVE_ARTIFACT_CLIENT)
            .bind(id)
            .bind(session_id)
            .try_map(read_record)
            .fetch_optional(&mut *transaction)
            .await
            .map_err(storage_error)?;
            let Some(record) = record else {
                return Ok(false);
            };
            sqlx::query("DELETE FROM artifact_catalog WHERE client_id = ?1 AND id = ?2")
                .bind(NATIVE_ARTIFACT_CLIENT)
                .bind(id)
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            remove(&record.file)?;
            transaction.commit().await.map_err(storage_error)?;
            Ok(true)
        })
    }

    /// Returns native references and the current client's visible imports in one snapshot.
    /// The native namespace selects only native references.
    pub fn list(
        &self,
        client_id: &str,
        account_ids: &[String],
    ) -> Result<Vec<ArtifactRecord>, ArtifactCatalogError> {
        ash_async_utils::block_on(self.list_async(client_id, account_ids))
    }

    pub async fn list_async(
        &self,
        client_id: &str,
        account_ids: &[String],
    ) -> Result<Vec<ArtifactRecord>, ArtifactCatalogError> {
        validate_client_id(client_id)?;
        if account_ids.len() > 64 {
            return Err(ArtifactCatalogError::Invalid);
        }
        for account in account_ids {
            validate_text(account, 1024)?;
        }
        let accounts = serde_json::to_string(account_ids).map_err(storage_error)?;
        let mut connection = self.connection.lock().await;
        sqlx::query(
            "SELECT id, resource, title, content_type, provider_id, account_id,
                 session_id, thread_id, item_id, part_id, created_at FROM artifact_catalog
                 WHERE client_id = ?1 OR (                  client_id = ?2 AND (account_id
                 IS NULL OR account_id IN (SELECT value FROM json_each(?3)))
                 AND NOT EXISTS (                      SELECT 1 FROM artifact_catalog native
                 WHERE native.client_id = ?1 AND native.id = artifact_catalog.id
                 )              )              ORDER BY client_id = ?1 DESC, created_at
                 DESC, id",
        )
        .bind(NATIVE_ARTIFACT_CLIENT)
        .bind(client_id)
        .bind(accounts)
        .try_map(read_record)
        .fetch_all(&mut *connection)
        .await
        .map_err(storage_error)
    }
}

fn unix_millis() -> Result<i64, ArtifactCatalogError> {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(storage_error)?
            .as_millis(),
    )
    .map_err(storage_error)
}

fn validate_client_id(client_id: &str) -> Result<(), ArtifactCatalogError> {
    validate_text(client_id, 1024)
}

fn validate_file_id(id: &str) -> Result<(), ArtifactCatalogError> {
    if id.len() == 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        Ok(())
    } else {
        Err(ArtifactCatalogError::Invalid)
    }
}

fn validate_registration(file: &ArtifactRegistration) -> Result<(), ArtifactCatalogError> {
    validate_file_id(&file.id)?;
    validate_text(&file.resource, 16384)?;
    validate_text(&file.title, 4096)?;
    validate_text(&file.content_type, 256)?;
    validate_text(&file.source.provider_id, 256)?;
    if let Some(account_id) = &file.source.account_id {
        validate_text(account_id, 1024)?;
    }
    for value in [
        &file.source.session_id,
        &file.source.thread_id,
        &file.source.item_id,
        &file.source.part_id,
    ] {
        validate_text(value, 8192)?;
    }
    Ok(())
}

fn validate_text(value: &str, maximum_bytes: usize) -> Result<(), ArtifactCatalogError> {
    if value.trim().is_empty() || value.len() > maximum_bytes || value.chars().any(char::is_control)
    {
        return Err(ArtifactCatalogError::Invalid);
    }
    Ok(())
}

fn read_record(row: sqlx::sqlite::SqliteRow) -> Result<ArtifactRecord, sqlx::Error> {
    Ok(ArtifactRecord {
        file: ArtifactRegistration {
            id: row.try_get(0)?,
            resource: row.try_get(1)?,
            title: row.try_get(2)?,
            content_type: row.try_get(3)?,
            source: ArtifactSource {
                provider_id: row.try_get(4)?,
                account_id: row.try_get(5)?,
                session_id: row.try_get(6)?,
                thread_id: row.try_get(7)?,
                item_id: row.try_get(8)?,
                part_id: row.try_get(9)?,
            },
        },
        created_at: row.try_get(10)?,
    })
}

fn storage_error(error: impl fmt::Display) -> ArtifactCatalogError {
    ArtifactCatalogError::Storage(error.to_string())
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

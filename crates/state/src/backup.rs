use crate::SqliteDurability;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use futures_lite::StreamExt;
use serde::Deserialize;
use serde::Serialize;
use sqlx::Connection;
use sqlx::Row;
use std::fmt;
use std::path::Path;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "backups",
    &[
        Migration::sql(1, include_str!("../migrations/backups/0001_backups.sql")),
        Migration::sql(
            2,
            include_str!("../migrations/backups/0002_backup_types.sql"),
        ),
    ],
);

/// Reopening information independent of a product's windows or editor objects.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupWorkspace {
    pub id: String,
    pub folders: Vec<String>,
    pub configuration: Option<String>,
    pub remote_authority: Option<String>,
}

/// The format owner interprets content; State never constructs an editor or a draft.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BackupContent {
    pub resource: String,
    pub type_id: Option<String>,
    pub format: String,
    pub content: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BackupRecord {
    pub content: BackupContent,
    pub revision: String,
    pub updated_at: i64,
}

/// Resource-ordered recovery pages bound content allocation independently of workspace size.
pub struct BackupPage {
    pub backups: Vec<BackupRecord>,
    pub next_resource: Option<String>,
    pub next_type_id: Option<String>,
}

#[derive(Debug)]
pub enum BackupError {
    Invalid,
    Conflict,
    Storage(String),
}

impl fmt::Display for BackupError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid => formatter.write_str("invalid backup"),
            Self::Conflict => formatter.write_str("backup revision changed"),
            Self::Storage(detail) => formatter.write_str(detail),
        }
    }
}

impl std::error::Error for BackupError {}

/// Durable recovery content shared by all product connections in a profile.
/// Client namespaces separate incompatible recovery flows; revisions protect concurrent writers.
pub struct SqliteBackupStore {
    connection: ash_sqlite::Database,
}

impl SqliteBackupStore {
    pub async fn open(path: &Path) -> Result<Self, BackupError> {
        let db = ash_sqlite::Database::open(path, SqliteDurability::Durable)
            .await
            .map_err(BackupError::Storage)?;
        let mut connection = db.lock().await;
        MIGRATOR
            .run_async(&mut connection)
            .await
            .map_err(BackupError::Storage)?;
        drop(connection);
        Ok(Self { connection: db })
    }

    /// Recovery belongs to the resource across all windows of this client.
    pub async fn has_resource(&self, client_id: &str, resource: &str) -> Result<bool, BackupError> {
        validate_id(client_id)?;
        let mut connection = self.connection.lock().await;
        sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM backup_contents WHERE client_id = ?1 AND resource = ?2)",
        )
        .bind(client_id)
        .bind(resource)
        .fetch_one(&mut *connection)
        .await
        .map_err(storage_error)
    }

    pub async fn workspaces(&self, client_id: &str) -> Result<Vec<BackupWorkspace>, BackupError> {
        validate_id(client_id)?;
        let mut connection = self.connection.lock().await;

        let rows = sqlx::query(
            "SELECT descriptor FROM backup_workspaces w WHERE client_id = ?1
            AND EXISTS (SELECT 1 FROM backup_contents b WHERE b.client_id = w.client_id AND b.workspace_id = w.workspace_id)
            ORDER BY workspace_id",
        ).bind(&client_id).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow|  row.try_get::<String,_>(0)))
            .map_err(storage_error)?;
        rows.map(|row| serde_json::from_str(&row.map_err(storage_error)?).map_err(storage_error))
            .collect()
    }

    pub async fn list(
        &self,
        client_id: &str,
        workspace_id: &str,
    ) -> Result<Vec<BackupRecord>, BackupError> {
        // Legacy callers cannot follow pages. Fail explicitly rather than truncating recovery
        // or producing a response that cannot fit after JSON escaping.
        let page = self
            .list_page(client_id, workspace_id, None, None, 50 * 1024 * 1024)
            .await?;
        if page.next_resource.is_some() {
            return Err(BackupError::Storage(
                "backup list requires pagination".into(),
            ));
        }
        let mut backups = page.backups;
        backups.sort_by(|left, right| {
            (left.updated_at, &left.content.resource)
                .cmp(&(right.updated_at, &right.content.resource))
        });
        Ok(backups)
    }

    /// Reads one resource within the caller's recovery namespace.
    pub async fn read(
        &self,
        client_id: &str,
        workspace_id: &str,
        resource: &str,
        type_id: Option<&str>,
    ) -> Result<Option<BackupRecord>, BackupError> {
        validate_id(client_id)?;
        validate_id(workspace_id)?;
        validate_id(resource)?;
        let mut connection = self.connection.lock().await;
        if let Some(type_id) = type_id {
            return lookup_record(
                &mut connection,
                client_id,
                workspace_id,
                resource,
                typed_key(Some(type_id).filter(|value| !value.is_empty()))?,
            )
            .await;
        }
        sqlx::query(
            "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents
             WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3
             ORDER BY updated_at DESC, type_id LIMIT 1",
        )
        .bind(&client_id)
        .bind(&workspace_id)
        .bind(&resource)
        .try_map(|row: sqlx::sqlite::SqliteRow| read_record(&row))
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)
    }

    pub async fn list_page(
        &self,
        client_id: &str,
        workspace_id: &str,
        after_resource: Option<&str>,
        after_type_id: Option<&str>,
        maximum_bytes: usize,
    ) -> Result<BackupPage, BackupError> {
        validate_id(client_id)?;
        validate_id(workspace_id)?;
        if let Some(resource) = after_resource {
            validate_id(resource)?;
        }
        if let Some(type_id) = after_type_id {
            if after_resource.is_none() {
                return Err(BackupError::Invalid);
            }
            typed_key(Some(type_id).filter(|value| !value.is_empty()))?;
        }
        if maximum_bytes < 8 * 1024 * 1024 || maximum_bytes > 50 * 1024 * 1024 {
            return Err(BackupError::Invalid);
        }
        let mut connection = self.connection.lock().await;

        let mut rows = sqlx::query(
            "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents
            WHERE client_id = ?1 AND workspace_id = ?2
            AND (?3 IS NULL OR resource > ?3 OR (resource = ?3 AND ?4 IS NOT NULL AND type_id > ?4))
            ORDER BY resource, type_id",
        )
        .bind(&client_id)
        .bind(&workspace_id)
        .bind(&after_resource)
        .bind(&after_type_id)
        .fetch(&mut *connection);
        let mut backups = Vec::new();
        let mut bytes = 0;
        while let Some(row) = rows.try_next().await.map_err(storage_error)? {
            let record = read_record(&row).map_err(storage_error)?;
            let size = record.content.content.len()
                + record.content.resource.len()
                + record.content.type_id.as_ref().map_or(0, String::len)
                + record.content.format.len()
                + record.revision.len()
                + 128;
            if !backups.is_empty() && bytes + size > maximum_bytes {
                return Ok(BackupPage {
                    next_resource: backups
                        .last()
                        .map(|record: &BackupRecord| record.content.resource.clone()),
                    next_type_id: backups
                        .last()
                        .map(|record| record.content.type_id.clone().unwrap_or_default()),
                    backups,
                });
            }
            bytes += size;
            backups.push(record);
        }
        Ok(BackupPage {
            backups,
            next_resource: None,
            next_type_id: None,
        })
    }

    /// None creates a record; updates must name the exact previously observed revision.
    pub async fn write(
        &self,
        client_id: &str,
        workspace: &BackupWorkspace,
        content: &BackupContent,
        expected_revision: Option<&str>,
    ) -> Result<BackupRecord, BackupError> {
        validate_id(client_id)?;
        validate_id(&workspace.id)?;
        validate_id(&content.resource)?;
        validate_id(&content.format)?;
        let type_id = typed_key(content.type_id.as_deref())?;
        for value in workspace
            .folders
            .iter()
            .chain(workspace.configuration.iter())
            .chain(workspace.remote_authority.iter())
        {
            validate_id(value)?;
        }
        if content.content.len() > 8 * 1024 * 1024 || workspace.folders.len() > 256 {
            return Err(BackupError::Invalid);
        }
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let current = lookup_record(
            &mut transaction,
            client_id,
            &workspace.id,
            &content.resource,
            type_id,
        )
        .await?;
        // A lost write response can be reconciled without overwriting different recovery content.
        if let Some(current) = &current
            && current.content == *content
        {
            return Ok(current.clone());
        }
        if current.as_ref().map(|record| record.revision.as_str()) != expected_revision {
            return Err(BackupError::Conflict);
        }
        let mut bytes = [0u8; 16];
        getrandom::getrandom(&mut bytes).map_err(storage_error)?;
        let revision = bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        let updated_at = i64::try_from(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(storage_error)?
                .as_millis(),
        )
        .map_err(storage_error)?;
        let descriptor = serde_json::to_string(workspace).map_err(storage_error)?;
        sqlx::query(
            "INSERT INTO backup_workspaces VALUES (?1, ?2, ?3)
            ON CONFLICT(client_id, workspace_id) DO UPDATE SET descriptor = excluded.descriptor",
        )
        .bind(&client_id)
        .bind(&workspace.id)
        .bind(&descriptor)
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        sqlx::query(
            "INSERT INTO backup_contents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            ON CONFLICT(client_id, workspace_id, resource, type_id) DO UPDATE SET
            format = excluded.format, content = excluded.content, revision = excluded.revision, updated_at = excluded.updated_at",
        ).bind(&client_id).bind(&workspace.id).bind(&content.resource).bind(&type_id).bind(&content.format).bind(&content.content).bind(&revision).bind(&updated_at).execute(&mut *transaction).await.map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(BackupRecord {
            content: content.clone(),
            revision,
            updated_at,
        })
    }

    /// Moves only observed records, atomically validating both scopes against
    /// concurrent writers. Returning only revisions keeps responses bounded by
    /// metadata size even when recovery content requires many read pages.
    pub async fn move_records(
        &self,
        client_id: &str,
        source_workspace_id: &str,
        workspace: &BackupWorkspace,
        expected: &[(String, Option<String>, String)],
    ) -> Result<Vec<(String, Option<String>, String)>, BackupError> {
        validate_id(client_id)?;
        validate_id(source_workspace_id)?;
        validate_id(&workspace.id)?;
        if source_workspace_id == workspace.id || workspace.folders.len() > 256 {
            return Err(BackupError::Invalid);
        }
        for value in workspace
            .folders
            .iter()
            .chain(workspace.configuration.iter())
            .chain(workspace.remote_authority.iter())
        {
            validate_id(value)?;
        }
        let mut resources = std::collections::BTreeSet::new();
        for (resource, type_id, revision) in expected {
            validate_id(resource)?;
            validate_id(revision)?;
            if !resources.insert((resource, typed_key(type_id.as_deref())?)) {
                return Err(BackupError::Invalid);
            }
        }
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let descriptor = serde_json::to_string(workspace).map_err(storage_error)?;
        if !expected.is_empty() {
            sqlx::query(
                "INSERT INTO backup_workspaces VALUES (?1, ?2, ?3) ON CONFLICT(client_id, workspace_id) DO UPDATE SET descriptor = excluded.descriptor",
            ).bind(&client_id).bind(&workspace.id).bind(&descriptor).execute(&mut *transaction).await.map_err(storage_error)?;
        }
        let mut moved = Vec::with_capacity(expected.len());
        for (resource, type_id, revision) in expected {
            let key = type_id.as_deref().unwrap_or_default();
            let source = sqlx::query(
                "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
            ).bind(&client_id).bind(&source_workspace_id).bind(&resource).bind(&key).try_map(|row:sqlx::sqlite::SqliteRow|read_record(&row)).fetch_optional(&mut *transaction).await.map_err(storage_error)?.ok_or(BackupError::Conflict)?;
            if &source.revision != revision {
                return Err(BackupError::Conflict);
            }
            let target = sqlx::query(
                "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
            ).bind(&client_id).bind(&workspace.id).bind(&resource).bind(&key).try_map(|row:sqlx::sqlite::SqliteRow|read_record(&row)).fetch_optional(&mut *transaction).await.map_err(storage_error)?;
            let target_revision = if let Some(target) = target {
                if target.content != source.content {
                    return Err(BackupError::Conflict);
                }
                target.revision
            } else {
                sqlx::query("INSERT INTO backup_contents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
                    .bind(&client_id)
                    .bind(&workspace.id)
                    .bind(&source.content.resource)
                    .bind(&key)
                    .bind(&source.content.format)
                    .bind(&source.content.content)
                    .bind(&source.revision)
                    .bind(&source.updated_at)
                    .execute(&mut *transaction)
                    .await
                    .map_err(storage_error)?;
                source.revision
            };
            sqlx::query(
                "DELETE FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
            ).bind(&client_id).bind(&source_workspace_id).bind(&resource).bind(&key).execute(&mut *transaction).await.map_err(storage_error)?;
            moved.push((resource.clone(), type_id.clone(), target_revision));
        }
        sqlx::query(
            "DELETE FROM backup_workspaces WHERE client_id = ?1 AND workspace_id = ?2 AND NOT EXISTS (SELECT 1 FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2)",
        ).bind(&client_id).bind(&source_workspace_id).execute(&mut *transaction).await.map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(moved)
    }

    /// Removing a saved or reverted copy cannot discard a newer writer's recovery record.
    pub async fn discard(
        &self,
        client_id: &str,
        workspace_id: &str,
        resource: &str,
        type_id: Option<&str>,
        expected_revision: &str,
    ) -> Result<(), BackupError> {
        validate_id(client_id)?;
        validate_id(workspace_id)?;
        validate_id(resource)?;
        validate_id(expected_revision)?;
        let type_id = typed_key(type_id)?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let current: Option<String> = sqlx::query(
            "SELECT revision FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
        ).bind(&client_id).bind(&workspace_id).bind(&resource).bind(&type_id).try_map(|row:sqlx::sqlite::SqliteRow| row.try_get(0)).fetch_optional(&mut *transaction).await.map_err(storage_error)?;
        if let Some(current) = current
            && current != expected_revision
        {
            return Err(BackupError::Conflict);
        }
        sqlx::query(
            "DELETE FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
        ).bind(&client_id).bind(&workspace_id).bind(&resource).bind(&type_id).execute(&mut *transaction).await.map_err(storage_error)?;
        sqlx::query(
            "DELETE FROM backup_workspaces WHERE client_id = ?1 AND workspace_id = ?2
            AND NOT EXISTS (SELECT 1 FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2)",
        ).bind(&client_id).bind(&workspace_id).execute(&mut *transaction).await.map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)
    }
}

fn validate_id(value: &str) -> Result<(), BackupError> {
    if value.trim().is_empty() || value.len() > 8192 || value.contains('\0') {
        return Err(BackupError::Invalid);
    }
    Ok(())
}

fn typed_key(type_id: Option<&str>) -> Result<&str, BackupError> {
    if let Some(type_id) = type_id {
        validate_id(type_id)?;
    }
    Ok(type_id.unwrap_or_default())
}

async fn lookup_record(
    connection: &mut sqlx::SqliteConnection,
    client_id: &str,
    workspace_id: &str,
    resource: &str,
    type_id: &str,
) -> Result<Option<BackupRecord>, BackupError> {
    sqlx::query(
        "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents
            WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
    )
    .bind(&client_id)
    .bind(&workspace_id)
    .bind(&resource)
    .bind(&type_id)
    .try_map(|row: sqlx::sqlite::SqliteRow| read_record(&row))
    .fetch_optional(&mut *connection)
    .await
    .map_err(storage_error)
}

fn read_record(row: &sqlx::sqlite::SqliteRow) -> sqlx::Result<BackupRecord> {
    let type_id: String = row.try_get(5)?;
    Ok(BackupRecord {
        content: BackupContent {
            type_id: (!type_id.is_empty()).then_some(type_id),
            resource: row.try_get(0)?,
            format: row.try_get(1)?,
            content: row.try_get(2)?,
        },
        revision: row.try_get(3)?,
        updated_at: row.try_get(4)?,
    })
}

fn storage_error(error: impl fmt::Display) -> BackupError {
    BackupError::Storage(error.to_string())
}

#[cfg(test)]
#[path = "backup_tests.rs"]
mod tests;

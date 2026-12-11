use crate::SqliteDurability;
use crate::open_sqlite_database;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::TransactionBehavior;
use rusqlite::params;
use serde::Deserialize;
use serde::Serialize;
use std::fmt;
use std::path::Path;
use std::sync::Mutex;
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
    connection: Mutex<Connection>,
}

impl SqliteBackupStore {
    pub fn open(path: &Path) -> Result<Self, BackupError> {
        let mut connection =
            open_sqlite_database(path, SqliteDurability::Durable).map_err(BackupError::Storage)?;
        MIGRATOR
            .run(&mut connection)
            .map_err(BackupError::Storage)?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn workspaces(&self, client_id: &str) -> Result<Vec<BackupWorkspace>, BackupError> {
        validate_id(client_id)?;
        let connection = self.connection.lock().map_err(storage_error)?;
        let mut statement = connection.prepare(
            "SELECT descriptor FROM backup_workspaces w WHERE client_id = ?1
            AND EXISTS (SELECT 1 FROM backup_contents b WHERE b.client_id = w.client_id AND b.workspace_id = w.workspace_id)
            ORDER BY workspace_id",
        ).map_err(storage_error)?;
        let rows = statement
            .query_map([client_id], |row| row.get::<_, String>(0))
            .map_err(storage_error)?;
        rows.map(|row| serde_json::from_str(&row.map_err(storage_error)?).map_err(storage_error))
            .collect()
    }

    pub fn list(
        &self,
        client_id: &str,
        workspace_id: &str,
    ) -> Result<Vec<BackupRecord>, BackupError> {
        // Legacy callers cannot follow pages. Fail explicitly rather than truncating recovery
        // or producing a response that cannot fit after JSON escaping.
        let page = self.list_page(client_id, workspace_id, None, None, 50 * 1024 * 1024)?;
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
    pub fn read(
        &self,
        client_id: &str,
        workspace_id: &str,
        resource: &str,
        type_id: Option<&str>,
    ) -> Result<Option<BackupRecord>, BackupError> {
        validate_id(client_id)?;
        validate_id(workspace_id)?;
        validate_id(resource)?;
        let connection = self.connection.lock().map_err(storage_error)?;
        if let Some(type_id) = type_id {
            return lookup_record(
                &connection,
                client_id,
                workspace_id,
                resource,
                typed_key(Some(type_id).filter(|value| !value.is_empty()))?,
            );
        }
        connection.query_row(
            "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents
             WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3
             ORDER BY updated_at DESC, type_id LIMIT 1",
            params![client_id, workspace_id, resource], read_record
        ).optional().map_err(storage_error)
    }

    pub fn list_page(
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
        let connection = self.connection.lock().map_err(storage_error)?;
        let mut statement = connection
            .prepare(
                "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents
            WHERE client_id = ?1 AND workspace_id = ?2
            AND (?3 IS NULL OR resource > ?3 OR (resource = ?3 AND ?4 IS NOT NULL AND type_id > ?4))
            ORDER BY resource, type_id",
            )
            .map_err(storage_error)?;
        let rows = statement
            .query_map(
                params![client_id, workspace_id, after_resource, after_type_id],
                read_record,
            )
            .map_err(storage_error)?;
        let mut backups = Vec::new();
        let mut bytes = 0;
        for row in rows {
            let record = row.map_err(storage_error)?;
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
    pub fn write(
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
        let mut connection = self.connection.lock().map_err(storage_error)?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let current = lookup_record(
            &transaction,
            client_id,
            &workspace.id,
            &content.resource,
            type_id,
        )?;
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
        transaction
            .execute(
                "INSERT INTO backup_workspaces VALUES (?1, ?2, ?3)
            ON CONFLICT(client_id, workspace_id) DO UPDATE SET descriptor = excluded.descriptor",
                params![client_id, workspace.id, descriptor],
            )
            .map_err(storage_error)?;
        transaction.execute(
            "INSERT INTO backup_contents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            ON CONFLICT(client_id, workspace_id, resource, type_id) DO UPDATE SET
            format = excluded.format, content = excluded.content, revision = excluded.revision, updated_at = excluded.updated_at",
            params![client_id, workspace.id, content.resource, type_id, content.format, content.content, revision, updated_at],
        ).map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
        Ok(BackupRecord {
            content: content.clone(),
            revision,
            updated_at,
        })
    }

    /// Moves only observed records, atomically validating both scopes against
    /// concurrent writers. Returning only revisions keeps responses bounded by
    /// metadata size even when recovery content requires many read pages.
    pub fn move_records(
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
        let mut connection = self.connection.lock().map_err(storage_error)?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let descriptor = serde_json::to_string(workspace).map_err(storage_error)?;
        if !expected.is_empty() {
            transaction.execute(
                "INSERT INTO backup_workspaces VALUES (?1, ?2, ?3) ON CONFLICT(client_id, workspace_id) DO UPDATE SET descriptor = excluded.descriptor",
                params![client_id, workspace.id, descriptor],
            ).map_err(storage_error)?;
        }
        let mut moved = Vec::with_capacity(expected.len());
        for (resource, type_id, revision) in expected {
            let key = type_id.as_deref().unwrap_or_default();
            let source = transaction.query_row(
                "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
                params![client_id, source_workspace_id, resource, key], read_record,
            ).optional().map_err(storage_error)?.ok_or(BackupError::Conflict)?;
            if &source.revision != revision {
                return Err(BackupError::Conflict);
            }
            let target = transaction.query_row(
                "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
                params![client_id, workspace.id, resource, key], read_record,
            ).optional().map_err(storage_error)?;
            let target_revision = if let Some(target) = target {
                if target.content != source.content {
                    return Err(BackupError::Conflict);
                }
                target.revision
            } else {
                transaction
                    .execute(
                        "INSERT INTO backup_contents VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                        params![
                            client_id,
                            workspace.id,
                            source.content.resource,
                            key,
                            source.content.format,
                            source.content.content,
                            source.revision,
                            source.updated_at
                        ],
                    )
                    .map_err(storage_error)?;
                source.revision
            };
            transaction.execute(
                "DELETE FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
                params![client_id, source_workspace_id, resource, key],
            ).map_err(storage_error)?;
            moved.push((resource.clone(), type_id.clone(), target_revision));
        }
        transaction.execute(
            "DELETE FROM backup_workspaces WHERE client_id = ?1 AND workspace_id = ?2 AND NOT EXISTS (SELECT 1 FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2)",
            params![client_id, source_workspace_id],
        ).map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
        Ok(moved)
    }

    /// Removing a saved or reverted copy cannot discard a newer writer's recovery record.
    pub fn discard(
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
        let mut connection = self.connection.lock().map_err(storage_error)?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let current: Option<String> = transaction.query_row(
            "SELECT revision FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
            params![client_id, workspace_id, resource, type_id], |row| row.get(0),
        ).optional().map_err(storage_error)?;
        if let Some(current) = current
            && current != expected_revision
        {
            return Err(BackupError::Conflict);
        }
        transaction.execute(
            "DELETE FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
            params![client_id, workspace_id, resource, type_id],
        ).map_err(storage_error)?;
        transaction.execute(
            "DELETE FROM backup_workspaces WHERE client_id = ?1 AND workspace_id = ?2
            AND NOT EXISTS (SELECT 1 FROM backup_contents WHERE client_id = ?1 AND workspace_id = ?2)",
            params![client_id, workspace_id],
        ).map_err(storage_error)?;
        transaction.commit().map_err(storage_error)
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

fn lookup_record(
    connection: &Connection,
    client_id: &str,
    workspace_id: &str,
    resource: &str,
    type_id: &str,
) -> Result<Option<BackupRecord>, BackupError> {
    connection
        .query_row(
            "SELECT resource, format, content, revision, updated_at, type_id FROM backup_contents
            WHERE client_id = ?1 AND workspace_id = ?2 AND resource = ?3 AND type_id = ?4",
            params![client_id, workspace_id, resource, type_id],
            read_record,
        )
        .optional()
        .map_err(storage_error)
}

fn read_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<BackupRecord> {
    let type_id: String = row.get(5)?;
    Ok(BackupRecord {
        content: BackupContent {
            type_id: (!type_id.is_empty()).then_some(type_id),
            resource: row.get(0)?,
            format: row.get(1)?,
            content: row.get(2)?,
        },
        revision: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

fn storage_error(error: impl fmt::Display) -> BackupError {
    BackupError::Storage(error.to_string())
}

#[cfg(test)]
#[path = "backup_tests.rs"]
mod tests;

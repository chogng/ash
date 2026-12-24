use super::connection::from_sql_integer;
use super::connection::to_sql_integer;
use crate::SqliteDurability;
use ash_protocol::CommandId;
use ash_sqlite::Migration;
use ash_sqlite::Migrator;
use async_utils::CancellationToken;
use memories::Memory;
use memories::MemoryAddCommit;
use memories::MemoryDeleteCommit;
use memories::MemoryDeleteResult;
use memories::MemoryId;
use memories::MemoryMutationDisposition;
use memories::MemoryMutationResult;
use memories::MemoryPolicy;
use memories::MemoryPolicyCommit;
use memories::MemoryPolicyMutationResult;
use memories::MemoryReadMode;
use memories::MemoryScope;
use memories::MemorySource;
use memories::MemoryStore;
use memories::MemoryStoreContext;
use memories::MemoryStoreContextRequest;
use memories::MemoryStoreError;
use memories::MemoryStoreListRequest;
use memories::MemoryStorePage;
use memories::MemoryStoreSearchRequest;
use memories::MemoryUpdateCommit;
use memories::MemoryWriteMode;
use sqlx::Connection;
use sqlx::Row;
use std::path::Path;
use std::path::PathBuf;

const MIGRATOR: Migrator<'_> = Migrator::new(
    "memories",
    &[Migration::sql(
        4,
        include_str!("../../migrations/memories/0004_baseline.sql"),
    )],
);

/// SQLite implementation of Memory records, tombstones, catalog revisions, and command receipts.
pub struct SqliteMemoryStore {
    path: PathBuf,
    connection: ash_sqlite::Database,
}

impl SqliteMemoryStore {
    pub async fn open(path: impl Into<PathBuf>) -> Result<Self, MemoryStoreError> {
        let path = path.into();
        let db = ash_sqlite::Database::open(&path, SqliteDurability::Durable)
            .await
            .map_err(MemoryStoreError::Storage)?;
        let mut connection = db.lock().await;
        sqlx::query("PRAGMA secure_delete = ON")
            .execute(&mut *connection)
            .await
            .map_err(storage_error)?;
        MIGRATOR
            .run_async(&mut connection)
            .await
            .map_err(MemoryStoreError::Storage)?;
        drop(connection);
        Ok(Self {
            path,
            connection: db,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

#[async_trait::async_trait]
impl MemoryStore for SqliteMemoryStore {
    async fn read_for_context(
        &self,
        scope: &MemoryScope,
        memory_id: &MemoryId,
    ) -> Result<Memory, MemoryStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await.map_err(storage_error)?;
        if read_policy(&mut transaction, scope).await?.automatic_read
            != MemoryReadMode::FirstInvocation
        {
            return Err(MemoryStoreError::ReadDenied);
        }
        let memory = load_memory(&mut transaction, scope, memory_id).await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(memory)
    }

    async fn policy(&self, scope: &MemoryScope) -> Result<MemoryPolicy, MemoryStoreError> {
        let mut connection = self.connection.lock().await;
        read_policy(&mut connection, scope).await
    }

    async fn update_policy(
        &self,
        commit: &MemoryPolicyCommit,
    ) -> Result<MemoryPolicyMutationResult, MemoryStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let request = &commit.request;
        if load_command(&mut transaction, &request.command_id)
            .await?
            .is_some()
        {
            return Err(MemoryStoreError::CommandConflict);
        }
        let previous: Option<(String, String)> = sqlx::query(
            "SELECT fingerprint, result_json FROM memory_policy_commands WHERE command_id = ?1",
        )
        .bind(request.command_id.as_str())
        .try_map(|row: sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?)))
        .fetch_optional(&mut *transaction)
        .await
        .map_err(storage_error)?;
        if let Some((fingerprint, json)) = previous {
            if fingerprint != commit.fingerprint {
                return Err(MemoryStoreError::CommandConflict);
            }
            let mut result: MemoryPolicyMutationResult =
                serde_json::from_str(&json).map_err(storage_error)?;
            result.disposition = MemoryMutationDisposition::Replayed;
            return Ok(result);
        }
        let current = read_policy(&mut transaction, &request.scope).await?;
        if current.revision != request.expected_revision {
            return Err(MemoryStoreError::RevisionConflict {
                expected: request.expected_revision,
                actual: current.revision,
            });
        }
        let revision = current
            .revision
            .checked_add(1)
            .ok_or_else(|| MemoryStoreError::Storage("Memory policy revision overflow".into()))?;
        let policy = MemoryPolicy {
            scope: request.scope.clone(),
            revision,
            automatic_read: request.automatic_read,
            model_write: request.model_write,
        };
        let result = MemoryPolicyMutationResult {
            disposition: MemoryMutationDisposition::Committed,
            catalog_revision: next_catalog_revision(&mut transaction).await?,
            policy,
        };
        sqlx::query(
            "INSERT INTO memory_policies (scope_key, policy_json) VALUES (?1, ?2)
             ON CONFLICT(scope_key) DO UPDATE SET policy_json = excluded.policy_json",
        )
        .bind(request.scope.storage_key())
        .bind(serialize(&result.policy)?)
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        sqlx::query(
                "INSERT INTO memory_policy_commands (command_id, fingerprint, result_json) VALUES (?1, ?2, ?3)",
            ).bind(request.command_id.as_str()).bind(&commit.fingerprint).bind(serialize(&result)?).execute(&mut *transaction).await.map_err(storage_error)?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(result)
    }

    async fn context(
        &self,
        request: &MemoryStoreContextRequest,
    ) -> Result<MemoryStoreContext, MemoryStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await.map_err(storage_error)?;
        let mut enabled = Vec::new();
        let mut projects = Vec::new();
        for scope in &request.scopes {
            if read_policy(&mut transaction, scope).await?.automatic_read
                == MemoryReadMode::FirstInvocation
            {
                let key = scope.storage_key();
                if request.project_index_limit > 0
                    && matches!(
                        scope,
                        MemoryScope::Project { .. } | MemoryScope::ChatProject { .. }
                    )
                {
                    projects.push(key.clone());
                }
                enabled.push(key);
            }
        }
        let matches = context_matches(&mut transaction, request, enabled).await?;
        let project_index = if matches.iter().any(|memory| {
            matches!(
                memory.scope,
                MemoryScope::Project { .. } | MemoryScope::ChatProject { .. }
            )
        }) {
            Vec::new()
        } else {
            context_project_index(&mut transaction, projects, request.project_index_limit).await?
        };
        transaction.commit().await.map_err(storage_error)?;
        Ok(MemoryStoreContext {
            matches,
            project_index,
        })
    }

    async fn add(
        &self,
        commit: &MemoryAddCommit,
        cancellation: &CancellationToken,
    ) -> Result<MemoryMutationResult, MemoryStoreError> {
        check_cancellation(cancellation)?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        check_cancellation(cancellation)?;
        authorize_model_write(
            &mut transaction,
            &commit.memory.scope,
            &commit.memory.source,
        )
        .await?;
        reject_policy_command(&mut transaction, &commit.command_id).await?;
        if let Some(command) = load_command(&mut transaction, &commit.command_id).await? {
            command.matches(
                "add",
                &commit.fingerprint,
                &commit.memory.memory_id,
                &commit.memory.scope,
            )?;
            let memory = load_memory(
                &mut transaction,
                &commit.memory.scope,
                &commit.memory.memory_id,
            )
            .await?;
            if memory.revision != command.record_revision {
                return Err(MemoryStoreError::RevisionConflict {
                    expected: command.record_revision,
                    actual: memory.revision,
                });
            }
            transaction.commit().await.map_err(storage_error)?;
            return Ok(MemoryMutationResult {
                disposition: MemoryMutationDisposition::Replayed,
                catalog_revision: command.catalog_revision,
                memory,
            });
        }
        if memory_id_exists(&mut transaction, &commit.memory.memory_id).await? {
            return Err(MemoryStoreError::AlreadyExists);
        }
        let catalog_revision = next_catalog_revision(&mut transaction).await?;
        sqlx::query(
            "INSERT INTO memories
                 (memory_id, scope_key, record_revision, record_json, normalized_search)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
        )
        .bind(commit.memory.memory_id.as_str())
        .bind(commit.memory.scope.storage_key())
        .bind(to_sql_integer(commit.memory.revision).map_err(MemoryStoreError::Storage)?)
        .bind(serialize(&commit.memory)?)
        .bind(&commit.normalized_search_text)
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        insert_command(
            &mut transaction,
            &commit.command_id,
            "add",
            &commit.fingerprint,
            &commit.memory.memory_id,
            &commit.memory.scope,
            commit.memory.revision,
            catalog_revision,
        )
        .await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(MemoryMutationResult {
            disposition: MemoryMutationDisposition::Committed,
            catalog_revision,
            memory: commit.memory.clone(),
        })
    }

    async fn update(
        &self,
        commit: &MemoryUpdateCommit,
        cancellation: &CancellationToken,
    ) -> Result<MemoryMutationResult, MemoryStoreError> {
        check_cancellation(cancellation)?;
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        check_cancellation(cancellation)?;
        authorize_model_write(&mut transaction, &commit.scope, &commit.source).await?;
        reject_policy_command(&mut transaction, &commit.command_id).await?;
        let mut memory = load_memory(&mut transaction, &commit.scope, &commit.memory_id).await?;
        if matches!(&commit.source, MemorySource::Model { .. }) && memory.source.is_user_owned() {
            return Err(MemoryStoreError::WriteDenied);
        }
        if let Some(command) = load_command(&mut transaction, &commit.command_id).await? {
            command.matches(
                "update",
                &commit.fingerprint,
                &commit.memory_id,
                &commit.scope,
            )?;
            if memory.revision != command.record_revision {
                return Err(MemoryStoreError::RevisionConflict {
                    expected: command.record_revision,
                    actual: memory.revision,
                });
            }
            return Ok(MemoryMutationResult {
                disposition: MemoryMutationDisposition::Replayed,
                catalog_revision: command.catalog_revision,
                memory,
            });
        }
        if memory.revision != commit.expected_revision {
            return Err(MemoryStoreError::RevisionConflict {
                expected: commit.expected_revision,
                actual: memory.revision,
            });
        }
        memory.revision = memory
            .revision
            .checked_add(1)
            .ok_or_else(|| MemoryStoreError::Storage("Memory revision overflow".into()))?;
        memory.title = commit.title.clone();
        memory.body = commit.body.clone();
        if !matches!(
            (&memory.source, &commit.source),
            (MemorySource::UserFromTurn(_), MemorySource::User)
        ) {
            memory.source = commit.source.clone();
        }
        memory.updated_at_unix_ms = commit.updated_at_unix_ms;
        let catalog_revision = next_catalog_revision(&mut transaction).await?;
        sqlx::query(
                "UPDATE memories SET record_revision = ?1, record_json = ?2, normalized_search = ?3 WHERE memory_id = ?4 AND scope_key = ?5",
            ).bind(to_sql_integer(memory.revision).map_err(MemoryStoreError::Storage)?).bind(serialize(&memory)?).bind(&commit.normalized_search_text).bind(memory.memory_id.as_str()).bind(memory.scope.storage_key()).execute(&mut *transaction).await.map_err(storage_error)?;
        insert_command(
            &mut transaction,
            &commit.command_id,
            "update",
            &commit.fingerprint,
            &memory.memory_id,
            &memory.scope,
            memory.revision,
            catalog_revision,
        )
        .await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(MemoryMutationResult {
            disposition: MemoryMutationDisposition::Committed,
            catalog_revision,
            memory,
        })
    }

    async fn delete(
        &self,
        commit: &MemoryDeleteCommit,
    ) -> Result<MemoryDeleteResult, MemoryStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        reject_policy_command(&mut transaction, &commit.command_id).await?;
        if let Some(command) = load_command(&mut transaction, &commit.command_id).await? {
            command.matches(
                "delete",
                &commit.fingerprint,
                &commit.memory_id,
                &commit.scope,
            )?;
            transaction.commit().await.map_err(storage_error)?;
            return Ok(MemoryDeleteResult {
                disposition: MemoryMutationDisposition::Replayed,
                catalog_revision: command.catalog_revision,
                memory_id: commit.memory_id.clone(),
                scope: commit.scope.clone(),
                deleted_revision: command.record_revision,
            });
        }
        let memory = load_memory(&mut transaction, &commit.scope, &commit.memory_id).await?;
        if memory.revision != commit.expected_revision {
            return Err(MemoryStoreError::RevisionConflict {
                expected: commit.expected_revision,
                actual: memory.revision,
            });
        }
        let catalog_revision = next_catalog_revision(&mut transaction).await?;
        let deleted = sqlx::query("DELETE FROM memories WHERE memory_id = ?1 AND scope_key = ?2")
            .bind(commit.memory_id.as_str())
            .bind(commit.scope.storage_key())
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        if deleted.rows_affected() != 1 {
            return Err(MemoryStoreError::NotFound);
        }
        sqlx::query(
            "INSERT INTO memory_tombstones
                 (memory_id, scope_key, deleted_revision, catalog_revision)
                 VALUES (?1, ?2, ?3, ?4)",
        )
        .bind(commit.memory_id.as_str())
        .bind(commit.scope.storage_key())
        .bind(to_sql_integer(memory.revision).map_err(MemoryStoreError::Storage)?)
        .bind(to_sql_integer(catalog_revision).map_err(MemoryStoreError::Storage)?)
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        insert_command(
            &mut transaction,
            &commit.command_id,
            "delete",
            &commit.fingerprint,
            &commit.memory_id,
            &commit.scope,
            memory.revision,
            catalog_revision,
        )
        .await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(MemoryDeleteResult {
            disposition: MemoryMutationDisposition::Committed,
            catalog_revision,
            memory_id: commit.memory_id.clone(),
            scope: commit.scope.clone(),
            deleted_revision: memory.revision,
        })
    }

    async fn read(
        &self,
        scope: &MemoryScope,
        memory_id: &MemoryId,
    ) -> Result<Memory, MemoryStoreError> {
        let mut connection = self.connection.lock().await;
        load_memory(&mut connection, scope, memory_id).await
    }

    async fn list(
        &self,
        request: &MemoryStoreListRequest,
    ) -> Result<MemoryStorePage, MemoryStoreError> {
        let mut connection = self.connection.lock().await;
        page(&mut connection, request, None).await
    }

    async fn search(
        &self,
        request: &MemoryStoreSearchRequest,
    ) -> Result<MemoryStorePage, MemoryStoreError> {
        let mut connection = self.connection.lock().await;
        page(
            &mut connection,
            &MemoryStoreListRequest {
                scope: request.scope.clone(),
                expected_catalog_revision: request.expected_catalog_revision,
                after: request.after.clone(),
                limit: request.limit,
            },
            Some(&request.normalized_query),
        )
        .await
    }
}

fn check_cancellation(cancellation: &CancellationToken) -> Result<(), MemoryStoreError> {
    cancellation
        .check()
        .map_err(|signal| MemoryStoreError::Cancelled(signal.reason().to_string()))
}

async fn page(
    connection: &mut sqlx::SqliteConnection,
    request: &MemoryStoreListRequest,
    normalized_query: Option<&str>,
) -> Result<MemoryStorePage, MemoryStoreError> {
    let catalog_revision = read_catalog_revision(connection).await?;
    if let Some(expected) = request.expected_catalog_revision
        && expected != catalog_revision
    {
        return Err(MemoryStoreError::StaleCursor {
            expected,
            actual: catalog_revision,
        });
    }
    let after = request.after.as_ref().map(MemoryId::as_str).unwrap_or("");
    let sql = if normalized_query.is_some() {
        "SELECT memory_id, scope_key, record_revision, record_json
         FROM memories
         WHERE scope_key = ?1 AND memory_id > ?2 AND instr(normalized_search, ?3) > 0
         ORDER BY memory_id LIMIT ?4"
    } else {
        "SELECT memory_id, scope_key, record_revision, record_json
         FROM memories
         WHERE scope_key = ?1 AND memory_id > ?2
         ORDER BY memory_id LIMIT ?4"
    };

    let row_limit = i64::try_from(request.limit.saturating_add(1))
        .map_err(|_| MemoryStoreError::Storage("Memory page limit overflow".into()))?;
    let rows = sqlx::query(sql)
        .bind(request.scope.storage_key())
        .bind(after)
        .bind(normalized_query.unwrap_or_default())
        .bind(row_limit)
        .fetch_all(&mut *connection)
        .await
        .map_err(storage_error)?;
    let mut memories = Vec::with_capacity(rows.len());
    for row in rows {
        memories.push(decode_row(row_tuple(&row).map_err(storage_error)?)?);
    }
    let has_more = memories.len() > request.limit;
    if has_more {
        memories.pop();
    }
    Ok(MemoryStorePage {
        catalog_revision,
        memories,
        has_more,
    })
}

fn row_tuple(row: &sqlx::sqlite::SqliteRow) -> sqlx::Result<(String, String, i64, String)> {
    Ok((
        row.try_get(0)?,
        row.try_get(1)?,
        row.try_get(2)?,
        row.try_get(3)?,
    ))
}

fn decode_row(row: (String, String, i64, String)) -> Result<Memory, MemoryStoreError> {
    let memory = serde_json::from_str::<Memory>(&row.3)
        .map_err(|error| MemoryStoreError::Storage(error.to_string()))?;
    let revision = from_sql_integer(row.2).map_err(MemoryStoreError::Storage)?;
    if memory.memory_id.as_str() != row.0
        || memory.scope.storage_key() != row.1
        || memory.revision != revision
    {
        return Err(MemoryStoreError::Storage(
            "Memory row metadata disagrees with its record".into(),
        ));
    }
    Ok(memory)
}

async fn context_matches(
    connection: &mut sqlx::SqliteConnection,
    request: &MemoryStoreContextRequest,
    enabled: Vec<String>,
) -> Result<Vec<Memory>, MemoryStoreError> {
    if enabled.is_empty() || request.normalized_terms.is_empty() || request.limit == 0 {
        return Ok(Vec::new());
    }
    let scope_slots = scope_slots(enabled.len());
    let matches = (0..request.normalized_terms.len())
        .map(|index| {
            format!(
                "(instr(normalized_search, ?{}) > 0)",
                enabled.len() + index + 1
            )
        })
        .collect::<Vec<_>>();
    let predicates = matches.join(" OR ");
    let score = matches.join(" + ");
    let sql = format!(
        "SELECT memory_id, scope_key, record_revision, record_json FROM memories
        WHERE scope_key IN ({scope_slots}) AND ({predicates})
        ORDER BY ({score}) DESC, memory_id LIMIT ?{}",
        enabled.len() + request.normalized_terms.len() + 1
    );
    let mut values = enabled.into_iter().collect::<Vec<_>>();
    values.extend(request.normalized_terms.iter().cloned());
    query_context_records(
        connection,
        &sql,
        values,
        i64::try_from(request.limit).map_err(storage_error)?,
    )
    .await
}

async fn context_project_index(
    connection: &mut sqlx::SqliteConnection,
    values: Vec<String>,
    limit: usize,
) -> Result<Vec<Memory>, MemoryStoreError> {
    if values.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let slots = scope_slots(values.len());
    let sql = format!(
        "SELECT memory_id, scope_key, record_revision, record_json FROM memories
         WHERE scope_key IN ({slots})
         ORDER BY json_extract(record_json, '$.updatedAtUnixMs') DESC, memory_id LIMIT ?{}",
        values.len() + 1
    );
    query_context_records(
        connection,
        &sql,
        values,
        i64::try_from(limit).map_err(storage_error)?,
    )
    .await
}

fn scope_slots(count: usize) -> String {
    (1..=count)
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ")
}

async fn query_context_records(
    connection: &mut sqlx::SqliteConnection,
    sql: &str,
    values: Vec<String>,
    limit: i64,
) -> Result<Vec<Memory>, MemoryStoreError> {
    let rows = values
        .into_iter()
        .fold(sqlx::query(sqlx::AssertSqlSafe(sql)), |q, value| {
            q.bind(value)
        })
        .bind(limit)
        .fetch_all(&mut *connection)
        .await
        .map(|rows| rows.into_iter().map(|row| row_tuple(&row)))
        .map_err(storage_error)?;
    rows.map(|row| decode_row(row.map_err(storage_error)?))
        .collect()
}

async fn load_memory(
    connection: &mut sqlx::SqliteConnection,
    scope: &MemoryScope,
    memory_id: &MemoryId,
) -> Result<Memory, MemoryStoreError> {
    let row = sqlx::query(
        "SELECT memory_id, scope_key, record_revision, record_json
             FROM memories WHERE memory_id = ?1 AND scope_key = ?2",
    )
    .bind(memory_id.as_str())
    .bind(scope.storage_key())
    .try_map(|row: sqlx::sqlite::SqliteRow| row_tuple(&row))
    .fetch_optional(&mut *connection)
    .await
    .map_err(storage_error)?
    .ok_or(MemoryStoreError::NotFound)?;
    decode_row(row)
}

async fn memory_id_exists(
    connection: &mut sqlx::SqliteConnection,
    memory_id: &MemoryId,
) -> Result<bool, MemoryStoreError> {
    sqlx::query(
        "SELECT EXISTS(
                 SELECT 1 FROM memories WHERE memory_id = ?1
                 UNION ALL
                 SELECT 1 FROM memory_tombstones WHERE memory_id = ?1
             )",
    )
    .bind(memory_id.as_str())
    .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
    .fetch_one(&mut *connection)
    .await
    .map_err(storage_error)
}

async fn read_catalog_revision(
    connection: &mut sqlx::SqliteConnection,
) -> Result<u64, MemoryStoreError> {
    sqlx::query("SELECT revision FROM memory_catalog WHERE singleton = 1")
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
        .fetch_one(&mut *connection)
        .await
        .map_err(storage_error)
        .and_then(|value| from_sql_integer(value).map_err(MemoryStoreError::Storage))
}

async fn next_catalog_revision(
    connection: &mut sqlx::SqliteConnection,
) -> Result<u64, MemoryStoreError> {
    let next = read_catalog_revision(connection)
        .await?
        .checked_add(1)
        .ok_or_else(|| MemoryStoreError::Storage("Memory catalog revision overflow".into()))?;
    sqlx::query("UPDATE memory_catalog SET revision = ?1 WHERE singleton = 1")
        .bind(to_sql_integer(next).map_err(MemoryStoreError::Storage)?)
        .execute(&mut *connection)
        .await
        .map_err(storage_error)?;
    Ok(next)
}

struct CommandReceipt {
    operation: String,
    fingerprint: String,
    memory_id: String,
    scope_key: String,
    record_revision: u64,
    catalog_revision: u64,
}

impl CommandReceipt {
    fn matches(
        &self,
        operation: &str,
        fingerprint: &str,
        memory_id: &MemoryId,
        scope: &MemoryScope,
    ) -> Result<(), MemoryStoreError> {
        if self.operation != operation
            || self.fingerprint != fingerprint
            || self.memory_id != memory_id.as_str()
            || self.scope_key != scope.storage_key()
        {
            return Err(MemoryStoreError::CommandConflict);
        }
        Ok(())
    }
}

async fn load_command(
    connection: &mut sqlx::SqliteConnection,
    command_id: &CommandId,
) -> Result<Option<CommandReceipt>, MemoryStoreError> {
    sqlx::query(
        "SELECT operation, fingerprint, memory_id, scope_key, record_revision, catalog_revision
             FROM memory_commands WHERE command_id = ?1",
    )
    .bind(command_id.as_str())
    .try_map(|row: sqlx::sqlite::SqliteRow| {
        Ok((
            row.try_get::<String, _>(0)?,
            row.try_get::<String, _>(1)?,
            row.try_get::<String, _>(2)?,
            row.try_get::<String, _>(3)?,
            row.try_get::<i64, _>(4)?,
            row.try_get::<i64, _>(5)?,
        ))
    })
    .fetch_optional(&mut *connection)
    .await
    .map_err(storage_error)?
    .map(|row| {
        Ok(CommandReceipt {
            operation: row.0,
            fingerprint: row.1,
            memory_id: row.2,
            scope_key: row.3,
            record_revision: from_sql_integer(row.4).map_err(MemoryStoreError::Storage)?,
            catalog_revision: from_sql_integer(row.5).map_err(MemoryStoreError::Storage)?,
        })
    })
    .transpose()
}

async fn insert_command(
    connection: &mut sqlx::SqliteConnection,
    command_id: &CommandId,
    operation: &str,
    fingerprint: &str,
    memory_id: &MemoryId,
    scope: &MemoryScope,
    record_revision: u64,
    catalog_revision: u64,
) -> Result<(), MemoryStoreError> {
    sqlx::query(
        "INSERT INTO memory_commands
             (command_id, operation, fingerprint, memory_id, scope_key,
              record_revision, catalog_revision)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
    )
    .bind(command_id.as_str())
    .bind(&operation)
    .bind(&fingerprint)
    .bind(memory_id.as_str())
    .bind(scope.storage_key())
    .bind(to_sql_integer(record_revision).map_err(MemoryStoreError::Storage)?)
    .bind(to_sql_integer(catalog_revision).map_err(MemoryStoreError::Storage)?)
    .execute(&mut *connection)
    .await
    .map_err(storage_error)?;
    Ok(())
}

fn serialize(value: &impl serde::Serialize) -> Result<String, MemoryStoreError> {
    serde_json::to_string(value).map_err(|error| MemoryStoreError::Storage(error.to_string()))
}

fn storage_error(error: impl std::fmt::Display) -> MemoryStoreError {
    MemoryStoreError::Storage(format!("Memory SQLite error: {error}"))
}

async fn read_policy(
    connection: &mut sqlx::SqliteConnection,
    scope: &MemoryScope,
) -> Result<MemoryPolicy, MemoryStoreError> {
    let json: Option<String> =
        sqlx::query("SELECT policy_json FROM memory_policies WHERE scope_key = ?1")
            .bind(scope.storage_key())
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
            .fetch_optional(&mut *connection)
            .await
            .map_err(storage_error)?;
    let Some(json) = json else {
        return Ok(MemoryPolicy::disabled(scope.clone()));
    };
    let policy: MemoryPolicy = serde_json::from_str(&json).map_err(storage_error)?;
    if &policy.scope != scope || policy.revision == 0 {
        return Err(MemoryStoreError::Storage(
            "Memory policy metadata disagrees with its record".into(),
        ));
    }
    Ok(policy)
}

async fn reject_policy_command(
    connection: &mut sqlx::SqliteConnection,
    command_id: &CommandId,
) -> Result<(), MemoryStoreError> {
    let exists: bool =
        sqlx::query("SELECT EXISTS(SELECT 1 FROM memory_policy_commands WHERE command_id = ?1)")
            .bind(command_id.as_str())
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get(0))
            .fetch_one(&mut *connection)
            .await
            .map_err(storage_error)?;
    if exists {
        return Err(MemoryStoreError::CommandConflict);
    }
    Ok(())
}

async fn authorize_model_write(
    connection: &mut sqlx::SqliteConnection,
    scope: &MemoryScope,
    source: &MemorySource,
) -> Result<(), MemoryStoreError> {
    if matches!(source, MemorySource::Model { .. })
        && read_policy(connection, scope).await?.model_write != MemoryWriteMode::Enabled
    {
        return Err(MemoryStoreError::WriteDenied);
    }
    Ok(())
}

#[cfg(test)]
#[path = "memories_tests.rs"]
mod tests;

use super::thread::SqliteThreadStore;
use agent_graph_store::AgentGraphStore;
use agent_graph_store::AgentGraphStoreError;
use agent_graph_store::AgentRecord;
use agent_graph_store::ThreadBinding;
use ash_protocol::AgentId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadOrigin;
use ash_thread_store::ThreadCatalogRecord;
use ash_thread_store::ThreadStoreError;
use sqlx::Row;

#[async_trait::async_trait]
impl AgentGraphStore for SqliteThreadStore {
    async fn read_agent(
        &self,
        agent_id: &AgentId,
    ) -> Result<Option<AgentRecord>, AgentGraphStoreError> {
        let mut connection = self.connection.lock().await;
        let created_at = sqlx::query("SELECT created_at_unix_ms FROM agents WHERE agent_id = ?1")
            .bind(agent_id.as_str())
            .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
            .fetch_optional(&mut *connection)
            .await
            .map_err(graph_error)?;
        created_at
            .map(|created_at| {
                Ok(AgentRecord {
                    agent_id: agent_id.clone(),
                    created_at_unix_ms: u64::try_from(created_at).map_err(graph_error)?,
                })
            })
            .transpose()
    }

    async fn read_thread_binding(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<ThreadBinding>, AgentGraphStoreError> {
        binding(&mut *self.connection.lock().await, thread_id)
            .await
            .map_err(graph_error)
    }

    async fn list_agent_threads(
        &self,
        agent_id: &AgentId,
    ) -> Result<Vec<ThreadBinding>, AgentGraphStoreError> {
        let mut connection = self.connection.lock().await;

        sqlx::query("SELECT binding_json FROM agent_threads WHERE agent_id = ?1 ORDER BY thread_id")
            .bind(agent_id.as_str())
            .fetch_all(&mut *connection)
            .await
            .map(|rows| {
                rows.into_iter()
                    .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            })
            .map_err(graph_error)?
            .map(|row| serde_json::from_str(&row.map_err(graph_error)?).map_err(graph_error))
            .collect()
    }

    async fn list_spawn_children(
        &self,
        parent_thread_id: &ThreadId,
    ) -> Result<Vec<ThreadId>, AgentGraphStoreError> {
        query_ids(
            &mut *self.connection.lock().await,
            "SELECT thread_id FROM agent_threads WHERE spawn_parent_id = ?1 ORDER BY thread_id",
            parent_thread_id,
        )
        .await
    }

    async fn list_spawn_descendants(
        &self,
        root_thread_id: &ThreadId,
    ) -> Result<Vec<ThreadId>, AgentGraphStoreError> {
        query_ids(&mut *self.connection.lock().await,
            "WITH RECURSIVE descendants(thread_id, depth, path) AS (
                 SELECT thread_id, 1, json_array(?1, thread_id) FROM agent_threads
                 WHERE spawn_parent_id = ?1 AND thread_id != ?1
                 UNION ALL
                 SELECT child.thread_id, parent.depth + 1, json_insert(parent.path, '$[#]', child.thread_id)
                 FROM agent_threads child JOIN descendants parent ON child.spawn_parent_id = parent.thread_id
                 WHERE NOT EXISTS (SELECT 1 FROM json_each(parent.path) WHERE value = child.thread_id)
             ) SELECT thread_id FROM descendants GROUP BY thread_id ORDER BY MIN(depth), thread_id", root_thread_id).await
    }
}

async fn query_ids(
    connection: &mut sqlx::SqliteConnection,
    sql: &str,
    thread_id: &ThreadId,
) -> Result<Vec<ThreadId>, AgentGraphStoreError> {
    sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(thread_id.as_str())
        .fetch_all(&mut *connection)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
        })
        .map_err(graph_error)?
        .map(|row| ThreadId::new(row.map_err(graph_error)?).map_err(graph_error))
        .collect()
}

async fn binding(
    connection: &mut sqlx::SqliteConnection,
    thread_id: &ThreadId,
) -> Result<Option<ThreadBinding>, ThreadStoreError> {
    sqlx::query("SELECT binding_json FROM agent_threads WHERE thread_id = ?1")
        .bind(thread_id.as_str())
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)?
        .map(|json| serde_json::from_str(&json).map_err(storage_error))
        .transpose()
}

async fn read_binding(
    connection: &mut sqlx::SqliteConnection,
    thread_id: &ThreadId,
) -> Result<Option<ThreadBinding>, ThreadStoreError> {
    sqlx::query_scalar::<_, String>("SELECT binding_json FROM agent_threads WHERE thread_id = ?1")
        .bind(thread_id.as_str())
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)?
        .map(|json| serde_json::from_str(&json).map_err(storage_error))
        .transpose()
}

/// Called within the Thread append transaction before any binding becomes visible.
pub(super) async fn write_binding(
    connection: &mut sqlx::SqliteConnection,
    record: &ThreadCatalogRecord,
) -> Result<(), ThreadStoreError> {
    if let Some(existing) = read_binding(connection, &record.binding.thread_id).await? {
        if existing != record.binding {
            return Err(ThreadStoreError::InvalidBatch(
                "Thread Agent identity and origin are immutable".into(),
            ));
        }
        return Ok(());
    }
    if let Some(source) = record.binding.source_thread_id() {
        let json = sqlx::query_scalar::<_, String>(
            "SELECT record_json FROM thread_catalog WHERE thread_id = ?1",
        )
        .bind(source.as_str())
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)?
        .ok_or_else(|| ThreadStoreError::InvalidBatch("Thread origin does not exist".into()))?;
        let source: ThreadCatalogRecord = serde_json::from_str(&json).map_err(storage_error)?;
        ash_thread_store::validate_binding_source(record, &source)?;
    }
    insert_binding(
        connection,
        &record.binding,
        record.thread.created_at_unix_ms,
    )
    .await
}

pub(super) async fn move_binding(
    connection: &mut sqlx::SqliteConnection,
    record: &ThreadBinding,
    source: &ash_protocol::SessionId,
) -> Result<(), ThreadStoreError> {
    let mut previous = record.clone();
    previous.session_id = source.clone();
    if read_binding(connection, &record.thread_id).await? != Some(previous) {
        return Err(ThreadStoreError::InvalidBatch(
            "Thread move does not match its current binding".into(),
        ));
    }
    sqlx::query("UPDATE agent_threads SET session_id = ?1, binding_json = ?2 WHERE thread_id = ?3")
        .bind(record.session_id.as_str())
        .bind(serde_json::to_string(record).map_err(storage_error)?)
        .bind(record.thread_id.as_str())
        .execute(&mut *connection)
        .await
        .map_err(storage_error)?;
    Ok(())
}

/// Installs already validated bindings, including schema migration of legacy history.
pub(super) async fn install_binding(
    connection: &mut sqlx::SqliteConnection,
    record: &ThreadBinding,
    created_at: u64,
) -> Result<(), ThreadStoreError> {
    sqlx::query("INSERT OR IGNORE INTO agents (agent_id, created_at_unix_ms) VALUES (?1, ?2)")
        .bind(record.agent_id.as_str())
        .bind(i64::try_from(created_at).map_err(storage_error)?)
        .execute(&mut *connection)
        .await
        .map_err(storage_error)?;
    let replacement = match &record.origin {
        ThreadOrigin::Replacement {
            source_thread_id, ..
        } => Some(source_thread_id.as_str()),
        _ => None,
    };
    sqlx::query(
        "INSERT INTO agent_threads (thread_id, agent_id, session_id, spawn_parent_id, replacement_source_id, binding_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    ).bind(record.thread_id.as_str()).bind(record.agent_id.as_str()).bind(record.session_id.as_str()).bind(record.spawn_parent().map(ThreadId::as_str)).bind(&replacement).bind(serde_json::to_string(record).map_err(storage_error)?).execute(&mut *connection).await.map_err(storage_error)?;
    Ok(())
}

pub(super) async fn insert_binding(
    connection: &mut sqlx::SqliteConnection,
    record: &ThreadBinding,
    created_at: u64,
) -> Result<(), ThreadStoreError> {
    sqlx::query("INSERT OR IGNORE INTO agents (agent_id, created_at_unix_ms) VALUES (?1, ?2)")
        .bind(record.agent_id.as_str())
        .bind(i64::try_from(created_at).map_err(storage_error)?)
        .execute(&mut *connection)
        .await
        .map_err(storage_error)?;
    let replacement = match &record.origin {
        ThreadOrigin::Replacement {
            source_thread_id, ..
        } => Some(source_thread_id.as_str()),
        _ => None,
    };
    sqlx::query(
        "INSERT INTO agent_threads (thread_id, agent_id, session_id, spawn_parent_id,
            replacement_source_id, binding_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(record.thread_id.as_str())
    .bind(record.agent_id.as_str())
    .bind(record.session_id.as_str())
    .bind(record.spawn_parent().map(ThreadId::as_str))
    .bind(replacement)
    .bind(serde_json::to_string(record).map_err(storage_error)?)
    .execute(&mut *connection)
    .await
    .map_err(storage_error)?;
    Ok(())
}

fn graph_error(error: impl std::fmt::Display) -> AgentGraphStoreError {
    AgentGraphStoreError(error.to_string())
}

fn storage_error(error: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Storage(error.to_string())
}

/// One-way migration: preserve immutable event bytes while recording legacy identities and
/// provenance once in the new index. Missing catalogs are rebuilt by the owning Core reducer.
pub(super) async fn migrate_bindings(
    connection: &mut sqlx::SqliteConnection,
) -> Result<(), ThreadStoreError> {
    let ids = {
        sqlx::query(
            "SELECT thread_id FROM thread_streams WHERE current_sequence > 0 ORDER BY thread_id",
        )
        .fetch_all(&mut *connection)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
        })
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?
    };
    for id in ids {
        let events = {
            sqlx::query(
                "SELECT envelope_json FROM thread_events WHERE thread_id = ?1 ORDER BY sequence",
            )
            .bind(&id)
            .fetch_all(&mut *connection)
            .await
            .map(|rows| {
                rows.into_iter()
                    .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            })
            .map_err(storage_error)?
            .map(|row| {
                serde_json::from_str::<ash_history::StoredEvent>(&row.map_err(storage_error)?)
                    .map_err(storage_error)
            })
            .collect::<Result<Vec<_>, _>>()?
        };
        let first = events.first().ok_or_else(|| {
            ThreadStoreError::Storage("Thread stream has no creation event".into())
        })?;
        let ash_protocol::ThreadEvent::ThreadCreated {
            session_id,
            thread_id,
            origin,
            ..
        } = &first.event
        else {
            return Err(ThreadStoreError::Storage(
                "Thread history must start with creation".into(),
            ));
        };
        let mut origin = origin.clone();
        for event in &events {
            if event.schema_version < 16 {
                if let Some(recorded) = ash_history::inherited_thread_origin(&event.event) {
                    origin = recorded;
                }
            }
        }
        let record = ThreadBinding {
            agent_id: ash_history::created_thread_agent_id(first).map_err(storage_error)?,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            origin,
        };
        install_binding(
            connection,
            &record,
            u64::try_from(first.recorded_at.0).map_err(storage_error)?,
        )
        .await?;
        if let Some(json) =
            sqlx::query("SELECT record_json FROM thread_catalog WHERE thread_id = ?1")
                .bind(&id)
                .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
                .fetch_optional(&mut *connection)
                .await
                .map_err(storage_error)?
        {
            let mut catalog: serde_json::Value =
                serde_json::from_str(&json).map_err(storage_error)?;
            catalog["binding"] = serde_json::to_value(&record).map_err(storage_error)?;
            sqlx::query("UPDATE thread_catalog SET record_json = ?1 WHERE thread_id = ?2")
                .bind(serde_json::to_string(&catalog).map_err(storage_error)?)
                .bind(&id)
                .execute(&mut *connection)
                .await
                .map_err(storage_error)?;
        }
    }
    Ok(())
}

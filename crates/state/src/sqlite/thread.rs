use super::connection::from_sql_integer;
use super::connection::open;
use super::connection::sql_error;
use super::connection::to_sql_integer;
use super::thread_queries::ThreadQueries;
use ash_environment_id::EnvironmentIdPair;
use ash_environment_id::RegisteredEnvironmentId;
use ash_history::StoredEvent;
use ash_history::supports_stored_event_schema_version;
use ash_protocol::ContentDigest;
use ash_protocol::Session;
use ash_protocol::SessionId;
use ash_protocol::SessionSource;
use ash_protocol::ThreadId;
use ash_thread_store::AppendBatchResult;
use ash_thread_store::ThreadCatalogRecord;
use ash_thread_store::ThreadEventBatch;
use ash_thread_store::ThreadStore;
use ash_thread_store::ThreadStoreError;
use ash_thread_store::session_from_catalog;
use ash_thread_store::validate_append_batch;
use ash_usage_store::ModelUsageEvent;
use ash_usage_store::UsageStore;
use ash_usage_store::UsageStoreError;
use sqlx::Connection as SqlxConnection;
use sqlx::Row;
use std::path::Path;
use std::path::PathBuf;

// The root journal supplies this projection in the same transaction as Turn acceptance.
const LISTED_SESSION: &str = "NOT EXISTS (
    SELECT 1 FROM thread_catalog AS root
    WHERE root.thread_id = session_catalog.session_id
      AND CASE WHEN json_valid(root.record_json)
          THEN json_extract(root.record_json, '$.catalog_hidden') = 1 ELSE 0 END
)";

/// SQLite implementation of the authoritative typed Thread event store.
pub struct SqliteThreadStore {
    queries: ThreadQueries,
    writer: ThreadQueries,
    path: PathBuf,
    pub(super) connection: ash_sqlite::Database,
    catalog_connection: ash_sqlite::Database,
}

impl SqliteThreadStore {
    pub async fn open(path: impl Into<PathBuf>) -> Result<Self, ThreadStoreError> {
        // Lazy SQLx connections must use the same path even if the working directory changes.
        let path = std::path::absolute(path.into()).map_err(storage_error)?;
        let db = open(&path).await.map_err(ThreadStoreError::Storage)?;
        let mut connection = db.lock().await;
        super::thread_history::create_schema(&mut connection).await?;
        super::thread_completions::migrate(&mut connection).await?;
        super::thread_pull_requests::migrate_actions(&mut connection).await?;
        ash_sqlite::Migrator::new(
            "session-mcp",
            &[ash_sqlite::Migration::sql(
                1,
                include_str!("../../migrations/session-mcp/0001_disabled_servers.sql"),
            )],
        )
        .run_async(&mut connection)
        .await
        .map_err(storage_error)?;
        super::usage::migrate(&mut connection)
            .await
            .map_err(storage_error)?;
        super::voice_history::migrate(&mut connection).await?;
        let catalog_connection = open(&path).await.map_err(ThreadStoreError::Storage)?;
        drop(connection);
        Ok(Self {
            queries: ThreadQueries::default(),
            writer: ThreadQueries::default(),
            path,
            connection: db,
            catalog_connection,
        })
    }

    #[cfg(test)]
    pub(super) async fn with_writer_handle(
        &self,
        install: impl FnOnce(&mut sqlx::sqlite::LockedSqliteHandle<'_>),
    ) {
        let mut writer = self.writer.connection(&self.path).await.unwrap();
        let mut handle = writer.as_mut().unwrap().lock_handle().await.unwrap();
        install(&mut handle);
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Reads a bounded page of committed completions for application-side reconciliation.
    /// Advance past failed entries to let independent completions make progress.
    pub async fn pending_turn_completions(
        &self,
        after_id: i64,
    ) -> Result<Vec<super::ThreadCompletion>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        super::thread_completions::pending(&mut connection, after_id).await
    }

    /// Acknowledge only after the application's durable side effects have completed.
    pub async fn acknowledge_turn_completion(&self, id: i64) -> Result<(), ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        super::thread_completions::acknowledge(&mut connection, id).await
    }

    /// Finds legacy Threads that still need a catalog row without reading their histories.
    pub async fn missing_catalog_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        self.catalog_thread_ids(
            "SELECT streams.thread_id FROM thread_streams AS streams
             WHERE streams.current_sequence > 0 AND NOT EXISTS (
                 SELECT 1 FROM thread_catalog AS catalog
                 WHERE catalog.thread_id = streams.thread_id AND catalog.record_version = 2
             ) ORDER BY streams.thread_id",
        )
        .await
    }

    /// Finds only Threads with durable work that must resume during startup.
    pub async fn startup_recovery_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        self.catalog_thread_ids(
            "SELECT thread_id FROM thread_catalog
             WHERE requires_startup_recovery = 1 ORDER BY session_id, thread_id",
        )
        .await
    }

    async fn catalog_thread_ids(&self, sql: &str) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let mut connection = self.catalog_connection.lock().await;

        sqlx::query(sqlx::AssertSqlSafe(sql))
            .fetch_all(&mut *connection)
            .await
            .map(|rows| {
                rows.into_iter()
                    .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            })
            .map_err(storage_error)?
            .map(|row| ThreadId::new(row.map_err(storage_error)?).map_err(storage_error))
            .collect()
    }
}

// A caller holding this database handle can also use the independent usage port.
#[async_trait::async_trait]
impl UsageStore for SqliteThreadStore {
    async fn session_label(
        &self,
        session: &SessionId,
    ) -> Result<Option<ash_protocol::ModelUsageLabel>, UsageStoreError> {
        let mut connection = self.connection.lock().await;
        super::usage::session_label(&mut connection, session).await
    }

    async fn clear_usage(&self) -> Result<u64, UsageStoreError> {
        let mut connection = self.connection.lock().await;
        super::usage::clear(&mut connection).await
    }

    async fn record_usage(
        &self,
        access: ash_protocol::SessionAccess,
        event: ModelUsageEvent,
    ) -> Result<(), UsageStoreError> {
        super::usage::record(&self.writer, &self.path, access, &event).await
    }

    async fn visit_model_usage(
        &self,
        range: std::ops::Range<u64>,
        access: Option<ash_protocol::SessionAccess>,
        visit: &mut (dyn FnMut(ModelUsageEvent) -> Result<(), UsageStoreError> + Send),
    ) -> Result<(), UsageStoreError> {
        let mut connection = self.catalog_connection.lock().await;
        super::usage::visit_range(&mut connection, range, access, visit).await
    }
}

#[async_trait::async_trait]
impl ThreadStore for SqliteThreadStore {
    async fn environment_ids(
        &self,
        session_id: &SessionId,
        registered: &[RegisteredEnvironmentId],
    ) -> Result<Vec<EnvironmentIdPair>, ThreadStoreError> {
        self.queries
            .environment_ids(&self.path, session_id, registered)
            .await
    }

    async fn history_index_sequence(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<u64>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        super::thread_history::sequence(&mut connection, thread_id).await
    }
    async fn read_history_page(
        &self,
        thread_id: &ThreadId,
        window: &ash_thread_store::ThreadHistoryWindow,
    ) -> Result<Option<ash_thread_store::ThreadHistoryPage>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await.map_err(storage_error)?;
        let result = super::thread_history::read(&mut transaction, thread_id, window).await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(result)
    }
    async fn read_history_item(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ThreadId,
        turn_id: &ash_protocol::TurnId,
        ordinal: u32,
    ) -> Result<Option<Option<ash_protocol::ThreadItem>>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await.map_err(storage_error)?;
        let result = super::thread_history::read_item(
            &mut transaction,
            session_id,
            thread_id,
            turn_id,
            ordinal,
        )
        .await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(result)
    }
    async fn backfill_history_index(
        &self,
        index: &ash_thread_store::ThreadHistoryIndexUpdate,
    ) -> Result<(), ThreadStoreError> {
        let mut slot = self.writer.connection(&self.path).await?;
        let mut transaction = slot
            .as_mut()
            .expect("initialized connection")
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;

        let actual = sqlx::query_scalar::<_, i64>(
            "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
        )
        .bind(index.thread.thread_id.as_str())
        .fetch_one(&mut *transaction)
        .await
        .map_err(storage_error)?;
        let actual = from_sql_integer(actual).map_err(storage_error)?;
        if actual != index.thread.sequence {
            return Err(ThreadStoreError::SequenceConflict {
                expected: index.thread.sequence,
                actual,
            });
        }
        super::thread_history::write(&mut transaction, index, actual).await?;
        transaction.commit().await.map_err(storage_error)
    }

    async fn recent_tool_calls(
        &self,
        query: &ash_thread_store::RecentToolCallsQuery,
    ) -> Result<ash_thread_store::RecentToolCalls, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        // Rank within Sessions before applying aggregate budgets. Each selected Session gets its
        // newest command first; a busy chat cannot consume the entire history scan.

        let rows = sqlx::query(
                "WITH local_threads AS MATERIALIZED (
                SELECT catalog.session_id, catalog.thread_id FROM thread_catalog AS catalog
                WHERE json_extract(catalog.record_json, '$.execution_target.type') = 'local'
                  AND json_extract(catalog.record_json, '$.execution_target.root') = ?1
                  AND NOT EXISTS (SELECT 1 FROM remote_history_bindings AS remote
                                  WHERE remote.thread_id = catalog.thread_id)
            ), completed AS MATERIALIZED (
                SELECT events.thread_id,
                       json_extract(records.record_json, '$.event.item.toolCallId') AS call_id,
                       json_extract(records.record_json, '$.event.item.turnId') AS turn_id,
                       MAX(events.sequence) AS sequence
                FROM local_threads AS threads
                JOIN thread_events AS events ON events.thread_id = threads.thread_id
                JOIN history_records AS records ON records.digest = events.record_digest
                WHERE json_extract(records.record_json, '$.event.type') = 'itemCompleted'
                  AND json_extract(records.record_json, '$.event.item.type') = 'toolResult'
                  AND json_extract(records.record_json, '$.event.item.isError') = 0
                  AND json_extract(records.record_json, '$.recordedAt') <= ?3
                GROUP BY events.thread_id, call_id, turn_id
            ), eligible AS MATERIALIZED (
                SELECT threads.session_id, events.thread_id, events.sequence,
                       records.record_json, records.digest,
                       json_extract(records.record_json, '$.recordedAt') AS recorded_at,
                       length(CAST(json_extract(records.record_json, '$.event.item.argumentsJson') AS BLOB)) AS bytes
                FROM local_threads AS threads
                JOIN thread_events AS events ON events.thread_id = threads.thread_id
                JOIN history_records AS records ON records.digest = events.record_digest
                JOIN completed ON completed.thread_id = events.thread_id
                  AND completed.call_id = json_extract(records.record_json, '$.event.item.toolCallId')
                  AND completed.turn_id = json_extract(records.record_json, '$.event.item.turnId')
                  AND completed.sequence > events.sequence
                WHERE json_extract(records.record_json, '$.recordedAt') BETWEEN ?2 AND ?3
                  AND json_extract(records.record_json, '$.event.type') = 'itemCompleted'
                  AND json_extract(records.record_json, '$.event.item.type') = 'toolCall'
                  AND json_extract(records.record_json, '$.event.item.name')
                      IN ('exec_command', 'shell', 'run_command', 'shell-command', 'shell-session')
                  AND bytes <= ?4
            ), recent_sessions AS (
                SELECT session_id FROM eligible GROUP BY session_id
                ORDER BY MAX(recorded_at) DESC, session_id LIMIT ?5
            ), ranked AS (
                SELECT eligible.*, ROW_NUMBER() OVER (
                    PARTITION BY session_id ORDER BY recorded_at DESC, thread_id, sequence DESC
                ) AS command_rank
                FROM eligible WHERE session_id IN (SELECT session_id FROM recent_sessions)
            ), budgeted AS (
                SELECT ranked.*, SUM(bytes) OVER (
                    ORDER BY command_rank, recorded_at DESC, session_id, thread_id, sequence DESC
                    ROWS UNBOUNDED PRECEDING
                ) AS total_bytes,
                ROW_NUMBER() OVER (
                    ORDER BY command_rank, recorded_at DESC, session_id, thread_id, sequence DESC
                ) AS total_rank
                FROM ranked WHERE command_rank <= ?6
            ), coverage AS (
                SELECT (SELECT COUNT(DISTINCT session_id) FROM eligible) AS sessions_available,
                       (SELECT COUNT(*) FROM ranked) AS commands_available
            )
            SELECT budgeted.session_id, budgeted.thread_id, budgeted.sequence,
                   budgeted.record_json, budgeted.digest,
                   coverage.sessions_available, coverage.commands_available
            FROM coverage LEFT JOIN budgeted ON total_bytes <= ?7 AND total_rank <= ?8
            ORDER BY command_rank, recorded_at DESC, session_id, thread_id, sequence DESC",
            ).bind(query
                        .root
                        .to_str()
                        .ok_or_else(|| storage_error("history root is not UTF-8"))?).bind(to_sql_integer(query.since_unix_ms).map_err(ThreadStoreError::Storage)?).bind(to_sql_integer(query.until_unix_ms).map_err(ThreadStoreError::Storage)?).bind(ash_thread_store::MAX_RECENT_ARGUMENT_BYTES as i64).bind(i64::from(query.sessions)).bind(i64::from(query.commands_per_session)).bind(ash_thread_store::MAX_RECENT_ARGUMENT_TOTAL_BYTES as i64).bind(ash_thread_store::MAX_RECENT_TOOL_CALLS as i64).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                    Ok((
                        row.try_get::<Option<String>,_>(0)?,
                        row.try_get::<Option<String>,_>(1)?,
                        row.try_get::<Option<i64>,_>(2)?,
                        row.try_get::<Option<String>,_>(3)?,
                        row.try_get::<Option<String>,_>(4)?,
                        row.try_get::<i64,_>(5)?,
                        row.try_get::<i64,_>(6)?,
                    ))
                }))
            .map_err(storage_error)?;
        let mut result = ash_thread_store::RecentToolCalls::default();
        for row in rows {
            let (session_id, thread_id, sequence, json, digest, sessions, commands) =
                row.map_err(storage_error)?;
            result.sessions_available =
                from_sql_integer(sessions).map_err(ThreadStoreError::Storage)?;
            result.commands_available =
                from_sql_integer(commands).map_err(ThreadStoreError::Storage)?;
            if let (Some(session_id), Some(thread_id), Some(sequence), Some(json), Some(digest)) =
                (session_id, thread_id, sequence, json, digest)
            {
                let event = super::history::decode_record(&json, &digest)?;
                if event.thread_id.as_str() != thread_id
                    || event.sequence
                        != from_sql_integer(sequence).map_err(ThreadStoreError::Storage)?
                {
                    return Err(storage_error(
                        "history metadata disagrees with its envelope",
                    ));
                }
                let session_id = SessionId::new(session_id).map_err(storage_error)?;
                if let Some(call) =
                    ash_thread_store::RecentToolCall::from_event(&session_id, &event)
                {
                    result.calls.push(call);
                }
            }
        }
        Ok(result)
    }
    async fn execution_binding(
        &self,
        thread_id: &ThreadId,
    ) -> Result<ash_thread_store::ThreadExecutionBinding, ThreadStoreError> {
        super::handoff::execution_binding(&mut *self.connection.lock().await, thread_id).await
    }
    async fn pending_checkpoint_cleanup(
        &self,
    ) -> Result<Vec<(String, ash_protocol::RepositoryCheckpoint)>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;

        sqlx::query(
                "SELECT cleanup_key, checkpoint_json FROM history_checkpoint_cleanup ORDER BY cleanup_key",
            ).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                Ok((row.try_get::<String,_>(0)?, row.try_get::<String,_>(1)?))
            }))
            .map_err(storage_error)?
            .map(|row| {
                let (key, json) = row.map_err(storage_error)?;
                Ok((key, serde_json::from_str(&json).map_err(storage_error)?))
            })
            .collect()
    }
    async fn acknowledge_checkpoint_cleanup(&self, key: &str) -> Result<(), ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        sqlx::query("DELETE FROM history_checkpoint_cleanup WHERE cleanup_key = ?1")
            .bind(&key)
            .execute(&mut *connection)
            .await
            .map_err(storage_error)?;
        Ok(())
    }

    async fn load_range(
        &self,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ash_thread_store::ThreadEventPage, ThreadStoreError> {
        self.queries
            .load_range(&self.path, thread_id, after, limit)
            .await
    }

    async fn read_voice_events(
        &self,
        thread_id: &ThreadId,
        after: u64,
        through: Option<u64>,
        filter: &ash_protocol::VoiceHistoryFilter,
        limit: usize,
    ) -> Result<ash_thread_store::ThreadEventPage, ThreadStoreError> {
        super::voice_history::read(
            &mut *self.connection.lock().await,
            thread_id,
            after,
            through,
            filter,
            limit,
        )
        .await
    }

    async fn load_history_prefix(
        &self,
        prefix: &ash_protocol::HistoryPrefixRef,
    ) -> Result<ash_history::HistoryPrefix, ThreadStoreError> {
        super::history::read_prefix(&mut *self.connection.lock().await, prefix).await
    }
    async fn list_session_thread_ids(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let mut connection = self.catalog_connection.lock().await;

        sqlx::query("SELECT thread_id FROM thread_catalog WHERE session_id = ?1 ORDER BY thread_id")
            .bind(session_id.as_str())
            .fetch_all(&mut *connection)
            .await
            .map(|rows| {
                rows.into_iter()
                    .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            })
            .map_err(storage_error)?
            .map(|row| ThreadId::new(row.map_err(storage_error)?).map_err(storage_error))
            .collect()
    }
    async fn list_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;

        sqlx::query(
            "SELECT thread_id FROM thread_streams
                 WHERE current_sequence > 0 ORDER BY thread_id",
        )
        .fetch_all(&mut *connection)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
        })
        .map_err(storage_error)?
        .map(|row| {
            ThreadId::new(row.map_err(storage_error)?)
                .map_err(|error| ThreadStoreError::Storage(error.to_string()))
        })
        .collect()
    }

    async fn list_catalog(&self) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
        let mut connection = self.catalog_connection.lock().await;
        query_catalog(
            &mut connection,
            "ORDER BY catalog.session_id, catalog.thread_id",
            &[],
        )
        .await
    }

    async fn list_sessions(&self) -> Result<Vec<Session>, ThreadStoreError> {
        let mut connection = self.catalog_connection.lock().await;
        let missing = sqlx::query(
            "SELECT catalog.session_id FROM thread_catalog AS catalog
                 WHERE NOT EXISTS (
                     SELECT 1 FROM session_catalog AS sessions
                     WHERE sessions.session_id = catalog.session_id
                 ) LIMIT 1",
        )
        .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)?;
        if let Some(session_id) = missing {
            return Err(ThreadStoreError::SessionCatalogDamaged(
                SessionId::new(session_id).map_err(storage_error)?,
            ));
        }

        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT session_id, record_json, record_version, record_digest
                 FROM session_catalog WHERE {LISTED_SESSION} ORDER BY session_id"
        )))
        .fetch_all(&mut *connection)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                    Ok((
                        row.try_get::<String, _>(0)?,
                        row.try_get::<String, _>(1)?,
                        row.try_get::<i64, _>(2)?,
                        row.try_get::<String, _>(3)?,
                    ))
                })
        })
        .map_err(storage_error)?;
        let mut sessions = Vec::new();
        for row in rows {
            let (session_id, json, version, digest) = row.map_err(storage_error)?;
            let session_id = SessionId::new(session_id).map_err(storage_error)?;
            sessions.push(
                decode_session_catalog(&mut connection, &session_id, &json, version, &digest)
                    .await?,
            );
        }
        Ok(sessions)
    }

    async fn list_sessions_by_ids(
        &self,
        ids: &[SessionId],
    ) -> Result<Vec<Session>, ThreadStoreError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut connection = self.catalog_connection.lock().await;
        let mut transaction = connection.begin().await.map_err(storage_error)?;
        let sql = format!(
            "SELECT session_id, record_json, record_version, record_digest FROM session_catalog
             WHERE session_id IN ({}) AND {LISTED_SESSION} ORDER BY session_id",
            vec!["?"; ids.len()].join(",")
        );
        let sessions = {
            let rows = ids
                .iter()
                .fold(sqlx::query(sqlx::AssertSqlSafe(sql)), |query, id| {
                    query.bind(id.as_str())
                })
                .fetch_all(&mut *transaction)
                .await
                .map(|rows| {
                    rows.into_iter()
                        .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                            Ok((
                                row.try_get::<String, _>(0)?,
                                row.try_get::<String, _>(1)?,
                                row.try_get::<i64, _>(2)?,
                                row.try_get::<String, _>(3)?,
                            ))
                        })
                })
                .map_err(storage_error)?;
            let mut sessions = Vec::new();
            for row in rows {
                let (id, json, version, digest) = row.map_err(storage_error)?;
                sessions.push(
                    decode_session_catalog(
                        &mut transaction,
                        &SessionId::new(id).map_err(storage_error)?,
                        &json,
                        version,
                        &digest,
                    )
                    .await?,
                );
            }
            sessions
        };
        transaction.commit().await.map_err(storage_error)?;
        Ok(sessions)
    }

    async fn list_sessions_page(
        &self,
        query: &ash_thread_store::SessionCatalogQuery,
    ) -> Result<ash_thread_store::SessionCatalogPage, ThreadStoreError> {
        let mut connection = self.catalog_connection.lock().await;
        let access = query.access.map(|access| match access {
            ash_protocol::SessionAccess::Profile => "profile",
            ash_protocol::SessionAccess::Workspace => "workspace",
        });
        // User text is data, including FTS operators and quotes. Match each term
        // as a literal prefix within one message, never across unrelated turns.
        let words = query
            .search
            .as_deref()
            .map(|text| text.split_whitespace().collect::<Vec<_>>());
        let title_terms = words
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(storage_error)?;
        let message_terms = words.as_ref().map(|words| {
            words
                .iter()
                .map(|word| format!("\"{}\"*", word.replace('"', "\"\"")))
                .collect::<Vec<_>>()
                .join(" AND ")
        });
        let after = query.after.as_ref().map(|cursor| {
            (
                i64::try_from(cursor.status_changed_at_unix_ms).unwrap_or(i64::MAX),
                cursor.session_id.as_str(),
            )
        });
        let seek = if after.is_some() {
            "AND (status_changed_at_unix_ms, session_id) < (?4, ?5)"
        } else {
            "AND ?4 IS NULL AND ?5 IS NULL"
        };

        let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
            "WITH page AS MATERIALIZED (
                SELECT session_id, record_json, record_version, record_digest, status_changed_at_unix_ms
                FROM session_catalog WHERE {LISTED_SESSION}
                AND CASE WHEN json_valid(record_json) THEN
                    (?1 IS NULL OR json_extract(record_json, '$.access') = ?1)
                    AND (?2 IS NULL OR (json_extract(record_json, '$.status') = 'archived') = ?2)
                     AND (?6 IS NULL OR NOT EXISTS (
                         SELECT 1 FROM json_each(?6) AS term
                         WHERE instr(lower(json_extract(session_catalog.record_json, '$.title')), lower(term.value)) = 0
                         AND NOT EXISTS (
                             SELECT 1 FROM json_each(session_catalog.record_json, '$.threads') AS chat
                             WHERE instr(lower(json_extract(chat.value, '$.title')), lower(term.value)) > 0
                         )
                     ) OR session_id IN (
                         SELECT catalog.session_id FROM session_message_search
                         JOIN session_search_keys AS keys ON keys.id = session_message_search.rowid
                         JOIN thread_catalog AS catalog ON catalog.thread_id = keys.thread_id
                         WHERE session_message_search MATCH ?7
                     ))
                ELSE 1 END
                {seek}
                ORDER BY status_changed_at_unix_ms DESC, session_id DESC LIMIT ?3
             )
             SELECT page.session_id, page.record_json, page.record_version, page.record_digest, binding.host, binding.root
             FROM page LEFT JOIN remote_history_bindings AS binding ON binding.thread_id = (
                SELECT member.thread_id FROM thread_catalog AS member
                JOIN remote_history_bindings USING (thread_id)
                WHERE member.session_id = page.session_id
                ORDER BY (member.thread_id = page.session_id) DESC, member.thread_id LIMIT 1
             )
             ORDER BY page.status_changed_at_unix_ms DESC, page.session_id DESC"
        ))).bind(&access).bind(&query.archived).bind(i64::from(query.limit.get()) + 1).bind(after.map(|key| key.0)).bind(after.map(|key| key.1)).bind(&title_terms).bind(&message_terms).fetch_all(&mut *connection).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                    Ok((
                        row.try_get::<String,_>(0)?,
                        row.try_get::<String,_>(1)?,
                        row.try_get::<i64,_>(2)?,
                        row.try_get::<String,_>(3)?,
                        row.try_get::<Option<String>,_>(4)?,
                        row.try_get::<Option<String>,_>(5)?,
                    ))
                }))
            .map_err(storage_error)?;
        let mut sessions = Vec::new();
        for row in rows {
            let (id, json, version, digest, host, root) = row.map_err(storage_error)?;
            let id = SessionId::new(id).map_err(storage_error)?;
            let mut session =
                verify_session_catalog(&mut connection, &id, &json, version, &digest).await?;
            if let Some(host) = host {
                ash_thread_store::ThreadExecutionBinding::Remote { host, root }
                    .apply(&mut session.execution_target);
            }
            sessions.push(session);
        }
        Ok(ash_thread_store::SessionCatalogPage::from_window(
            sessions,
            query.limit,
        ))
    }

    async fn read_session(
        &self,
        session_id: &SessionId,
    ) -> Result<Option<Session>, ThreadStoreError> {
        let mut connection = self.catalog_connection.lock().await;
        let row = sqlx::query(
            "SELECT record_json, record_version, record_digest
                 FROM session_catalog WHERE session_id = ?1",
        )
        .bind(session_id.as_str())
        .try_map(|row: sqlx::sqlite::SqliteRow| {
            Ok((
                row.try_get::<String, _>(0)?,
                row.try_get::<i64, _>(1)?,
                row.try_get::<String, _>(2)?,
            ))
        })
        .fetch_optional(&mut *connection)
        .await
        .map_err(storage_error)?;
        if let Some((json, version, digest)) = row {
            return decode_session_catalog(&mut connection, session_id, &json, version, &digest)
                .await
                .map(Some);
        }
        let has_threads = sqlx::query("SELECT 1 FROM thread_catalog WHERE session_id = ?1 LIMIT 1")
            .bind(session_id.as_str())
            .try_map(|_| Ok(()))
            .fetch_optional(&mut *connection)
            .await
            .map_err(storage_error)?
            .is_some();
        if has_threads {
            Err(ThreadStoreError::SessionCatalogDamaged(session_id.clone()))
        } else {
            Ok(None)
        }
    }

    async fn session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
        let mut connection = self.catalog_connection.lock().await;
        query_catalog(
            &mut connection,
            "WHERE catalog.session_id = ?1 ORDER BY catalog.thread_id",
            &[session_id.as_str()],
        )
        .await
    }

    async fn backfill_catalog(&self, record: &ThreadCatalogRecord) -> Result<(), ThreadStoreError> {
        let mut slot = self.writer.connection(&self.path).await?;
        let mut transaction = slot
            .as_mut()
            .expect("initialized connection")
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;

        let current_sequence = sqlx::query_scalar::<_, i64>(
            "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
        )
        .bind(record.thread.thread_id.as_str())
        .fetch_one(&mut *transaction)
        .await
        .map_err(storage_error)
        .and_then(|value| from_sql_integer(value).map_err(ThreadStoreError::Storage))?;
        if current_sequence != record.sequence {
            return Err(ThreadStoreError::SequenceConflict {
                expected: record.sequence,
                actual: current_sequence,
            });
        }
        write_catalog(&mut transaction, record).await?;
        match write_session_catalog(&mut transaction, &record.session_id).await {
            Ok(()) => {}
            Err(ThreadStoreError::CatalogDamaged(_)) => {
                sqlx::query("DELETE FROM session_catalog WHERE session_id = ?1")
                    .bind(record.session_id.as_str())
                    .execute(&mut *transaction)
                    .await
                    .map_err(storage_error)?;
            }
            Err(error) => return Err(error),
        }
        super::graph::write_binding(&mut transaction, record).await?;
        transaction.commit().await.map_err(storage_error)
    }

    async fn rebuild_session(&self, session_id: &SessionId) -> Result<(), ThreadStoreError> {
        let mut slot = self.writer.connection(&self.path).await?;
        let mut transaction = slot
            .as_mut()
            .expect("initialized connection")
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;

        write_session_catalog(&mut transaction, session_id).await?;
        transaction.commit().await.map_err(storage_error)
    }

    async fn delete_session(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;
        let thread_ids = {
            sqlx::query(
                "SELECT thread_id FROM thread_catalog
                     WHERE session_id = ?1 ORDER BY thread_id",
            )
            .bind(session_id.as_str())
            .fetch_all(&mut *transaction)
            .await
            .map(|rows| {
                rows.into_iter()
                    .map(|row: sqlx::sqlite::SqliteRow| row.try_get::<String, _>(0))
            })
            .map_err(storage_error)?
            .map(|row| {
                ThreadId::new(row.map_err(storage_error)?)
                    .map_err(|error| ThreadStoreError::Storage(error.to_string()))
            })
            .collect::<Result<Vec<_>, _>>()?
        };
        for thread_id in &thread_ids {
            let commits = super::git_turn_commits::list_commits(&mut transaction, thread_id)
                .await
                .map_err(storage_error)?;
            git_turn_changes::require_settled_publications(&commits).map_err(storage_error)?;
            sqlx::query("DELETE FROM thread_history_prefixes WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            sqlx::query("DELETE FROM agent_threads WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            sqlx::query("DELETE FROM turn_commits WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            sqlx::query("DELETE FROM turn_change_sets WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            sqlx::query("DELETE FROM thread_catalog WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            sqlx::query("DELETE FROM thread_events WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            sqlx::query("DELETE FROM thread_batches WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            sqlx::query("DELETE FROM thread_streams WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
        }
        sqlx::query("DELETE FROM session_catalog WHERE session_id = ?1")
            .bind(session_id.as_str())
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        super::usage::forget_session(&mut transaction, session_id)
            .await
            .map_err(storage_error)?;
        super::history::collect(&mut transaction).await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(thread_ids)
    }

    async fn load(&self, thread_id: &ThreadId) -> Result<Vec<StoredEvent>, ThreadStoreError> {
        let mut connection = self.connection.lock().await;
        let mut transaction = connection.begin().await.map_err(storage_error)?;
        let current_sequence =
            sqlx::query("SELECT current_sequence FROM thread_streams WHERE thread_id = ?1")
                .bind(thread_id.as_str())
                .try_map(|row: sqlx::sqlite::SqliteRow| row.try_get::<i64, _>(0))
                .fetch_optional(&mut *transaction)
                .await
                .map_err(storage_error)?
                .map(from_sql_integer)
                .transpose()
                .map_err(ThreadStoreError::Storage)?;
        let events = {
            let rows = sqlx::query(
                    "SELECT events.sequence, events.event_id, events.schema_version, records.record_json, records.digest
                     FROM thread_events AS events JOIN history_records AS records ON records.digest = events.record_digest WHERE events.thread_id = ?1 ORDER BY events.sequence",
                ).bind(thread_id.as_str()).fetch_all(&mut *transaction).await.map(|rows|rows.into_iter().map(|row:sqlx::sqlite::SqliteRow| -> sqlx::Result<_>  {
                    Ok((
                        row.try_get::<i64,_>(0)?,
                        row.try_get::<String,_>(1)?,
                        row.try_get::<u32,_>(2)?,
                        row.try_get::<String,_>(3)?,
                        row.try_get::<String,_>(4)?,
                    ))
                }))
                .map_err(storage_error)?;
            let mut events = Vec::new();
            for row in rows {
                let (sequence, event_id, schema_version, envelope, digest) =
                    row.map_err(storage_error)?;
                let sequence = from_sql_integer(sequence).map_err(ThreadStoreError::Storage)?;
                let event = super::history::decode_record(&envelope, &digest)?;
                if event.sequence != sequence
                    || event.event_id.0 != event_id
                    || event.schema_version != schema_version
                {
                    return Err(ThreadStoreError::Storage(
                        "Thread history row metadata disagrees with its envelope".into(),
                    ));
                }
                events.push(event);
            }
            events
        };
        validate_loaded(thread_id, &events)?;
        let loaded_sequence = events.last().map_or(0, |event| event.sequence);
        match current_sequence {
            Some(current_sequence) if current_sequence == loaded_sequence => {}
            None if events.is_empty() => {}
            _ => {
                return Err(ThreadStoreError::Storage(
                    "Thread stream sequence disagrees with its durable event tail".into(),
                ));
            }
        }
        transaction.commit().await.map_err(storage_error)?;
        Ok(events)
    }

    async fn append_batch(
        &self,
        batch: &ThreadEventBatch,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        self.append_batch_conditionally(batch, None).await
    }

    async fn bind_session_directory(
        &self,
        session: &SessionId,
        batches: &[&ThreadEventBatch],
    ) -> Result<(), ThreadStoreError> {
        let mut slot = self.writer.connection(&self.path).await?;
        let mut tx = slot
            .as_mut()
            .expect("initialized connection")
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;

        let members = transaction_catalog(
            &mut tx,
            "WHERE catalog.session_id = ?1",
            &[session.as_str()],
        )
        .await?;
        ash_thread_store::validate_session_directory_binding(session, &members, batches)?;
        let imported: bool = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM remote_history_bindings JOIN thread_catalog
                    USING(thread_id) WHERE session_id = ?1)",
        )
        .bind(session.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(storage_error)?;
        if imported {
            return Err(ThreadStoreError::InvalidBatch(
                "Imported Threads retain their execution authority".into(),
            ));
        }
        for batch in batches {
            Self::write_batch(&mut tx, batch, true).await?;
        }
        write_session_catalog(&mut tx, session).await?;
        tx.commit().await.map_err(storage_error)
    }

    async fn append_batch_with_precondition(
        &self,
        batch: &ThreadEventBatch,
        precondition: &ash_thread_store::ThreadEventPrecondition,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        self.append_batch_conditionally(batch, Some(precondition))
            .await
    }
}

impl SqliteThreadStore {
    async fn append_batch_conditionally(
        &self,
        batch: &ThreadEventBatch,
        precondition: Option<&ash_thread_store::ThreadEventPrecondition>,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        let mut slot = self.writer.connection(&self.path).await?;
        let mut transaction = slot
            .as_mut()
            .expect("initialized connection")
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(storage_error)?;

        if let Some(precondition) = precondition {
            super::thread_pull_requests::validate_admission(&mut transaction, batch, precondition)
                .await?;
        }
        let result = Self::write_batch(&mut transaction, batch, false).await?;
        transaction.commit().await.map_err(storage_error)?;
        Ok(result)
    }

    async fn write_batch(
        transaction: &mut sqlx::SqliteConnection,
        batch: &ThreadEventBatch,
        session_binding: bool,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        sqlx::query(
            "INSERT OR IGNORE INTO thread_streams (thread_id, current_sequence)
                 VALUES (?1, 0)",
        )
        .bind(batch.thread_id.as_str())
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        let actual = sqlx::query_scalar::<_, i64>(
            "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
        )
        .bind(batch.thread_id.as_str())
        .fetch_one(&mut *transaction)
        .await
        .map_err(storage_error)
        .and_then(|value| from_sql_integer(value).map_err(ThreadStoreError::Storage))?;
        let result = validate_append_batch(batch, actual)?;
        if actual == 0 && batch.thread_id.as_str() != batch.catalog.session_id.as_str() {
            let root = transaction_catalog(
                transaction,
                "WHERE catalog.thread_id = ?1",
                &[batch.catalog.session_id.as_str()],
            )
            .await?;
            ash_thread_store::validate_new_thread_directory(root.first(), &batch.catalog)?;
        }
        if !session_binding
            && batch.events.iter().any(|stored| {
                matches!(
                    stored.event,
                    ash_protocol::ThreadEvent::ThreadDirectoryChanged { .. }
                )
            })
        {
            let admissible: bool = sqlx::query_scalar::<_, bool>(
                "SELECT COUNT(*) = 1
                   AND EXISTS(SELECT 1 FROM thread_catalog WHERE session_id = ?1 AND thread_id = ?2)
                   AND NOT EXISTS(SELECT 1 FROM remote_history_bindings WHERE thread_id = ?2)
                 FROM thread_catalog WHERE session_id = ?1",
            )
            .bind(batch.catalog.session_id.as_str())
            .bind(batch.thread_id.as_str())
            .fetch_one(&mut *transaction)
            .await
            .map_err(storage_error)?;
            if !admissible {
                return Err(ThreadStoreError::InvalidBatch(
                    "Directory change requires a local single-conversation Session".into(),
                ));
            }
        }
        for prefix in &batch.history_prefixes {
            super::history::write_prefix(transaction, prefix).await?;
        }
        let duplicate_batch = sqlx::query_scalar::<_, i64>(
            "SELECT 1 FROM thread_batches WHERE thread_id = ?1 AND batch_id = ?2",
        )
        .bind(batch.thread_id.as_str())
        .bind(&batch.batch_id)
        .fetch_optional(&mut *transaction)
        .await
        .map_err(storage_error)?
        .is_some();
        if duplicate_batch {
            return Err(ThreadStoreError::InvalidBatch(
                "batch ID already exists".into(),
            ));
        }
        for event in &batch.events {
            let duplicate_event =
                sqlx::query_scalar::<_, i64>("SELECT 1 FROM thread_events WHERE event_id = ?1")
                    .bind(&event.event_id.0)
                    .fetch_optional(&mut *transaction)
                    .await
                    .map_err(storage_error)?
                    .is_some();
            if duplicate_event {
                return Err(ThreadStoreError::InvalidBatch(
                    "event ID already exists".into(),
                ));
            }
        }
        sqlx::query(
            "INSERT INTO thread_batches
                 (thread_id, batch_id, expected_sequence, event_count)
                 VALUES (?1, ?2, ?3, ?4)",
        )
        .bind(batch.thread_id.as_str())
        .bind(&batch.batch_id)
        .bind(to_sql_integer(batch.expected_sequence).map_err(ThreadStoreError::Storage)?)
        .bind(to_sql_integer(batch.events.len() as u64).map_err(ThreadStoreError::Storage)?)
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        for event in &batch.events {
            let record_digest = super::history::write_record(transaction, event).await?;
            super::history::bind_prefix(transaction, event).await?;
            sqlx::query(
                "INSERT INTO thread_events
                     (thread_id, sequence, event_id, schema_version, record_digest)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .bind(batch.thread_id.as_str())
            .bind(to_sql_integer(event.sequence).map_err(ThreadStoreError::Storage)?)
            .bind(&event.event_id.0)
            .bind(event.schema_version)
            .bind(record_digest)
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        }
        let updated = sqlx::query(
            "UPDATE thread_streams SET current_sequence = ?1
                 WHERE thread_id = ?2 AND current_sequence = ?3",
        )
        .bind(to_sql_integer(result.committed_sequence).map_err(ThreadStoreError::Storage)?)
        .bind(batch.thread_id.as_str())
        .bind(to_sql_integer(batch.expected_sequence).map_err(ThreadStoreError::Storage)?)
        .execute(&mut *transaction)
        .await
        .map_err(storage_error)?;
        if updated.rows_affected() != 1 {
            return Err(ThreadStoreError::SequenceConflict {
                expected: batch.expected_sequence,
                actual,
            });
        }
        let moved_from = batch.events.iter().find_map(|stored| match &stored.event {
            ash_protocol::ThreadEvent::ThreadMovedToSession {
                source_session_id,
                destination_session_id,
                ..
            } => Some((source_session_id, destination_session_id)),
            _ => None,
        });
        if let Some((source, destination)) = moved_from {
            let current: String = sqlx::query_scalar::<_, String>(
                "SELECT session_id FROM thread_catalog WHERE thread_id = ?1",
            )
            .bind(batch.thread_id.as_str())
            .fetch_one(&mut *transaction)
            .await
            .map_err(storage_error)?;
            let target = transaction_catalog(
                transaction,
                "WHERE catalog.session_id = ?1 AND catalog.thread_id = ?1",
                &[destination.as_str()],
            )
            .await?;
            let source_threads = transaction_catalog(
                transaction,
                // The moving Thread's stream sequence has advanced. Its replacement
                // catalog record is written below; only its peers are needed here.
                "WHERE catalog.session_id = ?1 AND catalog.thread_id != ?2",
                &[source.as_str(), batch.thread_id.as_str()],
            )
            .await?;
            let imported: bool = sqlx::query_scalar::<_, bool>(
                "SELECT EXISTS(SELECT 1 FROM remote_history_bindings WHERE thread_id IN (?1, ?2))",
            )
            .bind(batch.thread_id.as_str())
            .bind(destination.as_str())
            .fetch_one(&mut *transaction)
            .await
            .map_err(storage_error)?;
            if batch.events.len() != 1
                || current != source.as_str()
                || &batch.catalog.session_id != destination
                || SessionSource::from_session_id(source).is_some()
                || SessionSource::from_session_id(destination).is_some()
                || imported
                || source_threads
                    .iter()
                    .any(|record| record.binding.source_thread_id() == Some(&batch.thread_id))
                || !source_threads.iter().any(|record| {
                    record.thread.thread_id.as_str() == source.as_str()
                        && record.thread.status == ash_protocol::ThreadStatus::Active
                })
                || !target.first().is_some_and(|root| {
                    root.thread.status == ash_protocol::ThreadStatus::Active
                        && root.execution_target == batch.catalog.execution_target
                })
            {
                return Err(ThreadStoreError::InvalidBatch(
                    "Thread move requires two active Sessions with the same execution target"
                        .into(),
                ));
            }
        }
        let session_changed = session_list_changed(transaction, &batch.catalog).await?;
        if let Some(index) = &batch.history_index {
            super::thread_history::write(transaction, index, batch.expected_sequence).await?;
            for event in &batch.events {
                if let ash_protocol::ThreadEvent::TurnCompleted { turn_id, .. } = &event.event
                    && let Some(entry) = index
                        .turns
                        .iter()
                        .find(|entry| &entry.turn.turn_id == turn_id)
                {
                    super::thread_completions::stage(
                        transaction,
                        &batch.catalog.session_id,
                        &batch.thread_id,
                        event.sequence,
                        &entry.turn,
                    )
                    .await?;
                }
            }
        }
        write_catalog(transaction, &batch.catalog).await?;
        if let Some((source, _)) = moved_from {
            super::graph::move_binding(transaction, &batch.catalog.binding, source).await?;
            write_session_catalog(transaction, source).await?;
        }
        if session_changed && !session_binding {
            write_session_catalog(transaction, &batch.catalog.session_id).await?;
        }
        // The first batch can contain both session creation and invocation facts.
        for event in &batch.events {
            if let Some(usage) =
                ModelUsageEvent::from_conversation_event(&event.event, event.recorded_at.0)
                    .map_err(storage_error)?
            {
                super::usage::insert_event(
                    Some(&batch.catalog.session_id),
                    transaction,
                    batch.catalog.access,
                    &usage,
                )
                .await
                .map_err(storage_error)?;
            }
        }
        if moved_from.is_none() {
            super::graph::write_binding(transaction, &batch.catalog).await?;
        }
        if batch.expected_sequence == 0
            && let Some(source) = batch.catalog.binding.source_thread_id()
        {
            if batch.thread_id.as_str() == batch.catalog.session_id.as_str() {
                // A new Session inherits every alias referenced by its copied prefix.
                sqlx::query(
                    "INSERT INTO session_environment_ids(session_id, mapping_json)
                     SELECT ?1, ids.mapping_json FROM session_environment_ids AS ids
                     JOIN thread_catalog AS source USING(session_id) WHERE source.thread_id = ?2",
                )
                .bind(batch.catalog.session_id.as_str())
                .bind(source.as_str())
                .execute(&mut *transaction)
                .await
                .map_err(storage_error)?;
            }
            // Forks and delegated branches retain imported execution authority, including an
            // unknown root. Otherwise making a branch would turn an unbound remote history
            // into an ordinary local Thread and bypass its explicit binding requirement.
            sqlx::query(
                "INSERT INTO remote_history_bindings (thread_id, source, host, root)
                 SELECT ?1, source, host, root FROM remote_history_bindings WHERE thread_id = ?2",
            )
            .bind(batch.thread_id.as_str())
            .bind(source.as_str())
            .execute(&mut *transaction)
            .await
            .map_err(storage_error)?;
        }
        Ok(result)
    }
}

// Thread catalog version 2 includes the selected model. Its existing outer manager
// remains authoritative when rebuilding newer Session cache formats.
async fn query_catalog(
    connection: &mut sqlx::SqliteConnection,
    filter: &str,
    params: &[&str],
) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
    let rows = params
        .iter()
        .fold(
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "SELECT catalog.thread_id, catalog.session_id, catalog.requires_startup_recovery,
                catalog.record_json, catalog.record_version, catalog.record_digest,
                streams.current_sequence
         FROM thread_catalog AS catalog
         JOIN thread_streams AS streams ON streams.thread_id = catalog.thread_id
         {filter}"
            ))),
            |q, param| q.bind(*param),
        )
        .fetch_all(&mut *connection)
        .await
        .map(|rows| {
            rows.into_iter()
                .map(|row: sqlx::sqlite::SqliteRow| -> sqlx::Result<_> {
                    Ok((
                        row.try_get::<String, _>(0)?,
                        row.try_get::<String, _>(1)?,
                        row.try_get::<i64, _>(2)?,
                        row.try_get::<String, _>(3)?,
                        row.try_get::<i64, _>(4)?,
                        row.try_get::<String, _>(5)?,
                        row.try_get::<i64, _>(6)?,
                    ))
                })
        })
        .map_err(storage_error)?;
    let mut records = Vec::new();
    for row in rows {
        let mut record = checked_record(row.map_err(storage_error)?)?;
        super::handoff::execution_binding(connection, &record.thread.thread_id)
            .await?
            .apply(&mut record.execution_target);
        records.push(record);
    }
    Ok(records)
}
type CatalogRow = (String, String, i64, String, i64, String, i64);
fn checked_record(row: CatalogRow) -> Result<ThreadCatalogRecord, ThreadStoreError> {
    let (
        thread_id,
        session_id,
        requires_recovery,
        record_json,
        record_version,
        record_digest,
        current_sequence,
    ) = row;
    let catalog_thread_id = ThreadId::new(thread_id.clone()).map_err(storage_error)?;
    if record_version != 2
        || ContentDigest::sha256(record_json.as_bytes()).as_str() != record_digest
    {
        return Err(ThreadStoreError::CatalogDamaged(catalog_thread_id));
    }
    let record = decode_thread_catalog(&record_json)
        .map_err(|_| ThreadStoreError::CatalogDamaged(catalog_thread_id.clone()))?;
    let current_sequence = from_sql_integer(current_sequence).map_err(ThreadStoreError::Storage)?;
    if record.thread.thread_id.as_str() != thread_id
        || record.session_id.as_str() != session_id
        || i64::from(record.requires_startup_recovery) != requires_recovery
        || record.sequence != current_sequence
        || record.thread.last_activity_at_unix_ms.is_none()
    {
        return Err(ThreadStoreError::CatalogDamaged(catalog_thread_id));
    }
    Ok(record)
}
async fn transaction_catalog(
    connection: &mut sqlx::SqliteConnection,
    filter: &'static str,
    params: &[&str],
) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
    // Only static WHERE clauses are interpolated. All identifiers from callers are bound.
    let sql = format!(
        "SELECT catalog.thread_id, catalog.session_id, catalog.requires_startup_recovery,
                catalog.record_json, catalog.record_version, catalog.record_digest,
                streams.current_sequence, remote.host, remote.root
         FROM thread_catalog AS catalog
         JOIN thread_streams AS streams ON streams.thread_id = catalog.thread_id
         LEFT JOIN remote_history_bindings AS remote ON remote.thread_id = catalog.thread_id
         {filter}"
    );
    type Row = (
        String,
        String,
        i64,
        String,
        i64,
        String,
        i64,
        Option<String>,
        Option<String>,
    );
    let mut query = sqlx::query_as::<_, Row>(sqlx::AssertSqlSafe(sql));
    for param in params {
        query = query.bind(*param);
    }
    query
        .fetch_all(connection)
        .await
        .map_err(storage_error)?
        .into_iter()
        .map(
            |(thread, session, recovery, json, version, digest, seq, host, root)| {
                let mut record =
                    checked_record((thread, session, recovery, json, version, digest, seq))?;
                if let Some(host) = host {
                    ash_thread_store::ThreadExecutionBinding::Remote { host, root }
                        .apply(&mut record.execution_target);
                }
                Ok(record)
            },
        )
        .collect()
}

fn decode_thread_catalog(json: &str) -> Result<ThreadCatalogRecord, serde_json::Error> {
    serde_json::from_str(json)
}

async fn write_catalog(
    connection: &mut sqlx::SqliteConnection,
    record: &ThreadCatalogRecord,
) -> Result<(), ThreadStoreError> {
    let json = serde_json::to_string(record)
        .map_err(|error| ThreadStoreError::Storage(error.to_string()))?;
    let digest = ContentDigest::sha256(json.as_bytes());
    sqlx::query(
        "INSERT INTO thread_catalog
         (thread_id, session_id, requires_startup_recovery, record_json, record_version,
            record_digest)
         VALUES (?1, ?2, ?3, ?4, 2, ?5)
         ON CONFLICT(thread_id) DO UPDATE SET
         session_id = excluded.session_id,
         requires_startup_recovery = excluded.requires_startup_recovery,
         record_json = excluded.record_json,
         record_version = excluded.record_version,
         record_digest = excluded.record_digest",
    )
    .bind(record.thread.thread_id.as_str())
    .bind(record.session_id.as_str())
    .bind(record.requires_startup_recovery)
    .bind(&json)
    .bind(digest.as_str())
    .execute(&mut *connection)
    .await
    .map_err(storage_error)?;
    Ok(())
}

async fn session_list_changed(
    connection: &mut sqlx::SqliteConnection,
    record: &ThreadCatalogRecord,
) -> Result<bool, ThreadStoreError> {
    let previous = sqlx::query_as::<_, (String, i64, String)>(
        "SELECT record_json, record_version, record_digest FROM thread_catalog
             WHERE thread_id = ?1",
    )
    .bind(record.thread.thread_id.as_str())
    .fetch_optional(&mut *connection)
    .await
    .map_err(storage_error)?;
    let Some((json, version, digest)) = previous else {
        return Ok(true);
    };
    if version != 2 || ContentDigest::sha256(json.as_bytes()).as_str() != digest {
        return Ok(true);
    }
    let Ok(previous) = serde_json::from_str::<ThreadCatalogRecord>(&json) else {
        return Ok(true);
    };
    // Root model and authority are catalog facts outside SessionThread. A provider migration
    // can change the selection while leaving the Thread's lifecycle and activity unchanged.
    Ok(previous.session_id != record.session_id
        || previous.model != record.model
        || previous.execution_target != record.execution_target
        || previous.thread != record.thread
        || previous.manager != record.manager
        || previous.archived_at_unix_ms != record.archived_at_unix_ms
        || previous.stopped != record.stopped)
}

async fn decode_session_catalog(
    connection: &mut sqlx::SqliteConnection,
    session_id: &SessionId,
    json: &str,
    version: i64,
    digest: &str,
) -> Result<Session, ThreadStoreError> {
    let mut session = verify_session_catalog(connection, session_id, json, version, digest).await?;

    let binding: Option<(String, Option<String>)> = sqlx::query(
        "SELECT bindings.host, bindings.root FROM remote_history_bindings AS bindings JOIN thread_catalog AS catalog USING(thread_id) WHERE catalog.session_id = ?1 ORDER BY (catalog.thread_id = catalog.session_id) DESC, catalog.thread_id LIMIT 1",
    ).bind(session_id.as_str()).try_map(|row:sqlx::sqlite::SqliteRow| Ok((row.try_get(0)?, row.try_get(1)?))).fetch_optional(&mut *connection).await
        .map_err(storage_error)?;
    if let Some((host, root)) = binding {
        ash_thread_store::ThreadExecutionBinding::Remote { host, root }
            .apply(&mut session.execution_target);
    }
    Ok(session)
}

async fn verify_session_catalog(
    connection: &mut sqlx::SqliteConnection,
    session_id: &SessionId,
    json: &str,
    version: i64,
    digest: &str,
) -> Result<Session, ThreadStoreError> {
    if !matches!(version, 3 | 4) || ContentDigest::sha256(json.as_bytes()).as_str() != digest {
        return Err(ThreadStoreError::SessionCatalogDamaged(session_id.clone()));
    }
    let mut session = serde_json::from_str::<Session>(json)
        .map_err(|_| ThreadStoreError::SessionCatalogDamaged(session_id.clone()))?;
    if &session.session_id != session_id {
        return Err(ThreadStoreError::SessionCatalogDamaged(session_id.clone()));
    }
    // Version 3 flattened revisions into forks. Only legacy sessions with branches
    // need their verified bindings until the next catalog write upgrades the cache.
    if version == 3
        && session.threads.iter().any(|thread| {
            thread.origin.is_none()
                && (thread.parent_thread_id.is_some() || thread.forked_from_id.is_some())
        })
    {
        let records = query_catalog(
            connection,
            "WHERE catalog.session_id = ?1 ORDER BY catalog.thread_id",
            &[session_id.as_str()],
        )
        .await?;
        return session_from_catalog(records);
    }
    // Catalogs written before provenance was stored still have the original
    // creation identity. Recover it without accessing the automation store.
    session.source = session
        .source
        .or_else(|| SessionSource::from_session_id(session_id));
    if session
        .threads
        .iter()
        .any(|thread| thread.last_activity_at_unix_ms.is_none())
    {
        // Reuse Core's catalog repair path once for histories written before activity metadata.
        return Err(ThreadStoreError::SessionCatalogDamaged(session_id.clone()));
    }
    Ok(session)
}

async fn write_session_catalog(
    connection: &mut sqlx::SqliteConnection,
    session_id: &SessionId,
) -> Result<(), ThreadStoreError> {
    let records = transaction_catalog(
        connection,
        "WHERE catalog.session_id = ?1 ORDER BY catalog.thread_id",
        &[session_id.as_str()],
    )
    .await?;
    if records.is_empty() {
        sqlx::query("DELETE FROM session_catalog WHERE session_id = ?1")
            .bind(session_id.as_str())
            .execute(&mut *connection)
            .await
            .map_err(storage_error)?;
        return Ok(());
    }
    let session = session_from_catalog(records)?;
    let json = serde_json::to_string(&session).map_err(storage_error)?;
    let digest = ContentDigest::sha256(json.as_bytes());
    sqlx::query(
        "INSERT INTO session_catalog (session_id, record_json, record_version, record_digest)
             VALUES (?1, ?2, 4, ?3)
             ON CONFLICT(session_id) DO UPDATE SET
                 record_json = excluded.record_json,
                 record_version = excluded.record_version,
                 record_digest = excluded.record_digest",
    )
    .bind(session_id.as_str())
    .bind(&json)
    .bind(digest.as_str())
    .execute(&mut *connection)
    .await
    .map_err(storage_error)?;
    super::usage::track_session(connection, &session)
        .await
        .map_err(storage_error)
}

// Legacy event-store migrations rebuild catalogs before the usage schema is installed.
pub(super) async fn rebuild_session_catalog(
    connection: &mut sqlx::SqliteConnection,
    session_id: &SessionId,
) -> Result<Option<Session>, ThreadStoreError> {
    let records = query_catalog(
        connection,
        "WHERE catalog.session_id = ?1 ORDER BY catalog.thread_id",
        &[session_id.as_str()],
    )
    .await?;
    if records.is_empty() {
        sqlx::query("DELETE FROM session_catalog WHERE session_id = ?1")
            .bind(session_id.as_str())
            .execute(&mut *connection)
            .await
            .map_err(storage_error)?;
        return Ok(None);
    }
    let session = session_from_catalog(records)?;
    let json = serde_json::to_string(&session).map_err(storage_error)?;
    let digest = ContentDigest::sha256(json.as_bytes());
    sqlx::query(
        "INSERT INTO session_catalog (session_id, record_json, record_version, record_digest)
             VALUES (?1, ?2, 4, ?3)
             ON CONFLICT(session_id) DO UPDATE SET
                 record_json = excluded.record_json,
                 record_version = excluded.record_version,
                 record_digest = excluded.record_digest",
    )
    .bind(session_id.as_str())
    .bind(&json)
    .bind(digest.as_str())
    .execute(&mut *connection)
    .await
    .map_err(storage_error)?;
    Ok(Some(session))
}

impl SqliteThreadStore {
    pub async fn disabled_mcp_servers(
        &self,
        session: &SessionId,
    ) -> Result<std::collections::BTreeSet<String>, ThreadStoreError> {
        self.queries.disabled_mcp_servers(&self.path, session).await
    }

    /// Removes or adds a single session exclusion without rewriting concurrent exclusions.
    pub async fn set_session_mcp_enabled(
        &self,
        session: &SessionId,
        server: &str,
        enabled: bool,
    ) -> Result<(), ThreadStoreError> {
        self.queries
            .set_session_mcp_enabled(&self.path, session, server, enabled)
            .await
    }
}

fn validate_loaded(thread_id: &ThreadId, events: &[StoredEvent]) -> Result<(), ThreadStoreError> {
    validate_history_records(thread_id, events)
}

fn validate_history_records(
    thread_id: &ThreadId,
    events: &[StoredEvent],
) -> Result<(), ThreadStoreError> {
    let mut previous_sequence: Option<u64> = None;
    for event in events {
        if &event.thread_id != thread_id || event.event.thread_id() != thread_id {
            return Err(ThreadStoreError::Storage(
                "Thread history contains an event for another Thread".into(),
            ));
        }
        if !supports_stored_event_schema_version(event.schema_version) {
            return Err(ThreadStoreError::Storage(
                "Thread history contains an unsupported event schema".into(),
            ));
        }
        let expected_sequence = match previous_sequence {
            None => 1,
            Some(previous) => previous.checked_add(1).ok_or_else(|| {
                ThreadStoreError::Storage("Thread history sequence overflowed".into())
            })?,
        };
        if event.sequence != expected_sequence {
            return Err(ThreadStoreError::Storage(
                "Thread history records are not contiguous and ordered".into(),
            ));
        }
        previous_sequence = Some(event.sequence);
    }
    Ok(())
}

pub(super) fn storage_error(error: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Storage(sql_error(error))
}

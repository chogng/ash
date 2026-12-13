use super::connection::from_sql_integer;
use super::connection::open;
use super::connection::sql_error;
use super::connection::to_sql_integer;
use ash_environment_id::EnvironmentIdMap;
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
use ash_thread_store::ModelUsageEvent;
use ash_thread_store::ThreadCatalogRecord;
use ash_thread_store::ThreadEventBatch;
use ash_thread_store::ThreadStore;
use ash_thread_store::ThreadStoreError;
use ash_thread_store::session_from_catalog;
use ash_thread_store::validate_append_batch;
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use rusqlite::ToSql;
use rusqlite::TransactionBehavior;
use rusqlite::params;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Mutex;

// The root journal supplies this projection in the same transaction as Turn acceptance.
const LISTED_SESSION: &str = "NOT EXISTS (
    SELECT 1 FROM thread_catalog AS root
    WHERE root.thread_id = session_catalog.session_id
      AND CASE WHEN json_valid(root.record_json)
          THEN json_extract(root.record_json, '$.catalog_hidden') = 1 ELSE 0 END
)";

/// SQLite implementation of the authoritative typed Thread event store.
pub struct SqliteThreadStore {
    path: PathBuf,
    connection: Mutex<Connection>,
    catalog_connection: Mutex<Connection>,
}

impl SqliteThreadStore {
    pub fn open(path: impl Into<PathBuf>) -> Result<Self, ThreadStoreError> {
        let path = path.into();
        let mut connection = open(&path).map_err(ThreadStoreError::Storage)?;
        super::thread_history::create_schema(&mut connection)?;
        super::thread_completions::migrate(&mut connection)?;
        super::thread_pull_requests::migrate_actions(&mut connection)?;
        ash_sqlite::Migrator::new(
            "session-mcp",
            &[ash_sqlite::Migration::sql(
                1,
                include_str!("../../migrations/session-mcp/0001_disabled_servers.sql"),
            )],
        )
        .run(&mut connection)
        .map_err(storage_error)?;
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
            ],
        )
        .run(&mut connection)
        .map_err(storage_error)?;
        super::voice_history::migrate(&mut connection)?;
        let catalog_connection = open(&path).map_err(ThreadStoreError::Storage)?;
        Ok(Self {
            path,
            connection: Mutex::new(connection),
            catalog_connection: Mutex::new(catalog_connection),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Reads a bounded page of committed completions for application-side reconciliation.
    /// Advance past failed entries to let independent completions make progress.
    pub fn pending_turn_completions(
        &self,
        after_id: i64,
    ) -> Result<Vec<super::ThreadCompletion>, ThreadStoreError> {
        let connection = self.connection.lock().map_err(storage_error)?;
        super::thread_completions::pending(&connection, after_id)
    }

    /// Acknowledge only after the application's durable side effects have completed.
    pub fn acknowledge_turn_completion(&self, id: i64) -> Result<(), ThreadStoreError> {
        let connection = self.connection.lock().map_err(storage_error)?;
        super::thread_completions::acknowledge(&connection, id)
    }

    /// Finds legacy Threads that still need a catalog row without reading their histories.
    pub fn missing_catalog_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        self.catalog_thread_ids(
            "SELECT streams.thread_id FROM thread_streams AS streams
             WHERE streams.current_sequence > 0 AND NOT EXISTS (
                 SELECT 1 FROM thread_catalog AS catalog
                 WHERE catalog.thread_id = streams.thread_id AND catalog.record_version = 2
             ) ORDER BY streams.thread_id",
        )
    }

    /// Finds only Threads with durable work that must resume during startup.
    pub fn startup_recovery_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        self.catalog_thread_ids(
            "SELECT thread_id FROM thread_catalog
             WHERE requires_startup_recovery = 1 ORDER BY session_id, thread_id",
        )
    }

    fn catalog_thread_ids(&self, sql: &str) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let connection = self.catalog_connection()?;
        let mut statement = connection.prepare(sql).map_err(storage_error)?;
        statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(storage_error)?
            .map(|row| ThreadId::new(row.map_err(storage_error)?).map_err(storage_error))
            .collect()
    }

    fn catalog_connection(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, Connection>, ThreadStoreError> {
        self.catalog_connection
            .lock()
            .map_err(|_| ThreadStoreError::Storage("Thread catalog SQLite lock poisoned".into()))
    }
}

impl ThreadStore for SqliteThreadStore {
    fn environment_ids(
        &self,
        session_id: &SessionId,
        registered: &[RegisteredEnvironmentId],
    ) -> Result<Vec<EnvironmentIdPair>, ThreadStoreError> {
        let mut connection = self.connection()?;
        if let Some(ids) = read_environment_ids(&connection, session_id)?
            && let Some(pairs) = registered.iter().map(|id| ids.lookup(id)).collect()
        {
            return Ok(pairs);
        }

        // A different host may have assigned names since the optimistic read.
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let mut ids = read_environment_ids(&transaction, session_id)?.unwrap_or_default();
        let pairs = registered
            .iter()
            .cloned()
            .map(|id| ids.get_or_assign(id))
            .collect();
        transaction
            .execute(
                "INSERT INTO session_environment_ids(session_id, mapping_json) VALUES (?1, ?2)
             ON CONFLICT(session_id) DO UPDATE SET mapping_json = excluded.mapping_json",
                params![
                    session_id.as_str(),
                    serde_json::to_string(&ids).map_err(storage_error)?
                ],
            )
            .map_err(storage_error)?;
        transaction.commit().map_err(storage_error)?;
        Ok(pairs)
    }

    fn history_index_sequence(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<u64>, ThreadStoreError> {
        let connection = self.connection()?;
        super::thread_history::sequence(&connection, thread_id)
    }
    fn read_history_page(
        &self,
        thread_id: &ThreadId,
        window: &ash_thread_store::ThreadHistoryWindow,
    ) -> Result<Option<ash_thread_store::ThreadHistoryPage>, ThreadStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(storage_error)?;
        let result = super::thread_history::read(&transaction, thread_id, window)?;
        transaction.commit().map_err(storage_error)?;
        Ok(result)
    }
    fn read_history_item(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ThreadId,
        turn_id: &ash_protocol::TurnId,
        ordinal: u32,
    ) -> Result<Option<Option<ash_protocol::ThreadItem>>, ThreadStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(storage_error)?;
        let result = super::thread_history::read_item(
            &transaction,
            session_id,
            thread_id,
            turn_id,
            ordinal,
        )?;
        transaction.commit().map_err(storage_error)?;
        Ok(result)
    }
    fn backfill_history_index(
        &self,
        index: &ash_thread_store::ThreadHistoryIndexUpdate,
    ) -> Result<(), ThreadStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let actual = transaction
            .query_row(
                "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
                [index.thread.thread_id.as_str()],
                |row| row.get::<_, i64>(0),
            )
            .map_err(storage_error)?;
        let actual = from_sql_integer(actual).map_err(storage_error)?;
        if actual != index.thread.sequence {
            return Err(ThreadStoreError::SequenceConflict {
                expected: index.thread.sequence,
                actual,
            });
        }
        super::thread_history::write(&transaction, index, actual)?;
        transaction.commit().map_err(storage_error)
    }

    fn visit_model_usage(
        &self,
        range: std::ops::Range<u64>,
        kind: Option<ash_protocol::SessionKind>,
        visit: &mut dyn FnMut(ModelUsageEvent) -> Result<(), ThreadStoreError>,
    ) -> Result<(), ThreadStoreError> {
        let connection = self.catalog_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT completed_at_ms, usage_json, provider, model FROM thread_usage_events AS usage
                 WHERE completed_at_ms >= ?1 AND completed_at_ms < ?2
                 AND (?3 IS NULL OR EXISTS (
                    SELECT 1 FROM thread_catalog AS catalog WHERE catalog.thread_id = usage.thread_id
                    AND json_extract(catalog.record_json, '$.kind') = ?3
                 ))",
            )
            .map_err(storage_error)?;
        let kind = kind.map(|kind| match kind {
            ash_protocol::SessionKind::Chat => "chat",
            ash_protocol::SessionKind::Code => "code",
        });
        let mut rows = statement
            .query(params![
                to_sql_integer(range.start).map_err(storage_error)?,
                to_sql_integer(range.end).map_err(storage_error)?,
                kind
            ])
            .map_err(storage_error)?;
        while let Some(row) = rows.next().map_err(storage_error)? {
            let time =
                from_sql_integer(row.get(0).map_err(storage_error)?).map_err(storage_error)?;
            let json: Option<String> = row.get(1).map_err(storage_error)?;
            let usage = json
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(storage_error)?;
            visit(ModelUsageEvent {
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

    fn recent_tool_calls(
        &self,
        query: &ash_thread_store::RecentToolCallsQuery,
    ) -> Result<ash_thread_store::RecentToolCalls, ThreadStoreError> {
        let connection = self.connection()?;
        // Rank within Sessions before applying aggregate budgets. Each selected Session gets its
        // newest command first; a busy chat cannot consume the entire history scan.
        let mut statement = connection.prepare(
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
            ORDER BY command_rank, recorded_at DESC, session_id, thread_id, sequence DESC"
        ).map_err(storage_error)?;
        let rows = statement
            .query_map(
                params![
                    query
                        .root
                        .to_str()
                        .ok_or_else(|| storage_error("history root is not UTF-8"))?,
                    to_sql_integer(query.since_unix_ms).map_err(ThreadStoreError::Storage)?,
                    to_sql_integer(query.until_unix_ms).map_err(ThreadStoreError::Storage)?,
                    ash_thread_store::MAX_RECENT_ARGUMENT_BYTES as i64,
                    i64::from(query.sessions),
                    i64::from(query.commands_per_session),
                    ash_thread_store::MAX_RECENT_ARGUMENT_TOTAL_BYTES as i64,
                    ash_thread_store::MAX_RECENT_TOOL_CALLS as i64,
                ],
                |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, i64>(5)?,
                        row.get::<_, i64>(6)?,
                    ))
                },
            )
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
    fn execution_binding(
        &self,
        thread_id: &ThreadId,
    ) -> Result<ash_thread_store::ThreadExecutionBinding, ThreadStoreError> {
        super::handoff::execution_binding(&*self.connection()?, thread_id)
    }
    fn pending_checkpoint_cleanup(
        &self,
    ) -> Result<Vec<(String, ash_protocol::RepositoryCheckpoint)>, ThreadStoreError> {
        let connection = self.connection()?;
        let mut statement = connection.prepare("SELECT cleanup_key, checkpoint_json FROM history_checkpoint_cleanup ORDER BY cleanup_key").map_err(storage_error)?;
        statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(storage_error)?
            .map(|row| {
                let (key, json) = row.map_err(storage_error)?;
                Ok((key, serde_json::from_str(&json).map_err(storage_error)?))
            })
            .collect()
    }
    fn acknowledge_checkpoint_cleanup(&self, key: &str) -> Result<(), ThreadStoreError> {
        self.connection()?
            .execute(
                "DELETE FROM history_checkpoint_cleanup WHERE cleanup_key = ?1",
                [key],
            )
            .map_err(storage_error)?;
        Ok(())
    }
    fn load_range(
        &self,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ash_thread_store::ThreadEventPage, ThreadStoreError> {
        if !(1..=500).contains(&limit) {
            return Err(ThreadStoreError::InvalidBatch(
                "event range limit must be 1..500".into(),
            ));
        }
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(storage_error)?;
        let current_sequence = transaction
            .query_row(
                "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
                [thread_id.as_str()],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(storage_error)?
            .map(from_sql_integer)
            .transpose()
            .map_err(ThreadStoreError::Storage)?
            .unwrap_or(0);
        if after > current_sequence {
            return Err(ThreadStoreError::InvalidBatch(
                "event cursor exceeds committed history".into(),
            ));
        }
        let events = {
            let mut statement = transaction.prepare(
                "SELECT events.sequence, events.event_id, events.schema_version, records.record_json, records.digest
                 FROM thread_events AS events JOIN history_records AS records ON records.digest = events.record_digest
                 WHERE events.thread_id = ?1 AND events.sequence > ?2 ORDER BY events.sequence LIMIT ?3",
            ).map_err(storage_error)?;
            let rows = statement
                .query_map(
                    params![
                        thread_id.as_str(),
                        to_sql_integer(after).map_err(ThreadStoreError::Storage)?,
                        limit as i64
                    ],
                    |row| {
                        Ok((
                            row.get::<_, i64>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, u32>(2)?,
                            row.get::<_, String>(3)?,
                            row.get::<_, String>(4)?,
                        ))
                    },
                )
                .map_err(storage_error)?;
            let mut events = Vec::new();
            for row in rows {
                let (sequence, event_id, schema_version, envelope, digest) =
                    row.map_err(storage_error)?;
                let sequence = from_sql_integer(sequence).map_err(ThreadStoreError::Storage)?;
                let event = super::history::decode_record(&envelope, &digest)?;
                if sequence != after + events.len() as u64 + 1
                    || event.sequence != sequence
                    || event.event_id.0 != event_id
                    || event.schema_version != schema_version
                    || event.thread_id != *thread_id
                    || event.event.thread_id() != thread_id
                {
                    return Err(ThreadStoreError::Storage(
                        "Thread event range disagrees with its committed envelope".into(),
                    ));
                }
                events.push(event);
            }
            if events.len() as u64 != (current_sequence - after).min(limit as u64) {
                return Err(ThreadStoreError::Storage(
                    "Thread event range has a missing committed record".into(),
                ));
            }
            events
        };
        transaction.commit().map_err(storage_error)?;
        Ok(ash_thread_store::ThreadEventPage {
            events,
            current_sequence,
        })
    }

    fn read_voice_events(
        &self,
        thread_id: &ThreadId,
        after: u64,
        through: Option<u64>,
        filter: &ash_protocol::VoiceHistoryFilter,
        limit: usize,
    ) -> Result<ash_thread_store::ThreadEventPage, ThreadStoreError> {
        super::voice_history::read(
            &mut *self.connection()?,
            thread_id,
            after,
            through,
            filter,
            limit,
        )
    }

    fn load_history_prefix(
        &self,
        prefix: &ash_protocol::HistoryPrefixRef,
    ) -> Result<ash_history::HistoryPrefix, ThreadStoreError> {
        super::history::read_prefix(&*self.connection()?, prefix)
    }
    fn list_session_thread_ids(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let connection = self.catalog_connection()?;
        let mut statement = connection
            .prepare(
                "SELECT thread_id FROM thread_catalog WHERE session_id = ?1 ORDER BY thread_id",
            )
            .map_err(storage_error)?;
        statement
            .query_map([session_id.as_str()], |row| row.get::<_, String>(0))
            .map_err(storage_error)?
            .map(|row| ThreadId::new(row.map_err(storage_error)?).map_err(storage_error))
            .collect()
    }
    fn list_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let connection = self.connection()?;
        let mut statement = connection
            .prepare(
                "SELECT thread_id FROM thread_streams
                 WHERE current_sequence > 0 ORDER BY thread_id",
            )
            .map_err(storage_error)?;
        statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(storage_error)?
            .map(|row| {
                ThreadId::new(row.map_err(storage_error)?)
                    .map_err(|error| ThreadStoreError::Storage(error.to_string()))
            })
            .collect()
    }

    fn list_catalog(&self) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
        let connection = self.catalog_connection()?;
        query_catalog(
            &connection,
            "ORDER BY catalog.session_id, catalog.thread_id",
            &[],
        )
    }

    fn list_sessions(&self) -> Result<Vec<Session>, ThreadStoreError> {
        let connection = self.catalog_connection()?;
        let missing = connection
            .query_row(
                "SELECT catalog.session_id FROM thread_catalog AS catalog
                 WHERE NOT EXISTS (
                     SELECT 1 FROM session_catalog AS sessions
                     WHERE sessions.session_id = catalog.session_id
                 ) LIMIT 1",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(storage_error)?;
        if let Some(session_id) = missing {
            return Err(ThreadStoreError::SessionCatalogDamaged(
                SessionId::new(session_id).map_err(storage_error)?,
            ));
        }
        let mut statement = connection
            .prepare(&format!(
                "SELECT session_id, record_json, record_version, record_digest
                 FROM session_catalog WHERE {LISTED_SESSION} ORDER BY session_id"
            ))
            .map_err(storage_error)?;
        statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(storage_error)?
            .map(|row| {
                let (session_id, json, version, digest) = row.map_err(storage_error)?;
                let session_id = SessionId::new(session_id).map_err(storage_error)?;
                decode_session_catalog(&connection, &session_id, &json, version, &digest)
            })
            .collect()
    }

    fn list_sessions_by_ids(&self, ids: &[SessionId]) -> Result<Vec<Session>, ThreadStoreError> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut connection = self.catalog_connection()?;
        let transaction = connection.transaction().map_err(storage_error)?;
        let sql = format!(
            "SELECT session_id, record_json, record_version, record_digest FROM session_catalog
             WHERE session_id IN ({}) AND {LISTED_SESSION} ORDER BY session_id",
            vec!["?"; ids.len()].join(",")
        );
        let sessions = {
            let mut statement = transaction.prepare(&sql).map_err(storage_error)?;
            statement
                .query_map(
                    rusqlite::params_from_iter(ids.iter().map(SessionId::as_str)),
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, i64>(2)?,
                            row.get::<_, String>(3)?,
                        ))
                    },
                )
                .map_err(storage_error)?
                .map(|row| {
                    let (id, json, version, digest) = row.map_err(storage_error)?;
                    decode_session_catalog(
                        &transaction,
                        &SessionId::new(id).map_err(storage_error)?,
                        &json,
                        version,
                        &digest,
                    )
                })
                .collect::<Result<Vec<_>, _>>()?
        };
        transaction.commit().map_err(storage_error)?;
        Ok(sessions)
    }

    fn list_sessions_page(
        &self,
        query: &ash_thread_store::SessionCatalogQuery,
    ) -> Result<ash_thread_store::SessionCatalogPage, ThreadStoreError> {
        let connection = self.catalog_connection()?;
        let kind = query.kind.map(|kind| match kind {
            ash_protocol::SessionKind::Chat => "chat",
            ash_protocol::SessionKind::Code => "code",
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
        let mut statement = connection.prepare(&format!(
            "WITH page AS MATERIALIZED (
                SELECT session_id, record_json, record_version, record_digest, status_changed_at_unix_ms
                FROM session_catalog WHERE {LISTED_SESSION}
                AND CASE WHEN json_valid(record_json) THEN
                    (?1 IS NULL OR json_extract(record_json, '$.kind') = ?1)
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
        )).map_err(storage_error)?;
        let rows = statement
            .query_map(
                params![
                    kind,
                    query.archived,
                    i64::from(query.limit.get()) + 1,
                    after.map(|key| key.0),
                    after.map(|key| key.1),
                    title_terms,
                    message_terms
                ],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, Option<String>>(5)?,
                    ))
                },
            )
            .map_err(storage_error)?;
        let sessions = rows
            .map(|row| {
                let (id, json, version, digest, host, root) = row.map_err(storage_error)?;
                let id = SessionId::new(id).map_err(storage_error)?;
                let mut session = verify_session_catalog(&id, &json, version, &digest)?;
                if let Some(host) = host {
                    ash_thread_store::ThreadExecutionBinding::Remote { host, root }
                        .apply(&mut session.execution_target);
                }
                Ok(session)
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(ash_thread_store::SessionCatalogPage::from_window(
            sessions,
            query.limit,
        ))
    }

    fn read_session(&self, session_id: &SessionId) -> Result<Option<Session>, ThreadStoreError> {
        let connection = self.catalog_connection()?;
        let row = connection
            .query_row(
                "SELECT record_json, record_version, record_digest
                 FROM session_catalog WHERE session_id = ?1",
                [session_id.as_str()],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(storage_error)?;
        if let Some((json, version, digest)) = row {
            return decode_session_catalog(&connection, session_id, &json, version, &digest)
                .map(Some);
        }
        let has_threads = connection
            .query_row(
                "SELECT 1 FROM thread_catalog WHERE session_id = ?1 LIMIT 1",
                [session_id.as_str()],
                |_| Ok(()),
            )
            .optional()
            .map_err(storage_error)?
            .is_some();
        if has_threads {
            Err(ThreadStoreError::SessionCatalogDamaged(session_id.clone()))
        } else {
            Ok(None)
        }
    }

    fn session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
        let connection = self.catalog_connection()?;
        query_catalog(
            &connection,
            "WHERE catalog.session_id = ?1 ORDER BY catalog.thread_id",
            &[&session_id.as_str() as &dyn ToSql],
        )
    }

    fn backfill_catalog(&self, record: &ThreadCatalogRecord) -> Result<(), ThreadStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let current_sequence = transaction
            .query_row(
                "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
                [record.thread.thread_id.as_str()],
                |row| row.get::<_, i64>(0),
            )
            .map_err(storage_error)
            .and_then(|value| from_sql_integer(value).map_err(ThreadStoreError::Storage))?;
        if current_sequence != record.sequence {
            return Err(ThreadStoreError::SequenceConflict {
                expected: record.sequence,
                actual: current_sequence,
            });
        }
        write_catalog(&transaction, record)?;
        match write_session_catalog(&transaction, &record.session_id) {
            Ok(()) => {}
            Err(ThreadStoreError::CatalogDamaged(_)) => {
                transaction
                    .execute(
                        "DELETE FROM session_catalog WHERE session_id = ?1",
                        [record.session_id.as_str()],
                    )
                    .map_err(storage_error)?;
            }
            Err(error) => return Err(error),
        }
        super::graph::write_binding(&transaction, record)?;
        transaction.commit().map_err(storage_error)
    }

    fn rebuild_session(&self, session_id: &SessionId) -> Result<(), ThreadStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        write_session_catalog(&transaction, session_id)?;
        transaction.commit().map_err(storage_error)
    }

    fn delete_session(&self, session_id: &SessionId) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let thread_ids = {
            let mut statement = transaction
                .prepare(
                    "SELECT thread_id FROM thread_catalog
                     WHERE session_id = ?1 ORDER BY thread_id",
                )
                .map_err(storage_error)?;
            statement
                .query_map([session_id.as_str()], |row| row.get::<_, String>(0))
                .map_err(storage_error)?
                .map(|row| {
                    ThreadId::new(row.map_err(storage_error)?)
                        .map_err(|error| ThreadStoreError::Storage(error.to_string()))
                })
                .collect::<Result<Vec<_>, _>>()?
        };
        for thread_id in &thread_ids {
            let commits = super::git_turn_commits::list_commits(&transaction, thread_id)
                .map_err(storage_error)?;
            git_turn_changes::require_settled_publications(&commits).map_err(storage_error)?;
            transaction
                .execute(
                    "DELETE FROM thread_history_prefixes WHERE thread_id = ?1",
                    [thread_id.as_str()],
                )
                .map_err(storage_error)?;
            transaction
                .execute(
                    "DELETE FROM agent_threads WHERE thread_id = ?1",
                    [thread_id.as_str()],
                )
                .map_err(storage_error)?;
            transaction
                .execute(
                    "DELETE FROM turn_commits WHERE thread_id = ?1",
                    [thread_id.as_str()],
                )
                .map_err(storage_error)?;
            transaction
                .execute(
                    "DELETE FROM turn_change_sets WHERE thread_id = ?1",
                    [thread_id.as_str()],
                )
                .map_err(storage_error)?;
            transaction
                .execute(
                    "DELETE FROM thread_catalog WHERE thread_id = ?1",
                    [thread_id.as_str()],
                )
                .map_err(storage_error)?;
            transaction
                .execute(
                    "DELETE FROM thread_events WHERE thread_id = ?1",
                    [thread_id.as_str()],
                )
                .map_err(storage_error)?;
            transaction
                .execute(
                    "DELETE FROM thread_batches WHERE thread_id = ?1",
                    [thread_id.as_str()],
                )
                .map_err(storage_error)?;
            transaction
                .execute(
                    "DELETE FROM thread_streams WHERE thread_id = ?1",
                    [thread_id.as_str()],
                )
                .map_err(storage_error)?;
        }
        transaction
            .execute(
                "DELETE FROM session_catalog WHERE session_id = ?1",
                [session_id.as_str()],
            )
            .map_err(storage_error)?;
        super::history::collect(&transaction)?;
        transaction.commit().map_err(storage_error)?;
        Ok(thread_ids)
    }

    fn load(&self, thread_id: &ThreadId) -> Result<Vec<StoredEvent>, ThreadStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .map_err(storage_error)?;
        let current_sequence = transaction
            .query_row(
                "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
                [thread_id.as_str()],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(storage_error)?
            .map(from_sql_integer)
            .transpose()
            .map_err(ThreadStoreError::Storage)?;
        let events = {
            let mut statement = transaction
                .prepare(
                    "SELECT events.sequence, events.event_id, events.schema_version, records.record_json, records.digest
                     FROM thread_events AS events JOIN history_records AS records ON records.digest = events.record_digest WHERE events.thread_id = ?1 ORDER BY events.sequence",
                )
                .map_err(storage_error)?;
            let rows = statement
                .query_map([thread_id.as_str()], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, u32>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                })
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
        transaction.commit().map_err(storage_error)?;
        Ok(events)
    }

    fn append_batch(
        &self,
        batch: &ThreadEventBatch,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        self.append_batch_conditionally(batch, None)
    }

    fn bind_session_directory(
        &self,
        session: &SessionId,
        batches: &[&ThreadEventBatch],
    ) -> Result<(), ThreadStoreError> {
        let mut connection = self.connection()?;
        let tx = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        let members = query_catalog(
            &tx,
            "WHERE catalog.session_id = ?1",
            &[&session.as_str() as &dyn ToSql],
        )?;
        ash_thread_store::validate_session_directory_binding(session, &members, batches)?;
        let imported: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM remote_history_bindings JOIN thread_catalog USING(thread_id) WHERE session_id = ?1)",
            [session.as_str()], |row| row.get(0),
        ).map_err(storage_error)?;
        if imported {
            return Err(ThreadStoreError::InvalidBatch(
                "Imported Threads retain their execution authority".into(),
            ));
        }
        for batch in batches {
            Self::write_batch(&tx, batch, true)?;
        }
        write_session_catalog(&tx, session)?;
        tx.commit().map_err(storage_error)
    }

    fn append_batch_with_precondition(
        &self,
        batch: &ThreadEventBatch,
        precondition: &ash_thread_store::ThreadEventPrecondition,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        self.append_batch_conditionally(batch, Some(precondition))
    }
}

impl SqliteThreadStore {
    fn append_batch_conditionally(
        &self,
        batch: &ThreadEventBatch,
        precondition: Option<&ash_thread_store::ThreadEventPrecondition>,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        let mut connection = self.connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        if let Some(precondition) = precondition {
            super::thread_pull_requests::validate_admission(&transaction, batch, precondition)?;
        }
        let result = Self::write_batch(&transaction, batch, false)?;
        transaction.commit().map_err(storage_error)?;
        Ok(result)
    }

    fn write_batch(
        transaction: &rusqlite::Transaction<'_>,
        batch: &ThreadEventBatch,
        session_binding: bool,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        transaction
            .execute(
                "INSERT OR IGNORE INTO thread_streams (thread_id, current_sequence)
                 VALUES (?1, 0)",
                [batch.thread_id.as_str()],
            )
            .map_err(storage_error)?;
        let actual = transaction
            .query_row(
                "SELECT current_sequence FROM thread_streams WHERE thread_id = ?1",
                [batch.thread_id.as_str()],
                |row| row.get::<_, i64>(0),
            )
            .map_err(storage_error)
            .and_then(|value| from_sql_integer(value).map_err(ThreadStoreError::Storage))?;
        let result = validate_append_batch(batch, actual)?;
        if actual == 0 && batch.thread_id.as_str() != batch.catalog.session_id.as_str() {
            let root = query_catalog(
                transaction,
                "WHERE catalog.thread_id = ?1",
                &[&batch.catalog.session_id.as_str() as &dyn ToSql],
            )?;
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
            let admissible: bool = transaction
                .query_row(
                    "SELECT COUNT(*) = 1
                   AND EXISTS(SELECT 1 FROM thread_catalog WHERE session_id = ?1 AND thread_id = ?2)
                   AND NOT EXISTS(SELECT 1 FROM remote_history_bindings WHERE thread_id = ?2)
                 FROM thread_catalog WHERE session_id = ?1",
                    params![batch.catalog.session_id.as_str(), batch.thread_id.as_str()],
                    |row| row.get(0),
                )
                .map_err(storage_error)?;
            if !admissible {
                return Err(ThreadStoreError::InvalidBatch(
                    "Directory change requires a local single-conversation Session".into(),
                ));
            }
        }
        for prefix in &batch.history_prefixes {
            super::history::write_prefix(transaction, prefix)?;
        }
        let duplicate_batch = transaction
            .query_row(
                "SELECT 1 FROM thread_batches WHERE thread_id = ?1 AND batch_id = ?2",
                params![batch.thread_id.as_str(), batch.batch_id],
                |_| Ok(()),
            )
            .optional()
            .map_err(storage_error)?
            .is_some();
        if duplicate_batch {
            return Err(ThreadStoreError::InvalidBatch(
                "batch ID already exists".into(),
            ));
        }
        for event in &batch.events {
            let duplicate_event = transaction
                .query_row(
                    "SELECT 1 FROM thread_events WHERE event_id = ?1",
                    [&event.event_id.0],
                    |_| Ok(()),
                )
                .optional()
                .map_err(storage_error)?
                .is_some();
            if duplicate_event {
                return Err(ThreadStoreError::InvalidBatch(
                    "event ID already exists".into(),
                ));
            }
        }
        transaction
            .execute(
                "INSERT INTO thread_batches
                 (thread_id, batch_id, expected_sequence, event_count)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    batch.thread_id.as_str(),
                    batch.batch_id,
                    to_sql_integer(batch.expected_sequence).map_err(ThreadStoreError::Storage)?,
                    to_sql_integer(batch.events.len() as u64).map_err(ThreadStoreError::Storage)?,
                ],
            )
            .map_err(storage_error)?;
        for event in &batch.events {
            let record_digest = super::history::write_record(transaction, event)?;
            super::history::bind_prefix(transaction, event)?;
            transaction
                .execute(
                    "INSERT INTO thread_events
                     (thread_id, sequence, event_id, schema_version, record_digest)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        batch.thread_id.as_str(),
                        to_sql_integer(event.sequence).map_err(ThreadStoreError::Storage)?,
                        event.event_id.0,
                        event.schema_version,
                        record_digest,
                    ],
                )
                .map_err(storage_error)?;
        }
        let updated = transaction
            .execute(
                "UPDATE thread_streams SET current_sequence = ?1
                 WHERE thread_id = ?2 AND current_sequence = ?3",
                params![
                    to_sql_integer(result.committed_sequence).map_err(ThreadStoreError::Storage)?,
                    batch.thread_id.as_str(),
                    to_sql_integer(batch.expected_sequence).map_err(ThreadStoreError::Storage)?,
                ],
            )
            .map_err(storage_error)?;
        if updated != 1 {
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
            let current: String = transaction
                .query_row(
                    "SELECT session_id FROM thread_catalog WHERE thread_id = ?1",
                    [batch.thread_id.as_str()],
                    |row| row.get(0),
                )
                .map_err(storage_error)?;
            let target = query_catalog(
                transaction,
                "WHERE catalog.session_id = ?1 AND catalog.thread_id = ?1",
                &[&destination.as_str() as &dyn ToSql],
            )?;
            let source_threads = query_catalog(
                transaction,
                // The moving Thread's stream sequence has advanced. Its replacement
                // catalog record is written below; only its peers are needed here.
                "WHERE catalog.session_id = ?1 AND catalog.thread_id != ?2",
                &[
                    &source.as_str() as &dyn ToSql,
                    &batch.thread_id.as_str() as &dyn ToSql,
                ],
            )?;
            let imported: bool = transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM remote_history_bindings WHERE thread_id IN (?1, ?2))",
                params![batch.thread_id.as_str(), destination.as_str()],
                |row| row.get(0),
            ).map_err(storage_error)?;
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
        let session_changed = session_list_changed(transaction, &batch.catalog)?;
        if let Some(index) = &batch.history_index {
            super::thread_history::write(transaction, index, batch.expected_sequence)?;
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
                    )?;
                }
            }
        }
        write_catalog(transaction, &batch.catalog)?;
        if let Some((source, _)) = moved_from {
            super::graph::move_binding(transaction, &batch.catalog.binding, source)?;
            write_session_catalog(transaction, source)?;
        }
        if session_changed && !session_binding {
            write_session_catalog(transaction, &batch.catalog.session_id)?;
        }
        if moved_from.is_none() {
            super::graph::write_binding(transaction, &batch.catalog)?;
        }
        if batch.expected_sequence == 0
            && let Some(source) = batch.catalog.binding.source_thread_id()
        {
            if batch.thread_id.as_str() == batch.catalog.session_id.as_str() {
                // A new Session inherits every alias referenced by its copied prefix.
                transaction
                    .execute(
                        "INSERT INTO session_environment_ids(session_id, mapping_json)
                     SELECT ?1, ids.mapping_json FROM session_environment_ids AS ids
                     JOIN thread_catalog AS source USING(session_id) WHERE source.thread_id = ?2",
                        params![batch.catalog.session_id.as_str(), source.as_str()],
                    )
                    .map_err(storage_error)?;
            }
            // Forks and delegated branches retain imported execution authority, including an
            // unknown root. Otherwise making a branch would turn an unbound remote history
            // into an ordinary local Thread and bypass its explicit binding requirement.
            transaction
                .execute(
                    "INSERT INTO remote_history_bindings (thread_id, source, host, root)
                 SELECT ?1, source, host, root FROM remote_history_bindings WHERE thread_id = ?2",
                    params![batch.thread_id.as_str(), source.as_str()],
                )
                .map_err(storage_error)?;
        }
        Ok(result)
    }
}

fn read_environment_ids(
    connection: &Connection,
    session_id: &SessionId,
) -> Result<Option<EnvironmentIdMap>, ThreadStoreError> {
    let json: Option<String> = connection
        .query_row(
            "SELECT ids.mapping_json FROM thread_catalog AS root
         LEFT JOIN session_environment_ids AS ids USING(session_id)
         WHERE root.thread_id = ?1 AND root.session_id = ?1",
            [session_id.as_str()],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    json.map(|json| serde_json::from_str(&json).map_err(storage_error))
        .transpose()
}

// Thread catalog version 2 includes the selected model. Its existing outer manager
// remains authoritative when rebuilding newer Session cache formats.
fn query_catalog(
    connection: &Connection,
    filter: &str,
    params: &[&dyn ToSql],
) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
    let mut statement = connection
        .prepare(&format!(
            "SELECT catalog.thread_id, catalog.session_id, catalog.requires_startup_recovery,
                catalog.record_json, catalog.record_version, catalog.record_digest,
                streams.current_sequence
         FROM thread_catalog AS catalog
         JOIN thread_streams AS streams ON streams.thread_id = catalog.thread_id
         {filter}"
        ))
        .map_err(storage_error)?;
    statement
        .query_map(params, |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(storage_error)?
        .map(|row| {
            let (
                thread_id,
                session_id,
                requires_recovery,
                record_json,
                record_version,
                record_digest,
                current_sequence,
            ) = row.map_err(storage_error)?;
            let catalog_thread_id = ThreadId::new(thread_id.clone()).map_err(storage_error)?;
            if record_version != 2
                || ContentDigest::sha256(record_json.as_bytes()).as_str() != record_digest
            {
                return Err(ThreadStoreError::CatalogDamaged(catalog_thread_id));
            }
            let mut record = decode_thread_catalog(&record_json)
                .map_err(|_| ThreadStoreError::CatalogDamaged(catalog_thread_id.clone()))?;
            let current_sequence =
                from_sql_integer(current_sequence).map_err(ThreadStoreError::Storage)?;
            if record.thread.thread_id.as_str() != thread_id
                || record.session_id.as_str() != session_id
                || i64::from(record.requires_startup_recovery) != requires_recovery
                || record.sequence != current_sequence
                || record.thread.last_activity_at_unix_ms.is_none()
            {
                return Err(ThreadStoreError::CatalogDamaged(catalog_thread_id));
            }
            super::handoff::execution_binding(connection, &record.thread.thread_id)?
                .apply(&mut record.execution_target);
            Ok(record)
        })
        .collect()
}

fn decode_thread_catalog(json: &str) -> Result<ThreadCatalogRecord, serde_json::Error> {
    serde_json::from_str(json).or_else(|error| {
        // Recovery can write a new event while sibling catalog rows still use the old shape.
        let mut value: serde_json::Value = serde_json::from_str(json)?;
        let Some(fields) = value
            .as_object_mut()
            .filter(|fields| !fields.contains_key("kind"))
        else {
            return Err(error);
        };
        let kind = fields
            .remove("surface")
            .unwrap_or_else(|| serde_json::Value::String("code".into()));
        fields.insert("kind".into(), kind);
        serde_json::from_value(value)
    })
}

fn write_catalog(
    connection: &Connection,
    record: &ThreadCatalogRecord,
) -> Result<(), ThreadStoreError> {
    let json = serde_json::to_string(record)
        .map_err(|error| ThreadStoreError::Storage(error.to_string()))?;
    let digest = ContentDigest::sha256(json.as_bytes());
    connection
        .execute(
            "INSERT INTO thread_catalog
             (thread_id, session_id, requires_startup_recovery, record_json, record_version, record_digest)
             VALUES (?1, ?2, ?3, ?4, 2, ?5)
             ON CONFLICT(thread_id) DO UPDATE SET
                 session_id = excluded.session_id,
                 requires_startup_recovery = excluded.requires_startup_recovery,
                 record_json = excluded.record_json,
                 record_version = excluded.record_version,
                 record_digest = excluded.record_digest",
            params![
                record.thread.thread_id.as_str(),
                record.session_id.as_str(),
                record.requires_startup_recovery,
                json,
                digest.as_str(),
            ],
        )
        .map_err(storage_error)?;
    Ok(())
}

fn session_list_changed(
    connection: &Connection,
    record: &ThreadCatalogRecord,
) -> Result<bool, ThreadStoreError> {
    let previous = connection
        .query_row(
            "SELECT record_json, record_version, record_digest FROM thread_catalog
             WHERE thread_id = ?1",
            [record.thread.thread_id.as_str()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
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

fn decode_session_catalog(
    connection: &Connection,
    session_id: &SessionId,
    json: &str,
    version: i64,
    digest: &str,
) -> Result<Session, ThreadStoreError> {
    let mut session = verify_session_catalog(session_id, json, version, digest)?;
    let mut statement = connection.prepare("SELECT bindings.host, bindings.root FROM remote_history_bindings AS bindings JOIN thread_catalog AS catalog USING(thread_id) WHERE catalog.session_id = ?1 ORDER BY (catalog.thread_id = catalog.session_id) DESC, catalog.thread_id LIMIT 1").map_err(storage_error)?;
    let binding: Option<(String, Option<String>)> = statement
        .query_row([session_id.as_str()], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()
        .map_err(storage_error)?;
    if let Some((host, root)) = binding {
        ash_thread_store::ThreadExecutionBinding::Remote { host, root }
            .apply(&mut session.execution_target);
    }
    Ok(session)
}

fn verify_session_catalog(
    session_id: &SessionId,
    json: &str,
    version: i64,
    digest: &str,
) -> Result<Session, ThreadStoreError> {
    if version != 3 || ContentDigest::sha256(json.as_bytes()).as_str() != digest {
        return Err(ThreadStoreError::SessionCatalogDamaged(session_id.clone()));
    }
    let mut session = serde_json::from_str::<Session>(json)
        .map_err(|_| ThreadStoreError::SessionCatalogDamaged(session_id.clone()))?;
    if &session.session_id != session_id {
        return Err(ThreadStoreError::SessionCatalogDamaged(session_id.clone()));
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

pub(super) fn write_session_catalog(
    connection: &Connection,
    session_id: &SessionId,
) -> Result<(), ThreadStoreError> {
    let records = query_catalog(
        connection,
        "WHERE catalog.session_id = ?1 ORDER BY catalog.thread_id",
        &[&session_id.as_str() as &dyn ToSql],
    )?;
    if records.is_empty() {
        connection
            .execute(
                "DELETE FROM session_catalog WHERE session_id = ?1",
                [session_id.as_str()],
            )
            .map_err(storage_error)?;
        return Ok(());
    }
    let session = session_from_catalog(records)?;
    let json = serde_json::to_string(&session).map_err(storage_error)?;
    let digest = ContentDigest::sha256(json.as_bytes());
    connection
        .execute(
            "INSERT INTO session_catalog (session_id, record_json, record_version, record_digest)
             VALUES (?1, ?2, 3, ?3)
             ON CONFLICT(session_id) DO UPDATE SET
                 record_json = excluded.record_json,
                 record_version = excluded.record_version,
                 record_digest = excluded.record_digest",
            params![session_id.as_str(), json, digest.as_str()],
        )
        .map_err(storage_error)?;
    Ok(())
}

impl SqliteThreadStore {
    pub fn disabled_mcp_servers(
        &self,
        session: &SessionId,
    ) -> Result<std::collections::BTreeSet<String>, ThreadStoreError> {
        let connection = self.connection()?;
        let mut query = connection
            .prepare("SELECT server_id FROM session_disabled_mcp_servers WHERE session_id = ?1")
            .map_err(storage_error)?;
        query
            .query_map([session.as_str()], |row| row.get(0))
            .map_err(storage_error)?
            .collect::<Result<_, _>>()
            .map_err(storage_error)
    }

    /// Removes or adds a single session exclusion without rewriting concurrent exclusions.
    pub fn set_session_mcp_enabled(
        &self,
        session: &SessionId,
        server: &str,
        enabled: bool,
    ) -> Result<(), ThreadStoreError> {
        let sql = if enabled {
            "DELETE FROM session_disabled_mcp_servers WHERE session_id = ?1 AND server_id = ?2"
        } else {
            "INSERT INTO session_disabled_mcp_servers(session_id, server_id) VALUES (?1, ?2) ON CONFLICT DO NOTHING"
        };
        self.connection()?
            .execute(sql, params![session.as_str(), server])
            .map_err(storage_error)?;
        Ok(())
    }

    pub(super) fn connection(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, Connection>, ThreadStoreError> {
        self.connection
            .lock()
            .map_err(|_| ThreadStoreError::Storage("Thread SQLite lock poisoned".into()))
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

fn storage_error(error: impl std::fmt::Display) -> ThreadStoreError {
    ThreadStoreError::Storage(sql_error(error))
}

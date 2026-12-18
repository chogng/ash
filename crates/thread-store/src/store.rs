use crate::ThreadStoreError;
use ash_history::CURRENT_STORED_EVENT_SCHEMA_VERSION;
use ash_history::StoredEvent;
use ash_protocol::Session;
use ash_protocol::SessionId;
use ash_protocol::SessionManagerInfo;
use ash_protocol::SessionManagerStatus;
use ash_protocol::SessionSource;
use ash_protocol::SessionStatus;
use ash_protocol::SessionThread;
use ash_protocol::ThreadId;
use ash_protocol::ThreadStatus;
use serde::Deserialize;
use serde::Serialize;

/// Lightweight durable facts used to list Sessions without replaying Thread history.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ThreadCatalogRecord {
    pub binding: agent_graph_store::ThreadBinding,
    pub session_id: SessionId,
    pub access: ash_protocol::SessionAccess,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub catalog_hidden: bool,
    pub thread: SessionThread,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[serde(alias = "workspace")]
    pub execution_target: Option<ash_protocol::SessionExecutionTarget>,
    /// An explicit directory command opts a Chat Session into directory execution.
    #[serde(default)]
    pub directory_configured: bool,
    /// Retained in the catalog so listing Sessions never replays histories to find a model.
    pub model: Option<ash_protocol::ModelRef>,
    /// Providers in future or resumable model selections, excluding completed invocation facts.
    /// Missing on older catalog rows; Core backfills it from history before skipping migration.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resumable_model_providers: Option<std::collections::BTreeSet<ash_protocol::ProviderId>>,
    pub sequence: u64,
    pub manager: SessionManagerInfo,
    pub archived_at_unix_ms: Option<u64>,
    pub stopped: bool,
    pub requires_startup_recovery: bool,
}

/// Builds the public Session tree from verified durable Thread facts.
pub fn session_from_catalog(
    mut records: Vec<ThreadCatalogRecord>,
) -> Result<Session, ThreadStoreError> {
    records.sort_by(|left, right| left.thread.thread_id.cmp(&right.thread.thread_id));
    let first = records
        .first()
        .ok_or_else(|| ThreadStoreError::Storage("empty Session catalog".into()))?;
    let session_id = first.session_id.clone();
    let root = records
        .iter()
        .find(|record| record.thread.thread_id.as_str() == session_id.as_str())
        .unwrap_or(first);
    let title = catalog_display_title(root).to_owned();
    let created_at_unix_ms = root.thread.created_at_unix_ms;
    let status = if records
        .iter()
        .all(|record| record.thread.status == ThreadStatus::Archived)
    {
        SessionStatus::Archived
    } else {
        SessionStatus::Active
    };
    let manager = catalog_session_manager(&records, created_at_unix_ms, status);
    // Creation identity survives journal replay, catalog rebuilds, and plan deletion.
    let source = SessionSource::from_session_id(&session_id);
    Ok(Session {
        session_id,
        source,
        access: root.access,
        title,
        status,
        execution_target: root.execution_target.clone(),
        model: root.model.clone(),
        manager,
        threads: records
            .into_iter()
            .map(|mut record| {
                // The outer catalog owns this fact. Old nested metadata must never overwrite it.
                if record.thread.title.is_empty() {
                    record.thread.title = record.preview.take().unwrap_or_default();
                }
                record.thread.manager = Some(record.manager);
                record.thread
            })
            .collect(),
    })
}

fn catalog_display_title(record: &ThreadCatalogRecord) -> &str {
    if record.thread.title.is_empty() {
        record.preview.as_deref().unwrap_or_default()
    } else {
        &record.thread.title
    }
}

fn catalog_session_manager(
    records: &[ThreadCatalogRecord],
    created_at_unix_ms: u64,
    lifecycle: SessionStatus,
) -> SessionManagerInfo {
    if lifecycle == SessionStatus::Archived {
        let stopped = records.iter().any(|record| record.stopped);
        let archived_at = records
            .iter()
            .filter_map(|record| record.archived_at_unix_ms)
            .max()
            .unwrap_or(created_at_unix_ms);
        let completed_at = records
            .iter()
            .filter(|record| record.manager.status == SessionManagerStatus::Completed)
            .map(|record| record.manager.status_changed_at_unix_ms)
            .max()
            .unwrap_or(archived_at);
        return SessionManagerInfo {
            status: if stopped {
                SessionManagerStatus::Stopped
            } else {
                SessionManagerStatus::Completed
            },
            status_changed_at_unix_ms: if stopped { archived_at } else { completed_at },
            activity: None,
            summary: None,
        };
    }
    for status in [
        SessionManagerStatus::NeedsInput,
        SessionManagerStatus::Working,
    ] {
        if let Some(record) = records
            .iter()
            .filter(|record| record.manager.status == status)
            .max_by_key(|record| record.manager.status_changed_at_unix_ms)
        {
            return record.manager.clone();
        }
    }
    records
        .iter()
        .filter(|record| record.manager.status != SessionManagerStatus::Idle)
        .max_by_key(|record| record.manager.status_changed_at_unix_ms)
        .map(|record| record.manager.clone())
        .unwrap_or(SessionManagerInfo {
            status: SessionManagerStatus::Idle,
            status_changed_at_unix_ms: created_at_unix_ms,
            activity: None,
            summary: None,
        })
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadEventBatch {
    pub history_index: Option<ThreadHistoryIndexUpdate>,
    pub history_prefixes: Vec<ash_history::HistoryPrefix>,
    pub batch_id: String,
    pub thread_id: ThreadId,
    pub expected_sequence: u64,
    pub events: Vec<StoredEvent>,
    pub catalog: ThreadCatalogRecord,
}

/// Durable authority that must still exist when an admission batch commits.
/// Checking and appending must be atomic with revocation, including through other connections.
#[derive(Clone, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ThreadEventPrecondition {
    /// The source Thread's immutable PR artifact generation authorizes its Session's Turn.
    PullRequestArtifact {
        source_thread_id: ThreadId,
        artifact_id: String,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AppendBatchResult {
    pub batch_id: String,
    pub committed_sequence: u64,
    pub event_count: usize,
}

/// A bounded, committed event range and the tail observed in the same storage snapshot.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadEventPage {
    pub events: Vec<StoredEvent>,
    pub current_sequence: u64,
}

/// A normalized selection of visible Turns. RPC owners validate their maximum page size.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ThreadHistoryWindow {
    Latest {
        turn_limit: std::num::NonZeroU32,
    },
    Before {
        turn_id: ash_protocol::TurnId,
        turn_limit: std::num::NonZeroU32,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadHistoryPage {
    pub thread: ash_protocol::Thread,
    pub has_older_turns: bool,
    pub pending_interactions: Vec<ash_protocol::AgentRequestEnvelope>,
    /// Older history cache rows omit these facts and can be rebuilt from their journal.
    pub agent_tree: Option<ThreadAgentTreeFacts>,
    pub transcript: Option<ThreadTranscriptMetadata>,
}

/// Durable metadata for the messages visible in a Thread history snapshot.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ThreadTranscriptMetadata {
    pub voice_transcripts: Vec<ash_protocol::VoiceTranscript>,
    pub message_times: std::collections::BTreeMap<ash_protocol::ItemId, u64>,
}

/// Facts recorded at the same sequence as the history header. The owning Session
/// assembles the tree and attributes delegation results when it reads its pages.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct ThreadAgentTreeFacts {
    pub node: ash_protocol::AgentTreeNodeProjection,
    pub delegation_results: Vec<ash_protocol::DelegationResult>,
}

/// A bounded walk of the visible Session catalog. Connection-specific filtering applies
/// before the page boundary so callers can advance through catalogs with mixed kinds.
pub struct SessionCatalogQuery {
    pub search: Option<String>,
    pub after: Option<ash_protocol::SessionCatalogCursor>,
    pub limit: std::num::NonZeroU32,
    pub access: Option<ash_protocol::SessionAccess>,
    pub archived: Option<bool>,
}

pub struct SessionCatalogPage {
    pub sessions: Vec<Session>,
    pub next_cursor: Option<ash_protocol::SessionCatalogCursor>,
}

impl SessionCatalogPage {
    /// Accepts a descending window with one optional lookahead row.
    pub fn from_window(mut sessions: Vec<Session>, limit: std::num::NonZeroU32) -> Self {
        let limit = limit.get() as usize;
        let next_cursor = if sessions.len() > limit {
            sessions.truncate(limit);
            sessions.last().map(Into::into)
        } else {
            None
        };
        Self {
            sessions,
            next_cursor,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ThreadHistoryIndexMode {
    Replace,
    Update,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadHistoryTurn {
    pub ordinal: usize,
    pub turn: ash_protocol::Turn,
    pub message_times: std::collections::BTreeMap<ash_protocol::ItemId, u64>,
}

/// Core-derived read cache committed alongside the canonical events, never an execution owner.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadHistoryIndexUpdate {
    /// Aggregate metadata without Turn bodies.
    pub thread: ash_protocol::Thread,
    pub turn_count: usize,
    pub pending_interactions: Vec<ash_protocol::AgentRequestEnvelope>,
    pub agent_tree: ThreadAgentTreeFacts,
    pub voice_transcripts: Vec<ash_protocol::VoiceTranscript>,
    pub turns: Vec<ThreadHistoryTurn>,
    pub mode: ThreadHistoryIndexMode,
}

/// Execution authority recorded separately when immutable history changes profile ownership.
/// An unbound remote history is readable but cannot start or resume Agent work.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ThreadExecutionBinding {
    Recorded,
    Remote { host: String, root: Option<String> },
}

impl ThreadExecutionBinding {
    pub fn apply(&self, target: &mut Option<ash_protocol::SessionExecutionTarget>) {
        match self {
            Self::Recorded => {}
            Self::Remote { host, root } => {
                *target = root
                    .as_ref()
                    .map(|root| ash_protocol::SessionExecutionTarget::Ssh {
                        host: host.clone(),
                        root: root.clone(),
                    });
            }
        }
    }

    pub fn require_bound(&self) -> Result<(), ThreadStoreError> {
        match self {
            Self::Remote { root: None, .. } => Err(ThreadStoreError::InvalidBatch(
                "remote history requires an explicit execution directory binding".into(),
            )),
            Self::Recorded | Self::Remote { root: Some(_), .. } => Ok(()),
        }
    }
}

/// A single indexed invocation, including records with missing usage or model identity.
pub struct ModelUsageEvent {
    pub completed_at_ms: u64,
    pub provider: Option<ash_protocol::ProviderId>,
    pub model: Option<ash_protocol::ModelId>,
    pub usage: Option<ash_protocol::ModelUsage>,
}

/// Loads and atomically extends the authoritative event history for one Thread.
///
/// Implementations must reject stale `expected_sequence` values. `append_batch` commits every
/// event or none, makes the complete batch durable before returning success, and excludes
/// uncommitted tail batches from subsequent `load` results.
pub trait ThreadStore: agent_graph_store::AgentGraphStore {
    /// Returns pairs in registration order, committing any new assignments before use.
    /// Every Thread in a Session shares the same namespace.
    fn environment_ids(
        &self,
        session_id: &SessionId,
        registered: &[ash_environment_id::RegisteredEnvironmentId],
    ) -> Result<Vec<ash_environment_id::EnvironmentIdPair>, ThreadStoreError>;

    /// Returns a page only when the derived index matches the committed event tail.
    fn read_history_page(
        &self,
        _thread_id: &ThreadId,
        _window: &ThreadHistoryWindow,
    ) -> Result<Option<ThreadHistoryPage>, ThreadStoreError> {
        Ok(None)
    }
    /// Reads one immutable Item from a current index. The inner value is absent when
    /// the requested coordinate does not exist. An absent index allows canonical replay.
    fn read_history_item(
        &self,
        _session_id: &SessionId,
        _thread_id: &ThreadId,
        _turn_id: &ash_protocol::TurnId,
        _ordinal: u32,
    ) -> Result<Option<Option<ash_protocol::ThreadItem>>, ThreadStoreError> {
        Ok(None)
    }
    fn history_index_sequence(
        &self,
        _thread_id: &ThreadId,
    ) -> Result<Option<u64>, ThreadStoreError> {
        Ok(None)
    }
    /// Installs a complete rebuild only if its sequence is still current.
    fn backfill_history_index(
        &self,
        _index: &ThreadHistoryIndexUpdate,
    ) -> Result<(), ThreadStoreError> {
        Ok(())
    }

    /// Visits each original invocation once, excluding inherited history prefixes.
    /// Persistent stores use a time index so the reader never has to load transcripts.
    fn visit_model_usage(
        &self,
        range: std::ops::Range<u64>,
        access: Option<ash_protocol::SessionAccess>,
        visit: &mut dyn FnMut(ModelUsageEvent) -> Result<(), ThreadStoreError>,
    ) -> Result<(), ThreadStoreError> {
        for entry in self.list_catalog()? {
            if access.is_some_and(|access| access != entry.access) {
                continue;
            }
            for stored in self.load(&entry.thread.thread_id)? {
                let event = match stored.event {
                    ash_protocol::ThreadEvent::ModelInvocationRecorded { record, .. } => {
                        ModelUsageEvent {
                            completed_at_ms: record.completed_at_unix_ms,
                            provider: record
                                .requested_model
                                .as_ref()
                                .map(|model| model.provider.clone()),
                            model: record
                                .resolved_model
                                .or_else(|| record.requested_model.map(|model| model.model)),
                            usage: record.usage,
                        }
                    }
                    ash_protocol::ThreadEvent::ModelUsageRecorded { usage, .. } => {
                        ModelUsageEvent {
                            completed_at_ms: u64::try_from(stored.recorded_at.0).map_err(|_| {
                                ThreadStoreError::Storage("invalid usage time".into())
                            })?,
                            provider: None,
                            model: None,
                            usage,
                        }
                    }
                    _ => continue,
                };
                if range.contains(&event.completed_at_ms) {
                    visit(event)?;
                }
            }
        }
        Ok(())
    }

    /// Returns newest shell tool inputs from at most eight Sessions and 64 calls, without
    /// replaying transcripts. Storage filters execution scope and age before loading content.
    fn recent_tool_calls(
        &self,
        query: &crate::RecentToolCallsQuery,
    ) -> Result<crate::RecentToolCalls, ThreadStoreError>;
    fn execution_binding(
        &self,
        _thread_id: &ThreadId,
    ) -> Result<ThreadExecutionBinding, ThreadStoreError> {
        Ok(ThreadExecutionBinding::Recorded)
    }
    fn list_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError>;

    /// Reads one Session's membership through its durable index, without replaying histories.
    fn list_session_thread_ids(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, ThreadStoreError>;

    fn list_catalog(&self) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError>;

    /// Reads the durable Session list without decoding every Thread record.
    fn list_sessions(&self) -> Result<Vec<Session>, ThreadStoreError>;

    fn list_sessions_page(
        &self,
        query: &SessionCatalogQuery,
    ) -> Result<SessionCatalogPage, ThreadStoreError> {
        use ash_protocol::SessionCatalogCursor;
        use ash_protocol::SessionStatus;

        let mut sessions = self.list_sessions()?;
        sessions.retain(|session| {
            query.search.as_ref().is_none_or(|search| {
                let title = session.title.to_lowercase();
                search
                    .split_whitespace()
                    .all(|word| title.contains(&word.to_lowercase()))
            }) && query.access.is_none_or(|access| session.access == access)
                && query
                    .archived
                    .is_none_or(|archived| (session.status == SessionStatus::Archived) == archived)
                && query
                    .after
                    .as_ref()
                    .is_none_or(|after| SessionCatalogCursor::from(session) < *after)
        });
        sessions.sort_by(|left, right| {
            (right.manager.status_changed_at_unix_ms, &right.session_id)
                .cmp(&(left.manager.status_changed_at_unix_ms, &left.session_id))
        });
        Ok(SessionCatalogPage::from_window(sessions, query.limit))
    }

    /// Looks up saved identities through the catalog only. Missing index rows never trigger repair.
    fn list_sessions_by_ids(&self, ids: &[SessionId]) -> Result<Vec<Session>, ThreadStoreError> {
        let mut sessions = Vec::new();
        for id in ids.iter().collect::<std::collections::BTreeSet<_>>() {
            let records = self.session_catalog(id)?;
            if !records.is_empty() && !records.iter().any(|record| record.catalog_hidden) {
                sessions.push(session_from_catalog(records)?);
            }
        }
        Ok(sessions)
    }

    /// Reads one Session list entry by identity.
    fn read_session(&self, session_id: &SessionId) -> Result<Option<Session>, ThreadStoreError>;

    /// Reads the catalog rows for one Session through the Session index.
    fn session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError>;

    /// Installs a missing or damaged catalog row from the authoritative Thread history.
    fn backfill_catalog(&self, record: &ThreadCatalogRecord) -> Result<(), ThreadStoreError>;

    /// Rebuilds one Session list entry from its verified Thread records.
    fn rebuild_session(&self, session_id: &SessionId) -> Result<(), ThreadStoreError>;

    /// Permanently removes every durable Thread owned by one Session.
    ///
    /// Implementations must delete the catalog, event history, and related per-Thread state in
    /// one atomic commit. The returned IDs are the Threads that were removed.
    fn delete_session(&self, session_id: &SessionId) -> Result<Vec<ThreadId>, ThreadStoreError>;

    fn load(&self, thread_id: &ThreadId) -> Result<Vec<StoredEvent>, ThreadStoreError>;

    /// Reads events strictly after a cursor. Indexed stores override this compatibility fallback.
    fn load_range(
        &self,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ThreadEventPage, ThreadStoreError> {
        if !(1..=500).contains(&limit) {
            return Err(ThreadStoreError::InvalidBatch(
                "event range limit must be 1..500".into(),
            ));
        }
        let events = self.load(thread_id)?;
        let current_sequence = events.last().map_or(0, |event| event.sequence);
        if after > current_sequence {
            return Err(ThreadStoreError::InvalidBatch(
                "event cursor exceeds committed history".into(),
            ));
        }
        Ok(ThreadEventPage {
            events: events
                .into_iter()
                .filter(|event| event.sequence > after)
                .take(limit)
                .collect(),
            current_sequence,
        })
    }

    /// Reads only this Thread's canonical voice observations within a fixed commit boundary.
    /// The returned tail and events must belong to one storage snapshot.
    fn read_voice_events(
        &self,
        thread_id: &ThreadId,
        after: u64,
        through: Option<u64>,
        filter: &ash_protocol::VoiceHistoryFilter,
        limit: usize,
    ) -> Result<ThreadEventPage, ThreadStoreError> {
        let events = self.load(thread_id)?;
        let current_sequence = events.last().map_or(0, |event| event.sequence);
        Ok(ThreadEventPage {
            events: events
                .into_iter()
                .filter(|event| {
                    event.sequence > after
                        && event.sequence <= through.unwrap_or(current_sequence)
                        && voice_event_matches(event, filter)
                })
                .take(limit)
                .collect(),
            current_sequence,
        })
    }

    /// Resolves and verifies a retained original prefix, including after source Thread deletion.
    fn load_history_prefix(
        &self,
        prefix: &ash_protocol::HistoryPrefixRef,
    ) -> Result<ash_history::HistoryPrefix, ThreadStoreError>;

    /// Durable cleanup work created only after the last retained history reference is removed.
    fn pending_checkpoint_cleanup(
        &self,
    ) -> Result<Vec<(String, ash_protocol::RepositoryCheckpoint)>, ThreadStoreError>;
    fn acknowledge_checkpoint_cleanup(&self, key: &str) -> Result<(), ThreadStoreError>;

    fn append_batch(&self, batch: &ThreadEventBatch)
    -> Result<AppendBatchResult, ThreadStoreError>;

    /// Commits a directory binding for every member of an unbound Session. Membership and
    /// per-Thread sequence checks must share the write transaction with all of the events.
    fn bind_session_directory(
        &self,
        _session: &SessionId,
        _batches: &[&ThreadEventBatch],
    ) -> Result<(), ThreadStoreError> {
        Err(ThreadStoreError::InvalidBatch(
            "Atomic Session binding is unavailable".into(),
        ))
    }

    /// Commits a batch only while its authority remains current. Stores without an
    /// atomic implementation must reject the request rather than check and then append.
    fn append_batch_with_precondition(
        &self,
        _batch: &ThreadEventBatch,
        _precondition: &ThreadEventPrecondition,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        Err(ThreadStoreError::InvalidBatch(
            "Thread store does not support admission preconditions".into(),
        ))
    }
}

/// Validates the complete write set against the catalog read inside the transaction.
pub fn validate_session_directory_binding(
    session: &SessionId,
    members: &[ThreadCatalogRecord],
    batches: &[&ThreadEventBatch],
) -> Result<(), ThreadStoreError> {
    let invalid =
        || ThreadStoreError::InvalidBatch("Session membership or directory changed".into());
    let target = &batches
        .first()
        .ok_or_else(invalid)?
        .catalog
        .execution_target;
    let root = members
        .iter()
        .find(|record| record.thread.thread_id.as_str() == session.as_str())
        .ok_or_else(invalid)?;
    if members.iter().any(|record| {
        &record.session_id != session || record.execution_target != root.execution_target
    }) {
        return Err(invalid());
    }
    let mut remaining = members
        .iter()
        .map(|record| &record.thread.thread_id)
        .collect::<std::collections::BTreeSet<_>>();
    for batch in batches {
        let [event] = batch.events.as_slice() else {
            return Err(invalid());
        };
        let ash_protocol::ThreadEvent::ThreadDirectoryChanged { root, thread_id } = &event.event
        else {
            return Err(invalid());
        };
        let requested = root
            .as_ref()
            .map(|path| ash_protocol::SessionExecutionTarget::Local { root: path.clone() });
        if &batch.catalog.session_id != session
            || &batch.catalog.execution_target != target
            || &requested != target
            || thread_id != &batch.thread_id
            || !remaining.remove(&batch.thread_id)
        {
            return Err(invalid());
        }
    }
    if !remaining.is_empty() {
        return Err(invalid());
    }
    Ok(())
}

/// A newly created conversation must inherit the last explicit Session directory even
/// when another process switched directories between reading its parent and committing.
pub fn validate_new_thread_directory(
    root: Option<&ThreadCatalogRecord>,
    new: &ThreadCatalogRecord,
) -> Result<(), ThreadStoreError> {
    if root.is_some_and(|root| {
        root.directory_configured && root.execution_target != new.execution_target
    }) {
        return Err(ThreadStoreError::InvalidBatch(
            "Session directory changed during Thread creation".into(),
        ));
    }
    Ok(())
}

pub fn validate_append_batch(
    batch: &ThreadEventBatch,
    actual_sequence: u64,
) -> Result<AppendBatchResult, ThreadStoreError> {
    if let Some(index) = &batch.history_index {
        if !index.thread.turns.is_empty()
            || index.thread.thread_id != batch.thread_id
            || index.thread.session_id != batch.catalog.session_id
            || index.thread.agent_id != batch.catalog.binding.agent_id
            || index.thread.sequence != batch.catalog.sequence
            || index
                .turns
                .iter()
                .any(|turn| turn.ordinal >= index.turn_count)
            || (index.mode == ThreadHistoryIndexMode::Replace
                && (index.turns.len() != index.turn_count
                    || index
                        .turns
                        .iter()
                        .enumerate()
                        .any(|(ordinal, turn)| ordinal != turn.ordinal)))
        {
            return Err(ThreadStoreError::InvalidBatch(
                "history index disagrees with its event batch".into(),
            ));
        }
    }
    if batch.expected_sequence != actual_sequence {
        return Err(ThreadStoreError::SequenceConflict {
            expected: batch.expected_sequence,
            actual: actual_sequence,
        });
    }
    if batch.batch_id.trim().is_empty() {
        return Err(ThreadStoreError::InvalidBatch(
            "batch ID must not be empty".into(),
        ));
    }
    if batch.events.is_empty() {
        return Err(ThreadStoreError::InvalidBatch(
            "batch must contain at least one event".into(),
        ));
    }
    for (index, event) in batch.events.iter().enumerate() {
        let sequence = batch.expected_sequence + index as u64 + 1;
        if event.schema_version != CURRENT_STORED_EVENT_SCHEMA_VERSION {
            return Err(ThreadStoreError::InvalidBatch(
                "new events must use the current schema version".into(),
            ));
        }
        if let ash_protocol::ThreadEvent::ThreadCreated {
            agent_id,
            origin,
            session_id,
            access,
            ..
        } = &event.event
        {
            if sequence != 1
                || agent_id.as_ref() != Some(&batch.catalog.binding.agent_id)
                || origin != &batch.catalog.binding.origin
                || session_id != &batch.catalog.session_id
                || access != &batch.catalog.access
            {
                return Err(ThreadStoreError::InvalidBatch(
                    "Thread creation and Agent binding disagree".into(),
                ));
            }
        }
        if let Some(origin) = ash_history::inherited_thread_origin(&event.event) {
            if origin != batch.catalog.binding.origin {
                return Err(ThreadStoreError::InvalidBatch(
                    "inherited context and Thread origin disagree".into(),
                ));
            }
        }
        if let ash_protocol::ThreadEvent::ItemCompleted {
            checkpoint_after_sequence: Some(after),
            ..
        } = &event.event
        {
            if *after < sequence
                || *after > batch.expected_sequence + batch.events.len() as u64
                || batch.events[index + 1..].iter().any(|next| {
                    next.sequence <= *after
                        && matches!(next.event, ash_protocol::ThreadEvent::ItemCompleted { .. })
                })
            {
                return Err(ThreadStoreError::InvalidBatch(
                    "message checkpoint crosses another message or its atomic commit".into(),
                ));
            }
        }
        if event.thread_id != batch.thread_id
            || event.event.thread_id() != &batch.thread_id
            || event.sequence != sequence
        {
            return Err(ThreadStoreError::InvalidBatch(
                "event Thread identity or sequence does not match its batch".into(),
            ));
        }
        if batch.events[..index]
            .iter()
            .any(|existing| existing.event_id == event.event_id)
        {
            return Err(ThreadStoreError::InvalidBatch(
                "event IDs must be unique within a batch".into(),
            ));
        }
    }
    if batch.catalog.thread.thread_id != batch.thread_id
        || batch.catalog.binding.thread_id != batch.thread_id
        || batch.catalog.binding.session_id != batch.catalog.session_id
        || batch.catalog.sequence != batch.expected_sequence + batch.events.len() as u64
    {
        return Err(ThreadStoreError::InvalidBatch(
            "catalog Thread identity or sequence does not match its batch".into(),
        ));
    }
    Ok(AppendBatchResult {
        batch_id: batch.batch_id.clone(),
        committed_sequence: batch.expected_sequence + batch.events.len() as u64,
        event_count: batch.events.len(),
    })
}

/// Validates a new branch against the source's committed catalog at the same storage boundary.
pub fn validate_binding_source(
    record: &ThreadCatalogRecord,
    source: &ThreadCatalogRecord,
) -> Result<(), ThreadStoreError> {
    record
        .binding
        .validate_source(&source.binding)
        .map_err(|error| ThreadStoreError::InvalidBatch(error.to_string()))?;
    let (sequence, replacement) = match &record.binding.origin {
        ash_protocol::ThreadOrigin::Root | ash_protocol::ThreadOrigin::Rewind { .. } => {
            return Ok(());
        }
        ash_protocol::ThreadOrigin::Fork {
            parent_sequence, ..
        }
        | ash_protocol::ThreadOrigin::TeamMember {
            parent_sequence, ..
        }
        | ash_protocol::ThreadOrigin::Comparison {
            parent_sequence, ..
        }
        | ash_protocol::ThreadOrigin::SideChat {
            parent_sequence, ..
        }
        | ash_protocol::ThreadOrigin::Message {
            parent_sequence, ..
        }
        | ash_protocol::ThreadOrigin::AgentSpawn {
            parent_sequence, ..
        } => (*parent_sequence, false),
        ash_protocol::ThreadOrigin::Replacement {
            source_sequence, ..
        } => (*source_sequence, true),
    };
    if sequence == 0
        || sequence > source.sequence
        || (replacement
            && (sequence != source.sequence
                || source.thread.status != ash_protocol::ThreadStatus::Archived))
    {
        return Err(ThreadStoreError::InvalidBatch(
            "Thread source sequence or replacement state is invalid".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;

/// Applies voice filters to canonical records; inherited history is never enumerated here.
pub fn voice_event_matches(event: &StoredEvent, filter: &ash_protocol::VoiceHistoryFilter) -> bool {
    let ash_protocol::ThreadEvent::VoiceTranscriptRecorded { transcript, .. } = &event.event else {
        return false;
    };
    filter
        .voice_session_id
        .as_ref()
        .is_none_or(|id| id == &transcript.voice_session_id)
        && filter
            .event_id
            .as_ref()
            .is_none_or(|id| id == &event.event_id.0)
        && filter
            .from_recorded_at_ms
            .is_none_or(|from| event.recorded_at.0 >= u128::from(from))
        && filter
            .to_recorded_at_ms
            .is_none_or(|to| event.recorded_at.0 < u128::from(to))
}

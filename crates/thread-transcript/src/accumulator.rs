use crate::ThreadTranscriptChange;
use crate::ThreadTranscriptEntry;
use crate::ThreadTranscriptTextAppend;
use crate::ThreadTranscriptUpdateEnvelope;
use crate::model::item_entry_id;
use crate::model::tool_output_entry_id;
use crate::model::turn_error_entry_id;
use crate::model::turn_plan_entry_id;
use ash_protocol::ItemDelta;
use ash_protocol::ItemId;
use ash_protocol::SessionId;
use ash_protocol::StreamCursor;
use ash_protocol::StreamInstanceId;
use ash_protocol::Thread;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ThreadUpdate;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolCallId;
use ash_protocol::ToolOutputStream;
use ash_protocol::TurnId;
use ash_protocol::TurnStatus;
use ash_utils_string::take_bytes_at_char_boundary;
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::collections::VecDeque;
use std::collections::btree_map::Entry;
use std::sync::Arc;

const MAX_TRANSIENT_ENTRIES: usize = 1_024;
const MAX_TRANSIENT_TEXT_BYTES: usize = 256 * 1024;
const MAX_COMMITTED_ITEM_IDS: usize = 4_096;
const MAX_TERMINAL_TURN_IDS: usize = 4_096;
const TRUNCATION_MARKER: &str = "\n… transient output truncated …";

/// One immutable revision. A pure append shares its updated entry with the
/// accumulator until the next write, so delivery never needs to hold its lock.
#[derive(Debug, Eq, PartialEq)]
pub enum TranscriptRevision {
    Changes(ThreadTranscriptUpdateEnvelope),
    TextAppend {
        append: ThreadTranscriptTextAppend,
        entry: Arc<ThreadTranscriptEntry>,
    },
}

impl TranscriptRevision {
    pub fn text_append(&self) -> Option<&ThreadTranscriptTextAppend> {
        match self {
            Self::Changes(_) => None,
            Self::TextAppend { append, .. } => Some(append),
        }
    }

    /// Resets and multi-entry changes always require a complete update.
    pub fn full_update(&self) -> Cow<'_, ThreadTranscriptUpdateEnvelope> {
        match self {
            Self::Changes(update) => Cow::Borrowed(update),
            Self::TextAppend { append, entry } => Cow::Owned(ThreadTranscriptUpdateEnvelope {
                session_id: append.session_id.clone(),
                thread_id: append.thread_id.clone(),
                durable_sequence: append.durable_sequence,
                revision: append.revision,
                stream_cursor: Some(append.stream_cursor.clone()),
                changes: vec![ThreadTranscriptChange::Upsert {
                    entry: entry.as_ref().clone(),
                }],
            }),
        }
    }
}

struct AppendedText {
    entry: Arc<ThreadTranscriptEntry>,
    text: String,
}

#[derive(Clone, Debug)]
pub(super) struct TranscriptAccumulator {
    session_id: SessionId,
    thread_id: ThreadId,
    durable_sequence: u64,
    revision: u64,
    stream_instance_id: Option<StreamInstanceId>,
    stream_sequence: u64,
    stream_valid: bool,
    transient_entries: BTreeMap<String, Arc<ThreadTranscriptEntry>>,
    transient_order: VecDeque<String>,
    committed_item_ids: BTreeSet<ItemId>,
    committed_item_order: VecDeque<ItemId>,
    terminal_turn_ids: BTreeSet<TurnId>,
    terminal_turn_order: VecDeque<TurnId>,
}

impl TranscriptAccumulator {
    pub fn new(session_id: SessionId, thread_id: ThreadId) -> Self {
        Self {
            session_id,
            thread_id,
            durable_sequence: 0,
            revision: 0,
            stream_instance_id: None,
            stream_sequence: 0,
            stream_valid: false,
            transient_entries: BTreeMap::new(),
            transient_order: VecDeque::new(),
            committed_item_ids: BTreeSet::new(),
            committed_item_order: VecDeque::new(),
            terminal_turn_ids: BTreeSet::new(),
            terminal_turn_order: VecDeque::new(),
        }
    }

    pub fn apply(&mut self, update: &ThreadUpdateEnvelope) -> Option<TranscriptRevision> {
        if update.session_id != self.session_id || update.thread_id != self.thread_id {
            return None;
        }
        let mut changes = Vec::new();
        match &update.update {
            ThreadUpdate::Committed { event } => {
                if update.durable_sequence <= self.durable_sequence {
                    return None;
                }
                self.durable_sequence = update.durable_sequence;
                self.apply_committed(event, update.recorded_at_unix_ms, &mut changes);
            }
            ThreadUpdate::ItemStarted { turn_id, item } => {
                if self
                    .accept_transient(turn_id, update, &mut changes)
                    .is_some()
                {
                    self.upsert_started(item, &mut changes);
                }
            }
            ThreadUpdate::ItemDelta {
                turn_id,
                item_id,
                delta,
            } => {
                if let Some(cursor) = self.accept_transient(turn_id, update, &mut changes)
                    && let Some(appended) =
                        self.append_item_delta(turn_id, item_id, delta, &mut changes)
                {
                    return Some(TranscriptRevision::TextAppend {
                        append: ThreadTranscriptTextAppend {
                            session_id: update.session_id.clone(),
                            thread_id: update.thread_id.clone(),
                            durable_sequence: update.durable_sequence,
                            revision: self.next_revision(),
                            stream_cursor: cursor.clone(),
                            entry_id: appended.entry.entry_id().to_owned(),
                            text: appended.text,
                        },
                        entry: appended.entry,
                    });
                }
            }
            ThreadUpdate::ToolOutputDelta {
                turn_id,
                tool_call_id,
                stream,
                text,
            } => {
                if self
                    .accept_transient(turn_id, update, &mut changes)
                    .is_some()
                {
                    self.append_tool_output(turn_id, tool_call_id, *stream, text, &mut changes);
                }
            }
        }
        if changes.is_empty() {
            return None;
        }
        Some(TranscriptRevision::Changes(
            ThreadTranscriptUpdateEnvelope {
                session_id: update.session_id.clone(),
                thread_id: update.thread_id.clone(),
                durable_sequence: update.durable_sequence,
                revision: self.next_revision(),
                stream_cursor: update.stream_cursor.clone(),
                changes,
            },
        ))
    }

    fn next_revision(&mut self) -> u64 {
        self.revision = self
            .revision
            .checked_add(1)
            .expect("transcript revision should not exhaust u64");
        self.revision
    }

    /// Builds a client snapshot from the supplied history window and its live transient entries.
    ///
    /// Returns `None` when the supplied Thread belongs to another accumulator scope.
    pub fn snapshot(&self, thread: &Thread) -> Option<crate::ThreadTranscriptSnapshot> {
        if thread.session_id != self.session_id || thread.thread_id != self.thread_id {
            return None;
        }
        let mut snapshot = crate::ThreadTranscriptSnapshot::from_thread(thread);
        snapshot.revision = self.revision;
        let live_turns = thread
            .turns
            .iter()
            .filter(|turn| match turn.status {
                TurnStatus::Created
                | TurnStatus::Running
                | TurnStatus::WaitingForApproval
                | TurnStatus::WaitingForUserInput
                | TurnStatus::WaitingForCapability
                | TurnStatus::Cancelling => true,
                TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted => false,
            })
            .map(|turn| &turn.turn_id)
            .collect::<BTreeSet<_>>();
        let committed_item_ids = thread
            .turns
            .iter()
            .flat_map(|turn| &turn.items)
            .map(ThreadItem::item_id)
            .collect::<BTreeSet<_>>();
        let completed_tools = thread
            .turns
            .iter()
            .flat_map(|turn| {
                turn.items.iter().filter_map(|item| {
                    if let ThreadItem::ToolResult { tool_call_id, .. } = item {
                        Some((&turn.turn_id, tool_call_id))
                    } else {
                        None
                    }
                })
            })
            .collect::<BTreeSet<_>>();
        // Reads can observe durable completion before its notification reaches this cache.
        // The supplied history window and terminal state remain authoritative for visibility.
        snapshot.entries.extend(
            self.transient_order
                .iter()
                .filter_map(|entry_id| self.transient_entries.get(entry_id).map(Arc::as_ref))
                .filter(|entry| {
                    entry
                        .turn_id()
                        .is_some_and(|turn| live_turns.contains(turn))
                })
                .filter(|entry| match entry {
                    ThreadTranscriptEntry::Item { item, .. } => {
                        !committed_item_ids.contains(item.item_id())
                    }
                    ThreadTranscriptEntry::ToolOutput {
                        turn_id,
                        tool_call_id,
                        ..
                    } => !completed_tools.contains(&(turn_id, tool_call_id)),
                    ThreadTranscriptEntry::VoiceTranscript { .. }
                    | ThreadTranscriptEntry::HookRun { .. }
                    | ThreadTranscriptEntry::SkillLoad { .. }
                    | ThreadTranscriptEntry::TurnPlan { .. }
                    | ThreadTranscriptEntry::TurnError { .. } => true,
                })
                .cloned(),
        );
        Some(snapshot)
    }

    fn clear_transient(&mut self) -> Vec<String> {
        let entry_ids = self.transient_order.drain(..).collect::<Vec<_>>();
        self.transient_entries.clear();
        entry_ids
    }

    // A gap can invalidate the current text even though the delta itself
    // cannot be applied. The clear must still reach every subscriber.
    fn accept_transient<'a>(
        &mut self,
        turn_id: &TurnId,
        update: &'a ThreadUpdateEnvelope,
        changes: &mut Vec<ThreadTranscriptChange>,
    ) -> Option<&'a StreamCursor> {
        // A late event from a retired Turn cannot replace another Turn's cursor.
        if self.terminal_turn_ids.contains(turn_id) {
            return None;
        }
        let cursor = update.stream_cursor.as_ref()?;
        if self.stream_instance_id.as_ref() != Some(&cursor.stream_instance_id) {
            self.stream_instance_id = Some(cursor.stream_instance_id.clone());
            self.stream_sequence = cursor.sequence;
            self.stream_valid = cursor.sequence == 1;
            if !self.transient_entries.is_empty() {
                self.clear_transient();
                changes.push(ThreadTranscriptChange::ClearTransient);
            }
            return self.stream_valid.then_some(cursor);
        }
        if cursor.sequence <= self.stream_sequence {
            return None;
        }
        let continuous = cursor.sequence == self.stream_sequence.saturating_add(1);
        self.stream_sequence = cursor.sequence;
        if !continuous {
            self.stream_valid = false;
            self.clear_transient();
            changes.push(ThreadTranscriptChange::ClearTransient);
            return None;
        }
        self.stream_valid.then_some(cursor)
    }

    fn apply_committed(
        &mut self,
        event: &ThreadEvent,
        timestamp: Option<u64>,
        changes: &mut Vec<ThreadTranscriptChange>,
    ) {
        match event {
            ThreadEvent::TurnSkillsLoaded { turn_id, loads, .. } => {
                changes.extend(loads.iter().map(|load| ThreadTranscriptChange::Upsert {
                    entry: crate::model::skill_load_entry(turn_id, load),
                }));
            }
            ThreadEvent::HookRunUpdated { run, .. } => {
                if let Some(turn_id) = &run.turn_id {
                    changes.push(ThreadTranscriptChange::Upsert {
                        entry: ThreadTranscriptEntry::HookRun {
                            entry_id: format!("hook:{}", run.run_id),
                            turn_id: turn_id.clone(),
                            run: run.clone(),
                        },
                    });
                }
            }
            ThreadEvent::ItemCompleted { item, .. } => {
                let entry_id = item_entry_id(item.item_id().as_str());
                self.remove_transient_entry(&entry_id);
                self.remember_committed_item(item.item_id().clone());
                if matches!(item, ThreadItem::Reasoning { text, .. } if text.is_empty()) {
                    changes.push(ThreadTranscriptChange::Remove {
                        entry_ids: vec![entry_id],
                    });
                    return;
                }
                if let ThreadItem::ToolResult { tool_call_id, .. } = item {
                    let removed = self.remove_tool_output(tool_call_id);
                    if !removed.is_empty() {
                        changes.push(ThreadTranscriptChange::Remove { entry_ids: removed });
                    }
                }
                changes.push(ThreadTranscriptChange::Upsert {
                    entry: ThreadTranscriptEntry::Item {
                        entry_id,
                        turn_id: item.turn_id().clone(),
                        item: item.clone(),
                        transient: false,
                        timestamp,
                    },
                });
            }
            ThreadEvent::PlanUpdated { turn_id, plan, .. } => {
                changes.push(ThreadTranscriptChange::Upsert {
                    entry: ThreadTranscriptEntry::TurnPlan {
                        entry_id: turn_plan_entry_id(turn_id.as_str()),
                        turn_id: turn_id.clone(),
                        plan: plan.clone(),
                    },
                });
            }
            ThreadEvent::TurnFailed { turn_id, error, .. }
            | ThreadEvent::TurnInterrupted {
                turn_id,
                error: Some(error),
                ..
            } => {
                let removed = self.retire_turn(turn_id);
                if !removed.is_empty() {
                    changes.push(ThreadTranscriptChange::Remove { entry_ids: removed });
                }
                changes.push(ThreadTranscriptChange::Upsert {
                    entry: ThreadTranscriptEntry::TurnError {
                        entry_id: turn_error_entry_id(turn_id.as_str()),
                        turn_id: turn_id.clone(),
                        error: error.clone(),
                    },
                });
            }
            ThreadEvent::TurnCompleted { turn_id, .. }
            | ThreadEvent::TurnInterrupted {
                turn_id,
                error: None,
                ..
            } => {
                let removed = self.retire_turn(turn_id);
                if !removed.is_empty() {
                    changes.push(ThreadTranscriptChange::Remove { entry_ids: removed });
                }
            }
            ThreadEvent::VoiceTranscriptRecorded { transcript, .. } => {
                changes.push(ThreadTranscriptChange::Upsert {
                    entry: ThreadTranscriptEntry::VoiceTranscript {
                        entry_id: transcript.item_id.to_string(),
                        transcript: transcript.clone(),
                    },
                });
            }
            ThreadEvent::HistoryPrefixBound { .. }
            | ThreadEvent::ThreadHistoryMoved { .. }
            | ThreadEvent::ThreadCreated { .. }
            | ThreadEvent::SessionCatalogVisibilityChanged { .. }
            | ThreadEvent::ThreadArchived { .. }
            | ThreadEvent::ThreadRestored { .. }
            | ThreadEvent::ThreadMovedToSession { .. }
            | ThreadEvent::ThreadDirectoryChanged { .. }
            | ThreadEvent::ThreadTitleChanged { .. }
            | ThreadEvent::ThreadRecapUpdated { .. }
            | ThreadEvent::GoalCreated { .. }
            | ThreadEvent::GoalUpdated { .. }
            | ThreadEvent::GoalCleared { .. }
            | ThreadEvent::UserGoalChanged { .. }
            | ThreadEvent::AdvisorConfigured { .. }
            | ThreadEvent::ModelProvidersMigrated { .. }
            | ThreadEvent::TurnExecutionBound { .. }
            | ThreadEvent::AgentContextSeedCommitted { .. }
            | ThreadEvent::HistoryImported { .. }
            | ThreadEvent::ForkHistoryImported { .. }
            | ThreadEvent::ForkTurnImported { .. }
            | ThreadEvent::ForkHistoryImportCompleted { .. }
            | ThreadEvent::ContextCheckpointCommitted { .. }
            | ThreadEvent::ContextOverflowRecoveryCommitted { .. }
            | ThreadEvent::TurnAccepted { .. }
            | ThreadEvent::TurnStarted { .. }
            | ThreadEvent::RetiredTurnEvent { .. }
            | ThreadEvent::TurnPermissionPolicyChanged { .. }
            | ThreadEvent::TurnSteered { .. }
            | ThreadEvent::TurnSteerDelivered { .. }
            | ThreadEvent::TurnExecutionAttempted { .. }
            | ThreadEvent::ModelUsageRecorded { .. }
            | ThreadEvent::ModelInvocationRecorded { .. }
            | ThreadEvent::ModelResponseEvaluated { .. }
            | ThreadEvent::InteractionRequested { .. }
            | ThreadEvent::InteractionResolved { .. }
            | ThreadEvent::ToolExecutionStarted { .. }
            | ThreadEvent::ToolExecutionEscalated { .. }
            | ThreadEvent::InteractionCancelled { .. }
            | ThreadEvent::TurnCancelling { .. }
            | ThreadEvent::DelegationRequested { .. }
            | ThreadEvent::DelegationStarted { .. }
            | ThreadEvent::DelegationCancellationRequested { .. }
            | ThreadEvent::AgentCancellationReceived { .. }
            | ThreadEvent::DelegationResultProduced { .. }
            | ThreadEvent::DelegationResultReceived { .. }
            | ThreadEvent::AgentMessageSent { .. }
            | ThreadEvent::AgentMessageReceived { .. }
            | ThreadEvent::AgentJoinRequested { .. }
            | ThreadEvent::AgentJoinSatisfied { .. } => {}
        }
    }

    fn upsert_started(&mut self, item: &ThreadItem, changes: &mut Vec<ThreadTranscriptChange>) {
        if self.committed_item_ids.contains(item.item_id()) {
            return;
        }
        let entry = ThreadTranscriptEntry::Item {
            entry_id: item_entry_id(item.item_id().as_str()),
            turn_id: item.turn_id().clone(),
            item: item.clone(),
            transient: true,
            timestamp: None,
        };
        self.store_transient(entry.clone(), changes);
        changes.push(ThreadTranscriptChange::Upsert { entry });
    }

    fn append_item_delta(
        &mut self,
        turn_id: &TurnId,
        item_id: &ItemId,
        delta: &ItemDelta,
        changes: &mut Vec<ThreadTranscriptChange>,
    ) -> Option<AppendedText> {
        if self.committed_item_ids.contains(item_id) {
            return None;
        }
        let entry_id = item_entry_id(item_id.as_str());
        let (entry, existing) = match self.transient_entries.entry(entry_id.clone()) {
            Entry::Occupied(entry) => (entry.into_mut(), true),
            Entry::Vacant(entry) => {
                self.transient_order.push_back(entry_id.clone());
                let item = ThreadTranscriptEntry::Item {
                    entry_id,
                    turn_id: turn_id.clone(),
                    item: item_from_delta(turn_id, item_id, delta),
                    transient: true,
                    timestamp: None,
                };
                (entry.insert(Arc::new(item)), false)
            }
        };
        let ThreadTranscriptEntry::Item { item, .. } = Arc::make_mut(entry) else {
            return None;
        };
        match (item, delta) {
            (ThreadItem::AgentMessage { text, .. }, ItemDelta::AgentMessage { text: addition }) => {
                // Truncating an oversized initial value can replace existing bytes.
                let start = text.len();
                let preserves_prefix = start <= MAX_TRANSIENT_TEXT_BYTES - TRUNCATION_MARKER.len()
                    || text.ends_with(TRUNCATION_MARKER);
                append_bounded(text, addition);
                if existing && changes.is_empty() && preserves_prefix {
                    let text = text[start..].to_owned();
                    return Some(AppendedText {
                        entry: Arc::clone(entry),
                        text,
                    });
                }
            }
            (item, delta) => {
                if !append_matching_delta(item, delta) {
                    return None;
                }
            }
        }
        let entry = entry.as_ref().clone();
        self.trim_transient(changes);
        changes.push(ThreadTranscriptChange::Upsert { entry });
        None
    }

    fn append_tool_output(
        &mut self,
        turn_id: &TurnId,
        tool_call_id: &ToolCallId,
        stream: ToolOutputStream,
        text: &str,
        changes: &mut Vec<ThreadTranscriptChange>,
    ) {
        let entry_id = tool_output_entry_id(turn_id.as_str(), tool_call_id, stream);
        let entry = match self.transient_entries.entry(entry_id.clone()) {
            Entry::Occupied(entry) => entry.into_mut(),
            Entry::Vacant(entry) => {
                self.transient_order.push_back(entry_id.clone());
                entry.insert(Arc::new(ThreadTranscriptEntry::ToolOutput {
                    entry_id,
                    turn_id: turn_id.clone(),
                    tool_call_id: tool_call_id.clone(),
                    stream,
                    text: String::new(),
                }))
            }
        };
        let ThreadTranscriptEntry::ToolOutput { text: output, .. } = Arc::make_mut(entry) else {
            return;
        };
        append_tool_output_tail(output, text);
        let entry = entry.as_ref().clone();
        self.trim_transient(changes);
        changes.push(ThreadTranscriptChange::Upsert { entry });
    }

    fn store_transient(
        &mut self,
        entry: ThreadTranscriptEntry,
        changes: &mut Vec<ThreadTranscriptChange>,
    ) {
        let entry_id = entry.entry_id().to_owned();
        if !self.transient_entries.contains_key(&entry_id) {
            self.transient_order.push_back(entry_id.clone());
        }
        self.transient_entries.insert(entry_id, Arc::new(entry));
        self.trim_transient(changes);
    }

    fn trim_transient(&mut self, changes: &mut Vec<ThreadTranscriptChange>) {
        while self.transient_entries.len() > MAX_TRANSIENT_ENTRIES {
            let Some(expired) = self.transient_order.pop_front() else {
                break;
            };
            if self.transient_entries.remove(&expired).is_some() {
                changes.push(ThreadTranscriptChange::Remove {
                    entry_ids: vec![expired],
                });
            }
        }
    }

    fn remove_transient_entry(&mut self, entry_id: &str) {
        self.transient_entries.remove(entry_id);
        self.transient_order
            .retain(|candidate| candidate != entry_id);
    }

    fn remove_tool_output(&mut self, tool_call_id: &ToolCallId) -> Vec<String> {
        let removed = self
            .transient_entries
            .iter()
            .filter_map(|(entry_id, entry)| match entry.as_ref() {
                ThreadTranscriptEntry::ToolOutput {
                    tool_call_id: candidate,
                    ..
                } if candidate == tool_call_id => Some(entry_id.clone()),
                ThreadTranscriptEntry::Item { .. }
                | ThreadTranscriptEntry::TurnPlan { .. }
                | ThreadTranscriptEntry::TurnError { .. }
                | ThreadTranscriptEntry::ToolOutput { .. } => None,
                ThreadTranscriptEntry::VoiceTranscript { .. }
                | ThreadTranscriptEntry::HookRun { .. }
                | ThreadTranscriptEntry::SkillLoad { .. } => None,
            })
            .collect::<Vec<_>>();
        for entry_id in &removed {
            self.remove_transient_entry(entry_id);
        }
        removed
    }

    fn retire_turn(&mut self, turn_id: &TurnId) -> Vec<String> {
        // Keep bounded tombstones alongside the existing committed-item cache so
        // delayed producers cannot resurrect transient content after termination.
        if self.terminal_turn_ids.insert(turn_id.clone()) {
            self.terminal_turn_order.push_back(turn_id.clone());
        }
        while self.terminal_turn_ids.len() > MAX_TERMINAL_TURN_IDS {
            let Some(expired) = self.terminal_turn_order.pop_front() else {
                break;
            };
            self.terminal_turn_ids.remove(&expired);
        }
        let removed = self
            .transient_entries
            .iter()
            .filter(|(_, entry)| entry.turn_id() == Some(turn_id))
            .map(|(entry_id, _)| entry_id.clone())
            .collect::<Vec<_>>();
        for entry_id in &removed {
            self.remove_transient_entry(entry_id);
        }
        removed
    }

    fn remember_committed_item(&mut self, item_id: ItemId) {
        if self.committed_item_ids.insert(item_id.clone()) {
            self.committed_item_order.push_back(item_id);
        }
        while self.committed_item_ids.len() > MAX_COMMITTED_ITEM_IDS {
            let Some(expired) = self.committed_item_order.pop_front() else {
                break;
            };
            self.committed_item_ids.remove(&expired);
        }
    }
}

fn item_from_delta(turn_id: &TurnId, item_id: &ItemId, delta: &ItemDelta) -> ThreadItem {
    match delta {
        ItemDelta::ToolCallArguments {
            tool_call_id, name, ..
        } => ThreadItem::ToolCall {
            item_id: item_id.clone(),
            turn_id: turn_id.clone(),
            tool_call_id: tool_call_id.clone(),
            name: name.clone(),
            arguments_json: String::new(),
            binding: None,
        },
        ItemDelta::AgentMessage { .. } | ItemDelta::AgentMessagePhase { .. } => {
            ThreadItem::AgentMessage {
                phase: None,
                citations: None,
                item_id: item_id.clone(),
                turn_id: turn_id.clone(),
                text: String::new(),
            }
        }
        ItemDelta::Reasoning { .. } => ThreadItem::Reasoning {
            state: Vec::new(),
            item_id: item_id.clone(),
            turn_id: turn_id.clone(),
            text: String::new(),
        },
        ItemDelta::Plan { .. } => ThreadItem::Plan {
            item_id: item_id.clone(),
            turn_id: turn_id.clone(),
            text: String::new(),
        },
    }
}

fn append_matching_delta(item: &mut ThreadItem, delta: &ItemDelta) -> bool {
    if let ItemDelta::ToolCallArguments {
        tool_call_id,
        name,
        arguments,
    } = delta
    {
        if let ThreadItem::ToolCall {
            tool_call_id: current,
            name: current_name,
            arguments_json,
            binding,
            ..
        } = item
        {
            if current == tool_call_id && binding.is_none() {
                *current_name = name.clone();
                append_bounded(arguments_json, arguments);
                return true;
            }
        }
        return false;
    }
    if let ItemDelta::AgentMessagePhase { phase } = delta {
        if let ThreadItem::AgentMessage { phase: target, .. } = item {
            *target = phase.clone();
            return true;
        }
        return false;
    }
    let (target, addition) = match (item, delta) {
        (ThreadItem::Reasoning { text, .. }, ItemDelta::Reasoning { text: addition })
        | (ThreadItem::Plan { text, .. }, ItemDelta::Plan { text: addition }) => (text, addition),
        _ => return false,
    };
    append_bounded(target, addition);
    true
}

fn append_tool_output_tail(target: &mut String, addition: &str) {
    const PREFIX: &str = "… transient output truncated …\n";
    let already_truncated = target.starts_with(PREFIX);
    if !already_truncated && target.len().saturating_add(addition.len()) <= MAX_TRANSIENT_TEXT_BYTES
    {
        target.push_str(addition);
        return;
    }

    let start = if already_truncated { PREFIX.len() } else { 0 };
    let capacity = MAX_TRANSIENT_TEXT_BYTES - PREFIX.len();
    let kept_addition =
        &addition[addition.ceil_char_boundary(addition.len().saturating_sub(capacity))..];
    let keep_target = capacity - kept_addition.len();
    let target_start =
        target.ceil_char_boundary(start.max(target.len().saturating_sub(keep_target)));
    target.replace_range(..target_start, PREFIX);
    target.push_str(kept_addition);
}

fn append_bounded(target: &mut String, addition: &str) {
    if target.ends_with(TRUNCATION_MARKER) {
        return;
    }
    let content_limit = MAX_TRANSIENT_TEXT_BYTES - TRUNCATION_MARKER.len();
    if target.len() >= content_limit {
        truncate_to_char_boundary(target, content_limit);
        target.push_str(TRUNCATION_MARKER);
        return;
    }
    let available = content_limit - target.len();
    if addition.len() <= available {
        target.push_str(addition);
        return;
    }
    target.push_str(take_bytes_at_char_boundary(addition, available));
    target.push_str(TRUNCATION_MARKER);
}

fn truncate_to_char_boundary(value: &mut String, maximum: usize) {
    let end = take_bytes_at_char_boundary(value, maximum).len();
    value.truncate(end);
}

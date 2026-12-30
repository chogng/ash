use crate::CoreError;
use crate::canonical_json::canonicalize_json;
use crate::context::ContextCalibration;
use crate::context::next_context_calibrations;
use crate::multi_agent::validate_context_seed_digest;
use crate::multi_agent::validate_delegation_result_digest;
use crate::state::transition_turn_status;
use ash_history::StoredEvent;
use ash_history::ThreadCommandReceipt;
use ash_history::supports_stored_event_schema_version;
use ash_protocol::AgentContextSeed;
use ash_protocol::AgentJoin;
use ash_protocol::AgentJoinId;
use ash_protocol::AgentJoinPolicy;
use ash_protocol::AgentJoinStatus;
use ash_protocol::AgentMessage;
use ash_protocol::AgentMessageId;
use ash_protocol::AgentRequest;
use ash_protocol::AgentResponse;
use ash_protocol::ApprovalMode;
use ash_protocol::CommandId;
use ash_protocol::ContextCheckpoint;
use ash_protocol::ContextCheckpointId;
use ash_protocol::ContextSourceDigest;
use ash_protocol::ContextSourceRange;
use ash_protocol::DelegationId;
use ash_protocol::DelegationResult;
use ash_protocol::FrozenSkillActivation;
use ash_protocol::ItemId;
use ash_protocol::ModelContextUsage;
use ash_protocol::ModelContextUsageSource;
use ash_protocol::ModelInputEstimate;
use ash_protocol::ModelRef;
use ash_protocol::ModelReferenceCostSummary;
use ash_protocol::ModelUsage;
use ash_protocol::ModelUsageSummary;
use ash_protocol::PlanUpdate;
use ash_protocol::RequestId;
use ash_protocol::SessionId;
use ash_protocol::StableTurnError;
use ash_protocol::StableTurnErrorCode;
use ash_protocol::Thread;
use ash_protocol::ThreadArchiveReason;
use ash_protocol::ThreadCommand;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ThreadStatus;
use ash_protocol::ToolCallId;
use ash_protocol::ToolMode;
use ash_protocol::ToolProfileSnapshot;
use ash_protocol::Turn;
use ash_protocol::TurnExecutionBinding;
use ash_protocol::TurnId;
use ash_protocol::TurnInstructions;
use ash_protocol::TurnInteraction;
use ash_protocol::TurnKind;
use ash_protocol::TurnStatus;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;

#[path = "thread_reducer_approval.rs"]
mod approval;

/// Provenance of the immutable Side Chat prefix, derived when its history is replayed.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct ReferenceHistory {
    pub(crate) threads: BTreeSet<ThreadId>,
    pub(crate) turns: BTreeSet<TurnId>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadSnapshot {
    /// Maximum canonical observation time, replayed independently of model compaction.
    pub(crate) recorded_at_floor: ash_history::Timestamp,
    pub(crate) user_time_contexts: BTreeMap<ItemId, ash_protocol::TimeContext>,
    pub(crate) message_times: BTreeMap<ItemId, u64>,
    pub(crate) history_sources: BTreeMap<ThreadId, ash_protocol::HistoryPrefixRef>,
    pub(crate) reference_history: Arc<ReferenceHistory>,
    pub(crate) message_checkpoints: BTreeMap<ItemId, ash_protocol::MessageCheckpoint>,
    pub(crate) history_redo: Vec<ash_protocol::ThreadHistoryCheckpoint>,
    pub(crate) history_workspace: Option<ash_protocol::WorkspaceCheckpoint>,
    pub agent_id: ash_protocol::AgentId,
    pub origin: ash_protocol::ThreadOrigin,
    pub access: ash_protocol::SessionAccess,
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub created_at_unix_ms: u64,
    pub parent_thread_id: Option<ThreadId>,
    pub forked_from_id: Option<ThreadId>,
    pub title: String,
    pub(crate) creation_title: String,
    pub(crate) recap: Option<crate::thread_recap::SavedThreadRecap>,
    pub execution_target: Option<ash_protocol::SessionExecutionTarget>,
    pub(crate) directory_configured: bool,
    pub(crate) catalog_hidden: bool,
    pub status: ThreadStatus,
    pub archived_at_unix_ms: Option<u64>,
    pub archive_reason: Option<ThreadArchiveReason>,
    pub turn_execution_binding: Option<TurnExecutionBinding>,
    pub sequence: u64,
    pub usage: ModelUsageSummary,
    pub reference_cost: ModelReferenceCostSummary,
    pub goal: Option<ash_protocol::ThreadGoal>,
    pub(crate) user_goal_changes: Vec<(u64, ash_protocol::UserGoalChange)>,
    pub advisor: ash_protocol::AdvisorSelection,
    /// The Turn that crossed a Goal budget. This is derived from the event log and lets the
    /// remainder of that in-flight Turn be accounted without charging later Turns.
    pub(crate) goal_budget_limited_turn_id: Option<TurnId>,
    pub(crate) usage_baseline: Option<crate::context::UsageBaseline>,
    pub(crate) context_calibrations: Vec<ContextCalibration>,
    pub turns: Vec<TurnSnapshot>,
    pub hook_runs: Vec<ash_protocol::HookRunRecord>,
    pub items: Vec<ThreadItem>,
    pub voice_transcripts: Vec<ash_protocol::VoiceTranscript>,
    pub context_checkpoints: Vec<ContextCheckpoint>,
    pub context_overflow_recoveries: BTreeMap<TurnId, ContextCheckpointId>,
    pub item_sequences: BTreeMap<ItemId, u64>,
    pub event_digests: BTreeMap<u64, String>,
    pub commands: Vec<ThreadCommandSnapshot>,
    pub steer_deliveries: BTreeMap<CommandId, u64>,
    pub seen_interaction_ids: BTreeSet<RequestId>,
    pub resolved_interactions: Vec<ResolvedTurnInteraction>,
    pub started_tool_calls: BTreeSet<ToolCallId>,
    pub tool_execution_starts: BTreeMap<ToolCallId, ToolExecutionStartSnapshot>,
    pub escalated_tool_calls: BTreeSet<ToolCallId>,
    /// Root/fork configuration. Delegated Threads carry the same configuration in their seed.
    pub agent: Option<ash_protocol::AgentConfiguration>,
    pub agent_context_seed: Option<AgentContextSeed>,
    pub delegations: BTreeMap<DelegationId, DelegationSnapshot>,
    pub agent_cancellations_received: BTreeSet<DelegationId>,
    pub agent_joins: BTreeMap<AgentJoinId, AgentJoin>,
    pub produced_delegation_results: BTreeMap<DelegationId, DelegationResult>,
    pub received_delegation_results: BTreeMap<DelegationId, DelegationResult>,
    pub sent_agent_messages: BTreeMap<AgentMessageId, AgentMessage>,
    pub received_agent_messages: BTreeMap<AgentMessageId, AgentMessage>,
    pub(crate) fork_import: Option<ForkImportSnapshot>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ForkImportSnapshot {
    source_thread_id: ThreadId,
    source_sequence: u64,
    next_turn_index: u64,
    turn_ids: BTreeSet<TurnId>,
    item_ids: BTreeSet<ItemId>,
    tool_calls: BTreeSet<(TurnId, ToolCallId)>,
    tool_results: BTreeSet<(TurnId, ToolCallId)>,
}

impl ThreadSnapshot {
    pub(crate) fn is_primary_turn(&self, turn: &TurnSnapshot) -> bool {
        self.parent_thread_id.is_none() && turn.kind == TurnKind::Coding
    }

    pub(crate) fn has_active_turn(&self) -> bool {
        self.turns.iter().rev().any(TurnSnapshot::is_active)
    }

    pub(crate) fn find_turn(&self, turn_id: &TurnId) -> Result<&TurnSnapshot, CoreError> {
        self.turns
            .iter()
            .rev()
            .find(|turn| turn.turn_id == *turn_id)
            .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))
    }

    /// Exact file boundary selected by undo/redo, until a new Turn resumes execution.
    /// A visible Turn can be only a prefix of its original capture at this boundary.
    pub fn restored_workspace(&self) -> Option<&ash_protocol::WorkspaceCheckpoint> {
        self.history_workspace.as_ref()
    }

    /// Returns the policy frozen by admission, including for resumed and delegated execution.
    pub fn context_policy(&self, turn_id: &TurnId) -> ash_protocol::ContextCompactionPolicy {
        self.commands
            .iter()
            .find_map(
                |command| match (&command.receipt.command, &command.result) {
                    (
                        ThreadCommand::StartTurn { context_policy, .. },
                        ThreadCommandResult::TurnAccepted { turn_id: accepted },
                    ) if accepted == turn_id => Some(context_policy.clone()),
                    _ => None,
                },
            )
            .unwrap_or_default()
    }
    /// Returns the single configuration selected when this Thread was created.
    pub fn agent_configuration(&self) -> Option<&ash_protocol::AgentConfiguration> {
        self.agent_context_seed
            .as_ref()
            .map(|seed| &seed.agent)
            .or(self.agent.as_ref())
    }

    pub(crate) fn context_calibration(
        &self,
        model: &ModelRef,
        estimator_revision: &str,
    ) -> Option<&ContextCalibration> {
        self.context_calibrations
            .iter()
            .find(|calibration| calibration.matches(model, estimator_revision))
    }

    pub fn context_source_digest(
        &self,
        range: ContextSourceRange,
    ) -> Result<ContextSourceDigest, CoreError> {
        if range.start_sequence == 0 || range.start_sequence > range.end_sequence {
            return Err(CoreError::Context(
                "context source range must be a non-empty inclusive sequence range".into(),
            ));
        }
        let mut hasher = Sha256::new();
        for sequence in range.start_sequence..=range.end_sequence {
            let digest = self.event_digests.get(&sequence).ok_or_else(|| {
                CoreError::Context(format!(
                    "context source range references unavailable Thread sequence {sequence}"
                ))
            })?;
            hasher.update(sequence.to_be_bytes());
            hasher.update(digest.as_bytes());
        }
        ContextSourceDigest::new(format!("sha256:{:x}", hasher.finalize()))
            .map_err(|error| CoreError::Context(error.to_string()))
    }

    pub(crate) fn context_items_digest(
        &self,
        range: ContextSourceRange,
        items: &[ItemId],
    ) -> Result<ContextSourceDigest, CoreError> {
        let source = self.context_source_digest(range)?;
        let selected = items
            .iter()
            .map(|id| {
                self.items
                    .iter()
                    .find(|item| item.item_id() == id)
                    .ok_or_else(|| {
                        CoreError::Journal("checkpoint refers to missing history content".into())
                    })
            })
            .collect::<Result<Vec<_>, _>>()?;
        let encoded = serde_json::to_vec(&(source, selected))
            .map_err(|error| CoreError::Journal(error.to_string()))?;
        ContextSourceDigest::new(format!("sha256:{:x}", Sha256::digest(encoded)))
            .map_err(|error| CoreError::Journal(error.to_string()))
    }

    /// Builds the canonical public Thread projection without exposing command receipts.
    pub fn public_thread(&self) -> Thread {
        self.public_history_thread(0..self.turns.len())
    }

    /// Returns whether a Turn owns an exact durable Tool Call that has no terminal result.
    pub fn has_resumable_tool_continuation(&self, turn_id: &TurnId) -> bool {
        self.pending_tool_calls(turn_id).next().is_some()
    }

    /// Results always follow their unique call in the journal. Scanning backwards
    /// lets a status read stop at the newest outstanding call.
    pub(crate) fn pending_tool_calls<'a>(
        &'a self,
        turn_id: &'a TurnId,
    ) -> impl Iterator<Item = &'a ThreadItem> {
        let mut completed = BTreeSet::new();
        self.items.iter().rev().filter(move |item| match item {
            ThreadItem::ToolResult {
                turn_id: owner,
                tool_call_id,
                ..
            } if owner == turn_id => {
                completed.insert(tool_call_id);
                false
            }
            ThreadItem::ToolCall {
                turn_id: owner,
                tool_call_id,
                ..
            } if owner == turn_id => !completed.remove(tool_call_id),
            _ => false,
        })
    }

    /// Returns the total duration of terminal Turns that started in this Thread.
    pub fn completed_turn_duration_ms(&self) -> u64 {
        self.turns
            .iter()
            .filter_map(|turn| turn.duration_ms)
            .fold(0, u64::saturating_add)
    }

    /// Returns the start time of the current non-terminal Turn, when one is running.
    pub fn active_turn_started_at_unix_ms(&self) -> Option<u64> {
        self.turns
            .iter()
            .rev()
            .find(|turn| {
                matches!(
                    turn.status,
                    TurnStatus::Running
                        | TurnStatus::WaitingForApproval
                        | TurnStatus::WaitingForUserInput
                        | TurnStatus::WaitingForCapability
                        | TurnStatus::Cancelling
                )
            })?
            .started_at_unix_ms
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TurnSnapshot {
    pub turn_id: TurnId,
    pub status: TurnStatus,
    pub status_changed_at_unix_ms: u64,
    pub started_at_unix_ms: Option<u64>,
    pub duration_ms: Option<u64>,
    pub kind: TurnKind,

    pub instructions: Option<TurnInstructions>,
    pub directory: Option<ash_protocol::SessionExecutionTarget>,
    pub model: Option<ModelRef>,
    pub model_routing: Option<ash_protocol::TurnModelRouting>,
    pub reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    pub advisor: Option<ash_protocol::AdvisorConfig>,
    pub policy_revision: String,
    pub approval_mode: ApprovalMode,
    pub tool_mode: ToolMode,
    pub activated_skills: Vec<FrozenSkillActivation>,
    pub skill_loads: Vec<ash_protocol::TurnSkillLoad>,
    pub failure: Option<StableTurnError>,
    pub pending_interaction: Option<TurnInteraction>,
    pub execution_backend_attempt: Option<String>,
    pub tool_profile: Option<ToolProfileSnapshot>,
    pub plan: Option<PlanUpdate>,
    pub usage: ModelUsageSummary,
    pub context_usage: Option<ModelContextUsage>,
    /// Derived from committed loop decisions, so resuming cannot reset the continuation limit.
    pub nonterminal_continuations: u32,
    /// First successfully committed Persistent result. Rebuilt from history on replay.
    pub(crate) ready_result: Option<ash_protocol::SessionReadyResult>,
    pub(crate) execution_restart_required: bool,
}

impl TurnSnapshot {
    pub(crate) fn validate_steering(&self) -> Result<(), String> {
        if !matches!(self.kind, TurnKind::Coding | TurnKind::Review) {
            return Err("independent actions cannot accept model steering".into());
        }
        if !matches!(
            self.status,
            TurnStatus::Running | TurnStatus::WaitingForApproval | TurnStatus::WaitingForUserInput
        ) {
            return Err(format!("cannot steer a {:?} Turn", self.status));
        }
        Ok(())
    }

    /// Created and cancelling Turns still occupy the Thread until a terminal event.
    pub(crate) fn is_active(&self) -> bool {
        match self.status {
            TurnStatus::Created
            | TurnStatus::Running
            | TurnStatus::WaitingForApproval
            | TurnStatus::WaitingForUserInput
            | TurnStatus::WaitingForCapability
            | TurnStatus::Cancelling => true,
            TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted => false,
        }
    }

    pub fn execution_approach(&self) -> ash_protocol::TaskExecution {
        if self.kind == TurnKind::Review {
            // Review may inspect Git through a shell only inside the read-only analysis sandbox.
            return ash_protocol::TaskExecution::Ask;
        }
        self.instructions
            .as_ref()
            .and_then(ash_protocol::TurnInstructions::task_command)
            .unwrap_or_default()
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolExecutionStartSnapshot {
    pub action_digest: String,
    pub policy_revision: String,
    pub authority: ash_protocol::ToolExecutionAuthority,
}

/// Durable parent-side projection for one child Agent delegation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DelegationSnapshot {
    pub seed: AgentContextSeed,
    pub child_thread_id: Option<ThreadId>,
    pub cancellation_requested: bool,
}

/// A durable interaction response retained for exact continuation after a process restart.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResolvedTurnInteraction {
    pub turn_id: TurnId,
    pub interaction: TurnInteraction,
    pub response: AgentResponse,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadCommandSnapshot {
    pub receipt: ThreadCommandReceipt,
    pub result: ThreadCommandResult,
    pub response_sequence: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ThreadCommandResult {
    Renamed,
    HistoryMoved,
    SessionMoved,
    DirectoryChanged,
    AdvisorConfigured,
    TurnAccepted {
        turn_id: TurnId,
    },
    TurnSteered {
        turn_id: TurnId,
    },
    TurnInterrupted {
        turn_id: TurnId,
    },
    InteractionResolved {
        turn_id: TurnId,
        request_id: RequestId,
    },
}

/// Applies one durable event to a Thread projection without performing I/O.
///
/// Callers use the returned projection only after the corresponding event append succeeds.
/// Recovery code uses the same reducer, ensuring live writes and rollout replay share transition
/// validation and sequence rules.
pub fn reduce_thread_event(
    snapshot: Option<ThreadSnapshot>,
    envelope: &StoredEvent,
) -> Result<ThreadSnapshot, CoreError> {
    reduce_thread_event_with_prefix(snapshot, envelope, None)
}

pub(crate) fn reduce_thread_event_with_prefix(
    snapshot: Option<ThreadSnapshot>,
    envelope: &StoredEvent,
    prefix_source: Option<&ThreadSnapshot>,
) -> Result<ThreadSnapshot, CoreError> {
    if !supports_stored_event_schema_version(envelope.schema_version) {
        return Err(CoreError::Journal(format!(
            "unsupported Thread event schema version {}",
            envelope.schema_version
        )));
    }
    if let Some(time) = &envelope.time_context {
        if envelope.schema_version < 18
            || !matches!(
                &envelope.event,
                ThreadEvent::ItemCompleted {
                    item: ThreadItem::UserMessage { .. },
                    ..
                }
            )
        {
            return Err(CoreError::Journal(
                "input time context must belong to a current-schema user message".into(),
            ));
        }
        ash_agent_environment::TimeSnapshot::new(time.clone())
            .map_err(|error| CoreError::Journal(error.to_string()))?;
    }

    let Some(mut snapshot) = snapshot else {
        if envelope.sequence != 1 {
            return Err(CoreError::Journal(
                "first Thread event must have sequence 1".into(),
            ));
        }
        return match &envelope.event {
            ThreadEvent::ThreadCreated {
                origin,
                agent,
                access,
                session_id,
                title,
                execution_target,
                thread_id,
                ..
            } => {
                if let Some(agent) = agent {
                    agent
                        .validate()
                        .map_err(|error| CoreError::Journal(error.into()))?;
                }
                let created_at_unix_ms = u64::try_from(envelope.recorded_at.0).map_err(|_| {
                    CoreError::Journal("Thread creation timestamp exceeds u64".into())
                })?;
                let mut event_digests = BTreeMap::new();
                event_digests.insert(envelope.sequence, event_digest(envelope)?);
                Ok(ThreadSnapshot {
                    recorded_at_floor: envelope.recorded_at,
                    voice_transcripts: Vec::new(),
                    user_time_contexts: Default::default(),
                    message_times: BTreeMap::new(),
                    history_sources: BTreeMap::new(),
                    reference_history: Arc::default(),
                    message_checkpoints: BTreeMap::new(),
                    agent_id: ash_history::created_thread_agent_id(envelope)
                        .map_err(CoreError::Journal)?,
                    origin: origin.clone(),
                    access: *access,
                    session_id: session_id.clone(),
                    thread_id: thread_id.clone(),
                    created_at_unix_ms,
                    parent_thread_id: None,
                    forked_from_id: None,
                    title: title.clone(),
                    creation_title: title.clone(),
                    execution_target: execution_target.clone(),
                    directory_configured: false,
                    catalog_hidden: false,
                    status: ThreadStatus::Active,
                    archived_at_unix_ms: None,
                    archive_reason: None,
                    turn_execution_binding: None,
                    sequence: envelope.sequence,
                    usage: ModelUsageSummary::default(),
                    reference_cost: ModelReferenceCostSummary::default(),
                    goal: None,
                    user_goal_changes: Vec::new(),
                    advisor: ash_protocol::AdvisorSelection::Default,
                    goal_budget_limited_turn_id: None,
                    usage_baseline: None,
                    context_calibrations: Vec::new(),
                    turns: Vec::new(),
                    history_redo: Vec::new(),
                    history_workspace: None,
                    hook_runs: Vec::new(),
                    items: Vec::new(),
                    context_checkpoints: Vec::new(),
                    context_overflow_recoveries: BTreeMap::new(),
                    item_sequences: BTreeMap::new(),
                    event_digests,
                    seen_interaction_ids: BTreeSet::new(),
                    resolved_interactions: Vec::new(),
                    started_tool_calls: BTreeSet::new(),
                    tool_execution_starts: BTreeMap::new(),
                    escalated_tool_calls: BTreeSet::new(),
                    agent: agent.clone(),
                    agent_context_seed: None,
                    delegations: BTreeMap::new(),
                    agent_cancellations_received: BTreeSet::new(),
                    agent_joins: BTreeMap::new(),
                    produced_delegation_results: BTreeMap::new(),
                    received_delegation_results: BTreeMap::new(),
                    sent_agent_messages: BTreeMap::new(),
                    received_agent_messages: BTreeMap::new(),
                    fork_import: None,
                    recap: None,
                    commands: {
                        require_no_command(envelope)?;
                        Vec::new()
                    },
                    steer_deliveries: BTreeMap::new(),
                })
            }
            _ => Err(CoreError::Journal(
                "first Thread event must create the Thread".into(),
            )),
        };
    };

    if envelope.thread_id() != &snapshot.thread_id
        || envelope.sequence != snapshot.sequence.saturating_add(1)
    {
        return Err(CoreError::Journal(
            "invalid Thread rollout identity or sequence".into(),
        ));
    }
    if snapshot.fork_import.is_some()
        && !matches!(
            envelope.event,
            ThreadEvent::ForkTurnImported { .. } | ThreadEvent::ForkHistoryImportCompleted { .. }
        )
    {
        return Err(CoreError::Journal(
            "fork history import must complete before other Thread facts".into(),
        ));
    }

    if envelope.schema_version < 16 {
        if let Some(origin) = ash_history::inherited_thread_origin(&envelope.event) {
            snapshot.origin = origin;
        }
    }
    match &envelope.event {
        ThreadEvent::ThreadHistoryMoved {
            direction,
            target,
            previous,
            ..
        } => {
            let source = prefix_source
                .ok_or_else(|| CoreError::Journal("history cursor target is missing".into()))?;
            let receipt = envelope.command.clone().ok_or_else(|| {
                CoreError::Journal("history movement requires a command receipt".into())
            })?;
            if envelope.schema_version < 26
                || (source.session_id != snapshot.session_id
                    && source.thread_id != snapshot.thread_id)
                || source.thread_id != target.prefix.source_thread_id
                || source.sequence != target.prefix.source_sequence
                || previous.prefix.source_thread_id != snapshot.thread_id
                || previous.prefix.source_sequence != snapshot.sequence
                || receipt.command
                    != (ThreadCommand::MoveHistory {
                        direction: *direction,
                        expected_sequence: snapshot.sequence,
                    })
                || snapshot
                    .commands
                    .iter()
                    .any(|command| command.receipt.command_id == receipt.command_id)
            {
                return Err(CoreError::Journal("invalid history cursor movement".into()));
            }
            match direction {
                ash_protocol::HistoryDirection::Undo => {
                    snapshot.history_redo.push(previous.clone())
                }
                ash_protocol::HistoryDirection::Redo => {
                    if snapshot.history_redo.pop().as_ref() != Some(target) {
                        return Err(CoreError::Journal(
                            "redo target does not match the retained history".into(),
                        ));
                    }
                }
            }
            // Billing, Goal budgets, command receipts and execution authority never rewind.
            // Only the conversation used by the next request follows the history cursor.
            snapshot.turns = source.turns.clone();
            snapshot.items = source.items.clone();
            snapshot.recap = source
                .recap
                .clone()
                .filter(|_| source.thread_id == snapshot.thread_id);
            snapshot.voice_transcripts = source.voice_transcripts.clone();
            snapshot.hook_runs = source.hook_runs.clone();
            snapshot.user_time_contexts = source.user_time_contexts.clone();
            snapshot.message_times = source.message_times.clone();
            snapshot.message_checkpoints = source.message_checkpoints.clone();
            snapshot.history_sources = source.history_sources.clone();
            snapshot
                .history_sources
                .insert(source.thread_id.clone(), target.prefix.clone());
            snapshot.context_checkpoints = source.context_checkpoints.clone();
            snapshot.context_overflow_recoveries = source.context_overflow_recoveries.clone();
            snapshot.context_calibrations = source.context_calibrations.clone();
            snapshot.item_sequences = snapshot
                .items
                .iter()
                .map(|item| (item.item_id().clone(), envelope.sequence))
                .collect();
            snapshot.history_workspace = Some(target.workspace.clone());
            snapshot.commands.push(ThreadCommandSnapshot {
                receipt,
                result: ThreadCommandResult::HistoryMoved,
                response_sequence: envelope.sequence,
            });
        }
        ThreadEvent::HistoryPrefixBound { prefix, .. } => {
            require_no_command(envelope)?;
            let source = prefix_source.ok_or_else(|| {
                CoreError::Journal("history prefix must be resolved before replay".into())
            })?;
            if source.thread_id != prefix.source_thread_id
                || source.sequence != prefix.source_sequence
                || (source.session_id != snapshot.session_id
                    && !(snapshot.thread_id.as_str() == snapshot.session_id.as_str()
                        && matches!(&snapshot.origin, ash_protocol::ThreadOrigin::Fork {
                            parent_thread_id, parent_sequence
                        } | ash_protocol::ThreadOrigin::Comparison {
                            parent_thread_id, parent_sequence
                        } if parent_thread_id == &source.thread_id && *parent_sequence == source.sequence)
                        || matches!(&snapshot.origin, ash_protocol::ThreadOrigin::SideChat {
                            context_thread_id, context_sequence, ..
                        } if context_thread_id == &source.thread_id && *context_sequence == source.sequence)))
            {
                return Err(CoreError::Journal(
                    "resolved history prefix has an invalid source".into(),
                ));
            }
            let turns = branch_history_turns(source)?;
            import_history(
                &mut snapshot,
                &source.thread_id,
                HistoryImportBoundary::Fork {
                    source_sequence: source.sequence,
                },
                &turns,
            )?;
            for item in &snapshot.items {
                snapshot
                    .item_sequences
                    .insert(item.item_id().clone(), envelope.sequence);
            }
            snapshot.advisor = source.advisor.clone();
            snapshot.voice_transcripts = source.voice_transcripts.clone();
            snapshot.message_times = source.message_times.clone();
            snapshot.context_checkpoints = source.context_checkpoints.clone();
            snapshot.user_time_contexts = source
                .user_time_contexts
                .iter()
                .filter(|(id, _)| snapshot.items.iter().any(|item| item.item_id() == *id))
                .map(|(id, time)| (id.clone(), time.clone()))
                .collect();
            snapshot.message_checkpoints = source.message_checkpoints.clone();
            for point in snapshot
                .message_checkpoints
                .values_mut()
                .filter(|point| point.source_thread_id == source.thread_id)
            {
                point.after_sequence = point.after_sequence.min(source.sequence);
            }
            snapshot.history_sources = source.history_sources.clone();
            snapshot
                .history_sources
                .insert(source.thread_id.clone(), prefix.clone());
            snapshot.reference_history =
                if matches!(snapshot.origin, ash_protocol::ThreadOrigin::SideChat { .. }) {
                    Arc::new(ReferenceHistory {
                        threads: snapshot.history_sources.keys().cloned().collect(),
                        turns: snapshot
                            .turns
                            .iter()
                            .map(|turn| turn.turn_id.clone())
                            .collect(),
                    })
                } else {
                    source.reference_history.clone()
                };
        }
        ThreadEvent::HookRunUpdated { run, .. } => {
            if run.run_id.is_empty() || run.hook_id.is_empty() {
                return Err(CoreError::Journal("Hook identity must not be empty".into()));
            }
            if let Some(turn_id) = &run.turn_id {
                find_turn_mut(&mut snapshot, turn_id)?;
            }
            if let Some(previous) = snapshot
                .hook_runs
                .iter_mut()
                .find(|previous| previous.run_id == run.run_id)
            {
                if previous.hook_id != run.hook_id
                    || previous.event != run.event
                    || previous.turn_id != run.turn_id
                    || previous.tool_call_id != run.tool_call_id
                    || previous.tool_name != run.tool_name
                    || previous.started_at_unix_ms != run.started_at_unix_ms
                    || previous.status != ash_protocol::HookRunStatus::Running
                    || run.status == ash_protocol::HookRunStatus::Running
                {
                    return Err(CoreError::Journal(
                        "Hook completion must match one running invocation".into(),
                    ));
                }
                *previous = run.clone();
            } else {
                if run.status != ash_protocol::HookRunStatus::Running {
                    return Err(CoreError::Journal(
                        "Hook completion requires a recorded start".into(),
                    ));
                }
                snapshot.hook_runs.push(run.clone());
            }
        }
        ThreadEvent::ThreadCreated { .. } => {
            return Err(CoreError::Journal(
                "Thread cannot be created more than once".into(),
            ));
        }
        ThreadEvent::SessionCatalogVisibilityChanged { listed, .. } => {
            if envelope.schema_version < 41
                || snapshot.thread_id.as_str() != snapshot.session_id.as_str()
                || if *listed {
                    !snapshot.catalog_hidden
                } else {
                    snapshot.sequence != 1
                }
            {
                return Err(CoreError::Journal(
                    "Invalid Session catalog transition".into(),
                ));
            }
            snapshot.catalog_hidden = !listed;
        }
        ThreadEvent::ThreadDirectoryChanged { root, .. } => {
            let receipt = envelope.command.clone().ok_or_else(|| {
                CoreError::Journal("directory change requires a command receipt".into())
            })?;
            if envelope.schema_version < 30
                || (root.is_none() && envelope.schema_version < 32)
                || (envelope.schema_version < 40
                    && snapshot.thread_id.as_str() != snapshot.session_id.as_str())
                || (snapshot.thread_id.as_str() == snapshot.session_id.as_str()
                    && !snapshot.origin.is_root())
                || snapshot.status != ThreadStatus::Active
                || root.as_ref().is_some_and(|root| !root.is_absolute())
                || matches!(
                    snapshot.execution_target,
                    Some(
                        ash_protocol::SessionExecutionTarget::Ssh { .. }
                            | ash_protocol::SessionExecutionTarget::Provider { .. }
                    )
                )
                || receipt.command != (ThreadCommand::ChangeDirectory { root: root.clone() })
                || snapshot
                    .commands
                    .iter()
                    .any(|entry| entry.receipt.command_id == receipt.command_id)
                || snapshot.has_active_turn()
            {
                return Err(CoreError::Journal(
                    "Thread cannot change directories".into(),
                ));
            }
            snapshot.execution_target = root
                .as_ref()
                .map(|root| ash_protocol::SessionExecutionTarget::Local { root: root.clone() });
            snapshot.directory_configured = envelope.schema_version >= 32;
            snapshot.history_workspace = None;
            snapshot.commands.push(ThreadCommandSnapshot {
                receipt,
                result: ThreadCommandResult::DirectoryChanged,
                response_sequence: envelope.sequence,
            });
        }
        ThreadEvent::ThreadMovedToSession {
            source_session_id,
            destination_session_id,
            ..
        } => {
            let receipt = envelope.command.clone().ok_or_else(|| {
                CoreError::Journal("Thread move requires a command receipt".into())
            })?;
            if envelope.schema_version < 29
                || &snapshot.session_id != source_session_id
                || source_session_id == destination_session_id
                || snapshot.thread_id.as_str() == source_session_id.as_str()
                || snapshot.status != ThreadStatus::Active
                || !snapshot.origin.is_root()
                || receipt.command
                    != (ThreadCommand::MoveToSession {
                        source_session_id: source_session_id.clone(),
                        destination_session_id: destination_session_id.clone(),
                    })
                || snapshot
                    .commands
                    .iter()
                    .any(|entry| entry.receipt.command_id == receipt.command_id)
                || snapshot.has_active_turn()
            {
                return Err(CoreError::Journal("Thread cannot change Sessions".into()));
            }
            snapshot.session_id = destination_session_id.clone();
            snapshot.commands.push(ThreadCommandSnapshot {
                receipt,
                result: ThreadCommandResult::SessionMoved,
                response_sequence: envelope.sequence,
            });
        }
        ThreadEvent::ThreadArchived { thread_id, reason } => {
            require_no_command(envelope)?;
            if thread_id != &snapshot.thread_id {
                return Err(CoreError::Journal(
                    "archive event Thread identity does not match the rollout".into(),
                ));
            }
            if snapshot.has_active_turn() {
                return Err(CoreError::Journal(
                    "cannot archive a Thread with an active Turn".into(),
                ));
            }
            snapshot.status = ThreadStatus::Archived;
            snapshot.archived_at_unix_ms = Some(recorded_at_unix_ms(envelope)?);
            snapshot.archive_reason = Some(*reason);
        }
        ThreadEvent::ThreadRestored { thread_id } => {
            require_no_command(envelope)?;
            if thread_id != &snapshot.thread_id || snapshot.status != ThreadStatus::Archived {
                return Err(CoreError::Journal(
                    "restore requires the archived Thread identity".into(),
                ));
            }
            snapshot.status = ThreadStatus::Active;
            snapshot.archived_at_unix_ms = None;
            snapshot.archive_reason = None;
        }
        ThreadEvent::ModelProvidersMigrated { providers, .. } => {
            require_no_command(envelope)?;
            if envelope.schema_version < 20
                || providers.is_empty()
                || providers
                    .iter()
                    .any(|(from, to)| from == to || providers.contains_key(to))
            {
                return Err(CoreError::Journal(
                    "invalid model provider migration".into(),
                ));
            }
            migrate_model_providers(&mut snapshot, providers);
        }
        ThreadEvent::ThreadRecapUpdated { turn_id, text, .. } => {
            require_no_command(envelope)?;
            if envelope.schema_version < 31
                || !crate::thread_recap::can_recap(&snapshot, turn_id)
                || !crate::thread_recap::valid_recap(text)
            {
                return Err(CoreError::Journal("invalid Thread recap".into()));
            }
            snapshot.recap = Some(crate::thread_recap::SavedThreadRecap {
                turn_id: turn_id.clone(),
                sequence: envelope.sequence,
                text: text.clone(),
            });
        }
        ThreadEvent::ThreadTitleChanged { title, source, .. } => {
            let receipt = envelope.command.clone().ok_or_else(|| {
                CoreError::Journal("Thread naming requires a command receipt".into())
            })?;
            if envelope.schema_version < 27
                || title.trim().is_empty()
                || title.chars().count() > 256
                || receipt.command
                    != (ThreadCommand::Rename {
                        title: title.clone(),
                        source: *source,
                    })
                || snapshot
                    .commands
                    .iter()
                    .any(|entry| entry.receipt.command_id == receipt.command_id)
                || *source == ash_protocol::ThreadTitleSource::Automatic
                    && snapshot.commands.iter().any(|entry| {
                        matches!(
                            entry.receipt.command,
                            ThreadCommand::Rename {
                                source: ash_protocol::ThreadTitleSource::Manual,
                                ..
                            }
                        )
                    })
            {
                return Err(CoreError::Journal("invalid Thread title change".into()));
            }
            snapshot.title = title.clone();
            snapshot.commands.push(ThreadCommandSnapshot {
                receipt,
                result: ThreadCommandResult::Renamed,
                response_sequence: envelope.sequence,
            });
        }
        ThreadEvent::AdvisorConfigured { selection, .. } => {
            if let ash_protocol::AdvisorSelection::Model { config } = selection {
                config
                    .validate()
                    .map_err(|message| CoreError::Journal(message.into()))?;
            }
            let receipt = envelope.command.clone().ok_or_else(|| {
                CoreError::Journal("advisor configuration requires a command receipt".into())
            })?;
            if receipt.command
                != (ThreadCommand::ConfigureAdvisor {
                    selection: selection.clone(),
                })
                || snapshot
                    .commands
                    .iter()
                    .any(|command| command.receipt.command_id == receipt.command_id)
            {
                return Err(CoreError::Journal(
                    "advisor configuration command does not match".into(),
                ));
            }
            snapshot.advisor = selection.clone();
            snapshot.commands.push(ThreadCommandSnapshot {
                receipt,
                result: ThreadCommandResult::AdvisorConfigured,
                response_sequence: envelope.sequence,
            });
        }
        ThreadEvent::GoalCreated { thread_id, goal } => {
            require_no_command(envelope)?;
            validate_goal_identity(&snapshot, thread_id, goal)?;
            if snapshot.goal.is_some() {
                return Err(CoreError::Journal(
                    "Thread can own only one Goal at a time".into(),
                ));
            }
            if goal.tokens_used != 0 {
                return Err(CoreError::Journal(
                    "a newly created Goal must have zero tokens used".into(),
                ));
            }
            snapshot.goal = Some(goal.clone());
            snapshot.goal_budget_limited_turn_id = None;
        }
        ThreadEvent::GoalUpdated { thread_id, goal } => {
            require_no_command(envelope)?;
            validate_goal_identity(&snapshot, thread_id, goal)?;
            let current = snapshot.goal.as_ref().ok_or_else(|| {
                CoreError::Journal("cannot update a Thread without a Goal".into())
            })?;
            if current.goal_id != goal.goal_id {
                return Err(CoreError::Journal(
                    "Goal update ID does not match the current Thread Goal".into(),
                ));
            }
            if current.tokens_used != goal.tokens_used {
                return Err(CoreError::Journal(
                    "Goal updates cannot change the durable token counter".into(),
                ));
            }
            snapshot.goal = Some(goal.clone());
            snapshot.goal_budget_limited_turn_id = None;
        }
        ThreadEvent::GoalCleared { thread_id, goal_id } => {
            require_no_command(envelope)?;
            if thread_id != &snapshot.thread_id {
                return Err(CoreError::Journal(
                    "Goal event Thread identity does not match the rollout".into(),
                ));
            }
            let current = snapshot
                .goal
                .as_ref()
                .ok_or_else(|| CoreError::Journal("cannot clear a missing Thread Goal".into()))?;
            if current.goal_id != *goal_id {
                return Err(CoreError::Journal(
                    "Goal clear ID does not match the current Thread Goal".into(),
                ));
            }
            snapshot.goal = None;
            snapshot.goal_budget_limited_turn_id = None;
        }
        ThreadEvent::UserGoalChanged { thread_id, change } => {
            require_no_command(envelope)?;
            if thread_id != &snapshot.thread_id {
                return Err(CoreError::Journal(
                    "user Goal event Thread identity does not match the rollout".into(),
                ));
            }
            match change {
                ash_protocol::UserGoalChange::Set {
                    goal_id,
                    objective,
                    status,
                } => {
                    if objective.is_none() && status.is_none() {
                        return Err(CoreError::Journal(
                            "user Goal event must include an objective or status".into(),
                        ));
                    }
                    let goal = snapshot.goal.as_ref().ok_or_else(|| {
                        CoreError::Journal("user Goal update requires an active Goal".into())
                    })?;
                    if goal_id != &goal.goal_id
                        || objective
                            .as_ref()
                            .is_some_and(|value| value != &goal.objective)
                        || status.is_some_and(|value| value != goal.status)
                    {
                        return Err(CoreError::Journal(
                            "user Goal update does not match the current Goal".into(),
                        ));
                    }
                }
                ash_protocol::UserGoalChange::Clear { goal_id } => {
                    if goal_id.trim().is_empty() || snapshot.goal.is_some() {
                        return Err(CoreError::Journal(
                            "user Goal clear must follow a Goal clear".into(),
                        ));
                    }
                }
            }
            snapshot
                .user_goal_changes
                .push((envelope.sequence, change.clone()));
        }
        ThreadEvent::TurnExecutionBound { binding, .. } => {
            require_no_command(envelope)?;
            if binding.backend.trim().is_empty()
                || binding.remote_thread_id.trim().is_empty()
                || binding.execution_scope.trim().is_empty()
            {
                return Err(CoreError::Journal(
                    "Turn execution binding identities and scope must not be empty".into(),
                ));
            }
            if !snapshot
                .turns
                .iter()
                .any(|turn| turn.status == TurnStatus::Completed)
            {
                return Err(CoreError::Journal(
                    "Turn execution binding requires a completed Turn".into(),
                ));
            }
            if snapshot.turn_execution_binding.is_some() {
                return Err(CoreError::Journal(
                    "Thread Turn execution binding is immutable".into(),
                ));
            }
            snapshot.turn_execution_binding = Some(binding.clone());
        }
        ThreadEvent::TurnExecutionAttempted {
            turn_id, backend, ..
        } => {
            require_no_command(envelope)?;
            if backend.trim().is_empty() {
                return Err(CoreError::Journal(
                    "Turn execution backend identity must not be empty".into(),
                ));
            }
            let turn = snapshot
                .turns
                .iter_mut()
                .find(|turn| &turn.turn_id == turn_id)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            if turn.status != TurnStatus::Running || turn.execution_backend_attempt.is_some() {
                return Err(CoreError::Journal(
                    "Turn execution can be attempted once while running".into(),
                ));
            }
            turn.execution_backend_attempt = Some(backend.clone());
        }
        ThreadEvent::ModelUsageRecorded {
            turn_id,
            usage,
            input_estimate,
            ..
        } => {
            require_no_command(envelope)?;
            apply_model_usage(
                &mut snapshot,
                turn_id,
                usage.as_ref(),
                input_estimate.as_ref(),
                ModelUsageSource::Turn,
            )?;
            snapshot.reference_cost.complete = false;
        }
        ThreadEvent::ModelResponseEvaluated {
            turn_id,
            source_thread_sequence,
            decision,
            baseline,
            ..
        } => {
            require_no_command(envelope)?;
            if *source_thread_sequence > snapshot.sequence {
                return Err(CoreError::Journal(
                    "model decision references a future Thread sequence".into(),
                ));
            }
            let turn = snapshot
                .turns
                .iter_mut()
                .find(|turn| &turn.turn_id == turn_id)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            if turn.status != TurnStatus::Running {
                return Err(CoreError::Journal(
                    "model decision requires a running Turn".into(),
                ));
            }
            if let Some(saved) = baseline
                && !matches!(
                    decision.action,
                    ash_protocol::TurnLoopAction::Fail | ash_protocol::TurnLoopAction::Superseded
                )
            {
                snapshot.usage_baseline = Some(crate::context::UsageBaseline(saved.clone()));
            }
            if decision.action == ash_protocol::TurnLoopAction::Continue {
                turn.nonterminal_continuations = turn
                    .nonterminal_continuations
                    .checked_add(1)
                    .ok_or_else(|| {
                        CoreError::Journal("Turn continuation counter overflow".into())
                    })?;
            }
        }
        ThreadEvent::ModelInvocationRecorded {
            thread_id,
            turn_id,
            record,
        } => {
            require_no_command(envelope)?;
            if let Some(time) = &record.time_context {
                ash_agent_environment::TimeSnapshot::new(time.clone())
                    .map_err(|error| CoreError::Journal(error.to_string()))?;
            }
            if &record.thread_id != thread_id || &record.turn_id != turn_id {
                return Err(CoreError::Journal(
                    "model invocation identity does not match its Thread event".into(),
                ));
            }
            if let Some(call_id) = &record.tool_call_id {
                if !snapshot.started_tool_calls.contains(call_id)
                    || !snapshot.items.iter().any(|item| matches!(item, ThreadItem::ToolCall { turn_id: owner, tool_call_id, .. } if owner == turn_id && tool_call_id == call_id))
                {
                    return Err(CoreError::Journal("model invocation must belong to a running Tool Call in its Turn".into()));
                }
            }
            apply_model_usage(
                &mut snapshot,
                turn_id,
                record.usage.as_ref(),
                record.input_estimate.as_ref(),
                if record.tool_call_id.is_some() {
                    ModelUsageSource::Tool
                } else {
                    ModelUsageSource::Turn
                },
            )?;
            snapshot.reference_cost = ash_model_accounting::checked_record_reference_cost(
                &snapshot.reference_cost,
                &record.reference_cost,
            )
            .ok_or_else(|| {
                CoreError::Journal("Thread reference cost aggregate is invalid".into())
            })?;
        }
        ThreadEvent::VoiceTranscriptRecorded { transcript, .. } => {
            require_no_command(envelope)?;
            if transcript.voice_session_id.is_empty()
                || transcript.voice_session_id.len() > 128
                || transcript.voice_session_id.chars().any(char::is_control)
                || transcript.media_epoch == 0
                || transcript.text.is_empty()
                || transcript.text.len() > 64 * 1024
                || transcript.end_ms < transcript.start_ms
            {
                return Err(CoreError::Journal("Invalid persisted voice span".into()));
            }
            if let Some(existing) = snapshot
                .voice_transcripts
                .iter_mut()
                .find(|entry| entry.item_id == transcript.item_id)
            {
                if existing.voice_session_id != transcript.voice_session_id
                    || existing.media_epoch != transcript.media_epoch
                    || existing.speaker != transcript.speaker
                    || existing.after_item_id != transcript.after_item_id
                    || !transcript.text.starts_with(&existing.text)
                    || transcript.start_ms != existing.start_ms
                    || transcript.end_ms < existing.end_ms
                {
                    return Err(CoreError::Journal(
                        "Voice span identity or committed prefix changed".into(),
                    ));
                }
                *existing = transcript.clone();
            } else {
                if snapshot
                    .items
                    .iter()
                    .any(|item| item.item_id() == &transcript.item_id)
                {
                    return Err(CoreError::Journal(
                        "Voice span reuses an execution Item identity".into(),
                    ));
                }
                snapshot.voice_transcripts.push(transcript.clone());
            }
        }
        ThreadEvent::AgentContextSeedCommitted { seed, .. } => {
            require_no_command(envelope)?;
            if snapshot.sequence != 1
                || snapshot.agent_context_seed.is_some()
                || snapshot.agent.is_some()
                || seed.parent_thread_id == snapshot.thread_id
                || seed.parent_sequence == 0
            {
                return Err(CoreError::Journal(
                    "Agent context seed must be committed once immediately after child creation"
                        .into(),
                ));
            }
            validate_agent_context_seed(seed)?;
            snapshot.parent_thread_id = Some(seed.parent_thread_id.clone());
            snapshot.agent_context_seed = Some(seed.as_ref().clone());
        }
        ThreadEvent::HistoryImported {
            source_thread_id,
            before_turn_id,
            turns,
            ..
        } => {
            require_no_command(envelope)?;
            import_history(
                &mut snapshot,
                source_thread_id,
                HistoryImportBoundary::Rewind { before_turn_id },
                turns,
            )?;
            for item in &snapshot.items {
                snapshot
                    .item_sequences
                    .insert(item.item_id().clone(), envelope.sequence);
            }
        }
        ThreadEvent::ForkHistoryImported {
            source_thread_id,
            source_sequence,
            turns,
            ..
        } => {
            require_no_command(envelope)?;
            import_history(
                &mut snapshot,
                source_thread_id,
                HistoryImportBoundary::Fork {
                    source_sequence: *source_sequence,
                },
                turns,
            )?;
            for item in &snapshot.items {
                snapshot
                    .item_sequences
                    .insert(item.item_id().clone(), envelope.sequence);
            }
        }
        ThreadEvent::ForkTurnImported {
            source_thread_id,
            source_sequence,
            turn_index,
            turn,
            ..
        } => {
            require_no_command(envelope)?;
            if snapshot.fork_import.is_none() {
                if snapshot.sequence != 1
                    || !snapshot.turns.is_empty()
                    || !snapshot.items.is_empty()
                    || *turn_index != 0
                    || *source_sequence == 0
                    || source_thread_id == &snapshot.thread_id
                {
                    return Err(CoreError::Journal(
                        "fork Turn import must start immediately after child creation".into(),
                    ));
                }
                snapshot.fork_import = Some(ForkImportSnapshot {
                    source_thread_id: source_thread_id.clone(),
                    source_sequence: *source_sequence,
                    next_turn_index: 0,
                    turn_ids: BTreeSet::new(),
                    item_ids: BTreeSet::new(),
                    tool_calls: BTreeSet::new(),
                    tool_results: BTreeSet::new(),
                });
                snapshot.forked_from_id = Some(source_thread_id.clone());
            }
            let import = snapshot
                .fork_import
                .as_mut()
                .expect("fork import was initialized above");
            if import.source_thread_id != *source_thread_id
                || import.source_sequence != *source_sequence
                || import.next_turn_index != *turn_index
            {
                return Err(CoreError::Journal(
                    "fork Turn import identity or ordering changed within one history".into(),
                ));
            }
            append_imported_turn(&mut snapshot.turns, &mut snapshot.items, import, turn)?;
            for item in &turn.items {
                snapshot
                    .item_sequences
                    .insert(item.item_id().clone(), envelope.sequence);
            }
            import.next_turn_index = import.next_turn_index.saturating_add(1);
        }
        ThreadEvent::ForkHistoryImportCompleted {
            source_thread_id,
            source_sequence,
            imported_turn_count,
            context_checkpoint,
            ..
        } => {
            require_no_command(envelope)?;
            if snapshot
                .fork_import
                .as_ref()
                .is_some_and(|import| import.tool_calls != import.tool_results)
            {
                return Err(CoreError::Journal(
                    "fork history contains an incomplete Tool Call/Result exchange".into(),
                ));
            }
            match snapshot.fork_import.as_ref() {
                Some(import)
                    if import.source_thread_id == *source_thread_id
                        && import.source_sequence == *source_sequence
                        && import.next_turn_index == *imported_turn_count => {}
                None if snapshot.sequence == 1
                    && snapshot.turns.is_empty()
                    && snapshot.items.is_empty()
                    && *source_sequence > 0
                    && *imported_turn_count == 0
                    && source_thread_id != &snapshot.thread_id => {}
                _ => {
                    return Err(CoreError::Journal(
                        "fork history completion does not match its imported Turns".into(),
                    ));
                }
            }
            if let Some(checkpoint) = context_checkpoint {
                validate_inherited_context_checkpoint(
                    source_thread_id,
                    *source_sequence,
                    &snapshot.items,
                    checkpoint,
                )?;
                snapshot.context_checkpoints.push(checkpoint.clone());
            }
            snapshot.forked_from_id = Some(source_thread_id.clone());
            snapshot.fork_import = None;
        }
        ThreadEvent::ContextCheckpointCommitted { checkpoint, .. } => {
            require_no_command(envelope)?;
            validate_context_checkpoint(&snapshot, checkpoint, envelope.schema_version)?;
            snapshot.context_checkpoints.push(checkpoint.clone());
        }
        ThreadEvent::ContextOverflowRecoveryCommitted {
            turn_id,
            checkpoint,
            ..
        } => {
            require_no_command(envelope)?;
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| &turn.turn_id == turn_id)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            if turn.status != TurnStatus::Running
                || snapshot.context_overflow_recoveries.contains_key(turn_id)
            {
                return Err(CoreError::Journal(
                    "context overflow recovery can be committed once for a running Turn".into(),
                ));
            }
            let current_turn_start = snapshot
                .items
                .iter()
                .filter(|item| item.turn_id() == turn_id)
                .filter_map(|item| snapshot.item_sequences.get(item.item_id()))
                .copied()
                .min()
                .ok_or_else(|| {
                    CoreError::Journal(
                        "context overflow recovery requires durable current-Turn input".into(),
                    )
                })?;
            if checkpoint.covered.end_sequence >= current_turn_start {
                return Err(CoreError::Journal(
                    "context overflow recovery checkpoint cannot absorb the current Turn".into(),
                ));
            }
            validate_context_checkpoint(&snapshot, checkpoint, envelope.schema_version)?;
            snapshot
                .context_overflow_recoveries
                .insert(turn_id.clone(), checkpoint.checkpoint_id.clone());
            snapshot.context_checkpoints.push(checkpoint.clone());
        }
        ThreadEvent::TurnAccepted {
            advisor,
            turn_id,
            kind,
            instructions,
            directory,
            model,
            reasoning_effort,
            policy_revision,
            approval_mode,
            tool_mode,
            activated_skills,
            tool_profile,
            ..
        } => {
            snapshot.catalog_hidden = false;
            snapshot.history_redo.clear();
            snapshot.history_workspace = None;
            if let Some(config) = advisor {
                config
                    .validate()
                    .map_err(|error| CoreError::Journal(error.into()))?;
            }
            if *kind == TurnKind::Advisor && advisor.is_none() {
                return Err(CoreError::Journal(
                    "Advisor Turn requires a frozen model selection".into(),
                ));
            }
            if let Some(instructions) = instructions {
                instructions
                    .validate()
                    .map_err(|error| CoreError::Journal(error.to_string()))?;
            }
            if policy_revision.trim().is_empty() {
                return Err(CoreError::Journal(
                    "Turn policy revision must not be empty".into(),
                ));
            }
            if let Some(tool_profile) = tool_profile {
                crate::tool_profile::validate_tool_profile_snapshot(tool_profile)
                    .map_err(CoreError::Journal)?;
            }
            let receipt = envelope.command.clone().ok_or_else(|| {
                CoreError::Journal("Turn acceptance requires a command receipt".into())
            })?;
            let model_routing = match &receipt.command {
                ThreadCommand::StartTurn { model_routing, .. } => *model_routing,
                _ => None,
            };
            if matches!(
                model_routing,
                Some(
                    ash_protocol::TurnModelRouting::Selected
                        | ash_protocol::TurnModelRouting::Reused
                        | ash_protocol::TurnModelRouting::Upgraded
                )
            ) && model.is_none()
            {
                return Err(CoreError::Journal(
                    "automatic selection requires a frozen model".into(),
                ));
            }
            create_turn(
                &mut snapshot,
                TurnSnapshot {
                    turn_id: turn_id.clone(),
                    status: TurnStatus::Created,
                    status_changed_at_unix_ms: recorded_at_unix_ms(envelope)?,
                    started_at_unix_ms: None,
                    duration_ms: None,
                    kind: *kind,
                    instructions: instructions.clone(),
                    directory: directory.clone(),
                    model: model.clone(),
                    model_routing,
                    reasoning_effort: *reasoning_effort,
                    advisor: advisor.clone(),
                    policy_revision: policy_revision.clone(),
                    approval_mode: *approval_mode,
                    tool_mode: *tool_mode,
                    activated_skills: activated_skills.clone(),
                    skill_loads: Vec::new(),
                    failure: None,
                    pending_interaction: None,
                    execution_backend_attempt: None,
                    tool_profile: tool_profile.clone(),
                    plan: None,
                    usage: ModelUsageSummary::default(),
                    context_usage: None,
                    nonterminal_continuations: 0,
                    ready_result: None,
                    execution_restart_required: envelope.execution_restart_required(),
                },
            )?;
            let matching_start = match &receipt.command {
                ThreadCommand::StartTurn {
                    kind: command_kind,
                    instructions: command_instructions,
                    model: command_model,
                    reasoning_effort: command_reasoning_effort,
                    advisor: command_advisor,
                    activated_skills: command_skills,
                    approval_mode: command_approval_mode,
                    tool_mode: command_tool_mode,
                    tool_profile: command_tool_profile,
                    input,
                    ..
                } => {
                    matches!(
                        kind,
                        TurnKind::Coding | TurnKind::Review | TurnKind::Advisor
                    ) && command_kind == kind
                        && command_instructions == instructions
                        && command_model == model
                        && command_reasoning_effort == reasoning_effort
                        && command_advisor == advisor
                        && command_skills == activated_skills
                        && command_approval_mode == approval_mode
                        && command_tool_mode == tool_mode
                        && command_tool_profile.as_deref() == tool_profile.as_ref()
                        && turn_skill_activations_match(input, activated_skills)
                }
                ThreadCommand::StartShellTurn {
                    approval_mode: command_approval_mode,
                    ..
                }
                | ThreadCommand::StartToolTurn {
                    approval_mode: command_approval_mode,
                    ..
                } => {
                    matches!(
                        (&receipt.command, kind),
                        (ThreadCommand::StartShellTurn { .. }, TurnKind::Shell)
                            | (ThreadCommand::StartToolTurn { .. }, TurnKind::Tool)
                    ) && instructions.is_none()
                        && model.is_none()
                        && tool_profile.is_none()
                        && *tool_mode == ToolMode::Direct
                        && command_approval_mode == approval_mode
                        && activated_skills.is_empty()
                }
                ThreadCommand::CompactContext {
                    model: command_model,
                    ..
                } => {
                    *kind == TurnKind::ContextCompaction
                        && instructions.as_ref().is_none_or(|asset| {
                            model.is_some()
                                && asset.revision()
                                    == ash_protocol::ContentDigest::sha256(asset.body().as_bytes())
                                        .as_str()
                        })
                        && command_model == model
                        && tool_profile.is_none()
                        && *tool_mode == ToolMode::Direct
                        && *approval_mode == ApprovalMode::Manual
                        && activated_skills.is_empty()
                }
                _ => false,
            };
            if !matching_start {
                return Err(CoreError::Journal(
                    "Turn acceptance requires a matching start-Turn command".into(),
                ));
            }
            if snapshot
                .commands
                .iter()
                .any(|existing| existing.receipt.command_id == receipt.command_id)
            {
                return Err(CoreError::Journal(
                    "Thread command ID is already registered".into(),
                ));
            }
            snapshot.commands.push(ThreadCommandSnapshot {
                receipt,
                result: ThreadCommandResult::TurnAccepted {
                    turn_id: turn_id.clone(),
                },
                response_sequence: envelope.sequence,
            });
        }
        ThreadEvent::TurnSkillsLoaded { turn_id, loads, .. } => {
            require_no_command(envelope)?;
            let after_item_id = snapshot
                .items
                .iter()
                .rev()
                .find(|item| item.turn_id() == turn_id)
                .map(|item| item.item_id().clone());
            let turn = find_turn_mut(&mut snapshot, turn_id)?;
            if turn.status != TurnStatus::Running || loads.is_empty() {
                return Err(CoreError::Journal(
                    "Skill loads require a running Turn and at least one Skill".into(),
                ));
            }
            for load in loads {
                if load.after_item_id != after_item_id
                    || !turn.activated_skills.contains(&load.skill)
                    || turn.skill_loads.iter().any(|previous| {
                        previous.skill.id == load.skill.id
                            && previous.skill.content_digest == load.skill.content_digest
                    })
                {
                    return Err(CoreError::Journal(
                        "Skill load must match an unrecorded Turn activation and its transcript anchor".into(),
                    ));
                }
                turn.skill_loads.push(load.clone());
            }
        }
        ThreadEvent::RetiredTurnEvent { turn_id, .. } => {
            require_no_command(envelope)?;
            find_turn_mut(&mut snapshot, turn_id)?.execution_restart_required = true;
        }
        ThreadEvent::TurnStarted { turn_id, .. } => {
            require_no_command(envelope)?;
            transition_turn(
                &mut snapshot,
                turn_id,
                TurnStatus::Running,
                None,
                recorded_at_unix_ms(envelope)?,
            )?;
            find_turn_mut(&mut snapshot, turn_id)?.started_at_unix_ms =
                Some(recorded_at_unix_ms(envelope)?);
            if let Some(command) = snapshot.commands.iter_mut().find(|command| {
                matches!(
                    &command.result,
                    ThreadCommandResult::TurnAccepted {
                        turn_id: command_turn_id,
                    } if command_turn_id == turn_id
                )
            }) {
                command.response_sequence = envelope.sequence;
            }
        }
        ThreadEvent::TurnSteered {
            turn_id, item_ids, ..
        } => {
            snapshot
                .find_turn(turn_id)?
                .validate_steering()
                .map_err(CoreError::Journal)?;
            let receipt = envelope.command.clone().ok_or_else(|| {
                CoreError::Journal("Turn steering requires a command receipt".into())
            })?;
            let input = match &receipt.command {
                ThreadCommand::SteerTurn {
                    turn_id: command_turn_id,
                    input,
                } if command_turn_id == turn_id => input,
                _ => {
                    return Err(CoreError::Journal(
                        "Turn steering command does not match its event".into(),
                    ));
                }
            };
            validate_steered_items(&snapshot, turn_id, input, item_ids, envelope.sequence)?;
            if snapshot
                .commands
                .iter()
                .any(|existing| existing.receipt.command_id == receipt.command_id)
            {
                return Err(CoreError::Journal(
                    "Thread command ID is already registered".into(),
                ));
            }
            snapshot.commands.push(ThreadCommandSnapshot {
                receipt,
                result: ThreadCommandResult::TurnSteered {
                    turn_id: turn_id.clone(),
                },
                response_sequence: envelope.sequence,
            });
        }
        ThreadEvent::TurnSteerDelivered {
            turn_id,
            command_id,
            ..
        } => {
            require_no_command(envelope)?;
            if !snapshot.commands.iter().any(|command| {
                command.receipt.command_id == *command_id
                    && matches!(
                        &command.result,
                        ThreadCommandResult::TurnSteered {
                            turn_id: command_turn_id,
                        } if command_turn_id == turn_id
                    )
            }) {
                return Err(CoreError::Journal(
                    "Turn steer delivery must reference its accepted command".into(),
                ));
            }
            if snapshot
                .steer_deliveries
                .insert(command_id.clone(), envelope.sequence)
                .is_some()
            {
                return Err(CoreError::Journal(
                    "Turn steer command is already marked delivered".into(),
                ));
            }
        }
        ThreadEvent::ItemCompleted {
            turn_id,
            item,
            workspace_checkpoint,
            checkpoint_after_sequence,
            ..
        } => {
            if let Some(time) = &envelope.time_context {
                snapshot
                    .user_time_contexts
                    .insert(item.item_id().clone(), time.clone());
            }
            if let Some(workspace) = workspace_checkpoint {
                snapshot.message_checkpoints.insert(
                    item.item_id().clone(),
                    ash_protocol::MessageCheckpoint {
                        item_id: item.item_id().clone(),
                        turn_id: turn_id.clone(),
                        source_thread_id: snapshot.thread_id.clone(),
                        source_sequence: envelope.sequence,
                        workspace: workspace.clone(),
                        after_sequence: checkpoint_after_sequence.unwrap_or(envelope.sequence),
                    },
                );
            }
            require_no_command(envelope)?;
            if item.turn_id() != turn_id {
                return Err(CoreError::Journal(
                    "Item Turn identity does not match its event".into(),
                ));
            }
            let turn_status = snapshot
                .turns
                .iter()
                .find(|turn| turn.turn_id == *turn_id)
                .map(|turn| turn.status)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            if matches!(
                turn_status,
                TurnStatus::Cancelling
                    | TurnStatus::Completed
                    | TurnStatus::Failed
                    | TurnStatus::Interrupted
            ) {
                return Err(CoreError::Journal(format!(
                    "cannot append an Item to a {turn_status:?} Turn"
                )));
            }
            if snapshot
                .items
                .iter()
                .any(|existing| existing.item_id() == item.item_id())
            {
                return Err(CoreError::Journal(format!(
                    "Item already exists: {}",
                    item.item_id()
                )));
            }
            match item {
                ThreadItem::ToolCall { tool_call_id, .. } => {
                    if snapshot.items.iter().any(|existing| {
                        matches!(
                            existing,
                            ThreadItem::ToolCall {
                                tool_call_id: existing_id,
                                ..
                            } if existing_id == tool_call_id
                        )
                    }) {
                        return Err(CoreError::Journal(format!(
                            "Tool Call already exists: {tool_call_id}"
                        )));
                    }
                }
                ThreadItem::ToolResult {
                    tool_call_id,
                    is_error,
                    ..
                } => {
                    let call = snapshot.items.iter().rev().find(|existing| {
                        matches!(
                            existing,
                            ThreadItem::ToolCall {
                                turn_id: existing_turn_id,
                                tool_call_id: existing_id,
                                ..
                            } if existing_turn_id == turn_id && existing_id == tool_call_id
                        )
                    });
                    let has_result = snapshot.items.iter().any(|existing| {
                        matches!(
                            existing,
                            ThreadItem::ToolResult {
                                tool_call_id: existing_id,
                                ..
                            } if existing_id == tool_call_id
                        )
                    });
                    let Some(call) = call else {
                        return Err(CoreError::Journal(format!(
                            "Tool Result references an unknown Tool Call: {tool_call_id}"
                        )));
                    };
                    if has_result {
                        return Err(CoreError::Journal(format!(
                            "Tool Result already exists: {tool_call_id}"
                        )));
                    }
                    if !is_error
                        && turn_status == TurnStatus::Running
                        && snapshot.origin == ash_protocol::ThreadOrigin::Root
                        && let Some(summary) = ready_result_summary(call)
                    {
                        let turn = find_turn_mut(&mut snapshot, turn_id)?;
                        if turn.kind == TurnKind::Coding
                            && turn.reasoning_effort.is_none_or(|effort| {
                                effort == ash_protocol::ReasoningEffort::Persistent
                            })
                        {
                            turn.ready_result.get_or_insert_with(|| {
                                ash_protocol::SessionReadyResult {
                                    turn_id: turn_id.clone(),
                                    summary,
                                }
                            });
                        }
                    }
                }
                ThreadItem::UserMessage { .. }
                | ThreadItem::UserContext { .. }
                | ThreadItem::UserImage { .. }
                | ThreadItem::UserImageAttachment { .. }
                | ThreadItem::UserAudioAttachment { .. }
                | ThreadItem::AgentMessage { .. }
                | ThreadItem::Reasoning { .. }
                | ThreadItem::Plan { .. } => {}
            }
            if let Some(timestamp) = envelope.message_timestamp() {
                snapshot
                    .message_times
                    .insert(item.item_id().clone(), timestamp);
            }
            snapshot.items.push(item.clone());
            snapshot
                .item_sequences
                .insert(item.item_id().clone(), envelope.sequence);
        }
        ThreadEvent::TurnPermissionPolicyChanged {
            turn_id,
            request_id,
            policy_revision,
            ..
        } => {
            require_no_command(envelope)?;
            if policy_revision.is_empty() || !snapshot.resolved_interactions.iter().any(|resolved|
                &resolved.turn_id == turn_id && &resolved.interaction.request_id == request_id
                    && matches!(&resolved.response, AgentResponse::Approval { response }
                        if response.decision == ash_protocol::ActionApprovalDecision::ApproveAndSaveRule)) {
                return Err(CoreError::Journal("permission policy continuation requires an explicit saved-rule approval".into()));
            }
            let turn = find_turn_mut(&mut snapshot, turn_id)?;
            if turn.status != TurnStatus::Running {
                return Err(CoreError::Journal(
                    "permission policy cannot change outside a running Turn".into(),
                ));
            }
            turn.policy_revision = policy_revision.clone();
        }
        ThreadEvent::PlanUpdated { turn_id, plan, .. } => {
            require_no_command(envelope)?;
            crate::turn::validate_plan_update(plan).map_err(CoreError::Journal)?;
            let turn = find_turn_mut(&mut snapshot, turn_id)?;
            if turn.status != TurnStatus::Running {
                return Err(CoreError::Journal(format!(
                    "cannot update the plan for a {:?} Turn",
                    turn.status
                )));
            }
            if turn.plan.as_ref() == Some(plan) {
                return Err(CoreError::Journal(
                    "duplicate plan update must not be appended".into(),
                ));
            }
            turn.plan = Some(plan.clone());
        }
        ThreadEvent::InteractionRequested {
            turn_id,
            interaction,
            ..
        } => {
            require_no_command(envelope)?;
            validate_agent_request(&interaction.request).map_err(CoreError::Journal)?;
            if !snapshot
                .seen_interaction_ids
                .insert(interaction.request_id.clone())
            {
                return Err(CoreError::Journal(format!(
                    "interaction request ID is already registered: {}",
                    interaction.request_id
                )));
            }
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| turn.turn_id == *turn_id)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            if turn.pending_interaction.is_some() {
                return Err(CoreError::Journal(
                    "a Turn cannot wait for more than one interaction".into(),
                ));
            }
            if let AgentRequest::ToolResultReview { request } = &interaction.request {
                let matching_call = snapshot.items.iter().any(|item| matches!(item,
                    ThreadItem::ToolCall { item_id, turn_id: call_turn_id, tool_call_id, name, .. }
                    if interaction.item_id.as_ref() == Some(item_id)
                        && call_turn_id == turn_id && *tool_call_id == request.tool_call_id && *name == request.tool_name
                ));
                let already_completed = snapshot.items.iter().any(|item| {
                    matches!(item,
                        ThreadItem::ToolResult { turn_id: result_turn_id, tool_call_id, .. }
                        if result_turn_id == turn_id && *tool_call_id == request.tool_call_id
                    )
                });
                if !matching_call
                    || already_completed
                    || !snapshot.started_tool_calls.contains(&request.tool_call_id)
                {
                    return Err(CoreError::Journal(
                        "result review does not match an executed tool call".into(),
                    ));
                }
            }
            transition_turn(
                &mut snapshot,
                turn_id,
                waiting_status_for(&interaction.request),
                None,
                recorded_at_unix_ms(envelope)?,
            )?;
            find_turn_mut(&mut snapshot, turn_id)?.pending_interaction = Some(interaction.clone());
        }
        ThreadEvent::InteractionResolved {
            turn_id,
            request_id,
            response,
            ..
        } => {
            let interaction = pending_interaction(&snapshot, turn_id, request_id)?;
            if interaction.request.kind() != response.kind() {
                return Err(CoreError::Journal(
                    "interaction response does not match the outstanding request kind".into(),
                ));
            }
            if let (AgentRequest::Permissions { request }, AgentResponse::Permissions { response }) =
                (&interaction.request, response)
                && !request.accepts(response)
            {
                return Err(CoreError::Journal(
                    "permission response exceeds its durable request".into(),
                ));
            }
            if let (AgentRequest::Approval { request }, AgentResponse::Approval { response }) =
                (&interaction.request, response)
                && !request.allowed_decisions.contains(&response.decision)
            {
                return Err(CoreError::Journal(
                    "approval decision is not offered by this host".into(),
                ));
            }
            let receipt = envelope.command.clone().ok_or_else(|| {
                CoreError::Journal("interaction resolution requires a command receipt".into())
            })?;
            if receipt.command != resolution_command(turn_id, request_id, response) {
                return Err(CoreError::Journal(
                    "interaction resolution command does not match its event".into(),
                ));
            }
            if snapshot
                .commands
                .iter()
                .any(|existing| existing.receipt.command_id == receipt.command_id)
            {
                return Err(CoreError::Journal(
                    "Thread command ID is already registered".into(),
                ));
            }
            transition_turn(
                &mut snapshot,
                turn_id,
                TurnStatus::Running,
                None,
                recorded_at_unix_ms(envelope)?,
            )?;
            find_turn_mut(&mut snapshot, turn_id)?.pending_interaction = None;
            snapshot
                .resolved_interactions
                .push(ResolvedTurnInteraction {
                    turn_id: turn_id.clone(),
                    interaction,
                    response: response.clone(),
                });
            snapshot.commands.push(ThreadCommandSnapshot {
                receipt,
                result: ThreadCommandResult::InteractionResolved {
                    turn_id: turn_id.clone(),
                    request_id: request_id.clone(),
                },
                response_sequence: envelope.sequence,
            });
        }
        ThreadEvent::ToolExecutionStarted {
            turn_id,
            tool_call_id,
            action_digest,
            policy_revision,
            authority,
            ..
        } => {
            require_no_command(envelope)?;
            if action_digest.trim().is_empty() || policy_revision.trim().is_empty() {
                return Err(CoreError::Journal(
                    "tool execution marker requires action and policy identities".into(),
                ));
            }
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| turn.turn_id == *turn_id)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            if turn.status != TurnStatus::Running {
                return Err(CoreError::Journal(
                    "tool execution can start only while its Turn is running".into(),
                ));
            }
            let call = snapshot.items.iter().rev().find(|item| {
                matches!(item, ThreadItem::ToolCall {
                    turn_id: item_turn_id,
                    tool_call_id: item_call_id,
                    ..
                } if item_turn_id == turn_id && item_call_id == tool_call_id)
            });
            let has_result = snapshot.items.iter().any(|item| {
                matches!(
                    item,
                    ThreadItem::ToolResult {
                        tool_call_id: item_call_id,
                        ..
                    } if item_call_id == tool_call_id
                )
            });
            let Some(call) = call.filter(|_| !has_result) else {
                return Err(CoreError::Journal(
                    "tool execution marker must reference an unresolved Tool Call".into(),
                ));
            };
            // Use the committed execution time, not proposal time or UI attachment time.
            if matches!(call, ThreadItem::ToolCall { name, .. } if name.as_str() == "sleep") {
                snapshot
                    .message_times
                    .insert(call.item_id().clone(), recorded_at_unix_ms(envelope)?);
            }
            if !snapshot.started_tool_calls.insert(tool_call_id.clone()) {
                return Err(CoreError::Journal(format!(
                    "tool execution already started: {tool_call_id}"
                )));
            }
            snapshot.tool_execution_starts.insert(
                tool_call_id.clone(),
                ToolExecutionStartSnapshot {
                    action_digest: action_digest.clone(),
                    policy_revision: policy_revision.clone(),
                    authority: authority.clone(),
                },
            );
        }
        ThreadEvent::ToolExecutionEscalated {
            turn_id,
            tool_call_id,
            action_digest,
            policy_revision,
            denial,
            authority,
            ..
        } => {
            require_no_command(envelope)?;
            if action_digest.trim().is_empty()
                || policy_revision.trim().is_empty()
                || denial.reason().trim().is_empty()
            {
                return Err(CoreError::Journal(
                    "tool escalation requires action, policy, and denial identities".into(),
                ));
            }
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| turn.turn_id == *turn_id)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            if turn.status != TurnStatus::Running {
                return Err(CoreError::Journal(
                    "tool execution can escalate only while its Turn is running".into(),
                ));
            }
            let has_result = snapshot.items.iter().any(|item| {
                matches!(
                    item,
                    ThreadItem::ToolResult {
                        tool_call_id: item_call_id,
                        ..
                    } if item_call_id == tool_call_id
                )
            });
            let Some(start) = snapshot.tool_execution_starts.get(tool_call_id) else {
                return Err(CoreError::Journal(
                    "tool escalation must reference a started Tool Call".into(),
                ));
            };
            if has_result {
                return Err(CoreError::Journal(
                    "tool escalation must reference a started unresolved Tool Call".into(),
                ));
            }
            if start.action_digest != *action_digest
                || start.policy_revision != *policy_revision
                || !matches!(
                    start.authority,
                    ash_protocol::ToolExecutionAuthority::Sandboxed
                )
            {
                return Err(CoreError::Journal(
                    "tool escalation must preserve the sandboxed start binding".into(),
                ));
            }
            if denial.replay_safety() != ash_protocol::ToolReplaySafety::SafeToRetry {
                return Err(CoreError::Journal(
                    "tool escalation requires a safe-to-retry sandbox denial".into(),
                ));
            }
            approval::validate_escalation_authority(
                &snapshot,
                turn_id,
                tool_call_id,
                action_digest,
                policy_revision,
                denial,
                authority,
            )?;
            if !snapshot.escalated_tool_calls.insert(tool_call_id.clone()) {
                return Err(CoreError::Journal(format!(
                    "tool execution already escalated: {tool_call_id}"
                )));
            }
        }
        ThreadEvent::InteractionCancelled {
            turn_id,
            request_id,
            ..
        } => {
            if let Some(receipt) = envelope.command.clone() {
                if receipt.command
                    != (ThreadCommand::InterruptTurn {
                        turn_id: turn_id.clone(),
                    })
                {
                    return Err(CoreError::Journal(
                        "interaction cancellation command does not match its event".into(),
                    ));
                }
                if snapshot
                    .commands
                    .iter()
                    .any(|existing| existing.receipt.command_id == receipt.command_id)
                {
                    return Err(CoreError::Journal(
                        "Thread command ID is already registered".into(),
                    ));
                }
                snapshot.commands.push(ThreadCommandSnapshot {
                    receipt,
                    result: ThreadCommandResult::TurnInterrupted {
                        turn_id: turn_id.clone(),
                    },
                    response_sequence: envelope.sequence,
                });
            }
            pending_interaction(&snapshot, turn_id, request_id)?;
            transition_turn(
                &mut snapshot,
                turn_id,
                TurnStatus::Running,
                None,
                recorded_at_unix_ms(envelope)?,
            )?;
            find_turn_mut(&mut snapshot, turn_id)?.pending_interaction = None;
        }
        ThreadEvent::TurnCompleted { turn_id, .. } => {
            require_no_command(envelope)?;
            transition_turn(
                &mut snapshot,
                turn_id,
                TurnStatus::Completed,
                None,
                recorded_at_unix_ms(envelope)?,
            )?;
            record_turn_duration(&mut snapshot, turn_id, envelope)?;
        }
        ThreadEvent::TurnFailed { turn_id, error, .. } => {
            require_no_command(envelope)?;
            transition_turn(
                &mut snapshot,
                turn_id,
                TurnStatus::Failed,
                Some(error.clone()),
                recorded_at_unix_ms(envelope)?,
            )?;
            record_turn_duration(&mut snapshot, turn_id, envelope)?;
            if let Some(goal) = snapshot.goal.as_mut() {
                if !goal.status.is_terminal() {
                    goal.status = if error.code == StableTurnErrorCode::UsageLimited {
                        ash_protocol::ThreadGoalStatus::UsageLimited
                    } else {
                        ash_protocol::ThreadGoalStatus::Blocked
                    };
                }
            }
        }
        ThreadEvent::TurnCancelling { turn_id, .. } => {
            if let Some(receipt) = envelope.command.clone() {
                if receipt.command
                    != (ThreadCommand::InterruptTurn {
                        turn_id: turn_id.clone(),
                    })
                {
                    return Err(CoreError::Journal(
                        "Turn cancellation command does not match its event".into(),
                    ));
                }
                if snapshot
                    .commands
                    .iter()
                    .any(|existing| existing.receipt.command_id == receipt.command_id)
                {
                    return Err(CoreError::Journal(
                        "Thread command ID is already registered".into(),
                    ));
                }
                snapshot.commands.push(ThreadCommandSnapshot {
                    receipt,
                    result: ThreadCommandResult::TurnInterrupted {
                        turn_id: turn_id.clone(),
                    },
                    response_sequence: envelope.sequence,
                });
            }
            if snapshot.find_turn(turn_id)?.pending_interaction.is_some() {
                return Err(CoreError::Journal(
                    "Turn cancellation must close its outstanding interaction first".into(),
                ));
            }
            transition_turn(
                &mut snapshot,
                turn_id,
                TurnStatus::Cancelling,
                None,
                recorded_at_unix_ms(envelope)?,
            )?;
        }
        ThreadEvent::TurnInterrupted { turn_id, error, .. } => {
            require_no_command(envelope)?;
            transition_turn(
                &mut snapshot,
                turn_id,
                TurnStatus::Interrupted,
                error.clone(),
                recorded_at_unix_ms(envelope)?,
            )?;
            record_turn_duration(&mut snapshot, turn_id, envelope)?;
            if let Some(command) = snapshot.commands.iter_mut().find(|command| {
                matches!(
                    &command.result,
                    ThreadCommandResult::TurnInterrupted {
                        turn_id: command_turn_id,
                    } if command_turn_id == turn_id
                )
            }) {
                command.response_sequence = envelope.sequence;
            }
        }
        ThreadEvent::DelegationRequested { seed, .. } => {
            require_no_command(envelope)?;
            validate_agent_context_seed(seed)?;
            if seed.parent_thread_id != snapshot.thread_id
                || seed.parent_sequence != snapshot.sequence
            {
                return Err(CoreError::Journal(
                    "delegation seed must anchor the current parent Thread sequence".into(),
                ));
            }
            let turn = snapshot.find_turn(&seed.parent_turn_id)?;
            if !matches!(
                turn.status,
                TurnStatus::Running
                    | TurnStatus::WaitingForApproval
                    | TurnStatus::WaitingForUserInput
                    | TurnStatus::WaitingForCapability
            ) {
                return Err(CoreError::Journal(
                    "delegation parent Turn must still be active".into(),
                ));
            }
            if snapshot
                .delegations
                .insert(
                    seed.delegation_id.clone(),
                    DelegationSnapshot {
                        seed: seed.as_ref().clone(),
                        child_thread_id: None,
                        cancellation_requested: false,
                    },
                )
                .is_some()
            {
                return Err(CoreError::Journal(format!(
                    "delegation already exists: {}",
                    seed.delegation_id
                )));
            }
        }
        ThreadEvent::DelegationStarted {
            delegation_id,
            child_thread_id,
            ..
        } => {
            require_no_command(envelope)?;
            if child_thread_id == &snapshot.thread_id {
                return Err(CoreError::Journal(
                    "delegation child must be a different Thread".into(),
                ));
            }
            let delegation = snapshot
                .delegations
                .get_mut(delegation_id)
                .ok_or_else(|| CoreError::NotFound(delegation_id.to_string()))?;
            if delegation.child_thread_id.is_some() {
                return Err(CoreError::Journal(format!(
                    "delegation already started: {delegation_id}"
                )));
            }
            delegation.child_thread_id = Some(child_thread_id.clone());
        }
        ThreadEvent::DelegationCancellationRequested { delegation_id, .. } => {
            require_no_command(envelope)?;
            let delegation = snapshot
                .delegations
                .get_mut(delegation_id)
                .ok_or_else(|| CoreError::NotFound(delegation_id.to_string()))?;
            if delegation.cancellation_requested {
                return Err(CoreError::Journal(format!(
                    "delegation cancellation was already requested: {delegation_id}"
                )));
            }
            delegation.cancellation_requested = true;
        }
        ThreadEvent::AgentCancellationReceived {
            delegation_id,
            parent_thread_id,
            ..
        } => {
            require_no_command(envelope)?;
            let seed = snapshot.agent_context_seed.as_ref().ok_or_else(|| {
                CoreError::Journal("only an Agent child can receive tree cancellation".into())
            })?;
            if seed.delegation_id != *delegation_id
                || seed.parent_thread_id != *parent_thread_id
                || !snapshot
                    .agent_cancellations_received
                    .insert(delegation_id.clone())
            {
                return Err(CoreError::Journal(
                    "Agent cancellation does not match the immutable child seed".into(),
                ));
            }
        }
        ThreadEvent::DelegationResultProduced { result, .. } => {
            require_no_command(envelope)?;
            let seed = snapshot.agent_context_seed.as_ref().ok_or_else(|| {
                CoreError::Journal(
                    "only an Agent child Thread can produce a delegation result".into(),
                )
            })?;
            validate_delegation_result(&snapshot, result)?;
            if result.delegation_id != seed.delegation_id
                || result.child_thread_id != snapshot.thread_id
            {
                return Err(CoreError::Journal(
                    "delegation result does not match the child context seed".into(),
                ));
            }
            if snapshot
                .produced_delegation_results
                .insert(result.delegation_id.clone(), result.as_ref().clone())
                .is_some()
            {
                return Err(CoreError::Journal(format!(
                    "delegation result was already produced: {}",
                    result.delegation_id
                )));
            }
        }
        ThreadEvent::DelegationResultReceived { result, .. } => {
            require_no_command(envelope)?;
            let delegation = snapshot
                .delegations
                .get(&result.delegation_id)
                .ok_or_else(|| CoreError::NotFound(result.delegation_id.to_string()))?;
            if delegation.child_thread_id.as_ref() != Some(&result.child_thread_id) {
                return Err(CoreError::Journal(
                    "delegation result child does not match the started delegation".into(),
                ));
            }
            if snapshot
                .received_delegation_results
                .insert(result.delegation_id.clone(), result.as_ref().clone())
                .is_some()
            {
                return Err(CoreError::Journal(format!(
                    "delegation result was already received: {}",
                    result.delegation_id
                )));
            }
        }
        ThreadEvent::AgentMessageSent { message, .. } => {
            require_no_command(envelope)?;
            validate_agent_message(message)?;
            if message.sender_thread_id != snapshot.thread_id
                || message.sender_sequence != snapshot.sequence
            {
                return Err(CoreError::Journal(
                    "sent Agent message must anchor the current sender Thread sequence".into(),
                ));
            }
            if snapshot
                .sent_agent_messages
                .insert(message.message_id.clone(), message.as_ref().clone())
                .is_some()
            {
                return Err(CoreError::Journal(format!(
                    "Agent message was already sent: {}",
                    message.message_id
                )));
            }
        }
        ThreadEvent::AgentMessageReceived { message, .. } => {
            require_no_command(envelope)?;
            validate_agent_message(message)?;
            if message.receiver_thread_id != snapshot.thread_id {
                return Err(CoreError::Journal(
                    "received Agent message targets another Thread".into(),
                ));
            }
            if snapshot
                .received_agent_messages
                .insert(message.message_id.clone(), message.as_ref().clone())
                .is_some()
            {
                return Err(CoreError::Journal(format!(
                    "Agent message was already received: {}",
                    message.message_id
                )));
            }
        }
        ThreadEvent::AgentJoinRequested { join, .. } => {
            require_no_command(envelope)?;
            validate_agent_join(&snapshot, join)?;
            if snapshot
                .agent_joins
                .insert(join.join_id.clone(), join.as_ref().clone())
                .is_some()
            {
                return Err(CoreError::Journal(format!(
                    "Agent join already exists: {}",
                    join.join_id
                )));
            }
        }
        ThreadEvent::AgentJoinSatisfied {
            join_id,
            satisfied_by,
            ..
        } => {
            require_no_command(envelope)?;
            let expected = {
                let join = snapshot
                    .agent_joins
                    .get(join_id)
                    .ok_or_else(|| CoreError::NotFound(join_id.to_string()))?;
                if join.status != AgentJoinStatus::Waiting {
                    return Err(CoreError::Journal(format!(
                        "Agent join is already terminal: {join_id}"
                    )));
                }
                satisfied_agent_join(&snapshot, join).ok_or_else(|| {
                    CoreError::Journal(format!("Agent join is not yet satisfied: {join_id}"))
                })?
            };
            if expected != *satisfied_by {
                return Err(CoreError::Journal(
                    "Agent join satisfaction does not match durable delegation results".into(),
                ));
            }
            let join = snapshot
                .agent_joins
                .get_mut(join_id)
                .expect("join was validated above");
            join.status = AgentJoinStatus::Satisfied;
            join.satisfied_by = satisfied_by.clone();
        }
    }
    snapshot
        .event_digests
        .insert(envelope.sequence, event_digest(envelope)?);
    snapshot.recorded_at_floor = snapshot.recorded_at_floor.max(envelope.recorded_at);
    snapshot.sequence = envelope.sequence;
    Ok(snapshot)
}

fn validate_agent_context_seed(seed: &AgentContextSeed) -> Result<(), CoreError> {
    if seed.parent_sequence == 0
        || seed.task.title.trim().is_empty()
        || seed.task.instructions.trim().is_empty()
        || seed.policy_ceiling.policy_revision.trim().is_empty()
    {
        return Err(CoreError::Journal(
            "Agent context seed contains an empty required field".into(),
        ));
    }
    if let ash_protocol::AgentContextMode::ForkedPrefix {
        selection: ash_protocol::ForkedAgentContext::LastTurns { count },
    } = seed.inheritance
        && count == 0
    {
        return Err(CoreError::Journal(
            "forked Agent context must select at least one Turn".into(),
        ));
    }
    match &seed.inheritance {
        ash_protocol::AgentContextMode::Fresh if !seed.materialized_context.is_empty() => {
            return Err(CoreError::Journal(
                "Fresh Agent context cannot contain inherited material".into(),
            ));
        }
        ash_protocol::AgentContextMode::Selected { sources }
            if sources.len() != seed.materialized_context.len()
                || sources
                    .iter()
                    .zip(&seed.materialized_context)
                    .any(|(source, materialized)| source != &materialized.source) =>
        {
            return Err(CoreError::Journal(
                "Selected Agent sources do not match their materialized context".into(),
            ));
        }
        ash_protocol::AgentContextMode::Fresh
        | ash_protocol::AgentContextMode::Selected { .. }
        | ash_protocol::AgentContextMode::ForkedPrefix { .. } => {}
    }
    for materialized in &seed.materialized_context {
        let encoded = serde_json::to_vec(&materialized.content).map_err(|error| {
            CoreError::Journal(format!("cannot encode materialized Agent context: {error}"))
        })?;
        if ash_protocol::ContentDigest::sha256(&encoded) != materialized.content_digest {
            return Err(CoreError::Journal(
                "materialized Agent context content digest does not match".into(),
            ));
        }
    }
    seed.agent
        .validate()
        .map_err(|error| CoreError::Journal(error.into()))?;
    validate_context_seed_digest(seed)
}

fn validate_agent_join(snapshot: &ThreadSnapshot, join: &AgentJoin) -> Result<(), CoreError> {
    if join.parent_thread_id != snapshot.thread_id
        || join.status != AgentJoinStatus::Waiting
        || !join.satisfied_by.is_empty()
        || join.delegations.is_empty()
    {
        return Err(CoreError::Journal(
            "Agent join must start as a non-empty waiting parent-side fact".into(),
        ));
    }
    let mut unique = BTreeSet::new();
    if join.delegations.iter().any(|delegation_id| {
        !unique.insert(delegation_id.clone()) || !snapshot.delegations.contains_key(delegation_id)
    }) {
        return Err(CoreError::Journal(
            "Agent join targets must be unique delegations owned by the parent".into(),
        ));
    }
    match &join.policy {
        AgentJoinPolicy::Quorum { count }
            if *count == 0
                || usize::try_from(*count).map_or(true, |count| count > unique.len()) =>
        {
            Err(CoreError::Journal(
                "Agent join quorum must fit its frozen target set".into(),
            ))
        }
        AgentJoinPolicy::Explicit { delegations } if delegations != &join.delegations => {
            Err(CoreError::Journal(
                "explicit Agent join policy must match its frozen target set".into(),
            ))
        }
        AgentJoinPolicy::All
        | AgentJoinPolicy::Any
        | AgentJoinPolicy::Quorum { .. }
        | AgentJoinPolicy::Explicit { .. } => Ok(()),
    }
}

pub(crate) fn satisfied_agent_join(
    snapshot: &ThreadSnapshot,
    join: &AgentJoin,
) -> Option<Vec<DelegationId>> {
    let completed = join
        .delegations
        .iter()
        .filter(|delegation_id| {
            snapshot
                .received_delegation_results
                .contains_key(*delegation_id)
        })
        .cloned()
        .collect::<Vec<_>>();
    let required = match &join.policy {
        AgentJoinPolicy::All | AgentJoinPolicy::Explicit { .. } => join.delegations.len(),
        AgentJoinPolicy::Any => 1,
        AgentJoinPolicy::Quorum { count } => usize::try_from(*count).ok()?,
    };
    (completed.len() >= required).then(|| completed.into_iter().take(required).collect())
}

fn validate_delegation_result(
    snapshot: &ThreadSnapshot,
    result: &DelegationResult,
) -> Result<(), CoreError> {
    if result.summary.trim().is_empty()
        || result.source_range.start_sequence == 0
        || result.source_range.start_sequence > result.source_range.end_sequence
        || result.source_range.end_sequence > snapshot.sequence
    {
        return Err(CoreError::Journal(
            "delegation result must contain a bounded summary and available source range".into(),
        ));
    }
    validate_delegation_result_digest(result)
}

fn validate_agent_message(message: &AgentMessage) -> Result<(), CoreError> {
    if message.sender_thread_id == message.receiver_thread_id || message.sender_sequence == 0 {
        return Err(CoreError::Journal(
            "Agent message must cross two Threads from an available sender sequence".into(),
        ));
    }
    match &message.content {
        ash_protocol::AgentMessageContent::Instruction { text } if text.trim().is_empty() => Err(
            CoreError::Journal("Agent instruction message must not be empty".into()),
        ),
        ash_protocol::AgentMessageContent::Instruction { .. }
        | ash_protocol::AgentMessageContent::Result { .. } => Ok(()),
    }
}

fn turn_skill_activations_match(
    input: &[ash_protocol::UserInput],
    activated_skills: &[FrozenSkillActivation],
) -> bool {
    let selected = input.iter().filter_map(|input| match input {
        ash_protocol::UserInput::Skill { skill } => Some(skill),
        ash_protocol::UserInput::Text { .. }
        | ash_protocol::UserInput::Context { .. }
        | ash_protocol::UserInput::ChatReference { .. }
        | ash_protocol::UserInput::ImageAttachment { .. }
        | ash_protocol::UserInput::AudioAttachment { .. }
        | ash_protocol::UserInput::Audio { .. }
        | ash_protocol::UserInput::Image { .. }
        | ash_protocol::UserInput::LocalImage { .. }
        | ash_protocol::UserInput::Mention { .. } => None,
        ash_protocol::UserInput::ToolSelection { .. } => None,
    });
    selected
        .zip(activated_skills.iter().filter(|activation| {
            activation.reason == ash_protocol::SkillActivationReason::Explicit
        }))
        .all(|(selected, activated)| {
            selected.id == activated.id
                && activated.reason == ash_protocol::SkillActivationReason::Explicit
                && match &selected.version {
                    ash_protocol::SkillVersionSelector::FollowLatest => true,
                    ash_protocol::SkillVersionSelector::PinnedDigest { digest } => {
                        digest == &activated.content_digest
                    }
                }
        })
        && input
            .iter()
            .filter(|input| matches!(input, ash_protocol::UserInput::Skill { .. }))
            .count()
            == activated_skills
                .iter()
                .filter(|activation| {
                    activation.reason == ash_protocol::SkillActivationReason::Explicit
                })
                .count()
}

fn validate_steered_items(
    snapshot: &ThreadSnapshot,
    turn_id: &TurnId,
    input: &[ash_protocol::UserInput],
    item_ids: &[ItemId],
    marker_sequence: u64,
) -> Result<(), CoreError> {
    // Tool selection remains in the retry receipt but has no transcript Item.
    // On replay it must still agree with the active Turn's immutable profile.
    let profile = snapshot.find_turn(turn_id)?.tool_profile.as_ref();
    let mut selections = input.iter().filter_map(|input| match input {
        ash_protocol::UserInput::ToolSelection {
            deep_search,
            disabled,
            allowed,
            artifact,
        } => Some((disabled, allowed, artifact, deep_search)),
        _ => None,
    });
    if let Some((disabled, allowed, artifact, deep_search)) = selections.next() {
        if selections.next().is_some()
            || profile.is_none_or(|profile| {
                !profile.matches_selection(
                    disabled,
                    allowed.as_deref(),
                    artifact.as_ref(),
                    *deep_search,
                )
            })
        {
            return Err(CoreError::Journal(
                "steering cannot change the frozen tool selection".into(),
            ));
        }
    }
    let input = input
        .iter()
        .filter(|input| !matches!(input, ash_protocol::UserInput::ToolSelection { .. }))
        .collect::<Vec<_>>();
    if input.is_empty() || input.len() != item_ids.len() {
        return Err(CoreError::Journal(
            "Turn steering must bind every non-empty input to one durable Item".into(),
        ));
    }
    let first_sequence = marker_sequence
        .checked_sub(item_ids.len() as u64)
        .ok_or_else(|| CoreError::Journal("Turn steering Item sequence underflow".into()))?;
    let mut unique = BTreeSet::new();
    for (index, (input, item_id)) in input.into_iter().zip(item_ids).enumerate() {
        if !unique.insert(item_id) {
            return Err(CoreError::Journal(
                "Turn steering Item IDs must be unique".into(),
            ));
        }
        let item = snapshot
            .items
            .iter()
            .find(|item| item.item_id() == item_id)
            .ok_or_else(|| CoreError::Journal(format!("steered Item does not exist: {item_id}")))?;
        if item.turn_id() != turn_id
            || snapshot.item_sequences.get(item_id).copied() != Some(first_sequence + index as u64)
        {
            return Err(CoreError::Journal(
                "Turn steering Items must be the immediately preceding ordered Turn Items".into(),
            ));
        }
        let matches = match (input, item) {
            (
                ash_protocol::UserInput::Text { text: input_text },
                ThreadItem::UserMessage {
                    text: item_text, ..
                },
            ) => input_text == item_text,
            (
                ash_protocol::UserInput::Context {
                    name: input_name,
                    content: input_content,
                    source_url: input_url,
                    ..
                },
                ThreadItem::UserContext {
                    name: item_name,
                    content: item_content,
                    source_url: item_url,
                    ..
                },
            ) => input_name == item_name && input_content == item_content && input_url == item_url,
            (
                ash_protocol::UserInput::ChatReference {
                    name,
                    session_id,
                    thread_id,
                },
                ThreadItem::UserContext {
                    name: item_name,
                    content,
                    source_url: None,
                    ..
                },
            ) => {
                name == item_name
                    && content.starts_with(&crate::thread_controller::chat_reference_source(
                        session_id, thread_id,
                    ))
            }
            (
                ash_protocol::UserInput::AudioAttachment { attachment: input },
                ThreadItem::UserAudioAttachment {
                    attachment: item, ..
                },
            ) => input == item,
            (
                ash_protocol::UserInput::ImageAttachment {
                    attachment: input_attachment,
                },
                ThreadItem::UserImageAttachment {
                    attachment: item_attachment,
                    ..
                },
            ) => input_attachment == item_attachment,
            _ => false,
        };
        if !matches {
            return Err(CoreError::Journal(
                "Turn steering command input does not match its durable Items".into(),
            ));
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
enum HistoryImportBoundary<'a> {
    Fork { source_sequence: u64 },
    Rewind { before_turn_id: &'a TurnId },
}

fn import_history(
    snapshot: &mut ThreadSnapshot,
    source_thread_id: &ThreadId,
    boundary: HistoryImportBoundary<'_>,
    turns: &[Turn],
) -> Result<(), CoreError> {
    if source_thread_id == &snapshot.thread_id {
        return Err(CoreError::Journal(
            "imported Thread history must come from another Thread".into(),
        ));
    }
    let initial_sequence = if snapshot.agent_context_seed.is_some() {
        2
    } else {
        1
    };
    if snapshot.sequence != initial_sequence
        || !snapshot.turns.is_empty()
        || !snapshot.items.is_empty()
    {
        return Err(CoreError::Journal(
            "Thread history can only be imported immediately after creation".into(),
        ));
    }
    if matches!(boundary, HistoryImportBoundary::Fork { source_sequence: 0 }) {
        return Err(CoreError::Journal(
            "fork history source sequence must be positive".into(),
        ));
    }

    snapshot.forked_from_id = Some(source_thread_id.clone());

    let mut turn_ids = BTreeSet::new();
    let mut item_ids = BTreeSet::new();
    let mut tool_calls = BTreeSet::new();
    let mut tool_results = BTreeSet::new();
    for turn in turns {
        if matches!(
            boundary,
            HistoryImportBoundary::Rewind { before_turn_id }
                if &turn.turn_id == before_turn_id
        ) {
            return Err(CoreError::Journal(
                "rewind checkpoint must be excluded from imported history".into(),
            ));
        }
        if !matches!(
            turn.status,
            TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted
        ) || turn.pending_interaction.is_some()
        {
            return Err(CoreError::Journal(
                "only terminal Turns can be imported into child history".into(),
            ));
        }
        if !turn_ids.insert(turn.turn_id.clone()) {
            return Err(CoreError::Journal(format!(
                "imported Turn already exists: {}",
                turn.turn_id
            )));
        }
        if let Some(tool_profile) = &turn.tool_profile {
            crate::tool_profile::validate_tool_profile_snapshot(tool_profile)
                .map_err(CoreError::Journal)?;
        }
        if let Some(plan) = &turn.plan {
            crate::turn::validate_plan_update(plan).map_err(CoreError::Journal)?;
        }
        for item in &turn.items {
            if item.turn_id() != &turn.turn_id {
                return Err(CoreError::Journal(
                    "imported Item Turn identity does not match its Turn".into(),
                ));
            }
            if !item_ids.insert(item.item_id().clone()) {
                return Err(CoreError::Journal(format!(
                    "imported Item already exists: {}",
                    item.item_id()
                )));
            }
            match item {
                ThreadItem::ToolCall { tool_call_id, .. } => {
                    if !tool_calls.insert((turn.turn_id.clone(), tool_call_id.clone())) {
                        return Err(CoreError::Journal(format!(
                            "imported Tool Call already exists: {tool_call_id}"
                        )));
                    }
                }
                ThreadItem::ToolResult { tool_call_id, .. } => {
                    let identity = (turn.turn_id.clone(), tool_call_id.clone());
                    if !tool_calls.contains(&identity) {
                        return Err(CoreError::Journal(format!(
                            "imported Tool Result references an unknown Tool Call: {tool_call_id}"
                        )));
                    }
                    if !tool_results.insert(identity) {
                        return Err(CoreError::Journal(format!(
                            "imported Tool Result already exists: {tool_call_id}"
                        )));
                    }
                }
                ThreadItem::UserMessage { .. }
                | ThreadItem::UserContext { .. }
                | ThreadItem::UserImage { .. }
                | ThreadItem::UserImageAttachment { .. }
                | ThreadItem::UserAudioAttachment { .. }
                | ThreadItem::AgentMessage { .. }
                | ThreadItem::Reasoning { .. }
                | ThreadItem::Plan { .. } => {}
            }
        }
    }

    snapshot.turns = turns
        .iter()
        .map(|turn| TurnSnapshot {
            turn_id: turn.turn_id.clone(),
            status: turn.status,
            status_changed_at_unix_ms: 0,
            started_at_unix_ms: None,
            duration_ms: None,
            kind: turn.kind,

            instructions: turn.instructions.clone(),
            directory: turn.directory.clone(),
            model: turn.model.clone(),
            model_routing: turn.model_routing,
            reasoning_effort: turn.reasoning_effort,
            advisor: turn.advisor.clone(),
            policy_revision: "imported-history-policy".into(),
            approval_mode: ApprovalMode::Manual,
            tool_mode: turn.tool_mode,
            activated_skills: Vec::new(),
            skill_loads: turn.skill_loads.clone().unwrap_or_default(),
            failure: turn.error.clone(),
            pending_interaction: None,
            execution_backend_attempt: None,
            tool_profile: turn.tool_profile.clone(),
            plan: turn.plan.clone(),
            usage: ModelUsageSummary::default(),
            context_usage: None,
            nonterminal_continuations: 0,
            ready_result: None,
            execution_restart_required: false,
        })
        .collect();
    snapshot.usage_baseline = None;
    snapshot.items = turns
        .iter()
        .flat_map(|turn| turn.items.iter().cloned())
        .collect();
    snapshot.context_overflow_recoveries.clear();
    Ok(())
}

fn append_imported_turn(
    turns: &mut Vec<TurnSnapshot>,
    items: &mut Vec<ThreadItem>,
    import: &mut ForkImportSnapshot,
    turn: &Turn,
) -> Result<(), CoreError> {
    if !matches!(
        turn.status,
        TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted
    ) || turn.pending_interaction.is_some()
    {
        return Err(CoreError::Journal(
            "only terminal Turns can be imported into child history".into(),
        ));
    }
    if !import.turn_ids.insert(turn.turn_id.clone()) {
        return Err(CoreError::Journal(format!(
            "imported Turn already exists: {}",
            turn.turn_id
        )));
    }
    if let Some(tool_profile) = &turn.tool_profile {
        crate::tool_profile::validate_tool_profile_snapshot(tool_profile)
            .map_err(CoreError::Journal)?;
    }
    if let Some(plan) = &turn.plan {
        crate::turn::validate_plan_update(plan).map_err(CoreError::Journal)?;
    }
    for item in &turn.items {
        if item.turn_id() != &turn.turn_id {
            return Err(CoreError::Journal(
                "imported Item Turn identity does not match its Turn".into(),
            ));
        }
        if !import.item_ids.insert(item.item_id().clone()) {
            return Err(CoreError::Journal(format!(
                "imported Item already exists: {}",
                item.item_id()
            )));
        }
        match item {
            ThreadItem::ToolCall { tool_call_id, .. } => {
                if !import
                    .tool_calls
                    .insert((turn.turn_id.clone(), tool_call_id.clone()))
                {
                    return Err(CoreError::Journal(format!(
                        "imported Tool Call already exists: {tool_call_id}"
                    )));
                }
            }
            ThreadItem::ToolResult { tool_call_id, .. } => {
                let identity = (turn.turn_id.clone(), tool_call_id.clone());
                if !import.tool_calls.contains(&identity) {
                    return Err(CoreError::Journal(format!(
                        "imported Tool Result references an unknown Tool Call: {tool_call_id}"
                    )));
                }
                if !import.tool_results.insert(identity) {
                    return Err(CoreError::Journal(format!(
                        "imported Tool Result already exists: {tool_call_id}"
                    )));
                }
            }
            ThreadItem::UserMessage { .. }
            | ThreadItem::UserContext { .. }
            | ThreadItem::UserImage { .. }
            | ThreadItem::UserImageAttachment { .. }
            | ThreadItem::UserAudioAttachment { .. }
            | ThreadItem::AgentMessage { .. }
            | ThreadItem::Reasoning { .. }
            | ThreadItem::Plan { .. } => {}
        }
    }

    turns.push(TurnSnapshot {
        turn_id: turn.turn_id.clone(),
        status: turn.status,
        status_changed_at_unix_ms: 0,
        started_at_unix_ms: None,
        duration_ms: None,
        kind: turn.kind,

        instructions: turn.instructions.clone(),
        directory: turn.directory.clone(),
        model: turn.model.clone(),
        model_routing: turn.model_routing,
        reasoning_effort: turn.reasoning_effort,
        advisor: turn.advisor.clone(),
        policy_revision: "imported-history-policy".into(),
        approval_mode: ApprovalMode::Manual,
        tool_mode: turn.tool_mode,
        activated_skills: Vec::new(),
        skill_loads: turn.skill_loads.clone().unwrap_or_default(),
        failure: turn.error.clone(),
        pending_interaction: None,
        execution_backend_attempt: None,
        tool_profile: turn.tool_profile.clone(),
        plan: turn.plan.clone(),
        usage: ModelUsageSummary::default(),
        context_usage: None,
        nonterminal_continuations: 0,
        ready_result: None,
        execution_restart_required: false,
    });
    items.extend(turn.items.iter().cloned());
    Ok(())
}

fn validate_inherited_context_checkpoint(
    source_thread_id: &ThreadId,
    source_sequence: u64,
    imported_items: &[ThreadItem],
    checkpoint: &ContextCheckpoint,
) -> Result<(), CoreError> {
    if checkpoint.source_thread_id != *source_thread_id
        || checkpoint.covered.start_sequence != 1
        || checkpoint.covered.end_sequence < checkpoint.covered.start_sequence
        || checkpoint.covered.end_sequence > source_sequence
        || checkpoint.summary.trim().is_empty()
        || checkpoint.schema_revision.trim().is_empty()
        || checkpoint.prompt_revision.trim().is_empty()
        || checkpoint.context_policy_revision.trim().is_empty()
    {
        return Err(CoreError::Journal(
            "inherited context checkpoint does not match the fork source".into(),
        ));
    }
    let imported_item_ids = imported_items
        .iter()
        .map(ThreadItem::item_id)
        .collect::<Vec<_>>();
    if checkpoint.referenced_items.len() > imported_item_ids.len()
        || checkpoint
            .referenced_items
            .iter()
            .zip(imported_item_ids)
            .any(|(referenced, imported)| referenced != imported)
    {
        return Err(CoreError::Journal(
            "inherited context checkpoint Item provenance is not an imported history prefix".into(),
        ));
    }
    Ok(())
}

fn validate_context_checkpoint(
    snapshot: &ThreadSnapshot,
    checkpoint: &ContextCheckpoint,
    schema_version: u32,
) -> Result<(), CoreError> {
    if checkpoint.source_thread_id != snapshot.thread_id {
        return Err(CoreError::Journal(
            "context checkpoint source Thread does not match its event stream".into(),
        ));
    }
    if checkpoint.covered.start_sequence != 1
        || checkpoint.covered.end_sequence < checkpoint.covered.start_sequence
        || checkpoint.covered.end_sequence > snapshot.sequence
    {
        return Err(CoreError::Journal(
            "context checkpoint must cover an available non-empty Thread prefix".into(),
        ));
    }
    if checkpoint.summary.trim().is_empty()
        || checkpoint.schema_revision.trim().is_empty()
        || checkpoint.prompt_revision.trim().is_empty()
        || checkpoint.context_policy_revision.trim().is_empty()
    {
        return Err(CoreError::Journal(
            "context checkpoint summary and revision identities must not be empty".into(),
        ));
    }
    if snapshot
        .context_checkpoints
        .iter()
        .any(|existing| existing.checkpoint_id == checkpoint.checkpoint_id)
        || snapshot.context_checkpoints.last().is_some_and(|existing| {
            existing.source_thread_id == checkpoint.source_thread_id
                && existing.covered.end_sequence > checkpoint.covered.end_sequence
        })
    {
        return Err(CoreError::Journal(
            "context checkpoints must have unique identities and not retreat the durable prefix"
                .into(),
        ));
    }

    let expected_items = snapshot
        .items
        .iter()
        .filter(|item| {
            snapshot
                .item_sequences
                .get(item.item_id())
                .is_some_and(|sequence| *sequence <= checkpoint.covered.end_sequence)
        })
        .map(|item| item.item_id().clone())
        .collect::<Vec<_>>();
    let valid_items = if schema_version < 17 {
        checkpoint.referenced_items == expected_items
    } else {
        expected_items.starts_with(&checkpoint.referenced_items)
            && snapshot.context_checkpoints.last().is_none_or(|previous| {
                checkpoint
                    .referenced_items
                    .starts_with(&previous.referenced_items)
            })
    };
    if !valid_items {
        return Err(CoreError::Journal(
            "context checkpoint Item provenance does not match its covered Thread prefix".into(),
        ));
    }

    let expected_digest = if schema_version < 17 {
        snapshot.context_source_digest(checkpoint.covered)?
    } else {
        snapshot.context_items_digest(checkpoint.covered, &checkpoint.referenced_items)?
    };
    if checkpoint.source_digest != expected_digest {
        return Err(CoreError::Journal(
            "context checkpoint source digest does not match its covered Thread prefix".into(),
        ));
    }
    Ok(())
}

fn event_digest(event: &StoredEvent) -> Result<String, CoreError> {
    let mut value = event.event_value_for_digest().map_err(|error| {
        CoreError::Journal(format!("failed to serialize Thread event: {error}"))
    })?;
    canonicalize_json(&mut value);
    let encoded = serde_json::to_vec(&value).map_err(|error| {
        CoreError::Journal(format!("failed to encode canonical Thread event: {error}"))
    })?;
    Ok(format!("sha256:{:x}", Sha256::digest(encoded)))
}

pub(crate) fn validate_agent_request(request: &AgentRequest) -> Result<(), String> {
    if let AgentRequest::ToolResultReview { request } = request {
        if request.review.reason.trim().is_empty() || request.review.reason.len() > 8192 {
            return Err("result review must have a bounded, nonempty reason".into());
        }
        // A candidate has no committed ToolResult item from which clients can read attachments.
        // Producers must carry inspectable media in the captured payload before requesting review.
        if request.review.content.iter().any(|part| {
            matches!(
                part,
                ash_protocol::ContentPart::ImageAttachment { .. }
                    | ash_protocol::ContentPart::AudioAttachment { .. }
            )
        }) {
            return Err("result review cannot reference uncommitted media attachments".into());
        }
        let size = serde_json::to_vec(&request.review)
            .map_err(|error| error.to_string())?
            .len();
        if size > 4 * 1024 * 1024 {
            return Err("result review exceeds the 4 MiB interaction limit".into());
        }
        return Ok(());
    }
    if let AgentRequest::Permissions { request } = request {
        return request.validate();
    }
    if let AgentRequest::DynamicTool { call } = request {
        if !is_sha256_hex(&call.definition_digest) {
            return Err("dynamic tool definition digest must be a SHA-256 hex digest".into());
        }
        return Ok(());
    }
    let AgentRequest::Approval { request } = request else {
        return Ok(());
    };
    if !is_sha256_hex(&request.action_digest) {
        return Err("approval action digest must be a SHA-256 hex digest".into());
    }
    if request.policy_revision.trim().is_empty() {
        return Err("approval policy revision must not be empty".into());
    }
    if request.reason.trim().is_empty() {
        return Err("approval reason must not be empty".into());
    }
    if request.allowed_decisions.is_empty()
        || request.allowed_decisions.len() > 6
        || !request
            .allowed_decisions
            .contains(&ash_protocol::ActionApprovalDecision::Decline)
        || request
            .allowed_decisions
            .iter()
            .enumerate()
            .any(|(index, decision)| request.allowed_decisions[..index].contains(decision))
    {
        return Err("approval decisions must be a bounded unique set including decline".into());
    }
    if request
        .allowed_decisions
        .contains(&ash_protocol::ActionApprovalDecision::ApproveCommandPrefixForSession)
        != request.session_command_prefix.is_some()
        || request.session_command_prefix.is_some()
            && (request.command.is_none() || request.sandbox_denial.is_some())
    {
        return Err(
            "session command prefix requires an initial approval and a displayed command".into(),
        );
    }
    if request
        .command
        .iter()
        .chain(&request.session_command_prefix)
        .any(|command| {
            command.program.is_empty()
                || command.program.len() > 4096
                || command.program.contains('\0')
                || command.arguments.len() > 256
                || command
                    .arguments
                    .iter()
                    .any(|argument| argument.len() > 65536 || argument.contains('\0'))
        })
    {
        return Err("approval command exceeds its display limits".into());
    }
    if let Some(denial) = &request.sandbox_denial
        && (denial.replay_safety() != ash_protocol::ToolReplaySafety::SafeToRetry
            || denial.reason().trim().is_empty())
    {
        return Err("sandbox escalation approval requires a safe-to-retry denial".into());
    }
    if request.capabilities.is_empty() {
        return Err("approval capabilities must not be empty".into());
    }
    if request
        .capabilities
        .iter()
        .any(|capability| capability.scope.trim().is_empty())
    {
        return Err("approval capability scope must not be empty".into());
    }
    let unique = request.capabilities.iter().collect::<BTreeSet<_>>();
    if unique.len() != request.capabilities.len() {
        return Err("approval capabilities must not contain duplicates".into());
    }
    if !request
        .capabilities
        .windows(2)
        .all(|pair| pair[0] < pair[1])
    {
        return Err("approval capabilities must use canonical order".into());
    }
    Ok(())
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn create_turn(snapshot: &mut ThreadSnapshot, turn: TurnSnapshot) -> Result<(), CoreError> {
    if snapshot
        .turns
        .iter()
        .any(|existing| existing.turn_id == turn.turn_id)
    {
        return Err(CoreError::Journal(format!(
            "Turn already exists: {}",
            turn.turn_id
        )));
    }
    snapshot.turns.push(turn);
    Ok(())
}

fn validate_goal_identity(
    snapshot: &ThreadSnapshot,
    thread_id: &ThreadId,
    goal: &ash_protocol::ThreadGoal,
) -> Result<(), CoreError> {
    if thread_id != &snapshot.thread_id || goal.thread_id != snapshot.thread_id {
        return Err(CoreError::Journal(
            "Goal event Thread identity does not match the rollout".into(),
        ));
    }
    goal.validate().map_err(CoreError::Journal)
}

enum ModelUsageSource {
    Turn,
    Tool,
}

fn apply_model_usage(
    snapshot: &mut ThreadSnapshot,
    turn_id: &TurnId,
    usage: Option<&ash_protocol::ModelUsage>,
    input_estimate: Option<&ash_protocol::ModelInputEstimate>,
    source: ModelUsageSource,
) -> Result<(), CoreError> {
    let next_thread_usage = crate::model_usage::checked_record_usage(&snapshot.usage, usage)
        .ok_or_else(|| CoreError::Journal("Thread model usage aggregate overflowed".into()))?;
    let turn_index = snapshot
        .turns
        .iter()
        .position(|turn| &turn.turn_id == turn_id)
        .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
    let turn = &snapshot.turns[turn_index];
    if turn.status == TurnStatus::Created {
        return Err(CoreError::Journal(
            "model usage requires a Turn that has started execution".into(),
        ));
    }
    let next_turn_usage = crate::model_usage::checked_record_usage(&turn.usage, usage)
        .ok_or_else(|| CoreError::Journal("Turn model usage aggregate overflowed".into()))?;
    let context_usage = model_context_usage(usage, input_estimate)?;
    let next_calibrations = match input_estimate {
        Some(estimate) => {
            let model = turn.model.as_ref().ok_or_else(|| {
                CoreError::Journal("context calibration requires a frozen selected model".into())
            })?;
            Some(
                next_context_calibrations(&snapshot.context_calibrations, model, estimate, usage)
                    .map_err(|error| CoreError::Journal(error.to_string()))?,
            )
        }
        None => None,
    };
    snapshot.turns[turn_index].usage = next_turn_usage;
    if matches!(source, ModelUsageSource::Turn) {
        snapshot.turns[turn_index].context_usage = context_usage;
    }
    snapshot.usage = next_thread_usage;
    if let Some(goal) = snapshot.goal.as_mut() {
        let account_usage = goal.status.allows_usage_accounting()
            && (goal.status != ash_protocol::ThreadGoalStatus::BudgetLimited
                || snapshot.goal_budget_limited_turn_id.as_ref() == Some(turn_id));
        if account_usage {
            goal.tokens_used = goal
                .tokens_used
                .checked_add(goal_token_delta(usage))
                .ok_or_else(|| CoreError::Journal("Thread Goal token usage overflowed".into()))?;
            if goal
                .token_budget
                .is_some_and(|budget| goal.tokens_used >= budget)
            {
                goal.status = ash_protocol::ThreadGoalStatus::BudgetLimited;
                snapshot.goal_budget_limited_turn_id = Some(turn_id.clone());
            }
        }
    }
    if matches!(source, ModelUsageSource::Turn)
        && let Some(next_calibrations) = next_calibrations
    {
        snapshot.context_calibrations = next_calibrations;
    }
    Ok(())
}

fn goal_token_delta(usage: Option<&ash_protocol::ModelUsage>) -> u64 {
    let Some(usage) = usage else {
        return 0;
    };
    let uncached_input = match (usage.input_tokens, usage.cached_input_tokens) {
        (Some(input), Some(cached)) => input.saturating_sub(cached),
        // Without both provider values, the uncached input amount is unknown. Do not invent a
        // precise number; output tokens, when present, remain independently attributable.
        _ => 0,
    };
    uncached_input.saturating_add(usage.output_tokens.unwrap_or_default())
}

fn model_context_usage(
    usage: Option<&ModelUsage>,
    input_estimate: Option<&ModelInputEstimate>,
) -> Result<Option<ModelContextUsage>, CoreError> {
    let reported_input = usage.and_then(|usage| usage.input_tokens);
    let Some(input_tokens) =
        reported_input.or_else(|| input_estimate.map(|estimate| estimate.estimated_input_tokens))
    else {
        return Ok(None);
    };
    let reported_output = usage.and_then(|usage| usage.output_tokens);
    let used_tokens = input_tokens
        .checked_add(reported_output.unwrap_or_default())
        .ok_or_else(|| CoreError::Journal("model context usage overflowed".into()))?;
    let source = if reported_input.is_some() && reported_output.is_some() {
        ModelContextUsageSource::ProviderReported
    } else {
        ModelContextUsageSource::Estimated
    };
    Ok(Some(ModelContextUsage {
        used_tokens,
        source,
    }))
}

fn require_no_command(envelope: &StoredEvent) -> Result<(), CoreError> {
    if envelope.command.is_some() {
        Err(CoreError::Journal(
            "this Thread event must not carry a command receipt".into(),
        ))
    } else {
        Ok(())
    }
}

fn transition_turn(
    snapshot: &mut ThreadSnapshot,
    turn_id: &TurnId,
    next: TurnStatus,
    failure: Option<StableTurnError>,
    status_changed_at_unix_ms: u64,
) -> Result<(), CoreError> {
    let turn = find_turn_mut(snapshot, turn_id)?;
    turn.status = transition_turn_status(turn.status, next)?;
    turn.failure = failure;
    turn.status_changed_at_unix_ms = status_changed_at_unix_ms;
    Ok(())
}

fn record_turn_duration(
    snapshot: &mut ThreadSnapshot,
    turn_id: &TurnId,
    envelope: &StoredEvent,
) -> Result<(), CoreError> {
    let completed_at_unix_ms = recorded_at_unix_ms(envelope)?;
    let turn = find_turn_mut(snapshot, turn_id)?;
    turn.duration_ms = turn
        .started_at_unix_ms
        .map(|started_at| completed_at_unix_ms.saturating_sub(started_at));
    Ok(())
}

fn recorded_at_unix_ms(envelope: &StoredEvent) -> Result<u64, CoreError> {
    u64::try_from(envelope.recorded_at.0)
        .map_err(|_| CoreError::Journal("Thread event timestamp exceeds u64".into()))
}

// The built-in tool is exposed only at the effective Persistent level. Never
// accept a proposal, a failed result or a same-named external tool as a signal.
fn ready_result_summary(call: &ThreadItem) -> Option<String> {
    let ThreadItem::ToolCall {
        name,
        arguments_json,
        binding: Some(binding),
        ..
    } = call
    else {
        return None;
    };
    if name.as_str() != "update_up_next" || !binding.source_chain.iter().any(|source| {
        matches!(source, ash_protocol::ToolSourceProvenance::Extension { id } if id == "update_up_next")
    }) {
        return None;
    }
    let args: serde_json::Value = serde_json::from_str(arguments_json).ok()?;
    let status = args["status"].as_str()?.trim();
    if args["result_ready"] != true || status.is_empty() {
        return None;
    }
    let text = args["history_summary"].as_str().unwrap_or(status).trim();
    (!text.is_empty() && text.chars().count() <= 300).then(|| text.to_owned())
}

fn find_turn_mut<'a>(
    snapshot: &'a mut ThreadSnapshot,
    turn_id: &TurnId,
) -> Result<&'a mut TurnSnapshot, CoreError> {
    snapshot
        .turns
        .iter_mut()
        .find(|turn| turn.turn_id == *turn_id)
        .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))
}

fn pending_interaction(
    snapshot: &ThreadSnapshot,
    turn_id: &TurnId,
    request_id: &RequestId,
) -> Result<TurnInteraction, CoreError> {
    let interaction = snapshot
        .find_turn(turn_id)?
        .pending_interaction
        .as_ref()
        .ok_or_else(|| CoreError::Journal("Turn has no outstanding interaction".into()))?;
    if interaction.request_id != *request_id {
        return Err(CoreError::Journal(
            "interaction response does not match the outstanding request ID".into(),
        ));
    }
    Ok(interaction.clone())
}

fn waiting_status_for(request: &AgentRequest) -> TurnStatus {
    match request {
        AgentRequest::Approval { .. } | AgentRequest::ToolResultReview { .. } => {
            TurnStatus::WaitingForApproval
        }
        AgentRequest::UserInput { .. } | AgentRequest::Permissions { .. } => {
            TurnStatus::WaitingForUserInput
        }
        AgentRequest::DynamicTool { .. } => TurnStatus::WaitingForCapability,
    }
}

fn resolution_command(
    turn_id: &TurnId,
    request_id: &RequestId,
    response: &AgentResponse,
) -> ThreadCommand {
    match response {
        AgentResponse::ToolResultReview { response } => ThreadCommand::ResolveToolResultReview {
            turn_id: turn_id.clone(),
            request_id: request_id.clone(),
            response: response.clone(),
        },
        AgentResponse::Approval { response } => ThreadCommand::ResolveApproval {
            turn_id: turn_id.clone(),
            request_id: request_id.clone(),
            response: response.clone(),
        },
        AgentResponse::Permissions { response } => ThreadCommand::ResolvePermissions {
            turn_id: turn_id.clone(),
            request_id: request_id.clone(),
            response: response.clone(),
        },
        AgentResponse::UserInput { response } => ThreadCommand::ResolveUserInput {
            turn_id: turn_id.clone(),
            request_id: request_id.clone(),
            response: response.clone(),
        },
        AgentResponse::DynamicTool { response } => ThreadCommand::ResolveDynamicTool {
            turn_id: turn_id.clone(),
            request_id: request_id.clone(),
            response: response.clone(),
        },
    }
}

#[cfg(test)]
#[path = "thread_reducer_tests.rs"]
mod tests;

fn branch_history_turns(source: &ThreadSnapshot) -> Result<Vec<Turn>, CoreError> {
    let mut turns = Vec::new();
    for mut turn in source.public_thread().turns {
        let terminal = matches!(
            turn.status,
            TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted
        );
        if !terminal {
            turn.status = TurnStatus::Interrupted;
            turn.pending_interaction = None;
            turn.error = None;
        }
        turn.usage = ModelUsageSummary::default();
        turn.context_usage = None;
        let results = turn
            .items
            .iter()
            .filter_map(|item| match item {
                ThreadItem::ToolResult { tool_call_id, .. } => Some(tool_call_id.clone()),
                _ => None,
            })
            .collect::<BTreeSet<_>>();
        let unfinished = turn
            .items
            .iter()
            .filter_map(|item| match item {
                ThreadItem::ToolCall { tool_call_id, .. } if !results.contains(tool_call_id) => {
                    Some(tool_call_id.clone())
                }
                _ => None,
            })
            .collect::<Vec<_>>();
        for call in unfinished {
            let identity = ash_protocol::ContentDigest::sha256(
                format!("{}:{}:{}", source.thread_id, turn.turn_id, call).as_bytes(),
            );
            turn.items.push(ThreadItem::ToolResult {
                item_id: ItemId::new(format!("branch-interruption:{}", identity.as_str())).map_err(|error| CoreError::Journal(error.to_string()))?,
                turn_id: turn.turn_id.clone(), tool_call_id: call,
                text: "Interrupted at the history branch point. No result is inherited; prior external effects are not undone.".into(),
                content: None, is_error: true,
            });
        }
        if !turn.items.is_empty() {
            turns.push(turn);
        }
        if !terminal {
            break;
        }
    }
    Ok(turns)
}

/// Catalogs every selection that the provider migration can change, without retaining history.
pub(crate) fn resumable_model_providers(
    snapshot: &ThreadSnapshot,
) -> BTreeSet<ash_protocol::ProviderId> {
    fn instruction_model(instructions: &TurnInstructions) -> Option<&ModelRef> {
        instructions.model_guidance()?.model()
    }

    let mut providers = BTreeSet::new();
    let mut retain = |model: &ModelRef| {
        providers.insert(model.provider.clone());
    };
    if let Some(agent) = &snapshot.agent {
        if let Some(model) = agent.role.as_ref().and_then(|role| role.model.as_ref()) {
            retain(model);
        }
        if let Some(model) = agent.base_instructions.as_ref().and_then(instruction_model) {
            retain(model);
        }
    }
    if let ash_protocol::AdvisorSelection::Model { config } = &snapshot.advisor {
        if let Some(model) = &config.model {
            retain(model);
        }
    }
    for turn in &snapshot.turns {
        if !turn.is_active() {
            continue;
        }
        if let Some(model) = &turn.model {
            retain(model);
        }
        if let Some(model) = turn
            .advisor
            .as_ref()
            .and_then(|advisor| advisor.model.as_ref())
        {
            retain(model);
        }
        if let Some(model) = turn.instructions.as_ref().and_then(instruction_model) {
            retain(model);
        }
    }
    providers
}

/// Only resumable selections change. Invocation facts, usage and retained history remain exact.
pub(crate) fn migrate_model_providers(
    snapshot: &mut ThreadSnapshot,
    providers: &BTreeMap<ash_protocol::ProviderId, ash_protocol::ProviderId>,
) -> bool {
    let mut changed = false;
    let mut migrate = |model: &mut ModelRef| {
        if let Some(provider) = providers.get(&model.provider) {
            model.provider = provider.clone();
            changed = true;
        }
    };
    let instructions = |value: &mut ash_protocol::TurnInstructions,
                        migrate: &mut dyn FnMut(&mut ModelRef)| {
        if let Some(mut guidance) = value.model_guidance().cloned() {
            match &mut guidance {
                ash_protocol::ModelInstructionSelection::Generic { model } => {
                    if let Some(model) = model {
                        migrate(model);
                    }
                }
                ash_protocol::ModelInstructionSelection::Specialized { model, .. } => {
                    migrate(model)
                }
            }
            *value = value.clone().with_model_guidance(guidance);
        }
    };
    if let Some(agent) = &mut snapshot.agent {
        if let Some(model) = agent.role.as_mut().and_then(|role| role.model.as_mut()) {
            migrate(model);
        }
        if let Some(base) = &mut agent.base_instructions {
            instructions(base, &mut migrate);
        }
    }
    if let ash_protocol::AdvisorSelection::Model { config } = &mut snapshot.advisor {
        if let Some(model) = &mut config.model {
            migrate(model);
        }
    }
    for turn in &mut snapshot.turns {
        if !turn.is_active() {
            continue;
        }
        if let Some(model) = &mut turn.model {
            migrate(model);
        }
        if let Some(model) = turn
            .advisor
            .as_mut()
            .and_then(|advisor| advisor.model.as_mut())
        {
            migrate(model);
        }
        if let Some(base) = &mut turn.instructions {
            instructions(base, &mut migrate);
        }
    }
    changed
}

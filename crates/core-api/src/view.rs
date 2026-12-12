use ash_protocol::AgentConfiguration;
use ash_protocol::ApprovalMode;
use ash_protocol::FrozenSkillActivation;
use ash_protocol::ModelContextUsage;
use ash_protocol::ModelRef;
use ash_protocol::ModelReferenceCostSummary;
use ash_protocol::ModelUsageSummary;
use ash_protocol::PlanUpdate;
use ash_protocol::SessionId;
use ash_protocol::StableTurnError;
use ash_protocol::Thread;
use ash_protocol::ThreadArchiveReason;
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
use std::collections::HashMap;

/// Threads and their Agent tree derived from the same read, without retained session state.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionView {
    pub threads: Vec<ThreadView>,
    pub agent_tree: ash_protocol::AgentTreeProjection,
}

/// Latest history pages and their sequence-aligned Agent tree.
pub struct SessionHistoryView {
    pub threads: Vec<SessionThreadHistoryView>,
    pub agent_tree: ash_protocol::AgentTreeProjection,
}

pub struct SessionThreadHistoryView {
    pub thread: Thread,
    pub pending_interactions: Vec<ash_protocol::AgentRequestEnvelope>,
    pub transcript: ash_thread_store::ThreadTranscriptMetadata,
}

/// Immutable read result. Core retains execution state and command receipts.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThreadView {
    pub agent_id: ash_protocol::AgentId,
    pub origin: ash_protocol::ThreadOrigin,
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub created_at_unix_ms: u64,
    pub parent_thread_id: Option<ThreadId>,
    pub forked_from_id: Option<ThreadId>,
    pub title: String,
    /// Original title supplied to the creation command, for idempotent replay.
    pub creation_title: String,
    pub status: ThreadStatus,
    pub archived_at_unix_ms: Option<u64>,
    pub archive_reason: Option<ThreadArchiveReason>,
    pub turn_execution_binding: Option<TurnExecutionBinding>,
    pub sequence: u64,
    pub usage: ModelUsageSummary,
    pub reference_cost: ModelReferenceCostSummary,
    pub goal: Option<ash_protocol::ThreadGoal>,
    pub advisor: ash_protocol::AdvisorSelection,
    pub turns: Vec<TurnView>,
    pub items: Vec<ThreadItem>,
    pub hook_runs: Vec<ash_protocol::HookRunRecord>,
    pub agent: Option<AgentConfiguration>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TurnView {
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
    pub approval_mode: ApprovalMode,
    pub tool_mode: ToolMode,
    pub activated_skills: Vec<FrozenSkillActivation>,
    pub skill_loads: Vec<ash_protocol::TurnSkillLoad>,
    pub failure: Option<StableTurnError>,
    pub pending_interaction: Option<TurnInteraction>,
    pub started_tool_call_ids: Vec<ToolCallId>,
    pub tool_profile: Option<ToolProfileSnapshot>,
    pub plan: Option<PlanUpdate>,
    pub usage: ModelUsageSummary,
    pub context_usage: Option<ModelContextUsage>,
}

impl TurnView {
    pub fn execution_approach(&self) -> ash_protocol::TaskExecution {
        self.instructions
            .as_ref()
            .and_then(TurnInstructions::task_command)
            .unwrap_or_default()
    }
}

impl ThreadView {
    pub fn pending_interactions(&self) -> Vec<ash_protocol::AgentRequestEnvelope> {
        self.turns
            .iter()
            .filter_map(|turn| {
                Some(ash_protocol::AgentRequestEnvelope {
                    session_id: self.session_id.clone(),
                    thread_id: self.thread_id.clone(),
                    turn_id: turn.turn_id.clone(),
                    interaction: turn.pending_interaction.clone()?,
                })
            })
            .collect()
    }

    pub fn agent_configuration(&self) -> Option<&AgentConfiguration> {
        self.agent.as_ref()
    }
    pub fn public_thread(&self) -> Thread {
        self.public_thread_with_latest_turns(self.turns.len())
    }

    /// Projects the latest Turns while keeping the identity, sequence and totals of the whole Thread.
    pub fn public_thread_with_latest_turns(&self, limit: usize) -> Thread {
        let selected = &self.turns[self.turns.len().saturating_sub(limit)..];
        // Items from different Turns can be interleaved. Group only selected Turns,
        // preserving both the original item order and the caller's Turn order.
        let mut items = selected
            .iter()
            .map(|turn| (&turn.turn_id, Vec::new()))
            .collect::<HashMap<_, _>>();
        if !items.is_empty() {
            for item in &self.items {
                if let Some(group) = items.get_mut(item.turn_id()) {
                    group.push(item.clone());
                }
            }
        }
        Thread {
            agent_id: self.agent_id.clone(),
            origin: self.origin.clone(),
            session_id: self.session_id.clone(),
            thread_id: self.thread_id.clone(),
            parent_thread_id: self.parent_thread_id.clone(),
            forked_from_id: self.forked_from_id.clone(),
            title: self.title.clone(),
            status: self.status,
            sequence: self.sequence,
            usage: self.usage.clone(),
            reference_cost: self.reference_cost.clone(),
            goal: self.goal.clone(),
            advisor: self.advisor.clone(),
            hook_runs: self.hook_runs.clone(),
            turns: selected
                .iter()
                .map(|turn| Turn {
                    turn_id: turn.turn_id.clone(),
                    status: turn.status,
                    kind: turn.kind,

                    instructions: turn.instructions.clone(),
                    directory: turn.directory.clone(),
                    model: turn.model.clone(),
                    model_routing: turn.model_routing,
                    reasoning_effort: turn.reasoning_effort,
                    advisor: turn.advisor.clone(),
                    tool_profile: turn.tool_profile.clone(),
                    tool_mode: turn.tool_mode,
                    approval_mode: turn.approval_mode,
                    usage: turn.usage.clone(),
                    context_usage: turn.context_usage.clone(),
                    items: items.remove(&turn.turn_id).unwrap_or_default(),
                    plan: turn.plan.clone(),
                    pending_interaction: turn
                        .pending_interaction
                        .as_ref()
                        .map(TurnInteraction::pending_state),
                    error: turn.failure.clone(),
                    started_tool_call_ids: Some(turn.started_tool_call_ids.clone()),
                    skill_loads: (!turn.skill_loads.is_empty()).then(|| turn.skill_loads.clone()),
                })
                .collect(),
        }
    }
    pub fn completed_turn_duration_ms(&self) -> u64 {
        self.turns
            .iter()
            .filter_map(|turn| turn.duration_ms)
            .fold(0, u64::saturating_add)
    }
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

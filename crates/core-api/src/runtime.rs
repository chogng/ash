use crate::CoreError;
use crate::CreateBranchRequest;
use crate::CreateSideChatRequest;
use crate::ForkThreadRequest;
use crate::InterruptTurnRequest;
use crate::ReplaceThreadRequest;
use crate::ResolveTurnInteractionRequest;
use crate::RestoreMessageRequest;
use crate::RewindThreadRequest;
use crate::SequenceExpectation;
use crate::SessionView;
use crate::SetGoalRequest;
use crate::SetGoalResult;
use crate::ShellTurnInvocation;
use crate::StartThreadRequest;
use crate::SteerTurnRequest;
use crate::ThreadView;
use ash_protocol::AgentId;
use ash_protocol::ApprovalMode;
use ash_protocol::CommandId;
use ash_protocol::FrozenSkillActivation;
use ash_protocol::InteractionCancelReason;
use ash_protocol::MessageCheckpoint;
use ash_protocol::ModelContextInspection;
use ash_protocol::ModelRef;
use ash_protocol::RequestId;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionId;
use ash_protocol::ThreadArchiveReason;
use ash_protocol::ThreadId;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolMode;
use ash_protocol::ToolName;
use ash_protocol::ToolProfileSnapshot;
use ash_protocol::ToolScope;
use ash_protocol::ToolSetDefinition;
use ash_protocol::TurnId;
use ash_protocol::TurnInstructions;
use ash_protocol::TurnKind;
use ash_protocol::UserInput;
use ash_thread_store::ThreadTranscriptMetadata;

/// Model-callable tools and product-authored sets available for Agent role selection.
#[derive(Debug, Default)]
pub struct AgentToolCatalog {
    pub tools: Vec<ToolName>,
    pub sets: Vec<ToolSetDefinition>,
}

impl From<Vec<ToolName>> for AgentToolCatalog {
    fn from(tools: Vec<ToolName>) -> Self {
        Self {
            tools,
            sets: Vec::new(),
        }
    }
}

/// Resolved product inputs for a read-only inspection; no execution identity is created.
pub struct ContextInspectionRequest<'a> {
    pub context_policy: ash_protocol::ContextCompactionPolicy,
    pub scope: ContextInspectionScope<'a>,
    pub model: Option<ModelRef>,
    pub instructions: TurnInstructions,
    pub approval_mode: ApprovalMode,
    pub tool_mode: ToolMode,
}

/// The host environment or a Thread whose loaded context is being inspected.
pub enum ContextInspectionScope<'a> {
    Environment,
    Thread(&'a ThreadId),
}

/// Usage and the exact tool catalog sampled together, so diagnostics cannot drift from counts.
#[derive(Debug, PartialEq)]
pub struct ContextInspection {
    pub context: ModelContextInspection,
    pub tool_definitions: Vec<ToolDefinition>,
}

/// A user submission after product input, model and instruction selection have been resolved.
pub struct SubmitTurnRequest {
    pub context_policy: ash_protocol::ContextCompactionPolicy,
    pub command_id: CommandId,
    pub expected_sequence: SequenceExpectation,
    pub model: Option<ModelRef>,
    pub model_routing: Option<ash_protocol::TurnModelRouting>,
    pub reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    pub advisor: Option<ash_protocol::AdvisorConfig>,
    pub kind: TurnKind,

    pub instructions: TurnInstructions,
    pub approval_mode: ApprovalMode,
    pub tool_mode: ToolMode,
    /// Host-selected per-Turn ceiling. Thread and user tool scopes can narrow it further.
    pub allowed_tools: Option<Vec<ash_protocol::ToolName>>,
    pub activated_skills: Vec<FrozenSkillActivation>,
    pub input: Vec<UserInput>,
}

/// One host-resolved tool invocation, executed by Core without requesting a model response.
pub struct SubmitToolRequest {
    pub command_id: CommandId,
    pub expected_sequence: SequenceExpectation,
    pub call: ash_protocol::ToolCall,
    pub binding: ash_protocol::ToolCallBinding,
}

pub struct SubmitShellRequest {
    pub command_id: CommandId,
    pub expected_sequence: SequenceExpectation,
    pub approval_mode: ApprovalMode,
    pub invocation: ShellTurnInvocation,
}

pub struct CompactThreadRequest {
    pub command_id: CommandId,
    pub expected_sequence: SequenceExpectation,
    pub model: Option<ModelRef>,
    /// Model-specific wording chosen for this manual checkpoint before dispatch.
    pub compact_guidance: Option<ash_protocol::InstructionText>,
    pub retention_prompt: Option<String>,
}

/// Receipt returned after a new operation hands off execution, or an accepted operation is replayed.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TurnReceipt {
    pub turn_id: TurnId,
    pub sequence: u64,
}

/// The user-controlled identity of a previously submitted command.
pub enum SubmittedCommand<'a> {
    Turn {
        kind: ash_protocol::TurnKind,

        task_command: Option<ash_protocol::TaskExecution>,
        input: &'a [UserInput],
        tool_mode: ToolMode,
        automatic_model: bool,
    },
    Input {
        input: &'a [UserInput],
        task_command: Option<ash_protocol::TaskExecution>,
    },
}

/// Immutable input to compare with a durable command, whether or not it was accepted.
pub enum TurnCommandIntent<'a> {
    Start {
        task_command: Option<ash_protocol::TaskExecution>,
        input: &'a [UserInput],
        tool_mode: ToolMode,
        approval_mode: ApprovalMode,
        automatic_model: bool,
    },
    Steer {
        input: &'a [UserInput],
        turn_id: &'a TurnId,
    },
}

/// Submission facts from one Thread sequence, without materializing history.
pub struct TurnCommandObservation {
    pub session_id: SessionId,
    pub sequence: u64,
    pub status: ash_protocol::ThreadStatus,
    pub acceptance: CommandAcceptance,
    pub target: TurnCommandTarget,
}

/// Starting waits for every active Turn. Steering addresses exactly one Turn,
/// whose frozen execution mode still matters when replaying a finished command.
#[derive(Debug, Eq, PartialEq)]
pub enum TurnCommandTarget {
    StartReady,
    StartBusy,
    SteerActive {
        turn_id: TurnId,
        mode: ash_protocol::TaskExecution,
    },
    SteerFinished {
        mode: ash_protocol::TaskExecution,
    },
    SteerMissing,
}

/// Durable acceptance is independent of the outcome of execution.
#[derive(Debug, Eq, PartialEq)]
pub enum CommandAcceptance {
    Unseen,
    Accepted(TurnId),
    Conflict,
}

/// Complete Agent operations consumed by product request handlers.
///
/// Implementations own command replay, durable mutation, execution handoff and failure recording.
/// Callers authorize the connection and resolve product-owned inputs; they never dispatch a Turn
/// separately or inspect internal command receipts. Read-only command queries may avoid repeated
/// product input resolution; submission operations must enforce replay safety independently.
pub trait AgentRuntime {
    /// Reads the execution context without model I/O, retrieval, compaction or durable mutation.
    fn inspect_context(
        &self,
        request: ContextInspectionRequest<'_>,
    ) -> impl std::future::Future<Output = Result<ContextInspection, CoreError>> + Send;

    fn read_thread(
        &self,
        thread_id: &ThreadId,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    /// Checks the Thread's recorded local root before or after worktree allocation.
    fn has_local_execution_root(
        &self,
        thread_id: &ThreadId,
        directory: &std::path::Path,
    ) -> impl std::future::Future<Output = Result<bool, CoreError>> + Send;
    /// Reads transcript metadata at the same immutable journal boundary as the Thread.
    fn read_voice_history(
        &self,
        query: &ash_protocol::VoiceHistoryQuery,
    ) -> impl std::future::Future<Output = Result<ash_protocol::VoiceHistoryPage, CoreError>> + Send;
    fn read_transcript_metadata(
        &self,
        thread: &ash_protocol::Thread,
    ) -> impl std::future::Future<Output = Result<ThreadTranscriptMetadata, CoreError>> + Send;
    fn read_thread_history(
        &self,
        thread_id: &ThreadId,
        window: &ash_thread_store::ThreadHistoryWindow,
    ) -> impl std::future::Future<Output = Result<ash_thread_store::ThreadHistoryPage, CoreError>> + Send;
    fn read_history_item(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        ordinal: u32,
    ) -> impl std::future::Future<Output = Result<Option<ash_protocol::ThreadItem>, CoreError>> + Send;
    fn read_started_thread(
        &self,
        command_id: &CommandId,
    ) -> impl std::future::Future<Output = Result<Option<ThreadView>, CoreError>> + Send;
    fn read_session(
        &self,
        session_id: &SessionId,
    ) -> impl std::future::Future<Output = Result<SessionView, CoreError>> + Send;
    fn read_session_history(
        &self,
        session_id: &SessionId,
        turn_limit: std::num::NonZeroU32,
    ) -> impl std::future::Future<Output = Result<crate::SessionHistoryView, CoreError>> + Send;
    fn list_sessions(
        &self,
    ) -> impl std::future::Future<Output = Result<Vec<ash_protocol::Session>, CoreError>> + Send;
    /// Groups recorded usage by the requesting client's calendar dates.
    fn daily_model_usage(
        &self,
        boundaries: &[u64],
        access: Option<ash_protocol::SessionAccess>,
    ) -> impl std::future::Future<
        Output = Result<Vec<Vec<ash_protocol::ModelUsageGroup>>, CoreError>,
    > + Send;
    /// Summarize usage in the requested period by retained session label.
    fn usage_by_session(
        &self,
        boundaries: &[u64],
        access: Option<ash_protocol::SessionAccess>,
    ) -> impl std::future::Future<Output = Result<Vec<ash_protocol::ModelSessionUsage>, CoreError>> + Send;
    /// Clear the independent Profile ledger, keeping conversation facts intact.
    fn clear_model_usage(&self)
    -> impl std::future::Future<Output = Result<u64, CoreError>> + Send;
    fn list_sessions_page(
        &self,
        query: &ash_thread_store::SessionCatalogQuery,
    ) -> impl std::future::Future<Output = Result<ash_thread_store::SessionCatalogPage, CoreError>> + Send;
    fn list_sessions_by_ids(
        &self,
        ids: &[SessionId],
    ) -> impl std::future::Future<Output = Result<Vec<ash_protocol::Session>, CoreError>> + Send;
    fn read_session_catalog(
        &self,
        session_id: &SessionId,
    ) -> impl std::future::Future<Output = Result<Option<ash_protocol::Session>, CoreError>> + Send;
    fn list_thread_catalog(
        &self,
    ) -> impl std::future::Future<
        Output = Result<Vec<ash_thread_store::ThreadCatalogRecord>, CoreError>,
    > + Send;
    fn session_thread_catalog(
        &self,
        session_id: &SessionId,
    ) -> impl std::future::Future<
        Output = Result<Vec<ash_thread_store::ThreadCatalogRecord>, CoreError>,
    > + Send;
    fn read_agent(
        &self,
        agent_id: &AgentId,
    ) -> impl std::future::Future<Output = Result<agent_graph_store::AgentRecord, CoreError>> + Send;
    fn list_agent_threads(
        &self,
        agent_id: &AgentId,
    ) -> impl std::future::Future<Output = Result<Vec<agent_graph_store::ThreadBinding>, CoreError>> + Send;
    fn start_thread(
        &self,
        request: StartThreadRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    /// Provision a root for its first request without adding it to the Session catalog.
    fn prepare_session_thread(
        &self,
        request: StartThreadRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    /// Publish a prepared root for explicit organization independently of sending a request.
    fn publish_session_thread(
        &self,
        thread_id: &ThreadId,
    ) -> impl std::future::Future<Output = Result<(), CoreError>> + Send;
    fn create_branch(
        &self,
        request: CreateBranchRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn fork_thread(
        &self,
        request: ForkThreadRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn fork_team_member(
        &self,
        request: ForkThreadRequest,
        member: crate::TeamMemberFork,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn create_side_chat(
        &self,
        request: CreateSideChatRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn fork_session(
        &self,
        request: ForkThreadRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn move_thread_to_session(
        &self,
        thread_id: &ThreadId,
        source: &SessionId,
        destination: &SessionId,
        command_id: CommandId,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn change_session_directory<Prepare, Activate>(
        &self,
        session_id: &SessionId,
        root: Option<&std::path::Path>,
        command_id: CommandId,
        prepare: impl FnMut(&ThreadId, Option<&SessionExecutionTarget>) -> Prepare + Send,
        activate: impl FnMut(&ThreadId, u64) -> Activate + Send,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send
    where
        Prepare: Future<Output = Result<(), CoreError>> + Send,
        Activate: Future<Output = Result<(), CoreError>> + Send;
    fn fork_comparison(
        &self,
        request: ForkThreadRequest,
        comparison: crate::ComparisonFork,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn replace_thread(
        &self,
        request: ReplaceThreadRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn rewind_thread(
        &self,
        request: RewindThreadRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    /// Finds a previously created rewind branch without provisioning a worktree.
    fn read_rewound_thread(
        &self,
        request: &RewindThreadRequest,
    ) -> impl std::future::Future<Output = Result<Option<ThreadView>, CoreError>> + Send;
    fn restore_message(
        &self,
        request: RestoreMessageRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn move_thread_history(
        &self,
        request: crate::MoveThreadHistoryRequest,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn thread_history_state(
        &self,
        thread_id: &ThreadId,
    ) -> impl std::future::Future<Output = Result<ash_protocol::ThreadHistoryState, CoreError>> + Send;
    fn message_checkpoints(
        &self,
        thread_id: &ThreadId,
    ) -> impl std::future::Future<Output = Result<Vec<MessageCheckpoint>, CoreError>> + Send;
    fn submit_turn(
        &self,
        thread_id: &ThreadId,
        request: SubmitTurnRequest,
    ) -> impl std::future::Future<Output = Result<TurnReceipt, CoreError>> + Send;
    fn submit_tool(
        &self,
        thread_id: &ThreadId,
        request: SubmitToolRequest,
    ) -> impl std::future::Future<Output = Result<TurnReceipt, CoreError>> + Send;
    fn submit_shell(
        &self,
        thread_id: &ThreadId,
        request: SubmitShellRequest,
    ) -> impl std::future::Future<Output = Result<TurnReceipt, CoreError>> + Send;
    fn compact_thread(
        &self,
        thread_id: &ThreadId,
        request: CompactThreadRequest,
    ) -> impl std::future::Future<Output = Result<TurnReceipt, CoreError>> + Send;
    /// Reads the existing result for matching input without dispatching execution.
    /// `None` is not permission to dispatch; callers still submit through the complete operation.
    fn replay_turn(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        command: SubmittedCommand<'_>,
    ) -> impl std::future::Future<Output = Result<Option<TurnReceipt>, CoreError>> + Send;
    /// Checks durable acceptance for queue coordination, independently of execution success.
    fn observe_turn_command(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        command: TurnCommandIntent<'_>,
    ) -> impl std::future::Future<Output = Result<TurnCommandObservation, CoreError>> + Send;
    fn accepted_turn(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
    ) -> impl std::future::Future<Output = Result<Option<TurnId>, CoreError>> + Send;
    fn steer_turn(
        &self,
        thread_id: &ThreadId,
        request: SteerTurnRequest,
    ) -> impl std::future::Future<Output = Result<TurnReceipt, CoreError>> + Send;
    /// Returns only an already delivered steer with the same target and input.
    fn replay_steer(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        turn_id: &TurnId,
        input: &[UserInput],
    ) -> impl std::future::Future<Output = Result<Option<TurnReceipt>, CoreError>> + Send;
    fn interrupt_turn(
        &self,
        thread_id: &ThreadId,
        request: InterruptTurnRequest,
    ) -> impl std::future::Future<Output = Result<u64, CoreError>> + Send;
    fn resolve_interaction(
        &self,
        thread_id: &ThreadId,
        request: ResolveTurnInteractionRequest,
    ) -> impl std::future::Future<Output = Result<u64, CoreError>> + Send;
    /// Returns the committed sequence for an exact retry, or a command conflict for changed input.
    /// This lookup grants no permission to resolve an outstanding interaction.
    fn replay_interaction_resolution(
        &self,
        thread_id: &ThreadId,
        request: &ResolveTurnInteractionRequest,
    ) -> impl std::future::Future<Output = Result<Option<u64>, CoreError>> + Send;
    fn replay_advisor_configuration(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        selection: &ash_protocol::AdvisorSelection,
    ) -> impl std::future::Future<Output = Result<Option<u64>, CoreError>> + Send;
    /// Updates the title through the Thread journal; manual names supersede automatic suggestions.
    fn rename_thread(
        &self,
        thread_id: &ThreadId,
        command_id: CommandId,
        title: String,
        source: ash_protocol::ThreadTitleSource,
    ) -> impl std::future::Future<Output = Result<u64, CoreError>> + Send;
    fn configure_advisor(
        &self,
        thread_id: &ThreadId,
        command_id: CommandId,
        expected_sequence: SequenceExpectation,
        selection: ash_protocol::AdvisorSelection,
    ) -> impl std::future::Future<Output = Result<u64, CoreError>> + Send;
    fn set_goal(
        &self,
        thread_id: &ThreadId,
        request: SetGoalRequest,
    ) -> impl std::future::Future<Output = Result<SetGoalResult, CoreError>> + Send;
    fn clear_goal(
        &self,
        thread_id: &ThreadId,
    ) -> impl std::future::Future<Output = Result<bool, CoreError>> + Send;
    fn archive_session(
        &self,
        session_id: &SessionId,
        command_id: &CommandId,
        reason: ThreadArchiveReason,
    ) -> impl std::future::Future<Output = Result<(), CoreError>> + Send;
    fn archive_thread(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
        command_id: &CommandId,
    ) -> impl std::future::Future<Output = Result<(), CoreError>> + Send;
    fn restore_session(
        &self,
        session_id: &SessionId,
    ) -> impl std::future::Future<Output = Result<ThreadView, CoreError>> + Send;
    fn delete_session_threads(
        &self,
        session_id: &SessionId,
    ) -> impl std::future::Future<Output = Result<Vec<ThreadId>, CoreError>> + Send;
    fn thread_updates_after(
        &self,
        thread_id: &ThreadId,
        after_sequence: u64,
    ) -> impl std::future::Future<Output = Result<Vec<ThreadUpdateEnvelope>, CoreError>> + Send;
    fn has_active_turns(&self) -> Result<bool, CoreError>;
    fn cancel_interaction(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request_id: &RequestId,
        reason: InteractionCancelReason,
    ) -> impl std::future::Future<Output = Result<(), CoreError>> + Send;
    fn tool_profile(&self) -> Result<ToolProfileSnapshot, CoreError>;
    /// Returns the catalog from which a newly resolved Agent role can select tools.
    fn agent_tool_catalog(&self) -> AgentToolCatalog;
    /// Resolves a product selection against this environment's complete tool catalog.
    fn resolve_tool_scope(&self, scope: &ToolScope) -> Result<Vec<ToolName>, CoreError>;
    fn recover_agents(&self) -> impl std::future::Future<Output = Result<usize, CoreError>> + Send;
    fn recover_tools(&self) -> impl std::future::Future<Output = Result<usize, CoreError>> + Send;
    fn recover_extensions(
        &self,
    ) -> impl std::future::Future<Output = Result<usize, CoreError>> + Send;
}

/// Applies a host-observed deadline against the current durable interaction.
/// The host owns its timer and connection subscription; Core validates identity, cancels the wait
/// and records terminal failure. `None` means the request is no longer pending or has not expired.
pub trait InteractionLifecycle: Send + Sync {
    fn expire_interaction(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request_id: &RequestId,
        now_unix_ms: u64,
    ) -> impl std::future::Future<Output = Result<Option<Vec<ThreadUpdateEnvelope>>, CoreError>> + Send;
}

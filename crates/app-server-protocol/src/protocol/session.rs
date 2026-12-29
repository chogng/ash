use crate::JsonSchema;
use crate::TS;
use crate::protocol::common::CommandId;
use crate::protocol::common::RequestId;
use crate::protocol::common::SessionId;
use crate::protocol::common::ThreadId;
use crate::protocol::common::TurnId;
use crate::protocol::turn::InputItem;
use crate::protocol::turn::TurnInteractionResolveResult;
use crate::protocol::turn::TurnInterruptResult;
use crate::protocol::turn::TurnStartResult;
use ash_protocol::AgentResponse;
use ash_protocol::AgentTreeProjection;
use ash_protocol::CommandInterpretation;
use ash_protocol::ItemId;
use ash_protocol::ReviewTarget;
use ash_protocol::Session;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::Thread;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolMode;
use ash_thread_transcript::ThreadTranscriptSnapshot;
use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;

/// Selects an Agent and the immutable source history for an isolated comparison fork.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ComparisonForkParams {
    #[ts(type = "number")]
    pub source_sequence: u64,
    pub agent: ash_protocol::AgentRoleSelection,
    pub branch_name: String,
}

/// Selects an admitted runtime Provider, never an executable supplied by the client.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionRuntimeParams {
    pub operation_id: String,
    pub provider_id: String,
    pub request: ash_protocol::SessionRuntimeRequest,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionRuntimeCancelParams {
    pub operation_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionCreateParams {
    pub access: ash_protocol::SessionAccess,
    /// Reuse an existing Agent identity in a new task; omission allocates a new identity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub agent_id: Option<ash_protocol::AgentId>,
    #[serde(default)]
    pub agent: ash_protocol::AgentRoleSelection,
    pub command_id: CommandId,
    /// Provision the root for a first request. Acceptance publishes it in the Session catalog.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(as = "Option<bool>", optional)]
    pub defer_catalog: bool,
    /// An empty title lets the first user message supply a preview and an automatic title.
    pub title: String,
    /// Null creates a Session without a selected execution directory.
    #[serde(deserialize_with = "deserialize_execution_target")]
    pub execution_target: Option<SessionExecutionTarget>,
    /// Creates the new session's linked worktree on a new local Git branch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub branch_name: Option<String>,
    /// Pins the linked worktree to a remote ref instead of the current checkout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub worktree_start: Option<SessionWorktreeStart>,
    /// Environment overrides supplied by the user for processes in this Session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub environment_variables: Option<SessionEnvironmentVariables>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionWorktreeStart {
    pub remote: String,
    pub remote_identity: String,
    pub reference: String,
    pub commit: String,
}

#[derive(Clone, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(transparent)]
pub struct SessionEnvironmentVariables(pub std::collections::BTreeMap<String, String>);

impl std::fmt::Debug for SessionEnvironmentVariables {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("SessionEnvironmentVariables([REDACTED])")
    }
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionEnvironmentProfileReadParams {
    pub environment_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionEnvironmentProfileReadResult {
    pub variables: Option<SessionEnvironmentVariables>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionEnvironmentProfileSaveParams {
    pub environment_id: String,
    pub variables: SessionEnvironmentVariables,
}

fn deserialize_execution_target<'de, D>(
    deserializer: D,
) -> Result<Option<SessionExecutionTarget>, D::Error>
where
    D: Deserializer<'de>,
{
    Option::deserialize(deserializer)
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionReadParams {
    pub session_id: SessionId,
}

/// Per-Thread cursors preserve local ordering without inventing a global Session sequence.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionTraceReadParams {
    pub session_id: SessionId,
    #[serde(default)]
    #[ts(type = "Record<string, number>")]
    pub after: std::collections::BTreeMap<ThreadId, u64>,
    pub limit: u32,
}

/// The versioned rollout artifact retains the original durable envelopes and history prefixes.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionTraceReadResult {
    pub trace: serde_json::Value,
    #[ts(type = "Record<string, number>")]
    pub cursors: std::collections::BTreeMap<ThreadId, u64>,
    pub has_more: bool,
}

/// Diagnostic order is independent from durable Thread cursors. Recording is local and opt-in.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionTraceDiagnosticsReadParams {
    pub session_id: SessionId,
    #[serde(default)]
    #[ts(type = "number")]
    pub after: u64,
    pub limit: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionTraceDiagnosticsReadResult {
    pub diagnostics: serde_json::Value,
    #[ts(type = "number")]
    pub cursor: u64,
    pub has_more: bool,
}

/// Payload identities must belong to this Session and capture; filesystem paths are never accepted.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionTracePayloadReadParams {
    pub session_id: SessionId,
    pub capture_id: String,
    pub payload_id: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionTracePayloadReadResult {
    pub payload: serde_json::Value,
}

/// Derived navigation is rebuilt only when requested, outside incremental history reads.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionTraceGraphReadResult {
    pub graph: serde_json::Value,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionCatalogReadResult {
    pub session: Option<Session>,
    /// Recent confirmed stops on this host for the Session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub resource_stops: Option<Vec<SessionResourceStop>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionSubscribeParams {
    pub session_id: SessionId,
    /// Send only the latest N Turns per Thread and updates committed after that snapshot.
    /// Omission includes the full Thread and replays its updates from the beginning.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub thread_turn_limit: Option<u32>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionUnsubscribeParams {
    pub session_id: SessionId,
}

/// Memory observed when the host stopped a command. Never includes command text.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionResourceStop {
    pub thread_id: ThreadId,
    #[ts(type = "number")]
    pub stopped_at_unix_ms: u64,
    pub lifted: bool,
    pub used_gb: u32,
    pub installed_gb: u32,
}

/// Non-durable invalidation for a Session.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionChanged {
    pub session_id: SessionId,
    pub agent_tree_changed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub resource_stops: Option<Vec<SessionResourceStop>>,
}

/// Notification that one Session and all of its Threads were permanently removed.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionDeleted {
    pub session_id: SessionId,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum RewriteCommandInterpretation {
    Product,
    Literal,
    /// Reuse the source Turn's accepted command semantics.
    Accepted,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionStartTurnParams {
    /// Literal messages do not enter Code's product-command interpretation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub command_interpretation: Option<CommandInterpretation>,
    /// Pins the editor used to capture this submission; a changed selection rejects admission.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub ide_window_id: Option<String>,
    pub thread_id: ThreadId,
    #[ts(type = "number")]
    pub expected_sequence: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub approval_mode: Option<ash_protocol::ApprovalMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub model: Option<ash_protocol::ModelRef>,
    /// Applies only to the accepted Turn; it does not update user model configuration.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    /// Mutually exclusive with an explicit model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model_routing: Option<ash_protocol::ModelRoutingMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub tool_mode: Option<ToolMode>,
    #[schemars(length(min = 1))]
    pub input: Vec<InputItem>,
}

/// Submits a read-only follow-up without advancing its parent conversation.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InlineQuestionParams {
    pub parent_thread_id: ThreadId,
    pub source_turn_id: TurnId,
    /// Continues a specific displayed follow-up when older clients created more than one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub follow_up_thread_id: Option<ThreadId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub selection: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub approval_mode: Option<ash_protocol::ApprovalMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model: Option<ash_protocol::ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model_routing: Option<ash_protocol::ModelRoutingMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    #[schemars(length(min = 1))]
    pub input: Vec<InputItem>,
}

/// Delivery was withdrawn from this client. The durable interaction remains pending.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentRequestWithdrawn {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    pub request_id: RequestId,
}

/// A temporary activity label, independent of the session mutation queue.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActivityTitleParams {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    #[schemars(length(min = 1, max = 3))]
    pub tool_item_ids: Vec<ItemId>,
    #[schemars(length(min = 1, max = 40))]
    pub locale: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ActivityTitleResult {
    pub active: String,
    pub completed: String,
}

/// A typed request routed through one `session_id` grouping boundary.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SessionRequest {
    /// Confirms the receiving client has subscribed and mounted this conversation.
    ReadyConversationHandoff {
        thread_id: ThreadId,
        handoff_id: String,
    },
    /// Reports one product surface displaying the Thread. Null releases the surface.
    SetRecapPresence {
        thread_id: ThreadId,
        #[schemars(length(min = 1, max = 80))]
        surface: String,
        focused: Option<bool>,
    },
    /// Allow higher memory usage after a confirmed stop in this Session.
    AllowHighMemory {
        thread_id: ThreadId,
        #[ts(type = "number")]
        stopped_at_unix_ms: u64,
    },
    GenerateRecap {
        thread_id: ThreadId,
    },
    RenameSession {
        title: String,
    },
    RenameThread {
        thread_id: ThreadId,
        title: String,
        #[serde(default)]
        source: ash_protocol::ThreadTitleSource,
    },
    Archive,
    /// Archives one secondary Thread without ending the Session or releasing its workspace.
    ArchiveThread {
        thread_id: ThreadId,
    },
    /// Archives the Session and keeps its worktrees out of automatic cleanup while archived.
    ArchiveProjectMember,
    Restore,
    Delete,
    Stop,
    CreateThread {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        agent_id: Option<ash_protocol::AgentId>,
        title: String,
    },
    ReplaceThread {
        source_thread_id: ThreadId,
        title: String,
    },
    RestoreMessage {
        thread_id: ThreadId,
        item_id: ash_protocol::ItemId,
        boundary: ash_protocol::MessageBoundary,
        /// Branch the transcript at this message while keeping the source's live files.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[ts(as = "Option<bool>", optional)]
        history_only: bool,
        title: String,
    },
    MoveThreadHistory {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        direction: ash_protocol::HistoryDirection,
    },
    MoveThreadToSession {
        thread_id: ThreadId,
        destination_session_id: SessionId,
    },
    ChangeDirectory {
        root: std::path::PathBuf,
        /// Directory shown when the user opened the picker. Older callers omit it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        expected_root: Option<std::path::PathBuf>,
    },
    /// Binds a directory only if the Session still has no execution target.
    BindDirectory {
        root: std::path::PathBuf,
    },
    ClearDirectory,
    /// Copies the selected Thread history into an independent Session without subscribing to it.
    ForkSession {
        parent_thread_id: ThreadId,
        title: String,
    },
    ForkComparison {
        parent_thread_id: ThreadId,
        title: String,
        comparison: ComparisonForkParams,
    },
    ForkThread {
        parent_thread_id: ThreadId,
        title: String,
    },
    /// Invokes a project Team member in a separate Thread in this Session.
    ForkProjectBot {
        parent_thread_id: ThreadId,
        project_id: ash_protocol::ProjectId,
        member_id: ash_protocol::AgentId,
        #[ts(type = "number")]
        source_sequence: u64,
        title: String,
    },
    CreateSideChat {
        parent_thread_id: ThreadId,
        source_turn_id: TurnId,
        title: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        presentation: Option<ash_protocol::SideChatPresentation>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        selection: Option<String>,
    },
    AskInline(InlineQuestionParams),
    RewindThread {
        parent_thread_id: ThreadId,
        before_turn_id: TurnId,
        title: String,
    },
    RewriteThread {
        parent_thread_id: ThreadId,
        before_turn_id: TurnId,
        title: String,
        /// When omitted, the server uses the session's default command interpretation.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        command_interpretation: Option<RewriteCommandInterpretation>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        tool_mode: Option<ToolMode>,
        #[schemars(length(min = 1))]
        input: Vec<InputItem>,
    },
    StartTurn(SessionStartTurnParams),
    StartReview {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        target: ReviewTarget,
    },
    StartShellTurn {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        #[serde(default)]
        approval_mode: ash_protocol::ApprovalMode,
        command: String,
        working_directory: String,
    },
    ConfigureAdvisor {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        selection: ash_protocol::AdvisorSelection,
    },
    ConsultAdvisor {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        question: String,
    },
    CompactContext {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        retention_prompt: Option<String>,
    },
    SteerTurn {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        turn_id: TurnId,
        #[schemars(length(min = 1))]
        input: Vec<InputItem>,
    },
    InterruptTurn {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        turn_id: TurnId,
    },
    CancelUserInput {
        thread_id: ThreadId,
        turn_id: TurnId,
        request_id: RequestId,
    },
    ResolveInteraction {
        thread_id: ThreadId,
        #[ts(type = "number")]
        expected_sequence: u64,
        turn_id: TurnId,
        request_id: RequestId,
        response: AgentResponse,
    },
}

/// A request associated with one Session tree.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionRequestParams {
    pub command_id: CommandId,
    pub session_id: SessionId,
    pub request: SessionRequest,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionThreadReadParams {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history: Option<ThreadSnapshotHistory>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MessageCheckpointsParams {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct MessageCheckpointsResult {
    pub checkpoints: Vec<ash_protocol::MessageCheckpoint>,
}

/// Maximum Turn count accepted by one bounded Thread snapshot request.
pub const MAX_THREAD_SNAPSHOT_TURNS: u32 = 100_000;

/// Selects how much durable Turn history is included in a Thread snapshot.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ThreadSnapshotHistory {
    Latest {
        turn_limit: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        preview_tool_results: Option<bool>,
    },
    /// Selects a bounded page of Turns older than the supplied durable Turn identity.
    ///
    /// The returned Thread sequence still describes the aggregate at read time. It does not mean
    /// that the older page contains or confirms every Turn represented by that sequence.
    Before {
        turn_id: TurnId,
        turn_limit: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        preview_tool_results: Option<bool>,
    },
}

/// Describes whether a bounded Thread snapshot has older durable Turns available.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ThreadHistoryBoundary {
    pub has_older_turns: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub oldest_turn_id: Option<TurnId>,
    /// Items whose text was shortened in both copies of the history projection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tool_result_previews: Option<Vec<ToolResultPreview>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ToolResultPreview {
    pub turn_id: TurnId,
    pub item_id: ItemId,
    pub item_ordinal: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ToolResultTextReadParams {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub source: ToolResultPreview,
    /// UTF-8 byte offset in the displayed text. Zero starts at the beginning.
    #[ts(type = "number")]
    pub offset: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ToolResultTextReadResult {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable, type = "number")]
    pub next_offset: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionThreadSubscribeParams {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    #[ts(type = "number")]
    pub after_sequence: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history: Option<ThreadSnapshotHistory>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionThreadUnsubscribeParams {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionResult {
    /// Acknowledges that the execution host persisted the requested overrides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub environment_applied: Option<bool>,
    /// Recent confirmed stops on this host for the Session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub resource_stops: Option<Vec<SessionResourceStop>>,
    /// Confirms the requested pinned worktree was applied.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub worktree_start_applied: Option<bool>,
    pub session: Session,
    pub agent_tree: AgentTreeProjection,
}

/// Consecutive local midnights, including the exclusive end. Calendar days may span DST.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionUsageParams {
    #[schemars(length(min = 2, max = 367))]
    #[ts(type = "number[]")]
    pub day_boundaries_unix_ms: Vec<u64>,
}

/// Per-model groups for each requested day. Days without invocations have an empty list.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionUsageResult {
    pub days: Vec<Vec<ash_protocol::ModelUsageGroup>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionUsageBySessionResult {
    pub sessions: Vec<ash_protocol::ModelSessionUsage>,
    pub can_clear: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionUsageClearResult {
    #[ts(type = "number")]
    pub removed_calls: u64,
}

/// Omitted or null inclusions are unrestricted; an empty list matches nothing.
/// Results retain catalog order. Exclusions win over inclusions.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionListParams {
    /// A bounded catalog search over titles and persisted user messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 1, max = 256))]
    #[ts(optional = nullable)]
    pub search: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(length(max = 100))]
    #[ts(optional = nullable)]
    pub included_session_ids: Option<Vec<SessionId>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(length(max = 100))]
    #[ts(optional = nullable)]
    pub excluded_session_ids: Option<Vec<SessionId>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub archived: Option<bool>,
    /// Request a recent-first catalog page. Incompatible with explicit identity lists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub page: Option<SessionCatalogPageParams>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionCatalogPageParams {
    #[schemars(range(min = 1, max = 100))]
    pub limit: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub after: Option<ash_protocol::SessionCatalogCursor>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionListResult {
    pub sessions: Vec<Session>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub next_cursor: Option<ash_protocol::SessionCatalogCursor>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
/// A child Thread snapshot and its committed gap carried by the Session subscription.
pub struct SessionThreadProjection {
    pub thread: Thread,
    /// Effective directory of this Thread, independent of the Session's creation directory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub directory: Option<ash_protocol::SessionExecutionTarget>,
    pub transcript: ThreadTranscriptSnapshot,
    pub updates: Vec<ThreadUpdateEnvelope>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
/// The Session tree view returned to product hosts.
pub struct SessionSubscribeResult {
    pub session: Session,
    pub thread_projections: Vec<SessionThreadProjection>,
    pub agent_tree: AgentTreeProjection,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionThreadResult {
    pub session: Session,
    pub thread_id: ThreadId,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionRewriteResult {
    pub session: Session,
    pub thread_id: ThreadId,
    pub turn: TurnStartResult,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionThreadReadResult {
    pub thread: Thread,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub directory: Option<ash_protocol::SessionExecutionTarget>,
    pub transcript: ThreadTranscriptSnapshot,
    /// Present whenever the request selected bounded history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history: Option<ThreadHistoryBoundary>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SessionThreadSubscribeResult {
    pub thread: Thread,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub directory: Option<ash_protocol::SessionExecutionTarget>,
    pub transcript: ThreadTranscriptSnapshot,
    pub updates: Vec<ThreadUpdateEnvelope>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history: Option<ThreadHistoryBoundary>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AdvisorConfigureResult {
    #[ts(type = "number")]
    pub sequence: u64,
}

/// Typed result returned by the Session request endpoint.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum SessionRequestResult {
    ConversationHandoffReady,
    RecapPresenceUpdated,
    Recap(String),
    Session(SessionResult),
    Deleted(SessionId),
    Thread(SessionThreadResult),
    Rewrite(SessionRewriteResult),
    Turn(TurnStartResult),
    TurnSteer(crate::protocol::turn::TurnSteerResult),
    TurnInterrupt(TurnInterruptResult),
    AdvisorConfigured(AdvisorConfigureResult),
    Interaction(TurnInteractionResolveResult),
}

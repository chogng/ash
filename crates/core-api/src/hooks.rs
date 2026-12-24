use crate::CoreError;
use ash_async_utils::CancellationToken;
use ash_protocol::HookEvent;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ToolCallId;
use ash_protocol::TurnId;

/// One configured Hook process crossing its execution boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HookExecutionEvent {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    pub hook_id: String,
    pub dir: std::path::PathBuf,
}

/// Keeps an admitted write active through completion, including cancellation or unwinding.
pub trait HookExecutionGuard: Send {}

/// Host observer for assigning Hook process writes to the matching Turn.
#[async_trait::async_trait]
pub trait HookExecutionObserver: Send + Sync {
    async fn will_execute(
        &self,
        _: &HookExecutionEvent,
    ) -> Result<Option<Box<dyn HookExecutionGuard>>, CoreError> {
        Ok(None)
    }

    async fn did_finish(&self, _: &HookExecutionEvent) {}
}

pub struct NoHookExecutionObserver;

impl HookExecutionObserver for NoHookExecutionObserver {}

/// Canonical request evaluated before a Tool crosses its execution boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BeforeToolHookRequest {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    pub tool_call_id: ToolCallId,
    pub tool_name: String,
    pub tool_input: serde_json::Value,
}

/// Decision produced by configured Hooks before Tool execution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BeforeToolHookDecision {
    Continue,
    Deny { reason: String },
}

/// Identity available when a lifecycle event is emitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum HookEventScope {
    User,
    Session {
        session_id: SessionId,
    },
    Turn {
        session_id: SessionId,
        thread_id: ThreadId,
        turn_id: TurnId,
    },
}

/// Optional process evidence. Hosts retain it only under their diagnostic recording policy.
#[derive(Clone, Debug)]
pub struct HookRunEvidence {
    pub program: String,
    pub arguments: Vec<String>,
    pub directory: std::path::PathBuf,
    pub input: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
}

/// A recorded Hook start. Dropping the completion without a result closes it as cancelled.
#[async_trait::async_trait]
pub trait HookRunCompletion: Send {
    async fn finish(
        self: Box<Self>,
        run: ash_protocol::HookRunRecord,
        evidence: HookRunEvidence,
    ) -> Result<(), CoreError>;
}

/// Commits the start before execution. Operations without a durable history return no completion.
#[async_trait::async_trait]
pub trait HookRunObserver: Send + Sync {
    async fn start(
        self: std::sync::Arc<Self>,
        scope: HookEventScope,
        run: ash_protocol::HookRunRecord,
    ) -> Result<Option<Box<dyn HookRunCompletion>>, CoreError>;
}

/// One Ash lifecycle event emitted by the owner of the corresponding state transition.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HookEventRequest {
    pub event: HookEvent,
    pub scope: HookEventScope,
    pub subject: Option<String>,
    pub tool_name: Option<String>,
}

/// Decision from a Hook that runs before its event's operation completes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum HookEventDecision {
    Continue,
    Deny { reason: String },
}

/// Canonical request observed after a Tool result has been committed.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AfterToolHookRequest {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    pub tool_call_id: ToolCallId,
    pub tool_name: String,
    pub outcome: ToolExecutionOutcome,
}

/// Terminal Tool outcome exposed to an `afterTool` Hook without raw provider output.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolExecutionOutcome {
    Succeeded,
    Failed,
}

/// Canonical request observed after durable Turn completion.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TurnCompletedHookRequest {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
}

/// Executes Hook work at Core-owned safe-points.
///
/// Implementations must resolve configuration from an immutable runtime snapshot, preserve Hook
/// identity and event ordering, enforce policy before process start, bound input and output, and
/// observe the supplied cancellation token. A `before_tool` denial is returned as a typed decision
/// so Core can persist model-visible Tool feedback without turning it into a failed Turn.
#[async_trait::async_trait]
pub trait HookService: Send + Sync {
    /// Whether an event currently has any enabled declaration.
    fn has_enabled_event(&self, event: HookEvent) -> bool;

    async fn event(
        &self,
        request: &HookEventRequest,
        cancellation: &CancellationToken,
    ) -> Result<HookEventDecision, CoreError>;

    async fn before_tool(
        &self,
        request: &BeforeToolHookRequest,
        cancellation: &CancellationToken,
    ) -> Result<BeforeToolHookDecision, CoreError>;

    async fn after_tool(
        &self,
        request: &AfterToolHookRequest,
        cancellation: &CancellationToken,
    ) -> Result<(), CoreError>;

    /// Runs best-effort work after the durable completion commit.
    ///
    /// Callers must not reopen or rewrite the completed Turn when this method fails.
    async fn turn_completed(
        &self,
        request: &TurnCompletedHookRequest,
        cancellation: &CancellationToken,
    ) -> Result<(), CoreError>;
}

//! Agent operation and host contracts, independent of the Core implementation.

#![deny(private_bounds, private_interfaces, unreachable_pub)]

mod browser;
mod checkpoint;
mod commands;
mod diagnostics;
mod error;
mod hooks;
mod model;
mod policy;
mod runtime;
mod thread;
mod turn_execution_activity;
mod turn_execution_observer;
mod view;
mod worktree;

pub use ash_thread_store::ThreadTranscriptMetadata;
pub use browser::BrowserAction;
pub use browser::BrowserActionResult;
pub use browser::BrowserCanvasDefinition;
pub use browser::BrowserCanvasDefinitionId;
pub use browser::BrowserCanvasPresentation;
pub use browser::BrowserCapability;
pub use browser::BrowserCdpOperation;
pub use browser::BrowserElementTarget;
pub use browser::BrowserError;
pub use browser::BrowserMediaResource;
pub use browser::BrowserObservation;
pub use browser::BrowserObserveRequest;
pub use browser::BrowserTargetId;
pub use browser::BrowserTextInputTarget;
pub use browser::CreateBrowserTargetRequest;
pub use browser::CreateBrowserTargetResult;
pub use checkpoint::CheckpointCapture;
pub use checkpoint::MessageCheckpointSource;
pub use checkpoint::WorkspaceRestoration;
pub use commands::ComparisonFork;
pub use commands::CreateBranchRequest;
pub use commands::CreateSideChatRequest;
pub use commands::ForkThreadRequest;
pub use commands::InterruptTurnRequest;
pub use commands::MoveThreadHistoryRequest;
pub use commands::ReplaceThreadRequest;
pub use commands::ResolveTurnInteractionRequest;
pub use commands::RestoreMessageRequest;
pub use commands::RewindThreadRequest;
pub use commands::SequenceExpectation;
pub use commands::SetGoalRequest;
pub use commands::SetGoalResult;
pub use commands::ShellTurnInvocation;
pub use commands::StartThreadRequest;
pub use commands::SteerTurnRequest;
pub use commands::TeamMemberFork;
pub use diagnostics::ExecutionDiagnostics;
pub use diagnostics::InferenceContext;
pub use diagnostics::InferencePurpose;
pub use diagnostics::ModelAttemptObserver;
pub use diagnostics::ModelInvocationReceipt;
pub use error::CoreError;
pub use error::WorktreeSetupFailure;
pub use hooks::AfterToolHookRequest;
pub use hooks::BeforeToolHookDecision;
pub use hooks::BeforeToolHookRequest;
pub use hooks::HookEventDecision;
pub use hooks::HookEventRequest;
pub use hooks::HookEventScope;
pub use hooks::HookExecutionEvent;
pub use hooks::HookExecutionObserver;
pub use hooks::HookRunEvidence;
pub use hooks::HookRunObserver;
pub use hooks::HookService;
pub use hooks::NoHookExecutionObserver;
pub use hooks::ToolExecutionOutcome;
pub use hooks::TurnCompletedHookRequest;
pub use model::MeasurementFuture;
pub use model::ModelFuture;
pub use model::ModelSelection;
pub use model::ModelService;
pub use model::ModelStreamSink;
pub use policy::ActionPolicyContext;
pub use policy::ActionPolicyService;
pub use policy::ApprovalRecordEffect;
pub use policy::PolicyFuture;
pub use policy::ReviewEnvironmentService;
pub use runtime::AgentRuntime;
pub use runtime::AgentToolCatalog;
pub use runtime::CommandAcceptance;
pub use runtime::CompactThreadRequest;
pub use runtime::ContextInspection;
pub use runtime::ContextInspectionRequest;
pub use runtime::ContextInspectionScope;
pub use runtime::InteractionLifecycle;
pub use runtime::SubmitShellRequest;
pub use runtime::SubmitToolRequest;
pub use runtime::SubmitTurnRequest;
pub use runtime::SubmittedCommand;
pub use runtime::TurnCommandIntent;
pub use runtime::TurnCommandObservation;
pub use runtime::TurnCommandTarget;
pub use runtime::TurnReceipt;
pub use thread::LeaseGuard;
pub use thread::ThreadUpdateSink;
pub use thread::WriterLease;
pub use turn_execution_activity::TurnExecutionActivity;
pub use turn_execution_observer::TurnExecutionFinished;
pub use turn_execution_observer::TurnExecutionKind;
pub use turn_execution_observer::TurnExecutionObserver;
pub use turn_execution_observer::TurnExecutionStarted;
pub use turn_execution_observer::TurnExecutionTerminalState;
pub use turn_execution_observer::TurnToolExecutionFinished;
pub use turn_execution_observer::TurnToolExecutionStarted;
pub use view::SessionHistoryView;
pub use view::SessionThreadHistoryView;
pub use view::SessionView;
pub use view::ThreadView;
pub use view::TurnView;
pub use worktree::ThreadWorktreeBinder;
pub use worktree::ThreadWorktreeBindingRequest;
pub use worktree::WorktreeStart;

/// Let Tokio move other tasks off this worker while a borrowed synchronous
/// host callback runs. Legacy callers outside the worker pool run inline.
pub fn run_sync_callback<T>(operation: impl FnOnce() -> T) -> T {
    if tokio::runtime::Handle::try_current()
        .is_ok_and(|handle| handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread)
    {
        tokio::task::block_in_place(operation)
    } else {
        operation()
    }
}

/// Isolate owned work against synchronous storage and model providers.
/// Outside Tokio the synchronous compatibility entry point runs inline.
pub async fn run_blocking_task<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, CoreError> + Send + 'static,
) -> Result<T, CoreError> {
    if tokio::runtime::Handle::try_current().is_ok() {
        tokio::task::spawn_blocking(operation)
            .await
            .map_err(|error| CoreError::Execution(error.to_string()))?
    } else {
        operation()
    }
}

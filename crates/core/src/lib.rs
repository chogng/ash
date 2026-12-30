//! Ash's Agent lifecycle, Turn execution, context assembly, and outbound service ports.

mod activity_title;
mod advisor_model_invoker;
mod approval_request;
mod attachment_model_service;
mod attachment_preparation;
mod browser;
mod canonical_json;
mod code_mode_controls;
mod context;
mod context_manager;
mod diagnostic_model;
mod history;
mod hooks;
mod lightweight_model;
mod message_checkpoint;
mod model_tool_catalog;
mod multi_agent;
mod runtime;
mod services;
mod state;
#[cfg(test)]
mod test_image;
#[cfg(any(test, feature = "test-support"))]
pub mod test_support;
mod thread_controller;
mod thread_recap;
mod thread_reducer;
mod thread_title;
mod thread_view;
mod thread_worktree;
mod tool_execution_facts;
mod tool_failure_streak;
mod tool_profile;
mod turn;
mod turn_execution_observer;

pub use activity_title::ActivityTitle;
pub use activity_title::PreparedActivityTitle;
pub use advisor_model_invoker::AdvisorModelInvoker;
pub use advisor_model_invoker::AdvisorModelRequest;
pub use advisor_model_invoker::AdvisorModelResponse;
pub use approval_request::durable_approval_request;
pub use ash_prompts::PromptArtifact;
pub use code_mode_controls::control_definitions as code_mode_control_definitions;
pub use context::CompactionUsageRecorder;
pub(crate) use context::ContextAssembler;
pub use context::ContextBudget;
pub use context::ContextCompactionLimit;
pub use context::ContextCompactionRequest;
pub use context::ContextCompactionResult;
pub use context::ContextCompactionService;
pub use context::ContextTokenCount;
pub use context::ContextTokenMeasurementCapability;
pub use context::ContextTokenMeasurementOutcome;
pub use context::HarnessContext;
pub use context::HarnessContextProvider;
pub use context::HarnessContextRequest;
pub use context::HarnessContextScope;
pub use context::HarnessInstructions;
pub use context::ResolvedContextBudget;
pub use hooks::NoHooks;
pub use lightweight_model::LightweightModelService;
pub use model_tool_catalog::ModelToolCatalogSnapshot;
pub use model_tool_catalog::ToolActivationResult;
pub use multi_agent::AgentCommandDisposition;
pub use multi_agent::AgentTreeLimits;
pub use multi_agent::AgentTurnSubmission;
pub use multi_agent::CompleteDelegationRequest;
pub use multi_agent::DeliveredAgentMessage;
pub use multi_agent::JoinAgentsRequest;
pub use multi_agent::JoinedAgents;
pub use multi_agent::MultiAgentCoordinator;
pub use multi_agent::SendAgentMessageRequest;
pub use multi_agent::SpawnAgentRequest;
pub use multi_agent::SpawnedAgent;
pub use multi_agent::project_agent_tree;
pub use runtime::Runtime;
pub use services::AnswerAudit;
pub use services::AnswerCorrection;
pub use services::AnswerReview;
pub use services::AuditImage;
pub use services::AuditVerdict;
pub use services::AutoReviewedToolGrant;
pub use services::ContextEvidence;
pub use services::ContextSource;
pub use services::ContextSourceRequest;
pub use services::ExecPolicyToolGrant;
pub use services::NoThreadUpdates;
pub use services::NoTools;
pub use services::OneTimeToolGrant;
pub use services::PermissionBypassToolGrant;
pub use services::ToolAuthorization;
pub use services::ToolInteractionFuture;
pub use services::ToolInteractionService;
pub use services::ToolOutputSink;
pub use services::ToolReviewPreview;
pub use services::ToolService;
pub use services::ToolServiceFuture;
pub use services::ToolUserInputOutcome;
pub use state::ItemStatus;
pub use state::ToolCallStatus;
pub use thread_controller::CancelTurnInteractionRequest;
pub use thread_controller::CancelledTurnInteraction;
pub use thread_controller::CompletedTurn;
pub use thread_controller::CreateAgentThreadRequest;
pub use thread_controller::CreateForkedThreadRequest;
pub use thread_controller::CreateRewoundThreadRequest;
pub use thread_controller::CreateThreadRequest;
pub use thread_controller::InMemoryThreadStore;
pub use thread_controller::InterruptTurnDisposition;
pub use thread_controller::InterruptTurnResult;
pub use thread_controller::RecordToolCallRequest;
pub use thread_controller::RecordToolResultRequest;
pub use thread_controller::RecordVoiceTranscriptRequest;
pub use thread_controller::RecordVoiceTranscriptResult;
pub use thread_controller::RecordedToolCall;
pub use thread_controller::RecordedToolResult;
pub use thread_controller::RequestTurnInteraction;
pub use thread_controller::RequestedTurnInteraction;
pub use thread_controller::ResolveTurnInteractionDisposition;
pub use thread_controller::ResolveTurnInteractionResult;
pub use thread_controller::StartContextCompactionRequest;
pub use thread_controller::StartGoalTurnRequest;
pub use thread_controller::StartShellTurnRequest;
pub use thread_controller::StartToolTurnRequest;
pub use thread_controller::StartTurnDisposition;
pub use thread_controller::StartTurnRequest;
pub use thread_controller::StartTurnResult;
pub use thread_controller::SteerTurnDisposition;
pub use thread_controller::SteerTurnResult;
pub use thread_controller::ThreadController;
pub use thread_controller::ThreadExecutionContext;
pub use thread_controller::ToolCallOutput;
pub use thread_controller::TurnProfile;
pub use thread_controller::UpdatePlanDisposition;
pub use thread_controller::UpdatePlanResult;
pub use thread_recap::ThreadRecapRequest;
pub use thread_reducer::DelegationSnapshot;
pub use thread_reducer::ResolvedTurnInteraction;
pub use thread_reducer::ThreadCommandResult;
pub use thread_reducer::ThreadCommandSnapshot;
pub use thread_reducer::ThreadSnapshot;
pub use thread_reducer::ToolExecutionStartSnapshot;
pub use thread_reducer::TurnSnapshot;
pub use thread_reducer::reduce_thread_event;
pub use thread_title::ThreadTitleRequest;
pub use thread_worktree::NoThreadWorktreeBinder;
pub use tool_execution_facts::ToolExecutionFacts;
pub use tool_execution_facts::ToolExecutionIdentity;
pub use turn::TurnExecutionBackend;
pub use turn::TurnExecutionOutcome;
pub use turn::TurnExecutor;
pub use turn_execution_observer::NoTurnExecutionObserver;

#[cfg(test)]
pub(crate) fn test_turn_instructions() -> ash_protocol::TurnInstructions {
    ash_protocol::TurnInstructions::new(
        "core-tests",
        "test/base-instructions",
        "test-v1",
        "test instructions",
    )
    .expect("static test Turn instructions are valid")
}
pub use ash_protocol::ProcessExecutionOutput;
pub use ash_protocol::ProcessExitStatus;
pub use ash_protocol::SandboxDenialOutput;
pub use ash_protocol::ToolExecutionOutput;
pub use ash_protocol::ToolReplaySafety;
pub use ash_protocol::TurnStatus;
pub use ash_thread_store::AppendBatchResult;
pub use ash_thread_store::ThreadEventBatch;
pub use ash_thread_store::ThreadEventPrecondition;
pub use ash_thread_store::ThreadStore;
pub use ash_thread_store::ThreadStoreError;
pub use ash_thread_store::validate_append_batch;

#[cfg(test)]
#[path = "thread_controller_tests.rs"]
mod tests;
pub use browser::UnsupportedBrowserCapability;

mod turn_policy;
pub use context::TimeContextProvider;
pub use turn_policy::TurnActionPolicy;
pub use turn_policy::decide_turn_action;

#[cfg(test)]
#[path = "time_context_tests.rs"]
mod time_context_tests;

pub use context::HarnessInstruction;
pub use context::InstructionActivation;
pub use context::InstructionScope;

use ash_utils_image::PromptImageDetailLimits;
use core_api::ActionPolicyService;
use core_api::AfterToolHookRequest;
use core_api::BeforeToolHookDecision;
use core_api::BeforeToolHookRequest;
use core_api::CheckpointCapture;
use core_api::CoreError;
use core_api::HookService;
use core_api::LeaseGuard;
use core_api::MessageCheckpointSource;
use core_api::ModelSelection;
use core_api::ModelService;
use core_api::ModelStreamSink;
use core_api::ThreadUpdateSink;
use core_api::ThreadWorktreeBinder;
use core_api::ThreadWorktreeBindingRequest;
use core_api::ToolExecutionOutcome;
use core_api::TurnCompletedHookRequest;
use core_api::TurnExecutionFinished;
use core_api::TurnExecutionKind;
use core_api::TurnExecutionObserver;
use core_api::TurnExecutionStarted;
use core_api::TurnExecutionTerminalState;
use core_api::TurnToolExecutionFinished;
use core_api::TurnToolExecutionStarted;
use core_api::WriterLease;

pub(crate) use core_api::CreateBranchRequest;
pub(crate) use core_api::ForkThreadRequest;
pub(crate) use core_api::InterruptTurnRequest;
pub(crate) use core_api::ReplaceThreadRequest;
pub(crate) use core_api::ResolveTurnInteractionRequest;
pub(crate) use core_api::RestoreMessageRequest;
pub(crate) use core_api::RewindThreadRequest;
pub(crate) use core_api::SequenceExpectation;
pub(crate) use core_api::SetGoalRequest;
pub(crate) use core_api::SetGoalResult;
pub(crate) use core_api::ShellTurnInvocation;
pub(crate) use core_api::StartThreadRequest;
pub(crate) use core_api::SteerTurnRequest;

pub use turn_policy::ApprovalReviewerFactory;

mod model_usage;

#[deny(dead_code)]
mod tool_descriptions {
    include!(concat!(env!("OUT_DIR"), "/tool_descriptions.rs"));
}

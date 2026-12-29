use crate::{EnvironmentId, ToolBinding, ToolCallId, ToolDefinition, ToolOperationId, ToolOutput};
use ash_async_utils::CancellationToken;
use ash_protocol::SandboxDenialOutput;
use ash_protocol::TurnId;
use ash_sandboxing::SandboxPolicy;
use ash_sandboxing::SandboxScope;
use serde_json::Value;
use std::future::Future;
use std::path::Path;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

type InputFuture = Pin<Box<dyn Future<Output = Result<(), String>> + Send>>;

#[derive(Clone)]
struct TurnInput(Arc<dyn Fn() -> InputFuture + Send + Sync>);

impl std::fmt::Debug for TurnInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("TurnInput")
    }
}

/// Controls whether an executor enters the initial model tool set, deferred search, or neither.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolExposure {
    Direct,
    Deferred,
    DirectModelOnly,
    Hidden,
}

/// Canonical payload shapes accepted by a fully materialized host tool invocation.
#[derive(Clone, Debug, PartialEq)]
pub enum ToolPayload {
    FunctionArguments(Value),
    FreeformInput(String),
}

/// The host environment selected for one invocation without exposing a raw capability map.
#[derive(Clone, Debug)]
pub struct ToolExecutionContext {
    environment_id: EnvironmentId,
    cancellation: CancellationToken,
    authority: ToolRuntimeAuthority,
    session_id: Option<ash_protocol::SessionId>,
    thread_id: Option<ash_protocol::ThreadId>,
    process_timeout: Option<std::time::Duration>,
    execution_dir: Option<PathBuf>,
    sandbox_scope: Option<SandboxScope>,
    directory_authorizations: Vec<ash_file_access::Authorization>,
    network_policy: Option<network_proxy::NetworkPolicyHandle>,
    input: Option<TurnInput>,
}

/// Exact runtime boundary selected by policy for one materialized tool invocation.
///
/// Hosts must create a fresh value for each Tool Call. Executors that start subprocesses must
/// translate `Sandboxed` into platform enforcement and must not infer unrestricted execution from
/// an allow-list or approval result.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ToolRuntimeAuthority {
    Sandboxed(SandboxPolicy),
    Unrestricted,
}

impl ToolExecutionContext {
    pub fn new(
        environment_id: EnvironmentId,
        cancellation: CancellationToken,
        authority: ToolRuntimeAuthority,
    ) -> Self {
        Self {
            environment_id,
            cancellation,
            authority,
            session_id: None,
            thread_id: None,
            process_timeout: None,
            execution_dir: None,
            sandbox_scope: None,
            directory_authorizations: Vec::new(),
            network_policy: None,
            input: None,
        }
    }

    /// Bind a lazy, call-scoped wakeup without granting access to the conversation.
    pub fn with_turn_input(
        mut self,
        wait: impl Fn() -> InputFuture + Send + Sync + 'static,
    ) -> Self {
        self.input = Some(TurnInput(Arc::new(wait)));
        self
    }

    pub async fn wait_for_turn_input(&self) -> Result<(), String> {
        match &self.input {
            Some(input) => (input.0)().await,
            None => std::future::pending().await,
        }
    }

    /// Exact proofs from the host preparation boundary, shared with document IO and revocation.
    pub fn with_directory_authorizations(
        mut self,
        authorizations: Vec<ash_file_access::Authorization>,
    ) -> Self {
        self.directory_authorizations = authorizations;
        self
    }

    /// A host-selected bound for this process only. The model cannot set it in tool arguments.
    pub fn with_process_timeout(mut self, timeout: std::time::Duration) -> Self {
        self.process_timeout = Some(timeout);
        self
    }

    pub fn process_timeout(&self) -> Option<std::time::Duration> {
        self.process_timeout
    }

    pub fn directory_authorizations(&self) -> &[ash_file_access::Authorization] {
        &self.directory_authorizations
    }

    pub fn with_session_id(mut self, session_id: ash_protocol::SessionId) -> Self {
        self.session_id = Some(session_id);
        self
    }

    /// Binds the durable Thread identity selected by the host, never model arguments.
    pub fn with_thread_id(mut self, thread_id: ash_protocol::ThreadId) -> Self {
        self.thread_id = Some(thread_id);
        self
    }

    pub fn thread_id(&self) -> Option<&ash_protocol::ThreadId> {
        self.thread_id.as_ref()
    }

    /// Binds one host-selected directory to this exact invocation.
    pub fn with_execution_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.execution_dir = Some(dir.into());
        self
    }

    /// Binds host-owned directory visibility to this exact invocation.
    pub fn with_sandbox_scope(mut self, scope: SandboxScope) -> Self {
        self.sandbox_scope = Some(scope);
        self
    }

    pub fn with_network_policy(mut self, policy: network_proxy::NetworkPolicyHandle) -> Self {
        self.network_policy = Some(policy);
        self
    }

    pub fn network_policy(&self) -> Option<&network_proxy::NetworkPolicyHandle> {
        self.network_policy.as_ref()
    }

    pub fn session_id(&self) -> Option<&ash_protocol::SessionId> {
        self.session_id.as_ref()
    }

    pub fn execution_dir(&self) -> Option<&Path> {
        self.execution_dir.as_deref()
    }

    pub fn environment_id(&self) -> &EnvironmentId {
        &self.environment_id
    }

    pub fn cancellation(&self) -> &CancellationToken {
        &self.cancellation
    }

    pub fn authority(&self) -> ToolRuntimeAuthority {
        self.authority
    }

    pub fn sandbox_scope(&self) -> Option<&SandboxScope> {
        self.sandbox_scope.as_ref()
    }
}

/// A model call resolved to its frozen binding, execution identity, and selected environment.
#[derive(Clone, Debug)]
pub struct ToolInvocation {
    operation_id: ToolOperationId,
    call_id: ToolCallId,
    turn_id: TurnId,
    binding: ToolBinding,
    payload: ToolPayload,
    context: ToolExecutionContext,
}

impl ToolInvocation {
    pub fn new(
        operation_id: ToolOperationId,
        call_id: ToolCallId,
        turn_id: TurnId,
        binding: ToolBinding,
        payload: ToolPayload,
        context: ToolExecutionContext,
    ) -> Self {
        Self {
            operation_id,
            call_id,
            turn_id,
            binding,
            payload,
            context,
        }
    }

    pub fn operation_id(&self) -> &ToolOperationId {
        &self.operation_id
    }

    pub fn call_id(&self) -> &ToolCallId {
        &self.call_id
    }

    pub fn turn_id(&self) -> &TurnId {
        &self.turn_id
    }

    pub fn binding(&self) -> &ToolBinding {
        &self.binding
    }

    pub fn payload(&self) -> &ToolPayload {
        &self.payload
    }

    pub fn context(&self) -> &ToolExecutionContext {
        &self.context
    }
}

/// A failure that proves the tool operation did not begin outside the host.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolStartFailure {
    message: String,
}

impl ToolStartFailure {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

/// An outcome where an external side effect may have begun but no trustworthy result is available.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ToolUncertainOutcome {
    message: String,
}

impl ToolUncertainOutcome {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}

/// The source-neutral terminal state reported by a tool executor.
///
/// `SandboxDenied` preserves the protocol-owned process result for Core review. Executors must
/// use it only when their selected platform backend recognized enforcement, and may mark it
/// `SafeToRetry` only when the requested action never began.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ToolExecutionOutcome {
    Returned(ToolOutput),
    NotStarted(ToolStartFailure),
    SandboxDenied(SandboxDenialOutput),
    OutcomeUncertain(ToolUncertainOutcome),
}

/// Future returned by a tool executor after a fully materialized invocation.
pub type ToolExecutionFuture<'a> = Pin<Box<dyn Future<Output = ToolExecutionOutcome> + Send + 'a>>;

/// Executes one fully materialized host tool invocation.
///
/// Implementations must execute only the supplied binding and payload, use only capabilities
/// selected by the host environment, preserve call and operation identity, and never mutate
/// Thread state. Cancellation, deadlines, and durable outcome handling are layered by the Core
/// service that calls the executor.
pub trait ToolExecutor: Send + Sync {
    /// Returns immutable metadata captured when the host builds a registry snapshot.
    fn definition(&self) -> ToolDefinition;

    /// Semantic capability supplied by the executor owner, independent of source and exposure.
    fn category(&self) -> Option<ash_protocol::ToolCategory> {
        None
    }

    /// Product-authored reusable membership, supplied by the executable contribution owner.
    fn tool_set(&self) -> Option<&'static str> {
        None
    }

    /// Declares how a call appears in a transcript, independently of authorization policy.
    fn activity(&self, _call: &ash_protocol::ToolCall) -> Option<ash_protocol::ToolActivity> {
        None
    }

    /// Declares how the host initially exposes this executor to a model.
    fn exposure(&self) -> crate::ToolExposure {
        crate::ToolExposure::Direct
    }

    /// Executes exactly one invocation without directly committing durable state.
    fn execute(&self, invocation: ToolInvocation) -> ToolExecutionFuture<'_>;
}

#[cfg(test)]
#[path = "execution_tests.rs"]
mod tests;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::FileWriteReview;
use ash_action_policy::ToolCallScope;
use ash_async_utils::CancellationToken;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_file_access::Authorization;
use ash_protocol::ActionDigest;
use ash_protocol::ContentPart;
use ash_protocol::ReviewEvidence;
use ash_protocol::ToolCall;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolOutputStream;
use ash_protocol::TurnId;
use ash_sandboxing::SandboxScope;
use ash_tools::DEFAULT_TOOL_OUTPUT_MAX_BYTES;
use ash_tools::EnvironmentId;
use ash_tools::ToolBinding;
use ash_tools::ToolContent;
use ash_tools::ToolExecutionContext;
use ash_tools::ToolExecutionOutcome;
use ash_tools::ToolExecutor;
use ash_tools::ToolOperationId;
use ash_tools::ToolOutput;
use ash_tools::ToolOutputStatus;
use ash_tools::ToolOutputTruncationPolicy;
use ash_tools::ToolPayload;
use ash_tools::ToolRuntimeAuthority;
use core_api::CoreError;

/// Materializes the security review owned by one executable tool contribution.
///
/// Implementations must resolve every security-relevant field before returning and must not
/// perform the requested side effect. The executor receives authority only after Core reviews the
/// returned action.
pub(crate) trait ToolExecutorReviewer: Send + Sync {
    fn prepare(&self, call: &ToolCall) -> Result<PreparedToolExecution, CoreError>;

    /// A profile permission can be withdrawn while an already prepared call waits for approval.
    fn validate_authorization(&self, _: &ToolCall, _: &ToolAuthorization) -> Result<(), CoreError> {
        Ok(())
    }

    fn prepare_with_facts(
        &self,
        call: &ToolCall,
        _: &ToolExecutionFacts,
    ) -> Result<PreparedToolExecution, CoreError> {
        self.prepare(call)
    }

    fn evidence(&self, _: &ToolCall) -> Result<Vec<ReviewEvidence>, CoreError> {
        Ok(Vec::new())
    }
}

/// Frozen review and payload produced before Core selects execution authority.
pub(crate) struct PreparedToolExecution {
    review: ActionReviewRequest,
    payload: ToolPayload,
    dir_authorizations: Vec<Authorization>,
    execution_dir: Option<PathBuf>,
    // The reviewed binary must remain installed through approval and process exit.
    executable_lease: Option<Arc<ash_package_store::PackageLease>>,
    sandbox_scope: Option<SandboxScope>,
}

impl PreparedToolExecution {
    pub(crate) fn new(review: ActionReviewRequest, payload: ToolPayload) -> Self {
        Self {
            review,
            payload,
            dir_authorizations: Vec::new(),
            execution_dir: None,
            executable_lease: None,
            sandbox_scope: None,
        }
    }

    pub(crate) fn with_executable_lease(
        mut self,
        lease: Option<ash_package_store::PackageLease>,
    ) -> Self {
        self.executable_lease = lease.map(Arc::new);
        self
    }

    pub(crate) fn with_dir_authorization(mut self, authorization: Authorization) -> Self {
        self.dir_authorizations.push(authorization);
        self
    }

    pub(crate) fn with_execution_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.execution_dir = Some(dir.into());
        self
    }

    pub(crate) fn with_sandbox_scope(mut self, scope: SandboxScope) -> Self {
        self.sandbox_scope = Some(scope);
        self
    }
}

pub(crate) struct ToolExecutorRuntime {
    executor: Arc<dyn ToolExecutor>,
    environment_id: EnvironmentId,
    reviewer: Arc<dyn ToolExecutorReviewer>,
    prepared: Mutex<BTreeMap<ToolCallScope, PreparedToolExecution>>,
}

impl ToolExecutorRuntime {
    pub(crate) fn new(
        executor: Arc<dyn ToolExecutor>,
        environment_id: EnvironmentId,
        reviewer: Arc<dyn ToolExecutorReviewer>,
    ) -> Self {
        Self {
            executor,
            environment_id,
            reviewer,
            prepared: Mutex::new(BTreeMap::new()),
        }
    }

    pub(crate) fn executor(&self) -> &dyn ToolExecutor {
        self.executor.as_ref()
    }

    pub(crate) fn prepare(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        Ok(self.reviewer.prepare(call)?.review)
    }

    pub(crate) fn prepare_with_facts(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
    ) -> Result<ActionReviewRequest, CoreError> {
        let prepared = self.reviewer.prepare_with_facts(call, facts)?;
        let Some(identity) = facts.execution_identity() else {
            return Ok(prepared.review);
        };
        let scope = ToolCallScope {
            thread_id: identity.thread_id().clone(),
            turn_id: identity.turn_id().clone(),
            call_id: call.id.clone(),
        };
        Ok(self.store_prepared(scope, prepared))
    }

    fn store_prepared(
        &self,
        scope: ToolCallScope,
        prepared: PreparedToolExecution,
    ) -> ActionReviewRequest {
        let review = prepared.review.clone();
        self.prepared
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(scope, prepared);
        review
    }

    pub(crate) fn finish_call(&self, scope: &ToolCallScope) {
        self.prepared
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(scope);
    }

    pub(crate) fn finish_turn(&self, thread_id: &ash_protocol::ThreadId, turn_id: &TurnId) {
        self.prepared
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|scope, _| &scope.thread_id != thread_id || &scope.turn_id != turn_id);
    }

    pub(crate) fn evidence(&self, call: &ToolCall) -> Result<Vec<ReviewEvidence>, CoreError> {
        self.reviewer.evidence(call)
    }

    pub(crate) fn execute(
        &self,
        binding: &ToolBinding,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let identity = facts.execution_identity().ok_or_else(|| {
            CoreError::Execution(
                "ToolExecutor invocation requires durable Thread/Turn execution facts".into(),
            )
        })?;
        ash_async_utils::block_on(self.execute_for_turn(
            binding,
            call,
            authorization,
            cancellation,
            identity.session_id(),
            identity.thread_id(),
            identity.turn_id(),
            facts.reviewed_action(),
            None,
            sink,
        ))
    }

    pub(crate) async fn execute_with_interactions(
        &self,
        binding: &ToolBinding,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        interactions: Arc<dyn ash_core::ToolInteractionService>,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let identity = facts.execution_identity().ok_or_else(|| {
            CoreError::Execution("ToolExecutor requires durable execution identity".into())
        })?;
        self.execute_for_turn(
            binding,
            call,
            authorization,
            cancellation,
            identity.session_id(),
            identity.thread_id(),
            identity.turn_id(),
            facts.reviewed_action(),
            Some(interactions),
            sink,
        )
        .await
    }

    async fn execute_for_turn(
        &self,
        binding: &ToolBinding,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
        turn_id: &TurnId,
        admitted: Option<(&ActionDigest, Option<&FileWriteReview>)>,
        interactions: Option<Arc<dyn ash_core::ToolInteractionService>>,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let scope = ToolCallScope {
            thread_id: thread_id.clone(),
            turn_id: turn_id.clone(),
            call_id: call.id.clone(),
        };
        let operation_id = ToolOperationId::new(format!("{turn_id}:{}", call.id))
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        let (review, payload, dir_authorizations, execution_dir, sandbox_scope, executable_lease) = {
            let prepared = self
                .prepared
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let prepared = prepared.get(&scope).ok_or_else(|| {
                CoreError::Execution(format!(
                    "ToolExecutor call {} has no frozen prepared payload",
                    call.id
                ))
            })?;
            (
                prepared.review.clone(),
                prepared.payload.clone(),
                prepared.dir_authorizations.clone(),
                prepared.execution_dir.clone(),
                prepared.sandbox_scope.clone(),
                prepared.executable_lease.clone(),
            )
        };
        let matches = admitted.map_or_else(
            || review.file_write().is_none() && review.shell().is_none(),
            |(digest, write)| digest == review.action().digest() && write == review.file_write(),
        );
        if !matches {
            return Err(CoreError::Policy(
                "prepared tool payload does not match the reviewed action".into(),
            ));
        }
        for authorization in &dir_authorizations {
            if authorization.dir().env() != &self.environment_id {
                self.finish_call(&scope);
                return Err(CoreError::Execution(format!(
                    "directory authorization belongs to environment {}, but the tool runs in {}",
                    authorization.dir().env(),
                    self.environment_id
                )));
            }
            if let Err(error) = authorization.ensure_active() {
                self.finish_call(&scope);
                return Err(CoreError::Execution(error.to_string()));
            }
        }
        if let Some(execution_dir) = &execution_dir
            && !dir_authorizations.iter().any(|authorization| {
                authorization.dir().canonical_path() == execution_dir
                    || authorization.dir().requested_path() == execution_dir
            })
        {
            self.finish_call(&scope);
            return Err(CoreError::Execution(
                "host-selected execution directory has no matching authorization".into(),
            ));
        }
        let process_policy = match (review.action().kind(), review.sandbox()) {
            (
                ash_protocol::ActionKind::LocalProcess(_),
                ash_action_policy::SandboxCompatibility::Supported(policy),
            ) => Some(*policy),
            _ => None,
        };
        let mut authority = if let Some(policy) = process_policy {
            // Shell turns and composed command sessions must apply the same directory
            // ceilings and platform launch policy after Core grants the reviewed action.
            match crate::local_tools::local_command_authority(
                authorization,
                policy,
                sandbox_scope.as_ref(),
            )? {
                exec_server::execution::CommandExecutionAuthority::Sandboxed(policy) => {
                    ToolRuntimeAuthority::Sandboxed(policy)
                }
                exec_server::execution::CommandExecutionAuthority::Unrestricted => {
                    ToolRuntimeAuthority::Unrestricted
                }
            }
        } else {
            let mut authority = match authorization {
                ToolAuthorization::Sandboxed(policy) => ToolRuntimeAuthority::Sandboxed(*policy),
                ToolAuthorization::UnsandboxedGrant { .. }
                | ToolAuthorization::ExecPolicyGranted(_)
                | ToolAuthorization::AutoReviewed(_)
                | ToolAuthorization::PermissionBypassed(_)
                | ToolAuthorization::ApprovedOnce(_) => ToolRuntimeAuthority::Unrestricted,
            };
            if let Some(scope) = sandbox_scope
                .as_ref()
                .filter(|scope| scope.policy_ceiling().is_some())
            {
                let requested = match authority {
                    ToolRuntimeAuthority::Sandboxed(policy) => policy,
                    ToolRuntimeAuthority::Unrestricted => ash_sandboxing::SandboxPolicy::new(
                        ash_sandboxing::FileSystemAccess::FullAccess,
                        ash_sandboxing::NetworkAccess::Allowed,
                    ),
                };
                authority = ToolRuntimeAuthority::Sandboxed(scope.constrain_policy(requested));
            }
            authority
        };
        let managed = matches!(review.sandbox(), ash_action_policy::SandboxCompatibility::Supported(policy) if policy.network() == ash_sandboxing::NetworkAccess::Managed);
        if managed && authority == ToolRuntimeAuthority::Unrestricted {
            authority = ToolRuntimeAuthority::Sandboxed(ash_sandboxing::SandboxPolicy::new(
                ash_sandboxing::FileSystemAccess::FullAccess,
                ash_sandboxing::NetworkAccess::Managed,
            ));
        }
        let mut context =
            ToolExecutionContext::new(self.environment_id.clone(), cancellation.clone(), authority)
                .with_session_id(session_id.clone())
                .with_thread_id(thread_id.clone())
                .with_directory_authorizations(dir_authorizations);
        if managed {
            let interactions = interactions.ok_or_else(|| {
                self.finish_call(&scope);
                CoreError::Policy(
                    "managed networking requires Core's live approval authority".into(),
                )
            })?;
            context = context
                .with_network_policy(crate::network_policy::for_execution(review, interactions));
        }
        // Cold loading the leased scientific libraries can exceed the normal 30 s
        // budget on macOS. The regular cancellation and sandbox still apply.
        if executable_lease.is_some() {
            context = context.with_process_timeout(std::time::Duration::from_secs(180));
        }
        if let Some(execution_dir) = execution_dir {
            context = context.with_execution_dir(execution_dir);
        }
        if let Some(scope) = sandbox_scope {
            context = context.with_sandbox_scope(scope);
        }
        let invocation = ash_tools::ToolInvocation::new(
            operation_id,
            call.id.clone(),
            turn_id.clone(),
            binding.clone(),
            payload,
            context,
        );
        if let Err(error) = self.reviewer.validate_authorization(call, authorization) {
            self.finish_call(&scope);
            return Err(error);
        }
        // Some legacy executors do synchronous setup while creating their future.
        let execution = core_api::run_sync_callback(|| self.executor.execute(invocation));
        let outcome = execution.await;
        let output = match outcome {
            ToolExecutionOutcome::SandboxDenied(denial)
                if matches!(authority, ToolRuntimeAuthority::Sandboxed(_))
                    && !matches!(authorization, ToolAuthorization::Sandboxed(_)) =>
            {
                // The launch still needed isolation after approval or bypass. A new
                // outside-sandbox approval cannot change that launch requirement.
                Ok(ToolExecutionOutput::Failure(denial.reason().to_owned()))
            }
            outcome => protocol_execution_output(outcome, sink),
        };
        if !matches!(&output, Ok(ToolExecutionOutput::SandboxDenied(_))) {
            self.finish_call(&scope);
        }
        output
    }
}

#[cfg(test)]
#[path = "executor_tests.rs"]
mod tests;

#[cfg(test)]
pub(crate) use tests::assert_managed_sandbox_execution;

#[cfg(all(test, unix))]
pub(crate) use tests::prepared_shell_parts;

fn protocol_execution_output(
    outcome: ToolExecutionOutcome,
    sink: &mut dyn ToolOutputSink,
) -> Result<ToolExecutionOutput, CoreError> {
    match outcome {
        ToolExecutionOutcome::Returned(output) => returned_output(output, sink),
        ToolExecutionOutcome::NotStarted(failure) => {
            Ok(ToolExecutionOutput::Failure(failure.message().to_owned()))
        }
        ToolExecutionOutcome::SandboxDenied(denial) => {
            Ok(ToolExecutionOutput::SandboxDenied(denial))
        }
        ToolExecutionOutcome::OutcomeUncertain(uncertain) => Ok(
            ToolExecutionOutput::OutcomeUnknown(uncertain.message().to_owned()),
        ),
    }
}

fn returned_output(
    output: ToolOutput,
    sink: &mut dyn ToolOutputSink,
) -> Result<ToolExecutionOutput, CoreError> {
    returned_output_with_policy(
        output,
        sink,
        ToolOutputTruncationPolicy::Bytes(DEFAULT_TOOL_OUTPUT_MAX_BYTES),
    )
}

fn returned_output_with_policy(
    output: ToolOutput,
    sink: &mut dyn ToolOutputSink,
    policy: ToolOutputTruncationPolicy,
) -> Result<ToolExecutionOutput, CoreError> {
    let output = output.truncate_text(policy);
    let content = output
        .content()
        .iter()
        .map(|content| match content {
            ToolContent::Artifact(artifact) => Ok(ContentPart::Artifact {
                artifact: artifact.clone(),
            }),
            ToolContent::Text(text) => {
                // Reviewed results are disclosed through the exact interaction, not the
                // ordinary output stream before the user has made that decision.
                if output.result_confirmation().is_none() {
                    sink.emit(ToolOutputStream::Stdout, text.clone())?;
                }
                Ok(ContentPart::Text(text.clone()))
            }
            ToolContent::Audio { url } => Ok(ContentPart::AudioUrl { url: url.clone() }),
            ToolContent::Image { url, detail } => Ok(ContentPart::ImageUrl {
                url: url.clone(),
                detail: *detail,
            }),
        })
        .collect::<Result<Vec<_>, CoreError>>()?;
    if let Some(reason) = output.result_confirmation() {
        return Ok(ToolExecutionOutput::NeedsResultConfirmation(
            ash_protocol::ToolResultReview {
                reason: reason.to_owned(),
                content,
                is_error: output.status() == ToolOutputStatus::Error,
            },
        ));
    }
    Ok(match output.status() {
        ToolOutputStatus::Success => ToolExecutionOutput::SuccessContent(content),
        ToolOutputStatus::Error => ToolExecutionOutput::FailureContent(content),
    })
}

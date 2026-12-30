use super::policy_feedback::denied_feedback;
use super::policy_feedback::safer_action_feedback;
use super::review_context::attach_review_context;
use super::tool_scheduler::BatchSlot;
use crate::ActionPolicyService;
use crate::AutoReviewedToolGrant;
use crate::CoreError;
use crate::ExecPolicyToolGrant;
use crate::PermissionBypassToolGrant;
use crate::RecordToolResultRequest;
use crate::RequestTurnInteraction;
use crate::SandboxDenialOutput;
use crate::ThreadController;
use crate::ThreadSnapshot;
use crate::ThreadUpdateSink;
use crate::ToolAuthorization;
use crate::ToolCallOutput;
use crate::ToolExecutionFacts;
use crate::ToolExecutionOutput;
use crate::ToolInteractionService;
use crate::ToolOutputSink;
use crate::ToolReplaySafety;
use crate::ToolService;
use crate::ToolUserInputOutcome;
use crate::TurnExecutionObserver;
use crate::TurnSnapshot;
use crate::TurnToolExecutionFinished;
use crate::TurnToolExecutionStarted;
use crate::approval_request::durable_sandbox_escalation_approval_request;
use crate::thread_controller::RecordToolExecutionEscalation;
use crate::thread_controller::RecordToolExecutionStart;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationToken;
use ash_protocol::AgentRequest;
use ash_protocol::AgentResponse;
use ash_protocol::ApprovalMode;
use ash_protocol::CapabilityKind;
use ash_protocol::ItemId;
use ash_protocol::RequestUserInput;
use ash_protocol::ReviewEvidenceKind;
use ash_protocol::SandboxDenialEvidence;
use ash_protocol::StreamCursor;
use ash_protocol::StreamInstanceId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadUpdate;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallBinding;
use ash_protocol::ToolCallId;
use ash_protocol::ToolExecutionAuthority;
use ash_protocol::ToolExecutionAuthority::Sandboxed;
use ash_protocol::ToolOutputStream;
use ash_protocol::TurnId;
use ash_turn_milestones::ToolTimingGuard;
use ash_turn_milestones::TurnMilestones;
use ash_utils_critical_path::CriticalPath;
use std::sync::Arc;

const MAX_DENIAL_REASON_CHARS: usize = 500;
const MAX_DENIAL_OUTPUT_CHARS: usize = 2_000;

pub(super) enum ToolExecutionCompletion {
    Complete,
    PolicyRejected,
    WaitingForApproval,
}

pub(super) enum ToolTiming {
    Disabled,
    Direct(Arc<TurnMilestones>, Arc<ToolTimingGuard>),
    #[cfg(feature = "code-mode")]
    Nested(CriticalPath),
}

impl ToolTiming {
    pub(super) fn path(&self) -> Option<&CriticalPath> {
        match self {
            Self::Disabled => None,
            Self::Direct(_, call) => Some(call.path()),
            #[cfg(feature = "code-mode")]
            Self::Nested(path) => Some(path),
        }
    }
}

pub(super) struct ToolExecutionContext<'a> {
    slot: Option<Arc<BatchSlot>>,
    session_id: &'a ash_protocol::SessionId,
    thread_id: &'a ThreadId,
    turn_id: &'a TurnId,
    item_id: &'a ItemId,
    pub(super) binding: Option<&'a ToolCallBinding>,
    pub(super) timing: &'a ToolTiming,
    review_sequence: u64,
    frozen_policy_revision: &'a str,
    approval_mode: ApprovalMode,
    cancellation: &'a CancellationToken,
}

impl<'a> ToolExecutionContext<'a> {
    fn policy_context(&self) -> core_api::ActionPolicyContext<'a> {
        core_api::ActionPolicyContext {
            session: self.session_id,
            thread: self.thread_id,
            turn: self.turn_id,
        }
    }

    pub(super) fn new(
        snapshot: &'a ThreadSnapshot,
        turn: &'a TurnSnapshot,
        item_id: &'a ItemId,
        binding: Option<&'a ToolCallBinding>,
        frozen_policy_revision: &'a str,
        cancellation: &'a CancellationToken,
        timing: &'a ToolTiming,
        slot: Option<Arc<BatchSlot>>,
    ) -> Self {
        Self {
            slot,
            session_id: &snapshot.session_id,
            thread_id: &snapshot.thread_id,
            turn_id: &turn.turn_id,
            item_id,
            binding,
            timing,
            review_sequence: snapshot.sequence,
            frozen_policy_revision,
            approval_mode: turn.approval_mode,
            cancellation,
        }
    }

    pub(super) async fn wait_for_commit(&self) -> Result<(), CoreError> {
        if let Some(slot) = &self.slot {
            let ready = std::time::Instant::now();
            slot.wait().await?;
            if let ToolTiming::Direct(_, call) = self.timing {
                call.join_completed_since(ready);
            }
            self.cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        }
        Ok(())
    }

    pub(super) fn thread_id(&self) -> &ThreadId {
        self.thread_id
    }

    pub(super) fn with_policy_revision(mut self, revision: &'a str) -> Self {
        self.frozen_policy_revision = revision;
        self
    }

    pub(super) fn session_id(&self) -> &ash_protocol::SessionId {
        self.session_id
    }

    pub(super) fn turn_id(&self) -> &TurnId {
        self.turn_id
    }

    pub(super) fn item_id(&self) -> &ItemId {
        self.item_id
    }

    pub(super) fn cancellation(&self) -> &CancellationToken {
        self.cancellation
    }
}

enum ToolAttempt {
    Commit {
        output: ToolCallOutput,
        completion: ToolExecutionCompletion,
    },
    WaitingForApproval,
}

pub(super) struct ToolExecutionOrchestrator {
    threads: Arc<ThreadController>,
    tools: Arc<dyn ToolService>,
    policy: Arc<dyn ActionPolicyService>,
    review_environment: Option<Arc<dyn core_api::ReviewEnvironmentService>>,
    updates: Arc<dyn ThreadUpdateSink>,
    execution_observer: Arc<dyn TurnExecutionObserver>,
}

impl ToolExecutionOrchestrator {
    /// Environment sources live outside the Thread journal. A sequence check alone cannot catch
    /// a profile edit or changed deployment configuration while the reviewer was running.
    async fn validate_review_environment(
        &self,
        thread: &ThreadId,
        reviewed: &ActionReviewRequest,
    ) -> Result<(), CoreError> {
        if let Some(environment) = &self.review_environment {
            let current = environment.evidence(thread, reviewed).await?;
            let original = reviewed
                .context()
                .evidence()
                .iter()
                .filter(|entry| {
                    matches!(
                        entry.kind(),
                        ReviewEvidenceKind::EnvironmentFact | ReviewEvidenceKind::EnvironmentTarget
                    )
                })
                .cloned()
                .collect::<Vec<_>>();
            if current != original {
                return Err(CoreError::ReviewContextChanged);
            }
        }
        Ok(())
    }
    pub(super) fn new(
        threads: Arc<ThreadController>,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
        review_environment: Option<Arc<dyn core_api::ReviewEnvironmentService>>,
        updates: Arc<dyn ThreadUpdateSink>,
        execution_observer: Arc<dyn TurnExecutionObserver>,
    ) -> Self {
        Self {
            threads,
            tools,
            policy,
            review_environment,
            updates,
            execution_observer,
        }
    }

    pub(super) async fn execute(
        &self,
        context: &ToolExecutionContext<'_>,
        call: ToolCall,
        reviewed: &ActionReviewRequest,
        authorization: ToolAuthorization,
    ) -> Result<ToolExecutionCompletion, CoreError> {
        self.register_execution(context, &call, reviewed, &authorization)
            .await?;

        if let Err(error) = self
            .execution_observer
            .tool_will_execute(&TurnToolExecutionStarted {
                session_id: context.session_id.clone(),
                thread_id: context.thread_id.clone(),
                turn_id: context.turn_id.clone(),
                tool_call_id: call.id.clone(),
                name: call.name.clone(),
                arguments: call.arguments.clone(),
                write_capable: reviewed
                    .action()
                    .required_capabilities()
                    .iter()
                    .any(|capability| capability.kind() == &CapabilityKind::FileWrite),
            })
            .await
        {
            context.wait_for_commit().await?;
            self.threads
                .record_tool_result(
                    context.thread_id,
                    context.turn_id,
                    RecordToolResultRequest {
                        tool_call_id: call.id,
                        output: ToolCallOutput::Failure(error.to_string()),
                    },
                )
                .await?;
            return Ok(ToolExecutionCompletion::Complete);
        }

        let (output, completion) = match self
            .execute_initial_attempt(context, &call, reviewed, authorization)
            .await
        {
            Ok(ToolAttempt::WaitingForApproval) => {
                return Ok(ToolExecutionCompletion::WaitingForApproval);
            }
            Ok(ToolAttempt::Commit { output, completion }) => (output, completion),
            Err(error @ CoreError::Cancelled(_)) => return Err(error),
            Err(error) => (
                ToolCallOutput::Failure(format!(
                    "tool execution outcome is unknown after execution started: {error}"
                )),
                ToolExecutionCompletion::Complete,
            ),
        };
        self.threads
            .record_tool_result(
                context.thread_id,
                context.turn_id,
                RecordToolResultRequest {
                    tool_call_id: call.id,
                    output,
                },
            )
            .await?;
        Ok(completion)
    }

    /// Executes one Core-owned control Tool while retaining the ordinary durable start/result
    /// boundary. The operation itself runs only after the start fact is committed.
    pub(super) async fn execute_core_control(
        &self,
        context: &ToolExecutionContext<'_>,
        call: ToolCall,
        reviewed: &ActionReviewRequest,
        authorization: ToolAuthorization,
        operation: impl AsyncFnOnce() -> Result<ToolExecutionOutput, CoreError>,
    ) -> Result<ToolExecutionCompletion, CoreError> {
        self.register_execution(context, &call, reviewed, &authorization)
            .await?;
        let result = operation().await;
        let output = match result {
            Ok(output) => output,
            Err(error @ CoreError::Cancelled(_)) => return Err(error),
            Err(error) => ToolExecutionOutput::OutcomeUnknown(format!(
                "Code Mode control failed after execution started: {error}"
            )),
        };
        self.complete_execution_interaction(context, call, output)
            .await
    }

    /// Revalidate authority and persist the start before handing off to a
    /// local handler, a Core control operation, or a dynamic tool owner.
    pub(super) async fn register_execution(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
        reviewed: &ActionReviewRequest,
        authorization: &ToolAuthorization,
    ) -> Result<(), CoreError> {
        if self.policy.revision() != context.frozen_policy_revision {
            return Err(CoreError::Policy(
                "permission policy changed before execution".into(),
            ));
        }
        self.policy.check_approval_mode(context.approval_mode)?;
        crate::turn_policy::wait_for_policy(
            self.policy.validate_execution_async(
                &context.policy_context(),
                reviewed,
                execution_authority(authorization),
                context.cancellation,
            ),
            context.cancellation,
        )
        .await?;
        if matches!(authorization, ToolAuthorization::AutoReviewed(_)) {
            self.validate_review_environment(context.thread_id, reviewed)
                .await?;
        }
        context
            .cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let sequence = {
            let thread = context.thread_id.clone();
            let turn = context.turn_id.clone();
            let token = context.cancellation.clone();
            let record = RecordToolExecutionStart {
                tool_call_id: call.id.clone(),
                action_digest: reviewed.action().digest().as_str().to_owned(),
                policy_revision: reviewed.action_policy_revision().as_str().to_owned(),
                authority: execution_authority(authorization),
                expected_review_sequence: matches!(
                    authorization,
                    ToolAuthorization::AutoReviewed(_)
                )
                .then_some(context.review_sequence),
            };
            let batch = context.slot.as_ref().map(|slot| slot.calls.clone());
            {
                token
                    .check()
                    .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
                self.threads
                    .record_tool_execution_started_in_batch(
                        &thread,
                        &turn,
                        record,
                        batch.as_deref(),
                    )
                    .await
            }
        }?;
        self.publish_execution_start(context.thread_id, sequence)
            .await?;
        Ok(())
    }

    /// Notify readers before entering a potentially silent or blocking tool operation.
    async fn publish_execution_start(
        &self,
        thread_id: &ThreadId,
        sequence: u64,
    ) -> Result<(), CoreError> {
        for update in self
            .threads
            .thread_updates_after(thread_id, sequence - 1)
            .await?
            .into_iter()
            .take_while(|update| update.durable_sequence <= sequence)
        {
            self.updates.publish_committed(update).await;
        }
        Ok(())
    }

    pub(super) async fn complete_execution_interaction(
        &self,
        context: &ToolExecutionContext<'_>,
        call: ToolCall,
        output: ToolExecutionOutput,
    ) -> Result<ToolExecutionCompletion, CoreError> {
        let output = match output {
            ToolExecutionOutput::NeedsResultConfirmation(review) => {
                self.review_result(context, &call, review).await?
            }
            ToolExecutionOutput::Success(text) => ToolCallOutput::Success(text),
            ToolExecutionOutput::Failure(text) => ToolCallOutput::Failure(text),
            ToolExecutionOutput::SuccessContent(content) => ToolCallOutput::SuccessContent(content),
            ToolExecutionOutput::FailureContent(content) => ToolCallOutput::FailureContent(content),
            ToolExecutionOutput::OutcomeUnknown(reason) => ToolCallOutput::Failure(format!(
                "dynamic tool execution outcome is unknown: {reason}"
            )),
            ToolExecutionOutput::SandboxDenied(denial) => ToolCallOutput::Failure(format!(
                "dynamic tool interaction returned an invalid sandbox denial: {}",
                denial.reason()
            )),
        };
        self.threads
            .record_tool_result(
                context.thread_id,
                context.turn_id,
                RecordToolResultRequest {
                    tool_call_id: call.id,
                    output,
                },
            )
            .await?;
        Ok(ToolExecutionCompletion::Complete)
    }

    pub(super) async fn execute_approved_escalation(
        &self,
        context: &ToolExecutionContext<'_>,
        call: ToolCall,
        reviewed: &ActionReviewRequest,
        denial: SandboxDenialOutput,
        authorization: ToolAuthorization,
    ) -> Result<ToolExecutionCompletion, CoreError> {
        if self.policy.revision() != context.frozen_policy_revision {
            return Err(CoreError::Policy(
                "permission policy changed before execution".into(),
            ));
        }
        self.policy.check_approval_mode(context.approval_mode)?;
        crate::turn_policy::wait_for_policy(
            self.policy.validate_execution_async(
                &context.policy_context(),
                reviewed,
                execution_authority(&authorization),
                context.cancellation,
            ),
            context.cancellation,
        )
        .await?;
        context
            .cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        {
            let thread = context.thread_id.clone();
            let turn = context.turn_id.clone();
            let token = context.cancellation.clone();
            let record = RecordToolExecutionEscalation {
                tool_call_id: call.id.clone(),
                action_digest: reviewed.action().digest().as_str().to_owned(),
                policy_revision: reviewed.action_policy_revision().as_str().to_owned(),
                denial,
                authority: execution_authority(&authorization),
                expected_review_sequence: None,
            };

            {
                token
                    .check()
                    .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
                self.threads
                    .record_tool_execution_escalated(&thread, &turn, record)
                    .await
            }
        }?;
        let output = match self
            .execute_service(context, &call, reviewed, &authorization)
            .await
        {
            Ok(ToolExecutionOutput::NeedsResultConfirmation(review)) => {
                self.review_result(context, &call, review).await?
            }
            Ok(ToolExecutionOutput::Success(text)) => ToolCallOutput::Success(text),
            Ok(ToolExecutionOutput::Failure(text)) => ToolCallOutput::Failure(text),
            Ok(ToolExecutionOutput::SuccessContent(content)) => {
                ToolCallOutput::SuccessContent(content)
            }
            Ok(ToolExecutionOutput::FailureContent(content)) => {
                ToolCallOutput::FailureContent(content)
            }
            Ok(ToolExecutionOutput::OutcomeUnknown(reason)) => ToolCallOutput::Failure(format!(
                "approved outside-sandbox retry outcome is unknown: {reason}"
            )),
            Ok(ToolExecutionOutput::SandboxDenied(denial)) => ToolCallOutput::Failure(format!(
                "tool service reported a sandbox denial during an approved outside-sandbox \
                 retry: {}",
                denial.reason()
            )),
            Err(error @ CoreError::Cancelled(_)) => return Err(error),
            Err(error) => ToolCallOutput::Failure(format!(
                "approved outside-sandbox retry outcome is unknown after execution started: \
                 {error}"
            )),
        };
        self.threads
            .record_tool_result(
                context.thread_id,
                context.turn_id,
                RecordToolResultRequest {
                    tool_call_id: call.id,
                    output,
                },
            )
            .await?;
        Ok(ToolExecutionCompletion::Complete)
    }

    async fn execute_initial_attempt(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
        reviewed: &ActionReviewRequest,
        authorization: ToolAuthorization,
    ) -> Result<ToolAttempt, CoreError> {
        let result = self
            .execute_service(context, call, reviewed, &authorization)
            .await;
        context.wait_for_commit().await?;
        match result {
            Ok(ToolExecutionOutput::NeedsResultConfirmation(review)) => Ok(ToolAttempt::Commit {
                output: self.review_result(context, call, review).await?,
                completion: ToolExecutionCompletion::Complete,
            }),
            Ok(ToolExecutionOutput::Success(text)) => Ok(ToolAttempt::Commit {
                output: ToolCallOutput::Success(text),
                completion: ToolExecutionCompletion::Complete,
            }),
            Ok(ToolExecutionOutput::Failure(text)) => Ok(ToolAttempt::Commit {
                output: ToolCallOutput::Failure(text),
                completion: ToolExecutionCompletion::Complete,
            }),
            Ok(ToolExecutionOutput::SuccessContent(content)) => Ok(ToolAttempt::Commit {
                output: ToolCallOutput::SuccessContent(content),
                completion: ToolExecutionCompletion::Complete,
            }),
            Ok(ToolExecutionOutput::FailureContent(content)) => Ok(ToolAttempt::Commit {
                output: ToolCallOutput::FailureContent(content),
                completion: ToolExecutionCompletion::Complete,
            }),
            Ok(ToolExecutionOutput::OutcomeUnknown(reason)) => Ok(ToolAttempt::Commit {
                output: ToolCallOutput::Failure(format!(
                    "tool execution outcome is unknown: {reason}"
                )),
                completion: ToolExecutionCompletion::Complete,
            }),
            Ok(ToolExecutionOutput::SandboxDenied(denial)) => {
                if !matches!(authorization, ToolAuthorization::Sandboxed(_)) {
                    return Ok(ToolAttempt::Commit {
                        output: ToolCallOutput::Failure(format!(
                            "tool service reported a sandbox denial for an execution that was not \
                             sandboxed: {}",
                            denial.reason()
                        )),
                        completion: ToolExecutionCompletion::Complete,
                    });
                }
                if denial.replay_safety() == ToolReplaySafety::MayHaveSideEffects {
                    return Ok(ToolAttempt::Commit {
                        output: ToolCallOutput::Failure(format!(
                            "sandbox denied the action, but the attempt may have produced side \
                             effects, so the exact call was not retried; reason: {}; output: {}",
                            denial.reason(),
                            denial.output().aggregated_output()
                        )),
                        completion: ToolExecutionCompletion::Complete,
                    });
                }
                self.review_denial_and_retry(context, call, reviewed, denial)
                    .await
            }
            Err(error) => Err(error),
        }
    }

    async fn execute_service(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
        reviewed: &ActionReviewRequest,
        authorization: &ToolAuthorization,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let catalog = self.tools.agent_tool_catalog();
        let thread_id = context.thread_id.clone();
        let turn_id = context.turn_id.clone();
        let (facts, before_sequence) = {
            self.threads
                .with_thread_snapshot(&thread_id, |snapshot| {
                    let facts = ToolExecutionFacts::for_turn(&snapshot, &turn_id, catalog.tools)?;
                    Ok((facts, snapshot.sequence))
                })
                .await
        }?;
        let facts = facts
            .with_image_input(self.threads.turn_image_input(&thread_id, &turn_id))
            .with_reviewed_action(reviewed)
            .with_delegation_tool_sets(catalog.sets);
        if !facts.allows_tool(&call.name) {
            return Err(CoreError::Policy(format!(
                "Tool '{}' is outside the current capability scope",
                call.name
            )));
        }
        let mut stream = ToolUpdateStream {
            updates: self.updates.as_ref(),
            session_id: context.session_id.clone(),
            thread_id: context.thread_id.clone(),
            turn_id: context.turn_id.clone(),
            tool_call_id: call.id.clone(),
            durable_sequence: before_sequence,
            stream_instance_id: self.threads.next_stream_instance_id(),
            next_sequence: 0,
        };
        let interactions =
            Arc::new(self.tool_interactions(context, call, reviewed.tool_call_scope()));
        // The start observer may have blocked while the turn was cancelled.
        let cancelled = context.cancellation.check().err();
        let output = if let Some(signal) = &cancelled {
            Err(CoreError::Cancelled(signal.reason().to_string()))
        } else {
            if let ToolTiming::Direct(milestones, invocation) = context.timing
                && let Some(binding) = context.binding
                && let Some(matched) =
                    milestones.match_direct_tool_start(&call.id, &call.name, binding)
            {
                matched.record_direct(invocation);
            }
            if let Some(slot) = &context.slot {
                slot.dispatched();
            }
            self.tools
                .execute_async(
                    call,
                    authorization,
                    context.cancellation,
                    &facts,
                    interactions,
                    &mut stream,
                )
                .await
        };
        let outcome_unknown = match &output {
            Err(_) | Ok(ToolExecutionOutput::OutcomeUnknown(_)) => cancelled.is_none(),
            Ok(ToolExecutionOutput::SandboxDenied(denial)) => {
                denial.replay_safety() == ToolReplaySafety::MayHaveSideEffects
            }
            Ok(_) => false,
        };
        self.execution_observer
            .tool_did_finish(&TurnToolExecutionFinished {
                session_id: context.session_id.clone(),
                thread_id: context.thread_id.clone(),
                turn_id: context.turn_id.clone(),
                tool_call_id: call.id.clone(),
                name: call.name.clone(),
                arguments: call.arguments.clone(),
                outcome_unknown,
                completed_without_review: matches!(
                    &output,
                    Ok(ToolExecutionOutput::Success(_) | ToolExecutionOutput::SuccessContent(_))
                ),
            })
            .await;
        for update in self
            .threads
            .thread_updates_after(context.thread_id, before_sequence)
            .await?
        {
            self.updates.publish_committed(update).await;
        }
        output
    }

    async fn review_denial_and_retry(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
        reviewed: &ActionReviewRequest,
        denial: SandboxDenialOutput,
    ) -> Result<ToolAttempt, CoreError> {
        let denial_reason = truncate(denial.reason(), MAX_DENIAL_REASON_CHARS);
        let denial_output = truncate(denial.output().aggregated_output(), MAX_DENIAL_OUTPUT_CHARS);
        let snapshot = self.threads.read_thread(context.thread_id).await?;
        let turn = snapshot
            .turns
            .iter()
            .find(|turn| &turn.turn_id == context.turn_id)
            .ok_or_else(|| CoreError::Journal("sandbox denial has no owning Turn".into()))?;
        if turn.execution_approach().is_analysis() {
            return Ok(ToolAttempt::Commit {
                output: ToolCallOutput::Failure(format!(
                    "Plan and Ask cannot expand the investigation sandbox: {denial_reason}"
                )),
                completion: ToolExecutionCompletion::Complete,
            });
        }
        let second_review = reviewed
            .clone()
            .after_sandbox_denial(SandboxDenialEvidence::new(
                denial_reason.clone(),
                denial_output,
            ));
        let mut evidence = self.tools.review_evidence(call)?;
        if let Some(environment) = &self.review_environment {
            evidence.extend(
                environment
                    .evidence(&snapshot.thread_id, &second_review)
                    .await?,
            );
        }
        let second_review = attach_review_context(
            second_review,
            &self.threads,
            &snapshot,
            context.item_id,
            evidence,
        )
        .await?;
        let policy_context = core_api::ActionPolicyContext {
            session: context.session_id,
            thread: context.thread_id,
            turn: context.turn_id,
        };
        let decision = match crate::turn_policy::decide_turn_action_in_context(
            self.policy.as_ref(),
            context.frozen_policy_revision,
            context.approval_mode,
            &second_review,
            context.cancellation,
            Some(&policy_context),
            context.timing.path(),
            None,
        )
        .await
        {
            Ok(decision) => decision,
            Err(error @ CoreError::Cancelled(_)) => return Err(error),
            Err(error) => {
                return Ok(ToolAttempt::Commit {
                    output: ToolCallOutput::Failure(format!(
                        "sandbox denied the action and secondary review failed closed; the exact \
                         call was not retried: {error}"
                    )),
                    completion: ToolExecutionCompletion::Complete,
                });
            }
        };

        let authorization = match decision {
            ExecutionDecision::RunUnsandboxed { grant_id } => {
                ToolAuthorization::UnsandboxedGrant { grant_id }
            }
            ExecutionDecision::RunExecPolicyGranted(grant) => {
                if !grant.matches(
                    reviewed.action().digest(),
                    reviewed.action().required_capabilities(),
                    reviewed.action_policy_revision(),
                ) {
                    return Err(CoreError::Policy(
                        "execution-policy retry grant is not bound to the prepared action".into(),
                    ));
                }
                ToolAuthorization::ExecPolicyGranted(ExecPolicyToolGrant::new(
                    call.id.clone(),
                    grant,
                ))
            }
            ExecutionDecision::RunAutoReviewed(grant) => {
                if !grant.matches(
                    reviewed.action().digest(),
                    reviewed.action().required_capabilities(),
                    reviewed.action_policy_revision(),
                ) {
                    return Err(CoreError::Policy(
                        "automatic-review retry grant is not bound to the prepared action".into(),
                    ));
                }
                ToolAuthorization::AutoReviewed(AutoReviewedToolGrant::new(call.id.clone(), grant))
            }
            ExecutionDecision::RunWithPermissionBypass(grant) => {
                if !grant.matches(
                    reviewed.action().digest(),
                    reviewed.action().required_capabilities(),
                    reviewed.action_policy_revision(),
                ) {
                    return Err(CoreError::Policy(
                        "permission-bypass retry grant is not bound to the prepared action".into(),
                    ));
                }
                ToolAuthorization::PermissionBypassed(PermissionBypassToolGrant::new(
                    call.id.clone(),
                    grant,
                ))
            }
            ExecutionDecision::RunSandboxed(_) => {
                return Ok(ToolAttempt::Commit {
                    output: ToolCallOutput::Failure(
                        "sandbox-denial review did not authorize execution outside the sandbox; \
                         the exact call was not retried"
                            .into(),
                    ),
                    completion: ToolExecutionCompletion::Complete,
                });
            }
            ExecutionDecision::ReviseAction(revision) => {
                return Ok(ToolAttempt::Commit {
                    output: ToolCallOutput::Failure(safer_action_feedback(&revision)),
                    completion: ToolExecutionCompletion::PolicyRejected,
                });
            }
            ExecutionDecision::AskUser(approval) => {
                let mut request =
                    durable_sandbox_escalation_approval_request(&second_review, &approval, denial)?;
                request.allowed_decisions = self.policy.approval_decisions(&second_review);
                self.threads
                    .request_turn_interaction_on_path(
                        context.thread_id,
                        context.turn_id,
                        RequestTurnInteraction {
                            request_id: self.threads.next_interaction_request_id(),
                            item_id: Some(context.item_id.clone()),
                            request: AgentRequest::Approval { request },
                            deadline: None,
                        },
                        context.timing.path(),
                    )
                    .await?;
                return Ok(ToolAttempt::WaitingForApproval);
            }
            ExecutionDecision::Block(reason) => {
                let feedback = denied_feedback(&reason);
                let completion = if feedback.is_some() {
                    ToolExecutionCompletion::PolicyRejected
                } else {
                    ToolExecutionCompletion::Complete
                };
                return Ok(ToolAttempt::Commit {
                    output: ToolCallOutput::Failure(feedback.unwrap_or_else(|| {
                        format!(
                            "sandbox denied the action and policy blocked an outside-sandbox \
                             retry: {reason:?}"
                        )
                    })),
                    completion,
                });
            }
        };

        context
            .cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let authority = execution_authority(&authorization);
        if matches!(authorization, ToolAuthorization::AutoReviewed(_)) {
            match self.validate_review_environment(context.thread_id, &second_review).await {
                Err(CoreError::ReviewContextChanged) => return Ok(ToolAttempt::Commit {
                    output: ToolCallOutput::Failure("review environment changed before outside-sandbox retry; the exact call was not retried".into()),
                    completion: ToolExecutionCompletion::Complete,
                }),
                result => result?,
            }
        }
        let escalated = {
            let thread = context.thread_id.clone();
            let turn = context.turn_id.clone();
            let token = context.cancellation.clone();
            let record = RecordToolExecutionEscalation {
                tool_call_id: call.id.clone(),
                action_digest: reviewed.action().digest().as_str().to_owned(),
                policy_revision: reviewed.action_policy_revision().as_str().to_owned(),
                denial,
                authority,
                expected_review_sequence: matches!(
                    authorization,
                    ToolAuthorization::AutoReviewed(_)
                )
                .then_some(snapshot.sequence),
            };

            {
                token
                    .check()
                    .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
                self.threads
                    .record_tool_execution_escalated(&thread, &turn, record)
                    .await
            }
        };
        if matches!(escalated, Err(CoreError::ReviewContextChanged)) {
            return Ok(ToolAttempt::Commit {
                output: ToolCallOutput::Failure(
                    "automatic review context changed before outside-sandbox retry; the exact call was not retried".into(),
                ),
                completion: ToolExecutionCompletion::Complete,
            });
        }
        escalated?;

        let output = match self
            .execute_service(context, call, &second_review, &authorization)
            .await
        {
            Ok(ToolExecutionOutput::NeedsResultConfirmation(review)) => {
                self.review_result(context, call, review).await?
            }
            Ok(ToolExecutionOutput::Success(text)) => ToolCallOutput::Success(text),
            Ok(ToolExecutionOutput::Failure(text)) => ToolCallOutput::Failure(text),
            Ok(ToolExecutionOutput::SuccessContent(content)) => {
                ToolCallOutput::SuccessContent(content)
            }
            Ok(ToolExecutionOutput::FailureContent(content)) => {
                ToolCallOutput::FailureContent(content)
            }
            Ok(ToolExecutionOutput::OutcomeUnknown(reason)) => ToolCallOutput::Failure(format!(
                "outside-sandbox retry outcome is unknown: {reason}"
            )),
            Ok(ToolExecutionOutput::SandboxDenied(denial)) => ToolCallOutput::Failure(format!(
                "tool service reported another sandbox denial after outside-sandbox \
                     authorization: {}",
                denial.reason()
            )),
            Err(error) => return Err(error),
        };
        Ok(ToolAttempt::Commit {
            output,
            completion: ToolExecutionCompletion::Complete,
        })
    }
}

impl ToolExecutionOrchestrator {
    fn tool_interactions(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
        scope: Option<&ash_action_policy::ToolCallScope>,
    ) -> CoreToolInteractions {
        CoreToolInteractions {
            slot: context.slot.clone(),
            threads: Arc::clone(&self.threads),
            updates: Arc::clone(&self.updates),
            thread_id: context.thread_id.clone(),
            turn_id: context.turn_id.clone(),
            item_id: context.item_id.clone(),
            cancellation: context.cancellation.clone(),
            policy: Arc::clone(&self.policy),
            frozen_policy_revision: context.frozen_policy_revision.to_owned(),
            approval_mode: context.approval_mode,
            source_id: call.name.as_str().to_owned(),
            path: context.timing.path().cloned(),
            tool_call_scope: scope.cloned(),
        }
    }

    async fn review_result(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
        review: ash_protocol::ToolResultReview,
    ) -> Result<ToolCallOutput, CoreError> {
        let interactions = self.tool_interactions(context, call, None);
        let outcome = interactions
            .request_live(
                AgentRequest::ToolResultReview {
                    request: ash_protocol::ToolResultReviewRequest {
                        tool_call_id: call.id.clone(),
                        tool_name: call.name.clone(),
                        review: review.clone(),
                    },
                },
                context.cancellation,
            )
            .await?;
        match outcome {
            crate::thread_controller::live_interaction::LiveInteractionOutcome::Response(
                AgentResponse::ToolResultReview { response },
            ) => Ok(result_review_output(&review, response.decision)),
            crate::thread_controller::live_interaction::LiveInteractionOutcome::Cancelled(_) => Ok(
                ToolCallOutput::Success("The tool executed, but result review was cancelled. The results were not shared.".into()),
            ),
            _ => Err(CoreError::Journal(
                "result review resolved with the wrong response kind".into(),
            )),
        }
    }

    pub(super) async fn complete_result_review(
        &self,
        context: &ToolExecutionContext<'_>,
        call: ToolCall,
        request: &ash_protocol::ToolResultReviewRequest,
        decision: ash_protocol::ToolResultReviewDecision,
    ) -> Result<(), CoreError> {
        self.threads
            .record_tool_result(
                context.thread_id,
                context.turn_id,
                RecordToolResultRequest {
                    tool_call_id: call.id,
                    output: result_review_output(&request.review, decision),
                },
            )
            .await?;
        Ok(())
    }
}

fn result_review_output(
    review: &ash_protocol::ToolResultReview,
    decision: ash_protocol::ToolResultReviewDecision,
) -> ToolCallOutput {
    match decision {
        ash_protocol::ToolResultReviewDecision::Share if review.is_error => {
            ToolCallOutput::FailureContent(review.content.clone())
        }
        ash_protocol::ToolResultReviewDecision::Share => {
            ToolCallOutput::SuccessContent(review.content.clone())
        }
        ash_protocol::ToolResultReviewDecision::Skip => ToolCallOutput::Success(
            "The tool executed but the user chose not to share the results.".into(),
        ),
    }
}

#[derive(Clone)]
struct CoreToolInteractions {
    slot: Option<Arc<BatchSlot>>,
    path: Option<CriticalPath>,
    threads: Arc<ThreadController>,
    updates: Arc<dyn ThreadUpdateSink>,
    thread_id: ThreadId,
    turn_id: TurnId,
    item_id: ItemId,
    cancellation: CancellationToken,
    policy: Arc<dyn crate::ActionPolicyService>,
    frozen_policy_revision: String,
    approval_mode: ApprovalMode,
    source_id: String,
    tool_call_scope: Option<ash_action_policy::ToolCallScope>,
}

impl CoreToolInteractions {
    fn review_network<'a>(
        &'a self,
        request: &'a ash_action_policy::ActionReviewRequest,
        cancellation: &'a CancellationToken,
        interactive: bool,
    ) -> crate::ToolInteractionFuture<'a, ash_protocol::ActionApprovalDecision> {
        Box::pin(async move {
            use ash_protocol::ActionApprovalDecision;
            self.cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.to_string()))?;
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.to_string()))?;
            if request.action().kind() != &ash_protocol::ActionKind::NetworkRequest
                || !matches!(request.phase(), ash_protocol::ActionReviewPhase::Initial)
                || request.provenance().source_id() != self.source_id
                || request.action().required_capabilities().iter().count() != 1
                || request
                    .action()
                    .required_capabilities()
                    .iter()
                    .any(|capability| capability.kind() != &CapabilityKind::Network)
                || !matches!(
                    request.sandbox(),
                    ash_action_policy::SandboxCompatibility::NotApplicable { .. }
                )
            {
                return Err(CoreError::Policy(
                    "live network review must describe exactly one network capability for this tool"
                        .into(),
                ));
            }
            let session_id = self
                .threads
                .with_thread_snapshot(&self.thread_id, |snapshot| Ok(snapshot.session_id.clone()))
                .await?;
            // Network requests are separate actions of this same running tool call.
            let scoped = self
                .tool_call_scope
                .as_ref()
                .map(|scope| request.clone().with_tool_call_scope(scope.clone()));
            let request = scoped.as_ref().unwrap_or(request);
            let context = core_api::ActionPolicyContext {
                session: &session_id,
                thread: &self.thread_id,
                turn: &self.turn_id,
            };
            let decision = if !interactive && self.approval_mode == ApprovalMode::Auto {
                crate::turn_policy::authoritative_decision(
                    self.policy.as_ref(),
                    &self.frozen_policy_revision,
                    self.approval_mode,
                    request,
                    cancellation,
                    Some(&context),
                )
                .await?
            } else {
                crate::turn_policy::decide_turn_action_in_context(
                    self.policy.as_ref(),
                    &self.frozen_policy_revision,
                    self.approval_mode,
                    request,
                    cancellation,
                    Some(&context),
                    self.path.as_ref(),
                    None,
                )
                .await?
            };
            match decision {
                ExecutionDecision::RunExecPolicyGranted(grant)
                    if grant.matches(
                        request.action().digest(),
                        request.action().required_capabilities(),
                        request.action_policy_revision(),
                    ) =>
                {
                    Ok(ActionApprovalDecision::ApproveOnce)
                }
                ExecutionDecision::RunAutoReviewed(grant)
                    if grant.matches(
                        request.action().digest(),
                        request.action().required_capabilities(),
                        request.action_policy_revision(),
                    ) =>
                {
                    Ok(ActionApprovalDecision::ApproveOnce)
                }
                ExecutionDecision::RunWithPermissionBypass(grant)
                    if grant.matches(
                        request.action().digest(),
                        request.action().required_capabilities(),
                        request.action_policy_revision(),
                    ) =>
                {
                    Ok(ActionApprovalDecision::ApproveOnce)
                }
                ExecutionDecision::RunUnsandboxed { .. } => Ok(ActionApprovalDecision::ApproveOnce),
                ExecutionDecision::AskUser(approval) if interactive => {
                    let mut durable =
                        crate::approval_request::durable_approval_request(request, &approval)?;
                    durable.allowed_decisions = self.policy.approval_decisions(request);
                    use crate::thread_controller::live_interaction::LiveInteractionOutcome;
                    let outcome = self
                        .request_live(AgentRequest::Approval { request: durable }, cancellation)
                        .await?;
                    match outcome {
                        LiveInteractionOutcome::Response(AgentResponse::Approval { response }) => {
                            if self.policy.revision() != self.frozen_policy_revision {
                                return Ok(ActionApprovalDecision::Decline);
                            }
                            self.policy
                                .record_approval_async(&context, request, response.decision)
                                .await?;
                            Ok(response.decision)
                        }
                        LiveInteractionOutcome::Cancelled(_) => Ok(ActionApprovalDecision::Decline),
                        _ => Err(CoreError::Journal(
                            "network approval resolved with the wrong response kind".into(),
                        )),
                    }
                }
                _ => Ok(ActionApprovalDecision::Decline),
            }
        })
    }
}

impl ToolInteractionService for CoreToolInteractions {
    fn wait_for_turn_input(&self) -> crate::ToolInteractionFuture<'_, ()> {
        Box::pin(
            self.threads
                .wait_for_turn_input(&self.thread_id, &self.turn_id, &self.item_id),
        )
    }

    fn check_network_async<'a>(
        &'a self,
        request: &'a ash_action_policy::ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> crate::ToolInteractionFuture<'a, ash_protocol::ActionApprovalDecision> {
        self.review_network(request, cancellation, false)
    }

    fn approve_network_async<'a>(
        &'a self,
        request: &'a ash_action_policy::ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> crate::ToolInteractionFuture<'a, ash_protocol::ActionApprovalDecision> {
        self.review_network(request, cancellation, true)
    }

    fn request_permissions_async<'a>(
        &'a self,
        request: ash_protocol::PermissionRequest,
    ) -> crate::ToolInteractionFuture<'a, Option<ash_protocol::PermissionResponse>> {
        Box::pin(async move {
            match self
                .request_live(
                    AgentRequest::Permissions {
                        request: request.clone(),
                    },
                    &self.cancellation,
                )
                .await?
            {
                crate::thread_controller::live_interaction::LiveInteractionOutcome::Response(
                    AgentResponse::Permissions { response },
                ) if request.accepts(&response) => {
                    if self.policy.revision() != self.frozen_policy_revision {
                        return Err(CoreError::Policy(
                            "permission policy changed while awaiting the permission response"
                                .into(),
                        ));
                    }
                    self.policy.check_approval_mode(self.approval_mode)?;
                    Ok(Some(response))
                }
                crate::thread_controller::live_interaction::LiveInteractionOutcome::Cancelled(
                    _,
                ) => Ok(None),
                _ => Err(CoreError::Policy(
                    "permission response exceeds the requested scope".into(),
                )),
            }
        })
    }

    fn send_message_to_user_async(&self, message: String) -> crate::ToolInteractionFuture<'_, ()> {
        Box::pin(async move {
            if let Some(slot) = &self.slot {
                slot.wait().await?;
            }
            self.cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            let sequence = self
                .threads
                .record_agent_message(&self.thread_id, &self.turn_id, message)
                .await?;
            for update in self
                .threads
                .thread_updates_after(&self.thread_id, sequence - 1)
                .await?
            {
                self.updates.publish_committed(update).await;
            }
            Ok(())
        })
    }

    fn request_user_input_async<'a>(
        &'a self,
        request: RequestUserInput,
    ) -> crate::ToolInteractionFuture<'a, ToolUserInputOutcome> {
        Box::pin(async move {
            match self
                .request_live(AgentRequest::UserInput { request }, &self.cancellation)
                .await?
            {
                crate::thread_controller::live_interaction::LiveInteractionOutcome::Response(
                    AgentResponse::UserInput { response },
                ) => Ok(ToolUserInputOutcome::Answered(response)),
                crate::thread_controller::live_interaction::LiveInteractionOutcome::Cancelled(
                    reason,
                ) => Ok(ToolUserInputOutcome::Cancelled(reason)),
                _ => Err(CoreError::Journal(
                    "live Tool user-input interaction resolved with the wrong response kind".into(),
                )),
            }
        })
    }
}

impl CoreToolInteractions {
    async fn request_live(
        &self,
        request: AgentRequest,
        cancellation: &CancellationToken,
    ) -> Result<crate::thread_controller::live_interaction::LiveInteractionOutcome, CoreError> {
        if let Some(slot) = &self.slot {
            slot.wait().await?;
        }
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.to_string()))?;
        self.cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let request_id = self.threads.next_interaction_request_id();
        let key = crate::thread_controller::live_interaction::LiveInteractionKey {
            thread_id: self.thread_id.clone(),
            turn_id: self.turn_id.clone(),
            request_id: request_id.clone(),
        };
        let waiter = self.threads.live_interactions.register(key)?;
        let before_sequence = self.threads.thread_sequence(&self.thread_id).await?;
        self.threads
            .request_turn_interaction_on_path(
                &self.thread_id,
                &self.turn_id,
                RequestTurnInteraction {
                    request_id: request_id.clone(),
                    item_id: Some(self.item_id.clone()),
                    request,
                    deadline: None,
                },
                self.path.as_ref(),
            )
            .await?;
        let mut pending = PendingLiveRequest {
            executor: tokio::runtime::Handle::current(),
            owner: self,
            id: Some(request_id),
        };
        for update in self
            .threads
            .thread_updates_after(&self.thread_id, before_sequence)
            .await?
        {
            self.updates.publish_committed(update).await;
        }
        let outcome = waiter.wait(cancellation).await;
        if outcome.is_err() {
            pending.cancel().await?;
        } else {
            pending.id = None;
        }
        outcome
    }

    async fn cancel_live_request(
        &self,
        request_id: ash_protocol::RequestId,
    ) -> Result<(), CoreError> {
        let snapshot = self.threads.read_thread(&self.thread_id).await?;
        if snapshot.turns.iter().any(|turn| {
            turn.turn_id == self.turn_id
                && turn
                    .pending_interaction
                    .as_ref()
                    .is_some_and(|pending| pending.request_id == request_id)
        }) {
            self.threads
                .cancel_turn_interaction(
                    &self.thread_id,
                    crate::CancelTurnInteractionRequest {
                        turn_id: self.turn_id.clone(),
                        request_id,
                        reason: ash_protocol::InteractionCancelReason::OwnerDisconnected,
                    },
                )
                .await?;
            for update in self
                .threads
                .thread_updates_after(&self.thread_id, snapshot.sequence)
                .await?
            {
                self.updates.publish_committed(update).await;
            }
        }
        Ok(())
    }
}

// A handler can drop an interaction future without cancelling the entire
// turn. Close only the durable request owned by that future.
struct PendingLiveRequest<'a> {
    executor: tokio::runtime::Handle,
    owner: &'a CoreToolInteractions,
    id: Option<ash_protocol::RequestId>,
}

impl PendingLiveRequest<'_> {
    async fn cancel(&mut self) -> Result<(), CoreError> {
        if let Some(id) = &self.id {
            // Keep the ID armed if this cancellation future is itself dropped.
            let result = self.owner.cancel_live_request(id.clone()).await;
            self.id = None;
            return result;
        }
        Ok(())
    }
}

impl Drop for PendingLiveRequest<'_> {
    fn drop(&mut self) {
        if let Some(id) = self.id.take() {
            let owner = self.owner.clone();
            self.executor.spawn(async move {
                let _ = owner.cancel_live_request(id).await;
            });
        }
    }
}

struct ToolUpdateStream<'a> {
    updates: &'a dyn ThreadUpdateSink,
    session_id: ash_protocol::SessionId,
    thread_id: ThreadId,
    turn_id: TurnId,
    tool_call_id: ToolCallId,
    durable_sequence: u64,
    stream_instance_id: StreamInstanceId,
    next_sequence: u64,
}

impl ToolOutputSink for ToolUpdateStream<'_> {
    fn emit(&mut self, stream: ToolOutputStream, text: String) -> Result<(), CoreError> {
        if text.is_empty() {
            return Ok(());
        }
        self.next_sequence = self.next_sequence.saturating_add(1);
        self.updates.publish(ThreadUpdateEnvelope {
            session_id: self.session_id.clone(),
            thread_id: self.thread_id.clone(),
            durable_sequence: self.durable_sequence,
            recorded_at_unix_ms: None,
            stream_cursor: Some(StreamCursor {
                stream_instance_id: self.stream_instance_id.clone(),
                sequence: self.next_sequence,
            }),
            update: ThreadUpdate::ToolOutputDelta {
                turn_id: self.turn_id.clone(),
                tool_call_id: self.tool_call_id.clone(),
                stream,
                text,
            },
        });
        Ok(())
    }
}

fn execution_authority(authorization: &ToolAuthorization) -> ToolExecutionAuthority {
    match authorization {
        ToolAuthorization::Sandboxed(_) => Sandboxed,
        ToolAuthorization::UnsandboxedGrant { grant_id } => {
            ToolExecutionAuthority::UnsandboxedGrant {
                grant_id: grant_id.as_str().to_owned(),
            }
        }
        ToolAuthorization::ExecPolicyGranted(grant) => ToolExecutionAuthority::ExecPolicyGranted {
            layer_id: grant.policy_grant().source().layer_id().as_str().to_owned(),
            rule_id: grant.policy_grant().source().rule_id().as_str().to_owned(),
            exec_policy_revision: grant
                .policy_grant()
                .exec_policy_revision()
                .as_str()
                .to_owned(),
        },
        ToolAuthorization::AutoReviewed(grant) => ToolExecutionAuthority::AutoReviewed {
            assessment_id: grant.policy_grant().assessment_id().as_str().to_owned(),
        },
        ToolAuthorization::PermissionBypassed(_) => ToolExecutionAuthority::PermissionBypassed,
        ToolAuthorization::ApprovedOnce(grant) => ToolExecutionAuthority::ApprovedOnce {
            request_id: grant.request_id().clone(),
        },
    }
}

fn truncate(value: &str, maximum_chars: usize) -> String {
    if value.chars().count() <= maximum_chars {
        return value.to_owned();
    }
    let mut truncated = value.chars().take(maximum_chars).collect::<String>();
    truncated.push('…');
    truncated
}

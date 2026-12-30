mod batch;
mod prefetch;
pub(super) use prefetch::EarlyReviews;

use super::code_mode::CodeModeBroker;
use super::policy_feedback::denied_feedback;
use super::policy_feedback::rejection_circuit_breaker;
use super::policy_feedback::safer_action_feedback;
use super::review_context::attach_review_context;
use super::tool_execution::ToolExecutionCompletion;
use super::tool_execution::ToolExecutionContext;
use super::tool_execution::ToolExecutionOrchestrator;
use super::tool_execution::ToolTiming;
use crate::ActionPolicyService;
use crate::AfterToolHookRequest;
use crate::AutoReviewedToolGrant;
use crate::BeforeToolHookDecision;
use crate::BeforeToolHookRequest;
use crate::CoreError;
use crate::ExecPolicyToolGrant;
use crate::HookService;
use crate::NoHooks;
use crate::NoThreadUpdates;
use crate::OneTimeToolGrant;
use crate::PermissionBypassToolGrant;
use crate::RecordToolResultRequest;
use crate::RequestTurnInteraction;
use crate::ThreadController;
use crate::ThreadSnapshot;
use crate::ThreadUpdateSink;
use crate::ToolAuthorization;
use crate::ToolCallOutput;
use crate::ToolExecutionFacts;
use crate::ToolExecutionOutcome;
use crate::ToolService;
use crate::TurnExecutionObserver;
use crate::approval_request::approval_matches_review;
use crate::durable_approval_request;
use crate::tool_execution_facts::read_paths_before_call;
use crate::tool_failure_streak::TOOL_REPETITION_FAILURE_THRESHOLD;
use crate::tool_failure_streak::project_tool_failures;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationToken;
use ash_direct_tool_timing::ToolAdmission;
use ash_direct_tool_timing::ToolGateTiming;
use ash_protocol::ActionApprovalDecision;
use ash_protocol::AgentRequest;
use ash_protocol::AgentResponse;
use ash_protocol::ItemId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::TurnId;
use ash_turn_milestones::TurnMilestones;
pub(super) use batch::BatchSlot;
use core_api::HookEventDecision;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use std::sync::Arc;
use tokio::runtime::Handle;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ToolSchedulingProgress {
    Complete,
    WaitingForApproval,
    WaitingForCapability,
}

#[derive(Clone)]
enum SchedulerTiming {
    Disabled,
    Direct(Arc<TurnMilestones>),
    #[cfg(feature = "code-mode")]
    Nested(ash_utils_critical_path::CriticalPath),
}

impl SchedulerTiming {
    fn path(&self) -> Option<&ash_utils_critical_path::CriticalPath> {
        match self {
            Self::Disabled => None,
            Self::Direct(turn) => Some(turn.path()),
            #[cfg(feature = "code-mode")]
            Self::Nested(path) => Some(path),
        }
    }

    fn start(&self) -> ToolTiming {
        match self {
            Self::Disabled => ToolTiming::Disabled,
            Self::Direct(turn) => ToolTiming::Direct(turn.clone(), turn.start_direct_call()),
            #[cfg(feature = "code-mode")]
            Self::Nested(path) => ToolTiming::Nested(path.clone()),
        }
    }
}

#[derive(Clone)]
pub(super) struct ToolScheduler {
    early: EarlyReviews,
    publication: Option<tokio::sync::watch::Receiver<bool>>,
    executor: Handle,
    slot: Option<Arc<BatchSlot>>,
    threads: Arc<ThreadController>,
    tools: Arc<dyn ToolService>,
    policy: Arc<dyn ActionPolicyService>,
    review_environment: Option<Arc<dyn core_api::ReviewEnvironmentService>>,
    hooks: Arc<dyn HookService>,
    updates: Arc<dyn ThreadUpdateSink>,
    code_mode: Option<CodeModeBroker>,
    harness_context: Option<Arc<dyn crate::HarnessContextProvider>>,
    execution_observer: Arc<dyn TurnExecutionObserver>,
    gate: Arc<ToolGateTiming>,
    timing: SchedulerTiming,
}

impl ToolScheduler {
    pub(super) fn new(
        executor: Handle,
        threads: Arc<ThreadController>,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Self {
        Self {
            early: EarlyReviews::default(),
            publication: None,
            executor,
            slot: None,
            threads,
            tools,
            policy,
            review_environment: None,
            hooks: Arc::new(NoHooks),
            updates: Arc::new(NoThreadUpdates),
            code_mode: None,
            harness_context: None,
            execution_observer: Arc::new(crate::NoTurnExecutionObserver),
            gate: Arc::default(),
            timing: SchedulerTiming::Disabled,
        }
    }

    pub(super) fn with_early_reviews(mut self, early: EarlyReviews) -> Self {
        self.early = early;
        self
    }

    pub(super) fn with_harness_context(
        mut self,
        provider: Arc<dyn crate::HarnessContextProvider>,
    ) -> Self {
        self.harness_context = Some(provider);
        self
    }

    pub(super) fn with_review_environment(
        mut self,
        environment: Option<Arc<dyn core_api::ReviewEnvironmentService>>,
    ) -> Self {
        self.review_environment = environment;
        self
    }

    pub(super) fn with_thread_updates(mut self, updates: Arc<dyn ThreadUpdateSink>) -> Self {
        self.updates = updates;
        self
    }

    pub(super) fn with_hooks(mut self, hooks: Arc<dyn HookService>) -> Self {
        self.hooks = hooks;
        self
    }

    pub(super) fn with_code_mode(mut self, code_mode: CodeModeBroker) -> Self {
        self.code_mode = Some(code_mode);
        self
    }

    pub(super) fn with_execution_observer(
        mut self,
        observer: Arc<dyn TurnExecutionObserver>,
    ) -> Self {
        self.execution_observer = observer;
        self
    }

    pub(super) fn with_tool_gate(mut self, gate: Arc<ToolGateTiming>) -> Self {
        self.gate = gate;
        self
    }

    pub(super) fn with_milestones(mut self, milestones: Option<Arc<TurnMilestones>>) -> Self {
        self.timing = milestones.map_or(SchedulerTiming::Disabled, SchedulerTiming::Direct);
        self
    }

    #[cfg(feature = "code-mode")]
    pub(super) fn with_nested_path(
        mut self,
        path: Option<ash_utils_critical_path::CriticalPath>,
    ) -> Self {
        self.timing = path.map_or(SchedulerTiming::Disabled, SchedulerTiming::Nested);
        self
    }

    /// Start read-only preparation and risk scoring while the committed calls are
    /// being published. Each worker owns its assessment, never a reusable grant.
    pub(super) async fn run_while_publishing(
        mut self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        cancellation: &CancellationToken,
        publish: impl Future<Output = ()>,
    ) -> Result<ToolSchedulingProgress, CoreError> {
        let (ready, published) = tokio::sync::watch::channel(false);
        self.publication = Some(published);
        let ((), outcome) = tokio::join!(
            async move {
                publish.await;
                ready.send_replace(true);
            },
            self.run_pending(thread_id, turn_id, cancellation),
        );
        outcome
    }

    async fn wait_for_publication(&self) -> Result<(), CoreError> {
        if let Some(mut published) = self.publication.clone() {
            published
                .wait_for(|ready| *ready)
                .await
                .map_err(|_| CoreError::Cancelled("tool call publication interrupted".into()))?;
        }
        Ok(())
    }

    pub(super) async fn run_pending(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        cancellation: &CancellationToken,
    ) -> Result<ToolSchedulingProgress, CoreError> {
        self.run_pending_matching(thread_id, turn_id, None, cancellation, None)
            .await
    }

    /// Runs only one durable Tool Call.
    ///
    /// Code Mode uses this entry point for a nested call so it cannot recursively consume the
    /// model-facing `exec` call or unrelated work already queued on the same Turn.
    #[cfg(feature = "code-mode")]
    pub(super) async fn run_pending_for_call(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        tool_call_id: &ToolCallId,
        cancellation: &CancellationToken,
    ) -> Result<ToolSchedulingProgress, CoreError> {
        let scheduler = self.clone();
        let thread_id = thread_id.clone();
        let turn_id = turn_id.clone();
        let tool_call_id = tool_call_id.clone();
        let cancellation = cancellation.clone();
        let task = self.spawn_tool_task(async move {
            scheduler
                .run_pending_matching(
                    &thread_id,
                    &turn_id,
                    Some(&tool_call_id),
                    &cancellation,
                    None,
                )
                .await
        })?;
        task.await.map_err(batch::task_error)?
    }

    async fn run_pending_matching(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        target_tool_call_id: Option<&ToolCallId>,
        cancellation: &CancellationToken,
        admitted: Option<&ToolTiming>,
    ) -> Result<ToolSchedulingProgress, CoreError> {
        let mut refreshed_call = None;
        let mut refreshes = 0;
        let mut resolved_any = false;
        loop {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            // Only an invocation needs an owned execution snapshot. The final
            // poll of a batch can release the slot with just the session ID.
            let selection = self
                .timing
                .path()
                .filter(|_| admitted.is_none())
                .map(|path| path.measure(ash_utils_critical_path::Work::ToolSelection));
            let (session_id, work) = self
                .threads
                .with_thread_snapshot(thread_id, |snapshot| {
                    if let Some(streak) = project_tool_failures(&snapshot.items, turn_id)?.active()
                        && streak.count >= TOOL_REPETITION_FAILURE_THRESHOLD
                    {
                        return Err(CoreError::ToolRepetition(format!(
                            "{} with arguments digest {} failed {} consecutive times",
                            streak.tool_name, streak.arguments_digest, streak.count
                        )));
                    }
                    let session_id = snapshot.session_id.clone();
                    let pending = next_pending_call(&snapshot, turn_id, target_tool_call_id)?;
                    Ok((
                        session_id,
                        pending.map(|call| (snapshot.into_owned(), call)),
                    ))
                })
                .await?;
            drop(selection);
            let Some((snapshot, pending)) = work else {
                if resolved_any && target_tool_call_id.is_none() {
                    self.wait_for_publication().await?;
                    let _ = self
                        .hooks
                        .event(
                            &HookEventRequest {
                                event: ash_protocol::HookEvent::PostToolBatch,
                                scope: HookEventScope::Turn {
                                    session_id,
                                    thread_id: thread_id.clone(),
                                    turn_id: turn_id.clone(),
                                },
                                subject: None,
                                tool_name: None,
                            },
                            cancellation,
                        )
                        .await;
                }
                return Ok(ToolSchedulingProgress::Complete);
            };
            resolved_any = true;
            if refreshed_call.as_ref() != Some(&pending.call.id) {
                refreshed_call = Some(pending.call.id.clone());
                refreshes = 0;
            }
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| &turn.turn_id == turn_id)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            let parallel_enabled = turn
                .tool_profile
                .as_ref()
                .is_none_or(|profile| profile.parallel_tool_calls);
            if target_tool_call_id.is_none() {
                let mut calls = if parallel_enabled && self.tools.supports_parallel(&pending.call) {
                    self.parallel_prefix(&snapshot, turn_id)?
                } else {
                    Vec::new()
                };
                let mode = if calls.is_empty() {
                    calls.push(pending.call.id);
                    ToolAdmission::Exclusive
                } else {
                    ToolAdmission::Parallel
                };
                drop(snapshot);
                let progress = self
                    .run_batch(thread_id, turn_id, calls, mode, cancellation)?
                    .await
                    .map_err(batch::task_error)??;
                if progress != ToolSchedulingProgress::Complete {
                    return Ok(progress);
                }
                continue;
            }
            let control_broker = self.code_mode.as_ref().filter(|broker| {
                broker.owns_control_binding(&pending.call, pending.binding.as_ref())
            });
            let binding_validation = match control_broker {
                Some(broker) if turn.tool_mode.requires_code_mode() => {
                    broker.validate_control_binding(&pending.call, pending.binding.as_ref())
                }
                Some(_) => Err(CoreError::Policy(
                    "Code Mode control Tool Call is unavailable for this Turn".into(),
                )),
                None => self
                    .tools
                    .validate_call_binding(&pending.call, pending.binding.as_ref()),
            };
            if let Err(error) = binding_validation {
                let message = if snapshot.started_tool_calls.contains(&pending.call.id) {
                    format!(
                        "tool execution outcome is unknown after its durable binding became unavailable: {error}"
                    )
                } else {
                    format!("durable tool binding is unavailable: {error}")
                };
                self.record_failure(thread_id, turn_id, pending.call.id, message)
                    .await?;
                continue;
            }
            if !snapshot.started_tool_calls.contains(&pending.call.id)
                && self.harness_context.is_some()
            {
                let boundary = match pending.binding.as_ref().map(|binding| &binding.caller) {
                    Some(ash_protocol::ToolCallCaller::CodeMode {
                        parent_tool_call_id,
                        ..
                    }) => parent_tool_call_id,
                    _ => &pending.call.id,
                };
                match self.validate_tool_context(&snapshot, turn_id, boundary, &pending.call) {
                    Ok(()) => {}
                    Err(CoreError::InvalidInput(message)) => {
                        self.record_failure(thread_id, turn_id, pending.call.id, message)
                            .await?;
                        continue;
                    }
                    Err(error) => return Err(error),
                }
            }
            let frozen_policy_revision = turn.policy_revision.as_str();
            let approval_mode = turn.approval_mode;
            if approval_mode != ash_protocol::ApprovalMode::Auto
                || snapshot.started_tool_calls.contains(&pending.call.id)
                || resolved_approval(&snapshot.resolved_interactions, turn_id, &pending.item_id)
                    .is_some()
            {
                self.wait_for_publication().await?;
            }
            // Binding validation can pin a different tool generation. Retry
            // withdrawn parallel support through the outer dispatch loop.
            if self.slot.is_some() && !self.tools.supports_parallel(&pending.call) {
                return Ok(ToolSchedulingProgress::Complete);
            }
            // Nested Code Mode calls inherit their parent's exclusive gate.
            let nested;
            let timing = match admitted {
                Some(timing) => timing,
                None => {
                    nested = self.timing.start();
                    &nested
                }
            };
            let execution = ToolExecutionContext::new(
                &snapshot,
                turn,
                &pending.item_id,
                pending.binding.as_ref(),
                frozen_policy_revision,
                cancellation,
                timing,
                self.slot.clone(),
            );

            if snapshot.started_tool_calls.contains(&pending.call.id)
                && let Some((request, response)) = resolved_execution_interaction(
                    &snapshot.resolved_interactions,
                    turn_id,
                    &pending.item_id,
                    &pending.call,
                )
            {
                if let (
                    AgentRequest::ToolResultReview { request },
                    AgentResponse::ToolResultReview { response },
                ) = (request, response)
                {
                    ToolExecutionOrchestrator::new(
                        Arc::clone(&self.threads),
                        Arc::clone(&self.tools),
                        Arc::clone(&self.policy),
                        self.review_environment.clone(),
                        Arc::clone(&self.updates),
                        Arc::clone(&self.execution_observer),
                    )
                    .complete_result_review(&execution, pending.call, request, response.decision)
                    .await?;
                    continue;
                }
                let output = self
                    .tools
                    .resolve_execution_interaction(&pending.call, request, response)?
                    .ok_or_else(|| {
                        CoreError::Execution(format!(
                            "resolved execution interaction is not owned by tool {}",
                            pending.call.name
                        ))
                    })?;
                ToolExecutionOrchestrator::new(
                    Arc::clone(&self.threads),
                    Arc::clone(&self.tools),
                    Arc::clone(&self.policy),
                    self.review_environment.clone(),
                    Arc::clone(&self.updates),
                    Arc::clone(&self.execution_observer),
                )
                .complete_execution_interaction(&execution, pending.call, output)
                .await?;
                continue;
            }

            if let Some((request_id, request, decision)) =
                resolved_approval(&snapshot.resolved_interactions, turn_id, &pending.item_id)
            {
                match decision {
                    ActionApprovalDecision::Decline => {
                        self.record_failure(
                            thread_id,
                            turn_id,
                            pending.call.id,
                            "user declined the requested one-time tool authorization",
                        )
                        .await?;
                        let _ = self
                            .hooks
                            .event(
                                &HookEventRequest {
                                    event: ash_protocol::HookEvent::PermissionDenied,
                                    scope: HookEventScope::Turn {
                                        session_id: snapshot.session_id.clone(),
                                        thread_id: thread_id.clone(),
                                        turn_id: turn_id.clone(),
                                    },
                                    subject: Some("user declined".into()),
                                    tool_name: Some(pending.call.name.to_string()),
                                },
                                cancellation,
                            )
                            .await;
                    }
                    ActionApprovalDecision::ApproveOnce
                    | ActionApprovalDecision::ApproveForSession
                    | ActionApprovalDecision::ApproveFileWriteForSession
                    | ActionApprovalDecision::ApproveCommandPrefixForSession
                    | ActionApprovalDecision::ApproveAndSaveRule => {
                        let Some(reviewed) = self
                            .prepare_review_or_record_failure(
                                &snapshot,
                                turn_id,
                                &pending.item_id,
                                &pending.call,
                            )
                            .await?
                        else {
                            continue;
                        };
                        if !approval_matches_review(request, &reviewed) {
                            self.record_failure(
                                thread_id,
                                turn_id,
                                pending.call.id,
                                "approved action no longer matches the exact prepared tool call",
                            )
                            .await?;
                            continue;
                        }
                        if self.policy.revision() != frozen_policy_revision {
                            self.record_failure(
                                thread_id,
                                turn_id,
                                pending.call.id,
                                "permission policy changed while awaiting approval",
                            )
                            .await?;
                            continue;
                        }
                        let approval_context = core_api::ActionPolicyContext {
                            session: &snapshot.session_id,
                            thread: thread_id,
                            turn: turn_id,
                        };
                        let effect = self
                            .policy
                            .record_approval_async(&approval_context, &reviewed, decision)
                            .await?;
                        let approved_policy_revision = self.policy.revision();
                        if effect == core_api::ApprovalRecordEffect::PolicyChanged {
                            self.threads
                                .record_permission_policy_change(
                                    thread_id,
                                    turn_id,
                                    request_id,
                                    approved_policy_revision.clone(),
                                )
                                .await?;
                        }
                        let execution = execution.with_policy_revision(&approved_policy_revision);
                        let authorization = ToolAuthorization::ApprovedOnce(OneTimeToolGrant::new(
                            request_id.clone(),
                            pending.call.id.clone(),
                            request.clone(),
                        ));
                        if let Some(denial) = request.sandbox_denial.clone() {
                            if turn.execution_approach().is_analysis() {
                                self.record_failure(
                                    thread_id,
                                    turn_id,
                                    pending.call.id,
                                    "Plan and Ask cannot approve an outside-sandbox retry",
                                )
                                .await?;
                                continue;
                            }
                            if !snapshot.started_tool_calls.contains(&pending.call.id) {
                                self.record_failure(
                                    thread_id,
                                    turn_id,
                                    pending.call.id,
                                    "sandbox escalation approval does not reference a started Tool Call",
                                ).await?;
                                continue;
                            }
                            if snapshot.escalated_tool_calls.contains(&pending.call.id) {
                                self.record_failure(
                                    thread_id,
                                    turn_id,
                                    pending.call.id,
                                    "approved outside-sandbox retry outcome is unknown after process interruption; the exact call was not retried",
                                ).await?;
                                continue;
                            }
                            ToolExecutionOrchestrator::new(
                                Arc::clone(&self.threads),
                                Arc::clone(&self.tools),
                                Arc::clone(&self.policy),
                                self.review_environment.clone(),
                                Arc::clone(&self.updates),
                                Arc::clone(&self.execution_observer),
                            )
                            .execute_approved_escalation(
                                &execution,
                                pending.call.clone(),
                                &reviewed,
                                denial,
                                authorization,
                            )
                            .await?;
                            self.run_after_tool(
                                &execution,
                                &pending.call.id,
                                pending.call.name.to_string(),
                            )
                            .await?;
                        } else if snapshot.started_tool_calls.contains(&pending.call.id) {
                            self.record_failure(
                                thread_id,
                                turn_id,
                                pending.call.id,
                                "tool execution outcome is unknown after process interruption; the exact call was not retried",
                            ).await?;
                        } else {
                            let progress = self
                                .execute(&execution, pending.call, &reviewed, authorization)
                                .await?;
                            if progress != ToolSchedulingProgress::Complete {
                                return Ok(progress);
                            }
                        }
                    }
                }
                continue;
            }

            if snapshot.started_tool_calls.contains(&pending.call.id) {
                self.record_failure(
                    thread_id,
                    turn_id,
                    pending.call.id,
                    "tool execution outcome is unknown after process interruption; the exact call was not retried",
                ).await?;
                continue;
            }

            let Some(reviewed) = self
                .prepare_review_or_record_failure(
                    &snapshot,
                    turn_id,
                    &pending.item_id,
                    &pending.call,
                )
                .await?
            else {
                continue;
            };
            let policy_context = core_api::ActionPolicyContext {
                session: &snapshot.session_id,
                thread: thread_id,
                turn: turn_id,
            };
            let automatic = approval_mode == ash_protocol::ApprovalMode::Auto;
            let assessment = cancellation.child_source();
            let assessment_token = assessment.token();
            let decision = crate::turn_policy::decide_turn_action_in_context(
                self.policy.as_ref(),
                frozen_policy_revision,
                approval_mode,
                &reviewed,
                &assessment_token,
                Some(&policy_context),
                timing.path(),
                self.early
                    .take(&pending.call, pending.binding.as_ref(), &reviewed),
            );
            // A steer or a sibling result can supersede a slow model call. Drop the
            // old review immediately instead of waiting for its result or timeout.
            let decision = if automatic {
                tokio::select! {
                    biased;
                    result = decision => Some(result?),
                    changed = self.review_invalidated(&snapshot, turn_id) => {
                        changed?;
                        assessment.cancel();
                        None
                    }
                }
            } else {
                Some(decision.await?)
            };
            self.wait_for_publication().await?;
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            if automatic && self.policy.revision() != frozen_policy_revision {
                return Err(CoreError::Policy(
                    "Turn policy revision changed during automatic review".into(),
                ));
            }
            // The result may have raced an update, including while publication was blocked.
            let current = !automatic || self.review_still_current(&snapshot, turn_id).await?;
            let Some(decision) = decision.filter(|_| current) else {
                refreshes += 1;
                if refreshes == 3 {
                    self.record_failure(
                        thread_id,
                        turn_id,
                        pending.call.id,
                        "automatic review context kept changing; tool was not executed",
                    )
                    .await?;
                }
                continue;
            };
            match decision {
                ExecutionDecision::RunSandboxed(sandbox) => {
                    let progress = self
                        .execute(
                            &execution,
                            pending.call,
                            &reviewed,
                            ToolAuthorization::Sandboxed(sandbox),
                        )
                        .await?;
                    if progress != ToolSchedulingProgress::Complete {
                        return Ok(progress);
                    }
                }
                ExecutionDecision::RunUnsandboxed { grant_id } => {
                    let progress = self
                        .execute(
                            &execution,
                            pending.call,
                            &reviewed,
                            ToolAuthorization::UnsandboxedGrant { grant_id },
                        )
                        .await?;
                    if progress != ToolSchedulingProgress::Complete {
                        return Ok(progress);
                    }
                }
                ExecutionDecision::RunExecPolicyGranted(grant) => {
                    if !grant.matches(
                        reviewed.action().digest(),
                        reviewed.action().required_capabilities(),
                        reviewed.action_policy_revision(),
                    ) {
                        return Err(CoreError::Policy(
                            "execution-policy grant is not bound to the prepared action".into(),
                        ));
                    }
                    let authorization = ToolAuthorization::ExecPolicyGranted(
                        ExecPolicyToolGrant::new(pending.call.id.clone(), grant),
                    );
                    let progress = self
                        .execute(&execution, pending.call, &reviewed, authorization)
                        .await?;
                    if progress != ToolSchedulingProgress::Complete {
                        return Ok(progress);
                    }
                }
                ExecutionDecision::RunAutoReviewed(grant) => {
                    if !grant.matches(
                        reviewed.action().digest(),
                        reviewed.action().required_capabilities(),
                        reviewed.action_policy_revision(),
                    ) {
                        return Err(CoreError::Policy(
                            "automatic-review grant is not bound to the prepared action".into(),
                        ));
                    }
                    let authorization = ToolAuthorization::AutoReviewed(
                        AutoReviewedToolGrant::new(pending.call.id.clone(), grant),
                    );
                    let progress = match self
                        .execute(&execution, pending.call.clone(), &reviewed, authorization)
                        .await
                    {
                        Err(CoreError::ReviewContextChanged) => {
                            refreshes += 1;
                            if refreshes == 3 {
                                self.record_failure(
                                    thread_id,
                                    turn_id,
                                    pending.call.id,
                                    "automatic review context kept changing; tool was not executed",
                                )
                                .await?;
                            }
                            continue;
                        }
                        result => result?,
                    };
                    if progress != ToolSchedulingProgress::Complete {
                        return Ok(progress);
                    }
                }
                ExecutionDecision::RunWithPermissionBypass(grant) => {
                    if !grant.matches(
                        reviewed.action().digest(),
                        reviewed.action().required_capabilities(),
                        reviewed.action_policy_revision(),
                    ) {
                        return Err(CoreError::Policy(
                            "permission-bypass grant is not bound to the prepared action".into(),
                        ));
                    }
                    let authorization = ToolAuthorization::PermissionBypassed(
                        PermissionBypassToolGrant::new(pending.call.id.clone(), grant),
                    );
                    if matches!(
                        self.execute(&execution, pending.call, &reviewed, authorization)
                            .await?,
                        ToolSchedulingProgress::WaitingForApproval
                    ) {
                        return Ok(ToolSchedulingProgress::WaitingForApproval);
                    }
                }
                ExecutionDecision::ReviseAction(revision) => {
                    self.record_failure(
                        thread_id,
                        turn_id,
                        pending.call.id,
                        safer_action_feedback(&revision),
                    )
                    .await?;
                    self.enforce_rejection_circuit_breaker(thread_id, turn_id)
                        .await?;
                }
                ExecutionDecision::AskUser(approval) => {
                    if let Some(slot) = &self.slot {
                        slot.request_interaction();
                    }
                    execution.wait_for_commit().await?;
                    let permission_decision = self
                        .hooks
                        .event(
                            &HookEventRequest {
                                event: ash_protocol::HookEvent::PermissionRequest,
                                scope: HookEventScope::Turn {
                                    session_id: snapshot.session_id.clone(),
                                    thread_id: thread_id.clone(),
                                    turn_id: turn_id.clone(),
                                },
                                subject: None,
                                tool_name: Some(pending.call.name.to_string()),
                            },
                            cancellation,
                        )
                        .await?;
                    if let HookEventDecision::Deny { reason } = permission_decision {
                        self.record_failure(thread_id, turn_id, pending.call.id, &reason)
                            .await?;
                        let _ = self
                            .hooks
                            .event(
                                &HookEventRequest {
                                    event: ash_protocol::HookEvent::PermissionDenied,
                                    scope: HookEventScope::Turn {
                                        session_id: snapshot.session_id.clone(),
                                        thread_id: thread_id.clone(),
                                        turn_id: turn_id.clone(),
                                    },
                                    subject: Some(reason),
                                    tool_name: Some(pending.call.name.to_string()),
                                },
                                cancellation,
                            )
                            .await;
                        continue;
                    }
                    let mut request = durable_approval_request(&reviewed, &approval)?;
                    request.allowed_decisions = self.policy.approval_decisions(&reviewed);
                    if request
                        .allowed_decisions
                        .contains(&ActionApprovalDecision::ApproveCommandPrefixForSession)
                    {
                        request.session_command_prefix =
                            crate::approval_request::session_command_prefix(&reviewed);
                    }
                    self.threads
                        .request_turn_interaction_on_path(
                            thread_id,
                            turn_id,
                            RequestTurnInteraction {
                                request_id: self.threads.next_interaction_request_id(),
                                item_id: Some(pending.item_id),
                                request: AgentRequest::Approval { request },
                                deadline: None,
                            },
                            timing.path(),
                        )
                        .await?;
                    return Ok(ToolSchedulingProgress::WaitingForApproval);
                }
                ExecutionDecision::Block(reason) => {
                    let feedback = denied_feedback(&reason);
                    self.record_failure(
                        thread_id,
                        turn_id,
                        pending.call.id,
                        feedback.clone().unwrap_or_else(|| {
                            format!("tool execution blocked by policy: {reason:?}")
                        }),
                    )
                    .await?;
                    if feedback.is_some() {
                        self.enforce_rejection_circuit_breaker(thread_id, turn_id)
                            .await?;
                    }
                    let _ = self
                        .hooks
                        .event(
                            &HookEventRequest {
                                event: ash_protocol::HookEvent::PermissionDenied,
                                scope: HookEventScope::Turn {
                                    session_id: snapshot.session_id.clone(),
                                    thread_id: thread_id.clone(),
                                    turn_id: turn_id.clone(),
                                },
                                subject: Some(format!("{reason:?}")),
                                tool_name: Some(pending.call.name.to_string()),
                            },
                            cancellation,
                        )
                        .await;
                }
            }
        }
    }

    async fn review_invalidated(
        &self,
        snapshot: &ThreadSnapshot,
        turn_id: &TurnId,
    ) -> Result<(), CoreError> {
        loop {
            // Subscribe first so an update between the snapshot read and the wait is not lost.
            let changed = self.threads.thread_changed(&snapshot.thread_id)?;
            if !self.review_still_current(snapshot, turn_id).await? {
                return Ok(());
            }
            changed.await;
        }
    }

    async fn review_still_current(
        &self,
        snapshot: &ThreadSnapshot,
        turn_id: &TurnId,
    ) -> Result<bool, CoreError> {
        let changed = self
            .threads
            .with_thread_snapshot(&snapshot.thread_id, |current| {
                Ok((current.sequence != snapshot.sequence).then(|| current.into_owned()))
            })
            .await?;
        let Some(current) = changed else {
            return Ok(true);
        };
        let Some(slot) = &self.slot else {
            return Ok(false);
        };
        self.threads
            .review_context_unchanged(&current, snapshot.sequence, turn_id, Some(&slot.calls))
            .await
    }

    fn validate_tool_context(
        &self,
        snapshot: &ThreadSnapshot,
        turn_id: &TurnId,
        boundary: &ToolCallId,
        call: &ToolCall,
    ) -> Result<(), CoreError> {
        let Some(provider) = &self.harness_context else {
            return Ok(());
        };
        let paths = read_paths_before_call(snapshot, turn_id, boundary);
        let request = crate::HarnessContextRequest {
            scope: crate::HarnessContextScope::Turn {
                session_id: &snapshot.session_id,
                thread_id: &snapshot.thread_id,
                turn_id,
            },
            read_paths: &paths,
        };
        provider.validate_tool_context(&request, call)
    }

    async fn prepare_review(
        &self,
        snapshot: &ThreadSnapshot,
        turn_id: &TurnId,
        item_id: &ItemId,
        call: &ToolCall,
    ) -> Result<ash_action_policy::ActionReviewRequest, CoreError> {
        let control_broker = self
            .code_mode
            .as_ref()
            .filter(|broker| broker.owns_control_binding(call, call_binding(snapshot, item_id)));
        let facts = self.review_facts(snapshot, turn_id, call)?;
        let (request, evidence) = match control_broker {
            Some(broker) => (broker.prepare_control(call)?, Vec::new()),
            None => (
                self.tools.prepare_with_facts(call, &facts).await?,
                self.tools.review_evidence(call)?,
            ),
        };
        self.complete_review_input(snapshot, turn_id, item_id, request, evidence)
            .await
    }

    fn review_facts(
        &self,
        snapshot: &ThreadSnapshot,
        turn_id: &TurnId,
        call: &ToolCall,
    ) -> Result<ToolExecutionFacts, CoreError> {
        let facts = ToolExecutionFacts::for_turn(
            snapshot,
            turn_id,
            self.tools
                .definitions()
                .into_iter()
                .map(|definition| definition.name),
        )?;
        if !facts.allows_tool(&call.name) {
            return Err(CoreError::Policy(format!(
                "Tool '{}' is outside the current capability scope",
                call.name
            )));
        }
        Ok(facts.with_image_input(self.threads.turn_image_input(&snapshot.thread_id, turn_id)))
    }

    async fn complete_review_input(
        &self,
        snapshot: &ThreadSnapshot,
        turn_id: &TurnId,
        item_id: &ItemId,
        request: ash_action_policy::ActionReviewRequest,
        mut evidence: Vec<ash_protocol::ReviewEvidence>,
    ) -> Result<ash_action_policy::ActionReviewRequest, CoreError> {
        let mode = snapshot
            .turns
            .iter()
            .find(|turn| &turn.turn_id == turn_id)
            .ok_or_else(|| CoreError::Journal("tool review has no owning Turn".into()))?
            .execution_approach();
        let request = constrain_analysis_review(request, mode)?;
        if let Some(environment) = &self.review_environment {
            evidence.extend(environment.evidence(&snapshot.thread_id, &request).await?);
        }
        attach_review_context(request, &self.threads, snapshot, item_id, evidence).await
    }

    async fn prepare_review_or_record_failure(
        &self,
        snapshot: &ThreadSnapshot,
        turn_id: &TurnId,
        item_id: &ItemId,
        call: &ToolCall,
    ) -> Result<Option<ash_action_policy::ActionReviewRequest>, CoreError> {
        match self.prepare_review(snapshot, turn_id, item_id, call).await {
            Ok(review) => Ok(Some(review)),
            Err(error @ (CoreError::InvalidInput(_) | CoreError::Policy(_))) => {
                self.record_failure(
                    &snapshot.thread_id,
                    turn_id,
                    call.id.clone(),
                    format!("tool preparation rejected: {error}"),
                )
                .await?;
                Ok(None)
            }
            Err(error) => Err(error),
        }
    }

    async fn enforce_rejection_circuit_breaker(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> Result<(), CoreError> {
        self.threads
            .with_thread_snapshot(thread_id, |snapshot| {
                match rejection_circuit_breaker(&snapshot.items, turn_id) {
                    Some(reason) => Err(CoreError::PolicyCircuitBreaker(reason)),
                    None => Ok(()),
                }
            })
            .await
    }

    async fn execute(
        &self,
        context: &ToolExecutionContext<'_>,
        call: ToolCall,
        reviewed: &ash_action_policy::ActionReviewRequest,
        authorization: ToolAuthorization,
    ) -> Result<ToolSchedulingProgress, CoreError> {
        let definitions = self.tools.definitions();
        let authorization = self
            .threads
            .with_thread_snapshot(context.thread_id(), |snapshot| {
                // A permission grant never changes the work mode. Investigation processes retain the
                // read-only sandbox even when a deterministic rule or approval would allow more access.
                let authorization = match (reviewed.action().kind(), reviewed.sandbox()) {
                    (
                        ash_protocol::ActionKind::LocalProcess(_),
                        ash_action_policy::SandboxCompatibility::Supported(policy),
                    ) => {
                        let turn = snapshot
                            .turns
                            .iter()
                            .find(|turn| &turn.turn_id == context.turn_id())
                            .ok_or_else(|| {
                                CoreError::Journal("tool execution has no owning Turn".into())
                            })?;
                        if turn.execution_approach().is_analysis() {
                            ToolAuthorization::Sandboxed(*policy)
                        } else {
                            authorization
                        }
                    }
                    _ => authorization,
                };
                if !ToolExecutionFacts::allows_in_turn(
                    &snapshot,
                    context.turn_id(),
                    definitions.into_iter().map(|definition| definition.name),
                    &call.name,
                )? {
                    return Err(CoreError::Policy(format!(
                        "Tool '{}' is outside the current capability scope",
                        call.name
                    )));
                }
                Ok(authorization)
            })
            .await?;
        let tool_name = call.name.to_string();
        let tool_call_id = call.id.clone();
        let orchestrator = ToolExecutionOrchestrator::new(
            Arc::clone(&self.threads),
            Arc::clone(&self.tools),
            Arc::clone(&self.policy),
            self.review_environment.clone(),
            Arc::clone(&self.updates),
            Arc::clone(&self.execution_observer),
        );
        let control_broker = self
            .code_mode
            .as_ref()
            .filter(|broker| broker.owns_control_binding(&call, context.binding))
            .cloned();
        if control_broker.is_none()
            && let Some(request) = self.tools.execution_interaction(&call)?
        {
            if !matches!(request, AgentRequest::DynamicTool { call: ref dynamic } if dynamic.call_id == call.id && dynamic.name == call.name)
            {
                return Err(CoreError::Policy(
                    "tool execution interaction must preserve Tool Call identity".into(),
                ));
            }
            if let Some(slot) = &self.slot {
                slot.request_interaction();
            }
            context.wait_for_commit().await?;
            orchestrator
                .register_execution(context, &call, reviewed, &authorization)
                .await?;
            self.threads
                .request_turn_interaction_on_path(
                    context.thread_id(),
                    context.turn_id(),
                    RequestTurnInteraction {
                        request_id: self.threads.next_interaction_request_id(),
                        item_id: Some(context.item_id().clone()),
                        request,
                        deadline: None,
                    },
                    context.timing.path(),
                )
                .await?;
            return Ok(ToolSchedulingProgress::WaitingForCapability);
        }
        let hook_decision = self
            .hooks
            .before_tool(
                &BeforeToolHookRequest {
                    session_id: context.session_id().clone(),
                    thread_id: context.thread_id().clone(),
                    turn_id: context.turn_id().clone(),
                    tool_call_id: tool_call_id.clone(),
                    tool_name: tool_name.clone(),
                    tool_input: call.arguments.clone(),
                },
                context.cancellation(),
            )
            .await?;
        if let BeforeToolHookDecision::Deny { reason } = hook_decision {
            self.record_failure(context.thread_id(), context.turn_id(), tool_call_id, reason)
                .await?;
            return Ok(ToolSchedulingProgress::Complete);
        }
        let completion = match control_broker {
            Some(broker) => {
                let control_call = call.clone();
                let updates = Arc::clone(&self.updates);
                let hooks = Arc::clone(&self.hooks);
                orchestrator
                    .execute_core_control(context, call, reviewed, authorization, async || {
                        broker
                            .execute(
                                context,
                                &control_call,
                                updates,
                                hooks,
                                Arc::clone(&self.execution_observer),
                            )
                            .await
                    })
                    .await?
            }
            None => {
                orchestrator
                    .execute(context, call, reviewed, authorization)
                    .await?
            }
        };
        match completion {
            ToolExecutionCompletion::Complete => {
                self.run_after_tool(context, &tool_call_id, tool_name)
                    .await?;
                Ok(ToolSchedulingProgress::Complete)
            }
            ToolExecutionCompletion::PolicyRejected => {
                self.run_after_tool(context, &tool_call_id, tool_name)
                    .await?;
                self.enforce_rejection_circuit_breaker(context.thread_id(), context.turn_id())
                    .await?;
                Ok(ToolSchedulingProgress::Complete)
            }
            ToolExecutionCompletion::WaitingForApproval => {
                Ok(ToolSchedulingProgress::WaitingForApproval)
            }
        }
    }

    async fn run_after_tool(
        &self,
        context: &ToolExecutionContext<'_>,
        tool_call_id: &ToolCallId,
        tool_name: String,
    ) -> Result<(), CoreError> {
        let outcome = self
            .threads
            .with_thread_snapshot(context.thread_id(), |snapshot| {
                Ok(snapshot
                    .items
                    .iter()
                    .rev()
                    .find_map(|item| match item {
                        ash_protocol::ThreadItem::ToolResult {
                            tool_call_id: result_id,
                            is_error,
                            ..
                        } if result_id == tool_call_id => Some(if *is_error {
                            ToolExecutionOutcome::Failed
                        } else {
                            ToolExecutionOutcome::Succeeded
                        }),
                        _ => None,
                    })
                    .unwrap_or(ToolExecutionOutcome::Failed))
            })
            .await?;
        self.hooks
            .after_tool(
                &AfterToolHookRequest {
                    session_id: context.session_id().clone(),
                    thread_id: context.thread_id().clone(),
                    turn_id: context.turn_id().clone(),
                    tool_call_id: tool_call_id.clone(),
                    tool_name,
                    outcome,
                },
                context.cancellation(),
            )
            .await
    }

    async fn record_failure(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        tool_call_id: ToolCallId,
        message: impl Into<String>,
    ) -> Result<(), CoreError> {
        self.wait_for_publication().await?;
        if let Some(slot) = &self.slot {
            slot.wait().await?;
        }
        self.threads
            .record_tool_result(
                thread_id,
                turn_id,
                RecordToolResultRequest {
                    tool_call_id,
                    output: ToolCallOutput::Failure(message.into()),
                },
            )
            .await?;
        Ok(())
    }
}

fn constrain_analysis_review(
    request: ash_action_policy::ActionReviewRequest,
    mode: ash_protocol::TaskExecution,
) -> Result<ash_action_policy::ActionReviewRequest, CoreError> {
    use ash_action_policy::SandboxCompatibility;
    use ash_protocol::ActionKind;
    use ash_protocol::CapabilityKind;
    if !mode.is_analysis() {
        return Ok(request);
    }
    if matches!(request.action().kind(), ActionKind::LocalProcess(_)) {
        if !matches!(request.sandbox(), SandboxCompatibility::Supported(_)) {
            return Err(CoreError::Policy(
                "Plan and Ask require an available read-only process sandbox".into(),
            ));
        }
        return Ok(request.with_sandbox(SandboxCompatibility::Supported(
            ash_sandboxing::SandboxPolicy::new(
                ash_sandboxing::FileSystemAccess::ReadOnly,
                ash_sandboxing::NetworkAccess::Denied,
            ),
        )));
    }
    let isolated_control = request.provenance().source()
        == &ash_protocol::ActionSource::BuiltInTool
        && request.provenance().source_id() == "code-mode";
    if !isolated_control
        && (matches!(
            request.action().kind(),
            ActionKind::FileSystemMutation | ActionKind::ExternalServiceMutation
        ) || request
            .action()
            .required_capabilities()
            .iter()
            .any(|capability| {
                matches!(
                    capability.kind(),
                    CapabilityKind::FileWrite
                        | CapabilityKind::ExternalMutation
                        | CapabilityKind::SystemConfiguration
                        | CapabilityKind::UserInterface
                        | CapabilityKind::ProcessSpawn
                )
            }))
    {
        return Err(CoreError::Policy("Plan and Ask are read-only. Submit a separate request to change files or external state.".into()));
    }
    Ok(request)
}

struct PendingToolCall {
    item_id: ItemId,
    call: ToolCall,
    binding: Option<ash_protocol::ToolCallBinding>,
}

fn call_binding<'a>(
    snapshot: &'a ThreadSnapshot,
    item_id: &ItemId,
) -> Option<&'a ash_protocol::ToolCallBinding> {
    snapshot.items.iter().find_map(|item| match item {
        ThreadItem::ToolCall {
            item_id: candidate,
            binding,
            ..
        } if candidate == item_id => binding.as_ref(),
        _ => None,
    })
}

fn next_pending_call(
    snapshot: &ThreadSnapshot,
    turn_id: &TurnId,
    target_tool_call_id: Option<&ToolCallId>,
) -> Result<Option<PendingToolCall>, CoreError> {
    let mut pending = snapshot.pending_tool_calls(turn_id);
    let item = match target_tool_call_id {
        Some(target) => pending.find(|item| matches!(item, ThreadItem::ToolCall { tool_call_id, .. } if tool_call_id == target)),
        None => pending.last(),
    };
    item.map(pending_call).transpose().map(Option::flatten)
}

fn pending_call(item: &ThreadItem) -> Result<Option<PendingToolCall>, CoreError> {
    if let ThreadItem::ToolCall {
        item_id,
        tool_call_id,
        name,
        arguments_json,
        binding,
        ..
    } = item
    {
        let arguments = serde_json::from_str(arguments_json).map_err(|error| {
            CoreError::Journal(format!(
                "durable Tool Call {} has invalid arguments: {error}",
                tool_call_id
            ))
        })?;
        return Ok(Some(PendingToolCall {
            item_id: item_id.clone(),
            call: ToolCall {
                id: tool_call_id.clone(),
                name: name.clone(),
                arguments,
            },
            binding: binding.clone(),
        }));
    }
    Ok(None)
}

fn resolved_approval<'a>(
    resolved: &'a [crate::ResolvedTurnInteraction],
    turn_id: &TurnId,
    item_id: &ItemId,
) -> Option<(
    &'a ash_protocol::RequestId,
    &'a ash_protocol::ActionApprovalRequest,
    ActionApprovalDecision,
)> {
    resolved.iter().rev().find_map(|resolved| {
        if &resolved.turn_id != turn_id || resolved.interaction.item_id.as_ref() != Some(item_id) {
            return None;
        }
        match (&resolved.interaction.request, &resolved.response) {
            (AgentRequest::Approval { request }, AgentResponse::Approval { response }) => {
                Some((&resolved.interaction.request_id, request, response.decision))
            }
            _ => None,
        }
    })
}

fn resolved_execution_interaction<'a>(
    resolved: &'a [crate::ResolvedTurnInteraction],
    turn_id: &TurnId,
    item_id: &ItemId,
    call: &ToolCall,
) -> Option<(&'a AgentRequest, &'a AgentResponse)> {
    resolved.iter().rev().find_map(|resolved| {
        if &resolved.turn_id != turn_id || resolved.interaction.item_id.as_ref() != Some(item_id) {
            return None;
        }
        match (&resolved.interaction.request, &resolved.response) {
            (
                AgentRequest::ToolResultReview { request },
                response @ AgentResponse::ToolResultReview { .. },
            ) if request.tool_call_id == call.id && request.tool_name == call.name => {
                Some((&resolved.interaction.request, response))
            }
            (
                AgentRequest::DynamicTool { call: request },
                response @ AgentResponse::DynamicTool { response: result },
            ) if request.call_id == call.id
                && request.name == call.name
                && result.call_id == call.id =>
            {
                Some((&resolved.interaction.request, response))
            }
            _ => None,
        }
    })
}

#[cfg(test)]
#[path = "tool_scheduler_tests.rs"]
mod tests;

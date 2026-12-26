use super::*;
use ash_protocol::ApprovalMode;
use tokio::sync::Notify;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Case {
    Finished,
    InFlight,
    ChangedArguments,
    ChangedEvidence,
    ChangedPolicyDecision,
    Manual,
    Local,
    Explicit,
    Discarded,
}

struct Probe {
    case: Case,
    model_done: AtomicBool,
    started: Notify,
    rechecked: Notify,
    early: AtomicUsize,
    ordinary: AtomicUsize,
    applied: Arc<AtomicUsize>,
}

impl ModelService for Probe {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        sink: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            if self.model_done.load(Ordering::SeqCst) {
                return Ok(text_response("done"));
            }
            let mut call = ToolCall {
                id: ToolCallId::new("call").unwrap(),
                name: ToolName::new("weather").unwrap(),
                arguments: json!({"city":"Paris"}),
            };
            let sink = sink.unwrap();
            for _ in 0..2 {
                sink.emit(ModelStreamEvent::ToolCallCompleted(call.clone()))?;
            }
            if !matches!(self.case, Case::Manual | Case::Local | Case::Explicit) {
                // A scheduler which starts the review only on commit deadlocks here.
                self.started.notified().await;
            }
            assert_eq!(self.applied.load(Ordering::SeqCst), 0);
            self.model_done.store(true, Ordering::SeqCst);
            if self.case == Case::Discarded {
                return Err(CoreError::ModelInvalidResponse);
            }
            if self.case == Case::ChangedArguments {
                call.arguments = json!({"city":"Tokyo"});
            }
            let mut output = if self.case == Case::ChangedEvidence {
                text_response("material new evidence").output
            } else {
                Vec::new()
            };
            output.push(ResponseItem::ToolCall(call));
            Ok(ModelResponse {
                output,
                usage: None,
                billing: None,
                stop_reason: StopReason::ToolUse,
            })
        })
    }
}

impl ActionPolicyService for Probe {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        context: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            if self.case == Case::Local {
                return SandboxActionPolicyService
                    .decide_async(context, request, cancellation)
                    .await;
            }
            let committed = self.model_done.load(Ordering::SeqCst);
            if committed {
                self.rechecked.notify_one();
            }
            let mut approval = ash_action_policy::ApprovalRequest::new(
                request.action().digest().clone(),
                request.action().required_capabilities().clone(),
                "check approval",
            );
            if self.case == Case::Explicit
                || (committed && self.case == Case::ChangedPolicyDecision)
            {
                approval = approval.require_explicit_confirmation();
            }
            Ok(ExecutionDecision::AskUser(approval))
        })
    }

    fn prefetch_approval<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> Option<core_api::PolicyFuture<'a, core_api::DeferredApproval>> {
        Some(Box::pin(async move {
            self.early.fetch_add(1, Ordering::SeqCst);
            self.started.notify_one();
            if self.case == Case::InFlight {
                self.rechecked.notified().await;
            }
            let applied = self.applied.clone();
            let finish: core_api::DeferredApproval = Box::new(move |request| {
                applied.fetch_add(1, Ordering::SeqCst);
                let SandboxCompatibility::Supported(policy) = request.sandbox() else {
                    panic!("weather requires a sandbox");
                };
                Ok(ExecutionDecision::RunSandboxed(*policy))
            });
            Ok(finish)
        }))
    }

    fn review_approval_async<'a>(
        &'a self,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
        _: Option<ash_utils_critical_path::ReviewExecution>,
    ) -> core_api::PolicyFuture<'a, Option<ExecutionDecision>> {
        self.ordinary.fetch_add(1, Ordering::SeqCst);
        Box::pin(async { Ok(None) })
    }
}

async fn run(case: Case, expected_counts: (usize, usize, usize), executed: bool) {
    let mode = if case == Case::Manual {
        ApprovalMode::Manual
    } else {
        ApprovalMode::Auto
    };
    let (threads, thread, turn) = started_turn_with_profile(
        ash_protocol::ToolMode::Direct,
        Arc::new(InMemoryThreadStore::default()),
        None,
        None,
        mode,
    )
    .await;
    let probe = Arc::new(Probe {
        case,
        model_done: Default::default(),
        started: Notify::new(),
        rechecked: Notify::new(),
        early: Default::default(),
        ordinary: Default::default(),
        applied: Default::default(),
    });
    let executor = TurnExecutor::new(
        threads.clone(),
        probe.clone(),
        Arc::new(WeatherTool),
        probe.clone(),
    );
    let token = CancellationSource::new().token();
    let outcome = tokio::time::timeout(
        Duration::from_secs(5),
        executor.execute(&thread, &turn, &token),
    )
    .await
    .expect("the review should overlap the main response")
    .unwrap();
    let snapshot = threads.read_thread(&thread).await.unwrap();
    assert_eq!(
        snapshot
            .items
            .iter()
            .any(|item| matches!(item, ThreadItem::ToolResult { text, .. } if text == "sunny")),
        executed,
        "{case:?}"
    );
    assert_eq!(
        matches!(
            outcome,
            super::super::TurnExecutionOutcome::WaitingForApproval
        ),
        !executed && case != Case::Discarded,
        "{case:?}"
    );
    assert_eq!(
        (
            probe.early.load(Ordering::SeqCst),
            probe.ordinary.load(Ordering::SeqCst),
            probe.applied.load(Ordering::SeqCst)
        ),
        expected_counts,
        "{case:?}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_completed_or_in_flight_review_is_consumed_once_after_commit() {
    for case in [Case::Finished, Case::InFlight] {
        run(case, (1, 0, 1), true).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn different_final_arguments_or_evidence_require_a_fresh_decision() {
    for case in [Case::ChangedArguments, Case::ChangedEvidence] {
        run(case, (1, 1, 0), false).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn discarded_attempts_and_new_explicit_confirmation_never_consume_early_reviews() {
    for case in [Case::ChangedPolicyDecision, Case::Discarded] {
        run(case, (1, 0, 0), false).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn manual_local_and_explicit_decisions_never_start_the_model() {
    for case in [Case::Manual, Case::Local, Case::Explicit] {
        run(case, (0, 0, 0), case == Case::Local).await;
    }
}

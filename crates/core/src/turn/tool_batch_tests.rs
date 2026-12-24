use super::*;
use std::sync::mpsc;

struct BatchTools {
    cancellation: CancellationSource,
    entered: Counter,
    second: mpsc::Sender<()>,
    ready: Mutex<mpsc::Receiver<()>>,
    finished: Mutex<Vec<String>>,
}

impl BatchTools {
    fn new() -> Arc<Self> {
        let (second, ready) = mpsc::channel();
        Arc::new(Self {
            cancellation: CancellationSource::new(),
            entered: Counter::default(),
            second,
            ready: Mutex::new(ready),
            finished: Mutex::default(),
        })
    }
}

impl ToolService for BatchTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        WeatherTool.definitions()
    }

    fn supports_parallel(&self, call: &ToolCall) -> bool {
        call.id.as_str() != "exclusive"
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            WeatherTool
                .prepare_with_facts(call, &crate::ToolExecutionFacts::default())
                .await
        })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a crate::ToolExecutionFacts,
        _: std::sync::Arc<dyn crate::ToolInteractionService>,
        _: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            let id = call.id.as_str();
            if id == "panic" {
                panic!("test tool task failure");
            }
            if id.starts_with("runtime-") {
                let handle = tokio::runtime::Handle::try_current().expect("Tokio blocking task");
                assert_eq!(
                    handle.runtime_flavor(),
                    tokio::runtime::RuntimeFlavor::MultiThread
                );
                assert!(tokio::task::try_id().is_some());
            }
            if id == "first" {
                self.entered.increment();
                self.ready
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(5))
                    .expect("second reader must run before first returns");
            }
            if id == "cancel" {
                self.entered.wait_for(1);
            }
            self.finished.lock().unwrap().push(id.to_owned());
            if id.starts_with("fail-") {
                return Ok(ToolExecutionOutput::Failure("failure".into()));
            }
            if id == "cancel" {
                self.cancellation.cancel();
                self.second.send(()).unwrap();
            }
            if id == "second" {
                self.second.send(()).unwrap();
                return Ok(ToolExecutionOutput::Failure("second failed".into()));
            }
            Ok(ToolExecutionOutput::Success(id.into()))
        })
    }
}

fn response(ids: &[&str]) -> ModelResponse {
    ModelResponse {
        output: ids
            .iter()
            .map(|id| {
                ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new(*id).unwrap(),
                    name: ToolName::new("weather").unwrap(),
                    arguments: json!({"city": id}),
                })
            })
            .collect(),
        usage: None,
        billing: None,
        stop_reason: StopReason::ToolUse,
    }
}

#[tokio::test]
async fn parallel_readers_commit_in_model_order_before_exclusive_work() {
    let (threads, thread, turn) = started_turn().await;
    let ids = ["first", "second", "exclusive", "last"];
    let model = Arc::new(ScriptedModel::new([
        Ok(response(&ids)),
        Ok(text_response("done")),
    ]));
    let tools = BatchTools::new();
    let log = Arc::new(ToolLifecycleLog::default());
    let mut builder = ash_extension_api::ExtensionRegistryBuilder::new();
    builder.tool_lifecycle_contributor("test", log.clone());
    threads
        .install_extensions(Arc::new(builder.build()))
        .unwrap();
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        tools.clone(),
        Arc::new(SandboxActionPolicyService),
    );
    executor.start(&thread, &turn).await.unwrap();
    wait_for_turn_status(&threads, &thread, &turn, TurnStatus::Completed).await;
    assert_eq!(
        *tools.finished.lock().unwrap(),
        ["second", "first", "exclusive", "last"]
    );
    assert_eq!(
        {
            let mut events = log.0.lock().unwrap().clone();
            events[..2].sort();
            events
        },
        [
            "started:first",
            "started:second",
            "completed:first:false",
            "completed:second:true",
            "started:exclusive",
            "completed:exclusive:false",
            "started:last",
            "completed:last:false",
        ]
    );
    let requests = model.requests();
    assert_eq!(requests.len(), 2);
    let results = requests[1]
        .input
        .iter()
        .filter_map(|item| match item {
            InputItem::ToolResult(result) => Some(result.call_id.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results, ids);
    let terminal = terminal_path(&profiles, &turn, TurnExecutionTerminalState::Completed);
    let dispatch = milestones.try_recv().unwrap();
    assert!(
        matches!(dispatch.source, MilestoneSource::DirectToolStart { call_id, .. } if matches!(call_id.as_str(), "first" | "second"))
    );
    assert_same_start(dispatch.snapshot, terminal);
    assert_eq!(terminal.durations.sampling_requests, 2);
}

#[tokio::test]
async fn cancellation_drains_readers_without_dispatching_the_next_call() {
    let (threads, thread, turn) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([Ok(response(&[
        "first",
        "cancel",
        "exclusive",
    ]))]));
    let tools = BatchTools::new();
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        tools.clone(),
        Arc::new(SandboxActionPolicyService),
    );
    assert!(matches!(
        executor
            .execute(&thread, &turn, &tools.cancellation.token())
            .await,
        Err(CoreError::Cancelled(_))
    ));
    assert_eq!(*tools.finished.lock().unwrap(), ["cancel", "first"]);
    let snapshot = threads.read_thread(&thread).await.unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Interrupted);
    assert!(
        !snapshot
            .started_tool_calls
            .contains(&ToolCallId::new("exclusive").unwrap())
    );
    assert_eq!(model.requests().len(), 1);
}

struct AskFor(ActionDigest);

impl ActionPolicyService for AskFor {
    fn revision(&self) -> String {
        SandboxActionPolicyService.revision()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            if request.action().digest() == &self.0 {
                Ok(ExecutionDecision::AskUser(
                    ash_action_policy::ApprovalRequest::new(
                        request.action().digest().clone(),
                        request.action().required_capabilities().clone(),
                        "confirm weather",
                    ),
                ))
            } else {
                SandboxActionPolicyService
                    .decide_async(None, request, cancellation)
                    .await
            }
        })
    }
}

#[tokio::test]
async fn approval_allows_independent_readers_and_resume_skips_completed_calls() {
    let (threads, thread, turn) = started_turn().await;
    let ids = ["before", "approval", "after"];
    let model = Arc::new(ScriptedModel::new([
        Ok(response(&ids)),
        Ok(text_response("done")),
    ]));
    let tools = BatchTools::new();
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        tools.clone(),
        Arc::new(AskFor(digest("approval").await)),
    );
    let token = CancellationSource::new().token();
    assert!(matches!(
        executor.execute(&thread, &turn, &token).await.unwrap(),
        TurnExecutionOutcome::WaitingForApproval
    ));
    let snapshot = threads.read_thread(&thread).await.unwrap();
    assert_eq!(snapshot.started_tool_calls.len(), 2);
    assert!(
        !snapshot
            .started_tool_calls
            .contains(&ToolCallId::new("approval").unwrap())
    );
    assert_eq!(tools.finished.lock().unwrap().len(), 2);
    assert_eq!(model.requests().len(), 1);
    activity_tests::approve_once(&threads, &snapshot, &turn).await;
    executor.execute(&thread, &turn, &token).await.unwrap();
    let mut finished = tools.finished.lock().unwrap().clone();
    finished[..2].sort();
    assert_eq!(finished, ["after", "before", "approval"]);
    let requests = model.requests();
    let results = requests[1]
        .input
        .iter()
        .filter_map(|item| match item {
            InputItem::ToolResult(result) => Some(result.call_id.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results, ids);
    assert_eq!(model.requests().len(), 2);
}

#[tokio::test]
async fn disabled_parallel_profile_keeps_even_opted_in_tools_serial() {
    let tools = BatchTools::new();
    let mut profile = crate::tool_profile::snapshot_tool_profile(&tools.definitions()).unwrap();
    profile.parallel_tool_calls = false;
    let (threads, thread, turn) = started_turn_with_profile(
        ash_protocol::ToolMode::Direct,
        Arc::new(InMemoryThreadStore::default()),
        None,
        Some(profile),
        ash_protocol::ApprovalMode::Manual,
    )
    .await;
    let model = Arc::new(ScriptedModel::new([
        Ok(response(&["a", "b"])),
        Ok(text_response("done")),
    ]));
    let log = Arc::new(ToolLifecycleLog::default());
    let mut builder = ash_extension_api::ExtensionRegistryBuilder::new();
    builder.tool_lifecycle_contributor("test", log.clone());
    threads
        .install_extensions(Arc::new(builder.build()))
        .unwrap();
    let executor = TurnExecutor::new(
        threads,
        model.clone(),
        tools,
        Arc::new(SandboxActionPolicyService),
    );
    executor
        .execute(&thread, &turn, &CancellationSource::new().token())
        .await
        .unwrap();
    assert!(!model.requests()[0].parallel_tool_calls);
    assert_eq!(
        *log.0.lock().unwrap(),
        [
            "started:a",
            "completed:a:false",
            "started:b",
            "completed:b:false"
        ]
    );
}

#[tokio::test]
async fn a_group_cannot_dispatch_past_the_repeated_failure_limit() {
    let (threads, thread, turn) = started_turn().await;
    let mut calls = response(&["fail-1", "fail-2", "fail-3", "fail-4", "fail-5", "fail-6"]);
    for item in &mut calls.output {
        if let ResponseItem::ToolCall(call) = item {
            call.arguments = json!({"city":"Paris"});
        }
    }
    let tools = BatchTools::new();
    let executor = TurnExecutor::new(
        threads,
        Arc::new(ScriptedModel::new([Ok(calls)])),
        tools.clone(),
        Arc::new(SandboxActionPolicyService),
    );
    assert!(matches!(
        executor
            .execute(&thread, &turn, &CancellationSource::new().token())
            .await,
        Err(CoreError::ToolRepetition(_))
    ));
    let finished = tools.finished.lock().unwrap();
    assert_eq!(finished.len(), 5);
    assert!(!finished.iter().any(|id| id == "fail-6"));
}

async fn digest(id: &str) -> ActionDigest {
    let ResponseItem::ToolCall(call) = &response(&[id]).output[0] else {
        unreachable!()
    };
    WeatherTool
        .prepare_with_facts(call, &crate::ToolExecutionFacts::default())
        .await
        .unwrap()
        .action()
        .digest()
        .clone()
}

#[derive(Default)]
struct Counter(Mutex<usize>, std::sync::Condvar);

impl Counter {
    fn increment(&self) {
        *self.0.lock().unwrap() += 1;
        self.1.notify_all();
    }

    fn wait_for(&self, target: usize) {
        let (count, _) = self
            .1
            .wait_timeout_while(self.0.lock().unwrap(), Duration::from_secs(5), |count| {
                *count < target
            })
            .unwrap();
        let actual = *count;
        drop(count);
        assert!(actual >= target, "expected {target} workers, saw {actual}");
    }
}

#[derive(Default)]
struct ConcurrentChecks {
    checks: Counter,
    starts: Counter,
}

const READERS: [&str; 10] = ["slow", "b", "c", "d", "e", "f", "g", "h", "i", "j"];

impl ActionPolicyService for ConcurrentChecks {
    fn revision(&self) -> String {
        SandboxActionPolicyService.revision()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            self.checks.increment();
            self.checks.wait_for(READERS.len());
            if request.action().digest() == &digest("slow").await {
                self.starts.wait_for(READERS.len() - 1);
            }
            SandboxActionPolicyService
                .decide_async(None, request, cancellation)
                .await
        })
    }
}

#[async_trait::async_trait]
impl crate::TurnExecutionObserver for ConcurrentChecks {
    async fn will_execute(&self, _: &crate::TurnExecutionStarted) -> Result<(), CoreError> {
        Ok(())
    }
    async fn did_finish(&self, _: &crate::TurnExecutionFinished) {}

    async fn tool_will_execute(
        &self,
        _: &crate::TurnToolExecutionStarted,
    ) -> Result<(), CoreError> {
        self.starts.increment();
        core_api::run_sync_callback(|| self.starts.wait_for(READERS.len()));
        Ok(())
    }
}

#[tokio::test]
async fn slow_permission_check_does_not_block_sibling_registration_or_force_review_retries() {
    let (threads, thread, turn) = started_turn_with_profile(
        ash_protocol::ToolMode::Direct,
        Arc::new(InMemoryThreadStore::default()),
        None,
        None,
        ash_protocol::ApprovalMode::Auto,
    )
    .await;
    let checks = Arc::new(ConcurrentChecks::default());
    let model = Arc::new(ScriptedModel::new([
        Ok(response(&READERS)),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(threads.clone(), model, BatchTools::new(), checks.clone())
        .with_execution_observer(checks.clone());
    executor
        .execute(&thread, &turn, &CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(*checks.checks.0.lock().unwrap(), READERS.len());
    assert_eq!(*checks.starts.0.lock().unwrap(), READERS.len());
    assert_eq!(
        threads
            .read_thread(&thread)
            .await
            .unwrap()
            .started_tool_calls
            .len(),
        READERS.len()
    );
}

#[tokio::test]
async fn concurrent_approval_requests_suspend_one_at_a_time_in_call_order() {
    let (threads, thread, turn) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([
        Ok(response(&["a", "b"])),
        Ok(text_response("done")),
    ]));
    let tools = BatchTools::new();
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        tools.clone(),
        Arc::new(activity_tests::AskPolicy),
    );
    let token = CancellationSource::new().token();
    for completed in 0..2 {
        assert!(matches!(
            executor.execute(&thread, &turn, &token).await.unwrap(),
            TurnExecutionOutcome::WaitingForApproval
        ));
        let snapshot = threads.read_thread(&thread).await.unwrap();
        assert_eq!(snapshot.started_tool_calls.len(), completed);
        activity_tests::approve_once(&threads, &snapshot, &turn).await;
    }
    executor.execute(&thread, &turn, &token).await.unwrap();
    assert_eq!(*tools.finished.lock().unwrap(), ["a", "b"]);
}

struct CancelAtStart {
    cancellation: CancellationSource,
    before_registration: bool,
    finishes: AtomicUsize,
}

impl ActionPolicyService for CancelAtStart {
    fn revision(&self) -> String {
        SandboxActionPolicyService.revision()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        token: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            SandboxActionPolicyService
                .decide_async(None, request, token)
                .await
        })
    }

    fn validate_execution_async<'a>(
        &'a self,
        _: &'a core_api::ActionPolicyContext<'_>,
        _: &'a ActionReviewRequest,
        _: ash_protocol::ToolExecutionAuthority,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ()> {
        Box::pin(async move {
            if self.before_registration {
                self.cancellation.cancel();
            }
            Ok(())
        })
    }
}

#[async_trait::async_trait]
impl crate::TurnExecutionObserver for CancelAtStart {
    async fn will_execute(&self, _: &crate::TurnExecutionStarted) -> Result<(), CoreError> {
        Ok(())
    }
    async fn did_finish(&self, _: &crate::TurnExecutionFinished) {}

    async fn tool_will_execute(
        &self,
        _: &crate::TurnToolExecutionStarted,
    ) -> Result<(), CoreError> {
        self.cancellation.cancel();
        Ok(())
    }

    async fn tool_did_finish(&self, event: &crate::TurnToolExecutionFinished) {
        assert!(!event.outcome_unknown);
        assert!(!event.completed_without_review);
        self.finishes.fetch_add(1, Ordering::SeqCst);
    }
}

#[tokio::test]
async fn cancellation_during_permission_validation_or_start_observation_prevents_dispatch() {
    for before_registration in [true, false] {
        let (threads, thread, turn) = started_turn().await;
        let tools = BatchTools::new();
        let checks = Arc::new(CancelAtStart {
            cancellation: CancellationSource::new(),
            before_registration,
            finishes: AtomicUsize::new(0),
        });
        let model = Arc::new(ScriptedModel::new([Ok(response(&["a", "b"]))]));
        let executor = TurnExecutor::new(threads.clone(), model, tools.clone(), checks.clone())
            .with_execution_observer(checks.clone());
        assert!(matches!(
            executor
                .execute(&thread, &turn, &checks.cancellation.token())
                .await,
            Err(CoreError::Cancelled(_))
        ));
        assert!(tools.finished.lock().unwrap().is_empty());
        let starts = threads
            .read_thread(&thread)
            .await
            .unwrap()
            .started_tool_calls
            .len();
        assert_eq!(starts == 0, before_registration);
        assert_eq!(checks.finishes.load(Ordering::SeqCst), starts);
    }
}

#[test]
fn direct_dispatch_from_an_existing_tokio_runtime_handles_single_and_parallel_calls() {
    let caller = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    caller.block_on(async {
        let (threads, thread, turn) = started_turn().await;
        let model = Arc::new(ScriptedModel::new([
            Ok(response(&["runtime-single"])),
            Ok(response(&["runtime-a", "runtime-b"])),
            Ok(text_response("done")),
        ]));
        let tools = BatchTools::new();
        let executor = TurnExecutor::new(
            threads,
            model,
            tools.clone(),
            Arc::new(SandboxActionPolicyService),
        );
        executor
            .execute(&thread, &turn, &CancellationSource::new().token())
            .await
            .unwrap();
        let mut finished = tools.finished.lock().unwrap().clone();
        finished[1..].sort();
        assert_eq!(finished, ["runtime-single", "runtime-a", "runtime-b"]);
    });
}

#[tokio::test]
async fn failed_tokio_task_drains_siblings_before_returning_the_dispatch_error() {
    let (threads, thread, turn) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([Ok(response(&[
        "panic",
        "sibling",
        "exclusive",
    ]))]));
    let tools = BatchTools::new();
    let executor = TurnExecutor::new(
        threads,
        model,
        tools.clone(),
        Arc::new(SandboxActionPolicyService),
    );
    assert!(matches!(
        executor.execute(&thread, &turn, &CancellationSource::new().token()).await,
        Err(CoreError::Execution(message)) if message.contains("tool dispatch task failed")
    ));
    assert_eq!(*tools.finished.lock().unwrap(), ["sibling"]);
}

struct AsyncHandlers {
    decisions: tokio::sync::Barrier,
    validations: tokio::sync::Barrier,
    executions: tokio::sync::Barrier,
    cancel: Option<CancellationSource>,
}

impl AsyncHandlers {
    async fn meet(barrier: &tokio::sync::Barrier) {
        tokio::time::timeout(Duration::from_secs(5), barrier.wait())
            .await
            .expect("both calls must reach the async boundary");
    }
}

impl ActionPolicyService for AsyncHandlers {
    fn revision(&self) -> String {
        SandboxActionPolicyService.revision()
    }

    fn decide_async<'a>(
        &'a self,
        context: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        token: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            assert!(context.is_some());
            Self::meet(&self.decisions).await;
            SandboxActionPolicyService
                .decide_async(None, request, token)
                .await
        })
    }

    fn validate_execution_async<'a>(
        &'a self,
        _: &'a core_api::ActionPolicyContext<'_>,
        _: &'a ActionReviewRequest,
        _: ash_protocol::ToolExecutionAuthority,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ()> {
        Box::pin(async move {
            Self::meet(&self.validations).await;
            if let Some(source) = &self.cancel {
                source.cancel();
                return std::future::pending().await;
            }
            Ok(())
        })
    }
}

impl ToolService for AsyncHandlers {
    fn definitions(&self) -> Vec<ToolDefinition> {
        WeatherTool.definitions()
    }
    fn supports_parallel(&self, _: &ToolCall) -> bool {
        true
    }
    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            WeatherTool
                .prepare_with_facts(call, &crate::ToolExecutionFacts::default())
                .await
        })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ToolExecutionFacts,
        interactions: Arc<dyn crate::ToolInteractionService>,
        _: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            if call.id.as_str() == "abandon" {
                let mut pending = interactions.request_user_input_async(RequestUserInput {
                    plan_review: None,
                    questions: vec![UserInputQuestion {
                        required: true,
                        id: "city".into(),
                        header: "City".into(),
                        question: "Which city?".into(),
                        options: Vec::new(),
                        allow_free_form: true,
                        validation: None,
                    }],
                });
                std::future::poll_fn(|cx| {
                    assert!(pending.as_mut().poll(cx).is_pending());
                    std::task::Poll::Ready(())
                })
                .await;
                drop(pending);
            }
            Self::meet(&self.executions).await;
            Ok(ToolExecutionOutput::Success(call.id.to_string()))
        })
    }
}

#[tokio::test]
async fn async_permission_and_tool_futures_progress_together_and_cancel_before_registration() {
    for cancel in [false, true] {
        let (threads, thread, turn) = started_turn().await;
        let source = CancellationSource::new();
        let token = source.token();
        let handlers = Arc::new(AsyncHandlers {
            decisions: tokio::sync::Barrier::new(2),
            validations: tokio::sync::Barrier::new(2),
            executions: tokio::sync::Barrier::new(2),
            cancel: cancel.then_some(source),
        });
        let model = Arc::new(ScriptedModel::new([
            Ok(response(&["a", "b"])),
            Ok(text_response("done")),
        ]));
        let executor =
            TurnExecutor::new(threads.clone(), model.clone(), handlers.clone(), handlers);
        let outcome = executor.execute(&thread, &turn, &token).await;
        let snapshot = threads.read_thread(&thread).await.unwrap();
        if cancel {
            assert!(matches!(outcome, Err(CoreError::Cancelled(_))));
            assert!(snapshot.started_tool_calls.is_empty());
            assert_eq!(model.requests().len(), 1);
        } else {
            outcome.unwrap();
            assert_eq!(snapshot.started_tool_calls.len(), 2);
            assert_eq!(model.requests().len(), 2);
        }
    }
}

#[tokio::test]
async fn dropped_live_request_releases_the_turn_for_the_tool_result() {
    let (threads, thread, turn) = started_turn().await;
    let handlers = Arc::new(AsyncHandlers {
        decisions: tokio::sync::Barrier::new(1),
        validations: tokio::sync::Barrier::new(1),
        executions: tokio::sync::Barrier::new(1),
        cancel: None,
    });
    let model = Arc::new(ScriptedModel::new([
        Ok(response(&["abandon"])),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(threads.clone(), model, handlers.clone(), handlers);
    executor
        .execute(&thread, &turn, &CancellationSource::new().token())
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread).await.unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Completed);
    assert!(snapshot.turns[0].pending_interaction.is_none());
}

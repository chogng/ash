use super::*;

#[derive(Default)]
pub(super) struct Activity {
    entered: AtomicUsize,
    released: Arc<AtomicUsize>,
}

struct Scope(Arc<AtomicUsize>);

impl Drop for Scope {
    fn drop(&mut self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

impl core_api::TurnExecutionActivity for Activity {
    fn enter(&self) -> Option<Box<dyn Send>> {
        self.entered.fetch_add(1, Ordering::SeqCst);
        Some(Box::new(Scope(Arc::clone(&self.released))))
    }
}

impl Activity {
    pub(super) fn assert_active(&self, count: usize) {
        assert_eq!(
            self.entered.load(Ordering::SeqCst) - self.released.load(Ordering::SeqCst),
            count
        );
    }

    pub(super) fn wait_released(&self, count: usize) {
        let deadline = Instant::now() + Duration::from_secs(3);
        while self.released.load(Ordering::SeqCst) < count {
            assert!(
                Instant::now() < deadline,
                "execution scope was not released"
            );
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(self.released.load(Ordering::SeqCst), count);
    }
}

struct ObservingModel {
    activity: Arc<Activity>,
    model: ScriptedModel,
}

impl ModelService for ObservingModel {
    fn execute_async<'a>(
        &'a self,
        selection: ModelSelection<'a>,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.activity.assert_active(1);
            self.model
                .execute_async(selection, request, cancellation, None)
                .await
        })
    }
}

#[tokio::test]
async fn mailbox_execution_holds_activity_until_success_or_failure() {
    for (response, status) in [
        (Ok(text_response("done")), TurnStatus::Completed),
        (
            Err(CoreError::Execution("provider failed".into())),
            TurnStatus::Failed,
        ),
    ] {
        let (threads, thread_id, turn_id) = started_turn().await;
        let activity = Arc::new(Activity::default());
        let executor = TurnExecutor::without_tools(
            threads.clone(),
            Arc::new(ObservingModel {
                activity: activity.clone(),
                model: ScriptedModel::new([response]),
            }),
        )
        .with_execution_activity(activity.clone());
        executor.start(&thread_id, &turn_id).await.unwrap();
        activity.wait_released(1);
        activity.assert_active(0);
        assert_eq!(
            threads.read_thread(&thread_id).await.unwrap().turns[0].status,
            status
        );
    }
}

pub(super) struct AskPolicy;

struct ApprovedWeatherTool;

impl ToolService for ApprovedWeatherTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        WeatherTool.definitions()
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
        authorization: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a crate::ToolExecutionFacts,
        _: std::sync::Arc<dyn crate::ToolInteractionService>,
        _: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            assert!(matches!(authorization, ToolAuthorization::ApprovedOnce(_)));
            assert_eq!(call.arguments["city"], "Paris");
            Ok(ToolExecutionOutput::Success("sunny".into()))
        })
    }
}

impl ActionPolicyService for AskPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            Ok(ExecutionDecision::AskUser(
                ash_action_policy::ApprovalRequest::new(
                    request.action().digest().clone(),
                    request.action().required_capabilities().clone(),
                    "approval needed",
                ),
            ))
        })
    }
}

pub(super) async fn approve_once(
    threads: &ThreadController,
    snapshot: &crate::ThreadSnapshot,
    turn_id: &TurnId,
) {
    let pending = snapshot
        .turns
        .last()
        .unwrap()
        .pending_interaction
        .as_ref()
        .unwrap();
    threads
        .resolve_turn_interaction(
            &snapshot.thread_id,
            crate::ResolveTurnInteractionRequest {
                command_id: CommandId::new(format!("approve-{}", snapshot.sequence)).unwrap(),
                expected_sequence: SequenceExpectation::Exact(snapshot.sequence),
                turn_id: turn_id.clone(),
                request_id: pending.request_id.clone(),
                response: AgentResponse::Approval {
                    response: ash_protocol::ActionApprovalResponse {
                        decision: ash_protocol::ActionApprovalDecision::ApproveOnce,
                    },
                },
            },
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn tool_turn_keeps_its_profile_across_approval_without_invoking_a_model() {
    let (threads, thread_id, previous) = started_turn().await;
    threads
        .complete_turn(&thread_id, &previous, "done".into())
        .await
        .unwrap();
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let activity = Arc::new(Activity::default());
    let executor = TurnExecutor::new(
        threads.clone(),
        Arc::new(PanickingModel),
        Arc::new(ApprovedWeatherTool),
        Arc::new(AskPolicy),
    )
    .with_execution_activity(activity.clone());
    let call = ToolCall {
        id: ToolCallId::new("weather-tool").unwrap(),
        name: ToolName::new("weather").unwrap(),
        arguments: json!({"city": "Paris"}),
    };
    let turn_id = threads
        .start_tool_turn(
            &thread_id,
            crate::StartToolTurnRequest {
                command_id: CommandId::new("tool-only").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                policy_revision: executor.policy_revision(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                binding: executor
                    .bind_tool_call(&call, ash_protocol::ToolCallCaller::Direct)
                    .unwrap(),
                call,
            },
        )
        .await
        .unwrap()
        .turn_id;
    executor.start(&thread_id, &turn_id).await.unwrap();
    activity.wait_released(1);
    assert!(profiles.try_recv().is_err());
    approve_once(
        &threads,
        &threads.read_thread(&thread_id).await.unwrap(),
        &turn_id,
    )
    .await;
    executor.resume(&thread_id, &turn_id).await.unwrap();
    activity.wait_released(2);
    let profile = profiles.try_recv().unwrap();
    assert_eq!(profile.thread_id, thread_id);
    assert_eq!(profile.turn_id, turn_id);
    assert_eq!(profile.kind, TurnKind::Tool);
    assert_eq!(
        profile.terminal_state,
        TurnExecutionTerminalState::Completed
    );
    let durations = profile.snapshot.unwrap().durations;
    assert_eq!(durations.sampling_requests, 0);
    assert!(durations.tools > Duration::ZERO);
    assert!(durations.user_wait > Duration::ZERO);
    assert!(profiles.try_recv().is_err());
    assert!(milestones.try_recv().is_err());
}

#[tokio::test]
async fn approval_wait_releases_activity_and_resume_reacquires_it() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let activity = Arc::new(Activity::default());
    let executor = TurnExecutor::new(
        threads.clone(),
        Arc::new(ObservingModel {
            activity: activity.clone(),
            model: ScriptedModel::new([
                Ok(ModelResponse {
                    output: vec![
                        ResponseItem::Text("Checking the weather".into()),
                        ResponseItem::ToolCall(ToolCall {
                            id: ToolCallId::new("weather-call").unwrap(),
                            name: ToolName::new("weather").unwrap(),
                            arguments: json!({"city": "Paris"}),
                        }),
                    ],
                    usage: None,
                    billing: None,
                    stop_reason: StopReason::ToolUse,
                }),
                Ok(text_response("done")),
            ]),
        }),
        Arc::new(ApprovedWeatherTool),
        Arc::new(AskPolicy),
    )
    .with_execution_activity(activity.clone());
    executor.start(&thread_id, &turn_id).await.unwrap();
    activity.wait_released(1);
    activity.assert_active(0);
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::WaitingForApproval);
    let text = milestones.try_recv().unwrap();
    assert!(matches!(
        text.source,
        MilestoneSource::AssistantText {
            stream_id: None,
            ..
        }
    ));
    assert!(
        milestones.try_recv().is_err(),
        "waiting does not start the tool"
    );
    assert!(profiles.try_recv().is_err());
    assert_eq!(text.snapshot.durations.user_wait, Duration::ZERO);
    approve_once(&threads, &snapshot, &turn_id).await;
    executor.resume(&thread_id, &turn_id).await.unwrap();
    activity.wait_released(2);
    activity.assert_active(0);
    let tool = milestones.try_recv().unwrap();
    assert_eq!(
        tool.source,
        MilestoneSource::DirectToolStart {
            call_id: ToolCallId::new("weather-call").unwrap(),
            name: ToolName::new("weather").unwrap(),
        }
    );
    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Completed);
    assert!(profiles.try_recv().is_err());
    assert_same_start(tool.snapshot, text.snapshot);
    assert_same_start(tool.snapshot, path);
    assert!(tool.snapshot.durations.user_wait > Duration::ZERO);
    assert_eq!(tool.snapshot.durations.user_wait, path.durations.user_wait);
    assert!(tool.snapshot.durations.tools > Duration::ZERO);
    assert!(path.durations.tools > tool.snapshot.durations.tools);
    assert_eq!(path.durations.sampling_requests, 2);
    assert_eq!(path.durations.sampling_retries, 0);
    assert!(milestones.try_recv().is_err(), "resume must not rearm text");
    assert_eq!(
        threads.read_thread(&thread_id).await.unwrap().turns[0].status,
        TurnStatus::Completed
    );
}

struct PanickingModel;

impl ModelService for PanickingModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            panic!("provider panicked");
        })
    }
}

#[tokio::test]
async fn provider_unwinding_releases_the_execution_scope() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let activity = Arc::new(Activity::default());
    let executor = TurnExecutor::without_tools(threads, Arc::new(PanickingModel))
        .with_execution_activity(activity.clone());
    assert!(
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            ash_async_utils::block_on(executor.execute(
                &thread_id,
                &turn_id,
                &CancellationSource::new().token(),
            ))
        }))
        .is_err()
    );
    activity.assert_active(0);
    assert_eq!(activity.released.load(Ordering::SeqCst), 1);
}

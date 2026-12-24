use super::*;

#[tokio::test]
async fn side_chat_keeps_the_reference_boundary_after_compaction_and_cold_restore() {
    let store = Arc::new(InMemoryThreadStore::default());
    let (threads, parent, parent_turn) =
        started_turn_with_store(ash_protocol::ToolMode::Direct, store.clone()).await;
    threads
        .complete_turn(&parent, &parent_turn, "Parent task details. ".repeat(80))
        .await
        .unwrap();
    let side = threads
        .create_side_chat(
            &crate::NoThreadWorktreeBinder,
            core_api::CreateSideChatRequest {
                command_id: CommandId::new("side").unwrap(),
                source_thread_id: parent,
                source_turn_id: parent_turn.clone(),
                title: "Side question".into(),
                presentation: None,
                selection: None,
            },
        )
        .await
        .unwrap();
    let start = async |threads: &ThreadController, command: &str, text: &str| {
        threads
            .start_turn(
                &side.thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    command_id: CommandId::new(command).unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    advisor: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: crate::test_turn_instructions(),
                    policy_revision: "test-policy-v1".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input: vec![UserInput::Text { text: text.into() }],
                },
            )
            .await
            .unwrap()
            .turn_id
    };
    let first = start(&threads, "first", "What did the parent find?").await;
    let model = Arc::new(ScriptedModel::new([
        Ok(text_response("A side-chat answer")),
        Ok(text_response(
            "Current: explanation complete. Reference: parent details.",
        )),
    ]));
    let cancellation = CancellationSource::new().token();
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());
    executor
        .execute(&side.thread_id, &first, &cancellation)
        .await
        .unwrap();
    let compact = threads
        .start_context_compaction(
            &side.thread_id,
            StartContextCompactionRequest {
                compact_guidance: None,
                command_id: CommandId::new("compact").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                policy_revision: "test-policy-v1".into(),
                retention_prompt: None,
            },
        )
        .await
        .unwrap()
        .turn_id;
    executor
        .execute(&side.thread_id, &compact, &cancellation)
        .await
        .unwrap();
    let requests = model.requests();
    let assert_order = |request: &ModelRequest, reference: &str, current: &str| {
        assert!(
            request
                .instructions
                .as_deref()
                .unwrap()
                .contains("Side Chat history boundary")
        );
        let input = serde_json::to_string(&request.input).unwrap();
        let boundary = "<side_chat_history_boundary>";
        assert_eq!(input.matches(boundary).count(), 1);
        assert!(input.find(reference).unwrap() < input.find(boundary).unwrap());
        assert!(input.find(boundary).unwrap() < input.find(current).unwrap());
    };
    assert_order(
        &requests[0],
        "Parent task details",
        "What did the parent find?",
    );
    let InputItem::Message(source) = &requests[1].input[0] else {
        panic!("compaction source must be a message");
    };
    let [ContentPart::Text(source)] = source.content.as_slice() else {
        panic!("compaction source must contain JSON text");
    };
    let (_, json) = source.split_once("\n\n").unwrap();
    let source: serde_json::Value = serde_json::from_str(json).unwrap();
    assert_eq!(source["referenceOnlyTurnIds"], json!([parent_turn]));
    assert_eq!(source["previousCheckpointReferenceOnly"], false);

    let reopened = Arc::new(ThreadController::with_store(store));
    let next = start(&reopened, "next", "Explain the finding another way").await;
    let resumed_model = Arc::new(ScriptedModel::new([Ok(text_response("restated"))]));
    TurnExecutor::without_tools(reopened, resumed_model.clone())
        .execute(&side.thread_id, &next, &cancellation)
        .await
        .unwrap();
    let request = &resumed_model.requests()[0];
    assert_order(
        request,
        "Reference: parent details",
        "Explain the finding another way",
    );
    assert!(!request_contains(request, "Parent task details"));
}

struct WindowModel {
    ordinary: AtomicUsize,
    requests: Mutex<Vec<ModelRequest>>,
    cancel_checkpoint: Option<Arc<CancellationSource>>,
    measured_checkpoint_tokens: Option<u32>,
}

#[async_trait::async_trait]
impl ModelService for WindowModel {
    async fn context_budget(&self, _: ModelSelection<'_>) -> Result<ContextBudget, CoreError> {
        Ok(ContextBudget::core_managed(
            ContextTokenCount::new(7_000),
            ContextTokenCount::new(500),
            ContextTokenCount::new(100),
            ContextCompactionLimit::Tokens(ContextTokenCount::new(3_200)),
        ))
    }

    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.requests.lock().unwrap().push(request.clone());
            let checkpoint = request
                .instructions
                .as_deref()
                .is_some_and(|body| body.contains("durable context checkpoint"))
                || request_contains(
                    request,
                    "Pause task execution and write a continuation record",
                );
            if checkpoint {
                if let Some(cancellation) = &self.cancel_checkpoint {
                    cancellation.cancel();
                }
                return Ok(text_response(
                    "Commands already completed. Keep the user correction. Continue the remaining work.",
                ));
            }
            let step = self.ordinary.fetch_add(1, Ordering::SeqCst);
            if step == 8 {
                return Ok(text_response("task complete"));
            }
            Ok(ModelResponse {
                output: vec![ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new(format!("work-{step}")).unwrap(),
                    name: ToolName::new("weather").unwrap(),
                    arguments: json!({"city":"Paris","source": "observed detail ".repeat(220)}),
                })],
                usage: None,
                billing: None,
                stop_reason: StopReason::ToolUse,
            })
        })
    }

    fn measure_input_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
    ) -> core_api::MeasurementFuture<'a> {
        Box::pin(async move {
            if request_contains(request, "Pause task execution")
                && let Some(tokens) = self.measured_checkpoint_tokens
            {
                return Ok(ContextTokenMeasurementOutcome::Measured(
                    ContextTokenMeasurement::exact(
                        ContextTokenCount::new(tokens),
                        ContextTokenMeasurementSource::provider_preflight("window-model-v1")
                            .unwrap(),
                    ),
                ));
            }
            Ok(ContextTokenMeasurementOutcome::Unavailable)
        })
    }
}

async fn window_turn(
    policy: ash_protocol::ContextCompactionPolicy,
) -> (
    Arc<InMemoryThreadStore>,
    Arc<ThreadController>,
    ThreadId,
    TurnId,
) {
    let store = Arc::new(InMemoryThreadStore::default());
    let (threads, thread, first) =
        started_turn_with_store(ash_protocol::ToolMode::Direct, store.clone()).await;
    threads
        .complete_turn(&thread, &first, "ready".into())
        .await
        .unwrap();
    let turn = threads
        .start_turn(
            &thread,
            StartTurnRequest {
                context_policy: policy,
                command_id: CommandId::new("window-task").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "Finish all steps. Preserve this user correction.".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    (store, threads, thread, turn)
}

#[tokio::test]
async fn both_policies_cross_multiple_windows_in_one_turn_and_restore_without_repeating_tools() {
    for policy in [
        ash_protocol::ContextCompactionPolicy::Summary {
            context_window_as_tool_output: false,
            summary_tokens: 200,
            recent_tokens: 900,
        },
        ash_protocol::ContextCompactionPolicy::Handoff {
            context_window_as_tool_output: false,
            buffer_tokens: 4_000,
            state_tokens: 200,
        },
        ash_protocol::ContextCompactionPolicy::Summary {
            context_window_as_tool_output: true,
            summary_tokens: 200,
            recent_tokens: 900,
        },
        ash_protocol::ContextCompactionPolicy::Handoff {
            context_window_as_tool_output: true,
            buffer_tokens: 4_000,
            state_tokens: 200,
        },
    ] {
        let (store, threads, thread, turn) = window_turn(policy.clone()).await;
        let trace_root = tempfile::tempdir().unwrap();
        let recorder = Arc::new(ash_rollout_trace::TraceRecorder::new(Some(
            trace_root.path().into(),
        )));
        let threads = Arc::new(
            Arc::try_unwrap(threads)
                .ok()
                .expect("controller is unshared before execution")
                .with_diagnostics(recorder.clone()),
        );
        let model = Arc::new(WindowModel {
            ordinary: AtomicUsize::new(0),
            requests: Mutex::new(Vec::new()),
            cancel_checkpoint: None,
            measured_checkpoint_tokens: None,
        });
        let executor = TurnExecutor::new(
            threads.clone(),
            model.clone(),
            Arc::new(WeatherTool),
            Arc::new(SandboxActionPolicyService),
        );
        let result = executor
            .execute(&thread, &turn, &CancellationSource::new().token())
            .await
            .unwrap();
        assert!(matches!(result, TurnExecutionOutcome::Completed(_)));
        for request in model
            .requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| !request.tools.is_empty())
        {
            let hints = request.input.iter().filter(|item| matches!(item, InputItem::ToolResult(result) if result.name.as_str() == "agent_thread_hint")).count();
            assert_eq!(hints, usize::from(policy.context_window_as_tool_output()));
        }
        let state = threads.read_thread(&thread).await.unwrap();
        assert!(
            state.context_checkpoints.len() >= 2,
            "a long Turn should cross multiple windows"
        );
        assert_eq!(state.started_tool_calls.len(), 8);
        assert_eq!(
            state
                .items
                .iter()
                .filter(|item| matches!(item, ThreadItem::ToolResult { .. }))
                .count(),
            8
        );
        // Turn completion does not wait for the diagnostic writer. The reader's
        // short best-effort flush can legitimately return a partial page.
        assert_eq!(
            recorder.flush(std::time::Duration::from_secs(5)),
            ash_rollout_trace::FlushOutcome::Complete
        );
        let requests = model.requests.lock().unwrap();
        let observed = ash_rollout_trace::TraceReader::new(threads.clone(), recorder)
            .read_trace_diagnostics(&state.session_id, 0, 500)
            .await
            .unwrap();
        let attempts = observed
            .diagnostics
            .events
            .iter()
            .filter(|event| {
                matches!(
                    event.event,
                    ash_rollout_trace::DiagnosticEventKind::ModelAttemptStarted { .. }
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(attempts.len(), requests.len());
        assert!(attempts.iter().any(|event| matches!(
            event.event,
            ash_rollout_trace::DiagnosticEventKind::ModelAttemptStarted {
                purpose: ash_rollout_trace::InferencePurpose::Compaction,
                ..
            }
        )));
        assert_eq!(
            observed
                .diagnostics
                .events
                .iter()
                .filter(|event| matches!(
                    event.event,
                    ash_rollout_trace::DiagnosticEventKind::ModelAttemptCompleted { .. }
                ))
                .count(),
            requests.len()
        );
        for request in requests.iter().filter(|request| !request.tools.is_empty()) {
            assert!(request_contains(request, "Preserve this user correction"));
        }
        if matches!(
            policy,
            ash_protocol::ContextCompactionPolicy::Handoff { .. }
        ) {
            let handoffs = requests
                .iter()
                .filter(|request| request_contains(request, "Pause task execution"));
            for request in handoffs {
                assert!(request.tools.is_empty());
                assert_eq!(request.tool_choice, ash_protocol::ToolChoice::None);
                assert_eq!(request.max_output_tokens, Some(200));
                assert!(
                    request
                        .input
                        .iter()
                        .any(|item| matches!(item, InputItem::ToolResult(_)))
                );
            }
        }
        let restored = ThreadController::with_store(store);
        let reloaded = restored.read_thread(&thread).await.unwrap();
        assert_eq!(reloaded.context_policy(&turn), policy);
        assert_eq!(reloaded.context_checkpoints, state.context_checkpoints);
        assert_eq!(reloaded.started_tool_calls, state.started_tool_calls);
        assert_eq!(reloaded.items, state.items);
    }
}

#[tokio::test]
async fn cancellation_after_handoff_response_keeps_source_history_without_a_checkpoint() {
    let (_, threads, thread, turn) = window_turn(ash_protocol::ContextCompactionPolicy::Handoff {
        context_window_as_tool_output: false,
        buffer_tokens: 4_000,
        state_tokens: 200,
    })
    .await;
    let cancellation = Arc::new(CancellationSource::new());
    let model = Arc::new(WindowModel {
        ordinary: AtomicUsize::new(0),
        requests: Mutex::new(Vec::new()),
        cancel_checkpoint: Some(cancellation.clone()),
        measured_checkpoint_tokens: None,
    });
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    );
    assert!(matches!(
        executor
            .execute(&thread, &turn, &cancellation.token())
            .await,
        Err(CoreError::Cancelled(_))
    ));
    let state = threads.read_thread(&thread).await.unwrap();
    assert!(state.context_checkpoints.is_empty());
    assert!(!state.started_tool_calls.is_empty());
    assert!(
        state
            .items
            .iter()
            .any(|item| matches!(item, ThreadItem::ToolResult { .. }))
    );
    assert!(state.items.iter().any(|item| matches!(item, ThreadItem::UserMessage { text, .. } if text.contains("user correction"))));
}

#[tokio::test]
async fn oversized_measured_handoff_is_rejected_before_model_invocation_and_keeps_history() {
    let (_, threads, thread, turn) = window_turn(ash_protocol::ContextCompactionPolicy::Handoff {
        context_window_as_tool_output: false,
        buffer_tokens: 4_000,
        state_tokens: 200,
    })
    .await;
    let model = Arc::new(WindowModel {
        ordinary: AtomicUsize::new(0),
        requests: Mutex::new(Vec::new()),
        cancel_checkpoint: None,
        measured_checkpoint_tokens: Some(7_000),
    });
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    );
    let Err(error) = executor
        .execute(&thread, &turn, &CancellationSource::new().token())
        .await
    else {
        panic!("an oversized handoff must fail before invocation");
    };
    assert!(
        error
            .to_string()
            .contains("checkpoint request exceeds the hard context window")
    );
    assert!(
        model
            .requests
            .lock()
            .unwrap()
            .iter()
            .all(|request| !request_contains(request, "Pause task execution"))
    );
    let state = threads.read_thread(&thread).await.unwrap();
    assert!(state.context_checkpoints.is_empty());
    assert!(!state.started_tool_calls.is_empty());
    assert!(
        state
            .items
            .iter()
            .any(|item| matches!(item, ThreadItem::ToolResult { .. }))
    );
}

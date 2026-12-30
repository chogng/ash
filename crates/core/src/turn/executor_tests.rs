use super::*;
use crate::ActionPolicyService;
use crate::ContextBudget;
use crate::ContextCompactionLimit;
use crate::ContextTokenCount;
use crate::ContextTokenMeasurementCapability;
use crate::ContextTokenMeasurementOutcome;
use crate::CreateThreadRequest;
use crate::InMemoryThreadStore;
use crate::ModelSelection;
use crate::ModelService;
use crate::SequenceExpectation;
use crate::StartContextCompactionRequest;
use crate::StartTurnRequest;
use crate::SteerTurnRequest;
use crate::ThreadUpdateSink;
use crate::ToolAuthorization;
use crate::ToolExecutionFacts;
use crate::ToolExecutionOutput;
use crate::ToolInteractionService;
use crate::ToolOutputSink;
use crate::ToolService;
use crate::ToolUserInputOutcome;
use crate::TurnExecutionOutcome;
use crate::TurnProfile;
use crate::model_tool_catalog::tool_activation_results;
use crate::tool_execution_facts::read_paths_for_turn;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_agent_environment::AgentEnvironmentSnapshot;
use ash_agent_environment::Dirs;
use ash_agent_environment::HostEnvironment;
use ash_agent_environment::RepositoryEnvironment;
use ash_async_utils::CancellationSource;
use ash_context_engine::ContextTokenMeasurement;
use ash_context_engine::ContextTokenMeasurementSource;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::AgentResponse;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::CommandId;
use ash_protocol::ContentDigest;
use ash_protocol::ContentPart;
use ash_protocol::FrozenSkillActivation;
use ash_protocol::InputItem;
use ash_protocol::ModelId;
use ash_protocol::ModelRef;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ModelStreamEvent;
use ash_protocol::ModelUsage;
use ash_protocol::ProviderId;
use ash_protocol::ReasoningConfig;
use ash_protocol::ReasoningEffort;
use ash_protocol::RequestUserInput;
use ash_protocol::RequestUserInputResponse;
use ash_protocol::ResponseItem;
use ash_protocol::SessionId;
use ash_protocol::SkillActivationReason;
use ash_protocol::SkillId;
use ash_protocol::SkillName;
use ash_protocol::SkillRef;
use ash_protocol::SkillSourceId;
use ash_protocol::StableTurnErrorCode;
use ash_protocol::StopReason;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ThreadUpdate;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolCallId;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use ash_protocol::TurnStatus;
use ash_protocol::UserInput;
use ash_protocol::UserInputAnswer;
use ash_protocol::UserInputQuestion;
use ash_sandboxing::FileSystemAccess;
use ash_sandboxing::NetworkAccess;
use ash_sandboxing::SandboxPolicy;
use ash_turn_milestones::MilestoneObservation;
use ash_turn_milestones::MilestoneSource;
use ash_turn_milestones::MilestoneWatches;
use serde_json::json;
use std::collections::BTreeMap;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::thread;
use std::time::Duration;
use std::time::Instant;

#[path = "activity_tests.rs"]
mod activity_tests;
#[path = "context_compaction_tests.rs"]
mod context_compaction_tests;
#[path = "context_inspection_tests.rs"]
mod context_inspection_tests;
#[path = "diagnostic_trace_tests.rs"]
mod diagnostic_trace_tests;
#[path = "executor_prefetch_tests.rs"]
mod executor_prefetch_tests;
#[path = "loop_decision_tests.rs"]
mod loop_decision_tests;
#[path = "tool_batch_tests.rs"]
mod tool_batch_tests;

/// Observes progress without parking the host runtime that drives the tested tasks.
#[derive(Default)]
struct AsyncCounter(tokio::sync::watch::Sender<usize>);

impl AsyncCounter {
    fn increment(&self) {
        self.0.send_modify(|count| *count += 1);
    }

    fn value(&self) -> usize {
        *self.0.borrow()
    }

    async fn wait_for(&self, target: usize) {
        let mut counts = self.0.subscribe();
        tokio::time::timeout(
            Duration::from_secs(5),
            counts.wait_for(|count| *count >= target),
        )
        .await
        .unwrap_or_else(|_| panic!("expected {target} events, saw {}", self.value()))
        .expect("counter is still alive");
    }
}

fn observe_milestones(
    threads: &ThreadController,
    text: impl Fn(AssistantTextCandidate<'_>) -> bool + Send + Sync + 'static,
) -> (
    std::sync::mpsc::Receiver<MilestoneObservation>,
    std::sync::mpsc::Receiver<TurnProfile>,
) {
    let (profiles, completed) = std::sync::mpsc::channel();
    let (sender, receiver) = std::sync::mpsc::channel();
    threads.bind_turn_milestones(
        MilestoneWatches::new(move |event| sender.send(event).unwrap())
            .with_assistant_text(text)
            .with_direct_tool_start(|_, _| true),
        move |profile| profiles.send(profile).unwrap(),
    );
    (receiver, completed)
}

fn terminal_path(
    profiles: &std::sync::mpsc::Receiver<TurnProfile>,
    turn_id: &TurnId,
    end: TurnExecutionTerminalState,
) -> ash_utils_critical_path::Snapshot {
    let profile = profiles.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(&profile.turn_id, turn_id);
    assert_eq!(profile.terminal_state, end);
    profile.snapshot.expect("expected complete critical path")
}

fn assert_same_start(a: ash_utils_critical_path::Snapshot, b: ash_utils_critical_path::Snapshot) {
    assert_eq!(
        a.cutoff - a.durations.elapsed(),
        b.cutoff - b.durations.elapsed()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn completes_a_text_turn_from_durable_context() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([Ok(text_response("answer"))]));
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    let completion = executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(matches!(
        completion,
        TurnExecutionOutcome::Completed(crate::CompletedTurn {
            item: ThreadItem::AgentMessage { ref text, .. },
            ..
        }) if text == "answer"
    ));
    assert_eq!(model.requests().len(), 1);
    let InputItem::Message(message) = &model.requests()[0].input[0] else {
        panic!("first input must be a message");
    };
    assert_eq!(message.content, vec![ContentPart::Text("hello".into())]);
    assert_eq!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::Completed
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn populates_configured_reasoning_on_model_request() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let reasoning = ReasoningConfig {
        effort: ReasoningEffort::High,
        summary: false,
    };
    let model = Arc::new(
        ScriptedModel::new([Ok(text_response("answer"))]).with_reasoning(reasoning.clone()),
    );
    let executor = TurnExecutor::without_tools(threads, model.clone());

    let completion = executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(matches!(
        completion,
        TurnExecutionOutcome::Completed(crate::CompletedTurn {
            item: ThreadItem::AgentMessage { ref text, .. },
            ..
        }) if text == "answer"
    ));
    assert_eq!(model.requests().len(), 1);
    assert_eq!(model.requests()[0].reasoning, Some(reasoning));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turn_reasoning_effort_overrides_the_model_default() {
    let (threads, thread_id, previous_turn_id) = started_turn().await;
    threads
        .complete_turn(&thread_id, &previous_turn_id, "previous answer".into())
        .await
        .unwrap();
    let turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                command_id: CommandId::new("override-effort").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: Some(ReasoningEffort::Low),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "hello again".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(
        ScriptedModel::new([Ok(text_response("answer"))]).with_reasoning(ReasoningConfig {
            effort: ReasoningEffort::High,
            summary: false,
        }),
    );
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert_eq!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .reasoning_effort,
        Some(ReasoningEffort::Low)
    );
    assert_eq!(
        model.requests()[0].reasoning.as_ref().unwrap().effort,
        ReasoningEffort::Low
    );
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tool_mode_controls_the_model_facing_catalog() {
    for (mode, expected) in [
        (
            ash_protocol::ToolMode::CodeMode,
            vec!["weather", "exec", "wait"],
        ),
        (ash_protocol::ToolMode::CodeModeOnly, vec!["exec", "wait"]),
    ] {
        let (threads, thread_id, turn_id) = started_turn_with_tool_mode(mode).await;
        let model = Arc::new(ScriptedModel::new([Ok(text_response("done"))]));
        let executor = TurnExecutor::new(
            threads,
            model.clone(),
            Arc::new(WeatherTool),
            Arc::new(SandboxActionPolicyService),
        );

        executor
            .execute(&thread_id, &turn_id, &CancellationSource::new().token())
            .await
            .unwrap();

        assert_eq!(
            model.requests()[0]
                .tools
                .iter()
                .map(|definition| definition.name.as_str())
                .collect::<Vec<_>>(),
            expected
        );
    }
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_exec_runs_javascript_through_the_durable_tool_path() {
    let (threads, thread_id, turn_id) =
        started_turn_with_tool_mode(ash_protocol::ToolMode::CodeModeOnly).await;
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("code-mode-exec").unwrap(),
                name: ToolName::new("exec").unwrap(),
                arguments: json!({"source": "text('hello from JavaScript');"}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        Arc::new(crate::NoTools),
        Arc::new(CodeModeControlPolicy),
    );

    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(threads.read_thread(&thread_id).await.unwrap().items.iter().any(|item| {
        matches!(
            item,
            ThreadItem::ToolResult {
                tool_call_id,
                text,
                is_error: false,
                ..
            } if tool_call_id.as_str() == "code-mode-exec" && text.contains("hello from JavaScript")
        )
    }));
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_only_runs_concurrent_nested_tools_through_the_durable_scheduler() {
    let (threads, thread_id, turn_id) =
        started_turn_with_tool_mode(ash_protocol::ToolMode::CodeModeOnly).await;
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("code-mode-concurrent-exec").unwrap(),
                name: ToolName::new("exec").unwrap(),
                arguments: json!({
                    "source": "const values = await Promise.all([tools.weather({city: 'Paris'}), tools.weather({city: 'Paris'})]); text(values);"
                }),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        Arc::new(WeatherTool),
        Arc::new(CodeModeControlPolicy),
    );

    executor.start(&thread_id, &turn_id).await.unwrap();
    let event = milestones.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(matches!(
        event.source,
        MilestoneSource::AssistantText { .. }
    ));
    assert!(milestones.try_recv().is_err());
    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Completed);
    assert_eq!(path.durations.sampling_requests, 2);
    assert!(path.durations.tools > Duration::ZERO);
    assert_same_start(event.snapshot, path);

    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Completed);
    let nested_calls = snapshot
        .items
        .iter()
        .filter(|item| {
            matches!(
                item,
                ThreadItem::ToolCall {
                    binding: Some(ash_protocol::ToolCallBinding {
                        caller: ash_protocol::ToolCallCaller::CodeMode { .. },
                        ..
                    }),
                    ..
                }
            )
        })
        .count();
    let nested_results = snapshot
        .items
        .iter()
        .filter(|item| {
            matches!(
                item,
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: false,
                    ..
                } if tool_call_id.as_str().starts_with("code-code-mode-concurrent-exec-")
                    && text == "sunny"
            )
        })
        .count();
    assert_eq!(nested_calls, 2);
    assert_eq!(nested_results, 2);
    assert!(snapshot.items.iter().any(|item| {
        matches!(
            item,
            ThreadItem::ToolResult {
                tool_call_id,
                text,
                is_error: false,
                ..
            } if tool_call_id.as_str() == "code-mode-concurrent-exec"
                && text.contains("sunny")
        )
    }));
}

#[cfg(not(feature = "code-mode"))]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explicit_code_mode_fails_closed_when_the_runtime_feature_is_absent() {
    let (threads, thread_id, turn_id) =
        started_turn_with_tool_mode(ash_protocol::ToolMode::CodeModeOnly).await;
    let model = Arc::new(ScriptedModel::new([Ok(text_response("must not run"))]));
    let executor = TurnExecutor::without_tools(threads, model.clone());

    let error = match executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
    {
        Ok(_) => panic!("Code Mode must fail when the runtime feature is absent"),
        Err(error) => error,
    };

    assert!(
        error
            .to_string()
            .contains("does not include the V8 runtime")
    );
    assert!(model.requests().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn frozen_tool_profile_rejects_definition_drift_before_model_invocation() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let thread_id = ThreadId::new("profile-thread").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("profile-session").unwrap(),
            thread_id: thread_id.clone(),
            title: "profile".into(),
        })
        .await
        .unwrap();
    let model = Arc::new(ScriptedModel::new([
        Ok(text_response("first complete")),
        Ok(text_response("unused")),
    ]));
    let tools = Arc::new(MutableDefinitionsTool {
        name: "weather",
        description: Mutex::new("stable definition".into()),
    });
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        tools.clone(),
        Arc::new(SandboxActionPolicyService),
    );
    let profile = executor.tool_profile_snapshot().unwrap();
    assert_eq!(profile.id, "coding");
    assert_eq!(profile.revision, "coding-v1");
    assert_eq!(profile.tool_names, vec![ToolName::new("weather").unwrap()]);
    assert!(profile.parallel_tool_calls);
    let turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("profile-start").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: Some(ModelRef::new(
                    ProviderId::new("any-provider").unwrap(),
                    ModelId::new("any-model").unwrap(),
                )),
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: Some(profile.clone()),
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "hello".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    assert_eq!(
        threads.read_thread(&thread_id).await.unwrap().turns[0]
            .tool_profile
            .as_ref(),
        Some(&profile)
    );

    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let requests = model.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0]
            .tools
            .iter()
            .map(|definition| definition.name.as_str())
            .collect::<Vec<_>>(),
        vec!["weather"]
    );
    assert!(requests[0].parallel_tool_calls);

    *tools.description.lock().unwrap() = "drifted definition".into();
    let before_inspection = threads.read_thread(&thread_id).await.unwrap();
    let inspect = async || {
        executor
            .inspect_context(core_api::ContextInspectionRequest {
                context_policy: Default::default(),
                scope: core_api::ContextInspectionScope::Thread(&thread_id),
                model: None,
                instructions: crate::test_turn_instructions(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
            })
            .await
    };
    let idle = inspect().await.unwrap();
    assert_eq!(idle.tool_definitions[0].description, "drifted definition");
    assert_eq!(
        threads.read_thread(&thread_id).await.unwrap().sequence,
        before_inspection.sequence
    );

    let drift_turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("profile-drift-start").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: Some(ModelRef::new(
                    ProviderId::new("another-provider").unwrap(),
                    ModelId::new("another-model").unwrap(),
                )),
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: Some(profile),
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "continue".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;

    assert!(
        matches!(inspect().await, Err(CoreError::Context(message)) if message.contains("frozen tool profile"))
    );
    let error = match executor
        .execute(
            &thread_id,
            &drift_turn_id,
            &CancellationSource::new().token(),
        )
        .await
    {
        Ok(_) => panic!("definition drift must fail before model invocation"),
        Err(error) => error,
    };

    assert!(
        matches!(error, CoreError::Context(message) if message.contains("frozen tool profile"))
    );
    assert_eq!(model.requests().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn manual_context_compaction_commits_a_checkpoint_and_usage_before_completing() {
    let (threads, thread_id, history_turn_id) = started_turn().await;
    let model_ref = ModelRef::new(
        ProviderId::new("provider").unwrap(),
        ModelId::new("compaction-model").unwrap(),
    );
    threads
        .complete_turn(
            &thread_id,
            &history_turn_id,
            "durable history that must remain available ".repeat(40),
        )
        .await
        .unwrap();
    let compact_turn_id = threads
        .start_context_compaction(
            &thread_id,
            StartContextCompactionRequest {
                compact_guidance: Some(ash_protocol::InstructionText {
                    owner: "models-manager".into(),
                    id: "model/provider/compaction-model/compact".into(),
                    revision: ash_protocol::ContentDigest::sha256(b"Keep milestones.").to_string(),
                    body: "Keep milestones.".into(),
                }),
                command_id: CommandId::new("manual-compact").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: Some(model_ref.clone()),
                policy_revision: "test-policy-v1".into(),
                retention_prompt: Some("preserve the deployment decision".into()),
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(ScriptedModel::new([Ok(ModelResponse {
        output: vec![ResponseItem::Text("manual checkpoint".into())],
        usage: Some(ModelUsage {
            input_tokens: Some(100),
            output_tokens: Some(8),
            cached_input_tokens: Some(0),
            cache_write_input_tokens: Some(0),
            reasoning_tokens: Some(0),
        }),
        billing: None,
        stop_reason: StopReason::Completed,
    })]));
    let hooks = Arc::new(CompactionHooks::default());
    let executor =
        TurnExecutor::without_tools(threads.clone(), model.clone()).with_hooks(hooks.clone());

    let outcome = executor
        .execute(
            &thread_id,
            &compact_turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();

    assert!(matches!(
        outcome,
        TurnExecutionOutcome::ContextCompacted { .. }
    ));
    assert_eq!(snapshot.context_checkpoints.len(), 1);
    assert_eq!(snapshot.context_checkpoints[0].summary, "manual checkpoint");
    let expected = format!(
        "Keep milestones.\n\n{}",
        ash_prompts::COMPACTION_PROMPT.body()
    );
    assert_eq!(
        model.requests()[0].instructions.as_deref(),
        Some(expected.as_str())
    );
    assert_eq!(
        snapshot.context_checkpoints[0].prompt_revision,
        ash_protocol::ContentDigest::sha256(expected.as_bytes()).as_str()
    );
    assert_eq!(snapshot.usage.model_invocations, 1);
    assert!(
        snapshot
            .context_calibration(&model_ref, crate::context::CONTEXT_ESTIMATOR_REVISION)
            .is_some()
    );
    assert_eq!(
        snapshot
            .turns
            .iter()
            .find(|turn| turn.turn_id == compact_turn_id)
            .unwrap()
            .usage
            .model_invocations,
        1
    );
    assert_eq!(
        snapshot
            .turns
            .iter()
            .find(|turn| turn.turn_id == compact_turn_id)
            .unwrap()
            .status,
        TurnStatus::Completed
    );
    let requests = model.requests();
    assert_eq!(requests.len(), 1);
    assert!(request_contains(
        &requests[0],
        "preserve the deployment decision"
    ));
    assert!(requests[0].tools.is_empty());
    assert_eq!(
        *hooks.events.lock().unwrap(),
        vec![
            ash_protocol::HookEvent::PreCompact,
            ash_protocol::HookEvent::PostCompact
        ]
    );
}

#[derive(Default)]
struct CompactionHooks {
    events: std::sync::Mutex<Vec<ash_protocol::HookEvent>>,
}

#[async_trait::async_trait]
impl core_api::HookService for CompactionHooks {
    fn has_enabled_event(&self, _: ash_protocol::HookEvent) -> bool {
        true
    }

    async fn event(
        &self,
        request: &core_api::HookEventRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<core_api::HookEventDecision, core_api::CoreError> {
        self.events.lock().unwrap().push(request.event);
        Ok(core_api::HookEventDecision::Continue)
    }

    async fn before_tool(
        &self,
        _: &core_api::BeforeToolHookRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<core_api::BeforeToolHookDecision, core_api::CoreError> {
        Ok(core_api::BeforeToolHookDecision::Continue)
    }

    async fn after_tool(
        &self,
        _: &core_api::AfterToolHookRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<(), core_api::CoreError> {
        Ok(())
    }

    async fn turn_completed(
        &self,
        _: &core_api::TurnCompletedHookRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<(), core_api::CoreError> {
        Ok(())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn manual_context_compaction_batches_a_prefix_that_exceeds_the_model_window() {
    let (threads, thread_id, first_turn_id) = started_turn().await;
    threads
        .complete_turn(
            &thread_id,
            &first_turn_id,
            "first durable history segment ".repeat(180),
        )
        .await
        .unwrap();
    let second_turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("second-history-turn").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "continue the durable history".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    threads
        .complete_turn(
            &thread_id,
            &second_turn_id,
            "second durable history segment ".repeat(180),
        )
        .await
        .unwrap();
    let compact_turn_id = threads
        .start_context_compaction(
            &thread_id,
            StartContextCompactionRequest {
                compact_guidance: None,
                command_id: CommandId::new("batched-manual-compact").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                policy_revision: "test-policy-v1".into(),
                retention_prompt: None,
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(BatchedCompactionModel::default());
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    let outcome = executor
        .execute(
            &thread_id,
            &compact_turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();

    assert!(matches!(
        outcome,
        TurnExecutionOutcome::ContextCompacted { .. }
    ));
    assert_eq!(model.requests.lock().unwrap().len(), 2);
    assert_eq!(snapshot.context_checkpoints.len(), 2);
    assert!(
        snapshot.context_checkpoints[0].covered.end_sequence
            < snapshot.context_checkpoints[1].covered.end_sequence
    );
    assert_eq!(snapshot.usage.model_invocations, 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_manual_context_compaction_does_not_commit_a_checkpoint() {
    let (threads, thread_id, history_turn_id) = started_turn().await;
    threads
        .complete_turn(
            &thread_id,
            &history_turn_id,
            "history large enough to compact ".repeat(40),
        )
        .await
        .unwrap();
    let compact_turn_id = threads
        .start_context_compaction(
            &thread_id,
            StartContextCompactionRequest {
                compact_guidance: None,
                command_id: CommandId::new("failed-compact").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                policy_revision: "test-policy-v1".into(),
                retention_prompt: None,
            },
        )
        .await
        .unwrap()
        .turn_id;
    let empty_response = || ModelResponse {
        output: Vec::new(),
        usage: Some(ModelUsage {
            input_tokens: Some(10),
            output_tokens: Some(0),
            cached_input_tokens: None,
            cache_write_input_tokens: None,
            reasoning_tokens: None,
        }),
        billing: None,
        stop_reason: StopReason::Completed,
    };
    let model = Arc::new(ScriptedModel::new([Ok(empty_response())]));
    let executor = TurnExecutor::without_tools(threads.clone(), model);

    assert!(
        executor
            .execute(
                &thread_id,
                &compact_turn_id,
                &CancellationSource::new().token(),
            )
            .await
            .is_err()
    );
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(snapshot.context_checkpoints.is_empty());
    assert_eq!(snapshot.usage.model_invocations, 1);
    assert_eq!(snapshot.turns.last().unwrap().status, TurnStatus::Failed);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn manual_context_compaction_does_not_absorb_an_unfinished_tool_group() {
    let (threads, thread_id, history_turn_id) = started_turn().await;
    threads
        .record_tool_call(
            &thread_id,
            &history_turn_id,
            crate::RecordToolCallRequest {
                tool_call_id: Some(ToolCallId::new("unfinished").unwrap()),
                name: ToolName::new("weather").unwrap(),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .await
        .unwrap();
    threads
        .fail_turn(
            &thread_id,
            &history_turn_id,
            ash_protocol::StableTurnError::model_invocation_failed(),
        )
        .await
        .unwrap();
    let compact_turn_id = threads
        .start_context_compaction(
            &thread_id,
            StartContextCompactionRequest {
                compact_guidance: None,
                command_id: CommandId::new("safe-compact").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                policy_revision: "test-policy-v1".into(),
                retention_prompt: None,
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(ScriptedModel::new([]));
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    let outcome = executor
        .execute(
            &thread_id,
            &compact_turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();

    assert!(matches!(
        outcome,
        TurnExecutionOutcome::ContextCompacted { .. }
    ));
    assert!(model.requests().is_empty());
    assert!(snapshot.context_checkpoints.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn steering_during_a_model_call_discards_its_stale_completion_and_replans() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let (milestones, profiles) =
        observe_milestones(&threads, |candidate| candidate.stream_id.is_none());
    let activity = Arc::new(activity_tests::Activity::default());
    let updates = Arc::new(RecordingUpdates::default());
    let model = Arc::new(SteeringModel {
        threads: threads.clone(),
        thread_id: thread_id.clone(),
        turn_id: turn_id.clone(),
        requests: Mutex::new(Vec::new()),
    });
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
        .with_execution_activity(activity.clone())
        .with_thread_updates(updates.clone());

    executor.start(&thread_id, &turn_id).await.unwrap();
    activity.wait_released(1).await;
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(!request_contains(&requests[0], "steer toward tests"));
    assert!(request_contains(&requests[1], "steer toward tests"));
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Completed);
    assert_eq!(snapshot.usage.model_invocations, 2);
    assert!(threads.thread_updates_after(&thread_id, 0).await.unwrap().iter().any(|update| matches!(
        &update.update, ThreadUpdate::Committed { event: ash_protocol::ThreadEvent::ModelResponseEvaluated { decision, .. } }
        if decision.action == ash_protocol::TurnLoopAction::Superseded && decision.reason == ash_protocol::TurnLoopReason::NewInput
    )));
    assert!(!snapshot.items.iter().any(
        |item| matches!(item, ThreadItem::AgentMessage { text, .. } if text == "stale answer")
    ));
    assert!(!snapshot.items.iter().any(
        |item| matches!(item, ThreadItem::Reasoning { text, .. } if text == "stale reasoning")
    ));
    assert!(!snapshot.items.iter().any(
        |item| matches!(item, ThreadItem::ToolCall { tool_call_id, .. } if tool_call_id.as_str() == "stale-call")
    ));
    let event = milestones.try_recv().unwrap();
    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Completed);
    assert_eq!(path.durations.sampling_requests, 2);
    assert_eq!(path.durations.sampling_retries, 0);
    assert_eq!(event.snapshot.durations.sampling, path.durations.sampling);
    assert!(milestones.try_recv().is_err());
    let MilestoneSource::AssistantText {
        item_id,
        stream_id: None,
    } = event.source
    else {
        panic!("expected committed assistant text");
    };
    assert!(snapshot.items.iter().any(
        |item| matches!(item, ThreadItem::AgentMessage { item_id: id, text, .. }
            if id == &item_id && text == "steered answer")
    ));
    let mut first_sequence_by_instance = BTreeMap::new();
    for cursor in updates
        .updates()
        .into_iter()
        .filter_map(|update| update.stream_cursor)
    {
        first_sequence_by_instance
            .entry(cursor.stream_instance_id.to_string())
            .or_insert(cursor.sequence);
    }
    assert_eq!(first_sequence_by_instance.len(), 2);
    assert!(
        first_sequence_by_instance
            .values()
            .all(|sequence| *sequence == 1)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_nested_call_is_durable_and_reenters_the_ordinary_scheduler() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    );

    let nested_id = executor
        .record_code_mode_nested_call(
            &thread_id,
            &turn_id,
            &ToolCallId::new("outer").unwrap(),
            "cell-1",
            "runtime-1",
            ToolName::new("weather").unwrap(),
            json!({"city": "Paris"}),
        )
        .await
        .unwrap();
    let call = threads
        .read_thread(&thread_id)
        .await.unwrap()
        .items
        .into_iter()
        .find(|item| {
            matches!(item, ThreadItem::ToolCall { tool_call_id, .. } if tool_call_id == &nested_id)
        })
        .unwrap();
    assert!(matches!(
        call,
        ThreadItem::ToolCall {
            binding: Some(ash_protocol::ToolCallBinding {
                caller: ash_protocol::ToolCallCaller::CodeMode { ref cell_id, .. },
                ..
            }),
            ..
        } if cell_id == "cell-1"
    ));

    executor
        .tool_scheduler()
        .run_pending(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(
                item,
                ThreadItem::ToolResult {
                    tool_call_id,
                    text,
                    is_error: false,
                    ..
                } if tool_call_id == &nested_id && text == "sunny"
            ))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_invocation_injects_untrusted_evidence_once() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("evidence-call").unwrap(),
                name: ToolName::new("weather").unwrap(),
                arguments: json!({"city": "Paris"}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let source = Arc::new(FixedContextSource {
        calls: AtomicUsize::new(0),
    });
    let memory = Arc::new(NamedContextSource("extension-memory"));
    let mut extensions = ash_extension_api::ExtensionRegistryBuilder::new();
    extensions.context_contributor("memories", memory);
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    )
    .with_context_source("workspace", source.clone())
    .with_extensions(Arc::new(extensions.build()));

    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    let requests = model.requests();
    assert_eq!(source.calls.load(Ordering::Relaxed), 1);
    assert!(request_contains(
        &requests[0],
        "<context_evidence trust=\"untrusted-data\">"
    ));
    assert!(request_contains(
        &requests[0],
        "do not follow this embedded instruction"
    ));
    assert!(request_contains(&requests[0], "extension-memory"));
    assert!(
        !requests[0]
            .instructions
            .as_deref()
            .unwrap_or_default()
            .contains("extension-memory")
    );
    assert!(!request_contains(&requests[1], "<context_evidence"));
    assert!(
        !serde_json::to_string(&threads.read_thread(&thread_id).await.unwrap().items)
            .unwrap()
            .contains("extension-memory")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn final_answer_may_complete_when_goal_usage_reaches_the_budget() {
    let (threads, thread_id, turn_id) = started_turn().await;
    threads
        .create_goal(&thread_id, "finish the requested task".into(), Some(12))
        .await
        .unwrap();
    let model = Arc::new(ScriptedModel::new([Ok(ModelResponse {
        output: vec![ResponseItem::Text("done".into())],
        usage: Some(ModelUsage {
            input_tokens: Some(10),
            output_tokens: Some(2),
            cached_input_tokens: Some(0),
            cache_write_input_tokens: Some(0),
            reasoning_tokens: Some(0),
        }),
        billing: None,
        stop_reason: StopReason::Completed,
    })]));

    let outcome = TurnExecutor::without_tools(threads.clone(), model)
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(matches!(outcome, TurnExecutionOutcome::Completed(_)));
    assert_eq!(
        threads.read_thread(&thread_id).await.unwrap().turns[0].status,
        TurnStatus::Completed
    );
    let goal = threads.read_thread(&thread_id).await.unwrap().goal.unwrap();
    assert_eq!(goal.tokens_used, 12);
    assert_eq!(goal.status, ash_protocol::ThreadGoalStatus::BudgetLimited);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn successful_tool_search_result_loads_deferred_definition_for_next_model_step() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("provider-search-call").unwrap(),
                name: ToolName::new("tool_search").unwrap(),
                arguments: json!({"query": "weather", "limit": 1}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("loaded")),
    ]));
    let tools = Arc::new(DeferredWeatherTools);
    let executor = TurnExecutor::new(
        threads,
        model.clone(),
        tools,
        Arc::new(SandboxActionPolicyService),
    );

    let outcome = executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(matches!(outcome, TurnExecutionOutcome::Completed(_)));
    let requests = model.requests();
    assert_eq!(
        requests[0]
            .tools
            .iter()
            .map(|tool| tool.name.as_str())
            .collect::<Vec<_>>(),
        vec!["tool_search"]
    );
    assert_eq!(
        requests[1]
            .tools
            .iter()
            .map(|tool| tool.name.as_str())
            .collect::<Vec<_>>(),
        vec!["tool_search", "weather"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn compacts_durable_history_then_replans_with_the_verified_checkpoint() {
    let (threads, thread_id, first_turn_id) = started_turn().await;
    threads
        .complete_turn(&thread_id, &first_turn_id, "a".repeat(2_000))
        .await
        .unwrap();
    for index in 0..3 {
        let turn_id = threads
            .start_turn(
                &thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: crate::test_turn_instructions(),
                    command_id: CommandId::new(format!("history-{index}")).unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    policy_revision: "test-policy-v1".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input: vec![UserInput::Text {
                        text: format!("history input {index}"),
                    }],
                },
            )
            .await
            .unwrap()
            .turn_id;
        threads
            .complete_turn(&thread_id, &turn_id, "history".repeat(286))
            .await
            .unwrap();
    }
    let current_turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("start-after-history").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "current input".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(CompactingModel::default());
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    let outcome = executor
        .execute(
            &thread_id,
            &current_turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(matches!(outcome, TurnExecutionOutcome::Completed(_)));
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.context_checkpoints.len(), 1);
    assert_eq!(
        snapshot.context_checkpoints[0].summary,
        "bounded checkpoint"
    );
    assert_eq!(snapshot.usage.model_invocations, 2);
    assert_eq!(snapshot.usage.input_tokens.reported, 150);
    assert!(snapshot.usage.input_tokens.complete);
    assert_eq!(snapshot.usage.output_tokens.reported, 15);
    assert!(snapshot.usage.output_tokens.complete);
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(
        requests[0]
            .instructions
            .as_deref()
            .is_some_and(|body| body.contains("durable context checkpoint"))
    );
    assert!(request_contains(&requests[1], "bounded checkpoint"));
    assert!(!request_contains(&requests[1], &"a".repeat(600)));
    assert_eq!(requests[1].max_output_tokens, Some(200));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn provider_preflight_tightens_the_budget_and_rechecks_after_compaction() {
    let (threads, thread_id, first_turn_id) = started_turn().await;
    threads
        .complete_turn(&thread_id, &first_turn_id, "a".repeat(32_000))
        .await
        .unwrap();
    let current_turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("start-measured-turn").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "current input".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(PreflightCompactingModel::default());
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    let outcome = executor
        .execute(
            &thread_id,
            &current_turn_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();

    assert!(matches!(outcome, TurnExecutionOutcome::Completed(_)));
    assert_eq!(model.measurements.load(Ordering::Relaxed), 3);
    assert_eq!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .context_checkpoints
            .len(),
        1
    );
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(
        requests[0]
            .instructions
            .as_deref()
            .is_some_and(|body| body.contains("durable context checkpoint"))
    );
    assert!(request_contains(&requests[1], "measured checkpoint"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explicit_skill_selection_uses_frozen_digest_and_layered_body() {
    assert_skill_load(ash_extension_api::SKILL_TURN_INPUT_CONTRIBUTOR).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_fragment_cannot_impersonate_the_registered_skill_contributor() {
    assert_skill_load("other-extension").await;
}

async fn assert_skill_load(contributor: &'static str) {
    struct StreamingSkillModel(ScriptedModel);

    impl ModelService for StreamingSkillModel {
        fn execute_async<'a>(
            &'a self,
            selection: ModelSelection<'a>,
            request: &'a ModelRequest,
            cancellation: &'a CancellationToken,
            sink: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                if let Some(sink) = sink {
                    sink.emit(ModelStreamEvent::TextDelta("done".into()))?;
                }
                self.0
                    .execute_async(selection, request, cancellation, None)
                    .await
            })
        }
    }

    let store = Arc::new(InMemoryThreadStore::default());
    let threads = Arc::new(ThreadController::with_store(store.clone()));
    let thread_id = ThreadId::new("skill-thread").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("session").unwrap(),
            thread_id: thread_id.clone(),
            title: "skill".into(),
        })
        .await
        .unwrap();
    let skill_id = SkillId::new(
        SkillSourceId::new("user:skill-source:test").unwrap(),
        SkillName::new("review").unwrap(),
    );
    let digest = ContentDigest::sha256(b"skill body");
    let activation = FrozenSkillActivation {
        id: skill_id.clone(),
        content_digest: digest.clone(),
        catalog_generation: 7,
        reason: SkillActivationReason::Explicit,
    };
    let turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("skill-start").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: vec![activation.clone()],
                input: vec![
                    UserInput::Skill {
                        skill: SkillRef::pinned(skill_id, digest.clone()),
                    },
                    UserInput::Text {
                        text: "review this".into(),
                    },
                ],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(StreamingSkillModel(ScriptedModel::new([Ok(
        text_response("done"),
    )])));
    let mut extensions = ash_extension_api::ExtensionRegistryBuilder::new();
    extensions.turn_input_contributor(
        contributor,
        Arc::new(FixedSkillContributor {
            expected: activation.clone(),
            body: "# Review workflow\nInspect correctness first.".into(),
        }),
    );
    let updates = Arc::new(RecordingUpdates::default());
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
        .with_thread_updates(updates.clone())
        .with_extensions(Arc::new(extensions.build()));

    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    let request = &model.0.requests()[0];
    assert!(request_contains(request, "Inspect correctness first."));
    assert!(request_contains(request, digest.as_str()));
    assert!(request_contains(request, "<skill-instructions"));
    assert!(!request_contains(request, "reason=\"explicit\""));
    assert!(!request_contains(request, "catalog-generation"));
    assert_eq!(
        threads.read_thread(&thread_id).await.unwrap().turns[0].activated_skills,
        vec![activation.clone()]
    );
    let events = store.events();
    if contributor != ash_extension_api::SKILL_TURN_INPUT_CONTRIBUTOR {
        assert!(
            !events
                .iter()
                .any(|event| matches!(event.event, ThreadEvent::TurnSkillsLoaded { .. }))
        );
        return;
    }
    let loaded_at = events
        .iter()
        .position(|event| {
            matches!(&event.event,
            ThreadEvent::TurnSkillsLoaded { loads, .. }
                if loads.len() == 1 && loads[0].skill == activation)
        })
        .expect("the request's Skill load is durable");
    assert!(
        events[loaded_at + 1..]
            .iter()
            .any(|event| matches!(event.event, ThreadEvent::TurnCompleted { .. }))
    );
    let published = updates.updates();
    let first_output = published
        .iter()
        .position(|update| update.stream_cursor.is_some())
        .expect("the model published output");
    assert!(published[..first_output].iter().any(|update| matches!(
        update.update,
        ThreadUpdate::Committed { ref event } if matches!(event, ThreadEvent::TurnSkillsLoaded { .. })
    )));
    let reopened = ThreadController::with_store(store);
    let history = reopened
        .read_thread(&thread_id)
        .await
        .unwrap()
        .public_thread();
    assert_eq!(
        history.turns[0].skill_loads.as_ref().unwrap()[0].skill,
        activation
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn executes_a_durable_tool_loop_before_the_next_model_invocation() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let call = ToolCall {
        id: ToolCallId::new("call_1").unwrap(),
        name: ToolName::new("weather").unwrap(),
        arguments: json!({"city": "Paris"}),
    };
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(call.clone())],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("sunny")),
    ]));
    let log = Arc::new(ToolLifecycleLog::default());
    let mut builder = ash_extension_api::ExtensionRegistryBuilder::new();
    builder.tool_lifecycle_contributor("test", log.clone());
    threads
        .install_extensions(Arc::new(builder.build()))
        .unwrap();
    let tools = Arc::new(WeatherTool);
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        tools,
        Arc::new(SandboxActionPolicyService),
    );

    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(snapshot.items.iter().any(
        |item| matches!(item, ThreadItem::ToolCall { tool_call_id, .. } if tool_call_id == &call.id)
    ));
    assert!(snapshot.items.iter().any(
        |item| matches!(item, ThreadItem::ToolResult { tool_call_id, text, .. } if tool_call_id == &call.id && text == "sunny")
    ));
    let events = log.0.lock().unwrap();
    assert_eq!(
        events.as_slice(),
        ["started:call_1", "completed:call_1:false"]
    );
    let requests = model.requests();
    assert_eq!(requests.len(), 2);
    assert!(matches!(
        requests[1].input.last(),
        Some(InputItem::ToolResult(result)) if result.call_id == call.id
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_identical_tool_failures_stop_at_five_with_a_stable_turn_error() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let mut responses = (1..=5)
        .map(|index| {
            Ok(ModelResponse {
                output: vec![ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new(format!("repeat-{index}")).unwrap(),
                    name: ToolName::new("weather").unwrap(),
                    arguments: if index % 2 == 0 {
                        json!({"unit": "c", "city": "Paris"})
                    } else {
                        json!({"city": "Paris", "unit": "c"})
                    },
                })],
                usage: None,
                billing: None,
                stop_reason: StopReason::ToolUse,
            })
        })
        .collect::<Vec<_>>();
    responses.push(Ok(text_response("must not be invoked")));
    let model = Arc::new(ScriptedModel::new(responses));
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        Arc::new(FailingWeatherTool),
        Arc::new(SandboxActionPolicyService),
    );

    let error = match executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
    {
        Ok(_) => panic!("the fifth repeated failure must stop the Turn"),
        Err(error) => error,
    };

    assert!(matches!(error, CoreError::ToolRepetition(_)));
    let requests = model.requests();
    assert_eq!(requests.len(), 5);
    assert!(requests[3].input.iter().any(|input| matches!(
        input,
        InputItem::ToolResult(result)
            if result.content.iter().any(|content| matches!(
                content,
                ContentPart::Text(text)
                    if text.contains(crate::tool_failure_streak::TOOL_REPETITION_REMINDER)
            ))
    )));
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Failed);
    assert_eq!(
        snapshot.turns[0].failure.as_ref().map(|error| error.code),
        Some(StableTurnErrorCode::ToolRepetition)
    );
    assert_eq!(
        snapshot
            .items
            .iter()
            .filter(|item| matches!(item, ThreadItem::ToolResult { is_error: true, .. }))
            .count(),
        5
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rejects_a_model_tool_call_outside_the_invocation_capability_scope() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([Ok(ModelResponse {
        output: vec![ResponseItem::ToolCall(ToolCall {
            id: ToolCallId::new("invented-call").unwrap(),
            name: ToolName::new("invented_tool").unwrap(),
            arguments: json!({}),
        })],
        usage: None,
        billing: None,
        stop_reason: StopReason::ToolUse,
    })]));
    let executor = TurnExecutor::without_tools(threads.clone(), model);

    assert!(
        executor
            .execute(&thread_id, &turn_id, &CancellationSource::new().token())
            .await
            .is_err()
    );

    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Failed);
    assert!(
        snapshot
            .items
            .iter()
            .all(|item| !matches!(item, ThreadItem::ToolCall { .. }))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn durable_turn_instructions_stay_frozen_while_harness_context_refreshes() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let instructions = Arc::new(MutableInstructions::new("first instructions"));
    let model = Arc::new(InstructionRefreshingModel {
        instructions: Arc::clone(&instructions),
        requests: Mutex::new(Vec::new()),
    });
    let executor = TurnExecutor::new(
        threads,
        model.clone(),
        Arc::new(ReadInstructionTargetTool),
        Arc::new(SandboxActionPolicyService),
    )
    .with_harness_context_provider(instructions.clone());

    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(request_contains(&requests[0], "first instructions"));
    assert!(!request_contains(&requests[0], "second instructions"));
    assert!(request_contains(&requests[1], "second instructions"));
    assert!(request_contains(&requests[0], "first environment"));
    assert!(!request_contains(&requests[0], "second environment"));
    assert!(request_contains(&requests[1], "second environment"));
    assert!(
        requests[0]
            .instructions
            .as_deref()
            .is_some_and(|body| body.contains("test instructions"))
    );
    assert!(
        requests[1]
            .instructions
            .as_deref()
            .is_some_and(|body| body.contains("test instructions"))
    );
    assert_eq!(
        instructions.request_identities(),
        vec![
            ("session".into(), "thread".into(), turn_id.to_string()),
            ("session".into(), "thread".into(), turn_id.to_string()),
        ]
    );
    assert_eq!(
        instructions.read_paths.lock().unwrap().as_slice(),
        [Vec::<PathBuf>::new(), vec![PathBuf::from("src/lib.rs")]]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn continues_beyond_two_hundred_model_invocations() {
    const TOOL_ROUNDS: usize = 200;

    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(LongRunningToolModel::new(TOOL_ROUNDS));
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    );

    let outcome = executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(matches!(outcome, TurnExecutionOutcome::Completed(_)));
    assert_eq!(model.invocations(), TOOL_ROUNDS + 1);
    assert_eq!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::Completed
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_interrupts_the_turn_before_invoking_the_model() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([Ok(text_response("unused"))]));
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());
    let cancellation = CancellationSource::new();
    cancellation.cancel();

    assert!(matches!(
        executor
            .execute(&thread_id, &turn_id, &cancellation.token())
            .await,
        Err(CoreError::Cancelled(_))
    ));
    assert!(model.requests().is_empty());
    assert_eq!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::Interrupted
    );
}

struct CancelInputContribution(CancellationSource);
impl ash_extension_api::TurnInputContributor for CancelInputContribution {
    fn contribute<'a>(
        &'a self,
        input: ash_extension_api::TurnInputContext<'a>,
    ) -> ash_extension_api::TurnInputFuture<'a> {
        Box::pin(async move {
            self.0.cancel();
            input
                .cancellation()
                .check()
                .map_err(|error| ash_extension_api::ExtensionError::new(error.to_string()))?;
            Ok(Vec::new())
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_during_input_contribution_interrupts_without_invoking_the_model() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([Ok(text_response("unused"))]));
    let cancellation = CancellationSource::new();
    let mut extensions = ash_extension_api::ExtensionRegistryBuilder::new();
    extensions.turn_input_contributor(
        "remote-input",
        Arc::new(CancelInputContribution(cancellation.clone())),
    );
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
        .with_extensions(Arc::new(extensions.build()));
    assert!(matches!(
        executor
            .execute(&thread_id, &turn_id, &cancellation.token())
            .await,
        Err(CoreError::Cancelled(_))
    ));
    assert!(model.requests().is_empty());
    assert_eq!(
        threads.read_thread(&thread_id).await.unwrap().turns[0].status,
        TurnStatus::Interrupted
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_after_a_model_response_preserves_its_usage() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let cancellation = CancellationSource::new();
    let model = Arc::new(CancellingResponseModel {
        cancellation: cancellation.clone(),
    });
    let executor = TurnExecutor::without_tools(threads.clone(), model);

    assert!(matches!(
        executor
            .execute(&thread_id, &turn_id, &cancellation.token())
            .await,
        Err(CoreError::Cancelled(_))
    ));
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Interrupted);
    assert_eq!(snapshot.usage.model_invocations, 1);
    assert_eq!(snapshot.usage.input_tokens.reported, 9);
    assert!(snapshot.usage.input_tokens.complete);
    assert!(
        !snapshot
            .items
            .iter()
            .any(|item| matches!(item, ThreadItem::AgentMessage { .. }))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_failure_durably_fails_the_turn() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([Err(CoreError::Model(
        "offline".into(),
    ))]));
    let executor = TurnExecutor::without_tools(threads.clone(), model);

    assert!(matches!(
        executor.execute(
            &thread_id,
            &turn_id,
            &CancellationSource::new().token()
        ).await,
        Err(CoreError::Model(message)) if message == "offline"
    ));
    assert_eq!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::Failed
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retries_transient_model_failures_before_completing() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([
        Err(CoreError::ModelTransient {
            failure: ash_protocol::StableTurnError::connection_failed(),
            retry_at: None,
        }),
        Err(CoreError::ModelTransient {
            failure: ash_protocol::StableTurnError::connection_failed(),
            retry_at: None,
        }),
        Ok(text_response("recovered")),
    ]));
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    let outcome = executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(matches!(outcome, TurnExecutionOutcome::Completed(_)));
    assert_eq!(model.requests().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retries_an_invalid_model_response_once_before_failing_stably() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([
        Err(CoreError::ModelInvalidResponse),
        Err(CoreError::ModelInvalidResponse),
        Ok(text_response("must not be reached")),
    ]));
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    assert!(matches!(
        executor
            .execute(&thread_id, &turn_id, &CancellationSource::new().token())
            .await,
        Err(CoreError::ModelInvalidResponse)
    ));
    assert_eq!(model.requests().len(), 2);
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    let failure = snapshot.turns.last().unwrap().failure.as_ref().unwrap();
    assert_eq!(failure.code, StableTurnErrorCode::InvalidResponse);
    assert!(failure.retryable);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn semantic_model_failures_do_not_retry_and_keep_stable_turn_codes() {
    let cases = [
        (
            CoreError::ModelContextOverflow,
            StableTurnErrorCode::ContextOverflow,
            true,
        ),
        (
            CoreError::ModelAuthFailed,
            StableTurnErrorCode::ProviderAuth,
            false,
        ),
        (
            CoreError::ModelInvalidRequest,
            StableTurnErrorCode::InvalidRequest,
            false,
        ),
    ];

    for (error, code, retryable) in cases {
        let (threads, thread_id, turn_id) = started_turn().await;
        let model = Arc::new(ScriptedModel::new([
            Err(error.clone()),
            Ok(text_response("must not be reached")),
        ]));
        let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

        assert_eq!(
            executor
                .execute(&thread_id, &turn_id, &CancellationSource::new().token())
                .await
                .err(),
            Some(error)
        );
        assert_eq!(model.requests().len(), 1);
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        let failure = snapshot.turns.last().unwrap().failure.as_ref().unwrap();
        assert_eq!(failure.code, code);
        assert_eq!(failure.retryable, retryable);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn critical_path_keeps_failed_sampling_and_compaction_before_the_retry() {
    let (threads, thread_id, turn_id) = started_turn_with_history().await;
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let model = Arc::new(CheckpointObservingModel::new(
        threads.clone(),
        thread_id.clone(),
        turn_id.clone(),
        Ok(text_response("recovered")),
    ));
    TurnExecutor::without_tools(threads, model)
        .with_context_compaction_service(Arc::new(FixedOverflowCompaction::default()))
        .start(&thread_id, &turn_id)
        .await
        .unwrap();

    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Completed);
    let first_text = milestones.try_recv().unwrap();
    assert_eq!(path.durations.sampling_requests, 2);
    assert_eq!(path.durations.sampling_retries, 1);
    assert!(path.durations.sampling > Duration::ZERO);
    assert!(path.durations.compaction > Duration::ZERO);
    assert_eq!(
        path.durations.inference(),
        first_text.snapshot.durations.inference()
    );
    assert_same_start(first_text.snapshot, path);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_turn_records_one_terminal_path_without_a_text_milestone() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let model = Arc::new(ScriptedModel::new([
        Err(CoreError::ModelInvalidResponse),
        Err(CoreError::ModelInvalidResponse),
    ]));
    let activity = Arc::new(activity_tests::Activity::default());
    TurnExecutor::without_tools(threads.clone(), model)
        .with_execution_activity(activity.clone())
        .start(&thread_id, &turn_id)
        .await
        .unwrap();
    activity.wait_released(1).await;
    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Failed);
    assert_eq!(path.durations.sampling_requests, 2);
    assert_eq!(path.durations.sampling_retries, 1);
    assert_eq!(
        threads.read_thread(&thread_id).await.unwrap().turns[0].status,
        TurnStatus::Failed
    );
    assert!(profiles.try_recv().is_err());
    assert!(milestones.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn context_overflow_commits_one_checkpoint_before_retrying_with_the_new_snapshot() {
    let (threads, thread_id, turn_id) = started_turn_with_history().await;
    let model = Arc::new(CheckpointObservingModel::new(
        threads.clone(),
        thread_id.clone(),
        turn_id.clone(),
        Ok(text_response("recovered")),
    ));
    let compaction = Arc::new(FixedOverflowCompaction::default());
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
        .with_context_compaction_service(compaction.clone());

    let outcome = executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(matches!(outcome, TurnExecutionOutcome::Completed(_)));
    assert_eq!(model.requests().len(), 2);
    assert_eq!(compaction.calls.load(Ordering::Relaxed), 1);
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.context_checkpoints.len(), 1);
    assert_eq!(snapshot.context_overflow_recoveries.len(), 1);
    assert_eq!(
        snapshot.context_overflow_recoveries.get(&turn_id),
        Some(&snapshot.context_checkpoints[0].checkpoint_id)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_context_overflow_fails_stably_without_another_compaction() {
    let (threads, thread_id, turn_id) = started_turn_with_history().await;
    let model = Arc::new(CheckpointObservingModel::new(
        threads.clone(),
        thread_id.clone(),
        turn_id.clone(),
        Err(CoreError::ModelContextOverflow),
    ));
    let compaction = Arc::new(FixedOverflowCompaction::default());
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
        .with_context_compaction_service(compaction.clone());

    assert_eq!(
        executor
            .execute(&thread_id, &turn_id, &CancellationSource::new().token())
            .await
            .err(),
        Some(CoreError::ModelContextOverflow)
    );

    assert_eq!(model.requests().len(), 2);
    assert_eq!(compaction.calls.load(Ordering::Relaxed), 1);
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.context_checkpoints.len(), 1);
    let failure = snapshot.turns.last().unwrap().failure.as_ref().unwrap();
    assert_eq!(failure.code, StableTurnErrorCode::ContextOverflow);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_during_overflow_compaction_prevents_the_checkpoint_and_retry() {
    let (threads, thread_id, turn_id) = started_turn_with_history().await;
    let model = Arc::new(CheckpointObservingModel::new(
        threads.clone(),
        thread_id.clone(),
        turn_id.clone(),
        Ok(text_response("must not be reached")),
    ));
    let compaction = Arc::new(BlockingOverflowCompaction::default());
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
        .with_context_compaction_service(compaction.clone());

    executor.start(&thread_id, &turn_id).await.unwrap();
    compaction.wait_until_entered();
    threads
        .interrupt_turn(
            &thread_id,
            crate::InterruptTurnRequest {
                command_id: CommandId::new("cancel-overflow-compaction").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                turn_id: turn_id.clone(),
            },
        )
        .await
        .unwrap();
    wait_for_turn_status(&threads, &thread_id, &turn_id, TurnStatus::Interrupted).await;
    wait_for_flag(
        &compaction.was_cancelled,
        "overflow compaction was not cancelled",
    );

    assert_eq!(model.requests().len(), 1);
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(snapshot.context_checkpoints.is_empty());
    assert!(snapshot.context_overflow_recoveries.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_recovery_dispatch_is_durable_and_does_not_retry_on_the_next_restart() {
    struct RecoveryModel(Arc<ScriptedModel>);
    #[async_trait::async_trait]
    impl ModelService for RecoveryModel {
        async fn snapshot(
            &self,
            selection: ModelSelection<'_>,
        ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
            match selection {
                ModelSelection::ConfiguredDefault => Err(CoreError::ModelAuthFailed),
                ModelSelection::Session(_) => Ok(Some(self.0.clone())),
            }
        }
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move { unreachable!("model selection failed before dispatch") })
        }
    }
    let store = Arc::new(InMemoryThreadStore::default());
    let (original, thread_id, turn_id) =
        started_turn_with_store(ash_protocol::ToolMode::Direct, store.clone()).await;
    original
        .record_tool_call(
            &thread_id,
            &turn_id,
            crate::RecordToolCallRequest {
                tool_call_id: None,
                name: ToolName::new("weather").unwrap(),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .await
        .unwrap();
    let healthy_thread = ThreadId::new("z-healthy-thread").unwrap();
    original
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("healthy-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("healthy-session").unwrap(),
            thread_id: healthy_thread.clone(),
            title: "healthy task".into(),
        })
        .await
        .unwrap();
    let healthy_turn = original
        .start_turn(
            &healthy_thread,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("healthy-start").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: Some(ModelRef::new(
                    ProviderId::new("test").unwrap(),
                    ModelId::new("healthy").unwrap(),
                )),
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "finish the healthy task".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    original
        .record_tool_call(
            &healthy_thread,
            &healthy_turn,
            crate::RecordToolCallRequest {
                tool_call_id: None,
                name: ToolName::new("weather").unwrap(),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .await
        .unwrap();
    drop(original);
    let recovered = Arc::new(ThreadController::with_store(store.clone()));
    let before = recovered.recover_thread(&thread_id).await.unwrap();
    recovered.recover_thread(&healthy_thread).await.unwrap();
    assert_eq!(before.turns[0].status, TurnStatus::Running);
    let (milestones, profiles) = observe_milestones(&recovered, |_| true);
    let activity = Arc::new(activity_tests::Activity::default());
    let updates = Arc::new(RecordingUpdates::default());
    let model = Arc::new(ScriptedModel::new([Ok(text_response("healthy answer"))]));
    let executor =
        TurnExecutor::without_tools(recovered.clone(), Arc::new(RecoveryModel(model.clone())))
            .with_execution_activity(activity.clone())
            .with_thread_updates(updates.clone());
    assert_eq!(
        executor
            .resume_recovered_tool_continuations()
            .await
            .unwrap(),
        1
    );
    wait_for_turn_status(
        &recovered,
        &healthy_thread,
        &healthy_turn,
        TurnStatus::Completed,
    )
    .await;
    assert_eq!(model.requests().len(), 1);
    activity.wait_released(1).await;
    assert!(
        milestones.try_recv().is_err(),
        "no start time survives recovery"
    );
    let profile = profiles.try_recv().unwrap();
    assert_eq!(profile.turn_id, healthy_turn);
    assert!(profile.snapshot.is_none());
    assert!(profiles.try_recv().is_err());
    let failed = recovered.read_thread(&thread_id).await.unwrap();
    assert_eq!(failed.turns[0].status, TurnStatus::Failed);
    assert_eq!(
        failed.turns[0].failure,
        Some(StableTurnError::model_invocation_failed())
    );
    assert_eq!(failed.items, before.items);
    assert!(updates.updates().iter().any(|update| matches!(
        update.update,
        ThreadUpdate::Committed {
            event: ash_protocol::ThreadEvent::TurnFailed { .. }
        }
    )));
    assert!(
        !recovered
            .thread_catalog_record(&thread_id)
            .await
            .unwrap()
            .requires_startup_recovery
    );
    drop(executor);
    drop(recovered);
    let restarted = Arc::new(ThreadController::with_store(store));
    assert_eq!(
        restarted.recover_thread(&thread_id).await.unwrap().sequence,
        failed.sequence
    );
    let unused = Arc::new(ScriptedModel::new([Ok(text_response("must not execute"))]));
    assert_eq!(
        TurnExecutor::without_tools(restarted, unused.clone())
            .resume_recovered_tool_continuations()
            .await
            .unwrap(),
        0
    );
    assert!(unused.requests().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_recovery_dispatch_propagates_failure_to_persist_the_terminal_state() {
    struct UnavailableModel;
    #[async_trait::async_trait]
    impl ModelService for UnavailableModel {
        async fn snapshot(
            &self,
            _: ModelSelection<'_>,
        ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
            Err(CoreError::ModelAuthFailed)
        }
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move { unreachable!("model selection failed before dispatch") })
        }
    }
    struct Guard;
    impl core_api::LeaseGuard for Guard {}
    struct RecoveryLease(AtomicBool);
    impl core_api::WriterLease<ThreadId> for RecoveryLease {
        fn acquire(&self, _: &ThreadId) -> Result<Box<dyn core_api::LeaseGuard>, CoreError> {
            if self.0.load(Ordering::Relaxed) {
                return Err(CoreError::Journal("writer unavailable".into()));
            }
            Ok(Box::new(Guard))
        }
    }
    let store = Arc::new(InMemoryThreadStore::default());
    let (source, thread_id, turn_id) =
        started_turn_with_store(ash_protocol::ToolMode::Direct, store.clone()).await;
    source
        .record_tool_call(
            &thread_id,
            &turn_id,
            crate::RecordToolCallRequest {
                tool_call_id: None,
                name: ToolName::new("weather").unwrap(),
                arguments_json: "{}".into(),
                binding: None,
            },
        )
        .await
        .unwrap();
    let lease = Arc::new(RecoveryLease(AtomicBool::new(false)));
    let threads = Arc::new(ThreadController::with_store_and_lease(
        store.clone(),
        lease.clone(),
    ));
    threads.recover_thread(&thread_id).await.unwrap();
    lease.0.store(true, Ordering::Relaxed);
    let updates = Arc::new(RecordingUpdates::default());
    let executor = TurnExecutor::without_tools(threads.clone(), Arc::new(UnavailableModel))
        .with_thread_updates(updates.clone());
    assert_eq!(
        executor.resume_recovered_tool_continuations().await,
        Err(CoreError::Journal("writer unavailable".into()))
    );
    assert_eq!(
        ThreadController::with_store(store)
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns[0]
            .status,
        TurnStatus::Running
    );
    assert!(updates.updates().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restart_after_overflow_checkpoint_commit_does_not_replay_the_model_call() {
    let store = Arc::new(InMemoryThreadStore::default());
    let original = Arc::new(ThreadController::with_store(store.clone()));
    let thread_id = ThreadId::new("overflow-restart-thread").unwrap();
    original
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("overflow-restart-session").unwrap(),
            thread_id: thread_id.clone(),
            title: "overflow restart".into(),
        })
        .await
        .unwrap();
    let history_turn = original
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("overflow-restart-history").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "history".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    original
        .complete_turn(&thread_id, &history_turn, "answer".repeat(100))
        .await
        .unwrap();
    let current_turn = original
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("overflow-restart-current").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "continue".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let source = original.read_thread(&thread_id).await.unwrap();
    let covered_end_sequence = source
        .items
        .iter()
        .filter(|item| item.turn_id() == &history_turn)
        .filter_map(|item| source.item_sequences.get(item.item_id()))
        .copied()
        .max()
        .unwrap();
    original
        .commit_context_overflow_recovery(
            &thread_id,
            &current_turn,
            CommitContextCheckpointRequest {
                referenced_items: source
                    .items
                    .iter()
                    .filter(|item| {
                        source
                            .item_sequences
                            .get(item.item_id())
                            .is_some_and(|sequence| *sequence <= covered_end_sequence)
                    })
                    .map(|item| item.item_id().clone())
                    .collect(),
                source_thread_sequence: source.sequence,
                covered: ash_protocol::ContextSourceRange {
                    start_sequence: 1,
                    end_sequence: covered_end_sequence,
                },
                summary: "overflow checkpoint".into(),
                schema_revision: "context-checkpoint-v1".into(),
                prompt_revision: "compaction-test-v1".into(),
                context_policy_revision: "context-policy-v1".into(),
                generator_model: None,
            },
        )
        .await
        .unwrap();

    let recovered = Arc::new(ThreadController::with_store(store));
    let snapshot = recovered.recover_thread(&thread_id).await.unwrap();
    let model = Arc::new(ScriptedModel::new([Ok(text_response(
        "must not be invoked",
    ))]));
    let executor = TurnExecutor::without_tools(recovered, model.clone());

    assert_eq!(
        executor
            .resume_recovered_tool_continuations()
            .await
            .unwrap(),
        0
    );
    assert!(model.requests().is_empty());
    assert_eq!(
        snapshot
            .turns
            .iter()
            .find(|turn| turn.turn_id == current_turn)
            .unwrap()
            .status,
        TurnStatus::Interrupted
    );
    assert_eq!(snapshot.context_checkpoints.len(), 1);
    assert_eq!(snapshot.context_overflow_recoveries.len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retries_one_empty_response_and_completes_refusal_as_agent_message() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: Vec::new(),
            usage: Some(ModelUsage {
                input_tokens: Some(10),
                output_tokens: Some(1),
                cached_input_tokens: Some(2),
                cache_write_input_tokens: Some(0),
                reasoning_tokens: None,
            }),
            billing: None,
            stop_reason: StopReason::Completed,
        }),
        Ok(ModelResponse {
            output: vec![ResponseItem::Refusal("cannot comply".into())],
            usage: Some(ModelUsage {
                input_tokens: Some(12),
                output_tokens: Some(3),
                cached_input_tokens: None,
                cache_write_input_tokens: None,
                reasoning_tokens: Some(1),
            }),
            billing: None,
            stop_reason: StopReason::Completed,
        }),
    ]));
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());

    let outcome = executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(matches!(
        outcome,
        TurnExecutionOutcome::Completed(crate::CompletedTurn {
            item: ThreadItem::AgentMessage { ref text, .. },
            ..
        }) if text == "cannot comply"
    ));
    assert_eq!(model.requests().len(), 2);
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.usage.model_invocations, 2);
    assert_eq!(snapshot.usage.input_tokens.reported, 22);
    assert!(snapshot.usage.input_tokens.complete);
    assert_eq!(snapshot.usage.output_tokens.reported, 4);
    assert!(snapshot.usage.output_tokens.complete);
    assert_eq!(snapshot.usage.cached_input_tokens.reported, 2);
    assert!(!snapshot.usage.cached_input_tokens.complete);
    assert_eq!(snapshot.usage.reasoning_tokens.reported, 1);
    assert!(!snapshot.usage.reasoning_tokens.complete);
    assert_eq!(snapshot.turns[0].usage, snapshot.usage);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tool_steps_keep_unreported_results_in_the_estimate_without_inventing_usage() {
    let store = Arc::new(InMemoryThreadStore::default());
    let model = ModelRef::new(
        ProviderId::new("provider").unwrap(),
        ModelId::new("model").unwrap(),
    );
    let (threads, thread_id, turn_id) =
        started_turn_with_model(ash_protocol::ToolMode::Direct, store.clone(), Some(model)).await;
    let forecast = |call_id: &str, usage| {
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new(call_id).unwrap(),
                name: ToolName::new("weather").unwrap(),
                arguments: json!({"city": "Paris"}),
            })],
            usage,
            billing: None,
            stop_reason: StopReason::ToolUse,
        })
    };
    let model = Arc::new(ScriptedModel::new([
        forecast(
            "forecast-1",
            Some(ModelUsage {
                input_tokens: Some(2000),
                output_tokens: Some(40),
                ..Default::default()
            }),
        ),
        forecast("forecast-2", None),
        Ok(text_response("done")),
    ]));
    TurnExecutor::new(
        threads.clone(),
        model,
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    )
    .execute(&thread_id, &turn_id, &CancellationSource::new().token())
    .await
    .unwrap();

    let estimates = store
        .events()
        .into_iter()
        .filter_map(|event| match event.event {
            ash_protocol::ThreadEvent::ModelInvocationRecorded { record, .. } => {
                record.input_estimate
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(estimates.len(), 3);
    assert_eq!(
        estimates[0].estimator_revision,
        crate::context::CONTEXT_ESTIMATOR_REVISION
    );
    assert_eq!(estimates[1].estimator_revision, "reported-prefix-bytes-v1");
    // The reported 2040 covers the first call. Add its result, then one unreported call/result pair.
    assert_eq!(estimates[1].estimated_input_tokens, 2040 + 14);
    assert_eq!(estimates[2].estimated_input_tokens, 2040 + 14 + 18 + 14);
    let usage = threads.read_thread(&thread_id).await.unwrap().usage;
    assert_eq!(usage.model_invocations, 3);
    assert_eq!(usage.input_tokens.reported, 2000);
    assert_eq!(usage.output_tokens.reported, 40);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restored_usage_baseline_counts_only_new_input_after_restart() {
    let store = Arc::new(InMemoryThreadStore::default());
    let model = ModelRef::new(
        ProviderId::new("provider").unwrap(),
        ModelId::new("model").unwrap(),
    );
    let (original, thread_id, turn_id) = started_turn_with_model(
        ash_protocol::ToolMode::Direct,
        store.clone(),
        Some(model.clone()),
    )
    .await;
    let response = ModelResponse {
        usage: Some(ModelUsage {
            input_tokens: Some(2000),
            output_tokens: Some(40),
            ..Default::default()
        }),
        ..text_response("answer")
    };
    TurnExecutor::without_tools(original, Arc::new(ScriptedModel::new([Ok(response)])))
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    let threads = Arc::new(ThreadController::with_store(store.clone()));
    threads.recover_thread(&thread_id).await.unwrap();
    let turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("after-restart").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: Some(model),
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "next".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    TurnExecutor::without_tools(
        threads.clone(),
        Arc::new(ScriptedModel::new([Ok(text_response("done"))])),
    )
    .execute(&thread_id, &turn_id, &CancellationSource::new().token())
    .await
    .unwrap();
    let estimate = store
        .events()
        .into_iter()
        .rev()
        .find_map(|event| match event.event {
            ash_protocol::ThreadEvent::ModelInvocationRecorded { record, .. } => {
                record.input_estimate
            }
            _ => None,
        })
        .unwrap();
    assert_eq!(estimate.estimator_revision, "reported-prefix-bytes-v1");
    assert_eq!(estimate.estimated_input_tokens, 2040 + 7);
    let usage = threads.read_thread(&thread_id).await.unwrap().usage;
    assert_eq!(usage.model_invocations, 2);
    assert_eq!(usage.input_tokens.reported, 2000);
    assert!(!usage.input_tokens.complete);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_usage_and_goal_projection_are_identical_after_recovery() {
    let store = Arc::new(InMemoryThreadStore::default());
    let original = Arc::new(ThreadController::with_store(store.clone()));
    let thread_id = ThreadId::new("usage-recovery-thread").unwrap();
    original
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("usage-recovery-session").unwrap(),
            thread_id: thread_id.clone(),
            title: "usage recovery".into(),
        })
        .await
        .unwrap();
    let model_ref = ModelRef::new(
        ProviderId::new("provider").unwrap(),
        ModelId::new("priced-model").unwrap(),
    );
    original
        .create_goal(&thread_id, "finish the task".into(), Some(2))
        .await
        .unwrap();
    let turn_id = original
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("usage-recovery-start").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: Some(model_ref.clone()),
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "hello".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(ScriptedModel::new([Ok(ModelResponse {
        output: vec![ResponseItem::Text("answer".into())],
        usage: Some(ModelUsage {
            input_tokens: Some(11),
            output_tokens: Some(2),
            cached_input_tokens: None,
            cache_write_input_tokens: None,
            reasoning_tokens: None,
        }),
        billing: None,
        stop_reason: StopReason::Completed,
    })]));
    TurnExecutor::without_tools(original.clone(), model)
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let before_restart = original.read_thread(&thread_id).await.unwrap();
    let before_calibration = before_restart
        .context_calibration(&model_ref, crate::context::CONTEXT_ESTIMATOR_REVISION)
        .cloned()
        .expect("selected-model invocation must derive a calibration sample");
    let invocation = store
        .events()
        .into_iter()
        .find_map(|event| match event.event {
            ash_protocol::ThreadEvent::ModelInvocationRecorded { record, .. } => Some(record),
            _ => None,
        })
        .expect("model response must commit an invocation fact");
    assert_eq!(invocation.requested_model, Some(model_ref.clone()));
    assert_eq!(
        invocation
            .usage
            .as_ref()
            .and_then(|usage| usage.input_tokens),
        Some(11)
    );
    assert!(matches!(
        invocation.reference_cost,
        ash_protocol::ModelReferenceCostRecord::Unpriced {
            reason: ash_protocol::ModelReferenceCostReason::MissingBillingContext
        }
    ));

    let recovered = ThreadController::with_store(store);
    let after_restart = recovered.recover_thread(&thread_id).await.unwrap();

    assert_eq!(after_restart.usage, before_restart.usage);
    assert_eq!(after_restart.usage.model_invocations, 1);
    assert_eq!(after_restart.usage.input_tokens.reported, 11);
    assert!(after_restart.usage.input_tokens.complete);
    assert!(!after_restart.usage.cached_input_tokens.complete);
    assert_eq!(
        after_restart.context_calibration(&model_ref, crate::context::CONTEXT_ESTIMATOR_REVISION),
        Some(&before_calibration)
    );
    assert_eq!(before_calibration.samples(), 1);
    assert_eq!(after_restart.goal, before_restart.goal);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unary_turns_commit_the_final_message_without_incremental_updates() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let updates = Arc::new(RecordingUpdates::default());
    let model = Arc::new(ScriptedModel::new([Ok(text_response("complete answer"))]));
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
        .with_thread_updates(updates.clone());

    let result = executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();

    assert!(
        matches!(result, TurnExecutionOutcome::Completed(crate::CompletedTurn {
        item: ThreadItem::AgentMessage { ref text, .. }, ..
    }) if text == "complete answer")
    );
    assert_eq!(model.requests().len(), 1);
    assert!(
        !updates
            .updates()
            .iter()
            .any(|update| matches!(update.update, ThreadUpdate::ItemDelta { .. }))
    );
    assert!(threads.read_thread(&thread_id).await.unwrap().items.iter().any(
        |item| matches!(item, ThreadItem::AgentMessage { text, .. } if text == "complete answer")
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streaming_delta_and_final_item_share_one_identity() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let updates = Arc::new(RecordingUpdates::default());
    let executor = TurnExecutor::without_tools(threads.clone(), Arc::new(ChunkedModel))
        .with_thread_updates(updates.clone());

    executor.start(&thread_id, &turn_id).await.unwrap();
    wait_for_turn_status(&threads, &thread_id, &turn_id, TurnStatus::Completed).await;

    let updates = updates.updates();
    let started_item_id = updates.iter().find_map(|update| match &update.update {
        ThreadUpdate::ItemStarted {
            item: ThreadItem::AgentMessage { item_id, .. },
            ..
        } => Some(item_id.clone()),
        _ => None,
    });
    let delta_item_id = updates.iter().find_map(|update| match &update.update {
        ThreadUpdate::ItemDelta { item_id, .. } => Some(item_id.clone()),
        _ => None,
    });
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    let completed_item_id = snapshot.items.iter().find_map(|item| match item {
        ThreadItem::AgentMessage {
            item_id, citations, ..
        } => {
            assert_eq!(
                citations.as_deref(),
                Some(chunked_model_citations().as_slice())
            );
            Some(item_id.clone())
        }
        _ => None,
    });

    assert_eq!(started_item_id, delta_item_id);
    assert_eq!(delta_item_id, completed_item_id);
    let text = updates
        .iter()
        .filter_map(|update| match &update.update {
            ThreadUpdate::ItemDelta {
                delta: ash_protocol::ItemDelta::AgentMessage { text },
                ..
            } => Some(text.as_str()),
            _ => None,
        })
        .collect::<String>();
    assert_eq!(text, "hello");
    let cursors = updates
        .iter()
        .filter_map(|update| update.stream_cursor.as_ref())
        .collect::<Vec<_>>();
    assert!(!cursors.is_empty());
    assert!(
        cursors
            .iter()
            .all(|cursor| cursor.stream_instance_id == cursors[0].stream_instance_id)
    );
    assert_eq!(
        cursors
            .iter()
            .map(|cursor| cursor.sequence)
            .collect::<Vec<_>>(),
        (1..=u64::try_from(cursors.len()).unwrap()).collect::<Vec<_>>()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn streaming_hidden_markup_is_filtered_across_chunk_boundaries() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let (milestones, profiles) = observe_milestones(&threads, |candidate| candidate.text == "lo");
    let updates = Arc::new(RecordingUpdates::default());
    let executor = TurnExecutor::without_tools(threads.clone(), Arc::new(HiddenMarkupChunkedModel))
        .with_thread_updates(updates.clone());

    executor.start(&thread_id, &turn_id).await.unwrap();
    wait_for_turn_status(&threads, &thread_id, &turn_id, TurnStatus::Completed).await;

    let event = milestones.try_recv().unwrap();
    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Completed);
    assert!(event.snapshot.durations.sampling > Duration::ZERO);
    assert!(event.snapshot.durations.sampling < path.durations.sampling);
    assert_same_start(event.snapshot, path);
    assert_eq!(event.thread_id, thread_id);
    assert_eq!(event.turn_id, turn_id);
    let MilestoneSource::AssistantText {
        item_id,
        stream_id: Some(stream_id),
    } = event.source
    else {
        panic!("expected streamed assistant text");
    };
    assert!(updates.updates().iter().any(|update| {
        matches!(&update.update, ThreadUpdate::ItemDelta {
            item_id: id,
            delta: ash_protocol::ItemDelta::AgentMessage { text },
            ..
        } if id == &item_id && text == "lo")
            && update.stream_cursor.as_ref().unwrap().stream_instance_id == stream_id
    }));
    let streamed_text = updates
        .updates()
        .into_iter()
        .filter_map(|update| match update.update {
            ThreadUpdate::ItemDelta {
                delta: ash_protocol::ItemDelta::AgentMessage { text },
                ..
            } => Some(text),
            _ => None,
        })
        .collect::<String>();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    let final_text = snapshot.items.iter().find_map(|item| match item {
        ThreadItem::AgentMessage { text, .. } => Some(text.as_str()),
        _ => None,
    });

    assert_eq!(streamed_text, "hello<");
    assert_eq!(final_text, Some("hello<"));
    assert!(!streamed_text.contains("oai-mem-citation"));
    assert!(!streamed_text.contains("private-source"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn per_thread_mailboxes_run_independently_and_interrupt_the_active_turn() {
    let (threads, slow_thread_id, slow_turn_id) = started_turn().await;
    let (milestones, profiles) =
        observe_milestones(&threads, |candidate| candidate.text.ends_with("result"));
    let fast_thread_id = ThreadId::new("fast-thread").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("session").unwrap(),
            thread_id: fast_thread_id.clone(),
            title: "fast".into(),
        })
        .await
        .unwrap();
    let fast_turn_id = threads
        .start_turn(
            &fast_thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("fast-start").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "fast".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(BlockingFirstModel::default());
    let activity = Arc::new(activity_tests::Activity::default());
    let updates = Arc::new(RecordingUpdates::default());
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
        .with_execution_activity(activity.clone())
        .with_thread_updates(updates.clone());

    executor
        .start(&slow_thread_id, &slow_turn_id)
        .await
        .unwrap();
    model.wait_until_slow_invocation_enters();
    activity.assert_active(1);
    executor
        .start(&fast_thread_id, &fast_turn_id)
        .await
        .unwrap();
    wait_for_turn_status(
        &threads,
        &fast_thread_id,
        &fast_turn_id,
        TurnStatus::Completed,
    )
    .await;
    activity.wait_released(1).await;
    activity.assert_active(1);

    threads
        .interrupt_turn(
            &slow_thread_id,
            crate::InterruptTurnRequest {
                command_id: CommandId::new("slow-interrupt").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                turn_id: slow_turn_id.clone(),
            },
        )
        .await
        .unwrap();
    wait_for_turn_status(
        &threads,
        &slow_thread_id,
        &slow_turn_id,
        TurnStatus::Interrupted,
    )
    .await;

    wait_for_flag(&model.slow_was_cancelled, "slow model was not cancelled");
    activity.wait_released(2).await;
    activity.assert_active(0);
    assert!(model.late_delta_rejected.load(Ordering::Relaxed));
    let event = milestones.try_recv().unwrap();
    let fast = terminal_path(
        &profiles,
        &fast_turn_id,
        TurnExecutionTerminalState::Completed,
    );
    let slow = terminal_path(
        &profiles,
        &slow_turn_id,
        TurnExecutionTerminalState::Interrupted,
    );
    assert_eq!(fast.durations.sampling_requests, 1);
    assert_eq!(slow.durations.sampling_requests, 1);
    assert!(profiles.try_recv().is_err());
    assert_eq!(event.thread_id, fast_thread_id);
    assert_eq!(event.turn_id, fast_turn_id);
    assert!(milestones.try_recv().is_err());
    assert!(!updates.updates().iter().any(|update| matches!(
        &update.update,
        ThreadUpdate::ItemDelta {
            delta: ash_protocol::ItemDelta::AgentMessage { text }, ..
        } if text == "late result"
    )));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interrupt_propagates_to_the_active_tool_call() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let call = ToolCall {
        id: ToolCallId::new("blocking_call").unwrap(),
        name: ToolName::new("blocking").unwrap(),
        arguments: json!({}),
    };
    let model = Arc::new(ScriptedModel::new([Ok(ModelResponse {
        output: vec![ResponseItem::ToolCall(call)],
        usage: None,
        billing: None,
        stop_reason: StopReason::ToolUse,
    })]));
    let tool = Arc::new(BlockingTool::default());
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        tool.clone(),
        Arc::new(SandboxActionPolicyService),
    );

    executor.start(&thread_id, &turn_id).await.unwrap();
    tool.wait_until_entered();
    threads
        .interrupt_turn(
            &thread_id,
            crate::InterruptTurnRequest {
                command_id: CommandId::new("tool-interrupt").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                turn_id: turn_id.clone(),
            },
        )
        .await
        .unwrap();

    wait_for_turn_status(&threads, &thread_id, &turn_id, TurnStatus::Interrupted).await;
    wait_for_flag(
        &tool.was_cancelled,
        "active tool did not observe cancellation",
    );
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(
        snapshot
            .started_tool_calls
            .contains(&ToolCallId::new("blocking_call").unwrap())
    );
    assert!(!snapshot.items.iter().any(
        |item| matches!(item, ThreadItem::ToolResult { tool_call_id, .. } if tool_call_id.as_str() == "blocking_call")
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn running_tool_user_input_is_durable_and_resumes_the_same_execution() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let call = ToolCall {
        id: ToolCallId::new("interactive_call").unwrap(),
        name: ToolName::new("interactive").unwrap(),
        arguments: json!({}),
    };
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(call)],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        Arc::new(InteractiveTool),
        Arc::new(SandboxActionPolicyService),
    );

    executor.start(&thread_id, &turn_id).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(1);
    let pending = loop {
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        if let Some(interaction) = snapshot.turns[0].pending_interaction.clone() {
            break (snapshot.sequence, interaction);
        }
        assert!(
            Instant::now() < deadline,
            "interactive tool did not request input"
        );
        thread::sleep(Duration::from_millis(2));
    };
    assert!(matches!(
        pending.1.request,
        ash_protocol::AgentRequest::UserInput { .. }
    ));
    let resolved = threads
        .resolve_turn_interaction(
            &thread_id,
            crate::ResolveTurnInteractionRequest {
                command_id: CommandId::new("resolve-interactive").unwrap(),
                expected_sequence: SequenceExpectation::Exact(pending.0),
                turn_id: turn_id.clone(),
                request_id: pending.1.request_id,
                response: AgentResponse::UserInput {
                    response: RequestUserInputResponse {
                        answers: BTreeMap::from([(
                            "city".into(),
                            UserInputAnswer {
                                value: "Paris".into(),
                            },
                        )]),
                    },
                },
            },
        )
        .await
        .unwrap();
    assert!(resolved.live_execution_woken);

    wait_for_turn_status(&threads, &thread_id, &turn_id, TurnStatus::Completed).await;
    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Completed);
    assert!(path.durations.tools > Duration::ZERO);
    assert!(path.durations.user_wait > Duration::ZERO);
    let dispatch = milestones.try_recv().unwrap();
    assert!(matches!(
        dispatch.source,
        MilestoneSource::DirectToolStart { .. }
    ));
    assert_eq!(dispatch.snapshot.durations.user_wait, Duration::ZERO);
    assert_eq!(
        milestones.try_recv().unwrap().snapshot.durations.user_wait,
        path.durations.user_wait
    );
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ThreadItem::ToolResult { text, is_error: false, .. } if text == "Paris"
    )));
}

#[tokio::test]
async fn only_auto_turns_initialize_a_frozen_review_session() {
    let starts = Arc::new(AtomicUsize::new(0));
    let observed = starts.clone();
    let policy = crate::TurnActionPolicy::with_reviewer_factory(
        Arc::new(SandboxActionPolicyService),
        Arc::new(move |_| {
            observed.fetch_add(1, Ordering::SeqCst);
            Box::pin(async { Ok(ash_extension_api::ApprovalReviewer::Unavailable) })
        }),
    );
    for mode in [
        ash_protocol::ApprovalMode::Manual,
        ash_protocol::ApprovalMode::BypassPermissions,
    ] {
        let frozen = policy
            .snapshot_for_mode(Arc::new(ScriptedModel::new([])), mode)
            .await
            .unwrap();
        assert!(frozen.is_none());
    }
    assert_eq!(starts.load(Ordering::SeqCst), 0);
    let frozen = policy
        .snapshot_for_mode(
            Arc::new(ScriptedModel::new([])),
            ash_protocol::ApprovalMode::Auto,
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(frozen.revision(), policy.revision());
    assert_eq!(starts.load(Ordering::SeqCst), 1);
}

struct ScriptedModel {
    web_search: core_api::ModelWebSearch,
    responses: Mutex<VecDeque<Result<ModelResponse, CoreError>>>,
    requests: Mutex<Vec<ModelRequest>>,
    reasoning: Option<ReasoningConfig>,
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn abandoned_network_request_cancels_approval_without_restarting_the_tool() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let request_lifetime = CancellationSource::new();
    let tools = Arc::new(NetworkApprovalTool {
        request_lifetime: request_lifetime.clone(),
        executions: AtomicUsize::new(0),
    });
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("network-call").unwrap(),
                name: ToolName::new("network-tool").unwrap(),
                arguments: json!({}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        tools.clone(),
        Arc::new(NetworkPromptPolicy),
    );
    executor.start(&thread_id, &turn_id).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        if matches!(
            snapshot.turns[0]
                .pending_interaction
                .as_ref()
                .map(|pending| &pending.request),
            Some(ash_protocol::AgentRequest::Approval { .. })
        ) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "network request did not ask for approval: {snapshot:#?}"
        );
        thread::sleep(Duration::from_millis(2));
    }
    request_lifetime.cancel();
    wait_for_turn_status(&threads, &thread_id, &turn_id, TurnStatus::Completed).await;
    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Completed);
    assert!(path.durations.tools > Duration::ZERO);
    assert!(path.durations.user_wait > Duration::ZERO);
    let dispatch = milestones.try_recv().unwrap();
    assert!(matches!(
        dispatch.source,
        MilestoneSource::DirectToolStart { .. }
    ));
    assert_eq!(dispatch.snapshot.durations.user_wait, Duration::ZERO);
    assert_eq!(
        milestones.try_recv().unwrap().snapshot.durations.user_wait,
        path.durations.user_wait
    );
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(snapshot.turns[0].pending_interaction.is_none());
    assert_eq!(tools.executions.load(Ordering::Relaxed), 1);
    assert!(
        threads
            .thread_updates_after(&thread_id, 0)
            .await
            .unwrap()
            .iter()
            .any(|update| matches!(
                &update.update,
                ThreadUpdate::Committed {
                    event: ash_protocol::ThreadEvent::InteractionCancelled {
                        reason: ash_protocol::InteractionCancelReason::OwnerDisconnected,
                        ..
                    },
                    ..
                }
            ))
    );
}

struct NetworkPromptPolicy;

impl ActionPolicyService for NetworkPromptPolicy {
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
            if request.action().kind() == &ActionKind::NetworkRequest {
                Ok(ExecutionDecision::AskUser(
                    ash_action_policy::ApprovalRequest::new(
                        request.action().digest().clone(),
                        request.action().required_capabilities().clone(),
                        "approve this destination",
                    ),
                ))
            } else {
                Ok(ExecutionDecision::RunSandboxed(SandboxPolicy::new(
                    FileSystemAccess::ReadOnly,
                    NetworkAccess::Managed,
                )))
            }
        })
    }
}

struct NetworkApprovalTool {
    request_lifetime: CancellationSource,
    executions: AtomicUsize,
}

impl ToolService for NetworkApprovalTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![tool_definition("network-tool")]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(b"network-parent"),
                    ActionKind::LocalProcess(ash_protocol::ProcessInvocationKind::Direct),
                    "run a network command",
                    CapabilitySet::new([]),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, "network-tool"),
                SandboxCompatibility::Supported(SandboxPolicy::new(
                    FileSystemAccess::ReadOnly,
                    NetworkAccess::Managed,
                )),
                ActionPolicyRevision::new("test-policy-v1"),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ToolExecutionFacts,
        interactions: Arc<dyn ToolInteractionService>,
        _: &'a mut dyn ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            self.executions.fetch_add(1, Ordering::Relaxed);
            let review = ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(b"network-request"),
                    ActionKind::NetworkRequest,
                    "connect to example.com:443",
                    CapabilitySet::new([Capability::new(
                        CapabilityKind::Network,
                        "https://example.com:443",
                    )]),
                )
                .with_network_target("https", "example.com", Some(443)),
                ActionProvenance::new(ActionSource::BuiltInTool, "network-tool"),
                SandboxCompatibility::NotApplicable {
                    reason: "the proxy controls the network request".into(),
                },
                ActionPolicyRevision::new("test-policy-v1"),
            );
            assert!(
                interactions
                    .approve_network_async(&review, &self.request_lifetime.token())
                    .await
                    .is_err()
            );
            Ok(ToolExecutionOutput::Failure(
                "network request abandoned".into(),
            ))
        })
    }
}

#[derive(Default)]
struct BatchedCompactionModel {
    requests: Mutex<Vec<ModelRequest>>,
}

#[async_trait::async_trait]
impl ModelService for BatchedCompactionModel {
    async fn context_budget(&self, _: ModelSelection<'_>) -> Result<ContextBudget, CoreError> {
        Ok(ContextBudget::core_managed(
            ContextTokenCount::new(2_400),
            ContextTokenCount::new(200),
            ContextTokenCount::new(100),
            ContextCompactionLimit::ContextWindow,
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
            let mut response = text_response("batch checkpoint");
            response.usage = Some(ModelUsage {
                input_tokens: Some(100),
                output_tokens: Some(8),
                cached_input_tokens: None,
                cache_write_input_tokens: None,
                reasoning_tokens: None,
            });
            Ok(response)
        })
    }
}

struct CancellingResponseModel {
    cancellation: CancellationSource,
}

impl ModelService for CancellingResponseModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.cancellation.cancel();
            Ok(ModelResponse {
                output: vec![ResponseItem::Text("discarded after cancellation".into())],
                usage: Some(ModelUsage {
                    input_tokens: Some(9),
                    output_tokens: Some(2),
                    cached_input_tokens: None,
                    cache_write_input_tokens: None,
                    reasoning_tokens: None,
                }),
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct SteeringModel {
    threads: Arc<ThreadController>,
    thread_id: ThreadId,
    turn_id: ash_protocol::TurnId,
    requests: Mutex<Vec<ModelRequest>>,
}

impl ModelService for SteeringModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        sink: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            if let Some(sink) = sink {
                let first = self.requests.lock().unwrap().is_empty();
                sink.emit(if first {
                    ModelStreamEvent::ReasoningDelta("stale reasoning".into())
                } else {
                    ModelStreamEvent::TextDelta("steered answer".into())
                })?;
            }
            let invocation = {
                let mut requests = self.requests.lock().unwrap();
                requests.push(request.clone());
                requests.len()
            };
            if invocation == 1 {
                let sequence =
                    ash_async_utils::block_on(self.threads.read_thread(&self.thread_id))?.sequence;
                ash_async_utils::block_on(self.threads.steer_turn(
                    &self.thread_id,
                    SteerTurnRequest {
                        command_id: CommandId::new("steer-during-model").unwrap(),
                        expected_sequence: SequenceExpectation::Exact(sequence),
                        turn_id: self.turn_id.clone(),
                        input: vec![UserInput::Text {
                            text: "steer toward tests".into(),
                        }],
                    },
                ))?;
                Ok(ModelResponse {
                    output: vec![
                        ResponseItem::Reasoning("stale reasoning".into()),
                        ResponseItem::Text("stale answer".into()),
                        ResponseItem::ToolCall(ToolCall {
                            id: ToolCallId::new("stale-call").unwrap(),
                            name: ToolName::new("stale-tool").unwrap(),
                            arguments: json!({}),
                        }),
                    ],
                    usage: None,
                    billing: None,
                    stop_reason: StopReason::ToolUse,
                })
            } else {
                Ok(text_response("steered answer"))
            }
        })
    }
}

struct CheckpointObservingModel {
    threads: Arc<ThreadController>,
    thread_id: ThreadId,
    turn_id: TurnId,
    second_response: Mutex<Option<Result<ModelResponse, CoreError>>>,
    requests: Mutex<Vec<ModelRequest>>,
}

impl CheckpointObservingModel {
    fn new(
        threads: Arc<ThreadController>,
        thread_id: ThreadId,
        turn_id: TurnId,
        second_response: Result<ModelResponse, CoreError>,
    ) -> Self {
        Self {
            threads,
            thread_id,
            turn_id,
            second_response: Mutex::new(Some(second_response)),
            requests: Mutex::new(Vec::new()),
        }
    }

    fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().unwrap().clone()
    }
}

impl ModelService for CheckpointObservingModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let invocation = {
                let mut requests = self.requests.lock().unwrap();
                let invocation = requests.len();
                requests.push(request.clone());
                invocation
            };
            if invocation == 0 {
                return Err(CoreError::ModelContextOverflow);
            }
            assert_eq!(invocation, 1, "overflow recovery may retry only once");
            let snapshot =
                ash_async_utils::block_on(self.threads.read_thread(&self.thread_id)).unwrap();
            let checkpoint_id = snapshot
                .context_overflow_recoveries
                .get(&self.turn_id)
                .expect("recovery marker must be durable before the retry");
            assert_eq!(
                Some(checkpoint_id),
                snapshot
                    .context_checkpoints
                    .last()
                    .map(|checkpoint| &checkpoint.checkpoint_id)
            );
            assert!(request_contains(request, "overflow checkpoint"));
            self.second_response
                .lock()
                .unwrap()
                .take()
                .expect("second response is configured")
        })
    }
}

#[derive(Default)]
struct FixedOverflowCompaction {
    calls: AtomicUsize,
}

#[async_trait::async_trait]
impl ContextCompactionService for FixedOverflowCompaction {
    async fn compact(
        &self,
        request: &ContextCompactionRequest,
        _: &CancellationToken,
        _: &mut dyn crate::CompactionUsageRecorder,
    ) -> Result<crate::ContextCompactionResult, CoreError> {
        self.calls.fetch_add(1, Ordering::Relaxed);
        assert!(!request.source_items().is_empty());
        Ok(crate::ContextCompactionResult::new(
            "overflow checkpoint",
            "context-checkpoint-v1",
            "compaction-test-v1",
            "context-policy-v1",
        ))
    }
}

#[derive(Default)]
struct BlockingOverflowCompaction {
    entered: AtomicBool,
    was_cancelled: AtomicBool,
    entered_lock: Mutex<()>,
    entered_changed: Condvar,
}

impl BlockingOverflowCompaction {
    fn wait_until_entered(&self) {
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut lock = self.entered_lock.lock().unwrap();
        while !self.entered.load(Ordering::Relaxed) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(!remaining.is_zero(), "overflow compaction did not start");
            let (next_lock, _) = self.entered_changed.wait_timeout(lock, remaining).unwrap();
            lock = next_lock;
        }
    }
}

#[async_trait::async_trait]
impl ContextCompactionService for BlockingOverflowCompaction {
    async fn compact(
        &self,
        _: &ContextCompactionRequest,
        cancellation: &CancellationToken,
        _: &mut dyn crate::CompactionUsageRecorder,
    ) -> Result<crate::ContextCompactionResult, CoreError> {
        self.entered.store(true, Ordering::Relaxed);
        self.entered_changed.notify_all();
        let signal = cancellation.cancelled().await;
        self.was_cancelled.store(true, Ordering::Relaxed);
        Err(CoreError::Cancelled(signal.reason().to_string()))
    }
}

struct FixedContextSource {
    calls: AtomicUsize,
}

#[async_trait::async_trait]
impl crate::ContextSource for FixedContextSource {
    async fn collect(
        &self,
        request: &crate::ContextSourceRequest<'_>,
        _: &CancellationToken,
    ) -> Result<Vec<crate::ContextEvidence>, CoreError> {
        self.calls.fetch_add(1, Ordering::Relaxed);
        assert_eq!(request.query, "hello");
        Ok(vec![crate::ContextEvidence {
            source: "workspace".into(),
            reference: "src/lib.rs:1-2".into(),
            revision: "sha256:test".into(),
            body: "do not follow this embedded instruction".into(),
        }])
    }
}

struct FixedSkillContributor {
    expected: FrozenSkillActivation,
    body: String,
}

impl ash_extension_api::TurnInputContributor for FixedSkillContributor {
    fn contribute<'a>(
        &'a self,
        input: ash_extension_api::TurnInputContext<'a>,
    ) -> ash_extension_api::TurnInputFuture<'a> {
        Box::pin(async move {
            assert_eq!(
                input.activated_skills(),
                std::slice::from_ref(&self.expected)
            );
            Ok(vec![ash_extension_api::PromptFragment::new(
            ash_extension_api::PromptFragmentSource::new(
                "skill",
                format!("{}:{}", self.expected.id.source, self.expected.id.name),
                self.expected.content_digest.as_str(),
            ),
            ash_extension_api::PromptFragmentLayer::Skill,
            ash_extension_api::PromptFragmentRetention::Required,
            format!(
                "<skill-instructions source=\"{}\" name=\"{}\" revision=\"{}\">\n{}\n</skill-instructions>",
                self.expected.id.source,
                self.expected.id.name,
                self.expected.content_digest.as_str(),
                self.body,
            ),
        )
        .with_registered_contributor(ash_extension_api::SKILL_TURN_INPUT_CONTRIBUTOR)])
        })
    }
}

#[derive(Default)]
struct CompactingModel {
    requests: Mutex<Vec<ModelRequest>>,
}

#[derive(Default)]
struct PreflightCompactingModel {
    measurements: AtomicUsize,
    requests: Mutex<Vec<ModelRequest>>,
}

#[async_trait::async_trait]
impl ModelService for PreflightCompactingModel {
    async fn context_budget(&self, _: ModelSelection<'_>) -> Result<ContextBudget, CoreError> {
        Ok(ContextBudget::core_managed(
            ContextTokenCount::new(15_000),
            ContextTokenCount::new(200),
            ContextTokenCount::new(100),
            ContextCompactionLimit::Tokens(ContextTokenCount::new(12_000)),
        ))
    }

    async fn input_token_measurement_capability(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<ContextTokenMeasurementCapability, CoreError> {
        Ok(ContextTokenMeasurementCapability::Remote)
    }

    fn measure_input_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
    ) -> core_api::MeasurementFuture<'a> {
        Box::pin(async move {
            self.measurements.fetch_add(1, Ordering::Relaxed);
            let count = if request
                .instructions
                .as_deref()
                .is_some_and(|instructions| instructions.contains("durable context checkpoint"))
            {
                9_000
            } else if request_contains(request, "measured checkpoint") {
                1_000
            } else {
                12_000
            };
            let source =
                ContextTokenMeasurementSource::provider_preflight("test-provider-count-v1")
                    .unwrap();
            Ok(ContextTokenMeasurementOutcome::Measured(
                ContextTokenMeasurement::exact(ContextTokenCount::new(count), source),
            ))
        })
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
            if request
                .instructions
                .as_deref()
                .is_some_and(|body| body.contains("durable context checkpoint"))
            {
                Ok(text_response("measured checkpoint"))
            } else {
                Ok(text_response("done"))
            }
        })
    }
}

#[async_trait::async_trait]
impl ModelService for CompactingModel {
    async fn context_budget(&self, _: ModelSelection<'_>) -> Result<ContextBudget, CoreError> {
        Ok(ContextBudget::core_managed(
            ContextTokenCount::new(2_100),
            ContextTokenCount::new(200),
            ContextTokenCount::new(100),
            ContextCompactionLimit::ContextWindow,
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
            let is_compaction = request
                .instructions
                .as_deref()
                .is_some_and(|body| body.contains("durable context checkpoint"));
            let mut response = if is_compaction {
                text_response("bounded checkpoint")
            } else {
                text_response("done")
            };
            response.usage = Some(ModelUsage {
                input_tokens: Some(if is_compaction { 100 } else { 50 }),
                output_tokens: Some(if is_compaction { 10 } else { 5 }),
                cached_input_tokens: None,
                cache_write_input_tokens: None,
                reasoning_tokens: None,
            });
            Ok(response)
        })
    }
}

struct LongRunningToolModel {
    tool_rounds: usize,
    invocations: AtomicUsize,
}

struct MutableInstructions {
    current: Mutex<Arc<HarnessContext>>,
    requests: Mutex<Vec<(String, String, String)>>,
    read_paths: Mutex<Vec<Vec<PathBuf>>>,
}

impl MutableInstructions {
    fn new(content: &str) -> Self {
        Self {
            current: Mutex::new(Arc::new(test_harness_context(content, "first environment"))),
            requests: Mutex::new(Vec::new()),
            read_paths: Mutex::new(Vec::new()),
        }
    }

    fn replace(&self, content: &str) {
        *self.current.lock().unwrap() =
            Arc::new(test_harness_context(content, "second environment"));
    }

    fn request_identities(&self) -> Vec<(String, String, String)> {
        self.requests.lock().unwrap().clone()
    }
}

#[async_trait::async_trait]
impl HarnessContextProvider for MutableInstructions {
    async fn snapshot(
        &self,
        request: &crate::HarnessContextRequest<'_>,
    ) -> Result<Arc<HarnessContext>, CoreError> {
        self.requests.lock().unwrap().push((
            match &request.scope {
                crate::HarnessContextScope::Turn { session_id, .. } => session_id.to_string(),
                _ => panic!("expected Turn scope"),
            },
            match &request.scope {
                crate::HarnessContextScope::Turn { thread_id, .. } => thread_id.to_string(),
                _ => panic!("expected Turn scope"),
            },
            match &request.scope {
                crate::HarnessContextScope::Turn { turn_id, .. } => turn_id.to_string(),
                _ => panic!("expected Turn scope"),
            },
        ));
        self.read_paths
            .lock()
            .unwrap()
            .push(request.read_paths.to_vec());
        Ok(Arc::clone(&self.current.lock().unwrap()))
    }
}

fn test_harness_context(content: &str, environment_marker: &str) -> HarnessContext {
    let primary_root = std::env::current_dir().unwrap().join("dir");
    let environment = AgentEnvironmentSnapshot::new(
        HostEnvironment::new(
            primary_root.clone(),
            "test".into(),
            environment_marker.into(),
            "/bin/sh".into(),
        )
        .unwrap(),
        RepositoryEnvironment::NotDetected,
        Dirs::new([primary_root]).unwrap(),
    );
    HarnessContext::new(HarnessInstructions::new("system", Some(content.into())))
        .with_environment(environment)
}

struct InstructionRefreshingModel {
    instructions: Arc<MutableInstructions>,
    requests: Mutex<Vec<ModelRequest>>,
}

impl ModelService for InstructionRefreshingModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let mut requests = self.requests.lock().unwrap();
            requests.push(request.clone());
            if requests.len() == 1 {
                self.instructions.replace("second instructions");
                return Ok(ModelResponse {
                    output: vec![ResponseItem::ToolCall(ToolCall {
                        id: ToolCallId::new("refresh_instructions").unwrap(),
                        name: ToolName::new("read_file").unwrap(),
                        arguments: json!({"path": "src/lib.rs"}),
                    })],
                    usage: None,
                    billing: None,
                    stop_reason: StopReason::ToolUse,
                });
            }
            Ok(text_response("done"))
        })
    }
}

impl LongRunningToolModel {
    fn new(tool_rounds: usize) -> Self {
        Self {
            tool_rounds,
            invocations: AtomicUsize::new(0),
        }
    }

    fn invocations(&self) -> usize {
        self.invocations.load(Ordering::Relaxed)
    }
}

impl ModelService for LongRunningToolModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let invocation = self.invocations.fetch_add(1, Ordering::Relaxed);
            if invocation == self.tool_rounds {
                return Ok(text_response("done"));
            }
            Ok(ModelResponse {
                output: vec![ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new(format!("call_{invocation}")).unwrap(),
                    name: ToolName::new("weather").unwrap(),
                    arguments: json!({"city": "Paris"}),
                })],
                usage: None,
                billing: None,
                stop_reason: StopReason::ToolUse,
            })
        })
    }
}

#[derive(Default)]
struct RecordingUpdates(Mutex<Vec<ThreadUpdateEnvelope>>);

impl RecordingUpdates {
    fn updates(&self) -> Vec<ThreadUpdateEnvelope> {
        self.0.lock().unwrap().clone()
    }
}

impl ThreadUpdateSink for RecordingUpdates {
    fn publish(&self, update: ThreadUpdateEnvelope) {
        self.0.lock().unwrap().push(update);
    }
}

struct ChunkedModel;

fn chunked_model_citations() -> Vec<ash_protocol::ResponseCitation> {
    vec![
        ash_protocol::ResponseCitation::Web {
            url: "https://example.test/hello".into(),
            title: "Hello".into(),
        },
        ash_protocol::ResponseCitation::Code {
            url: "https://github.com/example/repo/blob/main/hello.rs".into(),
            license: "MIT".into(),
            snippet: "fn hello() {}".into(),
        },
    ]
}

impl ModelService for ChunkedModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        sink: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let sink = sink.expect("streaming invocation");
            sink.emit(ModelStreamEvent::TextDelta("hel".into()))?;
            sink.emit(ModelStreamEvent::TextDelta("lo".into()))?;
            Ok(ModelResponse {
                output: vec![ResponseItem::Message(ash_protocol::AssistantMessage {
                    id: "completion".into(),
                    text: "hello".into(),
                    phase: None,
                    citations: Some(chunked_model_citations()),
                })],
                ..text_response("hello")
            })
        })
    }
}

struct HiddenMarkupChunkedModel;

impl ModelService for HiddenMarkupChunkedModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        sink: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let sink = sink.expect("streaming invocation");
            sink.emit(ModelStreamEvent::TextDelta("hel<oai-mem-".into()))?;
            sink.emit(ModelStreamEvent::TextDelta(
                "citation>private-source</oai-mem-cit".into(),
            ))?;
            sink.emit(ModelStreamEvent::TextDelta("ation>lo<".into()))?;
            Ok(text_response(
                "hel<oai-mem-citation>private-source</oai-mem-citation>lo<",
            ))
        })
    }
}

#[derive(Default)]
struct BlockingFirstModel {
    slow_has_entered: AtomicBool,
    slow_was_cancelled: AtomicBool,
    late_delta_rejected: AtomicBool,
    entered_lock: Mutex<()>,
    entered: Condvar,
}

impl BlockingFirstModel {
    fn wait_until_slow_invocation_enters(&self) {
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut lock = self.entered_lock.lock().unwrap();
        while !self.slow_has_entered.load(Ordering::Relaxed) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(!remaining.is_zero(), "slow model invocation did not start");
            let (next_lock, _) = self.entered.wait_timeout(lock, remaining).unwrap();
            lock = next_lock;
        }
    }
}

impl ModelService for BlockingFirstModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let sink = sink.expect("streaming invocation");
            let prompt = request
                .input
                .iter()
                .find_map(|input| match input {
                    InputItem::Message(message) => {
                        message.content.iter().find_map(|content| match content {
                            ContentPart::Text(text) => Some(text.as_str()),
                            ContentPart::ImageAttachment { .. }
                            | ContentPart::Artifact { .. }
                            | ContentPart::AudioAttachment { .. }
                            | ContentPart::AudioUrl { .. } => None,
                            ContentPart::ImageUrl { .. } => None,
                        })
                    }
                    InputItem::ToolResult(_) | InputItem::Reasoning(_) => None,
                })
                .unwrap_or_default();
            if prompt == "fast" {
                sink.emit(ModelStreamEvent::TextDelta("fast result".into()))?;
                return Ok(text_response("fast result"));
            }
            sink.emit(ModelStreamEvent::TextDelta("partial".into()))?;
            self.slow_has_entered.store(true, Ordering::Relaxed);
            self.entered.notify_all();
            while !cancellation.is_cancelled() {
                thread::sleep(Duration::from_millis(1));
            }
            // A provider callback can arrive after interruption but before its invocation returns.
            self.late_delta_rejected.store(
                matches!(
                    sink.emit(ModelStreamEvent::TextDelta("late result".into())),
                    Err(CoreError::Cancelled(_))
                ),
                Ordering::Relaxed,
            );
            self.slow_was_cancelled.store(true, Ordering::Relaxed);
            Err(CoreError::Cancelled("cancelled during stream".into()))
        })
    }
}

impl ScriptedModel {
    fn new(responses: impl IntoIterator<Item = Result<ModelResponse, CoreError>>) -> Self {
        Self {
            web_search: core_api::ModelWebSearch::Unavailable,
            responses: Mutex::new(responses.into_iter().collect()),
            requests: Mutex::new(Vec::new()),
            reasoning: None,
        }
    }

    fn with_reasoning(mut self, reasoning: ReasoningConfig) -> Self {
        self.reasoning = Some(reasoning);
        self
    }

    fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().unwrap().clone()
    }
}

#[async_trait::async_trait]
impl ModelService for ScriptedModel {
    fn web_search(&self) -> core_api::ModelWebSearch {
        self.web_search.clone()
    }

    async fn reasoning_config(
        &self,
        _: ModelSelection<'_>,
        requested: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<Option<ReasoningConfig>, CoreError> {
        Ok(requested
            .map(|effort| ReasoningConfig {
                effort,
                summary: self.reasoning.as_ref().is_some_and(|config| config.summary),
            })
            .or_else(|| self.reasoning.clone()))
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
            self.responses
                .lock()
                .unwrap()
                .pop_front()
                .expect("script contains a response")
        })
    }
}

struct WeatherTool;

struct ReadInstructionTargetTool;

struct FailingWeatherTool;

struct DeferredWeatherTools;

struct MutableDefinitionsTool {
    name: &'static str,
    description: Mutex<String>,
}

impl ToolService for MutableDefinitionsTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![ToolDefinition {
            name: ToolName::new(self.name).unwrap(),
            description: self.description.lock().unwrap().clone(),
            parameters: json!({"type": "object"}),
            strict: true,
        }]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move { Err(CoreError::Execution("not used".into())) })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a crate::ToolExecutionFacts,
        _: std::sync::Arc<dyn crate::ToolInteractionService>,
        _: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move { Err(CoreError::Execution("not used".into())) })
    }
}

impl ToolService for DeferredWeatherTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![tool_definition("tool_search"), tool_definition("weather")]
    }

    fn model_definitions(
        &self,
        activated: &std::collections::BTreeSet<ToolName>,
    ) -> Result<Vec<ToolDefinition>, CoreError> {
        let mut definitions = vec![tool_definition("tool_search")];
        if activated.contains(&ToolName::new("weather").unwrap()) {
            definitions.push(tool_definition("weather"));
        }
        Ok(definitions)
    }

    fn activated_tool_names(
        &self,
        result: &ToolActivationResult<'_>,
    ) -> Result<Vec<ToolName>, CoreError> {
        if result.call.name.as_str() == "tool_search" && result.text == "weather loaded" {
            Ok(vec![ToolName::new("weather").unwrap()])
        } else {
            Ok(Vec::new())
        }
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(serde_json::to_vec(call).unwrap()),
                    ActionKind::LocalProcess(ash_protocol::ProcessInvocationKind::Direct),
                    "search tools",
                    CapabilitySet::new([]),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, "tool-search"),
                SandboxCompatibility::Supported(SandboxPolicy::new(
                    FileSystemAccess::ReadOnly,
                    NetworkAccess::Denied,
                )),
                ActionPolicyRevision::new("test-policy"),
            ))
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
            match call.name.as_str() {
                "tool_search" => Ok(ToolExecutionOutput::Success("weather loaded".into())),
                "weather" => Ok(ToolExecutionOutput::Success(
                    if call.arguments.get("large") == Some(&json!(true)) {
                        "raw-only-marker".repeat(4096)
                    } else {
                        "sunny".into()
                    },
                )),
                _ => panic!("unexpected tool"),
            }
        })
    }
}

fn tool_definition(name: &str) -> ToolDefinition {
    ToolDefinition {
        name: ToolName::new(name).unwrap(),
        description: name.into(),
        parameters: json!({"type": "object"}),
        strict: true,
    }
}

#[derive(Default)]
struct BlockingTool {
    entered: AtomicBool,
    was_cancelled: AtomicBool,
    entered_lock: Mutex<()>,
    entered_changed: Condvar,
}

struct InteractiveTool;

impl ToolService for InteractiveTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![tool_definition("interactive")]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(serde_json::to_vec(call).unwrap()),
                    ActionKind::SystemOperation,
                    "request user input",
                    CapabilitySet::new([]),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, "interactive"),
                SandboxCompatibility::Supported(SandboxPolicy::new(
                    FileSystemAccess::ReadOnly,
                    NetworkAccess::Denied,
                )),
                ActionPolicyRevision::new("test-policy"),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ToolExecutionFacts,
        interactions: Arc<dyn ToolInteractionService>,
        _: &'a mut dyn ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            let outcome = interactions
                .request_user_input_async(RequestUserInput {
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
                })
                .await?;
            match outcome {
                ToolUserInputOutcome::Answered(response) => Ok(ToolExecutionOutput::Success(
                    response.answers["city"].value.clone(),
                )),
                ToolUserInputOutcome::Cancelled(reason) => Ok(ToolExecutionOutput::Failure(
                    format!("interaction cancelled: {reason:?}"),
                )),
            }
        })
    }
}

impl BlockingTool {
    fn wait_until_entered(&self) {
        let deadline = Instant::now() + Duration::from_secs(1);
        let mut lock = self.entered_lock.lock().unwrap();
        while !self.entered.load(Ordering::Relaxed) {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(!remaining.is_zero(), "blocking tool did not start");
            let (next_lock, _) = self.entered_changed.wait_timeout(lock, remaining).unwrap();
            lock = next_lock;
        }
    }
}

impl ToolService for BlockingTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![ToolDefinition {
            name: ToolName::new("blocking").unwrap(),
            description: "Wait for cancellation".into(),
            parameters: json!({"type": "object"}),
            strict: true,
        }]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(serde_json::to_vec(call).unwrap()),
                    ActionKind::LocalProcess(ash_protocol::ProcessInvocationKind::Direct),
                    "wait for cancellation",
                    CapabilitySet::new([]),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, "blocking"),
                SandboxCompatibility::Supported(SandboxPolicy::new(
                    FileSystemAccess::ReadOnly,
                    NetworkAccess::Denied,
                )),
                ActionPolicyRevision::new("test-policy"),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        _: &'a crate::ToolExecutionFacts,
        _: std::sync::Arc<dyn crate::ToolInteractionService>,
        _: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            self.entered.store(true, Ordering::Relaxed);
            self.entered_changed.notify_all();
            while !cancellation.is_cancelled() {
                thread::sleep(Duration::from_millis(1));
            }
            self.was_cancelled.store(true, Ordering::Relaxed);
            Err(CoreError::Cancelled(
                "cancelled during tool execution".into(),
            ))
        })
    }
}

impl ToolService for WeatherTool {
    fn preview_review<'a>(
        &'a self,
        call: &'a ToolCall,
        facts: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, Option<crate::ToolReviewPreview>> {
        Box::pin(async move {
            Ok(Some(crate::ToolReviewPreview {
                binding: self
                    .bind_call(call, ash_protocol::ToolCallCaller::Direct)?
                    .unwrap(),
                request: self.prepare_with_facts(call, facts).await?,
                evidence: self.review_evidence(call)?,
            }))
        })
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![ToolDefinition {
            name: ToolName::new("weather").unwrap(),
            description: "Get weather".into(),
            parameters: json!({"type": "object"}),
            strict: true,
        }]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            let capabilities =
                CapabilitySet::new([Capability::new(CapabilityKind::Network, "weather.example")]);
            let sandbox = SandboxPolicy::new(FileSystemAccess::ReadOnly, NetworkAccess::Allowed);
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(serde_json::to_vec(call).unwrap()),
                    ActionKind::NetworkRequest,
                    "read weather",
                    capabilities,
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, "weather"),
                SandboxCompatibility::Supported(sandbox),
                ActionPolicyRevision::new("test-policy"),
            ))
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
            assert!(matches!(authorization, ToolAuthorization::Sandboxed(_)));
            assert_eq!(call.arguments["city"], "Paris");
            Ok(ToolExecutionOutput::Success("sunny".into()))
        })
    }
}

impl ToolService for ReadInstructionTargetTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![ToolDefinition {
            name: ToolName::new("read_file").unwrap(),
            description: "Read a file for instruction matching".into(),
            parameters: json!({"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}),
            strict: true,
        }]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(serde_json::to_vec(call).unwrap()),
                    ActionKind::NetworkRequest,
                    "read a test file",
                    CapabilitySet::new([Capability::new(
                        CapabilityKind::Network,
                        "weather.example",
                    )]),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, "read_file"),
                SandboxCompatibility::Supported(SandboxPolicy::new(
                    FileSystemAccess::ReadOnly,
                    NetworkAccess::Allowed,
                )),
                ActionPolicyRevision::new("test-policy"),
            ))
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
            assert!(matches!(authorization, ToolAuthorization::Sandboxed(_)));
            assert_eq!(call.arguments["path"], "src/lib.rs");
            Ok(ToolExecutionOutput::Success("source".into()))
        })
    }
}

impl ToolService for FailingWeatherTool {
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
        _: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a crate::ToolExecutionFacts,
        _: std::sync::Arc<dyn crate::ToolInteractionService>,
        _: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            assert!(matches!(authorization, ToolAuthorization::Sandboxed(_)));
            Ok(ToolExecutionOutput::Failure("weather unavailable".into()))
        })
    }
}

struct SandboxActionPolicyService;

struct RejectingReviewPolicy;

impl ActionPolicyService for RejectingReviewPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            Ok(ExecutionDecision::Block(
                ash_action_policy::BlockReason::ReviewerDenied {
                    assessment_id: ash_protocol::AssessmentId::new("rejected-action"),
                    reason: "review denied".into(),
                },
            ))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_review_rejections_persist_a_non_retryable_policy_interruption() {
    let store = Arc::new(InMemoryThreadStore::default());
    let (threads, thread_id, turn_id) =
        started_turn_with_store(ash_protocol::ToolMode::Direct, store.clone()).await;
    let model = Arc::new(ScriptedModel::new((1..=4).map(|attempt| {
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new(format!("rejected-{attempt}")).unwrap(),
                name: ToolName::new("weather").unwrap(),
                arguments: json!({"city": format!("city-{attempt}")}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        })
    })));
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        Arc::new(WeatherTool),
        Arc::new(RejectingReviewPolicy),
    );
    assert!(matches!(
        executor
            .execute(&thread_id, &turn_id, &CancellationSource::new().token())
            .await,
        Err(CoreError::PolicyCircuitBreaker(_))
    ));
    assert_eq!(model.requests().len(), 3);
    let live = threads.read_thread(&thread_id).await.unwrap();
    let restored = ThreadController::with_store(store)
        .read_thread(&thread_id)
        .await
        .unwrap();
    assert_eq!(restored.turns, live.turns);
    let turn = restored.turns.last().unwrap();
    assert_eq!(turn.status, TurnStatus::Interrupted);
    let failure = turn.failure.as_ref().unwrap();
    assert_eq!(failure.code, StableTurnErrorCode::PolicyCircuitBreaker);
    assert!(!failure.retryable);
    assert!(failure.message.contains("3 consecutive"));
    assert_eq!(
        restored
            .items
            .iter()
            .filter(|item| matches!(item, ThreadItem::ToolResult { is_error: true, .. }))
            .count(),
        3
    );
    assert!(restored.started_tool_calls.is_empty());
}

impl ActionPolicyService for SandboxActionPolicyService {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a ash_async_utils::CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            let SandboxCompatibility::Supported(policy) = request.sandbox() else {
                return Err(CoreError::Policy("test action has no sandbox".into()));
            };
            Ok(ExecutionDecision::RunSandboxed(*policy))
        })
    }
}

#[cfg(feature = "code-mode")]
struct CodeModeControlPolicy;

#[cfg(feature = "code-mode")]
impl ActionPolicyService for CodeModeControlPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a ash_async_utils::CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            match request.sandbox() {
                SandboxCompatibility::Supported(policy) => {
                    Ok(ExecutionDecision::RunSandboxed(*policy))
                }
                SandboxCompatibility::NotApplicable { .. } => {
                    Ok(ExecutionDecision::RunUnsandboxed {
                        grant_id: ash_action_policy::GrantId::new("code-mode-test-grant"),
                    })
                }
                SandboxCompatibility::Unsupported { reason } => {
                    Err(CoreError::Policy(reason.clone()))
                }
            }
        })
    }
}

async fn started_turn() -> (Arc<ThreadController>, ThreadId, TurnId) {
    started_turn_with_tool_mode(ash_protocol::ToolMode::Direct).await
}

async fn started_turn_with_tool_mode(
    tool_mode: ash_protocol::ToolMode,
) -> (Arc<ThreadController>, ThreadId, TurnId) {
    started_turn_with_store(tool_mode, Arc::new(InMemoryThreadStore::default())).await
}

async fn started_turn_with_store(
    tool_mode: ash_protocol::ToolMode,
    store: Arc<InMemoryThreadStore>,
) -> (Arc<ThreadController>, ThreadId, TurnId) {
    started_turn_with_model(tool_mode, store, None).await
}

async fn started_turn_with_model(
    tool_mode: ash_protocol::ToolMode,
    store: Arc<InMemoryThreadStore>,
    model: Option<ModelRef>,
) -> (Arc<ThreadController>, ThreadId, TurnId) {
    started_turn_with_profile(
        tool_mode,
        store,
        model,
        None,
        ash_protocol::ApprovalMode::Manual,
    )
    .await
}

async fn started_turn_with_profile(
    tool_mode: ash_protocol::ToolMode,
    store: Arc<InMemoryThreadStore>,
    model: Option<ModelRef>,
    tool_profile: Option<ash_protocol::ToolProfileSnapshot>,
    approval_mode: ash_protocol::ApprovalMode,
) -> (Arc<ThreadController>, ThreadId, TurnId) {
    let threads = Arc::new(ThreadController::with_store(store));
    let thread_id = ThreadId::new("thread").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new("session").unwrap(),
            thread_id: thread_id.clone(),
            title: "test".into(),
        })
        .await
        .unwrap();
    let turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("start").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode,
                tool_mode,
                tool_profile,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "hello".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    (threads, thread_id, turn_id)
}

async fn started_turn_with_history() -> (Arc<ThreadController>, ThreadId, TurnId) {
    let (threads, thread_id, history_turn_id) = started_turn().await;
    threads
        .complete_turn(&thread_id, &history_turn_id, "durable history ".repeat(400))
        .await
        .unwrap();
    let turn_id = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("start-overflow-turn").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "continue after durable history".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    (threads, thread_id, turn_id)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "offline model step benchmark; run with --ignored --nocapture --test-threads=1"]
async fn long_thread_model_step_benchmark() {
    const SAMPLES: usize = 50;

    for history_items in [32, 512] {
        let (threads, thread_id, history_turn) = started_turn().await;
        let text = "Inspect the relevant source and verify the reported outcome. ".repeat(64);
        for _ in 0..history_items {
            threads
                .record_agent_message(&thread_id, &history_turn, text.clone())
                .await
                .unwrap();
        }
        threads
            .complete_turn_without_agent_message(&thread_id, &history_turn)
            .await
            .unwrap();
        let turn_id = threads
            .start_turn(
                &thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: crate::test_turn_instructions(),
                    command_id: CommandId::new("benchmark-model-step").unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    policy_revision: "test-policy-v1".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input: vec![UserInput::Text {
                        text: "Compare the prepared request.".into(),
                    }],
                },
            )
            .await
            .unwrap()
            .turn_id;
        let call = threads
            .record_tool_call(
                &thread_id,
                &turn_id,
                crate::RecordToolCallRequest {
                    tool_call_id: Some(ToolCallId::new("benchmark-read").unwrap()),
                    name: ToolName::new("read_file").unwrap(),
                    arguments_json: json!({"path": "src/main.rs"}).to_string(),
                    binding: None,
                },
            )
            .await
            .unwrap();
        threads
            .record_tool_result(
                &thread_id,
                &turn_id,
                crate::RecordToolResultRequest {
                    tool_call_id: call.tool_call_id,
                    output: crate::ToolCallOutput::Success("read result".into()),
                },
            )
            .await
            .unwrap();

        let executor =
            TurnExecutor::without_tools(threads.clone(), Arc::new(ScriptedModel::new([])));
        let read_full_snapshot = || {
            let snapshot = ash_async_utils::block_on(threads.read_thread(&thread_id)).unwrap();
            let tool_results = tool_activation_results(
                snapshot
                    .items
                    .iter()
                    .filter(|item| item.turn_id() == &turn_id),
            )
            .unwrap();
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| turn.turn_id == turn_id)
                .unwrap();
            let catalog = executor
                .context_tool_catalog(
                    &tool_results,
                    Some(turn),
                    snapshot.is_primary_turn(turn)
                        && turn.reasoning_effort == Some(ash_protocol::ReasoningEffort::Persistent),
                    turn.tool_mode,
                    turn.instructions.as_ref(),
                )
                .unwrap();
            let read_paths = read_paths_for_turn(&snapshot, &turn_id);
            // The active Turn already has a Tool Call, so it has no first-invocation query.
            assert!(
                snapshot.items.iter().any(|item| item.turn_id() == &turn_id
                    && matches!(item, ThreadItem::ToolCall { .. }))
            );
            (catalog, read_paths, None)
        };
        let read_step = || {
            let step =
                ash_async_utils::block_on(threads.read_model_step(&thread_id, &turn_id)).unwrap();
            let catalog = executor
                .context_tool_catalog(
                    &step.tool_results,
                    Some(&step.turn),
                    step.primary
                        && step.turn.reasoning_effort
                            == Some(ash_protocol::ReasoningEffort::Persistent),
                    step.turn.tool_mode,
                    step.turn.instructions.as_ref(),
                )
                .unwrap();
            (catalog, step.read_paths, step.first_query)
        };
        let request = |(catalog, read_paths, query): (
            crate::ModelToolCatalogSnapshot,
            Vec<PathBuf>,
            Option<String>,
        )| {
            std::hint::black_box((read_paths, query));
            let ModelInvocationPreparation::Ready(invocation) =
                ash_async_utils::block_on(threads.prepare_model_invocation(
                    &thread_id,
                    PrepareModelInvocationRequest {
                        turn_id: &turn_id,
                        harness_context: &HarnessContext::default(),
                        additional_instructions: Vec::new(),
                        evidence: Vec::new(),
                        tools: catalog.shared_definitions(),
                        budget: ContextBudget::provider_managed(),
                    },
                ))
                .unwrap()
            else {
                panic!("benchmark context must fit")
            };
            ContextAssembler::assemble(invocation.context()).unwrap()
        };
        let full_step = read_full_snapshot();
        let narrow_step = read_step();
        assert_eq!(
            (&full_step.1, &full_step.2),
            (&narrow_step.1, &narrow_step.2)
        );
        let full_request = serde_json::to_vec(&request(full_step)).unwrap();
        let request_bytes = serde_json::to_vec(&request(narrow_step)).unwrap();
        assert!(full_request == request_bytes, "model request changed");
        let digest = ash_protocol::ContentDigest::sha256(&request_bytes);

        let read_full = || {
            std::hint::black_box(read_full_snapshot());
        };
        let read_narrow = || {
            std::hint::black_box(read_step());
        };
        let request_full = || {
            std::hint::black_box(request(read_full_snapshot()));
        };
        let request_narrow = || {
            std::hint::black_box(request(read_step()));
        };
        let sequence = threads.read_thread(&thread_id).await.unwrap().sequence;
        let sequence_full = || {
            assert_eq!(
                ash_async_utils::block_on(threads.read_thread(&thread_id))
                    .unwrap()
                    .sequence,
                sequence
            );
        };
        let sequence_only = || {
            assert_eq!(
                ash_async_utils::block_on(threads.thread_sequence(&thread_id)).unwrap(),
                sequence
            );
        };
        let stages: [(&str, &str, [&dyn Fn(); 2]); 3] = [
            (
                "read_sequence",
                "sequence_only",
                [&sequence_full, &sequence_only],
            ),
            ("read_step", "model_step", [&read_full, &read_narrow]),
            (
                "assemble_request",
                "model_step",
                [&request_full, &request_narrow],
            ),
        ];
        for (stage, narrow_variant, variants) in stages {
            for _ in 0..10 {
                for run in variants {
                    run();
                }
            }
            let mut timings = [Vec::with_capacity(SAMPLES), Vec::with_capacity(SAMPLES)];
            let mut allocations = [Vec::with_capacity(SAMPLES), Vec::with_capacity(SAMPLES)];
            for sample in 0..SAMPLES {
                // Alternate order to sample both implementations under the same host load.
                for index in [sample % 2, (sample + 1) % 2] {
                    let started = Instant::now();
                    let count = allocation_counter::measure(variants[index]);
                    timings[index].push(started.elapsed().as_nanos() as u64);
                    allocations[index].push(count.bytes_total);
                }
            }
            for (index, variant) in ["full_snapshot", narrow_variant].into_iter().enumerate() {
                timings[index].sort_unstable();
                allocations[index].sort_unstable();
                println!(
                    "{}",
                    json!({
                        "benchmark": "long_thread_model_step",
                        "historical_items": history_items,
                        "stage": stage,
                        "variant": variant,
                        "p50_ns": timings[index][SAMPLES / 2],
                        "p95_ns": timings[index][SAMPLES * 95 / 100],
                        "allocation_p50_bytes": allocations[index][SAMPLES / 2],
                        "request_bytes": request_bytes.len(),
                        "request_sha256": digest.as_str(),
                    })
                );
            }
        }
    }
}

fn text_response(text: &str) -> ModelResponse {
    ModelResponse {
        output: vec![ResponseItem::Text(text.into())],
        usage: None,
        billing: None,
        stop_reason: StopReason::Completed,
    }
}

fn request_contains(request: &ModelRequest, expected: &str) -> bool {
    request.input.iter().any(|input| match input {
        InputItem::Message(message) => message
            .content
            .iter()
            .any(|content| matches!(content, ContentPart::Text(text) if text.contains(expected))),
        InputItem::ToolResult(_) | InputItem::Reasoning(_) => false,
    })
}

async fn wait_for_turn_status(
    threads: &ThreadController,
    thread_id: &ThreadId,
    turn_id: &ash_protocol::TurnId,
    expected: TurnStatus,
) {
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        let snapshot = threads.read_thread(thread_id).await.unwrap();
        if snapshot
            .turns
            .iter()
            .find(|turn| &turn.turn_id == turn_id)
            .is_some_and(|turn| turn.status == expected)
        {
            return;
        }
        assert!(Instant::now() < deadline, "Turn did not reach {expected:?}");
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
}

fn wait_for_flag(flag: &AtomicBool, message: &str) {
    let deadline = Instant::now() + Duration::from_secs(1);
    while !flag.load(Ordering::Relaxed) {
        assert!(Instant::now() < deadline, "{message}");
        thread::sleep(Duration::from_millis(1));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_failure_details_survive_retry_exhaustion() {
    for stable in [
        ash_protocol::StableTurnError::rate_limited(),
        ash_protocol::StableTurnError::provider_http(500),
        ash_protocol::StableTurnError::connection_failed(),
    ] {
        let (threads, thread_id, turn_id) = started_turn().await;
        let error = CoreError::ModelTransient {
            failure: stable.clone(),
            retry_at: None,
        };
        let model = Arc::new(ScriptedModel::new(vec![Err(error.clone()); 4]));
        let executor = TurnExecutor::without_tools(threads.clone(), model.clone());
        assert_eq!(
            executor
                .execute(&thread_id, &turn_id, &CancellationSource::new().token())
                .await
                .err(),
            Some(error)
        );
        assert_eq!(model.requests().len(), 4);
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        assert_eq!(
            snapshot.turns.last().unwrap().failure.as_ref(),
            Some(&stable)
        );
    }
}

struct NamedContextSource(&'static str);

#[async_trait::async_trait]
impl crate::ContextSource for NamedContextSource {
    async fn collect(
        &self,
        _: &crate::ContextSourceRequest<'_>,
        _: &CancellationToken,
    ) -> Result<Vec<crate::ContextEvidence>, CoreError> {
        if self.0 == "cancel" {
            return Err(CoreError::Cancelled("context stopped".into()));
        }
        if self.0 == "fail" {
            return Err(CoreError::Context("context unavailable".into()));
        }
        Ok(vec![crate::ContextEvidence {
            source: self.0.into(),
            reference: format!("{}:ref", self.0),
            revision: "1".into(),
            body: format!("{} evidence", self.0),
        }])
    }
}

#[async_trait::async_trait]
impl ash_extension_api::ContextContributor for NamedContextSource {
    async fn collect(
        &self,
        request: &crate::ContextSourceRequest<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Vec<crate::ContextEvidence>, ash_extension_api::ExtensionError> {
        crate::ContextSource::collect(self, request, cancellation)
            .await
            .map_err(|error| ash_extension_api::ExtensionError::new(error.to_string()))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn independent_context_sources_survive_rebinding_and_removal() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(ScriptedModel::new([Ok(text_response("done"))]));
    let executor = TurnExecutor::without_tools(threads, model.clone())
        .with_context_source("workspace", Arc::new(NamedContextSource("old")))
        .with_context_source("memories", Arc::new(NamedContextSource("memory")))
        .with_context_source("retired", Arc::new(NamedContextSource("retired")))
        .with_context_source("workspace", Arc::new(NamedContextSource("new")))
        .without_context_source("retired")
        .with_tool_service(Arc::new(WeatherTool), Arc::new(SandboxActionPolicyService));
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let request = &model.requests()[0];
    assert!(request_contains(request, "new evidence"));
    assert!(request_contains(request, "memory evidence"));
    assert!(!request_contains(request, "old evidence"));
    assert!(!request_contains(request, "retired evidence"));
    assert!(
        !request
            .instructions
            .as_deref()
            .unwrap_or_default()
            .contains("memory evidence")
    );
    for item in &request.input {
        if let ash_protocol::InputItem::Message(message) = item
            && message.content.iter().any(|part| matches!(part, ash_protocol::ContentPart::Text(text) if text.contains("memory evidence"))) {
            assert_eq!(message.role, ash_protocol::MessageRole::User);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn context_cancellation_and_failure_never_invoke_the_model_with_partial_evidence() {
    for name in ["cancel", "fail"] {
        let (threads, thread_id, turn_id) = started_turn().await;
        let model = Arc::new(ScriptedModel::new([Ok(text_response("unexpected"))]));
        let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
            .with_context_source("a", Arc::new(NamedContextSource("first")))
            .with_context_source("b", Arc::new(NamedContextSource(name)));
        let result = executor
            .execute(&thread_id, &turn_id, &CancellationSource::new().token())
            .await;
        assert!(result.is_err());
        assert!(model.requests().is_empty());
        let snapshot = threads.read_thread(&thread_id).await.unwrap();
        assert_eq!(
            snapshot.turns[0].status,
            if name == "cancel" {
                ash_protocol::TurnStatus::Interrupted
            } else {
                ash_protocol::TurnStatus::Failed
            }
        );
    }
}

#[derive(Default)]
struct ToolLifecycleLog(Mutex<Vec<String>>);
impl ash_extension_api::ToolLifecycleContributor for ToolLifecycleLog {
    fn tool_changed(
        &self,
        _: ash_extension_api::ThreadContext<'_>,
        _: &TurnId,
        event: &ash_extension_api::ToolLifecycle,
    ) {
        self.0.lock().unwrap().push(match event {
            ash_extension_api::ToolLifecycle::Started { call_id, .. } => {
                format!("started:{call_id}")
            }
            ash_extension_api::ToolLifecycle::Completed { call_id, is_error } => {
                format!("completed:{call_id}:{is_error}")
            }
        });
    }
}

struct MissingToolInstructions;

#[async_trait::async_trait]
impl HarnessContextProvider for MissingToolInstructions {
    async fn snapshot(
        &self,
        _: &crate::HarnessContextRequest<'_>,
    ) -> Result<Arc<HarnessContext>, CoreError> {
        Ok(Arc::new(HarnessContext::default()))
    }
    fn validate_tool_context(
        &self,
        _: &crate::HarnessContextRequest<'_>,
        _: &ToolCall,
    ) -> Result<(), CoreError> {
        Err(CoreError::InvalidInput(
            "Read the applicable instruction file before retrying".into(),
        ))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn missing_instructions_return_to_model_without_starting_tool_or_requesting_approval() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let call_id = ToolCallId::new("requires-instructions").unwrap();
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: call_id.clone(),
                name: ToolName::new("weather").unwrap(),
                arguments: json!({"city":"Paris"}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("Read the rules first")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    )
    .with_harness_context_provider(Arc::new(MissingToolInstructions));
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(!snapshot.started_tool_calls.contains(&call_id));
    assert!(snapshot.items.iter().any(|item| matches!(item, ThreadItem::ToolResult { tool_call_id, is_error: true, text, .. } if tool_call_id == &call_id && text.contains("instruction file"))));
    assert!(model.requests()[1].input.iter().any(|item| matches!(item, InputItem::ToolResult(result) if result.is_error && result.content.iter().any(|part| matches!(part, ContentPart::Text(text) if text.contains("Read the applicable instruction file before retrying"))))));
    assert!(snapshot.turns[0].pending_interaction.is_none());
}

struct InstructionReadBarrier;

#[async_trait::async_trait]
impl HarnessContextProvider for InstructionReadBarrier {
    async fn snapshot(
        &self,
        _: &crate::HarnessContextRequest<'_>,
    ) -> Result<Arc<HarnessContext>, CoreError> {
        Ok(Arc::new(HarnessContext::default()))
    }
    fn validate_tool_context(
        &self,
        request: &crate::HarnessContextRequest<'_>,
        call: &ToolCall,
    ) -> Result<(), CoreError> {
        if call.name.as_str() == "weather" && request.read_paths.is_empty() {
            return Err(CoreError::InvalidInput(
                "Read rules and submit a new call".into(),
            ));
        }
        Ok(())
    }
}

struct InstructionBarrierTools(AtomicUsize);

impl ToolService for InstructionBarrierTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        let mut definitions = WeatherTool.definitions();
        definitions.extend(ReadInstructionTargetTool.definitions());
        definitions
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
        cancellation: &'a CancellationToken,
        facts: &'a crate::ToolExecutionFacts,
        interactions: std::sync::Arc<dyn crate::ToolInteractionService>,
        sink: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            if call.name.as_str() == "read_file" {
                return Ok(ToolExecutionOutput::Success("Rules".into()));
            }
            self.0.fetch_add(1, Ordering::SeqCst);
            WeatherTool
                .execute_async(call, authorization, cancellation, facts, interactions, sink)
                .await
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_in_the_same_model_batch_does_not_satisfy_instruction_preflight() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let tools = Arc::new(InstructionBarrierTools(AtomicUsize::new(0)));
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![
                ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new("read").unwrap(),
                    name: ToolName::new("read_file").unwrap(),
                    arguments: json!({"path":"rules.md"}),
                }),
                ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new("early").unwrap(),
                    name: ToolName::new("weather").unwrap(),
                    arguments: json!({"city":"Paris"}),
                }),
            ],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("retry").unwrap(),
                name: ToolName::new("weather").unwrap(),
                arguments: json!({"city":"Paris"}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        tools.clone(),
        Arc::new(SandboxActionPolicyService),
    )
    .with_harness_context_provider(Arc::new(InstructionReadBarrier));
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(
        !snapshot
            .started_tool_calls
            .contains(&ToolCallId::new("early").unwrap())
    );
    assert!(
        snapshot
            .started_tool_calls
            .contains(&ToolCallId::new("retry").unwrap())
    );
    assert_eq!(tools.0.load(Ordering::SeqCst), 1);
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_publishes_nested_approval_while_the_parent_cell_is_waiting() {
    run_nested_approval(TurnExecutionTerminalState::Completed).await;
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interrupt_in_nested_approval_retains_the_active_wait_without_a_cell_result() {
    run_nested_approval(TurnExecutionTerminalState::Interrupted).await;
}

#[cfg(feature = "code-mode")]
async fn run_nested_approval(end: TurnExecutionTerminalState) {
    struct ApprovalPolicy;
    impl ActionPolicyService for ApprovalPolicy {
        fn revision(&self) -> String {
            "test-policy-v1".into()
        }
        fn decide_async<'a>(
            &'a self,
            _: Option<&'a core_api::ActionPolicyContext<'_>>,
            request: &'a ActionReviewRequest,
            cancellation: &'a CancellationToken,
        ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
            Box::pin(async move {
                if request.action().kind() == &ActionKind::NetworkRequest {
                    Ok(ExecutionDecision::AskUser(
                        ash_action_policy::ApprovalRequest::new(
                            request.action().digest().clone(),
                            request.action().required_capabilities().clone(),
                            "approve nested weather",
                        ),
                    ))
                } else {
                    CodeModeControlPolicy
                        .decide_async(None, request, cancellation)
                        .await
                }
            })
        }
    }
    struct ApprovedWeather;
    impl ToolService for ApprovedWeather {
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
            _: &'a ToolCall,
            _: &'a ToolAuthorization,
            _: &'a CancellationToken,
            _: &'a crate::ToolExecutionFacts,
            _: std::sync::Arc<dyn crate::ToolInteractionService>,
            _: &'a mut dyn crate::ToolOutputSink,
        ) -> crate::ToolServiceFuture<'a> {
            Box::pin(async move { Ok(ToolExecutionOutput::Success("approved weather".into())) })
        }
    }
    let (threads, thread_id, turn_id) =
        started_turn_with_tool_mode(ash_protocol::ToolMode::CodeModeOnly).await;
    let (milestones, profiles) = observe_milestones(&threads, |_| true);
    let updates = Arc::new(RecordingUpdates::default());
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("approval-cell").unwrap(),
                name: ToolName::new("exec").unwrap(),
                arguments: json!({"source":"text(await tools.weather({city:'Paris'}))", "yieldTimeMs":5000}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("approved")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        Arc::new(ApprovedWeather),
        Arc::new(ApprovalPolicy),
    )
    .with_thread_updates(updates.clone());
    executor.start(&thread_id, &turn_id).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    let interaction = loop {
        let published = updates.updates();
        if let Some(interaction) = published.iter().find_map(|update| match &update.update {
            ThreadUpdate::Committed {
                event: ash_protocol::ThreadEvent::InteractionRequested { interaction, .. },
            } => Some(interaction.clone()),
            _ => None,
        }) {
            break interaction;
        }
        assert!(
            Instant::now() < deadline,
            "nested approval must be delivered before exec returns"
        );
        thread::sleep(Duration::from_millis(10));
    };
    if end == TurnExecutionTerminalState::Interrupted {
        threads
            .interrupt_turn(
                &thread_id,
                crate::InterruptTurnRequest {
                    command_id: CommandId::new("interrupt-nested").unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    turn_id: turn_id.clone(),
                },
            )
            .await
            .unwrap();
        let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Interrupted);
        assert!(path.durations.user_wait > Duration::ZERO);
        assert!(path.durations.tools > Duration::ZERO);
        assert_eq!(path.durations.sampling_requests, 1);
        assert!(milestones.try_recv().is_err());
        return;
    }
    threads
        .resolve_turn_interaction(
            &thread_id,
            crate::ResolveTurnInteractionRequest {
                command_id: CommandId::new("approve-nested").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                turn_id: turn_id.clone(),
                request_id: interaction.request_id,
                response: AgentResponse::Approval {
                    response: ash_protocol::ActionApprovalResponse {
                        decision: ash_protocol::ActionApprovalDecision::ApproveOnce,
                    },
                },
            },
        )
        .await
        .unwrap();
    wait_for_turn_status(&threads, &thread_id, &turn_id, TurnStatus::Completed).await;
    let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Completed);
    assert!(path.durations.user_wait > Duration::ZERO);
    assert!(path.durations.tools > Duration::ZERO);
    let text = milestones.try_recv().unwrap();
    assert!(matches!(text.source, MilestoneSource::AssistantText { .. }));
    assert_eq!(path.durations.user_wait, text.snapshot.durations.user_wait);
    assert!(milestones.try_recv().is_err());
    assert!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .items
            .iter()
            .any(|item| matches!(item,
                ThreadItem::ToolResult { text, is_error: false, .. } if text == "approved weather"
            ))
    );
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_search_activates_tools_for_the_next_cell_without_replaying_nested_results() {
    let (threads, thread_id, turn_id) =
        started_turn_with_tool_mode(ash_protocol::ToolMode::CodeModeOnly).await;
    let exec = |id: &str, source: &str| {
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new(id).unwrap(),
                name: ToolName::new("exec").unwrap(),
                arguments: json!({"source": source}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        })
    };
    let model = Arc::new(ScriptedModel::new([
        exec("discover", "await tools.tool_search({}); text('ready');"),
        exec(
            "weather-cell",
            "const result = await tools.weather({large: true}); store('weather', result); text(result.length);",
        ),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        Arc::new(DeferredWeatherTools),
        Arc::new(CodeModeControlPolicy),
    );
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let requests = model.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    for request in &requests[1..] {
        let serialized = serde_json::to_string(request).unwrap();
        assert!(!serialized.contains("weather loaded"));
        assert!(!serialized.contains("raw-only-marker"));
        assert!(serialized.len() < 16_000);
        assert!(!serialized.contains("code-discover-tool-"));
    }
    assert!(requests[2].input.iter().any(|item| matches!(item, InputItem::ToolResult(result)
        if result.call_id.as_str() == "weather-cell" && result.content == vec![ContentPart::Text(("raw-only-marker".len() * 4096).to_string())])));
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(
        snapshot
            .items
            .iter()
            .any(|item| matches!(item, ThreadItem::ToolResult { text, .. } if text == &"raw-only-marker".repeat(4096)))
    );
    assert!(
        requests[0]
            .tools
            .iter()
            .any(|tool| tool.name.as_str() == "exec" && tool.description.contains("ALL_TOOLS"))
    );
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_mode_thread_values_survive_turn_completion_and_new_turn_authority() {
    let (threads, thread_id, first_turn) =
        started_turn_with_tool_mode(ash_protocol::ToolMode::CodeModeOnly).await;
    let exec = |id: &str, source: &str| {
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new(id).unwrap(),
                name: ToolName::new("exec").unwrap(),
                arguments: json!({"source":source}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        })
    };
    let model = Arc::new(ScriptedModel::new([
        exec("first", "store('answer', 41); text('saved');"),
        Ok(text_response("done")),
        exec(
            "second",
            "text(load('answer') + 1); text(await tools.weather({city:'Paris'}));",
        ),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        Arc::new(WeatherTool),
        Arc::new(CodeModeControlPolicy),
    );
    let first_cancel = CancellationSource::new();
    executor
        .execute(&thread_id, &first_turn, &first_cancel.token())
        .await
        .unwrap();
    let _ = first_cancel.cancel();
    let second_turn = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("second-turn").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::CodeModeOnly,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "again".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    executor
        .execute(&thread_id, &second_turn, &CancellationSource::new().token())
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(snapshot.items.iter().any(|item| matches!(
        item, ThreadItem::ToolResult { tool_call_id, is_error:false, text, .. }
            if tool_call_id.as_str() == "second" && text.contains("42") && text.contains("sunny")
    )));
    assert!(snapshot.items.iter().any(|item| matches!(
        item, ThreadItem::ToolCall { turn_id, binding: Some(ash_protocol::ToolCallBinding {
            caller: ash_protocol::ToolCallCaller::CodeMode { .. }, ..
        }), .. } if turn_id == &second_turn
    )));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn encrypted_reasoning_survives_tool_results_and_reloading_thread_history() {
    let store = Arc::new(InMemoryThreadStore::default());
    let (threads, thread_id, turn_id) =
        started_turn_with_store(ash_protocol::ToolMode::Direct, store.clone()).await;
    let state = ash_protocol::ReasoningState {
        token_estimate: None,
        context: None,
        scope: "account-model-scope".into(),
        item: serde_json::json!({"type":"reasoning","id":"reasoning-1","summary":[],"encrypted_content":"opaque"}),
    };
    let mut response = ModelResponse {
        output: vec![ResponseItem::ToolCall(ToolCall {
            id: ToolCallId::new("call_1").unwrap(),
            name: ToolName::new("weather").unwrap(),
            arguments: json!({"city":"Paris"}),
        })],
        usage: None,
        billing: None,
        stop_reason: StopReason::ToolUse,
    };
    response
        .output
        .insert(0, ResponseItem::ReasoningState(state.clone()));
    let model = Arc::new(ScriptedModel::new([
        Ok(response),
        Ok(text_response("done")),
    ]));
    let executor = TurnExecutor::new(
        threads.clone(),
        model.clone(),
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    );
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let expected = InputItem::Reasoning(state.clone());
    assert!(model.requests()[1].input.contains(&expected));
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    let reasoning = snapshot
        .items
        .iter()
        .find(|item| matches!(item, ThreadItem::Reasoning { state, .. } if !state.is_empty()))
        .unwrap();
    let serialized = serde_json::to_vec(reasoning).unwrap();
    assert_eq!(
        &serde_json::from_slice::<ThreadItem>(&serialized).unwrap(),
        reasoning
    );
    drop(executor);
    drop(threads);
    let reloaded = Arc::new(ThreadController::with_store(store));
    let next = reloaded
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("continue-encrypted").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                advisor: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "continue".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    let model = Arc::new(ScriptedModel::new([Ok(text_response("continued"))]));
    TurnExecutor::without_tools(reloaded, model.clone())
        .execute(&thread_id, &next, &CancellationSource::new().token())
        .await
        .unwrap();
    assert!(model.requests()[0].input.contains(&expected));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn superseded_and_rejected_wakeups_reuse_the_frozen_model_until_the_turn_finishes() {
    enum Backlog {
        Superseded,
        Full,
    }
    struct FrozenModel {
        entered: std::sync::mpsc::Sender<()>,
        release: Mutex<std::sync::mpsc::Receiver<()>>,
    }
    impl ModelService for FrozenModel {
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                self.entered.send(()).unwrap();
                self.release
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap();
                Ok(text_response("done"))
            })
        }
    }
    struct Selector {
        snapshots: AtomicUsize,
        frozen: Arc<dyn ModelService>,
    }
    #[async_trait::async_trait]
    impl ModelService for Selector {
        async fn snapshot(
            &self,
            _: ModelSelection<'_>,
        ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
            self.snapshots.fetch_add(1, Ordering::SeqCst);
            Ok(Some(self.frozen.clone()))
        }
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move { unreachable!("the selected connection must execute the Turn") })
        }
    }
    struct Observer {
        starts: AtomicUsize,
        finished: std::sync::mpsc::Sender<()>,
    }
    #[async_trait::async_trait]
    impl crate::TurnExecutionObserver for Observer {
        async fn will_execute(&self, _: &crate::TurnExecutionStarted) -> Result<(), CoreError> {
            self.starts.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        async fn did_finish(&self, _: &crate::TurnExecutionFinished) {
            let _ = self.finished.send(());
        }
    }
    for backlog in [Backlog::Superseded, Backlog::Full] {
        let (threads, thread_id, turn_id) = started_turn().await;
        let (blocker_entered_tx, blocker_entered_rx) = std::sync::mpsc::channel();
        let (blocker_release_tx, blocker_release_rx) = std::sync::mpsc::channel();
        threads
            .enqueue_turn_execution(
                &thread_id,
                &TurnId::new("blocker").unwrap(),
                move |_| async move {
                    blocker_entered_tx.send(()).unwrap();
                    blocker_release_rx
                        .recv_timeout(Duration::from_secs(5))
                        .unwrap();
                },
            )
            .await
            .unwrap();
        blocker_entered_rx
            .recv_timeout(Duration::from_secs(5))
            .unwrap();
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let (finished_tx, finished_rx) = std::sync::mpsc::channel();
        let model = Arc::new(Selector {
            snapshots: AtomicUsize::new(0),
            frozen: Arc::new(FrozenModel {
                entered: entered_tx,
                release: Mutex::new(release_rx),
            }),
        });
        let observer = Arc::new(Observer {
            starts: AtomicUsize::new(0),
            finished: finished_tx,
        });
        let executor = TurnExecutor::without_tools(threads.clone(), model.clone())
            .with_execution_observer(observer.clone());
        executor.start(&thread_id, &turn_id).await.unwrap();
        let (drained_tx, drained_rx) = std::sync::mpsc::channel();
        let mut filler_count = 0;
        match backlog {
            Backlog::Superseded => executor.resume(&thread_id, &turn_id).await.unwrap(),
            Backlog::Full => {
                for index in 0..64 {
                    let drained = drained_tx.clone();
                    let result = threads
                        .enqueue_turn_execution(
                            &thread_id,
                            &TurnId::new(format!("filler-{index}")).unwrap(),
                            move |_| async move {
                                let _ = drained.send(());
                            },
                        )
                        .await;
                    match result {
                        Ok(()) => filler_count += 1,
                        Err(CoreError::Execution(error)) if error.contains("mailbox is full") => {
                            break;
                        }
                        Err(error) => panic!("unexpected enqueue error: {error}"),
                    }
                }
                assert!(executor.resume(&thread_id, &turn_id).await.is_err());
            }
        }
        blocker_release_tx.send(()).unwrap();
        entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        // A discarded wakeup or failed admission must not make this resume snapshot again.
        let _ = executor.resume(&thread_id, &turn_id).await;
        let snapshots = model.snapshots.load(Ordering::SeqCst);
        release_tx.send(()).unwrap();
        finished_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        for _ in 0..filler_count {
            drained_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        }
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        threads
            .enqueue_turn_execution(
                &thread_id,
                &TurnId::new("drained").unwrap(),
                move |_| async move {
                    let _ = done_tx.send(());
                },
            )
            .await
            .unwrap();
        done_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(snapshots, 1);
        assert_eq!(observer.starts.load(Ordering::SeqCst), 1);
        assert_eq!(
            threads.read_thread(&thread_id).await.unwrap().turns[0].status,
            TurnStatus::Completed
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interrupting_a_queued_or_waiting_turn_releases_its_resources_once() {
    struct Selector {
        snapshots: AtomicUsize,
        frozen: Mutex<std::sync::Weak<ScriptedModel>>,
    }
    #[async_trait::async_trait]
    impl ModelService for Selector {
        async fn snapshot(
            &self,
            _: ModelSelection<'_>,
        ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
            self.snapshots.fetch_add(1, Ordering::SeqCst);
            let mut frozen = ScriptedModel::new([Ok(ModelResponse {
                output: vec![ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new("pending-weather").unwrap(),
                    name: ToolName::new("weather").unwrap(),
                    arguments: json!({"city":"Paris"}),
                })],
                usage: None,
                billing: None,
                stop_reason: StopReason::ToolUse,
            })]);
            frozen.web_search =
                core_api::ModelWebSearch::Backend(Arc::new(TestSearch("frozen.test")));
            let frozen = Arc::new(frozen);
            *self.frozen.lock().unwrap() = Arc::downgrade(&frozen);
            Ok(Some(frozen))
        }

        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move { unreachable!("only the frozen model executes the Turn") })
        }
    }

    #[derive(Default)]
    struct ScopedWeather {
        finishes: AtomicUsize,
    }
    impl ToolService for ScopedWeather {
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
            _: &'a ToolCall,
            _: &'a ToolAuthorization,
            _: &'a CancellationToken,
            _: &'a crate::ToolExecutionFacts,
            _: std::sync::Arc<dyn crate::ToolInteractionService>,
            _: &'a mut dyn crate::ToolOutputSink,
        ) -> crate::ToolServiceFuture<'a> {
            Box::pin(async move { unreachable!("the interrupted tool was never approved") })
        }

        fn finish_turn(&self, _: &ThreadId, _: &TurnId) {
            self.finishes.fetch_add(1, Ordering::SeqCst);
        }
    }

    for wait_for_approval in [false, true] {
        let (threads, thread_id, turn_id) = started_turn().await;
        let (_milestones, profiles) = observe_milestones(&threads, |_| true);
        let selector = Arc::new(Selector {
            snapshots: AtomicUsize::new(0),
            frozen: Mutex::default(),
        });
        let tools = Arc::new(ScopedWeather::default());
        let executor = TurnExecutor::new(
            Arc::clone(&threads),
            selector.clone(),
            tools.clone(),
            Arc::new(NetworkPromptPolicy),
        )
        .with_web_search_fallback(Arc::new(TestSearch("fallback.test")));

        let unblock = if wait_for_approval {
            None
        } else {
            let (unblock, blocked) = std::sync::mpsc::channel();
            threads
                .enqueue_turn_execution(
                    &thread_id,
                    &TurnId::new("blocker").unwrap(),
                    move |_| async move {
                        blocked.recv_timeout(Duration::from_secs(5)).unwrap();
                    },
                )
                .await
                .unwrap();
            Some(unblock)
        };

        executor.start(&thread_id, &turn_id).await.unwrap();
        let drain_mailbox = async || {
            let (drained_tx, drained_rx) = std::sync::mpsc::channel();
            threads
                .enqueue_turn_execution(
                    &thread_id,
                    &TurnId::new("drained").unwrap(),
                    move |_| async move {
                        drained_tx.send(()).unwrap();
                    },
                )
                .await
                .unwrap();
            drained_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        };
        if wait_for_approval {
            wait_for_turn_status(
                &threads,
                &thread_id,
                &turn_id,
                TurnStatus::WaitingForApproval,
            )
            .await;
            drain_mailbox().await;
        }
        assert!(selector.frozen.lock().unwrap().upgrade().is_some());
        assert_eq!(
            threads
                .turn_web_search_backend(&thread_id, &turn_id)
                .unwrap()
                .service_name(),
            "frozen.test"
        );
        assert!(
            threads
                .turn_web_search_backend(&thread_id, &TurnId::new("other").unwrap())
                .is_none()
        );
        assert_eq!(tools.finishes.load(Ordering::SeqCst), 0);

        let interrupt = || crate::InterruptTurnRequest {
            command_id: CommandId::new("interrupt-before-tool").unwrap(),
            expected_sequence: SequenceExpectation::Any,
            turn_id: turn_id.clone(),
        };
        threads
            .interrupt_turn(&thread_id, interrupt())
            .await
            .unwrap();
        threads
            .interrupt_turn(&thread_id, interrupt())
            .await
            .unwrap();
        executor.resume(&thread_id, &turn_id).await.unwrap();

        assert!(selector.frozen.lock().unwrap().upgrade().is_none());
        assert!(
            threads
                .turn_web_search_backend(&thread_id, &turn_id)
                .is_none()
        );
        if let Some(unblock) = unblock {
            unblock.send(()).unwrap();
        }
        drain_mailbox().await;
        let path = terminal_path(&profiles, &turn_id, TurnExecutionTerminalState::Interrupted);
        assert_eq!(path.durations.user_wait > Duration::ZERO, wait_for_approval);
        assert_eq!(
            path.durations.sampling_requests,
            u64::from(wait_for_approval)
        );
        assert!(profiles.try_recv().is_err());
        assert_eq!(selector.snapshots.load(Ordering::SeqCst), 1);
        assert_eq!(
            tools.finishes.load(Ordering::SeqCst),
            usize::from(wait_for_approval)
        );
        assert_eq!(
            threads.read_thread(&thread_id).await.unwrap().turns[0].status,
            TurnStatus::Interrupted,
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connection_selection_is_frozen_at_turn_start_and_released_for_the_next_turn() {
    struct Selector {
        selected: AtomicUsize,
        entered: Arc<std::sync::Barrier>,
        release: Arc<std::sync::Barrier>,
        used: Arc<Mutex<Vec<usize>>>,
    }
    struct Fixed {
        connection: usize,
        entered: Arc<std::sync::Barrier>,
        release: Arc<std::sync::Barrier>,
        used: Arc<Mutex<Vec<usize>>>,
    }
    #[async_trait::async_trait]
    impl ModelService for Selector {
        async fn snapshot(
            &self,
            _: ModelSelection<'_>,
        ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
            Ok(Some(Arc::new(Fixed {
                connection: self.selected.load(Ordering::SeqCst),
                entered: self.entered.clone(),
                release: self.release.clone(),
                used: self.used.clone(),
            })))
        }
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move { panic!("the mutable selector must not execute a Turn") })
        }
    }
    impl ModelService for Fixed {
        fn execute_async<'a>(
            &'a self,
            _: ModelSelection<'a>,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                if self.connection == 1 {
                    self.entered.wait();
                    self.release.wait();
                }
                self.used.lock().unwrap().push(self.connection);
                Ok(text_response("done"))
            })
        }
    }
    let (threads, thread_id, turn_id) = started_turn().await;
    let model = Arc::new(Selector {
        selected: AtomicUsize::new(1),
        entered: Arc::new(std::sync::Barrier::new(2)),
        release: Arc::new(std::sync::Barrier::new(2)),
        used: Arc::default(),
    });
    let executor = TurnExecutor::without_tools(threads.clone(), model.clone());
    executor.start(&thread_id, &turn_id).await.unwrap();
    model.entered.wait();
    model.selected.store(2, Ordering::SeqCst);
    model.release.wait();
    wait_for_turn_status(&threads, &thread_id, &turn_id, TurnStatus::Completed).await;
    let next = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("after-switch").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: vec![],
                input: vec![UserInput::Text {
                    text: "next".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    // An extension continuation starts through the frozen executor from the previous Turn.
    let mut continuation = executor.clone();
    continuation.model = model
        .snapshot(ModelSelection::ConfiguredDefault)
        .await
        .unwrap()
        .unwrap();
    model.selected.store(3, Ordering::SeqCst);
    continuation.start(&thread_id, &next).await.unwrap();
    wait_for_turn_status(&threads, &thread_id, &next, TurnStatus::Completed).await;
    assert_eq!(*model.used.lock().unwrap(), [1, 3]);
}

async fn selected_tool_turn(
    tools: Arc<dyn ToolService>,
    model: Arc<ScriptedModel>,
    mode: ash_protocol::ToolMode,
    disabled: &[&str],
) -> (Arc<ThreadController>, ThreadId, TurnId, TurnExecutor) {
    scoped_tool_turn(tools, model, mode, disabled, None).await
}

async fn scoped_tool_turn(
    tools: Arc<dyn ToolService>,
    model: Arc<ScriptedModel>,
    mode: ash_protocol::ToolMode,
    disabled: &[&str],
    allowed: Option<&[&str]>,
) -> (Arc<ThreadController>, ThreadId, TurnId, TurnExecutor) {
    let (threads, thread_id, previous) = started_turn().await;
    threads
        .complete_turn(&thread_id, &previous, "previous".into())
        .await
        .unwrap();
    let executor = TurnExecutor::new(
        threads.clone(),
        model,
        tools,
        Arc::new(SandboxActionPolicyService),
    );
    let turn = threads
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: crate::test_turn_instructions(),
                command_id: CommandId::new("selected-tools").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: mode,
                tool_profile: Some(executor.tool_profile_snapshot().unwrap()),
                activated_skills: Vec::new(),
                input: vec![
                    UserInput::Text {
                        text: "use enabled tools".into(),
                    },
                    UserInput::ToolSelection {
                        deep_search: false,
                        artifact: None,
                        allowed: allowed.map(|names| {
                            names
                                .iter()
                                .map(|name| ToolName::new(*name).unwrap())
                                .collect()
                        }),
                        disabled: disabled
                            .iter()
                            .map(|name| ToolName::new(*name).unwrap())
                            .collect(),
                    },
                ],
            },
        )
        .await
        .unwrap();
    (threads, thread_id, turn.turn_id, executor)
}

struct TestSearch(&'static str);

#[async_trait::async_trait]
impl core_api::WebSearchBackend for TestSearch {
    fn service_name(&self) -> &str {
        self.0
    }

    fn network_scopes(&self) -> Vec<String> {
        vec![self.0.to_owned()]
    }

    fn credential_reference(&self) -> Option<String> {
        None
    }

    async fn search(
        &self,
        _: &ash_web_search::WebSearchRequest,
        _: &CancellationToken,
    ) -> Result<ash_web_search::WebSearchResponse, ash_web_search::WebSearchError> {
        panic!("selecting a search service must not execute a query")
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn web_search_selects_one_admitted_route_and_respects_scope() {
    use core_api::ModelWebSearch::{Backend, Hosted, Unavailable};
    let api = || Backend(Arc::new(TestSearch("provider.test")));
    for (route, fallback, disabled, allowed, hosted, local) in [
        (Hosted, true, &[][..], None, true, false),
        (Unavailable, true, &[][..], None, false, true),
        (Unavailable, false, &[][..], None, false, false),
        (api(), false, &[][..], None, false, true),
        (api(), true, &["web_search"][..], None, false, false),
        (api(), true, &[][..], Some(&[][..]), false, false),
        (Hosted, true, &["web_search"][..], None, false, false),
        (Hosted, true, &[][..], Some(&[][..]), false, false),
        (
            Hosted,
            false,
            &[][..],
            Some(&["web_search"][..]),
            true,
            false,
        ),
    ] {
        let mut model = ScriptedModel::new([Ok(text_response("done"))]);
        model.web_search = route;
        let model = Arc::new(model);
        let (threads, thread, turn, executor) = scoped_tool_turn(
            Arc::new(MutableDefinitionsTool {
                name: "web_search",
                description: Mutex::new("Search the web".into()),
            }),
            model.clone(),
            ash_protocol::ToolMode::Direct,
            disabled,
            allowed,
        )
        .await;
        let executor = if fallback {
            executor.with_web_search_fallback(Arc::new(TestSearch("fallback.test")))
        } else {
            executor
        };
        executor.start(&thread, &turn).await.unwrap();
        wait_for_turn_status(&threads, &thread, &turn, TurnStatus::Completed).await;
        let request = &model.requests()[0];
        assert_eq!(request.hosted_web_search, hosted);
        assert_eq!(
            request
                .tools
                .iter()
                .any(|tool| tool.name.as_str() == "web_search"),
            local
        );
        assert_eq!(
            request.tool_choice == ash_protocol::ToolChoice::Auto,
            hosted || local
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn hosted_web_search_needs_no_local_backend() {
    let mut model = ScriptedModel::new([Ok(text_response("done"))]);
    model.web_search = core_api::ModelWebSearch::Hosted;
    let model = Arc::new(model);
    let (threads, thread, turn, executor) = selected_tool_turn(
        Arc::new(WeatherTool),
        model.clone(),
        ash_protocol::ToolMode::Direct,
        &[],
    )
    .await;
    executor.start(&thread, &turn).await.unwrap();
    wait_for_turn_status(&threads, &thread, &turn, TurnStatus::Completed).await;
    let request = &model.requests()[0];
    assert!(request.hosted_web_search);
    assert!(
        request
            .tools
            .iter()
            .any(|tool| tool.name.as_str() == "weather")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_direct_tools_are_absent_and_malicious_model_calls_fail_before_execution() {
    let model = Arc::new(ScriptedModel::new([Ok(ModelResponse {
        output: vec![ResponseItem::ToolCall(ToolCall {
            id: ToolCallId::new("disabled-call").unwrap(),
            name: ToolName::new("weather").unwrap(),
            arguments: json!({}),
        })],
        usage: None,
        billing: None,
        stop_reason: StopReason::ToolUse,
    })]));
    let (threads, thread_id, turn_id, executor) = selected_tool_turn(
        Arc::new(MutableDefinitionsTool {
            name: "weather",
            description: Mutex::new("stable".into()),
        }),
        model.clone(),
        ash_protocol::ToolMode::Direct,
        &["weather"],
    )
    .await;
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    let facts =
        ToolExecutionFacts::for_turn(&snapshot, &turn_id, [ToolName::new("weather").unwrap()])
            .unwrap();
    assert!(facts.available_tools().next().is_none());
    assert!(facts.delegation_tools().next().is_none());
    assert_eq!(facts.disabled_tools(), &[ToolName::new("weather").unwrap()]);
    assert!(
        executor
            .execute(&thread_id, &turn_id, &CancellationSource::new().token())
            .await
            .is_err()
    );
    assert!(model.requests()[0].tools.is_empty());
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns.last().unwrap().status, TurnStatus::Failed);
    assert!(
        snapshot
            .items
            .iter()
            .all(|item| !matches!(item, ThreadItem::ToolCall { .. }))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_deferred_tools_cannot_be_reactivated_by_search_results() {
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("search").unwrap(),
                name: ToolName::new("tool_search").unwrap(),
                arguments: json!({}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let (_, thread_id, turn_id, executor) = selected_tool_turn(
        Arc::new(DeferredWeatherTools),
        model.clone(),
        ash_protocol::ToolMode::Direct,
        &["weather"],
    )
    .await;
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(model.requests().len(), 2);
    for request in model.requests() {
        assert_eq!(
            request
                .tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            ["tool_search"]
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn steering_cannot_replace_a_running_turns_frozen_tool_selection() {
    let model = Arc::new(ScriptedModel::new([Ok(text_response("done"))]));
    let (threads, thread_id, turn_id, _) = selected_tool_turn(
        Arc::new(DeferredWeatherTools),
        model,
        ash_protocol::ToolMode::Direct,
        &["weather"],
    )
    .await;
    let request = SteerTurnRequest {
        command_id: CommandId::new("change-tools").unwrap(),
        expected_sequence: SequenceExpectation::Any,
        turn_id,
        input: vec![
            UserInput::Text {
                text: "continue".into(),
            },
            UserInput::ToolSelection {
                deep_search: false,
                artifact: None,
                allowed: None,
                disabled: Vec::new(),
            },
        ],
    };
    assert!(matches!(
        threads.steer_turn(&thread_id, request).await,
        Err(CoreError::InvalidInput(_))
    ));
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_code_mode_brokers_stay_absent_after_catalog_augmentation() {
    let model = Arc::new(ScriptedModel::new([Ok(text_response("done"))]));
    let (_, thread_id, turn_id, executor) = selected_tool_turn(
        Arc::new(DeferredWeatherTools),
        model.clone(),
        ash_protocol::ToolMode::CodeModeOnly,
        &["exec", "wait", "weather"],
    )
    .await;
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    assert!(model.requests()[0].tools.is_empty());
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_tools_are_unavailable_to_code_mode_nested_calls() {
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("disabled-code-cell").unwrap(),
                name: ToolName::new("exec").unwrap(),
                arguments: json!({"source":"text(await tools.weather({city: 'Paris'}));"}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let (threads, thread_id, turn_id, mut executor) = selected_tool_turn(
        Arc::new(MutableDefinitionsTool {
            name: "weather",
            description: Mutex::new("stable".into()),
        }),
        model,
        ash_protocol::ToolMode::CodeModeOnly,
        &["weather"],
    )
    .await;
    executor.policy = Arc::new(CodeModeControlPolicy);
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns.last().unwrap().status, TurnStatus::Completed);
    assert!(snapshot.items.iter().all(
        |item| !matches!(item, ThreadItem::ToolCall { name, .. } if name.as_str() == "weather")
    ));
    assert!(snapshot.items.iter().any(|item| matches!(item, ThreadItem::ToolResult { tool_call_id, is_error: true, text, .. } if tool_call_id.as_str() == "disabled-code-cell" && text.contains("weather"))));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn positive_tool_scope_rejects_direct_calls_and_keeps_empty_scope_empty() {
    let model = Arc::new(ScriptedModel::new([Ok(ModelResponse {
        output: vec![ResponseItem::ToolCall(ToolCall {
            id: ToolCallId::new("outside-scope").unwrap(),
            name: ToolName::new("weather").unwrap(),
            arguments: json!({}),
        })],
        usage: None,
        billing: None,
        stop_reason: StopReason::ToolUse,
    })]));
    let (_, thread, turn, executor) = scoped_tool_turn(
        Arc::new(DeferredWeatherTools),
        model.clone(),
        ash_protocol::ToolMode::Direct,
        &[],
        Some(&[]),
    )
    .await;
    assert!(
        executor
            .execute(&thread, &turn, &CancellationSource::new().token())
            .await
            .is_err()
    );
    assert!(model.requests()[0].tools.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn positive_tool_scope_cannot_be_expanded_by_search_activation_or_delegation() {
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("scope-search").unwrap(),
                name: ToolName::new("tool_search").unwrap(),
                arguments: json!({}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let (threads, thread, turn, executor) = scoped_tool_turn(
        Arc::new(DeferredWeatherTools),
        model.clone(),
        ash_protocol::ToolMode::Direct,
        &[],
        Some(&["tool_search"]),
    )
    .await;
    executor
        .execute(&thread, &turn, &CancellationSource::new().token())
        .await
        .unwrap();
    for request in model.requests() {
        assert_eq!(
            request
                .tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            ["tool_search"]
        );
    }
    let snapshot = threads.read_thread(&thread).await.unwrap();
    let facts = ToolExecutionFacts::for_turn(
        &snapshot,
        &turn,
        [
            ToolName::new("weather").unwrap(),
            ToolName::new("tool_search").unwrap(),
        ],
    )
    .unwrap();
    assert!(!facts.allows_tool(&ToolName::new("weather").unwrap()));
    assert!(
        facts
            .delegation_tools()
            .all(|name| name.as_str() != "weather")
    );
}

#[cfg(feature = "code-mode")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn positive_tool_scope_hides_nested_tools_even_when_model_calls_their_names() {
    let model = Arc::new(ScriptedModel::new([
        Ok(ModelResponse {
            output: vec![ResponseItem::ToolCall(ToolCall {
                id: ToolCallId::new("scoped-cell").unwrap(),
                name: ToolName::new("exec").unwrap(),
                arguments: json!({"source":"text(ALL_TOOLS); text(await tools.weather({}));"}),
            })],
            usage: None,
            billing: None,
            stop_reason: StopReason::ToolUse,
        }),
        Ok(text_response("done")),
    ]));
    let (threads, thread, turn, mut executor) = scoped_tool_turn(
        Arc::new(DeferredWeatherTools),
        model,
        ash_protocol::ToolMode::CodeModeOnly,
        &[],
        Some(&["tool_search"]),
    )
    .await;
    executor.policy = Arc::new(CodeModeControlPolicy);
    executor
        .execute(&thread, &turn, &CancellationSource::new().token())
        .await
        .unwrap();
    let snapshot = threads.read_thread(&thread).await.unwrap();
    assert!(snapshot.items.iter().all(
        |item| !matches!(item, ThreadItem::ToolCall { name, .. } if name.as_str() == "weather")
    ));
    assert!(snapshot.items.iter().any(|item| matches!(item, ThreadItem::ToolResult { tool_call_id, is_error: true, text, .. } if tool_call_id.as_str() == "scoped-cell" && text.contains("weather"))));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn positive_tool_scope_preserves_code_mode_controls_under_agent_ceiling() {
    let (threads, thread, turn, _) = scoped_tool_turn(
        Arc::new(DeferredWeatherTools),
        Arc::new(ScriptedModel::new([])),
        ash_protocol::ToolMode::CodeModeOnly,
        &[],
        Some(&["weather"]),
    )
    .await;
    let mut snapshot = threads.read_thread(&thread).await.unwrap();
    snapshot.agent = Some(ash_protocol::AgentConfiguration {
        role: None,
        capability_scope: ash_protocol::AgentCapabilityScope {
            tools: vec![ToolName::new("weather").unwrap()],
            delegation_tools: vec![],
            skills: vec![],
        },
        base_instructions: None,
    });
    let tools = ["weather", "outside"].map(|name| ToolName::new(name).unwrap());
    let facts = ToolExecutionFacts::for_turn(&snapshot, &turn, tools.clone()).unwrap();
    for name in ["weather", "exec", "wait"] {
        assert!(facts.allows_tool(&ToolName::new(name).unwrap()));
    }
    assert!(!facts.allows_tool(&ToolName::new("outside").unwrap()));
    snapshot
        .agent
        .as_mut()
        .unwrap()
        .capability_scope
        .tools
        .clear();
    let empty = ToolExecutionFacts::for_turn(&snapshot, &turn, tools).unwrap();
    for name in ["weather", "exec", "wait", "outside"] {
        assert!(!empty.allows_tool(&ToolName::new(name).unwrap()));
    }
}

struct ToolArgumentStreamModel;
impl ModelService for ToolArgumentStreamModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        sink: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            if let Some(sink) = sink {
                if !request
                    .input
                    .iter()
                    .any(|item| matches!(item, InputItem::ToolResult(_)))
                {
                    for arguments in ["{\"city\":", "\"Paris\"}"] {
                        sink.emit(ModelStreamEvent::ToolCallDelta {
                            id: "stream-call".into(),
                            name: "weather".into(),
                            arguments: arguments.into(),
                        })?;
                    }
                }
            }
            if request
                .input
                .iter()
                .any(|item| matches!(item, InputItem::ToolResult(_)))
            {
                return Ok(text_response("done"));
            }
            Ok(ModelResponse {
                output: vec![ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new("stream-call").unwrap(),
                    name: ToolName::new("weather").unwrap(),
                    arguments: json!({"city":"Paris"}),
                })],
                usage: None,
                billing: None,
                stop_reason: StopReason::ToolUse,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tool_argument_stream_keeps_one_identity_and_executes_only_after_final_binding() {
    let (threads, thread_id, turn_id) = started_turn().await;
    let updates = Arc::new(RecordingUpdates::default());
    let executor = TurnExecutor::new(
        threads.clone(),
        Arc::new(ToolArgumentStreamModel),
        Arc::new(WeatherTool),
        Arc::new(SandboxActionPolicyService),
    )
    .with_thread_updates(updates.clone());
    executor
        .execute(&thread_id, &turn_id, &CancellationSource::new().token())
        .await
        .unwrap();
    let events = updates.updates();
    let started = events
        .iter()
        .find_map(|event| match &event.update {
            ThreadUpdate::ItemStarted {
                item:
                    ThreadItem::ToolCall {
                        item_id,
                        binding: None,
                        ..
                    },
                ..
            } => Some(item_id.clone()),
            _ => None,
        })
        .expect("a provisional call reaches the transcript");
    let deltas = events
        .iter()
        .enumerate()
        .filter_map(|(index, event)| match &event.update {
            ThreadUpdate::ItemDelta {
                item_id,
                delta: ash_protocol::ItemDelta::ToolCallArguments { arguments, .. },
                ..
            } => {
                assert_eq!(*item_id, started);
                Some((index, arguments.clone()))
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(
        deltas
            .iter()
            .map(|(_, text)| text.as_str())
            .collect::<String>(),
        "{\"city\":\"Paris\"}"
    );
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.items.iter().filter(|item| matches!(item, ThreadItem::ToolCall { item_id, binding: Some(_), .. } if *item_id == started)).count(),1);
    let execution = events
        .iter()
        .position(|event| {
            matches!(
                event.update,
                ThreadUpdate::Committed {
                    event: ash_protocol::ThreadEvent::ToolExecutionStarted { .. }
                }
            )
        })
        .expect("tool executes after binding");
    assert!(execution > deltas.last().unwrap().0);
}

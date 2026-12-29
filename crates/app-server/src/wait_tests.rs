use super::compose_extension_tools;
use crate::tool_composition::compose_test_tools;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_core::InMemoryThreadStore;
use ash_core::StartTurnRequest;
use ash_core::ThreadController;
use ash_core::TurnExecutor;
use ash_extension_api::ExtensionItemStore;
use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::ExtensionState;
use ash_protocol::CommandId;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ResponseItem;
use ash_protocol::StopReason;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use ash_protocol::TurnStatus;
use core_api::ModelSelection;
use core_api::ModelService;
use core_api::SequenceExpectation;
use core_api::StartThreadRequest;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

#[tokio::test]
async fn runtime_wait_resumes_model_once_and_cancelled_wait_never_resumes_it() {
    for (duration_ms, requested, persistent) in [
        (0, false, false),
        (60_000, false, false),
        (60_000, true, true),
        (60_000, false, true), // Profile default.
        (0, true, false),      // Stale preset replaced by the model's supported effort.
    ] {
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        )));
        let items = Arc::new(ExtensionItemStore::new(Arc::new(ExtensionState::default())));
        let mut builder = ExtensionRegistryBuilder::new();
        sleep::install(&mut builder, items);
        let registry = Arc::new(builder.build());
        let port = compose_extension_tools(&registry, None).unwrap().unwrap();
        let port = compose_test_tools(vec![port]).unwrap().unwrap();
        threads.install_extensions(registry).unwrap();
        let parent = threads
            .start_thread(
                &ash_core::NoThreadWorktreeBinder,
                StartThreadRequest {
                    access: ash_protocol::SessionAccess::Workspace,
                    execution_target: None,
                    branch_name: None,
                    worktree_start: None,
                    agent_id: None,
                    agent: None,
                    command_id: CommandId::new("start").unwrap(),
                    title: "wait".into(),
                },
            )
            .await
            .unwrap();
        let turn = threads
            .start_turn(
                &parent.thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    command_id: CommandId::new("turn").unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: requested
                        .then_some(ash_protocol::ReasoningEffort::Persistent),
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                    policy_revision: port.policy.revision(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input: vec![ash_protocol::UserInput::Text {
                        text: "wait then continue".into(),
                    }],
                },
            )
            .await
            .unwrap();
        let model = Arc::new(WaitModel {
            persistent,
            duration_ms,
            calls: AtomicUsize::new(0),
        });
        let executor = TurnExecutor::new(threads.clone(), model.clone(), port.tools, port.policy);
        executor
            .start(&parent.thread_id, &turn.turn_id)
            .await
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let token = CancellationSource::new().token();
        let mut steered = false;
        loop {
            let changed = threads.thread_changed(&parent.thread_id).unwrap();
            let snapshot = threads.read_thread(&parent.thread_id).await.unwrap();
            assert_ne!(
                snapshot.turns[0].status,
                TurnStatus::Failed,
                "wait failed: {:?}; items: {:?}",
                snapshot.turns,
                snapshot.items
            );
            if persistent && snapshot.turns[0].status == TurnStatus::Completed {
                assert!(steered);
                assert_eq!(snapshot.turns.len(), 1);
                assert_eq!(model.calls.load(Ordering::SeqCst), 3);
                break;
            }
            if duration_ms == 0 && snapshot.turns[0].status == TurnStatus::Completed {
                assert_eq!(model.calls.load(Ordering::SeqCst), 2);
                assert!(snapshot.items.iter().any(|item| matches!(
                    item,
                    ash_protocol::ThreadItem::ToolResult {
                        is_error: false,
                        ..
                    }
                )));
                break;
            }
            if persistent
                && !steered
                && snapshot
                    .started_tool_calls
                    .iter()
                    .any(|id| id.as_str() == "wait-call")
            {
                let thread = core_api::ThreadView::from(snapshot.clone()).public_thread();
                let metadata = threads.read_transcript_metadata(&thread).await.unwrap();
                let call = snapshot.items.iter().find(|item| matches!(item, ash_protocol::ThreadItem::ToolCall { name, .. } if name.as_str() == "sleep")).unwrap();
                assert!(metadata.message_times.contains_key(call.item_id()));
                assert_eq!(model.calls.load(Ordering::SeqCst), 2);
                threads
                    .steer_turn(
                        &parent.thread_id,
                        core_api::SteerTurnRequest {
                            command_id: CommandId::new("wake").unwrap(),
                            expected_sequence: SequenceExpectation::Any,
                            turn_id: turn.turn_id.clone(),
                            input: vec![ash_protocol::UserInput::Text {
                                text: "Check now".into(),
                            }],
                        },
                    )
                    .await
                    .unwrap();
                steered = true;
                continue;
            }
            if !persistent && duration_ms != 0 && !snapshot.started_tool_calls.is_empty() {
                assert_eq!(model.calls.load(Ordering::SeqCst), 1);
                threads
                    .interrupt_turn(
                        &parent.thread_id,
                        core_api::InterruptTurnRequest {
                            command_id: CommandId::new("cancel").unwrap(),
                            expected_sequence: SequenceExpectation::Any,
                            turn_id: turn.turn_id.clone(),
                        },
                    )
                    .await
                    .unwrap();
                assert_eq!(model.calls.load(Ordering::SeqCst), 1);
                assert_eq!(
                    threads.read_thread(&parent.thread_id).await.unwrap().turns[0].status,
                    TurnStatus::Interrupted
                );
                break;
            }
            assert!(
                Instant::now() < deadline,
                "wait Turn did not reach expected state: {:?}",
                snapshot.turns[0].status
            );
            ash_async_utils::wait_until(changed, deadline, &token)
                .await
                .unwrap();
        }
    }
}

struct WaitModel {
    persistent: bool,
    duration_ms: u64,
    calls: AtomicUsize,
}

#[async_trait::async_trait]
impl ModelService for WaitModel {
    async fn reasoning_config(
        &self,
        _: ModelSelection<'_>,
        _: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<Option<ash_protocol::ReasoningConfig>, core_api::CoreError> {
        Ok(Some(ash_protocol::ReasoningConfig {
            effort: if self.persistent {
                ash_protocol::ReasoningEffort::Persistent
            } else {
                ash_protocol::ReasoningEffort::Medium
            },
            summary: false,
        }))
    }

    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let step = self.calls.fetch_add(1, Ordering::SeqCst);
            assert_eq!(
                request
                    .tools
                    .iter()
                    .any(|tool| tool.name.as_str() == "update_up_next"),
                self.persistent
            );
            assert_eq!(
                request
                    .tools
                    .iter()
                    .any(|tool| tool.name.as_str() == "curr_time"),
                self.persistent
            );
            assert_eq!(
                request.reasoning.as_ref().unwrap().effort
                    == ash_protocol::ReasoningEffort::Persistent,
                self.persistent
            );
            let body = serde_json::to_string(request).unwrap();
            assert_eq!(body.contains("Persistent mode is active"), self.persistent);
            let output = if self.persistent && step == 0 {
                vec![ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new("status-call").unwrap(),
                    name: ToolName::new("update_up_next").unwrap(),
                    arguments: json!({"status":"Check the quota again."}),
                })]
            } else if step == usize::from(self.persistent) {
                if self.persistent {
                    assert!(body.contains("updated"));
                }
                vec![ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new("wait-call").unwrap(),
                    name: ToolName::new("sleep").unwrap(),
                    arguments: json!({"duration_ms": self.duration_ms}),
                })]
            } else {
                if self.persistent {
                    assert!(body.contains("Check now"));
                    assert!(request.input.iter().any(|item| matches!(item, ash_protocol::InputItem::ToolResult(result)
                        if result.call_id.as_str() == "wait-call" && !result.is_error && format!("{:?}", result.content).contains("input"))));
                }
                vec![ResponseItem::Text("done".into())]
            };
            Ok(ModelResponse {
                output,
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

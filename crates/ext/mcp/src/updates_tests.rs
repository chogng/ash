use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

use ash_core::ToolInteractionService;
use ash_core::ToolUserInputOutcome;
use ash_protocol::HookEvent;
use ash_protocol::RequestUserInput;
use ash_protocol::RequestUserInputResponse;
use ash_protocol::UserInputAnswer;
use ash_rmcp_client::ElicitRequestParams;
use ash_rmcp_client::ElicitationAction;
use ash_rmcp_client::McpClientEvent;
use ash_rmcp_client::McpElicitation;
use ash_rmcp_client::McpRequestId;
use core_api::CoreError;
use core_api::HookEventDecision;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use core_api::HookService;

use super::McpCatalogUpdates;
use super::with_active_tool_interactions;

#[test]
fn tool_list_changes_publish_reconcile_hints_but_other_events_do_not() {
    let updates = McpCatalogUpdates::default();
    let lifecycle = Arc::new(CatalogLifecycle::default());
    let mut builder = extension_api::ExtensionRegistryBuilder::new();
    builder.mcp_lifecycle_contributor("test", lifecycle.clone());
    updates.bind_extensions(Arc::new(builder.build()));
    let subscription = updates.subscribe();
    let host = updates.client_host();

    host.on_event(McpClientEvent::ResourceListChanged);
    assert!(subscription.try_recv().is_err());

    host.on_event(McpClientEvent::ToolListChanged);
    subscription
        .recv_timeout(Duration::from_secs(1))
        .expect("tool list change must request reconciliation");
    assert_eq!(*lifecycle.0.lock().unwrap(), 1);
}

struct TestInteractions {
    answer: String,
    requests: Mutex<Vec<RequestUserInput>>,
}

impl ToolInteractionService for TestInteractions {
    fn approve_network_async<'a>(
        &'a self,
        _: &'a ash_action_policy::ActionReviewRequest,
        _: &'a ash_async_utils::CancellationToken,
    ) -> ash_core::ToolInteractionFuture<'a, ash_protocol::ActionApprovalDecision> {
        Box::pin(async move { panic!("MCP elicitation must not request network approval") })
    }

    fn request_user_input_async<'a>(
        &'a self,
        request: RequestUserInput,
    ) -> ash_core::ToolInteractionFuture<'a, ToolUserInputOutcome> {
        Box::pin(async move {
            self.requests.lock().unwrap().push(request);
            Ok(ToolUserInputOutcome::Answered(RequestUserInputResponse {
                answers: BTreeMap::from([(
                    "choice".into(),
                    UserInputAnswer {
                        value: self.answer.clone(),
                    },
                )]),
            }))
        })
    }
}

fn elicitation(request_id: i64) -> McpElicitation {
    McpElicitation {
        request_id: McpRequestId::Number(request_id),
        params: serde_json::from_value::<ElicitRequestParams>(serde_json::json!({
            "mode": "form",
            "message": "Choose one",
            "requestedSchema": {
                "type": "object",
                "properties": {
                    "choice": {"type": "string", "enum": ["left", "right"]}
                },
                "required": ["choice"]
            }
        }))
        .unwrap(),
    }
}

#[test]
fn concurrent_mcp_calls_keep_elicitation_bound_to_their_own_tool_context() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let updates = McpCatalogUpdates::default();
        let host = updates.client_host();
        let left = Arc::new(TestInteractions {
            answer: "left".into(),
            requests: Mutex::new(Vec::new()),
        });
        let right = Arc::new(TestInteractions {
            answer: "right".into(),
            requests: Mutex::new(Vec::new()),
        });
        let left_port: Arc<dyn ToolInteractionService> = left.clone();
        let right_port: Arc<dyn ToolInteractionService> = right.clone();
        let (left_result, right_result) = tokio::join!(
            with_active_tool_interactions(left_port, None, async {
                host.capture_request_context()
                    .unwrap()
                    .handle_elicitation(elicitation(1))
                    .await
                    .unwrap()
            }),
            with_active_tool_interactions(right_port, None, async {
                host.capture_request_context()
                    .unwrap()
                    .handle_elicitation(elicitation(2))
                    .await
                    .unwrap()
            })
        );

        assert_eq!(left_result.action, ElicitationAction::Accept);
        assert_eq!(
            left_result.content,
            Some(serde_json::json!({"choice": "left"}))
        );
        assert_eq!(right_result.action, ElicitationAction::Accept);
        assert_eq!(
            right_result.content,
            Some(serde_json::json!({"choice": "right"}))
        );
        assert_eq!(left.requests.lock().unwrap().len(), 1);
        assert_eq!(right.requests.lock().unwrap().len(), 1);
    });
}

#[test]
fn mcp_elicitation_delivers_optional_fields_and_accepts_their_absence() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let host = McpCatalogUpdates::default().client_host();
        let interactions = Arc::new(TestInteractions {
            answer: "left".into(),
            requests: Mutex::new(Vec::new()),
        });
        let port: Arc<dyn ToolInteractionService> = interactions.clone();
        let result = with_active_tool_interactions(port, None, async {
            host.capture_request_context()
                .unwrap()
                .handle_elicitation(McpElicitation {
                    request_id: McpRequestId::Number(1),
                    params: serde_json::from_value::<ElicitRequestParams>(serde_json::json!({
                        "mode": "form",
                        "message": "Choose one",
                        "requestedSchema": {
                            "type": "object",
                            "properties": {
                                "choice": {"type": "string", "enum": ["left", "right"]},
                                "note": {"type": "string"},
                                "notify": {"type": "boolean"},
                                "visibility": {"type": "string", "enum": ["private", "team"]}
                            },
                            "required": ["choice"]
                        }
                    }))
                    .unwrap(),
                })
                .await
                .unwrap()
        })
        .await;
        assert_eq!(result.action, ElicitationAction::Accept);
        assert_eq!(result.content, Some(serde_json::json!({"choice": "left"})));
        let requests = interactions.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert_eq!(requests[0].questions.len(), 4);
        for question in &requests[0].questions {
            assert_eq!(question.required, question.id == "choice");
        }
    });
}

#[derive(Default)]
struct EventHooks(Mutex<Vec<HookEventRequest>>);

#[async_trait::async_trait]
impl HookService for EventHooks {
    fn has_enabled_event(&self, _: HookEvent) -> bool {
        true
    }

    async fn event(
        &self,
        request: &HookEventRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<HookEventDecision, CoreError> {
        self.0.lock().unwrap().push(request.clone());
        Ok(HookEventDecision::Continue)
    }

    async fn before_tool(
        &self,
        _: &core_api::BeforeToolHookRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<core_api::BeforeToolHookDecision, CoreError> {
        Ok(core_api::BeforeToolHookDecision::Continue)
    }

    async fn after_tool(
        &self,
        _: &core_api::AfterToolHookRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<(), CoreError> {
        Ok(())
    }

    async fn turn_completed(
        &self,
        _: &core_api::TurnCompletedHookRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<(), CoreError> {
        Ok(())
    }
}

#[test]
fn mcp_elicitation_emits_both_events_in_its_call_scope() {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let updates = McpCatalogUpdates::default();
        let hooks = Arc::new(EventHooks::default());
        updates.bind_hooks(hooks.clone());
        let host = updates.client_host();
        let interactions: Arc<dyn ToolInteractionService> = Arc::new(TestInteractions {
            answer: "left".into(),
            requests: Mutex::new(Vec::new()),
        });
        let scope = HookEventScope::Turn {
            session_id: ash_protocol::SessionId::new("session_1").unwrap(),
            thread_id: ash_protocol::ThreadId::new("thread_1").unwrap(),
            turn_id: ash_protocol::TurnId::new("turn_1").unwrap(),
        };
        let result = with_active_tool_interactions(interactions, Some(scope.clone()), async {
            host.capture_request_context()
                .unwrap()
                .handle_elicitation(elicitation(1))
                .await
                .unwrap()
        })
        .await;
        assert_eq!(result.action, ElicitationAction::Accept);
        let events = hooks.0.lock().unwrap();
        assert_eq!(
            events.iter().map(|event| event.event).collect::<Vec<_>>(),
            vec![HookEvent::Elicitation, HookEvent::ElicitationResult,]
        );
        assert!(events.iter().all(|event| event.scope == scope));
    });
}

#[derive(Default)]
struct CatalogLifecycle(Mutex<usize>);
impl extension_api::McpLifecycleContributor for CatalogLifecycle {
    fn catalog_changed(&self, event: &extension_api::McpLifecycle) {
        if matches!(event, extension_api::McpLifecycle::ToolsChanged) {
            *self.0.lock().unwrap() += 1;
        }
    }
}

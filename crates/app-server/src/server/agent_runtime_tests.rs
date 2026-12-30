use crate::local_tools::local_policy_revision;
use agent::MultiAgentToolService;
use agent::SPAWN_AGENT_TOOL_NAME;
use ash_action_policy::ActionReviewRequest;
use ash_async_utils::CancellationToken;
use ash_core::InMemoryThreadStore;
use ash_core::SpawnAgentRequest;
use ash_core::StartTurnRequest;
use ash_core::ThreadController;
use ash_core::TurnExecutionBackend;
use ash_protocol::AgentCapabilityScope;
use ash_protocol::AgentContextMode;
use ash_protocol::AgentRoleSnapshot;
use ash_protocol::CommandId;
use ash_protocol::ContentPart;
use ash_protocol::DelegatedPolicyCeiling;
use ash_protocol::DelegatedTask;
use ash_protocol::DelegationId;
use ash_protocol::InputItem;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ResponseItem;
use ash_protocol::StopReason;
use ash_protocol::ThreadId;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use ash_protocol::TurnStatus;
use ash_protocol::UserInput;
use core_api::CoreError;
use core_api::ModelSelection;
use core_api::ModelService;
use core_api::SequenceExpectation;
use core_api::StartThreadRequest;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::sync::mpsc;
use std::time::Duration;
use std::time::Instant;

struct InterruptibleModel {
    calls: AtomicUsize,
    entered: mpsc::Sender<CancellationToken>,
    release: Mutex<mpsc::Receiver<()>>,
}

impl ModelService for InterruptibleModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let call = self.calls.fetch_add(1, Ordering::Relaxed);
            if call == 0 {
                self.entered.send(cancellation.clone()).unwrap();
                self.release
                    .lock()
                    .unwrap()
                    .recv_timeout(Duration::from_secs(5))
                    .unwrap();
            }
            // Providers can return successfully after cancellation; Core must reject that response.
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(if call == 0 {
                    "late response".into()
                } else {
                    "fresh response".into()
                })],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct ExecutionFinishedSignal(mpsc::Sender<core_api::TurnExecutionFinished>);

#[async_trait::async_trait]
impl core_api::TurnExecutionObserver for ExecutionFinishedSignal {
    async fn will_execute(&self, _: &core_api::TurnExecutionStarted) -> Result<(), CoreError> {
        Ok(())
    }

    async fn did_finish(&self, event: &core_api::TurnExecutionFinished) {
        let _ = self.0.send(event.clone());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explicit_product_turn_in_isolated_checkout_keeps_its_document_owner() {
    for documents in [true, false] {
        let profile = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        std::fs::write(source.path().join("main.ts"), "const value = 1;\n").unwrap();
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let model = Arc::new(InterruptibleModel {
            calls: AtomicUsize::new(0),
            entered: entered_tx,
            release: Mutex::new(release_rx),
        });
        let mut server = crate::open_app_server(
            crate::AppServerOptions::new(profile.path())
                .without_built_in_skills()
                .with_dir_root(source.path())
                .with_agent_model_service(model),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap();
        // The injected model executes locally; model discovery and authentication are
        // unrelated to the document-source contract exercised by this admission.
        server.model_catalog = crate::model_catalog::unavailable_model_catalog();
        let mut owner = server.connection();
        let mut other = server.connection();
        for (connection, enabled) in [(&mut owner, documents), (&mut other, true)] {
            let capabilities = if enabled {
                json!({"textDocuments": {"version": 2}})
            } else {
                json!({})
            };
            let initialized = crate::tests::call(
                &server,
                connection,
                json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{
                    "clientInfo":{"name":"isolated-document-owner", "version":"1"},
                    "capabilities":capabilities
                }}),
            )
            .await;
            assert!(initialized.get("result").is_some(), "{initialized}");
        }
        let created = crate::tests::call(
            &server,
            &mut owner,
            json!({"jsonrpc":"2.0", "id":2, "method":"session/create", "params":{
                "commandId":"isolated-document-session", "title":"Isolated editor",
                "access":"workspace", "executionTarget":{"type":"local", "root":source.path()}
            }}),
        )
        .await;
        assert!(created.get("result").is_some(), "{created}");
        let session = created["result"]["session"]["sessionId"].as_str().unwrap();
        let thread = ThreadId::new(session).unwrap();
        let directory = server
            .git_turn_changes
            .as_ref()
            .unwrap()
            .binding(&thread)
            .unwrap();
        assert_ne!(
            directory.checkout_root(),
            directory.source_repository_root()
        );
        assert_eq!(
            std::fs::read_to_string(directory.dir().join("main.ts")).unwrap(),
            "const value = 1;\n"
        );
        let params = json!({
            "commandId":"isolated-document-turn", "sessionId":session, "request":{
                "type":"startTurn", "threadId":thread, "expectedSequence":1,
                "input":[{"type":"text", "text":"Read the current editor text"}]
            }
        });
        let started = crate::tests::call(
            &server,
            &mut owner,
            json!({"jsonrpc":"2.0", "id":3, "method":"session/request", "params":params}),
        )
        .await;
        assert!(started.get("result").is_some(), "{started}");
        let turn =
            ash_protocol::TurnId::new(started["result"]["value"]["turnId"].as_str().unwrap())
                .unwrap();
        entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        let binding = server.client_host.binding(&thread, &turn).unwrap().unwrap();
        let has_editor = ash_tools::TextDocumentEditorProvider::for_turn(
            server.text_document_host.as_ref(),
            &thread,
            &turn,
        )
        .unwrap()
        .is_some();
        let replayed = crate::tests::call(
            &server,
            &mut other,
            json!({"jsonrpc":"2.0", "id":4, "method":"session/request", "params":params}),
        )
        .await;
        let replay_owner = server.client_host.binding(&thread, &turn).unwrap().unwrap();
        let owner_id = owner.connection_id;
        server.close_connection(owner).await;
        let after_disconnect = ash_tools::TextDocumentEditorProvider::for_turn(
            server.text_document_host.as_ref(),
            &thread,
            &turn,
        );
        let stays_unavailable = matches!(
            &after_disconnect,
            Err(ash_tools::TextDocumentError::Unavailable)
        );
        let stays_disk = matches!(&after_disconnect, Ok(None));
        // Release the real model before assertions so a failing routing assertion
        // cannot leave a fixture worker blocked during profile cleanup.
        release_tx.send(()).unwrap();
        assert_eq!(replayed["result"], started["result"]);
        assert_eq!(binding.connection_id, owner_id);
        assert_eq!(replay_owner.connection_id, owner_id);
        assert_eq!(binding.text_documents, documents);
        assert_eq!(has_editor, documents);
        assert_eq!(stays_unavailable, documents);
        assert_eq!(stays_disk, !documents);
        server.close_connection(other).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_turn_wakeups_remain_interruptible_through_rpc_and_allow_a_new_turn() {
    let (entered_tx, entered_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel();
    let (finished_tx, finished_rx) = mpsc::channel();
    let model = Arc::new(InterruptibleModel {
        calls: AtomicUsize::new(0),
        entered: entered_tx,
        release: Mutex::new(release_rx),
    });
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let mut server =
        crate::AppServer::new(threads.clone(), model.clone(), ash_app_server_diff::compute)
            .await
            .unwrap()
            .with_ephemeral_environment_state();
    let executor = server
        .turn_executor_snapshot()
        .with_execution_observer(Arc::new(ExecutionFinishedSignal(finished_tx)));
    server.turn_backend.install_executor(executor.clone());
    server.environment_runtime_mut().turn_executor = executor.clone();
    let mut connection = server.connection();
    crate::tests::initialize(&server, &mut connection).await;
    let mut call = async |id, method, params| {
        crate::tests::call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}),
        )
        .await
    };
    let session = call(
        2,
        "session/create",
        json!({"commandId":"interrupt-session", "title":"Interrupt", "access":"workspace", "executionTarget":null}),
    ).await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = call(
        3,
        "session/request",
        json!({"commandId":"interrupt-thread", "sessionId":session_id, "request":{"type":"createThread", "title":"Interrupt"}}),
    ).await;
    let thread_id = ThreadId::new(thread["result"]["value"]["threadId"].as_str().unwrap()).unwrap();
    let start = json!({"commandId":"interrupt-start", "sessionId":session_id, "request":{
        "type":"startTurn", "threadId":thread_id, "expectedSequence":1,
        "input":[{"type":"text", "text":"Wait for interruption"}]
    }});
    let started = call(4, "session/request", start.clone()).await;
    let turn_id =
        ash_protocol::TurnId::new(started["result"]["value"]["turnId"].as_str().unwrap()).unwrap();
    let cancellation = entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(
        call(5, "session/request", start.clone()).await["result"],
        started["result"]
    );
    executor.resume(&thread_id, &turn_id).await.unwrap();
    executor.resume(&thread_id, &turn_id).await.unwrap();
    let interrupt = json!({"commandId":"interrupt-running", "sessionId":session_id, "request":{
        "type":"interruptTurn", "threadId":thread_id, "turnId":turn_id,
        "expectedSequence":threads.read_thread(&thread_id).await.unwrap().sequence
    }});
    // The renderer clicked Stop before this progress update reached it.
    threads
        .record_reasoning(&thread_id, &turn_id, "Still working".into())
        .await
        .unwrap();
    let interrupted = call(6, "session/request", interrupt.clone()).await;
    let original_io_cancelled = cancellation.is_cancelled();
    release_tx.send(()).unwrap();
    assert_eq!(
        interrupted["result"]["type"], "turnInterrupt",
        "{interrupted}"
    );
    assert!(
        original_io_cancelled,
        "the running model kept its old cancellation handle"
    );
    let finished = finished_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(finished.turn_id, turn_id);
    assert_eq!(
        finished.terminal_state,
        core_api::TurnExecutionTerminalState::Interrupted
    );
    assert_eq!(
        call(7, "session/request", interrupt.clone()).await["result"],
        interrupted["result"]
    );
    assert!(
        call(8, "session/request", start)
            .await
            .get("error")
            .is_some()
    );
    let fresh = call(
        9,
        "session/request",
        json!({"commandId":"fresh-start", "sessionId":session_id, "request":{
            "type":"startTurn", "threadId":thread_id,
            "expectedSequence":threads.read_thread(&thread_id).await.unwrap().sequence,
            "input":[{"type":"text", "text":"Start again"}]
        }}),
    )
    .await;
    assert_eq!(fresh["result"]["type"], "turn", "{fresh}");
    let fresh_finished = finished_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(
        fresh_finished.turn_id.as_str(),
        fresh["result"]["value"]["turnId"].as_str().unwrap()
    );
    assert_eq!(
        fresh_finished.terminal_state,
        core_api::TurnExecutionTerminalState::Completed
    );
    let before_retry = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(
        call(10, "session/request", interrupt).await["result"],
        interrupted["result"]
    );
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.sequence, before_retry.sequence);
    assert_eq!(snapshot.turns[0].status, TurnStatus::Interrupted);
    assert_eq!(snapshot.turns[1].status, TurnStatus::Completed);
    assert!(!snapshot.items.iter().any(|item| matches!(item,
        ash_protocol::ThreadItem::AgentMessage { turn_id: id, .. } if id == &turn_id
    )));
    assert_eq!(model.calls.load(Ordering::Relaxed), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn root_agent_picker_lists_authorized_roles_and_creates_the_selected_session() {
    use crate::tool_composition::ToolSource;
    use crate::tool_composition::compose_test_tools;
    use ash_core::ToolAuthorization;
    use ash_core::ToolService;
    use ash_protocol::ToolDefinition;
    use ash_tools::ToolExposure;

    struct RoleTools;

    impl ToolService for RoleTools {
        fn definitions(&self) -> Vec<ToolDefinition> {
            ["read_pr", "app_only"]
                .into_iter()
                .map(|name| ToolDefinition {
                    name: ToolName::new(name).unwrap(),
                    description: name.into(),
                    parameters: json!({"type": "object"}),
                    strict: false,
                })
                .collect()
        }

        fn prepare_with_facts<'a>(
            &'a self,
            _: &'a ToolCall,
            _: &'a ash_core::ToolExecutionFacts,
        ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
            Box::pin(async move { panic!("selecting a role does not prepare tool calls") })
        }

        fn execute_async<'a>(
            &'a self,
            _: &'a ToolCall,
            _: &'a ToolAuthorization,
            _: &'a CancellationToken,
            _: &'a ash_core::ToolExecutionFacts,
            _: std::sync::Arc<dyn ash_core::ToolInteractionService>,
            _: &'a mut dyn ash_core::ToolOutputSink,
        ) -> ash_core::ToolServiceFuture<'a> {
            Box::pin(async move { panic!("selecting a role does not execute tools") })
        }
    }

    impl core_api::ActionPolicyService for RoleTools {
        fn revision(&self) -> String {
            "role-test".into()
        }

        fn decide_async<'a>(
            &'a self,
            _: Option<&'a core_api::ActionPolicyContext<'_>>,
            _: &'a ActionReviewRequest,
            _: &'a CancellationToken,
        ) -> core_api::PolicyFuture<'a, ash_action_policy::ExecutionDecision> {
            Box::pin(async move { panic!("selecting a role does not authorize tool calls") })
        }
    }

    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join(".ash/agents")).unwrap();
    std::fs::write(
        root.path().join(".ash/agents/reviewer.md"),
        "---\nname: reviewer\ndescription: Reviews changes\ntools: [tool_search, read_pr]\nrequiredTools: [read_pr]\n---\n\nReview changes.",
    )
    .unwrap();
    let grant = ash_file_access::Grant::for_environment(
        ash_file_access::Dir::open_local(root.path()).unwrap(),
        ash_file_access::GrantSource::HostConfiguration,
        ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
    );
    let authorization = grant
        .authorize(ash_file_access::Permission::LoadInstructions)
        .unwrap();
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let tools = ToolSource::local(Arc::new(RoleTools), Arc::new(RoleTools))
        .unwrap()
        .with_tool_exposure(&ToolName::new("read_pr").unwrap(), ToolExposure::Deferred)
        .unwrap()
        .with_tool_exposure(&ToolName::new("app_only").unwrap(), ToolExposure::Hidden)
        .unwrap();
    let combined = compose_test_tools(vec![tools]).unwrap().unwrap();
    let mut server = crate::AppServer::new(
        threads.clone(),
        Arc::new(TextModel),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_tool_service(combined.tools, combined.policy);
    let contributions = super::dir_contributions::DirContributions::discover(
        root.path(),
        server.environment_runtime_mut().dir_grants.clone(),
        Some(authorization),
        None,
        super::agent_environment_source::RepositoryInspection::Allowed,
    )
    .await
    .unwrap();
    server.environment_runtime_mut()._dir_contributions = Some(contributions);
    let mut connection = server.connection();
    let mut call = async |id: u64, method: &str, params: Value| -> Value {
        serde_json::from_str(
            &server
                .handle_json(
                    &mut connection,
                    &json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params})
                        .to_string(),
                )
                .await,
        )
        .unwrap()
    };
    let initialized = call(
        1,
        "initialize",
        json!({"clientInfo":{"name":"test", "version":"1"}, "capabilities":{}}),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let listed = call(2, "agent/roles/list", json!({})).await;
    assert_eq!(listed["result"]["agents"][0]["name"], "reviewer");
    assert_eq!(
        listed["result"]["agents"][0]["description"],
        "Reviews changes"
    );
    let source = listed["result"]["agents"][0]["source"].clone();
    let catalog = call(20, "agent/roles/catalog", json!({})).await;
    let definitions = catalog["result"]["agents"].as_array().unwrap();
    let packaged = definitions
        .iter()
        .find(|role| role["name"] == "code-review" && role["source"]["type"] == "builtIn")
        .unwrap();
    assert_eq!(packaged["launch"], "any");
    assert!(packaged["path"].is_null());
    assert!(
        packaged["prompt"]
            .as_str()
            .unwrap()
            .contains("Output only JSON")
    );
    assert!(
        definitions
            .iter()
            .any(|role| role["name"] == "team/coordinator" && role["launch"] == "workflow")
    );
    let custom = definitions
        .iter()
        .find(|role| role["source"] == source)
        .unwrap();
    assert_eq!(custom["prompt"], "Review changes.");
    assert_eq!(
        std::path::Path::new(custom["path"].as_str().unwrap()),
        root.path().join(".ash/agents/reviewer.md")
    );
    assert_eq!(catalog["result"]["diagnostics"], json!([]));
    // A malformed saved definition is reported without hiding valid packaged roles.
    std::fs::write(root.path().join(".ash/agents/broken.md"), "invalid").unwrap();
    let invalid = call(21, "agent/roles/catalog", json!({})).await;
    assert_eq!(
        invalid["result"]["diagnostics"].as_array().unwrap().len(),
        1
    );
    assert!(
        invalid["result"]["diagnostics"][0]
            .as_str()
            .unwrap()
            .contains("broken.md")
    );
    let created = call(
        3,
        "session/create",
        json!({"commandId":"selected-reviewer", "title":"Review", "access":"workspace", "executionTarget":null, "agent":{"type":"exact", "source":source, "name":"reviewer"}}),
    ).await;
    assert!(created.get("result").is_some(), "{created}");
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = threads
        .read_thread(&ThreadId::new(session_id).unwrap())
        .await
        .unwrap();
    let agent = thread.agent_configuration().unwrap();
    assert_eq!(agent.role.as_ref().unwrap().name, "reviewer");
    assert_eq!(
        agent
            .capability_scope
            .tools
            .iter()
            .map(ToolName::as_str)
            .collect::<Vec<_>>(),
        ["tool_search", "read_pr"]
    );
    assert!(
        !agent
            .capability_scope
            .delegation_tools
            .iter()
            .any(|name| name.as_str() == "app_only")
    );
    grant.revoke();
    let revoked = call(4, "agent/roles/list", json!({})).await;
    assert_eq!(revoked["result"]["agents"], json!([]));
    let revoked_catalog = call(22, "agent/roles/catalog", json!({})).await;
    assert!(
        revoked_catalog["result"]["agents"]
            .as_array()
            .unwrap()
            .iter()
            .all(|role| role["source"]["type"] == "builtIn")
    );
    assert_eq!(revoked_catalog["result"]["diagnostics"], json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn recovered_spawn_starts_a_new_child_turn_once() {
    for documents in [false, true] {
        recovered_spawn_with_document_context(documents).await;
    }
}

async fn recovered_spawn_with_document_context(documents: bool) {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let server = crate::AppServer::new(
        Arc::clone(&threads),
        Arc::new(TextModel),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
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
                command_id: CommandId::new("create-parent").unwrap(),
                title: "parent".into(),
            },
        )
        .await
        .unwrap();
    let parent_turn = threads
        .start_turn(
            &parent.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("start-parent").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "delegate".into(),
                }],
            },
        )
        .await
        .unwrap();
    if documents {
        server.client_host.register(
            7,
            true,
            super::notification_queue::NotificationQueue::default(),
        );
    }
    server
        .client_host
        .submit_turn(
            &parent.thread_id,
            documents.then_some(7),
            crate::client_host::TextDocumentMode::Client,
            || {
                Ok(core_api::TurnReceipt {
                    turn_id: parent_turn.turn_id.clone(),
                    sequence: parent_turn.sequence,
                })
            },
        )
        .await
        .unwrap();
    let spawned = server
        .multi_agent
        .spawn(SpawnAgentRequest {
            agent_id: None,
            base_instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
            delegation_id: DelegationId::new("recover-child").unwrap(),
            session_id: parent.session_id.clone(),
            parent_thread_id: parent.thread_id,
            parent_turn_id: parent_turn.turn_id,
            task: DelegatedTask {
                title: "child".into(),
                instructions: "finish independently".into(),
            },
            role: Some(AgentRoleSnapshot {
                name: "general".into(),
                instructions: "Return one concise answer.".into(),
                model: None,
                definition: None,
            }),
            inheritance: AgentContextMode::Fresh,
            policy_ceiling: DelegatedPolicyCeiling {
                policy_revision: "test-policy-v1".into(),
            },
            capability_scope: AgentCapabilityScope {
                tools: Vec::new(),
                delegation_tools: Vec::new(),
                skills: Vec::new(),
            },
        })
        .await
        .unwrap();

    assert_eq!(
        server
            .client_host
            .binding(&spawned.child_thread_id, &spawned.child_turn_id)
            .unwrap()
            .is_some_and(|binding| binding.text_documents),
        documents
    );
    server.client_host.finish_turn(
        &spawned.context_seed.parent_thread_id,
        &spawned.context_seed.parent_turn_id,
        ash_app_server_protocol::protocol::text_document::TextDocumentTurnOutcome::Interrupted,
    );
    assert_eq!(
        server.resume_recovered_agent_coordinations().await.unwrap(),
        1
    );
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        let child = threads.read_thread(&spawned.child_thread_id).await.unwrap();
        if child.turns[0].status == TurnStatus::Completed {
            break;
        }
        assert!(Instant::now() < deadline, "child Turn did not complete");
        std::thread::yield_now();
    }
    assert_eq!(
        server.resume_recovered_agent_coordinations().await.unwrap(),
        0
    );
}

struct TextModel;

impl ModelService for TextModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let prompt = request
                .input
                .iter()
                .find_map(|input| match input {
                    InputItem::Message(message) => message.content.iter().find_map(|content| {
                        let ContentPart::Text(text) = content else {
                            return None;
                        };
                        Some(text.clone())
                    }),
                    InputItem::ToolResult(_) | InputItem::Reasoning(_) => None,
                })
                .unwrap_or_else(|| "done".into());
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(prompt)],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct GuidanceModel(std::sync::mpsc::Sender<ModelRequest>);

impl ModelService for GuidanceModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.0.send(request.clone()).unwrap();
            let worker = request.input.iter().any(|item| {
            matches!(item, InputItem::Message(message) if message.content.iter().any(|part| matches!(part, ContentPart::Text(text) if text == "worker task")))
        });
            let spawn_returned = request.input.iter().any(|item| matches!(item, InputItem::ToolResult(result) if result.name.as_str() == SPAWN_AGENT_TOOL_NAME));
            let output = if worker || spawn_returned {
                ResponseItem::Text("verified".into())
            } else {
                ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new("initial-guidance-spawn").unwrap(),
                    name: ToolName::new(SPAWN_AGENT_TOOL_NAME).unwrap(),
                    arguments: json!({"task":"worker task", "agent":{"type":"default"}}),
                })
            };
            Ok(ModelResponse {
                output: vec![output],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct SelectedModel(ash_protocol::ModelRef);
#[async_trait::async_trait]
impl crate::model_catalog::ModelCatalog for SelectedModel {
    async fn set_preferences(
        &self,
        _: crate::model_catalog::ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, crate::model_catalog::ModelPreferencesError> {
        unreachable!("this catalog fixture does not accept preference writes")
    }

    async fn list(
        &self,
    ) -> Result<Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>, CoreError> {
        Ok(Vec::new())
    }
    async fn current_access(
        &self,
        _: &ash_protocol::ModelRef,
    ) -> Result<ash_protocol::ModelAccess, CoreError> {
        Ok(ash_protocol::ModelAccess::Unknown)
    }
    async fn configured_default(&self) -> Result<Option<ash_protocol::ModelRef>, CoreError> {
        Ok(Some(self.0.clone()))
    }
}

struct AllowCoordination;
impl core_api::ActionPolicyService for AllowCoordination {
    fn revision(&self) -> String {
        local_policy_revision().as_str().to_owned()
    }
    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ash_action_policy::ExecutionDecision> {
        Box::pin(async move {
            assert_eq!(request.provenance().source_id(), SPAWN_AGENT_TOOL_NAME);
            Ok(ash_action_policy::ExecutionDecision::RunUnsandboxed {
                grant_id: ash_action_policy::GrantId::new("test-coordination"),
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn built_in_model_guidance_reaches_rpc_roots_and_default_workers_through_tool_execution() {
    for (provider, name, import_source, instruction_path, scope) in [
        (
            "openai",
            "gpt-6-astra",
            "copilot",
            ".github/copilot-instructions.md",
            "directory",
        ),
        (
            "anthropic",
            "claude-sonnet-5-5",
            "claude",
            "CLAUDE.md",
            "directory",
        ),
        (
            "google",
            "gemini-3.6-flash",
            "codex",
            "AGENTS.override.md",
            "directory",
        ),
        (
            "deepseek",
            "deepseek-v4-pro",
            "cursor",
            ".cursorrules",
            "directory",
        ),
        (
            "bigmodel",
            "glm-5.3",
            "codex",
            "AGENTS.override.md",
            "directory",
        ),
        ("zai", "glm-5.3", "codex", "AGENTS.override.md", "directory"),
        (
            "openai",
            "unregistered-model",
            "codex",
            "AGENTS.override.md",
            "directory",
        ),
        (
            "custom-openai",
            "gpt-6-astra",
            "codex",
            "AGENTS.override.md",
            "directory",
        ),
        (
            "meta",
            "muse-spark-1.3",
            "codex",
            "AGENTS.override.md",
            "directory",
        ),
        ("openai", "gpt-6-astra", "codex", ".codex/AGENTS.md", "user"),
        (
            "anthropic",
            "claude-sonnet-5-5",
            "claude",
            ".claude/CLAUDE.md",
            "user",
        ),
    ] {
        let model = ash_protocol::ModelRef::new(
            ash_protocol::ProviderId::new(provider).unwrap(),
            ash_protocol::ModelId::new(name).unwrap(),
        );
        let expected =
            ash_models_manager::ModelInstructionCatalog::built_in().resolve(Some(&model));
        let expected_body = match &expected {
            ash_protocol::ModelInstructionSelection::Specialized { instructions, .. } => {
                instructions.body.as_str()
            }
            ash_protocol::ModelInstructionSelection::Generic { .. } => {
                ash_prompts::AGENT_INSTRUCTIONS.body()
            }
        };
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        )));
        let (sender, receiver) = std::sync::mpsc::channel();
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join(instruction_path).parent().unwrap()).unwrap();
        std::fs::write(
            root.path().join(instruction_path),
            "Shared imported instruction for every worker.",
        )
        .unwrap();
        let server = crate::AppServer::new(
            threads.clone(),
            Arc::new(GuidanceModel(sender)),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap();
        // Defer only child scheduling so this test can inspect the durable spawn before running it.
        let service = MultiAgentToolService::new(
            server.multi_agent.clone(),
            threads.clone(),
            Arc::new(NoopTurnBackend),
            local_policy_revision(),
        )
        .with_model_instructions(server.model_instructions.clone());
        let mut server = server.with_tool_service(Arc::new(service), Arc::new(AllowCoordination));
        let user_root = tempfile::tempdir().unwrap();
        let home = Arc::new(ash_home::AshHome::new(
            ash_utils_absolute_path::AbsolutePathBuf::from_absolute(user_root.path()).unwrap(),
        ));
        server = server.with_home(home.clone());
        let authorization = ash_file_access::Grant::for_environment(
            ash_file_access::Dir::open_local(root.path()).unwrap(),
            ash_file_access::GrantSource::HostConfiguration,
            ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
        )
        .authorize(ash_file_access::Permission::LoadInstructions)
        .unwrap();
        let executor = {
            let mut runtime = server.environment_runtime_mut();
            let contributions = super::dir_contributions::DirContributions::discover(
                root.path(),
                runtime.dir_grants.clone(),
                Some(authorization),
                Some(home),
                super::agent_environment_source::RepositoryInspection::Allowed,
            )
            .await
            .unwrap();
            runtime._dir_contributions = Some(contributions.clone());
            runtime.turn_executor = runtime
                .turn_executor
                .clone()
                .with_harness_context_provider(contributions);
            runtime.turn_executor.clone()
        };
        server.turn_backend.install_executor(executor);
        server.model_catalog = Arc::new(SelectedModel(model.clone()));
        let mut connection = server.connection();
        let mut id = 0;
        let mut call = async |method: &str, params: Value| -> Value {
            id += 1;
            let response: Value = serde_json::from_str(
                &server
                    .handle_json(
                        &mut connection,
                        &json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params})
                            .to_string(),
                    )
                    .await,
            )
            .unwrap();
            assert!(response.get("error").is_none(), "{response}");
            response["result"].clone()
        };
        call(
            "initialize",
            json!({"clientInfo":{"name":"test", "version":"1"}, "capabilities":{}}),
        )
        .await;
        let created = call(
            "session/create",
            json!({"commandId":"initial-guidance-root", "title":"guided root", "access":"workspace", "executionTarget":null, "agent":{"type":"default"}}),
        ).await;
        let session = created["session"]["sessionId"].as_str().unwrap();
        let session_id = ash_protocol::SessionId::new(session).unwrap();
        server
            .environment_runtime
            .read()
            .unwrap()
            .dir_grants
            .add_dir(
                session_id.clone(),
                ash_file_access::Grant::for_session_tree(
                    session_id,
                    ash_file_access::Dir::open_local(root.path()).unwrap(),
                    ash_file_access::GrantSource::HostConfiguration,
                    ash_file_access::Permissions::new([
                        ash_file_access::Permission::BrowseFiles,
                        ash_file_access::Permission::ReadFiles,
                        ash_file_access::Permission::WriteFiles,
                        ash_file_access::Permission::LoadInstructions,
                    ]),
                ),
            )
            .unwrap();
        server
            .environment_runtime
            .read()
            .unwrap()
            .dir_grants
            .add_dir(
                ash_protocol::SessionId::new(session).unwrap(),
                ash_file_access::Grant::for_session_tree(
                    ash_protocol::SessionId::new(session).unwrap(),
                    ash_file_access::Dir::open_local(user_root.path()).unwrap(),
                    ash_file_access::GrantSource::HostConfiguration,
                    ash_file_access::Permissions::new([
                        ash_file_access::Permission::ReadFiles,
                        ash_file_access::Permission::BrowseFiles,
                        ash_file_access::Permission::WriteFiles,
                    ]),
                ),
            )
            .unwrap();
        let preview = call(
            "instructions/importPreview",
            json!({"scope":scope,"source":import_source,"directory":{"sessionId":session,"path":root.path()},"sources":[]}),
        ).await;
        let imported = call(
            "instructions/import",
            json!({"scope":scope,"source":import_source,"directory":{"sessionId":session,"path":root.path()},"sources":[],"digest":preview["digest"]}),
        ).await;
        assert_eq!(
            imported["items"][0]["status"], "imported",
            "{provider}/{name}: {imported}"
        );
        call(
            "session/request",
            json!({"commandId":"initial-guidance-turn", "sessionId":session, "request":{"type":"startTurn", "threadId":session, "expectedSequence":1, "input":[{"type":"text", "text":"start a worker"}]}}),
        ).await;
        let first = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
        let continued = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
        let parent_id = ThreadId::new(session).unwrap();
        let parent = threads.read_thread(&parent_id).await.unwrap();
        let delegation = parent.delegations.values().next().unwrap();
        let child_id = delegation.child_thread_id.as_ref().unwrap();
        let child = threads.read_thread(child_id).await.unwrap();
        assert!(child.agent_configuration().unwrap().role.is_none());
        assert_eq!(
            parent.turns[0]
                .instructions
                .as_ref()
                .unwrap()
                .model_guidance(),
            Some(&expected)
        );
        assert_eq!(
            child.turns[0]
                .instructions
                .as_ref()
                .unwrap()
                .model_guidance(),
            Some(&expected)
        );
        assert_eq!(child.turns[0].model, Some(model));
        server
            .turn_executor_snapshot()
            .start(child_id, &child.turns[0].turn_id)
            .await
            .unwrap();
        let worker = receiver.recv_timeout(Duration::from_secs(5)).unwrap();
        for (index, request) in [first, continued, worker].into_iter().enumerate() {
            if let Some(messages) = expected.messages() {
                let body = request.instructions.as_deref().unwrap();
                let (selected_role, other_role) = if index == 2 {
                    (
                        messages.subagent.as_ref().unwrap(),
                        messages.root.as_ref().unwrap(),
                    )
                } else {
                    (
                        messages.root.as_ref().unwrap(),
                        messages.subagent.as_ref().unwrap(),
                    )
                };
                assert_eq!(body.matches(selected_role.body.trim()).count(), 1);
                assert!(!body.contains(other_role.body.trim()));
                for (mode, asset) in &messages.task_commands {
                    assert_eq!(
                        body.matches(asset.body.trim()).count(),
                        usize::from(*mode == ash_protocol::TaskExecution::Agent)
                    );
                }
                for tool in &request.tools {
                    if let Some(asset) = messages.tools.get(&tool.name) {
                        assert_eq!(tool.description.matches(asset.body.as_str()).count(), 1);
                    }
                }
                for asset in messages.tools.values() {
                    assert!(
                        !body.contains(&asset.body),
                        "tool guidance belongs to available tool definitions"
                    );
                }
            }
            let context = serde_json::to_string(&request.input).unwrap();
            assert_eq!(
                context
                    .matches("Shared imported instruction for every worker.")
                    .count(),
                1,
                "{context}"
            );
            let body = request.instructions.unwrap();
            assert_eq!(body.matches(expected_body.trim()).count(), 1);
            let default_body = ash_prompts::AGENT_INSTRUCTIONS.body().trim();
            assert_eq!(
                body.matches(default_body).count(),
                expected_body.matches(default_body).count(),
                "{provider}/{name}: only the selected base belongs in the request"
            );
            assert_eq!(body.matches("## Tool permissions").count(), 1);
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while threads.read_thread(&parent_id).await.unwrap().turns[0].status
            != TurnStatus::Completed
            || threads.read_thread(&child_id).await.unwrap().turns[0].status
                != TurnStatus::Completed
        {
            assert!(Instant::now() < deadline, "guided turns must complete");
            std::thread::yield_now();
        }
    }
}

struct NoopTurnBackend;

#[async_trait::async_trait]
impl TurnExecutionBackend for NoopTurnBackend {
    async fn start(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        Ok(())
    }

    async fn resume(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        Ok(())
    }
}

struct BrowserModel;
impl ModelService for BrowserModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let output = if request
                .input
                .iter()
                .any(|item| matches!(item, InputItem::ToolResult(_)))
            {
                ResponseItem::Text("done".into())
            } else {
                ResponseItem::ToolCall(ToolCall {
                    id: ToolCallId::new("open-browser").unwrap(),
                    name: ToolName::new("browser_open").unwrap(),
                    arguments: json!({"url":"https://example.test/"}),
                })
            };
            Ok(ModelResponse {
                output: vec![output],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct ApproveBrowser;
impl core_api::ActionPolicyService for ApproveBrowser {
    fn revision(&self) -> String {
        local_policy_revision().as_str().to_owned()
    }
    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ash_action_policy::ExecutionDecision> {
        Box::pin(async move {
            assert_eq!(request.provenance().source_id(), "browser_open");
            if request.action().kind() == &ash_protocol::ActionKind::NetworkRequest
                && request.action().network_target().unwrap().host() != "static.example.test"
            {
                return Ok(ash_action_policy::ExecutionDecision::AskUser(
                    ash_action_policy::ApprovalRequest::new(
                        request.action().digest().clone(),
                        request.action().required_capabilities().clone(),
                        "Review the browser destination",
                    ),
                ));
            }
            Ok(ash_action_policy::ExecutionDecision::RunUnsandboxed {
                grant_id: ash_action_policy::GrantId::new("test-browser-approval"),
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rpc_turn_executes_browser_tool_only_on_its_originating_window() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let server = crate::AppServer::new(
        threads.clone(),
        Arc::new(BrowserModel),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let tools = Arc::new(crate::browser_tool::BrowserToolService::new(
        server.browser_host.clone(),
    ));
    let mut server = server.with_tool_service(tools, Arc::new(ApproveBrowser));
    server.model_catalog = Arc::new(SelectedModel(ash_protocol::ModelRef::new(
        ash_protocol::ProviderId::new("openai").unwrap(),
        ash_protocol::ModelId::new("gpt-6-astra").unwrap(),
    )));
    let next_id = std::cell::Cell::new(0);
    let call =
        async |connection: &mut super::ConnectionState, method: &str, params: Value| -> Value {
            next_id.set(next_id.get() + 1);
            let response: Value = serde_json::from_str(
            &server.handle_json(
                connection,
                &json!({"jsonrpc":"2.0","id":next_id.get(),"method":method,"params":params})
                    .to_string(),
            ).await,
        )
        .unwrap();
            assert!(response.get("error").is_none(), "{response}");
            response["result"].clone()
        };
    let mut first = server.connection();
    let mut second = server.connection();
    let mut web = server.connection();
    for connection in [&mut first, &mut second] {
        call(
            connection,
            "initialize",
            json!({"clientInfo":{"name":"desktop-test","version":"1"},"capabilities":{
                "browser":{"version":3,"observe":true,"input":true},
                "agentInteractions":{"version":1,"kinds":["approval"]}
            }}),
        )
        .await;
    }
    call(
        &mut web,
        "initialize",
        json!({"clientInfo":{"name":"web-test","version":"1"},"capabilities":{}}),
    )
    .await;
    for (index, connection) in [&mut second, &mut web].into_iter().enumerate() {
        let created = call(
            connection,
            "session/create",
            json!({"commandId":format!("browser-session-{index}"),"title":"Browser task","access":"workspace", "executionTarget":null,"agent":{"type":"default"}}),
        ).await;
        let session = created["session"]["sessionId"].as_str().unwrap();
        call(
            connection,
            "session/thread/subscribe",
            json!({"sessionId":session,"threadId":session,"afterSequence":0}),
        )
        .await;
        call(
            connection,
            "session/request",
            json!({"commandId":format!("browser-turn-{index}"),"sessionId":session,"request":{"type":"startTurn","threadId":session,"expectedSequence":1,"input":[{"type":"text","text":"open a page"}]}}),
        ).await;
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut created_page = false;
        let mut network_params = None;
        loop {
            for request in connection.outbound_notifications.drain() {
                if request["method"] == "browser/create" {
                    assert_eq!(index, 0, "a Web task must not borrow a desktop browser");
                    assert!(!created_page);
                    created_page = true;
                    let params = json!({
                        "networkToken": request["params"]["networkToken"],
                        "url": "https://example.test/script", "method": "GET"
                    });
                    assert!(
                        params["networkToken"]
                            .as_str()
                            .is_some_and(|token| !token.is_empty())
                    );
                    assert_eq!(
                        call(&mut first, "browser/network/authorize", params.clone()).await["allowed"],
                        false
                    );
                    // An incidental load cannot turn a website's request into a user interaction.
                    let mut subresource = params.clone();
                    subresource["subresource"] = json!(true);
                    assert_eq!(
                        call(connection, "browser/network/authorize", subresource).await["allowed"],
                        false
                    );
                    let mut script = params.clone();
                    script["subresource"] = json!(true);
                    script["url"] = json!("https://static.example.test/list.js");
                    assert_eq!(
                        call(connection, "browser/network/authorize", script.clone()).await["allowed"],
                        true
                    );
                    // The renderer must receive the live approval while browser/create
                    // and browser/network/authorize are both waiting on this connection.
                    let mut owner = connection.clone();
                    let listener = owner.outbound_notifications.listener();
                    let approval = async {
                        loop {
                            assert!(listener.wait().await);
                            if listener
                                .drain()
                                .iter()
                                .any(|event| event["method"] == "agent/request")
                            {
                                break;
                            }
                        }
                        let snapshot = threads
                            .read_thread(&ThreadId::new(session).unwrap())
                            .await
                            .unwrap();
                        let turn = &snapshot.turns[0];
                        let pending = turn.pending_interaction.as_ref().unwrap();
                        call(&mut owner, "session/request", json!({
                            "commandId":"allow-browser-destination","sessionId":session,
                            "request":{
                                "type":"resolveInteraction","threadId":session,
                                "expectedSequence":snapshot.sequence,"turnId":turn.turn_id,
                                "requestId":pending.request_id,
                                "response":{"type":"approval","response":{"decision":"approveOnce"}}
                            }
                        })).await;
                    };
                    let authorized = call(connection, "browser/network/authorize", params.clone());
                    let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
                        tokio::join!(authorized, approval)
                    })
                    .await
                    .expect("browser approval was held behind its own response");
                    assert_eq!(result["allowed"], true);
                    let policy = server.network_policy.clone();
                    policy.update(ash_http_client::NetworkAccess::Hosts(
                        ["example.test".to_owned()].into_iter().collect(),
                    ));
                    assert_eq!(
                        call(connection, "browser/network/authorize", script).await["allowed"],
                        false
                    );
                    let mut redirect = params.clone();
                    redirect["url"] = json!("https://redirect.test/");
                    assert_eq!(
                        call(connection, "browser/network/authorize", redirect).await["allowed"],
                        false
                    );
                    policy.update(ash_http_client::NetworkAccess::Hosts(Default::default()));
                    assert_eq!(
                        call(connection, "browser/network/authorize", params.clone()).await["allowed"],
                        false
                    );
                    policy.update(ash_http_client::NetworkAccess::Any);
                    network_params = Some(params);
                    assert!(server.client_host.handle_response(connection.connection_id, json!({"jsonrpc":"2.0","id":request["id"],"result":{"targetId":"browser_target_test"}})).unwrap());
                }
            }
            assert!(
                !first
                    .outbound_notifications
                    .drain()
                    .iter()
                    .any(|value| value["method"] == "browser/create")
            );
            let snapshot = threads
                .read_thread(&ThreadId::new(session).unwrap())
                .await
                .unwrap();
            let expected_status = if index == 0 {
                TurnStatus::Completed
            } else {
                TurnStatus::Failed
            };
            if snapshot.turns[0].status == expected_status {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "browser turn did not finish: {:?}",
                snapshot.turns[0].status
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(created_page, index == 0);
        if let Some(params) = network_params {
            assert_eq!(
                call(connection, "browser/network/authorize", params).await["allowed"],
                false
            );
        }
    }
    server.close_connection(first).await;
    server.close_connection(second).await;
    server.close_connection(web).await;
}

#[path = "directory_runtime_binding_tests.rs"]
mod directory_runtime_binding;

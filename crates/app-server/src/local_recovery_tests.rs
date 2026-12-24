use super::*;
use ash_core::RecordToolCallRequest;
use ash_core::StartGoalTurnRequest;
use ash_core::StartTurnRequest;
use ash_core::ThreadEventBatch;
use ash_core::ThreadStore;
use ash_protocol::ToolName;
use ash_protocol::TurnStatus;
use ash_protocol::UserInput;
use core_api::SequenceExpectation;
use core_api::StartThreadRequest;
use std::time::Instant;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automatic_model_routing_survives_restart_and_queued_delivery() {
    #[derive(Default)]
    struct RoutingModel(Mutex<Vec<String>>);
    impl OperationClient for RoutingModel {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                match sink {
                    Some(sink) => {
                        let body: serde_json::Value =
                            serde_json::from_slice(request.body()).unwrap();
                        self.0
                            .lock()
                            .unwrap()
                            .push(body["model"].as_str().unwrap().into());
                        sink.emit(b"data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"route-ok\"}]}]}}\n\n")?;
                        Ok(ClientResponse::new(200, vec![], vec![]))
                    }
                    None => {
                        assert_eq!(
                            request.url(),
                            "https://api.openai.com/v1/responses/input_tokens"
                        );
                        // The long user input alone exceeds Luna's configured context. Preflight
                        // must not count as a streaming invocation or affect the replay assertions.
                        let body: serde_json::Value =
                            serde_json::from_slice(request.body()).unwrap();
                        let long_input =
                            body["input"].to_string().contains(&"example ".repeat(100));
                        let count = if long_input { 28_000 } else { 1_200 };
                        Ok(ClientResponse::new(
                            200,
                            vec![],
                            serde_json::to_vec(&serde_json::json!({"input_tokens":count})).unwrap(),
                        ))
                    }
                }
            })
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let config_path = profile.path().join("config.toml");
    let write_config = |candidates: &str, limits: &str| {
        std::fs::write(
            &config_path,
            format!(
                "schemaVersion = {}
{candidates}
[agent.model]
provider = 'openai'
model = 'gpt-6-luna'
[connections.openai]
provider = 'openai'
connection = 'openai'
maxOutputTokens = 1024
{limits}",
                ash_config::CONFIG_FILE_SCHEMA_VERSION
            ),
        )
        .unwrap();
    };
    write_config(
        "[agent]\nautoModelCandidates = [\
         { provider = 'anthropic', model = 'claude-sonnet-5-5' },\
         { provider = 'openai', model = 'gpt-6-luna' },\
         { provider = 'openai', model = 'gpt-6.1-sol' }]",
        "[connections.openai.modelContext.gpt-6-luna]\ncontextWindow = 24000\n",
    );
    let runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
    runtime
        .secrets
        .set_storage_mode(ash_secrets::SecretStorageMode::File)
        .unwrap();
    ash_model_provider::ProviderCredentialService::new(
        ProviderConfigRegistry::builtin(),
        runtime.secrets.clone(),
    )
    .set_api_key(
        &ash_protocol::ModelConnectionId::new("openai").unwrap(),
        b"test-key".to_vec(),
    )
    .unwrap();
    drop(runtime);

    let client = Arc::new(RoutingModel::default());
    let open = async || {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_codex_home(profile.path().join("codex"))
                .with_model_operation_client(client.clone())
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let next_id = std::cell::Cell::new(0);
    let rpc = async |server: &AppServer, connection: &mut ConnectionState, method, params| {
        let id = next_id.get() + 1;
        next_id.set(id);
        let response = local_call(
            server,
            connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await;
        assert!(response.get("error").is_none(), "{method}: {response}");
        response["result"].clone()
    };
    let initialize = async |server: &AppServer| {
        let mut connection = server.connection();
        rpc(
            server,
            &mut connection,
            "initialize",
            serde_json::json!({
                "clientInfo":{"name":"routing-test","version":"1"},"capabilities":{}
            }),
        )
        .await;
        connection
    };
    let server = open().await;
    let mut connection = initialize(&server).await;
    let created = rpc(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({
            "commandId":"routing-create","title":"Routing fixture","access":"workspace","executionTarget":null
        }),
    ).await;
    let session = &created["session"]["sessionId"];
    let thread = &created["session"]["threads"][0]["threadId"];
    let read = async |server: &AppServer, connection: &mut ConnectionState| {
        rpc(
            server,
            connection,
            "session/thread/read",
            serde_json::json!({"sessionId":session,"threadId":thread}),
        )
        .await["thread"]
            .clone()
    };
    let completed = async |server: &AppServer, connection: &mut ConnectionState, index: usize| {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let snapshot = read(server, connection).await;
            let turn = &snapshot["turns"][index];
            assert_ne!(turn["status"], "failed", "{snapshot}");
            if turn["status"] == "completed" {
                return turn.clone();
            }
            assert!(Instant::now() < deadline, "{snapshot}");
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    let sequence = read(&server, &mut connection).await["sequence"].clone();
    let first_request = serde_json::json!({
        "commandId":"routing-first","sessionId":session,"request":{
            "type":"startTurn","threadId":thread,"expectedSequence":sequence,
            "modelRouting":"auto","input":[{"type":"text","text":"Short question"}]
        }
    });
    let first_receipt = rpc(
        &server,
        &mut connection,
        "session/request",
        first_request.clone(),
    )
    .await;
    let first = completed(&server, &mut connection, 0).await;
    assert_eq!(first["modelRouting"], "selected");
    assert_eq!(first["model"]["model"], "gpt-6-luna");
    let sequence = read(&server, &mut connection).await["sequence"].clone();
    rpc(
        &server,
        &mut connection,
        "session/request",
        serde_json::json!({
            "commandId":"routing-upgrade","sessionId":session,"request":{
                "type":"startTurn","threadId":thread,"expectedSequence":sequence,
                "modelRouting":"auto","input":[{"type":"text","text":"example ".repeat(14000)}]
            }
        }),
    )
    .await;
    let upgraded = completed(&server, &mut connection, 1).await;
    assert_eq!(upgraded["modelRouting"], "upgraded");
    assert_eq!(upgraded["model"]["model"], "gpt-6.1-sol");
    let queued: queue::QueuedMessage = serde_json::from_value(
        rpc(
            &server,
            &mut connection,
            "queue/enqueue",
            serde_json::json!({
                "commandId":"routing-queued","sessionId":session,"threadId":thread,
                "modelRouting":"auto","input":[{"type":"text","text":"Continue"}]
            }),
        )
        .await,
    )
    .unwrap();
    server.close_connection(connection).await;
    drop(server);

    write_config(
        "[agent]\nautoModelCandidates = [{ provider = 'openai', model = 'gpt-6-luna' }]",
        "",
    );
    let server = open().await;
    let mut connection = initialize(&server).await;
    let replay = rpc(
        &server,
        &mut connection,
        "session/request",
        first_request.clone(),
    )
    .await;
    assert_eq!(replay, first_receipt);
    let mut conflicting = first_request;
    conflicting["request"]
        .as_object_mut()
        .unwrap()
        .remove("modelRouting");
    let rejected = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1000,"method":"session/request","params":conflicting
        }),
    )
    .await;
    assert!(rejected.get("error").is_some(), "{rejected}");
    let stored = rpc(
        &server,
        &mut connection,
        "queue/list",
        serde_json::json!({
            "sessionId":session,"threadId":thread
        }),
    )
    .await;
    let stored: queue::QueuedMessage =
        serde_json::from_value(stored["messages"][0].clone()).unwrap();
    assert_eq!(stored, queued);
    assert!(matches!(
        server.deliver_queued_message(&stored).await.unwrap(),
        queue::Delivery::Started(_)
    ));
    let delivered = completed(&server, &mut connection, 2).await;
    assert_eq!(delivered["modelRouting"], "reused");
    assert_eq!(delivered["model"], upgraded["model"]);
    assert_eq!(
        *client.0.lock().unwrap(),
        ["gpt-6-luna", "gpt-6.1-sol", "gpt-6.1-sol"]
    );
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn legacy_goal_failure_does_not_block_startup_or_other_goal_recovery() {
    struct RecoveryModel(std::sync::atomic::AtomicUsize);
    impl OperationClient for RecoveryModel {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                match sink {
                    Some(sink) => {
                        assert_eq!(request.url(), "http://localhost:11434/v1/chat/completions");
                        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        sink.emit(b"data: {\"id\":\"recovered\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"recovered answer\"},\"finish_reason\":null}]}\n\ndata: {\"id\":\"recovered\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":1,\"completion_tokens\":1,\"total_tokens\":2}}\n\ndata: [DONE]\n\n")?;
                        Ok(ClientResponse::new(200, vec![], vec![]))
                    }
                    None => {
                        panic!("unexpected non-streaming request: {}", request.url());
                    }
                }
            })
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let mut provider = ModelProviderConfig::new(ProviderId::new("ollama").unwrap());
    provider.max_output_tokens = Some(2_048);
    provider.model_context.insert(
        ModelId::new("recovery-fixture").unwrap(),
        ModelContextConfig {
            context_window: Some(128_000),
            long_context: None,
            auto_compact_token_limit: None,
        },
    );
    runtime
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("recovery-model-config").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: provider.connection.clone(),
                config: provider,
            },
        })
        .unwrap();

    let initial = open_app_server(
        AppServerOptions::new(profile.path())
            .with_profile_runtime(runtime.clone())
            .with_codex_home(profile.path().join("codex"))
            .with_dir_root(directory.path())
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut created_threads = Vec::new();
    for name in ["first-recovered-goal", "second-recovered-goal"] {
        created_threads.push(
            initial
                .start_thread(StartThreadRequest {
                    access: ash_protocol::SessionAccess::Workspace,
                    agent_id: None,
                    agent: None,
                    command_id: CommandId::new(name).unwrap(),
                    title: name.into(),
                    branch_name: None,
                    worktree_start: None,
                    execution_target: None,
                })
                .await
                .unwrap(),
        );
    }
    // Use the production directory provisioning and place the broken task first in recovery.
    created_threads.sort_by(|left, right| left.thread_id.cmp(&right.thread_id));
    let mut recovered_turns = Vec::new();
    for (index, created) in created_threads.into_iter().enumerate() {
        let thread_id = created.thread_id;
        let legacy_advisor = (index == 0)
            .then(|| serde_json::from_value(serde_json::json!({"enabled":true})).unwrap());
        let source_store = Arc::new(ash_core::InMemoryThreadStore::default());
        source_store
            .append_batch(&ThreadEventBatch {
                history_index: None,
                history_prefixes: Vec::new(),
                batch_id: format!("copy-{thread_id}"),
                thread_id: thread_id.clone(),
                expected_sequence: 0,
                events: runtime.history.load(&thread_id).await.unwrap(),
                catalog: runtime
                    .threads
                    .thread_catalog_record(&thread_id)
                    .await
                    .unwrap(),
            })
            .await
            .unwrap();
        let source = ThreadController::with_store(source_store.clone());
        source
            .create_goal(&thread_id, "finish recovered work".into(), Some(1))
            .await
            .unwrap();
        let turn_id = source
            .start_goal_turn(
                &thread_id,
                StartGoalTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                    command_id: CommandId::new("recovered-goal-turn").unwrap(),
                    model: Some(ModelRef::new(
                        ProviderId::new("ollama").unwrap(),
                        ModelId::new("recovery-fixture").unwrap(),
                    )),
                    reasoning_effort: None,
                    policy_revision: "test".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                },
            )
            .await
            .unwrap()
            .unwrap()
            .turn_id;
        source
            .record_tool_call(
                &thread_id,
                &turn_id,
                RecordToolCallRequest {
                    tool_call_id: None,
                    name: ToolName::new("sleep").unwrap(),
                    arguments_json: r#"{"duration_ms":1}"#.into(),
                    binding: None,
                },
            )
            .await
            .unwrap();
        let mut events: Vec<_> = source_store
            .events()
            .into_iter()
            .filter(|event| event.sequence > created.sequence)
            .collect();
        // Seed the journal shape written before Goal admission froze inherited Advisors.
        for event in &mut events {
            if let ash_protocol::ThreadEvent::TurnAccepted { advisor, .. } = &mut event.event {
                *advisor = legacy_advisor.clone();
                let ash_protocol::ThreadCommand::StartTurn {
                    advisor: command_advisor,
                    ..
                } = &mut event.command.as_mut().unwrap().command
                else {
                    unreachable!();
                };
                *command_advisor = advisor.clone();
            }
        }
        runtime
            .history
            .append_batch(&ThreadEventBatch {
                history_index: None,
                history_prefixes: Vec::new(),
                batch_id: format!("seed-{thread_id}"),
                thread_id: thread_id.clone(),
                expected_sequence: created.sequence,
                events,
                catalog: source.thread_catalog_record(&thread_id).await.unwrap(),
            })
            .await
            .unwrap();
        recovered_turns.push((thread_id, turn_id));
    }
    drop(initial);
    drop(runtime);
    let client = Arc::new(RecoveryModel(std::sync::atomic::AtomicUsize::new(0)));
    let open = async || {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_codex_home(profile.path().join("codex"))
                .with_dir_root(directory.path())
                .with_model_operation_client(client.clone())
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .expect("one failed recovery must not block App Server startup")
    };
    let server = open().await;
    let mut connection = server.connection();
    let initialized = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":1, "method":"initialize",
            "params":{"clientInfo":{"name":"goal-recovery-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let (legacy_thread, legacy_turn) = &recovered_turns[0];
    let failed = server.threads().read_thread(legacy_thread).await.unwrap();
    assert_eq!(failed.turns[0].turn_id, *legacy_turn);
    assert_eq!(failed.turns[0].status, TurnStatus::Failed);
    assert_eq!(
        failed.turns[0].failure,
        Some(ash_protocol::StableTurnError::model_invocation_failed())
    );
    assert_eq!(
        failed.goal.unwrap().status,
        ash_protocol::ThreadGoalStatus::Blocked
    );
    let (healthy_thread, healthy_turn) = &recovered_turns[1];
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let healthy = server.threads().read_thread(healthy_thread).await.unwrap();
        assert_eq!(healthy.turns[0].turn_id, *healthy_turn);
        assert_ne!(
            healthy.turns[0].status,
            TurnStatus::Failed,
            "healthy recovery failed: {:?}",
            healthy.turns[0].failure
        );
        if healthy.turns[0].status == TurnStatus::Completed {
            assert_eq!(
                healthy.goal.unwrap().status,
                ash_protocol::ThreadGoalStatus::BudgetLimited
            );
            break;
        }
        assert!(
            Instant::now() < deadline,
            "healthy Goal did not recover: {:?}",
            healthy.turns[0].status
        );
        std::thread::sleep(Duration::from_millis(1));
    }
    server.close_connection(connection).await;
    drop(server);
    let restarted = open().await;
    let persisted = restarted
        .threads()
        .read_thread(legacy_thread)
        .await
        .unwrap();
    assert_eq!(persisted.sequence, failed.sequence);
    assert_eq!(persisted.turns[0].status, TurnStatus::Failed);
    assert_eq!(client.0.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_provider_migration_keeps_idle_history_lazy_across_directory_hosts() {
    let profile = tempfile::tempdir().unwrap();
    let cache = profile.path().join("cache/models");
    std::fs::create_dir_all(&cache).unwrap();
    for provider in ["glm", "bigmodel", "zai"] {
        std::fs::write(cache.join(format!("{provider}.json")), "{}").unwrap();
    }
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
    for index in 0..24 {
        let id = format!("idle-{index}");
        runtime
            .threads
            .create_thread(ash_core::CreateThreadRequest {
                execution_target: None,
                agent_id: ash_protocol::AgentId::new(format!("agent-{index}")).unwrap(),
                origin: Default::default(),
                agent: None,
                session_id: ash_protocol::SessionId::new(id.clone()).unwrap(),
                thread_id: ash_protocol::ThreadId::new(id).unwrap(),
                title: "Idle history".into(),
            })
            .await
            .unwrap();
    }
    drop(runtime);
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    assert!(runtime.threads.list_loaded_threads().unwrap().is_empty());
    for directory in [first_dir.path(), second_dir.path()] {
        let server = open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(runtime.clone())
                .with_dir_root(directory)
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap();
        assert!(server.threads().list_loaded_threads().unwrap().is_empty());
    }
    assert!(!cache.join("glm.json").exists());
    assert!(cache.join("bigmodel.json").exists());
    assert!(cache.join("zai.json").exists());
    // A shared profile can receive older history after its first Directory has opened.
    let id = ash_protocol::ThreadId::new("idle-0").unwrap();
    runtime
        .threads
        .configure_advisor(
            &id,
            CommandId::new("late-legacy-advisor").unwrap(),
            SequenceExpectation::Any,
            ash_protocol::AdvisorSelection::Model {
                config: ash_protocol::AdvisorConfig::new(ModelRef::new(
                    ProviderId::new("bigmodel-coding-plan").unwrap(),
                    ModelId::new("model").unwrap(),
                )),
            },
        )
        .await
        .unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_profile_runtime(runtime.clone())
            .with_dir_root(first_dir.path())
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let loaded = server.threads().list_loaded_threads().unwrap();
    assert_eq!(loaded.len(), 1);
    assert!(
        matches!(&loaded[0].advisor, ash_protocol::AdvisorSelection::Model { config }
        if config.model.as_ref().is_some_and(|model| model.provider.as_str() == "bigmodel"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn initial_directory_opens_before_recovered_tool_continuations_resume() {
    for user_config in [false, true] {
        let profile = tempfile::tempdir().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let options = || {
            let options = AppServerOptions::new(profile.path())
                .with_codex_home(profile.path().join("codex"))
                .without_built_in_skills();
            if user_config {
                options.with_user_config_dir_root(directory.path())
            } else {
                options.with_dir_root(directory.path())
            }
        };
        let server = open_app_server(options(), crate::TEST_ADAPTERS)
            .await
            .unwrap();
        let thread = server
            .start_thread(StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                agent_id: None,
                agent: None,
                command_id: CommandId::new("recovery-thread").unwrap(),
                title: "Interrupted process".into(),
                branch_name: None,
                worktree_start: None,
                execution_target: None,
            })
            .await
            .unwrap();
        let turn = server
            .threads()
            .start_turn(
                &thread.thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                    command_id: CommandId::new("recovery-turn").unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    policy_revision: "test".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input: vec![UserInput::Text {
                        text: "wait".into(),
                    }],
                },
            )
            .await
            .unwrap();
        server
            .threads()
            .record_tool_call(
                &thread.thread_id,
                &turn.turn_id,
                RecordToolCallRequest {
                    tool_call_id: None,
                    name: ToolName::new("sleep").unwrap(),
                    arguments_json: r#"{"duration_ms":30000}"#.into(),
                    binding: None,
                },
            )
            .await
            .unwrap();
        assert!(
            server
                .threads()
                .read_thread(&thread.thread_id)
                .await
                .unwrap()
                .has_resumable_tool_continuation(&turn.turn_id)
        );
        // A real directory change must still reject live work. Only startup installs
        // services before resuming the recovered, not-yet-running continuation.
        assert_eq!(
            server
                .switch_local_dir_root(directory.path().to_path_buf())
                .await
                .unwrap_err()
                .to_string(),
            "a Turn is still active in the current Directory"
        );
        drop(server);

        let recovered = open_app_server(options(), crate::TEST_ADAPTERS)
            .await
            .expect("recovered work must not block startup");
        let mut connection = recovered.connection();
        let initialized = local_call(
            &recovered,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":1, "method":"initialize",
                "params":{"clientInfo":{"name":"recovery-test","version":"1"},"capabilities":{}}
            }),
        )
        .await;
        assert!(initialized.get("result").is_some(), "{initialized}");
        let snapshot = recovered
            .threads()
            .read_thread(&thread.thread_id)
            .await
            .unwrap();
        assert_ne!(snapshot.turns[0].status, TurnStatus::Created);
        recovered.close_connection(connection).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unavailable_keyring_allows_local_model_turns_and_queue_restart() {
    struct LocalModel(std::sync::atomic::AtomicUsize);
    impl OperationClient for LocalModel {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                match sink {
                    Some(sink) => {
                        assert_eq!(request.url(), "http://localhost:11434/v1/chat/completions");
                        assert!(
                            !request.headers().iter().any(|header| {
                                header.name().eq_ignore_ascii_case("authorization")
                            })
                        );
                        self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        sink.emit(b"data: {\"id\":\"local\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"local-model-ok\"},\"finish_reason\":null}]}\n\ndata: {\"id\":\"local\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")?;
                        Ok(ClientResponse::new(200, vec![], vec![]))
                    }
                    None => {
                        panic!("unexpected non-streaming request: {}", request.url());
                    }
                }
            })
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let client = Arc::new(LocalModel(std::sync::atomic::AtomicUsize::new(0)));
    let profile_runtime = async || {
        let mut runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
        // Use the production encrypted store with a deterministic unavailable keyring.
        runtime.secrets = Arc::new(
            ash_secrets::ProfileSecretStore::open(
                profile.path().join("secrets"),
                Arc::new(ash_secrets::UnavailableSecretStore),
            )
            .unwrap(),
        );
        runtime
    };
    let runtime = profile_runtime().await;
    let mut provider = ModelProviderConfig::new(ProviderId::new("ollama").unwrap());
    provider.max_output_tokens = Some(2_048);
    provider.model_context.insert(
        ModelId::new("local-fixture").unwrap(),
        ModelContextConfig {
            context_window: Some(128_000),
            long_context: None,
            auto_compact_token_limit: None,
        },
    );
    let configured = runtime
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("local-model-config").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: provider.connection.clone(),
                config: provider,
            },
        })
        .unwrap();
    runtime
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("local-model-default").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                model: Patch::Value(ModelRef::new(
                    ProviderId::new("ollama").unwrap(),
                    ModelId::new("local-fixture").unwrap(),
                )),
                ..Default::default()
            }),
        })
        .unwrap();
    let open = async |runtime| {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(Arc::new(runtime))
                .with_codex_home(profile.path().join("codex"))
                .with_dir_root(directory.path())
                .with_model_operation_client(client.clone())
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let server = open(runtime).await;
    let mut connection = server.connection();
    let next_id = std::cell::Cell::new(1);
    let rpc = async |method: &str, params: serde_json::Value, connection: &mut ConnectionState| {
        let id = next_id.get();
        next_id.set(id + 1);
        let response = local_call(
            &server,
            connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await;
        assert!(response.get("error").is_none(), "{method}: {response}");
        response["result"].clone()
    };
    rpc(
        "initialize",
        serde_json::json!({"clientInfo":{"name":"keyring-recovery-test","version":"1"},"capabilities":{}}),
        &mut connection,
    ).await;
    assert_eq!(
        rpc("secrets/status", serde_json::json!({}), &mut connection).await,
        serde_json::json!({"status":"unavailable","mode":"encrypted"})
    );
    let created = rpc(
        "session/create",
        serde_json::json!({"commandId":"local-model-session","title":"Local model","access":"workspace", "executionTarget":null}),
        &mut connection,
    ).await;
    let session = created["session"]["sessionId"].as_str().unwrap();
    let thread = created["session"]["threads"][0]["threadId"]
        .as_str()
        .unwrap();
    let initial = rpc(
        "session/thread/read",
        serde_json::json!({"sessionId":session,"threadId":thread}),
        &mut connection,
    )
    .await;
    rpc(
        "session/request",
        serde_json::json!({"commandId":"local-model-turn","sessionId":session,"request":{
            "type":"startTurn","threadId":thread,"expectedSequence":initial["thread"]["sequence"],
            "input":[{"type":"text","text":"first local turn"}]
        }}),
        &mut connection,
    )
    .await;
    let thread_id = ash_protocol::ThreadId::new(thread).unwrap();
    let wait = async |server: &crate::AppServer, count: usize| {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let snapshot = server.threads().read_thread(&thread_id).await.unwrap();
            if snapshot.turns.len() == count
                && snapshot.turns[count - 1].status == TurnStatus::Completed
            {
                return;
            }
            assert!(
                !snapshot
                    .turns
                    .iter()
                    .any(|turn| turn.status == TurnStatus::Failed)
                    && std::time::Instant::now() < deadline,
                "local model did not complete: {snapshot:?}"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    wait(&server, 1).await;
    let message: queue::QueuedMessage = serde_json::from_value(rpc(
        "queue/enqueue",
        serde_json::json!({"commandId":"local-model-queued","sessionId":session,"threadId":thread,
            "input":[{"type":"text","text":"second local turn"}],
            "toolMode":"direct","approvalMode":ash_protocol::ApprovalMode::default()}),
        &mut connection,
    ).await)
    .unwrap();
    assert!(message.request.model.is_none());
    server.close_connection(connection).await;
    drop(server);

    let restarted = Arc::new(open(profile_runtime().await).await);
    let queue = restarted.start_queue().unwrap().unwrap();
    wait(&restarted, 2).await;
    assert_eq!(client.0.load(std::sync::atomic::Ordering::Relaxed), 2);
    assert_eq!(
        restarted
            .threads()
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns[1]
            .model,
        Some(ModelRef::new(
            ProviderId::new("ollama").unwrap(),
            ModelId::new("local-fixture").unwrap()
        ))
    );
    let mut connection = restarted.connection();
    let initialized = local_call(
        &restarted,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "clientInfo":{"name":"keyring-recovery-test","version":"1"},"capabilities":{}}}),
    )
    .await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let status = local_call(
        &restarted,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"secrets/status","params":{}}),
    )
    .await;
    assert_eq!(
        status["result"],
        serde_json::json!({"status":"unavailable","mode":"encrypted"})
    );
    restarted.close_connection(connection).await;
    drop(queue);
}

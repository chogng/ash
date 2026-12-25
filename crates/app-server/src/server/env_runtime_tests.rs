use super::*;
use crate::ConnectionState;
use crate::local::ProviderModelService;
use crate::local_tools::LocalToolComposition;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_async_utils::CancellationToken;
use ash_cloud_codebase::CloudCodebaseCapabilities;
use ash_cloud_codebase::CloudCodebaseDeletionSupport;
use ash_cloud_codebase::CloudCodebaseDestination;
use ash_cloud_codebase::CloudCodebaseGrant;
use ash_cloud_codebase::CloudCodebaseGrantId;
use ash_cloud_codebase::CloudCodebaseId;
use ash_cloud_codebase::CloudCodebaseProvider;
use ash_cloud_codebase::CloudCodebaseProviderError;
use ash_cloud_codebase::CloudCodebaseProviderId;
use ash_cloud_codebase::CloudCodebaseProviderRegistry;
use ash_cloud_codebase::CloudCodebasePublication;
use ash_cloud_codebase::CloudCodebasePublicationRequest;
use ash_cloud_codebase::CloudCodebaseSelection;
use ash_cloud_codebase::CloudCodebaseState;
use ash_config::ConfigCommandRequest;
use ash_config::ConfigRevision;
use ash_config::ConfigStore;
use ash_config::ToolSearchConfig;
use ash_config::ToolSearchModeConfig;
use ash_config::UserConfigCommand;
use ash_core::InMemoryThreadStore;
use ash_core::NoTools;
use ash_core::StartTurnRequest;
use ash_core::ThreadController;
use ash_core::TurnExecutionBackend;
use ash_file_access::GrantSource;
use ash_home::AshHome;
use ash_model_provider::EchoModel;
use ash_protocol::CommandId;
use ash_protocol::ModelId;
use ash_protocol::ModelRef;
use ash_protocol::ProviderId;
use ash_protocol::UserInput;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::SemanticModelError;
use ash_shell_command::RipgrepExecutable;
use ash_utils_absolute_path::AbsolutePathBuf;
use core_api::ActionPolicyService;
use core_api::CoreError;
use core_api::SequenceExpectation;
use core_api::StartThreadRequest;
use model_provider_info::ModelProviderConfig;
use std::num::NonZeroU64;
use std::path::Path;
use std::path::PathBuf;

use std::sync::atomic::AtomicBool;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workspace_worktrees_can_be_listed_without_managed_thread_directories() {
    let source = TestDir::new("workspace-worktree-source", "file.txt");
    let checkout = source.path.join(".git").join("review");
    for args in [
        vec!["init", "-b", "main"],
        vec!["add", "."],
        vec![
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-m",
            "Initial",
        ],
        vec![
            "worktree",
            "add",
            "--detach",
            checkout.to_str().unwrap(),
            "HEAD",
        ],
    ] {
        let output = std::process::Command::new("git")
            .args(args)
            .current_dir(&source.path)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    assert!(server.dir_services.is_none());
    let mut connection = server.product_host_connection();
    let mut call = async |id, method, params| -> serde_json::Value {
        serde_json::from_str(
            &server
                .handle_json(
                    &mut connection,
                    &serde_json::json!({
                        "jsonrpc": "2.0", "id": id, "method": method, "params": params,
                    })
                    .to_string(),
                )
                .await,
        )
        .unwrap()
    };
    call(
        1,
        "initialize",
        serde_json::json!({"clientInfo": {"name": "desktop", "version": "1"}, "capabilities": {"directoryGrantsHost": {"version": 1}}}),
    ).await;
    for (id, params) in [
        (2, serde_json::json!({})),
        (3, serde_json::json!({"folders": [], "includeStatus": true})),
    ] {
        let initial = call(id, "git/repositories", params).await;
        assert_eq!(initial["result"], serde_json::json!({"repositories": []}));
    }
    let bound = call(
        4,
        "env/dirs/set",
        serde_json::json!({"dirs": [{"id": "project", "path": source.path, "grant": {"type": "host", "permissions": ["readFiles", "inspectRepository"]}}]}),
    ).await;
    assert!(bound.get("error").is_none(), "{bound}");
    let repositories = call(5, "git/repositories", serde_json::json!({})).await;
    let repository_id = repositories["result"]["repositories"][0]["id"]
        .as_str()
        .expect("project repository");
    let inventory = call(
        6,
        "git/worktree/list",
        serde_json::json!({"repositoryId": repository_id}),
    )
    .await;
    assert!(inventory.get("error").is_none(), "{inventory}");
    let worktrees = inventory["result"]["worktrees"].as_array().unwrap();
    assert_eq!(worktrees.len(), 2);
    assert!(
        worktrees
            .iter()
            .all(|worktree| worktree["state"] == "ready")
    );
    assert_eq!(
        worktrees
            .iter()
            .filter(|worktree| worktree["current"] == true)
            .count(),
        1
    );
}
#[derive(Default)]
struct RequestRecordingModel {
    requests: Mutex<Vec<ash_protocol::ModelRequest>>,
}

impl core_api::ModelService for RequestRecordingModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.requests.lock().unwrap().push(request.clone());
            Ok(ash_protocol::ModelResponse {
                output: vec![ash_protocol::ResponseItem::Text("done".into())],
                usage: None,
                billing: None,
                stop_reason: ash_protocol::StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn empty_native_window_has_a_terminal_only_home_grant() {
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let server = server()
        .await
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(config))
        .await
        .unwrap();
    let terminals = server.terminal_service_for(None).await.unwrap();
    assert!(Arc::ptr_eq(
        &terminals,
        &server.terminal_service_for(None).await.unwrap()
    ));
    assert!(!terminals.profiles().is_empty());
    assert!(
        server
            .terminal_service_for(Some("missing-folder"))
            .await
            .is_err()
    );
    assert!(server.file_system_service_for(None).await.is_err());
    {
        let runtime = server.environment_runtime.read().unwrap();
        assert!(runtime.dirs.is_empty());
        assert!(runtime.selected_grant.is_none());
        let grant = runtime
            .execution
            .projectless_terminal_grant
            .as_ref()
            .unwrap();
        assert_eq!(
            grant.dir().canonical_path(),
            dunce::canonicalize(dirs::home_dir().unwrap()).unwrap()
        );
        assert_eq!(
            grant.permissions(),
            &Permissions::new([Permission::ExecuteCommands])
        );
    }
    let directory = tempfile::tempdir().unwrap();
    server
        .switch_local_dir_root(directory.path().into())
        .await
        .unwrap();
    assert!(
        server.terminal_service_for(None).await.is_err(),
        "a restricted project must not fall back to home"
    );
    assert!(
        terminals.environment(&["PATH".into()]).is_err(),
        "retiring the empty runtime revokes its host grant"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn empty_web_window_does_not_acquire_native_terminal_authority() {
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let server = server()
        .await
        .with_local_environment_host(None, DirGrantPolicy::WebSession(config))
        .await
        .unwrap();
    assert!(server.terminal_service_for(None).await.is_err());
    assert!(server.configured_terminal_services().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_cleanup_does_not_retain_the_disposed_environment_runtime() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_dir_root(directory.path()),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    assert!(server.dir_services.is_some());
    let runtime = Arc::downgrade(&server.environment_runtime);
    server.shutdown().await;
    drop(server);
    assert!(runtime.upgrade().is_none());
    directory.close().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn clearing_directories_keeps_home_instructions_in_model_requests() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("instructions")).unwrap();
    std::fs::write(
        root.path().join("instructions/user.md"),
        "---\nname: user\nload: global\n---\n\nKeep this user guidance.\n",
    )
    .unwrap();
    let home = Arc::new(AshHome::new(
        AbsolutePathBuf::from_absolute(root.path()).unwrap(),
    ));
    let model = Arc::new(RequestRecordingModel::default());
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let server = AppServer::new(threads, model.clone(), ash_app_server_diff::compute)
        .await
        .unwrap()
        .with_ephemeral_environment_state()
        .with_home(home)
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server.activate_local_dirs(Vec::new()).await.unwrap();
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-home-thread").unwrap(),
            title: "home".into(),
        })
        .await
        .unwrap();
    let turn = server
        .threads
        .start_turn(
            &thread.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("start-home-turn").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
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
        .unwrap();
    server
        .turn_executor_backend()
        .start(&thread.thread_id, &turn.turn_id)
        .await
        .unwrap();

    let deadline = Instant::now() + Duration::from_secs(3);
    let request = loop {
        if let Some(request) = model.requests.lock().unwrap().first().cloned() {
            break request;
        }
        assert!(Instant::now() < deadline, "model request was not captured");
        std::thread::yield_now();
    };
    let ash_protocol::InputItem::Message(message) = &request.input[0] else {
        panic!("home instructions must precede the durable user input");
    };
    assert!(matches!(
        &message.content[0],
        ash_protocol::ContentPart::Text(text) if text.contains("Keep this user guidance.")
    ));
}

struct PermissionBoundSemanticEmbedding;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn managed_thread_turn_uses_instructions_after_workspace_rebinding() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("ASH.md"), "Initial directory rules.").unwrap();
    let model = Arc::new(RequestRecordingModel::default());
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_agent_model_service(model.clone())
            .with_dir_root(directory.path()),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    assert!(server.dir_services.is_some());
    // Code binds its renderer workspace after composition adds the managed worktree
    // observer. The retired catalog must not remain captured by Turn dispatch.
    server
        .activate_local_dirs(vec![(
            "project".into(),
            ash_file_access::Grant::for_environment(
                Dir::open_local(directory.path()).unwrap(),
                GrantSource::HostConfiguration,
                Permissions::new([Permission::ReadFiles, Permission::LoadInstructions]),
            ),
        )])
        .await
        .unwrap();
    std::fs::write(
        directory.path().join("ASH.md"),
        "Reviewed imported directory rules.",
    )
    .unwrap();
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("rebound-instructions-thread").unwrap(),
            title: "Instructions after rebinding".into(),
        })
        .await
        .unwrap();
    let turn = server
        .threads
        .start_turn(
            &thread.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("rebound-instructions-turn").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "Follow the project rules.".into(),
                }],
            },
        )
        .await
        .unwrap();
    server
        .turn_backend
        .start(&thread.thread_id, &turn.turn_id)
        .await
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    let request = loop {
        if let Some(request) = model.requests.lock().unwrap().first().cloned() {
            break request;
        }
        assert!(Instant::now() < deadline, "model request was not captured");
        std::thread::yield_now();
    };
    let input = serde_json::to_string(&request.input).unwrap();
    assert!(
        input.contains("Reviewed imported directory rules."),
        "{input}"
    );
    assert!(!input.contains("Initial directory rules."));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn init_does_not_import_external_instructions_into_agent_input() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("CLAUDE.md"), "External-only guidance.").unwrap();
    let server = server().await;
    let grant = ash_file_access::Grant::for_environment(
        Dir::open_local(root.path()).unwrap(),
        GrantSource::HostConfiguration,
        ash_file_access::Permissions::new([ash_file_access::Permission::LoadInstructions]),
    );
    server.environment_runtime.write().unwrap().selected_grant = Some(grant);
    let mut input = vec![UserInput::Text {
        text: "/init workspace".into(),
    }];

    server
        .agent_processor()
        .turn_instruction_selection(&mut input, ash_protocol::CommandInterpretation::Product)
        .unwrap();

    assert!(!input.iter().any(|item| match item {
        UserInput::Text { text } => text.contains("External-only guidance."),
        UserInput::Context { content, .. } => content.contains("External-only guidance."),
        _ => false,
    }));
}

#[async_trait::async_trait]
impl EmbeddingInvoker for PermissionBoundSemanticEmbedding {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        EmbeddingResponse::new(
            request
                .inputs()
                .iter()
                .map(|_| EmbeddingVector::new(vec![1.0, 0.0]))
                .collect::<Result<Vec<_>, _>>()?,
        )
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unavailable_hybrid_tool_search_remains_gated_and_reports_status() {
    let tools = EnvironmentToolRuntime::new(
        Arc::new(UpdateBroker::default()),
        ToolSource::host(Arc::new(NoTools), Arc::new(RejectPolicy)).unwrap(),
        None,
        ToolSource::application(Arc::new(NoTools), Arc::new(RejectPolicy)).unwrap(),
        None,
        None,
        None,
        None,
        &ToolSearchConfig::default(),
        &Default::default(),
        None,
    )
    .await
    .unwrap();
    let before = tools.state.lock().unwrap().registry_generation;
    let provider = ProviderId::new("ollama").unwrap();
    let model = ModelRef::new(provider.clone(), ModelId::new("nomic-embed-text").unwrap());
    let config = ToolSearchConfig {
        mode: ToolSearchModeConfig::HybridEmbedding,
        embedding_model: Some(model.clone()),
    };
    let providers =
        std::collections::BTreeMap::from([(provider.clone(), ModelProviderConfig::new(provider))]);

    tools
        .reconcile_user_config(None, &config, &providers)
        .await
        .unwrap();

    assert!(tools.state.lock().unwrap().registry_generation > before);
    assert_eq!(
        tools.tool_search_status(),
        ToolSearchEmbeddingStatus::Unavailable {
            model: Some(model),
            reason: "this App Server host does not provide semantic model invocation".into(),
        }
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tool_catalog_follows_each_window_on_a_shared_host() {
    use serde_json::Value;
    use serde_json::json;

    let dir = TestDir::new("catalog-windows", "file.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();
    let connect =
        async |capabilities| {
            let mut connection = server.product_host_connection();
            let response: Value = serde_json::from_str(
            &server.handle_json(
                &mut connection,
                &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
                    "clientInfo":{"name":"ash-test","version":"1"},"capabilities":capabilities
                }})
                .to_string(),
            ).await,
        )
        .unwrap();
            assert!(response.get("result").is_some(), "{response}");
            connection
        };
    let browser = json!({"version":4,"observe":true,"input":true});
    let mut ide = connect(json!({"window":"ide","browser":browser})).await;
    let mut author = connect(json!({"window":"ide","browser":browser,
        "appTools":{"version":1,"agents":false,"desktop":true}}))
    .await;
    let mut agents = connect(json!({"window":"agentWindow","browser":browser,
        "appTools":{"version":1,"agents":true,"desktop":true}}))
    .await;
    let mut web = connect(json!({"window":"agentWindow",
        "appTools":{"version":1,"agents":true,"desktop":false}}))
    .await;
    let catalog =
        async |connection: &mut ConnectionState, id: u32, params: Value| {
            let response: Value = serde_json::from_str(
            &server.handle_json(
                connection,
                &json!({"jsonrpc":"2.0","id":id,"method":"agent/tools/read","params":params})
                    .to_string(),
            ).await,
        )
        .unwrap();
            let catalog = &response["result"];
            let names = catalog["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["name"].as_str().unwrap().to_owned())
                .collect::<BTreeSet<_>>();
            for group in ["toolSets", "sourceGroups"] {
                for set in catalog[group].as_array().unwrap() {
                    let members = set["tools"].as_array().unwrap();
                    assert!(!members.is_empty());
                    assert!(
                        members
                            .iter()
                            .all(|name| names.contains(name.as_str().unwrap()))
                    );
                }
            }
            names
        };
    let read =
        async |connection: &mut ConnectionState, id| catalog(connection, id, json!({})).await;
    let ordinary = catalog(&mut agents, 10, json!({"turn": {}})).await;
    assert!(!ordinary.contains("edit_bound_canvas") && !ordinary.contains("create_artifact"));
    let design = catalog(
        &mut agents,
        11,
        json!({"turn": {"artifact": {"type": "create", "kind": "design"}}}),
    )
    .await;
    assert!(design.contains("edit_bound_canvas") && design.contains("create_artifact"));
    assert!(!design.contains("edit_bound_sheet") && !design.contains("tool_search"));
    let bound = catalog(
        &mut agents,
        12,
        json!({"turn": {"artifact": {
            "type": "bound", "kind": "docs", "origin": "code", "bindingId": "doc-a"
        }}}),
    )
    .await;
    assert_eq!(
        bound,
        BTreeSet::from([
            "edit_bound_document".to_owned(),
            "read_bound_artifact".to_owned()
        ])
    );
    let shared = read(&mut ide, 2).await;
    let desktop = read(&mut agents, 2).await;
    let browser_window = read(&mut web, 2).await;
    let authoring = read(&mut author, 2).await;
    for name in [
        "ash_extension_create",
        "ash_extension_check",
        "ash_extension_run",
    ] {
        assert!(authoring.contains(name));
        assert!(
            !shared.contains(name) && !desktop.contains(name) && !browser_window.contains(name)
        );
    }
    assert!(!authoring.contains("check_app_update") && !authoring.contains("tasks_run"));
    assert!(shared.contains("list_threads") && shared.contains("browser_open"));
    for name in [
        "get_comparison_models",
        "edit_bound_canvas",
        "list_sidebar_sections",
        "tasks_list",
    ] {
        assert!(!shared.contains(name), "{name}");
        assert!(
            desktop.contains(name) && browser_window.contains(name),
            "{name}"
        );
    }
    assert!(desktop.contains("check_app_update"));
    assert!(!browser_window.contains("check_app_update"));
    assert!(!browser_window.contains("browser_open"));
    ide.outbound_notifications.drain();
    server
        .handle_json(
            &mut ide,
            &json!({"jsonrpc":"2.0","id":3,"method":"browser/configure",
        "params":{"enabled":false,"cdpEnabled":false}})
            .to_string(),
        )
        .await;
    assert!(
        ide.outbound_notifications
            .drain()
            .iter()
            .any(|event| event["method"] == "agent/tools/changed")
    );
    assert!(!read(&mut ide, 4).await.contains("browser_open"));
    assert!(read(&mut agents, 4).await.contains("browser_open"));
    for connection in [ide, agents, web] {
        server.close_connection(connection).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tool_catalog_notifications_follow_successful_installation_only() {
    let directory = TestDir::new("catalog-change", "file.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let host = server.local_environment_host.as_ref().unwrap();
    let queue = crate::server::notification_queue::NotificationQueue::default();
    server.updates.register(1, false, &queue);

    server
        .commit_full_environment_runtime(
            directory.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    queue.drain();
    host.tools.replace_host_available(true).unwrap();
    let events = queue.drain();
    assert!(
        events
            .iter()
            .any(|event| event["method"] == "agent/tools/changed")
    );
    assert!(
        host.tools
            .capabilities_snapshot()
            .0
            .iter()
            .any(|tool| tool.name == "browser_open")
    );

    host.tools.replace_host_available(true).unwrap();
    assert!(
        queue
            .drain()
            .iter()
            .all(|event| event["method"] != "agent/tools/changed"),
        "unchanged catalogs must not emit invalidations"
    );
    assert!(
        host.tools
            .replace(|_| Err(EnvironmentRuntimeError::Unavailable))
            .is_err()
    );
    assert!(
        queue
            .drain()
            .iter()
            .all(|event| event["method"] != "agent/tools/changed"),
        "rejected replacements must not invalidate the catalog"
    );

    host.tools.replace_host_available(false).unwrap();
    assert!(
        queue
            .drain()
            .iter()
            .any(|event| event["method"] == "agent/tools/changed")
    );
    assert!(
        !host
            .tools
            .capabilities_snapshot()
            .0
            .iter()
            .any(|tool| tool.name == "browser_open")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_runtime_replaces_directory_services_and_retains_connection_terminals() {
    let first = TestDir::new("first", "first.txt");
    let second = TestDir::new("second", "second.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let host = server.local_environment_host.as_ref().unwrap();

    server
        .commit_full_environment_runtime(
            first.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    let tool_names = host
        .tools
        .reloadable
        .tools()
        .definitions()
        .into_iter()
        .map(|definition| definition.name.to_string())
        .collect::<std::collections::BTreeSet<_>>();
    assert!(tool_names.contains(agent::SPAWN_AGENT_TOOL_NAME));
    assert!(tool_names.contains(agent::SEND_AGENT_MESSAGE_TOOL_NAME));
    assert!(tool_names.contains(agent::WAIT_AGENT_TOOL_NAME));
    assert!(!tool_names.contains("browser_open"));
    host.tools.replace_host_available(true).unwrap();
    assert!(
        host.tools
            .definitions()
            .iter()
            .any(|definition| definition.name.as_str() == "browser_open")
    );
    let Ok(first_file_system) = server.file_system_service_for(None).await else {
        panic!("first file system should be installed");
    };
    assert_eq!(
        first_file_system
            .read_file(Path::new("first.txt"), 1024)
            .unwrap(),
        b"first"
    );
    let Ok(first_search) = server.content_search_service_for(None).await else {
        panic!("first search service should be installed");
    };
    let Ok(first_terminals) = server.terminal_service().await else {
        panic!("first terminal service should be installed");
    };
    let Ok(first_git) = server.git_runtime_service() else {
        panic!("first Git runtime should be installed");
    };

    server
        .commit_full_environment_runtime(
            second.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    let Ok(second_file_system) = server.file_system_service_for(None).await else {
        panic!("second file system should be installed");
    };
    assert_eq!(
        second_file_system
            .read_file(Path::new("second.txt"), 1024)
            .unwrap(),
        b"second"
    );
    assert!(
        second_file_system
            .read_file(Path::new("first.txt"), 1024)
            .is_err()
    );
    let Ok(second_search) = server.content_search_service_for(None).await else {
        panic!("second search service should be installed");
    };
    let Ok(second_terminals) = server.terminal_service().await else {
        panic!("second terminal service should be installed");
    };
    let Ok(second_git) = server.git_runtime_service() else {
        panic!("second Git runtime should be installed");
    };

    assert!(!Arc::ptr_eq(&first_search, &second_search));
    assert_eq!(
        first_search.read(search::Owner::new(1), "retired-search", 0, 1),
        Err(search::JobError::Unavailable)
    );
    assert!(Arc::ptr_eq(&first_terminals, &second_terminals));
    assert!(!Arc::ptr_eq(&first_git, &second_git));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_env_host_rejects_an_unconfigured_state_mode() {
    let mut server = server().await;
    server.environment_state = EnvironmentStateMode::Unconfigured;

    let error = match server
        .with_local_environment_host(None, host_policy())
        .await
    {
        Ok(_) => panic!("unconfigured Directory state should be rejected"),
        Err(error) => error,
    };

    assert_eq!(
        error.to_string(),
        "local Directory host requires an explicit Directory state mode"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_dirs_set_routes_services_by_stable_folder_id() {
    let first = TestDir::new("multi-root-first", "first.txt");
    let second = TestDir::new("multi-root-second", "second.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    server
        .handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": {"name": "desktop", "version": "1"},
                    "capabilities": {"directoryGrantsHost": {"version": 1}}
                }
            })
            .to_string(),
        )
        .await;

    let response: serde_json::Value = serde_json::from_str(
        &server.handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "env/dirs/set",
                "params": {"dirs": [
                    {"id": "z-first", "path": first.path, "grant": {"type": "host", "permissions": ["readFiles", "writeFiles", "executeCommands", "watchFiles", "browseFiles", "searchFiles", "loadInstructions", "loadConfig", "discoverSkills", "discoverMcp", "useLanguageServices", "discoverHooks", "discoverPlugins", "inspectRepository", "mutateRepository"]}},
                    {"id": "a-second", "path": second.path, "grant": {"type": "host", "permissions": ["readFiles", "writeFiles", "executeCommands", "watchFiles", "browseFiles", "searchFiles", "loadInstructions", "loadConfig", "discoverSkills", "discoverMcp", "useLanguageServices", "discoverHooks", "discoverPlugins", "inspectRepository", "mutateRepository"]}}
                ]}
            })
            .to_string(),
        ).await,
    )
    .unwrap();

    assert_eq!(response["result"]["dirs"][0]["id"], "a-second");
    assert_eq!(response["result"]["dirs"][1]["id"], "z-first");
    let Ok(first_files) = server.file_system_service_for(Some("z-first")).await else {
        panic!("first folder file service should be available");
    };
    let Ok(second_files) = server.file_system_service_for(Some("a-second")).await else {
        panic!("second folder file service should be available");
    };
    assert_eq!(
        first_files.read_file(Path::new("first.txt"), 1024).unwrap(),
        b"multi-root-first"
    );
    assert_eq!(
        second_files
            .read_file(Path::new("second.txt"), 1024)
            .unwrap(),
        b"multi-root-second"
    );
    assert!(
        server
            .file_system_service_for(Some("missing"))
            .await
            .is_err()
    );
    let Ok(first_terminal) = server.terminal_service_for(Some("z-first")).await else {
        panic!("first folder terminal service should be available");
    };
    let Ok(second_terminal) = server.terminal_service_for(Some("a-second")).await else {
        panic!("second folder terminal service should be available");
    };
    assert!(!Arc::ptr_eq(&first_terminal, &second_terminal));
    // The caller's first root owns default services even when its ID sorts last.
    assert!(Arc::ptr_eq(
        &first_terminal,
        &server.terminal_service_for(None).await.unwrap()
    ));
    assert!(Arc::ptr_eq(
        &server
            .debug_adapter_service_for(Some("z-first"))
            .await
            .unwrap(),
        &server.debug_adapter_service_for(None).await.unwrap()
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn non_selected_directory_grant_revocation_invalidates_cached_services() {
    let first = TestDir::new("grant-selected", "first.txt");
    let second = TestDir::new("grant-secondary", "second.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let secondary = Grant::for_environment(
        second.root(),
        GrantSource::ExplicitUser,
        host_directory_capabilities(),
    );
    server
        .activate_local_dirs(vec![
            ("first".into(), first.authorization()),
            ("second".into(), secondary.clone()),
        ])
        .await
        .unwrap();
    let files = server
        .file_system_service_for(Some("second"))
        .await
        .unwrap();
    let selected = server.file_system_service_for(Some("first")).await.unwrap();
    assert!(files.read_file(Path::new("second.txt"), 1024).is_ok());
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_user_directory_grants(&ash_config::ResolvedConfig::default())
        .await
        .unwrap();
    assert!(!secondary.is_active());
    assert!(files.read_file(Path::new("second.txt"), 1024).is_err());
    let readonly = server
        .file_system_service_for(Some("second"))
        .await
        .unwrap();
    assert_eq!(
        readonly.read_file(Path::new("second.txt"), 1024).unwrap(),
        std::fs::read(second.path.join("second.txt")).unwrap()
    );
    assert!(
        readonly
            .write_file(Path::new("denied.txt"), b"no", 1024)
            .is_err()
    );
    assert!(server.terminal_service_for(Some("second")).await.is_err());
    assert!(Arc::ptr_eq(
        &selected,
        &server.file_system_service_for(Some("first")).await.unwrap()
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_revocation_does_not_require_restarting_a_watch_on_a_removed_root() {
    let first = TestDir::new("revocation-primary", "first.txt");
    let second = TestDir::new("revocation-removed", "second.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let secondary = Grant::for_environment(
        second.root(),
        GrantSource::ExplicitUser,
        Permissions::new([
            Permission::ReadFiles,
            Permission::WriteFiles,
            Permission::BrowseFiles,
            Permission::WatchFiles,
        ]),
    );
    server
        .activate_local_dirs(vec![
            ("first".into(), first.authorization()),
            ("second".into(), secondary.clone()),
        ])
        .await
        .unwrap();
    let selected = server.file_system_service_for(Some("first")).await.unwrap();
    // Windows pins the opened root against deletion; revocation must still release its
    // consumers without restarting the retained primary directory's services.
    #[cfg(not(windows))]
    std::fs::remove_dir_all(&second.path).unwrap();
    #[cfg(windows)]
    assert!(std::fs::remove_dir_all(&second.path).is_err());
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_user_directory_grants(&ash_config::ResolvedConfig::default())
        .await
        .unwrap();
    assert!(!secondary.is_active());
    assert!(server.file_system_service_for(Some("second")).await.is_ok());
    assert!(Arc::ptr_eq(
        &selected,
        &server.file_system_service_for(Some("first")).await.unwrap()
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_dirs_set_preserves_retained_terminals_when_other_roots_change() {
    let first = TestDir::new("roots-retain-first", "first.txt");
    let second = TestDir::new("roots-retain-second", "second.txt");
    let third = TestDir::new("roots-retain-third", "third.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .activate_local_dirs(vec![
            ("first".into(), first.authorization()),
            ("second".into(), second.authorization()),
        ])
        .await
        .unwrap();
    let terminals = server.terminal_service_for(Some("second")).await.unwrap();
    let files = server
        .file_system_service_for(Some("second"))
        .await
        .unwrap();
    server
        .activate_local_dirs(vec![
            ("first".into(), first.authorization()),
            ("second".into(), second.authorization()),
            ("third".into(), third.authorization()),
        ])
        .await
        .unwrap();
    assert!(Arc::ptr_eq(
        &terminals,
        &server.terminal_service_for(Some("second")).await.unwrap()
    ));
    server
        .activate_local_dirs(vec![("second".into(), second.authorization())])
        .await
        .unwrap();
    assert!(Arc::ptr_eq(
        &terminals,
        &server.terminal_service_for(Some("second")).await.unwrap()
    ));
    assert!(Arc::ptr_eq(
        &files,
        &server
            .file_system_service_for(Some("second"))
            .await
            .unwrap()
    ));
    assert!(server.terminal_service_for(Some("first")).await.is_err());
    assert!(server.file_system_service_for(Some("third")).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_dirs_set_keeps_retained_directory_routes_available_during_primary_switch() {
    let first = TestDir::new("routes-first", "first.txt");
    let second = TestDir::new("routes-second", "second.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .activate_local_dirs(vec![
            ("first".into(), first.authorization()),
            ("second".into(), second.authorization()),
        ])
        .await
        .unwrap();
    let files = server
        .file_system_service_for(Some("second"))
        .await
        .unwrap();
    let search = server
        .content_search_service_for(Some("second"))
        .await
        .unwrap();
    let terminals = server.terminal_service_for(Some("second")).await.unwrap();
    let debug = server
        .debug_adapter_service_for(Some("second"))
        .await
        .unwrap();
    let finished = AtomicBool::new(false);
    let ready = tokio::sync::Notify::new();
    {
        let reader = async {
            let mut samples = 0;
            loop {
                let resolved = server
                    .resolve_file_path(&second.path.join("second.txt"))
                    .await
                    .map_err(|error| format!("retained path route: {error:?}"))?;
                assert_eq!(resolved.root, second.path);
                assert!(
                    matches!(resolved.target, FsDirectoryTarget::Environment { dir_id } if dir_id == "second")
                );
                let next_files = server
                    .file_system_service_for(Some("second"))
                    .await
                    .map_err(|error| format!("retained file route: {error:?}"))?;
                let next_search = server
                    .content_search_service_for(Some("second"))
                    .await
                    .map_err(|error| format!("retained search route: {error:?}"))?;
                let next_terminals = server
                    .terminal_service_for(Some("second"))
                    .await
                    .map_err(|error| format!("retained terminal route: {error:?}"))?;
                let next_debug = server
                    .debug_adapter_service_for(Some("second"))
                    .await
                    .map_err(|error| format!("retained debug route: {error:?}"))?;
                assert!(Arc::ptr_eq(&files, &next_files));
                assert!(Arc::ptr_eq(&search, &next_search));
                assert!(Arc::ptr_eq(&terminals, &next_terminals));
                assert!(Arc::ptr_eq(&debug, &next_debug));
                if samples == 0 {
                    ready.notify_one();
                }
                samples += 1;
                if finished.load(Ordering::Acquire) {
                    return Ok::<usize, String>(samples);
                }
                tokio::task::yield_now().await;
            }
        };
        let change = async {
            tokio::time::timeout(Duration::from_secs(10), ready.notified())
                .await
                .unwrap();
            let result = server
                .activate_local_dirs(vec![("second".into(), second.authorization())])
                .await;
            finished.store(true, Ordering::Release);
            result.unwrap();
        };
        let (samples, ()) = tokio::join!(reader, change);
        assert!(samples.unwrap() > 0);
    };
    assert!(server.terminal_service_for(Some("first")).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_dirs_set_preparation_failure_keeps_the_old_execution_root_and_services() {
    let first = TestDir::new("roots-fail-first", "first.txt");
    let second = TestDir::new("roots-fail-second", "second.txt");
    let missing = TestDir::new("roots-fail-missing", "third.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .activate_local_dirs(vec![
            ("first".into(), first.authorization()),
            ("second".into(), second.authorization()),
        ])
        .await
        .unwrap();
    let first_terminals = server.terminal_service_for(Some("first")).await.unwrap();
    let second_terminals = server.terminal_service_for(Some("second")).await.unwrap();
    let missing_grant = missing.authorization();
    missing_grant.revoke();
    let update = server.activate_local_dirs(vec![
        ("second".into(), second.authorization()),
        ("missing".into(), missing_grant),
    ]);
    assert!(update.await.is_err());
    let runtime = server.environment_runtime.read().unwrap();
    assert_eq!(runtime.primary_dir_id.as_deref(), Some("first"));
    assert_eq!(
        runtime
            .selected_grant
            .as_ref()
            .unwrap()
            .dir()
            .canonical_path(),
        first.path
    );
    assert!(runtime.selected_grant.as_ref().unwrap().is_active());
    drop(runtime);
    assert!(Arc::ptr_eq(
        &first_terminals,
        &server.terminal_service_for(Some("first")).await.unwrap()
    ));
    assert!(Arc::ptr_eq(
        &second_terminals,
        &server.terminal_service_for(Some("second")).await.unwrap()
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dirs_are_session_scoped_and_removable() {
    let primary = TestDir::new("add-dir-primary", "primary.txt");
    let session_dir = TestDir::new("add-dir-extra", "extra.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let host = server.local_environment_host.as_ref().unwrap();
    server
        .commit_full_environment_runtime(
            primary.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    let first = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-add-dir-session").unwrap(),
            title: "first".into(),
        })
        .await
        .unwrap();
    let second = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-other-add-dir-session").unwrap(),
            title: "second".into(),
        })
        .await
        .unwrap();

    let (path, mutation, directories) = server
        .add_session_dir(
            &first.session_id,
            session_dir.path.clone(),
            host_directory_capabilities(),
        )
        .await
        .unwrap();

    assert_eq!(path, session_dir.root().canonical_path());
    assert_eq!(mutation, Mutation::AddedDir);
    assert_eq!(directories.revision, 1);
    assert_eq!(directories.dirs.len(), 1);
    assert_eq!(
        directories.dirs[0].path,
        session_dir.root().canonical_path()
    );
    assert_eq!(
        server
            .list_session_dirs(&second.session_id)
            .await
            .unwrap()
            .dirs
            .len(),
        0
    );
    let (mutation, directories) = server
        .remove_session_dir(&first.session_id, &session_dir.path.canonicalize().unwrap())
        .await
        .unwrap();
    assert_eq!(mutation, Mutation::RemovedDir);
    assert!(directories.dirs.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cwd_directory_can_be_added_explicitly() {
    let primary = TestDir::new("add-dir-duplicate-primary", "primary.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let host = server.local_environment_host.as_ref().unwrap();
    server
        .commit_full_environment_runtime(
            primary.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    let session = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-primary-add-dir-session").unwrap(),
            title: "session".into(),
        })
        .await
        .unwrap();

    let (path, mutation, snapshot) = server
        .add_session_dir(
            &session.session_id,
            primary.path.clone(),
            host_directory_capabilities(),
        )
        .await
        .unwrap();

    assert_eq!(path, primary.root().canonical_path());
    assert_eq!(mutation, Mutation::AddedDir);
    assert_eq!(snapshot.dirs[0].path, primary.root().canonical_path());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dir_mutation_requires_a_directory_grants_host_connection() {
    let primary = TestDir::new("add-dir-capability-primary", "primary.txt");
    let session_dir = TestDir::new("add-dir-capability-extra", "extra.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let host = server.local_environment_host.as_ref().unwrap();
    server
        .commit_full_environment_runtime(
            primary.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    let session = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-capability-add-dir-session").unwrap(),
            title: "session".into(),
        })
        .await
        .unwrap();
    let mut connection = server.connection();
    server
        .handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": {"name": "renderer", "version": "1"},
                    "capabilities": {}
                }
            })
            .to_string(),
        )
        .await;

    let response: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "session/dirs/add",
                    "params": {
                        "sessionId": session.session_id,
                        "path": session_dir.path,
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();

    assert_eq!(response["error"]["message"], "PermissionRequired");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_discovery_uses_session_grants_and_keeps_the_workspace_catalog() {
    let workspace = TestDir::new("git-workspace", "fixture.txt");
    let session_dir = TestDir::new("git-session", "fixture.txt");
    for (dir, branch) in [(&workspace, "workspace"), (&session_dir, "session")] {
        let output = std::process::Command::new("git")
            .args(["init", "-b", branch])
            .current_dir(&dir.path)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let initialize = async |connection: &mut ConnectionState| {
        crate::tests::call(
            &server,
            connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":1,"method":"initialize","params":{
                    "clientInfo":{"name":"fixture","version":"1"},
                    "capabilities":{"directoryGrantsHost":{"version":1}}
                }
            }),
        )
        .await
    };
    let mut connection = server.product_host_connection();
    assert!(initialize(&mut connection).await.get("error").is_none());
    let call = async |connection: &mut ConnectionState, id, method, params| {
        crate::tests::call(
            &server,
            connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":id,"method":method,"params":params
            }),
        )
        .await
    };
    let bound = call(
        &mut connection,
        2,
        "env/dirs/set",
        serde_json::json!({
            "dirs":[{"id":"workspace","path":workspace.path,"grant":{"type":"host","permissions":["readFiles","inspectRepository"]}}]
        }),
    ).await;
    assert!(bound.get("error").is_none(), "{bound}");
    let session = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("git-discovery-session").unwrap(),
            title: "fixture".into(),
        })
        .await
        .unwrap();
    let added = call(
        &mut connection,
        3,
        "session/dirs/add",
        serde_json::json!({
            "sessionId":session.session_id,"path":session_dir.path,"permissions":["readFiles","inspectRepository"]
        }),
    ).await;
    assert!(added.get("error").is_none(), "{added}");
    let encode = |value: &str| -> String {
        url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
    };
    let folder_id = format!(
        "session:{}:{}",
        encode(session.session_id.as_str()),
        encode(session_dir.path.to_str().unwrap())
    );
    let scoped = call(
        &mut connection,
        4,
        "git/repositories",
        serde_json::json!({"folders":[{
            "dirId":folder_id,"maxDepth":0,"ignoredFolders":[],"scanRepositories":[],
            "detectSubmodules":false,"submoduleLimit":0,"detectWorktrees":false,"worktreeLimit":0
        }]}),
    )
    .await;
    let repository = &scoped["result"]["repositories"][0];
    assert_eq!(repository["dirId"], folder_id, "{scoped}");
    let repository_id = repository["id"].as_str().unwrap();
    let status = call(
        &mut connection,
        5,
        "git/status",
        serde_json::json!({"repositoryId":repository_id}),
    )
    .await;
    assert_eq!(status["result"]["head"]["name"], "session", "{status}");
    let denied = call(
        &mut connection,
        6,
        "git/stage",
        serde_json::json!({
            "repositoryId":repository_id,"paths":["fixture.txt"]
        }),
    )
    .await;
    assert_eq!(denied["error"]["message"], "PermissionRequired", "{denied}");

    let mut other = server.product_host_connection();
    assert!(initialize(&mut other).await.get("error").is_none());
    let denied = call(
        &mut other,
        2,
        "git/status",
        serde_json::json!({"repositoryId":repository_id}),
    )
    .await;
    assert_eq!(
        denied["error"]["message"], "GitRepositoryNotFound",
        "{denied}"
    );
    let global = call(
        &mut connection,
        7,
        "git/repositories",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(
        global["result"]["repositories"][0]["dirId"], "workspace",
        "{global}"
    );
    let status = call(
        &mut connection,
        8,
        "git/status",
        serde_json::json!({"repositoryId":repository_id}),
    )
    .await;
    assert_eq!(status["result"]["head"]["name"], "session", "{status}");

    let reset = call(
        &mut connection,
        9,
        "git/repositories",
        serde_json::json!({"folders":[]}),
    )
    .await;
    assert_eq!(
        reset["result"]["repositories"],
        serde_json::json!([]),
        "{reset}"
    );
    let denied = call(
        &mut connection,
        10,
        "git/status",
        serde_json::json!({"repositoryId":repository_id}),
    )
    .await;
    assert_eq!(
        denied["error"]["message"], "GitRepositoryNotFound",
        "{denied}"
    );
    server.close_connection(other).await;
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn projectless_session_terminal_uses_its_grant_without_enabling_an_unscoped_terminal() {
    let dir = TestDir::new("projectless-session-terminal", "fixture.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .activate_and_warm_dir_runtime(
            Grant::for_environment(
                dir.root(),
                GrantSource::HostConfiguration,
                Permissions::new([
                    Permission::ReadFiles,
                    Permission::BrowseFiles,
                    Permission::InspectRepository,
                    Permission::WatchFiles,
                    Permission::SearchFiles,
                ]),
            ),
            server.local_environment_host.as_ref().unwrap(),
        )
        .await
        .unwrap();
    let session = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("projectless-terminal-session").unwrap(),
            title: "fixture".into(),
        })
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    server.handle_json(&mut connection, &serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "clientInfo":{"name":"fixture","version":"1"},"capabilities":{"directoryGrantsHost":{"version":1}}
    }}).to_string()).await;
    let granted: serde_json::Value = serde_json::from_str(&server.handle_json(&mut connection, &serde_json::json!({
        "jsonrpc":"2.0","id":2,"method":"session/dirs/add","params":{
            "sessionId":session.session_id,"path":dir.path,"permissions":["readFiles","executeCommands"]
        }
    }).to_string()).await).unwrap();
    assert!(granted.get("error").is_none(), "{granted}");
    let encoded_session: String =
        url::form_urlencoded::byte_serialize(session.session_id.as_str().as_bytes()).collect();
    let requested_path = dir.path.canonicalize().unwrap();
    let encoded_path: String =
        url::form_urlencoded::byte_serialize(requested_path.to_str().unwrap().as_bytes()).collect();
    let scope = format!("session:{encoded_session}:{encoded_path}");
    let profiles: serde_json::Value = serde_json::from_str(
        &server.handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc":"2.0","id":30,"method":"terminal/profile/list","params":{"dirId":scope}
            })
            .to_string(),
        ).await,
    )
    .unwrap();
    assert!(
        profiles["result"]["profiles"]
            .as_array()
            .is_some_and(|profiles| !profiles.is_empty()),
        "{profiles}"
    );
    let canonical = dunce::canonicalize(&dir.path).unwrap();
    #[cfg(windows)]
    assert_ne!(
        requested_path, canonical,
        "exercise verbatim and ordinary spellings"
    );
    let sibling = TestDir::new("projectless-terminal-ungranted", "fixture.txt");
    let read_only = TestDir::new("projectless-terminal-read-only", "fixture.txt");
    let read_grant: serde_json::Value = serde_json::from_str(
        &server.handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc":"2.0","id":6,"method":"session/dirs/add","params":{
                    "sessionId":session.session_id,"path":read_only.path,"permissions":["readFiles"]
                }
            })
            .to_string(),
        ).await,
    )
    .unwrap();
    assert!(read_grant.get("error").is_none(), "{read_grant}");
    for (id, path, permitted) in [
        (32, canonical.as_path(), true),
        (33, sibling.path.as_path(), false),
        (34, read_only.path.as_path(), false),
    ] {
        let encoded: String =
            url::form_urlencoded::byte_serialize(path.to_str().unwrap().as_bytes()).collect();
        let scoped: serde_json::Value = serde_json::from_str(
            &server
                .handle_json(
                    &mut connection,
                    &serde_json::json!({
                        "jsonrpc":"2.0","id":id,"method":"terminal/profile/list","params":{
                            "dirId":format!("session:{encoded_session}:{encoded}")
                        }
                    })
                    .to_string(),
                )
                .await,
        )
        .unwrap();
        if permitted {
            assert!(
                scoped["result"]["profiles"]
                    .as_array()
                    .is_some_and(|profiles| !profiles.is_empty()),
                "{scoped}"
            );
        } else {
            assert_eq!(scoped["error"]["message"], "TerminalOperationFailed");
        }
    }
    let unscoped_profiles: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc":"2.0","id":31,"method":"terminal/profile/list","params":{}
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(unscoped_profiles["error"]["message"], "TerminalUnavailable");
    let created: serde_json::Value = serde_json::from_str(&server.handle_json(&mut connection, &serde_json::json!({
        "jsonrpc":"2.0","id":3,"method":"terminal/create","params":{
            "dirId":scope,"rows":24,"cols":80,"profile":{"type":"default"},"lifecycle":{"type":"connectionOwned"}
        }
    }).to_string()).await).unwrap();
    assert!(created.get("error").is_none(), "{created}");
    assert_eq!(
        created["result"]["ready"]["cwd"],
        dunce::canonicalize(&dir.path).unwrap().to_str().unwrap()
    );
    let terminal_id = created["result"]["terminalId"].as_str().unwrap();
    let unscoped: serde_json::Value = serde_json::from_str(&server.handle_json(&mut connection, &serde_json::json!({
        "jsonrpc":"2.0","id":4,"method":"terminal/create","params":{
            "rows":24,"cols":80,"profile":{"type":"default"},"lifecycle":{"type":"connectionOwned"}
        }
    }).to_string()).await).unwrap();
    assert_eq!(unscoped["error"]["message"], "TerminalUnavailable");
    let closed: serde_json::Value = serde_json::from_str(&server.handle_json(&mut connection, &serde_json::json!({
        "jsonrpc":"2.0","id":5,"method":"terminal/close","params":{"dirId":scope,"terminalId":terminal_id}
    }).to_string()).await).unwrap();
    assert!(closed.get("error").is_none(), "{closed}");
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_hook_enablement_requires_write_access_and_the_displayed_file_revision() {
    let profile = tempfile::tempdir().unwrap();
    let primary = TestDir::new("hook-primary", "primary.txt");
    let project = TestDir::new("hook-project", "project.txt");
    let server = server()
        .await
        .with_config_store(Arc::new(
            ConfigStore::open(profile.path().join("state.sqlite3")).unwrap(),
        ))
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .commit_full_environment_runtime(
            primary.authorization(),
            test_local_tools(),
            test_grep(),
            server.local_environment_host.as_ref().unwrap(),
        )
        .await
        .unwrap();
    let session = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("project-hook-scope").unwrap(),
            title: "Project hooks".into(),
        })
        .await
        .unwrap();
    let root = project.root();
    let dir_id = root.id();
    let namespace = format!("dir:{dir_id}");
    let id = format!("{namespace}:hook:review");
    let other = format!("{namespace}:hook:unrelated");
    let path = project.path.join(ash_config::PROJECT_HOOKS_PATH);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let declaration = |id: &str| {
        format!(
            "[\"{id}\"]\nid = \"{id}\"\nevent = \"preToolUse\"\nenablement = \"disabled\" # keep\n[\"{id}\".action]\ntype = \"process\"\nprogram = \"fixture\"\n"
        )
    };
    let first = declaration(&id);
    let second = declaration(&other);
    let source = format!("{first}\n{second}");
    std::fs::write(&path, &source).unwrap();
    let discover = [Permission::LoadConfig, Permission::DiscoverHooks];
    let (_, _, readonly) = server
        .add_session_dir(
            &session.session_id,
            project.path.clone(),
            ash_file_access::Permissions::new(discover),
        )
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    let mut request_id = 0;
    let mut call = async |method: &str, params: serde_json::Value| -> serde_json::Value {
        request_id += 1;
        serde_json::from_str(
            &server
                .handle_json(
                    &mut connection,
                    &serde_json::json!({
                        "jsonrpc": "2.0", "id": request_id, "method": method, "params": params
                    })
                    .to_string(),
                )
                .await,
        )
        .unwrap()
    };
    let initialized = call(
        "initialize",
        serde_json::json!({"clientInfo": {"name":"ash-code", "version":"1"}}),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let set = |revision| {
        serde_json::json!({"sessionId": session.session_id, "dirId": dir_id,
        "expectedRevision": revision, "hookId": id, "enablement": "enabled"})
    };
    let set_event = |revision: &str, enablement: &str| {
        serde_json::json!({"sessionId": session.session_id, "dirId": dir_id,
        "expectedRevision": revision, "event": "preToolUse", "enablement": enablement})
    };
    let list_params = serde_json::json!({"sessionId": session.session_id});
    let list = call("hook/list", list_params.clone()).await;
    let find_project = |reply: serde_json::Value| -> serde_json::Value {
        reply["result"]["sources"]
            .as_array()
            .unwrap_or_else(|| panic!("{reply}"))
            .iter()
            .find(|row| row["namespace"] == namespace)
            .unwrap()
            .clone()
    };
    assert!(find_project(list).get("enablementTarget").is_none());
    let denied = call(
        "hook/project/enablement/set",
        set(ash_file_system::file_revision(source.as_bytes())),
    )
    .await;
    assert_eq!(denied["error"]["message"], "PermissionRequired");
    let denied = call(
        "hook/project/event/enablement/set",
        set_event(
            &ash_file_system::file_revision(source.as_bytes()),
            "disabled",
        ),
    )
    .await;
    assert_eq!(denied["error"]["message"], "PermissionRequired");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), source);

    server
        .set_session_directory_grant(
            &session.session_id,
            &project.path,
            readonly.revision,
            ash_file_access::Permissions::new(discover.into_iter().chain([Permission::WriteFiles])),
        )
        .await
        .unwrap();
    let snapshot = find_project(call("hook/list", list_params.clone()).await);
    let stale = snapshot["enablementTarget"]["revision"]
        .as_str()
        .unwrap()
        .to_owned();
    let external = format!("{source}\n# external edit\n");
    std::fs::write(&path, &external).unwrap();
    let event_conflict = call(
        "hook/project/event/enablement/set",
        set_event(&stale, "disabled"),
    )
    .await;
    assert_eq!(
        event_conflict["error"]["message"],
        "FileSystemRevisionConflict"
    );
    let conflict = call("hook/project/enablement/set", set(stale)).await;
    assert_eq!(conflict["error"]["message"], "FileSystemRevisionConflict");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), external);
    let snapshot = find_project(call("hook/list", list_params.clone()).await);
    let fresh = snapshot["enablementTarget"]["revision"]
        .as_str()
        .unwrap()
        .to_owned();
    let invalid = call(
        "hook/project/enablement/set",
        serde_json::json!({
            "sessionId": session.session_id, "dirId": dir_id, "expectedRevision": fresh, "hookId": "user:hook:unrelated", "enablement": "enabled",
        }),
    ).await;
    assert!(invalid.get("error").is_some(), "{invalid}");
    let written = call("hook/project/enablement/set", set(fresh)).await;
    assert_eq!(
        written.get("result"),
        Some(&serde_json::Value::Null),
        "{written}"
    );
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        format!(
            "{}\n{second}\n# external edit\n",
            first.replace("\"disabled\"", "\"enabled\"")
        )
    );
    let snapshot = find_project(call("hook/list", list_params.clone()).await);
    assert!(
        snapshot["hooks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["id"] == id && row["enablement"] == "enabled")
    );
    let individual = std::fs::read_to_string(&path).unwrap();
    let revision = snapshot["enablementTarget"]["revision"].as_str().unwrap();
    let paused = call(
        "hook/project/event/enablement/set",
        set_event(revision, "disabled"),
    )
    .await;
    assert_eq!(
        paused.get("result"),
        Some(&serde_json::Value::Null),
        "{paused}"
    );
    let paused_snapshot = find_project(call("hook/list", list_params.clone()).await);
    assert_eq!(
        paused_snapshot["pausedEvents"],
        serde_json::json!(["preToolUse"])
    );
    assert_eq!(paused_snapshot["hooks"], snapshot["hooks"]);
    let revision = paused_snapshot["enablementTarget"]["revision"]
        .as_str()
        .unwrap();
    let resumed = call(
        "hook/project/event/enablement/set",
        set_event(revision, "enabled"),
    )
    .await;
    assert_eq!(
        resumed.get("result"),
        Some(&serde_json::Value::Null),
        "{resumed}"
    );
    assert_eq!(std::fs::read_to_string(path).unwrap(), individual);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_grants_are_revision_bound_and_filter_capability_snapshots() {
    let primary = TestDir::new("add-dir-permission-primary", "primary.txt");
    let session_dir = TestDir::new("add-dir-permission-extra", "extra.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let host = server.local_environment_host.as_ref().unwrap();
    server
        .commit_full_environment_runtime(
            primary.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    let session = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-permission-add-dir-session").unwrap(),
            title: "session".into(),
        })
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    server
        .handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": {"name": "ash-code", "version": "1"},
                    "capabilities": {"directoryGrantsHost": {"version": 1}}
                }
            })
            .to_string(),
        )
        .await;
    let added: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 2,
                    "method": "session/dirs/add",
                    "params": {
                        "sessionId": session.session_id,
                        "path": session_dir.path,
                        "permissions": ["readFiles", "writeFiles"]
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(added["result"]["revision"], 1);

    let updated: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "session/directoryGrants/set",
                    "params": {
                        "sessionId": session.session_id,
                        "path": session_dir.path,
                        "expectedRevision": 1,
                        "permissions": ["readFiles"]
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(updated["result"]["mutation"], "updated");
    assert_eq!(updated["result"]["revision"], 2);
    assert_eq!(
        updated["result"]["dirs"][0]["permissions"],
        serde_json::json!(["readFiles"])
    );
    let access = server
        .environment_runtime
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .dir_grants
        .clone();
    assert!(
        access
            .snapshot_for(&session.session_id, Permission::MutateRepository)
            .unwrap()
            .unwrap()
            .authorizations()
            .is_empty()
    );

    std::fs::create_dir(session_dir.path.join(".ash")).unwrap();
    std::fs::write(session_dir.path.join(".ash/config.toml"), "[broken").unwrap();
    let activated: serde_json::Value = serde_json::from_str(
        &server.handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "session/directoryGrants/set",
                "params": {
                    "sessionId": session.session_id,
                    "path": session_dir.path,
                    "expectedRevision": 2,
                    "permissions": ["readFiles", "executeCommands", "watchFiles", "loadInstructions", "discoverHooks"]
                }
            })
            .to_string(),
        ).await,
    )
    .unwrap();
    assert_eq!(activated["result"]["revision"], 3);
    {
        let runtime = server
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        assert_eq!(runtime.workspace.session_dir_watchers.len(), 1);
        assert_eq!(
            runtime
                .dir_grants
                .snapshot_for(&session.session_id, Permission::ExecuteCommands)
                .unwrap()
                .unwrap()
                .authorizations()
                .len(),
            1
        );
    }
    let terminal: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 5,
                    "method": "terminal/createInSessionDirectory",
                    "params": {
                        "sessionId": session.session_id,
                        "path": session_dir.path,
                        "rows": 24,
                        "cols": 80,
                        "profile": {"type": "default"},
                        "lifecycle": {"type": "connectionOwned"}
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    let terminal_id = terminal["result"]["terminalId"]
        .as_str()
        .expect("authorized session-dir terminal should start")
        .to_owned();

    let encoded_session: String =
        url::form_urlencoded::byte_serialize(session.session_id.as_str().as_bytes()).collect();
    let encoded_path: String =
        url::form_urlencoded::byte_serialize(session_dir.path.to_str().unwrap().as_bytes())
            .collect();
    let scope = format!("session:{encoded_session}:{encoded_path}");
    let scoped: serde_json::Value = serde_json::from_str(&server.handle_json(&mut connection, &serde_json::json!({
        "jsonrpc":"2.0","id":50,"method":"terminal/create",
        "params":{"dirId":scope,"rows":24,"cols":80,"profile":{"type":"default"},"lifecycle":{"type":"connectionOwned"}}
    }).to_string()).await).unwrap();
    assert!(scoped.get("error").is_none(), "{scoped}");
    assert_eq!(
        scoped["result"]["ready"]["cwd"],
        session_dir.path.to_str().unwrap()
    );
    let scoped_id = scoped["result"]["terminalId"].as_str().unwrap();
    let closed: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc":"2.0","id":51,"method":"terminal/close",
                    "params":{"dirId":scope,"terminalId":scoped_id}
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert!(closed.get("error").is_none(), "{closed}");

    let deactivated: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 6,
                    "method": "session/directoryGrants/set",
                    "params": {
                        "sessionId": session.session_id,
                        "path": session_dir.path,
                        "expectedRevision": 3,
                        "permissions": ["readFiles"]
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(deactivated["result"]["revision"], 4);
    assert!(
        server
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .workspace
            .session_dir_watchers
            .is_empty()
    );
    let revoked_terminal: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 7,
                    "method": "terminal/read",
                    "params": {
                        "terminalId": terminal_id,
                        "afterSequence": 0,
                        "afterCommandSequence": 0,
                        "maxChunks": 1
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(revoked_terminal["error"]["message"], "TerminalNotFound");
    let revoked_scope: serde_json::Value = serde_json::from_str(&server.handle_json(&mut connection, &serde_json::json!({
        "jsonrpc":"2.0","id":52,"method":"terminal/create",
        "params":{"dirId":scope,"rows":24,"cols":80,"profile":{"type":"default"},"lifecycle":{"type":"connectionOwned"}}
    }).to_string()).await).unwrap();
    assert_eq!(revoked_scope["error"]["message"], "TerminalOperationFailed");

    let stale: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 8,
                    "method": "session/directoryGrants/set",
                    "params": {
                        "sessionId": session.session_id,
                        "path": session_dir.path,
                        "expectedRevision": 3,
                        "permissions": ["readFiles", "writeFiles"]
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(stale["error"]["message"], "RevisionConflict");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restricted_dir_installs_only_non_executable_services() {
    let dir = TestDir::new("restricted", "readable.txt");
    let provider = Arc::new(GrantRevocationProvider::new());
    let provider_trait: Arc<dyn CloudCodebaseProvider> = provider;
    let providers = CloudCodebaseProviderRegistry::new([provider_trait]).unwrap();
    let server = server()
        .await
        .with_cloud_codebase_providers(providers)
        .with_local_environment_host(None, DirGrantPolicy::InspectOnly)
        .await
        .unwrap();
    let application_tools = server
        .local_environment_host
        .as_ref()
        .unwrap()
        .tools
        .definitions();
    assert!(
        application_tools
            .iter()
            .any(|tool| tool.name.as_str() == "list_threads")
    );

    assert_eq!(
        server.switch_local_dir_root(dir.path.clone()).await,
        Ok(dir.root().canonical_path().to_path_buf())
    );
    assert!(server.file_system_service_for(None).await.is_ok());
    assert!(server.codebase_service().is_ok());
    assert!(server.cloud_codebase_service().is_err());
    assert!(server.git_runtime_service().is_ok());
    assert!(server.content_search_service_for(None).await.is_ok());
    assert!(server.terminal_service().await.is_err());
    server
        .local_environment_host
        .as_ref()
        .unwrap()
        .tools
        .replace_host_available(true)
        .unwrap();
    assert_eq!(
        server
            .local_environment_host
            .as_ref()
            .unwrap()
            .tools
            .reloadable
            .tools()
            .definitions(),
        application_tools
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sandbox_capabilities_report_each_configured_backend_and_network_policy() {
    let dir = TestDir::new("sandbox-diagnostics", "readable.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .commit_full_environment_runtime(
            dir.authorization(),
            test_local_tools(),
            test_grep(),
            server.local_environment_host.as_ref().unwrap(),
        )
        .await
        .unwrap();
    let mut connection = server.connection();
    server
        .handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc":"2.0", "id":1, "method":"initialize",
                "params":{"clientInfo":{"name":"sandbox-test","version":"1"},"capabilities":{}}
            })
            .to_string(),
        )
        .await;
    let response: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc":"2.0", "id":2, "method":"agent/capabilities/read", "params":{}
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert!(response.get("error").is_none(), "{response}");
    assert_eq!(response["result"]["localProcessSandboxConfigured"], true);
    let result = &response["result"];
    let diagnostics = result["sandboxDiagnostics"].as_array().unwrap();
    assert_eq!(result["sandboxPolicy"]["profile"], "command-defaults");
    assert!(result["sandboxPolicy"]["fileSystem"].is_string());
    assert!(result["sandboxPolicy"]["network"].is_string());
    assert_eq!(result["sandboxPolicy"]["pathRuleCount"], 0);
    assert_eq!(
        diagnostics.len(),
        result["sandboxBackends"].as_array().unwrap().len() * 3
    );
    for backend in result["sandboxBackends"].as_array().unwrap() {
        for network in ["denied", "allowed", "managed"] {
            let diagnostic = diagnostics
                .iter()
                .find(|entry| &entry["backend"] == backend && entry["network"] == network)
                .unwrap();
            match diagnostic["readiness"]["type"].as_str().unwrap() {
                "ready" => assert!(diagnostic["readiness"].get("reason").is_none()),
                "unsupported" | "unavailable" => assert!(
                    !diagnostic["readiness"]["reason"]
                        .as_str()
                        .unwrap()
                        .is_empty()
                ),
                state => panic!("unknown readiness: {state}"),
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sandbox_settings_save_reconciles_command_policy_and_preserves_selected_profile() {
    use ash_sandboxing::FileSystemAccess;
    use ash_sandboxing::NetworkAccess;

    for selected_profile in [false, true] {
        let profile = tempfile::tempdir().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let config_path = profile.path().join("config.toml");
        std::fs::write(
            &config_path,
            format!(
                "schemaVersion = {}\n{}",
                ash_config::CONFIG_FILE_SCHEMA_VERSION,
                if selected_profile {
                    "[permissions]\ndefaultProfile = 'restricted'\n[permissions.profiles.restricted]\nextends = ':fullAccess'\nfileSystem = 'readOnly'\nnetwork = 'denied'\n"
                } else {
                    ""
                }
            ),
        )
        .unwrap();
        let server = crate::open_app_server(
            crate::AppServerOptions::new(profile.path())
                .without_built_in_skills()
                .with_dir_root(directory.path()),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap();
        let store = server.config.as_ref().unwrap();
        crate::tests::create_policy_probe_thread(server.threads()).await;
        let registry = &server
            .local_environment_host
            .as_ref()
            .unwrap()
            .tools
            .reloadable;
        let token = ash_async_utils::CancellationSource::new().token();
        let mut connection = server.connection();
        let initialized = server.handle_json(&mut connection, r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"sandbox-settings-test","version":"1"},"capabilities":{}}}"#).await;
        assert!(initialized.contains("\"result\""));
        for (index, files, network, expected_files, expected_network) in [
            (
                0,
                "readOnly",
                "denied",
                FileSystemAccess::ReadOnly,
                NetworkAccess::Denied,
            ),
            (
                1,
                "directoryWrite",
                "allowed",
                FileSystemAccess::DirectoryWrite,
                NetworkAccess::Allowed,
            ),
        ] {
            // Hold the actual runtime gate so the save/recomposition gap is deterministic.
            let gate = server.environment_runtime_gate.lock_blocking();
            let before = store.committed_snapshot();
            let saved: serde_json::Value = serde_json::from_str(
                &server
                    .handle_json(
                        &mut connection,
                        &serde_json::json!({
                            "jsonrpc":"2.0", "id":index + 2, "method":"config/update",
                            "params":{
                                "commandId":format!("save-sandbox-{index}"),
                                "expectedRevision":before.revision.get(),
                                "execution":{
                                    "approvalMode":before.values.execution.approval_mode,
                                    "commandFileAccess":files, "commandNetworkAccess":network
                                }
                            }
                        })
                        .to_string(),
                    )
                    .await,
            )
            .unwrap();
            assert!(saved.get("error").is_none(), "{saved}");
            let committed = store.committed_snapshot();
            assert_eq!(
                serde_json::to_value(committed.values.execution.command_file_access).unwrap(),
                files
            );
            assert_eq!(
                serde_json::to_value(committed.values.execution.command_network_access).unwrap(),
                network
            );
            assert_eq!(committed.values.permissions, before.values.permissions);
            let call = ash_protocol::ToolCall {
                id: ash_protocol::ToolCallId::new(format!("sandbox-save-pending-{index}")).unwrap(),
                name: ash_protocol::ToolName::new("shell-command").unwrap(),
                arguments: serde_json::json!({"program":std::env::current_exe().unwrap(), "arguments":[], "working_directory":"."}),
            };
            let review = registry
                .tools()
                .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
                .await
                .unwrap();
            let policy = server.shared_action_policy(registry.policy());
            let pending = !server
                .environment_config
                .read()
                .unwrap()
                .tools
                .matches_runtime_permissions(&committed.values);
            assert_eq!(pending, !selected_profile);
            if pending {
                assert!(matches!(
                    policy.validate_execution_async(&core_api::ActionPolicyContext {session:&ash_protocol::SessionId::new("session").unwrap(),thread:&ash_protocol::ThreadId::new("thread").unwrap(),turn:&ash_protocol::TurnId::new("turn").unwrap()},&review,ash_protocol::ToolExecutionAuthority::Sandboxed,&token).await,
                    Err(CoreError::Policy(reason)) if reason.contains("pending runtime reconciliation")
                ));
            }
            drop(gate);
            let deadline = Instant::now() + Duration::from_secs(10);
            while !server
                .environment_config
                .read()
                .unwrap()
                .tools
                .matches_runtime_permissions(&committed.values)
            {
                assert!(
                    Instant::now() < deadline,
                    "saved sandbox configuration was not installed: {:?}",
                    registry.diagnostic()
                );
                std::thread::sleep(Duration::from_millis(20));
            }
            let call = ash_protocol::ToolCall {
                id: ash_protocol::ToolCallId::new(format!("sandbox-save-installed-{index}"))
                    .unwrap(),
                ..call
            };
            // Probe the installed executor reviewer and policy, rather than a configuration DTO.
            let review = registry
                .tools()
                .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
                .await
                .unwrap();
            let expected = if selected_profile {
                (FileSystemAccess::ReadOnly, NetworkAccess::Denied)
            } else {
                (expected_files, expected_network)
            };
            match registry
                .policy()
                .decide_async(None, &review, &token)
                .await
                .unwrap()
            {
                ExecutionDecision::RunSandboxed(policy) => {
                    assert_eq!((policy.file_system(), policy.network()), expected);
                }
                decision => panic!("expected sandboxed execution, got {decision:?}"),
            }
            policy
                .validate_execution_async(
                    &core_api::ActionPolicyContext {
                        session: &ash_protocol::SessionId::new("session").unwrap(),
                        thread: &ash_protocol::ThreadId::new("thread").unwrap(),
                        turn: &ash_protocol::TurnId::new("turn").unwrap(),
                    },
                    &review,
                    ash_protocol::ToolExecutionAuthority::Sandboxed,
                    &token,
                )
                .await
                .unwrap();
        }
        // A fresh reader sees the saved artifact, independent of the in-memory ConfigStore.
        let persisted =
            ConfigStore::open_with_paths(profile.path().join("reopen.sqlite3"), config_path)
                .unwrap();
        let persisted = persisted.read_snapshot().unwrap();
        assert_eq!(
            persisted.values.execution,
            store.committed_snapshot().values.execution
        );
        assert_eq!(
            persisted.values.permissions,
            store.committed_snapshot().values.permissions
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sandbox_policy_installation_updates_shell_descriptions_and_invalidates_diagnostics() {
    let directory = TestDir::new("policy-invalidation", "file.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .initialize_local_dir_root(
            directory.path.clone(),
            crate::local::InitialDirGrantPolicy::HostConfiguration,
        )
        .await
        .unwrap();
    let tools = &server.local_environment_host.as_ref().unwrap().tools;
    let mut catalog = tools.capabilities_snapshot().0;
    for tool in &mut catalog {
        if matches!(tool.name.as_str(), "shell-command" | "shell-session") {
            assert!(
                tool.description
                    .contains("Writes are limited to authorized directories and paths.")
            );
            tool.description = tool.description.replace(
                "Writes are limited to authorized directories and paths.",
                "Filesystem access is read-only.",
            );
        }
    }
    let queue = crate::server::notification_queue::NotificationQueue::default();
    server.updates.register(1, false, &queue);
    let mut config = ash_config::ResolvedConfig::default();
    config.execution.command_file_access = ash_config::CommandFileAccess::ReadOnly;
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_environment_config(&config)
        .await
        .unwrap();
    assert_eq!(tools.capabilities_snapshot().0, catalog);
    assert!(
        server
            .environment_config
            .read()
            .unwrap()
            .tools
            .matches_runtime_permissions(&config)
    );
    assert!(
        queue
            .drain()
            .iter()
            .any(|event| event["method"] == "agent/tools/changed")
    );
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_environment_config(&config)
        .await
        .unwrap();
    assert!(
        queue
            .drain()
            .iter()
            .all(|event| event["method"] != "agent/tools/changed"),
        "unchanged policy must not repeatedly invalidate diagnostics"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sandbox_managed_ceilings_reach_installed_executor_for_defaults_and_profiles() {
    use ash_sandboxing::FileSystemAccess;
    use ash_sandboxing::NetworkAccess;

    for selected_profile in [None, Some(":fullAccess")] {
        let dir = TestDir::new("managed-command-policy", "readable.txt");
        let mut config = ash_config::ResolvedConfig::default();
        config.execution.command_file_access = ash_config::CommandFileAccess::DirectoryWrite;
        config.execution.command_network_access = ash_config::CommandNetworkAccess::Allowed;
        config.permissions.default_profile = selected_profile.map(str::to_owned);
        let server = server()
            .await
            .with_environment_config(&config)
            .with_local_environment_host(None, host_policy())
            .await
            .unwrap();
        // Supply an already-validated administrator document at its owning boundary; tests
        // must never replace the machine-wide administrator-owned requirements file.
        server
            .environment_config
            .write()
            .unwrap()
            .tools
            .requirements = Ok(ash_config::ManagedPermissions {
            source: PathBuf::from("managed-permissions-fixture"),
            values: ash_config::PermissionRequirements {
                maximum_file_system: Some(ash_protocol::SandboxMode::ReadOnly),
                maximum_network: Some(ash_config::CommandNetworkAccess::Denied),
                host_read: Some(ash_config::HostReadAccess::GrantedRoots),
                ..Default::default()
            },
        });
        server
            .initialize_local_dir_root(
                dir.path.clone(),
                crate::local::InitialDirGrantPolicy::HostConfiguration,
            )
            .await
            .unwrap();
        crate::tests::create_policy_probe_thread(server.threads()).await;
        let registry = &server
            .local_environment_host
            .as_ref()
            .unwrap()
            .tools
            .reloadable;
        let call = ash_protocol::ToolCall {
            id: ash_protocol::ToolCallId::new("managed-sandbox-probe").unwrap(),
            name: ash_protocol::ToolName::new("shell-command").unwrap(),
            arguments: serde_json::json!({"program":std::env::current_exe().unwrap(), "arguments":[], "working_directory":"."}),
        };
        let review = registry
            .tools()
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap();
        match registry
            .policy()
            .decide_async(
                None,
                &review,
                &ash_async_utils::CancellationSource::new().token(),
            )
            .await
            .unwrap()
        {
            ExecutionDecision::RunSandboxed(policy) => {
                assert_eq!(policy.file_system(), FileSystemAccess::ReadOnly);
                assert_eq!(policy.network(), NetworkAccess::Denied);
            }
            decision => panic!("managed ceiling was not enforced: {decision:?}"),
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn initialize_browser_capability_versions_accept_supported_hosts_and_reject_invalid_declarations()
 {
    let server = server().await;
    for version in [3, 4] {
        for (observe, input) in [(true, false), (false, true), (true, true)] {
            let mut connection = server.connection();
            let response: serde_json::Value = serde_json::from_str(&server.handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0", "id": 1,
                    "method": "initialize",
                    "params": {
                        "clientInfo": { "name": "desktop-browser-test", "version": "1" },
                        "capabilities": { "browser": { "version": version, "observe": observe, "input": input } }
                    }
                }).to_string(),
            ).await).unwrap();
            assert_eq!(
                response["result"]["capabilities"]["sessions"], true,
                "{response}"
            );
            assert!(connection.is_initialized());
            let configured: serde_json::Value = serde_json::from_str(
                &server
                    .handle_json(
                        &mut connection,
                        &serde_json::json!({
                        "jsonrpc": "2.0", "id": 2, "method": "browser/configure",
                            "params": { "enabled": true, "cdpEnabled": true }
                        })
                        .to_string(),
                    )
                    .await,
            )
            .unwrap();
            assert!(configured.get("result").is_some(), "{configured}");
            server.close_connection(connection).await;
        }
    }
    for (version, observe, input) in [
        (0, true, true),
        (1, true, true),
        (2, true, true),
        (5, true, true),
        (u32::MAX, true, true),
        (3, false, false),
        (4, false, false),
    ] {
        let mut connection = server.connection();
        let response: serde_json::Value = serde_json::from_str(&server.handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc": "2.0", "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": { "name": "invalid-browser-test", "version": "1" },
                    "capabilities": { "browser": { "version": version, "observe": observe, "input": input } }
                }
            }).to_string(),
        ).await).unwrap();
        assert_eq!(response["error"]["code"], -32602, "{response}");
        assert!(!connection.is_initialized());
        server.close_connection(connection).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_tools_follow_capable_connection_lifecycle_with_explicit_permissions() {
    let dir = TestDir::new("browser-capability", "readable.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    assert_eq!(
        server.switch_local_dir_root(dir.path.clone()).await,
        Ok(dir.root().canonical_path().to_path_buf())
    );
    let tools = &server.local_environment_host.as_ref().unwrap().tools;
    assert!(
        !tools
            .definitions()
            .iter()
            .any(|definition| definition.name.as_str() == "browser_open")
    );

    let mut connection = server.connection();
    let response: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "clientInfo": { "name": "desktop-test", "version": "1" },
                        "capabilities": {
                            "browser": { "version": 3, "observe": true, "input": false }
                        }
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(response["result"]["capabilities"]["sessions"], true);
    assert!(
        !tools
            .definitions()
            .iter()
            .any(|definition| definition.name.as_str() == "browser_open")
    );

    let mut second_connection = server.connection();
    let second_response: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut second_connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "clientInfo": { "name": "desktop-test-2", "version": "1" },
                        "capabilities": {
                            "browser": { "version": 4, "observe": true, "input": true }
                        }
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(second_response["result"]["capabilities"]["sessions"], true);
    assert!(
        tools
            .definitions()
            .iter()
            .any(|definition| definition.name.as_str() == "browser_open")
    );
    server.close_connection(second_connection).await;
    assert!(
        !tools
            .definitions()
            .iter()
            .any(|definition| definition.name.as_str() == "browser_open")
    );
    server.close_connection(connection).await;
    assert!(
        !tools
            .definitions()
            .iter()
            .any(|definition| definition.name.as_str() == "browser_open")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dir_activation_loads_dir_skill_source() {
    let dir = TestDir::new("dir-skills", "readable.txt");
    let skill_root = dir.path.join(".ash/skills/review-dir");
    std::fs::create_dir_all(&skill_root).unwrap();
    std::fs::write(
        skill_root.join("SKILL.md"),
        "---\nname: review-dir\ndescription: Review this Directory\n---\n\nReview instructions.\n",
    )
    .unwrap();
    let server = server()
        .await
        .with_skill_runtime(
            ash_skills_extension::BuiltInSkillSource::Omitted,
            Arc::new(EmptySkillConfig),
            None,
        )
        .unwrap()
        .with_local_environment_host(None, DirGrantPolicy::InspectOnly)
        .await
        .unwrap();

    server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();

    assert!(
        server
            .skills
            .as_ref()
            .unwrap()
            .list(ash_skills_extension::SkillCatalogReload::Cached)
            .unwrap()
            .entries
            .is_empty()
    );
    server
        .activate_and_warm_dir_runtime(
            Grant::for_environment(
                dir.root(),
                GrantSource::HostConfiguration,
                Permissions::new([
                    Permission::ReadFiles,
                    Permission::BrowseFiles,
                    Permission::DiscoverSkills,
                ]),
            ),
            server.local_environment_host.as_ref().unwrap(),
        )
        .await
        .unwrap();

    let snapshot = server
        .skills
        .as_ref()
        .unwrap()
        .list(ash_skills_extension::SkillCatalogReload::Cached)
        .unwrap();
    assert_eq!(snapshot.entries.len(), 1);
    assert_eq!(
        snapshot.entries[0].catalog_entry.source().kind(),
        ash_skills::SkillSourceKind::Directory
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn user_config_permissions_are_resolved_for_each_client_requested_dir() {
    let dir = TestDir::new("config-permissions", "readable.txt");
    let root = Dir::open_local(&dir.path).unwrap();
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    let server = server()
        .await
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();

    assert_eq!(
        server.switch_local_dir_root(dir.path.clone()).await,
        Ok(root.canonical_path().to_path_buf())
    );
    assert!(server.file_system_service_for(None).await.is_ok());
    assert!(server.terminal_service().await.is_err());

    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("set-dir-permissions").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: host_directory_capabilities(),
                display_path: None,
            },
        })
        .unwrap();

    assert_eq!(
        server.switch_local_dir_root(dir.path.clone()).await,
        Ok(root.canonical_path().to_path_buf())
    );
    assert!(server.git_runtime_service().is_ok());
    assert!(server.content_search_service_for(None).await.is_ok());
    assert!(server.terminal_service().await.is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn user_config_permissions_reactivate_an_active_restricted_dir() {
    let dir = TestDir::new("config-promotion", "readable.txt");
    let root = dir.root();
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    let server = server()
        .await
        .with_config_store(Arc::clone(&config))
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();
    assert!(server.terminal_service().await.is_err());
    assert!(server.content_search_service_for(None).await.is_ok());

    let trusted = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("promote-config-dir").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: host_directory_capabilities(),
                display_path: None,
            },
        })
        .unwrap();
    assert!(
        server
            .reconcile_active_directory_grant(&config.read_snapshot().unwrap().values)
            .await
            .is_ok()
    );

    assert!(server.terminal_service().await.is_ok());
    assert!(server.content_search_service_for(None).await.is_ok());
    assert_eq!(trusted.revision.get(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn user_config_revocation_removes_executable_services_but_keeps_file_access() {
    let dir = TestDir::new("config-revocation", "readable.txt");
    let root = dir.root();
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    let trusted = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("grant-revoked-dir").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: host_directory_capabilities(),
                display_path: None,
            },
        })
        .unwrap();
    let server = server()
        .await
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    let application_tools = server
        .local_environment_host
        .as_ref()
        .unwrap()
        .tools
        .definitions();
    assert!(
        application_tools
            .iter()
            .any(|tool| tool.name.as_str() == "list_threads")
    );
    server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();
    assert!(server.terminal_service().await.is_ok());
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-revocation-thread").unwrap(),
            title: "revocation".into(),
        })
        .await
        .unwrap();
    let turn = server
        .threads
        .start_turn(
            &thread.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("start-revocation-turn").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "must be interrupted".into(),
                }],
            },
        )
        .await
        .unwrap();

    let previous_files = server.file_system_service_for(None).await.unwrap();

    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("restrict-revoked-dir").unwrap(),
            expected_revision: trusted.revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: Permissions::inspection(),
                display_path: None,
            },
        })
        .unwrap();
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_user_directory_grants(&config.read_snapshot().unwrap().values)
        .await
        .unwrap();

    assert!(
        previous_files
            .read_file(Path::new("readable.txt"), 1024)
            .is_err()
    );
    let Ok(file_system) = server.file_system_service_for(None).await else {
        panic!("restricted filesystem should remain installed after permission revocation");
    };
    assert_eq!(
        file_system
            .read_file(Path::new("readable.txt"), 1024)
            .unwrap(),
        b"config-revocation"
    );
    assert!(server.codebase_service().is_ok());
    assert!(server.git_runtime_service().is_ok());
    assert!(server.content_search_service_for(None).await.is_err());
    assert!(server.terminal_service().await.is_err());
    assert_eq!(
        server
            .threads
            .read_thread(&thread.thread_id)
            .await
            .unwrap()
            .turns
            .iter()
            .find(|candidate| candidate.turn_id == turn.turn_id)
            .unwrap()
            .status,
        TurnStatus::Interrupted
    );
    assert_eq!(
        server
            .local_environment_host
            .as_ref()
            .unwrap()
            .tools
            .reloadable
            .tools()
            .definitions(),
        application_tools
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn user_config_revocation_removes_local_semantic_model_access() {
    let dir = TestDir::new("semantic-revocation", "source.rs");
    let root = dir.root();
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    let trusted = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("grant-semantic-dir").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: host_directory_capabilities(),
                display_path: None,
            },
        })
        .unwrap();
    let models = crate::CodebaseModels::new(
        ash_codebase::EmbeddingIndexKey::new("permissions-test-v1").unwrap(),
        Arc::new(PermissionBoundSemanticEmbedding),
    );
    let server = server()
        .await
        .with_codebase_models(models)
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();
    assert!(server.codebase_semantic_service().is_some());

    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("restrict-semantic-dir").unwrap(),
            expected_revision: trusted.revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: Permissions::inspection(),
                display_path: None,
            },
        })
        .unwrap();
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_user_directory_grants(&config.read_snapshot().unwrap().values)
        .await
        .unwrap();

    assert!(server.codebase_semantic_service().is_none());
    assert!(server.codebase_service().is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn user_config_revocation_deletes_cloud_grant_and_removes_cloud_runtime() {
    let dir = TestDir::new("cloud-revocation", "source.rs");
    let root = dir.root();
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    let trusted = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("grant-cloud-dir").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: host_directory_capabilities(),
                display_path: None,
            },
        })
        .unwrap();
    let provider = Arc::new(GrantRevocationProvider::new());
    let provider_trait: Arc<dyn CloudCodebaseProvider> = provider.clone();
    let providers = CloudCodebaseProviderRegistry::new([provider_trait]).unwrap();
    let server = server()
        .await
        .with_cloud_codebase_providers(providers)
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();
    let Ok(codebase) = server.codebase_service() else {
        panic!("local Codebase should be installed under explicit permissions");
    };
    codebase.rebuild().await.unwrap();
    let Ok(controller) = server.cloud_codebase_service() else {
        panic!("cloud codebase controller should be installed under explicit permissions");
    };
    let grant = CloudCodebaseGrant {
        id: CloudCodebaseGrantId::new("grant-revocation-grant").unwrap(),
        codebase_id: CloudCodebaseId::new("grant-revocation-codebase").unwrap(),
        root_id: controller.root_id().as_str().to_owned(),
        destination: CloudCodebaseDestination::new(
            CloudCodebaseProviderId::new("grant-revocation").unwrap(),
            "tenant-a",
            "dir-index",
        )
        .unwrap(),
        selection: CloudCodebaseSelection::EntireIndex,
        max_egress_bytes: NonZeroU64::new(1024 * 1024).unwrap(),
    };
    assert_eq!(
        controller.authorize(grant).await.unwrap().state,
        CloudCodebaseState::Granted
    );

    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("restrict-cloud-dir").unwrap(),
            expected_revision: trusted.revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: Permissions::inspection(),
                display_path: None,
            },
        })
        .unwrap();
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_user_directory_grants(&config.read_snapshot().unwrap().values)
        .await
        .unwrap();

    assert!(server.cloud_codebase_service().is_err());
    assert_eq!(provider.deletions.load(Ordering::SeqCst), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restricted_activation_retries_a_persisted_pending_cloud_deletion() {
    let dir = TestDir::new("pending-cloud-deletion", "source.rs");
    let storage = tempfile::tempdir().unwrap();
    let provider = Arc::new(GrantRevocationProvider::new());
    let provider_trait: Arc<dyn CloudCodebaseProvider> = provider.clone();
    let providers = CloudCodebaseProviderRegistry::new([provider_trait]).unwrap();
    let first_server = server()
        .await
        .with_cloud_codebase_storage_root(storage.path())
        .with_cloud_codebase_providers(providers)
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    first_server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();
    let Ok(codebase) = first_server.codebase_service() else {
        panic!("local Codebase should be installed");
    };
    codebase.rebuild().await.unwrap();
    let Ok(controller) = first_server.cloud_codebase_service() else {
        panic!("cloud controller should be installed");
    };
    controller
        .authorize(cloud_grant(&controller))
        .await
        .unwrap();
    provider.fail_deletions.store(true, Ordering::SeqCst);
    assert!(controller.revoke().await.is_err());
    drop(controller);
    drop(first_server);

    provider.fail_deletions.store(false, Ordering::SeqCst);
    let provider_trait: Arc<dyn CloudCodebaseProvider> = provider.clone();
    let providers = CloudCodebaseProviderRegistry::new([provider_trait]).unwrap();
    let restricted_server = server()
        .await
        .with_cloud_codebase_storage_root(storage.path())
        .with_cloud_codebase_providers(providers)
        .with_local_environment_host(None, DirGrantPolicy::InspectOnly)
        .await
        .unwrap();
    restricted_server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();

    assert!(restricted_server.cloud_codebase_service().is_err());
    assert_eq!(provider.deletions.load(Ordering::SeqCst), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn active_turn_blocks_directory_root_switch_without_changing_authority() {
    let first = TestDir::new("busy-first", "first.txt");
    let second = TestDir::new("busy-second", "second.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let host = server.local_environment_host.as_ref().unwrap();
    server
        .commit_full_environment_runtime(
            first.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-thread").unwrap(),
            title: "thread".into(),
        })
        .await
        .unwrap();
    server
        .threads
        .start_turn(
            &thread.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("start-turn").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "stay in the first Directory".into(),
                }],
            },
        )
        .await
        .unwrap();

    assert_eq!(
        server.switch_local_dir_root(second.path.clone()).await,
        Err(EnvironmentRuntimeError::Busy)
    );
    let Ok(file_system) = server.file_system_service_for(None).await else {
        panic!("first Directory file system should remain installed");
    };
    assert_eq!(
        file_system.read_file(Path::new("first.txt"), 1024).unwrap(),
        b"busy-first"
    );
    assert!(
        file_system
            .read_file(Path::new("second.txt"), 1024)
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn active_turn_accepts_session_access_changes_and_revokes_old_snapshots() {
    let primary = TestDir::new("active-turn-add-dir-primary", "primary.txt");
    let session_dir = TestDir::new("active-turn-add-dir-extra", "extra.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let host = server.local_environment_host.as_ref().unwrap();
    server
        .commit_full_environment_runtime(
            primary.authorization(),
            test_local_tools(),
            test_grep(),
            host,
        )
        .await
        .unwrap();
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-active-add-dir-thread").unwrap(),
            title: "thread".into(),
        })
        .await
        .unwrap();
    server
        .threads
        .start_turn(
            &thread.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("start-active-add-dir-turn").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "continue after the access scope changes".into(),
                }],
            },
        )
        .await
        .unwrap();

    let (path, mutation, _) = server
        .add_session_dir(
            &thread.session_id,
            session_dir.path.clone(),
            host_directory_capabilities(),
        )
        .await
        .unwrap();
    assert_eq!(path, session_dir.root().canonical_path());
    assert_eq!(mutation, Mutation::AddedDir);
    let access = {
        let runtime = server
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Arc::clone(&runtime.dir_grants)
    };
    let snapshot = access
        .snapshot_for(&thread.session_id, Permission::MutateRepository)
        .unwrap()
        .unwrap();
    assert_eq!(snapshot.revision().get(), 1);
    assert_eq!(snapshot.authorizations().len(), 1);
    let frozen_token = snapshot.authorizations()[0].clone();

    let (mutation, directories) = server
        .remove_session_dir(&thread.session_id, &session_dir.path)
        .await
        .unwrap();
    assert_eq!(mutation, Mutation::RemovedDir);
    assert!(directories.dirs.is_empty());
    assert!(frozen_token.ensure_active().is_err());
    let empty_snapshot = access
        .snapshot_for(&thread.session_id, Permission::MutateRepository)
        .unwrap()
        .unwrap();
    assert_eq!(empty_snapshot.revision().get(), 2);
    assert!(empty_snapshot.authorizations().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_directory_move_changes_future_context_only_for_that_session() {
    let primary = TestDir::new("session-cwd-primary", "primary.txt");
    let target = TestDir::new("session-cwd-target", "target.txt");
    let nested = target.path.join("nested");
    std::fs::create_dir(&nested).unwrap();
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .switch_local_dir_root(primary.path.clone())
        .await
        .unwrap();
    let first = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-first-cwd-thread").unwrap(),
            title: "first".into(),
        })
        .await
        .unwrap();
    let second = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("create-second-cwd-thread").unwrap(),
            title: "second".into(),
        })
        .await
        .unwrap();
    let (cwd, _) = server
        .move_session_dir(&first.session_id, target.path.clone(), Permissions::new([]))
        .await
        .unwrap();
    assert_eq!(cwd, target.root().canonical_path());

    let (cwd, _) = server
        .move_session_dir(&first.session_id, "nested".into(), Permissions::new([]))
        .await
        .unwrap();
    assert_eq!(cwd, nested);

    let contributions = server
        .environment_runtime
        .read()
        .unwrap()
        ._dir_contributions
        .clone()
        .unwrap();
    let turn_id = ash_protocol::TurnId::new("session-cwd-test-turn").unwrap();
    let context = async |thread: &ash_core::ThreadSnapshot| {
        ash_core::HarnessContextProvider::snapshot(
            contributions.as_ref(),
            &ash_core::HarnessContextRequest {
                scope: ash_core::HarnessContextScope::Turn {
                    session_id: &thread.session_id,
                    thread_id: &thread.thread_id,
                    turn_id: &turn_id,
                },
                read_paths: &[],
            },
        )
        .await
        .unwrap()
        .environment()
        .unwrap()
        .render()
    };
    assert!(
        context(&first)
            .await
            .contains(&format!("<cwd>{}</cwd>", cwd.display()))
    );
    assert!(
        context(&second)
            .await
            .contains(&format!("<cwd>{}</cwd>", primary.path.display()))
    );

    server
        .remove_session_dir(&first.session_id, &cwd)
        .await
        .unwrap();
    assert!(
        !context(&first)
            .await
            .contains(&format!("<cwd>{}</cwd>", cwd.display()))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn filesystem_copy_requires_source_browse_and_destination_write_across_roots() {
    let source = TestDir::new("copy-source", "original.txt");
    let destination = TestDir::new("copy-destination", "original.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let grant = |dir: &TestDir, permissions| {
        Grant::for_environment(
            dir.root(),
            GrantSource::HostConfiguration,
            Permissions::new(permissions),
        )
    };
    server
        .activate_local_dirs(vec![
            (
                "source".into(),
                grant(&source, [Permission::ReadFiles, Permission::BrowseFiles]),
            ),
            (
                "destination".into(),
                grant(
                    &destination,
                    [Permission::ReadFiles, Permission::WriteFiles],
                ),
            ),
        ])
        .await
        .unwrap();
    let copy =
        async |from, to, name| {
            server.fs_processor().fs_copy(&serde_json::json!({
            "sourceDirId": from, "targetDirId": to, "source": "original.txt", "target": name,
        })).await
        };
    copy("source", "destination", "copied.txt").await.unwrap();
    assert_eq!(
        std::fs::read(destination.path.join("copied.txt")).unwrap(),
        b"copy-source",
    );
    for dir_id in ["source", "destination"] {
        assert_eq!(
            copy(dir_id, dir_id, "denied.txt")
                .await
                .unwrap_err()
                .message,
            AppServerErrorName::FileSystemOperationFailed,
        );
    }
    assert!(!source.path.join("denied.txt").exists());
    assert!(!destination.path.join("denied.txt").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_files_copy_within_the_selected_directory_and_reject_ambiguous_targets() {
    let primary = TestDir::new("session-file-copy", "original.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .switch_local_dir_root(primary.path.clone())
        .await
        .unwrap();
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("session-file-copy-thread").unwrap(),
            title: "Files".into(),
        })
        .await
        .unwrap();
    let selector =
        serde_json::json!({"sessionId":thread.session_id,"path":primary.root().canonical_path()});
    server
        .add_session_dir(
            &thread.session_id,
            primary.path.clone(),
            host_directory_capabilities(),
        )
        .await
        .unwrap();
    let copied = server
        .fs_processor()
        .fs_copy(&serde_json::json!({
            "sessionDirectory":selector,"source":"original.txt","target":"copied.txt"
        }))
        .await;
    assert!(copied.is_ok(), "{copied:?}");
    assert_eq!(
        std::fs::read(primary.path.join("copied.txt")).unwrap(),
        std::fs::read(primary.path.join("original.txt")).unwrap()
    );
    for params in [
        serde_json::json!({"source":"original.txt","target":"invalid.txt"}),
        serde_json::json!({"sessionDirectory":selector,"sourceDirId":"workspace","source":"original.txt","target":"invalid.txt"}),
        serde_json::json!({"sessionDirectory":selector,"targetDirId":"workspace","source":"original.txt","target":"invalid.txt"}),
    ] {
        assert_eq!(
            server
                .fs_processor()
                .fs_copy(&params)
                .await
                .unwrap_err()
                .code,
            -32602
        );
    }
    assert!(!primary.path.join("invalid.txt").exists());
    for params in [
        serde_json::json!({"path":"","moveRequested":false}),
        serde_json::json!({"dirId":"workspace","sessionDirectory":selector,"path":"","moveRequested":false}),
    ] {
        assert_eq!(
            server
                .fs_processor()
                .fs_paste_system_files(&params)
                .await
                .unwrap_err()
                .code,
            -32602
        );
    }
}

async fn server() -> AppServer {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    AppServer::new(
        threads,
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
}

fn test_local_tools() -> LocalToolComposition {
    LocalToolComposition::without_executors(Arc::new(NoTools), Arc::new(RejectPolicy))
}

fn test_grep() -> Arc<search::Service> {
    Arc::new(
        search::Service::new(
            search::Backend::Ripgrep,
            RipgrepExecutable::from_path(std::env::current_exe().unwrap()).unwrap(),
            None,
        )
        .unwrap(),
    )
}

fn host_policy() -> DirGrantPolicy {
    DirGrantPolicy::HostSelectedDirs(GrantSource::HostConfiguration)
}

struct RejectPolicy;

struct EmptySkillConfig;

struct GrantRevocationProvider {
    id: CloudCodebaseProviderId,
    deletions: AtomicUsize,
    fail_deletions: AtomicBool,
}

impl GrantRevocationProvider {
    fn new() -> Self {
        Self {
            id: CloudCodebaseProviderId::new("grant-revocation").unwrap(),
            deletions: AtomicUsize::new(0),
            fail_deletions: AtomicBool::new(false),
        }
    }
}

impl CloudCodebaseProvider for GrantRevocationProvider {
    fn id(&self) -> &CloudCodebaseProviderId {
        &self.id
    }

    fn capabilities(&self) -> CloudCodebaseCapabilities {
        CloudCodebaseCapabilities {
            deletion: CloudCodebaseDeletionSupport::IdempotentGrantDeletion,
        }
    }

    fn publish(
        &self,
        _request: CloudCodebasePublicationRequest,
    ) -> Result<CloudCodebasePublication, CloudCodebaseProviderError> {
        Ok(CloudCodebasePublication {
            remote_generation: "dir-index-ready".into(),
        })
    }

    fn query(
        &self,
        _request: ash_cloud_codebase::CloudCodebaseQueryRequest,
    ) -> Result<ash_cloud_codebase::CloudCodebaseQueryResult, CloudCodebaseProviderError> {
        Err(CloudCodebaseProviderError::new("query not configured"))
    }

    fn delete_grant(&self, _grant: &CloudCodebaseGrant) -> Result<(), CloudCodebaseProviderError> {
        self.deletions.fetch_add(1, Ordering::SeqCst);
        if self.fail_deletions.load(Ordering::SeqCst) {
            return Err(CloudCodebaseProviderError::new("delete failed"));
        }
        Ok(())
    }
}

fn cloud_grant(controller: &ash_cloud_codebase::CloudCodebaseController) -> CloudCodebaseGrant {
    CloudCodebaseGrant {
        id: CloudCodebaseGrantId::new("pending-deletion-grant").unwrap(),
        codebase_id: CloudCodebaseId::new("pending-deletion-codebase").unwrap(),
        root_id: controller.root_id().as_str().to_owned(),
        destination: CloudCodebaseDestination::new(
            CloudCodebaseProviderId::new("grant-revocation").unwrap(),
            "tenant-a",
            "dir-index",
        )
        .unwrap(),
        selection: CloudCodebaseSelection::EntireIndex,
        max_egress_bytes: NonZeroU64::new(1024 * 1024).unwrap(),
    }
}

impl ash_skills_extension::SkillConfigSnapshotProvider for EmptySkillConfig {
    fn snapshot(&self) -> Result<ash_config::SkillsConfig, String> {
        Ok(ash_config::SkillsConfig::default())
    }
}

impl ActionPolicyService for RejectPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move { Err(CoreError::Policy("test policy rejects every action".into())) })
    }
}

struct TestDir {
    path: PathBuf,
    _temporary: tempfile::TempDir,
}

impl TestDir {
    fn new(label: &str, file: &str) -> Self {
        // Keep environment fixtures outside the source checkout so Git discovery and
        // watchers cannot attach to the developer's repository.
        let temporary = tempfile::Builder::new().prefix(label).tempdir().unwrap();
        let path = dunce::canonicalize(temporary.path()).unwrap();
        std::fs::write(path.join(file), label).unwrap();
        Self {
            path,
            _temporary: temporary,
        }
    }

    fn root(&self) -> Dir {
        Dir::open_local(&self.path).unwrap()
    }

    fn authorization(&self) -> Grant {
        Grant::for_environment(
            self.root(),
            GrantSource::HostConfiguration,
            host_directory_capabilities(),
        )
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_search_and_backend_configuration_do_not_require_agent_execution() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("source.rs"), "search_without_agent\n").unwrap();
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([
            Permission::ReadFiles,
            Permission::BrowseFiles,
            Permission::InspectRepository,
            Permission::WatchFiles,
            Permission::SearchFiles,
        ]),
    );
    server
        .activate_and_warm_dir_runtime(grant, server.local_environment_host.as_ref().unwrap())
        .await
        .unwrap();
    let (grep, root) = server.grep_index_context().unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    let query = search::Query {
        query: "search_without_agent".into(),
        pattern: search::Pattern::Literal,
        case_sensitivity: search::CaseSensitivity::Sensitive,
        scope: Default::default(),
        include_patterns: Vec::new(),
        exclude_patterns: Vec::new(),
        max_results: 10,
        mode: search::TextSearchMode::Current,
    };
    assert_eq!(
        search::Search::search(grep.as_ref(), &root, &query, &token)
            .unwrap()
            .matches
            .len(),
        1
    );
    assert!(server.content_search_service_for(None).await.is_ok());
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_environment_config(&ash_config::ResolvedConfig {
            grep_backend: ash_config::GrepBackend::Ripgrep,
            ..Default::default()
        })
        .await
        .unwrap();
    assert!(!grep.index_status(&root, &token).unwrap().enabled);
    assert!(Arc::ptr_eq(&grep, &server.grep_index_context().unwrap().0));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabling_grep_index_preserves_directory_execution_policy_on_noop_and_replay() {
    let profile = tempfile::tempdir().unwrap();
    let dir = TestDir::new("grep-policy", "source.rs");
    let config_path = profile.path().join("config.toml");
    std::fs::write(
        &config_path,
        format!(
            "schemaVersion = {}\n[grep]\nbackend = 'ripgrep'\n",
            ash_config::CONFIG_FILE_SCHEMA_VERSION
        ),
    )
    .unwrap();
    let config = Arc::new(
        ConfigStore::open_with_paths(profile.path().join("config.sqlite3"), config_path).unwrap(),
    );
    let document = ash_config::DirConfigDocument {
        exec_policy: ash_config::DirExecPolicyConfig {
            rules: vec![ash_execpolicy::ExecPolicyRule::new(
                ash_execpolicy::ExecPolicyRuleId::new("dir-deny-shell"),
                ash_execpolicy::ExecPolicySelector::Any,
                ash_execpolicy::ExecPolicyEffect::Deny("directory restriction".into()),
            )],
        },
        ..Default::default()
    };
    let user = config.read_snapshot().unwrap();
    let scope = ash_config::DirConfigScope::new(dir.root().id());
    let resolved = ash_config::resolve_scoped_config(
        &user,
        Some(ash_config::DirConfigInput::new(
            &scope,
            ash_config::DirConfigRevision::INITIAL,
            &document,
        )),
    )
    .unwrap();
    let server = server()
        .await
        .with_config_store(config.clone())
        .with_environment_config(&resolved.values)
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .initialize_local_dir_root(
            dir.path.clone(),
            crate::local::InitialDirGrantPolicy::HostConfiguration,
        )
        .await
        .unwrap();
    crate::tests::create_policy_probe_thread(server.threads()).await;
    let original_revision = server.turn_executor_snapshot().policy_revision();
    let assert_denied = async |id: &str| {
        let registry = &server
            .local_environment_host
            .as_ref()
            .unwrap()
            .tools
            .reloadable;
        let call = ash_protocol::ToolCall {
            id: ash_protocol::ToolCallId::new(id).unwrap(),
            name: ash_protocol::ToolName::new("shell-command").unwrap(),
            arguments: serde_json::json!({
                "program": std::env::current_exe().unwrap(), "arguments": [], "working_directory": "."
            }),
        };
        let review = registry
            .tools()
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await
            .unwrap();
        assert!(matches!(
            registry
                .policy()
                .decide_async(None,&review,&ash_async_utils::CancellationSource::new().token()).await
                .unwrap(),
            ExecutionDecision::Block(ash_action_policy::BlockReason::DeterministicRule { reason, .. })
                if reason.contains("directory restriction")
        ));
    };
    assert_denied("before-disable").await;
    let mut connection = server.connection();
    let initialized = server.handle_json(&mut connection, r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#).await;
    assert!(initialized.contains("\"result\""));
    for id in [2, 3] {
        let result: serde_json::Value = serde_json::from_str(
            &server.handle_json(
                &mut connection,
                &serde_json::json!({
                    "jsonrpc": "2.0", "id": id, "method": "grep/index/disableAndDelete",
                    "params": {"commandId": "disable-grep", "expectedRevision": user.revision.get()}
                })
                .to_string(),
            ).await,
        )
        .unwrap();
        assert!(result.get("error").is_none(), "{result}");
        assert_eq!(result["result"]["config"]["revision"], user.revision.get());
        assert_eq!(
            server.turn_executor_snapshot().policy_revision(),
            original_revision
        );
        assert_denied(&format!("after-disable-{id}")).await;
    }
    assert_eq!(config.read_snapshot().unwrap().revision, user.revision);
}

impl AppServer {
    pub(crate) fn test_action_policy_revision(&self) -> String {
        self.turn_executor_snapshot().policy_revision()
    }

    pub(crate) async fn test_local_shell_policy_decision(
        &self,
    ) -> Result<ash_action_policy::ExecutionDecision, core_api::CoreError> {
        // Prepared calls retain their original policy generation; each probe is a new call.
        static NEXT_PROBE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let registry = &self
            .local_environment_host
            .as_ref()
            .unwrap()
            .tools
            .reloadable;
        let call = ash_protocol::ToolCall {
            id: ash_protocol::ToolCallId::new(format!(
                "directory-config-policy-probe-{}",
                NEXT_PROBE.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ))
            .unwrap(),
            name: ash_protocol::ToolName::new("shell-command").unwrap(),
            arguments: serde_json::json!({
                "program": std::env::current_exe().unwrap(), "arguments": [], "working_directory": "."
            }),
        };
        let review = registry
            .tools()
            .prepare_with_facts(&call, &ash_core::ToolExecutionFacts::test_turn())
            .await?;
        registry
            .policy()
            .decide_async(
                None,
                &review,
                &ash_async_utils::CancellationSource::new().token(),
            )
            .await
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_semantic_rebuild_preserves_tools_watcher_and_indexing_job() {
    let profile = tempfile::tempdir().unwrap();
    let dir = TestDir::new("semantic-rebuild", "source.rs");
    let models = crate::CodebaseModels::new(
        ash_codebase::EmbeddingIndexKey::new("rebuild-test-v1").unwrap(),
        Arc::new(PermissionBoundSemanticEmbedding),
    );
    let server = server()
        .await
        .with_state_runtime(Arc::new(
            ash_state::StateRuntime::open(profile.path()).unwrap(),
        ))
        .with_codebase_models(models)
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .initialize_local_dir_root(
            dir.path.clone(),
            crate::local::InitialDirGrantPolicy::HostConfiguration,
        )
        .await
        .unwrap();
    let semantic = server.codebase_semantic_service().unwrap();
    let job = server.codebase_semantic_job().unwrap();
    let catalog = server
        .local_environment_host
        .as_ref()
        .unwrap()
        .tools
        .definitions();
    let policy = server.turn_executor_snapshot().policy_revision();
    let codebase = server.codebase_service().unwrap();
    let path = codebase.store().database_path().unwrap().to_path_buf();
    let saved = path.with_extension("saved");
    // Unix permits renaming an open database. Existing services keep their connection,
    // while opening the replacement vector store fails against a directory at that path.
    std::fs::rename(&path, &saved).unwrap();
    std::fs::create_dir(&path).unwrap();
    let result = server
        .environment_runtime_control()
        .unwrap()
        .reconcile_codebase_runtime()
        .await;
    std::fs::remove_dir(&path).unwrap();
    std::fs::rename(&saved, &path).unwrap();
    assert!(
        matches!(result, Err(EnvironmentRuntimeError::Failed(message)) if message.contains("vector data"))
    );
    assert_eq!(
        server
            .local_environment_host
            .as_ref()
            .unwrap()
            .tools
            .definitions(),
        catalog
    );
    assert_eq!(server.turn_executor_snapshot().policy_revision(), policy);
    assert!(Arc::ptr_eq(
        &semantic,
        &server.codebase_semantic_service().unwrap()
    ));
    assert!(Arc::ptr_eq(&job, &server.codebase_semantic_job().unwrap()));
    assert!(
        server
            .environment_runtime
            .read()
            .unwrap()
            .workspace
            ._file_system_watcher
            .is_some()
    );
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_codebase_runtime()
        .await
        .unwrap();
    assert!(!Arc::ptr_eq(
        &semantic,
        &server.codebase_semantic_service().unwrap()
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn semantic_rebuild_releases_directory_gate_before_joining_retired_watcher() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    struct BlockedChanges {
        entered: std::sync::mpsc::Sender<()>,
        release: Mutex<std::sync::mpsc::Receiver<()>>,
    }
    impl super::super::fs_watcher::SessionDirFileChangeSink for BlockedChanges {
        fn session_files_changed(
            &self,
            _: &SessionId,
            _: &Path,
            _: &ash_app_server_protocol::protocol::fs::FsChanged,
        ) {
            self.entered.send(()).unwrap();
            self.release.lock().unwrap().recv().unwrap();
        }
    }

    let dir = TestDir::new("retired-watcher", "source.rs");
    let server = Arc::new(
        server()
            .await
            .with_local_environment_host(None, host_policy())
            .await
            .unwrap(),
    );
    server
        .activate_local_dirs(vec![("folder".into(), dir.authorization())])
        .await
        .unwrap();
    let (entered, entered_rx) = std::sync::mpsc::channel();
    let (release, release_rx) = std::sync::mpsc::channel();
    let watcher = FileSystemWatcher::start_for_session_directory(
        test_host.handle(),
        dir.authorization().dir().clone(),
        Arc::clone(&server.updates),
        SessionId::new("blocked-watcher").unwrap(),
        Arc::new(BlockedChanges {
            entered,
            release: Mutex::new(release_rx),
        }),
    )
    .unwrap();
    entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let previous = server
        .environment_runtime
        .write()
        .unwrap()
        .workspace
        ._file_system_watcher
        .replace(watcher);
    drop(previous);
    let tools = Arc::clone(&server.local_environment_host.as_ref().unwrap().tools);
    let generation = tools.state.lock().unwrap().registry_generation;
    let control = server.environment_runtime_control().unwrap();
    let rebuilding = tokio::spawn(async move { control.reconcile_codebase_runtime().await });
    let deadline = Instant::now() + Duration::from_secs(5);
    while tools.state.lock().unwrap().registry_generation == generation && Instant::now() < deadline
    {
        std::thread::yield_now();
    }
    let (bound, bound_rx) = std::sync::mpsc::channel();
    let binding_server = Arc::clone(&server);
    let authorization = dir.authorization();
    let binding = tokio::spawn(async move {
        bound
            .send(
                binding_server
                    .activate_local_dirs(vec![("folder".into(), authorization)])
                    .await,
            )
            .unwrap();
    });
    let result = bound_rx.recv_timeout(Duration::from_secs(5));
    // Release the owned worker before asserting so the failing version also exits cleanly.
    release.send(()).unwrap();
    rebuilding.await.unwrap().unwrap();
    binding.await.unwrap();
    assert!(
        result.is_ok(),
        "another window must bind while the retired watcher is busy"
    );
    result.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_grants_protocol_requires_the_canonical_product_host_capability() {
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let server = server().await.with_config_store(config);
    let next_request = AtomicUsize::new(1);
    let rpc = async |connection: &mut ConnectionState, method: &str, params: serde_json::Value| {
        serde_json::from_str::<serde_json::Value>(
            &server.handle_json(
                connection,
                &serde_json::json!({
                    "jsonrpc":"2.0", "id":next_request.fetch_add(1, Ordering::Relaxed), "method":method, "params":params,
                })
                .to_string(),
            ).await,
        )
        .unwrap()
    };
    let initialize = |capabilities| serde_json::json!({"clientInfo":{"name":"fixture","version":"1"}, "capabilities":capabilities});
    let mut untrusted = server.connection();
    assert_eq!(
        rpc(
            &mut untrusted,
            "initialize",
            initialize(serde_json::json!({"directoryGrantsHost":{"version":1}}))
        )
        .await["error"]["message"],
        "PermissionRequired"
    );
    let mut invalid = server.product_host_connection();
    assert_eq!(
        rpc(
            &mut invalid,
            "initialize",
            initialize(serde_json::json!({"directoryGrantsHost":{"version":2}}))
        )
        .await["error"]["code"],
        -32602
    );
    for capabilities in [
        serde_json::json!({}),
        serde_json::json!({"dirPermissionsHost":{"version":1}}),
    ] {
        let mut connection = server.product_host_connection();
        assert!(
            rpc(&mut connection, "initialize", initialize(capabilities))
                .await
                .get("error")
                .is_none()
        );
        assert_eq!(
            rpc(
                &mut connection,
                "config/directoryGrants/list",
                serde_json::json!({})
            )
            .await["error"]["message"],
            "PermissionRequired"
        );
    }
    let mut product = server.product_host_connection();
    assert!(
        rpc(
            &mut product,
            "initialize",
            initialize(serde_json::json!({"directoryGrantsHost":{"version":1}}))
        )
        .await
        .get("error")
        .is_none()
    );
    assert_eq!(
        rpc(
            &mut product,
            "config/directoryGrants/list",
            serde_json::json!({})
        )
        .await["result"]["entries"],
        serde_json::json!([])
    );
    for action in ["read", "list", "set", "forget"] {
        assert_eq!(
            rpc(
                &mut product,
                &format!("config/dirPermissions/{action}"),
                serde_json::json!({})
            )
            .await["error"]["code"],
            -32601
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_grants_protocol_preserves_legacy_profiles_precise_grants_and_revisions() {
    let dir = TestDir::new("canonical-directory-grants", "readable.txt");
    let root = dir.root();
    let profile = tempfile::tempdir().unwrap();
    let database = profile.path().join("config.sqlite3");
    // The storage key remains compatible although all live RPC names change.
    std::fs::write(database.with_extension("toml"), format!("schemaVersion = 10\n[dirPermissions.entries]\n\"{}\" = [\"readFiles\", \"useLanguageServices\"]\n", root.id())).unwrap();
    let config = Arc::new(ConfigStore::open(&database).unwrap());
    let server = server()
        .await
        .with_config_store(Arc::clone(&config))
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    let next_request = AtomicUsize::new(1);
    let rpc = async |connection: &mut ConnectionState, method: &str, params: serde_json::Value| {
        serde_json::from_str::<serde_json::Value>(
            &server.handle_json(
                connection,
                &serde_json::json!({
                    "jsonrpc":"2.0", "id":next_request.fetch_add(1, Ordering::Relaxed), "method":method, "params":params,
                })
                .to_string(),
            ).await,
        )
        .unwrap()
    };
    assert!(rpc(&mut connection, "initialize", serde_json::json!({"clientInfo":{"name":"fixture","version":"1"},"capabilities":{"directoryGrantsHost":{"version":1}}})).await.get("error").is_none());
    let listed = rpc(
        &mut connection,
        "config/directoryGrants/list",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(
        listed["result"]["entries"][0]["permissions"],
        serde_json::json!(["readFiles", "useLanguageServices"])
    );
    let revision = listed["result"]["revision"].as_u64().unwrap();
    let read = rpc(
        &mut connection,
        "config/directoryGrants/read",
        serde_json::json!({"path":dir.path.join(".")}),
    )
    .await;
    assert_eq!(read["result"]["dir"], root.id().to_string());
    assert_eq!(
        read["result"]["permissions"],
        listed["result"]["entries"][0]["permissions"]
    );
    let invalid = rpc(
        &mut connection,
        "config/directoryGrants/set",
        serde_json::json!({"commandId":"invalid-grant","expectedRevision":revision,"path":dir.path,"permissions":["futurePermission"]}),
    ).await;
    assert_eq!(invalid["error"]["code"], -32602);
    assert_eq!(config.read_snapshot().unwrap().revision.get(), revision);
    for (command_id, path, permissions) in [
        (
            "duplicate-capabilities",
            dir.path.clone(),
            serde_json::json!(["readFiles", "readFiles"]),
        ),
        (
            "relative-profile-path",
            PathBuf::from("relative"),
            serde_json::json!(["readFiles"]),
        ),
        (
            "empty-profile-path",
            PathBuf::new(),
            serde_json::json!(["readFiles"]),
        ),
    ] {
        let invalid = rpc(
            &mut connection,
            "config/directoryGrants/set",
            serde_json::json!({
                "commandId":command_id, "expectedRevision":revision, "path":path, "permissions":permissions,
            }),
        ).await;
        assert_eq!(invalid["error"]["code"], -32602);
        assert_eq!(config.read_snapshot().unwrap().revision.get(), revision);
    }
    for (path, permissions) in [
        (
            dir.path.clone(),
            serde_json::json!(["readFiles", "readFiles"]),
        ),
        (PathBuf::from("relative"), serde_json::json!(["readFiles"])),
    ] {
        let invalid = rpc(
            &mut connection,
            "env/dirs/set",
            serde_json::json!({"dirs":[{
                "id":"workspace", "path":path, "grant":{
                    "type":"user", "commandId":"invalid-environment-grant",
                    "expectedRevision":revision, "permissions":permissions
                }
            }]}),
        )
        .await;
        assert_eq!(invalid["error"]["code"], -32602);
        assert_eq!(config.read_snapshot().unwrap().revision.get(), revision);
    }
    let permissions = serde_json::json!(["readFiles", "executeCommands", "useLanguageServices"]);
    let request = serde_json::json!({"commandId":"set-precise-grant","expectedRevision":revision,"path":dir.path,"permissions":permissions});
    let saved = rpc(
        &mut connection,
        "config/directoryGrants/set",
        request.clone(),
    )
    .await;
    assert_eq!(saved["result"]["disposition"], "updated");
    let saved_revision = saved["result"]["revision"].as_u64().unwrap();
    let replayed = rpc(&mut connection, "config/directoryGrants/set", request).await;
    assert_eq!(replayed["result"]["disposition"], "replayed");
    assert_eq!(replayed["result"]["revision"], saved_revision);
    assert_eq!(
        rpc(
            &mut connection,
            "config/directoryGrants/read",
            serde_json::json!({"path":dir.path})
        )
        .await["result"]["permissions"],
        permissions
    );
    let stale = rpc(
        &mut connection,
        "config/directoryGrants/set",
        serde_json::json!({"commandId":"stale-grant","expectedRevision":revision,"path":dir.path,"permissions":[]}),
    ).await;
    assert_eq!(stale["error"]["message"], "ConfigRevisionConflict");
    assert_eq!(
        config.read_snapshot().unwrap().revision.get(),
        saved_revision
    );
    let empty = rpc(
        &mut connection,
        "config/directoryGrants/set",
        serde_json::json!({"commandId":"empty-grant","expectedRevision":saved_revision,"path":dir.path,"permissions":[]}),
    ).await;
    let empty_revision = empty["result"]["revision"].as_u64().unwrap();
    assert_eq!(
        rpc(
            &mut connection,
            "config/directoryGrants/read",
            serde_json::json!({"path":dir.path})
        )
        .await["result"]["permissions"],
        serde_json::json!([])
    );
    // The environment may replay the same durable command after another client revoked its permissions.
    let rebound = rpc(
        &mut connection,
        "env/dirs/set",
        serde_json::json!({"dirs":[{
            "id":"workspace", "path":dir.path, "grant":{
                "type":"user", "commandId":"set-precise-grant", "expectedRevision":revision, "permissions":permissions
            }
        }]}),
    ).await;
    assert_eq!(
        rebound["result"]["dirs"][0]["permissions"],
        serde_json::json!([]),
        "{rebound}"
    );
    assert_eq!(
        rpc(
            &mut connection,
            "config/directoryGrants/forget",
            serde_json::json!({"commandId":"forget-grant","expectedRevision":empty_revision,"dir":root.id()})
        ).await["result"]["disposition"],
        "updated"
    );
    assert!(
        rpc(
            &mut connection,
            "config/directoryGrants/read",
            serde_json::json!({"path":dir.path})
        )
        .await["result"]
            .get("permissions")
            .is_none()
    );
    assert!(
        rpc(
            &mut connection,
            "config/directoryGrants/list",
            serde_json::json!({})
        )
        .await["result"]["entries"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let persisted = std::fs::read_to_string(database.with_extension("toml")).unwrap();
    assert!(persisted.contains("[directoryGrants"));
    assert!(!persisted.contains("dirPermissions"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn precise_language_and_watcher_grants_are_enforced_by_the_backend() {
    let directory = TestDir::new("precise-runtime-grants", "main.rs");
    let config = Arc::new(ConfigStore::open(directory.path.join("config.sqlite3")).unwrap());
    let grant = |id: &str, permissions| {
        config
            .apply(ConfigCommandRequest {
                command_id: CommandId::new(id).unwrap(),
                expected_revision: config.read_snapshot().unwrap().revision,
                command: UserConfigCommand::SetDirectoryGrant {
                    dir: directory.root().id(),
                    permissions,
                    display_path: None,
                },
            })
            .unwrap();
    };
    grant(
        "execute-without-language",
        Permissions::new([
            Permission::ReadFiles,
            Permission::SearchFiles,
            Permission::BrowseFiles,
            Permission::InspectRepository,
            Permission::ExecuteCommands,
        ]),
    );
    let server = server()
        .await
        .with_config_store(config.clone())
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(config.clone()))
        .await
        .unwrap();
    server
        .switch_local_dir_root(directory.path.clone())
        .await
        .unwrap();
    assert!(server.language_dir_root_for(None, None).await.is_err());
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_codebase_runtime()
        .await
        .unwrap();
    assert!(
        server
            .environment_runtime
            .read()
            .unwrap()
            .workspace
            ._file_system_watcher
            .is_none()
    );
    grant(
        "allow-language",
        Permissions::new([
            Permission::ReadFiles,
            Permission::SearchFiles,
            Permission::BrowseFiles,
            Permission::InspectRepository,
            Permission::ExecuteCommands,
            Permission::UseLanguageServices,
        ]),
    );
    server
        .reconcile_active_directory_grant(&config.read_snapshot().unwrap().values)
        .await
        .unwrap();
    assert!(server.language_dir_root_for(None, None).await.is_ok());
    grant(
        "revoke-language",
        Permissions::new([Permission::ReadFiles, Permission::ExecuteCommands]),
    );
    server
        .reconcile_active_directory_grant(&config.read_snapshot().unwrap().values)
        .await
        .unwrap();
    assert!(server.language_dir_root_for(None, None).await.is_err());
    let runtime = server.environment_runtime.read().unwrap();
    assert!(runtime.workspace.codebase.is_none());
    assert!(runtime.workspace.symbol_index.is_none());
    assert!(runtime.workspace.cloud_codebase.is_none());
}

struct PermissionRequestModel {
    extra: std::path::PathBuf,
    requests: Mutex<Vec<ash_protocol::ModelRequest>>,
}

impl core_api::ModelService for PermissionRequestModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let mut requests = self.requests.lock().unwrap();
            let step = requests.len();
            requests.push(request.clone());
            let output = match step {
                0 => vec![ash_protocol::ResponseItem::ToolCall(
                    ash_protocol::ToolCall {
                        id: ash_protocol::ToolCallId::new("request-extra-permissions").unwrap(),
                        name: ash_protocol::ToolName::new("request_permissions").unwrap(),
                        arguments: serde_json::json!({"duration":"session","directories":[{"path":self.extra,"permissions":["readFiles","writeFiles"]}],"network_hosts":[],"reason":"Read the selected extra directory"}),
                    },
                )],
                1 => vec![ash_protocol::ResponseItem::ToolCall(
                    ash_protocol::ToolCall {
                        id: ash_protocol::ToolCallId::new("read-approved-extra").unwrap(),
                        name: ash_protocol::ToolName::new("read_file").unwrap(),
                        arguments: serde_json::json!({"path":self.extra.join("file"),"offset":null,"limit":null}),
                    },
                )],
                2 => vec![ash_protocol::ResponseItem::ToolCall(
                    ash_protocol::ToolCall {
                        id: ash_protocol::ToolCallId::new("write-unapproved-extra").unwrap(),
                        name: ash_protocol::ToolName::new("write_file").unwrap(),
                        arguments: serde_json::json!({"path":self.extra.join("file"),"content":"unauthorized"}),
                    },
                )],
                _ => vec![ash_protocol::ResponseItem::Text("done".into())],
            };
            Ok(ash_protocol::ModelResponse {
                output,
                usage: None,
                billing: None,
                stop_reason: ash_protocol::StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn permission_requests_follow_core_interaction_enforce_subset_and_expire_on_completion() {
    let main = tempfile::tempdir().unwrap();
    let extra = tempfile::tempdir().unwrap();
    std::fs::write(extra.path().join("file"), "approved read").unwrap();
    let model = Arc::new(PermissionRequestModel {
        extra: extra.path().to_path_buf(),
        requests: Mutex::new(Vec::new()),
    });
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let server = AppServer::new(threads, model.clone(), ash_app_server_diff::compute)
        .await
        .unwrap()
        .with_ephemeral_environment_state()
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .switch_local_dir_root(main.path().to_path_buf())
        .await
        .unwrap();
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("permission-create-thread").unwrap(),
            title: "permissions".into(),
        })
        .await
        .unwrap();
    let executor = server.turn_executor_snapshot();
    let turn = server
        .admit_bound_turn(
            &thread.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("permission-start").unwrap(),
                expected_sequence: SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                policy_revision: executor.policy_revision(),
                approval_mode: ash_protocol::ApprovalMode::BypassPermissions,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: Some(executor.tool_profile_snapshot().unwrap()),
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "Read the extra directory".into(),
                }],
            },
            None,
            crate::client_host::TextDocumentMode::FileSystem,
        )
        .await
        .unwrap()
        .turn_id;
    executor.start(&thread.thread_id, &turn).await.unwrap();
    let wait = async |status| {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let snapshot = server.threads.read_thread(&thread.thread_id).await.unwrap();
            if snapshot.turns.last().unwrap().status == status {
                break snapshot;
            }
            assert!(
                Instant::now() < deadline,
                "permission Turn did not reach {status:?}: {:?}",
                snapshot.turns.last().unwrap()
            );
            std::thread::yield_now();
        }
    };
    let waiting = wait(ash_protocol::TurnStatus::WaitingForUserInput).await;
    let interaction = waiting
        .turns
        .last()
        .unwrap()
        .pending_interaction
        .as_ref()
        .unwrap();
    let ash_protocol::AgentRequest::Permissions { request } = &interaction.request else {
        panic!("Core must expose a permission request");
    };
    let invalid = ash_protocol::PermissionResponse {
        duration: ash_protocol::PermissionGrantDuration::Session,
        directories: vec![ash_protocol::RequestedDirectoryGrant {
            path: request.directories[0].path.clone(),
            permissions: vec![Permission::ExecuteCommands],
        }],
        network_hosts: Vec::new(),
    };
    let respond = |id: &str, response| {
        server.threads.resolve_turn_interaction(
            &thread.thread_id,
            core_api::ResolveTurnInteractionRequest {
                turn_id: turn.clone(),
                command_id: CommandId::new(id).unwrap(),
                expected_sequence: SequenceExpectation::Any,
                request_id: interaction.request_id.clone(),
                response: ash_protocol::AgentResponse::Permissions { response },
            },
        )
    };
    assert!(respond("permission-invalid", invalid).await.is_err());
    respond(
        "permission-subset",
        ash_protocol::PermissionResponse {
            duration: ash_protocol::PermissionGrantDuration::Turn,
            directories: vec![ash_protocol::RequestedDirectoryGrant {
                path: request.directories[0].path.clone(),
                permissions: vec![Permission::ReadFiles],
            }],
            network_hosts: Vec::new(),
        },
    )
    .await
    .unwrap();
    let completed = wait(ash_protocol::TurnStatus::Completed).await;
    let results = serde_json::to_string(&completed.items).unwrap();
    assert!(results.contains("approved read"), "{results}");
    assert!(
        results.contains("outside the authorized directories")
            || results.contains("directory permission required")
    );
    assert_eq!(
        std::fs::read_to_string(extra.path().join("file")).unwrap(),
        "approved read"
    );
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if server
            .environment_runtime
            .read()
            .unwrap()
            .dir_grants
            .requested_authorizations(
                &completed.session_id,
                &thread.thread_id,
                &turn,
                Permission::ReadFiles,
            )
            .is_empty()
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "completed Turn did not revoke its permission leases"
        );
        std::thread::yield_now();
    }
}

#[cfg(unix)]
struct ReusableApprovalModel {
    step: Mutex<usize>,
}
#[cfg(unix)]
impl core_api::ModelService for ReusableApprovalModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let alias = crate::execution_environments::config_tests::single_alias(request);
            let mut step = self.step.lock().unwrap();
            let output = if *step < 3 {
                vec![ash_protocol::ResponseItem::ToolCall(
                    ash_protocol::ToolCall {
                        id: ash_protocol::ToolCallId::new(format!("reusable-action-{}", *step))
                            .unwrap(),
                        name: ash_protocol::ToolName::new("environment").unwrap(),
                        arguments: serde_json::json!({"environment":alias, "operation":{"type":"command","program":"/bin/echo", "arguments":[if *step < 2 { "same" } else { "different" }], "cwd":".", "timeout_millis":10000}}),
                    },
                )]
            } else {
                vec![ash_protocol::ResponseItem::Text("done".into())]
            };
            *step += 1;
            Ok(ash_protocol::ModelResponse {
                output,
                usage: None,
                billing: None,
                stop_reason: ash_protocol::StopReason::Completed,
            })
        })
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reusable_approvals_follow_core_and_bind_the_exact_action() {
    for decision in [
        ash_protocol::ActionApprovalDecision::ApproveForSession,
        ash_protocol::ActionApprovalDecision::ApproveAndSaveRule,
    ] {
        let directory = tempfile::tempdir().unwrap();
        let store = Arc::new(ConfigStore::open(directory.path().join("config.db")).unwrap());
        let model = Arc::new(ReusableApprovalModel {
            step: Mutex::new(0),
        });
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        )));
        let server = AppServer::new(threads, model, ash_app_server_diff::compute)
            .await
            .unwrap()
            .with_ephemeral_environment_state()
            .with_config_store(store.clone())
            .with_local_environment_host(None, host_policy())
            .await
            .unwrap();
        server
            .activate_local_dirs(vec![(
                "primary".into(),
                Grant::for_environment(
                    Dir::open_local(directory.path()).unwrap(),
                    GrantSource::HostConfiguration,
                    Permissions::new([
                        Permission::ReadFiles,
                        Permission::WriteFiles,
                        Permission::BrowseFiles,
                        Permission::ExecuteCommands,
                    ]),
                ),
            )])
            .await
            .unwrap();
        let environment = Arc::new(
            exec_server::LocalEnvironment::open(
                "worker".into(),
                directory.path(),
                exec_server_protocol::FileAccess::ReadWrite,
                exec_server_protocol::NetworkAccess::Denied,
                Arc::new(mxc_sandbox::MxcSandbox::new(
                    ash_install_context::InstallContext::current(),
                )),
            )
            .unwrap(),
        );
        let server = server
            .with_execution_environments(vec![exec_server::ExecutionEnvironment::Local(
                environment,
            )])
            .unwrap();
        let thread = server
            .start_thread(StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent: None,
                command_id: CommandId::new("reusable-thread").unwrap(),
                title: "approvals".into(),
            })
            .await
            .unwrap();
        let executor = server.turn_executor_snapshot();
        let turn = server
            .admit_bound_turn(
                &thread.thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                    command_id: CommandId::new("reusable-turn").unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    policy_revision: executor.policy_revision(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: Some(executor.tool_profile_snapshot().unwrap()),
                    activated_skills: vec![],
                    input: vec![UserInput::Text {
                        text: "Run exact actions".into(),
                    }],
                },
                None,
                crate::client_host::TextDocumentMode::FileSystem,
            )
            .await
            .unwrap()
            .turn_id;
        let wait = async |status| {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                let snapshot = server.threads.read_thread(&thread.thread_id).await.unwrap();
                if snapshot.turns.last().unwrap().status == status {
                    break snapshot;
                }
                assert!(
                    Instant::now() < deadline,
                    "approval Turn did not reach {status:?}: {:?}",
                    snapshot
                        .items
                        .iter()
                        .filter(|item| matches!(item, ash_protocol::ThreadItem::ToolResult { .. }))
                        .collect::<Vec<_>>()
                );
                std::thread::yield_now();
            }
        };
        executor.start(&thread.thread_id, &turn).await.unwrap();
        let waiting = wait(ash_protocol::TurnStatus::WaitingForApproval).await;
        let interaction = waiting
            .turns
            .last()
            .unwrap()
            .pending_interaction
            .as_ref()
            .unwrap();
        let ash_protocol::AgentRequest::Approval { request } = &interaction.request else {
            panic!("expected approval");
        };
        assert!(request.allowed_decisions.contains(&decision));
        assert_eq!(request.command.as_ref().unwrap().program, "/bin/echo");
        server
            .threads
            .resolve_turn_interaction(
                &thread.thread_id,
                core_api::ResolveTurnInteractionRequest {
                    turn_id: turn.clone(),
                    command_id: CommandId::new("reusable-approve").unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    request_id: interaction.request_id.clone(),
                    response: ash_protocol::AgentResponse::Approval {
                        response: ash_protocol::ActionApprovalResponse { decision },
                    },
                },
            )
            .await
            .unwrap();
        executor.resume(&thread.thread_id, &turn).await.unwrap();
        let waiting = wait(ash_protocol::TurnStatus::WaitingForApproval).await;
        let interaction = waiting
            .turns
            .last()
            .unwrap()
            .pending_interaction
            .as_ref()
            .unwrap();
        let ash_protocol::AgentRequest::Approval { request } = &interaction.request else {
            panic!("expected changed-action approval");
        };
        assert_eq!(request.command.as_ref().unwrap().arguments, ["different"]);
        assert_eq!(
            waiting.started_tool_calls.len(),
            2,
            "same action must reuse the exact approved authority"
        );
        if decision == ash_protocol::ActionApprovalDecision::ApproveAndSaveRule {
            assert_eq!(store.committed_snapshot().values.exec_policy.rules.len(), 1);
        } else {
            assert!(
                store
                    .committed_snapshot()
                    .values
                    .exec_policy
                    .rules
                    .is_empty()
            );
        }
        server
            .threads
            .resolve_turn_interaction(
                &thread.thread_id,
                core_api::ResolveTurnInteractionRequest {
                    turn_id: turn.clone(),
                    command_id: CommandId::new("reusable-decline").unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    request_id: interaction.request_id.clone(),
                    response: ash_protocol::AgentResponse::Approval {
                        response: ash_protocol::ActionApprovalResponse {
                            decision: ash_protocol::ActionApprovalDecision::Decline,
                        },
                    },
                },
            )
            .await
            .unwrap();
        executor.resume(&thread.thread_id, &turn).await.unwrap();
        let complete = wait(ash_protocol::TurnStatus::Completed).await;
        assert_eq!(complete.started_tool_calls.len(), 2);
    }
}

#[cfg(unix)]
struct RemoteNetworkModel {
    url: String,
    step: Mutex<usize>,
}
#[cfg(unix)]
impl core_api::ModelService for RemoteNetworkModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let alias = crate::execution_environments::config_tests::single_alias(request);
            let mut step = self.step.lock().unwrap();
            let output = if *step == 0 {
                vec![ash_protocol::ResponseItem::ToolCall(
                    ash_protocol::ToolCall {
                        id: ash_protocol::ToolCallId::new("remote-network-command").unwrap(),
                        name: ash_protocol::ToolName::new("environment").unwrap(),
                        arguments: serde_json::json!({"environment":alias, "operation":{"type":"command","program":"/usr/bin/curl",
                "arguments":["--silent","--show-error","--max-time","15",self.url], "cwd":".", "timeout_millis":20000}}),
                    },
                )]
            } else {
                vec![ash_protocol::ResponseItem::Text("done".into())]
            };
            *step += 1;
            Ok(ash_protocol::ModelResponse {
                output,
                usage: None,
                billing: None,
                stop_reason: ash_protocol::StopReason::Completed,
            })
        })
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_network_connections_require_the_exact_core_approval_before_upstream_io() {
    use std::io::Read;
    use std::io::Write;
    for allow in [false, true] {
        let target = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        target.set_nonblocking(true).unwrap();
        let address = target.local_addr().unwrap();
        let contacted = Arc::new(AtomicUsize::new(0));
        let stopped = Arc::new(AtomicBool::new(false));
        let target_contacts = contacted.clone();
        let target_stopped = stopped.clone();
        let target_worker = std::thread::spawn(move || {
            while !target_stopped.load(Ordering::SeqCst) {
                match target.accept() {
                    Ok((mut connection, _)) => {
                        target_contacts.fetch_add(1, Ordering::SeqCst);
                        connection
                            .set_read_timeout(Some(Duration::from_secs(5)))
                            .unwrap();
                        let mut bytes = [0; 4096];
                        let _ = connection.read(&mut bytes);
                        connection.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 15\r\nConnection: close\r\n\r\nremote-approved").unwrap();
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(error) => panic!("target listener failed: {error}"),
                }
            }
        });
        let directory = tempfile::tempdir().unwrap();
        let store = Arc::new(ConfigStore::open(directory.path().join("config.db")).unwrap());
        store
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("require-network-approval").unwrap(),
                expected_revision: ConfigRevision::new(0),
                command: UserConfigCommand::UpsertExecPolicyRule {
                    rule: ash_execpolicy::ExecPolicyRule::new(
                        ash_execpolicy::ExecPolicyRuleId::new("observed-target"),
                        ash_execpolicy::ExecPolicySelector::Network {
                            protocol: None,
                            host: ash_execpolicy::HostMatcher::exact("127.0.0.1"),
                            port: Some(address.port()),
                        },
                        ash_execpolicy::ExecPolicyEffect::RequireApproval,
                    ),
                },
            })
            .unwrap();
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        )));
        let server = AppServer::new(
            threads,
            Arc::new(RemoteNetworkModel {
                url: format!("http://{address}/"),
                step: Mutex::new(0),
            }),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap()
        .with_ephemeral_environment_state()
        .with_config_store(store)
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
        server
            .activate_local_dirs(vec![(
                "primary".into(),
                Grant::for_environment(
                    Dir::open_local(directory.path()).unwrap(),
                    GrantSource::HostConfiguration,
                    Permissions::new([
                        Permission::ReadFiles,
                        Permission::WriteFiles,
                        Permission::BrowseFiles,
                        Permission::ExecuteCommands,
                    ]),
                ),
            )])
            .await
            .unwrap();
        let environment = Arc::new(
            exec_server::LocalEnvironment::open(
                "network-worker".into(),
                directory.path(),
                exec_server_protocol::FileAccess::ReadWrite,
                exec_server_protocol::NetworkAccess::Allowed,
                Arc::new(mxc_sandbox::MxcSandbox::new(
                    ash_install_context::InstallContext::current(),
                )),
            )
            .unwrap(),
        );
        let token = "b2".repeat(32);
        let listener =
            exec_server::ExecListener::bind("127.0.0.1:0".parse().unwrap(), &token, environment)
                .unwrap();
        let client = exec_server::ExecClient::connect(
            exec_server::RemoteEndpoint::new(listener.address(), token).unwrap(),
        )
        .unwrap();
        let server = server
            .with_execution_environments(vec![exec_server::ExecutionEnvironment::Remote(client)])
            .unwrap();
        let thread = server
            .start_thread(StartThreadRequest {
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent: None,
                command_id: CommandId::new("remote-network-thread").unwrap(),
                title: "network".into(),
            })
            .await
            .unwrap();
        let executor = server.turn_executor_snapshot();
        let turn = server
            .admit_bound_turn(
                &thread.thread_id,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                    command_id: CommandId::new("remote-network-turn").unwrap(),
                    expected_sequence: SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    policy_revision: executor.policy_revision(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: Some(executor.tool_profile_snapshot().unwrap()),
                    activated_skills: vec![],
                    input: vec![UserInput::Text {
                        text: "Contact this target".into(),
                    }],
                },
                None,
                crate::client_host::TextDocumentMode::FileSystem,
            )
            .await
            .unwrap()
            .turn_id;
        let wait = async |status| {
            let deadline = Instant::now() + Duration::from_secs(15);
            loop {
                let snapshot = server.threads.read_thread(&thread.thread_id).await.unwrap();
                if snapshot.turns.last().unwrap().status == status {
                    break snapshot;
                }
                assert!(
                    Instant::now() < deadline,
                    "network Turn did not reach {status:?}: {:?}",
                    snapshot
                        .items
                        .iter()
                        .filter(|item| matches!(item, ash_protocol::ThreadItem::ToolResult { .. }))
                        .collect::<Vec<_>>()
                );
                std::thread::yield_now();
            }
        };
        let respond = async |command: &str, request_id: ash_protocol::RequestId, decision| {
            server
                .threads
                .resolve_turn_interaction(
                    &thread.thread_id,
                    core_api::ResolveTurnInteractionRequest {
                        turn_id: turn.clone(),
                        command_id: CommandId::new(command).unwrap(),
                        expected_sequence: SequenceExpectation::Any,
                        request_id,
                        response: ash_protocol::AgentResponse::Approval {
                            response: ash_protocol::ActionApprovalResponse { decision },
                        },
                    },
                )
                .await
                .unwrap()
        };
        executor.start(&thread.thread_id, &turn).await.unwrap();
        let initial = wait(ash_protocol::TurnStatus::WaitingForApproval).await;
        respond(
            "approve-process",
            initial
                .turns
                .last()
                .unwrap()
                .pending_interaction
                .as_ref()
                .unwrap()
                .request_id
                .clone(),
            ash_protocol::ActionApprovalDecision::ApproveOnce,
        )
        .await;
        executor.resume(&thread.thread_id, &turn).await.unwrap();
        let pending = wait(ash_protocol::TurnStatus::WaitingForApproval).await;
        let interaction = pending
            .turns
            .last()
            .unwrap()
            .pending_interaction
            .as_ref()
            .unwrap();
        let ash_protocol::AgentRequest::Approval { request } = &interaction.request else {
            panic!("network approval required");
        };
        assert_eq!(request.capabilities.len(), 1);
        assert_eq!(
            request.capabilities[0].kind,
            ash_protocol::ActionApprovalCapabilityKind::Network
        );
        assert!(request.capabilities[0].scope.contains(&address.to_string()));
        assert_eq!(
            contacted.load(Ordering::SeqCst),
            0,
            "proxy must not connect upstream before the exact approval"
        );
        respond(
            "resolve-network",
            interaction.request_id.clone(),
            if allow {
                ash_protocol::ActionApprovalDecision::ApproveOnce
            } else {
                ash_protocol::ActionApprovalDecision::Decline
            },
        )
        .await;
        let completed = wait(ash_protocol::TurnStatus::Completed).await;
        let output = serde_json::to_string(&completed.items).unwrap();
        assert_eq!(contacted.load(Ordering::SeqCst), usize::from(allow));
        assert_eq!(output.contains("remote-approved"), allow);
        stopped.store(true, Ordering::SeqCst);
        target_worker.join().unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn capability_scoped_directory_startup_keeps_repository_watching_and_indexing_optional() {
    let primary = TestDir::new("command-only-primary", "main.rs");
    let secondary = TestDir::new("inspect-only-secondary", "other.rs");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let command_grant = || {
        Grant::for_environment(
            primary.root(),
            GrantSource::HostConfiguration,
            Permissions::new([
                Permission::ReadFiles,
                Permission::BrowseFiles,
                Permission::ExecuteCommands,
            ]),
        )
    };
    server
        .activate_local_dirs(vec![
            ("primary".into(), command_grant()),
            (
                "secondary".into(),
                Grant::for_environment(
                    secondary.root(),
                    GrantSource::HostConfiguration,
                    Permissions::new([
                        Permission::ReadFiles,
                        Permission::BrowseFiles,
                        Permission::InspectRepository,
                    ]),
                ),
            ),
        ])
        .await
        .unwrap();
    {
        let runtime = server.environment_runtime.read().unwrap();
        assert!(runtime.workspace.git.is_some());
        assert!(runtime.workspace._git_watcher.is_none());
        assert!(runtime.workspace.codebase.is_none());
        assert!(runtime.workspace.symbol_index.is_none());
        assert!(runtime.workspace._file_system_watcher.is_none());
    }
    server
        .activate_local_dirs(vec![("primary".into(), command_grant())])
        .await
        .unwrap();
    assert!(
        server
            .environment_runtime
            .read()
            .unwrap()
            .workspace
            .git
            .is_none()
    );
    server
        .activate_and_warm_dir_runtime(
            Grant::for_environment(
                primary.root(),
                GrantSource::HostConfiguration,
                Permissions::new([Permission::ReadFiles, Permission::BrowseFiles]),
            ),
            server.local_environment_host.as_ref().unwrap(),
        )
        .await
        .unwrap();
    let runtime = server.environment_runtime.read().unwrap();
    assert!(runtime.workspace.codebase.is_none());
    assert!(runtime.workspace.symbol_index.is_none());
}

async fn start_directory_approval(server: &AppServer) -> ash_protocol::ThreadId {
    let thread = server
        .start_thread(StartThreadRequest {
            access: ash_protocol::SessionAccess::Workspace,
            execution_target: None,
            branch_name: None,
            worktree_start: None,
            agent_id: None,
            agent: None,
            command_id: CommandId::new("directory-reopen-thread").unwrap(),
            title: "pending directory".into(),
        })
        .await
        .unwrap();
    let turn = server
        .threads
        .start_turn(
            &thread.thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("directory-reopen-turn").unwrap(),
                expected_sequence: SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "directory-policy".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "keep the pending approval".into(),
                }],
            },
        )
        .await
        .unwrap();
    server
        .threads
        .request_turn_interaction(
            &thread.thread_id,
            &turn.turn_id,
            ash_core::RequestTurnInteraction {
                request_id: ash_protocol::RequestId::new("directory-reopen-approval").unwrap(),
                item_id: None,
                request: ash_protocol::AgentRequest::Approval {
                    request: ash_protocol::ActionApprovalRequest {
                        action_digest: "a".repeat(64),
                        policy_revision: "directory-policy".into(),
                        capabilities: vec![ash_protocol::ActionApprovalCapability {
                            kind: ash_protocol::ActionApprovalCapabilityKind::Network,
                            scope: "example.test".into(),
                        }],
                        reason: "directory reopen regression".into(),
                        risk_assessment: None,
                        session_command_prefix: None,
                        sandbox_denial: None,
                        allowed_decisions: vec![
                            ash_protocol::ActionApprovalDecision::ApproveOnce,
                            ash_protocol::ActionApprovalDecision::Decline,
                        ],
                        command: None,
                    },
                },
                deadline: None,
            },
        )
        .await
        .unwrap();
    thread.thread_id
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_dirs_set_leaves_settled_thread_history_unloaded() {
    let folder = TestDir::new("directory-cold-history", "file.txt");
    let store = Arc::new(InMemoryThreadStore::default());
    let make_server = async || {
        AppServer::new(
            Arc::new(ThreadController::with_store(store.clone())),
            Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap()
        .with_ephemeral_environment_state()
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap()
    };
    let writer = make_server().await;
    let thread_id = start_directory_approval(&writer).await;
    let server = make_server().await;
    let bind_folder = async |server: &AppServer| {
        server
            .activate_local_dirs(vec![("folder".into(), folder.authorization())])
            .await
    };

    assert!(server.threads.list_loaded_threads().unwrap().is_empty());
    assert_eq!(
        bind_folder(&server).await,
        Err(EnvironmentRuntimeError::Busy)
    );
    let active = server.threads.read_thread(&thread_id).await.unwrap();
    server
        .threads
        .interrupt_turn(
            &thread_id,
            InterruptTurnRequest {
                command_id: CommandId::new("settle-directory-approval").unwrap(),
                expected_sequence: SequenceExpectation::Exact(active.sequence),
                turn_id: active.turns.last().unwrap().turn_id.clone(),
            },
        )
        .await
        .unwrap();

    let reopened = make_server().await;
    assert!(bind_folder(&reopened).await.is_ok());
    assert!(reopened.threads.list_loaded_threads().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_dirs_set_is_idempotent_while_approval_pending() {
    let first = TestDir::new("directory-reopen", "first.txt");
    let other = TestDir::new("directory-change", "other.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let mut connection = server.product_host_connection();
    server
        .handle_json(
            &mut connection,
            &serde_json::json!({
                "jsonrpc":"2.0", "id":1, "method":"initialize", "params": {
                    "clientInfo":{"name":"directory-reopen-test","version":"1"},
                    "capabilities":{"directoryGrantsHost":{"version":1}}
                }
            })
            .to_string(),
        )
        .await;
    let mut request = serde_json::json!({
        "jsonrpc":"2.0", "id":2, "method":"env/dirs/set", "params":{"dirs":[{
            "id":"folder", "path":first.path, "grant":{"type":"host","permissions":[
                "readFiles","writeFiles","executeCommands","watchFiles","browseFiles","searchFiles",
                "loadInstructions","loadConfig","discoverSkills","discoverMcp","useLanguageServices",
                "discoverHooks","discoverPlugins","inspectRepository","mutateRepository"
            ]}
        }]}
    });
    let initial: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(&mut connection, &request.to_string())
            .await,
    )
    .unwrap();
    assert!(initial.get("error").is_none(), "{initial}");
    let files = server
        .file_system_service_for(Some("folder"))
        .await
        .unwrap();
    let git = server
        .environment_runtime
        .read()
        .unwrap()
        .workspace
        .git
        .clone()
        .unwrap();
    let thread_id = start_directory_approval(&server).await;
    let before = server.threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(
        before.turns.last().unwrap().status,
        TurnStatus::WaitingForApproval
    );

    request["id"] = serde_json::json!(3);
    let repeated: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(&mut connection, &request.to_string())
            .await,
    )
    .unwrap();
    assert!(
        repeated.get("error").is_none(),
        "same authorized directory must reopen while approval is pending: {repeated}"
    );
    assert_eq!(repeated["result"], initial["result"]);
    assert!(Arc::ptr_eq(
        &files,
        &server
            .file_system_service_for(Some("folder"))
            .await
            .unwrap()
    ));
    assert!(Arc::ptr_eq(
        &git,
        server
            .environment_runtime
            .read()
            .unwrap()
            .workspace
            .git
            .as_ref()
            .unwrap()
    ));

    let revoked = first.authorization();
    revoked.revoke();
    for changed in [
        Vec::new(),
        vec![("folder".into(), revoked)],
        vec![("folder".into(), other.authorization())],
        vec![(
            "folder".into(),
            Grant::for_environment(
                first.root(),
                GrantSource::HostConfiguration,
                Permissions::new([Permission::ReadFiles]),
            ),
        )],
        vec![(
            "folder".into(),
            Grant::for_environment(
                first.root(),
                GrantSource::ExplicitUser,
                host_directory_capabilities(),
            ),
        )],
    ] {
        assert_eq!(
            server.activate_local_dirs(changed).await,
            Err(EnvironmentRuntimeError::Busy)
        );
    }
    let after = server.threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(after.sequence, before.sequence);
    assert_eq!(
        after.turns.last().unwrap().pending_interaction,
        before.turns.last().unwrap().pending_interaction
    );
    assert_eq!(
        after.turns.last().unwrap().status,
        TurnStatus::WaitingForApproval
    );
    assert!(Arc::ptr_eq(
        &files,
        &server
            .file_system_service_for(Some("folder"))
            .await
            .unwrap()
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn env_dirs_set_retains_existing_aliases_without_switching_pending_primary() {
    let first = TestDir::new("directory-alias-first", "first.txt");
    let second = TestDir::new("directory-alias-second", "second.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .activate_local_dirs(vec![
            ("workbench".into(), first.authorization()),
            ("second".into(), second.authorization()),
        ])
        .await
        .unwrap();
    let initial = server
        .activate_local_dirs(vec![
            ("sessions".into(), first.authorization()),
            ("second".into(), second.authorization()),
        ])
        .await
        .unwrap();
    let workbench_files = server
        .file_system_service_for(Some("workbench"))
        .await
        .unwrap();
    let sessions_files = server
        .file_system_service_for(Some("sessions"))
        .await
        .unwrap();
    let thread_id = start_directory_approval(&server).await;
    let repeated = server.activate_local_dirs(vec![
        ("sessions".into(), first.authorization()),
        ("second".into(), second.authorization()),
    ]);
    assert_eq!(repeated.await, Ok(initial));
    assert!(Arc::ptr_eq(
        &workbench_files,
        &server
            .file_system_service_for(Some("workbench"))
            .await
            .unwrap()
    ));
    assert!(Arc::ptr_eq(
        &sessions_files,
        &server
            .file_system_service_for(Some("sessions"))
            .await
            .unwrap()
    ));
    assert!(
        server
            .activate_local_dirs(vec![
                ("second".into(), second.authorization()),
                ("sessions".into(), first.authorization())
            ])
            .await
            .is_ok()
    );
    assert_eq!(
        server
            .threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .status,
        TurnStatus::WaitingForApproval
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn filesystem_resource_routes_are_independent_of_selection_and_never_grant_access() {
    let first = TestDir::new("route-first", "original.txt");
    let second = TestDir::new("route-second", "original.txt");
    let read_only = TestDir::new("route-read-only", "original.txt");
    let outside = TestDir::new("route-outside", "original.txt");
    let server = server().await;
    let start = async |name: &str| {
        server
            .threads
            .start_thread(
                &ash_core::NoThreadWorktreeBinder,
                StartThreadRequest {
                    access: ash_protocol::SessionAccess::Workspace,
                    command_id: CommandId::new(name).unwrap(),
                    title: name.into(),
                    execution_target: None,
                    branch_name: None,
                    worktree_start: None,
                    agent_id: None,
                    agent: None,
                },
            )
            .await
            .unwrap()
    };
    let a = start("route-a").await;
    let b = start("route-b").await;
    let mut connection = server.product_host_connection();
    let request_id = AtomicUsize::new(1);
    let rpc = async |connection: &mut ConnectionState,
                     method: &str,
                     params: serde_json::Value|
           -> serde_json::Value {
        serde_json::from_str(
            &server.handle_json(
                connection,
                &serde_json::json!({
                    "jsonrpc":"2.0", "id":request_id.fetch_add(1, Ordering::SeqCst), "method":method, "params":params,
                })
                .to_string(),
            ).await,
        )
        .unwrap()
    };
    let initialized = rpc(
        &mut connection,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"resource-route-test","version":"1"}}),
    )
    .await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let access = server
        .environment_runtime
        .read()
        .unwrap()
        .dir_grants
        .clone();
    access.bind_thread_dir(a.thread_id.clone(), first.root());
    access.bind_thread_dir(b.thread_id.clone(), second.root());
    access
        .add_dir(
            a.session_id.clone(),
            Grant::for_session_tree(
                a.session_id.clone(),
                read_only.root(),
                GrantSource::ExplicitUser,
                Permissions::new([Permission::BrowseFiles, Permission::ReadFiles]),
            ),
        )
        .unwrap();
    let folder_id = |session: &SessionId, path: &Path| {
        let encode = |value: &str| {
            url::form_urlencoded::byte_serialize(value.as_bytes()).collect::<String>()
        };
        format!(
            "session:{}:{}",
            encode(session.as_str()),
            encode(&path.to_string_lossy())
        )
    };
    let managed = folder_id(&a.session_id, &first.path);
    let foreign = folder_id(&a.session_id, &second.path);
    let restricted = folder_id(&a.session_id, &read_only.path);
    assert!(
        server
            .language_dir_root_for(Some(&managed), None)
            .await
            .is_err()
    );
    let workspace_grant = Grant::for_environment(
        outside.root(),
        GrantSource::ExplicitUser,
        Permissions::new([Permission::ExecuteCommands, Permission::UseLanguageServices]),
    );
    server.environment_runtime.write().unwrap().selected_grant = Some(workspace_grant.clone());
    let permissions = rpc(
        &mut connection,
        "env/dir/read",
        serde_json::json!({ "dirId": managed }),
    )
    .await;
    assert!(
        permissions["result"]["permissions"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("useLanguageServices")),
        "{permissions}"
    );
    assert_eq!(
        server
            .language_dir_root_for(Some(&managed), None)
            .await
            .unwrap()
            .canonical_path(),
        first.path
    );
    for id in [&foreign, &restricted] {
        assert!(
            server.language_dir_root_for(Some(id), None).await.is_err(),
            "{id}"
        );
    }
    let resolve = async |connection: &mut ConnectionState, path: &Path| {
        rpc(
            connection,
            "fs/resolvePath",
            serde_json::json!({"path":path}),
        )
        .await
    };
    let a_route = resolve(&mut connection, &first.path.join("missing/child.txt")).await;
    assert!(a_route.get("error").is_none(), "{a_route}");
    let alias_route = resolve(
        &mut connection,
        &first.path.canonicalize().unwrap().join("missing/child.txt"),
    )
    .await;
    assert_eq!(alias_route["result"], a_route["result"], "{alias_route}");
    assert_eq!(a_route["result"]["root"], serde_json::json!(first.path));
    assert_eq!(
        a_route["result"]["target"],
        serde_json::json!({"type":"session","sessionDirectory":{"sessionId":a.session_id,"path":first.path}})
    );
    let b_route = resolve(&mut connection, &second.path.join("original.txt")).await;
    assert_eq!(
        b_route["result"]["target"]["sessionDirectory"]["sessionId"],
        serde_json::json!(b.session_id)
    );
    // Resolve B first, then write through A's retained selector. No active Workspace is involved.
    let written = rpc(
        &mut connection,
        "fs/writeFile",
        serde_json::json!({
            "sessionDirectory":a_route["result"]["target"]["sessionDirectory"], "path":"created.txt",
            "content":"retained editor\n", "options":{"mode":"create"},
        }),
    ).await;
    assert!(written.get("error").is_none(), "{written}");
    assert_eq!(
        std::fs::read_to_string(first.path.join("created.txt")).unwrap(),
        "retained editor\n"
    );
    assert!(!second.path.join("created.txt").exists());
    let read_route = resolve(&mut connection, &read_only.path.join("original.txt")).await;
    assert!(read_route.get("error").is_none(), "{read_route}");
    let denied = rpc(
        &mut connection,
        "fs/writeFile",
        serde_json::json!({
            "sessionDirectory":read_route["result"]["target"]["sessionDirectory"], "path":"forbidden.txt",
            "content":"no", "options":{"mode":"create"},
        }),
    ).await;
    assert!(
        denied.get("error").is_some(),
        "Discovery must not confer write permission: {denied}"
    );
    assert!(!read_only.path.join("forbidden.txt").exists());
    assert!(
        resolve(&mut connection, &outside.path.join("original.txt"))
            .await
            .get("error")
            .is_some()
    );
    assert!(
        resolve(&mut connection, Path::new("relative/file"))
            .await
            .get("error")
            .is_some()
    );
    assert!(
        resolve(&mut connection, &first.path.join("../escape"))
            .await
            .get("error")
            .is_some()
    );
    access.unbind_thread_dir(&a.thread_id);
    assert!(
        server
            .language_dir_root_for(Some(&managed), None)
            .await
            .is_err()
    );
    workspace_grant.revoke();
    let other_managed = folder_id(&b.session_id, &second.path);
    assert!(
        server
            .language_dir_root_for(Some(&other_managed), None)
            .await
            .is_err()
    );
    assert!(
        !language_roots_for(&server.environment_runtime.read().unwrap())
            .granted
            .contains(&second.path)
    );
    assert!(
        resolve(&mut connection, &first.path.join("original.txt"))
            .await
            .get("error")
            .is_some()
    );
    let revoked = rpc(
        &mut connection,
        "fs/writeFile",
        serde_json::json!({
            "sessionDirectory":a_route["result"]["target"]["sessionDirectory"], "path":"after-revoke.txt",
            "content":"no", "options":{"mode":"create"},
        }),
    ).await;
    assert!(
        revoked.get("error").is_some(),
        "A retained route must reauthorize: {revoked}"
    );
    assert!(!first.path.join("after-revoke.txt").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn environment_directory_read_exposes_only_current_effective_grants_without_management() {
    use ash_file_access::Permission;
    use ash_file_access::Permissions;
    let dir = TestDir::new("effective-directory", "file.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let grant = Grant::for_environment(
        dir.root(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::ReadFiles, Permission::BrowseFiles]),
    );
    server
        .activate_local_dirs(vec![("workspace".into(), grant)])
        .await
        .unwrap();
    let mut connection = server.connection();
    let next_request = AtomicUsize::new(1);
    let rpc = async |connection: &mut ConnectionState, method: &str, params: serde_json::Value| {
        serde_json::from_str::<serde_json::Value>(
            &server.handle_json(
                connection,
                &serde_json::json!({"jsonrpc":"2.0", "id":next_request.fetch_add(1, Ordering::Relaxed), "method":method, "params":params})
                    .to_string(),
            ).await,
        )
        .unwrap()
    };
    assert!(
        rpc(
            &mut connection,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"browser","version":"1"}}),
        )
        .await
        .get("error")
        .is_none()
    );
    let read = rpc(
        &mut connection,
        "env/dir/read",
        serde_json::json!({"dirId":"workspace"}),
    )
    .await;
    assert!(read.get("error").is_none(), "{read}");
    assert_eq!(read["result"]["id"], "workspace");
    assert_eq!(
        read["result"]["path"],
        serde_json::json!(dir.root().canonical_path())
    );
    assert_eq!(
        read["result"]["permissions"],
        serde_json::json!(["readFiles", "browseFiles"]),
    );
    for id in ["unregistered", dir.path.to_str().unwrap()] {
        let denied = rpc(
            &mut connection,
            "env/dir/read",
            serde_json::json!({"dirId":id}),
        )
        .await;
        assert_eq!(denied["error"]["data"]["kind"], "PermissionRequired");
    }
    assert_eq!(
        rpc(
            &mut connection,
            "config/directoryGrants/list",
            serde_json::json!({})
        )
        .await["error"]["data"]["kind"],
        "PermissionRequired",
    );
    server.activate_local_dirs(Vec::new()).await.unwrap();
    assert_eq!(
        rpc(
            &mut connection,
            "env/dir/read",
            serde_json::json!({"dirId":"workspace"})
        )
        .await["error"]["data"]["kind"],
        "PermissionRequired",
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_workspace_configuration_lease_survives_root_removal_without_directory_access() {
    let first = TestDir::new("web-config", "current.ash-workspace");
    let second = TestDir::new("web-secondary", "other.txt");
    std::fs::write(first.path.join("secret.txt"), "private").unwrap();
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .activate_local_dirs(vec![(first.root().id().to_string(), first.authorization())])
        .await
        .unwrap();
    let configuration = first.path.join("current.ash-workspace");
    let uri = url::Url::from_file_path(&configuration)
        .unwrap()
        .to_string();
    let state = server
        .bind_web_workspace(
            Some(uri.clone()),
            vec![
                (first.root(), "First".into()),
                (second.root(), "Second".into()),
            ],
        )
        .await
        .unwrap();
    assert_eq!(state.folders.len(), 2);
    let route = server.resolve_file_path(&configuration).await.unwrap();
    let FsDirectoryTarget::Environment { dir_id } = route.target else {
        panic!("configuration must have an environment proof")
    };
    let files = server.file_system_service_for(Some(&dir_id)).await.unwrap();
    assert_eq!(
        files
            .read_file(Path::new("current.ash-workspace"), 1024)
            .unwrap(),
        b"web-config"
    );
    server
        .bind_web_workspace(Some(uri), vec![(second.root(), "Second".into())])
        .await
        .unwrap();
    assert!(
        server
            .resolve_file_path(&first.path.join("secret.txt"))
            .await
            .is_err()
    );
    assert!(files.read_directory(Path::new(".")).is_err());
    assert!(files.read_file(Path::new("secret.txt"), 1024).is_err());
    let second_id = second.root().id().to_string();
    let processor = server.fs_processor();
    for params in [
        serde_json::json!({"sourceDirId":dir_id,"targetDirId":second_id,"source":"current.ash-workspace","target":"copied.txt"}),
        serde_json::json!({"sourceDirId":second_id,"targetDirId":dir_id,"source":"other.txt","target":"copied.txt"}),
    ] {
        assert_eq!(
            processor.fs_copy(&params).await.unwrap_err().message,
            AppServerErrorName::FileSystemOperationFailed,
        );
    }
    assert!(!first.path.join("copied.txt").exists());
    assert!(!second.path.join("copied.txt").exists());
    assert_eq!(
        processor
            .fs_paste_system_files(
                &serde_json::json!({"dirId":dir_id,"path":".","moveRequested":false})
            )
            .await
            .unwrap_err()
            .message,
        AppServerErrorName::FileSystemOperationFailed,
    );
    assert_eq!(
        processor
            .fs_write_file_elevated(
                &server.product_host_connection(),
                &serde_json::json!({"dirId":dir_id,"path":"current.ash-workspace","operationId":"save","dataBase64":"ZWRpdA=="}),
                &ash_async_utils::CancellationSource::new().token(),
            )
            .await.unwrap_err()
            .message,
        AppServerErrorName::FileSystemElevationUnavailable,
    );
    files
        .write_file(Path::new("current.ash-workspace"), b"updated", 1024)
        .unwrap();
    assert_eq!(std::fs::read(&configuration).unwrap(), b"updated");
    server
        .bind_web_workspace(None, vec![(second.root(), "Second".into())])
        .await
        .unwrap();
    assert!(
        files
            .read_file(Path::new("current.ash-workspace"), 1024)
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_workspace_failed_configuration_keeps_current_grants() {
    let first = TestDir::new("web-transaction", "current.txt");
    let second = TestDir::new("web-next", "next.txt");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let id = first.root().id().to_string();
    server
        .activate_local_dirs(vec![(id.clone(), first.authorization())])
        .await
        .unwrap();
    let files = server.file_system_service_for(Some(&id)).await.unwrap();
    let missing = url::Url::from_file_path(first.path.join("missing.ash-workspace"))
        .unwrap()
        .to_string();
    assert!(
        server
            .bind_web_workspace(Some(missing), vec![(second.root(), String::new())])
            .await
            .is_err()
    );
    assert_eq!(
        files.read_file(Path::new("current.txt"), 1024).unwrap(),
        b"web-transaction"
    );
    assert!(
        server
            .resolve_file_path(&second.path.join("next.txt"))
            .await
            .is_err()
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_workspace_configuration_rejects_symlink_escape_and_revokes_on_server_drop() {
    let first = TestDir::new("web-exact", "current.ash-workspace");
    std::fs::write(first.path.join("secret.txt"), "private").unwrap();
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    server
        .activate_local_dirs(vec![(first.root().id().to_string(), first.authorization())])
        .await
        .unwrap();
    let configuration = first.path.join("current.ash-workspace");
    let uri = url::Url::from_file_path(&configuration)
        .unwrap()
        .to_string();
    server
        .bind_web_workspace(Some(uri), vec![(first.root(), String::new())])
        .await
        .unwrap();
    let files = server
        .file_system_service_for(Some("web-workspace-configuration"))
        .await
        .unwrap();
    std::fs::remove_file(&configuration).unwrap();
    std::os::unix::fs::symlink(first.path.join("secret.txt"), &configuration).unwrap();
    assert!(
        files
            .read_file(Path::new("current.ash-workspace"), 1024)
            .is_err()
    );
    std::fs::remove_file(&configuration).unwrap();
    std::fs::write(&configuration, "safe").unwrap();
    drop(server);
    assert!(
        files
            .read_file(Path::new("current.ash-workspace"), 1024)
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_workspace_explicit_revocation_retires_exact_handles_and_narrows_rollback() {
    let dir = TestDir::new("web-user-revocation", "team.ash-workspace");
    let root = dir.root();
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    let trusted = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("web-grant-write").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: host_directory_capabilities(),
                display_path: None,
            },
        })
        .unwrap();
    let server = server()
        .await
        .with_config_store(Arc::clone(&config))
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    server
        .switch_local_dir_root(dir.path.clone())
        .await
        .unwrap();
    server.browser_workspace_id(&dir.path).await.unwrap();
    let configuration = url::Url::from_file_path(dir.path.join("team.ash-workspace"))
        .unwrap()
        .to_string();
    server
        .bind_web_workspace(
            Some(configuration.clone()),
            vec![(root.clone(), String::new())],
        )
        .await
        .unwrap();
    let previous = server
        .file_system_service_for(Some("web-workspace-configuration"))
        .await
        .unwrap();
    let mut rollback = server.snapshot_web_workspace().unwrap();
    // Removing a displayed root preserves only the independent, exact metadata proof.
    server
        .bind_web_workspace(Some(configuration), Vec::new())
        .await
        .unwrap();
    previous
        .write_file(Path::new("team.ash-workspace"), b"before revocation", 1024)
        .unwrap();
    let restricted = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("web-revoke-write").unwrap(),
            expected_revision: trusted.revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: Permissions::new([
                    Permission::ReadFiles,
                    Permission::BrowseFiles,
                    Permission::WatchFiles,
                ]),
                display_path: None,
            },
        })
        .unwrap();
    // The actual file request reconciles current Config authority even when no background
    // watcher or selected-root transition has run in this isolated fixture.
    let readonly = server
        .file_system_service_for(Some("web-workspace-configuration"))
        .await
        .unwrap();
    assert!(
        previous
            .write_file(Path::new("team.ash-workspace"), b"stale write", 1024)
            .is_err()
    );
    assert_eq!(
        readonly
            .read_file(Path::new("team.ash-workspace"), 1024)
            .unwrap(),
        b"before revocation"
    );
    assert!(
        readonly
            .write_file(Path::new("team.ash-workspace"), b"new write", 1024)
            .is_err()
    );
    let forgotten = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("web-forget-explicit").unwrap(),
            expected_revision: restricted.revision,
            command: UserConfigCommand::ForgetDirectoryGrant { dir: root.id() },
        })
        .unwrap();
    // An old pending transaction cannot reintroduce its pre-revocation write capability,
    // or lose the ExplicitUser provenance when the current owner falls back to inspection.
    server.restore_web_workspace(&mut rollback).await.unwrap();
    let restored_root = server
        .file_system_service_for(Some(root.id().as_str()))
        .await
        .unwrap();
    assert!(
        restored_root
            .write_file(Path::new("team.ash-workspace"), b"rollback write", 1024)
            .is_err()
    );
    let restored_configuration = server
        .file_system_service_for(Some("web-workspace-configuration"))
        .await
        .unwrap();
    assert!(
        restored_configuration
            .write_file(
                Path::new("team.ash-workspace"),
                b"rollback metadata write",
                1024
            )
            .is_err()
    );
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("web-revoke-read").unwrap(),
            expected_revision: forgotten.revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: root.id(),
                permissions: Permissions::default(),
                display_path: None,
            },
        })
        .unwrap();
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_user_directory_grants(&config.read_snapshot().unwrap().values)
        .await
        .unwrap();
    assert!(
        restored_configuration
            .read_file(Path::new("team.ash-workspace"), 1024)
            .is_err()
    );
    assert!(
        server
            .resolve_file_path(&dir.path.join("team.ash-workspace"))
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn web_workspace_rebind_activates_services_after_config_grant_promotion() {
    for promoted_index in [0, 1] {
        let first = TestDir::new("trust-promotion-first", "first.txt");
        let second = TestDir::new("trust-promotion-second", "second.txt");
        let config = Arc::new(ConfigStore::open(first.path.join("permissions.sqlite3")).unwrap());
        let roots = [first.root(), second.root()];
        let mut revision = ConfigRevision::INITIAL;
        for (index, root) in roots.iter().enumerate() {
            revision = config
                .apply(ConfigCommandRequest {
                    command_id: CommandId::new(format!("restrict-trust-root-{index}")).unwrap(),
                    expected_revision: revision,
                    command: UserConfigCommand::SetDirectoryGrant {
                        dir: root.id(),
                        permissions: Permissions::inspection(),
                        display_path: None,
                    },
                })
                .unwrap()
                .revision;
        }
        let server = server()
            .await
            .with_config_store(Arc::clone(&config))
            .with_local_environment_host(None, DirGrantPolicy::WebSession(Arc::clone(&config)))
            .await
            .unwrap();
        server
            .bind_web_workspace(
                None,
                roots
                    .iter()
                    .map(|root| (root.clone(), String::new()))
                    .collect(),
            )
            .await
            .unwrap();
        let ids = roots.each_ref().map(|root| root.id().to_string());
        assert!(
            server
                .terminal_service_for(Some(&ids[promoted_index]))
                .await
                .is_err()
        );
        config
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("promote-trust-root").unwrap(),
                expected_revision: revision,
                command: UserConfigCommand::SetDirectoryGrant {
                    dir: roots[promoted_index].id(),
                    permissions: host_directory_capabilities(),
                    display_path: None,
                },
            })
            .unwrap();
        // Config reconciliation replaces file routes immediately. The subsequent
        // renderer rebind must still initialize the newly authorized execution services.
        server
            .environment_runtime_control()
            .unwrap()
            .reconcile_user_directory_grants(&config.read_snapshot().unwrap().values)
            .await
            .unwrap();
        let mut connection = server.product_host_connection();
        let request_id = AtomicUsize::new(1);
        let rpc = async |connection: &mut ConnectionState,
                         method: &str,
                         params: serde_json::Value| {
            serde_json::from_str::<serde_json::Value>(
                &server.handle_json(
                    connection,
                    &serde_json::json!({
                        "jsonrpc": "2.0", "id": request_id.fetch_add(1, Ordering::SeqCst), "method": method, "params": params,
                    })
                    .to_string(),
                ).await,
            )
            .unwrap()
        };
        let initialized = rpc(
            &mut connection,
            "initialize",
            serde_json::json!({
                "clientInfo": {"name": "trust-transition-test", "version": "1"},
                "capabilities": {"directoryGrantsHost": {"version": 1}},
            }),
        )
        .await;
        assert!(initialized.get("error").is_none(), "{initialized}");
        let bindings = serde_json::json!({"dirs": roots.iter().zip(&ids).map(|(root, id)| {
            serde_json::json!({"id": id, "path": root.canonical_path(), "grant": {"type": "config"}})
        }).collect::<Vec<_>>()});
        let rebound = rpc(&mut connection, "env/dirs/set", bindings.clone()).await;
        assert!(rebound.get("error").is_none(), "{rebound}");
        for (index, id) in ids.iter().enumerate() {
            assert!(server.content_search_service_for(Some(id)).await.is_ok());
            let profiles = rpc(
                &mut connection,
                "terminal/profile/list",
                serde_json::json!({"dirId": id}),
            )
            .await;
            assert_eq!(
                profiles.get("error").is_none(),
                index == promoted_index,
                "{profiles}"
            );
        }
        let terminals = server
            .terminal_service_for(Some(&ids[promoted_index]))
            .await
            .unwrap();
        let repeated = rpc(&mut connection, "env/dirs/set", bindings).await;
        assert!(repeated.get("error").is_none(), "{repeated}");
        assert!(Arc::ptr_eq(
            &terminals,
            &server
                .terminal_service_for(Some(&ids[promoted_index]))
                .await
                .unwrap()
        ));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn web_readonly_reconciliation_preserves_directory_ids_and_other_roots() {
    for restricted_index in [0, 1] {
        let first = TestDir::new("readonly-route-first", "original.txt");
        let second = TestDir::new("readonly-route-second", "original.txt");
        let config = Arc::new(ConfigStore::open(first.path.join("permissions.sqlite3")).unwrap());
        let server = server()
            .await
            .with_config_store(Arc::clone(&config))
            .with_local_environment_host(None, DirGrantPolicy::WebSession(Arc::clone(&config)))
            .await
            .unwrap();
        let roots = [first.root(), second.root()];
        server
            .bind_web_workspace(
                None,
                roots
                    .iter()
                    .map(|root| (root.clone(), String::new()))
                    .collect(),
            )
            .await
            .unwrap();
        let ids = roots.each_ref().map(|root| root.id().to_string());
        let mut bindings = {
            let runtime = server.environment_runtime.read().unwrap();
            ids.iter()
                .map(|id| (id.clone(), runtime.dirs[id].grant.clone()))
                .collect::<Vec<_>>()
        };
        // An alias can carry less authority than the selected route for the same root.
        bindings.push((
            "limited-alias".into(),
            Grant::for_environment(
                roots[restricted_index].clone(),
                GrantSource::ExplicitUser,
                Permissions::new([Permission::BrowseFiles]),
            ),
        ));
        server.activate_local_dirs(bindings).await.unwrap();
        let old_files = futures::future::join_all(
            ids.iter()
                .map(|id| async { server.file_system_service_for(Some(id)).await.unwrap() }),
        )
        .await;
        let mut connection = server.product_host_connection();
        let request_id = AtomicUsize::new(1);
        let rpc = async |connection: &mut ConnectionState,
                         method: &str,
                         params: serde_json::Value|
               -> serde_json::Value {
            serde_json::from_str(
                &server
                    .handle_json(
                        connection,
                        &serde_json::json!({
                            "jsonrpc": "2.0", "id": request_id.fetch_add(1, Ordering::SeqCst),
                            "method": method, "params": params,
                        })
                        .to_string(),
                    )
                    .await,
            )
            .unwrap()
        };
        let initialized = rpc(
            &mut connection,
            "initialize",
            serde_json::json!({"clientInfo": {"name": "readonly-route-test", "version": "1"}}),
        )
        .await;
        assert!(initialized.get("error").is_none(), "{initialized}");
        for id in &ids {
            let result = rpc(
                &mut connection,
                "fs/writeFile",
                serde_json::json!({
                    "dirId": id, "path": "saved.txt", "content": "before restriction",
                    "options": { "mode": "create" },
                }),
            )
            .await;
            assert!(result.get("error").is_none(), "{result}");
        }
        config
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("restrict-web-route").unwrap(),
                expected_revision: ConfigRevision::INITIAL,
                command: UserConfigCommand::SetDirectoryGrant {
                    dir: roots[restricted_index].id(),
                    permissions: Permissions::inspection(),
                    display_path: None,
                },
            })
            .unwrap();
        // The routed request itself reconciles policy, without a rebind or background watcher.
        for id in &ids {
            let result = rpc(
                &mut connection,
                "fs/readFile",
                serde_json::json!({
                    "dirId": id, "path": "saved.txt",
                }),
            )
            .await;
            assert!(result.get("error").is_none(), "{result}");
            assert_eq!(result["result"]["content"], "before restriction");
        }
        let limited = rpc(
            &mut connection,
            "fs/readFile",
            serde_json::json!({"dirId": "limited-alias", "path": "saved.txt"}),
        )
        .await;
        assert!(limited.get("error").is_some(), "{limited}");
        assert!(
            old_files[restricted_index]
                .write_file(Path::new("stale.txt"), b"no", 1024)
                .is_err()
        );
        let other_index = 1 - restricted_index;
        assert!(Arc::ptr_eq(
            &old_files[other_index],
            &server
                .file_system_service_for(Some(&ids[other_index]))
                .await
                .unwrap()
        ));
        for (index, id) in ids.iter().enumerate() {
            let result = rpc(
                &mut connection,
                "fs/writeFile",
                serde_json::json!({
                    "dirId": id, "path": "after.txt", "content": "after restriction",
                    "options": { "mode": "create" },
                }),
            )
            .await;
            assert_eq!(
                result.get("error").is_some(),
                index == restricted_index,
                "{result}"
            );
        }
        let paths = [&first.path, &second.path];
        assert!(!paths[restricted_index].join("after.txt").exists());
        assert_eq!(
            std::fs::read_to_string(paths[other_index].join("after.txt")).unwrap(),
            "after restriction"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn web_session_native_proofs_follow_readonly_policy_and_never_regain_removed_permissions() {
    let dir = TestDir::new("native-web-policy", "team.ash-workspace");
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    let server = server()
        .await
        .with_config_store(Arc::clone(&config))
        .with_local_environment_host(None, DirGrantPolicy::WebSession(Arc::clone(&config)))
        .await
        .unwrap();
    let uri = url::Url::from_file_path(dir.path.join("team.ash-workspace"))
        .unwrap()
        .to_string();
    server
        .bind_web_workspace(Some(uri), vec![(dir.root(), String::new())])
        .await
        .unwrap();
    let old_files = server.file_system_service_for(None).await.unwrap();
    let old_exact = server
        .file_system_service_for(Some("web-workspace-configuration"))
        .await
        .unwrap();
    old_files
        .write_file(Path::new("saved.txt"), b"allowed", 1024)
        .unwrap();
    old_exact
        .write_file(Path::new("team.ash-workspace"), b"metadata", 1024)
        .unwrap();
    let native = server
        .environment_runtime
        .read()
        .unwrap()
        .selected_grant
        .clone()
        .unwrap();
    assert!(native.permissions().allows(Permission::WriteFiles));
    for permission in [
        Permission::ExecuteCommands,
        Permission::MutateRepository,
        Permission::LoadConfig,
        Permission::DiscoverHooks,
        Permission::DiscoverPlugins,
    ] {
        assert!(!native.permissions().allows(permission));
    }
    assert!(
        config
            .read_snapshot()
            .unwrap()
            .values
            .directory_grants
            .entries
            .is_empty()
    );
    let mut rollback = server.snapshot_web_workspace().unwrap();
    let restricted = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("native-readonly").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: dir.root().id(),
                permissions: Permissions::inspection(),
                display_path: None,
            },
        })
        .unwrap();
    // A real filesystem boundary observes policy without waiting for the profile watcher.
    let readonly = server.file_system_service_for(None).await.unwrap();
    let readonly_exact = server
        .file_system_service_for(Some("web-workspace-configuration"))
        .await
        .unwrap();
    assert!(
        old_files
            .write_file(Path::new("saved.txt"), b"stale", 1024)
            .is_err()
    );
    assert!(
        old_exact
            .write_file(Path::new("team.ash-workspace"), b"stale", 1024)
            .is_err()
    );
    assert!(
        readonly
            .write_file(Path::new("saved.txt"), b"readonly", 1024)
            .is_err()
    );
    assert_eq!(
        readonly.read_file(Path::new("saved.txt"), 1024).unwrap(),
        b"allowed"
    );
    assert!(
        readonly_exact
            .write_file(Path::new("team.ash-workspace"), b"readonly", 1024)
            .is_err()
    );
    let forgotten = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("native-forget").unwrap(),
            expected_revision: restricted.revision,
            command: UserConfigCommand::ForgetDirectoryGrant {
                dir: dir.root().id(),
            },
        })
        .unwrap();
    assert!(
        server
            .file_system_service_for(None)
            .await
            .unwrap()
            .write_file(Path::new("saved.txt"), b"unset", 1024)
            .is_err()
    );
    server.restore_web_workspace(&mut rollback).await.unwrap();
    assert!(
        server
            .file_system_service_for(None)
            .await
            .unwrap()
            .write_file(Path::new("saved.txt"), b"rollback", 1024)
            .is_err()
    );
    assert!(
        server
            .file_system_service_for(Some("web-workspace-configuration"))
            .await
            .unwrap()
            .write_file(Path::new("team.ash-workspace"), b"rollback", 1024)
            .is_err()
    );
    let emptied = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("native-empty").unwrap(),
            expected_revision: forgotten.revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: dir.root().id(),
                permissions: Permissions::default(),
                display_path: None,
            },
        })
        .unwrap();
    let _ = server
        .file_system_service_for(Some("web-workspace-configuration"))
        .await;
    assert!(
        readonly_exact
            .read_file(Path::new("team.ash-workspace"), 1024)
            .is_err()
    );
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("native-forget-empty").unwrap(),
            expected_revision: emptied.revision,
            command: UserConfigCommand::ForgetDirectoryGrant {
                dir: dir.root().id(),
            },
        })
        .unwrap();
    assert!(
        server
            .file_system_service_for(Some("web-workspace-configuration"))
            .await
            .is_err()
    );
    assert!(
        server
            .file_system_service_for(None)
            .await
            .unwrap()
            .read_file(Path::new("saved.txt"), 1024)
            .is_err()
    );
    server.close_web_workspace();
    assert!(readonly.read_file(Path::new("saved.txt"), 1024).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn web_session_native_approval_respects_existing_empty_and_readonly_user_grants() {
    let dir = TestDir::new("native-web-existing", "readable.txt");
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    let readonly = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("existing-web-readonly").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: dir.root().id(),
                permissions: Permissions::inspection(),
                display_path: None,
            },
        })
        .unwrap();
    let server = server()
        .await
        .with_config_store(Arc::clone(&config))
        .with_local_environment_host(None, DirGrantPolicy::WebSession(Arc::clone(&config)))
        .await
        .unwrap();
    server
        .bind_web_workspace(None, vec![(dir.root(), String::new())])
        .await
        .unwrap();
    let files = server.file_system_service_for(None).await.unwrap();
    assert!(files.read_file(Path::new("readable.txt"), 1024).is_ok());
    assert!(
        files
            .write_file(Path::new("saved.txt"), b"denied", 1024)
            .is_err()
    );
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("existing-web-empty").unwrap(),
            expected_revision: readonly.revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: dir.root().id(),
                permissions: Permissions::default(),
                display_path: None,
            },
        })
        .unwrap();
    let proof = server.approve_web_directory(dir.root()).unwrap();
    assert_eq!(proof.permissions(), &Permissions::default());
    assert_eq!(
        config
            .read_snapshot()
            .unwrap()
            .values
            .directory_grants
            .explicit_permissions_for(&dir.root().id()),
        Some(&Permissions::default())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desktop_host_configuration_authority_keeps_its_existing_scope() {
    let dir = TestDir::new("desktop-host-authority", "readable.txt");
    let config = Arc::new(ConfigStore::open(dir.path.join("permissions.sqlite3")).unwrap());
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("desktop-readonly").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: dir.root().id(),
                permissions: Permissions::inspection(),
                display_path: None,
            },
        })
        .unwrap();
    let server = server()
        .await
        .with_config_store(Arc::clone(&config))
        .with_local_environment_host(None, DirGrantPolicy::UserConfig(Arc::clone(&config)))
        .await
        .unwrap();
    server
        .initialize_local_dir_root(dir.path.clone(), InitialDirGrantPolicy::HostConfiguration)
        .await
        .unwrap();
    server
        .environment_runtime_control()
        .unwrap()
        .reconcile_user_directory_grants(&config.read_snapshot().unwrap().values)
        .await
        .unwrap();
    let grant = server
        .environment_runtime
        .read()
        .unwrap()
        .selected_grant
        .clone()
        .unwrap();
    assert!(grant.permissions().allows(Permission::ExecuteCommands));
    server
        .file_system_service_for(None)
        .await
        .unwrap()
        .write_file(Path::new("desktop.txt"), b"host authority", 1024)
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn web_session_exact_watcher_observed_withdrawal_cannot_revive_after_forget() {
    for retain_write in [true, false] {
        let first = TestDir::new("native-watcher-withdrawal", "team.ash-workspace");
        let second = TestDir::new("native-watcher-other", "other.txt");
        let profile = tempfile::tempdir().unwrap();
        let config =
            Arc::new(ConfigStore::open(profile.path().join("permissions.sqlite3")).unwrap());
        let server = server()
            .await
            .with_config_store(Arc::clone(&config))
            .with_local_environment_host(None, DirGrantPolicy::WebSession(Arc::clone(&config)))
            .await
            .unwrap();
        let path = first.path.join("team.ash-workspace");
        let uri = url::Url::from_file_path(&path).unwrap().to_string();
        server
            .bind_web_workspace(
                Some(uri.clone()),
                vec![
                    (first.root(), String::new()),
                    (second.root(), String::new()),
                ],
            )
            .await
            .unwrap();
        server
            .bind_web_workspace(Some(uri), vec![(second.root(), String::new())])
            .await
            .unwrap();
        let exact = server
            .file_system_service_for(Some("web-workspace-configuration"))
            .await
            .unwrap();
        assert!(
            exact
                .read_file(Path::new("team.ash-workspace"), 1024)
                .is_ok()
        );
        let permissions = Permissions::new(
            [Permission::ReadFiles, Permission::BrowseFiles]
                .into_iter()
                .chain(retain_write.then_some(Permission::WriteFiles)),
        );
        let restricted = config
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("watcher-restrict").unwrap(),
                expected_revision: ConfigRevision::INITIAL,
                command: UserConfigCommand::SetDirectoryGrant {
                    dir: first.root().id(),
                    permissions,
                    display_path: None,
                },
            })
            .unwrap();
        std::fs::write(&path, "after restriction").unwrap();
        // There is no profile reconciler in this fixture, and no AppServer filesystem request
        // runs before Forget. This proves that the real watcher observed and retired its proof.
        let deadline = Instant::now() + Duration::from_secs(10);
        while exact
            .read_file(Path::new("team.ash-workspace"), 1024)
            .is_ok()
        {
            assert!(
                Instant::now() < deadline,
                "exact watcher did not observe withdrawal (retain_write={retain_write})"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        config
            .apply(ConfigCommandRequest {
                command_id: CommandId::new("watcher-forget").unwrap(),
                expected_revision: restricted.revision,
                command: UserConfigCommand::ForgetDirectoryGrant {
                    dir: first.root().id(),
                },
            })
            .unwrap();
        // Watch withdrawal conservatively retires this detached exact-file proof, including
        // its Read capability. Only another explicit workspace binding can restore that scope.
        assert!(
            exact
                .read_file(Path::new("team.ash-workspace"), 1024)
                .is_err()
        );
        assert!(
            exact
                .write_file(Path::new("team.ash-workspace"), b"stale write", 1024)
                .is_err()
        );
        assert!(
            server
                .file_system_service_for(Some("web-workspace-configuration"))
                .await
                .is_err()
        );
        assert!(server.resolve_file_path(&path).await.is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"after restriction");
        server.close_web_workspace();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn literal_messages_bypass_all_product_command_selection() {
    let server = server().await;
    for text in [
        "/init",
        "/init workspace",
        "/team add offline search",
        "/team status",
        "/advisor Question",
        "/compact",
    ] {
        let mut input = vec![UserInput::Text { text: text.into() }];
        let original = input.clone();
        let selection = server
            .agent_processor()
            .turn_instruction_selection(&mut input, ash_protocol::CommandInterpretation::Literal)
            .unwrap();
        assert!(matches!(
            selection,
            crate::server::operations::TurnInstructionSelection::Agent
        ));
        assert_eq!(input, original);
    }
    let mut input = vec![UserInput::Text {
        text: "/team add offline search".into(),
    }];
    let selection = server
        .agent_processor()
        .turn_instruction_selection(&mut input, ash_protocol::CommandInterpretation::Product)
        .unwrap();
    assert!(matches!(
        selection,
        crate::server::operations::TurnInstructionSelection::Workflow(_)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retired_develop_input_is_not_a_workflow() {
    let server = server().await;
    let mut input = vec![UserInput::Text {
        text: "/develop add offline search".into(),
    }];
    let original = input.clone();
    let selection = server
        .agent_processor()
        .turn_instruction_selection(&mut input, ash_protocol::CommandInterpretation::Product)
        .unwrap();
    assert!(matches!(
        selection,
        crate::server::operations::TurnInstructionSelection::Agent
    ));
    assert_eq!(input, original);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fs_watcher_outage_keeps_workspace_usable_and_rescans_recovered_roots() {
    let primary = TestDir::new("watch-primary", "one.rs");
    let secondary = TestDir::new("watch-secondary", "two.rs");
    let server = server()
        .await
        .with_local_environment_host(None, host_policy())
        .await
        .unwrap();
    let queue = crate::server::notification_queue::NotificationQueue::default();
    server.updates.register(1, false, &queue);
    let failures = &crate::server::fs_watcher::FAIL_NEXT_WATCH;
    failures
        .lock()
        .unwrap()
        .extend([primary.path.clone(), secondary.path.clone()]);
    server
        .activate_local_dirs(vec![
            ("primary".into(), primary.authorization()),
            ("secondary".into(), secondary.authorization()),
        ])
        .await
        .unwrap();
    assert!(server.terminal_service_for(Some("primary")).await.is_ok());
    assert!(server.terminal_service_for(Some("secondary")).await.is_ok());
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let mut roots = std::collections::BTreeSet::new();
    while roots.len() < 2 {
        for event in queue.drain() {
            if event["method"] == "fs/changed" && event["params"]["type"] == "rescanRequired" {
                roots.insert(event["params"]["dirId"].as_str().map(str::to_owned));
            }
        }
        assert!(std::time::Instant::now() < deadline, "rescanned {roots:?}");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(roots, [None, Some("secondary".into())].into());
}

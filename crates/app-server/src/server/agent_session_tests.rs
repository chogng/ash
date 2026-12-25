use super::*;
use crate::model_catalog::ModelCatalog;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_core::InMemoryThreadStore;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::AgentRoleSelection;
use ash_protocol::AgentRoleSource;
use ash_protocol::CommandId;
use ash_protocol::ModelId;
use ash_protocol::ModelInstructionSelection;
use ash_protocol::ModelRef;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ProviderId;
use ash_protocol::ResponseItem;
use ash_protocol::StopReason;
use ash_protocol::ThreadId;
use ash_protocol::ToolCall;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use core_api::ModelSelection;
use std::sync::mpsc;

struct CaptureModel(mpsc::Sender<ModelRequest>);

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn catalog_pages_keep_visible_sessions_and_filter_before_the_cursor() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(
        ash_state::SqliteThreadStore::open(directory.path().join("state.sqlite3"))
            .await
            .unwrap(),
    );
    let (sender, _receiver) = mpsc::channel();
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(store.clone())),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_history_store(store);
    let mut desktop = server.connection();
    crate::tests::initialize(&server, &mut desktop).await;
    let mut cli = server.connection();
    call(
        &server,
        &mut cli,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"ash-cli","version":"1"}}),
    )
    .await;
    let mut visible = Vec::new();
    let mut code = Vec::new();
    for (id, access, hidden) in [
        ("one", "workspace", false),
        ("two", "profile", false),
        ("three", "workspace", false),
        ("four", "profile", true),
    ] {
        let created = call(
            &server,
            &mut desktop,
            "session/create",
            serde_json::json!({
                "commandId": id, "access": access, "title": id, "executionTarget": null, "deferCatalog": hidden,
            }),
        ).await;
        let session = created["result"]["session"]["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        if !hidden {
            visible.push(session.clone());
        }
        if access == "workspace" {
            code.push(session);
        }
    }
    for (connection, mut expected) in [(&mut desktop, visible), (&mut cli, code)] {
        let mut observed = Vec::new();
        let mut cursor = Value::Null;
        for index in 0..expected.len() {
            let response = call(
                &server,
                connection,
                if index == 0 {
                    "session/catalog/subscribe"
                } else {
                    "session/list"
                },
                serde_json::json!({"page": {"limit": 1, "after":cursor}}),
            )
            .await;
            let result = &response["result"];
            let rows = result["sessions"]
                .as_array()
                .expect("a successful catalog page");
            assert_eq!(rows.len(), 1);
            observed.push(rows[0]["sessionId"].as_str().unwrap().to_owned());
            cursor = result["nextCursor"].clone();
            assert_eq!(cursor.is_null(), index + 1 == expected.len());
        }
        observed.sort();
        expected.sort();
        assert_eq!(observed, expected);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn first_accepted_turn_publishes_prepared_chat_and_code_sessions() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let store = Arc::new(ash_state::SqliteThreadStore::open(&path).await.unwrap());
    let threads = Arc::new(ThreadController::with_store(store.clone()));
    let (sender, _receiver) = mpsc::channel();
    let server = AppServer::new(
        threads.clone(),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_history_store(store);
    let mut composer = server.connection();
    let mut observer = server.connection();
    for connection in [&mut composer, &mut observer] {
        call(
            &server,
            connection,
            "initialize",
            serde_json::json!({ "clientInfo": { "name": "first-request", "version": "1" } }),
        )
        .await;
    }

    for access in ["profile", "workspace"] {
        let created = call(
            &server,
            &mut composer,
            "session/create",
            serde_json::json!({
                "commandId": format!("new-{access}"), "access": access, "title": "", "executionTarget": null, "deferCatalog": true,
            }),
        ).await;
        let id = created["result"]["session"]["sessionId"]
            .as_str()
            .expect("prepared session identity");
        let thread_id = ThreadId::new(id).unwrap();
        let sequence = threads.read_thread(&thread_id).await.unwrap().sequence;
        let read = serde_json::json!({ "sessionId": id });
        let list = serde_json::json!({ "includedSessionIds": [id] });
        assert_eq!(
            call(&server, &mut observer, "session/catalog/read", read.clone()).await["result"]["session"],
            serde_json::Value::Null
        );
        assert_eq!(
            call(&server, &mut observer, "session/list", list.clone()).await["result"]["sessions"],
            serde_json::json!([])
        );
        let reopened = ThreadController::with_store(Arc::new(
            ash_state::SqliteThreadStore::open(&path).await.unwrap(),
        ));
        assert!(
            !reopened
                .list_sessions()
                .await
                .unwrap()
                .iter()
                .any(|session| session.session_id.as_str() == id)
        );

        let request = |expected_sequence| {
            serde_json::json!({
                "sessionId": id, "commandId": "first-request", "request": {
                    "type": "startTurn", "threadId": id, "expectedSequence": expected_sequence,
                    "input": [{ "type": "text", "text": "First message" }],
                },
            })
        };
        let rejected = call(
            &server,
            &mut composer,
            "session/request",
            request(sequence + 10),
        )
        .await;
        assert!(rejected.get("error").is_some(), "{rejected}");
        assert!(
            threads
                .read_thread(&thread_id)
                .await
                .unwrap()
                .turns
                .is_empty()
        );
        assert_eq!(
            call(&server, &mut observer, "session/catalog/read", read.clone()).await["result"]["session"],
            serde_json::Value::Null
        );

        let accepted = call(&server, &mut composer, "session/request", request(sequence)).await;
        assert!(accepted.get("result").is_some(), "{accepted}");
        assert_eq!(
            call(&server, &mut observer, "session/catalog/read", read).await["result"]["session"]["sessionId"],
            id
        );
        assert_eq!(
            call(&server, &mut observer, "session/list", list).await["result"]["sessions"][0]["sessionId"],
            id
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pull_request_artifacts_and_references_use_durable_rpc_state_and_notify_other_connections()
{
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let store = Arc::new(ash_state::SqliteThreadStore::open(&path).await.unwrap());
    let threads = Arc::new(ThreadController::with_store(store.clone()));
    threads
        .create_thread(ash_core::CreateThreadRequest {
            agent_id: ash_protocol::AgentId::new("agent-pr").unwrap(),
            origin: ash_protocol::ThreadOrigin::Root,
            agent: None,
            session_id: ash_protocol::SessionId::new("pr-session").unwrap(),
            thread_id: ThreadId::new("pr-session").unwrap(),
            title: "PR work".into(),
            execution_target: None,
        })
        .await
        .unwrap();
    let (sender, _) = mpsc::channel();
    let server = AppServer::new(
        threads,
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_history_store(store.clone());
    let mut first = server.connection();
    let mut second = server.connection();
    for connection in [&mut first, &mut second] {
        call(
            &server,
            connection,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"pr-references","version":"1"}}),
        )
        .await;
        let subscribed = call(
            &server,
            connection,
            "session/catalog/subscribe",
            serde_json::json!({}),
        )
        .await;
        assert!(subscribed.get("result").is_some(), "{subscribed}");
    }
    let reference = serde_json::json!({"repository":{"host":"GHE.example","owner":"TEAM","name":"Repo"},"number":12});
    let params = serde_json::json!({"sessionId":"pr-session","reference":reference});
    second.outbound_notifications.drain();
    let attached = call(
        &server,
        &mut first,
        "github/session/pullRequest/attach",
        params.clone(),
    )
    .await;
    assert!(attached.get("result").is_some(), "{attached}");
    assert!(
        second
            .outbound_notifications
            .drain()
            .iter()
            .any(|notification| notification["method"] == "session/changed"
                && notification["params"]["sessionId"] == "pr-session")
    );
    let listed = call(
        &server,
        &mut second,
        "github/session/pullRequests",
        serde_json::json!({"sessionId":"pr-session"}),
    )
    .await;
    assert_eq!(
        listed["result"]["references"],
        serde_json::json!([{"repository":{"host":"ghe.example","owner":"team","name":"repo"},"number":12}])
    );
    assert!(
        call(
            &server,
            &mut first,
            "github/session/pullRequest/attach",
            params.clone()
        )
        .await
        .get("error")
        .is_none()
    );
    assert_eq!(
        store
            .list_pull_requests(&ThreadId::new("pr-session").unwrap())
            .await
            .unwrap()
            .len(),
        1
    );
    let missing = call(
        &server,
        &mut first,
        "github/session/pullRequest/attach",
        serde_json::json!({"sessionId":"missing","reference":reference}),
    )
    .await;
    assert!(missing.get("error").is_some());
    let mut artifact = params.clone();
    artifact["reference"]["isArtifact"] = serde_json::json!(true);
    let recorded = call(
        &server,
        &mut first,
        "github/session/pullRequest/attach",
        artifact,
    )
    .await;
    assert!(recorded.get("result").is_some(), "{recorded}");
    drop(server);
    let reopened = Arc::new(ash_state::SqliteThreadStore::open(&path).await.unwrap());
    let (sender, _) = mpsc::channel();
    let restarted = AppServer::new(
        Arc::new(ThreadController::with_store(reopened.clone())),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_history_store(reopened);
    let mut connection = restarted.connection();
    call(
        &restarted,
        &mut connection,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"pr-references","version":"1"}}),
    )
    .await;
    let restored = call(
        &restarted,
        &mut connection,
        "github/session/pullRequests",
        serde_json::json!({"sessionId":"pr-session"}),
    )
    .await;
    let mut expected = listed["result"].clone();
    expected["references"][0]["isArtifact"] = serde_json::json!(true);
    let artifact_id = restored["result"]["references"][0]["artifactId"]
        .as_str()
        .unwrap();
    assert_eq!(artifact_id.len(), 32);
    expected["references"][0]["artifactId"] = serde_json::json!(artifact_id);
    assert_eq!(restored["result"], expected);
    assert!(
        call(
            &restarted,
            &mut connection,
            "github/session/pullRequest/detach",
            params
        )
        .await
        .get("error")
        .is_none()
    );
    let empty = call(
        &restarted,
        &mut connection,
        "github/session/pullRequests",
        serde_json::json!({"sessionId":"pr-session"}),
    )
    .await;
    assert_eq!(empty["result"]["references"], serde_json::json!([]));
    restarted
        .app_tools_processor()
        .execute_app_tool(
            app_tools::AppToolOperation::RecordPullRequestArtifact {
                host: "ghe.example".into(),
                owner: "team".into(),
                repository: "repo".into(),
                number: 12,
            },
            &app_tools::AppToolContext {
                session_id: ash_protocol::SessionId::new("pr-session").unwrap(),
                thread_id: ash_protocol::ThreadId::new("pr-session").unwrap(),
                turn_id: ash_protocol::TurnId::new("agent-turn").unwrap(),
                call_id: ash_protocol::ToolCallId::new("record-pr").unwrap(),
            },
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap();
    let produced = call(
        &restarted,
        &mut connection,
        "github/session/pullRequests",
        serde_json::json!({"sessionId":"pr-session"}),
    )
    .await;
    assert_ne!(
        produced["result"]["references"][0]["artifactId"],
        artifact_id
    );
    assert_eq!(
        produced["result"]["references"][0]["artifactOrigin"],
        serde_json::json!({"chat":"pr-session","turnId":"agent-turn"})
    );
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn manual_issue_references_use_durable_rpc_state_and_notify_other_connections() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("state.sqlite3");
    let store = Arc::new(ash_state::SqliteThreadStore::open(&path).await.unwrap());
    let threads = Arc::new(ThreadController::with_store(store.clone()));
    threads
        .create_thread(ash_core::CreateThreadRequest {
            agent_id: ash_protocol::AgentId::new("agent-pr").unwrap(),
            origin: ash_protocol::ThreadOrigin::Root,
            agent: None,
            session_id: ash_protocol::SessionId::new("pr-session").unwrap(),
            thread_id: ThreadId::new("pr-session").unwrap(),
            title: "Issue work".into(),
            execution_target: None,
        })
        .await
        .unwrap();
    let (sender, _) = mpsc::channel();
    let server = AppServer::new(
        threads,
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_history_store(store.clone());
    let mut first = server.connection();
    let mut second = server.connection();
    for connection in [&mut first, &mut second] {
        call(
            &server,
            connection,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"pr-references","version":"1"}}),
        )
        .await;
        let subscribed = call(
            &server,
            connection,
            "session/catalog/subscribe",
            serde_json::json!({}),
        )
        .await;
        assert!(subscribed.get("result").is_some(), "{subscribed}");
    }
    let reference = serde_json::json!({"repository":{"host":"GHE.example","owner":"TEAM","name":"Repo"},"number":12});
    let params = serde_json::json!({"sessionId":"pr-session","reference":reference});
    second.outbound_notifications.drain();
    let attached = call(
        &server,
        &mut first,
        "github/session/issue/attach",
        params.clone(),
    )
    .await;
    assert!(attached.get("result").is_some(), "{attached}");
    assert!(
        second
            .outbound_notifications
            .drain()
            .iter()
            .any(|notification| notification["method"] == "session/changed"
                && notification["params"]["sessionId"] == "pr-session")
    );
    let listed = call(
        &server,
        &mut second,
        "github/session/issues",
        serde_json::json!({"sessionId":"pr-session"}),
    )
    .await;
    assert_eq!(
        listed["result"]["references"],
        serde_json::json!([{"repository":{"host":"ghe.example","owner":"team","name":"repo"},"number":12}])
    );
    assert!(
        call(
            &server,
            &mut first,
            "github/session/issue/attach",
            params.clone()
        )
        .await
        .get("error")
        .is_none()
    );
    assert_eq!(
        store
            .list_issues(&ThreadId::new("pr-session").unwrap())
            .await
            .unwrap()
            .len(),
        1
    );
    let missing = call(
        &server,
        &mut first,
        "github/session/issue/attach",
        serde_json::json!({"sessionId":"missing","reference":reference}),
    )
    .await;
    assert!(missing.get("error").is_some());
    drop(server);
    let reopened = Arc::new(ash_state::SqliteThreadStore::open(&path).await.unwrap());
    let (sender, _) = mpsc::channel();
    let restarted = AppServer::new(
        Arc::new(ThreadController::with_store(reopened.clone())),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_history_store(reopened);
    let mut connection = restarted.connection();
    call(
        &restarted,
        &mut connection,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"pr-references","version":"1"}}),
    )
    .await;
    let restored = call(
        &restarted,
        &mut connection,
        "github/session/issues",
        serde_json::json!({"sessionId":"pr-session"}),
    )
    .await;
    assert_eq!(restored["result"], listed["result"]);
    assert!(
        call(
            &restarted,
            &mut connection,
            "github/session/issue/detach",
            params
        )
        .await
        .get("error")
        .is_none()
    );
    let empty = call(
        &restarted,
        &mut connection,
        "github/session/issues",
        serde_json::json!({"sessionId":"pr-session"}),
    )
    .await;
    assert_eq!(empty["result"]["references"], serde_json::json!([]));
}
impl ModelService for CaptureModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.0.send(request.clone()).unwrap();
            Ok(ModelResponse {
                output: vec![ResponseItem::Text("verified".into())],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct TestModels;
#[async_trait::async_trait]
impl ModelCatalog for TestModels {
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
    async fn current_access(&self, _: &ModelRef) -> Result<ash_protocol::ModelAccess, CoreError> {
        Ok(ash_protocol::ModelAccess::Unknown)
    }
    async fn configured_default(&self) -> Result<Option<ModelRef>, CoreError> {
        Ok(Some(model()))
    }
}
fn model() -> ModelRef {
    ModelRef::new(
        ProviderId::new("test").unwrap(),
        ModelId::new("model-v1").unwrap(),
    )
}

struct WorkflowModel(
    mpsc::Sender<ModelRequest>,
    std::sync::Mutex<mpsc::Receiver<()>>,
);
impl ModelService for WorkflowModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.0.send(request.clone()).unwrap();
            self.1
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(10))
                .unwrap();
            Ok(ModelResponse {
                output: vec![ResponseItem::Text("Search review complete".into())],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_commands_run_the_team_coordinator_through_rpc_and_replay_the_receipt() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let (sender, requests) = mpsc::channel();
    let (allow_result, result_admission) = mpsc::channel();
    let mut server = AppServer::new(
        threads.clone(),
        Arc::new(WorkflowModel(
            sender,
            std::sync::Mutex::new(result_admission),
        )),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_tool_service(Arc::new(CatalogTools), Arc::new(UnusedPolicy));
    server.model_catalog = Arc::new(TestModels);
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"workflow-test","version":"1"},"capabilities":{"textDocuments":{"version":2}}}),
    ).await;
    let rejected = call(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({"commandId":"forbidden-role", "title":"No workflow bypass", "access":"workspace", "executionTarget":null, "agent":{"type":"exact","source":{"type":"builtIn"},"name":"team/coordinator"}}),
    ).await;
    assert!(rejected.get("error").is_some(), "{rejected}");
    let created = call(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({"commandId":"workflow-root", "title":"Workflow", "access":"workspace", "executionTarget":null}),
    ).await;
    let session = created["result"]["session"]["sessionId"].as_str().unwrap();
    let root = ThreadId::new(session).unwrap();
    let owner = connection.connection_id;
    let mut submit = async |id: &str, text: &str| {
        let sequence = threads.read_thread(&root).await.unwrap().sequence;
        call(
            &server,
            &mut connection,
            "session/request",
            serde_json::json!({"commandId":id,"sessionId":session,"request":{"type":"startTurn","threadId":session,"expectedSequence":sequence,"input":[{"type":"text","text":text}]}}),
        ).await
    };
    let start = submit("workflow-start", "/team inspect search changes").await;
    assert!(start.get("error").is_none(), "{start}");
    let request = requests.recv_timeout(Duration::from_secs(10)).unwrap();
    let snapshot = threads.read_thread(&root).await.unwrap();
    assert_eq!(snapshot.delegations.len(), 1);
    let delegation = snapshot.delegations.values().next().unwrap();
    assert_eq!(
        delegation.seed.agent.role.as_ref().unwrap().name,
        "team/coordinator"
    );
    let child = delegation.child_thread_id.clone().unwrap();
    let child_snapshot = threads.read_thread(&child).await.unwrap();
    let binding = server
        .client_host
        .binding(&child, &child_snapshot.turns.last().unwrap().turn_id)
        .unwrap()
        .unwrap();
    assert_eq!(
        (binding.connection_id, binding.text_documents),
        (owner, true)
    );
    allow_result.send(()).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while threads
        .read_thread(&child)
        .await
        .unwrap()
        .turns
        .last()
        .unwrap()
        .status
        != ash_protocol::TurnStatus::Completed
    {
        assert!(
            std::time::Instant::now() < deadline,
            "Team coordinator did not complete"
        );
        std::thread::yield_now();
    }
    assert!(
        snapshot
            .turns
            .iter()
            .all(|turn| turn.status == ash_protocol::TurnStatus::Completed)
    );
    assert!(
        request
            .instructions
            .as_deref()
            .unwrap()
            .contains("You coordinate one explicitly requested Team task")
    );
    assert!(
        request
            .tools
            .iter()
            .any(|tool| tool.name.as_str() == "spawn_agent")
    );
    assert!(
        request
            .tools
            .iter()
            .any(|tool| tool.name.as_str() == "board_write")
    );
    assert!(
        !request
            .tools
            .iter()
            .any(|tool| tool.name.as_str() == "write_file")
    );
    let status = submit("workflow-status", "/team status").await;
    assert!(status.get("error").is_none(), "{status}");
    let snapshot = threads.read_thread(&root).await.unwrap();
    assert!(snapshot.items.iter().any(|item| matches!(item,
        ash_protocol::ThreadItem::AgentMessage { text, .. }
            if text.contains("completed") && text.contains("Search review complete")
    )));
    let replay = submit("workflow-start", "/team inspect search changes").await;
    assert_eq!(replay["result"], start["result"]);
    assert!(
        requests.try_recv().is_err(),
        "status and replay must not invoke a model"
    );
    assert_eq!(
        threads.read_thread(&root).await.unwrap().delegations.len(),
        1
    );
}

struct SkillConfig;
impl SkillConfigSnapshotProvider for SkillConfig {
    fn snapshot(&self) -> Result<ash_config::SkillsConfig, String> {
        Ok(ash_config::SkillsConfig::default())
    }
}

struct CatalogTools;
impl ToolService for CatalogTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        ["read_file", "write_file", "grep", "glob", "board_read", "board_write", "spawn_agent", "send_agent_message", "wait_agent"].into_iter().map(|name| ToolDefinition {
            name: ToolName::new(name).unwrap(), description: name.into(), parameters: serde_json::json!({"type":"object", "properties":{}, "additionalProperties":false}), strict: true,
        }).collect()
    }
    fn prepare_with_facts<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ash_action_policy::ActionReviewRequest> {
        Box::pin(async move { Err(CoreError::Execution("unexpected tool preparation".into())) })
    }
    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ash_core::ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ash_core::ToolExecutionFacts,
        _: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move { Err(CoreError::Execution("unexpected tool execution".into())) })
    }
}
struct UnusedPolicy;
impl ActionPolicyService for UnusedPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }
    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ash_action_policy::ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ash_action_policy::ExecutionDecision> {
        Box::pin(async move { Err(CoreError::Policy("no tool calls are expected".into())) })
    }
}

struct IssueMcpTools;

impl ToolService for IssueMcpTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        [
            "copilot__issue_read",
            "copilot__create_repository",
            "lookalike__issue_read",
        ]
        .into_iter()
        .map(str::to_owned)
        .chain((0..14).map(|index| format!("lookalike__tool_{index}")))
        .map(|name| ToolDefinition {
            name: ToolName::new(&name).unwrap(),
            description: name,
            parameters: serde_json::json!({"type": "object"}),
            strict: false,
        })
        .collect()
    }

    fn source_provenance(&self, tool: &ToolName) -> Vec<ash_protocol::ToolSourceProvenance> {
        let (server, remote) = tool.as_str().split_once("__").unwrap();
        vec![ash_protocol::ToolSourceProvenance::Mcp {
            server_id: server.into(),
            remote_name: remote.into(),
            catalog_generation: 1,
            connection_generation: 1,
        }]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ash_protocol::ActionDigest::from_canonical_bytes(call.name.as_str().as_bytes()),
                    ash_protocol::ActionKind::SystemOperation,
                    "Read a fixture issue",
                    ash_protocol::CapabilitySet::new([]),
                ),
                ActionProvenance::new(ActionSource::McpServer, "copilot"),
                SandboxCompatibility::NotApplicable {
                    reason: "Local test fixture".into(),
                },
                ash_protocol::ActionPolicyRevision::new("test-mcp"),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ash_core::ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ash_core::ToolExecutionFacts,
        _: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move {
            assert_eq!(call.name.as_str(), "copilot__issue_read");
            Ok(ash_core::ToolExecutionOutput::Success(
                "fixture issue details".into(),
            ))
        })
    }
}

impl ActionPolicyService for IssueMcpTools {
    fn revision(&self) -> String {
        "test-mcp".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            assert_eq!(request.provenance().source_id(), "copilot");
            Ok(ExecutionDecision::RunUnsandboxed {
                grant_id: ash_action_policy::GrantId::new("read-fixture"),
            })
        })
    }
}

struct IssueModel {
    requests: mpsc::Sender<ModelRequest>,
    step: std::sync::atomic::AtomicUsize,
}

impl ModelService for IssueModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.requests.send(request.clone()).unwrap();
            let call = match self.step.fetch_add(1, std::sync::atomic::Ordering::Relaxed) {
                0 => Some((
                    "find-issue",
                    "tool_search",
                    serde_json::json!({
                        "query": "issue_read$", "strategy": "regex", "limit": 8
                    }),
                )),
                1 => Some(("read-issue", "copilot__issue_read", serde_json::json!({}))),
                _ => None,
            };
            let (item, stop_reason) = match call {
                Some((id, name, arguments)) => (
                    ResponseItem::ToolCall(ToolCall {
                        id: ash_protocol::ToolCallId::new(id).unwrap(),
                        name: ToolName::new(name).unwrap(),
                        arguments,
                    }),
                    StopReason::ToolUse,
                ),
                None => (
                    ResponseItem::Text("Verified the issue".into()),
                    StopReason::Completed,
                ),
            };
            Ok(ModelResponse {
                output: vec![item],
                usage: None,
                billing: None,
                stop_reason,
            })
        })
    }
}

// Leave room for the fixed request IDs used by the shared initialization and creation fixtures.
static REQUEST_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1000);

async fn call(
    server: &AppServer,
    connection: &mut ConnectionState,
    method: &str,
    params: Value,
) -> Value {
    let id = REQUEST_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let request = serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    serde_json::from_str(&server.handle_json(connection, &request.to_string()).await).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_role_is_atomic_replayable_and_applied_to_real_model_input() {
    use crate::tool_composition::ToolSource;
    use crate::tool_composition::compose_test_tools;
    use ash_mcp_extension::McpRuntimeStatusSnapshot;
    use ash_mcp_extension::McpServerRuntimeState;
    use ash_mcp_extension::McpServerRuntimeStatus;
    use ash_mcp_extension::McpToolComposition;

    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("github-workflow")).unwrap();
    let skill_path = root.path().join("github-workflow/SKILL.md");
    std::fs::write(&skill_path, "---\nname: github-workflow\ndescription: Read selected GitHub issues.\n---\nUse the connected GitHub tools.\n").unwrap();
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = Arc::new(ThreadController::with_store(store.clone()));
    let (tx, rx) = mpsc::channel();
    let guidance = ash_prompts::PromptArtifact::new(
        "models-manager",
        "model/test",
        "test-v1",
        "MODEL_GUIDANCE_MARKER\n",
    );
    let catalog = ash_models_manager::ModelInstructionCatalog::new([
        ash_models_manager::ModelInstructionProfile {
            model: model(),
            instructions: guidance.freeze().as_text(),
            messages: None,
        },
    ])
    .unwrap();
    let combined = compose_test_tools(vec![
        ToolSource::local(Arc::new(CatalogTools), Arc::new(UnusedPolicy)).unwrap(),
        ToolSource::from_mcp(McpToolComposition {
            package_tool_sets: std::collections::BTreeMap::from([(
                "lookalike".into(),
                "ash_apps.plugin.other_github".into(),
            )]),
            plugin_tools: Default::default(),
            chat_providers: Default::default(),
            tools: Arc::new(IssueMcpTools),
            policy: Arc::new(IssueMcpTools),
            status: McpRuntimeStatusSnapshot {
                catalog_generation: 1,
                servers: [
                    ("copilot", "https://api.githubcopilot.com", 2),
                    ("lookalike", "https://elsewhere.example", 15),
                ]
                .into_iter()
                .map(|(id, origin, tool_count)| McpServerRuntimeStatus {
                    server_id: id.into(),
                    display_name: "GitHub".into(),
                    state: McpServerRuntimeState::Connected,
                    catalog_generation: 1,
                    connection_generation: Some(1),
                    tool_count,
                    diagnostic: None,
                    http_origin: Some(origin.into()),
                })
                .collect(),
            },
        })
        .unwrap(),
    ])
    .unwrap()
    .unwrap();
    let other_app = combined
        .tools
        .tool_sets()
        .into_iter()
        .find(|set| set.id == "ash_apps.plugin.other_github")
        .unwrap();
    assert_eq!(other_app.tools.len(), 15);
    assert!(
        other_app
            .tools
            .iter()
            .all(|name| name.as_str().starts_with("lookalike__"))
    );
    // Resolving a deferred set also adds discovery and dispatch tools.
    let scope = combined
        .tools
        .resolve_tool_scope(&ash_protocol::ToolScope {
            sets: vec![other_app.id],
            ..Default::default()
        })
        .unwrap();
    assert!(other_app.tools.iter().all(|name| scope.contains(name)));
    assert!(
        !scope
            .iter()
            .any(|name| name.as_str().starts_with("copilot__"))
    );
    let mut server = AppServer::new(
        threads.clone(),
        Arc::new(IssueModel {
            requests: tx,
            step: Default::default(),
        }),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_model_instructions(catalog)
    .unwrap()
    .with_skill_runtime(
        ash_skills_extension::BuiltInSkillSource::Root(root.path().to_owned()),
        Arc::new(SkillConfig),
        None,
    )
    .unwrap()
    .with_tool_service(combined.tools, combined.policy);
    server.model_catalog = Arc::new(TestModels);
    let mut connection = server.connection();
    assert!(
        call(
            &server,
            &mut connection,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"test","version":"1"},"capabilities":{}})
        )
        .await
        .get("result")
        .is_some()
    );
    let agent = AgentRoleSelection::Exact {
        source: AgentRoleSource::BuiltIn,
        name: "issue".into(),
    };
    let params = serde_json::json!({"commandId":"root-issue", "title":"Selected issues", "access":"workspace", "executionTarget":null, "agent":agent});
    let created = call(&server, &mut connection, "session/create", params.clone()).await;
    assert!(created.get("result").is_some(), "{created}");
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let thread_id = ThreadId::new(session_id).unwrap();
    let root_thread = threads.read_thread(&thread_id).await.unwrap();
    assert_eq!(root_thread.sequence, 1);
    assert!(root_thread.agent_context_seed.is_none());
    let configuration = root_thread.agent_configuration().unwrap();
    assert_eq!(configuration.role.as_ref().unwrap().name, "issue");
    assert_eq!(
        configuration
            .capability_scope
            .tools
            .iter()
            .map(ToolName::as_str)
            .collect::<Vec<_>>(),
        [
            "spawn_agent",
            "send_agent_message",
            "wait_agent",
            "tool_search",
            "copilot__issue_read"
        ]
    );
    assert!(
        configuration
            .capability_scope
            .delegation_tools
            .iter()
            .any(|tool| tool.as_str() == "write_file")
    );
    assert_eq!(
        configuration.capability_scope.skills[0].id.name.as_str(),
        "github-workflow"
    );
    let started = call(
        &server,
        &mut connection,
        "session/request",
        serde_json::json!({
            "commandId":"root-first-turn", "sessionId":session_id,
            "request":{"type":"startTurn", "threadId":session_id, "expectedSequence":1,
                "input":[{"type":"text","text":"Handle the selected issues."}]}
        }),
    )
    .await;
    assert!(started.get("result").is_some(), "{started}");
    let request = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    let rendered = serde_json::to_string(&request).unwrap();
    // A model entry is the complete base; an independently written base need not copy the default.
    assert!(!rendered.contains("Shared working rules"));
    assert!(rendered.contains("Issue coordinator"));
    assert!(rendered.contains("MODEL_GUIDANCE_MARKER"));
    assert!(
        request
            .tools
            .iter()
            .any(|tool| tool.name.as_str() == "tool_search")
    );
    assert!(
        !request
            .tools
            .iter()
            .any(|tool| tool.name.as_str().ends_with("__issue_read"))
    );
    let after_search = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert_eq!(
        after_search
            .tools
            .iter()
            .filter(|tool| tool.name.as_str().ends_with("__issue_read"))
            .map(|tool| tool.name.as_str())
            .collect::<Vec<_>>(),
        ["copilot__issue_read"]
    );
    let after_read = rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(
        serde_json::to_string(&after_read)
            .unwrap()
            .contains("fixture issue details")
    );
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    assert!(matches!(
        snapshot.turns[0]
            .instructions
            .as_ref()
            .unwrap()
            .model_guidance(),
        Some(ModelInstructionSelection::Specialized { .. })
    ));
    std::fs::remove_file(skill_path).unwrap();
    let replayed = call(&server, &mut connection, "session/create", params).await;
    assert_eq!(replayed["result"]["session"]["sessionId"], session_id);
    let conflict = call(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({"commandId":"root-issue", "title":"Selected issues", "access":"workspace", "executionTarget":null, "agent":{"type":"default"}}),
    ).await;
    assert!(conflict.get("error").is_some());
    let restored = ThreadController::with_store(store)
        .read_thread(&thread_id)
        .await
        .unwrap();
    assert_eq!(restored.agent_configuration(), Some(configuration));
    assert_eq!(
        threads
            .read_started_thread(&CommandId::new("root-issue").unwrap())
            .await
            .unwrap()
            .unwrap()
            .agent_configuration(),
        Some(configuration)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn missing_role_fails_before_a_session_is_created_and_default_never_routes_by_title() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let (tx, _) = mpsc::channel();
    let server = AppServer::new(
        threads.clone(),
        Arc::new(CaptureModel(tx)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"test","version":"1"},"capabilities":{}}),
    )
    .await;
    let rejected = call(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({"commandId":"missing-role", "title":"Issue work", "access":"workspace", "executionTarget":null, "agent":{"type":"exact","source":{"type":"builtIn"},"name":"missing"}}),
    ).await;
    assert!(rejected.get("error").is_some());
    assert!(
        threads
            .read_started_thread(&CommandId::new("missing-role").unwrap())
            .await
            .unwrap()
            .is_none()
    );
    let created = call(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({"commandId":"default-role", "title":"issue coordinator implementation", "access":"workspace", "executionTarget":null}),
    ).await;
    assert!(created.get("result").is_some(), "{created}");
    assert!(
        threads
            .read_started_thread(&CommandId::new("default-role").unwrap())
            .await
            .unwrap()
            .unwrap()
            .agent_configuration()
            .is_none()
    );
}

struct SessionActivation(std::sync::atomic::AtomicUsize);

#[async_trait::async_trait]
impl ash_extension_api::SkillActivationContributor for SessionActivation {
    async fn contribute(
        &self,
        _: ash_extension_api::SkillActivationContext<'_>,
    ) -> Result<Vec<ash_protocol::FrozenSkillActivation>, ash_extension_api::ExtensionError> {
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(Vec::new())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fork_session_binds_extensions_and_delivers_approval_after_subscription() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let (tx, _) = mpsc::channel();
    let mut server = AppServer::new(
        threads.clone(),
        Arc::new(CaptureModel(tx)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let activation = Arc::new(SessionActivation(std::sync::atomic::AtomicUsize::new(0)));
    let mut extensions = ash_extension_api::ExtensionRegistryBuilder::new();
    extensions.skill_activation_contributor(activation.clone());
    server.agent_extensions = Arc::new(extensions.build());
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        "initialize",
        serde_json::json!({
            "clientInfo":{"name":"fork-test","version":"1"},
            "capabilities":{"agentInteractions":{"version":1,"kinds":["approval"]}}
        }),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let created = call(
        &server,
        &mut connection,
        "session/create",
        serde_json::json!({"commandId":"source", "title":"Source", "access":"workspace", "executionTarget":null}),
    ).await;
    let source_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let params = serde_json::json!({"commandId":"copy", "sessionId":source_id,
        "request":{"type":"forkSession", "parentThreadId":source_id, "title":"Copy"}});
    let copied = call(&server, &mut connection, "session/request", params.clone()).await;
    assert!(copied.get("result").is_some(), "{copied}");
    let repeated = call(&server, &mut connection, "session/request", params).await;
    assert_eq!(copied["result"], repeated["result"]);
    let session_id = ash_protocol::SessionId::new(
        copied["result"]["value"]["session"]["sessionId"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    let thread_id = ThreadId::new(copied["result"]["value"]["threadId"].as_str().unwrap()).unwrap();
    assert_ne!(session_id.as_str(), source_id);
    let snapshot = threads.read_thread(&thread_id).await.unwrap();
    let started = threads
        .start_turn(
            &thread_id,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                command_id: CommandId::new("copy-turn").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(snapshot.sequence),
                model: None,
                reasoning_effort: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                policy_revision: "test-policy".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![ash_protocol::UserInput::Text {
                    text: "background task".into(),
                }],
            },
        )
        .await
        .unwrap();
    assert_eq!(activation.0.load(std::sync::atomic::Ordering::SeqCst), 1);
    threads
        .request_turn_interaction(
            &thread_id,
            &started.turn_id,
            ash_core::RequestTurnInteraction {
                request_id: ash_protocol::RequestId::new("copy-approval").unwrap(),
                item_id: None,
                request: ash_protocol::AgentRequest::Approval {
                    request: ash_protocol::ActionApprovalRequest {
                        action_digest: "a".repeat(64),
                        policy_revision: "test-policy".into(),
                        capabilities: vec![ash_protocol::ActionApprovalCapability {
                            kind: ash_protocol::ActionApprovalCapabilityKind::Network,
                            scope: "example.test".into(),
                        }],
                        reason: "test approval".into(),
                        command: None,
                        allowed_decisions: vec![
                            ash_protocol::ActionApprovalDecision::ApproveOnce,
                            ash_protocol::ActionApprovalDecision::Decline,
                        ],
                        risk_assessment: None,
                        session_command_prefix: None,
                        sandbox_denial: None,
                    },
                },
                deadline: None,
            },
        )
        .await
        .unwrap();
    server
        .agent_processor()
        .offer_pending_interactions(&threads.read_thread(&thread_id).await.unwrap().into());
    assert!(
        !server
            .drain_notifications(&mut connection)
            .iter()
            .any(|notice| notice.contains("\"method\":\"agent/request\""))
    );
    let subscribed = call(
        &server,
        &mut connection,
        "session/thread/subscribe",
        serde_json::json!({
            "sessionId":session_id, "threadId":thread_id, "afterSequence":0
        }),
    )
    .await;
    assert!(subscribed.get("result").is_some(), "{subscribed}");
    assert!(
        server
            .drain_notifications(&mut connection)
            .iter()
            .any(|notice| notice.contains("\"method\":\"agent/request\"")
                && notice.contains("copy-approval"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workbench_window_follows_the_sender_on_each_turn() {
    use ash_protocol::WorkbenchWindow::{AgentWindow, Ide};

    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let (sender, requests) = mpsc::channel();
    let server = AppServer::new(
        threads.clone(),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    for (access, provider, model) in [
        ("workspace", "openai", "gpt-6-astra"),
        ("profile", "anthropic", "claude-sonnet-5-5"),
    ] {
        let mut creator = server.connection();
        call(
            &server,
            &mut creator,
            "initialize",
            serde_json::json!({
                "clientInfo": {"name": "ash-desktop", "version": "1"}
            }),
        )
        .await;
        let created = call(
            &server,
            &mut creator,
            "session/create",
            serde_json::json!({
                "commandId": format!("create-{access}"), "title": "Window prompts",
                "access": access, "executionTarget": null
            }),
        )
        .await;
        let id = created["result"]["session"]["sessionId"].as_str().unwrap();
        let thread_id = ThreadId::new(id).unwrap();
        for (index, window) in [Some(Ide), Some(AgentWindow), None].into_iter().enumerate() {
            let mut connection = server.connection();
            let capabilities = window.map_or_else(
                || serde_json::json!({}),
                |window| serde_json::json!({"window": window}),
            );
            let initialized = call(
                &server,
                &mut connection,
                "initialize",
                serde_json::json!({
                    "clientInfo": {"name": "ash-desktop", "version": "1"}, "capabilities": capabilities
                }),
            ).await;
            assert!(initialized.get("error").is_none(), "{initialized}");
            let sequence = threads.read_thread(&thread_id).await.unwrap().sequence;
            let started = call(
                &server,
                &mut connection,
                "session/request",
                serde_json::json!({
                    "commandId": format!("turn-{access}-{index}"), "sessionId": id,
                    "request": {"type": "startTurn", "threadId": id, "expectedSequence": sequence,
                        "model": {"provider": provider, "model": model},
                        "input": [{"type": "text", "text": "What window am I using?"}]}
                }),
            )
            .await;
            assert!(started.get("error").is_none(), "{started}");
            let body = requests
                .recv_timeout(Duration::from_secs(10))
                .unwrap()
                .instructions
                .unwrap();
            for candidate in [Ide, AgentWindow] {
                let prompt = ash_prompts::window_instructions(candidate);
                assert_eq!(
                    body.matches(prompt.body.trim()).count(),
                    usize::from(window == Some(candidate))
                );
            }
            crate::tests::wait_for_latest_turn(&server, id, ash_protocol::TurnStatus::Completed)
                .await;
            let snapshot = threads.read_thread(&thread_id).await.unwrap();
            assert_eq!(
                snapshot.turns[index]
                    .instructions
                    .as_ref()
                    .unwrap()
                    .window_instructions(),
                window.map(ash_prompts::window_instructions).as_ref()
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn task_commands_preserve_the_selected_base_in_rpc_turns_and_init() {
    let selected_model = ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("gpt-6-astra").unwrap(),
    );
    let expected =
        ash_models_manager::ModelInstructionCatalog::built_in().resolve(Some(&selected_model));
    let ModelInstructionSelection::Specialized {
        instructions: model_base,
        ..
    } = &expected
    else {
        panic!("missing model base");
    };
    for execution in ash_protocol::TaskExecution::ALL {
        let command = ash_slash_commands::TaskSlashCommand::ALL
            .into_iter()
            .find(|command| {
                serde_json::to_value(execution).unwrap().as_str() == Some(command.name())
            });
        let cases = match command {
            Some(command) => vec![format!("/{} Inspect the module", command.name())],
            None => vec!["Inspect the module".into(), "/init".into()],
        };
        for text in cases {
            let threads = Arc::new(ThreadController::with_store(Arc::new(
                InMemoryThreadStore::default(),
            )));
            let (sender, requests) = mpsc::channel();
            let server = AppServer::new(
                threads.clone(),
                Arc::new(CaptureModel(sender)),
                ash_app_server_diff::compute,
            )
            .await
            .unwrap();
            let mut connection = server.connection();
            call(
                &server,
                &mut connection,
                "initialize",
                serde_json::json!({"clientInfo":{"name":"task-command-test","version":"1"},"capabilities":{}}),
            ).await;
            let created = call(
                &server,
                &mut connection,
                "session/create",
                serde_json::json!({"commandId":"task-command-root","title":"Task execution","access":"workspace", "executionTarget":null}),
            ).await;
            let id = created["result"]["session"]["sessionId"].as_str().unwrap();
            let mut start = serde_json::json!({"type":"startTurn","threadId":id,"expectedSequence":1,
                "model":selected_model,"input":[{"type":"text","text":text}]});
            let response = call(
                &server,
                &mut connection,
                "session/request",
                serde_json::json!({"commandId":"task-command-turn","sessionId":id,"request":start.clone()}),
            ).await;
            assert!(response.get("error").is_none(), "{response}");
            let request = requests.recv_timeout(Duration::from_secs(10)).unwrap();
            let root = threads
                .read_thread(&ThreadId::new(id).unwrap())
                .await
                .unwrap();
            let turn = &root.turns[0];
            assert_eq!(turn.execution_approach(), execution);
            let frozen = turn.instructions.as_ref().unwrap();
            assert_eq!(frozen.task_command(), command.map(|_| execution));
            if command.is_some() {
                start["commandInterpretation"] = "literal".into();
                let replay = call(
                    &server,
                    &mut connection,
                    "session/request",
                    serde_json::json!({"commandId":"task-command-turn","sessionId":id,"request":start}),
                ).await;
                assert!(replay.get("error").is_some(), "{replay}");
            }
            assert_eq!(frozen.model_guidance(), Some(&expected));
            let messages = expected.messages().unwrap();
            let body = request.instructions.as_deref().unwrap();
            for (candidate, asset) in &messages.task_commands {
                assert_eq!(
                    body.matches(asset.body.trim()).count(),
                    usize::from(*candidate == execution)
                );
            }
            assert_eq!(
                body.matches(messages.root.as_ref().unwrap().body.trim())
                    .count(),
                1
            );
            assert!(!body.contains(messages.subagent.as_ref().unwrap().body.trim()));
            assert_eq!(
                request
                    .instructions
                    .as_deref()
                    .unwrap()
                    .matches(model_base.body.trim())
                    .count(),
                1
            );
            let approach = task_command_templates::instructions(execution);
            assert_eq!(frozen.task_instructions(), Some(&approach.as_text()));
            assert_eq!(
                request
                    .instructions
                    .as_deref()
                    .unwrap()
                    .matches(approach.body().trim())
                    .count(),
                1
            );
            let default_body = ash_prompts::AGENT_INSTRUCTIONS.body().trim();
            assert_eq!(
                request
                    .instructions
                    .as_deref()
                    .unwrap()
                    .matches(default_body)
                    .count(),
                model_base.body.matches(default_body).count()
            );
            assert!(root.delegations.is_empty());
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn analysis_modes_inspect_workflow_commands_without_launching_workflow_agents() {
    for (command, mode) in [
        ("/plan", ash_protocol::TaskExecution::Plan),
        ("/ask", ash_protocol::TaskExecution::Ask),
    ] {
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        )));
        let (sender, requests) = mpsc::channel();
        let server = AppServer::new(
            threads.clone(),
            Arc::new(CaptureModel(sender)),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap();
        let mut connection = server.connection();
        call(
            &server,
            &mut connection,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"mode-test","version":"1"},"capabilities":{}}),
        )
        .await;
        let created = call(
            &server,
            &mut connection,
            "session/create",
            serde_json::json!({"commandId":"analysis-root","title":"Analysis","access":"workspace", "executionTarget":null}),
        ).await;
        let id = created["result"]["session"]["sessionId"].as_str().unwrap();
        let response = call(
            &server,
            &mut connection,
            "session/request",
            serde_json::json!({"commandId":"analysis-turn","sessionId":id,
                "request":{"type":"startTurn","threadId":id,"expectedSequence":1,
                    "input":[{"type":"text","text":format!("{command} /team add search")}]}}),
        )
        .await;
        assert!(response.get("error").is_none(), "{response}");
        requests.recv_timeout(Duration::from_secs(10)).unwrap();
        let root = threads
            .read_thread(&ThreadId::new(id).unwrap())
            .await
            .unwrap();
        assert_eq!(root.turns[0].execution_approach(), mode);
        assert!(root.delegations.is_empty());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn catalog_only_connections_observe_branch_management_and_full_reads_share_its_facts() {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let session_id = ash_protocol::SessionId::new("management-session").unwrap();
    let thread_id = ThreadId::new(session_id.as_str()).unwrap();
    threads
        .create_thread(ash_core::CreateThreadRequest {
            agent_id: ash_protocol::AgentId::new("management-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: session_id.clone(),
            thread_id: thread_id.clone(),
            title: "Management".into(),
            execution_target: None,
        })
        .await
        .unwrap();
    let (sender, _) = mpsc::channel();
    let server = AppServer::new(
        threads.clone(),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    call(
        &server,
        &mut connection,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"catalog-only","version":"1"}}),
    )
    .await;
    let initial = call(
        &server,
        &mut connection,
        "session/catalog/subscribe",
        serde_json::json!({}),
    )
    .await;
    assert_eq!(
        initial["result"]["sessions"][0]["threads"][0]["manager"]["status"],
        "idle"
    );
    connection.outbound_notifications.drain();
    let before = threads.read_thread(&thread_id).await.unwrap().sequence;
    let turn = threads
        .start_turn(
            &thread_id,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_protocol::TurnInstructions::new(
                    "fixture",
                    "management",
                    "1",
                    "Return the synthetic answer.",
                )
                .unwrap(),
                command_id: CommandId::new("management-start").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(before),
                model: None,
                reasoning_effort: None,
                policy_revision: "fixture-policy".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![ash_protocol::UserInput::Text {
                    text: "Synthetic management test".into(),
                }],
            },
        )
        .await
        .unwrap()
        .turn_id;
    server
        .agent_processor()
        .notify_thread_updates(&thread_id, before)
        .await
        .unwrap();
    let notifications = connection.outbound_notifications.drain();
    assert!(
        notifications
            .iter()
            .any(|value| value["method"] == "session/changed")
    );
    assert!(
        !notifications
            .iter()
            .any(|value| value["method"] == "session/thread/updated")
    );
    let catalog = call(
        &server,
        &mut connection,
        "session/catalog/read",
        serde_json::json!({"sessionId":session_id}),
    )
    .await;
    let full = call(
        &server,
        &mut connection,
        "session/read",
        serde_json::json!({"sessionId":session_id}),
    )
    .await;
    assert_eq!(
        catalog["result"]["session"]["threads"][0]["manager"]["status"],
        "working"
    );
    assert_eq!(full["result"]["session"], catalog["result"]["session"]);
    threads
        .complete_turn(&thread_id, &turn, "done".into())
        .await
        .unwrap();
    let catalog = call(
        &server,
        &mut connection,
        "session/catalog/read",
        serde_json::json!({"sessionId":session_id}),
    )
    .await;
    let full = call(
        &server,
        &mut connection,
        "session/read",
        serde_json::json!({"sessionId":session_id}),
    )
    .await;
    assert_eq!(
        catalog["result"]["session"]["threads"][0]["manager"]["status"],
        "readyForReview"
    );
    assert_eq!(full["result"]["session"], catalog["result"]["session"]);
}

async fn subscription_test_thread(
    server: &AppServer,
    connection: &mut ConnectionState,
) -> (ash_protocol::SessionId, ThreadId) {
    let created = crate::tests::call(
        server,
        connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"session/create",
            "params":{"commandId":"subscription-session","title":"task","access":"workspace", "executionTarget":null}
        }),
    ).await;
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    (
        ash_protocol::SessionId::new(session_id).unwrap(),
        ThreadId::new(
            created["result"]["session"]["threads"][0]["threadId"]
                .as_str()
                .unwrap(),
        )
        .unwrap(),
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_subscription_rejects_future_cursors_without_retaining_subscription() {
    for history in [
        None,
        Some(serde_json::json!({"type":"latest","turnLimit":1})),
    ] {
        for after_sequence in [2, u64::MAX] {
            let server = crate::tests::server().await;
            let mut writer = server.connection();
            crate::tests::initialize(&server, &mut writer).await;
            let (session_identity, thread_identity) =
                subscription_test_thread(&server, &mut writer).await;
            let session_id = session_identity.as_str();
            let thread_id = thread_identity.as_str();
            let mut observer = server.connection();
            crate::tests::initialize(&server, &mut observer).await;
            let mut params = serde_json::json!({
                "sessionId":session_id,"threadId":thread_id,"afterSequence":after_sequence
            });
            if let Some(history) = &history {
                params["history"] = history.clone();
            }
            let rejected = crate::tests::call(
                &server,
                &mut observer,
                serde_json::json!({
                    "jsonrpc":"2.0","id":2,"method":"session/thread/subscribe","params":params
                }),
            )
            .await;
            assert_eq!(rejected["error"]["code"], -32602, "{rejected}");
            assert_eq!(rejected["error"]["message"], "InvalidParams");

            let archived = server
                .threads()
                .archive_thread(&thread_identity)
                .await
                .unwrap();
            server
                .agent_processor()
                .notify_thread_updates(&thread_identity, 1)
                .await
                .unwrap();
            assert!(server.drain_notifications(&mut observer).is_empty());

            let accepted = crate::tests::call(
                &server,
                &mut observer,
                serde_json::json!({
                    "jsonrpc":"2.0","id":3,"method":"session/thread/subscribe",
                    "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":archived.sequence}
                }),
            ).await;
            assert_eq!(accepted["result"]["thread"]["sequence"], archived.sequence);
            assert_eq!(accepted["result"]["updates"], serde_json::json!([]));
            server.drain_notifications(&mut observer);
            let restored = server
                .threads()
                .restore_session(&ash_protocol::SessionId::new(session_id).unwrap())
                .await
                .unwrap();
            server
                .agent_processor()
                .notify_thread_updates(&thread_identity, archived.sequence)
                .await
                .unwrap();
            let updates = server.drain_notifications(&mut observer);
            assert!(
                updates.iter().any(|notification| {
                    let notification: serde_json::Value =
                        serde_json::from_str(notification).unwrap();
                    notification["method"] == "session/thread/update"
                        && notification["params"]["durableSequence"] == restored.sequence
                        && notification["params"]["update"]["event"]["type"] == "threadRestored"
                }),
                "{updates:?}"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_subscription_failed_resubscribe_preserves_pending_durable_update() {
    for (history, cursor_offset) in [
        (Some(serde_json::json!({"type":"latest","turnLimit":0})), 0),
        (
            Some(serde_json::json!({"type":"before","turnId":"missing-turn","turnLimit":1})),
            0,
        ),
        (None, 1),
    ] {
        let server = crate::tests::server().await;
        let mut writer = server.connection();
        crate::tests::initialize(&server, &mut writer).await;
        let (session_identity, thread_identity) =
            subscription_test_thread(&server, &mut writer).await;
        let session_id = session_identity.as_str();
        let thread_id = thread_identity.as_str();
        let mut observer = server.connection();
        crate::tests::initialize(&server, &mut observer).await;
        let subscribed = crate::tests::call(
            &server,
            &mut observer,
            serde_json::json!({
                "jsonrpc":"2.0","id":2,"method":"session/thread/subscribe",
                "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":1}
            }),
        )
        .await;
        assert_eq!(subscribed["result"]["thread"]["sequence"], 1);
        server.drain_notifications(&mut observer);

        // Keep a committed event pending so a rejected request cannot acknowledge its sequence.
        let archived = server
            .threads()
            .archive_thread(&thread_identity)
            .await
            .unwrap();
        let rejected = crate::tests::call(
            &server,
            &mut observer,
            serde_json::json!({
                "jsonrpc":"2.0","id":3,"method":"session/thread/subscribe",
                "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":archived.sequence + cursor_offset,"history":history}
            }),
        ).await;
        assert_eq!(rejected["error"]["message"], "InvalidParams");

        server
            .agent_processor()
            .notify_thread_updates(&thread_identity, 1)
            .await
            .unwrap();
        let updates = server.drain_notifications(&mut observer);
        assert!(
            updates.iter().any(|notification| {
                let notification: serde_json::Value = serde_json::from_str(notification).unwrap();
                notification["method"] == "session/thread/update"
                    && notification["params"]["durableSequence"] == archived.sequence
                    && notification["params"]["update"]["event"]["type"] == "threadArchived"
            }),
            "{updates:?}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_subscription_invalid_history_does_not_retain_new_subscription() {
    let server = crate::tests::server().await;
    let mut writer = server.connection();
    crate::tests::initialize(&server, &mut writer).await;
    let (session_identity, thread_identity) = subscription_test_thread(&server, &mut writer).await;
    let session_id = session_identity.as_str();
    let thread_id = thread_identity.as_str();
    let mut observer = server.connection();
    crate::tests::initialize(&server, &mut observer).await;
    let rejected = crate::tests::call(
        &server,
        &mut observer,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":1,"history":{"type":"latest","turnLimit":0}}
        }),
    ).await;
    assert_eq!(rejected["error"]["message"], "InvalidParams");

    server
        .threads()
        .archive_thread(&thread_identity)
        .await
        .unwrap();
    server
        .agent_processor()
        .notify_thread_updates(&thread_identity, 1)
        .await
        .unwrap();
    assert!(server.drain_notifications(&mut observer).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rejected_thread_subscription_does_not_deliver_or_cancel_a_pending_interaction() {
    for dynamic in [false, true] {
        for history in [
            None,
            Some(serde_json::json!({"type":"latest","turnLimit":0})),
        ] {
            let server = crate::tests::server().await;
            let mut writer = server.connection();
            crate::tests::initialize(&server, &mut writer).await;
            let (session_id, thread_id) = subscription_test_thread(&server, &mut writer).await;
            let turn = server
                .threads()
                .start_turn(
                    &thread_id,
                    ash_core::StartTurnRequest {
                        context_policy: Default::default(),
                        advisor: None,
                        command_id: CommandId::new("pending-interaction-turn").unwrap(),
                        expected_sequence: core_api::SequenceExpectation::Any,
                        model: None,
                        reasoning_effort: None,
                        kind: ash_protocol::TurnKind::Coding,
                        instructions: ash_protocol::TurnInstructions::new(
                            "fixture",
                            "lifecycle",
                            "1",
                            "Wait for a response.",
                        )
                        .unwrap(),
                        policy_revision: "test-policy".into(),
                        approval_mode: ash_protocol::ApprovalMode::Manual,
                        tool_mode: ash_protocol::ToolMode::Direct,
                        tool_profile: None,
                        activated_skills: Vec::new(),
                        input: vec![ash_protocol::UserInput::Text {
                            text: "wait".into(),
                        }],
                    },
                )
                .await
                .unwrap();
            let request = ash_protocol::AgentRequestEnvelope {
                session_id: session_id.clone(),
                thread_id: thread_id.clone(),
                turn_id: turn.turn_id.clone(),
                interaction: ash_protocol::TurnInteraction {
                    request_id: ash_protocol::RequestId::new("pending-request").unwrap(),
                    item_id: None,
                    request: if dynamic {
                        ash_protocol::AgentRequest::DynamicTool {
                            call: ash_protocol::DynamicToolCall {
                                call_id: ash_protocol::ToolCallId::new("pending-call").unwrap(),
                                name: ToolName::new("client_lookup").unwrap(),
                                definition_digest: "a".repeat(64),
                                arguments: serde_json::json!({}),
                            },
                        }
                    } else {
                        ash_protocol::AgentRequest::Approval {
                            request: ash_protocol::ActionApprovalRequest {
                                action_digest: "a".repeat(64),
                                policy_revision: "test-policy".into(),
                                capabilities: vec![ash_protocol::ActionApprovalCapability {
                                    kind: ash_protocol::ActionApprovalCapabilityKind::Network,
                                    scope: "example.test".into(),
                                }],
                                reason: "Approve test access".into(),
                                command: None,
                                allowed_decisions: vec![
                                    ash_protocol::ActionApprovalDecision::ApproveOnce,
                                    ash_protocol::ActionApprovalDecision::Decline,
                                ],
                                risk_assessment: None,
                                session_command_prefix: None,
                                sandbox_denial: None,
                            },
                        }
                    },
                    deadline: None,
                },
            };
            let sequence = server
                .threads()
                .request_turn_interaction(
                    &thread_id,
                    &turn.turn_id,
                    ash_core::RequestTurnInteraction {
                        request_id: request.interaction.request_id.clone(),
                        item_id: None,
                        request: request.interaction.request.clone(),
                        deadline: None,
                    },
                )
                .await
                .unwrap()
                .sequence;
            server
                .updates
                .offer_agent_request(request.clone(), sequence);
            let mut observer = server.connection();
            let initialized = crate::tests::call(
                &server,
                &mut observer,
                serde_json::json!({
                    "jsonrpc":"2.0","id":1,"method":"initialize",
                    "params":{"clientInfo":{"name":"lifecycle-test","version":"1"},
                    "capabilities":{"agentInteractions":{"version":1,"kinds":[if dynamic {"dynamicTool"} else {"approval"}],
                            "dynamicTools":if dynamic {Some(vec!["client_lookup"])} else {None}}}}
                }),
            ).await;
            assert!(initialized.get("result").is_some(), "{initialized}");
            let rejected = crate::tests::call(
                &server,
                &mut observer,
                serde_json::json!({
                    "jsonrpc":"2.0","id":2,"method":"session/thread/subscribe",
                "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":sequence + 1,"history":history}
                }),
            ).await;
            assert_eq!(rejected["error"]["message"], "InvalidParams");
            assert!(server.drain_notifications(&mut observer).is_empty());
            assert!(!server.updates.is_agent_interaction_owner(
                observer.connection_id,
                &request.interaction.request_id
            ));
            let snapshot = server.threads().read_thread(&thread_id).await.unwrap();
            assert_eq!(snapshot.sequence, sequence);
            assert_eq!(
                snapshot.turns[0].pending_interaction.as_ref(),
                Some(&request.interaction)
            );
            let accepted = crate::tests::call(
                &server,
                &mut observer,
                serde_json::json!({
                    "jsonrpc":"2.0","id":3,"method":"session/thread/subscribe",
                "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":sequence}
                }),
            )
            .await;
            assert!(accepted.get("result").is_some(), "{accepted}");
            let requests = server.drain_notifications(&mut observer);
            assert_eq!(
                requests
                    .iter()
                    .filter(|notice| notice.contains("\"method\":\"agent/request\""))
                    .count(),
                1,
                "{requests:?}"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browsing_completed_threads_does_not_retain_execution_histories() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(
        ash_state::SqliteThreadStore::open(&directory.path().join("history.sqlite3"))
            .await
            .unwrap(),
    );
    let writer = ThreadController::with_store(store.clone());
    let mut histories = Vec::new();
    for index in 0..12 {
        let id = format!("cold-history-{index}");
        let session_id = ash_protocol::SessionId::new(id.clone()).unwrap();
        let thread_id = ThreadId::new(id).unwrap();
        let created = writer
            .create_thread(ash_core::CreateThreadRequest {
                agent_id: ash_protocol::AgentId::new(format!("cold-agent-{index}")).unwrap(),
                origin: ash_protocol::ThreadOrigin::Root,
                agent: None,
                session_id: session_id.clone(),
                thread_id: thread_id.clone(),
                title: "Completed history".into(),
                execution_target: None,
            })
            .await
            .unwrap();
        let mut sequence = created.sequence;
        let mut first_turn = None;
        for turn in 0..2 {
            let started = writer
                .start_turn(
                    &thread_id,
                    ash_core::StartTurnRequest {
                        context_policy: Default::default(),
                        advisor: None,
                        command_id: CommandId::new(format!("cold-history-{index}-{turn}")).unwrap(),
                        expected_sequence: core_api::SequenceExpectation::Exact(sequence),
                        model: None,
                        reasoning_effort: None,
                        kind: ash_protocol::TurnKind::Coding,
                        instructions: ash_protocol::TurnInstructions::new(
                            "fixture",
                            "cold-history",
                            "1",
                            "Return a test answer.",
                        )
                        .unwrap(),
                        policy_revision: "test-policy".into(),
                        approval_mode: ash_protocol::ApprovalMode::Manual,
                        tool_mode: ash_protocol::ToolMode::Direct,
                        tool_profile: None,
                        activated_skills: Vec::new(),
                        input: vec![ash_protocol::UserInput::Text {
                            text: format!("input-{turn}"),
                        }],
                    },
                )
                .await
                .unwrap();
            let answer = if turn == 0 {
                "x".repeat(512 * 1024)
            } else {
                "Latest answer".into()
            };
            sequence = writer
                .complete_turn(&thread_id, &started.turn_id, answer)
                .await
                .unwrap()
                .sequence;
            if turn == 0 {
                first_turn = Some(started.turn_id);
            }
        }
        writer
            .record_voice_transcript(
                &thread_id,
                ash_core::RecordVoiceTranscriptRequest {
                    voice_session_id: "fixture-voice".into(),
                    media_epoch: 1,
                    speaker: ash_protocol::VoiceTranscriptSpeaker::User,
                    text: "Durable voice transcript".into(),
                    start_ms: 0,
                    end_ms: 100,
                },
            )
            .await
            .unwrap();
        histories.push((session_id, thread_id, first_turn.unwrap()));
    }
    drop(writer);

    let (sender, _) = mpsc::channel();
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(store)),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"cold-history","version":"1"}}),
    )
    .await;
    assert_eq!(initialized["result"]["capabilities"]["sessions"], true);
    assert!(server.threads().list_loaded_threads().unwrap().is_empty());
    for (session_id, thread_id, first_turn) in histories {
        let subscribed = call(
            &server,
            &mut connection,
            "session/thread/subscribe",
            serde_json::json!({
                "sessionId":session_id,"threadId":thread_id,"afterSequence":0,"history":{"type":"latest","turnLimit":1}
            }),
        ).await;
        assert!(subscribed.get("error").is_none(), "{}", subscribed["error"]);
        let result = &subscribed["result"];
        assert_eq!(result["thread"]["turns"].as_array().unwrap().len(), 1);
        assert_eq!(result["history"]["hasOlderTurns"], true);
        let entries = result["transcript"]["entries"].as_array().unwrap();
        let answer = entries
            .iter()
            .find(|entry| entry["item"]["text"] == "Latest answer")
            .unwrap();
        assert!(answer["timestamp"].as_u64().is_some());
        assert!(
            entries
                .iter()
                .any(|entry| entry["transcript"]["text"] == "Durable voice transcript")
        );
        let session = call(
            &server,
            &mut connection,
            "session/subscribe",
            serde_json::json!({ "sessionId": session_id, "threadTurnLimit": 1 }),
        )
        .await;
        assert!(session.get("result").is_some(), "{session}");
        assert_eq!(
            session["result"]["threadProjections"][0]["transcript"],
            result["transcript"]
        );

        let older = call(
            &server,
            &mut connection,
            "session/thread/read",
            serde_json::json!({
                "sessionId":session_id,"threadId":thread_id,
                "history":{"type":"before","turnId":result["history"]["oldestTurnId"],"turnLimit":1}
            }),
        )
        .await;
        assert!(older.get("error").is_none(), "{}", older["error"]);
        let turn = &older["result"]["thread"]["turns"][0];
        assert_eq!(turn["turnId"], first_turn.as_str());
        assert!(turn["items"].as_array().unwrap().iter().any(|item| {
            item["text"]
                .as_str()
                .is_some_and(|text| text.len() == 512 * 1024)
        }));
        let unsubscribed = call(
            &server,
            &mut connection,
            "session/thread/unsubscribe",
            serde_json::json!({
                "sessionId":session_id,"threadId":thread_id
            }),
        )
        .await;
        assert!(unsubscribed.get("result").is_some(), "{unsubscribed}");
    }
    let loaded = server.threads().list_loaded_threads().unwrap();
    let retained_reply_bytes: usize = loaded
        .iter()
        .flat_map(|snapshot| &snapshot.items)
        .filter_map(|item| {
            if let ash_protocol::ThreadItem::AgentMessage { text, .. } = item {
                Some(text.len())
            } else {
                None
            }
        })
        .sum();
    assert!(
        loaded.is_empty(),
        "retained {} inactive execution histories with {retained_reply_bytes} reply bytes",
        loaded.len()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_read_and_subscribe_keep_transients_within_the_visible_running_history() {
    let server = crate::tests::server().await;
    let mut connection = server.connection();
    crate::tests::initialize(&server, &mut connection).await;
    let (session_id, thread_id) = subscription_test_thread(&server, &mut connection).await;
    let mut turn_ids = Vec::new();
    for index in 0..2 {
        let before = server.threads().read_thread(&thread_id).await.unwrap();
        let started = server
            .threads()
            .start_turn(
                &thread_id,
                ash_core::StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    command_id: CommandId::new(format!("transcript-window-{index}")).unwrap(),
                    expected_sequence: core_api::SequenceExpectation::Exact(before.sequence),
                    model: None,
                    reasoning_effort: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: ash_protocol::TurnInstructions::new(
                        "fixture",
                        "transcript-window",
                        "1",
                        "Return a test answer.",
                    )
                    .unwrap(),
                    policy_revision: "test-policy".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input: vec![ash_protocol::UserInput::Text {
                        text: format!("input-{index}"),
                    }],
                },
            )
            .await
            .unwrap();
        turn_ids.push(started.turn_id.clone());
        server
            .updates
            .publish_thread_update(ash_protocol::ThreadUpdateEnvelope {
                session_id: session_id.clone(),
                thread_id: thread_id.clone(),
                durable_sequence: started.sequence,
                recorded_at_unix_ms: None,
                stream_cursor: Some(ash_protocol::StreamCursor {
                    stream_instance_id: ash_protocol::StreamInstanceId::new(
                        "history-window-stream",
                    )
                    .unwrap(),
                    sequence: index + 1,
                }),
                update: ash_protocol::ThreadUpdate::ItemDelta {
                    turn_id: started.turn_id.clone(),
                    item_id: ash_protocol::ItemId::new(format!("partial-{index}")).unwrap(),
                    delta: ash_protocol::ItemDelta::AgentMessage {
                        text: format!("partial-{index}"),
                    },
                },
            });
        if index == 0 {
            // Durable completion can be visible before its notification reaches the stream cache.
            server
                .threads()
                .complete_turn(&thread_id, &started.turn_id, "done-0".into())
                .await
                .unwrap();
        }
    }
    // The session list subscribes to the last Turn of every Thread, including its
    // current stream. Full subscribers still receive the historical replay.
    let mut observer = server.connection();
    crate::tests::initialize(&server, &mut observer).await;
    let mut indexed_tree = None;
    for limit in [Some(1), None, Some(0), Some(100_001)] {
        let mut params = serde_json::json!({ "sessionId": session_id });
        if let Some(limit) = limit {
            params["threadTurnLimit"] = limit.into();
        }
        let response = call(&server, &mut observer, "session/subscribe", params).await;
        if matches!(limit, Some(0 | 100_001)) {
            assert_eq!(response["error"]["code"], -32602);
            continue;
        }
        assert!(response.get("result").is_some(), "{response}");
        let tree = response["result"]["agentTree"].clone();
        if limit.is_some() {
            assert!(!tree["roots"].as_array().unwrap().is_empty());
            indexed_tree = Some(tree);
        } else {
            assert_eq!(indexed_tree.as_ref(), Some(&tree));
        }
        let projection = &response["result"]["threadProjections"][0];
        let turns = projection["thread"]["turns"].as_array().unwrap();
        assert_eq!(turns.len(), if limit.is_some() { 1 } else { 2 });
        assert_eq!(turns.last().unwrap()["turnId"], turn_ids[1].as_str());
        assert_eq!(
            projection["updates"].as_array().unwrap().is_empty(),
            limit.is_some()
        );
        let entries = projection["transcript"]["entries"].as_array().unwrap();
        assert!(
            entries
                .iter()
                .any(|entry| entry["item"]["text"] == "partial-1")
        );
        if limit.is_some() {
            assert!(
                entries
                    .iter()
                    .all(|entry| entry["turnId"] != turn_ids[0].as_str())
            );
        }
    }
    let mut request_id = 10;
    for method in ["session/thread/read", "session/thread/subscribe"] {
        for history in [
            None,
            Some(serde_json::json!({"type":"latest","turnLimit":1})),
        ] {
            request_id += 1;
            let response = crate::tests::call(
                &server,
                &mut connection,
                serde_json::json!({
                    "jsonrpc":"2.0", "id":request_id, "method":method,
                    "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0,"history":history}
                }),
            ).await;
            assert!(response.get("error").is_none(), "{response}");
            let transients = response["result"]["transcript"]["entries"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|entry| entry["transient"] == true)
                .collect::<Vec<_>>();
            assert_eq!(transients.len(), 1, "{response}");
            assert_eq!(transients[0]["turnId"], turn_ids[1].as_str());
            assert_eq!(transients[0]["item"]["text"], "partial-1");
        }
        request_id += 1;
        let empty = crate::tests::call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":request_id, "method":method,
                "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0,
                    "history":{"type":"before","turnId":turn_ids[0],"turnLimit":1}}
            }),
        )
        .await;
        assert_eq!(
            empty["result"]["transcript"]["entries"],
            serde_json::json!([]),
            "{empty}"
        );
    }
    server
        .threads()
        .complete_turn(&thread_id, &turn_ids[1], "done-1".into())
        .await
        .unwrap();
    for method in ["session/thread/read", "session/thread/subscribe"] {
        request_id += 1;
        let response = crate::tests::call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":request_id, "method":method,
                "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0,
                    "history":{"type":"latest","turnLimit":1}}
            }),
        )
        .await;
        assert!(response.get("error").is_none(), "{response}");
        let entries = response["result"]["transcript"]["entries"]
            .as_array()
            .unwrap();
        assert!(
            entries.iter().all(|entry| entry["transient"] != true),
            "{response}"
        );
        assert!(
            entries
                .iter()
                .any(|entry| entry["item"]["text"] == "done-1"),
            "{response}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_tool_result_preview_reads_full_text_by_stable_byte_cursor() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(
        ash_state::SqliteThreadStore::open(&directory.path().join("history.sqlite3"))
            .await
            .unwrap(),
    );
    let (sender, _) = mpsc::channel();
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(store)),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    crate::tests::initialize(&server, &mut connection).await;
    let (session_id, thread_id) = subscription_test_thread(&server, &mut connection).await;
    let threads = server.threads();
    let started = threads
        .start_turn(
            &thread_id,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                command_id: CommandId::new("large-tool-result-turn").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(
                    threads.read_thread(&thread_id).await.unwrap().sequence,
                ),
                model: None,
                reasoning_effort: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_protocol::TurnInstructions::new(
                    "fixture",
                    "large-tool-result",
                    "1",
                    "Run a test tool.",
                )
                .unwrap(),
                policy_revision: "test-policy".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![ash_protocol::UserInput::Text {
                    text: "Run the fixture.".into(),
                }],
            },
        )
        .await
        .unwrap();
    let turn_id = started.turn_id;
    let first = "a".to_owned() + &"输出🧪\n".repeat(17_000);
    let last = "最后一段 🧪";
    let expected = format!("{first}\n{last}");
    for (name, output) in [
        ("large-output", ash_core::ToolCallOutput::SuccessContent(vec![
            ash_protocol::ContentPart::Text(first),
            ash_protocol::ContentPart::ImageUrl {
                url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8DwHwQBEPgD/U6VwW8AAAAASUVORK5CYII=".into(),
                detail: ash_protocol::ImageDetail::Auto,
            },
            ash_protocol::ContentPart::Text(last.into()),
        ])),
        ("small-output", ash_core::ToolCallOutput::Failure("short failure".into())),
    ] {
        let tool = threads.record_tool_call(&thread_id, &turn_id, ash_core::RecordToolCallRequest {
            tool_call_id: None,
            name: ToolName::new(name).unwrap(),
            arguments_json: "{}".into(),
            binding: None,
        }).await.unwrap();
        threads.record_tool_result(&thread_id, &turn_id, ash_core::RecordToolResultRequest { tool_call_id: tool.tool_call_id, output }).await.unwrap();
    }
    threads
        .complete_turn(&thread_id, &turn_id, "done".into())
        .await
        .unwrap();
    let mut request_id = 10;
    let mut request = async |method: &str, params: Value| {
        request_id += 1;
        crate::tests::call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":request_id, "method":method, "params":params
            }),
        )
        .await
    };
    let history = |preview: bool| {
        serde_json::json!({
            "sessionId":session_id, "threadId":thread_id,
            "history":{"type":"latest", "turnLimit":1, "previewToolResults":preview}
        })
    };
    let full = request("session/thread/read", history(false)).await;
    let mut subscription = history(true);
    subscription["afterSequence"] = 0.into();
    let preview = request("session/thread/subscribe", subscription).await;
    assert!(full.get("result").is_some(), "full history failed: {full}");
    assert!(
        preview.get("result").is_some(),
        "preview subscription failed: {preview}"
    );
    let coordinates = preview["result"]["history"]["toolResultPreviews"]
        .as_array()
        .expect("large result must expose a deferred text coordinate");
    assert_eq!(coordinates.len(), 1);
    let source = &coordinates[0];
    let ordinal = source["itemOrdinal"].as_u64().unwrap() as usize;
    let full_item = &full["result"]["thread"]["turns"][0]["items"][ordinal];
    let preview_item = &preview["result"]["thread"]["turns"][0]["items"][ordinal];
    assert_eq!(preview_item["itemId"], full_item["itemId"]);
    assert_eq!(preview_item["content"][1], full_item["content"][1]);
    assert_eq!(preview_item["content"][1]["type"], "imageAttachment");
    assert_eq!(preview_item["content"][2]["text"], "");
    assert_eq!(full_item["content"][2]["text"], last);
    let entry = preview["result"]["transcript"]["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["item"]["itemId"] == source["itemId"])
        .unwrap();
    assert_eq!(&entry["item"], preview_item);
    assert!(preview.to_string().len() * 10 < full.to_string().len());

    let mut offset = 0;
    let mut actual = String::new();
    loop {
        let page = request(
            "session/thread/toolResult/text/read",
            serde_json::json!({
                "sessionId":session_id, "threadId":thread_id, "source":source, "offset":offset
            }),
        )
        .await;
        let text = page["result"]["text"]
            .as_str()
            .unwrap_or_else(|| panic!("detail page failed: {page}"));
        assert!(text.len() <= 64 * 1024);
        actual.push_str(text);
        let Some(next_offset) = page["result"]["nextOffset"].as_u64() else {
            break;
        };
        assert_eq!(next_offset, actual.len() as u64);
        assert!(next_offset > offset);
        offset = next_offset;
    }
    assert_eq!(actual, expected);
    for (owner, offset) in [(session_id.as_str(), 2), ("wrong-owner", 0)] {
        let denied = request(
            "session/thread/toolResult/text/read",
            serde_json::json!({
                "sessionId":owner, "threadId":thread_id, "source":source, "offset":offset
            }),
        )
        .await;
        assert!(denied.get("error").is_some(), "{denied}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_naming_updates_the_durable_catalog_and_other_windows_without_opening_details() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("titles.sqlite3");
    let store = Arc::new(ash_state::SqliteThreadStore::open(&path).await.unwrap());
    let threads = Arc::new(ThreadController::with_store(store));
    threads
        .create_thread(ash_core::CreateThreadRequest {
            agent_id: ash_protocol::AgentId::new("title-agent").unwrap(),
            origin: ash_protocol::ThreadOrigin::Root,
            agent: None,
            session_id: ash_protocol::SessionId::new("title-session").unwrap(),
            thread_id: ThreadId::new("title-session").unwrap(),
            title: "New Chat".into(),
            execution_target: None,
        })
        .await
        .unwrap();
    let (sender, _) = mpsc::channel();
    let server = AppServer::new(
        threads,
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let mut first = server.connection();
    let mut second = server.connection();
    for connection in [&mut first, &mut second] {
        call(
            &server,
            connection,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"titles","version":"1"}}),
        )
        .await;
        call(
            &server,
            connection,
            "session/catalog/subscribe",
            serde_json::json!({}),
        )
        .await;
    }
    second.outbound_notifications.drain();
    let request = serde_json::json!({"sessionId":"title-session","commandId":"rename-title","request":{"type":"renameThread","threadId":"title-session","title":"修复解析器","source":"manual"}});
    let renamed = call(&server, &mut first, "session/request", request.clone()).await;
    assert_eq!(
        renamed["result"]["value"]["session"]["title"], "修复解析器",
        "{renamed}"
    );
    let notifications = second.outbound_notifications.drain();
    assert!(
        notifications
            .iter()
            .any(|notification| notification["method"] == "session/changed"
                && notification["params"]["sessionId"] == "title-session"),
        "{notifications:?}"
    );
    let catalog = call(
        &server,
        &mut second,
        "session/catalog/read",
        serde_json::json!({"sessionId":"title-session"}),
    )
    .await;
    assert_eq!(catalog["result"]["session"]["title"], "修复解析器");
    assert!(
        call(&server, &mut first, "session/request", request)
            .await
            .get("error")
            .is_none()
    );
    let foreign = call(
        &server,
        &mut first,
        "session/request",
        serde_json::json!({"sessionId":"title-session","commandId":"foreign-name","request":{"type":"renameThread","threadId":"foreign-thread","title":"Wrong owner"}}),
    ).await;
    assert!(foreign.get("error").is_some());
    let renamed_session = call(
        &server,
        &mut first,
        "session/request",
        serde_json::json!({"sessionId":"title-session","commandId":"rename-session","request":{"type":"renameSession","title":"会话最终名"}}),
    ).await;
    assert_eq!(
        renamed_session["result"]["value"]["session"]["title"],
        "会话最终名"
    );
    let late_automatic = call(
        &server,
        &mut first,
        "session/request",
        serde_json::json!({"sessionId":"title-session","commandId":"late-name","request":{"type":"renameThread","threadId":"title-session","title":"Late automatic","source":"automatic"}}),
    ).await;
    assert!(late_automatic.get("error").is_some());
    drop(server);
    let reopened = ash_state::SqliteThreadStore::open(path).await.unwrap();
    assert_eq!(
        ThreadController::with_store(Arc::new(reopened))
            .read_session_catalog(&ash_protocol::SessionId::new("title-session").unwrap())
            .await
            .unwrap()
            .unwrap()
            .title,
        "会话最终名"
    );
}

struct TitleModel {
    started: tokio::sync::mpsc::UnboundedSender<(ModelRef, ModelRequest)>,
    finish: tokio::sync::Notify,
}

impl ModelService for TitleModel {
    fn execute_async<'a>(
        &'a self,
        selection: ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let text = if request
                .instructions
                .as_deref()
                .is_some_and(|instructions| instructions.starts_with("Write a short title"))
            {
                let ModelSelection::Session(model) = selection else {
                    panic!("title generation must use a selected model");
                };
                self.started.send((model.clone(), request.clone())).unwrap();
                tokio::time::timeout(Duration::from_secs(10), self.finish.notified())
                    .await
                    .unwrap();
                "修复解析器"
            } else {
                "Done"
            };
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(text.into())],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unnamed_thread_projects_preview_then_persists_the_generated_title() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("title-state.sqlite3");
    let config_path = directory.path().join("config.toml");
    std::fs::write(
        &config_path,
        "[agent.threadTitleModel]\nprovider = 'openai'\nmodel = 'gpt-6-luna'\nreasoningEffort = 'high'\n",
    )
    .unwrap();
    let config = Arc::new(
        ConfigStore::open_with_paths(directory.path().join("config.sqlite3"), &config_path)
            .unwrap(),
    );
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        ash_state::SqliteThreadStore::open(&path).await.unwrap(),
    )));
    let (started, mut invoked) = tokio::sync::mpsc::unbounded_channel();
    let title_model = Arc::new(TitleModel {
        started,
        finish: tokio::sync::Notify::new(),
    });
    let server = AppServer::new(
        threads.clone(),
        title_model.clone(),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_config_store(config)
    .with_model_catalog(Arc::new(TestModels));
    let mut first = server.connection();
    let mut second = server.connection();
    for connection in [&mut first, &mut second] {
        call(
            &server,
            connection,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"titles","version":"1"}}),
        )
        .await;
        call(
            &server,
            connection,
            "session/catalog/subscribe",
            serde_json::json!({}),
        )
        .await;
    }
    let params = serde_json::json!({"commandId":"unnamed", "title":"", "access":"workspace", "executionTarget":null});
    let created = call(&server, &mut first, "session/create", params.clone()).await;
    let session = created["result"]["session"]["sessionId"]
        .as_str()
        .unwrap_or_else(|| panic!("{created}"));
    let session_id = ash_protocol::SessionId::new(session).unwrap();
    let thread_id = ThreadId::new(session).unwrap();
    let submission = serde_json::json!({
        "commandId":"first-title-turn", "sessionId":session,
        "request":{"type":"startTurn", "threadId":session, "expectedSequence":1,
            "input":[{"type":"text","text":"请修复解析器。\n\n处理空输入。"}]}
    });
    let started = call(&server, &mut first, "session/request", submission.clone()).await;
    assert!(started.get("result").is_some(), "{started}");
    let (model, request) = tokio::time::timeout(Duration::from_secs(10), invoked.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(model.model.as_str(), "gpt-6-luna");
    assert_eq!(
        request.reasoning.as_ref().map(|reasoning| reasoning.effort),
        Some(ash_protocol::ReasoningEffort::High)
    );
    assert!(request.tools.is_empty());
    assert_eq!(request.tool_choice, ash_protocol::ToolChoice::None);
    assert_eq!(request.max_output_tokens, None);
    assert_eq!(
        call(
            &server,
            &mut second,
            "session/catalog/read",
            serde_json::json!({"sessionId":session}),
        )
        .await["result"]["session"]["title"],
        "请修复解析器。 处理空输入。"
    );
    assert!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .title
            .is_empty()
    );
    let replay = call(&server, &mut first, "session/request", submission).await;
    assert_eq!(replay["result"], started["result"]);
    assert!(invoked.try_recv().is_err());
    let notifications = server.connection_notifications(&second);
    notifications.drain_values();
    title_model.finish.notify_one();
    tokio::time::timeout(Duration::from_secs(10), async {
        while notifications.wait().await {
            let changed = notifications.drain_values().into_iter().any(|item| {
                item["method"] == "session/changed" && item["params"]["sessionId"] == session
            });
            if changed && threads.read_thread(&thread_id).await.unwrap().title == "修复解析器"
            {
                return;
            }
        }
        panic!("connection closed before title publication");
    })
    .await
    .expect("title was not published");
    let recreated = call(&server, &mut first, "session/create", params).await;
    assert_eq!(recreated["result"]["session"]["sessionId"], session);
    let restored = ThreadController::with_store(Arc::new(
        ash_state::SqliteThreadStore::open(&path).await.unwrap(),
    ));
    assert_eq!(
        restored
            .read_session_catalog(&session_id)
            .await
            .unwrap()
            .unwrap()
            .title,
        "修复解析器"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_session_access_survives_replay_and_rejects_a_conflicting_creation() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("chat-access.sqlite3");
    let params = serde_json::json!({
        "commandId": "ash-chat-root",
        "title": "Ash Chat",
        "executionTarget": null,
        "access": "profile",
    });
    let session_id;
    {
        let threads = Arc::new(ThreadController::with_store(Arc::new(
            ash_state::SqliteThreadStore::open(&path).await.unwrap(),
        )));
        let (sender, _) = mpsc::channel();
        let server = AppServer::new(
            threads,
            Arc::new(CaptureModel(sender)),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap();
        let mut connection = server.connection();
        call(
            &server,
            &mut connection,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"chat-access","version":"1"}}),
        )
        .await;
        let created = call(&server, &mut connection, "session/create", params.clone()).await;
        assert_eq!(
            created["result"]["session"]["access"], "profile",
            "{created}"
        );
        session_id = ash_protocol::SessionId::new(
            created["result"]["session"]["sessionId"].as_str().unwrap(),
        )
        .unwrap();
        let replayed = call(&server, &mut connection, "session/create", params.clone()).await;
        assert_eq!(replayed["result"]["session"], created["result"]["session"]);
        let mut conflicting = params;
        conflicting["access"] = serde_json::json!("workspace");
        let rejected = call(&server, &mut connection, "session/create", conflicting).await;
        assert!(rejected.get("error").is_some(), "{rejected}");
    }
    let reopened = ThreadController::with_store(Arc::new(
        ash_state::SqliteThreadStore::open(&path).await.unwrap(),
    ));
    let root = ThreadId::new(session_id.as_str()).unwrap();
    assert_eq!(
        reopened.read_thread(&root).await.unwrap().access,
        ash_protocol::SessionAccess::Profile
    );
    assert_eq!(
        reopened
            .read_session_catalog(&session_id)
            .await
            .unwrap()
            .unwrap()
            .access,
        ash_protocol::SessionAccess::Profile
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desktop_and_cli_share_code_threads_and_cli_cannot_open_chat() {
    let store = Arc::new(InMemoryThreadStore::default());
    let threads = Arc::new(ThreadController::with_store(store));
    let code = threads
        .start_thread(
            &ash_core::NoThreadWorktreeBinder,
            core_api::StartThreadRequest {
                command_id: CommandId::new("shared-code").unwrap(),
                title: "Shared Code".into(),
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: None,
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent: None,
            },
        )
        .await
        .unwrap();
    let (sender, _) = mpsc::channel();
    let server = AppServer::new(
        threads,
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let mut desktop = server.connection();
    let mut cli = server.connection();
    for (connection, name) in [(&mut desktop, "ash-desktop-agents"), (&mut cli, "ash-cli")] {
        let initialized = call(
            &server,
            connection,
            "initialize",
            serde_json::json!({
                "clientInfo": {"name":name,"version":"1"}
            }),
        )
        .await;
        assert!(initialized.get("result").is_some(), "{initialized}");
    }
    let chat = call(
        &server,
        &mut desktop,
        "session/create",
        serde_json::json!({
            "commandId":"private-chat","title":"Desktop Chat","access":"profile","executionTarget":null
        }),
    ).await;
    let chat_id = chat["result"]["session"]["sessionId"]
        .as_str()
        .expect("Chat Session ID");
    let cli_catalog = call(
        &server,
        &mut cli,
        "session/catalog/subscribe",
        serde_json::json!({}),
    )
    .await;
    let sessions = cli_catalog["result"]["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0]["sessionId"], code.session_id.as_str());
    for (method, params) in [
        ("session/read", serde_json::json!({"sessionId":chat_id})),
        (
            "session/thread/read",
            serde_json::json!({"sessionId":chat_id,"threadId":chat_id}),
        ),
        ("thread/goal/get", serde_json::json!({"threadId":chat_id})),
        (
            "thread/goal/get",
            serde_json::json!({"threadId":chat_id,"sessionId":code.session_id}),
        ),
        (
            "session/request",
            serde_json::json!({
                "sessionId":chat_id,"commandId":"cli-rename-chat","request":{"type":"renameSession","title":"CLI title"}
            }),
        ),
    ] {
        let response = call(&server, &mut cli, method, params).await;
        assert!(response.get("error").is_some(), "{method}: {response}");
    }
    for connection in [&mut desktop, &mut cli] {
        let subscribed = call(
            &server,
            connection,
            "session/subscribe",
            serde_json::json!({"sessionId":code.session_id}),
        )
        .await;
        assert!(subscribed.get("result").is_some(), "{subscribed}");
    }
    let goal = serde_json::json!({"threadId":code.thread_id,"objective":"Work from the terminal"});
    let set = call(&server, &mut cli, "thread/goal/set", goal).await;
    assert!(set.get("result").is_some(), "{set}");
    let read = call(
        &server,
        &mut desktop,
        "thread/goal/get",
        serde_json::json!({"threadId":code.thread_id}),
    )
    .await;
    assert_eq!(
        read["result"]["goal"]["objective"],
        "Work from the terminal"
    );
    let set = call(
        &server,
        &mut desktop,
        "thread/goal/set",
        serde_json::json!({
            "threadId":code.thread_id,"objective":"Continue from the desktop"
        }),
    )
    .await;
    assert!(set.get("result").is_some(), "{set}");
    let read = call(
        &server,
        &mut cli,
        "thread/goal/get",
        serde_json::json!({"threadId":code.thread_id}),
    )
    .await;
    assert_eq!(
        read["result"]["goal"]["objective"],
        "Continue from the desktop"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resource_protection_is_scoped_and_reports_memory_to_session_observers() {
    let (sender, _) = mpsc::channel();
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(CaptureModel(sender)),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let mut desktop = server.connection();
    crate::tests::initialize(&server, &mut desktop).await;
    let mut observer = server.connection();
    crate::tests::initialize(&server, &mut observer).await;
    call(
        &server,
        &mut observer,
        "session/catalog/subscribe",
        serde_json::json!({}),
    )
    .await;
    let mut create = async |access: &str| {
        let created = call(
            &server,
            &mut desktop,
            "session/create",
            serde_json::json!({
                "commandId": access, "access":access, "title":access, "executionTarget":null,
            }),
        )
        .await;
        created["result"]["session"]["sessionId"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let [chat, code] = [create("profile").await, create("workspace").await];
    let allow = async |desktop: &mut ConnectionState, id: &str, thread: &str, at: u64| {
        call(
            &server,
            desktop,
            "session/request",
            serde_json::json!({
                "commandId": format!("allow-{id}-{thread}-{at}"), "sessionId": id,
                "request":{"type":"allowHighMemory", "threadId":thread, "stoppedAtUnixMs":at}
            }),
        )
        .await
    };
    let read = async |desktop: &mut ConnectionState, id: &str| {
        call(
            &server,
            desktop,
            "session/catalog/read",
            serde_json::json!({"sessionId":id}),
        )
        .await["result"]["resourceStops"]
            .clone()
    };
    assert!(read(&mut desktop, &chat).await.is_null());
    assert!(
        allow(&mut desktop, &chat, &chat, 1)
            .await
            .get("error")
            .is_some()
    );
    if exec_server::execution::host_warn_only() {
        return;
    }
    let id = ash_protocol::SessionId::new(chat.clone()).unwrap();
    let thread = ash_protocol::ThreadId::new(chat.clone()).unwrap();
    let environments = crate::session_environment::SessionEnvironments::new(&server.updates);
    let command = environments
        .command_environment(Some(&id), Some(&thread))
        .unwrap();
    observer.outbound_notifications.drain();
    server.updates.record_resource_stop(
        &id,
        &thread,
        &command.protection.unwrap(),
        (32 << 30) + 1,
        16 << 30,
    );
    let stops = read(&mut observer, &chat).await;
    let at = stops[0]["stoppedAtUnixMs"].as_u64().unwrap();
    assert_eq!(stops[0]["threadId"], chat);
    assert_eq!(stops[0]["usedGb"], 33);
    assert_eq!(stops[0]["installedGb"], 16);
    assert_eq!(stops[0]["lifted"], false);
    assert!(
        observer
            .outbound_notifications
            .drain()
            .iter()
            .any(|n| n["method"] == "session/changed"
                && n["params"]["sessionId"] == chat
                && n["params"]["resourceStops"] == stops)
    );
    assert!(
        allow(&mut desktop, &chat, &code, at)
            .await
            .get("error")
            .is_some()
    );
    assert!(
        allow(&mut desktop, &chat, &chat, at + 1)
            .await
            .get("error")
            .is_some()
    );
    let response = allow(&mut desktop, &chat, &chat, at).await;
    assert_eq!(
        response["result"]["value"]["resourceStops"][0]["lifted"], true,
        "{response}"
    );
    assert_eq!(read(&mut observer, &chat).await[0]["lifted"], true);
    assert!(read(&mut observer, &code).await.is_null());
}

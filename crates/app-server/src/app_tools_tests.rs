use super::*;
use ash_async_utils::CancellationToken;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ResponseItem;
use ash_protocol::StopReason;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ToolCall;
use ash_protocol::TurnStatus;
use core_api::ModelService;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

struct ApplicationModel {
    calls: AtomicUsize,
    scope: Option<&'static [&'static str]>,
    output: Mutex<Vec<Value>>,
    tools: Vec<(&'static str, Value)>,
}
impl ModelService for ApplicationModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.output
                .lock()
                .unwrap()
                .push(serde_json::to_value(&request.input).unwrap());
            let names: Vec<_> = request
                .tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect();
            if let Some(scope) = self.scope {
                assert_eq!(names.len(), scope.len(), "{names:?}");
                assert!(scope.iter().all(|name| names.contains(name)), "{names:?}");
            } else {
                assert!(names.contains(&"create_thread"));
            }
            let index = self.calls.fetch_add(1, Ordering::Relaxed);
            let output = if let Some((name, arguments)) = self.tools.get(index) {
                if name.starts_with("automation_") || name.starts_with("cloud_test") {
                    assert!(names.contains(name), "{name} unavailable in {names:?}");
                }
                vec![ResponseItem::ToolCall(ToolCall {
                    id: ash_protocol::ToolCallId::new(format!("app-call-{index}")).unwrap(),
                    name: ash_protocol::ToolName::new(*name).unwrap(),
                    arguments: arguments.clone(),
                })]
            } else {
                vec![ResponseItem::Text("done".into())]
            };
            Ok(ModelResponse {
                output,
                usage: None,
                billing: None,
                stop_reason: if index < self.tools.len() {
                    StopReason::ToolUse
                } else {
                    StopReason::Completed
                },
            })
        })
    }
}
async fn start(server: &AppServer, owner: &mut ConnectionState) -> (String, String) {
    start_with_scope(server, owner, None, ash_protocol::SessionAccess::Workspace).await
}

async fn start_with_scope(
    server: &AppServer,
    owner: &mut ConnectionState,
    scope: Option<&[&str]>,
    access: ash_protocol::SessionAccess,
) -> (String, String) {
    let session = super::call(
        server,
        owner,
        json!({
            "jsonrpc":"2.0","id":2,"method":"session/create",
            "params":{"commandId":"app-test-session","title":"task","access":access,"executionTarget":null}
        }),
    ).await;
    let session_id = session["result"]["session"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();
    let thread = super::create_thread(server, owner, 3, "app-test-thread", &session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"]
        .as_str()
        .unwrap()
        .to_string();
    let mut input = vec![json!({"type":"text","text":"Create a separate task and organize it"})];
    if let Some(tools) = scope {
        input.push(json!({"type":"toolSelection","disabled":[],"scope":{"tools":tools}}));
    }
    let result = super::call(
        server,
        owner,
        json!({"jsonrpc":"2.0","id":4,"method":"session/request","params":{"commandId":"app-test-turn","sessionId":session_id,"request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":input}}}),
    ).await;
    assert!(result.get("error").is_none(), "{result}");
    (session_id, thread_id)
}
fn model(tools: Vec<(&'static str, Value)>) -> Arc<ApplicationModel> {
    scoped_model(tools, None)
}

fn scoped_model(
    tools: Vec<(&'static str, Value)>,
    scope: Option<&'static [&'static str]>,
) -> Arc<ApplicationModel> {
    Arc::new(ApplicationModel {
        scope,
        calls: AtomicUsize::new(0),
        output: Mutex::new(Vec::new()),
        tools,
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_and_code_models_can_save_and_manage_chat_schedules() {
    for kind in [
        ash_protocol::SessionAccess::Profile,
        ash_protocol::SessionAccess::Workspace,
    ] {
        let root = tempfile::tempdir().unwrap();
        let store = Arc::new(
            ash_automation::AutomationStore::open(&root.path().join("state.db"))
                .await
                .unwrap(),
        );
        let save = json!({
            "id":"digest","expected_revision":0,"status":"paused",
            "definition":{"title":"Digest","prompt":"Summarize the week","directory":"",
                "session":{"type":"newChat"},"schedule":{"type":"interval","anchor":0,"minutes":60}}
        });
        let mut edit = save.clone();
        edit["expected_revision"] = json!(1);
        edit["definition"]["title"] = json!("Weekly digest");
        let model = model(vec![
            ("automation_save", save),
            ("automation_list", json!({})),
            ("automation_save", edit),
            ("automation_view", json!({"id":"digest"})),
            ("automation_runs", json!({"id":"digest"})),
        ]);
        let server = super::server_with_model(model)
            .await
            .with_automation_store(store.clone())
            .into_shared();
        let mut owner = server.connection();
        super::initialize(&server, &mut owner).await;
        let (_, thread) = start_with_scope(&server, &mut owner, None, kind).await;
        super::wait_for_latest_turn(&server, &thread, TurnStatus::Completed).await;
        let results = automation_results(&server, thread).await;
        assert_eq!(results.len(), 5);
        assert_eq!(results[1]["automations"][0], results[0]);
        assert_eq!(results[3], results[2]);
        assert_eq!(results[4]["runs"], json!([]));
        let saved = store.get("digest").await.unwrap().unwrap();
        assert_eq!(saved.revision, 2);
        assert_eq!(saved.definition.title, "Weekly digest");
        assert_eq!(
            saved.definition.session,
            ash_protocol::AutomationSession::NewChat
        );
        assert!(saved.definition.directory.is_empty());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_only_connection_cannot_save_a_chat_schedule_through_the_model() {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(
        ash_automation::AutomationStore::open(&root.path().join("state.db"))
            .await
            .unwrap(),
    );
    let model = model(vec![(
        "automation_save",
        json!({
            "id":"digest","expected_revision":0,"status":"paused",
            "definition":{"title":"Digest","prompt":"Summarize the week","directory":"",
                "session":{"type":"newChat"},"schedule":{"type":"interval","anchor":0,"minutes":60}}
        }),
    )]);
    let server = super::server_with_model(model)
        .await
        .with_automation_store(store.clone())
        .into_shared();
    let mut cli = server.connection();
    let initialized = super::call(
        &server,
        &mut cli,
        json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"ash-cli","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let (_, thread) = start(&server, &mut cli).await;
    super::wait_for_latest_turn(&server, &thread, TurnStatus::Completed).await;
    let snapshot = server
        .threads()
        .read_thread(&ThreadId::new(thread).unwrap())
        .await
        .unwrap();
    assert!(
        snapshot
            .items
            .iter()
            .any(|item| matches!(item, ThreadItem::ToolResult { is_error: true, .. }))
    );
    assert!(store.get("digest").await.unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_only_automation_selection_reads_plans_and_runs_through_the_model() {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(
        ash_automation::AutomationStore::open(&root.path().join("state.db"))
            .await
            .unwrap(),
    );
    let now = ash_automation::now().unwrap();
    let plan = store
        .write(
            &serde_json::from_value(json!({
                "command_id":"create","id":"test","expected_revision":0,"status":"paused",
                "definition":{"title":"Test","prompt":"Say hello","directory":root.path(),
                    "session":{"type":"new"},"schedule":{"type":"interval","anchor":0,"minutes":60}}
            }))
            .unwrap(),
            now,
        )
        .await
        .unwrap();
    let run = store.run_now("test", "manual", now).await.unwrap();
    let scope = Some(["automation_list", "automation_view", "automation_runs"].as_slice());
    let model = scoped_model(
        vec![
            ("automation_list", json!({})),
            ("automation_view", json!({"id":"test"})),
            ("automation_runs", json!({"id":"test"})),
        ],
        scope,
    );
    let server = super::server_with_model(model)
        .await
        .with_automation_store(store.clone())
        .into_shared();
    let mut owner = server.connection();
    super::initialize(&server, &mut owner).await;
    let (_, thread) = start_with_scope(
        &server,
        &mut owner,
        scope,
        ash_protocol::SessionAccess::Workspace,
    )
    .await;
    super::wait_for_latest_turn(&server, &thread, TurnStatus::Completed).await;
    let results = automation_results(&server, thread).await;
    assert_eq!(results.len(), 3);
    assert_eq!(results[0]["automations"][0], results[1]);
    assert_eq!(results[1]["revision"], plan.revision);
    assert_eq!(results[2]["runs"][0]["id"], run.id);
    assert_eq!(store.runs("test", 20).await.unwrap().len(), 1);
}

async fn automation_results(server: &AppServer, thread: String) -> Vec<Value> {
    let snapshot = server
        .threads()
        .read_thread(&ThreadId::new(thread).unwrap())
        .await
        .unwrap();
    snapshot
        .items
        .iter()
        .filter_map(|item| match item {
            ThreadItem::ToolResult { is_error, text, .. } => {
                assert!(!is_error, "{text}");
                Some(serde_json::from_str(text).unwrap())
            }
            _ => None,
        })
        .collect()
}

async fn app_tool_caller(
    server: &AppServer,
    owner: &mut ConnectionState,
) -> app_tools::AppToolContext {
    let (session, thread) = start(server, owner).await;
    super::wait_for_latest_turn(server, &thread, TurnStatus::Completed).await;
    let thread_id = ThreadId::new(thread).unwrap();
    let caller = server.threads().read_thread(&thread_id).await.unwrap();
    app_tools::AppToolContext {
        session_id: ash_protocol::SessionId::new(session).unwrap(),
        thread_id,
        turn_id: caller.turns[0].turn_id.clone(),
        call_id: ash_protocol::ToolCallId::new("test-call").unwrap(),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_mutations_preserve_grants_revisions_and_replay_identity() {
    use app_tools::AppToolOperation;
    let root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = Arc::new(
        ash_automation::AutomationStore::open(&profile.path().join("test.db"))
            .await
            .unwrap(),
    );
    let server =
        super::directory_test_server_with_model(profile.path(), root.path(), model(vec![]))
            .await
            .with_automation_store(store.clone())
            .into_shared();
    let mut owner = server.connection();
    super::initialize_directory_test_connection(&server, &mut owner).await;
    let caller = app_tool_caller(&server, &mut owner).await;
    let execute = async |call_id: &str, operation| {
        let context = app_tools::AppToolContext {
            call_id: ash_protocol::ToolCallId::new(call_id).unwrap(),
            ..caller.clone()
        };
        app_tools::AppToolHost::execute_async(
            server.as_ref(),
            operation,
            &context,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
    };
    let save = |id: &str, directory: &std::path::Path| AppToolOperation::AutomationSave {
        id: id.into(),
        expected_revision: 0,
        status: ash_protocol::AutomationStatus::Paused,
        definition: serde_json::from_value(json!({
            "title":"Test","prompt":"Say hello","directory":directory,"session":{"type":"new"},
            "schedule":{"type":"interval","anchor":0,"minutes":60}
        }))
        .unwrap(),
    };
    assert!(
        execute("denied", save("test", profile.path()))
            .await
            .is_err()
    );
    assert!(store.get("test").await.unwrap().is_none());
    let plan = execute("save", save("test", root.path())).await.unwrap();
    assert_eq!(
        execute("save", save("test", root.path())).await.unwrap(),
        plan
    );
    assert!(execute("stale", save("test", root.path())).await.is_err());

    let run = || AppToolOperation::AutomationRun { id: "test".into() };
    let long_id = "provider/call.".repeat(20);
    let started = execute(&long_id, run()).await.unwrap();
    assert_eq!(execute(&long_id, run()).await.unwrap(), started);
    assert_eq!(store.runs("test", 20).await.unwrap().len(), 1);
    let run_id = started["id"].as_str().unwrap();
    let stopped = execute(
        "stop",
        AppToolOperation::AutomationStop {
            run_id: run_id.into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(stopped["status"], "stopping");

    execute("create-other", save("other", root.path()))
        .await
        .unwrap();
    let delete = |expected_revision| AppToolOperation::AutomationDelete {
        id: "other".into(),
        expected_revision,
    };
    assert!(execute("bad-revision", delete(2)).await.is_err());
    assert!(store.get("other").await.unwrap().is_some());
    execute("delete", delete(1)).await.unwrap();
    assert!(store.get("other").await.unwrap().is_none());
    assert!(store.get("test").await.unwrap().is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn list_threads_keeps_archive_filter_and_resumes_at_the_catalog_cursor() {
    let server = super::server_with_model(model(vec![])).await.into_shared();
    let mut owner = server.connection();
    super::initialize(&server, &mut owner).await;
    let context = app_tool_caller(&server, &mut owner).await;
    super::create_session(&server, &mut owner, 5, "second-session").await;
    let list = async |archived, cursor| {
        app_tools::AppToolHost::execute_async(
            server.as_ref(),
            app_tools::AppToolOperation::ListThreads {
                archived,
                cursor,
                limit: std::num::NonZeroU32::MIN,
            },
            &context,
            &ash_async_utils::CancellationSource::new().token(),
        )
        .await
        .unwrap()
    };
    let first = list(false, None).await;
    assert_eq!(first["sessions"].as_array().unwrap().len(), 1);
    assert!(first["next_cursor"].is_object());
    let second = list(
        false,
        serde_json::from_value(first["next_cursor"].clone()).unwrap(),
    )
    .await;
    assert_eq!(second["sessions"].as_array().unwrap().len(), 1);
    assert_ne!(
        first["sessions"][0]["sessionId"],
        second["sessions"][0]["sessionId"]
    );
    assert!(second["next_cursor"].is_null());
    assert_eq!(
        list(true, None).await,
        json!({"sessions":[],"next_cursor":null})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn application_tools_execute_from_model_through_core_and_existing_session_owner() {
    let model = model(vec![
        (
            "create_thread",
            json!({"title":"Created by application tool"}),
        ),
        ("list_threads", json!({"archived":false})),
        ("automation_list", json!({})),
    ]);
    let server = super::server_with_model(model.clone()).await.into_shared();
    let mut owner = server.connection();
    super::initialize(&server, &mut owner).await;
    let (_, thread) = start(&server, &mut owner).await;
    super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
    let list = super::call(
        &server,
        &mut owner,
        json!({"jsonrpc":"2.0","id":5,"method":"session/list","params":{}}),
    )
    .await;
    let sessions: Vec<ash_protocol::Session> =
        serde_json::from_value(list["result"]["sessions"].clone()).unwrap();
    assert_eq!(
        sessions
            .iter()
            .filter(|session| session.title == "Created by application tool")
            .count(),
        1
    );
    let input = serde_json::to_string(&*model.output.lock().unwrap()).unwrap();
    assert!(input.contains("Created by application tool"), "{input}");
    // Optional product services report an explicit error rather than a fabricated success.
    assert!(input.contains("AutomationUnavailable"), "{input}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn application_ui_requests_stay_on_the_initiating_connection_and_fail_on_disconnect() {
    let model = model(vec![
        ("create_sidebar_section", json!({"name":"Review"})),
        ("list_sidebar_sections", json!({})),
        ("list_sidebar_sections", json!({})),
    ]);
    let server = super::server_with_model(model.clone()).await.into_shared();
    let mut owner = server.product_host_connection();
    let mut other = server.product_host_connection();
    let capability = json!({"appTools":{"version":1,"agents":true,"desktop":true}});
    super::initialize_with_capabilities(&server, &mut owner, capability.clone()).await;
    super::initialize_with_capabilities(&server, &mut other, capability).await;
    let (_, thread) = start(&server, &mut owner).await;
    let deadline = Instant::now() + Duration::from_secs(3);
    let request = loop {
        let messages = server
            .connection_notifications(&owner)
            .drain()
            .into_iter()
            .map(|message| serde_json::from_str::<Value>(&message).unwrap())
            .collect::<Vec<_>>();
        if let Some(request) = messages
            .into_iter()
            .find(|message| message["method"] == "app/request")
        {
            break request;
        }
        assert!(Instant::now() < deadline, "host request was not dispatched");
        std::thread::sleep(Duration::from_millis(2));
    };
    assert_eq!(request["params"]["threadId"], thread);
    assert_eq!(
        request["params"]["operation"],
        json!({"type":"createSection","name":"Review"})
    );
    let response = json!({"jsonrpc":"2.0","id":request["id"],"result":{"json":"{\"sectionId\":\"review\",\"name\":\"Review\",\"sessionIds\":[]}"}});
    assert!(
        server
            .client_host
            .handle_response(other.connection_id, response.clone())
            .is_err()
    );
    assert!(
        server
            .client_host
            .handle_response(owner.connection_id, response.clone())
            .unwrap()
    );
    let waiting = loop {
        let messages = server.connection_notifications(&owner).drain();
        if let Some(request) = messages
            .into_iter()
            .map(|message| serde_json::from_str::<Value>(&message).unwrap())
            .find(|message| message["method"] == "app/request")
        {
            break request;
        }
        assert!(
            Instant::now() < deadline,
            "second host request was not dispatched"
        );
        std::thread::sleep(Duration::from_millis(2));
    };
    server.client_host.unregister(owner.connection_id);
    let response = json!({"jsonrpc":"2.0","id":waiting["id"],"result":{"json":"{}"}});
    assert!(
        server
            .client_host
            .handle_response(owner.connection_id, response)
            .unwrap()
    );
    super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
    assert!(
        !server
            .connection_notifications(&other)
            .drain()
            .iter()
            .any(
                |message| serde_json::from_str::<Value>(message).unwrap()["method"]
                    == "app/request"
            )
    );
    assert!(
        serde_json::to_string(&*model.output.lock().unwrap())
            .unwrap()
            .contains("CapabilityUnavailable")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn regular_wire_clients_cannot_declare_application_window_authority() {
    let server = super::server().await;
    let mut connection = server.connection();
    let request = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{"appTools":{"version":1,"agents":true,"desktop":true}}}});
    let failed = super::call(&server, &mut connection, request).await;
    assert!(failed.get("error").is_some());
    assert!(
        server
            .client_host
            .app_tools_capability(connection.connection_id)
            .is_none()
    );
    // Failed capability validation must not leave the connection initialized.
    let initialized = super::call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":2,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}),
    ).await;
    assert!(initialized.get("error").is_none(), "{initialized}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn development_task_tools_review_and_dispatch_on_the_bound_window() {
    let directory_root = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(directory_root.path()).unwrap();
    let directory = root.to_string_lossy().into_owned();
    let revision = "a".repeat(64);
    let model = model(vec![
        ("tasks_list", json!({"directory":directory})),
        (
            "tasks_run",
            json!({"directory":directory,"task_id":"check","revision":revision}),
        ),
        (
            "tasks_status",
            json!({"directory":directory,"run_id":"shared-run"}),
        ),
        (
            "tasks_output",
            json!({"directory":directory,"run_id":"shared-run","cursor":0,"max_characters":4096}),
        ),
        (
            "tasks_cancel",
            json!({"directory":directory,"run_id":"shared-run"}),
        ),
    ]);
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_agent_model_service(model.clone())
            .with_dir_root(&root),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap()
    .into_shared();
    let mut owner = server.product_host_connection();
    let mut other = server.product_host_connection();
    let capability = json!({"appTools":{"version":1,"agents":true,"desktop":true},"directoryGrantsHost":{"version":1}});
    for connection in [&mut owner, &mut other] {
        let initialized = super::call(
            &server,
            connection,
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"task-tools-test","version":"1"},"capabilities":capability}}),
        ).await;
        assert!(initialized.get("error").is_none(), "{initialized}");
    }
    let session = super::create_session(&server, &mut owner, 2, "task-tools-session").await;
    let session_id =
        ash_protocol::SessionId::new(session["result"]["session"]["sessionId"].as_str().unwrap())
            .unwrap();
    let granted = super::call(
        &server,
        &mut owner,
        json!({"jsonrpc":"2.0","id":20,"method":"session/dirs/add","params":{"sessionId":session_id,"path":directory,"permissions":["readFiles","executeCommands"]}}),
    ).await;
    assert!(granted.get("error").is_none(), "{granted}");
    let thread = super::create_thread(
        &server,
        &mut owner,
        3,
        "task-tools-thread",
        session_id.as_str(),
        1,
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let started = super::call(
        &server,
        &mut owner,
        json!({"jsonrpc":"2.0","id":4,"method":"session/request","params":{"commandId":"task-tools-turn","sessionId":session_id,"request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"approvalMode":"bypassPermissions","input":[{"type":"text","text":"Run the existing check task"}]}}}),
    ).await;
    assert!(started.get("error").is_none(), "{started}");
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut operations = Vec::new();
    while model.calls.load(Ordering::Relaxed) < 6 {
        for frame in server.connection_notifications(&owner).drain() {
            let request: Value = serde_json::from_str(&frame).unwrap();
            if request["method"] != "app/request" {
                continue;
            }
            let operation = &request["params"]["operation"];
            assert_eq!(request["params"]["threadId"], thread_id);
            assert_eq!(operation["directory"], directory);
            operations.push(operation["type"].as_str().unwrap().to_string());
            let result = match operation["type"].as_str().unwrap() {
                "tasksList" => json!({"tasks":[{"taskId":"check","revision":revision}],"runs":[]}),
                "tasksDescribe" => {
                    json!({"taskId":"check","label":"Check","directory":directory,"revision":revision,"commands":[{"command":"compiler","cwd":directory}]})
                }
                "tasksRun" => json!({"runId":"shared-run","taskId":"check","status":"running"}),
                "tasksStatus" => json!({"runId":"shared-run","status":"running","ready":false}),
                "tasksOutput" => {
                    json!({"text":"shared execution output","cursor":0,"nextCursor":23,"truncated":false,"hasMore":false})
                }
                "tasksCancel" => json!({"runId":"shared-run","status":"canceled"}),
                unexpected => panic!("unexpected host operation {unexpected}"),
            };
            let response =
                json!({"jsonrpc":"2.0","id":request["id"],"result":{"json":result.to_string()}});
            assert!(
                server
                    .client_host
                    .handle_response(other.connection_id, response.clone())
                    .is_err()
            );
            assert!(
                server
                    .client_host
                    .handle_response(owner.connection_id, response)
                    .unwrap()
            );
        }
        assert!(
            Instant::now() < deadline,
            "task tools did not complete: {operations:?}"
        );
        std::thread::sleep(Duration::from_millis(2));
    }
    super::wait_for_latest_turn(&server, thread_id, ash_protocol::TurnStatus::Completed).await;
    assert_eq!(
        operations
            .iter()
            .filter(|operation| *operation == "tasksRun")
            .count(),
        1
    );
    assert!(
        operations
            .iter()
            .any(|operation| operation == "tasksDescribe")
    );
    assert!(
        operations
            .iter()
            .any(|operation| operation == "tasksCancel")
    );
    assert!(
        serde_json::to_string(&*model.output.lock().unwrap())
            .unwrap()
            .contains("shared execution output")
    );
}

struct TaskToolHarness {
    _profile: tempfile::TempDir,
    server: Arc<AppServer>,
    owner: ConnectionState,
    session_id: String,
    thread_id: ThreadId,
}

impl TaskToolHarness {
    async fn new(
        root: &std::path::Path,
        model: Arc<ApplicationModel>,
        permissions: &[&str],
    ) -> Self {
        let profile = tempfile::tempdir().unwrap();
        let server = crate::open_app_server(
            crate::AppServerOptions::new(profile.path())
                .without_built_in_skills()
                .with_agent_model_service(model)
                .with_dir_root(root),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
        .into_shared();
        let mut owner = server.product_host_connection();
        let initialized = super::call(
            &server,
            &mut owner,
            json!({
                "jsonrpc":"2.0","id":1,"method":"initialize","params":{
                    "clientInfo":{"name":"task-regression","version":"1"},
                    "capabilities":{"appTools":{"version":1,"agents":true,"desktop":true,"cloudTests":true},
                        "directoryGrantsHost":{"version":1},"agentInteractions":{"version":1,"kinds":["approval"]}}
                }
            }),
        ).await;
        assert!(initialized.get("error").is_none(), "{initialized}");
        let session =
            super::create_session(&server, &mut owner, 2, "task-regression-session").await;
        let session_id = session["result"]["session"]["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        let granted = super::call(
            &server,
            &mut owner,
            json!({
                "jsonrpc":"2.0","id":20,"method":"session/dirs/add",
                "params":{"sessionId":session_id,"path":root,"permissions":permissions}
            }),
        )
        .await;
        assert!(granted.get("error").is_none(), "{granted}");
        let thread = super::create_thread(
            &server,
            &mut owner,
            3,
            "task-regression-thread",
            &session_id,
            1,
        )
        .await;
        let thread_id =
            ThreadId::new(thread["result"]["value"]["threadId"].as_str().unwrap()).unwrap();
        let subscribed = super::call(
            &server,
            &mut owner,
            json!({
                "jsonrpc":"2.0","id":21,"method":"session/thread/subscribe",
                "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
            }),
        )
        .await;
        assert!(subscribed.get("error").is_none(), "{subscribed}");
        Self {
            _profile: profile,
            server,
            owner,
            session_id,
            thread_id,
        }
    }

    async fn start(&mut self, approval_mode: &str) -> String {
        self.start_prompt(approval_mode, "Run the existing task")
            .await
    }

    async fn start_prompt(&mut self, approval_mode: &str, prompt: &str) -> String {
        let started = super::call(
            &self.server,
            &mut self.owner,
            json!({
                "jsonrpc":"2.0","id":4,"method":"session/request","params":{
                    "commandId":"task-regression-turn","sessionId":self.session_id,
                    "request":{"type":"startTurn","expectedSequence":1,"threadId":self.thread_id,
                        "approvalMode":approval_mode,"input":[{"type":"text","text":prompt}]}
                }
            }),
        )
        .await;
        assert!(started.get("error").is_none(), "{started}");
        started["result"]["value"]["turnId"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn requests(&self) -> Vec<Value> {
        self.server
            .connection_notifications(&self.owner)
            .drain()
            .into_iter()
            .map(|frame| serde_json::from_str::<Value>(&frame).unwrap())
            .filter(|frame| frame["method"] == "app/request")
            .collect()
    }

    async fn next_request(&self) -> Value {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let requests = self.requests();
            if !requests.is_empty() {
                assert_eq!(
                    requests.len(),
                    1,
                    "unexpected concurrent host operations: {requests:?}"
                );
                return requests.into_iter().next().unwrap();
            }
            assert!(
                Instant::now() < deadline,
                "no application request: {:?}",
                self.server
                    .threads()
                    .read_thread(&self.thread_id)
                    .await
                    .unwrap()
            );
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn reply(&self, request: &Value, value: Value) {
        assert!(
            self.server
                .client_host
                .handle_response(
                    self.owner.connection_id,
                    json!({
                        "jsonrpc":"2.0","id":request["id"],"result":{"json":value.to_string()}
                    })
                )
                .unwrap()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cloud_test_uses_the_caller_checkout_and_returns_results_to_the_same_turn() {
    let root = tempfile::tempdir().unwrap();
    super::run_git(root.path(), &["init", "-q", "--template="]);
    std::fs::write(root.path().join("example"), "tracked").unwrap();
    super::run_git(root.path(), &["add", "example"]);
    super::run_git(
        root.path(),
        &[
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.org",
            "commit",
            "--no-gpg-sign",
            "-qm",
            "test",
        ],
    );
    let device = "a".repeat(32);
    let job = format!("cmd-{}", "b".repeat(32));
    let model = model(vec![
        (
            "cloud_test",
            json!({"os":"windows", "device":null, "command":["cargo","test"]}),
        ),
        ("cloud_test_result", json!({"job_id":null})),
    ]);
    let mut harness = TaskToolHarness::new(
        root.path(),
        model.clone(),
        &["readFiles", "executeCommands"],
    )
    .await;
    let turn = harness
        .start_prompt("bypassPermissions", "Test this project on Windows")
        .await;
    let start = harness.next_request().await;
    let params = &start["params"];
    assert_eq!(params["threadId"], harness.thread_id.as_str());
    assert_eq!(params["turnId"], turn);
    assert_eq!(params["operation"]["type"], "cloudTest");
    let ticket = params["operation"]["ticket"].as_str().unwrap();
    assert!(ticket.starts_with("ash-cloud-test-"));
    let path = std::env::temp_dir().join(ticket);
    let plan: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let snapshot = harness
        .server
        .threads()
        .read_thread(&harness.thread_id)
        .await
        .unwrap();
    let Some(ash_protocol::SessionExecutionTarget::Local { root: checkout }) =
        &snapshot.turns[0].directory
    else {
        panic!("expected a bound local checkout");
    };
    assert!(checkout.join(".git").exists());
    assert_eq!(
        std::fs::read_to_string(checkout.join("example")).unwrap(),
        "tracked"
    );
    assert_eq!(
        plan,
        json!({"repo":checkout,"os":"windows","device":null,"command":["cargo","test"],"includeUntracked":true})
    );
    harness.reply(
        &start,
        json!({"status":"running","device_id":device,"job_id":job}),
    );
    let result = harness.next_request().await;
    assert!(!path.exists());
    assert_eq!(result["params"]["turnId"], turn);
    assert_eq!(
        result["params"]["operation"],
        json!({"type":"cloudTestResult","deviceId":device,"jobId":job})
    );
    harness.reply(
        &result,
        json!({"status":"failed","exit_code":37,"log":"test failure on runner"}),
    );
    super::wait_for_latest_turn(
        &harness.server,
        harness.thread_id.as_str(),
        TurnStatus::Completed,
    )
    .await;
    let transcript = serde_json::to_string(&*model.output.lock().unwrap()).unwrap();
    assert!(transcript.contains("test failure on runner") && transcript.contains("37"));
    assert!(!transcript.contains(ticket));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cloud_test_rejects_read_only_projects_and_foreign_receipts_before_dispatch() {
    let root = tempfile::tempdir().unwrap();
    let model = model(vec![
        (
            "cloud_test",
            json!({"os":"linux","device":null,"command":["cargo","test"]}),
        ),
        (
            "cloud_test_result",
            json!({"job_id":format!("cmd-{}", "f".repeat(32))}),
        ),
    ]);
    let mut harness = TaskToolHarness::new(root.path(), model.clone(), &["readFiles"]).await;
    harness
        .start_prompt("bypassPermissions", "Test this read-only project on Linux")
        .await;
    super::wait_for_latest_turn(
        &harness.server,
        harness.thread_id.as_str(),
        TurnStatus::Completed,
    )
    .await;
    assert!(harness.requests().is_empty());
    let transcript = serde_json::to_string(&*model.output.lock().unwrap()).unwrap();
    assert!(
        transcript.contains("Cloud tests require read and execution access"),
        "{transcript}"
    );
    assert!(
        transcript.contains("No matching Cloud test"),
        "{transcript}"
    );
}

fn task_directory(path: &std::path::Path) -> String {
    ash_file_access::Dir::open_local(path)
        .unwrap()
        .canonical_path()
        .to_string_lossy()
        .into_owned()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn development_task_approval_accepts_or_declines_the_reviewed_recipe_before_execution() {
    for decision in ["approveOnce", "decline", "revokedDependency"] {
        let root = tempfile::tempdir().unwrap();
        let directory = task_directory(root.path());
        let revision = "a".repeat(64);
        let model = model(vec![(
            "tasks_run",
            json!({"directory":directory,"task_id":"check","revision":revision}),
        )]);
        let mut harness = TaskToolHarness::new(
            root.path(),
            model.clone(),
            &["readFiles", "executeCommands"],
        )
        .await;
        let dependency = tempfile::tempdir().unwrap();
        let dependency_directory = if decision == "revokedDependency" {
            let added = super::call(
                &harness.server,
                &mut harness.owner,
                json!({
                    "jsonrpc":"2.0","id":30,"method":"session/dirs/add",
                    "params":{"sessionId":harness.session_id,"path":dependency.path(),"permissions":["readFiles","executeCommands"]}
                }),
            ).await;
            assert!(added.get("error").is_none(), "{added}");
            task_directory(dependency.path())
        } else {
            directory.clone()
        };
        let turn_id = harness.start("manual").await;
        let describe = harness.next_request().await;
        assert_eq!(describe["params"]["operation"]["type"], "tasksDescribe");
        let recipe = json!({"taskId":"check","label":"Check","directory":directory,"revision":revision,
            "commands":[{"command":"prepare","cwd":dependency_directory},{"command":"compiler","cwd":directory}]});
        harness.reply(&describe, recipe.clone());
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut offered_approvals = Vec::new();
        let (sequence, request_id) = loop {
            for frame in harness
                .server
                .connection_notifications(&harness.owner)
                .drain()
            {
                let frame: Value = serde_json::from_str(&frame).unwrap();
                assert_ne!(
                    frame["method"], "app/request",
                    "execution must wait for approval"
                );
                if frame["method"] == "agent/request" {
                    offered_approvals.push(frame["params"]["interaction"]["requestId"].clone());
                }
            }
            let snapshot = harness
                .server
                .threads()
                .read_thread(&harness.thread_id)
                .await
                .unwrap();
            if let Some(interaction) = snapshot.turns[0].pending_interaction.as_ref()
                && offered_approvals
                    .iter()
                    .any(|id| id == interaction.request_id.as_str())
            {
                let review = serde_json::to_string(&interaction.request).unwrap();
                assert!(
                    review.contains("compiler")
                        && review.contains("prepare")
                        && review.contains("Check"),
                    "{review}"
                );
                break (snapshot.sequence, interaction.request_id.to_string());
            }
            assert!(
                Instant::now() < deadline,
                "approval never appeared: {snapshot:?}"
            );
            std::thread::sleep(Duration::from_millis(2));
        };
        if decision == "revokedDependency" {
            let revoked = super::call(
                &harness.server,
                &mut harness.owner,
                json!({
                    "jsonrpc":"2.0","id":31,"method":"session/directoryGrants/set",
                    "params":{"sessionId":harness.session_id,"path":dependency.path(),"expectedRevision":2,"permissions":["readFiles"]}
                }),
            ).await;
            assert!(revoked.get("error").is_none(), "{revoked}");
        }
        let approval = if decision == "revokedDependency" {
            "approveOnce"
        } else {
            decision
        };
        let response = super::call(
            &harness.server,
            &mut harness.owner,
            json!({
                "jsonrpc":"2.0","id":5,"method":"session/request","params":{
                    "commandId":"task-regression-approval","sessionId":harness.session_id,
                    "request":{"type":"resolveInteraction","expectedSequence":sequence,"threadId":harness.thread_id,
                        "turnId":turn_id,"requestId":request_id,"response":{"type":"approval","response":{"decision":approval}}}
                }
            }),
        ).await;
        assert!(response.get("error").is_none(), "{response}");
        if decision != "decline" {
            let recheck = harness.next_request().await;
            assert_eq!(recheck["params"]["operation"]["type"], "tasksDescribe");
            harness.reply(&recheck, recipe);
        }
        if decision == "approveOnce" {
            let run = harness.next_request().await;
            assert_eq!(
                run["params"]["operation"],
                json!({"type":"tasksRun","directory":directory,"taskId":"check","revision":revision})
            );
            harness.reply(
                &run,
                json!({"runId":"approved-run","taskId":"check","status":"running"}),
            );
        }
        super::wait_for_latest_turn(
            &harness.server,
            harness.thread_id.as_str(),
            TurnStatus::Completed,
        )
        .await;
        assert!(
            harness.requests().is_empty(),
            "declined or completed runs must not issue another host operation"
        );
        let snapshot = harness
            .server
            .threads()
            .read_thread(&harness.thread_id)
            .await
            .unwrap();
        let results = snapshot
            .items
            .iter()
            .filter_map(|item| {
                if let ThreadItem::ToolResult { is_error, text, .. } = item {
                    Some((*is_error, text))
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].0, decision != "approveOnce");
        if decision == "approveOnce" {
            assert!(results[0].1.contains("approved-run"));
        } else if decision == "revokedDependency" {
            assert!(results[0].1.contains("granted capabilities"));
        }
    }
}

enum TaskPermissionCase {
    ReadOnly,
    OutsideDirectory,
    OutsideDependency,
    #[cfg(unix)]
    SymlinkDependency,
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn development_task_permissions_reject_read_only_ungranted_and_escaping_dependency_directories()
 {
    let cases = [
        TaskPermissionCase::ReadOnly,
        TaskPermissionCase::OutsideDirectory,
        TaskPermissionCase::OutsideDependency,
        #[cfg(unix)]
        TaskPermissionCase::SymlinkDependency,
    ];
    for case in cases {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let directory = task_directory(root.path());
        let outside_directory = task_directory(outside.path());
        let revision = "a".repeat(64);
        let argument_directory = match case {
            TaskPermissionCase::OutsideDirectory => &outside_directory,
            TaskPermissionCase::ReadOnly | TaskPermissionCase::OutsideDependency => &directory,
            #[cfg(unix)]
            TaskPermissionCase::SymlinkDependency => &directory,
        };
        let permissions: &[&str] = match case {
            TaskPermissionCase::ReadOnly => &["readFiles"],
            TaskPermissionCase::OutsideDirectory | TaskPermissionCase::OutsideDependency => {
                &["readFiles", "executeCommands"]
            }
            #[cfg(unix)]
            TaskPermissionCase::SymlinkDependency => &["readFiles", "executeCommands"],
        };
        let model = model(vec![(
            "tasks_run",
            json!({"directory":argument_directory,"task_id":"check","revision":revision}),
        )]);
        let mut harness = TaskToolHarness::new(root.path(), model.clone(), permissions).await;
        harness.start("manual").await;
        match case {
            TaskPermissionCase::ReadOnly | TaskPermissionCase::OutsideDirectory => {}
            TaskPermissionCase::OutsideDependency => {
                let describe = harness.next_request().await;
                assert_eq!(describe["params"]["operation"]["type"], "tasksDescribe");
                harness.reply(&describe, json!({"taskId":"check","label":"Check","directory":directory,"revision":revision,
                    "commands":[{"command":"compiler","cwd":directory},{"command":"prepare","cwd":outside_directory}]}));
            }
            #[cfg(unix)]
            TaskPermissionCase::SymlinkDependency => {
                let link = root.path().join("dependency");
                std::os::unix::fs::symlink(outside.path(), &link).unwrap();
                let describe = harness.next_request().await;
                harness.reply(&describe, json!({"taskId":"check","label":"Check","directory":directory,"revision":revision,
                    "commands":[{"command":"prepare","cwd":link}]}));
            }
        }
        super::wait_for_latest_turn(
            &harness.server,
            harness.thread_id.as_str(),
            TurnStatus::Completed,
        )
        .await;
        assert!(
            harness.requests().is_empty(),
            "unauthorized recipes must not reach tasksRun"
        );
        let snapshot = harness
            .server
            .threads()
            .read_thread(&harness.thread_id)
            .await
            .unwrap();
        assert!(snapshot.turns[0].pending_interaction.is_none());
        assert!(snapshot.items.iter().any(|item| matches!(item, ThreadItem::ToolResult { is_error: true, text, .. } if text.contains("granted capabilities"))), "{snapshot:?}");
    }
}

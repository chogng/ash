use super::call;
use super::create_session;
use super::create_thread;
use super::initialize;
use super::server;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_debug_logs_are_profile_owned_and_resource_handles_are_connection_owned() {
    let root = tempfile::tempdir().unwrap();
    let log = ash_app_server_daemon::daemon_endpoint_path(root.path())
        .unwrap()
        .with_extension("log");
    std::fs::write(&log, b"owning host diagnostic\n").unwrap();
    let server = server().await.with_home(Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(root.path()).unwrap(),
    )));
    let mut owner = server.connection();
    initialize(&server, &mut owner).await;
    let session = create_session(&server, &mut owner, 2, "debug-logs-session").await["result"]["session"]
        ["sessionId"]
        .clone();
    let collected = call(
        &server,
        &mut owner,
        json!({"jsonrpc":"2.0","id":3,"method":"session/debugLogs/collect","params":{"sessionId":session}}),
    ).await;
    assert_eq!(
        collected["result"]["files"][0]["name"], "app-server.log",
        "{collected}"
    );
    let resource = collected["result"]["files"][0]["resource"]["resourceId"].clone();
    let mut other = server.connection();
    initialize(&server, &mut other).await;
    let rejected = call(
        &server,
        &mut other,
        json!({"jsonrpc":"2.0","id":2,"method":"resource/read","params":{"resourceId":resource,"offset":0,"maxBytes":1024}}),
    ).await;
    assert_eq!(rejected["error"]["message"], "ResourceNotOwner");
    let read = call(
        &server,
        &mut owner,
        json!({"jsonrpc":"2.0","id":4,"method":"resource/read","params":{"resourceId":resource,"offset":0,"maxBytes":1024}}),
    ).await;
    use base64::Engine;
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(read["result"]["dataBase64"].as_str().unwrap())
            .unwrap(),
        b"owning host diagnostic\n"
    );
    call(
        &server,
        &mut owner,
        json!({"jsonrpc":"2.0","id":5,"method":"resource/release","params":{"resourceId":resource}}),
    ).await;
    let missing = call(
        &server,
        &mut owner,
        json!({"jsonrpc":"2.0","id":6,"method":"session/debugLogs/collect","params":{"sessionId":"missing-session"}}),
    ).await;
    assert!(missing.get("error").is_some());
    let invalid = call(
        &server,
        &mut owner,
        json!({"jsonrpc":"2.0","id":7,"method":"session/debugLogs/collect","params":{"sessionId":session,"path":"/etc/passwd"}}),
    ).await;
    assert!(
        invalid.get("error").is_some(),
        "clients cannot select process log paths"
    );
}

async fn queued_server(path: &std::path::Path) -> (crate::AppServer, Arc<queue::QueueStore>) {
    let store = Arc::new(
        queue::QueueStore::open(&path.join("state.sqlite"))
            .await
            .unwrap(),
    );
    (
        server()
            .await
            .with_queue_store(store.clone(), Some(path.to_str().unwrap().into()))
            .unwrap(),
        store,
    )
}

async fn create(
    server: &crate::AppServer,
    connection: &mut crate::ConnectionState,
) -> (String, String) {
    let initialized = call(
        server,
        connection,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"queue-test","version":"1"},"capabilities":{}}}),
    ).await;
    assert_eq!(
        initialized["result"]["capabilities"]["sessions"], true,
        "{initialized}"
    );
    let session = create_session(server, connection, 2, "session").await;
    let session = session["result"]["session"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    let thread = create_thread(server, connection, 3, "thread", &session, 0).await;
    let thread = thread["result"]["value"]["threadId"]
        .as_str()
        .unwrap()
        .to_owned();
    (session, thread)
}

async fn enqueue(
    server: &crate::AppServer,
    connection: &mut crate::ConnectionState,
    session: &str,
    thread: &str,
) -> queue::QueuedMessage {
    let response = call(
        server,
        connection,
        json!({"jsonrpc":"2.0","id":4,"method":"queue/enqueue","params":{
            "commandId":"queued-one","sessionId":session,"threadId":thread,"reasoningEffort":"high","input":[{"type":"text","text":"queued hello"}],
            "toolMode":"direct","approvalMode": ash_protocol::ApprovalMode::default()
        }}),
    ).await;
    serde_json::from_value(response["result"].clone()).expect(&response.to_string())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queue_uses_session_approval_defaults_and_replays_the_accepted_mode() {
    let root = tempfile::tempdir().unwrap();
    let (server, _) = queued_server(root.path()).await;
    let config =
        Arc::new(ash_config::ConfigStore::open(root.path().join("config.sqlite")).unwrap());
    let server = server.with_config_store(config);
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let update = |id, expected_revision, mode| {
        json!({"jsonrpc":"2.0","id":id,"method":"config/update","params":{
            "commandId":format!("set-{mode}"),"expectedRevision":expected_revision,"features":{"queue":true},
            "execution":{"approvalMode":mode,"commandFileAccess":"readOnly","commandNetworkAccess":"denied"}
        }})
    };
    let response = call(&server, &mut connection, update(2, 0, "auto")).await;
    assert!(response.get("error").is_none(), "{response}");
    let mut accepted = Vec::new();
    for (id, access, expected) in [(3, "profile", "manual"), (5, "workspace", "auto")] {
        let create = json!({"commandId":format!("create-{id}"),"title":"Queue route","access":access,"executionTarget":null});
        let created = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":"session/create","params":create}),
        )
        .await;
        let session = &created["result"]["session"]["sessionId"];
        assert!(session.is_string(), "{created}");
        assert_eq!(created["result"]["session"]["access"], access);
        let request = json!({"jsonrpc":"2.0","id":id+1,"method":"queue/enqueue","params":{
            "commandId":format!("enqueue-{id}"),"sessionId":session,"threadId":session,
            "input":[{"type":"text","text":"queued route"}]
        }});
        let response = call(&server, &mut connection, request.clone()).await;
        let message: queue::QueuedMessage =
            serde_json::from_value(response["result"].clone()).expect(&response.to_string());
        assert_eq!(json!(message.request.approval_mode), json!(expected));
        accepted.push((request, response["result"].clone()));
    }
    let response = call(&server, &mut connection, update(7, 1, "manual")).await;
    assert!(response.get("error").is_none(), "{response}");
    for (index, (mut request, result)) in accepted.into_iter().enumerate() {
        request["id"] = json!(8 + index);
        let replay = call(&server, &mut connection, request).await;
        assert_eq!(replay["result"], result, "{replay}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queue_is_shared_across_connections_and_uses_the_existing_turn_receipt() {
    let root = tempfile::tempdir().unwrap();
    let (server, _) = queued_server(root.path()).await;
    let mut first = server.connection();
    let (session, thread) = create(&server, &mut first).await;
    let mut sender = server.connection();
    let initialized = call(
        &server,
        &mut sender,
        json!({
            "jsonrpc":"2.0","id":1,"method":"initialize","params":{
                "clientInfo":{"name":"ash-desktop","version":"1"},"capabilities":{"window":"agentWindow"}
            }
        }),
    ).await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let message = enqueue(&server, &mut sender, &session, &thread).await;
    assert_eq!(
        enqueue(&server, &mut first, &session, &thread).await,
        message
    );
    assert_eq!(
        message.request.window,
        Some(ash_protocol::WorkbenchWindow::AgentWindow)
    );
    let mut second = server.connection();
    initialize(&server, &mut second).await;
    let list = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":2,"method":"queue/list","params":{"sessionId":session,"threadId":thread}}),
    ).await;
    assert_eq!(list["result"]["messages"], json!([message]));
    let items = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":3,"method":"extension/items/list","params":{"sessionId":session,"threadId":thread}}),
    ).await;
    assert_eq!(items["result"]["items"][0]["body"], "queued hello");
    let queue::Delivery::Started(turn) = server.deliver_queued_message(&message).await.unwrap()
    else {
        panic!("queue was not delivered")
    };
    let queue::Delivery::Started(replayed) = server.deliver_queued_message(&message).await.unwrap()
    else {
        panic!("receipt was not replayed")
    };
    assert_eq!(turn, replayed);
    super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
    let snapshot = server
        .threads()
        .read_thread(&message.request.thread_id)
        .await
        .unwrap();
    assert_eq!(snapshot.turns.len(), 1);
    assert_eq!(
        snapshot.turns[0]
            .instructions
            .as_ref()
            .unwrap()
            .window_instructions(),
        Some(&ash_prompts::window_instructions(
            ash_protocol::WorkbenchWindow::AgentWindow
        ))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_only_clients_cannot_resolve_chat_references_through_code_turns_or_queue_edits() {
    let root = tempfile::tempdir().unwrap();
    let (server, store) = queued_server(root.path()).await;
    let mut desktop = server.connection();
    let (code, destination) = create(&server, &mut desktop).await;
    let chat = call(
        &server,
        &mut desktop,
        json!({"jsonrpc":"2.0","id":4,"method":"session/create","params":{
            "commandId":"chat-source","access":"profile","title":"Chat source","executionTarget":null
        }}),
    ).await;
    let chat = chat["result"]["session"]["sessionId"].as_str().unwrap();
    let reference = |session: &str| json!([{"type":"chatReference","name":"Source","sessionId":session,"threadId":chat}]);
    let mut cli = server.connection();
    let initialized = call(
        &server,
        &mut cli,
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "clientInfo":{"name":"ash-cli","version":"1"},"capabilities":{}
        }}),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let direct = call(
        &server,
        &mut cli,
        json!({"jsonrpc":"2.0","id":2,"method":"session/thread/read","params":{"sessionId":chat,"threadId":chat}}),
    ).await;
    assert_eq!(direct["error"]["code"], -32011, "{direct}");

    for (offset, request) in [
        json!({"type":"startTurn","threadId":destination,"expectedSequence":0,"input":reference(chat)}),
        json!({"type":"startTurn","threadId":destination,"expectedSequence":0,"input":reference(&code)}),
        json!({"type":"steerTurn","threadId":destination,"expectedSequence":0,"turnId":"unused","input":reference(chat)}),
        json!({"type":"rewriteThread","parentThreadId":destination,"beforeTurnId":"unused","title":"Rewrite","input":reference(chat)}),
    ].into_iter().enumerate() {
        let response = call(&server, &mut cli, json!({"jsonrpc":"2.0","id":3+offset,
            "method":"session/request","params":{"commandId":format!("restricted-{offset}"),"sessionId":code,"request":request}
        })).await;
        assert_eq!(response["error"], direct["error"], "{response}");
    }

    let enqueue = json!({"jsonrpc":"2.0","id":7,"method":"queue/enqueue","params":{
        "commandId":"cross-kind-queue","sessionId":code,"threadId":destination,"input":reference(chat)
    }});
    let denied = call(&server, &mut cli, enqueue.clone()).await;
    assert_eq!(denied["error"], direct["error"], "{denied}");
    let allowed = call(&server, &mut desktop, enqueue).await;
    let allowed: queue::QueuedMessage =
        serde_json::from_value(allowed["result"].clone()).expect(&allowed.to_string());
    let edit = async |client: &mut crate::ConnectionState, id, revision, action| {
        call(
            &server,
            client,
            json!({"jsonrpc":"2.0","id":id,"method":"queue/edit","params":{
                "commandId":allowed.request.command_id,"sessionId":code,"threadId":destination,
                "expectedRevision":revision,"action":action
            }}),
        )
        .await
    };
    let paused = edit(&mut desktop, 8, allowed.revision, json!({"type":"pause"})).await;
    let revision = paused["result"]["revision"].as_i64().unwrap();
    let denied = edit(
        &mut cli,
        8,
        revision,
        json!({"type":"replace","input":reference(chat)}),
    )
    .await;
    assert_eq!(denied["error"], direct["error"], "{denied}");
    let denied = edit(&mut cli, 9, revision, json!({"type":"send","turnId":null})).await;
    assert_eq!(denied["error"], direct["error"], "{denied}");
    let resumed = edit(&mut desktop, 9, revision, json!({"type":"resume"})).await;
    let resumed: queue::QueuedMessage =
        serde_json::from_value(resumed["result"].clone()).expect(&resumed.to_string());
    server.close_connection(desktop).await;
    server.close_connection(cli).await;

    // A pre-upgrade row has no record of its submitting connection's scope.
    let mut legacy = resumed.request.clone();
    legacy.command_id = ash_protocol::CommandId::new("legacy-cross-kind-reference").unwrap();
    let legacy = store.enqueue(&legacy).await.unwrap();
    let reopened = queue::QueueStore::open(&root.path().join("state.sqlite"))
        .await
        .unwrap();
    let persisted = async |message: &queue::QueuedMessage| {
        reopened
            .get(&message.request.command_id)
            .await
            .unwrap()
            .unwrap()
    };
    assert!(matches!(
        server.deliver_queued_message(&persisted(&legacy).await).await.unwrap(),
        queue::Delivery::Rejected(reason) if reason == "referenceUnavailable"
    ));
    assert!(matches!(
        server
            .deliver_queued_message(&persisted(&resumed).await)
            .await
            .unwrap(),
        queue::Delivery::Started(_)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn referenced_session_commands_replay_after_the_source_is_deleted() {
    let server = server().await;
    let mut connection = server.connection();
    let (session, destination) = create(&server, &mut connection).await;
    let source = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0","id":4,"method":"session/create","params":{
                "commandId":"chat-source","access":"profile","title":"Chat source","executionTarget":null
            }
        }),
    ).await;
    let source_id = &source["result"]["session"]["sessionId"];
    assert!(source_id.is_string(), "{source}");
    let input = json!([{"type":"chatReference","name":"Source","sessionId":source_id,"threadId":source_id}]);
    let mut start = json!({
        "jsonrpc":"2.0","id":5,"method":"session/request","params":{
            "commandId":"start-with-reference","sessionId":session,"request":{
                "type":"startTurn","threadId":destination,"expectedSequence":1,"input":input
            }
        }
    });
    let started = call(&server, &mut connection, start.clone()).await;
    assert_eq!(started["result"]["type"], "turn", "{started}");
    super::wait_for_latest_turn(&server, &destination, ash_protocol::TurnStatus::Completed).await;
    let mut rewrite = json!({
        "jsonrpc":"2.0","id":6,"method":"session/request","params":{
            "commandId":"rewrite-with-reference","sessionId":session,"request":{
                "type":"rewriteThread","parentThreadId":destination,
                "beforeTurnId":started["result"]["value"]["turnId"],"title":"Rewritten",
                "commandInterpretation":"accepted",
                "input":[{"type":"text","text":"/plan Explain this prefix literally"},input[0]]
            }
        }
    });
    let rewritten = call(&server, &mut connection, rewrite.clone()).await;
    let branch = rewritten["result"]["value"]["threadId"]
        .as_str()
        .expect(&rewritten.to_string());
    super::wait_for_latest_turn(&server, branch, ash_protocol::TurnStatus::Completed).await;
    let thread = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(branch).unwrap())
        .await
        .unwrap();
    assert_eq!(
        thread.turns[0].execution_approach(),
        ash_protocol::TaskExecution::Agent
    );

    let deleted = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0","id":7,"method":"session/request","params":{
                "commandId":"delete-source","sessionId":source_id,"request":{"type":"delete"}
            }
        }),
    )
    .await;
    assert_eq!(deleted["result"]["type"], "deleted", "{deleted}");
    start["id"] = json!(8);
    rewrite["id"] = json!(9);
    let replayed = call(&server, &mut connection, start.clone()).await;
    assert_eq!(replayed["result"], started["result"], "{replayed}");
    let replayed = call(&server, &mut connection, rewrite.clone()).await;
    assert_eq!(
        replayed["result"]["value"]["threadId"], branch,
        "{replayed}"
    );
    assert_eq!(
        replayed["result"]["value"]["turn"],
        rewritten["result"]["value"]["turn"]
    );

    rewrite["id"] = json!(12);
    rewrite["params"]["request"]["commandInterpretation"] = json!("product");
    let conflict = call(&server, &mut connection, rewrite).await;
    assert_eq!(
        conflict["error"]["message"], "CommandConflict",
        "{conflict}"
    );

    start["id"] = json!(10);
    start["params"]["request"]["input"][0]["name"] = json!("Changed reference");
    let conflict = call(&server, &mut connection, start.clone()).await;
    assert_eq!(
        conflict["error"]["message"], "CommandConflict",
        "{conflict}"
    );
    start["id"] = json!(11);
    start["params"]["commandId"] = json!("new-command");
    let denied = call(&server, &mut connection, start).await;
    assert_eq!(denied["error"]["code"], -32011, "{denied}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queued_chat_reference_reads_the_source_at_delivery_and_replays_the_same_turn() {
    let root = tempfile::tempdir().unwrap();
    let (server, queue) = queued_server(root.path()).await;
    let mut connection = server.connection();
    let (session, destination) = create(&server, &mut connection).await;
    let source = create_thread(&server, &mut connection, 4, "reference-source", &session, 0).await;
    let source_id = source["result"]["value"]["threadId"].as_str().unwrap();
    let enqueue = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":5,"method":"queue/enqueue","params":{
            "commandId":"queued-reference","sessionId":session,"threadId":destination,
            "input":[{"type":"chatReference","name":"Earlier design","sessionId":session,"threadId":source_id}]
        }}),
    ).await;
    let message: queue::QueuedMessage =
        serde_json::from_value(enqueue["result"].clone()).expect(&enqueue.to_string());
    let saved = queue
        .get(&message.request.command_id)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        saved.request.input.as_slice(),
        [ash_protocol::UserInput::ChatReference { .. }]
    ));

    let send_to_source = async |connection: &mut crate::ConnectionState, id, text: &str| {
        let source_thread = ash_protocol::ThreadId::new(source_id).unwrap();
        let sequence = server
            .threads()
            .read_thread(&source_thread)
            .await
            .unwrap()
            .sequence;
        let response = call(
            &server,
            connection,
            json!({"jsonrpc":"2.0","id":id,"method":"session/request","params":{
                "commandId":format!("source-send-{id}"),"sessionId":session,"request":{
                    "type":"startTurn","threadId":source_id,"expectedSequence":sequence,
                    "input":[{"type":"text","text":text}]
                }
            }}),
        )
        .await;
        assert!(response.get("error").is_none(), "{response}");
        super::wait_for_latest_turn(&server, source_id, ash_protocol::TurnStatus::Completed).await;
    };
    send_to_source(&mut connection, 6, "Decision made after enqueue").await;
    server.close_connection(connection).await;

    let queue::Delivery::Started(turn) = server.deliver_queued_message(&saved).await.unwrap()
    else {
        panic!("queue was not delivered");
    };
    let destination_items = async || {
        server
            .threads()
            .read_thread(&saved.request.thread_id)
            .await
            .unwrap()
            .items
    };
    assert!(destination_items().await.iter().any(|item| matches!(item,
        ash_protocol::ThreadItem::UserContext { name, content, .. }
            if name == "Earlier design" && content.contains("Decision made after enqueue")
    )));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    send_to_source(&mut connection, 7, "Later decision after delivery").await;
    assert!(matches!(
        server.deliver_queued_message(&saved).await.unwrap(),
        queue::Delivery::Started(replayed) if replayed == turn
    ));
    assert!(!destination_items().await.iter().any(|item| matches!(item,
        ash_protocol::ThreadItem::UserContext { content, .. } if content.contains("Later decision after delivery")
    )));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queue_dispatch_survives_connection_close() {
    let root = tempfile::tempdir().unwrap();
    let (server, store) = queued_server(root.path()).await;
    let mut connection = server.connection();
    let (session, thread) = create(&server, &mut connection).await;
    let message = enqueue(&server, &mut connection, &session, &thread).await;
    server.close_connection(connection).await;
    let server = Arc::new(server);
    let runtime = server.start_queue().unwrap().unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let current = store
            .get(&message.request.command_id)
            .await
            .unwrap()
            .unwrap();
        if current.status == queue::QueueStatus::Started {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "queue did not start: {current:?}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
    drop(runtime);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_chat_queue_delivers_without_a_directory() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("queue.sqlite");
    let server = server()
        .await
        .with_queue_store(
            Arc::new(queue::QueueStore::open(&path).await.unwrap()),
            None,
        )
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":2,"method":"session/create","params":{
            "commandId":"create-chat","title":"Profile Chat","access":"profile","executionTarget":null
        }}),
    ).await;
    let session = created["result"]["session"]["sessionId"]
        .as_str()
        .expect(&created.to_string());
    let queued = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":3,"method":"queue/enqueue","params":{
            "commandId":"profile-chat-message","sessionId":session,"threadId":session,
            "input":[{"type":"text","text":"queued profile message"}]
        }}),
    )
    .await;
    let message: queue::QueuedMessage =
        serde_json::from_value(queued["result"].clone()).expect(&queued.to_string());
    assert_eq!(message.request.directory, None);
    assert_eq!(
        message.request.approval_mode,
        ash_protocol::ApprovalMode::Manual
    );
    assert_eq!(message.status, queue::QueueStatus::Pending);
    let bound = server
        .threads()
        .start_thread(
            &ash_core::NoThreadWorktreeBinder,
            core_api::StartThreadRequest {
                command_id: ash_protocol::CommandId::new("bound-code").unwrap(),
                title: "Directory-bound Code".into(),
                access: ash_protocol::SessionAccess::Workspace,
                execution_target: Some(ash_protocol::SessionExecutionTarget::Local {
                    root: root.path().to_owned(),
                }),
                branch_name: None,
                worktree_start: None,
                agent_id: None,
                agent: None,
            },
        )
        .await
        .unwrap();
    let wrong_host = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":4,"method":"queue/enqueue","params":{
            "commandId":"wrong-host-message","sessionId":bound.session_id,"threadId":bound.thread_id,
            "input":[{"type":"text","text":"must stay in the workspace"}]
        }}),
    ).await;
    assert_eq!(
        wrong_host["error"]["message"], "InvalidParams",
        "{wrong_host}"
    );
    server.close_connection(connection).await;

    // Read through a separate database handle before starting the profile worker.
    let persisted = queue::QueueStore::open(&path).await.unwrap();
    assert_eq!(
        persisted.get(&message.request.command_id).await.unwrap(),
        Some(message.clone())
    );
    let (directory_server, _) = queued_server(root.path()).await;
    assert!(!queue::QueueExecutor::accepts(&directory_server, &message));
    let server = Arc::new(server);
    let _worker = server.start_queue().unwrap().unwrap();
    super::wait_for_latest_turn(&server, session, ash_protocol::TurnStatus::Completed).await;
    let thread = server
        .threads()
        .read_thread(&message.request.thread_id)
        .await
        .unwrap();
    assert_eq!(thread.turns.len(), 1);
    assert_eq!(
        thread.turns[0].approval_mode,
        ash_protocol::ApprovalMode::Manual
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn diagnostics_and_feedback_exclude_rpc_content_and_bind_the_owner() {
    let build = build_info::BuildInfo::new(
        Some("0123456789012345678901234567890123456789"),
        Some("fixture-build"),
    );
    let server = server().await.with_build_info(build.clone());
    let mut first = server.connection();
    initialize(&server, &mut first).await;
    call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0","id":2,"method":"not-a-method","params":{"prompt":"private-user-content","authorization":"secret-token"}}),
    ).await;
    let prepared = call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0","id":3,"method":"feedback/prepare","params":{"endpoint":"https://feedback.example.test/submit"}}),
    ).await;
    let content = prepared["result"]["content"].as_str().unwrap();
    assert!(!content.contains("private-user-content"));
    assert!(!content.contains("secret-token"));
    assert!(content.contains("activities"));
    let bundle: serde_json::Value = serde_json::from_str(content).unwrap();
    assert_eq!(bundle["build"], serde_json::to_value(&build).unwrap());
    let diagnostics = call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0","id":4,"method":"diagnostics/read","params":{}}),
    )
    .await;
    assert_eq!(diagnostics["result"]["build"], bundle["build"]);
    let mut second = server.connection();
    initialize(&server, &mut second).await;
    let rejected = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0","id":2,"method":"feedback/upload","params":{"operationId":"upload","digest":prepared["result"]["digest"]}}),
    ).await;
    assert!(rejected.get("error").is_some());
    server.close_connection(first).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn trace_websocket_and_diagnostics_observe_the_same_local_rpc_without_content() {
    let profile = tempfile::tempdir().unwrap();
    let token = "ab".repeat(32);
    let exporter = otel_trace_websocket::Exporter::bind(
        "127.0.0.1:0".parse().unwrap(),
        token.parse().unwrap(),
    )
    .unwrap();
    let address = exporter.local_addr();
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .without_built_in_skills()
            .with_trace_exporter(exporter),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    assert_trace_rpc(&server, address, &token).await;
    drop(server);
    assert_trace_endpoint_closed(address);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn trace_websocket_is_owned_once_by_the_shared_profile() {
    let profile = tempfile::tempdir().unwrap();
    let token = "cd".repeat(32);
    let exporter = otel_trace_websocket::Exporter::bind(
        "127.0.0.1:0".parse().unwrap(),
        token.parse().unwrap(),
    )
    .unwrap();
    let address = exporter.local_addr();
    let runtime = Arc::new(
        crate::LocalProfileRuntime::open(profile.path())
            .await
            .unwrap()
            .with_trace_exporter(exporter),
    );
    let options = crate::AppServerOptions::new(profile.path())
        .with_codex_home(profile.path().join("codex"))
        .without_built_in_skills()
        .with_profile_runtime(runtime.clone());
    let first = crate::open_app_server(options.clone(), crate::TEST_ADAPTERS)
        .await
        .unwrap();
    let second = crate::open_app_server(options, crate::TEST_ADAPTERS)
        .await
        .unwrap();
    assert_trace_rpc(&first, address, &token).await;
    drop(first);
    assert_trace_rpc(&second, address, &token).await;
    drop(second);
    drop(runtime);
    assert_trace_endpoint_closed(address);
}

fn assert_trace_endpoint_closed(address: std::net::SocketAddr) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        // Windows can time out connecting to a closed loopback port. Rebinding proves
        // the listener released the address, while refusal also covers TCP TIME_WAIT.
        if std::net::TcpListener::bind(address).is_ok() {
            return;
        }
        let result = std::net::TcpStream::connect_timeout(&address, Duration::from_millis(100));
        if result.is_err_and(|error| error.kind() == std::io::ErrorKind::ConnectionRefused) {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "Trace listener remained open at {address}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

async fn assert_trace_rpc(server: &crate::AppServer, address: std::net::SocketAddr, token: &str) {
    use futures::StreamExt;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;

    let stream = tokio::net::TcpStream::connect(address).await.unwrap();
    let mut request = format!("ws://{address}/").into_client_request().unwrap();
    request
        .headers_mut()
        .insert("authorization", format!("Bearer {token}").parse().unwrap());
    let (mut viewer, _) = tokio_tungstenite::client_async(request, stream)
        .await
        .unwrap();
    let ready = tokio::time::timeout(Duration::from_secs(5), viewer.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(ready.to_text().unwrap().contains("ready"));
    let mut connection = server.connection();
    let initialized = call(server, &mut connection, json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"trace-test","version":"1"},"capabilities":{}}})).await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    call(server, &mut connection, json!({"jsonrpc":"2.0","id":2,"method":"not-a-method","params":{"prompt":"private-user-content","authorization":"private-secret"}})).await;
    let snapshot = call(
        server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":3,"method":"diagnostics/read","params":{}}),
    )
    .await;
    assert!(
        snapshot["result"]["recent"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["outcome"] == "failed")
    );
    let mut failed = false;
    for _ in 0..3 {
        let frame = tokio::time::timeout(Duration::from_secs(5), viewer.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let text = frame.to_text().unwrap();
        assert!(!text.contains("private-user-content"));
        assert!(!text.contains("private-secret"));
        assert!(!text.contains(token));
        let value: serde_json::Value = serde_json::from_str(text).unwrap();
        let value = &value["resourceSpans"][0]["scopeSpans"][0]["spans"][0];
        assert_eq!(value["name"], "rpc");
        if value["attributes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|attribute| {
                attribute["key"] == "outcome" && attribute["value"]["stringValue"] == "failed"
            })
        {
            failed = true;
            break;
        }
    }
    assert!(failed, "failed RPC was not exported");
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn picker_catalog_loads_on_key_change_and_ignores_inference_diagnostics() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    #[derive(Default)]
    struct Responding {
        listings: AtomicUsize,
        probes: AtomicUsize,
    }
    impl ash_client::OperationClient for Responding {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                match sink {
                    Some(_) => {
                        self.probes.fetch_add(1, Ordering::SeqCst);
                        Ok(ash_client::ClientResponse::new(403, vec![], vec![]))
                    }
                    None => {
                        self.listings.fetch_add(1, Ordering::SeqCst);
                        let key = request
                            .headers()
                            .iter()
                            .find(|h| h.name().eq_ignore_ascii_case("authorization"))
                            .unwrap()
                            .value();
                        let id = match key {
                            "Bearer unsupported" => {
                                return Ok(ash_client::ClientResponse::new(404, vec![], vec![]));
                            }
                            "Bearer unavailable" => {
                                return Ok(ash_client::ClientResponse::new(503, vec![], vec![]));
                            }
                            "Bearer empty" => {
                                return Ok(ash_client::ClientResponse::new(
                                    200,
                                    vec![],
                                    br#"{"data":[]}"#.to_vec(),
                                ));
                            }
                            "Bearer changed-key" => "gpt-6-astra",
                            _ => "gpt-6-luna",
                        };
                        Ok(ash_client::ClientResponse::new(
                200,
                vec![],
                serde_json::to_vec(&json!({"data":[{"id":id,"description":"Provider description"},{"id":"text-embedding-3-large"}]}))
                    .unwrap(),
            ))
                    }
                }
            })
        }
    }
    let client = Arc::new(Responding::default());
    let profile = tempfile::tempdir().unwrap();
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .without_built_in_skills()
            .with_model_operation_client(client.clone()),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let mut request = async |id: u32, method: &str, params: serde_json::Value| {
        let response = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}),
        )
        .await;
        assert!(response.get("result").is_some(), "{response}");
        response["result"].clone()
    };
    let ids = |result: serde_json::Value| {
        result["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["model"]["model"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    request(
        1,
        "initialize",
        json!({"clientInfo":{"name":"picker-test","version":"1"},"capabilities":{}}),
    )
    .await;
    let auto = || json!({"picker":"auto"});
    assert!(ids(request(2, "model/list", auto()).await).is_empty());
    request(
        3,
        "provider/apiKey/set",
        json!({"connection":"openai","apiKey":"test-key"}),
    )
    .await;
    let first = request(4, "model/list", auto()).await;
    assert_eq!(first["models"][0]["display_name"], "GPT-6-Luna");
    assert_eq!(first["models"][0]["description"], "Provider description");
    assert_eq!(ids(first), ["gpt-6-luna"]);
    assert_eq!(ids(request(5, "model/list", auto()).await), ["gpt-6-luna"]);
    assert_eq!(client.listings.load(Ordering::SeqCst), 1);
    assert_eq!(
        ids(request(6, "model/list", json!({"picker":"refresh"})).await),
        ["gpt-6-luna"]
    );
    assert_eq!(client.listings.load(Ordering::SeqCst), 2);
    assert_eq!(client.probes.load(Ordering::SeqCst), 0);
    let result = request(
        7,
        "provider/probe",
        json!({"config":{"provider":"openai","connection":"openai"}, "model":"gpt-6-luna"}),
    )
    .await;
    assert_eq!(result["type"], "failed", "{result}");
    assert_eq!(client.probes.load(Ordering::SeqCst), 1);
    assert_eq!(ids(request(8, "model/list", auto()).await), ["gpt-6-luna"]);
    request(
        9,
        "provider/apiKey/set",
        json!({"connection":"openai","apiKey":"changed-key"}),
    )
    .await;
    assert_eq!(
        ids(request(10, "model/list", auto()).await),
        ["gpt-6-astra"]
    );
    request(11, "provider/apiKey/remove", json!({"connection":"openai"})).await;
    assert!(ids(request(12, "model/list", auto()).await).is_empty());
    // Only a connection without a listing API can fall back to the bundled catalog.
    for (request_id, key) in [(13, "unavailable"), (15, "empty"), (17, "unsupported")] {
        request(
            request_id,
            "provider/apiKey/set",
            json!({"connection":"openai","apiKey":key}),
        )
        .await;
        let models = ids(request(request_id + 1, "model/list", auto()).await);
        if key == "unsupported" {
            assert!(models.iter().any(|id| id == "gpt-6-luna"));
        } else {
            assert!(models.is_empty(), "{key}: {models:?}");
        }
    }
    server.close_connection(connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_provider_diagnostics_reach_the_reviewed_feedback_bundle() {
    struct Rejected;
    impl ash_client::OperationClient for Rejected {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                assert!(
                    request
                        .headers()
                        .iter()
                        .any(|header| header.name().eq_ignore_ascii_case("authorization"))
                );
                Ok(ash_client::ClientResponse::new(
                    401,
                    vec![
                        ash_http_client::HttpHeader::new("x-request-id", "upstream-request"),
                        ash_http_client::HttpHeader::new("cf-ray", "edge-request"),
                        ash_http_client::HttpHeader::new("set-cookie", "secret-cookie"),
                    ],
                    b"secret-response-body".to_vec(),
                ))
            })
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .without_built_in_skills()
            .with_model_operation_client(Arc::new(Rejected)),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":1, "method":"initialize",
            "params":{"clientInfo":{"name":"diagnostic-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let probe = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":2, "method":"provider/probe",
            "params":{"config":{"provider":"openai","connection":"openai"}, "apiKey":"secret-api-key"}
        }),
    ).await;
    assert_eq!(probe["result"]["type"], "failed", "{probe}");
    let snapshot = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":3, "method":"diagnostics/read", "params":{}
        }),
    )
    .await;
    let responses = &snapshot["result"]["responses"];
    assert_eq!(responses.as_array().unwrap().len(), 1);
    assert_eq!(
        responses[0]["firstUnauthorized"]["response"]["requestId"],
        "upstream-request"
    );
    assert_eq!(
        responses[0]["latest"]["authHeaders"],
        json!(["authorization"])
    );
    let prepared = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":4, "method":"feedback/prepare",
            "params":{"endpoint":"https://feedback.example.test/submit"}
        }),
    )
    .await;
    let content = prepared["result"]["content"].as_str().unwrap();
    assert!(!content.contains("secret"));
    let bundle: serde_json::Value = serde_json::from_str(content).unwrap();
    assert_eq!(&bundle["responses"], responses);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn persistent_queue_recovers_after_backend_restart_without_duplicate_turns() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let open = async || {
        crate::open_app_server(
            crate::AppServerOptions::new(profile.path())
                .with_dir_root(directory.path())
                .with_agent_model_service(Arc::new(crate::local::ProviderModelService::new(
                    Arc::new(super::EchoModel),
                )))
                // Exercise failed credential reads without creating OS keyring entries.
                .with_plugin_activation(
                    &ash_core_plugins::PluginActivationSnapshot::empty(1).unwrap(),
                    Arc::new(ash_secrets::UnavailableSecretStore),
                )
                .unwrap(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let first = open().await;
    let mut connection = first.connection();
    let (session, thread) = create(&first, &mut connection).await;
    let message = enqueue(&first, &mut connection, &session, &thread).await;
    first.close_connection(connection).await;
    drop(first);
    let second = Arc::new(open().await);
    let runtime = second.start_queue().unwrap().unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let snapshot = second
            .threads()
            .read_thread(&message.request.thread_id)
            .await
            .unwrap();
        if snapshot
            .turns
            .last()
            .is_some_and(|turn| turn.status == ash_protocol::TurnStatus::Completed)
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "restarted backend did not execute the queue"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    drop(runtime);
    drop(second);
    let third = open().await;
    let queue::Delivery::Started(_) = third.deliver_queued_message(&message).await.unwrap() else {
        panic!("expected original receipt")
    };
    assert_eq!(
        third
            .threads()
            .read_thread(&message.request.thread_id)
            .await
            .unwrap()
            .turns
            .len(),
        1
    );
    let restored = third
        .threads()
        .read_thread(&message.request.thread_id)
        .await
        .unwrap();
    assert_eq!(
        restored.turns[0].execution_approach(),
        ash_protocol::TaskExecution::Agent
    );
    assert_eq!(
        restored.turns[0].reasoning_effort,
        Some(ash_protocol::ReasoningEffort::High)
    );
    assert_eq!(
        restored.turns[0]
            .instructions
            .as_ref()
            .unwrap()
            .task_instructions(),
        Some(&task_command_templates::instructions(ash_protocol::TaskExecution::Agent).as_text())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn feature_overrides_gate_turns_and_revoking_analytics_clears_observations() {
    let root = tempfile::tempdir().unwrap();
    let config =
        Arc::new(ash_config::ConfigStore::open(root.path().join("config.sqlite")).unwrap());
    let server = server().await.with_config_store(config);
    let mut connection = server.connection();
    let (session, thread) = create(&server, &mut connection).await;
    let updated = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":4,"method":"config/update","params":{
            "commandId":"features","expectedRevision":0,"features":{"codeMode":false,"analytics":true}
        }}),
    ).await;
    assert!(updated.get("error").is_none(), "{updated}");
    let thread_id = ash_protocol::ThreadId::new(&thread).unwrap();
    let sequence = server
        .threads()
        .read_thread(&thread_id)
        .await
        .unwrap()
        .sequence;
    let request = |id, command, mode| {
        json!({"jsonrpc":"2.0","id":id,"method":"session/request","params":{
            "commandId":command,"sessionId":session,"request":{"type":"startTurn","threadId":thread,"expectedSequence":sequence,
            "approvalMode":ash_protocol::ApprovalMode::default(),"toolMode":mode,"input":[{"type":"text","text":"hello"}]}
        }})
    };
    let disabled = call(&server, &mut connection, request(5, "disabled", "codeMode")).await;
    assert_eq!(
        disabled["error"]["message"], "FeatureDisabled",
        "{disabled}"
    );
    let started = call(&server, &mut connection, request(6, "ordinary", "direct")).await;
    assert!(started.get("error").is_none(), "{started}");
    super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
    let diagnostics = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":7,"method":"diagnostics/read","params":{}}),
    )
    .await;
    assert_eq!(
        diagnostics["result"]["usage"]["counts"]["turnStarted"], 1,
        "{diagnostics}"
    );
    let revoked = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":8,"method":"config/update","params":{
            "commandId":"revoke","expectedRevision":1,"features":null
        }}),
    )
    .await;
    assert!(revoked.get("error").is_none(), "{revoked}");
    let diagnostics = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":9,"method":"diagnostics/read","params":{}}),
    )
    .await;
    assert_eq!(
        diagnostics["result"]["usage"],
        json!({"enabled":false,"counts":{}})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn memories_are_profile_owned_retry_safe_searchable_and_deletable() {
    let root = tempfile::tempdir().unwrap();
    let server = server()
        .await
        .with_local_memories(&root.path().join("state.sqlite"))
        .await
        .unwrap();

    let mut regular = server.connection();
    initialize(&server, &mut regular).await;
    let denied = call(
        &server,
        &mut regular,
        json!({"jsonrpc":"2.0","id":2,"method":"memory/list","params":{"scope":{"type":"profile"}}}),
    ).await;
    assert_eq!(denied["error"]["message"], "PermissionRequired");

    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let mut observer = server.product_host_connection();
    initialize(&server, &mut observer).await;
    let notifications = server.connection_notifications(&observer);

    let add = json!({
        "commandId":"memory-add-rpc",
        "memoryId":"memory-rpc",
        "scope":{"type":"profile"},
        "title":"Preferred editor",
        "body":"Use Ash for Rust work."
    });
    let added = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":3,"method":"memory/add","params":add.clone()}),
    )
    .await;
    assert_eq!(added["result"]["disposition"], "committed", "{added}");
    assert_eq!(added["result"]["memory"]["revision"], 1);

    let changed = notifications.drain();
    assert_eq!(changed.len(), 1);
    let changed: serde_json::Value = serde_json::from_str(&changed[0]).unwrap();
    assert_eq!(changed["method"], "memory/changed");
    assert_eq!(changed["params"]["catalogRevision"], 1);

    let replayed = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":4,"method":"memory/add","params":add.clone()}),
    )
    .await;
    assert_eq!(replayed["result"]["disposition"], "replayed");
    assert!(notifications.drain().is_empty());

    let listed = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":5,"method":"memory/list","params":{"scope":{"type":"profile"},"limit":10}}),
    ).await;
    assert_eq!(listed["result"]["memories"][0]["memoryId"], "memory-rpc");
    assert!(listed["result"]["memories"][0].get("body").is_none());

    let searched = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":6,"method":"memory/search","params":{"scope":{"type":"profile"},"query":"ASH"}}),
    ).await;
    assert_eq!(searched["result"]["matches"][0]["memoryId"], "memory-rpc");
    assert!(
        searched["result"]["matches"][0]["excerpt"]
            .as_str()
            .unwrap()
            .contains("Ash")
    );

    let read = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":7,"method":"memory/read","params":{"scope":{"type":"profile"},"memoryId":"memory-rpc"}}),
    ).await;
    assert_eq!(read["result"]["body"], "Use Ash for Rust work.");

    let deleted = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":8,"method":"memory/delete","params":{
            "commandId":"memory-delete-rpc","scope":{"type":"profile"},"memoryId":"memory-rpc","expectedRevision":1
        }}),
    ).await;
    assert_eq!(deleted["result"]["disposition"], "committed");
    assert_eq!(notifications.drain().len(), 1);

    let removed = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":9,"method":"memory/read","params":{"scope":{"type":"profile"},"memoryId":"memory-rpc"}}),
    ).await;
    assert_eq!(removed["error"]["message"], "MemoryNotFound");
    let old_add = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":10,"method":"memory/add","params":add}),
    )
    .await;
    assert_eq!(old_add["error"]["message"], "MemoryNotFound");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn memory_policy_rpc_controls_actual_turn_context_and_citation_access() {
    let root = tempfile::tempdir().unwrap();
    let model = Arc::new(super::RecordingModel::default());
    let server = super::server_with_model(model.clone())
        .await
        .with_config_store(enabled_memories(root.path()))
        .with_local_memories(&root.path().join("state.sqlite"))
        .await
        .unwrap()
        .with_tool_service(
            Arc::new(ash_core::NoTools),
            Arc::new(super::ShellTestPolicy),
        );
    let mut host = server.product_host_connection();
    let (session, thread) = create(&server, &mut host).await;
    let add = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":10,"method":"memory/add","params":{
            "commandId":"add","memoryId":"preference","scope":{"type":"profile"},"title":"Rust choice","body":"Rust memory evidence: use the checked project conventions."
        }}),
    ).await;
    assert!(add.get("error").is_none(), "{add}");
    let start = async |host: &mut crate::ConnectionState, id: u64| {
        let sequence = server
            .threads()
            .read_thread(&ash_protocol::ThreadId::new(&thread).unwrap())
            .await
            .unwrap()
            .sequence;
        let started = call(
            &server,
            host,
            json!({"jsonrpc":"2.0","id":id,"method":"session/request","params":{
                "commandId":format!("turn-{id}"),"sessionId":session,"request":{"type":"startTurn","threadId":thread,
                    "expectedSequence":sequence,"input":[{"type":"text","text":"Work on Rust"}],"toolMode":"direct"}
            }}),
        ).await;
        assert!(started.get("error").is_none(), "{started}");
        super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
    };
    start(&mut host, 11).await;
    let text = |request: &ash_protocol::ModelRequest| serde_json::to_string(request).unwrap();
    assert!(!text(&model.requests()[0]).contains("Rust memory evidence"));
    let policy = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":12,"method":"memory/policy/read","params":{"scope":{"type":"profile"}}}),
    ).await;
    assert_eq!(policy["result"]["automaticRead"], "disabled");
    let policy_request_id = std::cell::Cell::new(100_u64);
    let update = async |host: &mut crate::ConnectionState,
                        command: &str,
                        revision: u64,
                        mode: &str| {
        let id = policy_request_id.get();
        policy_request_id.set(id + 1);
        call(
            &server,
            host,
            json!({"jsonrpc":"2.0","id":id,"method":"memory/policy/update","params":{"commandId":command,"scope":{"type":"profile"},"expectedRevision":revision,"automaticRead":mode,"modelWrite":"disabled"}}),
        ).await
    };
    let enabled = update(&mut host, "enable", 0, "firstInvocation").await;
    assert_eq!(enabled["result"]["policy"]["revision"], 1, "{enabled}");
    start(&mut host, 14).await;
    let requests = model.requests();
    assert!(text(&requests[1]).contains("Rust memory evidence"));
    assert!(
        !requests[1]
            .instructions
            .as_deref()
            .unwrap_or_default()
            .contains("Rust memory evidence")
    );
    let search = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":15,"method":"memory/search","params":{"scope":{"type":"profile"},"query":"Rust"}}),
    ).await;
    let citation = search["result"]["matches"][0]["citation"].clone();
    let read = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":16,"method":"memory/citation/read","params":{"citation":citation.clone()}}),
    ).await;
    assert_eq!(
        read["result"]["body"],
        search["result"]["matches"][0]["excerpt"]
    );
    let mut regular = server.connection();
    initialize(&server, &mut regular).await;
    for (index, (method, params)) in [
        ("memory/citation/read", json!({"citation":citation})),
        ("memory/policy/read", json!({"scope":{"type":"profile"}})),
        (
            "memory/policy/update",
            json!({"commandId":"unauthorized","scope":{"type":"profile"},"expectedRevision":1,"automaticRead":"disabled","modelWrite":"disabled"}),
        ),
    ].into_iter().enumerate() {
        let denied = call(
            &server,
            &mut regular,
            json!({"jsonrpc":"2.0","id":17 + index,"method":method,"params":params}),
        ).await;
        assert_eq!(denied["error"]["message"], "PermissionRequired", "{denied}");
    }
    assert_eq!(
        update(&mut host, "disable", 1, "disabled").await["result"]["policy"]["revision"],
        2
    );
    start(&mut host, 18).await;
    assert!(!text(&model.requests()[2]).contains("Rust memory evidence"));
    assert_eq!(
        update(&mut host, "enable", 0, "firstInvocation").await["result"]["disposition"],
        "replayed"
    );
    start(&mut host, 19).await;
    assert!(!text(&model.requests()[3]).contains("Rust memory evidence"));
    assert_eq!(
        update(&mut host, "reenable", 2, "firstInvocation").await["result"]["policy"]["revision"],
        3
    );
    start(&mut host, 20).await;
    assert!(text(&model.requests()[4]).contains("Rust memory evidence"));
    let deleted = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":21,"method":"memory/delete","params":{
            "commandId":"delete","scope":{"type":"profile"},"memoryId":"preference","expectedRevision":1
        }}),
    ).await;
    assert_eq!(deleted["result"]["disposition"], "committed", "{deleted}");
    start(&mut host, 22).await;
    assert!(!text(&model.requests()[5]).contains("Rust memory evidence"));
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(&thread).unwrap())
        .await
        .unwrap();
    assert!(!format!("{:?}", snapshot.items).contains("Rust memory evidence"));
}

struct MemoryToolModel {
    reference: String,
    requests: std::sync::Mutex<Vec<ash_protocol::ModelRequest>>,
}

impl core_api::ModelService for MemoryToolModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a ash_async_utils::CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let mut requests = self.requests.lock().unwrap();
            let step = requests.len();
            requests.push(request.clone());
            let output = match step {
                0 => ash_protocol::ResponseItem::ToolCall(ash_protocol::ToolCall {
                    id: ash_protocol::ToolCallId::new("search-memory").unwrap(),
                    name: ash_protocol::ToolName::new("memories-search").unwrap(),
                    arguments: json!({"query":"Rust"}),
                }),
                1 => ash_protocol::ResponseItem::ToolCall(ash_protocol::ToolCall {
                    id: ash_protocol::ToolCallId::new("read-memory").unwrap(),
                    name: ash_protocol::ToolName::new("memories-read").unwrap(),
                    arguments: json!({"reference":self.reference}),
                }),
                _ => ash_protocol::ResponseItem::Text("done".into()),
            };
            Ok(ash_protocol::ModelResponse {
                output: vec![output],
                usage: None,
                billing: None,
                stop_reason: if step < 2 {
                    ash_protocol::StopReason::ToolUse
                } else {
                    ash_protocol::StopReason::Completed
                },
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn memory_extension_tools_execute_in_turns_and_survive_host_composition_order() {
    for (memories_first, enabled) in [(true, true), (false, true), (true, false), (false, false)] {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.sqlite");
        let skills = root.path().join("skills");
        std::fs::create_dir(&skills).unwrap();
        let body = "Rust persisted decision";
        let citation = memories::MemoryCitation {
            namespace: memories::MemoryNamespace::Code,
            memory_id: memories::MemoryId::new("decision").unwrap(),
            scope: memories::MemoryScope::Profile,
            revision: 1,
            start_byte: 0,
            end_byte: body.len() as u32,
        };
        let model = Arc::new(MemoryToolModel {
            reference: citation.reference().unwrap(),
            requests: std::sync::Mutex::new(Vec::new()),
        });
        let mut server = super::server_with_model(model.clone()).await;
        if memories_first {
            server = server.with_local_memories(&path).await.unwrap();
        }
        server = server.with_config_store(enabled_memories(root.path()));
        server = server
            .with_skill_runtime(
                ash_skills_extension::BuiltInSkillSource::Root(skills),
                Arc::new(super::EmptySkillConfig),
                None,
            )
            .unwrap();
        if !memories_first {
            server = server.with_local_memories(&path).await.unwrap();
        }
        // Installing Projects after Memories must replace both the context contributor and tools.
        let server = server.with_local_projects(&path).await.unwrap();
        if !enabled {
            let config = server.config.as_ref().unwrap();
            config
                .apply(ash_config::ConfigCommandRequest {
                    command_id: ash_protocol::CommandId::new("disable-memories").unwrap(),
                    expected_revision: config.read_snapshot().unwrap().revision,
                    command: ash_config::UserConfigCommand::UpdatePreferences(
                        ash_config::PreferencesUpdate {
                            features: ash_protocol::Patch::Value(
                                [(features::Feature::Memories, false)].into_iter().collect(),
                            ),
                            ..Default::default()
                        },
                    ),
                })
                .unwrap();
        }
        let mut host = server.product_host_connection();
        let (session, thread) = create(&server, &mut host).await;
        let added = call(
            &server,
            &mut host,
            json!({"jsonrpc":"2.0","id":10,"method":"memory/add","params":{
                "commandId":"add","memoryId":"decision","scope":{"type":"profile"},"title":"Rust","body":body
            }}),
        ).await;
        assert!(added.get("error").is_none(), "{added}");
        let policy_result = call(
            &server,
            &mut host,
            json!({"jsonrpc":"2.0","id":11,"method":"memory/policy/update","params":{
                "commandId":"enable","scope":{"type":"profile"},"expectedRevision":0,"automaticRead":"firstInvocation","modelWrite":"disabled"
            }}),
        ).await;
        assert!(policy_result.get("error").is_none(), "{policy_result}");
        let sequence = server
            .threads()
            .read_thread(&ash_protocol::ThreadId::new(&thread).unwrap())
            .await
            .unwrap()
            .sequence;
        let started = call(
            &server,
            &mut host,
            json!({"jsonrpc":"2.0","id":12,"method":"session/request","params":{
                "commandId":"turn","sessionId":session,"request":{"type":"startTurn","threadId":thread,
                "expectedSequence":sequence,"input":[{"type":"text","text":"Rust"}],"toolMode":"direct"}
            }}),
        ).await;
        assert!(started.get("error").is_none(), "{started}");
        super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
        let requests = model.requests.lock().unwrap();
        assert_eq!(requests.len(), 3);
        let first = serde_json::to_string(&requests[0]).unwrap();
        for name in ["memories-search", "memories-read", "skills-read"] {
            assert!(first.contains(name), "missing {name}");
        }
        assert_eq!(first.contains("context_evidence"), enabled);
        assert!(
            !requests[0]
                .instructions
                .as_deref()
                .unwrap_or_default()
                .contains(body)
        );
        let second = serde_json::to_string(&requests[1]).unwrap();
        let third = serde_json::to_string(&requests[2]).unwrap();
        assert!(!second.contains("context_evidence"));
        assert_eq!(second.contains(&citation.reference().unwrap()), enabled);
        assert_eq!(third.contains(body), enabled);
        let snapshot = server
            .threads()
            .read_thread(&ash_protocol::ThreadId::new(&thread).unwrap())
            .await
            .unwrap();
        let completed = snapshot
            .items
            .iter()
            .filter_map(|item| match item {
                ash_protocol::ThreadItem::ToolResult { text, is_error, .. } => {
                    Some((text, is_error))
                }
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(completed.len(), 2);
        if enabled {
            assert!(
                completed
                    .iter()
                    .all(|(text, is_error)| !**is_error && text.contains(body))
            );
        } else {
            assert!(completed.iter().all(|(text, _)| !text.contains(body)));
            assert!(*completed[1].1);
        }
    }
}

struct CodeMemoryModel {
    reference: String,
    calls: std::sync::atomic::AtomicUsize,
}
impl core_api::ModelService for CodeMemoryModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        _: &'a ash_protocol::ModelRequest,
        _: &'a ash_async_utils::CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let first = self
                .calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                == 0;
            Ok(ash_protocol::ModelResponse {
                output: vec![if first {
                    ash_protocol::ResponseItem::ToolCall(ash_protocol::ToolCall {
                        id: ash_protocol::ToolCallId::new("memory-exec").unwrap(),
                        name: ash_protocol::ToolName::new("exec").unwrap(),
                        arguments: json!({"source":format!("text(await tools.memories__scopes({{}})); text(await tools.memories__save({{scope:'profile',title:'Code Mode choice',body:'Rust Code Mode saved fact',expected_revision:0}})); text(await tools.memories__search({{query:'Rust'}})); text(await tools.memories__read({{reference:{}}}));", serde_json::to_string(&self.reference).unwrap())}),
                    })
                } else {
                    ash_protocol::ResponseItem::Text("done".into())
                }],
                usage: None,
                billing: None,
                stop_reason: if first {
                    ash_protocol::StopReason::ToolUse
                } else {
                    ash_protocol::StopReason::Completed
                },
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn memories_code_mode_calls_share_identity_policy_and_durable_results() {
    for enabled in [true, false] {
        let root = tempfile::tempdir().unwrap();
        let citation = memories::MemoryCitation {
            namespace: memories::MemoryNamespace::Code,
            memory_id: memories::MemoryId::new("seed").unwrap(),
            scope: memories::MemoryScope::Profile,
            revision: 1,
            start_byte: 0,
            end_byte: 9,
        };
        let server = super::server_with_model(Arc::new(CodeMemoryModel {
            reference: citation.reference().unwrap(),
            calls: Default::default(),
        }))
        .await
        .with_config_store(enabled_memories(root.path()))
        .with_local_memories(&root.path().join("state.sqlite"))
        .await
        .unwrap();
        let mut host = server.product_host_connection();
        let (session, thread) = create(&server, &mut host).await;
        for (id, method, params) in [
            (
                10,
                "memory/add",
                json!({"commandId":"add","memoryId":"seed","scope":{"type":"profile"},"title":"Seed","body":"Rust seed"}),
            ),
            (
                11,
                "memory/policy/update",
                json!({"commandId":"consent","scope":{"type":"profile"},"expectedRevision":0,"automaticRead":"firstInvocation","modelWrite":"enabled"}),
            ),
        ] {
            let result = call(
                &server,
                &mut host,
                json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
            )
            .await;
            assert!(result.get("error").is_none(), "{result}");
        }
        if !enabled {
            let config = server.config.as_ref().unwrap();
            config
                .apply(ash_config::ConfigCommandRequest {
                    command_id: ash_protocol::CommandId::new("disable-memories").unwrap(),
                    expected_revision: config.read_snapshot().unwrap().revision,
                    command: ash_config::UserConfigCommand::UpdatePreferences(
                        ash_config::PreferencesUpdate {
                            features: ash_protocol::Patch::Value(
                                [(features::Feature::Memories, false)].into_iter().collect(),
                            ),
                            ..Default::default()
                        },
                    ),
                })
                .unwrap();
        }
        let sequence = server
            .threads()
            .read_thread(&ash_protocol::ThreadId::new(&thread).unwrap())
            .await
            .unwrap()
            .sequence;
        let started = call(
            &server,
            &mut host,
            json!({"jsonrpc":"2.0","id":12,"method":"session/request","params":{"commandId":"turn","sessionId":session,"request":{"type":"startTurn","threadId":thread,"expectedSequence":sequence,"input":[{"type":"text","text":"Rust"}],"toolMode":"codeModeOnly"}}}),
        ).await;
        assert!(started.get("error").is_none(), "{started}");
        let deadline = Instant::now() + Duration::from_secs(20);
        let snapshot = loop {
            let snapshot = server
                .threads()
                .read_thread(&ash_protocol::ThreadId::new(&thread).unwrap())
                .await
                .unwrap();
            if snapshot.turns.last().is_some_and(|turn| {
                matches!(
                    turn.status,
                    ash_protocol::TurnStatus::Completed
                        | ash_protocol::TurnStatus::Failed
                        | ash_protocol::TurnStatus::Interrupted
                )
            }) {
                break snapshot;
            }
            assert!(Instant::now() < deadline, "Code Mode memory Turn timed out");
            std::thread::sleep(Duration::from_millis(5));
        };
        assert_eq!(
            snapshot.turns.last().unwrap().status,
            ash_protocol::TurnStatus::Completed,
            "{:?}",
            snapshot.turns.last().unwrap().failure
        );
        let nested = snapshot
            .items
            .iter()
            .filter_map(|item| match item {
                ash_protocol::ThreadItem::ToolCall {
                    name,
                    binding: Some(binding),
                    ..
                } if matches!(
                    binding.caller,
                    ash_protocol::ToolCallCaller::CodeMode { .. }
                ) =>
                {
                    Some(name.as_str())
                }
                _ => None,
            })
            .collect::<Vec<_>>();
        if enabled {
            assert_eq!(
                nested,
                [
                    "memories-scopes",
                    "memories-save",
                    "memories-search",
                    "memories-read"
                ],
                "{:?}",
                snapshot.items
            );
            assert!(!snapshot.items.iter().any(|item| matches!(
                item,
                ash_protocol::ThreadItem::ToolResult { is_error: true, .. }
            )));
        }
        let found = call(
            &server,
            &mut host,
            json!({"jsonrpc":"2.0","id":13,"method":"memory/search","params":{"scope":{"type":"profile"},"query":"Code Mode saved"}}),
        ).await;
        if enabled {
            assert_eq!(
                found["result"]["matches"][0]["source"]["model"]["threadId"],
                thread
            );
        } else {
            assert_eq!(found["result"]["matches"], json!([]));
            assert!(snapshot.items.iter().any(|item| matches!(
                item,
                ash_protocol::ThreadItem::ToolResult { is_error: true, .. }
            )));
        }
    }
}

fn capability_note() -> String {
    format!("{}verified durable finding", "中文🌱".repeat(400))
}

struct CapabilityModel {
    requests: std::sync::Mutex<Vec<ash_protocol::ModelRequest>>,
}
impl core_api::ModelService for CapabilityModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        _: &'a ash_async_utils::CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let mut requests = self.requests.lock().unwrap();
            let step = requests.len();
            requests.push(request.clone());
            let operation = match step {
                0 => Some((
                    "notes_write",
                    json!({"path":"progress","body":capability_note(),"expected_revision":0}),
                )),
                1 => Some(("notes_read", json!({"path":"progress","offset":0}))),
                2 => Some((
                    "history_search",
                    json!({"query":"verified durable finding","offset":0}),
                )),
                3 => Some(("sleep", json!({"duration_ms":0}))),
                4 => {
                    let serialized = serde_json::to_string(request).unwrap();
                    let suffix = serialized
                        .split_once("attachment:")
                        .expect("attached images have a model-visible reference")
                        .1;
                    let id = suffix
                        .split(|c: char| c.is_whitespace() || matches!(c, '"' | '\\' | '<' | ','))
                        .next()
                        .unwrap();
                    Some((
                        "imagegen",
                        json!({"prompt":"one pixel","reference_images":[format!("attachment:{id}")]}),
                    ))
                }
                5 => {
                    let path = request
                        .input
                        .iter()
                        .rev()
                        .find_map(|item| match item {
                            ash_protocol::InputItem::ToolResult(result)
                                if result.name.as_str() == "imagegen" =>
                            {
                                result.content.iter().find_map(|part| match part {
                                    ash_protocol::ContentPart::Text(text) => {
                                        serde_json::from_str::<serde_json::Value>(text)
                                            .ok()
                                            .and_then(|value| {
                                                value["saved_path"].as_str().map(str::to_owned)
                                            })
                                    }
                                    _ => None,
                                })
                            }
                            _ => None,
                        })
                        .expect("generation returns its artifact path");
                    Some((
                        "imagegen",
                        json!({"prompt":"edit that pixel","reference_images":[path]}),
                    ))
                }
                6 => Some((
                    "board_write",
                    json!({"action":"create_channel","channel":"findings"}),
                )),
                7 => Some((
                    "board_write",
                    json!({"action":"post","channel":"findings","text":"verified shared finding"}),
                )),
                8 => Some((
                    "board_read",
                    json!({"action":"posts","query":"shared finding"}),
                )),
                9 => Some((
                    "notes_search",
                    json!({"query":"verified durable finding","offset":0}),
                )),
                10 => Some(("notes_list", json!({"offset":0}))),
                _ => None,
            };
            let stop_reason = if operation.is_some() {
                ash_protocol::StopReason::ToolUse
            } else {
                ash_protocol::StopReason::Completed
            };
            let output = operation
                .map(|(name, arguments)| {
                    ash_protocol::ResponseItem::ToolCall(ash_protocol::ToolCall {
                        // A valid call ID can exceed the extension item's 128-byte limit.
                        id: ash_protocol::ToolCallId::new(if step == 4 {
                            "i".repeat(129)
                        } else {
                            format!("capability-{step}")
                        })
                        .unwrap(),
                        name: ash_protocol::ToolName::new(name).unwrap(),
                        arguments,
                    })
                })
                .unwrap_or_else(|| ash_protocol::ResponseItem::Text("done".into()));
            Ok(ash_protocol::ModelResponse {
                output: vec![output],
                usage: None,
                billing: None,
                stop_reason,
            })
        })
    }
}
struct ImageService {
    requests: std::sync::Mutex<Vec<image_generation::ImageGenerationRequest>>,
}
#[async_trait::async_trait]
impl image_generation::ImageGenerationBackend for ImageService {
    fn service_name(&self) -> &str {
        "test images"
    }
    fn network_scopes(&self) -> Vec<String> {
        vec!["images.example.test".into()]
    }
    fn credential_reference(&self) -> Option<String> {
        Some("test-image-credential".into())
    }
    async fn generate(
        &self,
        request: &image_generation::ImageGenerationRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<image_generation::GeneratedImage, String> {
        use base64::Engine;
        self.requests.lock().unwrap().push(request.clone());
        let image = image::RgbaImage::from_pixel(1, 1, image::Rgba([10, 20, 30, 255]));
        let mut bytes = std::io::Cursor::new(Vec::new());
        image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        Ok(image_generation::GeneratedImage {
            mime_type: "image/png".into(),
            base64: base64::engine::general_purpose::STANDARD.encode(bytes.into_inner()),
            revised_prompt: request.prompt.clone(),
        })
    }
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_capabilities_execute_through_rpc_and_image_approval_before_publishing_results() {
    let root = tempfile::tempdir().unwrap();
    let database = root.path().join("state.sqlite3");
    let notes = Arc::new(history_notes::NotesStore::open(&database).await.unwrap());
    let model = Arc::new(CapabilityModel {
        requests: Default::default(),
    });
    let images = Arc::new(ImageService {
        requests: Default::default(),
    });
    let http: Arc<dyn ash_http_client::HttpClient> =
        Arc::new(ash_http_client::ReqwestHttpClient::with_config(Default::default()).unwrap());
    let message_board = agent_message_board_host::MessageBoardStorage::new(Some(database.clone()))
        .open(&ash_config::MessageBoardConfig::Local, &http)
        .await
        .unwrap();
    let server = super::server_with_model(model.clone())
        .await
        .with_agent_capabilities(
            crate::TEST_ADAPTERS.install_item_tools,
            notes.clone(),
            message_board,
            Some(images.clone()),
            &root.path().join("images"),
            Arc::new(git_attribution::GitAttributionPolicy::Enabled {
                co_author: "Agent <agent@example.test>".into(),
                pull_request_notice: "Assisted by Agent".into(),
            }),
        )
        .unwrap()
        .with_local_projects(&database)
        .await
        .unwrap()
        .with_config_store(enabled_memories(root.path()))
        .with_local_memories(&database)
        .await
        .unwrap();
    let mut host = server.product_host_connection();
    super::initialize_with_capabilities(
        &server,
        &mut host,
        json!({"agentInteractions":{"version":1,"kinds":["approval"]}}),
    )
    .await;
    let session =
        create_session(&server, &mut host, 2, "session").await["result"]["session"]["sessionId"]
            .as_str()
            .unwrap()
            .to_string();
    let thread =
        create_thread(&server, &mut host, 3, "thread", &session, 0).await["result"]["value"]["threadId"]
            .as_str()
            .unwrap()
            .to_string();
    let subscribed = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":19,"method":"session/thread/subscribe","params":{"sessionId":session,"threadId":thread,"afterSequence":0}}),
    ).await;
    assert!(subscribed.get("error").is_none(), "{subscribed}");
    let id = ash_protocol::ThreadId::new(&thread).unwrap();
    let sequence = server.threads().read_thread(&id).await.unwrap().sequence;
    use base64::Engine;
    let pixel = image::RgbaImage::from_pixel(1, 1, image::Rgba([10, 20, 30, 255]));
    let mut upload = std::io::Cursor::new(Vec::new());
    pixel
        .write_to(&mut upload, image::ImageFormat::Png)
        .unwrap();
    let image_url = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(upload.into_inner())
    );
    let started = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":20,"method":"session/request","params":{"commandId":"capabilities","sessionId":session,"request":{"type":"startTurn","threadId":thread,"expectedSequence":sequence,"input":[{"type":"text","text":"Record a finding and generate then edit an image."},{"type":"image","url":image_url}],"toolMode":"direct"}}}),
    ).await;
    assert!(started.get("error").is_none(), "{started}");
    for attempt in 0..2 {
        super::wait_for_latest_turn(
            &server,
            &thread,
            ash_protocol::TurnStatus::WaitingForApproval,
        )
        .await;
        let deadline = Instant::now() + Duration::from_secs(2);
        loop {
            let received = server.drain_notifications(&mut host).iter().any(|message| {
                let notification: serde_json::Value = serde_json::from_str(message).unwrap();
                notification["method"] == "agent/request"
            });
            if received {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "approval request was not delivered"
            );
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(images.requests.lock().unwrap().len(), attempt);
        let snapshot = server.threads().read_thread(&id).await.unwrap();
        let turn = snapshot.turns.last().unwrap();
        let interaction = turn.pending_interaction.as_ref().unwrap();
        let serialized = serde_json::to_string(&interaction.request).unwrap();
        assert!(serialized.contains("images.example.test"));
        assert!(serialized.contains("test-image-credential"));
        let response = call(
            &server,
            &mut host,
            json!({"jsonrpc":"2.0","id":30+attempt,"method":"session/request","params":{"commandId":format!("approve-image-{attempt}"),"sessionId":session,"request":{"type":"resolveInteraction","threadId":thread,"turnId":turn.turn_id,"expectedSequence":snapshot.sequence,"requestId":interaction.request_id,"response":{"type":"approval","response":{"decision":"approveOnce"}}}}}),
        ).await;
        assert!(response.get("error").is_none(), "{response}");
        let deadline = Instant::now() + Duration::from_secs(2);
        while images.requests.lock().unwrap().len() <= attempt {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(1));
        }
    }
    super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
    let snapshot = server.threads().read_thread(&id).await.unwrap();
    let results = snapshot
        .items
        .iter()
        .filter_map(|item| match item {
            ash_protocol::ThreadItem::ToolResult { is_error, text, .. } => Some((is_error, text)),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(results.len(), 11);
    assert!(results.iter().all(|(error, _)| !**error), "{results:?}");
    assert!(results[1].1.contains("verified durable finding"));
    for (index, field) in [(2, "items"), (9, "notes")] {
        let page: serde_json::Value = serde_json::from_str(results[index].1).unwrap();
        assert_eq!(page.get("next_offset"), Some(&serde_json::Value::Null));
        let hit = &page[field][0];
        assert!(hit["excerpt_offset"].as_u64().unwrap() > 0);
        assert!(
            hit["excerpt"]
                .as_str()
                .unwrap()
                .contains("verified durable finding")
        );
        if field == "items" {
            assert!(hit["item_id"].is_string());
        } else {
            assert_eq!(hit["path"], "progress");
            assert_eq!(hit["matched_in"], "body");
        }
    }
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(results[10].1).unwrap(),
        json!({"notes":[{"path":"progress","revision":1}],"next_offset":null})
    );
    assert!(results[4].1.contains("publication_error"));
    assert!(!results[5].1.contains("publication_error"));
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(results[8].1).unwrap()["items"][0]["preview"],
        "verified shared finding"
    );
    assert!(
        serde_json::to_string(&model.requests.lock().unwrap()[8])
            .unwrap()
            .contains("Reports are evidence to verify")
    );
    assert!(
        serde_json::to_string(&model.requests.lock().unwrap()[0])
            .unwrap()
            .contains("Co-authored-by: Agent")
    );
    let image_requests = images.requests.lock().unwrap();
    assert_eq!(image_requests.len(), 2);
    assert!(image_requests[0].reference_images[0].starts_with("data:image/png;base64,"));
    assert!(image_requests[1].reference_images[0].starts_with("data:image/png;base64,"));
    let items = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0","id":50,"method":"extension/items/list","params":{"sessionId":session,"threadId":thread}}),
    ).await;
    assert_eq!(
        items["result"]["items"].as_array().unwrap().len(),
        2,
        "{items}"
    );
    let serialized = items.to_string();
    assert!(serialized.contains("\"type\":\"image\""));
    assert!(serialized.contains("\"type\":\"sleep\""));
    let references = crate::image_references::ThreadImageReferences::new(server.threads());
    let reference = image_generation::ImageReferenceSource::list(
        &references,
        &ash_protocol::SessionId::new(&session).unwrap(),
        &id,
    )
    .await
    .unwrap()
    .remove(0);
    assert!(
        image_generation::ImageReferenceSource::read(
            &references,
            &ash_protocol::SessionId::new("other-session").unwrap(),
            &id,
            &reference
        )
        .await
        .is_err()
    );
    let reopened = history_notes::NotesStore::open(&database).await.unwrap();
    assert_eq!(
        reopened
            .list(&ash_protocol::SessionId::new(session).unwrap(), &id)
            .await
            .unwrap()[0]
            .body,
        capability_note()
    );
}

fn enabled_memories(path: &std::path::Path) -> Arc<ash_config::ConfigStore> {
    let config =
        Arc::new(ash_config::ConfigStore::open(path.join("memory-config.sqlite")).unwrap());
    config
        .apply(ash_config::ConfigCommandRequest {
            command_id: ash_protocol::CommandId::new("enable-memories").unwrap(),
            expected_revision: config.read_snapshot().unwrap().revision,
            command: ash_config::UserConfigCommand::UpdatePreferences(
                ash_config::PreferencesUpdate {
                    features: ash_protocol::Patch::Value(
                        [(features::Feature::Memories, true)].into_iter().collect(),
                    ),
                    ..Default::default()
                },
            ),
        })
        .unwrap();
    config
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queue_steering_rejects_a_different_approach_without_changing_the_active_turn() {
    let root = tempfile::tempdir().unwrap();
    let (server, _) = queued_server(root.path()).await;
    let mut connection = server.connection();
    let (session, thread) = create(&server, &mut connection).await;
    let thread_id = ash_protocol::ThreadId::new(&thread).unwrap();
    let turn = server
        .threads()
        .start_turn(
            &thread_id,
            ash_core::StartTurnRequest {
                context_policy: Default::default(),
                command_id: ash_protocol::CommandId::new("active-plan").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Any,
                model: None,
                reasoning_effort: None,
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS
                    .freeze()
                    .with_task_instructions(&task_command_templates::instructions(
                        ash_protocol::TaskExecution::Plan,
                    ))
                    .with_task_command(Some(ash_protocol::TaskExecution::Plan)),
                policy_revision: "queue-test".into(),
                activated_skills: Vec::new(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                input: vec![ash_protocol::UserInput::Text {
                    text: "plan the change".into(),
                }],
            },
        )
        .await
        .unwrap();
    let queued = enqueue(&server, &mut connection, &session, &thread).await;
    let edited = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":5, "method":"queue/edit", "params":{
                "sessionId":session, "threadId":thread, "commandId":queued.request.command_id,
                "expectedRevision":queued.revision, "action":{"type":"send", "turnId":turn.turn_id}
            }
        }),
    )
    .await;
    let message: queue::QueuedMessage =
        serde_json::from_value(edited["result"].clone()).expect(&edited.to_string());
    assert!(
        matches!(server.deliver_queued_message(&message).await.unwrap(),
        queue::Delivery::Rejected(reason) if reason == "steerModeMismatch")
    );
    let snapshot = server.threads().read_thread(&thread_id).await.unwrap();
    assert_eq!(snapshot.turns.len(), 1);
    assert_eq!(
        snapshot.turns[0].execution_approach(),
        ash_protocol::TaskExecution::Plan
    );
    assert!(
        !snapshot
            .commands
            .iter()
            .any(|command| command.receipt.command_id == message.request.command_id)
    );
    server
        .threads()
        .steer_turn(
            &thread_id,
            core_api::SteerTurnRequest {
                command_id: message.request.command_id.clone(),
                expected_sequence: core_api::SequenceExpectation::Any,
                turn_id: turn.turn_id,
                input: message.request.input.clone(),
            },
        )
        .await
        .unwrap();
    assert!(
        matches!(server.deliver_queued_message(&message).await.unwrap(),
        queue::Delivery::Rejected(reason) if reason == "steerModeMismatch"),
        "an existing Steer receipt must not let a queued task bypass the active approach"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queued_task_command_recovers_its_frozen_approach() {
    let root = tempfile::tempdir().unwrap();
    let (server, _) = queued_server(root.path()).await;
    let mut connection = server.connection();
    let (session, thread) = create(&server, &mut connection).await;
    let response = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":4,"method":"queue/enqueue","params":{
            "commandId":"queued-task-command","sessionId":session,"threadId":thread,
            "input":[{"type":"text","text":"/swarm Inspect build prerequisites"}]
        }}),
    )
    .await;
    let accepted: queue::QueuedMessage =
        serde_json::from_value(response["result"].clone()).expect(&response.to_string());
    assert_eq!(
        accepted.request.task_command,
        Some(ash_protocol::TaskExecution::Swarm)
    );
    let mut invalid = response["result"].clone();
    invalid["request"]["unknownField"] = true.into();
    assert!(serde_json::from_value::<queue::QueuedMessage>(invalid).is_err());
    let mut queued = accepted.clone();
    for (index, (interpretation, text, command)) in [
        ("literal", "/init", None),
        (
            "product",
            "/swarm Inspect build prerequisites",
            Some(ash_protocol::TaskExecution::Swarm),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let paused = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":5 + 2 * index,"method":"queue/edit","params":{
                "commandId":queued.request.command_id,"sessionId":session,"threadId":thread,
                "expectedRevision":queued.revision,"action":{"type":"pause"}
            }}),
        )
        .await;
        assert!(paused["result"]["revision"].is_number(), "{paused}");
        let edited = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":6 + 2 * index,"method":"queue/edit","params":{
                "commandId":queued.request.command_id,"sessionId":session,"threadId":thread,
                "expectedRevision":paused["result"]["revision"],"commandInterpretation":interpretation,
                "action":{"type":"replaceTextWithDelivery","text":text,"delivery":{"type":"queued"}}
            }}),
        ).await;
        queued = serde_json::from_value(edited["result"].clone()).expect(&edited.to_string());
        assert_eq!(queued.request.task_command, command);
        assert_eq!(
            queued.request.command_interpretation.is_product(),
            interpretation == "product"
        );
    }
    let store = queue::QueueStore::open(&root.path().join("state.sqlite"))
        .await
        .unwrap();
    let message = store
        .get(&queued.request.command_id)
        .await
        .unwrap()
        .unwrap();
    let queue::Delivery::Started(turn_id) = server.deliver_queued_message(&message).await.unwrap()
    else {
        panic!("queued task command did not start")
    };
    super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
    let snapshot = server
        .threads()
        .read_thread(&message.request.thread_id)
        .await
        .unwrap();
    let turn = snapshot
        .turns
        .iter()
        .find(|turn| turn.turn_id == turn_id)
        .unwrap();
    assert_eq!(
        turn.execution_approach(),
        ash_protocol::TaskExecution::Swarm
    );
    assert!(matches!(
        server.deliver_queued_message(&message).await.unwrap(),
        queue::Delivery::Started(id) if id == turn_id
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn production_skill_metrics_reach_diagnostics_rpc_and_reviewed_feedback() {
    struct Config;
    impl ash_skills_extension::SkillConfigSnapshotProvider for Config {
        fn snapshot(&self) -> Result<ash_config::SkillsConfig, String> {
            Ok(Default::default())
        }
    }
    struct Events;
    impl ash_skills_extension::SkillRuntimeEventSink for Events {
        fn skills_changed(&self, _: u64) {}
    }
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("metric-skill")).unwrap();
    std::fs::write(
        root.path().join("metric-skill/SKILL.md"),
        "---\nname: metric-skill\ndescription: private description\n---\nprivate instructions\n",
    )
    .unwrap();
    let diagnostics = diagnostics::Diagnostics::default();
    let runtime = ash_skills_extension::SkillRuntime::new(
        ash_skills_extension::BuiltInSkillSource::Root(root.path().to_owned()),
        Arc::new(Config),
        Arc::new(Events),
    )
    .unwrap();
    runtime.bind_metrics(diagnostics.metrics());
    let selected = ash_protocol::SkillRef::follow_latest(ash_protocol::SkillId::new(
        ash_protocol::SkillSourceId::new("builtin:skill-source:ash-release").unwrap(),
        ash_protocol::SkillName::new("metric-skill").unwrap(),
    ));
    runtime.activate_explicit(&selected).unwrap();
    let server = server().await.with_telemetry(
        diagnostics.clone(),
        ash_otel::Telemetry::new(diagnostics),
        Arc::new(analytics::Analytics::default()),
    );
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let snapshot = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":2, "method":"diagnostics/read", "params":{}}),
    )
    .await;
    let metrics = snapshot["result"]["metrics"]
        .as_array()
        .expect("typed metric snapshot");
    assert!(metrics.iter().any(|s| s["name"] == "ash.skill.activation"
        && s["count"] == 1
        && s["tags"]["skill"] == "metric-skill"));
    let prepared = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":3, "method":"feedback/prepare", "params":{"endpoint":"https://feedback.example.test/submit"}}),
    ).await;
    let content = prepared["result"]["content"].as_str().unwrap();
    let feedback: serde_json::Value = serde_json::from_str(content).unwrap();
    assert_eq!(feedback["metrics"], snapshot["result"]["metrics"]);
    assert!(!content.contains("private"));
    assert!(!content.contains(root.path().to_str().unwrap()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn literal_queued_messages_never_enter_code_commands_after_reopen() {
    for text in ["/init", "/team add offline search", "/team status"] {
        let root = tempfile::tempdir().unwrap();
        let (server, _) = queued_server(root.path()).await;
        let mut connection = server.connection();
        let (session, thread) = create(&server, &mut connection).await;
        let response = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":4, "method":"queue/enqueue", "params": {
                "commandId":"literal-queue", "sessionId":session, "threadId":thread,
                "commandInterpretation":"literal", "approvalMode":"manual",
                "input":[{"type":"text", "text":text}]
            }}),
        )
        .await;
        let accepted: queue::QueuedMessage =
            serde_json::from_value(response["result"].clone()).expect(&response.to_string());
        let store = queue::QueueStore::open(&root.path().join("state.sqlite"))
            .await
            .unwrap();
        let message = store
            .get(&accepted.request.command_id)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            message.request.command_interpretation,
            ash_protocol::CommandInterpretation::Literal
        );
        assert_eq!(
            message.request.input,
            vec![ash_protocol::UserInput::Text { text: text.into() }]
        );
        let queue::Delivery::Started(turn_id) =
            server.deliver_queued_message(&message).await.unwrap()
        else {
            panic!("literal queue did not start")
        };
        super::wait_for_latest_turn(&server, &thread, ash_protocol::TurnStatus::Completed).await;
        let snapshot = server
            .threads()
            .read_thread(&message.request.thread_id)
            .await
            .unwrap();
        let turn = snapshot
            .turns
            .iter()
            .find(|turn| turn.turn_id == turn_id)
            .unwrap();
        assert_eq!(turn.kind, ash_protocol::TurnKind::Coding);
        assert_ne!(
            turn.instructions.as_ref().unwrap().id(),
            "instructions/init"
        );
    }
}

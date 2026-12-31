use super::call;
use super::initialize;
use super::server;
use ash_automation::AutomationStore;
use ash_protocol::AutomationRun;
use ash_protocol::AutomationRunStatus;
use ash_protocol::AutomationSession;
use core_api::AgentRuntime;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;

async fn create_run(
    store: &AutomationStore,
    directory: &std::path::Path,
    session: AutomationSession,
) -> AutomationRun {
    let now = ash_automation::now().unwrap();
    let request: ash_automation::AutomationWrite = serde_json::from_value(json!({
        "command_id":"create", "id":"test", "expected_revision":0, "status":"paused",
        "definition":{"title":"Test", "prompt":"Say hello", "directory":directory,
            "session":session, "schedule":{"type":"interval", "anchor":0, "minutes":60}}
    }))
    .unwrap();
    store.write(&request, now).await.unwrap();
    store.run_now("test", "manual", now).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_run_reads_return_current_state_and_reject_missing_or_invalid_ids() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = server().await.with_automation_store(Arc::clone(&store));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let mut run = create_run(&store, dir.path(), AutomationSession::New).await;
    for (request_id, status) in [
        (2, AutomationRunStatus::Pending),
        (3, AutomationRunStatus::Completed),
    ] {
        run.status = status;
        if status.is_finished() {
            run.finished_at = Some(ash_automation::now().unwrap());
        }
        store.observe(&run).await.unwrap();
        let response = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":request_id, "method":"automation/run/read", "params":{"runId":run.id}}),
        ).await;
        assert_eq!(
            response["result"],
            serde_json::to_value(&run).unwrap(),
            "{response}"
        );
    }
    let missing = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":4, "method":"automation/run/read", "params":{"runId":"missing"}}),
    ).await;
    assert_eq!(missing["error"]["message"], "AutomationNotFound");
    for (request_id, params) in [(5, json!({})), (6, json!({"runId":1}))] {
        let invalid = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":request_id, "method":"automation/run/read", "params":params}),
        ).await;
        assert_eq!(invalid["error"]["message"], "InvalidParams");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_session_deletion_stops_runs_even_before_first_observation() {
    for recorded in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let profile = tempfile::tempdir().unwrap();
        let store = Arc::new(
            AutomationStore::open(&dir.path().join("state.db"))
                .await
                .unwrap(),
        );
        let server = super::directory_test_server_with_model(
            profile.path(),
            dir.path(),
            Arc::new(super::AppServerInteractiveModel::default()),
        )
        .await
        .with_tool_service(
            Arc::new(super::AppServerInteractiveTool),
            Arc::new(super::ShellTestPolicy),
        )
        .with_automation_store(Arc::clone(&store));
        let mut connection = server.connection();
        super::initialize_directory_test_connection(&server, &mut connection).await;
        let mut observed = create_run(&store, dir.path(), AutomationSession::New).await;
        let deadline = Instant::now() + Duration::from_secs(5);
        while observed.status != AutomationRunStatus::NeedsInput && Instant::now() < deadline {
            observed = server
                .advance_automation_run(&observed, ash_automation::now().unwrap())
                .await
                .unwrap();
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(
            observed.status,
            AutomationRunStatus::NeedsInput,
            "{observed:?}"
        );
        if recorded {
            store.observe(&observed).await.unwrap();
        }
        let deleted = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":2, "method":"session/request", "params":{
                "commandId":"delete", "sessionId":observed.session_id,
                "request":{"type":"delete"}
            }}),
        )
        .await;
        assert_eq!(deleted["result"]["type"], "deleted", "{deleted}");
        assert!(store.active_runs().await.unwrap().is_empty());
        let stopped = store.runs("test", 50).await.unwrap().remove(0);
        assert_eq!(stopped.status, AutomationRunStatus::Stopped);
        assert!(stopped.finished_at.is_some());
        // A scheduler observation taken before deletion cannot revive the terminal run.
        store.observe(&observed).await.unwrap();
        assert!(store.active_runs().await.unwrap().is_empty());
        assert_eq!(store.stop_run(&stopped.id).await.unwrap(), stopped);
        let next = store
            .run_now("test", "next", ash_automation::now().unwrap())
            .await
            .unwrap();
        let stopping = store.stop_run(&next.id).await.unwrap();
        let stopped = server
            .advance_automation_run(&stopping, ash_automation::now().unwrap())
            .await
            .unwrap();
        store.observe(&stopped).await.unwrap();
        let deleted = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":3, "method":"automation/delete",
                "params":{"id":"test", "expectedRevision":1}}),
        )
        .await;
        assert!(deleted.get("error").is_none(), "{deleted}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_session_deletion_stops_pending_continuations() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = server().await.with_automation_store(Arc::clone(&store));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = super::create_session(&server, &mut connection, 2, "target").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let run = create_run(
        &store,
        dir.path(),
        AutomationSession::Continue {
            session_id: ash_protocol::SessionId::new(session_id).unwrap(),
            thread_id: ash_protocol::ThreadId::new(session_id).unwrap(),
        },
    )
    .await;
    let now = ash_automation::now().unwrap();
    let mut unrelated_definition = run.definition.clone();
    unrelated_definition.session = AutomationSession::New;
    store
        .write(
            &ash_automation::AutomationWrite {
                command_id: "create-unrelated".into(),
                id: "unrelated".into(),
                expected_revision: 0,
                definition: unrelated_definition,
                status: ash_protocol::AutomationStatus::Paused,
            },
            now,
        )
        .await
        .unwrap();
    let unrelated = store.run_now("unrelated", "unrelated", now).await.unwrap();
    server.drain_notifications(&mut connection);
    let deleted = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "jsonrpc":"2.0", "id":3, "method":"session/request", "params":{
            "commandId":"delete", "sessionId":session_id, "request":{"type":"delete"}
        }}),
    )
    .await;
    assert_eq!(deleted["result"]["type"], "deleted", "{deleted}");
    assert_eq!(store.active_runs().await.unwrap(), vec![unrelated]);
    assert!(
        server
            .drain_notifications(&mut connection)
            .iter()
            .any(|notification| notification.contains("\"method\":\"automation/changed\""))
    );
    assert_eq!(
        store.stop_run(&run.id).await.unwrap().status,
        AutomationRunStatus::Stopped
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_missing_target_is_terminal_including_after_a_stop_request() {
    for stopping in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let store = AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap();
        let server = server().await;
        let mut run = create_run(
            &store,
            dir.path(),
            AutomationSession::Continue {
                session_id: ash_protocol::SessionId::new("deleted").unwrap(),
                thread_id: ash_protocol::ThreadId::new("deleted").unwrap(),
            },
        )
        .await;
        // Also exercise a run whose target was already observed before it disappeared.
        if stopping {
            run.session_id = Some(ash_protocol::SessionId::new("deleted").unwrap());
            run.thread_id = Some(ash_protocol::ThreadId::new("deleted").unwrap());
            store.observe(&run).await.unwrap();
            run = store.stop_run(&run.id).await.unwrap();
        }
        let now = ash_automation::now().unwrap();
        let observed = server.advance_automation_run(&run, now).await.unwrap();
        assert_eq!(observed.status, AutomationRunStatus::Stopped);
        assert_eq!(observed.finished_at, Some(now));
        store.observe(&observed).await.unwrap();
        assert!(store.active_runs().await.unwrap().is_empty());
        store.run_now("test", "next", now).await.unwrap();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_preview_validates_rules_without_creating_plans_or_runs() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = server().await.with_automation_store(Arc::clone(&store));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let result = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":2, "method":"automation/preview",
            "params":{"schedule":{"type":"interval","anchor":0,"minutes":60}}
        }),
    )
    .await;
    let times = result["result"]["occurrences"].as_array().unwrap();
    assert_eq!(times.len(), 3);
    assert_eq!(
        times[1].as_u64().unwrap() - times[0].as_u64().unwrap(),
        3_600_000
    );
    assert!(store.list().await.unwrap().is_empty());
    let invalid = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":3, "method":"automation/preview",
            "params":{"schedule":{"type":"weekly","timezone":"Invalid/Zone","weekdays":[1],"hour":9,"minute":0}}
        }),
    ).await;
    assert_eq!(invalid["error"]["message"], "InvalidParams");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_commands_are_shared_across_connections_and_reject_stale_edits() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = server().await.with_automation_store(store);
    let mut first = server.connection();
    let mut second = server.connection();
    initialize(&server, &mut first).await;
    initialize(&server, &mut second).await;
    let params = json!({
        "commandId": "create", "id": "build", "expectedRevision": 0, "status": "paused",
        "definition": {"title": "Check build", "prompt": "Say hello", "directory": dir.path(),
            "session": {"type":"new"}, "schedule": {"type":"interval", "anchor": 0, "minutes": 60}}
    });
    let created = call(
        &server,
        &mut first,
        json!({"jsonrpc":"2.0", "id":2, "method":"automation/write", "params":params}),
    )
    .await;
    assert_eq!(created["result"]["revision"], 1, "{created}");
    let list = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0", "id":2, "method":"automation/list", "params":{}}),
    )
    .await;
    assert_eq!(list["result"]["automations"], json!([created["result"]]));
    let mut stale = params;
    stale["commandId"] = json!("stale");
    let rejected = call(
        &server,
        &mut second,
        json!({"jsonrpc":"2.0", "id":3, "method":"automation/write", "params":stale}),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "AutomationConflict");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_schedules_use_the_profile_and_keep_code_catalogues_compatible() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = server().await.with_automation_store(Arc::clone(&store));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let now = ash_automation::now().unwrap();
    let code = create_run(&store, dir.path(), AutomationSession::New).await;
    let mut definition = serde_json::to_value(&code.definition).unwrap();
    definition["session"] = json!({"type":"newChat"});
    definition["directory"] = json!("");
    let mut params = json!({
        "commandId":"chat-create", "id":"chat", "expectedRevision":0, "status":"paused",
        "definition":definition
    });
    let created = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":2, "method":"automation/write", "params":params}),
    )
    .await;
    assert_eq!(
        created["result"]["definition"]["session"]["type"], "newChat",
        "{created}"
    );
    for (request_id, include_chat, expected_count) in [(3, false, 1), (4, true, 2)] {
        let list = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":request_id, "method":"automation/list",
                "params":if include_chat { json!({"includeChat":true}) } else { json!({}) }}),
        )
        .await;
        assert_eq!(
            list["result"]["automations"].as_array().unwrap().len(),
            expected_count,
            "{list}"
        );
    }
    params["commandId"] = json!("change-kind");
    params["expectedRevision"] = json!(1);
    params["definition"] = serde_json::to_value(&code.definition).unwrap();
    let rejected = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":5, "method":"automation/write", "params":params}),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "InvalidParams");

    let run = store.run_now("chat", "run-chat", now).await.unwrap();
    let started = server.advance_automation_run(&run, now).await.unwrap();
    let retry = server.advance_automation_run(&run, now).await.unwrap();
    assert_eq!(retry.session_id, started.session_id);
    assert_eq!(retry.turn_id, started.turn_id);
    assert!(started.turn_id.is_some(), "{started:?}");
    let session_id = started.session_id.unwrap();
    let saved = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":6, "method":"session/read", "params":{"sessionId":session_id}}),
    ).await;
    let session = &saved["result"]["session"];
    assert_eq!(session["access"], "profile", "{saved}");
    assert!(session["executionTarget"].is_null(), "{saved}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scheduled_chat_links_the_project_and_dispatches_the_selected_model_once() {
    scheduled_project_session("newChat").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scheduled_code_links_the_project_without_a_folder() {
    scheduled_project_session("new").await;
}

async fn scheduled_project_session(kind: &str) {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = server()
        .await
        .with_local_projects(&dir.path().join("projects.db"))
        .await
        .unwrap()
        .with_automation_store(Arc::clone(&store));
    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let project = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0", "id":2, "method":"project/create",
        "params":{"commandId":"create-project","projectId":"brief","name":"Brief","description":""}}),
    ).await;
    assert_eq!(
        project["result"]["project"]["projectId"], "brief",
        "{project}"
    );
    let model = json!({"provider":"openai","model":"gpt-5"});
    let request = json!({"jsonrpc":"2.0", "id":3, "method":"automation/write","params":{
        "commandId":"create-chat", "id":"chat", "expectedRevision":0, "status":"paused",
        "definition":{"title":"Brief","prompt":"Summarize","directory":"","session":{"type":kind},
            "projectId":"brief","model":model,"reasoningEffort":"high",
            "schedule":{"type":"interval","anchor":0,"minutes":60}}
    }});
    let mut client = server.connection();
    initialize(&server, &mut client).await;
    assert_eq!(
        call(&server, &mut client, request.clone()).await["error"]["message"],
        "PermissionRequired"
    );
    let created = call(&server, &mut host, request).await;
    assert_eq!(created["result"]["definition"]["model"], model, "{created}");
    assert_eq!(created["result"]["definition"]["reasoningEffort"], "high");
    let now = ash_automation::now().unwrap();
    let run = store.run_now("chat", "run-chat", now).await.unwrap();
    let started = server.advance_automation_run(&run, now).await.unwrap();
    assert!(started.turn_id.is_some(), "{started:?}");
    let retry = server.advance_automation_run(&run, now).await.unwrap();
    assert_eq!(retry.turn_id, started.turn_id);
    let project = call(
        &server,
        &mut host,
        json!({"jsonrpc":"2.0", "id":4, "method":"project/read",
        "params":{"projectId":"brief"}}),
    )
    .await;
    assert_eq!(
        project["result"]["project"]["sessionIds"],
        json!([started.session_id]),
        "{project}"
    );
    let thread = server
        .agent_runtime()
        .read_thread(started.thread_id.as_ref().unwrap())
        .await
        .unwrap();
    assert_eq!(serde_json::to_value(&thread.turns[0].model).unwrap(), model);
    assert_eq!(
        thread.turns[0].reasoning_effort,
        Some(ash_protocol::ReasoningEffort::High)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn code_only_clients_cannot_access_chat_plans_or_run_receipts() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = server().await.with_automation_store(Arc::clone(&store));
    let mut cli = server.connection();
    let initialized = call(
        &server,
        &mut cli,
        json!({
            "jsonrpc":"2.0", "id":1, "method":"initialize",
            "params":{"clientInfo":{"name":"ash-cli","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let now = ash_automation::now().unwrap();
    let code = create_run(&store, dir.path(), AutomationSession::New).await;
    let mut definition = code.definition.clone();
    definition.session = AutomationSession::NewChat;
    definition.directory.clear();
    store
        .write(
            &ash_automation::AutomationWrite {
                command_id: "chat-create".into(),
                id: "chat".into(),
                expected_revision: 0,
                definition,
                status: ash_protocol::AutomationStatus::Paused,
            },
            now,
        )
        .await
        .unwrap();
    let chat = store.run_now("chat", "chat-manual", now).await.unwrap();

    let mut request_id = 1;
    let mut rpc = async |method, params| {
        request_id += 1;
        call(
            &server,
            &mut cli,
            json!({"jsonrpc":"2.0", "id":request_id, "method":method, "params":params}),
        )
        .await
    };
    for (method, params) in [
        (
            "automation/write",
            json!({"commandId":"convert", "id":"chat", "expectedRevision":1, "definition":code.definition, "status":"paused"}),
        ),
        (
            "automation/delete",
            json!({"id":"chat", "expectedRevision":1}),
        ),
        ("automation/run", json!({"id":"chat", "commandId":"start"})),
        (
            "automation/run",
            json!({"id":"chat", "commandId":"chat-manual"}),
        ),
        ("automation/runs", json!({"id":"chat", "limit":10})),
        ("automation/run/read", json!({"runId":chat.id})),
        ("automation/stop", json!({"runId":chat.id})),
    ] {
        let denied = rpc(method, params).await;
        assert_eq!(denied["error"]["message"], "AutomationNotFound", "{denied}");
    }
    assert_eq!(store.get_run(&chat.id).await.unwrap(), chat);
    let catalogue = rpc("automation/list", json!({"includeChat":true})).await;
    assert_eq!(
        catalogue["result"]["automations"].as_array().unwrap().len(),
        1
    );
    let visible = rpc("automation/run/read", json!({"runId":code.id})).await;
    assert_eq!(visible["result"]["id"], code.id);

    let mut completed = chat;
    completed.status = AutomationRunStatus::Completed;
    completed.finished_at = Some(now);
    store.observe(&completed).await.unwrap();
    store.delete("chat", 1).await.unwrap();
    let history = rpc("automation/runs", json!({"id":"chat", "limit":10})).await;
    assert_eq!(history["result"]["runs"], json!([]));
    let denied = rpc("automation/run/read", json!({"runId":completed.id})).await;
    assert_eq!(denied["error"]["message"], "AutomationNotFound", "{denied}");
    let denied = rpc(
        "automation/run",
        json!({"id":"chat", "commandId":"chat-manual"}),
    )
    .await;
    assert_eq!(denied["error"]["message"], "AutomationNotFound", "{denied}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_retry_reconciles_the_same_accepted_turn() {
    let dir = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = super::directory_test_server(profile.path(), dir.path())
        .await
        .with_automation_store(Arc::clone(&store));
    let mut connection = server.connection();
    super::initialize_directory_test_connection(&server, &mut connection).await;
    let created = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":2, "method":"automation/write", "params":{
            "commandId":"create", "id":"hello", "expectedRevision":0, "status":"paused",
            "definition":{"title":"Hello", "prompt":"Say hello", "directory":dir.path(), "session":{"type":"new"},
                "schedule":{"type":"interval", "anchor":0, "minutes":60}}
        }}),
    ).await;
    assert!(created.get("error").is_none(), "{created}");
    let dispatched = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":3, "method":"automation/run", "params":{"id":"hello", "commandId":"manual"}}),
    ).await;
    let original: AutomationRun = serde_json::from_value(dispatched["result"].clone()).unwrap();
    let first = server
        .advance_automation_run(&original, ash_automation::now().unwrap())
        .await
        .unwrap();
    let retry = server
        .advance_automation_run(&original, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert_eq!(first.thread_id, retry.thread_id);
    assert_eq!(first.turn_id, retry.turn_id);
    assert!(first.turn_id.is_some(), "{first:?}");
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut observed = retry;
    while !observed.status.is_finished() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
        observed = server
            .advance_automation_run(&observed, ash_automation::now().unwrap())
            .await
            .unwrap();
    }
    assert_eq!(
        observed.status,
        AutomationRunStatus::Completed,
        "{observed:?}"
    );
    assert!(observed.started_at <= observed.finished_at);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_stopped_before_dispatch_does_not_create_a_conversation() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&dir.path().join("state.db"))
            .await
            .unwrap(),
    );
    let server = server().await.with_automation_store(Arc::clone(&store));
    let now = ash_automation::now().unwrap();
    let request: ash_automation::AutomationWrite = serde_json::from_value(json!({
        "command_id": "create", "id": "stopped", "expected_revision": 0, "status": "paused",
        "definition": { "title": "Stopped", "prompt": "Must not run", "directory": dir.path(),
            "session": { "type": "new" }, "schedule": { "type": "interval", "anchor": 0, "minutes": 60 } }
    })).unwrap();
    store.write(&request, now).await.unwrap();
    let run = store.run_now("stopped", "manual", now).await.unwrap();
    let stopping = store.stop_run(&run.id).await.unwrap();
    let stopped = server.advance_automation_run(&stopping, now).await.unwrap();
    assert_eq!(stopped.status, AutomationRunStatus::Stopped);
    assert!(stopped.thread_id.is_none());
    assert!(stopped.turn_id.is_none());
    assert_eq!(stopped.finished_at, Some(now));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automation_uses_its_directory_after_another_profile_environment_opens() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let other_directory = tempfile::tempdir().unwrap();
    let runtime = Arc::new(
        crate::LocalProfileRuntime::open(profile.path())
            .await
            .unwrap(),
    );
    let open = async |directory: &std::path::Path| {
        crate::open_app_server(
            crate::AppServerOptions::new(profile.path())
                .with_profile_runtime(Arc::clone(&runtime))
                .with_dir_root(directory)
                .with_agent_model_service(Arc::new(crate::local::ProviderModelService::new(
                    Arc::new(super::EchoModel),
                )))
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let automation_server = open(directory.path()).await;
    let _other_server = open(other_directory.path()).await;
    let store = runtime.automation_store();
    let now = ash_automation::now().unwrap();
    let request: ash_automation::AutomationWrite = serde_json::from_value(json!({
        "command_id": "create", "id": "directory", "expected_revision": 0, "status": "paused",
        "definition": {"title": "Own directory", "prompt": "Say hello", "directory": directory.path(),
            "session": {"type": "new"}, "schedule": {"type": "interval", "anchor": 0, "minutes": 60}}
    })).unwrap();
    store.write(&request, now).await.unwrap();
    let mut observed = store.run_now("directory", "manual", now).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !observed.status.is_finished() && Instant::now() < deadline {
        observed = automation_server
            .advance_automation_run(&observed, ash_automation::now().unwrap())
            .await
            .unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(
        observed.status,
        AutomationRunStatus::Completed,
        "{observed:?}"
    );
    assert!(observed.turn_id.is_some());
}

#[derive(Default)]
struct FollowUpAccounts {
    revision: std::sync::atomic::AtomicU64,
}
#[async_trait::async_trait]
impl github::GitHubCredentialProvider for FollowUpAccounts {
    async fn authorization(&self) -> Result<github::GitHubAuthorization, ash_login::LoginError> {
        Ok(github::GitHubAuthorization {
            host: "github.com".into(),
            account_id: "account".into(),
            grant_id: "grant".into(),
        })
    }
    async fn token(
        &self,
        _: &github::GitHubAuthorization,
    ) -> Result<ash_secrets::SecretValue, ash_login::LoginError> {
        Ok(ash_secrets::SecretValue::new(b"fixture-only".to_vec()))
    }
}
#[async_trait::async_trait]
impl github::GitHubAccountManager for FollowUpAccounts {
    async fn accounts(&self) -> Result<Vec<github::GitHubAccount>, ash_login::LoginError> {
        Ok(vec![github::GitHubAccount {
            id: "account".into(),
            host: "github.com".into(),
            login: "fixture".into(),
            status: ash_login::AccountStatus::Ready,
            oauth_scopes: None,
            credential_revision: 1 + self.revision.load(std::sync::atomic::Ordering::SeqCst),
        }])
    }
    async fn connect_token(
        &self,
        _: &str,
        _: ash_secrets::SecretValue,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<github::GitHubAccount, ash_login::LoginError> {
        Err(ash_login::LoginError::new(
            ash_login::LoginErrorKind::Unavailable,
            "unused",
        ))
    }
}

#[derive(Default, Clone)]
struct FollowUpApi(Arc<FollowUpState>);
impl std::ops::Deref for FollowUpApi {
    type Target = FollowUpState;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

#[derive(Default)]
struct FollowUpState {
    requests_sent: std::sync::atomic::AtomicUsize,
    scenario: std::sync::Mutex<&'static str>,
    workflow_report: std::sync::Mutex<Option<String>>,
    approved: std::sync::atomic::AtomicBool,
    green: std::sync::atomic::AtomicBool,
    merges: std::sync::atomic::AtomicUsize,
    head: std::sync::atomic::AtomicUsize,
    before_checks:
        std::sync::Mutex<Option<std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>>>,
}
#[async_trait::async_trait]
impl github::GitHubProvider for FollowUpApi {
    async fn supports_reviewed_actions(&self) -> github::Result<bool> {
        Ok(true)
    }

    async fn call(
        &self,
        authorization: Option<github::GitHubAuthorization>,
        request: github::GitHubRequest,
        token: &ash_async_utils::CancellationToken,
    ) -> github::Result<github::GitHubResponse> {
        assert_eq!(authorization.unwrap().account_id, "account");
        if let github::GitHubRequest::ObservePullRequest {
            repository,
            number,
            purpose,
        } = request
        {
            let client = github::GitHub::for_account(
                Arc::new(FollowUpAccounts::default()),
                Arc::new(self.clone()),
                token.clone(),
            )
            .await?;
            return github_extension::observe(&client, &repository, number, purpose).await;
        }
        let scenario = *self.scenario.lock().unwrap();
        let updated = self.head.load(std::sync::atomic::Ordering::SeqCst) > 0;
        let base = if matches!(scenario, "advance" | "rewrite" | "fixed") {
            "d"
        } else {
            "c"
        }
        .repeat(40);
        let reviewers = |requested: bool| github::RequestedReviewers {
            users: if requested {
                vec![github::ReviewerUser {
                    login: "Reviewer".into(),
                }]
            } else {
                vec![]
            },
            teams: vec![],
        };
        match request {
            github::GitHubRequest::RequestedReviewers { .. } => {
                Ok(github::GitHubResponse::RequestedReviewers(reviewers(
                    updated
                        && (scenario == "existing"
                            || (scenario == "review"
                                && self.requests_sent.load(std::sync::atomic::Ordering::SeqCst)
                                    > 0)),
                )))
            }
            github::GitHubRequest::RequestReview {
                number,
                head,
                reviewers: users,
                ..
            } => {
                assert!(updated && number == 7);
                assert_eq!(head, "b".repeat(40));
                assert_eq!(users, ["reviewer"]);
                assert_eq!(
                    self.requests_sent
                        .fetch_add(1, std::sync::atomic::Ordering::SeqCst),
                    0
                );
                if scenario == "lost" {
                    return Err(github::Error::SubmissionUncertain);
                }
                Ok(github::GitHubResponse::ReviewRequested)
            }
            github::GitHubRequest::CommitDescendsFrom { base, head, .. } => {
                if updated {
                    assert_eq!(head, "b".repeat(40));
                    assert!(base == "a".repeat(40) || base == "d".repeat(40));
                    return Ok(github::GitHubResponse::CommitDescendsFrom(true));
                }
                assert_eq!(base, "c".repeat(40));
                assert_eq!(head, "d".repeat(40));
                Ok(github::GitHubResponse::CommitDescendsFrom(
                    scenario == "advance",
                ))
            }
            github::GitHubRequest::PullRequest { .. } => {
                let merge_state = match scenario {
                    "conflict" => "dirty",
                    "behind" => "behind",
                    _ => "clean",
                };
                let head = if self.head.load(std::sync::atomic::Ordering::SeqCst) == 0 {
                    "a"
                } else {
                    "b"
                }
                .repeat(40);
                Ok(github::GitHubResponse::PullRequest(serde_json::from_value(json!({
                    "number":7,"node_id":"node","title":"PR","body":null,"html_url":"https://github.com/team/repo/pull/7",
                    "state":"open","draft":false,"merged_at":null,"mergeable":scenario!="conflict","mergeable_state":merge_state,
                    "head":{"sha":head,"ref":"topic","repo":{"full_name":"team/repo"}}, "base":{"sha":base,"ref":"main","repo":{"full_name":"team/repo"}}
                })).unwrap()))
            }
            github::GitHubRequest::PullRequestChecks { .. } => Ok(
                github::GitHubResponse::PullRequestChecks(github::PullRequestChecks {
                    status: if self.green.load(std::sync::atomic::Ordering::SeqCst) {
                        github::PullRequestChecksStatus::Success
                    } else {
                        github::PullRequestChecksStatus::Failure
                    },
                    unreported_required_checks: vec![],
                    base_sha: Some(base.clone()),
                    latest_check_at_unix_ms: None,
                }),
            ),
            github::GitHubRequest::ReviewThreads { .. } => {
                Ok(github::GitHubResponse::ReviewThreads(
                    serde_json::from_value(
                        json!({"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}}),
                    )
                    .unwrap(),
                ))
            }
            github::GitHubRequest::ActionsRetest {
                repository,
                number,
                commit,
                branch,
                workflow,
                artifact,
            } => {
                assert_eq!(
                    (repository.name.as_str(), number, branch.as_str()),
                    ("repo", 7, "topic")
                );
                let fixed = updated;
                assert_eq!(commit, if fixed { "b" } else { "a" }.repeat(40));
                let result = match (workflow.as_str(), artifact.as_str()) {
                    ("perf.yml", "ash-retest") => github::RetestResult::Measured {
                        p95_ms: 1380,
                        digest: "digest".into(),
                    },
                    ("blocking-ci.yml", "ash-workflow-retest") => {
                        github::RetestResult::Integrated {
                            run_passed: Some(true),
                            p95_ms: 1380,
                            digest: if fixed { "new" } else { "digest" }.into(),
                            base_sha: if scenario == "fixed" { "d" } else { "c" }.repeat(40),
                            merge_sha: if fixed { "f" } else { "e" }.repeat(40),
                        }
                    }
                    _ => panic!("unexpected workflow selector"),
                };
                Ok(github::GitHubResponse::ActionsRetest(Some(
                    github::ActionsRetest {
                        run_id: if fixed { 24 } else { 23 },
                        attempt: 2,
                        artifact_id: Some(if fixed { 42 } else { 41 }),
                        result,
                    },
                )))
            }
            github::GitHubRequest::PullRequestReviews { .. } => {
                Ok(github::GitHubResponse::PullRequestReviews(github::Page {
                    items: if scenario == "approved" {
                        vec![serde_json::from_value(json!({"id":25,"user":{"login":"Reviewer"},"commit_id":"b".repeat(40),"state":"APPROVED","body":"","html_url":""})).unwrap()]
                    } else if matches!(scenario, "review" | "lost" | "existing" | "stale") {
                        let sha = if scenario == "stale" { "f" } else { "a" }.repeat(40);
                        vec![serde_json::from_value(json!({"id":24,"user":{"login":"reviewer"},"commit_id":sha,"state":"CHANGES_REQUESTED","body":"untrusted","html_url":""})).unwrap()]
                    } else if self.approved.load(std::sync::atomic::Ordering::SeqCst) {
                        vec![serde_json::from_value(json!({"id":23,"user":{"login":"reviewer"},"commit_id":"a".repeat(40),"state":"APPROVED","body":"","html_url":""})).unwrap()]
                    } else {
                        vec![]
                    },
                    next_page: None,
                }))
            }
            github::GitHubRequest::MergeOptions { .. } => {
                Ok(github::GitHubResponse::MergeOptions(github::MergeOptions {
                    allow_merge_commit: true,
                    allow_squash_merge: true,
                    allow_rebase_merge: true,
                    allow_auto_merge: false,
                }))
            }
            github::GitHubRequest::ApplyPullRequest {
                commit,
                action:
                    github::PullRequestAction::Merge {
                        method,
                        target: Some(target),
                    },
                number,
                ..
            } => {
                assert_eq!(target.head_repository, "team/repo");
                assert_eq!(target.head_branch, "topic");
                assert_eq!(target.base_branch, "main");
                assert_eq!(number, 7);
                assert_eq!(method, github::MergeMethod::Squash);
                assert_eq!(commit, "a".repeat(40));
                self.merges
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(github::GitHubResponse::MergePullRequest(
                    github::MergeResult {
                        sha: commit,
                        merged: true,
                        message: "merged".into(),
                    },
                ))
            }
            github::GitHubRequest::Checks { .. } => {
                let callback = self.before_checks.lock().unwrap().take();
                if let Some(callback) = callback {
                    callback.await;
                }
                Ok(github::GitHubResponse::Checks(github::CheckStatus {
                    state: "failure".into(),
                    statuses: vec![],
                    next_page: None,
                    checks: vec![github::CheckRun {
                        id: 3,
                        name: "build".into(),
                        status: "completed".into(),
                        conclusion: Some(if self.workflow_report.lock().unwrap().is_some() {
                            "success".into()
                        } else {
                            "failure".into()
                        }),
                        details_url: None,
                    }],
                }))
            }
            github::GitHubRequest::CheckDetails { .. } => {
                Ok(github::GitHubResponse::CheckDetails(github::CheckDetails {
                    title: "Build failed".into(),
                    summary: self
                        .workflow_report
                        .lock()
                        .unwrap()
                        .clone()
                        .unwrap_or_else(|| "Compiler diagnostics".into()),
                    text: "src/main.rs:3: missing value".into(),
                    annotations: vec![],
                    next_page: None,
                    app_slug: Some("bench".into()),
                    actions_job: true,
                }))
            }
            _ => panic!("unexpected follow-up operation"),
        }
    }
}

async fn follow_up_plan(
    store: &AutomationStore,
    directory: &std::path::Path,
    session_id: &str,
) -> AutomationRun {
    let now = ash_automation::now().unwrap();
    let request = serde_json::from_value(json!({
        "command_id":"create-follow-up", "id":"follow-up", "expected_revision":0, "status":"enabled",
        "definition":{"title":"Follow PR", "prompt":"Fix this CI failure using normal permissions", "directory":directory,
            "session":{"type":"continue","sessionId":session_id,"threadId":session_id},
            "schedule":{"type":"interval","anchor":0,"minutes":1},
            "condition":{"type":"gitHubChecks","host":"github.com","owner":"team","repository":"repo", "number":7,
                "accountId":"account","credentialRevision":"1"}}
    })).unwrap();
    store.write(&request, now).await.unwrap();
    store
        .run_now("follow-up", "first-check", now)
        .await
        .unwrap()
}

async fn open_follow_up_server(
    profile: &std::path::Path,
    directory: &std::path::Path,
    api: Arc<FollowUpApi>,
) -> (crate::AppServer, Arc<AutomationStore>) {
    let runtime = Arc::new(crate::LocalProfileRuntime::open(profile).await.unwrap());
    follow_up_server_with_runtime(profile, directory, api, runtime).await
}

async fn follow_up_server_with_runtime(
    profile: &std::path::Path,
    directory: &std::path::Path,
    api: Arc<dyn github::GitHubProvider>,
    runtime: Arc<crate::LocalProfileRuntime>,
) -> (crate::AppServer, Arc<AutomationStore>) {
    let store = runtime.automation_store();
    let server = crate::open_app_server(
        crate::AppServerOptions::new(profile)
            .with_profile_runtime(runtime)
            .with_dir_root(directory)
            .with_agent_model_service(Arc::new(crate::local::ProviderModelService::new(Arc::new(
                super::EchoModel,
            ))))
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap()
    .with_github_accounts(Arc::new(FollowUpAccounts::default()))
    .with_github_provider(Arc::new(FollowUpAccounts::default()), api)
    .unwrap();
    (server, store)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_review_uses_linked_ci_evidence_and_never_merges() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let api = Arc::new(FollowUpApi::default());
    let (server, _) = open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
    let store = ash_symphony::Store::open(&profile.path().join("state.sqlite3")).unwrap();
    let mut connection = server.connection();
    super::initialize_directory_test_connection(&server, &mut connection).await;
    let created = super::create_session(&server, &mut connection, 2, "issue-session").await;
    let session = created["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = ash_protocol::ThreadId::new(session).unwrap();
    let id = store
        .submit(
            "issue",
            None,
            directory.path(),
            ash_protocol::SymphonyTemplate::Maintenance,
            "Repair export",
            "",
            ash_protocol::SymphonySubmitMode::Queue,
        )
        .unwrap();
    let reserved = store.reserve(1).unwrap().remove(0);
    store
        .prepared(
            &reserved,
            ash_protocol::SessionId::new(session).unwrap(),
            thread.clone(),
        )
        .unwrap();
    let job = store.job(&id).unwrap();
    let workflow = store.workflow(&job.workflow_id).unwrap();
    let token = ash_async_utils::CancellationSource::new().token();
    let read = async || {
        server
            .review_symphony(&job, &workflow, &token)
            .await
            .unwrap()
    };
    assert!(matches!(read().await, ash_symphony::Review::Detached));
    let history = ash_state::SqliteThreadStore::open(profile.path().join("state.sqlite3"))
        .await
        .unwrap();
    let repo = github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    history
        .attach_pull_request(&thread, &repo, 7)
        .await
        .unwrap();
    let ash_symphony::Review::Changes { key, context } = read().await else {
        panic!("expected CI feedback")
    };
    assert!(context.contains("Compiler diagnostics"));
    assert!(matches!(read().await, ash_symphony::Review::Changes { key: next, .. } if next == key));
    api.green.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(matches!(read().await, ash_symphony::Review::Waiting));
    api.green.store(false, std::sync::atomic::Ordering::SeqCst);
    *api.before_checks.lock().unwrap() = Some(Box::pin(async move {
        history
            .detach_pull_request(&thread, &repo, 7)
            .await
            .unwrap();
    }));
    assert!(!matches!(
        read().await,
        ash_symphony::Review::Changes { .. }
    ));
    assert!(matches!(read().await, ash_symphony::Review::Detached));
    assert_eq!(api.merges.load(std::sync::atomic::Ordering::SeqCst), 0);
}

async fn artifact_follow_up_plan(
    server: &crate::AppServer,
    store: &AutomationStore,
    directory: &std::path::Path,
    id: &str,
    prompt: &str,
) -> AutomationRun {
    artifact_follow_up_plan_with_policy(server, store, directory, id, prompt, None).await
}

async fn artifact_follow_up_plan_with_policy(
    server: &crate::AppServer,
    store: &AutomationStore,
    directory: &std::path::Path,
    id: &str,
    prompt: &str,
    behavior: Option<&str>,
) -> AutomationRun {
    let mut connection = server.connection();
    let initialized = call(
        server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":1,
        "method":"initialize", "params":{"clientInfo":{"name":"test","version":"1"}}}),
    )
    .await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let created = if behavior.is_some() {
        call(
            server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":2,"method":"session/create","params":{"commandId":id,"title":"Agent Merge","access":"workspace","executionTarget":{"type":"local","root":directory}}}),
        ).await
    } else {
        super::create_session(server, &mut connection, 2, id).await
    };
    let session = created["result"]["session"]["sessionId"].as_str().unwrap();
    let reference = json!({"repository":{"host":"github.com","owner":"team","name":"repo"},"number":7,"isArtifact":true});
    let attached = call(
        server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":3,
        "method":"github/session/pullRequest/attach","params":{"sessionId":session,"reference":reference}}),
    ).await;
    assert!(attached.get("error").is_none(), "{attached}");
    let listed = call(
        server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":4,
        "method":"github/session/pullRequests","params":{"sessionId":session}}),
    )
    .await;
    let artifact = listed["result"]["references"][0]["artifactId"]
        .as_str()
        .unwrap();
    let directory = if behavior.is_some() {
        std::path::Path::new(
            created["result"]["session"]["executionTarget"]["root"]
                .as_str()
                .unwrap(),
        )
    } else {
        directory
    };
    let policy = behavior.map(|behavior| json!({"headRepository":"team/repo","headBranch":"topic","baseBranch":"main","approvedHead":"a".repeat(40),"mergePullRequest":behavior}));
    let authorized = call(
        server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":5,
        "method":"automation/write","params":{"commandId":format!("authorize-{id}"),"id":id,"expectedRevision":0,"status":"enabled",
        "definition":{"title":"Artifact follow-up","prompt":prompt,"directory":directory,
            "session":{"type":"continue","sessionId":session,"threadId":session},
            "schedule":{"type":"interval","anchor":0,"minutes":1},
            "condition":{"type":"gitHubChecks","host":"github.com","owner":"team","repository":"repo","number":7,
                "accountId":"account","credentialRevision":"1","artifactId":artifact,"agentMerge":policy}}}}),
    ).await;
    assert_eq!(authorized["result"]["status"], "enabled", "{authorized}");
    store
        .run_now(id, &format!("check-{id}"), ash_automation::now().unwrap())
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_merge_resumes_after_restart_and_only_merges_an_authorized_head() {
    use std::sync::atomic::Ordering::SeqCst;
    for (behavior, changed, expect_merge) in [
        ("never", false, false),
        ("ifUnchanged", true, false),
        ("ifUnchanged", false, true),
        ("always", false, true),
    ] {
        let profile = tempfile::tempdir().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let api = Arc::new(FollowUpApi::default());
        let (server, store) =
            open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
        let run = artifact_follow_up_plan_with_policy(
            &server,
            &store,
            directory.path(),
            "monitor",
            "Fix reported failures",
            Some(behavior),
        )
        .await;
        drop(server);
        drop(store);
        api.green.store(true, SeqCst);
        api.head.store(usize::from(changed), SeqCst);
        let (server, store) =
            open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
        let now = ash_automation::now().unwrap();
        let observed = server.advance_automation_run(&run, now).await.unwrap();
        store.observe(&observed).await.unwrap();
        assert_eq!(
            api.merges.load(SeqCst),
            usize::from(expect_merge),
            "{behavior} {observed:?}"
        );
        assert!(observed.turn_id.is_none());
        let plan = store.get("monitor").await.unwrap().unwrap();
        if changed {
            assert!(matches!(
                plan.definition.condition,
                Some(ash_protocol::AutomationCondition::GitHubChecks {
                    agent_merge: Some(ash_protocol::AgentMergePolicy {
                        merge_pull_request: ash_protocol::AgentMergeBehavior::Never,
                        ..
                    }),
                    ..
                })
            ));
        }
        if expect_merge {
            assert_eq!(observed.status, AutomationRunStatus::Completed);
            assert_eq!(plan.status, ash_protocol::AutomationStatus::Paused);
            server.advance_automation_run(&run, now).await.unwrap();
            assert_eq!(api.merges.load(SeqCst), 1);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_merge_repairs_failed_checks_on_its_thread_once() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let (server, store) = open_follow_up_server(
        profile.path(),
        directory.path(),
        Arc::new(FollowUpApi::default()),
    )
    .await;
    let run = artifact_follow_up_plan_with_policy(
        &server,
        &store,
        directory.path(),
        "repair",
        "Fix reported failures",
        Some("never"),
    )
    .await;
    let AutomationSession::Continue { thread_id, .. } = &run.definition.session else {
        unreachable!()
    };
    let now = ash_automation::now().unwrap();
    let observed = server.advance_automation_run(&run, now).await.unwrap();
    assert_eq!(observed.thread_id.as_ref(), Some(thread_id));
    assert!(observed.turn_id.is_some(), "{observed:?}");
    assert!(
        observed
            .event
            .as_ref()
            .unwrap()
            .context
            .contains("Compiler diagnostics")
    );
    store.observe(&observed).await.unwrap();
    let deadline = Instant::now() + Duration::from_secs(8);
    while !store.get_run(&run.id).await.unwrap().status.is_finished() {
        assert!(Instant::now() < deadline);
        store
            .observe(&server.advance_automation_run(&run, now).await.unwrap())
            .await
            .unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }
    let again = store.run_now("repair", "second-poll", now).await.unwrap();
    let observed = server.advance_automation_run(&again, now).await.unwrap();
    assert_eq!(observed.status, AutomationRunStatus::Skipped);
    assert_eq!(
        server
            .threads()
            .read_thread(thread_id)
            .await
            .unwrap()
            .turns
            .len(),
        1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_merge_creation_binds_only_the_submitted_turns_recorded_artifact() {
    for same_turn in [false, true] {
        let profile = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let (server, store) =
            open_follow_up_server(profile.path(), dir.path(), Arc::new(FollowUpApi::default()))
                .await;
        let mut connection = server.connection();
        let initialized = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"form","version":"1"}}}),
        ).await;
        assert!(
            initialized["result"]["capabilities"]["contracts"]["agentMerge"].is_object(),
            "{initialized}"
        );
        let created = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":2,"method":"session/create","params":{"commandId":"create","title":"PR form","access":"workspace","executionTarget":{"type":"local","root":dir.path()}}}),
        ).await;
        let session = created["result"]["session"]["sessionId"].as_str().unwrap();
        let thread = ash_protocol::ThreadId::new(session).unwrap();
        let now = ash_automation::now().unwrap();
        let plan = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":3,"method":"automation/write","params":{
            "commandId":"authorize-form","id":"form","expectedRevision":0,"status":"enabled",
            "definition":{"title":"Agent Merge","prompt":"Repair this PR","directory":created["result"]["session"]["executionTarget"]["root"],"session":{"type":"continue","sessionId":session,"threadId":session},
            "schedule":{"type":"interval","anchor":now,"minutes":1},"condition":{"type":"gitHubPullRequestCreation","host":"github.com","owner":"team","repository":"repo","accountId":"account","credentialRevision":"1","commandId":"form-turn",
            "agentMerge":{"headRepository":"team/repo","headBranch":"topic","baseBranch":"main","approvedHead":"a".repeat(40),"mergePullRequest":"never"}}}}}),
        ).await;
        assert!(plan["result"].is_object(), "{plan}");
        // A pending queue item can outlive the form. Polling before admission creates no Turn.
        let early = store.run_now("form", "early", now).await.unwrap();
        let skipped = server.advance_automation_run(&early, now).await.unwrap();
        assert_eq!(skipped.status, AutomationRunStatus::Skipped);
        assert!(
            server
                .threads()
                .read_thread(&thread)
                .await
                .unwrap()
                .turns
                .is_empty()
        );
        store.observe(&skipped).await.unwrap();
        let result = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":4,"method":"session/request","params":{"commandId":"form-turn","sessionId":session,
        "request":{"type":"startTurn","expectedSequence":server.threads().read_thread(&thread).await.unwrap().sequence,"threadId":session,"input":[{"type":"text","text":"Prepare a PR"}]}}}),
        ).await;
        assert!(result["result"].is_object(), "{result}");
        let turn = ash_protocol::TurnId::new(result["result"]["value"]["turnId"].as_str().unwrap())
            .unwrap();
        super::wait_for_latest_turn(&server, session, ash_protocol::TurnStatus::Completed).await;
        let history = ash_state::SqliteThreadStore::open(profile.path().join("state.sqlite3"))
            .await
            .unwrap();
        let repo =
            github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
        let source = if same_turn {
            turn
        } else {
            ash_protocol::TurnId::new("other-turn").unwrap()
        };
        history
            .record_agent_pull_request(&thread, &repo, 7, &thread, &source)
            .await
            .unwrap();
        let run = store.run_now("form", "bind", now).await.unwrap();
        store
            .observe(&server.advance_automation_run(&run, now).await.unwrap())
            .await
            .unwrap();
        let plan = store.get("form").await.unwrap().unwrap();
        if same_turn {
            assert_eq!(plan.status, ash_protocol::AutomationStatus::Enabled);
            assert!(matches!(
                plan.definition.condition,
                Some(ash_protocol::AutomationCondition::GitHubChecks {
                    number: 7,
                    artifact_id: Some(_),
                    agent_merge: Some(_),
                    ..
                })
            ));
        } else {
            assert_eq!(plan.status, ash_protocol::AutomationStatus::Paused);
            assert!(store.run_now("form", "blocked", now).await.is_err());
        }
    }
}

/// Model selection runs after the dispatcher's artifact check and before Core admission.
/// Pausing here exercises that production window without a scheduler timing dependency.
struct FollowUpAdmissionCatalog {
    before_default: std::sync::Mutex<Option<futures::future::BoxFuture<'static, ()>>>,
}

#[async_trait::async_trait]
impl crate::model_catalog::ModelCatalog for FollowUpAdmissionCatalog {
    async fn set_preferences(
        &self,
        _: crate::model_catalog::ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, crate::model_catalog::ModelPreferencesError> {
        unreachable!("this fixture does not accept preference writes")
    }

    async fn list(
        &self,
    ) -> Result<Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>, core_api::CoreError>
    {
        Ok(Vec::new())
    }

    async fn current_access(
        &self,
        _: &ash_protocol::ModelRef,
    ) -> Result<ash_protocol::ModelAccess, core_api::CoreError> {
        Ok(ash_protocol::ModelAccess::Unknown)
    }

    async fn configured_default(
        &self,
    ) -> Result<Option<ash_protocol::ModelRef>, core_api::CoreError> {
        Ok(None)
    }

    async fn configured_default_for_turn(
        &self,
        _: Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<Option<ash_protocol::ModelRef>, core_api::CoreError> {
        let work = self.before_default.lock().unwrap().take();
        if let Some(work) = work {
            work.await;
        }
        Ok(None)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_follow_up_detached_after_dispatch_check_cannot_admit_a_turn() {
    for reattach in [false, true] {
        for prompt in ["Fix CI", "/team Fix CI"] {
            let profile = tempfile::tempdir().unwrap();
            let directory = tempfile::tempdir().unwrap();
            let api = Arc::new(FollowUpApi::default());
            let (server, store) =
                open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
            let run =
                artifact_follow_up_plan(&server, &store, directory.path(), "revoked", prompt).await;
            let independent =
                artifact_follow_up_plan(&server, &store, directory.path(), "independent", "Fix CI")
                    .await;
            let AutomationSession::Continue {
                session_id,
                thread_id,
            } = &run.definition.session
            else {
                panic!("artifact follow-up must continue its source")
            };
            let source = ash_protocol::ThreadId::new(session_id.as_str()).unwrap();
            // This independent connection stands in for the concurrent detach request.
            let references =
                ash_state::SqliteThreadStore::open(profile.path().join("state.sqlite3"))
                    .await
                    .unwrap();
            let invoked = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let reached = invoked.clone();
            let server = server.with_model_catalog(Arc::new(FollowUpAdmissionCatalog {
                before_default: std::sync::Mutex::new(Some(Box::pin(async move {
                    let repository =
                        github::Repository::new("github.com".into(), "team".into(), "repo".into())
                            .unwrap();
                    let generation = references
                        .pull_request_artifact_id(&source, &repository, 7)
                        .await
                        .unwrap()
                        .unwrap();
                    assert!(
                        references
                            .detach_pull_request(&source, &repository, 7)
                            .await
                            .unwrap()
                    );
                    if reattach {
                        assert!(
                            references
                                .record_pull_request(&source, &repository, 7)
                                .await
                                .unwrap()
                        );
                        assert_ne!(
                            references
                                .pull_request_artifact_id(&source, &repository, 7)
                                .await
                                .unwrap(),
                            Some(generation)
                        );
                    }
                    reached.store(true, std::sync::atomic::Ordering::SeqCst);
                }))),
            }));
            let observed = server
                .advance_automation_run(&run, ash_automation::now().unwrap())
                .await
                .unwrap();
            assert!(invoked.load(std::sync::atomic::Ordering::SeqCst));
            assert!(
                observed.turn_id.is_none(),
                "revoked artifact admitted a Turn: {observed:?}"
            );
            assert_eq!(observed.status, AutomationRunStatus::Stopped);
            assert!(
                server
                    .threads()
                    .read_thread(thread_id)
                    .await
                    .unwrap()
                    .turns
                    .is_empty()
            );
            assert_eq!(
                store
                    .list()
                    .await
                    .unwrap()
                    .into_iter()
                    .find(|plan| plan.id == run.automation_id)
                    .unwrap()
                    .status,
                ash_protocol::AutomationStatus::Paused
            );
            store.observe(&observed).await.unwrap();
            let healthy = server
                .advance_automation_run(&independent, ash_automation::now().unwrap())
                .await
                .unwrap();
            let healthy_thread = healthy.thread_id.clone().unwrap();
            assert!(healthy.turn_id.is_some(), "{healthy:?}");
            super::wait_for_latest_turn(
                &server,
                healthy.session_id.as_ref().unwrap().as_str(),
                ash_protocol::TurnStatus::Completed,
            )
            .await;
            drop(server);
            drop(store);
            // Recovery must neither revive revoked consent nor duplicate a valid receipt.
            let (server, store) =
                open_follow_up_server(profile.path(), directory.path(), api).await;
            assert_eq!(
                server
                    .advance_automation_run(&run, ash_automation::now().unwrap())
                    .await
                    .unwrap(),
                observed
            );
            server.resume_recovered_agent_coordinations().await.unwrap();
            assert!(
                server
                    .threads()
                    .read_thread(thread_id)
                    .await
                    .unwrap()
                    .turns
                    .is_empty()
            );
            let retried = server
                .advance_automation_run(&independent, ash_automation::now().unwrap())
                .await
                .unwrap();
            assert_eq!(retried.turn_id, healthy.turn_id);
            assert_eq!(
                server
                    .threads()
                    .read_thread(&healthy_thread)
                    .await
                    .unwrap()
                    .turns
                    .len(),
                1
            );
            assert!(store.get_run(&run.id).await.unwrap().turn_id.is_none());
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queued_pr_workflows_from_before_admission_guards_recover_only_with_original_authority() {
    for (detach, reattach, already_accepted) in [
        (false, false, false),
        (true, false, false),
        (true, true, false),
        (true, false, true),
    ] {
        let profile = tempfile::tempdir().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let api = Arc::new(FollowUpApi::default());
        let (server, store) =
            open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
        let run =
            artifact_follow_up_plan(&server, &store, directory.path(), "legacy", "/team Fix CI")
                .await;
        let event = ash_protocol::AutomationEvent {
            key: "legacy-ci-failure".into(),
            context: "Build failed".into(),
        };
        let text = format!("{}\n\n{}", run.definition.prompt, event.context);
        assert!(store.claim_event(&run.id, event).await.unwrap());
        let AutomationSession::Continue { thread_id, .. } = &run.definition.session else {
            unreachable!();
        };
        let database = profile.path().join("state.sqlite3");
        let workflows = workflows::Store::open(&database).await.unwrap();
        let threads = server.threads();
        let agents = ash_core::MultiAgentCoordinator::new(threads.clone(), Default::default());
        let backend = FollowUpStartFailure {
            starts: Default::default(),
            error: core_api::CoreError::Execution("fixture only prepares the workflow".into()),
        };
        let runtime = workflows::Runtime {
            store: &workflows,
            threads,
            agents: &agents,
            backend: &backend,
        };
        let snapshot = threads.read_thread(thread_id).await.unwrap();
        let command = ash_protocol::CommandId::new(format!(
            "automation-start-{}",
            ash_protocol::ContentDigest::sha256(run.id.as_bytes())
                .to_string()
                .replace(':', "-")
        ))
        .unwrap();
        let request = ash_core::StartTurnRequest {
            context_policy: Default::default(),
            advisor: None,
            kind: ash_protocol::TurnKind::Coding,
            instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
            command_id: command.clone(),
            expected_sequence: core_api::SequenceExpectation::Exact(snapshot.sequence),
            model: None,
            reasoning_effort: None,
            policy_revision: "test-policy-v1".into(),
            approval_mode: ash_protocol::ApprovalMode::Manual,
            tool_mode: ash_protocol::ToolMode::Direct,
            tool_profile: Some(server.agent_runtime().tool_profile().unwrap()),
            activated_skills: Vec::new(),
            input: vec![ash_protocol::UserInput::Text { text: text.clone() }],
        };
        let mut original_turn = None;
        // The old writer stored the same submission with no precondition in the workflow log.
        let interrupted = runtime
            .execute_with_turn_submission(
                thread_id,
                workflows::Command::parse(&text).unwrap().unwrap(),
                request,
                None,
                None,
                async |thread, request, _| {
                    if already_accepted {
                        original_turn =
                            Some(threads.start_turn(thread, request).await.unwrap().turn_id);
                    }
                    Err(core_api::CoreError::Execution(
                        "shutdown during submission".into(),
                    ))
                },
            )
            .await;
        assert!(
            matches!(interrupted, Err(core_api::CoreError::Execution(message)) if message == "shutdown during submission")
        );
        if detach {
            let history = ash_state::SqliteThreadStore::open(&database).await.unwrap();
            let repository =
                github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
            assert!(
                history
                    .detach_pull_request(thread_id, &repository, 7)
                    .await
                    .unwrap()
            );
            if reattach {
                assert!(
                    history
                        .record_pull_request(thread_id, &repository, 7)
                        .await
                        .unwrap()
                );
            }
        }
        drop(agents);
        drop(workflows);
        drop(server);
        drop(store);

        let (server, store) = open_follow_up_server(profile.path(), directory.path(), api).await;
        let accepted = server
            .agent_runtime()
            .accepted_turn(thread_id, &command)
            .await
            .unwrap();
        assert_eq!(
            accepted.is_some(),
            !detach || already_accepted,
            "detach={detach}, reattach={reattach}, already_accepted={already_accepted}"
        );
        if already_accepted {
            assert_eq!(accepted, original_turn);
        }
        let snapshot = server.threads().read_thread(thread_id).await.unwrap();
        assert_eq!(snapshot.turns.len(), usize::from(accepted.is_some()));
        if !already_accepted {
            assert_eq!(snapshot.delegations.len(), usize::from(!detach));
        }
        if detach && !already_accepted {
            assert_eq!(
                server.resume_recovered_agent_coordinations().await.unwrap(),
                0
            );
            let observed = server
                .advance_automation_run(&run, ash_automation::now().unwrap())
                .await
                .unwrap();
            assert_eq!(observed.status, AutomationRunStatus::Stopped);
            assert!(observed.turn_id.is_none());
            store.observe(&observed).await.unwrap();
            assert_eq!(
                store.get(&run.automation_id).await.unwrap().unwrap().status,
                ash_protocol::AutomationStatus::Paused
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_follow_up_stop_and_configuration_changes_still_revoke_pending_dispatch() {
    for change_configuration in [false, true] {
        let profile = tempfile::tempdir().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let api = Arc::new(FollowUpApi::default());
        let (server, store) =
            open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
        let run =
            artifact_follow_up_plan(&server, &store, directory.path(), "stopped", "Fix CI").await;
        let stopping = store.clone();
        let original = run.clone();
        *api.before_checks.lock().unwrap() = Some(Box::pin(async move {
            if change_configuration {
                let mut definition = original.definition;
                definition.prompt = "Changed follow-up instructions".into();
                stopping
                    .write(
                        &ash_automation::AutomationWrite {
                            command_id: "change-follow-up".into(),
                            id: original.automation_id,
                            expected_revision: original.revision,
                            definition,
                            status: ash_protocol::AutomationStatus::Enabled,
                        },
                        ash_automation::now().unwrap(),
                    )
                    .await
                    .unwrap();
            } else {
                stopping.stop_run(&original.id).await.unwrap();
            }
        }));
        let observed = server
            .advance_automation_run(&run, ash_automation::now().unwrap())
            .await
            .unwrap();
        assert_eq!(observed.status, AutomationRunStatus::Stopped);
        assert!(observed.turn_id.is_none());
        let AutomationSession::Continue { thread_id, .. } = &run.definition.session else {
            unreachable!()
        };
        assert!(
            server
                .threads()
                .read_thread(thread_id)
                .await
                .unwrap()
                .turns
                .is_empty()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_follow_up_revokes_the_old_generation_after_restart() {
    let initialize = async |server: &crate::AppServer, connection: &mut crate::ConnectionState| {
        let response = call(
            server,
            connection,
            json!({"jsonrpc":"2.0", "id":1, "method":"initialize",
                "params":{"clientInfo":{"name":"test","version":"1"}}}),
        )
        .await;
        assert!(response.get("error").is_none(), "{response}");
    };
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let api = Arc::new(FollowUpApi::default());
    let open = async || open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
    let (server, store) = open().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = super::create_session(&server, &mut connection, 2, "artifact source").await;
    let session = created["result"]["session"]["sessionId"].as_str().unwrap();
    let reference = json!({"repository":{"host":"github.com","owner":"team","name":"repo"},"number":7,"isArtifact":true});
    let attach = async |server: &crate::AppServer, connection: &mut crate::ConnectionState, id| {
        let response = call(
            server,
            connection,
            json!({"jsonrpc":"2.0","id":id,
            "method":"github/session/pullRequest/attach","params":{"sessionId":session,"reference":reference}}),
        ).await;
        assert!(response.get("error").is_none(), "{response}");
    };
    attach(&server, &mut connection, 3).await;
    let listed = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":4,
        "method":"github/session/pullRequests","params":{"sessionId":session}}),
    )
    .await;
    let artifact = listed["result"]["references"][0]["artifactId"]
        .as_str()
        .unwrap();
    let mut params = json!({"commandId":"authorize-artifact","id":"artifact-follow-up","expectedRevision":0,"status":"enabled",
        "definition":{"title":"Artifact follow-up","prompt":"Fix CI","directory":directory.path(),
            "session":{"type":"continue","sessionId":session,"threadId":session},
            "schedule":{"type":"interval","anchor":0,"minutes":1},
            "condition":{"type":"gitHubChecks","host":"github.com","owner":"team","repository":"repo","number":7,
                "accountId":"account","credentialRevision":"1","artifactId":artifact}}});
    let authorized = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":5,
        "method":"automation/write","params":params}),
    )
    .await;
    assert_eq!(authorized["result"]["status"], "enabled", "{authorized}");
    let now = ash_automation::now().unwrap();
    let run = store
        .run_now("artifact-follow-up", "first-check", now)
        .await
        .unwrap();
    let detached = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":6,
        "method":"github/session/pullRequest/detach","params":{"sessionId":session,"reference":reference}}),
    ).await;
    assert!(detached.get("error").is_none(), "{detached}");
    attach(&server, &mut connection, 7).await;
    drop(connection);
    drop(server);
    drop(store);
    let (reopened, store) = open().await;
    let mut connection = reopened.connection();
    initialize(&reopened, &mut connection).await;
    let observed = reopened.advance_automation_run(&run, now).await.unwrap();
    assert_eq!(observed.status, AutomationRunStatus::Stopped);
    assert!(observed.turn_id.is_none());
    assert_eq!(
        store.list().await.unwrap()[0].status,
        ash_protocol::AutomationStatus::Paused
    );
    store.observe(&observed).await.unwrap();
    assert!(matches!(
        store
            .run_now("artifact-follow-up", "run-after-revocation", now)
            .await,
        Err(ash_automation::AutomationError::Invalid(_))
    ));
    params["commandId"] = json!("reauthorize-retired-artifact");
    params["expectedRevision"] = json!(2);
    let rejected = call(
        &reopened,
        &mut connection,
        json!({"jsonrpc":"2.0","id":8,
        "method":"automation/write","params":params}),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "InvalidParams", "{rejected}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pr_follow_up_sequence_conflict_retries_the_reserved_head_even_after_restart() {
    let initialize = async |server: &crate::AppServer, connection: &mut crate::ConnectionState| {
        let response = call(
            server,
            connection,
            json!({"jsonrpc":"2.0", "id":1, "method":"initialize",
                "params":{"clientInfo":{"name":"test","version":"1"}}}),
        )
        .await;
        assert!(response.get("error").is_none(), "{response}");
    };
    for restart in [false, true] {
        let profile = tempfile::tempdir().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let api = Arc::new(FollowUpApi::default());
        let open = async || {
            let (server, store) =
                open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
            (Arc::new(server), store)
        };
        let (server, store) = open().await;
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let created = super::create_session(&server, &mut connection, 2, "source").await;
        let session_id = created["result"]["session"]["sessionId"]
            .as_str()
            .unwrap()
            .to_owned();
        let original = follow_up_plan(&store, directory.path(), &session_id).await;
        let user_server = server.clone();
        let user_session = session_id.clone();
        *api.before_checks.lock().unwrap() = Some(Box::pin(async move {
            // Complete a real user Turn after automation captured the sequence, but
            // before GitHub returns its checks. No timing sleeps control this race.
            let mut connection = user_server.connection();
            initialize(&user_server, &mut connection).await;
            let response = call(
                &user_server,
                &mut connection,
                json!({"jsonrpc":"2.0", "id":3, "method":"session/request", "params":{
                    "commandId":"user-message", "sessionId":user_session,
                    "request":{"type":"startTurn", "threadId":user_session, "expectedSequence":1,
                        "input":[{"type":"text", "text":"User message during the GitHub check"}]}
                }}),
            )
            .await;
            assert!(response.get("error").is_none(), "{response}");
            super::wait_for_latest_turn(
                &user_server,
                &user_session,
                ash_protocol::TurnStatus::Completed,
            )
            .await;
        }));
        let rejected = server
            .advance_automation_run(&original, ash_automation::now().unwrap())
            .await
            .unwrap();
        assert_eq!(
            rejected.status,
            AutomationRunStatus::Pending,
            "{rejected:?}"
        );
        assert!(rejected.turn_id.is_none());
        assert!(rejected.finished_at.is_none());
        assert!(rejected.event.is_some());
        store.observe(&rejected).await.unwrap();
        assert!(matches!(
            store
                .run_now(
                    "follow-up",
                    "concurrent-check",
                    ash_automation::now().unwrap()
                )
                .await,
            Err(ash_automation::AutomationError::Busy)
        ));
        let (server, store) = if restart {
            drop(connection);
            drop(server);
            drop(store);
            open().await
        } else {
            (server, store)
        };
        assert_eq!(
            store.get_run(&original.id).await.unwrap().event,
            rejected.event
        );
        let retried = server
            .advance_automation_run(&original, ash_automation::now().unwrap())
            .await
            .unwrap();
        assert!(retried.turn_id.is_some(), "{retried:?}");
        assert_eq!(retried.event, rejected.event);
        super::wait_for_latest_turn(&server, &session_id, ash_protocol::TurnStatus::Completed)
            .await;
        let completed = server
            .advance_automation_run(&original, ash_automation::now().unwrap())
            .await
            .unwrap();
        assert_eq!(completed.status, AutomationRunStatus::Completed);
        assert_eq!(completed.turn_id, retried.turn_id);
        store.observe(&completed).await.unwrap();
        let next = store
            .run_now("follow-up", "same-head", ash_automation::now().unwrap())
            .await
            .unwrap();
        let skipped = server
            .advance_automation_run(&next, ash_automation::now().unwrap())
            .await
            .unwrap();
        assert_eq!(skipped.status, AutomationRunStatus::Skipped);
        assert!(skipped.turn_id.is_none());
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let thread = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":4, "method":"session/thread/read",
                "params":{"sessionId":session_id,"threadId":session_id}}),
        )
        .await;
        assert_eq!(
            thread["result"]["thread"]["turns"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
    }
}

struct FollowUpStartFailure {
    starts: std::sync::atomic::AtomicUsize,
    error: core_api::CoreError,
}

#[async_trait::async_trait]
impl ash_core::TurnExecutionBackend for FollowUpStartFailure {
    async fn start(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), core_api::CoreError> {
        self.starts
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Err(self.error.clone())
    }

    async fn resume(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), core_api::CoreError> {
        panic!("a failed start must not resume")
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pr_follow_up_accepted_start_errors_keep_the_receipt_and_head_reserved_across_restart() {
    for error in [
        core_api::CoreError::Execution("backend outcome unavailable".into()),
        core_api::CoreError::ThreadStore(thread_store::ThreadStoreError::SequenceConflict {
            expected: 1,
            actual: 2,
        }),
    ] {
        let profile = tempfile::tempdir().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let api = Arc::new(FollowUpApi::default());
        let backend = Arc::new(FollowUpStartFailure {
            starts: std::sync::atomic::AtomicUsize::new(0),
            error,
        });
        let open = async || {
            let (server, store) =
                open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
            (server.with_turn_backend(backend.clone()), store)
        };
        let (server, store) = open().await;
        let mut connection = server.connection();
        let initialized = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0", "id":1,
            "method":"initialize", "params":{"clientInfo":{"name":"test","version":"1"}}}),
        )
        .await;
        assert!(initialized.get("error").is_none(), "{initialized}");
        let created = super::create_session(&server, &mut connection, 2, "source").await;
        let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
        let original = follow_up_plan(&store, directory.path(), session_id).await;
        let first = server
            .advance_automation_run(&original, ash_automation::now().unwrap())
            .await
            .unwrap();
        assert_eq!(first.status, AutomationRunStatus::Failed, "{first:?}");
        assert!(first.turn_id.is_some());
        // Lose the scheduler observation: recovery must use the acceptance receipt,
        // including when the backend reported the same error as a rejected admission.
        assert!(store.get_run(&original.id).await.unwrap().turn_id.is_none());
        drop(connection);
        drop(server);
        drop(store);
        let (server, store) = open().await;
        let recovered = server
            .advance_automation_run(&original, ash_automation::now().unwrap())
            .await
            .unwrap();
        assert_eq!(recovered.status, AutomationRunStatus::Failed);
        assert_eq!(recovered.turn_id, first.turn_id);
        store.observe(&recovered).await.unwrap();
        let next = store
            .run_now("follow-up", "same-head", ash_automation::now().unwrap())
            .await
            .unwrap();
        let skipped = server
            .advance_automation_run(&next, ash_automation::now().unwrap())
            .await
            .unwrap();
        assert_eq!(skipped.status, AutomationRunStatus::Skipped);
        assert!(skipped.turn_id.is_none());
        assert_eq!(backend.starts.load(std::sync::atomic::Ordering::SeqCst), 1);
    }
}

struct UncertainFollowUpCatalog;

#[async_trait::async_trait]
impl crate::model_catalog::ModelCatalog for UncertainFollowUpCatalog {
    async fn set_preferences(
        &self,
        _: crate::model_catalog::ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, crate::model_catalog::ModelPreferencesError> {
        unreachable!("this fixture does not accept preference writes")
    }

    async fn list(
        &self,
    ) -> Result<Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>, core_api::CoreError>
    {
        Ok(Vec::new())
    }

    async fn current_access(
        &self,
        _: &ash_protocol::ModelRef,
    ) -> Result<ash_protocol::ModelAccess, core_api::CoreError> {
        Ok(ash_protocol::ModelAccess::Unknown)
    }

    async fn configured_default(
        &self,
    ) -> Result<Option<ash_protocol::ModelRef>, core_api::CoreError> {
        Err(core_api::CoreError::Execution(
            "command outcome unavailable".into(),
        ))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pr_follow_up_unclassified_start_error_without_acceptance_keeps_the_head_reserved() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let api = Arc::new(FollowUpApi::default());
    let (server, store) =
        open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0", "id":1,
        "method":"initialize", "params":{"clientInfo":{"name":"test","version":"1"}}}),
    )
    .await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let created = super::create_session(&server, &mut connection, 2, "source").await;
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let original = follow_up_plan(&store, directory.path(), session_id).await;
    let server = server.with_model_catalog(Arc::new(UncertainFollowUpCatalog));
    let failed = server
        .advance_automation_run(&original, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert_eq!(failed.status, AutomationRunStatus::Failed, "{failed:?}");
    assert!(failed.turn_id.is_none());
    assert!(failed.event.is_some());
    assert!(
        server
            .threads()
            .read_thread(&ash_protocol::ThreadId::new(session_id).unwrap())
            .await
            .unwrap()
            .turns
            .is_empty()
    );
    store.observe(&failed).await.unwrap();
    drop(connection);
    drop(server);
    drop(store);
    // No receipt plus an unclassified error is insufficient evidence to release a
    // claim. Even a healthy execution owner after restart must deduplicate this head.
    let (server, store) = open_follow_up_server(profile.path(), directory.path(), api).await;
    let recovered = server
        .advance_automation_run(&original, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert_eq!(recovered, failed);
    let next = store
        .run_now("follow-up", "same-head", ash_automation::now().unwrap())
        .await
        .unwrap();
    let skipped = server
        .advance_automation_run(&next, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert_eq!(skipped.status, AutomationRunStatus::Skipped);
    assert!(skipped.turn_id.is_none());
    assert!(
        server
            .threads()
            .read_thread(&ash_protocol::ThreadId::new(session_id).unwrap())
            .await
            .unwrap()
            .turns
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pr_follow_up_restart_recovers_the_original_turn_and_next_poll_deduplicates_the_head() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let api = Arc::new(FollowUpApi::default());
    let open = async || {
        let runtime = Arc::new(
            crate::LocalProfileRuntime::open(profile.path())
                .await
                .unwrap(),
        );
        let store = runtime.automation_store();
        let server = crate::open_app_server(
            crate::AppServerOptions::new(profile.path())
                .with_profile_runtime(runtime)
                .with_dir_root(directory.path())
                .with_agent_model_service(Arc::new(crate::local::ProviderModelService::new(
                    Arc::new(super::EchoModel),
                )))
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
        .with_github_accounts(Arc::new(FollowUpAccounts::default()))
        .with_github_provider(Arc::new(FollowUpAccounts::default()), api.clone())
        .unwrap();
        (server, store)
    };
    let (server, store) = open().await;
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":1, "method":"initialize", "params":{"clientInfo":{"name":"test","version":"1"}}
        }),
    ).await;
    assert_eq!(
        initialized["result"]["capabilities"]["contracts"]["automationConditions"]["version"],
        1
    );

    let created = super::create_session(&server, &mut connection, 2, "source").await;
    let session_id = created["result"]["session"]["sessionId"]
        .as_str()
        .unwrap()
        .to_owned();
    let original = follow_up_plan(&store, directory.path(), &session_id).await;
    let first = server
        .advance_automation_run(&original, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert!(first.turn_id.is_some(), "{first:?}");
    assert_eq!(
        first.session_id.as_ref().map(|id| id.as_str()),
        Some(session_id.as_str())
    );
    // Simulate losing the scheduler observation after the Turn was accepted. Only the event reservation is saved.
    assert!(store.get_run(&original.id).await.unwrap().turn_id.is_none());
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut observed = first.clone();
    while !observed.status.is_finished() && Instant::now() < deadline {
        observed = server
            .advance_automation_run(&original, ash_automation::now().unwrap())
            .await
            .unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(observed.status, AutomationRunStatus::Completed);
    drop(connection);
    drop(server);
    drop(store);
    let (server, store) = open().await;
    let recovered = server
        .advance_automation_run(&original, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert_eq!(recovered.turn_id, first.turn_id);
    assert_eq!(recovered.status, AutomationRunStatus::Completed);
    store.observe(&recovered).await.unwrap();
    let next = store
        .run_now("follow-up", "same-head", ash_automation::now().unwrap())
        .await
        .unwrap();
    let skipped = server
        .advance_automation_run(&next, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert_eq!(skipped.status, AutomationRunStatus::Skipped);
    assert!(skipped.turn_id.is_none());
    store.observe(&skipped).await.unwrap();
    api.head.store(1, std::sync::atomic::Ordering::SeqCst);
    let next = store
        .run_now("follow-up", "new-head", ash_automation::now().unwrap())
        .await
        .unwrap();
    let dispatched = server
        .advance_automation_run(&next, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert!(dispatched.turn_id.is_some());
    assert_ne!(dispatched.turn_id, recovered.turn_id);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pr_follow_up_stop_during_provider_read_prevents_any_agent_turn() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&directory.path().join("automation.db"))
            .await
            .unwrap(),
    );
    let api = Arc::new(FollowUpApi::default());
    let server = server()
        .await
        .with_automation_store(store.clone())
        .with_github_accounts(Arc::new(FollowUpAccounts::default()))
        .with_github_provider(Arc::new(FollowUpAccounts::default()), api.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = super::create_session(&server, &mut connection, 2, "source").await;
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let run = follow_up_plan(&store, directory.path(), session_id).await;
    let stopping_store = store.clone();
    let run_id = run.id.clone();
    *api.before_checks.lock().unwrap() = Some(Box::pin(async move {
        stopping_store.stop_run(&run_id).await.unwrap();
    }));
    let observed = server
        .advance_automation_run(&run, ash_automation::now().unwrap())
        .await
        .unwrap();
    assert_eq!(observed.status, AutomationRunStatus::Stopped);
    assert!(observed.turn_id.is_none());
    assert!(store.get_run(&run.id).await.unwrap().event.is_none());
    store.observe(&observed).await.unwrap();
    let deleted = call(
        &server,
        &mut connection,
        json!({
            "jsonrpc":"2.0", "id":3, "method":"session/request", "params":{"commandId":"delete-source", "sessionId":session_id, "request":{"type":"delete"}}
        }),
    ).await;
    assert!(deleted.get("error").is_none(), "{deleted}");
    assert_eq!(
        store.list().await.unwrap()[0].status,
        ash_protocol::AutomationStatus::Paused
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pr_follow_up_stops_the_accepted_turn_without_starting_another() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&directory.path().join("automation.db"))
            .await
            .unwrap(),
    );
    let server = super::server_with_model(Arc::new(super::AppServerInteractiveModel::default()))
        .await
        .with_tool_service(
            Arc::new(super::AppServerInteractiveTool),
            Arc::new(super::ShellTestPolicy),
        )
        .with_automation_store(store.clone())
        .with_github_accounts(Arc::new(FollowUpAccounts::default()))
        .with_github_provider(
            Arc::new(FollowUpAccounts::default()),
            Arc::new(FollowUpApi::default()),
        )
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = super::create_session(&server, &mut connection, 2, "source").await;
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let run = follow_up_plan(&store, directory.path(), session_id).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut observed = run;
    while observed.status != AutomationRunStatus::NeedsInput && Instant::now() < deadline {
        observed = server
            .advance_automation_run(&observed, ash_automation::now().unwrap())
            .await
            .unwrap();
        store.observe(&observed).await.unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(observed.status, AutomationRunStatus::NeedsInput);
    let original_turn = observed.turn_id.clone();
    let stopped = call(
        &server,
        &mut connection,
        json!({ "jsonrpc":"2.0", "id":3,
        "method":"automation/stop", "params":{"runId":observed.id} }),
    )
    .await;
    assert!(stopped.get("error").is_none(), "{stopped}");
    let thread = call(
        &server,
        &mut connection,
        json!({ "jsonrpc":"2.0", "id":4,
        "method":"session/thread/read", "params":{"sessionId":session_id,"threadId":session_id} }),
    )
    .await;
    let status = thread["result"]["thread"]["turns"]
        .as_array()
        .unwrap()
        .iter()
        .find(|turn| turn["turnId"] == json!(original_turn))
        .unwrap()["status"]
        .as_str()
        .unwrap();
    assert!(
        ["cancelling", "interrupted"].contains(&status),
        "stop must reach the Turn before a scheduler tick: {thread}"
    );

    while !observed.status.is_finished() && Instant::now() < deadline {
        observed = server
            .advance_automation_run(&observed, ash_automation::now().unwrap())
            .await
            .unwrap();
        store.observe(&observed).await.unwrap();
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(observed.status, AutomationRunStatus::Stopped);
    assert_eq!(observed.turn_id, original_turn);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn pr_follow_up_account_change_during_observation_cannot_grant_a_repair() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(
        AutomationStore::open(&directory.path().join("automation.db"))
            .await
            .unwrap(),
    );
    let api = Arc::new(FollowUpApi::default());
    let accounts = Arc::new(FollowUpAccounts::default());
    let server = server()
        .await
        .with_automation_store(store.clone())
        .with_github_accounts(accounts.clone())
        .with_github_provider(accounts.clone(), api.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = super::create_session(&server, &mut connection, 2, "source").await;
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let run = follow_up_plan(&store, directory.path(), session_id).await;
    *api.before_checks.lock().unwrap() = Some(Box::pin(async move {
        accounts
            .revision
            .store(1, std::sync::atomic::Ordering::SeqCst);
    }));
    let error = server
        .advance_automation_run(&run, ash_automation::now().unwrap())
        .await
        .unwrap_err();
    assert!(error.contains("account changed"), "{error}");
    assert!(store.get_run(&run.id).await.unwrap().event.is_none());
    let thread = call(
        &server,
        &mut connection,
        json!({ "jsonrpc":"2.0", "id":3,
        "method":"session/thread/read", "params":{"sessionId":session_id,"threadId":session_id} }),
    )
    .await;
    assert_eq!(thread["result"]["thread"]["turns"], json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_verification_reads_only_linked_ci_and_detects_new_heads() {
    use ash_protocol::WorkflowCheckState as Check;
    use std::sync::atomic::Ordering;
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let api = Arc::new(FollowUpApi::default());
    let (server, _) = open_follow_up_server(profile.path(), directory.path(), api.clone()).await;
    let mut connection = server.connection();
    super::initialize_directory_test_connection(&server, &mut connection).await;
    let created = super::create_session(&server, &mut connection, 2, "ci-test").await;
    let root =
        ash_protocol::ThreadId::new(created["result"]["session"]["sessionId"].as_str().unwrap())
            .unwrap();
    let roots = std::slice::from_ref(&root);
    let history = ash_state::SqliteThreadStore::open(profile.path().join("state.sqlite3"))
        .await
        .unwrap();
    let repo = github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    assert_eq!(
        server.workflow_ci(roots, None, None).await,
        Err(Check::Invalid)
    );
    history.attach_pull_request(&root, &repo, 7).await.unwrap();
    let first = server.workflow_ci(roots, None, None).await.unwrap();
    assert_eq!(
        (first.state, first.heads),
        (Check::Failed, vec!["a".repeat(40)])
    );
    api.green.store(true, Ordering::SeqCst);
    let green = server.workflow_ci(roots, None, None).await.unwrap();
    assert_eq!(green.state, Check::Passed);
    assert_eq!(first.binding, green.binding);
    let actions = ash_protocol::WorkflowActionsPolicy {
        pr_gate: None,
        request_review: None,
        workflow: "perf.yml".into(),
        artifact: "ash-retest".into(),
        merge: ash_protocol::WorkflowMergePolicy::Never,
        push: false,
    };
    let report = server
        .workflow_ci(roots, None, Some(&actions))
        .await
        .unwrap();
    let identity = report.actions.unwrap();
    assert!(!identity.writable, "a reference is not a produced PR");
    assert_eq!(identity.run_id.as_deref(), Some("23"));
    assert_eq!(identity.artifact_id.as_deref(), Some("41"));
    assert_eq!(report.report.unwrap().unwrap().0, 1380);
    let mut check = ash_protocol::WorkflowReportCheck {
        name: "build".into(),
        app_slug: "bench".into(),
    };
    *api.workflow_report.lock().unwrap() =
        Some(json!({"version":1,"headSha":"a".repeat(40),"p95Ms":1499}).to_string());
    let report = server
        .workflow_ci(roots, Some(&check), None)
        .await
        .unwrap()
        .report
        .unwrap()
        .unwrap();
    assert_eq!(report.0, 1499);
    check.app_slug = "other".into();
    assert_eq!(
        server
            .workflow_ci(roots, Some(&check), None)
            .await
            .unwrap()
            .report,
        Some(Err(Check::Invalid))
    );
    check.app_slug = "bench".into();
    api.head.store(1, Ordering::SeqCst);
    let updated = server.workflow_ci(roots, None, None).await.unwrap();
    assert_ne!(first.binding, updated.binding);
    assert_eq!(first.origin, updated.origin);
    assert_eq!(
        server
            .workflow_ci(roots, Some(&check), None)
            .await
            .unwrap()
            .report,
        Some(Err(Check::Invalid))
    );
    history.attach_pull_request(&root, &repo, 8).await.unwrap();
    assert_eq!(
        server.workflow_ci(roots, None, None).await,
        Err(Check::Invalid)
    );
    assert_eq!(api.merges.load(Ordering::SeqCst), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_steps_actions_wait_for_authority_and_merge_exactly_once() {
    use ash_protocol::{CommandId, WorkflowRecord};
    use std::sync::atomic::Ordering;
    for (policy, approved, requires_confirmation, scenario) in [
        ("automatic", true, false, ""),
        ("automatic", false, true, ""),
        ("confirm", true, true, ""),
        ("automatic", true, false, "review"),
        ("automatic", true, false, "lost"),
        ("automatic", true, false, "existing"),
        ("automatic", true, false, "stale"),
        ("automatic", true, false, "conflict"),
        ("automatic", true, false, "behind"),
        ("automatic", true, false, "advance"),
        ("automatic", true, false, "rewrite"),
    ] {
        let profile = tempfile::tempdir().unwrap();
        let directory = tempfile::tempdir().unwrap();
        let api = Arc::new(FollowUpApi::default());
        api.green.store(true, Ordering::SeqCst);
        api.approved.store(approved, Ordering::SeqCst);
        let runtime = Arc::new(
            crate::LocalProfileRuntime::open(profile.path())
                .await
                .unwrap(),
        );
        let catalog = runtime.workflow_catalog().unwrap();
        let (server, _) = follow_up_server_with_runtime(
            profile.path(),
            directory.path(),
            api.clone(),
            runtime.clone(),
        )
        .await;
        let mut connection = server.connection();
        super::initialize_directory_test_connection(&server, &mut connection).await;
        let created = super::create_session(&server, &mut connection, 2, "source").await;
        let id = created["result"]["session"]["sessionId"].as_str().unwrap();
        let thread = super::create_thread(&server, &mut connection, 3, "thread", id, 1).await;
        let tid = thread["result"]["value"]["threadId"].as_str().unwrap();
        let turn=call(&server,&mut connection,json!({"jsonrpc":"2.0","id":4,"method":"session/request","params":{
            "commandId":"start","sessionId":id,"request":{"type":"startTurn","threadId":tid,"expectedSequence":1,
            "input":[{"type":"text","text":"verify"}]}}})).await;
        assert!(turn["result"]["value"]["turnId"].is_string(), "{turn}");
        super::wait_for_latest_turn(&server, tid, ash_protocol::TurnStatus::Completed).await;
        let history = ash_state::SqliteThreadStore::open(profile.path().join("state.sqlite3"))
            .await
            .unwrap();
        let repo =
            github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
        history
            .record_pull_request(&ash_protocol::ThreadId::new(id).unwrap(), &repo, 7)
            .await
            .unwrap();
        let source = json!({"type":"session","sessionId":id,"threadId":tid});
        let main: WorkflowRecord = serde_json::from_value(
            json!({"workflowId":"release","revision":1,"sessionId":"main","threadId":"main",
            "definition":{"name":"Release","goal":"Verify","projectIds":[],"targets":[source]}}),
        )
        .unwrap();
        catalog
            .commit(&CommandId::new("main").unwrap(), &main)
            .await
            .unwrap();
        let initial=ash_projects::WorkflowStep::new(main.workflow_id.clone(),CommandId::new("publish").unwrap(),
            serde_json::from_value(json!({"source":source,"ciSources":[source],
                "actions":{"workflow":if scenario.is_empty() {"perf.yml"} else {"blocking-ci.yml"},
                    "artifact":if scenario.is_empty() {"ash-retest"} else {"ash-workflow-retest"},
                    "push":false,"merge":policy,"prGate":!scenario.is_empty(),"requestReview":matches!(scenario,"review"|"existing"|"lost")},
                "repair":{"source":source,"maxAttempts":1},
                "automatic":true,"objective":"Ship","maxP95Ms":1400,
                "destination":{"type":"session","projectId":null,"root":null,"team":{"teamId":"docs","revision":1}}
            })).unwrap());
        catalog.insert_step(&main, &initial).await.unwrap();
        let load = async || catalog.steps(&main.workflow_id).await.unwrap().remove(0);
        let advance = async || {
            server
                .claim_workflow_step(catalog, load().await, None)
                .await
                .unwrap()
        };
        assert!(advance().await.is_none());
        let obs = load().await.observation.unwrap();
        assert_eq!(obs.checks.p95_ms, Some(1380));
        let evidence = obs.actions.unwrap();
        assert!(evidence.writable);
        if !scenario.is_empty() {
            assert_eq!(evidence.pr.unwrap().tested_merge, Some("e".repeat(40)));
        }
        assert!(load().await.publication.authorized_origin.is_none());
        let mut host = server.product_host_connection();
        initialize(&server, &mut host).await;
        let mut sequence = 4;
        let mut decide = async |action: serde_json::Value| {
            sequence += 1;
            call(&server,&mut host,json!({"jsonrpc":"2.0","id":sequence,"method":"workflow/step","params":{
                "workflowId":"release","stepId":"publish","expectedRevision":load().await.revision,"action":action
            }})).await
        };
        let head = "a".repeat(40);
        let version = obs.version;
        let confirm = json!({"type":"confirmMerge","version":version,"head":head});
        assert!(decide(confirm.clone()).await["error"].is_object());
        assert!(
            decide(json!({"type":"authorizePublication","version":version,"head":"b".repeat(40)}))
                .await["error"]
                .is_object()
        );
        let auth =
            decide(json!({"type":"authorizePublication","version":version,"head":head})).await;
        assert!(auth["result"].is_object(), "{auth}");
        let accept =
            decide(json!({"type":"accept","version":version,"p95Ms":null,"report":null})).await;
        assert!(accept["result"].is_object(), "{accept}");
        *api.scenario.lock().unwrap() = scenario;
        if !scenario.is_empty() {
            use ash_protocol::{WorkflowIntervention as Reason, WorkflowPrState as State};
            let claim = advance().await;
            let saved = load().await;
            assert!(
                saved.evidence.is_none() && saved.accepted_checks.is_none(),
                "{saved:?}"
            );
            let read = saved.observation.unwrap();
            if matches!(scenario, "advance" | "rewrite") {
                assert_eq!(
                    read.checks.report,
                    Some(ash_protocol::WorkflowCheckState::Invalid)
                );
                assert_eq!(read.checks.p95_ms, None);
            }
            let pr = read.actions.unwrap().pr.unwrap();
            let (expected, reason) = match scenario {
                "review" | "existing" | "lost" => (State::ChangesRequested, None),
                "conflict" => (State::Conflict, None),
                "behind" => (State::Behind, None),
                "advance" => (State::BaseChanged, None),
                "rewrite" => (State::BaseRewritten, Some(Reason::BaseRewritten)),
                _ => (State::AwaitingReview, Some(Reason::ReviewRequired)),
            };
            assert_eq!(pr.state, expected);
            assert_eq!(saved.repair.intervention, reason);
            assert_eq!(claim.is_some(), reason.is_none());
            assert_eq!(saved.repair.pending.is_some(), reason.is_none());
            assert_eq!(saved.repair.attempts, u8::from(reason.is_none()));
            assert!(advance().await.is_none());
            assert_eq!(load().await.repair.attempts, saved.repair.attempts);
            if matches!(scenario, "advance" | "review" | "existing" | "lost") {
                server
                    .execute_workflow_step(catalog, claim.unwrap(), true)
                    .await
                    .unwrap();
                assert_eq!(load().await.repair.intervention, None);
                super::wait_for_latest_turn(&server, tid, ash_protocol::TurnStatus::Completed)
                    .await;
                // The replacement has returned but the remote still reports the old head.
                assert!(advance().await.is_none());
                assert!(load().await.repair.pending.is_some());
                api.head.store(1, Ordering::SeqCst);
                if scenario == "advance" {
                    *api.scenario.lock().unwrap() = "fixed";
                }
                assert!(advance().await.is_none());
                if scenario != "advance" {
                    let awaiting = load().await;
                    assert_eq!(
                        awaiting.publication.review_request_head,
                        Some("b".repeat(40)),
                        "{awaiting:?}"
                    );
                    assert!(awaiting.evidence.is_none());
                    assert!(advance().await.is_none());
                    assert_eq!(
                        api.requests_sent.load(Ordering::SeqCst),
                        usize::from(scenario != "existing")
                    );
                    assert_eq!(api.merges.load(Ordering::SeqCst), 0);
                    let version = awaiting.observation.unwrap().version;
                    assert!(
                        decide(
                            json!({"type":"accept","version":version,"p95Ms":null,"report":null})
                        )
                        .await["error"]
                            .is_object()
                    );
                    if scenario == "lost" {
                        assert_eq!(
                            awaiting.repair.intervention,
                            Some(Reason::ReviewUnconfirmed)
                        );
                        assert!(decide(json!({"type":"check"})).await["result"].is_object());
                        assert!(advance().await.is_none());
                        assert_eq!(api.requests_sent.load(Ordering::SeqCst), 1);
                        assert_eq!(
                            load().await.repair.intervention,
                            Some(Reason::ReviewRequired)
                        );
                        continue;
                    }
                    *api.scenario.lock().unwrap() = "approved";
                    assert!(advance().await.is_none());
                }
                let fixed = load().await;
                assert!(
                    fixed.repair.pending.is_none() && fixed.repair.intervention.is_none(),
                    "{fixed:?}"
                );
                assert!(fixed.evidence.is_none());
                let fresh = fixed.observation.unwrap();
                assert_ne!(fresh.version, version);
                assert_eq!(fresh.checks.heads, ["b".repeat(40)]);
                assert_eq!(
                    fresh.actions.unwrap().pr.unwrap().tested_merge,
                    Some("f".repeat(40))
                );
                assert!(
                    decide(json!({"type":"accept","version":version,"p95Ms":null,"report":null}))
                        .await["error"]
                        .is_object()
                );
                let accept = decide(
                    json!({"type":"accept","version":fresh.version,"p95Ms":null,"report":null}),
                )
                .await;
                assert!(accept["result"].is_object(), "{accept}");
            }
            assert_eq!(api.merges.load(Ordering::SeqCst), 0);
            continue;
        }
        assert!(advance().await.is_none());
        if requires_confirmation {
            assert_eq!(api.merges.load(Ordering::SeqCst), 0);
            let pending = load().await;
            assert!(pending.publication.merge_notified, "{pending:?}");
            assert!(advance().await.is_none());
            assert_eq!(load().await.revision, pending.revision);
            let confirmed = decide(confirm).await;
            assert!(confirmed["result"].is_object(), "{confirmed}");
            assert!(advance().await.is_none());
        }
        assert_eq!(load().await.publication.merged, Some(head));
        assert!(advance().await.unwrap().dispatch.is_some());
        assert!(advance().await.unwrap().dispatch.is_some());
        assert_eq!(api.merges.load(Ordering::SeqCst), 1);
    }
}

#[path = "../../../test/fixtures/workflow_github.rs"]
mod workflow_github;

/// Read a real report through the GitHub extension and the coordinator. Never
/// authorize publication, request a review, accept the upstream or dispatch.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires gh login, ASH_WORKFLOW_GITHUB_PR and ASH_WORKFLOW_MAX_P95_MS"]
async fn live_workflow_acceptance() {
    use ash_protocol::{CommandId, WorkflowCheckState as Check, WorkflowRecord};
    let input = std::env::var("ASH_WORKFLOW_GITHUB_PR").unwrap();
    let (project, n) = input.split_once('#').unwrap();
    let (owner, name) = project.split_once('/').unwrap();
    let number = n.parse::<u64>().unwrap();
    let repo = github::Repository::new("github.com".into(), owner.into(), name.into()).unwrap();
    let limit = std::env::var("ASH_WORKFLOW_MAX_P95_MS")
        .unwrap()
        .parse::<u32>()
        .unwrap();
    let workflow = std::env::var("ASH_WORKFLOW_ACTIONS_FILE").unwrap();
    let artifact = std::env::var("ASH_WORKFLOW_ARTIFACT").unwrap();
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let api = Arc::new(github_extension::ApiProvider::new(
        Arc::new(FollowUpAccounts::default()),
        Arc::new(workflow_github::LiveRead::default()),
    ));
    let runtime = Arc::new(
        crate::LocalProfileRuntime::open(profile.path())
            .await
            .unwrap(),
    );
    let catalog = runtime.workflow_catalog().unwrap();
    let (server, _) =
        follow_up_server_with_runtime(profile.path(), directory.path(), api, runtime.clone()).await;
    let mut connection = server.connection();
    super::initialize_directory_test_connection(&server, &mut connection).await;
    let created = super::create_session(&server, &mut connection, 2, "live").await;
    let id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = super::create_thread(&server, &mut connection, 3, "verification", id, 1).await;
    let tid = thread["result"]["value"]["threadId"].as_str().unwrap();
    let turn=call(&server,&mut connection,json!({"jsonrpc":"2.0","id":4,"method":"session/request","params":{
        "commandId":"start","sessionId":id,"request":{"type":"startTurn","threadId":tid,"expectedSequence":1,
        "input":[{"type":"text","text":"read evidence"}]}}})).await;
    assert!(turn["result"]["value"]["turnId"].is_string());
    super::wait_for_latest_turn(&server, tid, ash_protocol::TurnStatus::Completed).await;
    let history = ash_state::SqliteThreadStore::open(profile.path().join("state.sqlite3"))
        .await
        .unwrap();
    history
        .attach_pull_request(&ash_protocol::ThreadId::new(id).unwrap(), &repo, number)
        .await
        .unwrap();
    let source = json!({"type":"session","sessionId":id,"threadId":tid});
    let main: WorkflowRecord = serde_json::from_value(
        json!({"workflowId":"verify","revision":1,"sessionId":"main","threadId":"main",
        "definition":{"name":"Retest","goal":"Verify","projectIds":[],"targets":[source]}}),
    )
    .unwrap();
    catalog
        .commit(&CommandId::new("main").unwrap(), &main)
        .await
        .unwrap();
    let step=ash_projects::WorkflowStep::new(main.workflow_id.clone(),CommandId::new("observe").unwrap(),
        serde_json::from_value(json!({"source":source,"ciSources":[source],"actions":{"workflow":workflow,"artifact":artifact,"push":false,"merge":"never","prGate":true},
        "automatic":false,"objective":"Check evidence","maxP95Ms":limit,"destination":{"type":"session","projectId":null,"root":null,"team":{"teamId":"qa","revision":1}}})).unwrap());
    catalog.insert_step(&main, &step).await.unwrap();
    assert!(
        server
            .claim_workflow_step(catalog, step, None)
            .await
            .unwrap()
            .is_none()
    );
    let saved = catalog.steps(&main.workflow_id).await.unwrap().remove(0);
    assert!(
        saved.target.is_none()
            && saved.dispatch.is_none()
            && saved.evidence.is_none()
            && saved.publication.authorized_origin.is_none()
    );
    let obs = saved.observation.unwrap();
    let actions = obs.actions.expect("missing GitHub evidence");
    assert!(!actions.writable);
    println!(
        "PR {input}, head {:?}, run {:?}, artifact {:?}, p95 {:?} ms, limit {limit} ms, report {:?}, CI {:?}, PR {:?}, intervention {:?}",
        obs.checks.heads,
        actions.run_id,
        actions.artifact_id,
        obs.checks.p95_ms,
        obs.checks.report,
        obs.checks.ci,
        actions.pr.as_ref().map(|p| p.state),
        saved.repair.intervention
    );
    let ms = obs
        .checks
        .p95_ms
        .expect("no measured value on the current head and base");
    assert!(actions.artifact_id.is_some() && obs.report_digest.is_some());
    assert_eq!(
        obs.checks.report,
        Some(if ms <= limit {
            Check::Passed
        } else {
            Check::Failed
        })
    );
    if let Ok(expected) = std::env::var("ASH_WORKFLOW_EXPECT_HEAD") {
        assert_eq!(obs.checks.heads, [expected]);
    }
}

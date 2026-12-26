use crate::AppServer;
use ash_async_utils::CancellationSource;
use ash_async_utils::CancellationToken;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_model_provider::EchoModel;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn project_memory_from_message_keeps_verified_source_and_user_ownership() {
    use ash_protocol::CommandId;
    use ash_protocol::ProjectId;
    use ash_protocol::ThreadItem;

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite");
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_local_projects(&path)
    .await
    .unwrap()
    .with_local_memories(&path)
    .await
    .unwrap();
    let mut host = server.product_host_connection();
    let mut request_id = 0;
    let mut call = async |method: &str, params: Value| {
        request_id += 1;
        crate::tests::call(
            &server,
            &mut host,
            json!({"jsonrpc":"2.0","id":request_id,"method":method,"params":params}),
        )
        .await
    };
    assert!(
        call(
            "initialize",
            json!({"clientInfo":{"name":"test","version":"1"}})
        )
        .await
        .get("result")
        .is_some()
    );
    let created = call(
        "session/create",
        json!({
            "commandId":"create-session", "access":"workspace", "title":"Project work", "executionTarget":null,
        }),
    ).await;
    assert!(created.get("result").is_some(), "{created}");
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let created = call(
        "session/request",
        json!({
            "commandId":"create-thread", "sessionId":session_id, "request":{"type":"createThread","title":"root"},
        }),
    ).await;
    let thread_id = created["result"]["value"]["threadId"].as_str().unwrap();
    let thread = ash_protocol::ThreadId::new(thread_id).unwrap();
    let sequence = server
        .threads()
        .read_thread(&thread)
        .await
        .unwrap()
        .sequence;
    let started = call(
        "session/request",
        json!({
            "commandId":"start-turn", "sessionId":session_id, "request":{
                "type":"startTurn", "threadId":thread_id, "expectedSequence":sequence,
                "input":[{"type":"text","text":"The demo uses the violet sample."}],
            },
        }),
    )
    .await;
    assert!(started.get("result").is_some(), "{started}");
    let snapshot = server.threads().read_thread(&thread).await.unwrap();
    let (turn, item) = snapshot
        .items
        .iter()
        .find_map(|item| match item {
            ThreadItem::UserMessage {
                item_id, turn_id, ..
            } => Some((turn_id, item_id)),
            _ => None,
        })
        .unwrap();
    let project = ProjectId::new("demo").unwrap();
    let coordinator = server.projects.as_ref().unwrap();
    for (command_id, expected_revision, command) in [
        (
            "create-project",
            0,
            ash_projects::ProjectCommand::Create {
                repository_urls: Vec::new(),
                issue_team_id: None,
                scope: Some(ash_projects::ProjectScope::Code),
                icon: None,
                color: None,
                name: "Demo".into(),
                description: String::new(),
                materials: Vec::new(),
            },
        ),
        (
            "link-session",
            1,
            ash_projects::ProjectCommand::LinkSession {
                session_id: snapshot.session_id.clone(),
            },
        ),
    ] {
        coordinator
            .apply(ash_projects::ProjectCommandRequest {
                command_id: CommandId::new(command_id).unwrap(),
                project_id: project.clone(),
                expected_revision,
                command,
            })
            .unwrap();
    }

    let origin = json!({"sessionId":session_id,"threadId":thread_id,"turnId":turn,"itemId":item});
    let scope = json!({"type":"project","projectId":"demo"});
    let add = json!({
        "commandId":"remember", "memoryId":"demo-note", "scope":scope,
        "title":"Demo sample", "body":"The demo uses the violet sample.", "origin":origin,
    });
    let mut forged = add.clone();
    forged["origin"]["itemId"] = json!("nonexistent-item");
    assert_eq!(
        call("memory/add", forged).await["error"]["message"],
        "InvalidParams"
    );
    let saved = call("memory/add", add.clone()).await;
    assert_eq!(
        saved["result"]["memory"]["source"]["userFromTurn"], origin,
        "{saved}"
    );
    assert_eq!(
        call("memory/add", add).await["result"]["disposition"],
        "replayed"
    );
    let edited = call(
        "memory/update",
        json!({
            "commandId":"edit", "memoryId":"demo-note", "scope":scope,
            "expectedRevision":1, "title":"Demo sample", "body":"Use the violet sample for demos.",
        }),
    )
    .await;
    assert_eq!(
        edited["result"]["memory"]["source"]["userFromTurn"], origin,
        "{edited}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_project_memory_requires_the_agents_profile_connection() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite");
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_local_projects(&path)
    .await
    .unwrap()
    .with_local_memories(&path)
    .await
    .unwrap();
    let mut agents = server.agents_gateway_connection();
    let mut ide = server.product_host_connection();
    let mut id = 0;
    let mut call = async |host: &mut crate::server::ConnectionState, method, params| {
        id += 1;
        crate::tests::call(
            &server,
            host,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await
    };
    for host in [&mut agents, &mut ide] {
        assert!(
            call(
                host,
                "initialize",
                json!({"clientInfo":{"name":"test","version":"1"}})
            )
            .await
            .get("result")
            .is_some()
        );
    }
    let project_id = "chat-project";
    let created = call(
        &mut agents,
        "project/create",
        json!({
            "commandId":"create-project","projectId":project_id,"scope":"chat",
            "name":"Chat project","description":"","materials":[]
        }),
    )
    .await;
    assert!(created.get("result").is_some(), "{created}");
    let scope = json!({"type":"chatProject","projectId":project_id});
    let add = json!({
        "commandId":"remember-chat","memoryId":"chat-note","scope":scope,
        "title":"Chat decision","body":"Use the golden sample"
    });
    assert_eq!(
        call(&mut ide, "memory/add", add.clone()).await["error"]["message"],
        "PermissionRequired"
    );
    assert_eq!(
        call(&mut agents, "memory/add", add).await["result"]["memory"]["scope"],
        scope
    );
    let read = json!({"scope":scope,"memoryId":"chat-note"});
    assert_eq!(
        call(&mut ide, "memory/read", read.clone()).await["error"]["message"],
        "PermissionRequired"
    );
    assert_eq!(
        call(&mut agents, "memory/read", read).await["result"]["body"],
        "Use the golden sample"
    );
    let citation = call(
        &mut agents,
        "memory/search",
        json!({"scope":scope,"query":"golden"}),
    )
    .await["result"]["matches"][0]["citation"]
        .clone();
    assert_eq!(citation["namespace"], "chat");
    assert_eq!(
        call(
            &mut ide,
            "memory/citation/read",
            json!({"citation":citation})
        )
        .await["error"]["message"],
        "PermissionRequired"
    );
    // A Code session may also save project memories for a project created in Chat.
    assert!(
        call(
            &mut agents,
            "memory/list",
            json!({"scope":{"type":"project","projectId":project_id}})
        )
        .await
        .get("result")
        .is_some()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn memory_requests_forward_cancellation_and_only_notify_committed_writes() {
    for revision in [0, 1] {
        let root = tempfile::tempdir().unwrap();
        let server = AppServer::new(
            Arc::new(ThreadController::with_store(Arc::new(
                InMemoryThreadStore::default(),
            ))),
            Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap()
        .with_ephemeral_environment_state()
        .with_local_memories(&root.path().join("state.sqlite"))
        .await
        .unwrap();
        let mut host = server.product_host_connection();
        server
            .initialize(
                &mut host,
                &json!({"clientInfo":{"name":"test","version":"1"},"capabilities":{}}),
            )
            .unwrap();
        let notifications = server.connection_notifications(&host);
        // Enter the real dispatcher directly: handle_json's initial cancellation check must not
        // mask a missing token in the Memory handler or domain call.
        let mut dispatch = async |method: &str, params: Value, cancellation: &CancellationToken| {
            let mut request = serde_json::from_value(
                json!({"jsonrpc":"2.0","id":2,"method":method,"params":params}),
            )
            .unwrap();
            let now = std::time::Instant::now();
            let timing = super::super::RequestTiming {
                received: now,
                admitted: now,
                executing: now,
            };
            Box::pin(server.dispatch_request(
                &mut host,
                &mut request,
                cancellation,
                None,
                timing,
                None,
            ))
            .await
            .map(|reply| serde_json::to_value(reply).unwrap())
        };
        let active = CancellationSource::new();
        let seed = json!({"commandId":"seed","memoryId":"decision","scope":{"type":"profile"},"title":"Decision","body":"Original fact"});
        if revision == 1 {
            dispatch("memory/add", seed.clone(), &active.token())
                .await
                .unwrap();
            assert_eq!(notifications.drain().len(), 1);
        }
        let service = server.memories.as_ref().unwrap();
        let snapshot = async || {
            service
                .list(memories::ListMemoriesRequest {
                    scope: memories::MemoryScope::Profile,
                    cursor: None,
                    limit: 10,
                })
                .await
                .unwrap()
        };
        let before = snapshot().await;
        let (method, params) = if revision == 0 {
            ("memory/add", seed)
        } else {
            (
                "memory/update",
                json!({"commandId":"update","memoryId":"decision","scope":{"type":"profile"},"expectedRevision":1,"title":"Decision","body":"Updated fact"}),
            )
        };
        let cancelled = CancellationSource::new();
        cancelled.cancel();
        let error = dispatch(method, params.clone(), &cancelled.token())
            .await
            .unwrap_err();
        assert_eq!(error.code, -32800);
        assert_eq!(error.message, super::AppServerErrorName::RequestCancelled);
        assert_eq!(snapshot().await, before);
        assert!(notifications.drain().is_empty());
        if revision == 1 {
            assert_eq!(
                service
                    .read(memories::ReadMemoryRequest {
                        scope: memories::MemoryScope::Profile,
                        memory_id: memories::MemoryId::new("decision").unwrap(),
                    })
                    .await
                    .unwrap()
                    .body,
                "Original fact"
            );
        }
        let saved = dispatch(method, params.clone(), &active.token())
            .await
            .unwrap();
        assert_eq!(saved["disposition"], "committed");
        assert_eq!(saved["memory"]["revision"], revision + 1);
        assert_eq!(notifications.drain().len(), 1);
        let replay = dispatch(method, params, &active.token()).await.unwrap();
        assert_eq!(replay["disposition"], "replayed");
        assert!(notifications.drain().is_empty());
    }
}

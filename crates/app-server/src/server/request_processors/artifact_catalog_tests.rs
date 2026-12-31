use super::ArtifactCatalogRequestProcessor;
use super::ConnectionAuthority;
use super::artifact_catalog_error;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::fs::FsDirectoryTarget;
use ash_artifact_catalog::ArtifactCatalogError;
use ash_artifact_catalog::NATIVE_ARTIFACT_CLIENT;
use ash_artifact_catalog::SqliteArtifactCatalog;
use ash_core::CreateThreadRequest;
use ash_core::StartTurnRequest;
use ash_core::ThreadController;
use ash_protocol::AgentId;
use ash_protocol::CommandId;
use ash_protocol::ModelId;
use ash_protocol::ModelRef;
use ash_protocol::ProviderId;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::TurnInstructions;
use ash_protocol::UserInput;
use ash_state::SqliteThreadStore;
use serde_json::Value;
use serde_json::json;
use std::path::Path;
use std::sync::Arc;

fn registration() -> Value {
    json!({"clientId":"ui", "file":{
        "id":"a".repeat(64), "resource":"ash-profile:/generated/review.md",
        "title":"评审", "contentType":"text/markdown",
        "source":{"providerId":"provider", "accountId":null, "sessionId":"session",
            "threadId":"thread", "itemId":"item", "partId":"part"}
    }})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_catalog_processor_enforces_product_host_and_unavailable_errors() {
    let directory = tempfile::tempdir().unwrap();
    let configured = ArtifactCatalogRequestProcessor::new(
        Arc::new(
            SqliteArtifactCatalog::open(&directory.path().join("state.sqlite"))
                .await
                .unwrap(),
        ),
        None,
    );
    let unavailable = ArtifactCatalogRequestProcessor::default();
    let updates = super::UpdateBroker::default();
    for processor in [&configured, &unavailable] {
        for authority in [
            ConnectionAuthority::Client,
            ConnectionAuthority::Browser,
            ConnectionAuthority::RemoteHost,
        ] {
            for error in [
                processor
                    .remove_document(authority, &json!({}), &updates)
                    .unwrap_err(),
                processor
                    .register(authority, &registration(), &updates)
                    .await
                    .unwrap_err(),
                processor
                    .list(authority, &json!({"clientId":"ui"}))
                    .await
                    .unwrap_err(),
            ] {
                assert_eq!(error.code, -32001);
                assert_eq!(error.message, AppServerErrorName::PermissionRequired);
            }
        }
    }
    for error in [
        unavailable
            .register(ConnectionAuthority::ProductHost, &registration(), &updates)
            .await
            .unwrap_err(),
        unavailable
            .list(ConnectionAuthority::ProductHost, &json!({"clientId":"ui"}))
            .await
            .unwrap_err(),
    ] {
        assert_eq!(error.code, -32002);
        assert_eq!(
            error.message,
            AppServerErrorName::ArtifactCatalogUnavailable
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_catalog_notifications_require_initialized_local_product_hosts() {
    let directory = tempfile::tempdir().unwrap();
    let server = crate::tests::server()
        .await
        .with_artifact_catalog(
            Arc::new(
                SqliteArtifactCatalog::open(&directory.path().join("state.sqlite"))
                    .await
                    .unwrap(),
            ),
            directory.path().join("documents"),
            None,
        )
        .await
        .unwrap();
    let mut writer = server.product_host_connection();
    crate::tests::initialize(&server, &mut writer).await;
    let mut denied = [
        server.open_connection(ConnectionAuthority::Client),
        server.open_connection(ConnectionAuthority::Browser),
        server.open_connection(ConnectionAuthority::RemoteHost),
    ];
    for connection in &mut denied {
        crate::tests::initialize(&server, connection).await;
        server.drain_notifications(connection);
    }
    let mut pending = server.product_host_connection();
    let response = crate::tests::call(
        &server,
        &mut writer,
        json!({
            "jsonrpc":"2.0", "id":2, "method":"artifactCatalog/register", "params":registration()
        }),
    )
    .await;
    assert!(response.get("result").is_some(), "{response}");
    let notifications = server
        .drain_notifications(&mut writer)
        .into_iter()
        .map(|value| serde_json::from_str::<Value>(&value).unwrap())
        .filter(|value| value["method"] == "artifactCatalog/changed")
        .collect::<Vec<_>>();
    assert_eq!(
        notifications,
        vec![
            json!({"jsonrpc":"2.0", "method":"artifactCatalog/changed", "params":{"clientId":"ui"}})
        ]
    );
    for connection in &mut denied {
        assert!(server.drain_notifications(connection).is_empty());
    }
    assert!(server.drain_notifications(&mut pending).is_empty());
    for connection in denied {
        server.close_connection(connection).await;
    }
    server.close_connection(pending).await;
    server.close_connection(writer).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_catalog_processor_preserves_metadata_and_structured_errors() {
    let directory = tempfile::tempdir().unwrap();
    let processor = ArtifactCatalogRequestProcessor::new(
        Arc::new(
            SqliteArtifactCatalog::open(&directory.path().join("state.sqlite"))
                .await
                .unwrap(),
        ),
        None,
    );
    let updates = super::UpdateBroker::default();
    let mut request = registration();
    let original = processor
        .register(ConnectionAuthority::ProductHost, &request, &updates)
        .await
        .unwrap();
    assert!(original["file"]["source"]["accountId"].is_null());
    assert!(original["file"]["createdAt"].as_i64().unwrap() > 0);
    request["file"]["title"] = json!("retry metadata");
    assert_eq!(
        processor
            .register(ConnectionAuthority::ProductHost, &request, &updates)
            .await
            .unwrap(),
        original
    );
    request["file"]["resource"] = json!("file:///other.md");
    let conflict = processor
        .register(ConnectionAuthority::ProductHost, &request, &updates)
        .await
        .unwrap_err();
    assert_eq!(conflict.code, -32003);
    assert_eq!(
        conflict.message,
        AppServerErrorName::ArtifactCatalogConflict
    );
    request["file"]["id"] = json!("invalid");
    let invalid = processor
        .register(ConnectionAuthority::ProductHost, &request, &updates)
        .await
        .unwrap_err();
    assert_eq!(invalid.code, -32602);
    assert_eq!(invalid.message, AppServerErrorName::ArtifactCatalogInvalid);
    assert_eq!(
        processor
            .list(ConnectionAuthority::ProductHost, &json!({"clientId":"ui"}))
            .await
            .unwrap()["files"],
        json!([original["file"]])
    );
    request = registration();
    request["file"]["content"] = json!("must not accept a body");
    assert_eq!(
        processor
            .register(ConnectionAuthority::ProductHost, &request, &updates)
            .await
            .unwrap_err()
            .message,
        AppServerErrorName::InvalidParams
    );
    let failure =
        artifact_catalog_error(ArtifactCatalogError::Storage("database unavailable".into()));
    assert_eq!(failure.code, -32000);
    assert_eq!(
        failure.message,
        AppServerErrorName::ArtifactCatalogOperationFailed
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_catalog_browser_only_sees_native_and_desktop_filters_imports_by_account() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(
        SqliteArtifactCatalog::open(&directory.path().join("state.sqlite"))
            .await
            .unwrap(),
    );
    let processor = ArtifactCatalogRequestProcessor::new(
        store.clone(),
        Some(Arc::new(ash_documents::Documents::new(
            store,
            directory.path().join("documents"),
        ))),
    );
    let updates = super::UpdateBroker::default();
    let mut request = registration();
    request["file"]["source"]["accountId"] = json!("first-account");
    let registered = processor
        .register(ConnectionAuthority::ProductHost, &request, &updates)
        .await
        .unwrap();

    let list = async |authority, account| {
        processor
            .list(authority, &json!({"clientId":"ui", "accountIds":[account]}))
            .await
            .unwrap()["files"]
            .clone()
    };
    assert_eq!(
        list(ConnectionAuthority::ProductHost, "first-account").await,
        json!([registered["file"]])
    );
    assert_eq!(
        list(ConnectionAuthority::ProductHost, "second-account").await,
        json!([])
    );
    assert_eq!(
        list(ConnectionAuthority::Browser, "first-account").await,
        json!([])
    );
    assert_eq!(
        processor
            .register(ConnectionAuthority::Browser, &request, &updates)
            .await
            .unwrap_err()
            .message,
        AppServerErrorName::PermissionRequired
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_catalog_recover_one_document_at_a_time_and_route_only_published_files() {
    let profile = tempfile::tempdir().unwrap();
    let database = profile.path().join("state.sqlite");
    let directory = dunce::canonicalize(profile.path())
        .unwrap()
        .join("documents");
    let store = Arc::new(SqliteArtifactCatalog::open(&database).await.unwrap());
    stage_turns(&database, Some("ash.creation.docs")).await;
    let history = Arc::new(SqliteThreadStore::open(&database).await.unwrap());
    let pending = history.pending_turn_completions(0).await.unwrap();
    let ids: Vec<_> = pending
        .iter()
        .map(|completion| {
            let item_id = completion
                .turn
                .items
                .iter()
                .rev()
                .find_map(|item| match item {
                    ThreadItem::AgentMessage { item_id, .. } => Some(item_id),
                    _ => None,
                })
                .unwrap();
            ash_protocol::ContentDigest::sha256(
                serde_json::json!([
                    "local-agent-host",
                    null,
                    completion.session_id.as_str(),
                    completion.thread_id.as_str(),
                    item_id.as_str(),
                    "markdown"
                ])
                .to_string()
                .as_bytes(),
            )
            .as_str()
            .trim_start_matches("sha256:")
            .to_owned()
        })
        .collect();
    assert_eq!(ids.len(), 2);
    let published = format!("{}.docx", ids[0]);
    let blocked = format!("{}.docx", ids[1]);

    // The first startup cannot publish anything. Keep the receipts for the next attempt.
    std::fs::write(&directory, "not a directory").unwrap();
    let server = crate::tests::server()
        .await
        .with_artifact_catalog(store.clone(), directory.clone(), Some(history.clone()))
        .await
        .unwrap();
    assert!(store.list(NATIVE_ARTIFACT_CLIENT, &[]).unwrap().is_empty());
    assert_eq!(history.pending_turn_completions(0).await.unwrap().len(), 2);
    let processor = &server.documents_processor;
    let mut observer = server.product_host_connection();
    crate::tests::initialize(&server, &mut observer).await;
    server.drain_notifications(&mut observer);

    // The first file was edited after an interrupted publication; the second is blocked.
    std::fs::remove_file(&directory).unwrap();
    std::fs::create_dir(&directory).unwrap();
    std::fs::write(directory.join(&published), "# User edit").unwrap();
    std::fs::create_dir(directory.join(&blocked)).unwrap();
    processor.publish_native(&server.updates).await;
    let notifications = server
        .drain_notifications(&mut observer)
        .into_iter()
        .map(|notification| serde_json::from_str::<Value>(&notification).unwrap())
        .filter(|notification| notification["method"] == "artifactCatalog/changed")
        .collect::<Vec<_>>();
    assert_eq!(notifications.len(), 1);
    assert_eq!(
        notifications[0]["params"]["clientId"],
        NATIVE_ARTIFACT_CLIENT
    );
    assert_eq!(
        history
            .pending_turn_completions(0)
            .await
            .unwrap()
            .iter()
            .map(|completion| completion.id)
            .collect::<Vec<_>>(),
        [pending[1].id]
    );

    let route = processor
        .web_file_route(&directory.join(&published))
        .unwrap();
    let FsDirectoryTarget::Environment { dir_id } = route.target else {
        panic!("expected an exact environment file route");
    };
    assert_eq!(route.exact_file, Some(true));
    assert!(
        processor
            .web_file_route(&directory.join(&blocked))
            .is_none()
    );
    assert!(
        processor
            .web_file_system(Some(&format!(
                "{}{}",
                crate::server::documents_processor::WEB_FILE_ROUTE,
                ids[1]
            )))
            .is_err()
    );
    let files = processor.web_file_system(Some(&dir_id)).unwrap().unwrap();
    assert_eq!(
        files.read_file(Path::new(&published), 100).unwrap(),
        b"# User edit"
    );
    assert!(files.read_file(Path::new(&blocked), 100).is_err());

    std::fs::remove_dir(directory.join(&blocked)).unwrap();
    processor.publish_native(&server.updates).await;
    let bytes = std::fs::read(directory.join(&blocked)).unwrap();
    assert!(bytes.starts_with(b"PK\x03\x04"));
    assert!(
        history
            .pending_turn_completions(0)
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(store.list(NATIVE_ARTIFACT_CLIENT, &[]).unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn document_publication_recovers_after_its_source_session_is_deleted() {
    let profile = tempfile::tempdir().unwrap();
    let database = profile.path().join("state.sqlite");
    let store = Arc::new(SqliteArtifactCatalog::open(&database).await.unwrap());
    let threads = stage_turns(&database, Some("ash.creation.docs")).await;
    threads
        .delete_session_threads(&SessionId::new("docs").unwrap())
        .await
        .unwrap();
    let history = Arc::new(SqliteThreadStore::open(&database).await.unwrap());
    assert_eq!(history.pending_turn_completions(0).await.unwrap().len(), 2);
    let directory = dunce::canonicalize(profile.path())
        .unwrap()
        .join("documents");
    let server = crate::tests::server()
        .await
        .with_artifact_catalog(store.clone(), directory.clone(), Some(history.clone()))
        .await
        .unwrap();
    assert!(
        history
            .pending_turn_completions(0)
            .await
            .unwrap()
            .is_empty()
    );
    let published = store.list(NATIVE_ARTIFACT_CLIENT, &[]).unwrap();
    assert_eq!(published.len(), 2);
    for file in &published {
        assert!(directory.join(format!("{}.docx", file.file.id)).is_file());
    }
    let id = &published[0].file.id;
    let removed = server
        .artifact_catalog_processor
        .remove_document(
            ConnectionAuthority::ProductHost,
            &json!({"sessionId": "docs", "id": id}),
            &server.updates,
        )
        .unwrap();
    assert_eq!(removed, json!({"removed": true}));
    assert!(!directory.join(format!("{id}.docx")).exists());
    assert_eq!(
        store.list(NATIVE_ARTIFACT_CLIENT, &[]).unwrap(),
        published[1..]
    );
    drop(server);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ordinary_completions_are_acknowledged_without_accessing_the_document_directory() {
    let profile = tempfile::tempdir().unwrap();
    let database = profile.path().join("state.sqlite");
    let store = Arc::new(SqliteArtifactCatalog::open(&database).await.unwrap());
    stage_turns(&database, None).await;
    let history = Arc::new(SqliteThreadStore::open(&database).await.unwrap());
    assert_eq!(history.pending_turn_completions(0).await.unwrap().len(), 2);
    let directory = dunce::canonicalize(profile.path())
        .unwrap()
        .join("documents");
    std::fs::write(&directory, "not a directory").unwrap();
    let server = crate::tests::server()
        .await
        .with_artifact_catalog(store.clone(), directory.clone(), Some(history.clone()))
        .await
        .unwrap();
    assert!(
        history
            .pending_turn_completions(0)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(store.list(NATIVE_ARTIFACT_CLIENT, &[]).unwrap().is_empty());
    assert_eq!(
        std::fs::read_to_string(directory).unwrap(),
        "not a directory"
    );
    drop(server);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reading_the_artifact_catalog_does_not_create_pending_documents() {
    let profile = tempfile::tempdir().unwrap();
    let database = profile.path().join("state.sqlite");
    let store = Arc::new(SqliteArtifactCatalog::open(&database).await.unwrap());
    let history = Arc::new(SqliteThreadStore::open(&database).await.unwrap());
    let directory = dunce::canonicalize(profile.path())
        .unwrap()
        .join("documents");
    let server = crate::tests::server()
        .await
        .with_artifact_catalog(store, directory.clone(), Some(history.clone()))
        .await
        .unwrap();
    stage_turns(&database, Some("ash.creation.docs")).await;
    let listed = server
        .artifact_catalog_processor
        .list(ConnectionAuthority::ProductHost, &json!({"clientId":"ui"}))
        .await
        .unwrap();
    assert_eq!(listed["files"], json!([]));
    assert_eq!(history.pending_turn_completions(0).await.unwrap().len(), 2);
    assert!(!directory.exists());
    server
        .documents_processor
        .publish_native(&server.updates)
        .await;
    assert!(
        history
            .pending_turn_completions(0)
            .await
            .unwrap()
            .is_empty()
    );
    assert!(directory.is_dir());
}

async fn stage_turns(database: &Path, context: Option<&str>) -> ThreadController {
    let threads =
        ThreadController::with_store(Arc::new(SqliteThreadStore::open(database).await.unwrap()));
    let thread = ThreadId::new("docs").unwrap();
    threads
        .create_thread(CreateThreadRequest {
            agent_id: AgentId::new("docs-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: SessionId::new(thread.as_str()).unwrap(),
            thread_id: thread.clone(),
            title: "Source conversation".into(),
            execution_target: None,
        })
        .await
        .unwrap();
    for title in ["First", "Second"] {
        let mut input = vec![UserInput::Text {
            text: "Write a document".into(),
        }];
        if let Some(name) = context {
            input.push(UserInput::Context {
                name: name.into(),
                content: "Write Markdown".into(),
                local_attachment: None,
                source_url: None,
            });
        }
        let turn = threads
            .start_turn(
                &thread,
                StartTurnRequest {
                    context_policy: Default::default(),
                    command_id: CommandId::new(title).unwrap(),
                    expected_sequence: core_api::SequenceExpectation::Any,
                    model: Some(ModelRef::new(
                        ProviderId::new("test").unwrap(),
                        ModelId::new("test").unwrap(),
                    )),
                    reasoning_effort: None,
                    advisor: None,
                    kind: Default::default(),
                    instructions: TurnInstructions::new("test", "docs", "1", "Write a document")
                        .unwrap(),
                    policy_revision: "test".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input,
                },
            )
            .await
            .unwrap();
        threads
            .complete_turn(&thread, &turn.turn_id, format!("# {title}"))
            .await
            .unwrap();
    }
    threads
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn artifact_catalog_write_claims_follow_the_connection_and_ignore_stale_release() {
    let server = crate::tests::server().await;
    let mut first = server.product_host_connection();
    let mut second = server.product_host_connection();
    let mut denied = server.open_connection(ConnectionAuthority::Browser);
    for connection in [&mut first, &mut second, &mut denied] {
        crate::tests::initialize(&server, connection).await;
    }
    let resource = "profile/Artifacts/design/2d384212-7cc4-41cc-9821-3eb4af74dbe0";
    let request = |id| json!({"jsonrpc":"2.0","id":id,"method":"artifactCatalog/claimWrite","params":{"resource":resource}});
    let release = |id, generation: &Value| json!({"jsonrpc":"2.0","id":id,"method":"artifactCatalog/releaseWrite","params":{"resource":resource,"generation":generation}});
    let denied_result = crate::tests::call(&server, &mut denied, request(2)).await;
    assert!(denied_result.get("error").is_some(), "{denied_result}");
    let result = crate::tests::call(&server, &mut first, request(2)).await;
    let generation = &result["result"]["generation"];
    assert!(generation.is_string(), "{result}");
    let _ = crate::tests::call(&server, &mut second, release(2, generation)).await;
    assert_eq!(
        crate::tests::call(&server, &mut second, request(3)).await["result"],
        json!({"generation":null})
    );
    server.close_connection(first).await;
    let acquired = crate::tests::call(&server, &mut second, request(4)).await;
    let current = &acquired["result"]["generation"];
    assert!(current.is_string());
    assert_ne!(current, generation);
    let _ = crate::tests::call(&server, &mut second, release(5, generation)).await;
    assert_eq!(
        crate::tests::call(&server, &mut second, request(6)).await["result"],
        json!({"generation":null})
    );
    let _ = crate::tests::call(&server, &mut second, release(7, current)).await;
    assert!(
        crate::tests::call(&server, &mut second, request(8)).await["result"]["generation"]
            .is_string()
    );
    server.close_connection(second).await;
    server.close_connection(denied).await;
}

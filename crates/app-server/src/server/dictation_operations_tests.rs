use super::*;
use crate::AppServer;
use crate::local::ProviderModelService;
use ash_core::{InMemoryThreadStore, ThreadController};
use ash_model_provider::EchoModel;
use std::sync::Arc;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_the_originating_connection_does_not_cancel_model_preparation() {
    let root = tempfile::tempdir().unwrap();
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let owner = server.product_host_connection();
    let owner_id = owner.connection_id;
    let (permit, gate) = std::sync::mpsc::channel();
    let gate = std::sync::Mutex::new(gate);
    let (send, receive) = std::sync::mpsc::channel();
    server
        .dictation_models
        .start(
            owner_id,
            "continued".into(),
            realtime_voice::ModelRequest {
                home: root.path().into(),
                media_network: ash_http_client::OutboundNetworkSnapshot::with_policy(
                    ash_http_client::HttpClientConfig::default(),
                    ash_http_client::OutboundNetworkPolicy::default(),
                )
                .unwrap(),
                model_root: root.path().into(),
                model_id: "continued".into(),
                operation: realtime_voice::ModelOperation::Import {
                    source: root.path().join("absent"),
                },
            },
            move |progress| {
                let checking = progress == realtime_voice::ModelProgress::Checking;
                send.send(progress).unwrap();
                if checking {
                    gate.lock().unwrap().recv().unwrap();
                }
            },
        )
        .await
        .unwrap();
    assert_eq!(
        receive
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap(),
        realtime_voice::ModelProgress::Checking
    );
    server.close_connection(owner).await;
    permit.send(()).unwrap();
    // The missing package fails its validation rather than terminating as cancelled on connection close.
    assert!(matches!(
        receive
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap(),
        realtime_voice::ModelProgress::Failed { .. }
    ));
    server
        .dictation_models
        .stop(owner_id, "continued")
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_operations_keep_resource_progress_private_and_broadcast_shared_snapshots() {
    let root = tempfile::tempdir().unwrap();
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_home(Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(root.path()).unwrap(),
    )));
    let mut client = server.connection();
    let mut owner = server.product_host_connection();
    let mut other = server.product_host_connection();
    let next_id = std::cell::Cell::new(1);
    let request = |method: &str, params: Value| {
        let id = next_id.get();
        next_id.set(id + 1);
        serde_json::json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params}).to_string()
    };
    for connection in [&mut client, &mut owner, &mut other] {
        let response: Value = serde_json::from_str(&server.handle_json(connection,
            &request("initialize", serde_json::json!({"clientInfo":{"name":"model-test","version":"1"},"capabilities":{}})),
        ).await).unwrap();
        assert!(response.get("result").is_some());
    }
    let read = request(
        "dictation/model/read",
        serde_json::json!({"modelId":"custom"}),
    );
    let denied: Value =
        serde_json::from_str(&server.handle_json(&mut client, &read).await).unwrap();
    assert_eq!(denied["error"]["message"], "PermissionRequired");
    let missing: Value =
        serde_json::from_str(&server.handle_json(&mut owner, &read).await).unwrap();
    assert_eq!(
        missing["result"],
        serde_json::json!({"modelId":"custom","available":false,"sizeBytes":0,"downloadSizeBytes":null,"recommendedLanguages":[],"stage":null})
    );
    let started: Value = serde_json::from_str(&server.handle_json(&mut owner,
        &request("dictation/model/start", serde_json::json!({"resourceId":"import","modelId":"custom","operation":{"type":"import","sourceDirectory":root.path().join("absent")}})),
    ).await).unwrap();
    assert!(started.get("result").is_some());
    let notifications = server.connection_notifications(&owner);
    let mut stages = Vec::new();
    loop {
        assert!(notifications.wait().await);
        for message in notifications.drain() {
            let event: Value = serde_json::from_str(&message).unwrap();
            if event["method"] == "dictation/model/progress" {
                assert_eq!(event["params"]["resourceId"], "import");
                assert_eq!(event["params"]["modelId"], "custom");
                stages.push(
                    event["params"]["stage"]["type"]
                        .as_str()
                        .unwrap()
                        .to_owned(),
                );
            }
        }
        if stages.last().map(String::as_str) == Some("failed") {
            break;
        }
    }
    assert_eq!(stages, ["checking", "failed"]);
    let shared = server.connection_notifications(&other).drain();
    assert!(!shared.is_empty());
    assert!(shared.iter().all(
        |message| serde_json::from_str::<Value>(message).unwrap()["method"]
            == "dictation/model/changed"
    ));
    assert!(server.connection_notifications(&client).drain().is_empty());
    let snapshot: Value =
        serde_json::from_str(&server.handle_json(&mut other, &read).await).unwrap();
    assert_eq!(snapshot["result"]["stage"]["type"], "failed");
    let stopped: Value = serde_json::from_str(
        &server
            .handle_json(
                &mut owner,
                &request(
                    "dictation/model/stop",
                    serde_json::json!({"resourceId":"import"}),
                ),
            )
            .await,
    )
    .unwrap();
    assert!(stopped.get("result").is_some());
    // Shared model changes can follow the final private progress event. Stopping
    // joins the operation, so no further resource progress may remain queued.
    assert!(notifications.drain().iter().all(|message| {
        serde_json::from_str::<Value>(message).unwrap()["method"] == "dictation/model/changed"
    }));
    assert!(!root.path().join("dictation-models/custom").exists());
    server.close_connection(owner).await;
    server.close_connection(other).await;
    server.close_connection(client).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dictation_requires_product_authority_and_rejects_invalid_resource_ids() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let mut client = server.connection();
    let mut host = server.product_host_connection();
    for connection in [&mut client, &mut host] {
        let response: serde_json::Value = serde_json::from_str(&server.handle_json(connection,
            &serde_json::json!({"jsonrpc":"2.0", "id":1, "method":"initialize", "params":{"clientInfo":{"name":"dictation-test","version":"1"},"capabilities":{}}}).to_string()).await).unwrap();
        assert!(response.get("result").is_some());
    }
    let request = serde_json::json!({"jsonrpc":"2.0", "id":2, "method":"dictation/start", "params":{"resourceId":"bad/id","backend":{"type":"local","modelId":"paraformer-large-online-ec6a3c64"}}}).to_string();
    let denied: serde_json::Value =
        serde_json::from_str(&server.handle_json(&mut client, &request).await).unwrap();
    assert_eq!(denied["error"]["message"], "PermissionRequired");
    let rejected: serde_json::Value =
        serde_json::from_str(&server.handle_json(&mut host, &request).await).unwrap();
    assert_eq!(
        rejected["error"]["message"],
        "InternalError: Invalid dictation resource ID"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dictation_cleanup_is_a_host_only_text_request() {
    let root = tempfile::tempdir().unwrap();
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_home(Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(root.path()).unwrap(),
    )));
    for (mut connection, allowed) in [
        (server.connection(), false),
        (server.product_host_connection(), true),
    ] {
        let mut call = async |id: u32, method: &str, params: Value| -> Value {
            let request =
                serde_json::json!({"jsonrpc":"2.0", "id":id, "method":method, "params":params});
            serde_json::from_str(
                &server
                    .handle_json(&mut connection, &request.to_string())
                    .await,
            )
            .unwrap()
        };
        call(
            1,
            "initialize",
            serde_json::json!({"clientInfo":{"name":"dictation-test","version":"1"},"capabilities":{}}),
        ).await;
        let response = call(
            2,
            "dictation/cleanup",
            serde_json::json!({"operationId":"short", "text":"你好"}),
        )
        .await;
        if allowed {
            assert_eq!(response["result"]["text"], "Ash: 你好", "{response}");
            for (id, text) in [(3, "  ".to_owned()), (4, "文".repeat(4001))] {
                let rejected = call(
                    id,
                    "dictation/cleanup",
                    serde_json::json!({"operationId":id.to_string(), "text":text}),
                )
                .await;
                assert_eq!(rejected["error"]["code"], -32602);
            }
        } else {
            assert_eq!(response["error"]["message"], "PermissionRequired");
        }
        server.close_connection(connection).await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unsupported_dictation_language_is_rejected_before_microphone_acquisition() {
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap();
    let owner = server.product_host_connection();
    for backend in [
        serde_json::json!({"type":"local", "modelId":"custom"}),
        serde_json::json!({"type":"cloud", "provider":"xai", "modelId":"grok-voice-transcribe-2.0"}),
    ] {
        let error = server
            .dictation_processor()
            .dictation_start(
                &owner,
                &serde_json::json!({"resourceId":"speech", "backend":backend, "language":"zh"}),
            )
            .await
            .unwrap_err();
        assert!(format!("{error:?}").contains("selected transcription language"));
        assert!(!server.dictation.is_active());
    }
}

use crate::AppServer;
use std::sync::Arc;
use std::sync::Mutex;

use ash_config::ConfigStore;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_mcp_extension::McpOAuthChallenge;
use ash_mcp_extension::McpOAuthCredential;
use ash_mcp_extension::McpOAuthCredentialReplacement;
use ash_mcp_extension::McpOAuthError;
use ash_mcp_extension::McpOAuthExchangeRequest;
use ash_mcp_extension::McpOAuthProvider;
use ash_mcp_extension::McpOAuthRefreshRequest;
use ash_mcp_extension::McpOAuthRevokeRequest;
use ash_mcp_extension::McpOAuthService;
use ash_mcp_extension::McpOAuthTarget;
use ash_mcp_extension::McpRuntimeStatusSnapshot;
use ash_mcp_extension::McpServerRuntimeState;
use ash_mcp_extension::McpServerRuntimeStatus;
use ash_model_provider::EchoModel;
use ash_secrets::MemorySecretStore;
use ash_secrets::SecretValue;
use serde_json::Value;
use url::Url;

use super::*;

#[derive(Default)]
struct TestOAuthProvider {
    refreshes: Mutex<usize>,
    revocations: Mutex<usize>,
    fail_revocation: Mutex<bool>,
}

#[async_trait::async_trait]
impl McpOAuthProvider for TestOAuthProvider {
    async fn authorization_url(
        &self,
        _: &McpOAuthTarget,
        challenge: McpOAuthChallenge<'_>,
    ) -> Result<String, McpOAuthError> {
        let mut url = Url::parse("https://accounts.example.test/authorize").unwrap();
        url.query_pairs_mut()
            .append_pair("state", challenge.state)
            .append_pair("code_challenge", challenge.code_challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("redirect_uri", challenge.redirect_uri)
            .append_pair("resource", challenge.resource.as_str());
        Ok(url.to_string())
    }

    async fn exchange(
        &self,
        _: &McpOAuthTarget,
        request: McpOAuthExchangeRequest<'_>,
    ) -> Result<McpOAuthCredential, McpOAuthError> {
        assert_eq!(request.authorization_code.expose(), b"one-shot-code");
        Ok(McpOAuthCredential {
            runtime_secret: SecretValue::new(b"access-token".to_vec()),
            lifecycle_secret: SecretValue::new(b"refresh-token".to_vec()),
        })
    }

    async fn refresh(
        &self,
        _: &McpOAuthTarget,
        request: McpOAuthRefreshRequest<'_>,
    ) -> Result<McpOAuthCredentialReplacement, McpOAuthError> {
        assert_eq!(request.credential.expose(), b"refresh-token");
        *self.refreshes.lock().unwrap() += 1;
        Ok(McpOAuthCredentialReplacement {
            runtime_secret: SecretValue::new(b"refreshed-access-token".to_vec()),
            lifecycle_secret: SecretValue::new(b"refreshed-refresh-token".to_vec()),
        })
    }

    async fn revoke(
        &self,
        _: &McpOAuthTarget,
        request: McpOAuthRevokeRequest<'_>,
    ) -> Result<(), McpOAuthError> {
        assert_eq!(request.credential.expose(), b"refreshed-refresh-token");
        *self.revocations.lock().unwrap() += 1;
        if *self.fail_revocation.lock().unwrap() {
            return Err(McpOAuthError::new(
                ash_mcp_extension::McpOAuthErrorKind::ProviderFailure,
                "redacted provider failure",
            ));
        }
        Ok(())
    }
}

async fn server() -> (AppServer, Arc<TestOAuthProvider>, tempfile::TempDir) {
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let provider = Arc::new(TestOAuthProvider::default());
    let provider_port: Arc<dyn McpOAuthProvider> = provider.clone();
    let server_id = McpServerId::new("user:mcp:calendar").unwrap();
    let oauth = Arc::new(McpOAuthService::new(
        Arc::new(MemorySecretStore::default()),
        [(server_id, provider_port)],
    ));
    let server = AppServer::new(
        threads,
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_config_store(config)
    .with_mcp_oauth_service(oauth);
    (server, provider, profile)
}

async fn call(
    server: &AppServer,
    connection: &mut crate::server::ConnectionState,
    id: u64,
    method: &str,
    params: Value,
) -> Value {
    let request = serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": method,
        "params": params,
    });
    serde_json::from_str(&server.handle_json(connection, &request.to_string()).await).unwrap()
}

async fn initialize_and_configure(
    server: &AppServer,
    connection: &mut crate::server::ConnectionState,
) {
    let initialized = call(
        server,
        connection,
        1,
        "initialize",
        serde_json::json!({
            "clientInfo": {"name": "test", "version": "1"},
            "capabilities": {}
        }),
    )
    .await;
    assert_eq!(initialized["result"]["capabilities"]["mcpOAuth"], true);
    let configured = call(
        server,
        connection,
        2,
        "mcp/server/upsert",
        serde_json::json!({
            "commandId": "calendar-mcp",
            "expectedRevision": 0,
            "server": {
                "id": "user:mcp:calendar",
                "displayName": "Calendar",
                "transport": {"type": "streamableHttp", "url": "https://mcp.example.test/rpc"},
                "credential": {"type": "reference", "credentialRef": "user:credential:mcp-calendar"},
                "enablement": "enabled"
            }
        }),
    ).await;
    assert_eq!(configured["result"]["revision"], 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_provider_rejects_malformed_requests_and_servers_without_an_app_route() {
    let (server, _, _profile) = server().await;
    let mut connection = server.connection();
    initialize_and_configure(&server, &mut connection).await;
    let request = serde_json::json!({
        "serverId": "user:mcp:calendar",
        "catalogGeneration": 1,
        "inputJson": r#"{"version":1,"operation":"describe","data":{}}"#,
    });
    let mut id = 2;
    let mut run = async |params| {
        id += 1;
        call(&server, &mut connection, id, "mcp/chatProvider", params).await["error"]["code"]
            .clone()
    };
    assert_eq!(run(request.clone()).await, -32090);
    let mut missing = request.clone();
    missing["serverId"] = "marketplace:marketplace.missing@ash:mcp:chat-archive".into();
    assert_eq!(run(missing).await, -32090);
    let mut arbitrary = request.clone();
    arbitrary["tool"] = "another_tool".into();
    assert_eq!(run(arbitrary).await, -32602);
    for input in ["[".to_owned(), "[]".to_owned(), " ".repeat(262_143) + "{}"] {
        let mut invalid = request.clone();
        invalid["inputJson"] = input.into();
        assert_eq!(run(invalid).await, -32602);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_status_exposes_only_http_origins_for_configured_and_plugin_servers() {
    let (server, _, _profile) = server().await;
    let server = server.with_mcp_status_snapshot(McpRuntimeStatusSnapshot {
        catalog_generation: 7,
        servers: vec![McpServerRuntimeStatus {
            server_id: "plugin:acme/search:mcp:remote".into(),
            display_name: "Search".into(),
            state: McpServerRuntimeState::Connected,
            catalog_generation: 7,
            connection_generation: Some(3),
            tool_count: 2,
            diagnostic: None,
            http_origin: Some("https://plugin.example.test".into()),
        }],
    });
    let mut connection = server.connection();
    initialize_and_configure(&server, &mut connection).await;
    let http = call(
        &server,
        &mut connection,
        3,
        "mcp/server/upsert",
        serde_json::json!({
            "commandId": "remote-mcp",
            "expectedRevision": 1,
            "server": {
                "id": "user:mcp:remote",
                "displayName": "Remote",
                "transport": {"type": "streamableHttp", "url": "https://alice:secret@example.test:8443/rpc?token=private"},
                "credential": {"type": "unauthenticated"},
                "enablement": "disabled"
            }
        }),
    ).await;
    assert_eq!(http["result"]["revision"], 2, "{http}");
    let stdio = call(
        &server,
        &mut connection,
        4,
        "mcp/server/upsert",
        serde_json::json!({
            "commandId": "local-mcp",
            "expectedRevision": 2,
            "server": {
                "id": "user:mcp:local",
                "displayName": "Local",
                "transport": {"type": "stdio", "command": "local-server", "args": []},
                "credential": {"type": "unauthenticated"},
                "enablement": "disabled"
            }
        }),
    )
    .await;
    assert_eq!(stdio["result"]["revision"], 3);
    let status = call(
        &server,
        &mut connection,
        5,
        "mcp/server/status",
        serde_json::json!({}),
    )
    .await;
    let origins = status["result"]["servers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|server| (server["id"].as_str().unwrap(), server["httpOrigin"].clone()))
        .collect::<std::collections::BTreeMap<_, _>>();
    assert_eq!(
        origins,
        std::collections::BTreeMap::from([
            (
                "plugin:acme/search:mcp:remote",
                serde_json::json!("https://plugin.example.test"),
            ),
            (
                "user:mcp:calendar",
                serde_json::json!("https://mcp.example.test")
            ),
            ("user:mcp:local", Value::Null),
            (
                "user:mcp:remote",
                serde_json::json!("https://example.test:8443")
            ),
        ])
    );
    assert!(!status.to_string().contains("secret"));
    assert!(!status.to_string().contains("private"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn app_server_exposes_one_shot_mcp_oauth_and_reconciles_refresh_and_revoke() {
    let (server, provider, _profile) = server().await;
    let changes = server.mcp_runtime.subscribe();
    let mut connection = server.connection();
    initialize_and_configure(&server, &mut connection).await;

    let invalid_redirect = call(
        &server,
        &mut connection,
        30,
        "mcp/oauth/start",
        serde_json::json!({
            "serverId": "user:mcp:calendar",
            "redirectUri": "http://remote.example.test/oauth/callback"
        }),
    )
    .await;
    assert_eq!(invalid_redirect["error"]["message"], "InvalidParams");

    let started = call(
        &server,
        &mut connection,
        3,
        "mcp/oauth/start",
        serde_json::json!({
            "serverId": "user:mcp:calendar",
            "redirectUri": "http://127.0.0.1:43117/oauth/callback"
        }),
    )
    .await;
    let authorization_url = started["result"]["authorizationUrl"].as_str().unwrap();
    let state = Url::parse(authorization_url)
        .unwrap()
        .query_pairs()
        .find_map(|(key, value)| (key == "state").then(|| value.into_owned()))
        .unwrap();
    let completed = call(
        &server,
        &mut connection,
        4,
        "mcp/oauth/complete",
        serde_json::json!({
            "flowId": started["result"]["flowId"],
            "state": state,
            "authorizationCode": "one-shot-code"
        }),
    )
    .await;
    assert_eq!(completed["result"]["serverId"], "user:mcp:calendar");
    assert_eq!(changes.recv().unwrap(), ());

    let replayed = call(
        &server,
        &mut connection,
        5,
        "mcp/oauth/complete",
        serde_json::json!({
            "flowId": started["result"]["flowId"],
            "state": "wrong",
            "authorizationCode": "one-shot-code"
        }),
    )
    .await;
    assert_eq!(replayed["error"]["message"], "McpOAuthInvalidCallback");

    let refreshed = call(
        &server,
        &mut connection,
        6,
        "mcp/oauth/refresh",
        serde_json::json!({"serverId": "user:mcp:calendar"}),
    )
    .await;
    assert_eq!(refreshed["result"]["serverId"], "user:mcp:calendar");
    assert_eq!(*provider.refreshes.lock().unwrap(), 1);

    *provider.fail_revocation.lock().unwrap() = true;
    let failed_revoke = call(
        &server,
        &mut connection,
        7,
        "mcp/oauth/revoke",
        serde_json::json!({"serverId": "user:mcp:calendar"}),
    )
    .await;
    assert_eq!(failed_revoke["error"]["message"], "McpOAuthOperationFailed");
    assert_eq!(
        server
            .mcp_runtime
            .intents()
            .get(&McpServerId::new("user:mcp:calendar").unwrap())
            .copied(),
        Some(McpServerRuntimeIntent::Disconnect)
    );

    *provider.fail_revocation.lock().unwrap() = false;
    let revoked = call(
        &server,
        &mut connection,
        8,
        "mcp/oauth/revoke",
        serde_json::json!({"serverId": "user:mcp:calendar"}),
    )
    .await;
    assert_eq!(revoked["result"]["serverId"], "user:mcp:calendar");
    assert_eq!(*provider.revocations.lock().unwrap(), 2);
    assert_eq!(
        server
            .mcp_runtime
            .intents()
            .get(&McpServerId::new("user:mcp:calendar").unwrap())
            .copied(),
        Some(McpServerRuntimeIntent::Disconnect)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_oauth_flow_is_connection_owned_and_logout_rejects_an_old_callback() {
    let (server, _, _profile) = server().await;
    let mut owner = server.connection();
    initialize_and_configure(&server, &mut owner).await;
    let started = call(
        &server,
        &mut owner,
        50,
        "mcp/oauth/start",
        serde_json::json!({"serverId":"user:mcp:calendar", "redirectUri":"http://127.0.0.1:3333/callback"}),
    ).await;
    let state = Url::parse(started["result"]["authorizationUrl"].as_str().unwrap())
        .unwrap()
        .query_pairs()
        .find_map(|(key, value)| (key == "state").then(|| value.into_owned()))
        .unwrap();
    let callback = serde_json::json!({"flowId":started["result"]["flowId"], "state":state, "authorizationCode":"one-shot-code"});
    let mut other = server.connection();
    call(
        &server,
        &mut other,
        51,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"other","version":"test"}}),
    )
    .await;
    assert!(
        call(
            &server,
            &mut other,
            52,
            "mcp/oauth/complete",
            callback.clone()
        )
        .await
        .get("error")
        .is_some()
    );
    assert!(
        call(&server, &mut owner, 53, "mcp/oauth/complete", callback)
            .await
            .get("result")
            .is_some()
    );
    let pending = call(
        &server,
        &mut owner,
        54,
        "mcp/oauth/start",
        serde_json::json!({"serverId":"user:mcp:calendar", "redirectUri":"http://127.0.0.1:3333/callback"}),
    ).await;
    let state = Url::parse(pending["result"]["authorizationUrl"].as_str().unwrap())
        .unwrap()
        .query_pairs()
        .find_map(|(key, value)| (key == "state").then(|| value.into_owned()))
        .unwrap();
    assert!(
        call(
            &server,
            &mut other,
            55,
            "mcp/oauth/logout",
            serde_json::json!({"serverId":"user:mcp:calendar"})
        )
        .await
        .get("result")
        .is_some()
    );
    assert!(call(&server, &mut owner, 56, "mcp/oauth/complete", serde_json::json!({"flowId":pending["result"]["flowId"],"state":state,"authorizationCode":"one-shot-code"})).await.get("error").is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn oauth_mutation_rpc_waits_for_retired_transport_before_reply_and_remote_revocation() {
    for method in ["mcp/oauth/logout", "mcp/oauth/revoke"] {
        let (server, provider, _profile) = server().await;
        let mut connection = server.connection();
        initialize_and_configure(&server, &mut connection).await;
        let started = call(
            &server,
            &mut connection,
            60,
            "mcp/oauth/start",
            serde_json::json!({
                "serverId":"user:mcp:calendar", "redirectUri":"http://127.0.0.1:43117/oauth/callback"
            }),
        ).await;
        let state = Url::parse(started["result"]["authorizationUrl"].as_str().unwrap())
            .unwrap()
            .query_pairs()
            .find_map(|(key, value)| (key == "state").then(|| value.into_owned()))
            .unwrap();
        assert!(call(&server, &mut connection, 61, "mcp/oauth/complete", serde_json::json!({
            "flowId":started["result"]["flowId"], "state":state, "authorizationCode":"one-shot-code"
        })).await.get("result").is_some());
        assert!(
            call(
                &server,
                &mut connection,
                62,
                "mcp/oauth/refresh",
                serde_json::json!({"serverId":"user:mcp:calendar"})
            )
            .await
            .get("result")
            .is_some()
        );
        let config = server.config.as_ref().unwrap().read_snapshot().unwrap();
        let target =
            McpOAuthTarget::from_config(config.values.mcp.servers.values().next().unwrap())
                .unwrap();
        let credential = server
            .mcp_oauth
            .as_ref()
            .unwrap()
            .authorization(target)
            .await
            .unwrap();
        let lifetime = credential.scope().unwrap();
        let pending = lifetime.acquire().unwrap();
        {
            let request = async {
                call(
                    &server,
                    &mut connection,
                    63,
                    method,
                    serde_json::json!({"serverId":"user:mcp:calendar"}),
                )
                .await
            };
            let release = async {
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
                while !lifetime.is_closed() {
                    assert!(std::time::Instant::now() < deadline);
                    tokio::task::yield_now().await;
                }

                assert_eq!(*provider.revocations.lock().unwrap(), 0);
                assert!(credential.bearer(None).await.is_err());
                drop(pending);
            };
            tokio::pin!(request);
            tokio::select! {
               _ = &mut request => panic!("credential mutation completed before its lease was released"),
               () = release => {},
            }
            let response = tokio::time::timeout(std::time::Duration::from_secs(3), request)
                .await
                .unwrap();
            assert_eq!(response["result"]["serverId"], "user:mcp:calendar");
        };
        assert_eq!(
            *provider.revocations.lock().unwrap(),
            usize::from(method.ends_with("revoke"))
        );
    }
}

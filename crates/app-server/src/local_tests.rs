use super::*;

#[path = "local_connector_tests.rs"]
mod connector;

#[path = "local_mcp_catalog_tests.rs"]
mod mcp_catalog;

#[path = "local_recovery_tests.rs"]
mod recovery;
use crate::ConnectionState;
use ash_async_utils::CancellationSource;
use ash_client::ClientError;
use ash_client::ClientRequest;
use ash_client::ClientResponse;
use ash_client::OperationClient;
use ash_config::ConfigCommandRequest;
use ash_config::ConfigRevision;
use ash_config::DirConfigScope;
use ash_config::DirConfigStore;
use ash_config::PreferencesUpdate;
use ash_config::ResolvedConfig;
use ash_config::UserConfigCommand;
use ash_core::ContextCompactionLimit;
use ash_core::ContextTokenCount;
use ash_core_plugins::LocalPluginPackage;
use ash_core_plugins::PluginAuthorityCommand;
use ash_core_plugins::PluginAuthorityCommandId;
use ash_core_plugins::PluginAuthorityCommandRequest;
use ash_core_plugins::PluginPackageStore;
use ash_file_access::Dir;
use ash_model_provider::ModelId;
use ash_model_provider::ModelInvoker;
use ash_model_provider::ModelProviderError;
use ash_model_provider::ProviderId;
use ash_protocol::CommandId;
use ash_protocol::ModelRef;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::Patch;
use ash_protocol::ReasoningEffort;
use ash_protocol::ResponseItem;
use ash_protocol::StopReason;
use ash_secrets::MemorySecretStore;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::SemanticModelError;
use ash_utils_image::PromptImageResizeLimits;
use ash_web_search_extension::WebSearchBackend;
use ash_web_search_extension::WebSearchError;
use ash_web_search_extension::WebSearchRequest;
use ash_web_search_extension::WebSearchResponse;
use model_provider_info::ApiProfile;
use model_provider_info::EndpointPolicy;
use model_provider_info::ModelCatalogPolicy;
use model_provider_info::ModelContextConfig;
use model_provider_info::ModelProviderConfig;
use model_provider_info::ProviderAdapter;
use model_provider_info::ProviderDefinition;
use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;
use std::sync::Condvar;
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

const DIR_DENY_CONFIG: &str = r#"
[[execPolicy.rules]]
id = "dir-deny"
selector = { kind = "any" }
effect = { kind = "deny", reason = "directory restriction" }
"#;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_extension_sources_refresh_development_manifests_without_restarting() {
    fn write_extension(root: &Path, name: &str, group: &str) {
        std::fs::create_dir_all(root).unwrap();
        let manifest = serde_json::json!({
            "publisher": "test", "name": name, "version": "1.0.0",
            "contributes": {
                "commands": [{"command": "test.open", "title": "Open File"}],
                "menus": {"editor/title": [{"command": "test.open", "group": group}]}
            }
        });
        std::fs::write(root.join("package.json"), manifest.to_string()).unwrap();
    }

    fn publish(root: &Path, snapshot: &str) {
        let publication = serde_json::json!({
            "schemaVersion": 1, "builtIn": [snapshot], "user": []
        });
        let pending = root.join("pending.json");
        std::fs::write(&pending, publication.to_string()).unwrap();
        std::fs::rename(pending, root.join("current.json")).unwrap();
    }

    let fixture = tempfile::tempdir().unwrap();
    let profile = fixture.path().join("profile");
    let bundled = fixture.path().join("ash-resources/extensions");
    let prepared = fixture.path().join("prepared");
    let first = "a".repeat(64);
    let second = "b".repeat(64);
    write_extension(&bundled.join("browser"), "browser", "navigation@99");
    write_extension(&profile.join("extensions/user"), "user", "navigation@20");
    write_extension(
        &prepared.join("packages").join(&first),
        "browser",
        "navigation@10",
    );
    write_extension(
        &prepared.join("packages").join(&second),
        "browser",
        "navigation",
    );

    for installation in [
        InstallMethod::Development,
        InstallMethod::Other,
        InstallMethod::Package,
    ] {
        publish(&prepared, &first);
        let (roots, publication) = resolve_extension_sources(
            &profile,
            installation,
            Some(bundled.clone()),
            prepared.clone(),
        );
        let mut server = AppServer::new(
            Arc::new(ThreadController::with_store(Arc::new(
                InMemoryThreadStore::default(),
            ))),
            Arc::new(ProviderModelService::new(Arc::new(
                ash_model_provider::EchoModel,
            ))),
            ash_app_server_diff::compute,
        )
        .await
        .unwrap()
        .with_extension_roots(roots);
        if let Some(root) = publication {
            server = server.with_prepared_extension_sources(root);
        }
        let mut connection = server.connection();
        let initialized: serde_json::Value = serde_json::from_str(
            &server
                .handle_json(
                    &mut connection,
                    &serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
                        "clientInfo":{"name":"test","version":"1"},"capabilities":{}
                    }})
                    .to_string(),
                )
                .await,
        )
        .unwrap();
        assert!(initialized.get("error").is_none(), "{initialized}");
        let mut request_id = 1;
        let mut read_catalog = async |connection: &mut ConnectionState| {
            request_id += 1;
            let response = local_call(
                &server,
                connection,
                serde_json::json!({
                    "jsonrpc": "2.0", "id": request_id, "method": "extensions/list",
                    "params": {"reload": "cached"}
                }),
            )
            .await;
            assert!(response.get("error").is_none(), "{response}");
            response["result"].clone()
        };
        let before = read_catalog(&mut connection).await;
        publish(&prepared, &second);
        let after = read_catalog(&mut connection).await;
        let group = |catalog: &serde_json::Value| {
            let extensions = catalog["extensions"].as_array().unwrap();
            assert_eq!(extensions.len(), 2);
            assert_eq!(catalog["diagnostics"], serde_json::json!([]));
            let browser = extensions
                .iter()
                .find(|entry| entry["id"] == "test.browser")
                .unwrap();
            assert_eq!(browser["sourceKind"], "builtIn");
            let manifest: serde_json::Value =
                serde_json::from_str(browser["manifestJson"].as_str().unwrap()).unwrap();
            manifest["contributes"]["menus"]["editor/title"][0]["group"].clone()
        };
        match installation {
            InstallMethod::Development | InstallMethod::Other => {
                assert_eq!(group(&before), "navigation@10");
                assert_eq!(group(&after), "navigation");
                assert!(
                    after["generation"].as_u64().unwrap() > before["generation"].as_u64().unwrap()
                );
            }
            InstallMethod::Package => {
                assert_eq!(group(&before), "navigation@99");
                assert_eq!(after, before);
            }
        }
    }
}

#[test]
fn skill_projection_uses_the_latest_commit_even_during_an_invalid_external_edit() {
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite")).unwrap());
    let provider = LocalSkillConfigProvider {
        config: Arc::clone(&config),
    };
    let skill = ash_config::SkillId::new(
        ash_config::SkillSourceId::new("builtin:skill-source:ash-release").unwrap(),
        ash_config::SkillName::new("skill-creator").unwrap(),
    );
    assert_eq!(
        provider.snapshot().unwrap().skill_enablement(&skill),
        ash_config::SkillEnablement::Enabled
    );
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("disable-skill").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetSkillEnablement {
                skill_id: skill.clone(),
                enablement: ash_config::SkillEnablement::Disabled,
            },
        })
        .unwrap();
    std::fs::write(config.config_path(), "[unfinished").unwrap();
    assert!(config.read_snapshot().is_err());
    assert_eq!(
        provider.snapshot().unwrap().skill_enablement(&skill),
        ash_config::SkillEnablement::Disabled
    );
}

fn config_path(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "ash-app-server-{label}-{}-{}.authority.json",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn dir_config_path(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!(
        "ash-app-server-dir-{label}-{}-{}.toml",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

fn connector_plugin(root: &Path) -> LocalPluginPackage {
    std::fs::create_dir_all(root.join("mcp")).unwrap();
    std::fs::write(
        root.join("plugin.json"),
        r#"{
            "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
            "name": "live", "version": "1.0.0",
            "displayName": "Live Plugin",
            "extensions": {"io.github.chogng.ash": {
                "id": "acme/live",
                "compatibility": {"ash": ">=0.1.0"},
                "contributions": {
                    "mcpServers": [{"id": "live", "definition": "mcp/live.json"}],
                    "connectors": [{
                        "id": "account",
                        "displayName": "Live account",
                        "description": "A live activation test connector.",
                        "mcpServer": "live"
                    }]
                },
                "permissions": [{"type": "network", "hosts": ["example.com"]}],
                "credentialSlots": [{
                    "name": "token",
                    "kind": "secretText",
                    "requiredFor": ["connector:account", "mcp:live"]
                }]
            }}
        }"#,
    )
    .unwrap();
    std::fs::write(
        root.join("mcp/live.json"),
        r#"{"transport":{"type":"streamableHttp","url":"https://example.com/mcp"}}"#,
    )
    .unwrap();
    LocalPluginPackage::load(root).unwrap()
}

fn plugin_request(
    authority: &PluginActivationAuthority,
    command_id: &str,
    command: PluginAuthorityCommand,
) -> PluginAuthorityCommandRequest {
    PluginAuthorityCommandRequest {
        command_id: PluginAuthorityCommandId::new(command_id).unwrap(),
        expected_revision: authority.snapshot().revision(),
        command,
    }
}

async fn connector_count(
    server: &AppServer,
    connection: &mut ConnectionState,
    request_id: u64,
) -> usize {
    let response: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "method": "connector/list",
                    "params": {}
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    response["result"]["connectors"].as_array().unwrap().len()
}

async fn local_call(
    server: &AppServer,
    connection: &mut ConnectionState,
    request: serde_json::Value,
) -> serde_json::Value {
    serde_json::from_str(&server.handle_json(connection, &request.to_string()).await).unwrap()
}

async fn wait_for_connector_count(
    server: &AppServer,
    connection: &mut ConnectionState,
    expected: usize,
    request_id: &mut u64,
) {
    for _ in 0..100 {
        *request_id += 1;
        if connector_count(server, connection, *request_id).await == expected {
            return;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    panic!("Connector projection did not reach {expected} entries");
}

fn run_local_git(root: &Path, arguments: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(root)
        .args([
            "-c",
            "user.name=Ash App Server Test",
            "-c",
            "user.email=ash-app-server@example.invalid",
            "-c",
            "commit.gpgSign=false",
            "-c",
            if cfg!(windows) {
                "core.hooksPath=NUL"
            } else {
                "core.hooksPath=/dev/null"
            },
        ])
        .args(arguments)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {arguments:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_composition_starts_memories_with_a_legacy_profile() {
    let profile = tempfile::tempdir().unwrap();
    let state = ash_state::StateRuntime::open(profile.path()).unwrap();
    let legacy =
        ash_sqlite::Database::open(state.database_path(), ash_sqlite::SqliteDurability::Durable)
            .await
            .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE ash_schema_migrations (
                 component TEXT PRIMARY KEY,
                 version INTEGER NOT NULL
             );
             INSERT INTO ash_schema_migrations VALUES ('memories', 3);",
    )
    .execute(&mut *legacy.lock().await)
    .await
    .unwrap();

    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.product_host_connection();
    let mut call = async |id, method, params| {
        local_call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}),
        )
        .await
    };
    let initialized = call(
        1,
        "initialize",
        serde_json::json!({"clientInfo": {"name": "test", "version": "1"}}),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let listed = call(
        2,
        "memory/list",
        serde_json::json!({"scope": {"type": "profile"}}),
    )
    .await;
    assert_eq!(
        listed["result"]["memories"],
        serde_json::json!([]),
        "{listed}"
    );
    let version: u32 = sqlx::query_scalar(
        "SELECT version FROM ash_schema_migrations WHERE component = 'memories'",
    )
    .fetch_one(&mut *legacy.lock().await)
    .await
    .unwrap();
    assert_eq!(version, 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_composition_starts_with_an_unsupported_memories_database() {
    let profile = tempfile::tempdir().unwrap();
    let state = ash_state::StateRuntime::open(profile.path()).unwrap();
    let memories = ash_sqlite::Database::open(
        state.memories_database_path(),
        ash_sqlite::SqliteDurability::Durable,
    )
    .await
    .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE ash_schema_migrations (
                 component TEXT PRIMARY KEY,
                 version INTEGER NOT NULL
             );
             INSERT INTO ash_schema_migrations VALUES ('memories', 4294967295);",
    )
    .execute(&mut *memories.lock().await)
    .await
    .unwrap();

    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.product_host_connection();
    let initialized = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "clientInfo":{"name":"test","version":"1"}
        }}),
    )
    .await;
    assert!(initialized.get("result").is_some(), "{initialized}");
    let listed = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"memory/list","params":{
            "scope":{"type":"profile"}
        }}),
    )
    .await;
    assert_eq!(
        listed["error"]["data"]["kind"], "MemoryUnavailable",
        "{listed}"
    );
    let version: u32 = sqlx::query_scalar(
        "SELECT version FROM ash_schema_migrations WHERE component = 'memories'",
    )
    .fetch_one(&mut *memories.lock().await)
    .await
    .unwrap();
    assert_eq!(version, u32::MAX);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_composition_reads_empty_subscription_accounts_before_sign_in() {
    let profile = tempfile::tempdir().unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let initialized = server.handle_json(
        &mut connection,
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#,
    ).await;
    assert!(initialized.contains("\"result\""));

    let account = server
        .handle_json(
            &mut connection,
            r#"{"jsonrpc":"2.0","id":2,"method":"account/read","params":{}}"#,
        )
        .await;
    let account: serde_json::Value = serde_json::from_str(&account).unwrap();
    assert_eq!(account["result"]["accounts"], serde_json::json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_composition_starts_with_an_unreadable_glm_subscription() {
    use ash_secrets::FileSecretStore;
    use ash_secrets::SecretKey;
    use ash_secrets::SecretStore;
    use ash_secrets::SecretValue;

    let profile = tempfile::tempdir().unwrap();
    FileSecretStore::open(profile.path().join("secrets"))
        .unwrap()
        .store(
            &SecretKey::new("provider/bigmodel/current/oauth").unwrap(),
            &SecretValue::new(b"invalid credential".to_vec()),
        )
        .unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let initialized = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"clientInfo":{"name":"test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(initialized.get("result").is_some());
    let models = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"model/list","params":{}}),
    )
    .await;
    assert!(models.get("result").is_some());
    let providers = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"provider/list","params":{}}),
    )
    .await;
    let bigmodel_plan = providers["result"]["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|provider| provider["connection"] == "bigmodel-coding-plan")
        .unwrap();
    assert_eq!(bigmodel_plan["ready"], false);
    assert_eq!(bigmodel_plan["active"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_composition_reads_existing_grok_login_without_importing_it() {
    let profile = tempfile::tempdir().unwrap();
    let grok_auth = profile.path().join("grok-auth.json");
    let contents = serde_json::to_vec(&serde_json::json!({
        "https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828": {
            "key": "existing-grok-access",
            "refresh_token": "grok-owned-refresh",
            "auth_mode": "oidc",
            "user_id": "user-a",
            "principal_id": "principal-a",
            "team_id": "team-a",
            "email": "person@example.test",
            "expires_at": "2099-01-01T00:00:00Z"
        }
    }))
    .unwrap();
    std::fs::write(&grok_auth, &contents).unwrap();
    let client = Arc::new(AccountUsageClient {
        response: Mutex::new((
            200,
            serde_json::json!({
                "userId": "user-a",
                "principalId": "principal-a",
                "teamId": "team-a",
                "email": "person@example.test"
            }),
        )),
        settings_response: Some(serde_json::json!({
            "subscription_tier_display": "SuperGrok Heavy"
        })),
        requests: Mutex::new(Vec::new()),
        during_request: Mutex::new(None),
    });
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_grok_auth_file(&grok_auth)
            .with_codex_home(profile.path().join("codex"))
            .with_model_operation_client(client.clone())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    server.handle_json(
        &mut connection,
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#,
    ).await;
    let account: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                r#"{"jsonrpc":"2.0","id":2,"method":"account/read","params":{}}"#,
            )
            .await,
    )
    .unwrap();
    let xai = account["result"]["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|account| account["provider"] == "xai-subscription")
        .expect("xAI account missing");
    assert_eq!(xai["status"], "ready");
    assert_eq!(xai["email"], "person@example.test");
    if xai["plan"] != "SuperGrok Heavy" {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let updated = server
                .drain_notifications(&mut connection)
                .into_iter()
                .filter_map(|notification| {
                    serde_json::from_str::<serde_json::Value>(&notification).ok()
                })
                .any(|notification| {
                    notification["method"] == "account/updated"
                        && notification["params"]["account"]["accounts"]
                            .as_array()
                            .is_some_and(|accounts| {
                                accounts.iter().any(|account| {
                                    account["provider"] == "xai-subscription"
                                        && account["plan"] == "SuperGrok Heavy"
                                })
                            })
                });
            if updated {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "Grok account update missing"
            );
            thread::yield_now();
        }
    }
    let account: serde_json::Value = serde_json::from_str(
        &server
            .handle_json(
                &mut connection,
                r#"{"jsonrpc":"2.0","id":3,"method":"account/read","params":{}}"#,
            )
            .await,
    )
    .unwrap();
    let xai = account["result"]["accounts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|account| account["provider"] == "xai-subscription")
        .expect("xAI account missing");
    assert_eq!(xai["plan"], "SuperGrok Heavy");
    assert!(client.requests.lock().unwrap().len() >= 2);
    assert_eq!(std::fs::read(&grok_auth).unwrap(), contents);
}

struct AccountUsageClient {
    response: Mutex<(u16, serde_json::Value)>,
    settings_response: Option<serde_json::Value>,
    requests: Mutex<Vec<ClientRequest>>,
    during_request: Mutex<Option<futures::future::BoxFuture<'static, ()>>>,
}

impl OperationClient for AccountUsageClient {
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
            self.requests.lock().unwrap().push(request.clone());
            if request.url() == "https://chatgpt.com/backend-api/wham/usage" {
                let action = self.during_request.lock().unwrap().take();
                if let Some(action) = action {
                    action.await;
                }
            }
            let (status, body) = if request.url().ends_with("/settings") {
                (
                    200,
                    self.settings_response
                        .as_ref()
                        .expect("unexpected Grok settings request")
                        .clone(),
                )
            } else if request.url().contains("/codex/models?") {
                (200, serde_json::json!({"models":[]}))
            } else {
                self.response.lock().unwrap().clone()
            };
            Ok(ClientResponse::new(
                status,
                Vec::new(),
                serde_json::to_vec(&body).unwrap(),
            ))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_account_rate_limits_use_the_signed_in_account_and_redact_failures() {
    use base64::Engine;
    let profile = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let jwt = |value: serde_json::Value| {
        format!(
            "e30.{}.signature",
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(serde_json::to_vec(&value).unwrap())
        )
    };
    let auth = serde_json::to_vec(&serde_json::json!({
        "auth_mode":"chatgpt", "tokens": {
            "id_token":jwt(serde_json::json!({"https://api.openai.com/auth":{"chatgpt_user_id":"user-1","chatgpt_account_id":"account-1","chatgpt_plan_type":"plus"}})),
            "access_token":jwt(serde_json::json!({"exp":4_000_000_000_u64})),
            "refresh_token":"never-used", "account_id":"account-1"
        }, "last_refresh":"2026-09-01T00:00:00Z"
    })).unwrap();
    std::fs::write(home.path().join("auth.json"), &auth).unwrap();
    let client = Arc::new(AccountUsageClient {
        response: Mutex::new((
            200,
            serde_json::json!({"plan_type":"plus",
                "rate_limit":{"allowed":true,"limit_reached":false,
                    "primary_window":{"used_percent":35,"limit_window_seconds":18000,"reset_at":2000000000}},
                "credits":{"has_credits":false,"unlimited":false,"balance":null}
            }),
        )),
        settings_response: None,
        requests: Mutex::new(Vec::new()),
        during_request: Mutex::new(None),
    });
    let server = Arc::new(
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_codex_home(home.path())
                .with_model_operation_client(client.clone())
                .without_built_in_skills()
                .with_session_state_mode(SessionStateMode::Ephemeral),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap(),
    );
    let mut connection = server.connection();
    local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"usage-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    let mut next_id = 2;
    let mut read = async |connection: &mut ConnectionState, provider: &str, account: &str| {
        let id = next_id;
        next_id += 1;
        local_call(
            &server,
            connection,
            serde_json::json!({
            "jsonrpc":"2.0","id":id,"method":"account/rateLimits/read",
                "params":{"provider":provider,"accountId":account}
            }),
        )
        .await
    };
    assert_eq!(
        read(&mut connection, "kimi", "account-1").await["error"]["message"],
        "AccountRateLimitsUnavailable"
    );
    assert_eq!(
        read(&mut connection, "chatgpt-subscription", "account-2").await["error"]["message"],
        "AccountChanged"
    );
    assert_eq!(
        read(&mut connection, "chatgpt-subscription", "").await["error"]["message"],
        "InvalidParams"
    );
    let usage_requests = || {
        client
            .requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| request.url() == "https://chatgpt.com/backend-api/wham/usage")
            .cloned()
            .collect::<Vec<_>>()
    };
    assert!(usage_requests().is_empty());
    let result = read(&mut connection, "chatgpt-subscription", "account-1").await;
    assert_eq!(
        result["result"],
        serde_json::json!({
            "provider":"chatgpt-subscription","accountId":"account-1","plan":"plus",
            "limits":[{"id":"codex","name":null,"model":null,"allowed":true,"limitReached":false,
                "primary":{"usedPercent":35,"windowSeconds":18000,"resetsAt":2000000000},"secondary":null}],
            "credits":{"hasCredits":false,"unlimited":false,"balance":null}
        })
    );
    let requests = usage_requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].url(),
        "https://chatgpt.com/backend-api/wham/usage"
    );
    assert!(
        requests[0]
            .headers()
            .iter()
            .any(|header| header.name() == "ChatGPT-Account-ID" && header.value() == "account-1")
    );
    for status in [200, 403, 429, 503] {
        *client.response.lock().unwrap() = (
            status,
            serde_json::json!({"private":"sensitive-upstream-body"}),
        );
        let failed = read(&mut connection, "chatgpt-subscription", "account-1").await;
        assert_eq!(failed["error"]["message"], "AccountOperationFailed");
        assert!(!failed.to_string().contains("sensitive-upstream-body"));
    }
    assert_eq!(std::fs::read(home.path().join("auth.json")).unwrap(), auth);
    let mut closing = server.connection();
    local_call(
        &server,
        &mut closing,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"closing-usage-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    let closed = closing.clone();
    let host = Arc::clone(&server);
    *client.during_request.lock().unwrap() =
        Some(Box::pin(async move { host.close_connection(closed).await }));
    let cancelled = read(&mut closing, "chatgpt-subscription", "account-1").await;
    assert_eq!(cancelled["error"]["message"], "RequestCancelled");
    assert_eq!(cancelled["error"]["code"], -32800);
    std::fs::remove_file(home.path().join("auth.json")).unwrap();
    assert_eq!(
        read(&mut connection, "chatgpt-subscription", "account-1").await["error"]["message"],
        "AccountUnavailable"
    );
    assert_eq!(usage_requests().len(), 6);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chatgpt_model_catalog_is_shared_by_login_picker_and_disk_cache() {
    use base64::Engine;

    struct CatalogClient {
        calls: std::sync::atomic::AtomicUsize,
    }

    impl OperationClient for CatalogClient {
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
                    request.url().starts_with(
                        "https://chatgpt.com/backend-api/codex/models?client_version="
                    ),
                    "{}",
                    request.url()
                );
                assert!(request.headers().iter().any(|header| {
                    header.name() == "Authorization" && header.value() == "Bearer catalog-token"
                }));
                self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(ClientResponse::new(
                    200,
                    Vec::new(),
                    serde_json::to_vec(&serde_json::json!({"models":[{
                        "slug":"gpt-5.6", "display_name":"Subscription Test",
                        "visibility":"list", "priority":4, "context_window":100000,
                        "default_reasoning_level":"medium",
                        "supported_reasoning_levels":[{"effort":"low"},{"effort":"medium"}]
                    }, {
                        "slug":"gpt-6-astra", "display_name":"Newer Subscription Test",
                        "visibility":"list", "priority":1,
                        "default_reasoning_level":"high",
                        "supported_reasoning_levels":[{"effort":"medium"},{"effort":"high"}]
                    }]}))
                    .unwrap(),
                ))
            })
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let jwt = |value: serde_json::Value| {
        format!(
            "e30.{}.signature",
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(serde_json::to_vec(&value).unwrap())
        )
    };
    std::fs::write(
        home.path().join("auth.json"),
        serde_json::to_vec(&serde_json::json!({
            "auth_mode":"chatgpt", "tokens": {
                "id_token":jwt(serde_json::json!({"https://api.openai.com/auth":{
                    "chatgpt_user_id":"user-1", "chatgpt_account_id":"account-1",
                    "chatgpt_plan_type":"plus"}})),
                "access_token":"catalog-token", "refresh_token":"never-used",
                "account_id":"account-1"
            }
        }))
        .unwrap(),
    )
    .unwrap();
    let client = Arc::new(CatalogClient {
        calls: std::sync::atomic::AtomicUsize::new(0),
    });
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_codex_home(home.path())
            .with_model_operation_client(client.clone())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    // Subscription observation warms the catalog independently of model/list.
    let cache_path = profile.path().join("cache/models/openai.json");
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        if std::fs::read_to_string(&cache_path).is_ok_and(|cache| cache.contains("gpt-5.6")) {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "Subscription catalog was not cached; catalog requests: {}",
            client.calls.load(std::sync::atomic::Ordering::SeqCst)
        );
        thread::sleep(Duration::from_millis(5));
    }
    let mut connection = server.connection();
    let mut request_id = 0;
    let mut call = async |method: &str, params: serde_json::Value| {
        request_id += 1;
        let reply = local_call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":method,"params":params}),
        )
        .await;
        assert!(reply.get("error").is_none(), "{reply}");
        reply["result"].clone()
    };
    call(
        "initialize",
        serde_json::json!({"clientInfo":{"name":"catalog-test","version":"1"},"capabilities":{}}),
    )
    .await;
    let initial = call("model/list", serde_json::json!({})).await;
    assert!(initial["models"].as_array().unwrap().len() > 10);
    let picker = call("model/list", serde_json::json!({"picker":"auto"})).await;
    let mut ids = picker["models"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["model"]["model"].as_str().unwrap())
        .collect::<Vec<_>>();
    ids.sort();
    assert_eq!(ids, ["gpt-5.6", "gpt-6-astra"]);
    let astra = picker["models"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["model"]["model"] == "gpt-6-astra")
        .unwrap();
    assert_eq!(astra["display_name"], "Newer Subscription Test");
    let saved = call(
        "provider/apiKey/set",
        serde_json::json!({"connection":"openai","apiKey":"catalog-api-key"}),
    )
    .await;
    assert_eq!(saved["apiKeyConfigured"], true, "{saved}");
    let account = call("account/read", serde_json::json!({})).await;
    assert_eq!(account["accounts"][0]["status"], "ready");
    let config = call("config/read", serde_json::json!({})).await;
    assert_eq!(
        config["activeConnections"]["openai"],
        "chatgpt-subscription"
    );
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert!(config["connections"]["openai"].is_object());
    let remote = call(
        "provider/models/list",
        serde_json::json!({"connection":"chatgpt-subscription"}),
    )
    .await;
    assert!(remote.get("error").is_none(), "{remote}");
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 2);
    assert_eq!(call("model/list", serde_json::json!({})).await, initial);
    for entry in initial["models"].as_array().unwrap() {
        assert!(entry.get("access").is_none());
        assert!(entry.get("outputTransport").is_none());
    }
    let disconnected = call(
        "account/logout",
        serde_json::json!({"provider":"chatgpt-subscription"}),
    )
    .await;
    assert!(disconnected.get("error").is_none(), "{disconnected}");
    let config = call("config/read", serde_json::json!({})).await;
    assert_eq!(config["activeConnections"]["openai"], "openai");
    let routes = call("provider/list", serde_json::json!({})).await;
    let routes = routes["providers"].as_array().unwrap();
    let subscription = routes
        .iter()
        .find(|route| route["connection"] == "chatgpt-subscription")
        .unwrap();
    assert_eq!(subscription["active"], false);
    assert_eq!(subscription["ready"], false);
    let api = routes
        .iter()
        .find(|route| route["connection"] == "openai")
        .unwrap();
    assert_eq!(api["active"], true);
    assert_eq!(api["apiKeyConfigured"], true);
    let api_catalog = call("model/list", serde_json::json!({})).await;
    let identities = |catalog: &serde_json::Value| {
        catalog["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| entry["model"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(identities(&api_catalog), identities(&initial));
    let window = |catalog: &serde_json::Value| {
        catalog["models"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| {
                entry["model"]["provider"] == "openai" && entry["model"]["model"] == "gpt-5.6"
            })
            .unwrap()["context_window"]
            .as_u64()
    };
    assert_eq!(window(&initial), Some(100_000));
    assert_eq!(window(&api_catalog), Some(272_000));
    let cache = std::fs::read_to_string(profile.path().join("cache/models/openai.json")).unwrap();
    assert!(cache.contains("gpt-5.6"));
    assert!(!cache.contains("catalog-token"));
    assert!(!cache.contains("account-1"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn kimi_discovered_catalog_tracks_the_active_connection_and_persists_by_vendor() {
    use ash_secrets::SecretStore;

    struct NoCatalogNetwork;
    impl OperationClient for NoCatalogNetwork {
        fn execute_async<'a>(
            &'a self,
            _: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                Ok(ClientResponse::new(200, vec![], br#"{"data":[]}"#.to_vec()))
            })
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap());
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("enable-kimi").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new("kimi-subscription").unwrap(),
                config: ModelProviderConfig::for_connection(
                    ash_protocol::ModelConnectionId::new("kimi-subscription").unwrap(),
                ),
            },
        })
        .unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let provider = ProviderId::new("kimi").unwrap();
    secrets
        .store(
            &ash_model_provider::provider_api_key_secret_key(
                &ash_protocol::ModelConnectionId::new(provider.as_str()).unwrap(),
            ),
            &ash_secrets::SecretValue::new(b"kimi-api-key".to_vec()),
        )
        .unwrap();
    let oauth_key = ash_secrets::SecretKey::new("provider/kimi/current/oauth").unwrap();
    secrets
        .store(
            &oauth_key,
            &ash_secrets::SecretValue::new(
                br#"{"access_token":"kimi-access","refresh_token":"kimi-refresh","token_type":"Bearer","scope":"coding","expires_at":4102444800,"device_id":"ash-device","credential_revision":1}"#.to_vec(),
            ),
        )
        .unwrap();
    let client = Arc::new(NoCatalogNetwork);
    let registry = ProviderConfigRegistry::builtin();
    let runtime = Arc::new(
        ModelProviderRuntime::with_client_and_secrets(
            registry.clone(),
            client.clone(),
            secrets.clone(),
        )
        .with_kimi_oauth(ash_kimi::KimiOAuth::with_client(secrets.clone(), client))
        .with_catalog_cache(profile.path().join("models")),
    );
    let service = ConfigBackedModelService {
        config,
        dir_config: None,
        provider_configs: registry,
        models_manager: runtime.models_manager(),
        catalog_provider: runtime.clone(),
        resolver: Arc::new(ModelProviderSnapshotResolver {
            model_provider: runtime,
        }),
    };
    let subscribed = service.list().await.unwrap();
    assert_eq!(
        service
            .current_access(&ModelRef::new(
                provider.clone(),
                ModelId::new("kimi-k2.7-code").unwrap(),
            ))
            .await
            .unwrap(),
        ModelAccess::Subscription
    );
    assert!(
        subscribed
            .iter()
            .any(|entry| entry.model.provider == provider)
    );
    assert!(
        subscribed
            .iter()
            .filter(|entry| entry.model.provider == provider)
            .all(|entry| entry.pricing.is_empty())
    );
    secrets.delete(&oauth_key).unwrap();
    assert_eq!(
        service
            .current_access(&ModelRef::new(
                provider.clone(),
                ModelId::new("kimi-k3").unwrap()
            ))
            .await
            .unwrap(),
        ModelAccess::ApiKey
    );
    let mut api_catalog = subscribed.clone();
    let kimi = api_catalog
        .iter_mut()
        .find(|entry| {
            entry.model == ModelRef::new(provider.clone(), ModelId::new("kimi-k2.7-code").unwrap())
        })
        .unwrap();
    assert_eq!(
        kimi.capabilities.fast_mode,
        ash_protocol::CapabilitySupport::Supported
    );
    kimi.capabilities.fast_mode = ash_protocol::CapabilitySupport::Unsupported;
    // The API connection cannot expose the subscription's high-speed model route.
    kimi.acceleration_options.clear();
    let reference_prices =
        ash_model_accounting::RateCard::bundled_accelerated_public_prices().unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis()
        .try_into()
        .unwrap();
    for entry in &mut api_catalog {
        if entry.model.provider == provider {
            entry.source.as_mut().unwrap().connection_id =
                ash_protocol::ModelConnectionId::new("kimi").unwrap();
            entry.pricing = reference_prices.catalog_prices(&entry.model, now);
        }
    }
    assert_eq!(service.list().await.unwrap(), api_catalog);
    assert_eq!(
        service.config.read_snapshot().unwrap().values.providers[&provider]
            .connection
            .as_str(),
        "kimi-subscription"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_codex_account_reconnects_without_oauth_and_observes_external_logout() {
    use base64::Engine;
    let profile = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let jwt = |value: serde_json::Value| {
        format!(
            "e30.{}.signature",
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(serde_json::to_vec(&value).unwrap())
        )
    };
    let auth = serde_json::to_vec(&serde_json::json!({
        "auth_mode":"chatgpt", "OPENAI_API_KEY":null,
        "tokens": {"id_token":jwt(serde_json::json!({"https://api.openai.com/auth":{"chatgpt_user_id":"user-1","chatgpt_account_id":"account-1","chatgpt_plan_type":"pro"}})),"access_token":jwt(serde_json::json!({"exp":4_000_000_000_u64})),"refresh_token":"never-used","account_id":"account-1"},
        "last_refresh":"2026-09-07T00:00:00Z"
    })).unwrap();
    std::fs::write(home.path().join("auth.json"), &auth).unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_codex_home(home.path())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let mut call =
        async |id: u64, method: &str, params: serde_json::Value| -> serde_json::Value {
            serde_json::from_str(
            &server.handle_json(
                &mut connection,
                &serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
                    .to_string(),
            ).await,
        )
        .unwrap()
        };
    call(
        1,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"auth-test","version":"1"},"capabilities":{}}),
    )
    .await;
    let accounts =
        call(2, "account/read", serde_json::json!({})).await["result"]["accounts"].clone();
    let accounts = accounts.as_array().unwrap();
    assert_eq!(accounts.len(), 1);
    let codex = accounts
        .iter()
        .find(|account| account["provider"] == ash_chatgpt::CHATGPT_SUBSCRIPTION_PROVIDER_ID)
        .unwrap();
    assert_eq!(codex["plan"], "pro");
    assert_eq!(
        call(
            3,
            "account/logout",
            serde_json::json!({"provider":"chatgpt-subscription"})
        )
        .await["result"]["status"],
        "loggedOut"
    );
    assert_eq!(
        call(4, "account/read", serde_json::json!({})).await["result"]["accounts"],
        serde_json::json!([])
    );
    assert_eq!(std::fs::read(home.path().join("auth.json")).unwrap(), auth);
    // Reconnect uses a fresh external login regardless of who owns logout on this machine.
    std::fs::write(home.path().join("auth.json"), &auth).unwrap();
    assert_eq!(
        call(
            5,
            "account/login/start",
            serde_json::json!({"method":{"type":"openAiChatGptDeviceCode"}})
        )
        .await["result"]["type"],
        "connected"
    );
    let accounts =
        call(6, "account/read", serde_json::json!({})).await["result"]["accounts"].clone();
    let accounts = accounts.as_array().unwrap();
    assert_eq!(accounts.len(), 1);
    assert_eq!(
        accounts[0]["provider"],
        ash_chatgpt::CHATGPT_SUBSCRIPTION_PROVIDER_ID
    );
    assert_eq!(accounts[0]["status"], "ready");
    assert!(auth == std::fs::read(home.path().join("auth.json")).unwrap());
    std::fs::remove_file(home.path().join("auth.json")).unwrap();
    assert_eq!(
        call(7, "account/read", serde_json::json!({})).await["result"]["accounts"],
        serde_json::json!([])
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_codex_expiration_reports_external_login_and_reconnects_after_renewal() {
    use base64::Engine;
    let profile = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let jwt = |value: serde_json::Value| {
        format!(
            "e30.{}.signature",
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(serde_json::to_vec(&value).unwrap())
        )
    };
    let mut document = serde_json::json!({"auth_mode":"chatgpt","tokens":{
        "id_token":jwt(serde_json::json!({"https://api.openai.com/auth":{
            "chatgpt_user_id":"user-1","chatgpt_account_id":"account-1"
        }})),"access_token":jwt(serde_json::json!({"exp":1})),"refresh_token":"private-refresh","account_id":"account-1"
    }});
    let path = home.path().join("auth.json");
    let original = serde_json::to_vec(&document).unwrap();
    std::fs::write(&path, &original).unwrap();
    let client = Arc::new(AccountUsageClient {
        response: Mutex::new((500, serde_json::json!({}))),
        settings_response: None,
        requests: Mutex::new(Vec::new()),
        during_request: Mutex::new(None),
    });
    let auth = ash_chatgpt::ChatGptOAuth::with_client(
        home.path().into(),
        Arc::new(MemorySecretStore::default()),
        client.clone(),
        ash_chatgpt::ChatGptAuthManagement::Codex,
    );
    let login = Arc::new(ash_login::LoginService::new(auth.clone()).await.unwrap());
    auth.install_login_service(&login).unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_codex_home(home.path())
            .with_model_operation_client(client.clone())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap()
    .with_login_service(login);
    let mut connection = server.connection();
    local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize",
        "params":{"clientInfo":{"name":"login-test","version":"1"},"capabilities":{}}}),
    )
    .await;
    let start = |id| {
        serde_json::json!({"jsonrpc":"2.0","id":id,"method":"account/login/start",
        "params":{"method":{"type":"openAiChatGptDeviceCode"}}})
    };
    let failure = local_call(&server, &mut connection, start(2)).await;
    assert_eq!(
        failure["error"],
        serde_json::json!({"code":-32030,
        "message":"AccountExternalLoginRequired","data":{"kind":"AccountExternalLoginRequired"}})
    );
    assert_eq!(std::fs::read(&path).unwrap(), original);
    assert!(client.requests.lock().unwrap().is_empty());
    document["tokens"]["access_token"] = jwt(serde_json::json!({"exp":4_000_000_000_u64})).into();
    std::fs::write(path, serde_json::to_vec(&document).unwrap()).unwrap();
    assert_eq!(
        local_call(&server, &mut connection, start(3)).await["result"]["type"],
        "connected"
    );
    assert!(client.requests.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_git_turn_changes_seal_and_commit_a_shell_turn_through_rpc() {
    let profile = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    run_local_git(dir.path(), &["init", "--quiet", "--initial-branch=main"]);
    run_local_git(dir.path(), &["config", "user.name", "Ash App Server Test"]);
    run_local_git(
        dir.path(),
        &["config", "user.email", "ash-app-server@example.invalid"],
    );
    std::fs::write(dir.path().join("README.md"), "initial\n").unwrap();
    run_local_git(dir.path(), &["add", "."]);
    run_local_git(dir.path(), &["commit", "--quiet", "-m", "initial"]);
    let initial_head = run_local_git(dir.path(), &["rev-parse", "HEAD"]);
    let options = || {
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_dir_root(dir.path())
    };
    let server = open_app_server(options(), crate::TEST_ADAPTERS)
        .await
        .unwrap();
    let mut connection = server.connection();
    let initialized = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"turn-changes-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(initialized["result"].is_object());
    let shell_rule = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1000,"method":"execPolicy/rule/upsert",
            "params":{
                "commandId":"allow-shell-turn","expectedRevision":0,
                "rule":{
                    "id":"allow-shell-turn",
                    "selector":{
                        "type":"source",
                        "source":"built_in_tool",
                        "sourceId":"shell-command"
                    },
                    "effect":{"type":"allowUnsandboxed"},
                    "justification":"test authorizes the isolated temporary repository"
                }
            }
        }),
    )
    .await;
    assert_eq!(shell_rule["result"]["revision"], 1);
    let session = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"session/create",
            "params":{"commandId":"create-session","title":"Turn changes","access":"workspace", "executionTarget":{"type":"local","root":dir.path()}}
        }),
    ).await;
    assert!(session.get("error").is_none(), "{session}");
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"session/request",
            "params":{
                "commandId":"create-thread","sessionId":session_id,"expectedSequence":1,
                "request":{"type":"createThread","title":"root"}
            }
        }),
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let server = crate::test_shell::install(server);
    let write_command = if cfg!(windows) {
        "(echo sealed turn contents)>turn.txt & (echo remaining contents)>remaining.txt"
    } else {
        "printf 'sealed turn contents\\n' > turn.txt; printf 'remaining contents\\n' > remaining.txt"
    };
    let started = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/request",
            "params":{
                "commandId":"write-turn-file","sessionId":session_id,
                "request":{
                    "type":"startShellTurn","threadId":thread_id,
                    "expectedSequence":1,"approvalMode":"bypassPermissions",
                    "command":write_command,"workingDirectory":"."
                }
            }
        }),
    )
    .await;
    assert!(started["result"]["value"]["turnId"].is_string());
    let thread_id_typed = ash_protocol::ThreadId::new(thread_id).unwrap();
    let completion_deadline = std::time::Instant::now() + Duration::from_secs(60);
    loop {
        let completed = server
            .threads()
            .read_thread(&thread_id_typed)
            .await
            .unwrap()
            .turns
            .last()
            .is_some_and(|turn| turn.status == ash_protocol::TurnStatus::Completed);
        if completed {
            break;
        }
        assert!(
            std::time::Instant::now() < completion_deadline,
            "shell Turn did not complete: {:?}",
            server
                .threads()
                .read_thread(&thread_id_typed)
                .await
                .unwrap()
        );
        std::thread::sleep(Duration::from_millis(10));
    }

    let mut request_id = 6;
    let seal_deadline = std::time::Instant::now() + Duration::from_secs(60);
    let change_set = loop {
        let listed = local_call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":request_id,"method":"turnChanges/list",
                "params":{"sessionId":session_id,"threadId":thread_id}
            }),
        )
        .await;
        if listed["result"]["changeSets"][0]["captureState"] == "sealed" {
            break listed["result"]["changeSets"][0].clone();
        }
        request_id += 1;
        assert!(
            std::time::Instant::now() < seal_deadline,
            "ChangeSet did not seal: {listed}; thread: {:#?}",
            server
                .threads()
                .read_thread(&thread_id_typed)
                .await
                .unwrap()
        );
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_eq!(
        change_set["statistics"]["files"],
        2,
        "unexpected ChangeSet: {change_set}; thread: {:#?}",
        server
            .threads()
            .read_thread(&thread_id_typed)
            .await
            .unwrap()
    );
    assert_eq!(change_set["messageState"], "unconfigured");
    let change_set_id = change_set["changeSetId"].as_str().unwrap();
    request_id += 1;
    let drafted = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":request_id,"method":"turnChanges/updateDraft",
            "params":{
                "commandId":"draft-turn-message","sessionId":session_id,"threadId":thread_id,
                "changeSetId":change_set_id,"expectedRevision":change_set["revision"],
                "message":"test(turn-changes): commit sealed shell turn"
            }
        }),
    )
    .await;
    let drafted_revision = drafted["result"]["changeSets"][0]["revision"]
        .as_u64()
        .unwrap();
    request_id += 1;
    let preview = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"turnChanges/prepareCommit",
            "params":{"commandId":"preview-shell-turn","sessionId":session_id,"threadId":thread_id,
                "selections":[{"changeSetId":change_set_id,"expectedRevision":drafted_revision,"paths":["turn.txt"]}],
                "message":"test(turn-changes): commit sealed shell turn"}}),
    ).await;
    assert!(preview.get("error").is_none(), "{preview}");
    let commit_id = preview["result"]["commitId"].as_str().unwrap();
    request_id += 1;
    let contents = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"turnChanges/readCommitFile",
            "params":{"sessionId":session_id,"threadId":thread_id,"commitId":commit_id,"path":"turn.txt"}}),
    ).await;
    assert_eq!(
        contents["result"]["after"].as_str().unwrap().trim(),
        "sealed turn contents"
    );
    request_id += 1;
    let queued = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":request_id,"method":"turnChanges/commit",
            "params":{
                "commandId":"commit-shell-turn","sessionId":session_id,"threadId":thread_id,
                "commitId":commit_id
            }
        }),
    )
    .await;
    assert_eq!(queued["result"]["changeSets"][0]["commitState"], "queued");
    let commit_deadline = std::time::Instant::now() + Duration::from_secs(30);
    let committed = loop {
        request_id += 1;
        let listed = local_call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":request_id,"method":"turnChanges/list",
                "params":{"sessionId":session_id,"threadId":thread_id}
            }),
        )
        .await;
        let state = &listed["result"]["changeSets"][0]["commitState"];
        if state == "partiallyCommitted" {
            break listed["result"]["changeSets"][0].clone();
        }
        assert!(
            state == "queued" || state == "committing",
            "commit failed: {listed}"
        );
        assert!(
            std::time::Instant::now() < commit_deadline,
            "commit did not finish: {listed}"
        );
        std::thread::sleep(Duration::from_millis(10));
    };

    assert_ne!(
        run_local_git(dir.path(), &["rev-parse", "HEAD"]),
        initial_head
    );
    assert_eq!(
        std::fs::read_to_string(dir.path().join("turn.txt"))
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        ["sealed turn contents"]
    );
    assert_eq!(
        run_local_git(dir.path(), &["show", "-s", "--format=%s", "HEAD"]),
        "test(turn-changes): commit sealed shell turn"
    );
    // Review records outlive the linked checkout. Reads use retained objects, including after GC.
    let worktrees =
        worktree::WorktreeManager::new(worktree::WorktreeSettings::defaults(profile.path()));

    let directories = worktrees.list(dir.path()).await.unwrap();
    let checkout = directories
        .iter()
        .find(|directory| directory.owner_thread_id() == Some(thread_id))
        .unwrap();
    let checkout = checkout.checkout_root().to_str().unwrap();
    assert!(!dir.path().join("remaining.txt").exists());
    assert!(
        std::path::Path::new(checkout)
            .join("remaining.txt")
            .exists()
    );
    request_id += 1;
    let discarded = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":request_id, "method":"turnChanges/discardThread",
            "params":{"commandId":"discard-remaining","sessionId":session_id,"threadId":thread_id,"expectedRevision":committed["revision"],"confirmed":true}
        }),
    ).await;
    assert!(discarded.get("error").is_none(), "{discarded}");
    assert_eq!(
        discarded["result"]["changeSets"][0]["captureState"],
        "discarded"
    );
    assert_eq!(
        discarded["result"]["changeSets"][0]["committedPaths"],
        serde_json::json!(["turn.txt"])
    );
    assert!(
        !std::path::Path::new(checkout)
            .join("remaining.txt")
            .exists()
    );
    assert_eq!(
        std::fs::read_to_string(std::path::Path::new(checkout).join("turn.txt"))
            .unwrap()
            .trim(),
        "sealed turn contents"
    );
    // External removal needs the host's directory capabilities released on Windows.
    // Reopen from durable history to verify object reads without the old checkout.
    server.close_connection(connection).await;
    drop(server);
    run_local_git(dir.path(), &["worktree", "unlock", checkout]);
    run_local_git(dir.path(), &["worktree", "remove", "--force", checkout]);
    run_local_git(dir.path(), &["gc", "--prune=now"]);
    let server = open_app_server(options(), crate::TEST_ADAPTERS)
        .await
        .unwrap();
    let mut connection = server.connection();
    local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"turn-changes-test","version":"1"},"capabilities":{}}}),
    ).await;
    for method in ["turnChanges/readFile", "turnChanges/readCommitFile"] {
        request_id += 1;
        let read = local_call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":request_id, "method":method,
                "params": if method == "turnChanges/readFile" {
                    serde_json::json!({"sessionId":session_id,"threadId":thread_id,"changeSetId":change_set_id,"path":"turn.txt"})
                } else { serde_json::json!({"sessionId":session_id,"threadId":thread_id,"commitId":commit_id,"path":"turn.txt"}) }
            }),
        ).await;
        assert!(read.get("error").is_none(), "{read}");
        assert_eq!(
            read["result"]["after"].as_str().unwrap().trim(),
            "sealed turn contents"
        );
    }
    request_id += 1;
    let history = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":request_id, "method":"turnChanges/readFile",
            "params":{"sessionId":session_id,"threadId":thread_id,"changeSetId":change_set_id,"path":"remaining.txt"}
        }),
    ).await;
    assert_eq!(
        history["result"]["after"].as_str().unwrap().trim(),
        "remaining contents"
    );
    request_id += 1;
    let replay = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":request_id, "method":"turnChanges/commit",
            "params":{"commandId":"commit-shell-turn","sessionId":session_id,"threadId":thread_id,"commitId":commit_id}
        }),
    ).await;
    assert_eq!(replay["result"], queued["result"]);
    assert_eq!(
        run_local_git(dir.path(), &["rev-list", "--count", "HEAD"]),
        "2"
    );
}

#[cfg(windows)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires explicitly provisioned Windows sandbox and ASH_WINDOWS_SANDBOX_BIN"]
async fn windows_shell_turn_enforces_account_isolation_through_rpc() {
    windows_shell_turn_enforces_isolation_through_rpc(WindowsShellSandbox::Account).await;
}

#[cfg(windows)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a PSEC-capable Windows host without the account sandbox service"]
async fn windows_shell_turn_enforces_psec_isolation_through_rpc() {
    windows_shell_turn_enforces_isolation_through_rpc(WindowsShellSandbox::Psec).await;
}

#[cfg(windows)]
enum WindowsShellSandbox {
    Account,
    Psec,
}

#[cfg(windows)]
async fn windows_shell_turn_enforces_isolation_through_rpc(backend: WindowsShellSandbox) {
    use std::time::Instant;

    let powershell = Path::new(&std::env::var_os("SystemRoot").unwrap())
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let host_script = |script: &str| {
        let output = Command::new(&powershell)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                script,
            ])
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    };
    assert_eq!(
        host_script(
            "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"
        ),
        "False",
        "the product acceptance must run without elevation"
    );
    let owner = host_script("[Security.Principal.WindowsIdentity]::GetCurrent().User.Value");
    let account_plan: Option<serde_json::Value> = match backend {
        WindowsShellSandbox::Account => {
            let helper = std::env::var_os("ASH_WINDOWS_SANDBOX_BIN").unwrap();
            let plan = Command::new(helper)
                .args(["plan", "remove"])
                .output()
                .unwrap();
            assert!(plan.status.success(), "{plan:?}");
            Some(serde_json::from_slice(&plan.stdout).unwrap())
        }
        WindowsShellSandbox::Psec => {
            // With RequireSandbox and no account service, successful execution
            // with real filesystem restrictions can only use PSEC.
            assert_eq!(
                host_script(
                    "if (Get-Service -Name AshWindowsSandbox -ErrorAction SilentlyContinue) { 'installed' } else { 'absent' }"
                ),
                "absent"
            );
            None
        }
    };

    let profile = tempfile::tempdir().unwrap();
    let fixture = tempfile::tempdir().unwrap();
    let root = dunce::canonicalize(fixture.path()).unwrap();
    let work = root.join("work");
    std::fs::create_dir(&work).unwrap();
    run_local_git(&work, &["init", "--quiet", "--initial-branch=main"]);
    let git_config = std::fs::read_to_string(work.join(".git/config")).unwrap();
    std::fs::write(work.join(".env"), "secret").unwrap();
    std::fs::write(root.join("outside"), "unchanged").unwrap();
    let literal = |path: &Path| format!("'{}'", path.to_str().unwrap().replace('\'', "''"));
    let acl_script = format!(
        "@({}, {}, {}, {}) | ForEach-Object {{ (Get-Acl -LiteralPath $_).Sddl }}",
        literal(&work),
        literal(&work.join(".env")),
        literal(&work.join(".git/config")),
        literal(&root.join("outside")),
    );
    let before = host_script(&acl_script);
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral)
            .with_dir_root(&work),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let initialized = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"windows-sandbox-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(initialized["result"].is_object(), "{initialized}");
    // RequireSandbox prevents approval handling from changing the authority or
    // rerunning a failed command outside the sandbox under the host identity.
    let rule = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"execPolicy/rule/upsert",
            "params":{"commandId":"require-sandbox","expectedRevision":0,"rule":{
                "id":"require-sandbox","selector":{"type":"source","source":"built_in_tool","sourceId":"shell-command"},
                "effect":{"type":"requireSandbox"}
            }}
        }),
    ).await;
    assert_eq!(rule["result"]["revision"], 1, "{rule}");
    let session = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"session/create",
            "params":{"commandId":"sandbox-session","title":"Sandbox","access":"workspace", "executionTarget":{"type":"local","root":work}}
        }),
    ).await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{"commandId":"sandbox-thread","sessionId":session_id,"request":{"type":"createThread","title":"Sandbox"}}
        }),
    ).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let script = format!(
        "$ErrorActionPreference='Stop'; \
         [Security.Principal.WindowsIdentity]::GetCurrent().User.Value | Set-Content identity; \
         (Get-Location).Path | Set-Content execution-root; \
         Add-Content attempts 'once'; \
         function MustDeny([scriptblock]$action) {{ try {{ & $action }} catch {{ return }}; throw 'restriction was not enforced' }}; \
         MustDeny {{ Get-Content -LiteralPath .env }}; \
         MustDeny {{ Set-Content -LiteralPath {} 'bad' }}; \
         MustDeny {{ Set-Content -LiteralPath .git/config 'bad' }}; \
         'rpc-sandbox-ok' | ForEach-Object {{ Write-Output $_ }}; exit 125",
        literal(&root.join("outside")),
    );
    let command = format!(
        "\"{}\" -NoLogo -NoProfile -NonInteractive -Command \"{script}\"",
        powershell.display()
    );
    let started = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/request",
            "params":{"commandId":"sandbox-turn","sessionId":session_id,"request":{
                "type":"startShellTurn","threadId":thread_id,"expectedSequence":1,
                "approvalMode":"manual","command":command,"workingDirectory":work
            }}
        }),
    )
    .await;
    assert!(
        started["result"]["value"]["turnId"].is_string(),
        "{started}"
    );
    let thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    let completed = loop {
        let snapshot = server.threads().read_thread(&thread_id).await.unwrap();
        let turn = snapshot.turns.last().unwrap();
        assert!(turn.pending_interaction.is_none(), "{snapshot:#?}");
        if turn.status == ash_protocol::TurnStatus::Completed {
            break snapshot;
        }
        assert!(
            Instant::now() < deadline,
            "shell did not complete: {snapshot:#?}"
        );
        thread::sleep(Duration::from_millis(10));
    };
    let result = completed
        .items
        .iter()
        .find_map(|item| match item {
            ash_protocol::ThreadItem::ToolResult { text, .. } => Some(text),
            _ => None,
        })
        .unwrap_or_else(|| panic!("shell result missing: {completed:#?}"));
    let result: serde_json::Value = serde_json::from_str(result).unwrap();
    assert_eq!(result["result"]["exit_code"], 125, "{result}");
    assert!(
        result["result"]["stdout"]
            .as_str()
            .unwrap()
            .contains("rpc-sandbox-ok"),
        "{result}"
    );
    let identity = std::fs::read_to_string(work.join("identity")).unwrap();
    let identity = identity.trim();
    assert!(!identity.is_empty());
    assert_eq!(
        dunce::canonicalize(
            std::fs::read_to_string(work.join("execution-root"))
                .unwrap()
                .trim()
        )
        .unwrap(),
        work,
        "execution did not use the requested directory"
    );
    if let Some(plan) = account_plan {
        let accounts = plan["changes"]["accounts"].as_array().unwrap();
        assert_ne!(identity, owner);
        assert!(
            accounts.iter().any(|account| account["sid"] == identity),
            "unexpected identity: {identity}"
        );
    }
    assert_eq!(
        std::fs::read_to_string(work.join("attempts"))
            .unwrap()
            .trim(),
        "once"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("outside")).unwrap(),
        "unchanged"
    );
    assert_eq!(
        std::fs::read_to_string(work.join(".git/config")).unwrap(),
        git_config
    );
    assert_eq!(
        host_script(&acl_script),
        before,
        "execution left changed host ACLs"
    );
}

#[cfg(target_os = "macos")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn managed_network_approval_resumes_the_same_shell_process_through_rpc() {
    use std::io::Read;
    use std::io::Write;
    use std::net::TcpListener;
    use std::time::Instant;
    let origin = TcpListener::bind("127.0.0.1:0").unwrap();
    origin.set_nonblocking(true).unwrap();
    let port = origin.local_addr().unwrap().port();
    let denied_origin = TcpListener::bind("127.0.0.1:0").unwrap();
    denied_origin.set_nonblocking(true).unwrap();
    let denied_port = denied_origin.local_addr().unwrap().port();
    let upstream = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut stream = loop {
            match origin.accept() {
                Ok((stream, _)) => break stream,
                Err(error)
                    if error.kind() == std::io::ErrorKind::WouldBlock
                        && Instant::now() < deadline =>
                {
                    thread::sleep(Duration::from_millis(5))
                }
                Err(error) => panic!("approved request did not reach origin: {error}"),
            }
        };
        // macOS can inherit O_NONBLOCK from the listener. The dedicated
        // origin thread must wait for request bytes even if accept wins the race.
        stream.set_nonblocking(false).unwrap();
        // The fixture must give the proxy the same request budget as the shell's curl.
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let mut buffer = [0; 4096];
        assert!(stream.read(&mut buffer).unwrap() > 0);
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\napproved")
            .unwrap();
    });
    let profile = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral)
            .with_dir_root(dir.path()),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let initialized = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"network-test","version":"1"},"capabilities":{"agentInteractions":{"version":1,"kinds":["approval"]}}}
        }),
    ).await;
    assert!(initialized["result"].is_object(), "{initialized}");
    let configured = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"execPolicy/rule/upsert","params":{
                "commandId":"ask-network","expectedRevision":0,
                "rule":{"id":"ask-network","selector":{"type":"network","protocol":"http","host":{"type":"exact","value":"127.0.0.1"},"port":port},"effect":{"type":"requireApproval"}}
            }
        }),
    ).await;
    assert_eq!(configured["result"]["revision"], 1, "{configured}");
    let shell_grant = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"execPolicy/rule/upsert","params":{
                "commandId":"allow-shell-process","expectedRevision":1,
                "rule":{"id":"allow-shell-process","selector":{"type":"all","selectors":[
                    {"type":"source","source":"built_in_tool","sourceId":"shell-command"},
                    {"type":"actionKind","actionKind":"localProcess"}
                ]},"effect":{"type":"allowUnsandboxed"}}
            }
        }),
    )
    .await;
    assert_eq!(shell_grant["result"]["revision"], 2, "{shell_grant}");
    let denied_rule = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7,"method":"execPolicy/rule/upsert","params":{
                "commandId":"deny-network","expectedRevision":2,
                "rule":{"id":"deny-network","selector":{"type":"network","host":{"type":"exact","value":"127.0.0.1"},"port":denied_port},"effect":{"type":"deny","reason":"host must stay blocked"}}
            }
        }),
    ).await;
    assert_eq!(denied_rule["result"]["revision"], 3, "{denied_rule}");
    let session = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"session/create","params":{"commandId":"network-session","title":"Network","access":"workspace", "executionTarget":null}
        }),
    ).await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request","params":{"commandId":"network-thread","sessionId":session_id,"expectedSequence":1,"request":{"type":"createThread","title":"Network"}}
        }),
    ).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let thread_id_typed = ash_protocol::ThreadId::new(thread_id).unwrap();
    let mut digests = Vec::new();
    let subscribed = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/thread/subscribe","params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
        }),
    ).await;
    assert!(subscribed["result"].is_object(), "{subscribed}");
    let wait_for_approval = async |connection: &mut _| {
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut offers = Vec::new();
        loop {
            let snapshot = server
                .threads()
                .read_thread(&thread_id_typed)
                .await
                .unwrap();
            offers.extend(server.drain_notifications(connection));
            if let Some(pending) = &snapshot.turns.last().unwrap().pending_interaction
                && offers.iter().any(|notice| {
                    let notice: serde_json::Value = serde_json::from_str(notice).unwrap();
                    notice["method"] == "agent/request"
                        && notice["params"]["interaction"]["requestId"]
                            == pending.request_id.as_str()
                })
            {
                return (snapshot.sequence, pending.clone());
            }
            assert!(
                Instant::now() < deadline,
                "approval was not delivered: {snapshot:#?}"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    for (index, decision, expected_status) in [(0, "approveOnce", 0), (1, "decline", 22)] {
        let before = server
            .threads()
            .read_thread(&thread_id_typed)
            .await
            .unwrap();
        let started = local_call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":10+index,"method":"session/request","params":{
                    "commandId":format!("network-turn-{index}"),"sessionId":session_id,
                    "request":{"type":"startShellTurn","threadId":thread_id,"expectedSequence":before.sequence,
                        "approvalMode":"manual","command":format!("printf run >> attempts-{index}.txt; /usr/bin/curl -fsS --max-time 10 http://127.0.0.1:{port}/; printf '|status=%s|attempts=' $?; cat attempts-{index}.txt; /usr/bin/curl -fsS --max-time 3 http://127.0.0.1:{denied_port}/; printf '|denied=%s' $?"),"workingDirectory":"."}
                }
            }),
        ).await;
        let turn_id = started["result"]["value"]["turnId"]
            .as_str()
            .unwrap_or_else(|| panic!("{started}"));
        // The compound shell invocation needs a launch approval before the running
        // process can reach the independent network approval at the proxy.
        let launch = wait_for_approval(&mut connection).await;
        let ash_protocol::AgentRequest::Approval { request } = &launch.1.request else {
            panic!("expected shell launch approval");
        };
        assert!(request.capabilities.iter().any(|capability| {
            capability.kind == ash_protocol::ActionApprovalCapabilityKind::ProcessSpawn
        }));
        let launched = local_call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":30+index,"method":"session/request","params":{"commandId":format!("shell-approval-{index}"),"sessionId":session_id,
                    "request":{"type":"resolveInteraction","threadId":thread_id,"turnId":turn_id,"expectedSequence":launch.0,"requestId":launch.1.request_id,"response":{"type":"approval","response":{"decision":"approveOnce"}}}}
            }),
        ).await;
        assert!(launched["result"].is_object(), "{launched}");
        let pending = wait_for_approval(&mut connection).await;
        let ash_protocol::AgentRequest::Approval { request } = &pending.1.request else {
            panic!("expected network approval");
        };
        assert_eq!(request.capabilities.len(), 1);
        assert_eq!(
            request.capabilities[0].kind,
            ash_protocol::ActionApprovalCapabilityKind::Network
        );
        assert_eq!(
            request.capabilities[0].scope,
            format!("http://127.0.0.1:{port}")
        );
        assert!(request.sandbox_denial.is_none());
        digests.push(request.action_digest.clone());
        let resolved = local_call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":20+index,"method":"session/request","params":{"commandId":format!("network-approval-{index}"),"sessionId":session_id,
                    "request":{"type":"resolveInteraction","threadId":thread_id,"turnId":turn_id,"expectedSequence":pending.0,"requestId":pending.1.request_id,"response":{"type":"approval","response":{"decision":decision}}}}
            }),
        ).await;
        assert!(resolved["result"].is_object(), "{resolved}");
        // The two sequential curl calls can wait for up to 10 and 3 seconds.
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let snapshot = server
                .threads()
                .read_thread(&thread_id_typed)
                .await
                .unwrap();
            if snapshot.turns.last().unwrap().status == ash_protocol::TurnStatus::Completed {
                assert!(snapshot.items.iter().any(|item| matches!(item, ash_protocol::ThreadItem::ToolResult { text, .. } if text.contains(&format!("status={expected_status}|attempts=run")) && !text.contains("attempts=runrun"))), "{snapshot:#?}");
                break;
            }
            assert!(
                Instant::now() < deadline,
                "approved shell did not complete: {snapshot:#?}"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
    assert_ne!(digests[0], digests[1]);
    assert_eq!(
        denied_origin.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
    upstream.join().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn non_git_turns_keep_their_isolated_dir_without_creating_change_sets() {
    let profile = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("README.md"), "plain directory\n").unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral)
            .with_dir_root(dir.path()),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"non-git-turn-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    let shell_rule = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"execPolicy/rule/upsert",
            "params":{
                "commandId":"allow-non-git-shell","expectedRevision":0,
                "rule":{
                    "id":"allow-non-git-shell",
                    "selector":{
                        "type":"source",
                        "source":"built_in_tool",
                        "sourceId":"shell-command"
                    },
                    "effect":{"type":"allowUnsandboxed"},
                    "justification":"test authorizes the isolated temporary directory"
                }
            }
        }),
    )
    .await;
    assert_eq!(shell_rule["result"]["revision"], 1);
    let session = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"session/create",
            "params":{"commandId":"create-non-git-session","title":"Plain directory","access":"workspace", "executionTarget":null}
        }),
    ).await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"create-non-git-thread","sessionId":session_id,"expectedSequence":1,
                "request":{"type":"createThread","title":"root"}
            }
        }),
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let write_command = if cfg!(windows) {
        "echo plain turn contents>turn.txt"
    } else {
        "printf 'plain turn contents\\n' > turn.txt"
    };
    local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/request",
            "params":{
                "commandId":"write-non-git-turn","sessionId":session_id,
                "request":{
                    "type":"startShellTurn","threadId":thread_id,
                    "expectedSequence":1,"approvalMode":"bypassPermissions",
                    "command":write_command,"workingDirectory":"."
                }
            }
        }),
    )
    .await;
    let thread_id_typed = ash_protocol::ThreadId::new(thread_id).unwrap();
    for _ in 0..200 {
        if server
            .threads()
            .read_thread(&thread_id_typed)
            .await
            .unwrap()
            .turns
            .last()
            .is_some_and(|turn| turn.status == ash_protocol::TurnStatus::Completed)
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let listed = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"turnChanges/list",
            "params":{"sessionId":session_id,"threadId":thread_id}
        }),
    )
    .await;
    assert_eq!(listed["result"]["changeSets"], serde_json::json!([]));
    assert_eq!(
        listed["result"]["dir"]["repositories"],
        serde_json::json!([])
    );
    assert_eq!(
        listed["result"]["dir"]["baselineSummary"],
        "isolated non-Git directory copy"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_profile_runtime_shares_sessions_across_env_hosts() {
    let profile = tempfile::tempdir().unwrap();
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let open = async |dir: &Path| {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(Arc::clone(&runtime))
                .with_dir_root(dir)
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let first = open(first_dir.path()).await;
    let second = open(second_dir.path()).await;
    let mut first_connection = first.product_host_connection();
    let mut second_connection = second.product_host_connection();
    for (server, connection) in [
        (&first, &mut first_connection),
        (&second, &mut second_connection),
    ] {
        let initialized = server.handle_json(
            connection,
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#,
        ).await;
        assert!(initialized.contains("\"result\""));
    }

    let saved = local_call(
        &first,
        &mut first_connection,
        serde_json::json!({
            "jsonrpc": "2.0", "id": 90, "method": "memory/add",
            "params": {"commandId":"add-shared-memory", "memoryId":"shared-memory", "scope":{"type":"profile"},
                       "title":"Shared memory", "body":"Available from both Directory runtimes"}
        }),
    ).await;
    assert_eq!(
        saved["result"]["memory"]["memoryId"], "shared-memory",
        "{saved}"
    );
    let listed = local_call(
        &second,
        &mut second_connection,
        serde_json::json!({
            "jsonrpc": "2.0", "id": 91, "method": "memory/list", "params": {"scope":{"type":"profile"}}
        }),
    ).await;
    assert_eq!(
        listed["result"]["memories"][0]["memoryId"], "shared-memory",
        "{listed}"
    );
    assert!(
        runtime
            .state
            .cache_root()
            .join("github-issues.sqlite3")
            .is_file()
    );

    // Windows canonicalize may add a verbatim prefix. Session requests accept that spelling,
    // but return the canonical path owned by the selected directory runtime.
    let requested_root = first_dir.path().canonicalize().unwrap();
    let expected_dir = Dir::open_local(first_dir.path()).unwrap();
    let created: serde_json::Value = serde_json::from_str(&first.handle_json(
        &mut first_connection,
        &serde_json::json!({"jsonrpc":"2.0","id":2,"method":"session/create","params":{"commandId":"create-shared","title":"Shared task","access":"workspace", "executionTarget":{"type":"local","root":requested_root}}}).to_string(),
    ).await)
    .unwrap();
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    assert_eq!(
        created["result"]["session"]["executionTarget"]["root"],
        expected_dir.canonical_path().to_string_lossy().as_ref()
    );

    let listed: serde_json::Value = serde_json::from_str(
        &second
            .handle_json(
                &mut second_connection,
                r#"{"jsonrpc":"2.0","id":2,"method":"session/list","params":{}}"#,
            )
            .await,
    )
    .unwrap();
    assert_eq!(listed["result"]["sessions"][0]["sessionId"], session_id);
    let subscribed = second
        .handle_json(
            &mut second_connection,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "session/subscribe",
                "params": {"sessionId": session_id, "afterSequence": 1}
            })
            .to_string(),
        )
        .await;
    assert!(subscribed.contains("\"result\""));
    let created_thread = first
        .handle_json(
            &mut first_connection,
            &serde_json::json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "session/request",
                "params": {
                    "commandId": "create-thread",
                    "sessionId": session_id,
                    "expectedSequence": 1,
                    "request": {"type": "createThread", "title": "Shared thread"}
                }
            })
            .to_string(),
        )
        .await;
    assert!(created_thread.contains("\"result\""));
    let notifications = second.drain_notifications(&mut second_connection);
    assert!(
        notifications
            .iter()
            .any(|notification| notification.contains("session/changed"))
    );
    let completed: serde_json::Value = serde_json::from_str(
        &second
            .handle_json(
                &mut second_connection,
                &serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "session/request",
                    "params": {
                        "commandId": "archive-shared",
                        "sessionId": session_id,
                        "request": {"type": "archive"}
                    }
                })
                .to_string(),
            )
            .await,
    )
    .unwrap();
    assert_eq!(
        completed["result"]["value"]["session"]["status"],
        "archived"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn user_network_config_is_loaded_before_start_and_reconciled_on_edit() {
    let profile = tempfile::tempdir().unwrap();
    let config_path = profile.path().join("config.toml");
    std::fs::write(
        &config_path,
        format!(
            "schemaVersion = {}\n[network]\nallowedHosts = ['api.example.com']\n",
            ash_config::CONFIG_FILE_SCHEMA_VERSION
        ),
    )
    .unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    assert!(
        runtime
            .network_policy
            .check_url("https://api.example.com/v1")
            .is_ok()
    );
    assert!(
        runtime
            .network_policy
            .check_url("https://other.example.com/v1")
            .is_err()
    );
    let directory_config = profile.path().join("directory.toml");
    std::fs::write(&directory_config, "").unwrap();
    let _server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_profile_runtime(Arc::clone(&runtime))
            .with_dir_config(LocalDirConfigOptions::new(
                &directory_config,
                Dir::open_local(profile.path()).unwrap().id(),
            ))
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    std::fs::write(&directory_config, "[broken").unwrap();
    std::fs::write(
        &config_path,
        format!(
            "schemaVersion = {}\n[network]\nallowedHosts = []\n",
            ash_config::CONFIG_FILE_SCHEMA_VERSION
        ),
    )
    .unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while runtime
        .network_policy
        .check_url("https://api.example.com/v1")
        .is_ok()
    {
        assert!(
            std::time::Instant::now() < deadline,
            "network policy did not update"
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn default_profile_secrets_keep_unit_test_keys_inside_the_fixture() {
    let profile = tempfile::tempdir().unwrap();
    let name = ash_secrets::SecretKey::new("test/profile-credential").unwrap();
    let store = open_profile_secrets(
        profile.path(),
        Err(std::env::VarError::NotPresent),
        Err(std::env::VarError::NotPresent),
    )
    .unwrap();
    store
        .store(&name, &ash_secrets::SecretValue::new(b"fixture".to_vec()))
        .unwrap();
    assert_eq!(
        std::fs::read_dir(profile.path().join("test-keyring/values"))
            .unwrap()
            .count(),
        1,
        "unit-test master keys must be owned by the temporary fixture"
    );
    drop(store);
    let reopened = open_profile_secrets(
        profile.path(),
        Err(std::env::VarError::NotPresent),
        Err(std::env::VarError::NotPresent),
    )
    .unwrap();
    assert_eq!(reopened.load(&name).unwrap().unwrap().expose(), b"fixture");
}

#[test]
fn in_memory_profile_secrets_do_not_touch_disk_or_survive_reopening() {
    let profile = tempfile::tempdir().unwrap();
    let name = ash_secrets::SecretKey::new("test/profile-credential").unwrap();
    let store = open_profile_secrets(profile.path(), Ok("1".into()), Ok("1".into())).unwrap();
    store
        .store(&name, &ash_secrets::SecretValue::new(b"fixture".to_vec()))
        .unwrap();
    assert_eq!(store.load(&name).unwrap().unwrap().expose(), b"fixture");
    drop(store);
    let reopened = open_profile_secrets(profile.path(), Ok("1".into()), Ok("1".into())).unwrap();
    assert!(reopened.load(&name).unwrap().is_none());
    assert_eq!(std::fs::read_dir(profile.path()).unwrap().count(), 0);
    assert!(
        open_profile_secrets(
            profile.path(),
            Ok("true".into()),
            Err(std::env::VarError::NotPresent)
        )
        .is_err()
    );
}

#[test]
fn development_profile_secrets_persist_without_reusing_encrypted_credentials() {
    let profile = tempfile::tempdir().unwrap();
    let name = ash_secrets::SecretKey::new("test/profile-credential").unwrap();
    let production = open_profile_secrets(profile.path(), Ok("0".into()), Ok("0".into())).unwrap();
    production
        .store(
            &name,
            &ash_secrets::SecretValue::new(b"existing encrypted credential".to_vec()),
        )
        .unwrap();
    let development = open_profile_secrets(profile.path(), Ok("0".into()), Ok("1".into())).unwrap();
    assert_eq!(
        development.storage_mode().unwrap(),
        Some(ash_secrets::SecretStorageMode::File)
    );
    assert!(development.load(&name).unwrap().is_none());
    development
        .store(
            &name,
            &ash_secrets::SecretValue::new(b"development credential".to_vec()),
        )
        .unwrap();
    drop(development);
    let reopened = open_profile_secrets(profile.path(), Ok("0".into()), Ok("1".into())).unwrap();
    assert_eq!(
        reopened.load(&name).unwrap().unwrap().expose(),
        b"development credential"
    );
    assert_eq!(
        production.load(&name).unwrap().unwrap().expose(),
        b"existing encrypted credential"
    );
    assert_eq!(
        std::fs::read(profile.path().join("development-secrets/storage-mode")).unwrap(),
        b"file"
    );
    assert!(open_profile_secrets(profile.path(), Ok("0".into()), Ok("true".into())).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn encrypted_storage_shared_profile_runtime_reuses_one_store_across_env_hosts() {
    let profile = tempfile::tempdir().unwrap();
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let keyring = Arc::new(ash_secrets::MemorySecretStore::default());
    let mut runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
    runtime.secrets = Arc::new(
        ash_secrets::ProfileSecretStore::open(profile.path().join("secrets"), keyring.clone())
            .unwrap(),
    );
    let runtime = Arc::new(runtime);
    let open = async |dir: &Path| {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(Arc::clone(&runtime))
                .with_codex_home(profile.path().join("codex"))
                .with_dir_root(dir)
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let first = open(first_dir.path()).await;
    let second = open(second_dir.path()).await;
    let mut first_connection = first.connection();
    let mut second_connection = second.connection();
    for (server, connection) in [
        (&first, &mut first_connection),
        (&second, &mut second_connection),
    ] {
        let initialized = server.handle_json(
            connection,
            r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#,
        ).await;
        assert!(initialized.contains("\"result\""));
    }

    let saved: serde_json::Value = serde_json::from_str(&first.handle_json(
        &mut first_connection,
        r#"{"jsonrpc":"2.0","id":2,"method":"provider/apiKey/set","params":{"connection":"openai","apiKey":"shared-secret"}}"#,
    ).await)
    .unwrap();
    assert_eq!(saved["result"]["apiKeyConfigured"], true);
    assert!(!saved.to_string().contains("shared-secret"));

    let listed: serde_json::Value = serde_json::from_str(
        &second
            .handle_json(
                &mut second_connection,
                r#"{"jsonrpc":"2.0","id":2,"method":"provider/list","params":{}}"#,
            )
            .await,
    )
    .unwrap();
    assert!(
        listed["result"]["providers"]
            .as_array()
            .unwrap()
            .iter()
            .any(
                |provider| provider["provider"] == "openai" && provider["apiKeyConfigured"] == true
            )
    );
    assert_eq!(
        std::fs::read_dir(profile.path().join("secrets/encrypted/values"))
            .unwrap()
            .count(),
        2
    );
    assert_eq!(
        std::fs::read_dir(profile.path().join("secrets/values"))
            .unwrap()
            .count(),
        0
    );
    let listed = local_call(
        &second,
        &mut second_connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"secrets/status","params":{}}),
    )
    .await;
    assert_eq!(
        listed["result"],
        serde_json::json!({"status":"available","mode":"encrypted"})
    );
    let key_name = ash_secrets::SecretKey::new("storage/file-encryption-key/v1").unwrap();
    let master = keyring.load(&key_name).unwrap().unwrap();
    keyring.delete(&key_name).unwrap();
    let listed = local_call(
        &first,
        &mut first_connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"secrets/status","params":{}}),
    )
    .await;
    // Both hosts share one unlocked profile store. Removing the keyring entry is
    // observed by a new store, while the current runtime retains its cached key.
    assert_eq!(
        listed["result"],
        serde_json::json!({"status":"available","mode":"encrypted"})
    );
    let unopened =
        ash_secrets::ProfileSecretStore::open(profile.path().join("secrets"), keyring.clone())
            .unwrap();
    assert_eq!(
        unopened.check_availability().unwrap_err().kind(),
        ash_secrets::SecretStoreErrorKind::KeyMissing
    );
    assert!(keyring.load(&key_name).unwrap().is_none());
    keyring.store(&key_name, &master).unwrap();
    let listed = local_call(
        &first,
        &mut first_connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"secrets/status","params":{}}),
    )
    .await;
    assert_eq!(
        listed["result"],
        serde_json::json!({"status":"available","mode":"encrypted"})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn encrypted_storage_unavailable_keyring_keeps_local_composition_running() {
    struct FixtureModel;
    impl OperationClient for FixtureModel {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                match sink {
                    Some(sink) => {
                        assert_eq!(request.url(), "https://release.example.test/v1/responses");
                        sink.emit(b"data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"release-agent-ok\"}]}]}}\n\n")?;
                        Ok(ClientResponse::new(200, vec![], vec![]))
                    }
                    None => {
                        panic!(
                            "unexpected non-streaming fixture request: {}",
                            request.url()
                        );
                    }
                }
            })
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let mut runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
    runtime.secrets = Arc::new(
        ash_secrets::ProfileSecretStore::open(
            profile.path().join("secrets"),
            Arc::new(ash_secrets::UnavailableSecretStore),
        )
        .unwrap(),
    );
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_profile_runtime(Arc::new(runtime))
            .with_codex_home(profile.path().join("codex"))
            .with_model_operation_client(Arc::new(FixtureModel))
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}),
    ).await;
    let response = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"secrets/status","params":{}}),
    )
    .await;
    assert_eq!(
        response["result"],
        serde_json::json!({"status":"unavailable","mode":"encrypted"})
    );
    let next_id = std::cell::Cell::new(3);
    let rpc = async |connection: &mut ConnectionState, method: &str, params: serde_json::Value| {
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
    // Headless acceptance profiles contain no credentials. Explicit file storage keeps
    // their anonymous model fixture independent of an unavailable desktop keyring.
    let storage = rpc(
        &mut connection,
        "secrets/storageMode/set",
        serde_json::json!({"mode":"file"}),
    )
    .await;
    assert_eq!(
        storage,
        serde_json::json!({"status":"available","mode":"file"})
    );
    rpc(
        &mut connection,
        "provider/configure",
        serde_json::json!({"commandId":"release-model-config","expectedRevision":0,"config":{
            "connection":"custom-release","provider":"custom-release","baseUrl":"https://release.example.test/v1",
            "custom":{"name":"Release fixture","protocol":"responses","model":"fixture-model","contextWindow":272000}
        }}),
    ).await;
    let created = rpc(
        &mut connection,
        "session/create",
        serde_json::json!({"commandId":"release-create","title":"Headless release fixture","access":"workspace", "executionTarget":null}),
    ).await;
    let session = &created["session"]["sessionId"];
    let thread = &created["session"]["threads"][0]["threadId"];
    let initial = rpc(
        &mut connection,
        "session/thread/read",
        serde_json::json!({"sessionId":session,"threadId":thread}),
    )
    .await;
    rpc(
        &mut connection,
        "session/request",
        serde_json::json!({"commandId":"release-turn","sessionId":session,"request":{
            "type":"startTurn","threadId":thread,"expectedSequence":initial["thread"]["sequence"],
            "model":{"provider":"custom-release","model":"fixture-model"},"input":[{"type":"text","text":"Reply release-agent-ok"}]
        }}),
    ).await;
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    loop {
        let snapshot = rpc(
            &mut connection,
            "session/thread/read",
            serde_json::json!({"sessionId":session,"threadId":thread}),
        )
        .await;
        let turn = &snapshot["thread"]["turns"][0];
        if turn["status"] == "completed" {
            assert!(snapshot.to_string().contains("release-agent-ok"));
            break;
        }
        assert!(std::time::Instant::now() < deadline, "{snapshot}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_profile_hosts_observe_plugin_activation_and_revocation_commits() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let source = tempfile::tempdir().unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let empty = open_app_server(
        AppServerOptions::new(profile.path())
            .with_profile_runtime(Arc::clone(&runtime))
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let sibling = open_app_server(
        AppServerOptions::new(profile.path())
            .with_profile_runtime(Arc::clone(&runtime))
            .with_dir_root(directory.path())
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connections = [empty.connection(), sibling.connection()];
    for (server, connection) in [&empty, &sibling].into_iter().zip(&mut connections) {
        local_call(
            server,
            connection,
            serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"plugin-owner-test","version":"1"},"capabilities":{}}}),
        ).await;
    }
    let authority = &runtime.plugin_authority;
    let package = authority
        .install_local(
            PluginAuthorityCommandId::new("install-shared").unwrap(),
            0,
            &connector_plugin(source.path()),
        )
        .unwrap()
        .package;
    for command in [
        PluginAuthorityCommand::Enable {
            package: package.clone(),
        },
        PluginAuthorityCommand::Grant {
            package: package.clone(),
        },
    ] {
        authority
            .apply(plugin_request(
                authority,
                &format!("activate-{}", authority.snapshot().revision()),
                command,
            ))
            .unwrap();
    }
    for (server, connection) in [&empty, &sibling].into_iter().zip(&mut connections) {
        let response = local_call(
            server,
            connection,
            serde_json::json!({"jsonrpc":"2.0","id":2,"method":"plugin/list","params":{}}),
        )
        .await;
        assert_eq!(
            response["result"]["packages"][0]["effective"], true,
            "{response}"
        );
    }
    authority
        .apply(plugin_request(
            authority,
            "revoke-shared",
            PluginAuthorityCommand::RevokeGrant { package },
        ))
        .unwrap();
    for (server, connection) in [&empty, &sibling].into_iter().zip(&mut connections) {
        let response = local_call(
            server,
            connection,
            serde_json::json!({"jsonrpc":"2.0","id":3,"method":"plugin/list","params":{}}),
        )
        .await;
        assert_eq!(
            response["result"]["packages"][0]["effective"], false,
            "{response}"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_profile_runtime_rejects_a_second_secret_store_authority() {
    let profile = tempfile::tempdir().unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let authority = PluginActivationAuthority::open(profile.path().join("plugins")).unwrap();
    let options = AppServerOptions::new(profile.path())
        .with_profile_runtime(runtime)
        .without_built_in_skills()
        .with_plugin_authority(authority, Arc::new(MemorySecretStore::default()))
        .unwrap();

    let error = match open_app_server(options, crate::TEST_ADAPTERS).await {
        Ok(_) => panic!("a second profile SecretStore authority must be rejected"),
        Err(error) => error,
    };
    assert_eq!(
        error.0,
        "shared profile runtime and Connector runtime use different SecretStore authorities"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_profile_runtime_owns_exactly_one_extension_packages_authority() {
    let profile = tempfile::tempdir().unwrap();
    let runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
    let first_config = ash_core_plugins::RemoteExtensionsConfig::new(
        "https://marketplace.example/metadata/".parse().unwrap(),
        "https://marketplace.example/targets/".parse().unwrap(),
        vec![1],
        profile.path().join("cache-a"),
    )
    .unwrap();
    let vendor = ash_core_plugins::RemoteExtensionsConfig::new(
        "https://vendor.example/metadata/".parse().unwrap(),
        "https://vendor.example/targets/".parse().unwrap(),
        vec![3],
        profile.path().join("vendor-cache"),
    )
    .unwrap();
    let first_config = BTreeMap::from([
        (
            ash_utils_plugins::ExtensionSourceId::new("ash").unwrap(),
            first_config,
        ),
        (
            ash_utils_plugins::ExtensionSourceId::new("vendor").unwrap(),
            vendor,
        ),
    ]);
    let first = runtime.plugins_manager(first_config.clone()).unwrap();
    let reused = runtime.plugins_manager(first_config).unwrap();
    assert!(Arc::ptr_eq(&first, &reused));
    assert!(!profile.path().join("vendor-cache").exists());

    let second_config = ash_core_plugins::RemoteExtensionsConfig::new(
        "https://other.example/metadata/".parse().unwrap(),
        "https://other.example/targets/".parse().unwrap(),
        vec![2],
        profile.path().join("cache-b"),
    )
    .unwrap();
    let second_config = BTreeMap::from([(
        ash_utils_plugins::ExtensionSourceId::new("ash").unwrap(),
        second_config,
    )]);
    let error = match runtime.plugins_manager(second_config) {
        Ok(_) => panic!("a second Extensions authority must be rejected"),
        Err(error) => error,
    };
    assert_eq!(
        error.0,
        "one profile runtime cannot use multiple Extensions authorities"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_plugin_authority_reconciles_connectors_despite_invalid_configs() {
    for invalid_source in ["directory", "user"] {
        let profile = tempfile::tempdir().unwrap();
        let source = tempfile::tempdir().unwrap();
        let plugin_root = profile.path().join("plugins");
        let store = PluginPackageStore::open(&plugin_root).unwrap();
        let installed = store
            .install_local(&connector_plugin(source.path()))
            .unwrap();
        let authority = PluginActivationAuthority::open(&plugin_root).unwrap();
        authority
            .apply(plugin_request(
                &authority,
                "install-live",
                PluginAuthorityCommand::Install {
                    package: installed.clone(),
                },
            ))
            .unwrap();
        let directory_config = profile.path().join("directory.toml");
        std::fs::write(&directory_config, "").unwrap();
        let options = AppServerOptions::new(profile.path())
            .with_dir_config(LocalDirConfigOptions::new(
                &directory_config,
                Dir::open_local(profile.path()).unwrap().id(),
            ))
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral)
            .with_plugin_authority(authority.clone(), Arc::new(MemorySecretStore::default()))
            .unwrap();
        let server = open_app_server(options, crate::TEST_ADAPTERS)
            .await
            .unwrap();
        let mut connection = server.connection();
        let initialize = server.handle_json(
        &mut connection,
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#,
    ).await;
        assert!(initialize.contains("\"result\""));
        let mut request_id = 1;
        wait_for_connector_count(&server, &mut connection, 0, &mut request_id).await;

        authority
            .apply(plugin_request(
                &authority,
                "grant-live",
                PluginAuthorityCommand::Grant {
                    package: installed.clone(),
                },
            ))
            .unwrap();
        authority
            .apply(plugin_request(
                &authority,
                "enable-live",
                PluginAuthorityCommand::Enable {
                    package: installed.clone(),
                },
            ))
            .unwrap();
        wait_for_connector_count(&server, &mut connection, 1, &mut request_id).await;

        let invalid_path = match invalid_source {
            "directory" => directory_config.clone(),
            "user" => profile.path().join("config.toml"),
            _ => unreachable!(),
        };
        std::fs::write(invalid_path, "[broken").unwrap();
        // Let the configuration monitor reject the edit before an independent authority change.
        std::thread::sleep(Duration::from_millis(250));
        authority
            .apply(plugin_request(
                &authority,
                "disable-live",
                PluginAuthorityCommand::Disable {
                    package: installed.clone(),
                },
            ))
            .unwrap();
        wait_for_connector_count(&server, &mut connection, 0, &mut request_id).await;
        authority
            .apply(plugin_request(
                &authority,
                "re-enable-live",
                PluginAuthorityCommand::Enable { package: installed },
            ))
            .unwrap();
        wait_for_connector_count(&server, &mut connection, 1, &mut request_id).await;
    }
}

struct LocalSemanticEmbedding;

#[async_trait::async_trait]
impl EmbeddingInvoker for LocalSemanticEmbedding {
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
async fn local_composition_installs_models_before_dir_activation() {
    let profile = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    std::fs::write(dir.path().join("lib.rs"), "pub fn indexed() {}\n").unwrap();
    let models = CodebaseModels::new(
        ash_codebase::EmbeddingIndexKey::new("local-test-v1").unwrap(),
        Arc::new(LocalSemanticEmbedding),
    );
    let options = AppServerOptions::new(profile.path())
        .with_dir_root(dir.path())
        .without_built_in_skills()
        .with_session_state_mode(SessionStateMode::Ephemeral);

    let server = open_app_server_with_codebase_providers(
        options,
        CodebaseProviders::new().with_models(models),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();

    assert!(server.codebase_semantic_service().is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_composition_restores_codebase_generation_after_reopen() {
    let profile = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join(".git")).unwrap();
    std::fs::write(
        dir.path().join("lib.rs"),
        "pub fn restored_after_reopen() -> bool { true }\n",
    )
    .unwrap();
    let open = async || {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_dir_root(dir.path())
                .without_built_in_skills()
                .with_session_state_mode(SessionStateMode::Ephemeral),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };

    let server = open().await;
    let mut connection = server.connection();
    let initialized = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"state-reopen-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert_eq!(initialized["result"]["capabilities"]["codebase"], true);
    let rebuilt = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"codebase/rebuild","params":{}
        }),
    )
    .await;
    let generation = rebuilt["result"]["generation"].as_u64().unwrap();
    assert!(generation > 0);
    assert_eq!(rebuilt["result"]["sourceState"], "ready");
    let final_snapshot = {
        let dir_root = ash_file_access::Dir::open_local(dir.path()).unwrap();
        let state = ash_state::StateRuntime::open(profile.path()).unwrap();
        let store = ash_codebase_store::CodebaseStore::open(&state, &dir_root.id()).unwrap();
        let persisted_index = store
            .open_codebase(dir_root, ash_codebase::CodebaseLimits::default())
            .await
            .unwrap();
        drop(connection);
        drop(server);
        // Shutdown joins the watcher worker, which may publish a pending rebuild after the RPC.
        // Capture that final publication before closing the existing database reader.
        let final_snapshot = persisted_index.snapshot().await.unwrap();
        assert!(final_snapshot.generation >= generation);
        assert_eq!(final_snapshot.indexed_file_count, 1);
        final_snapshot
    };

    {
        let dir_root = ash_file_access::Dir::open_local(dir.path()).unwrap();
        let state = ash_state::StateRuntime::open(profile.path()).unwrap();
        let store = ash_codebase_store::CodebaseStore::open(&state, &dir_root.id()).unwrap();
        let restored = store
            .open_codebase(dir_root, ash_codebase::CodebaseLimits::default())
            .await
            .unwrap()
            .snapshot()
            .await
            .unwrap();
        assert_eq!(restored, final_snapshot);
    }

    let reopened = open().await;
    let mut reopened_connection = reopened.connection();
    local_call(
        &reopened,
        &mut reopened_connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"state-reopen-test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    let mut request_id = 2;
    let status = loop {
        let status = local_call(
            &reopened,
            &mut reopened_connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":request_id,"method":"codebase/status","params":{}
            }),
        )
        .await;
        if status["result"]["sourceState"] == "ready" {
            break status;
        }
        assert!(matches!(
            status["result"]["sourceState"].as_str(),
            Some("stale" | "indexing")
        ));
        request_id += 1;
        assert!(request_id < 102, "restored codebase did not become ready");
        std::thread::sleep(Duration::from_millis(10));
    };
    assert_eq!(status["result"]["sourceState"], "ready");
    assert!(status["result"]["generation"].as_u64().unwrap() >= final_snapshot.generation);
    let search = local_call(
        &reopened,
        &mut reopened_connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":request_id + 1,"method":"codebase/search",
            "params":{"query":"restored_after_reopen","maxResults":10}
        }),
    )
    .await;
    assert_eq!(search["result"]["hits"][0]["path"], "lib.rs");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn initial_dir_without_permissions_remains_restricted() {
    let profile = tempfile::tempdir().unwrap();
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("readable.txt"), "restricted\n").unwrap();
    let options = AppServerOptions::new(profile.path())
        .with_user_config_dir_root(dir.path())
        .without_built_in_skills()
        .with_session_state_mode(SessionStateMode::Ephemeral);

    let server = open_app_server(options, crate::TEST_ADAPTERS)
        .await
        .unwrap();

    assert!(!server.selected_dir_allows(ash_file_access::Permission::ExecuteCommands));
}

struct UnusedSearchBackend;

#[async_trait::async_trait]
impl WebSearchBackend for UnusedSearchBackend {
    fn service_name(&self) -> &str {
        "test search"
    }

    fn network_scopes(&self) -> Vec<String> {
        vec!["search.example.com".into()]
    }

    fn credential_reference(&self) -> Option<String> {
        None
    }

    async fn search(
        &self,
        _: &WebSearchRequest,
        _: &ash_async_utils::CancellationToken,
    ) -> Result<WebSearchResponse, WebSearchError> {
        panic!("composition test does not execute search")
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_web_search_is_absent_by_default_and_registered_when_injected() {
    let profile = tempfile::tempdir().unwrap();
    let default_server = open_app_server(
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    assert!(
        default_server
            .local_tool_runtime()
            .unwrap()
            .definitions()
            .iter()
            .all(|definition| definition.name.as_str() != "web_search")
    );

    let injected_profile = tempfile::tempdir().unwrap();
    let injected_server = open_app_server(
        AppServerOptions::new(injected_profile.path())
            .without_built_in_skills()
            .with_session_state_mode(SessionStateMode::Ephemeral)
            .with_web_search_backend(Arc::new(UnusedSearchBackend)),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    assert!(
        injected_server
            .local_tool_runtime()
            .unwrap()
            .definitions()
            .iter()
            .any(|definition| definition.name.as_str() == "web_search")
    );
}

fn remove_config_files(path: &Path) {
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(path.with_extension("toml"));
    let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    let _ = std::fs::remove_file(format!("{}-wal", path.display()));
}

fn model_ref(model: &str) -> ModelRef {
    ModelRef::new(
        ProviderId::new("openai-compatible").unwrap(),
        ModelId::new(model).unwrap(),
    )
}

#[test]
fn sol_usable_context_is_independent_of_compaction_and_preserves_output_reservations() {
    let registry = ProviderConfigRegistry::builtin();
    let manager = ash_models_manager::ModelsManager::new(registry.clone());
    let model = ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("gpt-6.1-sol").unwrap(),
    );
    let resolved = manager
        .resolve_static(&model, &ash_models_manager::ModelRequirements::agent())
        .unwrap();
    let entry = resolved.entry();
    let mut provider = ModelProviderConfig::new(model.provider.clone());
    for (expanded, window, usable, pressure) in [
        (false, 500_000, 475_000, 425_000),
        (true, 872_000, 828_400, 741_200),
    ] {
        entry
            .apply_preferences(
                &mut provider,
                &ash_models_manager::ModelPreferencesUpdate {
                    acceleration: Patch::Missing,
                    long_context: Some(expanded),
                    ultra: None,
                },
            )
            .unwrap();
        let context = ModelContext::resolve(entry, &provider, &registry).unwrap();
        assert_eq!(
            context.info.context_window,
            ash_protocol::ContextWindow::Known(window)
        );
        assert_eq!(context.usable_input(), Some(usable));
        assert_eq!(context.available_input(), Some(pressure));
        let ash_core::ResolvedContextBudget::CoreManaged(limits) =
            context.require_budget().unwrap().resolve().unwrap()
        else {
            panic!("Sol has an explicit context budget");
        };
        assert_eq!(limits.hard_maximum_input().get(), usable);
        assert_eq!(limits.maximum_input().get(), pressure);
    }
    provider.max_output_tokens = Some(64_000);
    let context = ModelContext::resolve(entry, &provider, &registry).unwrap();
    assert_eq!(context.usable_input(), Some(872_000 - 64_000 - 1_024));
    let other = ModelRef::new(model.provider.clone(), ModelId::new("gpt-6-astra").unwrap());
    let resolved = manager
        .resolve_static(&other, &ash_models_manager::ModelRequirements::agent())
        .unwrap();
    let context = ModelContext::resolve(
        resolved.entry(),
        &ModelProviderConfig::new(other.provider),
        &registry,
    )
    .unwrap();
    assert_eq!(context.usable_input(), Some(272_000 - 4_096 - 1_024));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_model_context_enables_core_managed_compaction() {
    let provider = ProviderId::new("openai").unwrap();
    let model = ModelId::new("gpt-5.6").unwrap();
    let mut provider_config = ModelProviderConfig::new(provider.clone());
    provider_config.max_output_tokens = Some(2_048);
    provider_config.model_context = BTreeMap::from([(
        model.clone(),
        ModelContextConfig {
            context_window: Some(20_000),
            long_context: None,
            auto_compact_token_limit: Some(15_000),
        },
    )]);
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap());
    let configured = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-context").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new(provider.clone().as_str())
                    .unwrap(),
                config: provider_config,
            },
        })
        .unwrap();
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-context-model").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                time_context: ash_protocol::Patch::Missing,
                features: Default::default(),
                model: Patch::Value(ModelRef::new(provider.clone(), model.clone())),
                ..Default::default()
            }),
        })
        .unwrap();
    let provider_configs = ProviderConfigRegistry::builtin();
    let secrets = Arc::new(MemorySecretStore::default());
    ash_model_provider::ProviderCredentialService::new(provider_configs.clone(), secrets.clone())
        .set_api_key(
            &ash_protocol::ModelConnectionId::new("openai").unwrap(),
            b"test-key".to_vec(),
        )
        .unwrap();
    let catalog_provider = Arc::new(ModelProviderRuntime::with_secrets(
        provider_configs.clone(),
        secrets,
    ));
    let service = ConfigBackedModelService {
        config,
        dir_config: None,
        provider_configs,
        models_manager: catalog_provider.models_manager(),
        catalog_provider,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };
    assert_eq!(
        service
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        ContextBudget::core_managed(
            ContextTokenCount::new(20_000),
            ContextTokenCount::new(2_048),
            ContextTokenCount::new(1_024),
            ContextCompactionLimit::Tokens(ContextTokenCount::new(15_000)),
        )
    );
    let models = service.list().await.unwrap();
    let entry = models
        .iter()
        .find(|entry| entry.model == ModelRef::new(provider.clone(), model.clone()))
        .unwrap();
    assert_eq!(entry.context_window, Some(20_000));
    assert_eq!(entry.maximum_context_window, Some(872_000));
    assert_eq!(entry.discovered, None);
    assert_eq!(entry.auto_compact_token_limit, Some(15_000));
    assert_eq!(entry.available_context_window, Some(15_000 - 2_048 - 1_024));
    assert_eq!(entry.usable_context_window, Some(20_000 - 2_048 - 1_024));
    let serialized = serde_json::to_value(entry).unwrap();
    assert_eq!(serialized["context_window"], 20_000);
    assert_eq!(serialized["auto_compact_token_limit"], 15_000);
    assert!(serialized.get("available_context_window").is_some());
    let frozen = service
        .snapshot(ModelSelection::ConfiguredDefault)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        frozen
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        service
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap()
    );
    let snapshot = service.config.read_snapshot().unwrap();
    let connection_id = ash_protocol::ModelConnectionId::new("openai").unwrap();
    let mut invalid = snapshot.values.connections[&connection_id].clone();
    invalid
        .model_context
        .get_mut(&model)
        .unwrap()
        .context_window = Some(1_000);
    service
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("exhaust-input-capacity").unwrap(),
            expected_revision: snapshot.revision,
            command: UserConfigCommand::ConfigureConnection {
                connection: connection_id,
                config: invalid,
            },
        })
        .unwrap();
    assert!(
        matches!(service.context_budget(ModelSelection::ConfiguredDefault).await,
        Err(CoreError::ModelFailure(failure)) if !failure.retryable && failure.message.contains("leave room for input"))
    );
    let models = service.list().await.unwrap();
    let invalid = models
        .iter()
        .find(|entry| entry.model.model == model && entry.model.provider == provider)
        .unwrap();
    assert_eq!(invalid.context_window, Some(1_000));
    assert_eq!(invalid.available_context_window, None);
    assert!(
        frozen
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .is_ok()
    );
    let snapshot = service.config.read_snapshot().unwrap();
    let connection = ash_protocol::ModelConnectionId::new("openai").unwrap();
    let mut config = snapshot.values.connections[&connection].clone();
    config.model_context.remove(&model);
    service
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("use-declared-context-default").unwrap(),
            expected_revision: snapshot.revision,
            command: UserConfigCommand::ConfigureConnection { connection, config },
        })
        .unwrap();
    let selected = ModelRef::new(provider, model);
    let spec = model_provider_info::find_static_model(&selected).unwrap();
    let ash_protocol::ContextWindow::Known(default_window) = spec.context_window else {
        panic!("the selected model declares its default budget");
    };
    let compact = (u64::from(default_window) * 9 / 10) as u32;
    assert_eq!(
        service
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        ContextBudget::core_managed(
            ContextTokenCount::new(default_window),
            ContextTokenCount::new(2_048),
            ContextTokenCount::new(1_024),
            ContextCompactionLimit::Tokens(ContextTokenCount::new(compact)),
        )
    );
    let listed = service.list().await.unwrap();
    let entry = listed.iter().find(|entry| entry.model == selected).unwrap();
    assert_eq!(entry.context_window, Some(default_window));
    assert_eq!(entry.default_context_window, Some(default_window));
    assert_eq!(entry.long_context, Some(false));
    assert_eq!(
        frozen
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        ContextBudget::core_managed(
            ContextTokenCount::new(20_000),
            ContextTokenCount::new(2_048),
            ContextTokenCount::new(1_024),
            ContextCompactionLimit::Tokens(ContextTokenCount::new(15_000)),
        )
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn catalog_retirement_survives_without_a_model_availability_preflight() {
    use ash_app_server_protocol::protocol::model::ModelExecutionAvailability;
    use ash_models_manager::CatalogDiscoveryOutcome;
    use ash_models_manager::CatalogDiscoveryRequest;
    use ash_models_manager::CatalogSourceFuture;
    use ash_models_manager::DiscoveredCatalog;
    use ash_models_manager::DiscoveredModel;
    use ash_models_manager::DiscoveryCoverage;
    use ash_models_manager::ModelCatalogSource;
    use ash_models_manager::ModelMetadataPatch;
    use ash_protocol::ModelLifecycle;
    use ash_protocol::StableTurnErrorCode;

    struct CatalogSource;
    impl ModelCatalogSource for CatalogSource {
        fn discover(&self, request: CatalogDiscoveryRequest) -> CatalogSourceFuture<'_> {
            let catalog = DiscoveredCatalog::new(
                request.scope().clone(),
                DiscoveryCoverage::CompleteAgentCatalog,
                SystemTime::now(),
            )
            .with_models([DiscoveredModel::new(ModelId::new("gpt-6.1-sol").unwrap())
                .with_metadata(ModelMetadataPatch {
                    lifecycle: Some(ModelLifecycle::Retired),
                    ..Default::default()
                })]);
            Box::pin(std::future::ready(Ok(CatalogDiscoveryOutcome::Modified(
                catalog,
            ))))
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap());
    configure_openai_fixture(&config);
    let registry = ProviderConfigRegistry::builtin();
    let runtime = Arc::new(ModelProviderRuntime::new(registry.clone()));
    let service = ConfigBackedModelService {
        config,
        dir_config: None,
        provider_configs: registry,
        models_manager: runtime.models_manager(),
        catalog_provider: runtime,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };
    let config = service.resolved_config().await.unwrap();
    let binding = service
        .catalog_provider
        .catalog_binding(&config.providers[&ProviderId::new("openai").unwrap()])
        .await
        .unwrap()
        .unwrap();
    service
        .models_manager
        .refresh(binding.scope().clone(), Arc::new(CatalogSource))
        .await
        .unwrap();

    let retired = ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("gpt-6.1-sol").unwrap(),
    );
    let frozen = service
        .snapshot(ModelSelection::Session(&retired))
        .await
        .unwrap()
        .unwrap();
    let error = frozen
        .context_budget(ModelSelection::ConfiguredDefault)
        .await
        .unwrap_err();
    assert!(
        matches!(error, CoreError::ModelFailure(error) if error.code == StableTurnErrorCode::ModelRetired && !error.retryable)
    );
    assert_eq!(
        service
            .execution_availability(Some(&retired))
            .await
            .unwrap()
            .selected,
        ModelExecutionAvailability::Retired
    );
    // A provider's discovery response may omit a configured model that still works.
    assert!(
        service
            .context_budget(ModelSelection::Session(&ModelRef::new(
                ProviderId::new("openai").unwrap(),
                ModelId::new("gpt-5.6").unwrap()
            )))
            .await
            .is_ok()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn missing_context_blocks_execution_until_the_exact_model_is_configured() {
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap());
    let revision = configure_test_provider(&config, ConfigRevision::INITIAL);
    let revision = select_model(&config, "select-unknown", revision, "unknown-model");
    let registry = ProviderConfigRegistry::builtin();
    let runtime = Arc::new(ModelProviderRuntime::new(registry.clone()));
    let gate = Arc::new(ResponseGate::default());
    let service = ConfigBackedModelService {
        config: config.clone(),
        dir_config: None,
        provider_configs: registry,
        models_manager: runtime.models_manager(),
        catalog_provider: runtime,
        resolver: Arc::new(RecordingSnapshotResolver { gate: gate.clone() }),
    };
    service.list().await.unwrap();
    let frozen = service
        .snapshot(ModelSelection::ConfiguredDefault)
        .await
        .unwrap()
        .unwrap();
    let error = service
        .context_budget(ModelSelection::ConfiguredDefault)
        .await
        .unwrap_err();
    let CoreError::ModelFailure(failure) = &error else {
        panic!("missing capacity must be a configuration error")
    };
    assert_eq!(
        failure.code,
        ash_protocol::StableTurnErrorCode::ModelConfiguration
    );
    assert!(!failure.retryable);
    assert!(failure.message.contains("context window"));
    assert_eq!(
        frozen
            .context_budget(ModelSelection::ConfiguredDefault)
            .await,
        Err(error.clone())
    );
    assert_eq!(
        frozen
            .execute_async(
                ModelSelection::ConfiguredDefault,
                &ModelRequest::text("review"),
                &CancellationSource::new().token(),
                None
            )
            .await,
        Err(error.clone()),
    );
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    let thread_id = ash_protocol::ThreadId::new("context-test").unwrap();
    threads
        .create_thread(ash_core::CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("context-agent").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: ash_protocol::SessionId::new("context-session").unwrap(),
            thread_id: thread_id.clone(),
            title: "Context test".into(),
        })
        .await
        .unwrap();
    let start = async |id: &str| {
        threads
            .start_turn(
                &thread_id,
                ash_core::StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    kind: ash_protocol::TurnKind::Coding,
                    instructions: ash_protocol::TurnInstructions::new(
                        "test",
                        "context",
                        "1",
                        "Answer briefly.",
                    )
                    .unwrap(),
                    command_id: CommandId::new(id).unwrap(),
                    expected_sequence: core_api::SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    policy_revision: "test".into(),
                    approval_mode: Default::default(),
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: Vec::new(),
                    input: vec![ash_protocol::UserInput::Text {
                        text: "hello".into(),
                    }],
                },
            )
            .await
            .unwrap()
            .turn_id
    };
    let wait_for_status = async |turn: &ash_protocol::TurnId,
                                 expected: ash_protocol::TurnStatus| {
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let snapshot = threads.read_thread(&thread_id).await.unwrap();
            if snapshot
                .turns
                .iter()
                .any(|entry| &entry.turn_id == turn && entry.status == expected)
            {
                return;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "Turn did not reach {expected:?}: {snapshot:?}"
            );
            thread::sleep(Duration::from_millis(1));
        }
    };
    let turn = start("missing-budget").await;
    let executor = ash_core::TurnExecutor::without_tools(threads.clone(), frozen.clone());
    executor.start(&thread_id, &turn).await.unwrap();
    wait_for_status(&turn, ash_protocol::TurnStatus::Failed).await;
    assert_eq!(
        threads
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns
            .last()
            .unwrap()
            .failure
            .as_ref(),
        Some(failure)
    );
    assert!(!gate.state.lock().unwrap().entered);

    let mut connection = ModelProviderConfig::new(ProviderId::new("openai-compatible").unwrap());
    connection.base_url = Some("https://example.test/v1".into());
    connection.max_output_tokens = Some(2_048);
    connection.model_context.insert(
        ModelId::new("unknown-model").unwrap(),
        ModelContextConfig {
            context_window: Some(32_000),
            long_context: None,
            auto_compact_token_limit: None,
        },
    );
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("declare-context").unwrap(),
            expected_revision: revision,
            command: UserConfigCommand::ConfigureConnection {
                connection: connection.connection.clone(),
                config: connection,
            },
        })
        .unwrap();
    assert_eq!(
        service
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        ContextBudget::core_managed(
            ContextTokenCount::new(32_000),
            ContextTokenCount::new(2_048),
            ContextTokenCount::new(1_024),
            ContextCompactionLimit::Tokens(ContextTokenCount::new(28_800)),
        )
    );
    assert_eq!(
        frozen
            .context_budget(ModelSelection::ConfiguredDefault)
            .await,
        Err(error)
    );
    let ready = service
        .snapshot(ModelSelection::ConfiguredDefault)
        .await
        .unwrap()
        .unwrap();
    let turn = start("configured-budget").await;
    gate.release();
    let executor = ash_core::TurnExecutor::without_tools(threads.clone(), ready);
    executor.start(&thread_id, &turn).await.unwrap();
    wait_for_status(&turn, ash_protocol::TurnStatus::Completed).await;
    assert!(gate.state.lock().unwrap().entered);
    assert_eq!(gate.state.lock().unwrap().max_output_tokens, Some(2_048));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn config_backed_model_service_resolves_model_reasoning_effort() {
    let provider = ProviderId::new("openai").unwrap();
    let model = ModelId::new("gpt-5.6").unwrap();
    let provider_config = ModelProviderConfig::new(provider.clone());
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap());
    let configured = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-provider").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new(provider.clone().as_str())
                    .unwrap(),
                config: provider_config,
            },
        })
        .unwrap();
    let selected = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-model-with-effort").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                time_context: ash_protocol::Patch::Missing,
                model: Patch::Value(ModelRef::new(provider.clone(), model.clone())),
                model_reasoning_effort: Patch::Value(ReasoningEffort::High),
                ..Default::default()
            }),
        })
        .unwrap();
    let provider_configs = ProviderConfigRegistry::builtin();
    let catalog_provider = Arc::new(ModelProviderRuntime::new(provider_configs.clone()));
    let service = ConfigBackedModelService {
        config,
        dir_config: None,
        provider_configs,
        models_manager: catalog_provider.models_manager(),
        catalog_provider,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };
    assert_eq!(
        service
            .reasoning_config(ModelSelection::ConfiguredDefault, None)
            .await
            .unwrap(),
        Some(ash_protocol::ReasoningConfig {
            effort: ReasoningEffort::High,
            summary: false,
        })
    );
    let lightweight = service.lightweight_candidates(&provider).await.unwrap();
    assert_eq!(
        lightweight
            .iter()
            .map(|entry| entry.model.model.as_str())
            .collect::<Vec<_>>(),
        ["gpt-6-luna", "gpt-5.6-luna"],
    );
    assert!(
        service
            .lightweight_candidates(&ProviderId::new("kimi-desktop").unwrap())
            .await
            .unwrap()
            .is_empty()
    );
    let catalog = service.catalog_snapshot().await.unwrap();
    let entry = catalog
        .models
        .iter()
        .find(|entry| entry.model.model == model)
        .unwrap();
    assert_eq!(
        entry.default_reasoning_effort,
        Some(ReasoningEffort::Medium)
    );
    assert_eq!(
        entry.effective_reasoning_effort,
        Some(ReasoningEffort::High)
    );
    // A compatible level from the configured model must not leak into another selection.
    let other = ModelRef::new(provider.clone(), ModelId::new("gpt-6-sol").unwrap());
    let frozen_other = service
        .snapshot(ModelSelection::Session(&other))
        .await
        .unwrap()
        .unwrap();
    for resolved in [
        service
            .reasoning_config(ModelSelection::Session(&other), None)
            .await,
        frozen_other
            .reasoning_config(ModelSelection::ConfiguredDefault, None)
            .await,
    ] {
        assert_eq!(resolved.unwrap().unwrap().effort, ReasoningEffort::Medium);
    }
    let cleared = service
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("clear-selected-effort").unwrap(),
            expected_revision: selected.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                model_reasoning_effort: Patch::Null,
                ..Default::default()
            }),
        })
        .unwrap();
    assert_eq!(
        service
            .reasoning_config(ModelSelection::ConfiguredDefault, None)
            .await
            .unwrap(),
        Some(ash_protocol::ReasoningConfig {
            effort: ReasoningEffort::Medium,
            summary: false,
        })
    );

    let luna = ModelRef::new(provider.clone(), ModelId::new("gpt-6-luna").unwrap());
    let sol = ModelRef::new(provider, ModelId::new("gpt-6.1-sol").unwrap());
    let luna_selected = service
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-luna-with-no-reasoning").unwrap(),
            expected_revision: cleared.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                model: Patch::Value(luna.clone()),
                model_reasoning_effort: Patch::Value(ReasoningEffort::None),
                ..Default::default()
            }),
        })
        .unwrap();
    let frozen = service
        .snapshot(ModelSelection::Session(&sol))
        .await
        .unwrap()
        .unwrap();
    for (requested, expected) in [
        (None, ReasoningEffort::Medium),
        (Some(ReasoningEffort::None), ReasoningEffort::Medium),
        (Some(ReasoningEffort::High), ReasoningEffort::High),
    ] {
        for effective in [
            service
                .reasoning_config(ModelSelection::Session(&sol), requested)
                .await,
            frozen
                .reasoning_config(ModelSelection::ConfiguredDefault, requested)
                .await,
        ] {
            assert_eq!(effective.unwrap().unwrap().effort, expected);
        }
    }
    assert_eq!(
        service
            .reasoning_config(ModelSelection::ConfiguredDefault, None)
            .await
            .unwrap()
            .unwrap()
            .effort,
        ReasoningEffort::None
    );

    service
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("switch-to-sol-without-effort").unwrap(),
            expected_revision: luna_selected.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                model: Patch::Value(sol.clone()),
                ..Default::default()
            }),
        })
        .unwrap();
    let frozen_luna = service
        .snapshot(ModelSelection::Session(&luna))
        .await
        .unwrap()
        .unwrap();
    for resolved in [
        service
            .reasoning_config(ModelSelection::Session(&luna), None)
            .await,
        frozen_luna
            .reasoning_config(ModelSelection::ConfiguredDefault, None)
            .await,
    ] {
        assert_eq!(resolved.unwrap().unwrap().effort, ReasoningEffort::None);
    }
    let saved = service
        .list()
        .await
        .unwrap()
        .into_iter()
        .find(|entry| entry.model == luna)
        .unwrap();
    assert_eq!(
        saved.effective_reasoning_effort,
        Some(ReasoningEffort::None)
    );

    let claude = ModelRef::new(
        ProviderId::new("anthropic").unwrap(),
        ModelId::new("claude-sonnet-5-5").unwrap(),
    );
    let update_ultra = async |model: &ModelRef, enabled: bool| {
        let revision = service.config.read_snapshot().unwrap().revision;
        service
            .set_preferences(crate::model_catalog::ModelPreferencesCommand {
                command_id: CommandId::new(format!("{}-ultra-{enabled}", model.model)).unwrap(),
                expected_revision: revision,
                model: model.clone(),
                update: ash_models_manager::ModelPreferencesUpdate {
                    acceleration: Patch::Missing,
                    long_context: None,
                    ultra: Some(enabled),
                },
            })
            .await
            .unwrap();
    };
    let gpt_6_sol = ModelRef::new(sol.provider.clone(), ModelId::new("gpt-6-sol").unwrap());
    for (model, ordinary_effort) in [
        (&sol, ReasoningEffort::Medium),
        (&gpt_6_sol, ReasoningEffort::Medium),
    ] {
        for (enabled, expected) in [(true, Some(ReasoningEffort::ExtraHigh)), (false, None)] {
            update_ultra(model, enabled).await;
            let entry = service
                .list()
                .await
                .unwrap()
                .into_iter()
                .find(|entry| &entry.model == model)
                .unwrap();
            assert_eq!(entry.reasoning_effort_override, expected);
            assert_eq!(entry.effective_reasoning_effort, Some(ordinary_effort));
        }
    }
    update_ultra(&claude, true).await;
    let entry = service
        .list()
        .await
        .unwrap()
        .into_iter()
        .find(|entry| entry.model == claude)
        .unwrap();
    assert_eq!(entry.ultra, Some(true));
    assert_eq!(entry.reasoning_effort_override, None);
    assert_eq!(
        entry.effective_reasoning_effort,
        Some(ReasoningEffort::High)
    );
    let frozen = service
        .snapshot(ModelSelection::Session(&claude))
        .await
        .unwrap()
        .unwrap();
    for (requested, expected) in [
        (None, ReasoningEffort::ExtraHigh),
        (Some(ReasoningEffort::Low), ReasoningEffort::Low),
    ] {
        for effective in [
            service
                .reasoning_config(ModelSelection::Session(&claude), requested)
                .await,
            frozen
                .reasoning_config(ModelSelection::ConfiguredDefault, requested)
                .await,
        ] {
            assert_eq!(effective.unwrap().unwrap().effort, expected);
        }
    }
    update_ultra(&claude, false).await;
    assert_eq!(
        service
            .reasoning_config(ModelSelection::Session(&claude), None)
            .await
            .unwrap()
            .unwrap()
            .effort,
        ReasoningEffort::High
    );
    assert_eq!(
        frozen
            .reasoning_config(ModelSelection::ConfiguredDefault, None)
            .await
            .unwrap()
            .unwrap()
            .effort,
        ReasoningEffort::ExtraHigh
    );
}

fn configure_openai_fixture(config: &ConfigStore) {
    let provider = ModelProviderConfig::new(ProviderId::new("openai").unwrap());
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-openai").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: provider.connection.clone(),
                config: provider,
            },
        })
        .unwrap();
}

fn configure_test_provider(config: &ConfigStore, revision: ConfigRevision) -> ConfigRevision {
    let mut provider = ModelProviderConfig::new(ProviderId::new("openai-compatible").unwrap());
    provider.base_url = Some("https://example.test/v1".into());
    for (id, window) in [
        ("before-update", 128_000),
        ("after-update", 256_000),
        ("user-model", 128_000),
        ("dir-model", 128_000),
    ] {
        provider.model_context.insert(
            ModelId::new(id).unwrap(),
            ModelContextConfig {
                context_window: Some(window),
                long_context: None,
                auto_compact_token_limit: None,
            },
        );
    }
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new(format!("configure-test-{}", revision.get())).unwrap(),
            expected_revision: revision,
            command: UserConfigCommand::ConfigureConnection {
                connection: provider.connection.clone(),
                config: provider,
            },
        })
        .unwrap()
        .revision
}

fn select_model(
    config: &ConfigStore,
    command_id: &str,
    revision: ConfigRevision,
    model: &str,
) -> ConfigRevision {
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new(command_id).unwrap(),
            expected_revision: revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                worktrees: None,
                execution: Patch::Missing,
                advisor: Default::default(),
                context: Patch::Missing,
                time_context: ash_protocol::Patch::Missing,
                features: Default::default(),
                model: Patch::Value(model_ref(model)),
                model_reasoning_effort: Patch::Missing,
                approval_review_model: Patch::Missing,
                thread_title_model: Patch::Missing,
                thread_recap_model: Patch::Missing,
                thread_recap_enabled: Patch::Missing,
                code_review_model: Patch::Missing,
                commit_message_model: Patch::Missing,
                commit_message_enabled: Patch::Missing,
                commit_message_instructions: Patch::Missing,
                tool_mode: Patch::Missing,
                grep_backend: Patch::Missing,
                trace: Patch::Missing,
                git: Patch::Missing,
                gui: Patch::Missing,
                tui: Patch::Missing,
            }),
        })
        .unwrap()
        .revision
}

#[derive(Default)]
struct GateState {
    max_output_tokens: Option<u32>,
    entered: bool,
    released: bool,
}

#[derive(Default)]
struct ResponseGate {
    state: Mutex<GateState>,
    changed: Condvar,
}

impl ResponseGate {
    fn wait_until_entered(&self) {
        let mut state = self.state.lock().unwrap();
        while !state.entered {
            state = self.changed.wait(state).unwrap();
        }
    }

    fn wait_until_released(&self) {
        let mut state = self.state.lock().unwrap();
        state.entered = true;
        self.changed.notify_all();
        while !state.released {
            state = self.changed.wait(state).unwrap();
        }
    }

    fn release(&self) {
        let mut state = self.state.lock().unwrap();
        state.released = true;
        self.changed.notify_all();
    }
}

struct RecordingSnapshotResolver {
    gate: Arc<ResponseGate>,
}

#[derive(Default)]
struct RecordingModelProvider {
    request: Mutex<Option<ModelRuntimeRequest>>,
}

#[async_trait::async_trait]
impl ModelProvider for RecordingModelProvider {
    async fn runtime(
        &self,
        request: ModelRuntimeRequest,
    ) -> Result<Arc<dyn ModelInvoker>, ModelProviderError> {
        *self.request.lock().unwrap() = Some(request);
        Ok(Arc::new(UnavailableModel::new("recorded")))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn configured_provider_resolves_default_model_with_its_saved_endpoint() {
    let path = config_path("provider-default-runtime");
    let store = ConfigStore::open(&path).unwrap();
    let mut config = ModelProviderConfig::new(ProviderId::new("openai").unwrap());
    config.base_url = Some("https://proxy.example.test/v1".into());
    store
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-default").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new(config.provider.clone().as_str())
                    .unwrap(),
                config: config.clone(),
            },
        })
        .unwrap();
    let provider = Arc::new(RecordingModelProvider::default());
    let resolver = ModelProviderSnapshotResolver {
        model_provider: provider.clone(),
    };
    let _ = resolver
        .resolve(&store.read_snapshot().unwrap().values, None)
        .await;
    let request = provider.request.lock().unwrap().clone().unwrap();
    let first_model = model_provider_info::STATIC_MODEL_CATALOG
        .iter()
        .find(|spec| spec.provider_id == config.provider.as_str())
        .unwrap();
    assert_eq!(request.model, first_model.model_ref());
    assert_eq!(request.config, config);
    drop(store);
    remove_config_files(&path);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn subscription_model_resolution_uses_the_vendor_provider_config() {
    let provider = Arc::new(RecordingModelProvider::default());
    let resolver = ModelProviderSnapshotResolver {
        model_provider: provider.clone(),
    };
    let mut provider_config = ModelProviderConfig::new(ProviderId::new("openai").unwrap());
    provider_config.connection =
        ash_protocol::ModelConnectionId::new("chatgpt-subscription").unwrap();
    let config = ResolvedConfig {
        model: Some(ModelRef::new(
            ProviderId::new("openai").unwrap(),
            ModelId::new("gpt-5.6-sol").unwrap(),
        )),
        providers: std::collections::BTreeMap::from([(
            provider_config.provider.clone(),
            provider_config.clone(),
        )]),
        ..ResolvedConfig::default()
    };

    let _ = resolver.resolve(&config, None).await;

    let request = provider.request.lock().unwrap().clone().unwrap();
    assert_eq!(request.model, config.model.unwrap());
    assert_eq!(request.config, provider_config);
    assert_eq!(request.config.base_url, None);
}

#[test]
fn same_model_identity_uses_the_active_access_mode_for_billing() {
    let provider = ProviderId::new("openai").unwrap();
    let model = ModelRef::new(provider.clone(), ModelId::new("gpt-5.6").unwrap());
    let mut config = ResolvedConfig {
        model: Some(model),
        providers: std::collections::BTreeMap::from([(
            provider.clone(),
            ModelProviderConfig::new(provider.clone()),
        )]),
        ..ResolvedConfig::default()
    };
    assert_eq!(
        super::billing_scope_for_config(&config),
        ModelBillingScope::PublicApi
    );
    config.providers.get_mut(&provider).unwrap().connection =
        ash_protocol::ModelConnectionId::new("chatgpt-subscription").unwrap();
    assert_eq!(
        super::billing_scope_for_config(&config),
        ModelBillingScope::SubscriptionPlan
    );
}

#[async_trait::async_trait]
impl ModelSnapshotResolver for RecordingSnapshotResolver {
    async fn resolve(
        &self,
        config: &ResolvedConfig,
        _: Option<&ash_protocol::Model>,
    ) -> Arc<dyn ModelInvoker> {
        Arc::new(SnapshotModel {
            model: config
                .model
                .as_ref()
                .map(|model| model.model.as_str().to_owned())
                .unwrap_or_else(|| "unconfigured".into()),
            gate: self.gate.clone(),
        })
    }
}

struct SnapshotModel {
    model: String,
    gate: Arc<ResponseGate>,
}

struct RateLimitedReviewModel(Option<std::time::Instant>);

impl ModelService for RateLimitedReviewModel {
    fn execute_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            Err(CoreError::ModelTransient {
                failure: ash_protocol::StableTurnError::rate_limited(),
                retry_at: self.0,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn review_model_bridge_retains_rate_limit_guidance_from_the_frozen_model_service() {
    let request = ModelRequest::text("review");
    for retry_at in [None, Some(std::time::Instant::now())] {
        let invoker = ReviewModelInvoker::new(Arc::new(RateLimitedReviewModel(retry_at)))
            .await
            .unwrap();
        assert_eq!(
            invoker
                .execute_async(&request, &CancellationSource::new().token(), None)
                .await,
            Err(ModelProviderError::Api(
                ash_model_provider::ApiError::RateLimited { retry_at }
            )),
        );
    }
}

impl ModelInvoker for SnapshotModel {
    fn image_input_policy(&self) -> PromptImageDetailLimits {
        let dimension = if self.model == "before-update" {
            800
        } else {
            1_200
        };
        let limits = PromptImageResizeLimits::new(dimension, 1_000);
        PromptImageDetailLimits::new(limits, limits, limits, limits)
    }

    fn output_transport(&self) -> ash_protocol::ModelOutputTransport {
        ash_protocol::ModelOutputTransport::Unary
    }

    fn execute_async<'a>(
        &'a self,
        request: &'a ModelRequest,
        _: &'a ash_async_utils::CancellationToken,
        _: Option<&'a mut dyn ash_model_provider::ModelEventSink>,
    ) -> ash_model_provider::ModelFuture<'a> {
        Box::pin(async move {
            self.gate.state.lock().unwrap().max_output_tokens = request.max_output_tokens;
            self.gate.wait_until_released();
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(self.model.clone())],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_invocations_and_image_limits_keep_an_in_flight_snapshot() {
    let path = config_path("model-snapshot");
    let config = Arc::new(ConfigStore::open(&path).unwrap());
    let configured = configure_test_provider(&config, ConfigRevision::INITIAL);
    let before_update = select_model(&config, "select-before", configured, "before-update");
    let gate = Arc::new(ResponseGate::default());
    let provider_configs = ProviderConfigRegistry::builtin();
    let catalog_provider = Arc::new(ModelProviderRuntime::new(provider_configs.clone()));
    let model = Arc::new(ConfigBackedModelService {
        config: config.clone(),
        dir_config: None,
        provider_configs: provider_configs.clone(),
        models_manager: ModelsManager::new(provider_configs),
        catalog_provider,
        resolver: Arc::new(RecordingSnapshotResolver { gate: gate.clone() }),
    });
    let frozen = model
        .snapshot(ModelSelection::ConfiguredDefault)
        .await
        .unwrap()
        .unwrap();
    let before_budget = frozen
        .context_budget(ModelSelection::ConfiguredDefault)
        .await
        .unwrap();
    let in_flight_model = model.clone();
    let in_flight =
        tokio::spawn(async move { invoke_text(in_flight_model.as_ref(), "first").await });
    gate.wait_until_entered();
    assert_eq!(
        model
            .image_input_policy(ModelSelection::ConfiguredDefault)
            .await
            .unwrap()
            .auto,
        PromptImageResizeLimits::new(800, 1_000)
    );
    select_model(&config, "select-after", before_update, "after-update");
    gate.release();

    assert_eq!(in_flight.await.unwrap(), "before-update");
    assert_eq!(
        invoke_text(frozen.as_ref(), "advisor evidence").await,
        "before-update"
    );
    assert_eq!(invoke_text(model.as_ref(), "second").await, "after-update");
    assert_eq!(
        frozen
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        before_budget
    );
    assert_ne!(
        model
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        before_budget
    );
    assert_eq!(
        frozen
            .image_input_policy(ModelSelection::ConfiguredDefault)
            .await
            .unwrap()
            .auto,
        PromptImageResizeLimits::new(800, 1_000)
    );
    assert_eq!(
        model
            .image_input_policy(ModelSelection::ConfiguredDefault)
            .await
            .unwrap()
            .auto,
        PromptImageResizeLimits::new(1_200, 1_000)
    );
    remove_config_files(&path);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_model_resolution_applies_dir_model_at_the_next_safe_point() {
    let config_path = config_path("dir-model");
    let config = Arc::new(ConfigStore::open(&config_path).unwrap());
    let configured = configure_test_provider(&config, ConfigRevision::INITIAL);
    select_model(&config, "select-user", configured, "user-model");

    let path = dir_config_path("dir-model");
    std::fs::write(
        &path,
        r#"
[agent.model]
provider = "openai-compatible"
model = "dir-model"
"#,
    )
    .unwrap();
    let dir = Arc::new(DirConfigTracker::new(
        DirConfigStore::open(
            &path,
            DirConfigScope::new(Dir::open_local(path.parent().unwrap()).unwrap().id()),
        ),
        InitialDirGrantPolicy::HostConfiguration,
    ));
    let provider_configs = ProviderConfigRegistry::builtin();
    let catalog_provider = Arc::new(ModelProviderRuntime::new(provider_configs.clone()));
    let model = ConfigBackedModelService {
        config: config.clone(),
        dir_config: Some(dir.clone()),
        provider_configs: provider_configs.clone(),
        models_manager: ModelsManager::new(provider_configs),
        catalog_provider,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };

    let user = config.read_snapshot().unwrap();
    assert_eq!(
        model
            .resolve_config(&user)
            .await
            .unwrap()
            .model
            .unwrap()
            .model
            .as_str(),
        "dir-model"
    );
    let checkout = tempfile::tempdir().unwrap();
    let checkout_config = checkout.path().join(".ash");
    std::fs::create_dir(&checkout_config).unwrap();
    std::fs::write(
        checkout_config.join("config.toml"),
        "[agent.model]\nprovider = 'openai-compatible'\nmodel = 'checkout-model'\n",
    )
    .unwrap();
    let directory = ash_protocol::SessionExecutionTarget::Local {
        root: checkout.path().to_path_buf(),
    };
    assert_eq!(
        model
            .configured_default_for_turn(Some(&directory))
            .await
            .unwrap()
            .unwrap()
            .model
            .as_str(),
        "checkout-model"
    );
    std::fs::remove_file(checkout_config.join("config.toml")).unwrap();
    assert_eq!(
        model
            .configured_default_for_turn(Some(&directory))
            .await
            .unwrap()
            .unwrap()
            .model
            .as_str(),
        "user-model"
    );
    let (_, initial_revision) = dir.read().unwrap();
    std::fs::write(&path, "").unwrap();
    let (_, changed_revision) = dir.read().unwrap();
    assert_eq!(changed_revision.get(), initial_revision.get() + 1);

    remove_config_files(&config_path);
    let _ = std::fs::remove_file(path);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_model_resolution_rechecks_directory_config_permissions() {
    let profile = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let configured = configure_test_provider(&config, ConfigRevision::INITIAL);
    select_model(&config, "select-user", configured, "user-model");
    let path = root.path().join("config.toml");
    std::fs::write(
        &path,
        "[agent.model]\nprovider = 'openai-compatible'\nmodel = 'dir-model'\n",
    )
    .unwrap();
    let dir_id = Dir::open_local(root.path()).unwrap().id();
    let provider_configs = ProviderConfigRegistry::builtin();
    let model = ConfigBackedModelService {
        config: config.clone(),
        dir_config: Some(Arc::new(DirConfigTracker::new(
            DirConfigStore::open(&path, DirConfigScope::new(dir_id.clone())),
            InitialDirGrantPolicy::UserConfig,
        ))),
        provider_configs: provider_configs.clone(),
        models_manager: ModelsManager::new(provider_configs.clone()),
        catalog_provider: Arc::new(ModelProviderRuntime::new(provider_configs)),
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };
    let configured_model = async || {
        model
            .config_for_selection(ModelSelection::ConfiguredDefault)
            .await
            .map(|config| config.model.unwrap().model.as_str().to_owned())
    };
    assert_eq!(configured_model().await.unwrap(), "user-model");
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("grant-config").unwrap(),
            expected_revision: config.read_snapshot().unwrap().revision,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: dir_id.clone(),
                permissions: ash_file_access::Permissions::new([DirPermission::LoadConfig]),
                display_path: None,
            },
        })
        .unwrap();
    assert_eq!(configured_model().await.unwrap(), "dir-model");
    std::fs::write(&path, "[broken").unwrap();
    assert!(configured_model().await.is_err());
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("revoke-config").unwrap(),
            expected_revision: config.read_snapshot().unwrap().revision,
            command: UserConfigCommand::ForgetDirectoryGrant { dir: dir_id },
        })
        .unwrap();
    // Revocation must not even parse the now-invalid directory file.
    assert_eq!(configured_model().await.unwrap(), "user-model");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_config_watcher_applies_late_grants_and_revocation() {
    let profile = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    std::fs::write(
        profile.path().join("config.toml"),
        format!(
            "schemaVersion = {}\n[grep]\nbackend = 'ripgrep'\n",
            ash_config::CONFIG_FILE_SCHEMA_VERSION
        ),
    )
    .unwrap();
    std::fs::create_dir(root.path().join(".git")).unwrap();
    std::fs::create_dir(root.path().join(".ash")).unwrap();
    let directory = Dir::open_local(root.path()).unwrap();
    std::fs::write(root.path().join(".ash/config.toml"), DIR_DENY_CONFIG).unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    // This exercises the configuration poller; a file-indexing watcher would add unrelated
    // startup and shutdown work before the policy assertion can observe LoadConfig changes.
    let mut permissions = ash_file_access::Permissions::new([
        DirPermission::ReadFiles,
        DirPermission::BrowseFiles,
        DirPermission::SearchFiles,
        DirPermission::InspectRepository,
        DirPermission::MutateRepository,
        DirPermission::ExecuteCommands,
        DirPermission::WriteFiles,
    ]);
    let set_permissions = |id: &str, permissions| {
        runtime
            .config
            .apply(ConfigCommandRequest {
                command_id: CommandId::new(id).unwrap(),
                expected_revision: runtime.config.read_snapshot().unwrap().revision,
                command: UserConfigCommand::SetDirectoryGrant {
                    dir: directory.id(),
                    permissions,
                    display_path: None,
                },
            })
            .unwrap();
    };
    set_permissions("grant-execution", permissions.clone());
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_profile_runtime(runtime.clone())
            .with_user_config_dir_root(root.path())
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    crate::tests::create_policy_probe_thread(server.threads()).await;
    assert!(matches!(
        server.test_local_shell_policy_decision().await.unwrap(),
        ash_action_policy::ExecutionDecision::RunSandboxed(_)
    ));
    permissions =
        ash_file_access::Permissions::new(permissions.entries().chain([DirPermission::LoadConfig]));
    set_permissions("grant-load-config", permissions);
    // The poller also waits for bounded startup codebase preparation before applying policy.
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while !matches!(
        server.test_local_shell_policy_decision().await,
        Ok(ash_action_policy::ExecutionDecision::Block(
            ash_action_policy::BlockReason::DeterministicRule { reason, .. }
        )) if reason == "directory restriction"
    ) {
        assert!(
            std::time::Instant::now() < deadline,
            "directory policy was not installed after grant: {:?}",
            server.test_local_shell_policy_decision().await
        );
        std::thread::sleep(Duration::from_millis(20));
    }
    std::fs::write(root.path().join(".ash/config.toml"), "[broken").unwrap();
    set_permissions(
        "revoke-load-config",
        ash_file_access::Permissions::new([
            DirPermission::ReadFiles,
            DirPermission::BrowseFiles,
            DirPermission::SearchFiles,
            DirPermission::InspectRepository,
            DirPermission::MutateRepository,
            DirPermission::ExecuteCommands,
            DirPermission::WriteFiles,
        ]),
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while !matches!(
        server.test_local_shell_policy_decision().await,
        Ok(ash_action_policy::ExecutionDecision::RunSandboxed(_))
    ) {
        assert!(
            std::time::Instant::now() < deadline,
            "directory policy survived revocation: {:?}",
            server.test_local_shell_policy_decision().await
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn directory_edit_before_watcher_start_is_applied_without_another_event() {
    let profile = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let user = config.read_snapshot().unwrap();
    let path = root.path().join("directory.toml");
    std::fs::write(&path, "").unwrap();
    let tracker = Arc::new(DirConfigTracker::new(
        DirConfigStore::open(
            &path,
            DirConfigScope::new(Dir::open_local(root.path()).unwrap().id()),
        ),
        InitialDirGrantPolicy::HostConfiguration,
    ));
    let initial = resolve_local_config(&user, Some(&tracker)).unwrap();
    let server = AppServer::new(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(ProviderModelService::new(Arc::new(
            ash_model_provider::EchoModel,
        ))),
        ash_app_server_diff::compute,
    )
    .await
    .unwrap()
    .with_ephemeral_environment_state()
    .with_config_store(config.clone())
    .with_environment_config(&initial)
    .with_local_environment_host(
        None,
        crate::server::DirGrantPolicy::HostSelectedDirs(
            ash_file_access::GrantSource::HostConfiguration,
        ),
    )
    .await
    .unwrap();
    server
        .initialize_local_dir_root(
            root.path().to_path_buf(),
            crate::local::InitialDirGrantPolicy::HostConfiguration,
        )
        .await
        .unwrap();
    crate::tests::create_policy_probe_thread(server.threads()).await;
    assert!(matches!(
        server.test_local_shell_policy_decision().await.unwrap(),
        ash_action_policy::ExecutionDecision::RunSandboxed(_)
    ));
    std::fs::write(&path, DIR_DENY_CONFIG).unwrap();
    tracker.read().unwrap();
    let network_policy = OutboundNetworkPolicy::new(NetworkAccess::Any);
    let network = ash_http_client::OutboundNetworkSnapshot::with_policy(
        ash_http_client::HttpClientConfig::default(),
        network_policy.clone(),
    )
    .unwrap();
    let mcp_updates = McpCatalogUpdates::default();
    let intents = Arc::clone(&server.mcp_runtime);
    let _watcher = ToolConfigWatcher::start(ToolConfigWatcherInputs {
        built_in_tools: None,
        config,
        network,
        network_policy,
        dir_config: Some(tracker),
        environment_tools: server.local_tool_runtime().unwrap(),
        environment_runtime: server.environment_runtime_control().unwrap(),
        connector_runtime: None,
        mcp_oauth: Arc::new(McpOAuthService::new(
            Arc::new(ash_secrets::MemorySecretStore::default()),
            [],
        )),
        mcp_changes: mcp_updates.subscribe(),
        mcp_updates,
        mcp_runtime_intent_changes: intents.subscribe(),
        mcp_runtime: intents,
    });
    // Startup codebase preparation shares this poller; observe the policy itself afterward.
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while !matches!(
        server.test_local_shell_policy_decision().await,
        Ok(ash_action_policy::ExecutionDecision::Block(
            ash_action_policy::BlockReason::DeterministicRule { reason, .. }
        )) if reason == "directory restriction"
    ) {
        assert!(
            std::time::Instant::now() < deadline,
            "startup directory edit was not applied: {:?}",
            server.test_local_shell_policy_decision().await
        );
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn built_in_catalog_excludes_configured_custom_models() {
    let path = config_path("models-manager-catalog");
    let config = Arc::new(ConfigStore::open(&path).unwrap());
    let configured = configure_test_provider(&config, ConfigRevision::INITIAL);
    select_model(&config, "select-custom", configured, "custom-model");
    let provider_configs = ProviderConfigRegistry::builtin();
    let catalog_provider = Arc::new(ModelProviderRuntime::new(provider_configs.clone()));
    let model = ConfigBackedModelService {
        config,
        dir_config: None,
        provider_configs: provider_configs.clone(),
        models_manager: ModelsManager::new(provider_configs),
        catalog_provider,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };

    let models = model.list().await.unwrap();

    let api_models = models
        .iter()
        .filter(|entry| entry.model.provider.as_str() == "openai")
        .map(|entry| entry.model.model.as_str())
        .collect::<Vec<_>>();
    assert!(api_models.contains(&"gpt-5.6"));
    for model in ["gpt-5.4", "gpt-5.5", "o3"] {
        assert!(!api_models.contains(&model), "{model}");
    }
    assert!(models.iter().any(|entry| {
        entry.model.provider.as_str() == "openai" && entry.model.model.as_str() == "gpt-6-astra"
    }));

    assert!(
        models
            .iter()
            .all(|entry| entry.model != model_ref("custom-model"))
    );
    for provider in ["bigmodel", "zai"] {
        assert_eq!(
            models
                .iter()
                .filter(|entry| entry.model.provider.as_str() == provider
                    && entry.model.model.as_str() == "glm-5.1")
                .count(),
            1
        );
    }
    assert!(!models.iter().any(|entry| matches!(
        entry.model.provider.as_str(),
        "glm" | "bigmodel-coding-plan" | "zai-coding-plan"
    )));
    let openai = models
        .iter()
        .find(|entry| {
            entry.model.provider.as_str() == "openai" && entry.model.model.as_str() == "gpt-5.6"
        })
        .unwrap();
    assert_eq!(openai.context_window, Some(272_000));
    assert_eq!(openai.maximum_context_window, Some(872_000));
    assert_eq!(
        openai.capabilities.image_detail_original,
        ash_protocol::CapabilitySupport::Supported
    );
    remove_config_files(&path);
}

struct OllamaCatalogClient;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn custom_provider_discovery_controls_discovered_view_without_mutating_config() {
    struct Client {
        calls: std::sync::atomic::AtomicUsize,
    }
    impl OperationClient for Client {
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
                assert_eq!(request.url(), "https://example.test/v1/models");
                match self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) {
                    1 => return Ok(ClientResponse::new(200, vec![], br#"{"data":[]}"#.to_vec())),
                    2 => {
                        return Ok(ClientResponse::new(
                            401,
                            vec![],
                            b"secret-response".to_vec(),
                        ));
                    }
                    _ => {}
                }
                Ok(ClientResponse::new(
                    200,
                    vec![],
                    br#"{"data":[{"id":"custom-model"}]}"#.to_vec(),
                ))
            })
        }
    }
    let path = config_path("custom-model-catalog");
    let config = Arc::new(ConfigStore::open(&path).unwrap());
    let provider = ProviderId::new("custom-example").unwrap();
    let mut connection = ModelProviderConfig::new(provider.clone());
    connection.base_url = Some("https://example.test/v1".into());
    connection.custom = Some(model_provider_info::CustomProviderConfig {
        model_aliases: Default::default(),
        context_window: 272_000,
        order: 0,
        model: None,
        name: "Example".into(),
        protocol: model_provider_info::CustomProviderProtocol::Responses,
    });
    connection.model_context.insert(
        ModelId::new("private-first").unwrap(),
        model_provider_info::ModelContextConfig {
            context_window: Some(272_000),
            long_context: None,
            auto_compact_token_limit: None,
        },
    );
    connection.model_context.insert(
        ModelId::new("private-second").unwrap(),
        model_provider_info::ModelContextConfig {
            context_window: Some(1_000_000),
            long_context: None,
            auto_compact_token_limit: None,
        },
    );
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("create-custom").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new(provider.clone().as_str())
                    .unwrap(),
                config: connection,
            },
        })
        .unwrap();
    let client = Arc::new(Client {
        calls: std::sync::atomic::AtomicUsize::new(0),
    });
    let provider_configs = ProviderConfigRegistry::builtin();
    let catalog_provider = Arc::new(ModelProviderRuntime::with_client(
        provider_configs.clone(),
        client.clone(),
    ));
    let model = ConfigBackedModelService {
        config,
        dir_config: None,
        provider_configs,
        models_manager: catalog_provider.models_manager(),
        catalog_provider,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };
    let configured = model.config.read_snapshot().unwrap();
    let built_in = model.list().await.unwrap();
    assert_eq!(
        built_in
            .iter()
            .filter(|entry| entry.model.provider == provider)
            .map(|entry| (
                entry.model.model.as_str(),
                entry.context_window,
                entry.maximum_context_window,
                entry.discovered
            ))
            .collect::<Vec<_>>(),
        [
            ("private-first", Some(272_000), None, Some(false)),
            ("private-second", Some(1_000_000), None, Some(false))
        ]
    );
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    let fetched = model
        .refresh(&ash_protocol::ModelConnectionId::new(provider.as_str()).unwrap())
        .await
        .unwrap();
    assert_eq!(
        fetched
            .iter()
            .map(|entry| entry.model.clone())
            .collect::<Vec<_>>(),
        [ModelRef::new(
            provider.clone(),
            ModelId::new("custom-model").unwrap(),
        )]
    );
    assert_eq!(fetched[0].discovered, Some(true));
    assert_eq!(fetched[0].maximum_context_window, None);
    let picker = model
        .picker_snapshot(ash_app_server_protocol::protocol::model::ModelPickerRead::Auto)
        .await
        .unwrap();
    assert_eq!(
        picker
            .models
            .iter()
            .map(|entry| entry.model.model.as_str())
            .collect::<Vec<_>>(),
        ["custom-model", "private-first", "private-second"]
    );
    let listed = model.list().await.unwrap();
    assert_eq!(
        listed
            .iter()
            .filter(|entry| entry.model.provider == provider)
            .map(|entry| entry.model.model.as_str())
            .collect::<Vec<_>>(),
        ["custom-model", "private-first", "private-second"]
    );
    assert_eq!(model.config.read_snapshot().unwrap(), configured);
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 1);
    assert!(
        model
            .refresh(&ash_protocol::ModelConnectionId::new(provider.as_str()).unwrap())
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(model.list().await.unwrap(), built_in);
    assert_eq!(model.config.read_snapshot().unwrap(), configured);
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 2);
    assert_eq!(
        model
            .refresh(&ash_protocol::ModelConnectionId::new(provider.as_str()).unwrap())
            .await,
        Err(crate::model_catalog::ModelCatalogRefreshError::Authentication)
    );
    assert_eq!(model.list().await.unwrap(), built_in);
    assert_eq!(model.config.read_snapshot().unwrap(), configured);
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 3);
    let snapshot = model.catalog_snapshot().await.unwrap();
    let status = snapshot
        .catalog_statuses
        .iter()
        .find(|status| status.connection == provider.as_str())
        .unwrap();
    assert_eq!(status.provider, provider.as_str());
    assert!(status.issues.contains(
        &ash_app_server_protocol::protocol::model::ModelCatalogIssue::AuthenticationRequired
    ));
    let wire = serde_json::to_string(status).unwrap();
    assert!(!wire.contains("secret-response"));
    assert!(!wire.contains("example.test"));
    assert_eq!(
        model
            .refresh(&ash_protocol::ModelConnectionId::new(provider.as_str()).unwrap())
            .await
            .unwrap(),
        fetched
    );
    assert!(
        model
            .list()
            .await
            .unwrap()
            .iter()
            .any(|entry| entry.model == fetched[0].model)
    );
    assert_eq!(model.config.read_snapshot().unwrap(), configured);
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 4);

    let mut connection = configured.values.providers[&provider].clone();
    connection.custom.as_mut().unwrap().model = Some(fetched[0].model.model.clone());
    model
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-discovered-model").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new(provider.clone().as_str())
                    .unwrap(),
                config: connection,
            },
        })
        .unwrap();
    assert_eq!(model.list().await.unwrap(), built_in);
    assert_eq!(client.calls.load(std::sync::atomic::Ordering::SeqCst), 4);
    drop(model);
    remove_config_files(&path);
}

impl OperationClient for OllamaCatalogClient {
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
            let body = match request.url() {
                "http://localhost:11434/api/tags" => {
                    br#"{"models":[{"name":"llama3.1:8b"}]}"#.to_vec()
                }
                "http://localhost:11434/api/show" => {
                    br#"{"capabilities":["completion","tools"]}"#.to_vec()
                }
                endpoint => panic!("unexpected Ollama endpoint: {endpoint}"),
            };
            Ok(ClientResponse::new(200, Vec::new(), body))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn local_catalog_includes_models_installed_in_configured_ollama() {
    let path = config_path("ollama-model-catalog");
    let config = Arc::new(ConfigStore::open(&path).unwrap());
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-ollama").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new(
                    ProviderId::new("ollama").unwrap().as_str(),
                )
                .unwrap(),
                config: ModelProviderConfig::new(ProviderId::new("ollama").unwrap()),
            },
        })
        .unwrap();
    let provider_configs = ProviderConfigRegistry::builtin();
    let catalog_provider = Arc::new(ModelProviderRuntime::with_client(
        provider_configs.clone(),
        Arc::new(OllamaCatalogClient),
    ));
    let model = ConfigBackedModelService {
        config,
        dir_config: None,
        provider_configs,
        models_manager: catalog_provider.models_manager(),
        catalog_provider,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };

    let initial = model.list().await.unwrap();
    let models = model
        .refresh(&ash_protocol::ModelConnectionId::new("ollama").unwrap())
        .await
        .unwrap();
    assert_eq!(model.list().await.unwrap(), initial);

    assert!(models.iter().any(|entry| {
        entry.model.provider.as_str() == "ollama" && entry.model.model.as_str() == "llama3.1:8b"
    }));
    remove_config_files(&path);
}

async fn invoke_text(model: &dyn ModelService, prompt: &str) -> String {
    model
        .execute_async(
            core_api::ModelSelection::ConfiguredDefault,
            &ModelRequest::text(prompt),
            &CancellationSource::new().token(),
            None,
        )
        .await
        .unwrap()
        .text()
}

fn test_provider_registry_for(id: &str, api: ApiProfile) -> ProviderConfigRegistry {
    let mut registry = ProviderConfigRegistry::new();
    registry
        .register(
            ProviderDefinition::new(
                ProviderId::new(id).unwrap(),
                "Test",
                ProviderAdapter::OpenAiCompatible,
                api,
                EndpointPolicy::ConfiguredOnly,
                ModelCatalogPolicy::AllowUnlisted,
            )
            .with_api_key_policy(model_provider_info::ApiKeyPolicy::Unsupported)
            .with_models(
                [
                    ("before-update", 128_000),
                    ("after-update", 256_000),
                    ("user-model", 128_000),
                    ("dir-model", 128_000),
                ]
                .map(|(id, window)| {
                    let mut info = ash_protocol::ModelInfo::new(ModelId::new(id).unwrap(), id);
                    info.context_window = ash_protocol::ContextWindow::Known(window);
                    info
                }),
            ),
        )
        .unwrap();
    let mut product_registry = ProviderConfigRegistry::builtin();
    product_registry
        .merge(
            registry,
            model_provider_info::RegistryMergePolicy::ReplaceExisting,
        )
        .unwrap();
    product_registry
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn exported_tool_catalog_encodes_for_both_openai_endpoints() {
    struct CatalogClient;
    impl OperationClient for CatalogClient {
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
                let body: serde_json::Value = serde_json::from_slice(request.body()).unwrap();
                let chat = request.url().ends_with("/chat/completions");
                let tools = body["tools"].as_array().unwrap();
                for name in ["call_mcp_tool", "web_search", "read_file"] {
                    let tool = tools
                        .iter()
                        .map(|tool| if chat { &tool["function"] } else { tool })
                        .find(|tool| tool["name"] == name)
                        .unwrap_or_else(|| panic!("missing {name}"));
                    assert_eq!(tool["strict"], name == "read_file", "{name}");
                }
                let response = if chat {
                    serde_json::json!({"id":"test","choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]})
                } else {
                    assert!(request.url().ends_with("/responses"));
                    serde_json::json!({"id":"test","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"ok"}]}]})
                };
                Ok(ClientResponse::new(
                    200,
                    vec![],
                    response.to_string().into_bytes(),
                ))
            })
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_dir_root(workspace.path())
            .with_codex_home(profile.path().join("codex"))
            .with_web_search_backend(Arc::new(UnusedSearchBackend)),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut request = ModelRequest::text("check the tool definitions");
    request.tools = server.tool_catalog_for_export();
    for api in [
        ApiProfile::OpenAiResponses,
        ApiProfile::OpenAiChatCompletions,
    ] {
        let runtime = ModelProviderRuntime::with_client(
            test_provider_registry_for("test-protocol", api),
            Arc::new(CatalogClient),
        );
        let provider = ProviderId::new("test-protocol").unwrap();
        let mut config = ModelProviderConfig::new(provider.clone());
        config.base_url = Some("https://example.test/v1".into());
        let model = runtime
            .runtime(ModelRuntimeRequest::new(
                ModelRef::new(provider, ModelId::new("before-update").unwrap()),
                config,
            ))
            .await
            .unwrap();
        assert_eq!(
            model
                .execute_async(
                    &request,
                    &ash_async_utils::CancellationSource::new().token(),
                    None
                )
                .await
                .unwrap()
                .text(),
            "ok"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn missing_model_or_provider_is_a_configuration_failure_before_invocation() {
    let provider = Arc::new(RecordingModelProvider::default());
    let resolver = ModelProviderSnapshotResolver {
        model_provider: provider.clone(),
    };
    for config in [
        ResolvedConfig::default(),
        ResolvedConfig {
            model: Some(ModelRef::new(
                ProviderId::new("openai-compatible").unwrap(),
                ModelId::new("missing").unwrap(),
            )),
            ..ResolvedConfig::default()
        },
    ] {
        let model = resolver.resolve(&config, None).await;
        assert_eq!(
            model
                .execute_async(
                    &ash_protocol::ModelRequest::text("hello"),
                    &ash_async_utils::CancellationSource::new().token(),
                    None
                )
                .await,
            Err(ModelProviderError::ConfigurationMissing)
        );
        assert!(provider.request.lock().unwrap().is_none());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn message_restore_points_preserve_git_versions_after_restart() {
    let profile = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    run_local_git(repo.path(), &["init", "--quiet", "--initial-branch=main"]);
    // Content assertions compare checkout bytes, so pin the test repository
    // away from the machine's core.autocrlf setting.
    run_local_git(repo.path(), &["config", "core.autocrlf", "false"]);
    std::fs::write(repo.path().join("tracked.txt"), "initial\n").unwrap();
    run_local_git(repo.path(), &["add", "."]);
    run_local_git(repo.path(), &["commit", "--quiet", "-m", "initial"]);
    let options = || {
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_dir_root(repo.path())
    };
    let server = open_app_server(options(), crate::TEST_ADAPTERS)
        .await
        .unwrap();
    let mut connection = server.connection();
    let initialize_request = || serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"message-checkpoints","version":"1"},"capabilities":{}}});
    local_call(&server, &mut connection, initialize_request()).await;
    let policy = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"execPolicy/rule/upsert",
            "params":{"commandId":"allow-shell","expectedRevision":0,"rule":{"id":"allow-shell","selector":{"type":"source","source":"built_in_tool","sourceId":"shell-command"},"effect":{"type":"allowUnsandboxed"},"justification":"test owns this temporary repository"}}
        }),
    ).await;
    assert!(policy.get("error").is_none(), "{policy}");
    let session = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"session/create","params":{"commandId":"root","title":"Restore messages","access":"workspace", "executionTarget":{"type":"local","root":repo.path()}}}),
    ).await;
    let session_id = session["result"]["session"]["sessionId"]
        .as_str()
        .unwrap()
        .to_string();
    let thread_id = session["result"]["session"]["threads"][0]["threadId"]
        .as_str()
        .unwrap()
        .to_string();
    let server = crate::test_shell::install(server);
    let command = if cfg!(windows) {
        "echo changed>tracked.txt"
    } else {
        "printf 'changed\\n' > tracked.txt"
    };
    let started = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request","params":{"commandId":"write","sessionId":session_id,
            "request":{"type":"startShellTurn","threadId":thread_id,"expectedSequence":1,"approvalMode":"bypassPermissions","command":command,"workingDirectory":"."}}
        }),
    ).await;
    assert!(started.get("error").is_none(), "{started}");
    let mut request_id = 10;
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    loop {
        request_id += 1;
        let changes = local_call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"turnChanges/list","params":{"sessionId":session_id,"threadId":thread_id}}),
        ).await;
        if changes["result"]["changeSets"][0]["captureState"] == "sealed" {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "shell Turn did not seal: {changes}; snapshot: {:?}",
            server
                .threads()
                .read_thread(&ash_protocol::ThreadId::new(thread_id.clone()).unwrap())
                .await
                .unwrap()
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    request_id += 1;
    let checkpoints = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"session/thread/checkpoints","params":{"sessionId":session_id,"threadId":thread_id}}),
    ).await;
    let points = checkpoints["result"]["checkpoints"].as_array().unwrap();
    assert_eq!(points.len(), 2, "{checkpoints}");
    assert!(
        points
            .iter()
            .all(|point| point["workspace"]["type"] == "git"),
        "{checkpoints}"
    );
    let before_item = points[0]["itemId"].as_str().unwrap().to_string();
    let after_item = points[1]["itemId"].as_str().unwrap().to_string();

    let worktrees =
        worktree::WorktreeManager::new(worktree::WorktreeSettings::defaults(profile.path()));
    for (id, item, boundary, expected) in [
        ("before", &before_item, "before", "initial"),
        ("after", &after_item, "after", "changed"),
    ] {
        request_id += 1;
        let restored = local_call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"session/request","params":{"commandId":id,"sessionId":session_id,
            "request":{"type":"restoreMessage","threadId":thread_id,"itemId":item,"boundary":boundary,"title":id}}}),
        ).await;
        assert!(restored.get("error").is_none(), "{restored}");
        let restored_id = restored["result"]["value"]["threadId"].as_str().unwrap();
        let directories = worktrees.list(repo.path()).await.unwrap();
        let directory = directories
            .iter()
            .find(|directory| directory.owner_thread_id() == Some(restored_id))
            .unwrap();
        request_id += 1;
        let read = local_call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"session/thread/read","params":{"sessionId":session_id,"threadId":restored_id}}),
        ).await;
        assert_eq!(
            std::path::Path::new(read["result"]["directory"]["root"].as_str().unwrap()),
            directory.dir()
        );
        request_id += 1;
        let files = local_call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"fs/readFile","params":{"sessionDirectory":{"sessionId":session_id,"path":directory.dir()},"path":"tracked.txt"}}),
        ).await;
        assert!(files.get("error").is_none(), "{files}");
        assert_eq!(
            std::fs::read_to_string(directory.dir().join("tracked.txt"))
                .unwrap()
                .trim(),
            expected
        );
    }
    assert_eq!(
        std::fs::read_to_string(repo.path().join("tracked.txt")).unwrap(),
        "initial\n"
    );
    assert!(
        !run_local_git(repo.path(), &["for-each-ref", "refs/ash/messages/"])
            .trim()
            .is_empty()
    );
    drop(connection);
    drop(server);
    // Remove test-owned linked directories, leaving only retained message refs and history.
    // Recovery must not consult an old Thread binding or a surviving checkout.
    for owner in [&thread_id, "restore:after"] {
        let directories = worktrees.list(repo.path()).await.unwrap();
        let directory = directories
            .iter()
            .find(|directory| directory.owner_thread_id() == Some(owner))
            .unwrap();
        let path = directory.checkout_root().to_str().unwrap();
        run_local_git(repo.path(), &["worktree", "unlock", path]);
        run_local_git(repo.path(), &["worktree", "remove", "--force", path]);
    }
    run_local_git(repo.path(), &["gc", "--prune=now"]);
    let reopened = open_app_server(options(), crate::TEST_ADAPTERS)
        .await
        .unwrap();
    let mut connection = reopened.connection();
    local_call(&reopened, &mut connection, initialize_request()).await;
    let restored = local_call(
        &reopened,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"session/request","params":{"commandId":"after-restart","sessionId":session_id,
        "request":{"type":"restoreMessage","threadId":"restore:after","itemId":before_item,"boundary":"before","title":"after restart"}}}),
    ).await;
    assert!(restored.get("error").is_none(), "{restored}");
    let directories = worktrees.list(repo.path()).await.unwrap();
    let directory = directories
        .iter()
        .find(|directory| directory.owner_thread_id() == Some("restore:after-restart"))
        .unwrap();
    assert_eq!(
        std::fs::read_to_string(directory.dir().join("tracked.txt")).unwrap(),
        "initial\n"
    );
    let deleted = local_call(
        &reopened,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"session/request","params":{"commandId":"delete","sessionId":session_id,"request":{"type":"delete"}}}),
    ).await;
    assert!(deleted.get("error").is_none(), "{deleted}");
    let remaining = run_local_git(repo.path(), &["for-each-ref", "refs/ash/messages/"]);
    assert!(
        remaining.trim().is_empty(),
        "message refs survived: {remaining}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn storage_cleanup_preserves_archived_session_and_refuses_dirty_worktree() {
    let profile = tempfile::tempdir().unwrap();
    let repo = tempfile::tempdir().unwrap();
    run_local_git(repo.path(), &["init", "--quiet", "--initial-branch=main"]);
    run_local_git(repo.path(), &["config", "user.name", "Ash Test"]);
    run_local_git(repo.path(), &["config", "user.email", "ash@example.test"]);
    std::fs::write(repo.path().join("tracked.txt"), "initial\n").unwrap();
    run_local_git(repo.path(), &["add", "."]);
    run_local_git(repo.path(), &["commit", "--quiet", "-m", "initial"]);
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .without_built_in_skills()
            .with_dir_root(repo.path()),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.product_host_connection();
    let mut call = async |id, method: &str, params| {
        local_call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc": "2.0", "id": id, "method": method, "params": params,
            }),
        )
        .await
    };
    let initialized = call(
        1,
        "initialize",
        serde_json::json!({"clientInfo":{"name":"storage-test","version":"1"},"capabilities":{}}),
    )
    .await;
    assert!(initialized.get("error").is_none(), "{initialized}");
    let created = call(
        2,
        "session/create",
        serde_json::json!({"commandId":"storage-create","title":"Storage fixture","access":"workspace","executionTarget":{"type":"local","root":repo.path()}}),
    ).await;
    assert!(created.get("error").is_none(), "{created}");
    let session_id = &created["result"]["session"]["sessionId"];
    let archived = call(
        3,
        "session/request",
        serde_json::json!({"commandId":"storage-archive","sessionId":session_id,"request":{"type":"archive"}}),
    ).await;
    assert!(archived.get("error").is_none(), "{archived}");
    let overview = call(4, "storage/overview", serde_json::json!({})).await;
    assert!(overview.get("error").is_none(), "{overview}");
    let worktree = &overview["result"]["worktrees"][0];
    assert!(worktree["sizeBytes"].as_u64().unwrap() > 0, "{overview}");
    assert_eq!(overview["result"]["worktreeBytes"], worktree["sizeBytes"]);
    assert!(overview["result"]["sessionBytes"].as_u64().unwrap() > 0);
    let identity = &worktree["identity"];
    let checkout = std::path::Path::new(identity["checkoutRoot"].as_str().unwrap());
    let uncommitted = checkout.join("uncommitted.txt");
    std::fs::write(&uncommitted, "keep me").unwrap();
    let refused = call(5, "storage/worktree/cleanup", identity.clone()).await;
    assert!(refused.get("error").is_some(), "{refused}");
    assert_eq!(std::fs::read_to_string(&uncommitted).unwrap(), "keep me");
    run_local_git(checkout, &["add", "uncommitted.txt"]);
    run_local_git(checkout, &["commit", "--quiet", "-m", "detached change"]);
    let refused = call(6, "storage/worktree/cleanup", identity.clone()).await;
    assert!(refused.get("error").is_some(), "{refused}");
    assert!(uncommitted.is_file());
    run_local_git(
        checkout,
        &["switch", "--quiet", "-c", "keep-detached-change"],
    );
    let cleaned = call(7, "storage/worktree/cleanup", identity.clone()).await;
    assert!(cleaned.get("error").is_none(), "{cleaned}");
    assert!(!checkout.exists());
    assert_eq!(
        run_local_git(
            repo.path(),
            &["show", "keep-detached-change:uncommitted.txt"]
        ),
        "keep me"
    );
    let sessions = call(8, "session/list", serde_json::json!({})).await;
    assert_eq!(sessions["result"]["sessions"][0]["sessionId"], *session_id);
    assert_eq!(sessions["result"]["sessions"][0]["status"], "archived");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn xai_subscription_catalog_drives_model_selection_context_and_invocation() {
    use ash_secrets::SecretStore;
    struct Proxy {
        window: std::sync::atomic::AtomicU32,
    }
    impl OperationClient for Proxy {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                match sink {
                    Some(sink) => {
                        assert_eq!(
                            request.url(),
                            "https://cli-chat-proxy.grok.com/v1/responses"
                        );
                        let body: serde_json::Value =
                            serde_json::from_slice(request.body()).unwrap();
                        assert_eq!(body["model"], "grok-4.7");
                        sink.emit(b"data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"hello\"}]}]}}\n\n")?;
                        Ok(ClientResponse::new(200, vec![], vec![]))
                    }
                    None => {
                        assert_eq!(
                            request.url(),
                            "https://cli-chat-proxy.grok.com/v1/models-v2"
                        );
                        Ok(ClientResponse::new(
                            200,
                            vec![],
                            serde_json::to_vec(&serde_json::json!({"data":[{
                "model":"grok-test", "apiBackend":"responses",
                "contextWindow":self.window.load(std::sync::atomic::Ordering::SeqCst),
                "reasoningEfforts":["high"], "reasoningEffort":"high"
            }, {"model":"grok-older", "apiBackend":"responses"}]}))
                            .unwrap(),
                        ))
                    }
                }
            })
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap());
    let secrets = Arc::new(MemorySecretStore::default());
    secrets.store(&ash_secrets::SecretKey::new("provider/xai/current/oauth").unwrap(), &ash_secrets::SecretValue::new(br#"{"access_token":"fixture","refresh_token":"fixture-refresh","token_type":"Bearer","scope":"","expires_at":4102444800,"account_id":"a","credential_revision":1}"#.to_vec())).unwrap();
    let client = Arc::new(Proxy {
        window: std::sync::atomic::AtomicU32::new(500_000),
    });
    let auth = supergrok::SuperGrokOAuth::with_client(
        secrets,
        client.clone(),
        profile.path().join("xai.lock"),
    );
    let registry = ProviderConfigRegistry::builtin();
    let runtime = Arc::new(
        ModelProviderRuntime::with_client(registry.clone(), client.clone())
            .with_supergrok_oauth(auth)
            .with_catalog_cache(profile.path().join("models")),
    );
    let service = ConfigBackedModelService {
        config: config.clone(),
        dir_config: None,
        provider_configs: registry,
        models_manager: runtime.models_manager(),
        catalog_provider: runtime.clone(),
        resolver: Arc::new(ModelProviderSnapshotResolver {
            model_provider: runtime,
        }),
    };
    let entries = service.list().await.unwrap();
    let model = ModelRef::new(
        ProviderId::new("xai").unwrap(),
        ModelId::new("grok-4.7").unwrap(),
    );
    assert!(entries.iter().any(|entry| entry.model == model));
    let discovered_before_selection = service
        .refresh(&ash_protocol::ModelConnectionId::new("xai-subscription").unwrap())
        .await
        .unwrap();
    assert!(
        discovered_before_selection
            .iter()
            .any(|entry| entry.model.model.as_str() == "grok-test")
    );
    assert!(profile.path().join("models/xai.json").is_file());
    let configured = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-xai").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new("xai-subscription").unwrap(),
                config: ModelProviderConfig::for_connection(
                    ash_protocol::ModelConnectionId::new("xai-subscription").unwrap(),
                ),
            },
        })
        .unwrap();
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("select-xai").unwrap(),
            expected_revision: configured.revision,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                model: Patch::Value(model),
                ..Default::default()
            }),
        })
        .unwrap();

    let observed = service
        .refresh(&ash_protocol::ModelConnectionId::new("xai-subscription").unwrap())
        .await
        .unwrap();
    assert!(
        observed
            .iter()
            .any(|entry| entry.model.model.as_str() == "grok-test")
    );
    assert!(
        !observed
            .iter()
            .any(|entry| entry.model.model.as_str() == "grok-4.7")
    );
    assert_eq!(service.list().await.unwrap(), entries);
    let availability = service
        .execution_availability(Some(&ModelRef::new(
            ProviderId::new("xai").unwrap(),
            ModelId::new("grok-test").unwrap(),
        )))
        .await
        .unwrap();
    use ash_app_server_protocol::protocol::model::ModelExecutionAvailability;
    assert_eq!(availability.selected, ModelExecutionAvailability::Ready);
    // The execution path can still use the configured model that discovery omitted.
    assert_eq!(
        availability.default_availability,
        ModelExecutionAvailability::Ready
    );
    assert_eq!(
        service
            .billing_scope(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        ModelBillingScope::SubscriptionPlan
    );
    let frozen = service
        .snapshot(ModelSelection::ConfiguredDefault)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        frozen
            .billing_scope(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        ModelBillingScope::SubscriptionPlan
    );
    let discovered = ModelRef::new(
        ProviderId::new("xai").unwrap(),
        ModelId::new("grok-test").unwrap(),
    );
    let frozen_discovered = service
        .snapshot(ModelSelection::Session(&discovered))
        .await
        .unwrap()
        .unwrap();
    let old_budget = frozen_discovered
        .context_budget(ModelSelection::ConfiguredDefault)
        .await
        .unwrap();
    client
        .window
        .store(240_000, std::sync::atomic::Ordering::SeqCst);
    let refreshed = service
        .refresh(&ash_protocol::ModelConnectionId::new("xai-subscription").unwrap())
        .await
        .unwrap();
    let row = refreshed
        .iter()
        .find(|entry| entry.model == discovered)
        .unwrap();
    assert_eq!(row.context_window, Some(240_000));
    let new_budget = service
        .context_budget(ModelSelection::Session(&discovered))
        .await
        .unwrap();
    assert_ne!(new_budget, old_budget);
    assert_eq!(
        frozen_discovered
            .context_budget(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        old_budget
    );
    let ash_core::ResolvedContextBudget::CoreManaged(limits) = new_budget.resolve().unwrap() else {
        panic!("discovered models require a managed budget")
    };
    assert_eq!(
        row.available_context_window,
        Some(limits.maximum_input().get())
    );
    assert_eq!(invoke_text(&service, "hi").await, "hello");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn glm_connections_use_distinct_endpoints_keys_and_billing_without_changing_the_model() {
    use ash_glm::{GlmOAuth, GlmProvider};
    use ash_protocol::ModelConnectionId;
    use ash_secrets::{SecretKey, SecretStore, SecretValue};
    #[derive(Default)]
    struct Requests(Mutex<Vec<(String, String, serde_json::Value)>>);
    impl OperationClient for Requests {
        fn execute_async<'a>(
            &'a self,
            request: &'a ash_client::ClientRequest,
            _: &'a ash_client::CancellationToken,
            sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
        ) -> ash_client::OperationFuture<'a> {
            Box::pin(async move {
                match sink {
                    Some(sink) => {
                        self.execute(request).await?;
                        sink.emit(b"data: {\"id\":\"test\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":null}]}\n\n")?;
                        sink.emit(b"data: {\"id\":\"test\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":7,\"completion_tokens\":1,\"total_tokens\":8}}\n\ndata: [DONE]\n\n")?;
                        Ok(ClientResponse::new(200, vec![], vec![]))
                    }
                    None => {
                        let key = request
                            .headers()
                            .iter()
                            .find(|header| header.name().eq_ignore_ascii_case("authorization"))
                            .unwrap()
                            .value()
                            .to_owned();
                        self.0.lock().unwrap().push((
                            request.url().to_owned(),
                            key,
                            serde_json::from_slice(request.body()).unwrap(),
                        ));
                        Ok(ClientResponse::new(200, vec![], br#"{"id":"test","choices":[{"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":7,"completion_tokens":1,"total_tokens":8}}"#.to_vec()))
                    }
                }
            })
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let registry = ProviderConfigRegistry::builtin();
    let requests = Arc::new(Requests::default());
    let secrets = Arc::new(MemorySecretStore::default());
    let credentials =
        ash_model_provider::ProviderCredentialService::new(registry.clone(), secrets.clone());
    let runtime = Arc::new(
        ModelProviderRuntime::with_client_and_secrets(
            registry.clone(),
            requests.clone(),
            secrets.clone(),
        )
        .with_glm_accounts([
            GlmOAuth::with_client(GlmProvider::BigModel, secrets.clone(), requests.clone()),
            GlmOAuth::with_client(GlmProvider::Zai, secrets.clone(), requests.clone()),
        ]),
    );
    let service = ConfigBackedModelService {
        config: config.clone(),
        dir_config: None,
        provider_configs: registry,
        models_manager: runtime.models_manager(),
        catalog_provider: runtime.clone(),
        resolver: Arc::new(ModelProviderSnapshotResolver {
            model_provider: runtime,
        }),
    };
    let mut catalog = service.list().await.unwrap();
    let mut previous: Option<(Arc<dyn ModelService>, ModelRef)> = None;
    let routes = [
        (
            "zai",
            "https://api.z.ai/api/paas/v4/chat/completions",
            ModelBillingScope::PublicApi,
        ),
        (
            "bigmodel",
            "https://open.bigmodel.cn/api/paas/v4/chat/completions",
            ModelBillingScope::PublicApi,
        ),
        (
            "zai-coding-plan",
            "https://api.z.ai/api/coding/paas/v4/chat/completions",
            ModelBillingScope::SubscriptionPlan,
        ),
        (
            "bigmodel-coding-plan",
            "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
            ModelBillingScope::SubscriptionPlan,
        ),
    ];
    for (index, (id, endpoint, billing)) in routes.iter().enumerate() {
        let connection = ModelConnectionId::new(*id).unwrap();
        let provider = model_provider_info::connection_provider(&connection);
        let model = ModelRef::new(provider.clone(), ModelId::new("glm-5.1").unwrap());
        if let Some(provider) = id.strip_suffix("-coding-plan") {
            secrets
                .store(
                    &SecretKey::new(format!("provider/{provider}/current/oauth")).unwrap(),
                    &SecretValue::new(
                        serde_json::to_vec(&serde_json::json!({
                            "account_id":"account-1", "email":null, "display_name":null,
                            "model_key":format!("key-{id}"), "revision":1
                        }))
                        .unwrap(),
                    ),
                )
                .unwrap();
        } else {
            credentials
                .set_api_key(&connection, format!("key-{id}").into_bytes())
                .unwrap();
        }
        config
            .apply(ConfigCommandRequest {
                command_id: CommandId::new(format!("choose-{id}")).unwrap(),
                expected_revision: config.read_snapshot().unwrap().revision,
                command: UserConfigCommand::ConfigureConnection {
                    config: {
                        let mut config = ModelProviderConfig::for_connection(connection.clone());
                        // Routing evidence does not declare this model's capacity.
                        config.model_context.insert(
                            model.model.clone(),
                            ModelContextConfig {
                                context_window: Some(1_000_000),
                                long_context: None,
                                auto_compact_token_limit: None,
                            },
                        );
                        config
                    },
                    connection,
                },
            })
            .unwrap();
        let frozen = service
            .snapshot(ModelSelection::Session(&model))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            frozen
                .billing_scope(ModelSelection::ConfiguredDefault)
                .await
                .unwrap(),
            *billing
        );
        assert_eq!(invoke_text(frozen.as_ref(), "hi").await, "ok");
        let latest = requests.0.lock().unwrap().last().unwrap().clone();
        assert_eq!(latest.0, *endpoint);
        assert_eq!(latest.1, format!("Bearer key-{id}"));
        assert_eq!(latest.2["model"], "glm-5.1");
        if let Some((old, old_model)) = previous {
            let (_, review) = old.approval_review_model().await.unwrap().unwrap();
            assert_eq!(
                invoke_text(review.as_ref(), "review in the running turn").await,
                "ok"
            );
            assert_eq!(
                requests.0.lock().unwrap().last().unwrap().0,
                routes[index - 1].1
            );
            let related = old
                .snapshot(ModelSelection::Session(&old_model))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(
                invoke_text(related.as_ref(), "consultation in the running turn").await,
                "ok"
            );
            assert_eq!(
                requests.0.lock().unwrap().last().unwrap().0,
                routes[index - 1].1
            );
            assert_eq!(invoke_text(old.as_ref(), "already running").await, "ok");
            assert_eq!(
                requests.0.lock().unwrap().last().unwrap().0,
                routes[index - 1].1
            );
        }
        previous = Some((frozen, model.clone()));
        for entry in &mut catalog {
            if entry.model == model {
                entry.context_window = Some(1_000_000);
                entry.auto_compact_token_limit = Some(900_000);
                entry.available_context_window = Some(900_000 - 4_096 - 1_024);
                entry.usable_context_window = Some(1_000_000 - 4_096 - 1_024);
            }
            if entry.model.provider == provider {
                entry.source.as_mut().unwrap().connection_id = ModelConnectionId::new(*id).unwrap();
            }
        }
        assert_eq!(service.list().await.unwrap(), catalog);
        assert_eq!(
            config
                .read_snapshot()
                .unwrap()
                .values
                .active_connections
                .len(),
            (index + 1).min(2)
        );
    }
    assert_eq!(config.read_snapshot().unwrap().values.connections.len(), 4);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_preferences_survive_unready_connections_and_reject_stale_or_invalid_updates() {
    use crate::model_catalog::ModelPreferencesCommand;
    use crate::model_catalog::ModelPreferencesError;
    use ash_models_manager::ModelPreferencesUpdate;

    let path = config_path("model-preferences-unready");
    let config = Arc::new(ConfigStore::open(&path).unwrap());
    let model = ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("gpt-6-astra").unwrap(),
    );
    let mut provider = ModelProviderConfig::for_connection(
        ash_protocol::ModelConnectionId::new("chatgpt-subscription").unwrap(),
    );
    provider.max_output_tokens = Some(24_000);
    provider.model_context.insert(
        model.model.clone(),
        ModelContextConfig {
            context_window: Some(272_000),
            long_context: None,
            auto_compact_token_limit: Some(200_000),
        },
    );
    let other = ModelId::new("gpt-6-sol").unwrap();
    provider
        .model_acceleration
        .insert(other.clone(), "priority".into());
    let original = provider.clone();
    let saved = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-unready").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SaveConnection {
                connection: provider.connection.clone(),
                config: provider,
            },
        })
        .unwrap();
    let registry = ProviderConfigRegistry::builtin();
    let runtime = Arc::new(ModelProviderRuntime::with_secrets(
        registry.clone(),
        Arc::new(MemorySecretStore::default()),
    ));
    let service = ConfigBackedModelService {
        config: config.clone(),
        dir_config: None,
        provider_configs: registry,
        models_manager: runtime.models_manager(),
        catalog_provider: runtime,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };
    let command = |id: &str, revision, enabled| ModelPreferencesCommand {
        command_id: CommandId::new(id).unwrap(),
        expected_revision: revision,
        model: model.clone(),
        update: ModelPreferencesUpdate {
            acceleration: ash_protocol::Patch::Value(
                if id == "invalid-option" {
                    "unavailable"
                } else {
                    "priority"
                }
                .into(),
            ),
            long_context: Some(enabled),
            ultra: None,
        },
    };
    assert!(matches!(
        service
            .set_preferences(command("invalid-option", saved.revision, false))
            .await,
        Err(ModelPreferencesError::InvalidPreferences(_))
    ));
    assert_eq!(config.read_snapshot().unwrap().revision, saved.revision);
    let updated = service
        .set_preferences(command("expand", saved.revision, true))
        .await
        .unwrap();
    let read = config.read_snapshot().unwrap();
    let mut expected = original;
    expected
        .model_acceleration
        .insert(model.model.clone(), "priority".into());
    expected
        .model_context
        .get_mut(&model.model)
        .unwrap()
        .context_window = None;
    expected
        .model_context
        .get_mut(&model.model)
        .unwrap()
        .long_context = Some(true);
    assert_eq!(read.values.connections[&expected.connection], expected);
    let catalog = service.list().await.unwrap();
    let entry = catalog.iter().find(|entry| entry.model == model).unwrap();
    assert_eq!(entry.selected_acceleration.as_deref(), Some("priority"));
    assert_eq!(
        entry.settings.default_service_tier.as_deref(),
        Some("default")
    );
    assert_eq!(
        entry.settings.acceleration,
        Some(ash_protocol::ModelAcceleration::ServiceTier {
            service_tier: "priority".into()
        })
    );
    let options = &entry.acceleration_options;
    assert_eq!(
        options
            .iter()
            .map(|option| option.id.as_str())
            .collect::<Vec<_>>(),
        vec!["priority"]
    );
    assert_eq!(options[0].name, "Fast");
    assert!(!options[0].description.is_empty());
    assert_eq!(entry.context_window, Some(872_000));
    assert_eq!(entry.default_context_window, Some(272_000));
    assert_eq!(entry.long_context, Some(true));
    assert_eq!(
        service
            .context_budget(ModelSelection::Session(&model))
            .await
            .unwrap(),
        ContextBudget::core_managed(
            ContextTokenCount::new(872_000),
            ContextTokenCount::new(24_000),
            ContextTokenCount::new(1_024),
            ContextCompactionLimit::Tokens(ContextTokenCount::new(200_000)),
        )
    );
    let grok = catalog
        .iter()
        .find(|entry| entry.model.model.as_str() == "grok-4.7")
        .unwrap();
    assert_eq!(grok.long_context, None);
    assert!(matches!(
        service
            .set_preferences(command("stale", saved.revision, false))
            .await,
        Err(ModelPreferencesError::Configuration(
            ash_config::ConfigCommandError::RevisionConflict { .. }
        ))
    ));
    assert_eq!(config.read_snapshot().unwrap().revision, updated.revision);
    let mut denied = expected.clone();
    denied
        .disabled_acceleration_options
        .insert(model.model.clone(), ["priority".into()].into());
    let restricted = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("deny-fast").unwrap(),
            expected_revision: updated.revision,
            command: UserConfigCommand::SaveConnection {
                connection: denied.connection.clone(),
                config: denied.clone(),
            },
        })
        .unwrap();
    let restricted_catalog = service.list().await.unwrap();
    let entry = restricted_catalog
        .iter()
        .find(|entry| entry.model == model)
        .unwrap();
    assert!(entry.acceleration_options.is_empty());
    assert_eq!(entry.selected_acceleration.as_deref(), Some("priority"));
    assert!(matches!(
        service
            .set_preferences(command("denied-selection", restricted.revision, true))
            .await,
        Err(ModelPreferencesError::InvalidPreferences(_))
    ));
    assert_eq!(
        config.read_snapshot().unwrap().values.connections[&denied.connection],
        denied
    );
    service
        .set_preferences(ModelPreferencesCommand {
            command_id: CommandId::new("clear-denied-selection").unwrap(),
            expected_revision: restricted.revision,
            model: model.clone(),
            update: ModelPreferencesUpdate {
                acceleration: ash_protocol::Patch::Null,
                long_context: None,
                ultra: None,
            },
        })
        .await
        .unwrap();
    denied.model_acceleration.remove(&model.model);
    assert_eq!(
        config.read_snapshot().unwrap().values.connections[&denied.connection],
        denied
    );
    remove_config_files(&path);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_preferences_follow_chatgpt_ultrafast_permission_and_allow_clearing_revoked_choices()
{
    use crate::model_catalog::ModelPreferencesCommand;
    use crate::model_catalog::ModelPreferencesError;
    use ash_models_manager::ModelPreferencesUpdate;
    use base64::Engine;

    let profile = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let jwt = |value: serde_json::Value| {
        format!(
            "e30.{}.signature",
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(serde_json::to_vec(&value).unwrap())
        )
    };
    std::fs::write(home.path().join("auth.json"), serde_json::to_vec(&serde_json::json!({"auth_mode":"chatgpt","tokens":{
        "id_token":jwt(serde_json::json!({"https://api.openai.com/auth":{"chatgpt_user_id":"user-1","chatgpt_account_id":"account-1","chatgpt_plan_type":"promax"}})),
        "access_token":jwt(serde_json::json!({"exp":4_000_000_000_u64})),"refresh_token":"unused","account_id":"account-1"
    }})).unwrap()).unwrap();
    let bundle = |granted| {
        serde_json::json!({"requirements_toml":{"enterprise_managed":[{
            "id":"speed-permission","name":"speed-permission","contents":format!("[features]\nultrafast_mode={granted}")
        }]}})
    };
    let client = Arc::new(AccountUsageClient {
        response: Mutex::new((200, bundle(true))),
        settings_response: None,
        requests: Mutex::new(Vec::new()),
        during_request: Mutex::new(None),
    });
    let secrets = Arc::new(MemorySecretStore::default());
    let auth = ash_chatgpt::ChatGptOAuth::with_client(
        home.path().into(),
        secrets.clone(),
        client.clone(),
        ash_chatgpt::ChatGptAuthManagement::Codex,
    );
    let cancellation = ash_async_utils::CancellationSource::new().token();
    auth.refresh_speed_access(&cancellation).await.unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap());
    let provider = ModelProviderConfig::for_connection(
        ash_protocol::ModelConnectionId::new("chatgpt-subscription").unwrap(),
    );
    let saved = config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("configure-subscription").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SaveConnection {
                connection: provider.connection.clone(),
                config: provider.clone(),
            },
        })
        .unwrap();
    let registry = ProviderConfigRegistry::builtin();
    let runtime = Arc::new(
        ModelProviderRuntime::with_client_and_secrets(registry.clone(), client.clone(), secrets)
            .with_chatgpt_oauth(auth.clone()),
    );
    let service = ConfigBackedModelService {
        config: config.clone(),
        dir_config: None,
        provider_configs: registry,
        models_manager: runtime.models_manager(),
        catalog_provider: runtime,
        resolver: Arc::new(RecordingSnapshotResolver {
            gate: Arc::new(ResponseGate::default()),
        }),
    };
    let model = ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("gpt-6-astra").unwrap(),
    );
    let entry = async || {
        service
            .list()
            .await
            .unwrap()
            .into_iter()
            .find(|entry| entry.model == model)
            .unwrap()
    };
    let command = |id: &str, revision, acceleration| ModelPreferencesCommand {
        command_id: CommandId::new(id).unwrap(),
        expected_revision: revision,
        model: model.clone(),
        update: ModelPreferencesUpdate {
            acceleration,
            long_context: None,
            ultra: None,
        },
    };
    assert!(
        entry()
            .await
            .acceleration_options
            .iter()
            .any(|option| option.id == "ultrafast")
    );
    let selected = service
        .set_preferences(command(
            "enable-ultrafast",
            saved.revision,
            ash_protocol::Patch::Value("ultrafast".into()),
        ))
        .await
        .unwrap();
    assert_eq!(
        entry().await.selected_acceleration.as_deref(),
        Some("ultrafast")
    );
    let snapshot = config.read_snapshot().unwrap();
    // Account permissions never become editable option denials in the user's configuration.
    assert!(
        snapshot.values.connections[&provider.connection]
            .disabled_acceleration_options
            .is_empty()
    );
    *client.response.lock().unwrap() = (200, bundle(false));
    auth.refresh_speed_access(&cancellation).await.unwrap();
    let revoked = entry().await;
    assert!(
        !revoked
            .acceleration_options
            .iter()
            .any(|option| option.id == "ultrafast")
    );
    assert_eq!(revoked.selected_acceleration.as_deref(), Some("ultrafast"));
    assert!(matches!(
        service
            .set_preferences(command(
                "reject-revoked-ultrafast",
                selected.revision,
                ash_protocol::Patch::Value("ultrafast".into())
            ))
            .await,
        Err(ModelPreferencesError::InvalidPreferences(_))
    ));
    assert_eq!(config.read_snapshot().unwrap(), snapshot);
    service
        .set_preferences(command(
            "clear-revoked-ultrafast",
            selected.revision,
            ash_protocol::Patch::Null,
        ))
        .await
        .unwrap();
    assert_eq!(entry().await.selected_acceleration, None);
    assert_eq!(
        config.read_snapshot().unwrap().values.connections[&provider.connection],
        provider
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_message_board_configuration_requires_host_credential() {
    let profile = tempfile::tempdir().unwrap();
    std::fs::write(profile.path().join("config.toml"), format!(
        "schemaVersion = {}\n[messageBoard]\ntype = \"remote\"\nendpoint = \"http://127.0.0.1:8092\"\ncredentialEnv = \"ASH_TEST_MISSING_BOARD_CREDENTIAL_987654321\"\n",
        ash_config::CONFIG_FILE_SCHEMA_VERSION,
    )).unwrap();
    let error = open_app_server(AppServerOptions::new(profile.path()), crate::TEST_ADAPTERS)
        .await
        .err()
        .expect("missing board credential must fail startup");
    assert!(
        error.to_string().contains("message-board credential"),
        "{error}"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_settings_snapshot_passes_effective_catalog_metadata_to_the_provider() {
    let path = config_path("model-settings-snapshot");
    let config = Arc::new(ConfigStore::open(&path).unwrap());
    configure_openai_fixture(&config);
    let model = ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("gpt-6.1-sol").unwrap(),
    );
    let spec = model_provider_info::find_static_model(&model).unwrap();
    let registry = ProviderConfigRegistry::builtin();
    let provider = Arc::new(RecordingModelProvider::default());
    let service = ConfigBackedModelService {
        config,
        dir_config: None,
        provider_configs: registry.clone(),
        models_manager: ModelsManager::new(registry.clone()),
        catalog_provider: Arc::new(ModelProviderRuntime::new(registry)),
        resolver: Arc::new(ModelProviderSnapshotResolver {
            model_provider: provider.clone(),
        }),
    };
    let frozen = service
        .snapshot(ModelSelection::Session(&model))
        .await
        .unwrap()
        .unwrap();
    frozen
        .context_budget(ModelSelection::ConfiguredDefault)
        .await
        .unwrap();
    let captured = provider.request.lock().unwrap().clone().unwrap();
    let captured_info = captured.info.unwrap();
    assert_eq!(captured_info.id, model.model);
    assert_eq!(captured_info.settings, spec.model().settings);
    assert_eq!(captured_info.context_window, spec.context_window);
    assert_eq!(captured_info.auto_compact_token_limit, Some(450_000));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn trace_settings_require_profile_owner_restart_and_are_shared_by_directory_hosts() {
    let profile = tempfile::tempdir().unwrap();
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let recordings = profile.path().join("recordings");
    // Fix the initial preference without mutating the process environment used by other tests.
    let runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
    runtime
        .config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("trace-initial").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::UpdatePreferences(PreferencesUpdate {
                trace: Patch::Value(ash_config::TraceConfig::default()),
                ..Default::default()
            }),
        })
        .unwrap();
    drop(runtime);
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let open = async |runtime: &Arc<LocalProfileRuntime>, dir: &Path| {
        let server = open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(Arc::clone(runtime))
                .with_dir_root(dir)
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap();
        let mut connection = server.connection();
        local_call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"trace-test","version":"1"},"capabilities":{}}}),
        ).await;
        (server, connection)
    };
    let (server, mut connection) = open(&runtime, first_dir.path()).await;
    let saved = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"config/update","params":{
                "commandId":"trace-enable","expectedRevision":1,"trace":{"enabled":true,"directory":recordings}
            }
        }),
    ).await;
    assert_eq!(saved["result"]["revision"], 2, "{saved}");
    let (sibling, mut sibling_connection) = open(&runtime, second_dir.path()).await;
    let config = local_call(
        &sibling,
        &mut sibling_connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(
        config["result"]["trace"],
        serde_json::json!({"enabled":true,"directory":recordings})
    );
    assert_eq!(
        config["result"]["traceRecording"],
        serde_json::json!({"type":"disabled"})
    );
    drop(sibling);
    drop(server);
    drop(runtime);
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let (server, mut connection) = open(&runtime, first_dir.path()).await;
    let config = local_call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(
        config["result"]["traceRecording"],
        serde_json::json!({"type":"enabled","directory":recordings})
    );
    let invalid = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"config/update","params":{
                "commandId":"trace-invalid","expectedRevision":2,"trace":{"enabled":true,"directory":"relative"}
            }
        }),
    ).await;
    assert!(invalid.get("error").is_some(), "{invalid}");
    let disabled = local_call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"config/update","params":{
                "commandId":"trace-disable","expectedRevision":2,"trace":{"enabled":false,"directory":recordings}
            }
        }),
    ).await;
    assert_eq!(disabled["result"]["revision"], 3);
    assert!(matches!(
        runtime.trace_recorder.state(),
        ash_rollout_trace::RecorderState::Enabled { .. }
    ));
    drop(server);
    drop(runtime);
    let runtime = LocalProfileRuntime::open(profile.path()).await.unwrap();
    assert_eq!(
        runtime.trace_recorder.state(),
        ash_rollout_trace::RecorderState::Disabled
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn external_kimi_snapshot_reads_only_the_current_cached_scope_without_network() {
    use ash_app_server_protocol::protocol::model::ModelExecutionAvailability;
    use std::sync::atomic::AtomicBool;
    use std::sync::atomic::AtomicUsize;
    use std::sync::atomic::Ordering;
    struct ModelsEndpoint {
        calls: AtomicUsize,
        unavailable: AtomicBool,
    }
    impl OperationClient for ModelsEndpoint {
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
                self.calls.fetch_add(1, Ordering::Relaxed);
                if self.unavailable.load(Ordering::Relaxed) {
                    return Err(ClientError::Transport("unreachable".into()));
                }
                Ok(ClientResponse::new(
                    200,
                    Vec::new(),
                    if request.url() == "https://agent-gw.kimi.com/coding/v1/models" {
                        br#"{"data":[{"id":"external-model","display_name":"External Model","context_length":1000000}]}"#.to_vec()
                    } else {
                        br#"{"data":[{"id":"external-model","display_name":"External Model"}]}"#
                            .to_vec()
                    },
                ))
            })
        }
    }
    for connection_name in ["kimi-desktop", "kimi-cli"] {
        let profile = tempfile::tempdir().unwrap();
        let home = profile.path().join("cli");
        let (path, content) = if connection_name == "kimi-desktop" {
            (profile.path().join("desktop.toml"), "[providers.daimon-kimi-code]\ntype = \"kimi\"\nbase_url = \"https://agent-gw.kimi.com/coding/v1\"\napi_key = \"credential-a\"\n".to_owned())
        } else {
            std::fs::create_dir_all(home.join("credentials")).unwrap();
            std::fs::write(home.join("device_id"), "fixture-device").unwrap();
            std::fs::write(home.join("config.toml"), "[providers.\"managed:kimi-code\"]\ntype = \"kimi\"\nbase_url = \"https://api.kimi.com/coding/v1\"\n[providers.\"managed:kimi-code\".oauth]\nstorage = \"file\"\nkey = \"oauth/kimi-code\"\n").unwrap();
            (
                home.join("credentials/kimi-code.json"),
                r#"{"access_token":"credential-a","expires_at":4102444800}"#.to_owned(),
            )
        };
        std::fs::write(&path, &content).unwrap();
        let endpoint = Arc::new(ModelsEndpoint {
            calls: AtomicUsize::new(0),
            unavailable: AtomicBool::new(false),
        });
        let registry = ProviderConfigRegistry::builtin();
        let runtime = ModelProviderRuntime::with_client_and_secrets(
            registry.clone(),
            endpoint.clone(),
            Arc::new(MemorySecretStore::default()),
        )
        .with_catalog_cache(profile.path().join("models"));
        let runtime = Arc::new(if connection_name == "kimi-desktop" {
            runtime.with_kimi_desktop(Arc::new(ash_kimi::KimiDesktop::at(
                path.clone(),
                Arc::new(MemorySecretStore::default()),
            )))
        } else {
            runtime.with_kimi_cli(Arc::new(ash_kimi::KimiCli::at(home)))
        });
        let service = ConfigBackedModelService {
            config: Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap()),
            dir_config: None,
            provider_configs: registry,
            models_manager: runtime.models_manager(),
            catalog_provider: runtime.clone(),
            resolver: Arc::new(ModelProviderSnapshotResolver {
                model_provider: runtime,
            }),
        };
        let connection = ash_protocol::ModelConnectionId::new(connection_name).unwrap();
        let external = |snapshot: &ash_app_server_protocol::protocol::model::ModelListResult| {
            snapshot
                .models
                .iter()
                .filter(|entry| entry.model.provider.as_str() == connection_name)
                .map(|entry| entry.model.model.as_str().to_owned())
                .collect::<Vec<_>>()
        };
        let before = service.catalog_snapshot().await.unwrap();
        assert!(external(&before).is_empty());
        assert_eq!(endpoint.calls.load(Ordering::Relaxed), 0);
        service.refresh(&connection).await.unwrap();
        let accepted = service.catalog_snapshot().await.unwrap();
        assert_eq!(external(&accepted), ["external-model"]);
        let entry = accepted
            .models
            .iter()
            .find(|entry| entry.model.provider.as_str() == connection_name)
            .unwrap();
        let availability = service
            .execution_availability(Some(&entry.model))
            .await
            .unwrap()
            .selected;
        if connection_name == "kimi-desktop" {
            assert_eq!(entry.context_window, Some(262_144));
            assert_eq!(availability, ModelExecutionAvailability::Ready);
            assert!(
                service
                    .context_budget(ModelSelection::Session(&entry.model))
                    .await
                    .is_ok()
            );
        } else {
            assert_eq!(entry.context_window, None);
            assert_eq!(availability, ModelExecutionAvailability::ContextUnavailable);
        }
        assert_eq!(endpoint.calls.load(Ordering::Relaxed), 1);
        endpoint.unavailable.store(true, Ordering::Relaxed);
        assert!(service.refresh(&connection).await.is_err());
        assert_eq!(
            external(&service.catalog_snapshot().await.unwrap()),
            ["external-model"]
        );
        std::fs::write(&path, content.replace("credential-a", "credential-b")).unwrap();
        let replaced = service.catalog_snapshot().await.unwrap();
        assert!(external(&replaced).is_empty());
        assert_ne!(accepted.catalog_scopes, replaced.catalog_scopes);
        assert!(service.refresh(&connection).await.is_err());
        assert!(external(&service.catalog_snapshot().await.unwrap()).is_empty());
        std::fs::remove_file(&path).unwrap();
        let revoked = service.catalog_snapshot().await.unwrap();
        assert_eq!(
            revoked
                .catalog_scopes
                .unwrap()
                .into_iter()
                .find(|scope| scope.connection == connection_name)
                .unwrap()
                .identity,
            None
        );
        let cache = std::fs::read_to_string(
            profile
                .path()
                .join(format!("models/{connection_name}.json")),
        )
        .unwrap();
        assert!(!cache.contains("credential-a"));
        assert!(!cache.contains("credential-b"));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn kimi_subscription_requests_prefer_desktop_for_the_same_observed_model() {
    use ash_protocol::ModelConnectionId;
    use ash_secrets::SecretKey;
    use ash_secrets::SecretValue;

    const MODEL: &str = "kimi-k2.7-code";
    const DESKTOP_URL: &str = "https://agent-gw.kimi.com/coding/v1/chat/completions";
    const OAUTH_URL: &str = "https://api.kimi.com/coding/v1/chat/completions";

    struct Endpoint {
        desktop_models: Mutex<Vec<&'static str>>,
        invocations: Mutex<Vec<(String, String, String)>>,
    }
    impl OperationClient for Endpoint {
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
                        let authorization = request
                            .headers()
                            .iter()
                            .find(|header| header.name().eq_ignore_ascii_case("authorization"))
                            .unwrap()
                            .value()
                            .to_owned();
                        self.invocations.lock().unwrap().push((
                            request.url().into(),
                            authorization,
                            body["model"].as_str().unwrap().into(),
                        ));
                        sink.emit(b"data: {\"id\":\"test\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")?;
                        Ok(ClientResponse::new(200, vec![], vec![]))
                    }
                    None => {
                        assert_eq!(request.url(), "https://agent-gw.kimi.com/coding/v1/models");
                        let data: Vec<_> = self
                            .desktop_models
                            .lock()
                            .unwrap()
                            .iter()
                            .map(|id| serde_json::json!({"id": id}))
                            .collect();
                        Ok(ClientResponse::new(
                            200,
                            vec![],
                            serde_json::to_vec(&serde_json::json!({"data": data})).unwrap(),
                        ))
                    }
                }
            })
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let path = profile.path().join("desktop.toml");
    let desktop_credential = "[providers.daimon-kimi-code]\ntype = \"kimi\"\nbase_url = \"https://agent-gw.kimi.com/coding/v1\"\napi_key = \"desktop-fixture\"\n";
    std::fs::write(&path, desktop_credential).unwrap();
    let desktop = ModelConnectionId::new("kimi-desktop").unwrap();
    let oauth = ModelConnectionId::new("kimi-subscription").unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let oauth_key = SecretKey::new("provider/kimi/current/oauth").unwrap();
    secrets.store(&oauth_key, &SecretValue::new(br#"{"access_token":"oauth-fixture","refresh_token":"refresh-fixture","token_type":"Bearer","scope":"coding","expires_at":4102444800,"device_id":"test-device","credential_revision":1}"#.to_vec())).unwrap();
    let client = Arc::new(Endpoint {
        desktop_models: Mutex::new(vec![MODEL, "desktop-only"]),
        invocations: Mutex::new(Vec::new()),
    });
    let registry = ProviderConfigRegistry::builtin();
    let runtime = Arc::new(
        ModelProviderRuntime::with_client_and_secrets(
            registry.clone(),
            client.clone(),
            secrets.clone(),
        )
        .with_kimi_desktop(Arc::new(ash_kimi::KimiDesktop::at(
            path.clone(),
            secrets.clone(),
        )))
        .with_kimi_oauth(ash_kimi::KimiOAuth::with_client(
            secrets.clone(),
            client.clone(),
        )),
    );
    let service = ConfigBackedModelService {
        config: Arc::new(ConfigStore::open(profile.path().join("config.json")).unwrap()),
        dir_config: None,
        provider_configs: registry,
        models_manager: runtime.models_manager(),
        catalog_provider: runtime.clone(),
        resolver: Arc::new(ModelProviderSnapshotResolver {
            model_provider: runtime.clone(),
        }),
    };
    let model = |provider, id| {
        ModelRef::new(
            ProviderId::new(provider).unwrap(),
            ModelId::new(id).unwrap(),
        )
    };
    let kimi = model("kimi", MODEL);
    let desktop_model = model("kimi-desktop", MODEL);
    let select = async |model: &ModelRef| {
        service
            .snapshot(ModelSelection::Session(model))
            .await
            .unwrap()
            .unwrap()
    };
    let invoke =
        async |model: &dyn ModelService, url: &str, authorization: &str, upstream: &str| {
            assert_eq!(invoke_text(model, "hello").await, "ok");
            let (actual_url, actual_auth, actual_upstream) =
                client.invocations.lock().unwrap().pop().unwrap();
            assert_eq!(
                (
                    actual_url.as_str(),
                    actual_auth.as_str(),
                    actual_upstream.as_str()
                ),
                (url, authorization, upstream)
            );
        };
    let oauth_request = async |model: &dyn ModelService| {
        invoke(model, OAUTH_URL, "Bearer oauth-fixture", "kimi-for-coding").await
    };
    let desktop_request = async |model: &dyn ModelService| {
        invoke(model, DESKTOP_URL, "Bearer desktop-fixture", MODEL).await
    };

    service.refresh(&oauth).await.unwrap();
    oauth_request(select(&kimi).await.as_ref()).await;
    service.refresh(&desktop).await.unwrap();
    let bound = select(&kimi).await;
    desktop_request(bound.as_ref()).await;
    let catalog = service.list().await.unwrap();
    let entry = catalog.iter().find(|entry| entry.model == kimi).unwrap();
    assert_eq!(entry.source.as_ref().unwrap().connection_id, desktop);
    assert_eq!(entry.context_window, Some(256_000));
    assert!(entry.acceleration_options.is_empty());
    assert_eq!(
        bound
            .billing_scope(ModelSelection::ConfiguredDefault)
            .await
            .unwrap(),
        ModelBillingScope::SubscriptionPlan
    );

    runtime.set_kimi_desktop_reuse(false).await.unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), desktop_credential);
    assert!(
        runtime
            .read_kimi_desktop_usage(&CancellationSource::new().token())
            .await
            .is_err()
    );
    oauth_request(select(&kimi).await.as_ref()).await;
    oauth_request(select(&desktop_model).await.as_ref()).await;
    runtime.set_kimi_desktop_reuse(true).await.unwrap();
    desktop_request(select(&kimi).await.as_ref()).await;
    assert_eq!(
        service
            .execution_availability(Some(&kimi))
            .await
            .unwrap()
            .selected,
        ash_app_server_protocol::protocol::model::ModelExecutionAvailability::Ready
    );

    // Removal from the catalog affects new bindings. A bound Turn keeps its route.
    *client.desktop_models.lock().unwrap() = vec!["desktop-only"];
    service.refresh(&desktop).await.unwrap();
    oauth_request(select(&kimi).await.as_ref()).await;
    desktop_request(bound.as_ref()).await;
    oauth_request(select(&desktop_model).await.as_ref()).await;

    *client.desktop_models.lock().unwrap() = vec![MODEL];
    service.refresh(&desktop).await.unwrap();
    std::fs::write(
        &path,
        desktop_credential.replace("desktop-fixture", "rotated-fixture"),
    )
    .unwrap();
    oauth_request(select(&kimi).await.as_ref()).await;
    std::fs::remove_file(&path).unwrap();
    oauth_request(select(&desktop_model).await.as_ref()).await;
    assert!(
        service
            .execute_async(
                ModelSelection::Session(&model("kimi-desktop", "desktop-only")),
                &ModelRequest::text("hello"),
                &CancellationSource::new().token(),
                None
            )
            .await
            .is_err()
    );
    assert!(client.invocations.lock().unwrap().is_empty());

    std::fs::write(&path, desktop_credential).unwrap();
    service.refresh(&desktop).await.unwrap();
    secrets.delete(&oauth_key).unwrap();
    desktop_request(select(&kimi).await.as_ref()).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_profile_runtime_owns_one_editor_extension_policy_across_real_env_hosts() {
    let profile = tempfile::tempdir().unwrap();
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let open = async |dir: &Path| {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(runtime.clone())
                .with_dir_root(dir)
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let first = open(first_dir.path()).await;
    let second = open(second_dir.path()).await;
    let read = async |server: &AppServer| {
        let mut connection = server.product_host_connection();
        server.handle_json(&mut connection, r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#).await;
        let result: serde_json::Value = serde_json::from_str(&server.handle_json(
            &mut connection,
            r#"{"jsonrpc":"2.0","id":2,"method":"extensions/builtInProviders","params":{}}"#,
        ).await)
        .unwrap();
        result["result"]["revision"].as_u64().unwrap()
    };
    assert_eq!(read(&first).await, 1);
    assert_eq!(read(&second).await, 1);
    runtime
        .editor_extension_policy
        .set_built_in_enablement(
            "ash.github-authentication",
            ash_core_plugins::EditorExtensionPolicyAction::Disable,
            1,
        )
        .unwrap();
    assert_eq!(read(&first).await, 2);
    assert_eq!(read(&second).await, 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ordinary_local_host_installs_standalone_mcp_oauth_without_provider_injection() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let server = open_app_server(
        AppServerOptions::new(profile.path())
            .with_codex_home(profile.path().join("codex"))
            .with_dir_root(directory.path())
            .without_built_in_skills(),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap();
    let mut connection = server.connection();
    let initialized: serde_json::Value = serde_json::from_str(&server.handle_json(&mut connection, r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"oauth-production-fixture","version":"1"},"capabilities":{}}}"#).await).unwrap();
    assert_eq!(initialized["result"]["capabilities"]["mcpOAuth"], true);
    assert!(
        server
            .mcp_oauth
            .as_ref()
            .unwrap()
            .supports(&ash_config::McpServerId::new("user:mcp:any-http-server").unwrap())
    );
    server.close_connection(connection).await;
}

fn github_mcp_connector(
    runtime: &LocalProfileRuntime,
) -> Option<(
    Arc<dyn ash_mcp_extension::ConnectorMcpRuntimeProvider>,
    connectors::ConnectorDefinition,
)> {
    let shared = runtime.connectors.lock().unwrap();
    let connectors = shared.as_ref().unwrap().runtime.lock().unwrap();
    let snapshot = connectors.service.authority().snapshot();
    let mut github = snapshot
        .entries()
        .iter()
        .filter(|entry| entry.definition().id().as_str() == "builtin:ash.github:connector:github");
    let entry = github.next()?;
    assert!(github.next().is_none());
    assert_eq!(
        entry.definition().authorization_revision(),
        "https://api.githubcopilot.com/mcp/"
    );
    assert!(matches!(
        entry.connection().state(),
        connectors::ConnectorConnectionState::Disconnected
    ));
    Some((connectors.mcp.clone(), entry.definition().clone()))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_profile_owns_one_lazy_github_api_runtime_across_directory_hosts() {
    let profile = tempfile::tempdir().unwrap();
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let executable = std::env::current_exe().unwrap();
    let open = async |dir: &Path| {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(runtime.clone())
                .with_dir_root(dir)
                .with_github_extension(&executable)
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let first = open(first_dir.path()).await;
    let first_api = runtime.github_extension.lock().unwrap().clone().unwrap();
    let second = open(second_dir.path()).await;
    let second_api = runtime.github_extension.lock().unwrap().clone().unwrap();
    assert!(Arc::ptr_eq(&first_api, &second_api));
    let read = async |server: &AppServer| {
        let mut connection = server.product_host_connection();
        server.handle_json(&mut connection, r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}}"#).await;
        let result: serde_json::Value = serde_json::from_str(&server.handle_json(
            &mut connection,
            r#"{"jsonrpc":"2.0","id":2,"method":"extensions/builtInProviders","params":{}}"#,
        ).await)
        .unwrap();
        server.close_connection(connection).await;
        result["result"].clone()
    };
    let first_view = read(&first).await;
    assert_eq!(first_view, read(&second).await);
    let github = first_view["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|provider| provider["id"] == "ash.github")
        .unwrap();
    assert_eq!(github["connectorId"], "builtin:ash.github:connector:github");
    assert_eq!(github["tools"], serde_json::json!([]));
    use ash_core_plugins::EditorExtensionPolicyAction;
    let policy = &runtime.editor_extension_policy;
    let toggle = |action| {
        policy
            .set_built_in_enablement("ash.github", action, policy.generation())
            .unwrap();
    };
    let github_mcp = || github_mcp_connector(&runtime);
    let (provider, definition) = github_mcp().unwrap();
    let fence = provider.invocation_fence(&definition).unwrap();
    let transport = || {
        provider.materialize(
            &definition,
            ash_secrets::SecretValue::new(b"fixture".to_vec()),
        )
    };
    assert!(fence.acquire().await.is_some());
    assert!(transport().is_ok());
    toggle(EditorExtensionPolicyAction::Disable);
    assert!(fence.acquire().await.is_none());
    assert!(transport().is_err());
    let wait_for_connector = |present| {
        let timeout = if cfg!(windows) { 30 } else { 10 };
        let deadline = std::time::Instant::now() + Duration::from_secs(timeout);
        while github_mcp().is_some() != present {
            assert!(
                std::time::Instant::now() < deadline,
                "connector presence did not reach {present} at policy generation {:?}",
                policy.generation()
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    wait_for_connector(false);
    toggle(EditorExtensionPolicyAction::Enable);
    wait_for_connector(true);
    use ash_external_ext::BuiltInExtensionRuntime;
    assert!(!first_api.is_running());
    assert!(runtime.github_authentication.lock().unwrap().is_none());
    let default_options = AppServerOptions::new(profile.path());
    assert!(default_options.github_extension.is_none());
    assert!(default_options.github_authentication_extension.is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_tool_catalog_follows_profile_enablement_without_starting_the_providers() {
    use ash_core_plugins::EditorExtensionPolicyAction;
    use ash_external_ext::BuiltInExtensionRuntime;

    let profile = tempfile::tempdir().unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    let executable = std::env::current_exe().unwrap();
    let open = async |dir: &Path| {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(runtime.clone())
                .with_dir_root(dir)
                .with_github_extension(&executable)
                .with_github_authentication_extension(&executable)
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let policy = &runtime.editor_extension_policy;
    let toggle = |action| {
        policy
            .set_built_in_enablement("ash.github", action, policy.generation())
            .unwrap();
    };
    let github_mcp = || github_mcp_connector(&runtime);
    let has_issue_tools = |server: &AppServer| {
        let (tools, sets, _) = server.local_tool_runtime().unwrap().capabilities_snapshot();
        let has_read = tools.iter().any(|tool| tool.name == "github_issue_read");
        assert_eq!(
            has_read,
            sets.iter().any(|set| set.id == "core.github.issues")
        );
        has_read
    };
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let first = open(first_dir.path()).await;
    assert!(has_issue_tools(&first));
    assert!(github_mcp().is_none());
    toggle(EditorExtensionPolicyAction::Disable);
    let second = open(second_dir.path()).await;
    assert!(!has_issue_tools(&second));
    let wait_for_both = |enabled| {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while has_issue_tools(&first) != enabled || has_issue_tools(&second) != enabled {
            assert!(
                std::time::Instant::now() < deadline,
                "catalog enablement did not converge"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    wait_for_both(false);
    // Disabled tools remain inspectable without starting GitHub or requesting an account.
    let mut connection = first.product_host_connection();
    local_call(
        &first,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":1, "method":"initialize",
            "params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    let providers = local_call(
        &first,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"extensions/builtInProviders","params":{}}),
    ).await;
    let github = providers["result"]["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|provider| provider["id"] == "ash.github")
        .unwrap();
    assert!(github.get("connectorId").is_none());
    assert_eq!(github["tools"].as_array().unwrap().len(), 16);
    let mut details = async |id: u64, tool: &str| {
        local_call(
            &first,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":id, "method":"extensions/toolDetails",
                "params":{"id":"ash.github","tool":tool}
            }),
        )
        .await
    };
    let response = details(2, "github_issue_create").await;
    assert_eq!(
        response["result"]["description"],
        crate::tool_descriptions::GITHUB_ISSUE_CREATE
    );
    let schema = &response["result"]["inputSchema"];
    assert_eq!(schema["properties"]["labels"]["items"]["type"], "string");
    assert!(
        schema["required"]
            .as_array()
            .unwrap()
            .contains(&serde_json::json!("title"))
    );
    assert_eq!(details(3, "unknown_tool").await["error"]["code"], -32602);
    let revision = policy.generation();
    let stale = local_call(
        &first,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"extensions/setToolPermission",
            "params":{"id":"ash.github","tools":{"github_issue_create":"0".repeat(64)},
                "permission":"allow","expectedRevision":revision}
        }),
    )
    .await;
    assert_eq!(stale["error"]["code"], -32041);
    assert_eq!(policy.generation(), revision);
    first.close_connection(connection).await;
    toggle(EditorExtensionPolicyAction::Enable);
    wait_for_both(true);
    assert!(github_mcp().is_none());
    assert!(
        !runtime
            .github_extension
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .is_running()
    );
    assert!(
        !runtime
            .github_authentication
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .is_running()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shared_profile_keeps_github_authentication_dormant_until_account_demand() {
    let profile = tempfile::tempdir().unwrap();
    let first_dir = tempfile::tempdir().unwrap();
    let second_dir = tempfile::tempdir().unwrap();
    let runtime = Arc::new(LocalProfileRuntime::open(profile.path()).await.unwrap());
    // A process that cannot speak the protocol is safe here: composition must not launch it.
    let executable = std::env::current_exe().unwrap();
    let open = async |dir: &Path| {
        open_app_server(
            AppServerOptions::new(profile.path())
                .with_profile_runtime(runtime.clone())
                .with_dir_root(dir)
                .with_github_authentication_extension(&executable)
                .without_built_in_skills(),
            crate::TEST_ADAPTERS,
        )
        .await
        .unwrap()
    };
    let first = open(first_dir.path()).await;
    let first_auth = runtime
        .github_authentication
        .lock()
        .unwrap()
        .clone()
        .unwrap();
    let second = open(second_dir.path()).await;
    let second_auth = runtime
        .github_authentication
        .lock()
        .unwrap()
        .clone()
        .unwrap();
    assert!(Arc::ptr_eq(&first_auth, &second_auth));
    use ash_external_ext::BuiltInExtensionRuntime;
    assert!(!first_auth.is_running());
    drop(first);
    assert!(!second_auth.is_running());
    drop(second);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn production_review_model_bridge_preserves_streaming_for_guardian_metrics() {
    struct StreamingReview;
    impl ModelInvoker for StreamingReview {
        fn output_transport(&self) -> ash_protocol::ModelOutputTransport {
            ash_protocol::ModelOutputTransport::NativeStreaming
        }

        fn execute_async<'a>(
            &'a self,
            _: &'a ModelRequest,
            _: &'a CancellationToken,
            sink: Option<&'a mut dyn ash_model_provider::ModelEventSink>,
        ) -> ash_model_provider::ModelFuture<'a> {
            Box::pin(async move {
                if let Some(sink) = sink {
                    sink.emit(ash_protocol::ModelStreamEvent::TextDelta(
                        "private delta".into(),
                    ))?;
                    Ok(ModelResponse {
                        output: vec![ResponseItem::Text(
                            r#"{"recommendation":"deny","reason":"private"}"#.into(),
                        )],
                        usage: Some(ash_protocol::ModelUsage {
                            input_tokens: Some(9),
                            output_tokens: Some(3),
                            ..Default::default()
                        }),
                        billing: None,
                        stop_reason: StopReason::Completed,
                    })
                } else {
                    panic!("streaming review must use the stream path")
                }
            })
        }
    }
    let metrics = diagnostics::Metrics::default();
    let service = Arc::new(ProviderModelService::new(Arc::new(StreamingReview)));
    let bridge = ReviewModelInvoker::new(service).await.unwrap();
    assert_eq!(
        bridge.output_transport(),
        ash_protocol::ModelOutputTransport::NativeStreaming
    );
    let model = guardian_v2::ProviderReviewModel::new(
        ModelRef::new(
            ProviderId::new("test").unwrap(),
            ModelId::new("review").unwrap(),
        ),
        Arc::new(bridge),
    )
    .with_metrics(metrics.clone());
    let ash_extension_api::ApprovalReviewer::Configured { registry, .. } =
        guardian_v2::reviewer(model)
    else {
        panic!("reviewer unavailable")
    };
    let request = ash_action_policy::ActionReviewRequest::new(
        ash_action_policy::ResolvedAction::new(
            ash_protocol::ActionDigest::from_canonical_bytes(b"review"),
            ash_protocol::ActionKind::SystemOperation,
            "review",
            ash_protocol::CapabilitySet::new([]),
        ),
        ash_protocol::ActionProvenance::new(ash_protocol::ActionSource::BuiltInTool, "test"),
        ash_action_policy::SandboxCompatibility::NotApplicable {
            reason: "test".into(),
        },
        ash_protocol::ActionPolicyRevision::new("test"),
    );
    registry
        .review_async(&request, &CancellationSource::new().token(), None)
        .await
        .unwrap();
    let snapshot = metrics.snapshot();
    assert!(
        snapshot
            .iter()
            .any(|s| s.name == "ash.guardian.review.ttft_ms" && s.count == 1)
    );
    assert!(
        snapshot
            .iter()
            .any(|s| s.name == "ash.guardian.review.tokens"
                && s.tags["token_type"] == "input"
                && s.total == 9)
    );
    assert!(
        !serde_json::to_string(&snapshot)
            .unwrap()
            .contains("private")
    );
}

#[test]
fn native_web_directory_consent_does_not_load_directory_configuration() {
    let profile = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let directory = Dir::open_local(root.path()).unwrap();
    let config = ConfigStore::open(profile.path().join("permissions.sqlite3")).unwrap();
    config
        .apply(ConfigCommandRequest {
            command_id: CommandId::new("web-existing-config-access").unwrap(),
            expected_revision: ConfigRevision::INITIAL,
            command: UserConfigCommand::SetDirectoryGrant {
                dir: directory.id(),
                permissions: ash_file_access::Permissions::new([
                    DirPermission::ReadFiles,
                    DirPermission::BrowseFiles,
                    DirPermission::LoadConfig,
                ]),
                display_path: None,
            },
        })
        .unwrap();
    let path = root.path().join("config.toml");
    std::fs::write(&path, "this is not a config document").unwrap();
    let snapshot = config.read_snapshot().unwrap();
    let tracker = DirConfigTracker::new(
        DirConfigStore::open(path, DirConfigScope::new(directory.id())),
        InitialDirGrantPolicy::WebSession {
            dir: directory,
            permissions: ash_file_access::Permissions::new([
                DirPermission::ReadFiles,
                DirPermission::BrowseFiles,
                DirPermission::WriteFiles,
            ]),
            authority_revision: snapshot.revision,
        },
    );
    assert!(tracker.read_authorized(&snapshot).unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn routed_catalog_uses_the_selected_identity_and_the_routes_supported_levels() {
    let registry = ProviderConfigRegistry::builtin();
    let runtime = ModelProviderRuntime::new(registry.clone());
    let manager = ModelsManager::new(registry.clone());
    let route = ModelRef::new(
        ProviderId::new("kimi").unwrap(),
        ModelId::new("kimi-k3").unwrap(),
    );
    let selected = ModelRef::new(
        ProviderId::new("kimi-desktop").unwrap(),
        route.model.clone(),
    );
    let entry = manager
        .resolve_static(&route, &ModelRequirements::agent())
        .unwrap();
    let mut config = ResolvedConfig::default();
    config.select_model(selected.clone());
    for (saved, expected) in [
        (ReasoningEffort::Low, ReasoningEffort::Low),
        (ReasoningEffort::Medium, ReasoningEffort::Max),
    ] {
        config.model_reasoning_effort = Some(saved);
        let row =
            runtime_catalog_entry_for_model(&selected, entry.entry(), &config, &registry, &runtime)
                .await
                .unwrap();
        assert_eq!(row.model, selected);
        assert_eq!(row.source.unwrap().provider_id, route.provider);
        assert_eq!(row.effective_reasoning_effort, Some(expected));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn catalog_reference_prices_are_scoped_to_public_api_connections_without_endpoint_overrides()
{
    let registry = ProviderConfigRegistry::builtin();
    let runtime = ModelProviderRuntime::new(registry.clone());
    let manager = ModelsManager::new(registry.clone());
    let model = ash_protocol::ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("gpt-5.6-terra").unwrap(),
    );
    let entry = manager
        .resolve_static(&model, &ModelRequirements::agent())
        .unwrap();
    let mut config = ResolvedConfig::default();
    let public = runtime_catalog_entry(entry.entry(), &config, &registry, &runtime)
        .await
        .unwrap();
    assert!(!public.pricing.is_empty());
    assert_eq!(
        public.source.as_ref().unwrap().connection_id.as_str(),
        "openai"
    );
    let subscription = ModelProviderConfig::for_connection(
        ash_protocol::ModelConnectionId::new("chatgpt-subscription").unwrap(),
    );
    config
        .providers
        .insert(model.provider.clone(), subscription);
    let subscribed = runtime_catalog_entry(entry.entry(), &config, &registry, &runtime)
        .await
        .unwrap();
    assert!(subscribed.pricing.is_empty());
    assert_eq!(
        subscribed.source.unwrap().connection_id.as_str(),
        "chatgpt-subscription"
    );
    let mut custom_endpoint = ModelProviderConfig::new(model.provider.clone());
    custom_endpoint.base_url = Some("https://example.test/v1".into());
    config.providers.insert(model.provider, custom_endpoint);
    assert!(
        runtime_catalog_entry(entry.entry(), &config, &registry, &runtime)
            .await
            .unwrap()
            .pricing
            .is_empty()
    );
}

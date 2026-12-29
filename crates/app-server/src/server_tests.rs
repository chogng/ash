#[path = "app_tools_tests.rs"]
mod app_tools_tests;
#[path = "audio_tests.rs"]
mod audio_tests;
#[path = "file_elevation_tests.rs"]
mod file_elevation_tests;
#[path = "input_completions_tests.rs"]
mod input_completions_tests;

use super::*;

#[cfg(target_os = "macos")]
#[path = "sleep_tests.rs"]
mod sleep_tests;

#[path = "checkpoint_live_tests.rs"]
mod checkpoint_live_tests;

#[path = "memories_live_tests.rs"]
mod memories_live_tests;

#[path = "message_history_tests.rs"]
mod message_history_tests;

#[path = "artifact_catalog_tests.rs"]
mod artifact_catalog_tests;
#[path = "automation_tests.rs"]
mod automation_tests;
#[path = "backup_tests.rs"]
mod backup_tests;
#[path = "git_graph_tests.rs"]
mod git_graph_tests;
#[path = "git_repository_contexts_tests.rs"]
mod git_repository_contexts_tests;
#[path = "infrastructure_tests.rs"]
mod infrastructure_tests;
#[path = "memory_tests.rs"]
mod memory_tests;
#[path = "symphony_tests.rs"]
mod symphony_tests;
#[path = "task_delivery_host_tests.rs"]
mod task_delivery_tests;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_app_server_protocol::protocol::slash_commands::SlashCommandArgumentModeDto;
use ash_app_server_protocol::protocol::slash_commands::SlashCommandDefinition;
use ash_async_utils::CancellationToken;
use ash_config::ConfigStore;
use ash_core::InMemoryThreadStore;
use ash_core::RequestTurnInteraction;
use ash_core::StartTurnRequest;
use ash_core::ThreadController;
use ash_core::ToolAuthorization;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::GrantSource;
use ash_file_access::Permission as DirPermission;
use ash_file_access::Permissions;
use ash_file_system::LocalFileSystem;
use ash_login::AccountRef;
use ash_login::AccountSnapshot;
use ash_login::AccountStatus;
use ash_login::BeginLogin;
use ash_login::BeginLoginRequest;
use ash_login::CancelLoginOutcome;
use ash_login::CompleteLogin;
use ash_login::InteractiveLoginDriver;
use ash_login::LoginCompletionOutcome;
use ash_login::LoginError;
use ash_login::LoginId;
use ash_login::LoginService;
use ash_model_provider::EchoModel;
use ash_protocol::ActionApprovalCapability;
use ash_protocol::ActionApprovalCapabilityKind;
use ash_protocol::ActionApprovalRequest;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::AgentRequest;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::CommandId;
use ash_protocol::ContentPart;
use ash_protocol::InputItem;
use ash_protocol::InteractionDeadline;
use ash_protocol::ModelId;
use ash_protocol::ModelRef;
use ash_protocol::ModelRequest;
use ash_protocol::ModelResponse;
use ash_protocol::ProcessInvocationKind;
use ash_protocol::ProviderId;
use ash_protocol::RequestId;
use ash_protocol::RequestUserInput;
use ash_protocol::ResponseItem;
use ash_protocol::StableTurnErrorCode;
use ash_protocol::StopReason;
use ash_protocol::ToolCall;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolOutputStream;
use ash_protocol::TurnStatus;
use ash_protocol::UserInput;
use ash_sandboxing::FileSystemAccess;
use ash_sandboxing::NetworkAccess;
use ash_sandboxing::SandboxPolicy;
use ash_secrets::MemorySecretStore;
use ash_secrets::SecretStore;
use ash_uds::IpcStream;
use base64::Engine;
use core_api::ActionPolicyService;
use core_api::CoreError;
use core_api::ModelService;
use std::io::Cursor;
use std::io::Write;
use std::net::Shutdown;
use std::sync::Arc;
use std::sync::Condvar;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;
use std::sync::mpsc::Receiver;
use std::sync::mpsc::Sender;
use std::thread;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn xai_account_and_usage_rpc_use_the_subscription_backend_and_observe_logout() {
    use ash_client::ClientResponse;
    use ash_client::OperationClient;
    use ash_secrets::SecretStore;
    struct Proxy {
        requests: Mutex<Vec<String>>,
        status: AtomicUsize,
    }
    impl OperationClient for Proxy {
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
                self.requests.lock().unwrap().push(request.url().to_owned());
                let status = self.status.load(Ordering::SeqCst) as u16;
                let body = match request
                    .url()
                    .strip_prefix("https://cli-chat-proxy.grok.com/v1/")
                    .unwrap()
                {
                    "user?include=subscription" => {
                        r#"{"userId":"user-a","email":"ada@example.test","firstName":"Ada","subscriptionTier":"SuperGrokPro"}"#
                    }
                    "settings" => {
                        r#"{"subscription_tier_display":"SuperGrok Heavy","allow_access":true,"on_demand_enabled":false}"#
                    }
                    "billing?format=credits" => {
                        r#"{"config":{"creditUsagePercent":12.125,"prepaidBalance":{"val":"9007199254740993"},"onDemandUsed":{},"currentPeriod":{"type":"USAGE_PERIOD_TYPE_WEEKLY","end":"2026-09-28T00:00:00Z"}}}"#
                    }
                    _ => panic!("unexpected route"),
                };
                if !request.url().contains("/user?") {
                    assert!(
                    request
                        .headers()
                        .iter()
                        .any(|header| header.name() == "x-userid" && header.value() == "user-a")
                );
                }
                Ok(ClientResponse::new(
                    status,
                    vec![],
                    body.as_bytes().to_vec(),
                ))
            })
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(ash_secrets::MemorySecretStore::default());
    secrets.store(&ash_secrets::SecretKey::new("provider/xai/current/oauth").unwrap(), &ash_secrets::SecretValue::new(br#"{"access_token":"fixture-access","refresh_token":"fixture-refresh","token_type":"Bearer","scope":"","expires_at":4102444800,"account_id":"login-a","credential_revision":1}"#.to_vec())).unwrap();
    let proxy = Arc::new(Proxy {
        requests: Mutex::new(Vec::new()),
        status: AtomicUsize::new(200),
    });
    let auth =
        supergrok::SuperGrokOAuth::with_client(secrets, proxy.clone(), dir.path().join("lock"));
    let login = Arc::new(LoginService::new(auth.clone()).await.unwrap());
    auth.install_login_service(&login).unwrap();
    // Production subscription observation refreshes metadata separately from account/read.
    auth.refresh_account(
        "login-a",
        &ash_async_utils::CancellationSource::new().token(),
    )
    .await
    .unwrap();
    let server = server()
        .await
        .with_login_service(login)
        .with_supergrok_account(auth);
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let account = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"account/read","params":{}}),
    )
    .await;
    assert_eq!(
        account["result"]["accounts"][0]["email"],
        "ada@example.test"
    );
    assert_eq!(account["result"]["accounts"][0]["displayName"], "Ada");
    assert_eq!(account["result"]["accounts"][0]["plan"], "SuperGrok Heavy");
    let read = async |connection: &mut ConnectionState, request_id: u64, account_id: &str| {
        call(
            &server,
            connection,
            serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"account/rateLimits/read","params":{"provider":"xai-subscription","accountId":account_id}}),
        ).await
    };
    let result = read(&mut connection, 3, "login-a").await;
    assert_eq!(result["result"]["plan"], "SuperGrok Heavy");
    assert_eq!(result["result"]["xai"]["usedPercent"], 12.125);
    assert_eq!(result["result"]["xai"]["prepaidCents"], "9007199254740993");
    assert_eq!(result["result"]["xai"]["onDemandUsedCents"], "0");
    assert!(result["result"]["xai"]["onDemandCapCents"].is_null());
    assert_eq!(proxy.requests.lock().unwrap().len(), 5);
    assert_eq!(
        read(&mut connection, 4, "other").await["error"]["message"],
        "AccountChanged"
    );
    assert_eq!(proxy.requests.lock().unwrap().len(), 5);
    proxy.status.store(429, Ordering::SeqCst);
    assert_eq!(
        read(&mut connection, 5, "login-a").await["error"]["message"],
        "AccountOperationFailed"
    );
    assert_eq!(proxy.requests.lock().unwrap().len(), 6);
    call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"account/logout","params":{"provider":"xai-subscription"}}),
    ).await;
    assert_eq!(
        read(&mut connection, 7, "login-a").await["error"]["message"],
        "AccountChanged"
    );
    assert_eq!(proxy.requests.lock().unwrap().len(), 6);
    assert!(
        !format!(
            "{account}{result}{:?}",
            server.drain_notifications(&mut connection)
        )
        .contains("fixture-access")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn glm_coding_plan_usage_reads_each_account_and_preserves_reported_windows() {
    use ash_client::ClientResponse;
    use ash_client::OperationClient;
    use ash_secrets::SecretStore;

    struct QuotaClient(Mutex<Vec<String>>);
    impl OperationClient for QuotaClient {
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
                let authorization = request
                    .headers()
                    .iter()
                    .find(|header| header.name() == "Authorization")
                    .unwrap();
                assert!(matches!(authorization.value(), "bigmodel-key" | "zai-key"));
                self.0.lock().unwrap().push(request.url().to_owned());
                Ok(ClientResponse::new(
                200,
                vec![],
                br#"{"code":200,"data":{"limits":[{"type":"CREDIT_LIMIT","percentage":12.5,"unit":3,"number":5,"nextResetTime":1790553600000},{"type":"TOKENS_LIMIT","percentage":0,"unit":6,"number":1},{"type":"TIME_LIMIT","percentage":35,"unit":5,"number":1}]}}"#.to_vec(),
            ))
            })
        }
    }
    let secrets = Arc::new(ash_secrets::MemorySecretStore::default());
    for (provider, key) in [("bigmodel", "bigmodel-key"), ("zai", "zai-key")] {
        secrets
            .store(
                &ash_secrets::SecretKey::new(format!("provider/{provider}/current/oauth")).unwrap(),
                &ash_secrets::SecretValue::new(
                    serde_json::to_vec(&serde_json::json!({
                        "account_id": format!("{provider}-account"),
                        "email": null,
                        "display_name": null,
                        "model_key": key,
                        "revision": 1
                    }))
                    .unwrap(),
                ),
            )
            .unwrap();
    }
    let client = Arc::new(QuotaClient(Mutex::new(Vec::new())));
    let server = server().await.with_glm_accounts([
        ash_glm::GlmOAuth::with_client(
            ash_glm::GlmProvider::BigModel,
            secrets.clone(),
            client.clone(),
        ),
        ash_glm::GlmOAuth::with_client(ash_glm::GlmProvider::Zai, secrets, client.clone()),
    ]);
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    for (index, (provider, account, url)) in [
        (
            "bigmodel-coding-plan",
            "bigmodel-account",
            "https://open.bigmodel.cn/api/monitor/usage/quota/limit",
        ),
        (
            "zai-coding-plan",
            "zai-account",
            "https://api.z.ai/api/monitor/usage/quota/limit",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let response = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":index + 2,"method":"account/rateLimits/read","params":{"provider":provider,"accountId":account}}),
        ).await;
        assert_eq!(
            response["result"]["limits"][0]["primary"]["usedPercent"],
            13
        );
        assert_eq!(
            response["result"]["limits"][0]["primary"]["resetsAt"],
            1790553600_u64
        );
        assert_eq!(response["result"]["limits"][1]["primary"]["usedPercent"], 0);
        assert_eq!(response["result"]["limits"][2]["name"], "MCP limit");
        assert!(response["result"]["plan"].is_null());
        assert_eq!(client.0.lock().unwrap()[index], url);
    }
    let changed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"account/rateLimits/read","params":{"provider":"zai-coding-plan","accountId":"other"}}),
    ).await;
    assert_eq!(changed["error"]["message"], "AccountChanged");
    assert_eq!(client.0.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn kimi_account_and_usage_rpc_read_the_current_subscription_without_exposing_credentials() {
    use ash_client::ClientRequest;
    use ash_client::ClientResponse;
    use ash_client::OperationClient;
    use ash_secrets::SecretStore;
    struct Proxy {
        requests: Mutex<Vec<ClientRequest>>,
        status: AtomicUsize,
    }
    impl OperationClient for Proxy {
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
                let body = match request.url() {
                    "https://api.kimi.com/coding/v1/me" => {
                        r#"{"user_id":"user-a","nickname":"Ada","email":"ada@example.test","user_level_name":"Allegro"}"#
                    }
                    "https://api.kimi.com/coding/v1/usages" => {
                        r#"{"usages":{"limit_5h":{"used_ratio":0.125,"reset_time":"2026-09-28T00:00:00Z"},"limit_month_total":{"used_ratio":0.0056}}}"#
                    }
                    _ => panic!("unexpected Kimi route"),
                };
                Ok(ClientResponse::new(
                    self.status.load(Ordering::SeqCst) as u16,
                    vec![],
                    body.as_bytes().to_vec(),
                ))
            })
        }
    }
    let secrets = Arc::new(MemorySecretStore::default());
    secrets.store(
        &ash_secrets::SecretKey::new("provider/kimi/current/oauth").unwrap(),
        &ash_secrets::SecretValue::new(br#"{"access_token":"fixture-access","refresh_token":"fixture-refresh","token_type":"Bearer","scope":"coding","expires_at":4102444800,"device_id":"fixture-device","credential_revision":1}"#.to_vec()),
    ).unwrap();
    let proxy = Arc::new(Proxy {
        requests: Mutex::new(Vec::new()),
        status: AtomicUsize::new(200),
    });
    let auth = ash_kimi::KimiOAuth::with_client(secrets, proxy.clone());
    let login = Arc::new(LoginService::new(auth.clone()).await.unwrap());
    auth.install_login_service(&login).unwrap();
    // Production subscription observation refreshes metadata separately from account/read.
    let account_id = auth
        .read_account()
        .await
        .unwrap()
        .unwrap()
        .account
        .account_id;
    auth.refresh_account(
        &account_id,
        &ash_async_utils::CancellationSource::new().token(),
    )
    .await
    .unwrap();
    let server = server()
        .await
        .with_login_service(login)
        .with_kimi_account(auth);
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let account = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"account/read","params":{}}),
    )
    .await;
    assert_eq!(account["result"]["accounts"][0]["displayName"], "Ada");
    assert_eq!(
        account["result"]["accounts"][0]["email"],
        "ada@example.test"
    );
    assert_eq!(account["result"]["accounts"][0]["plan"], "Allegro");
    let usage = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"account/rateLimits/read","params":{"provider":"kimi-subscription","accountId":account_id}}),
    ).await;
    assert_eq!(usage["result"]["plan"], "Allegro");
    assert_eq!(usage["result"]["limits"].as_array().unwrap().len(), 2);
    assert_eq!(usage["result"]["limits"][0]["primary"]["usedPercent"], 13);
    assert_eq!(usage["result"]["limits"][1]["primary"]["usedPercent"], 1);
    assert!(usage["result"]["limits"][1]["primary"]["resetsAt"].is_null());
    assert!(usage["result"]["credits"].is_null());
    assert_eq!(proxy.requests.lock().unwrap().len(), 3);
    let invalid = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"account/rateLimits/read","params":{"provider":"kimi-subscription","accountId":"other"}}),
    ).await;
    assert_eq!(invalid["error"]["message"], "AccountChanged");
    assert_eq!(proxy.requests.lock().unwrap().len(), 3);
    proxy.status.store(401, Ordering::SeqCst);
    let unauthorized = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"account/rateLimits/read","params":{"provider":"kimi-subscription","accountId":account_id}}),
    ).await;
    assert_eq!(
        unauthorized["error"]["message"],
        "AccountAuthenticationRequired"
    );
    proxy.status.store(200, Ordering::SeqCst);
    call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"account/logout","params":{"provider":"kimi-subscription"}}),
    ).await;
    let after_logout = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":7,"method":"account/rateLimits/read","params":{"provider":"kimi-subscription","accountId":account_id}}),
    ).await;
    assert_eq!(
        after_logout["error"]["message"],
        "AccountAuthenticationRequired"
    );
    assert!(!format!("{account}{usage}").contains("fixture-access"));
}

async fn server_with_model(model: Arc<dyn ModelService>) -> AppServer {
    let threads = Arc::new(ThreadController::with_store(Arc::new(
        InMemoryThreadStore::default(),
    )));
    AppServer::new(threads, model, ash_app_server_diff::compute)
        .await
        .unwrap()
        .with_ephemeral_environment_state()
}

pub(crate) async fn server() -> AppServer {
    server_with_model(Arc::new(crate::local::ProviderModelService::new(Arc::new(
        EchoModel,
    ))))
    .await
}

async fn directory_test_server(
    profile: &std::path::Path,
    directory: &std::path::Path,
) -> AppServer {
    directory_test_server_with_model(
        profile,
        directory,
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
    )
    .await
}

async fn directory_test_server_with_model(
    profile: &std::path::Path,
    directory: &std::path::Path,
    model: Arc<dyn ModelService>,
) -> AppServer {
    crate::open_app_server(
        crate::AppServerOptions::new(profile)
            .with_dir_root(directory)
            .without_built_in_skills()
            .with_agent_model_service(model),
        crate::TEST_ADAPTERS,
    )
    .await
    .unwrap()
}

#[derive(Clone)]
struct CapturingWriter {
    output: Arc<(Mutex<Vec<u8>>, Condvar)>,
}

struct BlockingWriter {
    started: Option<Sender<()>>,
    release: Receiver<()>,
    released: bool,
}

#[derive(Default)]
struct TestLoginDriver {
    account: Mutex<Option<AccountSnapshot>>,
}

#[async_trait::async_trait]
impl InteractiveLoginDriver for TestLoginDriver {
    fn provider_id(&self) -> &'static str {
        "chatgpt-subscription"
    }

    async fn read_account(&self) -> Result<Option<AccountSnapshot>, LoginError> {
        Ok(self.account.lock().unwrap().clone())
    }

    async fn begin(&self, request: BeginLoginRequest) -> Result<BeginLogin, LoginError> {
        Ok(BeginLogin::Browser {
            login_id: request.login_id,
            authorization_url: "https://auth.example.test/start".into(),
        })
    }

    async fn cancel(&self, _: &LoginId) -> Result<CancelLoginOutcome, LoginError> {
        Ok(CancelLoginOutcome::Cancelled)
    }

    async fn logout(&self, _: &AccountRef) -> Result<(), LoginError> {
        Ok(())
    }
}

impl Write for CapturingWriter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        let (output, changed) = self.output.as_ref();
        output
            .lock()
            .map_err(|_| std::io::Error::other("capture lock poisoned"))?
            .extend_from_slice(bytes);
        changed.notify_all();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Write for BlockingWriter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if !self.released {
            if let Some(started) = self.started.take() {
                let _ = started.send(());
            }
            self.release
                .recv()
                .map_err(|_| std::io::Error::other("blocking writer release channel closed"))?;
            self.released = true;
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn wait_for_captured(output: &Arc<(Mutex<Vec<u8>>, Condvar)>, needle: &str) {
    let deadline = Instant::now() + Duration::from_secs(2);
    let (bytes, changed) = output.as_ref();
    let mut bytes = bytes.lock().unwrap();
    loop {
        if String::from_utf8_lossy(&bytes).contains(needle) {
            return;
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        assert!(!remaining.is_zero(), "timed out waiting for {needle}");
        let (next, _) = changed.wait_timeout(bytes, remaining).unwrap();
        bytes = next;
    }
}

#[derive(Clone)]
struct FixedModelCatalog {
    models: Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>,
    default: ModelRef,
}

#[async_trait::async_trait]
impl crate::model_catalog::ModelCatalog for FixedModelCatalog {
    async fn set_preferences(
        &self,
        _: crate::model_catalog::ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, crate::model_catalog::ModelPreferencesError> {
        unreachable!("this catalog fixture does not accept preference writes")
    }

    async fn list(
        &self,
    ) -> Result<Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>, CoreError> {
        Ok(self.models.clone())
    }

    async fn current_access(
        &self,
        model: &ModelRef,
    ) -> Result<ash_protocol::ModelAccess, CoreError> {
        Ok(self
            .models
            .iter()
            .find(|entry| &entry.model == model)
            .map_or(ash_protocol::ModelAccess::Unknown, |_| {
                ash_protocol::ModelAccess::ApiKey
            }))
    }

    async fn configured_default(&self) -> Result<Option<ModelRef>, CoreError> {
        Ok(Some(self.default.clone()))
    }
}

fn model_ref(model: &str) -> ModelRef {
    ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new(model).unwrap(),
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn provider_rpc_lists_the_backend_catalog_and_stores_api_keys_without_projecting_values() {
    let profile = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let server = server()
        .await
        .with_config_store(Arc::new(
            ConfigStore::open(profile.path().join("config.sqlite3")).unwrap(),
        ))
        .with_provider_credentials(Arc::new(
            ash_model_provider::ProviderCredentialService::new(
                model_provider_info::ProviderConfigRegistry::builtin(),
                secrets,
            ),
        ));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let initial = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"provider/list","params":{}
        }),
    )
    .await;
    assert_eq!(
        initial["result"]["providers"].as_array().unwrap().len(),
        model_provider_info::ProviderConfigRegistry::builtin()
            .connections()
            .len()
    );
    for id in [
        "bigmodel-coding-plan",
        "zai-coding-plan",
        "kimi-desktop",
        "kimi-cli",
    ] {
        let entry = initial["result"]["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["connection"] == id)
            .unwrap();
        assert_eq!(entry["ready"], false);
        assert_eq!(entry["apiKeyPolicy"], "unsupported");
        let attempted = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":5,"method":"provider/apiKey/set",
                "params":{"connection":id,"apiKey":"manual-plan-key"}
            }),
        )
        .await;
        assert!(attempted.get("error").is_some());
    }

    let saved = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"provider/apiKey/set",
            "params":{"connection":"openai","apiKey":"secret-provider-key"}
        }),
    )
    .await;
    assert_eq!(saved["result"]["connection"], "openai");
    assert!(!saved.to_string().contains("secret-provider-key"));

    let updated = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"provider/list","params":{}
        }),
    )
    .await;
    assert!(
        updated["result"]["providers"]
            .as_array()
            .unwrap()
            .iter()
            .any(
                |provider| provider["provider"] == "openai" && provider["apiKeyConfigured"] == true
            )
    );
    let removed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":6, "method":"provider/apiKey/remove", "params":{"connection":"openai"}
        }),
    ).await;
    assert_eq!(
        removed["result"],
        serde_json::json!({"connection":"openai", "apiKeyConfigured":false})
    );
    let without_key = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":7, "method":"provider/list", "params":{}
        }),
    )
    .await;
    assert!(
        without_key["result"]["providers"]
            .as_array()
            .unwrap()
            .iter()
            .any(|provider| provider["connection"] == "openai"
                && provider["apiKeyConfigured"] == false)
    );
    assert!(!without_key.to_string().contains("secret-provider-key"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn provider_list_explains_the_same_default_connection_as_config_read() {
    let profile = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let registry = model_provider_info::ProviderConfigRegistry::builtin();
    let credentials =
        ash_model_provider::ProviderCredentialService::new(registry.clone(), secrets.clone());
    for id in ["bigmodel", "zai"] {
        credentials
            .set_api_key(
                &ash_protocol::ModelConnectionId::new(id).unwrap(),
                b"fixture-key".to_vec(),
            )
            .unwrap();
    }
    let server = server()
        .await
        .with_config_store(Arc::new(
            ConfigStore::open(profile.path().join("config.sqlite3")).unwrap(),
        ))
        .with_provider_runtime(Arc::new(
            ash_model_provider::ModelProviderRuntime::with_secrets(registry, secrets),
        ))
        .with_provider_credentials(Arc::new(credentials));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let config = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"config/read","params":{}}),
    )
    .await;
    let list = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"provider/list","params":{}}),
    )
    .await;
    let result = &list["result"];
    for id in ["bigmodel", "zai"] {
        assert_eq!(config["result"]["activeConnections"][id], id);
        let entry = result["providers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["connection"] == id)
            .unwrap();
        assert_eq!(entry["provider"], id);
        assert_eq!(entry["ready"], true);
        assert_eq!(entry["active"], true);
        assert_eq!(result["connectionSelection"][id]["type"], "selected");
    }
    assert_eq!(
        result["connectionSelection"]["openai"]["type"],
        "credentialsNotReady"
    );
    assert_eq!(
        result["connectionSelection"]["openai-compatible"]["type"],
        "configurationRequired"
    );
    assert!(!list.to_string().contains("fixture-key"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn provider_list_discovers_a_deferred_subscription_before_account_read() {
    let profile = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let driver = Arc::new(TestLoginDriver {
        account: Mutex::new(Some(AccountSnapshot {
            account: AccountRef {
                provider: "chatgpt-subscription".into(),
                account_id: "account-1".into(),
            },
            email: None,
            display_name: None,
            organization: None,
            plan: Some("plus".into()),
            status: AccountStatus::Ready,
            credential_revision: 1,
        })),
    });
    let login = Arc::new(LoginService::deferred(driver.clone()));
    assert!(login.read().unwrap().accounts.is_empty());
    let server = server()
        .await
        .with_config_store(Arc::new(
            ConfigStore::open(profile.path().join("config.sqlite3")).unwrap(),
        ))
        .with_provider_credentials(Arc::new(
            ash_model_provider::ProviderCredentialService::new(
                model_provider_info::ProviderConfigRegistry::builtin(),
                secrets,
            ),
        ))
        .with_login_service(login.clone());
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let response = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"provider/list","params":{}}),
    )
    .await;
    let chatgpt = response["result"]["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|provider| provider["connection"] == "chatgpt-subscription")
        .unwrap();
    assert_eq!(chatgpt["ready"], true);
    assert_eq!(chatgpt["configured"], true);
    assert_eq!(login.read().unwrap().accounts.len(), 1);

    *driver.account.lock().unwrap() = None;
    let changed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"provider/list","params":{}}),
    )
    .await;
    let chatgpt = changed["result"]["providers"]
        .as_array()
        .unwrap()
        .iter()
        .find(|provider| provider["connection"] == "chatgpt-subscription")
        .unwrap();
    assert_eq!(chatgpt["ready"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn provider_models_rpc_distinguishes_models_empty_and_classified_failure() {
    use crate::model_catalog::ModelCatalogRefreshError;
    use ash_app_server_protocol::protocol::model::ModelCatalogEntry;
    struct Catalog(Result<Vec<ModelCatalogEntry>, ModelCatalogRefreshError>);
    #[async_trait::async_trait]
    impl crate::model_catalog::ModelCatalog for Catalog {
        async fn set_preferences(
            &self,
            _: crate::model_catalog::ModelPreferencesCommand,
        ) -> Result<ash_config::ConfigCommandResult, crate::model_catalog::ModelPreferencesError>
        {
            unreachable!("this catalog fixture does not accept preference writes")
        }

        async fn refresh(
            &self,
            provider: &ash_protocol::ModelConnectionId,
        ) -> Result<Vec<ModelCatalogEntry>, ModelCatalogRefreshError> {
            assert_eq!(provider.as_str(), "openai");
            self.0.clone()
        }
        async fn list(&self) -> Result<Vec<ModelCatalogEntry>, CoreError> {
            Ok(vec![])
        }
        async fn current_access(
            &self,
            _: &ModelRef,
        ) -> Result<ash_protocol::ModelAccess, CoreError> {
            Ok(ash_protocol::ModelAccess::Unknown)
        }
        async fn configured_default(&self) -> Result<Option<ModelRef>, CoreError> {
            Ok(None)
        }
    }
    let model = model_ref("example");
    let entry = ModelCatalogEntry::from_info(
        model.clone(),
        &ash_protocol::ModelInfo::new(model.model, "Example"),
    );
    for (value, expected) in [
        (
            Ok(vec![entry.clone()]),
            serde_json::json!({"type":"models","models":[entry]}),
        ),
        (Ok(vec![]), serde_json::json!({"type":"empty"})),
        (
            Err(ModelCatalogRefreshError::Authentication),
            serde_json::json!({"type":"failed","failure":{"code":"authentication"}}),
        ),
        (
            Err(ModelCatalogRefreshError::Unsupported),
            serde_json::json!({"type":"failed","failure":{"code":"unsupported"}}),
        ),
        (
            Err(ModelCatalogRefreshError::Unreachable),
            serde_json::json!({"type":"failed","failure":{"code":"unreachable"}}),
        ),
    ] {
        let server = server().await.with_model_catalog(Arc::new(Catalog(value)));
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let reply = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":2,"method":"provider/models/list","params":{"connection":"openai"}}),
        ).await;
        assert_eq!(reply["result"], expected);
        assert!(reply.get("error").is_none());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn custom_provider_rpc_round_trips_protocol_and_stores_a_separate_key() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(ConfigStore::open(directory.path().join("config.sqlite3")).unwrap());
    let server = server()
        .await
        .with_config_store(store)
        .with_provider_credentials(Arc::new(
            ash_model_provider::ProviderCredentialService::new(
                model_provider_info::ProviderConfigRegistry::builtin(),
                Arc::new(MemorySecretStore::default()),
            ),
        ));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let configured = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"provider/configure","params":{
                "commandId":"create-custom","expectedRevision":0,"config":{
                    "provider":"custom-example","connection":"custom-example","custom":{"name":"Example","protocol":"responses","modelAliases":{"local-model":"wire-model"}},"baseUrl":"https://example.test/v1","modelContext":{"local-model":{"contextWindow":128000}}
                }
            }
        }),
    ).await;
    assert!(configured.get("error").is_none(), "{configured}");
    let saved = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"provider/apiKey/set","params":{"connection":"custom-example","apiKey":"test-key"}}),
    ).await;
    assert_eq!(saved["result"]["apiKeyConfigured"], true);
    let catalog = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"provider/list","params":{}}),
    )
    .await;
    let providers = catalog["result"]["providers"].as_array().unwrap();
    assert!(
        providers
            .iter()
            .any(|provider| provider["provider"] == "custom-example"
                && provider["displayName"] == "Example"
                && provider["apiKeyConfigured"] == true)
    );
    assert!(
        providers
            .iter()
            .any(|provider| provider["provider"] == "openai"
                && provider["apiKeyConfigured"] == false)
    );
    assert!(!catalog.to_string().contains("test-key"));
    let config = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(
        config["result"]["providers"]["custom-example"]["custom"]["protocol"],
        "responses"
    );
    assert_eq!(
        config["result"]["providers"]["custom-example"]["custom"]["modelAliases"],
        serde_json::json!({"local-model":"wire-model"})
    );
    assert_eq!(
        config["result"]["providers"]["custom-example"]["modelContext"],
        serde_json::json!({"local-model":{"contextWindow":128000}})
    );
    assert!(!config.to_string().contains("test-key"));
}

pub(crate) async fn call(
    server: &AppServer,
    connection: &mut ConnectionState,
    request: serde_json::Value,
) -> serde_json::Value {
    serde_json::from_str(&server.handle_json(connection, &request.to_string()).await).unwrap()
}

pub(crate) async fn initialize(server: &AppServer, connection: &mut ConnectionState) {
    initialize_with_capabilities(server, connection, serde_json::json!({})).await;
}

async fn initialize_with_capabilities(
    server: &AppServer,
    connection: &mut ConnectionState,
    capabilities: serde_json::Value,
) {
    initialize_test_connection(server, connection, capabilities).await;
}

async fn initialize_directory_test_connection(
    server: &AppServer,
    connection: &mut ConnectionState,
) {
    initialize_test_connection(server, connection, serde_json::json!({})).await;
}

async fn initialize_test_connection(
    server: &AppServer,
    connection: &mut ConnectionState,
    capabilities: serde_json::Value,
) {
    let response = call(
        server,
        connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":1,
            "method":"initialize",
            "params":{"clientInfo":{"name":"test","version":"1"},"capabilities":capabilities}
        }),
    )
    .await;
    assert_eq!(response["result"]["capabilities"]["sessions"], true);
    assert_eq!(response["result"]["capabilities"]["updateReplay"], true);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_upload_is_chunked_connection_owned_and_returns_an_attachment_reference() {
    let server = server().await;
    let mut owner = server.connection();
    let mut other = server.connection();
    initialize(&server, &mut owner).await;
    initialize(&server, &mut other).await;
    let image = image::DynamicImage::new_rgba8(2, 1);
    let mut encoded = Cursor::new(Vec::new());
    image
        .write_to(&mut encoded, image::ImageFormat::Png)
        .unwrap();
    let bytes = encoded.into_inner();

    let started = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":10,
            "method":"attachment/upload/start",
            "params":{"mediaType":"png","encodedBytes":bytes.len(),"detail":"auto"}
        }),
    )
    .await;
    let upload_id = started["result"]["uploadId"].as_str().unwrap();
    let rejected = call(
        &server,
        &mut other,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":11,
            "method":"attachment/upload/write",
            "params":{"uploadId":upload_id,"offset":0,"dataBase64":base64::engine::general_purpose::STANDARD.encode(&bytes)}
        }),
    ).await;
    assert_eq!(rejected["error"]["message"], "InvalidParams");

    let written = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":12,
            "method":"attachment/upload/write",
            "params":{"uploadId":upload_id,"offset":0,"dataBase64":base64::engine::general_purpose::STANDARD.encode(&bytes)}
        }),
    ).await;
    assert_eq!(written["result"]["nextOffset"], bytes.len());
    let finished = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":13,
            "method":"attachment/upload/finish",
            "params":{"uploadId":upload_id}
        }),
    )
    .await;
    let attachment = &finished["result"]["attachment"];
    assert_eq!(attachment["mediaType"], "png");
    assert_eq!(attachment["width"], 2);
    assert_eq!(attachment["height"], 1);
    assert!(
        attachment["contentDigest"]
            .as_str()
            .unwrap()
            .starts_with("sha256:")
    );
    assert!(!finished.to_string().contains("data:image/"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attachment_upload_rejects_a_mismatched_image_format() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let mut encoded = Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(2, 1)
        .write_to(&mut encoded, image::ImageFormat::Png)
        .unwrap();
    let bytes = encoded.into_inner();
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":10, "method":"attachment/upload/start",
            "params":{"mediaType":"jpeg","encodedBytes":bytes.len(),"detail":"auto"}
        }),
    )
    .await;
    let upload_id = started["result"]["uploadId"].as_str().unwrap();
    let written = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":11, "method":"attachment/upload/write",
            "params":{"uploadId":upload_id,"offset":0,"dataBase64":base64::engine::general_purpose::STANDARD.encode(&bytes)}
        }),
    ).await;
    assert_eq!(written["result"]["nextOffset"], bytes.len());
    let finished = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":12, "method":"attachment/upload/finish",
            "params":{"uploadId":upload_id}
        }),
    )
    .await;
    assert_eq!(finished["error"]["message"], "InvalidParams");
    assert!(finished["result"].is_null());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn document_collaboration_orders_updates_and_returns_rebase_history() {
    let server = server().await;
    let mut first = server.connection();
    let mut second = server.connection();
    initialize(&server, &mut first).await;
    initialize(&server, &mut second).await;
    let document = collaboration_document();
    let opened = call(
        &server,
        &mut first,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"document/collaboration/open",
            "params":{"clientId":"client-a","schemaId":"arkdown-markdown-v1","document":document}
        }),
    )
    .await;
    let room_id = opened["result"]["snapshot"]["roomId"]
        .as_str()
        .expect("opening a room must return its identifier")
        .to_string();
    assert_eq!(room_id.len(), "document-".len() + 32);
    assert!(room_id.starts_with("document-"));
    assert!(
        room_id["document-".len()..]
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    );
    assert_eq!(opened["result"]["snapshot"]["version"], 0);
    let joined = call(
        &server,
        &mut second,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"document/collaboration/open",
            "params":{"roomId":room_id,"clientId":"client-b","schemaId":"arkdown-markdown-v1","document":"{}"}
        }),
    ).await;
    assert_eq!(joined["result"]["snapshot"]["document"], document);
    let presence = call(
        &server,
        &mut first,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"document/collaboration/presence/publish",
            "params":{"roomId":room_id,"clientId":"client-a","selection":"{\"kind\":\"text\",\"anchor\":{\"nodeId\":\"text-1\",\"offset\":0},\"head\":{\"nodeId\":\"text-1\",\"offset\":1}}"}
        }),
    ).await;
    assert_eq!(presence["result"]["generation"], 1);
    assert_eq!(presence["result"]["presences"][0]["clientId"], "client-a");
    let notifications = server.drain_notifications(&mut second);
    assert!(
        notifications
            .iter()
            .any(|notification| notification.contains("document/collaboration/presence"))
    );
    let read_presence = call(
        &server,
        &mut second,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"document/collaboration/presence/read",
            "params":{"roomId":room_id}
        }),
    )
    .await;
    assert_eq!(
        read_presence["result"]["presences"][0]["clientId"],
        "client-a"
    );
    let accepted = call(
        &server,
        &mut first,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"document/collaboration/submit",
            "params":{"roomId":room_id,"clientId":"client-a","sequence":1,"baseVersion":0,"transaction":collaboration_document(),"document":collaboration_document()}
        }),
    ).await;
    assert_eq!(accepted["result"]["status"], "accepted");
    assert_eq!(accepted["result"]["update"]["version"], 1);
    let notifications = server.drain_notifications(&mut second);
    assert!(
        notifications
            .iter()
            .any(|notification| notification.contains("document/collaboration/update"))
    );
    let conflict = call(
        &server,
        &mut second,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"document/collaboration/submit",
            "params":{"roomId":room_id,"clientId":"client-b","sequence":1,"baseVersion":0,"transaction":collaboration_document(),"document":"{}"}
        }),
    ).await;
    assert_eq!(conflict["result"]["status"], "conflict");
    assert_eq!(conflict["result"]["updates"][0]["clientId"], "client-a");
    assert_eq!(conflict["result"]["updates"][0]["version"], 1);
}

fn collaboration_document() -> &'static str {
    r#"{"format":"ash.arkdown.crdt","version":1,"update":"AAA="}"#
}

async fn create_session(
    server: &AppServer,
    connection: &mut ConnectionState,
    request_id: u64,
    command_id: &str,
) -> serde_json::Value {
    call(
        server,
        connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":request_id,
            "method":"session/create",
            "params":{"commandId":command_id,"title":"task","access":"workspace", "executionTarget":null}
        }),
    ).await
}

async fn create_thread(
    server: &AppServer,
    connection: &mut ConnectionState,
    request_id: u64,
    command_id: &str,
    session_id: &str,
    _expected_sequence: u64,
) -> serde_json::Value {
    call(
        server,
        connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":request_id,
            "method":"session/request",
            "params":{
                "commandId":command_id,
                "sessionId":session_id,
                "request":{"type":"createThread","title":"root"}
            }
        }),
    )
    .await
}

pub(crate) async fn wait_for_latest_turn(
    server: &AppServer,
    thread_id: &str,
    expected: TurnStatus,
) {
    let thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let snapshot = server.threads().read_thread(&thread_id).await.unwrap();
        if snapshot
            .turns
            .last()
            .is_some_and(|turn| turn.status == expected)
        {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "Turn did not reach {expected:?}: {snapshot:?}"
        );
        thread::sleep(Duration::from_millis(1));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_goal_rpc_round_trips_and_publishes_scoped_updates() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "goal-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "goal-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":1}
        }),
    )
    .await;
    server.drain_notifications(&mut connection);

    let set = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"thread/goal/set",
            "params":{"threadId":thread_id,"objective":"finish the implementation","tokenBudget":100}
        }),
    ).await;
    assert_eq!(set["result"]["goal"]["status"], "active");
    assert_eq!(set["result"]["goal"]["tokensUsed"], 0);
    assert_eq!(set["result"]["goal"]["tokenBudget"], 100);
    let updates = server.drain_notifications(&mut connection);
    assert!(updates.iter().any(|notification| {
        notification.contains("\"method\":\"thread/goal/updated\"")
            && notification.contains("finish the implementation")
    }));
    assert!(updates.iter().any(|notification| {
        notification.contains("\"type\":\"userGoalChanged\"")
            && notification.contains("finish the implementation")
    }));

    let get = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":6,
            "method":"thread/goal/get",
            "params":{"threadId":thread_id}
        }),
    )
    .await;
    assert_eq!(
        get["result"]["goal"]["goalId"],
        set["result"]["goal"]["goalId"]
    );

    let reaffirmed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":61,
            "method":"thread/goal/set",
            "params":{"threadId":thread_id,"objective":"finish the implementation"}
        }),
    )
    .await;
    assert_eq!(reaffirmed["result"]["goal"], set["result"]["goal"]);
    let updates = server.drain_notifications(&mut connection);
    assert!(
        updates
            .iter()
            .any(|notification| notification.contains("\"type\":\"userGoalChanged\""))
    );
    assert!(
        !updates
            .iter()
            .any(|notification| notification.contains("\"method\":\"thread/goal/updated\""))
    );

    let clear = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":7,
            "method":"thread/goal/clear",
            "params":{"threadId":thread_id}
        }),
    )
    .await;
    assert_eq!(clear["result"]["cleared"], true);
    let updates = server.drain_notifications(&mut connection);
    assert!(
        updates
            .iter()
            .any(|notification| notification.contains("\"method\":\"thread/goal/cleared\""))
    );
    assert!(updates.iter().any(
        |notification| notification.contains("\"type\":\"userGoalChanged\"")
            && notification.contains("\"type\":\"clear\"")
    ));

    let missing = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":8,
            "method":"thread/goal/get",
            "params":{"threadId":thread_id}
        }),
    )
    .await;
    assert!(missing["result"]["goal"].is_null());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn initialize_is_required_and_request_ids_are_connection_unique() {
    let server = server().await;
    let mut connection = server.connection();
    let gated = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"session/list","params":{}}),
    )
    .await;
    assert_eq!(gated["error"]["message"], "NotInitialized");

    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let duplicate = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"session/list","params":{}}),
    )
    .await;
    assert_eq!(duplicate["error"]["message"], "InvalidRequest");
    // Gaps and out-of-order IDs remain legal, but completion never permits reuse.
    for id in [4, 2, 3] {
        let reply = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":"session/list","params":{}}),
        )
        .await;
        assert!(reply.get("result").is_some(), "{reply}");
    }
    for id in [2, 4] {
        let reply = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":"session/list","params":{}}),
        )
        .await;
        assert_eq!(reply["error"]["message"], "InvalidRequest");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closed_connections_reject_future_requests() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    server.close_connection(connection.clone()).await;

    let rejected = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"session/list","params":{}}),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "RequestCancelled");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn language_cancel_uses_the_declared_operation_identity() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let requested = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"language/cancel",
            "params":{"operationId":"hover-1"}
        }),
    )
    .await;
    assert_eq!(requested["result"]["status"], "requested");

    let cancelled = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"language/hover",
            "params":{"operationId":"hover-1","request":{}}
        }),
    )
    .await;
    assert_eq!(cancelled["error"]["message"], "RequestCancelled");

    let completed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"language/cancel",
            "params":{"operationId":"hover-1"}
        }),
    )
    .await;
    assert_eq!(completed["result"]["status"], "completed");
    assert!(server.drain_notifications(&mut connection).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellable_language_request_requires_an_operation_identity() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let rejected = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"language/hover","params":{"request":{}}
        }),
    )
    .await;

    assert_eq!(rejected["error"]["message"], "InvalidParams");

    let invalid_cancel = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"language/cancel","params":{"operationId":""}
        }),
    )
    .await;
    assert_eq!(invalid_cancel["error"]["message"], "InvalidParams");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dynamic_interaction_capability_requires_exact_hosted_tool_names() {
    let server = server().await;
    let mut connection = server.connection();
    let missing_names = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":1,
            "method":"initialize",
            "params":{
                "clientInfo":{"name":"test","version":"1"},
                "capabilities":{
                    "agentInteractions":{"version":1,"kinds":["dynamicTool"]}
                }
            }
        }),
    )
    .await;
    assert_eq!(missing_names["error"]["message"], "InvalidParams");

    let mut connection = server.connection();
    let accepted = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":1,
            "method":"initialize",
            "params":{
                "clientInfo":{"name":"test","version":"1"},
                "capabilities":{
                    "agentInteractions":{
                        "version":1,
                        "kinds":["dynamicTool"],
                        "dynamicTools":["client_lookup"]
                    }
                }
            }
        }),
    )
    .await;
    assert_eq!(
        accepted["result"]["capabilities"]["agentInteractions"],
        true
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn content_search_requires_an_installed_backend() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let response = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"grep/search/start",
            "params":{
                "query":"needle",
                "patternKind":"literal",
                "caseSensitivity":"smart",
                "includePatterns":[],
                "excludePatterns":[],
                "maxResults":100
            }
        }),
    )
    .await;

    assert_eq!(response["error"]["message"], "SearchUnavailable");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_requires_an_installed_backend() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let response = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"terminal/create",
            "params":{"rows":24,"cols":80,"profile":{"type":"default"},"lifecycle":{"type":"connectionOwned"}}
        }),
    ).await;

    assert_eq!(response["error"]["message"], "TerminalUnavailable");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_profiles_are_server_owned_and_reject_unknown_ids() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-terminal-profiles-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    let server = server()
        .await
        .with_terminal_root(dir_authorization(&root, DirPermission::ExecuteCommands))
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let profiles = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"terminal/profile/list",
            "params":{}
        }),
    )
    .await;
    let profiles = profiles["result"]["profiles"].as_array().unwrap();
    assert!(!profiles.is_empty());
    assert_eq!(
        profiles
            .iter()
            .filter(|profile| profile["isDefault"] == true)
            .count(),
        1
    );
    assert!(
        profiles
            .iter()
            .all(|profile| profile.get("program").is_none())
    );

    let rejected = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"terminal/create",
            "params":{
                "rows":24,
                "cols":80,
                "profile":{"type":"profile","profileId":"client-program"},
                "lifecycle":{"type":"connectionOwned"}
            }
        }),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "InvalidParams");

    let environment_injection = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"terminal/create",
            "params":{
                "rows":24,
                "cols":80,
                "profile":{"type":"default"},
                "lifecycle":{"type":"connectionOwned"},
                "environment":{"OPENAI_API_KEY":"injected"}
            }
        }),
    )
    .await;
    assert_eq!(environment_injection["error"]["message"], "InvalidParams");

    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_rpc_drives_a_dir_rooted_pty_to_exit() {
    // Exercise the PTY contract without running the developer's interactive shell startup files.
    #[cfg(unix)]
    let profile =
        serde_json::json!({"type":"custom","name":"Test shell","path":["/bin/sh"],"args":[]});
    #[cfg(windows)]
    let profile = {
        // A user's default may be cmd.exe, which has no command-boundary
        // integration. Select the supported shell this assertion exercises.
        let shell = std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        serde_json::json!({"type":"custom","name":"Test PowerShell","path":[shell],"args":["-NoProfile","-NoLogo","-ExecutionPolicy","RemoteSigned"]})
    };
    #[cfg(windows)]
    let environment = serde_json::json!({
        // Let Windows PowerShell build its own module path, excluding the
        // parent tool's bundled modules and publisher trust prompts.
        "PSModulePath": null
    });
    #[cfg(not(windows))]
    let environment = serde_json::json!({});
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-terminal-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    let server = server()
        .await
        .with_terminal_root(dir_authorization(&root, DirPermission::ExecuteCommands))
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"terminal/create",
            "params":{"rows":24,"cols":80,"profile":profile,"env":environment,"lifecycle":{"type":"connectionOwned"}}
        }),
    ).await;
    let terminal_id = created["result"]["terminalId"].as_str().unwrap();
    let mut request_id = 3;
    let mut after_sequence = 0;
    let mut after_command_sequence = 0;
    let mut output = Vec::new();
    #[cfg(windows)]
    {
        // ConPTY accepts input before PowerShell installs its ReadLine hook.
        // Wait for the integrated prompt so this also exercises command events.
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut saw_input_boundary = false;
        loop {
            let read = call(
                &server,
                &mut connection,
                serde_json::json!({
                    "jsonrpc":"2.0", "id":request_id, "method":"terminal/read",
                    "params":{"terminalId":terminal_id,"afterSequence":after_sequence,"afterCommandSequence":0,"maxChunks":128}
                }),
            ).await;
            request_id += 1;
            after_sequence = read["result"]["nextSequence"].as_u64().unwrap();
            for chunk in read["result"]["chunks"].as_array().unwrap() {
                saw_input_boundary |= chunk["shellIntegration"]["type"] == "commandStart";
                output.extend(
                    base64::engine::general_purpose::STANDARD
                        .decode(chunk["dataBase64"].as_str().unwrap())
                        .unwrap(),
                );
            }
            if saw_input_boundary
                && read["result"]["shellIntegration"]["hasRichCommandDetection"] == true
            {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "PowerShell integration did not reach its prompt: {:?}",
                String::from_utf8_lossy(&output)
            );
            thread::sleep(Duration::from_millis(10));
        }
    }
    #[cfg(windows)]
    let input = "Write-Output ('ash-terminal-' + 'ready')\r";
    #[cfg(not(windows))]
    let input = "printf 'ash-terminal-ready\\n\\377'\nexit\n";
    let written = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":request_id,
            "method":"terminal/writeBinary",
            "params":{"terminalId":terminal_id,"dataBase64":base64::engine::general_purpose::STANDARD.encode(input.as_bytes())}
        }),
    ).await;
    request_id += 1;
    assert!(written["error"].is_null());

    let deadline = Instant::now() + Duration::from_secs(5);
    #[cfg(windows)]
    let mut command_statuses = Vec::new();
    #[cfg(windows)]
    let mut exit_sent = false;
    let exit_code = loop {
        let read = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0",
                "id":request_id,
                "method":"terminal/read",
                "params":{
                    "terminalId":terminal_id,
                    "afterSequence":after_sequence,
                    "afterCommandSequence":after_command_sequence,
                    "maxChunks":128
                }
            }),
        )
        .await;
        request_id += 1;
        after_sequence = read["result"]["nextSequence"].as_u64().unwrap();
        after_command_sequence = read["result"]["nextCommandSequence"].as_u64().unwrap();
        for chunk in read["result"]["chunks"].as_array().unwrap() {
            output.extend(
                base64::engine::general_purpose::STANDARD
                    .decode(chunk["dataBase64"].as_str().unwrap())
                    .unwrap(),
            );
        }
        #[cfg(windows)]
        for event in read["result"]["commandEvents"].as_array().unwrap() {
            let status = event["status"].as_str().unwrap();
            command_statuses.push(status.to_owned());
            // PowerShell can discard typeahead while it runs the first command.
            if !exit_sent && matches!(status, "completed" | "succeeded") {
                let exit = call(
                    &server,
                    &mut connection,
                    serde_json::json!({
                        "jsonrpc":"2.0", "id":request_id, "method":"terminal/write",
                        "params":{"terminalId":terminal_id,"data":"exit\r"}
                    }),
                )
                .await;
                request_id += 1;
                assert!(exit["error"].is_null(), "{exit}");
                exit_sent = true;
            }
        }
        if read["result"]["exited"] == true {
            break read["result"]["exitCode"].as_i64().unwrap();
        }
        assert!(
            Instant::now() < deadline,
            "terminal did not exit; output={:?}; exit_code={:?}",
            String::from_utf8_lossy(&output),
            read["result"]["exitCode"]
        );
        thread::sleep(Duration::from_millis(10));
    };

    assert_eq!(exit_code, 0);
    assert!(String::from_utf8_lossy(&output).contains("ash-terminal-ready"));
    #[cfg(not(windows))]
    assert!(
        output.contains(&0xff),
        "RPC must preserve non-UTF-8 PTY bytes"
    );
    #[cfg(windows)]
    {
        assert!(
            command_statuses.iter().any(|status| status == "running"),
            "missing command events {command_statuses:?}; output={:?}",
            String::from_utf8_lossy(&output)
        );
        assert!(
            command_statuses
                .iter()
                .any(|status| matches!(status.as_str(), "completed" | "succeeded"))
        );
    }
    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_auto_reply_rpc_updates_the_execution_owner_and_replies_to_initial_output() {
    let root = tempfile::tempdir().unwrap();
    let server = server()
        .await
        .with_terminal_root(dir_authorization(
            root.path(),
            DirPermission::ExecuteCommands,
        ))
        .unwrap();
    let mut owner = server.connection();
    initialize(&server, &mut owner).await;
    let created = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc": "2.0", "id": 2, "method": "terminal/create",
            "params": {
                "rows": 24, "cols": 80, "profile": { "type": "default" },
                "lifecycle": { "type": "connectionOwned" },
                "autoReplies": [{ "matchText": "Initial prompt?", "reply": "initial\r" }],
                "execution": { "type": "process", "program": "/bin/sh", "args": ["-c",
                    "stty -echo; printf 'Initial prompt?'; IFS= read -r initial; printf '\\nFIRST:%s\\n' \"$initial\"; IFS= read -r gate; printf 'Updated prompt?'; IFS= read -r updated; printf '\\nSECOND:%s\\n' \"$updated\""
                ] }
            }
        }),
    ).await;
    let terminal_id = created["result"]["terminalId"].as_str().unwrap();
    let mut sequence = 0;
    let mut request_id = 3;
    let mut output = Vec::new();
    for marker in ["FIRST:initial", "SECOND:updated"] {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let read = call(
                &server,
                &mut owner,
                serde_json::json!({
                    "jsonrpc": "2.0", "id": request_id, "method": "terminal/read",
                    "params": { "terminalId": terminal_id, "afterSequence": sequence, "afterCommandSequence": 0, "maxChunks": 128 }
                }),
            ).await;
            request_id += 1;
            sequence = read["result"]["nextSequence"].as_u64().unwrap();
            for chunk in read["result"]["chunks"].as_array().unwrap() {
                output.extend(
                    base64::engine::general_purpose::STANDARD
                        .decode(chunk["dataBase64"].as_str().unwrap())
                        .unwrap(),
                );
            }
            if String::from_utf8_lossy(&output).contains(marker) {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "RPC auto reply missing {marker}: {:?}",
                String::from_utf8_lossy(&output)
            );
            thread::sleep(Duration::from_millis(10));
        }
        if marker == "FIRST:initial" {
            let updated = call(
                &server,
                &mut owner,
                serde_json::json!({
                    "jsonrpc": "2.0", "id": request_id, "method": "terminal/setAutoReplies",
                    "params": { "terminalId": terminal_id, "rules": [{ "matchText": "Updated prompt?", "reply": "updated\r" }] }
                }),
            ).await;
            request_id += 1;
            assert!(updated["error"].is_null(), "{updated}");
            let written = call(
                &server,
                &mut owner,
                serde_json::json!({
                    "jsonrpc": "2.0", "id": request_id, "method": "terminal/write",
                    "params": { "terminalId": terminal_id, "data": "continue\r" }
                }),
            )
            .await;
            request_id += 1;
            assert!(written["error"].is_null(), "{written}");
        }
    }
    let closed = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc": "2.0", "id": request_id, "method": "terminal/close", "params": { "terminalId": terminal_id }
        }),
    ).await;
    assert!(closed["error"].is_null(), "{closed}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_rpc_enforces_connection_ownership_and_close() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-terminal-owner-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    let server = server()
        .await
        .with_terminal_root(dir_authorization(&root, DirPermission::ExecuteCommands))
        .unwrap();
    let mut owner = server.connection();
    let mut other = server.connection();
    initialize(&server, &mut owner).await;
    initialize(&server, &mut other).await;
    let created = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"terminal/create",
            "params":{"rows":24,"cols":80,"profile":{"type":"default"},"lifecycle":{"type":"connectionOwned"}}
        }),
    ).await;
    let terminal_id = created["result"]["terminalId"].as_str().unwrap();

    assert!(created["result"]["ready"]["pid"].as_u64().unwrap() > 0);
    assert_eq!(
        created["result"]["ready"]["cwd"],
        dunce::canonicalize(&root).unwrap().to_str().unwrap()
    );
    for (index, (method, params)) in [
        (
            "terminal/processInfo",
            serde_json::json!({"terminalId":terminal_id}),
        ),
        (
            "terminal/setAutoReplies",
            serde_json::json!({"terminalId":terminal_id,"rules":[{"matchText":"Confirm?","reply":"yes\r"}]}),
        ),
        (
            "terminal/writeBinary",
            serde_json::json!({"terminalId":terminal_id,"dataBase64":"AP8="}),
        ),
        (
            "terminal/sendSignal",
            serde_json::json!({"terminalId":terminal_id,"signal":"interrupt"}),
        ),
        (
            "terminal/sendSignal",
            serde_json::json!({"terminalId":terminal_id,"signal":"terminate"}),
        ),
        (
            "terminal/sendSignal",
            serde_json::json!({"terminalId":terminal_id,"signal":"kill"}),
        ),
        (
            "terminal/sendSignal",
            serde_json::json!({"terminalId":terminal_id,"signal":"hangup"}),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let rejected = call(
            &server,
            &mut other,
            serde_json::json!({"jsonrpc":"2.0","id":20 + index,"method":method,"params":params}),
        ).await;
        assert_eq!(rejected["error"]["data"]["kind"], "TerminalNotOwner");
    }
    for (index, data) in [
        "!invalid!".to_owned(),
        "".to_owned(),
        base64::engine::general_purpose::STANDARD.encode(vec![0; 65_537]),
    ]
    .into_iter()
    .enumerate()
    {
        let rejected = call(
            &server,
            &mut owner,
            serde_json::json!({"jsonrpc":"2.0","id":30 + index,"method":"terminal/writeBinary","params":{"terminalId":terminal_id,"dataBase64":data}}),
        ).await;
        assert_eq!(rejected["error"]["code"], -32602);
    }
    let invalid_signal = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":24,"method":"terminal/sendSignal","params":{"terminalId":terminal_id,"signal":"unknown"}}),
    ).await;
    assert_eq!(invalid_signal["error"]["code"], -32602);
    let properties = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":25,"method":"terminal/processInfo","params":{"terminalId":terminal_id}}),
    ).await;
    assert_eq!(properties["result"]["ready"], created["result"]["ready"]);
    assert_eq!(
        (
            properties["result"]["rows"].as_u64(),
            properties["result"]["cols"].as_u64()
        ),
        (Some(24), Some(80))
    );

    let rejected = call(
        &server,
        &mut other,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"terminal/read",
            "params":{
                "terminalId":terminal_id,
                "afterSequence":0,
                "afterCommandSequence":0,
                "maxChunks":1
            }
        }),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "TerminalNotOwner");

    let closed = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"terminal/close",
            "params":{"terminalId":terminal_id}
        }),
    )
    .await;
    assert!(closed["error"].is_null());
    let missing = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"terminal/read",
            "params":{
                "terminalId":terminal_id,
                "afterSequence":0,
                "afterCommandSequence":0,
                "maxChunks":1
            }
        }),
    )
    .await;
    assert_eq!(missing["error"]["message"], "TerminalNotFound");

    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reconnectable_terminal_rotates_its_token_and_confirms_an_unacknowledged_attach() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-terminal-attach-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    let server = server()
        .await
        .with_terminal_root(dir_authorization(&root, DirPermission::ExecuteCommands))
        .unwrap();
    let mut owner = server.connection();
    initialize(&server, &mut owner).await;
    let created = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"terminal/create",
            "params":{"rows":24,"cols":80,"profile":{"type":"default"},"lifecycle":{"type":"reconnectable"}}
        }),
    ).await;
    let terminal_id = created["result"]["terminalId"].as_str().unwrap().to_owned();
    let first_token = created["result"]["reconnect"]["reconnectToken"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(first_token.len(), 64);
    assert_eq!(
        created["result"]["reconnect"]["reconnectGracePeriodMillis"],
        30_000
    );

    let offered = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0", "id":3, "method":"terminal/detach",
            "params":{"terminalId":terminal_id}
        }),
    )
    .await;
    let handoff_token = offered["result"]["reconnectToken"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(handoff_token, first_token);
    let retired = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"terminal/write",
            "params":{"terminalId":terminal_id,"data":"echo forbidden\n"}
        }),
    )
    .await;
    assert_eq!(retired["error"]["message"], "TerminalNotOwner");
    let first_token = handoff_token;
    server.close_connection(owner).await;
    let mut replacement = server.connection();
    initialize(&server, &mut replacement).await;
    let rejected = call(
        &server,
        &mut replacement,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"terminal/attach",
            "params":{"terminalId":terminal_id,"reconnectToken":"0".repeat(64),"rows":30,"cols":100}
        }),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "TerminalAttachRejected");

    let attach_nonce = "a".repeat(32);
    let attach = |id, token: &str, nonce: Option<&str>| {
        let mut params = serde_json::json!({
            "terminalId":terminal_id,"reconnectToken":token,"rows":30,"cols":100
        });
        if let Some(nonce) = nonce {
            params["attachNonce"] = nonce.into();
        }
        serde_json::json!({"jsonrpc":"2.0", "id":id, "method":"terminal/attach", "params":params})
    };
    let attached = call(
        &server,
        &mut replacement,
        attach(3, &first_token, Some(&attach_nonce)),
    )
    .await;
    assert_eq!(
        attached["result"]["ready"]["pid"],
        created["result"]["ready"]["pid"]
    );
    let second_token = attached["result"]["reconnect"]["reconnectToken"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(second_token, first_token);

    let duplicate = call(
        &server,
        &mut replacement,
        attach(4, &first_token, Some(&attach_nonce)),
    )
    .await;
    assert_eq!(duplicate["result"], attached["result"]);
    let mut final_connection = server.connection();
    initialize(&server, &mut final_connection).await;
    let busy = call(
        &server,
        &mut final_connection,
        attach(2, &first_token, Some(&attach_nonce)),
    )
    .await;
    assert_eq!(busy["error"]["message"], "TerminalBusy");
    server.close_connection(replacement).await;

    let other_nonce = "b".repeat(32);
    for (id, nonce) in [(3, None), (4, Some(other_nonce.as_str()))] {
        let rejected = call(
            &server,
            &mut final_connection,
            attach(id, &first_token, nonce),
        )
        .await;
        assert_eq!(rejected["error"]["message"], "TerminalAttachRejected");
    }
    // Simulate a lost response by resending the original request on a new connection.
    let recovered = call(
        &server,
        &mut final_connection,
        attach(5, &first_token, Some(&attach_nonce)),
    )
    .await;
    assert_eq!(recovered["result"], attached["result"]);

    server.close_connection(final_connection).await;
    let mut final_connection = server.connection();
    initialize(&server, &mut final_connection).await;
    let final_attach = call(
        &server,
        &mut final_connection,
        attach(2, &second_token, None),
    )
    .await;
    assert_eq!(final_attach["result"]["terminalId"], terminal_id);
    server.close_connection(final_connection).await;
    let mut final_connection = server.connection();
    initialize(&server, &mut final_connection).await;
    let stale = call(
        &server,
        &mut final_connection,
        attach(2, &first_token, Some(&attach_nonce)),
    )
    .await;
    assert_eq!(stale["error"]["message"], "TerminalAttachRejected");
    let fresh = call(
        &server,
        &mut final_connection,
        attach(
            3,
            final_attach["result"]["reconnect"]["reconnectToken"]
                .as_str()
                .unwrap(),
            None,
        ),
    )
    .await;
    assert_eq!(fresh["result"]["ready"], created["result"]["ready"]);
    let closed = call(
        &server,
        &mut final_connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"terminal/close",
            "params":{"terminalId":terminal_id}
        }),
    )
    .await;
    assert!(closed["error"].is_null());

    server.close_connection(final_connection).await;
    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn debug_adapter_rpc_enforces_connection_ownership_and_connection_cleanup() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-debug-adapter-owner-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    let server = server()
        .await
        .with_debug_adapter_root(
            dir_authorization(&root, DirPermission::LoadConfig),
            dir_authorization(&root, DirPermission::ExecuteCommands),
        )
        .unwrap();
    let mut owner = server.connection();
    let mut other = server.connection();
    initialize(&server, &mut owner).await;
    initialize(&server, &mut other).await;
    #[cfg(windows)]
    let (program, arguments) = (
        std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into()),
        vec!["/D", "/Q", "/C", "more"],
    );
    #[cfg(not(windows))]
    let (program, arguments) = ("/bin/sh".to_owned(), vec!["-c", "cat"]);
    let started = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"debug/adapter/start",
            "params":{"program":program,"arguments":arguments}
        }),
    )
    .await;
    let session_id = started["result"]["sessionId"].as_str().unwrap();

    let rejected = call(
        &server,
        &mut other,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"debug/adapter/read",
            "params":{"sessionId":session_id,"afterSequence":0,"maxMessages":1}
        }),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "DebugAdapterNotOwner");

    server.close_connection(owner).await;
    let missing = call(
        &server,
        &mut other,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"debug/adapter/read",
            "params":{"sessionId":session_id,"afterSequence":0,"maxMessages":1}
        }),
    )
    .await;
    assert_eq!(missing["error"]["message"], "DebugAdapterNotFound");

    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn debug_adapter_network_rpc_exchanges_frames_and_releases_both_halves() {
    debug_adapter_network_roundtrip(false).await;
    #[cfg(unix)]
    debug_adapter_network_roundtrip(true).await;
}

async fn debug_adapter_network_roundtrip(named_pipe: bool) {
    use std::io::BufRead;
    use std::io::Read;
    use std::io::Write;
    let root = tempfile::Builder::new()
        .prefix("ash-dap-")
        .tempdir_in(if cfg!(unix) {
            std::path::PathBuf::from("/tmp")
        } else {
            std::env::temp_dir()
        })
        .unwrap();
    let server = server()
        .await
        .with_debug_adapter_root(
            dir_authorization(root.path(), DirPermission::LoadConfig),
            dir_authorization(root.path(), DirPermission::ExecuteCommands),
        )
        .unwrap();
    let tcp = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    #[cfg(unix)]
    let pipe = std::os::unix::net::UnixListener::bind(root.path().join("dap.sock")).unwrap();
    let endpoint = if named_pipe {
        serde_json::json!({"type":"namedPipe","path":root.path().join("dap.sock")})
    } else {
        serde_json::json!({"type":"server","port":tcp.local_addr().unwrap().port()})
    };
    let peer = std::thread::spawn(move || {
        trait Stream: Read + Write {}
        impl<T: Read + Write> Stream for T {}
        let stream: Box<dyn Stream> = if named_pipe {
            #[cfg(unix)]
            {
                let (stream, _) = pipe.accept().unwrap();
                stream
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                Box::new(stream)
            }
            #[cfg(not(unix))]
            {
                panic!("Unix socket test is unavailable");
            }
        } else {
            let (stream, _) = tcp.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            Box::new(stream)
        };
        let mut stream = std::io::BufReader::new(stream);
        let mut header = String::new();
        stream.read_line(&mut header).unwrap();
        let length: usize = header
            .trim()
            .strip_prefix("Content-Length: ")
            .unwrap()
            .parse()
            .unwrap();
        let mut line = String::new();
        stream.read_line(&mut line).unwrap();
        assert_eq!(line, "\r\n");
        let mut body = vec![0; length];
        stream.read_exact(&mut body).unwrap();
        let message: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            message,
            serde_json::json!({"seq":1,"type":"request","command":"custom:echo","arguments":{"literal":"$HOME"}})
        );
        let response = serde_json::json!({"seq":0,"type":"response","request_seq":message["seq"],"command":"custom:echo","success":true,"body":message["arguments"]});
        let body = serde_json::to_vec(&response).unwrap();
        write!(stream.get_mut(), "Content-Length: {}\r\n\r\n", body.len()).unwrap();
        stream.get_mut().write_all(&body).unwrap();
        stream.get_mut().flush().unwrap();
        let mut byte = [0];
        // close must drop the reader half too; otherwise this blocks until its deadline.
        assert_eq!(stream.read(&mut byte).unwrap(), 0);
    });
    let mut owner = server.connection();
    let mut other = server.connection();
    initialize(&server, &mut owner).await;
    initialize(&server, &mut other).await;
    let started = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"debug/adapter/start","params":{"arguments":[],"connection":endpoint}}),
    ).await;
    assert!(started["error"].is_null(), "{started}");
    let id = started["result"]["sessionId"].clone();
    let rejected = call(
        &server,
        &mut other,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"debug/session/request","params":{"sessionId":id,"command":"custom:echo"}}),
    ).await;
    assert_eq!(rejected["error"]["message"], "DebugAdapterNotOwner");
    let sent = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"debug/session/request","params":{"sessionId":id,"command":"custom:echo","arguments":{"literal":"$HOME"}}}),
    ).await;
    assert!(sent["error"].is_null(), "{sent}");
    for (index, method) in [
        "debug/session/response",
        "debug/session/input",
        "debug/session/initialize",
        "debug/session/configure",
        "debug/session/breakpoints/set",
        "debug/session/breakpoints/read",
        "debug/session/inspection/start",
        "debug/session/inspection/read",
    ]
    .into_iter()
    .enumerate()
    {
        let params = match method {
            "debug/session/response" => {
                serde_json::json!({"sessionId":id,"requestId":sent["result"]["requestId"]})
            }
            "debug/session/initialize" => {
                serde_json::json!({"publicId":"test-session","sessionId":id,"adapterId":"test","request":"launch","arguments":{},"runInTerminal":false,"startDebugging":false})
            }
            "debug/session/configure" => serde_json::json!({"sessionId":id,"exceptionFilters":[]}),
            "debug/session/breakpoints/set" => {
                serde_json::json!({"sessionId":id,"version":1,"intents":[]})
            }
            "debug/session/breakpoints/read" => serde_json::json!({"sessionId":id}),
            "debug/session/inspection/start" => {
                serde_json::json!({"sessionId":id,"query":{"kind":"stack"},"inspectionRevision":0})
            }
            "debug/session/inspection/read" => serde_json::json!({"sessionId":id,"inspectionId":1}),
            _ => {
                serde_json::json!({"sessionId":id,"messages":[],"outputGap":false,"stderr":"","exited":false,"exitCode":null,"protocolError":null})
            }
        };
        let denied = call(
            &server,
            &mut other,
            serde_json::json!({"jsonrpc":"2.0","id":100 + index,"method":method,"params":params}),
        )
        .await;
        assert_eq!(denied["error"]["message"], "DebugAdapterNotOwner");
    }
    let injection = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":10,"method":"debug/session/input","params":{"sessionId":id,"messages":[],"outputGap":false,"stderr":"","exited":false,"exitCode":null,"protocolError":null}}),
    ).await;
    assert_eq!(injection["error"]["message"], "InvalidParams");
    let bypass = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":11,"method":"debug/adapter/send","params":{"sessionId":id,"message":{"seq":999,"type":"request","command":"launch"}}}),
    ).await;
    assert_eq!(bypass["error"]["message"], "InvalidParams");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut request_id = 20;
    loop {
        let read = call(
            &server,
            &mut owner,
            serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"debug/adapter/read","params":{"sessionId":id,"afterSequence":1,"maxMessages":1}}),
        ).await;
        request_id += 1;
        assert!(read["error"].is_null(), "{read}");
        if !read["result"]["messages"].as_array().unwrap().is_empty() {
            assert_eq!(
                read["result"]["messages"][0]["message"]["body"],
                serde_json::json!({"literal":"$HOME"})
            );
            assert_eq!(read["result"]["nextSequence"], 2);
            assert_eq!(read["result"]["messages"][0]["direction"], "incoming");
            assert_eq!(read["result"]["exited"], false);
            assert!(read["result"]["exitCode"].is_null());
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "DAP response was not delivered"
        );
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let response_params =
        serde_json::json!({"sessionId":id,"requestId":sent["result"]["requestId"]});
    let response = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"debug/session/response","params":response_params}),
    ).await;
    assert_eq!(response["result"]["state"], "complete");
    assert_eq!(
        response["result"]["response"]["body"],
        serde_json::json!({"literal":"$HOME"})
    );
    let consumed = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":request_id + 1,"method":"debug/session/response","params":response_params}),
    ).await;
    assert_eq!(consumed["error"]["message"], "DebugAdapterNotFound");
    server.close_connection(owner).await;
    peer.join().unwrap();
    let missing = call(
        &server,
        &mut other,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"debug/adapter/read","params":{"sessionId":id,"afterSequence":0,"maxMessages":1}}),
    ).await;
    assert_eq!(missing["error"]["message"], "DebugAdapterNotFound");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn debug_adapter_network_rpc_rejects_invalid_or_mixed_descriptors_before_connecting() {
    let root = tempfile::tempdir().unwrap();
    let server = server()
        .await
        .with_debug_adapter_root(
            dir_authorization(root.path(), DirPermission::LoadConfig),
            dir_authorization(root.path(), DirPermission::ExecuteCommands),
        )
        .unwrap();
    let mut owner = server.connection();
    initialize(&server, &mut owner).await;
    for (index, params) in [
        serde_json::json!({"arguments":[]}),
        serde_json::json!({"arguments":[],"connection":{"type":"server","port":0}}),
        serde_json::json!({"arguments":[],"connection":{"type":"server","port":1,"host":""}}),
        serde_json::json!({"arguments":[],"connection":{"type":"server","port":1,"extra":true}}),
        serde_json::json!({"arguments":[],"connection":{"type":"namedPipe","path":""}}),
        serde_json::json!({"arguments":[],"connection":{"type":"server","port":1},"program":"adapter"}),
        serde_json::json!({"arguments":["arg"],"connection":{"type":"server","port":1}}),
        serde_json::json!({"arguments":[],"connection":{"type":"server","port":1},"env":{}}),
        serde_json::json!({"arguments":[],"connection":{"type":"server","port":1},"cwd":"."}),
    ].into_iter().enumerate() {
        let response = call(
            &server,
            &mut owner,
            serde_json::json!({"jsonrpc":"2.0","id":index + 2,"method":"debug/adapter/start","params":params}),
        ).await;
        assert_eq!(response["error"]["message"], "InvalidParams", "{response}");
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn debug_adapter_spawn_applies_child_cwd_and_environment_without_changing_the_server() {
    const CHILD: &str = "ASH_DEBUG_ENVIRONMENT_TEST_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let current = std::thread::current();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", current.name().unwrap(), "--nocapture"])
            .env(CHILD, "1")
            .env("OPENAI_API_KEY", "synthetic-developer-key")
            .env(
                "CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN",
                "synthetic-host-control",
            )
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        return;
    }
    let root = tempfile::tempdir().unwrap();
    let child = root.path().join("child");
    std::fs::create_dir(&child).unwrap();
    let server = server()
        .await
        .with_debug_adapter_root(
            dir_authorization(root.path(), DirPermission::LoadConfig),
            dir_authorization(root.path(), DirPermission::ExecuteCommands),
        )
        .unwrap();
    let mut owner = server.connection();
    initialize(&server, &mut owner).await;
    for (index, params) in [
        serde_json::json!({"program":"/bin/sh", "arguments":["-c", "exit 0"], "cwd":"/"}),
        serde_json::json!({"program":"/bin/sh", "arguments":["-c", "exit 0"], "env":{"VALUE":"invalid\u{0000}"}}),
        serde_json::json!({"program":"/bin/sh", "arguments":["-c", "exit 0"], "env":{"node_repl_auth_token":"synthetic-host-control"}}),
    ].into_iter().enumerate() {
        let result = call(&server, &mut owner, serde_json::json!({"jsonrpc":"2.0", "id":index + 100, "method":"debug/adapter/start", "params":params})).await;
        assert_eq!(result["error"]["message"], "InvalidParams");
    }
    let started = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"debug/adapter/start", "params":{
                "program":"/bin/sh", "arguments":["-c", "printf '%s\\n' \"$PWD\" \"$ASH_ADAPTER_VALUE\" \"${TERM_PROGRAM-unset}\" > child-environment.txt; exec /bin/cat"],
                "cwd":"child", "env":{"ASH_ADAPTER_VALUE":"$HOME literal", "TERM_PROGRAM":null}
            }
        }),
    ).await;
    assert!(started["error"].is_null(), "{started}");
    let path = child.join("child-environment.txt");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        if std::fs::read_to_string(&path).is_ok_and(|value| value.ends_with("unset\n")) {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "Adapter did not write its environment"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        format!(
            "{}\n$HOME literal\nunset\n",
            child.canonicalize().unwrap().display()
        )
    );
    let closed = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0", "id":5, "method":"debug/adapter/close", "params":{"sessionId":started["result"]["sessionId"]}}),
    ).await;
    assert!(closed["error"].is_null(), "{closed}");
    let next = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0", "id":6, "method":"debug/adapter/start", "params":{
            "program":"/bin/sh", "arguments":["-c", "printf '%s\\n' \"$TERM_PROGRAM\" \"${ASH_ADAPTER_VALUE-unset}\" \"$OPENAI_API_KEY\" \"${CODEX_EXEC_SERVER_NOISE_AUTH_TOKEN-private-excluded}\" > next-environment.txt; exec /bin/cat"], "cwd":"child"
        }}),
    ).await;
    assert!(next["error"].is_null(), "{next}");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        if std::fs::read_to_string(child.join("next-environment.txt"))
            .is_ok_and(|value| value.ends_with("private-excluded\n"))
        {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "Next adapter did not write its environment"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    assert_eq!(
        std::fs::read_to_string(child.join("next-environment.txt")).unwrap(),
        "ash\nunset\nsynthetic-developer-key\nprivate-excluded\n"
    );
    server.close_connection(owner).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn initialize_advertises_the_server_slash_command_snapshot() {
    let catalog = SlashCommandCatalog::new([SlashCommandDefinition {
        name: "diagnose".into(),
        description: "inspect the current dir".into(),
        argument_mode: SlashCommandArgumentModeDto::Optional,
        argument_hint: None,
    }])
    .unwrap();
    let server = server().await.with_slash_command_catalog(catalog);
    let mut connection = server.connection();

    let response = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":1,
            "method":"initialize",
            "params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}
        }),
    )
    .await;

    assert_eq!(
        response["result"]["slashCommands"],
        serde_json::json!([{
            "name": "diagnose",
            "description": "inspect the current dir",
            "argumentMode": "optional"
        }])
    );
    assert_eq!(
        response["result"]["protocolVersion"],
        serde_json::json!({
            "major": ash_app_server_protocol::protocol::initialize::APP_SERVER_PROTOCOL_MAJOR,
        })
    );
    assert_eq!(response["result"]["capabilities"]["sessions"], true);
    assert_eq!(
        response["result"]["schemaHash"],
        ash_app_server_protocol::schema_hash()
    );
    assert!(
        response["result"]["capabilities"]["contracts"]
            .get("sessions")
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_request_starts_and_replays_manual_context_compaction() {
    let backend = Arc::new(CountingStartBackend::default());
    let selected = model_ref("gpt-6-astra");
    let server = server()
        .await
        .with_turn_backend(backend.clone())
        .with_model_catalog(Arc::new(FixedModelCatalog {
            models: vec![],
            default: selected.clone(),
        }));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "compact-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "compact-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let request = |id| {
        serde_json::json!({
            "jsonrpc":"2.0","id":id,"method":"session/request",
            "params":{
                "commandId":"manual-compact",
                "sessionId":session_id,
                "request":{
                    "type":"compactContext",
                    "expectedSequence":1,
                    "threadId":thread_id,
                    "retentionPrompt":"preserve the deployment decision"
                }
            }
        })
    };

    let started = call(&server, &mut connection, request(4)).await;
    let replayed = call(&server, &mut connection, request(5)).await;
    let protocol_thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let snapshot = server
        .threads()
        .read_thread(&protocol_thread_id)
        .await
        .unwrap();

    assert_eq!(started["result"]["type"], "turn");
    assert_eq!(replayed["result"], started["result"]);
    assert_eq!(backend.starts.load(Ordering::Relaxed), 1);
    assert_eq!(snapshot.turns.len(), 1);
    let frozen = snapshot.turns[0].instructions.as_ref().unwrap();
    let spec = model_provider_info::find_static_model(&selected).unwrap();
    assert_eq!(snapshot.turns[0].model.as_ref(), Some(&selected));
    assert_eq!(frozen.id(), "model/openai/gpt-6-astra/compact");
    assert_eq!(Some(frozen.body()), spec.model_messages.compact.as_deref());
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc": "2.0", "id": 6, "method": "context/read",
            "params": {"detail": "usage", "scope": {
                "type": "thread", "sessionId": session_id, "threadId": thread_id
            }}
        }),
    )
    .await;
    assert!(read.get("error").is_none(), "{read}");
    let inspected: ash_protocol::ModelContextInspection =
        serde_json::from_value(read["result"]["context"].clone()).unwrap();
    let sources = inspected
        .categories
        .iter()
        .flat_map(|category| &category.sources)
        .map(|source| source.name.as_str())
        .collect::<Vec<_>>();
    assert!(sources.contains(&"model/openai/gpt-6-astra"), "{sources:?}");
    assert!(!sources.contains(&frozen.id()));
    assert!(matches!(
        &snapshot.commands[0].receipt.command,
        ash_protocol::ThreadCommand::CompactContext {
            retention_prompt: Some(prompt),
            ..
        } if prompt == "preserve the deployment decision"
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_first_flow_exposes_derived_session_and_canonical_thread_models() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "create-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    assert!(session["result"]["session"].get("sequence").is_none());
    assert_eq!(session["result"]["session"]["manager"]["status"], "idle");
    assert!(
        session["result"]["session"]["manager"]["statusChangedAtUnixMs"]
            .as_u64()
            .is_some()
    );
    let thread = create_thread(&server, &mut connection, 3, "create-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();

    assert_eq!(
        thread["result"]["value"]["session"]["threads"][0]["status"],
        "active"
    );
    assert_eq!(
        thread["result"]["value"]["session"]["threads"][0]["usage"]["inputTokens"]["reported"],
        0
    );
    assert!(
        thread["result"]["value"]["session"]
            .get("currentThreadId")
            .is_none()
    );
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/thread/read",
            "params":{"sessionId":session_id,"threadId":thread_id}
        }),
    )
    .await;
    assert_eq!(read["result"]["thread"]["sessionId"], session_id);
    assert_eq!(read["result"]["thread"]["sequence"], 1);

    let listed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"session/list","params":{}}),
    )
    .await;
    assert_eq!(
        listed["result"]["sessions"][0],
        thread["result"]["value"]["session"]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_trace_pages_preserve_real_turns_forks_and_incremental_history_without_execution() {
    let model = Arc::new(RecordingModel::default());
    let server = server_with_model(model.clone()).await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "trace-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let root = create_thread(&server, &mut connection, 3, "trace-root", session_id, 1).await;
    let root_id = root["result"]["value"]["threadId"].as_str().unwrap();
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{"commandId":"trace-turn","sessionId":session_id,"request":{"type":"startTurn","threadId":root_id,"expectedSequence":1,"input":[{"type":"text","text":"trace input"}]}}
        }),
    ).await;
    assert!(started.get("result").is_some(), "{started}");
    wait_for_latest_turn(&server, root_id, TurnStatus::Completed).await;
    let fork = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/request",
            "params":{"commandId":"trace-fork","sessionId":session_id,"request":{"type":"forkThread","parentThreadId":root_id,"title":"branch"}}
        }),
    ).await;
    assert!(fork.get("result").is_some(), "{fork}");
    let identity = ash_protocol::SessionId::new(session_id).unwrap();
    let expected = server
        .trace_reader()
        .read_session_trace(&identity)
        .await
        .unwrap();
    let calls_before = model.requests().len();
    let mut cursors = serde_json::json!({});
    let mut events = std::collections::BTreeMap::<String, Vec<serde_json::Value>>::new();
    let mut request_id = 10;
    loop {
        request_id += 1;
        let page = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":request_id,"method":"session/trace/read",
                "params":{"sessionId":session_id,"after":cursors,"limit":2}
            }),
        )
        .await;
        assert!(page.get("result").is_some(), "{page}");
        let page = &page["result"];
        let trace = &page["trace"];
        assert_eq!(trace["sessionId"], session_id);
        for prefix in trace["historyPrefixes"].as_array().unwrap() {
            assert!(
                serde_json::to_value(&expected.history_prefixes)
                    .unwrap()
                    .as_array()
                    .unwrap()
                    .contains(prefix)
            );
        }
        let mut count = 0;
        for thread in trace["threads"].as_array().unwrap() {
            let thread_id = thread["threadId"].as_str().unwrap();
            let batch = thread["events"].as_array().unwrap();
            for event in batch {
                assert!(
                    event["sequence"].as_u64().unwrap() > cursors[thread_id].as_u64().unwrap_or(0)
                );
            }
            count += batch.len();
            events
                .entry(thread_id.to_owned())
                .or_default()
                .extend(batch.iter().cloned());
        }
        assert!(count <= 2);
        cursors = page["cursors"].clone();
        if page["hasMore"] == false {
            break;
        }
        assert!(count > 0);
        assert!(request_id < 100);
    }
    for thread in &expected.threads {
        assert_eq!(
            events[thread.thread_id.as_str()],
            serde_json::to_value(&thread.events)
                .unwrap()
                .as_array()
                .unwrap()
                .clone()
        );
    }
    assert_eq!(
        server
            .trace_reader()
            .read_session_trace(&identity)
            .await
            .unwrap(),
        expected
    );
    assert_eq!(model.requests().len(), calls_before);
    for (offset, params, code) in [
        (
            1,
            serde_json::json!({"sessionId":session_id,"after":{"other-thread":1},"limit":10}),
            -32602,
        ),
        (
            2,
            serde_json::json!({"sessionId":session_id,"after":{root_id:999_999},"limit":10}),
            -32602,
        ),
        (
            3,
            serde_json::json!({"sessionId":session_id,"limit":0}),
            -32602,
        ),
        (
            4,
            serde_json::json!({"sessionId":session_id,"limit":501}),
            -32602,
        ),
        (
            5,
            serde_json::json!({"sessionId":"missing-trace-session","limit":10}),
            -32011,
        ),
    ] {
        let failed = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":100+offset,"method":"session/trace/read","params":params}),
        ).await;
        assert_eq!(failed["error"]["code"], code, "{failed}");
    }
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":110,"method":"session/request",
            "params":{"commandId":"trace-second-turn","sessionId":session_id,"request":{"type":"startTurn","threadId":root_id,"expectedSequence":cursors[root_id],"input":[{"type":"text","text":"new trace input"}]}}
        }),
    ).await;
    assert!(started.get("result").is_some(), "{started}");
    wait_for_latest_turn(&server, root_id, TurnStatus::Completed).await;
    let page = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":111,"method":"session/trace/read","params":{"sessionId":session_id,"after":cursors,"limit":500}}),
    ).await;
    assert!(!page["result"]["hasMore"].as_bool().unwrap());
    for thread in page["result"]["trace"]["threads"].as_array().unwrap() {
        let events = thread["events"].as_array().unwrap();
        if thread["threadId"] == root_id {
            assert!(
                events
                    .iter()
                    .any(|event| event["event"]["type"] == "turnCompleted")
            );
            assert!(
                events
                    .iter()
                    .any(|event| event["event"]["type"] == "modelInvocationRecorded")
            );
        } else {
            assert!(events.is_empty());
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_trace_diagnostics_rpc_pages_payloads_and_graph_preserve_attempt_identity() {
    let root = tempfile::tempdir().unwrap();
    let model = Arc::new(RecordingModel::default());
    let recorder = Arc::new(ash_rollout_trace::TraceRecorder::new(Some(
        root.path().into(),
    )));
    let threads = Arc::new(
        ThreadController::with_store(Arc::new(InMemoryThreadStore::default()))
            .with_diagnostics(recorder.clone()),
    );
    let server = AppServer::new(threads, model.clone(), ash_app_server_diff::compute)
        .await
        .unwrap()
        .with_trace_recorder(recorder.clone())
        .with_ephemeral_environment_state();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = create_session(&server, &mut connection, 2, "diagnostic-session").await;
    let session = created["result"]["session"]["sessionId"].as_str().unwrap();
    let created = create_thread(&server, &mut connection, 3, "diagnostic-thread", session, 1).await;
    let thread = created["result"]["value"]["threadId"].as_str().unwrap();
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({ "jsonrpc": "2.0", "id": 4, "method": "session/request", "params": { "commandId": "diagnostic-turn", "sessionId": session, "request": { "type": "startTurn", "threadId": thread, "expectedSequence": 1, "input": [{ "type": "text", "text": "saved request input" }] } } }),
    ).await;
    assert!(started.get("result").is_some(), "{started}");
    wait_for_latest_turn(&server, thread, TurnStatus::Completed).await;
    // Turn completion does not guarantee the asynchronous trace writer has drained.
    assert_eq!(
        recorder.flush(Duration::from_secs(10)),
        ash_rollout_trace::FlushOutcome::Complete
    );
    let mut after = 0;
    let mut events = Vec::new();
    let mut capture = serde_json::Value::Null;
    loop {
        let page = call(
            &server,
            &mut connection,
            serde_json::json!({ "jsonrpc": "2.0", "id": 10 + after, "method": "session/trace/diagnostics/read", "params": { "sessionId": session, "after": after, "limit": 1 } }),
        ).await;
        assert!(page.get("result").is_some(), "{page}");
        let result = &page["result"];
        events.extend(
            result["diagnostics"]["events"]
                .as_array()
                .unwrap()
                .iter()
                .cloned(),
        );
        if capture.is_null() {
            capture = result["diagnostics"]["captureId"].clone();
        }
        assert_eq!(capture, result["diagnostics"]["captureId"]);
        after = result["cursor"].as_u64().unwrap();
        if result["hasMore"] == false {
            break;
        }
        assert!(after < 10);
    }
    assert_eq!(
        events
            .iter()
            .map(|event| event["event"]["type"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "modelAttemptStarted",
            "modelRequestPrepared",
            "modelAttemptCompleted",
            "modelAttemptAccounted"
        ]
    );
    let reference = &events[1]["event"]["requestPayload"];
    let payload = call(
        &server,
        &mut connection,
        serde_json::json!({ "jsonrpc": "2.0", "id": 20, "method": "session/trace/payload/read", "params": { "sessionId": session, "captureId": capture, "payloadId": reference["payloadId"] } }),
    ).await;
    assert_eq!(
        payload["result"]["payload"],
        serde_json::to_value(&model.requests()[0]).unwrap()
    );
    let graph = call(
        &server,
        &mut connection,
        serde_json::json!({ "jsonrpc": "2.0", "id": 21, "method": "session/trace/graph/read", "params": { "sessionId": session } }),
    ).await;
    assert!(
        graph["result"]["graph"]["nodes"]
            .as_object()
            .unwrap()
            .values()
            .any(|node| node["kind"] == "modelAttempt")
    );
    assert!(
        graph["result"]["graph"]["edges"]
            .as_array()
            .unwrap()
            .iter()
            .any(|edge| edge["kind"] == "accountsFor")
    );
    for (id, method, params, code) in [
        (
            22,
            "session/trace/payload/read",
            serde_json::json!({ "sessionId": session, "captureId": "wrong", "payloadId": reference["payloadId"] }),
            -32602,
        ),
        (
            23,
            "session/trace/payload/read",
            serde_json::json!({ "sessionId": session, "captureId": capture, "payloadId": "../../secret" }),
            -32011,
        ),
        (
            24,
            "session/trace/diagnostics/read",
            serde_json::json!({ "sessionId": session, "after": 100, "limit": 10 }),
            -32602,
        ),
        (
            25,
            "session/trace/diagnostics/read",
            serde_json::json!({ "sessionId": session, "limit": 501 }),
            -32602,
        ),
        (
            26,
            "session/trace/graph/read",
            serde_json::json!({ "sessionId": "another-session" }),
            -32011,
        ),
    ] {
        let failed = call(
            &server,
            &mut connection,
            serde_json::json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
        )
        .await;
        assert_eq!(failed["error"]["code"], code, "{failed}");
    }
    assert_eq!(
        model.requests().len(),
        1,
        "inspection cannot execute the model"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn new_session_invalidates_other_connections_without_a_session_subscription() {
    let server = server().await;
    let mut creator = server.connection();
    let mut observer = server.connection();
    initialize(&server, &mut creator).await;
    initialize(&server, &mut observer).await;
    let listed = call(
        &server,
        &mut observer,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"session/catalog/subscribe","params":{}}),
    ).await;
    assert!(listed["result"]["sessions"].as_array().unwrap().is_empty());

    let created = create_session(&server, &mut creator, 2, "create-session").await;
    let session_id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let notifications = server.drain_notifications(&mut observer);

    assert!(notifications.iter().any(|message| {
        let value: serde_json::Value = serde_json::from_str(message).unwrap();
        value["method"] == "session/changed" && value["params"]["sessionId"] == session_id
    }));

    let catalog = call(
        &server,
        &mut observer,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"session/catalog/read","params":{"sessionId":session_id}}),
    ).await;
    assert_eq!(catalog["result"]["session"], created["result"]["session"]);
    let absent = call(
        &server,
        &mut observer,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"session/catalog/read","params":{"sessionId":"missing-session"}}),
    ).await;
    assert!(absent["result"]["session"].is_null());

    let unsubscribed = call(
        &server,
        &mut observer,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"session/catalog/unsubscribe","params":{}}),
    ).await;
    assert_eq!(unsubscribed["result"], serde_json::Value::Null);
    create_session(&server, &mut creator, 4, "another-session").await;
    assert!(server.drain_notifications(&mut observer).is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_stop_archives_the_session_and_blocks_new_turns() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "create-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "create-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();

    let stopped = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/request",
            "params":{
                "commandId":"stop-session",
                "sessionId":session_id,
                "request":{"type":"stop"}
            }
        }),
    )
    .await;
    assert_eq!(stopped["result"]["value"]["session"]["status"], "archived");
    assert_eq!(
        stopped["result"]["value"]["session"]["manager"]["status"],
        "stopped"
    );

    let rejected = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"session/request",
            "params":{
                "commandId":"turn-after-stop",
                "sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"text","text":"after stop"}]}
            }
        }),
    ).await;
    assert_eq!(rejected["error"]["message"], "CoreOperationFailed");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_archive_is_distinct_from_stop_in_the_manager_view() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "archive-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();

    let archived = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"session/request",
            "params":{
                "commandId":"archive-session",
                "sessionId":session_id,
                "request":{"type":"archive"}
            }
        }),
    )
    .await;

    assert_eq!(
        archived["result"]["value"]["session"]["manager"]["status"],
        "completed"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_restore_reopens_archived_conversation_and_updates_catalog() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "restore-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    for (id, operation, expected) in [
        (3, "archive", "archived"),
        (4, "restore", "active"),
        (5, "restore", "active"),
    ] {
        let response = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":id, "method":"session/request",
                "params":{"commandId":format!("restore-test-{id}"), "sessionId":session_id, "request":{"type":operation}}
            }),
        ).await;
        assert_eq!(
            response["result"]["value"]["session"]["status"], expected,
            "{response}"
        );
    }
    let listed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"session/list","params":{}}),
    )
    .await;
    assert_eq!(listed["result"]["sessions"][0]["status"], "active");
    assert!(
        server
            .drain_notifications(&mut connection)
            .iter()
            .any(|notification| notification.contains("session/changed"))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_delete_permanently_removes_an_archived_session() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "delete-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"session/request",
            "params":{
                "commandId":"archive-before-delete",
                "sessionId":session_id,
                "request":{"type":"archive"}
            }
        }),
    )
    .await;
    server.drain_notifications(&mut connection);

    let deleted = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/request",
            "params":{
                "commandId":"delete-session",
                "sessionId":session_id,
                "request":{"type":"delete"}
            }
        }),
    )
    .await;
    let notifications = server.drain_notifications(&mut connection);
    let listed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"session/list","params":{}}),
    )
    .await;
    let missing = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":6,
            "method":"session/read",
            "params":{"sessionId":session_id}
        }),
    )
    .await;

    assert_eq!(deleted["result"]["type"], "deleted");
    assert_eq!(deleted["result"]["value"], session_id);
    assert_eq!(notifications.len(), 1);
    assert!(notifications[0].contains("\"method\":\"session/deleted\""));
    assert!(notifications[0].contains(session_id));
    assert!(listed["result"]["sessions"].as_array().unwrap().is_empty());
    assert_eq!(missing["error"]["message"], "CoreOperationFailed");
    for (id, method, params) in [
        (
            7,
            "session/thread/read",
            serde_json::json!({"sessionId":session_id,"threadId":session_id}),
        ),
        (
            8,
            "session/thread/subscribe",
            serde_json::json!({"sessionId":session_id,"threadId":session_id,"afterSequence":0,
                "history":{"type":"latest","turnLimit":1}}),
        ),
    ] {
        let response = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await;
        assert_eq!(response["error"]["message"], "ThreadNotFound", "{response}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_catalog_is_global_and_session_views_do_not_own_model_selection() {
    let default = model_ref("gpt-default");
    let alternate = model_ref("gpt-alternate");
    let mut default_info = ash_protocol::ModelInfo::new(default.model.clone(), "Default");
    default_info.access = ash_protocol::ModelAccess::ApiKey;
    let mut alternate_info = ash_protocol::ModelInfo::new(alternate.model.clone(), "Alternate");
    alternate_info.access = ash_protocol::ModelAccess::ApiKey;
    let catalog = FixedModelCatalog {
        models: vec![
            ash_app_server_protocol::protocol::model::ModelCatalogEntry::from_info(
                default.clone(),
                &default_info,
            ),
            ash_app_server_protocol::protocol::model::ModelCatalogEntry::from_info(
                alternate.clone(),
                &alternate_info,
            ),
        ],
        default,
    };
    let server = server().await.with_model_catalog(Arc::new(catalog));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let listed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"model/list","params":{}}),
    )
    .await;
    assert_eq!(listed["result"]["models"].as_array().unwrap().len(), 2);
    let session = create_session(&server, &mut connection, 3, "session").await;
    assert!(session["result"]["session"].get("model").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_capabilities_read_reports_unconfigured_local_execution() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let response = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"agent/capabilities/read","params":{}}),
    )
    .await;
    assert_eq!(response["result"]["tools"], serde_json::json!([]));
    assert_eq!(response["result"]["toolSets"], serde_json::json!([]));
    assert_eq!(response["result"]["localProcessSandboxConfigured"], false);
    assert_eq!(response["result"]["sandboxBackends"], serde_json::json!([]));
    assert_eq!(
        response["result"]["sandboxDiagnostics"],
        serde_json::json!([])
    );
    assert_eq!(response["result"]["directoryGrantsReadable"], false);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_turn_model_and_reasoning_effort_are_scoped_to_their_thread() {
    let default = model_ref("gpt-default");
    let alternate = model_ref("gpt-alternate");
    let models = [default.clone(), alternate.clone()]
        .into_iter()
        .map(|model| {
            let mut info =
                ash_protocol::ModelInfo::new(model.model.clone(), model.model.to_string());
            info.access = ash_protocol::ModelAccess::ApiKey;
            ash_app_server_protocol::protocol::model::ModelCatalogEntry::from_info(model, &info)
        })
        .collect();
    let server = server()
        .await
        .with_model_catalog(Arc::new(FixedModelCatalog {
            models,
            default: default.clone(),
        }));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "model-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let first = create_thread(&server, &mut connection, 3, "first-thread", session_id, 1).await;
    let second = create_thread(&server, &mut connection, 4, "second-thread", session_id, 1).await;
    let first_id = first["result"]["value"]["threadId"].as_str().unwrap();
    let second_id = second["result"]["value"]["threadId"].as_str().unwrap();

    let first_turn = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/request",
            "params":{
                "commandId":"first-turn","sessionId":session_id,
                "request":{
                    "type":"startTurn","expectedSequence":1,"threadId":first_id,
                    "model":alternate,"reasoningEffort":"high","input":[{"type":"text","text":"/plan first"}]
                }
            }
        }),
    ).await;
    assert!(first_turn.get("error").is_none(), "{first_turn}");
    wait_for_latest_turn(&server, first_id, TurnStatus::Completed).await;
    let first_snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(first_id).unwrap())
        .await
        .unwrap();
    assert_eq!(
        first_snapshot.turns.last().unwrap().model,
        Some(alternate.clone())
    );
    assert_eq!(
        first_snapshot.turns.last().unwrap().reasoning_effort,
        Some(ash_protocol::ReasoningEffort::High)
    );
    let first_instructions = first_snapshot
        .turns
        .last()
        .unwrap()
        .instructions
        .as_ref()
        .unwrap();
    assert_eq!(
        first_snapshot.turns.last().unwrap().execution_approach(),
        ash_protocol::TaskExecution::Plan
    );
    assert_eq!(first_instructions.owner(), "prompts");
    assert_eq!(
        first_instructions.task_instructions().unwrap().id,
        "task-command/plan"
    );
    assert!(first_instructions.shared().is_empty());

    let mode_conflict = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7,"method":"session/request",
            "params":{
                "commandId":"first-turn","sessionId":session_id,
                "request":{
                    "type":"startTurn","expectedSequence":1,"threadId":first_id,
                    "mode":"debug","model":alternate,"reasoningEffort":"high","input":[{"type":"text","text":"first"}]
                }
            }
        }),
    ).await;
    assert_eq!(mode_conflict["error"]["code"], -32602, "{mode_conflict}");

    let second_turn = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"session/request",
            "params":{
                "commandId":"second-turn","sessionId":session_id,
                "request":{
                    "type":"startTurn","expectedSequence":1,"threadId":second_id,
                    "input":[{"type":"text","text":"second"}]
                }
            }
        }),
    )
    .await;
    assert!(second_turn.get("error").is_none(), "{second_turn}");
    wait_for_latest_turn(&server, second_id, TurnStatus::Completed).await;
    let second_snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(second_id).unwrap())
        .await
        .unwrap();
    assert_eq!(second_snapshot.turns.last().unwrap().model, Some(default));
    assert_eq!(second_snapshot.turns.last().unwrap().reasoning_effort, None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn typed_commands_replay_and_reject_payload_conflicts() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let first = create_session(&server, &mut connection, 2, "same-command").await;
    let replayed = create_session(&server, &mut connection, 3, "same-command").await;
    assert_eq!(
        replayed["result"]["session"]["sessionId"],
        first["result"]["session"]["sessionId"]
    );
    let conflict = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/create",
            "params":{"commandId":"same-command","title":"different","access":"workspace", "executionTarget":null}
        }),
    ).await;
    assert_eq!(conflict["error"]["message"], "CommandConflict");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn fork_preserves_parent_context_without_calling_the_model() {
    let model = Arc::new(RecordingModel::default());
    let server = server_with_model(model.clone()).await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let root = create_thread(&server, &mut connection, 3, "root", session_id, 1).await;
    let root_id = root["result"]["value"]["threadId"].as_str().unwrap();
    call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"parent-turn","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":root_id,"input":[{"type":"text","text":"parent prompt"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, root_id, TurnStatus::Completed).await;
    assert_eq!(model.requests().len(), 1);

    let fork = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"session/request",
            "params":{
                "commandId":"fork",
                "sessionId":session_id,
                "request":{"type":"forkThread","parentThreadId":root_id,"title":"branch"}
            }
        }),
    )
    .await;
    assert_eq!(model.requests().len(), 1);

    let child_id = fork["result"]["value"]["threadId"].as_str().unwrap();
    let child_view = fork["result"]["value"]["session"]["threads"]
        .as_array()
        .unwrap()
        .iter()
        .find(|thread| thread["threadId"] == child_id)
        .unwrap();
    assert!(child_view.get("parentThreadId").is_none());
    assert_eq!(child_view["forkedFromId"], root_id);
    let child = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"session/thread/read",
            "params":{"sessionId":session_id,"threadId":child_id}
        }),
    )
    .await;
    assert_eq!(
        child["result"]["thread"]["turns"].as_array().unwrap().len(),
        1
    );
    call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7,"method":"session/request",
            "params":{
                "commandId":"child-turn","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":child["result"]["thread"]["sequence"],"threadId":child_id,"input":[{"type":"text","text":"child prompt"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, child_id, TurnStatus::Completed).await;
    let requests = model.requests();
    assert_eq!(requests.len(), 2);
    assert!(model_request_contains_text(&requests[1], "parent prompt"));
    assert!(model_request_contains_text(&requests[1], "done"));
    assert!(model_request_contains_text(&requests[1], "child prompt"));
    assert_eq!(requests[0].prompt_cache_key.as_deref(), Some(session_id));
    assert_eq!(requests[1].prompt_cache_key, requests[0].prompt_cache_key);
    let prefix_end = requests[1].prompt_cache_prefix_end.unwrap() as usize;
    assert!(prefix_end < requests[1].input.len() - 1);
    assert!(requests[1].input[..=prefix_end].iter().any(|item| {
        matches!(
            item,
            ash_protocol::InputItem::Message(message)
                if message.content.iter().any(|content| {
                    matches!(content, ash_protocol::ContentPart::Text(text) if text == "done")
                })
        )
    }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rewind_endpoint_imports_only_history_before_the_selected_turn() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let root = create_thread(&server, &mut connection, 3, "root", session_id, 1).await;
    let root_id = root["result"]["value"]["threadId"].as_str().unwrap();

    let first = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"turn-first","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":root_id,"input":[{"type":"text","text":"first"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, root_id, TurnStatus::Completed).await;
    let after_first = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/thread/read","params":{"sessionId":session_id,"threadId":root_id}
        }),
    ).await;
    let second = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"session/request",
            "params":{
                "commandId":"turn-second","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":after_first["result"]["thread"]["sequence"],"threadId":root_id,"input":[{"type":"text","text":"second"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, root_id, TurnStatus::Completed).await;
    let rewound = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7,"method":"session/request",
            "params":{
                "commandId":"rewind","sessionId":session_id,
                "request":{"type":"rewindThread","parentThreadId":root_id,"beforeTurnId":second["result"]["value"]["turnId"],"title":"rewound"}
            }
        }),
    ).await;
    let child_id = rewound["result"]["value"]["threadId"].as_str().unwrap();
    let child = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":8,"method":"session/thread/read","params":{"sessionId":session_id,"threadId":child_id}
        }),
    ).await;

    assert_eq!(
        child["result"]["thread"]["turns"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        child["result"]["thread"]["turns"][0]["turnId"],
        first["result"]["value"]["turnId"]
    );
    let child_view = rewound["result"]["value"]["session"]["threads"]
        .as_array()
        .unwrap()
        .iter()
        .find(|thread| thread["threadId"] == child_id)
        .unwrap();
    assert!(child_view.get("parentThreadId").is_none());
    assert_eq!(child_view["forkedFromId"], root_id);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rewrite_endpoint_replays_one_child_and_one_replacement_turn() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let root = create_thread(&server, &mut connection, 3, "root", session_id, 1).await;
    let root_id = root["result"]["value"]["threadId"].as_str().unwrap();

    let first = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"turn-first","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":root_id,"input":[{"type":"text","text":"first"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, root_id, TurnStatus::Completed).await;
    let root_snapshot = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/thread/read",
            "params":{"sessionId":session_id,"threadId":root_id}
        }),
    )
    .await;
    let second = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"session/request",
            "params":{
                "commandId":"turn-second","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":root_snapshot["result"]["thread"]["sequence"],"threadId":root_id,"input":[{"type":"text","text":"/plan second"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, root_id, TurnStatus::Completed).await;

    let rewrite_request = serde_json::json!({
        "jsonrpc":"2.0","id":7,"method":"session/request",
        "params":{
            "commandId":"rewrite-operation","sessionId":session_id,
                "request":{
                "type":"rewriteThread",
                "parentThreadId":root_id,
                "beforeTurnId":second["result"]["value"]["turnId"],
                "title":"rewritten",
                "commandInterpretation":"accepted",
                "input":[{"type":"text","text":"replacement"}]
            }
        }
    });
    let rewritten = call(&server, &mut connection, rewrite_request.clone()).await;
    assert!(rewritten.get("error").is_none(), "{rewritten}");
    let child_id = rewritten["result"]["value"]["threadId"].as_str().unwrap();
    let replacement_turn_id = rewritten["result"]["value"]["turn"]["turnId"]
        .as_str()
        .unwrap();
    wait_for_latest_turn(&server, child_id, TurnStatus::Completed).await;

    let mut replay_request = rewrite_request.clone();
    replay_request["id"] = serde_json::json!(8);
    let replayed = call(&server, &mut connection, replay_request).await;
    assert!(replayed.get("error").is_none(), "{replayed}");
    assert_eq!(replayed["result"]["value"]["threadId"], child_id);
    assert_eq!(
        replayed["result"]["value"]["turn"]["turnId"],
        replacement_turn_id
    );
    assert_eq!(
        replayed["result"]["value"]["session"]["threads"]
            .as_array()
            .unwrap()
            .len(),
        3
    );

    let child = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(child_id).unwrap())
        .await
        .unwrap();
    assert_eq!(child.turns.len(), 2);
    assert_eq!(
        child.turns[0].turn_id.as_str(),
        first["result"]["value"]["turnId"]
    );
    assert_eq!(child.turns[1].turn_id.as_str(), replacement_turn_id);
    assert_eq!(
        child.turns[1].execution_approach(),
        ash_protocol::TaskExecution::Plan
    );
    assert_eq!(
        child
            .commands
            .iter()
            .filter(|command| {
                command.receipt.command_id.as_str() == "session-rewrite/start/rewrite-operation"
            })
            .count(),
        1
    );
    let conflict = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":9,"method":"session/request",
            "params":{
                "commandId":"rewrite-operation","sessionId":session_id,
                "request":{
                    "type":"rewriteThread",
                    "parentThreadId":root_id,
                    "beforeTurnId":second["result"]["value"]["turnId"],
                    "title":"rewritten",
                    "input":[{"type":"text","text":"different replacement"}]
                }
            }
        }),
    )
    .await;
    assert_eq!(conflict["error"]["message"], "CommandConflict");
    let mut changed_interpretation = rewrite_request;
    changed_interpretation["id"] = serde_json::json!(10);
    changed_interpretation["params"]["request"]["commandInterpretation"] =
        serde_json::json!("literal");
    let conflict = call(&server, &mut connection, changed_interpretation).await;
    assert_eq!(conflict["error"]["message"], "CommandConflict");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thread_read_returns_a_bounded_latest_history_window() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let root = create_thread(&server, &mut connection, 3, "root", session_id, 1).await;
    let thread_id = root["result"]["value"]["threadId"].as_str().unwrap();

    let first = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"turn-first","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"text","text":"first"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    let full_after_first = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/thread/read",
            "params":{"sessionId":session_id,"threadId":thread_id}
        }),
    )
    .await;
    let second = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"session/request",
            "params":{
                "commandId":"turn-second","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":full_after_first["result"]["thread"]["sequence"],"threadId":thread_id,"input":[{"type":"text","text":"second"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;

    let page = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7,"method":"session/thread/read",
            "params":{
                "sessionId":session_id,"threadId":thread_id,
                "history":{"type":"latest","turnLimit":1}
            }
        }),
    )
    .await;

    assert_eq!(
        page["result"]["thread"]["turns"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        page["result"]["thread"]["turns"][0]["turnId"],
        second["result"]["value"]["turnId"]
    );
    assert_eq!(page["result"]["history"]["hasOlderTurns"], true);
    assert_eq!(
        page["result"]["history"]["oldestTurnId"],
        second["result"]["value"]["turnId"]
    );
    assert_ne!(
        page["result"]["history"]["oldestTurnId"],
        first["result"]["value"]["turnId"]
    );

    let older_page = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7_1,"method":"session/thread/read",
            "params":{
                "sessionId":session_id,"threadId":thread_id,
                "history":{
                    "type":"before",
                    "turnId":second["result"]["value"]["turnId"],
                    "turnLimit":1
                }
            }
        }),
    )
    .await;
    assert_eq!(
        older_page["result"]["thread"]["turns"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        older_page["result"]["thread"]["turns"][0]["turnId"],
        first["result"]["value"]["turnId"]
    );
    assert_eq!(older_page["result"]["history"]["hasOlderTurns"], false);

    let subscription = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":8,"method":"session/thread/subscribe",
            "params":{
                "sessionId":session_id,"threadId":thread_id,"afterSequence":0,
                "history":{"type":"latest","turnLimit":1}
            }
        }),
    )
    .await;
    assert_eq!(
        subscription["result"]["thread"]["turns"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(
        subscription["result"]["updates"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(subscription["result"]["history"]["hasOlderTurns"], true);

    let invalid = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":9,"method":"session/thread/read",
            "params":{
                "sessionId":session_id,"threadId":thread_id,
                "history":{"type":"latest","turnLimit":0}
            }
        }),
    )
    .await;
    assert_eq!(invalid["error"]["message"], "InvalidParams");
}

#[derive(Default)]
struct CountingModel {
    calls: AtomicUsize,
}

#[derive(Default)]
struct SteeringModelState {
    requests: Vec<ModelRequest>,
    first_call_started: bool,
    release_first_call: bool,
}

#[derive(Default)]
struct AppServerSteeringModel {
    state: Mutex<SteeringModelState>,
    changed: Condvar,
}

impl AppServerSteeringModel {
    fn wait_for_first_call(&self) {
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut state = self.state.lock().unwrap();
        while !state.first_call_started {
            let remaining = deadline.saturating_duration_since(Instant::now());
            assert!(!remaining.is_zero(), "model invocation did not start");
            let (next, _) = self.changed.wait_timeout(state, remaining).unwrap();
            state = next;
        }
    }

    fn release_first_call(&self) {
        let mut state = self.state.lock().unwrap();
        state.release_first_call = true;
        self.changed.notify_all();
    }

    fn requests(&self) -> Vec<ModelRequest> {
        self.state.lock().unwrap().requests.clone()
    }
}

struct ReleaseSteeringModel(Arc<AppServerSteeringModel>);

impl Drop for ReleaseSteeringModel {
    fn drop(&mut self) {
        self.0.release_first_call();
    }
}

#[derive(Default)]
struct FailingSteerBackend {
    steers: AtomicUsize,
}

#[derive(Default)]
struct CountingStartBackend {
    starts: AtomicUsize,
}

#[async_trait::async_trait]
impl ash_core::TurnExecutionBackend for CountingStartBackend {
    async fn start(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        self.starts.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    async fn resume(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        Ok(())
    }
}

#[async_trait::async_trait]
impl ash_core::TurnExecutionBackend for FailingSteerBackend {
    async fn start(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        Ok(())
    }

    async fn resume(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        Ok(())
    }

    fn steer(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
        _: &CommandId,
        _: &[UserInput],
    ) -> Result<(), CoreError> {
        self.steers.fetch_add(1, Ordering::Relaxed);
        Err(CoreError::Execution("backend steer failed".into()))
    }
}

struct ShellTestTool;

impl ToolService for ShellTestTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![ToolDefinition {
            name: ash_protocol::ToolName::new("shell-command").unwrap(),
            description: "run a test shell command".into(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "program": {"type": "string"},
                    "arguments": {"type": "array"},
                    "working_directory": {"type": "string"}
                },
                "required": ["program", "arguments", "working_directory"]
            }),
            strict: true,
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
                    ActionDigest::from_canonical_bytes(call.arguments.to_string()),
                    ActionKind::LocalProcess(ProcessInvocationKind::Shell),
                    "run test shell command",
                    CapabilitySet::new([Capability::new(CapabilityKind::ProcessSpawn, "/bin/sh")]),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, "shell-command"),
                SandboxCompatibility::Supported(shell_test_sandbox()),
                ActionPolicyRevision::new("test-shell-v1"),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ash_core::ToolExecutionFacts,
        _: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        sink: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move {
            sink.emit(ToolOutputStream::Stdout, "shell output\n".into())?;
            Ok(ToolExecutionOutput::Success(
                serde_json::json!({
                    "exit_code": 0,
                    "stdout": "shell output\n",
                    "stderr": "",
                    "stdout_truncated": false,
                    "stderr_truncated": false,
                })
                .to_string(),
            ))
        })
    }
}

struct ShellTestPolicy;

impl ActionPolicyService for ShellTestPolicy {
    fn revision(&self) -> String {
        "test-policy-v1".into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        _: &'a ActionReviewRequest,
        _: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move { Ok(ExecutionDecision::RunSandboxed(shell_test_sandbox())) })
    }
}

fn shell_test_sandbox() -> SandboxPolicy {
    SandboxPolicy::new(FileSystemAccess::DirectoryWrite, NetworkAccess::Denied)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shell_turn_runs_without_a_model_and_publishes_typed_output() {
    let model = Arc::new(CountingModel::default());
    let terminal_root = tempfile::tempdir().unwrap();
    let server = server_with_model(model.clone())
        .await
        .with_terminal_root(dir_authorization(
            terminal_root.path(),
            DirPermission::ExecuteCommands,
        ))
        .unwrap()
        .with_tool_service(Arc::new(ShellTestTool), Arc::new(ShellTestPolicy));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":1}
        }),
    )
    .await;

    let response = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"session/request",
            "params":{
                "commandId":"shell-turn",
                "sessionId":session_id,
                "request":{"type":"startShellTurn","expectedSequence":1,"threadId":thread_id,"command":"printf shell output","workingDirectory":"."}
            }
        }),
    ).await;

    assert!(response["result"]["value"]["turnId"].is_string());
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    assert_eq!(model.calls.load(Ordering::Relaxed), 0);
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
        .await
        .unwrap();
    assert!(snapshot.items.iter().any(|item| {
        matches!(
            item,
            ash_protocol::ThreadItem::ToolCall {
                name,
                binding: Some(binding),
                ..
            } if name.as_str() == "shell-command" && binding.caller == ash_protocol::ToolCallCaller::Direct
        )
    }));
    assert!(snapshot.items.iter().any(|item| {
        matches!(
            item,
            ash_protocol::ThreadItem::ToolResult { text, is_error: false, .. }
                if text.contains("shell output")
        )
    }));
    assert!(
        server
            .drain_notifications(&mut connection)
            .iter()
            .any(|notification| notification.contains("\"toolOutputDelta\""))
    );
}

impl ModelService for CountingModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.calls.fetch_add(1, Ordering::Relaxed);
            let prompt = request
                .input
                .iter()
                .find_map(|item| match item {
                    InputItem::Message(message) => message.content.iter().find_map(|content| {
                        let ContentPart::Text(text) = content else {
                            return None;
                        };
                        Some(text.as_str())
                    }),
                    InputItem::ToolResult(_) | InputItem::Reasoning(_) => None,
                })
                .unwrap_or_default();
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(format!("answer: {prompt}"))],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

impl ModelService for AppServerSteeringModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let mut state = self.state.lock().unwrap();
            let call = state.requests.len();
            state.requests.push(request.clone());
            if call == 0 {
                state.first_call_started = true;
                self.changed.notify_all();
                while !state.release_first_call {
                    state = self.changed.wait(state).unwrap();
                }
            }
            drop(state);
            Ok(ModelResponse {
                output: vec![ResponseItem::Text(format!("response-{call}"))],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn completed_turn_replays_without_invoking_the_model_twice() {
    let model = Arc::new(CountingModel::default());
    let home = tempfile::tempdir().unwrap();
    let diagnostics = diagnostics::Diagnostics::default();
    let meter = diagnostics.metrics();
    let server = server_with_model(model.clone())
        .await
        .with_home(Arc::new(ash_home::AshHome::new(
            ash_utils_absolute_path::AbsolutePathBuf::from_absolute(home.path()).unwrap(),
        )))
        .with_telemetry(
            diagnostics.clone(),
            ash_otel::Telemetry::new(diagnostics),
            Arc::new(analytics::Analytics::default()),
        );
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let request = |id| {
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":id,
            "method":"session/request",
            "params":{
                "commandId":"turn",
                "sessionId":session_id,
                "request":{
                    "type":"startTurn",
                    "expectedSequence":1,
                    "threadId":thread_id,
                    "input":[{"type":"text","text":"hello"}]
                }
            }
        })
    };
    let first = call(&server, &mut connection, request(4)).await;
    let replayed = call(&server, &mut connection, request(5)).await;

    assert_eq!(
        first["result"]["value"]["turnId"],
        replayed["result"]["value"]["turnId"]
    );
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    assert_eq!(model.calls.load(Ordering::Relaxed), 1);
    assert!(
        !home.path().join("capabilities").exists(),
        "ordinary Agent turns must not install optional media or hosting packages"
    );
    // Committed state becomes visible before its asynchronous notification is published.
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        if server
            .drain_notifications(&mut connection)
            .iter()
            .any(|notification| {
                notification.contains("\"method\":\"session/thread/update\"")
                    && notification.contains("\"agentMessage\"")
            })
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "completed Turn notification was not delivered"
        );
        thread::sleep(Duration::from_millis(1));
    }

    // Turn completion is durable before the executor releases the runtime.
    let deadline = Instant::now() + Duration::from_secs(5);
    while !meter
        .snapshot()
        .iter()
        .any(|series| series.name == "ash.turn.critical_path.capture")
    {
        assert!(Instant::now() < deadline, "turn profile was not delivered");
        thread::sleep(Duration::from_millis(5));
    }
    let snapshot = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"diagnostics/read","params":{}}),
    )
    .await;
    let metrics = snapshot["result"]["metrics"]
        .as_array()
        .expect("diagnostics/read should return metric series");
    let series = |name: &str| {
        metrics
            .iter()
            .filter(|s| s["name"] == name)
            .collect::<Vec<_>>()
    };
    let milestones = series("ash.turn.first_assistant_text_ms");
    assert_eq!(milestones.len(), 1);
    assert_eq!(milestones[0]["count"], 1);
    assert_eq!(milestones[0]["tags"], serde_json::json!({}));
    assert!(series("ash.turn.first_direct_tool_start_ms").is_empty());
    let capture = series("ash.turn.critical_path.capture");
    assert_eq!(capture.len(), 1);
    assert_eq!(capture[0]["count"], 1);
    assert_eq!(
        capture[0]["tags"],
        serde_json::json!({"turn_kind":"coding", "outcome":"ok", "capture_status":"complete"})
    );
    assert_eq!(
        series("ash.turn.critical_path.sampling_requests")[0]["total"],
        1
    );
    let durations = series("ash.turn.critical_path.duration_ms");
    assert_eq!(durations.len(), 2);
    for checkpoint in ["first_assistant_text", "terminal"] {
        let elapsed = durations
            .iter()
            .find(|s| s["tags"]["checkpoint"] == checkpoint)
            .unwrap();
        assert_eq!(elapsed["count"], 1);
        if checkpoint == "first_assistant_text" {
            assert_eq!(elapsed["total"], milestones[0]["total"]);
        }
        let components = series("ash.turn.critical_path.component_ms")
            .into_iter()
            .filter(|s| s["tags"]["checkpoint"] == checkpoint)
            .collect::<Vec<_>>();
        assert_eq!(components.len(), 7);
        assert!(
            components
                .iter()
                .any(|s| s["tags"]["component"] == "tool_selection")
        );
        assert!(components.iter().all(|s| s["count"] == 1));
        assert!(
            components
                .iter()
                .any(|s| s["tags"]["component"] == "sampling")
        );
    }
}

#[derive(Default)]
struct RecordingModel {
    requests: Mutex<Vec<ModelRequest>>,
}

impl RecordingModel {
    fn requests(&self) -> Vec<ModelRequest> {
        self.requests.lock().unwrap().clone()
    }
}

struct EmptySkillConfig;

impl ash_skills_extension::SkillConfigSnapshotProvider for EmptySkillConfig {
    fn snapshot(&self) -> Result<ash_config::SkillsConfig, String> {
        Ok(ash_config::SkillsConfig::default())
    }
}

impl ModelService for RecordingModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            self.requests.lock().unwrap().push(request.clone());
            Ok(ModelResponse {
                output: vec![ResponseItem::Text("done".into())],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

fn model_request_contains_text(request: &ModelRequest, expected: &str) -> bool {
    request.input.iter().any(|item| {
        let InputItem::Message(message) = item else {
            return false;
        };
        message
            .content
            .iter()
            .any(|part| matches!(part, ContentPart::Text(text) if text == expected))
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn review_turn_freezes_review_rubric_and_renders_the_requested_target() {
    check_review_turn("review-fixture").await;
    check_review_turn("gpt-6-astra").await;
}

async fn check_review_turn(model_id: &str) {
    let model = Arc::new(RecordingModel::default());
    let profile = tempfile::tempdir().unwrap();
    let config_path = profile.path().join("config.toml");
    std::fs::write(
        &config_path,
        format!("[agent.codeReviewModel]\nprovider = 'openai'\nmodel = '{model_id}'\nreasoningEffort = 'high'\n"),
    )
    .unwrap();
    let config =
        ConfigStore::open_with_paths(profile.path().join("config.sqlite3"), &config_path).unwrap();
    let server = server_with_model(model.clone())
        .await
        .with_config_store(Arc::new(config))
        .with_skill_runtime(
            ash_skills_extension::BuiltInSkillSource::Root(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../skills/assets"),
            ),
            Arc::new(EmptySkillConfig),
            None,
        )
        .unwrap()
        .with_tool_service(Arc::new(ShellTestTool), Arc::new(ShellTestPolicy));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "review-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "review-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();

    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"review-turn","sessionId":session_id,
                "request":{
                    "type":"startReview","expectedSequence":1,"threadId":thread_id,
                    "target":{"type":"baseBranch","branch":"main"}
                }
            }
        }),
    )
    .await;

    assert!(started["result"]["value"]["turnId"].is_string());
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
        .await
        .unwrap();
    let turn = &snapshot.turns[0];
    let selected = model_ref(model_id);
    assert_eq!(turn.model.as_ref(), Some(&selected));
    assert_eq!(
        turn.reasoning_effort,
        Some(ash_protocol::ReasoningEffort::High)
    );
    let requests = model.requests();
    assert_eq!(requests.len(), 1, "Review Turn: {turn:?}");
    assert_eq!(
        requests[0]
            .reasoning
            .as_ref()
            .map(|reasoning| reasoning.effort),
        Some(ash_protocol::ReasoningEffort::High)
    );
    let rendered = requests[0].instructions.as_deref().unwrap();
    let mut expected = Vec::new();
    match ash_models_manager::ModelInstructionCatalog::built_in().resolve(Some(&selected)) {
        ash_protocol::ModelInstructionSelection::Generic { .. } => {
            expected.push(ash_prompts::AGENT_INSTRUCTIONS.freeze().as_text());
        }
        ash_protocol::ModelInstructionSelection::Specialized {
            instructions,
            messages,
            ..
        } => {
            let messages = messages.unwrap();
            assert!(!rendered.contains(messages.compact.unwrap().body.trim()));
            expected.push(instructions);
            expected.push(messages.review.unwrap());
        }
    }
    for asset in &expected {
        assert_eq!(rendered.matches(asset.body.trim()).count(), 1);
    }
    assert!(rendered.contains("overall_correctness"));
    assert!(model_request_contains_text(
        &requests[0],
        "Review the changes against base branch `main`. Determine the merge base with HEAD, then inspect the diff from that merge base."
    ));
    let instructions = turn.instructions.as_ref().unwrap();
    assert_eq!(turn.kind, ash_protocol::TurnKind::Review);
    assert_eq!(instructions.owner(), "agent-roles");
    assert_eq!(instructions.id(), "code-review");
    let roles = agent_roles::built_in_roles();
    let reviewer = roles.get("code-review").unwrap();
    assert_eq!(turn.activated_skills.len(), 1);
    assert_eq!(turn.activated_skills[0].id.name.as_str(), "code-review");
    assert_eq!(turn.execution_approach(), ash_protocol::TaskExecution::Ask);
    let allowed = turn
        .tool_profile
        .as_ref()
        .unwrap()
        .allowed_tools
        .as_ref()
        .unwrap();
    assert_eq!(
        allowed.iter().map(|tool| tool.as_str()).collect::<Vec<_>>(),
        ["shell-command"]
    );
    assert!(requests[0].input.iter().any(|item| {
        let InputItem::Message(message) = item else {
            return false;
        };
        message.content.iter().any(|part| {
            matches!(part, ContentPart::Text(text) if text.contains("<skill-instructions") && text.contains("Trace changed behavior"))
        })
    }));
    assert_eq!(instructions.revision(), reviewer.content_digest());
    assert!(
        requests[0]
            .instructions
            .as_deref()
            .unwrap()
            .contains(reviewer.role_instructions())
    );
    assert_eq!(instructions.shared(), expected);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn explicit_skill_flows_through_core_extension_lifecycle() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-extension-skill-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let skill_root = root.join("skill-creator");
    std::fs::create_dir_all(&skill_root).unwrap();
    std::fs::write(
        skill_root.join("SKILL.md"),
        "---\nname: skill-creator\ndescription: Create skills\n---\n\nExtension instructions.\n",
    )
    .unwrap();
    let model = Arc::new(RecordingModel::default());
    let server = server_with_model(model.clone())
        .await
        .with_skill_runtime(
            ash_skills_extension::BuiltInSkillSource::Root(root.clone()),
            Arc::new(EmptySkillConfig),
            None,
        )
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "skill-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "skill-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();

    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"skill-turn","sessionId":session_id,
                "request":{
                    "type":"startTurn","expectedSequence":1,"threadId":thread_id,
                    "input":[
                        {"type":"skill","skill":{
                            "id":{"source":"builtin:skill-source:ash-release","name":"skill-creator"},
                            "version":{"type":"followLatest"}
                        }},
                        {"type":"text","text":"create one"}
                    ]
                }
            }
        }),
    ).await;

    assert!(started["result"]["value"]["turnId"].is_string());
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
        .await
        .unwrap();
    assert_eq!(snapshot.turns[0].activated_skills.len(), 1);
    let requests = model.requests.lock().unwrap();
    assert!(
        requests[0]
            .tools
            .iter()
            .any(|tool| tool.name.as_str() == ash_skills_extension::SKILLS_READ_TOOL_NAME)
    );
    assert_eq!(
        requests[0]
            .tools
            .iter()
            .filter(|tool| tool.name.as_str() == ash_skills_extension::SKILLS_READ_TOOL_NAME)
            .count(),
        1
    );
    assert!(requests[0].input.iter().any(|item| {
        let InputItem::Message(message) = item else {
            return false;
        };
        message.content.iter().any(|part| {
            matches!(part, ContentPart::Text(text) if text.contains("<skill-instructions") && text.contains("Extension instructions."))
        })
    }));
    assert!(requests[0].input.iter().any(|item| {
        let InputItem::Message(message) = item else {
            return false;
        };
        message.content.iter().any(|part| {
            matches!(part, ContentPart::Text(text) if text.contains("<available-skills") && text.contains("name=\"skill-creator\""))
        })
    }));
    assert!(
        requests[0]
            .tools
            .iter()
            .any(|tool| tool.name.as_str() == ash_skills_extension::SKILLS_READ_TOOL_NAME)
    );
    drop(requests);
    drop(server);
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn create_instructions_skill_uses_normal_activation() {
    let home_root = tempfile::tempdir().unwrap();
    let home = Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(home_root.path()).unwrap(),
    ));
    let model = Arc::new(RecordingModel::default());
    let server = server_with_model(model.clone())
        .await
        .with_home(home)
        .with_skill_runtime(
            ash_skills_extension::BuiltInSkillSource::Root(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../skills/assets"),
            ),
            Arc::new(EmptySkillConfig),
            None,
        )
        .unwrap();
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(
        !initialized["result"]["slashCommands"]
            .as_array()
            .unwrap()
            .iter()
            .any(|command| command["name"] == "create-instructions")
    );
    let catalog = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":20,"method":"skills/list",
            "params":{"reload":"cached"}
        }),
    )
    .await;
    let skill = catalog["result"]["skills"]
        .as_array()
        .unwrap()
        .iter()
        .find(|skill| skill["id"]["name"] == "create-instructions")
        .unwrap();
    assert_eq!(skill["metadata"]["author"], "Ash");
    assert_eq!(skill["metadata"]["version"], "1.0.0");
    assert_eq!(skill["metadata"]["updated-at"], "2026-10-22");

    let session = create_session(&server, &mut connection, 2, "instructions-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(
        &server,
        &mut connection,
        3,
        "instructions-thread",
        session_id,
        1,
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();

    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"create-instructions-turn","sessionId":session_id,
                "request":{
                    "type":"startTurn","expectedSequence":1,"threadId":thread_id,
                    "input":[{"type":"skill","skill":{"id":{"source":"builtin:skill-source:ash-release","name":"create-instructions"},"version":{"type":"followLatest"}}},{"type":"text","text":"Create workspace Rust rules"}]
                }
            }
        }),
    ).await;

    assert!(
        started["result"]["value"]["turnId"].is_string(),
        "{started}"
    );
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
        .await
        .unwrap();
    assert_eq!(snapshot.turns[0].activated_skills.len(), 1);
    assert_eq!(
        snapshot.turns[0].activated_skills[0].id.name.as_str(),
        "create-instructions"
    );
    let requests = model.requests.lock().unwrap();
    assert!(requests[0].input.iter().any(|item| matches!(item, InputItem::Message(message) if message.content.iter().any(|part| matches!(part, ContentPart::Text(text) if text.contains("# Create instructions"))))));
    assert_ne!(
        snapshot.turns[0].instructions.as_ref().unwrap().id(),
        "instructions/create"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn init_command_freezes_ash_md_guidance_without_skill_activation() {
    let home_root = tempfile::tempdir().unwrap();
    let home = Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(home_root.path()).unwrap(),
    ));
    let model = Arc::new(RecordingModel::default());
    let server = server_with_model(model.clone()).await.with_home(home);
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "init-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "init-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();

    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"init-turn","sessionId":session_id,
                "request":{
                    "type":"startTurn","expectedSequence":1,"threadId":thread_id,
                    "input":[{"type":"text","text":"/init workspace"}]
                }
            }
        }),
    )
    .await;

    assert!(
        started["result"]["value"]["turnId"].is_string(),
        "{started}"
    );
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
        .await
        .unwrap();
    let instructions = snapshot.turns[0].instructions.as_ref().unwrap();
    assert_eq!(instructions.id(), "instructions/init");
    assert!(snapshot.turns[0].activated_skills.is_empty());
    let requests = model.requests.lock().unwrap();
    assert!(
        requests[0]
            .instructions
            .as_deref()
            .unwrap()
            .contains("Create or update `ASH.md`")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_request_routes_thread_mutations_and_freezes_turn_approval_mode() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();

    let thread = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"session/request",
            "params":{
                "commandId":"create-thread",
                "sessionId":session_id,
                "request":{"type":"createThread","title":"thread"}
            }
        }),
    )
    .await;
    assert_eq!(thread["result"]["type"], "thread");
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let turn = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"session/request",
            "params":{
                "commandId":"start-turn",
                "sessionId":session_id,
                "request":{
                    "type":"startTurn",
                    "threadId":thread_id,
                    "expectedSequence":1,
                    "approvalMode":"auto",
                    "input":[{"type":"text","text":"hello"}]
                }
            }
        }),
    )
    .await;
    assert_eq!(turn["result"]["type"], "turn");
    assert!(turn["result"]["value"]["turnId"].is_string());
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
        .await
        .unwrap();
    assert_eq!(
        snapshot.turns.last().unwrap().approval_mode,
        ash_protocol::ApprovalMode::Auto
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_request_steers_a_running_turn_retry_safely_and_replans() {
    let model = Arc::new(AppServerSteeringModel::default());
    let _release_on_drop = ReleaseSteeringModel(Arc::clone(&model));
    let selected = model_ref("steering");
    let mut info = ash_protocol::ModelInfo::new(selected.model.clone(), "Steering model");
    info.access = ash_protocol::ModelAccess::Subscription;
    let server = server_with_model(model.clone())
        .await
        .with_model_catalog(Arc::new(FixedModelCatalog {
            models: vec![
                ash_app_server_protocol::protocol::model::ModelCatalogEntry::from_info(
                    selected.clone(),
                    &info,
                ),
            ],
            default: selected,
        }));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "steer-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "steer-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"start-steered-turn",
                "sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"text","text":"initial"}]}
            }
        }),
    ).await;
    let turn_id = started["result"]["value"]["turnId"].as_str().unwrap();
    let start_sequence = started["result"]["value"]["sequence"].as_u64().unwrap();
    model.wait_for_first_call();

    let blocked = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":40,"method":"session/request",
            "params":{
                "commandId":"steer-subscription-image",
                "sessionId":session_id,
                "request":{
                    "type":"steerTurn",
                    "expectedSequence":start_sequence,
                    "threadId":thread_id,
                    "turnId":turn_id,
                    "input":[{"type":"image","url":"https://example.test/image.png"}]
                }
            }
        }),
    )
    .await;
    assert_eq!(blocked["error"]["message"], "CoreOperationFailed");

    let source = create_session(&server, &mut connection, 41, "steer-reference-source").await;
    let source_id = &source["result"]["session"]["sessionId"];
    assert!(source_id.is_string(), "{source}");
    let steer_request = |id| {
        serde_json::json!({
            "jsonrpc":"2.0","id":id,"method":"session/request",
            "params":{
                "commandId":"steer-running-turn",
                "sessionId":session_id,
                "request":{
                    "type":"steerTurn",
                    "expectedSequence":start_sequence,
                    "threadId":thread_id,
                    "turnId":turn_id,
                    "input":[
                        {"type":"text","text":"focus on the failing test"},
                        {"type":"chatReference","name":"Source","sessionId":source_id,"threadId":source_id}
                    ]
                }
            }
        })
    };
    let steered = call(&server, &mut connection, steer_request(5)).await;
    assert_eq!(steered["result"]["type"], "turnSteer");
    assert_eq!(steered["result"]["value"]["turnId"], turn_id);
    assert_eq!(
        steered["result"]["value"]["sequence"].as_u64().unwrap(),
        start_sequence + 4
    );

    let deleted = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":42,"method":"session/request","params":{
                "commandId":"delete-steer-source","sessionId":source_id,"request":{"type":"delete"}
            }
        }),
    )
    .await;
    assert_eq!(deleted["result"]["type"], "deleted", "{deleted}");
    let replayed = call(&server, &mut connection, steer_request(6)).await;
    assert_eq!(replayed["result"], steered["result"]);
    let conflict = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7,"method":"session/request",
            "params":{
                "commandId":"steer-running-turn",
                "sessionId":session_id,
                "request":{
                    "type":"steerTurn",
                    "expectedSequence":start_sequence,
                    "threadId":thread_id,
                    "turnId":turn_id,
                    "input":[
                        {"type":"text","text":"different payload"},
                        {"type":"chatReference","name":"Source","sessionId":source_id,"threadId":source_id}
                    ]
                }
            }
        }),
    ).await;
    assert_eq!(conflict["error"]["message"], "CommandConflict");

    let protocol_thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let snapshot = server
        .threads()
        .read_thread(&protocol_thread_id)
        .await
        .unwrap();
    assert_eq!(
        snapshot
            .items
            .iter()
            .filter(|item| matches!(
                item,
                ash_protocol::ThreadItem::UserMessage { text, .. }
                    if text == "focus on the failing test"
            ))
            .count(),
        1
    );

    model.release_first_call();
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    let requests = model.requests();
    assert_eq!(requests.len(), 2);
    assert!(requests[1].input.iter().any(|item| {
        matches!(item, InputItem::Message(message) if message.content.iter().any(
            |part| matches!(part, ContentPart::Text(text) if text == "focus on the failing test")
        ))
    }));
    let snapshot = server
        .threads()
        .read_thread(&protocol_thread_id)
        .await
        .unwrap();
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ash_protocol::ThreadItem::AgentMessage { text, .. } if text == "response-1"
    )));
    assert!(!snapshot.items.iter().any(|item| matches!(
        item,
        ash_protocol::ThreadItem::AgentMessage { text, .. } if text == "response-0"
    )));
}

#[derive(Default)]
struct FailingStartBackend {
    starts: AtomicUsize,
}

#[async_trait::async_trait]
impl ash_core::TurnExecutionBackend for FailingStartBackend {
    async fn start(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        self.starts.fetch_add(1, Ordering::Relaxed);
        Err(CoreError::Execution("backend start failed".into()))
    }

    async fn resume(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        panic!("a failed start must not resume")
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_backend_start_publishes_terminal_state_and_does_not_repeat_on_rpc_retry() {
    let backend = Arc::new(FailingStartBackend::default());
    let server = server().await.with_turn_backend(backend.clone());
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "failed-start-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(
        &server,
        &mut connection,
        3,
        "failed-start-thread",
        session_id,
        1,
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":1}
        }),
    )
    .await;
    server.drain_notifications(&mut connection);
    let request = |id| {
        serde_json::json!({
            "jsonrpc":"2.0", "id":id, "method":"session/request",
            "params":{
                "commandId":"failed-start", "sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"text","text":"hello"}]}
            }
        })
    };
    assert_eq!(
        call(&server, &mut connection, request(5)).await["error"]["message"],
        "CoreOperationFailed"
    );
    assert_eq!(
        call(&server, &mut connection, request(6)).await["error"]["message"],
        "CoreOperationFailed"
    );
    assert_eq!(backend.starts.load(Ordering::Relaxed), 1);
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":7, "method":"session/thread/read",
            "params":{"sessionId":session_id,"threadId":thread_id}
        }),
    )
    .await;
    assert_eq!(
        read["result"]["thread"]["turns"][0]["status"], "failed",
        "{read}"
    );
    assert!(
        server
            .drain_notifications(&mut connection)
            .iter()
            .any(|notification| {
                notification.contains("\"method\":\"session/thread/update\"")
                    && notification.contains("\"turnFailed\"")
            })
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn failed_backend_steer_is_not_replayed_across_rpc_retry() {
    let backend = Arc::new(FailingSteerBackend::default());
    let server = server().await.with_turn_backend(backend.clone());
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "failed-steer-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(
        &server,
        &mut connection,
        3,
        "failed-steer-thread",
        session_id,
        1,
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"start-failed-steer-turn",
                "sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"text","text":"initial"}]}
            }
        }),
    ).await;
    let turn_id = started["result"]["value"]["turnId"].as_str().unwrap();
    let sequence = started["result"]["value"]["sequence"].as_u64().unwrap();
    let request = |id| {
        serde_json::json!({
            "jsonrpc":"2.0","id":id,"method":"session/request",
            "params":{
                "commandId":"failed-backend-steer",
                "sessionId":session_id,
                "request":{
                    "type":"steerTurn",
                    "expectedSequence":sequence,
                    "threadId":thread_id,
                    "turnId":turn_id,
                    "input":[{"type":"text","text":"updated direction"}]
                }
            }
        })
    };

    let failed = call(&server, &mut connection, request(5)).await;
    let replayed = call(&server, &mut connection, request(6)).await;

    assert_eq!(failed["error"]["message"], "CoreOperationFailed");
    assert_eq!(replayed["error"]["message"], "CoreOperationFailed");
    assert_eq!(backend.steers.load(Ordering::Relaxed), 1);
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
        .await
        .unwrap();
    assert_eq!(snapshot.turns[0].status, TurnStatus::Failed);
    assert!(
        !snapshot
            .steer_deliveries
            .contains_key(&CommandId::new("failed-backend-steer").unwrap())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn session_read_returns_the_same_agent_tree_as_subscription_without_subscribing() {
    let server = server().await;
    let mut writer = server.connection();
    let mut reader = server.connection();
    initialize(&server, &mut writer).await;
    initialize(&server, &mut reader).await;
    let created = create_session(&server, &mut writer, 2, "details-session").await;
    let id = created["result"]["session"]["sessionId"].as_str().unwrap();
    let read = call(
        &server,
        &mut reader,
        serde_json::json!({
            "jsonrpc":"2.0", "id":3, "method":"session/read", "params":{"sessionId":id}
        }),
    )
    .await;
    assert_eq!(read["result"]["agentTree"]["roots"][0]["threadId"], id);
    assert_eq!(
        read["result"]["agentTree"]["roots"][0]["executionStatus"],
        "idle"
    );
    let subscribed = call(
        &server,
        &mut writer,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"session/subscribe", "params":{"sessionId":id}
        }),
    )
    .await;
    assert_eq!(
        read["result"]["agentTree"],
        subscribed["result"]["agentTree"]
    );
    let fork = call(
        &server,
        &mut writer,
        serde_json::json!({
            "jsonrpc":"2.0", "id":5, "method":"session/request", "params":{
                "commandId":"details-fork", "sessionId":id,
                "request":{"type":"forkThread", "parentThreadId":id, "title":"Alternative"}
            }
        }),
    )
    .await;
    assert!(fork.get("error").is_none(), "{fork}");
    assert!(server.drain_notifications(&mut reader).is_empty());
    let read = call(
        &server,
        &mut reader,
        serde_json::json!({
            "jsonrpc":"2.0", "id":6, "method":"session/read", "params":{"sessionId":id}
        }),
    )
    .await;
    assert_eq!(
        read["result"]["agentTree"]["roots"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(
        read["result"]["agentTree"]["roots"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["forkedFromId"] == id)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn archive_thread_preserves_the_main_chat_and_notifies_other_connections() {
    let profile = tempfile::tempdir().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let open = async || directory_test_server(profile.path(), directory.path()).await;
    let server = open().await;
    let mut writer = server.connection();
    initialize(&server, &mut writer).await;
    let session = create_session(&server, &mut writer, 2, "archive-one").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let child = create_thread(&server, &mut writer, 3, "child", session_id, 1).await;
    let thread_id = child["result"]["value"]["threadId"].as_str().unwrap();
    let other = create_session(&server, &mut writer, 4, "other-session").await;
    let other_id = other["result"]["session"]["sessionId"].as_str().unwrap();
    let child_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let started = start_turn_waiting_for_input(&server, &child_id).await;
    let request = |id: u64, session: &str, target: &str| {
        serde_json::json!({
            "jsonrpc":"2.0", "id":id, "method":"session/request",
            "params":{"commandId":format!("archive-{id}"),"sessionId":session,
                "request":{"type":"archiveThread","threadId":target}}
        })
    };
    for invalid in [
        request(5, session_id, session_id),
        request(6, other_id, thread_id),
    ] {
        let result = call(&server, &mut writer, invalid).await;
        assert!(result.get("error").is_some(), "{result}");
    }

    let mut observer = server.connection();
    initialize(&server, &mut observer).await;
    let subscribed = call(
        &server,
        &mut observer,
        serde_json::json!({
            "jsonrpc":"2.0", "id":2, "method":"session/subscribe", "params":{"sessionId":session_id}
        }),
    )
    .await;
    assert!(subscribed.get("error").is_none(), "{subscribed}");
    server.drain_notifications(&mut observer);
    let archived = call(&server, &mut writer, request(7, session_id, thread_id)).await;
    let current = &archived["result"]["value"]["session"];
    assert_eq!(current["status"], "active", "{archived}");
    let threads = current["threads"].as_array().unwrap();
    assert_eq!(threads.len(), 2);
    for thread in threads {
        assert_eq!(
            thread["status"],
            if thread["threadId"] == session_id {
                "active"
            } else {
                "archived"
            }
        );
    }
    let notifications = server
        .drain_notifications(&mut observer)
        .into_iter()
        .map(|message| serde_json::from_str::<serde_json::Value>(&message).unwrap())
        .collect::<Vec<_>>();
    assert!(notifications.iter().any(|value| {
        value["method"] == "session/changed" && value["params"]["sessionId"] == session_id
    }));
    let updates = notifications
        .iter()
        .filter(|value| {
            value["method"] == "session/thread/update" && value["params"]["threadId"] == thread_id
        })
        .filter_map(|value| value["params"]["update"]["event"]["type"].as_str())
        .collect::<Vec<_>>();
    assert_eq!(
        updates,
        [
            "interactionCancelled",
            "turnCancelling",
            "turnInterrupted",
            "threadArchived"
        ]
    );
    server.close_connection(observer).await;
    server.close_connection(writer).await;
    drop(server);

    let reopened = open().await;
    let child = reopened.threads().read_thread(&child_id).await.unwrap();
    assert_eq!(child.status, ash_protocol::ThreadStatus::Archived);
    assert_eq!(child.turns[0].turn_id, started.turn_id);
    assert_eq!(child.turns[0].status, TurnStatus::Interrupted);
    assert!(child.turns[0].pending_interaction.is_none());
    let main_id = ash_protocol::ThreadId::new(session_id).unwrap();
    let main = reopened.threads().read_thread(&main_id).await.unwrap();
    assert_eq!(main.status, ash_protocol::ThreadStatus::Active);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn updates_are_broadcast_to_other_subscribed_connections() {
    let server = server().await;
    let mut writer = server.connection();
    initialize(&server, &mut writer).await;
    let session = create_session(&server, &mut writer, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut writer, 3, "thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();

    let mut observer = server.connection();
    initialize(&server, &mut observer).await;
    let session_subscription = call(
        &server,
        &mut observer,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"session/subscribe",
            "params":{"sessionId":session_id,"afterSequence":3}
        }),
    )
    .await;
    // session/create already started a root. The additional thread can occur in either position.
    let result = &session_subscription["result"];
    assert!(
        result["threadProjections"]
            .as_array()
            .unwrap()
            .iter()
            .any(|projection| projection["thread"]["threadId"] == thread_id)
    );
    assert!(
        result["agentTree"]["roots"]
            .as_array()
            .unwrap()
            .iter()
            .any(|root| root["threadId"] == thread_id)
    );
    call(
        &server,
        &mut writer,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{
                "commandId":"fork",
                "sessionId":session_id,
                "request":{"type":"forkThread","parentThreadId":thread_id,"title":"branch"}
            }
        }),
    )
    .await;
    call(
        &server,
        &mut writer,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/request",
            "params":{
                "commandId":"turn",
                "sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"text","text":"hello"}]}
            }
        }),
    ).await;
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;

    // A completed turn can be visible just before its final notification is published.
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut changed = false;
    let mut message = false;
    let mut delta = false;
    loop {
        for payload in server.drain_notifications(&mut observer) {
            let notification: serde_json::Value = serde_json::from_str(&payload).unwrap();
            let params = &notification["params"];
            changed |= notification["method"] == "session/changed";
            if notification["method"] == "session/thread/update" && params["threadId"] == thread_id
            {
                let update = &params["update"];
                message |= update["event"]["item"]["type"] == "agentMessage";
                delta |= update["type"] == "itemDelta" && !params["streamCursor"].is_null();
            }
        }
        if changed && message && delta {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "missing broadcast for {thread_id}: changed={changed}, message={message}, delta={delta}"
        );
        thread::sleep(Duration::from_millis(1));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn subscribe_returns_durable_gap_for_reconnect() {
    let server = server().await;
    let mut first_connection = server.connection();
    initialize(&server, &mut first_connection).await;
    let session = create_session(&server, &mut first_connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut first_connection, 3, "thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();

    let mut reconnected = server.connection();
    initialize(&server, &mut reconnected).await;
    let replay = call(
        &server,
        &mut reconnected,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
        }),
    )
    .await;
    assert_eq!(replay["result"]["updates"][0]["durableSequence"], 1);
    assert_eq!(
        replay["result"]["updates"][0]["update"]["type"],
        "committed"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resources_remain_connection_owned_and_chunked() {
    let server = server().await;
    let mut owner = server.connection();
    let mut other = server.connection();
    initialize(&server, &mut owner).await;
    initialize(&server, &mut other).await;
    let resource_id = server
        .create_resource(&owner, "text/plain".into(), b"hello".to_vec())
        .unwrap();
    let owner_read = call(
        &server,
        &mut owner,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"resource/read",
            "params":{"resourceId":resource_id,"offset":0,"maxBytes":3}
        }),
    )
    .await;
    assert_eq!(owner_read["result"]["decodedLength"], 3);
    let denied = call(
        &server,
        &mut other,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"resource/read",
            "params":{"resourceId":resource_id,"offset":0,"maxBytes":3}
        }),
    )
    .await;
    assert_eq!(denied["error"]["message"], "ResourceNotOwner");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gui_config_updates_round_trip_without_backend_field_interpretation() {
    let path = std::env::temp_dir().join(format!(
        "ash-app-server-gui-config-{}.sqlite3",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let server = server()
        .await
        .with_config_store(Arc::new(ConfigStore::open(&path).unwrap()));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let updated = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"config/update",
            "params":{
                "commandId":"configure-gui","expectedRevision":0,
                "gui":{
                    "theme":"ash-dark",
                    "interfaceFontFamily":"Inter",
                    "interfaceFontSize":15,
                    "editorFontFamily":"JetBrains Mono",
                    "editorFontSize":15,
                    "editorLineHeight":24
                }
            }
        }),
    )
    .await;
    assert_eq!(updated["result"]["revision"], 1);
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(
        read["result"]["gui"],
        serde_json::json!({
            "theme":"ash-dark",
            "interfaceFontFamily":"Inter",
            "interfaceFontSize":15,
            "editorFontFamily":"JetBrains Mono",
            "editorFontSize":15,
            "editorLineHeight":24
        })
    );

    let reset = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"config/update",
            "params":{
                "commandId":"reset-gui","expectedRevision":1,
                "gui":null
            }
        }),
    )
    .await;
    assert_eq!(reset["result"]["revision"], 2);
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["gui"], serde_json::json!({}));

    drop(connection);
    drop(server);
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(path.with_extension("toml"));
    let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    let _ = std::fs::remove_file(format!("{}-wal", path.display()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn config_updates_use_typed_command_ids() {
    let path = std::env::temp_dir().join(format!(
        "ash-app-server-config-{}.sqlite3",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let server = server()
        .await
        .with_config_store(Arc::new(ConfigStore::open(&path).unwrap()));
    let mut connection = server.connection();
    let mut observer = server.connection();
    initialize(&server, &mut connection).await;
    initialize(&server, &mut observer).await;
    let updated = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"config/update",
            "params":{
                "commandId":"config-noop","expectedRevision":0,
                "approvalReviewModel":{"type":"automatic"}
            }
        }),
    )
    .await;
    assert_eq!(updated["result"]["revision"], 0);
    assert_eq!(updated["result"]["generation"], 0);
    assert_eq!(updated["result"]["disposition"], "updated");
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["revision"], 0);
    assert_eq!(
        read["result"]["approvalReviewModel"],
        serde_json::json!({"type":"automatic"})
    );
    assert_eq!(read["result"]["gui"], serde_json::json!({}));
    let mcp = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"mcp/server/upsert",
            "params":{
                "commandId":"github-mcp","expectedRevision":0,
                "server":{
                    "id":"user:mcp:github",
                    "displayName":"GitHub",
                    "transport":{"type":"streamableHttp","url":"https://mcp.github.example"},
                    "credential":{"type":"reference","credentialRef":"user:credential:github"},
                    "enablement":"disabled"
                }
            }
        }),
    )
    .await;
    assert_eq!(mcp["result"]["revision"], 1);
    let mcp_status = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":40,"method":"mcp/server/status","params":{}
        }),
    )
    .await;
    assert_eq!(mcp_status["result"]["catalogGeneration"], 1);
    assert_eq!(mcp_status["result"]["servers"][0]["id"], "user:mcp:github");
    assert_eq!(
        mcp_status["result"]["servers"][0]["state"]["status"],
        "disabled"
    );
    let skill = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"skill/source/add",
            "params":{
                "commandId":"personal-skills","expectedRevision":1,
                "source":{
                    "id":"user:skill-source:personal",
                    "rootReference":"user:skill-root:personal",
                    "enablement":"disabled"
                }
            }
        }),
    )
    .await;
    assert_eq!(skill["result"]["revision"], 2);
    let enabled = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"mcp/server/enablement/set",
            "params":{
                "commandId":"enable-github-mcp","expectedRevision":2,
                "serverId":"user:mcp:github","enablement":"enabled"
            }
        }),
    )
    .await;
    assert_eq!(enabled["result"]["revision"], 3);
    let stale = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7,"method":"skill/source/enablement/set",
            "params":{
                "commandId":"stale-skill","expectedRevision":2,
                "sourceId":"user:skill-source:personal","enablement":"enabled"
            }
        }),
    )
    .await;
    assert_eq!(stale["error"]["message"], "ConfigRevisionConflict");
    let plugin = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":8,"method":"plugin/request/upsert",
            "params":{
                "commandId":"request-review-plugin","expectedRevision":3,
                "request":{
                    "pluginId":"acme/code-review",
                    "version":"1.2.3",
                    "enablement":"disabled"
                }
            }
        }),
    )
    .await;
    assert_eq!(plugin["result"]["revision"], 4);
    let hook = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":9,"method":"hook/upsert",
            "params":{
                "commandId":"add-review-hook","expectedRevision":4,
                "hook":{
                    "id":"user:hook:review",
                    "event":"beforeTool",
                    "matcher":{"toolNames":["shell_command"]},
                    "action":{"type":"process","program":"review-hook","args":["--check"]},
                    "enablement":"disabled"
                }
            }
        }),
    )
    .await;
    assert_eq!(hook["result"]["revision"], 5);
    let plugin_enabled = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":10,"method":"plugin/request/enablement/set",
            "params":{
                "commandId":"enable-review-plugin","expectedRevision":5,
                "pluginId":"acme/code-review","enablement":"enabled"
            }
        }),
    )
    .await;
    assert_eq!(plugin_enabled["result"]["revision"], 6);
    let hook_enabled = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":11,"method":"hook/enablement/set",
            "params":{
                "commandId":"enable-review-hook","expectedRevision":6,
                "hookId":"user:hook:review","enablement":"enabled"
            }
        }),
    )
    .await;
    assert_eq!(hook_enabled["result"]["revision"], 7);
    let executable = std::env::temp_dir()
        .join("rust-analyzer")
        .to_string_lossy()
        .into_owned();
    let language_server = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":12,"method":"languageServer/configure",
            "params":{
                "commandId":"configure-rust-analyzer","expectedRevision":7,
                "serverId":"rust-analyzer",
                "config":{"mode":"enabled","executable":executable}
            }
        }),
    )
    .await;
    assert_eq!(language_server["result"]["revision"], 8);
    let configured = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":13,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(configured["result"]["revision"], 8);
    assert_eq!(
        configured["result"]["mcpServers"]["user:mcp:github"]["enablement"],
        "enabled"
    );
    assert_eq!(
        configured["result"]["skillSources"]["user:skill-source:personal"]["rootReference"],
        "user:skill-root:personal"
    );
    assert_eq!(
        configured["result"]["pluginRequests"]["acme/code-review"]["enablement"],
        "enabled"
    );
    assert_eq!(
        configured["result"]["hooks"]["user:hook:review"]["action"]["program"],
        "review-hook"
    );
    assert_eq!(
        configured["result"]["languageServers"]["rust-analyzer"]["mode"],
        "enabled"
    );
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let observed = server
            .drain_notifications(&mut observer)
            .into_iter()
            .map(|notification| serde_json::from_str::<serde_json::Value>(&notification).unwrap())
            .any(|notification| {
                notification["method"] == "config/changed"
                    && notification["params"]["revision"] == 8
                    && notification["params"]["generation"] == 8
            });
        if observed {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "config watcher did not publish the committed generation"
        );
        thread::sleep(Duration::from_millis(10));
    }
    drop(observer);
    drop(connection);
    drop(server);
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    let _ = std::fs::remove_file(format!("{}-wal", path.display()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn config_update_persists_and_reads_the_tui_section() {
    let path = std::env::temp_dir().join(format!(
        "ash-app-server-tui-theme-{}.sqlite3",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let server = server()
        .await
        .with_config_store(Arc::new(ConfigStore::open(&path).unwrap()));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let updated = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"config/update",
            "params":{
                "commandId":"select-tui-theme",
                "expectedRevision":0,
                "tui":{"theme":"ash-code-light"}
            }
        }),
    )
    .await;
    assert_eq!(updated["result"]["revision"], 1);

    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["tui"]["theme"], "ash-code-light");
    let document = std::fs::read_to_string(path.with_extension("toml")).unwrap();
    assert!(document.contains("[tui]\n"));
    assert!(document.contains("theme = \"ash-code-light\""));

    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(path.with_extension("toml"));
    let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    let _ = std::fs::remove_file(format!("{}-wal", path.display()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn exec_policy_rule_rpc_round_trips_typed_user_rules() {
    let path = std::env::temp_dir().join(format!(
        "ash-app-server-exec-policy-{}.sqlite3",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let server = server()
        .await
        .with_config_store(Arc::new(ConfigStore::open(&path).unwrap()));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let upserted = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"execPolicy/rule/upsert",
            "params":{
                "commandId":"allow-git-read","expectedRevision":0,
                "rule":{
                    "id":"allow-git-read",
                    "selector":{
                        "type":"commandPrefix",
                        "pattern":[
                            {"type":"literal","value":"git"},
                            {"type":"oneOf","value":["status","diff","status"]}
                        ]
                    },
                    "effect":{"type":"allowUnsandboxed"},
                    "justification":"explicit user rule"
                }
            }
        }),
    )
    .await;
    assert_eq!(upserted["result"]["revision"], 1);

    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(
        read["result"]["execPolicyRules"],
        serde_json::json!([{
            "id":"allow-git-read",
            "selector":{
                "type":"commandPrefix",
                "pattern":[
                    {"type":"literal","value":"git"},
                    {"type":"oneOf","value":["diff","status"]}
                ]
            },
            "effect":{"type":"allowUnsandboxed"},
            "justification":"explicit user rule"
        }])
    );

    let removed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"execPolicy/rule/remove",
            "params":{
                "commandId":"remove-git-read","expectedRevision":1,
                "ruleId":"allow-git-read"
            }
        }),
    )
    .await;
    assert_eq!(removed["result"]["revision"], 2);
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["execPolicyRules"], serde_json::json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mcp_runtime_intent_rpc_does_not_mutate_config_revision() {
    let path = std::env::temp_dir().join(format!(
        "ash-app-server-mcp-intent-{}.sqlite3",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let server = server()
        .await
        .with_config_store(Arc::new(ConfigStore::open(&path).unwrap()))
        .with_local_environment_host(None, crate::server::DirGrantPolicy::InspectOnly)
        .await
        .unwrap();
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":1,"method":"initialize",
            "params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert!(
        initialized["result"]["capabilities"]["sessions"]
            .as_bool()
            .unwrap()
    );

    let created = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"mcp/server/upsert",
            "params":{
                "commandId":"intent-server","expectedRevision":0,
                "server":{
                    "id":"user:mcp:intent",
                    "displayName":"Intent",
                    "transport":{"type":"streamableHttp","url":"https://mcp.example.test"},
                    "credential":{"type":"unauthenticated"},
                    "enablement":"disabled"
                }
            }
        }),
    )
    .await;
    assert_eq!(created["result"]["revision"], 1);
    let connected = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"mcp/server/connect",
            "params":{"serverId":"user:mcp:intent"}
        }),
    )
    .await;
    assert_eq!(
        connected["result"],
        serde_json::json!({
            "serverId":"user:mcp:intent","intent":"connect"
        })
    );
    let disconnected = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"mcp/server/disconnect",
            "params":{"serverId":"user:mcp:intent"}
        }),
    )
    .await;
    assert_eq!(
        disconnected["result"],
        serde_json::json!({
            "serverId":"user:mcp:intent","intent":"disconnect"
        })
    );
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["revision"], 1);
    assert_eq!(
        read["result"]["mcpServers"]["user:mcp:intent"]["enablement"],
        "disabled"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tool_search_configure_rejects_an_unavailable_embedding_before_commit() {
    let path = std::env::temp_dir().join(format!(
        "ash-app-server-tool-search-config-{}.sqlite3",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let server = server()
        .await
        .with_config_store(Arc::new(ConfigStore::open(&path).unwrap()));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let rejected = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"toolSearch/configure",
            "params":{
                "commandId":"enable-tool-search","expectedRevision":0,
                "mode":"hybridEmbedding",
                "embeddingModel":{"provider":"ollama","model":"nomic-embed-text"}
            }
        }),
    )
    .await;
    assert_eq!(rejected["error"]["message"], "ToolSearchUnavailable");

    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["revision"], 0);
    assert_eq!(read["result"]["toolSearch"]["mode"], "lexical");
    assert_eq!(
        read["result"]["toolSearch"]["embeddingStatus"]["type"],
        "disabled"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn provider_context_budget_metadata_round_trips_through_the_rpc() {
    let path = std::env::temp_dir().join(format!(
        "ash-app-server-model-context-{}.sqlite3",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let server = server()
        .await
        .with_config_store(Arc::new(ConfigStore::open(&path).unwrap()));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let configured = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"provider/configure",
            "params":{
                "commandId":"configure-openai-context","expectedRevision":0,
                "config":{
                    "provider":"openai","connection":"openai",
                    "modelContext":{
                        "gpt-5.6":{
                            "contextWindow":200000,
                            "autoCompactTokenLimit":150000
                        }
                    }
                }
            }
        }),
    )
    .await;
    assert_eq!(configured["result"]["revision"], 1);

    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(
        read["result"]["connections"]["openai"]["modelContext"]["gpt-5.6"],
        serde_json::json!({
            "contextWindow": 200000,
            "autoCompactTokenLimit": 150000
        })
    );

    drop(connection);
    drop(server);
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_file(path.with_extension("toml"));
    let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    let _ = std::fs::remove_file(format!("{}-wal", path.display()));
}

async fn wait_for_offered_approval(
    server: &AppServer,
    connection: &mut ConnectionState,
    thread_id: &ash_protocol::ThreadId,
) -> ash_core::ThreadSnapshot {
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut offered = std::collections::HashSet::new();
    loop {
        for notice in server.drain_notifications(connection) {
            let notice: serde_json::Value = serde_json::from_str(&notice).unwrap();
            if notice["method"] == "agent/request"
                && let Some(request_id) = notice["params"]["interaction"]["requestId"].as_str()
            {
                offered.insert(request_id.to_owned());
            }
        }
        let snapshot = server.threads().read_thread(thread_id).await.unwrap();
        let turn = snapshot.turns.last().unwrap();
        // The durable snapshot can precede the connection's ownership offer.
        if turn.status == TurnStatus::WaitingForApproval
            && let Some(pending) = &turn.pending_interaction
            && offered.contains(pending.request_id.as_str())
        {
            return snapshot;
        }
        assert!(
            Instant::now() < deadline,
            "Turn did not offer approval: {:?} {:?}",
            turn.status,
            snapshot.items
        );
        thread::sleep(Duration::from_millis(1));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn protected_file_approval_is_reused_by_the_running_app_server() {
    struct FileModel(AtomicUsize);
    impl ModelService for FileModel {
        fn execute_async<'a>(
            &'a self,
            _: core_api::ModelSelection<'a>,
            _: &'a ash_protocol::ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                let step = self.0.fetch_add(1, Ordering::SeqCst);
                let (name, arguments) = match step {
                    0 => (
                        "write_file",
                        serde_json::json!({"path":".vscode/tasks.json","content":"{}\n"}),
                    ),
                    1 => (
                        "apply_patch",
                        serde_json::json!({"patch":"*** Begin Patch\n*** Update File: .vscode/tasks.json\n@@\n-{}\n+{\"version\":\"2.0.0\"}\n*** End Patch"}),
                    ),
                    2 => (
                        "write_file",
                        serde_json::json!({"path":".vscode/launch.json","content":"{}\n"}),
                    ),
                    _ => panic!("the second file should be awaiting approval"),
                };
                Ok(ash_protocol::ModelResponse {
                    output: vec![ash_protocol::ResponseItem::ToolCall(
                        ash_protocol::ToolCall {
                            id: ash_protocol::ToolCallId::new(format!("protected-write-{step}"))
                                .unwrap(),
                            name: ash_protocol::ToolName::new(name).unwrap(),
                            arguments,
                        },
                    )],
                    usage: None,
                    billing: None,
                    stop_reason: ash_protocol::StopReason::Completed,
                })
            })
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    std::fs::create_dir(workspace.path().join(".vscode")).unwrap();
    let server = directory_test_server_with_model(
        profile.path(),
        workspace.path(),
        Arc::new(FileModel(AtomicUsize::new(0))),
    )
    .await;
    let mut connection = server.connection();
    initialize_test_connection(
        &server,
        &mut connection,
        serde_json::json!({
            "agentInteractions":{"version":1,"kinds":["approval"]}
        }),
    )
    .await;
    let session = create_session(&server, &mut connection, 2, "protected-files").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(
        &server,
        &mut connection,
        3,
        "protected-thread",
        session_id,
        1,
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let subscribed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
        }),
    )
    .await;
    assert!(subscribed["result"].is_object(), "{subscribed}");
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{"commandId":"protected-turn","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"approvalMode":"auto","toolMode":"direct","input":[{"type":"text","text":"Update the workspace configuration"}]}}
        }),
    ).await;
    assert!(started.get("error").is_none(), "{started}");
    let typed_thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let snapshot = wait_for_offered_approval(&server, &mut connection, &typed_thread_id).await;
    let turn = snapshot.turns.last().unwrap();
    let first = turn.pending_interaction.as_ref().unwrap();
    let AgentRequest::Approval { request } = &first.request else {
        panic!("tasks.json should request approval");
    };
    // Code Sessions use an isolated working tree. The approval shows the actual write target.
    let tasks = request
        .capabilities
        .iter()
        .find(|capability| capability.kind == ash_protocol::ActionApprovalCapabilityKind::FileWrite)
        .map(|capability| std::path::PathBuf::from(&capability.scope))
        .unwrap();
    assert!(tasks.ends_with(".vscode/tasks.json"));
    assert!(!tasks.exists());
    let launch = tasks.with_file_name("launch.json");
    let resolved = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/request",
            "params":{"commandId":"approve-protected-file","sessionId":session_id,
                "request":{"type":"resolveInteraction","expectedSequence":snapshot.sequence,"threadId":thread_id,"turnId":turn.turn_id,"requestId":first.request_id,
                    "response":{"type":"approval","response":{"decision":"approveFileWriteForSession"}}}}
        }),
    ).await;
    assert!(resolved.get("error").is_none(), "{resolved}");
    let snapshot = wait_for_offered_approval(&server, &mut connection, &typed_thread_id).await;
    let pending = snapshot
        .turns
        .last()
        .unwrap()
        .pending_interaction
        .as_ref()
        .unwrap();
    assert_ne!(pending.request_id, first.request_id);
    let AgentRequest::Approval { request } = &pending.request else {
        panic!("launch.json should require its own approval");
    };
    assert!(
        request
            .capabilities
            .iter()
            .any(|capability| std::path::Path::new(&capability.scope) == launch)
    );
    let contents = std::fs::read_to_string(tasks);
    assert_eq!(
        contents.as_deref().ok(),
        Some("{\"version\":\"2.0.0\"}\n"),
        "writes returned {:?}",
        snapshot
            .items
            .iter()
            .filter(|item| matches!(item, ash_protocol::ThreadItem::ToolResult { .. }))
            .collect::<Vec<_>>()
    );
    assert!(!launch.exists());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shell_review_session_prefix_reuses_git_status_but_waits_for_the_next_subcommand() {
    struct ShellModel(AtomicUsize);
    impl ModelService for ShellModel {
        fn execute_async<'a>(
            &'a self,
            _: core_api::ModelSelection<'a>,
            _: &'a ash_protocol::ModelRequest,
            _: &'a CancellationToken,
            _: Option<&'a mut dyn core_api::ModelStreamSink>,
        ) -> core_api::ModelFuture<'a> {
            Box::pin(async move {
                let step = self.0.fetch_add(1, Ordering::SeqCst);
                let (program, arguments) = match step {
                    0 => ("git", vec!["status"]),
                    1 => ("sh", vec!["-c", "git status --short"]),
                    2 => ("sh", vec!["-c", "git status && touch not-approved"]),
                    _ => panic!("the compound command should be awaiting approval"),
                };
                Ok(ash_protocol::ModelResponse {
                    output: vec![ash_protocol::ResponseItem::ToolCall(
                        ash_protocol::ToolCall {
                            id: ash_protocol::ToolCallId::new(format!("shell-prefix-{step}"))
                                .unwrap(),
                            name: ash_protocol::ToolName::new("shell-command").unwrap(),
                            arguments: serde_json::json!({"program":program,"arguments":arguments,"working_directory":"."}),
                        },
                    )],
                    usage: None,
                    billing: None,
                    stop_reason: ash_protocol::StopReason::Completed,
                })
            })
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let server = directory_test_server_with_model(
        profile.path(),
        workspace.path(),
        Arc::new(ShellModel(AtomicUsize::new(0))),
    )
    .await;
    let mut connection = server.connection();
    initialize_test_connection(
        &server,
        &mut connection,
        serde_json::json!({
            "agentInteractions":{"version":1,"kinds":["approval"]}
        }),
    )
    .await;
    let session = create_session(&server, &mut connection, 2, "shell-session-prefix").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(
        &server,
        &mut connection,
        3,
        "shell-prefix-thread",
        session_id,
        1,
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let subscribed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
        }),
    )
    .await;
    assert!(subscribed["result"].is_object(), "{subscribed}");
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request",
            "params":{"commandId":"shell-prefix-turn","sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"approvalMode":"auto","toolMode":"direct","input":[{"type":"text","text":"Check Git status"}]}}
        }),
    ).await;
    assert!(started.get("error").is_none(), "{started}");
    let typed_thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let first = wait_for_offered_approval(&server, &mut connection, &typed_thread_id).await;
    let turn = first.turns.last().unwrap();
    let pending = turn.pending_interaction.as_ref().unwrap();
    let AgentRequest::Approval { request } = &pending.request else {
        panic!("expected command approval")
    };
    assert_eq!(
        request.session_command_prefix,
        Some(ash_protocol::ActionApprovalCommand {
            program: "git".into(),
            arguments: vec!["status".into()],
        })
    );
    let approved = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":5,"method":"session/request",
            "params":{"commandId":"approve-git-prefix","sessionId":session_id,
                "request":{"type":"resolveInteraction","expectedSequence":first.sequence,"threadId":thread_id,"turnId":turn.turn_id,"requestId":pending.request_id,
                    "response":{"type":"approval","response":{"decision":"approveCommandPrefixForSession"}}}}
        }),
    ).await;
    assert!(approved.get("error").is_none(), "{approved}");
    let later = wait_for_offered_approval(&server, &mut connection, &typed_thread_id).await;
    let pending = later
        .turns
        .last()
        .unwrap()
        .pending_interaction
        .as_ref()
        .unwrap();
    let AgentRequest::Approval { request } = &pending.request else {
        panic!("expected compound command approval")
    };
    assert_eq!(
        request.command.as_ref().unwrap().arguments[1],
        "git status && touch not-approved"
    );
    assert!(request.session_command_prefix.is_none());
    assert_eq!(
        request.allowed_decisions,
        [
            ash_protocol::ActionApprovalDecision::Decline,
            ash_protocol::ActionApprovalDecision::ApproveOnce
        ]
    );
    assert!(
        later
            .started_tool_calls
            .contains(&ash_protocol::ToolCallId::new("shell-prefix-1").unwrap())
    );
    assert!(
        !later
            .started_tool_calls
            .contains(&ash_protocol::ToolCallId::new("shell-prefix-2").unwrap())
    );
}

async fn start_turn_waiting_for_input(
    server: &AppServer,
    thread_id: &ash_protocol::ThreadId,
) -> ash_core::StartTurnResult {
    let started = server
        .threads()
        .start_turn(
            thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("agent-turn").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "wait".into(),
                }],
            },
        )
        .await
        .unwrap();
    server
        .threads()
        .request_turn_interaction(
            thread_id,
            &started.turn_id,
            RequestTurnInteraction {
                request_id: RequestId::new("input-1").unwrap(),
                item_id: None,
                request: AgentRequest::UserInput {
                    request: RequestUserInput {
                        plan_review: None,
                        questions: Vec::new(),
                    },
                },
                deadline: None,
            },
        )
        .await
        .unwrap();
    started
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interaction_resolution_uses_the_durable_identity_and_resumes_the_turn() {
    let server = server().await;
    let mut connection = server.connection();
    initialize_with_capabilities(
        &server,
        &mut connection,
        serde_json::json!({
            "agentInteractions":{"version":1,"kinds":["userInput"]}
        }),
    )
    .await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let session_id = ash_protocol::SessionId::new(session_id).unwrap();
    let started = start_turn_waiting_for_input(&server, &thread_id).await;

    let subscribed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
        }),
    )
    .await;
    assert!(subscribed["result"]["thread"].is_object());
    let notifications = server.drain_notifications(&mut connection);
    assert!(
        notifications
            .iter()
            .any(|notification| notification.contains("\"method\":\"agent/request\""))
    );

    let resolved = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"session/request",
            "params":{
                "commandId":"resolve-input-1",
                "sessionId":session_id,
                "request":{"type":"resolveInteraction","expectedSequence":5,"threadId":thread_id,"turnId":started.turn_id,"requestId":"input-1","response":{"type":"userInput", "response":{"answers":{}}}}
            }
        }),
    ).await;

    assert_eq!(resolved["result"]["value"]["sequence"], 6);
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let snapshot = server.threads().read_thread(&thread_id).await.unwrap();
        assert!(snapshot.turns[0].pending_interaction.is_none());
        if snapshot.turns[0].status == ash_core::TurnStatus::Completed {
            assert!(snapshot.items.iter().any(|item| {
                matches!(item, ash_protocol::ThreadItem::AgentMessage { text, .. } if text == "Ash: wait")
            }));
            break;
        }
        assert_eq!(snapshot.turns[0].status, ash_core::TurnStatus::Running);
        assert!(
            Instant::now() < deadline,
            "resolved interaction did not resume the waiting Turn"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

#[derive(Default)]
struct AppServerInteractiveModel {
    calls: AtomicUsize,
}

impl ModelService for AppServerInteractiveModel {
    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        _: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let call = self.calls.fetch_add(1, Ordering::Relaxed);
            if call == 0 {
                return Ok(ModelResponse {
                    output: vec![ResponseItem::ToolCall(ToolCall {
                        id: ash_protocol::ToolCallId::new("app-server-interactive-call").unwrap(),
                        name: ash_protocol::ToolName::new("app-server-interactive").unwrap(),
                        arguments: serde_json::json!({}),
                    })],
                    usage: None,
                    billing: None,
                    stop_reason: StopReason::ToolUse,
                });
            }
            Ok(ModelResponse {
                output: vec![ResponseItem::Text("done".into())],
                usage: None,
                billing: None,
                stop_reason: StopReason::Completed,
            })
        })
    }
}

struct AppServerInteractiveTool;

impl ToolService for AppServerInteractiveTool {
    fn definitions(&self) -> Vec<ToolDefinition> {
        vec![ToolDefinition {
            name: ash_protocol::ToolName::new("app-server-interactive").unwrap(),
            description: "request test user input".into(),
            parameters: serde_json::json!({"type":"object"}),
            strict: true,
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
                    ActionDigest::from_canonical_bytes(serde_json::to_vec(call).unwrap()),
                    ActionKind::SystemOperation,
                    "request test user input",
                    CapabilitySet::new([]),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, "app-server-interactive"),
                SandboxCompatibility::Supported(shell_test_sandbox()),
                ActionPolicyRevision::new("app-server-interactive-v1"),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a ash_core::ToolExecutionFacts,
        interactions: Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move {
            match interactions
                .request_user_input_async(RequestUserInput {
                    plan_review: None,
                    questions: vec![ash_protocol::UserInputQuestion {
                        required: true,
                        id: "city".into(),
                        header: "City".into(),
                        question: "Which city?".into(),
                        options: Vec::new(),
                        allow_free_form: true,
                        validation: None,
                    }],
                })
                .await?
            {
                ash_core::ToolUserInputOutcome::Answered(response) => Ok(
                    ToolExecutionOutput::Success(response.answers["city"].value.clone()),
                ),
                ash_core::ToolUserInputOutcome::Cancelled(reason) => Ok(
                    ToolExecutionOutput::Failure(format!("interaction cancelled: {reason:?}")),
                ),
            }
        })
    }
}

struct CountingResumeBackend {
    delegate: Arc<dyn ash_core::TurnExecutionBackend>,
    resumes: Arc<AtomicUsize>,
}

#[async_trait::async_trait]
impl ash_core::TurnExecutionBackend for CountingResumeBackend {
    async fn start(
        &self,
        thread_id: &ash_protocol::ThreadId,
        turn_id: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        self.delegate.start(thread_id, turn_id).await
    }

    async fn resume(
        &self,
        thread_id: &ash_protocol::ThreadId,
        turn_id: &ash_protocol::TurnId,
    ) -> Result<(), CoreError> {
        self.resumes.fetch_add(1, Ordering::Relaxed);
        self.delegate.resume(thread_id, turn_id).await
    }

    fn steer(
        &self,
        thread_id: &ash_protocol::ThreadId,
        turn_id: &ash_protocol::TurnId,
        command_id: &CommandId,
        input: &[UserInput],
    ) -> Result<(), CoreError> {
        self.delegate.steer(thread_id, turn_id, command_id, input)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_tool_interaction_resolution_wakes_execution_without_duplicate_backend_resume() {
    live_tool_interaction_finishes(LiveInteractionDelivery::Response).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn live_tool_question_can_be_cancelled_without_interrupting_the_turn() {
    live_tool_interaction_finishes(LiveInteractionDelivery::Cancel).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ide_desktop_handoff_moves_live_input_and_finishes_the_same_turn() {
    live_tool_interaction_finishes(LiveInteractionDelivery::Desktop).await;
}

enum LiveInteractionDelivery {
    Response,
    Cancel,
    Desktop,
}

async fn live_tool_interaction_finishes(delivery: LiveInteractionDelivery) {
    let model = Arc::new(AppServerInteractiveModel::default());
    let handoff = matches!(delivery, LiveInteractionDelivery::Desktop);
    let cancel = matches!(delivery, LiveInteractionDelivery::Cancel);
    let directory = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let server = if handoff {
        directory_test_server_with_model(profile.path(), directory.path(), model.clone()).await
    } else {
        server_with_model(model.clone()).await
    };
    let server = server.with_tool_service(
        Arc::new(AppServerInteractiveTool),
        Arc::new(ShellTestPolicy),
    );
    let resumes = Arc::new(AtomicUsize::new(0));
    let backend = Arc::new(CountingResumeBackend {
        delegate: server.turn_executor_backend(),
        resumes: resumes.clone(),
    });
    let server = server.with_turn_backend(backend);
    let mut connection = if handoff {
        server.product_host_connection()
    } else {
        server.connection()
    };
    initialize_test_connection(
        &server,
        &mut connection,
        serde_json::json!({
            "agentInteractions":{"version":1,"kinds":["userInput"]}
        }),
    )
    .await;
    let (session_id, thread_id) = if handoff {
        let response = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":2,"method":"session/create",
                "params":{"commandId":"handoff-session","title":"Live input handoff","access":"workspace",
                    "executionTarget":{"type":"local","root":directory.path()}}
            }),
        ).await;
        let session = &response["result"]["session"];
        assert!(session.is_object(), "{response}");
        (
            session["sessionId"].as_str().unwrap().to_owned(),
            session["threads"][0]["threadId"]
                .as_str()
                .unwrap()
                .to_owned(),
        )
    } else {
        let session = create_session(&server, &mut connection, 2, "interactive-session").await;
        let session_id = session["result"]["session"]["sessionId"]
            .as_str()
            .unwrap()
            .to_string();
        let thread = create_thread(
            &server,
            &mut connection,
            3,
            "interactive-thread",
            &session_id,
            1,
        )
        .await;
        (
            session_id,
            thread["result"]["value"]["threadId"]
                .as_str()
                .unwrap()
                .to_string(),
        )
    };
    call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":1}
        }),
    )
    .await;
    let protocol_thread_id = ash_protocol::ThreadId::new(&thread_id).unwrap();
    let sequence = server
        .threads()
        .read_thread(&protocol_thread_id)
        .await
        .unwrap()
        .sequence;
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"session/request",
            "params":{
                "commandId":"interactive-turn",
                "sessionId":session_id,
                "request":{"type":"startTurn","expectedSequence":sequence,"threadId":thread_id,"input":[{"type":"text","text":"ask"}]}
            }
        }),
    ).await;
    assert!(started["result"].is_object(), "{started}");
    let turn_id = started["result"]["value"]["turnId"]
        .as_str()
        .unwrap()
        .to_string();
    // Desktop handoff also starts the directory-backed server on a fresh profile.
    let timeout = if handoff && cfg!(windows) { 15 } else { 2 };
    let deadline = Instant::now() + Duration::from_secs(timeout);
    let mut notifications = Vec::new();
    let (sequence, request_id) = loop {
        let snapshot = server
            .threads()
            .read_thread(&protocol_thread_id)
            .await
            .unwrap();
        // A durable snapshot can become visible before its update reaches the connection.
        // Resolve only after observing the matching request on the actual protocol queue.
        notifications.extend(server.drain_notifications(&mut connection));
        if let Some(interaction) = snapshot.turns[0].pending_interaction.as_ref() {
            let delivered = notifications.iter().any(|notification| {
                let notification: serde_json::Value = serde_json::from_str(notification).unwrap();
                notification["method"] == "agent/request"
                    && notification["params"]["interaction"]["requestId"]
                        == interaction.request_id.as_str()
            });
            if delivered {
                break (snapshot.sequence, interaction.request_id.to_string());
            }
        }
        assert!(
            Instant::now() < deadline,
            "interactive tool did not persist and deliver its request"
        );
        thread::sleep(Duration::from_millis(2));
    };
    if cancel {
        let rejected = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0",
                "id":7,
                "method":"session/request",
                "params":{
                    "commandId":"cancel-wrong-turn",
                    "sessionId":session_id,
                    "request":{
                        "type":"cancelUserInput",
                        "threadId":thread_id,
                        "turnId":"wrong-turn",
                        "requestId":request_id
                    }
                }
            }),
        )
        .await;
        assert_eq!(rejected["error"]["code"], -32030);
    }
    let request = if cancel {
        serde_json::json!({
            "type":"cancelUserInput",
            "threadId":thread_id,
            "turnId":turn_id,
            "requestId":request_id,
        })
    } else {
        serde_json::json!({
            "type":"resolveInteraction",
            "expectedSequence":sequence,
            "threadId":thread_id,
            "turnId":turn_id,
            "requestId":request_id,
            "response":{"type":"userInput","response":{"answers":{"city":{"value":"Paris"}}}}
        })
    };
    if handoff {
        let mut editor = server.product_host_connection();
        initialize_test_connection(
            &server,
            &mut editor,
            serde_json::json!({
                "agentInteractions": {"version":1,"requiresThreadSubscription":true,
                    "kinds":["approval","permissions","userInput","toolResultReview"]}
            }),
        )
        .await;
        let opened = call(
            &server,
            &mut editor,
            serde_json::json!({
                "jsonrpc":"2.0","id":2,"method":"ide/request",
                "params":{"type":"register","title":"Desktop","roots":[directory.path()],"conversationHandoff":true}
            }),
        ).await;
        let selected = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":11,"method":"ide/request",
                "params":{"type":"connect","windowId":opened["result"]["window"]["id"]}
            }),
        )
        .await;
        assert!(selected.get("result").is_some(), "{selected}");
        let notifications = server.connection_notifications(&editor);
        let response = {
            let source = &mut connection;
            let (open, ()) = tokio::join!(
                async {
                    call(&server, source, serde_json::json!({
                    "jsonrpc":"2.0","id":12,"method":"ide/request",
                    "params":{"type":"openConversation","sessionId":session_id,"threadId":thread_id,"transferRunning":true}
                })).await
                },
                async {
                    let deadline = Instant::now() + Duration::from_secs(2);
                    'host: loop {
                        for frame in notifications.drain_values() {
                            if frame["method"] != "ide/hostRequest" {
                                continue;
                            }
                            let ready_request = |id| {
                                serde_json::json!({
                                    "jsonrpc":"2.0","id":id,"method":"session/request",
                                    "params":{"sessionId":session_id,"commandId":"desktop-ready","request":{
                                        "type":"readyConversationHandoff","threadId":thread_id,"handoffId":frame["params"]["handoffId"]
                                    }}
                                })
                            };
                            let premature = call(&server, &mut editor, ready_request(3)).await;
                            assert!(premature.get("error").is_some(), "{premature}");
                            let subscribed = call(
                        &server,
                        &mut editor,
                        serde_json::json!({
                            "jsonrpc":"2.0","id":4,"method":"session/thread/subscribe",
                            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
                        }),
                    ).await;
                            assert!(subscribed.get("result").is_some(), "{subscribed}");
                            let ready = call(&server, &mut editor, ready_request(5)).await;
                            assert_eq!(
                                ready["result"]["type"], "conversationHandoffReady",
                                "{ready}"
                            );
                            server
                                .handle_product_host_response(
                                    &editor,
                                    serde_json::json!({
                                        "jsonrpc":"2.0","id":frame["id"],"result":{"type":"opened"}
                                    }),
                                )
                                .unwrap();
                            break 'host;
                        }

                        assert!(Instant::now() < deadline, "IDE open request did not arrive");
                        tokio::time::sleep(Duration::from_millis(2)).await;
                    }
                }
            );
            open
        };
        assert_eq!(
            response["result"]["type"], "conversationOpened",
            "{response}"
        );
        assert!(notifications.drain_values().iter().any(|event| {
            event["method"] == "agent/request"
                && event["params"]["interaction"]["requestId"] == request_id
                && event["params"]["turnId"] == turn_id
        }));
        let stale = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":13,"method":"session/request",
                "params":{"commandId":"stale-source-response","sessionId":session_id,"request":request}
            }),
        ).await;
        assert_eq!(stale["error"]["message"], "AgentInteractionNotOwner");
        assert_eq!(
            server
                .client_host
                .binding(
                    &protocol_thread_id,
                    &ash_protocol::TurnId::new(&turn_id).unwrap()
                )
                .unwrap()
                .unwrap()
                .connection_id,
            editor.connection_id
        );
        server.close_connection(connection).await;
        connection = editor;
    }
    let resolved = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":6,
            "method":"session/request",
            "params":{
                "commandId":"resolve-live-tool-input",
                "sessionId":session_id,
                "request":request
            }
        }),
    )
    .await;
    assert!(resolved["result"]["value"]["sequence"].is_number());
    wait_for_latest_turn(&server, &thread_id, TurnStatus::Completed).await;
    assert_eq!(resumes.load(Ordering::Relaxed), 0);
    assert_eq!(model.calls.load(Ordering::Relaxed), 2);
    let snapshot = server
        .threads()
        .read_thread(&protocol_thread_id)
        .await
        .unwrap();
    assert!(snapshot.items.iter().any(|item| matches!(
        item,
        ash_protocol::ThreadItem::ToolResult { text, is_error, .. }
            if if cancel { *is_error && text.contains("UserCancelled") } else { !*is_error && text == "Paris" }
    )));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn expired_interaction_is_cancelled_and_fails_the_turn() {
    let server = server().await;
    let mut connection = server.connection();
    initialize_with_capabilities(
        &server,
        &mut connection,
        serde_json::json!({
            "agentInteractions":{"version":1,"kinds":["userInput"]}
        }),
    )
    .await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let session_id = ash_protocol::SessionId::new(session_id).unwrap();
    let started = server
        .threads()
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("deadline-turn").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "wait".into(),
                }],
            },
        )
        .await
        .unwrap();
    let expires_at_unix_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
        + 100;
    server
        .threads()
        .request_turn_interaction(
            &thread_id,
            &started.turn_id,
            RequestTurnInteraction {
                request_id: RequestId::new("deadline-input").unwrap(),
                item_id: None,
                request: AgentRequest::UserInput {
                    request: RequestUserInput {
                        plan_review: None,
                        questions: Vec::new(),
                    },
                },
                deadline: Some(InteractionDeadline { expires_at_unix_ms }),
            },
        )
        .await
        .unwrap();
    let subscribed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
        }),
    )
    .await;
    assert!(subscribed["result"]["thread"].is_object());

    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let snapshot = server.threads().read_thread(&thread_id).await.unwrap();
        if snapshot.turns[0].status == TurnStatus::Failed {
            assert!(snapshot.turns[0].pending_interaction.is_none());
            assert_eq!(
                snapshot.turns[0].failure.as_ref().unwrap().code,
                StableTurnErrorCode::InteractionDeadlineElapsed
            );
            break;
        }
        assert!(
            Instant::now() < deadline,
            "interaction deadline watcher did not close the Turn"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approval_interaction_resolves_through_the_typed_app_server_contract() {
    let server = server().await;
    let mut connection = server.connection();
    initialize_with_capabilities(
        &server,
        &mut connection,
        serde_json::json!({
            "agentInteractions":{"version":1,"kinds":["approval"]}
        }),
    )
    .await;
    let session = create_session(&server, &mut connection, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let session_id = ash_protocol::SessionId::new(session_id).unwrap();
    let started = server
        .threads()
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("approval-turn").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "approve".into(),
                }],
            },
        )
        .await
        .unwrap();
    server
        .threads()
        .request_turn_interaction(
            &thread_id,
            &started.turn_id,
            RequestTurnInteraction {
                request_id: RequestId::new("approval-1").unwrap(),
                item_id: None,
                request: AgentRequest::Approval {
                    request: ActionApprovalRequest {
                        action_digest: "a".repeat(64),
                        policy_revision: "policy-1".into(),
                        capabilities: vec![ActionApprovalCapability {
                            kind: ActionApprovalCapabilityKind::Network,
                            scope: "api.example.com".into(),
                        }],
                        reason: "network requires approval".into(),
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

    let subscribed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"session/thread/subscribe",
            "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
        }),
    )
    .await;
    assert!(subscribed["result"]["thread"].is_object());
    let notifications = server.drain_notifications(&mut connection);
    assert!(
        notifications
            .iter()
            .any(|notification| notification.contains("\"method\":\"agent/request\""))
    );

    let resolved = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"session/request",
            "params":{
                "commandId":"resolve-approval-1",
                "sessionId":session_id,
                "request":{"type":"resolveInteraction","expectedSequence":5,"threadId":thread_id,"turnId":started.turn_id,"requestId":"approval-1","response":{
                    "type":"approval",
                    "response":{"decision":"approveOnce"}
                }}
            }
        }),
    ).await;

    assert_eq!(resolved["result"]["value"]["sequence"], 6);
    // The delivery assignment is gone, but the committed command remains retryable after reconnect.
    server.close_connection(connection).await;
    let mut reconnected = server.connection();
    initialize(&server, &mut reconnected).await;
    let retry_params = serde_json::json!({
        "commandId":"resolve-approval-1", "sessionId":session_id,
        "request":{"type":"resolveInteraction","expectedSequence":5,"threadId":thread_id,
            "turnId":started.turn_id,"requestId":"approval-1",
            "response":{"type":"approval","response":{"decision":"approveOnce"}}}
    });
    let replayed = call(
        &server,
        &mut reconnected,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"session/request","params":retry_params
        }),
    )
    .await;
    assert_eq!(replayed["result"]["value"]["sequence"], 6, "{replayed}");
    let mut conflicting = retry_params.clone();
    conflicting["request"]["response"]["response"]["decision"] = serde_json::json!("decline");
    let conflict = call(
        &server,
        &mut reconnected,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"session/request","params":conflicting
        }),
    )
    .await;
    assert_eq!(
        conflict["error"]["message"], "CommandConflict",
        "{conflict}"
    );
    let mut new_command = retry_params;
    new_command["commandId"] = serde_json::json!("another-resolution");
    let rejected = call(
        &server,
        &mut reconnected,
        serde_json::json!({
            "jsonrpc":"2.0","id":4,"method":"session/request","params":new_command
        }),
    )
    .await;
    assert_eq!(
        rejected["error"]["message"], "AgentInteractionNotOwner",
        "{rejected}"
    );
    let events = server
        .threads()
        .thread_updates_after(&thread_id, 5)
        .await
        .unwrap();
    assert_eq!(
        events
            .iter()
            .filter(|update| matches!(
                &update.update,
                ash_protocol::ThreadUpdate::Committed {
                    event: ash_protocol::ThreadEvent::InteractionResolved { .. }
                }
            ))
            .count(),
        1
    );
    assert!(matches!(
        &events[0].update,
        ash_protocol::ThreadUpdate::Committed {
            event: ash_protocol::ThreadEvent::InteractionResolved {
                response: ash_protocol::AgentResponse::Approval { .. },
                ..
            }
        }
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interaction_response_is_rejected_from_a_capable_non_owner_connection() {
    let server = server().await;
    let mut owner = server.connection();
    let mut other = server.connection();
    let capabilities = serde_json::json!({
        "agentInteractions":{"version":1,"kinds":["approval"]}
    });
    initialize_with_capabilities(&server, &mut owner, capabilities.clone()).await;
    initialize_with_capabilities(&server, &mut other, capabilities).await;
    let session = create_session(&server, &mut owner, 2, "session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut owner, 3, "thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let thread_id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let session_id = ash_protocol::SessionId::new(session_id).unwrap();
    let started = server
        .threads()
        .start_turn(
            &thread_id,
            StartTurnRequest {
                context_policy: Default::default(),
                advisor: None,
                kind: ash_protocol::TurnKind::Coding,
                instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                command_id: CommandId::new("approval-turn-owner-check").unwrap(),
                expected_sequence: core_api::SequenceExpectation::Exact(1),
                model: None,
                reasoning_effort: None,
                policy_revision: "test-policy-v1".into(),
                approval_mode: ash_protocol::ApprovalMode::Manual,
                tool_mode: ash_protocol::ToolMode::Direct,
                tool_profile: None,
                activated_skills: Vec::new(),
                input: vec![UserInput::Text {
                    text: "approve".into(),
                }],
            },
        )
        .await
        .unwrap();
    server
        .threads()
        .request_turn_interaction(
            &thread_id,
            &started.turn_id,
            RequestTurnInteraction {
                request_id: RequestId::new("approval-owner-check").unwrap(),
                item_id: None,
                request: AgentRequest::Approval {
                    request: ActionApprovalRequest {
                        action_digest: "b".repeat(64),
                        policy_revision: "policy-1".into(),
                        capabilities: vec![ActionApprovalCapability {
                            kind: ActionApprovalCapabilityKind::Network,
                            scope: "api.example.com".into(),
                        }],
                        reason: "network requires approval".into(),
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

    for connection in [&mut owner, &mut other] {
        let subscribed = call(
            &server,
            connection,
            serde_json::json!({
                "jsonrpc":"2.0",
                "id":4,
                "method":"session/thread/subscribe",
                "params":{"sessionId":session_id,"threadId":thread_id,"afterSequence":0}
            }),
        )
        .await;
        assert!(subscribed["result"]["thread"].is_object());
    }
    assert!(
        server
            .drain_notifications(&mut owner)
            .iter()
            .any(|notification| notification.contains("\"method\":\"agent/request\""))
    );
    assert!(
        !server
            .drain_notifications(&mut other)
            .iter()
            .any(|notification| notification.contains("\"method\":\"agent/request\""))
    );

    let rejected = call(
        &server,
        &mut other,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"session/request",
            "params":{
                "commandId":"resolve-approval-from-other",
                "sessionId":session_id,
                "request":{"type":"resolveInteraction","expectedSequence":5,"threadId":thread_id,"turnId":started.turn_id,"requestId":"approval-owner-check","response":{
                    "type":"approval",
                    "response":{"decision":"approveOnce"}
                }}
            }
        }),
    ).await;

    assert_eq!(rejected["error"]["message"], "AgentInteractionNotOwner");
    assert!(
        server
            .threads()
            .read_thread(&thread_id)
            .await
            .unwrap()
            .turns[0]
            .pending_interaction
            .is_some()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jsonl_transport_writes_response_before_causal_updates() {
    let server = Arc::new(server().await);
    let input = concat!(
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"test\",\"version\":\"1\"},\"capabilities\":{}}}\n",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"session/create\",\"params\":{\"commandId\":\"session\",\"title\":\"task\"}}\n"
    );
    let captured = Arc::new((Mutex::new(Vec::new()), Condvar::new()));
    server
        .serve_jsonl(
            Cursor::new(input.as_bytes().to_vec()),
            CapturingWriter {
                output: Arc::clone(&captured),
            },
        )
        .await
        .unwrap();
    let output = std::mem::take(&mut *captured.0.lock().unwrap());
    let lines = String::from_utf8(output).unwrap();
    assert_eq!(lines.lines().count(), 2);
    assert!(lines.lines().all(|line| line.contains("\"id\":")));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_product_host_jsonl_transport_accepts_host_capabilities() {
    let server = Arc::new(server().await);
    let input = concat!(
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"test\",\"version\":\"1\"},\"capabilities\":{\"directoryGrantsHost\":{\"version\":1}}}}\n",
    );

    let captured = Arc::new((Mutex::new(Vec::new()), Condvar::new()));
    server
        .serve_jsonl(
            Cursor::new(input.as_bytes().to_vec()),
            CapturingWriter {
                output: Arc::clone(&captured),
            },
        )
        .await
        .unwrap();
    let client_output = std::mem::take(&mut *captured.0.lock().unwrap());
    let client_response: serde_json::Value =
        serde_json::from_slice(client_output.trim_ascii_end()).unwrap();
    assert_eq!(client_response["error"]["message"], "PermissionRequired");

    let captured = Arc::new((Mutex::new(Vec::new()), Condvar::new()));
    server
        .serve_product_host_jsonl(
            Cursor::new(input.as_bytes().to_vec()),
            CapturingWriter {
                output: Arc::clone(&captured),
            },
        )
        .await
        .unwrap();
    let host_output = std::mem::take(&mut *captured.0.lock().unwrap());
    let host_response: serde_json::Value =
        serde_json::from_slice(host_output.trim_ascii_end()).unwrap();
    assert!(host_response["result"].is_object());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_host_keeps_editor_authority_but_rejects_local_media() {
    let server = Arc::new(server().await);
    let input = concat!(
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"remote-test\",\"version\":\"1\"},\"capabilities\":{\"directoryGrantsHost\":{\"version\":1}}}}\n",
        "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"session/list\",\"params\":{}}\n",
        "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"call/start\",\"params\":{\"resourceId\":\"call\",\"operationId\":\"start\",\"deviceId\":\"device\",\"deployment\":{\"type\":\"local\"}}}\n",
        "{\"jsonrpc\":\"2.0\",\"id\":4,\"method\":\"dictation/options\",\"params\":{\"backend\":{\"type\":\"local\",\"modelId\":\"fixture\"}}}\n",
        "{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"voice/stop\",\"params\":{\"resourceId\":\"voice\"}}\n"
    );
    let captured = Arc::new((Mutex::new(Vec::new()), Condvar::new()));
    server
        .serve_remote_jsonl(
            Cursor::new(input.as_bytes().to_vec()),
            CapturingWriter {
                output: Arc::clone(&captured),
            },
        )
        .await
        .unwrap();
    let output = std::mem::take(&mut *captured.0.lock().unwrap());
    let replies: Vec<serde_json::Value> = String::from_utf8(output)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    for id in 1..=5 {
        let reply = replies.iter().find(|reply| reply["id"] == id).unwrap();
        if id <= 2 {
            assert!(reply.get("result").is_some(), "{reply}");
        } else {
            assert_eq!(reply["error"]["code"], -32073, "{reply}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn jsonl_transport_writes_notifications_without_another_request() {
    let server = Arc::new(server().await);
    let (mut client, host) = IpcStream::pair().unwrap();
    let output = Arc::new((Mutex::new(Vec::new()), Condvar::new()));
    let served = Arc::clone(&server);
    let captured = Arc::clone(&output);
    let server_thread = tokio::spawn(async move {
        served
            .serve_jsonl(
                std::io::BufReader::new(host),
                CapturingWriter { output: captured },
            )
            .await
    });

    client
        .write_all(
            b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"test\",\"version\":\"1\"},\"capabilities\":{}}}\n",
        )
        .unwrap();
    wait_for_captured(&output, "\"id\":1");
    server.publish_fs_changed_for_test(
        ash_app_server_protocol::protocol::fs::FsChanged::PathsChanged {
            dir_id: None,
            paths: vec![std::path::PathBuf::from("src/lib.rs")],
        },
    );

    wait_for_captured(&output, "\"method\":\"fs/changed\"");
    client.shutdown(Shutdown::Write).unwrap();
    server_thread.await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn slow_connection_writer_does_not_block_another_connection() {
    let server = Arc::new(server().await);
    let input = concat!(
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"clientInfo\":{\"name\":\"slow\",\"version\":\"1\"},\"capabilities\":{}}}\n",
    );
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let served = Arc::clone(&server);
    let slow = tokio::spawn(async move {
        served
            .serve_jsonl(
                Cursor::new(input.as_bytes()),
                BlockingWriter {
                    started: Some(started_tx),
                    release: release_rx,
                    released: false,
                },
            )
            .await
    });
    started_rx.recv_timeout(Duration::from_secs(1)).unwrap();

    let mut fast_connection = server.connection();
    initialize(&server, &mut fast_connection).await;

    release_tx.send(()).unwrap();
    slow.await.unwrap().unwrap();
    server.close_connection(fast_connection).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn secret_storage_recovery_refreshes_the_account_projection_for_all_windows() {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(
        ash_secrets::ProfileSecretStore::open(
            root.path(),
            Arc::new(ash_secrets::MemorySecretStore::default()),
        )
        .unwrap(),
    );
    let driver = Arc::new(TestLoginDriver::default());
    let login = Arc::new(LoginService::deferred(driver.clone()));
    let server = server()
        .await
        .with_login_service(login.clone())
        .with_secret_store(store);
    let mut actor = server.connection();
    let mut observer = server.connection();
    initialize(&server, &mut actor).await;
    initialize(&server, &mut observer).await;
    assert!(login.read_or_refresh().await.unwrap().accounts.is_empty());
    for (index, (method, params)) in [
        ("secrets/authorize", serde_json::json!({})),
        (
            "secrets/storageMode/set",
            serde_json::json!({"mode":"encrypted"}),
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let id = format!("recovered-{index}");
        *driver.account.lock().unwrap() = Some(AccountSnapshot {
            account: AccountRef {
                provider: "chatgpt-subscription".into(),
                account_id: id.clone(),
            },
            email: None,
            display_name: None,
            organization: None,
            plan: None,
            status: AccountStatus::Ready,
            credential_revision: index as u64 + 1,
        });
        let reply = call(
            &server,
            &mut actor,
            serde_json::json!({
                "jsonrpc":"2.0", "id":index + 2, "method":method, "params":params,
            }),
        )
        .await;
        assert_eq!(reply["result"]["status"], "available", "{reply}");
        assert_eq!(login.read().unwrap().accounts[0].account.account_id, id);
        for window in [&mut actor, &mut observer] {
            let updates: Vec<serde_json::Value> = server
                .drain_notifications(window)
                .into_iter()
                .map(|value| serde_json::from_str(&value).unwrap())
                .collect();
            let updated = updates
                .iter()
                .find(|value| value["method"] == "account/updated")
                .unwrap();
            assert_eq!(updated["params"]["account"]["accounts"][0]["accountId"], id);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_rpc_projects_login_completion_without_credentials() {
    let driver = Arc::new(TestLoginDriver::default());
    let login = Arc::new(LoginService::new(driver.clone()).await.unwrap());
    let server = server().await.with_login_service(Arc::clone(&login));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let mut observer = server.connection();
    initialize(&server, &mut observer).await;

    let initial = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"account/read","params":{}}),
    )
    .await;
    assert_eq!(initial["result"]["accounts"], serde_json::json!([]));
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"account/login/start",
            "params":{"method":{"type":"openAiChatGptBrowser"}}
        }),
    )
    .await;
    let login_id = LoginId::new(started["result"]["loginId"].as_str().unwrap()).unwrap();
    let foreign_cancel = call(
        &server,
        &mut observer,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"account/login/cancel","params":{"loginId":login_id.as_str()}
        }),
    ).await;
    assert_eq!(foreign_cancel["result"]["status"], "notFound");
    login
        .complete(CompleteLogin {
            login_id,
            outcome: LoginCompletionOutcome::Succeeded {
                account: AccountSnapshot {
                    account: AccountRef {
                        provider: "chatgpt-subscription".into(),
                        account_id: "acct_redacted".into(),
                    },
                    email: Some("person@example.test".into()),
                    display_name: None,
                    organization: None,
                    plan: Some("plus".into()),
                    status: AccountStatus::Ready,
                    credential_revision: u64::MAX,
                },
            },
        })
        .unwrap();

    let notifications = server.drain_notifications(&mut connection);
    let observed = server.drain_notifications(&mut observer);
    assert!(
        observed
            .iter()
            .any(|value| value.contains("\"method\":\"account/updated\""))
    );
    assert!(
        observed
            .iter()
            .all(|value| !value.contains("\"method\":\"account/login/completed\""))
    );
    assert!(notifications.iter().any(|value| {
        value.contains("\"method\":\"account/login/completed\"")
            && value.contains("\"accountId\":\"acct_redacted\"")
    }));
    assert!(
        notifications
            .iter()
            .any(|value| value.contains("\"method\":\"account/updated\""))
    );
    assert!(notifications.iter().all(|value| {
        !value.contains("accessToken")
            && !value.contains("refreshToken")
            && !value.contains("apiKey")
    }));

    *driver.account.lock().unwrap() = login.read().unwrap().accounts.first().cloned();
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"account/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["accounts"][0]["plan"], "plus");
    assert_eq!(read["result"]["revision"], "1");
    assert_eq!(
        read["result"]["accounts"][0]["credentialRevision"],
        u64::MAX.to_string()
    );
    *driver.account.lock().unwrap() = None;
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"account/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["accounts"], serde_json::json!([]));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn file_import_only_publishes_exact_bytes_from_the_owning_connection() {
    let root = tempfile::tempdir().unwrap();
    let server = server()
        .await
        .with_file_system(Arc::new(LocalFileSystem::new(
            ash_file_access::Grant::for_environment(
                Dir::open_local(root.path()).unwrap(),
                ash_file_access::GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([ash_file_access::Permission::WriteFiles]),
            ),
        )));
    let mut owner = server.connection();
    let mut other = server.connection();
    initialize(&server, &mut owner).await;
    initialize(&server, &mut other).await;
    let request = async |connection: &mut _, id, method, params| {
        call(
            &server,
            connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await
    };
    for (id, upload_id) in [(3, "publish"), (4, "cancel")] {
        let started = request(
            &mut owner,
            id,
            "fs/upload/start",
            serde_json::json!({"uploadId":upload_id,"path":format!("{upload_id}.bin"),"sizeBytes":3}),
        ).await;
        assert!(started.get("error").is_none(), "{started}");
    }
    let chunk = serde_json::json!({"uploadId":"publish","offset":0,"dataBase64":"AP8q"});
    let foreign = request(&mut other, 5, "fs/upload/write", chunk.clone()).await;
    assert_eq!(foreign["error"]["data"]["kind"], "ResourceNotFound");
    let written = request(&mut owner, 6, "fs/upload/write", chunk).await;
    assert!(written.get("error").is_none(), "{written}");
    assert!(!root.path().join("publish.bin").exists());
    let finish = request(
        &mut owner,
        7,
        "fs/upload/finish",
        serde_json::json!({"uploadId":"publish"}),
    )
    .await;
    assert_eq!(finish["result"]["sizeBytes"], 3, "{finish}");
    assert_eq!(
        std::fs::read(root.path().join("publish.bin")).unwrap(),
        [0, 255, 42]
    );
    let cancelled = request(
        &mut owner,
        8,
        "fs/upload/cancel",
        serde_json::json!({"uploadId":"cancel"}),
    )
    .await;
    assert!(cancelled.get("error").is_none(), "{cancelled}");
    let discarded = request(
        &mut owner,
        9,
        "fs/upload/finish",
        serde_json::json!({"uploadId":"cancel"}),
    )
    .await;
    assert_eq!(discarded["error"]["data"]["kind"], "RequestCancelled");
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn bounded_binary_read_does_not_require_browse_permission() {
    let root = tempfile::tempdir().unwrap();
    let bytes = b"read-only bytes";
    std::fs::write(root.path().join("preview.bin"), bytes).unwrap();
    let server = server()
        .await
        .with_file_system(Arc::new(LocalFileSystem::new(
            ash_file_access::Grant::for_environment(
                Dir::open_local(root.path()).unwrap(),
                ash_file_access::GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([ash_file_access::Permission::ReadFiles]),
            ),
        )));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let metadata = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"fs/getMetadata","params":{"path":"preview.bin"}}),
    ).await;
    assert!(metadata.get("error").is_some(), "{metadata}");
    let oversized = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"fs/readBinaryFile","params":{"path":"preview.bin","maxBytes":bytes.len() - 1}}),
    ).await;
    assert_eq!(oversized["error"]["data"]["kind"], "ResourceTooLarge");
    assert!(oversized.get("result").is_none());
    let admitted = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"fs/readBinaryFile","params":{"path":"preview.bin","maxBytes":bytes.len()}}),
    ).await;
    assert_eq!(admitted["result"]["resource"]["size"], bytes.len());

    let transfer = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"fs/readBinaryFile","params":{"path":"preview.bin","transfer":true,"operationId":"snapshot"}}),
    ).await;
    assert_eq!(transfer["result"]["resource"]["size"], bytes.len());
    let cancel = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"fs/readBinaryFile/cancel","params":{"operationId":"cancelled-snapshot"}}),
    ).await;
    assert!(cancel.get("error").is_none(), "{cancel}");
    let cancelled = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":7,"method":"fs/readBinaryFile","params":{"path":"preview.bin","transfer":true,"operationId":"cancelled-snapshot"}}),
    ).await;
    assert_eq!(cancelled["error"]["data"]["kind"], "RequestCancelled");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn filesystem_rpc_lists_and_describes_paths() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-files-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src/lib.rs"), "hello").unwrap();
    std::fs::write(root.join("paper.pdf"), b"%PDF-1.7\n").unwrap();
    let large_size = 17 * 1024 * 1024;
    std::fs::write(root.join("large.txt"), vec![b'x'; large_size]).unwrap();
    let server = server()
        .await
        .with_file_system(Arc::new(LocalFileSystem::new(
            ash_file_access::Grant::for_environment(
                Dir::open_local(&root).unwrap(),
                ash_file_access::GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([
                    ash_file_access::Permission::ReadFiles,
                    ash_file_access::Permission::WriteFiles,
                    ash_file_access::Permission::BrowseFiles,
                ]),
            ),
        )));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let listed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"fs/readDirectory",
            "params":{"path":"src"}
        }),
    )
    .await;

    let casing = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0", "id":200, "method":"fs/readPathCaseSensitivity", "params":{"path":"src/missing/new.txt"}}),
    ).await;
    let scopes = casing["result"]["scopes"].as_array().unwrap();
    assert_eq!(
        scopes
            .iter()
            .map(|scope| scope["path"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec![".", "src"]
    );
    assert!(scopes.iter().all(|scope| matches!(
        scope["sensitivity"].as_str(),
        Some("sensitive" | "insensitive" | "unknown")
    )));
    assert!(!root.join("src/missing").exists());
    let metadata = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"fs/getMetadata",
            "params":{"path":"src/lib.rs"}
        }),
    )
    .await;
    let contents = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"fs/readFile",
            "params":{"path":"src/lib.rs"}
        }),
    )
    .await;
    let written = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"fs/writeFile",
            "params":{"path":"src/lib.rs","content":"updated","expectedRevision":contents["result"]["revision"]}
        }),
    ).await;
    let created = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":6,
            "method":"fs/writeFile",
            "params":{"path":"src/new.rs","content":"new"}
        }),
    )
    .await;
    let stale = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":7,
            "method":"fs/writeFile",
            "params":{"path":"src/lib.rs","content":"stale","expectedRevision":contents["result"]["revision"]}
        }),
    ).await;
    let binary = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":8,
            "method":"fs/readBinaryFile",
            "params":{"path":"paper.pdf"}
        }),
    )
    .await;
    let binary_data = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":9,
            "method":"resource/read",
            "params":{"resourceId":binary["result"]["resource"]["resourceId"],"offset":0,"maxBytes":262144}
        }),
    ).await;
    let directory = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":10,
            "method":"fs/createDirectory",
            "params":{"path":"src/generated"}
        }),
    )
    .await;
    let pasted = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":11,
            "method":"fs/writeBinaryFile",
            "params":{"path":"src/picture.bin","dataBase64":"AP8q"}
        }),
    )
    .await;
    let pasted_again = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":12,
            "method":"fs/writeBinaryFile",
            "params":{"path":"src/picture.bin","dataBase64":"AQID"}
        }),
    )
    .await;

    assert_eq!(
        listed["result"]["entries"],
        serde_json::json!([{"name":"lib.rs","fileType":"file"}]),
    );
    assert_eq!(metadata["result"]["fileType"], "file");
    assert_eq!(metadata["result"]["sizeBytes"], 5);
    assert_eq!(contents["result"]["content"], "hello");
    assert!(contents["result"]["revision"].is_string());
    assert_eq!(written["result"]["metadata"]["sizeBytes"], 7);
    assert!(written["result"]["revision"].is_string());
    assert_eq!(created["result"]["metadata"]["sizeBytes"], 3);
    assert_eq!(directory["result"]["fileType"], "directory");
    assert_eq!(pasted["result"]["metadata"]["sizeBytes"], 3);
    assert_eq!(
        std::fs::read(root.join("src/picture.bin")).unwrap(),
        [0, 255, 42]
    );
    assert!(pasted_again.get("error").is_some());
    let exclusive = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":17,"method":"fs/writeBinaryFile","params":{
            "path":"src/new.rs","dataBase64":"AP8=","options":{"mode":"create"}
        }}),
    )
    .await;
    assert!(exclusive.get("error").is_some());
    assert_eq!(std::fs::read(root.join("src/new.rs")).unwrap(), b"new");
    let replaced = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":18,"method":"fs/writeBinaryFile","params":{
            "path":"src/picture.bin","dataBase64":"AP8=","options":{"mode":"replace","expectedRevision":pasted["result"]["revision"]}
        }}),
    ).await;
    assert_eq!(replaced["result"]["metadata"]["sizeBytes"], 2);
    let stale_bytes = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":19,"method":"fs/writeBinaryFile","params":{
            "path":"src/picture.bin","dataBase64":"AQ==","options":{"mode":"createOrReplace","expectedRevision":pasted["result"]["revision"]}
        }}),
    ).await;
    assert_eq!(
        stale_bytes["error"]["message"],
        "FileSystemRevisionConflict"
    );
    assert_eq!(
        std::fs::read(root.join("src/picture.bin")).unwrap(),
        [0, 255]
    );
    let missing_replace = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":20,"method":"fs/writeBinaryFile","params":{
            "path":"src/missing.bin","dataBase64":"AQ==","options":{"mode":"replace"}
        }}),
    )
    .await;
    assert_eq!(missing_replace["error"]["message"], "FileSystemNotFound");
    assert!(!root.join("src/missing.bin").exists());
    let stale_delete = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":21,"method":"fs/deleteFileIfUnchanged","params":{
            "path":"src/picture.bin","expectedRevision":pasted["result"]["revision"]
        }}),
    )
    .await;
    assert_eq!(
        stale_delete["error"]["message"],
        "FileSystemRevisionConflict"
    );
    assert_eq!(
        std::fs::read(root.join("src/picture.bin")).unwrap(),
        [0, 255]
    );
    let deleted = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":22,"method":"fs/deleteFileIfUnchanged","params":{
            "path":"src/picture.bin","expectedRevision":replaced["result"]["revision"]
        }}),
    )
    .await;
    assert_eq!(deleted["result"]["kind"], "deleted");
    assert!(!root.join("src/picture.bin").exists());
    let large_text = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":13,"method":"fs/readFile","params":{"path":"large.txt"}}),
    ).await;
    let large_bytes = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":14,"method":"fs/readBinaryFile","params":{"path":"large.txt","maxBytes":large_size}}),
    ).await;
    assert_eq!(
        large_text["result"]["content"].as_str().unwrap().len(),
        large_size
    );
    assert_eq!(large_bytes["result"]["resource"]["size"], large_size);
    let large_over_limit = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":40,"method":"fs/readBinaryFile","params":{"path":"large.txt","maxBytes":large_size - 1}}),
    ).await;
    assert_eq!(
        large_over_limit["error"]["data"]["kind"],
        "ResourceTooLarge"
    );
    assert!(large_over_limit.get("result").is_none());
    assert_eq!(
        large_bytes["result"]["revision"],
        large_text["result"]["revision"]
    );
    let final_byte = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":15,"method":"resource/read","params":{
            "resourceId":large_bytes["result"]["resource"]["resourceId"],"offset":large_size - 1,"maxBytes":1
        }}),
    ).await;
    assert_eq!(final_byte["result"]["dataBase64"], "eA==");
    assert_eq!(final_byte["result"]["eof"], true);
    let released = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":16,"method":"resource/release","params":{
            "resourceId":large_bytes["result"]["resource"]["resourceId"]
        }}),
    )
    .await;
    assert_eq!(released["result"], serde_json::Value::Null);
    assert!(root.join("src/generated").is_dir());
    assert_eq!(stale["error"]["code"], -32042);
    assert_eq!(stale["error"]["message"], "FileSystemRevisionConflict");
    assert_eq!(
        binary["result"]["resource"]["mimeType"],
        "application/octet-stream"
    );
    assert_eq!(binary["result"]["resource"]["size"], 9);
    assert!(binary["result"]["revision"].is_string());
    assert_eq!(binary_data["result"]["dataBase64"], "JVBERi0xLjcK");
    assert_eq!(binary_data["result"]["decodedLength"], 9);
    assert_eq!(binary_data["result"]["eof"], true);
    assert_eq!(
        std::fs::read_to_string(root.join("src/lib.rs")).unwrap(),
        "updated"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("src/new.rs")).unwrap(),
        "new"
    );
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn filesystem_watcher_publishes_only_dir_relative_paths() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-files-watch-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    let dir = Dir::open_local(&root).unwrap();
    let server = server()
        .await
        .with_file_system(Arc::new(LocalFileSystem::new(
            ash_file_access::Grant::for_environment(
                dir.clone(),
                ash_file_access::GrantSource::ExplicitUser,
                ash_file_access::Permissions::new([
                    ash_file_access::Permission::ReadFiles,
                    ash_file_access::Permission::WriteFiles,
                    ash_file_access::Permission::BrowseFiles,
                ]),
            ),
        )))
        .with_file_system_watcher(dir)
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let mut observed = None;
    for attempt in 0..60 {
        std::fs::write(root.join("changed.txt"), format!("external {attempt}\n")).unwrap();
        thread::sleep(Duration::from_millis(50));
        for raw in server.drain_notifications(&mut connection) {
            let notification: serde_json::Value = serde_json::from_str(&raw).unwrap();
            if notification["method"] == "fs/changed" {
                match notification["params"]["type"].as_str() {
                    Some("rescanRequired") => {
                        // The asynchronous polling baseline publishes a coarse hint first.
                        // It cannot substitute for observing the subsequent external write.
                        assert!(notification["params"].get("paths").is_none());
                    }
                    Some("pathsChanged") => {
                        let paths = notification["params"]["paths"].as_array().unwrap();
                        assert!(paths.iter().all(|path| {
                            path.as_str()
                                .is_some_and(|path| std::path::Path::new(path).is_relative())
                        }));
                        if paths.iter().any(|path| path == "changed.txt") {
                            observed = Some(notification);
                            break;
                        }
                    }
                    other => panic!("unexpected filesystem notification: {other:?}"),
                }
            }
        }
        if observed.is_some() {
            break;
        }
    }

    let observed = observed.expect("filesystem watcher should publish an invalidation hint");
    assert_eq!(observed["params"]["type"], "pathsChanged");
    let paths = observed["params"]["paths"].as_array().unwrap();
    assert!(paths.iter().any(|path| path == "changed.txt"));
    assert!(
        paths
            .iter()
            .all(|path| path.as_str().is_some_and(|path| !path.starts_with('/')))
    );
    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_clone_requires_the_product_host_and_returns_a_new_repository_path() {
    let source = tempfile::tempdir().unwrap();
    run_git(source.path(), &["init"]);
    let destination = tempfile::tempdir().unwrap();
    let server = server().await;
    let mut client = server.connection();
    initialize(&server, &mut client).await;
    let params = serde_json::json!({
        "url": source.path().to_str().unwrap(),
        "parentPath": destination.path().to_str().unwrap(),
    });
    let denied = call(
        &server,
        &mut client,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/clone","params":params}),
    )
    .await;
    assert_eq!(denied["error"]["code"], -32073);
    assert_eq!(destination.path().read_dir().unwrap().count(), 0);

    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let cloned = call(
        &server,
        &mut host,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/clone","params":params}),
    )
    .await;
    let path = cloned["result"]["repositoryPath"].as_str().unwrap();
    assert!(std::path::Path::new(path).join(".git").exists());
    assert!(
        std::path::Path::new(path).starts_with(dunce::canonicalize(destination.path()).unwrap())
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_clone_to_is_host_only_and_cancellation_is_connection_scoped() {
    let source = tempfile::tempdir().unwrap();
    run_git(source.path(), &["init"]);
    let destination = tempfile::tempdir().unwrap();
    let target = destination.path().join("checkout");
    let server = server().await;
    let params = serde_json::json!({ "operationId": "clone-test", "url": source.path().to_str().unwrap(), "targetPath": target.to_str().unwrap(), "reference": null });
    let mut client = server.connection();
    initialize(&server, &mut client).await;
    let denied = call(
        &server,
        &mut client,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/cloneTo","params":params}),
    )
    .await;
    assert_eq!(denied["error"]["code"], -32073);
    assert!(!target.exists());
    let mut host = server.product_host_connection();
    initialize(&server, &mut host).await;
    let cancelled = call(
        &server,
        &mut host,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/cloneTo/cancel","params":{"operationId":"clone-test"}}),
    ).await;
    assert_eq!(cancelled["result"], serde_json::json!({}));
    let stopped = call(
        &server,
        &mut host,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"git/cloneTo","params":params}),
    )
    .await;
    assert_eq!(stopped["error"]["code"], -32800);
    assert!(!target.exists());
    let mut other_host = server.product_host_connection();
    initialize(&server, &mut other_host).await;
    let cloned = call(
        &server,
        &mut other_host,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/cloneTo","params":params}),
    )
    .await;
    assert!(cloned.get("error").is_none(), "{cloned}");
    assert!(target.join(".git").is_dir());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_status_rpc_returns_dir_repository_state() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-git-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    let dir = root.join("dir");
    std::fs::create_dir_all(&dir).unwrap();
    run_git(&root, &["init"]);
    run_git(&root, &["config", "user.name", "Ash Test"]);
    run_git(&root, &["config", "user.email", "ash@example.test"]);
    std::fs::write(dir.join("tracked.txt"), "first\n").unwrap();
    std::fs::write(root.join("outside.txt"), "outside\n").unwrap();
    run_git(&root, &["add", "dir/tracked.txt", "outside.txt"]);
    run_git(&root, &["commit", "-m", "initial"]);
    std::fs::write(dir.join("tracked.txt"), "changed\n").unwrap();
    std::fs::write(dir.join("new.txt"), "new\n").unwrap();
    std::fs::write(root.join("outside.txt"), "outside changed\n").unwrap();

    let server = server()
        .await
        .with_git_root(dir_authorization(&dir, DirPermission::MutateRepository))
        .await
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let repositories = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"git/repositories",
            "params":{}
        }),
    )
    .await;
    let repository_id = repositories["result"]["repositories"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(repositories["result"]["repositories"][0]["path"], "");
    let response = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"git/status",
            "params":{"repositoryId":repository_id}
        }),
    )
    .await;
    assert_eq!(response["result"]["repositoryId"], repository_id);
    assert_eq!(response["result"]["head"]["type"], "branch");
    assert_eq!(response["result"]["changes"].as_array().unwrap().len(), 2);
    assert!(
        response["result"]["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| {
                change["path"] == "tracked.txt" && change["worktreeStatus"] == "modified"
            })
    );
    assert!(
        response["result"]["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| {
                change["path"] == "new.txt" && change["worktreeStatus"] == "untracked"
            })
    );

    let staged = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"git/stage",
            "params":{"repositoryId":repository_id,"paths":["new.txt"]}
        }),
    )
    .await;
    assert!(
        staged["result"]["status"]["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| { change["path"] == "new.txt" && change["indexStatus"] == "added" })
    );
    let unstaged = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"git/unstage",
            "params":{"repositoryId":repository_id,"paths":["new.txt"]}
        }),
    )
    .await;
    assert!(
        unstaged["result"]["status"]["changes"].is_array(),
        "unexpected unstage response: {unstaged}"
    );
    assert!(
        unstaged["result"]["status"]["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| {
                change["path"] == "new.txt" && change["worktreeStatus"] == "untracked"
            })
    );
    let invalid = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":6,
            "method":"git/stage",
            "params":{"repositoryId":repository_id,"paths":["../outside.txt"]}
        }),
    )
    .await;
    assert_eq!(invalid["error"]["message"], "InvalidParams");
    let _ = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":7,
            "method":"git/stage",
            "params":{"repositoryId":repository_id,"paths":["new.txt"]}
        }),
    )
    .await;
    let read_git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .current_dir(&root)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success());
        output.stdout
    };
    let head_before = read_git(&["rev-parse", "HEAD"]);
    let index_before = std::fs::read(root.join(".git/index")).unwrap();
    let denied = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":8,
            "method":"git/commit",
            "params":{"repositoryId":repository_id,"message":"add dir file"}
        }),
    )
    .await;
    assert_eq!(denied["error"]["code"], -32061, "{denied}");
    assert_eq!(denied["error"]["data"]["kind"], "GitOperationFailed");
    assert_eq!(read_git(&["rev-parse", "HEAD"]), head_before);
    assert_eq!(
        std::fs::read(root.join(".git/index")).unwrap(),
        index_before
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("tracked.txt")).unwrap(),
        "changed\n"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("outside.txt")).unwrap(),
        "outside changed\n"
    );

    // A commit publishes the entire index; the legacy request needs a whole-checkout Grant too.
    let authorized_server = self::server()
        .await
        .with_git_root(dir_authorization(&root, DirPermission::MutateRepository))
        .await
        .unwrap();
    let mut authorized_connection = authorized_server.connection();
    initialize(&authorized_server, &mut authorized_connection).await;
    let committed = call(
        &authorized_server,
        &mut authorized_connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"git/commit",
            "params":{"message":"add dir file"}
        }),
    )
    .await;
    assert!(
        !committed["result"]["objectId"].as_str().unwrap().is_empty(),
        "{committed}"
    );
    assert_eq!(
        std::fs::read_to_string(root.join("outside.txt")).unwrap(),
        "outside changed\n"
    );
    drop(authorized_connection);
    drop(authorized_server);
    let discarded = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":9,
            "method":"git/discardWorktree",
            "params":{"repositoryId":repository_id,"paths":["tracked.txt"]}
        }),
    )
    .await;
    assert!(
        discarded["result"]["status"]["changes"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_amend_rejects_advanced_head_before_any_staging() {
    assert_stale_amend_target_is_rejected("new commit").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_amend_rejects_same_oid_branch_switch_before_any_staging() {
    assert_stale_amend_target_is_rejected("another branch").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_amend_accepts_current_target_and_legacy_requests() {
    for bound in [false, true] {
        for scope in ["staged", "tracked", "includeUntracked"] {
            let directory = tempfile::tempdir().unwrap();
            let root = directory.path();
            run_git(root, &["init", "--initial-branch=main"]);
            run_git(root, &["config", "user.name", "Ash Test"]);
            run_git(root, &["config", "user.email", "ash@example.test"]);
            std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
            run_git(root, &["add", "."]);
            run_git(root, &["commit", "-m", "initial"]);
            let server = server()
                .await
                .with_git_root(dir_authorization(root, DirPermission::MutateRepository))
                .await
                .unwrap();
            let mut connection = server.connection();
            initialize(&server, &mut connection).await;
            let status = call(
                &server,
                &mut connection,
                serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/status","params":{}}),
            )
            .await;
            std::fs::write(root.join("tracked.txt"), "staged\n").unwrap();
            run_git(root, &["add", "tracked.txt"]);
            std::fs::write(root.join("tracked.txt"), "working\n").unwrap();
            std::fs::write(root.join("new.txt"), "untracked\n").unwrap();
            let mut params = serde_json::json!({"message":"Amended message\n\nComplete body.","mode":"amend","scope":scope});
            if bound {
                let mut target = status["result"]["head"].clone();
                target["upstream"] = serde_json::json!({"name":"origin/main","ahead":7,"behind":3});
                params["expectedHead"] = target;
            }
            let committed = call(
                &server,
                &mut connection,
                serde_json::json!({"jsonrpc":"2.0","id":3,"method":"git/commit","params":params}),
            )
            .await;
            assert!(committed.get("error").is_none(), "{committed}");
            assert_ne!(
                committed["result"]["objectId"],
                status["result"]["head"]["objectId"]
            );
            assert_eq!(committed["result"]["status"]["head"]["name"], "main");
            let contents = std::process::Command::new("git")
                .current_dir(root)
                .args(["show", "HEAD:tracked.txt"])
                .output()
                .unwrap();
            assert!(contents.status.success());
            assert_eq!(
                String::from_utf8(contents.stdout).unwrap(),
                if scope == "staged" {
                    "staged\n"
                } else {
                    "working\n"
                }
            );
            assert_eq!(
                std::fs::read_to_string(root.join("tracked.txt")).unwrap(),
                "working\n"
            );
            assert_eq!(
                std::fs::read_to_string(root.join("new.txt")).unwrap(),
                "untracked\n"
            );
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_amend_rejects_invalid_target_before_mutation() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    run_git(root, &["init", "--initial-branch=main"]);
    run_git(
        root,
        &[
            "-c",
            "user.name=Ash Test",
            "-c",
            "user.email=ash@example.test",
            "commit",
            "--allow-empty",
            "-m",
            "initial",
        ],
    );
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let head = std::fs::read(root.join(".git/refs/heads/main")).unwrap();
    let server = server()
        .await
        .with_git_root(dir_authorization(root, DirPermission::MutateRepository))
        .await
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    for (request_index, target) in [
        serde_json::json!({"type":"unborn","name":"main"}),
        serde_json::json!({"type":"detached","objectId":"invalid"}),
        serde_json::json!({"type":"branch","name":"","objectId":"a".repeat(40),"upstream":null}),
    ]
    .into_iter()
    .enumerate()
    {
        let rejected = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":request_index + 2,"method":"git/commit","params":{"message":"must reject","mode":"amend","scope":"includeUntracked","expectedHead":target}}),
        ).await;
        assert_eq!(
            rejected["error"]["data"]["kind"], "InvalidParams",
            "{rejected}"
        );
        assert_eq!(std::fs::read(root.join(".git/index")).unwrap(), index);
        assert_eq!(
            std::fs::read(root.join(".git/refs/heads/main")).unwrap(),
            head
        );
    }
}

async fn assert_stale_amend_target_is_rejected(change: &str) {
    for scope in ["staged", "tracked", "includeUntracked"] {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        run_git(root, &["init", "--initial-branch=main"]);
        run_git(root, &["config", "user.name", "Ash Test"]);
        run_git(root, &["config", "user.email", "ash@example.test"]);
        std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "Old target", "-m", "Old body."]);
        let server = server()
            .await
            .with_git_root(dir_authorization(root, DirPermission::MutateRepository))
            .await
            .unwrap();
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let status = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/status","params":{}}),
        )
        .await;
        let target = status["result"]["head"].clone();
        let message = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":3,"method":"git/commitMessage","params":{"objectId":target["objectId"]}}),
        ).await;
        let draft = message["result"]["message"].as_str().unwrap();
        assert_eq!(draft.trim(), "Old target\n\nOld body.");
        match change {
            "new commit" => {
                std::fs::write(root.join("tracked.txt"), "external commit\n").unwrap();
                run_git(root, &["add", "."]);
                run_git(root, &["commit", "-m", "New target"]);
            }
            "another branch" => run_git(root, &["switch", "-c", "other"]),
            _ => unreachable!(),
        }
        std::fs::write(root.join("tracked.txt"), "staged\n").unwrap();
        run_git(root, &["add", "tracked.txt"]);
        std::fs::write(root.join("tracked.txt"), "working\n").unwrap();
        std::fs::write(root.join("new.txt"), "untracked\n").unwrap();
        let branch_path = root
            .join(".git/refs/heads")
            .join(if change == "another branch" {
                "other"
            } else {
                "main"
            });
        let head = std::fs::read(root.join(".git/HEAD")).unwrap();
        let branch = std::fs::read(&branch_path).unwrap();
        let index = std::fs::read(root.join(".git/index")).unwrap();
        let rejected = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":4,"method":"git/commit","params":{"message":draft,"mode":"amend","scope":scope,"expectedHead":target}}),
        ).await;
        assert_eq!(
            (
                rejected["error"]["data"]["kind"].as_str(),
                std::fs::read(root.join(".git/HEAD")).unwrap(),
                std::fs::read(&branch_path).unwrap(),
                std::fs::read(root.join(".git/index")).unwrap(),
                std::fs::read_to_string(root.join("tracked.txt")).unwrap(),
                std::fs::read_to_string(root.join("new.txt")).unwrap()
            ),
            (
                Some("GitOperationFailed"),
                head,
                branch,
                index,
                "working\n".into(),
                "untracked\n".into()
            ),
            "stale {change} target with {scope}: {rejected}",
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn restricted_dir_exposes_git_status_but_rejects_mutations() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-restricted-git-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    run_git(&root, &["init", "--initial-branch=main"]);
    run_git(&root, &["config", "user.name", "Ash Test"]);
    run_git(&root, &["config", "user.email", "ash@example.test"]);
    std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
    run_git(&root, &["add", "tracked.txt"]);
    run_git(&root, &["commit", "-m", "initial"]);
    std::fs::write(root.join("tracked.txt"), "changed\n").unwrap();

    let server = server()
        .await
        .with_local_environment_host(None, crate::server::DirGrantPolicy::InspectOnly)
        .await
        .unwrap();
    assert_eq!(
        server.switch_local_dir_root(root.clone()).await,
        Ok(dunce::canonicalize(&root).unwrap())
    );
    let mut connection = server.connection();
    let initialized = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":1,
            "method":"initialize",
            "params":{"clientInfo":{"name":"test","version":"1"},"capabilities":{}}
        }),
    )
    .await;
    assert_eq!(initialized["result"]["capabilities"]["git"], true);

    let status = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/status","params":{}}),
    )
    .await;
    assert_eq!(status["result"]["changes"].as_array().unwrap().len(), 1);
    assert_eq!(status["result"]["changes"][0]["path"], "tracked.txt");

    let staged = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"git/stage",
            "params":{"paths":["tracked.txt"]}
        }),
    )
    .await;
    assert_eq!(staged["error"]["data"]["kind"], "PermissionRequired");

    let missing_repository = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"git/status","params":{"repositoryId":"retired-repository"}}),
    ).await;
    assert_eq!(missing_repository["error"]["code"], -32602);
    assert_eq!(
        missing_repository["error"]["data"]["kind"],
        "GitRepositoryNotFound"
    );

    server.close_connection(connection).await;
    drop(server);
    std::fs::remove_dir_all(root).expect("closed server must release restricted directory handles");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_named_fetch_rpc_keeps_other_refs_and_local_state_and_revalidates_remote_names() {
    let root = tempfile::tempdir().unwrap();
    run_git(
        root.path(),
        &["init", "--bare", "--initial-branch=main", "origin.git"],
    );
    run_git(
        root.path(),
        &["init", "--bare", "--initial-branch=main", "backup.git"],
    );
    run_git(root.path(), &["clone", "origin.git", "producer"]);
    let producer = root.path().join("producer");
    run_git(&producer, &["config", "user.name", "Ash Test"]);
    run_git(&producer, &["config", "user.email", "ash@example.test"]);
    run_git(&producer, &["config", "commit.gpgsign", "false"]);
    std::fs::write(producer.join("file.txt"), "initial\n").unwrap();
    run_git(&producer, &["add", "file.txt"]);
    run_git(&producer, &["commit", "-m", "Initial"]);
    run_git(&producer, &["push", "origin", "main"]);
    run_git(&producer, &["push", "../backup.git", "main"]);
    run_git(root.path(), &["clone", "origin.git", "dir"]);
    let dir = root.path().join("dir");
    run_git(&dir, &["remote", "add", "team/backup", "../backup.git"]);
    run_git(&dir, &["fetch", "--all"]);
    run_git(
        &dir,
        &["branch", "--set-upstream-to=team/backup/main", "main"],
    );
    std::fs::write(dir.join("file.txt"), "staged\n").unwrap();
    run_git(&dir, &["add", "file.txt"]);
    std::fs::write(dir.join("file.txt"), "unstaged\n").unwrap();
    std::fs::write(dir.join("untracked.txt"), "keep me\n").unwrap();
    let read_git = |args: &[&str]| {
        let output = std::process::Command::new("git")
            .current_dir(&dir)
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stdout).unwrap()
    };
    let head = read_git(&["rev-parse", "HEAD"]);
    let index = read_git(&["ls-files", "--stage"]);
    let dirty = read_git(&["status", "--porcelain=v1"]);
    let origin_ref = read_git(&["rev-parse", "refs/remotes/origin/main"]);
    let server = server()
        .await
        .with_git_root(dir_authorization(&dir, DirPermission::MutateRepository))
        .await
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let initial = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/status","params":{}}),
    )
    .await;
    let repository_id = initial["result"]["repositoryId"].as_str().unwrap();
    let catalog = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"git/catalog","params":{"repositoryId":repository_id}}),
    ).await;
    assert_eq!(catalog["result"]["upstreamRemote"], "team/backup");
    server.drain_notifications(&mut connection);
    std::fs::write(producer.join("remote.txt"), "origin update\n").unwrap();
    run_git(&producer, &["add", "remote.txt"]);
    run_git(&producer, &["commit", "-m", "Origin update"]);
    run_git(&producer, &["push", "origin", "main"]);
    std::fs::write(producer.join("remote.txt"), "backup update\n").unwrap();
    run_git(&producer, &["commit", "-am", "Backup update"]);
    run_git(&producer, &["push", "../backup.git", "main"]);

    let fetched = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"git/fetch","params":{"repositoryId":repository_id,"mode":{"remote":"team/backup"}}}),
    ).await;
    assert!(fetched.get("error").is_none(), "{fetched}");
    let backup_head = String::from_utf8(
        std::process::Command::new("git")
            .current_dir(&producer)
            .args(["rev-parse", "HEAD"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    assert_eq!(
        read_git(&["rev-parse", "refs/remotes/team/backup/main"]),
        backup_head
    );
    assert_eq!(
        read_git(&["rev-parse", "refs/remotes/origin/main"]),
        origin_ref
    );
    assert_eq!(read_git(&["rev-parse", "HEAD"]), head);
    assert_eq!(read_git(&["ls-files", "--stage"]), index);
    assert_eq!(read_git(&["status", "--porcelain=v1"]), dirty);
    assert_eq!(
        std::fs::read_to_string(dir.join("file.txt")).unwrap(),
        "unstaged\n"
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("untracked.txt")).unwrap(),
        "keep me\n"
    );
    assert_eq!(
        fetched["result"]["status"]["changes"],
        initial["result"]["changes"]
    );
    // Fetch advances the upstream comparison without moving the checked-out commit.
    let mut expected_head = initial["result"]["head"].clone();
    expected_head["upstream"]["objectId"] = serde_json::json!(backup_head.trim());
    expected_head["upstream"]["behind"] = serde_json::json!(2);
    assert_eq!(fetched["result"]["status"]["head"], expected_head);
    assert!(
        server
            .drain_notifications(&mut connection)
            .iter()
            .any(|raw| {
                let notification: serde_json::Value = serde_json::from_str(raw).unwrap();
                notification["method"] == "git/statusChanged"
                    && notification["params"]["status"]["repositoryId"] == repository_id
                    && notification["params"]["status"]["revision"]
                        .as_u64()
                        .unwrap()
                        > initial["result"]["revision"].as_u64().unwrap()
            })
    );

    // The catalog can be stale when the user accepts the picker.
    run_git(&dir, &["remote", "remove", "team/backup"]);
    for (id, name) in [(5, "team/backup"), (6, "missing"), (7, "--all")] {
        let rejected = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":"git/fetch","params":{"repositoryId":repository_id,"mode":{"remote":name}}}),
        ).await;
        assert_eq!(rejected["error"]["message"], "GitOperationFailed");
        assert_eq!(
            read_git(&["rev-parse", "refs/remotes/origin/main"]),
            origin_ref
        );
    }
    let readonly = self::server()
        .await
        .with_git_root(dir_authorization(&dir, DirPermission::InspectRepository))
        .await
        .unwrap();
    let mut reader = readonly.connection();
    initialize(&readonly, &mut reader).await;
    let rejected = call(
        &readonly,
        &mut reader,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/fetch","params":{"mode":{"remote":"origin"}}}),
    ).await;
    assert_eq!(rejected["error"]["data"]["kind"], "PermissionRequired");
    assert_eq!(
        read_git(&["rev-parse", "refs/remotes/origin/main"]),
        origin_ref
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_named_fetch_connection_close_cancels_inflight_requests_and_releases_the_repository() {
    use std::io::Read;
    use std::net::TcpListener;
    let root = tempfile::tempdir().unwrap();
    run_git(root.path(), &["init", "--initial-branch=main"]);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("git://{}/repo.git", listener.local_addr().unwrap());
    run_git(root.path(), &["remote", "add", "waiting", &url]);
    let server = Arc::new(
        server()
            .await
            .with_git_root(dir_authorization(
                root.path(),
                DirPermission::MutateRepository,
            ))
            .await
            .unwrap(),
    );
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let initial = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/status","params":{}}),
    )
    .await;
    let repository_id = initial["result"]["repositoryId"]
        .as_str()
        .unwrap()
        .to_owned();
    let close = connection.clone();
    let worker_server = Arc::clone(&server);
    let (done, completed) = std::sync::mpsc::channel();
    let worker = tokio::spawn(async move {
        let result = call(
            &worker_server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":3,"method":"git/fetch","params":{"repositoryId":repository_id,"mode":{"remote":"waiting"}}}),
        ).await;
        done.send(result).unwrap();
    });
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut remote = loop {
        match listener.accept() {
            Ok((remote, _)) => break Some(remote),
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < deadline =>
            {
                thread::sleep(Duration::from_millis(10))
            }
            Err(_) => break None,
        }
    };
    let mut bytes = [0; 256];
    let received = remote.as_mut().and_then(|remote| {
        // Accept polls without blocking; stream reads must wait for handshake and shutdown.
        remote.set_nonblocking(false).ok()?;
        remote.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
        remote.read(&mut bytes).ok()
    });
    // Cancel even if transport startup fails, so a failed assertion cannot strand the worker.
    server.close_connection(close).await;
    let cancelled = completed.recv_timeout(Duration::from_secs(3)).unwrap();
    worker.await.unwrap();
    assert!(
        received.is_some_and(|count| count > 0),
        "named fetch did not reach the local remote"
    );
    assert_eq!(cancelled["error"]["message"], "RequestCancelled");
    match remote.unwrap().read(&mut bytes) {
        Ok(0) => {}
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::ConnectionReset | std::io::ErrorKind::ConnectionAborted
            ) => {}
        result => panic!("named fetch process retained its remote after cancellation: {result:?}"),
    }
    let mut next = server.connection();
    initialize(&server, &mut next).await;
    let status = call(
        &server,
        &mut next,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/status","params":{}}),
    )
    .await;
    assert!(status.get("error").is_none(), "{status}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_remote_rpcs_fetch_pull_and_push_against_a_local_bare_remote() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-git-remote-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    run_git(
        &root,
        &["init", "--bare", "--initial-branch=main", "origin.git"],
    );
    run_git(&root, &["clone", "origin.git", "dir"]);
    let dir = root.join("dir");
    run_git(&dir, &["config", "user.name", "Ash Test"]);
    run_git(&dir, &["config", "user.email", "ash@example.test"]);
    run_git(&dir, &["config", "core.autocrlf", "false"]);
    std::fs::write(dir.join("shared.txt"), "initial\n").unwrap();
    run_git(&dir, &["add", "shared.txt"]);
    run_git(&dir, &["commit", "-m", "initial"]);
    run_git(&dir, &["push", "--set-upstream", "origin", "main"]);
    run_git(&root, &["clone", "origin.git", "peer"]);
    let peer = root.join("peer");
    run_git(&peer, &["config", "user.name", "Ash Test"]);
    run_git(&peer, &["config", "user.email", "ash@example.test"]);
    run_git(&peer, &["config", "core.autocrlf", "false"]);

    let server = server()
        .await
        .with_git_root(dir_authorization(&dir, DirPermission::MutateRepository))
        .await
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    std::fs::write(peer.join("shared.txt"), "from peer\n").unwrap();
    run_git(&peer, &["add", "shared.txt"]);
    run_git(&peer, &["commit", "-m", "peer update"]);
    run_git(&peer, &["push"]);

    let fetched = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"git/fetch","params":{"mode":"default"}}),
    ).await;
    assert!(fetched.get("error").is_none(), "{fetched}");
    let pulled = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"git/pull","params":{}}),
    )
    .await;
    assert!(pulled.get("error").is_none(), "{pulled}");
    assert_eq!(
        std::fs::read_to_string(dir.join("shared.txt")).unwrap(),
        "from peer\n"
    );

    std::fs::write(dir.join("local.txt"), "from app server\n").unwrap();
    let staged = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":4,
            "method":"git/stage",
            "params":{"paths":["local.txt"]}
        }),
    )
    .await;
    assert!(staged.get("error").is_none(), "{staged}");
    let committed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":5,
            "method":"git/commit",
            "params":{"message":"app server update"}
        }),
    )
    .await;
    assert!(committed.get("error").is_none(), "{committed}");
    let pushed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"git/push","params":{}}),
    )
    .await;
    assert!(pushed.get("error").is_none(), "{pushed}");
    run_git(&peer, &["pull", "--ff-only"]);
    assert_eq!(
        std::fs::read_to_string(peer.join("local.txt")).unwrap(),
        "from app server\n"
    );
    run_git(&dir, &["remote", "set-url", "origin", "../missing.git"]);
    for (index, operation) in [
        serde_json::json!({"kind":"fetch","mode":"all"}),
        serde_json::json!({"kind":"pull","mode":"configured"}),
        serde_json::json!({"kind":"push","expectedHead":pushed["result"]["status"]["head"]}),
    ]
    .into_iter()
    .enumerate()
    {
        let failed = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":100+index,"method":"git/transport",
                "params":{"operationId":format!("failure-{index}"),
                    "transport":ash_app_server_protocol::protocol::git::GitTransportOptionsDto::default(),"operation":operation}}),
        ).await;
        assert_eq!(failed["error"]["code"], -32061, "{failed}");
        assert_eq!(failed["error"]["data"]["kind"], "GitOperationFailed");
        let message = failed["error"]["message"].as_str().unwrap();
        assert!(message.contains("missing.git"), "{failed}");
        assert!(message.contains("exit code"), "{failed}");
    }
    run_git(
        &dir,
        &[
            "remote",
            "set-url",
            "origin",
            "https://github.com/example/ash.git",
        ],
    );
    let graph = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":7,"method":"git/graph","params":{"limit":50}}),
    )
    .await;
    assert!(graph.get("error").is_none(), "{graph}");
    assert!(
        graph["result"]["references"]
            .as_array()
            .unwrap()
            .iter()
            .any(|reference| {
                reference["name"] == "origin/main"
                    && reference["kind"] == "remoteBranch"
                    && reference["remoteName"] == "origin"
            })
    );
    assert_eq!(graph["result"]["remotes"][0]["name"], "origin");
    assert_eq!(
        graph["result"]["remotes"][0]["identity"]["provider"],
        "github"
    );
    let graph_page = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":8,"method":"git/graph","params":{"limit":1}}),
    )
    .await;
    assert!(graph_page.get("error").is_none(), "{graph_page}");
    assert_eq!(graph_page["result"]["commits"].as_array().unwrap().len(), 1);
    assert_eq!(graph_page["result"]["hasMore"], true);
    let cursor = graph_page["result"]["nextCursor"]
        .as_str()
        .expect("graph continuation cursor");
    let graph_tail = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":9,"method":"git/graph","params":{"limit":50,"cursor":cursor}}),
    ).await;
    assert!(graph_tail.get("error").is_none(), "{graph_tail}");
    assert_eq!(graph_tail["result"]["hasMore"], false);
    assert!(graph_tail["result"]["nextCursor"].is_null());

    let committed_object_id = committed["result"]["objectId"]
        .as_str()
        .expect("committed object id");
    let commit_changes = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":10,
            "method":"git/commitChanges",
            "params":{"objectId":committed_object_id}
        }),
    )
    .await;
    assert!(commit_changes.get("error").is_none(), "{commit_changes}");
    assert!(commit_changes["result"]["parentObjectId"].is_string());
    assert!(
        commit_changes["result"]["changes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|change| change["path"] == "local.txt" && change["status"] == "added")
    );
    let commit_file = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":11,
            "method":"git/commitFile",
            "params":{"objectId":committed_object_id,"path":"local.txt"}
        }),
    )
    .await;
    assert!(commit_file.get("error").is_none(), "{commit_file}");
    assert_eq!(commit_file["result"]["original"]["kind"], "missing");
    assert_eq!(commit_file["result"]["modified"]["kind"], "text");
    assert_eq!(
        commit_file["result"]["modified"]["text"],
        "from app server\n"
    );

    let message = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":12,"method":"git/commitMessage","params":{"objectId":committed_object_id}}),
    ).await;
    assert_eq!(message["result"]["message"], "app server update");
    let details = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":120,"method":"git/commitDetails","params":{"objectId":committed_object_id}}),
    ).await;
    assert!(details.get("error").is_none(), "{details}");
    assert_eq!(details["result"]["message"], "app server update");
    assert_eq!(details["result"]["authorName"], "Ash Test");
    assert_eq!(
        details["result"]["statistics"],
        serde_json::json!({"files":1,"additions":1,"deletions":0})
    );
    let output = std::process::Command::new("git")
        .current_dir(&dir)
        .args(["rev-parse", "HEAD~2"])
        .output()
        .unwrap();
    assert!(output.status.success());
    let base = String::from_utf8(output.stdout).unwrap().trim().to_string();
    let compared = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":13,"method":"git/compareChanges","params":{"objectId":committed_object_id,"baseReference":base,"mode":"direct"}}),
    ).await;
    assert!(compared.get("error").is_none(), "{compared}");
    assert_eq!(compared["result"]["baseObjectId"], base.trim());
    let file = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":14,"method":"git/commitFile","params":{"objectId":committed_object_id,"path":"local.txt","parentObjectId":base.trim()}}),
    ).await;
    assert_eq!(file["result"]["original"]["kind"], "missing");
    assert_eq!(file["result"]["modified"]["text"], "from app server\n");

    let earlier_shared = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":15,"method":"git/commitFile","params":{"objectId":committed_object_id,"path":"shared.txt","parentObjectId":base}}),
    ).await;
    assert_eq!(earlier_shared["result"]["original"]["text"], "initial\n");
    assert_eq!(earlier_shared["result"]["modified"]["text"], "from peer\n");
    let merge_base = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":16,"method":"git/compareChanges","params":{"objectId":committed_object_id,"baseReference":base,"mode":"mergeBase"}}),
    ).await;
    assert_eq!(merge_base["result"]["baseObjectId"], base);
    for (id, params) in [
        (
            17,
            serde_json::json!({"objectId":committed_object_id,"baseReference":"--help","mode":"direct"}),
        ),
        (
            18,
            serde_json::json!({"objectId":"HEAD","baseReference":base,"mode":"direct"}),
        ),
        (
            19,
            serde_json::json!({"objectId":committed_object_id,"baseReference":base,"mode":"unknown"}),
        ),
    ] {
        let rejected = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":"git/compareChanges","params":params}),
        ).await;
        assert!(rejected.get("error").is_some(), "{rejected}");
    }

    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_change_file_rpc_preserves_head_index_and_worktree_sides() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-git-change-file-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    run_git(&root, &["init"]);
    run_git(&root, &["config", "user.name", "Ash Test"]);
    run_git(&root, &["config", "user.email", "ash@example.test"]);
    std::fs::write(root.join("tracked.txt"), "from head\n").unwrap();
    run_git(&root, &["add", "tracked.txt"]);
    run_git(&root, &["commit", "-m", "initial"]);
    std::fs::write(root.join("tracked.txt"), "from index\n").unwrap();
    run_git(&root, &["add", "tracked.txt"]);
    std::fs::write(root.join("tracked.txt"), "from working tree\n").unwrap();

    let server = server()
        .await
        .with_git_root(dir_authorization(&root, DirPermission::InspectRepository))
        .await
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let staged = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"git/changeFile",
            "params":{"path":"tracked.txt","comparison":"staged"}
        }),
    )
    .await;
    assert!(staged.get("error").is_none(), "{staged}");
    assert_eq!(staged["result"]["original"]["text"], "from head\n");
    assert_eq!(staged["result"]["modified"]["text"], "from index\n");

    let unstaged = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":3,
            "method":"git/changeFile",
            "params":{"path":"tracked.txt","comparison":"unstaged"}
        }),
    )
    .await;
    assert!(unstaged.get("error").is_none(), "{unstaged}");
    assert_eq!(unstaged["result"]["original"]["text"], "from index\n");
    assert_eq!(
        unstaged["result"]["modified"]["text"],
        "from working tree\n"
    );

    std::fs::write(root.join("tracked.txt"), "new working tree\n").unwrap();
    let refreshed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"git/changeFile",
            "params":{"path":"tracked.txt","comparison":"unstaged"}
        }),
    )
    .await;
    assert_eq!(refreshed["result"]["original"]["text"], "from index\n");
    assert_eq!(
        refreshed["result"]["modified"]["text"],
        "new working tree\n"
    );

    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_change_files_rpc_preserves_order_freshness_and_rejects_partial_or_unbounded_reads() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    run_git(&root, &["init"]);
    run_git(&root, &["config", "user.name", "Ash Test"]);
    run_git(&root, &["config", "user.email", "ash@example.test"]);
    for name in ["first.txt", "second.txt"] {
        std::fs::write(root.join(name), format!("HEAD {name}\n")).unwrap();
    }
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "initial"]);
    for name in ["first.txt", "second.txt"] {
        std::fs::write(root.join(name), format!("INDEX {name}\n")).unwrap();
    }
    run_git(&root, &["add", "."]);
    for name in ["first.txt", "second.txt"] {
        std::fs::write(root.join(name), format!("WORKTREE {name}\n")).unwrap();
    }
    let server = server()
        .await
        .with_git_root(dir_authorization(&root, DirPermission::InspectRepository))
        .await
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    for (index, (comparison, before, after)) in [
        ("staged", "HEAD", "INDEX"),
        ("unstaged", "INDEX", "WORKTREE"),
    ]
    .into_iter()
    .enumerate()
    {
        let response = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":index + 2, "method":"git/changeFiles",
                "params":{"paths":["second.txt","first.txt"], "comparison":comparison}
            }),
        )
        .await;
        assert!(response.get("error").is_none(), "{response}");
        for (index, name) in ["second.txt", "first.txt"].iter().enumerate() {
            assert_eq!(
                response["result"]["files"][index]["original"]["text"],
                format!("{before} {name}\n")
            );
            assert_eq!(
                response["result"]["files"][index]["modified"]["text"],
                format!("{after} {name}\n")
            );
        }
    }
    std::fs::write(root.join("first.txt"), "fresh\n").unwrap();
    let fresh = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"git/changeFiles",
            "params":{"paths":["first.txt"], "comparison":"unstaged"}
        }),
    )
    .await;
    assert_eq!(fresh["result"]["files"][0]["modified"]["text"], "fresh\n");
    for (index, paths) in [
        vec![],
        vec!["first.txt"; 17],
        vec!["../outside"],
        vec!["first.txt", "missing.txt"],
    ]
    .into_iter()
    .enumerate()
    {
        let response = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":index + 5, "method":"git/changeFiles",
                "params":{"paths":paths, "comparison":"unstaged"}
            }),
        )
        .await;
        assert!(response.get("error").is_some(), "{response}");
        assert_ne!(response["error"]["message"], "InvalidRequest", "{response}");
        assert!(
            response.get("result").is_none(),
            "No partial comparisons may escape a failed batch"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_change_file_rpc_preserves_renames_and_rejects_sources_outside_the_grant() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    std::fs::create_dir(root.join("nested")).unwrap();
    run_git(&root, &["init"]);
    run_git(&root, &["config", "user.name", "Ash Test"]);
    run_git(&root, &["config", "user.email", "ash@example.test"]);
    std::fs::write(root.join("old.txt"), "original content\n").unwrap();
    run_git(&root, &["add", "."]);
    run_git(&root, &["commit", "-m", "initial"]);
    run_git(&root, &["mv", "old.txt", "nested/renamed.txt"]);
    for (grant_root, path, allowed) in [
        (root.clone(), "nested/renamed.txt", true),
        (root.join("nested"), "renamed.txt", false),
    ] {
        let server = server()
            .await
            .with_git_root(dir_authorization(
                &grant_root,
                DirPermission::InspectRepository,
            ))
            .await
            .unwrap();
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let batch = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":3, "method":"git/changeFiles",
                "params":{"paths":[path], "comparison":"staged"}
            }),
        )
        .await;
        if allowed {
            assert!(batch.get("error").is_none(), "{batch}");
            assert_eq!(
                batch["result"]["files"][0]["original"]["text"],
                "original content\n"
            );
        } else {
            assert!(batch.get("error").is_some(), "{batch}");
        }
        let result = call(
            &server,
            &mut connection,
            serde_json::json!({
                "jsonrpc":"2.0", "id":2, "method":"git/changeFile",
                "params":{"path":path,"comparison":"staged"}
            }),
        )
        .await;
        if allowed {
            assert!(result.get("error").is_none(), "{result}");
            assert_eq!(result["result"]["original"]["text"], "original content\n");
            assert_eq!(result["result"]["modified"]["text"], "original content\n");
        } else {
            assert!(result.get("error").is_some(), "{result}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_conflict_rpc_reads_stages_and_completes_only_the_selected_state() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-git-conflict-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    run_git(&root, &["init", "-b", "main"]);
    run_git(&root, &["config", "user.name", "Ash Test"]);
    run_git(&root, &["config", "user.email", "ash@example.test"]);
    std::fs::write(root.join("tracked.txt"), "base\n").unwrap();
    run_git(&root, &["add", "tracked.txt"]);
    run_git(&root, &["commit", "-m", "base"]);
    run_git(&root, &["switch", "-c", "topic"]);
    std::fs::write(root.join("tracked.txt"), "incoming\n").unwrap();
    run_git(&root, &["commit", "-am", "incoming"]);
    run_git(&root, &["switch", "main"]);
    std::fs::write(root.join("tracked.txt"), "current\n").unwrap();
    run_git(&root, &["commit", "-am", "current"]);
    let merge = std::process::Command::new("git")
        .current_dir(&root)
        .args(["merge", "topic"])
        .output()
        .unwrap();
    assert!(!merge.status.success());

    let server = server()
        .await
        .with_git_root(dir_authorization(&root, DirPermission::MutateRepository))
        .await
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let file = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":2, "method":"git/conflictFile", "params":{"path":"tracked.txt"}
        }),
    )
    .await;
    assert!(file.get("error").is_none(), "{file}");
    assert_eq!(file["result"]["base"]["text"], "base\n");
    assert_eq!(file["result"]["current"]["text"], "current\n");
    assert_eq!(file["result"]["incoming"]["text"], "incoming\n");
    let stage_ids = file["result"]["stageIds"].clone();
    assert_eq!(stage_ids.as_array().unwrap().len(), 3);

    std::fs::write(root.join("tracked.txt"), "resolved\n").unwrap();
    let saved = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":5, "method":"git/conflictFile", "params":{"path":"tracked.txt"}
        }),
    )
    .await;
    assert!(saved.get("error").is_none(), "{saved}");
    let result_object_id = saved["result"]["resultObjectId"].clone();
    assert_ne!(file["result"]["resultObjectId"], result_object_id);
    let stale = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":3, "method":"git/completeConflict",
            "params":{"path":"tracked.txt", "expectedStageIds":[null,null,null], "expectedResultObjectId":result_object_id, "resolution":{"kind":"edited","text":"resolved\n"}}
        }),
    ).await;
    assert!(stale.get("error").is_some(), "{stale}");
    let stale_result = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":6, "method":"git/completeConflict",
            "params":{"path":"tracked.txt", "expectedStageIds":stage_ids, "expectedResultObjectId":file["result"]["resultObjectId"], "resolution":{"kind":"edited","text":"resolved\n"}}
        }),
    ).await;
    assert_eq!(stale_result["error"]["message"], "GitConflictChanged");
    let completed = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"git/completeConflict",
            "params":{"path":"tracked.txt", "expectedStageIds":stage_ids, "expectedResultObjectId":result_object_id, "resolution":{"kind":"edited","text":"resolved\n"}}
        }),
    ).await;
    assert!(completed.get("error").is_none(), "{completed}");
    assert_eq!(
        completed["result"]["status"]["changes"][0]["conflicted"],
        false
    );
    let index = std::process::Command::new("git")
        .current_dir(&root)
        .args(["show", ":tracked.txt"])
        .output()
        .unwrap();
    assert_eq!(index.stdout, b"resolved\n");

    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_watcher_publishes_external_repository_changes() {
    let root = std::env::temp_dir().join(format!(
        "ash-app-server-git-watch-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos(),
    ));
    std::fs::create_dir_all(&root).unwrap();
    run_git(&root, &["init"]);
    run_git(&root, &["config", "user.name", "Ash Test"]);
    run_git(&root, &["config", "user.email", "ash@example.test"]);
    std::fs::write(root.join("tracked.txt"), "initial\n").unwrap();
    run_git(&root, &["add", "tracked.txt"]);
    run_git(&root, &["commit", "-m", "initial"]);
    let server = server()
        .await
        .with_git_root(dir_authorization(&root, DirPermission::MutateRepository))
        .await
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let initial = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0",
            "id":2,
            "method":"git/status",
            "params":{}
        }),
    )
    .await;
    let initial_revision = initial["result"]["revision"].as_u64().unwrap();
    server.drain_notifications(&mut connection);

    std::fs::write(root.join("tracked.txt"), "external change\n").unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    let mut observed = None;
    while std::time::Instant::now() < deadline {
        // Wait for the real subscription to report one external edit. Repeated writes can
        // obscure the observed snapshot and make this test depend on host scheduling speed.
        thread::sleep(Duration::from_millis(50));
        for raw in server.drain_notifications(&mut connection) {
            let notification: serde_json::Value = serde_json::from_str(&raw).unwrap();
            if notification["method"] == "git/statusChanged"
                && notification["params"]["status"]["revision"]
                    .as_u64()
                    .is_some_and(|revision| revision > initial_revision)
            {
                observed = Some(notification);
                break;
            }
        }
        if observed.is_some() {
            break;
        }
    }

    let observed = observed.expect("Git watcher should publish a changed dir status");
    assert_eq!(
        observed["params"]["status"]["changes"][0]["path"],
        "tracked.txt"
    );
    drop(server);
    std::fs::remove_dir_all(root).unwrap();
}

fn run_git(root: &std::path::Path, args: &[&str]) {
    let output = std::process::Command::new("git")
        .current_dir(root)
        .args(args)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr),
    );
}

fn dir_authorization(root: &std::path::Path, permission: DirPermission) -> Authorization {
    ash_file_access::Grant::for_environment(
        Dir::open_local(root).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([permission]),
    )
    .authorize(permission)
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn custom_provider_order_survives_edits_and_remove_cleans_only_its_secret() {
    let directory = tempfile::tempdir().unwrap();
    let store = Arc::new(ConfigStore::open(directory.path().join("config.sqlite3")).unwrap());
    let secrets = Arc::new(MemorySecretStore::default());
    let registry = model_provider_info::ProviderConfigRegistry::builtin();
    let credentials = Arc::new(ash_model_provider::ProviderCredentialService::new(
        registry,
        secrets.clone(),
    ));
    let server = server()
        .await
        .with_config_store(store.clone())
        .with_provider_credentials(credentials.clone());
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    for (revision, id, name) in [
        (0, "custom-a", "Zulu"),
        (1, "custom-b", "Alpha"),
        (2, "custom-a", "Renamed"),
    ] {
        let reply = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":revision+2,"method":"provider/configure","params":{"commandId":format!("configure-{revision}"),"expectedRevision":revision,"config":{"provider":id,"connection":id,"baseUrl":"https://example.test/v1","custom":{"name":name,"protocol":"anthropicMessages","order":999}}}}),
        ).await;
        assert!(reply.get("error").is_none(), "{reply}");
    }
    let snapshot = store.read_snapshot().unwrap();
    assert_eq!(
        snapshot.values.connections[&ash_protocol::ModelConnectionId::new("custom-a").unwrap()]
            .custom
            .as_ref()
            .unwrap()
            .order,
        1
    );
    assert_eq!(
        snapshot.values.connections[&ash_protocol::ModelConnectionId::new("custom-b").unwrap()]
            .custom
            .as_ref()
            .unwrap()
            .order,
        2
    );
    let configured = credentials
        .with_configs(snapshot.values.connections.values())
        .unwrap();
    let id = ash_protocol::ModelConnectionId::new("custom-a").unwrap();
    configured
        .set_api_key(
            &ash_protocol::ModelConnectionId::new(id.as_str()).unwrap(),
            b"removed-key".to_vec(),
        )
        .unwrap();
    let builtin = ash_protocol::ProviderId::new("openai").unwrap();
    configured
        .set_api_key(
            &ash_protocol::ModelConnectionId::new(builtin.as_str()).unwrap(),
            b"keep-key".to_vec(),
        )
        .unwrap();
    let removed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"provider/remove","params":{"commandId":"remove-custom","expectedRevision":3,"connection":"custom-a"}}),
    ).await;
    assert!(removed.get("error").is_none(), "{removed}");
    assert!(
        secrets
            .load(&ash_model_provider::provider_api_key_secret_key(
                &ash_protocol::ModelConnectionId::new(id.as_str()).unwrap()
            ))
            .unwrap()
            .is_none()
    );
    assert!(
        secrets
            .load(&ash_model_provider::provider_api_key_secret_key(
                &ash_protocol::ModelConnectionId::new(builtin.as_str()).unwrap()
            ))
            .unwrap()
            .is_some()
    );
    assert!(
        !store
            .read_snapshot()
            .unwrap()
            .values
            .connections
            .contains_key(&id)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_identity_spans_tasks_forks_and_replacement_through_rpc() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let first = create_session(&server, &mut connection, 2, "identity-first").await;
    let session_id = first["result"]["session"]["sessionId"].as_str().unwrap();
    let root_id = first["result"]["session"]["threads"][0]["threadId"]
        .as_str()
        .unwrap();
    let root = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":3, "method":"session/thread/read",
            "params":{"sessionId":session_id,"threadId":root_id}
        }),
    )
    .await;
    let agent_id = root["result"]["thread"]["agentId"].as_str().unwrap();
    let second = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":4, "method":"session/create",
            "params":{"commandId":"identity-second","title":"another task","access":"workspace", "executionTarget":null,"agentId":agent_id}
        }),
    ).await;
    assert!(second.get("error").is_none(), "{second}");
    assert_ne!(second["result"]["session"]["sessionId"], session_id);
    let fork = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":5, "method":"session/request",
            "params":{"commandId":"identity-fork","sessionId":session_id,"request":{"type":"forkThread","parentThreadId":root_id,"title":"fork"}}
        }),
    ).await;
    assert!(fork.get("error").is_none(), "{fork}");
    let archived = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":6, "method":"session/request",
            "params":{"commandId":"identity-archive","sessionId":session_id,"request":{"type":"archive"}}
        }),
    ).await;
    assert!(archived.get("error").is_none(), "{archived}");
    let replacement_request = serde_json::json!({
        "jsonrpc":"2.0", "id":7, "method":"session/request",
        "params":{"commandId":"identity-replace","sessionId":session_id,"request":{"type":"replaceThread","sourceThreadId":root_id,"title":"replacement"}}
    });
    let replaced = call(&server, &mut connection, replacement_request.clone()).await;
    assert!(replaced.get("error").is_none(), "{replaced}");
    let mut retry = replacement_request;
    retry["id"] = serde_json::json!(10);
    let replayed = call(&server, &mut connection, retry).await;
    assert!(replayed.get("error").is_none(), "{replayed}");
    assert_eq!(replayed["result"], replaced["result"]);
    let agent = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":8, "method":"agent/read", "params":{"agentId":agent_id}
        }),
    )
    .await;
    let branches = agent["result"]["threads"].as_array().unwrap();
    assert_eq!(branches.len(), 4);
    assert_eq!(agent["result"]["agentId"], agent_id);
    assert!(
        branches
            .iter()
            .any(|branch| branch["origin"]["type"] == "replacement"
                && branch["origin"]["sourceThreadId"] == root_id)
    );
    let unknown = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0", "id":9, "method":"session/create",
            "params":{"commandId":"identity-unknown","title":"unknown","access":"workspace", "executionTarget":null,"agentId":"missing-agent"}
        }),
    ).await;
    assert!(unknown.get("error").is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn message_restore_interrupts_the_source_and_replays_without_interrupting_later_work() {
    let server = server().await;
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let created = create_session(&server, &mut connection, 2, "restore-session").await;
    let session = created["result"]["session"]["sessionId"].as_str().unwrap();
    let source = ash_protocol::ThreadId::new(session).unwrap();
    let start = async |command: &str| {
        server
            .threads()
            .start_turn(
                &source,
                StartTurnRequest {
                    context_policy: Default::default(),
                    advisor: None,
                    command_id: ash_protocol::CommandId::new(command).unwrap(),
                    expected_sequence: core_api::SequenceExpectation::Any,
                    model: None,
                    reasoning_effort: None,
                    kind: Default::default(),
                    instructions: ash_prompts::AGENT_INSTRUCTIONS.freeze(),
                    policy_revision: "test".into(),
                    approval_mode: ash_protocol::ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    tool_profile: None,
                    activated_skills: vec![],
                    input: vec![ash_protocol::UserInput::Text {
                        text: command.into(),
                    }],
                },
            )
            .await
            .unwrap()
    };
    let first = start("active").await;
    let checkpoints = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"session/thread/checkpoints","params":{"sessionId":session,"threadId":source}}),
    ).await;
    let item = checkpoints["result"]["checkpoints"][0]["itemId"]
        .as_str()
        .unwrap();
    let restore = |id| serde_json::json!({"jsonrpc":"2.0","id":id,"method":"session/request","params":{"sessionId":session,"commandId":"restore-active","request":{"type":"restoreMessage","threadId":source,"itemId":item,"boundary":"after","title":"restored"}}});
    let restored = call(&server, &mut connection, restore(4)).await;
    assert!(restored.get("error").is_none(), "{restored}");
    let current = server.threads().read_thread(&source).await.unwrap();
    assert_eq!(current.turns[0].turn_id, first.turn_id);
    assert_eq!(current.turns[0].status, TurnStatus::Interrupted);
    let branch = server
        .threads()
        .read_thread(
            &ash_protocol::ThreadId::new(restored["result"]["value"]["threadId"].as_str().unwrap())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(branch.agent_id, current.agent_id);
    assert_eq!(branch.items, current.items);
    assert_eq!(branch.turns[0].status, TurnStatus::Interrupted);
    let later = start("later work").await;
    let replay = call(&server, &mut connection, restore(5)).await;
    assert!(replay.get("error").is_none(), "{replay}");
    assert_eq!(
        replay["result"]["value"]["threadId"],
        restored["result"]["value"]["threadId"]
    );
    assert!(
        server
            .threads()
            .read_thread(&source)
            .await
            .unwrap()
            .turns
            .iter()
            .any(|turn| turn.turn_id == later.turn_id && turn.status != TurnStatus::Interrupted)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn filesystem_rpc_enforces_file_permissions_and_revocation() {
    for permission in [
        ash_file_access::Permission::ReadFiles,
        ash_file_access::Permission::BrowseFiles,
        ash_file_access::Permission::WriteFiles,
    ] {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("file"), "old").unwrap();
        let grant = ash_file_access::Grant::for_environment(
            Dir::open_local(root.path()).unwrap(),
            ash_file_access::GrantSource::ExplicitUser,
            ash_file_access::Permissions::new([permission]),
        );
        let server =
            server()
                .await
                .with_file_system(Arc::new(ash_file_system::LocalFileSystem::new(
                    grant.clone(),
                )));
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        for (index, method, params, required) in [
            (
                2,
                "fs/readFile",
                serde_json::json!({"path":"file"}),
                ash_file_access::Permission::ReadFiles,
            ),
            (
                3,
                "fs/readDirectory",
                serde_json::json!({"path":""}),
                ash_file_access::Permission::BrowseFiles,
            ),
            (
                7,
                "fs/readPathCaseSensitivity",
                serde_json::json!({"path":"file"}),
                ash_file_access::Permission::BrowseFiles,
            ),
            (
                4,
                "fs/writeFile",
                serde_json::json!({"path":"file", "content":"new"}),
                ash_file_access::Permission::WriteFiles,
            ),
            (
                6,
                "fs/createDirectory",
                serde_json::json!({"path":"new-folder"}),
                ash_file_access::Permission::WriteFiles,
            ),
        ] {
            let response = call(
                &server,
                &mut connection,
                serde_json::json!({"jsonrpc":"2.0", "id":index, "method":method, "params":params}),
            )
            .await;
            assert_eq!(
                response.get("error").is_none(),
                permission == required,
                "{method}: {response}"
            );
        }
        grant.revoke();
        let response = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0", "id":5, "method":"fs/readFile", "params":{"path":"file"}}),
        ).await;
        assert!(response.get("error").is_some());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn instruction_list_and_explicit_attachment_use_current_authorized_files() {
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir(root.path().join("instructions")).unwrap();
    let path = root.path().join("instructions/review.md");
    std::fs::write(&path, "---\nname: review\ndescription: API review\nload: on-demand\n---\nCheck public API compatibility.").unwrap();
    std::fs::write(
        root.path().join("instructions/bad.md"),
        "---\nload: unknown\n---\nBad rule",
    )
    .unwrap();
    let model = Arc::new(RecordingModel::default());
    let server =
        server_with_model(model.clone())
            .await
            .with_home(Arc::new(ash_home::AshHome::new(
                ash_utils_absolute_path::AbsolutePathBuf::from_absolute(root.path()).unwrap(),
            )));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let preview = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":12,"method":"instructions/list","params":{}}),
    )
    .await;
    assert_eq!(
        std::path::Path::new(
            preview["result"]["instructions"][0]["path"]
                .as_str()
                .unwrap()
        ),
        path
    );
    assert_eq!(
        preview["result"]["instructions"].as_array().unwrap().len(),
        1
    );
    assert!(server.threads.list_sessions().await.unwrap().is_empty());
    let session = create_session(&server, &mut connection, 2, "instruction-list-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let listed = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"instructions/list","params":{"sessionId":session_id}}),
    ).await;
    assert_eq!(
        std::path::Path::new(
            listed["result"]["instructions"][0]["path"]
                .as_str()
                .unwrap()
        ),
        path
    );
    assert_eq!(listed["result"]["instructions"][0]["load"], "onDemand");
    assert_eq!(listed["result"]["diagnostics"].as_array().unwrap().len(), 1);
    assert_eq!(
        std::path::Path::new(listed["result"]["diagnostics"][0]["path"].as_str().unwrap()),
        root.path().join("instructions/bad.md")
    );
    assert!(
        !listed
            .to_string()
            .contains("Check public API compatibility.")
    );
    let thread = create_thread(
        &server,
        &mut connection,
        4,
        "instruction-list-thread",
        session_id,
        1,
    )
    .await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let started = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"session/request","params":{"commandId":"attach-instruction","sessionId":session_id,"request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"instruction","path":path},{"type":"text","text":"Review this API"}]}}}),
    ).await;
    assert!(
        started["result"]["value"]["turnId"].is_string(),
        "{started}"
    );
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    assert!(model.requests.lock().unwrap()[0].input.iter().any(|item| matches!(item, InputItem::Message(message) if message.content.iter().any(|part| matches!(part, ContentPart::Text(text) if text.contains("Check public API compatibility."))))));
    {
        let requests = model.requests.lock().unwrap();
        let request = &requests[0];
        let product = request.instructions.as_deref().unwrap();
        assert!(product.contains("current user's explicit request takes precedence"));
        assert!(!product.contains("Check public API compatibility."));
        let text = serde_json::to_string(&request.input).unwrap();
        assert!(text.contains("activation="));
        assert!(text.contains("revision="));
        assert!(text.contains("scope="));
    }
    let rejected = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":6,"method":"session/request",
            "params":{"commandId":"outside-instruction","sessionId":session_id,"request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"instruction","path":root.path().join("private.md")},{"type":"text","text":"Review"}]}}
        }),
    ).await;
    assert_eq!(rejected["error"]["code"], -32602, "{rejected}");
    std::fs::remove_file(&path).unwrap();
    let rejected = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":7,"method":"session/request",
            "params":{"commandId":"deleted-instruction","sessionId":session_id,"request":{"type":"startTurn","expectedSequence":1,"threadId":thread_id,"input":[{"type":"instruction","path":path},{"type":"text","text":"Review"}]}}
        }),
    ).await;
    assert_eq!(rejected["error"]["code"], -32602, "{rejected}");
}

#[path = "execution_environment_tests.rs"]
mod execution_environment_tests;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn advisor_requests_are_typed_retry_safe_and_separate_from_worker_turns() {
    let backend = Arc::new(CountingStartBackend::default());
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let provider = ProviderId::new("openai").unwrap();
    let configured = config
        .apply(ash_config::ConfigCommandRequest {
            command_id: CommandId::new("configure-advisor-provider").unwrap(),
            expected_revision: ash_config::ConfigRevision::new(0),
            command: ash_config::UserConfigCommand::ConfigureConnection {
                connection: ash_protocol::ModelConnectionId::new(provider.clone().as_str())
                    .unwrap(),
                config: model_provider_info::ModelProviderConfig::new(provider.clone()),
            },
        })
        .unwrap();
    let default_selected = config
        .apply(ash_config::ConfigCommandRequest {
            command_id: CommandId::new("set-advisor-default").unwrap(),
            expected_revision: configured.revision,
            command: ash_config::UserConfigCommand::UpdatePreferences(
                ash_config::PreferencesUpdate {
                    advisor: ash_protocol::Patch::Value(ash_protocol::AdvisorConfig::new(
                        ModelRef::new(provider, ModelId::new("reviewer").unwrap()),
                    )),
                    ..Default::default()
                },
            ),
        })
        .unwrap();
    let server = server()
        .await
        .with_config_store(config.clone())
        .with_turn_backend(backend.clone());
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "advisor-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let thread = create_thread(&server, &mut connection, 3, "advisor-thread", session_id, 1).await;
    let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
    let request = |id: u64, command: &str, body: serde_json::Value| serde_json::json!({"jsonrpc":"2.0","id":id,"method":"session/request","params":{"commandId":command,"sessionId":session_id,"request":body}});
    let mut off = request(
        4,
        "off",
        serde_json::json!({"type":"configureAdvisor","threadId":thread_id,"expectedSequence":1,"selection":{"type":"off"}}),
    );
    let changed = call(&server, &mut connection, off.clone()).await;
    assert_eq!(changed["result"]["type"], "advisorConfigured");
    off["id"] = serde_json::json!(5);
    let retry = call(&server, &mut connection, off).await;
    assert_eq!(
        retry["result"], changed["result"],
        "configuration retry must return the original receipt: {retry}"
    );
    let id = ash_protocol::ThreadId::new(thread_id).unwrap();
    let sequence = server
        .threads()
        .configure_advisor(
            &id,
            ash_protocol::CommandId::new("select").unwrap(),
            core_api::SequenceExpectation::Any,
            ash_protocol::AdvisorSelection::Model {
                config: ash_protocol::AdvisorConfig::new(ash_protocol::ModelRef {
                    provider: ash_protocol::ProviderId::new("test").unwrap(),
                    model: ash_protocol::ModelId::new("advisor").unwrap(),
                }),
            },
        )
        .await
        .unwrap();
    let replayed = call(
        &server,
        &mut connection,
        request(
            6,
            "select",
            serde_json::json!({
                "type":"configureAdvisor", "threadId":thread_id, "expectedSequence":1,
                "selection":{"type":"model", "config":{"model":{"provider":"test", "model":"advisor"}}}
            }),
        ),
    ).await;
    assert_eq!(
        replayed["result"]["value"]["sequence"], sequence,
        "retry must use its receipt even if the model is no longer in the catalog: {replayed}"
    );
    let off_sequence = server
        .threads()
        .configure_advisor(
            &id,
            CommandId::new("legacy-off").unwrap(),
            core_api::SequenceExpectation::Any,
            ash_protocol::AdvisorSelection::Off,
        )
        .await
        .unwrap();
    let mut disabled = ash_protocol::AdvisorConfig::new(ModelRef::new(
        ProviderId::new("openai").unwrap(),
        ModelId::new("reviewer").unwrap(),
    ));
    disabled.enabled = false;
    let disabled_result = config
        .apply(ash_config::ConfigCommandRequest {
            command_id: CommandId::new("disable-advisor-default").unwrap(),
            expected_revision: default_selected.revision,
            command: ash_config::UserConfigCommand::UpdatePreferences(
                ash_config::PreferencesUpdate {
                    advisor: ash_protocol::Patch::Value(disabled.clone()),
                    ..Default::default()
                },
            ),
        })
        .unwrap();
    let rejected = call(
        &server,
        &mut connection,
        request(
            70,
            "disabled-ask",
            serde_json::json!({"type":"consultAdvisor","threadId":thread_id,"expectedSequence":off_sequence,"question":"Check cancellation"}),
        ),
    ).await;
    assert_eq!(
        rejected["error"]["data"]["kind"], "AdvisorDisabled",
        "{rejected}"
    );
    let explicit_session = create_session(&server, &mut connection, 71, "disabled-session").await;
    let explicit_session_id = explicit_session["result"]["session"]["sessionId"]
        .as_str()
        .unwrap();
    let explicit = create_thread(
        &server,
        &mut connection,
        72,
        "disabled-thread",
        explicit_session_id,
        1,
    )
    .await;
    let explicit_id = explicit["result"]["value"]["threadId"].as_str().unwrap();
    let explicit_thread_id = ash_protocol::ThreadId::new(explicit_id).unwrap();
    let explicit_sequence = server
        .threads()
        .configure_advisor(
            &explicit_thread_id,
            CommandId::new("explicit-advisor").unwrap(),
            core_api::SequenceExpectation::Any,
            ash_protocol::AdvisorSelection::Model {
                config: ash_protocol::AdvisorConfig::new(ModelRef::new(
                    ProviderId::new("openai").unwrap(),
                    ModelId::new("reviewer").unwrap(),
                )),
            },
        )
        .await
        .unwrap();
    let ordinary = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":73,"method":"session/request",
            "params":{"commandId":"disabled-ordinary","sessionId":explicit_session_id,"request":{
                "type":"startTurn","threadId":explicit_id,"expectedSequence":explicit_sequence,
                "input":[{"type":"text","text":"Review this"}]
            }}
        }),
    )
    .await;
    assert_eq!(ordinary["result"]["type"], "turn", "{ordinary}");
    let ordinary_thread = server
        .threads()
        .read_thread(&explicit_thread_id)
        .await
        .unwrap();
    assert!(ordinary_thread.turns[0].advisor.is_none());
    config
        .apply(ash_config::ConfigCommandRequest {
            command_id: CommandId::new("reenable-advisor-default").unwrap(),
            expected_revision: disabled_result.revision,
            command: ash_config::UserConfigCommand::UpdatePreferences(
                ash_config::PreferencesUpdate {
                    advisor: ash_protocol::Patch::Value(ash_protocol::AdvisorConfig {
                        enabled: true,
                        ..disabled
                    }),
                    ..Default::default()
                },
            ),
        })
        .unwrap();
    let mut ask = request(
        7,
        "ask",
        serde_json::json!({"type":"consultAdvisor","threadId":thread_id,"expectedSequence":off_sequence,"question":"Check cancellation"}),
    );
    let accepted = call(&server, &mut connection, ask.clone()).await;
    assert_eq!(accepted["result"]["type"], "turn", "{accepted}");
    ask["id"] = serde_json::json!(8);
    assert_eq!(
        call(&server, &mut connection, ask).await["result"],
        accepted["result"]
    );
    assert_eq!(backend.starts.load(Ordering::Relaxed), 2);
    let state = server.threads().read_thread(&id).await.unwrap();
    assert_eq!(state.turns[0].kind, ash_protocol::TurnKind::Advisor);
    assert_eq!(
        state.turns[0]
            .advisor
            .as_ref()
            .unwrap()
            .model
            .as_ref()
            .unwrap()
            .model
            .as_str(),
        "reviewer"
    );
    let conflicting = call(
        &server,
        &mut connection,
        request(
            9,
            "ask",
            serde_json::json!({"type":"startTurn","threadId":thread_id,"expectedSequence":off_sequence,"input":[{"type":"text","text":"Check cancellation"}]}),
        ),
    ).await;
    assert!(conflicting.get("error").is_some());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_subscription_login_preserves_connection_selection() {
    struct Driver {
        provider: &'static str,
        method: ash_login::LoginMethod,
    }
    #[async_trait::async_trait]
    impl InteractiveLoginDriver for Driver {
        fn provider_id(&self) -> &'static str {
            self.provider
        }
        async fn read_account(&self) -> Result<Option<AccountSnapshot>, LoginError> {
            Ok(None)
        }
        async fn begin(&self, request: BeginLoginRequest) -> Result<BeginLogin, LoginError> {
            assert_eq!(request.method, self.method);
            if matches!(
                request.method,
                ash_login::LoginMethod::BigModelBrowser | ash_login::LoginMethod::ZaiBrowser
            ) {
                Ok(BeginLogin::Browser {
                    login_id: request.login_id,
                    authorization_url: "https://zcode.z.ai/authorize".into(),
                })
            } else {
                Ok(BeginLogin::DeviceCode {
                    login_id: request.login_id,
                    verification_url: "https://auth.example.test/device".into(),
                    user_code: "SUBSCRIPTION-CODE".into(),
                })
            }
        }
        async fn cancel(&self, _: &LoginId) -> Result<CancelLoginOutcome, LoginError> {
            Ok(CancelLoginOutcome::Cancelled)
        }
        async fn logout(&self, _: &AccountRef) -> Result<(), LoginError> {
            Ok(())
        }
    }
    for (provider, method, rpc_method) in [
        (
            "xai-subscription",
            ash_login::LoginMethod::XaiDeviceCode,
            "xaiDeviceCode",
        ),
        (
            "kimi-subscription",
            ash_login::LoginMethod::KimiDeviceCode,
            "kimiDeviceCode",
        ),
        (
            "bigmodel-coding-plan",
            ash_login::LoginMethod::BigModelBrowser,
            "bigModelBrowser",
        ),
        (
            "zai-coding-plan",
            ash_login::LoginMethod::ZaiBrowser,
            "zaiBrowser",
        ),
    ] {
        let profile = tempfile::tempdir().unwrap();
        let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
        let server = server()
            .await
            .with_config_store(config.clone())
            .with_login_service(Arc::new(
                LoginService::new(Arc::new(Driver {
                    provider,
                    method: method.clone(),
                }))
                .await
                .unwrap(),
            ));
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        for id in 2..4 {
            let response = call(
                &server,
                &mut connection,
                serde_json::json!({"jsonrpc":"2.0","id":id,"method":"account/login/start","params":{"method":{"type":rpc_method}}}),
            ).await;
            if matches!(
                method,
                ash_login::LoginMethod::BigModelBrowser | ash_login::LoginMethod::ZaiBrowser
            ) {
                assert_eq!(
                    response["result"]["authorizationUrl"],
                    "https://zcode.z.ai/authorize"
                );
            } else {
                assert_eq!(
                    response["result"]["userCode"], "SUBSCRIPTION-CODE",
                    "{response}"
                );
            }
            let cancelled = call(
                &server,
                &mut connection,
                serde_json::json!({"jsonrpc":"2.0","id":id+2,"method":"account/login/cancel","params":{"loginId":response["result"]["loginId"]}}),
            ).await;
            assert_eq!(cancelled["result"]["status"], "cancelled");
            let snapshot = config.read_snapshot().unwrap();
            assert_eq!(snapshot.revision.get(), 0);
            assert!(snapshot.values.connections.is_empty());
            assert!(snapshot.values.active_connections.is_empty());
            assert!(snapshot.values.model.is_none());
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn glm_account_login_does_not_persist_a_connection_choice() {
    struct Driver(&'static str, ash_login::LoginMethod);
    #[async_trait::async_trait]
    impl InteractiveLoginDriver for Driver {
        fn provider_id(&self) -> &'static str {
            self.0
        }
        async fn read_account(&self) -> Result<Option<AccountSnapshot>, LoginError> {
            Ok(None)
        }
        async fn begin(&self, request: BeginLoginRequest) -> Result<BeginLogin, LoginError> {
            assert_eq!(request.method, self.1);
            Ok(BeginLogin::Browser {
                login_id: request.login_id,
                authorization_url: "https://zcode.z.ai/authorize".into(),
            })
        }
        async fn cancel(&self, _: &LoginId) -> Result<CancelLoginOutcome, LoginError> {
            Ok(CancelLoginOutcome::Cancelled)
        }
        async fn logout(&self, _: &AccountRef) -> Result<(), LoginError> {
            Ok(())
        }
    }
    for (provider, method, rpc_method) in [
        (
            "bigmodel-coding-plan",
            ash_login::LoginMethod::BigModelBrowser,
            "bigModelBrowser",
        ),
        (
            "zai-coding-plan",
            ash_login::LoginMethod::ZaiBrowser,
            "zaiBrowser",
        ),
    ] {
        let profile = tempfile::tempdir().unwrap();
        let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
        let login = Arc::new(
            LoginService::new(Arc::new(Driver(provider, method)))
                .await
                .unwrap(),
        );
        let server = server()
            .await
            .with_config_store(config.clone())
            .with_login_service(login.clone());
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let started = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":2,"method":"account/login/start","params":{"method":{"type":rpc_method}}}),
        ).await;
        assert_eq!(
            started["result"]["authorizationUrl"],
            "https://zcode.z.ai/authorize"
        );
        let login_id = LoginId::new(started["result"]["loginId"].as_str().unwrap()).unwrap();
        login
            .complete(CompleteLogin {
                login_id,
                outcome: LoginCompletionOutcome::Succeeded {
                    account: AccountSnapshot {
                        account: AccountRef {
                            provider: provider.into(),
                            account_id: "account-1".into(),
                        },
                        email: Some("person@example.test".into()),
                        display_name: None,
                        organization: None,
                        plan: None,
                        status: AccountStatus::Ready,
                        credential_revision: 1,
                    },
                },
            })
            .unwrap();
        let snapshot = config.read_snapshot().unwrap();
        assert_eq!(snapshot.revision.get(), 0);
        assert!(snapshot.values.active_connections.is_empty());
        assert!(snapshot.values.connections.is_empty());
        let notifications = server.drain_notifications(&mut connection);
        assert!(notifications.iter().any(|value| {
            value.contains("\"method\":\"account/login/completed\"")
                && value.contains("\"type\":\"succeeded\"")
        }));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_account_login_routes_browser_challenge_without_model_provider_configuration() {
    struct Driver;
    #[async_trait::async_trait]
    impl InteractiveLoginDriver for Driver {
        fn provider_id(&self) -> &'static str {
            "github"
        }
        async fn read_account(&self) -> Result<Option<AccountSnapshot>, LoginError> {
            Ok(None)
        }
        async fn begin(&self, request: BeginLoginRequest) -> Result<BeginLogin, LoginError> {
            assert_eq!(request.method, ash_login::LoginMethod::GitHubBrowser);
            Ok(BeginLogin::Browser {
                login_id: request.login_id,
                authorization_url: "https://github.com/login/oauth/authorize".into(),
            })
        }
        async fn cancel(&self, _: &LoginId) -> Result<CancelLoginOutcome, LoginError> {
            Ok(CancelLoginOutcome::Cancelled)
        }
        async fn logout(&self, _: &AccountRef) -> Result<(), LoginError> {
            Ok(())
        }
    }

    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let server = server()
        .await
        .with_config_store(config.clone())
        .with_login_service(Arc::new(LoginService::new(Arc::new(Driver)).await.unwrap()));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let response = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":2,"method":"account/login/start",
            "params":{"method":{"type":"gitHubBrowser"}}
        }),
    )
    .await;
    assert_eq!(
        response["result"]["authorizationUrl"],
        "https://github.com/login/oauth/authorize"
    );
    assert!(config.read_snapshot().unwrap().values.providers.is_empty());
    let cancelled = call(
        &server,
        &mut connection,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"account/login/cancel",
            "params":{"loginId":response["result"]["loginId"]}
        }),
    )
    .await;
    assert_eq!(cancelled["result"]["status"], "cancelled");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chatgpt_login_keeps_connection_selection_out_of_account_state() {
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let driver = Arc::new(TestLoginDriver::default());
    let login = Arc::new(LoginService::new(driver.clone()).await.unwrap());
    let server = server()
        .await
        .with_config_store(config.clone())
        .with_login_service(login.clone());
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    let started = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"account/login/start","params":{"method":{"type":"openAiChatGptBrowser"}}}),
    ).await;
    assert!(started["result"]["loginId"].is_string(), "{started}");
    let snapshot = config.read_snapshot().unwrap();
    assert_eq!(snapshot.revision.get(), 0);
    assert!(
        !snapshot
            .values
            .providers
            .contains_key(&ProviderId::new("openai").unwrap())
    );
    assert!(snapshot.values.model.is_none());

    let cancelled = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"account/login/cancel","params":{"loginId":started["result"]["loginId"]}}),
    ).await;
    assert_eq!(cancelled["result"]["status"], "cancelled");
    let restarted = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"account/login/start","params":{"method":{"type":"openAiChatGptBrowser"}}}),
    ).await;
    assert!(restarted["result"]["loginId"].is_string(), "{restarted}");
    assert_eq!(config.read_snapshot().unwrap().revision.get(), 0);
    *driver.account.lock().unwrap() = Some(AccountSnapshot {
        account: AccountRef {
            provider: "chatgpt-subscription".into(),
            account_id: "account-1".into(),
        },
        email: None,
        display_name: None,
        organization: None,
        plan: Some("plus".into()),
        status: AccountStatus::Ready,
        credential_revision: 1,
    });
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"account/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["accounts"][0]["status"], "ready");
    assert_eq!(config.read_snapshot().unwrap().revision.get(), 0);
    login
        .complete(CompleteLogin {
            login_id: LoginId::new(restarted["result"]["loginId"].as_str().unwrap()).unwrap(),
            outcome: LoginCompletionOutcome::Succeeded {
                account: driver.account.lock().unwrap().clone().unwrap(),
            },
        })
        .unwrap();
    let snapshot = config.read_snapshot().unwrap();
    assert_eq!(snapshot.revision.get(), 0);
    assert!(snapshot.values.active_connections.is_empty());
    assert!(snapshot.values.model.is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_read_never_activates_an_existing_chatgpt_login() {
    let profile = tempfile::tempdir().unwrap();
    let config = Arc::new(ConfigStore::open(profile.path().join("config.sqlite3")).unwrap());
    let driver = Arc::new(TestLoginDriver {
        account: Mutex::new(Some(AccountSnapshot {
            account: AccountRef {
                provider: "chatgpt-subscription".into(),
                account_id: "account-1".into(),
            },
            email: None,
            display_name: None,
            organization: None,
            plan: Some("plus".into()),
            status: AccountStatus::Ready,
            credential_revision: 1,
        })),
    });
    let server = server()
        .await
        .with_config_store(config.clone())
        .with_login_service(Arc::new(LoginService::new(driver).await.unwrap()));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    for id in 2..4 {
        let read = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":"account/read","params":{}}),
        )
        .await;
        assert_eq!(read["result"]["accounts"][0]["status"], "ready");
        let snapshot = config.read_snapshot().unwrap();
        assert_eq!(snapshot.revision.get(), 0);
        assert!(snapshot.values.connections.is_empty());
        assert!(snapshot.values.active_connections.is_empty());
        assert!(snapshot.values.model.is_none());
    }
}

#[path = "server/network_operations_tests.rs"]
mod network_tests;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_plan_rate_limits_report_the_current_plan_and_token_bucket_for_both_regions() {
    use ash_client::ClientResponse;
    use ash_client::OperationClient;
    use ash_secrets::SecretStore;
    struct BalanceClient;
    impl OperationClient for BalanceClient {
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
                assert_eq!(
                    request.url(),
                    "https://zcode.z.ai/api/v1/zcode-plan/billing/balance"
                );
                assert!(
                request
                    .headers()
                    .iter()
                    .any(|header| header.name() == "X-Device-Mid" && header.value().len() == 36)
            );
                Ok(ClientResponse::new(200, vec![], serde_json::to_vec(&serde_json::json!({"code":0,"data":{
                "server_time":1000,
                "plans":[{"user_plan_id":"plan","name":"Start Trial","status":"active","starts_at":900,"ends_at":2000}],
                "balances":[{"bucket_id":"bucket","user_plan_id":"plan","show_name":"GLM Flash","capabilities":["model:glm-5.3-flash"],
                    "total_units":1000,"used_units":250,"available_units":750,"period_start":900,"period_end":2000,"expires_at":2000}]
            }})).unwrap()))
            })
        }
    }
    for (provider, id) in [
        (
            ash_glm::GlmProvider::BigModelStartPlan,
            "bigmodel-start-plan",
        ),
        (ash_glm::GlmProvider::ZaiStartPlan, "zai-start-plan"),
    ] {
        let secrets = Arc::new(ash_secrets::MemorySecretStore::default());
        secrets.store(&ash_secrets::SecretKey::new(format!("provider/{id}/current/oauth")).unwrap(),
            &ash_secrets::SecretValue::new(br#"{"account_id":"account","email":null,"display_name":null,"model_key":"jwt","revision":1}"#.to_vec())).unwrap();
        let auth = ash_glm::GlmOAuth::with_client(provider, secrets, Arc::new(BalanceClient));
        let server = server().await.with_glm_accounts([auth]);
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let usage = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":2,"method":"account/rateLimits/read","params":{"provider":id,"accountId":"account"}}),
        ).await;
        assert_eq!(
            usage["result"],
            serde_json::json!({"provider":id,"accountId":"account","plan":"Start Trial","credits":null,
            "limits":[{"id":"bucket","name":"GLM Flash","model":"glm-5.3-flash","allowed":true,"limitReached":false,
                "primary":{"usedPercent":25,"windowSeconds":1100,"resetsAt":2000},"secondary":null}]})
        );
        let changed = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":3,"method":"account/rateLimits/read","params":{"provider":id,"accountId":"other-account"}}),
        ).await;
        assert_eq!(changed["error"]["message"], "AccountChanged");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn typed_tool_selection_freezes_the_model_surface_and_replays_through_rpc() {
    let model = Arc::new(RecordingModel::default());
    let server = server_with_model(model.clone())
        .await
        .with_tool_service(Arc::new(ShellTestTool), Arc::new(ShellTestPolicy));
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let session = create_session(&server, &mut connection, 2, "tools-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    let root = create_thread(&server, &mut connection, 3, "tools-root", session_id, 1).await;
    let thread_id = root["result"]["value"]["threadId"].as_str().unwrap();
    let mut request = serde_json::json!({
        "jsonrpc":"2.0", "id":4, "method":"session/request",
        "params":{"commandId":"tools-turn", "sessionId":session_id,
          "request":{"type":"startTurn", "expectedSequence":1, "threadId":thread_id, "toolMode":"direct",
            "input":[{"type":"text", "text":"hello"},{"type":"toolSelection", "disabled":["shell-command"], "scope":{"tools":["shell-command"]}}]}}
    });
    let started = call(&server, &mut connection, request.clone()).await;
    assert!(started.get("error").is_none(), "{started}");
    wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
    assert!(model.requests()[0].tools.is_empty());
    assert!(!model_request_contains_text(
        &model.requests()[0],
        "shell-command"
    ));
    let snapshot = server
        .threads()
        .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
        .await
        .unwrap();
    assert_eq!(
        snapshot.turns[0]
            .tool_profile
            .as_ref()
            .unwrap()
            .disabled_tools,
        [ash_protocol::ToolName::new("shell-command").unwrap()]
    );
    request["id"] = serde_json::json!(5);
    let replayed = call(&server, &mut connection, request.clone()).await;
    assert!(replayed.get("error").is_none(), "{replayed}");
    assert_eq!(model.requests().len(), 1);
    for (id, input) in [
        (
            6,
            serde_json::json!([{"type":"text", "text":"hello"}, {"type":"toolSelection", "disabled":["shell-command", "shell-command"]}]),
        ),
        (
            7,
            serde_json::json!([{"type":"toolSelection", "disabled":[]}]),
        ),
        (
            8,
            serde_json::json!([{"type":"text", "text":"hello"}, {"type":"toolSelection", "disabled":[], "scope":{"tools":["unknown-tool"]}}]),
        ),
    ] {
        request["id"] = serde_json::json!(id);
        request["params"]["commandId"] = serde_json::json!(format!("invalid-tools-{id}"));
        request["params"]["request"]["expectedSequence"] = serde_json::json!(snapshot.sequence);
        request["params"]["request"]["input"] = input;
        assert!(
            call(&server, &mut connection, request.clone())
                .await
                .get("error")
                .is_some()
        );
    }
    assert_eq!(model.requests().len(), 1);
    assert_eq!(
        server
            .threads()
            .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
            .await
            .unwrap()
            .sequence,
        snapshot.sequence
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn execution_defaults_are_shared_and_turn_overrides_are_frozen() {
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(ConfigStore::open(&root.path().join("config.db")).unwrap());
    let server = server().await.with_config_store(store);
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let updated = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"config/update","params":{"commandId":"execution","expectedRevision":0,"execution":{"approvalMode":"auto","commandFileAccess":"readOnly","commandNetworkAccess":"allowed"}}}),
    ).await;
    assert_eq!(updated["result"]["revision"], 1, "{updated}");
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["execution"]["approvalMode"], "auto");
    let session = create_session(&server, &mut connection, 4, "defaults-session").await;
    let session_id = session["result"]["session"]["sessionId"].as_str().unwrap();
    for (index, expected) in [
        (0, ash_protocol::ApprovalMode::Auto),
        (1, ash_protocol::ApprovalMode::Manual),
    ] {
        let thread = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":5+index*2,"method":"session/request","params":{"commandId":format!("defaults-thread-{index}"),"sessionId":session_id,"request":{"type":"createThread","title":"thread"}}}),
        ).await;
        let thread_id = thread["result"]["value"]["threadId"].as_str().unwrap();
        let mut request = serde_json::json!({"type":"startTurn","threadId":thread_id,"expectedSequence":1,"input":[{"type":"text","text":"hello"}]});
        if index == 1 {
            request["approvalMode"] = serde_json::json!("manual");
        }
        let started = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":6+index*2,"method":"session/request","params":{"commandId":format!("defaults-turn-{index}"),"sessionId":session_id,"request":request}}),
        ).await;
        assert_eq!(started["result"]["type"], "turn", "{started}");
        wait_for_latest_turn(&server, thread_id, TurnStatus::Completed).await;
        let snapshot = server
            .threads()
            .read_thread(&ash_protocol::ThreadId::new(thread_id).unwrap())
            .await
            .unwrap();
        assert_eq!(snapshot.turns.last().unwrap().approval_mode, expected);
    }
    let reset = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":10,"method":"config/update","params":{"commandId":"reset-execution","expectedRevision":1,"execution":null}}),
    ).await;
    assert_eq!(reset["result"]["revision"], 2);
    let read = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":11,"method":"config/read","params":{}}),
    )
    .await;
    assert_eq!(read["result"]["execution"]["approvalMode"], "manual");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminal_environment_reads_require_authorization_and_validate_names() {
    let root = tempfile::tempdir().unwrap();
    let server = server()
        .await
        .with_terminal_root(dir_authorization(
            root.path(),
            DirPermission::ExecuteCommands,
        ))
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let mut request_id = 1;
    let mut read = async |connection: &mut ConnectionState, params| {
        request_id += 1;
        call(
            &server,
            connection,
            serde_json::json!({
                "jsonrpc": "2.0", "id": request_id, "method": "terminal/environment/read", "params": params
            }),
        ).await
    };
    assert_eq!(
        read(
            &mut connection,
            serde_json::json!({"names": ["TERM_PROGRAM", "ASH_MISSING_VALUE"]})
        )
        .await["result"],
        serde_json::json!({"values": {"TERM_PROGRAM": "ash"}})
    );
    assert_eq!(
        read(
            &mut connection,
            serde_json::json!({"names": ["HOME"], "dirId": "00000000-0000-4000-8000-000000000001"})
        )
        .await["error"]["message"],
        "TerminalUnavailable"
    );
    assert_eq!(
        read(
            &mut connection,
            serde_json::json!({"names": ["INVALID=NAME"]})
        )
        .await["error"]["message"],
        "InvalidParams"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnect_cancels_only_the_connections_pending_login() {
    let driver = Arc::new(TestLoginDriver::default());
    let login = Arc::new(LoginService::new(driver).await.unwrap());
    let server = server().await.with_login_service(login.clone());
    let mut first = server.connection();
    let mut second = server.connection();
    initialize(&server, &mut first).await;
    initialize(&server, &mut second).await;
    let start = async |connection: &mut ConnectionState| {
        let response = call(
            &server,
            connection,
            serde_json::json!({
                "jsonrpc":"2.0","id":2,"method":"account/login/start",
                "params":{"method":{"type":"openAiChatGptBrowser"}}
            }),
        )
        .await;
        LoginId::new(response["result"]["loginId"].as_str().unwrap()).unwrap()
    };
    let first_id = start(&mut first).await;
    let second_id = start(&mut second).await;
    server.close_connection(first).await;
    assert_eq!(
        login.cancel(&first_id).await.unwrap(),
        CancelLoginOutcome::NotFound
    );
    let cancelled = call(
        &server,
        &mut second,
        serde_json::json!({
            "jsonrpc":"2.0","id":3,"method":"account/login/cancel","params":{"loginId":second_id.as_str()}
        }),
    ).await;
    assert_eq!(cancelled["result"]["status"], "cancelled");
    server.close_connection(second).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn debug_workspace_rpc_shares_revisions_and_preserves_migration_across_connection_close() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("state.sqlite");
    let server = server().await.with_debug_workspace_store(Arc::new(
        ash_debug_manager::DebugWorkspaceStore::open(&path)
            .await
            .unwrap(),
    ));
    let mut first = server.connection();
    let mut second = server.connection();
    initialize(&server, &mut first).await;
    initialize(&server, &mut second).await;
    let legacy = serde_json::json!({"breakpoints":[],"functionBreakpoints":[],"dataBreakpoints":[],"watchExpressions":["legacy"],"exceptionBreakpoints":{}});
    let imported = call(
        &server,
        &mut first,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"debug/workspace/read","params":{"workspaceId":"workspace","legacy":legacy}}),
    ).await;
    assert_eq!(imported["result"]["status"], "applied");
    let edited = call(
        &server,
        &mut second,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"debug/workspace/write","params":{"workspaceId":"workspace","revision":1,"edits":[{"kind":"addWatch","expression":"new"}]}}),
    ).await;
    assert_eq!(
        edited["result"]["snapshot"]["state"]["watchExpressions"],
        serde_json::json!(["legacy", "new"])
    );
    let conflict = call(
        &server,
        &mut first,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"debug/workspace/write","params":{"workspaceId":"workspace","revision":1,"edits":[{"kind":"removeWatch","expression":"legacy"}]}}),
    ).await;
    assert_eq!(conflict["result"]["status"], "conflict");
    assert_eq!(conflict["result"]["snapshot"], edited["result"]["snapshot"]);
    drop(first);
    let resumed = call(
        &server,
        &mut second,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"debug/workspace/read","params":{"workspaceId":"workspace","legacy":legacy}}),
    ).await;
    assert_eq!(resumed["result"]["status"], "current");
    assert_eq!(resumed["result"]["snapshot"], edited["result"]["snapshot"]);
    let invalid = call(
        &server,
        &mut second,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"debug/workspace/write","params":{"workspaceId":"workspace","revision":2,"edits":[{"kind":"addWatch","expression":"\u{0}"}]}}),
    ).await;
    assert_eq!(invalid["error"]["code"], -32602);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn debug_session_graph_rpc_keeps_prepared_children_connection_owned_and_console_output_ephemeral()
 {
    let server = server().await;
    let mut owner = server.connection();
    let mut other = server.connection();
    initialize(&server, &mut owner).await;
    initialize(&server, &mut other).await;
    let mut sequence = 20;
    let mut reserve = |id: &str, parent: serde_json::Value| {
        sequence += 1;
        serde_json::json!({"jsonrpc":"2.0","id":sequence,"method":"debug/session/reserve","params":{"id":id,"workspaceId":"workspace","parentId":parent,"lifecycleManagedByParent":true,"mergeConsole":true,"noDebug":null}})
    };
    let root = call(
        &server,
        &mut owner,
        reserve("parent", serde_json::Value::Null),
    )
    .await;
    assert!(root["error"].is_null(), "{root}");
    let child = call(&server, &mut owner, reserve("child", "parent".into())).await;
    assert!(child["error"].is_null(), "{child}");
    assert_eq!(child["result"]["lifecycleTargetId"], "parent", "{child}");
    assert_eq!(child["result"]["consoleId"], "parent");
    let foreign = call(&server, &mut other, reserve("foreign", "parent".into())).await;
    assert!(foreign["result"].is_null(), "{foreign}");
    let output = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":31,"method":"debug/session/console","params":{"id":"child","clear":false,"diagnostic":"marker\n"}}),
    ).await;
    assert_eq!(output["result"]["entries"][0]["sessionId"], "child");
    let ended = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":32,"method":"debug/session/lifecycle","params":{"id":"parent","action":"end"}}),
    ).await;
    assert_eq!(ended["result"]["descendants"], serde_json::json!(["child"]));
    let late = call(&server, &mut owner, reserve("late", "child".into())).await;
    assert!(late["result"].is_null(), "{late}");
    let clear = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":33,"method":"debug/session/console","params":{"id":"parent","clear":true}}),
    ).await;
    assert_eq!(clear["result"]["entries"], serde_json::json!([]));
    server.close_connection(owner).await;
    let mut reconnected = server.connection();
    initialize(&server, &mut reconnected).await;
    let gone = call(
        &server,
        &mut reconnected,
        serde_json::json!({"jsonrpc":"2.0","id":34,"method":"debug/session/console","params":{"id":"parent","clear":false}}),
    ).await;
    assert!(gone["result"].is_null(), "{gone}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_tcp_is_connection_owned_and_closes_native_sockets_on_disconnect() {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let server = server().await;
    let mut owner = server.product_host_connection();
    initialize(&server, &mut owner).await;
    let opened = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"browser/tcp/open","params":{"streamId":"stream","host":"127.0.0.1","port":listener.local_addr().unwrap().port()}}),
    ).await;
    assert!(opened.get("error").is_none(), "{opened}");
    let (mut socket, _) = listener.accept().unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut stranger = server.product_host_connection();
    initialize(&server, &mut stranger).await;
    let denied = call(
        &server,
        &mut stranger,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"browser/tcp/read","params":{"streamId":"stream"}}),
    ).await;
    assert!(denied.get("error").is_some());
    let mut untrusted = server.connection();
    initialize(&server, &mut untrusted).await;
    let denied = call(
        &server,
        &mut untrusted,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"browser/tcp/open","params":{"streamId":"stream","host":"127.0.0.1","port":listener.local_addr().unwrap().port()}}),
    ).await;
    assert_eq!(denied["error"]["message"], "ResourceNotOwner");
    server.close_connection(owner).await;
    let mut byte = [0];
    assert_eq!(std::io::Read::read(&mut socket, &mut byte).unwrap(), 0);
    server.close_connection(stranger).await;
    server.close_connection(untrusted).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_tcp_half_close_keeps_the_response_readable() {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let server = server().await;
    let mut owner = server.product_host_connection();
    initialize(&server, &mut owner).await;
    let opened = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"browser/tcp/open","params":{"streamId":"stream","host":"127.0.0.1","port":listener.local_addr().unwrap().port()}}),
    ).await;
    assert!(opened.get("error").is_none(), "{opened}");
    let (mut socket, _) = listener.accept().unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let ended = call(
        &server,
        &mut owner,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"browser/tcp/write","params":{"streamId":"stream","dataBase64":"","eof":true}}),
    ).await;
    assert_eq!(ended["result"]["written"], 0, "{ended}");
    assert_eq!(std::io::Read::read(&mut socket, &mut [0]).unwrap(), 0);
    std::io::Write::write_all(&mut socket, b"reply").unwrap();
    socket.shutdown(std::net::Shutdown::Write).unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut request_id = 4;
    let mut received = Vec::new();
    loop {
        let response = call(
            &server,
            &mut owner,
            serde_json::json!({"jsonrpc":"2.0","id":request_id,"method":"browser/tcp/read","params":{"streamId":"stream"}}),
        ).await;
        assert!(response.get("error").is_none(), "{response}");
        let chunk: ash_app_server_protocol::protocol::browser::BrowserTcpReadResult =
            serde_json::from_value(response["result"].clone()).unwrap();
        received.extend(
            base64::engine::general_purpose::STANDARD
                .decode(chunk.data_base64)
                .unwrap(),
        );
        if chunk.eof {
            break;
        }
        assert!(Instant::now() < deadline, "{response}");
        request_id += 1;
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(received, b"reply");
    server.close_connection(owner).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_tcp_revokes_existing_streams_without_revoking_other_hosts() {
    use ash_http_client::NetworkAccess;
    use ash_http_client::OutboundNetworkPolicy;
    use std::io::Read;
    use std::io::Write;

    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let hosts =
        |names: &[&str]| NetworkAccess::Hosts(names.iter().map(|s| (*s).to_owned()).collect());
    let policy = OutboundNetworkPolicy::new(hosts(&["127.0.0.1", "localhost"]));
    let server = AppServer::new_with_updates(
        Arc::new(ThreadController::with_store(Arc::new(
            InMemoryThreadStore::default(),
        ))),
        Arc::new(crate::local::ProviderModelService::new(Arc::new(EchoModel))),
        Arc::default(),
        policy.clone(),
        ash_app_server_diff::compute,
        crate::host_runtime::HostRuntime::current().unwrap(),
        Arc::new(workflows::Store::in_memory().await.unwrap()),
    );
    let mut owner = server.product_host_connection();
    initialize(&server, &mut owner).await;
    let mut id = 1;
    let mut rpc = async |method: &str, params: serde_json::Value| {
        id += 1;
        call(
            &server,
            &mut owner,
            serde_json::json!({"jsonrpc":"2.0", "id":id, "method":method,"params":params}),
        )
        .await
    };
    let mut peers = Vec::new();
    for stream in ["read", "write", "end", "unrelated"] {
        let host = if stream == "unrelated" {
            "127.0.0.1"
        } else {
            "localhost"
        };
        let opened = rpc(
            "browser/tcp/open",
            serde_json::json!({"streamId":stream,"host":host,"port":port}),
        )
        .await;
        assert!(opened.get("error").is_none(), "{opened}");
        let (peer, _) = listener.accept().unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        peers.push(peer);
    }
    // Native traffic on an allowed host remains usable across a policy change.
    policy.update(hosts(&["127.0.0.1"]));
    let written = rpc(
        "browser/tcp/write",
        serde_json::json!({"streamId":"unrelated","dataBase64":"b2s="}),
    )
    .await;
    assert_eq!(written["result"]["written"], 2, "{written}");
    let mut bytes = [0; 2];
    peers[3].read_exact(&mut bytes).unwrap();
    assert_eq!(&bytes, b"ok");
    peers[3].write_all(b"reply").unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut received = Vec::new();
    loop {
        let read = rpc(
            "browser/tcp/read",
            serde_json::json!({"streamId":"unrelated"}),
        )
        .await;
        assert!(read.get("error").is_none(), "{read}");
        received.extend(
            base64::engine::general_purpose::STANDARD
                .decode(read["result"]["dataBase64"].as_str().unwrap())
                .unwrap(),
        );
        if received.len() >= 5 {
            break;
        }
        assert!(Instant::now() < deadline, "{read}");
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(received, b"reply");
    let denied = rpc(
        "browser/tcp/open",
        serde_json::json!({"streamId":"denied","host":"localhost","port":port}),
    )
    .await;
    assert_eq!(denied["error"]["message"], "ResourceNotOwner", "{denied}");
    peers[0].write_all(b"private buffered data").unwrap();
    // Both immediate use and use after a regrant must reject the old permits.
    for access in [hosts(&["127.0.0.1"]), hosts(&["127.0.0.1", "localhost"])] {
        policy.update(access);
        for (stream, method, extra) in [
            ("read", "browser/tcp/read", serde_json::json!({})),
            (
                "write",
                "browser/tcp/write",
                serde_json::json!({"dataBase64":"Zm9yYmlkZGVu"}),
            ),
            (
                "end",
                "browser/tcp/write",
                serde_json::json!({"dataBase64":"","eof":true}),
            ),
        ] {
            let mut params = serde_json::json!({"streamId":stream});
            params
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            let denied = rpc(method, params).await;
            assert!(
                denied.get("error").is_some(),
                "revoked {stream} succeeded: {denied}"
            );
        }
    }
    for peer in &mut peers[..3] {
        let closed = peer.read(&mut [0]);
        assert!(
            matches!(closed, Ok(0))
                || matches!(&closed, Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset),
            "revoked socket sent bytes or remained open: {closed:?}"
        );
    }
    let closed = rpc("browser/tcp/close", serde_json::json!({"streamId":"read"})).await;
    assert!(closed.get("error").is_none(), "{closed}");
    let reopened = rpc(
        "browser/tcp/open",
        serde_json::json!({"streamId":"read","host":"localhost","port":port}),
    )
    .await;
    assert!(reopened.get("error").is_none(), "{reopened}");
    let (mut replacement, _) = listener.accept().unwrap();
    replacement
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let written = rpc(
        "browser/tcp/write",
        serde_json::json!({"streamId":"read","dataBase64":"bmV3"}),
    )
    .await;
    assert_eq!(written["result"]["written"], 3, "{written}");
    let mut bytes = [0; 3];
    replacement.read_exact(&mut bytes).unwrap();
    assert_eq!(&bytes, b"new");
    server.close_connection(owner).await;
    assert_eq!(replacement.read(&mut [0]).unwrap(), 0);
    assert_eq!(peers[3].read(&mut [0]).unwrap(), 0);
}

#[path = "alignment_tests.rs"]
mod alignment_tests;

/// Policy probes use the same persisted identity as ToolExecutionFacts::test_turn.
pub(crate) async fn create_policy_probe_thread(threads: &ash_core::ThreadController) {
    let facts = ash_core::ToolExecutionFacts::test_turn();
    let identity = facts.execution_identity().unwrap();
    threads
        .create_thread(ash_core::CreateThreadRequest {
            execution_target: None,
            agent_id: ash_protocol::AgentId::new("agent-test").unwrap(),
            origin: Default::default(),
            agent: None,
            session_id: identity.session_id().clone(),
            thread_id: identity.thread_id().clone(),
            title: "Policy probe".into(),
        })
        .await
        .unwrap();
}

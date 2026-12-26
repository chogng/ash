use super::*;
use aes_gcm::Aes256Gcm;
use aes_gcm::Nonce;
use aes_gcm::aead::Aead;
use aes_gcm::aead::KeyInit;
use ash_client::ClientError;
use ash_client::ClientResponse;
use ash_login::AccountState;
use ash_login::LoginCompletion;
use ash_login::LoginEvents;
use ash_secrets::MemorySecretStore;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::Digest;
use sha2::Sha256;
use std::collections::VecDeque;
use std::sync::mpsc;

struct ScriptedClient {
    responses: Mutex<VecDeque<ClientResponse>>,
    requests: Mutex<Vec<ClientRequest>>,
}

impl ScriptedClient {
    fn new(bodies: Vec<String>) -> Self {
        Self {
            responses: Mutex::new(
                bodies
                    .into_iter()
                    .map(|body| ClientResponse::new(200, Vec::new(), body.into_bytes()))
                    .collect(),
            ),
            requests: Mutex::new(Vec::new()),
        }
    }
}

impl OperationClient for ScriptedClient {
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
            self.responses
                .lock()
                .unwrap()
                .pop_front()
                .ok_or_else(|| ClientError::Transport("script exhausted".into()))
        })
    }
}

struct CompletionEvents(mpsc::Sender<LoginCompletion>);

impl LoginEvents for CompletionEvents {
    fn login_completed(&self, completion: LoginCompletion) {
        self.0.send(completion).unwrap();
    }

    fn account_updated(&self, _: AccountState) {}
}

fn init_response() -> String {
    serde_json::json!({
        "code": 0,
        "data": {
            "authorize_url": "https://zcode.z.ai/authorize",
            "expires_at": now_seconds() + 30,
            "flow_id": "flow/1",
            "poll_interval_sec": 1,
        }
    })
    .to_string()
}

fn client_for(provider: GlmProvider) -> Arc<ScriptedClient> {
    let mut ready = serde_json::json!({
        "code": 0,
        "data": {
            "status": "ready",
            "token": "zcode-jwt",
            "user": {"user_id":"user-1","email":"person@example.test","name":"Person"},
        }
    });
    ready["data"][provider.oauth_id()] = serde_json::json!({"access_token":"oauth-secret"});
    let mut bodies = vec![init_response(), ready.to_string()];
    if provider == GlmProvider::Zai {
        bodies.push(r#"{"code":200,"data":{"access_token":"biz-secret"}}"#.into());
    }
    bodies.extend([
        r#"{"code":200,"data":{"organizations":[{"organizationName":"默认机构","organizationId":"org","projects":[{"projectName":"默认项目","projectId":"project"}]}]}}"#.into(),
        r#"{"code":200,"data":[]}"#.into(),
        r#"{"code":200,"data":{"apiKey":"key-id"}}"#.into(),
        r#"{"code":200,"data":{"secretKey":"secret"}}"#.into(),
    ]);
    Arc::new(ScriptedClient::new(bodies))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_login_acquires_private_coding_plan_credentials_for_each_region() {
    for provider in [GlmProvider::BigModel, GlmProvider::Zai] {
        let client = client_for(provider);
        let secrets = Arc::new(MemorySecretStore::default());
        let auth = GlmOAuth::with_client(provider, secrets.clone(), client.clone());
        let driver: Arc<dyn InteractiveLoginDriver> = auth.clone();
        let service = Arc::new(LoginService::new(driver).await.unwrap());
        auth.install_login_service(&service).unwrap();
        let (sender, receiver) = mpsc::channel();
        service
            .install_events(Arc::new(CompletionEvents(sender)))
            .unwrap();

        let started = service.begin(provider.login_method()).await.unwrap();
        assert!(
            matches!(started, BeginLogin::Browser { authorization_url, .. } if authorization_url == "https://zcode.z.ai/authorize")
        );
        let completion = receiver.recv_timeout(Duration::from_secs(4)).unwrap();
        assert!(matches!(
            completion.outcome,
            LoginCompletionOutcome::Succeeded { .. }
        ));
        let account = service.read().unwrap().accounts.pop().unwrap();
        assert_eq!(account.account.provider, provider.provider_id());
        assert_eq!(account.email.as_deref(), Some("person@example.test"));
        let target = auth.api_target().unwrap();
        assert_eq!(target.account_id, "user-1");
        assert_eq!(target.target.base_url(), provider.model_url());
        assert!(
            target
                .target
                .headers()
                .iter()
                .any(|header| header.name() == "Authorization"
                    && header.value() == "Bearer key-id.secret")
        );
        let saved = secrets.load(&provider.credential_key()).unwrap().unwrap();
        assert!(!String::from_utf8_lossy(saved.expose()).contains("oauth-secret"));
        let requests = client.requests.lock().unwrap();
        assert_eq!(
            requests[0].url(),
            "https://zcode.z.ai/api/v1/oauth/cli/init"
        );
        assert_eq!(
            requests[1].url(),
            "https://zcode.z.ai/api/v1/oauth/cli/poll/flow%2F1"
        );
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(requests[0].body()).unwrap(),
            serde_json::json!({"provider":provider.oauth_id()})
        );
        drop(requests);
        service
            .logout_provider(provider.provider_id())
            .await
            .unwrap();
        assert!(auth.api_target().is_err());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_login_does_not_save_a_model_credential() {
    let provider = GlmProvider::BigModel;
    let client = Arc::new(ScriptedClient::new(vec![init_response()]));
    let secrets = Arc::new(MemorySecretStore::default());
    let auth = GlmOAuth::with_client(provider, secrets.clone(), client);
    let service = Arc::new(
        LoginService::new(auth.clone() as Arc<dyn InteractiveLoginDriver>)
            .await
            .unwrap(),
    );
    auth.install_login_service(&service).unwrap();
    let started = service.begin(provider.login_method()).await.unwrap();
    assert_eq!(
        service.cancel(started.login_id()).await.unwrap(),
        CancelLoginOutcome::Cancelled
    );
    assert!(secrets.load(&provider.credential_key()).unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn zcode_coding_plan_credentials_are_read_live_without_copying_them() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("credentials.json");
    let write_account = |identity: &str, key: &str| {
        let provider = "account:zai-individual-coding-plan";
        let entries = serde_json::json!({
            format!("account-provider:{provider}:identity"): encrypted(identity),
            format!("account-provider:coding-plan:{provider}:account:{identity}:api-key"): encrypted(key),
        });
        std::fs::write(&path, serde_json::to_vec(&entries).unwrap()).unwrap();
    };
    write_account("user-1", "key-1.secret");
    let secrets = Arc::new(MemorySecretStore::default());
    let auth = GlmOAuth::with_client_and_zcode(
        GlmProvider::Zai,
        secrets.clone(),
        Arc::new(ScriptedClient::new(Vec::new())),
        Some(zcode::ZCodeCredentials::at(path.clone())),
    );
    let account = auth.read_account().await.unwrap().unwrap();
    assert_eq!(account.account.account_id, "user-1");
    let first = auth.api_target().unwrap();
    assert_eq!(first.account_id, "user-1");
    assert_eq!(first.target.headers()[0].value(), "Bearer key-1.secret");
    let service = LoginService::deferred(auth.clone() as Arc<dyn InteractiveLoginDriver>);
    assert!(matches!(
        service.begin(LoginMethod::ZaiBrowser).await.unwrap(),
        BeginLogin::Connected { .. }
    ));
    assert!(
        secrets
            .load(&GlmProvider::Zai.credential_key())
            .unwrap()
            .is_none()
    );
    let external_bytes = std::fs::read(&path).unwrap();
    service
        .logout_provider(GlmProvider::Zai.provider_id())
        .await
        .unwrap();
    assert!(auth.read_account().await.unwrap().is_none());
    assert!(auth.api_target().is_err());
    assert_eq!(std::fs::read(&path).unwrap(), external_bytes);

    write_account("user-2", "key-2.secret");
    assert!(auth.read_account().await.unwrap().is_none());
    let restarted = GlmOAuth::with_client_and_zcode(
        GlmProvider::Zai,
        secrets.clone(),
        Arc::new(ScriptedClient::new(Vec::new())),
        Some(zcode::ZCodeCredentials::at(path.clone())),
    );
    assert!(restarted.read_account().await.unwrap().is_none());
    assert!(matches!(
        service.begin(LoginMethod::ZaiBrowser).await.unwrap(),
        BeginLogin::Connected { .. }
    ));
    let next = auth.api_target().unwrap();
    assert_eq!(next.account_id, "user-2");
    assert_eq!(next.target.headers()[0].value(), "Bearer key-2.secret");
    assert_ne!(next.account_id, first.account_id);
    assert!(
        secrets
            .load(&GlmProvider::Zai.credential_key())
            .unwrap()
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnect_is_persisted_per_connection_and_reconnect_preserves_zcode() {
    for provider in [
        GlmProvider::BigModel,
        GlmProvider::Zai,
        GlmProvider::BigModelStartPlan,
        GlmProvider::ZaiStartPlan,
    ] {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("credentials.json");
        let oauth = provider.oauth_id();
        let coding = if oauth == "bigmodel" {
            "account:bigmodel-individual-coding-plan"
        } else {
            "account:zai-individual-coding-plan"
        };
        let profile = if oauth == "bigmodel" {
            r#"{"id":"user-1","rawProfile":{}}"#
        } else {
            r#"{"user_id":"user-1"}"#
        };
        let external = serde_json::json!({
            "oauth:active_provider": encrypted(oauth),
            format!("oauth:{oauth}:user_info"): encrypted(profile),
            format!("account-provider:coding-plan:{coding}:account:user-1:api-key"): encrypted("coding-key"),
            "zcodejwttoken": encrypted(&jwt("user-1")),
        }).to_string();
        std::fs::write(&path, &external).unwrap();
        let secrets = Arc::new(MemorySecretStore::default());
        secrets
            .store(
                &provider.credential_key(),
                &SecretValue::new(
                    serde_json::to_vec(&Credential {
                        account_id: "ash-user".into(),
                        email: None,
                        display_name: None,
                        model_key: "ash-key".into(),
                        revision: 1,
                    })
                    .unwrap(),
                ),
            )
            .unwrap();
        let make_auth = |provider| {
            GlmOAuth::with_client_and_zcode(
                provider,
                secrets.clone(),
                Arc::new(ScriptedClient::new(vec![])),
                Some(zcode::ZCodeCredentials::at(path.clone())),
            )
        };
        let auth = make_auth(provider);
        let other_provider = match provider {
            GlmProvider::BigModel => GlmProvider::BigModelStartPlan,
            GlmProvider::Zai => GlmProvider::ZaiStartPlan,
            GlmProvider::BigModelStartPlan => GlmProvider::BigModel,
            GlmProvider::ZaiStartPlan => GlmProvider::Zai,
        };
        let other = make_auth(other_provider);
        let login = LoginService::new_with_drivers([
            auth.clone() as Arc<dyn InteractiveLoginDriver>,
            other.clone() as Arc<dyn InteractiveLoginDriver>,
        ])
        .await
        .unwrap();
        login.logout_provider(provider.provider_id()).await.unwrap();
        assert!(auth.read_account().await.unwrap().is_none());
        assert!(make_auth(provider).read_account().await.unwrap().is_none());
        assert!(auth.api_target().is_err());
        assert!(secrets.load(&provider.credential_key()).unwrap().is_none());
        assert!(other.read_account().await.unwrap().is_some());
        assert!(matches!(
            login.begin(provider.login_method()).await.unwrap(),
            BeginLogin::Connected { .. }
        ));
        assert_eq!(auth.account_id().unwrap().as_deref(), Some("user-1"));
        assert!(
            secrets
                .load(&provider.disconnected_key())
                .unwrap()
                .is_none()
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), external);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn zcode_account_without_coding_plan_key_allows_ash_login() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("credentials.json");
    std::fs::write(
        &path,
        r#"{"account-provider:account:zai-individual-coding-plan:identity":"user-1"}"#,
    )
    .unwrap();
    let auth = GlmOAuth::with_client_and_zcode(
        GlmProvider::Zai,
        Arc::new(MemorySecretStore::default()),
        Arc::new(ScriptedClient::new(vec![init_response()])),
        Some(zcode::ZCodeCredentials::at(path)),
    );
    assert!(auth.read_account().await.unwrap().is_none());
    assert!(auth.api_target().is_err());
    let service = LoginService::deferred(auth as Arc<dyn InteractiveLoginDriver>);
    let started = service.begin(LoginMethod::ZaiBrowser).await.unwrap();
    assert!(matches!(&started, BeginLogin::Browser { .. }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn zcode_bigmodel_profile_without_coding_plan_key_is_disconnected() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("credentials.json");
    std::fs::write(
        &path,
        serde_json::json!({
            "oauth:bigmodel:user_info": encrypted(r#"{"id":"person-1","rawProfile":{"email":"person@example.test"}}"#),
        })
        .to_string(),
    )
    .unwrap();
    let auth = GlmOAuth::with_client_and_zcode(
        GlmProvider::BigModel,
        Arc::new(MemorySecretStore::default()),
        Arc::new(ScriptedClient::new(Vec::new())),
        Some(zcode::ZCodeCredentials::at(path)),
    );
    assert!(auth.read_account().await.unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn zcode_account_with_empty_coding_plan_key_allows_ash_login() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("credentials.json");
    let provider = "account:bigmodel-individual-coding-plan";
    std::fs::write(
        &path,
        serde_json::json!({
            format!("account-provider:{provider}:identity"): encrypted("person-1"),
            format!("account-provider:coding-plan:{provider}:account:person-1:api-key"): encrypted(" "),
        })
        .to_string(),
    )
    .unwrap();
    let auth = GlmOAuth::with_client_and_zcode(
        GlmProvider::BigModel,
        Arc::new(MemorySecretStore::default()),
        Arc::new(ScriptedClient::new(vec![init_response()])),
        Some(zcode::ZCodeCredentials::at(path)),
    );
    assert!(auth.read_account().await.unwrap().is_none());
    let service = LoginService::deferred(auth as Arc<dyn InteractiveLoginDriver>);
    assert!(matches!(
        service.begin(LoginMethod::BigModelBrowser).await.unwrap(),
        BeginLogin::Browser { .. }
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn zcode_reuse_precedes_ash_login_until_zcode_is_unusable() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("credentials.json");
    let provider = "account:bigmodel-individual-coding-plan";
    let write_zcode = |key: &str| {
        std::fs::write(&path, serde_json::json!({
            format!("account-provider:{provider}:identity"): encrypted("zcode-person"),
            format!("account-provider:coding-plan:{provider}:account:zcode-person:api-key"): key,
        }).to_string()).unwrap();
    };
    write_zcode("zcode-key.secret");
    let secrets = Arc::new(MemorySecretStore::default());
    secrets
        .store(
            &GlmProvider::BigModel.credential_key(),
            &SecretValue::new(
                serde_json::to_vec(&Credential {
                    account_id: "ash-person".into(),
                    email: None,
                    display_name: None,
                    model_key: "ash-key.secret".into(),
                    revision: 1,
                })
                .unwrap(),
            ),
        )
        .unwrap();
    let auth = GlmOAuth::with_client_and_zcode(
        GlmProvider::BigModel,
        secrets,
        Arc::new(ScriptedClient::new(Vec::new())),
        Some(zcode::ZCodeCredentials::at(path.clone())),
    );
    let external = auth.read_account().await.unwrap().unwrap();
    assert_eq!(external.account.account_id, "zcode-person");
    assert_eq!(
        auth.api_target().unwrap().target.headers()[0].value(),
        "Bearer zcode-key.secret"
    );

    write_zcode("enc:v1:invalid");
    let account = auth.read_account().await.unwrap().unwrap();
    assert_eq!(account.account.account_id, "ash-person");
    let target = auth.api_target().unwrap();
    assert_eq!(target.account_id, "ash-person");
    assert_eq!(target.target.headers()[0].value(), "Bearer ash-key.secret");
    auth.logout(&account.account).await.unwrap();
    assert!(auth.read_account().await.unwrap().is_none());
    assert!(path.exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn zcode_bigmodel_account_uses_its_own_request_key() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("credentials.json");
    std::fs::write(
        &path,
        serde_json::json!({
            "oauth:bigmodel:user_info": encrypted(r#"{"id":"person/1","rawProfile":{"user_id":"person/1","email":"person@example.test","name":"Person"}}"#),
            "account-provider:coding-plan:account:bigmodel-individual-coding-plan:account:person%2F1:api-key": "bigmodel-key.secret"
        })
        .to_string(),
    )
    .unwrap();
    let auth = GlmOAuth::with_client_and_zcode(
        GlmProvider::BigModel,
        Arc::new(MemorySecretStore::default()),
        Arc::new(ScriptedClient::new(Vec::new())),
        Some(zcode::ZCodeCredentials::at(path)),
    );
    let target = auth.api_target().unwrap();
    assert_eq!(target.account_id, "person/1");
    assert_eq!(
        target.target.headers()[0].value(),
        "Bearer bigmodel-key.secret"
    );
    assert_eq!(
        auth.read_account().await.unwrap().unwrap().email.as_deref(),
        Some("person@example.test")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn zcode_zai_profile_identifies_the_matching_account_key() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("credentials.json");
    std::fs::write(
        &path,
        serde_json::json!({
            "oauth:zai:user_info": encrypted(r#"{"user_id":"zai-user","email":"zai@example.test","name":"Zai User"}"#),
            "account-provider:coding-plan:account:zai-individual-coding-plan:account:zai-user:api-key": encrypted("zai-key.secret")
        })
        .to_string(),
    )
    .unwrap();
    let auth = GlmOAuth::with_client_and_zcode(
        GlmProvider::Zai,
        Arc::new(MemorySecretStore::default()),
        Arc::new(ScriptedClient::new(Vec::new())),
        Some(zcode::ZCodeCredentials::at(path)),
    );
    let account = auth.read_account().await.unwrap().unwrap();
    assert_eq!(account.account.account_id, "zai-user");
    assert_eq!(account.display_name.as_deref(), Some("Zai User"));
    assert_eq!(
        auth.api_target().unwrap().target.headers()[0].value(),
        "Bearer zai-key.secret"
    );
}

fn encrypted(value: &str) -> String {
    let key = Sha256::digest(b"test-secret");
    let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
    let nonce = [7_u8; 12];
    let mut encrypted = cipher
        .encrypt(Nonce::from_slice(&nonce), value.as_bytes())
        .unwrap();
    let tag = encrypted.split_off(encrypted.len() - 16);
    format!(
        "enc:v1:{}.{}.{}",
        URL_SAFE_NO_PAD.encode(nonce),
        URL_SAFE_NO_PAD.encode(tag),
        URL_SAFE_NO_PAD.encode(encrypted)
    )
}

fn jwt(subject: &str) -> String {
    format!(
        "e30.{}.test",
        URL_SAFE_NO_PAD.encode(serde_json::json!({"sub":subject}).to_string())
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_plan_browser_login_keeps_the_zcode_jwt_without_creating_a_coding_plan_key() {
    for provider in [GlmProvider::BigModelStartPlan, GlmProvider::ZaiStartPlan] {
        let token = jwt("user-1");
        let ready = serde_json::json!({"code":0,"data":{"status":"ready","token":token,"user":{"user_id":"user-1"}}});
        let client = Arc::new(ScriptedClient::new(vec![
            init_response(),
            ready.to_string(),
        ]));
        let secrets = Arc::new(MemorySecretStore::default());
        let auth = GlmOAuth::with_client(provider, secrets.clone(), client.clone());
        let service = Arc::new(LoginService::new(auth.clone()).await.unwrap());
        auth.install_login_service(&service).unwrap();
        let (sender, receiver) = mpsc::channel();
        service
            .install_events(Arc::new(CompletionEvents(sender)))
            .unwrap();
        service.begin(provider.login_method()).await.unwrap();
        assert!(matches!(
            receiver
                .recv_timeout(Duration::from_secs(4))
                .unwrap()
                .outcome,
            LoginCompletionOutcome::Succeeded { .. }
        ));
        let target = auth.api_target().unwrap();
        assert_eq!(
            target.target.base_url(),
            backend_client::start_plan::MODEL_URL
        );
        assert_eq!(
            target.target.headers()[0].value(),
            format!("Bearer {token}")
        );
        assert_eq!(client.requests.lock().unwrap().len(), 2);
        assert!(
            secrets
                .load(&GlmProvider::BigModel.credential_key())
                .unwrap()
                .is_none()
        );
        service
            .logout_provider(provider.provider_id())
            .await
            .unwrap();
        assert!(auth.account_id().unwrap().is_none());
    }
}

#[test]
fn start_plan_external_jwt_must_match_the_active_region_and_account() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("credentials.json");
    let token = jwt("user-1");
    let mut entries = serde_json::json!({
        "oauth:active_provider": encrypted("bigmodel"),
        "oauth:bigmodel:user_info": encrypted(r#"{"id":"user-1","rawProfile":{"email":"person@example.test"}}"#),
        "oauth:zai:user_info": encrypted(r#"{"user_id":"user-1"}"#),
        "zcodejwttoken": encrypted(&token),
    });
    std::fs::write(&path, entries.to_string()).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let auth = GlmOAuth::with_client_and_zcode(
        GlmProvider::BigModelStartPlan,
        secrets.clone(),
        Arc::new(ScriptedClient::new(vec![])),
        Some(zcode::ZCodeCredentials::at(path.clone())),
    );
    let zai = GlmOAuth::with_client_and_zcode(
        GlmProvider::ZaiStartPlan,
        secrets.clone(),
        Arc::new(ScriptedClient::new(vec![])),
        Some(zcode::ZCodeCredentials::at(path.clone())),
    );
    assert_eq!(auth.account_id().unwrap().as_deref(), Some("user-1"));
    assert!(zai.account_id().unwrap().is_none());
    assert!(
        secrets
            .load(&GlmProvider::BigModelStartPlan.credential_key())
            .unwrap()
            .is_none()
    );
    assert_eq!(
        auth.api_target().unwrap().target.headers()[0].value(),
        format!("Bearer {token}")
    );
    entries["zcodejwttoken"] = encrypted(&jwt("other-user")).into();
    std::fs::write(&path, entries.to_string()).unwrap();
    assert!(auth.account_id().unwrap().is_none());
}

#[test]
fn expired_future_and_unrelated_start_plan_buckets_do_not_grant_models() {
    let mut balance = serde_json::json!({"server_time":1000,
        "plans":[{"user_plan_id":"active","name":"Start Plan","status":"active","starts_at":900,"ends_at":2000},
                 {"user_plan_id":"expired","name":"Old plan","status":"active","starts_at":100,"ends_at":999},
                 {"user_plan_id":"future","name":"Future plan","status":"active","starts_at":1001,"ends_at":2000}],
        "balances": (["active", "expired", "other", "future"].map(|owner| serde_json::json!({
            "bucket_id":owner,"user_plan_id":owner,"show_name":"GLM Flash","capabilities":["model:GLM-5.3-Flash"],
            "total_units":100,"used_units":100,"available_units":0,"period_start":900,"period_end":2000,"expires_at":2000
        })))
    });
    for (id, field, value) in [
        ("future-period", "period_start", 1001),
        ("expired-period", "period_end", 999),
        ("expired-bucket", "expires_at", 999),
    ] {
        let mut bucket = balance["balances"][0].clone();
        bucket["bucket_id"] = id.into();
        bucket[field] = value.into();
        balance["balances"].as_array_mut().unwrap().push(bucket);
    }
    let usage = start_plan_usage(serde_json::from_value(balance).unwrap());
    assert_eq!(usage.plans, ["Start Plan"]);
    assert_eq!(
        usage.models(),
        std::collections::BTreeSet::from(["glm-5.3-flash".to_owned()])
    );
    assert_eq!(usage.limits.len(), 1);
    assert_eq!(usage.limits[0].available_units, 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_plan_balance_does_not_publish_after_a_credential_change_or_cancellation() {
    struct ChangingClient {
        secrets: Arc<MemorySecretStore>,
        cancellation: Arc<CancellationSource>,
        cancel: bool,
    }
    impl OperationClient for ChangingClient {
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
                if self.cancel {
                    self.cancellation.cancel();
                } else {
                    self.secrets
                        .store(
                            &GlmProvider::BigModelStartPlan.credential_key(),
                            &SecretValue::new(
                                serde_json::to_vec(&serde_json::json!({
                                    "account_id":"account", "email":null, "display_name":null,
                                    "model_key":"rotated-jwt", "revision":2
                                }))
                                .unwrap(),
                            ),
                        )
                        .unwrap();
                }
                Ok(ClientResponse::new(
                    200,
                    vec![],
                    br#"{"code":0,"data":{"server_time":1000,"plans":[],"balances":[]}}"#.to_vec(),
                ))
            })
        }
    }
    for cancel in [false, true] {
        let secrets = Arc::new(MemorySecretStore::default());
        secrets
            .store(
                &GlmProvider::BigModelStartPlan.credential_key(),
                &SecretValue::new(
                    serde_json::to_vec(&serde_json::json!({
                        "account_id":"account", "email":null, "display_name":null,
                        "model_key":"original-jwt", "revision":1
                    }))
                    .unwrap(),
                ),
            )
            .unwrap();
        let cancellation = Arc::new(CancellationSource::new());
        let auth = GlmOAuth::with_client(
            GlmProvider::BigModelStartPlan,
            secrets.clone(),
            Arc::new(ChangingClient {
                secrets,
                cancellation: cancellation.clone(),
                cancel,
            }),
        );
        assert_eq!(
            auth.read_start_plan("account", &cancellation.token())
                .await
                .unwrap_err(),
            if cancel {
                GlmUsageError::Cancelled
            } else {
                GlmUsageError::AccountChanged
            }
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn start_plan_generation_keeps_preflight_identity_and_rejects_rotation_during_policy() {
    struct PolicyClient {
        secrets: Arc<MemorySecretStore>,
        rotate: bool,
        requests: Mutex<Vec<ClientRequest>>,
    }
    impl OperationClient for PolicyClient {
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
                assert!(
                    request
                        .headers()
                        .iter()
                        .any(|header| header.name().eq_ignore_ascii_case("Authorization")
                            && header.value() == "Bearer checked-token")
                );
                let response = if request.url().contains("billing/balance") {
                    serde_json::json!({"code":0,"data":{"server_time":1000,
                    "plans":[{"user_plan_id":"plan","name":"Start Plan","status":"active","starts_at":900,"ends_at":2000}],
                    "balances":[{"bucket_id":"bucket","user_plan_id":"plan","show_name":"GLM Flash","capabilities":["model:glm-5.3-flash"],"total_units":1000,"used_units":0,"available_units":1000,"period_start":900,"period_end":2000,"expires_at":2000}]}})
                } else {
                    assert!(request.url().contains("client/configs"));
                    if self.rotate {
                        self.secrets.store(&GlmProvider::BigModelStartPlan.credential_key(), &SecretValue::new(serde_json::to_vec(&serde_json::json!({"account_id":"account", "email":null,"display_name":null,"model_key":"unchecked-token","revision":8})).unwrap())).unwrap();
                    }
                    serde_json::json!({"code":0,"data":{"configs":{"captcha":{"enabled":true,"skip_model_request":true}}}})
                };
                Ok(ClientResponse::new(
                    200,
                    vec![],
                    serde_json::to_vec(&response).unwrap(),
                ))
            })
        }
    }
    for rotate in [false, true] {
        let secrets = Arc::new(MemorySecretStore::default());
        secrets.store(&GlmProvider::BigModelStartPlan.credential_key(), &SecretValue::new(serde_json::to_vec(&serde_json::json!({"account_id":"account", "email":null,"display_name":null,"model_key":"checked-token","revision":7})).unwrap())).unwrap();
        let client = Arc::new(PolicyClient {
            secrets: secrets.clone(),
            rotate,
            requests: Mutex::new(vec![]),
        });
        let auth = GlmOAuth::with_client(GlmProvider::BigModelStartPlan, secrets, client.clone());
        let result = auth
            .model_api_target("glm-5.3-flash", &CancellationSource::new().token())
            .await;
        if rotate {
            assert!(result.is_err());
        } else {
            let target = result.unwrap().target;
            assert_eq!(
                target.binding().purpose(),
                ash_client::RequestPurpose::Model
            );
            assert_eq!(
                target.binding().identity(),
                &ash_client::RequestIdentity::account("bigmodel-start-plan", "account", 7)
            );
            assert_eq!(target.headers()[0].value(), "Bearer checked-token");
        }
        assert_eq!(client.requests.lock().unwrap().len(), 2);
    }
}

#[test]
fn selection_reads_live_disconnects_and_rejects_malformed_accounts() {
    let secrets = Arc::new(MemorySecretStore::default());
    let client = Arc::new(ScriptedClient::new(vec![]));
    let a = GlmOAuth::with_client(GlmProvider::BigModel, secrets.clone(), client.clone());
    let b = GlmOAuth::with_client(GlmProvider::Zai, secrets.clone(), client);
    let ready = || GlmOAuth::ready_connections([a.as_ref(), b.as_ref()].into_iter());
    assert!(ready().is_empty());
    a.store(&Credential {
        account_id: "test".into(),
        email: None,
        display_name: None,
        model_key: "test".into(),
        revision: 1,
    })
    .unwrap();
    secrets
        .store(
            &b.provider.credential_key(),
            &SecretValue::new(b"invalid".to_vec()),
        )
        .unwrap();
    assert_eq!(ready(), [a.connection_id()]);
    secrets
        .store(&a.provider.disconnected_key(), &SecretValue::new(vec![1]))
        .unwrap();
    assert!(ready().is_empty());
    secrets.delete(&a.provider.disconnected_key()).unwrap();
    assert_eq!(ready(), [a.connection_id()]);
}

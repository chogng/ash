use super::*;
use crate::TokenCredential;
use crate::now_epoch_seconds;
use ash_async_utils::CancellationSource;
use ash_client::ClientRequest;
use ash_client::ClientResponse;
use ash_client::OperationClient;
use ash_login::InteractiveLoginDriver;
use ash_login::LoginService;
use ash_secrets::MemorySecretStore;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::Mutex;

const PROFILE: &str = r#"{"userId":"user-a","email":"ada@example.test","firstName":"Ada","lastName":"Lovelace","organizationName":"Example","teamId":"team-a","subscriptionTier":"SuperGrokPro"}"#;
const TOKEN: &str =
    r#"{"access_token":"new-access","refresh_token":"new-refresh","expires_in":3600}"#;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn borrowed_grok_login_reads_subscription_without_writing_grok_or_ash_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("auth.json");
    let contents = serde_json::to_vec(&serde_json::json!({
        format!("https://auth.x.ai::{}", crate::CLIENT_ID): {
            "key": "grok-access",
            "refresh_token": "grok-owned-refresh",
            "auth_mode": "oidc",
            "user_id": "user-a",
            "principal_id": "principal-a",
            "team_id": "team-a",
            "email": "ada@example.test",
            "expires_at": "2099-01-01T00:00:00Z"
        }
    }))
    .unwrap();
    std::fs::write(&path, &contents).unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let transport = Transport::new(&[
        (
            200,
            r#"{"userId":"user-a","principalId":"principal-a","email":"ada@example.test","subscriptionTier":"SuperGrokPro"}"#,
        ),
        (
            200,
            r#"{"subscription_tier_display":"SuperGrok Heavy","allow_access":true}"#,
        ),
        (200, r#"{"config":{"creditUsagePercent":12.5}}"#),
    ]);
    let auth = SuperGrokOAuth::with_grok_auth_file(
        secrets.clone(),
        transport.clone(),
        dir.path().join("lock"),
        path.clone(),
    );
    let account_id = auth.account_id().unwrap().unwrap();
    let data = auth
        .read_subscription(&account_id, &CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(
        data.account.subscription_tier.as_deref(),
        Some("SuperGrokPro")
    );
    assert_eq!(
        auth.read_account().await.unwrap().unwrap().plan.as_deref(),
        Some("SuperGrok Heavy")
    );
    assert_eq!(transport.requests.lock().unwrap().len(), 3);
    assert_eq!(std::fs::read(&path).unwrap(), contents);
    use ash_secrets::SecretStore;
    assert!(
        secrets
            .load(&SuperGrokOAuth::credential_key())
            .unwrap()
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn borrowed_grok_login_rejects_a_changed_remote_identity() {
    for profile in [
        r#"{"userId":"user-a","principalId":"other-principal"}"#,
        r#"{"userId":"user-a","principalId":"principal-a","teamId":"other-team"}"#,
    ] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("auth.json");
        std::fs::write(
            &path,
            serde_json::to_vec(&serde_json::json!({
                format!("https://auth.x.ai::{}", crate::CLIENT_ID): {
                    "key": "grok-access",
                    "auth_mode": "oidc",
                    "user_id": "user-a",
                    "principal_id": "principal-a",
                    "team_id": "team-a",
                    "expires_at": "2099-01-01T00:00:00Z"
                }
            }))
            .unwrap(),
        )
        .unwrap();
        let secrets = Arc::new(MemorySecretStore::default());
        let auth = SuperGrokOAuth::with_grok_auth_file(
            secrets.clone(),
            Transport::new(&[(200, profile)]),
            dir.path().join("lock"),
            path,
        );
        let account_id = auth.account_id().unwrap().unwrap();
        assert_eq!(
            auth.refresh_account(&account_id, &CancellationSource::new().token())
                .await
                .unwrap_err()
                .kind(),
            SuperGrokErrorKind::AccountChanged
        );
        use ash_secrets::SecretStore;
        assert!(
            secrets
                .load(&SuperGrokOAuth::credential_key())
                .unwrap()
                .is_none()
        );
    }
}

struct Transport {
    responses: Mutex<VecDeque<ClientResponse>>,
    requests: Mutex<Vec<ClientRequest>>,
    after_request: Mutex<
        Option<
            Box<
                dyn FnOnce() -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>
                    + Send,
            >,
        >,
    >,
}

impl Transport {
    fn new(responses: &[(u16, &str)]) -> Arc<Self> {
        Arc::new(Self {
            responses: Mutex::new(
                responses
                    .iter()
                    .map(|(status, body)| {
                        ClientResponse::new(*status, vec![], body.as_bytes().to_vec())
                    })
                    .collect(),
            ),
            requests: Mutex::new(Vec::new()),
            after_request: Mutex::new(None),
        })
    }
}

impl OperationClient for Transport {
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
            let after = self.after_request.lock().unwrap().take();
            if let Some(after) = after {
                after().await;
            }
            Ok(self
                .responses
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected request"))
        })
    }
}

fn credential() -> TokenCredential {
    TokenCredential {
        access_token: "access".into(),
        refresh_token: "refresh".into(),
        token_type: "Bearer".into(),
        scope: String::new(),
        expires_at: Some(now_epoch_seconds() + 3600),
        account_id: "login-a".into(),
        credential_revision: 1,
        profile: None,
        subscription_tier_display: None,
        grok_email: None,
        grok_identity: None,
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn subscription_load_updates_login_metadata_and_reads_all_business_endpoints() {
    let dir = tempfile::tempdir().unwrap();
    let transport = Transport::new(&[
        (200, PROFILE),
        (
            200,
            r#"{"subscription_tier_display":"SuperGrok Heavy","allow_access":false,"on_demand_enabled":false}"#,
        ),
        (
            200,
            r#"{"config":{"creditUsagePercent":12.5,"prepaidBalance":{"val":"12345"}}}"#,
        ),
    ]);
    let auth = SuperGrokOAuth::with_client(
        Arc::new(MemorySecretStore::default()),
        transport.clone(),
        dir.path().join("lock"),
    );
    auth.store_credential(&credential()).unwrap();
    let service = Arc::new(LoginService::new(auth.clone()).await.unwrap());
    auth.install_login_service(&service).unwrap();
    let data = auth
        .read_subscription("login-a", &CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(data.plan(), Some("SuperGrok Heavy"));
    assert_eq!(data.settings.allow_access, Some(false));
    assert_eq!(data.billing.unwrap().credit_usage_percent, Some(12.5));
    let account = &service.read().unwrap().accounts[0];
    assert_eq!(account.email.as_deref(), Some("ada@example.test"));
    assert_eq!(account.display_name.as_deref(), Some("Ada Lovelace"));
    assert_eq!(account.plan.as_deref(), Some("SuperGrok Heavy"));
    assert_eq!(account.account.account_id, "login-a");
    let credential = auth.load_credential().unwrap().unwrap();
    assert_eq!(credential.access_token, "access");
    assert_eq!(credential.credential_revision, 1);
    assert_eq!(
        transport
            .requests
            .lock()
            .unwrap()
            .iter()
            .map(|request| request.url().to_owned())
            .collect::<Vec<_>>(),
        [
            "user?include=subscription",
            "settings",
            "billing?format=credits",
        ]
        .map(|path| format!("{}/{path}", crate::SUPERGROK_SUBSCRIPTION_API_BASE_URL))
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_refresh_shows_settings_tier_when_user_has_no_tier() {
    let dir = tempfile::tempdir().unwrap();
    let transport = Transport::new(&[
        (200, r#"{"userId":"user-a","email":"ada@example.test"}"#),
        (200, r#"{"subscription_tier_display":"SuperGrok"}"#),
    ]);
    let auth = SuperGrokOAuth::with_client(
        Arc::new(MemorySecretStore::default()),
        transport,
        dir.path().join("lock"),
    );
    auth.store_credential(&credential()).unwrap();
    let service = Arc::new(LoginService::new(auth.clone()).await.unwrap());
    auth.install_login_service(&service).unwrap();

    auth.refresh_account("login-a", &CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(
        service.read().unwrap().accounts[0].plan.as_deref(),
        Some("SuperGrok")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_refresh_recovers_one_401_and_preserves_metadata_across_token_rotation() {
    let dir = tempfile::tempdir().unwrap();
    let transport = Transport::new(&[
        (401, "private"),
        (200, TOKEN),
        (200, PROFILE),
        (200, r#"{"subscription_tier_display":"SuperGrok Heavy"}"#),
        (200, TOKEN),
    ]);
    let auth = SuperGrokOAuth::with_client(
        Arc::new(MemorySecretStore::default()),
        transport.clone(),
        dir.path().join("lock"),
    );
    auth.store_credential(&credential()).unwrap();
    auth.refresh_account("login-a", &CancellationSource::new().token())
        .await
        .unwrap();
    let target = auth.api_target().await.unwrap();
    auth.recover_unauthorized(&target).await.unwrap().unwrap();
    let saved = auth.load_credential().unwrap().unwrap();
    assert_eq!(saved.refresh_token, "new-refresh");
    assert_eq!(saved.credential_revision, 3);
    assert_eq!(
        auth.read_account().await.unwrap().unwrap().plan.as_deref(),
        Some("SuperGrok Heavy")
    );
    assert_eq!(
        auth.read_account().await.unwrap().unwrap().email.as_deref(),
        Some("ada@example.test")
    );
    assert_eq!(transport.requests.lock().unwrap().len(), 5);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_or_wrong_account_requests_do_not_send_or_publish_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let transport = Transport::new(&[(200, PROFILE)]);
    let auth = SuperGrokOAuth::with_client(
        Arc::new(MemorySecretStore::default()),
        transport.clone(),
        dir.path().join("lock"),
    );
    auth.store_credential(&credential()).unwrap();
    let cancel = CancellationSource::new();
    cancel.cancel();
    assert_eq!(
        auth.refresh_account("login-a", &cancel.token())
            .await
            .unwrap_err()
            .kind(),
        SuperGrokErrorKind::Cancelled
    );
    assert_eq!(
        auth.refresh_account("login-b", &CancellationSource::new().token())
            .await
            .unwrap_err()
            .kind(),
        SuperGrokErrorKind::AccountChanged
    );
    assert!(transport.requests.lock().unwrap().is_empty());
    let weak = Arc::downgrade(&auth);
    *transport.after_request.lock().unwrap() = Some(Box::new(move || {
        Box::pin(async move {
            let mut next = credential();
            next.account_id = "login-b".into();
            weak.upgrade().unwrap().store_credential(&next).unwrap();
        })
    }));
    assert_eq!(
        auth.refresh_account("login-a", &CancellationSource::new().token())
            .await
            .unwrap_err()
            .kind(),
        SuperGrokErrorKind::AccountChanged
    );
    let saved = auth.load_credential().unwrap().unwrap();
    assert_eq!(saved.account_id, "login-b");
    assert!(saved.profile.is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_changed_remote_identity_is_not_saved_and_status_failures_are_not_refreshed() {
    for (status, body, expected) in [
        (
            200,
            r#"{"userId":"other"}"#,
            SuperGrokErrorKind::AccountChanged,
        ),
        (403, "secret", SuperGrokErrorKind::Permission),
        (426, "secret", SuperGrokErrorKind::UpgradeRequired),
        (429, "secret", SuperGrokErrorKind::RateLimited),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let transport = Transport::new(&[(status, body)]);
        let auth = SuperGrokOAuth::with_client(
            Arc::new(MemorySecretStore::default()),
            transport.clone(),
            dir.path().join("lock"),
        );
        let mut initial = credential();
        initial.profile = Some(serde_json::from_str(PROFILE).unwrap());
        auth.store_credential(&initial).unwrap();
        let error = auth
            .refresh_account("login-a", &CancellationSource::new().token())
            .await
            .unwrap_err();
        assert_eq!(error.kind(), expected);
        assert!(!error.to_string().contains("secret"));
        assert_eq!(transport.requests.lock().unwrap().len(), 1);
        assert_eq!(
            auth.load_credential()
                .unwrap()
                .unwrap()
                .profile
                .as_ref()
                .unwrap()
                .user_id,
            "user-a"
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "Reads the existing Grok access token without refreshing or modifying Grok credentials"]
async fn live_subscription_backend() {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .expect("home directory");
    let path = std::path::PathBuf::from(home).join(".grok/auth.json");
    let before = zeroize::Zeroizing::new(std::fs::read(&path).expect("Grok login required"));
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::default());
    let auth = SuperGrokOAuth::production(secrets, dir.path().join("lock")).unwrap();
    let account_id = auth
        .account_id()
        .unwrap()
        .expect("Grok OAuth login required");
    let result = auth
        .read_subscription(&account_id, &CancellationSource::new().token())
        .await;
    let after = zeroize::Zeroizing::new(std::fs::read(&path).unwrap());
    assert!(*before == *after, "Grok auth changed during read-only test");
    let data = result.unwrap_or_else(|error| panic!("subscription query failed: {error}"));
    assert!(!data.account.user_id.is_empty());
    println!(
        "xAI account, settings and subscription usage queries passed; Grok credentials unchanged"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_commit_keeps_a_concurrently_rotated_token_and_discards_cancelled_results() {
    let dir = tempfile::tempdir().unwrap();
    let transport = Transport::new(&[
        (200, PROFILE),
        (200, r#"{"subscription_tier_display":"SuperGrok Heavy"}"#),
        (200, r#"{"userId":"user-a","email":"changed@example.test"}"#),
    ]);
    let auth = SuperGrokOAuth::with_client(
        Arc::new(MemorySecretStore::default()),
        transport.clone(),
        dir.path().join("lock"),
    );
    auth.store_credential(&credential()).unwrap();
    let weak = Arc::downgrade(&auth);
    *transport.after_request.lock().unwrap() = Some(Box::new(move || {
        Box::pin(async move {
            let mut rotated = credential();
            rotated.access_token = "rotated-access".into();
            rotated.refresh_token = "rotated-refresh".into();
            rotated.credential_revision = 2;
            weak.upgrade().unwrap().store_credential(&rotated).unwrap();
        })
    }));
    auth.refresh_account("login-a", &CancellationSource::new().token())
        .await
        .unwrap();
    let saved = auth.load_credential().unwrap().unwrap();
    assert_eq!(saved.access_token, "rotated-access");
    assert_eq!(saved.refresh_token, "rotated-refresh");
    assert_eq!(saved.credential_revision, 2);
    let cancel = CancellationSource::new();
    let source = cancel.clone();
    *transport.after_request.lock().unwrap() = Some(Box::new(move || {
        Box::pin(async move {
            source.cancel();
        })
    }));
    assert_eq!(
        auth.refresh_account("login-a", &cancel.token())
            .await
            .unwrap_err()
            .kind(),
        SuperGrokErrorKind::Cancelled
    );
    assert_eq!(
        auth.load_credential()
            .unwrap()
            .unwrap()
            .profile
            .as_ref()
            .unwrap()
            .email
            .as_deref(),
        Some("ada@example.test")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_slower_profile_read_cannot_overwrite_a_newer_read() {
    let dir = tempfile::tempdir().unwrap();
    let transport = Transport::new(&[
        (200, PROFILE),
        (200, r#"{"subscription_tier_display":"SuperGrok Heavy"}"#),
        (
            200,
            r#"{"userId":"user-a","email":"old@example.test","teamId":"team-a"}"#,
        ),
        (200, r#"{"subscription_tier_display":"SuperGrok"}"#),
    ]);
    let auth = SuperGrokOAuth::with_client(
        Arc::new(MemorySecretStore::default()),
        transport.clone(),
        dir.path().join("lock"),
    );
    auth.store_credential(&credential()).unwrap();
    let service = Arc::new(LoginService::new(auth.clone()).await.unwrap());
    auth.install_login_service(&service).unwrap();
    let weak = Arc::downgrade(&auth);
    *transport.after_request.lock().unwrap() = Some(Box::new(move || {
        Box::pin(async move {
            weak.upgrade()
                .unwrap()
                .refresh_account("login-a", &CancellationSource::new().token())
                .await
                .unwrap();
        })
    }));
    assert_eq!(
        auth.refresh_account("login-a", &CancellationSource::new().token())
            .await
            .unwrap_err()
            .kind(),
        SuperGrokErrorKind::AccountChanged
    );
    assert_eq!(
        auth.read_account().await.unwrap().unwrap().email.as_deref(),
        Some("ada@example.test")
    );
    assert_eq!(
        service.read().unwrap().accounts[0].email.as_deref(),
        Some("ada@example.test")
    );
}

use super::*;
use ash_client::ClientError;
use ash_client::ClientResponse;
use ash_http_client::HttpResponse;
use ash_secrets::MemorySecretStore;
use std::collections::VecDeque;
use std::sync::Mutex;
use std::thread;

struct ScriptedClient {
    responses: Mutex<VecDeque<ClientResponse>>,
    requests: Mutex<Vec<ClientRequest>>,
}

impl ScriptedClient {
    fn new(bodies: impl IntoIterator<Item = &'static str>) -> Self {
        Self {
            responses: Mutex::new(
                bodies
                    .into_iter()
                    .map(|body| HttpResponse::new(200, Vec::new(), body.as_bytes().to_vec()))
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

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_profile_is_bound_to_the_current_device_login() {
    use ash_secrets::SecretStore;
    let client = Arc::new(ScriptedClient::new([
        r#"{"user_id":"user-a","nickname":"Ada","email":"ada@example.test","user_level_name":"Allegro"}"#,
    ]));
    let secrets = Arc::new(MemorySecretStore::default());
    let key = SecretKey::new(CREDENTIAL_KEY).unwrap();
    let credential = |device_id: &str| {
        SecretValue::new(format!(r#"{{"access_token":"fixture","refresh_token":"refresh","token_type":"Bearer","scope":"coding","expires_at":4102444800,"device_id":"{device_id}","credential_revision":1}}"#).into_bytes())
    };
    secrets.store(&key, &credential("device-a")).unwrap();
    let runtime = KimiOAuth::with_client(secrets.clone(), client);
    runtime
        .refresh_account(
            &runtime
                .read_account()
                .await
                .unwrap()
                .unwrap()
                .account
                .account_id,
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert_eq!(
        runtime
            .read_account()
            .await
            .unwrap()
            .unwrap()
            .plan
            .as_deref(),
        Some("Allegro")
    );
    secrets.store(&key, &credential("device-b")).unwrap();
    let account = runtime.read_account().await.unwrap().unwrap();
    assert_eq!(account.plan, None);
    assert_eq!(account.email, None);
    assert_eq!(
        runtime
            .read_subscription("other", &CancellationSource::new().token())
            .await
            .unwrap_err()
            .kind(),
        KimiErrorKind::AccountChanged
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn device_flow_persists_tokens_and_projects_an_authenticated_api_target() {
    let client = Arc::new(ScriptedClient::new([
        r#"{"device_code":"device-secret","user_code":"ABCD-EFGH","verification_uri":"https://kimi.com/device","verification_uri_complete":"https://kimi.com/device?code=ABCD-EFGH","expires_in":60,"interval":0}"#,
        r#"{"error":"authorization_pending"}"#,
        r#"{"access_token":"access-secret","refresh_token":"refresh-secret","token_type":"Bearer","scope":"coding","expires_in":3600}"#,
    ]));
    let secrets = Arc::new(MemorySecretStore::default());
    let runtime = KimiOAuth::with_client_and_poll_interval(
        secrets.clone(),
        client.clone(),
        Duration::from_millis(1),
    );
    let driver: Arc<dyn InteractiveLoginDriver> = runtime.clone();
    let service = Arc::new(LoginService::new(driver).await.unwrap());
    runtime.install_login_service(&service).unwrap();

    let started = service.begin(LoginMethod::KimiDeviceCode).await.unwrap();
    assert!(matches!(
        started,
        BeginLogin::DeviceCode {
            ref verification_url,
            ref user_code,
            ..
        } if verification_url == "https://kimi.com/device?code=ABCD-EFGH"
            && user_code == "ABCD-EFGH"
    ));
    for _ in 0..100 {
        if !service.read().unwrap().accounts.is_empty() {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    let state = service.read().unwrap();
    assert_eq!(state.accounts.len(), 1);
    assert_eq!(state.accounts[0].account.provider, KIMI_PROVIDER_ID);
    assert_eq!(state.accounts[0].status, AccountStatus::Ready);

    let target = runtime.api_target().await.unwrap();
    assert_eq!(target.base_url(), KIMI_CODE_API_BASE_URL);
    assert!(target.headers().iter().any(|header| {
        header.name() == "Authorization" && header.value() == "Bearer access-secret"
    }));
    assert!(
        target
            .headers()
            .iter()
            .any(|header| { header.name() == "X-Msh-Platform" && header.value() == "Ash" })
    );

    let requests = client.requests.lock().unwrap();
    assert_eq!(requests[0].url(), DEVICE_AUTHORIZATION_URL);
    assert_eq!(requests[1].url(), TOKEN_URL);
    assert!(
        std::str::from_utf8(requests[1].body())
            .unwrap()
            .contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code")
    );
    let device_ids = requests
        .iter()
        .flat_map(|request| request.headers())
        .filter(|header| header.name() == "X-Msh-Device-Id")
        .map(HttpHeader::value)
        .collect::<Vec<_>>();
    assert!(device_ids.windows(2).all(|pair| pair[0] == pair[1]));
    assert!(
        secrets
            .load(&KimiOAuth::credential_key())
            .unwrap()
            .is_some()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn api_target_refreshes_expiring_credentials_and_rotates_the_stored_revision() {
    let client = Arc::new(ScriptedClient::new([
        r#"{"access_token":"new-access","refresh_token":"new-refresh","token_type":"Bearer","scope":"coding","expires_in":3600}"#,
    ]));
    let secrets = Arc::new(MemorySecretStore::default());
    let runtime = KimiOAuth::with_client(secrets, client.clone());
    runtime
        .store_credential(&TokenCredential {
            access_token: "old-access".into(),
            refresh_token: "old-refresh".into(),
            token_type: "Bearer".into(),
            scope: "coding".into(),
            expires_at: Some(now_epoch_seconds()),
            device_id: "device-id".into(),
            credential_revision: 7,
        })
        .unwrap();
    let driver: Arc<dyn InteractiveLoginDriver> = runtime.clone();
    let login = Arc::new(LoginService::new(driver).await.unwrap());
    runtime.install_login_service(&login).unwrap();

    let identity_before_refresh = runtime.read_account().await.unwrap().unwrap().account;
    let target = runtime.api_target().await.unwrap();
    assert!(target.headers().iter().any(|header| {
        header.name() == "Authorization" && header.value() == "Bearer new-access"
    }));
    let account = runtime.read_account().await.unwrap().unwrap();
    assert_eq!(account.account, identity_before_refresh);
    assert_eq!(account.credential_revision, 8);
    assert_eq!(login.read().unwrap().accounts[0].credential_revision, 8);
    let requests = client.requests.lock().unwrap();
    let body = std::str::from_utf8(requests[0].body()).unwrap();
    assert!(body.contains("grant_type=refresh_token"));
    assert!(body.contains("refresh_token=old-refresh"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn background_metadata_leaves_the_standby_credential_for_request_time_refresh() {
    let client = Arc::new(ScriptedClient::new([
        r#"{"user_id":"user-a","user_level_name":"Allegro"}"#,
        r#"{"access_token":"new-access","refresh_token":"new-refresh","token_type":"Bearer","expires_in":3600}"#,
        r#"{"user_id":"user-a","user_level_name":"Allegro"}"#,
    ]));
    let secrets = Arc::new(MemorySecretStore::default());
    let runtime = KimiOAuth::with_client(secrets.clone(), client.clone());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("desktop.toml");
    let reused = Arc::new(KimiDesktop::at(path.clone(), secrets));
    let mut credential = TokenCredential {
        access_token: "old-access".into(),
        refresh_token: "old-refresh".into(),
        token_type: "Bearer".into(),
        scope: "coding".into(),
        expires_at: Some(now_epoch_seconds() + 3600),
        device_id: "device-id".into(),
        credential_revision: 1,
    };
    runtime.store_credential(&credential).unwrap();
    let login = Arc::new(
        LoginService::new(runtime.clone())
            .await
            .unwrap()
            .with_account_metadata_refreshers([
                runtime.account_metadata_refresher(Some(reused.clone()))
            ])
            .unwrap(),
    );
    runtime.install_login_service(&login).unwrap();
    let account = runtime.read_account().await.unwrap().unwrap().account;
    let cancellation = CancellationSource::new();
    let observe = async || {
        login
            .refresh_account_metadata(KIMI_PROVIDER_ID, &account.account_id, &cancellation.token())
            .await
            .unwrap();
    };
    observe().await;

    std::fs::write(
        path,
        "[providers.daimon-kimi-code]\ntype = \"kimi\"\nbase_url = \"https://agent-gw.kimi.com/coding/v1\"\napi_key = \"desktop-key\"\n",
    )
    .unwrap();
    credential.expires_at = Some(1);
    runtime.store_credential(&credential).unwrap();
    observe().await;
    assert_eq!(client.requests.lock().unwrap().len(), 1);
    assert_eq!(
        runtime
            .load_credential()
            .unwrap()
            .unwrap()
            .credential_revision,
        1
    );

    // A request that needs the fallback can still renew it with reuse enabled.
    runtime.api_target().await.unwrap();
    assert_eq!(
        runtime
            .load_credential()
            .unwrap()
            .unwrap()
            .credential_revision,
        2
    );

    reused.set_reuse_enabled(false).await.unwrap();
    observe().await;
    let requests = client.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests[0].url().ends_with("/me"));
    assert_eq!(requests[1].url(), TOKEN_URL);
    assert!(requests[2].url().ends_with("/me"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn logout_removes_only_the_local_kimi_oauth_envelope() {
    let client = Arc::new(ScriptedClient::new([]));
    let secrets = Arc::new(MemorySecretStore::default());
    let runtime = KimiOAuth::with_client(secrets.clone(), client);
    runtime
        .store_credential(&TokenCredential {
            access_token: "access".into(),
            refresh_token: "refresh".into(),
            token_type: "Bearer".into(),
            scope: "coding".into(),
            expires_at: Some(now_epoch_seconds() + 3600),
            device_id: "device-id".into(),
            credential_revision: 1,
        })
        .unwrap();

    runtime
        .logout(&runtime.read_account().await.unwrap().unwrap().account)
        .await
        .unwrap();

    assert!(
        secrets
            .load(&KimiOAuth::credential_key())
            .unwrap()
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_login_retires_the_account_identity_even_at_the_same_revision() {
    let client = Arc::new(ScriptedClient::new([]));
    let runtime = KimiOAuth::with_client(Arc::new(MemorySecretStore::default()), client.clone());
    let credential = |device_id: &str| TokenCredential {
        access_token: "same-token".into(),
        refresh_token: "same-refresh".into(),
        token_type: "Bearer".into(),
        scope: "coding".into(),
        expires_at: Some(now_epoch_seconds() + 3600),
        device_id: device_id.into(),
        credential_revision: 1,
    };
    runtime.store_credential(&credential("device-a")).unwrap();
    let login = LoginService::new(runtime.clone()).await.unwrap();
    let previous = login.read().unwrap().accounts[0].clone();
    runtime.store_credential(&credential("device-b")).unwrap();
    let current = login.refresh().await.unwrap().accounts[0].clone();
    assert_ne!(previous.account, current.account);
    assert_eq!(previous.credential_revision, current.credential_revision);
    assert_eq!(previous.plan, current.plan);
    assert!(!previous.account.account_id.contains("device-a"));
    assert!(!current.account.account_id.contains("device-b"));
    let cancellation = CancellationSource::new();
    assert_eq!(
        runtime
            .read_subscription(&previous.account.account_id, &cancellation.token())
            .await
            .unwrap_err()
            .kind(),
        KimiErrorKind::AccountChanged
    );
    assert_eq!(
        runtime
            .refresh_account(&previous.account.account_id, &cancellation.token())
            .await
            .unwrap_err()
            .kind(),
        KimiErrorKind::AccountChanged
    );
    assert_eq!(
        runtime.logout(&previous.account).await.unwrap_err().kind(),
        LoginErrorKind::Conflict
    );
    assert!(runtime.subscription_ready().unwrap());
    assert!(client.requests.lock().unwrap().is_empty());
}

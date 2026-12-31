//! Runs the App Server's actual provider adapter against the Cargo-built extension executable.
#[path = "../../../crates/app-server/src/github_authentication.rs"]
mod host;

use ash_http_client::HttpClient;
use ash_http_client::HttpClientError;
use ash_http_client::HttpResponse;
use ash_login::AccountState;
use ash_login::BeginLogin;
use ash_login::CancelLoginOutcome;
use ash_login::LoginCompletion;
use ash_login::LoginErrorKind;
use ash_login::LoginEvents;
use ash_login::LoginMethod;
use ash_login::LoginService;
use ash_secrets::MemorySecretStore;
use ash_secrets::SecretValue;
use github::GitHubAccountManager;
use github::GitHubBrowserConfig;
use github::GitHubCredentialProvider;
use host::GitHubAuthenticationProvider;
use host::GitHubAuthenticationRuntime;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::mpsc;
use std::time::Duration;

#[derive(Default)]
struct Http {
    calls: Mutex<Vec<String>>,
    replies: Mutex<std::collections::VecDeque<(u16, serde_json::Value)>>,
    bodies: Mutex<Vec<String>>,
}
impl HttpClient for Http {
    fn send_async<'a>(
        &'a self,
        request: &'a ash_http_client::HttpRequest,
        _: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_http_client::HttpClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            self.calls.lock().unwrap().push(request.url().into());
            self.bodies
                .lock()
                .unwrap()
                .push(String::from_utf8_lossy(request.body()).into_owned());
            if let Some((status, body)) = self.replies.lock().unwrap().pop_front() {
                return Ok(HttpResponse::new(
                    status,
                    Vec::new(),
                    serde_json::to_vec(&body).unwrap(),
                ));
            }
            let body = if request.url().ends_with("/token") {
                br#"{"access_token":"browser-token","refresh_token":"refresh-token","expires_in":28800,"token_type":"bearer"}"#.to_vec()
            } else {
                br#"{"id":42,"login":"alice"}"#.to_vec()
            };
            Ok(HttpResponse::new(200, Vec::new(), body))
        })
    }
}
struct Events(mpsc::Sender<AccountState>, mpsc::Sender<LoginCompletion>);
impl LoginEvents for Events {
    fn account_updated(&self, account: AccountState) {
        let _ = self.0.send(account);
    }
    fn login_completed(&self, completion: LoginCompletion) {
        let _ = self.1.send(completion);
    }
}
fn policy() -> Arc<ash_core_plugins::EditorExtensionPolicy> {
    let profile = tempfile::tempdir().unwrap();
    Arc::new(
        ash_core_plugins::EditorExtensionPolicy::open(
            profile.path().join("editor-extension-policy.json"),
        )
        .unwrap(),
    )
}
fn runtime() -> (Arc<GitHubAuthenticationRuntime>, Arc<Http>) {
    runtime_with_policy(policy())
}
fn runtime_with_policy(
    policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
) -> (Arc<GitHubAuthenticationRuntime>, Arc<Http>) {
    let http = Arc::new(Http::default());
    let runtime = GitHubAuthenticationRuntime::open(
        env!("CARGO_BIN_EXE_ash-github-authentication").into(),
        vec![GitHubBrowserConfig {
            host: "github.com".into(),
            client_id: "client".into(),
            broker_base_url: url::Url::parse("https://auth.example.com/").unwrap(),
        }],
        http.clone(),
        Arc::new(MemorySecretStore::default()),
        policy,
    )
    .unwrap();
    (runtime, http)
}
fn window(
    runtime: Arc<GitHubAuthenticationRuntime>,
) -> (
    Arc<GitHubAuthenticationProvider>,
    Arc<LoginService>,
    mpsc::Receiver<AccountState>,
    mpsc::Receiver<LoginCompletion>,
) {
    let provider = GitHubAuthenticationProvider::new(runtime);
    let service = Arc::new(LoginService::deferred(provider.clone()));
    provider.install_login_service(&service);
    let (updated_tx, updated_rx) = mpsc::channel();
    let (completed_tx, completed_rx) = mpsc::channel();
    service
        .install_events(Arc::new(Events(updated_tx, completed_tx)))
        .unwrap();
    (provider, service, updated_rx, completed_rx)
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_windows_share_one_session_and_logout_invalidates_captured_grants() {
    let (runtime, http) = runtime();
    assert!(runtime.matches(
        std::path::Path::new(env!("CARGO_BIN_EXE_ash-github-authentication")),
        &[GitHubBrowserConfig {
            host: "github.com".into(),
            client_id: "client".into(),
            broker_base_url: url::Url::parse("https://auth.example.com/").unwrap()
        }]
    ));
    let (first, first_login, first_updates, _) = window(runtime.clone());
    let (second, second_login, second_updates, _) = window(runtime);
    assert!(first_login.refresh().await.unwrap().accounts.is_empty());
    assert!(second_login.refresh().await.unwrap().accounts.is_empty());
    let source = ash_async_utils::CancellationSource::new();
    let account = first
        .connect_token(
            "github.com",
            SecretValue::new(b"account-token".to_vec()),
            &source.token(),
        )
        .await
        .unwrap();
    assert_eq!(
        first.accounts().await.unwrap(),
        second.accounts().await.unwrap()
    );
    assert_eq!(http.calls.lock().unwrap().len(), 1);
    let grant = second.authorization_for(&account.id).await.unwrap();
    assert_eq!(
        second.token(&grant).await.unwrap().expose(),
        b"account-token"
    );
    assert!(
        first_updates
            .try_iter()
            .any(|state| state.accounts.len() == 1)
    );
    assert!(
        second_updates
            .try_iter()
            .any(|state| state.accounts.len() == 1)
    );
    let observed = first.account_revision().current();
    second_login
        .logout_account(&ash_login::AccountRef {
            provider: "github".into(),
            account_id: account.id,
        })
        .await
        .unwrap();
    let logged_out = second.account_revision().current();
    assert!(logged_out > observed);
    // A stale tool grant cannot invalidate the newer state in either window.
    first.account_revision().invalidate(observed);
    assert_eq!(first.account_revision().current(), logged_out);
    assert!(first_login.read().unwrap().accounts.is_empty());
    assert!(second_login.read().unwrap().accounts.is_empty());
    assert_eq!(
        first.token(&grant).await.unwrap_err().kind(),
        LoginErrorKind::ExternalLoginRequired
    );
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn browser_login_has_one_owner_and_completion_updates_both_windows() {
    use std::io::Read;
    use std::io::Write;
    let (runtime, _) = runtime();
    let (_, first, _, first_completed) = window(runtime.clone());
    let (_, second, second_updates, second_completed) = window(runtime);
    let BeginLogin::Browser {
        login_id,
        authorization_url,
    } = first.begin(LoginMethod::GitHubBrowser).await.unwrap()
    else {
        panic!("browser login expected")
    };
    assert_eq!(
        second
            .begin(LoginMethod::GitHubBrowser)
            .await
            .unwrap_err()
            .kind(),
        LoginErrorKind::Conflict
    );
    assert_eq!(
        second.cancel(&login_id).await.unwrap(),
        CancelLoginOutcome::NotFound
    );
    let authorization = url::Url::parse(&authorization_url).unwrap();
    let params: std::collections::BTreeMap<_, _> =
        authorization.query_pairs().into_owned().collect();
    let callback = url::Url::parse(&params["redirect_uri"]).unwrap();
    let mut socket = std::net::TcpStream::connect(("127.0.0.1", callback.port().unwrap())).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    write!(
        socket,
        "GET {}?state={}&code=code HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        callback.path(),
        params["state"]
    )
    .unwrap();
    let mut response = String::new();
    socket.read_to_string(&mut response).unwrap();
    assert!(response.contains("200 OK"));
    assert_eq!(
        first_completed
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .login_id,
        login_id
    );
    let until = std::time::Instant::now() + Duration::from_secs(5);
    loop {
        let state = second_updates
            .recv_timeout(until.saturating_duration_since(std::time::Instant::now()))
            .unwrap();
        if state.accounts.len() == 1 {
            break;
        }
    }
    assert!(second_completed.try_recv().is_err());
    assert_eq!(
        first.read().unwrap().accounts,
        second.read().unwrap().accounts
    );
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_the_origin_attempt_allows_another_window_to_start() {
    let (runtime, _) = runtime();
    let (_, first, _, completed) = window(runtime.clone());
    let (_, second, _, _) = window(runtime);
    let started = first.begin(LoginMethod::GitHubBrowser).await.unwrap();
    assert_eq!(
        first.cancel(started.login_id()).await.unwrap(),
        CancelLoginOutcome::Cancelled
    );
    let next = second.begin(LoginMethod::GitHubBrowser).await.unwrap();
    second.cancel(next.login_id()).await.unwrap();
    assert!(completed.try_recv().is_err());
}

#[test]
fn unbundled_client_has_no_authentication_executable_fallback() {
    let installation = ash_install_context::InstallContext::current();
    if let Some(layout) = installation.package_layout() {
        assert!(
            host::product_executable()
                .unwrap()
                .starts_with(layout.binary_directory())
        );
    } else {
        assert!(host::product_executable().is_none());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_during_token_validation_does_not_save_an_account() {
    struct WaitingHttp(mpsc::Sender<()>);
    impl HttpClient for WaitingHttp {
        fn send_async<'a>(
            &'a self,
            _: &'a ash_http_client::HttpRequest,
            cancellation: &'a ash_http_client::CancellationToken,
            sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
        ) -> ash_http_client::HttpFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(ash_http_client::HttpClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                self.0.send(()).unwrap();
                // Yield to the supervisor so it can propagate caller cancellation to this request.
                tokio::time::timeout(Duration::from_secs(5), cancellation.cancelled())
                    .await
                    .expect("the host must cancel the pending HTTP request");
                Err(HttpClientError::Transport("cancelled".into()))
            })
        }
    }
    let (entered, entered_rx) = mpsc::channel();
    let runtime = GitHubAuthenticationRuntime::open(
        env!("CARGO_BIN_EXE_ash-github-authentication").into(),
        Vec::new(),
        Arc::new(WaitingHttp(entered)),
        Arc::new(MemorySecretStore::default()),
        policy(),
    )
    .unwrap();
    let (provider, _, _, _) = window(runtime);
    let source = ash_async_utils::CancellationSource::new();
    let calling_provider = provider.clone();
    let cancellation = source.token();
    let call = tokio::spawn(async move {
        calling_provider
            .connect_token(
                "github.com",
                SecretValue::new(b"cancel-token".to_vec()),
                &cancellation,
            )
            .await
    });
    entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    source.cancel();
    assert!(call.await.unwrap().is_err());
    assert!(provider.accounts().await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn logout_stops_another_windows_pending_login_with_one_terminal_event() {
    let (runtime, _) = runtime();
    let (provider, first, _, completed) = window(runtime.clone());
    let (_, second, _, _) = window(runtime);
    let cancellation = ash_async_utils::CancellationSource::new();
    let account = provider
        .connect_token(
            "github.com",
            SecretValue::new(b"initial-token".to_vec()),
            &cancellation.token(),
        )
        .await
        .unwrap();
    let started = first.begin(LoginMethod::GitHubBrowser).await.unwrap();
    second
        .logout_account(&ash_login::AccountRef {
            provider: "github".into(),
            account_id: account.id,
        })
        .await
        .unwrap();
    let completion = completed.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(completion.login_id, *started.login_id());
    assert!(matches!(
        completion.outcome,
        ash_login::LoginCompletionOutcome::Failed { .. }
    ));
    assert!(completed.try_recv().is_err());
    assert!(provider.accounts().await.unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_disablement_stops_the_real_provider_and_restores_saved_accounts_on_enable() {
    use ash_core_plugins::EditorExtensionPolicy;
    use ash_core_plugins::EditorExtensionPolicyAction;
    let profile = tempfile::tempdir().unwrap();
    let path = profile.path().join("editor-extension-policy.json");
    let policy = Arc::new(EditorExtensionPolicy::open(path.clone()).unwrap());
    let (runtime, http) = runtime_with_policy(policy.clone());
    let (first, first_login, _, completed) = window(runtime.clone());
    let (second, second_login, _, _) = window(runtime.clone());
    let control = first.runtime();
    assert!(!control.is_running());
    let source = ash_async_utils::CancellationSource::new();
    let account = first
        .connect_token(
            "github.com",
            SecretValue::new(b"saved-token".to_vec()),
            &source.token(),
        )
        .await
        .unwrap();
    assert!(control.is_running());
    let grant = second.authorization_for(&account.id).await.unwrap();
    first_login.begin(LoginMethod::GitHubBrowser).await.unwrap();
    policy
        .set_built_in_enablement(
            control.id(),
            EditorExtensionPolicyAction::Disable,
            policy.generation(),
        )
        .unwrap();
    control.reconcile_enablement().await.unwrap();
    assert!(!control.is_running());
    assert!(first_login.read().unwrap().accounts.is_empty());
    assert!(second_login.read().unwrap().accounts.is_empty());
    assert!(first.accounts().await.unwrap().is_empty());
    assert!(second.token(&grant).await.is_err());
    assert!(first_login.begin(LoginMethod::GitHubBrowser).await.is_err());
    assert!(matches!(
        completed
            .recv_timeout(Duration::from_secs(5))
            .unwrap()
            .outcome,
        ash_login::LoginCompletionOutcome::Failed { .. }
    ));
    assert!(
        !EditorExtensionPolicy::open(path)
            .unwrap()
            .is_extension_enabled(control.id())
    );
    policy
        .set_built_in_enablement(
            control.id(),
            EditorExtensionPolicyAction::Enable,
            policy.generation(),
        )
        .unwrap();
    control.reconcile_enablement().await.unwrap();
    assert!(control.is_running());
    assert_eq!(second.accounts().await.unwrap(), vec![account]);
    assert_eq!(http.calls.lock().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_disabled_profile_does_not_start_the_real_provider_until_enabled() {
    use ash_core_plugins::EditorExtensionPolicyAction;
    let profile = tempfile::tempdir().unwrap();
    let policy = Arc::new(
        ash_core_plugins::EditorExtensionPolicy::open(profile.path().join("policy.json")).unwrap(),
    );
    policy
        .set_built_in_enablement(
            "ash.github-authentication",
            EditorExtensionPolicyAction::Disable,
            policy.generation(),
        )
        .unwrap();
    let (runtime, _) = runtime_with_policy(policy.clone());
    let (provider, login, _, _) = window(runtime);
    let control = provider.runtime();
    assert!(!control.is_running());
    assert!(login.refresh().await.unwrap().accounts.is_empty());
    assert!(!control.is_running());
    policy
        .set_built_in_enablement(
            control.id(),
            EditorExtensionPolicyAction::Enable,
            policy.generation(),
        )
        .unwrap();
    control.reconcile_enablement().await.unwrap();
    assert!(control.is_running());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connector_grants_use_the_profile_process_without_changing_desktop_accounts() {
    use github::connector::*;
    use serde_json::json;
    let (runtime, http) = runtime();
    let provider = GitHubAuthenticationProvider::new(runtime);
    let browser = |action| GitHubConnectorRequest::Browser {
        config: GitHubBrokeredOAuthConfig {
            broker_base_url: url::Url::parse("https://connector.example/").unwrap(),
            client_id: "public-client".into(),
            scopes: vec!["repo".into()],
        },
        action,
    };
    let redirect_uri = "http://127.0.0.1:49152/callback".to_string();
    let GitHubConnectorResponse::AuthorizationUrl(url) = provider
        .connector(browser(BrowserAction::Authorize {
            redirect_uri: redirect_uri.clone(),
            state: "state".into(),
            challenge: "challenge".into(),
        }))
        .await
        .unwrap()
    else {
        panic!()
    };
    assert!(url.starts_with("https://connector.example/v1/oauth/github/authorize?"));
    assert!(url.contains("code_challenge=challenge") && url.contains("scope=repo"));
    let token = |access| json!({"account_id":"42","account_display_name":"Octocat","access_token":access,"refresh_token":"refresh","token_type":"bearer","scope":"repo"});
    http.replies.lock().unwrap().extend([
        (200, token("first")),
        (200, token("second")),
        (404, json!({})),
    ]);
    let GitHubConnectorResponse::Connected(grant) = provider
        .connector(browser(BrowserAction::Exchange {
            redirect_uri,
            code: b"one-shot-code".to_vec(),
            verifier: "verifier".into(),
        }))
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(grant.account_id, "42");
    assert_eq!(grant.runtime_secret, b"first");
    let GitHubConnectorResponse::Refreshed {
        runtime_secret,
        secret,
    } = provider
        .connector(browser(BrowserAction::Refresh(grant.secret)))
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(runtime_secret, b"second");
    assert!(matches!(
        provider
            .connector(browser(BrowserAction::Revoke(secret)))
            .await
            .unwrap(),
        GitHubConnectorResponse::Revoked
    ));
    assert!(
        http.calls
            .lock()
            .unwrap()
            .last()
            .unwrap()
            .ends_with("/v1/oauth/github/revoke")
    );
    assert!(http.bodies.lock().unwrap()[0].contains("code_verifier=verifier"));
    assert!(http.bodies.lock().unwrap()[1].contains("refresh_token=refresh"));
    let device = |action| GitHubConnectorRequest::Device {
        config: GitHubDeviceOAuthConfig {
            client_id: "public-client".into(),
            scopes: vec!["repo".into()],
        },
        action,
    };
    http.replies.lock().unwrap().extend([
        (200,json!({"device_code":"secret","user_code":"ABCD-EFGH","verification_uri":"https://github.com/login/device","expires_in":600,"interval":5})),
        (200,json!({"error":"authorization_pending"})),
        (200,json!({"error":"slow_down"})),
        (200,json!({"access_token":"device-grant"})),
        (200,json!({"id":7,"login":"octocat"})),
    ]);
    let GitHubConnectorResponse::Device {
        device_code,
        user_code,
        ..
    } = provider
        .connector(device(DeviceAction::Start))
        .await
        .unwrap()
    else {
        panic!()
    };
    assert_eq!(user_code, "ABCD-EFGH");
    let poll = || device(DeviceAction::Poll(device_code.clone()));
    assert!(matches!(
        provider.connector(poll()).await.unwrap(),
        GitHubConnectorResponse::Pending
    ));
    assert!(matches!(
        provider.connector(poll()).await.unwrap(),
        GitHubConnectorResponse::SlowDown
    ));
    let GitHubConnectorResponse::Connected(grant) = provider.connector(poll()).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(grant.account_display_name, "octocat");
    assert_eq!(grant.account_id, "7");
    assert_eq!(grant.runtime_secret, b"device-grant");
    assert!(
        http.bodies
            .lock()
            .unwrap()
            .iter()
            .all(|body| !body.contains("client_secret"))
    );
    assert!(provider.accounts().await.unwrap().is_empty());
    assert!(http.replies.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn connector_requests_reject_invalid_brokers_and_stop_when_disabled() {
    use ash_core_plugins::EditorExtensionPolicyAction;
    use ash_external_ext::BuiltInExtensionRuntime;
    use github::connector::*;
    let profile = tempfile::tempdir().unwrap();
    let policy = Arc::new(
        ash_core_plugins::EditorExtensionPolicy::open(profile.path().join("policy.json")).unwrap(),
    );
    let (runtime, http) = runtime_with_policy(policy.clone());
    let provider = GitHubAuthenticationProvider::new(runtime.clone());
    let request = |url: &str| GitHubConnectorRequest::Browser {
        config: GitHubBrokeredOAuthConfig {
            client_id: "public-client".into(),
            broker_base_url: url::Url::parse(url).unwrap(),
            scopes: vec!["repo".into()],
        },
        action: BrowserAction::Exchange {
            redirect_uri: "http://127.0.0.1/callback".into(),
            code: b"code".to_vec(),
            verifier: "verifier".into(),
        },
    };
    for url in [
        "http://invalid.example/",
        "https://user@invalid.example/",
        "https://invalid.example/path",
        "https://invalid.example/?query",
    ] {
        assert!(
            matches!(provider.connector(request(url)).await,Err(error) if error.kind()==LoginErrorKind::InvalidInput)
        );
    }
    policy
        .set_built_in_enablement(host::EXTENSION_ID, EditorExtensionPolicyAction::Disable, 1)
        .unwrap();
    runtime.reconcile_enablement().await.unwrap();
    assert!(
        provider
            .connector(request("https://broker.example/"))
            .await
            .is_err()
    );
    assert!(http.calls.lock().unwrap().is_empty());
    assert!(!runtime.is_running());
}

//! Exercises the product adapter against the actual independently built executable.
#[path = "../../../crates/app-server/src/github_extension/runtime.rs"]
mod host;

use ash_async_utils::CancellationSource;
use ash_core_plugins::EditorExtensionPolicy;
use ash_core_plugins::EditorExtensionPolicyAction;
use ash_external_ext::BuiltInExtensionRuntime;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientError;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::HttpResponse;
use ash_login::LoginError;
use ash_login::LoginErrorKind;
use ash_secrets::SecretValue;
use github::Error;
use github::GitHub;
use github::GitHubAuthorization;
use github::GitHubCredentialProvider;
use github::GitHubProvider;
use github::GitHubRequest;
use github::GitHubResponse;
use github::ManagedSettingsFailure;
use github::ManagedSettingsReadMode;
use github::ManagedSettingsRefresh;
use github::Repository;
use host::GitHubExtensionRuntime;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::time::Duration;
use std::time::Instant;

#[derive(Default)]
struct Credentials {
    revoked: AtomicBool,
}
#[async_trait::async_trait]
impl GitHubCredentialProvider for Credentials {
    async fn authorization(&self) -> Result<GitHubAuthorization, LoginError> {
        if self.revoked.load(Ordering::Acquire) {
            return Err(LoginError::new(
                LoginErrorKind::ExternalLoginRequired,
                "revoked",
            ));
        }
        Ok(GitHubAuthorization {
            host: "github.com".into(),
            account_id: "42".into(),
            grant_id: "grant-1".into(),
        })
    }
    async fn token(&self, grant: &GitHubAuthorization) -> Result<SecretValue, LoginError> {
        if grant != &self.authorization().await? {
            return Err(LoginError::new(
                LoginErrorKind::ExternalLoginRequired,
                "different grant",
            ));
        }
        Ok(SecretValue::new(b"test-token".to_vec()))
    }
}
#[derive(Default)]
struct Http {
    responses: Mutex<VecDeque<(u16, serde_json::Value)>>,
    raw: Mutex<VecDeque<HttpResponse>>,
    requests: Mutex<Vec<HttpRequest>>,
    block: AtomicBool,
    entered: AtomicBool,
    cancelled: AtomicBool,
    revoke: Mutex<Option<Arc<Credentials>>>,
}
impl HttpClient for Http {
    fn send_async<'a>(
        &'a self,
        request: &'a ash_http_client::HttpRequest,
        cancellation: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_http_client::HttpClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            self.requests.lock().unwrap().push(request.clone());
            assert!(request.rejects_redirects());
            self.entered.store(true, Ordering::Release);
            let until = Instant::now() + Duration::from_secs(10);
            while self.block.load(Ordering::Acquire) {
                if cancellation.is_cancelled() {
                    self.cancelled.store(true, Ordering::Release);
                    return Err(HttpClientError::Transport("cancelled".into()));
                }
                assert!(
                    Instant::now() < until,
                    "host did not cancel its HTTP worker"
                );
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            if let Some(credentials) = self.revoke.lock().unwrap().take() {
                credentials.revoked.store(true, Ordering::Release);
            }
            if let Some(response) = self.raw.lock().unwrap().pop_front() {
                return Ok(response);
            }
            let queued = self.responses.lock().unwrap().pop_front();
            let (status, body) = if let Some(response) = queued {
                response
            } else if request.method() == HttpMethod::Post {
                (
                    201,
                    serde_json::json!({"id":1,"body":"reply","html_url":"https://github.com/team/repo/issues/7#issuecomment-1","updated_at":"now"}),
                )
            } else if request.url().contains("search/issues") {
                (
                    200,
                    serde_json::json!({"items":[{"number":7,"title":"Bug","state":"open","html_url":"https://github.com/team/repo/issues/7"}]}),
                )
            } else {
                (200, serde_json::json!([]))
            };
            Ok(HttpResponse::new(
                status,
                vec![],
                serde_json::to_vec(&body).unwrap(),
            ))
        })
    }
}
struct Fixture {
    _profile: tempfile::TempDir,
    policy: Arc<EditorExtensionPolicy>,
    runtime: Arc<GitHubExtensionRuntime>,
    provider: Arc<dyn GitHubProvider>,
    credentials: Arc<Credentials>,
    http: Arc<Http>,
}
impl Fixture {
    fn new() -> Self {
        let profile = tempfile::tempdir().unwrap();
        let policy =
            Arc::new(EditorExtensionPolicy::open(profile.path().join("policy.json")).unwrap());
        let runtime = GitHubExtensionRuntime::open(
            env!("CARGO_BIN_EXE_ash-github-extension").into(),
            policy.clone(),
        )
        .unwrap();
        assert!(runtime.matches(std::path::Path::new(env!(
            "CARGO_BIN_EXE_ash-github-extension"
        ))));
        let credentials = Arc::new(Credentials::default());
        let http = Arc::new(Http::default());
        let provider = runtime.provider(Some(credentials.clone()), http.clone());
        Self {
            _profile: profile,
            policy,
            runtime,
            provider,
            credentials,
            http,
        }
    }
    async fn request(&self, request: GitHubRequest) -> github::Result<GitHubResponse> {
        self.provider
            .call(
                Some(self.credentials.authorization().await.unwrap()),
                request,
                &CancellationSource::new().token(),
            )
            .await
    }
    async fn set_enabled(&self, enabled: bool, revision: u64) {
        self.policy
            .set_built_in_enablement(
                "ash.github",
                if enabled {
                    EditorExtensionPolicyAction::Enable
                } else {
                    EditorExtensionPolicyAction::Disable
                },
                revision,
            )
            .unwrap();
        self.runtime.reconcile_enablement().await.unwrap();
    }
    fn wait_for_http(&self) {
        let until = Instant::now() + Duration::from_secs(5);
        while !self.http.entered.load(Ordering::Acquire) {
            assert!(Instant::now() < until, "extension did not request HTTP");
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}
fn repository() -> Repository {
    Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap()
}
fn read() -> GitHubRequest {
    GitHubRequest::Comments {
        repository: repository(),
        number: 7,
        page: 1,
    }
}
fn write() -> GitHubRequest {
    GitHubRequest::CreateComment {
        repository: repository(),
        number: 7,
        body: "reply".into(),
    }
}

#[test]
fn published_catalog_is_the_exact_compiled_input() {
    let output = std::process::Command::new(env!("CARGO_BIN_EXE_ash-github-extension"))
        .arg("--export-agent-catalog")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        output.stdout,
        std::fs::read(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("agent/tools.yaml"))
            .unwrap()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_profile_switches_programs_lazily_and_holds_the_new_lease() {
    static PROGRAM: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();
    static LEASE: std::sync::OnceLock<std::sync::Weak<std::fs::File>> = std::sync::OnceLock::new();
    let f = Fixture::new();
    f.request(read()).await.unwrap();
    let replacement = f
        ._profile
        .path()
        .join(format!("replacement{}", std::env::consts::EXE_SUFFIX));
    std::fs::copy(env!("CARGO_BIN_EXE_ash-github-extension"), &replacement).unwrap();
    PROGRAM.set(replacement).unwrap();
    f.runtime.follow_development(|| {
        let path = PROGRAM.get()?.clone();
        let lease = Arc::new(std::fs::File::open(&path).unwrap());
        LEASE.set(Arc::downgrade(&lease)).unwrap();
        Some((path, lease))
    });
    assert!(LEASE.get().is_none());
    assert!(matches!(
        f.request(read()).await,
        Ok(GitHubResponse::Comments(_))
    ));
    assert!(LEASE.get().unwrap().upgrade().is_some());
    assert_eq!(f.http.requests.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_executable_registers_lazily_and_serves_shared_consumers() {
    let f = Fixture::new();
    assert!(!f.runtime.is_running());
    assert!(matches!(
        f.request(read()).await,
        Ok(GitHubResponse::Comments(_))
    ));
    assert!(f.runtime.is_running());
    let other = f
        .runtime
        .provider(Some(f.credentials.clone()), f.http.clone());
    {
        let client = GitHub::for_account(
            f.credentials.clone(),
            other,
            CancellationSource::new().token(),
        )
        .await
        .unwrap();
        assert!(
            client
                .comments(&repository(), 7, 1)
                .await
                .unwrap()
                .items
                .is_empty()
        );
    }
    let requests = f.http.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests.iter().all(|request| {
        request.headers().iter().any(|header| {
            header.name().eq_ignore_ascii_case("authorization")
                && header.value() == "Bearer test-token"
        })
    }));
    drop(requests);
    let cached_client = GitHub::for_account(
        f.credentials.clone(),
        f.provider.clone(),
        CancellationSource::new().token(),
    )
    .await
    .unwrap();
    f.set_enabled(false, 1).await;
    assert!(cached_client.validate_authorization().await.is_err());
    assert!(!f.runtime.is_running());
    assert!(matches!(
        f.request(read()).await,
        Err(Error::Unavailable(_))
    ));
    f.set_enabled(true, 2).await;
    assert!(!f.runtime.is_running());
    assert!(f.request(read()).await.is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn managed_settings_history_is_shared_by_consumers_of_the_real_extension_process() {
    let f = Fixture::new();
    f.http.responses.lock().unwrap().extend([
        (200, serde_json::json!({"model":"managed"})),
        (466, serde_json::json!({"private":"never-forwarded"})),
        (404, serde_json::Value::Null),
    ]);
    let grant = f.credentials.authorization().await.unwrap();
    let source = CancellationSource::new();
    let other = f
        .runtime
        .provider(Some(f.credentials.clone()), f.http.clone());
    let request = async |provider: &dyn GitHubProvider, mode| match provider
        .call(
            Some(grant.clone()),
            GitHubRequest::ManagedSettings { mode },
            &source.token(),
        )
        .await
        .unwrap()
    {
        GitHubResponse::ManagedSettings(snapshot) => snapshot,
        _ => panic!("unexpected managed settings response"),
    };
    let ready = request(f.provider.as_ref(), ManagedSettingsReadMode::Automatic).await;
    assert_eq!(ready.settings, Some(serde_json::json!({"model":"managed"})));
    assert_eq!(
        request(other.as_ref(), ManagedSettingsReadMode::Automatic).await,
        ready
    );
    let failed = request(other.as_ref(), ManagedSettingsReadMode::Retry).await;
    assert_eq!(failed.settings, ready.settings);
    assert!(matches!(
        failed.refresh,
        ManagedSettingsRefresh::Failed {
            failure: ManagedSettingsFailure::UpdateRequired,
            last_success_at: Some(_),
            ..
        }
    ));
    assert_eq!(
        request(f.provider.as_ref(), ManagedSettingsReadMode::Automatic).await,
        failed
    );
    assert_eq!(f.http.requests.lock().unwrap().len(), 2);
    let withdrawn = request(f.provider.as_ref(), ManagedSettingsReadMode::Retry).await;
    assert_eq!(withdrawn.settings, None);
    assert!(matches!(
        withdrawn.refresh,
        ManagedSettingsRefresh::Ready { .. }
    ));
    assert_eq!(
        request(other.as_ref(), ManagedSettingsReadMode::Automatic).await,
        withdrawn
    );
    f.credentials.revoked.store(true, Ordering::Release);
    assert!(matches!(
        f.provider
            .call(
                Some(grant),
                GitHubRequest::ManagedSettings {
                    mode: ManagedSettingsReadMode::Automatic,
                },
                &source.token()
            )
            .await,
        Err(Error::AuthenticationRequired)
    ));
    assert_eq!(f.http.requests.lock().unwrap().len(), 3);
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelled_reads_join_the_original_host_http_attempt() {
    let f = Arc::new(Fixture::new());
    f.http.block.store(true, Ordering::Release);
    let source = CancellationSource::new();
    {
        let worker = f.clone();
        let token = source.token();
        let call = tokio::spawn(async move {
            worker
                .provider
                .call(
                    Some(worker.credentials.authorization().await.unwrap()),
                    read(),
                    &token,
                )
                .await
        });
        f.wait_for_http();
        source.cancel();
        assert!(matches!(call.await.unwrap(), Err(Error::Cancelled)));
    }
    assert!(f.http.cancelled.load(Ordering::Acquire));
    assert_eq!(f.http.requests.lock().unwrap().len(), 1);
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabling_during_a_write_cancels_io_and_never_replays_the_mutation() {
    let f = Arc::new(Fixture::new());
    f.http.block.store(true, Ordering::Release);
    {
        let worker = f.clone();
        let call = tokio::spawn(async move { worker.request(write()).await });
        f.wait_for_http();
        f.set_enabled(false, 1).await;
        assert!(matches!(
            call.await.unwrap(),
            Err(Error::SubmissionUncertain)
        ));
    }
    assert!(f.http.cancelled.load(Ordering::Acquire));
    assert_eq!(f.http.requests.lock().unwrap().len(), 1);
    f.http.block.store(false, Ordering::Release);
    f.set_enabled(true, 2).await;
    assert!(f.request(read()).await.is_ok());
    assert_eq!(
        f.http
            .requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| request.method() == HttpMethod::Post)
            .count(),
        1
    );
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn revoked_grants_discard_reads_but_keep_confirmed_writes() {
    let f = Fixture::new();
    *f.http.revoke.lock().unwrap() = Some(f.credentials.clone());
    assert!(matches!(
        f.request(read()).await,
        Err(Error::AuthenticationRequired)
    ));
    f.credentials.revoked.store(false, Ordering::Release);
    *f.http.revoke.lock().unwrap() = Some(f.credentials.clone());
    assert!(matches!(
        f.request(write()).await,
        Ok(GitHubResponse::CreateComment(_))
    ));
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn public_labels_page_through_the_executable_without_credentials() {
    let f = Fixture::new();
    let provider = f.runtime.provider(None, f.http.clone());
    let source = CancellationSource::new();
    let label = serde_json::json!({"name":"bug","color":"ff0000","node_id":"L1"});
    f.http.responses.lock().unwrap().extend([
        (200, serde_json::Value::Array(vec![label; 100])),
        (
            200,
            serde_json::json!([{"name":"docs","color":"bbbbbb","node_id":"L2"}]),
        ),
        (429, serde_json::json!({"message":"private details"})),
    ]);
    let list = || GitHubRequest::IssueLabels {
        repository: repository(),
    };
    let response = provider.call(None, list(), &source.token()).await.unwrap();
    assert!(matches!(response, GitHubResponse::IssueLabels(rows)
        if rows.len() == 101 && rows[100].name == "docs"));
    assert!(matches!(
        provider.call(None, list(), &source.token()).await,
        Err(Error::RateLimited)
    ));
    let mut enterprise = repository();
    enterprise.host = "git.example.com".into();
    for request in [
        read(),
        write(),
        GitHubRequest::IssueLabels {
            repository: enterprise,
        },
    ] {
        assert!(matches!(
            provider.call(None, request, &source.token()).await,
            Err(Error::AuthenticationRequired)
        ));
    }
    let requests = f.http.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    for (request, page) in requests.iter().zip([1, 2, 1]) {
        assert_eq!(request.method(), HttpMethod::Get);
        assert_eq!(
            request.url(),
            format!("https://api.github.com/repos/team/repo/labels?per_page=100&page={page}")
        );
        assert!(
            request
                .headers()
                .iter()
                .all(|header| !header.name().eq_ignore_ascii_case("authorization"))
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn public_issues_use_only_the_requested_repository_without_credentials() {
    let f = Fixture::new();
    let provider = f.runtime.provider(None, f.http.clone());
    let source = CancellationSource::new();
    let issue = serde_json::json!({
        "number":7, "node_id":"I7", "title":"Issue", "state":"open", "updated_at":"now",
        "html_url":"https://github.com/team/repo/issues/7"
    });
    let mut pull = issue.clone();
    pull["pull_request"] = serde_json::json!({});
    f.http.responses.lock().unwrap().extend([
        (200, serde_json::json!([issue, pull])),
        (200, issue),
        (429, serde_json::json!({})),
    ]);
    let list = |repository| GitHubRequest::Issues {
        repository,
        state: github::IssueState::Open,
        labels: vec!["good first issue".into()],
        page: 2,
    };
    let response = provider
        .call(None, list(repository()), &source.token())
        .await
        .unwrap();
    assert!(matches!(response, GitHubResponse::Issues(page)
        if page.issues.len() == 1 && page.issues[0].number == 7));
    let single = GitHubRequest::IssueMetadata {
        repository: repository(),
        number: 7,
    };
    assert!(matches!(provider.call(None, single, &source.token()).await,
        Ok(GitHubResponse::IssueMetadata(metadata)) if metadata.node_id == "I7"));
    assert!(matches!(
        provider
            .call(None, list(repository()), &source.token())
            .await,
        Err(Error::RateLimited)
    ));
    let mut enterprise = repository();
    enterprise.host = "git.example.com".into();
    for request in [
        list(enterprise),
        GitHubRequest::IssueMetadata {
            repository: repository(),
            number: 0,
        },
        write(),
    ] {
        assert!(matches!(
            provider.call(None, request, &source.token()).await,
            Err(Error::AuthenticationRequired)
        ));
    }
    let requests = f.http.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    let query =
        "?state=open&sort=updated&direction=desc&per_page=100&page=2&labels=good+first+issue";
    for (request, suffix) in requests.iter().zip([query, "/7", query]) {
        assert_eq!(request.method(), HttpMethod::Get);
        assert_eq!(
            request.url(),
            format!("https://api.github.com/repos/team/repo/issues{suffix}")
        );
        assert!(
            request
                .headers()
                .iter()
                .all(|header| !header.name().eq_ignore_ascii_case("authorization"))
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn anonymous_report_search_uses_the_capability_without_authentication() {
    let f = Fixture::new();
    let provider = f.runtime.provider(None, f.http.clone());
    let reporter =
        github::GitHubIssueReporter::new("https://github.com/team/repo/issues", provider).unwrap();
    assert_eq!(
        reporter
            .search("Bug", &CancellationSource::new().token())
            .await
            .unwrap()
            .len(),
        1
    );
    assert!(
        f.http.requests.lock().unwrap()[0]
            .headers()
            .iter()
            .all(|header| !header.name().eq_ignore_ascii_case("authorization"))
    );
    let mut wrong = repository();
    wrong.host = "another.example.com".into();
    assert!(matches!(
        f.request(GitHubRequest::Comments {
            repository: wrong,
            number: 7,
            page: 1
        })
        .await,
        Err(Error::AuthenticationRequired)
    ));
    assert_eq!(f.http.requests.lock().unwrap().len(), 1);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_crashed_real_provider_recovers_without_replaying_an_in_flight_write() {
    use std::os::unix::fs::PermissionsExt;
    let profile = tempfile::tempdir().unwrap();
    let pid_file = profile.path().join("provider.pid");
    let launcher = profile.path().join("github-provider");
    let quote =
        |path: &std::path::Path| format!("'{}'", path.to_str().unwrap().replace('\'', "'\"'\"'"));
    // exec preserves the wrapper's PID, giving the test an exact process identity
    // without process-name searches or a fault-injection API in the product.
    std::fs::write(
        &launcher,
        format!(
            "#!/bin/sh\nprintf '%s' \"$$\" > {}\nexec {}\n",
            quote(&pid_file),
            quote(std::path::Path::new(env!(
                "CARGO_BIN_EXE_ash-github-extension"
            )))
        ),
    )
    .unwrap();
    std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o700)).unwrap();
    let policy = Arc::new(EditorExtensionPolicy::open(profile.path().join("policy.json")).unwrap());
    let runtime = GitHubExtensionRuntime::open(launcher, policy).unwrap();
    let credentials = Arc::new(Credentials::default());
    let http = Arc::new(Http::default());
    let provider = runtime.provider(Some(credentials.clone()), http.clone());
    assert!(
        provider
            .call(
                Some(credentials.authorization().await.unwrap()),
                read(),
                &CancellationSource::new().token()
            )
            .await
            .is_ok()
    );
    let first_pid = std::fs::read_to_string(&pid_file).unwrap();
    http.entered.store(false, Ordering::Release);
    http.block.store(true, Ordering::Release);
    {
        let worker = provider.clone();
        let auth = credentials.clone();
        let call = tokio::spawn(async move {
            worker
                .call(
                    Some(auth.authorization().await.unwrap()),
                    write(),
                    &CancellationSource::new().token(),
                )
                .await
        });
        let until = Instant::now() + Duration::from_secs(5);
        while !http.entered.load(Ordering::Acquire) {
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(
            std::process::Command::new("/bin/kill")
                .args(["-KILL", &first_pid])
                .status()
                .unwrap()
                .success()
        );
        while runtime.is_running() {
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(5));
        }
        http.block.store(false, Ordering::Release);
        assert!(matches!(
            call.await.unwrap(),
            Err(Error::SubmissionUncertain)
        ));
    }
    assert!(
        provider
            .call(
                Some(credentials.authorization().await.unwrap()),
                read(),
                &CancellationSource::new().token()
            )
            .await
            .is_ok()
    );
    assert_ne!(first_pid, std::fs::read_to_string(pid_file).unwrap());
    assert_eq!(
        http.requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| request.method() == HttpMethod::Post)
            .count(),
        1
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn new_repository_operations_cross_the_real_provider_and_share_links_need_no_grant() {
    use github::RepositoryVisibility;
    use github::ShareLink;
    use github::SharePathKind;
    use github::ShareReference;
    use github::ShareTarget;
    let f = Fixture::new();
    let remote = serde_json::json!({"full_name":"team/repo","description":null,"private":true,"default_branch":"main","html_url":"https://github.com/team/repo","clone_url":"https://github.com/team/repo.git","ssh_url":"git@github.com:team/repo.git"});
    f.http
        .responses
        .lock()
        .unwrap()
        .push_back((200, serde_json::json!([remote.clone()])));
    assert!(
        matches!(f.request(GitHubRequest::SearchRepositories { query: String::new(), page: 1 }).await, Ok(GitHubResponse::SearchRepositories(page)) if page.items.len()==1)
    );
    f.http.responses.lock().unwrap().push_back((201, remote));
    assert!(matches!(
        f.request(GitHubRequest::CreateRepository {
            name: "repo".into(),
            description: String::new(),
            visibility: RepositoryVisibility::Private
        })
        .await,
        Ok(GitHubResponse::CreateRepository(_))
    ));
    f.http.responses.lock().unwrap().push_back((200, serde_json::json!({"data":{"repository":{"viewerPermission":"READ","defaultBranchRef":{"name":"main"}}}})));
    assert!(
        matches!(f.request(GitHubRequest::BranchProtection {repository:repository()}).await,Ok(GitHubResponse::BranchProtection(value)) if value.rules.is_empty())
    );
    f.credentials.revoked.store(true, Ordering::Release);
    let anonymous = f.runtime.provider(None, f.http.clone());
    let response = anonymous
        .call(
            None,
            GitHubRequest::ShareLink(ShareLink {
                repository: repository(),
                reference: ShareReference::Commit("a".repeat(40)),
                target: ShareTarget::GitHub,
                path: Some("src/file.rs".into()),
                path_kind: SharePathKind::File,
                lines: None,
                notebook_cell: None,
            }),
            &CancellationSource::new().token(),
        )
        .await
        .unwrap();
    assert!(
        matches!(response,GitHubResponse::ShareLink(url) if url==format!("https://github.com/team/repo/blob/{}/src/file.rs","a".repeat(40)))
    );
    assert_eq!(f.http.requests.lock().unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn public_sync_binds_the_incremental_url_and_tracked_issue_to_the_invocation() {
    let fixture = Fixture::new();
    let provider = fixture.runtime.provider(None, fixture.http.clone());
    let source = CancellationSource::new();
    fixture
        .http
        .responses
        .lock()
        .unwrap()
        .extend([(304, serde_json::json!(null)), (404, serde_json::json!({}))]);
    let sync = async |query| {
        provider
            .call(
                None,
                GitHubRequest::SyncIssues {
                    repository: repository(),
                    query,
                    page: 1,
                },
                &source.token(),
            )
            .await
    };
    let delta = sync(github::IssueSyncQuery::Changes {
        since_ms: 1_767_225_600_000,
        etag: Some("\"empty\"".into()),
    })
    .await
    .unwrap();
    assert!(
        matches!(delta, GitHubResponse::SyncIssues(page) if page.data == github::IssueSyncData::Unchanged
            && page.cursor.since_ms == 1_767_225_600_000 && page.cursor.etag.as_deref() == Some("\"empty\"") && page.next_page.is_none())
    );
    let single = sync(github::IssueSyncQuery::Tracked { number: 7 })
        .await
        .unwrap();
    assert!(
        matches!(single, GitHubResponse::SyncIssues(page) if page.data == github::IssueSyncData::Missing)
    );
    let requests = fixture.http.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(
        requests[0]
            .url()
            .contains("issues?state=all&since=2026-01-01T00%3A00%3A00Z")
    );
    assert!(
        requests[0]
            .headers()
            .iter()
            .any(|h| h.name().eq_ignore_ascii_case("if-none-match") && h.value() == "\"empty\"")
    );
    assert_eq!(
        requests[1].url(),
        "https://api.github.com/repos/team/repo/issues/7"
    );
    assert!(requests.iter().all(|request| {
        request
            .headers()
            .iter()
            .all(|h| !h.name().eq_ignore_ascii_case("authorization"))
    }));
}

fn reviewed_pr() -> serde_json::Value {
    serde_json::json!({
        "number":7, "node_id":"pr7", "title":"Fix it",
        "html_url":"https://github.com/team/repo/pull/7", "state":"open", "draft":false,
        "head":{"ref":"feature","sha":"a".repeat(40),"repo":{"full_name":"contributor/fork"}},
        "base":{"ref":"main","sha":"b".repeat(40),"repo":{"full_name":"team/repo"}}
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancelling_a_reviewed_action_during_preflight_does_not_leave_a_possible_write() {
    let f = Fixture::new();
    let source = CancellationSource::new();
    let client = GitHub::for_account(f.credentials.clone(), f.provider.clone(), source.token())
        .await
        .unwrap();
    f.http.block.store(true, Ordering::Release);
    let call = tokio::spawn(async move {
        client
            .merge_reviewed_pull_request(
                &repository(),
                7,
                &"a".repeat(40),
                github::MergeMethod::Merge,
                None,
            )
            .await
    });
    f.wait_for_http();
    source.cancel();
    assert_eq!(call.await.unwrap().unwrap_err(), Error::Cancelled);
    assert!(f.http.cancelled.load(Ordering::Acquire));
    let requests = f.http.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method(), HttpMethod::Get);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reviewed_merge_binds_the_fork_and_branch_and_never_replays_an_unknown_submission() {
    let f = Fixture::new();
    let source = CancellationSource::new();
    let client = GitHub::for_account(f.credentials.clone(), f.provider.clone(), source.token())
        .await
        .unwrap();
    assert!(f.provider.supports_reviewed_actions().await.unwrap());
    let repo = repository();
    let sha = "a".repeat(40);
    let merge = async || {
        client
            .merge_reviewed_pull_request(
                &repo,
                7,
                &sha,
                github::MergeMethod::Squash,
                Some(github::PullRequestTarget {
                    base_sha: None,
                    head_repository: "Contributor/Fork".into(),
                    head_branch: "feature".into(),
                    base_branch: "main".into(),
                }),
            )
            .await
    };
    for (pointer, value) in [
        ("/head/sha", serde_json::json!("c".repeat(40))),
        ("/head/repo/full_name", serde_json::json!("someone/fork")),
        ("/head/ref", serde_json::json!("other")),
        ("/base/ref", serde_json::json!("release")),
        ("/base/repo/full_name", serde_json::json!("other/repo")),
        ("/draft", serde_json::json!(true)),
        ("/state", serde_json::json!("closed")),
    ] {
        let mut changed = reviewed_pr();
        *changed.pointer_mut(pointer).unwrap() = value;
        f.http.responses.lock().unwrap().push_back((200, changed));
        assert!(
            matches!(merge().await, Err(Error::Conflict(_))),
            "{pointer}"
        );
    }
    let failure = (502, serde_json::json!({}));
    f.http.responses.lock().unwrap().extend([
        failure.clone(),
        (200, reviewed_pr()),
        failure,
        (200, reviewed_pr()),
        (
            200,
            serde_json::json!({"sha":"b".repeat(40),"merged":true,"message":"merged"}),
        ),
    ]);
    let read_error = merge().await.unwrap_err();
    assert_ne!(read_error, Error::SubmissionUncertain);
    assert_eq!(merge().await.unwrap_err(), Error::SubmissionUncertain);
    assert!(
        client
            .merge_reviewed_pull_request(&repo, 7, &sha, github::MergeMethod::Squash, None)
            .await
            .unwrap()
            .merged
    );
    let requests = f.http.requests.lock().unwrap();
    assert_eq!(requests.len(), 12);
    for (index, request) in requests.iter().enumerate() {
        if matches!(index, 9 | 11) {
            assert_eq!(request.method(), HttpMethod::Put);
            assert!(request.url().ends_with("/pulls/7/merge"));
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(request.body()).unwrap(),
                serde_json::json!({"sha":sha,"merge_method":"squash"})
            );
        } else {
            assert_eq!(request.method(), HttpMethod::Get);
            assert!(request.url().ends_with("/pulls/7"));
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reviewed_lifecycle_refuses_changed_targets_and_rechecks_the_grant_before_writing() {
    let f = Fixture::new();
    let source = CancellationSource::new();
    let client = GitHub::for_account(f.credentials.clone(), f.provider.clone(), source.token())
        .await
        .unwrap();
    let repo = repository();
    let sha = "a".repeat(40);
    let update = async |action| {
        client
            .update_reviewed_pull_request(&repo, 7, &sha, action)
            .await
    };
    let mut draft = reviewed_pr();
    draft["draft"] = serde_json::json!(true);
    f.http.responses.lock().unwrap().extend([
        (200,draft.clone()), (200,reviewed_pr()), (200,draft.clone()),
        (200,serde_json::json!({"data":{"change":{"pullRequest":{"id":"pr7","headRefOid":sha,"baseRefName":"main","isDraft":false}}}})),
        (200,draft)
    ]);
    let mark = |base: &str| github::PullRequestAction::MarkReady {
        base_branch: base.into(),
    };
    assert!(matches!(
        update(mark("other")).await,
        Err(Error::Conflict(_))
    ));
    assert!(matches!(
        update(github::PullRequestAction::DisableAutoMerge {
            base_branch: "main".into()
        })
        .await,
        Err(Error::Conflict(_))
    ));
    update(mark("main")).await.unwrap();
    *f.http.revoke.lock().unwrap() = Some(f.credentials.clone());
    let revoked = update(mark("main")).await.unwrap_err();
    assert_ne!(revoked, Error::SubmissionUncertain);
    let requests = f.http.requests.lock().unwrap();
    assert_eq!(requests.len(), 5);
    assert_eq!(
        requests
            .iter()
            .filter(|r| r.method() == HttpMethod::Post)
            .count(),
        1
    );
    assert_eq!(requests[3].url(), "https://api.github.com/graphql");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_actions_archive_crosses_the_real_extension_without_credentials_on_the_blob() {
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use std::io::{Cursor, Write};
    let f = Fixture::new();
    let sha = "a".repeat(40);
    // A later push for the same branch must not mask this PR's report.
    let run = json!({"total_count":2,"workflow_runs":[{
        "id":102,"run_attempt":1,"path":".github/workflows/blocking-ci.yml","head_sha":sha,
        "head_branch":"topic","event":"push","status":"in_progress","head_repository":{"full_name":"team/repo"}
    },{
        "id":101,"run_attempt":3,"path":".github/workflows/blocking-ci.yml","head_sha":sha,
        "head_branch":"topic","event":"pull_request","pull_requests":[{"number":7,"head":{"sha":sha},"base":{"sha":"b".repeat(40)}}],
        "status":"completed","conclusion":"success","head_repository":{"full_name":"team/repo"}
    }]});
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file("retest.json", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(
        json!({"version":2,"runId":"101","runAttempt":3,"headSha":sha,"p95Ms":1293,
            "baseSha":"b".repeat(40),"mergeSha":"c".repeat(40),"pullRequest":7,"metric":"workflow/list","samplesMs":vec![1293;20]})
            .to_string()
            .as_bytes(),
    )
    .unwrap();
    let bytes = zip.finish().unwrap().into_inner();
    let digest = format!("sha256:{:x}", Sha256::digest(&bytes));
    let artifacts = json!({"total_count":1,"artifacts":[{
        "id":401,"name":"ash-workflow-retest","expired":false,"size_in_bytes":bytes.len(),"digest":digest,
        "workflow_run":{"id":101,"head_sha":sha}
    }]});
    let ok = |data: &serde_json::Value| {
        HttpResponse::new(200, vec![], serde_json::to_vec(data).unwrap())
    };
    let url = "https://files.blob.core.windows.net/results?sig=fixture";
    f.http.raw.lock().unwrap().extend([
        ok(&run),
        ok(&artifacts),
        HttpResponse::new(
            302,
            vec![ash_http_client::HttpHeader::new("Location", url)],
            vec![],
        ),
        HttpResponse::new(200, vec![], bytes),
        ok(&run),
    ]);
    let response = f
        .request(GitHubRequest::ActionsRetest {
            repository: repository(),
            number: 7,
            commit: sha,
            branch: "topic".into(),
            workflow: "blocking-ci.yml".into(),
            artifact: "ash-workflow-retest".into(),
        })
        .await
        .unwrap();
    let GitHubResponse::ActionsRetest(Some(report)) = response else {
        panic!("missing measurement")
    };
    assert_eq!(
        report.result,
        github::RetestResult::Integrated {
            run_passed: Some(true),
            base_sha: "b".repeat(40),
            merge_sha: "c".repeat(40),
            p95_ms: 1293,
            digest
        }
    );
    let requests = f.http.requests.lock().unwrap();
    assert_eq!(requests.len(), 5);
    for (i, request) in requests.iter().enumerate() {
        assert_eq!(request.method(), HttpMethod::Get);
        assert_eq!(request.url() == url, i == 3);
        assert_eq!(
            request
                .headers()
                .iter()
                .any(|h| h.name().eq_ignore_ascii_case("authorization")),
            i != 3
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn workflow_merge_refuses_a_moved_base_or_lost_mergeability_at_the_last_read() {
    let f = Fixture::new();
    let source = CancellationSource::new();
    let client = GitHub::for_account(f.credentials.clone(), f.provider.clone(), source.token())
        .await
        .unwrap();
    for (pointer, replacement) in [
        ("/base/sha", serde_json::json!("c".repeat(40))),
        ("/mergeable_state", serde_json::json!("behind")),
        ("/mergeable", serde_json::json!(false)),
    ] {
        let mut pr = reviewed_pr();
        pr["mergeable"] = true.into();
        pr["mergeable_state"] = "clean".into();
        *pr.pointer_mut(pointer).unwrap() = replacement;
        f.http.responses.lock().unwrap().push_back((200, pr));
        let result = client
            .merge_reviewed_pull_request(
                &repository(),
                7,
                &"a".repeat(40),
                github::MergeMethod::Squash,
                Some(github::PullRequestTarget {
                    head_repository: "contributor/fork".into(),
                    head_branch: "feature".into(),
                    base_branch: "main".into(),
                    base_sha: Some("b".repeat(40)),
                }),
            )
            .await;
        assert!(matches!(result, Err(Error::Conflict(_))));
    }
    assert!(
        f.http
            .requests
            .lock()
            .unwrap()
            .iter()
            .all(|r| r.method() == HttpMethod::Get)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn tools_and_observations_use_the_v4_process_and_the_selected_grant() {
    use github::GitHubToolOperation as Tool;
    use github::PullRequestFollowUp;
    use github::PullRequestObservation;
    let f = Fixture::new();
    let tool = |operation, arguments| GitHubRequest::AgentTool {
        operation,
        arguments: Box::new(serde_json::from_value(arguments).unwrap()),
    };
    let read = |account| {
        tool(
            Tool::PullRequest,
            serde_json::json!({"owner":"team","repository":"repo","number":7,"account_id":account}),
        )
    };
    assert!(matches!(
        f.request(read("other")).await,
        Err(github::Error::AuthenticationRequired)
    ));
    let write = |id: Option<&str>| {
        tool(
            Tool::CreateComment,
            serde_json::json!({"owner":"team","repository":"repo","number":7,"body":"reply","account_id":id}),
        )
    };
    assert!(matches!(
        f.request(write(None)).await,
        Err(github::Error::AuthenticationRequired)
    ));
    assert!(f.http.requests.lock().unwrap().is_empty());
    let mut closed = reviewed_pr();
    closed["state"] = "closed".into();
    f.http.responses.lock().unwrap().extend([
        (200,reviewed_pr()),
        (201,serde_json::json!({"id":9,"html_url":"https://github.com/team/repo/issues/7#issuecomment-9","body":"reply","updated_at":"now","user":{"login":"alice"}})),
        (200,closed),
    ]);
    let GitHubResponse::AgentTool {
        operation: Tool::PullRequest,
        output,
    } = f.request(read("42")).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(output["number"], 7);
    assert_eq!(output["account_id"], "42");
    assert_eq!(output["head_sha"], "a".repeat(40));
    assert!(output.get("node_id").is_none());
    let GitHubResponse::AgentTool {
        operation: Tool::CreateComment,
        output,
    } = f.request(write(Some("42"))).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(output["id"], 9);
    assert!(matches!(
        f.request(GitHubRequest::ObservePullRequest {
            repository: repository(),
            number: 7,
            purpose: PullRequestObservation::Checks
        })
        .await
        .unwrap(),
        GitHubResponse::PullRequestObserved(PullRequestFollowUp::Closed)
    ));
    assert_eq!(f.http.requests.lock().unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn open_pr_snapshots_normalize_merge_gates_and_reject_closed_targets() {
    use github::Mergeability;
    let f = Fixture::new();
    let client = GitHub::for_account(
        f.credentials.clone(),
        f.provider.clone(),
        CancellationSource::new().token(),
    )
    .await
    .unwrap();
    for (raw, expected) in [
        ("clean", Mergeability::Clean),
        ("dirty", Mergeability::Conflict),
        ("behind", Mergeability::Behind),
        ("has_hooks", Mergeability::HasHooks),
        ("unknown", Mergeability::Pending),
        ("unrecognized", Mergeability::Blocked),
    ] {
        let mut pr = reviewed_pr();
        pr["mergeable"] = true.into();
        pr["mergeable_state"] = raw.into();
        f.http.responses.lock().unwrap().push_back((200, pr));
        let snapshot = client
            .open_pull_request(&repository(), 7)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(snapshot.mergeability, expected);
        assert!(!snapshot.same_repository);
    }
    let mut pr = reviewed_pr();
    pr["state"] = "closed".into();
    f.http.responses.lock().unwrap().push_back((200, pr));
    assert!(
        client
            .open_pull_request(&repository(), 7)
            .await
            .unwrap()
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn review_evidence_crosses_the_process_without_review_bodies_and_is_bound_to_the_head() {
    use serde_json::json;
    let f = Fixture::new();
    let head = "a".repeat(40);
    let reviews = json!([
        {"id":1,"user":{"login":"Reviewer"},"state":"CHANGES_REQUESTED","body":"untrusted","html_url":"","commit_id":head},
        {"id":2,"user":{"login":"reviewer"},"state":"APPROVED","body":"untrusted","html_url":"","commit_id":head},
        {"id":3,"user":{"login":"other"},"state":"CHANGES_REQUESTED","body":"untrusted","html_url":"","commit_id":"b".repeat(40)}
    ]);
    f.http.responses.lock().unwrap().extend([
        (200,reviews.clone()),
        (200,json!({"users":[{"login":"Another"}],"teams":[]})),
        (200,json!({"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}})),
        (200,reviews.clone()),
        (200,reviews),
        (200,json!({"state":"success","statuses":[],"total_count":0})),
        (200,json!({"check_runs":[],"total_count":0})),
    ]);
    let client = github::GitHub::for_account(
        f.credentials.clone(),
        f.provider.clone(),
        CancellationSource::new().token(),
    )
    .await
    .unwrap();
    let evidence = client
        .review_evidence(&repository(), 7, &head)
        .await
        .unwrap();
    assert_eq!(evidence.approved_by, ["reviewer"]);
    assert_eq!(evidence.requested, ["another"]);
    assert_eq!(evidence.review_ids, ["3"]);
    assert!(evidence.changes_by.is_empty());
    assert!(
        !serde_json::to_string(&evidence)
            .unwrap()
            .contains("untrusted")
    );
    assert!(
        client
            .has_current_approval(&repository(), 7, &head)
            .await
            .unwrap()
    );
    assert!(
        !client
            .has_current_approval(&repository(), 7, &"b".repeat(40))
            .await
            .unwrap()
    );
    assert!(matches!(
        client
            .check_run_report(&repository(), 7, &head, "build", "bench")
            .await
            .unwrap(),
        github::CheckRunReport::Pending
    ));
    assert!(f.http.responses.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue_cache_queries_and_scans_use_the_api_provider_without_broadening_public_reads() {
    use github::{IssueScan, IssueScanResult, IssueSyncCursor};
    use serde_json::json;
    let f = Fixture::new();
    let client = GitHub::for_account(
        f.credentials.clone(),
        f.provider.clone(),
        CancellationSource::new().token(),
    )
    .await
    .unwrap();
    for (query, page) in [("#0", 1), ("#12", 2), ("keywords", 11), ("bad\"query", 1)] {
        assert!(matches!(
            client.validate_issue_query(query, page).await,
            Err(Error::InvalidInput(_))
        ));
    }
    client.validate_issue_query("#12", 1).await.unwrap();
    assert!(f.http.requests.lock().unwrap().is_empty());
    let reader = github::IssueReader::public(
        f.runtime.provider(None, f.http.clone()),
        CancellationSource::new().token(),
    );
    f.http.responses.lock().unwrap().extend([
        (304,json!(null)),
        (200,json!([{"number":7,"state":"open","title":"Card","updated_at":"now","html_url":"https://github.com/team/repo/issues/7","parent_issue_url":"https://api.github.com/repos/team/other/issues/5?tag=private"}])),
        (404,json!({})),
        (404,json!({})),
        (404,json!({})),
        (404,json!({})),
    ]);
    let cursor = IssueSyncCursor {
        since_ms: 1_767_225_600_000,
        etag: Some("\"old\"".into()),
    };
    let start = IssueScan::Start {
        previous: Some(cursor.clone()),
        reconcile: true,
        labels: Some(vec!["fix".into()]),
        started_ms: cursor.since_ms + 1,
    };
    let IssueScanResult::Page {
        next: Some(next),
        cursor: Some(saved),
        ..
    } = reader.scan_issues(&repository(), start).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(saved, cursor);
    let IssueScanResult::Page {
        issues,
        next: None,
        cursor: None,
        ..
    } = reader.scan_issues(&repository(), next).await.unwrap()
    else {
        panic!()
    };
    assert_eq!(issues[0].parent_issue_id.as_deref(), Some("team/other#5"));
    assert!(!serde_json::to_string(&issues).unwrap().contains("private"));
    let confirm = |listed| IssueScan::Confirm { number: 7, listed };
    assert!(matches!(
        reader.scan_issues(&repository(), confirm(true)).await,
        Err(Error::NotFound)
    ));
    assert!(matches!(
        reader.refresh_issue(&repository(), 7).await,
        Err(Error::NotFound)
    ));
    let signed_in = client.issue_reader();
    assert!(matches!(
        signed_in.scan_issues(&repository(), confirm(false)).await,
        Err(Error::NotFound)
    ));
    assert!(matches!(
        signed_in
            .scan_issues(&repository(), confirm(true))
            .await
            .unwrap(),
        IssueScanResult::Page {
            missing: Some(7),
            ..
        }
    ));
    assert!(f.http.responses.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn automatic_reviews_pin_the_replacement_head_and_require_a_confirmed_recipient() {
    use serde_json::json;
    let f = Fixture::new();
    let client = GitHub::for_account(
        f.credentials.clone(),
        f.provider.clone(),
        CancellationSource::new().token(),
    )
    .await
    .unwrap();
    let repo = repository();
    let head = "a".repeat(40);
    let users = vec!["reader".to_owned()];
    for invalid in ["bad-login-", "ci[bot]", "bad/name"] {
        assert!(matches!(
            client
                .request_review(&repo, 7, &head, &[invalid.into()])
                .await,
            Err(Error::InvalidInput(_))
        ));
    }
    assert!(f.http.requests.lock().unwrap().is_empty());
    f.http.responses.lock().unwrap().extend([
        (200, reviewed_pr()),
        (200, reviewed_pr()),
        (
            200,
            json!({"number":7,"requested_reviewers":[{"login":"Reader"}],"requested_teams":[]}),
        ),
        (200, reviewed_pr()),
        (
            200,
            json!({"number":7,"requested_reviewers":[],"requested_teams":[]}),
        ),
    ]);
    assert!(matches!(
        client
            .request_review(&repo, 7, &"b".repeat(40), &users)
            .await,
        Err(Error::Conflict(_))
    ));
    client
        .request_review(&repo, 7, &head, &users)
        .await
        .unwrap();
    assert!(matches!(
        client.request_review(&repo, 7, &head, &users).await,
        Err(Error::SubmissionUncertain)
    ));
    let calls = f.http.requests.lock().unwrap();
    assert_eq!(calls.len(), 5);
    assert!(calls[2].url().ends_with("/pulls/7/requested_reviewers"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn checked_issue_update_returns_the_actual_card_even_when_github_ignores_assignments() {
    use serde_json::json;
    let f = Fixture::new();
    let client = GitHub::for_account(
        f.credentials.clone(),
        f.provider.clone(),
        CancellationSource::new().token(),
    )
    .await
    .unwrap();
    let before = json!({
        "number":7,"node_id":"issue7","state":"open","title":"Before","updated_at":"now",
        "html_url":"https://github.com/team/repo/issues/7",
        "parent_issue_url":"https://api.github.com/repositories/42/issues/3?private"
    });
    let mut saved = before.clone();
    saved["title"] = json!("After");
    let mut assigned = saved.clone();
    assigned["assignees"] = json!([{"login":"Reader"}]);
    f.http.responses.lock().unwrap().extend([
        (200, before.clone()),
        (200, before.clone()),
        (200, saved.clone()),
        (200, saved.clone()),
        (200, saved),
        (200, assigned),
    ]);
    let repo = repository();
    let expected = client.issue_metadata(&repo, 7).await.unwrap();
    assert_eq!(expected.issue.parent_issue_id.as_deref(), Some("42#3"));
    let users = vec!["reader".into()];
    let edit = || github::UpdateIssue {
        title: Some(" After "),
        body: None,
        state: None,
        assignees: Some(&users),
        labels: None,
    };
    let result = client
        .update_issue_checked(&repo, edit(), expected.clone())
        .await
        .unwrap();
    assert!(!result.applied);
    assert_eq!(result.issue.title, "After");
    assert!(result.issue.assignees.is_empty());
    assert!(matches!(
        client.update_issue_checked(&repo, edit(), expected).await,
        Err(Error::Conflict(_))
    ));
    let current = github::IssueMetadata {
        issue: result.issue,
        node_id: "issue7".into(),
    };
    assert!(
        client
            .update_issue_checked(&repo, edit(), current)
            .await
            .unwrap()
            .applied
    );
    assert_eq!(f.http.requests.lock().unwrap().len(), 6);
    assert!(f.http.responses.lock().unwrap().is_empty());
}

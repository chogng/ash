use super::*;

struct Credentials;
#[async_trait::async_trait]
impl GitHubCredentialProvider for Credentials {
    async fn authorization(&self) -> Result<GitHubAuthorization, ash_login::LoginError> {
        Ok(GitHubAuthorization {
            host: "github.com".into(),
            account_id: "42".into(),
            grant_id: "grant".into(),
        })
    }
    async fn token(
        &self,
        grant: &GitHubAuthorization,
    ) -> Result<ash_secrets::SecretValue, ash_login::LoginError> {
        assert_eq!(grant, &self.authorization().await?);
        Ok(ash_secrets::SecretValue::new(b"token".to_vec()))
    }
}
struct NoHttp;
impl HttpClient for NoHttp {
    fn send_async<'a>(
        &'a self,
        _: &'a ash_http_client::HttpRequest,
        _: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_http_client::HttpClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            panic!("denied requests must not reach HTTP")
        })
    }
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn invocation_services_deny_other_grants_secrets_and_foreign_endpoints() {
    let profile = tempfile::tempdir().unwrap();
    let policy = Arc::new(
        ash_core_plugins::EditorExtensionPolicy::open(profile.path().join("policy.json")).unwrap(),
    );
    let runtime = GitHubExtensionRuntime::open(std::env::current_exe().unwrap(), policy).unwrap();
    assert!(runtime.running.lock().unwrap().is_none());
    assert!(!runtime.is_running());
    let credentials = Arc::new(Credentials);
    let grant = credentials.authorization().await.unwrap();
    let provider = Provider {
        runtime,
        credentials: Some(credentials),
        http: Arc::new(NoHttp),
    };
    let source = CancellationSource::new();
    for url in [
        "http://api.github.com/repos/a/b",
        "https://evil.example/repos/a/b",
        "https://api.github.com:444/repos/a/b",
        "https://user@api.github.com/repos/a/b",
        "https://api.github.com/repos/a/b#fragment",
    ] {
        assert!(
            provider
                .service(
                    ExtensionClientOperation::CoreService {
                        request: CoreServiceRequest::HttpExecute {
                            method: CoreHttpMethod::Get,
                            url: url.into(),
                            headers: vec![],
                            body: vec![]
                        }
                    },
                    &Access::Account(&grant),
                    source.token()
                )
                .await
                .is_err()
        );
    }
    assert!(
        provider
            .service(
                ExtensionClientOperation::CoreService {
                    request: CoreServiceRequest::SecretLoad {
                        key: "provider/github/accounts".into()
                    }
                },
                &Access::Account(&grant),
                source.token()
            )
            .await
            .is_err()
    );
    let labels = Access::PublicGet("/repos/team/repo/labels".into());
    let repository =
        github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
    let issues = public_get(&repository, "issues").unwrap();
    let issue = public_get(&repository, "issues/7").unwrap();
    let url = "https://api.github.com/repos/team/repo/labels";
    for (scope, method, target, headers) in [
        (&issues, CoreHttpMethod::Get, url, vec![]),
        (
            &issues,
            CoreHttpMethod::Get,
            "https://api.github.com/repos/team/repo/issues/7",
            vec![],
        ),
        (
            &issue,
            CoreHttpMethod::Get,
            "https://api.github.com/repos/team/repo/issues/8",
            vec![],
        ),
        (
            &issue,
            CoreHttpMethod::Get,
            "https://api.github.com/repos/team/repo/issues/7/comments",
            vec![],
        ),
        (
            &labels,
            CoreHttpMethod::Get,
            "https://api.github.com/repos/team/other/labels",
            vec![],
        ),
        (
            &labels,
            CoreHttpMethod::Get,
            "https://api.github.com/search/issues",
            vec![],
        ),
        (&labels, CoreHttpMethod::Post, url, vec![]),
        (
            &labels,
            CoreHttpMethod::Get,
            url,
            vec![("Authorization".into(), "Bearer test".into())],
        ),
        (&Access::Offline, CoreHttpMethod::Get, url, vec![]),
    ] {
        assert!(
            provider
                .service(
                    ExtensionClientOperation::CoreService {
                        request: CoreServiceRequest::HttpExecute {
                            method,
                            url: target.into(),
                            headers,
                            body: vec![],
                        }
                    },
                    scope,
                    source.token()
                )
                .await
                .is_err()
        );
    }
    let mut other = grant.clone();
    other.grant_id = "different".into();
    assert!(
        provider
            .service(
                ExtensionClientOperation::BackendRequest {
                    capability: "authentication.github".into(),
                    method: "receiveData".into(),
                    params: serde_json::to_value(GitHubAuthenticationRequest::Token(other))
                        .unwrap(),
                    progress: None
                },
                &Access::Account(&grant),
                source.token()
            )
            .await
            .is_err()
    );
    assert!(
        provider
            .service(
                ExtensionClientOperation::CoreService {
                    request: CoreServiceRequest::HttpExecute {
                        method: CoreHttpMethod::Post,
                        url: "https://api.github.com/repos/a/b/issues".into(),
                        headers: vec![],
                        body: vec![]
                    }
                },
                &Access::PublicGet("/search/issues".into()),
                source.token()
            )
            .await
            .is_err()
    );
}

#[tokio::test(flavor = "current_thread")]
async fn workflow_verification_grants_only_the_returned_artifact_url_and_never_forwards_auth() {
    const API: &str = "https://api.github.com/repos/team/repo/actions/artifacts/51/zip";
    const SIGNED: &str = "https://files.blob.core.windows.net/retest?sig=private";
    struct Archive;
    impl HttpClient for Archive {
        fn send_async<'a>(
            &'a self,
            req: &'a HttpRequest,
            _: &'a ash_http_client::CancellationToken,
            _: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
        ) -> ash_http_client::HttpFuture<'a> {
            Box::pin(async move {
                let auth = req
                    .headers()
                    .iter()
                    .any(|h| h.name().eq_ignore_ascii_case("authorization"));
                if req.url() == API {
                    assert!(auth);
                    return Ok(ash_http_client::HttpResponse::new(
                        302,
                        vec![HttpHeader::new("Location", SIGNED)],
                        vec![],
                    ));
                }
                assert_eq!(req.url(), SIGNED);
                assert!(!auth);
                assert_eq!(req.headers().len(), 1);
                Ok(ash_http_client::HttpResponse::new(200, vec![], vec![42]))
            })
        }
    }
    let profile = tempfile::tempdir().unwrap();
    let policy = Arc::new(
        ash_core_plugins::EditorExtensionPolicy::open(profile.path().join("policy.json")).unwrap(),
    );
    let credentials = Arc::new(Credentials);
    let grant = credentials.authorization().await.unwrap();
    let provider = Provider {
        runtime: GitHubExtensionRuntime::open(std::env::current_exe().unwrap(), policy).unwrap(),
        credentials: Some(credentials),
        http: Arc::new(Archive),
    };
    let access = Access::Retest(
        &grant,
        "/repos/team/repo/actions/".into(),
        std::sync::Mutex::new(None),
    );
    let source = CancellationSource::new();
    let get = async |url: &str| {
        provider
            .service(
                ExtensionClientOperation::CoreService {
                    request: CoreServiceRequest::HttpExecute {
                        method: CoreHttpMethod::Get,
                        url: url.into(),
                        headers: vec![("Authorization".into(), "ignored".into())],
                        body: vec![],
                    },
                },
                &access,
                source.token(),
            )
            .await
    };
    assert!(get(SIGNED).await.is_err());
    assert!(
        get("https://api.github.com/repos/other/repo/actions/artifacts/51/zip")
            .await
            .is_err()
    );
    assert!(get(API).await.is_ok());
    assert!(get(SIGNED).await.is_ok());
    assert!(get(SIGNED).await.is_err());
    assert!(get(API).await.is_ok());
    assert!(
        get("https://files.blob.core.windows.net/other")
            .await
            .is_err()
    );
}

#[test]
fn native_tools_only_receive_the_reviewed_repository_and_write_target() {
    use CoreHttpMethod::*;
    use github::GitHubToolOperation as Tool;
    let permits = |operation, method, path: &str| {
        ToolAccess {
            path: "/repos/team/repo".into(),
            operation,
            number: Some(7),
            submitted: AtomicBool::new(false),
        }
        .permits(
            method,
            &url::Url::parse(&format!("https://api.github.com{path}")).unwrap(),
            &[],
        )
    };
    assert!(permits(
        Tool::Issues,
        Get,
        "/search/issues?q=repo%3Ateam%2Frepo+is%3Aissue"
    ));
    assert!(!permits(
        Tool::Issues,
        Get,
        "/search/issues?q=repo%3Ateam%2Fother+is%3Aissue"
    ));
    assert!(permits(Tool::PullRequest, Get, "/repos/team/repo/pulls/7"));
    assert!(!permits(
        Tool::PullRequest,
        Get,
        "/repos/team/repo2/pulls/7"
    ));
    assert!(!permits(Tool::PullRequest, Post, "/repos/team/repo/pulls"));
    assert!(permits(
        Tool::UpdateIssue,
        Patch,
        "/repos/team/repo/issues/7"
    ));
    assert!(!permits(
        Tool::UpdateIssue,
        Patch,
        "/repos/team/repo/issues/8"
    ));
    assert!(!permits(
        Tool::CreateComment,
        Post,
        "/repos/team/repo/issues"
    ));
}

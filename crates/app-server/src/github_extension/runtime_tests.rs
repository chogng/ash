use super::*;
use ash_http_client::HttpClientError;
use ash_http_client::HttpResponse;

struct Credentials;
impl GitHubCredentialProvider for Credentials {
    fn authorization(&self) -> Result<GitHubAuthorization, ash_login::LoginError> {
        Ok(GitHubAuthorization {
            host: "github.com".into(),
            account_id: "42".into(),
            grant_id: "grant".into(),
        })
    }
    fn token(
        &self,
        grant: &GitHubAuthorization,
    ) -> Result<ash_secrets::SecretValue, ash_login::LoginError> {
        assert_eq!(grant, &self.authorization()?);
        Ok(ash_secrets::SecretValue::new(b"token".to_vec()))
    }
}
struct NoHttp;
impl HttpClient for NoHttp {
    fn execute(&self, _: &HttpRequest) -> Result<HttpResponse, HttpClientError> {
        panic!("denied requests must not reach HTTP")
    }
}
#[test]
fn invocation_services_deny_other_grants_secrets_and_foreign_endpoints() {
    let profile = tempfile::tempdir().unwrap();
    let policy = Arc::new(
        ash_core_plugins::EditorExtensionPolicy::open(profile.path().join("policy.json")).unwrap(),
    );
    let runtime = GitHubExtensionRuntime::open(std::env::current_exe().unwrap(), policy).unwrap();
    assert!(runtime.supervisor.get().is_none());
    assert!(!runtime.is_running());
    let credentials = Arc::new(Credentials);
    let grant = credentials.authorization().unwrap();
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
                    &source.token()
                )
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
                &source.token()
            )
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
                    &source.token()
                )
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
                &source.token()
            )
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
                &source.token()
            )
            .is_err()
    );
}

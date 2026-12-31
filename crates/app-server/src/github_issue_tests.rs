use super::*;
use crate::tests::call;
use crate::tests::initialize;
use crate::tests::server;
use github::GitHubAuthorization;
use github::GitHubCredentialProvider;

struct Credentials(Mutex<Option<GitHubAuthorization>>);

#[async_trait::async_trait]
impl GitHubCredentialProvider for Credentials {
    async fn authorization(&self) -> Result<GitHubAuthorization, ash_login::LoginError> {
        self.0.lock().unwrap().clone().ok_or_else(|| {
            ash_login::LoginError::new(
                ash_login::LoginErrorKind::ExternalLoginRequired,
                "GitHub authentication is required",
            )
        })
    }

    async fn token(
        &self,
        authorization: &GitHubAuthorization,
    ) -> Result<ash_secrets::SecretValue, ash_login::LoginError> {
        if self.authorization().await? != *authorization {
            return Err(ash_login::LoginError::new(
                ash_login::LoginErrorKind::ExternalLoginRequired,
                "GitHub authorization changed",
            ));
        }
        Ok(ash_secrets::SecretValue::new(
            b"fixture-only-token".to_vec(),
        ))
    }
}

async fn issue_server(root: &std::path::Path, origin: &str) -> AppServer {
    for arguments in [
        vec!["init", "--quiet"],
        vec!["remote", "add", "origin", origin],
    ] {
        let output = std::process::Command::new("git")
            .current_dir(root)
            .args(arguments)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let mut server = server().await.with_config_store(Arc::new(
        ConfigStore::open(root.join("config.sqlite3")).unwrap(),
    ));
    server.issue_processor = Some(Arc::new(
        crate::server::issue_operations::IssueRequestProcessor::open(
            root,
            Some(Arc::new(
                ash_state::SqliteIssueCache::open(&root.join("state.sqlite3"))
                    .await
                    .unwrap(),
            )),
        )
        .unwrap(),
    ));
    server
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue_rpc_reads_only_the_current_accounts_cache_and_rejects_revoked_credentials() {
    async {
        let directory = tempfile::tempdir().unwrap();
        let first = GitHubAuthorization {
            host: "github.com".into(),
            account_id: "42".into(),
            grant_id: "grant-a".into(),
        };
        let second = GitHubAuthorization {
            account_id: "43".into(),
            grant_id: "grant-b".into(),
            ..first.clone()
        };
        let credentials = Arc::new(Credentials(Mutex::new(Some(first.clone()))));
        let server = issue_server(directory.path(), "https://github.com/team/repo.git")
            .await
            .with_github_http(credentials.clone(), Arc::new(ReporterHttp::new()))
            .unwrap();
        let repository =
            github::Repository::new("github.com".into(), "team".into(), "repo".into()).unwrap();
        let now = SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        {
            for (authorization, number) in [(&first, 1), (&second, 2)] {
                ash_state::SqliteIssueCache::open(&directory.path().join("state.sqlite3"))
                    .await
                    .unwrap()
                    .write(
                        &ash_state::IssueCacheKey {
                            authorization,
                            repository: &repository,
                            state: "open",
                            query: "",
                            page: 1,
                        },
                        &github::IssuePage {
                            issues: vec![github::Issue {
                                labels: vec![],
                                assignees: vec![],
                                user: None,
                                milestone: None,
                                parent_issue_id: None,
                                closed_at: None,
                                number,
                                title: format!("Private issue {number}"),
                                body: None,
                                html_url: format!("https://github.com/team/repo/issues/{number}"),
                                created_at: String::new(),
                                updated_at: "now".into(),
                                state: "open".into(),
                                state_reason: Some("reopened".into()),
                                pull_request: None,
                            }],
                            next_page: None,
                            notice: String::new(),
                        },
                        now,
                    )
                    .await
                    .unwrap();
            }
        };
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let mut request = serde_json::json!({"jsonrpc":"2.0","id":2,"method":"issue/list","params":{"operationId":"issue-operation","state":"open","page":1,"query":"","mode":"cached"}});
        // Reject an invalid query before the account's persisted pages can be deleted.
        let mut invalid = request.clone();
        invalid["id"] = serde_json::json!(9);
        invalid["params"]["mode"] = serde_json::json!("clearCache");
        invalid["params"]["query"] = serde_json::json!("#0");
        invalid["params"]["operationId"] = serde_json::json!("invalid-clear");
        let rejected = call(&server, &mut connection, invalid).await;
        assert_eq!(rejected["error"]["code"], -32602, "{rejected}");
        assert_eq!(rejected["error"]["data"]["kind"], "InvalidParams", "{rejected}");
        let initial = call(&server, &mut connection, request.clone()).await;
        assert_eq!(initial["result"]["issues"][0]["number"], 1);
        assert_eq!(initial["result"]["cached"], true);
        assert_eq!(initial["result"]["issues"][0]["stateReason"], "reopened");
        *credentials.0.lock().unwrap() = Some(second);
        request["id"] = serde_json::json!(3);
        request["params"]["operationId"] = serde_json::json!("issue-operation-3");
        let selected = call(&server, &mut connection, request.clone()).await;
        assert_eq!(selected["result"]["issues"][0]["number"], 2);
        *credentials.0.lock().unwrap() = None;
        request["id"] = serde_json::json!(4);
        request["params"]["operationId"] = serde_json::json!("issue-operation-4");
        let revoked = call(&server, &mut connection, request).await;
        assert_eq!(revoked["error"]["message"], "AccountAuthenticationRequired");
        assert!(revoked.get("result").is_none());
        assert!(!format!("{initial}{selected}{revoked}").contains("fixture-only-token"));
    }.await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue_rpc_without_github_configuration_reports_account_unavailable_before_cache_access() {
    async {
        let directory = tempfile::tempdir().unwrap();
        let server = issue_server(directory.path(), "https://github.com/team/repo.git").await;
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        let reply = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":2,"method":"issue/list","params":{"operationId":"issue-operation","state":"open","page":1,"query":"","mode":"cached"}}),
        ).await;
        assert_eq!(reply["error"]["message"], "AccountUnavailable");
    }.await;
}

struct ExpiredCredentials;

#[async_trait::async_trait]
impl GitHubCredentialProvider for ExpiredCredentials {
    async fn authorization(&self) -> Result<GitHubAuthorization, ash_login::LoginError> {
        Ok(GitHubAuthorization {
            host: "github.com".into(),
            account_id: "42".into(),
            grant_id: "expired-grant".into(),
        })
    }

    async fn token(
        &self,
        _: &GitHubAuthorization,
    ) -> Result<ash_secrets::SecretValue, ash_login::LoginError> {
        Err(ash_login::LoginError::new(
            ash_login::LoginErrorKind::ExternalLoginRequired,
            "fixture-only-token",
        ))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue_rpc_preserves_authentication_failure_during_repository_io() {
    async {
        let directory = tempfile::tempdir().unwrap();
        let server = issue_server(directory.path(), "https://github.com/team/repo.git")
            .await
            .with_github_http(Arc::new(ExpiredCredentials), Arc::new(ReporterHttp::new()))
            .unwrap();
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        for (id, method, params) in [
            (
                2,
                "issue/list",
                serde_json::json!({"operationId":"issue-list-operation","state":"open","page":1,"query":"","mode":"refresh"}),
            ),
            (
                3,
                "issue/read",
                serde_json::json!({"operationId":"issue-read-operation","repository":{"host":"github.com","owner":"team","name":"repo"},"number":7}),
            ),
        ] {
            let response = call(
                &server,
                &mut connection,
                serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
            ).await;
            assert_eq!(
                response["error"]["data"]["kind"],
                "AccountAuthenticationRequired"
            );
            assert_eq!(response["error"]["code"], -32030);
            assert!(response.get("result").is_none());
            assert!(!response.to_string().contains("fixture-only-token"));
        }
    }.await;
}

struct ReporterHttp {
    requests: Mutex<Vec<ash_http_client::HttpRequest>>,
    status: std::sync::atomic::AtomicU16,
}

#[derive(Default)]
struct RepositoryHttp {
    requests: Mutex<Vec<ash_http_client::HttpRequest>>,
    replies: Mutex<
        std::collections::VecDeque<
            Result<ash_http_client::HttpResponse, ash_http_client::HttpClientError>,
        >,
    >,
}
impl RepositoryHttp {
    fn reply(&self, status: u16, body: serde_json::Value) {
        self.reply_with_headers(status, vec![], body);
    }

    fn reply_with_headers(
        &self,
        status: u16,
        headers: Vec<ash_http_client::HttpHeader>,
        body: serde_json::Value,
    ) {
        self.replies
            .lock()
            .unwrap()
            .push_back(Ok(ash_http_client::HttpResponse::new(
                status,
                headers,
                serde_json::to_vec(&body).unwrap(),
            )));
    }
}

impl ash_http_client::HttpClient for RepositoryHttp {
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
            self.requests.lock().unwrap().push(request.clone());
            self.replies
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected repository request")
        })
    }
}
fn repository_credentials() -> Arc<Credentials> {
    Arc::new(Credentials(Mutex::new(Some(GitHubAuthorization {
        host: "github.com".into(),
        account_id: "42".into(),
        grant_id: "repository-tests".into(),
    }))))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_symphony_uses_the_shared_executor_without_directory_issue_services() {
    let directory = tempfile::tempdir().unwrap();
    let store = ash_symphony::Store::open(&directory.path().join("schedule.db")).unwrap();
    store
        .request_repository_pull(directory.path(), "team/repo", None, vec![])
        .unwrap();
    let workflow = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    assert!(server.issue_processor.is_none());
    let open = serde_json::json!({
        "number":7, "node_id":"I7", "title":"Issue", "body":"Body", "html_url":"https://github.com/team/repo/issues/7",
        "created_at":"2026-01-01T00:00:00Z", "updated_at":"2026-01-02T00:00:00Z", "state":"open",
        "labels":[], "assignees":[{"login":"alice"},{"login":"bob"}], "user":{"login":"owner"},
        "milestone":{"title":"Release", "due_on":"2026-01-03T00:00:00Z"},
        "parent_issue_url":"https://api.github.com/repos/team/other/issues/5",
    });
    let pull = serde_json::json!({
        "number":8, "title":"Pull request", "html_url":"https://github.com/team/repo/pull/8",
        "updated_at":"now", "state":"open", "labels":[], "assignees":[], "pull_request":{},
    });
    let closed = serde_json::json!({
        "number":9, "title":"Closed issue", "html_url":"https://github.com/team/repo/issues/9",
        "updated_at":"now", "state":"closed", "labels":[], "assignees":[], "closed_at":"2026-01-04T00:00:00Z",
    });
    http.reply(200, serde_json::json!([open.clone(), pull]));
    let cancellation = ash_async_utils::CancellationSource::new();
    let issues = server
        .symphony_tracker_processor()
        .poll_symphony(&workflow, &Default::default(), &cancellation.token())
        .await
        .unwrap();
    let input = ash_symphony::SyncInput {
        checkpoint: Some(issues.checkpoint),
        tracked: ["team/repo#9".into()].into(),
        ..Default::default()
    };
    let issues = issues.issues;
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].identifier, "team/repo#7");
    assert_eq!(issues[0].assignees, ["alice", "bob"]);
    assert_eq!(issues[0].creator.as_deref(), Some("owner"));
    assert_eq!(issues[0].milestone.as_deref(), Some("Release"));
    assert_eq!(issues[0].parent_issue_id.as_deref(), Some("team/other#5"));
    assert_eq!(issues[0].due_at_ms(), Some(1_767_398_400_000));
    http.reply(200, serde_json::json!([closed]));
    let changed = server
        .symphony_tracker_processor()
        .poll_symphony(&workflow, &input, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(changed.issues[0].state, "closed");
    assert_eq!(changed.issues[0].closed_at_ms(), Some(1_767_484_800_000));
    let url = http.requests.lock().unwrap()[1].url().to_owned();
    assert!(url.contains("state=all&since="));

    http.reply(200, open);
    let issue = server
        .symphony_tracker_processor()
        .refresh_symphony(&workflow, "team/repo#7", &cancellation.token())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(issue, issues[0]);
    assert_eq!(http.requests.lock().unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_symphony_reads_public_issues_and_reports_failures_without_credentials() {
    use serde_json::json;
    let directory = tempfile::tempdir().unwrap();
    let store = ash_symphony::Store::open(&directory.path().join("schedule.db")).unwrap();
    store
        .request_repository_pull(directory.path(), "team/repo", None, vec!["bug".into()])
        .unwrap();
    let workflow = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(Arc::new(Credentials(Mutex::new(None))), http.clone())
        .unwrap();
    let tracker = server.symphony_tracker_processor();
    let cancellation = ash_async_utils::CancellationSource::new();
    let poll = async || {
        tracker
            .poll_symphony(&workflow, &Default::default(), &cancellation.token())
            .await
    };
    let refresh = async || {
        tracker
            .refresh_symphony(&workflow, "team/repo#7", &cancellation.token())
            .await
    };
    let issue = json!({"node_id":"I7","number":7,"title":"Bug","html_url":"https://github.com/team/repo/issues/7",
        "updated_at":"now","state":"open","labels":[{"name":"bug","color":"123456","node_id":"L1"}]});
    http.reply(200, json!([issue]));
    http.reply(200, issue);
    let issues = poll().await.unwrap().issues;
    assert_eq!(issues.len(), 1);
    assert_eq!(issues[0].labels, ["bug"]);
    assert_eq!(refresh().await.unwrap().as_ref(), issues.first());
    http.reply(404, json!({}));
    assert_eq!(refresh().await.unwrap_err(), "symphony.pullNotFound");
    for (status, expected) in [
        (401, "symphony.pullAuthentication"),
        (403, "symphony.pullDenied"),
        (404, "symphony.pullNotFound"),
        (422, "symphony.pullInvalid"),
        (429, "symphony.pullRateLimited"),
        (503, "symphony.pullUnavailable"),
        (504, "symphony.pullTimedOut"),
        (200, "symphony.pullResponse"),
    ] {
        http.reply(status, json!({"message":"private details"}));
        assert_eq!(poll().await.unwrap_err().message, expected);
    }
    http.replies
        .lock()
        .unwrap()
        .push_back(Err(ash_http_client::HttpClientError::Connection(
            ash_http_client::HttpConnectionFailure::Timeout,
        )));
    assert_eq!(poll().await.unwrap_err().message, "symphony.pullTimedOut");
    assert!(
        tracker
            .create_issue("team/repo", "test", "body", &[], &cancellation.token())
            .await
            .is_err()
    );
    let requests = http.requests.lock().unwrap();
    assert!(requests[0].url().contains("state=open"));
    assert!(requests[0].url().contains("labels=bug"));
    assert!(requests[1].url().ends_with("/issues/7"));
    assert!(requests.iter().all(|r| {
        r.method() == ash_http_client::HttpMethod::Get
            && r.headers()
                .iter()
                .all(|header| !header.name().eq_ignore_ascii_case("authorization"))
    }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_symphony_restarts_the_whole_snapshot_only_on_access_refusal() {
    use serde_json::json;
    let directory = tempfile::tempdir().unwrap();
    let store = ash_symphony::Store::open(&directory.path().join("schedule.db")).unwrap();
    store
        .request_repository_pull(directory.path(), "team/repo", None, vec![])
        .unwrap();
    let workflow = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    let poll = async || {
        server
            .symphony_tracker_processor()
            .poll_symphony(&workflow, &Default::default(), &cancellation.token())
            .await
    };
    http.reply(
        200,
        json!(vec![
            json!({"number":7,"title":"Private","html_url":"https://github.com/team/repo/issues/7",
        "updated_at":"now","state":"open"});
            100
        ]),
    );
    http.reply(401, json!({}));
    http.reply(200, json!([]));
    assert!(poll().await.unwrap().issues.is_empty());
    http.reply(403, json!({}));
    http.reply(404, json!({}));
    assert_eq!(poll().await.unwrap_err().message, "symphony.pullDenied");
    http.reply(429, json!({}));
    assert_eq!(
        poll().await.unwrap_err().message,
        "symphony.pullRateLimited"
    );
    let requests = http.requests.lock().unwrap();
    assert_eq!(requests[0].url(), requests[2].url());
    assert!(requests[1].url().contains("page=2"));
    let signed_in: Vec<_> = requests
        .iter()
        .map(|r| {
            r.headers()
                .iter()
                .any(|h| h.name().eq_ignore_ascii_case("authorization"))
        })
        .collect();
    assert_eq!(signed_in, [true, true, false, true, false, true]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_account_rpc_connects_without_oauth_selects_host_credentials_and_logs_out_one_account()
 {
    let http = Arc::new(RepositoryHttp::default());
    let accounts = github_authentication::GitHubOAuth::tokens(
        http.clone(),
        Arc::new(ash_secrets::MemorySecretStore::default()),
    );
    let login = Arc::new(ash_login::LoginService::deferred(accounts.clone()));
    let events: Arc<dyn ash_login::extension::AuthenticationEvents> = login.clone();
    accounts.install_events(&events);
    let server = server()
        .await
        .with_login_service(login)
        .with_github_accounts(accounts.clone())
        .with_github_http(accounts, http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    for (id, host, token) in [
        (2, "github.com", "fixture-cloud"),
        (3, "ghe.example", "fixture-enterprise"),
    ] {
        http.reply(200, serde_json::json!({"id":42,"login":host}));
        let reply = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":id,"method":"github/account/connect","params":{"operationId":format!("connect-{id}"),"host":host,"token":token}}),
        ).await;
        assert_eq!(reply["result"]["host"], host);
        assert!(!reply.to_string().contains(token));
    }
    let catalog = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":4,"method":"github/account/list","params":{"operationId":"catalog"}}),
    ).await;
    assert_eq!(catalog["result"]["accounts"].as_array().unwrap().len(), 2);
    assert_eq!(catalog["result"]["accounts"][0]["id"], "42");
    http.reply(200, serde_json::json!({"node_id":"repository","full_name":"team/repo","default_branch":"main","allow_merge_commit":true,"allow_squash_merge":true,"allow_rebase_merge":false,"allow_auto_merge":false}));
    let selected = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":5,"method":"github/repository/read","params":{"operationId":"enterprise-read","accountId":"ghe.example/42","repository":{"host":"ghe.example","owner":"team","name":"repo"}}}),
    ).await;
    assert_eq!(selected["result"]["fullName"], "team/repo");
    let requests = http.requests.lock().unwrap();
    assert_eq!(
        requests[2].url(),
        "https://ghe.example/api/v3/repos/team/repo"
    );
    assert!(
        requests[2]
            .headers()
            .iter()
            .any(|header| header.name().eq_ignore_ascii_case("authorization")
                && header.value() == "Bearer fixture-enterprise")
    );
    drop(requests);
    let foreign = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":6,"method":"github/repository/read","params":{"operationId":"foreign-host","accountId":"42","repository":{"host":"ghe.example","owner":"team","name":"repo"}}}),
    ).await;
    assert_eq!(
        foreign["error"]["data"]["kind"],
        "AccountAuthenticationRequired"
    );
    assert_eq!(http.requests.lock().unwrap().len(), 3);
    let logout = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":7,"method":"account/logout","params":{"provider":"github","accountId":"42"}}),
    ).await;
    assert_eq!(logout["result"]["status"], "loggedOut");
    let remaining = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":8,"method":"github/account/list","params":{"operationId":"remaining"}}),
    ).await;
    assert_eq!(remaining["result"]["accounts"].as_array().unwrap().len(), 1);
    assert_eq!(remaining["result"]["accounts"][0]["id"], "ghe.example/42");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_managed_settings_rpc_shares_backend_history_across_connections_and_withdraws_policy()
 {
    let http = Arc::new(RepositoryHttp::default());
    let accounts = github_authentication::GitHubOAuth::tokens(
        http.clone(),
        Arc::new(ash_secrets::MemorySecretStore::default()),
    );
    let login = Arc::new(ash_login::LoginService::deferred(accounts.clone()));
    let events: Arc<dyn ash_login::extension::AuthenticationEvents> = login.clone();
    accounts.install_events(&events);
    let server = server()
        .await
        .with_login_service(login)
        .with_github_accounts(accounts.clone())
        .with_github_http(accounts, http.clone())
        .unwrap();
    let mut first = server.connection();
    let mut second = server.connection();
    initialize(&server, &mut first).await;
    initialize(&server, &mut second).await;
    http.reply(200, serde_json::json!({"id":42,"login":"policy-user"}));
    let connected = call(
        &server,
        &mut first,
        serde_json::json!({
            "jsonrpc":"2.0", "id":2, "method":"github/account/connect",
            "params":{"operationId":"connect-policy", "host":"github.com", "token":"policy-token"}
        }),
    )
    .await;
    assert_eq!(connected["result"]["id"], "42");
    let request = |id: u64, operation: &str, mode: &str| {
        serde_json::json!({
            "jsonrpc":"2.0", "id":id, "method":"github/account/managedSettings",
            "params":{"operationId":operation, "accountId":"42", "mode":mode}
        })
    };
    http.reply(200, serde_json::json!({"model":"managed"}));
    let ready = call(&server, &mut first, request(3, "first", "automatic")).await;
    assert_eq!(ready["result"]["refresh"]["state"], "ready");
    assert_eq!(ready["result"]["settings"]["model"], "managed");
    assert_eq!(
        call(&server, &mut second, request(3, "second", "automatic")).await["result"],
        ready["result"]
    );
    http.reply(
        466,
        serde_json::json!({"message":"private-compatibility-body"}),
    );
    let failed = call(&server, &mut first, request(4, "retry", "retry")).await;
    assert_eq!(
        failed["result"]["refresh"]["failure"], "updateRequired",
        "{failed}"
    );
    assert_eq!(
        failed["result"]["refresh"]["lastSuccessAt"],
        ready["result"]["refresh"]["lastSuccessAt"]
    );
    assert_eq!(failed["result"]["settings"], ready["result"]["settings"]);
    assert!(!failed.to_string().contains("private"));
    server.close_connection(first).await;
    assert_eq!(
        call(&server, &mut second, request(4, "after-close", "automatic")).await["result"],
        failed["result"]
    );
    assert_eq!(http.requests.lock().unwrap().len(), 3);
    http.reply(404, serde_json::Value::Null);
    let withdrawn = call(&server, &mut second, request(5, "withdraw", "retry")).await;
    assert!(withdrawn["result"]["settings"].is_null());
    assert_eq!(withdrawn["result"]["refresh"]["state"], "ready");
    let invalid = call(&server, &mut second, request(6, "invalid", "unknown")).await;
    assert_eq!(invalid["error"]["code"], -32602);
    assert_eq!(http.requests.lock().unwrap().len(), 4);
    server.close_connection(second).await;
}

struct CancelledRepositoryHttp {
    entered: std::sync::mpsc::Sender<()>,
    confirmed: bool,
}
impl ash_http_client::HttpClient for CancelledRepositoryHttp {
    fn send_async<'a>(
        &'a self,
        _: &'a ash_http_client::HttpRequest,
        token: &'a ash_http_client::CancellationToken,
        sink: Option<&'a mut (dyn ash_http_client::HttpBodySink + Send)>,
    ) -> ash_http_client::HttpFuture<'a> {
        Box::pin(async move {
            if sink.is_some() {
                return Err(ash_http_client::HttpClientError::InvalidRequest(
                    "streaming unavailable".into(),
                ));
            }
            self.entered.send(()).unwrap();
            token.cancelled().await;
            if self.confirmed {
                Ok(ash_http_client::HttpResponse::new(201, vec![], serde_json::to_vec(&serde_json::json!({"id":9,"body":"Comment","html_url":"https://github.com/team/repo/issues/7#issuecomment-9","updated_at":"now"})).unwrap()))
            } else {
                Err(ash_http_client::HttpClientError::Transport(
                    "connection closed".into(),
                ))
            }
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_stream_cancellation_keeps_the_domains_final_write_outcome() {
    use crate::server::request_dispatch::tests::Client;
    use serde_json::json;
    for (method, confirmed, expected_error) in [
        ("github/comment/create", true, None),
        (
            "github/comment/create",
            false,
            Some("GitHubSubmissionUncertain"),
        ),
        ("github/labels/list", false, Some("RequestCancelled")),
        ("github/commit/read", false, Some("RequestCancelled")),
    ] {
        let (entered, started) = std::sync::mpsc::channel();
        let backend = Arc::new(
            server()
                .await
                .with_github_http(
                    repository_credentials(),
                    Arc::new(CancelledRepositoryHttp { entered, confirmed }),
                )
                .unwrap(),
        );
        let serving = backend.clone();
        let (mut client, host) = Client::pair();
        let served = tokio::spawn(async move {
            serving
                .serve_product_host_stream(std::io::BufReader::new(host.try_clone().unwrap()), host)
                .await
        });
        client.initialize();
        client.send(2, method, if method == "github/comment/create" {
            json!({"operationId":"cancelled","repository":{"host":"github.com","owner":"team","name":"repo"},"number":7,"body":"Comment"})
        } else if method == "github/commit/read" {
            json!({"operationId":"cancelled","repository":{"host":"github.com","owner":"team","name":"repo"},"sha":"a".repeat(40)})
        } else {
            json!({"operationId":"cancelled","repository":{"host":"github.com","owner":"team","name":"repo"}})
        });
        started.recv_timeout(Duration::from_secs(3)).unwrap();
        client.send(3, "github/cancel", json!({"operationId":"cancelled"}));
        let mut replies = std::collections::BTreeMap::new();
        while replies.len() < 2 {
            let reply = client.read();
            if let Some(id) = reply["id"].as_u64() {
                replies.insert(id, reply);
            }
        }
        assert_eq!(replies[&3]["result"]["status"], "requested");
        if let Some(error) = expected_error {
            assert_eq!(replies[&2]["error"]["data"]["kind"], error);
        } else {
            assert_eq!(replies[&2]["result"]["id"], 9, "{:?}", replies[&2]);
        }
        client.send(4, "model/list", json!({}));
        assert!(client.read()["result"].is_object());
        client.close();
        served.await.unwrap().unwrap();
    }
}
async fn repository_request(
    server: &AppServer,
    connection: &mut ConnectionState,
    id: u32,
    method: &str,
    mut params: serde_json::Value,
) -> serde_json::Value {
    params["operationId"] = serde_json::json!(format!("operation-{id}"));
    params["repository"] = serde_json::json!({"host":"github.com","owner":"team","name":"repo"});
    call(
        server,
        connection,
        serde_json::json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
    )
    .await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_labels_allow_signed_out_reads_but_keep_account_and_write_boundaries() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(Arc::new(Credentials(Mutex::new(None))), http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    http.reply(200, json!([{"name":"bug","color":"ff0000","node_id":"L1"}]));
    let reply =
        repository_request(&server, &mut connection, 2, "github/labels/list", json!({})).await;
    assert_eq!(
        reply["result"]["labels"],
        json!([{"name":"bug","color":"ff0000"}])
    );
    http.reply(404, json!({"message":"private details"}));
    let missing =
        repository_request(&server, &mut connection, 3, "github/labels/list", json!({})).await;
    assert_eq!(missing["error"]["data"]["kind"], "GitHubNotFound");
    assert!(!missing.to_string().contains("private details"));
    http.reply_with_headers(
        403,
        vec![ash_http_client::HttpHeader::new(
            "X-RateLimit-Remaining",
            "0",
        )],
        json!({}),
    );
    let limited =
        repository_request(&server, &mut connection, 4, "github/labels/list", json!({})).await;
    assert_eq!(limited["error"]["data"]["kind"], "GitHubRateLimited");
    for (id, method, params) in [
        (5, "github/labels/list", json!({"accountId":"42"})),
        (
            6,
            "github/label/create",
            json!({"name":"bug","color":"ff0000"}),
        ),
        (7, "github/assignees/list", json!({})),
    ] {
        let reply = repository_request(&server, &mut connection, id, method, params).await;
        assert_eq!(
            reply["error"]["data"]["kind"],
            "AccountAuthenticationRequired"
        );
    }
    let requests = http.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    assert!(requests.iter().all(|r| {
        r.headers()
            .iter()
            .all(|h| !h.name().eq_ignore_ascii_case("authorization"))
    }));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_labels_prefer_the_grant_and_only_retry_access_refusals_without_it() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let mut list = async |id, params| {
        repository_request(&server, &mut connection, id, "github/labels/list", params).await
    };
    http.reply(200, json!([]));
    assert_eq!(list(2, json!({})).await["result"]["labels"], json!([]));
    http.reply(401, json!({}));
    http.reply(200, json!([]));
    assert_eq!(list(3, json!({})).await["result"]["labels"], json!([]));
    http.reply(403, json!({}));
    http.reply(404, json!({}));
    assert_eq!(
        list(4, json!({})).await["error"]["data"]["kind"],
        "GitHubPermissionDenied"
    );
    http.reply(401, json!({}));
    assert_eq!(
        list(5, json!({"accountId":"42"})).await["error"]["data"]["kind"],
        "AccountAuthenticationRequired"
    );
    http.reply(429, json!({}));
    assert_eq!(
        list(6, json!({})).await["error"]["data"]["kind"],
        "GitHubRateLimited"
    );
    let signed_in: Vec<_> = http
        .requests
        .lock()
        .unwrap()
        .iter()
        .map(|r| {
            r.headers()
                .iter()
                .any(|h| h.name().eq_ignore_ascii_case("authorization"))
        })
        .collect();
    assert_eq!(signed_in, [true, true, false, true, false, true, true]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_repository_rpc_supports_issue_and_pr_management_without_a_local_checkout() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    assert!(server.issue_processor.is_none());
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let issue = json!({"number":7,"node_id":"issue7","title":"Issue","body":"Body","html_url":"https://github.com/team/repo/issues/7","updated_at":"now","state":"open"});
    let comment = json!({"id":9,"body":"Comment","html_url":"https://github.com/team/repo/issues/7#issuecomment-9","updated_at":"now"});
    let commit = "a".repeat(40);
    let pr = json!({"number":7,"node_id":"pr7","title":"PR","body":"Body","html_url":"https://github.com/team/repo/pull/7","state":"open","draft":false,"merged_at":null,"head":{"ref":"feature","sha":commit},"base":{"ref":"main","sha":"b".repeat(40)}});
    let review = json!({"id":10,"body":"Reviewed","state":"APPROVED","html_url":"https://github.com/team/repo/pull/7#pullrequestreview-10","commit_id":commit,"submitted_at":"now"});
    let review_comment = json!({"id":"comment1","body":"Reply","url":"https://github.com/team/repo/pull/7#discussion-1","author":{"login":"alice"},"viewerCanUpdate":true,"viewerCanDelete":true});
    let thread_parent = json!({"data":{"node":{"pullRequest":{"number":7,"repository":{"name":"repo","owner":{"login":"team"}}}}}});
    let thread_comments =
        json!({"nodes":[review_comment.clone()],"pageInfo":{"hasNextPage":false,"endCursor":null}});
    let thread = json!({"id":"thread1","path":"main.rs","line":1,"diffSide":"RIGHT","isResolved":false,"isOutdated":false,"viewerCanResolve":true,"comments":thread_comments.clone()});
    let label = json!({"name":"bug","color":"ff0000","node_id":"label1"});
    let repository = json!({"node_id":"repo1","default_branch":"main","full_name":"team/repo","allow_merge_commit":true,"allow_squash_merge":true,"allow_rebase_merge":false,"allow_auto_merge":true});
    let cases = vec![
        (
            "github/pullRequest/reviewers",
            json!({"number":7}),
            vec![json!({"users":[{"login":"alice"}],"teams":[{"slug":"core"}]})],
        ),
        (
            "github/pullRequest/reviewers/change",
            json!({"number":7,"change":"request","users":["alice"],"teams":["core"]}),
            vec![
                json!({"number":7,"requested_reviewers":[{"login":"alice"}],"requested_teams":[{"slug":"core"}]}),
            ],
        ),
        (
            "github/pullRequest/comment/update",
            json!({"number":7,"commentId":"comment1","body":"Updated"}),
            vec![
                thread_parent.clone(),
                json!({"data":{"updatePullRequestReviewComment":{"pullRequestReviewComment":review_comment.clone()}}}),
            ],
        ),
        (
            "github/pullRequest/comment/delete",
            json!({"number":7,"commentId":"comment1"}),
            vec![
                thread_parent.clone(),
                json!({"data":{"deletePullRequestReviewComment":{"clientMutationId":"comment1"}}}),
            ],
        ),
        ("github/repository/read", json!({}), vec![repository]),
        (
            "github/commit/read",
            json!({"sha":&commit[..7]}),
            vec![json!({
                "sha":commit, "html_url":format!("https://github.com/team/repo/commit/{commit}"),
                "commit": { "message":"Fix links\n\nDetails", "author":{"name":"Ada","date":"2026-10-03T00:00:00Z"}, "committer":{"name":"Alex","date":"2026-10-04T00:00:00Z"} },
                "stats":{"additions":12,"deletions":3}
            })],
        ),
        (
            "github/issue/list",
            json!({"state":"open","query":"","page":1}),
            vec![json!([issue.clone()])],
        ),
        (
            "github/issue/read",
            json!({"number":7}),
            vec![issue.clone(), json!([comment.clone()])],
        ),
        (
            "github/issue/create",
            json!({"title":"Issue","body":"Body","labels":[],"assignees":[]}),
            vec![issue.clone()],
        ),
        (
            "github/issue/update",
            json!({"number":7,"title":"Edited"}),
            vec![issue.clone(), issue.clone()],
        ),
        (
            "github/comment/list",
            json!({"number":7,"page":1}),
            vec![json!([comment.clone()])],
        ),
        (
            "github/comment/create",
            json!({"number":7,"body":"Comment"}),
            vec![comment.clone()],
        ),
        (
            "github/comment/update",
            json!({"commentId":9,"body":"Edited"}),
            vec![comment],
        ),
        (
            "github/comment/delete",
            json!({"commentId":9}),
            vec![serde_json::Value::Null],
        ),
        (
            "github/pullRequest/list",
            json!({"state":"open","page":1}),
            vec![json!([pr.clone()])],
        ),
        (
            "github/pullRequest/read",
            json!({"number":7}),
            vec![pr.clone()],
        ),
        (
            "github/pullRequest/create",
            json!({"title":"PR","body":"Body","head":"feature","base":"main","draft":false}),
            vec![pr.clone()],
        ),
        (
            "github/pullRequest/update",
            json!({"number":7,"state":"closed"}),
            vec![pr.clone()],
        ),
        (
            "github/pullRequest/files",
            json!({"number":7,"page":1}),
            vec![
                json!([{"filename":"main.rs","status":"modified","additions":1,"deletions":0,"changes":1}]),
            ],
        ),
        (
            "github/pullRequest/reviews",
            json!({"number":7,"page":1}),
            vec![json!([review.clone()])],
        ),
        (
            "github/pullRequest/review",
            json!({"number":7,"commit":commit,"event":"approve","body":"Reviewed"}),
            vec![pr.clone(), review],
        ),
        (
            "github/pullRequest/diff",
            json!({"number":7,"commit":commit,"page":1}),
            vec![
                pr.clone(),
                json!({"merge_base_commit":{"sha":"b".repeat(40)}}),
                json!([{"filename":"main.rs","status":"modified","additions":1,"deletions":1,"changes":2,"patch":"@@ -1 +1 @@\n-old\n+new"}]),
                pr.clone(),
            ],
        ),
        (
            "github/repository/tree",
            json!({"reference":"feature/links"}),
            vec![
                json!({"sha":commit,"truncated":false,"tree":[{"path":"main.rs","mode":"100644","type":"blob","sha":commit,"size":4}]}),
            ],
        ),
        (
            "github/repository/blob",
            json!({"sha":commit}),
            vec![json!({"sha":commit,"size":4,"encoding":"base64","content":"bmV3Cg=="})],
        ),
        (
            "github/file/read",
            json!({"commit":commit,"path":"main.rs"}),
            vec![json!({"type":"file","size":4,"encoding":"base64","content":"bmV3Cg=="})],
        ),
        (
            "github/pullRequest/threads",
            json!({"number":7,"cursor":null}),
            vec![
                json!({"data":{"repository":{"pullRequest":{"reviewThreads":{"nodes":[thread],"pageInfo":{"hasNextPage":false,"endCursor":null}}}}}}),
            ],
        ),
        (
            "github/pullRequest/thread/read",
            json!({"number":7,"threadId":"thread1","cursor":null}),
            vec![
                thread_parent.clone(),
                json!({"data":{"node":{"comments":thread_comments}}}),
            ],
        ),
        (
            "github/pullRequest/thread/reply",
            json!({"number":7,"threadId":"thread1","body":"Reply"}),
            vec![
                thread_parent.clone(),
                json!({"data":{"addPullRequestReviewThreadReply":{"comment":review_comment}}}),
            ],
        ),
        (
            "github/pullRequest/thread/resolve",
            json!({"number":7,"threadId":"thread1","state":"resolved"}),
            vec![
                thread_parent,
                json!({"data":{"resolveReviewThread":{"thread":{"id":"thread1","isResolved":true}}}}),
            ],
        ),
        (
            "github/pullRequest/merge",
            json!({"number":7,"commit":commit,"method":"squash"}),
            vec![
                pr.clone(),
                json!({"sha":"b".repeat(40),"merged":true,"message":"Merged"}),
            ],
        ),
        (
            "github/pullRequest/markReady",
            json!({"number":7,"commit":commit,"baseBranch":"main"}),
            vec![
                {
                    let mut draft = pr.clone();
                    draft["draft"] = json!(true);
                    draft
                },
                json!({"data":{"change":{"pullRequest":{"id":"pr7","headRefOid":commit,"baseRefName":"main","isDraft":false}}}}),
            ],
        ),
        (
            "github/pullRequest/disableAutoMerge",
            json!({"number":7,"commit":commit,"baseBranch":"main"}),
            vec![
                {
                    let mut auto = pr.clone();
                    auto["auto_merge"] = json!({});
                    auto
                },
                json!({"data":{"change":{"pullRequest":{"id":"pr7","headRefOid":commit,"baseRefName":"main","autoMergeRequest":null}}}}),
            ],
        ),
        (
            "github/pullRequest/autoMerge",
            json!({"number":7,"commit":commit,"method":"squash"}),
            vec![
                pr,
                json!({"data":{"enablePullRequestAutoMerge":{"pullRequest":{"id":"pr7","headRefOid":commit,"autoMergeRequest":{"mergeMethod":"SQUASH"}}}}}),
            ],
        ),
        (
            "github/checks",
            json!({"commit":commit,"page":1}),
            vec![
                json!({"state":"success","statuses":[],"total_count":0}),
                json!({"check_runs":[],"total_count":0}),
            ],
        ),
        (
            "github/labels/list",
            json!({}),
            vec![json!([label.clone()])],
        ),
        (
            "github/label/create",
            json!({"name":"bug","color":"ff0000"}),
            vec![label.clone()],
        ),
        (
            "github/label/update",
            json!({"name":"bug","color":"ff0000"}),
            vec![label],
        ),
        (
            "github/assignees/list",
            json!({}),
            vec![json!([{"login":"owner"}])],
        ),
    ];
    for (index, (method, params, replies)) in cases.into_iter().enumerate() {
        for reply in replies {
            http.reply(200, reply);
        }
        let response =
            repository_request(&server, &mut connection, index as u32 + 2, method, params).await;
        assert!(response.get("result").is_some(), "{method}: {response}");
        if method == "github/repository/tree" {
            assert_eq!(
                response["result"],
                json!({"sha":commit,"entries":[{"path":"main.rs","kind":"file","sha":commit,"size":4}]})
            );
        }
        if method == "github/repository/blob" {
            assert_eq!(
                response["result"],
                json!({"sha":commit,"contentBase64":"bmV3Cg=="})
            );
        }
        if method == "github/commit/read" {
            assert_eq!(
                response["result"],
                json!({
                    "sha":commit, "url":format!("https://github.com/team/repo/commit/{commit}"),
                    "message":"Fix links\n\nDetails", "author":"Ada", "committedAt":"2026-10-04T00:00:00Z",
                    "additions":12, "deletions":3
                })
            );
        }
        assert!(
            http.replies.lock().unwrap().is_empty(),
            "{method} left unread responses"
        );
        assert!(!response.to_string().contains("fixture-only-token"));
    }
    let requests = http.requests.lock().unwrap();
    let merge = requests
        .iter()
        .find(|r| r.url().ends_with("/pulls/7/merge"))
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(merge.body()).unwrap(),
        json!({"sha":commit,"merge_method":"squash"})
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_issue_reads_preserve_optional_state_reasons() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    for (index, reason) in [
        None,
        Some("completed"),
        Some("not_planned"),
        Some("duplicate"),
        Some("future_reason"),
    ]
    .into_iter()
    .enumerate()
    {
        http.reply(200, json!({"number":7,"title":"Issue","body":"Body","html_url":"https://github.com/team/repo/issues/7","updated_at":"now","state":"closed","state_reason":reason}));
        http.reply(200, json!([]));
        let response = repository_request(
            &server,
            &mut connection,
            index as u32 + 2,
            "github/issue/read",
            json!({"number":7}),
        )
        .await;
        assert_eq!(response["result"]["issue"]["state"], "closed", "{response}");
        assert_eq!(
            response["result"]["issue"].get("stateReason"),
            reason.map(|value| json!(value)).as_ref()
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_rpc_preserves_refusals_and_uncertain_writes_without_retrying() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    for (index, (status, error)) in [
        (401, "AccountAuthenticationRequired"),
        (403, "GitHubPermissionDenied"),
        (404, "GitHubNotFound"),
        (409, "GitHubConflict"),
        (429, "GitHubRateLimited"),
        (500, "GitHubSubmissionUncertain"),
    ]
    .into_iter()
    .enumerate()
    {
        http.reply(status, json!({"message":"fixture-only-token"}));
        let response = repository_request(
            &server,
            &mut connection,
            index as u32 + 2,
            "github/comment/create",
            json!({"number":7,"body":"Comment"}),
        )
        .await;
        assert_eq!(response["error"]["data"]["kind"], error);
        assert!(!response.to_string().contains("fixture-only-token"));
        assert_eq!(http.requests.lock().unwrap().len(), index + 1);
    }
    http.replies
        .lock()
        .unwrap()
        .push_back(Err(ash_http_client::HttpClientError::Transport(
            "fixture-only-token".into(),
        )));
    let response = repository_request(
        &server,
        &mut connection,
        9,
        "github/comment/create",
        json!({"number":7,"body":"Comment"}),
    )
    .await;
    assert_eq!(
        response["error"]["data"]["kind"],
        "GitHubSubmissionUncertain"
    );
    assert_eq!(http.requests.lock().unwrap().len(), 7);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_rpc_cancel_before_execution_stops_io() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let cancel = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":2,"method":"github/cancel","params":{"operationId":"operation-3"}}),
    ).await;
    assert_eq!(cancel["result"]["status"], "requested");
    let reply = repository_request(
        &server,
        &mut connection,
        3,
        "github/comment/create",
        json!({"number":7,"body":"Comment"}),
    )
    .await;
    assert_eq!(reply["error"]["data"]["kind"], "RequestCancelled");
    assert!(http.requests.lock().unwrap().is_empty());
}

impl ReporterHttp {
    fn new() -> Self {
        Self {
            requests: Mutex::new(vec![]),
            status: std::sync::atomic::AtomicU16::new(0),
        }
    }
}

impl ash_http_client::HttpClient for ReporterHttp {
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
            use ash_http_client::HttpMethod;
            self.requests.lock().unwrap().push(request.clone());
            let issue = serde_json::json!({"number":7,"html_url":"https://github.com/chogng/ash/issues/7","title":"Report title","state":"open"});
            let status = self.status.load(std::sync::atomic::Ordering::SeqCst);
            let (status, body) = if status != 0 {
                (status, serde_json::json!({"message":"fixture-only-token"}))
            } else if request.method() == HttpMethod::Get {
                (200, serde_json::json!({"items":[issue]}))
            } else {
                (201, issue)
            };
            Ok(ash_http_client::HttpResponse::new(
                status,
                vec![],
                serde_json::to_vec(&body).unwrap(),
            ))
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reporter_rpc_searches_anonymously_and_submits_with_ash_authorization_to_the_product_target()
 {
    let http = Arc::new(ReporterHttp::new());
    let credentials = Arc::new(Credentials(Mutex::new(None)));
    let server = server()
        .await
        .with_github_http(credentials.clone(), http.clone())
        .unwrap()
        .with_issue_reporter(
            github::GitHubIssueReporter::new(
                "https://github.com/chogng/ash/issues",
                Arc::new(github_extension::ApiProvider::new(
                    credentials.clone(),
                    http.clone(),
                )),
            )
            .unwrap(),
        );
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let context = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"issueReporter/read","params":{}}),
    )
    .await;
    assert_eq!(
        context["result"]["reportIssueUrl"],
        "https://github.com/chogng/ash/issues"
    );
    let search = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"issueReporter/search","params":{"title":"Editor search bug","operationId":"search-1"}}),
    ).await;
    assert_eq!(search["result"]["issues"][0]["number"], 7);
    {
        let requests = http.requests.lock().unwrap();
        assert_eq!(requests.len(), 1);
        assert!(
            requests[0]
                .headers()
                .iter()
                .all(|header| header.name() != "Authorization")
        );
        assert!(requests[0].rejects_redirects());
        let url = url::Url::parse(requests[0].url()).unwrap();
        assert_eq!(
            url.query_pairs().find(|(key, _)| key == "q").unwrap().1,
            "repo:chogng/ash is:issue Editor search bug in:title"
        );
    }
    let mut submit = serde_json::json!({"jsonrpc":"2.0","id":4,"method":"issueReporter/submit","params":{"title":"Report title","body":"Steps to reproduce"}});
    let signed_out = call(&server, &mut connection, submit.clone()).await;
    assert_eq!(
        signed_out["error"]["message"],
        "AccountAuthenticationRequired"
    );
    assert_eq!(http.requests.lock().unwrap().len(), 1);
    *credentials.0.lock().unwrap() = Some(GitHubAuthorization {
        host: "github.com".into(),
        account_id: "42".into(),
        grant_id: "fixture-grant".into(),
    });
    submit["id"] = serde_json::json!(5);
    let created = call(&server, &mut connection, submit.clone()).await;
    assert_eq!(
        created["result"]["url"],
        "https://github.com/chogng/ash/issues/7"
    );
    {
        let requests = http.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert_eq!(
            requests[1].url(),
            "https://api.github.com/repos/chogng/ash/issues"
        );
        assert!(
            requests[1]
                .headers()
                .iter()
                .any(|header| header.name() == "Authorization"
                    && header.value() == "Bearer fixture-only-token")
        );
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(requests[1].body()).unwrap(),
            submit["params"]
        );
        assert!(!format!("{:?}", requests[1]).contains("fixture-only-token"));
    }
    for (id, status, error) in [
        (6, 401, "AccountAuthenticationRequired"),
        (7, 403, "IssueReporterPermissionDenied"),
        (8, 429, "IssueReporterRateLimited"),
        (9, 502, "IssueReporterSubmissionUncertain"),
    ] {
        http.status
            .store(status, std::sync::atomic::Ordering::SeqCst);
        submit["id"] = serde_json::json!(id);
        let response = call(&server, &mut connection, submit.clone()).await;
        assert_eq!(response["error"]["message"], error);
        assert!(!response.to_string().contains("fixture-only-token"));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn gitlab_workspace_rejects_github_issue_browsing_but_can_report_product_issues() {
    async {
        let directory = tempfile::tempdir().unwrap();
        let http = Arc::new(ReporterHttp::new());
        let credentials = Arc::new(Credentials(Mutex::new(None)));
        let server = issue_server(directory.path(), "https://gitlab.com/team/repo.git")
            .await
            .with_github_http(credentials.clone(), http.clone())
            .unwrap()
            .with_issue_reporter(
                github::GitHubIssueReporter::new(
                    "https://github.com/chogng/ash/issues",
                    Arc::new(github_extension::ApiProvider::new(
                        credentials.clone(),
                        http.clone(),
                    )),
                )
                .unwrap(),
            );
        let mut connection = server.connection();
        initialize(&server, &mut connection).await;
        for request in [
            serde_json::json!({"jsonrpc":"2.0","id":2,"method":"issue/list","params":{"operationId":"issue-operation","state":"open","page":1,"query":"","mode":"cached"}}),
            serde_json::json!({"jsonrpc":"2.0","id":3,"method":"issue/read","params":{"operationId":"issue-read-operation","repository":{"host":"gitlab.com","owner":"team","name":"repo"},"number":7}}),
        ] {
            let response = call(&server, &mut connection, request).await;
            assert_eq!(response["error"]["data"]["kind"], "IssueOperationFailed");
            assert_eq!(
                response["error"]["message"],
                "IssueOperationFailed: GitHub issue management requires a GitHub.com origin remote"
            );
        }
        assert!(http.requests.lock().unwrap().is_empty());
        let context = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":4,"method":"issueReporter/read","params":{}}),
        ).await;
        assert_eq!(
            context["result"]["reportIssueUrl"],
            "https://github.com/chogng/ash/issues"
        );
        let search = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":5,"method":"issueReporter/search","params":{"title":"Editor bug","operationId":"gitlab-workspace-report-search"}}),
        ).await;
        assert_eq!(search["result"]["issues"][0]["number"], 7);
        *credentials.0.lock().unwrap() = Some(GitHubAuthorization {
            host: "github.com".into(),
            account_id: "42".into(),
            grant_id: "fixture-grant".into(),
        });
        let created = call(
            &server,
            &mut connection,
            serde_json::json!({"jsonrpc":"2.0","id":6,"method":"issueReporter/submit","params":{"title":"Report title","body":"Steps to reproduce"}}),
        ).await;
        assert_eq!(
            created["result"]["url"],
            "https://github.com/chogng/ash/issues/7"
        );
        let requests = http.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        let url = url::Url::parse(requests[0].url()).unwrap();
        assert_eq!(
            url.query_pairs().find(|(key, _)| key == "q").unwrap().1,
            "repo:chogng/ash is:issue Editor bug in:title"
        );
        assert_eq!(
            requests[1].url(),
            "https://api.github.com/repos/chogng/ash/issues"
        );
    }.await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reporter_cancel_before_search_stops_io_and_has_a_terminal_cancelled_response() {
    let http = Arc::new(ReporterHttp::new());
    let server = server().await.with_issue_reporter(
        github::GitHubIssueReporter::new(
            "https://github.com/chogng/ash/issues",
            Arc::new(github_extension::ApiProvider::new(
                repository_credentials(),
                http.clone(),
            )),
        )
        .unwrap(),
    );
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let cancel = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":2,"method":"issueReporter/search/cancel","params":{"operationId":"cancelled-search"}}),
    ).await;
    assert_eq!(cancel["result"]["status"], "requested");
    let search = call(
        &server,
        &mut connection,
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"issueReporter/search","params":{"title":"Editor bug","operationId":"cancelled-search"}}),
    ).await;
    assert_eq!(search["error"]["message"], "RequestCancelled");
    assert!(http.requests.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stalled_github_and_issue_reads_keep_queries_and_cancellation_available() {
    for method in ["github/labels/list", "issue/list", "issue/read"] {
        assert_stalled_reads_keep_dispatch_available(method).await;
    }
}

fn read_params(method: &str, operation_id: &str, repository: &str) -> serde_json::Value {
    use serde_json::json;
    match method {
        "issue/list" => {
            json!({"operationId":operation_id, "state":"open", "query":"", "page":1, "mode":"refresh"})
        }
        "issue/read" => {
            json!({"operationId":operation_id, "repository":{"host":"github.com","owner":"team","name":repository}, "number":7})
        }
        "github/labels/list" => {
            json!({"operationId":operation_id, "repository":{"host":"github.com","owner":"team","name":repository}})
        }
        _ => panic!("unsupported fixture method {method}"),
    }
}

async fn assert_stalled_reads_keep_dispatch_available(method: &str) {
    use crate::server::request_dispatch::tests::Client;
    use serde_json::json;
    let (entered, started) = std::sync::mpsc::channel();
    let directory = tempfile::tempdir().unwrap();
    let backend = Arc::new(
        issue_server(
            directory.path(),
            "https://github.com/team/network-saturation.git",
        )
        .await
        .with_github_http(
            repository_credentials(),
            Arc::new(CancelledRepositoryHttp {
                entered,
                confirmed: false,
            }),
        )
        .unwrap(),
    );
    let serving = Arc::clone(&backend);
    let (mut client, host) = Client::pair();
    let (done, completed) = std::sync::mpsc::channel();
    let served = tokio::spawn(async move {
        done.send(
            serving
                .serve_product_host_stream(std::io::BufReader::new(host.try_clone().unwrap()), host)
                .await,
        )
        .unwrap();
    });
    client.initialize();
    // Repository admission spans App Server instances. This fixture needs its own key
    // so another test's exclusive write cannot split the batch of held shared reads.
    for id in 2..10 {
        client.send(
            id,
            method,
            read_params(method, &format!("held-{id}"), "network-saturation"),
        );
    }
    // All eight requests must reach HTTP before any is released. This fails when
    // waiting for the first HTTP request occupies the sole background worker.
    for _ in 2..10 {
        if started.recv_timeout(Duration::from_secs(3)).is_err() {
            panic!("{method} did not enter HTTP: {}", client.read());
        }
    }
    client.send(
        99,
        method,
        read_params(method, "over-capacity", "network-saturation"),
    );
    let rejected = client.read();
    assert_eq!(rejected["id"], 99);
    assert_eq!(rejected["error"]["data"]["kind"], "ServerOverloaded");
    client.send(100, "model/list", json!({}));
    assert_eq!(client.read()["id"], 100);
    client.send(
        101,
        "session/create",
        json!({
            "commandId":"network-independent-session", "title":"ready", "access":"workspace", "executionTarget":null,
        }),
    );
    loop {
        let response = client.read();
        if response["id"] == 101 {
            assert!(response["result"].is_object());
            break;
        }
    }
    for id in 2..10 {
        client.send(
            id + 10,
            "github/cancel",
            json!({"operationId":format!("held-{id}")}),
        );
    }
    let mut replies = std::collections::BTreeMap::new();
    while replies.len() < 16 {
        let response = client.read();
        if let Some(id) = response["id"].as_u64() {
            replies.insert(id, response);
        }
    }
    for id in 2..10 {
        assert_eq!(replies[&id]["error"]["data"]["kind"], "RequestCancelled");
        assert_eq!(replies[&(id + 10)]["result"]["status"], "requested");
    }
    client.close();
    completed
        .recv_timeout(Duration::from_secs(3))
        .unwrap()
        .unwrap();
    served.await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disconnect_drains_all_running_github_and_issue_reads() {
    for method in ["github/labels/list", "issue/read"] {
        assert_disconnect_drains_reads(method).await;
    }
}

async fn assert_disconnect_drains_reads(method: &str) {
    use crate::server::request_dispatch::tests::Client;
    let (entered, started) = std::sync::mpsc::channel();
    let directory = tempfile::tempdir().unwrap();
    let backend = Arc::new(
        issue_server(
            directory.path(),
            "https://github.com/team/disconnect-drain.git",
        )
        .await
        .with_github_http(
            repository_credentials(),
            Arc::new(CancelledRepositoryHttp {
                entered,
                confirmed: false,
            }),
        )
        .unwrap(),
    );
    let (mut client, host) = Client::pair();
    let (done, completed) = std::sync::mpsc::channel();
    let served = tokio::spawn(async move {
        done.send(
            backend
                .serve_product_host_stream(std::io::BufReader::new(host.try_clone().unwrap()), host)
                .await,
        )
        .unwrap();
    });
    client.initialize();
    for id in 2..8 {
        client.send(
            id,
            method,
            read_params(method, &format!("disconnect-{id}"), "disconnect-drain"),
        );
    }
    for _ in 2..8 {
        if started.recv_timeout(Duration::from_secs(3)).is_err() {
            panic!("{method} did not enter HTTP: {}", client.read());
        }
    }
    client.close();
    let result = completed.recv_timeout(Duration::from_secs(3)).unwrap();
    assert!(result.as_ref().err().is_none_or(|error| matches!(
        error.kind(),
        std::io::ErrorKind::BrokenPipe
            | std::io::ErrorKind::ConnectionReset
            | std::io::ErrorKind::ConnectionAborted
    )));
    served.await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_notifications_and_fork_rpc_use_typed_account_and_repository_boundaries() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    for (id, method, params, status, body) in [
        (
            2,
            "github/notifications/list",
            json!({"operationId":"inbox","accountId":"42","filter":"unread","page":1}),
            200,
            json!([{"id":"99","subject":{"type":"Issue","title":"Mention","url":"https://api.github.com/repos/team/repo/issues/7"},"repository":{"full_name":"team/repo"},"reason":"mention","unread":true,"updated_at":"now"}]),
        ),
        (
            3,
            "github/notifications/read",
            json!({"operationId":"read-thread","accountId":"42","threadId":"99"}),
            204,
            serde_json::Value::Null,
        ),
        (
            4,
            "github/notifications/readAll",
            json!({"operationId":"read-inbox","accountId":"42"}),
            202,
            json!({"message":"accepted"}),
        ),
        (
            5,
            "github/repository/fork",
            json!({"operationId":"create-fork","accountId":"42","repository":{"host":"github.com","owner":"team","name":"repo"},"organization":null,"name":"my-fork","branches":"all"}),
            202,
            json!({"full_name":"alice/my-fork","html_url":"https://github.com/alice/my-fork","default_branch":"main"}),
        ),
    ] {
        http.reply(status, body);
        let response = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await;
        assert!(response.get("result").is_some(), "{response}");
        if id == 2 {
            assert_eq!(
                response["result"]["notifications"][0]["url"],
                "https://github.com/team/repo/issues/7"
            );
        }
        if id == 5 {
            assert_eq!(response["result"]["fullName"], "alice/my-fork");
        }
    }
    let denied = call(
        &server,
        &mut connection,
        json!({"jsonrpc":"2.0","id":6,"method":"github/notifications/list","params":{"operationId":"wrong-account","accountId":"other","filter":"all","page":1}}),
    ).await;
    assert_eq!(
        denied["error"]["data"]["kind"],
        "AccountAuthenticationRequired"
    );
    let requests = http.requests.lock().unwrap();
    assert_eq!(requests.len(), 4);
    assert_eq!(
        requests[0].url(),
        "https://api.github.com/notifications?all=false&participating=false&per_page=50&page=1"
    );
    assert_eq!(
        requests[3].url(),
        "https://api.github.com/repos/team/repo/forks"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_notifications_rpc_preserves_link_pagination_for_full_and_short_pages() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;

    for (page, count, next_page) in [(1, 50, Some(2)), (2, 1, Some(3)), (3, 50, None)] {
        let rows = (1..=count)
            .map(|index| {
                json!({
                    "id": (page * 100 + index).to_string(),
                    "subject": {
                        "type":"Issue",
                        "title":"Mention",
                        "url":"https://api.github.com/repos/team/repo/issues/7"
                    },
                    "repository": {"full_name":"team/repo"},
                    "reason":"mention",
                    "unread":true,
                    "updated_at":"now"
                })
            })
            .collect::<Vec<_>>();
        let headers = next_page
            .map(|next| {
                vec![ash_http_client::HttpHeader::new(
                    "Link",
                    format!(
                        "<https://api.github.com/notifications?all=false&participating=true&per_page=50&page={next}>; rel=\"next\""
                    ),
                )]
            })
            .unwrap_or_default();
        http.reply_with_headers(200, headers, json!(rows));
        let response = call(
            &server,
            &mut connection,
            json!({
                "jsonrpc":"2.0", "id": page + 1, "method":"github/notifications/list",
                "params": {"operationId":format!("inbox-page-{page}"), "accountId":"42", "filter":"participating", "page":page}
            }),
        ).await;
        assert_eq!(
            response["result"]["notifications"]
                .as_array()
                .unwrap()
                .len(),
            count as usize,
            "{response}"
        );
        assert_eq!(
            response["result"]["notifications"][0]["id"],
            (page * 100 + 1).to_string()
        );
        assert_eq!(response["result"]["nextPage"], json!(next_page));
    }
    let requests = http.requests.lock().unwrap();
    assert_eq!(requests.len(), 3);
    for (index, request) in requests.iter().enumerate() {
        let page = index + 1;
        assert_eq!(
            request.url(),
            format!(
                "https://api.github.com/notifications?all=false&participating=true&per_page=50&page={page}"
            )
        );
    }
}

trait WithGitHubHttp {
    fn with_github_http(
        self,
        credentials: Arc<dyn GitHubCredentialProvider>,
        http: Arc<dyn ash_http_client::HttpClient>,
    ) -> Result<AppServer, String>;
}
impl WithGitHubHttp for AppServer {
    fn with_github_http(
        self,
        credentials: Arc<dyn GitHubCredentialProvider>,
        http: Arc<dyn ash_http_client::HttpClient>,
    ) -> Result<AppServer, String> {
        let provider = Arc::new(github_extension::ApiProvider::new(
            credentials.clone(),
            http,
        ));
        self.with_github_provider(credentials, provider)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_repository_features_rpc_bind_accounts_and_allow_anonymous_share_links() {
    use serde_json::json;
    let http = Arc::new(RepositoryHttp::default());
    let credentials = Arc::new(Credentials(Mutex::new(None)));
    let server = server()
        .await
        .with_github_http(credentials.clone(), http.clone())
        .unwrap();
    let mut connection = server.connection();
    initialize(&server, &mut connection).await;
    let link = repository_request(
        &server,
        &mut connection,
        2,
        "github/share/link",
        json!({"reference":"a".repeat(40),"referenceKind":"commit","target":"gitHub","pathKind":"file","path":"src/a b.rs","lines":{"start":2,"end":4},"notebookCell":null}),
    ).await;
    assert_eq!(
        link["result"]["url"],
        format!(
            "https://github.com/team/repo/blob/{}/src/a%20b.rs#L2-L4",
            "a".repeat(40)
        )
    );
    assert!(http.requests.lock().unwrap().is_empty());
    *credentials.0.lock().unwrap() = Some(GitHubAuthorization {
        host: "github.com".into(),
        account_id: "42".into(),
        grant_id: "grant".into(),
    });
    let remote = json!({"full_name":"team/repo","description":null,"private":true,"default_branch":"main","html_url":"https://github.com/team/repo","clone_url":"https://github.com/team/repo.git","ssh_url":"git@github.com:team/repo.git"});
    for (id, method, params, status, body) in [
        (
            3,
            "github/repository/search",
            json!({"operationId":"search","accountId":"42","query":"","page":1}),
            200,
            json!([remote.clone()]),
        ),
        (
            4,
            "github/repository/create",
            json!({"operationId":"create","accountId":"42","name":"repo","description":"","visibility":"private"}),
            201,
            remote,
        ),
        (
            5,
            "github/repository/branches",
            json!({"operationId":"branches","accountId":"42","repository":{"host":"github.com","owner":"team","name":"repo"},"page":1}),
            200,
            json!([]),
        ),
        (
            6,
            "github/repository/branchProtection",
            json!({"operationId":"rules","accountId":"42","repository":{"host":"github.com","owner":"team","name":"repo"}}),
            200,
            json!({"data":{"repository":{"viewerPermission":"READ","defaultBranchRef":{"name":"main"}}}}),
        ),
    ] {
        if id == 5 {
            http.reply(200,json!({"node_id":"id","full_name":"team/repo","default_branch":"main","allow_merge_commit":true,"allow_rebase_merge":true,"allow_squash_merge":true}));
        }
        http.reply(status, body);
        let reply = call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await;
        assert!(reply.get("result").is_some(), "{method}: {reply}");
    }
    assert_eq!(http.requests.lock().unwrap().len(), 5);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_publishes_once_to_a_bound_repository_and_deletes_only_local_state() {
    use serde_json::json;
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let store = Arc::new(ash_symphony::Store::open(&root.join("schedule.db")).unwrap());

    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_local_teams(&root.join("teams.db"))
        .await
        .unwrap()
        .with_symphony_store(store.clone())
        .with_local_projects(&root.join("schedule.db"))
        .await
        .unwrap()
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let mut connection = server.product_host_connection();
    initialize(&server, &mut connection).await;
    let mut id = 1;
    let mut request = async |method: &str, params: serde_json::Value| {
        id += 1;
        call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await
    };
    let created = request(
        "symphony/project/create",
        json!({
            "commandId":"create", "projectId":"delivery", "name":"Delivery",
            "repositoryUrls":["git@github.com:Team/Repo.git", "https://github.com.example.net/other/repo"]
        }),
    ).await;
    assert_eq!(created["result"]["project"]["revision"], 1, "{created}");
    let mut params = json!({
        "commandId":"publish", "projectId":"delivery", "repository":"other/repo",
        "directory":root, "title":"Issue", "prompt":"Body", "mode":"backlog", "template":"development"
    });
    let denied = request("symphony/submit", params.clone()).await;
    assert_eq!(denied["error"]["message"], "SymphonyInvalid", "{denied}");
    assert!(http.requests.lock().unwrap().is_empty());
    params["repository"] = json!("team/repo");
    http.reply(403, json!({"message":"Access denied"}));
    let failure = request("symphony/submit", params.clone()).await;
    assert!(failure.get("error").is_some(), "{failure}");
    assert!(store.jobs().unwrap().is_empty());
    let issue = json!({
        "number":7, "title":"Issue", "body":"Body", "html_url":"https://github.com/team/repo/issues/7",
        "created_at":"2026-01-01T00:00:00Z", "updated_at":"2026-01-02T00:00:00Z",
        "state":"open", "labels":[], "assignees":[]
    });
    http.reply(201, issue.clone());
    let submitted = request("symphony/submit", params.clone()).await;
    assert_eq!(
        submitted["result"]["identifier"], "team/repo#7",
        "{submitted}"
    );
    assert_eq!(submitted["result"]["issueUrl"], issue["html_url"]);
    assert_eq!(submitted["result"]["backlog"], true);
    assert_eq!(submitted["result"]["planFirst"], true);
    assert_eq!(
        request("symphony/submit", params).await["result"],
        submitted["result"]
    );
    {
        let requests = http.requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert!(requests[1].url().ends_with("/repos/team/repo/issues"));
        let body: serde_json::Value = serde_json::from_slice(requests[1].body()).unwrap();
        assert_eq!(body["title"], "Issue");
        assert_eq!(body["body"], "Body");
    }
    let local = request(
        "symphony/submit",
        json!({
            "commandId":"local", "projectId":"delivery", "directory":root, "title":"Local", "prompt":"Private", "mode":"backlog"
        }),
    ).await;
    assert!(
        local["result"]["identifier"]
            .as_str()
            .unwrap()
            .starts_with("ASH-")
    );
    assert_eq!(store.jobs().unwrap().len(), 2);
    let mut publish =
        json!({"id":local["result"]["id"], "projectId":"delivery", "repository":"other/repo"});
    let denied = request("symphony/publish", publish.clone()).await;
    assert_eq!(denied["error"]["message"], "SymphonyInvalid", "{denied}");
    assert_eq!(http.requests.lock().unwrap().len(), 2);
    publish["repository"] = json!("team/repo");
    http.reply(403, json!({"message":"Access denied"}));
    assert!(
        request("symphony/publish", publish.clone())
            .await
            .get("error")
            .is_some()
    );
    assert!(
        store
            .job(local["result"]["id"].as_str().unwrap())
            .unwrap()
            .issue
            .local
    );
    let mut remote = issue;
    remote["number"] = json!(8);
    remote["html_url"] = json!("https://github.com/team/repo/issues/8");
    remote["title"] = json!("Local");
    remote["body"] = json!("Private");
    http.reply(201, remote.clone());
    let published = request("symphony/publish", publish.clone()).await;
    assert_eq!(
        published["result"]["id"], local["result"]["id"],
        "{published}"
    );
    assert_eq!(published["result"]["identifier"], "team/repo#8");
    assert_eq!(published["result"]["issueUrl"], remote["html_url"]);
    assert_eq!(published["result"]["backlog"], true);
    assert_eq!(
        request("symphony/publish", publish).await["result"],
        published["result"]
    );
    assert_eq!(store.jobs().unwrap().len(), 2);
    {
        let requests = http.requests.lock().unwrap();
        assert_eq!(requests.len(), 4);
        let body: serde_json::Value = serde_json::from_slice(requests[3].body()).unwrap();
        assert_eq!(body["title"], "Local");
        assert_eq!(body["body"], "Private");
    }
    let delete = json!({"commandId":"delete", "projectId":"delivery", "expectedRevision":1});
    let deleted = request("symphony/project/delete", delete.clone()).await;
    assert_eq!(deleted["result"]["project"]["deleted"], true, "{deleted}");
    assert_eq!(
        request("symphony/project/delete", delete).await["result"]["disposition"],
        "replayed"
    );
    assert!(store.jobs().unwrap().is_empty());
    assert!(store.board().unwrap().workflows.is_empty());
    assert_eq!(http.requests.lock().unwrap().len(), 4);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn symphony_issue_edits_check_the_current_grant_permissions_and_revision() {
    use serde_json::json;
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(ash_symphony::Store::open(&root.path().join("schedule.db")).unwrap());

    let http = Arc::new(RepositoryHttp::default());
    let credentials = repository_credentials();
    let server = server()
        .await
        .with_local_teams(&root.path().join("teams.db"))
        .await
        .unwrap()
        .with_symphony_store(store.clone())
        .with_local_projects(&root.path().join("schedule.db"))
        .await
        .unwrap()
        .with_github_http(credentials.clone(), http.clone())
        .unwrap();
    let mut connection = server.product_host_connection();
    initialize(&server, &mut connection).await;
    let mut id = 1;
    let mut request = async |method: &str, mut params: serde_json::Value| {
        id += 1;
        if method.starts_with("symphony/issue/") {
            params["operationId"] = json!(format!("edit-{id}"));
        }
        call(
            &server,
            &mut connection,
            json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}),
        )
        .await
    };
    let created = request(
        "symphony/project/create",
        json!({
            "commandId":"create","projectId":"delivery","name":"Delivery",
            "repositoryUrls":["https://github.com/team/repo"]
        }),
    )
    .await;
    assert!(created.get("result").is_some(), "{created}");
    let mut issue = json!({
        "number":7,"node_id":"I_7","title":"Original","body":"Body","state":"open",
        "html_url":"https://github.com/team/repo/issues/7","updated_at":"2026-01-02T00:00:00Z",
        "labels":[],"assignees":[],"user":{"login":"another-user"}
    });
    http.reply(201, issue.clone());
    let published = request(
        "symphony/submit",
        json!({
            "commandId":"publish","projectId":"delivery","repository":"team/repo",
            "directory":root.path(),"title":"Original","prompt":"Body","mode":"backlog"
        }),
    )
    .await;
    let job = published["result"]["id"].as_str().unwrap();
    let target = json!({"projectId":"delivery","id":job,"repository":{"host":"github.com","owner":"team","name":"repo"}});
    let mut invalid = target.clone();
    invalid["repository"]["name"] = json!("other");
    assert!(
        request("symphony/issue/read", invalid)
            .await
            .get("error")
            .is_some()
    );
    let access = |value: &serde_json::Value, edit: bool, manage: bool| {
        http.reply(200, value.clone());
        http.reply(
            200,
            json!({"data":{"node":{
                "viewerCanUpdate":edit,"viewerCanClose":manage,"viewerCanReopen":manage,
                "viewerCanLabel":manage,"viewerCanAssign":manage
            }}}),
        );
    };
    access(&issue, false, true);
    let editor = request("symphony/issue/read", target.clone()).await;
    assert_eq!(editor["result"]["canEdit"], false, "{editor}");
    assert_eq!(editor["result"]["canClose"], true);
    assert_eq!(editor["result"]["canReopen"], false);
    assert!(!editor.to_string().contains("repository-tests"));
    let mut change = target.clone();
    change["expectedRevision"] = editor["result"]["revision"].clone();
    change["title"] = json!("Updated");
    access(&issue, false, true);
    let denied = request("symphony/issue/update", change.clone()).await;
    assert_eq!(
        denied["error"]["data"]["kind"], "GitHubPermissionDenied",
        "{denied}"
    );
    credentials.0.lock().unwrap().as_mut().unwrap().grant_id = "another-grant".into();
    access(&issue, true, true);
    let switched = request("symphony/issue/update", change.clone()).await;
    assert_eq!(
        switched["error"]["data"]["kind"], "SymphonyConflict",
        "{switched}"
    );
    credentials.0.lock().unwrap().as_mut().unwrap().grant_id = "repository-tests".into();
    access(&issue, true, true);
    let mut raced = issue.clone();
    raced["body"] = json!("Concurrent edit");
    http.reply(200, raced.clone());
    let stale = request("symphony/issue/update", change.clone()).await;
    assert_eq!(stale["error"]["data"]["kind"], "GitHubConflict", "{stale}");
    access(&raced, true, true);
    let stale = request("symphony/issue/update", change.clone()).await;
    assert_eq!(
        stale["error"]["data"]["kind"], "SymphonyConflict",
        "{stale}"
    );
    assert_eq!(store.job(job).unwrap().issue.description, "Concurrent edit");
    issue = raced;
    access(&issue, true, true);
    change["expectedRevision"] =
        request("symphony/issue/read", target.clone()).await["result"]["revision"].clone();
    change["body"] = json!("");
    change["assignees"] = json!(["alice"]);
    change["labels"] = json!(["a,b"]);
    access(&issue, true, true);
    http.reply(200, issue.clone());
    issue["title"] = json!("Updated");
    issue["body"] = json!("");
    issue["labels"] = json!([{"name":"a,b","color":"111111","node_id":"label1"}]);
    issue["assignees"] = json!([{"login":"alice"}]);
    http.reply(200, issue.clone());
    let saved = request("symphony/issue/update", change).await;
    assert!(saved.get("result").is_some(), "{saved}");
    let edited = store.job(job).unwrap();
    assert_eq!(edited.issue.title, "Updated");
    assert_eq!(edited.issue.description, "");
    assert_eq!(edited.issue.labels, ["a,b"]);
    assert_eq!(edited.issue.assignees, ["alice"]);
    assert!(edited.published_backlog());
    for (state, can, stage) in [
        ("closed", "canClose", ash_protocol::SymphonyBoardStage::Done),
        ("open", "canReopen", ash_protocol::SymphonyBoardStage::Todo),
    ] {
        access(&issue, false, true);
        let editor = request("symphony/issue/read", target.clone()).await;
        assert_eq!(editor["result"][can], true);
        let mut change = target.clone();
        change["expectedRevision"] = editor["result"]["revision"].clone();
        change["state"] = json!(state);
        access(&issue, false, true);
        http.reply(200, issue.clone());
        issue["state"] = json!(state);
        http.reply(200, issue.clone());
        let saved = request("symphony/issue/update", change).await;
        assert!(saved.get("result").is_some(), "{saved}");
        assert_eq!(store.board_job(job).unwrap().1, stage);
    }
    let requests = http.requests.lock().unwrap();
    let patches: Vec<serde_json::Value> = requests
        .iter()
        .filter(|req| req.method() == ash_http_client::HttpMethod::Patch)
        .map(|req| serde_json::from_slice(req.body()).unwrap())
        .collect();
    assert_eq!(
        patches,
        [
            json!({"title":"Updated","body":"","labels":["a,b"],"assignees":["alice"]}),
            json!({"state":"closed"}),
            json!({"state":"open"})
        ]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_symphony_sync_overlaps_server_time_and_reuses_only_an_empty_delta_validator() {
    use ash_http_client::HttpHeader;
    use serde_json::json;
    let root = tempfile::tempdir().unwrap();
    let store = ash_symphony::Store::open(&root.path().join("schedule.db")).unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", None, vec!["bug".into()])
        .unwrap();
    let workflow = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    let tracker = server.symphony_tracker_processor();
    let poll = async |checkpoint: Option<ash_symphony::SyncCheckpoint>| {
        tracker
            .poll_symphony(
                &workflow,
                &ash_symphony::SyncInput {
                    tracked: if checkpoint.is_some() {
                        ["team/repo#4".into()].into()
                    } else {
                        Default::default()
                    },
                    checkpoint,
                    ..Default::default()
                },
                &cancellation.token(),
            )
            .await
            .unwrap()
    };
    http.reply_with_headers(
        200,
        vec![
            HttpHeader::new("Date", "Thu, 01 Jan 2026 00:02:00 GMT"),
            HttpHeader::new("ETag", "\"open\""),
        ],
        json!([]),
    );
    let initial = poll(None).await;
    assert_eq!(initial.checkpoint.since_ms, 1_767_225_600_000);
    assert_eq!(initial.checkpoint.etag, None);
    http.reply_with_headers(200, vec![HttpHeader::new("ETag", "W/\"empty\"")], json!([]));
    let empty = poll(Some(initial.checkpoint)).await;
    http.reply(304, json!(null));
    let unchanged = poll(Some(empty.checkpoint.clone())).await;
    assert_eq!(unchanged.checkpoint, empty.checkpoint);
    assert!(unchanged.issues.is_empty() && unchanged.missing.is_empty());
    let row = json!({"number":4,"title":"Changed","state":"open","labels":[],
        "updated_at":"2026-01-01T00:03:00Z","html_url":"https://github.com/team/repo/issues/4"});
    http.reply_with_headers(
        200,
        vec![HttpHeader::new("ETag", "\"first-page\"")],
        json!(vec![row.clone(); 100]),
    );
    http.reply(200, json!([row]));
    let changed = poll(Some(unchanged.checkpoint)).await;
    assert_eq!(changed.issues.len(), 1);
    assert_eq!(changed.checkpoint.etag, None);
    let requests = http.requests.lock().unwrap();
    assert_eq!(requests.len(), 5);
    assert!(requests[0].url().contains("state=open&labels=bug"));
    assert!(
        requests[1]
            .url()
            .contains("state=all&since=2026-01-01T00%3A00%3A00Z")
    );
    assert!(!requests[1].url().contains("labels="));
    assert_eq!(requests[1].url(), requests[2].url());
    assert!(requests[4].url().contains("page=2"));
    let validators = requests
        .iter()
        .map(|r| {
            r.headers()
                .iter()
                .find(|h| h.name().eq_ignore_ascii_case("if-none-match"))
                .map(|h| h.value())
        })
        .collect::<Vec<_>>();
    assert_eq!(
        validators,
        [None, None, Some("W/\"empty\""), Some("W/\"empty\""), None]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_symphony_daily_sync_confirms_absent_jobs_and_retries_failed_pages_from_same_cursor()
{
    use serde_json::json;
    let root = tempfile::tempdir().unwrap();
    let store = ash_symphony::Store::open(&root.path().join("schedule.db")).unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", None, vec![])
        .unwrap();
    let workflow = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    let input = ash_symphony::SyncInput {
        checkpoint: Some(ash_symphony::SyncCheckpoint {
            account_id: Some("42".into()),
            since_ms: ash_symphony::now() - 1_800_000,
            last_full_ms: 0,
            etag: None,
        }),
        tracked: ["team/repo#1".into(), "team/repo#2".into()].into(),
        ..Default::default()
    };
    let poll = async || {
        server
            .symphony_tracker_processor()
            .poll_symphony(&workflow, &input, &cancellation.token())
            .await
    };
    let one = json!({"number":1,"node_id":"I1","title":"Open","state":"open","updated_at":"2026-01-01T00:03:00Z",
        "html_url":"https://github.com/team/repo/issues/1"});
    http.reply(200, json!(vec![one.clone(); 100]));
    http.reply(503, json!({}));
    assert_eq!(
        poll().await.unwrap_err().message,
        "symphony.pullUnavailable"
    );
    http.reply(200, json!([]));
    http.reply(200, json!([]));
    http.reply(200, one);
    http.reply(404, json!({}));
    let batch = poll().await.unwrap();
    assert_eq!(batch.missing, ["team/repo#2".into()].into());
    assert_eq!(batch.issues[0].id, "team/repo#1");
    assert!(batch.checkpoint.last_full_ms > 0);
    let requests = http.requests.lock().unwrap();
    assert_eq!(requests[0].url(), requests[2].url());
    assert!(requests[3].url().contains("state=open"));
    assert!(requests[4].url().ends_with("/issues/1"));
    assert!(requests[5].url().ends_with("/issues/2"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_symphony_stops_before_the_next_page_at_low_quota_and_respects_retry_after() {
    use ash_http_client::HttpHeader;
    use serde_json::json;
    let root = tempfile::tempdir().unwrap();
    let store = ash_symphony::Store::open(&root.path().join("schedule.db")).unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", None, vec![])
        .unwrap();
    let workflow = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    let poll = async || {
        server
            .symphony_tracker_processor()
            .poll_symphony(&workflow, &Default::default(), &cancellation.token())
            .await
    };
    let now = ash_symphony::now();
    let low = vec![
        HttpHeader::new("X-RateLimit-Limit", "60"),
        HttpHeader::new("X-RateLimit-Remaining", "5"),
        HttpHeader::new("X-RateLimit-Reset", (now / 1000 + 2700).to_string()),
    ];
    let row = json!({"number":4,"title":"Changed","state":"open","updated_at":"2026-01-01T00:03:00Z",
        "html_url":"https://github.com/team/repo/issues/4"});
    http.reply_with_headers(200, low.clone(), json!(vec![row; 100]));
    let error = poll().await.unwrap_err();
    assert_eq!(error.message, "symphony.pullRateLimited");
    assert!(error.retry_at_ms >= now + 2_699_000);
    http.reply_with_headers(200, low, json!([]));
    assert!(poll().await.unwrap().retry_at_ms >= now + 2_699_000);
    http.reply_with_headers(403, vec![HttpHeader::new("Retry-After", "4100")], json!({}));
    assert!(poll().await.unwrap_err().retry_at_ms >= now + 4_100_000);
    assert_eq!(http.requests.lock().unwrap().len(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn github_symphony_long_absence_rebuilds_open_issues_and_checks_tracked_jobs_only() {
    use serde_json::json;
    let root = tempfile::tempdir().unwrap();
    let store = ash_symphony::Store::open(&root.path().join("schedule.db")).unwrap();
    store
        .request_repository_pull(root.path(), "team/repo", None, vec![])
        .unwrap();
    let workflow = store
        .workflow(&store.board().unwrap().workflows[0].id)
        .unwrap();
    let http = Arc::new(RepositoryHttp::default());
    let server = server()
        .await
        .with_github_http(repository_credentials(), http.clone())
        .unwrap();
    let cancellation = ash_async_utils::CancellationSource::new();
    let input = ash_symphony::SyncInput {
        checkpoint: Some(ash_symphony::SyncCheckpoint {
            account_id: Some("42".into()),
            since_ms: 1,
            last_full_ms: 1,
            etag: Some("\"old\"".into()),
        }),
        tracked: ["team/repo#1".into(), "team/repo#2".into()].into(),
        retired: ["team/repo#3".into()].into(),
    };
    let one = json!({"number":1,"title":"Open","state":"open","updated_at":"2026-01-01T00:03:00Z",
        "html_url":"https://github.com/team/repo/issues/1"});
    let two = json!({"number":2,"title":"Closed","state":"closed","updated_at":"2026-01-01T00:03:00Z",
        "html_url":"https://github.com/team/repo/issues/2"});
    http.reply(200, json!([one]));
    http.reply(200, two);
    let batch = server
        .symphony_tracker_processor()
        .poll_symphony(&workflow, &input, &cancellation.token())
        .await
        .unwrap();
    assert_eq!(batch.issues.len(), 2);
    assert_eq!(batch.issues[1].state, "closed");
    assert!(batch.missing.is_empty());
    let requests = http.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(requests[0].url().contains("state=open"));
    assert!(requests[1].url().ends_with("/issues/2"));
    assert!(requests.iter().all(|r| {
        r.headers()
            .iter()
            .all(|h| !h.name().eq_ignore_ascii_case("if-none-match"))
    }));
}

use crate::RequestError;
use crate::chatgpt::test_support::target;
use crate::chatgpt::*;
use crate::test_support::Transport;
use ::client::ClientError;
use ::client::ClientRequest;
use ::client::ClientResponse;
use ::client::OperationClient;
use ::client::RetryPolicy;
use async_utils::CancellationSource;
use async_utils::CancellationToken;
use http_client::HttpHeader;
use http_client::HttpMethod;
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::Mutex;

type Operation = for<'a> fn(
    &'a Client<'a>,
    &'a CancellationToken,
) -> std::pin::Pin<
    Box<dyn Future<Output = Result<(), RequestError>> + Send + 'a>,
>;

fn turn_query() -> BTreeMap<String, Vec<String>> {
    BTreeMap::from([("thread-1".into(), vec!["turn-1".into()])])
}

fn task_query() -> Vec<TaskUsageThread> {
    vec![TaskUsageThread {
        thread_id: "thread-1".into(),
        created_at: Some("2026-09-01T00:00:00Z".into()),
        descendant_thread_ids: vec!["child-1".into()],
    }]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn status_and_decode_errors_never_include_upstream_content() {
    for (status, body, expected) in [
        (401, "secret credential", RequestError::HttpStatus(401)),
        (429, "private quota detail", RequestError::HttpStatus(429)),
        (
            503,
            "https://private.test/?secret",
            RequestError::HttpStatus(503),
        ),
        (302, "redirect location", RequestError::HttpStatus(302)),
        (200, "<html>secret</html>", RequestError::InvalidResponse),
        (200, r#"{"rate_limit":null}"#, RequestError::InvalidResponse),
        (
            200,
            r#"{"plan_type":"plus","rate_limit":{"allowed":true,"limit_reached":false,"primary_window":{"used_percent":-1,"limit_window_seconds":60,"reset_at":42}}}"#,
            RequestError::InvalidResponse,
        ),
    ] {
        let client = Transport::response(status, body);
        let target = target(BASE_URL);
        let error = Client::new(&client, &target, RouteStyle::ChatGpt)
            .unwrap()
            .read_rate_limits(&CancellationSource::new().token())
            .await
            .unwrap_err();
        assert_eq!(error, expected);
        assert!(!format!("{error:?} {error}").contains(body));
        assert_eq!(client.requests.lock().unwrap().len(), 1);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_prevents_a_request_and_transport_errors_are_redacted() {
    let client = Transport {
        response: Err(ClientError::Transport("Bearer secret".into())),
        requests: Mutex::new(Vec::new()),
    };
    let target = target(BASE_URL);
    let backend = Client::new(&client, &target, RouteStyle::ChatGpt).unwrap();
    let cancelled = CancellationSource::new();
    cancelled.cancel();
    assert_eq!(
        backend.read_rate_limits(&cancelled.token()).await,
        Err(RequestError::Cancelled)
    );
    assert!(client.requests.lock().unwrap().is_empty());
    assert_eq!(
        backend
            .read_rate_limits(&CancellationSource::new().token())
            .await,
        Err(RequestError::Transport)
    );
}

#[test]
fn ambiguous_or_unsecured_base_urls_are_rejected_before_sending_credentials() {
    let client = Transport::response(200, "{}");
    for base in [
        "http://example.test",
        "https://user:secret@example.test",
        "https://example.test/?key=secret",
        "https://example.test/#fragment",
        "invalid",
    ] {
        let target = target(base);
        assert!(matches!(
            Client::new(&client, &target, RouteStyle::Codex),
            Err(RequestError::InvalidTarget)
        ));
    }
    assert!(client.requests.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn business_endpoints_use_both_routes_auth_cancellation_and_redacted_failures() {
    let operations: &[(&str, HttpMethod, &str, Operation)] = &[
        (
            "accounts/check",
            HttpMethod::Get,
            r#"{"accounts":[]}"#,
            |backend, token| {
                Box::pin(async move { backend.read_accounts(token).await.map(|_| ()) })
            },
        ),
        (
            "profiles/me",
            HttpMethod::Get,
            r#"{"stats":{}}"#,
            |backend, token| {
                Box::pin(async move { backend.read_account_profile(token).await.map(|_| ()) })
            },
        ),
        ("config/bundle", HttpMethod::Get, "{}", |backend, token| {
            Box::pin(async move { backend.read_config_bundle(token).await.map(|_| ()) })
        }),
        ("settings/user", HttpMethod::Get, "{}", |backend, token| {
            Box::pin(async move { backend.read_user_settings(token).await.map(|_| ()) })
        }),
        (
            "workspace-messages",
            HttpMethod::Get,
            r#"{"messages":[]}"#,
            |backend, token| {
                Box::pin(async move { backend.list_workspace_messages(token).await.map(|_| ()) })
            },
        ),
        (
            "rate-limit-reset-credits",
            HttpMethod::Get,
            r#"{"credits":[],"available_count":0}"#,
            |backend, token| {
                Box::pin(async move { backend.list_reset_credits(token).await.map(|_| ()) })
            },
        ),
        (
            "rate-limit-reset-credits/consume",
            HttpMethod::Post,
            r#"{"code":"reset","windows_reset":2}"#,
            |backend, token| {
                Box::pin(async move {
                    backend
                        .consume_reset_credit("request-1", ResetCreditSelection::Available, token)
                        .await
                        .map(|_| ())
                })
            },
        ),
        (
            "usage",
            HttpMethod::Get,
            r#"{"plan_type":"plus"}"#,
            |backend, token| {
                Box::pin(async move { backend.read_rate_limit_status(token).await.map(|_| ()) })
            },
        ),
        (
            "usage",
            HttpMethod::Get,
            r#"{"plan_type":"plus"}"#,
            |backend, token| {
                Box::pin(async move {
                    backend
                        .read_rate_limits_with_reserve(token)
                        .await
                        .map(|_| ())
                })
            },
        ),
        (
            "tasks/list",
            HttpMethod::Get,
            r#"{"items":[]}"#,
            |backend, token| {
                Box::pin(async move {
                    backend
                        .list_tasks(&TaskListQuery::default(), token)
                        .await
                        .map(|_| ())
                })
            },
        ),
        (
            "tasks/task-1",
            HttpMethod::Get,
            r#"{"task":{"id":"task-1","title":"Task","archived":false,"external_pull_requests":[]}}"#,
            |backend, token| {
                Box::pin(async move { backend.read_task("task-1", token).await.map(|_| ()) })
            },
        ),
        (
            "tasks/task-1/turns/turn-1/sibling_turns",
            HttpMethod::Get,
            r#"{"sibling_turns":[]}"#,
            |backend, token| {
                Box::pin(async move {
                    backend
                        .list_sibling_turns("task-1", "turn-1", token)
                        .await
                        .map(|_| ())
                })
            },
        ),
        (
            "tasks",
            HttpMethod::Post,
            r#"{"task":{"id":"task-1"}}"#,
            |backend, token| {
                Box::pin(async move {
                    backend
                        .create_task(json!({"input_items":[]}).as_object().unwrap(), token)
                        .await
                        .map(|_| ())
                })
            },
        ),
        (
            "usage/thread_usage/query",
            HttpMethod::Post,
            r#"{"threads":[]}"#,
            |backend, token| {
                Box::pin(async move {
                    backend
                        .read_thread_usage(&["thread-1"], token)
                        .await
                        .map(|_| ())
                })
            },
        ),
        (
            "usage/thread_usage/query_v2",
            HttpMethod::Post,
            r#"{"threads":[]}"#,
            |backend, token| {
                Box::pin(async move {
                    backend
                        .read_task_usage(&task_query(), token)
                        .await
                        .map(|_| ())
                })
            },
        ),
        (
            "usage/thread-estimates/query",
            HttpMethod::Post,
            r#"{"threads":[]}"#,
            |backend, token| {
                Box::pin(async move {
                    backend
                        .query_chatgpt_turn_costs(&turn_query(), token)
                        .await
                        .map(|_| ())
                })
            },
        ),
        (
            "usage/plan_limit_history",
            HttpMethod::Get,
            r#"{"coverage_complete":false,"periods":[]}"#,
            |backend, token| {
                Box::pin(async move { backend.read_plan_limit_history(token).await.map(|_| ()) })
            },
        ),
    ];
    for (route, prefix) in [
        (RouteStyle::Codex, "api/codex"),
        (RouteStyle::ChatGpt, "wham"),
    ] {
        let target = target("https://example.test/backend-api/");
        for (path, method, body, run) in operations {
            let client = Transport::response(200, body);
            let backend = Client::new(&client, &target, route).unwrap();
            let token = CancellationSource::new().token();
            run(&backend, &token)
                .await
                .unwrap_or_else(|error| panic!("{path}: {error}"));
            {
                let requests = client.requests.lock().unwrap();
                assert_eq!(requests.len(), 1, "{path}");
                let request = &requests[0];
                let url = url::Url::parse(request.url()).unwrap();
                assert_eq!(url.path(), format!("/backend-api/{prefix}/{path}"));
                assert_eq!(request.method(), *method);
                assert_eq!(request.retry_policy(), RetryPolicy::never());
                for header in target.headers() {
                    assert!(request.headers().contains(header), "{path}");
                }
                if *method == HttpMethod::Post {
                    assert!(
                        request
                            .headers()
                            .contains(&HttpHeader::new("Content-Type", "application/json"))
                    );
                    assert!(
                        serde_json::from_slice::<serde_json::Value>(request.body())
                            .unwrap()
                            .is_object()
                    );
                } else {
                    assert!(request.body().is_empty());
                }
            }
            let cancelled = CancellationSource::new();
            cancelled.cancel();
            assert_eq!(
                run(&backend, &cancelled.token()).await,
                Err(RequestError::Cancelled),
                "{path}"
            );
            assert_eq!(client.requests.lock().unwrap().len(), 1);
            for status in [302, 401, 429, 503] {
                let client = Transport::response(status, "private account response");
                let backend = Client::new(&client, &target, route).unwrap();
                let error = run(&backend, &token).await.unwrap_err();
                assert_eq!(error, RequestError::HttpStatus(status), "{path}");
                assert!(!format!("{error:?} {error}").contains("private"));
                assert_eq!(client.requests.lock().unwrap().len(), 1);
            }
            {
                let client = Transport::response(200, "<html>private</html>");
                let backend = Client::new(&client, &target, route).unwrap();
                assert_eq!(
                    run(&backend, &token).await,
                    Err(RequestError::InvalidResponse),
                    "{path}"
                );
            }
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn cancellation_after_dispatch_does_not_turn_a_write_into_a_retry() {
    struct CancellingClient {
        source: CancellationSource,
        requests: Mutex<Vec<ClientRequest>>,
    }
    impl OperationClient for CancellingClient {
        fn execute_async<'a>(
            &'a self,
            request: &'a ::client::ClientRequest,
            _: &'a ::client::CancellationToken,
            sink: Option<&'a mut dyn ::client::OperationStreamSink>,
        ) -> ::client::OperationFuture<'a> {
            Box::pin(async move {
                if sink.is_some() {
                    return Err(::client::ClientError::InvalidRequest(
                        "streaming unavailable".into(),
                    ));
                }
                self.requests.lock().unwrap().push(request.clone());
                self.source.cancel();
                Ok(ClientResponse::new(
                    200,
                    Vec::new(),
                    br#"{"task":{"id":"task-1"}}"#.to_vec(),
                ))
            })
        }
    }
    let client = CancellingClient {
        source: CancellationSource::new(),
        requests: Mutex::new(Vec::new()),
    };
    let target = target(BASE_URL);
    let backend = Client::new(&client, &target, RouteStyle::ChatGpt).unwrap();
    assert_eq!(
        backend
            .create_task(
                json!({"input_items":[]}).as_object().unwrap(),
                &client.source.token()
            )
            .await,
        Err(RequestError::Cancelled)
    );
    assert_eq!(client.requests.lock().unwrap().len(), 1);
}

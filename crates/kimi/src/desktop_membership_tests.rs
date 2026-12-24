use super::*;
use ash_async_utils::CancellationSource;
use ash_client::ClientResponse;
use ash_secrets::MemorySecretStore;
use serde_json::json;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

fn access(sub: &str, exp: u64) -> String {
    let claims = json!({"sub": sub, "exp": exp});
    format!(
        "fixture.{}.signature",
        URL_SAFE_NO_PAD.encode(claims.to_string())
    )
}

fn web(token: &str, key: &str) -> String {
    json!({"credentials":{
        "kimiCode":{"apiKey":key,"baseUrl":DESKTOP_GATEWAY},
        "kimiWeb":{"userId":"user","accessToken":token,"refreshToken":"refresh-1"}
    }})
    .to_string()
}

fn fixture(token: &str) -> (tempfile::TempDir, KimiDesktop) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("runtime/kimi-code/config.toml");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, super::super::tests::config("work", DESKTOP_GATEWAY)).unwrap();
    fs::write(dir.path().join("config.json"), web(token, "work")).unwrap();
    (
        dir,
        KimiDesktop::at(path, Arc::new(MemorySecretStore::default())),
    )
}

struct Transport<F>(F);

impl<F: Fn(&ClientRequest) -> (u16, serde_json::Value) + Send + Sync> OperationClient
    for Transport<F>
{
    fn execute_async<'a>(
        &'a self,
        request: &'a ClientRequest,
        _: &'a ash_client::CancellationToken,
        sink: Option<&'a mut dyn ash_client::OperationStreamSink>,
    ) -> ash_client::OperationFuture<'a> {
        Box::pin(async move {
            assert!(sink.is_none());
            assert!(request.request().rejects_redirects());
            assert_eq!(request.retry_policy(), RetryPolicy::never());
            let (status, body) = (self.0)(request);
            Ok(ClientResponse::new(
                status,
                Vec::new(),
                body.to_string().into_bytes(),
            ))
        })
    }
}

fn gateway(request: &ClientRequest) -> (u16, serde_json::Value) {
    assert_eq!(request.url(), format!("{DESKTOP_GATEWAY}/usages"));
    assert!(
        request
            .headers()
            .contains(&HttpHeader::new("Authorization", "Bearer work"))
    );
    (200, json!({"totalQuota":{"limit":"400","remaining":"300"}}))
}

fn member(request: &ClientRequest, token: &str) -> (u16, serde_json::Value) {
    assert_eq!(request.method(), ash_http_client::HttpMethod::Post);
    assert!(
        request
            .headers()
            .contains(&HttpHeader::new("Authorization", format!("Bearer {token}")))
    );
    assert!(
        request
            .headers()
            .contains(&HttpHeader::new("Connect-Protocol-Version", "1"))
    );
    assert_eq!(request.body(), b"{}");
    if request.url() == format!("{MEMBERSHIP}/GetSubscription") {
        (200, json!({"subscription":{"goods":{"title":"Free"}}}))
    } else {
        assert_eq!(request.url(), format!("{MEMBERSHIP}/GetSubscriptionStats"));
        (
            200,
            json!({"subscriptionBalance":{"expireTime":"2026-10-27T00:00:00Z"}}),
        )
    }
}

async fn read(desktop: &KimiDesktop, client: &dyn OperationClient) -> DesktopUsage {
    desktop
        .read_usage(client, &CancellationSource::new().token())
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reference_mode_recovers_on_desktop_sign_in_without_importing_tokens() {
    let (dir, desktop) = fixture(&access("user", 1));
    let expired = read(&desktop, &Transport(gateway)).await;
    assert_eq!(
        expired.membership_error,
        Some(KimiErrorKind::Authentication)
    );
    assert_eq!(expired.total.unwrap().used_ratio, 0.25);
    let old = expired.renewal.unwrap();
    assert!(!old.enabled);
    let fresh = access("user", now_epoch_seconds() + 3600);
    fs::write(dir.path().join("config.json"), web(&fresh, "work")).unwrap();
    let usage = read(
        &desktop,
        &Transport(|req: &ClientRequest| member(req, &fresh)),
    )
    .await;
    assert_eq!(usage.plan.as_deref(), Some("Free"));
    assert_eq!(usage.monthly.unwrap().amount_used_ratio, 0.0);
    assert!(usage.total.is_none());
    assert_ne!(usage.renewal.unwrap().scope, old.scope);
    assert_eq!(
        desktop
            .set_membership_renewal(&old.scope, true)
            .await
            .unwrap_err()
            .kind(),
        KimiErrorKind::AccountChanged
    );
    assert!(desktop.stored_membership().unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn mismatched_work_and_web_logins_never_send_a_membership_request() {
    let (dir, desktop) = fixture(&access("another", now_epoch_seconds() + 3600));
    for config in [
        web(&access("another", now_epoch_seconds() + 3600), "work"),
        web(&access("user", now_epoch_seconds() + 3600), "other-key"),
    ] {
        fs::write(dir.path().join("config.json"), config).unwrap();
        let usage = read(&desktop, &Transport(gateway)).await;
        assert!(usage.membership_error.is_some());
        assert!(usage.renewal.is_none());
        assert!(desktop.is_ready());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn membership_failure_preserves_model_access_and_partial_results() {
    let token = access("user", now_epoch_seconds() + 3600);
    let (_dir, desktop) = fixture(&token);
    for status in [401, 503] {
        let usage = read(
            &desktop,
            &Transport(|req: &ClientRequest| {
                if req.url().ends_with("/usages") {
                    return gateway(req);
                }
                if req.url().ends_with("/GetSubscriptionStats") {
                    return (status, json!({}));
                }
                member(req, &token)
            }),
        )
        .await;
        assert_eq!(usage.plan.as_deref(), Some("Free"));
        assert_eq!(
            usage.membership_error,
            Some(if status == 401 {
                KimiErrorKind::Authentication
            } else {
                KimiErrorKind::Unavailable
            })
        );
        assert_eq!(usage.total.unwrap().used_ratio, 0.25);
        assert!(desktop.api_target().is_ok());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn concurrent_reads_rotate_once_only_after_opt_in_and_sign_out_clears_ash_copy() {
    let initial = access("user", now_epoch_seconds() + 35);
    let (dir, desktop) = fixture(&initial);
    let usage = read(
        &desktop,
        &Transport(|req: &ClientRequest| member(req, &initial)),
    )
    .await;
    let scope = usage.renewal.unwrap().scope;
    assert!(desktop.stored_membership().unwrap().is_none());
    desktop.set_membership_renewal(&scope, true).await.unwrap();
    let count = AtomicUsize::new(0);
    let next = access("user", now_epoch_seconds() + 3600);
    let transport = Transport(|req: &ClientRequest| {
        if req.url() == REFRESH {
            count.fetch_add(1, Ordering::SeqCst);
            assert_eq!(req.method(), ash_http_client::HttpMethod::Post);
            assert!(req.headers().iter().all(|header| !matches!(
                header.name().to_ascii_lowercase().as_str(),
                "authorization" | "cookie"
            )));
            assert_eq!(req.body(), br#"{"refresh_token":"refresh-1"}"#);
            return (
                200,
                json!({"access_token":next,"refresh_token":"refresh-2"}),
            );
        }
        member(req, &next)
    });
    let check = async || {
        let usage = read(&desktop, &transport).await;
        assert!(usage.renewal.unwrap().enabled);
        assert_eq!(usage.plan.as_deref(), Some("Free"));
    };
    tokio::join!(check(), check(), check());
    assert_eq!(count.load(Ordering::SeqCst), 1);
    desktop.set_membership_renewal(&scope, true).await.unwrap();
    assert_eq!(
        desktop
            .stored_membership()
            .unwrap()
            .unwrap()
            .tokens
            .refresh_token,
        "refresh-2"
    );
    desktop.set_membership_renewal(&scope, false).await.unwrap();
    assert!(desktop.stored_membership().unwrap().is_none());
    desktop.set_membership_renewal(&scope, true).await.unwrap();
    desktop.set_reuse_enabled(false).await.unwrap();
    assert!(desktop.set_membership_renewal(&scope, true).await.is_err());
    assert!(desktop.stored_membership().unwrap().is_none());
    assert_eq!(
        fs::read_to_string(dir.path().join("config.json")).unwrap(),
        web(&initial, "work")
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refresh_errors_and_replaced_logins_do_not_overwrite_credentials() {
    let (dir, desktop) = fixture(&access("user", 1));
    let scope = read(&desktop, &Transport(gateway))
        .await
        .renewal
        .unwrap()
        .scope;
    desktop.set_membership_renewal(&scope, true).await.unwrap();
    for status in [503, 401, 200] {
        let usage = read(
            &desktop,
            &Transport(|req: &ClientRequest| {
                if req.url() != REFRESH {
                    return gateway(req);
                }
                (
                    status,
                    json!({"accessToken":access("other",now_epoch_seconds()+3600),"refreshToken":"other-token"}),
                )
            }),
        ).await;
        assert_eq!(
            usage.membership_error,
            Some(if status == 401 {
                KimiErrorKind::Authentication
            } else {
                KimiErrorKind::Unavailable
            })
        );
        assert!(desktop.is_ready());
        assert_eq!(
            desktop
                .stored_membership()
                .unwrap()
                .unwrap()
                .tokens
                .refresh_token,
            "refresh-1"
        );
    }
    let fresh = access("user", now_epoch_seconds() + 7200);
    let transport = Transport(|req: &ClientRequest| {
        assert_eq!(req.url(), REFRESH);
        fs::write(dir.path().join("config.json"), web(&fresh, "work")).unwrap();
        (
            200,
            json!({"accessToken":access("user",now_epoch_seconds()+3600),"refreshToken":"refresh-2"}),
        )
    });
    let cancel = CancellationSource::new();
    cancel.cancel();
    assert_eq!(
        desktop
            .read_usage(&transport, &cancel.token())
            .await
            .unwrap_err()
            .kind(),
        KimiErrorKind::Cancelled
    );
    assert_eq!(
        desktop
            .read_usage(&transport, &CancellationSource::new().token())
            .await
            .unwrap_err()
            .kind(),
        KimiErrorKind::AccountChanged
    );
    assert!(
        !read(
            &desktop,
            &Transport(|req: &ClientRequest| member(req, &fresh))
        )
        .await
        .renewal
        .unwrap()
        .enabled
    );
    assert!(desktop.stored_membership().unwrap().is_none());
}

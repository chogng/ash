use super::*;
use crate::test_support::Transport;
use async_utils::CancellationSource;
use client::RetryPolicy;
use http_client::HttpMethod;

fn target() -> ResolvedApiTarget {
    ResolvedApiTarget::new(
        "https://api.kimi.com/coding/v1",
        vec![HttpHeader::new("Authorization", "Bearer fixture")],
        ::client::RequestBinding::new(
            ::client::RequestPurpose::Account,
            ::client::RequestIdentity::Anonymous,
        ),
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn account_and_usage_use_the_coding_origin_and_preserve_quota_windows() {
    let account_transport = Transport::response(
        200,
        r#"{"user_id":"user-1","nickname":"Ada","email":"ada@example.test","user_level_name":"Allegro"}"#,
    );
    let target = target();
    let account = Client::new(&account_transport, &target)
        .unwrap()
        .read_account(&CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(account.user_level_name.as_deref(), Some("Allegro"));
    let request = &account_transport.requests.lock().unwrap()[0];
    assert_eq!(request.url(), "https://api.kimi.com/coding/v1/me");
    assert_eq!(request.method(), HttpMethod::Get);
    assert_eq!(request.retry_policy(), RetryPolicy::never());
    assert!(
        request
            .headers()
            .contains(&HttpHeader::new("Authorization", "Bearer fixture"))
    );

    let usage_transport = Transport::response(
        200,
        r#"{"usages":{"limit_5h":{"used_ratio":0.125,"reset_time":"2026-09-28T00:00:00Z"},"limit_month_total":{"used_ratio":0.0056,"reset_time":"2026-10-27T00:00:00Z"}}}"#,
    );
    let usage = Client::new(&usage_transport, &target)
        .unwrap()
        .read_usage(&CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(usage.usages.limit_5h.unwrap().used_ratio, 0.125);
    assert_eq!(usage.usages.limit_7d, None);
    assert_eq!(usage.usages.limit_month_total.unwrap().used_ratio, 0.0056);
    assert_eq!(
        usage_transport.requests.lock().unwrap()[0].url(),
        "https://api.kimi.com/coding/v1/usages"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quota_requests_preserve_status_cancellation_and_invalid_data() {
    for status in [401, 403, 429, 503] {
        let transport = Transport::response(status, "{}");
        let target = target();
        let client = Client::new(&transport, &target).unwrap();
        assert_eq!(
            client.read_usage(&CancellationSource::new().token()).await,
            Err(RequestError::HttpStatus(status))
        );
        assert_eq!(transport.requests.lock().unwrap().len(), 1);
    }
    let transport = Transport::response(200, r#"{"usages":{"limit_5h":{"used_ratio":-1}}}"#);
    let target = target();
    let client = Client::new(&transport, &target).unwrap();
    assert_eq!(
        client.read_usage(&CancellationSource::new().token()).await,
        Err(RequestError::InvalidResponse)
    );
    let malformed_time = Transport::response(
        200,
        r#"{"usages":{"limit_5h":{"used_ratio":0.5,"reset_time":"soon"}}}"#,
    );
    assert_eq!(
        Client::new(&malformed_time, &target)
            .unwrap()
            .read_usage(&CancellationSource::new().token())
            .await,
        Err(RequestError::InvalidResponse)
    );
    let missing_usage = Transport::response(200, r#"{}"#);
    assert_eq!(
        Client::new(&missing_usage, &target)
            .unwrap()
            .read_usage(&CancellationSource::new().token())
            .await,
        Err(RequestError::InvalidResponse)
    );
    let cancelled = CancellationSource::new();
    cancelled.cancel();
    assert_eq!(
        client.read_usage(&cancelled.token()).await,
        Err(RequestError::Cancelled)
    );
    assert_eq!(transport.requests.lock().unwrap().len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desktop_quota_normalizes_a_positive_total_and_preserves_the_reset_time() {
    let target = target();
    let cancellation = CancellationSource::new().token();
    let transport = Transport::response(
        200,
        r#"{"totalQuota":{"limit":"400","used":"100","remaining":"300","resetTime":"2026-12-31T10:00:00+08:00"}}"#,
    );
    let quota = Client::new(&transport, &target)
        .unwrap()
        .read_desktop_usage(&cancellation)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(quota.used_ratio, 0.25);
    assert_eq!(
        quota.reset_time.unwrap().to_rfc3339(),
        "2026-12-31T10:00:00+08:00"
    );

    for body in [r#"{}"#, r#"{"totalQuota":{"limit":"0","used":"0"}}"#] {
        let transport = Transport::response(200, body);
        let result = Client::new(&transport, &target)
            .unwrap()
            .read_desktop_usage(&cancellation)
            .await;
        assert_eq!(result, Ok(None));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desktop_quota_uses_remaining_when_used_is_omitted() {
    let target = target();
    let cancellation = CancellationSource::new().token();
    for (remaining, expected) in [("400", 0.0), ("300", 0.25), ("0", 1.0)] {
        let body = format!(
            r#"{{"totalQuota":{{"limit":"400","remaining":"{remaining}","resetTime":"2026-12-31T10:00:00+08:00"}}}}"#
        );
        let transport = Transport::response(200, &body);
        let quota = Client::new(&transport, &target)
            .unwrap()
            .read_desktop_usage(&cancellation)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(quota.used_ratio, expected);
        assert!(quota.reset_time.is_some());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn desktop_quota_rejects_missing_or_invalid_usage() {
    let target = target();
    let cancellation = CancellationSource::new().token();
    for body in [
        r#"{"totalQuota":{"limit":"400"}}"#,
        r#"{"totalQuota":{"limit":"400","remaining":"401"}}"#,
        r#"{"totalQuota":{"limit":"400","remaining":"unknown"}}"#,
        r#"{"totalQuota":{"limit":"400","used":"unknown","remaining":"400"}}"#,
    ] {
        let transport = Transport::response(200, body);
        assert_eq!(
            Client::new(&transport, &target)
                .unwrap()
                .read_desktop_usage(&cancellation)
                .await,
            Err(RequestError::InvalidResponse)
        );
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn membership_reads_active_title_and_shared_usage_without_inferring_a_plan() {
    let target = target();
    let token = CancellationSource::new().token();
    for (body, expected) in [
        (
            r#"{"subscription":{"active":true,"goods":{"title":" Free "}}}"#,
            Some("Free"),
        ),
        (
            r#"{"subscription":{"active":false,"goods":{"title":"Pro"}}}"#,
            None,
        ),
        (
            r#"{"subscription":{"goods":{"membershipLevel":"LEVEL_PRO"}}}"#,
            None,
        ),
        (
            r#"{"subscription":{"goods":{"title":"invalid\nplan"}}}"#,
            None,
        ),
    ] {
        let transport = Transport::response(200, body);
        let plan = Client::new(&transport, &target)
            .unwrap()
            .read_subscription(&token)
            .await
            .unwrap();
        assert_eq!(plan.as_deref(), expected);
    }
    let transport = Transport::response(
        200,
        r#"{"subscription_balance":{"amount_used_ratio":0.125,"kimi_code_used_ratio":0.025,"expire_time":"2027-01-02T00:00:00Z"}}"#,
    );
    let balance = Client::new(&transport, &target)
        .unwrap()
        .read_subscription_stats(&token)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(balance.amount_used_ratio, 0.125);
    assert_eq!(balance.kimi_code_used_ratio, Some(0.025));
    assert!(balance.expire_time.is_some());
    let empty = Transport::response(200, "{}");
    assert!(
        Client::new(&empty, &target)
            .unwrap()
            .read_subscription_stats(&token)
            .await
            .unwrap()
            .is_none()
    );
    let invalid = Transport::response(200, r#"{"subscriptionBalance":{"amountUsedRatio":-0.1}}"#);
    assert!(matches!(
        Client::new(&invalid, &target)
            .unwrap()
            .read_subscription_stats(&token)
            .await,
        Err(RequestError::InvalidResponse)
    ));
}

use super::*;
use ash_async_utils::CancellationSource;

#[test]
fn conversion_inputs_exclude_account_and_billing_history() {
    let request = Request::chatgpt(ash_chatgpt::RateLimits {
        account_id: Some("private".into()),
        plan: "plus".into(),
        limits: vec![],
        credits: None,
    });
    assert_eq!(
        request.input,
        json!({"plan":"plus","limits":[],"credits":null})
    );
    let request = Request::kimi(
        serde_json::from_value(json!({
            "user_id":"private", "nickname":"private", "email":"private","user_level_name":"plan"
        }))
        .unwrap(),
        serde_json::from_value(json!({"usages":{}})).unwrap(),
    );
    assert!(!request.input.to_string().contains("private"));
    let request = Request::supergrok(supergrok::Subscription {
        account: serde_json::from_value(json!({"userId":"private","email":"private"})).unwrap(),
        settings: serde_json::from_value(json!({"allow_access":true})).unwrap(),
        billing: Some(
            serde_json::from_value(json!({"history":[{"onDemandUsed":{"val":12345}}]})).unwrap(),
        ),
    });
    assert!(!request.input.to_string().contains("private"));
    assert!(request.input["billing"].get("history").is_none());
}

#[test]
fn rejects_cross_provider_results() {
    let params = AccountRateLimitsReadParams {
        provider: ash_kimi::KIMI_PROVIDER_ID.into(),
        account_id: "host".into(),
    };
    let error = Source::Kimi
        .project(
            &params,
            Usage::Glm {
                plan: None,
                limits: vec![],
            },
        )
        .unwrap_err();
    assert_eq!(error.message, AppServerErrorName::AccountOperationFailed);
}

#[tokio::test]
async fn cancelled_conversion_does_not_launch_a_program() {
    let source = CancellationSource::new();
    source.cancel();
    let error = run(&GLM, Value::Null, &source.token()).await.unwrap_err();
    assert_eq!(error.code, -32800);
    assert_eq!(error.message, AppServerErrorName::RequestCancelled);
}

#[tokio::test]
async fn desktop_uses_the_kimi_program_and_keeps_optional_monthly_usage() {
    let quota = ash_kimi::DesktopUsage {
        total: Some(ash_kimi::QuotaWindow {
            used_ratio: 0.123,
            reset_time: None,
        }),
        monthly: Some(serde_json::from_value(json!({"amountUsedRatio":0.125})).unwrap()),
        ..Default::default()
    };
    let (monthly, limits) = kimi_desktop(&quota, &CancellationSource::new().token())
        .await
        .unwrap();
    assert_eq!(monthly.unwrap().used_percent, 12.5);
    assert_eq!(limits[0].primary.as_ref().unwrap().used_percent, 13);
}

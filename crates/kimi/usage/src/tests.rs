use super::*;
use serde_json::json;

#[test]
fn subscription_does_not_infer_exhaustion_from_the_rounded_percentage() {
    let input = serde_json::from_value(json!({"Subscription":{"plan":"  ","windows":{
        "limit_5h":{"used_ratio":0.999,"reset_time":"2026-09-28T08:00:00+08:00"},
        "limit_7d":{"used_ratio":1.01,"reset_time":"1969-12-31T23:59:59Z"},
        "limit_month_total":{"used_ratio":0.0001},
        "limit_month_code":{"used_ratio":0.5}
    }}}))
    .unwrap();
    let Usage::Kimi { plan, limits } = convert(input) else {
        panic!()
    };
    assert_eq!(plan, None);
    assert_eq!(limits.len(), 3);
    assert_eq!(limits[0].limit_reached, Some(false));
    assert_eq!(limits[1].limit_reached, Some(true));
    let windows = limits
        .iter()
        .map(|limit| limit.primary.as_ref().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(windows[0].used_percent, 100);
    assert_eq!(windows[0].resets_at, Some(1790553600));
    assert_eq!(windows[1].resets_at, None);
    assert_eq!(windows[2].used_percent, 1);
    assert_eq!(
        windows.iter().map(|w| w.window_seconds).collect::<Vec<_>>(),
        [18000, 604800, 0]
    );
}

#[test]
fn desktop_keeps_monthly_fraction_and_aggregate_window_separate() {
    let input = serde_json::from_value(json!({"Desktop":{
        "total":{"used_ratio":0.125},
        "monthly":{"amountUsedRatio":0.125,"kimiCodeUsedRatio":0.25,"expireTime":"2026-09-28T00:00:00Z"}
    }})).unwrap();
    let Usage::KimiDesktop { monthly, limits } = convert(input) else {
        panic!()
    };
    let monthly = monthly.unwrap();
    assert_eq!(monthly.used_percent, 12.5);
    assert_eq!(monthly.code_used_percent, Some(25.0));
    assert_eq!(monthly.expires_at, Some(1790553600));
    assert_eq!(limits[0].id, "kimi-total");
    assert_eq!(limits[0].primary.as_ref().unwrap().used_percent, 13);
}

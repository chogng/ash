use super::*;
use serde_json::json;

#[test]
fn preserves_both_windows_server_decisions_and_exact_credit_balance() {
    let input = serde_json::from_value(json!({
        "plan": "plus", "credits": {"has_credits":true,"unlimited":false,"balance":"0.012300"},
        "limits": [
            {"id":"codex","allowed":true,"limit_reached":false,
             "primary":{"used_percent":100,"window_seconds":18000,"resets_at":2000000000},
             "secondary":{"used_percent":0,"window_seconds":604800,"resets_at":2000000001}},
            {"id":"extra","model":"model-a","allowed":false}
        ]
    }))
    .unwrap();
    let Usage::ChatGpt {
        limits, credits, ..
    } = convert(input)
    else {
        panic!()
    };
    assert_eq!(limits[0].allowed, Some(true));
    assert_eq!(limits[0].limit_reached, Some(false));
    assert_eq!(limits[0].primary.as_ref().unwrap().used_percent, 100);
    let secondary = limits[0].secondary.as_ref().unwrap();
    assert_eq!(secondary.window_seconds, 604800);
    assert_eq!(secondary.resets_at, Some(2000000001));
    assert_eq!(limits[1].model.as_deref(), Some("model-a"));
    assert!(limits[1].primary.is_none());
    assert_eq!(credits.unwrap().balance.as_deref(), Some("0.012300"));
}

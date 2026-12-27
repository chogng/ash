use super::*;
use serde_json::json;

#[test]
fn preserves_fractional_percent_period_and_signed_integer_cents() {
    let input = serde_json::from_value(json!({
        "plan":"Heavy","settings":{"allow_access":false,"on_demand_enabled":true,"gate_message":"limit"},
        "billing":{"currentPeriod":{"type":"weekly","start":"start","end":"end"},
            "creditUsagePercent":12.125,"prepaidBalance":{"val":"9007199254740993"},
            "onDemandUsed":{},"onDemandCap":{"val":-1},"isUnifiedBillingUser":true}
    })).unwrap();
    let Usage::SuperGrok { plan, xai } = convert(input) else {
        panic!()
    };
    assert_eq!(plan.as_deref(), Some("Heavy"));
    assert_eq!(xai.allowed, Some(false));
    assert_eq!(xai.used_percent, Some(12.125));
    assert_eq!(xai.period_end.as_deref(), Some("end"));
    assert_eq!(xai.prepaid_cents.as_deref(), Some("9007199254740993"));
    assert_eq!(xai.on_demand_used_cents.as_deref(), Some("0"));
    assert_eq!(xai.on_demand_cap_cents.as_deref(), Some("-1"));
}

#[test]
fn absent_billing_is_distinct_from_zero() {
    let input = serde_json::from_value(json!({"settings":{"allow_access":true}})).unwrap();
    let Usage::SuperGrok { xai, .. } = convert(input) else {
        panic!()
    };
    assert_eq!(xai.allowed, Some(true));
    assert!(xai.used_percent.is_none());
    assert!(xai.prepaid_cents.is_none());
}

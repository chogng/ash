use super::*;
use serde_json::json;

#[test]
fn coding_preserves_original_indices_and_only_converts_epoch_milliseconds() {
    let input = serde_json::from_value(json!({"Coding":[
        {"type":"NEW","percentage":1},
        {"type":"TIME_LIMIT","percentage":-1},
        {"type":"TIME_LIMIT"},
        {"type":"TOKENS_LIMIT","percentage":99.5,"unit":3,"number":5,"nextResetTime":1790553600999_u64},
        {"type":"CREDIT_LIMIT","percentage":100,"unit":6,"number":1,"nextResetTime":1790553600},
        {"type":"CREDIT_LIMIT","percentage":0},
        {"type":"TIME_LIMIT","percentage":0}
    ]})).unwrap();
    let Usage::Glm { limits, .. } = convert(input).unwrap() else {
        panic!()
    };
    assert_eq!(limits.len(), 4);
    assert_eq!(limits[0].id, "glm-3");
    assert_eq!(limits[0].limit_reached, Some(false));
    let window = limits[0].primary.as_ref().unwrap();
    assert_eq!(window.used_percent, 100);
    assert_eq!(window.window_seconds, 18000);
    assert_eq!(window.resets_at, Some(1790553600));
    assert_eq!(limits[1].limit_reached, Some(true));
    assert_eq!(limits[1].primary.as_ref().unwrap().window_seconds, 604800);
    assert_eq!(limits[1].primary.as_ref().unwrap().resets_at, None);
    assert_eq!(limits[2].name.as_deref(), Some("Coding Plan limit"));
    assert_eq!(limits[3].name.as_deref(), Some("MCP limit"));
}

fn bucket() -> Bucket {
    Bucket {
        id: "bucket".into(),
        name: "test".into(),
        models: vec!["one".into()],
        total_units: u64::MAX,
        used_units: u64::MAX / 2 + 1,
        available_units: 0,
        period_start: 1,
        period_end: 60,
    }
}

#[test]
fn start_uses_wide_integer_arithmetic_and_available_units() {
    let limit = start_limit(bucket()).unwrap();
    assert_eq!(limit.model.as_deref(), Some("one"));
    assert_eq!(limit.allowed, Some(false));
    let window = limit.primary.unwrap();
    assert_eq!(window.used_percent, 51);
    assert_eq!(window.window_seconds, 59);
    assert_eq!(window.resets_at, Some(60));
    let zero = start_limit(Bucket {
        total_units: 0,
        models: vec![],
        ..bucket()
    })
    .unwrap();
    assert!(zero.primary.is_none());
    assert!(zero.model.is_none());
}

#[test]
fn invalid_start_period_or_percent_rejects_the_entire_report() {
    for invalid in [
        Bucket {
            period_end: 0,
            ..bucket()
        },
        Bucket {
            period_end: u64::MAX,
            ..bucket()
        },
        Bucket {
            total_units: 1,
            ..bucket()
        },
    ] {
        assert!(
            convert(Input::Start {
                plans: vec![],
                limits: vec![bucket(), invalid]
            })
            .is_none()
        );
    }
}

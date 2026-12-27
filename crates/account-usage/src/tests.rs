use super::*;

#[test]
fn rejects_incompatible_versions_identity_fields_and_malformed_windows() {
    for input in [
        r#"{"version":2,"data":{"Kimi":{"limits":[]}}}"#,
        r#"{"version":1,"data":{"Kimi":{"limits":[],"account_id":"other"}}}"#,
        r#"{"version":1,"provider":"other","data":{"Kimi":{"limits":[]}}}"#,
        r#"{"version":1,"data":{"Glm":{"limits":[{"id":"a","primary":{"window_seconds":5,"used_percent":-1}}]}}}"#,
    ] {
        assert!(decode::<Usage>(input.as_bytes()).is_err());
    }
}

#[test]
fn bounded_wire_preserves_fractional_usage() {
    let fraction = 0.9999999999999999;
    assert_eq!(decode::<f64>(&encode(fraction).unwrap()).unwrap(), fraction);
    assert!(encode("a".repeat(MAX_BYTES as usize)).is_err());
}

use super::*;
use serde_json::json;

#[test]
fn single_label_local_and_literal_targets_never_trigger_a_public_lookup() {
    for url in [
        "http://example.org",
        "https://printer",
        "https://router.local.",
        "https://office.internal",
        "https://test.localhost",
        "https://198.18.1.1/",
        "https://[::1]/",
        "https://bad..example.org",
    ] {
        assert_eq!(public_name(&Url::parse(url).unwrap()), None, "{url}");
    }
    assert_eq!(
        public_name(&Url::parse("https://docs.example.org/path?key=secret").unwrap()),
        Some("docs.example.org")
    );
}

#[test]
fn reject_unrelated_incomplete_or_malformed_dns_answers() {
    let response = json!({
        "Question":[{"name":"example.org","type":1}], "TC":false, "Status":0,
        "Answer":[{"type":1,"data":"1.1.1.1"}]
    });
    let parse =
        |value: &serde_json::Value| answers("example.org", &serde_json::to_vec(value).unwrap());
    assert_eq!(parse(&response).unwrap().len(), 1);
    for (key, invalid) in [
        ("TC", json!(true)),
        ("Status", json!(3)),
        ("Question", json!([{"name":"unrelated.org","type":1}])),
        ("Answer", json!([])),
        ("Answer", json!([{"type":1, "data":"not-an-address"}])),
    ] {
        let mut broken = response.clone();
        broken[key] = invalid;
        assert!(parse(&broken).is_none(), "{broken}");
    }
}

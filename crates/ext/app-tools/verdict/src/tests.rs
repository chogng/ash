use super::validate_comparison_verdict;
use serde_json::Value;
use serde_json::json;

fn manifest() -> Value {
    json!({"role":"judge", "attempts":[
        {"number":1, "status":"completed"},
        {"number":2, "status":"failed"},
        {"number":3, "status":"completed"}
    ]})
}

fn verdict() -> Value {
    json!({
        "winner":1, "comparison":"compare", "validation":"validate", "quality":"quality", "solution":"solution",
        "decisions":[{"topic":"fit","recommended":3,"options":[
            {"attempt":1,"assessment":"ok"}, {"attempt":3,"assessment":"best"}
        ]}]
    })
}

#[test]
fn only_a_judge_can_select_a_completed_attempt() {
    assert!(validate_comparison_verdict(&manifest(), &verdict()));
    let mut synthesis = manifest();
    synthesis["role"] = json!("synthesis");
    assert!(!validate_comparison_verdict(&synthesis, &verdict()));
    for winner in [json!(2), json!(99), json!("1"), json!(-1), Value::Null] {
        let mut candidate = verdict();
        candidate["winner"] = winner;
        assert!(!validate_comparison_verdict(&manifest(), &candidate));
    }
}

#[test]
fn decisions_are_optional_but_must_be_bounded_and_recommend_a_distinct_listed_option() {
    let mut candidate = verdict();
    candidate.as_object_mut().unwrap().remove("decisions");
    assert!(validate_comparison_verdict(&manifest(), &candidate));
    let decision = verdict()["decisions"][0].clone();
    candidate["decisions"] = json!(vec![decision.clone(); 6]);
    assert!(validate_comparison_verdict(&manifest(), &candidate));
    for invalid in [Value::Null, json!([]), json!(vec![decision; 7])] {
        candidate["decisions"] = invalid;
        assert!(!validate_comparison_verdict(&manifest(), &candidate));
    }
    for (field, invalid) in [
        ("/recommended", json!(2)),
        ("/recommended", json!("3")),
        ("/options/0/attempt", json!(3)),
        ("/options/0/attempt", json!(2)),
        ("/options", json!([{"attempt":1,"assessment":"only"}])),
        ("/options", json!([])),
    ] {
        let mut candidate = verdict();
        *candidate["decisions"][0].pointer_mut(field).unwrap() = invalid;
        assert!(
            !validate_comparison_verdict(&manifest(), &candidate),
            "{field}"
        );
    }
}

#[test]
fn text_limits_count_utf16_units_and_reject_blank_fields() {
    for (field, limit) in [
        ("/comparison", 1000),
        ("/validation", 1000),
        ("/quality", 1000),
        ("/solution", 1000),
        ("/decisions/0/topic", 160),
        ("/decisions/0/options/0/assessment", 200),
    ] {
        let mut candidate = verdict();
        let text = "🦀".repeat(limit / 2);
        *candidate.pointer_mut(field).unwrap() = json!(text);
        assert!(
            validate_comparison_verdict(&manifest(), &candidate),
            "{field}"
        );
        for invalid in [json!(text.clone() + "!"), json!(" \t "), Value::Null] {
            *candidate.pointer_mut(field).unwrap() = invalid;
            assert!(
                !validate_comparison_verdict(&manifest(), &candidate),
                "{field}"
            );
        }
    }
}

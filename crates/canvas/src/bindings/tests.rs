use super::affected;
use super::normalize;
use super::resolve;
use super::validate_aliases;

#[test]
fn removal_reaches_indirect_aliases_across_inactive_modes_once() {
    let graph = [0, 0, 2, 1, -2, 0, 0, 2, -3, -3, 1, 0, 1, 2, 1, 0, 1, 3];
    assert_eq!(affected(&graph, &[2, 2]).unwrap(), [2, 1, 0]);
    assert!(affected(&graph, &[4]).is_err());
    assert!(affected(&[0, 0, 1, -2], &[0]).is_err());
}

#[test]
fn aliases_follow_the_target_collection_with_local_overrides_and_fallback() {
    let graph = [0, 0, 1, -2, 1, 1, 2, 1, 2, 1, 0, 2, 0, -1];
    validate_aliases(&graph).unwrap();
    assert_eq!(resolve(&graph, &[0, -1], &[0; 3]).unwrap(), [2, 2, 0]);
    assert_eq!(resolve(&graph, &[0, 1], &[0, 3, 0]).unwrap(), [3, 3, 3]);
    assert_eq!(resolve(&graph, &[0, 0], &[0, -1, 0]).unwrap(), [-1, -1, 0]);
    assert_eq!(normalize("fontWeight", 1200.), 1000.);
    assert_eq!(normalize("letterSpacing", -2.), -2.);
    assert_eq!(normalize("opacity", -2.), 0.);
}

#[test]
fn cycles_in_inactive_modes_are_invalid_even_if_the_default_resolves() {
    let graph = [0, 0, 2, 1, -2, 0, 0, 2, -1, 2];
    assert!(validate_aliases(&graph).is_err());
    assert_eq!(resolve(&graph, &[0], &[0; 2]).unwrap(), [1, 1]);
    assert!(validate_aliases(&[0, 0, 1, -2]).is_err());
    assert!(resolve(&[0, 0, 2, 1], &[0], &[0]).is_err());
}

#[test]
fn long_alias_chains_do_not_use_the_call_stack() {
    let mut graph = Vec::new();
    for i in 1..20000 {
        graph.extend([0, 0, 1, -i - 1]);
    }
    graph.extend([0, 0, 1, 42]);
    validate_aliases(&graph).unwrap();
    assert_eq!(
        resolve(&graph, &[0], &vec![0; 20000]).unwrap(),
        vec![42; 20000]
    );
}

#[test]
fn projection_keeps_fill_allocations_and_run_pins_when_modes_change() {
    use serde_json::json;
    let mut input = json!({"kind":"text","compare":true,"limits":{"maxWidth":80},"bindings":{"minWidth":[100,40],"width":[200,200]},
        "styles":[{"kind":"text","expected":"text","run":0,"overrides":["fontWeight"],"fields":["fontWeight","lineHeight"],
            "bindings":{"fontWeight":[400,500],"lineHeight":[-1,1]}}]});
    let output = super::project(&input);
    assert_eq!(output["set"], json!({"minWidth":100.0,"maxWidth":100.0}));
    assert_eq!(output["styles"][0]["copy"], json!(["lineHeight"]));
    assert_eq!(output["styles"][0]["set"], json!({"lineHeight":0.001}));
    input["styles"] = json!([]);
    input["bindings"]["minWidth"] = json!([40, 40]);
    assert_eq!(super::project(&input), serde_json::Value::Null);
}

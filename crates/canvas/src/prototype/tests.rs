use serde_json::json;

use super::*;

#[test]
fn precedence_types_and_lazy_reads() {
    let id = "00000000-0000-4000-8000-000000000000";
    let vars = [json!([id, "count"])];
    let read = |text: &str| {
        parse(
            &text
                .split_whitespace()
                .map(str::to_owned)
                .collect::<Vec<_>>(),
            &vars,
        )
        .unwrap()
    };
    let calc = |text: &str| evaluate(&read(text), &mut |_| Some(json!(3)));
    assert_eq!(calc("count + 2 * 4").unwrap().as_f64(), Some(11.));
    assert_eq!(calc("( count + 2 ) * 4").unwrap().as_f64(), Some(20.));
    assert_eq!(
        calc("count >= 3 and not ( count == 4 ) or false"),
        Some(json!(true))
    );
    assert_eq!(calc(r#""Items:" + count + "!""#), Some(json!("Items:3!")));
    assert_eq!(calc("- count / 2"), Some(json!(-1.5)));
    assert_eq!(calc("1e308 * 1e308"), None);
    assert_eq!(evaluate(&read("count > 2"), &mut |_| None), None);
    let root = read("false and count + 2 * 3 > 4");
    assert_eq!(infer(&root, &json!({id:"number"})), Some("boolean"));
    assert_eq!(infer(&root, &json!({id:"boolean"})), None);
    assert_eq!(evaluate(&root, &mut |_| panic!()), Some(json!(false)));
    assert_eq!(evaluate(&read("count / 0"), &mut |_| Some(json!(2))), None);
    assert_eq!(
        evaluate(&read("\"sum\" + 1e-7"), &mut |_| None),
        Some(json!("sum1e-7"))
    );
    assert!(!valid(&json!({"kind":"literal","value":1,"extra":true})));
}

#[test]
fn navigation_rejects_duplicates_and_replaces_only_the_top() {
    let frames = ["home".into(), "detail".into()];
    assert_eq!(
        navigation("overlay", &frames, Some("detail"), true, false),
        None
    );
    assert_eq!(
        navigation("swap", &frames, Some("cart"), true, false),
        Some("swap")
    );
    assert_eq!(
        navigation("swap", &frames[..1], Some("cart"), true, false),
        Some("replace")
    );
    assert_eq!(
        navigation("navigate", &frames[..1], Some("home"), false, true),
        Some("reset")
    );
}

#[test]
fn resume_rechecks_conditions_after_effects_and_continues_after_failure() {
    use std::cell::Cell;
    struct Host(Cell<bool>);
    impl Environment for Host {
        fn read(&self, _: &str) -> Option<Value> {
            Some(Value::Bool(self.0.get()))
        }
        fn variable_type(&self, _: &str) -> Option<String> {
            Some("color".into())
        }
        fn has_mode(&self, _: &str, mode: &str) -> bool {
            mode == "dark"
        }
    }
    let host = Host(Cell::new(false));
    let mut steps = Actions::new(vec![
        json!({"action":"setMode", "collectionId":"palette", "modeId":"dark"}),
        json!({"action":"conditional","branches":[
            {"condition":{"kind":"variable","id":"00000000-0000-4000-8000-000000000000"}, "actions":[
                {"action":"setVariable","variableId":"color","value":{"kind":"literal","value":"red"}},
                {"action":"setVariable","variableId":"color","value":{"kind":"literal","value":"#ff0000"}}
            ]},
            {"actions":[{"action":"back"}]}
        ]}),
        json!({"action":"close"}),
    ]);
    assert_eq!(steps.resume(&host).unwrap()["write"], "dark");
    host.0.set(true);
    assert_eq!(steps.resume(&host).unwrap()["failed"], true);
    assert_eq!(steps.resume(&host).unwrap()["write"], "#ff0000");
    assert_eq!(steps.resume(&host).unwrap()["action"]["action"], "close");
    assert!(steps.resume(&host).is_none());
}

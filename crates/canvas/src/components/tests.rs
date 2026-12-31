use super::Layer;
use super::Operation;
use super::Patch;
use super::Projection;
use super::link_checks;
use super::project;

struct Graph(Vec<Layer>);

impl Projection for Graph {
    type Failure = &'static str;

    fn read(&self, slot: u32) -> Result<Layer, Self::Failure> {
        self.0.get(slot as usize).cloned().ok_or("unknown")
    }
    fn find(&self, id: &str) -> Option<u32> {
        self.0
            .iter()
            .position(|node| node.id == id)
            .map(|slot| slot as u32)
    }
    fn apply(&self, _: u32, _: Patch) -> Result<u32, Self::Failure> {
        Err("unexpected write")
    }
    fn equal(&self, _: u32, _: u32, _: &str) -> bool {
        unreachable!()
    }
    fn changes(&self, _: u32, _: u32) -> Vec<String> {
        unreachable!()
    }
    fn cycle(&self) -> Self::Failure {
        "cycle"
    }
}

#[test]
fn component_swaps_check_reachability_and_pushes_reject_indirect_cycles() {
    let mut graph = Graph(
        serde_json::from_str(
            r#"[
        {"id":"button","kind":"frame","main":true,"children":[1,2]},
        {"id":"a","kind":"frame","main":false,"instance":"icon"},
        {"id":"b","kind":"frame","main":false,"instance":"icon"},
        {"id":"icon","kind":"frame","main":true,"children":[4]},
        {"id":"nested","kind":"frame","main":false,"instance":"missing"}
    ]"#,
        )
        .unwrap(),
    );
    let check = |graph: &Graph, forbidden| {
        link_checks(graph, &[0, 3, 1, 2], forbidden)
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
    };
    assert_eq!(check(&graph, None), [true; 4]);
    assert_eq!(check(&graph, Some("nested")), [false; 4]);
    assert_eq!(check(&graph, Some("a")), [false, true, false, true]);
    graph.0[4].instance = Some("button".into());
    assert_eq!(check(&graph, None), [false; 4]);
    let resolve = Operation::Resolve {
        styles: Default::default(),
    };
    assert_eq!(project(&graph, &[0], resolve), Err("cycle"));
}

#[test]
fn variants_require_distinct_complete_keys_and_resolve_ties_in_order() {
    let mut input = serde_json::json!({
        "set":{"kind":"set","properties":["Size","State"]},
        "mains":[{"kind":"main","variant":{"Size":"L","State":"On"}},
                 {"kind":"main","variant":{"State":"On","Size":"L"}}]
    });
    assert!(!super::valid_variants(&input));
    input["mains"][1]["variant"]["Size"] = "S".into();
    assert!(super::valid_variants(&input));
    input["mains"][1]["variant"]
        .as_object_mut()
        .unwrap()
        .remove("Size");
    assert!(!super::valid_variants(&input));
    let mut query = serde_json::json!({"current":{"Size":"M","State":"Off"},
        "property":"State", "value":"On", "variants":[{"State":"On","Size":"L"},{"State":"On","Size":"S"}]});
    assert_eq!(super::match_variant(&query), Some(0));
    query["current"]["Size"] = "S".into();
    assert_eq!(super::match_variant(&query), Some(1));
}

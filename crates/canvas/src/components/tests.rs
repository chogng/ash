use super::Layer;
use super::Operation;
use super::Patch;
use super::Projection;
use super::can_link;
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
    assert_eq!(can_link(&graph, &[0], None), Ok(true));
    assert_eq!(can_link(&graph, &[0], Some("nested")), Ok(false));
    assert_eq!(can_link(&graph, &[3], Some("a")), Ok(true));
    graph.0[4].instance = Some("button".into());
    assert_eq!(can_link(&graph, &[0], None), Ok(false));
    let resolve = Operation::Resolve {
        styles: Default::default(),
    };
    assert_eq!(project(&graph, &[0], resolve), Err("cycle"));
}

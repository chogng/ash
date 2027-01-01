use serde_json::Value;
use serde_json::json;

use super::Store;
use super::plan_tools;
use crate::Error;
use crate::scene::FrameTree;

const FIXTURE: &str = include_str!("../../tests/fixtures/rotated-frame.json");
const DOC: &str = "11223344-1234-4888-9555-123456789014";
const ART: &str = "11223344-1234-4888-9555-123456789015";
const FRAME: &str = "11223344-1234-4888-9555-123456789013";
const ITEM: &str = "11223344-1234-4888-9555-123456789012";

#[test]
fn native_and_browser_reopen_the_same_projection_and_reject_partial_batches() {
    let file: Value = serde_json::from_str(FIXTURE).unwrap();
    let mut store = Store::open_manifest(file.clone(), ()).unwrap();
    let base = store.version();
    assert_eq!(store.serialized(), FIXTURE);
    let update = json!({"type":"update","id":ITEM,"fields":{"y":18}});
    let resolve = |edits: Value| {
        store.resolve_tools(
            &base,
            "design",
            &edits.to_string(),
            "{}",
            None,
            &mut |_, _, _, _| unreachable!(),
        )
    };
    let error = resolve(json!([update,{"type":"remove","id":"missing"}])).unwrap_err();
    assert!(error.to_string().starts_with("edit[1]."));
    assert_eq!(store.serialized(), FIXTURE);
    let candidate = resolve(json!([update])).unwrap();
    let change = store.prepare_manifest(&base, candidate, ()).unwrap();
    assert!(store.commit(change, None).unwrap());
    let expected = FIXTURE.replace("\"y\": 30", "\"y\": 18");
    assert_eq!(store.serialized(), expected);
    let body = store.checkpoint().binary_document().unwrap();
    let archived = super::Archive::read(&body, false).unwrap().checkpoint;
    let reopened = Store::open_manifest(archived.manifest(), ()).unwrap();
    assert_eq!(reopened.serialized(), expected);
    assert_ne!(reopened.version(), store.version());
    assert!(store.undo(&store.version()).unwrap());
    assert_eq!(store.serialized(), FIXTURE);
    for children in [json!([FRAME]), json!([ITEM, ITEM]), json!([])] {
        let mut broken = file.clone();
        broken["artifacts"][ART]["objects"][FRAME]["children"] = children;
        assert!(Store::open_manifest(broken, ()).is_err());
    }
}

#[test]
fn native_tool_changes_resize_their_frame_and_keep_the_text_measurement_in_one_undo() {
    let mut file: Value = serde_json::from_str(FIXTURE).unwrap();
    let shapes = &mut file["artifacts"][ART]["objects"];
    shapes[FRAME]["autoLayout"] = json!({"direction":"horizontal","gap":4,"padding":{"left":2,"right":2,"top":3,"bottom":3},"align":"start","justify":"start","width":"hug","height":"hug"});
    shapes[ITEM]["kind"] = json!("text");
    shapes[ITEM]["textAutoResize"] = json!("width");
    shapes[ITEM]["text"] = json!("Before");
    shapes[ITEM]["fontSize"] = json!(12);
    let mut editor = Store::open_manifest(file.clone(), ()).unwrap();
    let start = editor.version();
    let mut literal = file["artifacts"][ART]["objects"][ITEM].clone();
    literal["text"] = json!("After");
    literal["textRuns"] = json!([]);
    let proposal = editor
        .prepare_layers(&start, &json!([literal]).to_string(), ())
        .unwrap();
    let mut calls = 0;
    let resolved = editor
        .resolve_editor(&proposal, &mut |layer, _, _, _| {
            calls += 1;
            assert_eq!(layer["text"], "After");
            Ok([63., 18.])
        })
        .unwrap()
        .unwrap();
    assert_eq!(calls, 1);
    let changes: Vec<Value> = serde_json::from_str(resolved.input()).unwrap();
    assert_eq!(changes.len(), 2);
    assert_eq!(changes[0]["id"], FRAME);
    assert_eq!(changes[1]["id"], ITEM);
    assert_eq!(editor.version(), start);
    assert!(editor.commit(resolved.prepare(()), None).unwrap());
    assert!(matches!(
        editor.resolve_editor(&proposal, &mut |_, _, _, _| unreachable!()),
        Err(Error::StaleVersion)
    ));

    let mut store = Store::open_manifest(file, ()).unwrap();
    let before = store.serialized();
    let base = store.version();
    let edits = json!([{"type":"update","id":ITEM,"fields":{"text":"After"}}]);
    let next = store
        .resolve_tools(
            &base,
            "design",
            &edits.to_string(),
            "{}",
            None,
            &mut |s, _, _, _| {
                assert_eq!(s["text"], "After");
                Ok([63., 18.])
            },
        )
        .unwrap();
    let shapes = &next["artifacts"][ART]["objects"];
    assert_eq!(shapes[FRAME]["width"].as_f64(), Some(67.));
    assert_eq!(shapes[FRAME]["height"].as_f64(), Some(24.));
    assert_eq!(shapes[ITEM]["x"].as_f64(), Some(2.));
    let change = store.prepare_manifest(&base, next, ()).unwrap();
    assert!(store.commit(change, None).unwrap());
    assert_eq!(store.serialized(), editor.serialized());
    assert!(editor.undo(&editor.version()).unwrap());
    assert!(store.undo(&store.version()).unwrap());
    assert_eq!(editor.serialized(), before);
    assert_eq!(store.serialized(), before);
    assert!(editor.redo(&editor.version()).unwrap());
    assert!(store.redo(&store.version()).unwrap());
    assert_eq!(editor.serialized(), store.serialized());
}

fn projection(y: i32) -> Value {
    json!({"schemaVersion":2,"documentId":DOC,"artifactId":ART,"createdAt":100,
        "mode":"design","assets":[],
        "shapes":[{"id":FRAME,"x":0,"y":0,"width":240,"height":180,"rotation":90,"fill":"#ffffff","kind":"frame","clip":true,
        "children":[{"id":ITEM,"x":20,"y":y,"width":12,"height":12,"rotation":0,"fill":"#000000","kind":"rectangle"}]}]})
}

#[test]
fn position_delta_matches_full_transaction_in_order_across_modes() {
    const SIBLING: &str = "11223344-1234-4888-9555-123456789016";
    for kind in ["design", "slides", "motion", "whiteboard"] {
        let mut input = projection(30);
        input["mode"] = json!(kind);
        let children = input["shapes"][0]["children"].as_array_mut().unwrap();
        let mut sibling = children[0].clone();
        sibling["id"] = json!(SIBLING);
        children.push(sibling);
        let input = input.to_string();
        let mut live = Store::open(&input, ()).unwrap();
        let mut native = Store::open(&input, ()).unwrap();
        let initial = live.serialized();
        let base = live.version();
        let edits = json!([
            {"type":"update","id":SIBLING,"fields":{"x":2,"text":null}},
            {"type":"update","id":ITEM,"fields":{"y":-12.5}},
            {"type":"update","id":SIBLING,"fields":{"y":9}}
        ])
        .to_string();
        let changes = live
            .position_changes(&base, kind, &edits, "{}")
            .unwrap()
            .unwrap();
        assert_eq!(changes[0]["id"], ITEM);
        assert_eq!(changes[1]["id"], SIBLING);
        assert_eq!(changes.as_array().unwrap().len(), 2);
        let delta = live
            .prepare_layers(&base, &changes.to_string(), ())
            .unwrap();
        let full = native
            .resolve_tools(
                &native.version(),
                kind,
                &edits,
                "{}",
                None,
                &mut |_, _, _, _| unreachable!(),
            )
            .unwrap();
        let full = native
            .prepare_manifest(&native.version(), full, ())
            .unwrap();
        assert!(live.commit(delta, None).unwrap());
        assert!(native.commit(full, None).unwrap());
        assert_eq!(live.serialized(), native.serialized());
        assert!(matches!(
            live.position_changes(&base, kind, &edits, "{}"),
            Err(Error::StaleVersion)
        ));
        live.undo(&live.version()).unwrap();
        assert_eq!(live.serialized(), initial);
        live.redo(&live.version()).unwrap();
        assert_eq!(live.serialized(), native.serialized());
    }
}

#[test]
fn position_delta_checks_ancestors_and_declines_dependency_changes() {
    let edits = json!([{"type":"update","id":ITEM,"fields":{"y":-1}}]).to_string();
    let mut input = projection(30);
    input["shapes"][0]["locked"] = json!(true);
    let locked = Store::open(&input.to_string(), ()).unwrap();
    let error = locked
        .position_changes(&locked.version(), "design", &edits, "{}")
        .unwrap_err();
    assert_eq!(error.to_string(), "edit[0].lockedLayer");
    let source = Store::open(&projection(30).to_string(), ()).unwrap();
    assert!(
        source
            .position_changes(&source.version(), "slides", &edits, "{}")
            .is_err()
    );
    for fields in [
        json!({"x":1,"width":10}),
        json!({"text":"abc"}),
        json!({"fill":"#cccccc"}),
    ] {
        let mixed = json!([{"type":"update","id":ITEM,"fields":fields}]).to_string();
        assert!(
            source
                .position_changes(&source.version(), "design", &mixed, "{}")
                .unwrap()
                .is_none()
        );
    }
    input["shapes"][0]["locked"] = json!(false);
    input["shapes"][0]["autoLayout"] = json!({
        "direction":"horizontal","gap":0,"align":"start","justify":"start",
        "width":"fixed","height":"fixed","padding":{"left":0,"top":0,"right":0,"bottom":0}
    });
    let flow = Store::open(&input.to_string(), ()).unwrap();
    assert!(
        flow.position_changes(&flow.version(), "design", &edits, "{}")
            .unwrap()
            .is_none()
    );
}

fn edit(store: &mut Store<i32>, y: i32, group: Option<&str>) -> bool {
    let prepared = store
        .prepare(&store.version(), &projection(y).to_string(), y)
        .unwrap();
    store.commit(prepared, group.map(String::from)).unwrap()
}

#[test]
fn one_commit_boundary_groups_gestures_and_rejects_late_and_foreign_writes() {
    let initial = projection(30).to_string();
    let mut editor = Store::open(&initial, 30).unwrap();
    assert_eq!(editor.serialized(), FIXTURE);
    let other = Store::open(&initial, 30).unwrap();
    let base = editor.version();
    let foreign = other
        .prepare(&other.version(), &projection(12).to_string(), 12)
        .unwrap();
    assert_eq!(editor.commit(foreign, None), Err(Error::StaleVersion));
    let stale = editor
        .prepare(&base, &projection(10).to_string(), 10)
        .unwrap();
    assert!(edit(&mut editor, 25, Some("drag")));
    assert!(edit(&mut editor, 18, Some("drag")));
    let planned = plan_tools(
        "design",
        FIXTURE,
        &json!([{"type":"update","id":ITEM,"fields":{"x":null,"y":18}}]).to_string(),
        "{}",
    )
    .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&editor.serialized()).unwrap()["artifacts"][ART]["objects"]
            [ITEM]["y"]
            .as_f64(),
        serde_json::from_str::<Value>(&planned).unwrap()["artifacts"][ART]["objects"][ITEM]["y"]
            .as_f64()
    );
    assert!(edit(&mut editor, 12, None));
    editor.undo(&editor.version()).unwrap();
    assert_eq!(editor.projection(0), Some(&18));
    editor.undo(&editor.version()).unwrap();
    assert_eq!(editor.serialized(), FIXTURE);
    assert!(!editor.can_undo());
    assert_eq!(editor.commit(stale, None), Err(Error::StaleVersion));
    let restored = editor.version();
    assert!(!edit(&mut editor, 30, None));
    assert_eq!(editor.version(), restored);
    editor.redo(&restored).unwrap();
    assert_eq!(editor.projection(0), Some(&18));
    editor.replace(&editor.version(), &initial, 30).unwrap();
    assert!(!editor.can_undo() && !editor.can_redo());
    assert_ne!(editor.version(), base);
}

#[test]
fn saved_roots_match_persisted_bytes_across_edits_and_replacements() {
    let mut store = Store::open(&projection(30).to_string(), 30).unwrap();
    let saved = store.checkpoint();
    assert!(store.matches(&saved));
    edit(&mut store, 31, Some("drag"));
    let during = store.checkpoint();
    edit(&mut store, 32, Some("drag"));
    assert!(!store.matches(&during));
    assert!(!store.matches(&saved));
    store.undo(&store.version()).unwrap();
    assert!(store.matches(&saved));
    store.redo(&store.version()).unwrap();
    assert!(!store.matches(&saved));
    edit(&mut store, 31, None);
    assert!(store.matches(&during));
    edit(&mut store, 30, None);
    assert!(store.matches(&saved));

    let mut data = projection(30);
    let leaf = &mut data["shapes"][0]["children"][0];
    leaf["extra"] = json!({"one":1,"two":2});
    store
        .replace(&store.version(), &data.to_string(), 30)
        .unwrap();
    let ordered = store.checkpoint();
    let bytes = store.serialized();
    data["shapes"][0]["children"][0]["extra"] = json!({"two":2,"one":1});
    store
        .replace(&store.version(), &data.to_string(), 30)
        .unwrap();
    assert_ne!(store.serialized(), bytes);
    assert!(!store.matches(&ordered));
}

#[test]
fn invalid_ownership_and_incomplete_maintenance_leave_every_root_untouched() {
    let mut store = Store::open(&projection(30).to_string(), 30).unwrap();
    edit(&mut store, 18, None);
    let base = store.version();
    let mut duplicate = projection(12);
    let child = duplicate["shapes"][0]["children"][0].clone();
    duplicate["shapes"].as_array_mut().unwrap().push(child);
    assert!(matches!(
        store.prepare(&base, &duplicate.to_string(), 12),
        Err(Error::InvalidOwnership)
    ));
    let new_id = "11223344-1234-4888-9555-123456789011";
    let renamed = |y| {
        let mut doc = projection(y);
        doc["documentId"] = json!(new_id);
        doc.to_string()
    };
    assert_eq!(
        store.rewrite(&base, Some(new_id.into()), vec![(0, renamed(18), 18)]),
        Err(Error::InvalidDocument)
    );
    assert_eq!(store.version(), base);
    store
        .rewrite(
            &base,
            Some(new_id.into()),
            vec![(0, renamed(18), 18), (1, renamed(30), 30)],
        )
        .unwrap();
    assert_eq!(store.undo(&base), Err(Error::StaleVersion));
    store.undo(&store.version()).unwrap();
    assert_eq!(store.serialized(), FIXTURE.replace(DOC, new_id));
}

#[test]
fn a_failed_late_operation_does_not_publish_earlier_tool_updates() {
    let store = Store::open(&projection(30).to_string(), 30).unwrap();
    let batch = json!([
        {"type":"update","id":ITEM,"fields":{"width":75}},
        {"type":"remove","id":FRAME},
        {"type":"motion","id":ITEM,"duration":400}
    ]);
    let failure = plan_tools("slides", &store.serialized(), &batch.to_string(), "{}").unwrap_err();
    assert_eq!(failure.index, 2);
    assert!(!store.can_undo());
    assert_eq!(store.serialized(), FIXTURE);
}

#[test]
fn full_codec_keeps_rich_fields_but_omits_derived_network_geometry() {
    let mut doc = projection(30);
    doc["resources"] = json!({"libraries":[{"id":DOC,"enabled":true,"document":projection(18)}]});
    let item = &mut doc["shapes"][0]["children"][0];
    item["kind"] = json!("path");
    item["closed"] = json!(true);
    item["nodes"] = json!([]);
    item["network"] = json!({"vertices":[],"edges":[]});
    item["opacity"] = json!(1e-7);
    let store = Store::open(&doc.to_string(), ()).unwrap();
    let serialized = store.serialized();
    assert!(serialized.contains("1e-7"));
    let saved: Value = serde_json::from_str(&serialized).unwrap();
    let persisted = &saved["artifacts"][ART]["objects"][ITEM];
    assert!(persisted.get("nodes").is_none() && persisted.get("closed").is_none());
    assert_eq!(
        persisted["network"],
        doc["shapes"][0]["children"][0]["network"]
    );
    let library = &saved["resources"]["libraries"][0]["document"];
    assert_eq!(library["artifacts"][ART]["objects"][ITEM]["y"], 18);
}

#[test]
fn live_tool_planning_checks_the_base_and_keeps_timeline_changes_private() {
    let mut editor = Store::open(&projection(30).to_string(), 30).unwrap();
    let old = editor.version();
    edit(&mut editor, 20, None);
    let base = editor.version();
    let scene = json!({"type":"scene","id":FRAME,"duration":1200,"caption":"Intro","position":1});
    let batch = json!([scene,{"type":"scene","id":FRAME,"duration":600}]).to_string();
    assert_eq!(
        editor.plan_tools(&old, "motion", &batch, "{}", None),
        Err(Error::StaleVersion)
    );
    let planned = editor
        .plan_tools(&base, "motion", &batch, "{}", None)
        .unwrap();
    let next: Value = serde_json::from_str(&planned).unwrap();
    let objects = &next["artifacts"][ART]["objects"];
    assert_eq!(objects[ITEM]["y"], 20);
    assert_eq!(
        objects[FRAME]["scene"],
        json!({"duration":600,"sourceDuration":1200,"caption":"Intro"})
    );
    let bad =
        json!([scene,{"type":"slideExit","id":ITEM,"action":"add","effect":"fade"}]).to_string();
    assert!(matches!(
        editor.plan_tools(&base, "motion", &bad, "{}", None),
        Err(Error::Tool(super::ToolError {
            index: 1,
            reason: "slideExitAdd"
        }))
    ));
    assert_eq!(editor.version(), base);
    assert!(!editor.serialized().contains("scene"));
    editor.undo(&base).unwrap();
    assert_eq!(editor.serialized(), FIXTURE);
}

#[test]
fn replacing_whole_text_inherits_style_without_extending_a_link() {
    let run =
        json!({"start":0,"end":2,"style":{"textLink":"https://example.com","fontWeight":700}});
    let next = super::replace_text_runs("Hi", "Hi!", std::slice::from_ref(&run)).unwrap();
    assert_eq!(
        next,
        vec![run, json!({"start":2,"end":3,"style":{"fontWeight":700}})]
    );
    let next = super::replace_text_runs("Hi!", "Hey!", &next).unwrap();
    assert_eq!(next[0]["end"], 3);
    assert_eq!(next[1]["start"], 3);
    assert_eq!(next[1]["end"], 4);
}

#[test]
fn layer_updates_match_full_writes_and_cannot_change_ownership() {
    let mut store = Store::open(&projection(30).to_string(), 30).unwrap();
    let base = store.version();
    let mut frame = projection(30)["shapes"][0].clone();
    let replacement = projection(18)["shapes"][0]["children"][0].clone();
    for bad in [
        json!([frame]),
        json!([replacement, replacement]),
        json!([{"id":ITEM,"kind":"frame"}]),
    ] {
        assert!(matches!(
            store.prepare_layers(&base, &bad.to_string(), 18),
            Err(Error::InvalidOwnership)
        ));
    }
    frame.as_object_mut().unwrap().shift_remove("children");
    let valid = json!([frame, replacement]).to_string();
    let prepared = store.prepare_layers(&base, &valid, 18).unwrap();
    store.commit(prepared, None).unwrap();
    assert_eq!(
        store.serialized(),
        Store::open(&projection(18).to_string(), 18)
            .unwrap()
            .serialized()
    );
    store.undo(&store.version()).unwrap();
    assert_eq!(store.serialized(), FIXTURE);
}

#[test]
fn undo_restores_exact_v2_bytes_for_nested_values_and_escaped_strings() {
    let mut input = projection(30);
    let mut nested = json!([{}, [], {"label": "a\tb\n\"\\🍂", "empty": []}, null, false]);
    for _ in 0..24 {
        nested = json!({"rows": [nested], "next": {}});
    }
    input["resources"] = json!({"metadata": nested, "libraries": []});
    let mut store = Store::open(&input.to_string(), 30).unwrap();
    let mut expected = Vec::new();
    let mut reference = serde_json::Serializer::with_formatter(
        &mut expected,
        serde_json::ser::PrettyFormatter::with_indent(b"\t"),
    );
    serde::Serialize::serialize(&store.current.root.manifest(), &mut reference).unwrap();
    expected.push(b'\n');

    assert!(edit(&mut store, 18, None));
    let moved = store.serialized();
    assert!(store.undo(&store.version()).unwrap());
    assert_eq!(store.serialized().as_bytes(), expected);
    assert!(store.redo(&store.version()).unwrap());
    assert_eq!(store.serialized(), moved);
}

#[test]
fn manifest_numbers_use_javascript_exponent_boundaries() {
    let mut input = projection(30);
    let child = &mut input["shapes"][0]["children"][0];
    child["x"] = json!(-0.0);
    child["y"] = json!(0.000001);
    child["rotation"] = json!(1e-7);
    input["resources"] = json!({"values": [-0.0, 1e-7, 1e-6, 1e20, 1e21]});
    let store = Store::open(&input.to_string(), ()).unwrap();
    let bytes = store.serialized();
    assert!(bytes.contains(r#""y": 0.000001"#));
    assert!(bytes.contains(r#""rotation": 1e-7"#));
    assert!(!bytes.contains(r#""x": -0"#));
    assert!(bytes.contains(
        "\n\t\t\t0,\n\t\t\t1e-7,\n\t\t\t0.000001,\n\t\t\t100000000000000000000,\n\t\t\t1e+21\n"
    ));
    input["shapes"][0]["children"][0]["x"] = json!(9_007_199_254_740_993_u64);
    let native = Store::open(&input.to_string(), ()).unwrap();
    assert!(native.serialized().contains(r#""x": 9007199254740993"#));
}

#[test]
fn fresh_primitive_field_order_is_independent_of_the_host() {
    let mut input = projection(30);
    let frame = &mut input["shapes"][0];
    let child = &mut frame["children"][0];
    let id = child.as_object_mut().unwrap().shift_remove("id").unwrap();
    child["id"] = id;
    let x = frame.as_object_mut().unwrap().shift_remove("x").unwrap();
    frame["x"] = x;
    let store = Store::open(&input.to_string(), ()).unwrap();
    assert_eq!(store.serialized(), FIXTURE);
}

#[test]
fn prototype_batches_resolve_forward_links_and_preserve_other_rules() {
    let cart = "dc5962b9-6d7a-4b65-af9c-6dd62810c001";
    let click = "dc5962b9-6d7a-4b65-af9c-6dd62810c002";
    let key = "dc5962b9-6d7a-4b65-af9c-6dd62810c003";
    let edits = json!([
        {"type":"artboard","id":FRAME,"name":"Shop","flow":"Buy"},
        {"type":"interaction","id":ITEM,"rule":click,"trigger":"click","action":"overlay","destination":cart,"transition":"dissolve","duration":180},
        {"type":"interaction","id":ITEM,"rule":key,"trigger":"key","key":"Enter","action":"navigate","destination":cart},
        {"type":"add","id":cart,"parent":null,"shape":{"kind":"frame","fill":"#ffffff","bounds":{"x":320,"y":0,"width":240,"height":180},"clip":true}},
        {"type":"artboard","id":cart,"name":"Cart","flow":null}
    ]).to_string();
    let source = Store::open(&projection(30).to_string(), ()).unwrap();
    let plan = plan_tools("design", FIXTURE, &edits, "{}").unwrap();
    assert_eq!(
        source
            .plan_tools(&source.version(), "design", &edits, "{}", None)
            .unwrap(),
        plan
    );
    let objects = |content: &str| {
        serde_json::from_str::<Value>(content).unwrap()["artifacts"][ART]["objects"].take()
    };
    let initial = objects(&plan);
    assert_eq!(initial[FRAME]["flowStart"], "Buy");
    assert_eq!(initial[cart]["name"], "Cart");
    assert_eq!(
        initial[ITEM]["interactions"][0]["actions"][0],
        json!({
            "action":"overlay","destination":cart,
            "transition":{"type":"dissolve","duration":180,"easing":"easeOut","direction":"left"}
        })
    );
    let edit =
        |input: &str, ops: Value| plan_tools("design", input, &ops.to_string(), "{}").unwrap();
    let changed = edit(
        &plan,
        json!([
            {"type":"interaction","id":ITEM,"rule":click,"trigger":"click","action":"navigate","destination":cart},
            {"type":"artboard","id":FRAME,"flow":""}
        ]),
    );
    let layers = objects(&changed);
    assert!(layers[FRAME].get("flowStart").is_none());
    assert_eq!(layers[FRAME]["name"], "Shop");
    assert_eq!(
        layers[ITEM]["interactions"][0]["actions"][0]["action"],
        "navigate"
    );
    assert_eq!(
        initial[ITEM]["interactions"][1],
        layers[ITEM]["interactions"][1]
    );
    let removed = edit(
        &changed,
        json!([
            {"type":"removeInteraction","id":ITEM,"rule":click},
            {"type":"removeInteraction","id":ITEM,"rule":key}
        ]),
    );
    assert!(objects(&removed)[ITEM].get("interactions").is_none());
}

#[test]
fn prototype_rules_reject_unplayable_or_ambiguous_edits_without_writing() {
    let store = Store::open(&projection(30).to_string(), ()).unwrap();
    let base = store.version();
    let rule = json!({"type":"interaction","id":ITEM,"rule":DOC,"trigger":"click","action":"back"});
    for (kind, edit, reason) in [
        ("motion", rule.clone(), "designRequired"),
        ("slides", rule.clone(), "designRequired"),
        ("whiteboard", rule.clone(), "designRequired"),
        (
            "design",
            json!({"type":"artboard","id":ITEM,"name":"Child"}),
            "invalidArtboard",
        ),
        (
            "design",
            json!({"type":"interaction","id":ITEM,"rule":DOC,"trigger":"click","action":"navigate","destination":ART}),
            "invalidInteractionTarget",
        ),
        (
            "design",
            json!({"type":"interaction","id":ITEM,"rule":DOC,"trigger":"click","action":"overlay","destination":FRAME}),
            "invalidInteractionTarget",
        ),
        (
            "design",
            json!({"type":"interaction","id":ITEM,"rule":DOC,"trigger":"delay","delay":0,"action":"back"}),
            "invalidInteraction",
        ),
        (
            "design",
            json!({"type":"interaction","id":ITEM,"rule":DOC,"trigger":"key","action":"close"}),
            "invalidInteraction",
        ),
        (
            "design",
            json!({"type":"interaction","id":ITEM,"rule":DOC,"trigger":"click","action":"close","destination":FRAME}),
            "invalidInteractionTarget",
        ),
    ] {
        let edits = json!([{"type":"update","id":ITEM,"fields":{"y":42}},edit]).to_string();
        let failure = plan_tools(kind, FIXTURE, &edits, "{}").unwrap_err();
        assert_eq!((failure.index, failure.reason), (1, reason));
        assert!(store.plan_tools(&base, kind, &edits, "{}", None).is_err());
    }
    let duplicate = json!([rule, {"type":"interaction","id":ITEM,"rule":ART,"trigger":"click","action":"close"}]);
    assert_eq!(
        plan_tools("design", FIXTURE, &duplicate.to_string(), "{}")
            .unwrap_err()
            .reason,
        "duplicateTrigger"
    );
    let mut locked = serde_json::from_str::<Value>(FIXTURE).unwrap();
    locked["artifacts"][ART]["objects"][FRAME]["locked"] = json!(true);
    assert_eq!(
        plan_tools("design", &locked.to_string(), &duplicate.to_string(), "{}")
            .unwrap_err()
            .reason,
        "lockedLayer"
    );
    assert_eq!(store.version(), base);
    assert_eq!(store.serialized(), FIXTURE);
}

#[test]
fn sparse_tool_plans_match_full_edits_and_follow_the_lock_in_each_revision() {
    let mut store = Store::open(&projection(30).to_string(), ()).unwrap();
    let batch = json!([
        {"type":"update","id":ITEM,"fields":{"x":70}},
        {"type":"update","id":ITEM,"fields":{"y":11}}
    ])
    .to_string();
    let plan = |s: &Store<()>| s.plan_tools(&s.version(), "design", &batch, "{}", None);
    let full: Value =
        serde_json::from_str(&plan_tools("design", FIXTURE, &batch, "{}").unwrap()).unwrap();
    let sparse: Value = serde_json::from_str(&plan(&store).unwrap()).unwrap();
    assert_eq!(sparse, json!([full["artifacts"][ART]["objects"][ITEM]]));
    assert_eq!(store.serialized(), FIXTURE);
    assert!(!store.can_undo());

    let mut frame = projection(30)["shapes"][0].take();
    frame["children"] = Value::Null;
    frame["locked"] = json!(true);
    let base = store.version();
    let write = store
        .prepare_layers(&base, &json!([frame]).to_string(), ())
        .unwrap();
    assert!(store.commit(write, None).unwrap());
    assert!(!store.locked(FRAME, false));
    assert!(store.locked(ITEM, false));
    let locked = Err(Error::Tool(super::ToolError {
        index: 0,
        reason: "lockedLayer",
    }));
    assert_eq!(plan(&store), locked);
    assert_eq!(
        store.plan_tools(&base, "design", &batch, "{}", None),
        Err(Error::StaleVersion)
    );
    let add = json!([
        {"type":"add","id":DOC,"shape":{"kind":"rectangle","bounds":{"x":1,"y":1,"width":2,"height":2},"fill":"#000000"}},
        {"type":"add","id":ART,"parent":FRAME,"shape":{"kind":"rectangle","bounds":{"x":1,"y":1,"width":2,"height":2},"fill":"#000000"}}
    ]);
    assert_eq!(
        plan_tools("design", &store.serialized(), &add.to_string(), "{}"),
        Err(super::ToolError {
            index: 1,
            reason: "lockedLayer"
        })
    );
    store.undo(&store.version()).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&plan(&store).unwrap()).unwrap(),
        sparse
    );
    store.redo(&store.version()).unwrap();
    assert_eq!(plan(&store), locked);
}

#[test]
fn a_later_correction_cannot_mask_an_invalid_sparse_update() {
    let store = Store::open(&projection(30).to_string(), ()).unwrap();
    let edits = json!([
        {"type":"update","id":ITEM,"fields":{"x":400}},
        {"type":"update","id":ITEM,"fields":{"fill":"red"}},
        {"type":"update","id":ITEM,"fields":{"fill":"#ff0000"}}
    ])
    .to_string();
    let err = plan_tools("design", FIXTURE, &edits, "{}").unwrap_err();
    assert_eq!(err.index, 1);
    assert_eq!(
        store.plan_tools(&store.version(), "design", &edits, "{}", None),
        Err(Error::Tool(err))
    );
    assert!(!store.can_undo());
    assert_eq!(store.serialized(), FIXTURE);
}

#[test]
fn keyframes_keep_subpixel_precision_on_large_transforms() {
    let mut motion = json!({"keyframes":[{"x":0.25,"y":0.75,"rotation":1}]});
    super::translate_motion(&mut motion, [1e16, 1e16, 0.], [1e16 + 2., 1e16, 0.]).unwrap();
    assert_eq!(
        motion["keyframes"][0],
        json!({"x":2.25,"y":0.75,"rotation":1})
    );
}

#[test]
fn packed_replacement_matches_normal_writes_and_rejects_inconsistent_frames_atomically() {
    let mut store = Store::open(&projection(30).to_string(), 30).unwrap();
    let mut packed = projection(30);
    packed["shapes"][0]["children"][0] = json!(format!("{ITEM}#000000"));
    let rows = [
        [-1., 0., 0., 240., 180., 90., 0.],
        [0., 20., 30., 12., 12., 0., 0.],
    ];
    let frames = FrameTree::new(rows.as_flattened(), r#"["frame","rectangle"]"#).unwrap();
    store
        .replace_frames(&store.version(), &packed.to_string(), &frames, 30)
        .unwrap();
    assert_eq!(store.serialized(), FIXTURE);
    assert!(!edit(&mut store, 30, None));
    assert!(edit(&mut store, 31, None));
    let base = store.version();
    let saved = store.serialized();
    for (field, value) in [
        ("id", json!(ITEM)),
        ("width", json!(1)),
        ("children", json!([])),
        ("children", json!([format!("{ITEM}bad")])),
        ("children", json!(["short"])),
    ] {
        let mut invalid = packed.clone();
        invalid["shapes"][0][field] = value;
        assert!(
            store
                .replace_frames(&base, &invalid.to_string(), &frames, 0)
                .is_err()
        );
    }
    let mut wrong_parent = rows;
    wrong_parent[1][0] = -1.;
    let detached = FrameTree::new(wrong_parent.as_flattened(), r#"["frame","rectangle"]"#).unwrap();
    assert_eq!(
        store.replace_frames(&base, &packed.to_string(), &detached, 0),
        Err(Error::InvalidOwnership)
    );
    assert_eq!(store.version(), base);
    assert_eq!(store.serialized(), saved);
    assert!(store.undo(&base).unwrap());
    assert_eq!(store.serialized(), FIXTURE);
}

#[test]
fn shared_rich_layers_keep_exact_saved_bytes_across_reordering_and_history() {
    let mut input = projection(30);
    let mut label = input["shapes"][0]["children"][0].clone();
    label["kind"] = json!("text");
    label["text"] = json!("quoted \"value\"");
    label["fontSize"] = json!(16);
    let mut other = label.clone();
    other["id"] = json!("11223344-1234-4888-9555-123456789011");
    other["text"] = json!("other");
    input["shapes"][0]["children"] = json!([label, other]);
    let mut store = Store::open(&input.to_string(), ()).unwrap();
    let first = super::encode_projection(&input.to_string()).unwrap();
    assert_eq!(store.serialized(), first);
    let children = input["shapes"][0]["children"].as_array_mut().unwrap();
    children[0]["text"] = json!("updated");
    children.reverse();
    let change = store
        .prepare(&store.version(), &input.to_string(), ())
        .unwrap();
    store.commit(change, None).unwrap();
    let second = super::encode_projection(&input.to_string()).unwrap();
    assert_eq!(store.serialized(), second);
    store.undo(&store.version()).unwrap();
    assert_eq!(store.serialized(), first);
    store.redo(&store.version()).unwrap();
    assert_eq!(store.serialized(), second);
    store
        .replace(&store.version(), &projection(30).to_string(), ())
        .unwrap();
    assert_eq!(store.serialized(), FIXTURE);
}

#[test]
fn native_paths_use_the_reopened_browser_order_before_computing_revisions() {
    let mut file: Value = serde_json::from_str(FIXTURE).unwrap();
    let node = |n| json!({"x":n,"y":n,"incoming":{"x":n,"y":n},"outgoing":{"x":n,"y":n}});
    let nodes = json!([node(0), node(1)]);
    let record = &mut file["artifacts"][ART]["objects"][ITEM];
    *record = json!({"kind":"path","id":ITEM,"x":0,"y":10,"width":20,"height":30,
        "fill":"#102030","rotation":17,"nodes":nodes,"closed":false,"strokeWidth":2,
        "subpaths":[{"closed":false,"nodes":nodes}],"fillRule":"evenodd"});
    let initial = Store::open_manifest(file.clone(), ()).unwrap().serialized();
    file["artifacts"][ART]["objects"][ITEM] = json!({"id":ITEM,"x":0,"y":10,"width":20,"height":30,
        "rotation":17,"fill":"#102030","fillRule":"evenodd","subpaths":[{"nodes":nodes,"closed":false}],
        "kind":"path","nodes":nodes,"closed":false,"strokeWidth":2});
    let expected = Store::open_manifest(file, ()).unwrap().serialized();
    assert_eq!(initial, expected);
    assert!(initial.find("\"fillRule\"").unwrap() < initial.find("\"kind\": \"path\"").unwrap());
}

#[test]
fn packed_paths_preserve_handle_order_and_validate_before_publication() {
    let mut input = projection(30);
    let path = &mut input["shapes"][0]["children"][0];
    path["kind"] = json!("path");
    path["strokeWidth"] = json!(2);
    path["closed"] = json!(false);
    path["nodes"] = json!([
        {"x":0,"y":0,"incoming":{"x":-1,"y":1},"outgoing":{"x":0.25,"y":0.5}},
        {"x":1,"y":1,"incoming":{"x":0.75,"y":0.5},"outgoing":{"x":1,"y":2}}
    ]);
    path["subpaths"] = json!([{"nodes":path["nodes"],"closed":true,"fill":"#f0e0d0"}]);
    let expected = super::encode_projection(&input.to_string()).unwrap();
    let mut packed = input.clone();
    let path = &mut packed["shapes"][0]["children"][0];
    path["nodes"] = json!(2);
    path["subpaths"][0]["nodes"] = json!(2);
    let values = [0., 0., -1., 1., 0.25, 0.5, 1., 1., 0.75, 0.5, 1., 2.].repeat(2);
    let rows = [
        [-1., 0., 0., 240., 180., 90., 0.],
        [0., 20., 30., 12., 12., 0., 0.],
    ];
    let mut frames = FrameTree::new(rows.as_flattened(), r#"["frame","path"]"#).unwrap();
    let mut store = Store::open(&projection(30).to_string(), ()).unwrap();
    store
        .replace_geometry(
            &store.version(),
            &packed.to_string(),
            &mut frames,
            &values,
            (),
        )
        .unwrap();
    let base = store.version();
    assert_eq!(store.serialized(), expected);
    let edit = store.prepare(&base, &input.to_string(), ()).unwrap();
    assert!(!store.commit(edit, None).unwrap());
    let mut extra = values.clone();
    extra.push(0.);
    for bad in [&values[..23], &extra[..], &[f64::NAN; 24]] {
        assert!(
            store
                .replace_geometry(&base, &packed.to_string(), &mut frames, bad, ())
                .is_err()
        );
        assert_eq!(store.version(), base);
        assert_eq!(store.serialized(), expected);
        assert_eq!(frames.paths.len(), 1);
    }
    let saved = store.checkpoint();
    let bytes = saved.binary(0, 2, Some(DOC), &[]).unwrap();
    let reopened = super::Archive::read(&bytes, false).unwrap().checkpoint;
    assert_eq!(reopened.binary(0, 2, Some(DOC), &[]).unwrap(), bytes);
    assert_eq!(reopened.0.encode(None), expected);
    let rich = Store::open(&input.to_string(), ()).unwrap().checkpoint();
    let bounds = saved.tile_bounds(1, 2).unwrap();
    assert_eq!(bounds, rich.tile_bounds(1, 2).unwrap());
    assert_eq!(bounds, reopened.tile_bounds(1, 2).unwrap());
    // The unused end handles at -1 and 2 and the stroke expand both axes.
    assert!(bounds[2] - bounds[0] >= 62. && bounds[3] - bounds[1] >= 62.);
    assert!(saved.tile_bounds(1, 1).is_err());
    assert!(saved.tile_bounds(1, 3).is_err());
    let mut delta = input["shapes"][0]["children"][0].clone();
    delta["nodes"] = Value::Null;
    delta["subpaths"] = Value::Null;
    delta["y"] = json!(42);
    let mut invalid = delta.clone();
    invalid["subpaths"] = json!([]);
    assert!(
        store
            .prepare_layers(&base, &json!([invalid]).to_string(), ())
            .is_err()
    );
    let moved = store
        .prepare_layers(&base, &json!([delta]).to_string(), ())
        .unwrap();
    assert!(store.commit(moved, None).unwrap());
    assert_eq!(
        store.serialized(),
        expected.replace("\"y\": 30", "\"y\": 42")
    );
    assert!(!store.matches(&saved));
    store.undo(&store.version()).unwrap();
    assert!(store.matches(&saved));
    store
        .replace(&store.version(), &input.to_string(), ())
        .unwrap();
    assert_eq!(store.serialized(), expected);
    assert!(store.matches(&saved));
}

#[test]
fn reopening_a_checkpoint_is_a_new_session_with_independent_history() {
    let mut writer = Store::open(&projection(30).to_string(), 30).unwrap();
    let original = writer.checkpoint();
    let old = writer.version();
    edit(&mut writer, 40, Some("drag"));
    let pending = writer
        .prepare(&writer.version(), &projection(60).to_string(), 60)
        .unwrap();
    let mut frames = FrameTree::new(
        &[
            -1., 0., 0., 240., 180., 90., 0., 0., 20., 30., 12., 12., 0., 0.,
        ],
        r#"["frame","rectangle"]"#,
    )
    .unwrap();
    assert_eq!(
        writer.reopen(&old, &original, &mut frames, 30),
        Err(Error::StaleVersion)
    );
    assert!(writer.can_undo());
    writer
        .reopen(&writer.version(), &original, &mut frames, 30)
        .unwrap();
    assert_ne!(writer.version(), old);
    assert!(!writer.can_undo() && !writer.can_redo());
    assert!(writer.matches(&original));
    assert_eq!(writer.commit(pending, None), Err(Error::StaleVersion));
    assert_eq!(writer.serialized(), FIXTURE);
    edit(&mut writer, 50, None);
    writer.undo(&writer.version()).unwrap();
    assert!(writer.matches(&original));
}

#[test]
fn native_ranges_and_sparse_views_keep_the_original_file_intact() {
    let mut input = projection(30);
    let mut duplicate = input["shapes"][0]["children"][0].clone();
    duplicate["id"] = json!("11223344-1234-4888-9555-123456789011");
    input["shapes"][0]["children"]
        .as_array_mut()
        .unwrap()
        .push(duplicate);
    let mut store = Store::open(&input.to_string(), ()).unwrap();
    let saved = store.checkpoint();
    let mut bytes = saved.binary(0, 1, Some(DOC), &[]).unwrap();
    let a = saved.binary(1, 2, None, &[]).unwrap();
    let b = saved.binary(2, 3, None, &[]).unwrap();
    bytes.extend(&a);
    assert!(super::Archive::read(&bytes, false).is_err());
    let view = super::Archive::read(&bytes, true).unwrap();
    assert_eq!(view.checkpoint.0.encode(None), FIXTURE);
    let incoming = super::Archive::leaves(&b, &view.checkpoint).unwrap();
    let joined = view
        .checkpoint
        .window(&incoming.checkpoint, &[0, 1, !1])
        .unwrap();
    assert!(store.matches(&joined));
    let trimmed = joined.window(&joined, &[0, 1]).unwrap();
    assert_eq!(trimmed.0.encode(None), FIXTURE);
    assert!(joined.window(&joined, &[0, 2, 1]).is_err());
    assert!(super::Archive::leaves(&bytes, &saved).is_err());
    bytes.extend(&b);
    let full = super::Archive::read(&bytes, false).unwrap();
    assert!(store.matches(&full.checkpoint));
    let mut change = input["shapes"][0]["children"][0].clone();
    change["x"] = json!(10);
    let write = store
        .prepare_layers(&store.version(), &json!([change]).to_string(), ())
        .unwrap();
    store.commit(write, None).unwrap();
    let next = store.checkpoint();
    assert!(!next.unchanged(&saved, 1, 2));
    assert!(next.unchanged(&saved, 2, 3));
    // Neither a live edit nor one in redo can be evicted by a stale plan.
    let other = saved.window(&saved, &[0, 2]).unwrap();
    let plan = &[2, 0, 2, 2, 0, 2];
    let version = store.version();
    assert!(
        store
            .expand(&version, &other, &saved, plan, vec![(), ()])
            .is_err()
    );
    assert_eq!(store.version(), version);
    store.undo(&version).unwrap();
    assert!(
        store
            .expand(&store.version(), &other, &saved, plan, vec![(), ()])
            .is_err()
    );
    assert!(store.matches(&saved));
    for i in [0, 1, 4, 8, 12, 16, bytes.len() - 1] {
        assert!(super::Archive::read(&bytes[..i], false).is_err());
    }
    bytes[0] = 0;
    assert!(super::Archive::read(&bytes, true).is_err());
}

#[test]
fn indexed_compound_paths_preserve_mixed_rows_and_expand_only_on_demand() {
    let mut input = projection(30);
    let nodes = json!([
        {"x":0,"y":0,"incoming":{"x":-1,"y":1},"outgoing":{"x":0.25,"y":0.5}},
        {"x":1,"y":1,"incoming":{"x":0.75,"y":0.5},"outgoing":{"x":1,"y":2}}
    ]);
    let children = input["shapes"][0]["children"].as_array_mut().unwrap();
    let sibling = "11223344-1234-4888-9555-123456789011";
    let last = "11223344-1234-4888-9555-123456789010";
    children[0] = json!({
        "id":ITEM,"x":-20,"y":30.25,"width":12,"height":12,"rotation":0,"fill":"#ff00ff",
        "fillRule":"evenodd","subpaths":[{"nodes":nodes,"closed":true}],
        "kind":"path","nodes":nodes,"closed":true,"strokeWidth":2
    });
    // A different order with the same field count must fall back without
    // consuming the dictionary or the controls of the following path.
    children.push(json!({
        "id":sibling,"x":0,"y":0,"width":10,"height":10,"rotation":0,"fill":"#000000",
        "kind":"path","nodes":nodes,"closed":false,"name":"First\u{0}line","strokeWidth":1
    }));
    children.push(json!({
        "id":last,"x":1,"y":2,"width":3,"height":4,"rotation":0,"fill":"#000000",
        "kind":"path","nodes":nodes,"closed":false,"strokeWidth":1
    }));
    let source = Store::open(&input.to_string(), ()).unwrap();
    let bytes = source.checkpoint().binary(0, 4, Some(DOC), &[]).unwrap();
    let opened = super::Archive::read(&bytes, false).unwrap().checkpoint;
    let indexed = |id| match opened.0.leaf(id).unwrap() {
        super::file::Layer::Path(path) => path.header().is_some(),
        _ => false,
    };
    assert!(indexed(ITEM));
    assert!(!indexed(sibling));
    assert!(indexed(last));
    assert!(opened.scene().unwrap().is_some());
    assert_eq!(
        opened.tile_bounds(1, 4).unwrap(),
        source.checkpoint().tile_bounds(1, 4).unwrap()
    );
    assert_eq!(opened.0.encode(None), source.serialized());
    assert_eq!(opened.binary(0, 4, Some(DOC), &[]).unwrap(), bytes);

    let mut edit = input["shapes"][0]["children"][0].clone();
    edit["nodes"] = Value::Null;
    edit["subpaths"] = Value::Null;
    edit["x"] = json!(99);
    let changed = opened.with_layers(&json!([edit]).to_string()).unwrap();
    input["shapes"][0]["children"][0]["x"] = json!(99);
    assert_eq!(
        changed.0.encode(None),
        super::encode_projection(&input.to_string()).unwrap()
    );
    assert_eq!(opened.0.encode(None), source.serialized());
}

#[test]
fn indexed_paths_reject_corrupt_controls_and_counts_before_first_use() {
    let mut input = projection(30);
    let path = &mut input["shapes"][0]["children"][0];
    path["kind"] = json!("path");
    path["nodes"] = json!([
        {"x":0,"y":0,"incoming":{"x":0,"y":0},"outgoing":{"x":0,"y":0}},
        {"x":1,"y":1,"incoming":{"x":1,"y":1},"outgoing":{"x":1,"y":1}}
    ]);
    path["closed"] = json!(false);
    path["strokeWidth"] = json!(0);
    let saved = Store::open(&input.to_string(), ()).unwrap().checkpoint();
    let bytes = saved.binary(0, 2, Some(DOC), &[]).unwrap();
    let offset = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let mut bad = bytes.clone();
    bad[offset..offset + 8].copy_from_slice(&f64::INFINITY.to_le_bytes());
    assert!(super::Archive::read(&bad, false).is_err());
    let count = bytes.windows(6).position(|s| s == b"nodes\x03").unwrap() + 6;
    for n in [1_u64, 3, 10001, u64::MAX] {
        let mut bad = bytes.clone();
        bad[count..count + 8].copy_from_slice(&n.to_le_bytes());
        assert!(super::Archive::read(&bad, false).is_err());
    }
}

#[test]
fn sparse_runs_validate_ownership_and_borrow_only_resident_leaves() {
    let mut input = projection(30);
    let mut duplicate = input["shapes"][0]["children"][0].clone();
    duplicate["id"] = json!("11223344-1234-4888-9555-123456789011");
    duplicate["x"] = json!(1000);
    input["shapes"][0]["children"]
        .as_array_mut()
        .unwrap()
        .push(duplicate);
    let store = Store::open(&input.to_string(), ()).unwrap();
    let original = store.checkpoint();
    let ranges = original.ranges().unwrap();
    assert_eq!(ranges.len(), 10);
    assert_eq!(ranges[0], 2.);
    assert!(ranges[1].is_nan());
    assert_eq!(super::Archive::visible(&ranges, 0., 0., 250., 200.), [0]);
    assert_eq!(
        super::Archive::visible(&ranges, 0., 900., 250., 1000.),
        [0, 1]
    );
    let header = original.binary(0, 2, Some(DOC), &[]).unwrap();
    let partial = super::Archive::sparse(&header, &[2, 1, 1, 0], None).unwrap();
    assert_eq!(partial.checkpoint.0.encode(None), FIXTURE);
    assert!(partial.checkpoint.has_directory());
    let leaf = original.binary(2, 3, None, &[]).unwrap();
    let other = original.binary(1, 2, None, &[]).unwrap();
    let plan = &[2, 2, 1, 1];
    assert!(super::Archive::sparse(&other, plan, Some(&partial.checkpoint)).is_err());
    assert!(super::Archive::sparse(&leaf, plan, Some(&original)).is_err());
    let expanded = super::Archive::sparse(&leaf, plan, Some(&partial.checkpoint))
        .unwrap()
        .checkpoint;
    assert!(store.matches(&expanded));
    assert!(expanded.unchanged(&partial.checkpoint, 1, 2));
    assert_eq!(expanded.parents(), [0, 1, 1]);
    let evicted = super::Archive::sparse(&[], &[2, 2, 1, 0], Some(&expanded)).unwrap();
    assert_eq!(evicted.checkpoint.0.encode(None), FIXTURE);
    assert_eq!(partial.checkpoint.0.encode(None), FIXTURE);
    let full = super::Archive::sparse(&header, &[2, 1, 1, 4], Some(&original)).unwrap();
    assert!(store.matches(&full.checkpoint));
    assert!(full.checkpoint.unchanged(&original, 2, 3));
    for plan in [
        &[2, 1, 1][..],
        &[2, 1, 2, 0],
        &[1, 1, 2, 0],
        &[2, 1, 1, 1],
        &[2, 1, 1, 2],
        &[2, 1, 1, 3],
        &[2, 1, 1, u32::MAX],
        &[2, 1, u32::MAX, 0],
    ] {
        assert!(super::Archive::sparse(&header, plan, Some(&original)).is_err());
    }
}

#[test]
fn viewport_prediction_orders_intersections_and_bounds_speculation() {
    let ranges = [
        [1., f64::NAN, f64::NAN, f64::NAN, f64::NAN],
        [2., 270., 0., 280., 10.],
        [3., 110., 0., 120., 10.],
        [4., -50., 0., -40., 10.],
        [5., 200., 200., 220., 220.],
        [6., 150., 0., 170., 10.],
        [7., 210., 0., 230., 10.],
        [8., 401., 0., 410., 10.],
    ];
    let predict = |x, y, width, ms, sizes: &[u32]| {
        super::Archive::predict(
            ranges.as_flattened(),
            &[x, y, width, 100., 0., 0., 100., 100., ms],
            sizes,
        )
    };
    let sizes = [64; 8];
    assert_eq!(predict(-30., 0., 100., 12., &sizes), [2, 5, 6]);
    assert_eq!(predict(-2., 0., 100., 12., &sizes), [2]);
    assert_eq!(predict(10., 0., 100., 12., &sizes), [3]);
    assert_eq!(predict(-30., -30., 100., 12., &sizes), [2, 4]);
    assert_eq!(predict(-30., 0., 100., 12., &[200000; 8]), [2, 5]);
    assert_eq!(
        predict(-30., 0., 100., 1., &[0, 64, 0, 0, 0, 0, 0, 64]),
        [1]
    );
    assert!(predict(-30., 0., 50., 12., &sizes).is_empty());
    assert!(predict(0., 0., 100., 12., &sizes).is_empty());
    for ms in [f64::NAN, 0., -1., 201.] {
        assert!(predict(-30., 0., 100., ms, &sizes).is_empty());
    }
}

#[test]
fn structural_plans_are_versioned_and_cannot_cross_ownership_or_lock_boundaries() {
    let mut input = projection(12);
    let item = input["shapes"][0]["children"][0].clone();
    let other = "11223344-1234-4888-9555-123456789011";
    input["shapes"][0]["children"]
        .as_array_mut()
        .unwrap()
        .push(item);
    input["shapes"][0]["children"][1]["id"] = json!(other);
    let selected = [1];
    let front = r#"{"type":"front"}"#;
    let mut store = Store::open(&input.to_string(), 12).unwrap();
    let version = store.version();
    assert_eq!(
        store.plan_edit(&version, &[u32::MAX], front),
        Err(Error::InvalidId)
    );
    let plan = store.plan_edit(&version, &selected, front).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&plan).unwrap(),
        json!([[FRAME, [1, 0]]])
    );
    assert_eq!(
        store.plan_edit(&version, &[0, 1], front),
        Err(Error::InvalidBatch)
    );
    let position = store
        .plan_edit(
            &version,
            &selected,
            r#"{"type":"arrange","axis":"horizontal","alignment":"center"}"#,
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Vec<f64>>(&position).unwrap(),
        vec![114.]
    );
    assert!(!store.can_undo());
    input["shapes"][0]["locked"] = json!(true);
    store.replace(&version, &input.to_string(), 13).unwrap();
    assert_eq!(
        store.plan_edit(&version, &selected, front),
        Err(Error::StaleVersion)
    );
    assert_eq!(
        store.plan_edit(&store.version(), &selected, front),
        Err(Error::InvalidBatch)
    );
}

#[test]
fn nested_scroll_targets_and_conditional_links_follow_their_scope() {
    let layers = json!([
        {"id":"main","frame":true,"component":"main","instance":false,"links":{
            "flowStart":"Invalid","interactions":[{"actions":[{"branches":[{"actions":[
                {"action":"scrollTo","destination":"inner"},
                {"action":"scrollTo","destination":"different"},
                {"action":"navigate","destination":"gone"}
            ]}]}]}]}},
        {"id":"nested","frame":true,"instance":true,"parent":0},
        {"id":"inner","frame":false,"instance":false,"parent":1},
        {"id":"different","frame":true,"instance":false}
    ]);
    let patches =
        super::links::reconcile(&layers.to_string(), [("gone", true)].into_iter()).unwrap();
    let changes: Value = serde_json::from_str(&patches).unwrap();
    assert_eq!(changes[0][0], "main");
    assert!(changes[0][1]["flowStart"].is_null());
    assert_eq!(
        changes[0][1]["interactions"][0]["actions"][0]["branches"][0]["actions"],
        json!([{"action":"scrollTo","destination":"inner"}])
    );
}

#[test]
fn rich_paste_and_typing_share_utf16_boundaries_but_keep_distinct_styles() {
    let run = json!({"start":0,"end":2,"styleId":ITEM,"style":{"textLink":"https://example.org","fontWeight":700}});
    let runs = [run];
    let typed = super::text::splice(
        3,
        [2, 2, 4],
        &runs,
        None,
        Some(&json!({"fontStyle":"italic"})),
    )
    .unwrap();
    assert_eq!(typed[1]["overrides"], json!(["fontStyle"]));
    assert_eq!(
        typed[1]["style"],
        json!({"fontWeight":700, "fontStyle":"italic"})
    );
    let plain = super::text::splice(3, [2, 2, 4], &runs, Some(&[]), None).unwrap();
    assert_eq!(plain, runs);
    let pasted = super::text::splice(3, [1, 2, 3], &runs, Some(&runs), None).unwrap();
    assert_eq!(pasted.len(), 1);
    assert_eq!(pasted[0]["end"], 3);
    assert!(super::text::splice(3, [1, 2, 2], &runs, Some(&runs), None).is_err());
    assert_eq!(super::text::replacement("A😀B", "A😃B"), [1, 3, 3]);
}

#[test]
fn insertion_and_position_plans_observe_world_placement_and_current_dependencies() {
    let mut input = projection(30);
    let mut store = Store::open(&input.to_string(), ()).unwrap();
    assert!(store.independent_positions());
    let target = |store: &Store<()>| {
        store
            .plan_edit(
                &store.version(),
                &[],
                r#"{"type":"insert","center":[120,-15]}"#,
            )
            .unwrap()
    };
    assert_eq!(target(&store), json!(FRAME).to_string());
    let positions = store
        .plan_edit(
            &store.version(),
            &[0],
            r#"{"type":"sizes","sizes":[[100,100],[240,180]]}"#,
        )
        .unwrap();
    let variants: Vec<[f64; 5]> = serde_json::from_str(&positions).unwrap();
    assert_eq!(
        variants,
        [[280., 0., 12.5, 100., 75.], [420., 0., 0., 240., 180.]]
    );
    input["shapes"][0]["rotation"] = json!(0);
    input["shapes"][0]["autoLayout"] = json!({
        "direction":"horizontal","gap":0,"align":"start","justify":"start",
        "width":"fixed","height":"fixed","padding":{"left":0,"top":0,"right":0,"bottom":0}
    });
    store
        .replace(&store.version(), &input.to_string(), ())
        .unwrap();
    assert_eq!(target(&store), "null");
    assert!(!store.independent_positions());
}

#[test]
fn mode_invalidation_checks_the_base_and_stops_at_absolute_children() {
    let mut input = projection(10);
    input["shapes"][0]["autoLayout"] = json!({
        "direction":"horizontal","gap":0,"align":"start","justify":"start",
        "width":"fixed","height":"fixed","padding":{"left":0,"top":0,"right":0,"bottom":0}
    });
    let mut store = Store::open(&input.to_string(), ()).unwrap();
    let base = store.version();
    assert_eq!(store.mode_layout(&base, &[1, 1]).unwrap(), [1, 0]);
    assert_eq!(
        store.mode_routes(&base, &[], &[1.]),
        Err(Error::InvalidBatch)
    );
    input["shapes"][0]["children"][0]["layoutPositioning"] = json!("absolute");
    store.replace(&base, &input.to_string(), ()).unwrap();
    assert_eq!(store.mode_layout(&base, &[1]), Err(Error::StaleVersion));
    assert_eq!(store.mode_layout(&store.version(), &[1]).unwrap(), [1]);
    assert_eq!(store.mode_routes(&base, &[], &[]), Err(Error::StaleVersion));
}

#[test]
fn mode_plans_follow_subscribers_but_respect_pinned_instance_modes() {
    let mut input = projection(10);
    let other = "11223344-1234-4888-9555-123456789011";
    let pinned = "11223344-1234-4888-9555-123456789010";
    let children = input["shapes"][0]["children"].as_array_mut().unwrap();
    let mut copy = children[0].clone();
    copy["sourceId"] = json!(ITEM);
    copy["id"] = json!(other);
    children.push(copy.clone());
    copy["id"] = json!(pinned);
    copy["overrides"] = json!(["variableModes:theme"]);
    children.push(copy);
    let store = Store::open(&input.to_string(), ()).unwrap();
    let plan = |slots: &[u32]| -> Value {
        let result = store
            .mode_plan(&store.version(), slots, &[2, 3], "theme", "dark")
            .unwrap();
        serde_json::from_str(&result).unwrap()
    };
    let inherited = plan(&[1, u32::MAX]);
    assert_eq!(inherited["edits"], json!([[1, false], [2, false]]));
    assert_eq!(inherited["active"], json!([1, 0, 2]));
    assert_eq!(plan(&[2])["edits"], json!([[2, true]]));
    assert_eq!(plan(&[3])["edits"], json!([[3, false]]));
    assert_eq!(
        store.mode_plan(&store.version(), &[], &[99], "theme", "dark"),
        Err(Error::InvalidOwnership)
    );
}

#[test]
fn imported_layout_and_motion_are_checked_before_a_root_is_published() {
    let mut input = projection(1);
    let mut store = Store::open(&input.to_string(), ()).unwrap();
    let version = store.version();
    for (field, bad) in [
        ("autoLayout", json!({"direction":"horizontal"})),
        ("sizeLimits", json!({"minWidth":100,"maxWidth":80})),
        ("gridCell", json!({"columnSpan":0})),
        ("scene", json!({"duration":200,"sourceStart":600000})),
        ("motion", json!({"duration":1,"loop":false,"keyframes":[]})),
    ] {
        input["shapes"][0][field] = bad;
        assert!(store.replace(&version, &input.to_string(), ()).is_err());
        assert_eq!(version, store.version());
        input["shapes"][0].as_object_mut().unwrap().remove(field);
    }
}

#[test]
fn text_layer_respects_relative_distances_and_tracks_only_scaled_overrides() {
    let runs = json!([{"start":0, "end":4, "styleId":"body", "style":{
        "fontSize":30, "lineHeight":120, "lineHeightUnit":"percent","letterSpacing":2
    }}]);
    let scaled =
        super::text::layer(&json!({"base":{"fontSize":24}, "runs":runs,"scale":2})).unwrap();
    assert_eq!(scaled["fontSize"].as_f64(), Some(48.));
    let run = &scaled["textRuns"][0];
    assert_eq!(run["style"]["lineHeight"], 120);
    assert_eq!(run["overrides"], json!(["fontSize", "letterSpacing"]));
    let switched = super::text::layer(&json!({"base":{"fontSize":24}, "runs":runs,
        "patch":{"lineHeightUnit":"px"}}))
    .unwrap();
    assert_eq!(
        switched["textRuns"][0]["style"]["lineHeight"].as_f64(),
        Some(36.)
    );
    assert_eq!(
        switched["textRuns"][0]["overrides"],
        json!(["lineHeightUnit"])
    );
}

#[test]
fn component_sets_plan_local_positions_and_validate_variant_edits() {
    let set = super::command(&json!({
        "type":"componentSet","id":FRAME,"label":"Buttons","property":"State",
        "frames":[[20,0,12,12,0],[68,0,12,12,0]]
    }))
    .unwrap();
    assert_eq!(set["positions"], json!([[24., 24.], [72., 24.]]));
    assert_eq!(set["fields"]["width"], 108.);
    let mut input = projection(30);
    let frame = &mut input["shapes"][0];
    frame["component"] = set["fields"]["component"].clone();
    let other = "11223344-1234-4888-9555-123456789011";
    let main = |id: &str, x: i32, name: &str| json!({"kind":"frame","id":id,"x":x,"y":24,"width":12,"height":12,"rotation":0,"fill":"#ffffff","clip":false,"children":[],"component":{"kind":"main","variant":{"State":name}}});
    frame["children"] = json!([main(ITEM, 24, "Off"), main(other, 72, "Variant 3")]);
    let store = Store::open(&input.to_string(), ()).unwrap();
    let plan = |change: Value| {
        let command = json!({"type":"component","change":change});
        let result = store
            .plan_edit(&store.version(), &[0], &command.to_string())
            .unwrap();
        serde_json::from_str::<Value>(&result).unwrap()
    };
    let added = plan(json!({"type":"append","source":ITEM,"label":"Variant {0}"}));
    assert_eq!(added["name"], "Variant 4");
    assert_eq!(added["x"], 108.);
    assert_eq!(
        plan(json!({"type":"value","source":ITEM,"property":"State","value":"Variant 3"})),
        Value::Null
    );
    let renamed = plan(
        json!({"type":"properties","properties":["Status","Size"],"renamed":["State","Status"],"default":"Small"}),
    );
    assert_eq!(
        renamed["mains"][0]["variant"],
        json!({"Status":"Off","Size":"Small"})
    );
    assert!(!store.can_undo());
}

#[test]
fn selection_uses_committed_owners_and_rejects_a_stale_plan() {
    let mut editor = Store::open(&projection(30).to_string(), 0).unwrap();
    let base = editor.version();
    let selection = [1, 0];
    let plan: Value =
        serde_json::from_str(&editor.selection_plan(&base, &selection).unwrap()).unwrap();
    assert_eq!(plan["editable"], json!([0]));
    assert_eq!(plan["group"], false);
    let mut locked = projection(30);
    locked["shapes"][0]["locked"] = true.into();
    editor.replace(&base, &locked.to_string(), 1).unwrap();
    assert_eq!(
        editor.selection_plan(&base, &selection),
        Err(Error::StaleVersion)
    );
    let plan: Value = serde_json::from_str(
        &editor
            .selection_plan(&editor.version(), &selection)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(plan["editable"], json!([]));
}

#[test]
fn scales_child_coordinates_and_keyframes_without_moving_the_selection_center() {
    let mut rows = [
        10., 10., 20., 20., 0., 0., 2., 0., 50., 50., 20., 20., 0., 2., 0., 0., 2., 3., 4., 5., 0.,
        1., 1., 0., 5., 6., 4., 5., 0., 3., 0., 0.,
    ];
    super::transform(&mut rows, &[2.]).unwrap();
    assert_eq!(rows[..8], [0., 0., 40., 40., 0., 0., 4., 2.]);
    assert_eq!(rows[8..10], [80., 80.]);
    assert_eq!(rows[16..20], [4., 6., 8., 10.]);
    assert_eq!(rows[24..26], [10., 12.]);
    assert!(super::transform(&mut rows, &[0.]).is_err());
}

#[test]
fn text_runs_must_follow_ordered_utf16_boundaries() {
    let mut input = json!({"text":"a🦀b","fields":["fontSize"],"properties":{"textRuns":[
        {"start":1,"end":3,"style":{"fontFeatures":{"liga":1}},"styleId":ITEM,"overrides":["fontSize"]},
        {"start":3,"end":4,"style":{"fontWeight":500}}
    ]}});
    assert!(super::valid_record("text", &input));
    for end in [1, 2, 4, 5] {
        input["properties"]["textRuns"][0]["end"] = end.into();
        assert!(!super::valid_record("text", &input));
    }
    assert!(!super::valid_record(
        "style",
        &json!({"fontFeatures":{"liga":-1}})
    ));
}

#[test]
fn resources_check_all_modes_and_subscribers_but_allow_missing_publications() {
    let mut input = json!({"catalog":{
        "libraries":[],"styles":[],
        "collections":[{"id":DOC,"name":"Theme","defaultMode":FRAME,"modes":[
            {"id":FRAME,"name":"Light"},{"id":ART,"name":"Dark"}
        ]}],
        "variables":[{"id":ITEM,"name":"gap","type":"number","collectionId":DOC,"values":{FRAME:10, ART:{"alias":ART}}}]
    },"types":{"width":"number","visible":"boolean"},"subscribers":[{"bindings":{"width":ITEM}}]});
    assert!(super::valid_record("catalog", &input));
    input["subscribers"][0]["bindings"] = json!({"visible":ITEM});
    assert!(!super::valid_record("catalog", &input));
    input["subscribers"] = json!([]);
    input["catalog"]["variables"][0]["values"][ART]["alias"] = ITEM.into();
    assert!(!super::valid_record("catalog", &input));
}

#[test]
fn imported_actions_normalize_legacy_steps_and_reject_invalid_transitions() {
    let mut input = json!({"kind":"frame","interactions":[{"id":ITEM,"trigger":"click","action":"navigate","destination":FRAME,
        "transition":{"type":"instant","direction":"left","easing":"linear","duration":300}}]});
    let legacy = super::read_interactions(input.clone()).unwrap();
    assert_eq!(
        legacy["interactions"][0]["actions"][0]["destination"],
        FRAME
    );
    assert!(legacy["interactions"][0].get("destination").is_none());
    input["interactions"][0]["transition"]["type"] = "scroll".into();
    assert!(super::read_interactions(input).is_none());
    let layers = json!([{"id":FRAME,"frame":true,"instance":false,"links":legacy},
        {"id":ITEM,"parent":0,"frame":false,"instance":false}]);
    assert!(!super::invalid_links(&layers.to_string(), "{}"));
    let mut invalid = layers;
    invalid[0]["links"]["interactions"][0]["actions"][0]["destination"] = ITEM.into();
    assert!(super::invalid_links(&invalid.to_string(), "{}"));
}

#[test]
fn motion_is_a_distinct_document_mode() {
    let header = json!({
        "document": {"documentId": DOC, "schemaVersion": 2, "artifactOrder": [ART]},
        "artifact": {"kind": "composition", "mode": "motion"}
    });
    assert_eq!(super::mode(&header), "motion");
}

#[test]
fn document_metadata_retires_modes_and_checks_media_ownership() {
    let header = json!({"document":{"documentId":DOC,"schemaVersion":2,"artifactOrder":[ART]},"artifact":{"kind":"composition","mode":"sites"}});
    assert_eq!(super::mode(&header), "design");
    let hash = "a".repeat(64);
    let mut input = json!({"assets":{ART:{"id":ART,"name":"clip","versions":[
        {"id":ITEM,"sha256":hash,"path":format!("assets/{hash}"),"mediaType":"image/png","width":10,"height":20}
    ]}},"images":[[ART,ITEM]]});
    assert_eq!(super::assets(&input), Some("ok"));
    input["images"][0][0] = DOC.into();
    assert_eq!(super::assets(&input), Some("reference"));
    input["assets"][ART]["versions"][0]["path"] = "assets/invalid".into();
    assert_eq!(super::assets(&input), Some("version"));
}

#[test]
fn literal_text_edits_detach_bindings_without_pinning_measured_dimensions() {
    let patch = super::command(&json!({
        "type":"edit","kind":"text","bindings":{"text":ITEM,"visible":FRAME},
        "styleBindings":{"text":ART},"styles":{"text":["fontWeight"]},
        "properties":["text"],"fields":["width","height","fontWeight","text"],"overrides":["text"]
    }))
    .unwrap();
    assert_eq!(patch["bindings"], json!({"visible":FRAME}));
    assert_eq!(patch["styleBindings"], json!({}));
    assert_eq!(
        patch["overrides"],
        json!(["text", "fontWeight", "bindings:text", "styleBindings:text"])
    );
}

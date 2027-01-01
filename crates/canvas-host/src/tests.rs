use std::collections::BTreeMap;
use std::fs;

use serde_json::Value;
use serde_json::json;

use crate::Error;
use crate::Mount;
use crate::Source;
use crate::digest;
use crate::package;

const FILE: &str = include_str!("../../canvas/tests/fixtures/rotated-frame.json");
const ID: &str = "11223344-1234-4888-9555-123456789014";
const ART: &str = "11223344-1234-4888-9555-123456789015";
const FRAME: &str = "11223344-1234-4888-9555-123456789013";
const CHILD: &str = "11223344-1234-4888-9555-123456789012";

fn mount(kind: &str) -> (tempfile::TempDir, Mount) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(kind).join(ID);
    fs::create_dir_all(&path).unwrap();
    let mut file: Value = serde_json::from_str(FILE).unwrap();
    let data = if kind == "design" {
        FILE.to_string()
    } else {
        file["artifacts"][ART]["mode"] = json!(kind);
        file.to_string()
    };
    fs::write(path.join("manifest.json"), data).unwrap();
    let mount = Mount::open(dir.path(), kind, ID).unwrap();
    (dir, mount)
}

fn edit(y: i32) -> Value {
    json!([{"type":"update","id":CHILD,"fields":{"y":y}}])
}

#[test]
fn roundtrip_all_modes_with_window_revision_history_and_conditional_publication() {
    for kind in ["design", "slides", "whiteboard", "motion"] {
        let (dir, mount) = mount(kind);
        let path = dir.path().join(kind).join(ID);
        let read = mount.load(|| false).unwrap().inspect(None).unwrap();
        let mut store = mount.load(|| false).unwrap();
        assert_eq!(
            read.revision,
            digest(json!([mount.resource(), null, read.content]).to_string())
        );
        if kind == "design" {
            assert_eq!(read.content, FILE);
        }
        assert!(
            store
                .edit(&read.revision, &edit(18), &json!({}), None)
                .unwrap()
        );
        assert!(matches!(
            store.edit(&read.revision, &edit(25), &json!({}), None),
            Err(Error::Conflict)
        ));
        let plan = store.plan().unwrap();
        assert!(matches!(
            mount.stage(&store, &plan, &BTreeMap::new(), || true),
            Err(Error::Cancelled)
        ));
        let mut stage = mount
            .stage(&store, &plan, &BTreeMap::new(), || false)
            .unwrap();
        let duplicate = mount
            .stage(&store, &plan, &BTreeMap::new(), || false)
            .unwrap();
        drop(duplicate);
        assert_eq!(mount.load(|| false).unwrap().revision(), read.revision);
        mount.archive_before(&read.content).unwrap();
        let saved = store.revision();
        let response = json!({"saved":true,"revision":saved});
        stage.record("call", "request", &plan, &response).unwrap();
        stage.publishing();
        assert!(matches!(
            mount.recover("call", "request"),
            Err(Error::Conflict)
        ));
        fs::write(path.join("manifest.json"), &plan.manifest).unwrap();
        assert_eq!(mount.recover("call", "request").unwrap(), Some(response));
        assert!(matches!(
            mount.recover("call", "different"),
            Err(Error::Conflict)
        ));
        assert!(mount.recover("other", "request").unwrap().is_none());
        let reopened = mount.load(|| false).unwrap();
        assert_eq!(reopened.revision(), saved);
        assert_eq!(reopened.content(), store.content());
        assert!(reopened.content().contains("\"y\": 18"));
        mount.archive_saved(&reopened.content()).unwrap();
        let history = dir.path().join("history").join(digest(mount.resource()));
        let mut names = fs::read_dir(history)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect::<Vec<_>>();
        names.sort();
        assert_eq!(names.len(), 2);
        assert!(names[0].contains("-before-"));
        assert!(names[1].contains("-chat-"));
        assert!(matches!(
            mount.stage(&store, &plan, &BTreeMap::new(), || false),
            Err(Error::Conflict)
        ));
    }
}

#[test]
fn abandoning_staged_work_only_reclaims_new_content_on_an_unchanged_head() {
    let (dir, mount) = mount("design");
    let path = dir.path().join("design").join(ID);
    let document = mount.load(|| false).unwrap();
    let mut plan = document.plan().unwrap();
    let original = plan.blocks.keys().next().unwrap().clone();
    let blocks = path.join("blocks");
    let receipt = path.join("receipts").join(digest("op"));
    let response = json!({"saved":true,"revision":document.revision()});
    {
        let mut stage = mount
            .stage(&document, &plan, &BTreeMap::new(), || false)
            .unwrap();
        stage.record("op", "args", &plan, &response).unwrap();
        assert!(blocks.join(&original).exists() && receipt.exists());
    }
    assert!(!blocks.join(&original).exists() && !receipt.exists());
    fs::write(blocks.join(&original), &plan.blocks[&original]).unwrap();
    let added = digest("new block");
    plan.blocks.insert(added.clone(), b"new block".to_vec());
    {
        let mut stage = mount
            .stage(&document, &plan, &BTreeMap::new(), || false)
            .unwrap();
        stage.publishing();
        stage.rejected_after_barrier();
    }
    assert!(blocks.join(&original).exists());
    assert!(!blocks.join(&added).exists());
    {
        let mut stage = mount
            .stage(&document, &plan, &BTreeMap::new(), || false)
            .unwrap();
        stage.publishing();
        // Dispatch lost its connection. The desktop may still publish.
    }
    assert!(blocks.join(&added).exists());
    let another = digest("another");
    plan.blocks.insert(another.clone(), b"another".to_vec());
    {
        let _stage = mount
            .stage(&document, &plan, &BTreeMap::new(), || false)
            .unwrap();
        fs::write(path.join("manifest.json"), &plan.manifest).unwrap();
    }
    assert!(blocks.join(&another).exists());
}

#[test]
fn cancellation_midway_through_staging_releases_partial_blocks() {
    let (dir, mount) = mount("design");
    let document = mount.load(|| false).unwrap();
    let mut plan = document.plan().unwrap();
    plan.blocks.insert(digest("second"), b"second".to_vec());
    let path = dir.path().join("design").join(ID).join("blocks");
    let calls = std::cell::Cell::new(0);
    let stage = mount.stage(&document, &plan, &BTreeMap::new(), || {
        calls.set(calls.get() + 1);
        calls.get() == 2
    });
    assert!(matches!(stage, Err(Error::Cancelled)));
    assert_eq!(fs::read_dir(path).unwrap().count(), 0);
    assert_eq!(
        mount.load(|| false).unwrap().revision(),
        document.revision()
    );
}

#[test]
fn corrupt_immutable_block_never_replaces_the_manifest_or_gets_silently_reused() {
    let (dir, mount) = mount("design");
    let path = dir.path().join("design").join(ID);
    let doc = mount.load(|| false).unwrap();
    let plan = doc.plan().unwrap();
    fs::create_dir(path.join("blocks")).unwrap();
    let key = plan.blocks.keys().next().unwrap();
    fs::write(path.join("blocks").join(key), b"damage").unwrap();
    assert!(
        mount
            .stage(&doc, &plan, &BTreeMap::new(), || false)
            .is_err()
    );
    assert_eq!(mount.load(|| false).unwrap().content(), FILE);
    fs::write(path.join("manifest.json"), plan.manifest).unwrap();
    assert!(mount.load(|| false).is_err());
    assert!(Mount::open(dir.path(), "..", ID).is_err());
    assert!(Mount::open(dir.path(), "design", "..").is_err());
}

#[test]
fn exported_source_and_pixels_are_independent_of_subsequent_edits() {
    let (_dir, mount) = mount("design");
    let mut doc = mount.load(|| false).unwrap();
    let first = doc.png(&mount, None, 1.).unwrap();
    let bitmap = image::load_from_memory(&first).unwrap().into_rgba8();
    assert_eq!(bitmap.dimensions(), (180, 240));
    assert_eq!(bitmap.get_pixel(144, 26).0, [0, 0, 0, 255]);
    let archive = doc.archive(&mount).unwrap();
    let source = Source::read(&archive).unwrap();
    assert_eq!(source.document.content(), FILE);
    assert_eq!(source.document.png(&mount, None, 1.).unwrap(), first);
    assert!(
        doc.edit(&doc.revision(), &edit(75), &json!({}), None)
            .unwrap()
    );
    assert_ne!(doc.png(&mount, None, 1.).unwrap(), first);
    assert!(Source::read(&archive[..archive.len() / 2]).is_err());
}

#[test]
fn scope_and_size_checks_apply_before_returning_the_tool_view() {
    let mut file: Value = serde_json::from_str(FILE).unwrap();
    let text = &mut file["artifacts"][ART]["objects"][CHILD];
    text["kind"] = json!("text");
    text["fontSize"] = json!(16);
    text["text"] = json!("a".repeat(512 * 1024));
    let bytes = file.to_string();
    let load = |kind| package::decode(kind, ID, bytes.as_bytes(), false, |_, _| unreachable!());
    assert!(load("slides").is_err());
    let doc = load("design").unwrap();
    assert!(matches!(doc.inspect(None), Err(Error::TooLarge)));
    assert!(matches!(doc.inspect(Some(FRAME)), Err(Error::MissingLayer)));
}

#[test]
fn approved_publication_installs_only_on_request_and_exposes_public_modes() {
    let (_dir, mount) = mount("design");
    let mut doc = mount.load(|| false).unwrap();
    let system = "11223344-1234-4888-9555-123456789021";
    let collection = "11223344-1234-4888-9555-123456789022";
    let mode = "11223344-1234-4888-9555-123456789023";
    let primary = "11223344-1234-4888-9555-123456789024";
    let alias = "11223344-1234-4888-9555-123456789025";
    let mut file: Value = serde_json::from_str(FILE).unwrap();
    file["documentId"] = json!(system);
    file["artifacts"][ART]["roots"] = json!([]);
    file["artifacts"][ART]["objects"] = json!({});
    file["resources"] = json!({
        "collections":[{"id":collection,"name":"Theme","modes":[{"id":mode,"name":"Light"}],"defaultMode":mode}],
        "variables":[
            {"id":primary,"collectionId":collection,"name":"Blue","type":"color","values":{(mode):"#45aaff"}},
            {"id":alias,"collectionId":collection,"name":"Accent","type":"color","values":{(mode):{"alias":primary}}}
        ],
        "styles":[], "libraries":[]
    });
    let approved = json!({"id":system,"uri":"ash-profile:/secret-location","name":"Brand","version":"a".repeat(64),"enabled":true,"document":file,"guidance":"Use accent for the title."});
    crate::validate_library(&approved).unwrap();
    let systems = doc.systems(0, &[&approved]).unwrap();
    assert_eq!(
        systems["systems"][0]["variables"][1]["values"]["Light"],
        "#45aaff"
    );
    assert_eq!(systems["systems"][0]["themes"][0]["default"], true);
    assert!(!systems.to_string().contains("secret-location"));
    assert_eq!(doc.systems(2, &[&approved]).unwrap()["systems"], json!([]));
    assert!(
        doc.resources_for_edit(&edit(15), &[&approved])
            .unwrap()
            .is_none()
    );
    let edits = json!([{"type":"bindDesign","id":CHILD,"system":system,"color":"Accent"}]);
    let revision = doc.revision();
    assert!(doc.edit(&revision, &edits, &json!({}), None).is_err());
    let resources = doc.resources_for_edit(&edits, &[&approved]).unwrap();
    assert!(doc.edit(&revision, &edits, &json!({}), resources).unwrap());
    let public = doc.inspect(None).unwrap();
    assert!(!public.content.contains("secret-location"));
    assert!(!public.content.contains("Use accent for the title."));
    assert!(public.content.contains("#45aaff"));
    assert_eq!(doc.systems(0, &[]).unwrap(), systems);
}

#[test]
fn offline_load_rejects_broken_controls_and_threads_without_writing_anything() {
    let (dir, mount) = mount("design");
    let folder = dir.path().join("design").join(ID);
    let path = folder.join("manifest.json");
    let mut file: Value = serde_json::from_str(FILE).unwrap();
    let art = &mut file["artifacts"][ART];
    art["commentPins"] = json!([{"id":ART, "point":{"y":1,"x":2},"thread":{"messages":[{"id":ID,"body":"Keep","createdAt":123}]}}]);
    let row = &mut art["objects"][CHILD];
    let a = json!({"x":0,"y":0});
    let b = json!({"x":1,"y":1});
    row["kind"] = json!("path");
    row["strokeWidth"] = json!(2);
    row["closed"] = json!(false);
    row["nodes"] = json!([
        {"x":0,"y":0,"outgoing":b,"endpoint":"butt","incoming":{"y":0,"x":0}},
        {"x":1,"y":1,"incoming":a,"outgoing":b}
    ]);
    row["widthPoints"] = json!([{"id":ID,"contour":0,"position":0.5,"width":1}]);
    fs::write(&path, file.to_string()).unwrap();
    let doc = mount.load(|| false).unwrap();
    let normalized: Value = serde_json::from_str(&doc.content()).unwrap();
    let anchor = &normalized["artifacts"][ART]["objects"][CHILD]["nodes"][0];
    assert_eq!(
        anchor.to_string(),
        r#"{"x":0,"y":0,"endpoint":"butt","incoming":{"x":0,"y":0},"outgoing":{"x":1,"y":1}}"#
    );
    let reject = |file: &Value| {
        let contents = file.to_string();
        fs::write(&path, &contents).unwrap();
        assert!(mount.load(|| false).is_err(), "{contents}");
        assert_eq!(fs::read_to_string(&path).unwrap(), contents);
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
    };
    for (key, bad) in [
        ("nodes", json!([a, b])),
        ("closed", json!("false")),
        ("dashArray", json!([0])),
        ("strokeWidth", json!(-1)),
        (
            "widthPoints",
            json!([{"id":ID,"contour":1,"position":0.5,"width":1}]),
        ),
        ("connector", json!({"from":ID,"to":ID})),
        ("name", json!("a".repeat(1025))),
        ("unknown", json!(true)),
    ] {
        let mut input = file.clone();
        input["artifacts"][ART]["objects"][CHILD][key] = bad;
        reject(&input);
    }
    let mut bad = file.clone();
    bad["artifacts"][ART]["commentPins"][0]["thread"]["messages"][0]["body"] = json!(" ");
    reject(&bad);
    let layer = &mut file["artifacts"][ART]["objects"][CHILD];
    layer["nodes"] = json!([]);
    layer["network"] = json!({"vertices":[a,b],"edges":[{"id":ART,"start":0,"end":1,"outgoing":a,"incoming":b}],"regionFills":{(ART):"#ff0000"}});
    fs::write(&path, file.to_string()).unwrap();
    let network = mount.load(|| false).unwrap();
    assert_eq!(
        Source::read(&network.archive(&mount).unwrap())
            .unwrap()
            .document
            .content(),
        network.content()
    );
    for (field, value) in [
        ("end", json!(2)),
        ("start", json!(1)),
        ("incoming", json!({"x":0})),
    ] {
        let mut bad = file.clone();
        bad["artifacts"][ART]["objects"][CHILD]["network"]["edges"][0][field] = value;
        reject(&bad);
    }
    file["artifacts"][ART]["objects"][CHILD]["network"]["regionFills"] = json!({(ID):"#ff0000"});
    reject(&file);
}

#[test]
fn offline_png_resolves_boolean_operands_and_network_regions() {
    let (dir, mount) = mount("design");
    let path = dir.path().join("design").join(ID).join("manifest.json");
    let other = "11223344-1234-4888-9555-123456789019";
    let ellipse = "11223344-1234-4888-9555-123456789020";
    let mut file: Value = serde_json::from_str(FILE).unwrap();
    let objects = &mut file["artifacts"][ART]["objects"];
    objects[FRAME] = json!({"id":FRAME,"kind":"frame","x":-40,"y":-70,"width":240,"height":180,
        "clip":true,"rotation":0,"fill":"#ffffff","children":[CHILD]});
    objects[CHILD] = json!({"id":CHILD,"kind":"group","booleanOperation":"subtract","x":10,"y":10,
        "width":100,"height":100,"contentWidth":100,"contentHeight":100,"fill":"#cf0020","rotation":0,
        "children":[other,ellipse]});
    objects[other] = json!({"id":other,"kind":"rectangle","x":0,"y":0,"width":100,"height":100,"fill":"#000000","rotation":0});
    objects[ellipse] = json!({"id":ellipse,"kind":"ellipse","x":25,"y":25,"width":50,"height":50,"fill":"#000000","rotation":0});
    let draw = |file: &Value| {
        fs::write(&path, file.to_string()).unwrap();
        let doc = mount.load(|| false).unwrap();
        let png = doc.png(&mount, Some(FRAME), 1.).unwrap();
        image::load_from_memory(&png).unwrap().into_rgba8()
    };
    let image = draw(&file);
    assert_eq!(image.get_pixel(20, 20).0, [207, 0, 32, 255]);
    assert_eq!(image.get_pixel(60, 60).0, [255; 4]);
    let objects = &mut file["artifacts"][ART]["objects"];
    for key in [other, ellipse] {
        objects.as_object_mut().unwrap().shift_remove(key);
    }
    let vertices = json!([{"x":0,"y":0},{"x":1,"y":0},{"x":1,"y":1},{"x":0,"y":1}]);
    let edges = [CHILD, FRAME, ID, ART]
        .into_iter()
        .enumerate()
        .map(|(i, id)| {
            let j = (i + 1) % 4;
            json!({"id":id,"start":i,"end":j,"outgoing":vertices[i],"incoming":vertices[j]})
        })
        .collect::<Vec<_>>();
    let key = [CHILD, FRAME, ID, ART].join(",");
    objects[CHILD] = json!({"id":CHILD,"kind":"path","x":10,"y":10,"rotation":0,"width":100,"height":100,"fill":"#000000",
        "network":{"vertices":vertices,"edges":edges,"regionFills":{(&key):"#112233"}},"strokeWidth":0});
    assert_eq!(draw(&file).get_pixel(60, 60).0, [17, 34, 51, 255]);
    file["artifacts"][ART]["objects"][CHILD]["network"]["unfilledRegions"] = json!([key]);
    assert_eq!(draw(&file).get_pixel(60, 60).0, [255; 4]);
}

#[test]
fn export_extends_for_visible_overflow_and_effects_but_respects_clipping() {
    let (dir, mount) = mount("design");
    let path = dir.path().join("design").join(ID).join("manifest.json");
    let draw = |file: &Value| {
        fs::write(&path, file.to_string()).unwrap();
        let doc = mount.load(|| false).unwrap();
        let png = doc.png(&mount, None, 1.).unwrap();
        image::load_from_memory(&png).unwrap().into_rgba8()
    };
    let mut file: Value = serde_json::from_str(FILE).unwrap();
    let objects = &mut file["artifacts"][ART]["objects"];
    objects[FRAME] = json!({"id":FRAME,"kind":"frame","x":-25,"y":-30,
        "width":60,"height":40,"rotation":0,"fill":"#ffffff","clip":false,"children":[CHILD]});
    objects[CHILD] = json!({"id":CHILD,"kind":"rectangle","x":-20,"y":10,
        "width":10,"height":10,"rotation":0,"fill":"#ff0000",
        "effects":{"x":-6,"y":0,"blur":0,"color":"#0000ff"}});
    let image = draw(&file);
    assert_eq!(image.dimensions(), (92, 52));
    assert_eq!(image.get_pixel(3, 20).0, [0, 0, 255, 255]);
    assert_eq!(image.get_pixel(10, 20).0, [255, 0, 0, 255]);
    assert_eq!(image.get_pixel(45, 20).0, [255; 4]);
    file["artifacts"][ART]["objects"][CHILD]["visible"] = json!(false);
    assert_eq!(draw(&file).dimensions(), (60, 40));
    file["artifacts"][ART]["objects"][CHILD]["visible"] = json!(true);
    file["artifacts"][ART]["objects"][FRAME]["clip"] = json!(true);
    let clipped = draw(&file);
    assert_eq!(clipped.dimensions(), (60, 40));
    assert!(clipped.pixels().all(|pixel| pixel.0 == [255; 4]));
    let objects = &mut file["artifacts"][ART]["objects"];
    objects[FRAME]["clip"] = json!(false);
    objects[FRAME]["rotation"] = json!(90);
    let rotated = draw(&file);
    assert_eq!(rotated.dimensions(), (52, 92));
    assert_eq!(rotated.get_pixel(32, 10).0, [255, 0, 0, 255]);
    assert_eq!(rotated.get_pixel(32, 3).0, [0, 0, 255, 255]);
}

#[test]
fn exported_paths_keep_control_points_and_stroke_outside_the_editable_box() {
    let (dir, mount) = mount("design");
    let path = dir.path().join("design").join(ID).join("manifest.json");
    let mut file: Value = serde_json::from_str(FILE).unwrap();
    let objects = &mut file["artifacts"][ART]["objects"];
    objects.as_object_mut().unwrap().shift_remove(CHILD);
    let a = json!({"x":0,"y":0});
    let b = json!({"x":1,"y":1});
    objects[FRAME] = json!({"id":FRAME,"kind":"path","x":-40,"y":-10,
        "rotation":0,"width":100,"height":20,"fill":"#0055ff","closed":false,"strokeWidth":4,
        "nodes":[{"x":0,"y":0,"incoming":a,"outgoing":a},{"x":1,"y":1,"incoming":b,"outgoing":b}]});
    fs::write(&path, file.to_string()).unwrap();
    let doc = mount.load(|| false).unwrap();
    let png = doc.png(&mount, None, 1.).unwrap();
    let image = image::load_from_memory(&png).unwrap().into_rgba8();
    assert_eq!(image.dimensions(), (132, 52));
    assert_eq!(image.get_pixel(66, 26).0, [0, 85, 255, 255]);
}

#[test]
fn native_export_includes_overflowing_text_until_the_layer_is_truncated() {
    let (dir, mount) = mount("design");
    let path = dir.path().join("design").join(ID).join("manifest.json");
    let mut file: Value = serde_json::from_str(FILE).unwrap();
    let objects = &mut file["artifacts"][ART]["objects"];
    objects.as_object_mut().unwrap().shift_remove(CHILD);
    objects[FRAME] = json!({"id":FRAME,"kind":"text","x":-15,"y":20,
        "rotation":0,"width":200,"height":12,"fill":"#004488","fontSize":16,"lineHeight":24,
        "textVerticalAlign":"bottom","text":"One\nTwo"});
    let draw = |file: &Value| {
        fs::write(&path, file.to_string()).unwrap();
        let doc = mount.load(|| false).unwrap();
        let png = doc.png(&mount, None, 1.).unwrap();
        image::load_from_memory(&png).unwrap().into_rgba8()
    };
    let lines = draw(&file);
    assert_eq!(lines.dimensions(), (200, 48));
    let ink = |y| {
        lines
            .rows()
            .skip(y)
            .take(24)
            .flatten()
            .any(|p| p.0[0] < 100 && p.0[3] > 50)
    };
    assert!(ink(0) && ink(24));
    file["artifacts"][ART]["objects"][FRAME]["textTruncate"] = json!(true);
    assert_eq!(draw(&file).dimensions(), (200, 12));
}

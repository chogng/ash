use serde_json::Value;
use serde_json::json;

use super::Document;
use super::Edit;
use super::EditError;
use super::Error;
use super::Fields;
use super::Id;

const INPUT: &str = include_str!("../tests/fixtures/rotated-frame.json");
const RECT: &str = "11223344-1234-4888-9555-123456789012";
const FRAME: &str = "11223344-1234-4888-9555-123456789013";
const OTHER: &str = "11223344-1234-4888-9555-123456789011";
const ARTIFACT: &str = "11223344-1234-4888-9555-123456789015";

fn id(value: &str) -> Id {
    Id::try_from(value.to_owned()).unwrap()
}

fn translate(target: &str) -> Edit {
    Edit::Translate {
        id: id(target),
        dx: 12.0,
        dy: 0.0,
    }
}

#[test]
fn editor_and_tool_share_one_result_and_reopen() {
    let mut ui = Document::open(INPUT).unwrap();
    let mut tool = Document::open(INPUT).unwrap();
    assert_eq!(ui.serialized(), INPUT);
    assert!(ui.apply(&ui.version(), [translate(RECT)]).unwrap());
    let edit =
        json!([{"type":"update", "id":RECT, "fields":{"x":null,"y":18,"text":null,"font":null}}]);
    assert!(tool.apply_json(&tool.version(), &edit.to_string()).unwrap());
    assert_eq!(ui.serialized(), tool.serialized());
    let moved = Document::open(&ui.serialized()).unwrap();
    let shape = moved.shape(&id(RECT)).unwrap();
    assert_eq!((shape.x, shape.y), (20.0, 18.0));
    assert!(!moved.can_undo());
    assert_eq!(moved.serialized(), INPUT.replace("\"y\": 30", "\"y\": 18"));
}

#[test]
fn rejects_stale_edits_and_history_even_after_undo_or_reopen() {
    let mut doc = Document::open(INPUT).unwrap();
    let before = doc.version();
    doc.apply(&before, [translate(RECT)]).unwrap();
    let moved = doc.version();
    assert_eq!(doc.undo(&before), Err(Error::StaleVersion));
    assert!(doc.undo(&moved).unwrap());
    assert_eq!(doc.serialized(), INPUT);
    assert_eq!(
        doc.apply(&before, [translate(RECT)]),
        Err(Error::StaleVersion)
    );
    assert_eq!(doc.redo(&moved), Err(Error::StaleVersion));
    let mut new_doc = Document::open(INPUT).unwrap();
    assert_eq!(
        new_doc.apply(&before, [translate(RECT)]),
        Err(Error::StaleVersion)
    );
    assert!(doc.redo(&doc.version()).unwrap());
    assert_ne!(doc.version(), moved);
    assert!(doc.undo(&doc.version()).unwrap());
    doc.apply(&doc.version(), [translate(FRAME)]).unwrap();
    assert!(!doc.can_redo());
}

#[test]
fn rejected_and_unchanged_batches_leave_the_redo_branch_intact() {
    let mut doc = Document::open(INPUT).unwrap();
    doc.apply(&doc.version(), [translate(RECT)]).unwrap();
    doc.undo(&doc.version()).unwrap();
    let base = doc.version();
    let reset = Edit::Update {
        id: id(RECT),
        fields: Fields {
            y: Some(30.0),
            ..Fields::default()
        },
    };
    assert!(!doc.apply(&base, [translate(RECT), reset]).unwrap());
    assert_eq!(
        doc.apply(&base, [translate(RECT), translate(OTHER)]),
        Err(Error::InvalidEdit {
            index: 1,
            reason: EditError::MissingTarget
        })
    );
    assert_eq!(
        doc.apply(
            &base,
            [Edit::Translate {
                id: id(RECT),
                dx: f64::INFINITY,
                dy: 0.0
            }]
        ),
        Err(Error::InvalidEdit {
            index: 0,
            reason: EditError::InvalidShape
        })
    );
    for bad in [
        json!({"type":"update","id":RECT,"fields":{"width":0}}),
        json!({"type":"update","id":RECT,"fields":{"opacity":0.5}}),
        json!({"type":"update","id":RECT,"fields":{"font":12}}),
        json!({"type":"update","id":RECT,"fields":{"fill":"red"}}),
        json!({"type":"translate","id":RECT,"dx":1,"dy":2}),
        json!({"type":"add","id":FRAME,"shape":{"kind":"ellipse","bounds":{"x":0,"y":0,"width":1,"height":1},"fill":"#000000"}}),
        json!({"type":"add","id":OTHER,"parent":RECT,"shape":{"kind":"ellipse","bounds":{"x":0,"y":0,"width":1,"height":1},"fill":"#000000"}}),
    ] {
        let batch = json!([{"type":"update","id":RECT,"fields":{"y":50}},bad]);
        assert!(matches!(
            doc.apply_json(&base, &batch.to_string()),
            Err(Error::InvalidEdit { index: 1, .. })
        ));
    }
    assert_eq!(doc.version(), base);
    assert_eq!(doc.serialized(), INPUT);
    assert!(!doc.can_undo());
    assert!(doc.can_redo());
}

#[test]
fn later_operations_see_new_nodes_and_subtree_removal_is_atomic() {
    let mut doc = Document::open(INPUT).unwrap();
    let batch = json!([
        {"type":"add","id":OTHER,"parent":FRAME,"shape":{"kind":"ellipse","bounds":{"x":1,"y":2,"width":3,"height":4},"fill":"#000000"}},
        {"type":"update","id":OTHER,"fields":{"x":10.25,"fill":"#aabbccff"}},
        {"type":"remove","id":RECT}
    ]);
    doc.apply_json(&doc.version(), &batch.to_string()).unwrap();
    assert_eq!(doc.shape(&id(OTHER)).unwrap().x, 10.25);
    assert!(doc.shape(&id(RECT)).is_none());
    let edited = doc.serialized();
    doc.undo(&doc.version()).unwrap();
    assert_eq!(doc.serialized(), INPUT);
    assert!(!doc.can_undo());
    doc.redo(&doc.version()).unwrap();
    assert_eq!(doc.serialized(), edited);
    doc.apply(&doc.version(), [Edit::Remove { id: id(FRAME) }])
        .unwrap();
    assert!(doc.shape(&id(OTHER)).is_none());
    assert!(Document::open(&doc.serialized()).is_ok());
}

#[test]
fn rejects_unknown_data_and_broken_ownership_at_open() {
    let input: Value = serde_json::from_str(INPUT).unwrap();
    for (path, replacement) in [
        ("/schemaVersion".to_owned(), json!(3)),
        ("/documentId".to_owned(), json!("not-a-uuid")),
        ("/createdAt".to_owned(), Value::Null),
        ("/assets".to_owned(), json!({"file":{}})),
        (format!("/artifacts/{ARTIFACT}/roots"), json!([])),
        (format!("/artifacts/{ARTIFACT}/roots"), json!([FRAME, RECT])),
        (
            format!("/artifacts/{ARTIFACT}/objects/{FRAME}/children"),
            json!([FRAME]),
        ),
        (
            format!("/artifacts/{ARTIFACT}/objects/{FRAME}/children"),
            json!([OTHER]),
        ),
        (
            format!("/artifacts/{ARTIFACT}/objects/{RECT}/kind"),
            json!("text"),
        ),
        (
            format!("/artifacts/{ARTIFACT}/objects/{RECT}/id"),
            json!(FRAME),
        ),
    ] {
        let mut bad = input.clone();
        *bad.pointer_mut(&path).unwrap() = replacement;
        assert!(Document::open(&bad.to_string()).is_err(), "{path}");
    }
    let mut media = input;
    media["artifacts"][ARTIFACT]["objects"][RECT]["motion"] = json!({});
    assert!(Document::open(&media.to_string()).is_err());
}

#[test]
fn canonical_numbers_follow_json_stringify() {
    let input = INPUT
        .replace("\"x\": 20", "\"x\": -0.0")
        .replace("\"y\": 30", "\"y\": 1e-6");
    let expected = INPUT
        .replace("\"x\": 20", "\"x\": 0")
        .replace("\"y\": 30", "\"y\": 0.000001");
    assert_eq!(Document::open(&input).unwrap().serialized(), expected);
}

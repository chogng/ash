use super::submission_evidence;
use ash_protocol::ItemId;
use ash_protocol::ThreadItem;
use ash_protocol::ToolCallId;
use ash_protocol::ToolName;
use ash_protocol::TurnId;
use serde_json::json;

fn manifest(turn: &TurnId, id: &str) -> ThreadItem {
    ThreadItem::UserContext {
        client_id: None,
        item_id: ItemId::new(id).unwrap(),
        turn_id: turn.clone(),
        name: "Evidence".into(),
        content:
            json!({"schema":"ash.attempt-comparison.v1","role":"judge","evidence":[{"text":id}]})
                .to_string(),
        source_url: None,
    }
}

fn call(turn: &TurnId, id: &str, name: &str, is_error: bool) -> [ThreadItem; 2] {
    let tool_call_id = ToolCallId::new(id).unwrap();
    [
        ThreadItem::ToolCall {
            item_id: ItemId::new(format!("{id}-call")).unwrap(),
            turn_id: turn.clone(),
            tool_call_id: tool_call_id.clone(),
            name: ToolName::new(name).unwrap(),
            arguments_json: "{}".into(),
            binding: None,
        },
        ThreadItem::ToolResult {
            item_id: ItemId::new(format!("{id}-result")).unwrap(),
            turn_id: turn.clone(),
            tool_call_id,
            text: "{}".into(),
            content: None,
            is_error,
        },
    ]
}

const READ: &str = "read_attempt_comparison";
const COMPLETE: &str = "complete_attempt_comparison";

#[test]
fn submission_requires_one_frozen_manifest_in_the_current_turn() {
    let turn = TurnId::new("current").unwrap();
    let mut items = vec![manifest(&TurnId::new("other").unwrap(), "old")];
    items.extend(call(&turn, "read", READ, false));
    assert!(submission_evidence(&items, &turn).is_err());
    items.push(manifest(&turn, "frozen"));
    assert_eq!(
        submission_evidence(&items, &turn).unwrap()["evidence"][0]["text"],
        "frozen"
    );
    items.push(manifest(&turn, "duplicate"));
    assert!(submission_evidence(&items, &turn).is_err());
}

#[test]
fn submission_requires_a_matching_read_and_only_success_consumes_the_turn() {
    let turn = TurnId::new("current").unwrap();
    let other = TurnId::new("other").unwrap();
    let mut items = vec![manifest(&turn, "frozen")];
    items.extend(call(&other, "earlier", READ, false));
    items.extend(call(&turn, "failed", READ, true));
    let [read, _] = call(&turn, "read", READ, false);
    let [_, unrelated] = call(&turn, "unrelated", READ, false);
    items.extend([read, unrelated]);
    assert!(submission_evidence(&items, &turn).is_err());

    items.extend(call(&turn, "retry", READ, false));
    items.extend(call(&other, "previous", COMPLETE, false));
    items.extend(call(&turn, "invalid", COMPLETE, true));
    assert!(submission_evidence(&items, &turn).is_ok());
    items.extend(call(&turn, "valid", COMPLETE, false));
    assert!(submission_evidence(&items, &turn).is_err());
}

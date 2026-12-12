use super::ToolCallId;

#[test]
fn opaque_ids_round_trip_as_strings_without_normalization() {
    let raw = " call-甲_1 ";
    let id = ToolCallId::new(raw).unwrap();
    assert_eq!(id.as_str(), raw);
    assert_eq!(id.to_string(), raw);
    let value = serde_json::to_value(&id).unwrap();
    assert_eq!(value, raw);
    assert_eq!(serde_json::from_value::<ToolCallId>(value).unwrap(), id);
}

#[test]
fn blank_ids_are_rejected_at_construction_and_on_the_wire() {
    for raw in ["", " \t\n", "\u{3000}"] {
        let error = ToolCallId::new(raw).unwrap_err();
        assert_eq!(error.to_string(), "tool call ID must not be empty");
        assert!(serde_json::from_value::<ToolCallId>(raw.into()).is_err());
    }
}

#[test]
fn separate_cells_can_reuse_the_same_runtime_call_id() {
    let first = ToolCallId::new("exec-1").unwrap().code_mode_child("tool-1");
    let second = ToolCallId::new("exec-2").unwrap().code_mode_child("tool-1");
    assert_eq!(first.as_str(), "code-exec-1-tool-1");
    assert_ne!(first, second);
}

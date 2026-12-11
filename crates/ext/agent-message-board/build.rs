use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/message_board/tools.yaml",
            tool_set: Some("agent.collaboration"),
            bindings: &[("board_read", "board_read"), ("board_write", "board_write")],
        }],
    );
}

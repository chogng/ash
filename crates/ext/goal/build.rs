use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/goals/tools.yaml",
            tool_set: Some("agent.planning"),
            bindings: &[
                ("get_goal", "get_goal"),
                ("create_goal", "create_goal"),
                ("update_goal", "update_goal"),
            ],
        }],
    );
}

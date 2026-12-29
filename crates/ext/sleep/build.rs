use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/waiting/tools.yaml",
            tool_set: Some("agent.control"),
            bindings: &[
                ("curr_time", "curr_time"),
                ("sleep", "sleep"),
                ("update_up_next", "update_up_next"),
            ],
        }],
    );
}

use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/advisor/tools.yaml",
            tool_set: Some("agent.control"),
            bindings: &[("advisor", "advisor")],
        }],
    );
}

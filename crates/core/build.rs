use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/code_mode/tools.yaml",
            tool_set: None,
            bindings: &[("exec", "exec"), ("wait", "wait")],
        }],
    );
}

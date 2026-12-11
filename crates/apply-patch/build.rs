use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/files/tools.yaml",
            tool_set: Some("core.files"),
            bindings: &[("apply_patch", "apply_patch")],
        }],
    );
}

use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/images/tools.yaml",
            tool_set: Some("core.images"),
            bindings: &[("imagegen", "imagegen")],
        }],
    );
}

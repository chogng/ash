use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/web/tools.yaml",
            tool_set: Some("core.web"),
            bindings: &[("web_search", "web_search")],
        }],
    );
}

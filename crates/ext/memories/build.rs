use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/memories/tools.yaml",
            tool_set: Some("core.memory"),
            bindings: &[
                ("memories-scopes", "memories_scopes"),
                ("memories-search", "memories_search"),
                ("memories-read", "memories_read"),
                ("memories-save", "memories_save"),
            ],
        }],
    );
}

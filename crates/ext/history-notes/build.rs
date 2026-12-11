use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[
            Source {
                path: "tools/history/tools.yaml",
                tool_set: Some("core.memory"),
                bindings: &[
                    ("history_list", "history_list"),
                    ("history_read", "history_read"),
                    ("history_search", "history_search"),
                ],
            },
            Source {
                path: "tools/notes/tools.yaml",
                tool_set: Some("core.memory"),
                bindings: &[
                    ("notes_list", "notes_list"),
                    ("notes_read", "notes_read"),
                    ("notes_search", "notes_search"),
                    ("notes_write", "notes_write"),
                ],
            },
        ],
    );
}

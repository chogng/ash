use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/process/tools.yaml",
            tool_set: Some("core.execution"),
            bindings: &[("shell-command", "shell_command")],
        }],
    );
}

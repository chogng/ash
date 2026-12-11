use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/skills/tools.yaml",
            tool_set: Some("core.skills"),
            bindings: &[("skills-read", "skills_read")],
        }],
    );
}

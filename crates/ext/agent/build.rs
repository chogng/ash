use ash_tool_catalog::Source;

fn main() {
    ash_tool_catalog::write_descriptions(
        "tool_descriptions.rs",
        &[Source {
            path: "tools/collaboration/tools.yaml",
            tool_set: Some("agent.collaboration"),
            bindings: &[
                ("spawn_agent", "spawn_agent"),
                ("send_agent_message", "send_agent_message"),
                ("wait_agent", "wait_agent"),
                ("team_post_message", "team_post_message"),
                ("team_read_messages", "team_read_messages"),
            ],
        }],
    );
}

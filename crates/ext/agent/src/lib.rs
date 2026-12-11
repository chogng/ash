//! Agent selection and execution over the shared Thread owner.
mod selection;
mod tool;
pub use selection::AgentLaunch;
pub use selection::ResolvedAgentSelection;
pub use selection::resolve_agent_selection;
pub use selection::resolve_configured_agent;
pub use selection::resolve_launched_agent;
pub use tool::MultiAgentToolService;
pub use tool::SEND_AGENT_MESSAGE_TOOL_NAME;
pub use tool::SPAWN_AGENT_TOOL_NAME;
pub use tool::WAIT_AGENT_TOOL_NAME;

/// Supplies current, authorized role and instruction catalogs for a Session.
/// Hosts must omit sources whose directory grant has been revoked.
pub trait AgentCatalogProvider: Send + Sync {
    fn role_catalogs_for(
        &self,
        session_id: &protocol::SessionId,
        selection: &protocol::AgentRoleSelection,
    ) -> Vec<std::sync::Arc<agent_roles::AgentRoleCatalogSnapshot>>;
    fn instruction_snapshots_for(
        &self,
        session_id: &protocol::SessionId,
    ) -> Vec<std::sync::Arc<instructions::InstructionCatalogSnapshot>>;
}

/// Resolves a current project member only for sessions belonging to its active Code project.
pub trait ProjectAgentResolver: Send + Sync {
    fn member(
        &self,
        project: &protocol::ProjectId,
        session: &protocol::SessionId,
        member: &protocol::AgentId,
    ) -> Result<ash_teams::TeamMember, core_api::CoreError>;
}

#[deny(dead_code)]
mod tool_descriptions {
    include!(concat!(env!("OUT_DIR"), "/tool_descriptions.rs"));
}

mod agent;
mod editor_extension;
mod model;
mod validation;

pub use agent::AGENT_MCP_PATH;
pub use agent::AgentMcpServer;
pub use agent::AgentStdioOptions;
pub use agent::DesktopAccess;
pub use agent::InlineMcp;
pub use agent::MAX_MCP_DEFINITION_BYTES;
pub use agent::PLUGIN_SCHEMA;
pub use agent::agent_mcp_servers;
pub use editor_extension::EditorExtensionActivationEvent;
pub use editor_extension::EditorExtensionApi;
pub use editor_extension::EditorExtensionCapability;
pub use editor_extension::EditorExtensionContribution;
pub use editor_extension::EditorExtensionRuntimeApiVersion;
pub use model::{
    AshVersionRequirement, AssetContribution, ConnectorContribution, ContributionKind,
    ContributionReference, CredentialKind, CredentialSlot, DeclarativeExtensionContribution,
    DirectoryAccess, InvalidContributionReference, InvalidManifestLocalId, InvalidNetworkHost,
    InvalidVersionRequirement, ManifestLocalId, McpServerContribution, NetworkHost, Permission,
    PluginCompatibility, PluginContributions, PluginManifest, SkillContribution,
};

pub const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;

pub use editor_extension::EditorExtensionRuntime;
pub use model::ExtensionUiTarget;
pub use validation::validate_release_metadata;

//! MCP configuration projection, live session ownership, and agent-tool policy integration.

mod auth;
mod chat;
mod child_launcher;
mod composition;
mod connector;
mod control;
#[cfg(windows)]
mod desktop;
mod document_control;
mod elicitation;
mod plugin;
mod plugin_process;
mod plugin_tools;
mod remote_stdio;
mod runtime;
mod status;
mod stdio_executor;
mod stdio_server_launcher;
mod updates;

pub use auth::McpConnectorOAuth;
pub use auth::McpOAuthAuthorization;
pub use auth::McpOAuthChallenge;
pub use auth::McpOAuthCompleteRequest;
pub use auth::McpOAuthCredential;
pub use auth::McpOAuthCredentialReplacement;
pub use auth::McpOAuthError;
pub use auth::McpOAuthErrorKind;
pub use auth::McpOAuthExchangeRequest;
pub use auth::McpOAuthFlowId;
pub use auth::McpOAuthOptions;
pub use auth::McpOAuthProvider;
pub use auth::McpOAuthRefreshRequest;
pub use auth::McpOAuthRevokeRequest;
pub use auth::McpOAuthService;
pub use auth::McpOAuthStartRequest;
pub use auth::McpOAuthTarget;
pub use auth::McpOAuthTransports;
pub use chat::McpChatProviders;
pub use composition::McpAuthentication;
pub use composition::McpToolComposition;
pub use composition::McpToolCompositionError;
pub use composition::compose_mcp_tools;
pub use composition::compose_mcp_tools_at_generation_with_runtime_intents_and_updates;
pub use composition::compose_mcp_tools_at_generation_with_updates;
pub use composition::compose_mcp_tools_with_connectors;
pub use composition::compose_mcp_tools_with_connectors_and_runtime_intents_and_updates;
pub use composition::compose_mcp_tools_with_connectors_and_updates;
pub use composition::compose_mcp_tools_with_updates;
pub use connector::BuiltInHttpConnector;
pub use connector::BuiltInToolOwner;
pub use connector::ConnectorMcpRuntimeError;
pub use connector::ConnectorMcpRuntimeProvider;
pub use connector::RuntimeInvocationFence;
pub use connector::RuntimeInvocationLease;
pub use connector::StandaloneMcpServer;
pub use connector::connector_mcp_server_id;
pub use control::McpRuntimeControl;
pub use plugin::PluginConnectorMcpRuntimeProvider;
pub use plugin_tools::PluginTool;
pub use status::{
    McpRuntimeStatusSnapshot, McpServerRuntimeIntent, McpServerRuntimeState, McpServerRuntimeStatus,
};
pub use updates::McpCatalogUpdateSubscription;
pub use updates::McpCatalogUpdates;

mod extension_packages;
pub use extension_packages::ExtensionsConnectorCatalog;
pub use extension_packages::combined_provider;

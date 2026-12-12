mod account_mcp;
pub(crate) mod agent_tools;
mod runtime;

use std::path::PathBuf;

pub(crate) use account_mcp::GitHubAccountMcp;
pub(crate) use runtime::GitHubExtensionRuntime;
pub(crate) use runtime::ID;

pub(crate) fn product_executable() -> Option<PathBuf> {
    let installation = ash_install_context::InstallContext::current();
    Some(
        installation
            .package_layout()?
            .binary_directory()
            .join(if cfg!(windows) {
                "ash-github-extension.exe"
            } else {
                "ash-github-extension"
            }),
    )
}

pub(crate) const APP: ash_connectors::App = ash_connectors::App {
    id: ID,
    packages: &["ash.github@ash", "marketplace.github@ash"],
    tool_set: agent_tools::TOOL_SET,
    native_tools: || agent_tools::permission_tools().collect(),
    owns_native: agent_tools::owns_native,
};

const SERVER_ID: &str = "builtin:ash.github:mcp:github";
const CONNECTOR_ID: &str = "builtin:ash.github:connector:github";

pub(crate) fn mcp_connector(
    policy: std::sync::Arc<ash_core_plugins::EditorExtensionPolicy>,
) -> Result<ash_mcp_extension::BuiltInHttpConnector, String> {
    let manifest: serde_json::Value =
        serde_json::from_str(include_str!("../../../extensions/github/package.json"))
            .map_err(|error| error.to_string())?;
    let mcp = &manifest["ashAgentPlugin"]["connector"]["mcp"];
    let id = mcp["connectorId"]
        .as_str()
        .ok_or("Missing GitHub MCP connector ID")?;
    let url = mcp["url"].as_str().ok_or("Missing GitHub MCP endpoint")?;
    if id != CONNECTOR_ID {
        return Err("Invalid GitHub MCP declaration".into());
    }
    let definition = connectors::ConnectorDefinition::new(
        connectors::ConnectorId::new(id).map_err(|error| error.to_string())?,
        "GitHub",
        url,
        connectors::ConnectorRuntimeBinding::mcp_server(SERVER_ID)
            .map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    ash_mcp_extension::BuiltInHttpConnector::new(definition, ID, policy, url)
        .map_err(|error| error.to_string())
}

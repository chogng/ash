pub(crate) mod agent_tools;
mod runtime;

use std::path::PathBuf;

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

pub(crate) const MARKETPLACE_ID: &str = "marketplace.github@ash";
const CONNECTOR_ID: &str = "builtin:ash.github:connector:github";

/// A host with GitHub account support owns sign-in, including while signed out.
/// Never turn a revoked account or a disabled provider into another login route.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum GitHubRoute {
    Account,
    Mcp,
}

impl GitHubRoute {
    pub(crate) fn for_host(has_account_provider: bool) -> Self {
        if has_account_provider {
            Self::Account
        } else {
            Self::Mcp
        }
    }

    pub(crate) fn connector_id(self) -> Option<&'static str> {
        match self {
            Self::Account => None,
            Self::Mcp => Some(CONNECTOR_ID),
        }
    }
}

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
        connectors::ConnectorRuntimeBinding::mcp_server("builtin:ash.github:mcp:github")
            .map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    ash_mcp_extension::BuiltInHttpConnector::new(definition, ID, policy, url)
        .map_err(|error| error.to_string())
}

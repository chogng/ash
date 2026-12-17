use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::fmt;

use crate::ConnectorConnectionState;
use crate::ConnectorConnectionUpdate;
use crate::ConnectorDefinition;
use crate::ConnectorError;
use crate::ConnectorId;
use crate::ConnectorRuntimeBinding;
use crate::ConnectorSnapshot;
use crate::ConnectorSnapshotGeneration;
use ash_core_plugins::InstalledPluginPackage;
use ash_core_plugins::LocalPluginPackage;
use ash_core_plugins::PluginActivationSnapshot;
use ash_plugin::PluginManifest;
use ash_tools::CapabilityDiscoveryId;
use ash_tools::CapabilityDiscoverySnapshot;
use ash_tools::DiscoverableCapability;
use ash_tools::DiscoverableConnectorInfo;
use ash_tools::DiscoveryAction;
use ash_tools::DiscoveryValueError;
use ash_utils_plugins::PluginPackageId;
use ash_utils_plugins::plugin_namespace::PLUGIN_MANIFEST_PATH;

/// Plugin-projected Connector definitions plus their backend-neutral domain snapshot.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConnectorCatalog {
    snapshot: ConnectorSnapshot,
    provider_plugins: BTreeMap<ConnectorId, PluginPackageId>,
}

// A local HTTP connector can also take a manually supplied token. Only the
// package's matching OAuth declaration opts it in to browser discovery.
fn declares_oauth(
    package: &InstalledPluginPackage,
    connector: &ash_plugin::ConnectorContribution,
) -> bool {
    let Ok(path) = ash_plugin::PluginPath::new(format!("connectors/{}.json", connector.id)) else {
        return false;
    };
    let Ok(data) = package.read_utf8_file(&path, 64 * 1024) else {
        return false;
    };
    crate::declaration::parse_connector_declaration(data.as_bytes()).is_ok_and(|descriptor| {
        descriptor.id == connector.id.as_str()
            && descriptor.authentication.as_deref() == Some("oauth")
            && descriptor.mcp_server.as_deref() == Some(connector.mcp_server.as_str())
    })
}

impl ConnectorCatalog {
    /// Projects exact packages selected by one immutable Plugin activation generation.
    pub fn from_activation(
        activation: &PluginActivationSnapshot,
    ) -> Result<Self, ConnectorCatalogError> {
        let generation = ConnectorSnapshotGeneration::new(activation.generation());
        Self::from_manifest_revisions(
            generation,
            activation.packages().iter().map(|package| {
                (
                    package.manifest(),
                    package.package_digest().as_str().to_owned(),
                    Some(package),
                )
            }),
        )
    }

    /// Projects validated Plugin connector declarations without connecting accounts or starting MCP.
    pub fn from_manifests<'a>(
        generation: ConnectorSnapshotGeneration,
        manifests: impl IntoIterator<Item = &'a PluginManifest>,
    ) -> Result<Self, ConnectorCatalogError> {
        Self::from_manifest_revisions(
            generation,
            manifests.into_iter().map(|manifest| {
                (
                    manifest,
                    format!("manifest:{}@{}", manifest.id, manifest.version),
                    None,
                )
            }),
        )
    }

    /// Projects exact validated Plugin packages and binds authorization to package content.
    pub fn from_packages<'a>(
        generation: ConnectorSnapshotGeneration,
        packages: impl IntoIterator<Item = &'a LocalPluginPackage>,
    ) -> Result<Self, ConnectorCatalogError> {
        Self::from_manifest_revisions(
            generation,
            packages.into_iter().map(|package| {
                (
                    package.manifest(),
                    package.package_digest().as_str().to_string(),
                    None,
                )
            }),
        )
    }

    fn from_manifest_revisions<'a>(
        generation: ConnectorSnapshotGeneration,
        sources: impl IntoIterator<
            Item = (
                &'a PluginManifest,
                String,
                Option<&'a InstalledPluginPackage>,
            ),
        >,
    ) -> Result<Self, ConnectorCatalogError> {
        let mut definitions = Vec::new();
        let mut provider_plugins = BTreeMap::new();
        for (manifest, authorization_revision, package) in sources {
            if manifest.contributions.connectors.is_empty() {
                continue;
            }
            let mut servers = BTreeMap::new();
            let mut inline_oauth = None;
            if let Some(package) = package
                && let Some(server) = manifest
                    .contributions
                    .mcp_servers
                    .iter()
                    .find(|server| server.definition.as_str() == ash_plugin::AGENT_MCP_PATH)
            {
                let config = package
                    .read_utf8_file(&server.definition, ash_plugin::MAX_MCP_DEFINITION_BYTES)
                    .map_err(|error| ConnectorCatalogError(error.to_string()))?;
                let path = ash_plugin::PluginPath::new(PLUGIN_MANIFEST_PATH).expect("fixed path");
                let plugin = package
                    .read_utf8_file(&path, ash_plugin::MAX_MANIFEST_BYTES)
                    .map_err(|error| ConnectorCatalogError(error.to_string()))?;
                let plugin = serde_json::from_str(&plugin)
                    .map_err(|e| ConnectorCatalogError(e.to_string()))?;
                if let Some(bindings) =
                    ash_plugin::InlineMcp::from_package(&plugin, config.as_bytes())
                        .map_err(|e| ConnectorCatalogError(e.to_string()))?
                {
                    servers = bindings.servers;
                    inline_oauth = Some(bindings.oauth);
                } else {
                    servers = ash_plugin::agent_mcp_servers(config.as_bytes());
                }
            }
            for connector in &manifest.contributions.connectors {
                let id = ConnectorId::new(format!("{}:connector:{}", manifest.id, connector.id))?;
                let definition = ConnectorDefinition::new(
                    id.clone(),
                    connector.display_name.clone(),
                    connector.description.clone(),
                    ConnectorRuntimeBinding::mcp_server(
                        ash_utils_plugins::mcp_connector::plugin_mcp_server_id(
                            &manifest.id,
                            connector.mcp_server.as_str(),
                        ),
                    )?,
                )?
                .with_authorization_revision(authorization_revision.clone())?;
                let definition = match servers.get(&connector.mcp_server) {
                    Some(ash_plugin::AgentMcpServer::Http(resource))
                        if inline_oauth.as_ref().map_or_else(
                            || package.is_some_and(|package| declares_oauth(package, connector)),
                            |bindings| bindings.get(&connector.id) == Some(&connector.mcp_server),
                        ) =>
                    {
                        definition.with_mcp_oauth_resource(resource.clone())?
                    }
                    _ => definition,
                };
                definitions.push(definition);
                if provider_plugins.insert(id, manifest.id.clone()).is_some() {
                    return Err(ConnectorCatalogError(
                        "duplicate Plugin connector identity".into(),
                    ));
                }
            }
        }
        Ok(Self {
            snapshot: ConnectorSnapshot::new(generation, definitions)?,
            provider_plugins,
        })
    }

    pub fn snapshot(&self) -> &ConnectorSnapshot {
        &self.snapshot
    }

    pub fn provider_plugin(&self, id: &ConnectorId) -> Option<&PluginPackageId> {
        self.provider_plugins.get(id)
    }

    /// Applies a host-authoritative connection update to the backend-neutral snapshot.
    pub fn with_connection_update(
        mut self,
        generation: ConnectorSnapshotGeneration,
        id: &ConnectorId,
        update: ConnectorConnectionUpdate,
    ) -> Result<Self, ConnectorCatalogError> {
        self.snapshot = self
            .snapshot
            .with_connection_update(generation, id, update)?;
        Ok(self)
    }

    /// Returns MCP declaration identities whose Connector account is currently ready.
    pub fn ready_mcp_server_ids(&self) -> BTreeSet<&str> {
        self.snapshot
            .ready_entries()
            .filter_map(|entry| entry.definition().runtime_binding().mcp_server_id())
            .collect()
    }

    /// Projects disconnected Connectors into catalog discovery without creating executable tools.
    pub fn discovery_snapshot(&self) -> Result<CapabilityDiscoverySnapshot, DiscoveryValueError> {
        let candidates = self
            .snapshot
            .entries()
            .iter()
            .filter(|entry| {
                matches!(
                    entry.connection().state(),
                    ConnectorConnectionState::Disconnected
                        | ConnectorConnectionState::ReauthorizationRequired { .. }
                )
            })
            .map(|entry| {
                let definition = entry.definition();
                DiscoverableCapability::Connector(DiscoverableConnectorInfo {
                    id: CapabilityDiscoveryId::new(definition.id().to_string())
                        .expect("validated connector ID is non-empty"),
                    display_name: definition.display_name().to_string(),
                    description: definition.description().to_string(),
                    action: DiscoveryAction::Connect,
                })
            })
            .collect();
        CapabilityDiscoverySnapshot::new(self.snapshot.generation().get(), candidates)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConnectorCatalogError(String);

impl From<ConnectorError> for ConnectorCatalogError {
    fn from(error: ConnectorError) -> Self {
        Self(error.to_string())
    }
}

impl fmt::Display for ConnectorCatalogError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ConnectorCatalogError {}

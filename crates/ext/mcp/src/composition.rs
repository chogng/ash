use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_config::{
    ConfigGeneration, McpCredentialBinding, McpServerEnablement, McpServerId, McpTransportConfig,
    ResolvedConfig,
};
use ash_core::ToolAuthorization;
use ash_core::ToolService;
use ash_mcp::{
    McpCallError, McpRuntimeOptions, McpServerDefinition, McpServerTransport, McpSessionFactory,
    McpStartupPolicy,
};
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionReviewPhase;
use ash_protocol::ActionSource;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ContentPart;
use ash_protocol::ToolSourceProvenance;
use ash_protocol::{ToolCall, ToolDefinition, ToolExecutionOutput, ToolName};
use ash_rmcp_client::{BearerToken, StdioServerCommand, StreamableHttpServer};
use ash_secrets::SecretKey;
use ash_secrets::SecretStore;
use ash_tools::{ToolContent, ToolOutput, ToolOutputStatus};
use connectors::ConnectorAuthority;
use connectors::ConnectorConnectionGeneration;
use connectors::ConnectorDefinitionDigest;
use connectors::ConnectorId;
use core_api::ActionPolicyService;
use core_api::CoreError;
use serde_json::json;

use crate::auth::project_runtime_credential;
use crate::connector::ConnectorMcpRuntimeProvider;
use crate::connector::RuntimeInvocationFence;
use crate::connector::StandaloneMcpServer;
use crate::connector::materialize_connector_servers;
use crate::plugin_tools::PluginTool;
use crate::runtime::McpPreparedCall;
use crate::runtime::McpRuntimeOwner;
use crate::runtime::McpRuntimeOwnerError;
use crate::status::{McpRuntimeStatusSnapshot, McpServerRuntimeIntent};
use crate::updates::McpCatalogUpdates;

const MCP_POLICY_REVISION: &str = "mcp-user-approval-v1";

#[derive(Clone)]
pub(crate) enum McpInvocationTransport {
    Stdio {
        executable: String,
    },
    Executor {
        environment: String,
        incarnation: String,
    },
    StreamableHttp,
}

#[derive(Clone)]
pub(crate) struct ConnectorInvocationFence {
    pub authority: ConnectorAuthority,
    pub connector_id: ConnectorId,
    pub connection_generation: ConnectorConnectionGeneration,
    pub definition_digest: ConnectorDefinitionDigest,
}

#[derive(Clone)]
pub(crate) struct McpInvocationAuthority {
    pub display_name: String,
    pub transport: McpInvocationTransport,
    pub connector_fence: Option<Arc<ConnectorInvocationFence>>,
    pub runtime_fence: Option<Arc<dyn RuntimeInvocationFence>>,
}

impl McpInvocationAuthority {
    pub(crate) fn file_tools(&self) -> Option<&BTreeMap<String, ash_plugin::DirectoryAccess>> {
        self.runtime_fence
            .as_ref()?
            .installed_tool_owner()?
            .file_tools
            .as_ref()
    }

    fn connector_lease(&self) -> Result<Option<connectors::ConnectorInvocationLease>, CoreError> {
        self.connector_fence
            .as_ref()
            .map(|fence| {
                fence
                    .authority
                    .acquire_runtime_invocation(
                        &fence.connector_id,
                        fence.connection_generation,
                        &fence.definition_digest,
                    )
                    .ok_or_else(|| {
                        CoreError::Policy(format!(
                            "Connector was disconnected before MCP dispatch: {}",
                            fence.connector_id
                        ))
                    })
            })
            .transpose()
    }
}

struct OAuthInvocationFence(Arc<ash_rmcp_client::HttpCredentialScope>);

#[async_trait::async_trait]
impl RuntimeInvocationFence for OAuthInvocationFence {
    fn authorizes(&self) -> bool {
        !self.0.is_closed()
    }

    async fn acquire(&self) -> Option<Box<dyn crate::connector::RuntimeInvocationLease>> {
        self.0
            .acquire()
            .map(|lease| Box::new(lease) as Box<dyn crate::connector::RuntimeInvocationLease>)
    }
}

impl crate::connector::RuntimeInvocationLease for ash_rmcp_client::HttpCredentialLease {}

/// Credential authority used by direct Config MCP servers; Connector accounts keep their own owner.
pub struct McpAuthentication {
    pub secrets: Arc<dyn SecretStore>,
    pub oauth: Arc<crate::auth::McpOAuthService>,
    /// Contributions already authenticated by a product account provider.
    pub account_servers: Vec<StandaloneMcpServer>,
}

pub struct McpToolComposition {
    /// Exact running server IDs mapped to the owning package's tool scope.
    pub package_tool_sets: BTreeMap<String, String>,
    pub plugin_tools: Arc<BTreeMap<String, PluginTool>>,
    pub chat_providers: crate::McpChatProviders,
    pub tools: Arc<dyn ToolService>,
    pub policy: Arc<dyn ActionPolicyService>,
    pub status: McpRuntimeStatusSnapshot,
}

/// Resolves enabled MCP declarations into one live tool service and its exact approval policy.
pub async fn compose_mcp_tools(
    config: &ResolvedConfig,
    generation: ConfigGeneration,
) -> Result<Option<McpToolComposition>, McpToolCompositionError> {
    let (definitions, authorities) =
        materialize_servers(config, None, &BTreeMap::new(), None).await?;
    if definitions.is_empty() {
        return Ok(None);
    }
    let catalog_generation = generation
        .get()
        .checked_add(1)
        .ok_or_else(|| McpToolCompositionError("MCP catalog generation overflow".into()))?;
    start_mcp_tools(definitions, authorities, catalog_generation, None)
        .await
        .map(Some)
}

/// Resolves enabled MCP declarations and publishes tool-list invalidations to the host.
pub async fn compose_mcp_tools_with_updates(
    config: &ResolvedConfig,
    generation: ConfigGeneration,
    updates: McpCatalogUpdates,
) -> Result<Option<McpToolComposition>, McpToolCompositionError> {
    let (definitions, authorities) =
        materialize_servers(config, None, &BTreeMap::new(), None).await?;
    if definitions.is_empty() {
        return Ok(None);
    }
    let catalog_generation = generation
        .get()
        .checked_add(1)
        .ok_or_else(|| McpToolCompositionError("MCP catalog generation overflow".into()))?;
    start_mcp_tools_with_updates(
        definitions,
        authorities,
        catalog_generation,
        None,
        Some(updates),
    )
    .await
    .map(Some)
}

/// Resolves enabled MCP declarations at one host-owned reconcile generation.
pub async fn compose_mcp_tools_at_generation_with_updates(
    config: &ResolvedConfig,
    catalog_generation: u64,
    updates: McpCatalogUpdates,
) -> Result<Option<McpToolComposition>, McpToolCompositionError> {
    if catalog_generation == 0 {
        return Err(McpToolCompositionError(
            "MCP catalog generation must be non-zero".into(),
        ));
    }
    let (definitions, authorities) =
        materialize_servers(config, None, &BTreeMap::new(), None).await?;
    if definitions.is_empty() {
        return Ok(None);
    }
    start_mcp_tools_with_updates(
        definitions,
        authorities,
        catalog_generation,
        None,
        Some(updates),
    )
    .await
    .map(Some)
}

/// Resolves enabled MCP declarations plus process-local lifecycle overrides.
pub async fn compose_mcp_tools_at_generation_with_runtime_intents_and_updates(
    config: &ResolvedConfig,
    catalog_generation: u64,
    runtime_intents: &BTreeMap<McpServerId, McpServerRuntimeIntent>,
    updates: McpCatalogUpdates,
) -> Result<Option<McpToolComposition>, McpToolCompositionError> {
    if catalog_generation == 0 {
        return Err(McpToolCompositionError(
            "MCP catalog generation must be non-zero".into(),
        ));
    }
    let (definitions, authorities) =
        materialize_servers(config, None, runtime_intents, None).await?;
    if definitions.is_empty() {
        return Ok(None);
    }
    start_mcp_tools_with_updates(
        definitions,
        authorities,
        catalog_generation,
        None,
        Some(updates),
    )
    .await
    .map(Some)
}

/// Composes user-configured MCP servers with the exact ready Connector authority projection.
///
/// `catalog_generation` is owned by the host reconcile loop and must advance whenever either its
/// Config or Connector inputs change. The runtime provider is the Plugin activation boundary that
/// materializes each referenced MCP declaration with its connection-time credential.
pub async fn compose_mcp_tools_with_connectors(
    config: &ResolvedConfig,
    catalog_generation: u64,
    connector_authority: ConnectorAuthority,
    secrets: Arc<dyn SecretStore>,
    provider: Arc<dyn ConnectorMcpRuntimeProvider>,
) -> Result<Option<McpToolComposition>, McpToolCompositionError> {
    if catalog_generation == 0 {
        return Err(McpToolCompositionError(
            "MCP catalog generation must be non-zero".into(),
        ));
    }
    let (mut definitions, mut authorities) =
        materialize_servers(config, Some(secrets.as_ref()), &BTreeMap::new(), None).await?;
    materialize_standalone_plugin_servers(
        provider.as_ref(),
        Vec::new(),
        &mut definitions,
        &mut authorities,
    )?;
    let connectors =
        materialize_connector_servers(connector_authority, secrets.as_ref(), provider.as_ref())?;
    for server in connectors.authorities.keys() {
        if authorities.contains_key(server) {
            return Err(McpToolCompositionError(format!(
                "MCP server identity is declared by Config and a Connector: {server}"
            )));
        }
    }
    definitions.extend(connectors.definitions);
    authorities.extend(connectors.authorities);
    if definitions.is_empty() {
        return Ok(None);
    }
    start_mcp_tools(definitions, authorities, catalog_generation, None)
        .await
        .map(Some)
}

/// Composes Config and ready Connector MCP servers with host-visible catalog invalidations.
pub async fn compose_mcp_tools_with_connectors_and_updates(
    config: &ResolvedConfig,
    catalog_generation: u64,
    connector_authority: ConnectorAuthority,
    secrets: Arc<dyn SecretStore>,
    provider: Arc<dyn ConnectorMcpRuntimeProvider>,
    updates: McpCatalogUpdates,
) -> Result<Option<McpToolComposition>, McpToolCompositionError> {
    if catalog_generation == 0 {
        return Err(McpToolCompositionError(
            "MCP catalog generation must be non-zero".into(),
        ));
    }
    let (mut definitions, mut authorities) =
        materialize_servers(config, Some(secrets.as_ref()), &BTreeMap::new(), None).await?;
    materialize_standalone_plugin_servers(
        provider.as_ref(),
        Vec::new(),
        &mut definitions,
        &mut authorities,
    )?;
    let connectors =
        materialize_connector_servers(connector_authority, secrets.as_ref(), provider.as_ref())?;
    for server in connectors.authorities.keys() {
        if authorities.contains_key(server) {
            return Err(McpToolCompositionError(format!(
                "MCP server identity is declared by Config and a Connector: {server}"
            )));
        }
    }
    definitions.extend(connectors.definitions);
    authorities.extend(connectors.authorities);
    if definitions.is_empty() {
        return Ok(None);
    }
    start_mcp_tools_with_updates(
        definitions,
        authorities,
        catalog_generation,
        None,
        Some(updates),
    )
    .await
    .map(Some)
}

/// Resolves Config, Plugin and ready Connector MCP servers with process-local lifecycle overrides.
pub async fn compose_mcp_tools_with_connectors_and_runtime_intents_and_updates(
    config: &ResolvedConfig,
    catalog_generation: u64,
    runtime_intents: &BTreeMap<McpServerId, McpServerRuntimeIntent>,
    connector_authority: ConnectorAuthority,
    authentication: McpAuthentication,
    provider: Arc<dyn ConnectorMcpRuntimeProvider>,
    updates: McpCatalogUpdates,
) -> Result<Option<McpToolComposition>, McpToolCompositionError> {
    if catalog_generation == 0 {
        return Err(McpToolCompositionError(
            "MCP catalog generation must be non-zero".into(),
        ));
    }
    let secrets = &authentication.secrets;
    let (mut definitions, mut authorities) = materialize_servers(
        config,
        Some(secrets.as_ref()),
        runtime_intents,
        Some(&authentication.oauth),
    )
    .await?;
    materialize_standalone_plugin_servers(
        provider.as_ref(),
        authentication.account_servers,
        &mut definitions,
        &mut authorities,
    )?;
    let connectors =
        materialize_connector_servers(connector_authority, secrets.as_ref(), provider.as_ref())?;
    for server in connectors.authorities.keys() {
        if authorities.contains_key(server) {
            return Err(McpToolCompositionError(format!(
                "MCP server identity is declared by Config and a Connector: {server}"
            )));
        }
    }
    definitions.extend(connectors.definitions);
    authorities.extend(connectors.authorities);
    if definitions.is_empty() {
        return Ok(None);
    }
    start_mcp_tools_with_updates(
        definitions,
        authorities,
        catalog_generation,
        None,
        Some(updates),
    )
    .await
    .map(Some)
}

fn materialize_standalone_plugin_servers(
    provider: &dyn ConnectorMcpRuntimeProvider,
    account_servers: Vec<StandaloneMcpServer>,
    definitions: &mut Vec<McpServerDefinition>,
    authorities: &mut BTreeMap<McpServerId, McpInvocationAuthority>,
) -> Result<(), McpToolCompositionError> {
    for standalone in provider
        .standalone_servers()
        .map_err(|error| McpToolCompositionError::new(error.to_string()))?
        .into_iter()
        .chain(account_servers)
    {
        let (definition, runtime_fence) = standalone.into_parts();
        let server_id = definition.id().clone();
        let display_name = definition.display_name().to_string();
        let transport = match definition.transport() {
            McpServerTransport::Stdio(command) => McpInvocationTransport::Stdio {
                executable: command.program().to_string_lossy().into_owned(),
            },
            McpServerTransport::StreamableHttp(_) => McpInvocationTransport::StreamableHttp,
        };
        if authorities
            .insert(
                server_id,
                McpInvocationAuthority {
                    display_name,
                    transport,
                    connector_fence: None,
                    runtime_fence,
                },
            )
            .is_some()
        {
            return Err(McpToolCompositionError::new(
                "MCP server identity is declared by Config and a Plugin",
            ));
        }
        definitions.push(definition);
    }
    Ok(())
}

async fn start_mcp_tools(
    definitions: Vec<McpServerDefinition>,
    authorities: BTreeMap<McpServerId, McpInvocationAuthority>,
    catalog_generation: u64,
    factory: Option<Arc<dyn McpSessionFactory>>,
) -> Result<McpToolComposition, McpToolCompositionError> {
    start_mcp_tools_with_updates(definitions, authorities, catalog_generation, factory, None).await
}

async fn start_mcp_tools_with_updates(
    definitions: Vec<McpServerDefinition>,
    authorities: BTreeMap<McpServerId, McpInvocationAuthority>,
    catalog_generation: u64,
    factory: Option<Arc<dyn McpSessionFactory>>,
    updates: Option<McpCatalogUpdates>,
) -> Result<McpToolComposition, McpToolCompositionError> {
    let mut definitions = definitions;
    let mut authorities = authorities;
    if let Some(updates) = &updates {
        updates
            .placement
            .apply(&mut definitions, &mut authorities)?;
    }
    // Optional servers can be offline at cold start. Keep their diagnostics and the
    // healthy catalog without turning one connection failure into a directory failure.
    let mut options = McpRuntimeOptions::new("ash-app-server", env!("CARGO_PKG_VERSION"))
        .with_startup_policy(McpStartupPolicy::AllowPartial)
        .with_catalog_generation(catalog_generation)
        .with_first_connection_generation(catalog_generation)
        .with_mcp_apps()
        .with_metric_connectors(
            authorities
                .iter()
                .filter_map(|(server, authority)| {
                    authority
                        .connector_fence
                        .as_ref()
                        .map(|fence| (server.clone(), fence.connector_id.to_string()))
                })
                .collect(),
        );
    if let Some(updates) = &updates {
        options = options
            .with_metrics(updates.metrics.clone())
            .with_client_host(updates.client_host())
            .with_form_elicitation();
    }
    let owner = match factory {
        Some(factory) => McpRuntimeOwner::start_with_factory(definitions, options, factory).await,
        None => McpRuntimeOwner::start(definitions, options).await,
    }
    .map_err(McpToolCompositionError::runtime)?;
    let owner = Arc::new(owner);
    let capabilities = authorities
        .iter()
        .map(|(server, authority)| {
            (
                server.to_string(),
                invocation_capabilities(server, authority),
            )
        })
        .collect();
    let package_tool_sets = authorities
        .iter()
        .filter_map(|(server, authority)| {
            let set = authority.runtime_fence.as_ref()?.package_tool_set()?;
            Some((server.to_string(), set.to_owned()))
        })
        .collect();
    let chat_providers = crate::McpChatProviders::discover(&owner, &authorities);
    let tools = Arc::new_cyclic(|service| McpToolService {
        plugin_tools: Arc::new(PluginTool::collect(service, &owner, &authorities)),
        chat_providers: chat_providers.clone(),
        owner,
        authorities,
        _catalog_lifetime: updates.map(|updates| {
            updates.lifecycle(extension_api::McpLifecycle::Started {
                generation: catalog_generation,
            });
            CatalogLifetime {
                updates,
                generation: catalog_generation,
            }
        }),
    });
    let plugin_tools = Arc::clone(&tools.plugin_tools);
    Ok(McpToolComposition {
        package_tool_sets,
        plugin_tools: Arc::clone(&plugin_tools),
        chat_providers,
        status: tools.owner.status().clone(),
        tools,
        policy: Arc::new(McpApprovalPolicy {
            capabilities,
            plugin_tools,
        }),
    })
}

async fn materialize_servers(
    config: &ResolvedConfig,
    secrets: Option<&dyn SecretStore>,
    runtime_intents: &BTreeMap<McpServerId, McpServerRuntimeIntent>,
    oauth: Option<&Arc<crate::auth::McpOAuthService>>,
) -> Result<
    (
        Vec<McpServerDefinition>,
        BTreeMap<McpServerId, McpInvocationAuthority>,
    ),
    McpToolCompositionError,
> {
    let mut definitions = Vec::new();
    let mut authorities = BTreeMap::new();
    for server in config.mcp.servers.values() {
        let enabled = match runtime_intents.get(&server.id) {
            Some(McpServerRuntimeIntent::Connect) => true,
            Some(McpServerRuntimeIntent::Disconnect) => false,
            None => server.enablement == McpServerEnablement::Enabled,
        };
        if !enabled {
            continue;
        }
        let mut runtime_fence: Option<Arc<dyn RuntimeInvocationFence>> = None;
        let (transport, authority) = match &server.transport {
            McpTransportConfig::Stdio { command, args } => {
                if let McpCredentialBinding::Reference { credential_ref } = &server.credential {
                    return Err(McpToolCompositionError(format!(
                        "MCP stdio server '{}' cannot materialize credential reference '{}' without a declared environment slot",
                        server.id, credential_ref
                    )));
                }
                let executable = canonical_executable(command, &server.id)?;
                let transport = StdioServerCommand::new(&executable).with_args(args);
                (
                    McpServerTransport::Stdio(transport),
                    McpInvocationTransport::Stdio {
                        executable: executable.to_string_lossy().into_owned(),
                    },
                )
            }
            McpTransportConfig::StreamableHttp { url } => {
                let mut endpoint = StreamableHttpServer::new(url).map_err(|error| {
                    McpToolCompositionError(format!(
                        "invalid MCP endpoint for '{}': {error}",
                        server.id
                    ))
                })?;
                if let McpCredentialBinding::Reference { credential_ref } = &server.credential {
                    let secrets = secrets.ok_or_else(|| {
                        McpToolCompositionError(format!(
                            "MCP server '{}' requires a host SecretStore for credential reference",
                            server.id
                        ))
                    })?;
                    let key = SecretKey::new(credential_ref).map_err(|error| {
                        McpToolCompositionError(format!(
                            "MCP credential reference for '{}' is invalid: {error}",
                            server.id
                        ))
                    })?;
                    let value = secrets.load(&key).map_err(|error| {
                        McpToolCompositionError(format!(
                            "MCP credential for '{}' is unavailable: {error}",
                            server.id
                        ))
                    })?;
                    let Some(value) = value else {
                        continue;
                    };
                    let is_oauth = value.expose().starts_with(b"ash-mcp-oauth-credential-v1\0");
                    if is_oauth && let Some(oauth) = oauth {
                        let target = crate::auth::McpOAuthTarget::from_config(server)
                            .map_err(|error| McpToolCompositionError(error.to_string()))?;
                        let credentials = oauth
                            .authorization(target)
                            .await
                            .map_err(|error| McpToolCompositionError(error.to_string()))?;
                        runtime_fence = credentials.scope().map(|scope| {
                            Arc::new(OAuthInvocationFence(scope)) as Arc<dyn RuntimeInvocationFence>
                        });
                        endpoint = endpoint.with_credentials(credentials);
                    } else {
                        let value = project_runtime_credential(value).map_err(|error| {
                            McpToolCompositionError(format!(
                                "MCP credential for '{}' is invalid: {error}",
                                server.id
                            ))
                        })?;
                        let token = std::str::from_utf8(value.expose()).map_err(|_| {
                            McpToolCompositionError(format!(
                                "MCP credential for '{}' is not valid UTF-8 bearer material",
                                server.id
                            ))
                        })?;
                        endpoint = endpoint.with_bearer_token(BearerToken::new(token).map_err(
                            |error| {
                                McpToolCompositionError(format!(
                                    "MCP credential for '{}' is invalid: {error}",
                                    server.id
                                ))
                            },
                        )?);
                    }
                }
                (
                    McpServerTransport::StreamableHttp(endpoint),
                    McpInvocationTransport::StreamableHttp,
                )
            }
        };
        definitions.push(
            McpServerDefinition::new(server.id.clone(), &server.display_name, transport)
                .map_err(|error| McpToolCompositionError(error.to_string()))?,
        );
        authorities.insert(
            server.id.clone(),
            McpInvocationAuthority {
                display_name: server.display_name.clone(),
                transport: authority,
                connector_fence: None,
                runtime_fence,
            },
        );
    }
    Ok((definitions, authorities))
}

fn canonical_executable(
    command: &str,
    server: &McpServerId,
) -> Result<std::path::PathBuf, McpToolCompositionError> {
    let path = Path::new(command);
    if !path.is_absolute() {
        return Err(McpToolCompositionError(format!(
            "enabled stdio MCP server '{server}' must use an absolute executable path"
        )));
    }
    let canonical = std::fs::canonicalize(path).map_err(|error| {
        McpToolCompositionError(format!(
            "could not resolve stdio MCP executable for '{server}': {error}"
        ))
    })?;
    if !canonical.is_file() {
        return Err(McpToolCompositionError(format!(
            "stdio MCP executable for '{server}' is not a file: {}",
            canonical.display()
        )));
    }
    Ok(canonical)
}

struct CatalogLifetime {
    updates: McpCatalogUpdates,
    generation: u64,
}
impl Drop for CatalogLifetime {
    fn drop(&mut self) {
        self.updates
            .lifecycle(extension_api::McpLifecycle::Stopped {
                generation: self.generation,
            });
    }
}

pub(crate) struct McpToolService {
    chat_providers: crate::McpChatProviders,
    plugin_tools: Arc<BTreeMap<String, PluginTool>>,
    owner: Arc<McpRuntimeOwner>,
    authorities: BTreeMap<McpServerId, McpInvocationAuthority>,
    _catalog_lifetime: Option<CatalogLifetime>,
}

impl McpToolService {
    fn documents(
        &self,
        name: &ToolName,
    ) -> Option<&Arc<crate::document_control::DocumentBindings>> {
        let remote = self.owner.resolve(name)?.remote();
        self.chat_providers.documents(remote.server().as_str())
    }

    fn tool_enabled(&self, name: &ToolName) -> bool {
        if let Some(tool) = self.plugin_tools.get(name.as_str()) {
            return tool.is_enabled();
        }
        // Undeclared tools from a file server must not fall back to ordinary MCP.
        self.owner
            .resolve(name)
            .and_then(|binding| self.authorities.get(binding.remote().server()))
            .is_none_or(|authority| authority.file_tools().is_none())
    }

    fn prepared_call(&self, call: &ToolCall) -> Result<McpPreparedCall, CoreError> {
        if !self.tool_enabled(&call.name) {
            return Err(CoreError::Policy(
                "tool disabled in plugin permissions".into(),
            ));
        }
        self.owner
            .prepare_call(&call.name, call.arguments.clone())
            .map_err(|error| CoreError::Policy(error.to_string()))
    }

    fn review_request(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        let prepared = self.prepared_call(call)?;
        let binding = prepared.binding();
        let server = binding.remote().server();
        let authority = self.authorities.get(server).ok_or_else(|| {
            CoreError::Policy(format!("MCP server authority is unavailable: {server}"))
        })?;
        if let Some(fence) = &authority.connector_fence
            && !fence.authority.authorizes(
                &fence.connector_id,
                fence.connection_generation,
                &fence.definition_digest,
            )
        {
            return Err(CoreError::Policy(format!(
                "Connector is no longer authorized: {}",
                fence.connector_id
            )));
        }
        if authority
            .runtime_fence
            .as_ref()
            .is_some_and(|fence| !fence.authorizes())
        {
            return Err(CoreError::Policy(format!(
                "MCP invocation authority is no longer active: {server}"
            )));
        }
        let authority_scope = match &authority.transport {
            McpInvocationTransport::Stdio { executable } => {
                json!({"type": "stdio", "executable": executable})
            }
            McpInvocationTransport::Executor {
                environment,
                incarnation,
            } => {
                json!({"type":"executor","environment":environment,"incarnation":incarnation})
            }
            McpInvocationTransport::StreamableHttp => {
                json!({"type": "streamable_http", "server": server.as_str()})
            }
        };
        let canonical = serde_json::to_vec(&json!({
            "server": server.as_str(),
            "remote_tool": binding.remote().remote_name(),
            "definition_digest": binding.definition_digest().as_str(),
            "connection_generation": binding.connection_generation(),
            "catalog_generation": binding.catalog_generation(),
            "authority": authority_scope,
            "arguments": &call.arguments,
        }))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        // A plugin tool has its own policy. Its exposed name cannot collide with a
        // namespaced server ID, and the underlying server still owns the capabilities.
        let source = if self.plugin_tools.contains_key(call.name.as_str()) {
            call.name.as_str()
        } else {
            server.as_str()
        };
        Ok(ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::ExternalServiceMutation,
                format!(
                    "call MCP tool '{}' on {}",
                    binding.exposed_name(),
                    authority.display_name
                ),
                invocation_capabilities(server, authority),
            ),
            ActionProvenance::new(ActionSource::McpServer, source),
            SandboxCompatibility::NotApplicable {
                reason: "remote MCP side effects cannot be enforced by the local sandbox".into(),
            },
            ActionPolicyRevision::new(MCP_POLICY_REVISION),
        ))
    }
}

fn invocation_capabilities(
    server: &McpServerId,
    authority: &McpInvocationAuthority,
) -> CapabilitySet {
    let mut capabilities = vec![Capability::new(
        CapabilityKind::ExternalMutation,
        server.as_str(),
    )];
    if matches!(&authority.transport, McpInvocationTransport::StreamableHttp) {
        capabilities.push(Capability::new(CapabilityKind::Network, server.as_str()));
    }
    CapabilitySet::new(capabilities)
}

#[async_trait::async_trait]
impl ToolService for McpToolService {
    fn activity(&self, call: &ToolCall) -> Option<ash_protocol::ToolActivity> {
        self.prepared_call(call)
            .ok()
            .and_then(|prepared| prepared.activity())
    }

    fn list_app_tools(
        &self,
        origin: &ToolCall,
        _binding: &ash_protocol::ToolCallBinding,
    ) -> Result<Vec<serde_json::Value>, CoreError> {
        self.review_request(origin)?;
        let prepared = self.prepared_call(origin)?;
        Ok(self
            .owner
            .list_app_tools(prepared.binding(), |name| self.tool_enabled(name)))
    }

    fn app_tool_definitions(&self) -> Vec<ToolDefinition> {
        self.owner
            .app_definitions()
            .iter()
            .filter(|tool| self.tool_enabled(&tool.name))
            .cloned()
            .collect()
    }

    fn resolve_app_tool_call(
        &self,
        origin: &ToolCall,
        _binding: &ash_protocol::ToolCallBinding,
        name: &str,
        arguments: serde_json::Value,
        id: ash_protocol::ToolCallId,
    ) -> Result<(ToolCall, ash_protocol::ToolCallBinding), CoreError> {
        self.review_request(origin)?;
        let prepared = self.prepared_call(origin)?;
        let target = self
            .owner
            .resolve_app_tool(prepared.binding(), name)
            .ok_or_else(|| {
                CoreError::Policy("App tool is not available on the originating server".into())
            })?;
        let call = ToolCall {
            id,
            name: target.exposed_name().clone(),
            arguments,
        };
        self.review_request(&call)?;
        let binding = self
            .bind_call(&call, ash_protocol::ToolCallCaller::Direct)?
            .ok_or_else(|| CoreError::Policy("App tool binding is unavailable".into()))?;
        Ok((call, binding))
    }

    fn bind_call(
        &self,
        call: &ToolCall,
        caller: ash_protocol::ToolCallCaller,
    ) -> Result<Option<ash_protocol::ToolCallBinding>, CoreError> {
        let definition = self
            .owner
            .definitions()
            .iter()
            .chain(self.owner.app_definitions())
            .find(|definition| definition.name == call.name)
            .ok_or_else(|| CoreError::Policy("MCP tool definition is unavailable".into()))?;
        use sha2::Digest;
        let canonical = serde_json::to_vec(definition)
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        Ok(Some(ash_protocol::ToolCallBinding {
            registry_incarnation: None,
            registry_generation: 0,
            definition_digest: format!("sha256:{:x}", sha2::Sha256::digest(canonical)),
            source_chain: self.source_provenance(&call.name),
            activity: self.activity(call),
            caller,
        }))
    }

    async fn read_resource(
        &self,
        call: &ToolCall,
        uri: &str,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ToolOutputArtifact, CoreError> {
        self.review_request(call)?;
        let prepared = self.prepared_call(call)?;
        let server = prepared.binding().remote().server();
        let authority = self.authorities.get(server).ok_or_else(|| {
            CoreError::Policy(format!("MCP server authority is unavailable: {server}"))
        })?;
        let _lease = match &authority.runtime_fence {
            Some(fence) => Some(
                fence
                    .acquire()
                    .await
                    .ok_or_else(|| CoreError::Policy("MCP authority was retired".into()))?,
            ),
            None => None,
        };
        let _connector = authority.connector_lease()?;
        let resource = self
            .owner
            .read_resource(
                prepared.binding().clone(),
                uri.to_owned(),
                cancellation.clone(),
            )
            .await
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        self.review_request(call)?;
        Ok(resource)
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        self.owner
            .definitions()
            .iter()
            .filter(|tool| self.tool_enabled(&tool.name) && self.documents(&tool.name).is_none())
            .cloned()
            .collect()
    }

    fn bind_session_parameters(&self, catalog: &mut ash_core::ModelToolCatalogSnapshot) {
        for tool in self.owner.definitions() {
            if let Some(grants) = self.documents(&tool.name).cloned() {
                catalog.bind_session_visibility(tool.name.as_str(), move |session| {
                    grants.visible(session.as_str())
                });
            }
        }
    }

    fn conditional_tool_definitions(&self) -> Vec<ToolDefinition> {
        self.owner
            .definitions()
            .iter()
            .filter(|tool| self.tool_enabled(&tool.name) && self.documents(&tool.name).is_some())
            .cloned()
            .collect()
    }

    fn source_provenance(&self, name: &ToolName) -> Vec<ToolSourceProvenance> {
        self.owner
            .resolve(name)
            .map(|binding| {
                vec![ToolSourceProvenance::Mcp {
                    server_id: binding.remote().server().to_string(),
                    remote_name: binding.remote().remote_name().to_owned(),
                    catalog_generation: binding.catalog_generation(),
                    connection_generation: binding.connection_generation(),
                }]
            })
            .unwrap_or_default()
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ash_core::ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move { self.review_request(call) })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        facts: &'a ash_core::ToolExecutionFacts,
        interactions: Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ash_core::ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(self.execute_with_optional_interactions(
            call,
            authorization,
            cancellation,
            Some(interactions),
            facts.execution_identity(),
            None,
        ))
    }
}

impl PluginTool {
    /// A direct reader action can only run the product PDF file server against
    /// private snapshots. It grants no workspace access or agent authorization.
    pub async fn process_pdf_snapshots(
        &self,
        arguments: serde_json::Value,
        input: &std::path::Path,
        output: Option<&std::path::Path>,
        cancellation: &CancellationToken,
    ) -> Option<Result<serde_json::Value, String>> {
        if self.binding.app_id != "ash.pdf@ash"
            || self.server.as_str() != crate::extension_packages::PDF_FILE_SERVER
            || self.installation_id.is_none()
            || self.file_access().is_none_or(|access| {
                (access == ash_plugin::DirectoryAccess::Write) != output.is_some()
            })
        {
            return None;
        }
        let service = self.service.upgrade()?;
        let enabled =
            || !cancellation.is_cancelled() && service.tool_enabled(&self.definition.name);
        if !enabled() {
            return None;
        }
        let mut prepared = service
            .owner
            .prepare_call(&self.definition.name, arguments)
            .ok()?;
        let remote = prepared.binding().remote();
        let write = match remote.remote_name() {
            "form_fields" | "compare" | "inspect" => false,
            "fill_form" | "make_searchable" | "organize" | "compress" | "crop" | "redact"
            | "sanitize" => true,
            _ => return None,
        };
        if remote.server() != &self.server || write != output.is_some() {
            return None;
        }
        let authority = service.authorities.get(&self.server)?;
        prepared.stage_file(input, output).ok()?;
        let lease = authority.runtime_fence.as_ref()?.acquire().await?;
        if !enabled() {
            return None;
        }
        let leases = crate::runtime::CallLeases {
            _connector: None,
            _runtime: Some(lease),
        };
        let failed = || Err("The PDF extension could not finish this operation.".to_owned());
        let Ok((invocation, _leases)) = service
            .owner
            .call_async(prepared, cancellation.clone(), None, None, leases)
            .await
        else {
            return Some(failed());
        };
        if !enabled() {
            return None;
        }
        let Ok(reply) = invocation else {
            return Some(failed());
        };
        let [ToolContent::Text(text)] = reply.content() else {
            return Some(failed());
        };
        if reply.result_confirmation().is_some() || text.len() > 1024 * 1024 {
            return Some(failed());
        }
        Some(match reply.status() {
            ToolOutputStatus::Success => serde_json::from_str(text).or_else(|_| failed()),
            ToolOutputStatus::Error => Err(text.chars().take(512).collect()),
        })
    }

    /// Dispatch against a host-created snapshot after the original target was reviewed.
    pub async fn execute_file(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        input: &std::path::Path,
        output: Option<&std::path::Path>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        if self.definition.name != call.name
            || self.file_access().is_none_or(|access| {
                (access == ash_plugin::DirectoryAccess::Write) != output.is_some()
            })
        {
            return Err(CoreError::Policy(
                "File tool does not match staged access".into(),
            ));
        }
        self.service
            .upgrade()
            .ok_or_else(|| CoreError::Policy("File tool retired".into()))?
            .execute_with_optional_interactions(
                call,
                authorization,
                cancellation,
                None,
                None,
                Some((input, output)),
            )
            .await
    }
}

impl McpToolService {
    async fn execute_with_optional_interactions(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        interactions: Option<Arc<dyn ash_core::ToolInteractionService>>,
        identity: Option<&ash_core::ToolExecutionIdentity>,
        staged: Option<(&std::path::Path, Option<&std::path::Path>)>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        if let Some(tool) = self.plugin_tools.get(call.name.as_str()) {
            tool.validate(authorization)?;
        } else {
            validate_mcp_authorization(authorization)?;
        }
        let mut prepared = self.prepared_call(call)?;
        let file_server = self
            .plugin_tools
            .get(call.name.as_str())
            .and_then(PluginTool::file_access)
            .is_some();
        if file_server != staged.is_some() {
            return Err(CoreError::Policy(
                "File tools require a reviewed snapshot".into(),
            ));
        }
        if let Some((input, output)) = staged {
            prepared.stage_file(input, output)?;
        }
        let hook_scope = identity.map(|identity| core_api::HookEventScope::Turn {
            session_id: identity.session_id().clone(),
            thread_id: identity.thread_id().clone(),
            turn_id: identity.turn_id().clone(),
        });
        let mut document = None;
        let grants = self.documents(&call.name);
        let binding_id = match (
            grants,
            identity.and_then(|identity| identity.tool_profile()?.artifact()),
        ) {
            (Some(_), Some(ash_protocol::ArtifactIntent::External { binding_id })) => {
                Some(binding_id.as_str())
            }
            (Some(_), _) | (None, Some(ash_protocol::ArtifactIntent::External { .. })) => {
                return Err(CoreError::Policy(
                    "The tool does not match the submitted document binding".into(),
                ));
            }
            _ => None,
        };
        if let Some(grants) = grants {
            let Some(core_api::HookEventScope::Turn {
                session_id,
                thread_id,
                ..
            }) = &hook_scope
            else {
                return Err(CoreError::Policy(
                    "A bound document thread is required".into(),
                ));
            };
            let key = (session_id.to_string(), thread_id.to_string());
            let handle = grants
                .handle_for(&key.0, &key.1, binding_id)
                .ok_or_else(|| {
                    CoreError::Policy("No document is connected to this thread".into())
                })?;
            prepared.meta = Some(
                [(
                    "ash/document".to_owned(),
                    serde_json::Value::String(handle.clone()),
                )]
                .into_iter()
                .collect(),
            );
            document = Some((grants, key, handle));
        }
        let server = prepared.binding().remote().server();
        let authority = self
            .authorities
            .get(server)
            .ok_or_else(|| CoreError::Policy("MCP invocation authority is unavailable".into()))?;
        let _runtime_lease = match authority.runtime_fence.as_ref() {
            Some(fence) => Some(fence.acquire().await.ok_or_else(|| {
                CoreError::Policy(format!(
                    "MCP invocation authority was retired before dispatch: {server}"
                ))
            })?),
            None => None,
        };
        let leases = crate::runtime::CallLeases {
            _connector: authority.connector_lease()?,
            _runtime: _runtime_lease,
        };
        let (invocation, _leases) = match self
            .owner
            .call_async(
                prepared,
                cancellation.clone(),
                interactions,
                hook_scope,
                leases,
            )
            .await
        {
            Ok(reply) => reply,
            Err(error) => return mcp_invocation_output(Err(error)),
        };
        // Bound generations intentionally survive ordinary config updates, but OAuth retirement
        // must suppress results from that identity even when the peer completed concurrently.
        if let Some((grants, (session, thread), handle)) = document
            && grants.handle_for(&session, &thread, binding_id).as_ref() != Some(&handle)
        {
            return Err(CoreError::Policy("The document was disconnected".into()));
        }
        if let Some(tool) = self.plugin_tools.get(call.name.as_str()) {
            tool.validate(authorization)?;
        }
        self.review_request(call)?;
        mcp_invocation_output(invocation)
    }
}

fn validate_mcp_authorization(authorization: &ToolAuthorization) -> Result<(), CoreError> {
    if matches!(
        authorization,
        ToolAuthorization::ApprovedOnce(_)
            | ToolAuthorization::AutoReviewed(_)
            | ToolAuthorization::PermissionBypassed(_)
    ) {
        Ok(())
    } else {
        Err(CoreError::Policy(
            "MCP tools require exact user, automatic-review, or permission-bypass authority".into(),
        ))
    }
}

fn mcp_invocation_output(
    invocation: Result<ToolOutput, McpCallError>,
) -> Result<ToolExecutionOutput, CoreError> {
    match invocation {
        Ok(output) => protocol_execution_output(output),
        Err(McpCallError::OutcomeUncertain(message)) => {
            Ok(ToolExecutionOutput::OutcomeUnknown(message))
        }
        Err(McpCallError::NotStarted(message) | McpCallError::InvalidResult(message)) => {
            Ok(ToolExecutionOutput::Failure(message))
        }
        Err(error) => Ok(ToolExecutionOutput::OutcomeUnknown(error.to_string())),
    }
}

fn protocol_execution_output(output: ToolOutput) -> Result<ToolExecutionOutput, CoreError> {
    let content = output
        .content()
        .iter()
        .map(|content| match content {
            ToolContent::Artifact(artifact) => ContentPart::Artifact {
                artifact: artifact.clone(),
            },
            ToolContent::Text(text) => ContentPart::Text(text.clone()),
            ToolContent::Audio { url } => ContentPart::AudioUrl { url: url.clone() },
            ToolContent::Image { url, detail } => ContentPart::ImageUrl {
                url: url.clone(),
                detail: *detail,
            },
        })
        .collect::<Vec<_>>();
    if let Some(reason) = output.result_confirmation() {
        return Ok(ToolExecutionOutput::NeedsResultConfirmation(
            ash_protocol::ToolResultReview {
                reason: reason.to_owned(),
                content,
                is_error: output.status() == ToolOutputStatus::Error,
            },
        ));
    }
    Ok(match output.status() {
        ToolOutputStatus::Success => ToolExecutionOutput::SuccessContent(content),
        ToolOutputStatus::Error => ToolExecutionOutput::FailureContent(content),
    })
}

struct McpApprovalPolicy {
    plugin_tools: Arc<BTreeMap<String, PluginTool>>,
    capabilities: BTreeMap<String, CapabilitySet>,
}

impl ActionPolicyService for McpApprovalPolicy {
    fn revision(&self) -> String {
        MCP_POLICY_REVISION.into()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            let source = request.provenance().source_id();
            let plugin_tool = self.plugin_tools.get(source);
            let server = plugin_tool.map_or(source, |tool| tool.server.as_str());
            if request.action_policy_revision().as_str() != MCP_POLICY_REVISION
                || request.provenance().source() != &ActionSource::McpServer
                || self.capabilities.get(server) != Some(request.action().required_capabilities())
                || request.action().kind() != &ActionKind::ExternalServiceMutation
                || !matches!(request.phase(), ActionReviewPhase::Initial)
                || !matches!(
                    request.sandbox(),
                    SandboxCompatibility::NotApplicable { .. }
                )
            {
                return Err(CoreError::Policy(
                    "MCP policy rejected an action outside its exact review contract".into(),
                ));
            }
            if let Some(tool) = plugin_tool {
                return Ok(tool.decide(request));
            }
            Ok(ExecutionDecision::AskUser(ApprovalRequest::new(
                request.action().digest().clone(),
                request.action().required_capabilities().clone(),
                "MCP tools execute outside the local sandbox and require one-time approval",
            )))
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct McpToolCompositionError(String);

impl McpToolCompositionError {
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }

    fn runtime(error: McpRuntimeOwnerError) -> Self {
        Self(error.to_string())
    }
}

impl std::fmt::Display for McpToolCompositionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for McpToolCompositionError {}

#[cfg(test)]
#[path = "composition_tests.rs"]
mod tests;

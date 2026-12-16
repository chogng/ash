use ash_config::McpServerId;
use ash_mcp::McpServerDefinition;
use ash_mcp::McpServerTransport;
use ash_rmcp_client::BearerToken;
use ash_rmcp_client::StdioServerCommand;
use ash_rmcp_client::StreamableHttpServer;
use ash_secrets::SecretKey;
use ash_secrets::SecretStore;
use ash_secrets::SecretValue;
use connectors::ConnectorAuthority;
use connectors::ConnectorConnectionState;
use connectors::ConnectorDefinition;
use connectors::project_runtime_credential;
use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

use crate::composition::ConnectorInvocationFence;
use crate::composition::McpInvocationAuthority;
use crate::composition::McpInvocationTransport;
use crate::composition::McpToolCompositionError;

/// Product/plugin adapter that turns one authorized Connector credential into a ready MCP transport.
///
/// Implementations are expected to resolve the referenced Plugin MCP declaration, enforce its
/// permission ceiling, consume the credential only into connection-time authorization, and return
/// sanitized errors. They must not persist, log, or place the credential in process arguments.
pub trait ConnectorMcpRuntimeProvider: Send + Sync {
    fn materialize(
        &self,
        definition: &ConnectorDefinition,
        credential: SecretValue,
    ) -> Result<McpServerTransport, ConnectorMcpRuntimeError>;

    /// Materializes active Plugin MCP contributions that do not require a Connector account.
    ///
    /// Providers that only bind Connector-backed servers retain the empty default. Returned
    /// declarations must already satisfy package, permission, credential, and transport policy.
    fn standalone_servers(&self) -> Result<Vec<StandaloneMcpServer>, ConnectorMcpRuntimeError> {
        Ok(Vec::new())
    }

    /// Returns the exact live authority fence for one materialized Connector contribution.
    fn invocation_fence(
        &self,
        _definition: &ConnectorDefinition,
    ) -> Option<Arc<dyn RuntimeInvocationFence>> {
        None
    }
}

/// Host-owned plugin identity shared by account and HTTP transports. The revision
/// binds reviewed tools to their source without persisting a user's credential.
pub struct BuiltInToolOwner<'a> {
    pub extension_id: &'static str,
    pub policy: &'a Arc<ash_core_plugins::EditorExtensionPolicy>,
    pub revision: &'a str,
}

/// Package identity comes from the verified installation, never from MCP metadata.
#[derive(Clone)]
pub struct InstalledToolOwner {
    pub(crate) package_id: String,
    pub(crate) installation_id: String,
    pub(crate) policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
}

/// Runtime-neutral fence checked before review and acquired immediately before MCP dispatch.
pub trait RuntimeInvocationFence: Send + Sync {
    /// Package provenance comes from the package loader, never from server-supplied metadata.
    fn package_tool_set(&self) -> Option<&str> {
        None
    }

    /// Only a host-provided connector may contribute to its plugin's tool permissions.
    fn built_in_connector(&self) -> Option<BuiltInToolOwner<'_>> {
        None
    }

    fn installed_tool_owner(&self) -> Option<&InstalledToolOwner> {
        None
    }

    /// Identifies an admitted chat session package for the duration of this exact MCP lease.
    fn chat_session_digest(&self) -> Option<&str> {
        None
    }

    fn authorizes(&self) -> bool;

    fn acquire(&self) -> Option<Box<dyn RuntimeInvocationLease>>;
}

/// Held authority lease whose drop marks one admitted runtime invocation as drained.
pub trait RuntimeInvocationLease: Send {}

/// One runtime-ready standalone Plugin MCP contribution.
pub struct StandaloneMcpServer {
    definition: McpServerDefinition,
    invocation_fence: Option<Arc<dyn RuntimeInvocationFence>>,
}

impl StandaloneMcpServer {
    /// Wraps a host-materialized definition for publication by the shared composition layer.
    pub fn new(definition: McpServerDefinition) -> Self {
        Self {
            definition,
            invocation_fence: None,
        }
    }

    /// A bundled Python entry runs in isolated mode without inheriting host credentials.
    pub fn bundled_python(
        id: McpServerId,
        name: &str,
        python: &std::path::Path,
        script: &std::path::Path,
        fence: Arc<dyn RuntimeInvocationFence>,
    ) -> Result<Self, ConnectorMcpRuntimeError> {
        let root = script
            .parent()
            .filter(|_| script.is_absolute() && python.is_absolute())
            .ok_or_else(|| ConnectorMcpRuntimeError::new("Invalid bundled server path"))?;
        let command = StdioServerCommand::new(python)
            .with_clean_environment()
            .with_current_dir(root)
            .with_args(["-I", "-B", "-X", "utf8"])
            .with_arg(script);
        let definition = McpServerDefinition::new(id, name, McpServerTransport::Stdio(command))
            .map_err(|error| ConnectorMcpRuntimeError::new(error.to_string()))?;
        Ok(Self::new(definition).with_invocation_fence(fence))
    }

    /// Only the host selects the executable and credential binding. Marketplace
    /// commands cannot opt into the product account by declaring a server name.
    pub fn account_stdio(
        id: McpServerId,
        name: &str,
        program: &std::path::Path,
        args: &[&str],
        credential: (&str, SecretValue),
        fence: Arc<dyn RuntimeInvocationFence>,
    ) -> Result<Self, ConnectorMcpRuntimeError> {
        let (variable, secret) = credential;
        let token = std::str::from_utf8(secret.expose())
            .ok()
            .filter(|s| !s.is_empty() && !s.contains(char::is_control))
            .ok_or_else(|| ConnectorMcpRuntimeError::new("Invalid account credential"))?;
        let directory = program
            .parent()
            .filter(|_| program.is_absolute())
            .ok_or_else(|| ConnectorMcpRuntimeError::new("Invalid account server path"))?;
        let command = StdioServerCommand::new(program)
            .with_clean_environment()
            .with_current_dir(directory)
            .with_args(args.iter().copied())
            .with_env(variable, token);
        let server = McpServerDefinition::new(id, name, McpServerTransport::Stdio(command))
            .map_err(|error| ConnectorMcpRuntimeError::new(error.to_string()))?;
        Ok(Self::new(server).with_invocation_fence(fence))
    }

    /// Binds the standalone server to exact live contribution authority.
    pub fn with_invocation_fence(mut self, fence: Arc<dyn RuntimeInvocationFence>) -> Self {
        self.invocation_fence = Some(fence);
        self
    }

    pub fn definition(&self) -> &McpServerDefinition {
        &self.definition
    }

    pub(crate) fn into_parts(
        self,
    ) -> (McpServerDefinition, Option<Arc<dyn RuntimeInvocationFence>>) {
        (self.definition, self.invocation_fence)
    }
}

/// Sanitized failure from a product/plugin Connector MCP materializer.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConnectorMcpRuntimeError(String);

impl ConnectorMcpRuntimeError {
    pub fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

impl fmt::Display for ConnectorMcpRuntimeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ConnectorMcpRuntimeError {}

pub(crate) struct MaterializedConnectorServers {
    pub definitions: Vec<McpServerDefinition>,
    pub authorities: BTreeMap<McpServerId, McpInvocationAuthority>,
}

pub(crate) fn materialize_connector_servers(
    authority: ConnectorAuthority,
    secrets: &dyn SecretStore,
    provider: &dyn ConnectorMcpRuntimeProvider,
) -> Result<MaterializedConnectorServers, McpToolCompositionError> {
    let snapshot = authority.snapshot();
    let mut definitions = Vec::new();
    let mut authorities = BTreeMap::new();
    for entry in snapshot.ready_entries() {
        let ConnectorConnectionState::Connected(account) = entry.connection().state() else {
            continue;
        };
        // Native accounts never materialize an MCP transport or load an MCP credential.
        let Some(server_id) = connector_mcp_server_id(entry.definition())? else {
            continue;
        };
        let secret_key = SecretKey::new(account.credential_reference().as_str().to_string())
            .map_err(|_| McpToolCompositionError::new("invalid Connector credential reference"))?;
        let credential = secrets
            .load(&secret_key)
            .map_err(|_| McpToolCompositionError::new("Connector credential store unavailable"))?
            .ok_or_else(|| McpToolCompositionError::new("Connector credential is unavailable"))?;
        let credential = project_runtime_credential(credential)
            .map_err(|_| McpToolCompositionError::new("Connector credential is invalid"))?;
        let transport = provider
            .materialize(entry.definition(), credential)
            .map_err(|error| McpToolCompositionError::new(error.to_string()))?;
        let runtime_fence = provider.invocation_fence(entry.definition());
        let invocation_transport = match &transport {
            McpServerTransport::Stdio(command) => McpInvocationTransport::Stdio {
                executable: command.program().to_string_lossy().into_owned(),
            },
            McpServerTransport::StreamableHttp(_) => McpInvocationTransport::StreamableHttp,
        };
        let definition = McpServerDefinition::new(
            server_id.clone(),
            entry.definition().display_name(),
            transport,
        )
        .map_err(|error| McpToolCompositionError::new(error.to_string()))?;
        let connector_fence = ConnectorInvocationFence {
            authority: authority.clone(),
            connector_id: entry.definition().id().clone(),
            connection_generation: entry.connection().generation(),
            definition_digest: entry.definition().digest(),
        };
        if authorities
            .insert(
                server_id.clone(),
                McpInvocationAuthority {
                    display_name: entry.definition().display_name().to_string(),
                    transport: invocation_transport,
                    connector_fence: Some(Arc::new(connector_fence)),
                    runtime_fence,
                },
            )
            .is_some()
        {
            return Err(McpToolCompositionError::new(
                "duplicate ready Connector MCP server identity",
            ));
        }
        definitions.push(definition);
    }
    Ok(MaterializedConnectorServers {
        definitions,
        authorities,
    })
}

/// Resolves the same runtime identity for catalog presentation and live materialization,
/// including before the service account has connected.
pub fn connector_mcp_server_id(
    definition: &ConnectorDefinition,
) -> Result<Option<McpServerId>, McpToolCompositionError> {
    let Some(server_id) = definition.runtime_binding().mcp_server_id() else {
        return Ok(None);
    };
    let contribution = McpServerId::new(server_id.to_string())
        .map_err(|error| McpToolCompositionError::new(error.to_string()))?;
    let local = contribution
        .as_str()
        .split_once(":mcp:")
        .map(|(_, local)| local)
        .ok_or_else(|| {
            McpToolCompositionError::new("invalid Connector MCP contribution identity")
        })?;
    McpServerId::new(format!("{}:mcp:{local}", definition.id().as_str()))
        .map(Some)
        .map_err(|error| McpToolCompositionError::new(error.to_string()))
}

/// A bundled HTTP contribution with a separate account and the owning extension's live policy.
#[derive(Clone)]
pub struct BuiltInHttpConnector {
    definition: ConnectorDefinition,
    pub(crate) extension_id: &'static str,
    pub(crate) policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
    endpoint: url::Url,
}

impl BuiltInHttpConnector {
    pub fn new(
        definition: ConnectorDefinition,
        extension_id: &'static str,
        policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
        url: &str,
    ) -> Result<Self, ConnectorMcpRuntimeError> {
        let endpoint = url::Url::parse(url)
            .map_err(|error| ConnectorMcpRuntimeError::new(error.to_string()))?;
        if endpoint.scheme() != "https"
            || !endpoint.username().is_empty()
            || endpoint.password().is_some()
            || endpoint.query().is_some()
            || endpoint.fragment().is_some()
            || endpoint.host_str().is_none()
        {
            return Err(ConnectorMcpRuntimeError::new(
                "Invalid built-in MCP endpoint",
            ));
        }
        let definition = definition
            .with_authorization_revision(url)
            .map_err(|error| ConnectorMcpRuntimeError::new(error.to_string()))?;
        Ok(Self {
            definition,
            extension_id,
            policy,
            endpoint,
        })
    }

    pub fn id(&self) -> &str {
        self.definition.id().as_str()
    }

    pub fn contribute(
        &self,
        definitions: &mut Vec<ConnectorDefinition>,
        provider: &mut Arc<dyn ConnectorMcpRuntimeProvider>,
    ) {
        if self.authorizes() {
            definitions.push(self.definition.clone());
            *provider = Arc::new(BuiltInProvider {
                connector: self.clone(),
                base: provider.clone(),
            });
        }
    }
}

struct BuiltInProvider {
    connector: BuiltInHttpConnector,
    base: Arc<dyn ConnectorMcpRuntimeProvider>,
}

impl ConnectorMcpRuntimeProvider for BuiltInProvider {
    fn materialize(
        &self,
        definition: &ConnectorDefinition,
        credential: SecretValue,
    ) -> Result<McpServerTransport, ConnectorMcpRuntimeError> {
        if definition != &self.connector.definition {
            return self.base.materialize(definition, credential);
        }
        if !self.connector.authorizes() {
            return Err(ConnectorMcpRuntimeError::new("Built-in connector disabled"));
        }
        let token = std::str::from_utf8(credential.expose())
            .ok()
            .and_then(|value| BearerToken::new(value.to_owned()).ok())
            .ok_or_else(|| ConnectorMcpRuntimeError::new("Invalid connector credential"))?;
        let server = StreamableHttpServer::new(self.connector.endpoint.as_str())
            .map_err(|error| ConnectorMcpRuntimeError::new(error.to_string()))?;
        Ok(McpServerTransport::StreamableHttp(
            server.with_bearer_token(token),
        ))
    }

    fn standalone_servers(&self) -> Result<Vec<StandaloneMcpServer>, ConnectorMcpRuntimeError> {
        self.base.standalone_servers()
    }

    fn invocation_fence(
        &self,
        definition: &ConnectorDefinition,
    ) -> Option<Arc<dyn RuntimeInvocationFence>> {
        if definition == &self.connector.definition {
            Some(Arc::new(self.connector.clone()))
        } else {
            self.base.invocation_fence(definition)
        }
    }
}

// The connector authority owns in-flight leases. Check the extension switch as well,
// including the interval before the directory watcher has rebuilt the tool catalog.
impl RuntimeInvocationFence for BuiltInHttpConnector {
    fn built_in_connector(&self) -> Option<BuiltInToolOwner<'_>> {
        Some(BuiltInToolOwner {
            extension_id: self.extension_id,
            policy: &self.policy,
            revision: self.definition.authorization_revision(),
        })
    }

    fn authorizes(&self) -> bool {
        self.policy.is_extension_enabled(self.extension_id)
    }

    fn acquire(&self) -> Option<Box<dyn RuntimeInvocationLease>> {
        self.authorizes()
            .then(|| Box::new(BuiltInAdmission) as Box<dyn RuntimeInvocationLease>)
    }
}

struct BuiltInAdmission;
impl RuntimeInvocationLease for BuiltInAdmission {}

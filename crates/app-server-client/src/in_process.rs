use crate::AppServerClient;
use crate::ClientError;
use crate::JsonRpcTransport;
use ash_app_server::AppServer;
use ash_app_server::AppServerOptions;
use ash_app_server::BuiltInSkillRoot;
use ash_app_server::ConnectionState;
use ash_app_server::LocalConnectorRuntime;
use ash_app_server::LocalProductServicesConfig;
use ash_app_server::SessionStateMode;
use ash_app_server::SlashCommandCatalog;
use ash_app_server::open_app_server;
use ash_app_server_protocol::protocol::common::{ClientCapabilities, ClientInfo};
use ash_app_server_protocol::protocol::initialize::InitializeParams;
use ash_app_server_protocol::protocol::initialize::REQUIRED_SESSION_CAPABILITIES;
use ash_app_server_protocol::protocol::initialize::ensure_protocol_compatible;
use ash_client::OperationClient;
use std::fmt;
use std::path::PathBuf;
use std::sync::Arc;

/// Startup inputs for an embedded App Server connection.
#[derive(Clone)]
pub struct InProcessClientOptions {
    pub profile_root: PathBuf,
    codex_home: Option<PathBuf>,
    pub dir_root: Option<PathBuf>,
    pub client_info: ClientInfo,
    pub capabilities: ClientCapabilities,
    pub slash_commands: SlashCommandCatalog,
    pub built_in_skills: BuiltInSkillRoot,
    pub session_state_mode: SessionStateMode,
    model_operation_client: Option<Arc<dyn OperationClient>>,
    host_grok_auth: bool,
    product_services: Option<LocalProductServicesConfig>,
    connector_runtime: Option<Arc<LocalConnectorRuntime>>,
}

impl InProcessClientOptions {
    pub fn new(profile_root: impl Into<PathBuf>, client_info: ClientInfo) -> Self {
        Self {
            profile_root: profile_root.into(),
            codex_home: None,
            dir_root: None,
            client_info,
            capabilities: ClientCapabilities::default(),
            slash_commands: SlashCommandCatalog::default(),
            built_in_skills: BuiltInSkillRoot::AutoDetect,
            session_state_mode: SessionStateMode::Durable,
            model_operation_client: None,
            host_grok_auth: false,
            product_services: None,
            connector_runtime: None,
        }
    }

    pub fn with_capabilities(mut self, capabilities: ClientCapabilities) -> Self {
        self.capabilities = capabilities;
        self
    }

    pub fn with_slash_command_catalog(mut self, slash_commands: SlashCommandCatalog) -> Self {
        self.slash_commands = slash_commands;
        self
    }

    /// Enables local filesystem and shell tools under one directory root.
    pub fn with_dir_root(mut self, dir: impl Into<PathBuf>) -> Self {
        self.dir_root = Some(dir.into());
        self
    }

    pub fn with_built_in_skill_root(mut self, root: impl Into<PathBuf>) -> Self {
        self.built_in_skills = BuiltInSkillRoot::Explicit(root.into());
        self
    }

    pub fn without_built_in_skills(mut self) -> Self {
        self.built_in_skills = BuiltInSkillRoot::Unavailable;
        self
    }

    /// Selects whether Session and Thread event history is recovered from profile storage.
    pub fn with_session_state_mode(mut self, mode: SessionStateMode) -> Self {
        self.session_state_mode = mode;
        self
    }

    /// Replaces the production model operation client for this embedded composition.
    pub fn with_model_operation_client(mut self, client: Arc<dyn OperationClient>) -> Self {
        self.model_operation_client = Some(client);
        self
    }

    pub fn with_codex_home(mut self, home: impl Into<PathBuf>) -> Self {
        self.codex_home = Some(home.into());
        self
    }

    /// Reads the backend host's Grok login when Ash has no xAI credential.
    pub fn with_host_grok_auth(mut self) -> Self {
        self.host_grok_auth = true;
        self
    }

    /// Installs product-pinned Extensions roots and public Connector OAuth adapters.
    pub fn with_product_services(mut self, services: LocalProductServicesConfig) -> Self {
        self.product_services = Some(services);
        self
    }

    /// Supplies the Connector authority and its shared credential storage to this composition.
    pub fn with_connector_runtime(mut self, runtime: LocalConnectorRuntime) -> Self {
        self.connector_runtime = Some(Arc::new(runtime));
        self
    }

    /// Loads the distribution-owned product services document selected for this process.
    ///
    /// Product hosts call this explicitly while composing an embedded App Server so Extensions
    /// trust roots and public Connector adapters remain host inputs rather than hidden defaults.
    pub fn with_discovered_product_services(
        self,
    ) -> Result<Self, ash_app_server::OpenAppServerError> {
        let Some(services) = ash_app_server::load_discovered_product_services(&self.profile_root)?
        else {
            return Ok(self);
        };
        Ok(self.with_product_services(services))
    }
}

impl fmt::Debug for InProcessClientOptions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("InProcessClientOptions")
            .field("profile_root", &self.profile_root)
            .field("codex_home", &self.codex_home)
            .field("dir_root", &self.dir_root)
            .field("client_info", &self.client_info)
            .field("capabilities", &self.capabilities)
            .field("slash_commands", &self.slash_commands)
            .field("built_in_skills", &self.built_in_skills)
            .field("session_state_mode", &self.session_state_mode)
            .field(
                "model_operation_client_injected",
                &self.model_operation_client.is_some(),
            )
            .field(
                "product_services_injected",
                &self.product_services.is_some(),
            )
            .field(
                "connector_runtime_injected",
                &self.connector_runtime.is_some(),
            )
            .finish()
    }
}

impl PartialEq for InProcessClientOptions {
    fn eq(&self, other: &Self) -> bool {
        self.profile_root == other.profile_root
            && self.codex_home == other.codex_home
            && self.dir_root == other.dir_root
            && self.client_info == other.client_info
            && self.capabilities == other.capabilities
            && self.slash_commands == other.slash_commands
            && self.built_in_skills == other.built_in_skills
            && self.session_state_mode == other.session_state_mode
            && match (&self.model_operation_client, &other.model_operation_client) {
                (Some(left), Some(right)) => Arc::ptr_eq(left, right),
                (None, None) => true,
                _ => false,
            }
            && self.product_services == other.product_services
            && match (&self.connector_runtime, &other.connector_runtime) {
                (Some(left), Some(right)) => Arc::ptr_eq(left, right),
                (None, None) => true,
                _ => false,
            }
    }
}

impl Eq for InProcessClientOptions {}

/// Shared lifetime of one embedded directory and its queue scheduler.
struct EmbeddedHost {
    executor: tokio::runtime::Handle,
    server: Arc<AppServer>,
    queue: Option<queue_runtime::QueueRuntime>,
    ownership: Ownership,
}

enum Ownership {
    Embedded,
    External,
}

impl EmbeddedHost {
    fn start(server: Arc<AppServer>, ownership: Ownership) -> Result<Arc<Self>, ClientError> {
        let executor = tokio::runtime::Handle::current();
        let queue = server.start_queue().map_err(ClientError::Transport)?;
        Ok(Arc::new(Self {
            executor,
            server,
            queue,
            ownership,
        }))
    }

    async fn release(host: Arc<Self>) {
        // Exactly one of the shared host or connection handles performs final shutdown.
        if let Some(host) = Arc::into_inner(host) {
            if let Some(queue) = host.queue {
                queue.shutdown().await;
            }
            if matches!(host.ownership, Ownership::Embedded) {
                host.server.shutdown().await;
            }
        }
    }

    fn retire(host: Arc<Self>, connection: Option<ConnectionState>) {
        let executor = host.executor.clone();
        executor.spawn(async move {
            if let Some(connection) = connection {
                host.server.close_connection(connection).await;
            }
            Self::release(host).await;
        });
    }
}

/// In-memory transport that still exercises the versioned JSON-RPC protocol.
pub struct InProcessTransport {
    active: Option<(Arc<EmbeddedHost>, ConnectionState)>,
    notifications: Vec<String>,
}

impl InProcessTransport {
    /// Takes ownership of the server as well as its queue.
    pub fn from_server(server: AppServer) -> Self {
        let host = EmbeddedHost::start(server.into_shared(), Ownership::Embedded)
            .expect("embedded queue scheduler must start");
        let connection = host.server.connection();
        Self::new(host, connection)
    }

    /// The caller retains responsibility for shutting down the shared server.
    pub fn from_shared_server(server: Arc<AppServer>) -> Self {
        let host = EmbeddedHost::start(server, Ownership::External)
            .expect("embedded queue scheduler must start");
        let connection = host.server.connection();
        Self::new(host, connection)
    }

    fn new(host: Arc<EmbeddedHost>, connection: ConnectionState) -> Self {
        Self {
            active: Some((host, connection)),
            notifications: Vec::new(),
        }
    }

    /// Releases this connection and waits for any final queue delivery.
    pub async fn shutdown(mut self) {
        if let Some((host, connection)) = self.active.take() {
            host.server.close_connection(connection).await;
            EmbeddedHost::release(host).await;
        }
    }
}

impl AppServerClient<InProcessTransport> {
    pub async fn shutdown(self) {
        self.into_transport().shutdown().await;
    }
}

impl Drop for InProcessTransport {
    fn drop(&mut self) {
        if let Some((host, connection)) = self.active.take() {
            EmbeddedHost::retire(host, Some(connection));
        }
    }
}

/// A host may create multiple independently initialized connections.
#[derive(Clone)]
pub struct InProcessAppServer {
    host: Option<Arc<EmbeddedHost>>,
    pub(crate) client_info: ClientInfo,
    pub(crate) capabilities: ClientCapabilities,
}

impl InProcessAppServer {
    fn host(&self) -> &Arc<EmbeddedHost> {
        self.host.as_ref().expect("live host")
    }
    pub(crate) fn server(&self) -> &AppServer {
        &self.host().server
    }
    pub async fn connect(&self) -> Result<AppServerClient<InProcessTransport>, ClientError> {
        self.initialize(self.server().connection()).await
    }
    async fn initialize(
        &self,
        connection: ConnectionState,
    ) -> Result<AppServerClient<InProcessTransport>, ClientError> {
        let transport = InProcessTransport::new(Arc::clone(self.host()), connection);
        let mut client = AppServerClient::new(transport);
        let result = client
            .initialize(InitializeParams {
                client_info: self.client_info.clone(),
                capabilities: self.capabilities.clone(),
            })
            .await
            .and_then(|initialized| {
                ensure_protocol_compatible(&initialized, REQUIRED_SESSION_CAPABILITIES)
                    .map_err(|error| ClientError::Protocol(error.to_string()))
            });
        if let Err(error) = result {
            client.shutdown().await;
            return Err(error);
        }
        Ok(client)
    }
    /// Connections already opened from this host remain valid until they are released.
    pub async fn shutdown(mut self) {
        if let Some(host) = self.host.take() {
            EmbeddedHost::release(host).await;
        }
    }
}

impl Drop for InProcessAppServer {
    fn drop(&mut self) {
        if let Some(host) = self.host.take() {
            EmbeddedHost::retire(host, None);
        }
    }
}

impl JsonRpcTransport for InProcessTransport {
    async fn round_trip(&mut self, request: &str) -> Result<String, ClientError> {
        let (host, connection) = self.active.as_mut().expect("live connection");
        let response = host.server.handle_json(connection, request).await;
        self.notifications
            .extend(host.server.drain_notifications(connection));
        Ok(response)
    }
    fn drain_notifications(&mut self) -> Result<Vec<String>, ClientError> {
        let (host, connection) = self.active.as_mut().expect("live connection");
        self.notifications
            .extend(host.server.drain_notifications(connection));
        Ok(std::mem::take(&mut self.notifications))
    }
}

/// Opens an initialized product-host connection on the embedding runtime.
pub async fn start_in_process_client(
    options: InProcessClientOptions,
) -> Result<AppServerClient<InProcessTransport>, ClientError> {
    let host = open_in_process_app_server(options).await?;
    let result = host
        .initialize(host.server().product_host_connection())
        .await;
    host.shutdown().await;
    result
}

pub async fn open_in_process_app_server(
    options: InProcessClientOptions,
) -> Result<InProcessAppServer, ClientError> {
    let mut server_options = AppServerOptions::new(options.profile_root)
        .with_session_state_mode(options.session_state_mode)
        .with_slash_command_catalog(options.slash_commands);
    if let Some(home) = options.codex_home {
        server_options = server_options.with_codex_home(home);
    }
    if options.host_grok_auth {
        server_options = server_options.with_host_grok_auth();
    }
    server_options.built_in_skills = options.built_in_skills;
    if let Some(dir_root) = options.dir_root {
        server_options = server_options.with_dir_root(dir_root);
    }
    if let Some(client) = options.model_operation_client {
        server_options = server_options.with_model_operation_client(client);
    }
    if let Some(services) = options.product_services {
        server_options = server_options.with_product_services(services);
    }
    if let Some(runtime) = options.connector_runtime {
        server_options = server_options.with_connector_runtime((*runtime).clone());
    }
    let server = open_app_server(server_options)
        .await
        .map_err(|error| ClientError::Transport(error.to_string()))?;
    let server = server.into_shared();
    let host = EmbeddedHost::start(server, Ownership::Embedded)?;
    Ok(InProcessAppServer {
        host: Some(host),
        client_info: options.client_info,
        capabilities: options.capabilities,
    })
}

use std::error::Error;
use std::sync::Arc;
use std::time::Duration;

use rmcp::model::{
    CallToolRequest, CallToolRequestParams, CallToolResult, ClientConfig, ClientRequest,
    ElicitationCapability, FormElicitationCapability, Implementation, ListToolsRequest,
    ListToolsResult, PaginatedRequestParams, ProtocolVersion, ReadResourceRequest,
    ReadResourceRequestParams, ReadResourceResult, ServerResult,
};
use rmcp::service::{
    ClientServiceExt, PeerRequestOptions, RequestHandle, RoleClient, RunningService, ServiceError,
};
use rmcp::transport::streamable_http_client::StreamableHttpClientTransportConfig;
use rmcp::transport::{IntoTransport, StreamableHttpClientTransport};

use crate::ServerInfo;
use crate::error::RmcpClientError;
use crate::handler::{ClientRuntimeHandler, McpClientHost, NoopMcpClientHost, SessionHost};
use crate::transport::{HttpAuthorization, StdioServerCommand, StreamableHttpServer};

const SANDBOX_LAUNCHER: &str = "io.github.chogng.ash/sandbox-launcher";
const SANDBOX_STATE: &str = "io.github.chogng.ash/sandbox-state";

fn apply_sandbox_state(
    request: &mut CallToolRequestParams,
    state: Option<&serde_json::Value>,
    launcher: Option<&serde_json::Value>,
) {
    // These keys describe host enforcement. A caller cannot delegate a launcher
    // or invent a policy for HTTP, direct stdio, or a non-participating peer.
    if let Some(meta) = request.meta.as_mut() {
        for key in [
            SANDBOX_STATE,
            SANDBOX_LAUNCHER,
            "codex/sandbox-state",
            "codex/sandbox-state-meta",
            "codex/sandbox-launcher",
        ] {
            meta.remove(key);
        }
        if meta.is_empty() {
            request.meta = None;
        }
    }
    if let Some(state) = state {
        let meta = request.meta.get_or_insert_with(Default::default);
        meta.insert(SANDBOX_STATE.to_owned(), state.clone());
        if let Some(launcher) = launcher {
            meta.insert(SANDBOX_LAUNCHER.to_owned(), launcher.clone());
        }
    }
}

/// Deadlines applied independently to initialize, normal requests, and shutdown.
#[derive(Clone, Copy, Debug)]
pub struct RmcpTimeouts {
    pub initialize: Duration,
    pub request: Duration,
    pub shutdown: Duration,
}

impl Default for RmcpTimeouts {
    fn default() -> Self {
        Self {
            initialize: Duration::from_secs(10),
            request: Duration::from_secs(60),
            shutdown: Duration::from_secs(5),
        }
    }
}

/// Client identity, host callbacks, and operation deadlines for a new MCP session.
#[derive(Clone)]
pub struct RmcpClientOptions {
    client_info: ClientConfig,
    host: Arc<dyn McpClientHost>,
    timeouts: RmcpTimeouts,
}

impl std::fmt::Debug for RmcpClientOptions {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("RmcpClientOptions")
            .field("client_info", &self.client_info)
            .field("host", &"<dyn McpClientHost>")
            .field("timeouts", &self.timeouts)
            .finish()
    }
}

impl RmcpClientOptions {
    pub fn new(name: impl Into<String>, version: impl Into<String>) -> Self {
        // This client explicitly uses the initialize handshake for stateful servers.
        let client_info = ClientConfig::new(Default::default(), Implementation::new(name, version))
            .with_protocol_version(ProtocolVersion::LATEST_WITH_INITIALIZE);
        Self {
            client_info,
            host: Arc::new(NoopMcpClientHost),
            timeouts: RmcpTimeouts::default(),
        }
    }

    pub fn with_client_info(mut self, client_info: ClientConfig) -> Self {
        self.client_info = client_info;
        self
    }

    pub fn with_host(mut self, host: Arc<dyn McpClientHost>) -> Self {
        self.host = host;
        self
    }

    /// Advertises the host's durable, tool-requested result disclosure protocol.
    pub fn with_result_review(mut self) -> Self {
        self.client_info
            .capabilities
            .extensions
            .get_or_insert_with(Default::default)
            .insert(
                "ash/resultReview".into(),
                serde_json::Map::from_iter([("versions".into(), serde_json::json!([1]))]),
            );
        self
    }

    /// Advertises validated form elicitation when the installed host can durably route it.
    pub fn with_form_elicitation(mut self) -> Self {
        self.client_info.capabilities.elicitation = Some(
            ElicitationCapability::new()
                .with_form(FormElicitationCapability::new().with_schema_validation(false)),
        );
        self
    }

    /// Negotiates the stable MCP Apps MIME after the product host installs an isolated UI consumer.
    pub fn with_mcp_apps(mut self) -> Self {
        self.client_info
            .capabilities
            .extensions
            .get_or_insert_with(Default::default)
            .insert(
                "io.modelcontextprotocol/ui".into(),
                serde_json::Map::from_iter([(
                    "mimeTypes".into(),
                    serde_json::json!(["text/html;profile=mcp-app"]),
                )]),
            );
        self
    }

    pub fn with_timeouts(mut self, timeouts: RmcpTimeouts) -> Self {
        self.timeouts = timeouts;
        self
    }
}

/// One initialized, isolated MCP client session.
///
/// The client exposes RMCP wire models intentionally. Product catalog projection, approval,
/// durable tool results, credential persistence, and reconnect policy belong to higher layers.
pub struct RmcpClient {
    service: RunningService<RoleClient, ClientRuntimeHandler>,
    server_info: ServerInfo,
    process_failure: Arc<std::sync::OnceLock<String>>,
    sandbox_state: Option<serde_json::Value>,
    sandbox_launcher: Option<serde_json::Value>,
    timeouts: RmcpTimeouts,
    tool_timeout: Duration,
    host: Arc<SessionHost>,
    elicitation_calls: Option<tokio::sync::Mutex<()>>,
}

impl RmcpClient {
    /// Initialize a client over a caller-provided RMCP transport.
    ///
    /// Use this integration point for custom transports. Process placement and
    /// stdio policy negotiation are handled by `Self::connect_stdio`.
    pub async fn connect<T, E, A>(
        transport: T,
        options: RmcpClientOptions,
    ) -> Result<Self, RmcpClientError>
    where
        T: IntoTransport<RoleClient, E, A>,
        E: Error + Send + Sync + 'static,
    {
        let RmcpClientOptions {
            client_info,
            host,
            timeouts,
        } = options;
        let elicitation_calls = client_info
            .capabilities
            .elicitation
            .as_ref()
            .map(|_| tokio::sync::Mutex::new(()));
        let host = Arc::new(SessionHost::new(host));
        let handler = ClientRuntimeHandler::new(client_info, host.clone());
        let initialize =
            handler.serve_with_lifecycle(transport, rmcp::service::ClientLifecycleMode::Initialize);
        let service = tokio::time::timeout(timeouts.initialize, initialize)
            .await
            .map_err(|_| RmcpClientError::InitializeTimeout(timeouts.initialize))?
            .map_err(|error| RmcpClientError::Initialize(Box::new(error)))?;
        let peer_info = service
            .peer()
            .peer_info()
            .ok_or(RmcpClientError::MissingServerInfo)?;
        // RMCP also uses peer info for discovery, where the server identity is optional.
        // This client uses initialize, which requires an identity in the response.
        let identity = peer_info
            .server_info
            .clone()
            .ok_or(RmcpClientError::MissingServerInfo)?;
        let mut server_info = ServerInfo::new(peer_info.capabilities.clone())
            .with_protocol_version(peer_info.protocol_version.clone())
            .with_server_info(identity);
        server_info.instructions = peer_info.instructions.clone();
        server_info.meta = peer_info.meta.clone();
        Ok(Self {
            service,
            server_info,
            process_failure: Arc::default(),
            sandbox_state: None,
            sandbox_launcher: None,
            tool_timeout: timeouts.request,
            timeouts,
            host,
            elicitation_calls,
        })
    }

    /// Start a host-selected process and initialize a session within one deadline.
    pub async fn connect_stdio(
        command: StdioServerCommand,
        options: RmcpClientOptions,
    ) -> Result<Self, RmcpClientError> {
        let budget = options.timeouts.initialize;
        tokio::time::timeout(budget, async move {
            let mut transport = command
                .launch()
                .await
                .map_err(RmcpClientError::TransportStart)?;
            let state = transport.sandbox_state.take();
            let launcher = transport.sandbox_launcher.take();
            let failure = transport.failure.clone();
            let mut client = Self::connect(transport, options).await.map_err(|error| {
                failure
                    .get()
                    .cloned()
                    .map(RmcpClientError::ProcessStopped)
                    .unwrap_or(error)
            })?;
            client.process_failure = failure;
            if client
                .server_info
                .capabilities
                .experimental
                .as_ref()
                .is_some_and(|extensions| extensions.contains_key(SANDBOX_STATE))
            {
                client.sandbox_state = state;
                client.sandbox_launcher = launcher;
            }
            Ok(client)
        })
        .await
        .map_err(|_| RmcpClientError::InitializeTimeout(budget))?
    }

    /// Initialize an MCP session over Streamable HTTP using RMCP's reqwest transport.
    pub async fn connect_streamable_http(
        server: StreamableHttpServer,
        options: RmcpClientOptions,
    ) -> Result<Self, RmcpClientError> {
        let (uri, authorization) = server.into_parts();
        let mut transport_config = StreamableHttpClientTransportConfig::with_uri(uri);
        let credentials = match authorization {
            HttpAuthorization::Unauthenticated => None,
            HttpAuthorization::Bearer(token) => {
                transport_config = transport_config.auth_header(token.into_inner());
                None
            }
            HttpAuthorization::Managed(credentials) => Some(credentials.0),
        };
        // Preserve the SDK's OS trust, no redirects, and disabled idle pooling.
        let client = ash_http_client::ReqwestHttpClient::sdk_client_builder()
            .map_err(|error| RmcpClientError::TransportStart(std::io::Error::other(error)))?
            .pool_max_idle_per_host(0)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| RmcpClientError::TransportStart(std::io::Error::other(error)))?;
        if let Some(credentials) = credentials.clone() {
            // Token rotation has its own bounded provider deadline; initialization gets its full
            // MCP deadline only after authentication is ready. Dropping this wait never drops storage.
            credentials
                .bearer(None)
                .await
                .map_err(RmcpClientError::TransportStart)?;
        }
        let transport = StreamableHttpClientTransport::with_client(
            crate::http_auth::AuthenticatedClient {
                client,
                credentials,
            },
            transport_config,
        );
        Self::connect(transport, options).await
    }

    pub fn server_info(&self) -> &ServerInfo {
        &self.server_info
    }

    pub fn is_closed(&self) -> bool {
        self.service.is_closed() || self.service.peer().is_transport_closed()
    }

    pub async fn list_tools(&self) -> Result<ListToolsResult, RmcpClientError> {
        self.list_tools_page(None).await
    }

    pub async fn list_tools_after(
        &self,
        cursor: impl Into<String>,
    ) -> Result<ListToolsResult, RmcpClientError> {
        let mut params = PaginatedRequestParams::default();
        params.cursor = Some(cursor.into());
        self.list_tools_page(Some(params)).await
    }

    async fn list_tools_page(
        &self,
        params: Option<PaginatedRequestParams>,
    ) -> Result<ListToolsResult, RmcpClientError> {
        let request = match params {
            Some(params) => ListToolsRequest::with_param(params),
            None => ListToolsRequest::default(),
        };
        match self
            .send_request("tools/list", ClientRequest::ListToolsRequest(request))
            .await?
        {
            ServerResult::ListToolsResult(result) => Ok(result),
            _ => Err(RmcpClientError::Request {
                operation: "tools/list",
                source: ServiceError::UnexpectedResponse,
            }),
        }
    }

    /// A host-selected deadline for tool execution only. Discovery, queuing,
    /// startup and shutdown retain their independent request budgets.
    pub fn with_tool_timeout(mut self, timeout: Duration) -> Self {
        self.tool_timeout = timeout;
        self
    }

    pub async fn call_tool(
        &self,
        request: CallToolRequestParams,
    ) -> Result<CallToolResult, RmcpClientError> {
        self.call_tool_with_cancellation(request, std::future::pending())
            .await
    }

    /// Call a tool and send protocol cancellation when the supplied future resolves.
    pub async fn call_tool_with_cancellation<F>(
        &self,
        mut request: CallToolRequestParams,
        cancellation: F,
    ) -> Result<CallToolResult, RmcpClientError>
    where
        F: Future<Output = String>,
    {
        apply_sandbox_state(
            &mut request,
            self.sandbox_state.as_ref(),
            self.sandbox_launcher.as_ref(),
        );
        match self
            .send_request_with_cancellation(
                "tools/call",
                ClientRequest::CallToolRequest(CallToolRequest::new(request)),
                cancellation,
            )
            .await?
        {
            ServerResult::CallToolResult(result) => Ok(result),
            _ => Err(RmcpClientError::Request {
                operation: "tools/call",
                source: ServiceError::UnexpectedResponse,
            }),
        }
    }

    /// Reads a resource from this exact session and propagates request cancellation to the peer.
    pub async fn read_resource_with_cancellation<F>(
        &self,
        uri: String,
        cancellation: F,
    ) -> Result<ReadResourceResult, RmcpClientError>
    where
        F: Future<Output = String>,
    {
        match self
            .send_request_with_cancellation(
                "resources/read",
                ClientRequest::ReadResourceRequest(ReadResourceRequest::new(
                    ReadResourceRequestParams::new(uri),
                )),
                cancellation,
            )
            .await?
        {
            ServerResult::ReadResourceResult(result) => Ok(result),
            _ => Err(RmcpClientError::Request {
                operation: "resources/read",
                source: ServiceError::UnexpectedResponse,
            }),
        }
    }

    /// Cancel the session and wait up to the configured shutdown deadline for transport cleanup.
    pub async fn shutdown(mut self) -> Result<(), RmcpClientError> {
        match self
            .service
            .close_with_timeout(self.timeouts.shutdown)
            .await
            .map_err(RmcpClientError::Shutdown)?
        {
            Some(_) => Ok(()),
            None => Err(RmcpClientError::ShutdownTimeout(self.timeouts.shutdown)),
        }
    }

    async fn send_request(
        &self,
        operation: &'static str,
        request: ClientRequest,
    ) -> Result<ServerResult, RmcpClientError> {
        self.send_request_with_cancellation(operation, request, std::future::pending())
            .await
    }

    async fn send_request_with_cancellation<F>(
        &self,
        operation: &'static str,
        request: ClientRequest,
        cancellation: F,
    ) -> Result<ServerResult, RmcpClientError>
    where
        F: Future<Output = String>,
    {
        tokio::pin!(cancellation);
        if let Some(reason) = self.process_failure.get() {
            return Err(RmcpClientError::ProcessStopped(reason.clone()));
        }
        let stopped = |error| {
            self.process_failure
                .get()
                .cloned()
                .map(RmcpClientError::ProcessStopped)
                .unwrap_or(error)
        };
        // MCP elicitation does not identify its originating client request. Keep
        // one request per interactive server session so a callback cannot use another
        // concurrent Turn's authority; different server sessions remain independent.
        let call = if let Some(calls) = &self.elicitation_calls {
            Some(tokio::select! {
                biased;
                reason = &mut cancellation => return Err(RmcpClientError::Cancelled { operation, reason }),
                permit = tokio::time::timeout(self.timeouts.request, calls.lock()) => permit.map_err(|_| RmcpClientError::RequestTimeout { operation, duration: self.timeouts.request })?,
            })
        } else {
            None
        };
        let _context = call
            .as_ref()
            .map(|_| self.host.bind(self.host.delegate.capture_request_context()));
        let handle = self
            .service
            .peer()
            .send_request_with_option(request, PeerRequestOptions::no_options())
            .await
            .map_err(|source| stopped(RmcpClientError::Request { operation, source }))?;
        self.await_request(operation, handle, &mut cancellation)
            .await
            .map_err(stopped)
    }

    async fn await_request<F>(
        &self,
        operation: &'static str,
        mut handle: RequestHandle<RoleClient>,
        cancellation: F,
    ) -> Result<ServerResult, RmcpClientError>
    where
        F: Future<Output = String>,
    {
        tokio::pin!(cancellation);
        let duration = if operation == "tools/call" {
            self.tool_timeout
        } else {
            self.timeouts.request
        };
        let timeout = tokio::time::sleep(duration);
        tokio::pin!(timeout);
        tokio::select! {
            biased;
            response = &mut handle.rx => {
                response
                    .map_err(|_| RmcpClientError::Request {
                        operation,
                        source: ServiceError::TransportClosed,
                    })?
                    .map_err(|source| RmcpClientError::Request { operation, source })
            }
            reason = &mut cancellation => {
                let _ = handle.cancel(Some(reason.clone())).await;
                Err(RmcpClientError::Cancelled { operation, reason })
            }
            () = &mut timeout => {
                let _ = handle
                    .cancel(Some(RequestHandle::<RoleClient>::REQUEST_TIMEOUT_REASON.into()))
                    .await;
                Err(RmcpClientError::RequestTimeout {
                    operation,
                    duration,
                })
            }
        }
    }
}

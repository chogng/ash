use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::mpsc;
use std::thread;
use std::thread::JoinHandle;

use ash_async_utils::CancellationToken;
use ash_core::ToolInteractionService;
use ash_mcp::McpCallError;
use ash_mcp::McpRuntime;
use ash_mcp::McpRuntimeOptions;
use ash_mcp::McpServerDefinition;
use ash_mcp::McpServerTransport;
use ash_mcp::McpSessionFactory;
use ash_mcp::McpToolBinding;
use ash_mcp::RmcpSessionFactory;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use ash_tools::ToolOutput;
use core_api::HookEventScope;

use crate::status::McpRuntimeStatusSnapshot;
use crate::status::McpServerRuntimeState;
use crate::status::McpServerRuntimeStatus;

const MCP_COMMAND_QUEUE_CAPACITY: usize = 64;

/// The runtime owns both leases while the call is in flight, even if the
/// caller drops its response future. Return them with the result for review.
#[derive(Default)]
pub(crate) struct CallLeases {
    pub(crate) _connector: Option<connectors::ConnectorInvocationLease>,
    pub(crate) _runtime: Option<Box<dyn crate::connector::RuntimeInvocationLease>>,
}

enum RuntimeCommand {
    Call {
        prepared: Box<McpPreparedCall>,
        cancellation: CancellationToken,
        interactions: Option<Arc<dyn ToolInteractionService>>,
        hook_scope: Option<HookEventScope>,
        leases: CallLeases,
        response: tokio::sync::oneshot::Sender<(Result<ToolOutput, McpCallError>, CallLeases)>,
    },
    ReadResource {
        binding: McpToolBinding,
        uri: String,
        cancellation: CancellationToken,
        response: mpsc::Sender<Result<ash_protocol::ToolOutputArtifact, McpCallError>>,
    },
    Shutdown,
}

struct RuntimeStartup {
    definitions: Vec<ToolDefinition>,
    app_definitions: Vec<ToolDefinition>,
    app_tools: BTreeMap<ToolName, serde_json::Value>,
    bindings: BTreeMap<ToolName, McpToolBinding>,
    activities: BTreeMap<ToolName, serde_json::Value>,
    status: McpRuntimeStatusSnapshot,
}

/// Exact MCP route and arguments admitted for one runtime dispatch.
///
/// The owner creates this value from its immutable startup catalog. App Server keeps the owner
/// inside its generation-bound per-call binding, so a later catalog replacement cannot change the
/// route or arguments used by an already prepared Tool Call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct McpPreparedCall {
    pub(crate) meta: Option<serde_json::Map<String, serde_json::Value>>,
    binding: McpToolBinding,
    arguments: serde_json::Value,
    activity: Option<ash_protocol::ToolActivity>,
}

impl McpPreparedCall {
    pub(crate) fn stage_file(
        &mut self,
        input: &std::path::Path,
        output: Option<&std::path::Path>,
    ) -> Result<(), core_api::CoreError> {
        let path = |value: &std::path::Path| {
            serde_json::to_value(value)
                .map_err(|error| core_api::CoreError::Execution(error.to_string()))
        };
        let version = if let Some(sources) = self.arguments.get_mut("source_files") {
            let sources = sources
                .as_array_mut()
                .ok_or_else(|| core_api::CoreError::InvalidInput("Invalid file inputs".into()))?;
            for (index, source) in sources.iter_mut().enumerate() {
                source["path"] = path(&input.with_file_name(format!("input-{index}")))?;
            }
            self.arguments["path"] = path(output.ok_or_else(|| {
                core_api::CoreError::Policy("Missing file creation slot".into())
            })?)?;
            2
        } else {
            self.arguments["path"] = path(input)?;
            1
        };
        let output = output.map(path).transpose()?;
        self.meta = Some(
            [(
                "ash/file".into(),
                serde_json::json!({"version":version, "output":output}),
            )]
            .into_iter()
            .collect(),
        );
        Ok(())
    }

    pub(crate) fn activity(&self) -> Option<ash_protocol::ToolActivity> {
        self.activity.clone()
    }
    pub(crate) fn binding(&self) -> &McpToolBinding {
        &self.binding
    }
}

/// Extension handle for one continuously driven MCP runtime.
///
/// The worker owns all live sessions. Tool tasks await their own response
/// channels while synchronous callers use the same queue through a bridge.
pub(crate) struct McpRuntimeOwner {
    commands: Option<tokio::sync::mpsc::Sender<RuntimeCommand>>,
    app_definitions: Vec<ToolDefinition>,
    app_tools: BTreeMap<ToolName, serde_json::Value>,
    definitions: Vec<ToolDefinition>,
    bindings: BTreeMap<ToolName, McpToolBinding>,
    activities: BTreeMap<ToolName, serde_json::Value>,
    status: McpRuntimeStatusSnapshot,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl McpRuntimeOwner {
    pub(crate) fn start(
        definitions: Vec<McpServerDefinition>,
        options: McpRuntimeOptions,
    ) -> Result<Self, McpRuntimeOwnerError> {
        Self::start_with_factory(definitions, options, Arc::new(RmcpSessionFactory))
    }

    pub(crate) fn start_with_factory(
        definitions: Vec<McpServerDefinition>,
        options: McpRuntimeOptions,
        factory: Arc<dyn McpSessionFactory>,
    ) -> Result<Self, McpRuntimeOwnerError> {
        let (commands, receiver) = tokio::sync::mpsc::channel(MCP_COMMAND_QUEUE_CAPACITY);
        let (startup_sender, startup_receiver) = mpsc::channel();
        let worker = thread::Builder::new()
            .name("ash-mcp-runtime".into())
            .spawn(move || run_worker(definitions, options, factory, receiver, startup_sender))
            .map_err(|error| McpRuntimeOwnerError(error.to_string()))?;
        let startup = match startup_receiver.recv() {
            Ok(Ok(startup)) => startup,
            Ok(Err(error)) => {
                let _ = worker.join();
                return Err(McpRuntimeOwnerError(error));
            }
            Err(_) => {
                let _ = worker.join();
                return Err(McpRuntimeOwnerError(
                    "MCP runtime worker stopped during startup".into(),
                ));
            }
        };
        Ok(Self {
            commands: Some(commands),
            definitions: startup.definitions,
            app_definitions: startup.app_definitions,
            app_tools: startup.app_tools,
            bindings: startup.bindings,
            activities: startup.activities,
            status: startup.status,
            worker: Mutex::new(Some(worker)),
        })
    }

    pub(crate) fn definitions(&self) -> &[ToolDefinition] {
        &self.definitions
    }

    pub(crate) fn app_definitions(&self) -> &[ToolDefinition] {
        &self.app_definitions
    }

    pub(crate) fn list_app_tools(
        &self,
        origin: &McpToolBinding,
        enabled: impl Fn(&ToolName) -> bool,
    ) -> Vec<serde_json::Value> {
        self.bindings
            .iter()
            .filter(|(name, binding)| {
                binding.remote().server() == origin.remote().server() && enabled(name)
            })
            .filter_map(|(name, _)| self.app_tools.get(name).cloned())
            .collect()
    }

    pub(crate) fn resolve_app_tool(
        &self,
        origin: &McpToolBinding,
        remote_name: &str,
    ) -> Option<&McpToolBinding> {
        self.bindings.values().find(|target| {
            target.remote().server() == origin.remote().server()
                && target.remote().remote_name() == remote_name
                && self
                    .app_definitions
                    .iter()
                    .any(|definition| &definition.name == target.exposed_name())
        })
    }

    pub(crate) fn resolve(&self, name: &ToolName) -> Option<&McpToolBinding> {
        self.bindings.get(name)
    }

    pub(crate) fn status(&self) -> &McpRuntimeStatusSnapshot {
        &self.status
    }

    pub(crate) fn prepare_call(
        &self,
        name: &ToolName,
        arguments: serde_json::Value,
    ) -> Result<McpPreparedCall, McpCallError> {
        if !arguments.is_object() {
            return Err(McpCallError::NotStarted(
                "MCP tool arguments must be a JSON object".into(),
            ));
        }
        let binding = self.bindings.get(name).cloned().ok_or_else(|| {
            McpCallError::NotStarted(format!("MCP tool is not available: {name}"))
        })?;
        let activity = self
            .activities
            .get(name)
            .map(|declaration| {
                if declaration
                    .get("version")
                    .and_then(serde_json::Value::as_u64)
                    != Some(1)
                {
                    return Err(McpCallError::NotStarted(
                        "unsupported tool activity version".into(),
                    ));
                }
                let value = if let Some(pointer) = declaration
                    .get("argumentPointer")
                    .and_then(serde_json::Value::as_str)
                {
                    if !pointer.starts_with('/') || pointer.len() > 512 {
                        return Err(McpCallError::NotStarted(
                            "invalid tool activity argument pointer".into(),
                        ));
                    }
                    arguments.pointer(pointer).cloned().ok_or_else(|| {
                        McpCallError::NotStarted("tool activity argument is missing".into())
                    })?
                } else {
                    declaration.get("activity").cloned().unwrap_or_default()
                };
                if value.to_string().len() > 128 * 1024 {
                    return Err(McpCallError::NotStarted(
                        "tool activity exceeds its byte limit".into(),
                    ));
                }
                let activity: ash_protocol::ToolActivity =
                    serde_json::from_value(value).map_err(|error| {
                        McpCallError::NotStarted(format!("invalid tool activity: {error}"))
                    })?;
                // These values cross the MCP boundary and will become durable, literal review evidence.
                if let ash_protocol::ToolActivity::Confirmation { presentation } = &activity {
                    use ash_protocol::ToolConfirmationPresentation as P;
                    let text = |value: &str, limit: usize| {
                        !value.trim().is_empty() && value.len() <= limit
                    };
                    let list = |values: &[String]| {
                        !values.is_empty()
                            && values.len() <= 32
                            && values.iter().all(|value| text(value, 4096))
                    };
                    let valid = match presentation {
                        P::ModifiedFiles { files } => {
                            !files.is_empty()
                                && files.len() <= 32
                                && files.iter().all(|file| {
                                    text(&file.path, 4096)
                                        && file.modified.len() <= 65536
                                        && file
                                            .original
                                            .as_ref()
                                            .is_none_or(|original| original.len() <= 65536)
                                })
                        }
                        P::AgentFeedbackReview { message } => text(message, 65536),
                        P::ExtensionsInstall { extensions } => {
                            list(extensions) && extensions.iter().all(|id| id.len() <= 256)
                        }
                        P::SandboxPrerequisite {
                            dependencies,
                            remediations,
                        } => list(dependencies) && list(remediations),
                        P::Authentication { provider } => text(provider, 256),
                    };
                    if !valid {
                        return Err(McpCallError::NotStarted(
                            "tool confirmation evidence is empty or exceeds its limits".into(),
                        ));
                    }
                }
                Ok(activity)
            })
            .transpose()?;
        Ok(McpPreparedCall {
            meta: None,
            binding,
            arguments,
            activity,
        })
    }

    pub(crate) fn read_resource(
        &self,
        binding: McpToolBinding,
        uri: String,
        cancellation: CancellationToken,
    ) -> Result<ash_protocol::ToolOutputArtifact, McpCallError> {
        let (response, receiver) = mpsc::channel();
        self.commands
            .as_ref()
            .ok_or_else(|| McpCallError::NotStarted("MCP runtime is shutting down".into()))?
            .try_send(RuntimeCommand::ReadResource {
                binding,
                uri,
                cancellation,
                response,
            })
            .map_err(|error| McpCallError::NotStarted(error.to_string()))?;
        receiver.recv().map_err(|_| {
            McpCallError::InvalidResult("MCP runtime stopped before resource delivery".into())
        })?
    }

    pub(crate) fn call(
        &self,
        prepared: McpPreparedCall,
        cancellation: CancellationToken,
        interactions: Option<Arc<dyn ToolInteractionService>>,
        hook_scope: Option<HookEventScope>,
    ) -> Result<ToolOutput, McpCallError> {
        ash_async_utils::block_on(self.call_async(
            prepared,
            cancellation,
            interactions,
            hook_scope,
            CallLeases::default(),
        ))?
        .0
    }

    pub(crate) async fn call_async(
        &self,
        prepared: McpPreparedCall,
        cancellation: CancellationToken,
        interactions: Option<Arc<dyn ToolInteractionService>>,
        hook_scope: Option<HookEventScope>,
        leases: CallLeases,
    ) -> Result<(Result<ToolOutput, McpCallError>, CallLeases), McpCallError> {
        let (response, receiver) = tokio::sync::oneshot::channel();
        self.commands
            .as_ref()
            .ok_or_else(|| McpCallError::NotStarted("MCP runtime is shutting down".into()))?
            .try_send(RuntimeCommand::Call {
                prepared: Box::new(prepared),
                cancellation,
                interactions,
                hook_scope,
                leases,
                response,
            })
            .map_err(|error| match error {
                tokio::sync::mpsc::error::TrySendError::Full(_) => {
                    McpCallError::NotStarted("MCP runtime command queue is full".into())
                }
                tokio::sync::mpsc::error::TrySendError::Closed(_) => {
                    McpCallError::NotStarted("MCP runtime worker is unavailable".into())
                }
            })?;
        receiver.await.map_err(|_| {
            McpCallError::OutcomeUncertain(
                "MCP runtime worker stopped before reporting an outcome".into(),
            )
        })
    }
}

impl Drop for McpRuntimeOwner {
    fn drop(&mut self) {
        if let Some(commands) = self.commands.take() {
            let _ = commands.try_send(RuntimeCommand::Shutdown);
            drop(commands);
        }
        if let Ok(worker) = self.worker.get_mut()
            && let Some(worker) = worker.take()
        {
            let _ = worker.join();
        }
    }
}

fn run_worker(
    definitions: Vec<McpServerDefinition>,
    options: McpRuntimeOptions,
    factory: Arc<dyn McpSessionFactory>,
    mut commands: tokio::sync::mpsc::Receiver<RuntimeCommand>,
    startup: mpsc::Sender<Result<RuntimeStartup, String>>,
) {
    let server_metadata = definitions
        .iter()
        .map(|definition| {
            let http_origin = match definition.transport() {
                McpServerTransport::Stdio(_) => None,
                McpServerTransport::StreamableHttp(server) => {
                    crate::status::http_origin(server.uri())
                }
            };
            (
                definition.id().clone(),
                definition.display_name().to_owned(),
                http_origin,
            )
        })
        .collect::<Vec<_>>();
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            let _ = startup.send(Err(error.to_string()));
            return;
        }
    };
    runtime.block_on(async move {
        let mcp = match McpRuntime::start_with_factory(definitions, factory, options).await {
            Ok(runtime) => runtime,
            Err(error) => {
                let _ = startup.send(Err(error.to_string()));
                return;
            }
        };
        let definitions = match mcp.catalog().model_definitions() {
            Ok(definitions) => definitions,
            Err(error) => {
                let _ = mcp.shutdown().await;
                let _ = startup.send(Err(error.to_string()));
                return;
            }
        };
        let app_definitions = match mcp.catalog().app_definitions() {
            Ok(definitions) => definitions,
            Err(error) => { let _ = mcp.shutdown().await; let _ = startup.send(Err(error.to_string())); return; }
        };
        let app_tools = mcp.catalog().tools().iter()
            .filter(|tool| app_definitions.iter().any(|definition| &definition.name == tool.binding().exposed_name()))
            .map(|tool| (tool.binding().exposed_name().clone(), tool.app_definition().clone()))
            .collect();
        let bindings = mcp
            .catalog()
            .tools()
            .iter()
            .map(|tool| {
                (
                    tool.binding().exposed_name().clone(),
                    tool.binding().clone(),
                )
            })
            .collect();
        let activities = mcp.catalog().tools().iter().filter_map(|tool| {
            tool.app_definition().get("_meta").and_then(|meta| meta.get("ash/activity"))
                .map(|value| (tool.binding().exposed_name().clone(), value.clone()))
        }).collect();
        let status = runtime_status(&mcp, &server_metadata);
        if startup
            .send(Ok(RuntimeStartup {
                definitions,
                app_definitions,
                app_tools,
                bindings,
                activities,
                status,
            }))
            .is_err()
        {
            let _ = mcp.shutdown().await;
            return;
        }

        let mcp = Arc::new(mcp);
        let mut calls = tokio::task::JoinSet::new();
        loop {
            tokio::select! {
                command = commands.recv() => {
                    match command {
                        Some(RuntimeCommand::Call {
                            prepared,
                            cancellation,
                            interactions,
                            hook_scope,
                            leases,
                            response,
                        }) => {
                            let mcp = Arc::clone(&mcp);
                            calls.spawn(async move {
                                let call = mcp.call_tool_with_meta(
                                    prepared.binding(),
                                    prepared.arguments.clone(),
                                    prepared.meta.clone(),
                                    &cancellation,
                                );
                                let result = match interactions {
                                    Some(interactions) => {
                                        crate::updates::with_active_tool_interactions(
                                            interactions,
                                            hook_scope,
                                            call,
                                        )
                                        .await
                                    }
                                    None => call.await,
                                };
                                let _ = response.send((result, leases));
                            });
                        }
                        Some(RuntimeCommand::ReadResource { binding, uri, cancellation, response }) => {
                            let mcp = Arc::clone(&mcp);
                            calls.spawn(async move { let _ = response.send(mcp.read_resource(&binding, uri, &cancellation).await); });
                        }
                        Some(RuntimeCommand::Shutdown) | None => break,
                    }
                }
                Some(_) = calls.join_next(), if !calls.is_empty() => {}
            }
        }
        calls.abort_all();
        while calls.join_next().await.is_some() {}
        if let Ok(mcp) = Arc::try_unwrap(mcp) {
            let _ = mcp.shutdown().await;
        }
    });
}

fn runtime_status(
    runtime: &McpRuntime,
    server_metadata: &[(ash_config::McpServerId, String, Option<String>)],
) -> McpRuntimeStatusSnapshot {
    let catalog_generation = runtime.catalog().generation();
    let mut servers = Vec::with_capacity(server_metadata.len());
    for (server_id, display_name, http_origin) in server_metadata {
        let tools = runtime
            .catalog()
            .tools()
            .iter()
            .filter(|tool| tool.binding().remote().server() == server_id)
            .collect::<Vec<_>>();
        let connection_generation = tools
            .iter()
            .map(|tool| tool.binding().connection_generation())
            .min();
        let (state, diagnostic) = match runtime.catalog_freshness(server_id) {
            Some(ash_mcp::McpCatalogFreshness::Fresh) => (McpServerRuntimeState::Connected, None),
            Some(ash_mcp::McpCatalogFreshness::Stale) => (McpServerRuntimeState::Stale, None),
            None => (
                McpServerRuntimeState::Unavailable,
                runtime
                    .diagnostics()
                    .iter()
                    .find(|diagnostic| diagnostic.server == *server_id)
                    .map(|diagnostic| diagnostic.message.clone()),
            ),
        };
        servers.push(McpServerRuntimeStatus {
            server_id: server_id.to_string(),
            display_name: display_name.clone(),
            state,
            catalog_generation,
            connection_generation,
            tool_count: tools.len() as u64,
            diagnostic,
            http_origin: http_origin.clone(),
        });
    }
    McpRuntimeStatusSnapshot {
        catalog_generation,
        servers,
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct McpRuntimeOwnerError(String);

impl std::fmt::Display for McpRuntimeOwnerError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for McpRuntimeOwnerError {}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;

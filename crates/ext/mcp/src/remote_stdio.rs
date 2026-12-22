//! Placement is selected by the host, outside manifests and MCP payloads.
//! Only the verified service package is mounted, without a workspace grant.
use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::io;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

use ash_config::McpServerId;
use ash_mcp::McpServerDefinition;
use ash_mcp::McpServerTransport;
use ash_rmcp_client::StdioServerCommand;
use ash_rmcp_client::StdioServerLauncher;
use ash_rmcp_client::StdioTransport;
use exec_server::ExecutionEnvironment;
use exec_server_protocol::FileAccess;
use exec_server_protocol::ProcessInput;
use exec_server_protocol::ProcessRead;
use exec_server_protocol::ProcessStart;
use exec_server_protocol::ProcessState;
use exec_server_protocol::Request;
use exec_server_protocol::Response;
use tokio_util::io::SyncIoBridge;

use crate::composition::McpInvocationAuthority;
use crate::composition::McpInvocationTransport;
use crate::composition::McpToolCompositionError;

#[derive(Clone, Default)]
pub(crate) struct Placement(Arc<BTreeMap<McpServerId, RemoteLauncher>>);

impl Placement {
    pub(crate) fn from_host(environments: &[ExecutionEnvironment]) -> Result<Self, String> {
        let Some(raw) = std::env::var_os("ASH_MCP_EXECUTORS") else {
            return Ok(Self::default());
        };
        Self::parse(
            raw.to_str().ok_or("Invalid MCP executor configuration")?,
            environments,
        )
    }

    fn parse(raw: &str, environments: &[ExecutionEnvironment]) -> Result<Self, String> {
        let routes: BTreeMap<String, String> = serde_json::from_str(raw)
            .map_err(|_| "Expected a JSON map of server IDs to execution environment IDs")?;
        let mut selected = BTreeMap::new();
        for (server, id) in routes {
            let server = McpServerId::new(server).map_err(|e| e.to_string())?;
            exec_server_protocol::validate_id(&id).map_err(|_| "Invalid MCP executor ID")?;
            let mut matching = environments
                .iter()
                .filter(|e| e.info().environment_id == id);
            let environment = matching.next().cloned();
            if matching.next().is_some() {
                return Err("Duplicate MCP executor identity".into());
            }
            selected.insert(server, RemoteLauncher { id, environment });
        }
        Ok(Self(Arc::new(selected)))
    }

    pub(crate) fn apply(
        &self,
        definitions: &mut [McpServerDefinition],
        authorities: &mut BTreeMap<McpServerId, McpInvocationAuthority>,
    ) -> Result<(), McpToolCompositionError> {
        for definition in definitions {
            let Some(launcher) = self.0.get(definition.id()) else {
                continue;
            };
            let authority = authorities
                .get_mut(definition.id())
                .ok_or_else(|| McpToolCompositionError::new("Missing MCP authority"))?;
            let McpServerTransport::Stdio(command) = definition.transport() else {
                return Err(McpToolCompositionError::new(
                    "Only packaged stdio servers support executor placement",
                ));
            };
            if authority
                .runtime_fence
                .as_ref()
                .and_then(|f| f.package_tool_set())
                .is_none()
                || authority.connector_fence.is_some()
            {
                return Err(McpToolCompositionError::new(
                    "Executor placement requires a standalone plugin server",
                ));
            }
            let command = command.clone().with_launcher(Arc::new(launcher.clone()));
            authority.transport = McpInvocationTransport::Executor {
                environment: launcher.id.clone(),
                incarnation: launcher
                    .environment
                    .as_ref()
                    .map(|e| e.info().incarnation.clone())
                    .unwrap_or_default(),
            };
            *definition = McpServerDefinition::new(
                definition.id().clone(),
                definition.display_name(),
                McpServerTransport::Stdio(command),
            )
            .map_err(|error| McpToolCompositionError::new(error.to_string()))?;
        }
        Ok(())
    }
}

#[derive(Clone)]
struct RemoteLauncher {
    id: String,
    environment: Option<ExecutionEnvironment>,
}

impl StdioServerLauncher for RemoteLauncher {
    fn launch(
        &self,
        command: StdioServerCommand,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = io::Result<StdioTransport>> + Send>>
    {
        let environment = self.environment.clone();
        Box::pin(async move {
            let environment =
                environment.ok_or_else(|| io::Error::other("MCP executor unavailable"))?;
            let (output, read) = tokio_util::io::simplex::new(65536);
            let (write, input) = tokio_util::io::simplex::new(65536);
            let input = SyncIoBridge::new(input);
            let output = SyncIoBridge::new(output);
            let cancellation = ash_async_utils::CancellationSource::new();
            let cancel = cancellation.cancel_on_drop();
            let token = cancellation.token();
            let guard = tokio::task::spawn_blocking(move || {
                start(environment, command, input, output, &token)
            })
            .await
            .map_err(io::Error::other)??;
            cancel.disarm();
            let failure = guard.0.failure.clone();
            Ok(StdioTransport::from_executor(read, write, guard)
                .with_process_failure(failure)
                .with_sandbox_state(Some(serde_json::json!({
                    "version": 1, "execution":"remote",
                    "filesystem":{"pluginRoot":"readOnly","pluginData":"none","workspace":"none"},
                    "network":{"mode":"denied"}
                }))))
        })
    }
}

struct Session {
    environment: ExecutionEnvironment,
    id: String,
    closed: AtomicBool,
    failure: Arc<std::sync::OnceLock<String>>,
}

impl Session {
    fn request(&self, request: Request) -> io::Result<Response> {
        self.environment.request(request).map_err(io::Error::other)
    }

    fn cancel(&self) {
        if !self.closed.swap(true, Ordering::AcqRel) {
            let _ = self.request(Request::ProcessCancel {
                operation_id: self.id.clone(),
            });
        }
    }
}

struct Guard(Arc<Session>);
impl Drop for Guard {
    fn drop(&mut self) {
        let session = Arc::clone(&self.0);
        // The server also expires a disconnected lease. A slow transport must
        // not block cancellation of unrelated clients on this async worker.
        let _ = std::thread::Builder::new()
            .name("mcp-remote-stop".into())
            .spawn(move || session.cancel());
    }
}

fn start(
    environment: ExecutionEnvironment,
    command: StdioServerCommand,
    mut input: impl Read + Send + 'static,
    mut output: impl Write + Send + 'static,
    cancellation: &ash_async_utils::CancellationToken,
) -> io::Result<Guard> {
    let invalid = || {
        io::Error::other(
            "Remote MCP requires a read-only remote environment, a package entry, root cwd, portable arguments and no extra environment",
        )
    };
    let mut target = &environment;
    while let ExecutionEnvironment::Constrained { environment, .. } = target {
        target = environment.as_ref();
    }
    if !matches!(target, ExecutionEnvironment::Remote(_))
        || environment.info().access != FileAccess::ReadOnly
        || !crate::plugin_process::portable_environment(&command)
    {
        return Err(invalid());
    }
    let root = Path::new(
        command
            .environment()
            .get(OsStr::new("PLUGIN_ROOT"))
            .ok_or_else(invalid)?,
    );
    let entry = Path::new(command.program());
    if root.canonicalize()? != root
        || command
            .environment()
            .get(OsStr::new("PLUGIN_DATA"))
            .is_some_and(|data| Path::new(data).starts_with(root))
        || command.current_dir() != Some(root)
        || !entry.is_file()
        || entry.canonicalize()? != entry
        || !entry.starts_with(root)
    {
        return Err(invalid());
    }
    let relative = entry
        .strip_prefix(root)
        .map_err(|_| invalid())?
        .to_str()
        .ok_or_else(invalid)?
        .replace('\\', "/");
    let arguments = command
        .arguments()
        .iter()
        .map(|arg| {
            let arg = arg.to_str().ok_or_else(invalid)?;
            if arg.contains(root.to_str().ok_or_else(invalid)?)
                || Path::new(arg).is_absolute()
                || command
                    .environment()
                    .get(OsStr::new("PLUGIN_DATA"))
                    .and_then(|v| v.to_str())
                    .is_some_and(|v| arg.contains(v))
            {
                return Err(invalid());
            }
            Ok(arg.to_owned())
        })
        .collect::<io::Result<Vec<_>>>()?;
    let mut random = [0; 16];
    getrandom::getrandom(&mut random).map_err(|_| io::Error::other("No executor operation ID"))?;
    let id = format!("mcp-{:032x}", u128::from_le_bytes(random));
    let session = Arc::new(Session {
        environment,
        id: id.clone(),
        closed: AtomicBool::new(false),
        failure: Arc::default(),
    });
    let mut request = ProcessStart {
        operation_id: id.clone(),
        program: format!("./{relative}"),
        arguments,
        cwd: ".".into(),
        timeout_millis: 43_200_000,
        input: ProcessInput::IsolatedStdio { sha256: [0; 32] },
    };
    exec_server::sync_service_package(&session.environment, root, &mut request, || {
        command.check_authority()?;
        if cancellation.is_cancelled() {
            return Err(io::Error::other("MCP launch cancelled"));
        }
        Ok(())
    })?;
    let guard = Guard(session.clone());
    let Response::Process(initial) = session.request(Request::ProcessStart(request))? else {
        return Err(invalid());
    };
    if let ProcessState::Failed { message } = initial.state {
        return Err(io::Error::other(message));
    }
    if !matches!(initial.state, ProcessState::Running) {
        return Err(io::Error::other("Executor rejected MCP launch"));
    }
    command.check_authority()?;
    if cancellation.is_cancelled() {
        return Err(io::Error::other("MCP launch cancelled"));
    }
    let writer = session.clone();
    std::thread::Builder::new()
        .name("mcp-remote-input".into())
        .spawn(move || {
            let mut buf = [0u8; 16384];
            while let Ok(n) = input.read(&mut buf) {
                if n == 0
                    || !matches!(
                        writer.request(Request::ProcessWrite {
                            operation_id: writer.id.clone(),
                            bytes: buf[..n].to_vec()
                        }),
                        Ok(Response::ProcessUpdated)
                    )
                {
                    break;
                }
            }
            writer.cancel();
        })?;
    std::thread::Builder::new()
        .name("mcp-remote-output".into())
        .spawn(move || {
            let mut read = ProcessRead {
                operation_id: id,
                stdout_cursor: 0,
                stderr_cursor: 0,
                wait_millis: 500,
            };
            while !session.closed.load(Ordering::Acquire) {
                let Ok(Response::Process(snapshot)) =
                    session.request(Request::ProcessRead(read.clone()))
                else {
                    break;
                };
                if snapshot.operation_id != session.id
                    || snapshot.stdout.gap
                    || output.write_all(snapshot.stdout.text.as_bytes()).is_err()
                {
                    break;
                }
                read.stdout_cursor = snapshot.stdout.next_cursor;
                read.stderr_cursor = snapshot.stderr.next_cursor;
                if let ProcessState::Failed { message } = snapshot.state {
                    let _ = session.failure.set(message);
                    break;
                }
                if !matches!(snapshot.state, ProcessState::Running) {
                    break;
                }
            }
            session.cancel();
        })?;
    Ok(guard)
}

#[cfg(test)]
#[path = "remote_stdio_tests.rs"]
mod tests;

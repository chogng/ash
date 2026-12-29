//! Profile-wide service runtime executed by `ash-app-server --managed`.

mod execution;
mod gateway;
pub(crate) use gateway::probe_runtime;
mod registry;
mod ssh;
mod web;
pub(crate) use gateway::task_request;

use ash_app_server_daemon::ConnectionOptions;
use ash_app_server_daemon::ConnectionRole;
use ash_app_server_daemon::GrantSource;
use ash_app_server_daemon::ManagedConnection;
use ash_app_server_daemon::ManagedEndpoint;
use ash_app_server_protocol::protocol::initialize::TransportHelloResult;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::protocol::registry::client_method;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_app_server_protocol::rpc::JsonRpcSuccess;
use ash_app_server_transport::DEFAULT_MAX_MESSAGE_BYTES;
use ash_app_server_transport::JsonlReader;
use ash_app_server_transport::JsonlWriter;
use ash_app_server_transport::LocalConnections;
use std::io;
use std::io::BufRead;
use std::io::Cursor;
use std::io::Read;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;

use registry::ProfileAppServerRegistry;

const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
const IDLE_POLL_INTERVAL: Duration = Duration::from_millis(50);
const IDLE_TIMEOUT_ENV: &str = "ASH_LOCAL_APP_SERVER_IDLE_TIMEOUT_MILLIS";
const STOP_GRACE_TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) async fn run(
    profile_root: PathBuf,
    product_services: Option<PathBuf>,
    adapters: crate::HostAdapters,
    build_info: build_info::BuildInfo,
) -> Result<(), String> {
    // Keep progress enforcement alive while profile owners and connection workers
    // are being dropped as well as while the endpoint loop is serving traffic.
    let watchdog = process_hardening::ProcessWatchdog::start(Duration::from_secs(60))
        .map_err(|error| error.to_string())?;
    let startup_trace = ash_app_server_daemon::startup_trace::StartupTrace::from_environment();
    let _trace = ash_app_server_daemon::startup_trace::StartupTrace::enter(startup_trace.clone());
    let startup = ash_app_server_daemon::startup_trace::StartupTrace::span("managed-startup");
    // Hash the executable and prepare endpoint paths concurrently with SQLite profile recovery.
    let identity_profile = profile_root.clone();
    let identity_trace = startup_trace;
    let identity_task = tokio::task::spawn_blocking(move || {
        let _trace = ash_app_server_daemon::startup_trace::StartupTrace::enter(identity_trace);
        ManagedEndpoint::prepare_identity(&identity_profile)
    });
    let history_open = ash_app_server_daemon::startup_trace::StartupTrace::span("managed-history");
    let (thread_store, receiver) = async {
        let store =
            Arc::new(ash_state::SqliteThreadStore::open(profile_root.join("state.sqlite3")).await?);
        let receiver = store.history_receiver().await?;
        Ok::<_, core_api::CoreError>((store, receiver))
    }
    .await
    .map_err(|error| error.to_string())?;
    drop(history_open);
    let profile_open = ash_app_server_daemon::startup_trace::StartupTrace::span("managed-profile");
    // Once ownership transfers, this host is execution-only. Opening the profile services
    // would replay old Turns and restart automation against history owned by the receiver.
    let registry = match receiver {
        Some(_) => {
            drop(thread_store);
            None
        }
        None => Some(Arc::new(
            ProfileAppServerRegistry::open_with_terminal_host_and_history(
                crate::host_runtime::HostRuntime::current().map_err(|error| error.to_string())?,
                ConnectionOptions::new(
                    &profile_root,
                    None,
                    GrantSource::HostConfiguration,
                    product_services,
                ),
                adapters,
                Some(std::env::current_exe().map_err(|error| error.to_string())?),
                build_info,
                Some(thread_store),
            )
            .await?,
        )),
    };

    drop(profile_open);
    let idle_timeout = configured_idle_timeout()?;
    let connection_contract = match &registry {
        Some(_) => ash_app_server_daemon::ManagedConnectionContract::Agent {
            protocol_version:
                ash_app_server_protocol::protocol::initialize::ProtocolVersion::current(),
        },
        None => ash_app_server_daemon::ManagedConnectionContract::Execution,
    };
    let bind = ash_app_server_daemon::startup_trace::StartupTrace::span("managed-bind");
    let identity = identity_task
        .await
        .map_err(|error| format!("managed identity task failed: {error}"))??;
    let mut endpoint = ManagedEndpoint::bind_prepared(identity, connection_contract)?;
    drop(bind);
    drop(startup);
    drop(_trace);
    // Keep the endpoint leased until directory and profile destructors finish, so a
    // new generation cannot open the same profile while its old services stop.
    let registry = registry;
    let _automatic_updates = ash_app_server_daemon::start_automatic_updates(&profile_root)?;
    let mut learning = registry
        .as_ref()
        .map(|registry| registry.start_learning())
        .transpose()?;
    let mut symphony = registry
        .as_ref()
        .map(|registry| registry.start_symphony())
        .transpose()?;
    let mut steps = registry
        .as_ref()
        .map(|registry| registry.start_workflow_steps())
        .transpose()?;
    let mut automation = registry
        .as_ref()
        .map(|registry| registry.start_automation())
        .transpose()?;
    let mut queue = registry
        .as_ref()
        .map(|registry| registry.start_queue())
        .transpose()?;
    let active_connections = Arc::new(LocalConnections::new());
    let web_stopping = tokio::sync::watch::Sender::new(false);
    let execution = Arc::new(execution::ExecutionRegistry::default());
    let mut connection_workers = ConnectionWorkers {
        connections: Arc::clone(&active_connections),
        workers: tokio::task::JoinSet::new(),
    };
    if let Some(registry) = registry.as_ref() {
        let registry = Arc::clone(registry);
        let previous = endpoint.restart_from();
        connection_workers.workers.spawn(async move {
            registry.restore_restart(previous.as_deref()).await;
        });
    }
    let result = async {
    let mut idle_since = None;
    let mut stopping_since = None;
    loop {
        watchdog.tick();
        connection_workers.reap();
        if endpoint.is_stopping() {
            // Keep lifecycle status observable during the grace period. The
            // endpoint rejects business admission after the stop flag is set.
            let _ = endpoint.poll_connection()?;
            if stopping_since.is_none() {
                web_stopping.send_replace(true);
                execution.stop()?;
            }
            if let Some(learning) = learning.take() { learning.shutdown().await; }
            if let Some(steps) = steps.take() { steps.shutdown().await; }
            if let Some(symphony) = symphony.take() { symphony.shutdown().await; }
            if let Some(automation) = automation.take() {
                automation.shutdown().await;
            }
            if let Some(queue) = queue.take() {
                queue.shutdown().await;
            }
            let stopping_since = stopping_since.get_or_insert_with(Instant::now);
            if active_connections.is_empty()
                && registry
                    .as_ref()
                    .is_none_or(|registry| registry.active_terminal_count() == 0)
                && !execution.needs_host()?
            {
                return Ok(());
            }
            if stopping_since.elapsed() >= STOP_GRACE_TIMEOUT {
                // The connection owner closes sockets and joins their workers before
                // directory services drop. The daemon owns the process stop deadline.
                return Ok(());
            }
            tokio::time::sleep(IDLE_POLL_INTERVAL).await;
            continue;
        }
        if let Some(mut connection) = endpoint.poll_connection()? {
            idle_since = None;
            let registration = active_connections
                .register(connection.writer.shutdown_handle())
                .map_err(|error| error.to_string())?;
            let web_registry = registry.clone();
            let web = connection
                .web
                .take()
                .map(|options| (options, web_stopping.subscribe()));
            let execution_registry = Arc::clone(&execution);
            let trace=connection.startup_trace.take();
            connection_workers.workers.spawn(ash_app_server_daemon::startup_trace::StartupTrace::scope(trace, async move {
                    let _registration = registration;
                    if let ConnectionRole::Execution { environment, .. } = connection.options.role() {
                        match tokio::task::spawn_blocking(move || execution_registry.serve(connection,&environment)).await {
                            Ok(Ok(()))=>{},
                            Ok(Err(error))=>eprintln!("managed execution connection failed: {error}"),
                            Err(error)=>eprintln!("managed execution worker failed: {error}"),
                        }
                        return;
                    }
                    let Some(web_registry) = web_registry else {
                        eprintln!("managed profile history belongs to another host; only execution connections are allowed");
                        return;
                    };
                    if let Some(target) = connection.options.ssh().cloned() {
                        if let Err(error) = tokio::task::spawn_blocking(move ||ssh::serve(connection, &target)).await.map_err(io::Error::other).and_then(|result|result)
                            && !is_peer_disconnect(&error)
                        {
                            eprintln!("managed SSH connection failed: {error}");
                        }
                        return;
                    }
                    #[cfg(windows)]
                    let retire = Arc::clone(&web_registry);
                    let serve = async move {
                    if connection.options.role() == ConnectionRole::Workbench && web.is_none() {
                        if let Err(error) = serve_workbench(&web_registry, connection).await
                            && !is_peer_disconnect(&error)
                        {
                            eprintln!("managed App Server connection failed: {error}");
                        }
                        return;
                    }
                    let server = match web_registry.server_for(connection.options.clone()).await {
                        Ok(server) => server,
                        Err(error) => {
                            eprintln!("managed App Server directory runtime failed: {error}");
                            return;
                        }
                    };
                    if let Some((options, stopping)) = web {
                        if let Err(error) = web::serve(server, web_registry, connection, options, stopping).await
                            && !is_peer_disconnect(&error)
                        {
                            eprintln!("Managed Web listener failed: {error}");
                        }
                        return;
                    }
                    let served = if connection.options.role() == ConnectionRole::Agents {
                        gateway::serve(
                            web_registry,
                            server,
                            connection.reader,
                            connection.writer,
                            gateway::RemoteLaunch::from_environment(),
                        ).await
                    } else if connection.options.role() == ConnectionRole::Remote {
                        server.serve_remote_stream(connection.reader, connection.writer).await
                    } else {
                        server.serve_product_host_stream(connection.reader, connection.writer).await
                    };
                    if let Err(error) = served
                        && !is_peer_disconnect(&error)
                    {
                        eprintln!("managed App Server connection failed: {error}");
                    }
                    };
                    serve.await;
                    #[cfg(windows)]
                    retire.retire_disconnected().await;
                }));
        } else {
            if endpoint.is_stopping() {
                continue;
            }
            if active_connections.is_empty()
                && !endpoint.has_pending_connections()
                && registry
                    .as_ref()
                    .is_none_or(|registry| registry.active_terminal_count() == 0)
                && !execution.needs_host()?
                && !profile_needs_host(&registry).await?
            {
                let idle_since = idle_since.get_or_insert_with(Instant::now);
                if idle_since.elapsed() >= idle_timeout {
                    return Ok(());
                }
            } else {
                idle_since = None;
            }
            // Socket readiness wakes immediately. Only maintenance needs a deadline.
            let maintenance = Duration::from_secs(1).min(idle_timeout);
            let wait = idle_since.map_or(maintenance, |since| {
                maintenance.min(idle_timeout.saturating_sub(since.elapsed()))
            });
            endpoint.wait_for_activity(wait)?;
        }
    }
    }.await;
    web_stopping.send_replace(true);
    connection_workers.shutdown().await;
    if let Some(learning) = learning {
        learning.shutdown().await;
    }
    if let Some(steps) = steps {
        steps.shutdown().await;
    }
    if let Some(symphony) = symphony {
        symphony.shutdown().await;
    }
    if let Some(automation) = automation {
        automation.shutdown().await;
    }
    if let Some(queue) = queue {
        queue.shutdown().await;
    }
    if let Some(registry) = registry {
        if result.is_ok() && endpoint.is_stopping() {
            registry.save_restart(endpoint.instance_id()).await;
        }
        registry.shutdown().await;
    }
    result
}

async fn serve_workbench(
    registry: &ProfileAppServerRegistry,
    mut connection: ManagedConnection,
) -> io::Result<()> {
    let shutdown = connection.writer.shutdown_handle();
    // Prepare the directory in parallel with the protocol identity response.
    let options = connection.options.clone();
    let handshake = tokio::task::spawn_blocking(move || {
        let first = read_workbench_hello(&mut connection.reader, &mut connection.writer)?;
        Ok::<_, io::Error>((connection, first))
    });
    let server = registry.server_for(options).await;
    if server.is_err() {
        shutdown.close();
    }
    let handshake = handshake.await.map_err(io::Error::other)?;
    let server = server.map_err(io::Error::other)?;
    let (connection, first) = handshake?;
    match first {
        WorkbenchFirstFrame::Hello(id) => {
            server
                .serve_product_host_stream_after_hello(connection.reader, connection.writer, id)
                .await
        }
        WorkbenchFirstFrame::Replay(first) => {
            server
                .serve_product_host_stream(
                    Cursor::new(first).chain(connection.reader),
                    connection.writer,
                )
                .await
        }
    }
}

enum WorkbenchFirstFrame {
    Hello(u64),
    Replay(Vec<u8>),
}

fn read_workbench_hello(
    reader: impl BufRead,
    writer: impl Write,
) -> io::Result<WorkbenchFirstFrame> {
    let Some(first) = JsonlReader::new(reader, DEFAULT_MAX_MESSAGE_BYTES).read_message()? else {
        return Ok(WorkbenchFirstFrame::Replay(Vec::new()));
    };
    if let Ok(request) = serde_json::from_str::<JsonRpcRequest<()>>(&first)
        && client_method(&request.method) == Some(ClientMethod::TransportHello)
        && let Some(id) = request.id.as_u64().filter(|id| *id > 0)
    {
        let response = JsonRpcSuccess::new(request.id, TransportHelloResult::current());
        let message = serde_json::to_string(&response).map_err(io::Error::other)?;
        JsonlWriter::new(writer, DEFAULT_MAX_MESSAGE_BYTES).write_message(&message)?;
        return Ok(WorkbenchFirstFrame::Hello(id));
    }
    // Existing clients still send initialize first. Replay the frame verbatim
    // through the normal dispatcher without discarding buffered follow-up frames.
    let mut first = first.into_bytes();
    first.push(b'\n');
    Ok(WorkbenchFirstFrame::Replay(first))
}

async fn profile_needs_host(
    registry: &Option<Arc<ProfileAppServerRegistry>>,
) -> Result<bool, String> {
    match registry {
        Some(registry) => Ok(registry.turns_need_host()
            || registry.automation_needs_host().await?
            || registry.queue_needs_host().await?
            || registry.symphony_needs_host()?),
        None => Ok(false),
    }
}

struct ConnectionWorkers {
    connections: Arc<LocalConnections>,
    workers: tokio::task::JoinSet<()>,
}

impl ConnectionWorkers {
    async fn shutdown(mut self) {
        self.connections.shutdown_all();
        while let Some(result) = self.workers.join_next().await {
            Self::report(result);
        }
    }

    fn reap(&mut self) {
        while let Some(result) = self.workers.try_join_next() {
            Self::report(result);
        }
    }

    fn report(result: Result<(), tokio::task::JoinError>) {
        if let Err(error) = result {
            log::warn!("managed App Server connection failed: {error}");
        }
    }
}

impl Drop for ConnectionWorkers {
    fn drop(&mut self) {
        self.connections.shutdown_all();
    }
}

fn configured_idle_timeout() -> Result<Duration, String> {
    let Some(value) = std::env::var_os(IDLE_TIMEOUT_ENV) else {
        return Ok(DEFAULT_IDLE_TIMEOUT);
    };
    let millis = value
        .to_string_lossy()
        .parse::<u64>()
        .map_err(|_| format!("{IDLE_TIMEOUT_ENV} must be milliseconds"))?;
    if millis < IDLE_POLL_INTERVAL.as_millis() as u64 {
        return Err(format!(
            "{IDLE_TIMEOUT_ENV} must be at least {}",
            IDLE_POLL_INTERVAL.as_millis()
        ));
    }
    Ok(Duration::from_millis(millis))
}

fn is_peer_disconnect(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::BrokenPipe
            | io::ErrorKind::ConnectionAborted
            | io::ErrorKind::ConnectionReset
    )
}

#[cfg(test)]
#[path = "managed_tests.rs"]
mod tests;

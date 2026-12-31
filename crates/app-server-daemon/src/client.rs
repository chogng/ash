use std::io;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Read;
use std::net::Shutdown;
use std::path::Path;
use std::thread;
use std::time::Duration;
use std::time::Instant;

use ash_app_server_protocol::protocol::initialize::InitializeResult;
use ash_app_server_protocol::protocol::initialize::REQUIRED_SESSION_CAPABILITIES;
use ash_app_server_protocol::protocol::initialize::ensure_protocol_compatible;
use ash_uds::IpcStream;
use serde_json::Value;
use serde_json::json;

use crate::ConnectionOptions;
use crate::LifecycleCommand;
use crate::LifecycleError;
use crate::LifecycleOutput;
use crate::LifecycleStatus;
use crate::endpoint::EndpointPaths;
use crate::endpoint::connect_existing;
use crate::process::BackendExecutable;
use crate::process::ExecutableIdentity;
use crate::process::PackageDigest;
use crate::process::ProcessRecord;
use crate::process::force_terminate;
use crate::process::read_process_record;
use crate::process::record_is_active;
use crate::process::remove_matching_process_record;
use crate::process::remove_stale_process_record;
use crate::process::resolve_backend_executable;
use crate::process::spawn_backend;
use crate::wire::ConnectionPrelude;
use crate::wire::ControlCommand;
use crate::wire::ControlPrelude;
use crate::wire::ControlResponse;
use crate::wire::ControlState;
use crate::wire::write_json_line;
use ash_app_server_transport::DeadlineStream;
use ash_app_server_transport::relay_output;

const CONNECT_RETRY_DELAYS_MS: &[u64] = &[2, 4, 8, 12, 20, 35, 50];
const CONTROL_TIMEOUT: Duration = Duration::from_secs(2);

fn retry_backoff(attempt: &mut usize) -> Duration {
    let delay_ms = CONNECT_RETRY_DELAYS_MS[(*attempt).min(CONNECT_RETRY_DELAYS_MS.len() - 1)];
    *attempt = attempt.saturating_add(1);
    Duration::from_millis(delay_ms)
}
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const START_TIMEOUT: Duration = Duration::from_secs(15);
const STOP_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, Eq, PartialEq)]
struct ProbeInfo {
    server_name: String,
    schema_hash: String,
}

/// Lifecycle commands prove full initialization. A carrier instead admits its peer to
/// the verified endpoint; that peer owns the one real capability negotiation.
#[derive(Clone, Copy)]
enum StartupCheck {
    Initialize,
    ClientInitialize,
}

impl StartupCheck {
    fn for_connection(options: &ConnectionOptions) -> Self {
        match options.role() {
            crate::ConnectionRole::Execution { .. } => Self::Initialize,
            crate::ConnectionRole::Workbench
            | crate::ConnectionRole::Agents
            | crate::ConnectionRole::Remote => Self::ClientInitialize,
        }
    }
}

pub(crate) fn run_lifecycle(
    command: LifecycleCommand,
    options: ConnectionOptions,
    backend_executable: &Path,
) -> Result<LifecycleOutput, LifecycleError> {
    let endpoint = EndpointPaths::prepare(options.profile_root())?;
    let _lock_wait = crate::startup_trace::StartupTrace::span("operation-lock");
    let _operation_lock = endpoint.acquire_operation_lock()?;
    drop(_lock_wait);
    match command {
        LifecycleCommand::Start => start_unlocked(
            &endpoint,
            &options,
            backend_executable,
            PackageDigest::NotProvided,
            StartupCheck::Initialize,
            None,
        ),
        LifecycleCommand::EnsureSelected => ensure_selected_unlocked(
            &endpoint,
            &options,
            backend_executable,
            PackageDigest::NotProvided,
            StartupCheck::Initialize,
        ),
        LifecycleCommand::Restart => {
            let previous = stop_unlocked(&endpoint)?;
            let mut output = start_unlocked(
                &endpoint,
                &options,
                backend_executable,
                PackageDigest::NotProvided,
                StartupCheck::Initialize,
                previous.instance_id.as_deref(),
            )?;
            output.status = LifecycleStatus::Restarted;
            Ok(output)
        }
        LifecycleCommand::RestartSelected => {
            let installed = crate::installation::install_from_client(
                options.profile_root(),
                backend_executable,
                crate::installation::ClientSelection::Explicit,
            )?;
            let selected = resolve_backend_executable(&installed, PackageDigest::NotProvided)?;
            // Validate the new executable before stopping the current generation.
            let previous = stop_unlocked(&endpoint)?;
            let mut output = start_new_unlocked(
                &endpoint,
                &options,
                &selected,
                StartupCheck::Initialize,
                previous.instance_id.as_deref(),
            )?;
            output.status = LifecycleStatus::Restarted;
            Ok(output)
        }
        LifecycleCommand::Stop => stop_unlocked(&endpoint).map_err(Into::into),
        LifecycleCommand::Version => version_unlocked(&endpoint, &options),
    }
}

pub(crate) fn connect(
    options: ConnectionOptions,
    backend_executable: &Path,
) -> Result<(), LifecycleError> {
    connect_with_digest(options, backend_executable, PackageDigest::NotProvided)
}

pub(crate) fn connect_with_digest(
    options: ConnectionOptions,
    backend_executable: &Path,
    package_digest: PackageDigest<'_>,
) -> Result<(), LifecycleError> {
    let result = (|| {
        let endpoint = EndpointPaths::prepare(options.profile_root())?;
        {
            let lock_wait = crate::startup_trace::StartupTrace::span("operation-lock");
            let _operation_lock = endpoint.acquire_operation_lock()?;
            drop(lock_wait);
            start_unlocked(
                &endpoint,
                &options,
                backend_executable,
                package_digest,
                StartupCheck::for_connection(&options),
                None,
            )?;
        }
        connect_ready(&options)
    })();
    connection_result(result, &options)
}

pub(crate) fn connect_selected(
    options: ConnectionOptions,
    backend_executable: &Path,
) -> Result<(), LifecycleError> {
    connect_selected_with_digest(options, backend_executable, PackageDigest::NotProvided)
}

pub(crate) fn connect_selected_with_digest(
    options: ConnectionOptions,
    backend_executable: &Path,
    package_digest: PackageDigest<'_>,
) -> Result<(), LifecycleError> {
    let result = (|| {
        let endpoint = EndpointPaths::prepare(options.profile_root())?;
        {
            let lock_wait = crate::startup_trace::StartupTrace::span("operation-lock");
            let _operation_lock = endpoint.acquire_operation_lock()?;
            drop(lock_wait);
            ensure_selected_unlocked(
                &endpoint,
                &options,
                backend_executable,
                package_digest,
                StartupCheck::for_connection(&options),
            )?;
        }
        connect_ready(&options)
    })();
    connection_result(result, &options)
}

fn connection_result(
    result: Result<(), LifecycleError>,
    options: &ConnectionOptions,
) -> Result<(), LifecycleError> {
    if result == Err(LifecycleError::ServerShuttingDown)
        && !matches!(options.role(), crate::ConnectionRole::Execution { .. })
    {
        // The carrier is also the initialization peer. Reply with the caller's ID
        // before closing stdout so clients receive the cause rather than an unexplained EOF.
        reject_stopping_connection(std::io::stdin().lock(), &mut std::io::stdout().lock())?;
    }
    result
}

fn reject_stopping_connection(
    input: impl std::io::Read,
    output: &mut impl std::io::Write,
) -> Result<(), String> {
    use ash_app_server_protocol::protocol::error::AppServerError;
    use ash_app_server_protocol::protocol::error::AppServerErrorName;
    use ash_app_server_protocol::rpc::JsonRpcFailure;
    use ash_app_server_protocol::rpc::JsonRpcRequest;
    use std::io::BufRead;
    let mut line = String::new();
    std::io::BufReader::new(input.take(1024 * 1024 + 1))
        .read_line(&mut line)
        .map_err(|error| error.to_string())?;
    if line.len() > 1024 * 1024 || !line.ends_with('\n') {
        return Err("Invalid initialization request".into());
    }
    let request: JsonRpcRequest<serde_json::Value> =
        serde_json::from_str(&line).map_err(|error| error.to_string())?;
    let mut error = AppServerError::new(-32600, AppServerErrorName::ServerShuttingDown);
    error.message = crate::LifecycleError::ServerShuttingDown.to_string();
    serde_json::to_writer(&mut *output, &JsonRpcFailure::new(request.id, error))
        .map_err(|error| error.to_string())?;
    output.write_all(b"\n").map_err(|error| error.to_string())?;
    output.flush().map_err(|error| error.to_string())
}

fn connect_ready(options: &ConnectionOptions) -> Result<(), LifecycleError> {
    let ready = crate::startup_trace::StartupTrace::span("connect-ready");
    let endpoint = EndpointPaths::prepare(options.profile_root())?;
    let control = request_control(&endpoint, ControlCommand::Status)?
        .ok_or("App Server exited before the connection scope could be checked")?;
    if control.state == ControlState::Stopping {
        return Err(LifecycleError::ServerShuttingDown);
    }
    control.validate_connection(options)?;
    let stream = connect_existing(&endpoint.socket)?
        .ok_or_else(|| "Local App Server daemon exited before the client connected".to_string())?;
    drop(ready);
    proxy_stdio(stream, options).map_err(|error| error.to_string().into())
}

pub(crate) fn launch_web(
    options: ConnectionOptions,
    mut web: ash_app_server_protocol::WebLaunchOptions,
    backend_executable: Option<&Path>,
) -> Result<(), String> {
    use std::io::Write;
    use std::sync::mpsc;

    enum LeaseEvent {
        InputClosed,
        BackendClosed,
    }

    // A desktop invite borrows the running generation. It must never select,
    // replace or start a backend for the profile.
    if let Some(executable) = backend_executable {
        run_lifecycle(LifecycleCommand::Start, options.clone(), executable)?;
    }
    let attach_only = backend_executable.is_none();
    let endpoint = EndpointPaths::prepare(options.profile_root())?;
    let workspace = dunce::canonicalize(
        options
            .dir_root()
            .ok_or("Web launch requires a workspace")?,
    )
    .map_err(io_error)?;
    let directory = ash_app_server_transport::browser_session_directory(
        options.profile_root(),
        &workspace,
        web.origin.as_deref(),
        &web.lease_id,
    );
    let (events, receiver) = mpsc::channel();
    let input_events = events.clone();
    thread::Builder::new()
        .name("ash-web-lease-input".into())
        .spawn(move || {
            let _ = io::stdin().lock().read_exact(&mut [0_u8; 1]);
            let _ = input_events.send(LeaseEvent::InputClosed);
        })
        .map_err(io_error)?;
    let mut published = false;
    let mut retry_delay = Duration::ZERO;
    let released = loop {
        match receiver.recv_timeout(retry_delay) {
            Ok(LeaseEvent::InputClosed) | Err(mpsc::RecvTimeoutError::Disconnected) => break Ok(()),
            Ok(LeaseEvent::BackendClosed) | Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        // Start immediately after startup. Back off only while a generation is unavailable.
        retry_delay = Duration::from_millis(250);
        // Attach to one managed generation while lifecycle commands hold off replacement.
        // Release before waiting on the lease so stop/restart can close its connection.
        let operation = endpoint.acquire_operation_lock()?;
        let control = request_control(&endpoint, ControlCommand::Status)?;
        if attach_only
            && !control
                .as_ref()
                .is_some_and(|c| c.state == ControlState::Running)
        {
            break Err("No running desktop App Server for this profile".into());
        }
        let Some(control) = control.filter(|c| c.state != ControlState::Stopping) else {
            continue;
        };
        validate_managed_response(&endpoint, &control)?;
        let Some(stream) = connect_existing(&endpoint.socket)? else {
            if attach_only {
                break Err("The desktop App Server disconnected".into());
            }
            continue;
        };
        let mut stream =
            DeadlineStream::new(stream, Instant::now() + START_TIMEOUT).map_err(io_error)?;
        let mut prelude = ConnectionPrelude::from_options(&options);
        prelude.web = Some(web.clone());
        write_json_line(&mut stream, &prelude).map_err(io_error)?;
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        (&mut reader)
            .take(16_385)
            .read_line(&mut line)
            .map_err(io_error)?;
        if line.len() > 16_384 || !line.ends_with('\n') {
            return Err("Invalid Web listener response".into());
        }
        let info: ash_app_server_protocol::WebListenInfo =
            serde_json::from_str(&line).map_err(|error| error.to_string())?;
        if info.pid != control.pid {
            break Err("Web listener belongs to a different App Server".into());
        }
        let port = info
            .endpoint
            .strip_prefix("http://127.0.0.1:")
            .and_then(|value| value.strip_suffix('/'))
            .and_then(|value| value.parse::<u16>().ok())
            .filter(|port| *port != 0)
            .ok_or("Invalid Web listener endpoint")?;
        if published && port != web.port {
            return Err("Web listener changed its port".into());
        }
        web.port = port;
        drop(operation);
        reader.get_mut().clear_deadline().map_err(io_error)?;
        let mut lease = reader.get_ref().try_clone().map_err(io_error)?;
        if !published {
            io::stdout()
                .lock()
                .write_all(line.as_bytes())
                .map_err(io_error)?;
            io::stdout().lock().flush().map_err(io_error)?;
            published = true;
        }
        let closed_events = events.clone();
        let closed = thread::Builder::new()
            .name("ash-web-lease-backend".into())
            .spawn(move || {
                let _ = io::copy(&mut reader, &mut io::sink());
                let _ = closed_events.send(LeaseEvent::BackendClosed);
            })
            .map_err(io_error)?;
        let stopping = matches!(receiver.recv(), Ok(LeaseEvent::InputClosed) | Err(_));
        let release = if stopping {
            // Any byte ends this lease. Keep the read half open: the managed
            // worker drops the connection after it shuts down its HTTP listeners.
            // The backend may already have disconnected during a restart.
            let _ = lease.write_all(b"\n");
            receiver
                .recv_timeout(STOP_TIMEOUT)
                .map(|_| ())
                .map_err(|_| "Timed out waiting for the Web listener to close".to_string())
        } else {
            Ok(())
        };
        let _ = lease.shutdown(Shutdown::Both);
        closed
            .join()
            .map_err(|_| "Web lease reader panicked".to_string())?;
        if stopping || attach_only {
            break release;
        }
        retry_delay = Duration::ZERO;
    };
    if published {
        match std::fs::remove_file(directory.join(format!("{}.session", web.port))) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    released
}

fn start_unlocked(
    endpoint: &EndpointPaths,
    options: &ConnectionOptions,
    backend_executable: &Path,
    package_digest: PackageDigest<'_>,
    startup_check: StartupCheck,
    restart_from: Option<&str>,
) -> Result<LifecycleOutput, LifecycleError> {
    if let Some(control) = request_control(endpoint, ControlCommand::Status)? {
        if control.state == ControlState::Stopping {
            return Err(LifecycleError::ServerShuttingDown);
        }
        validate_managed_response(endpoint, &control)?;
        let probe = check_startup(endpoint, options, &control, startup_check)
            .map_err(|error| diagnostic_error(endpoint, &error))?;
        return Ok(lifecycle_output(
            LifecycleStatus::AlreadyRunning,
            endpoint,
            Some(&control),
            probe.as_ref(),
        ));
    }

    let selected = crate::installation::selected_backend(
        options.profile_root(),
        backend_executable,
        package_digest,
    )?;
    let daemon = resolve_backend_executable(&selected, PackageDigest::NotProvided)?;
    start_new_unlocked(endpoint, options, &daemon, startup_check, restart_from).map_err(Into::into)
}

fn start_new_unlocked(
    endpoint: &EndpointPaths,
    options: &ConnectionOptions,
    daemon: &BackendExecutable,
    startup_check: StartupCheck,
    restart_from: Option<&str>,
) -> Result<LifecycleOutput, String> {
    let _startup = crate::startup_trace::StartupTrace::span("daemon-start");
    remove_stale_process_record(&endpoint.pid)?;
    let spawn = crate::startup_trace::StartupTrace::span("daemon-spawn");
    let mut spawned = spawn_backend(endpoint, options, daemon, restart_from)?;
    drop(spawn);
    let result = (|| {
        let deadline = Instant::now() + START_TIMEOUT;
        let mut last_error = None;
        let mut attempt = 0usize;
        while Instant::now() < deadline {
            if let Some(status) = spawned.exit_status()? {
                return Err(diagnostic_error(
                    endpoint,
                    &format!("App Server exited before initialization: {status}"),
                ));
            }
            match request_control(endpoint, ControlCommand::Status) {
                Ok(Some(control)) if control.state == ControlState::Running => {
                    let record = validate_managed_response(endpoint, &control)
                        .map_err(|error| diagnostic_error(endpoint, &error))?;
                    validate_executable_identity(&record, &daemon.identity)
                        .map_err(|error| diagnostic_error(endpoint, &error))?;
                    let probe = check_startup(endpoint, options, &control, startup_check)
                        .map_err(|error| diagnostic_error(endpoint, &error))?;
                    return Ok(lifecycle_output(
                        LifecycleStatus::Started,
                        endpoint,
                        Some(&control),
                        probe.as_ref(),
                    ));
                }
                Ok(Some(_)) | Ok(None) => {}
                Err(error) => last_error = Some(error),
            }
            thread::sleep(retry_backoff(&mut attempt));
        }
        let reason = last_error.unwrap_or_else(|| "daemon control endpoint was unavailable".into());
        Err(diagnostic_error(
            endpoint,
            &format!("Local App Server daemon did not become ready: {reason}"),
        ))
    })();
    match result {
        Ok(output) => {
            spawned.release();
            Ok(output)
        }
        Err(error) => {
            spawned
                .abort()
                .map_err(|cleanup| format!("{error}; startup cleanup failed: {cleanup}"))?;
            Err(error)
        }
    }
}

fn ensure_selected_unlocked(
    endpoint: &EndpointPaths,
    options: &ConnectionOptions,
    backend_executable: &Path,
    package_digest: PackageDigest<'_>,
    startup_check: StartupCheck,
) -> Result<LifecycleOutput, LifecycleError> {
    let _selected = crate::startup_trace::StartupTrace::span("ensure-selected");
    let install = crate::startup_trace::StartupTrace::span("install-selection");
    let installed = crate::installation::install_from_client(
        options.profile_root(),
        backend_executable,
        crate::installation::ClientSelection::Explicit,
    )?;
    drop(install);
    let selected = resolve_backend_executable(&installed, package_digest)?;
    let mut replaced = None;
    if let Some(control) = request_control(endpoint, ControlCommand::Status)? {
        if control.state == ControlState::Stopping {
            return Err(LifecycleError::ServerShuttingDown);
        }
        let record = validate_managed_response(endpoint, &control)?;
        if validate_executable_identity(&record, &selected.identity).is_ok() {
            let probe = check_startup(endpoint, options, &control, startup_check)
                .map_err(|error| diagnostic_error(endpoint, &error))?;
            return Ok(lifecycle_output(
                LifecycleStatus::AlreadyRunning,
                endpoint,
                Some(&control),
                probe.as_ref(),
            ));
        }
        stop_unlocked(endpoint)?;
        // A service can remove its process record before all worker threads exit.
        // The old generation must be gone before the selected binary binds.
        if record_is_active(&record)? {
            force_terminate(&record)?;
        }
        replaced = Some(control.instance_id);
    }
    let mut output = start_new_unlocked(
        endpoint,
        options,
        &selected,
        startup_check,
        replaced.as_deref(),
    )?;
    if replaced.is_some() {
        output.status = LifecycleStatus::Restarted;
    }
    Ok(output)
}

fn stop_unlocked(endpoint: &EndpointPaths) -> Result<LifecycleOutput, String> {
    let control = match request_control(endpoint, ControlCommand::Status) {
        Ok(Some(control)) => control,
        Ok(None) | Err(_) => return stop_recorded_process(endpoint),
    };
    let record = validate_managed_response(endpoint, &control)?;
    if let Ok(Some(stop)) = request_control(endpoint, ControlCommand::Stop)
        && (stop.instance_id != control.instance_id || stop.pid != control.pid)
    {
        return Err("Local App Server changed generation during stop".into());
    }

    let deadline = Instant::now() + STOP_TIMEOUT;
    let mut attempt = 0usize;
    while Instant::now() < deadline {
        if !record_is_active(&record)? {
            remove_matching_process_record(&endpoint.pid, &record)?;
            return Ok(lifecycle_output(
                LifecycleStatus::Stopped,
                endpoint,
                Some(&control),
                None,
            ));
        }
        thread::sleep(retry_backoff(&mut attempt));
    }

    force_terminate(&record).map_err(|error| diagnostic_error(endpoint, &error))?;
    remove_matching_process_record(&endpoint.pid, &record)?;
    Ok(lifecycle_output(
        LifecycleStatus::Stopped,
        endpoint,
        Some(&control),
        None,
    ))
}

fn stop_recorded_process(endpoint: &EndpointPaths) -> Result<LifecycleOutput, String> {
    let Some(record) = read_process_record(&endpoint.pid)? else {
        return Ok(lifecycle_output(
            LifecycleStatus::NotRunning,
            endpoint,
            None,
            None,
        ));
    };
    let active = record_is_active(&record)?;
    if active {
        force_terminate(&record)?;
    }
    remove_matching_process_record(&endpoint.pid, &record)?;
    let mut output = lifecycle_output(
        if active {
            LifecycleStatus::Stopped
        } else {
            LifecycleStatus::NotRunning
        },
        endpoint,
        None,
        None,
    );
    if active {
        output.pid = Some(record.pid);
        output.instance_id = Some(record.instance_id);
    }
    Ok(output)
}

fn version_unlocked(
    endpoint: &EndpointPaths,
    options: &ConnectionOptions,
) -> Result<LifecycleOutput, LifecycleError> {
    let installed_version = crate::installation::installed_version(options.profile_root())?;
    let Some(control) = request_control(endpoint, ControlCommand::Status)? else {
        remove_stale_process_record(&endpoint.pid)?;
        let mut output = lifecycle_output(LifecycleStatus::NotRunning, endpoint, None, None);
        output.installed_version = installed_version;
        return Ok(output);
    };
    if control.state == ControlState::Stopping {
        return Err(LifecycleError::ServerShuttingDown);
    }
    validate_managed_response(endpoint, &control)?;
    let probe =
        probe_app_server(endpoint, options).map_err(|error| diagnostic_error(endpoint, &error))?;
    let mut output = lifecycle_output(
        LifecycleStatus::Running,
        endpoint,
        Some(&control),
        probe.as_ref(),
    );
    output.installed_version = installed_version;
    Ok(output)
}

fn validate_executable_identity(
    record: &ProcessRecord,
    expected: &ExecutableIdentity,
) -> Result<(), String> {
    if !record
        .executable_identity
        .as_ref()
        .is_some_and(|actual| actual.same_generation(expected))
    {
        return Err("running Local App Server daemon executable is stale".into());
    }
    Ok(())
}

fn lifecycle_output(
    status: LifecycleStatus,
    endpoint: &EndpointPaths,
    control: Option<&ControlResponse>,
    probe: Option<&ProbeInfo>,
) -> LifecycleOutput {
    LifecycleOutput {
        status,
        pid: control.map(|control| control.pid),
        instance_id: control.map(|control| control.instance_id.clone()),
        daemon_version: control
            .map(|control| control.daemon_version.clone())
            .unwrap_or_else(|| build_info::VERSION.into()),
        installed_version: None,
        endpoint_path: endpoint.socket.clone(),
        log_path: endpoint.log.clone(),
        app_server_name: probe.map(|probe| probe.server_name.clone()),
        schema_hash: probe.map(|probe| probe.schema_hash.clone()),
    }
}

fn validate_managed_response(
    endpoint: &EndpointPaths,
    control: &ControlResponse,
) -> Result<ProcessRecord, String> {
    control.validate()?;
    let record = read_process_record(&endpoint.pid)?.ok_or_else(|| {
        "App Server daemon endpoint is running without a managed process record".to_string()
    })?;
    if !record_is_active(&record)? {
        return Err("App Server control response belongs to an exited or reused process".into());
    }
    if record.pid != control.pid
        || record.instance_id != control.instance_id
        || record.daemon_version != control.daemon_version
    {
        return Err("App Server daemon endpoint does not match its managed process record".into());
    }
    Ok(record)
}

pub(crate) fn diagnostic_target(profile_root: &Path) -> Result<ProcessRecord, String> {
    let endpoint = EndpointPaths::prepare(profile_root).map_err(|error| error.to_string())?;
    let control = request_control(&endpoint, ControlCommand::Status)?
        .filter(|response| response.state != ControlState::Stopping)
        .ok_or_else(|| "No running Local App Server for this profile".to_string())?;
    validate_managed_response(&endpoint, &control)
}

fn request_control(
    endpoint: &EndpointPaths,
    command: ControlCommand,
) -> Result<Option<ControlResponse>, String> {
    let Some(stream) = connect_existing(&endpoint.socket)? else {
        return Ok(None);
    };
    let mut stream = DeadlineStream::new(stream, Instant::now() + CONTROL_TIMEOUT)
        .map_err(|error| format!("Local App Server control deadline failed: {error}"))?;
    write_json_line(&mut stream, &ControlPrelude::new(command)).map_err(io_error)?;
    let mut line = String::new();
    let read = BufReader::new(stream)
        .take((MAX_RESPONSE_BYTES + 1) as u64)
        .read_line(&mut line)
        .map_err(io_error)?;
    // Shutdown can close an accepted control connection before sending a frame.
    // That endpoint is no longer available; a partial frame is still a protocol error.
    if read == 0 {
        return Ok(None);
    }
    if read > MAX_RESPONSE_BYTES || !line.ends_with('\n') {
        return Err("Local App Server daemon returned an invalid control response".into());
    }
    let response: ControlResponse =
        serde_json::from_str(&line).map_err(|error| error.to_string())?;
    response.validate()?;
    Ok(Some(response))
}

fn check_startup(
    endpoint: &EndpointPaths,
    options: &ConnectionOptions,
    control: &ControlResponse,
    check: StartupCheck,
) -> Result<Option<ProbeInfo>, String> {
    match check {
        StartupCheck::Initialize => probe_app_server(endpoint, options),
        StartupCheck::ClientInitialize => match &control.connection_contract {
            None => probe_app_server(endpoint, options),
            Some(crate::ManagedConnectionContract::Execution) => Err(
                "Managed profile history belongs to another host; only execution connections are allowed".into(),
            ),
            Some(crate::ManagedConnectionContract::Agent { protocol_version }) => {
                let _probe = crate::startup_trace::StartupTrace::span("daemon-probe");
                let _contract = crate::startup_trace::StartupTrace::span("control-contract");
                control.validate_connection(options)?;
                let expected = ash_app_server_protocol::protocol::initialize::APP_SERVER_PROTOCOL_MAJOR;
                if protocol_version.major != expected {
                    return Err(format!("App Server protocol is incompatible: protocol major mismatch: client requires {expected}, server advertised {}", protocol_version.major));
                }
                let expected = ash_app_server_protocol::schema_hash();
                if control.schema_hash != expected {
                    return Err(format!("App Server protocol is incompatible: protocol schema mismatch: client requires {expected}, server advertised {}", control.schema_hash));
                }
                // This result intentionally carries no Initialized identity. The control
                // contract proves admission, not availability of any directory capability.
                Ok(None)
            }
        },
    }
}

fn probe_app_server(
    endpoint: &EndpointPaths,
    options: &ConnectionOptions,
) -> Result<Option<ProbeInfo>, String> {
    let _probe = crate::startup_trace::StartupTrace::span("daemon-probe");
    let _scope = crate::startup_trace::StartupTrace::enter(
        crate::startup_trace::StartupTrace::current()
            .map(crate::startup_trace::StartupTrace::probe),
    );
    let stream = connect_existing(&endpoint.socket)?
        .ok_or_else(|| "Local App Server daemon control endpoint is unavailable".to_string())?;
    let mut stream = DeadlineStream::new(stream, Instant::now() + PROBE_TIMEOUT)
        .map_err(|error| format!("App Server initialize probe deadline failed: {error}"))?;
    if let crate::ConnectionRole::Execution { environment, .. } = options.role() {
        // An execution-only remote host deliberately has no Agent RPC service. Probe its
        // selected execution contract without opening or recovering profile history.
        write_json_line(&mut stream, &ConnectionPrelude::from_options(options))
            .map_err(io_error)?;
        write_json_line(
            &mut stream,
            &exec_server_protocol::Message {
                version: exec_server_protocol::VERSION,
                token: String::new(),
                incarnation: None,
                request: exec_server_protocol::Request::EnvironmentInfo,
            },
        )
        .map_err(io_error)?;
        let mut line = String::new();
        let size = BufReader::new(stream)
            .take((exec_server_protocol::MAX_FRAME_BYTES + 1) as u64)
            .read_line(&mut line)
            .map_err(io_error)?;
        if size == 0 || size > exec_server_protocol::MAX_FRAME_BYTES || !line.ends_with('\n') {
            return Err("Execution probe returned no bounded response".into());
        }
        let response: exec_server_protocol::Response =
            serde_json::from_str(&line).map_err(|error| error.to_string())?;
        match response {
            exec_server_protocol::Response::Environment(info)
                if info.environment_id == environment =>
            {
                return Ok(None);
            }
            exec_server_protocol::Response::Error(
                exec_server_protocol::ExecError::Conflict
                | exec_server_protocol::ExecError::InvalidInput,
            ) => return Ok(None),
            _ => return Err("Execution probe failed its selected environment contract".into()),
        }
    }
    // Daemon health describes the local profile process. A remote target is initialized by
    // its owning client connection; an unavailable host must not invalidate local clients.
    let probe_options = ConnectionOptions::new(
        options.profile_root(),
        None,
        crate::GrantSource::HostConfiguration,
        options.product_services().map(Path::to_path_buf),
    );
    write_json_line(
        &mut stream,
        &ConnectionPrelude::from_options(&probe_options),
    )
    .map_err(io_error)?;
    write_json_line(
        &mut stream,
        &json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "clientInfo": {
                    "name": "ash-app-server-daemon-probe",
                    "version": build_info::VERSION,
                },
                "capabilities": {},
            },
        }),
    )
    .map_err(io_error)?;

    let mut line = String::new();
    let read = BufReader::new(stream)
        .take((MAX_RESPONSE_BYTES + 1) as u64)
        .read_line(&mut line)
        .map_err(io_error)?;
    if read == 0 || read > MAX_RESPONSE_BYTES || !line.ends_with('\n') {
        return Err("App Server initialize probe returned no bounded response".into());
    }
    let response: Value = serde_json::from_str(&line).map_err(|error| error.to_string())?;
    if let Some(error) = response.get("error") {
        return Err(format!("App Server initialize probe failed: {error}"));
    }
    if response.get("id") != Some(&Value::from(1)) {
        return Err("App Server initialize probe returned the wrong request id".into());
    }
    let initialized: InitializeResult = serde_json::from_value(
        response
            .get("result")
            .cloned()
            .ok_or_else(|| "App Server initialize response has no result".to_string())?,
    )
    .map_err(|error| format!("App Server initialize response is malformed: {error}"))?;
    if initialized.server_info.name != "ash-app-server" {
        return Err(format!(
            "Unexpected App Server identity: {}",
            initialized.server_info.name
        ));
    }
    ensure_protocol_compatible(&initialized, REQUIRED_SESSION_CAPABILITIES)
        .map_err(|error| format!("App Server protocol is incompatible: {error}"))?;
    Ok(Some(ProbeInfo {
        server_name: initialized.server_info.name,
        schema_hash: initialized.schema_hash.0,
    }))
}

fn proxy_stdio(mut stream: IpcStream, options: &ConnectionOptions) -> io::Result<()> {
    let prelude = crate::startup_trace::StartupTrace::span("connection-prelude");
    write_json_line(&mut stream, &ConnectionPrelude::from_options(options))?;
    drop(prelude);
    relay_stdio(stream)
}

fn relay_stdio(stream: IpcStream) -> io::Result<()> {
    let mut socket_writer = stream.try_clone()?;
    let input = thread::Builder::new()
        .name("ash-local-app-server-stdin".into())
        .spawn(move || {
            let copied = io::copy(&mut io::stdin().lock(), &mut socket_writer);
            let _ = socket_writer.shutdown(Shutdown::Write);
            copied
        })?;
    let mut output = io::stdout().lock();
    relay_output(&mut BufReader::new(stream), &mut output)?;
    // The command must exit when the daemon closes its side, even while the
    // launcher keeps stdin open. A blocking process-stdin read cannot be joined
    // here; the command process owns and terminates that reader thread.
    if input.is_finished() {
        input
            .join()
            .map_err(|_| io::Error::other("Local App Server stdin proxy panicked"))??;
    }
    Ok(())
}

fn diagnostic_error(endpoint: &EndpointPaths, message: &str) -> String {
    match endpoint.log_tail() {
        Some(log) => format!(
            "{message}\n\nManaged daemon log ({}):\n{log}",
            endpoint.log.display()
        ),
        None => format!("{message}; inspect {}", endpoint.log.display()),
    }
}

fn io_error(error: io::Error) -> String {
    error.to_string()
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;

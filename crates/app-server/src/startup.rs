use std::env;
use std::io::BufReader;
use std::io::Write;
use std::net::SocketAddr;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

use crate::AppServer;
use crate::AppServerOptions;
use crate::LocalProductServicesConfig;
use crate::open_app_server;
use ash_app_server_protocol::AppServerListenInfo;
use ash_app_server_transport::CapabilityTokenSha256;
use ash_app_server_transport::parse_loopback_websocket_bind;
use ash_app_server_transport::start_websocket_acceptor;
use ash_install_context::discovered_product_services_path;

const DIR_GRANT_SOURCE: &str = "ASH_DIR_GRANT_SOURCE";

/// Starts the App Server using explicit process arguments and environment configuration.
pub fn run(
    arguments: impl IntoIterator<Item = String>,
    adapters: crate::HostAdapters,
    build_info: build_info::BuildInfo,
) -> Result<(), String> {
    let arguments = arguments.into_iter().collect::<Vec<_>>();
    if let [role, directory] = arguments.as_slice()
        && role == "--terminal-host"
    {
        return exec_server::terminal::host::run(Path::new(directory));
    }
    if let [role, profile] = arguments.as_slice()
        && role == "--terminal-owner"
    {
        return exec_server::terminal::host::run_owner(Path::new(profile));
    }
    if arguments.as_slice() == ["--version"] {
        println!(
            "{}",
            serde_json::to_string(&build_info).map_err(|error| error.to_string())?
        );
        return Ok(());
    }
    if arguments
        .first()
        .is_some_and(|argument| argument == "--web")
    {
        return launch_web(&arguments[1..]);
    }
    let runtime = crate::host_runtime::build().map_err(|error| error.to_string())?;
    runtime.block_on(Box::pin(run_on_host(arguments, adapters, build_info)))
}

async fn run_on_host(
    arguments: Vec<String>,
    adapters: crate::HostAdapters,
    build_info: build_info::BuildInfo,
) -> Result<(), String> {
    if matches!(arguments.as_slice(), [command, _] if command == "history-export" || command == "history-import")
        || matches!(arguments.as_slice(), [command] if command == "history-identity")
        || matches!(arguments.as_slice(), [command,_,_] if command == "history-bind")
    {
        return async {
            match arguments.as_slice() {
                [command, receiver] if command == "history-export" => {
                    let receiver = ash_protocol::ContentDigest::new(receiver.clone())
                        .map_err(|error| error.to_string())?;
                    let profile =
                        ash_utils_home_dir::find_ash_home().map_err(|error| error.to_string())?;
                    let store = ash_state::SqliteThreadStore::open(profile.join("state.sqlite3"))
                        .await
                        .map_err(|error| error.to_string())?;
                    // Freeze before stopping the managed host so no new Agent writer can race export.
                    // A failed export deliberately leaves the source frozen for a same-receiver retry.
                    store
                        .freeze_history(&receiver)
                        .await
                        .map_err(|error| error.to_string())?;
                    stop_history_host()?;
                    let attachments =
                        attachment_store::FileAttachmentStore::open(profile.join("attachments"))
                            .map_err(|error| error.to_string())?;
                    return store
                        .export_history(&receiver, &attachments, std::io::stdout().lock())
                        .await
                        .map_err(|error| error.to_string());
                }
                [command] if command == "history-identity" => {
                    let profile =
                        ash_utils_home_dir::find_ash_home().map_err(|error| error.to_string())?;
                    let store = ash_state::SqliteThreadStore::open(profile.join("state.sqlite3"))
                        .await
                        .map_err(|error| error.to_string())?;
                    println!(
                        "{}",
                        store
                            .history_identity()
                            .await
                            .map_err(|error| error.to_string())?
                    );
                    return Ok(());
                }
                [command, host] if command == "history-import" => {
                    let profile = stop_history_host()?;
                    let store = ash_state::SqliteThreadStore::open(profile.join("state.sqlite3"))
                        .await
                        .map_err(|error| error.to_string())?;
                    let attachments =
                        attachment_store::FileAttachmentStore::open(profile.join("attachments"))
                            .map_err(|error| error.to_string())?;
                    let receipt = store
                        .import_history(host, &attachments, std::io::stdin().lock())
                        .await
                        .map_err(|error| error.to_string())?;
                    println!(
                        "{}",
                        serde_json::to_string(&receipt).map_err(|error| error.to_string())?
                    );
                    return Ok(());
                }
                [command, session, root] if command == "history-bind" => {
                    let session = ash_protocol::SessionId::new(session.clone())
                        .map_err(|error| error.to_string())?;
                    let profile = stop_history_host()?;
                    let store = ash_state::SqliteThreadStore::open(profile.join("state.sqlite3"))
                        .await
                        .map_err(|error| error.to_string())?;
                    store
                        .bind_imported_session(&session, root)
                        .await
                        .map_err(|error| error.to_string())?;
                    return Ok(());
                }
                _ => unreachable!(),
            }
        }
        .await;
    }
    if arguments.as_slice() == [ash_app_server_daemon::MANAGED_PROCESS_ARGUMENT] {
        return crate::managed::run(
            ash_utils_home_dir::find_ash_home().map_err(|error| error.to_string())?,
            discovered_product_services_path(),
            adapters,
            build_info,
        )
        .await;
    }
    let (command, product_services) = parse_arguments(&arguments)?;
    // Remote connectors already resolve their product manifest. Do not discover a different
    // package's services when an explicit backend executable was selected by the host.
    let product_services = match &command {
        Command::RemoteStdio => product_services,
        Command::Stdio | Command::WebSocket(_) => {
            product_services.or_else(discovered_product_services_path)
        }
    };
    let options = StartupOptions::from_environment(product_services)?;
    match command {
        Command::RemoteStdio => serve_remote_stdio(&options, adapters, build_info).await,
        Command::Stdio => {
            let server = Box::pin(open_server(&options, adapters, build_info))
                .await?
                .into_shared();
            let queue = server.start_queue()?;
            let result = Box::pin(server.serve_process_stdio()).await;
            if let Some(queue) = queue {
                queue.shutdown().await;
            }
            server.shutdown().await;
            result.map_err(|error| error.to_string())
        }
        Command::WebSocket(websocket) => {
            let server = open_server(&options, adapters, build_info).await?;
            serve_websocket(server, websocket).await
        }
    }
}

async fn serve_remote_stdio(
    host: &StartupOptions,
    adapters: crate::HostAdapters,
    build_info: build_info::BuildInfo,
) -> Result<(), String> {
    // Preserve the connector's process-scoped diagnostic mode: no shared profile lifecycle,
    // queue startup or additional local product discovery belongs to this entrypoint.
    let mut options = AppServerOptions::new(host.profile_root())
        .with_build_info(build_info)
        .with_host_grok_auth()
        .with_host_kimi_credentials()
        .with_host_zcode_credentials();
    if let Some(root) = host.dir_root() {
        options = options.with_dir_root(root);
    }
    if let Some(path) = host.product_services() {
        options = options.with_product_services(
            LocalProductServicesConfig::load(path, host.profile_root())
                .map_err(|error| error.to_string())?,
        );
    }
    let server = open_app_server(options, adapters)
        .await
        .map_err(|error| error.to_string())?
        .into_shared();
    let result = server
        .serve_remote_jsonl(BufReader::new(std::io::stdin()), std::io::stdout())
        .await;
    server.shutdown().await;
    result.map_err(|error| error.to_string())
}

fn stop_history_host() -> Result<PathBuf, String> {
    let profile = ash_utils_home_dir::find_ash_home().map_err(|error| error.to_string())?;
    ash_app_server_daemon::run_lifecycle(
        ash_app_server_daemon::LifecycleCommand::Stop,
        ash_app_server_daemon::ConnectionOptions::new(
            &profile,
            None,
            ash_app_server_daemon::GrantSource::HostConfiguration,
            None,
        ),
        &std::env::current_exe().map_err(|error| error.to_string())?,
    )?;
    Ok(profile)
}

fn launch_web(arguments: &[String]) -> Result<(), String> {
    let attach = arguments.first().is_some_and(|flag| flag == "--attach");
    let arguments = if attach { &arguments[1..] } else { arguments };
    let mut lease_id = [0_u8; 32];
    getrandom::getrandom(&mut lease_id).map_err(|error| error.to_string())?;
    let mut web = ash_app_server_protocol::WebLaunchOptions {
        lease_id,
        port: 0,
        assets: None,
        origin: None,
    };
    let mut product_services = None;
    let mut seen = std::collections::BTreeSet::new();
    for pair in arguments.chunks(2) {
        let [flag, value] = pair else {
            return Err("Web launch options require values".into());
        };
        if !seen.insert(flag) {
            return Err(format!("Duplicate Web launch option: {flag}"));
        }
        match flag.as_str() {
            "--port" => web.port = value.parse().map_err(|_| "Invalid Web port")?,
            "--assets" => web.assets = Some(PathBuf::from(value)),
            "--origin" => web.origin = Some(value.clone()),
            "--product-services" => product_services = Some(PathBuf::from(value)),
            _ => return Err(format!("Unknown Web launch option: {flag}")),
        }
    }
    let options = StartupOptions::from_environment(
        product_services.or_else(discovered_product_services_path),
    )?;
    let dir_root = options
        .dir_root
        .ok_or("Web launch requires ASH_WORKSPACE_ROOT")?;
    let connection = ash_app_server_daemon::ConnectionOptions::new(
        options.profile_root,
        Some(dir_root),
        ash_app_server_daemon::GrantSource::HostConfiguration,
        options.product_services,
    );
    if attach {
        return ash_app_server_daemon::attach_web(connection, web);
    }
    ash_app_server_daemon::launch_web(
        connection,
        web,
        &std::env::current_exe().map_err(|error| error.to_string())?,
    )
}

fn parse_arguments(arguments: &[String]) -> Result<(Command, Option<PathBuf>), String> {
    let (command, remaining) = match arguments {
        [mode, remaining @ ..] if mode == "--remote-stdio" => (Command::RemoteStdio, remaining),
        [listen, address, remaining @ ..] if listen == "--listen" && address == "stdio://" => {
            (Command::Stdio, remaining)
        }
        [listen, address, remaining @ ..]
            if listen == "--listen" && address.starts_with("ws://") =>
        {
            let bind_address = parse_loopback_websocket_bind(address)
                .map_err(|error| format!("invalid App Server WebSocket listener: {error}"))?;
            let (websocket, remaining) = parse_websocket_options(bind_address, remaining)?;
            (Command::WebSocket(websocket), remaining)
        }
        _ => return Err(usage().into()),
    };
    let product_services = match remaining {
        [] => None,
        [product, path] if product == "--product-services" => Some(PathBuf::from(path)),
        _ => return Err(usage().into()),
    };
    Ok((command, product_services))
}

fn usage() -> &'static str {
    "usage: ash-app-server (--listen stdio:// | --listen ws://127.0.0.1:0 --ws-auth capability-token --ws-token-sha256 HEX --emit-listen-info stdout-json) [--product-services PATH]; ash-app-server --web [--attach] [--port PORT] [--assets PATH] [--origin ORIGIN] [--product-services PATH] (requires ASH_WORKSPACE_ROOT)"
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum Command {
    RemoteStdio,
    Stdio,
    WebSocket(WebSocketOptions),
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct WebSocketOptions {
    bind_address: SocketAddr,
    token_sha256: CapabilityTokenSha256,
}

fn parse_websocket_options<'a>(
    bind_address: SocketAddr,
    arguments: &'a [String],
) -> Result<(WebSocketOptions, &'a [String]), String> {
    let [
        auth_flag,
        auth,
        token_flag,
        token,
        emit_flag,
        emit,
        remaining @ ..,
    ] = arguments
    else {
        return Err(usage().into());
    };
    if auth_flag != "--ws-auth"
        || auth != "capability-token"
        || token_flag != "--ws-token-sha256"
        || emit_flag != "--emit-listen-info"
        || emit != "stdout-json"
    {
        return Err(usage().into());
    }
    let token_sha256 = CapabilityTokenSha256::from_hex(token)
        .map_err(|error| format!("invalid App Server WebSocket authentication: {error}"))?;
    Ok((
        WebSocketOptions {
            bind_address,
            token_sha256,
        },
        remaining,
    ))
}

async fn serve_websocket(server: AppServer, options: WebSocketOptions) -> Result<(), String> {
    let server = server.into_shared();
    let queue = server.start_queue()?;
    let connection_server = Arc::clone(&server);
    let listener = start_websocket_acceptor(
        options.bind_address,
        options.token_sha256,
        move |reader, writer| {
            let connection_server = connection_server.clone();
            async move {
                if let Err(error) = connection_server
                    .serve_product_host_stream(BufReader::new(reader), writer)
                    .await
                    && !is_peer_disconnect(&error)
                {
                    eprintln!("App Server WebSocket connection failed: {error}");
                }
            }
        },
    )
    .await
    .map_err(|error| error.to_string())?;
    let listen_info = AppServerListenInfo::loopback_websocket(listener.address())
        .map_err(|error| error.to_string())?;
    let mut stdout = std::io::stdout().lock();
    serde_json::to_writer(&mut stdout, &listen_info).map_err(|error| error.to_string())?;
    stdout.write_all(b"\n").map_err(|error| error.to_string())?;
    stdout.flush().map_err(|error| error.to_string())?;
    let result = listener
        .run_until(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .map_err(|error| error.to_string());
    if let Some(queue) = queue {
        queue.shutdown().await;
    }
    server.shutdown().await;
    result
}

fn is_peer_disconnect(error: &std::io::Error) -> bool {
    matches!(
        error.kind(),
        std::io::ErrorKind::BrokenPipe
            | std::io::ErrorKind::ConnectionAborted
            | std::io::ErrorKind::ConnectionReset
    )
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct StartupOptions {
    profile_root: PathBuf,
    dir_root: Option<PathBuf>,
    dir_grant_source: GrantSource,
    product_services: Option<PathBuf>,
}

impl StartupOptions {
    pub(super) fn new(
        profile_root: impl Into<PathBuf>,
        dir_root: Option<PathBuf>,
        dir_grant_source: GrantSource,
        product_services: Option<PathBuf>,
    ) -> Self {
        Self {
            profile_root: profile_root.into(),
            dir_root,
            dir_grant_source,
            product_services,
        }
    }

    fn from_environment(product_services: Option<PathBuf>) -> Result<Self, String> {
        let dir_grant_source = match env::var(DIR_GRANT_SOURCE).as_deref() {
            Ok("userConfig") => GrantSource::UserConfig,
            Ok("hostConfiguration") | Err(env::VarError::NotPresent) => {
                GrantSource::HostConfiguration
            }
            Ok(_) | Err(env::VarError::NotUnicode(_)) => {
                return Err(format!(
                    "{DIR_GRANT_SOURCE} must be userConfig or hostConfiguration"
                ));
            }
        };
        Ok(Self::new(
            ash_utils_home_dir::find_ash_home().map_err(|error| error.to_string())?,
            env::var_os("ASH_WORKSPACE_ROOT").map(PathBuf::from),
            dir_grant_source,
            product_services,
        ))
    }

    pub(super) fn profile_root(&self) -> &Path {
        &self.profile_root
    }

    pub(super) fn dir_root(&self) -> Option<&Path> {
        self.dir_root.as_deref()
    }

    pub(super) fn dir_grant_source(&self) -> GrantSource {
        self.dir_grant_source
    }

    pub(super) fn product_services(&self) -> Option<&Path> {
        self.product_services.as_deref()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum GrantSource {
    HostConfiguration,
    UserConfig,
}

pub(super) async fn open_server(
    host: &StartupOptions,
    adapters: crate::HostAdapters,
    build_info: build_info::BuildInfo,
) -> Result<AppServer, String> {
    let mut options = AppServerOptions::new(host.profile_root())
        .with_build_info(build_info)
        .with_host_grok_auth()
        .with_host_kimi_credentials()
        .with_host_zcode_credentials();
    if let Some(exporter) = crate::trace::from_environment()? {
        options = options.with_trace_exporter(exporter);
    }
    if let Some(dir_root) = host.dir_root() {
        options = match host.dir_grant_source() {
            GrantSource::UserConfig => options.with_user_config_dir_root(dir_root),
            GrantSource::HostConfiguration => options.with_dir_root(dir_root),
        };
    }
    if let Some(executable) = crate::github_authentication::product_executable() {
        options = options.with_github_authentication_extension(executable);
    }
    if let Some(executable) = crate::github_extension::product_executable() {
        options = options.with_github_extension(executable);
    }
    if let Some(path) = host.product_services() {
        options = options.with_product_services(
            LocalProductServicesConfig::load(path, host.profile_root())
                .map_err(|error| error.to_string())?,
        );
    }
    if let Some(path) = env::var_os("ASH_EXEC_ENVIRONMENTS") {
        options = options.with_execution_environments(
            crate::execution_environments::load_environments(Path::new(&path))?,
        );
    }
    Box::pin(open_app_server(options, adapters))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
#[path = "startup_tests.rs"]
mod tests;

//! PID-managed App Server lifecycle, control endpoint, and stdio connection carrier.

mod client;
mod development;
mod endpoint;
mod installation;
mod lifecycle_error;
mod managed;
mod process;
mod profiling;
mod runtime;
pub mod startup_trace;
mod update;
mod wire;

use std::path::Path;
use std::path::PathBuf;

pub use lifecycle_error::LifecycleError;
use serde::Deserialize;
use serde::Serialize;
pub use wire::ManagedConnectionContract;

/// Environment variable selecting the managed App Server executable.
pub const APP_SERVER_PATH_ENV: &str = "ASH_APP_SERVER_PATH";

/// Selects the managed service role in the App Server executable.
pub const MANAGED_PROCESS_ARGUMENT: &str = "--managed";

/// directory grant source attached to one daemon connection.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum GrantSource {
    /// Grant was resolved by the product host and passed explicitly.
    HostConfiguration,
    /// Grant is resolved from the shared user configuration.
    UserConfig,
}

/// Product surface using one managed App Server connection.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum ConnectionRole {
    #[default]
    Workbench,
    /// Remote workspace host: editor and Agent authority without local device media.
    Remote,
    Agents,
    /// Authenticated execution protocol; no Agent requests are accepted on this connection.
    Execution {
        environment: String,
        #[serde(default)]
        network: exec_server_protocol::NetworkAccess,
    },
}

/// Credential-free SSH destination selected for one Workbench connection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SshConnectionOptions {
    host: remote::SshHost,
    root: Option<remote::RemoteDirPath>,
    runtime: remote::RemoteRuntime,
}

impl SshConnectionOptions {
    /// Validates host, optional remote authority root, and the exact installed executable.
    pub fn new(host: &str, root: Option<&str>, runtime: &str) -> Result<Self, String> {
        let host = remote::SshHost::parse(host).map_err(|error| error.to_string())?;
        let root = root
            .map(remote::RemoteDirPath::parse)
            .transpose()
            .map_err(|error| error.to_string())?;
        let runtime = remote::RemoteRuntime::new_exact_executable(runtime)
            .map_err(|error| error.to_string())?;
        Ok(Self {
            host,
            root,
            runtime,
        })
    }

    pub fn host(&self) -> &str {
        self.host.as_str()
    }
    pub fn root(&self) -> Option<&str> {
        self.root.as_ref().map(remote::RemoteDirPath::as_str)
    }
    pub fn runtime(&self) -> &str {
        self.runtime.executable()
    }

    /// Uses the same OS-specific launch contract as direct Remote clients.
    pub fn remote_command(&self) -> String {
        remote::remote_runtime_command(self.root.as_ref(), &self.runtime)
    }
}

/// Profile, directory grant, and product-service inputs for one daemon connection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConnectionOptions {
    profile_root: PathBuf,
    dir_root: Option<PathBuf>,
    dir_grant_source: GrantSource,
    product_services: Option<PathBuf>,
    role: ConnectionRole,
    ssh: Option<SshConnectionOptions>,
}

impl ConnectionOptions {
    /// Creates the explicit inputs carried in a daemon connection prelude.
    pub fn new(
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
            role: ConnectionRole::Workbench,
            ssh: None,
        }
    }

    /// Returns the shared local profile root.
    pub fn profile_root(&self) -> &Path {
        &self.profile_root
    }

    /// Returns the explicitly selected directory root, when present.
    pub fn dir_root(&self) -> Option<&Path> {
        self.dir_root.as_deref()
    }

    /// Returns the grant source for the selected directory.
    pub fn dir_grant_source(&self) -> GrantSource {
        self.dir_grant_source
    }

    /// Returns the optional product-services manifest for this connection.
    pub fn product_services(&self) -> Option<&Path> {
        self.product_services.as_deref()
    }

    pub fn with_role(mut self, role: ConnectionRole) -> Self {
        self.role = role;
        self
    }

    pub fn role(&self) -> ConnectionRole {
        self.role.clone()
    }

    /// Selects remote authority without interpreting its path on the local machine.
    pub fn with_ssh(mut self, ssh: SshConnectionOptions) -> Result<Self, String> {
        if self.dir_root.is_some() || self.role != ConnectionRole::Workbench {
            return Err(
                "SSH connections require a Workbench role without a local directory".into(),
            );
        }
        self.ssh = Some(ssh);
        Ok(self)
    }

    pub fn ssh(&self) -> Option<&SshConnectionOptions> {
        self.ssh.as_ref()
    }
}

/// One machine-readable daemon lifecycle operation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LifecycleCommand {
    /// Starts the daemon when it is not already ready.
    Start,
    /// Ensures the running daemon uses the selected App Server executable.
    EnsureSelected,
    /// Stops a managed daemon and starts a new process generation.
    Restart,
    /// Restarts using the executable selected by the current Desktop build.
    RestartSelected,
    /// Gracefully stops the managed daemon.
    Stop,
    /// Probes the running daemon and its App Server initialize contract.
    Version,
}

/// Stable lifecycle result status written by product-neutral command hosts.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LifecycleStatus {
    /// The existing daemon was already initialized and compatible.
    AlreadyRunning,
    /// A new daemon process was started and initialized.
    Started,
    /// The previous daemon was stopped and a new generation initialized.
    Restarted,
    /// A running daemon was stopped.
    Stopped,
    /// No daemon is currently running for the profile.
    NotRunning,
    /// The daemon and App Server initialize contract are healthy.
    Running,
}

/// Machine-readable lifecycle output for one profile-scoped daemon.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleOutput {
    /// Operation-specific lifecycle status.
    pub status: LifecycleStatus,
    /// Actual managed App Server process identifier, distinct from the command carrier.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    /// Per-process identity published in the private daemon state directory.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    /// Daemon crate version.
    pub daemon_version: String,
    /// Selected package version, which may be newer than the running daemon.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub installed_version: Option<String>,
    /// Profile-scoped control and App Server socket.
    pub endpoint_path: PathBuf,
    /// Bounded daemon stdout/stderr log.
    pub log_path: PathBuf,
    /// Initialized App Server name, when running and compatible.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_server_name: Option<String>,
    /// Initialized App Server schema identity, when running and compatible.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema_hash: Option<String>,
}

/// Runs one serialized lifecycle operation for the selected profile.
/// Start, version and selection distinguish a retiring generation with
/// `LifecycleError::ServerShuttingDown`; other failures preserve their diagnostic message.
#[cfg(any(unix, windows))]
pub fn run_lifecycle(
    command: LifecycleCommand,
    options: ConnectionOptions,
    backend_executable: &Path,
) -> Result<LifecycleOutput, LifecycleError> {
    client::run_lifecycle(command, options, backend_executable)
}

/// Connects stdio after checking the managed generation and protocol contract.
/// The peer must complete its real initialize/capability handshake before reporting ready.
/// Older daemons without the control contract retain the full initialization probe.
/// For Agent connections refused during shutdown, consumes the first JSON-RPC request
/// and writes a structured failure with its ID before returning the stopping error.
#[cfg(any(unix, windows))]
pub fn connect(
    options: ConnectionOptions,
    backend_executable: &Path,
) -> Result<(), LifecycleError> {
    client::connect(options, backend_executable)
}

/// Connects through the selected package generation, replacing a stale managed process first.
/// Agent shutdown refusal uses the same stdio error response as [`connect`].
#[cfg(any(unix, windows))]
pub fn connect_selected(
    options: ConnectionOptions,
    backend_executable: &Path,
) -> Result<(), LifecycleError> {
    client::connect_selected(options, backend_executable)
}

/// Requests a browser listener from the existing managed process and leases it until stdin closes.
#[cfg(any(unix, windows))]
pub fn launch_web(
    options: ConnectionOptions,
    web: ash_app_server_protocol::WebLaunchOptions,
    backend_executable: &Path,
) -> Result<(), String> {
    client::launch_web(options, web, Some(backend_executable))
}

/// Leases a browser listener only for the lifetime of the current desktop generation.
#[cfg(any(unix, windows))]
pub fn attach_web(
    options: ConnectionOptions,
    web: ash_app_server_protocol::WebLaunchOptions,
) -> Result<(), String> {
    client::launch_web(options, web, None)
}

/// Returns the profile-scoped daemon endpoint path used for diagnostics and integration tests.
/// On Windows this is a rendezvous identity for `ash_uds::IpcStream`, not a socket file;
/// the IPC layer derives its fixed-length native pipe name from this identity.
#[cfg(any(unix, windows))]
pub fn daemon_endpoint_path(profile_root: &Path) -> Result<PathBuf, String> {
    endpoint::EndpointPaths::prepare(profile_root).map(|endpoint| endpoint.socket)
}

/// A snapshot of a process log selected by the profile lifecycle owner.
pub struct ProcessLog {
    pub name: String,
    pub bytes: Vec<u8>,
    pub truncated: bool,
}

/// Reads only this profile's managed process log and its numeric rotations.
/// Callers cannot select paths; no process is started and the active log is never truncated.
#[cfg(any(unix, windows))]
pub fn read_process_logs(profile_root: &Path) -> Result<(Vec<ProcessLog>, usize), String> {
    endpoint::read_process_logs(profile_root)
}

#[cfg(not(any(unix, windows)))]
pub fn run_lifecycle(
    _command: LifecycleCommand,
    _options: ConnectionOptions,
    _backend_executable: &Path,
) -> Result<LifecycleOutput, LifecycleError> {
    Err("Local App Server daemon requires Unix-domain socket support".into())
}

#[cfg(not(any(unix, windows)))]
pub fn connect(
    _options: ConnectionOptions,
    _backend_executable: &Path,
) -> Result<(), LifecycleError> {
    Err("Local App Server daemon requires Unix-domain socket support".into())
}

#[cfg(not(any(unix, windows)))]
pub fn connect_selected(
    _options: ConnectionOptions,
    _backend_executable: &Path,
) -> Result<(), LifecycleError> {
    Err("Local App Server daemon requires Unix-domain socket support".into())
}

/// Reports that this target does not support a local daemon endpoint.
#[cfg(not(any(unix, windows)))]
pub fn daemon_endpoint_path(_profile_root: &Path) -> Result<PathBuf, String> {
    Err("Local App Server daemon requires Unix-domain socket support".into())
}

#[cfg(test)]
#[path = "app_server_daemon_tests.rs"]
mod tests;

mod command;
pub use command::backend_executable_path;
pub use command::run_command;
pub use command::run_installed_command;
pub use update::AutomaticUpdater;
pub use update::start_automatic_updates;

pub use managed::ManagedConnection;
pub use managed::ManagedEndpoint;
pub use managed::PreparedManagedIdentity;

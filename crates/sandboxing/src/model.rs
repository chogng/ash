use crate::ProcessHandle;
use crate::SandboxError;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::process::Stdio;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FileSystemAccess {
    ReadOnly,
    DirectoryWrite,
    FullAccess,
}

/// Minimum filesystem isolation accepted by the caller, independent of write grants.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FileSystemIsolation {
    /// Deny host writes outside the explicitly granted directories.
    Strict,
    /// Windows restricted account, scoped ACLs and bounded writable-path auditing.
    /// This does not establish a host-wide read-only filesystem boundary.
    WindowsAccount,
    /// Capability-free AppContainer and restricted token for offline services.
    WindowsAppContainer,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NetworkAccess {
    Denied,
    Allowed,
    /// Connect only through the execution's host-prepared loopback proxy listeners.
    Managed,
}

/// One HTTP/SOCKS endpoint supplied by the process owner after its listener has bound.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ManagedNetworkAccess {
    port: std::num::NonZeroU16,
}

impl ManagedNetworkAccess {
    pub fn new(port: std::num::NonZeroU16) -> Self {
        Self { port }
    }

    pub fn port(self) -> std::num::NonZeroU16 {
        self.port
    }
}

/// Whether applying isolation may temporarily change the host ACLs of the authorized paths.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HostAclChanges {
    Denied,
    Scoped,
    /// Also permit non-inherited attribute-query and traversal ACEs on ancestors
    /// needed to reach the scope. Does not authorize enumeration or file reads.
    ScopedWithTraversal,
}

/// Host-selected resource ceilings for an entire long-lived service tree.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ServiceLimits {
    /// Percentage of total machine capacity.
    pub cpu_percent: u32,
    pub memory_bytes: u64,
}

impl ServiceLimits {
    /// Read native hard limits only from the host, never from a service environment.
    pub fn from_host() -> std::io::Result<Option<Self>> {
        let cpu = std::env::var_os("ASH_MCP_CPU_PERCENT");
        let memory = std::env::var_os("ASH_MCP_MEMORY_BYTES");
        if cpu.is_none() && memory.is_none() {
            return Ok(None);
        }
        if !cfg!(any(target_os = "linux", windows))
            || (cfg!(windows)
                && std::env::var_os("ASH_MCP_WINDOWS_ACCOUNT").as_deref() != Some(OsStr::new("1")))
        {
            return Err(std::io::Error::other(
                "MCP resource policy requires a delegated cgroup or a Windows sandbox account",
            ));
        }
        let invalid = || {
            std::io::Error::other(
                "Expected ASH_MCP_CPU_PERCENT (1..100) and positive ASH_MCP_MEMORY_BYTES",
            )
        };
        let cpu_percent = cpu
            .and_then(|v| v.to_str()?.parse().ok())
            .filter(|v| (1..=100).contains(v))
            .ok_or_else(invalid)?;
        let memory_bytes = memory
            .and_then(|v| v.to_str()?.parse().ok())
            .filter(|v| *v > 0)
            .ok_or_else(invalid)?;
        Ok(Some(Self {
            cpu_percent,
            memory_bytes,
        }))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ProcessRole {
    Command,
    IsolatedService(Option<ServiceLimits>),
}

/// Immutable filesystem and network authority for one local process.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SandboxPolicy {
    file_system: FileSystemAccess,
    network: NetworkAccess,
    host_acl_changes: HostAclChanges,
    file_system_isolation: FileSystemIsolation,
    role: ProcessRole,
}

impl SandboxPolicy {
    pub fn new(file_system: FileSystemAccess, network: NetworkAccess) -> Self {
        Self {
            file_system,
            network,
            host_acl_changes: HostAclChanges::Denied,
            file_system_isolation: FileSystemIsolation::Strict,
            role: ProcessRole::Command,
        }
    }

    pub fn with_isolated_service(mut self, limits: Option<ServiceLimits>) -> Self {
        self.role = ProcessRole::IsolatedService(limits);
        self
    }

    pub fn is_isolated_service(self) -> bool {
        matches!(self.role, ProcessRole::IsolatedService(_))
    }

    pub fn service_limits(self) -> Option<ServiceLimits> {
        match self.role {
            ProcessRole::Command => None,
            ProcessRole::IsolatedService(limits) => limits,
        }
    }

    pub fn file_system(self) -> FileSystemAccess {
        self.file_system
    }

    pub fn with_file_system_isolation(mut self, isolation: FileSystemIsolation) -> Self {
        self.file_system_isolation = isolation;
        self
    }

    pub fn file_system_isolation(self) -> FileSystemIsolation {
        self.file_system_isolation
    }

    pub fn network(self) -> NetworkAccess {
        self.network
    }

    pub fn with_host_acl_changes(mut self, changes: HostAclChanges) -> Self {
        self.host_acl_changes = changes;
        self
    }
    pub fn host_acl_changes(self) -> HostAclChanges {
        self.host_acl_changes
    }

    pub fn requires_platform_sandbox(self) -> bool {
        self.is_isolated_service()
            || self.file_system != FileSystemAccess::FullAccess
            || self.network != NetworkAccess::Allowed
    }
}

/// A command whose working directory is relative to its selected directory.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SandboxCommand {
    program: OsString,
    #[cfg(windows)]
    managed_node: bool,
    arguments: Vec<OsString>,
    working_directory: PathBuf,
    network_proxy: Option<ManagedNetworkAccess>,
    io: ProcessIo,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProcessIo {
    Pipes,
    Pty(ash_utils_pty::TerminalSize),
}

impl SandboxCommand {
    pub fn new(
        program: impl Into<OsString>,
        arguments: impl IntoIterator<Item = impl Into<OsString>>,
        working_directory: impl Into<PathBuf>,
    ) -> Self {
        Self {
            program: program.into(),
            #[cfg(windows)]
            managed_node: false,
            arguments: arguments.into_iter().map(Into::into).collect(),
            working_directory: working_directory.into(),
            network_proxy: None,
            io: ProcessIo::Pipes,
        }
    }

    pub fn program(&self) -> &OsStr {
        &self.program
    }

    /// Use the trusted Node bootstrap on Windows. The caller must hold a
    /// lease on the host-verified interpreter. Plugin entries are untrusted
    /// and load only after the startup thread has dropped impersonation.
    #[cfg(windows)]
    pub fn with_managed_node(mut self) -> Self {
        self.managed_node = true;
        self
    }

    #[cfg(windows)]
    pub(crate) fn is_managed_node(&self) -> bool {
        self.managed_node
    }

    pub fn arguments(&self) -> &[OsString] {
        &self.arguments
    }

    pub fn working_directory(&self) -> &Path {
        &self.working_directory
    }

    pub fn with_network_proxy(mut self, access: ManagedNetworkAccess) -> Self {
        self.network_proxy = Some(access);
        self
    }

    pub fn network_proxy(&self) -> Option<ManagedNetworkAccess> {
        self.network_proxy
    }

    pub fn with_pty(mut self, size: ash_utils_pty::TerminalSize) -> Self {
        self.io = ProcessIo::Pty(size);
        self
    }

    pub fn io(&self) -> ProcessIo {
        self.io
    }

    pub(crate) fn with_working_directory(&self, working_directory: PathBuf) -> Self {
        Self {
            program: self.program.clone(),
            #[cfg(windows)]
            managed_node: self.managed_node,
            arguments: self.arguments.clone(),
            working_directory,
            network_proxy: self.network_proxy,
            io: self.io,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SandboxKind {
    Unrestricted,
    Restricted,
}

/// Process termination shape used by a backend when classifying enforcement output.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SandboxProcessExitStatus {
    Code(i32),
    Terminated,
}

/// Whether sandbox evidence proves the requested child process did not reach its entry point.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SandboxDenialTiming {
    BeforeProcessStart,
    ProcessMayHaveStarted,
}

/// Backend-specific classification of a process result caused by sandbox enforcement.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SandboxProcessDenial {
    reason: String,
    timing: SandboxDenialTiming,
}

impl SandboxProcessDenial {
    pub fn before_process_start(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
            timing: SandboxDenialTiming::BeforeProcessStart,
        }
    }

    pub fn process_may_have_started(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
            timing: SandboxDenialTiming::ProcessMayHaveStarted,
        }
    }

    pub fn reason(&self) -> &str {
        &self.reason
    }

    pub fn timing(&self) -> SandboxDenialTiming {
        self.timing
    }
}

/// A prepared backend launch. Implementations retain their prepared state until the executor
/// reaches the authorized start boundary; implementation types do not cross this interface.
pub trait SandboxLaunch: Send {
    fn spawn(
        self: Box<Self>,
        environment: &[(String, String)],
    ) -> Result<ProcessHandle, SandboxError>;
}

enum Launch {
    Command,
    Sandbox(Box<dyn SandboxLaunch>),
}

/// A validated launch and its command metadata, ready for the execution boundary.
pub struct PreparedCommand {
    kind: SandboxKind,
    command: SandboxCommand,
    launch: Launch,
    backend: Option<std::sync::Arc<dyn crate::SandboxBackend>>,
}

impl std::fmt::Debug for PreparedCommand {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("PreparedCommand")
            .field("kind", &self.kind)
            .field("command", &self.command)
            .finish_non_exhaustive()
    }
}

impl PreparedCommand {
    pub fn new(
        kind: SandboxKind,
        program: impl Into<OsString>,
        arguments: impl IntoIterator<Item = impl Into<OsString>>,
        working_directory: impl Into<PathBuf>,
    ) -> Self {
        Self {
            kind,
            command: SandboxCommand::new(program, arguments, working_directory),
            launch: Launch::Command,
            backend: None,
        }
    }
    pub fn sandboxed(command: &SandboxCommand, launch: impl SandboxLaunch + 'static) -> Self {
        Self {
            kind: SandboxKind::Restricted,
            command: command.clone(),
            launch: Launch::Sandbox(Box::new(launch)),
            backend: None,
        }
    }
    pub fn unrestricted(command: &SandboxCommand) -> Self {
        Self {
            kind: SandboxKind::Unrestricted,
            command: command.clone(),
            launch: Launch::Command,
            backend: None,
        }
    }
    pub fn kind(&self) -> SandboxKind {
        self.kind
    }
    pub fn program(&self) -> &OsStr {
        self.command.program()
    }
    pub fn arguments(&self) -> &[OsString] {
        self.command.arguments()
    }
    pub fn working_directory(&self) -> &Path {
        self.command.working_directory()
    }

    pub(crate) fn with_default_backend(
        mut self,
        backend: std::sync::Arc<dyn crate::SandboxBackend>,
    ) -> Self {
        if self.kind == SandboxKind::Restricted && self.backend.is_none() {
            self.backend = Some(backend);
        }
        self
    }

    pub fn spawn(self, environment: &[(String, String)]) -> Result<ProcessHandle, SandboxError> {
        let process = match self.launch {
            Launch::Sandbox(launch) => launch.spawn(environment),
            Launch::Command => match self.command.io() {
                ProcessIo::Pty(size) => ProcessHandle::spawn_pty(
                    self.command.program,
                    self.command.arguments,
                    self.command.working_directory,
                    environment.iter().cloned().collect(),
                    size,
                ),
                ProcessIo::Pipes => {
                    let mut command = Command::new(self.command.program());
                    command
                        .args(self.command.arguments())
                        .current_dir(self.command.working_directory())
                        .env_clear()
                        .envs(environment.iter().cloned())
                        .stdin(Stdio::piped())
                        .stdout(Stdio::piped())
                        .stderr(Stdio::piped());
                    ProcessHandle::spawn_command(command).map_err(|error| {
                        SandboxError::StartFailed {
                            timing: SandboxDenialTiming::BeforeProcessStart,
                            message: error.to_string(),
                        }
                    })
                }
            },
        }?;
        Ok(process.with_backend(self.backend))
    }
}

impl SandboxProcessExitStatus {
    pub fn code(self) -> Option<i32> {
        match self {
            Self::Code(code) => Some(code),
            Self::Terminated => None,
        }
    }
}

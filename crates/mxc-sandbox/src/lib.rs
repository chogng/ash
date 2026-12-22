//! Converts Ash authority into Microsoft MXC SDK requests and adapts its process handles.
#![forbid(unsafe_code)]
#[cfg(target_os = "linux")]
mod network_reaper;
mod policy;
mod process;
mod request;
#[cfg(target_os = "macos")]
mod seatbelt;
#[cfg(target_os = "linux")]
mod service_cgroup;
#[cfg(windows)]
mod windows;

use ash_file_access::Dir;
use ash_install_context::InstallContext;
use ash_sandboxing::PreparedCommand;
use ash_sandboxing::SandboxBackend;
use ash_sandboxing::SandboxCommand;
use ash_sandboxing::SandboxError;
use ash_sandboxing::SandboxKind;
use ash_sandboxing::SandboxPolicy;
use ash_sandboxing::SandboxProcessDenial;
use ash_sandboxing::SandboxProcessExitStatus;
use ash_sandboxing::SandboxScope;
use std::path::PathBuf;

/// MXC-backed execution. Ash selects the backend; MXC creates processes and cleans up OS resources.
pub struct MxcSandbox {
    runtime: InstallContext,
    #[cfg(target_os = "linux")]
    network_reaper: std::sync::Arc<network_reaper::Reaper>,
    #[cfg(windows)]
    psec_pty_executor: Option<PathBuf>,
}

impl MxcSandbox {
    /// Captures runtime locations; the SDK checks the capabilities of each execution request.
    pub fn new(context: InstallContext) -> Self {
        Self {
            runtime: context,
            #[cfg(target_os = "linux")]
            network_reaper: Default::default(),
            #[cfg(windows)]
            psec_pty_executor: None,
        }
    }

    /// Supplies a trusted executable that dispatches the MXC SDK's PTY role.
    #[cfg(windows)]
    pub fn with_psec_pty_executor(mut self, executable: PathBuf) -> Self {
        self.psec_pty_executor = Some(executable);
        self
    }
}

impl SandboxBackend for MxcSandbox {
    fn kind(&self) -> SandboxKind {
        SandboxKind::Restricted
    }

    fn classify_denial(
        &self,
        status: SandboxProcessExitStatus,
        stdout: &str,
        stderr: &str,
    ) -> Option<SandboxProcessDenial> {
        if status == SandboxProcessExitStatus::Code(0) {
            return None;
        }
        let output = format!("{stdout}\n{stderr}").to_ascii_lowercase();
        // Child text is diagnostic only. It never proves that execution did not start.
        [
            "operation not permitted",
            "permission denied",
            "read-only file system",
            "network is unreachable",
        ]
        .iter()
        .any(|marker| output.contains(marker))
        .then(|| {
            SandboxProcessDenial::process_may_have_started(
                "the process reported an access restriction",
            )
        })
    }

    fn prepare(
        &self,
        command: &SandboxCommand,
        policy: SandboxPolicy,
        dir: &Dir,
    ) -> Result<PreparedCommand, SandboxError> {
        self.prepare_scoped(command, policy, &SandboxScope::single(dir.clone()))
    }

    fn prepare_scoped(
        &self,
        command: &SandboxCommand,
        policy: SandboxPolicy,
        scope: &SandboxScope,
    ) -> Result<PreparedCommand, SandboxError> {
        if !policy.requires_platform_sandbox() && scope.can_run_unrestricted()? {
            return Ok(PreparedCommand::unrestricted(command));
        }
        #[cfg(windows)]
        if policy.service_limits().is_some() {
            return Err(SandboxError::UnsupportedPolicy(
                "Native service limits require the Windows account Job Object".into(),
            ));
        }
        let mut request = policy::request(command, policy, scope)?;
        let executable = bubblewrap(&self.runtime)?;
        #[cfg(target_os = "linux")]
        let cgroup = service_cgroup::Group::prepare(policy.service_limits(), executable.as_deref())
            .map_err(|error| unavailable(error.to_string()))?;
        #[cfg(target_os = "linux")]
        let executable = cgroup
            .as_ref()
            .map(|group| group.executable())
            .or(executable);
        request.options.bubblewrap_executable = executable;
        #[cfg(target_os = "linux")]
        if policy.network() == ash_sandboxing::NetworkAccess::Managed {
            request.options.network_reaper = Some(self.network_reaper.clone());
        }
        request.prepare()?;
        Ok(PreparedCommand::sandboxed(
            command,
            process::Launch {
                #[cfg(target_os = "linux")]
                cgroup,
                request,
                scope: scope.clone(),
                io: command.io(),
                #[cfg(windows)]
                psec_pty_executor: self.psec_pty_executor.clone(),
            },
        ))
    }
}

fn unavailable(message: impl Into<String>) -> SandboxError {
    SandboxError::BackendUnavailable {
        backend: SandboxKind::Restricted,
        message: message.into(),
    }
}

#[cfg(not(target_os = "linux"))]
fn bubblewrap(_: &InstallContext) -> Result<Option<PathBuf>, SandboxError> {
    Ok(None)
}

#[cfg(target_os = "linux")]
fn bubblewrap(context: &InstallContext) -> Result<Option<PathBuf>, SandboxError> {
    use ash_install_context::ExecutableCandidates;
    use ash_install_context::ManagedExecutable;
    let paths = match context.executable_candidates(ManagedExecutable::Bubblewrap) {
        ExecutableCandidates::ExplicitOverride(candidate) => vec![candidate.path().to_owned()],
        ExecutableCandidates::SearchPaths(paths) => paths,
    };
    for path in paths {
        if let Ok(path) = std::fs::canonicalize(&path) {
            if path.is_file() {
                return Ok(Some(path));
            }
        }
    }
    Err(unavailable(
        "the required Bubblewrap executable is unavailable",
    ))
}

#[cfg(test)]
#[path = "sandbox_tests.rs"]
mod tests;

#[cfg(all(test, target_os = "macos"))]
#[path = "network_tests.rs"]
mod network_tests;

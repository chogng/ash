use ash_install_context::InstallContext;
use ash_sandboxing::SandboxBackends;
use std::sync::Arc;

/// Configures the shared local sandbox candidates without changing caller authority.
pub struct LocalSandbox {
    #[cfg(windows)]
    context: InstallContext,
    mxc: mxc_sandbox::MxcSandbox,
}

impl LocalSandbox {
    pub fn new(context: InstallContext) -> Self {
        let mxc = mxc_sandbox::MxcSandbox::new(context.clone());
        #[cfg(windows)]
        let mxc = match std::env::current_exe() {
            Ok(executable) => mxc.with_psec_pty_executor(executable),
            Err(_) => mxc,
        };
        Self {
            mxc,
            #[cfg(windows)]
            context,
        }
    }

    /// Only offline services can opt into the single-process Windows backend.
    /// Keep it out of command and terminal readiness diagnostics.
    pub fn build_for_service(self, policy: ash_sandboxing::SandboxPolicy) -> SandboxBackends {
        #[cfg(windows)]
        if policy.is_isolated_service()
            && policy.file_system_isolation()
                == ash_sandboxing::FileSystemIsolation::WindowsAppContainer
        {
            return SandboxBackends::new(vec![
                ("mxc", Arc::new(self.mxc)),
                (
                    "appcontainer",
                    Arc::new(ash_sandboxing::AppContainerSandbox),
                ),
            ]);
        }
        #[cfg(not(windows))]
        let _ = policy;
        self.build()
    }

    /// Uses MXC first and, on Windows, the account backend for compatible requests.
    /// SandboxBackends selects before launch and never changes the requested policy.
    pub fn build(self) -> SandboxBackends {
        SandboxBackends::new(vec![
            ("mxc", Arc::new(self.mxc)),
            #[cfg(windows)]
            (
                "windows",
                Arc::new(windows_sandbox::WindowsSandbox::new(self.context)),
            ),
        ])
    }
}

#[cfg(all(test, windows))]
#[path = "sandbox_tests.rs"]
mod tests;

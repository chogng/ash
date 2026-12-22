//! The SDK request and the filesystem identities approved for this launch.
use crate::unavailable;
use ash_sandboxing::FilesystemSnapshot;
use ash_sandboxing::NetworkAccess;
use ash_sandboxing::SandboxError;
use mxc_sdk::v1::ContainerRequest;
use mxc_sdk::v1::FilesystemPolicy;
use mxc_sdk::v1::NetworkAction;
use mxc_sdk::v1::NetworkEgressPolicy;
use mxc_sdk::v1::NetworkIngressPolicy;
use mxc_sdk::v1::NetworkPolicy;
use mxc_sdk::v1::NetworkRuntimeConfig;
use mxc_sdk::v1::RestrictedLaunchOptions;
use std::path::Path;
use std::path::PathBuf;

#[derive(Debug)]
pub(super) struct Request {
    pub sdk: ContainerRequest,
    pub options: RestrictedLaunchOptions,
    snapshot: FilesystemSnapshot,
}

impl Request {
    pub fn new(
        command_line: String,
        cwd: String,
        mut files: FilesystemPolicy,
        network: NetworkAccess,
        proxy_port: Option<std::num::NonZeroU16>,
    ) -> Result<Self, SandboxError> {
        let (action, proxy_port): (_, Option<u16>) = match (network, proxy_port) {
            (NetworkAccess::Allowed, None) => (NetworkAction::Allow, None),
            (NetworkAccess::Denied, None) => (NetworkAction::Deny, None),
            #[cfg(windows)]
            (NetworkAccess::Managed, _) => return Err(crate::policy::unsupported_managed_network()),
            #[cfg(not(windows))]
            (NetworkAccess::Managed, Some(port)) => (NetworkAction::Deny, Some(port.get())),
            _ => {
                return Err(unavailable(
                    "managed networking requires one execution-owned HTTP/SOCKS endpoint",
                ));
            }
        };
        let paths = files
            .readwrite_paths
            .iter()
            .chain(&files.readonly_paths)
            .chain(&files.denied_paths)
            .map(PathBuf::from)
            .chain(std::iter::once(PathBuf::from(&cwd)))
            .map(snapshot_path)
            .collect::<std::io::Result<Vec<_>>>()
            .map_err(|error| unavailable(error.to_string()))?;
        let snapshot =
            FilesystemSnapshot::capture(paths).map_err(|error| unavailable(error.to_string()))?;
        let mut sdk = ContainerRequest::new(command_line);
        sdk.working_directory = Some(cwd);
        sdk.inherit_default_environment = Some(false);
        sdk.timeout_ms = Some(0);
        files.clear_policy_on_exit = Some(true);
        sdk.filesystem = Some(files);
        sdk.network = Some(NetworkPolicy {
            egress: Some(NetworkEgressPolicy {
                default: Some(action),
                ..Default::default()
            }),
            ingress: Some(NetworkIngressPolicy {
                default: Some(action),
                host_loopback: Some(action),
            }),
            runtime_config: proxy_port.map(|port| NetworkRuntimeConfig {
                network_proxy: Some(format!("http://127.0.0.1:{port}")),
            }),
        });
        #[cfg(windows)]
        {
            use mxc_sdk::v1::configs::ProcessContainerConfig;
            use mxc_sdk::v1::configs::ProcessContainerUi;
            use mxc_sdk::v1::configs::ProcessContainerUiIsolation;
            let mut process_container = ProcessContainerConfig::default();
            process_container.capabilities = vec!["registryRead".into()];
            let mut ui = ProcessContainerUi::default();
            ui.isolation = ProcessContainerUiIsolation::Desktop;
            process_container.ui = Some(ui);
            sdk.containment = mxc_sdk::v1::Containment::ProcessContainer(process_container);
            let mut ui = mxc_sdk::v1::UiPolicy::default();
            ui.disable = false;
            sdk.ui = Some(ui);
        }
        Ok(Self {
            sdk,
            snapshot,
            options: RestrictedLaunchOptions::default(),
        })
    }

    pub fn files_mut(&mut self) -> &mut FilesystemPolicy {
        self.sdk
            .filesystem
            .as_mut()
            .expect("MXC request always includes a filesystem policy")
    }

    pub fn cwd(&self) -> &Path {
        Path::new(
            self.sdk
                .working_directory
                .as_deref()
                .expect("MXC request always includes a working directory"),
        )
    }

    pub fn set_env(&mut self, environment: &[(String, String)]) -> Result<(), SandboxError> {
        #[cfg(unix)]
        {
            // The execution owner supplies the final environment at spawn.
            // Keep prepare-time host denials and append this workload's IPC
            // locations without refreshing previously authorized identities.
            let paths = crate::policy::sensitive_ipc_paths(self.cwd(), |key| {
                environment
                    .iter()
                    .rev()
                    .find(|(name, _)| name == key)
                    .map(|(_, value)| value.into())
            });
            self.snapshot
                .extend(
                    paths
                        .iter()
                        .map(PathBuf::from)
                        .map(snapshot_path)
                        .collect::<std::io::Result<Vec<_>>>()
                        .map_err(|error| unavailable(error.to_string()))?,
                )
                .map_err(|error| unavailable(error.to_string()))?;
            let denied = &mut self.files_mut().denied_paths;
            denied.extend(paths);
            denied.sort();
            denied.dedup();
        }
        self.sdk.environment = Some(environment.to_vec());
        Ok(())
    }

    pub fn prepare(&self) -> Result<mxc_sdk::v1::RestrictedLaunch, SandboxError> {
        self.snapshot
            .validate()
            .map_err(|error| unavailable(error.to_string()))?;
        mxc_sdk::v1::prepare_restricted(&self.sdk, &self.options).map_err(|error| {
            if error.code == mxc_sdk::v1::ErrorCode::UnsupportedContainment {
                SandboxError::UnsupportedPolicy(error.to_string())
            } else {
                unavailable(error.to_string())
            }
        })
    }
}

pub(super) fn spawn_error(error: mxc_sdk::v1::Error) -> SandboxError {
    // SDK diagnoses a launch failure; it does not attest that user code never started.
    SandboxError::StartFailed {
        timing: ash_sandboxing::SandboxDenialTiming::ProcessMayHaveStarted,
        message: error.to_string(),
    }
}

// A Unix socket cannot be opened as a file. Its deny is attached to its pathname,
// while the containing directory supplies the handle-bound authority for that path.
fn snapshot_path(path: PathBuf) -> std::io::Result<PathBuf> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        if std::fs::metadata(&path)?.file_type().is_socket() {
            return Ok(path
                .parent()
                .expect("a socket path has a parent")
                .to_owned());
        }
    }
    Ok(path)
}

#[cfg(test)]
#[path = "request_tests.rs"]
mod tests;

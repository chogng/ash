use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;

use ash_external_ext::ExtensionHostError;
use ash_external_ext::ExtensionHostLauncher;
use ash_external_ext::ExtensionHostLimits;
use ash_external_ext::ExtensionHostProcess;
use ash_external_ext::ExtensionLaunchCommand;
use ash_external_ext::ProductExecutableLauncher;
use ash_http_client::OutboundNetworkPolicy;
use ash_http_client::OutboundNetworkSnapshot;
use ash_http_client::ReqwestHttpClient;
use ash_http_client::Timeout;
use ash_http_client::TransportTimeouts;
use ash_install_context::InstallContext;
use ash_package_store::CapabilitySource;
use std::time::Duration;

/// Product bindings are closed over the built-in owner. A manifest cannot select a
/// download URL, a filesystem root or another extension's capability.
pub(super) fn language_package(owner: &str, kind: &str) -> Result<&'static str, String> {
    match (owner, kind) {
        ("vscode.typescript", "desktop-typescript") => Ok("typescript-basics"),
        _ => Err(format!(
            "unsupported language capability {kind} for {owner}"
        )),
    }
}

pub(super) const DEBUG: &str = "desktop-debug";

pub(super) fn install_native_grammar_resolver(
    home: PathBuf,
    network_policy: OutboundNetworkPolicy,
) {
    ash_syntax::install_native_grammar_resolver(move |grammar| {
        let kind = format!("desktop-grammar-{grammar}");
        let root = native_package(&home, network_policy.clone(), &kind)?;
        let lease =
            ash_package_store::PackageLease::acquire(&root).map_err(|error| error.to_string())?;
        ash_syntax::load_native_grammar(grammar, &root.join("ash-resources/grammar.dll"), lease)
    });
}

#[derive(Clone)]
pub(super) struct DebugAccess {
    pub(super) home: PathBuf,
    pub(super) network_policy: OutboundNetworkPolicy,
}

pub(super) fn downloaded(home: &Path, kind: &str) -> bool {
    let root = home.join("capabilities").join(kind);
    root.join("manifests").is_dir()
        && ash_package_store::PackageStore::open(&root)
            .and_then(|store| store.current())
            .is_ok_and(|selected| selected.is_some())
}

impl DebugAccess {
    pub(super) fn downloaded(&self) -> bool {
        downloaded(&self.home, DEBUG)
    }

    pub(super) fn launcher(&self, binary: PathBuf) -> Arc<dyn ExtensionHostLauncher> {
        Arc::new(DebugLauncher {
            access: self.clone(),
            binary,
            lease: Mutex::new(None),
        })
    }
}

struct DebugLauncher {
    access: DebugAccess,
    binary: PathBuf,
    lease: Mutex<Option<ash_package_store::PackageLease>>,
}

impl ExtensionHostLauncher for DebugLauncher {
    fn spawn(
        &self,
        command: &ExtensionLaunchCommand,
        limits: &ExtensionHostLimits,
    ) -> Result<Arc<dyn ExtensionHostProcess>, ExtensionHostError> {
        if command.executable() != Some(self.binary.as_path()) {
            return Err(ExtensionHostError::SpawnFailed);
        }
        let root = native_package(&self.access.home, self.access.network_policy.clone(), DEBUG)
            .map_err(|error| {
                log::warn!("Desktop debugger capability: {error}");
                ExtensionHostError::SpawnFailed
            })?;
        let lease = ash_package_store::PackageLease::acquire(&root)
            .map_err(|_| ExtensionHostError::SpawnFailed)?;
        let executables = root.join("bin");
        let binary = executables.join(
            self.binary
                .file_name()
                .ok_or(ExtensionHostError::SpawnFailed)?,
        );
        let command = command
            .clone()
            .with_product_executable(&binary, &executables)?;
        let mut held = self
            .lease
            .lock()
            .map_err(|_| ExtensionHostError::SpawnFailed)?;
        let process = ProductExecutableLauncher::new(binary)?.spawn(&command, limits)?;
        *held = Some(lease);
        Ok(process)
    }
}

pub(super) fn is_declared(kind: &str) -> bool {
    InstallContext::current()
        .bundled_resource(&format!("capabilities/{kind}.json"))
        .is_some()
}

/// Resolve a capability bound by the selected Desktop generation, using the host's network policy.
pub(super) async fn install(
    home: &Path,
    policy: OutboundNetworkPolicy,
    kind: &str,
) -> Result<PathBuf, String> {
    let network = ash_package_store::capability_download_network(policy, Default::default())
        .map_err(|error| error.to_string())?;
    let client = ReqwestHttpClient::with_network(network).map_err(|error| error.to_string())?;
    ash_package_store::install_capability(home, kind, CapabilitySource::ProductBound, &client)
        .await
        .map_err(|error| error.to_string())
}

/// The product selects the media package and its development overrides after host authorization.
pub(super) async fn media_executable(
    home: &Path,
    policy: OutboundNetworkPolicy,
    binary: MediaExecutable,
) -> Result<PathBuf, String> {
    let (binary, variable) = match binary {
        MediaExecutable::LiveKit => ("ash-livekit-client", "ASH_LIVEKIT_CLIENT_PATH"),
        MediaExecutable::AudioHost => ("ash-voice-host", "ASH_VOICE_HOST_PATH"),
    };
    if let Some(path) = std::env::var_os(variable) {
        let path = PathBuf::from(path);
        if !path.is_absolute() || !path.is_file() {
            return Err("optional media runtime is not installed or available".into());
        }
        return path.canonicalize().map_err(|error| error.to_string());
    }
    let offline = std::env::var_os("ASH_MEDIA_PACKAGE").map(PathBuf::from);
    let source = match offline.as_deref() {
        Some(path) => ash_package_store::CapabilitySource::Directory(path),
        None => ash_package_store::CapabilitySource::ProductBound,
    };
    ash_package_store::resolve_capability_executable(
        home,
        "media",
        binary,
        source,
        &ReqwestHttpClient::with_network(media_download_network(policy)?)
            .map_err(|error| error.to_string())?,
    )
    .await
    .map_err(|error| error.to_string())
}

pub(super) enum MediaExecutable {
    LiveKit,
    AudioHost,
}

pub(super) fn media_download_network(
    policy: OutboundNetworkPolicy,
) -> Result<OutboundNetworkSnapshot, String> {
    ash_package_store::capability_download_network(
        policy,
        TransportTimeouts::new(
            Timeout::After(Duration::from_secs(30)),
            Timeout::Disabled,
            Timeout::Disabled,
            Timeout::After(Duration::from_secs(300)),
        ),
    )
    .map_err(|error| error.to_string())
}

/// Tree-sitter and process launcher callbacks are synchronous native APIs. They perform
/// their own file and socket I/O without polling a future or borrowing a Tokio executor.
fn native_package(
    home: &Path,
    policy: OutboundNetworkPolicy,
    kind: &str,
) -> Result<PathBuf, String> {
    use ash_http_client::BlockingHttpClient;
    use ash_http_client::UreqHttpClient;
    use ash_package_store::CapabilityAcquisition;
    crate::host_runtime::blocking(|| {
        match CapabilityAcquisition::product(home, kind).map_err(|error| error.to_string())? {
            CapabilityAcquisition::Ready(path) => Ok(path),
            CapabilityAcquisition::Download(download) => {
                let network =
                    ash_package_store::capability_download_network(policy, Default::default())
                        .map_err(|error| error.to_string())?;
                let client =
                    UreqHttpClient::with_network(network).map_err(|error| error.to_string())?;
                let response = client
                    .execute(download.request())
                    .map_err(|error| error.to_string())?;
                download
                    .publish(response)
                    .map_err(|error| error.to_string())
            }
        }
    })
}

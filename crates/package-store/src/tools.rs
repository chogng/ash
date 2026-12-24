//! Profile-scoped office and analytics tools. Only explicit repair can fetch bytes.
//! No operation searches the calling shell, accepts a mirror, or changes the user's PATH.
use crate::InstalledExecutable;
use crate::PackageLease;
use crate::PackageStore;
use crate::PublishedPackage;
use crate::installation::install_lock;
use ash_http_client::HttpBodySink;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpClientError;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::OutboundNetworkPolicy;
use ash_http_client::OutboundNetworkSnapshot;
use ash_http_client::RedirectPolicy;
use ash_http_client::ResponseBodyLimit;
use ash_http_client::TransportTimeouts;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::io::Read;
use std::io::Seek;
use std::io::Write;
use std::num::NonZeroU8;
use std::num::NonZeroUsize;
use std::path::Path;
use std::path::PathBuf;
use std::sync::LazyLock;

const RELEASES_URL: &str = "https://github.com/chogng/ash-agent-tools/releases";
const MAX_BUNDLE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_EXPANDED_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Catalog {
    tag: String,
    targets: BTreeMap<String, BTreeMap<String, Release>>,
}

static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    serde_json::from_str(include_str!("tool-releases.json")).expect("product tool catalog")
});

#[derive(Clone, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Release {
    pub version: String,
    pub size: u64,
    sha256: String,
}

impl Release {
    pub fn sources(&self) -> Vec<String> {
        vec![format!("{RELEASES_URL}/tag/{}", CATALOG.tag)]
    }

    // Use the verified handle throughout extraction. A new bundle is selected even
    // when only a library or the Office converter has changed.
    fn verified(&self, mut file: fs::File) -> io::Result<fs::File> {
        if file.metadata()?.len() != self.size {
            return Err(io::Error::other("agent tool archive size mismatch"));
        }
        file.rewind()?;
        if crate::store::reader_sha256((&mut file).take(self.size + 1))? != self.sha256 {
            return Err(io::Error::other("agent tool archive verification failed"));
        }
        file.rewind()?;
        Ok(file)
    }

    fn bundled(&self, directory: &Path) -> io::Result<fs::File> {
        let file = directory.join(&self.sha256);
        if !fs::symlink_metadata(&file)?.is_file() {
            return Err(io::Error::other("invalid bundled tool archive"));
        }
        self.verified(fs::File::open(file)?)
    }
}

struct Download {
    file: fs::File,
    remaining: u64,
}

impl HttpBodySink for Download {
    fn emit(&mut self, chunk: &[u8]) -> Result<(), HttpClientError> {
        self.remaining = self
            .remaining
            .checked_sub(chunk.len() as u64)
            .ok_or_else(|| HttpClientError::Transport("agent tool archive too large".into()))?;
        self.file
            .write_all(chunk)
            .map_err(|error| HttpClientError::Transport(error.to_string()))
    }
}

fn target() -> String {
    let platform = if cfg!(target_os = "macos") {
        "apple-darwin"
    } else if cfg!(windows) {
        "pc-windows-msvc"
    } else if cfg!(all(target_os = "linux", target_env = "musl")) {
        "unknown-linux-musl"
    } else if cfg!(all(target_os = "linux", target_env = "gnu")) {
        "unknown-linux-gnu"
    } else {
        "unsupported"
    };
    format!("{}-{platform}", std::env::consts::ARCH)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Bundled,
    Missing,
    Disabled,
    Ready,
    Damaged,
    UpdateAvailable,
}

pub struct Status {
    pub state: State,
    pub installed_version: Option<String>,
    pub bytes: u64,
}

pub struct Tool {
    root: PathBuf,
    kind: String,
    entry: &'static str,
    release: Release,
    download_url: String,
    bundled: Option<PathBuf>,
}

impl Tool {
    pub fn for_host(home: &Path, name: &str) -> Option<Self> {
        let entry = match name {
            "node" => {
                if cfg!(windows) {
                    "bin/node.exe"
                } else {
                    "bin/node"
                }
            }
            "python" => {
                if cfg!(windows) {
                    "python.exe"
                } else {
                    "bin/python3.13"
                }
            }
            _ => return None,
        };
        let target = target();
        let release = CATALOG.targets.get(&target)?.get(name)?;
        if !(1..=MAX_BUNDLE_BYTES).contains(&release.size)
            || !crate::store::is_sha256(&release.sha256)
        {
            return None;
        }
        let download_url = format!(
            "{RELEASES_URL}/download/{}/ash-{name}-{target}.zip",
            CATALOG.tag
        );
        let kind = format!("agent-{name}");
        let root = home.join("capabilities").join(&kind);
        let bundled = ash_install_context::InstallContext::current()
            .bundled_resource_directory("agent-tools");
        Some(Self {
            root,
            kind,
            entry,
            release: release.clone(),
            download_url,
            bundled,
        })
    }

    pub fn release(&self) -> &Release {
        &self.release
    }

    fn lock(&self) -> io::Result<fs::File> {
        fs::create_dir_all(&self.root)?;
        if !fs::symlink_metadata(&self.root)?.is_dir() {
            return Err(io::Error::other("invalid tool directory"));
        }
        install_lock(&self.root).map_err(io::Error::other)
    }

    fn store(&self) -> io::Result<PackageStore> {
        PackageStore::open(self.root.join("store"))
    }

    fn matches(&self, selected: &PublishedPackage) -> bool {
        selected
            .installation
            .as_ref()
            .and_then(|v| v.get("bundle"))
            .and_then(|v| v.as_str())
            == Some(self.release.sha256.as_str())
    }

    fn verify(&self, selected: &PublishedPackage) -> io::Result<()> {
        let identity = crate::validate_capability_package(&selected.package_root, &self.kind)
            .map_err(io::Error::other)?;
        let entry = selected.package_root.join(self.entry);
        if !self.matches(selected)
            || identity.target != target()
            || identity.version != self.release.version
            || selected.package_root.file_name().and_then(|s| s.to_str())
                != identity.build_id.strip_prefix("sha256:")
            || !fs::symlink_metadata(&entry)?.is_file()
        {
            return Err(io::Error::other("agent tool identity mismatch"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if entry.metadata()?.permissions().mode() & 0o111 == 0 {
                return Err(io::Error::other("agent tool is not executable"));
            }
        }
        Ok(())
    }

    fn selected(&self) -> io::Result<Option<PublishedPackage>> {
        if !self.root.join("store").try_exists()? {
            return Ok(None);
        }
        self.store()?.current()
    }

    /// Listing reads the selected manifest only. Diagnostics verify all files, including
    /// the compressed resources when a desktop installation has not been used yet.
    pub fn status(&self, check: bool) -> Status {
        let mut status = Status {
            state: State::Missing,
            installed_version: None,
            bytes: 0,
        };
        let disabled = self.root.join("disabled").exists();
        match self.selected() {
            Err(_) => status.state = State::Damaged,
            Ok(Some(selected)) if self.matches(&selected) => {
                if let Some(binding) = &selected.installation {
                    status.installed_version = Some(self.release.version.clone());
                    status.bytes = binding["bytes"].as_u64().unwrap_or_default();
                }
                status.state = if !selected.package_root.join(self.entry).is_file()
                    || (check && self.verify(&selected).is_err())
                {
                    State::Damaged
                } else if disabled {
                    State::Disabled
                } else {
                    State::Ready
                };
            }
            Ok(previous) => {
                if let Some(directory) = &self.bundled {
                    status.state = if check && self.release.bundled(directory).is_err() {
                        State::Damaged
                    } else if disabled {
                        State::Disabled
                    } else {
                        State::Bundled
                    };
                } else if let Some(previous) = previous {
                    status.state = State::UpdateAvailable;
                    if let Some(binding) = previous.installation {
                        status.installed_version = binding["version"].as_str().map(str::to_owned);
                        status.bytes = binding["bytes"].as_u64().unwrap_or_default();
                    }
                }
            }
        }
        status
    }

    /// Large, pinned ZIPs stream to disk with their own transfer limit. Keep
    /// buffered error responses and unrelated capabilities on their usual limits.
    pub fn download_network(
        &self,
        policy: OutboundNetworkPolicy,
        timeouts: TransportTimeouts,
    ) -> Result<OutboundNetworkSnapshot, HttpClientError> {
        let config = HttpClientConfig::default()
            .with_streaming_response_body_limit(ResponseBodyLimit::new(
                NonZeroUsize::new(self.release.size as usize).expect("validated bundle size"),
            )?)
            .with_redirect_policy(RedirectPolicy::Follow {
                max_hops: NonZeroU8::new(5).unwrap(),
            })
            .with_timeouts(timeouts);
        OutboundNetworkSnapshot::with_policy(config, policy)
    }

    pub async fn reinstall(&self, client: &dyn HttpClient) -> io::Result<()> {
        let _lock = self.lock()?;
        let mut download = Download {
            file: tempfile::tempfile_in(&self.root)?,
            remaining: self.release.size,
        };
        let request = HttpRequest::new(HttpMethod::Get, &self.download_url, Vec::new(), Vec::new())
            .map_err(io::Error::other)?;
        let response = client
            .execute_streaming(&request, &mut download)
            .await
            .map_err(io::Error::other)?;
        if response.status() != 200 {
            return Err(io::Error::other(format!(
                "upstream HTTP {}",
                response.status()
            )));
        }
        let file = self.release.verified(download.file)?;
        self.publish(&self.store()?, file)
    }

    fn prepare_bundled(&self) -> io::Result<()> {
        let Some(directory) = &self.bundled else {
            return Ok(());
        };
        if self.selected()?.is_some_and(|p| self.matches(&p)) {
            return Ok(());
        }
        let _lock = self.lock()?;
        if self.root.join("disabled").try_exists()? {
            return Err(io::Error::other("agent tool is disabled"));
        }
        let store = self.store()?;
        if !store.current()?.is_some_and(|p| self.matches(&p)) {
            self.publish(&store, self.release.bundled(directory)?)?;
        }
        Ok(())
    }

    fn publish(&self, store: &PackageStore, file: fs::File) -> io::Result<()> {
        let release = &self.release;
        let temp = tempfile::Builder::new()
            .prefix("install-")
            .tempdir_in(&self.root)?;
        let staging = temp.path().join("package");
        fs::create_dir(&staging)?;
        let size = extract(file, &staging)?;
        if self.kind == "agent-node"
            && ["office.mjs", "office-worker.mjs"]
                .iter()
                .any(|name| !staging.join(name).is_file())
        {
            return Err(io::Error::other("missing Office converter"));
        }
        let executable = staging.join(self.entry);
        if !fs::symlink_metadata(&executable)?.is_file() {
            return Err(io::Error::other("missing interpreter"));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&executable, fs::Permissions::from_mode(0o755))?;
        }
        let digest = &release.sha256;
        crate::store::write_executable_metadata(
            &staging,
            &self.kind,
            &release.version,
            &target(),
            digest,
        )?;
        store.publish_executable_installation(
            &staging,
            serde_json::json!({"bundle":digest,"version":release.version,"bytes":size}),
        )?;
        Ok(())
    }

    fn enable(&self) -> io::Result<()> {
        match fs::remove_file(self.root.join("disabled")) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> io::Result<()> {
        let _lock = self.lock()?;
        let state = self.status(enabled).state;
        if !matches!(state, State::Ready | State::Bundled | State::Disabled) {
            return Err(io::Error::other("agent tool needs reinstallation"));
        }
        if enabled {
            self.enable()
        } else {
            let _marker = fs::File::options()
                .write(true)
                .create(true)
                .truncate(false)
                .open(self.root.join("disabled"))?;
            Ok(())
        }
    }
}

/// Prepare bundled resources on first use, never download during command resolution.
/// Hold the selected generation until the child process terminates.
pub fn resolve(home: &Path, name: &str) -> io::Result<InstalledExecutable> {
    let tool =
        Tool::for_host(home, name).ok_or_else(|| io::Error::other("unsupported agent tool"))?;
    tool.prepare_bundled()?;
    if !tool.root.join("store").is_dir() {
        return Err(io::Error::other("agent tool is not installed"));
    }
    // A Hook must not queue behind a potentially long download. Multiple readers
    // may acquire shared locks together; writers serialize selection changes.
    let lock = crate::installation::open_install_lock(&tool.root).map_err(io::Error::other)?;
    fs2::FileExt::try_lock_shared(&lock)
        .map_err(|_| io::Error::other("agent tool is being updated"))?;
    if tool.root.join("disabled").try_exists()? {
        return Err(io::Error::other("agent tool is disabled"));
    }
    let selected = tool
        .store()?
        .current()?
        .ok_or_else(|| io::Error::other("agent tool is not installed"))?;
    let lease = PackageLease::acquire(&selected.package_root)?;
    tool.verify(&selected)?;
    let package_root = selected.package_root.canonicalize()?;
    let path = package_root.join(tool.entry).canonicalize()?;
    if !path.starts_with(&package_root) {
        return Err(io::Error::other("agent tool escaped its package"));
    }
    Ok(InstalledExecutable {
        package_root,
        path,
        lease,
    })
}

fn extract(file: impl Read + Seek, root: &Path) -> io::Result<u64> {
    let mut archive = zip::ZipArchive::new(io::BufReader::new(file))?;
    let mut total = 0_u64;
    for index in 0..archive.len() {
        let member = archive.by_index(index)?;
        let name = member.name()?;
        if !member.is_file()
            || member.is_symlink()
            || name.contains([':', '\\', '\0'])
            || name.split('/').any(|part| matches!(part, "" | "." | ".."))
        {
            return Err(io::Error::other("invalid agent tool archive member"));
        }
        let len = member.size();
        total = total
            .checked_add(len)
            .filter(|size| *size <= MAX_EXPANDED_BYTES)
            .ok_or_else(|| io::Error::other("tool payload too large"))?;
        let dest = root.join(name.as_ref());
        fs::create_dir_all(
            dest.parent()
                .ok_or_else(|| io::Error::other("invalid tool path"))?,
        )?;
        let mut file = fs::File::create_new(dest)?;
        if io::copy(&mut member.take(len + 1), &mut file)? != len {
            return Err(io::Error::other("invalid member length"));
        }
    }
    Ok(total)
}

#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;

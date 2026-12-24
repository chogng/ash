//! Product-bound capability downloads using the package store's publication and selection.

use crate::PackageIdentity;
use crate::PackageStore;
use ash_http_client::HttpClient;
use ash_http_client::HttpClientConfig;
use ash_http_client::HttpClientError;
use ash_http_client::HttpMethod;
use ash_http_client::HttpRequest;
use ash_http_client::HttpResponse;
use ash_http_client::OutboundNetworkPolicy;
use ash_http_client::OutboundNetworkSnapshot;
use ash_http_client::RedirectPolicy;
use ash_http_client::ResponseBodyLimit;
use ash_http_client::TransportTimeouts;
use ash_product_update::PackageFormat;
use ash_product_update::VerifiedPackage;
use fs2::FileExt;
use serde::Deserialize;
use serde::Serialize;
use std::io::Read;
use std::num::NonZeroU8;
use std::num::NonZeroUsize;
use std::path::Path;
use std::path::PathBuf;

const MAX_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;

/// Apply the archive size and redirect limits before buffering a capability download.
pub fn capability_download_network(
    policy: OutboundNetworkPolicy,
    timeouts: TransportTimeouts,
) -> Result<OutboundNetworkSnapshot, HttpClientError> {
    let config = HttpClientConfig::default()
        .with_response_body_limit(ResponseBodyLimit::new(
            NonZeroUsize::new(MAX_ARCHIVE_BYTES as usize).unwrap(),
        )?)
        .with_redirect_policy(RedirectPolicy::Follow {
            max_hops: NonZeroU8::new(5).unwrap(),
        })
        .with_timeouts(timeouts);
    OutboundNetworkSnapshot::with_policy(config, policy)
}

/// Upstream single-executable archive format. Archive paths only select input bytes.
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ExecutableArchive {
    Gzip,
    TarGz,
    Zip,
}

/// An exact upstream release pinned by the product, never supplied by an untrusted server.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutableRelease {
    pub version: String,
    pub target: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub format: ExecutableArchive,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_entry: Option<String>,
}

/// The lease must outlive all child processes using this immutable executable.
pub struct InstalledExecutable {
    /// Exact leased distribution, including the interpreter's standard library.
    pub package_root: PathBuf,
    pub path: PathBuf,
    pub lease: crate::PackageLease,
}

/// Installs a pinned upstream executable through the capability store. Failed downloads do not
/// change selection; concurrent processes share the lock and reuse the validated generation.
/// A damaged cache is restored from the pinned release once the generation is no longer leased.
pub async fn install_executable(
    home: &Path,
    kind: &str,
    binary: &str,
    release: &ExecutableRelease,
    download: impl AsyncFnOnce(&HttpRequest) -> Result<HttpResponse, CapabilityInstallError>,
) -> Result<InstalledExecutable, CapabilityInstallError> {
    let valid_name = |name: &str| {
        !name.is_empty()
            && name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    let url = url::Url::parse(&release.url).map_err(|_| CapabilityInstallError::Invalid)?;
    if !valid_name(kind)
        || !valid_name(binary)
        || url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || release.size == 0
        || release.size > MAX_ARCHIVE_BYTES
        || release.sha256.len() != 64
        || (matches!(release.format, ExecutableArchive::Gzip) && release.archive_entry.is_some())
        || release.archive_entry.as_ref().is_some_and(|entry| {
            entry.is_empty()
                || entry.len() > 512
                || entry.contains(['\\', ':', '\0'])
                || entry.split('/').any(|part| matches!(part, "" | "." | ".."))
        })
        || !release
            .sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(CapabilityInstallError::Invalid);
    }
    validate_capability_target(&release.target)?;
    let root = home.join("capabilities").join(kind);
    let store = PackageStore::open(&root).map_err(|_| CapabilityInstallError::Unavailable)?;
    let lock_root = root.clone();
    let _lock = tokio::task::spawn_blocking(move || install_lock(&lock_root))
        .await
        .map_err(|_| CapabilityInstallError::Unavailable)??;
    let binding = serde_json::to_value(release).map_err(|_| CapabilityInstallError::Invalid)?;
    let name = format!("{binary}{}", std::env::consts::EXE_SUFFIX);
    let installed = |root: PathBuf| -> Result<InstalledExecutable, CapabilityInstallError> {
        let lease =
            crate::PackageLease::acquire(&root).map_err(|_| CapabilityInstallError::Unavailable)?;
        let path = root
            .join("bin")
            .join(&name)
            .canonicalize()
            .map_err(|_| CapabilityInstallError::Invalid)?;
        let package_root = root
            .canonicalize()
            .map_err(|_| CapabilityInstallError::Invalid)?;
        if !path.starts_with(&package_root) {
            return Err(CapabilityInstallError::Invalid);
        }
        Ok(InstalledExecutable {
            package_root,
            path,
            lease,
        })
    };
    let selected = match store.current() {
        Ok(selected) => selected,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(CapabilityInstallError::Unavailable),
    };
    if let Some(selected) = selected
        && selected.installation.as_ref() == Some(&binding)
        && validate_capability_package(&selected.package_root, kind).is_ok()
    {
        return installed(selected.package_root);
    }
    let request = HttpRequest::new(HttpMethod::Get, &release.url, Vec::new(), Vec::new())
        .map_err(|_| CapabilityInstallError::Invalid)?;
    let response = download(&request).await?;
    if response.status() != 200 || response.body().len() as u64 != release.size {
        return Err(CapabilityInstallError::Connection);
    }
    use sha2::Digest;
    if format!("{:x}", sha2::Sha256::digest(response.body())) != release.sha256 {
        return Err(CapabilityInstallError::Invalid);
    }
    let temporary = tempfile::Builder::new()
        .prefix("capability-install-")
        .tempdir_in(&root)
        .map_err(|_| CapabilityInstallError::Unavailable)?;
    let staging = temporary.path().join("package");
    std::fs::create_dir_all(staging.join("bin"))
        .map_err(|_| CapabilityInstallError::Unavailable)?;
    let executable = staging.join("bin").join(&name);
    let mut output =
        std::fs::File::create(&executable).map_err(|_| CapabilityInstallError::Unavailable)?;
    let entry_name = release.archive_entry.as_deref().unwrap_or(&name);
    match release.format {
        ExecutableArchive::Gzip => {
            copy_executable(flate2::read::GzDecoder::new(response.body()), &mut output)?;
        }
        ExecutableArchive::TarGz => {
            // Limit the whole decoded stream, including entries skipped before the executable.
            let decoder = flate2::read::GzDecoder::new(response.body());
            let mut archive = tar::Archive::new(decoder.take(MAX_ARCHIVE_BYTES + 1024 * 1024));
            let entries = archive
                .entries()
                .map_err(|_| CapabilityInstallError::Invalid)?
                .raw(true);
            let mut found = false;
            for entry in entries {
                let entry = entry.map_err(|_| CapabilityInstallError::Invalid)?;
                if entry.path_bytes().as_ref() != entry_name.as_bytes() {
                    continue;
                }
                if found
                    || !entry.header().entry_type().is_file()
                    || entry.size() > MAX_ARCHIVE_BYTES
                {
                    return Err(CapabilityInstallError::Invalid);
                }
                let expected = entry.size();
                if copy_executable(entry, &mut output)? != expected {
                    return Err(CapabilityInstallError::Invalid);
                }
                found = true;
            }
            if !found {
                return Err(CapabilityInstallError::Invalid);
            }
        }
        ExecutableArchive::Zip => {
            let mut zip = zip::ZipArchive::new(std::io::Cursor::new(response.body()))
                .map_err(|_| CapabilityInstallError::Invalid)?;
            let mut entry = zip
                .by_name(entry_name)
                .map_err(|_| CapabilityInstallError::Invalid)?;
            if entry.is_dir() || entry.is_symlink() || entry.size() > MAX_ARCHIVE_BYTES {
                return Err(CapabilityInstallError::Invalid);
            }
            if copy_executable(&mut entry, &mut output)? != entry.size() {
                return Err(CapabilityInstallError::Invalid);
            }
        }
    }
    output
        .sync_all()
        .map_err(|_| CapabilityInstallError::Unavailable)?;
    drop(output);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o755))
            .map_err(|_| CapabilityInstallError::Unavailable)?;
    }
    crate::store::write_executable_metadata(
        &staging,
        kind,
        &release.version,
        &release.target,
        &release.sha256,
    )
    .map_err(|_| CapabilityInstallError::Invalid)?;
    let selected = store
        .publish_executable_installation(&staging, binding)
        .map_err(|_| CapabilityInstallError::Unavailable)?;
    installed(selected.package_root)
}

fn copy_executable(
    reader: impl Read,
    output: &mut std::fs::File,
) -> Result<u64, CapabilityInstallError> {
    let size = std::io::copy(&mut reader.take(MAX_ARCHIVE_BYTES + 1), output)
        .map_err(|_| CapabilityInstallError::Invalid)?;
    if size == 0 || size > MAX_ARCHIVE_BYTES {
        return Err(CapabilityInstallError::Invalid);
    }
    Ok(size)
}

pub(super) fn open_install_lock(root: &Path) -> Result<std::fs::File, CapabilityInstallError> {
    std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("install.lock"))
        .map_err(|_| CapabilityInstallError::Unavailable)
}

pub(super) fn install_lock(root: &Path) -> Result<std::fs::File, CapabilityInstallError> {
    let lock = open_install_lock(root)?;
    lock.lock_exclusive()
        .map_err(|_| CapabilityInstallError::Unavailable)?;
    Ok(lock)
}

#[derive(Debug, thiserror::Error)]
pub enum CapabilityInstallError {
    #[error("capability package is unavailable")]
    Unavailable,
    #[error("invalid capability package or release")]
    Invalid,
    #[error("capability download failed")]
    Connection,
}

/// Product release binding or an explicitly selected offline package directory.
pub enum CapabilitySource<'a> {
    ProductBound,
    Directory(&'a Path),
}

/// Installs an exact capability generation on explicit request, without activating it.
/// The kind selects both the product-bound descriptor and the profile's existing store.
/// Failed updates leave the previous selection intact; concurrent callers share one download.
pub async fn install_capability(
    home: &Path,
    kind: &str,
    source: CapabilitySource<'_>,
    http: &dyn HttpClient,
) -> Result<PathBuf, CapabilityInstallError> {
    let release = capability_release(kind, source)?;
    install(home, release.as_ref(), http, kind).await
}

/// Resolves product metadata without transferring authority to the network client.
fn capability_release(
    kind: &str,
    source: CapabilitySource<'_>,
) -> Result<Option<Release>, CapabilityInstallError> {
    if kind.is_empty()
        || !kind
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    {
        return Err(CapabilityInstallError::Invalid);
    }
    let release = match source {
        CapabilitySource::Directory(path) => {
            if !path.is_absolute() {
                return Err(CapabilityInstallError::Unavailable);
            }
            let identity = validate_capability_package(path, kind)?;
            Some(Release {
                schema_version: 1,
                target: identity.target,
                build_id: identity.build_id,
                source: Source::Directory {
                    path: path.to_owned(),
                },
            })
        }
        CapabilitySource::ProductBound => {
            let context = ash_install_context::InstallContext::current();
            context
                .bundled_resource(&format!("capabilities/{kind}.json"))
                .map(|path| {
                    // Immutable product metadata binds the exact downloadable executable bytes.
                    let layout = context
                        .package_layout()
                        .ok_or(CapabilityInstallError::Unavailable)?;
                    crate::validate_package_identity(layout.package_directory())
                        .map_err(|_| CapabilityInstallError::Invalid)?;
                    read_release(&path)
                })
                .transpose()?
        }
    };
    Ok(release)
}

/// Resolves an executable from an offline capability, the bundled product, or its
/// bound on-demand download. Callers own profile/network selection and executable overrides.
pub async fn resolve_capability_executable(
    home: &Path,
    kind: &str,
    binary: &str,
    source: CapabilitySource<'_>,
    http: &dyn HttpClient,
) -> Result<PathBuf, CapabilityInstallError> {
    if binary.is_empty()
        || !binary
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err(CapabilityInstallError::Invalid);
    }
    let name = format!("{binary}{}", std::env::consts::EXE_SUFFIX);
    let root = match source {
        CapabilitySource::Directory(path) => {
            if !path.is_absolute() {
                return Err(CapabilityInstallError::Unavailable);
            }
            validate_capability_package(path, kind)?;
            path.to_owned()
        }
        CapabilitySource::ProductBound => {
            let context = ash_install_context::InstallContext::current();
            if let Some(layout) = context.package_layout()
                && layout.binary_directory().join(&name).is_file()
            {
                layout.package_directory().to_owned()
            } else {
                install_capability(home, kind, CapabilitySource::ProductBound, http).await?
            }
        }
    };
    let path = root
        .join("bin")
        .join(name)
        .canonicalize()
        .map_err(|_| CapabilityInstallError::Unavailable)?;
    if !path.starts_with(
        root.canonicalize()
            .map_err(|_| CapabilityInstallError::Unavailable)?,
    ) {
        return Err(CapabilityInstallError::Invalid);
    }
    Ok(path)
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Release {
    schema_version: u32,
    target: String,
    build_id: String,
    source: Source,
}

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Source {
    Directory {
        path: PathBuf,
    },
    Archive {
        url: String,
        sha256: String,
        size: u64,
    },
}

fn read_release(path: &Path) -> Result<Release, CapabilityInstallError> {
    if std::fs::metadata(path)
        .map_err(|_| CapabilityInstallError::Unavailable)?
        .len()
        > 64 * 1024
    {
        return Err(CapabilityInstallError::Invalid);
    }
    let release: Release = serde_json::from_slice(
        &std::fs::read(path).map_err(|_| CapabilityInstallError::Unavailable)?,
    )
    .map_err(|_| CapabilityInstallError::Invalid)?;
    if release.schema_version != 1 || release.build_id.is_empty() || release.target.is_empty() {
        return Err(CapabilityInstallError::Invalid);
    }
    Ok(release)
}

async fn install(
    home: &Path,
    release: Option<&Release>,
    http: &dyn HttpClient,
    kind: &str,
) -> Result<PathBuf, CapabilityInstallError> {
    let home = home.to_owned();
    let kind = kind.to_owned();
    let release = release.cloned();
    let acquisition = tokio::task::spawn_blocking(move || {
        CapabilityAcquisition::prepare(&home, release.as_ref(), &kind)
    })
    .await
    .map_err(|_| CapabilityInstallError::Unavailable)??;
    match acquisition {
        CapabilityAcquisition::Ready(path) => Ok(path),
        CapabilityAcquisition::Download(download) => {
            let response = http
                .execute(download.request())
                .await
                .map_err(|_| CapabilityInstallError::Connection)?;
            tokio::task::spawn_blocking(move || download.publish(response))
                .await
                .map_err(|_| CapabilityInstallError::Unavailable)?
        }
    }
}

/// A locked acquisition separates package selection and verification from HTTP transport.
pub enum CapabilityAcquisition {
    Ready(PathBuf),
    Download(Box<CapabilityDownload>),
}

impl CapabilityAcquisition {
    /// Called by native extension loaders. The returned download owns the cross-process lock.
    pub fn product(home: &Path, kind: &str) -> Result<Self, CapabilityInstallError> {
        let release = capability_release(kind, CapabilitySource::ProductBound)?;
        Self::prepare(home, release.as_ref(), kind)
    }

    fn prepare(
        home: &Path,
        release: Option<&Release>,
        kind: &str,
    ) -> Result<Self, CapabilityInstallError> {
        let root = home.join("capabilities").join(kind);
        let store = PackageStore::open(&root).map_err(|_| CapabilityInstallError::Unavailable)?;
        // Serialize the download as well as publication across windows and processes. A failed
        // attempt leaves the previous selected generation intact and temporary bytes are removed.
        let lock = install_lock(&root)?;
        if let Some(selected) = store
            .current()
            .map_err(|_| CapabilityInstallError::Unavailable)?
        {
            let identity = validate_capability_package(&selected.package_root, kind)?;
            if release.is_none_or(|release| {
                release.build_id == identity.build_id && release.target == identity.target
            }) {
                return selected
                    .package_root
                    .canonicalize()
                    .map(Self::Ready)
                    .map_err(|_| CapabilityInstallError::Unavailable);
            }
        }
        let release = release.ok_or(CapabilityInstallError::Unavailable)?;

        let publication = CapabilityPublication {
            _lock: lock,
            store,
            temporary: tempfile::Builder::new()
                .prefix("capability-install-")
                .tempdir_in(&root)
                .map_err(|_| CapabilityInstallError::Unavailable)?,
            kind: kind.to_owned(),
            target: release.target.clone(),
            build_id: release.build_id.clone(),
        };
        match &release.source {
            Source::Directory { path } => {
                copy_package(path, &publication.staging(), kind)?;
                publication.publish().map(Self::Ready)
            }
            Source::Archive { url, sha256, size } => {
                let parsed = url::Url::parse(url).map_err(|_| CapabilityInstallError::Invalid)?;
                if parsed.scheme() != "https"
                    || parsed.host_str().is_none()
                    || !parsed.username().is_empty()
                    || parsed.password().is_some()
                    || parsed.fragment().is_some()
                    || parsed.query().is_some()
                    || *size == 0
                    || *size > MAX_ARCHIVE_BYTES
                {
                    return Err(CapabilityInstallError::Invalid);
                }
                if sha256.len() != 64
                    || !sha256
                        .bytes()
                        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                {
                    return Err(CapabilityInstallError::Invalid);
                }
                let mut digest = [0; 32];
                for (index, value) in digest.iter_mut().enumerate() {
                    *value = u8::from_str_radix(&sha256[index * 2..index * 2 + 2], 16)
                        .map_err(|_| CapabilityInstallError::Invalid)?;
                }
                let request = HttpRequest::new(HttpMethod::Get, url, Vec::new(), Vec::new())
                    .map_err(|_| CapabilityInstallError::Invalid)?;
                Ok(Self::Download(Box::new(CapabilityDownload {
                    publication,
                    request,
                    package: VerifiedPackage {
                        url: url.clone(),
                        file_name: "capability.tar.gz".into(),
                        format: PackageFormat::TarGz,
                        size: *size,
                        sha256: digest,
                    },
                })))
            }
        }
    }
}

/// Only bytes matching the product-bound request may be published.
pub struct CapabilityDownload {
    publication: CapabilityPublication,
    request: HttpRequest,
    package: VerifiedPackage,
}
impl CapabilityDownload {
    pub fn request(&self) -> &HttpRequest {
        &self.request
    }
    pub fn publish(self, response: HttpResponse) -> Result<PathBuf, CapabilityInstallError> {
        if response.status() != 200 || response.body().len() as u64 != self.package.size {
            return Err(CapabilityInstallError::Connection);
        }
        let archive = ash_product_update::stage_verified_package_with_reader(
            &self.package,
            self.publication.temporary.path(),
            response.body(),
        )
        .map_err(|_| CapabilityInstallError::Invalid)?;
        let staging = self.publication.staging();
        std::fs::create_dir(&staging).map_err(|_| CapabilityInstallError::Unavailable)?;
        ash_product_update::extract_package(&archive, PackageFormat::TarGz, &staging)
            .map_err(|_| CapabilityInstallError::Invalid)?;
        self.publication.publish()
    }
}

struct CapabilityPublication {
    store: PackageStore,
    temporary: tempfile::TempDir,
    kind: String,
    target: String,
    build_id: String,
    _lock: std::fs::File,
}
impl CapabilityPublication {
    fn staging(&self) -> PathBuf {
        self.temporary.path().join("package")
    }
    fn publish(self) -> Result<PathBuf, CapabilityInstallError> {
        let staging = self.staging();
        let identity = validate_capability_package(&staging, &self.kind)?;
        if identity.target != self.target || identity.build_id != self.build_id {
            return Err(CapabilityInstallError::Invalid);
        }
        let published = self
            .store
            .publish(&staging)
            .map_err(|_| CapabilityInstallError::Unavailable)?;
        published
            .package_root
            .canonicalize()
            .map_err(|_| CapabilityInstallError::Unavailable)
    }
}

/// Validates a package identity, capability kind and compatibility with this host.
pub fn validate_capability_package(
    path: &Path,
    kind: &str,
) -> Result<PackageIdentity, CapabilityInstallError> {
    let identity =
        crate::validate_package_identity(path).map_err(|_| CapabilityInstallError::Invalid)?;
    if identity.runtime_kind != kind {
        return Err(CapabilityInstallError::Invalid);
    }
    validate_capability_target(&identity.target)?;
    Ok(identity)
}

fn validate_capability_target(target: &str) -> Result<(), CapabilityInstallError> {
    let expected_arch = match std::env::consts::ARCH {
        "aarch64" => "aarch64",
        "x86_64" => "x86_64",
        _ => return Err(CapabilityInstallError::Unavailable),
    };
    let expected_os = match std::env::consts::OS {
        "macos" => "apple-darwin",
        "linux" => "unknown-linux",
        "windows" => "pc-windows",
        _ => return Err(CapabilityInstallError::Unavailable),
    };
    if !target.starts_with(&format!("{expected_arch}-{expected_os}")) {
        return Err(CapabilityInstallError::Invalid);
    }
    Ok(())
}

fn copy_package(
    source: &Path,
    destination: &Path,
    kind: &str,
) -> Result<(), CapabilityInstallError> {
    if !source.is_absolute() {
        return Err(CapabilityInstallError::Invalid);
    }
    validate_capability_package(source, kind)?;
    fn copy(source: &Path, destination: &Path) -> std::io::Result<()> {
        std::fs::create_dir(destination)?;
        for entry in std::fs::read_dir(source)? {
            let entry = entry?;
            if entry.file_name() == ".lease" {
                continue;
            }
            let kind = entry.file_type()?;
            let output = destination.join(entry.file_name());
            if kind.is_dir() {
                copy(&entry.path(), &output)?;
            } else if kind.is_file() {
                std::fs::copy(entry.path(), output)?;
            } else {
                return Err(std::io::Error::other("invalid capability package entry"));
            }
        }
        Ok(())
    }
    copy(source, destination).map_err(|_| CapabilityInstallError::Unavailable)
}

#[cfg(test)]
#[path = "installation_tests.rs"]
mod tests;

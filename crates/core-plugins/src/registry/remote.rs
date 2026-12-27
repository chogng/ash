use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::path::PathBuf;
use std::time::Duration;
use std::time::Instant;

use crate::PackageRef;
use ash_http_client::CertificateBundle;
use ash_http_client::HttpClientConfig;
use ash_http_client::TlsPolicy;
use ash_plugin_archive_verification::ArchiveVerificationFailure;
use ash_plugin_archive_verification::RemotePluginArchiveDownload;
use ash_plugin_archive_verification::SigningKeyAccess;
use ash_plugin_archive_verification::SigningKeyCache;
use semver::Version;
use serde::Deserialize;
use tempfile::TempDir;
use tough::ExpirationEnforcement;
use tough::IntoVec;
use tough::Limits;
use tough::Repository;
use tough::RepositoryLoader;
use tough::TargetName;
use tough::schema::Targets;
use url::Url;

use crate::ExtensionsClientError;
use crate::registry::catalog::CatalogManifest;
use crate::registry::catalog::ExtensionsDownloadedPackage;
use crate::registry::catalog::PackageListing;
use crate::registry::catalog::Release;
use ash_plugin_materialization::MAX_ARCHIVE_BYTES;
use ash_plugin_materialization::PackageFileStats;

mod cache;
mod icon;
pub(super) use icon::valid_icon;
mod transport;

use cache::cache_repository;
use cache::open_cached_repository;
use cache::prepare_cache_root;
use cache::replace_directory;
use cache::stage_datastore;

const MAX_TRUSTED_ROOT_BYTES: usize = 1024 * 1024;
const MAX_REVOCATIONS_BYTES: usize = 4 * 1024 * 1024;
// Repository branding can change without changing the signed distribution wire format.
const PACKAGE_METADATA_KEY: &str = "marketplacePackage";
const CATALOG_METADATA_KEY: &str = "marketplaceCatalog";
const REVOCATIONS_TARGET: &str = "marketplace/revocations.json";
const DEFAULT_CATALOG_REFRESH_INTERVAL: Duration = Duration::from_secs(300);
const MIN_CATALOG_REFRESH_INTERVAL: Duration = Duration::from_secs(60);
const MAX_CATALOG_REFRESH_INTERVAL: Duration = Duration::from_secs(86_400);

/// Product-pinned deployment configuration for one remote Extensions source.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RemoteExtensionsConfig {
    metadata_base_url: Url,
    targets_base_url: Url,
    trusted_root: Vec<u8>,
    cache_root: PathBuf,
    allowed_publishers: BTreeSet<String>,
    verified_developers: BTreeMap<String, String>,
    product_runtime_publishers: BTreeSet<String>,
    catalog_refresh_interval: Duration,
    tls_root_certificates: Option<CertificateBundle>,
}

impl RemoteExtensionsConfig {
    /// Creates a production HTTPS Extensions source with an out-of-band trusted root.
    pub fn new(
        metadata_base_url: Url,
        targets_base_url: Url,
        trusted_root: Vec<u8>,
        cache_root: impl Into<PathBuf>,
    ) -> Result<Self, ExtensionsClientError> {
        if metadata_base_url.scheme() != "https"
            || targets_base_url.scheme() != "https"
            || !valid_base_url(&metadata_base_url)
            || !valid_base_url(&targets_base_url)
            || trusted_root.is_empty()
            || trusted_root.len() > MAX_TRUSTED_ROOT_BYTES
        {
            return Err(ExtensionsClientError::invalid_request(
                "Extensions remote source configuration is invalid",
            ));
        }
        Ok(Self {
            metadata_base_url,
            targets_base_url,
            trusted_root,
            cache_root: cache_root.into(),
            allowed_publishers: BTreeSet::new(),
            verified_developers: BTreeMap::new(),
            product_runtime_publishers: BTreeSet::new(),
            catalog_refresh_interval: DEFAULT_CATALOG_REFRESH_INTERVAL,
            tls_root_certificates: None,
        })
    }

    /// Opens a signed filesystem distribution for development and deterministic tests.
    pub fn from_directory(
        distribution_root: impl AsRef<Path>,
        trusted_root: Vec<u8>,
        cache_root: impl Into<PathBuf>,
    ) -> Result<Self, ExtensionsClientError> {
        let distribution_root = distribution_root
            .as_ref()
            .canonicalize()
            .map_err(|_| ExtensionsClientError::storage())?;
        if trusted_root.is_empty() || trusted_root.len() > MAX_TRUSTED_ROOT_BYTES {
            return Err(ExtensionsClientError::invalid_request(
                "Extensions trusted root is invalid",
            ));
        }
        Ok(Self {
            metadata_base_url: directory_url(&distribution_root.join("metadata"))?,
            targets_base_url: directory_url(&distribution_root.join("targets"))?,
            trusted_root,
            cache_root: cache_root.into(),
            allowed_publishers: BTreeSet::new(),
            verified_developers: BTreeMap::new(),
            product_runtime_publishers: BTreeSet::new(),
            catalog_refresh_interval: DEFAULT_CATALOG_REFRESH_INTERVAL,
            tls_root_certificates: None,
        })
    }

    /// Selects deployment-pinned DER trust anchors for this source, preserving TLS validation.
    pub fn with_tls_root_certificates(
        mut self,
        certificates: Vec<Vec<u8>>,
    ) -> Result<Self, ExtensionsClientError> {
        let bundle = CertificateBundle::from_der(certificates).map_err(|_| {
            ExtensionsClientError::invalid_request("Extensions TLS roots are invalid")
        })?;
        transport::HttpsTransport::new(
            HttpClientConfig::default().with_tls_policy(TlsPolicy::CustomOnly(bundle.clone())),
        )?;
        self.tls_root_certificates = Some(bundle);
        Ok(self)
    }

    /// Restricts a host-approved source to exact publisher namespaces.
    pub fn with_allowed_publishers(
        mut self,
        publishers: impl IntoIterator<Item = String>,
    ) -> Result<Self, ExtensionsClientError> {
        let publishers = publishers.into_iter().collect::<Vec<_>>();
        let unique = publishers.iter().cloned().collect::<BTreeSet<_>>();
        if unique.is_empty()
            || unique.len() != publishers.len()
            || unique
                .iter()
                .any(|publisher| !valid_identifier_segment(publisher))
        {
            return Err(ExtensionsClientError::invalid_request(
                "Extensions publisher policy is invalid",
            ));
        }
        self.allowed_publishers = unique;
        Ok(self)
    }

    /// Bind signed publisher roles from this pinned source to their developer names.
    /// Display verification grants no runtime permissions.
    pub fn with_verified_developers(
        mut self,
        names: BTreeMap<String, String>,
    ) -> Result<Self, ExtensionsClientError> {
        if names.iter().any(|(publisher, name)| {
            !valid_identifier_segment(publisher)
                || ash_plugin::validate_release_metadata(Some(name), None).is_err()
        }) {
            return Err(ExtensionsClientError::invalid_request(
                "invalid verified developer policy",
            ));
        }
        self.verified_developers = names;
        Ok(self)
    }

    pub(super) fn verifies_developer(&self, id: &str, name: &str) -> bool {
        id.split_once('/')
            .and_then(|(publisher, _)| self.verified_developers.get(publisher))
            .is_some_and(|expected| expected == name)
    }

    /// Selects publisher delegations trusted to ship product runtime code. This is a
    /// product deployment decision, independent of a package's self-declared source.
    pub fn with_product_runtime_publishers(
        mut self,
        publishers: impl IntoIterator<Item = String>,
    ) -> Result<Self, ExtensionsClientError> {
        let publishers = publishers.into_iter().collect::<Vec<_>>();
        let unique = publishers.iter().cloned().collect::<BTreeSet<_>>();
        if unique.is_empty()
            || unique.len() != publishers.len()
            || unique
                .iter()
                .any(|publisher| !valid_identifier_segment(publisher))
        {
            return Err(ExtensionsClientError::invalid_request(
                "invalid product runtime publisher policy",
            ));
        }
        self.product_runtime_publishers = unique;
        Ok(self)
    }

    pub(crate) fn product_runtime_authority(&self, package_name: &str) -> Option<String> {
        use sha2::Digest;
        use sha2::Sha256;
        let (publisher, _) = package_name.split_once('.')?;
        self.product_runtime_publishers
            .contains(publisher)
            .then(|| {
                // Pin the source's entire initial trust root and publisher namespace. A
                // different product source cannot inherit authority for cached artifacts.
                format!(
                    "sha256:{:x}:{publisher}",
                    Sha256::digest(&self.trusted_root)
                )
            })
    }

    /// Sets how long a verified catalog snapshot may be reused before refreshing.
    ///
    /// TUF expiry and rollback checks remain mandatory and are not weakened by this interval.
    pub fn with_catalog_refresh_interval(
        mut self,
        interval: Duration,
    ) -> Result<Self, ExtensionsClientError> {
        if !(MIN_CATALOG_REFRESH_INTERVAL..=MAX_CATALOG_REFRESH_INTERVAL).contains(&interval) {
            return Err(ExtensionsClientError::invalid_request(
                "Extensions catalog refresh interval is invalid",
            ));
        }
        self.catalog_refresh_interval = interval;
        Ok(self)
    }

    /// Returns the pinned TUF metadata endpoint used by this registry.
    pub fn metadata_base_url(&self) -> &Url {
        &self.metadata_base_url
    }

    /// Returns the pinned TUF target endpoint used by this registry.
    pub fn targets_base_url(&self) -> &Url {
        &self.targets_base_url
    }

    /// Returns the product-selected catalog refresh interval.
    pub fn catalog_refresh_interval(&self) -> Duration {
        self.catalog_refresh_interval
    }

    fn http_config(&self) -> HttpClientConfig {
        let config = HttpClientConfig::default();
        match &self.tls_root_certificates {
            Some(bundle) => config.with_tls_policy(TlsPolicy::CustomOnly(bundle.clone())),
            None => config,
        }
    }
}

#[derive(Clone)]
pub(crate) struct RemotePackageTarget {
    mcp_downloads: Option<Vec<Vec<DownloadArtifact>>>,
    icon: Option<IconTarget>,
    name: TargetName,
    package: PackageRef,
    pub(super) signed_length: u64,
    archive_sha256: [u8; 32],
    download: RemotePluginArchiveDownload,
    pub(super) stats: PackageFileStats,
}

#[derive(Clone)]
struct IconTarget {
    name: TargetName,
    digest: [u8; 32],
    length: u64,
}

const MAX_ICON_BYTES: usize = 64 * 1024;

impl IconTarget {
    fn matches(&self, bytes: &[u8]) -> bool {
        use sha2::Digest;
        bytes.len() as u64 == self.length
            && icon::valid_icon(bytes)
            && sha2::Sha256::digest(bytes)[..] == self.digest
    }

    fn cached(&self, path: &Path) -> Option<Vec<u8>> {
        let metadata = std::fs::symlink_metadata(path).ok()?;
        if !metadata.is_file() || metadata.len() != self.length {
            return None;
        }
        std::fs::read(path).ok().filter(|bytes| self.matches(bytes))
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DownloadArtifact {
    target: String,
    sha256: String,
    size_bytes: Option<u64>,
}

impl RemotePackageTarget {
    pub(super) fn download_size(&self, cached: &dyn Fn(&str) -> bool) -> Option<u64> {
        let platform = crate::mcp_runtime::target();
        let mut missing = self.signed_length;
        let mut seen = BTreeSet::new();
        for choices in self.mcp_downloads.as_ref()? {
            let file = choices
                .iter()
                .find(|a| a.target == "any" || a.target == platform)?;
            if !crate::mcp_runtime::archive_digest(&file.sha256) {
                return None;
            }
            if seen.insert(&file.sha256) && !cached(&file.sha256) {
                let bytes = file.size_bytes?;
                if !(1..=crate::mcp_runtime::MAX_ARCHIVE as u64).contains(&bytes) {
                    return None;
                }
                missing = missing.checked_add(bytes)?;
            }
        }
        Some(missing)
    }

    // Detached artwork may change independently of the selected archive.
    fn same_bundle(&self, other: &Self) -> bool {
        self.package == other.package
            && self.name == other.name
            && self.signed_length == other.signed_length
            && self.archive_sha256 == other.archive_sha256
            && self.download.same_signing(&other.download)
            && self.stats == other.stats
    }

    pub(super) fn has_icon(&self) -> bool {
        self.icon.is_some()
    }

    pub(super) fn icon(
        &self,
        config: &RemoteExtensionsConfig,
        local: impl FnOnce() -> Option<Vec<u8>>,
    ) -> Result<Option<Vec<u8>>, ExtensionsClientError> {
        use std::io::Write;
        let Some(icon) = &self.icon else {
            return Ok(None);
        };
        if let Some(bytes) = local().filter(|bytes| icon.matches(bytes)) {
            return Ok(Some(bytes));
        }
        let hash = icon
            .digest
            .iter()
            .fold(String::with_capacity(64), |mut hash, byte| {
                use std::fmt::Write;
                let _ = write!(hash, "{byte:02x}");
                hash
            });
        let path = config.cache_root.join(format!("icon-{hash}.svg"));
        if let Some(bytes) = icon.cached(&path) {
            return Ok(Some(bytes));
        }
        let bytes = run_remote(async {
            // Re-verify the cached snapshot locally. A cold list should fetch only the
            // missing images, without downloading every TUF role again for every row.
            let (repository, _stage) = cache::open_icon_repository(config).await?;
            let releases = collect_releases(&repository, &config.allowed_publishers).await?;
            if !releases.iter().any(|release| {
                release.target.package == self.package
                    && release.target.icon.as_ref().is_some_and(|current| {
                        current.digest == icon.digest && current.length == icon.length
                    })
            }) {
                return Err(ExtensionsClientError::package_untrusted());
            }
            read_target(&repository, &icon.name, icon.length, MAX_ICON_BYTES).await
        })?;
        if !icon.matches(&bytes) {
            return Err(ExtensionsClientError::package_untrusted());
        }
        // A read-only cache must not prevent rendering a verified image.
        if let Ok(mut file) = tempfile::NamedTempFile::new_in(&config.cache_root)
            && file.write_all(&bytes).is_ok()
        {
            let _ = file.persist(path);
        }
        Ok(Some(bytes))
    }

    pub(crate) fn package(&self) -> &PackageRef {
        &self.package
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum CatalogRead {
    PreferCache,
    Refresh,
}

/// The trust configuration and signing keys live for the lifetime of one
/// registry client, independently of its replaceable catalog snapshots.
pub(super) struct RemoteSource {
    config: RemoteExtensionsConfig,
    signing_keys: SigningKeyCache,
}

impl RemoteSource {
    pub(super) fn new(config: RemoteExtensionsConfig) -> Self {
        Self {
            signing_keys: SigningKeyCache::new(config.http_config()),
            config,
        }
    }

    pub(super) fn config(&self) -> &RemoteExtensionsConfig {
        &self.config
    }

    pub(super) fn releases(
        &self,
        mode: CatalogRead,
    ) -> Result<(Vec<Release>, Instant), ExtensionsClientError> {
        prepare_cache_root(&self.config.cache_root)?;
        if mode == CatalogRead::PreferCache
            && let Some(ttl) = cache::remaining_freshness(&self.config)
        {
            let expires = Instant::now() + ttl;
            // Corrupt, expired or otherwise unusable disk metadata is a cache miss.
            if let Ok(releases) = run_remote(async {
                let repository = open_cached_repository(&self.config).await?;
                collect_releases(&repository, &self.config.allowed_publishers).await
            }) {
                return Ok((releases, expires));
            }
        }
        let releases = run_remote(self.releases_async())?;
        Ok((
            releases,
            Instant::now() + self.config.catalog_refresh_interval,
        ))
    }

    pub(super) fn materialize(
        &self,
        expected: &RemotePackageTarget,
    ) -> Result<ExtensionsDownloadedPackage, ExtensionsClientError> {
        run_remote(self.materialize_async(expected))
    }

    async fn releases_async(&self) -> Result<Vec<Release>, ExtensionsClientError> {
        let loaded = self.load().await?;
        let releases =
            collect_releases(&loaded.repository, &self.config.allowed_publishers).await?;
        if let Some(datastore) = loaded.datastore {
            cache_repository(&self.config, &loaded.repository, &[]).await?;
            replace_directory(datastore, &self.config.cache_root.join("tuf"))?;
        }
        Ok(releases)
    }

    async fn materialize_async(
        &self,
        expected: &RemotePackageTarget,
    ) -> Result<ExtensionsDownloadedPackage, ExtensionsClientError> {
        let loaded = self.load().await?;
        let releases =
            collect_releases(&loaded.repository, &self.config.allowed_publishers).await?;
        // The catalog may have changed between discovery and download. Pin the
        // archive too and derive the installation metadata from the refreshed release.
        let release = releases
            .iter()
            .find(|release| release.target.same_bundle(expected))
            .ok_or_else(ExtensionsClientError::package_untrusted)?;
        let exact = &release.target;
        let bytes = read_target(
            &loaded.repository,
            &exact.name,
            exact.signed_length,
            MAX_ARCHIVE_BYTES as usize,
        )
        .await?;
        // The TUF target determines the bytes. Only the configured metadata
        // service may publish keys, and public registries receive no account headers.
        let (bytes, _) = exact
            .download
            .verify(
                bytes,
                "marketplace",
                &self.config.metadata_base_url,
                &self.signing_keys,
                |_| async { Ok(SigningKeyAccess::Public) },
            )
            .await
            .map_err(|failure| {
                if failure == ArchiveVerificationFailure::SigningKeysUnavailable {
                    ExtensionsClientError::unavailable()
                } else {
                    ExtensionsClientError::package_untrusted()
                }
            })?;
        let downloaded =
            ExtensionsDownloadedPackage::unpack(release, &bytes, &self.config.cache_root)?;
        if let Some(datastore) = loaded.datastore {
            cache_repository(
                &self.config,
                &loaded.repository,
                std::slice::from_ref(&exact.name),
            )
            .await?;
            replace_directory(datastore, &self.config.cache_root.join("tuf"))?;
        }
        Ok(downloaded)
    }

    async fn load(&self) -> Result<LoadedRepository, ExtensionsClientError> {
        let datastore_root = self.config.cache_root.join("tuf");
        let datastore = stage_datastore(&self.config.cache_root, &datastore_root)?;
        let loader = RepositoryLoader::new(
            &self.config.trusted_root,
            self.config.metadata_base_url.clone(),
            self.config.targets_base_url.clone(),
        )
        .datastore(datastore.path())
        .limits(Limits::default())
        .expiration_enforcement(ExpirationEnforcement::Safe);
        // Development distributions stay local; all online metadata and target reads use the
        // same proxy, certificate, timeout and redirect policies as other Ash HTTP consumers.
        let loader = if self.config.metadata_base_url.scheme() == "file" {
            loader.transport(transport::LocalTransport {
                metadata: self.config.metadata_base_url.clone(),
                targets: self.config.targets_base_url.clone(),
            })
        } else {
            loader.transport(transport::HttpsTransport::new(self.config.http_config())?)
        };
        let online = loader.load().await;
        match online {
            Ok(repository) => Ok(LoadedRepository {
                repository,
                datastore: Some(datastore),
            }),
            Err(tough::error::Error::Transport { .. }) => Ok(LoadedRepository {
                repository: open_cached_repository(&self.config).await?,
                datastore: None,
            }),
            Err(_) => Err(ExtensionsClientError::package_untrusted()),
        }
    }
}

struct LoadedRepository {
    repository: Repository,
    datastore: Option<TempDir>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PackageTargetMetadata {
    schema_version: u32,
    id: String,
    version: Version,
    package_digest: String,
}

// Optional copy belongs to the same signed target as the package. Ignore invalid
// translations without making an otherwise valid release unavailable.
fn package_listing(value: &serde_json::Value) -> Option<PackageListing> {
    let listing = PackageListing::deserialize(value).ok()?;
    ash_plugin::validate_release_metadata(
        listing.developer.as_deref(),
        listing.updated_at.as_deref(),
    )
    .ok()?;
    if listing.description.len() > 32
        || !listing.description.contains_key("en")
        || !listing.description.keys().eq(listing.overview.keys())
    {
        return None;
    }
    for (locale, description) in &listing.description {
        let overview = &listing.overview[locale];
        if locale.is_empty()
            || locale.len() > 35
            || !locale
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
            || description.trim().is_empty()
            || description.contains(['\r', '\n'])
            || description.chars().count() > 120
            || overview.trim().is_empty()
            || overview.trim() == description.trim()
            || overview.len() > 4096
        {
            return None;
        }
    }
    Some(listing)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CatalogTargetMetadata {
    schema_version: u32,
    manifest: CatalogManifest,
    #[serde(default)]
    consumer_metadata: BTreeMap<String, serde_json::Value>,
    package_file_count: u64,
    package_size_bytes: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevocationDocument {
    schema_version: u32,
    #[serde(default)]
    revoked: Vec<RevokedPackage>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevokedPackage {
    id: String,
    version: Version,
    digest: String,
}

async fn collect_releases(
    repository: &Repository,
    allowed_publishers: &BTreeSet<String>,
) -> Result<Vec<Release>, ExtensionsClientError> {
    let revoked = read_revocations(repository).await?;
    let mut releases = BTreeMap::new();
    let mut publishers = BTreeSet::new();
    collect_delegated_targets(
        &repository.targets().signed,
        &mut releases,
        &mut publishers,
        &revoked,
    )?;
    if !allowed_publishers.is_empty()
        && publishers
            .iter()
            .any(|publisher| !allowed_publishers.contains(publisher))
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    Ok(releases.into_values().collect())
}

fn collect_delegated_targets(
    targets: &Targets,
    releases: &mut BTreeMap<(String, Version), Release>,
    publishers: &mut BTreeSet<String>,
    revoked: &BTreeSet<(String, Version, String)>,
) -> Result<(), ExtensionsClientError> {
    let Some(delegations) = &targets.delegations else {
        return Ok(());
    };
    for role in &delegations.roles {
        let Some(signed) = role.targets.as_ref() else {
            continue;
        };
        for (name, target) in &signed.signed.targets {
            let Some(package_value) = target.custom.get(PACKAGE_METADATA_KEY).cloned() else {
                continue;
            };
            let catalog_value = target
                .custom
                .get(CATALOG_METADATA_KEY)
                .cloned()
                .ok_or_else(ExtensionsClientError::package_untrusted)?;
            let package: PackageTargetMetadata = serde_json::from_value(package_value)
                .map_err(|_| ExtensionsClientError::package_untrusted())?;
            let mut catalog: CatalogTargetMetadata = serde_json::from_value(catalog_value)
                .map_err(|_| ExtensionsClientError::package_untrusted())?;
            let publisher = package_publisher(&package.id)?;
            if package.schema_version != 1
                || catalog.schema_version != 1
                || role.name != format!("publishers/{publisher}")
                || name.raw() != format!("packages/{}/{}.zip", package.id, package.version)
                || catalog.manifest.id != package.id
                || catalog.manifest.version != package.version
                || !valid_digest(&package.package_digest)
                || target.length > MAX_ARCHIVE_BYTES
            {
                return Err(ExtensionsClientError::package_untrusted());
            }
            let stats = PackageFileStats::for_archive(
                catalog.package_file_count,
                catalog.package_size_bytes,
            )?;
            if let Some(cli) = target.custom.get("marketplaceCli") {
                crate::registry::catalog::apply_cli_metadata(&mut catalog.manifest, cli)?;
            }
            crate::registry::catalog::validate_manifest(&catalog.manifest)
                .map_err(|_| ExtensionsClientError::package_untrusted())?;
            if let Some(previews) = target.custom.get("marketplaceMcpPreviews") {
                crate::registry::catalog::apply_mcp_previews(&mut catalog.manifest, previews);
            }
            if let Some(requests) = target.custom.get("marketplaceMcpPermissions") {
                crate::registry::catalog::apply_mcp_permissions(&mut catalog.manifest, requests)?;
            }
            let _ = catalog.consumer_metadata;
            publishers.insert(publisher.to_owned());
            if revoked.contains(&(
                package.id.clone(),
                package.version.clone(),
                package.package_digest.clone(),
            )) {
                continue;
            }
            let package_ref = PackageRef {
                id: package.id.clone(),
                version: package.version.to_string(),
                digest: package.package_digest,
            };
            // Only the same publisher role may supply the detached image. Missing artwork
            // leaves the package usable and the UI keeps its default glyph.
            let icon = catalog.manifest.icon.as_ref().and_then(|_| {
                let name = TargetName::new(format!(
                    "packages/{}/{}/icon.svg",
                    package.id, package.version
                ))
                .ok()?;
                let target = signed.signed.targets.get(&name)?;
                if !(1..=MAX_ICON_BYTES as u64).contains(&target.length) {
                    return None;
                }
                Some(IconTarget {
                    name,
                    length: target.length,
                    digest: target.hashes.sha256.as_ref().try_into().ok()?,
                })
            });
            let release = Release {
                // Unlisted packages are still addressable by their exact installed identity.
                unlisted: target
                    .custom
                    .get("marketplaceUnlisted")
                    .is_some_and(|value| value == true),
                listing: target
                    .custom
                    .get("marketplaceListing")
                    .and_then(package_listing),
                manifest: catalog.manifest,
                target: RemotePackageTarget {
                    mcp_downloads: target
                        .custom
                        .get("marketplaceMcpDownloads")
                        .and_then(|v| serde_json::from_value(v.clone()).ok()),
                    icon,
                    download: target
                        .custom
                        .get("release")
                        .map(RemotePluginArchiveDownload::deserialize)
                        .transpose()
                        .map_err(|_| ExtensionsClientError::package_untrusted())?
                        .unwrap_or_default(),
                    name: name.clone(),
                    package: package_ref,
                    signed_length: target.length,
                    archive_sha256: target
                        .hashes
                        .sha256
                        .as_ref()
                        .try_into()
                        .map_err(|_| ExtensionsClientError::package_untrusted())?,
                    stats,
                },
            };
            if releases
                .insert((package.id, package.version), release)
                .is_some()
            {
                return Err(ExtensionsClientError::package_untrusted());
            }
        }
        collect_delegated_targets(&signed.signed, releases, publishers, revoked)?;
    }
    Ok(())
}

async fn read_revocations(
    repository: &Repository,
) -> Result<BTreeSet<(String, Version, String)>, ExtensionsClientError> {
    let name = TargetName::new(REVOCATIONS_TARGET)
        .map_err(|_| ExtensionsClientError::package_untrusted())?;
    let target = repository
        .targets()
        .signed
        .targets
        .get(&name)
        .ok_or_else(ExtensionsClientError::package_untrusted)?;
    let bytes = read_target(repository, &name, target.length, MAX_REVOCATIONS_BYTES).await?;
    let document: RevocationDocument =
        serde_json::from_slice(&bytes).map_err(|_| ExtensionsClientError::package_untrusted())?;
    if document.schema_version != 1 {
        return Err(ExtensionsClientError::package_untrusted());
    }
    let mut revoked = BTreeSet::new();
    let mut identities = BTreeMap::new();
    for package in document.revoked {
        if package_publisher(&package.id).is_err() || !valid_digest(&package.digest) {
            return Err(ExtensionsClientError::package_untrusted());
        }
        let identity = (package.id.clone(), package.version.clone());
        if let Some(existing) = identities.insert(identity, package.digest.clone())
            && existing != package.digest
        {
            return Err(ExtensionsClientError::package_untrusted());
        }
        revoked.insert((package.id, package.version, package.digest));
    }
    Ok(revoked)
}

async fn read_target(
    repository: &Repository,
    name: &TargetName,
    signed_length: u64,
    limit: usize,
) -> Result<Vec<u8>, ExtensionsClientError> {
    if signed_length > limit as u64 {
        return Err(ExtensionsClientError::package_untrusted());
    }
    let stream = repository
        .read_target(name)
        .await
        .map_err(|_| ExtensionsClientError::unavailable())?
        .ok_or_else(ExtensionsClientError::unavailable)?;
    let bytes = stream
        .into_vec()
        .await
        .map_err(|_| ExtensionsClientError::unavailable())?;
    if bytes.len() > limit || bytes.len() as u64 != signed_length {
        return Err(ExtensionsClientError::package_untrusted());
    }
    Ok(bytes)
}

fn valid_base_url(url: &Url) -> bool {
    !url.cannot_be_a_base()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path().ends_with('/')
}

fn package_publisher(id: &str) -> Result<&str, ExtensionsClientError> {
    let Some((publisher, name)) = id.split_once('/') else {
        return Err(ExtensionsClientError::package_untrusted());
    };
    if id.matches('/').count() != 1
        || !valid_identifier_segment(publisher)
        || !valid_identifier_segment(name)
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    Ok(publisher)
}

fn valid_identifier_segment(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && !value.ends_with('-')
        && !value.contains("--")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn valid_digest(value: &str) -> bool {
    value.strip_prefix("sha256:").is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

pub(super) fn directory_url(path: &Path) -> Result<Url, ExtensionsClientError> {
    Url::from_directory_path(path).map_err(|_| ExtensionsClientError::storage())
}

// The registry also serves synchronous CLI and native update workers. Reuse
// the host executor when available and never start a runtime inside a task.
fn run_remote<T: Send>(
    operation: impl Future<Output = Result<T, ExtensionsClientError>> + Send,
) -> Result<T, ExtensionsClientError> {
    let standalone = |operation| {
        tokio::runtime::Builder::new_current_thread()
            .enable_io()
            .enable_time()
            .build()
            .map_err(|_| ExtensionsClientError::unavailable())?
            .block_on(operation)
    };
    match tokio::runtime::Handle::try_current() {
        Ok(host) if host.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(|| host.block_on(operation))
        }
        Ok(_) => std::thread::scope(|scope| {
            std::thread::Builder::new()
                .spawn_scoped(scope, move || standalone(operation))
                .map_err(|_| ExtensionsClientError::unavailable())?
                .join()
                .map_err(|_| ExtensionsClientError::unavailable())?
        }),
        Err(_) => standalone(operation),
    }
}

#[cfg(test)]
#[path = "remote_tests.rs"]
mod tests;

use std::collections::BTreeMap;
use std::path::Path;
use std::time::Instant;

use ash_plugin_materialization::RemoteBundle;
use semver::Version;
use serde::Deserialize;

use crate::AvailableCapability;
use crate::CapabilityKind;
use crate::ExtensionPackageCapability;
use crate::ExtensionPackagePayload;
use crate::ExtensionUiTarget;
use crate::ExtensionsClientError;
use crate::McpPreview;
use crate::PackageDetails;
use crate::PackageDeveloper;
use crate::PackageRef;
use crate::PackageSource;
use crate::PackageSummary;
use crate::RemoteExtensionsConfig;
use crate::registry::catalog_provenance::CatalogUpstreamReference;
use crate::registry::remote::CatalogRead;
use crate::registry::remote::RemotePackageTarget;
use crate::registry::remote::RemoteSource;

const MAX_PACKAGE_ID_BYTES: usize = 128;
pub(crate) struct Catalog {
    releases: BTreeMap<String, BTreeMap<Version, Release>>,
    expires: Instant,
}

/// Product-owned release metadata for archives whose manifest is shipped
/// separately. Nothing inside the upload selects its publisher or capabilities.
pub(crate) struct OfflineRelease {
    package: PackageRef,
    manifest: CatalogManifest,
    listing: PackageListing,
}

impl OfflineRelease {
    pub(crate) fn catalog(bytes: &[u8]) -> Result<BTreeMap<String, Self>, ExtensionsClientError> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Entry {
            source_id: ash_utils_plugins::ExtensionSourceId,
            digest: String,
            manifest: CatalogManifest,
            listing: PackageListing,
        }
        let entries: Vec<Entry> = serde_json::from_slice(bytes)
            .map_err(|_| ExtensionsClientError::package_untrusted())?;
        let mut catalog = BTreeMap::new();
        for Entry {
            source_id,
            digest,
            manifest,
            listing,
        } in entries
        {
            validate_manifest(&manifest)?;
            if manifest.package_type != PackageType::Plugin
                || manifest.capabilities.iter().any(|cap| {
                    matches!(
                        cap.kind,
                        CatalogCapabilityKind::Executable | CatalogCapabilityKind::Cli
                    )
                })
            {
                return Err(ExtensionsClientError::package_untrusted());
            }
            ash_plugin::PluginPackageDigest::new(&digest)
                .map_err(|_| ExtensionsClientError::package_untrusted())?;
            let id = ash_utils_plugins::PluginId::new(
                crate::registry::client::plugin_name(&manifest.id),
                source_id,
            )
            .map_err(|_| ExtensionsClientError::package_untrusted())?;
            let package = PackageRef {
                id: id.to_string(),
                version: manifest.version.to_string(),
                digest: digest.clone(),
            };
            if catalog
                .insert(
                    digest,
                    Self {
                        package,
                        manifest,
                        listing,
                    },
                )
                .is_some()
            {
                return Err(ExtensionsClientError::package_untrusted());
            }
        }
        Ok(catalog)
    }

    pub(crate) fn matches(&self, package: &PackageRef) -> bool {
        &self.package == package
    }

    pub(crate) fn payload(&self, contents: RemoteBundle) -> ExtensionsDownloadedPackage {
        ExtensionsDownloadedPackage {
            summary: self
                .manifest
                .summary(Some(&self.listing), self.manifest.icon.is_some()),
            package: self.package.clone(),
            capabilities: self.manifest.install_capabilities(),
            mcp_permissions: BTreeMap::new(),
            contents,
        }
    }

    pub(crate) fn details(&self) -> PackageDetails {
        // A product pin authenticates the contents, not a registry signature.
        let mut details = self
            .manifest
            .details(self.package.clone(), Some(&self.listing), |_| false);
        details.source = PackageSource::Offline;
        details
    }

    pub(crate) fn icon(
        &self,
        store: &crate::extension_packages_store::Store,
    ) -> Result<Option<Vec<u8>>, ExtensionsClientError> {
        let Some(path) = &self.manifest.icon else {
            return Ok(None);
        };
        let bytes = store.read_package_file(&self.package, path)?;
        Ok(crate::registry::remote::valid_icon(&bytes).then_some(bytes))
    }
}

#[derive(Clone)]
pub(crate) struct Release {
    pub manifest: CatalogManifest,
    pub(super) unlisted: bool,
    pub(super) listing: Option<PackageListing>,
    pub target: RemotePackageTarget,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PackageListing {
    pub recommendation_rank: Option<std::num::NonZeroU32>,
    pub developer: Option<String>,
    pub updated_at: Option<String>,
    pub description: BTreeMap<String, String>,
    pub overview: BTreeMap<String, String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CatalogManifest {
    pub schema_version: u32,
    pub package_type: PackageType,
    pub source: PackageSource,
    pub id: String,
    pub version: Version,
    pub display_name: String,
    pub description: String,
    #[serde(default, deserialize_with = "catalog_license")]
    pub license: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub ui_targets: Option<Vec<ExtensionUiTarget>>,
    #[serde(default)]
    pub upstream: Option<CatalogUpstreamReference>,
    pub capabilities: Vec<CatalogCapability>,
    #[serde(default)]
    pub languages: Vec<CatalogLanguage>,
    #[serde(default)]
    pub localizations: Vec<CatalogLocalization>,
    #[serde(default)]
    pub consumers: BTreeMap<String, serde_json::Value>,
}

// New v2 releases carry LICENSE in the ZIP. A present label must still be a string.
fn catalog_license<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PackageType {
    Plugin,
    Skill,
    Mcp,
    Language,
    Editor,
    Theme,
    Localization,
}

impl PackageType {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Plugin => "plugin",
            Self::Skill => "skill",
            Self::Mcp => "mcp",
            Self::Language => "language",
            Self::Editor => "editor",
            Self::Theme => "theme",
            Self::Localization => "localization",
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CatalogCapability {
    #[serde(skip)]
    pub mcp_preview: Option<McpPreview>,
    #[serde(skip)]
    mcp_permissions: Vec<String>,
    pub kind: CatalogCapabilityKind,
    pub id: String,
    pub path: String,
    #[serde(default)]
    pub runtime: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CatalogLanguage {
    pub id: String,
    pub display_name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub file_extensions: Vec<String>,
    #[serde(default)]
    pub lsp: bool,
    #[serde(default)]
    pub language_server: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CatalogLocalization {
    pub locale: String,
    pub language_name: String,
    pub localized_language_name: String,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CatalogCapabilityKind {
    Skill,
    Mcp,
    Cli,
    Connector,
    Executable,
    Asset,
}

impl CatalogCapability {
    fn review_permissions(&self) -> Vec<String> {
        if self.kind == CatalogCapabilityKind::Cli {
            return vec!["process".into()];
        }
        if !self.mcp_permissions.is_empty() {
            return self.mcp_permissions.clone();
        }
        let Some(preview) = &self.mcp_preview else {
            return Vec::new();
        };
        if preview.hosting.as_deref() == Some("local") {
            return vec!["process".into()];
        }
        preview
            .mcp_url
            .as_deref()
            .and_then(|raw| url::Url::parse(raw).ok())
            .and_then(|url| url.host_str().map(str::to_owned))
            .into_iter()
            .collect()
    }

    fn public_kind(&self, package_type: PackageType) -> CapabilityKind {
        match (self.kind, package_type) {
            (CatalogCapabilityKind::Asset, PackageType::Plugin) => match self.path.as_str() {
                "language" => CapabilityKind::Language,
                "theme" => CapabilityKind::Theme,
                "editor" => CapabilityKind::EditorExtension,
                "localization" => CapabilityKind::Localization,
                _ => CapabilityKind::Asset,
            },
            (CatalogCapabilityKind::Asset, PackageType::Theme) => CapabilityKind::Theme,
            (CatalogCapabilityKind::Asset, PackageType::Language) => CapabilityKind::Language,
            (CatalogCapabilityKind::Asset, PackageType::Editor) => CapabilityKind::EditorExtension,
            (CatalogCapabilityKind::Asset, PackageType::Localization) => {
                CapabilityKind::Localization
            }
            (CatalogCapabilityKind::Skill, _) => CapabilityKind::Skill,
            (CatalogCapabilityKind::Mcp, _) => CapabilityKind::Mcp,
            (CatalogCapabilityKind::Cli, _) => CapabilityKind::Cli,
            (CatalogCapabilityKind::Connector, _) => CapabilityKind::Connector,
            (CatalogCapabilityKind::Executable, _) => CapabilityKind::Executable,
            (CatalogCapabilityKind::Asset, _) => CapabilityKind::Asset,
        }
    }
}

/// Exact verified package payload downloaded from the remote Extensions.
///
/// The extracted source directory remains private. The local Manager can copy the payload into its
/// own staging directory but cannot obtain the remote cache path.
pub(crate) struct ExtensionsDownloadedPackage {
    summary: PackageSummary,
    package: PackageRef,
    capabilities: Vec<ExtensionPackageCapability>,
    contents: RemoteBundle,
    mcp_permissions: BTreeMap<String, Vec<String>>,
}

impl ExtensionsDownloadedPackage {
    pub(super) fn unpack(
        release: &Release,
        bytes: &[u8],
        cache_root: &Path,
    ) -> Result<Self, ExtensionsClientError> {
        let mut package = release.target.package().clone();
        let contents =
            RemoteBundle::unpack(cache_root, bytes, &package.digest, release.target.stats)?;
        package.id = crate::registry::client::plugin_name(&package.id);
        Ok(Self {
            summary: release.summary(),
            package,
            capabilities: release.manifest.install_capabilities(),
            mcp_permissions: release
                .manifest
                .capabilities
                .iter()
                .filter(|c| c.kind == CatalogCapabilityKind::Mcp)
                .filter_map(|c| {
                    let permissions = c.review_permissions();
                    // Older targets only advertise the transport, without an exact command.
                    (!permissions.is_empty() && permissions != ["process"])
                        .then(|| (c.id.clone(), permissions))
                })
                .collect(),
            contents,
        })
    }
}

impl ExtensionPackagePayload for ExtensionsDownloadedPackage {
    fn mcp_permissions(&self, id: &str) -> Option<&[String]> {
        self.mcp_permissions.get(id).map(Vec::as_slice)
    }

    fn summary(&self) -> Option<&PackageSummary> {
        Some(&self.summary)
    }

    fn package(&self) -> &PackageRef {
        &self.package
    }

    fn capabilities(&self) -> &[ExtensionPackageCapability] {
        &self.capabilities
    }

    fn expected_file_count(&self) -> u64 {
        self.contents.stats().file_count
    }

    fn expected_size_bytes(&self) -> u64 {
        self.contents.stats().total_bytes
    }

    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError> {
        self.contents.copy_to(destination).map_err(Into::into)
    }
}

impl Catalog {
    pub(super) fn load_remote(
        remote: &RemoteSource,
        mode: CatalogRead,
    ) -> Result<Self, ExtensionsClientError> {
        let (releases, expires) = remote.releases(mode)?;
        Ok(Self {
            releases: index_releases(releases)?,
            expires,
        })
    }

    pub(crate) fn is_fresh(&self) -> bool {
        Instant::now() < self.expires
    }

    pub(crate) fn resolve(
        &self,
        package_id: &str,
        version: Option<&str>,
    ) -> Result<Release, ExtensionsClientError> {
        let releases = &self.releases;
        let versions = releases
            .get(package_id)
            .ok_or_else(ExtensionsClientError::package_not_found)?;
        match version {
            Some(version) => {
                let version = Version::parse(version)
                    .map_err(|_| ExtensionsClientError::version_not_found())?;
                versions
                    .get(&version)
                    .cloned()
                    .ok_or_else(ExtensionsClientError::version_not_found)
            }
            None => versions
                .last_key_value()
                .map(|(_, release)| release.clone())
                .ok_or_else(ExtensionsClientError::version_not_found),
        }
    }

    pub(super) fn latest_summary(&self, package_id: &str) -> Option<PackageSummary> {
        let (_, release) = self.releases.get(package_id)?.last_key_value()?;
        Some(release.summary())
    }

    pub(crate) fn search(
        &self,
        request: &crate::SearchPackagesRequest,
        limit: usize,
    ) -> Vec<PackageSummary> {
        let query = request.query.trim().to_ascii_lowercase();
        let matches = self
            .releases
            .values()
            .filter_map(|versions| versions.last_key_value().map(|(_, release)| release))
            .filter(|release| {
                !release.unlisted
                    && release.manifest.matches_filters(request)
                    && release.matches(&query)
            })
            .map(Release::summary);
        if !request.is_discovery() {
            return matches.take(limit).collect();
        }
        let mut packages: Vec<_> = matches.collect();
        request.order_discovery(&mut packages);
        packages.truncate(limit);
        packages
    }

    /// Read one coherent catalog view. Archive identities bind pages even when metadata changes
    /// without changing a package's display summary or version.
    pub(crate) fn search_snapshot(
        &self,
        request: &crate::SearchPackagesRequest,
    ) -> (Vec<PackageSummary>, Vec<PackageRef>) {
        let packages = self.search(request, usize::MAX);
        let identities = self
            .releases
            .values()
            .flat_map(|versions| versions.values())
            .map(|release| release.target.package().clone())
            .collect();
        (packages, identities)
    }
}

impl CatalogManifest {
    fn matches_filters(&self, request: &crate::SearchPackagesRequest) -> bool {
        request
            .package_type
            .as_deref()
            .is_none_or(|expected| self.package_type.as_str() == expected)
            && request.capability_kind.is_none_or(|kind| {
                self.capabilities
                    .iter()
                    .any(|capability| capability.public_kind(self.package_type) == kind)
            })
            && request.language_id.as_deref().is_none_or(|language_id| {
                self.capabilities.iter().any(|capability| {
                    language_ids_for(self, capability)
                        .iter()
                        .any(|id| id == language_id)
                })
            })
    }

    fn matches(&self, query: &str) -> bool {
        let contains = |value: &str| value.to_ascii_lowercase().contains(query);
        query.is_empty()
            || contains(&self.id)
            || contains(&crate::registry::client::plugin_name(&self.id))
            || contains(&self.display_name)
            || contains(&self.description)
            || self
                .upstream
                .as_ref()
                .is_some_and(|upstream| contains(&upstream.name))
            || self
                .capabilities
                .iter()
                .any(|capability| contains(&capability.id))
            || self.languages.iter().any(|language| {
                contains(&language.id)
                    || contains(&language.display_name)
                    || language.aliases.iter().any(|alias| contains(alias))
                    || language
                        .file_extensions
                        .iter()
                        .any(|extension| contains(extension))
            })
    }
}

fn index_releases(
    releases: Vec<Release>,
) -> Result<BTreeMap<String, BTreeMap<Version, Release>>, ExtensionsClientError> {
    let mut indexed = BTreeMap::<String, BTreeMap<Version, Release>>::new();
    for release in releases {
        let id = release.manifest.id.clone();
        let version = release.manifest.version.clone();
        if indexed
            .entry(id)
            .or_default()
            .insert(version, release)
            .is_some()
        {
            return Err(ExtensionsClientError::package_untrusted());
        }
    }
    Ok(indexed)
}

impl Release {
    fn matches(&self, query: &str) -> bool {
        self.manifest.matches(query)
            || self.listing.as_ref().is_some_and(|listing| {
                listing
                    .description
                    .values()
                    .any(|text| text.to_ascii_lowercase().contains(query))
            })
    }

    fn summary(&self) -> PackageSummary {
        self.manifest
            .summary(self.listing.as_ref(), self.target.has_icon())
    }

    pub(super) fn details(&self, config: &RemoteExtensionsConfig) -> PackageDetails {
        let mut details = self.manifest.details(
            self.target.package().clone(),
            self.listing.as_ref(),
            |name| config.verifies_developer(&self.manifest.id, name),
        );
        details.archive_size_bytes = Some(self.target.signed_length);
        details
    }
}

impl CatalogManifest {
    fn summary(&self, listing: Option<&PackageListing>, has_icon: bool) -> PackageSummary {
        PackageSummary {
            has_icon,
            updated_at: listing.and_then(|listing| listing.updated_at.clone()),
            recommendation_rank: listing
                .and_then(|listing| listing.recommendation_rank.map(Into::into)),
            id: self.id.clone(),
            version: self.version.to_string(),
            package_type: self.package_type.as_str().to_owned(),
            display_name: self.display_name.clone(),
            description: self.description.clone(),
            localized_descriptions: listing.map(|listing| listing.description.clone()),
            ui_targets: self.ui_targets.clone(),
        }
    }

    fn details(
        &self,
        package: PackageRef,
        listing: Option<&PackageListing>,
        verified: impl FnOnce(&str) -> bool,
    ) -> PackageDetails {
        let developer = listing
            .and_then(|listing| listing.developer.as_ref())
            .map(|name| PackageDeveloper {
                name: name.clone(),
                verified: verified(name),
            });
        PackageDetails {
            developer,
            archive_size_bytes: None,
            download_size_bytes: None,
            updated_at: listing.and_then(|listing| listing.updated_at.clone()),
            package,
            package_type: self.package_type.as_str().to_owned(),
            display_name: self.display_name.clone(),
            description: self.description.clone(),
            localized_descriptions: listing.map(|listing| listing.description.clone()),
            localized_overviews: listing.map(|listing| listing.overview.clone()),
            license: self.license.clone().unwrap_or_default(),
            source: self.source,
            upstream: self
                .upstream
                .as_ref()
                .map(CatalogUpstreamReference::public_reference),
            capabilities: self.available_capabilities(),
            ui_targets: self.ui_targets.clone(),
        }
    }

    fn available_capabilities(&self) -> Vec<AvailableCapability> {
        self.capabilities
            .iter()
            .map(|capability| AvailableCapability {
                mcp_preview: capability.mcp_preview.clone(),
                kind: capability.public_kind(self.package_type),
                id: capability.id.clone(),
                contract_version: "1".into(),
                permissions: capability.review_permissions(),
                authentication_provider: None,
            })
            .collect()
    }

    fn install_capabilities(&self) -> Vec<ExtensionPackageCapability> {
        self.capabilities
            .iter()
            .map(|capability| ExtensionPackageCapability {
                kind: capability.public_kind(self.package_type),
                id: capability.id.clone(),
                path: capability.path.clone(),
                runtime: capability.runtime.clone(),
                language_ids: language_ids_for(self, capability),
            })
            .collect()
    }
}

fn language_ids_for(manifest: &CatalogManifest, capability: &CatalogCapability) -> Vec<String> {
    if capability.kind != CatalogCapabilityKind::Executable {
        return Vec::new();
    }
    manifest
        .languages
        .iter()
        .filter(|language| match manifest.schema_version {
            1 => language.lsp,
            2 => language.language_server.as_deref() == Some(capability.id.as_str()),
            _ => false,
        })
        .map(|language| language.id.clone())
        .collect()
}

/// Strict v1 manifests carry CLI entrypoints as executables plus signed target metadata.
pub(super) fn apply_cli_metadata(
    manifest: &mut CatalogManifest,
    value: &serde_json::Value,
) -> Result<(), ExtensionsClientError> {
    let ids = value
        .as_array()
        .filter(|ids| !ids.is_empty() && ids.len() <= manifest.capabilities.len())
        .ok_or_else(ExtensionsClientError::package_untrusted)?;
    for id in ids {
        let id = id
            .as_str()
            .ok_or_else(ExtensionsClientError::package_untrusted)?;
        let mut matching = manifest.capabilities.iter_mut().filter(|c| {
            c.id == id
                && matches!(
                    c.kind,
                    CatalogCapabilityKind::Executable | CatalogCapabilityKind::Cli
                )
        });
        let cli = matching
            .next()
            .ok_or_else(ExtensionsClientError::package_untrusted)?;
        if matching.next().is_some() || cli.kind != CatalogCapabilityKind::Executable {
            return Err(ExtensionsClientError::package_untrusted());
        }
        cli.kind = CatalogCapabilityKind::Cli;
    }
    Ok(())
}

pub(super) fn apply_mcp_permissions(
    manifest: &mut CatalogManifest,
    value: &serde_json::Value,
) -> Result<(), ExtensionsClientError> {
    let invalid = ExtensionsClientError::package_untrusted;
    let entries = value.as_object().ok_or_else(invalid)?;
    for (id, entry) in entries {
        let capability = manifest
            .capabilities
            .iter_mut()
            .find(|cap| cap.id == *id && cap.kind == CatalogCapabilityKind::Mcp)
            .ok_or_else(invalid)?;
        let requests = Vec::<ash_plugin::Permission>::deserialize(entry).map_err(|_| invalid())?;
        capability.mcp_permissions = match requests.as_slice() {
            [ash_plugin::Permission::Network { hosts }] if hosts.len() == 1 => {
                vec![hosts[0].to_string()]
            }
            [ash_plugin::Permission::Process { executable }, extra @ ..]
                if !extra
                    .iter()
                    .any(|request| matches!(request, ash_plugin::Permission::Process { .. })) =>
            {
                crate::extension_packages_activation::stdio_permissions(executable.as_str(), extra)
            }
            _ => return Err(invalid()),
        };
    }
    Ok(())
}

// Ignore malformed optional copy independently of the installable manifest.
pub(super) fn apply_mcp_previews(manifest: &mut CatalogManifest, value: &serde_json::Value) {
    let Some(entries) = value.as_object() else {
        return;
    };
    let mut connectors = manifest
        .capabilities
        .iter()
        .filter(|cap| cap.kind == CatalogCapabilityKind::Connector)
        .map(|cap| cap.id.clone())
        .collect::<std::collections::BTreeSet<_>>();
    for capability in &mut manifest.capabilities {
        if capability.kind != CatalogCapabilityKind::Mcp {
            continue;
        }
        let Some(entry) = entries.get(&capability.id) else {
            continue;
        };
        let Ok(mut preview) = McpPreview::deserialize(entry) else {
            continue;
        };
        // A display URL is public copy. It must never contain connection credentials.
        let public_url = |raw: &String| {
            raw.len() <= 4096
                && raw.starts_with("https://")
                && !raw.contains(['?', '#', '\\'])
                && !raw.chars().any(char::is_whitespace)
                && url::Url::parse(raw).is_ok_and(|url| {
                    url.has_host() && url.username().is_empty() && url.password().is_none()
                })
        };
        preview.api_url = preview.api_url.filter(public_url);
        let hosted = format!("{}_hosted", capability.id);
        if preview.hosting.as_deref() == Some(hosted.as_str()) {
            preview.mcp_url = preview.mcp_url.filter(public_url);
        } else {
            preview.mcp_url = None;
            if preview.hosting.as_deref() != Some("local") {
                preview.hosting = None;
            }
        }
        let valid_text = |text: &str, max: usize| {
            !text.trim().is_empty() && text.len() <= max && !text.chars().any(char::is_control)
        };
        let valid_copy = |values: &BTreeMap<String, String>, max| {
            values.is_empty()
                || (values.len() <= 32
                    && values.contains_key("en")
                    && values.iter().all(|(locale, text)| {
                        !locale.is_empty()
                            && locale.len() <= 35
                            && locale
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                            && valid_text(text, max)
                    }))
        };
        if !valid_copy(&preview.label, 128)
            || !valid_copy(&preview.description, 512)
            || preview.tools.len() > 256
            || preview.tools.iter().any(|tool| {
                tool.is_empty()
                    || tool.len() > 128
                    || !tool
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            })
            || preview
                .tools
                .iter()
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                != preview.tools.len()
            || preview
                .connectors
                .iter()
                .any(|(id, name)| !connectors.contains(id) || !valid_text(name, 128))
        {
            continue;
        }
        for id in preview.connectors.keys() {
            connectors.remove(id);
        }
        capability.mcp_preview = Some(preview);
    }
}

pub(crate) fn validate_manifest(manifest: &CatalogManifest) -> Result<(), ExtensionsClientError> {
    if manifest.ui_targets.as_ref().is_some_and(|targets| {
        targets.is_empty() || targets.len() > 2 || (targets.len() == 2 && targets[0] == targets[1])
    }) {
        return Err(ExtensionsClientError::package_untrusted());
    }
    if manifest.source == PackageSource::Offline
        || !matches!(manifest.schema_version, 1 | 2)
        || manifest.icon.as_ref().is_some_and(|path| {
            manifest.schema_version != 2
                || !path.ends_with(".svg")
                || path.contains([':', '\\', '\0'])
                || path.split('/').any(|part| matches!(part, "" | "." | ".."))
        })
        || !valid_package_id(&manifest.id)
        || manifest.display_name.trim().is_empty()
        || manifest.description.trim().is_empty()
        || (manifest.schema_version == 1 && manifest.license.is_none())
        || manifest
            .license
            .as_ref()
            .is_some_and(|label| label.trim().is_empty() || label.len() > 4096)
        || manifest.capabilities.is_empty()
        || (manifest.schema_version == 2 && !manifest.consumers.is_empty())
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    if manifest.capabilities.iter().any(|capability| {
        if capability.kind == CatalogCapabilityKind::Cli {
            return manifest.schema_version != 2
                || manifest.package_type != PackageType::Plugin
                || !valid_identifier_segment(&capability.id)
                || !matches!(capability.runtime.as_deref(), Some("node" | "direct"))
                || !capability.path.starts_with("cli/")
                || capability.path.contains([':', '\\', '\0'])
                || capability
                    .path
                    .split('/')
                    .any(|part| matches!(part, "" | "." | ".."));
        }
        (manifest.schema_version == 2
            && capability.kind == CatalogCapabilityKind::Executable
            && capability.runtime.is_none())
            || (capability.kind != CatalogCapabilityKind::Executable
                && capability.runtime.is_some())
    }) {
        return Err(ExtensionsClientError::package_untrusted());
    }
    if let Some(upstream) = &manifest.upstream {
        upstream.validate(
            manifest.schema_version,
            matches!(manifest.package_type, PackageType::Mcp),
        )?;
    }
    let provides = |legacy, kind| {
        manifest.package_type == legacy
            || (manifest.schema_version == 2
                && manifest.package_type == PackageType::Plugin
                && manifest
                    .capabilities
                    .iter()
                    .any(|cap| cap.public_kind(PackageType::Plugin) == kind))
    };
    if provides(PackageType::Language, CapabilityKind::Language) == manifest.languages.is_empty()
        || manifest.languages.iter().any(|language| {
            language.id.trim().is_empty()
                || language.display_name.trim().is_empty()
                || language.aliases.iter().any(|alias| alias.trim().is_empty())
                || language
                    .file_extensions
                    .iter()
                    .any(|extension| !extension.starts_with('.') || extension.len() < 2)
                || (manifest.schema_version == 1 && language.language_server.is_some())
                || (manifest.schema_version == 2 && language.lsp)
        })
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    let locales = usize::from(provides(
        PackageType::Localization,
        CapabilityKind::Localization,
    ));
    if manifest.localizations.len() != locales
        || manifest.localizations.iter().any(|localization| {
            !valid_locale(&localization.locale)
                || localization.language_name.trim().is_empty()
                || localization.localized_language_name.trim().is_empty()
        })
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    if manifest.package_type == PackageType::Localization
        && (manifest.capabilities.len() != 1
            || manifest.capabilities[0].kind != CatalogCapabilityKind::Asset)
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    if manifest.package_type == PackageType::Editor
        && (manifest.schema_version != 2
            || manifest.capabilities.iter().any(|capability| {
                !matches!(
                    capability.kind,
                    CatalogCapabilityKind::Asset | CatalogCapabilityKind::Executable
                ) || (capability.kind == CatalogCapabilityKind::Executable
                    && !matches!(capability.runtime.as_deref(), Some("direct" | "node")))
            })
            || manifest
                .capabilities
                .iter()
                .filter(|capability| capability.kind == CatalogCapabilityKind::Asset)
                .count()
                != 1
            || !manifest.capabilities.iter().any(|capability| {
                capability.kind == CatalogCapabilityKind::Asset && capability.path == "editor"
            }))
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    let executable_ids = manifest
        .capabilities
        .iter()
        .filter(|capability| capability.kind == CatalogCapabilityKind::Executable)
        .map(|capability| capability.id.as_str())
        .collect::<std::collections::BTreeSet<_>>();
    if manifest.languages.iter().any(|language| {
        language
            .language_server
            .as_deref()
            .is_some_and(|server| !executable_ids.contains(server))
    }) || (manifest.schema_version == 1
        && manifest.languages.iter().any(|language| language.lsp)
        && executable_ids.len() != 1)
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    Ok(())
}

fn valid_package_id(value: &str) -> bool {
    let Some((publisher, name)) = value.split_once('/') else {
        return false;
    };
    value.len() <= MAX_PACKAGE_ID_BYTES
        && value.matches('/').count() == 1
        && valid_identifier_segment(publisher)
        && valid_identifier_segment(name)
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

fn valid_locale(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && !value.starts_with('-')
        && !value.ends_with('-')
        && !value.contains("--")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

#[cfg(test)]
#[path = "catalog_tests.rs"]
mod tests;

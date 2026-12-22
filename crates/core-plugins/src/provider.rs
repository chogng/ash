use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;

use crate::CapabilityKind;
use crate::DownloadPackageRequest;
use crate::ExtensionsClientError;
use crate::ExtensionsErrorCode;
use crate::GetPackageRequest;
use crate::PackageDetails;
use crate::PackageRef;
use crate::SearchPackagesRequest;
use crate::SearchPackagesResult;
use ash_utils_plugins::ExtensionSourceId;
use ash_utils_plugins::PluginId;

/// Manager-only normalized capability layout carried with one verified download.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExtensionPackageCapability {
    pub kind: CapabilityKind,
    pub id: String,
    pub path: String,
    pub runtime: Option<String>,
    pub language_ids: Vec<String>,
}

/// Source-owned, inert package payload handed from a provider to the local manager.
///
/// Implementations must keep source paths private and may only copy into an empty
/// Manager-owned staging directory.
pub trait ExtensionPackagePayload: Send {
    /// Exact requests advertised by this signed release, when available.
    fn mcp_permissions(&self, _id: &str) -> Option<&[String]> {
        None
    }

    /// Presentation from the same verified release as the downloaded contents.
    fn summary(&self) -> Option<&crate::PackageSummary> {
        None
    }

    fn package(&self) -> &crate::PackageRef;
    fn capabilities(&self) -> &[ExtensionPackageCapability];
    fn expected_file_count(&self) -> u64;
    fn expected_size_bytes(&self) -> u64;
    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError>;
}

/// Source provider consumed by the profile-owned Extensions package manager.
///
/// Implementations own source discovery, trust verification, and package resolution. They
/// return normalized DTOs and verified payloads; local installation, update, uninstall, leases,
/// and activation remain the Manager's responsibility. Package IDs here are unqualified plugin
/// names; the provider translates its own package format and must never activate contributions.
pub trait ExtensionSource: Send + Sync {
    /// Returns product-selected publisher authority for verified downloads from this
    /// source. User-configured sources cannot confer this authority in Manager.
    fn product_runtime_authority(&self, _package_name: &str) -> Option<String> {
        None
    }

    fn search(
        &self,
        request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError>;

    /// Read the latest summaries for a set of names from one verified catalog snapshot.
    fn lookup(
        &self,
        _names: &BTreeSet<String>,
    ) -> Result<Vec<crate::PackageSummary>, ExtensionsClientError> {
        Err(ExtensionsClientError::invalid_request(
            "source does not support catalog lookup",
        ))
    }

    /// Optional verified-catalog paging. Sources without this capability fail explicitly.
    fn search_page(
        &self,
        _request: crate::SearchPackagesPageRequest,
    ) -> Result<crate::SearchPackagesPageResult, ExtensionsClientError> {
        Err(ExtensionsClientError::invalid_request(
            "source does not support catalog paging",
        ))
    }

    /// A source can use the installed copy only when its digest matches this exact release.
    fn icon(
        &self,
        _name: &str,
        _version: &str,
        _local: &dyn Fn(&str, &str) -> Option<Vec<u8>>,
    ) -> Result<Option<Vec<u8>>, ExtensionsClientError> {
        Ok(None)
    }

    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError>;

    /// Providers with signed archive metadata can account for the profile's verified cache.
    fn get_with_cache(
        &self,
        request: GetPackageRequest,
        _cached: &dyn Fn(&str) -> bool,
    ) -> Result<PackageDetails, ExtensionsClientError> {
        self.get(request)
    }

    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError>;
}

/// Named sources with exact routing and source-bound package identities.
///
/// Providers only resolve packages. The manager owns installation, resources, and lifecycle.
/// Registration is immutable for the lifetime of a profile authority.
#[derive(Clone)]
pub struct ExtensionSources {
    pub(super) disabled: std::collections::BTreeSet<ExtensionSourceId>,
    pub(super) providers: BTreeMap<ExtensionSourceId, Arc<dyn ExtensionSource>>,
}

impl ExtensionSources {
    pub(crate) fn search_page(
        &self,
        request: crate::SearchPackagesPageRequest,
    ) -> Result<crate::SearchPackagesPageResult, ExtensionsClientError> {
        let source = ExtensionSourceId::new(request.source_id.clone())
            .map_err(|_| ExtensionsClientError::invalid_request("invalid source ID"))?;
        if self.disabled.contains(&source) {
            return Err(ExtensionsClientError::invalid_request(
                "extension source is disabled",
            ));
        }
        let provider = self.providers.get(&source).ok_or_else(|| {
            ExtensionsClientError::invalid_request("extension source is not configured")
        })?;
        if request.search.query.chars().count() > 4096
            || !matches!(request.search.limit, Some(1..=200))
            || request
                .cursor
                .as_ref()
                .is_some_and(|cursor| cursor.len() > 256)
        {
            return Err(ExtensionsClientError::invalid_request(
                "invalid catalog page query",
            ));
        }
        let limit = request.search.limit.unwrap_or(0);
        let mut page = provider.search_page(request)?;
        if page.packages.len() > limit
            || page.total < page.packages.len()
            || page
                .next_cursor
                .as_ref()
                .is_some_and(|cursor| cursor.is_empty() || cursor.len() > 256)
        {
            return Err(ExtensionsClientError::package_untrusted());
        }
        let mut identities = std::collections::BTreeSet::new();
        for package in &mut page.packages {
            package.id = source_id(&package.id, &source)?.to_string();
            semver::Version::parse(&package.version)
                .map_err(|_| ExtensionsClientError::package_untrusted())?;
            if !identities.insert((&package.id, &package.version)) {
                return Err(ExtensionsClientError::package_untrusted());
            }
        }
        Ok(page)
    }
    pub fn new(
        providers: impl IntoIterator<Item = (ExtensionSourceId, Arc<dyn ExtensionSource>)>,
    ) -> Result<Self, ExtensionsClientError> {
        let mut registered = BTreeMap::new();
        for (name, provider) in providers {
            if registered.insert(name, provider).is_some() {
                return Err(ExtensionsClientError::invalid_request(
                    "duplicate extension source ID",
                ));
            }
        }
        Ok(Self {
            providers: registered,
            disabled: Default::default(),
        })
    }

    pub(crate) fn lookup(
        &self,
        package_ids: &[String],
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        let mut batches = BTreeMap::<_, BTreeSet<String>>::new();
        for value in package_ids {
            // A disabled or removed source must not block other installed resources.
            if let Ok((id, _)) = self.route(value) {
                batches
                    .entry(id.source_id().clone())
                    .or_default()
                    .insert(id.plugin_name().to_owned());
            }
        }
        let mut packages = Vec::new();
        let mut unavailable_sources = Vec::new();
        for (source, mut names) in batches {
            let batch = self.providers[&source].lookup(&names).and_then(|mut rows| {
                for row in &mut rows {
                    if !names.remove(&row.id) || semver::Version::parse(&row.version).is_err() {
                        return Err(ExtensionsClientError::package_untrusted());
                    }
                    row.id = source_id(&row.id, &source)?.to_string();
                }
                Ok(rows)
            });
            match batch {
                Ok(rows) => packages.extend(rows),
                Err(_) => unavailable_sources.push(source.to_string()),
            }
        }
        Ok(SearchPackagesResult {
            packages,
            unavailable_sources,
        })
    }

    pub(crate) fn search(
        &self,
        mut request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        let limit = request.limit.unwrap_or(50).clamp(1, 200);
        request.limit = Some(limit);
        let mut packages = Vec::new();
        let mut unavailable_sources = Vec::new();
        for (name, provider) in &self.providers {
            if self.disabled.contains(name) {
                continue;
            }
            let result = match provider.search(request.clone()) {
                Ok(result) => result,
                Err(_) => {
                    unavailable_sources.push(name.to_string());
                    continue;
                }
            };
            let normalized = result
                .packages
                .into_iter()
                .map(|mut package| {
                    package.id = source_id(&package.id, name)?.to_string();
                    semver::Version::parse(&package.version)
                        .map_err(|_| ExtensionsClientError::package_untrusted())?;
                    Ok(package)
                })
                .collect::<Result<Vec<_>, ExtensionsClientError>>();
            let Ok(mut normalized) = normalized else {
                unavailable_sources.push(name.to_string());
                continue;
            };
            normalized
                .sort_by(|left, right| (&left.id, &left.version).cmp(&(&right.id, &right.version)));
            if normalized
                .windows(2)
                .any(|pair| pair[0].id == pair[1].id && pair[0].version == pair[1].version)
            {
                unavailable_sources.push(name.to_string());
                continue;
            }
            packages.extend(normalized);
        }
        packages.sort_by(|left, right| (&left.id, &left.version).cmp(&(&right.id, &right.version)));
        request.order_discovery(&mut packages);
        packages.truncate(limit);
        Ok(SearchPackagesResult {
            packages,
            unavailable_sources,
        })
    }

    pub(crate) fn icon(
        &self,
        package_id: &str,
        version: &str,
        local: &dyn Fn(&str, &str) -> Option<Vec<u8>>,
    ) -> Result<Option<Vec<u8>>, ExtensionsClientError> {
        let (id, provider) = self.route(package_id)?;
        validate_version(Some(version))?;
        provider.icon(id.plugin_name(), version, local)
    }

    pub(crate) fn get(
        &self,
        request: GetPackageRequest,
        cached: &dyn Fn(&str) -> bool,
    ) -> Result<PackageDetails, ExtensionsClientError> {
        let (id, provider) = self.route(&request.package_id)?;
        validate_version(request.version.as_deref())?;
        let mut details = provider.get_with_cache(
            GetPackageRequest {
                force_refresh: request.force_refresh,
                package_id: id.plugin_name().to_owned(),
                version: request.version.clone(),
            },
            cached,
        )?;
        validate_resolved(&id, request.version.as_deref(), &details.package)?;
        details.package.id = id.to_string();
        for capability in &mut details.capabilities {
            crate::desktop_access::add_review_permission(
                &details.package,
                capability.kind,
                &capability.id,
                &mut capability.permissions,
            );
        }
        Ok(details)
    }

    pub(crate) fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        let (id, provider) = self.route(&request.package_id)?;
        validate_version(request.version.as_deref())?;
        let payload = provider.download(DownloadPackageRequest {
            package_id: id.plugin_name().to_owned(),
            version: request.version.clone(),
        })?;
        validate_resolved(&id, request.version.as_deref(), payload.package())?;
        let mut package = payload.package().clone();
        package.id = id.to_string();
        Ok(Box::new(SourcePackage { package, payload }))
    }

    pub(crate) fn product_runtime_authority(&self, package_id: &str) -> Option<String> {
        let (id, provider) = self.route(package_id).ok()?;
        provider.product_runtime_authority(id.plugin_name())
    }

    /// The previous manager stored one signed registry without a source name. A legacy profile
    /// can be bound only while its original source is the sole configured provider.
    pub(crate) fn legacy_id(&self, value: &str) -> Result<PluginId, ExtensionsClientError> {
        let mut names = self.providers.keys();
        let name = names.next().filter(|_| names.next().is_none()).ok_or_else(|| {
            ExtensionsClientError::invalid_request(
                "existing installations have no source identity; reopen once with only their original source configured before adding sources",
            )
        })?;
        let package = ash_utils_plugins::PluginPackageId::new(value)
            .map_err(|_| ExtensionsClientError::storage())?;
        PluginId::new(package.as_str().replace('/', "."), name.clone())
            .map_err(|_| ExtensionsClientError::storage())
    }

    fn route(
        &self,
        value: &str,
    ) -> Result<(PluginId, &dyn ExtensionSource), ExtensionsClientError> {
        let id = PluginId::parse(value)
            .map_err(|error| ExtensionsClientError::invalid_request(error.to_string()))?;
        if self.disabled.contains(id.source_id()) {
            return Err(ExtensionsClientError::unavailable());
        }
        let provider = self.providers.get(id.source_id()).ok_or_else(|| {
            ExtensionsClientError::business(
                ExtensionsErrorCode::PackageNotFound,
                "extension source is not configured",
                false,
            )
        })?;
        Ok((id, provider.as_ref()))
    }
}

fn source_id(
    value: &str,
    extension_packages: &ExtensionSourceId,
) -> Result<PluginId, ExtensionsClientError> {
    PluginId::new(value, extension_packages.clone())
        .map_err(|_| ExtensionsClientError::package_untrusted())
}

fn validate_resolved(
    requested: &PluginId,
    version: Option<&str>,
    package: &PackageRef,
) -> Result<(), ExtensionsClientError> {
    if package.id != requested.plugin_name()
        || version.is_some_and(|version| version != package.version)
        || semver::Version::parse(&package.version).is_err()
        || ash_plugin::PluginPackageDigest::new(&package.digest).is_err()
    {
        return Err(ExtensionsClientError::package_untrusted());
    }
    Ok(())
}

fn validate_version(version: Option<&str>) -> Result<(), ExtensionsClientError> {
    if version.is_some_and(|value| semver::Version::parse(value).is_err()) {
        return Err(ExtensionsClientError::invalid_request(
            "plugin version must be an exact semantic version",
        ));
    }
    Ok(())
}

struct SourcePackage {
    package: PackageRef,
    payload: Box<dyn ExtensionPackagePayload>,
}

impl ExtensionPackagePayload for SourcePackage {
    fn mcp_permissions(&self, id: &str) -> Option<&[String]> {
        self.payload.mcp_permissions(id)
    }

    fn summary(&self) -> Option<&crate::PackageSummary> {
        self.payload.summary()
    }

    fn package(&self) -> &PackageRef {
        &self.package
    }
    fn capabilities(&self) -> &[ExtensionPackageCapability] {
        self.payload.capabilities()
    }
    fn expected_file_count(&self) -> u64 {
        self.payload.expected_file_count()
    }
    fn expected_size_bytes(&self) -> u64 {
        self.payload.expected_size_bytes()
    }
    fn copy_to(&self, destination: &Path) -> Result<(), ExtensionsClientError> {
        self.payload.copy_to(destination)
    }
}

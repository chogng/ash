use sha2::Digest;
use sha2::Sha256;
use std::sync::Mutex;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

use crate::DownloadPackageRequest;
use crate::ExtensionPackagePayload;
use crate::ExtensionSource;

use crate::ExtensionsClientError;
use crate::GetPackageRequest;
use crate::PackageDetails;
use crate::SearchPackagesRequest;
use crate::SearchPackagesResult;
use crate::registry::catalog::Catalog;
use crate::registry::remote::CatalogRead;
use crate::registry::remote::RemoteExtensionsConfig;
use crate::registry::remote::RemoteSource;

const DEFAULT_SEARCH_LIMIT: usize = 50;
const MAX_SEARCH_LIMIT: usize = 200;

/// HTTPS/TUF client for one product-pinned remote Extensions distribution.
pub struct ExtensionsRemoteClient {
    source: RemoteSource,
    catalog: Mutex<Option<Catalog>>,
}

impl ExtensionsRemoteClient {
    /// Creates a lazy remote client without making App Server startup depend on network access.
    pub fn new(config: RemoteExtensionsConfig) -> Self {
        Self {
            source: RemoteSource::new(config),
            catalog: Mutex::new(None),
        }
    }

    fn with_catalog<T>(
        &self,
        mode: CatalogRead,
        operation: impl FnOnce(&Catalog) -> Result<T, ExtensionsClientError>,
    ) -> Result<T, ExtensionsClientError> {
        let mut catalog = ash_async_utils::runtime::blocking(|| self.catalog.lock())
            .map_err(|_| ExtensionsClientError::unavailable())?;
        // Readers share one verified index. Keep the lock through refresh so
        // concurrent first reads cannot race to publish different repositories.
        if mode == CatalogRead::Refresh || !catalog.as_ref().is_some_and(Catalog::is_fresh) {
            *catalog = Some(Catalog::load_remote(&self.source, mode)?);
        }
        operation(catalog.as_ref().expect("catalog was initialized"))
    }
}

impl ExtensionSource for ExtensionsRemoteClient {
    fn product_runtime_authority(&self, package_name: &str) -> Option<String> {
        self.source.config().product_runtime_authority(package_name)
    }

    fn lookup(
        &self,
        names: &std::collections::BTreeSet<String>,
    ) -> Result<Vec<crate::PackageSummary>, ExtensionsClientError> {
        self.with_catalog(CatalogRead::PreferCache, |catalog| {
            Ok(names
                .iter()
                .filter_map(|name| {
                    let mut summary = catalog.latest_summary(&package_id(name).ok()?)?;
                    summary.id = plugin_name(&summary.id);
                    Some(summary)
                })
                .collect())
        })
    }

    fn search_page(
        &self,
        mut request: crate::SearchPackagesPageRequest,
    ) -> Result<crate::SearchPackagesPageResult, ExtensionsClientError> {
        // Cursors bind the query, not the one-shot request to refresh page one.
        let refresh = std::mem::take(&mut request.search.force_refresh);
        let mode = if refresh && request.cursor.is_none() {
            CatalogRead::Refresh
        } else {
            CatalogRead::PreferCache
        };
        self.with_catalog(mode, |catalog| {
            let (packages, identities) = catalog.search_snapshot(&request.search);
            let packages = packages
                .into_iter()
                .map(|mut package| {
                    package.id = plugin_name(&package.id);
                    package
                })
                .collect();
            catalog_page(&request, packages, &identities)
        })
    }

    fn search(
        &self,
        request: SearchPackagesRequest,
    ) -> Result<SearchPackagesResult, ExtensionsClientError> {
        let limit = request
            .limit
            .unwrap_or(DEFAULT_SEARCH_LIMIT)
            .clamp(1, MAX_SEARCH_LIMIT);
        let mode = if request.force_refresh {
            CatalogRead::Refresh
        } else {
            CatalogRead::PreferCache
        };
        self.with_catalog(mode, |catalog| {
            Ok(SearchPackagesResult {
                unavailable_sources: Vec::new(),
                packages: catalog
                    .search(&request, limit)
                    .into_iter()
                    .map(|mut package| {
                        package.id = plugin_name(&package.id);
                        package
                    })
                    .collect(),
            })
        })
    }

    fn icon(
        &self,
        name: &str,
        version: &str,
        local: &dyn Fn(&str, &str) -> Option<Vec<u8>>,
    ) -> Result<Option<Vec<u8>>, ExtensionsClientError> {
        let id = package_id(name)?;
        let release = self.with_catalog(CatalogRead::PreferCache, |catalog| {
            catalog.resolve(&id, Some(version))
        })?;
        let Some(path) = &release.manifest.icon else {
            return Ok(None);
        };
        release.target.icon(self.source.config(), || {
            local(&release.target.package().digest, path)
        })
    }

    fn get(&self, request: GetPackageRequest) -> Result<PackageDetails, ExtensionsClientError> {
        self.get_with_cache(request, &|_| false)
    }

    fn get_with_cache(
        &self,
        request: GetPackageRequest,
        cached: &dyn Fn(&str) -> bool,
    ) -> Result<PackageDetails, ExtensionsClientError> {
        let package_id = package_id(&request.package_id)?;
        let mode = if request.force_refresh {
            CatalogRead::Refresh
        } else {
            CatalogRead::PreferCache
        };
        let release = self.with_catalog(mode, |catalog| {
            catalog.resolve(&package_id, request.version.as_deref())
        })?;
        // Hashing cached archives must not block unrelated catalog reads.
        let mut details = release.details(self.source.config());
        details.package.id = plugin_name(&details.package.id);
        details.download_size_bytes = if details
            .capabilities
            .iter()
            .any(|c| c.kind == crate::CapabilityKind::Mcp)
        {
            release.target.download_size(cached)
        } else {
            details.archive_size_bytes
        };
        Ok(details)
    }

    fn download(
        &self,
        request: DownloadPackageRequest,
    ) -> Result<Box<dyn ExtensionPackagePayload>, ExtensionsClientError> {
        let package_id = package_id(&request.package_id)?;
        self.with_catalog(CatalogRead::Refresh, |catalog| {
            let release = catalog.resolve(&package_id, request.version.as_deref())?;
            Ok(Box::new(self.source.materialize(&release.target)?)
                as Box<dyn ExtensionPackagePayload>)
        })
    }
}

// Bind an offset to the exact query and verified metadata. A refreshed catalog invalidates old pages
// rather than letting additions or removals silently skip or repeat packages.
fn catalog_page(
    request: &crate::SearchPackagesPageRequest,
    packages: Vec<crate::PackageSummary>,
    identities: &[crate::PackageRef],
) -> Result<crate::SearchPackagesPageResult, ExtensionsClientError> {
    let limit = request
        .search
        .limit
        .filter(|limit| (1..=200).contains(limit))
        .ok_or_else(|| ExtensionsClientError::invalid_request("invalid page size"))?;
    let bytes = serde_json::to_vec(&(&request.source_id, &request.search, &packages, identities))
        .map_err(|_| ExtensionsClientError::unavailable())?;
    let fingerprint = format!("{:x}", Sha256::digest(bytes));
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| ExtensionsClientError::unavailable())?
        .as_secs();
    let (offset, expires) = match request.cursor.as_deref() {
        None => (0, now + 1800),
        Some(cursor) => {
            let parts = cursor.split(':').collect::<Vec<_>>();
            let invalid = || {
                ExtensionsClientError::invalid_request(
                    "catalog cursor is invalid or expired; start a new query",
                )
            };
            if parts.len() != 3 || parts[0] != fingerprint {
                return Err(invalid());
            }
            let offset = parts[1].parse::<usize>().map_err(|_| invalid())?;
            let expires = parts[2].parse::<u64>().map_err(|_| invalid())?;
            if expires <= now || expires > now + 1800 || offset == 0 || offset >= packages.len() {
                return Err(invalid());
            }
            (offset, expires)
        }
    };
    let total = packages.len();
    let next = offset.saturating_add(limit).min(total);
    Ok(crate::SearchPackagesPageResult {
        packages: packages.into_iter().skip(offset).take(limit).collect(),
        total,
        next_cursor: (next < total).then(|| format!("{fingerprint}:{next}:{expires}")),
    })
}

pub(super) fn plugin_name(package_id: &str) -> String {
    package_id.replace('/', ".")
}

fn package_id(plugin_name: &str) -> Result<String, ExtensionsClientError> {
    let (publisher, name) = plugin_name.split_once('.').ok_or_else(|| {
        ExtensionsClientError::invalid_request(
            "this registry requires a publisher-qualified plugin name",
        )
    })?;
    ash_utils_plugins::PluginPackageId::new(format!("{publisher}/{name}"))
        .map(|id| id.to_string())
        .map_err(|_| ExtensionsClientError::invalid_request("invalid registry plugin name"))
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;

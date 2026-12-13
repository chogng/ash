//! Loads plugin manifests and prepares immutable package contents for Ash.
//! The caller owns source trust, installation records, activation and leases.

mod artifact;
mod digest;
mod manifest;
mod plugin_bundle_archive;
mod remote_bundle;
mod snapshot;
mod store;

#[cfg(test)]
mod test_support;

pub use artifact::ArtifactError;
pub use artifact::ArtifactStore;
pub use manifest::LocalPluginCatalog;
pub use manifest::LocalPluginPackage;
pub use manifest::PackageFileStats;
pub use manifest::PluginPackageSource;
pub use plugin_bundle_archive::MAX_ARCHIVE_BYTES;
pub use remote_bundle::PluginArchive;
pub use remote_bundle::RemoteBundle;
pub use store::InstalledPluginPackage;
pub use store::PluginPackageStore;

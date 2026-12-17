use std::fs;
use std::path::Path;

use ash_plugin::PluginError;
use ash_plugin::PluginErrorKind;
use ash_plugin::PluginPackageDigest;
use ash_utils_plugins::plugin_namespace::PLUGIN_MANIFEST_PATH;
use tempfile::TempDir;

use crate::ArtifactError;
use crate::LocalPluginPackage;
use crate::PackageFileStats;
use crate::artifact::verify_payload;
use crate::digest::MAX_PACKAGE_FILES;
use crate::digest::MAX_PACKAGE_TOTAL_BYTES;
use crate::digest::PackageLayout;
use crate::digest::scan_and_digest;
use crate::plugin_bundle_archive;
use crate::snapshot::copy_package_tree;

/// The same bounded extraction backs both upload formats. A local manifest
/// always selects the local authority, even when its contents are invalid.
pub struct PluginArchive(TempDir);

impl PluginArchive {
    pub fn unpack(bytes: &[u8]) -> Result<Self, PluginError> {
        let invalid = || PluginError::new(PluginErrorKind::PackageUnsafe, "invalid Plugin archive");
        let staging = tempfile::tempdir().map_err(|_| invalid())?;
        plugin_bundle_archive::extract(bytes, &staging.path().join("contents"))
            .map_err(|_| invalid())?;
        Ok(Self(staging))
    }

    /// Resolve a private unpacked service root only after verifying the entire tree.
    pub fn verified_service_root(
        &self,
        expected: [u8; 32],
    ) -> Result<std::path::PathBuf, ArtifactError> {
        let root = self
            .0
            .path()
            .canonicalize()
            .map_err(|_| ArtifactError::Storage)?
            .join("contents");
        if crate::service_package_digest(&root).map_err(|_| ArtifactError::Untrusted)? != expected {
            return Err(ArtifactError::Untrusted);
        }
        Ok(root)
    }

    pub fn local_package(&self) -> Result<Option<LocalPluginPackage>, PluginError> {
        let root = self.0.path().join("contents");
        if !root.join(PLUGIN_MANIFEST_PATH).try_exists().map_err(|_| {
            PluginError::new(
                PluginErrorKind::PackageUnsafe,
                "cannot read Plugin manifest",
            )
        })? {
            return Ok(None);
        }
        LocalPluginPackage::load(root).map(Some)
    }

    /// The caller must bind the digest to trusted, external release metadata
    /// before the bundle can be handed to the installation manager.
    pub fn into_bundle(self) -> Result<(PluginPackageDigest, RemoteBundle), ArtifactError> {
        let scanned = scan_and_digest(&self.0.path().join("contents"), PackageLayout::Extension)
            .map_err(|_| ArtifactError::Untrusted)?;
        Ok((
            scanned.digest,
            RemoteBundle {
                staging: self.0,
                stats: scanned.stats,
            },
        ))
    }
}

/// An unpacked registry target. Its private staging tree lives as long
/// as the download and is never handed to a runtime.
pub struct RemoteBundle {
    staging: TempDir,
    stats: PackageFileStats,
}

impl PackageFileStats {
    /// Checks the signed catalog bounds before downloading an Extensions target.
    pub fn for_archive(file_count: u64, total_bytes: u64) -> Result<Self, ArtifactError> {
        if !(1..=MAX_PACKAGE_FILES).contains(&file_count)
            || !(1..=MAX_PACKAGE_TOTAL_BYTES).contains(&total_bytes)
        {
            return Err(ArtifactError::Untrusted);
        }
        Ok(Self {
            file_count,
            total_bytes,
        })
    }
}

impl RemoteBundle {
    /// The provider verifies the compressed bytes against the signed target.
    /// Bind the expanded contents to that target before publishing its cache.
    pub fn unpack(
        cache_root: &Path,
        bytes: &[u8],
        digest: &str,
        stats: PackageFileStats,
    ) -> Result<Self, ArtifactError> {
        let staging = tempfile::Builder::new()
            .prefix(".remote-package-")
            .tempdir_in(cache_root)
            .map_err(|_| ArtifactError::Storage)?;
        let root = staging.path().join("contents");
        plugin_bundle_archive::extract(bytes, &root)?;
        verify_payload(&root, digest, stats)?;
        Ok(Self { staging, stats })
    }

    pub fn stats(&self) -> PackageFileStats {
        self.stats
    }

    /// Copy only into an empty manager-owned directory. The artifact store
    /// checks the copied tree again before promotion.
    pub fn copy_to(&self, destination: &Path) -> Result<(), ArtifactError> {
        let metadata = fs::symlink_metadata(destination).map_err(|_| ArtifactError::Storage)?;
        if !metadata.is_dir()
            || fs::read_dir(destination)
                .map_err(|_| ArtifactError::Storage)?
                .next()
                .is_some()
        {
            return Err(ArtifactError::Storage);
        }
        copy_package_tree(&self.staging.path().join("contents"), destination)
            .map_err(|_| ArtifactError::Storage)
    }
}

#[cfg(test)]
#[path = "remote_bundle_tests.rs"]
mod tests;

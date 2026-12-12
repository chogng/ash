use std::fs;
use std::path::Path;

use tempfile::TempDir;

use crate::ArtifactError;
use crate::PackageFileStats;
use crate::artifact::verify_payload;
use crate::digest::MAX_PACKAGE_FILES;
use crate::digest::MAX_PACKAGE_TOTAL_BYTES;
use crate::plugin_bundle_archive;
use crate::snapshot::copy_package_tree;

/// An unpacked, verified registry target. Its private staging tree lives as long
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

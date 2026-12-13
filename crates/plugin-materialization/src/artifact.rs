use std::fs;
use std::io::Read;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;

use ash_plugin::PluginPackageDigest;
use ash_utils_path::CanonicalPathRoot;
use ash_utils_path::NoSymlinkPathStatus;

use crate::PackageFileStats;
use crate::digest::MAX_PACKAGE_FILE_BYTES;
use crate::digest::PackageLayout;
use crate::digest::scan_and_digest;

/// Errors at the boundary between an Extensions provider and immutable storage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactError {
    Storage,
    Untrusted,
}

/// Content-addressed files shared by installations of the same Extensions payload.
pub struct ArtifactStore {
    boundary: CanonicalPathRoot,
}

impl ArtifactStore {
    pub fn open(root: &Path) -> Result<Self, ArtifactError> {
        fs::create_dir_all(root).map_err(|_| ArtifactError::Storage)?;
        if !fs::symlink_metadata(root)
            .map_err(|_| ArtifactError::Storage)?
            .is_dir()
        {
            return Err(ArtifactError::Storage);
        }
        let root = root.canonicalize().map_err(|_| ArtifactError::Storage)?;
        let boundary = CanonicalPathRoot::new(root).map_err(|_| ArtifactError::Storage)?;
        Ok(Self { boundary })
    }

    /// Recheck the provider's exact content and statistics even if another writer
    /// published this digest first. Only a cache miss invokes the staging callback.
    pub fn materialize<E: From<ArtifactError>>(
        &self,
        digest: &str,
        stats: PackageFileStats,
        stage: impl FnOnce(&Path) -> Result<(), E>,
    ) -> Result<(), E> {
        let destination = self.object_path(digest)?;
        if self.status(&destination)? == NoSymlinkPathStatus::Existing {
            return verify_existing(&destination, digest, stats).map_err(E::from);
        }
        let staging = tempfile::Builder::new()
            .prefix(".artifact-")
            .tempdir_in(self.boundary.path())
            .map_err(|_| ArtifactError::Storage)?;
        stage(staging.path())?;
        verify_payload(staging.path(), digest, stats)?;
        if fs::rename(staging.path(), &destination).is_err() {
            self.require_existing(&destination)?;
            verify_existing(&destination, digest, stats)?;
        }
        Ok(())
    }

    pub fn contains_entry(&self, digest: &str, relative: &str) -> Result<bool, ArtifactError> {
        let path = self.entry_path(digest, relative)?;
        Ok(self.status(&path)? == NoSymlinkPathStatus::Existing)
    }

    pub fn read_file(&self, digest: &str, relative: &str) -> Result<Vec<u8>, ArtifactError> {
        let path = self.entry_path(digest, relative)?;
        self.require_existing(&path)?;
        let metadata = fs::symlink_metadata(&path).map_err(|_| ArtifactError::Storage)?;
        if !metadata.is_file() || metadata.len() > MAX_PACKAGE_FILE_BYTES {
            return Err(ArtifactError::Storage);
        }
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        fs::File::open(path)
            .and_then(|file| {
                file.take(MAX_PACKAGE_FILE_BYTES + 1)
                    .read_to_end(&mut bytes)
            })
            .map_err(|_| ArtifactError::Storage)?;
        if bytes.len() as u64 != metadata.len() {
            return Err(ArtifactError::Storage);
        }
        Ok(bytes)
    }

    pub fn verified_path(&self, digest: &str, relative: &str) -> Result<PathBuf, ArtifactError> {
        let path = self.entry_path(digest, relative)?;
        let root = self.verified_root(digest)?;
        self.require_existing(&path)?;
        let canonical = path.canonicalize().map_err(|_| ArtifactError::Storage)?;
        if !canonical.starts_with(root) {
            return Err(ArtifactError::Storage);
        }
        Ok(canonical)
    }

    pub fn verified_root(&self, digest: &str) -> Result<PathBuf, ArtifactError> {
        let root = self.object_path(digest)?;
        self.require_existing(&root)?;
        inspect(&root, digest).map_err(|_| ArtifactError::Storage)?;
        Ok(root)
    }

    pub fn export_archive(&self, digest: &str) -> Result<Vec<u8>, ArtifactError> {
        let root = self.object_path(digest)?;
        self.require_existing(&root)?;
        crate::plugin_bundle_archive::export(&root, PackageLayout::Extension, digest)
            .map_err(|_| ArtifactError::Untrusted)
    }

    fn object_path(&self, digest: &str) -> Result<PathBuf, ArtifactError> {
        let digest = PluginPackageDigest::new(digest).map_err(|_| ArtifactError::Storage)?;
        let component = digest
            .as_str()
            .strip_prefix("sha256:")
            .expect("validated SHA-256");
        Ok(self.boundary.path().join(component))
    }

    fn entry_path(&self, digest: &str, relative: &str) -> Result<PathBuf, ArtifactError> {
        let path = Path::new(relative);
        if relative.is_empty()
            || path
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err(ArtifactError::Storage);
        }
        Ok(self.object_path(digest)?.join(path))
    }

    fn status(&self, path: &Path) -> Result<NoSymlinkPathStatus, ArtifactError> {
        self.boundary
            .inspect_without_symlinks(path)
            .map_err(|_| ArtifactError::Storage)
    }

    fn require_existing(&self, path: &Path) -> Result<(), ArtifactError> {
        if self.status(path)? != NoSymlinkPathStatus::Existing {
            return Err(ArtifactError::Storage);
        }
        Ok(())
    }
}

fn inspect(root: &Path, digest: &str) -> Result<PackageFileStats, ArtifactError> {
    if !fs::symlink_metadata(root)
        .map_err(|_| ArtifactError::Storage)?
        .is_dir()
    {
        return Err(ArtifactError::Storage);
    }
    let scanned =
        scan_and_digest(root, PackageLayout::Extension).map_err(|_| ArtifactError::Storage)?;
    if scanned.digest.as_str() != digest {
        return Err(ArtifactError::Untrusted);
    }
    Ok(scanned.stats)
}

fn verify_existing(
    root: &Path,
    digest: &str,
    stats: PackageFileStats,
) -> Result<(), ArtifactError> {
    let actual = inspect(root, digest).map_err(|_| ArtifactError::Storage)?;
    if actual != stats {
        return Err(ArtifactError::Untrusted);
    }
    Ok(())
}

pub(crate) fn verify_payload(
    root: &Path,
    digest: &str,
    stats: PackageFileStats,
) -> Result<(), ArtifactError> {
    if inspect(root, digest)? != stats {
        return Err(ArtifactError::Untrusted);
    }
    Ok(())
}

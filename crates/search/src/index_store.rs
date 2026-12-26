#![deny(unsafe_code)]

//! Profile-local storage and cross-process locks for rebuildable indexes.

use std::fs;
use std::fs::File;
use std::fs::OpenOptions;
use std::io;
use std::path::Path;
use std::path::PathBuf;

use ash_file_access::DirId;
use ash_utils_path::CanonicalPathRoot;
use ash_utils_path::NoSymlinkPathError;
use ash_utils_path::NoSymlinkPathStatus;

const INDEXES_DIRECTORY: &str = "indexes";
const LOCKS_DIRECTORY: &str = "locks";
const DIRS_DIRECTORY: &str = "dirs";
const GLOBAL_LOCK_FILE: &str = "indexes.lock";
#[cfg(windows)]
const ERROR_LOCK_VIOLATION: i32 = 33;

/// Result of an explicit index deletion request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ClearOutcome {
    Cleared,
    AlreadyAbsent,
    InUse,
}

/// Profile-local paths and cross-process locks for search indexes.
#[derive(Clone, Debug)]
pub struct IndexStore {
    cache_boundary: CanonicalPathRoot,
    locks_root: PathBuf,
    dirs_root: PathBuf,
}

impl IndexStore {
    /// Opens the index cache under an existing profile directory.
    pub fn open(profile_root: &Path) -> io::Result<Self> {
        let cache_root = profile_root.join("cache");
        let locks_root = cache_root.join(LOCKS_DIRECTORY);
        let dirs_root = cache_root.join(DIRS_DIRECTORY);
        let profile_boundary = CanonicalPathRoot::new(profile_root)?;
        ensure_directory_without_symlinks(&profile_boundary, &cache_root)?;
        let cache_boundary = CanonicalPathRoot::new(&cache_root)?;
        ensure_directory_without_symlinks(&cache_boundary, &locks_root)?;
        ensure_directory_without_symlinks(&cache_boundary, &locks_root.join(DIRS_DIRECTORY))?;
        ensure_directory_without_symlinks(&cache_boundary, &dirs_root)?;
        Ok(Self {
            cache_boundary,
            locks_root,
            dirs_root,
        })
    }

    pub(super) fn acquire(&self, dir: &DirId) -> io::Result<DirIndexLease> {
        let global_lock = self.open_global_lock()?;
        fs2::FileExt::lock_shared(&global_lock.0)?;

        let index_lock = self.open_index_lock(dir)?;
        fs2::FileExt::lock_shared(&index_lock.0)?;

        let directory = self.index_directory(dir);
        ensure_directory_without_symlinks(&self.cache_boundary, &directory)?;
        Ok(DirIndexLease {
            directory,
            _global_lock: global_lock,
            _index_lock: index_lock,
        })
    }

    pub fn clear_index(&self, dir: &DirId) -> io::Result<ClearOutcome> {
        let global_lock = self.open_global_lock()?;
        fs2::FileExt::lock_shared(&global_lock.0)?;

        let index_lock = self.open_index_lock(dir)?;
        if !try_lock_exclusive(&index_lock.0)? {
            return Ok(ClearOutcome::InUse);
        }
        remove_directory(&self.cache_boundary, &self.index_directory(dir))
    }

    pub fn clear_all(&self) -> io::Result<ClearOutcome> {
        let global_lock = self.open_global_lock()?;
        if !try_lock_exclusive(&global_lock.0)? {
            return Ok(ClearOutcome::InUse);
        }
        let outcome = remove_directory(&self.cache_boundary, &self.dirs_root)?;
        ensure_directory_without_symlinks(&self.cache_boundary, &self.dirs_root)?;
        Ok(outcome)
    }

    pub fn index_directory(&self, dir: &DirId) -> PathBuf {
        self.dir_directory(dir).join(INDEXES_DIRECTORY).join("grep")
    }

    fn dir_directory(&self, dir: &DirId) -> PathBuf {
        self.dirs_root.join(dir_digest(dir))
    }

    fn open_global_lock(&self) -> io::Result<FileLock> {
        open_lock_file(
            &self.cache_boundary,
            &self.locks_root.join(GLOBAL_LOCK_FILE),
        )
    }

    fn open_index_lock(&self, dir: &DirId) -> io::Result<FileLock> {
        open_lock_file(
            &self.cache_boundary,
            &self
                .locks_root
                .join(DIRS_DIRECTORY)
                .join(dir_digest(dir))
                .join("grep.lock"),
        )
    }
}

/// Shared lifecycle lock held while an index is open or being rebuilt.
#[derive(Debug)]
pub(super) struct DirIndexLease {
    directory: PathBuf,
    _global_lock: FileLock,
    _index_lock: FileLock,
}

impl DirIndexLease {
    pub fn directory(&self) -> &Path {
        &self.directory
    }
}

#[derive(Debug)]
struct FileLock(File);

impl Drop for FileLock {
    fn drop(&mut self) {
        // fork shares the open file description until exec closes inherited descriptors.
        // Release the lock when its owner finishes, even while a child still has a descriptor.
        let _ = fs2::FileExt::unlock(&self.0);
    }
}

fn dir_digest(dir: &DirId) -> &str {
    dir.as_str()
        .strip_prefix("sha256:")
        .expect("DirId always contains the sha256 prefix")
}

fn open_lock_file(boundary: &CanonicalPathRoot, path: &Path) -> io::Result<FileLock> {
    if let Some(parent) = path.parent() {
        ensure_directory_without_symlinks(boundary, parent)?;
    }
    boundary
        .inspect_without_symlinks(path)
        .map_err(no_symlink_path_error)?;
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .map(FileLock)
}

fn try_lock_exclusive(file: &File) -> io::Result<bool> {
    match fs2::FileExt::try_lock_exclusive(file) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::WouldBlock => Ok(false),
        #[cfg(windows)]
        Err(error) if error.raw_os_error() == Some(ERROR_LOCK_VIOLATION) => Ok(false),
        Err(error) => Err(error),
    }
}

fn remove_directory(boundary: &CanonicalPathRoot, path: &Path) -> io::Result<ClearOutcome> {
    match boundary
        .inspect_without_symlinks(path)
        .map_err(no_symlink_path_error)?
    {
        NoSymlinkPathStatus::Existing => match fs::remove_dir_all(path) {
            Ok(()) => Ok(ClearOutcome::Cleared),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                Ok(ClearOutcome::AlreadyAbsent)
            }
            Err(error) => Err(error),
        },
        NoSymlinkPathStatus::Missing => Ok(ClearOutcome::AlreadyAbsent),
    }
}

fn ensure_directory_without_symlinks(boundary: &CanonicalPathRoot, path: &Path) -> io::Result<()> {
    let status = boundary
        .inspect_without_symlinks(path)
        .map_err(no_symlink_path_error)?;
    if status == NoSymlinkPathStatus::Missing {
        fs::create_dir_all(path)?;
    }
    let status = boundary
        .inspect_without_symlinks(path)
        .map_err(no_symlink_path_error)?;
    if status != NoSymlinkPathStatus::Existing || !fs::symlink_metadata(path)?.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("state path is not a directory: {}", path.display()),
        ));
    }
    Ok(())
}

fn no_symlink_path_error(error: NoSymlinkPathError) -> io::Error {
    let kind = match &error {
        NoSymlinkPathError::Unavailable { source, .. } => source.kind(),
        NoSymlinkPathError::OutsideRoot(_) | NoSymlinkPathError::Symlink(_) => {
            io::ErrorKind::InvalidData
        }
    };
    io::Error::new(kind, error)
}

#[cfg(test)]
#[path = "index_store_tests.rs"]
mod tests;

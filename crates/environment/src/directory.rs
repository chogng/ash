use crate::EnvironmentId;
use ash_utils_absolute_path::AbsolutePathBuf;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use thiserror::Error;

/// Failure to establish or resolve one directory filesystem boundary.
#[derive(Clone, Debug, Eq, Error, PartialEq)]
pub enum DirPathError {
    #[error("directory root does not exist or cannot be resolved: {path}: {message}")]
    RootUnavailable { path: PathBuf, message: String },
    #[error("directory root is not a directory: {}", .0.display())]
    RootNotDirectory(PathBuf),
    #[error("path must be relative and contain no parent, root, or platform prefix: {}", .0.display())]
    InvalidRelativePath(PathBuf),
    #[error("path is outside the directory root: {}", .0.display())]
    OutsideDir(PathBuf),
}

/// File driver for the execution environment hosted by this process.
/// The host binds its environment identity once; callers cannot select an environment per path.
#[derive(Clone, Debug)]
pub struct LocalFileDriver {
    env: EnvironmentId,
}

impl LocalFileDriver {
    pub fn new(env: EnvironmentId) -> Self {
        Self { env }
    }
    pub fn open_directory(&self, path: impl AsRef<Path>) -> Result<Directory, DirPathError> {
        Directory::open(self.env.clone(), path)
    }
}

/// Stable identity and filesystem boundary for one existing directory.
///
/// Identity includes the opened directory object and canonical path. The originally requested path is retained because
/// operating-system watcher events can use a lexical alias such as macOS `/var` while filesystem
/// and Git APIs report `/private/var`. That alias is lexically normalized so observed paths can be
/// matched by prefix, while canonicalization runs on the caller's original spelling so `..` after
/// a symlinked component keeps operating-system semantics.
///
/// On Windows, cap-std holds the root without `FILE_SHARE_DELETE` to protect its path-based
/// directory operations. Renaming or deleting that root is blocked until all handles are dropped.
#[derive(Clone, Debug)]
pub struct Directory {
    handle: Arc<cap_std::fs::Dir>,
    object: [u64; 2],
    writes: Arc<async_lock::Mutex<bool>>,
    active: Arc<std::sync::atomic::AtomicBool>,
    env: EnvironmentId,
    requested: AbsolutePathBuf,
    canonical: PathBuf,
}

impl Directory {
    /// Opens one existing directory and freezes both its requested and canonical namespaces.
    fn open(env: EnvironmentId, path: impl AsRef<Path>) -> Result<Self, DirPathError> {
        let path = path.as_ref();
        let requested = AbsolutePathBuf::resolve_against_current_dir(path).map_err(|error| {
            DirPathError::RootUnavailable {
                path: path.to_path_buf(),
                message: error.to_string(),
            }
        })?;
        let canonical = ash_utils_absolute_path::canonicalize_native(path).map_err(|error| {
            DirPathError::RootUnavailable {
                path: requested.to_path_buf(),
                message: error.to_string(),
            }
        })?;
        let metadata = canonical
            .metadata()
            .map_err(|error| DirPathError::RootUnavailable {
                path: canonical.clone(),
                message: error.to_string(),
            })?;
        if !metadata.is_dir() {
            return Err(DirPathError::RootNotDirectory(canonical));
        }
        let handle = cap_std::fs::Dir::open_ambient_dir(&canonical, cap_std::ambient_authority())
            .map_err(|error| DirPathError::RootUnavailable {
            path: canonical.clone(),
            message: error.to_string(),
        })?;
        let object = object_identity(&handle).map_err(|error| DirPathError::RootUnavailable {
            path: canonical.clone(),
            message: error.to_string(),
        })?;
        Ok(Self {
            handle: Arc::new(handle),
            object,
            writes: directory_write_lock(object),
            active: Arc::new(std::sync::atomic::AtomicBool::new(true)),
            env,
            requested,
            canonical,
        })
    }

    /// Opens one directory in the host-local execution environment.
    pub fn open_local(path: impl AsRef<Path>) -> Result<Self, DirPathError> {
        LocalFileDriver::new(EnvironmentId::local()).open_directory(path)
    }

    pub fn driver(&self) -> LocalFileDriver {
        LocalFileDriver::new(self.env.clone())
    }

    /// Returns the execution environment containing this directory.
    pub fn env(&self) -> &EnvironmentId {
        &self.env
    }

    /// Returns the absolute path supplied by the host before symlink and platform-alias collapse.
    pub fn requested_path(&self) -> &Path {
        self.requested.as_path()
    }

    /// Returns the canonical directory used for identity, containment, and filesystem access.
    pub fn canonical_path(&self) -> &Path {
        &self.canonical
    }

    /// Projects a resolved host path without reopening it or granting access.
    pub fn strip_canonical_prefix<'a>(
        &self,
        path: &'a Path,
    ) -> Result<&'a Path, std::path::StripPrefixError> {
        path_utils::strip_native_prefix(path, &self.canonical)
    }

    /// Physical identity retained while this directory handle remains alive.
    pub fn object_identity(&self) -> [u64; 2] {
        self.object
    }

    /// Checks whether the canonical name still denotes the opened directory object.
    pub fn ensure_current(&self) -> Result<(), DirPathError> {
        let current =
            cap_std::fs::Dir::open_ambient_dir(&self.canonical, cap_std::ambient_authority())
                .and_then(|handle| object_identity(&handle));
        if self.active.load(std::sync::atomic::Ordering::Acquire)
            && current.ok() == Some(self.object)
        {
            Ok(())
        } else {
            self.active
                .store(false, std::sync::atomic::Ordering::Release);
            Err(DirPathError::RootUnavailable {
                path: self.canonical.clone(),
                message: "directory binding changed".into(),
            })
        }
    }

    /// Open handle used for directory-relative I/O; paths must never be reopened ambiently.
    pub fn handle(&self) -> &cap_std::fs::Dir {
        &self.handle
    }

    /// Serializes conditional writes for every handle referring to this physical root.
    pub fn lock_writes(&self) -> std::sync::LockResult<DirectoryWriteGuard> {
        DirectoryWriteGuard::acquire(self.writes.lock_arc_blocking())
    }
    pub async fn lock_writes_async(&self) -> std::sync::LockResult<DirectoryWriteGuard> {
        DirectoryWriteGuard::acquire(self.writes.lock_arc().await)
    }

    /// Resolves an existing relative path after following symlinks and proving containment.
    pub fn resolve_existing(
        &self,
        relative_path: impl AsRef<Path>,
    ) -> Result<PathBuf, DirPathError> {
        let relative_path = relative_path.as_ref();
        let candidate = self.candidate(relative_path)?;
        self.canonical_existing(&candidate)
    }

    /// Resolves a user-supplied absolute or root-relative path within this opened directory.
    ///
    /// Unlike a relative file-operation path, a shell cwd may contain parent segments.
    /// Resolve them on the filesystem before checking containment, including through symlinks.
    pub fn resolve_existing_path(&self, path: impl AsRef<Path>) -> Result<PathBuf, DirPathError> {
        self.ensure_current()?;
        let path = path.as_ref();
        if path.is_absolute() {
            self.canonical_existing(path)
        } else {
            self.canonical_existing(&self.canonical.join(path))
        }
    }

    /// Resolves a relative write target while checking its nearest existing ancestor.
    ///
    /// Allows new files but rejects lexical escapes, dangling links, and symlinks outside the root.
    pub fn resolve_for_write(
        &self,
        relative_path: impl AsRef<Path>,
    ) -> Result<PathBuf, DirPathError> {
        let relative_path = relative_path.as_ref();
        let candidate = self.candidate(relative_path)?;
        let mut existing_parent = candidate.as_path();
        loop {
            match std::fs::symlink_metadata(existing_parent) {
                Ok(_) => break,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    existing_parent = existing_parent.parent().ok_or_else(|| {
                        DirPathError::InvalidRelativePath(relative_path.to_path_buf())
                    })?;
                }
                Err(error) => {
                    return Err(DirPathError::RootUnavailable {
                        path: existing_parent.to_path_buf(),
                        message: error.to_string(),
                    });
                }
            }
        }
        let canonical_parent = ash_utils_absolute_path::canonicalize_native(existing_parent)
            .map_err(|error| DirPathError::RootUnavailable {
                path: existing_parent.to_path_buf(),
                message: error.to_string(),
            })?;
        self.ensure_contained(canonical_parent.clone())?;
        let suffix = candidate
            .strip_prefix(existing_parent)
            .map_err(|_| DirPathError::InvalidRelativePath(relative_path.to_path_buf()))?;
        // Return the actual parent spelling even when the leaf does not exist. Path policy owners
        // must see a symlink's destination instead of a lexical alias that hides a denied subtree.
        if suffix.as_os_str().is_empty() {
            return Ok(canonical_parent);
        }
        Ok(canonical_parent.join(suffix))
    }

    /// Projects an observed absolute path into this directory's relative namespace.
    ///
    /// Both the requested and canonical root aliases are accepted. The method intentionally does
    /// not canonicalize the observed path because removal events commonly refer to paths that no
    /// longer exist.
    pub fn project_observed_path(&self, path: impl AsRef<Path>) -> Option<PathBuf> {
        // Watchers and external editors can report either ordinary or verbatim Windows paths.
        // Simplify only the namespace alias; do not fold `..` or follow links in an observation.
        let path = dunce::simplified(path.as_ref());
        path_utils::strip_native_prefix(path, &self.requested)
            .or_else(|_| self.strip_canonical_prefix(path))
            .ok()
            .map(Path::to_path_buf)
    }

    /// Returns this root relative to an existing canonical ancestor.
    ///
    /// Git uses this result when the directory is nested below a repository worktree.
    pub fn relative_to_existing_ancestor(
        &self,
        ancestor: impl AsRef<Path>,
    ) -> Result<PathBuf, DirPathError> {
        let ancestor = ancestor.as_ref();
        let canonical_ancestor =
            ash_utils_absolute_path::canonicalize_native(ancestor).map_err(|error| {
                DirPathError::RootUnavailable {
                    path: ancestor.to_path_buf(),
                    message: error.to_string(),
                }
            })?;
        path_utils::strip_native_prefix(&self.canonical, &canonical_ancestor)
            .map(Path::to_path_buf)
            .map_err(|_| DirPathError::OutsideDir(canonical_ancestor))
    }

    fn candidate(&self, relative_path: &Path) -> Result<PathBuf, DirPathError> {
        self.ensure_current()?;
        if relative_path.as_os_str().is_empty() {
            return Ok(self.canonical.clone());
        }
        path_utils::join_descendant(&self.canonical, relative_path)
            .map_err(|_| DirPathError::InvalidRelativePath(relative_path.to_path_buf()))
    }

    fn ensure_contained(&self, canonical: PathBuf) -> Result<PathBuf, DirPathError> {
        if self.strip_canonical_prefix(&canonical).is_ok() {
            Ok(canonical)
        } else {
            Err(DirPathError::OutsideDir(canonical))
        }
    }

    fn canonical_existing(&self, candidate: &Path) -> Result<PathBuf, DirPathError> {
        let canonical =
            ash_utils_absolute_path::canonicalize_native(candidate).map_err(|error| {
                DirPathError::RootUnavailable {
                    path: candidate.to_owned(),
                    message: error.to_string(),
                }
            })?;
        self.ensure_contained(canonical)
    }
}

#[cfg(unix)]
fn object_identity(handle: &cap_std::fs::Dir) -> std::io::Result<[u64; 2]> {
    use std::os::unix::fs::MetadataExt;
    let metadata = handle.try_clone()?.into_std_file().metadata()?;
    Ok([metadata.dev(), metadata.ino()])
}

#[cfg(windows)]
fn object_identity(handle: &cap_std::fs::Dir) -> std::io::Result<[u64; 2]> {
    let file = handle.try_clone()?.into_std_file();
    let information = winapi_util::file::information(&file)?;
    Ok([information.volume_serial_number(), information.file_index()])
}

fn directory_write_lock(object: [u64; 2]) -> Arc<async_lock::Mutex<bool>> {
    type Locks = std::collections::BTreeMap<[u64; 2], std::sync::Weak<async_lock::Mutex<bool>>>;
    static LOCKS: std::sync::OnceLock<std::sync::Mutex<Locks>> = std::sync::OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    locks.retain(|_, lock| lock.strong_count() != 0);
    if let Some(lock) = locks.get(&object).and_then(std::sync::Weak::upgrade) {
        return lock;
    }
    let lock = Arc::new(async_lock::Mutex::new(false));
    locks.insert(object, Arc::downgrade(&lock));
    lock
}

/// Preserve poisoning across synchronous and asynchronous directory mutations.
#[derive(Debug)]
pub struct DirectoryWriteGuard(async_lock::MutexGuardArc<bool>);
impl DirectoryWriteGuard {
    fn acquire(guard: async_lock::MutexGuardArc<bool>) -> std::sync::LockResult<Self> {
        if *guard {
            Err(std::sync::PoisonError::new(Self(guard)))
        } else {
            Ok(Self(guard))
        }
    }
}
impl Drop for DirectoryWriteGuard {
    fn drop(&mut self) {
        if std::thread::panicking() {
            *self.0 = true;
        }
    }
}

//! Filesystem location for managed worktrees.

use std::fs::File;
use std::fs::OpenOptions;
use std::io;
use std::path::Path;
use std::path::PathBuf;

/// The resolved root for a managed worktree manager.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorktreeSettings {
    pub root: PathBuf,
}

impl WorktreeSettings {
    /// Uses the Codex Desktop defaults for one Codex home directory.
    pub fn defaults(codex_home: &Path) -> Self {
        Self {
            root: dunce::simplified(&codex_home.join("worktrees")).to_path_buf(),
        }
    }
}

/// Release explicitly so a concurrent fork cannot extend the lease until exec.
#[derive(Debug)]
pub struct WorktreeRootLease(File);

impl Drop for WorktreeRootLease {
    fn drop(&mut self) {
        let _ = fs2::FileExt::unlock(&self.0);
    }
}

/// A profile-wide lease spanning root resolution and checkout creation.
pub fn lock_worktree_creation(profile: &Path) -> io::Result<WorktreeRootLease> {
    let lease = open_root_lock(profile)?;
    fs2::FileExt::try_lock_shared(&lease)?;
    Ok(WorktreeRootLease(lease))
}

/// Excludes checkout creators while the old root is checked and the new root is saved.
pub fn lock_worktree_root_change(profile: &Path) -> io::Result<WorktreeRootLease> {
    let lease = open_root_lock(profile)?;
    fs2::FileExt::try_lock_exclusive(&lease)?;
    Ok(WorktreeRootLease(lease))
}

fn open_root_lock(profile: &Path) -> io::Result<File> {
    // The lock must stay outside the movable worktree directory.
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(profile.join("worktree-root.lock"))
}

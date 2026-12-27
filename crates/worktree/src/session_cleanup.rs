//! Conservative reclamation of session-owned slots. Explicit worktree discard
//! has a separate contract and may intentionally remove outstanding edits.
use super::*;
use std::fs;

impl ManagedDirBinding {
    /// Provision publishes the checkout before Core commits the thread.
    /// Allow in-flight session creation to finish before orphan collection.
    pub fn is_historical_session_slot(&self) -> bool {
        let marker = match self.kind() {
            ManagedDirKind::Git => ".git",
            _ => binding::BINDING_FILENAME,
        };
        fs::symlink_metadata(self.checkout_root().join(marker))
            .and_then(|metadata| metadata.modified())
            .ok()
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age.as_secs() >= 3600)
    }
}

/// Only enumerate the two managed layouts. Checkpoints, staging directories,
/// user-selected project directories and workflow directories are out of scope.
fn directories(root: &Path, width: usize) -> Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        if name.len() == width
            && name.as_encoded_bytes().iter().all(u8::is_ascii_hexdigit)
            && entry.file_type()?.is_dir()
            && dunce::canonicalize(entry.path()).is_ok_and(|p| p == entry.path())
        {
            paths.push(entry.path());
        }
    }
    Ok(paths)
}

impl WorktreeManager {
    /// Find exact owner slots on deletion, or enumerate possible orphans at startup.
    pub fn session_slots(
        &self,
        owners: Option<&[ManagedDirOwner]>,
    ) -> Result<Vec<(Self, PathBuf)>> {
        if !self.settings.root.try_exists()? {
            return Ok(Vec::new());
        }
        let root = dunce::canonicalize(&self.settings.root)?;
        if root != self.settings.root {
            bail!("managed worktree root is redirected");
        }
        let mut managers = vec![self.clone()];
        let alternate = root.join("session-directories");
        if alternate.try_exists()? && dunce::canonicalize(&alternate)? == alternate {
            for path in directories(&alternate, 64)? {
                managers.push(Self {
                    directory_namespace: Some(
                        path.file_name().unwrap().to_string_lossy().into_owned(),
                    ),
                    settings: WorktreeSettings { root: path },
                    git: self.git.clone(),
                });
            }
        }
        let mut slots = Vec::new();
        for manager in managers {
            let root = &manager.settings.root;
            if let Some(owners) = owners {
                for owner in owners {
                    let digest = manager.managed_dir_id(owner);
                    let slot = root.join(&digest[..4]).join(&digest);
                    if dunce::canonicalize(&slot).is_ok_and(|path| path == slot) {
                        slots.push((manager.clone(), slot));
                    }
                }
            } else {
                for bucket in directories(root, 4)? {
                    for slot in directories(&bucket, 64)? {
                        if has_managed_owner_layout(root, &slot) {
                            slots.push((manager.clone(), slot));
                        }
                    }
                }
            }
        }
        Ok(slots)
    }

    /// Never infer ownership from a directory name alone.
    pub async fn session_binding(&self, slot: &Path) -> Result<ManagedDirBinding> {
        if !has_managed_owner_layout(&self.settings.root, slot)
            || dunce::canonicalize(slot)? != slot
        {
            bail!("invalid session slot");
        }
        let receipt = slot.join(binding::BINDING_FILENAME);
        let thread_id = match fs::symlink_metadata(&receipt) {
            Ok(metadata) if metadata.is_file() => {
                let record = binding::read(slot)?;
                if record.prepared_root.is_some() || record.kind == binding::BindingKind::Git {
                    bail!("unexpected session binding");
                }
                record.owner_thread_id
            }
            Err(error)
                if error.kind() == std::io::ErrorKind::NotFound
                    && fs::symlink_metadata(slot.join(".git")).is_ok_and(|m| m.is_file()) =>
            {
                self.owner(slot).await?.context("unowned worktree")?
            }
            _ => bail!("missing session binding"),
        };
        let owner = ManagedDirOwner::Thread { thread_id };
        let digest = self.managed_dir_id(&owner);
        if slot != self.settings.root.join(&digest[..4]).join(&digest) {
            bail!("session slot does not match owner");
        }
        let binding = self.recover(slot, &owner).await?;
        if binding.checkout_root() != slot || binding.prepared_root.is_some() {
            bail!("session slot moved");
        }
        if binding.kind() == ManagedDirKind::Git
            && (!binding.dir().starts_with(slot)
                || !matches!(binding.repositories(), [repo] if repo.worktree_root() == slot))
        {
            bail!("cannot verify a single linked checkout for this slot");
        }
        Ok(binding)
    }

    /// Requires the caller to exclude live owners. Refuse to discard any
    /// working changes, even when the session history has already gone.
    pub async fn cleanup_unused_session(&self, expected: &ManagedDirBinding) -> Result<()> {
        let slot = expected.checkout_root();
        let current = self.session_binding(slot).await?;
        if &current != expected {
            bail!("session binding changed during cleanup");
        }
        match current.kind() {
            ManagedDirKind::Git => self.cleanup_selected_git_checkout(&current, true).await,
            ManagedDirKind::Source => {
                if fs::read_dir(slot)?
                    .collect::<std::io::Result<Vec<_>>>()?
                    .len()
                    != 1
                {
                    bail!("unexpected files alongside source receipt");
                }
                binding::remove_source_binding(slot, current.owner())
            }
            ManagedDirKind::Directory => {
                let record = binding::read(slot)?;
                if record.relative_dir != Path::new("dir")
                    || !record.repositories.is_empty()
                    || record.baseline_tree != current.baseline_tree()
                    || !record.matches_owner(current.owner())
                {
                    bail!("invalid directory copy");
                }
                check_copy(slot, &record)?;
                // Move the checked slot out of circulation before the final
                // comparison. A new checkout at its old path must never be removed.
                let retired =
                    slot.with_file_name(format!(".retiring-{}", current.managed_worktree_id()));
                if fs::symlink_metadata(&retired).is_ok() {
                    bail!("session retirement already in progress");
                }
                fs::rename(slot, &retired)?;
                if let Err(error) = check_copy(&retired, &record) {
                    fs::rename(&retired, slot)?;
                    return Err(error);
                }
                if let Err(error) = fs::remove_dir_all(retired.join("dir")) {
                    fs::rename(&retired, slot)?;
                    return Err(error.into());
                }
                fs::remove_file(retired.join(binding::BINDING_FILENAME))?;
                fs::remove_dir(retired)?;
                Ok(())
            }
        }
    }
}

fn check_copy(slot: &Path, record: &binding::BindingRecord) -> Result<()> {
    let dir = slot.join("dir");
    if dunce::canonicalize(&dir)? != dir
        || !fs::symlink_metadata(&dir)?.is_dir()
        || !fs::symlink_metadata(slot.join(binding::BINDING_FILENAME))?.is_file()
        || binding::read(slot)? != *record
        || fs::read_dir(slot)?
            .collect::<std::io::Result<Vec<_>>>()?
            .len()
            != 2
    {
        bail!("unexpected files or links in managed directory slot");
    }
    let mut digest = Sha256::new();
    visit_directory_entries(&dir, &dir, None, &mut digest)?;
    if format!("{:x}", digest.finalize()) != record.baseline_tree {
        bail!("managed directory contains changes");
    }
    Ok(())
}

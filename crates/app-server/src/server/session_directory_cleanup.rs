//! The profile owns session history. A delete request can arrive through a
//! different window than the one holding the directory and its Windows handles.
use super::AppServer;
use super::git_turn_changes_runtime::GitTurnChangesRuntime;
use ash_protocol::{SessionExecutionTarget, ThreadId};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use worktree::{ManagedDirBinding, ManagedDirOwner, WorktreeManager, WorktreeSettings};

#[cfg(test)]
#[path = "session_directory_cleanup_tests.rs"]
mod tests;

pub(crate) struct ProfileDirectoryCleanup {
    profile: PathBuf,
    runtimes: Mutex<Vec<Weak<GitTurnChangesRuntime>>>,
    swept: tokio::sync::OnceCell<()>,
    gate: tokio::sync::Mutex<()>,
}

impl ProfileDirectoryCleanup {
    pub(crate) fn new(profile: &Path) -> Self {
        Self {
            profile: profile.into(),
            runtimes: Mutex::default(),
            swept: tokio::sync::OnceCell::new(),
            gate: tokio::sync::Mutex::new(()),
        }
    }
}

impl AppServer {
    pub(crate) fn register_directory_runtime(&self) {
        if let (Some(cleanup), Some(runtime)) =
            (&self.session_directory_cleanup, &self.git_turn_changes)
        {
            let mut runtimes = cleanup
                .runtimes
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            runtimes.retain(|runtime| runtime.strong_count() > 0);
            runtimes.push(Arc::downgrade(runtime));
        }
    }

    pub(crate) async fn collect_orphan_directories(&self, opening: Option<&Path>) {
        if let Some(cleanup) = &self.session_directory_cleanup {
            cleanup
                .swept
                .get_or_init(|| async {
                    if let Err(error) = self.collect_unused_slots(cleanup, None, opening).await {
                        log::warn!("Skipped orphan directory collection: {error}");
                    }
                })
                .await;
        }
    }

    pub(super) async fn cleanup_session_directories(&self, deleted: &[ThreadId]) {
        if let Some(cleanup) = &self.session_directory_cleanup
            && let Err(error) = self
                .collect_unused_slots(cleanup, Some(deleted), None)
                .await
        {
            // The history transaction already committed. A later profile start
            // can retry a busy checkout without replaying the deletion.
            log::warn!("Session directory cleanup remains pending: {error}");
        }
    }

    async fn collect_unused_slots(
        &self,
        profile: &ProfileDirectoryCleanup,
        deleted: Option<&[ThreadId]>,
        opening: Option<&Path>,
    ) -> Result<(), String> {
        let _gate = profile.gate.lock().await;
        let _lease =
            worktree::lock_worktree_root_change(&profile.profile).map_err(|e| e.to_string())?;
        let (_, _, manager) = self
            .worktree_storage_settings(&profile.profile)
            .map_err(|_| "worktree settings unavailable")?;
        // A custom root may contain another profile's owners. Only the exact
        // IDs returned by a committed delete authorize cleanup there.
        if deleted.is_none()
            && (self.history_store.is_none()
                || manager.settings() != &WorktreeSettings::defaults(&profile.profile))
        {
            return Ok(());
        }
        let owners = deleted.map(|ids| {
            ids.iter()
                .map(|id| ManagedDirOwner::Thread {
                    thread_id: id.to_string(),
                })
                .collect::<Vec<_>>()
        });
        let slots = manager
            .session_slots(owners.as_deref())
            .map_err(|e| e.to_string())?;
        let mut candidates = Vec::new();
        for (manager, slot) in slots {
            if let Ok(binding) = manager.session_binding(&slot).await {
                candidates.push((manager, binding));
            }
        }
        if candidates.is_empty() && deleted.is_none() {
            return Ok(());
        }
        let runtimes: Vec<_> = profile
            .runtimes
            .lock()
            .map_err(|_| "directory runtime lock poisoned")?
            .iter()
            .filter_map(Weak::upgrade)
            .collect();
        let mut guards = Vec::new();
        for runtime in &runtimes {
            guards.push(runtime.dirs.cleanup_gate.lock().await);
        }
        let catalog = self
            .threads
            .list_thread_catalog()
            .await
            .map_err(|e| e.to_string())?;
        let live: BTreeSet<_> = catalog
            .iter()
            .map(|row| row.thread.thread_id.clone())
            .collect();
        let mut protected = BTreeSet::new();
        if let Some(root) = opening {
            protected.insert(root.to_owned());
        }
        for row in &catalog {
            if let Some(SessionExecutionTarget::Local { root }) = &row.execution_target {
                protected.insert(root.clone());
            }
        }
        for runtime in &runtimes {
            protected.insert(runtime.dirs.root.clone());
            let bindings = runtime
                .dirs
                .bindings
                .read()
                .map_err(|_| "directory binding lock poisoned")?;
            for (id, binding) in bindings.iter() {
                if live.contains(id) || deleted.is_some_and(|ids| !ids.contains(id)) {
                    protected.insert(binding.dir().to_owned());
                    protected.insert(binding.source_directory());
                }
            }
        }
        for (_, binding) in &candidates {
            let ManagedDirOwner::Thread { thread_id } = binding.owner();
            if ThreadId::new(thread_id.clone()).is_ok_and(|id| live.contains(&id)) {
                protected.insert(binding.source_directory());
            }
        }
        let protected: Vec<_> = protected
            .into_iter()
            .map(|path| dunce::canonicalize(&path).unwrap_or(path))
            .collect();
        for (manager, binding) in candidates {
            let ManagedDirOwner::Thread { thread_id } = binding.owner();
            let Ok(owner) = ThreadId::new(thread_id.clone()) else {
                continue;
            };
            if live.contains(&owner)
                || deleted.is_some_and(|ids| !ids.contains(&owner))
                || deleted.is_none() && !binding.is_historical_session_slot()
                || protected
                    .iter()
                    .any(|path| path.starts_with(binding.checkout_root()))
            {
                continue;
            }
            if let Err(error) = retire(&runtimes, &manager, &binding).await {
                log::info!(
                    "Preserved session directory {}: {error}",
                    binding.checkout_root().display()
                );
            }
        }
        // A deleted alias may have used an owner's still-live directory. Drop
        // only that alias's grants and watchers, leaving the shared files alone.
        if let Some(ids) = deleted {
            for runtime in &runtimes {
                for id in ids {
                    if !live.contains(id) && runtime.binding(id).is_some() {
                        runtime.release_switched_directory(id);
                    }
                }
            }
        }
        Ok(())
    }
}

async fn retire(
    runtimes: &[Arc<GitTurnChangesRuntime>],
    manager: &WorktreeManager,
    binding: &ManagedDirBinding,
) -> Result<(), String> {
    for runtime in runtimes {
        let ids = runtime.threads_using(binding);
        if !ids.is_empty() {
            runtime.dirs.release_search(binding.checkout_root())?;
            for id in ids {
                runtime.release_switched_directory(&id);
            }
        }
    }
    manager
        .cleanup_unused_session(binding)
        .await
        .map_err(|error| error.to_string())
}

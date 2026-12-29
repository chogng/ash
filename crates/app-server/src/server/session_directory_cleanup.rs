//! The profile owns session history. A delete request can arrive through a
//! different window than the one holding the directory and its Windows handles.
use super::AppServer;
use super::git_turn_changes_runtime::GitTurnChangesRuntime;
use ash_app_server_protocol::protocol::storage::{
    DirectoryRetentionReason, RetainedDirectory, StorageDiscardDirectoryParams,
};
use ash_protocol::{SessionExecutionTarget, SessionId, ThreadId};
use ash_utils_absolute_path::canonicalize_native;
use ash_utils_path::strip_native_prefix;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use worktree::{
    ManagedDirBinding, ManagedDirKind, ManagedDirOwner, WorktreeManager, WorktreeSettings,
};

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

enum Operation<'a> {
    Sweep,
    Deleted(&'a [ThreadId], &'a str),
    Review(&'a [SessionId]),
    Discard(&'a StorageDiscardDirectoryParams),
}

/// The receipt lives outside the working copy. It is never a substitute for
/// a verified binding or a fresh check of the session catalog.
#[derive(serde::Serialize, serde::Deserialize)]
struct Receipt {
    owner: String,
    path: PathBuf,
    title: String,
}

impl ProfileDirectoryCleanup {
    fn receipt_path(&self, binding: &ManagedDirBinding) -> PathBuf {
        self.profile
            .join("retained-directories")
            .join(format!("{}.json", binding.managed_worktree_id()))
    }

    fn read_title(&self, binding: &ManagedDirBinding) -> Option<String> {
        let receipt: Receipt =
            serde_json::from_slice(&std::fs::read(self.receipt_path(binding)).ok()?).ok()?;
        let ManagedDirOwner::Thread { thread_id } = binding.owner();
        (receipt.owner == *thread_id && receipt.path == binding.checkout_root())
            .then_some(receipt.title)
    }

    fn remember(&self, binding: &ManagedDirBinding, title: &str) -> std::io::Result<()> {
        let ManagedDirOwner::Thread { thread_id } = binding.owner();
        let path = self.receipt_path(binding);
        let parent = path.parent().expect("receipt parent");
        std::fs::create_dir_all(parent)?;
        if canonicalize_native(parent)? != dunce::simplified(parent) {
            return Err(std::io::Error::other("invalid receipt directory"));
        }
        let file = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(
            file.as_file(),
            &Receipt {
                owner: thread_id.clone(),
                path: binding.checkout_root().to_owned(),
                title: title.to_owned(),
            },
        )?;
        file.persist(path)?;
        Ok(())
    }

    fn forget(&self, binding: &ManagedDirBinding) {
        let path = self.receipt_path(binding);
        if let Some(parent) = path.parent()
            && canonicalize_native(parent).is_ok_and(|p| p == dunce::simplified(parent))
            && let Err(error) = std::fs::remove_file(path)
            && error.kind() != std::io::ErrorKind::NotFound
        {
            log::warn!("Could not remove directory receipt: {error}");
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
                    if let Err(error) = self
                        .collect_unused_slots(cleanup, Operation::Sweep, opening)
                        .await
                    {
                        log::warn!("Skipped orphan directory collection: {error}");
                    }
                })
                .await;
        }
    }

    pub(super) async fn cleanup_session_directories(&self, deleted: &[ThreadId], title: &str) {
        if let Some(cleanup) = &self.session_directory_cleanup
            && let Err(error) = self
                .collect_unused_slots(cleanup, Operation::Deleted(deleted, title), None)
                .await
        {
            // The history transaction already committed. A later profile start
            // can retry a busy checkout without replaying the deletion.
            log::warn!("Session directory cleanup remains pending: {error}");
        }
    }

    pub(super) async fn retained_directories(
        &self,
        sessions: &[SessionId],
    ) -> Result<Vec<RetainedDirectory>, String> {
        let profile = self
            .session_directory_cleanup
            .as_ref()
            .ok_or("missing profile")?;
        self.collect_unused_slots(profile, Operation::Review(sessions), None)
            .await
    }

    pub(super) async fn discard_directory(
        &self,
        params: &StorageDiscardDirectoryParams,
    ) -> Result<(), String> {
        let profile = self
            .session_directory_cleanup
            .as_ref()
            .ok_or("missing profile")?;
        if !params.confirmed || params.expected_revision.is_empty() {
            return Err("directory discard requires confirmation".into());
        }
        self.collect_unused_slots(profile, Operation::Discard(params), None)
            .await
            .map(|_| ())
    }

    async fn collect_unused_slots(
        &self,
        profile: &ProfileDirectoryCleanup,
        operation: Operation<'_>,
        opening: Option<&Path>,
    ) -> Result<Vec<RetainedDirectory>, String> {
        let _gate = profile.gate.lock().await;
        let _lease =
            worktree::lock_worktree_root_change(&profile.profile).map_err(|e| e.to_string())?;
        let (_, _, manager) = self
            .worktree_storage_settings(&profile.profile)
            .map_err(|_| "worktree settings unavailable")?;
        let private = manager.settings() == &WorktreeSettings::defaults(&profile.profile);
        let preview = matches!(operation, Operation::Review(ids) if !ids.is_empty());
        let preview_ids;
        let deleted = match operation {
            Operation::Deleted(ids, _) => Some(ids),
            Operation::Review(sessions) if preview => {
                let mut ids = Vec::new();
                for id in sessions {
                    ids.extend(
                        self.threads
                            .session_thread_catalog(id)
                            .await
                            .map_err(|e| e.to_string())?
                            .into_iter()
                            .map(|row| row.thread.thread_id),
                    );
                }
                preview_ids = ids;
                Some(preview_ids.as_slice())
            }
            _ => None,
        };
        if deleted.is_none() && self.history_store.is_none() {
            return Err("missing durable session history".into());
        }
        let mut items = Vec::new();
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
            .filter(|row| {
                !preview || !deleted.is_some_and(|ids| ids.contains(&row.thread.thread_id))
            })
            .map(|row| row.thread.thread_id.clone())
            .collect();
        let mut protected = BTreeSet::new();
        if let Some(root) = opening {
            protected.insert(root.to_owned());
        }
        for row in &catalog {
            if !live.contains(&row.thread.thread_id) {
                continue;
            }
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
            .map(|path| canonicalize_native(&path).unwrap_or(path))
            .collect();
        for (manager, binding) in candidates {
            let ManagedDirOwner::Thread { thread_id } = binding.owner();
            let Ok(owner) = ThreadId::new(thread_id.clone()) else {
                continue;
            };
            if live.contains(&owner) || deleted.is_some_and(|ids| !ids.contains(&owner)) {
                continue;
            }
            // A long Windows child can acquire a verbatim prefix even when its checkout did not.
            let shared = protected
                .iter()
                .any(|path| strip_native_prefix(path, binding.checkout_root()).is_ok());
            if binding.kind() == ManagedDirKind::Source {
                // Only automatic cleanup can remove a source receipt. Its folder is never a discard target.
                if !shared && matches!(operation, Operation::Deleted(..)) {
                    let _ = retire(&runtimes, &manager, &binding).await;
                }
                continue;
            }
            let title = profile.read_title(&binding);
            // A custom root may be shared by several profiles. Never claim an
            // unknown custom slot based on a missing local thread alone.
            if deleted.is_none() && !private && title.is_none() {
                continue;
            }
            let settled = title.is_some() || binding.is_historical_session_slot();
            match operation {
                Operation::Review(_) => {
                    let item =
                        describe(&manager, &binding, title, shared, !preview && settled).await;
                    if !preview || item.reason != DirectoryRetentionReason::Pending {
                        items.push(item);
                    }
                }
                Operation::Discard(params) => {
                    if !shared && settled && display_path(&binding) == Path::new(&params.path) {
                        release(&runtimes, &binding).await?;
                        manager
                            .discard_retained_session(&binding, &params.expected_revision)
                            .await
                            .map_err(|e| e.to_string())?;
                        profile.forget(&binding);
                        return Ok(items);
                    }
                }
                Operation::Sweep | Operation::Deleted(..) => {
                    if matches!(operation, Operation::Sweep) && !settled {
                        continue;
                    }
                    if !shared {
                        match retire(&runtimes, &manager, &binding).await {
                            Ok(()) => {
                                profile.forget(&binding);
                                continue;
                            }
                            Err(error) => log::info!(
                                "Preserved session directory {}: {error}",
                                binding.checkout_root().display()
                            ),
                        }
                    }
                    if let Operation::Deleted(_, title) = operation
                        && let Err(error) = profile.remember(&binding, title)
                    {
                        log::warn!("Could not record retained directory title: {error}");
                    }
                }
            }
        }
        if matches!(operation, Operation::Discard(_)) {
            return Err("retained directory is no longer eligible for removal".into());
        }
        // A deleted alias may have used an owner's still-live directory. Drop
        // only that alias's grants and watchers, leaving the shared files alone.
        if let Operation::Deleted(ids, _) = operation {
            for runtime in &runtimes {
                for id in ids {
                    if !live.contains(id) && runtime.binding(id).is_some() {
                        runtime.release_switched_directory(id);
                    }
                }
            }
        }
        Ok(items)
    }
}

fn display_path(binding: &ManagedDirBinding) -> &Path {
    if binding.kind() == ManagedDirKind::Git {
        binding.checkout_root()
    } else {
        binding.dir()
    }
}

async fn describe(
    manager: &WorktreeManager,
    binding: &ManagedDirBinding,
    title: Option<String>,
    shared: bool,
    allow_discard: bool,
) -> RetainedDirectory {
    let mut item = RetainedDirectory {
        title,
        path: display_path(binding).to_string_lossy().into_owned(),
        git: binding.kind() == ManagedDirKind::Git,
        reason: if shared {
            DirectoryRetentionReason::Shared
        } else {
            DirectoryRetentionReason::Unavailable
        },
        size_bytes: None,
        changes: Vec::new(),
        truncated: false,
        discard_revision: None,
    };
    if let Ok(state) = manager.inspect_session_slot(binding).await {
        item.size_bytes = Some(state.bytes);
        item.changes = state.paths;
        item.truncated = state.truncated;
        if !shared && state.can_discard {
            item.reason = if state.changed {
                DirectoryRetentionReason::Changes
            } else {
                DirectoryRetentionReason::Pending
            };
            item.discard_revision = allow_discard.then_some(state.revision);
        }
    }
    item
}

async fn retire(
    runtimes: &[Arc<GitTurnChangesRuntime>],
    manager: &WorktreeManager,
    binding: &ManagedDirBinding,
) -> Result<(), String> {
    release(runtimes, binding).await?;
    manager
        .cleanup_unused_session(binding)
        .await
        .map_err(|error| error.to_string())
}

async fn release(
    runtimes: &[Arc<GitTurnChangesRuntime>],
    binding: &ManagedDirBinding,
) -> Result<(), String> {
    for runtime in runtimes {
        let ids = runtime.threads_using(binding);
        if !ids.is_empty() {
            runtime.dirs.release_search(binding.checkout_root())?;
            for id in ids {
                runtime.shutdown_watchers(&id).await;
                runtime.unbind_directory(&id);
            }
        }
    }
    Ok(())
}

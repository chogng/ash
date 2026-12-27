use super::environment_runtime::EnvironmentRuntime;
use super::environment_runtime::language_roots_for;
use super::language_runtime::AppServerLanguageRuntime;
use crate::dir_grants::DirGrants;
use ash_config::ConfigStore;
use ash_file_access::{Dir, DirId};
use ash_hooks::DeclarativeHookRuntime;
use ash_protocol::{SessionId, ThreadId, ThreadOrigin, WorkspaceCheckpoint};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock, Weak};
use worktree::{ManagedDirBinding, WorktreeManager, WorktreeSettings};

/// Only the explicit worktree fork becomes the root of a new Session. A message
/// fork carries its history boundary but no file snapshot to restore.
pub(super) fn shared_fork_parent<'a>(
    thread: &ThreadId,
    session: &SessionId,
    origin: &'a ThreadOrigin,
) -> Option<&'a ThreadId> {
    if thread.as_str() == session.as_str() {
        return None;
    }
    match origin {
        ThreadOrigin::Fork {
            parent_thread_id, ..
        }
        | ThreadOrigin::Message {
            parent_thread_id,
            workspace: WorkspaceCheckpoint::NoFiles,
            ..
        } => Some(parent_thread_id),
        _ => None,
    }
}

/// App Server composition of Thread directory bindings and their local execution services.
pub(super) struct ThreadDirs {
    pub(super) root: PathBuf,
    pub(super) id: DirId,
    pub(super) worktrees: WorktreeManager,
    pub(super) switched_worktrees: WorktreeManager,
    config: Arc<ConfigStore>,
    default_worktree_root: PathBuf,
    profile_root: PathBuf,
    pub(super) runtime: tokio::runtime::Handle,
    pub(super) bindings: RwLock<BTreeMap<ThreadId, ManagedDirBinding>>,
    pub(super) cleanup_gate: tokio::sync::Mutex<()>,
    pub(super) file_access: Arc<DirGrants>,
    pub(super) hooks: Arc<DeclarativeHookRuntime>,
    // The runtime's Turn executor retains this directory owner as its observer. Keep the reverse
    // link weak so disposing the environment also drops its search registrations and processes.
    environment_runtime: Weak<RwLock<EnvironmentRuntime>>,
    language: Weak<Mutex<AppServerLanguageRuntime>>,
}

impl ThreadDirs {
    pub(super) async fn open(
        runtime: tokio::runtime::Handle,
        profile_root: &Path,
        dir_root: &Path,
        config: &Arc<ConfigStore>,
        file_access: Arc<DirGrants>,
        hooks: Arc<DeclarativeHookRuntime>,
        environment_runtime: Weak<RwLock<EnvironmentRuntime>>,
        language: Weak<Mutex<AppServerLanguageRuntime>>,
        threads: &ash_core::ThreadController,
    ) -> Result<Arc<Self>, String> {
        let dir = Dir::open_local(dir_root).map_err(|error| error.to_string())?;
        let desktop = config
            .read_snapshot_async()
            .await
            .map_err(|error| error.to_string())?
            .values
            .desktop;
        let preferences = ash_config::WorktreePreferences::from_desktop(&desktop)
            .map_err(|error| error.to_string())?;
        let mut settings = WorktreeSettings::defaults(profile_root);
        let default_worktree_root = settings.root.clone();
        settings.root = preferences
            .root
            .unwrap_or_else(|| default_worktree_root.clone());
        let worktrees = WorktreeManager::new(settings);
        let switched_worktrees = worktrees.for_session_directory(dir.id().as_str());
        let mut recovered = Vec::new();
        for manager in [&worktrees, &switched_worktrees] {
            recovered.extend(
                manager
                    .recover_threads(dir.canonical_path(), dir.id().as_str())
                    .await
                    .map_err(|error| format!("cannot recover Thread worktrees: {error}"))?,
            );
        }
        let bindings = recovered
            .into_iter()
            .map(|(thread_id, binding)| {
                ThreadId::new(thread_id)
                    .map(|thread_id| (thread_id, binding))
                    .map_err(|error| error.to_string())
            })
            .collect::<Result<BTreeMap<_, _>, _>>()?;
        let catalog = threads
            .list_thread_catalog()
            .await
            .map_err(|error| error.to_string())?
            .into_iter()
            .map(|thread| (thread.thread.thread_id.clone(), thread))
            .collect::<BTreeMap<_, _>>();
        let mut bindings = bindings;
        bindings.retain(|thread, binding| {
            let switched = binding
                .checkout_root()
                .starts_with(&switched_worktrees.settings().root);
            match catalog.get(thread).map(|record| &record.execution_target) {
                Some(Some(ash_protocol::SessionExecutionTarget::Local { root })) => {
                    root == dir.canonical_path()
                }
                _ => !switched,
            }
        });
        // Older forks have their own checkout, which may contain uncommitted edits.
        // Only fill missing bindings, walking outwards from every recovered owner.
        let mut children = BTreeMap::<_, Vec<_>>::new();
        for (id, record) in &catalog {
            if let Some(parent) = shared_fork_parent(id, &record.session_id, &record.binding.origin)
                && let Some(source) = catalog.get(parent)
                && source.session_id == record.session_id
                && source.execution_target == record.execution_target
                && !bindings.contains_key(id)
            {
                children.entry(parent).or_default().push(id);
            }
        }
        let mut pending = bindings.keys().cloned().collect::<Vec<_>>();
        while let Some(parent) = pending.pop() {
            if let Some(forks) = children.remove(&parent) {
                for id in forks {
                    bindings.insert(id.clone(), bindings[&parent].clone());
                    pending.push(id.clone());
                }
            }
        }
        for (thread_id, binding) in &bindings {
            let root = Dir::open_local(binding.dir()).map_err(|error| error.to_string())?;
            hooks
                .bind_thread_dir(thread_id.clone(), root.clone())
                .map_err(|error| error.to_string())?;
            file_access.bind_managed_thread_dir(thread_id.clone(), root, binding.kind());
        }
        let has_recovered_bindings = !bindings.is_empty();
        let dirs = Arc::new(Self {
            root: dir.canonical_path().to_path_buf(),
            id: dir.id(),
            worktrees,
            config: config.clone(),
            default_worktree_root,
            profile_root: profile_root.to_path_buf(),
            switched_worktrees,
            runtime,
            bindings: RwLock::new(bindings),
            cleanup_gate: tokio::sync::Mutex::new(()),
            file_access,
            hooks,
            environment_runtime,
            language,
        });
        if has_recovered_bindings {
            dirs.refresh_language_roots();
        }
        Ok(dirs)
    }

    pub(super) fn worktree_preferences(&self) -> Result<ash_config::WorktreePreferences, String> {
        let snapshot = self
            .config
            .read_snapshot()
            .map_err(|error| error.to_string())?;
        ash_config::WorktreePreferences::from_desktop(&snapshot.values.desktop)
            .map_err(|error| error.to_string())
    }

    pub(super) fn worktree_creation_preferences(
        &self,
    ) -> Result<(worktree::WorktreeRootLease, ash_config::WorktreePreferences), String> {
        let lease = worktree::lock_worktree_creation(&self.profile_root)
            .map_err(|error| format!("Cannot acquire worktree creation lease: {error}"))?;
        let preferences = self.worktree_preferences()?;
        if preferences
            .root
            .as_ref()
            .unwrap_or(&self.default_worktree_root)
            != &self.worktrees.settings().root
        {
            return Err("Restart the App Server to use the new worktree root".into());
        }
        Ok((lease, preferences))
    }

    pub(super) fn manager_for(&self, binding: &ManagedDirBinding) -> &WorktreeManager {
        if binding
            .checkout_root()
            .starts_with(&self.switched_worktrees.settings().root)
        {
            &self.switched_worktrees
        } else {
            &self.worktrees
        }
    }

    pub(super) fn release_search(&self, checkout_root: &Path) -> Result<(), String> {
        let search = self.environment_runtime.upgrade().and_then(|runtime| {
            runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .workspace
                .search
                .clone()
        });
        if let Some(search) = search {
            crate::host_runtime::blocking(|| {
                search.release_directory(
                    checkout_root,
                    &ash_async_utils::CancellationSource::new().token(),
                )
            })
            .map_err(|error| error.to_string())?;
        }
        Ok(())
    }

    pub(super) fn binding(&self, thread_id: &ThreadId) -> Option<ManagedDirBinding> {
        self.bindings
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(thread_id)
            .cloned()
    }

    pub(super) fn bind_services(
        &self,
        thread_id: &ThreadId,
        binding: &ManagedDirBinding,
    ) -> Result<(), String> {
        let root = Dir::open_local(binding.dir()).map_err(|error| error.to_string())?;
        self.hooks
            .bind_thread_dir(thread_id.clone(), root.clone())
            .map_err(|error| error.to_string())?;
        self.file_access
            .bind_managed_thread_dir(thread_id.clone(), root, binding.kind());
        self.refresh_language_roots();
        Ok(())
    }

    pub(super) fn unbind_services(&self, thread_id: &ThreadId) {
        self.file_access.unbind_thread_dir(thread_id);
        self.hooks.unbind_thread_dir(thread_id);
        self.refresh_language_roots();
    }

    fn refresh_language_roots(&self) {
        if let (Some(environment), Some(language)) =
            (self.environment_runtime.upgrade(), self.language.upgrade())
        {
            let environment = environment
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            language
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .retain_dir_roots(language_roots_for(&environment));
        }
    }
}

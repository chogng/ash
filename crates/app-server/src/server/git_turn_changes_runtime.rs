use super::fs_watcher::FileSystemWatcher;
use super::fs_watcher::ManagedWatchers;
use super::git_turn_changes_commit::spawn_commit_job;
use super::git_turn_changes_message::selected_message_model;
use super::git_turn_changes_message::spawn_message_job;
use super::thread_dirs::ThreadDirs;
use super::update_broker::UpdateBroker;
use ash_app_server_protocol::protocol::turn_changes::ChangeSetId as ChangeSetIdDto;
use ash_app_server_protocol::protocol::turn_changes::ThreadDirBinding;
use ash_app_server_protocol::protocol::turn_changes::ThreadWorktreeRepositoryBindingDto;
use ash_app_server_protocol::protocol::turn_changes::TurnChangeCaptureStateDto;
use ash_app_server_protocol::protocol::turn_changes::TurnChangeCommitStateDto;
use ash_app_server_protocol::protocol::turn_changes::TurnChangeFileStatisticsDto;
use ash_app_server_protocol::protocol::turn_changes::TurnChangeMessageStateDto;
use ash_app_server_protocol::protocol::turn_changes::TurnChangeSetSummary;
use ash_app_server_protocol::protocol::turn_changes::TurnChangeTerminalStateDto;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesChanged;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesMutationResult;
use ash_config::ConfigStore;
use ash_core::ThreadController;
use ash_file_access::Permission;
use ash_protocol::CommandId;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ToolCallId;
use ash_protocol::TurnId;
use ash_state::SqliteTurnChangeStore;
use ash_state::TurnChangeCommandOutcome;
use ash_utils_cache::BlockingLruCache;
use core_api::ModelService;
use git_turn_changes::CaptureState;
use git_turn_changes::CheckpointChanges;
use git_turn_changes::CheckpointComparisonSet;
use git_turn_changes::CommitState;
use git_turn_changes::GitTurnChangeWatcher;
use git_turn_changes::MessageState;
use git_turn_changes::TerminalTurnState;
use git_turn_changes::TurnChangeLedger;
use git_turn_changes::TurnChangeSet;
use git_turn_changes::TurnChangeStore;
use git_turn_changes::WriteLifecycleTracker;
use std::collections::BTreeMap;
use std::num::NonZeroUsize;
use std::path::Path;
use std::sync::Arc;
use std::sync::RwLock;
use tokio::sync::OnceCell;
use worktree::ManagedDirBinding;
use worktree::ManagedDirKind;

type CheckpointDiffKey = (SessionId, ThreadId, Arc<CheckpointComparisonSet>);
type CheckpointDiffCache =
    BlockingLruCache<CheckpointDiffKey, Arc<OnceCell<Arc<CheckpointChanges>>>>;
const CHECKPOINT_DIFF_CACHE_ENTRIES: NonZeroUsize = NonZeroUsize::new(32).unwrap();

#[derive(Debug)]
pub(super) enum CheckpointSummaryError {
    Operation(String),
    RevisionChanged,
}

impl From<String> for CheckpointSummaryError {
    fn from(error: String) -> Self {
        Self::Operation(error)
    }
}

/// Directory runtimes share the profile's change store and checkpoint writer. A refresh
/// from another window must serialize with sealing the same Turn and updating its Git refs.
pub(crate) struct ProfileTurnChanges {
    store: Arc<SqliteTurnChangeStore>,
    ledger: TurnChangeLedger,
}

impl ProfileTurnChanges {
    pub(crate) async fn open(
        executor: &tokio::runtime::Handle,
        database: &Path,
    ) -> Result<Self, String> {
        let store = Arc::new(
            SqliteTurnChangeStore::open(database)
                .await
                .map_err(|error| error.to_string())?,
        );
        let ledger = TurnChangeLedger::start(executor, store.clone());
        Ok(Self { store, ledger })
    }
}

/// App Server adapter from Turn execution events to the Git ChangeSet domain.
pub(super) struct GitTurnChangesRuntime {
    pub(super) background: crate::host_runtime::BackgroundHandle,
    pub(super) weak: std::sync::Weak<Self>,
    pub(super) dirs: Arc<ThreadDirs>,
    pub(super) store: Arc<SqliteTurnChangeStore>,
    pub(super) ledger: TurnChangeLedger,
    pub(super) config: Arc<ConfigStore>,
    pub(super) threads: Arc<ThreadController>,
    pub(super) model: Arc<dyn ModelService>,
    pub(super) updates: Arc<UpdateBroker>,
    pub(super) workflows: Arc<workflows::Store>,
    pub(super) capture_failures: RwLock<BTreeMap<TurnId, String>>,
    pub(super) tool_lifecycles:
        RwLock<BTreeMap<(TurnId, ToolCallId), super::git_turn_changes_observer::ToolLifecycle>>,
    pub(super) tool_result_refreshes: RwLock<BTreeMap<(ThreadId, TurnId, ToolCallId), SessionId>>,
    pub(super) write_lifecycles: WriteLifecycleTracker,
    watchers: RwLock<BTreeMap<ThreadId, crate::host_runtime::Worker>>,
    managed_watchers: ManagedWatchers,
    file_watchers: RwLock<BTreeMap<ThreadId, FileSystemWatcher>>,
    checkpoint_diffs: CheckpointDiffCache,
    pub(super) history_restorations: std::path::PathBuf,
}

/// Callback registries can outlive the App Server; they must not own its directories.
pub(super) struct GitRuntimeHandle(pub(super) std::sync::Weak<GitTurnChangesRuntime>);

impl GitRuntimeHandle {
    pub(super) fn upgrade(&self) -> Result<Arc<GitTurnChangesRuntime>, core_api::CoreError> {
        self.0
            .upgrade()
            .ok_or_else(|| core_api::CoreError::Execution("Thread file owner was disposed".into()))
    }
}

impl Drop for GitTurnChangesRuntime {
    fn drop(&mut self) {
        // File and Hook services can still be retained by callback registries. Their
        // Thread grants belong to this runtime and must release Windows handles now.
        let bindings = self
            .dirs
            .bindings
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for (thread, binding) in bindings.iter() {
            self.dirs.file_access.unbind_thread_dir(thread);
            self.dirs.hooks.unbind_thread_dir(thread);
            if let Err(error) = self.dirs.release_search(binding.checkout_root()) {
                log::warn!("cannot release disposed Thread search directory: {error}");
            }
        }
    }
}

impl GitTurnChangesRuntime {
    pub(super) async fn open(
        changes: &ProfileTurnChanges,
        background: crate::host_runtime::BackgroundHandle,
        config: Arc<ConfigStore>,
        threads: Arc<ThreadController>,
        model: Arc<dyn ModelService>,
        dirs: Arc<ThreadDirs>,
        updates: Arc<UpdateBroker>,
        workflows: Arc<workflows::Store>,
    ) -> Result<Arc<Self>, String> {
        let history_restorations = changes.store.path().with_extension("history-restorations");
        let runtime = Arc::new_cyclic(|weak| Self {
            background,
            weak: weak.clone(),
            dirs: Arc::clone(&dirs),
            store: Arc::clone(&changes.store),
            ledger: changes.ledger.clone(),
            config,
            threads,
            model,
            updates,
            workflows,
            capture_failures: RwLock::new(BTreeMap::new()),
            tool_lifecycles: RwLock::new(BTreeMap::new()),
            tool_result_refreshes: RwLock::new(BTreeMap::new()),
            write_lifecycles: WriteLifecycleTracker::default(),
            watchers: RwLock::new(BTreeMap::new()),
            managed_watchers: ManagedWatchers::default(),
            file_watchers: RwLock::new(BTreeMap::new()),
            checkpoint_diffs: BlockingLruCache::new(CHECKPOINT_DIFF_CACHE_ENTRIES),
            history_restorations,
        });
        let hook_observer = Arc::new(GitRuntimeHandle(Arc::downgrade(&runtime)));
        dirs.hooks.set_execution_observer(hook_observer);
        let bindings = runtime
            .dirs
            .bindings
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        for (thread_id, binding) in &bindings {
            runtime
                .threads
                .install_message_checkpoint_source(thread_id.clone(), runtime.clone())
                .map_err(|error| error.to_string())?;
            runtime.start_file_watcher(thread_id, binding)?;
            if binding.kind() == worktree::ManagedDirKind::Git {
                runtime
                    .refresh_capture_object_locations(thread_id, binding)
                    .await?;
                runtime.start_watcher(thread_id.clone(), [binding.dir().to_path_buf()])?;
            }
        }
        runtime.recover_history_restorations().await?;
        runtime.resume_pending_jobs().await?;
        Ok(runtime)
    }

    pub(super) fn store(&self) -> &Arc<SqliteTurnChangeStore> {
        &self.store
    }

    pub(super) fn binding(&self, thread_id: &ThreadId) -> Option<ManagedDirBinding> {
        self.dirs.binding(thread_id)
    }

    pub(super) fn start_watcher(
        &self,
        thread_id: ThreadId,
        roots: impl IntoIterator<Item = std::path::PathBuf>,
    ) -> Result<(), String> {
        let mut watchers = self
            .watchers
            .write()
            .map_err(|_| "Git Turn change watcher lock poisoned".to_string())?;
        if watchers.contains_key(&thread_id) {
            return Ok(());
        }
        let executor = &self.dirs.runtime;
        let mut watcher = crate::host_runtime::blocking(|| {
            let _guard = executor.enter();
            let backend = self.managed_watchers.git_backend(executor)?;
            GitTurnChangeWatcher::subscribe(&backend, roots.into_iter().collect())
        })?;
        let store = self.store.clone();
        let updates = Arc::clone(&self.updates);
        let ledger = self.ledger.clone();
        let lifecycles = self.write_lifecycles.clone();
        let thread = thread_id.clone();
        let worker = crate::host_runtime::spawn_worker(executor, |stop| async move {
            watcher
                .run(
                    &thread,
                    &ledger,
                    store.as_ref(),
                    &lifecycles,
                    &|records| {
                        publish_records(&updates, records);
                    },
                    stop.cancelled(),
                )
                .await;
            tokio::task::block_in_place(|| drop(watcher));
        });
        watchers.insert(thread_id, worker);
        Ok(())
    }

    pub(super) fn take_watchers(
        &self,
        thread_id: &ThreadId,
    ) -> (
        Option<FileSystemWatcher>,
        Option<crate::host_runtime::Worker>,
    ) {
        let files = self
            .file_watchers
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(thread_id);
        let git = self
            .watchers
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(thread_id);
        (files, git)
    }

    /// Dropping a worker only requests cancellation. Join both workers before
    /// removing their checkout so Windows has released the directory handles.
    pub(super) async fn shutdown_watchers(&self, thread_id: &ThreadId) {
        let (files, git) = self.take_watchers(thread_id);
        if let Some(git) = &git {
            git.cancel();
        }
        if let Some(files) = files {
            files.shutdown().await;
        }
        if let Some(git) = git {
            git.shutdown().await;
        }
    }

    pub(super) fn start_file_watcher(
        &self,
        thread_id: &ThreadId,
        binding: &ManagedDirBinding,
    ) -> Result<(), String> {
        let mut watchers = self
            .file_watchers
            .write()
            .map_err(|_| "Thread file watcher lock poisoned")?;
        if watchers.contains_key(thread_id) {
            return Ok(());
        }
        let dir =
            ash_file_access::Dir::open_local(binding.dir()).map_err(|error| error.to_string())?;
        let id = dir.id().to_string();
        let watcher = FileSystemWatcher::start_for_dir(
            &self.dirs.runtime,
            &self.managed_watchers,
            dir,
            Arc::clone(&self.updates),
            id,
        )
        .map_err(|error| error.to_string())?;
        watchers.insert(thread_id.clone(), watcher);
        Ok(())
    }

    async fn resume_pending_jobs(self: &Arc<Self>) -> Result<(), String> {
        let thread_ids = self
            .dirs
            .bindings
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        for thread_id in thread_ids {
            if self
                .binding(&thread_id)
                .is_some_and(|binding| binding.kind() != worktree::ManagedDirKind::Git)
            {
                continue;
            }
            let records = self
                .store
                .list_for_thread(&thread_id)
                .await
                .map_err(|error| error.to_string())?;
            for record in records {
                if matches!(
                    record.message_state,
                    MessageState::Queued | MessageState::Generating
                ) && !record.files.is_empty()
                {
                    spawn_message_job(
                        &self.background,
                        Arc::clone(&self.store),
                        Arc::clone(&self.threads),
                        Arc::clone(&self.model),
                        Arc::clone(&self.config),
                        self.dirs.id.clone(),
                        Arc::clone(&self.updates),
                        record.change_set_id.clone(),
                    );
                }
            }
            for commit in
                git_turn_changes::TurnCommitStore::list_commits(self.store.as_ref(), &thread_id)
                    .await
                    .map_err(|error| error.to_string())?
            {
                if matches!(
                    commit.state,
                    git_turn_changes::TurnCommitState::Queued
                        | git_turn_changes::TurnCommitState::Publishing
                        | git_turn_changes::TurnCommitState::Recovering { .. }
                        // Older checkout failures may have a journal despite their terminal state.
                        | git_turn_changes::TurnCommitState::Conflict { .. }
                        | git_turn_changes::TurnCommitState::Committed { .. }
                ) {
                    let binding = self
                        .binding(&thread_id)
                        .ok_or("Thread has no directory binding")?;
                    spawn_commit_job(
                        &self.background,
                        Arc::clone(&self.store),
                        Arc::clone(&self.updates),
                        binding,
                        commit.commit_id,
                    );
                }
            }
        }
        Ok(())
    }

    pub(super) fn public_binding(&self, thread_id: &ThreadId) -> Option<ThreadDirBinding> {
        self.binding(thread_id).map(|binding| ThreadDirBinding {
            managed_worktree_id: binding.managed_worktree_id().to_string(),
            source_dir_id: binding.source_dir_id().to_string(),
            repositories: binding
                .repositories()
                .iter()
                .map(|repository| ThreadWorktreeRepositoryBindingDto {
                    repository_id: repository.repository_id().to_string(),
                    target_branch: repository.target_branch().map(ToOwned::to_owned),
                    baseline_object_id: (!repository.target_unborn())
                        .then(|| repository.baseline_tree().to_string()),
                })
                .collect(),
            baseline_summary: match binding.kind() {
                ManagedDirKind::Git => format!(
                    "{} immutable Git repository checkpoint(s)",
                    binding.repositories().len()
                ),
                ManagedDirKind::Directory => "isolated non-Git directory copy".into(),
                ManagedDirKind::Source => "shared project directory".into(),
            },
        })
    }

    /// Projects only a checkout root already inside this Thread's current read scope.
    pub(super) fn readable_worktree_path(&self, thread_id: &ThreadId) -> Option<String> {
        let binding = self.binding(thread_id)?;
        if binding.kind() != ManagedDirKind::Git {
            return None;
        }
        let scope = self
            .dirs
            .file_access
            .thread_scope(thread_id, Permission::ReadFiles)
            .ok()??;
        let authorization = scope.primary();
        if authorization.dir().canonical_path() != binding.dir() {
            return None;
        }
        let root = authorization
            .dir()
            .resolve_existing_path(binding.checkout_root())
            .ok()?;
        if root != binding.checkout_root() {
            return None;
        }
        authorization.ensure_active().ok()?;
        root.to_str().map(ToOwned::to_owned)
    }

    pub(super) async fn list(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
    ) -> Result<Vec<TurnChangeSet>, String> {
        let records = self
            .store
            .list_for_thread(thread_id)
            .await
            .map_err(|error| error.to_string())?;
        if records
            .iter()
            .any(|record| &record.session_id != session_id)
        {
            return Err("Thread change ledger ownership does not match Session".into());
        }
        let mut open_turns = Vec::new();
        for record in &records {
            if record.capture_state == CaptureState::Open && !open_turns.contains(&record.turn_id) {
                open_turns.push(record.turn_id.clone());
            }
        }
        for turn_id in open_turns {
            let refreshed = self
                .ledger
                .refresh_turn(session_id.clone(), thread_id.clone(), turn_id)
                .await
                .map_err(|error| error.to_string())?;
            let changed = refreshed
                .into_iter()
                .filter(|updated| {
                    records
                        .iter()
                        .find(|record| record.change_set_id == updated.change_set_id)
                        .is_none_or(|record| record.revision != updated.revision)
                })
                .collect::<Vec<_>>();
            if !changed.is_empty() {
                self.publish(&changed);
            }
        }
        let visible = self
            .threads
            .read_thread(thread_id)
            .await
            .map_err(|error| error.to_string())?
            .turns
            .into_iter()
            .map(|turn| turn.turn_id)
            .collect::<std::collections::BTreeSet<_>>();
        Ok(self
            .store
            .list_for_thread(thread_id)
            .await
            .map_err(|error| error.to_string())?
            .into_iter()
            .filter(|record| visible.contains(&record.turn_id))
            .collect())
    }

    pub(super) async fn history_files_ready(&self, thread: &ThreadId) -> Result<bool, String> {
        Ok(self
            .store
            .list_for_thread(thread)
            .await
            .map_err(|error| error.to_string())?
            .iter()
            .all(|record| {
                record.capture_state != CaptureState::Open
                    && !matches!(
                        record.commit_state,
                        CommitState::Queued
                            | CommitState::Committing
                            | CommitState::Recovering { .. }
                    )
            }))
    }

    /// Selects endpoints from the canonical history cursor, not the last recorded Turn.
    /// Undo can retain only part of a Turn whose sealed capture is still available for history.
    pub(super) async fn checkpoint_summary(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
        expected_revision: Option<&str>,
    ) -> Result<(Arc<CheckpointChanges>, Vec<String>), CheckpointSummaryError> {
        if self.history_restoration_pending(thread_id)? {
            return Err(CheckpointSummaryError::Operation(
                "Thread file restoration is still pending".into(),
            ));
        }
        let thread = self
            .threads
            .read_thread(thread_id)
            .await
            .map_err(|error| error.to_string())?;
        if &thread.session_id != session_id {
            return Err(CheckpointSummaryError::Operation(
                "Thread change ledger ownership does not match Session".into(),
            ));
        }
        let binding = self
            .binding(thread_id)
            .ok_or_else(|| "Thread directory is unavailable".to_owned())?;
        let records = if binding.kind() == ManagedDirKind::Git {
            self.list(session_id, thread_id).await?
        } else {
            Vec::new()
        };
        let warnings = records
            .iter()
            .filter(|record| record.capture_state != CaptureState::Discarded)
            .flat_map(|record| record.warnings.clone())
            .collect();
        let comparisons = async {
            let git = ash_git::GitClient::system();
            let mut comparisons = Vec::new();
            if binding.kind() != ManagedDirKind::Git {
                return Ok(comparisons);
            }
            for repository in binding.repositories() {
                let latest = thread.turns.iter().rev().find_map(|turn| {
                    records.iter().find(|record| {
                        record.turn_id == turn.turn_id
                            && record.repository_id == repository.repository_id()
                            && record.worktree_root == repository.worktree_root()
                    })
                });
                let restored = match thread.restored_workspace() {
                    Some(ash_protocol::WorkspaceCheckpoint::Git { repositories, .. }) => Some(
                        repositories
                            .iter()
                            .find(|point| point.repository_id == repository.repository_id())
                            .ok_or("Checkpoint repository coverage changed")?,
                    ),
                    Some(ash_protocol::WorkspaceCheckpoint::Unavailable { .. }) => {
                        return Err("Thread checkpoint is unavailable".to_string());
                    }
                    Some(ash_protocol::WorkspaceCheckpoint::Directory { .. }) => {
                        return Err("Thread checkpoint kind changed".to_string());
                    }
                    Some(ash_protocol::WorkspaceCheckpoint::NoFiles) | None => None,
                };
                let after = if matches!(
                    thread.restored_workspace(),
                    Some(ash_protocol::WorkspaceCheckpoint::NoFiles)
                ) || latest
                    .is_some_and(|record| record.capture_state == CaptureState::Discarded)
                {
                    repository.baseline_tree()
                } else if let Some(point) = restored {
                    &point.tree_id
                } else if let Some(record) = latest {
                    if record.capture_state == CaptureState::Incomplete
                        && record.terminal_state.is_none()
                    {
                        return Err("Turn checkpoint capture is incomplete".to_string());
                    }
                    record
                        .after_tree
                        .as_deref()
                        .ok_or("Turn checkpoint capture is pending")?
                } else {
                    repository.baseline_tree()
                };
                let git_directory = if let Some(record) = latest {
                    record.git_common_dir.clone()
                } else if let Some(point) = restored {
                    std::path::PathBuf::from(&point.git_directory)
                } else {
                    git.open_repository(repository.source_repository_root())
                        .await
                        .map_err(|error| error.to_string())?
                        .common_dir()
                        .to_path_buf()
                };
                comparisons.push(git_turn_changes::CheckpointComparison {
                    repository_id: repository.repository_id().to_string(),
                    git_directory,
                    before: ash_git::GitTreeId::new(repository.baseline_tree().to_string())
                        .map_err(|error| error.to_string())?,
                    after: ash_git::GitTreeId::new(after.to_string())
                        .map_err(|error| error.to_string())?,
                });
            }
            Ok(comparisons)
        }
        .await?;
        let inputs = Arc::new(CheckpointComparisonSet::new(thread.sequence, comparisons));
        if expected_revision.is_some_and(|expected| expected != inputs.revision()) {
            return Err(CheckpointSummaryError::RevisionChanged);
        }
        // Resolve current endpoints for every request before consulting the cache. The key
        // also includes Git directories, which can change when capture objects are relocated.
        let computation = self.checkpoint_diffs.get_or_insert_with(
            (session_id.clone(), thread_id.clone(), Arc::clone(&inputs)),
            || Arc::new(OnceCell::new()),
        );
        let result = async {
            computation
                .get_or_try_init(|| async { inputs.summarize().await.map(Arc::new) })
                .await
                .cloned()
        }
        .await
        .map_err(|error| error.to_string())?;
        if self.history_restoration_pending(thread_id)?
            || self
                .threads
                .read_thread(thread_id)
                .await
                .map_err(|error| error.to_string())?
                .sequence
                != thread.sequence
        {
            return Err(CheckpointSummaryError::Operation(
                "Thread history changed while reading changes".into(),
            ));
        }
        Ok((result, warnings))
    }

    pub(super) async fn retry_message(
        self: &Arc<Self>,
        mut record: TurnChangeSet,
        expected_revision: u64,
        command_id: &CommandId,
        fingerprint: &str,
    ) -> Result<TurnChangesMutationResult, String> {
        require_revision(&record, expected_revision)?;
        record.queue_message().map_err(|error| error.to_string())?;
        let response = mutation_result(&[record.clone()]);
        if let Some(replayed) = self
            .apply_command(command_id, fingerprint, &record, &response)
            .await?
        {
            return Ok(replayed);
        }
        self.publish(&[record.clone()]);
        spawn_message_job(
            &self.background,
            Arc::clone(&self.store),
            Arc::clone(&self.threads),
            Arc::clone(&self.model),
            Arc::clone(&self.config),
            self.dirs.id.clone(),
            Arc::clone(&self.updates),
            record.change_set_id.clone(),
        );
        Ok(response)
    }

    pub(super) async fn update_draft(
        &self,
        mut record: TurnChangeSet,
        expected_revision: u64,
        message: String,
        command_id: &CommandId,
        fingerprint: &str,
    ) -> Result<TurnChangesMutationResult, String> {
        require_revision(&record, expected_revision)?;
        record
            .update_draft(message)
            .map_err(|error| error.to_string())?;
        let response = mutation_result(&[record.clone()]);
        if let Some(replayed) = self
            .apply_command(command_id, fingerprint, &record, &response)
            .await?
        {
            return Ok(replayed);
        }
        self.publish(&[record]);
        Ok(response)
    }

    async fn apply_command(
        &self,
        command_id: &CommandId,
        fingerprint: &str,
        record: &TurnChangeSet,
        response: &TurnChangesMutationResult,
    ) -> Result<Option<TurnChangesMutationResult>, String> {
        let response_json = serde_json::to_string(response).map_err(|error| error.to_string())?;
        match self
            .store
            .apply_command(
                command_id.as_str(),
                fingerprint,
                None,
                &[record.clone()],
                &response_json,
            )
            .await
            .map_err(|error| error.to_string())?
        {
            TurnChangeCommandOutcome::Applied => Ok(None),
            TurnChangeCommandOutcome::Replayed(response) => serde_json::from_str(&response)
                .map(Some)
                .map_err(|error| error.to_string()),
        }
    }

    pub(super) fn publish(&self, records: &[TurnChangeSet]) {
        publish_records(&self.updates, records);
    }

    pub(super) async fn commit_message_configured(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> bool {
        let Ok(snapshot) = self.config.read_snapshot_async().await else {
            return false;
        };
        {
            if !snapshot.values.commit_message_enabled {
                return false;
            }
            let Ok(model) =
                selected_message_model(&self.threads, &snapshot.values, thread_id, turn_id).await
            else {
                return false;
            };
            snapshot
                .values
                .commit_messages
                .authorized_model(&self.dirs.id, Some(&model), &snapshot.values.providers)
                .is_some()
        }
    }
}

fn require_revision(record: &TurnChangeSet, expected_revision: u64) -> Result<(), String> {
    if record.revision == expected_revision {
        Ok(())
    } else {
        Err(format!(
            "change-set revision conflict: expected {expected_revision}, actual {}",
            record.revision
        ))
    }
}

fn mutation_result(records: &[TurnChangeSet]) -> TurnChangesMutationResult {
    TurnChangesMutationResult {
        change_sets: records.iter().map(summary).collect(),
    }
}

pub(super) fn publish_records(updates: &UpdateBroker, records: &[TurnChangeSet]) {
    let Some(first) = records.first() else {
        return;
    };
    updates.publish_turn_changes_changed(TurnChangesChanged {
        session_id: first.session_id.clone(),
        thread_id: first.thread_id.clone(),
        change_sets: records.iter().map(summary).collect(),
    });
}

pub(super) fn summary(record: &TurnChangeSet) -> TurnChangeSetSummary {
    let (commit_state, conflict_paths, failure_message, commit_id) = match &record.commit_state {
        CommitState::PartiallyCommitted { .. } => (
            TurnChangeCommitStateDto::PartiallyCommitted,
            Vec::new(),
            None,
            None,
        ),
        CommitState::Idle => (TurnChangeCommitStateDto::Idle, Vec::new(), None, None),
        CommitState::Queued => (TurnChangeCommitStateDto::Queued, Vec::new(), None, None),
        CommitState::Committing => (TurnChangeCommitStateDto::Committing, Vec::new(), None, None),
        CommitState::Recovering {
            commit_id,
            paths,
            error,
        } => (
            TurnChangeCommitStateDto::Recovering,
            paths
                .iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect(),
            error.clone(),
            Some(commit_id.clone()),
        ),
        CommitState::RecoveryUnavailable { paths } => (
            TurnChangeCommitStateDto::RecoveryUnavailable,
            paths
                .iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect(),
            None,
            None,
        ),
        CommitState::Committed { object_id } => (
            TurnChangeCommitStateDto::Committed,
            Vec::new(),
            None,
            Some(object_id.clone()),
        ),
        CommitState::Conflict { paths, message } => (
            TurnChangeCommitStateDto::Conflict,
            paths
                .iter()
                .map(|path| path.to_string_lossy().into_owned())
                .collect(),
            Some(message.clone()),
            None,
        ),
        CommitState::Failed { message } => (
            TurnChangeCommitStateDto::Failed,
            Vec::new(),
            Some(message.clone()),
            None,
        ),
    };
    TurnChangeSetSummary {
        change_set_id: ChangeSetIdDto(record.change_set_id.to_string()),
        session_id: record.session_id.clone(),
        thread_id: record.thread_id.clone(),
        turn_id: record.turn_id.clone(),
        repository_id: record.repository_id.clone(),
        target_branch: record.target_branch.clone(),
        statistics: TurnChangeFileStatisticsDto {
            files: record.files.len() as u64,
            additions: record.files.iter().map(|file| file.additions).sum(),
            deletions: record.files.iter().map(|file| file.deletions).sum(),
        },
        capture_state: match record.capture_state {
            CaptureState::Open => TurnChangeCaptureStateDto::Open,
            CaptureState::Sealed => TurnChangeCaptureStateDto::Sealed,
            CaptureState::Incomplete => TurnChangeCaptureStateDto::Incomplete,
            CaptureState::Discarded => TurnChangeCaptureStateDto::Discarded,
        },
        message_state: match record.message_state {
            MessageState::Unconfigured => TurnChangeMessageStateDto::Unconfigured,
            MessageState::Queued => TurnChangeMessageStateDto::Queued,
            MessageState::Generating => TurnChangeMessageStateDto::Generating,
            MessageState::Ready => TurnChangeMessageStateDto::Ready,
            MessageState::Failed => TurnChangeMessageStateDto::Failed,
        },
        commit_state,
        committed_paths: record
            .committed_paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect(),
        terminal_state: record.terminal_state.map(|state| match state {
            TerminalTurnState::Completed => TurnChangeTerminalStateDto::Completed,
            TerminalTurnState::Failed => TurnChangeTerminalStateDto::Failed,
            TerminalTurnState::Interrupted => TurnChangeTerminalStateDto::Interrupted,
        }),
        dependencies: record
            .dependencies
            .iter()
            .map(|id| ChangeSetIdDto(id.to_string()))
            .collect(),
        external_dependency_paths: record
            .external_dependency_paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect(),
        warnings: record.warnings.clone(),
        conflict_paths,
        failure_message,
        commit_id,
        revision: record.revision,
    }
}

impl GitTurnChangesRuntime {
    pub(super) async fn require_session_publications_settled(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<(), String> {
        use git_turn_changes::TurnCommitStore;
        // Directory bindings can change during a store read. Pick up newly bound
        // threads before returning without holding the registry lock across I/O.
        let mut checked = std::collections::BTreeSet::new();
        loop {
            let pending = self
                .dirs
                .bindings
                .read()
                .map_err(|_| "Thread binding lock poisoned")?
                .keys()
                .filter(|thread| !checked.contains(*thread))
                .cloned()
                .collect::<Vec<_>>();
            if pending.is_empty() {
                break;
            }
            for thread_id in pending {
                let commits = self
                    .store
                    .list_commits(&thread_id)
                    .await
                    .map_err(|error| error.to_string())?;
                let owned = commits
                    .into_iter()
                    .filter(|commit| &commit.session_id == session_id)
                    .collect::<Vec<_>>();
                git_turn_changes::require_settled_publications(&owned)?;
                checked.insert(thread_id);
            }
        }
        Ok(())
    }
}

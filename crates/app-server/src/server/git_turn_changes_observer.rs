use super::git_turn_changes_message::spawn_message_job;
use super::git_turn_changes_runtime::GitRuntimeHandle;
use super::git_turn_changes_runtime::GitTurnChangesRuntime;
use core_api::CoreError;
use core_api::HookExecutionEvent;
use core_api::HookExecutionObserver;
use core_api::TurnExecutionFinished;
use core_api::TurnExecutionKind;
use core_api::TurnExecutionObserver;
use core_api::TurnExecutionStarted;
use core_api::TurnExecutionTerminalState;
use core_api::TurnToolExecutionFinished;
use core_api::TurnToolExecutionStarted;
use git_turn_changes::{
    MessageState, RepositoryCaptureTarget, TerminalTurnState, ToolChangeScope,
    TurnChangeBeginRequest, TurnChangeLedgerError, TurnChangeSealRequest,
};
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use worktree::ManagedDirKind;
use worktree::ManagedDirOwner;

#[derive(Clone)]
struct ExecutionRootBinding {
    binding: worktree::ManagedDirBinding,
    source: ash_file_access::Dir,
}

#[async_trait::async_trait]
impl HookExecutionObserver for GitRuntimeHandle {
    async fn will_execute(
        &self,
        event: &HookExecutionEvent,
    ) -> Result<Option<Box<dyn core_api::HookExecutionGuard>>, CoreError> {
        let runtime = self.upgrade()?;
        HookExecutionObserver::will_execute(runtime.as_ref(), event).await
    }

    async fn did_finish(&self, event: &HookExecutionEvent) {
        if let Some(runtime) = self.0.upgrade() {
            HookExecutionObserver::did_finish(runtime.as_ref(), event).await;
        }
    }
}

#[async_trait::async_trait]
impl TurnExecutionObserver for GitRuntimeHandle {
    async fn will_execute(&self, event: &TurnExecutionStarted) -> Result<(), CoreError> {
        TurnExecutionObserver::will_execute(self.upgrade()?.as_ref(), event).await
    }

    async fn did_finish(&self, event: &TurnExecutionFinished) {
        if let Some(runtime) = self.0.upgrade() {
            TurnExecutionObserver::did_finish(runtime.as_ref(), event).await;
        }
    }

    async fn tool_will_execute(&self, event: &TurnToolExecutionStarted) -> Result<(), CoreError> {
        self.upgrade()?.tool_will_execute(event).await
    }

    async fn tool_did_finish(&self, event: &TurnToolExecutionFinished) {
        if let Some(runtime) = self.0.upgrade() {
            runtime.tool_did_finish(event).await;
        }
    }
}

#[async_trait::async_trait]
impl TurnExecutionObserver for GitTurnChangesRuntime {
    async fn will_execute(&self, event: &TurnExecutionStarted) -> Result<(), CoreError> {
        let roots = self
            .execution_roots(&event.thread_id)
            .await
            .map_err(CoreError::Journal)?;
        if roots.is_empty() {
            return Err(CoreError::Journal(format!(
                "Thread {} has no durable execution roots",
                event.thread_id
            )));
        }
        if roots
            .iter()
            .any(|root| root.binding.kind() != ManagedDirKind::Git)
        {
            return Ok(());
        }
        let mut repository_ids = BTreeSet::new();
        let repositories = roots
            .iter()
            .flat_map(|root| root.binding.repositories())
            .map(|repository| {
                if !repository_ids.insert(repository.repository_id().to_string()) {
                    return Err(CoreError::Journal(format!(
                        "execution roots repeat repository {}",
                        repository.repository_id()
                    )));
                }
                Ok(RepositoryCaptureTarget {
                    repository_id: repository.repository_id().to_string(),
                    worktree_root: repository.worktree_root().to_path_buf(),
                    target_branch: repository.target_branch().map(ToOwned::to_owned),
                    base_object_id: (!repository.target_unborn())
                        .then(|| repository.target_head().to_string()),
                    baseline_tree: repository.baseline_tree().to_owned(),
                })
            })
            .collect::<Result<Vec<_>, CoreError>>()?;
        let records = match self
            .ledger
            .begin_turn(TurnChangeBeginRequest {
                session_id: event.session_id.clone(),
                thread_id: event.thread_id.clone(),
                turn_id: event.turn_id.clone(),
                repositories,
                commit_message_configured: self
                    .commit_message_configured(&event.thread_id, &event.turn_id)
                    .await,
                opaque_dependencies: matches!(
                    event.kind,
                    TurnExecutionKind::Shell | TurnExecutionKind::Tool
                ),
            })
            .await
        {
            Ok(records) => records,
            Err(TurnChangeLedgerError::Baseline(error)) => {
                return Err(CoreError::Journal(error.to_string()));
            }
            Err(error)
                if !matches!(
                    event.kind,
                    TurnExecutionKind::Shell | TurnExecutionKind::Tool
                ) =>
            {
                let warning = "dir baseline capture failed; write Tools were disabled";
                self.capture_failures
                    .write()
                    .map_err(|_| CoreError::Journal("capture failure lock poisoned".into()))?
                    .insert(event.turn_id.clone(), warning.into());
                if let Ok(records) = self
                    .ledger
                    .mark_turn_incomplete(
                        event.session_id.clone(),
                        event.thread_id.clone(),
                        event.turn_id.clone(),
                        warning.into(),
                    )
                    .await
                {
                    self.publish(&records);
                }
                log::error!(
                    "Turn {} dir baseline capture failed; write Tools are disabled: {error}",
                    event.turn_id
                );
                return Ok(());
            }
            Err(error) => return Err(CoreError::Execution(error.to_string())),
        };
        self.publish(&records);
        Ok(())
    }

    async fn did_finish(&self, event: &TurnExecutionFinished) {
        self.tool_lifecycles
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|(turn, _), _| turn != &event.turn_id);
        self.tool_result_refreshes
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|(thread, turn, _), _| thread != &event.thread_id || turn != &event.turn_id);
        if self
            .binding(&event.thread_id)
            .is_some_and(|binding| binding.kind() != ManagedDirKind::Git)
        {
            if let Err(error) = self.enforce_cleanup_policy().await {
                log::warn!("Thread worktree cleanup policy failed: {error}");
            }
            return;
        }
        if self
            .capture_failures
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&event.turn_id)
            .is_some()
        {
            return;
        }
        let terminal_state = match event.terminal_state {
            TurnExecutionTerminalState::Completed => TerminalTurnState::Completed,
            TurnExecutionTerminalState::Failed => TerminalTurnState::Failed,
            TurnExecutionTerminalState::Interrupted => TerminalTurnState::Interrupted,
        };
        match self
            .ledger
            .seal_turn(TurnChangeSealRequest {
                session_id: event.session_id.clone(),
                thread_id: event.thread_id.clone(),
                turn_id: event.turn_id.clone(),
                terminal_state,
            })
            .await
        {
            Ok(records) => {
                self.publish(&records);
                for record in records {
                    if record.message_state == MessageState::Queued && !record.files.is_empty() {
                        spawn_message_job(
                            &self.background,
                            Arc::clone(&self.store),
                            Arc::clone(&self.threads),
                            Arc::clone(&self.model),
                            Arc::clone(&self.config),
                            self.dirs.id.clone(),
                            Arc::clone(&self.updates),
                            record.change_set_id,
                        );
                    }
                }
            }
            Err(error) => {
                let warning = "dir checkpoint sealing failed; this ChangeSet cannot be committed";
                match self
                    .ledger
                    .mark_turn_incomplete(
                        event.session_id.clone(),
                        event.thread_id.clone(),
                        event.turn_id.clone(),
                        warning.into(),
                    )
                    .await
                {
                    Ok(records) => self.publish(&records),
                    Err(mark_error) => log::error!(
                        "failed to retain Turn {} sealing failure: {mark_error}",
                        event.turn_id
                    ),
                }
                log::error!(
                    "failed to seal Turn {} dir checkpoint: {error}",
                    event.turn_id
                );
            }
        }
        if let Err(error) = self.enforce_cleanup_policy().await {
            log::warn!("Thread worktree cleanup policy failed: {error}");
        }
    }

    async fn tool_will_execute(&self, event: &TurnToolExecutionStarted) -> Result<(), CoreError> {
        if self
            .binding(&event.thread_id)
            .is_some_and(|binding| binding.kind() != ManagedDirKind::Git)
        {
            return Ok(());
        }
        let failed = self
            .capture_failures
            .read()
            .map_err(|_| CoreError::Journal("capture failure lock poisoned".into()))?
            .get(&event.turn_id)
            .cloned();
        if let Some(error) = failed
            && event.write_capable
        {
            return Err(CoreError::Execution(format!(
                "dir baseline capture failed; this Turn cannot run a write-capable Tool: {error}"
            )));
        }
        let lifecycle = if event.write_capable {
            self.begin_write(&event.thread_id, &event.turn_id).await?
        } else {
            ToolLifecycle::ReadOnly
        };
        self.tool_lifecycles
            .write()
            .map_err(|_| CoreError::Journal("Tool lifecycle lock poisoned".into()))?
            .insert(
                (event.turn_id.clone(), event.tool_call_id.clone()),
                lifecycle,
            );
        Ok(())
    }

    async fn tool_did_finish(&self, event: &TurnToolExecutionFinished) {
        let lifecycle = self
            .tool_lifecycles
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&(event.turn_id.clone(), event.tool_call_id.clone()));
        let can_share_result_capture = matches!(lifecycle, Some(ToolLifecycle::ReadOnly))
            && event.completed_without_review
            && matches!(event.name.as_str(), "grep" | "glob" | "read_file");
        let write_capable = matches!(lifecycle, Some(ToolLifecycle::Write { .. }));
        let roots = match self.execution_roots(&event.thread_id).await {
            Ok(roots) if !roots.is_empty() => roots,
            Ok(_) => {
                log::error!(
                    "Tool {} ran without a Thread execution root",
                    event.tool_call_id
                );
                return;
            }
            Err(error) => {
                log::error!(
                    "Tool {} execution roots could not be recovered: {error}",
                    event.tool_call_id
                );
                return;
            }
        };
        if roots
            .iter()
            .any(|root| root.binding.kind() != ManagedDirKind::Git)
        {
            return;
        }
        let (read_paths, write_paths, mut opaque_dependencies) = tool_paths(self, &roots, event);
        opaque_dependencies |= write_capable && read_paths.is_empty() && write_paths.is_empty();
        let recorded = if opaque_dependencies {
            self.record_opaque_lifecycle(
                &roots,
                &event.session_id,
                &event.thread_id,
                &event.turn_id,
            )
            .await
        } else {
            let share_result_capture = can_share_result_capture && write_paths.is_empty();
            async {
                let records = self
                    .ledger
                    .record_tool_scope(ToolChangeScope {
                        session_id: event.session_id.clone(),
                        thread_id: event.thread_id.clone(),
                        turn_id: event.turn_id.clone(),
                        read_paths,
                        write_paths,
                        repository_paths: repository_paths(&roots),
                        opaque_dependencies: false,
                    })
                    .await
                    .map_err(|error| error.to_string())?;
                if share_result_capture {
                    // Scope is durable now; defer only the filesystem scan to the
                    // matching result's checkpoint, which still observes external writes.
                    self.tool_result_refreshes
                        .write()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .insert(
                            (
                                event.thread_id.clone(),
                                event.turn_id.clone(),
                                event.tool_call_id.clone(),
                            ),
                            event.session_id.clone(),
                        );
                    return Ok(records);
                }
                self.ledger
                    .refresh_turn(
                        event.session_id.clone(),
                        event.thread_id.clone(),
                        event.turn_id.clone(),
                    )
                    .await
                    .map_err(|error| error.to_string())
            }
            .await
        };
        match recorded {
            Ok(records) => self.publish(&records),
            Err(error) => log::error!(
                "failed to record Tool {} change scope: {error}",
                event.tool_call_id
            ),
        }
        if event.outcome_unknown {
            match self
                .ledger
                .record_ambiguous_write(
                    event.session_id.clone(),
                    event.thread_id.clone(),
                    event.turn_id.clone(),
                    format!(
                        "Tool {} ended with an unknown write outcome",
                        event.tool_call_id
                    ),
                )
                .await
            {
                Ok(records) => self.publish(&records),
                Err(error) => log::error!(
                    "failed to record Tool {} unknown outcome: {error}",
                    event.tool_call_id
                ),
            }
        }
    }
}

// The registry owns a write until the completion callback takes it. Cancellation,
// failed registration and terminal cleanup must also release the checkpoint gate.
pub(super) enum ToolLifecycle {
    ReadOnly,
    Write {
        tracker: git_turn_changes::WriteLifecycleTracker,
        thread: ash_protocol::ThreadId,
        turn: ash_protocol::TurnId,
    },
}

impl core_api::HookExecutionGuard for ToolLifecycle {}

impl GitTurnChangesRuntime {
    async fn begin_write(
        &self,
        thread: &ash_protocol::ThreadId,
        turn: &ash_protocol::TurnId,
    ) -> Result<ToolLifecycle, CoreError> {
        self.write_lifecycles
            .begin(thread, turn)
            .await
            .map_err(CoreError::Journal)?;
        Ok(ToolLifecycle::Write {
            tracker: self.write_lifecycles.clone(),
            thread: thread.clone(),
            turn: turn.clone(),
        })
    }
}

impl Drop for ToolLifecycle {
    fn drop(&mut self) {
        if let Self::Write {
            tracker,
            thread,
            turn,
        } = self
        {
            tracker.end(thread, turn);
        }
    }
}

#[async_trait::async_trait]
impl HookExecutionObserver for GitTurnChangesRuntime {
    async fn will_execute(
        &self,
        event: &HookExecutionEvent,
    ) -> Result<Option<Box<dyn core_api::HookExecutionGuard>>, CoreError> {
        let roots = self
            .execution_roots(&event.thread_id)
            .await
            .map_err(CoreError::Journal)?;
        if roots
            .iter()
            .any(|root| root.binding.kind() != ManagedDirKind::Git)
        {
            return Ok(None);
        }
        if roots.iter().all(|root| event.dir != root.binding.dir()) {
            return Ok(None);
        }
        if self
            .capture_failures
            .read()
            .map_err(|_| CoreError::Journal("capture failure lock poisoned".into()))?
            .contains_key(&event.turn_id)
        {
            return Err(CoreError::Execution(
                "dir baseline capture failed; this Turn cannot run a write-capable Hook".into(),
            ));
        }
        Ok(Some(Box::new(
            self.begin_write(&event.thread_id, &event.turn_id).await?,
        )))
    }

    async fn did_finish(&self, event: &HookExecutionEvent) {
        let roots = match self.execution_roots(&event.thread_id).await {
            Ok(roots) => roots,
            Err(error) => {
                log::error!(
                    "Hook {} execution roots could not be recovered: {error}",
                    event.hook_id
                );
                return;
            }
        };
        if roots
            .iter()
            .any(|root| root.binding.kind() != ManagedDirKind::Git)
        {
            return;
        }
        if roots.iter().all(|root| event.dir != root.binding.dir()) {
            return;
        }
        match self
            .record_opaque_lifecycle(&roots, &event.session_id, &event.thread_id, &event.turn_id)
            .await
        {
            Ok(records) => self.publish(&records),
            Err(error) => log::error!(
                "failed to record Hook {} change scope: {error}",
                event.hook_id
            ),
        }
    }
}

fn tool_paths(
    runtime: &GitTurnChangesRuntime,
    roots: &[ExecutionRootBinding],
    event: &TurnToolExecutionFinished,
) -> (BTreeSet<PathBuf>, BTreeSet<PathBuf>, bool) {
    let mut reads = BTreeSet::new();
    let mut writes = BTreeSet::new();
    let path = |key: &str| {
        event
            .arguments
            .get(key)
            .and_then(serde_json::Value::as_str)
            .and_then(|path| runtime.relative_tool_path(roots, path))
    };
    match event.name.as_str() {
        "read_file" => reads.extend(path("path")),
        "write_file" => writes.extend(path("path")),
        "edit" => {
            reads.extend(path("path"));
            writes.extend(path("path"));
        }
        "grep" | "glob" => {
            reads.insert(path("path").unwrap_or_else(|| PathBuf::from(".")));
        }
        "apply_patch" => {
            if let Some(patch) = event
                .arguments
                .get("patch")
                .and_then(serde_json::Value::as_str)
            {
                for (target, reads_existing) in patch_targets(patch) {
                    if let Some(target) = runtime.relative_tool_path(roots, &target) {
                        if reads_existing {
                            reads.insert(target.clone());
                        }
                        writes.insert(target);
                    }
                }
            }
        }
        "shell" | "shell-command" | "shell_command" | "exec" => return (reads, writes, true),
        _ => {}
    }
    (reads, writes, false)
}

impl GitTurnChangesRuntime {
    async fn execution_roots(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Vec<ExecutionRootBinding>, String> {
        let binding =
            match self.binding(thread_id) {
                Some(binding) => binding,
                None => {
                    // Another Directory runtime can create a Thread after this runtime opened.
                    // Recover its exact durable owner; never provision a new checkout or baseline.
                    let owner = ManagedDirOwner::Thread {
                        thread_id: thread_id.to_string(),
                    };
                    let binding =
                        match self.dirs.switched_worktrees.recover_owner(&owner).await {
                            Ok(binding) => binding,
                            Err(_) => self.dirs.worktrees.recover_owner(&owner).await.map_err(
                                |error| format!("cannot recover Thread {thread_id} dir: {error}"),
                            )?,
                        };
                    if binding.source_dir_id() != self.dirs.id.as_str() {
                        return Err(format!(
                            "Thread {thread_id} dir belongs to a different source directory"
                        ));
                    }
                    self.bind_prepared_directory(thread_id, binding.clone())
                        .await
                        .map_err(|error| error.to_string())?;
                    binding
                }
            };
        let source = ash_file_access::Dir::open_local(binding.source_directory())
            .map_err(|error| error.to_string())?;
        Ok(vec![ExecutionRootBinding { binding, source }])
    }

    fn relative_tool_path(&self, roots: &[ExecutionRootBinding], raw: &str) -> Option<PathBuf> {
        let requested = Path::new(raw);
        if !requested.is_absolute() {
            roots.first()?;
            return normalize_relative_path(requested);
        }
        roots
            .iter()
            .filter_map(|root| {
                [
                    root.binding.dir(),
                    root.source.canonical_path(),
                    root.source.requested_path(),
                ]
                .into_iter()
                .filter_map(|base| {
                    requested
                        .strip_prefix(base)
                        .ok()
                        .map(|relative| (root, relative.to_path_buf(), base.components().count()))
                })
                .max_by_key(|(_, _, depth)| *depth)
            })
            .max_by_key(|(_, _, depth)| *depth)
            .and_then(|(_, relative, _)| normalize_relative_path(&relative))
    }

    async fn record_opaque_lifecycle(
        &self,
        roots: &[ExecutionRootBinding],
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
        turn_id: &ash_protocol::TurnId,
    ) -> Result<Vec<git_turn_changes::TurnChangeSet>, String> {
        let refreshed = self
            .ledger
            .refresh_turn(session_id.clone(), thread_id.clone(), turn_id.clone())
            .await
            .map_err(|error| error.to_string())?;
        let repository_prefixes = repository_paths(roots);
        let mut write_paths = BTreeSet::new();
        for record in refreshed {
            let prefix = repository_prefixes
                .get(&record.repository_id)
                .map(PathBuf::as_path)
                .ok_or_else(|| {
                    format!(
                        "execution roots omitted repository {} from the Turn scope",
                        record.repository_id
                    )
                })?;
            for path in record
                .files
                .iter()
                .flat_map(|file| [Some(&file.path), file.previous_path.as_ref()])
                .flatten()
            {
                write_paths.insert(prefixed_path(prefix, path));
            }
        }
        self.ledger
            .record_tool_scope(ToolChangeScope {
                session_id: session_id.clone(),
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                read_paths: BTreeSet::new(),
                write_paths,
                repository_paths: repository_prefixes,
                opaque_dependencies: true,
            })
            .await
            .map_err(|error| error.to_string())
    }
}

fn repository_paths(roots: &[ExecutionRootBinding]) -> std::collections::BTreeMap<String, PathBuf> {
    roots
        .iter()
        .flat_map(|root| {
            root.binding.repositories().iter().map(|repository| {
                (
                    repository.repository_id().to_string(),
                    repository.relative_path().to_path_buf(),
                )
            })
        })
        .collect()
}

fn prefixed_path(prefix: &Path, path: &Path) -> PathBuf {
    if prefix == Path::new(".") {
        path.to_path_buf()
    } else if path == Path::new(".") || path.as_os_str().is_empty() {
        prefix.to_path_buf()
    } else {
        prefix.join(path)
    }
}

fn normalize_relative_path(path: &Path) -> Option<PathBuf> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::Normal(value) => normalized.push(value),
            Component::ParentDir => {
                if !normalized.pop() {
                    return None;
                }
            }
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    Some(if normalized.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        normalized
    })
}

fn patch_targets(patch: &str) -> Vec<(String, bool)> {
    let mut targets = Vec::new();
    for line in patch.lines() {
        for (prefix, reads_existing) in [
            ("*** Update File: ", true),
            ("*** Delete File: ", true),
            ("*** Add File: ", false),
            ("*** Move to: ", false),
        ] {
            if let Some(path) = line.strip_prefix(prefix)
                && !path.trim().is_empty()
            {
                targets.push((path.to_owned(), reads_existing));
                break;
            }
        }
    }
    targets
}

use super::git_turn_changes_runtime::GitTurnChangesRuntime;
use ash_protocol::RepositoryCheckpoint;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::TurnId;
use ash_protocol::WorkspaceCheckpoint;
use core_api::CheckpointCapture;
use core_api::CoreError;
use core_api::MessageCheckpointSource;
use git_turn_changes::MessageCaptureTarget;
use git_turn_changes::MessageCaptureTurn;
use git_turn_changes::TurnChangeLedger;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use worktree::ManagedDirKind;

pub(super) struct CapturedWorkspace {
    background: crate::host_runtime::BackgroundHandle,
    ledger: TurnChangeLedger,
    workspace: WorkspaceCheckpoint,
    committed: AtomicBool,
    lease: std::sync::Mutex<Option<git_turn_changes::WriteCheckpointLease>>,
}

impl CheckpointCapture for CapturedWorkspace {
    fn workspace(&self) -> &WorkspaceCheckpoint {
        &self.workspace
    }
    fn commit(&self) {
        self.committed.store(true, Ordering::Release);
        self.lease
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
    }
}

impl CapturedWorkspace {
    fn start_cleanup(&mut self) -> Option<tokio::task::JoinHandle<()>> {
        if self.committed.load(Ordering::Acquire) {
            return None;
        }
        let WorkspaceCheckpoint::Git { repositories, .. } = &mut self.workspace else {
            return None;
        };
        let lease = self
            .lease
            .get_mut()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take()?;
        let checkpoints = std::mem::take(repositories);
        let ledger = self.ledger.clone();
        Some(self.background.cleanup(async move {
            let _lease = lease;
            for checkpoint in checkpoints {
                if let Err(error) = ledger.release_message(checkpoint).await {
                    log::error!("failed to release uncommitted message checkpoint: {error}");
                }
            }
        }))
    }

    pub(super) async fn discard(mut self) {
        if let Some(task) = self.start_cleanup()
            && let Err(error) = task.await
        {
            log::error!("checkpoint cleanup failed: {error}");
        }
    }
}

impl Drop for CapturedWorkspace {
    fn drop(&mut self) {
        drop(self.start_cleanup());
    }
}

#[async_trait::async_trait]
impl MessageCheckpointSource for GitTurnChangesRuntime {
    fn restore<'a>(
        &'a self,
        request: &'a core_api::MoveThreadHistoryRequest,
        expected: &'a WorkspaceCheckpoint,
        target: &'a WorkspaceCheckpoint,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<
                    Output = Result<Box<dyn core_api::WorkspaceRestoration>, CoreError>,
                > + Send
                + 'a,
        >,
    > {
        Box::pin(self.prepare_history_restore(request, expected, target))
    }
    async fn capture(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        item: &ThreadItem,
        event_id: &str,
    ) -> Result<Box<dyn CheckpointCapture>, CoreError> {
        let refresh = match item {
            ThreadItem::ToolResult { tool_call_id, .. } => self
                .tool_result_refreshes
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&(thread_id.clone(), turn_id.clone(), tool_call_id.clone()))
                .map(|session_id| MessageCaptureTurn {
                    session_id,
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                }),
            _ => None,
        };
        Ok(self.capture_workspace(thread_id, event_id, refresh).await?)
    }

    async fn release(&self, checkpoint: &RepositoryCheckpoint) -> Result<(), CoreError> {
        if !checkpoint.reference.starts_with("refs/ash/messages/") {
            return Err(CoreError::Journal(
                "checkpoint ref is outside the message namespace".into(),
            ));
        }
        self.ledger
            .release_message(checkpoint.clone())
            .await
            .map_err(|error| CoreError::Journal(error.to_string()))
    }
}

impl GitTurnChangesRuntime {
    pub(super) async fn capture_workspace(
        &self,
        thread_id: &ThreadId,
        event_id: &str,
        refresh: Option<MessageCaptureTurn>,
    ) -> Result<Box<CapturedWorkspace>, CoreError> {
        let runtime = self
            .weak
            .upgrade()
            .ok_or_else(|| CoreError::Journal("checkpoint source was disposed".into()))?;
        let thread_id = thread_id.clone();
        let event_id = event_id.to_owned();
        // Keep the write lease through pinning and construction of the rollback guard,
        // even when the caller abandons the message while waiting for Git.
        self.background
            .complete(async move { runtime.capture_owned(&thread_id, event_id, refresh).await })
            .await
            .map_err(|error| CoreError::Journal(error.to_string()))?
    }

    async fn capture_owned(
        &self,
        thread_id: &ThreadId,
        event_id: String,
        mut refresh: Option<MessageCaptureTurn>,
    ) -> Result<Box<CapturedWorkspace>, CoreError> {
        if self
            .history_restoration_pending(thread_id)
            .map_err(CoreError::Journal)?
        {
            return Err(CoreError::WorkspaceCheckpointConflict);
        }
        let binding = self.binding(thread_id).ok_or_else(|| {
            CoreError::Journal("message checkpoint requires a managed Thread directory".into())
        })?;
        let lease = self
            .write_lifecycles
            .try_checkpoint(thread_id)
            .map_err(CoreError::Journal)?;
        let workspace = if lease.is_none() {
            WorkspaceCheckpoint::Unavailable {
                reason: "A write-capable Tool was still running when this message was recorded."
                    .into(),
            }
        } else if binding.kind() == ManagedDirKind::Source {
            // A shared project may contain edits from other Issues or the user.
            WorkspaceCheckpoint::Unavailable {
                reason: "File checkpoints require an isolated working directory.".into(),
            }
        } else if binding.kind() == ManagedDirKind::Directory {
            match crate::host_runtime::blocking(|| {
                self.dirs
                    .worktrees
                    .capture_directory_checkpoint(binding.dir())
            }) {
                Ok(digest) => WorkspaceCheckpoint::Directory {
                    source_dir_id: self.dirs.id.to_string(),
                    digest,
                },
                Err(error) => WorkspaceCheckpoint::Unavailable {
                    reason: format!("Directory snapshot capture failed: {error}"),
                },
            }
        } else {
            let targets = binding
                .repositories()
                .iter()
                .map(|repository| MessageCaptureTarget {
                    repository_id: repository.repository_id().to_string(),
                    worktree_root: repository.worktree_root().to_path_buf(),
                    relative_path: repository.relative_path().to_path_buf(),
                    target_branch: repository.target_branch().map(ToOwned::to_owned),
                    target_head: repository.target_head().to_string(),
                    target_unborn: repository.target_unborn(),
                })
                .collect();
            match self
                .ledger
                .capture_message(event_id, targets, refresh.clone())
                .await
            {
                Ok(capture) => {
                    refresh = None;
                    match capture.refreshed {
                        Ok(records) => self.publish(&records),
                        Err(error) => log::warn!("Tool Result ChangeSet refresh failed: {error}"),
                    }
                    WorkspaceCheckpoint::Git {
                        source_dir_id: self.dirs.id.to_string(),
                        repositories: capture.checkpoints,
                    }
                }
                Err(error) => WorkspaceCheckpoint::Unavailable {
                    reason: format!("File snapshot capture failed: {error}"),
                },
            }
        };
        // A failed or fenced message capture must not swallow the observer's live refresh.
        if let Some(turn) = refresh {
            match self
                .ledger
                .refresh_turn(turn.session_id, turn.thread_id, turn.turn_id)
                .await
            {
                Ok(records) => self.publish(&records),
                Err(error) => log::warn!("Tool Result ChangeSet refresh failed: {error}"),
            }
        }
        Ok(Box::new(CapturedWorkspace {
            background: self.background.clone(),
            ledger: self.ledger.clone(),
            workspace,
            committed: AtomicBool::new(false),
            lease: std::sync::Mutex::new(lease),
        }))
    }
}

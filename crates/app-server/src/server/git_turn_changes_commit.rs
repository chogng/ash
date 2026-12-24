use super::git_turn_changes_runtime::publish_records;
use super::update_broker::UpdateBroker;
use ash_state::SqliteTurnChangeStore;
use git_turn_changes::TurnCommitStore;
use std::sync::Arc;
use worktree::ManagedDirBinding;

/// Host scheduling and domain assembly only. Selection, publication, and recovery live in the
/// Turn change domain; the directory owner supplies the target repository path.
pub(super) fn spawn_commit_job(
    background: &crate::host_runtime::BackgroundHandle,
    store: Arc<SqliteTurnChangeStore>,
    updates: Arc<UpdateBroker>,
    binding: ManagedDirBinding,
    commit_id: String,
) {
    background.spawn(move |stop| async move {
        let stop = stop.token();
        let outcome = async {
            let commit = store
                .load_commit(&commit_id)
                .await
                .map_err(|error| error.to_string())?;
            let target = binding
                .repositories()
                .iter()
                .find(|repository| repository.repository_id() == commit.repository_id)
                .ok_or("Thread binding omitted commit repository")?;
            let git = ash_git::GitClient::system();
            let repository = git
                .open_repository(target.source_repository_root())
                .await
                .map_err(|error| error.to_string())?;
            let operation = ash_git::repository_operation_lock(&repository);
            // A queued commit is recoverable on restart. Once publication starts it must
            // retain the repository lock and settle the store even if the host closes.
            let _operation = tokio::select! {
                biased;
                _ = stop.cancelled() => return Ok(Vec::new()),
                result = acquire_operation(&operation) => result?,
            };
            git_turn_changes::publish_selection(store.as_ref(), &git, &repository, &commit_id).await
        }
        .await;
        match outcome {
            Ok(records) => publish_records(&updates, &records),
            Err(error) => log::error!("Turn commit {commit_id} requires recovery: {error}"),
        }
    });
}

pub(super) async fn acquire_operation(
    operation: &ash_git::RepositoryOperationLock,
) -> Result<ash_git::RepositoryOperationGuard<'_>, String> {
    operation.lock().await.map_err(|error| error.to_string())
}

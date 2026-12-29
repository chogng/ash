use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::git_runtime;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;
use std::sync::Arc;

pub(super) enum GitWriteMethod {
    Sync(GitWriteSyncMethod),
    Async(GitWriteAsyncMethod),
}

pub(super) enum GitWriteSyncMethod {
    GitCloneCancel,
    GitTransportCancel,
}

pub(super) enum GitWriteAsyncMethod {
    GitInit,
    GitCommand,
    GitIndexEdit,
    GitWorktreeChanges,
    GitClone,
    GitCloneTo,
    GitStagedCommitPreview,
    GitPullPreflight,
    GitCompleteConflict,
    GitBranchSwitch,
    GitBranchCreate,
    GitBranchDelete,
    GitWorktreeCreate,
    GitWorktreeDelete,
    GitWorktreeWatch,
    GitWorktreeUnwatch,
    GitStage,
    GitUnstage,
    GitReviewRemoval,
    GitRemoveFiles,
    GitDiscardWorktree,
    GitCommit,
    GitFetch,
    GitPull,
    GitPush,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: GitWriteMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    admitted_git_runtime: Option<&'f Arc<git_runtime::GitRuntime>>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        GitWriteMethod::Sync(method) => DispatchFuture::ready(dispatch_sync(
            server,
            method,
            connection,
            request,
            admitted_git_runtime,
        )),
        GitWriteMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
            server,
            method,
            connection,
            request,
            cancellation,
            admitted_git_runtime,
        ))),
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: GitWriteSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    admitted_git_runtime: Option<&Arc<git_runtime::GitRuntime>>,
) -> Result<Value, RpcError> {
    let git = || {
        server.git_processor(
            connection,
            admitted_git_runtime,
            request.params.get("repositoryId").and_then(Value::as_str),
        )
    };
    match method {
        GitWriteSyncMethod::GitCloneCancel => git().git_clone_cancel(connection, &request.params),
        GitWriteSyncMethod::GitTransportCancel => {
            git().git_check_ignore_cancel(connection, &request.params)
        }
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: GitWriteAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
    admitted_git_runtime: Option<&Arc<git_runtime::GitRuntime>>,
) -> Result<Reply<'r>, RpcError> {
    let git = || {
        server.git_processor(
            connection,
            admitted_git_runtime,
            request.params.get("repositoryId").and_then(Value::as_str),
        )
    };
    match method {
        GitWriteAsyncMethod::GitInit => git().git_init(&request.params, cancellation).await,
        GitWriteAsyncMethod::GitCommand => git().git_command(&request.params, cancellation).await,
        GitWriteAsyncMethod::GitIndexEdit => git().git_index_edit(&request.params).await,
        GitWriteAsyncMethod::GitWorktreeChanges => {
            git()
                .git_worktree_changes(connection, &request.params, cancellation)
                .await
        }
        GitWriteAsyncMethod::GitClone => {
            git()
                .git_clone(connection, &request.params, cancellation)
                .await
        }
        GitWriteAsyncMethod::GitCloneTo => {
            git()
                .git_clone_to(connection, &request.params, cancellation)
                .await
        }
        GitWriteAsyncMethod::GitStagedCommitPreview => {
            git().git_staged_commit_preview(&request.params).await
        }
        GitWriteAsyncMethod::GitPullPreflight => git().git_pull_preflight(&request.params).await,
        GitWriteAsyncMethod::GitCompleteConflict => {
            git().git_complete_conflict(&request.params).await
        }
        GitWriteAsyncMethod::GitBranchSwitch => git().git_branch_switch(&request.params).await,
        GitWriteAsyncMethod::GitBranchCreate => git().git_branch_create(&request.params).await,
        GitWriteAsyncMethod::GitBranchDelete => git().git_branch_delete(&request.params).await,
        GitWriteAsyncMethod::GitWorktreeCreate => git().git_worktree_create(&request.params).await,
        GitWriteAsyncMethod::GitWorktreeDelete => {
            Box::pin(git().git_worktree_delete(&request.params)).await
        }
        GitWriteAsyncMethod::GitWorktreeWatch => git().git_worktree_watch(&request.params).await,
        GitWriteAsyncMethod::GitWorktreeUnwatch => {
            git().git_worktree_unwatch(&request.params).await
        }
        GitWriteAsyncMethod::GitStage => git().git_stage(&request.params).await,
        GitWriteAsyncMethod::GitUnstage => git().git_unstage(&request.params).await,
        GitWriteAsyncMethod::GitReviewRemoval => git().git_review_removal(&request.params).await,
        GitWriteAsyncMethod::GitRemoveFiles => git().git_remove_files(&request.params).await,
        GitWriteAsyncMethod::GitDiscardWorktree => {
            git().git_discard_worktree(&request.params).await
        }
        GitWriteAsyncMethod::GitCommit => git().git_commit(&request.params).await,
        GitWriteAsyncMethod::GitFetch => git().git_fetch(&request.params, cancellation).await,
        GitWriteAsyncMethod::GitPull => git().git_pull(&request.params, cancellation).await,
        GitWriteAsyncMethod::GitPush => git().git_push(&request.params, cancellation).await,
    }
    .map(Reply::Value)
}

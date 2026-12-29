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

pub(super) enum GitReadMethod {
    Sync(GitReadSyncMethod),
    Async(GitReadAsyncMethod),
}

pub(super) enum GitReadSyncMethod {
    GitCheckIgnoreCancel,
}

pub(super) enum GitReadAsyncMethod {
    GitCatalog,
    GitIndexDiff,
    GitRepositoryContexts,
    GitSessionComparison,
    GitRepositories,
    GitStatus,
    GitTransport,
    GitVersion,
    GitBlame,
    GitFileHistory,
    GitCheckIgnore,
    GitChangesSummary,
    GitTextDiff,
    GitBranchList,
    GitHistory,
    GitHistoryRefs,
    GitGraph,
    GitCommitChanges,
    GitCompareChanges,
    GitCommitMessage,
    GitCommitDetails,
    GitCommitFile,
    GitChangeFile,
    GitChangeFiles,
    GitConflictFile,
    GitWorktreeList,
    GitWorktreeResolve,
    GitAIContribution,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: GitReadMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    admitted_git_runtime: Option<&'f Arc<git_runtime::GitRuntime>>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        GitReadMethod::Sync(method) => DispatchFuture::ready(dispatch_sync(
            server,
            method,
            connection,
            request,
            admitted_git_runtime,
        )),
        GitReadMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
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
    method: GitReadSyncMethod,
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
        GitReadSyncMethod::GitCheckIgnoreCancel => {
            git().git_check_ignore_cancel(connection, &request.params)
        }
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: GitReadAsyncMethod,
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
        GitReadAsyncMethod::GitCatalog => git().git_catalog(&request.params).await,
        GitReadAsyncMethod::GitIndexDiff => git().git_index_diff(&request.params).await,
        GitReadAsyncMethod::GitRepositoryContexts => {
            git()
                .git_repository_contexts(&request.params, cancellation)
                .await
        }
        GitReadAsyncMethod::GitSessionComparison => {
            git()
                .git_session_comparison(&request.params, cancellation)
                .await
        }
        GitReadAsyncMethod::GitRepositories => git().git_repositories(&request.params).await,
        GitReadAsyncMethod::GitStatus => git().git_status(&request.params).await,
        GitReadAsyncMethod::GitTransport => {
            git().git_transport(&request.params, cancellation).await
        }
        GitReadAsyncMethod::GitVersion => git().git_version(&request.params).await,
        GitReadAsyncMethod::GitBlame => git().git_blame(&request.params).await,
        GitReadAsyncMethod::GitFileHistory => git().git_file_history(&request.params).await,
        GitReadAsyncMethod::GitCheckIgnore => {
            git().git_check_ignore(&request.params, cancellation).await
        }
        GitReadAsyncMethod::GitChangesSummary => git().git_changes_summary(&request.params).await,
        GitReadAsyncMethod::GitTextDiff => git().git_text_diff(&request.params).await,
        GitReadAsyncMethod::GitBranchList => git().git_branch_list(&request.params).await,
        GitReadAsyncMethod::GitHistory => git().git_history(&request.params).await,
        GitReadAsyncMethod::GitHistoryRefs => git().git_history_refs(&request.params).await,
        GitReadAsyncMethod::GitGraph => git().git_graph(&request.params).await,
        GitReadAsyncMethod::GitCommitChanges => git().git_commit_changes(&request.params).await,
        GitReadAsyncMethod::GitCompareChanges => git().git_compare_changes(&request.params).await,
        GitReadAsyncMethod::GitCommitMessage => git().git_commit_message(&request.params).await,
        GitReadAsyncMethod::GitCommitDetails => git().git_commit_details(&request.params).await,
        GitReadAsyncMethod::GitCommitFile => git().git_commit_file(&request.params).await,
        GitReadAsyncMethod::GitChangeFile => git().git_change_file(&request.params).await,
        GitReadAsyncMethod::GitChangeFiles => git().git_change_files(&request.params).await,
        GitReadAsyncMethod::GitConflictFile => git().git_conflict_file(&request.params).await,
        GitReadAsyncMethod::GitWorktreeList => {
            git().git_worktree_list(connection, &request.params).await
        }
        GitReadAsyncMethod::GitWorktreeResolve => git().git_worktree_resolve(&request.params).await,
        GitReadAsyncMethod::GitAIContribution => git().git_ai_contribution(&request.params).await,
    }
    .map(Reply::Value)
}

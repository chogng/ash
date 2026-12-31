use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::browser_processor;
use super::super::channel_operations;
use super::super::decode;
use super::super::github_processor;
use super::super::issue_operations;
use super::super::request_dispatch::Reply;
use super::super::result;
use super::super::sandbox;
use super::DispatchFuture;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum WorkspaceCollabMethod {
    Sync(WorkspaceCollabSyncMethod),
    Async(WorkspaceCollabAsyncMethod),
}

pub(super) enum WorkspaceCollabSyncMethod {
    StorageWorktreeConfigure,
    BrowserConfigure,
    BrowserFaviconCancel,
    RoomStatus,
    RoomOpen,
    RoomSubmit,
    RoomPresencePublish,
    RoomPresenceRead,
    GitHubCancel,
    IssueReporterRead,
    IssueReporterSearchCancel,
}

pub(super) enum WorkspaceCollabAsyncMethod {
    StorageOverview,
    StorageWorktrees,
    StorageRetainedDirectories,
    StorageDiscardDirectory,
    StorageWorktreeCleanup,
    BrowserTcp(ClientMethod),
    BrowserNetworkAuthorize,
    BrowserFaviconRead,
    BrowserSharingSet,
    EnvDirRead,
    EnvDirsSet,
    DirectoryGrantsRead,
    DirectoryGrantsList,
    DirectoryGrantsSet,
    DirectoryGrantsForget,
    Call(ClientMethod),
    Channel(ClientMethod),
    MeetingGenerate(ClientMethod),
    GitHubSandbox,
    GitHub(ClientMethod),
    GitHubAccount(ClientMethod),
    GitHubSession(ClientMethod),
    IssueConfigure,
    Issue(ClientMethod),
    IssueReporterSearch,
    IssueReporterSubmit,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: WorkspaceCollabMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        WorkspaceCollabMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        WorkspaceCollabMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
            server,
            method,
            connection,
            request,
            cancellation,
        ))),
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: WorkspaceCollabSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        WorkspaceCollabSyncMethod::StorageWorktreeConfigure => {
            server.configure_storage_worktrees(connection, decode(&request.params)?)
        }
        WorkspaceCollabSyncMethod::BrowserConfigure => server
            .browser_processor()
            .configure(connection, &request.params),
        WorkspaceCollabSyncMethod::BrowserFaviconCancel => server
            .browser_processor()
            .cancel_favicon(connection, &request.params),
        WorkspaceCollabSyncMethod::RoomStatus => {
            server.collaboration_processor.room_status(&request.params)
        }
        WorkspaceCollabSyncMethod::RoomOpen => server
            .collaboration_processor
            .room_open(connection, &request.params),
        WorkspaceCollabSyncMethod::RoomSubmit => {
            server.collaboration_processor.room_submit(&request.params)
        }
        WorkspaceCollabSyncMethod::RoomPresencePublish => server
            .collaboration_processor
            .room_presence_publish(&request.params),
        WorkspaceCollabSyncMethod::RoomPresenceRead => server
            .collaboration_processor
            .room_presence_read(&request.params),
        WorkspaceCollabSyncMethod::GitHubCancel => github_processor::cancel(
            &server.request_scheduler,
            &server.request_cancellations,
            connection,
            &request.params,
        ),
        WorkspaceCollabSyncMethod::IssueReporterRead => {
            server.issue_reporter_processor().issue_reporter_read()
        }
        WorkspaceCollabSyncMethod::IssueReporterSearchCancel => server
            .issue_reporter_processor()
            .issue_reporter_search_cancel(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: WorkspaceCollabAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
) -> Result<Reply<'r>, RpcError> {
    match method {
        WorkspaceCollabAsyncMethod::StorageOverview => {
            server
                .storage_overview(connection, decode(&request.params)?, cancellation)
                .await
        }
        WorkspaceCollabAsyncMethod::StorageWorktrees => {
            decode::<ash_app_server_protocol::protocol::common::EmptyParams>(&request.params)?;
            server.storage_worktrees(connection, cancellation).await
        }
        WorkspaceCollabAsyncMethod::StorageRetainedDirectories => {
            Box::pin(server.storage_retained_directories(connection, decode(&request.params)?))
                .await
        }
        WorkspaceCollabAsyncMethod::StorageDiscardDirectory => {
            Box::pin(server.storage_discard_directory(connection, decode(&request.params)?)).await
        }
        WorkspaceCollabAsyncMethod::StorageWorktreeCleanup => {
            server
                .storage_worktree_cleanup(connection, decode(&request.params)?)
                .await
        }
        WorkspaceCollabAsyncMethod::BrowserTcp(method) => {
            server
                .browser_processor()
                .tcp(connection, method, &request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::BrowserNetworkAuthorize => {
            server
                .browser_processor()
                .authorize_network(connection, &request.params, cancellation)
                .await
        }
        WorkspaceCollabAsyncMethod::BrowserFaviconRead => {
            browser_processor::BrowserRequestProcessor::read_favicon(
                connection.authority,
                &server.browser_favicons,
                server.network_policy.clone(),
                &request.params,
                cancellation,
            )
            .await
        }
        WorkspaceCollabAsyncMethod::BrowserSharingSet => {
            server
                .browser_processor()
                .set_sharing(connection, &request.params, cancellation)
                .await
        }
        WorkspaceCollabAsyncMethod::EnvDirRead => {
            server
                .environment_processor()
                .env_dir_read(&request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::EnvDirsSet => {
            server
                .environment_processor()
                .env_dirs_set(connection, &request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::DirectoryGrantsRead => {
            server
                .config_processor()
                .directory_grants_read(connection, &request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::DirectoryGrantsList => {
            server
                .config_processor()
                .directory_grants_list(connection)
                .await
        }
        WorkspaceCollabAsyncMethod::DirectoryGrantsSet => {
            server
                .config_processor()
                .directory_grants_set(connection, &request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::DirectoryGrantsForget => {
            server
                .config_processor()
                .directory_grants_forget(connection, &request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::Call(method) => {
            server
                .call_processor()
                .call_operation(connection, method, &request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::MeetingGenerate(method) => {
            super::super::meeting_summary::generate(
                method,
                &server.channels,
                connection,
                &request.params,
                server.model.as_ref(),
                cancellation,
            )
            .await
        }
        WorkspaceCollabAsyncMethod::Channel(method) => {
            channel_operations::execute(&server.channels, connection, method, &request.params).await
        }
        WorkspaceCollabAsyncMethod::GitHubSandbox => {
            let params = decode(&request.params)?;
            let network = server
                .network_diagnostics
                .as_ref()
                .map(|d| d.network.clone());
            result(
                &sandbox::execute(
                    server.github_processor()?.as_ref(),
                    connection,
                    network,
                    params,
                    cancellation,
                )
                .await?,
            )
        }
        WorkspaceCollabAsyncMethod::GitHub(method) => {
            github_processor::GitHubRequestProcessor::dispatch(
                server.github_processor.as_deref(),
                server.history_store.as_deref(),
                method,
                &request.params,
                cancellation,
            )
            .await
        }
        WorkspaceCollabAsyncMethod::GitHubAccount(method) => {
            github_processor::account_request(
                server.github_accounts.as_ref(),
                method,
                &request.params,
                cancellation,
            )
            .await
        }
        WorkspaceCollabAsyncMethod::GitHubSession(method) => {
            server
                .session_github_processor()
                .session_github_references(method, &request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::IssueConfigure => {
            server
                .config_processor()
                .issue_configure(&request.params)
                .await
        }
        WorkspaceCollabAsyncMethod::Issue(method) => {
            issue_operations::IssueRequestProcessor::dispatch(
                server.issue_processor.as_deref(),
                method,
                &request.params,
                server.github_processor.as_deref(),
                server.config.as_deref(),
                cancellation,
            )
            .await
        }
        WorkspaceCollabAsyncMethod::IssueReporterSearch => {
            server
                .issue_reporter_processor()
                .issue_reporter_search(&request.params, cancellation)
                .await
        }
        WorkspaceCollabAsyncMethod::IssueReporterSubmit => {
            server
                .issue_reporter_processor()
                .issue_reporter_submit(&request.params)
                .await
        }
    }
    .map(Reply::Value)
}

use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum MemoriesSymphonyMethod {
    Sync(MemoriesSymphonySyncMethod),
    Async(MemoriesSymphonyAsyncMethod),
}

pub(super) enum MemoriesSymphonySyncMethod {
    MemoryDiagnosticsStart,
    MemoryDiagnosticsRead,
    MemoryDiagnosticsStop,
    MemoryDiagnosticsSubmit,
    MemoryDiagnosticsExport,
    SymphonyControl,
    SymphonyEnable,
    SymphonyPull,
    SymphonyProjectList,
    SymphonyProjectRead,
    SymphonyProjectDelete,
}

pub(super) enum MemoriesSymphonyAsyncMethod {
    LearningFeedback,
    LearningRead,
    LearningWrite,
    MemoryCitationRead,
    MemoryPolicyRead,
    MemoryPolicyUpdate,
    MemoryScopes,
    MemoryUpdate,
    MemoryAdd,
    MemoryList,
    MemoryRead,
    MemorySearch,
    MemoryDelete,
    SymphonyRead,
    SymphonySubmit,
    SymphonyPublish,
    SymphonyIssueRead,
    SymphonyIssueUpdate,
    SymphonyIssueSettingsUpdate,
    SymphonyMessages,
    SymphonyProjectCreate,
    SymphonyProjectUpdate,
    SymphonyProjectTeamEnsure,
    SymphonyProjectBotRemove,
    MessageHistoryAppend,
    MessageHistoryRead,
    MessageHistoryClear,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: MemoriesSymphonyMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        MemoriesSymphonyMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        MemoriesSymphonyMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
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
    method: MemoriesSymphonySyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        MemoriesSymphonySyncMethod::MemoryDiagnosticsStart => server
            .memory_diagnostics_processor
            .start(connection, &request.params),
        MemoriesSymphonySyncMethod::MemoryDiagnosticsRead => server
            .memory_diagnostics_processor
            .read(connection, &request.params),
        MemoriesSymphonySyncMethod::MemoryDiagnosticsStop => server
            .memory_diagnostics_processor
            .stop(connection, &request.params),
        MemoriesSymphonySyncMethod::MemoryDiagnosticsSubmit => server
            .memory_diagnostics_processor
            .submit(connection, &request.params),
        MemoriesSymphonySyncMethod::MemoryDiagnosticsExport => server
            .memory_diagnostics_processor
            .export(connection, &request.params),
        MemoriesSymphonySyncMethod::SymphonyControl => server
            .symphony_processor()
            .symphony_control(connection, &request.params),
        MemoriesSymphonySyncMethod::SymphonyEnable => server
            .symphony_processor()
            .symphony_enable(connection, &request.params),
        MemoriesSymphonySyncMethod::SymphonyPull => server
            .symphony_processor()
            .symphony_pull(connection, &request.params),
        MemoriesSymphonySyncMethod::SymphonyProjectList => server
            .symphony_project_processor()
            .list(connection, &request.params),
        MemoriesSymphonySyncMethod::SymphonyProjectRead => server
            .symphony_project_processor()
            .read(connection, &request.params),
        MemoriesSymphonySyncMethod::SymphonyProjectDelete => server
            .symphony_project_processor()
            .delete(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: MemoriesSymphonyAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
) -> Result<Reply<'r>, RpcError> {
    match method {
        MemoriesSymphonyAsyncMethod::LearningFeedback => {
            server.learning_feedback(connection, &request.params).await
        }
        MemoriesSymphonyAsyncMethod::LearningRead => {
            server.learning_read(connection, &request.params).await
        }
        MemoriesSymphonyAsyncMethod::LearningWrite => {
            server.learning_write(connection, &request.params).await
        }
        MemoriesSymphonyAsyncMethod::MemoryCitationRead => {
            server
                .memories_processor()
                .memory_citation_read(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemoryPolicyRead => {
            server
                .memories_processor()
                .memory_policy_read(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemoryPolicyUpdate => {
            server
                .memories_processor()
                .memory_policy_update(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemoryScopes => {
            server
                .memories_processor()
                .memory_scopes(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemoryUpdate => {
            server
                .memories_processor()
                .memory_update(connection, &request.params, cancellation)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemoryAdd => {
            server
                .memories_processor()
                .memory_add(connection, &request.params, cancellation)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemoryList => {
            server
                .memories_processor()
                .memory_list(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemoryRead => {
            server
                .memories_processor()
                .memory_read(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemorySearch => {
            server
                .memories_processor()
                .memory_search(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MemoryDelete => {
            server
                .memories_processor()
                .memory_delete(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyRead => {
            server.symphony_processor().symphony_read().await
        }
        MemoriesSymphonyAsyncMethod::SymphonySubmit => {
            server
                .symphony_processor()
                .symphony_submit(connection, &request.params, cancellation)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyPublish => {
            server
                .symphony_processor()
                .symphony_publish(connection, &request.params, cancellation)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyIssueRead => {
            server
                .symphony_processor()
                .symphony_issue_read(connection, &request.params, cancellation)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyIssueUpdate => {
            server
                .symphony_processor()
                .symphony_issue_update(connection, &request.params, cancellation)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyIssueSettingsUpdate => {
            server
                .symphony_processor()
                .symphony_update_issue_settings(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyMessages => {
            server
                .symphony_processor()
                .symphony_messages(&request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyProjectCreate => {
            server
                .symphony_project_processor()
                .create(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyProjectUpdate => {
            server
                .symphony_project_processor()
                .update(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyProjectTeamEnsure => {
            server
                .symphony_project_processor()
                .ensure_team(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::SymphonyProjectBotRemove => {
            server
                .symphony_project_processor()
                .remove_bot(connection, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MessageHistoryAppend => {
            server
                .message_history_processor
                .append(connection.authority, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MessageHistoryRead => {
            server
                .message_history_processor
                .read(connection.authority, &request.params)
                .await
        }
        MemoriesSymphonyAsyncMethod::MessageHistoryClear => {
            server
                .message_history_processor
                .clear(connection.authority)
                .await
        }
    }
    .map(Reply::Value)
}

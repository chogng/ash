use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch::Reply;
use super::super::speech_instructions;
use super::DispatchFuture;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum TurnsRuntimeMethod {
    Sync(TurnsRuntimeSyncMethod),
    Async(TurnsRuntimeAsyncMethod),
}

pub(super) enum TurnsRuntimeSyncMethod {
    SpeechInstructionsRead,
    SpeechInstructionsWrite,
    DiagnosticsRead,
    FeedbackPrepare,
}

pub(super) enum TurnsRuntimeAsyncMethod {
    TurnChangesList,
    TurnChangesSummary,
    TurnChangesSummaryFile,
    TurnChangesRead,
    TurnChangesReadFile,
    TurnChangesGenerateMessage,
    TurnChangesUpdateDraft,
    TurnChangesPrepareCommit,
    TurnChangesReadCommit,
    TurnChangesReadCommitFile,
    TurnChangesCommit,
    TurnChangesDiscardThread,
    ExtensionItems,
    WebSearchTake,
    QueueEdit,
    QueueEnqueue,
    QueueList,
    QueueCancel,
    Task(ClientMethod),
    NetworkRead,
    NetworkHttpConfigure,
    NetworkDiagnosticsRun,
    FeedbackUpload,
    ProjectConversationMembership,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: TurnsRuntimeMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        TurnsRuntimeMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        TurnsRuntimeMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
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
    method: TurnsRuntimeSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        TurnsRuntimeSyncMethod::SpeechInstructionsRead => speech_instructions::request(
            server.home.as_deref(),
            connection,
            speech_instructions::Operation::Read,
            &request.params,
        ),
        TurnsRuntimeSyncMethod::SpeechInstructionsWrite => speech_instructions::request(
            server.home.as_deref(),
            connection,
            speech_instructions::Operation::Write,
            &request.params,
        ),
        TurnsRuntimeSyncMethod::DiagnosticsRead => {
            server.diagnostics_processor().diagnostics_read()
        }
        TurnsRuntimeSyncMethod::FeedbackPrepare => server
            .diagnostics_processor()
            .feedback_prepare(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: TurnsRuntimeAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
) -> Result<Reply<'r>, RpcError> {
    match method {
        TurnsRuntimeAsyncMethod::TurnChangesList => {
            server
                .git_turn_changes_processor()
                .turn_changes_list(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesSummary => {
            server
                .git_turn_changes_processor()
                .turn_changes_summary(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesSummaryFile => {
            server
                .git_turn_changes_processor()
                .turn_changes_summary_file(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesRead => {
            server
                .git_turn_changes_processor()
                .turn_changes_read(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesReadFile => {
            server
                .git_turn_changes_processor()
                .turn_changes_read_file(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesGenerateMessage => {
            server
                .git_turn_changes_processor()
                .turn_changes_generate_message(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesUpdateDraft => {
            server
                .git_turn_changes_processor()
                .turn_changes_update_draft(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesPrepareCommit => {
            server
                .git_turn_changes_processor()
                .turn_changes_prepare_commit(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesReadCommit => {
            server
                .git_turn_changes_processor()
                .turn_changes_read_commit(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesReadCommitFile => {
            server
                .git_turn_changes_processor()
                .turn_changes_read_commit_file(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesCommit => {
            server
                .git_turn_changes_processor()
                .turn_changes_commit(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::TurnChangesDiscardThread => {
            server
                .git_turn_changes_processor()
                .turn_changes_discard_thread(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::WebSearchTake => {
            server
                .queue_processor()
                .take_web_search(connection, &request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::ExtensionItems => {
            server
                .queue_processor()
                .extension_items(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::QueueEdit => {
            server
                .queue_processor()
                .queue_edit(connection, &request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::QueueEnqueue => {
            server
                .queue_processor()
                .queue_enqueue(connection, &request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::QueueList => {
            server.queue_processor().queue_list(&request.params).await
        }
        TurnsRuntimeAsyncMethod::QueueCancel => {
            server.queue_processor().queue_cancel(&request.params).await
        }
        TurnsRuntimeAsyncMethod::Task(method) => {
            server
                .task_delivery_processor()
                .task_delivery_request(method, &request.params, cancellation)
                .await
        }
        TurnsRuntimeAsyncMethod::NetworkRead => server.network_processor().network_read().await,
        TurnsRuntimeAsyncMethod::NetworkHttpConfigure => {
            server
                .network_processor()
                .network_http_configure(&request.params)
                .await
        }
        TurnsRuntimeAsyncMethod::NetworkDiagnosticsRun => {
            server
                .network_processor()
                .network_diagnostics_run(cancellation)
                .await
        }
        TurnsRuntimeAsyncMethod::FeedbackUpload => {
            server
                .diagnostics_processor()
                .feedback_upload(connection, &request.params, cancellation)
                .await
        }
        TurnsRuntimeAsyncMethod::ProjectConversationMembership => {
            server
                .project_processor()
                .project_conversation_membership(connection, &request.params)
                .await
        }
    }
    .map(Reply::Value)
}

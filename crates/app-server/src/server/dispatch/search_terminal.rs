use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum SearchTerminalMethod {
    Sync(SearchTerminalSyncMethod),
    Async(SearchTerminalAsyncMethod),
}

pub(super) enum SearchTerminalSyncMethod {
    CancelOperation,
    FileFuzzyCancel,
    FileGlobCancel,
    GrepIndexStatus,
    GrepIndexRebuild,
    TerminalCommandSession,
    TerminalBackgroundShells,
    TerminalBackgroundShellStop,
}

pub(super) enum SearchTerminalAsyncMethod {
    FileGlob,
    FileFuzzy,
    InputCompletions,
    ContentSearchStart,
    ContentSearchRead,
    ContentSearchCancel,
    GrepIndexDisableAndDelete,
    TerminalProfileList,
    TerminalProfileResolve,
    TerminalEnvironmentRead,
    TerminalCreate,
    TerminalCreateInSessionDirectory,
    TerminalDetach,
    TerminalAttach,
    TerminalWrite,
    TerminalWriteBinary,
    TerminalProcessInfo,
    TerminalSendSignal,
    TerminalSetAutoReplies,
    TerminalResize,
    TerminalRead,
    TerminalClose,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: SearchTerminalMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        SearchTerminalMethod::Sync(method) => DispatchFuture::ready(dispatch_sync(
            server,
            method,
            connection,
            request,
            cancellation,
        )),
        SearchTerminalMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
            server,
            method,
            connection,
            request,
            cancellation,
            read_batch,
        ))),
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: SearchTerminalSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
) -> Result<Value, RpcError> {
    match method {
        SearchTerminalSyncMethod::CancelOperation => server
            .search_processor()
            .file_glob_cancel(connection, &request.params),
        SearchTerminalSyncMethod::FileFuzzyCancel => server
            .search_processor()
            .file_glob_cancel(connection, &request.params),
        SearchTerminalSyncMethod::FileGlobCancel => server
            .search_processor()
            .file_glob_cancel(connection, &request.params),
        SearchTerminalSyncMethod::GrepIndexStatus => server
            .search_processor()
            .grep_index_status(&request.params, cancellation),
        SearchTerminalSyncMethod::GrepIndexRebuild => server
            .search_processor()
            .grep_index_rebuild(&request.params, cancellation),
        SearchTerminalSyncMethod::TerminalCommandSession => server
            .terminal_processor()
            .terminal_command_session(connection, &request.params),
        SearchTerminalSyncMethod::TerminalBackgroundShells => server
            .terminal_processor()
            .terminal_background_shells(connection, &request.params),
        SearchTerminalSyncMethod::TerminalBackgroundShellStop => server
            .terminal_processor()
            .terminal_background_shell_stop(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'f, 'r>(
    server: &'f AppServer,
    method: SearchTerminalAsyncMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
) -> Result<Reply<'r>, RpcError>
where
    'r: 'f,
{
    match method {
        SearchTerminalAsyncMethod::FileGlob => {
            let snapshot = match read_batch {
                Some(request_dispatch::ReadBatch::Glob(batch, slots)) => {
                    Some((connection.glob_reads.as_ref(), batch, slots))
                }
                _ => None,
            };
            server
                .search_processor()
                .file_glob(&request.params, cancellation, snapshot)
                .await
        }
        SearchTerminalAsyncMethod::FileFuzzy => {
            server
                .search_processor()
                .file_fuzzy(&request.params, cancellation)
                .await
        }
        SearchTerminalAsyncMethod::InputCompletions => {
            server
                .input_completions(&request.params, cancellation)
                .await
        }
        SearchTerminalAsyncMethod::ContentSearchStart => {
            server
                .search_processor()
                .content_search_start(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::ContentSearchRead => {
            server
                .search_processor()
                .content_search_read(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::ContentSearchCancel => {
            server
                .search_processor()
                .content_search_cancel(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::GrepIndexDisableAndDelete => {
            server
                .config_processor()
                .grep_index_disable_and_delete(&request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalProfileList => {
            server
                .terminal_processor()
                .terminal_profile_list(&request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalProfileResolve => {
            server
                .terminal_processor()
                .terminal_profile_resolve(&request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalEnvironmentRead => {
            server
                .terminal_processor()
                .terminal_environment_read(&request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalCreate => {
            server
                .terminal_processor()
                .terminal_create(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalCreateInSessionDirectory => {
            server
                .terminal_processor()
                .terminal_create_in_session_directory(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalDetach => {
            server
                .terminal_processor()
                .terminal_detach(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalAttach => {
            server
                .terminal_processor()
                .terminal_attach(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalWrite => {
            server
                .terminal_processor()
                .terminal_write(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalWriteBinary => {
            server
                .terminal_processor()
                .terminal_write_binary(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalProcessInfo => {
            server
                .terminal_processor()
                .terminal_process_info(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalSendSignal => {
            server
                .terminal_processor()
                .terminal_send_signal(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalSetAutoReplies => {
            server
                .terminal_processor()
                .terminal_set_auto_replies(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalResize => {
            server
                .terminal_processor()
                .terminal_resize(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalRead => {
            server
                .terminal_processor()
                .terminal_read(connection, &request.params)
                .await
        }
        SearchTerminalAsyncMethod::TerminalClose => {
            server
                .terminal_processor()
                .terminal_close(connection, &request.params)
                .await
        }
    }
    .map(Reply::Value)
}

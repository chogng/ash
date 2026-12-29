use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use serde_json::Value;

pub(super) enum DebugTestingMethod {
    Sync(DebugTestingSyncMethod),
    Async(DebugTestingAsyncMethod),
}

pub(super) enum DebugTestingSyncMethod {
    TestingDiscover,
    TestingRun,
    TestingPrepareDebug,
    TestingRead,
    TestingCancel,
    TestingRelease,
    DebugWorkspaceRead,
    DebugWorkspaceWrite,
    DebugSessionPrepare,
    DebugSessionReserve,
    DebugSessionLifecycle,
    DebugConsole,
}

pub(super) enum DebugTestingAsyncMethod {
    DebugAdapterStart,
    DebugBreakpointsSet,
    DebugBreakpointsRead,
    DebugInspectionStart,
    DebugInspectionRead,
    DebugSessionInitialize,
    DebugExceptionsSet,
    DebugSessionConfigure,
    DebugSessionRequest,
    DebugSessionResponse,
    DebugSessionInput,
    DebugAdapterSend,
    DebugAdapterRead,
    DebugAdapterClose,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: DebugTestingMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        DebugTestingMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        DebugTestingMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
            server, method, connection, request,
        ))),
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: DebugTestingSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        DebugTestingSyncMethod::TestingDiscover => server
            .testing_processor()
            .testing_discover(connection, &request.params),
        DebugTestingSyncMethod::TestingRun => server
            .testing_processor()
            .testing_run(connection, &request.params),
        DebugTestingSyncMethod::TestingPrepareDebug => server
            .testing_processor()
            .testing_prepare_debug(connection, &request.params),
        DebugTestingSyncMethod::TestingRead => server
            .testing_processor()
            .testing_read(connection, &request.params),
        DebugTestingSyncMethod::TestingCancel => server
            .testing_processor()
            .testing_cancel(connection, &request.params),
        DebugTestingSyncMethod::TestingRelease => server
            .testing_processor()
            .testing_release(connection, &request.params),
        DebugTestingSyncMethod::DebugWorkspaceRead => server
            .debug_processor()
            .debug_workspace_read(&request.params),
        DebugTestingSyncMethod::DebugWorkspaceWrite => server
            .debug_processor()
            .debug_workspace_write(&request.params),
        DebugTestingSyncMethod::DebugSessionPrepare => server
            .debug_processor()
            .debug_session_prepare(connection, &request.params),
        DebugTestingSyncMethod::DebugSessionReserve => server
            .debug_processor()
            .debug_session_reserve(connection, &request.params),
        DebugTestingSyncMethod::DebugSessionLifecycle => server
            .debug_processor()
            .debug_session_lifecycle(connection, &request.params),
        DebugTestingSyncMethod::DebugConsole => server
            .debug_processor()
            .debug_console(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: DebugTestingAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Reply<'r>, RpcError> {
    match method {
        DebugTestingAsyncMethod::DebugAdapterStart => {
            server
                .debug_processor()
                .debug_adapter_start(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugBreakpointsSet => {
            server
                .debug_processor()
                .debug_breakpoints_set(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugBreakpointsRead => {
            server
                .debug_processor()
                .debug_breakpoints_read(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugInspectionStart => {
            server
                .debug_processor()
                .debug_inspection_start(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugInspectionRead => {
            server
                .debug_processor()
                .debug_inspection_read(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugSessionInitialize => {
            server
                .debug_processor()
                .debug_session_initialize(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugExceptionsSet => {
            server
                .debug_processor()
                .debug_exceptions_set(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugSessionConfigure => {
            server
                .debug_processor()
                .debug_session_configure(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugSessionRequest => {
            server
                .debug_processor()
                .debug_session_request(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugSessionResponse => {
            server
                .debug_processor()
                .debug_session_response(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugSessionInput => {
            server
                .debug_processor()
                .debug_session_input(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugAdapterSend => {
            server
                .debug_processor()
                .debug_adapter_send(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugAdapterRead => {
            server
                .debug_processor()
                .debug_adapter_read(connection, &request.params)
                .await
        }
        DebugTestingAsyncMethod::DebugAdapterClose => {
            server
                .debug_processor()
                .debug_adapter_close(connection, &request.params)
                .await
        }
    }
    .map(Reply::Value)
}

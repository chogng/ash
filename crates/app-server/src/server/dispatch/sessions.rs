use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::core_error;
use super::super::decode;
use super::super::request_dispatch::Reply;
use super::super::result;
use super::super::session_runtime_processor;
use super::DispatchFuture;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum SessionsMethod {
    Sync(SessionsSyncMethod),
    Async(SessionsAsyncMethod),
}

pub(super) enum SessionsSyncMethod {
    SessionEnvironmentProfileSave,
    SessionEnvironmentProfileRead,
    SessionRuntimeCancel,
    WireLogStart,
    WireLogStop,
    WireLogRead,
    AgentRoleList,
    AgentRoleCatalog,
    AgentRoleUserCreate,
    AgentRoleUserUpdate,
    AgentCapabilitiesRead,
    SessionCatalogUnsubscribe,
}

pub(super) enum SessionsAsyncMethod {
    SessionDirMove,
    SessionDirList,
    SessionDirAdd,
    SessionDirRemove,
    SessionDirectoryGrantSet,
    SessionCreate,
    SessionRuntimeInvoke,
    SessionRead,
    SessionTraceRead,
    SessionDebugLogsCollect,
    SessionTraceDiagnosticsRead,
    SessionTracePayloadRead,
    SessionTraceGraphRead,
    SessionCatalogRead,
    MessageCheckpoints,
    VoiceHistoryRead,
    ThreadHistoryState,
    AgentRead,
    AgentRoleUserDelete,
    AgentToolsRead,
    SessionUsageBySession,
    SessionUsageClear,
    SessionUsage,
    SessionList,
    SessionCatalogSubscribe,
    SessionSubscribe,
    SessionActivityTitle,
    SessionRequest,
    SessionUnsubscribe,
    ContextRead,
    SessionThreadRead,
    ToolResultTextRead,
    ThreadGoalGet,
    ThreadGoalSet,
    ThreadGoalClear,
    SessionThreadSubscribe,
    SessionThreadUnsubscribe,
    SessionMcpServersRead,
    SessionMcpServerEnablementSet,
    AgentToolsList,
    AgentToolsUpdate,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: SessionsMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        SessionsMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        SessionsMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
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
    method: SessionsSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        SessionsSyncMethod::SessionEnvironmentProfileSave => (|| {
            let params: ash_app_server_protocol::protocol::session::SessionEnvironmentProfileSaveParams = decode(&request.params)?;
            server
                .session_environments
                .save_profile(&params.environment_id, &params.variables.0)
                .map_err(core_error)?;
            result(&())
        })(),
        SessionsSyncMethod::SessionEnvironmentProfileRead => (|| {
            use ash_app_server_protocol::protocol::session::SessionEnvironmentProfileReadParams;
            use ash_app_server_protocol::protocol::session::SessionEnvironmentProfileReadResult;
            use ash_app_server_protocol::protocol::session::SessionEnvironmentVariables;
            let params: SessionEnvironmentProfileReadParams = decode(&request.params)?;
            let variables = server
                .session_environments
                .read_profile(&params.environment_id)
                .map_err(core_error)?;
            result(&SessionEnvironmentProfileReadResult {
                variables: variables.map(SessionEnvironmentVariables),
            })
        })(),
        SessionsSyncMethod::SessionRuntimeCancel => server
            .session_runtime_processor()
            .cancel(connection, &request.params),
        SessionsSyncMethod::WireLogStart => {
            let params: ash_app_server_protocol::protocol::diagnostics::WireLogParams =
                decode(&request.params)?;
            connection.wire_log.lock().unwrap().start(&params)?;
            result(&())
        }
        SessionsSyncMethod::WireLogStop => {
            let params: ash_app_server_protocol::protocol::diagnostics::WireLogParams =
                decode(&request.params)?;
            connection.wire_log.lock().unwrap().stop(&params)?;
            result(&())
        }
        SessionsSyncMethod::WireLogRead => {
            let params: ash_app_server_protocol::protocol::diagnostics::WireLogReadParams =
                decode(&request.params)?;
            result(
                &connection
                    .wire_log
                    .lock()
                    .unwrap()
                    .read(connection.connection_id, &params)?,
            )
        }
        SessionsSyncMethod::AgentRoleList => server.session_processor().agent_roles_list(),
        SessionsSyncMethod::AgentRoleCatalog => server.session_processor().agent_role_catalog(),
        SessionsSyncMethod::AgentRoleUserCreate => server
            .session_processor()
            .agent_role_user_create(connection, &request.params),
        SessionsSyncMethod::AgentRoleUserUpdate => server
            .session_processor()
            .agent_role_user_update(connection, &request.params),
        SessionsSyncMethod::AgentCapabilitiesRead => {
            server.agent_processor().agent_capabilities_read(connection)
        }
        SessionsSyncMethod::SessionCatalogUnsubscribe => server
            .session_processor()
            .session_catalog_unsubscribe(connection),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: SessionsAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
) -> Result<Reply<'r>, RpcError> {
    match method {
        SessionsAsyncMethod::SessionDirMove => {
            server
                .environment_processor()
                .session_dir_move(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionDirList => {
            server
                .environment_processor()
                .session_dir_list(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionDirAdd => {
            server
                .environment_processor()
                .session_dir_add(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionDirRemove => {
            server
                .environment_processor()
                .session_dir_remove(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionDirectoryGrantSet => {
            server
                .environment_processor()
                .session_directory_grant_set(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionCreate => {
            server
                .session_processor()
                .session_create(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionRuntimeInvoke => {
            session_runtime_processor::SessionRuntimeRequestProcessor::invoke(
                server.session_runtimes.as_ref(),
                &request.params,
                cancellation,
            )
            .await
        }
        SessionsAsyncMethod::SessionRead => {
            server
                .session_processor()
                .session_read(&request.params)
                .await
        }
        SessionsAsyncMethod::SessionTraceRead => {
            server
                .session_processor()
                .session_trace_read(&request.params)
                .await
        }
        SessionsAsyncMethod::SessionDebugLogsCollect => {
            let params: ash_app_server_protocol::protocol::diagnostics::AgentHostDebugLogsParams =
                decode(&request.params)?;
            server
                .threads
                .read_session_catalog(&params.session_id)
                .await
                .map_err(core_error)?
                .ok_or_else(|| RpcError::new(-32011, AppServerErrorName::CoreOperationFailed))?;
            server
                .diagnostics_processor()
                .collect_debug_logs(connection, cancellation)
        }
        SessionsAsyncMethod::SessionTraceDiagnosticsRead => {
            server
                .session_processor()
                .session_trace_diagnostics_read(&request.params)
                .await
        }
        SessionsAsyncMethod::SessionTracePayloadRead => {
            server
                .session_processor()
                .session_trace_payload_read(&request.params)
                .await
        }
        SessionsAsyncMethod::SessionTraceGraphRead => {
            server
                .session_processor()
                .session_trace_graph_read(&request.params)
                .await
        }
        SessionsAsyncMethod::SessionCatalogRead => {
            server
                .session_processor()
                .session_catalog_read(&request.params)
                .await
        }
        SessionsAsyncMethod::MessageCheckpoints => {
            server
                .agent_processor()
                .message_checkpoints(&request.params)
                .await
        }
        SessionsAsyncMethod::VoiceHistoryRead => {
            server
                .session_processor()
                .voice_history_read(&request.params)
                .await
        }
        SessionsAsyncMethod::ThreadHistoryState => {
            server
                .agent_processor()
                .thread_history_state(&request.params)
                .await
        }
        SessionsAsyncMethod::AgentRead => {
            server.session_processor().agent_read(&request.params).await
        }
        SessionsAsyncMethod::AgentRoleUserDelete => {
            server
                .agent_role_user_delete(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::AgentToolsRead => {
            server.agent_tools_read(connection, &request.params).await
        }
        SessionsAsyncMethod::SessionUsageBySession => {
            server
                .session_processor()
                .usage_by_session(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionUsageClear => {
            server
                .session_processor()
                .clear_usage(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionUsage => {
            server
                .session_processor()
                .session_usage(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionList => {
            server
                .session_processor()
                .session_list(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionCatalogSubscribe => {
            server
                .session_processor()
                .session_catalog_subscribe(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionSubscribe => {
            server
                .session_processor()
                .session_subscribe(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionActivityTitle => {
            server
                .agent_processor()
                .activity_title(&request.params, cancellation)
                .await
        }
        SessionsAsyncMethod::SessionRequest => {
            Box::pin(
                server
                    .agent_processor()
                    .session_request(connection, &request.params),
            )
            .await
        }
        SessionsAsyncMethod::SessionUnsubscribe => {
            server
                .session_processor()
                .session_unsubscribe(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::ContextRead => {
            server
                .agent_processor()
                .context_read(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionThreadRead => {
            server
                .agent_processor()
                .session_thread_read(&request.params)
                .await
        }
        SessionsAsyncMethod::ToolResultTextRead => {
            server
                .agent_processor()
                .tool_result_text_read(&request.params)
                .await
        }
        SessionsAsyncMethod::ThreadGoalGet => {
            server
                .agent_processor()
                .thread_goal_get(&request.params)
                .await
        }
        SessionsAsyncMethod::ThreadGoalSet => {
            server
                .agent_processor()
                .thread_goal_set(&request.params)
                .await
        }
        SessionsAsyncMethod::ThreadGoalClear => {
            server
                .agent_processor()
                .thread_goal_clear(&request.params)
                .await
        }
        SessionsAsyncMethod::SessionThreadSubscribe => {
            server
                .agent_processor()
                .session_thread_subscribe(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionThreadUnsubscribe => {
            server
                .agent_processor()
                .session_thread_unsubscribe(connection, &request.params)
                .await
        }
        SessionsAsyncMethod::SessionMcpServersRead => {
            let params: ash_app_server_protocol::protocol::mcp::SessionMcpServersParams =
                decode(&request.params)?;
            server.session_mcp_servers(&params.session_id, None).await
        }
        SessionsAsyncMethod::SessionMcpServerEnablementSet => {
            let params: ash_app_server_protocol::protocol::mcp::SessionMcpServerEnablementParams =
                decode(&request.params)?;
            server
                .session_mcp_servers(
                    &params.session_id,
                    Some((&params.server_id, params.enabled)),
                )
                .await
        }
        SessionsAsyncMethod::AgentToolsList => {
            let _: ash_app_server_protocol::protocol::config::AgentToolsListParams =
                decode(&request.params)?;
            server.agent_tools(connection, None).await
        }
        SessionsAsyncMethod::AgentToolsUpdate => {
            server
                .agent_tools(connection, Some(decode(&request.params)?))
                .await
        }
    }
    .map(Reply::Value)
}

use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use serde_json::Value;

pub(super) enum ConnectorsMcpMethod {
    Sync(ConnectorsMcpSyncMethod),
    Async(ConnectorsMcpAsyncMethod),
}

pub(super) enum ConnectorsMcpSyncMethod {
    ConnectorApiTokenConnect,
    ConnectorOAuthCancel,
    ConnectorDeviceOAuthCancel,
    ConnectorSetEnabled,
    ConnectorDisconnect,
    ConnectorCredentialCleanupRetry,
    McpOAuthCancel,
    InstructionList,
    SkillList,
    SkillSetEnablement,
    SkillResourceOpen,
}

pub(super) enum ConnectorsMcpAsyncMethod {
    ConnectorList,
    ConnectorOAuthStart,
    ConnectorOAuthComplete,
    ConnectorDeviceOAuthStart,
    ConnectorDeviceOAuthPoll,
    ConnectorOAuthRefresh,
    ConnectorOAuthRevoke,
    McpServerUpsert,
    McpServerRemove,
    McpServerSetEnablement,
    McpChatProvider,
    McpServerStatus,
    McpServerConnect,
    McpServerDisconnect,
    McpOAuthStart,
    McpOAuthComplete,
    McpOAuthLogout,
    McpOAuthRefresh,
    McpOAuthRevoke,
    SkillSourceAdd,
    SkillSourceRemove,
    SkillSourceSetEnablement,
    HookList,
    HookUpsert,
    HookRemove,
    HookSetEnablement,
    HookEventSetEnablement,
    InstructionImportPreview,
    InstructionImport,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: ConnectorsMcpMethod,
    connection: &'f mut ConnectionState,
    request: &'f mut JsonRpcRequest<Value>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        ConnectorsMcpMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        ConnectorsMcpMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
            server, method, connection, request,
        ))),
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: ConnectorsMcpSyncMethod,
    connection: &mut ConnectionState,
    request: &mut JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        ConnectorsMcpSyncMethod::ConnectorApiTokenConnect => server
            .connector_processor
            .connector_api_token_connect(std::mem::take(&mut request.params)),
        ConnectorsMcpSyncMethod::ConnectorOAuthCancel => server
            .connector_processor
            .connector_oauth_cancel(&request.params),
        ConnectorsMcpSyncMethod::ConnectorDeviceOAuthCancel => server
            .connector_processor
            .connector_device_oauth_cancel(&request.params),
        ConnectorsMcpSyncMethod::ConnectorSetEnabled => server
            .connector_processor
            .connector_set_enabled(&request.params),
        ConnectorsMcpSyncMethod::ConnectorDisconnect => server
            .connector_processor
            .connector_disconnect(&request.params),
        ConnectorsMcpSyncMethod::ConnectorCredentialCleanupRetry => server
            .connector_processor
            .connector_credential_cleanup_retry(&request.params),
        ConnectorsMcpSyncMethod::McpOAuthCancel => server
            .mcp_processor()
            .mcp_oauth_cancel(connection, &request.params),
        ConnectorsMcpSyncMethod::InstructionList => server
            .instruction_processor()
            .instruction_list(&request.params),
        ConnectorsMcpSyncMethod::SkillList => server.skill_processor().skill_list(&request.params),
        ConnectorsMcpSyncMethod::SkillSetEnablement => server
            .skill_processor()
            .skill_set_enablement(&request.params),
        ConnectorsMcpSyncMethod::SkillResourceOpen => server
            .skill_processor()
            .skill_resource_open(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: ConnectorsMcpAsyncMethod,
    connection: &mut ConnectionState,
    request: &mut JsonRpcRequest<Value>,
) -> Result<Reply<'r>, RpcError> {
    match method {
        ConnectorsMcpAsyncMethod::ConnectorList => {
            server.connector_processor.connector_list().await
        }
        ConnectorsMcpAsyncMethod::ConnectorOAuthStart => {
            server
                .connector_processor
                .connector_oauth_start(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::ConnectorOAuthComplete => {
            server
                .connector_processor
                .connector_oauth_complete(std::mem::take(&mut request.params))
                .await
        }
        ConnectorsMcpAsyncMethod::ConnectorDeviceOAuthStart => {
            server
                .connector_processor
                .connector_device_oauth_start(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::ConnectorDeviceOAuthPoll => {
            server
                .connector_processor
                .connector_device_oauth_poll(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::ConnectorOAuthRefresh => {
            server
                .connector_processor
                .connector_oauth_refresh(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::ConnectorOAuthRevoke => {
            server
                .connector_processor
                .connector_oauth_revoke(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpServerUpsert => {
            server
                .config_processor()
                .mcp_server_upsert(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpServerRemove => {
            server
                .config_processor()
                .mcp_server_remove(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpServerSetEnablement => {
            server
                .config_processor()
                .mcp_server_set_enablement(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpChatProvider => {
            server.mcp_processor().chat_provider(&request.params).await
        }
        ConnectorsMcpAsyncMethod::McpServerStatus => {
            server.mcp_processor().mcp_server_status().await
        }
        ConnectorsMcpAsyncMethod::McpServerConnect => {
            server
                .mcp_processor()
                .mcp_server_connect(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpServerDisconnect => {
            server
                .mcp_processor()
                .mcp_server_disconnect(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpOAuthStart => {
            server
                .mcp_processor()
                .mcp_oauth_start(connection, &request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpOAuthComplete => {
            server
                .mcp_processor()
                .mcp_oauth_complete(connection, std::mem::take(&mut request.params))
                .await
        }
        ConnectorsMcpAsyncMethod::McpOAuthLogout => {
            server
                .mcp_processor()
                .mcp_oauth_logout(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpOAuthRefresh => {
            server
                .mcp_processor()
                .mcp_oauth_refresh(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::McpOAuthRevoke => {
            server
                .mcp_processor()
                .mcp_oauth_revoke(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::SkillSourceAdd => {
            server
                .config_processor()
                .skill_source_add(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::SkillSourceRemove => {
            server
                .config_processor()
                .skill_source_remove(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::SkillSourceSetEnablement => {
            server
                .config_processor()
                .skill_source_set_enablement(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::HookList => {
            server
                .extension_config_processor()
                .hook_list(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::HookUpsert => {
            server
                .extension_config_processor()
                .hook_upsert(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::HookRemove => {
            server
                .extension_config_processor()
                .hook_remove(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::HookSetEnablement => {
            server
                .extension_config_processor()
                .hook_set_enablement(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::HookEventSetEnablement => {
            server
                .extension_config_processor()
                .hook_event_set_enablement(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::InstructionImportPreview => {
            server
                .instruction_import_processor()
                .instruction_import_preview(&request.params)
                .await
        }
        ConnectorsMcpAsyncMethod::InstructionImport => {
            server
                .instruction_import_processor()
                .instruction_import(&request.params)
                .await
        }
    }
    .map(Reply::Value)
}

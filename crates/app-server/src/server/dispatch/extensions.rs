use super::super::AppServer;
use super::super::ConnectionAuthority;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use serde_json::Value;

pub(super) enum ExtensionsMethod {
    Sync(ExtensionsSyncMethod),
    Async(ExtensionsAsyncMethod),
}

pub(super) enum ExtensionsSyncMethod {
    PluginList,
    PluginInstallLocal,
    PluginArchive(ClientMethod),
    ExtensionsSources,
    ExtensionsUpdates,
    ExtensionsUpdateControl(ClientMethod),
    ExtensionsSourceMutation(ClientMethod),
    ExtensionsRecommendationEnvironment,
    ExtensionsLookup,
    ExtensionsSearch,
    ExtensionsSearchPage,
    ExtensionsIcon,
    ExtensionsGet,
    ExtensionsDownload,
    ExtensionsInstall,
    ExtensionsUpdate,
    ExtensionsUninstall,
    ExtensionsListInstalled,
    ExtensionsAcquireCapability,
    ExtensionsProviderInspection(ClientMethod),
    ExtensionsSetToolPermission,
    ExtensionsReleaseCapability,
    ExtensionsOpenResource,
    PluginEnable,
    PluginDisable,
    PluginGrant,
    PluginRevokeGrant,
    PluginUninstall,
    ExtensionList,
    ExtensionResourceOpen,
    ExtensionColorThemeRead,
    ExtensionHostList,
    ExtensionHostInvokeRead,
    ExtensionHostInvokeCancel,
}

pub(super) enum ExtensionsAsyncMethod {
    ExtensionsEditorExtension(ClientMethod),
    ExtensionsSetBuiltInProviderEnablement,
    PluginRequestUpsert,
    PluginRequestRemove,
    PluginRequestSetEnablement,
    ExtensionHostActivate,
    ExtensionHostStart,
    ExtensionHostReconcile,
    ExtensionHostInvokeStart,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: ExtensionsMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        ExtensionsMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        ExtensionsMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
            server, method, connection, request,
        ))),
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: ExtensionsSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        ExtensionsSyncMethod::PluginList => server.plugin_processor().plugin_list(),
        ExtensionsSyncMethod::PluginInstallLocal => server
            .plugin_processor()
            .plugin_install_local(&request.params),
        ExtensionsSyncMethod::PluginArchive(method) => {
            if !connection.allows_extension_source_configuration() {
                return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
            }
            if method == ClientMethod::PluginInstallArchive {
                server
                    .plugin_processor()
                    .plugin_install_archive(&request.params, |archive| {
                        server
                            .extension_packages_processor()
                            .install_offline(archive)
                    })
            } else {
                server
                    .plugin_processor()
                    .plugin_export_archive(&request.params, server.plugins_manager.as_deref())
            }
        }
        ExtensionsSyncMethod::ExtensionsSources => server
            .extension_packages_processor()
            .extension_sources(&request.params),
        ExtensionsSyncMethod::ExtensionsUpdates => server
            .extension_packages_processor()
            .extension_updates(connection, &request.params),
        ExtensionsSyncMethod::ExtensionsUpdateControl(method) => {
            if !connection.allows_extension_source_configuration() {
                return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
            }
            if method == ClientMethod::ExtensionsSetUpdatePolicy {
                server
                    .extension_packages_processor()
                    .extension_update_policy(connection, &request.params)
            } else {
                server
                    .extension_packages_processor()
                    .extension_check_updates(connection, &request.params)
            }
        }
        ExtensionsSyncMethod::ExtensionsSourceMutation(method) => {
            if !connection.allows_extension_source_configuration() {
                return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
            }
            if method == ClientMethod::ExtensionsAddSource {
                server
                    .extension_packages_processor()
                    .extension_source_add(&request.params)
            } else {
                server
                    .extension_packages_processor()
                    .extension_source_set_enabled(&request.params)
            }
        }
        ExtensionsSyncMethod::ExtensionsRecommendationEnvironment => server
            .extension_packages_processor()
            .extension_recommendations_environment(&request.params),
        ExtensionsSyncMethod::ExtensionsLookup => server
            .extension_packages_processor()
            .extension_packages_lookup(&request.params),
        ExtensionsSyncMethod::ExtensionsSearch => server
            .extension_packages_processor()
            .extension_packages_search(&request.params),
        ExtensionsSyncMethod::ExtensionsSearchPage => server
            .extension_packages_processor()
            .extension_packages_search_page(&request.params),
        ExtensionsSyncMethod::ExtensionsIcon => server
            .extension_packages_processor()
            .extension_packages_icon(&request.params),
        ExtensionsSyncMethod::ExtensionsGet => server
            .extension_packages_processor()
            .extension_packages_get(&request.params),
        ExtensionsSyncMethod::ExtensionsDownload => server
            .extension_packages_processor()
            .extension_packages_download(&request.params),
        ExtensionsSyncMethod::ExtensionsInstall => server
            .extension_packages_processor()
            .extension_packages_install(&request.params),
        ExtensionsSyncMethod::ExtensionsUpdate => server
            .extension_packages_processor()
            .extension_packages_update(&request.params),
        ExtensionsSyncMethod::ExtensionsUninstall => server
            .extension_packages_processor()
            .extension_packages_uninstall(&request.params),
        ExtensionsSyncMethod::ExtensionsListInstalled => server
            .extension_packages_processor()
            .extension_packages_list_installed(&request.params),
        ExtensionsSyncMethod::ExtensionsAcquireCapability => server
            .extension_packages_processor()
            .extension_packages_acquire_capability(connection, &request.params),
        ExtensionsSyncMethod::ExtensionsProviderInspection(method) => {
            {
                // Authenticated Browser clients may inspect shared provider state without
                // receiving the product host's authority to change it.
                if !connection.allows_product_host_capabilities()
                    && connection.authority != ConnectionAuthority::Browser
                {
                    return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
                }
                let processor = server.extension_packages_processor();
                if method == ClientMethod::ExtensionsToolDetails {
                    processor.extension_packages_tool_details(&request.params)
                } else {
                    processor.extension_packages_built_in_providers(connection, &request.params)
                }
            }
        }
        ExtensionsSyncMethod::ExtensionsSetToolPermission => {
            if !connection.allows_product_host_capabilities() {
                return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
            }
            server
                .extension_packages_processor()
                .extension_packages_set_tool_permission(connection, &request.params)
        }
        ExtensionsSyncMethod::ExtensionsReleaseCapability => server
            .extension_packages_processor()
            .extension_packages_release_capability(connection, &request.params),
        ExtensionsSyncMethod::ExtensionsOpenResource => server
            .extension_packages_processor()
            .extension_packages_open_resource(connection, &request.params),
        ExtensionsSyncMethod::PluginEnable => {
            server.plugin_processor().plugin_enable(&request.params)
        }
        ExtensionsSyncMethod::PluginDisable => {
            server.plugin_processor().plugin_disable(&request.params)
        }
        ExtensionsSyncMethod::PluginGrant => {
            server.plugin_processor().plugin_grant(&request.params)
        }
        ExtensionsSyncMethod::PluginRevokeGrant => server
            .plugin_processor()
            .plugin_revoke_grant(&request.params),
        ExtensionsSyncMethod::PluginUninstall => {
            server.plugin_processor().plugin_uninstall(&request.params)
        }
        ExtensionsSyncMethod::ExtensionList => {
            server.extension_processor().extension_list(&request.params)
        }
        ExtensionsSyncMethod::ExtensionResourceOpen => server
            .extension_processor()
            .extension_resource_open(connection, &request.params),
        ExtensionsSyncMethod::ExtensionColorThemeRead => server
            .extension_processor()
            .extension_color_theme_read(&request.params),
        ExtensionsSyncMethod::ExtensionHostList => server
            .extension_host_processor()
            .extension_host_list(connection),
        ExtensionsSyncMethod::ExtensionHostInvokeRead => server
            .extension_host_processor()
            .extension_host_invoke_read(connection, &request.params),
        ExtensionsSyncMethod::ExtensionHostInvokeCancel => server
            .extension_host_processor()
            .extension_host_invoke_cancel(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: ExtensionsAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Reply<'r>, RpcError> {
    match method {
        ExtensionsAsyncMethod::ExtensionsEditorExtension(method) => {
            if !connection.allows_product_host_capabilities() {
                return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
            }
            if method == ClientMethod::ExtensionsEditorExtensions {
                server
                    .extension_packages_processor()
                    .extension_packages_editor_extensions(&request.params)
            } else {
                server
                    .extension_packages_processor()
                    .extension_packages_set_editor_extension_policy(&request.params)
                    .await
            }
        }
        ExtensionsAsyncMethod::ExtensionsSetBuiltInProviderEnablement => {
            if !connection.allows_product_host_capabilities() {
                return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
            }
            server
                .extension_packages_processor()
                .extension_packages_set_built_in_provider_enablement(connection, &request.params)
                .await
        }
        ExtensionsAsyncMethod::PluginRequestUpsert => {
            server
                .extension_config_processor()
                .plugin_request_upsert(&request.params)
                .await
        }
        ExtensionsAsyncMethod::PluginRequestRemove => {
            server
                .extension_config_processor()
                .plugin_request_remove(&request.params)
                .await
        }
        ExtensionsAsyncMethod::PluginRequestSetEnablement => {
            server
                .extension_config_processor()
                .plugin_request_set_enablement(&request.params)
                .await
        }
        ExtensionsAsyncMethod::ExtensionHostActivate => {
            server
                .extension_host_processor()
                .extension_host_activate(connection, &request.params)
                .await
        }
        ExtensionsAsyncMethod::ExtensionHostStart => {
            server
                .extension_host_processor()
                .extension_host_start(connection, &request.params)
                .await
        }
        ExtensionsAsyncMethod::ExtensionHostReconcile => {
            server
                .extension_host_processor()
                .extension_host_reconcile(connection, &request.params)
                .await
        }
        ExtensionsAsyncMethod::ExtensionHostInvokeStart => {
            server
                .extension_host_processor()
                .extension_host_invoke_start(connection, &request.params)
                .await
        }
    }
    .map(Reply::Value)
}

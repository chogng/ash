use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum ConfigAccountsMethod {
    Sync(ConfigAccountsSyncMethod),
    Async(ConfigAccountsAsyncMethod),
}

pub(super) enum ConfigAccountsSyncMethod {
    ApprovalEnvironmentCancel,
    SecretsStatus,
    ProviderApiKeySet,
    ProviderApiKeyRemove,
}

pub(super) enum ConfigAccountsAsyncMethod {
    ConfigRead,
    ApprovalEnvironmentRead,
    ApprovalEnvironmentScan,
    ApprovalEnvironmentSave,
    AccountRead,
    AccountRateLimitsRead,
    AccountLoginStart,
    AccountLoginCancel,
    AccountLogout,
    ModelList,
    ModelAvailability,
    ModelPreferencesUpdate,
    ProviderModelsList,
    ProviderProbe,
    ProviderList,
    ProviderSubscriptionQuotaRead,
    ProviderSubscriptionReuseSet,
    SecretsAuthorize,
    SecretsStorageModeSet,
    ConfigUpdate,
    ExecPolicyRuleUpsert,
    ExecPolicyRuleRemove,
    SettingsSearch,
    ToolSearchConfigure,
    CommitMessageAuthorize,
    CommitMessageRevoke,
    LanguageServerConfigure,
    LanguageServerSetEnabled,
    LanguageServerRemove,
    ProviderConfigure,
    ProviderRemove,
    LanguageServers,
    LanguageServerControl,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: ConfigAccountsMethod,
    connection: &'f mut ConnectionState,
    request: &'f mut JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        ConfigAccountsMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        ConfigAccountsMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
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
    method: ConfigAccountsSyncMethod,
    connection: &mut ConnectionState,
    request: &mut JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        ConfigAccountsSyncMethod::ApprovalEnvironmentCancel => server
            .approval_environment_processor()
            .approval_environment_cancel(connection, &request.params),
        ConfigAccountsSyncMethod::SecretsStatus => {
            server.secret_processor.secrets_status(&request.params)
        }
        ConfigAccountsSyncMethod::ProviderApiKeySet => server
            .provider_processor()
            .provider_api_key_set(std::mem::take(&mut request.params)),
        ConfigAccountsSyncMethod::ProviderApiKeyRemove => server
            .provider_processor()
            .provider_api_key_remove(std::mem::take(&mut request.params)),
    }
}

#[inline(never)]
async fn dispatch_async<'f, 'r>(
    server: &'f AppServer,
    method: ConfigAccountsAsyncMethod,
    connection: &'f mut ConnectionState,
    request: &'f mut JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
) -> Result<Reply<'r>, RpcError>
where
    'r: 'f,
{
    match method {
        ConfigAccountsAsyncMethod::ConfigRead => match read_batch {
            Some(request_dispatch::ReadBatch::Config(batch, slots)) => {
                return connection
                    .config_reads
                    .read(batch, slots, async || {
                        server.config_processor().config_read().await
                    })
                    .await
                    .map(Reply::Shared);
            }
            _ => server
                .config_processor()
                .config_read()
                .await
                .map(Reply::Value),
        },
        ConfigAccountsAsyncMethod::ApprovalEnvironmentRead => ({
            server
                .approval_environment_processor()
                .approval_environment_read(connection, &request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ApprovalEnvironmentScan => ({
            server
                .approval_environment_processor()
                .approval_environment_scan(connection, &request.params, cancellation)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ApprovalEnvironmentSave => ({
            server
                .approval_environment_processor()
                .approval_environment_save(connection, &request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::AccountRead => {
            (server.account_processor().account_read().await).map(Reply::Value)
        }
        ConfigAccountsAsyncMethod::AccountRateLimitsRead => ({
            server
                .account_processor()
                .account_rate_limits_read(&request.params, cancellation)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::AccountLoginStart => ({
            server
                .account_processor()
                .account_login_start(connection, &request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::AccountLoginCancel => ({
            server
                .account_processor()
                .account_login_cancel(connection, &request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::AccountLogout => ({
            server
                .account_processor()
                .account_logout(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ModelList => {
            ({ server.models_processor().model_list(&request.params).await }).map(Reply::Value)
        }
        ConfigAccountsAsyncMethod::ModelAvailability => ({
            server
                .models_processor()
                .model_availability(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ModelPreferencesUpdate => ({
            server
                .models_processor()
                .model_preferences_update(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ProviderModelsList => ({
            server
                .models_processor()
                .provider_models_list(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ProviderProbe => ({
            server
                .provider_processor()
                .provider_probe(std::mem::take(&mut request.params))
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ProviderList => {
            (server.provider_processor().provider_list().await).map(Reply::Value)
        }
        ConfigAccountsAsyncMethod::ProviderSubscriptionQuotaRead => ({
            server
                .provider_processor()
                .provider_subscription_quota_read(&request.params, cancellation)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ProviderSubscriptionReuseSet => ({
            server
                .provider_processor()
                .provider_subscription_reuse_set(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::SecretsAuthorize => ({
            server
                .secret_storage_recovery_response(
                    server.secret_processor.secrets_authorize(&request.params)?,
                )
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::SecretsStorageModeSet => ({
            server
                .secret_storage_recovery_response(
                    server
                        .secret_processor
                        .secrets_storage_mode_set(&request.params)?,
                )
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ConfigUpdate => ({
            server
                .config_processor()
                .config_update(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ExecPolicyRuleUpsert => ({
            server
                .config_processor()
                .exec_policy_rule_upsert(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ExecPolicyRuleRemove => ({
            server
                .config_processor()
                .exec_policy_rule_remove(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::SettingsSearch => ({
            server
                .settings_search
                .search(
                    &request.params,
                    server.config.as_deref(),
                    server.semantic_model_provider.as_ref(),
                    cancellation,
                )
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ToolSearchConfigure => ({
            server
                .config_processor()
                .tool_search_configure(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::CommitMessageAuthorize => ({
            server
                .config_processor()
                .commit_message_authorize(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::CommitMessageRevoke => ({
            server
                .config_processor()
                .commit_message_revoke(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::LanguageServerConfigure => ({
            server
                .config_processor()
                .language_server_configure(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::LanguageServerSetEnabled => ({
            server
                .config_processor()
                .language_server_set_enabled(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::LanguageServerRemove => ({
            server
                .config_processor()
                .language_server_remove(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ProviderConfigure => ({
            server
                .config_processor()
                .provider_configure(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::ProviderRemove => ({
            server
                .config_processor()
                .provider_remove(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::LanguageServers => ({
            server
                .language_processor(connection.connection_id)
                .language_servers(&request.params)
                .await
        })
        .map(Reply::Value),
        ConfigAccountsAsyncMethod::LanguageServerControl => ({
            server
                .language_processor(connection.connection_id)
                .language_server_control(&request.params)
                .await
        })
        .map(Reply::Value),
    }
}

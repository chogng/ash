use super::RpcError;
use super::account_operations::kimi_error;
use super::account_operations::kimi_limit;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::account::AccountStatusDto;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::provider::ProviderApiKeyPolicyDto;
use ash_app_server_protocol::protocol::provider::ProviderApiKeyRemoveParams;
use ash_app_server_protocol::protocol::provider::ProviderApiKeySetParams;
use ash_app_server_protocol::protocol::provider::ProviderApiKeySetResult;
use ash_app_server_protocol::protocol::provider::ProviderCatalogEntryDto;
use ash_app_server_protocol::protocol::provider::ProviderConnectionSelectionDto;
use ash_app_server_protocol::protocol::provider::ProviderListResult;
use ash_app_server_protocol::protocol::provider::ProviderMonthlyUsageDto;
use ash_app_server_protocol::protocol::provider::ProviderSubscriptionQuotaReadParams;
use ash_app_server_protocol::protocol::provider::ProviderSubscriptionQuotaReadResult;
use ash_app_server_protocol::protocol::provider::ProviderSubscriptionRenewal;
use ash_app_server_protocol::protocol::provider::ProviderSubscriptionReuse;
use ash_async_utils::CancellationToken;
use ash_model_provider::ProviderConnectionSelection;
use ash_model_provider::ProviderCredentialError;
use ash_protocol::ModelConnectionId;
use model_provider_info::ApiKeyPolicy;
use serde_json::Value;

/// Borrows only the providers domain services for one request.
/// Composition retains their lifetimes; this adapter cannot access other server state.
pub(super) struct ProviderRequestProcessor<'a> {
    config: &'a Option<super::Arc<super::ConfigStore>>,
    login: &'a Option<super::Arc<ash_login::LoginService>>,
    provider_credentials: &'a Option<super::Arc<super::ProviderCredentialService>>,
    provider_runtime: &'a Option<super::Arc<ash_model_provider::ModelProviderRuntime>>,
    updates: &'a super::Arc<super::UpdateBroker>,
}

impl<'a> ProviderRequestProcessor<'a> {
    pub(super) async fn provider_subscription_reuse_set(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProviderSubscriptionReuse = decode(params)?;
        if params.connection != "kimi-desktop" {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let runtime = self
            .provider_runtime
            .as_ref()
            .ok_or_else(provider_credentials_unavailable)?;
        match &params.renewal {
            Some(renewal) if params.enabled => {
                runtime
                    .set_kimi_desktop_renewal(&renewal.scope, renewal.enabled)
                    .await
            }
            Some(_) => return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams)),
            None => runtime.set_kimi_desktop_reuse(params.enabled).await,
        }
        .map_err(|_| RpcError::new(-32030, AppServerErrorName::AccountOperationFailed))?;
        self.updates
            .publish_provider_subscription_reuse_changed(&params);
        result(&params)
    }

    pub(super) async fn provider_subscription_quota_read(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: ProviderSubscriptionQuotaReadParams = decode(params)?;
        if params.connection != "kimi-desktop" {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let runtime = self
            .provider_runtime
            .as_ref()
            .ok_or_else(provider_credentials_unavailable)?;
        let quota = runtime
            .read_kimi_desktop_usage(cancellation)
            .await
            .map_err(kimi_error)?;
        result(&ProviderSubscriptionQuotaReadResult {
            membership_status: match quota.membership_error {
                Some(ash_kimi::KimiErrorKind::Authentication) => {
                    Some(AccountStatusDto::ReauthenticationRequired)
                }
                Some(_) => Some(AccountStatusDto::Unavailable),
                None if quota.plan.is_some() || quota.monthly.is_some() => {
                    Some(AccountStatusDto::Ready)
                }
                None => None,
            },
            plan: quota.plan,
            monthly: quota.monthly.map(|balance| ProviderMonthlyUsageDto {
                used_percent: balance.amount_used_ratio * 100.0,
                code_used_percent: balance.kimi_code_used_ratio.map(|ratio| ratio * 100.0),
                expires_at: balance
                    .expire_time
                    .and_then(|time| u64::try_from(time.timestamp()).ok()),
            }),
            renewal: quota.renewal.map(|state| ProviderSubscriptionRenewal {
                scope: state.scope,
                enabled: state.enabled,
            }),
            limits: quota
                .total
                .into_iter()
                .map(|window| kimi_limit("kimi-total", None, 0, window))
                .collect(),
        })
    }

    pub(super) fn new(
        config: &'a Option<super::Arc<super::ConfigStore>>,
        login: &'a Option<super::Arc<ash_login::LoginService>>,
        provider_credentials: &'a Option<super::Arc<super::ProviderCredentialService>>,
        provider_runtime: &'a Option<super::Arc<ash_model_provider::ModelProviderRuntime>>,
        updates: &'a super::Arc<super::UpdateBroker>,
    ) -> Self {
        Self {
            config,
            login,
            provider_credentials,
            provider_runtime,
            updates,
        }
    }
}

impl<'a> ProviderRequestProcessor<'a> {
    pub(super) fn configured_credentials(
        &self,
    ) -> Result<ash_model_provider::ProviderCredentialService, RpcError> {
        let credentials = self
            .provider_credentials
            .as_ref()
            .ok_or_else(provider_credentials_unavailable)?;
        let Some(store) = &self.config else {
            return Ok(credentials.as_ref().clone());
        };
        let config = store
            .read_snapshot()
            .map_err(|_| provider_credentials_unavailable())?;
        credentials
            .with_configs(config.values.connections.values())
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))
    }
    pub(super) async fn provider_probe(&self, params: Value) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::provider::ProviderProbeParams;
        use ash_app_server_protocol::protocol::provider::ProviderProbeResult;
        let params: ProviderProbeParams = decode(&params)?;
        let config = super::config_operations::provider_config_from_dto(params.config)?;
        let runtime = self
            .provider_runtime
            .as_ref()
            .ok_or_else(provider_credentials_unavailable)?;
        let response = match runtime
            .probe_connection_async(
                &config,
                params.api_key.map(|key| key.into_bytes()),
                params.model.as_deref(),
            )
            .await
        {
            Ok(None) => ProviderProbeResult::Passed,
            Ok(Some(models)) => ProviderProbeResult::Models { models },
            Err(error) => ProviderProbeResult::Failed {
                message: probe_error(error),
            },
        };
        result(&response)
    }

    pub(super) async fn provider_list(&self) -> Result<Value, RpcError> {
        let config = self
            .config
            .as_ref()
            .ok_or_else(provider_credentials_unavailable)?
            .read_snapshot_async()
            .await
            .map_err(|_| provider_credentials_unavailable())?;
        let accounts = match &self.login {
            Some(login) => Some(
                login
                    .refresh()
                    .await
                    .map_err(|_| provider_credentials_unavailable())?,
            ),
            None => None,
        };
        let selection = match &self.provider_runtime {
            Some(runtime) => Some(
                runtime
                    .resolve_connection_selection(&config.values.connections)
                    .await
                    .map_err(|_| provider_credentials_unavailable())?,
            ),
            None => None,
        };
        let providers = self
            .provider_credentials
            .as_ref()
            .ok_or_else(provider_credentials_unavailable)?
            .with_configs(config.values.connections.values())
            .map_err(|_| provider_credentials_unavailable())?
            .catalog()
            .map_err(provider_credential_error)?
            .into_iter()
            .map(|entry| {
                let oauth = matches!(
                    entry.connection.as_str(),
                    "chatgpt-subscription"
                        | "chatgpt-plan"
                        | "kimi-subscription"
                        | "xai-subscription"
                        | "bigmodel-coding-plan"
                        | "zai-coding-plan"
                        | "bigmodel-start-plan"
                        | "zai-start-plan"
                );
                let external = matches!(entry.connection.as_str(), "kimi-desktop" | "kimi-cli");
                let reason = selection
                    .as_ref()
                    .and_then(|selection| selection.reasons.get(&entry.connection));
                let ready = if let Some(reason) = reason {
                    matches!(
                        reason,
                        ProviderConnectionSelection::Selected
                            | ProviderConnectionSelection::LowerPriority { .. }
                    )
                } else if oauth {
                    accounts.as_ref().is_some_and(|state| {
                        state.accounts.iter().any(|account| {
                            account.account.provider == entry.connection.as_str()
                                && account.status == ash_login::AccountStatus::Ready
                        })
                    })
                } else {
                    !external
                        && (entry.api_key_configured
                            || entry.api_key_policy != ApiKeyPolicy::Required)
                };
                ProviderCatalogEntryDto {
                    active: matches!(reason, Some(ProviderConnectionSelection::Selected)),
                    configured: config.values.connections.contains_key(&entry.connection)
                        || ((oauth || external) && ready)
                        || matches!(reason, Some(ProviderConnectionSelection::Disconnected)),
                    ready,
                    access: match entry.access_mode {
                        model_provider_info::ProviderAccessMode::Api => {
                            ash_protocol::ModelAccess::ApiKey
                        }
                        model_provider_info::ProviderAccessMode::Subscription => {
                            ash_protocol::ModelAccess::Subscription
                        }
                    },
                    connection: entry.connection.to_string(),
                    provider: entry.provider.to_string(),
                    display_name: entry.display_name,
                    api_key_policy: api_key_policy_dto(entry.api_key_policy),
                    api_key_configured: entry.api_key_configured,
                }
            })
            .collect();
        let connection_selection = selection.map_or_else(Default::default, |selection| {
            selection
                .reasons
                .into_iter()
                .map(|(connection, reason)| {
                    let dto = match reason {
                        ProviderConnectionSelection::Selected => {
                            ProviderConnectionSelectionDto::Selected
                        }
                        ProviderConnectionSelection::LowerPriority {
                            selected_connection,
                        } => ProviderConnectionSelectionDto::LowerPriority {
                            selected_connection: selected_connection.to_string(),
                        },
                        ProviderConnectionSelection::CredentialsNotReady => {
                            ProviderConnectionSelectionDto::CredentialsNotReady
                        }
                        ProviderConnectionSelection::ConfigurationRequired => {
                            ProviderConnectionSelectionDto::ConfigurationRequired
                        }
                        ProviderConnectionSelection::Disconnected => {
                            ProviderConnectionSelectionDto::Disconnected
                        }
                    };
                    (connection.to_string(), dto)
                })
                .collect()
        });
        result(&ProviderListResult {
            providers,
            connection_selection,
        })
    }

    pub(super) fn provider_api_key_remove(&self, params: Value) -> Result<Value, RpcError> {
        let params: ProviderApiKeyRemoveParams = decode(&params)?;
        let connection = ModelConnectionId::new(params.connection)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        self.configured_credentials()?
            .remove_api_key(&connection)
            .map_err(provider_credential_error)?;
        self.updates
            .publish_provider_api_key_changed(ProviderApiKeySetResult {
                connection: connection.to_string(),
                api_key_configured: false,
            });
        result(&ProviderApiKeySetResult {
            connection: connection.to_string(),
            api_key_configured: false,
        })
    }

    pub(super) fn provider_api_key_set(&self, params: Value) -> Result<Value, RpcError> {
        let params: ProviderApiKeySetParams = decode(&params)?;
        let connection = ModelConnectionId::new(params.connection)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let store = self
            .config
            .as_ref()
            .ok_or_else(provider_credentials_unavailable)?;
        let snapshot = store
            .read_snapshot()
            .map_err(|_| provider_credentials_unavailable())?;
        let config = snapshot
            .values
            .connections
            .get(&connection)
            .cloned()
            .unwrap_or_else(|| {
                model_provider_info::ModelProviderConfig::for_connection(connection.clone())
            });
        config
            .validate_static()
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        self.configured_credentials()?
            .set_api_key(&connection, params.api_key.into_bytes())
            .map_err(provider_credential_error)?;
        // Saving a credential does not choose the request route. Each model binding reads the
        // available connections and applies the subscription-first policy.
        let saved = store.apply(ash_config::ConfigCommandRequest {
            command_id: ash_protocol::CommandId::new(format!(
                "connect-{connection}-{}",
                snapshot.revision.get()
            ))
            .expect("generated command ID"),
            expected_revision: snapshot.revision,
            command: ash_config::UserConfigCommand::SaveConnection {
                connection: connection.clone(),
                config,
            },
        });
        self.updates
            .publish_provider_api_key_changed(ProviderApiKeySetResult {
                connection: connection.to_string(),
                api_key_configured: true,
            });
        saved?;
        result(&ProviderApiKeySetResult {
            connection: connection.to_string(),
            api_key_configured: true,
        })
    }
}

fn provider_credentials_unavailable() -> RpcError {
    RpcError::new(-32093, AppServerErrorName::ProviderCredentialsUnavailable)
}

fn provider_credential_error(error: ProviderCredentialError) -> RpcError {
    match error {
        ProviderCredentialError::UnknownProvider
        | ProviderCredentialError::ApiKeyUnsupported
        | ProviderCredentialError::InvalidApiKey => {
            RpcError::new(-32602, AppServerErrorName::InvalidParams)
        }
        ProviderCredentialError::SecretStore(error) => {
            super::secret_operations::storage_error(error.kind())
        }
        ProviderCredentialError::ApiKeyMissing(_)
        | ProviderCredentialError::InvalidStoredApiKey(_) => RpcError::new(
            -32094,
            AppServerErrorName::ProviderCredentialOperationFailed,
        ),
    }
}

fn api_key_policy_dto(policy: ApiKeyPolicy) -> ProviderApiKeyPolicyDto {
    match policy {
        ApiKeyPolicy::Unsupported => ProviderApiKeyPolicyDto::Unsupported,
        ApiKeyPolicy::Optional => ProviderApiKeyPolicyDto::Optional,
        ApiKeyPolicy::Required => ProviderApiKeyPolicyDto::Required,
    }
}

fn probe_error(error: ash_model_provider::ModelProviderError) -> String {
    use ash_model_provider::ModelProviderError;
    match error {
        ModelProviderError::AuthFailed(_) | ModelProviderError::Credential(_) => {
            "Authentication failed · Check the API key".into()
        }
        ModelProviderError::Api(ash_model_provider::ApiError::HttpStatus(401 | 403)) => {
            "Authentication failed · Check the API key and model access".into()
        }
        ModelProviderError::Api(ash_model_provider::ApiError::HttpStatus(status)) => {
            format!("Endpoint returned HTTP {status} · Check the URL, API type and model ID")
        }
        ModelProviderError::InvalidResponse(_) => {
            "Endpoint returned an invalid response · Check the API type".into()
        }
        ModelProviderError::InvalidRequest(_) | ModelProviderError::Config(_) => {
            "Invalid connection settings · Check the URL and model ID".into()
        }
        _ => "Endpoint test failed · Check the connection, API type and model availability".into(),
    }
}

use super::ConnectionState;
use super::RpcError;
use super::UpdateBroker;
use super::account_usage::Request as UsageRequest;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::account::AccountDto;
use ash_app_server_protocol::protocol::account::AccountLoginCancelParams;
use ash_app_server_protocol::protocol::account::AccountLoginCancelResult;
use ash_app_server_protocol::protocol::account::AccountLoginCancelStatusDto;
use ash_app_server_protocol::protocol::account::AccountLoginCompleted;
use ash_app_server_protocol::protocol::account::AccountLoginCompletionStatusDto;
use ash_app_server_protocol::protocol::account::AccountLoginFailureDto;
use ash_app_server_protocol::protocol::account::AccountLoginMethodDto;
use ash_app_server_protocol::protocol::account::AccountLoginStartParams;
use ash_app_server_protocol::protocol::account::AccountLoginStartResult;
use ash_app_server_protocol::protocol::account::AccountLogoutParams;
use ash_app_server_protocol::protocol::account::AccountLogoutResult;
use ash_app_server_protocol::protocol::account::AccountLogoutStatusDto;
use ash_app_server_protocol::protocol::account::AccountRateLimitsReadParams;
use ash_app_server_protocol::protocol::account::AccountReadResult;
use ash_app_server_protocol::protocol::account::AccountStatusDto;
use ash_app_server_protocol::protocol::account::AccountUpdated;
use ash_app_server_protocol::protocol::account::GitHubAccessDto;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_login::AccountSnapshot;
use ash_login::AccountState;
use ash_login::AccountStatus;
use ash_login::BeginLogin;
use ash_login::CancelLoginOutcome;
use ash_login::LoginCompletion;
use ash_login::LoginCompletionOutcome;
use ash_login::LoginError;
use ash_login::LoginErrorKind;
use ash_login::LoginEvents;
use ash_login::LoginId;
use ash_login::LoginMethod;
use ash_login::LogoutOutcome;
use serde_json::Value;
use std::sync::Arc;

/// Borrows only the account domain services for one request.
/// Composition retains their lifetimes; this adapter cannot access other server state.
pub(super) struct AccountRequestProcessor<'a> {
    chatgpt: &'a Option<super::Arc<ash_chatgpt::ChatGptAccount>>,
    glm_accounts: &'a std::collections::BTreeMap<String, super::Arc<ash_glm::GlmOAuth>>,
    kimi: &'a Option<super::Arc<ash_kimi::KimiOAuth>>,
    login: &'a Option<super::Arc<ash_login::LoginService>>,
    supergrok: &'a Option<super::Arc<supergrok::SuperGrokOAuth>>,
    updates: &'a super::Arc<super::UpdateBroker>,
}

impl<'a> AccountRequestProcessor<'a> {
    pub(super) fn new(
        chatgpt: &'a Option<super::Arc<ash_chatgpt::ChatGptAccount>>,
        glm_accounts: &'a std::collections::BTreeMap<String, super::Arc<ash_glm::GlmOAuth>>,
        kimi: &'a Option<super::Arc<ash_kimi::KimiOAuth>>,
        login: &'a Option<super::Arc<ash_login::LoginService>>,
        supergrok: &'a Option<super::Arc<supergrok::SuperGrokOAuth>>,
        updates: &'a super::Arc<super::UpdateBroker>,
    ) -> Self {
        Self {
            chatgpt,
            glm_accounts,
            kimi,
            login,
            supergrok,
            updates,
        }
    }
}

impl<'a> AccountRequestProcessor<'a> {
    pub(super) async fn cancel_connection_logins(&self, connection_id: u64) {
        if let Some(login) = self.login {
            for id in self.updates.take_connection_logins(connection_id) {
                if let Ok(id) = ash_login::LoginId::new(id) {
                    let _ = login.cancel(&id).await;
                }
            }
        }
    }

    pub(super) async fn account_rate_limits_read(
        &self,
        params: &Value,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: AccountRateLimitsReadParams = decode(params)?;
        if params.account_id.trim().is_empty() {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let request = if params.provider == supergrok::SUPERGROK_SUBSCRIPTION_PROVIDER_ID {
            let subscription = self
                .supergrok
                .as_ref()
                .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::AccountUnavailable))?
                .read_subscription(&params.account_id, cancellation)
                .await
                .map_err(supergrok_error)?;
            UsageRequest::supergrok(subscription)
        } else if params.provider == ash_kimi::KIMI_PROVIDER_ID {
            let (account, usage) = self
                .kimi
                .as_ref()
                .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::AccountUnavailable))?
                .read_subscription(&params.account_id, cancellation)
                .await
                .map_err(kimi_error)?;
            UsageRequest::kimi(account, usage)
        } else if let Some(account) = self.glm_accounts.get(&params.provider) {
            if account.is_start_plan() {
                let usage = account
                    .read_start_plan(&params.account_id, cancellation)
                    .await
                    .map_err(glm_usage_error)?;
                UsageRequest::start(usage)
            } else {
                let usage = account
                    .read_usage(&params.account_id, cancellation)
                    .await
                    .map_err(glm_usage_error)?;
                UsageRequest::coding(usage)
            }
        } else if params.provider == ash_chatgpt::CHATGPT_SUBSCRIPTION_PROVIDER_ID {
            let usage = self
                .chatgpt
                .as_ref()
                .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::AccountUnavailable))?
                .read_rate_limits(&params.account_id, cancellation)
                .await
                .map_err(usage_error)?;
            UsageRequest::chatgpt(usage)
        } else {
            return Err(RpcError::new(
                -32030,
                AppServerErrorName::AccountRateLimitsUnavailable,
            ));
        };
        // The provider already checked the credential used for HTTP. Discard
        // an in-flight conversion if that login is revoked or replaced meanwhile.
        let login = || -> Result<_, RpcError> {
            let Some(login) = self.login else {
                return Ok(None);
            };
            let state = login.read().map_err(login_error)?;
            Ok(state
                .accounts
                .into_iter()
                .find(|item| {
                    item.account.provider == params.provider
                        && item.account.account_id == params.account_id
                })
                .map(|item| (item.credential_revision, item.status)))
        };
        let before = login()?;
        let usage = request.read(&params, cancellation).await?;
        if before.is_some() && before != login()? {
            return Err(RpcError::new(-32030, AppServerErrorName::AccountChanged));
        }
        result(&usage)
    }

    pub(super) async fn account_read(&self) -> Result<Value, RpcError> {
        let login = self.login_service()?;
        result(&account_state_dto(
            login.refresh().await.map_err(login_error)?,
        ))
    }

    pub(super) async fn account_login_start(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: AccountLoginStartParams = decode(params)?;
        let method = match params.method {
            AccountLoginMethodDto::ChatGptPlanBrowser { account_id } => {
                LoginMethod::ChatGptPlanBrowser { account_id }
            }
            AccountLoginMethodDto::OpenAiChatGptBrowser => LoginMethod::OpenAiChatGptBrowser,
            AccountLoginMethodDto::OpenAiChatGptDeviceCode => LoginMethod::OpenAiChatGptDeviceCode,
            AccountLoginMethodDto::Provider { provider, method } => {
                for id in [&provider, &method] {
                    exec_server_protocol::validate_id(id)
                        .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
                }
                LoginMethod::Provider { provider, method }
            }
            AccountLoginMethodDto::KimiDeviceCode => LoginMethod::KimiDeviceCode,
            AccountLoginMethodDto::XaiDeviceCode => LoginMethod::XaiDeviceCode,
            AccountLoginMethodDto::BigModelBrowser => LoginMethod::BigModelBrowser,
            AccountLoginMethodDto::ZaiBrowser => LoginMethod::ZaiBrowser,
            AccountLoginMethodDto::BigModelStartPlanBrowser => {
                LoginMethod::BigModelStartPlanBrowser
            }
            AccountLoginMethodDto::ZaiStartPlanBrowser => LoginMethod::ZaiStartPlanBrowser,
            AccountLoginMethodDto::GitHubBrowser => LoginMethod::GitHubBrowser,
            AccountLoginMethodDto::GitHubAccess { account_id, access } => {
                LoginMethod::GitHubAccess {
                    account_id,
                    access: match access {
                        GitHubAccessDto::Repository => ash_login::GitHubAccess::Repository,
                        GitHubAccessDto::Notifications => ash_login::GitHubAccess::Notifications,
                    },
                }
            }
            AccountLoginMethodDto::GitHubEnterpriseBrowser { host } => {
                LoginMethod::GitHubEnterpriseBrowser { host }
            }
        };
        let login = self.login_service()?;
        let mut assigned = None;
        let started = login
            .begin_with_identity(method, |id| {
                self.updates
                    .register_login_owner(id.as_str(), connection.connection_id);
                assigned = Some(id.clone());
                Ok(())
            })
            .await;
        if started.is_err()
            && let Some(id) = assigned
        {
            self.updates.forget_login_owner(id.as_str());
        }
        let started = started.map_err(login_error)?;
        result(&match started {
            BeginLogin::Connected { login_id, .. } => AccountLoginStartResult::Connected {
                login_id: login_id.to_string(),
            },
            BeginLogin::Browser {
                login_id,
                authorization_url,
            } => AccountLoginStartResult::Browser {
                login_id: login_id.to_string(),
                authorization_url,
            },
            BeginLogin::DeviceCode {
                login_id,
                verification_url,
                user_code,
            } => AccountLoginStartResult::DeviceCode {
                login_id: login_id.to_string(),
                verification_url,
                user_code,
            },
        })
    }

    pub(super) async fn account_login_cancel(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: AccountLoginCancelParams = decode(params)?;
        let login_id = LoginId::new(params.login_id).map_err(login_error)?;
        if !self
            .updates
            .owns_login(login_id.as_str(), connection.connection_id)
        {
            return result(&AccountLoginCancelResult {
                status: AccountLoginCancelStatusDto::NotFound,
            });
        }
        let status = match self
            .login_service()?
            .cancel(&login_id)
            .await
            .map_err(login_error)?
        {
            CancelLoginOutcome::Cancelled => AccountLoginCancelStatusDto::Cancelled,
            CancelLoginOutcome::NotFound => AccountLoginCancelStatusDto::NotFound,
        };
        self.updates.forget_login_owner(login_id.as_str());
        result(&AccountLoginCancelResult { status })
    }

    pub(super) async fn account_logout(&self, params: &Value) -> Result<Value, RpcError> {
        let params: AccountLogoutParams = decode(params)?;
        let outcome = if let Some(account_id) = params.account_id {
            self.login_service()?
                .logout_account(&ash_login::AccountRef {
                    provider: params.provider,
                    account_id,
                })
                .await
        } else {
            self.login_service()?
                .logout_provider(&params.provider)
                .await
        }
        .map_err(login_error)?;
        let status = match outcome {
            LogoutOutcome::LoggedOut => AccountLogoutStatusDto::LoggedOut,
            LogoutOutcome::AlreadyLoggedOut => AccountLogoutStatusDto::AlreadyLoggedOut,
        };
        result(&AccountLogoutResult { status })
    }

    fn login_service(&self) -> Result<&'a ash_login::LoginService, RpcError> {
        self.login
            .as_deref()
            .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::AccountUnavailable))
    }
}

fn usage_error(error: ash_chatgpt::ChatGptUsageError) -> RpcError {
    use ash_chatgpt::ChatGptUsageError;
    let code = match error {
        ChatGptUsageError::InvalidAccount => -32602,
        ChatGptUsageError::Cancelled => -32800,
        _ => -32030,
    };
    let name = match error {
        ChatGptUsageError::InvalidAccount => AppServerErrorName::InvalidParams,
        ChatGptUsageError::AccountUnavailable => AppServerErrorName::AccountUnavailable,
        ChatGptUsageError::AccountChanged => AppServerErrorName::AccountChanged,
        ChatGptUsageError::AuthenticationRequired => {
            AppServerErrorName::AccountAuthenticationRequired
        }
        ChatGptUsageError::Cancelled => AppServerErrorName::RequestCancelled,
        ChatGptUsageError::RequestFailed => AppServerErrorName::AccountOperationFailed,
    };
    RpcError::new(code, name)
}

pub(super) struct AppServerLoginEvents {
    updates: Arc<UpdateBroker>,
}

impl AppServerLoginEvents {
    pub(super) fn new(updates: Arc<UpdateBroker>) -> Self {
        Self { updates }
    }
}

impl LoginEvents for AppServerLoginEvents {
    fn login_completed(&self, completion: LoginCompletion) {
        let status = match completion.outcome {
            LoginCompletionOutcome::Succeeded { .. } => AccountLoginCompletionStatusDto::Succeeded,
            LoginCompletionOutcome::Failed { failure } => AccountLoginCompletionStatusDto::Failed {
                failure: AccountLoginFailureDto {
                    code: failure.code,
                    message: failure.message,
                },
            },
        };
        self.updates
            .publish_account_login_completed(AccountLoginCompleted {
                login_id: completion.login_id.to_string(),
                status,
                account: account_state_dto(completion.account_state),
            });
    }

    fn account_updated(&self, state: AccountState) {
        self.updates.publish_account_updated(AccountUpdated {
            account: account_state_dto(state),
        });
    }
}

fn account_state_dto(state: AccountState) -> AccountReadResult {
    AccountReadResult {
        revision: state.revision.to_string(),
        accounts: state.accounts.into_iter().map(account_dto).collect(),
    }
}

fn account_dto(account: AccountSnapshot) -> AccountDto {
    AccountDto {
        provider: account.account.provider,
        account_id: account.account.account_id,
        email: account.email,
        display_name: account.display_name,
        organization: account.organization,
        plan: account.plan,
        status: match account.status {
            AccountStatus::Ready => AccountStatusDto::Ready,
            AccountStatus::ReauthenticationRequired => AccountStatusDto::ReauthenticationRequired,
            AccountStatus::Unavailable => AccountStatusDto::Unavailable,
        },
        credential_revision: account.credential_revision.to_string(),
    }
}

fn login_error(error: LoginError) -> RpcError {
    let name = match error.kind() {
        LoginErrorKind::InvalidInput => AppServerErrorName::InvalidParams,
        LoginErrorKind::Unavailable => AppServerErrorName::AccountUnavailable,
        LoginErrorKind::NotFound => AppServerErrorName::AccountLoginNotFound,
        LoginErrorKind::Conflict => AppServerErrorName::AccountLoginConflict,
        LoginErrorKind::ExternalLoginRequired => AppServerErrorName::AccountExternalLoginRequired,
        LoginErrorKind::Driver => AppServerErrorName::AccountOperationFailed,
    };
    RpcError::new(-32030, name)
}

fn supergrok_error(error: supergrok::SuperGrokError) -> RpcError {
    let name = match error.kind() {
        supergrok::SuperGrokErrorKind::Cancelled => AppServerErrorName::RequestCancelled,
        supergrok::SuperGrokErrorKind::AccountChanged => AppServerErrorName::AccountChanged,
        supergrok::SuperGrokErrorKind::Authentication => {
            AppServerErrorName::AccountAuthenticationRequired
        }
        _ => AppServerErrorName::AccountOperationFailed,
    };
    RpcError::new(
        if error.kind() == supergrok::SuperGrokErrorKind::Cancelled {
            -32800
        } else {
            -32030
        },
        name,
    )
}

pub(super) fn kimi_error(error: ash_kimi::KimiError) -> RpcError {
    use ash_kimi::KimiErrorKind;
    let name = match error.kind() {
        KimiErrorKind::Cancelled => AppServerErrorName::RequestCancelled,
        KimiErrorKind::Authentication => AppServerErrorName::AccountAuthenticationRequired,
        KimiErrorKind::AccountChanged => AppServerErrorName::AccountChanged,
        KimiErrorKind::Unavailable => AppServerErrorName::AccountOperationFailed,
    };
    RpcError::new(
        if error.kind() == KimiErrorKind::Cancelled {
            -32800
        } else {
            -32030
        },
        name,
    )
}

fn glm_usage_error(error: ash_glm::GlmUsageError) -> RpcError {
    let name = match error {
        ash_glm::GlmUsageError::Unavailable => AppServerErrorName::AccountUnavailable,
        ash_glm::GlmUsageError::AccountChanged => AppServerErrorName::AccountChanged,
        ash_glm::GlmUsageError::AuthenticationRequired => {
            AppServerErrorName::AccountAuthenticationRequired
        }
        ash_glm::GlmUsageError::Cancelled => AppServerErrorName::RequestCancelled,
        ash_glm::GlmUsageError::RequestFailed => AppServerErrorName::AccountOperationFailed,
    };
    RpcError::new(
        if error == ash_glm::GlmUsageError::Cancelled {
            -32800
        } else {
            -32030
        },
        name,
    )
}

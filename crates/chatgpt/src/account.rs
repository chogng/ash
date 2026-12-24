use crate::ChatGptApiTarget;
use crate::ChatGptOAuth;
use crate::credential::AccountIdentity;
use ash_async_utils::CancellationToken;
use backend_client::RequestError;
use backend_client::chatgpt::BASE_URL;
use backend_client::chatgpt::Client;
use backend_client::chatgpt::RateLimits;
use backend_client::chatgpt::RouteStyle;
use std::fmt;
use std::sync::Arc;

/// Account-scoped failures safe to expose through the product protocol.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChatGptUsageError {
    InvalidAccount,
    AccountUnavailable,
    AccountChanged,
    AuthenticationRequired,
    Cancelled,
    RequestFailed,
}

impl fmt::Display for ChatGptUsageError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::InvalidAccount => "invalid ChatGPT account identity",
            Self::AccountUnavailable => "ChatGPT account is unavailable",
            Self::AccountChanged => "ChatGPT account changed during the usage query",
            Self::AuthenticationRequired => "ChatGPT authentication is required",
            Self::Cancelled => "ChatGPT usage query cancelled",
            Self::RequestFailed => "ChatGPT usage query failed",
        })
    }
}

impl std::error::Error for ChatGptUsageError {}

/// Queries the signed-in ChatGPT account while OAuth retains credential ownership.
pub struct ChatGptAccount {
    auth: Arc<ChatGptOAuth>,
}

impl ChatGptAccount {
    pub fn new(auth: Arc<ChatGptOAuth>) -> Self {
        Self { auth }
    }

    /// Reads usage for exactly this account, recovering authentication at most once.
    /// Credential management follows the same ownership rules as model requests.
    pub async fn read_rate_limits(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<RateLimits, ChatGptUsageError> {
        let (result, identity) = self
            .read(
                account_id,
                cancellation,
                RouteStyle::ChatGpt,
                |client, token| Box::pin(client.read_rate_limit_status(token)),
            )
            .await?;
        if result
            .usage
            .account_id
            .as_deref()
            .is_some_and(|id| id != identity.account_id)
            || result
                .user_id
                .as_deref()
                .is_some_and(|id| id != identity.user_id)
        {
            return Err(ChatGptUsageError::AccountChanged);
        }
        Ok(result.usage)
    }

    pub(crate) async fn read_config_bundle(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<backend_client::chatgpt::ConfigBundle, ChatGptUsageError> {
        self.read(
            account_id,
            cancellation,
            RouteStyle::Codex,
            |client, token| Box::pin(client.read_config_bundle(token)),
        )
        .await
        .map(|(bundle, _)| bundle)
    }

    async fn read<T>(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
        style: RouteStyle,
        read: impl for<'a> Fn(
            &'a Client<'a>,
            &'a CancellationToken,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = Result<T, RequestError>> + Send + 'a>,
        > + Send
        + Sync,
    ) -> Result<(T, AccountIdentity), ChatGptUsageError> {
        if account_id.trim().is_empty() {
            return Err(ChatGptUsageError::InvalidAccount);
        }
        check_cancelled(cancellation)?;
        let identity = self.account_identity(account_id).await?;
        // A started credential refresh must commit rotated tokens even if this query is cancelled.
        let target = self.auth.api_target_for(BASE_URL).await;
        check_cancelled(cancellation)?;
        self.check_usage_account(&identity).await?;
        let target = target.map_err(|_| ChatGptUsageError::AccountUnavailable)?;
        // The target must still identify the requested account after a concurrent refresh.
        check_target_account(&target, &identity)?;
        let attempt = async |target: &ChatGptApiTarget| {
            let client = Client::new(self.auth.client.as_ref(), target.api_target(), style)?;
            read(&client, cancellation).await
        };
        let result = match attempt(&target).await {
            Err(RequestError::HttpStatus(401)) => {
                check_cancelled(cancellation)?;
                self.check_usage_account(&identity).await?;
                let recovered = self.auth.recover_unauthorized_for(&target, BASE_URL).await;
                check_cancelled(cancellation)?;
                self.check_usage_account(&identity).await?;
                let recovered = recovered.map_err(|_| ChatGptUsageError::AccountUnavailable)?;
                let Some(recovered) = recovered else {
                    self.auth.note_rejected(&target).await;
                    return Err(ChatGptUsageError::AuthenticationRequired);
                };
                check_target_account(&recovered, &identity)?;
                let result = attempt(&recovered).await;
                if matches!(result, Err(RequestError::HttpStatus(401))) {
                    self.auth.note_rejected(&recovered).await;
                }
                result
            }
            result => result,
        };
        check_cancelled(cancellation)?;
        self.check_usage_account(&identity).await?;
        result
            .map(|value| (value, identity))
            .map_err(|error| match error {
                RequestError::Cancelled => ChatGptUsageError::Cancelled,
                RequestError::HttpStatus(401) => ChatGptUsageError::AuthenticationRequired,
                _ => ChatGptUsageError::RequestFailed,
            })
    }

    async fn account_identity(
        &self,
        account_id: &str,
    ) -> Result<AccountIdentity, ChatGptUsageError> {
        let credential = self
            .auth
            .load_credential()
            .await
            .map_err(|_| ChatGptUsageError::AccountUnavailable)?
            .ok_or(ChatGptUsageError::AccountUnavailable)?;
        if credential.account_id.as_deref() != Some(account_id) {
            return Err(ChatGptUsageError::AccountChanged);
        }
        credential
            .identity()
            .map_err(|_| ChatGptUsageError::AccountUnavailable)
    }

    async fn check_usage_account(
        &self,
        identity: &AccountIdentity,
    ) -> Result<(), ChatGptUsageError> {
        if self.account_identity(&identity.account_id).await? != *identity {
            return Err(ChatGptUsageError::AccountChanged);
        }
        Ok(())
    }
}

fn check_target_account(
    target: &ChatGptApiTarget,
    identity: &AccountIdentity,
) -> Result<(), ChatGptUsageError> {
    if target.identity == *identity {
        Ok(())
    } else {
        Err(ChatGptUsageError::AccountChanged)
    }
}

fn check_cancelled(cancellation: &CancellationToken) -> Result<(), ChatGptUsageError> {
    if cancellation.is_cancelled() {
        Err(ChatGptUsageError::Cancelled)
    } else {
        Ok(())
    }
}

#[cfg(test)]
#[path = "account_tests.rs"]
mod tests;

/// Account API service used by usage queries and network diagnostics.
pub fn usage_endpoint() -> &'static str {
    BASE_URL
}

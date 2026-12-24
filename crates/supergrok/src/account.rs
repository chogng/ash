use crate::BorrowedAccount;
use crate::SuperGrokError;
use crate::SuperGrokErrorKind;
use crate::SuperGrokOAuth;
use crate::TokenCredential;
use ash_async_utils::CancellationToken;
use backend_client::RequestError;
use backend_client::supergrok::Account;
use backend_client::supergrok::Billing;
use backend_client::supergrok::CatalogModel;
use backend_client::supergrok::Client;
use backend_client::supergrok::Settings;
use std::sync::atomic::Ordering;

/// Account-scoped subscription data; no credentials or model-generation state.
#[derive(Clone, Debug, PartialEq)]
pub struct Subscription {
    pub account: Account,
    pub settings: Settings,
    pub billing: Option<Billing>,
}

impl Subscription {
    /// Returns the account's current tier using the service's user-facing name when available.
    pub fn plan(&self) -> Option<&str> {
        settings_plan(&self.settings).or_else(|| {
            self.account
                .subscription_tier
                .as_deref()
                .filter(|tier| !tier.trim().is_empty())
        })
    }
}

fn settings_plan(settings: &Settings) -> Option<&str> {
    settings
        .subscription_tier_display
        .as_deref()
        .filter(|tier| !tier.trim().is_empty())
        .or_else(|| {
            settings
                .subscription_tier
                .as_deref()
                .filter(|tier| !tier.trim().is_empty())
        })
}

impl SuperGrokOAuth {
    pub async fn models(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Vec<CatalogModel>, SuperGrokError> {
        self.read_backend(account_id, cancellation, |client, token| {
            Box::pin(client.read_models(token))
        })
        .await
    }

    /// Refreshes display metadata without replacing the local login identity or rotated tokens.
    pub async fn refresh_account(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Account, SuperGrokError> {
        self.refresh_account_and_settings(account_id, cancellation)
            .await
            .map(|(account, _)| account)
    }

    async fn refresh_account_and_settings(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<(Account, Settings), SuperGrokError> {
        let generation = {
            let _lock = self.lock_credentials().await?;
            self.check_account(account_id, cancellation)?;
            self.account_reads.fetch_add(1, Ordering::Relaxed) + 1
        };
        let account = self
            .read_backend(account_id, cancellation, |client, token| {
                Box::pin(client.read_account(token))
            })
            .await?;
        {
            let _lock = self.lock_credentials().await?;
            check_cancelled(cancellation)?;
            let mut credential = self.active_credential()?.ok_or_else(account_changed)?;
            if self.account_reads.load(Ordering::Relaxed) != generation
                || credential.account_id != account_id
                || credential.profile.as_ref().is_some_and(|previous| {
                    previous.user_id != account.user_id
                        || previous.principal_id != account.principal_id
                        || previous.team_id != account.team_id
                })
            {
                return Err(account_changed());
            }
            if let Some(identity) = &credential.grok_identity {
                if account.user_id != identity.user_id
                    || account.principal_id.as_deref() != Some(identity.principal_id.as_str())
                    || account
                        .team_id
                        .as_ref()
                        .is_some_and(|team| team != &identity.team_id)
                {
                    return Err(account_changed());
                }
            }
            credential.profile = Some(account.clone());
            credential.subscription_tier_display = None;
            self.save_account_metadata(&credential, &account)?;
        }
        let settings = self
            .read_backend(account_id, cancellation, |client, token| {
                Box::pin(client.read_settings(token))
            })
            .await?;
        let _lock = self.lock_credentials().await?;
        check_cancelled(cancellation)?;
        let mut credential = self.active_credential()?.ok_or_else(account_changed)?;
        if self.account_reads.load(Ordering::Relaxed) != generation
            || credential.account_id != account_id
        {
            return Err(account_changed());
        }
        credential.subscription_tier_display = settings_plan(&settings).map(str::to_owned);
        self.save_account_metadata(&credential, &account)?;
        self.publish_account_update(&credential);
        Ok((account, settings))
    }

    fn save_account_metadata(
        &self,
        credential: &TokenCredential,
        account: &Account,
    ) -> Result<(), SuperGrokError> {
        if super::is_grok_account(&credential.account_id) {
            *self
                .borrowed_account
                .lock()
                .map_err(|_| SuperGrokError::new("Xai account metadata is unavailable"))? =
                Some(BorrowedAccount {
                    account_id: credential.account_id.clone(),
                    credential_revision: credential.credential_revision,
                    profile: account.clone(),
                    subscription_tier_display: credential.subscription_tier_display.clone(),
                });
        } else {
            self.store_credential(credential)?;
        }
        Ok(())
    }

    pub async fn read_subscription(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Subscription, SuperGrokError> {
        let (account, settings) = self
            .refresh_account_and_settings(account_id, cancellation)
            .await?;
        let billing = self
            .read_backend(account_id, cancellation, |client, token| {
                Box::pin(client.read_billing(token))
            })
            .await?;
        self.check_account(account_id, cancellation)?;
        Ok(Subscription {
            account,
            settings,
            billing,
        })
    }

    fn check_account(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
    ) -> Result<(), SuperGrokError> {
        check_cancelled(cancellation)?;
        if account_id.trim().is_empty() || self.account_id()?.as_deref() != Some(account_id) {
            return Err(account_changed());
        }
        Ok(())
    }

    async fn read_backend<T>(
        &self,
        account_id: &str,
        cancellation: &CancellationToken,
        read: impl for<'a> Fn(
            &'a Client<'a>,
            &'a CancellationToken,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = Result<T, RequestError>> + Send + 'a>,
        > + Send
        + Sync,
    ) -> Result<T, SuperGrokError> {
        self.check_account(account_id, cancellation)?;
        let target = self
            .resolve_target(ash_client::RequestPurpose::Account)
            .await?;
        self.check_account(account_id, cancellation)?;
        if target.account_id != account_id {
            return Err(account_changed());
        }
        let result = read(
            &Client::new(self.client.as_ref(), &target.target).map_err(backend_error)?,
            cancellation,
        )
        .await;
        self.check_account(account_id, cancellation)?;
        let result = match result {
            Err(RequestError::HttpStatus(401)) => {
                let renewed = self.recover_unauthorized(&target).await?;
                self.check_account(account_id, cancellation)?;
                let Some(renewed) = renewed else {
                    self.note_rejected(&target).await;
                    return Err(backend_error(RequestError::HttpStatus(401)));
                };
                let result = read(
                    &Client::new(self.client.as_ref(), &renewed.target).map_err(backend_error)?,
                    cancellation,
                )
                .await;
                self.check_account(account_id, cancellation)?;
                if matches!(result, Err(RequestError::HttpStatus(401))) {
                    self.note_rejected(&renewed).await;
                }
                result
            }
            result => result,
        };
        result.map_err(backend_error)
    }
}

fn check_cancelled(cancellation: &CancellationToken) -> Result<(), SuperGrokError> {
    if cancellation.is_cancelled() {
        Err(backend_error(RequestError::Cancelled))
    } else {
        Ok(())
    }
}

fn account_changed() -> SuperGrokError {
    SuperGrokError::with_kind(
        SuperGrokErrorKind::AccountChanged,
        "xAI account changed; retry with the current account",
    )
}

fn backend_error(error: RequestError) -> SuperGrokError {
    let (kind, message) = match error {
        RequestError::Cancelled => (
            SuperGrokErrorKind::Cancelled,
            "xAI request cancelled".into(),
        ),
        RequestError::HttpStatus(401) => (
            SuperGrokErrorKind::Authentication,
            "xAI sign-in has expired; sign in again".into(),
        ),
        RequestError::HttpStatus(403) => (
            SuperGrokErrorKind::Permission,
            "xAI subscription does not allow this request".into(),
        ),
        RequestError::HttpStatus(426) => (
            SuperGrokErrorKind::UpgradeRequired,
            "xAI requires a newer Ash client".into(),
        ),
        RequestError::HttpStatus(429) => (
            SuperGrokErrorKind::RateLimited,
            "xAI request rate limit reached".into(),
        ),
        RequestError::InvalidResponse => (
            SuperGrokErrorKind::InvalidResponse,
            "xAI returned invalid account data".into(),
        ),
        error => (SuperGrokErrorKind::Unavailable, error.to_string()),
    };
    SuperGrokError::with_kind(kind, message)
}

#[cfg(test)]
#[path = "account_tests.rs"]
mod tests;

//! Kimi Code account and quota APIs with caller-owned authentication.

pub use backend_models::kimi::Account;
pub use backend_models::kimi::MonthlyBalance;
pub use backend_models::kimi::QuotaWindow;
pub use backend_models::kimi::QuotaWindows;
pub use backend_models::kimi::Usage;

use crate::RequestError;
use crate::client::Client as HttpClient;
use async_utils::CancellationToken;
use backend_models::kimi::DesktopUsage;
use backend_models::kimi::SubscriptionResponse;
use backend_models::kimi::SubscriptionStats;
use client::OperationClient;
use client::ResolvedApiTarget;
use http_client::HttpHeader;

pub struct Client<'a> {
    http: HttpClient<'a>,
}

impl<'a> Client<'a> {
    pub fn new(
        client: &'a dyn OperationClient,
        target: &'a ResolvedApiTarget,
    ) -> Result<Self, RequestError> {
        Ok(Self {
            http: HttpClient::new(client, target)?,
        })
    }

    pub async fn read_account(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<Account, RequestError> {
        let account: Account = self
            .http
            .get(
                self.http.endpoint(["me"])?,
                &[HttpHeader::new("Accept", "application/json")],
                cancellation,
            )
            .await?;
        if account.user_id.trim().is_empty() {
            return Err(RequestError::InvalidResponse);
        }
        Ok(account)
    }

    pub async fn read_usage(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<Usage, RequestError> {
        let usage: Usage = self
            .http
            .get(
                self.http.endpoint(["usages"])?,
                &[HttpHeader::new("Accept", "application/json")],
                cancellation,
            )
            .await?;
        for window in [
            &usage.usages.limit_5h,
            &usage.usages.limit_7d,
            &usage.usages.limit_month_total,
            &usage.usages.limit_month_code,
        ]
        .into_iter()
        .flatten()
        {
            if !window.used_ratio.is_finite() || window.used_ratio < 0.0 {
                return Err(RequestError::InvalidResponse);
            }
        }
        Ok(usage)
    }

    pub async fn read_subscription(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<Option<String>, RequestError> {
        let response: SubscriptionResponse = self
            .http
            .post(
                self.http.endpoint(["GetSubscription"])?,
                &serde_json::json!({}),
                cancellation,
            )
            .await?;
        Ok(response
            .subscription
            .filter(|subscription| subscription.active != Some(false))
            .and_then(|subscription| subscription.goods?.title)
            .map(|title| title.trim().to_owned())
            .filter(|title| {
                !title.is_empty() && title.len() <= 256 && !title.contains(char::is_control)
            }))
    }

    pub async fn read_subscription_stats(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<Option<MonthlyBalance>, RequestError> {
        let stats: SubscriptionStats = self
            .http
            .post(
                self.http.endpoint(["GetSubscriptionStats"])?,
                &serde_json::json!({}),
                cancellation,
            )
            .await?;
        if let Some(balance) = &stats.subscription_balance
            && [
                Some(balance.amount_used_ratio),
                balance.kimi_code_used_ratio,
            ]
            .into_iter()
            .flatten()
            .any(|ratio| !(0.0..=1.0).contains(&ratio))
        {
            return Err(RequestError::InvalidResponse);
        }
        Ok(stats.subscription_balance)
    }

    pub async fn read_desktop_usage(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<Option<QuotaWindow>, RequestError> {
        let usage: DesktopUsage = self
            .http
            .get(
                self.http.endpoint(["usages"])?,
                &[HttpHeader::new("Accept", "application/json")],
                cancellation,
            )
            .await?;
        let Some(quota) = usage.total_quota else {
            return Ok(None);
        };
        let units = |value: &str| {
            value
                .parse::<u64>()
                .map_err(|_| RequestError::InvalidResponse)
        };
        let limit = units(&quota.limit)?;
        if limit == 0 {
            return Ok(None);
        }
        // The gateway can omit `used` when the entire allowance remains.
        let used = match quota.used {
            Some(used) => units(&used)?,
            None => {
                let remaining = quota.remaining.ok_or(RequestError::InvalidResponse)?;
                limit
                    .checked_sub(units(&remaining)?)
                    .ok_or(RequestError::InvalidResponse)?
            }
        };
        Ok(Some(QuotaWindow {
            used_ratio: used as f64 / limit as f64,
            reset_time: quota.reset_time,
        }))
    }
}

#[cfg(test)]
#[path = "kimi_tests.rs"]
mod tests;

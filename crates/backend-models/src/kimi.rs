//! Kimi Code account and usage HTTP contracts; used_ratio is a fraction.

use chrono::DateTime;
use chrono::FixedOffset;
use serde::Deserialize;
use serde::Serialize;

/// The account fields displayed by the official Kimi Code client.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub struct Account {
    pub user_id: String,
    pub nickname: Option<String>,
    pub email: Option<String>,
    pub user_level_name: Option<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct QuotaWindow {
    pub used_ratio: f64,
    pub reset_time: Option<DateTime<FixedOffset>>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct QuotaWindows {
    pub limit_5h: Option<QuotaWindow>,
    pub limit_7d: Option<QuotaWindow>,
    pub limit_month_total: Option<QuotaWindow>,
    pub limit_month_code: Option<QuotaWindow>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Usage {
    pub usages: QuotaWindows,
}

/// The Desktop gateway reports an aggregate quota in integer units, with no window duration.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUsage {
    pub total_quota: Option<DesktopQuota>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopQuota {
    pub limit: String,
    pub used: Option<String>,
    pub remaining: Option<String>,
    pub reset_time: Option<DateTime<FixedOffset>>,
}

#[derive(Deserialize)]
pub struct SubscriptionResponse {
    pub subscription: Option<Subscription>,
}

#[derive(Deserialize)]
pub struct Subscription {
    pub active: Option<bool>,
    pub goods: Option<SubscriptionGoods>,
}

#[derive(Deserialize)]
pub struct SubscriptionGoods {
    pub title: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionStats {
    #[serde(alias = "subscription_balance")]
    pub subscription_balance: Option<MonthlyBalance>,
}

/// Connect JSON omits zero-valued scalars. An absent balance is distinct from zero usage.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthlyBalance {
    #[serde(default, alias = "amount_used_ratio")]
    pub amount_used_ratio: f64,
    #[serde(alias = "kimi_code_used_ratio")]
    pub kimi_code_used_ratio: Option<f64>,
    #[serde(alias = "expire_time")]
    pub expire_time: Option<DateTime<FixedOffset>>,
}

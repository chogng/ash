use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub enum AccountStatusDto {
    Ready,
    ReauthenticationRequired,
    Unavailable,
}

/// Redacted provider account metadata safe for the App Server wire contract.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountDto {
    pub provider: String,
    pub account_id: String,
    pub email: Option<String>,
    pub display_name: Option<String>,
    pub organization: Option<String>,
    pub plan: Option<String>,
    pub status: AccountStatusDto,
    /// Decimal text preserves the full Rust revision in JavaScript clients.
    pub credential_revision: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountReadResult {
    /// Decimal text preserves the full Rust revision in JavaScript clients.
    pub revision: String,
    pub accounts: Vec<AccountDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountRateLimitsReadParams {
    pub provider: String,
    pub account_id: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountRateLimitsReadResult {
    pub provider: String,
    pub account_id: String,
    pub plan: Option<String>,
    pub limits: Vec<AccountRateLimitDto>,
    pub credits: Option<AccountCreditBalanceDto>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub xai: Option<AccountXaiUsageDto>,
}

/// xAI credits retain fractional percentages, upstream periods, and exact USD cents.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountXaiUsageDto {
    pub allowed: Option<bool>,
    pub message: Option<String>,
    pub used_percent: Option<f64>,
    pub period_type: Option<String>,
    pub period_start: Option<String>,
    pub period_end: Option<String>,
    pub prepaid_cents: Option<String>,
    pub on_demand_enabled: Option<bool>,
    pub on_demand_used_cents: Option<String>,
    pub on_demand_cap_cents: Option<String>,
    pub unified_billing: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountRateLimitDto {
    pub id: String,
    pub name: Option<String>,
    pub model: Option<String>,
    pub allowed: Option<bool>,
    pub limit_reached: Option<bool>,
    pub primary: Option<AccountRateLimitWindowDto>,
    pub secondary: Option<AccountRateLimitWindowDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountRateLimitWindowDto {
    pub used_percent: u32,
    pub window_seconds: u32,
    #[ts(type = "number | null")]
    pub resets_at: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountCreditBalanceDto {
    pub has_credits: bool,
    pub unlimited: bool,
    pub balance: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(tag = "type", rename_all = "camelCase")]
pub enum AccountLoginMethodDto {
    ChatGptPlanBrowser {
        #[serde(rename = "accountId")]
        #[ts(rename = "accountId")]
        account_id: Option<String>,
    },
    OpenAiChatGptBrowser,
    OpenAiChatGptDeviceCode,
    Provider {
        provider: String,
        method: String,
    },
    KimiDeviceCode,
    XaiDeviceCode,
    BigModelBrowser,
    ZaiBrowser,
    BigModelStartPlanBrowser,
    ZaiStartPlanBrowser,
    GitHubBrowser,
    GitHubAccess {
        #[serde(rename = "accountId")]
        #[ts(rename = "accountId")]
        account_id: String,
        access: GitHubAccessDto,
    },
    GitHubEnterpriseBrowser {
        host: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub enum GitHubAccessDto {
    Repository,
    Notifications,
}

#[cfg(test)]
#[path = "account_tests.rs"]
mod tests;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountLoginStartParams {
    pub method: AccountLoginMethodDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
#[ts(tag = "type", rename_all = "camelCase")]
pub enum AccountLoginStartResult {
    Connected {
        login_id: String,
    },
    Browser {
        login_id: String,
        authorization_url: String,
    },
    DeviceCode {
        login_id: String,
        verification_url: String,
        user_code: String,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountLoginCancelParams {
    pub login_id: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub enum AccountLoginCancelStatusDto {
    Cancelled,
    NotFound,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountLoginCancelResult {
    pub status: AccountLoginCancelStatusDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountLoginFailureDto {
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(tag = "type", rename_all = "camelCase")]
pub enum AccountLoginCompletionStatusDto {
    Succeeded,
    Failed { failure: AccountLoginFailureDto },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountLoginCompleted {
    pub login_id: String,
    pub status: AccountLoginCompletionStatusDto,
    pub account: AccountReadResult,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountUpdated {
    pub account: AccountReadResult,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub enum AccountLogoutStatusDto {
    LoggedOut,
    AlreadyLoggedOut,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountLogoutParams {
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct AccountLogoutResult {
    pub status: AccountLogoutStatusDto,
}

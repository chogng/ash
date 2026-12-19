use crate::JsonSchema;
use crate::TS;
use crate::protocol::account::AccountRateLimitDto;
use crate::protocol::account::AccountStatusDto;
use crate::protocol::model::ModelCatalogEntry;
use serde::Deserialize;
use serde::Serialize;
use std::collections::BTreeMap;
use std::fmt;
use zeroize::Zeroize;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ProviderApiKeyPolicyDto {
    Unsupported,
    Optional,
    Required,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCatalogEntryDto {
    pub connection: String,
    pub access: ash_protocol::ModelAccess,
    pub active: bool,
    pub configured: bool,
    pub ready: bool,
    pub provider: String,
    pub display_name: String,
    pub api_key_policy: ProviderApiKeyPolicyDto,
    pub api_key_configured: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ProviderConnectionSelectionDto {
    Selected,
    LowerPriority { selected_connection: String },
    CredentialsNotReady,
    ConfigurationRequired,
    Disconnected,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderListResult {
    pub providers: Vec<ProviderCatalogEntryDto>,
    /// Profile default selection evidence, keyed by connection ID.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[ts(
        as = "Option<BTreeMap<String, ProviderConnectionSelectionDto>>",
        optional
    )]
    pub connection_selection: BTreeMap<String, ProviderConnectionSelectionDto>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSubscriptionQuotaReadParams {
    pub connection: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSubscriptionQuotaReadResult {
    pub plan: Option<String>,
    pub membership_status: Option<AccountStatusDto>,
    pub monthly: Option<ProviderMonthlyUsageDto>,
    pub limits: Vec<AccountRateLimitDto>,
    pub renewal: Option<ProviderSubscriptionRenewal>,
}

/// Code usage is a share of the same monthly pool, not another allowance.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderMonthlyUsageDto {
    pub used_percent: f64,
    pub code_used_percent: Option<f64>,
    #[ts(type = "number | null")]
    pub expires_at: Option<u64>,
}

/// Binds a change of renewal preference to the sign-in shown in Settings.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSubscriptionRenewal {
    pub scope: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSubscriptionReuse {
    pub connection: String,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub renewal: Option<ProviderSubscriptionRenewal>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsListParams {
    pub connection: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ProviderModelsListFailureCodeDto {
    Authentication,
    Permission,
    Unsupported,
    RateLimited,
    Unreachable,
    ProviderUnavailable,
    InvalidRequest,
    InvalidResponse,
    InvalidConfiguration,
    Cancelled,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsListFailureDto {
    pub code: ProviderModelsListFailureCodeDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ProviderModelsListResult {
    Models {
        models: Vec<ModelCatalogEntry>,
    },
    Empty,
    Failed {
        failure: ProviderModelsListFailureDto,
    },
}

/// Model observation for one unchanged account or external credential scope.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelsUpdated {
    pub connection: String,
    #[serde(flatten)]
    pub authority: ProviderModelsAuthorityDto,
    pub result: ProviderModelsListResult,
}

/// A subscription account or an external credential owner must authorize every observation.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(untagged)]
pub enum ProviderModelsAuthorityDto {
    Subscription {
        #[serde(rename = "accountId")]
        account_id: String,
        organization: Option<String>,
        plan: Option<String>,
    },
    External {
        #[serde(rename = "catalogScope")]
        catalog_scope: super::model::ModelCatalogScope,
    },
}

/// Inbound-only provider API key that redacts diagnostics and clears its allocation on drop.
#[derive(Deserialize, Eq, JsonSchema, PartialEq, TS)]
#[serde(transparent)]
pub struct ProviderApiKeyDto(String);

impl ProviderApiKeyDto {
    pub fn into_bytes(mut self) -> Vec<u8> {
        std::mem::take(&mut self.0).into_bytes()
    }
}

impl fmt::Debug for ProviderApiKeyDto {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("ProviderApiKeyDto([REDACTED])")
    }
}

impl Drop for ProviderApiKeyDto {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

#[derive(Debug, Deserialize, Eq, JsonSchema, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderApiKeySetParams {
    pub connection: String,
    pub api_key: ProviderApiKeyDto,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderApiKeySetResult {
    pub connection: String,
    pub api_key_configured: bool,
}

#[derive(Debug, Deserialize, Eq, JsonSchema, PartialEq, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderApiKeyRemoveParams {
    pub connection: String,
}

/// Tests an unsaved connection without changing configuration or stored credentials.
#[derive(Debug, Deserialize, Eq, JsonSchema, PartialEq, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderProbeParams {
    pub config: crate::protocol::config::ProviderConfigDto,
    pub api_key: Option<ProviderApiKeyDto>,
    pub model: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ProviderProbeResult {
    Passed,
    Models { models: Vec<String> },
    Failed { message: String },
}

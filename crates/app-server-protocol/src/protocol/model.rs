use crate::JsonSchema;
use crate::TS;
use ash_protocol::ContextWindow;
use ash_protocol::ModelCapabilities;
use ash_protocol::ModelInfo;
use ash_protocol::ModelRef;
use ash_protocol::Personality;
use ash_protocol::ReasoningEffort;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ContextReadScope {
    Environment,
    Thread {
        session_id: ash_protocol::SessionId,
        thread_id: ash_protocol::ThreadId,
    },
}

/// Selects whether this read includes internal definitions for explicit developer inspection.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ContextReadDetail {
    Usage,
    Diagnostics,
}

/// Inspect loaded context without starting a Turn or invoking a model.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ContextReadParams {
    pub scope: ContextReadScope,
    pub detail: ContextReadDetail,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ContextReadResult {
    pub context: ash_protocol::ModelContextInspection,
    /// Populated only for diagnostics; definitions and counts come from the same catalog sample.
    pub tool_definitions: Vec<ContextToolDefinition>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ContextToolDefinition {
    pub name: String,
    pub description: String,
    #[ts(type = "unknown")]
    pub parameters: serde_json::Value,
    pub strict: bool,
    #[ts(type = "number")]
    pub tokens: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub struct ModelCatalogEntry {
    pub model: ModelRef,
    pub display_name: String,
    pub description: Option<String>,
    /// Retirement evidence for this catalog row, without inferring availability from its date.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub retirement: Option<ash_protocol::ModelRetirement>,
    /// True only when this ID belongs to the last successful endpoint observation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub discovered: Option<bool>,
    pub context_window: Option<u32>,
    /// Context budget without a per-model preference, distinct from the effective budget and ceiling.
    pub default_context_window: Option<u32>,
    /// Long context selection on the active connection; null means no larger budget is available.
    pub long_context: Option<bool>,
    /// Current preference on the active connection; capability support is reported separately.
    pub selected_acceleration: Option<String>,
    /// Omitted when Ultra is unavailable, otherwise the independent switch state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ultra: Option<bool>,
    /// Provider copy for Ultra, distinct from the explanation of the mapped effort.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ultra_description: Option<String>,
    /// Effective choices after connection restrictions and per-option denials.
    pub acceleration_options: Vec<ash_protocol::ModelAccelerationOption>,
    /// Model or custom connection ceiling before applying its context budget preference.
    pub maximum_context_window: Option<u32>,
    pub auto_compact_token_limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub available_context_window: Option<u32>,
    /// Hard input capacity after output and safety reservations, independent of auto-compaction.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub usable_context_window: Option<u32>,
    pub capabilities: ModelCapabilities,
    /// Provenance and access of this catalog row; never credentials or an execution endpoint.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub source: Option<ModelCatalogSource>,
    /// Published reference rates for the active public API connection. Empty means unknown.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<ash_protocol::ModelTokenPricing>>", optional)]
    pub pricing: Vec<ash_protocol::ModelTokenPricing>,
    pub supported_reasoning_efforts: Vec<ash_protocol::ModelReasoningEffortOption>,
    /// Catalog default, used when no reasoning effort is selected for the invocation.
    pub default_reasoning_effort: Option<ReasoningEffort>,
    /// Effort resolved for this connection when a Turn supplies no explicit choice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub effective_reasoning_effort: Option<ReasoningEffort>,
    /// An active provider override, applied even when a Turn supplies an explicit effort.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reasoning_effort_override: Option<ReasoningEffort>,
    pub default_personality: Option<Personality>,
    #[serde(default)]
    pub settings: ash_protocol::ModelSettings,
}

impl ModelCatalogEntry {
    /// Projects provider-neutral model metadata into the public App Server catalog DTO.
    pub fn from_info(model: ModelRef, info: &ModelInfo) -> Self {
        debug_assert_eq!(model.model, info.id);
        Self {
            model,
            display_name: info.display_name.clone(),
            description: info.description.clone(),
            ultra_description: info
                .supported_reasoning_levels
                .iter()
                .find(|level| level.effort == ReasoningEffort::Ultra)
                .and_then(|level| level.description.clone()),
            retirement: info.retirement.clone(),
            discovered: None,
            context_window: match info.context_window {
                ContextWindow::Known(tokens) => Some(tokens),
                ContextWindow::Unknown => None,
            },
            maximum_context_window: match info.context_window {
                ContextWindow::Known(tokens) => Some(tokens),
                ContextWindow::Unknown => None,
            },
            default_context_window: match info.context_window {
                ContextWindow::Known(tokens) => Some(tokens),
                ContextWindow::Unknown => None,
            },
            long_context: None,
            selected_acceleration: None,
            ultra: None,
            acceleration_options: if info.capabilities.fast_mode
                == ash_protocol::CapabilitySupport::Unsupported
            {
                Vec::new()
            } else {
                info.settings.acceleration_options()
            },
            auto_compact_token_limit: info.auto_compact_token_limit,
            available_context_window: None,
            usable_context_window: None,
            capabilities: info.capabilities,
            source: None,
            pricing: Vec::new(),
            supported_reasoning_efforts: info
                .supported_reasoning_levels
                .iter()
                .filter(|level| level.effort != ReasoningEffort::Ultra)
                .cloned()
                .collect(),
            default_reasoning_effort: info.default_reasoning_level,
            effective_reasoning_effort: None,
            reasoning_effort_override: None,
            default_personality: info.default_personality,
            settings: info.settings.clone(),
        }
    }
}

/// An omitted picker keeps the full offline catalog for configuration and inspection.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct ModelListParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, inline)]
    pub picker: Option<ModelPickerRead>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ModelPickerRead {
    Auto,
    Refresh,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ModelAvailabilityParams {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub model: Option<ModelRef>,
}

/// Local admission evidence. Ready does not promise that a remote invocation will succeed.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ModelExecutionAvailability {
    Ready,
    Unknown,
    Retired,
    ModelUnavailable,
    ConnectionUnavailable,
    /// The connection is ready, but its effective context budget cannot accept input.
    ContextUnavailable,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub struct ModelAvailabilityResult {
    pub selected: ModelExecutionAvailability,
    pub configured_default: Option<ModelRef>,
    pub default_availability: ModelExecutionAvailability,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct ModelPreferencesUpdateParams {
    pub command_id: ash_protocol::CommandId,
    #[schemars(range(min = 0))]
    #[ts(type = "number")]
    pub expected_revision: u64,
    pub model: ModelRef,
    #[serde(default, skip_serializing_if = "ash_protocol::Patch::is_missing")]
    #[schemars(with = "Option<String>")]
    #[ts(as = "Option<String>", optional = nullable)]
    pub acceleration: ash_protocol::Patch<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub long_context: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ultra: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub struct ModelListResult {
    pub models: Vec<ModelCatalogEntry>,
    /// Cached discovery state for each active connection; independent of invocation readiness.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<ModelCatalogStatus>>", optional)]
    pub catalog_statuses: Vec<ModelCatalogStatus>,
    /// Current external credential scopes captured with these cached model rows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub catalog_scopes: Option<Vec<ModelCatalogScope>>,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub struct ModelCatalogStatus {
    pub provider: String,
    pub connection: String,
    pub freshness: ash_protocol::ModelCatalogFreshness,
    /// Stable categories only: raw discovery errors may contain endpoint or credential details.
    pub issues: Vec<ModelCatalogIssue>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ModelCatalogIssue {
    RefreshFailed,
    DiscoveryUnsupported,
    AuthenticationRequired,
    StaleCatalog,
    UnknownCapability,
    UnlistedModel,
}

/// Opaque identity of a catalog authority; an absent identity means unavailable credentials.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub struct ModelCatalogScope {
    pub connection: String,
    pub identity: Option<String>,
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;

/// Source identity is server-owned and scoped to the actual connection; vendor labels cannot claim it.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub struct ModelCatalogSource {
    #[ts(type = "string")]
    pub provider_id: ash_protocol::ProviderId,
    pub connection_id: ash_protocol::ModelConnectionId,
    pub metadata: ash_protocol::ModelMetadataQuality,
}

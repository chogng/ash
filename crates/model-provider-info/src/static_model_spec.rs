//! Editable `models/<provider>.json` rows and their conversion into provider-neutral protocol metadata.
//! This parser owns the JSON shape; `model_catalog` validates references and normalizes budgets.
//! Field comments also become descriptions in the generated editor schema.

use ash_protocol::CapabilitySupport;
use ash_protocol::ContextWindow;
use ash_protocol::Model;
use ash_protocol::ModelAcceleration;
use ash_protocol::ModelCapabilities;
use ash_protocol::ModelId;
use ash_protocol::ModelInputModality;
use ash_protocol::ModelReasoningEffortOption;
use ash_protocol::ModelReasoningSummary;
use ash_protocol::ModelRef;
use ash_protocol::ModelServiceTier;
use ash_protocol::ModelSettings;
use ash_protocol::ModelSpeed;
use ash_protocol::ModelToolOutputLimit;
use ash_protocol::ModelVerbosity;
use ash_protocol::ProviderId;
use ash_protocol::ReasoningEffort;
use ash_protocol::TaskExecution;
use ash_protocol::ToolName;
use schemars::JsonSchema;
use serde::Deserialize;
use std::collections::BTreeMap;

/// Model-owned guidance for a renewable reasoning deadline on Persistent root Turns.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PersistentTurnBudget {
    pub instructions: String,
    /// UTC timestamp placeholder: {{ deadline }}.
    pub deadline_template: String,
    #[schemars(range(min = 1))]
    pub budget_seconds: u32,
    /// Missing or zero preserves the initial deadline for the entire Turn.
    pub refresh_interval_seconds: Option<u32>,
}

/// Model-owned prompt text, assembled with runtime instructions before provider encoding.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq)]
#[serde(deny_unknown_fields)]
#[schemars(transform = require_message_source)]
pub struct ModelMessages {
    /// Shared profile name. Omit when supplying an independent instructions_template.
    #[serde(default, deserialize_with = "profile_name")]
    #[schemars(with = "String", transform = remove_runtime_default)]
    pub(crate) profile: Option<String>,
    /// Complete model-specific Agent instructions; runtime permission and project instructions are separate.
    #[serde(default, deserialize_with = "instruction_body")]
    #[schemars(transform = remove_runtime_default)]
    pub instructions_template: String,
    pub persistent_turn_budget: Option<PersistentTurnBudget>,
    /// Additional writing guidance for context checkpoints.
    pub compact: Option<String>,
    /// Additional analysis guidance for the built-in Code Review role.
    pub review: Option<String>,
    /// Additional model-specific descriptions for tools actually exposed by the host; parameters remain tool-owned.
    #[serde(default)]
    pub tools: BTreeMap<ToolName, ModelToolMessage>,
    /// Additional guidance for the task command or default task execution.
    #[serde(default)]
    pub task_commands: BTreeMap<TaskExecution, String>,
    /// Guidance selected by the Thread's actual root or delegated identity, separate from its task role.
    #[serde(default)]
    pub multi_agent: ModelAgentMessages,
}

fn require_message_source(schema: &mut schemars::Schema) {
    schema.insert(
        "anyOf".into(),
        serde_json::json!([
            { "required": ["profile"] }, { "required": ["instructions_template"] }
        ]),
    );
}

fn profile_name<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(deserializer).map(Some)
}

fn instruction_body<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<String, D::Error> {
    let text = String::deserialize(deserializer)?;
    if text.trim().is_empty() {
        return Err(serde::de::Error::custom(
            "instructions_template cannot be blank",
        ));
    }
    Ok(text)
}

/// Model-specific wording added to a tool's authoritative description.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ModelToolMessage {
    pub description: String,
}

/// Model-specific Agent responsibility guidance; it cannot enable delegation.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ModelAgentMessages {
    pub root: Option<String>,
    pub subagent: Option<String>,
}

/// One row in Ash's bundled JSON model catalog, independent of account access.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct StaticModelSpec {
    /// Set by the bundled catalog registration, never supplied by individual rows.
    #[serde(skip)]
    pub provider_id: String,
    /// Exact catalog model ID; connection-specific upstream aliases are configured separately.
    pub model_id: String,
    /// Display name when the active connection supplies no name.
    pub display_name: String,
    pub description: Option<String>,
    /// A shared profile with optional per-model overrides, or complete inline instructions.
    pub model_messages: ModelMessages,
    /// Default context budget in tokens; null or omission means unknown, not unlimited.
    #[serde(
        default = "unknown_context_window",
        deserialize_with = "context_window"
    )]
    #[schemars(with = "Option<u32>", transform = remove_runtime_default)]
    pub context_window: ContextWindow,
    /// Maximum context budget when long context is enabled; omission means no larger budget.
    #[serde(
        default = "unknown_context_window",
        deserialize_with = "context_window"
    )]
    #[schemars(with = "Option<u32>", transform = remove_runtime_default)]
    pub max_context_window: ContextWindow,
    /// Optional model-specific compaction threshold, constrained by the effective execution budget.
    pub auto_compact_token_limit: Option<u32>,
    /// Confirmed model capabilities; omitted members and null mean unknown, not false.
    #[serde(
        default = "unknown_capabilities",
        deserialize_with = "model_capabilities"
    )]
    #[schemars(with = "ModelCapabilitiesDeclaration", transform = remove_runtime_default)]
    pub capabilities: ModelCapabilities,
    /// Whether this exact model can combine provider-hosted web search with function tools.
    /// The runtime must independently verify the connection and protocol.
    pub hosted_web_search: Option<bool>,
    /// Selectable reasoning levels, independent of thinking mode and token budgets.
    #[serde(default, deserialize_with = "reasoning_efforts")]
    #[schemars(with = "Vec<EffortDeclaration>", transform = remove_runtime_default)]
    pub supported_reasoning_levels: Vec<ModelReasoningEffortOption>,
    /// Optional fixed level used when there is no explicit choice.
    pub default_reasoning_level: Option<ReasoningEffort>,
    /// Fixed effort applied by the Ultra preset.
    pub multi_agent_reasoning_effort: Option<ReasoningEffort>,
    /// Parameter support, Ash defaults, acceleration mechanism, and model-visible tool-result budget.
    #[serde(default, deserialize_with = "model_settings")]
    #[schemars(with = "ModelSettingsDeclaration", transform = remove_runtime_default)]
    pub settings: ModelSettings,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct EffortDeclaration {
    effort: ReasoningEffort,
    description: String,
}

fn reasoning_efforts<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Vec<ModelReasoningEffortOption>, D::Error> {
    Ok(Vec::<EffortDeclaration>::deserialize(deserializer)?
        .into_iter()
        .map(|level| ModelReasoningEffortOption {
            effort: level.effort,
            description: Some(level.description),
        })
        .collect())
}

impl StaticModelSpec {
    /// Builds the runtime model identity represented by this validated row.
    pub fn model_ref(&self) -> ModelRef {
        ModelRef::new(
            ProviderId::new(&self.provider_id).expect("catalog provider ID is valid"),
            ModelId::new(&self.model_id).expect("catalog model ID is valid"),
        )
    }

    /// Builds provider-neutral metadata; a catalog entry grants no account access.
    pub fn model(&self) -> Model {
        let mut model = Model::new(
            ModelId::new(&self.model_id).expect("catalog model ID is valid"),
            &self.display_name,
        );
        // Catalog observations carry capacity. The default execution budget stays in the spec.
        model.context_window = match self.max_context_window {
            ContextWindow::Known(_) => self.max_context_window,
            ContextWindow::Unknown => self.context_window,
        };
        model.description = self.description.clone();
        model.auto_compact_token_limit = self.auto_compact_token_limit;
        model.capabilities = self.capabilities;
        model.supported_reasoning_levels = self.supported_reasoning_levels.clone();
        model.default_reasoning_level = self.default_reasoning_level;
        model.multi_agent_reasoning_effort = self.multi_agent_reasoning_effort;
        model.settings = self.settings.clone();
        model
    }
}

fn unknown_context_window() -> ContextWindow {
    ContextWindow::Unknown
}

// Serde defaults normalize omitted declarations to runtime metadata. They are not editable
// JSON values, so the catalog schema must not offer them as insertion defaults.
fn remove_runtime_default(schema: &mut schemars::Schema) {
    schema
        .as_object_mut()
        .expect("field schema is an object")
        .remove("default");
}

fn unknown_capabilities() -> ModelCapabilities {
    ModelCapabilities::UNKNOWN
}

// The editable catalog declares only known capabilities. Keep this format separate from the
// complete runtime/transport metadata so adding a protocol field never adds work to every row.
fn model_capabilities<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<ModelCapabilities, D::Error> {
    let declaration = ModelCapabilitiesDeclaration::deserialize(deserializer)?;
    Ok(ModelCapabilities {
        tools: capability_support(declaration.tools),
        agent_mode: capability_support(declaration.agent_mode),
        reasoning: capability_support(declaration.reasoning),
        parallel_tool_calls: capability_support(declaration.parallel_tool_calls),
        image_detail_original: capability_support(declaration.image_detail_original),
        fast_mode: capability_support(declaration.fast_mode),
        personality: CapabilitySupport::Unknown,
    })
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ModelCapabilitiesDeclaration {
    tools: Option<bool>,
    /// Explicit Agent-loop support; omission stays unknown even when tools are supported.
    agent_mode: Option<bool>,
    reasoning: Option<bool>,
    parallel_tool_calls: Option<bool>,
    /// Whether original-detail image requests are supported; image input is declared separately.
    image_detail_original: Option<bool>,
    /// Whether acceleration is supported; settings.acceleration declares the request mechanism.
    fast_mode: Option<bool>,
}

// These are the parsed editable fields, not a separate schema definition. JSON Schema derives
// from this declaration; protocol settings continue to own runtime defaults and validation.
#[derive(Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ModelSettingsDeclaration {
    /// Declared input kinds; a declared list must include text. Omission means unknown.
    input_modalities: Option<Vec<ModelInputModality>>,
    /// Support for a verbosity request parameter: true supported, false unsupported, null or omission unknown.
    verbosity: Option<bool>,
    /// Ash's request default; requires verbosity=true. This is not an inferred provider default.
    default_verbosity: Option<ModelVerbosity>,
    /// Support for returning reasoning summaries, separate from effort and replayable reasoning history.
    reasoning_summary: Option<bool>,
    /// Ash's summary default; the string "none" suppresses summaries without disabling reasoning.
    default_reasoning_summary: Option<ModelReasoningSummary>,
    /// Exact provider tier IDs with display names and explanations; these do not grant account access.
    service_tiers: Option<Vec<ModelServiceTier>>,
    /// Ash's request default referencing a declared service_tiers ID.
    default_service_tier: Option<String>,
    /// How the acceleration preference changes a request: tier, speed parameter, or exact model ID.
    #[serde(default, deserialize_with = "model_acceleration")]
    #[schemars(with = "Option<ModelAccelerationDeclaration>")]
    acceleration: Option<ModelAcceleration>,
    /// Core's tool-result truncation budget; not a provider inference parameter or output-token limit.
    tool_output_limit: Option<ModelToolOutputLimit>,
}

// Catalog edits reject unknown fields. Serde's remote derive parses directly into the shared
// enum, while retaining this boundary's strict validation without another runtime representation.
#[derive(Deserialize, JsonSchema)]
#[serde(
    remote = "ModelAcceleration",
    tag = "type",
    rename_all = "snake_case",
    deny_unknown_fields
)]
enum ModelAccelerationDeclaration {
    ServiceTier {
        service_tier: String,
    },
    Speed {
        speed: ModelSpeed,
        name: String,
        description: String,
    },
    Model {
        model: ModelId,
        name: String,
        description: String,
    },
}

fn model_acceleration<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<ModelAcceleration>, D::Error> {
    #[derive(Deserialize)]
    struct Declaration(#[serde(with = "ModelAccelerationDeclaration")] ModelAcceleration);

    Ok(Option::<Declaration>::deserialize(deserializer)?.map(|declaration| declaration.0))
}

fn model_settings<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<ModelSettings, D::Error> {
    let declaration = ModelSettingsDeclaration::deserialize(deserializer)?;
    Ok(ModelSettings {
        input_modalities: declaration.input_modalities,
        verbosity: capability_support(declaration.verbosity),
        default_verbosity: declaration.default_verbosity,
        reasoning_summary: capability_support(declaration.reasoning_summary),
        default_reasoning_summary: declaration.default_reasoning_summary,
        service_tiers: declaration.service_tiers,
        default_service_tier: declaration.default_service_tier,
        acceleration: declaration.acceleration,
        tool_output_limit: declaration.tool_output_limit,
    })
}

fn capability_support(value: Option<bool>) -> CapabilitySupport {
    match value {
        Some(true) => CapabilitySupport::Supported,
        Some(false) => CapabilitySupport::Unsupported,
        None => CapabilitySupport::Unknown,
    }
}

// JSON uses a token count or null; it never fabricates a size for unknown metadata.
fn context_window<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<ContextWindow, D::Error> {
    match Option::<u32>::deserialize(deserializer)? {
        Some(0) => Err(serde::de::Error::custom("context window must be positive")),
        Some(tokens) => Ok(ContextWindow::Known(tokens)),
        None => Ok(ContextWindow::Unknown),
    }
}

#[cfg(test)]
#[path = "static_model_spec_tests.rs"]
mod tests;

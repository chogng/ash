use super::default_provider;
use crate::ApiProfile;
use crate::InputTokenCountDefinition;
use crate::InputTokenCountProfile;
use crate::ProviderAdapter;
use crate::ProviderDefinition;
use crate::WebSocketApiProfile;

const LIGHTWEIGHT_MODELS: &[&str] = &["gpt-6-luna", "gpt-5.6-luna"];

pub(super) fn definition() -> ProviderDefinition {
    let mut definition = default_provider(
        "openai",
        "OpenAI",
        ProviderAdapter::OpenAi,
        ApiProfile::OpenAiResponses,
        "https://api.openai.com/v1",
    )
    .with_lightweight_models(LIGHTWEIGHT_MODELS)
    .with_native_streaming()
    .with_websocket_api_profile(WebSocketApiProfile::OpenAiResponses)
    .with_realtime_api_profile(crate::RealtimeApiProfile::OpenAiRealtime)
    .with_transcription_api_profile(crate::TranscriptionApiProfile::OpenAiRealtime)
    .with_live_api_profile(crate::LiveApiProfile::OpenAiLive)
    .with_voice_models(crate::VoiceModelCatalog {
        default_model: crate::ModelId::new("gpt-live-1").expect("built-in voice model"),
        models: vec![crate::VoiceModelDefinition {
            id: crate::ModelId::new("gpt-live-1").expect("built-in voice model"),
            default_voice: "marin".into(),
            voices: [
                "alloy", "ash", "ballad", "beacon", "bossa", "cedar", "cinder", "coral", "delta",
                "echo", "gleam", "marin", "meridian", "quartz", "ripple", "sage", "shimmer",
                "stone", "tempo", "verse", "vesper", "willow",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect(),
        }],
    })
    .with_input_token_count(InputTokenCountDefinition::invocation_base(
        InputTokenCountProfile::OpenAiResponses,
    ));
    definition.defaults.approval_review_model = crate::ApprovalReviewModelDefault::Model {
        model: crate::ModelId::new("gpt-6-luna").expect("built-in model ID"),
    };
    definition
}

/// ChatGPT subscription models use the Codex backend with OAuth credentials.
pub(super) fn subscription_definition() -> ProviderDefinition {
    let mut definition = default_provider(
        "openai",
        "ChatGPT Subscription",
        ProviderAdapter::OpenAi,
        ApiProfile::OpenAiResponses,
        "https://chatgpt.com/backend-api/codex",
    )
    .with_lightweight_models(LIGHTWEIGHT_MODELS)
    .with_native_streaming();
    definition.api_key_policy = crate::ApiKeyPolicy::Unsupported;
    definition.model_catalog_policy = crate::ModelCatalogPolicy::AllowUnlisted;
    definition.defaults.approval_review_model = crate::ApprovalReviewModelDefault::Model {
        model: crate::ModelId::new("codex-auto-review").expect("built-in review model ID"),
    };
    definition
}

/// Public ChatGPT plan grants expose text generation and account-specific discovery only.
pub(super) fn plan_definition() -> ProviderDefinition {
    let mut definition = default_provider(
        "openai",
        "ChatGPT Plan (Ash)",
        ProviderAdapter::OpenAi,
        ApiProfile::OpenAiResponses,
        "https://api.openai.com/v1",
    )
    .with_lightweight_models(LIGHTWEIGHT_MODELS)
    .with_native_streaming();
    definition.api_key_policy = crate::ApiKeyPolicy::Unsupported;
    definition.defaults.approval_review_model = crate::ApprovalReviewModelDefault::ActiveModel;
    definition
}

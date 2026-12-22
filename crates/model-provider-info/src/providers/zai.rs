use super::default_provider;
use crate::ApiKeyPolicy;
use crate::ApiProfile;
use crate::InputTokenCountDefinition;
use crate::InputTokenCountProfile;
use crate::ModelId;
use crate::ProviderAdapter;
use crate::ProviderDefinition;

pub const ZAI_CODING_PLAN_BASE_URL: &str = "https://api.z.ai/api/coding/paas/v4";

pub(super) fn definition() -> ProviderDefinition {
    let mut definition = default_provider(
        "zai",
        "Z.AI",
        ProviderAdapter::Zai,
        ApiProfile::OpenAiChatCompletions,
        "https://api.z.ai/api/paas/v4",
    )
    .with_lightweight_models(super::GLM_LIGHTWEIGHT_MODELS)
    .with_native_streaming()
    .with_input_token_count(
        InputTokenCountDefinition::invocation_base(InputTokenCountProfile::ZaiChatCompletions)
            .with_models([
                ModelId::new("glm-5.3").expect("valid model ID"),
                ModelId::new("glm-5.3-flash").expect("valid model ID"),
                ModelId::new("glm-5.3-flashx").expect("valid model ID"),
                ModelId::new("glm-5.2").expect("valid model ID"),
                ModelId::new("glm-5.1").expect("valid model ID"),
                ModelId::new("glm-4.6").expect("valid model ID"),
                ModelId::new("glm-4.6v").expect("valid model ID"),
                ModelId::new("glm-4.5").expect("valid model ID"),
            ]),
    );
    definition.defaults.approval_review_model = crate::ApprovalReviewModelDefault::Model {
        model: crate::ModelId::new("glm-5.1").expect("built-in model ID"),
    };
    definition
}

pub(super) fn coding_plan_definition() -> ProviderDefinition {
    default_provider(
        "zai-coding-plan",
        "Z.AI",
        ProviderAdapter::Zai,
        ApiProfile::OpenAiChatCompletions,
        ZAI_CODING_PLAN_BASE_URL,
    )
    .with_lightweight_models(super::GLM_LIGHTWEIGHT_MODELS)
    .with_native_streaming()
    .with_input_token_count(
        InputTokenCountDefinition::invocation_base(InputTokenCountProfile::ZaiChatCompletions)
            .with_models([
                ModelId::new("glm-5.3").expect("valid model ID"),
                ModelId::new("glm-5.3-flash").expect("valid model ID"),
                ModelId::new("glm-5.1").expect("valid model ID"),
            ]),
    )
    .with_api_key_policy(ApiKeyPolicy::Unsupported)
}

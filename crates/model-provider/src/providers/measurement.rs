use crate::ModelProviderError;
use ash_api::InputTokenCount;
use ash_api::InputTokenCountEndpoint;
use ash_api::ModelRequest;
use ash_async_utils::CancellationToken;
use ash_client::OperationClient;
use ash_client::ResolvedApiTarget;
use ash_context_engine::ContextTokenCount;
use ash_context_engine::ContextTokenMeasurement;
use ash_context_engine::ContextTokenMeasurementOutcome;
use ash_context_engine::ContextTokenMeasurementSource;
use model_provider_info::InputTokenCountModelPolicy;
use model_provider_info::InputTokenCountProfile;
use model_provider_info::ModelId;
use model_provider_info::NormalizedModelProviderConfig;

pub(crate) struct ProviderInputTokenCounter {
    endpoint: InputTokenCountEndpoint,
    base_url: String,
    models: InputTokenCountModelPolicy,
}

impl ProviderInputTokenCounter {
    pub(crate) fn from_config(
        config: &NormalizedModelProviderConfig,
        expected_profile: InputTokenCountProfile,
    ) -> Option<Self> {
        let count = config.input_token_count.as_ref()?;
        if count.profile != expected_profile {
            return None;
        }
        Some(Self {
            endpoint: endpoint(count.profile),
            base_url: count.base_url.clone(),
            models: count.models.clone(),
        })
    }

    pub(crate) fn supports(&self, model: &str) -> bool {
        ModelId::new(model)
            .map(|model| self.models.supports(&model))
            .unwrap_or(false)
    }

    pub(crate) async fn count(
        &self,
        target: &ResolvedApiTarget,
        model: &str,
        request: &ModelRequest,
        client: &dyn OperationClient,
        cancellation: &CancellationToken,
    ) -> Result<InputTokenCount, ModelProviderError> {
        if target.base_url().trim_end_matches('/') != self.base_url.trim_end_matches('/') {
            return Err(ModelProviderError::InvalidRequest(
                "input token count destination differs from its resolved credential target".into(),
            ));
        }
        self.endpoint
            .count_with_client_and_cancellation_async(target, model, request, client, cancellation)
            .await
            .map_err(Into::into)
    }
}

fn endpoint(profile: InputTokenCountProfile) -> InputTokenCountEndpoint {
    match profile {
        InputTokenCountProfile::OpenAiResponses => InputTokenCountEndpoint::OpenAiResponses,
        InputTokenCountProfile::AnthropicMessages => InputTokenCountEndpoint::AnthropicMessages,
        InputTokenCountProfile::GoogleGenerateContent => {
            InputTokenCountEndpoint::GoogleGenerateContent
        }
        InputTokenCountProfile::KimiChatCompletions => InputTokenCountEndpoint::KimiChatCompletions,
        InputTokenCountProfile::ZaiChatCompletions => InputTokenCountEndpoint::ZaiChatCompletions,
    }
}

pub(crate) fn estimated_provider_measurement(
    count: InputTokenCount,
    source_revision: &'static str,
) -> Result<ContextTokenMeasurementOutcome, ModelProviderError> {
    let count = u32::try_from(count.get()).map_err(|_| {
        ModelProviderError::InvalidResponse("input token count exceeds supported range".into())
    })?;
    let expected = ContextTokenCount::new(count);
    let uncertainty = ContextTokenCount::new(count.div_ceil(100).max(32));
    let conservative_input = expected.saturating_add(uncertainty);
    let source = ContextTokenMeasurementSource::provider_preflight(source_revision)
        .expect("measurement source revisions are constant and non-empty");
    let measurement = ContextTokenMeasurement::estimated(expected, conservative_input, source)
        .expect("the provider uncertainty policy cannot lower the reported count");
    Ok(ContextTokenMeasurementOutcome::Measured(measurement))
}

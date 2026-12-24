use super::ProviderAdapter;
use super::api_endpoint;
use ash_api::ApiEndpoint;
use ash_api::ModelRequest;
use ash_async_utils::CancellationToken;
use ash_client::OperationClient;
use ash_client::ResolvedApiTarget;
use ash_context_engine::ContextTokenMeasurementCapability;
use ash_context_engine::ContextTokenMeasurementOutcome;
use model_provider_info::InputTokenCountProfile;
use model_provider_info::NormalizedModelProviderConfig;

pub(crate) struct KimiAdapter {
    token_counter: Option<super::measurement::ProviderInputTokenCounter>,
    endpoint: ApiEndpoint,
}

impl KimiAdapter {
    pub(crate) fn new(config: &NormalizedModelProviderConfig) -> Self {
        Self {
            token_counter: super::measurement::ProviderInputTokenCounter::from_config(
                config,
                InputTokenCountProfile::KimiChatCompletions,
            ),
            endpoint: api_endpoint(config.api_profile),
        }
    }
}

impl ProviderAdapter for KimiAdapter {
    fn endpoint(&self) -> ApiEndpoint {
        self.endpoint
    }

    fn input_token_measurement_capability(&self, model: &str) -> ContextTokenMeasurementCapability {
        if self
            .token_counter
            .as_ref()
            .is_some_and(|counter| counter.supports(model))
        {
            ContextTokenMeasurementCapability::Remote
        } else {
            ContextTokenMeasurementCapability::Unavailable
        }
    }

    fn measure_input<'a>(
        &'a self,
        target: &'a ResolvedApiTarget,
        model: &'a str,
        request: &'a ModelRequest,
        client: &'a dyn OperationClient,
        cancellation: &'a CancellationToken,
    ) -> crate::MeasurementFuture<'a> {
        Box::pin(async move {
            let Some(counter) = self
                .token_counter
                .as_ref()
                .filter(|counter| counter.supports(model))
            else {
                return Ok(ContextTokenMeasurementOutcome::Unavailable);
            };
            if !request.tools.is_empty() || request.reasoning.is_some() {
                return Ok(ContextTokenMeasurementOutcome::Unavailable);
            }
            let count = counter
                .count(target, model, request, client, cancellation)
                .await?;
            super::measurement::estimated_provider_measurement(
                count,
                "kimi-estimate-token-count-v1",
            )
        })
    }
}

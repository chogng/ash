use super::ProviderAdapter;
use super::api_endpoint;
use crate::ModelProviderError;
use ash_api::ApiEndpoint;
use ash_api::ApiError;
use ash_api::ModelRequest;
use ash_async_utils::CancellationToken;
use ash_client::OperationClient;
use ash_client::ResolvedApiTarget;
use ash_context_engine::ContextTokenMeasurementCapability;
use ash_context_engine::ContextTokenMeasurementOutcome;
use ash_http_client::HttpHeader;
use ash_protocol::Model;
use ash_utils_image::PromptImageDetailLimits;
use ash_utils_image::PromptImageResizeLimits;
use model_provider_info::InputTokenCountProfile;
use model_provider_info::NormalizedModelProviderConfig;

pub(crate) struct GoogleAdapter {
    token_counter: Option<super::measurement::ProviderInputTokenCounter>,
    endpoint: ApiEndpoint,
}

impl GoogleAdapter {
    pub(crate) fn new(config: &NormalizedModelProviderConfig) -> Self {
        Self {
            token_counter: super::measurement::ProviderInputTokenCounter::from_config(
                config,
                InputTokenCountProfile::GoogleGenerateContent,
            ),
            endpoint: api_endpoint(config.api_profile),
        }
    }
}

impl ProviderAdapter for GoogleAdapter {
    fn image_input_policy(&self, _: &Model) -> PromptImageDetailLimits {
        const LOW: PromptImageResizeLimits = PromptImageResizeLimits::new(512, 256);
        const STANDARD: PromptImageResizeLimits = PromptImageResizeLimits::new(3_072, 9_216);
        PromptImageDetailLimits::new(STANDARD, LOW, STANDARD, STANDARD)
    }

    fn endpoint(&self) -> ApiEndpoint {
        self.endpoint
    }

    fn fixed_headers(&self) -> Vec<HttpHeader> {
        vec![HttpHeader::new("x-goog-api-client", "ash/0.1")]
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
            let count = match counter
                .count(target, model, request, client, cancellation)
                .await
            {
                Ok(count) => count,
                Err(ModelProviderError::Api(ApiError::InvalidRequest(_))) => {
                    return Ok(ContextTokenMeasurementOutcome::Unavailable);
                }
                Err(error) => return Err(error),
            };
            super::measurement::estimated_provider_measurement(
                count,
                "google-gemini-count-tokens-v1",
            )
        })
    }
}

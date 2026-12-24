use ash_async_utils::CancellationToken;
use ash_protocol::ModelRef;
use ash_protocol::ModelRequest;
use ash_protocol::ReasoningConfig;
use ash_protocol::ReasoningEffort;
use ash_protocol::StopReason;
use ash_protocol::ToolChoice;
use core_api::CoreError;
use core_api::ModelSelection;
use core_api::ModelService;

/// A single resolved background model. Requests are isolated from the conversation and its tools.
pub struct LightweightModelService<'a> {
    service: &'a dyn ModelService,
    model: ModelRef,
    effort: Option<ReasoningEffort>,
}

impl<'a> LightweightModelService<'a> {
    pub fn new(
        service: &'a dyn ModelService,
        model: ModelRef,
        effort: Option<ReasoningEffort>,
    ) -> Self {
        Self {
            service,
            model,
            effort,
        }
    }

    pub(crate) async fn generate(
        &self,
        threads: &crate::ThreadController,
        session: (&ash_protocol::SessionId, ash_protocol::SessionAccess),
        purpose: ash_protocol::ModelUsagePurpose,
        input: String,
        instructions: &str,
        concise_output_limit: u32,
        cancellation: &CancellationToken,
    ) -> Result<Option<String>, CoreError> {
        if cancellation.is_cancelled() {
            return Ok(None);
        }
        let mut request = ModelRequest::text(input);
        request.instructions = Some(instructions.into());
        request.tool_choice = ToolChoice::None;
        request.parallel_tool_calls = false;
        // The output budget can include reasoning tokens. Let the selected model's
        // normal reservation cover higher efforts, while keeping the short reply prompt.
        request.max_output_tokens = match self.effort {
            None
            | Some(ReasoningEffort::None | ReasoningEffort::Minimal | ReasoningEffort::Low) => {
                Some(concise_output_limit)
            }
            Some(
                ReasoningEffort::Medium
                | ReasoningEffort::High
                | ReasoningEffort::ExtraHigh
                | ReasoningEffort::Max
                | ReasoningEffort::Ultra
                | ReasoningEffort::Persistent,
            ) => None,
        };
        request.reasoning = self.effort.map(|effort| ReasoningConfig {
            effort,
            summary: false,
        });
        let selection = ModelSelection::Session(&self.model);
        let runtime = self.service.snapshot(selection).await?;
        let service = runtime.as_deref().unwrap_or(self.service);
        let (session_id, access) = session;
        let label = threads
            .usage
            .session_label(session_id)
            .await
            .map_err(|err| CoreError::Journal(err.to_string()))?;
        let scope = service.billing_scope(selection).await?;
        let started = crate::model_usage::now_ms()?;
        let response = service
            .execute_async(selection, &request, cancellation, None)
            .await?;
        // Charge incomplete or unusable responses too, even after session deletion.
        let priced = crate::model_usage::rate_card().and_then(|card| {
            card.price_invocation(
                Some(&self.model),
                response.billing.as_ref(),
                scope,
                response.usage.as_ref(),
                started,
            )
            .map_err(|err| CoreError::Execution(err.to_string()))
        });
        // A pricing failure must not erase a provider's reported usage.
        let price = priced.as_ref().ok();
        threads
            .usage
            .record_usage(
                access,
                ash_usage_store::ModelUsageEvent {
                    invocation_id: Some(
                        ash_protocol::ModelInvocationId::new(
                            threads.next_identifier("model-invocation"),
                        )
                        .expect("generated invocation ID"),
                    ),
                    label,
                    reference_cost: price.map(|value| value.reference_cost.clone()),
                    purpose,
                    completed_at_ms: crate::model_usage::now_ms()?,
                    provider: Some(self.model.provider.clone()),
                    model: Some(
                        price
                            .and_then(|value| value.resolved_model.clone())
                            .or_else(|| {
                                response
                                    .billing
                                    .as_ref()
                                    .and_then(|billing| billing.resolved_model.clone())
                            })
                            .unwrap_or_else(|| self.model.model.clone()),
                    ),
                    usage: response.usage.clone(),
                },
            )
            .await
            .map_err(|err| CoreError::Journal(err.to_string()))?;
        priced?;
        if response.stop_reason != StopReason::Completed || cancellation.is_cancelled() {
            return Ok(None);
        }
        Ok(Some(response.text()))
    }
}

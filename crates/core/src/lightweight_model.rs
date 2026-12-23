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

    pub(crate) fn generate(
        &self,
        usage: &dyn ash_usage_store::UsageStore,
        access: ash_protocol::SessionAccess,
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
        let runtime = self.service.snapshot(selection)?;
        let response =
            runtime
                .as_deref()
                .unwrap_or(self.service)
                .invoke(selection, &request, cancellation)?;
        // A provider may charge for an incomplete or unusable response too.
        crate::model_usage::record_background_usage(
            usage,
            access,
            purpose,
            &self.model,
            &response,
        )?;
        if response.stop_reason != StopReason::Completed || cancellation.is_cancelled() {
            return Ok(None);
        }
        Ok(Some(response.text()))
    }
}

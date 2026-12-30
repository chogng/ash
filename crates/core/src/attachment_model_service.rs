use std::sync::Arc;

use ash_async_utils::CancellationToken;
use ash_attachments::Attachments;
use ash_protocol::ContentPart;
use ash_protocol::InputItem;
use ash_protocol::ModelRequest;
use ash_protocol::ReasoningConfig;

use crate::ContextBudget;
use crate::ContextTokenMeasurementCapability;
use crate::CoreError;
use crate::ModelSelection;
use crate::ModelService;
use crate::ModelStreamSink;

pub(crate) struct AttachmentModelService {
    inner: Arc<dyn ModelService>,
    attachments: Arc<Attachments>,
}

impl AttachmentModelService {
    pub(crate) fn new(inner: Arc<dyn ModelService>, attachments: Arc<Attachments>) -> Self {
        Self { inner, attachments }
    }

    async fn materialize_async(
        &self,
        selection: ModelSelection<'_>,
        request: &ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ModelRequest, CoreError> {
        let policy = self.inner.image_input_policy(selection).await?;
        let mut materialized = request.clone();
        let omit_tool_images =
            self.tool_image_support() == ash_protocol::CapabilitySupport::Unsupported;
        for item in &mut materialized.input {
            let content = match item {
                InputItem::Message(message) => &mut message.content,
                InputItem::ToolResult(result) => {
                    // An earlier turn may have used a vision model. Project only the outbound
                    // clone, before touching the attachment store, for both measurement and use.
                    if omit_tool_images {
                        let count = result.content.len();
                        result.content.retain(|part| {
                            !matches!(
                                part,
                                ContentPart::ImageUrl { .. } | ContentPart::ImageAttachment { .. }
                            )
                        });
                        if result.content.len() != count {
                            result.content.push(ContentPart::Text(
                                "[Tool images omitted. This connection cannot inspect tool images.]".into(),
                            ));
                        }
                    }
                    &mut result.content
                }
                InputItem::Reasoning(_) => continue,
            };
            for part in content {
                cancellation
                    .check()
                    .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
                let replacement = match part {
                    ContentPart::AudioAttachment { attachment } => Some(ContentPart::AudioUrl {
                        url: self
                            .attachments
                            .materialize_audio_data_url_async(attachment)
                            .await
                            .map_err(|error| CoreError::Context(error.to_string()))?,
                    }),
                    ContentPart::AudioUrl { url } => Some(ContentPart::AudioUrl {
                        url: {
                            self.attachments
                                .clone()
                                .prepare_inline_audio(std::mem::take(url))
                                .await
                                .map_err(|error| CoreError::Context(error.to_string()))?
                        },
                    }),
                    ContentPart::ImageAttachment { attachment, detail } => {
                        let limits = image_limits(policy, *detail);
                        let data_url = self
                            .attachments
                            .materialize_data_url_async(attachment, limits)
                            .await
                            .map_err(|error| CoreError::Context(error.to_string()))?;
                        Some(ContentPart::ImageUrl {
                            url: data_url,
                            detail: *detail,
                        })
                    }
                    ContentPart::ImageUrl { url, detail } if is_data_url(url) => {
                        let limits = image_limits(policy, *detail);
                        let data_url = {
                            self.attachments
                                .clone()
                                .prepare_inline_image(std::mem::take(url), limits)
                                .await
                                .map_err(|error| CoreError::Context(error.to_string()))?
                        };
                        Some(ContentPart::ImageUrl {
                            url: data_url,
                            detail: *detail,
                        })
                    }
                    ContentPart::Artifact { artifact } => {
                        Some(ContentPart::Text(artifact.model_text()))
                    }
                    ContentPart::Text(_) | ContentPart::ImageUrl { .. } => None,
                };
                if let Some(replacement) = replacement {
                    *part = replacement;
                }
            }
        }
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        Ok(materialized)
    }
}

fn image_limits(
    policy: ash_utils_image::PromptImageDetailLimits,
    detail: ash_protocol::ImageDetail,
) -> ash_utils_image::PromptImageResizeLimits {
    match detail {
        ash_protocol::ImageDetail::Auto => policy.auto,
        ash_protocol::ImageDetail::Low => policy.low,
        ash_protocol::ImageDetail::High => policy.high,
        ash_protocol::ImageDetail::Original => policy.original,
    }
}

fn is_data_url(url: &str) -> bool {
    url.get(.."data:".len())
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:"))
}

#[async_trait::async_trait]
impl ModelService for AttachmentModelService {
    fn tool_image_support(&self) -> ash_protocol::CapabilitySupport {
        self.inner.tool_image_support()
    }

    fn web_search(&self) -> core_api::ModelWebSearch {
        self.inner.web_search()
    }

    fn execute_async<'a>(
        &'a self,
        selection: ModelSelection<'a>,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let request = self
                .materialize_async(selection, request, cancellation)
                .await?;
            if let Some(sink) = sink {
                sink.request_prepared(&request);
                self.inner
                    .execute_async(selection, &request, cancellation, Some(sink))
                    .await
            } else {
                self.inner
                    .execute_async(selection, &request, cancellation, None)
                    .await
            }
        })
    }

    async fn approval_review_model(
        &self,
    ) -> Result<Option<(ash_protocol::ModelRef, Arc<dyn ModelService>)>, CoreError> {
        self.inner.approval_review_model().await
    }

    async fn snapshot(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
        Ok(self.inner.snapshot(selection).await?.map(|inner| {
            Arc::new(Self::new(inner, Arc::clone(&self.attachments))) as Arc<dyn ModelService>
        }))
    }

    async fn snapshot_for_turn(
        &self,
        selection: ModelSelection<'_>,
        directory: Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
        Ok(self
            .inner
            .snapshot_for_turn(selection, directory)
            .await?
            .map(|inner| {
                Arc::new(Self::new(inner, Arc::clone(&self.attachments))) as Arc<dyn ModelService>
            }))
    }

    async fn billing_scope(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<ash_protocol::ModelBillingScope, CoreError> {
        self.inner.billing_scope(selection).await
    }

    async fn context_budget(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<ContextBudget, CoreError> {
        self.inner.context_budget(selection).await
    }

    async fn image_input_policy(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<crate::PromptImageDetailLimits, CoreError> {
        self.inner.image_input_policy(selection).await
    }

    async fn input_token_measurement_capability(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<ContextTokenMeasurementCapability, CoreError> {
        self.inner
            .input_token_measurement_capability(selection)
            .await
    }

    async fn reasoning_config(
        &self,
        selection: ModelSelection<'_>,
        requested: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<Option<ReasoningConfig>, CoreError> {
        self.inner.reasoning_config(selection, requested).await
    }

    fn measure_input_async<'a>(
        &'a self,
        selection: ModelSelection<'a>,
        request: &'a ModelRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::MeasurementFuture<'a> {
        Box::pin(async move {
            let request = self
                .materialize_async(selection, request, cancellation)
                .await?;
            self.inner
                .measure_input_async(selection, &request, cancellation)
                .await
        })
    }
}

#[cfg(test)]
#[path = "attachment_model_service_tests.rs"]
mod tests;

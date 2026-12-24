use crate::model_contract::{self, CURRENT_REVIEW_PROTOCOL};
use crate::review_model::{ReviewModel, ReviewModelError, ReviewModelRequest};
use action_policy::ActionClassifier;
use action_policy::ActionReviewRequest;
use async_utils::CancellationToken;
use async_utils::FutureCancellationExt;
use protocol::AssessmentId;
use protocol::ClassifierAssessment;
use protocol::ClassifierRecommendation;
use std::fmt;
use std::time::Instant;

const MAX_MODEL_INPUT_BYTES: usize = 64 * 1024;
const MAX_MODEL_INPUT_TOKENS: usize = 16 * 1024;
const MAX_MODEL_RESPONSE_BYTES: usize = 16 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AutoReviewError {
    Model(String),
    Transient(String),
    RateLimited { retry_at: Option<Instant> },
    Cancelled,
    TimedOut,
    InvalidRequest(String),
    RequestTooLarge { bytes: usize },
    InvalidResponse(String),
    ResponseTooLarge { bytes: usize },
}

impl fmt::Display for AutoReviewError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Model(message) | Self::Transient(message) => {
                write!(formatter, "review model failed: {message}")
            }
            Self::TimedOut => formatter.write_str("review model failed: review deadline exceeded"),
            Self::Cancelled => formatter.write_str("automatic review was cancelled"),
            Self::RateLimited { .. } => formatter.write_str("review model is rate limited"),
            Self::InvalidRequest(message) => {
                write!(formatter, "automatic review request was invalid: {message}")
            }
            Self::RequestTooLarge { bytes } => {
                write!(
                    formatter,
                    "automatic review request exceeded its limit: {bytes} bytes"
                )
            }
            Self::InvalidResponse(message) => {
                write!(
                    formatter,
                    "review model returned an invalid response: {message}"
                )
            }
            Self::ResponseTooLarge { bytes } => {
                write!(
                    formatter,
                    "review model response exceeded its limit: {bytes} bytes"
                )
            }
        }
    }
}

impl std::error::Error for AutoReviewError {}

/// Strict JSON classifier backed by a separately configured review model.
pub struct LlmActionClassifier<M> {
    model: std::sync::Arc<M>,
    execution: Option<ash_utils_critical_path::ReviewExecution>,
}

impl<M: ReviewModel> LlmActionClassifier<M> {
    /// Creates a classifier using the crate's current versioned review protocol.
    pub fn new(model: M) -> Self {
        Self::shared(std::sync::Arc::new(model), None)
    }

    pub(crate) fn shared(
        model: std::sync::Arc<M>,
        execution: Option<ash_utils_critical_path::ReviewExecution>,
    ) -> Self {
        Self { model, execution }
    }

    fn model_request(
        &self,
        request: &ActionReviewRequest,
    ) -> Result<ReviewModelRequest, AutoReviewError> {
        let fixed_bytes = CURRENT_REVIEW_PROTOCOL.system_prompt().len()
            + CURRENT_REVIEW_PROTOCOL.response_schema_json().len();
        let context = guardian_context::fit(
            request.context(),
            guardian_context::RequestBudget {
                max_bytes: MAX_MODEL_INPUT_BYTES,
                max_estimated_tokens: MAX_MODEL_INPUT_TOKENS,
            },
            |context| {
                model_contract::input_with_context(request, context)
                    .map(|input| input.len() + fixed_bytes)
            },
        )
        .map_err(|error| match error {
            guardian_context::BudgetError::Serialization(error) => {
                AutoReviewError::InvalidRequest(error.to_string())
            }
            guardian_context::BudgetError::RequiredContextTooLarge { bytes } => {
                AutoReviewError::RequestTooLarge { bytes }
            }
        })?;
        let input_json = model_contract::input_with_context(request, &context)
            .map_err(|error| AutoReviewError::InvalidRequest(error.to_string()))?;
        Ok(ReviewModelRequest::new(
            CURRENT_REVIEW_PROTOCOL.system_prompt(),
            input_json,
            CURRENT_REVIEW_PROTOCOL.response_schema_json(),
            MAX_MODEL_RESPONSE_BYTES,
        ))
    }

    fn parse_recommendation(
        request: &ActionReviewRequest,
        response: &str,
    ) -> Result<ClassifierRecommendation, AutoReviewError> {
        let recommendation = model_contract::parse_recommendation(response)
            .map_err(|error| AutoReviewError::InvalidResponse(error.to_string()))?;
        action_policy::validate_recommendation(
            &recommendation,
            request.action().required_capabilities(),
        )
        .map_err(|error| AutoReviewError::InvalidResponse(error.to_string()))?;
        Ok(recommendation)
    }
}

impl<M: ReviewModel + 'static> ActionClassifier for LlmActionClassifier<M> {
    type Error = AutoReviewError;

    fn classify(
        &self,
        request: &ActionReviewRequest,
        cancellation: &CancellationToken,
    ) -> Result<ClassifierAssessment, AutoReviewError> {
        async_utils::block_on(self.classify_async(request, cancellation))
    }

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, AutoReviewError> {
        if cancellation.is_cancelled() {
            return Err(AutoReviewError::Cancelled);
        }
        let model_request = self.model_request(request)?;
        let maximum = model_request.maximum_response_bytes();
        let native = self.model.complete_async(&model_request, cancellation);
        let result = match native {
            Some(future) => {
                let _attempt = self
                    .execution
                    .as_ref()
                    .map(ash_utils_critical_path::ReviewExecution::start_attempt);
                future
                    .with_cancellation(cancellation.clone())
                    .await
                    .map_err(|_| AutoReviewError::Cancelled)?
            }
            None => {
                let model = self.model.clone();
                let execution = self.execution.clone();
                let token = cancellation.clone();
                let request = model_request.clone();
                let invoke = move || {
                    token.check().map_err(|signal| {
                        ReviewModelError::Invocation(signal.reason().to_string())
                    })?;
                    let _attempt = execution
                        .as_ref()
                        .map(ash_utils_critical_path::ReviewExecution::start_attempt);
                    model.complete(&request, &token)
                };
                if tokio::runtime::Handle::try_current().is_ok() {
                    tokio::task::spawn_blocking(invoke)
                        .await
                        .map_err(|error| AutoReviewError::Model(error.to_string()))?
                } else {
                    invoke()
                }
            }
        };
        let response = match result {
            Ok(response) => response,
            Err(_) if cancellation.is_cancelled() => return Err(AutoReviewError::Cancelled),
            Err(ReviewModelError::Transient(message)) => {
                return Err(AutoReviewError::Transient(message));
            }
            Err(ReviewModelError::RateLimited { retry_at }) => {
                return Err(AutoReviewError::RateLimited { retry_at });
            }
            Err(ReviewModelError::Invocation(message)) => {
                return Err(AutoReviewError::Model(message));
            }
            Err(ReviewModelError::ResponseTooLarge { bytes }) => {
                return Err(AutoReviewError::ResponseTooLarge { bytes });
            }
        };
        if cancellation.is_cancelled() {
            return Err(AutoReviewError::Cancelled);
        }
        if response.len() > maximum {
            return Err(AutoReviewError::ResponseTooLarge {
                bytes: response.len(),
            });
        }
        let recommendation = Self::parse_recommendation(request, &response)?;
        let response_json_bytes = model_contract::response_json_bytes(&recommendation)
            .map_err(|error| AutoReviewError::InvalidResponse(error.to_string()))?;
        Ok(ClassifierAssessment::new(
            AssessmentId::from_response(
                request.action().digest(),
                request.action_policy_revision(),
                CURRENT_REVIEW_PROTOCOL.revision(),
                response_json_bytes,
            ),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            CURRENT_REVIEW_PROTOCOL.revision(),
            recommendation,
        ))
    }
}

#[cfg(test)]
#[path = "classifier_tests.rs"]
mod tests;

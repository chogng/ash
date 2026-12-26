use async_utils::CancellationToken;
use std::fmt;
use std::time::Instant;

/// Failure reported by the review-only model adapter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReviewModelError {
    Invocation(String),
    /// A transient service failure that may be retried within the same assessment deadline.
    Transient(String),
    /// A provider cooldown shared by callers of this review model; absence uses bounded backoff.
    RateLimited {
        retry_at: Option<Instant>,
    },
    ResponseTooLarge {
        bytes: usize,
    },
}

impl fmt::Display for ReviewModelError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invocation(message) | Self::Transient(message) => formatter.write_str(message),
            Self::RateLimited { .. } => formatter.write_str("review model is rate limited"),
            Self::ResponseTooLarge { bytes } => {
                write!(
                    formatter,
                    "review model response exceeded its limit: {bytes} bytes"
                )
            }
        }
    }
}

impl std::error::Error for ReviewModelError {}

/// Invokes a model in a review-only environment with no tools or mutable Agent context.
///
/// Implementations must observe `cancellation` before starting network I/O and at every supported
/// provider checkpoint. Cancellation never produces a recommendation. Implementations should
/// enforce the response budget while collecting provider output; the classifier checks it again
/// before parsing.
pub trait ReviewModel: Send + Sync {
    /// Requests a shorter explanation without changing the recommendation contract.
    fn prefers_concise_reasons(&self) -> bool {
        false
    }

    /// The classifier drops this future on cancellation.
    fn complete_async<'a>(
        &'a self,
        request: &'a ReviewModelRequest,
        cancellation: &'a CancellationToken,
    ) -> ReviewFuture<'a>;
}

pub type ReviewFuture<'a> =
    std::pin::Pin<Box<dyn Future<Output = Result<String, ReviewModelError>> + Send + 'a>>;

/// Exact prompt payload and response budget passed to the configured review model.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReviewModelRequest {
    system_prompt: &'static str,
    input_json: String,
    response_schema_json: &'static str,
    response_guidance: &'static str,
    maximum_response_bytes: usize,
}

impl ReviewModelRequest {
    pub(crate) fn new(
        protocol: &crate::model_contract::ReviewProtocol,
        input_json: String,
        maximum_response_bytes: usize,
    ) -> Self {
        Self {
            system_prompt: protocol.system_prompt(),
            input_json,
            response_schema_json: protocol.response_schema_json(),
            response_guidance: protocol.response_guidance,
            maximum_response_bytes,
        }
    }

    pub fn system_prompt(&self) -> &str {
        self.system_prompt
    }

    pub fn input_json(&self) -> &str {
        &self.input_json
    }

    pub fn response_schema_json(&self) -> &str {
        self.response_schema_json
    }

    pub fn response_guidance(&self) -> &str {
        self.response_guidance
    }

    pub fn maximum_response_bytes(&self) -> usize {
        self.maximum_response_bytes
    }
}

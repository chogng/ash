//! Provider-independent contracts for embedding and reranking text batches.

use ash_async_utils::CancellationToken;
use std::time::Instant;

/// The invocation outcome visible to search consumers. Only transient errors
/// allow retry, optionally after the server-specified deadline.
#[derive(Clone, Debug, Eq, PartialEq, thiserror::Error)]
pub enum SemanticModelError {
    #[error("invalid model request: {0}")]
    InvalidRequest(String),
    #[error("invalid model response: {0}")]
    InvalidResponse(String),
    #[error("model invocation cancelled: {0}")]
    Cancelled(String),
    #[error("{message}")]
    Transient {
        message: String,
        retry_at: Option<Instant>,
    },
    #[error("{0}")]
    Unavailable(String),
}

const MAX_BATCH_ITEMS: usize = 2_048;

/// Validated batch of text inputs for one immutable embedding model invocation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmbeddingRequest {
    inputs: Vec<String>,
}

impl EmbeddingRequest {
    pub fn new(inputs: Vec<String>) -> Result<Self, SemanticModelError> {
        if inputs.is_empty() || inputs.len() > MAX_BATCH_ITEMS {
            return Err(SemanticModelError::InvalidRequest(
                "embedding batch must contain 1..=2048 inputs".into(),
            ));
        }
        Ok(Self { inputs })
    }

    pub fn inputs(&self) -> &[String] {
        &self.inputs
    }
}

/// One finite, non-empty embedding returned by a model adapter.
#[derive(Clone, Debug, PartialEq)]
pub struct EmbeddingVector {
    values: Vec<f32>,
}

impl EmbeddingVector {
    pub fn new(values: Vec<f32>) -> Result<Self, SemanticModelError> {
        if values.is_empty() || values.iter().any(|value| !value.is_finite()) {
            return Err(SemanticModelError::InvalidResponse(
                "embedding vectors must be non-empty and finite".into(),
            ));
        }
        Ok(Self { values })
    }

    pub fn values(&self) -> &[f32] {
        &self.values
    }
}

/// Ordered embedding output corresponding one-for-one with the request inputs.
#[derive(Clone, Debug, PartialEq)]
pub struct EmbeddingResponse {
    vectors: Vec<EmbeddingVector>,
}

impl EmbeddingResponse {
    pub fn new(vectors: Vec<EmbeddingVector>) -> Result<Self, SemanticModelError> {
        let Some(dimension) = vectors.first().map(|vector| vector.values.len()) else {
            return Err(SemanticModelError::InvalidResponse(
                "embedding response must contain at least one vector".into(),
            ));
        };
        if vectors
            .iter()
            .any(|vector| vector.values.len() != dimension)
        {
            return Err(SemanticModelError::InvalidResponse(
                "embedding response dimensions must be consistent".into(),
            ));
        }
        Ok(Self { vectors })
    }

    pub fn vectors(&self) -> &[EmbeddingVector] {
        &self.vectors
    }

    pub fn into_vectors(self) -> Vec<EmbeddingVector> {
        self.vectors
    }
}

/// Invokes one immutable provider/model selection through its embedding API.
///
/// Implementations adapt canonical inputs to provider transport and return vectors in input
/// order. They do not choose code chunks, persist vectors, retrieve candidates, or rank results.
#[async_trait::async_trait]
pub trait EmbeddingInvoker: Send + Sync {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        cancellation: &CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError>;
}

/// Query and candidate texts sent to one immutable rerank model invocation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RerankRequest {
    query: String,
    documents: Vec<String>,
}

impl RerankRequest {
    pub fn new(
        query: impl Into<String>,
        documents: Vec<String>,
    ) -> Result<Self, SemanticModelError> {
        let query = query.into();
        if query.trim().is_empty() {
            return Err(SemanticModelError::InvalidRequest(
                "rerank query must contain non-whitespace text".into(),
            ));
        }
        if documents.is_empty() || documents.len() > MAX_BATCH_ITEMS {
            return Err(SemanticModelError::InvalidRequest(
                "rerank batch must contain 1..=2048 documents".into(),
            ));
        }
        Ok(Self { query, documents })
    }

    pub fn query(&self) -> &str {
        &self.query
    }

    pub fn documents(&self) -> &[String] {
        &self.documents
    }
}

/// Model scores corresponding one-for-one with the request documents.
///
/// The response preserves input order. The model adapter does not sort, filter, or truncate the
/// candidates; that policy belongs to the caller.
#[derive(Clone, Debug, PartialEq)]
pub struct RerankResponse {
    scores: Vec<f32>,
}

impl RerankResponse {
    pub fn new(scores: Vec<f32>) -> Result<Self, SemanticModelError> {
        if scores.is_empty() || scores.iter().any(|score| !score.is_finite()) {
            return Err(SemanticModelError::InvalidResponse(
                "rerank scores must be non-empty and finite".into(),
            ));
        }
        Ok(Self { scores })
    }

    pub fn scores(&self) -> &[f32] {
        &self.scores
    }
}

/// Invokes one immutable provider/model selection through its rerank API.
///
/// Implementations return one score per input document in the same order. Candidate construction,
/// score interpretation, sorting, filtering, and truncation remain with the caller.
#[async_trait::async_trait]
pub trait RerankInvoker: Send + Sync {
    async fn rerank(
        &self,
        request: &RerankRequest,
        cancellation: &CancellationToken,
    ) -> Result<RerankResponse, SemanticModelError>;
}

/// Scores a document against a query from the same embedding runtime.
pub fn cosine_similarity(left: &[f32], right: &[f32]) -> Result<f32, SemanticModelError> {
    if left.len() != right.len() {
        return Err(SemanticModelError::InvalidResponse(format!(
            "embedding dimensions differ: query={}, document={}",
            left.len(),
            right.len()
        )));
    }
    let dot = left
        .iter()
        .zip(right)
        .map(|(left, right)| left * right)
        .sum::<f32>();
    let left_norm = left.iter().map(|value| value * value).sum::<f32>().sqrt();
    let right_norm = right.iter().map(|value| value * value).sum::<f32>().sqrt();
    let denominator = left_norm * right_norm;
    if !denominator.is_finite() || denominator == 0.0 {
        return Err(SemanticModelError::InvalidResponse(
            "embedding vectors must have finite, non-zero magnitude".into(),
        ));
    }
    Ok(dot / denominator)
}

#[cfg(test)]
mod tests;

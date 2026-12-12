use crate::ModelProviderError;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::RerankInvoker;

/// Immutable provider/model/config binding used to construct one embedding invoker.
#[derive(Clone)]
pub struct EmbeddingRuntimeRequest {
    pub model: crate::ModelRef,
    pub config: model_provider_info::ModelProviderConfig,
}

impl EmbeddingRuntimeRequest {
    pub fn new(model: crate::ModelRef, config: model_provider_info::ModelProviderConfig) -> Self {
        Self { model, config }
    }
}

/// Stable, non-secret identity of the runtime that produces persisted embeddings.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EmbeddingRuntimeIdentity(String);

impl EmbeddingRuntimeIdentity {
    pub fn new(value: impl Into<String>) -> Result<Self, ModelProviderError> {
        let value = value.into();
        if value.is_empty() || value.len() > 4096 || value.chars().any(char::is_control) {
            return Err(ModelProviderError::InvalidRequest(
                "embedding runtime identity must be 1..=4096 bytes without control characters"
                    .into(),
            ));
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Immutable provider/model/config binding used to construct one rerank invoker.
#[derive(Clone)]
pub struct RerankRuntimeRequest {
    pub model: crate::ModelRef,
    pub config: model_provider_info::ModelProviderConfig,
}

/// Where one semantic model invocation executes relative to the user's device.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SemanticRuntimeLocation {
    Device,
    Network,
}

impl RerankRuntimeRequest {
    pub fn new(model: crate::ModelRef, config: model_provider_info::ModelProviderConfig) -> Self {
        Self { model, config }
    }
}

/// Resolves configured semantic models into immutable provider invokers.
///
/// Implementations own provider transport and credential materialization only. Code chunking,
/// vector persistence, recall, candidate sorting, and fusion remain with codebase crates.
pub trait SemanticModelProvider: Send + Sync {
    fn embedding_runtime_identity(
        &self,
        request: &EmbeddingRuntimeRequest,
    ) -> Result<EmbeddingRuntimeIdentity, ModelProviderError>;

    fn embedding_runtime_location(
        &self,
        request: &EmbeddingRuntimeRequest,
    ) -> Result<SemanticRuntimeLocation, ModelProviderError>;

    fn rerank_runtime_location(
        &self,
        request: &RerankRuntimeRequest,
    ) -> Result<SemanticRuntimeLocation, ModelProviderError>;

    fn embedding_runtime(
        &self,
        request: EmbeddingRuntimeRequest,
    ) -> Result<std::sync::Arc<dyn EmbeddingInvoker>, ModelProviderError>;

    fn rerank_runtime(
        &self,
        request: RerankRuntimeRequest,
    ) -> Result<std::sync::Arc<dyn RerankInvoker>, ModelProviderError>;
}

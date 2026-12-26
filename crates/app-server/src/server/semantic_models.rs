use std::collections::BTreeMap;
use std::sync::Arc;

use ash_config::CodebaseModelSelection;
use ash_model_provider::EmbeddingRuntimeIdentity;
use ash_model_provider::EmbeddingRuntimeRequest;
use ash_model_provider::ModelProviderError;
use ash_model_provider::RerankRuntimeRequest;
use ash_model_provider::SemanticModelProvider;
use ash_model_provider::SemanticRuntimeLocation;
use ash_protocol::ProviderId;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::RerankInvoker;
use model_provider_info::ModelProviderConfig;

// Codebase requires the entire configured pair. Settings can still use vector recall
// when a configured reranker is unavailable.
pub(super) struct ResolvedSemanticModelInvokers {
    pub(super) embedding_identity: EmbeddingRuntimeIdentity,
    pub(super) embedding: Arc<dyn EmbeddingInvoker>,
    pub(super) rerank: Result<Option<Arc<dyn RerankInvoker>>, ModelProviderError>,
}

pub(super) fn resolve_semantic_model_invokers(
    provider: &Arc<dyn SemanticModelProvider>,
    models: &CodebaseModelSelection,
    providers: &BTreeMap<ProviderId, ModelProviderConfig>,
) -> Result<ResolvedSemanticModelInvokers, ModelProviderError> {
    let embedding_config = providers
        .get(&models.embedding_model.provider)
        .cloned()
        .ok_or_else(|| {
            ModelProviderError::Unavailable(format!(
                "semantic embedding provider '{}' is not configured",
                models.embedding_model.provider
            ))
        })?;
    let embedding_request =
        EmbeddingRuntimeRequest::new(models.embedding_model.clone(), embedding_config.clone());
    if provider.embedding_runtime_location(&embedding_request)? != SemanticRuntimeLocation::Device {
        return Err(ModelProviderError::Unavailable(
            "The embedding model must run on this device".into(),
        ));
    }
    let embedding_identity = provider.embedding_runtime_identity(&embedding_request)?;
    let embedding = provider.embedding_runtime(embedding_request)?;
    let rerank = models
        .rerank_model
        .as_ref()
        .map(|model| {
            let config = providers.get(&model.provider).cloned().ok_or_else(|| {
                ModelProviderError::Unavailable(format!(
                    "semantic rerank provider '{}' is not configured",
                    model.provider
                ))
            })?;
            let request = RerankRuntimeRequest::new(model.clone(), config);
            if provider.rerank_runtime_location(&request)? != SemanticRuntimeLocation::Device {
                return Err(ModelProviderError::Unavailable(
                    "The rerank model must run on this device".into(),
                ));
            }
            provider.rerank_runtime(request)
        })
        .transpose();
    Ok(ResolvedSemanticModelInvokers {
        embedding_identity,
        embedding,
        rerank,
    })
}

use ash_semantic_model::SemanticModelError;
use std::sync::Arc;

use ash_api::SemanticApiEndpoint;
use ash_client::OperationClient;
use ash_client::ResolvedApiTarget;
use model_provider_info::ProviderAdapter;
use model_provider_info::ProviderConfigRegistry;

use crate::EmbeddingRuntimeIdentity;
use crate::EmbeddingRuntimeRequest;
use crate::ModelProviderError;
use crate::ProviderCredentialService;
use crate::RerankRuntimeRequest;
use crate::SemanticModelProvider;
use crate::SemanticRuntimeLocation;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::RerankInvoker;
use ash_semantic_model::RerankRequest;
use ash_semantic_model::RerankResponse;

pub(crate) struct SemanticRuntimeResolver {
    pub(crate) configs: ProviderConfigRegistry,
    pub(crate) client: Arc<dyn OperationClient>,
    pub(crate) credentials: Option<ProviderCredentialService>,
}

impl SemanticModelProvider for SemanticRuntimeResolver {
    fn embedding_runtime_identity(
        &self,
        request: &EmbeddingRuntimeRequest,
    ) -> Result<EmbeddingRuntimeIdentity, ModelProviderError> {
        let normalized = self
            .configs
            .with_configs([&request.config])?
            .normalize_for(&request.config, &request.model.provider)?;
        EmbeddingRuntimeIdentity::new(format!(
            "connection={};provider={};model={};endpoint={}",
            normalized.connection, request.model.provider, request.model.model, normalized.base_url
        ))
    }

    fn embedding_runtime_location(
        &self,
        request: &EmbeddingRuntimeRequest,
    ) -> Result<SemanticRuntimeLocation, ModelProviderError> {
        self.runtime_location(&request.model.provider, &request.config)
    }

    fn rerank_runtime_location(
        &self,
        request: &RerankRuntimeRequest,
    ) -> Result<SemanticRuntimeLocation, ModelProviderError> {
        self.runtime_location(&request.model.provider, &request.config)
    }

    fn embedding_runtime(
        &self,
        request: EmbeddingRuntimeRequest,
    ) -> Result<Arc<dyn EmbeddingInvoker>, ModelProviderError> {
        let runtime = self.resolve(
            &request.model.provider,
            &request.config,
            SemanticOperation::Embedding,
        )?;
        Ok(Arc::new(ProviderEmbeddingInvoker {
            runtime,
            model: request.model.model.to_string(),
        }))
    }

    fn rerank_runtime(
        &self,
        request: RerankRuntimeRequest,
    ) -> Result<Arc<dyn RerankInvoker>, ModelProviderError> {
        let runtime = self.resolve(
            &request.model.provider,
            &request.config,
            SemanticOperation::Rerank,
        )?;
        Ok(Arc::new(ProviderRerankInvoker {
            runtime,
            model: request.model.model.to_string(),
        }))
    }
}

impl SemanticRuntimeResolver {
    fn runtime_location(
        &self,
        provider: &ash_protocol::ProviderId,
        config: &model_provider_info::ModelProviderConfig,
    ) -> Result<SemanticRuntimeLocation, ModelProviderError> {
        let registry = self.configs.with_configs([config])?;
        let normalized = registry.normalize_for(config, provider)?;
        let url = url::Url::parse(&normalized.base_url).map_err(|error| {
            ModelProviderError::Unavailable(format!(
                "provider '{provider}' has an invalid semantic endpoint: {error}"
            ))
        })?;
        let device = url.host_str().is_some_and(|host| {
            host.eq_ignore_ascii_case("localhost")
                || host
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|address| address.is_loopback())
        });
        Ok(if device {
            SemanticRuntimeLocation::Device
        } else {
            SemanticRuntimeLocation::Network
        })
    }

    fn resolve(
        &self,
        provider: &ash_protocol::ProviderId,
        config: &model_provider_info::ModelProviderConfig,
        operation: SemanticOperation,
    ) -> Result<SemanticHttpRuntime, ModelProviderError> {
        let registry = self.configs.with_configs([config])?;
        let normalized = registry.normalize_for(config, provider)?;
        if registry
            .connection(&config.connection)
            .is_some_and(|connection| {
                connection.runtime != model_provider_info::ModelConnectionRuntime::ProviderApi
            })
        {
            return Err(ModelProviderError::Unavailable(format!(
                "connection '{}' does not expose semantic endpoints",
                config.connection
            )));
        }
        let definition = registry
            .get(provider)
            .expect("normalization only succeeds for registered providers");
        let supported = match operation {
            SemanticOperation::Embedding => matches!(
                definition.adapter,
                ProviderAdapter::OpenAi
                    | ProviderAdapter::OpenAiCompatible
                    | ProviderAdapter::Ollama
            ),
            SemanticOperation::Rerank => definition.adapter == ProviderAdapter::OpenAiCompatible,
        };
        if !supported {
            return Err(ModelProviderError::Unavailable(format!(
                "provider '{provider}' does not expose the configured {} endpoint",
                operation.label()
            )));
        }
        let authentication = self
            .credentials
            .as_ref()
            .map(|credentials| credentials.request_authentication(&config.connection))
            .transpose()
            .map_err(|error| ModelProviderError::Credential(error.to_string()))?
            .unwrap_or_default();
        Ok(SemanticHttpRuntime {
            target: authentication.into_target(normalized.base_url),
            endpoint: SemanticApiEndpoint::OpenAiCompatible,
            client: Arc::clone(&self.client),
        })
    }
}

#[derive(Clone, Copy)]
enum SemanticOperation {
    Embedding,
    Rerank,
}

impl SemanticOperation {
    fn label(self) -> &'static str {
        match self {
            Self::Embedding => "embedding",
            Self::Rerank => "rerank",
        }
    }
}

#[derive(Clone)]
struct SemanticHttpRuntime {
    target: ResolvedApiTarget,
    endpoint: SemanticApiEndpoint,
    client: Arc<dyn OperationClient>,
}

struct ProviderEmbeddingInvoker {
    runtime: SemanticHttpRuntime,
    model: String,
}

fn semantic_error(error: ash_api::ApiError) -> SemanticModelError {
    let error = ModelProviderError::from(error);
    match error {
        ModelProviderError::InvalidRequest(message) => SemanticModelError::InvalidRequest(message),
        ModelProviderError::InvalidResponse(message) => {
            SemanticModelError::InvalidResponse(message)
        }
        ModelProviderError::Cancelled(reason) => SemanticModelError::Cancelled(reason),
        error if error.is_transient() => SemanticModelError::Transient {
            message: error.to_string(),
            retry_at: error.retry_after_deadline(),
        },
        error => SemanticModelError::Unavailable(error.to_string()),
    }
}

impl EmbeddingInvoker for ProviderEmbeddingInvoker {
    fn embed(&self, request: &EmbeddingRequest) -> Result<EmbeddingResponse, SemanticModelError> {
        self.embed_with_cancellation(request, &ash_async_utils::CancellationSource::new().token())
    }

    fn embed_with_cancellation(
        &self,
        request: &EmbeddingRequest,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        ash_async_utils::block_on(self.embed_async(request, cancellation))
    }
    fn embed_async<'a>(
        &'a self,
        request: &'a EmbeddingRequest,
        cancellation: &'a ash_async_utils::CancellationToken,
    ) -> std::pin::Pin<
        Box<dyn Future<Output = Result<EmbeddingResponse, SemanticModelError>> + Send + 'a>,
    > {
        Box::pin(async move {
            self.runtime
                .endpoint
                .embed_with_client_and_cancellation_async(
                    &self.runtime.target,
                    &self.model,
                    request.inputs(),
                    self.runtime.client.as_ref(),
                    cancellation,
                )
                .await
                .map_err(semantic_error)?
                .into_iter()
                .map(EmbeddingVector::new)
                .collect::<Result<Vec<_>, _>>()
                .and_then(EmbeddingResponse::new)
        })
    }
}

struct ProviderRerankInvoker {
    runtime: SemanticHttpRuntime,
    model: String,
}

impl RerankInvoker for ProviderRerankInvoker {
    fn rerank(&self, request: &RerankRequest) -> Result<RerankResponse, SemanticModelError> {
        self.rerank_with_cancellation(request, &ash_async_utils::CancellationSource::new().token())
    }

    fn rerank_with_cancellation(
        &self,
        request: &RerankRequest,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<RerankResponse, SemanticModelError> {
        ash_async_utils::block_on(self.rerank_async(request, cancellation))
    }
    fn rerank_async<'a>(
        &'a self,
        request: &'a RerankRequest,
        cancellation: &'a ash_async_utils::CancellationToken,
    ) -> std::pin::Pin<
        Box<dyn Future<Output = Result<RerankResponse, SemanticModelError>> + Send + 'a>,
    > {
        Box::pin(async move {
            self.runtime
                .endpoint
                .rerank_with_client_and_cancellation_async(
                    &self.runtime.target,
                    &self.model,
                    request.query(),
                    request.documents(),
                    self.runtime.client.as_ref(),
                    cancellation,
                )
                .await
                .map_err(semantic_error)
                .and_then(RerankResponse::new)
        })
    }
}

#[cfg(test)]
#[path = "semantic_error_tests.rs"]
mod tests;

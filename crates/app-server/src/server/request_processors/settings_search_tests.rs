use super::*;
use ash_app_server_protocol::protocol::config::SettingsSearchDocument;
use ash_async_utils::CancellationSource;
use ash_model_provider::EmbeddingRuntimeIdentity;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::RerankInvoker;
use ash_semantic_model::RerankResponse;
use ash_semantic_model::SemanticModelError;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

#[derive(Default)]
struct Model(AtomicUsize);

#[async_trait::async_trait]
impl EmbeddingInvoker for Model {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        _: &CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        self.0.fetch_add(request.inputs().len(), Ordering::Relaxed);
        EmbeddingResponse::new(
            request
                .inputs()
                .iter()
                .map(|_| EmbeddingVector::new(vec![1.0]))
                .collect::<Result<_, _>>()?,
        )
    }
}

#[async_trait::async_trait]
impl RerankInvoker for Model {
    async fn rerank(
        &self,
        request: &RerankRequest,
        _: &CancellationToken,
    ) -> Result<RerankResponse, SemanticModelError> {
        RerankResponse::new((0..request.documents().len()).map(|i| i as f32).collect())
    }
}

#[tokio::test]
async fn settings_search_reranks_only_recalled_rows_and_reuses_current_metadata() {
    let service = SettingsSearch::default();
    let model = Arc::new(Model::default());
    let mut models = ResolvedSemanticModelInvokers {
        embedding_identity: EmbeddingRuntimeIdentity::new("first".to_owned()).unwrap(),
        embedding: model.clone(),
        rerank: Ok(Some(model.clone())),
    };
    let mut params = SettingsSearchParams {
        query: "save automatically".into(),
        documents: (0..30)
            .map(|i| SettingsSearchDocument {
                id: format!("item{i}"),
                text: format!("setting {i}"),
            })
            .collect(),
    };
    let source = CancellationSource::new();
    let token = source.token();
    let ids = service.rank(&params, &models, &token).await.unwrap();
    assert_eq!(ids, ["item24", "item23", "item22", "item21", "item20"]);
    assert_eq!(model.0.load(Ordering::Relaxed), 31);
    params.documents[0].text = "translated setting".into();
    params.query = "changed".into();
    service.rank(&params, &models, &token).await.unwrap();
    assert_eq!(model.0.load(Ordering::Relaxed), 33);
    models.embedding_identity = EmbeddingRuntimeIdentity::new("second".to_owned()).unwrap();
    service.rank(&params, &models, &token).await.unwrap();
    assert_eq!(model.0.load(Ordering::Relaxed), 64);
}

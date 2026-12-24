use std::num::NonZeroUsize;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicUsize;
use std::sync::atomic::Ordering;

use crate::Codebase;
use crate::CodebaseLimits;
use ash_file_access::Dir;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::RerankInvoker;
use ash_semantic_model::RerankRequest;
use ash_semantic_model::RerankResponse;
use ash_semantic_model::SemanticModelError;
use tempfile::TempDir;

use super::*;

struct KeywordEmbedding;

#[async_trait::async_trait]
impl EmbeddingInvoker for KeywordEmbedding {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        EmbeddingResponse::new(
            request
                .inputs()
                .iter()
                .map(|input| {
                    if input.contains("alpha") {
                        EmbeddingVector::new(vec![1.0, 0.0])
                    } else {
                        EmbeddingVector::new(vec![0.0, 1.0])
                    }
                })
                .collect::<Result<Vec<_>, _>>()?,
        )
    }
}

struct PreferAlphaRerank;

#[async_trait::async_trait]
impl RerankInvoker for PreferAlphaRerank {
    async fn rerank(
        &self,
        request: &RerankRequest,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<RerankResponse, SemanticModelError> {
        RerankResponse::new(
            request
                .documents()
                .iter()
                .map(|document| if document.contains("alpha") { 1.0 } else { 0.0 })
                .collect(),
        )
    }
}

struct WrongCardinalityEmbedding;

#[async_trait::async_trait]
impl EmbeddingInvoker for WrongCardinalityEmbedding {
    async fn embed(
        &self,
        _request: &EmbeddingRequest,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        EmbeddingResponse::new(vec![EmbeddingVector::new(vec![1.0, 0.0])?])
    }
}

struct CancellingBatchEmbedding {
    calls: AtomicUsize,
    cancellation: Mutex<Option<ash_async_utils::CancellationSource>>,
}

struct TransientOnceEmbedding {
    calls: AtomicUsize,
}

#[derive(Default)]
struct RecordingMetrics {
    metrics: Mutex<Vec<CodebaseSemanticMetric>>,
}

impl CodebaseSemanticMetricsSink for RecordingMetrics {
    fn record(&self, metric: CodebaseSemanticMetric) {
        self.metrics.lock().unwrap().push(metric);
    }
}

#[async_trait::async_trait]
impl EmbeddingInvoker for TransientOnceEmbedding {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        if self.calls.fetch_add(1, Ordering::Relaxed) == 0 {
            return Err(SemanticModelError::Transient {
                message: "temporary".into(),
                retry_at: None,
            });
        }
        KeywordEmbedding.embed(request, cancellation).await
    }
}

#[async_trait::async_trait]
impl EmbeddingInvoker for CancellingBatchEmbedding {
    async fn embed(
        &self,
        request: &EmbeddingRequest,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<EmbeddingResponse, SemanticModelError> {
        let call = self.calls.fetch_add(1, Ordering::Relaxed);
        if call == 0
            && let Some(cancellation) = self.cancellation.lock().unwrap().as_ref()
        {
            cancellation.cancel();
        }
        EmbeddingResponse::new(
            request
                .inputs()
                .iter()
                .map(|_| EmbeddingVector::new(vec![1.0, 0.0]))
                .collect::<Result<Vec<_>, _>>()?,
        )
    }
}

#[tokio::test]
async fn local_vector_recall_returns_current_dir_chunk_references() {
    let dir = dir();
    let index = index(&dir).await;
    let service = service(Arc::clone(&index), None, memory_store());
    let synced = service.sync().await.expect("sync");

    let result = service
        .query(&query("find beta"))
        .await
        .expect("semantic query");

    assert_eq!(
        synced.generation,
        index.snapshot().await.expect("snapshot").generation
    );
    assert_eq!(result.generation, synced.generation);
    assert_eq!(result.candidates.len(), 2);
    assert_eq!(
        result.candidates[0].relative_path,
        std::path::Path::new("beta.rs")
    );
}

#[tokio::test]
async fn local_semantic_service_interprets_rerank_scores_and_owns_final_order() {
    let dir = dir();
    let index = index(&dir).await;
    let rerank: Arc<dyn RerankInvoker> = Arc::new(PreferAlphaRerank);
    let service = service(index, Some(rerank), memory_store());
    service.sync().await.expect("sync");

    let result = service
        .query(&query("find beta"))
        .await
        .expect("semantic query");

    assert_eq!(
        result.candidates[0].relative_path,
        std::path::Path::new("alpha.rs")
    );
}

#[tokio::test]
async fn stale_semantic_generation_is_rejected_after_lexical_refresh() {
    let dir = dir();
    let index = index(&dir).await;
    let service = service(Arc::clone(&index), None, memory_store());
    service.sync().await.expect("sync");
    std::fs::write(
        dir.path().join("beta.rs"),
        "pub fn changed_beta_feature() {}\n",
    )
    .expect("change source");
    index.rebuild().await.expect("rebuild");

    assert!(matches!(
        service.query(&query("find beta")).await,
        Err(CodebaseSemanticError::VectorStore(_))
    ));
}

#[tokio::test]
async fn sync_rejects_model_output_that_does_not_match_dir_chunks() {
    let dir = dir();
    let index = index(&dir).await;
    let embedding: Arc<dyn EmbeddingInvoker> = Arc::new(WrongCardinalityEmbedding);
    let service = CodebaseSemanticService::new(index, model_id(), embedding, memory_store());

    assert!(matches!(
        service.sync().await,
        Err(CodebaseSemanticError::InvalidModelResponse(
            "embedding count does not match the synchronized chunk count"
        ))
    ));
}

#[tokio::test]
async fn cancelled_sync_reuses_completed_batches_on_retry() {
    let dir = tempfile::tempdir().expect("dir");
    std::fs::create_dir(dir.path().join(".git")).expect("git marker");
    for index in 0..140 {
        std::fs::write(
            dir.path().join(format!("file-{index}.rs")),
            format!("pub fn item_{index}() {{}}\n"),
        )
        .expect("source");
    }
    let index = index(&dir).await;
    let source = ash_async_utils::CancellationSource::new();
    let embedding = Arc::new(CancellingBatchEmbedding {
        calls: AtomicUsize::new(0),
        cancellation: Mutex::new(Some(source.clone())),
    });
    let store: Arc<dyn CodebaseVectorStore> = Arc::new(InMemoryCodebaseVectorStore::default());
    let service = CodebaseSemanticService::new(index, model_id(), embedding.clone(), store);

    assert!(matches!(
        service.sync_with_control(&source.token(), None).await,
        Err(CodebaseSemanticError::Cancelled)
    ));
    *embedding.cancellation.lock().unwrap() = None;
    let retried = service.sync().await.expect("retry");

    assert_eq!(retried.indexed_chunk_count, 140);
    assert_eq!(retried.reused_embedding_count, 128);
    assert_eq!(embedding.calls.load(Ordering::Relaxed), 2);
}

#[tokio::test]
async fn transient_embedding_failure_is_retried_and_reported() {
    let dir = dir();
    let index = index(&dir).await;
    let embedding = Arc::new(TransientOnceEmbedding {
        calls: AtomicUsize::new(0),
    });
    let metrics = Arc::new(RecordingMetrics::default());
    let service =
        CodebaseSemanticService::new(index, model_id(), embedding.clone(), memory_store())
            .with_metrics(metrics.clone());

    let synced = service.sync().await.expect("retry succeeds");

    assert_eq!(synced.retry_count, 1);
    assert_eq!(embedding.calls.load(Ordering::Relaxed), 2);
    assert!(matches!(
        metrics.metrics.lock().unwrap().as_slice(),
        [CodebaseSemanticMetric::SyncCompleted { retry_count: 1, .. }]
    ));
}

fn service(
    index: Arc<Codebase>,
    rerank: Option<Arc<dyn RerankInvoker>>,
    store: Arc<dyn CodebaseVectorStore>,
) -> CodebaseSemanticService {
    let embedding: Arc<dyn EmbeddingInvoker> = Arc::new(KeywordEmbedding);
    let service = CodebaseSemanticService::new(index, model_id(), embedding, store);
    match rerank {
        Some(rerank) => service.with_rerank(rerank),
        None => service,
    }
}

fn memory_store() -> Arc<dyn CodebaseVectorStore> {
    Arc::new(InMemoryCodebaseVectorStore::default())
}

fn model_id() -> EmbeddingIndexKey {
    EmbeddingIndexKey::new("keyword-embedding-v1").expect("model id")
}

fn query(text: &str) -> CodebaseSemanticQuery {
    CodebaseSemanticQuery::new(text, NonZeroUsize::new(10).expect("limit")).expect("query")
}

async fn index(dir: &TempDir) -> Arc<Codebase> {
    let index = Arc::new(
        Codebase::open_memory(
            Dir::open_local(dir.path()).expect("root"),
            CodebaseLimits::default(),
        )
        .expect("index"),
    );
    index.rebuild().await.expect("rebuild");
    index
}

fn dir() -> TempDir {
    let dir = tempfile::tempdir().expect("dir");
    std::fs::create_dir(dir.path().join(".git")).expect("git marker");
    std::fs::write(dir.path().join("alpha.rs"), "pub fn alpha_feature() {}\n")
        .expect("alpha source");
    std::fs::write(dir.path().join("beta.rs"), "pub fn beta_feature() {}\n").expect("beta source");
    dir
}

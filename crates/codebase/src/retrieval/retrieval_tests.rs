use std::num::NonZeroUsize;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

use crate::ChunkReference;
use crate::Codebase;
use crate::CodebaseEnhancement;
use crate::CodebaseEnhancementError;
use crate::CodebaseLimits;
use crate::CodebaseOverlayDocument;
use crate::CodebaseSemanticService;
use crate::CodebaseVectorStore;
use crate::EmbeddingIndexKey;
use crate::InMemoryCodebaseVectorStore;
use crate::IndexRootId;
use crate::SymbolIndex;
use crate::SymbolIndexLimits;
use ash_file_access::Dir;
use ash_language::LanguageId;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::EmbeddingResponse;
use ash_semantic_model::EmbeddingVector;
use ash_semantic_model::SemanticModelError;
use tempfile::TempDir;

use crate::CodebaseRetrievalBudget;
use crate::CodebaseRetrievalDegradation;
use crate::CodebaseRetrievalOrigin;
use crate::CodebaseRetrievalQuery;
use crate::CodebaseRetrievalService;

struct QueryEnhancement {
    root_id: IndexRootId,
    published: Vec<ChunkReference>,
    fail_query: AtomicBool,
    reverse_query_order: AtomicBool,
}

struct SemanticEmbedding;

#[async_trait::async_trait]
impl EmbeddingInvoker for SemanticEmbedding {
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
                    if input.contains("semantic_target") || input.contains("meaning query") {
                        EmbeddingVector::new(vec![1.0, 0.0])
                    } else {
                        EmbeddingVector::new(vec![0.0, 1.0])
                    }
                })
                .collect::<Result<Vec<_>, _>>()?,
        )
    }
}

impl QueryEnhancement {
    async fn new(index: &Codebase) -> Self {
        Self {
            root_id: index.root_id().clone(),
            published: index
                .manifest()
                .await
                .expect("manifest")
                .chunks
                .into_iter()
                .map(|chunk| chunk.reference)
                .collect(),
            fail_query: AtomicBool::new(false),
            reverse_query_order: AtomicBool::new(false),
        }
    }
}

#[async_trait::async_trait]
impl CodebaseEnhancement for QueryEnhancement {
    fn root_id(&self) -> &IndexRootId {
        &self.root_id
    }

    async fn query(
        &self,
        _text: &str,
        result_limit: NonZeroUsize,
    ) -> Result<Vec<ChunkReference>, CodebaseEnhancementError> {
        if self.fail_query.load(Ordering::Relaxed) {
            return Err(CodebaseEnhancementError::unavailable());
        }
        let mut references = self.published.clone();
        if self.reverse_query_order.load(Ordering::Relaxed) {
            references.reverse();
        }
        Ok(references.into_iter().take(result_limit.get()).collect())
    }
}

#[tokio::test]
async fn local_retrieval_returns_verified_source_excerpt() {
    let dir = dir("pub fn local_recall_marker() {}\n");
    let index = index(&dir);
    index.rebuild().await.expect("rebuild");
    let service = CodebaseRetrievalService::local(index);

    let result = service
        .retrieve(&query("local_recall_marker"))
        .await
        .expect("retrieve");

    assert_eq!(result.hits.len(), 1);
    assert_eq!(
        result.hits[0].origins,
        [CodebaseRetrievalOrigin::LocalLexical]
    );
    assert!(result.hits[0].content.contains("local_recall_marker"));
    assert!(result.degradations.is_empty());
}

#[tokio::test]
async fn hybrid_retrieval_fuses_and_deduplicates_the_same_excerpt() {
    let dir = dir("pub fn shared_recall_marker() {}\n");
    let index = index(&dir);
    index.rebuild().await.expect("rebuild");
    let enhancement = Arc::new(QueryEnhancement::new(&index).await);
    let service = CodebaseRetrievalService::enhanced(index, enhancement).expect("enhanced");

    let result = service
        .retrieve(&query("shared_recall_marker"))
        .await
        .expect("retrieve");

    assert_eq!(result.hits.len(), 1);
    assert_eq!(
        result.hits[0].origins,
        [
            CodebaseRetrievalOrigin::LocalLexical,
            CodebaseRetrievalOrigin::CloudSemantic,
        ]
    );
    assert!(result.degradations.is_empty());
}

#[tokio::test]
async fn local_semantic_retrieval_adds_dense_candidates_without_cloud() {
    let dir = dir("pub fn semantic_target() {}\n");
    std::fs::write(dir.path().join("other.rs"), "pub fn unrelated_code() {}\n")
        .expect("other source");
    let index = index(&dir);
    index.rebuild().await.expect("rebuild");
    let semantic = semantic_service(Arc::clone(&index));
    semantic.sync().await.expect("semantic sync");
    let service =
        CodebaseRetrievalService::local_semantic(index, semantic).expect("local semantic");

    let result = service
        .retrieve(&query("meaning query"))
        .await
        .expect("retrieve");

    assert_eq!(result.hits.len(), 2);
    assert_eq!(
        result.hits[0].reference.relative_path,
        std::path::Path::new("lib.rs")
    );
    assert_eq!(
        result.hits[0].origins,
        [CodebaseRetrievalOrigin::LocalSemantic]
    );
    assert!(result.degradations.is_empty());
}

#[tokio::test]
async fn hybrid_retrieval_preserves_cloud_provider_ranking() {
    let dir = dir("pub fn first_cloud_candidate() {}\n");
    std::fs::write(
        dir.path().join("second.rs"),
        "pub fn second_cloud_candidate() {}\n",
    )
    .expect("second source");
    let index = index(&dir);
    index.rebuild().await.expect("rebuild");
    let enhancement = Arc::new(QueryEnhancement::new(&index).await);
    enhancement
        .reverse_query_order
        .store(true, Ordering::Relaxed);
    let mut expected_paths = enhancement
        .published
        .iter()
        .map(|reference| reference.relative_path.clone())
        .collect::<Vec<_>>();
    expected_paths.reverse();
    let service = CodebaseRetrievalService::enhanced(index, enhancement).expect("enhanced");

    let result = service
        .retrieve(&query("cloud_only_query_without_lexical_hits"))
        .await
        .expect("retrieve");
    let actual_paths = result
        .hits
        .iter()
        .map(|hit| hit.reference.relative_path.clone())
        .collect::<Vec<_>>();

    assert_eq!(actual_paths, expected_paths);
    assert!(
        result
            .hits
            .iter()
            .all(|hit| hit.origins == [CodebaseRetrievalOrigin::CloudSemantic])
    );
}

#[tokio::test]
async fn cloud_query_failure_falls_back_to_local_results() {
    let dir = dir("pub fn fallback_marker() {}\n");
    let index = index(&dir);
    index.rebuild().await.expect("rebuild");
    let enhancement = Arc::new(QueryEnhancement::new(&index).await);
    enhancement.fail_query.store(true, Ordering::Relaxed);
    let service = CodebaseRetrievalService::enhanced(index, enhancement).expect("enhanced");

    let result = service
        .retrieve(&query("fallback_marker"))
        .await
        .expect("retrieve");

    assert_eq!(result.hits.len(), 1);
    assert_eq!(
        result.degradations,
        [CodebaseRetrievalDegradation::CloudQueryFailed]
    );
}

#[tokio::test]
async fn verification_and_content_budgets_discard_unusable_candidates() {
    let dir = dir("pub fn budget_marker() {}\n");
    let index = index(&dir);
    index.rebuild().await.expect("rebuild");
    let service = CodebaseRetrievalService::local(Arc::clone(&index)).with_budget(
        CodebaseRetrievalBudget::default()
            .with_max_item_bytes(NonZeroUsize::new(1).expect("item budget")),
    );
    let budgeted = service
        .retrieve(&query("budget_marker"))
        .await
        .expect("budgeted retrieve");
    assert!(budgeted.hits.is_empty());
    assert_eq!(
        budgeted.degradations,
        [CodebaseRetrievalDegradation::ContentBudgetExceeded { discarded: 1 }]
    );

    std::fs::write(dir.path().join("lib.rs"), "pub fn changed() {}\n").expect("mutate source");
    let stale = CodebaseRetrievalService::local(index)
        .retrieve(&query("budget_marker"))
        .await
        .expect("stale retrieve");
    assert!(stale.hits.is_empty());
    assert_eq!(
        stale.degradations,
        [CodebaseRetrievalDegradation::CandidateVerificationFailed { discarded: 1 }]
    );
}

#[tokio::test]
async fn dirty_overlay_suppresses_old_disk_content_and_materializes_current_text() {
    let dir = dir("pub fn persisted_secret() {}\n");
    let index = index(&dir);
    index.rebuild().await.expect("rebuild");
    index
        .synchronize_overlay(CodebaseOverlayDocument {
            relative_path: "lib.rs".into(),
            editor_revision: 2,
            language: LanguageId::RUST,
            content: "pub fn unsaved_current() {}\n".into(),
        })
        .await
        .expect("overlay");
    let service = CodebaseRetrievalService::local(index);

    assert!(
        service
            .retrieve(&query("persisted_secret"))
            .await
            .expect("old query")
            .hits
            .is_empty()
    );
    let current = service
        .retrieve(&query("unsaved_current"))
        .await
        .expect("current query");
    assert_eq!(current.hits.len(), 1);
    assert!(current.hits[0].content.contains("unsaved_current"));
}

#[tokio::test]
async fn symbol_retrieval_returns_the_exact_declaration_with_provenance() {
    let dir = dir(
        "const PREFIX: &str = \"outside\";\n\npub fn precise_symbol() {\n    let local = 1;\n}\n",
    );
    let index = index(&dir);
    index.rebuild().await.expect("rebuild");
    let symbols = Arc::new(
        SymbolIndex::open_memory(Arc::clone(&index), SymbolIndexLimits::default())
            .await
            .expect("symbol index"),
    );
    symbols.reconcile().await.expect("symbol reconcile");
    let service = CodebaseRetrievalService::local(index)
        .with_symbol_index(symbols)
        .expect("matching symbol root");

    let result = service
        .retrieve(&query("precise_symbol"))
        .await
        .expect("retrieve");
    let hit = result
        .hits
        .iter()
        .find(|hit| hit.origins.contains(&CodebaseRetrievalOrigin::LocalSymbol))
        .expect("symbol hit");

    assert!(hit.content.starts_with("pub fn precise_symbol"));
    assert!(!hit.content.contains("PREFIX"));
    assert_eq!(hit.reference.span.start_line, 2);
    assert!(result.degradations.is_empty());
}

fn dir(content: &str) -> TempDir {
    let dir = tempfile::tempdir().expect("dir");
    std::fs::create_dir(dir.path().join(".git")).expect("git marker");
    std::fs::write(dir.path().join("lib.rs"), content).expect("source");
    dir
}

fn index(dir: &TempDir) -> Arc<Codebase> {
    Arc::new(
        Codebase::open_memory(
            Dir::open_local(dir.path()).expect("root"),
            CodebaseLimits::default(),
        )
        .expect("index"),
    )
}

fn semantic_service(index: Arc<Codebase>) -> Arc<CodebaseSemanticService> {
    let embedding: Arc<dyn EmbeddingInvoker> = Arc::new(SemanticEmbedding);
    let store: Arc<dyn CodebaseVectorStore> = Arc::new(InMemoryCodebaseVectorStore::default());
    Arc::new(CodebaseSemanticService::new(
        index,
        EmbeddingIndexKey::new("semantic-test-v1").expect("model id"),
        embedding,
        store,
    ))
}

fn query(text: &str) -> CodebaseRetrievalQuery {
    CodebaseRetrievalQuery::new(text, NonZeroUsize::new(10).expect("result limit")).expect("query")
}

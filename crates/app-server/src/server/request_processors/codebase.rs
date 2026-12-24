use super::RpcError;
use super::codebase_runtime::CodebaseRuntime;
use super::codebase_runtime::CodebaseRuntimeError;
use super::codebase_runtime::CodebaseRuntimeState;
use super::decode;
use super::result;
use super::semantic_index_job::SemanticIndexJobState;
use ash_app_server_protocol::protocol::codebase::CodebaseChunkSpanDto;
use ash_app_server_protocol::protocol::codebase::CodebaseEmbeddingStateDto;
use ash_app_server_protocol::protocol::codebase::CodebaseEmbeddingStatusDto;
use ash_app_server_protocol::protocol::codebase::CodebaseSearchHitDto;
use ash_app_server_protocol::protocol::codebase::CodebaseSearchParams;
use ash_app_server_protocol::protocol::codebase::CodebaseSearchResult;
use ash_app_server_protocol::protocol::codebase::CodebaseStateDto;
use ash_app_server_protocol::protocol::codebase::CodebaseStatusResult;
use ash_app_server_protocol::protocol::common::EmptyParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_codebase::CodebaseError;
use ash_codebase::CodebaseQuery;
use ash_codebase::CodebaseSnapshot;
use ash_codebase::SearchHit;
use serde_json::Value;
use std::num::NonZeroUsize;

const MAX_PROTOCOL_RESULTS: usize = 100;

/// Coordinates the existing owners needed by the codebase adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait CodebaseRequestProcessorContext: Send + Sync {
    fn codebase_semantic_job(
        &self,
    ) -> Option<std::sync::Arc<super::semantic_index_job::SemanticIndexJobController>>;
    fn codebase_service(
        &self,
    ) -> Result<std::sync::Arc<super::codebase_runtime::CodebaseRuntime>, super::RpcError>;
    fn symbol_index_service(
        &self,
    ) -> Result<std::sync::Arc<super::symbol_index_runtime::SymbolIndexRuntime>, super::RpcError>;
}

pub(super) struct CodebaseRequestProcessor<'ctx, C: CodebaseRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    config: &'ctx Option<super::Arc<super::ConfigStore>>,
}

impl<'ctx, C: CodebaseRequestProcessorContext + ?Sized> CodebaseRequestProcessor<'ctx, C> {
    pub(super) fn new(
        context: &'ctx C,
        config: &'ctx Option<super::Arc<super::ConfigStore>>,
    ) -> Self {
        Self { context, config }
    }
}

impl<'ctx, C: CodebaseRequestProcessorContext + ?Sized> CodebaseRequestProcessor<'ctx, C> {
    pub(super) fn codebase_status(&self, params: &Value) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let runtime = self.context.codebase_service()?;
        result(&self.project_codebase_status(&runtime))
    }

    pub(super) async fn codebase_search(&self, params: &Value) -> Result<Value, RpcError> {
        let params: CodebaseSearchParams = decode(params)?;
        let result_limit = NonZeroUsize::new(params.max_results)
            .filter(|value| value.get() <= MAX_PROTOCOL_RESULTS)
            .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let query = CodebaseQuery::new(params.query).with_result_limit(result_limit);
        let runtime = self.context.codebase_service()?;
        let hits = runtime
            .search(&query)
            .await
            .map_err(codebase_runtime_error)?
            .into_iter()
            .map(project_hit)
            .collect();
        result(&CodebaseSearchResult {
            status: self.project_codebase_status(&runtime),
            hits,
        })
    }

    pub(super) async fn codebase_rebuild(&self, params: &Value) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let runtime = self.context.codebase_service()?;
        runtime.rebuild().await.map_err(codebase_error)?;
        if let Err(error) = runtime.index().handoff_matching_overlays().await {
            log::warn!("codebase overlay handoff failed after explicit rebuild: {error}");
        }
        if let Ok(symbol_index) = self.context.symbol_index_service()
            && let Err(error) = symbol_index.reconcile().await
        {
            log::warn!("symbol-index reconcile failed after explicit codebase rebuild: {error}");
        }
        if let Ok(symbol_index) = self.context.symbol_index_service()
            && let Err(error) = symbol_index.reconcile_overlay()
        {
            log::warn!(
                "symbol-index overlay reconcile failed after explicit codebase rebuild: {error}"
            );
        }
        if let Some(job) = self.context.codebase_semantic_job() {
            job.schedule().await;
        }
        result(&self.project_codebase_status(&runtime))
    }

    pub(super) fn project_codebase_status(
        &self,
        runtime: &CodebaseRuntime,
    ) -> CodebaseStatusResult {
        let (source_state, snapshot) = match runtime.state() {
            CodebaseRuntimeState::Empty => (CodebaseStateDto::Empty, None),
            CodebaseRuntimeState::Indexing { last_ready } => {
                (CodebaseStateDto::Indexing, last_ready)
            }
            CodebaseRuntimeState::Ready(snapshot) => (CodebaseStateDto::Ready, Some(snapshot)),
            CodebaseRuntimeState::Stale(snapshot) => (CodebaseStateDto::Stale, Some(snapshot)),
            CodebaseRuntimeState::Failed => (CodebaseStateDto::Failed, None),
        };
        let generation = snapshot.as_ref().map_or(0, |snapshot| snapshot.generation);
        project_snapshot(
            runtime,
            source_state,
            snapshot.as_ref(),
            self.codebase_embedding_status(generation),
        )
    }

    fn codebase_embedding_status(&self, source_generation: u64) -> CodebaseEmbeddingStatusDto {
        let Some(job) = self.context.codebase_semantic_job() else {
            let configured = self
                .config
                .as_ref()
                .is_some_and(|config| config.committed_snapshot().values.codebase.models.is_some());
            return if configured {
                CodebaseEmbeddingStatusDto::Unavailable
            } else {
                CodebaseEmbeddingStatusDto::Disabled
            };
        };
        let snapshot = job.snapshot();
        let state = match snapshot.state {
            SemanticIndexJobState::Idle => CodebaseEmbeddingStateDto::Idle,
            SemanticIndexJobState::Syncing => CodebaseEmbeddingStateDto::Indexing,
            // Source publication can precede the watcher's next semantic job. Never label
            // vectors for an older source generation as current during that interval.
            SemanticIndexJobState::Ready => {
                if snapshot.published_generation == Some(source_generation) {
                    CodebaseEmbeddingStateDto::Ready
                } else {
                    CodebaseEmbeddingStateDto::Stale
                }
            }
            SemanticIndexJobState::Stale => CodebaseEmbeddingStateDto::Stale,
            SemanticIndexJobState::Cancelled => CodebaseEmbeddingStateDto::Cancelled,
            SemanticIndexJobState::Failed => CodebaseEmbeddingStateDto::Failed,
        };
        CodebaseEmbeddingStatusDto::Active {
            state,
            target_generation: snapshot.target_generation,
            published_generation: snapshot.published_generation,
            total_chunk_count: snapshot.total_chunk_count,
            processed_chunk_count: snapshot.processed_chunk_count,
            reused_embedding_count: snapshot.reused_embedding_count,
            embedded_chunk_count: snapshot.embedded_chunk_count,
            last_error_code: snapshot.last_error_code.map(str::to_owned),
        }
    }
}

fn project_snapshot(
    runtime: &CodebaseRuntime,
    source_state: CodebaseStateDto,
    snapshot: Option<&CodebaseSnapshot>,
    embedding: CodebaseEmbeddingStatusDto,
) -> CodebaseStatusResult {
    CodebaseStatusResult {
        source_state,
        embedding,
        root_id: runtime.root().id().as_str().to_owned(),
        generation: snapshot.map_or(0, |snapshot| snapshot.generation),
        indexed_file_count: snapshot.map_or(0, |snapshot| snapshot.indexed_file_count),
        indexed_chunk_count: snapshot.map_or(0, |snapshot| snapshot.indexed_chunk_count),
        indexed_source_bytes: snapshot.map_or(0, |snapshot| snapshot.indexed_source_bytes),
        skipped_file_count: snapshot.map_or(0, |snapshot| snapshot.skipped_file_count),
        truncated_file_count: snapshot.map_or(0, |snapshot| snapshot.truncated_file_count),
        file_limit_hit: snapshot.is_some_and(|snapshot| snapshot.file_limit_hit),
        source_bytes_limit_hit: snapshot.is_some_and(|snapshot| snapshot.source_bytes_limit_hit),
    }
}

fn project_hit(hit: SearchHit) -> CodebaseSearchHitDto {
    CodebaseSearchHitDto {
        path: hit.reference.relative_path,
        language: hit.language.as_str().to_owned(),
        source_revision: hit.reference.source_revision.as_str().to_owned(),
        chunk_key: hit.reference.key.as_str().to_owned(),
        content_hash: hit.reference.content_hash.as_str().to_owned(),
        span: CodebaseChunkSpanDto {
            start_byte: hit.reference.span.start_byte,
            end_byte: hit.reference.span.end_byte,
            start_line: hit.reference.span.start_line,
            end_line_exclusive: hit.reference.span.end_line_exclusive,
        },
        content: hit.content,
        score: hit.score,
    }
}

fn codebase_runtime_error(error: CodebaseRuntimeError) -> RpcError {
    match error {
        CodebaseRuntimeError::NotReady => {
            RpcError::new(-32091, AppServerErrorName::CodebaseNotReady)
        }
        CodebaseRuntimeError::Index(error) => codebase_error(error),
        CodebaseRuntimeError::Retrieval(error) => match error {
            ash_codebase::CodebaseRetrievalError::LocalIndex(error) => codebase_error(error),
            _ => RpcError::new(-32096, AppServerErrorName::CodebaseRetrievalOperationFailed),
        },
    }
}

fn codebase_error(error: CodebaseError) -> RpcError {
    match error {
        CodebaseError::InvalidQuery(_) => RpcError::new(-32602, AppServerErrorName::InvalidParams),
        _ => RpcError::new(-32092, AppServerErrorName::CodebaseOperationFailed),
    }
}

#[cfg(test)]
#[path = "../codebase_operations_tests.rs"]
mod tests;

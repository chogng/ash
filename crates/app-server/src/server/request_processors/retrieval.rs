use std::num::NonZeroUsize;

use ash_app_server_protocol::protocol::codebase::CodebaseChunkSpanDto;
use ash_app_server_protocol::protocol::codebase::CodebaseRetrievalDegradationDto;
use ash_app_server_protocol::protocol::codebase::CodebaseRetrievalHitDto;
use ash_app_server_protocol::protocol::codebase::CodebaseRetrievalParams;
use ash_app_server_protocol::protocol::codebase::CodebaseRetrievalResult;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_cloud_codebase::CodebaseDeploymentMode;
use ash_codebase::CodebaseRetrievalDegradation;
use ash_codebase::CodebaseRetrievalError;
use ash_codebase::CodebaseRetrievalHit;
use ash_codebase::CodebaseRetrievalQuery;
use serde_json::Value;

use super::RpcError;
use super::codebase_runtime::CodebaseRuntimeError;
use super::decode;
use super::result;

const MAX_PROTOCOL_RESULTS: usize = 100;

/// Coordinates the existing owners needed by the retrieval adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait CodebaseRetrievalRequestProcessorContext: Send + Sync {
    fn cloud_codebase_service(
        &self,
    ) -> Result<std::sync::Arc<ash_cloud_codebase::CloudCodebaseController>, super::RpcError>;
    fn codebase_semantic_service(
        &self,
    ) -> Option<std::sync::Arc<ash_codebase::CodebaseSemanticService>>;
    fn codebase_service(
        &self,
    ) -> Result<std::sync::Arc<super::codebase_runtime::CodebaseRuntime>, super::RpcError>;
    fn project_codebase_status(
        &self,
        runtime: &super::codebase_runtime::CodebaseRuntime,
    ) -> ash_app_server_protocol::protocol::codebase::CodebaseStatusResult;
    fn symbol_index_service(
        &self,
    ) -> Result<std::sync::Arc<super::symbol_index_runtime::SymbolIndexRuntime>, super::RpcError>;
}

pub(super) struct CodebaseRetrievalRequestProcessor<
    'ctx,
    C: CodebaseRetrievalRequestProcessorContext + ?Sized,
> {
    context: &'ctx C,
}

impl<'ctx, C: CodebaseRetrievalRequestProcessorContext + ?Sized>
    CodebaseRetrievalRequestProcessor<'ctx, C>
{
    pub(super) fn new(context: &'ctx C) -> Self {
        Self { context }
    }
}

impl<'ctx, C: CodebaseRetrievalRequestProcessorContext + ?Sized>
    CodebaseRetrievalRequestProcessor<'ctx, C>
{
    pub(super) async fn code_retrieve(&self, params: &Value) -> Result<Value, RpcError> {
        let params: CodebaseRetrievalParams = decode(params)?;
        let result_limit = NonZeroUsize::new(params.max_results)
            .filter(|value| value.get() <= MAX_PROTOCOL_RESULTS)
            .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let query = CodebaseRetrievalQuery::new(params.query, result_limit)
            .map_err(codebase_retrieval_error)?;
        let runtime = self.context.codebase_service()?;
        runtime
            .ensure_searchable()
            .map_err(codebase_runtime_error)?;
        let retrieval = runtime.retrieval();
        let semantic = self.context.codebase_semantic_service();
        let cloud = match self.context.cloud_codebase_service() {
            Ok(cloud) if !matches!(cloud.status().await,Ok(status) if status.deployment_mode == CodebaseDeploymentMode::LocalOnly) => {
                Some(cloud)
            }
            _ => None,
        };
        let service = match (semantic, cloud) {
            (_, Some(cloud)) => retrieval
                .with_enhancement(cloud)
                .map_err(codebase_retrieval_error)?,
            (Some(semantic), None) => retrieval
                .with_semantic(semantic)
                .map_err(codebase_retrieval_error)?,
            (None, None) => retrieval,
        };
        let service = match self.context.symbol_index_service() {
            Ok(symbol_index) => service
                .with_symbol_index(symbol_index.index())
                .map_err(codebase_retrieval_error)?,
            Err(_) => service,
        };
        let retrieval = service
            .retrieve(&query)
            .await
            .map_err(codebase_retrieval_error)?;
        result(&CodebaseRetrievalResult {
            status: self.context.project_codebase_status(&runtime),
            hits: retrieval.hits.into_iter().map(project_hit).collect(),
            degradations: retrieval
                .degradations
                .into_iter()
                .map(project_degradation)
                .collect(),
        })
    }
}

fn project_hit(hit: CodebaseRetrievalHit) -> CodebaseRetrievalHitDto {
    CodebaseRetrievalHitDto {
        path: hit.reference.relative_path,
        language: hit.language.as_str().to_owned(),
        source_revision: hit.reference.source_revision.as_str().to_owned(),
        content_hash: hit.reference.content_hash.as_str().to_owned(),
        span: CodebaseChunkSpanDto {
            start_byte: hit.reference.span.start_byte,
            end_byte: hit.reference.span.end_byte,
            start_line: hit.reference.span.start_line,
            end_line_exclusive: hit.reference.span.end_line_exclusive,
        },
        content: hit.content,
        rrf_score: hit.rrf_score,
    }
}

fn project_degradation(
    degradation: CodebaseRetrievalDegradation,
) -> CodebaseRetrievalDegradationDto {
    match degradation {
        CodebaseRetrievalDegradation::LocalSymbolQueryFailed => {
            CodebaseRetrievalDegradationDto::CodebaseIncomplete
        }
        CodebaseRetrievalDegradation::LocalSemanticQueryFailed => {
            CodebaseRetrievalDegradationDto::CodebaseIncomplete
        }
        CodebaseRetrievalDegradation::CloudQueryFailed => {
            CodebaseRetrievalDegradationDto::CloudCodebaseUnavailable
        }
        CodebaseRetrievalDegradation::CandidateVerificationFailed { discarded } => {
            CodebaseRetrievalDegradationDto::CandidateVerificationFailed { discarded }
        }
        CodebaseRetrievalDegradation::ContentBudgetExceeded { discarded } => {
            CodebaseRetrievalDegradationDto::ContentBudgetExceeded { discarded }
        }
    }
}

fn codebase_runtime_error(error: CodebaseRuntimeError) -> RpcError {
    match error {
        CodebaseRuntimeError::NotReady => {
            RpcError::new(-32091, AppServerErrorName::CodebaseNotReady)
        }
        CodebaseRuntimeError::Index(_) | CodebaseRuntimeError::Retrieval(_) => {
            RpcError::new(-32096, AppServerErrorName::CodebaseRetrievalOperationFailed)
        }
    }
}

fn codebase_retrieval_error(error: CodebaseRetrievalError) -> RpcError {
    match error {
        CodebaseRetrievalError::InvalidQuery(_) => {
            RpcError::new(-32602, AppServerErrorName::InvalidParams)
        }
        CodebaseRetrievalError::Permission(_)
        | CodebaseRetrievalError::RootMismatch
        | CodebaseRetrievalError::LocalIndex(_)
        | CodebaseRetrievalError::Grep(_)
        | CodebaseRetrievalError::Cancelled(_) => {
            RpcError::new(-32096, AppServerErrorName::CodebaseRetrievalOperationFailed)
        }
    }
}

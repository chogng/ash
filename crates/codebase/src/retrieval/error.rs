use ash_search_contract as search;
use thiserror::Error;

/// Failure to validate or execute the required local side of code retrieval.
#[derive(Debug, Error)]
pub enum CodebaseRetrievalError {
    #[error("code retrieval permission denied: {0}")]
    Permission(String),
    #[error("codebase-retrieval query is invalid: {0}")]
    InvalidQuery(&'static str),
    #[error("code retrieval sources belong to different directory roots")]
    RootMismatch,
    #[error("local codebase retrieval failed: {0}")]
    LocalIndex(#[from] crate::CodebaseError),
    #[error("codebase text search failed: {0}")]
    Grep(search::Error),
    #[error("code retrieval was cancelled: {0}")]
    Cancelled(String),
}

//! Directory-scoped content search independent of index ownership and process execution.

use ash_async_utils::CancellationToken;
use ash_file_access::Dir;
use std::fmt;
use std::path::Component;
use std::path::PathBuf;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Pattern {
    Literal,
    Regex,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CaseSensitivity {
    Smart,
    Sensitive,
    Insensitive,
}

/// How to execute a text query. Explicit files and editor documents always use current text.
/// With indexing disabled, all modes scan the disk.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TextSearchMode {
    /// Read from disk without attaching an index.
    Current,
    /// Use the index if ready, otherwise scan while it is being prepared.
    PreferIndexed,
    /// Wait for the enabled index to become ready before searching.
    WaitForIndex,
}

/// The actual source of the results, independent of the requested mode.
/// Indexed queries include observed writes but may lag external filesystem changes.
/// Current queries read eligible files without opening an index session.
/// For tgrep directory queries, indexed includes filter the ordinary, non-hidden corpus;
/// current includes may explicitly admit ignored files. This also holds before index readiness.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Freshness {
    Indexed,
    Current,
}

/// Search intent within an already-authorized directory. Paths are directory-relative;
/// include/exclude patterns use glob syntax and never accept engine command-line arguments.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Query {
    pub query: String,
    pub pattern: Pattern,
    pub case_sensitivity: CaseSensitivity,
    pub scope: PathBuf,
    pub include_patterns: Vec<String>,
    pub exclude_patterns: Vec<String>,
    pub max_results: usize,
    pub mode: TextSearchMode,
}

impl Query {
    /// Check shared query limits and directory-relative filters before engine-specific parsing.
    pub fn validate(&self) -> Result<(), Error> {
        if self.query.is_empty()
            || self.query.len() > 16384
            || self.query.contains('\0')
            || self.max_results == 0
            || self.max_results > 5000
            || self.include_patterns.len() > 64
            || self.exclude_patterns.len() > 64
            || !self
                .scope
                .components()
                .all(|c| matches!(c, Component::Normal(_)))
        {
            return Err(Error::InvalidInput("invalid grep query or scope".into()));
        }
        for pattern in self.include_patterns.iter().chain(&self.exclude_patterns) {
            let p = pattern.replace('\\', "/");
            if p.is_empty()
                || p.len() > 1024
                || p.contains('\0')
                || p.starts_with(['!', '/'])
                || p.split('/').any(|c| c == "..")
                || p.get(1..3).is_some_and(|p| p.starts_with(":/"))
            {
                return Err(Error::InvalidInput("invalid grep glob".into()));
            }
        }
        Ok(())
    }
}

/// UTF-8 byte offsets into the complete matching line, before consumer formatting.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MatchRange {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Match {
    pub path: PathBuf,
    pub line_number: usize,
    pub content: String,
    pub ranges: Vec<MatchRange>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SearchResult {
    pub matches: Vec<Match>,
    pub limit_hit: bool,
    pub freshness: Freshness,
    pub index_stats: Option<IndexStats>,
}

/// Indexed file-selection diagnostics, including acknowledged writes and excluding later content batches.
/// Scans have no index statistics. The query plan is an engine diagnostic, not a stable grammar.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IndexStats {
    pub query_plan: String,
    /// Candidates selected by the trigram plan, before scope and file filters.
    pub raw_candidates: usize,
    /// Candidates remaining after scope, visibility and file filters.
    pub candidates: usize,
    pub total_files: usize,
}

/// Receives an ordered prefix of completed rows. Once a batch is accepted
/// those rows are omitted from the final result, which holds only the tail.
pub type SearchProgress = Box<dyn FnMut(Vec<Match>) -> Result<(), Error> + Send>;

/// Consumer-facing search capability. Implementations own engine execution and honor
/// scope, limits, cancellation and freshness; callers own authorization and presentation.
pub trait Search: Send + Sync {
    fn search(
        &self,
        dir: &Dir,
        query: &Query,
        cancellation: &CancellationToken,
    ) -> Result<SearchResult, Error>;

    /// Engines without a stable prefix return all their rows at completion.
    fn search_stream(
        &self,
        dir: &Dir,
        query: &Query,
        cancellation: &CancellationToken,
        _progress: SearchProgress,
    ) -> Result<SearchResult, Error> {
        self.search(dir, query, cancellation)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Error {
    InvalidInput(String),
    Cancelled(String),
    Failed(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(message) | Self::Cancelled(message) | Self::Failed(message) => {
                f.write_str(message)
            }
        }
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Self::Failed(error.to_string())
    }
}

#[cfg(test)]
#[path = "contract_tests.rs"]
mod tests;

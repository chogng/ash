use crate::Error;
use crate::Freshness;
use crate::FuzzyFileMatches;
use crate::GlobQuery;
use crate::GlobResult;
use crate::PathFilters;
use crate::Service;
use ash_async_utils::CancellationToken;
use ash_file_access::Dir;

/// A one-shot filename query. The limit applies after filtering and ranking.
pub struct FuzzyQuery {
    pub query: String,
    pub filters: PathFilters,
    pub max_results: usize,
}

impl Service {
    /// Ranks paths within the caller's directory authorization. The catalog only
    /// returns a bounded ranking, so applying filters after that would lose hits.
    pub fn fuzzy(
        &self,
        dir: &Dir,
        query: &FuzzyQuery,
        cancellation: &CancellationToken,
    ) -> Result<FuzzyFileMatches, Error> {
        if query.filters.include_patterns.is_empty()
            && query.filters.exclude_patterns.is_empty()
            && let Some(found) =
                self.indexed_fuzzy(dir, &query.query, query.max_results, cancellation)?
        {
            return Ok(found);
        }
        let found = ash_file_search::Service
            .fuzzy_filtered(
                dir.canonical_path().to_path_buf(),
                &query.query,
                query.max_results,
                &query.filters,
                cancellation,
            )
            .map_err(path_error)?;
        Ok(FuzzyFileMatches {
            matches: found.matches,
            total_match_count: found.total_match_count,
            scanned_file_count: found.scanned_file_count,
            freshness: Freshness::Current,
        })
    }

    /// Uses the same registration as fuzzy and content queries. No partial
    /// indexed results are merged into the live ripgrep walk.
    pub fn glob_snapshot(
        &self,
        dir: &Dir,
        query: &GlobQuery,
        cancellation: &CancellationToken,
    ) -> Result<GlobResult, Error> {
        let scope = ash_file_search::checked_scope(dir, query, cancellation).map_err(path_error)?;
        let relative = scope
            .strip_prefix(dir.canonical_path())
            .map_err(|error| Error::InvalidInput(error.to_string()))?;
        let normalized;
        let indexed = if relative.as_os_str() == query.scope.as_os_str() {
            query
        } else {
            normalized = GlobQuery {
                scope: relative.to_owned(),
                ..query.clone()
            };
            &normalized
        };
        if let Some(found) = self.indexed_glob(dir, indexed, cancellation)? {
            return Ok(found);
        }
        self.glob(dir, query, cancellation)
    }
}

pub(crate) fn path_error(error: ash_file_search::Error) -> Error {
    match error {
        ash_file_search::Error::InvalidInput(message) => Error::InvalidInput(message),
        ash_file_search::Error::Cancelled(reason) => Error::Cancelled(reason),
        ash_file_search::Error::Failed(message) => Error::Failed(message),
    }
}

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

    /// Enumerates current paths in modification order without opening an index.
    pub fn glob(
        &self,
        dir: &Dir,
        query: &GlobQuery,
        cancellation: &CancellationToken,
    ) -> Result<GlobResult, Error> {
        ash_file_search::Service
            .glob(dir, query, cancellation)
            .map_err(path_error)
    }
}

fn path_error(error: ash_file_search::Error) -> Error {
    match error {
        ash_file_search::Error::InvalidInput(message) => Error::InvalidInput(message),
        ash_file_search::Error::Cancelled(reason) => Error::Cancelled(reason),
        ash_file_search::Error::Failed(message) => Error::Failed(message),
    }
}

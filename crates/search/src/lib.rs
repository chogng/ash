//! Shared, directory-scoped text and path search for tools and editor clients.
//! Engines and index processes stay behind the same structured query contract.

mod contract;
mod files;
mod index_store;
mod jobs;
mod maintenance;
mod ripgrep;
mod service;
mod types;

pub use ash_file_search::GlobQuery;
pub use ash_file_search::GlobResult;
pub use ash_file_search::PathFilters;
pub use ash_file_search::PathMatch;
pub use contract::CaseSensitivity;
pub use contract::Error;
pub use contract::Freshness;
pub use contract::IndexStats;
pub use contract::Match;
pub use contract::MatchRange;
pub use contract::Pattern;
pub use contract::Query;
pub use contract::Search;
pub use contract::SearchProgress;
pub use contract::SearchResult;
pub use contract::TextSearchMode;
pub use files::FuzzyQuery;
pub use index_store::ClearOutcome;
pub use index_store::IndexStore;
pub use jobs::Jobs;
pub use maintenance::Maintenance;
pub use service::Service;
pub use tgrep::FileSummaries;
pub use tgrep::FileSummary;
pub use tgrep::SummaryMode;
pub use types::Backend;
pub use types::DocumentContent;
pub use types::FuzzyFileMatches;
pub use types::IndexStatus;
pub use types::JobError;
pub use types::Owner;
pub use types::Page;

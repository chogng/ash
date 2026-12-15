//! Shared, directory-scoped text and path search for Codebase, tools, and editor clients.
//! Engines and index processes stay behind the same structured query contract.

mod files;
mod jobs;
mod maintenance;
mod ordered_scan;
mod ripgrep;
mod service;
mod types;

pub use ash_file_search::GlobQuery;
pub use ash_file_search::GlobResult;
pub use ash_file_search::PathFilters;
pub use ash_file_search::PathMatch;
pub use ash_search_contract::CaseSensitivity;
pub use ash_search_contract::Error;
pub use ash_search_contract::Freshness;
pub use ash_search_contract::IndexStats;
pub use ash_search_contract::Match;
pub use ash_search_contract::MatchRange;
pub use ash_search_contract::Pattern;
pub use ash_search_contract::Query;
pub use ash_search_contract::Search;
pub use ash_search_contract::SearchResult;
pub use ash_search_contract::TextSearchMode;
pub use files::FuzzyQuery;
pub use jobs::Jobs;
pub use maintenance::Maintenance;
pub use service::Service;
pub use types::Backend;
pub use types::DocumentContent;
pub use types::FuzzyFileMatches;
pub use types::IndexStatus;
pub use types::JobError;
pub use types::Owner;
pub use types::Page;

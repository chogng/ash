//! Shared, directory-scoped content search for Codebase, tools, and editor clients.
//! Engines and index processes stay behind the same structured query contract.

mod jobs;
mod ordered_scan;
mod ripgrep;
mod service;
mod types;

pub use ash_grep_contract::CaseSensitivity;
pub use ash_grep_contract::Error;
pub use ash_grep_contract::Freshness;
pub use ash_grep_contract::IndexStats;
pub use ash_grep_contract::Match;
pub use ash_grep_contract::MatchRange;
pub use ash_grep_contract::Pattern;
pub use ash_grep_contract::Query;
pub use ash_grep_contract::Search;
pub use ash_grep_contract::SearchResult;
pub use jobs::Jobs;
pub use service::Service;
pub use types::Backend;
pub use types::DocumentContent;
pub use types::FuzzyFileMatch;
pub use types::FuzzyFileMatches;
pub use types::IndexStatus;
pub use types::JobError;
pub use types::Owner;
pub use types::Page;

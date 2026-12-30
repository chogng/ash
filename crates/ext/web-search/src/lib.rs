//! Capability-bearing Web Search tool extension with an injectable provider backend.

mod backend;
mod extension;
mod grounding;
pub mod read;
pub mod search;
mod tool;
pub mod verification;

pub use ash_web_search::WebSearchBackend;
pub use ash_web_search::WebSearchError;
pub use ash_web_search::WebSearchQuery;
pub use ash_web_search::WebSearchRequest;
pub use ash_web_search::WebSearchResponse;
pub use ash_web_search::WebSearchResponseLength;
pub use ash_web_search::WebSearchResult;
pub use backend::JsonWebSearchBackend;
pub use extension::backend_authority;
pub use extension::install;
pub use grounding::take_grounded_answer;
pub use tool::TurnWebSearch;
pub use tool::WEB_SEARCH_TOOL_NAME;
pub use tool::turn_web_search_tool;
pub use tool::web_search_definition;

#[cfg(test)]
#[path = "web_search_tests.rs"]
mod tests;

#[deny(dead_code)]
mod tool_descriptions {
    include!(concat!(env!("OUT_DIR"), "/tool_descriptions.rs"));
}

//! Shared search contracts for model connections, the turn runtime and the web search tool.

mod model;

use ash_async_utils::CancellationToken;
use std::sync::Arc;

pub use model::WebSearchError;
pub use model::WebSearchQuery;
pub use model::WebSearchRequest;
pub use model::WebSearchResponse;
pub use model::WebSearchResponseLength;
pub use model::WebSearchResult;

/// A provider can require the intact answer and search suggestions to be shown together.
/// This payload deliberately has no serialization into model history or debug traces.
pub struct GroundedAnswer {
    pub text: String,
    pub sources: Vec<GroundingSource>,
    pub suggestions_html: String,
}

pub struct GroundingSource {
    pub title: String,
    pub url: String,
}

pub enum WebSearchOutput {
    Sources(WebSearchResponse),
    DisplayOnly(GroundedAnswer),
}

/// Executes one validated Web Search request against a host-selected external service.
///
/// Implementations must use only their configured endpoint and credential binding, observe
/// cancellation, bound response bodies in their transport, and return no hidden side effects.
#[async_trait::async_trait]
pub trait WebSearchBackend: Send + Sync {
    fn service_name(&self) -> &str;
    fn network_scopes(&self) -> Vec<String>;
    fn credential_reference(&self) -> Option<String>;
    /// Only interactive windows can receive a transient grounded answer.
    fn requires_display(&self) -> bool {
        false
    }
    async fn search(
        &self,
        request: &WebSearchRequest,
        cancellation: &CancellationToken,
    ) -> Result<WebSearchResponse, WebSearchError>;

    /// The normal source API remains available to embedded backends. A display-only
    /// provider must never fall back to extracting snippets for an agent.
    async fn search_for_tool(
        &self,
        request: &WebSearchRequest,
        cancellation: &CancellationToken,
    ) -> Result<WebSearchOutput, WebSearchError> {
        self.search(request, cancellation)
            .await
            .map(WebSearchOutput::Sources)
    }
}

/// How the frozen model connection can answer a web search.
#[derive(Clone, Default)]
pub enum ModelWebSearch {
    #[default]
    Unavailable,
    /// The provider runs its server tool inside inference and returns citations.
    Hosted,
    /// Ash calls the provider's search endpoint through the reviewed web_search function.
    Backend(Arc<dyn WebSearchBackend>),
}

impl ModelWebSearch {
    /// Select one eligible service before inference. Never replay a failed query elsewhere.
    pub fn for_turn(self, has_window: bool, fallback: Option<&Arc<dyn WebSearchBackend>>) -> Self {
        let eligible =
            |backend: &Arc<dyn WebSearchBackend>| has_window || !backend.requires_display();
        match self {
            Self::Hosted => Self::Hosted,
            Self::Backend(backend) if eligible(&backend) => Self::Backend(backend),
            _ => fallback
                .filter(|backend| eligible(backend))
                .cloned()
                .map_or(Self::Unavailable, Self::Backend),
        }
    }
}

#[cfg(test)]
#[path = "web_search_tests.rs"]
mod tests;

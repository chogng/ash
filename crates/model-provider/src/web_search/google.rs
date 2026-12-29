//! Gemini grounding is a complete user response, not a source feed for an agent.

use std::sync::Arc;

use ash_async_utils::CancellationToken;
use ash_client::{OperationClient, ResolvedApiTarget};
use ash_http_client::HttpHeader;
use ash_protocol::ModelConnectionId;
use ash_web_search::{
    GroundedAnswer, GroundingSource, ModelWebSearch, WebSearchBackend, WebSearchError,
    WebSearchOutput, WebSearchRequest, WebSearchResponse, WebSearchResponseLength,
};
use serde_json::{Value, json};
use url::Url;

const HOST: &str = "generativelanguage.googleapis.com";
const BASE: &str = "https://generativelanguage.googleapis.com/v1beta";

struct GoogleSearch {
    client: Arc<dyn OperationClient>,
    target: ResolvedApiTarget,
    model: String,
    credential: String,
}

pub(crate) fn for_model(
    connection: &ModelConnectionId,
    model: &str,
    target: &ResolvedApiTarget,
    client: &Arc<dyn OperationClient>,
) -> ModelWebSearch {
    if target.base_url() != format!("{BASE}/openai")
        || !matches!(
            model,
            "gemini-3.8-flash" | "gemini-3.7-flash" | "gemini-3.6-flash" | "gemini-3.1-pro-preview"
        )
        || !super::is_bound_model_target(connection, target)
    {
        return ModelWebSearch::Unavailable;
    }
    // Google accepts the same API key on its native and OpenAI-compatible protocols.
    // Bind a generation target on the identical origin, never the token-count target.
    let Some(key) = target
        .headers()
        .iter()
        .find(|h| h.name().eq_ignore_ascii_case("authorization"))
        .and_then(|h| h.value().strip_prefix("Bearer "))
        .filter(|s| !s.is_empty())
    else {
        return ModelWebSearch::Unavailable;
    };
    ModelWebSearch::Backend(Arc::new(GoogleSearch {
        client: Arc::clone(client),
        target: ResolvedApiTarget::new(
            BASE,
            vec![HttpHeader::new("x-goog-api-key", key)],
            target.binding().clone(),
        ),
        model: model.to_owned(),
        credential: crate::provider_api_key_secret_key(connection)
            .as_str()
            .to_owned(),
    }))
}

#[async_trait::async_trait]
impl WebSearchBackend for GoogleSearch {
    fn service_name(&self) -> &str {
        "Google Search with Gemini"
    }
    fn network_scopes(&self) -> Vec<String> {
        vec![HOST.into()]
    }
    fn credential_reference(&self) -> Option<String> {
        Some(self.credential.clone())
    }
    fn requires_display(&self) -> bool {
        true
    }

    async fn search(
        &self,
        _: &WebSearchRequest,
        _: &CancellationToken,
    ) -> Result<WebSearchResponse, WebSearchError> {
        Err(WebSearchError::Unavailable(
            "Google Search requires an interactive result view".into(),
        ))
    }

    async fn search_for_tool(
        &self,
        request: &WebSearchRequest,
        cancellation: &CancellationToken,
    ) -> Result<WebSearchOutput, WebSearchError> {
        request.validate()?;
        // Grounding uses opaque redirect URLs and cannot enforce a result domain or
        // publication date. Do not silently widen the submitted search.
        if request
            .search_query
            .iter()
            .any(|q| !q.domains.is_empty() || q.recency_days.is_some())
        {
            return Err(WebSearchError::InvalidRequest(
                "Google grounding does not support strict domain or recency filters".into(),
            ));
        }
        let cancelled = |_| WebSearchError::Unavailable("search cancelled".into());
        cancellation.check().map_err(cancelled)?;
        let parts: Vec<_> = request
            .search_query
            .iter()
            .map(|query| json!({"text": query.q}))
            .collect();
        // Request the desired length up front. A grounded answer is displayed intact.
        let length = match request.response_length {
            WebSearchResponseLength::Short => "brief",
            WebSearchResponseLength::Medium => "concise",
            WebSearchResponseLength::Long => "detailed",
        };
        let instruction = format!(
            "Use Google Search to answer the submitted search queries directly for the user. Provide one {length} grounded answer in plain text in the language of the queries."
        );
        let body = json!({
            "systemInstruction": {"parts":[{"text":instruction}]},
            "contents":[{"role":"user","parts":parts}],
            "tools":[{"google_search":{}}]
        });
        let response = super::post(
            self.client.as_ref(),
            self.service_name(),
            &self.target,
            &format!("models/{}:generateContent", self.model),
            body,
            cancellation,
        )
        .await?;
        cancellation.check().map_err(cancelled)?;
        parse(&response).map(WebSearchOutput::DisplayOnly)
    }
}

fn invalid() -> WebSearchError {
    WebSearchError::InvalidResponse("Gemini did not return a complete grounded answer".into())
}

fn parse(response: &Value) -> Result<GroundedAnswer, WebSearchError> {
    let candidate = &response["candidates"][0];
    if candidate["finishReason"] != "STOP" {
        return Err(invalid());
    }
    let text: String = candidate["content"]["parts"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter(|part| part["thought"] != true)
        .filter_map(|part| part["text"].as_str())
        .collect();
    let metadata = &candidate["groundingMetadata"];
    let html = metadata["searchEntryPoint"]["renderedContent"]
        .as_str()
        .ok_or_else(invalid)?;
    let chunks = metadata["groundingChunks"].as_array().ok_or_else(invalid)?;
    if text.trim().is_empty()
        || text.len() > 65536
        || html.trim().is_empty()
        || html.len() > 65536
        || chunks.is_empty()
        || chunks.len() > 64
    {
        return Err(invalid());
    }
    let mut sources = Vec::new();
    for chunk in chunks {
        let web = &chunk["web"];
        let uri = web["uri"].as_str().ok_or_else(invalid)?;
        let url = Url::parse(uri).map_err(|_| invalid())?;
        let host = url.host_str().ok_or_else(invalid)?;
        let title = web["title"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(host);
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || uri.len() > 8192
            || title.len() > 2048
        {
            return Err(invalid());
        }
        sources.push(GroundingSource {
            url: uri.to_owned(),
            title: title.to_owned(),
        });
    }
    Ok(GroundedAnswer {
        text,
        sources,
        suggestions_html: html.to_owned(),
    })
}

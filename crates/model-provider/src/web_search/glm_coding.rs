//! Coding Plan owns a separate search quota on the provider's webSearchPrime MCP server.

use std::sync::Arc;

use ash_async_utils::{CancellationToken, FutureCancellationExt};
use ash_glm::GlmOAuth;
use ash_rmcp_client::{
    BearerToken, CallToolRequestParams, CallToolResult, ContentBlock, JsonObject, RmcpClient,
    RmcpClientOptions, StreamableHttpServer,
};
use ash_web_search::{
    ModelWebSearch, WebSearchBackend, WebSearchError, WebSearchRequest, WebSearchResponse,
};
use chrono::Utc;
use serde_json::Value;

use super::{MAX_RESPONSE_BYTES, SearchApi, append_sources, limits};

const TOOL: &str = "webSearchPrime";

struct CodingSearch {
    api: SearchApi,
    host: &'static str,
    credential: &'static str,
    auth: Arc<GlmOAuth>,
    account: String,
}

pub(crate) fn for_account(connection: &str, auth: &Arc<GlmOAuth>, account: &str) -> ModelWebSearch {
    if auth.connection_id() != connection || auth.is_start_plan() {
        return ModelWebSearch::Unavailable;
    }
    let (api, host, credential) = match connection {
        "bigmodel-coding-plan" => (
            SearchApi::BigModel,
            "open.bigmodel.cn",
            "provider/bigmodel/current/oauth",
        ),
        "zai-coding-plan" => (SearchApi::Zai, "api.z.ai", "provider/zai/current/oauth"),
        _ => return ModelWebSearch::Unavailable,
    };
    ModelWebSearch::Backend(Arc::new(CodingSearch {
        api,
        host,
        credential,
        auth: Arc::clone(auth),
        account: account.into(),
    }))
}

fn unavailable() -> WebSearchError {
    WebSearchError::Unavailable("GLM Coding Plan search is unavailable".into())
}

fn invalid() -> WebSearchError {
    WebSearchError::InvalidResponse("invalid webSearchPrime response".into())
}

impl CodingSearch {
    fn server(&self) -> Result<StreamableHttpServer, WebSearchError> {
        let resolved = self.auth.api_target().map_err(|_| unavailable())?;
        if resolved.account_id != self.account
            || resolved.target.base_url() != format!("https://{}/api/coding/paas/v4", self.host)
        {
            return Err(unavailable());
        }
        let token = resolved
            .target
            .headers()
            .iter()
            .find(|header| header.name().eq_ignore_ascii_case("authorization"))
            .and_then(|header| header.value().strip_prefix("Bearer "))
            .ok_or_else(unavailable)?;
        let server = StreamableHttpServer::new(format!(
            "https://{}/api/mcp/web_search_prime/mcp",
            self.host
        ))
        .map_err(|_| unavailable())?;
        Ok(server.with_bearer_token(BearerToken::new(token).map_err(|_| unavailable())?))
    }
}

#[async_trait::async_trait]
impl WebSearchBackend for CodingSearch {
    fn service_name(&self) -> &str {
        if self.api == SearchApi::BigModel {
            "BigModel Coding Plan Web Search"
        } else {
            "Z.AI Coding Plan Web Search"
        }
    }

    fn network_scopes(&self) -> Vec<String> {
        vec![self.host.into()]
    }

    fn credential_reference(&self) -> Option<String> {
        Some(self.credential.into())
    }

    async fn search(
        &self,
        request: &WebSearchRequest,
        cancellation: &CancellationToken,
    ) -> Result<WebSearchResponse, WebSearchError> {
        request.validate()?;
        cancellation.check().map_err(|_| unavailable())?;
        let (count, _) = limits(request.response_length);
        let today = Utc::now().date_naive();
        let operations = request
            .search_query
            .iter()
            .map(|query| {
                self.api
                    .operation(query, count, today)
                    .map(|(_, body)| body)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let client = RmcpClient::connect_streamable_http(
            self.server()?,
            RmcpClientOptions::new("Ash", env!("CARGO_PKG_VERSION")),
        )
        .with_cancellation(cancellation.clone())
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
        let outcome = run(&client, request, self.api, operations, cancellation).await;
        let _ = client.shutdown().await;
        outcome
    }
}

async fn run(
    client: &RmcpClient,
    request: &WebSearchRequest,
    api: SearchApi,
    operations: Vec<Value>,
    cancellation: &CancellationToken,
) -> Result<WebSearchResponse, WebSearchError> {
    let tools = client
        .list_tools()
        .with_cancellation(cancellation.clone())
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    let tool = tools
        .tools
        .iter()
        .find(|tool| tool.name == TOOL)
        .ok_or_else(unavailable)?;
    let calls = operations
        .iter()
        .map(|body| arguments(&tool.input_schema, body))
        .collect::<Result<Vec<_>, _>>()?;
    let (count, chars) = limits(request.response_length);
    let today = Utc::now().date_naive();
    let mut results = Vec::new();
    for (query, args) in request.search_query.iter().zip(calls) {
        cancellation.check().map_err(|_| unavailable())?;
        let mut call = CallToolRequestParams::new(TOOL);
        call.arguments = Some(args);
        let response = client
            .call_tool_with_cancellation(call, async {
                cancellation.cancelled().await.reason().to_string()
            })
            .await
            .map_err(|_| unavailable())?;
        let sources = entries(response)?;
        append_sources(
            &mut results,
            count,
            sources
                .iter()
                .filter_map(|entry| api.source(entry, query, chars, today)),
        );
    }
    Ok(WebSearchResponse { results })
}

// Send only allowlisted search parameters declared by this server. Never expose the
// remote schema, additional tools, credentials, MCP metadata or raw errors to the model.
fn arguments(schema: &JsonObject, body: &Value) -> Result<JsonObject, WebSearchError> {
    let fields = schema
        .get("properties")
        .and_then(Value::as_object)
        .ok_or_else(unavailable)?;
    let mut args = JsonObject::new();
    for (source, keys) in [
        (
            "search_query",
            &["search_query", "searchQuery", "query"][..],
        ),
        (
            "search_domain_filter",
            &["search_domain_filter", "searchDomainFilter"][..],
        ),
        (
            "search_recency_filter",
            &["search_recency_filter", "searchRecencyFilter"][..],
        ),
        ("count", &["count"][..]),
    ] {
        if let Some(value) = body.get(source)
            && let Some(key) = keys.iter().find(|key| fields.contains_key(**key))
        {
            args.insert((*key).into(), value.clone());
        } else if source == "search_query" {
            return Err(unavailable());
        }
    }
    if let Some(required) = schema.get("required").and_then(Value::as_array)
        && required
            .iter()
            .any(|field| !field.as_str().is_some_and(|name| args.contains_key(name)))
    {
        return Err(unavailable());
    }
    Ok(args)
}

fn entries(response: CallToolResult) -> Result<Vec<Value>, WebSearchError> {
    if response.is_error == Some(true) {
        return Err(unavailable());
    }
    let mut results = Vec::new();
    if let Some(content) = response.structured_content {
        if serde_json::to_vec(&content).map_err(|_| invalid())?.len() > MAX_RESPONSE_BYTES {
            return Err(invalid());
        }
        collect_entries(content, &mut results)?;
    } else {
        let mut remaining = MAX_RESPONSE_BYTES;
        if response.content.is_empty() {
            return Err(invalid());
        }
        for block in response.content {
            let ContentBlock::Text(text) = block else {
                return Err(invalid());
            };
            remaining = remaining.checked_sub(text.text.len()).ok_or_else(invalid)?;
            let value = serde_json::from_str(&text.text).map_err(|_| invalid())?;
            collect_entries(value, &mut results)?;
        }
    }
    Ok(results)
}

fn collect_entries(value: Value, results: &mut Vec<Value>) -> Result<(), WebSearchError> {
    match value {
        Value::Array(items) => results.extend(items),
        Value::Object(mut item) => {
            if item.contains_key("link") || item.contains_key("url") {
                results.push(Value::Object(item));
            } else {
                let Some(Value::Array(items)) = ["search_result", "searchResult", "results"]
                    .iter()
                    .find_map(|key| item.remove(*key))
                else {
                    return Err(invalid());
                };
                results.extend(items);
            }
        }
        _ => return Err(invalid()),
    }
    Ok(())
}

#[cfg(test)]
#[path = "glm_coding_tests.rs"]
mod tests;

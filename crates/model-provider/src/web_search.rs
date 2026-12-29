//! Standalone provider search APIs. Only the bound connection can select an engine or destination.

pub(crate) mod glm_coding;
pub(crate) mod google;

use std::sync::Arc;

use ash_api::ApiEndpoint;
use ash_async_utils::CancellationToken;
use ash_client::OperationClient;
use ash_client::RequestIdentity;
use ash_client::ResolvedApiTarget;
use ash_http_client::HttpHeader;
use ash_http_client::HttpMethod;
use ash_kimi::KimiExternalCredential;
use ash_kimi::KimiOAuth;
use ash_protocol::ModelConnectionId;
use ash_web_search::ModelWebSearch;
use ash_web_search::WebSearchBackend;
use ash_web_search::WebSearchError;
use ash_web_search::WebSearchQuery;
use ash_web_search::WebSearchRequest;
use ash_web_search::WebSearchResponse;
use ash_web_search::WebSearchResponseLength;
use ash_web_search::WebSearchResult;
use chrono::Datelike;
use chrono::Days;
use chrono::NaiveDate;
use chrono::Utc;
use serde_json::Value;
use serde_json::json;
use url::Url;

const MAX_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Copy, Eq, PartialEq)]
enum SearchApi {
    DeepSeek,
    Kimi,
    KimiCode,
    Zai,
    BigModel,
}

struct ProviderSearch {
    api: SearchApi,
    target: SearchTarget,
    client: Arc<dyn OperationClient>,
    host: String,
    credential: String,
}

enum SearchTarget {
    Direct(ResolvedApiTarget),
    KimiCode {
        auth: Arc<KimiOAuth>,
        account: String,
    },
    KimiExternal {
        auth: Arc<dyn KimiExternalCredential>,
        identity: RequestIdentity,
    },
}

pub(crate) fn kimi_code(
    auth: &Arc<KimiOAuth>,
    account: &str,
    client: &Arc<dyn OperationClient>,
) -> ModelWebSearch {
    ModelWebSearch::Backend(Arc::new(ProviderSearch {
        api: SearchApi::KimiCode,
        host: "api.kimi.com".into(),
        credential: "provider/kimi/current/oauth".into(),
        target: SearchTarget::KimiCode {
            auth: Arc::clone(auth),
            account: account.into(),
        },
        client: Arc::clone(client),
    }))
}

pub(crate) fn kimi_external(
    connection: &ModelConnectionId,
    auth: Arc<dyn KimiExternalCredential>,
    client: &Arc<dyn OperationClient>,
) -> ModelWebSearch {
    let Ok(target) = auth.search_target() else {
        return ModelWebSearch::Unavailable;
    };
    if !is_bound_model_target(connection, &target) {
        return ModelWebSearch::Unavailable;
    }
    let (host, credential) = match (connection.as_str(), target.base_url()) {
        ("kimi-cli", ash_kimi::KIMI_CODE_API_BASE_URL) => {
            ("api.kimi.com", "provider/kimi-cli/oauth")
        }
        ("kimi-cli", "https://api.kimi.ai/coding/v1") => ("api.kimi.ai", "provider/kimi-cli/oauth"),
        ("kimi-desktop", "https://agent-gw.kimi.com/coding/v1") => {
            ("agent-gw.kimi.com", "provider/kimi-desktop/moonshot_search")
        }
        _ => return ModelWebSearch::Unavailable,
    };
    ModelWebSearch::Backend(Arc::new(ProviderSearch {
        api: SearchApi::KimiCode,
        host: host.into(),
        credential: credential.into(),
        target: SearchTarget::KimiExternal {
            auth,
            identity: target.binding().identity().clone(),
        },
        client: Arc::clone(client),
    }))
}

fn is_bound_model_target(connection: &ModelConnectionId, target: &ResolvedApiTarget) -> bool {
    target
        .require_purpose(ash_client::RequestPurpose::Model)
        .is_ok()
        && matches!(
            target.binding().identity(),
            RequestIdentity::Connection { connection: owner, .. } if owner == connection.as_str()
        )
}

pub(crate) fn for_connection(
    connection: &ModelConnectionId,
    endpoint: ApiEndpoint,
    target: &ResolvedApiTarget,
    client: &Arc<dyn OperationClient>,
) -> ModelWebSearch {
    let (api, host) = match (connection.as_str(), endpoint) {
        ("deepseek", ApiEndpoint::DeepSeekChatCompletions) => {
            (SearchApi::DeepSeek, "api.deepseek.com")
        }
        ("kimi", ApiEndpoint::OpenAiChatCompletions) => (SearchApi::Kimi, "api.moonshot.ai"),
        ("zai", ApiEndpoint::OpenAiChatCompletions) => (SearchApi::Zai, "api.z.ai"),
        ("bigmodel", ApiEndpoint::OpenAiChatCompletions) => {
            (SearchApi::BigModel, "open.bigmodel.cn")
        }
        _ => return ModelWebSearch::Unavailable,
    };
    if !Url::parse(target.base_url()).is_ok_and(|url| {
        url.scheme() == "https" && url.host_str() == Some(host) && url.port().is_none()
    }) || !is_bound_model_target(connection, target)
    {
        return ModelWebSearch::Unavailable;
    }
    ModelWebSearch::Backend(Arc::new(ProviderSearch {
        api,
        host: host.into(),
        credential: crate::provider_api_key_secret_key(connection)
            .as_str()
            .to_owned(),
        target: SearchTarget::Direct(target.clone()),
        client: Arc::clone(client),
    }))
}

#[async_trait::async_trait]
impl WebSearchBackend for ProviderSearch {
    fn service_name(&self) -> &str {
        match self.api {
            SearchApi::DeepSeek => "DeepSeek Web Search",
            SearchApi::Kimi => "Kimi Web Search",
            SearchApi::KimiCode => "Kimi Code Web Search",
            SearchApi::Zai => "Z.AI Web Search",
            SearchApi::BigModel => "BigModel Web Search",
        }
    }

    fn network_scopes(&self) -> Vec<String> {
        vec![self.host.clone()]
    }

    fn credential_reference(&self) -> Option<String> {
        Some(self.credential.clone())
    }

    async fn search(
        &self,
        request: &WebSearchRequest,
        cancellation: &CancellationToken,
    ) -> Result<WebSearchResponse, WebSearchError> {
        request.validate()?;
        let (count, chars) = limits(request.response_length);
        let today = Utc::now().date_naive();
        // Check the entire batch before the first billable request.
        let operations = request
            .search_query
            .iter()
            .map(|query| self.api.operation(query, count, today))
            .collect::<Result<Vec<_>, _>>()?;
        let cancelled = |_| WebSearchError::Unavailable("search cancelled".into());
        cancellation.check().map_err(cancelled)?;
        let target = self.resolve_target().await?;
        let mut results = Vec::new();
        for (query, (path, body)) in request.search_query.iter().zip(operations) {
            cancellation.check().map_err(cancelled)?;
            let response = post(
                self.client.as_ref(),
                self.service_name(),
                &target,
                path,
                body,
                cancellation,
            )
            .await?;
            cancellation.check().map_err(cancelled)?;
            let entries = self.api.results(&response)?;
            append_sources(
                &mut results,
                count,
                entries
                    .iter()
                    .filter_map(|item| self.api.source(item, query, chars, today)),
            );
        }
        Ok(WebSearchResponse { results })
    }
}

fn limits(length: WebSearchResponseLength) -> (usize, usize) {
    match length {
        WebSearchResponseLength::Short => (3, 256),
        WebSearchResponseLength::Medium => (5, 768),
        WebSearchResponseLength::Long => (8, 1536),
    }
}

fn append_sources(
    results: &mut Vec<WebSearchResult>,
    count: usize,
    sources: impl Iterator<Item = WebSearchResult>,
) {
    let first = results.len();
    for result in sources {
        if !results.iter().any(|existing| existing.url == result.url) {
            results.push(result);
            if results.len() - first == count {
                break;
            }
        }
    }
}

impl ProviderSearch {
    async fn resolve_target(&self) -> Result<ResolvedApiTarget, WebSearchError> {
        let changed = || {
            WebSearchError::Unavailable(
                "the search connection changed or is no longer ready".into(),
            )
        };
        let target = match &self.target {
            SearchTarget::Direct(target) => target.clone(),
            SearchTarget::KimiCode { auth, account } => {
                let target = auth.api_target().await.map_err(|_| changed())?;
                if !matches!(target.binding().identity(), RequestIdentity::Account { account_id, .. } if account_id == account)
                    || target.base_url() != ash_kimi::KIMI_CODE_API_BASE_URL
                {
                    return Err(changed());
                }
                target
            }
            SearchTarget::KimiExternal { auth, identity } => {
                let target = auth.search_target().map_err(|_| changed())?;
                if target.binding().identity() != identity
                    || target.base_url() != format!("https://{}/coding/v1", self.host)
                {
                    return Err(changed());
                }
                target
            }
        };
        Ok(target.with_retry_policy(ash_client::RetryPolicy::never()))
    }
}

async fn post(
    client: &dyn OperationClient,
    service: &str,
    target: &ResolvedApiTarget,
    path: &str,
    body: Value,
    cancellation: &CancellationToken,
) -> Result<Value, WebSearchError> {
    let invalid_target = |_| WebSearchError::Unavailable("invalid search destination".into());
    let url = target.endpoint(path).map_err(invalid_target)?;
    let request = target
        .request(
            HttpMethod::Post,
            url,
            vec![HttpHeader::new("Content-Type", "application/json")],
            body.to_string().into_bytes(),
        )
        .map_err(invalid_target)?;
    // Do not include response bodies, query text or HTTP client diagnostics in tool errors.
    let response = client
        .execute_async(&request, cancellation, None)
        .await
        .map_err(|_| WebSearchError::Unavailable(format!("{service} request failed")))?;
    if !response.is_success() {
        return Err(WebSearchError::Unavailable(format!(
            "{} returned HTTP {}",
            service,
            response.status()
        )));
    }
    if response.body().len() > MAX_RESPONSE_BYTES {
        return Err(WebSearchError::InvalidResponse(
            "search response exceeded the size limit".into(),
        ));
    }
    serde_json::from_slice(response.body())
        .map_err(|_| WebSearchError::InvalidResponse("expected a JSON search response".into()))
}

impl SearchApi {
    fn operation(
        self,
        query: &WebSearchQuery,
        count: usize,
        today: NaiveDate,
    ) -> Result<(&'static str, Value), WebSearchError> {
        let since = query
            .recency_days
            .map(|days| {
                today
                    .checked_sub_days(Days::new(u64::from(days)))
                    .filter(|date| date.year() >= 1)
                    .ok_or_else(|| {
                        WebSearchError::InvalidRequest(
                            "recency_days is outside the supported date range".into(),
                        )
                    })
            })
            .transpose()?;
        Ok(match self {
            Self::DeepSeek => {
                let mut text = query.q.clone();
                if !query.domains.is_empty() {
                    text.push_str(" site:");
                    text.push_str(&query.domains.join(" OR site:"));
                }
                if let Some(since) = since {
                    text.push_str(&format!(" after:{since}"));
                }
                (
                    "v1/tools/search",
                    json!({"type":"text","query":text,"count":count,"need_content":false}),
                )
            }
            Self::Kimi => {
                let mut body = json!({"text_query":query.q,"limit":count,"timeout_seconds":30});
                // Basic returns snippets. Pro additionally supports site and date constraints.
                if query.domains.len() > 5 {
                    return Err(WebSearchError::InvalidRequest(
                        "Kimi Search Pro supports at most five sites".into(),
                    ));
                }
                let sites = !query.domains.is_empty();
                if sites {
                    body["sites"] = json!(query.domains);
                }
                if let Some(since) = since {
                    body["time_window"] =
                        json!({"start":since.to_string(),"end":today.to_string()});
                }
                let path = if sites || since.is_some() {
                    "tools/search_pro"
                } else {
                    "tools/search"
                };
                (path, body)
            }
            Self::KimiCode => (
                "search",
                json!({"text_query":query.q, "search_mode":"links"}),
            ),
            Self::Zai | Self::BigModel => {
                let engine = if self == Self::BigModel {
                    if query.q.chars().count() > 70 {
                        return Err(WebSearchError::InvalidRequest(
                            "BigModel supports queries of up to 70 characters".into(),
                        ));
                    }
                    "search_std"
                } else {
                    "search-prime"
                };
                let mut body =
                    json!({"search_engine":engine, "search_query":query.q, "count":count});
                if self == Self::BigModel {
                    body["search_intent"] = json!(false);
                }
                if let [domain] = query.domains.as_slice() {
                    body["search_domain_filter"] = json!(domain);
                }
                if let Some(days) = query.recency_days {
                    body["search_recency_filter"] = json!(match days {
                        1 => "oneDay",
                        2..=7 => "oneWeek",
                        8..=28 => "oneMonth",
                        29..=365 => "oneYear",
                        _ => "noLimit",
                    });
                }
                ("web_search", body)
            }
        })
    }

    fn results<'a>(self, response: &'a Value) -> Result<&'a [Value], WebSearchError> {
        let field = match self {
            Self::DeepSeek => "results",
            Self::Kimi | Self::KimiCode => "search_results",
            Self::Zai | Self::BigModel => "search_result",
        };
        response
            .get(field)
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .ok_or_else(|| WebSearchError::InvalidResponse("missing web search results".into()))
    }

    fn source(
        self,
        item: &Value,
        query: &WebSearchQuery,
        chars: usize,
        today: NaiveDate,
    ) -> Option<WebSearchResult> {
        let (url, date, snippet) = match self {
            Self::DeepSeek => (
                "url",
                "date",
                item["summary"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .or_else(|| item["snippet"].as_str()),
            ),
            Self::Kimi | Self::KimiCode => (
                "url",
                "date",
                item.pointer("/chunks/0/text")
                    .and_then(Value::as_str)
                    .or_else(|| item["snippet"].as_str()),
            ),
            Self::Zai | Self::BigModel => (
                if item["link"].is_string() {
                    "link"
                } else {
                    "url"
                },
                if item["publish_date"].is_string() {
                    "publish_date"
                } else {
                    "publishDate"
                },
                item["content"]
                    .as_str()
                    .or_else(|| item["summary"].as_str()),
            ),
        };
        let url = Url::parse(item[url].as_str()?).ok()?;
        let host = url.host_str()?;
        if !matches!(url.scheme(), "https" | "http")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.as_str().len() > 8192
        {
            return None;
        }
        // A provider can coarsen or ignore filters. Never return an out-of-scope source.
        if !query.domains.is_empty()
            && !query.domains.iter().any(|domain| {
                host == domain
                    || host
                        .strip_suffix(domain.as_str())
                        .is_some_and(|prefix| prefix.ends_with('.'))
            })
        {
            return None;
        }
        let published_at = item[date]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 64);
        if let Some(days) = query.recency_days {
            let date = NaiveDate::parse_from_str(published_at?.get(..10)?, "%Y-%m-%d").ok()?;
            if date > today || today.signed_duration_since(date).num_days() > i64::from(days) {
                return None;
            }
        }
        let title = item["title"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(host);
        Some(WebSearchResult {
            title: title.chars().take(512).collect(),
            url: url.into(),
            snippet: snippet.unwrap_or_default().chars().take(chars).collect(),
            published_at: published_at.map(str::to_owned),
        })
    }
}

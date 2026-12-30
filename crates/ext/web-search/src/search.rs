//! Public indices with fixed destinations. The host reviews each request before sending it.

mod images;
mod literature;

use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;
use url::Url;

pub const IMAGES: &str = "image_search";
pub const LITERATURE: &str = "literature_search";
const MAX_QUERY: usize = 256;
const MAX_RESULTS: u32 = 10;
const MAX_OFFSET: u32 = 9990;
const MAX_PREVIEWS: usize = 3;

pub fn definitions() -> [ToolDefinition; 2] {
    let definition = |name, description: &str, options: Value| {
        let mut properties = json!({
            "query":{"type":"string","minLength":1,"maxLength":MAX_QUERY,"description":"Search terms or a paper title."},
            "limit":{"type":"integer","minimum":1,"maximum":MAX_RESULTS,"description":"Maximum results. Defaults to 5."},
            "offset":{"type":"integer","minimum":0,"maximum":MAX_OFFSET,"description":"Zero-based search offset. Use next_offset with the same query and source."}
        });
        properties
            .as_object_mut()
            .unwrap()
            .extend(options.as_object().unwrap().clone());
        ToolDefinition {
            name: ToolName::new(name).expect("valid search name"),
            description: description.into(),
            strict: false,
            parameters: json!({"type":"object","properties":properties,"required":["query"],"additionalProperties":false}),
        }
    };
    [
        definition(
            IMAGES,
            crate::tool_descriptions::IMAGE_SEARCH,
            json!({
                "source":{"type":"string","enum":["commons","wikipedia"],"description":"commons (default) for files and attribution, wikipedia for lead images of English Wikipedia articles."},
                "previews":{"type":"integer","minimum":0,"maximum":MAX_PREVIEWS,"description":"Thumbnails to attach from the first results. Defaults to 1. Use 0 for metadata only."}
            }),
        ),
        definition(
            LITERATURE,
            crate::tool_descriptions::LITERATURE_SEARCH,
            json!({
                "source":{"type":"string","enum":["arxiv","crossref"],"description":"arxiv (default) for preprints and PDF links, crossref for published works and DOI metadata."},
                "mode":{"type":"string","enum":["keywords","title"],"description":"Use title for a known phrase or keywords for broader topics. By default, arXiv tries a title phrase for three or more words, then keywords on zero hits."}
            }),
        ),
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImageQuery {
    query: String,
    #[serde(default)]
    source: ImageSource,
    limit: Option<u32>,
    offset: Option<u32>,
    previews: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LiteratureQuery {
    query: String,
    limit: Option<u32>,
    offset: Option<u32>,
    #[serde(default)]
    source: Source,
    mode: Option<Mode>,
}

#[derive(Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum Source {
    #[default]
    Arxiv,
    Crossref,
}

#[derive(Clone, Copy, Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Keywords,
    Title,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ImageSource {
    #[default]
    Commons,
    Wikipedia,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    Arxiv,
    Crossref,
    Images(ImageSource),
}

impl Provider {
    pub fn accept(self) -> &'static str {
        match self {
            Self::Arxiv => "application/atom+xml",
            Self::Crossref | Self::Images(_) => "application/json",
        }
    }
}

#[derive(Debug)]
pub enum SearchError {
    Busy,
    Failed(String),
}

impl From<&str> for SearchError {
    fn from(message: &str) -> Self {
        Self::Failed(message.into())
    }
}

impl std::fmt::Display for SearchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Busy => f.write_str(
                "Wikimedia search is busy. Try the other image source or try again later.",
            ),
            Self::Failed(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for SearchError {}

pub struct Search {
    pub provider: Provider,
    pub url: Url,
    pub previews: usize,
    mode: Option<Mode>,
    keyword_url: Option<Url>,
    limit: u32,
    offset: u32,
}

impl Search {
    pub fn parse(name: &str, value: &Value) -> Result<Self, String> {
        match name {
            IMAGES => {
                let args: ImageQuery = serde_json::from_value(value.clone())
                    .map_err(|_| "Invalid image_search arguments")?;
                let previews = args.previews.unwrap_or(1);
                if previews > MAX_PREVIEWS {
                    return Err(format!("previews must be between 0 and {MAX_PREVIEWS}"));
                }
                let (q, limit, offset) = validate(&args.query, args.limit, args.offset)?;
                Ok(Self {
                    provider: Provider::Images(args.source),
                    url: images::url(args.source, q, limit, offset),
                    previews: previews.min(limit as usize),
                    mode: None,
                    keyword_url: None,
                    limit,
                    offset,
                })
            }
            LITERATURE => {
                let args: LiteratureQuery = serde_json::from_value(value.clone())
                    .map_err(|_| "Invalid literature_search arguments")?;
                let (q, limit, offset) = validate(&args.query, args.limit, args.offset)?;
                let keyword_url = if args.mode.is_none()
                    && matches!(args.source, Source::Arxiv)
                    && q.split_whitespace().nth(2).is_some()
                {
                    Some(literature::url(args.source, Mode::Keywords, q, limit, offset)?.1)
                } else {
                    None
                };
                let mode = args.mode.unwrap_or(if keyword_url.is_some() {
                    Mode::Title
                } else {
                    Mode::Keywords
                });
                let (provider, url) = literature::url(args.source, mode, q, limit, offset)?;
                Ok(Self {
                    provider,
                    url,
                    previews: 0,
                    mode: Some(mode),
                    keyword_url,
                    limit,
                    offset,
                })
            }
            _ => Err("Unknown search tool".into()),
        }
    }

    /// A title miss may broaden the search within the same index. An exhausted
    /// page of a nonempty title search must never switch the result set.
    pub fn keyword_fallback(&self, result: &Value) -> Option<Self> {
        let url = self.keyword_url.as_ref()?;
        (result["total"] == 0).then(|| Self {
            provider: self.provider,
            url: url.clone(),
            previews: 0,
            mode: Some(Mode::Keywords),
            keyword_url: None,
            limit: self.limit,
            offset: self.offset,
        })
    }

    pub fn decode(&self, body: &[u8]) -> Result<Value, SearchError> {
        if body.len() > crate::read::MAX_PAGE_BYTES {
            return Err("Search response too large. Reduce limit.".into());
        }
        match self.provider {
            Provider::Arxiv => literature::arxiv(self, body).map_err(SearchError::Failed),
            Provider::Crossref => literature::crossref(self, body).map_err(SearchError::Failed),
            Provider::Images(source) => images::decode(self, source, body),
        }
    }

    fn results(
        &self,
        source: &str,
        results: Vec<Value>,
        total: Option<u64>,
        next: Option<u32>,
    ) -> Value {
        json!({
            "source": source, "results": results, "total":total,
            "next_offset": next.filter(|n| *n > self.offset && *n <= MAX_OFFSET)
        })
    }

    fn papers(&self, source: &str, results: Vec<Value>, total: u64) -> Value {
        let next = self.offset + results.len() as u32;
        let mut data = self.results(
            source,
            results,
            Some(total),
            (u64::from(next) < total).then_some(next),
        );
        data["mode"] = json!(self.mode);
        data
    }
}

fn validate(
    query: &str,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<(&str, u32, u32), String> {
    let limit = limit.unwrap_or(5);
    let offset = offset.unwrap_or(0);
    if query.trim().is_empty()
        || query.chars().count() > MAX_QUERY
        || query.chars().any(char::is_control)
    {
        return Err(format!(
            "query must be a single nonblank line of up to {MAX_QUERY} characters"
        ));
    }
    if !(1..=MAX_RESULTS).contains(&limit) || offset > MAX_OFFSET {
        return Err(format!(
            "limit must be 1–{MAX_RESULTS} and offset must be 0–{MAX_OFFSET}"
        ));
    }
    Ok((query.trim(), limit, offset))
}

fn plain(value: &str, max: usize) -> String {
    let text = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = text.chars();
    let mut result: String = chars.by_ref().take(max).collect();
    if chars.next().is_some() {
        result.push('…');
    }
    result
}

fn markup(value: &str, max: usize) -> String {
    if !value.contains(['<', '&']) {
        return plain(value, max);
    }
    let doc = dom_query::Document::fragment(value);
    crate::read::remove_hidden(&doc);
    plain(&doc.root().text(), max)
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod tests;

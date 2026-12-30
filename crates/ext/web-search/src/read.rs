//! Provider-independent page reads. The host owns network approval and the lifetime of each page.

mod anchors;
mod snapshot;
pub use snapshot::Snapshot;
pub(crate) use snapshot::remove_hidden;
pub(crate) use snapshot::visible_text;

use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;
use url::Url;

pub const NAME: &str = "web_read";
pub const MAX_PAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_URL: usize = 8192;
const MAX_LINES: usize = 200;
const MAX_PATTERN: usize = 256;
const MAX_LINKS: usize = 2048;

pub fn definition() -> ToolDefinition {
    ToolDefinition {
        name: ToolName::new(NAME).expect("valid tool name"),
        description: crate::tool_descriptions::WEB_READ.into(),
        strict: false,
        parameters: json!({
            "type": "object",
            "properties": {
                "url": {"type": "string", "maxLength": MAX_URL, "description": "Public HTTP(S) URL without credentials."},
                "ref_id": {"type": "string", "description": "Page reference returned by web_read in this turn."},
                "link_id": {"type": "integer", "minimum": 1, "maximum": MAX_LINKS, "description": "Number N from link:N in the referenced page."},
                "page": {"type":"integer","minimum":1,"maximum":u32::MAX,"description":"PDF page to read or start searching, counting from 1. Defaults to the URL's #page=N or 1."},
                "screenshot": {"type":"boolean","description":"Also return an image of the selected PDF page or the page containing a match."},
                "find": {"type":"string", "minLength": 1, "maxLength": MAX_PATTERN, "description":"Show the next matching line with context. On PDFs, continue from next_page when the search window ends."},
                "start_line": {"type":"integer", "minimum":1, "description":"First line to read or search, counting from 1."},
                "max_lines": {"type":"integer", "minimum":1, "maximum":MAX_LINES, "description":"Maximum lines to return. Defaults to 80."}
            },
            "required": [],
            "additionalProperties": false
        }),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    url: Option<String>,
    ref_id: Option<String>,
    link_id: Option<usize>,
    page: Option<u32>,
    screenshot: Option<bool>,
    find: Option<String>,
    start_line: Option<usize>,
    max_lines: Option<usize>,
}

pub enum Target {
    Url(Url),
    Reference { id: String, link: Option<usize> },
}

pub struct Read {
    pub target: Target,
    page: Option<u32>,
    pub screenshot: bool,
    start: Option<usize>,
    limit: usize,
    pattern: Option<String>,
}

impl Read {
    pub fn pdf_start(&self, fragment: Option<&str>) -> Result<u32, String> {
        if let Some(page) = self.page {
            return Ok(page);
        }
        let page = fragment.and_then(|value| {
            url::form_urlencoded::parse(value.as_bytes())
                .find(|(name, _)| name.eq_ignore_ascii_case("page"))
                .map(|(_, page)| page)
        });
        match page {
            Some(page) => page
                .parse()
                .ok()
                .filter(|n| *n > 0)
                .ok_or_else(|| "Invalid PDF page fragment. Pages begin at 1.".into()),
            None => Ok(1),
        }
    }

    pub fn is_search(&self) -> bool {
        self.pattern.is_some()
    }

    pub fn parse(value: &Value) -> Result<Self, String> {
        let args: Arguments = serde_json::from_value(value.clone())
            .map_err(|_| "Invalid web_read fields or types")?;
        let target = match (args.url, args.ref_id, args.link_id) {
            (Some(url), None, None) => Target::Url(page_url(Url::parse(&url).ok())?),
            (None, Some(id), link)
                if !id.trim().is_empty()
                    && id.len() <= 128
                    && link.is_none_or(|n| (1..=MAX_LINKS).contains(&n)) =>
            {
                Target::Reference { id, link }
            }
            _ => {
                return Err(
                    "Use either url or ref_id. Only ref_id accepts a positive link_id.".into(),
                );
            }
        };
        if args.page == Some(0) {
            return Err("PDF pages begin at 1".into());
        }
        let start = args
            .start_line
            .map(|n| n.checked_sub(1).ok_or("start_line begins at 1"))
            .transpose()?;
        let limit = args.max_lines.unwrap_or(80);
        if !(1..=MAX_LINES).contains(&limit) {
            return Err(format!("max_lines must be between 1 and {MAX_LINES}"));
        }
        if args.find.as_ref().is_some_and(|s| {
            s.trim().is_empty() || s.chars().count() > MAX_PATTERN || s.contains(['\r', '\n'])
        }) {
            return Err(format!(
                "find requires a single nonblank line of at most {MAX_PATTERN} characters"
            ));
        }
        Ok(Self {
            target,
            page: args.page,
            screenshot: args.screenshot.unwrap_or_default(),
            start,
            limit,
            pattern: args.find.map(|s| s.to_lowercase()),
        })
    }
}

/// Normalize direct, linked and redirected targets before review. The transport also checks DNS.
pub fn page_url(url: Option<Url>) -> Result<Url, &'static str> {
    url.filter(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.as_str().len() <= MAX_URL
            && url.port() != Some(0)
    })
    .ok_or("Expected a public HTTP(S) URL without embedded credentials")
}

#[cfg(test)]
#[path = "read_tests.rs"]
mod tests;

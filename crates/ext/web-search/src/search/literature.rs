use roxmltree::Document;
use roxmltree::Node;
use roxmltree::ParsingOptions;
use serde_json::Value;
use serde_json::json;
use url::Url;

use super::Mode;
use super::Provider;
use super::Search;
use super::Source;
use super::markup;
use super::plain;
use crate::read::page_url;

const MAX_AUTHORS: usize = 12;
const MAX_ABSTRACT: usize = 700;
const ARXIV_ERROR: &str = "Invalid arXiv response. Try another query or source.";
const CROSSREF_ERROR: &str = "Invalid Crossref response. Try another query or source.";

pub(super) fn url(
    source: Source,
    mode: Mode,
    query: &str,
    limit: u32,
    offset: u32,
) -> Result<(Provider, Url), String> {
    match source {
        Source::Arxiv => {
            // Unqualified words are OR-ed by arXiv, which loses multi-word titles.
            let words = query.replace('"', " ");
            let q = plain(&words, super::MAX_QUERY);
            if q.is_empty() {
                return Err("Expected arXiv keywords or a title".into());
            }
            let expression = match mode {
                Mode::Title => format!("ti:\"{q}\""),
                Mode::Keywords => q
                    .split_whitespace()
                    .map(|term| format!("all:\"{term}\""))
                    .collect::<Vec<_>>()
                    .join(" AND "),
            };
            let mut url = Url::parse("https://export.arxiv.org/api/query").unwrap();
            url.query_pairs_mut()
                .append_pair("search_query", &expression)
                .append_pair("start", &offset.to_string())
                .append_pair("max_results", &limit.to_string());
            Ok((Provider::Arxiv, url))
        }
        Source::Crossref => {
            let key = match mode {
                Mode::Title => "query.title",
                Mode::Keywords => "query.bibliographic",
            };
            let mut url = Url::parse("https://api.crossref.org/works").unwrap();
            url.query_pairs_mut()
                .append_pair(key, query)
                .append_pair("rows", &limit.to_string())
                .append_pair("offset", &offset.to_string())
                .append_pair(
                    "select",
                    "title,DOI,link,published,author,abstract,container-title",
                );
            Ok((Provider::Crossref, url))
        }
    }
}

fn field<'a>(node: Node<'a, '_>, name: &str) -> Option<&'a str> {
    node.children()
        .find(|c| c.has_tag_name(name))?
        .text()
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn authors(iter: impl Iterator<Item = String>) -> (Vec<String>, bool) {
    let mut authors: Vec<_> = iter
        .filter(|s| !s.is_empty())
        .take(MAX_AUTHORS + 1)
        .collect();
    let truncated = authors.len() > MAX_AUTHORS;
    authors.truncate(MAX_AUTHORS);
    (authors, truncated)
}

pub(super) fn arxiv(search: &Search, body: &[u8]) -> Result<Value, String> {
    let text = std::str::from_utf8(body).map_err(|_| ARXIV_ERROR)?;
    let doc = Document::parse_with_options(
        text,
        ParsingOptions {
            nodes_limit: 60_000,
            ..Default::default()
        },
    )
    .map_err(|_| ARXIV_ERROR)?;
    let feed = doc.root_element();
    if !feed.has_tag_name("feed") {
        return Err(ARXIV_ERROR.into());
    }
    let mut results = Vec::new();
    for entry in feed
        .children()
        .filter(|c| c.has_tag_name("entry"))
        .take(search.limit as usize)
    {
        let title = plain(field(entry, "title").ok_or(ARXIV_ERROR)?, 400);
        let raw = field(entry, "id").ok_or(ARXIV_ERROR)?;
        if raw.contains("/api/errors") || title == "Error" {
            return Err("arXiv rejected the query. Simplify the search terms.".into());
        }
        let id = raw
            .strip_prefix("http://arxiv.org/abs/")
            .or_else(|| raw.strip_prefix("https://arxiv.org/abs/"))
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 100
                    && s.contains(|c: char| c.is_ascii_digit())
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"./-".contains(&b))
                    && s.split('/').all(|p| !matches!(p, "" | "." | ".."))
            })
            .ok_or(ARXIV_ERROR)?;
        let (authors, truncated) = authors(
            entry
                .children()
                .filter(|n| n.has_tag_name("author"))
                .filter_map(|n| field(n, "name"))
                .map(|s| plain(s, 120)),
        );
        let year = field(entry, "published")
            .and_then(|s| s.get(..4))
            .and_then(|s| s.parse::<u32>().ok());
        let doi = field(entry, "doi").map(|s| plain(s, 256));
        let summary = field(entry, "summary").map(|s| plain(s, MAX_ABSTRACT));
        results.push(json!({
            "document_id":id, "title":title, "authors":authors, "authors_truncated":truncated, "year":year,
            "doi":doi,"abstract_snippet":summary,
            "url":format!("https://arxiv.org/abs/{id}"),
            "pdf_url":format!("https://arxiv.org/pdf/{id}")
        }));
    }
    let total = field(feed, "totalResults")
        .and_then(|s| s.parse().ok())
        .ok_or(ARXIV_ERROR)?;
    Ok(search.papers("arxiv", results, total))
}

fn doi_url(doi: &str) -> Result<String, String> {
    if !doi.starts_with("10.")
        || !doi.contains('/')
        || doi.len() > 512
        || doi.chars().any(char::is_whitespace)
    {
        return Err(CROSSREF_ERROR.into());
    }
    let mut url = Url::parse("https://doi.org/").unwrap();
    url.set_path(doi);
    Ok(url.into())
}

pub(super) fn crossref(search: &Search, body: &[u8]) -> Result<Value, String> {
    let data: Value = serde_json::from_slice(body).map_err(|_| CROSSREF_ERROR)?;
    if data["status"] != "ok" {
        return Err(CROSSREF_ERROR.into());
    }
    let message = &data["message"];
    let total = message["total-results"].as_u64().ok_or(CROSSREF_ERROR)?;
    let items = message["items"].as_array().ok_or(CROSSREF_ERROR)?;
    let mut results = Vec::new();
    for item in items.iter().take(search.limit as usize) {
        let doi = item["DOI"].as_str().ok_or(CROSSREF_ERROR)?;
        let url = doi_url(doi)?;
        let (authors, truncated) = authors(item["author"].as_array().into_iter().flatten().map(
            |author| {
                if let Some(name) = author["name"].as_str() {
                    return plain(name, 120);
                }
                let given = author["given"].as_str().unwrap_or_default();
                let family = author["family"].as_str().unwrap_or_default();
                plain(&format!("{given} {family}"), 120)
            },
        ));
        let pdf = item["link"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|link| link["content-type"] == "application/pdf")
            .find_map(|link| page_url(Url::parse(link["URL"].as_str()?).ok()).ok());
        results.push(json!({
            "document_id":doi, "doi":doi, "url":url,
            "title":item["title"][0].as_str().map(|s| markup(s,400)),
            "authors":authors, "authors_truncated":truncated,
            "year":item["published"]["date-parts"][0][0].as_u64(),
            "venue":item["container-title"][0].as_str().map(|s| markup(s,200)),
            "abstract_snippet":item["abstract"].as_str().map(|s| markup(s,MAX_ABSTRACT)),
            "pdf_url":pdf.as_ref().map(Url::as_str)
        }));
    }
    Ok(search.papers("crossref", results, total))
}

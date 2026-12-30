use std::collections::BTreeMap;

use ash_http_client::HttpResponse;
use dom_query::Document;
use percent_encoding::percent_decode_str;
use pulldown_cmark::Event;
use pulldown_cmark::Parser;
use pulldown_cmark::TagEnd;
use serde_json::Value;
use serde_json::json;
use url::Url;

use super::MAX_LINKS;
use super::MAX_PAGE_BYTES;
use super::Read;
use super::page_url;

const MAX_LINE_BYTES: usize = 1024;
const MAX_EXCERPT_BYTES: usize = 12 * 1024;
const MAX_LINK_BYTES: usize = 512 * 1024;

/// Numbered text and resolved links are immutable so every excerpt can be reproduced.
pub struct Snapshot {
    url: Url,
    title: String,
    lines: Vec<String>,
    links: Vec<Url>,
    anchors: BTreeMap<String, usize>,
    format: Format,
}

enum Format {
    Plain,
    Markdown,
    Pdf,
}

#[derive(Default)]
struct Article {
    title: String,
    text: String,
    links: Vec<Url>,
    markers: BTreeMap<char, String>,
}

impl Snapshot {
    pub fn extract(url: Url, response: &HttpResponse) -> Result<Self, String> {
        if response.body().len() > MAX_PAGE_BYTES {
            return Err("Page exceeds the snapshot size limit".into());
        }
        let mime = response
            .headers()
            .iter()
            .find(|h| h.name().eq_ignore_ascii_case("content-type"))
            .map(|h| h.value())
            .unwrap_or_default();
        let mut parts = mime.split(';');
        let kind = parts.next().unwrap_or_default().trim().to_ascii_lowercase();
        let charset = parts.find_map(|part| {
            let (key, value) = part.split_once('=')?;
            key.trim()
                .eq_ignore_ascii_case("charset")
                .then(|| value.trim().trim_matches(['"', '\'']))
        });
        let encoding = charset
            .and_then(|s| encoding_rs::Encoding::for_label(s.as_bytes()))
            .unwrap_or(encoding_rs::UTF_8);
        let (text, _, _) = encoding.decode(response.body());
        if text.contains('\0') {
            return Err("Binary content cannot be read as a web page".into());
        }
        let article = match kind.as_str() {
            "text/html" | "application/xhtml+xml" => article(&url, &text)?,
            "text/plain" | "text/markdown" | "text/x-markdown" => Article {
                text: text.into_owned(),
                ..Article::default()
            },
            _ => {
                return Err(
                    "Unsupported page type. web_read accepts HTML, Markdown, plain text and PDF."
                        .into(),
                );
            }
        };
        if article.text.trim().is_empty() {
            return Err(
                "No readable page text. A browser may be required for JavaScript or sign-in."
                    .into(),
            );
        }
        if article.text.len() > MAX_PAGE_BYTES + article.markers.len() * 4 {
            return Err("Extracted page exceeds the snapshot size limit".into());
        }
        let format = if kind == "text/plain" {
            Format::Plain
        } else {
            Format::Markdown
        };
        Self::from_article(url, article, format)
    }

    /// PDF text is literal, including brackets and other Markdown punctuation.
    pub fn pdf_page(mut url: Url, title: &str, page: u32, text: String) -> Result<Self, String> {
        url.set_fragment(Some(&format!("page={page}")));
        // PDFium uses U+0002 for some discretionary line-break hyphens.
        // Keep printable symbols intact, including superscripts and math.
        let text = text.replace("\r\n", "\n").replace('\r', "\n");
        let text = text
            .chars()
            .filter(|c| matches!(*c, '\n' | '\t') || (!c.is_control() && *c != '\u{ad}'))
            .collect::<String>();
        let text = if text.trim().is_empty() {
            String::new()
        } else {
            text
        };
        Self::from_article(
            url,
            Article {
                title: title.into(),
                text,
                ..Article::default()
            },
            Format::Pdf,
        )
    }

    fn from_article(url: Url, article: Article, format: Format) -> Result<Self, String> {
        let Article {
            title,
            text,
            links,
            markers,
        } = article;
        let mut lines = Vec::new();
        let mut anchors = BTreeMap::new();
        for raw in text.lines() {
            let mut line = String::with_capacity(raw.len().min(MAX_LINE_BYTES));
            for c in raw.chars() {
                if c >= '\u{f0000}'
                    && let Some(name) = markers.get(&c)
                {
                    anchors.entry(name.clone()).or_insert(lines.len());
                    continue;
                }
                if line.len() + c.len_utf8() > MAX_LINE_BYTES {
                    lines.push(std::mem::take(&mut line));
                }
                line.push(c);
            }
            lines.push(line);
            if lines.len() > 50_000 {
                return Err("Page exceeds the snapshot line limit".into());
            }
        }
        let title = if title.is_empty() {
            url.host_str().unwrap_or_default().to_owned()
        } else {
            title
        };
        Ok(Self {
            url,
            title,
            lines,
            links,
            anchors,
            format,
        })
    }

    pub fn url(&self) -> &Url {
        &self.url
    }

    pub fn link(&self, id: usize) -> Option<&Url> {
        self.links.get(id.checked_sub(1)?)
    }

    pub fn excerpt(&self, id: &str, read: &Read, fragment: Option<&str>) -> Result<String, String> {
        if read.page.is_some() {
            return Err(format!(
                "The destination is not a PDF. Read the web page with ref_id {id} and omit page and screenshot."
            ));
        }
        let anchor = fragment
            .and_then(|s| percent_decode_str(s).decode_utf8().ok())
            .and_then(|name| self.anchors.get(name.as_ref()).copied());
        let first = read.start.or(anchor).unwrap_or(0);
        let mut citation_url = self.url.clone();
        if anchor == Some(first) {
            citation_url.set_fragment(fragment);
        }
        let mut result = self.select(id, read, first, &citation_url)?;
        if result["citation"].is_null() {
            result["note"] = json!(
                "No literal match. Read this snapshot with ref_id alone, omitting url and find. The page may use different wording or a different language."
            );
        }
        if read.screenshot {
            result["screenshot_omitted"] =
                json!("This is not a PDF. Use the extracted text. No screenshot was taken.");
        }
        Ok(result.to_string())
    }

    pub fn pdf_excerpt(&self, id: &str, read: &Read, first_page: bool) -> Result<Value, String> {
        let first = if first_page {
            read.start.unwrap_or(0)
        } else {
            0
        };
        self.select(id, read, first, &self.url)
    }

    fn select(
        &self,
        id: &str,
        read: &Read,
        mut first: usize,
        citation_url: &Url,
    ) -> Result<Value, String> {
        let total = self.lines.len();
        if first >= total && (first > 0 || total > 0) {
            return Err(format!(
                "start_line is beyond the last line ({total}) of {id}"
            ));
        }
        let mut end = total;
        let mut matched = None;
        let mut match_end = None;
        if let Some(pattern) = &read.pattern {
            let hit = match self.format {
                Format::Pdf => pdf_match(&self.lines, first, pattern),
                _ => (first..total)
                    .find(|&n| self.matches(&self.lines[n], pattern))
                    .map(|n| (n, n)),
            };
            if let Some((start, last)) = hit {
                matched = Some(start + 1);
                match_end = Some(last + 1);
                let context = read.limit.saturating_sub(last - start + 1) / 2;
                first = start.saturating_sub(context.min(2)).max(first);
                // A figure caption alone rarely contains its explanation. Keep the remaining
                // PDF page within the caller's line and byte budget.
                if !matches!(self.format, Format::Pdf) {
                    end = (last + 3).min(total);
                }
            } else {
                end = first;
            }
        }
        let mut lines = Vec::new();
        let mut bytes = 0;
        for (index, line) in self.lines[first..end].iter().take(read.limit).enumerate() {
            bytes += line.len();
            if bytes > MAX_EXCERPT_BYTES {
                break;
            }
            lines.push(format!("L{}: {line}", first + index + 1));
        }
        let last = first + lines.len();
        let next = if read.pattern.is_some() {
            matched.filter(|&n| n < total).map(|n| n + 1)
        } else {
            (last < total).then_some(last + 1)
        };
        let citation = (read.pattern.is_none() || matched.is_some()).then(|| {
            json!({
                    "title": self.title, "url": citation_url.as_str(),
                    "start_line": (!lines.is_empty()).then_some(first + 1),
                    "end_line": (!lines.is_empty()).then_some(last),
            })
        });
        let mut result = json!({
            "ref_id":id, "citation":citation,
            "total_lines": total, "match_line": matched,
            "next_start_line": next, "lines": lines
        });
        if matched != match_end {
            result["match_end_line"] = json!(match_end);
        }
        Ok(result)
    }

    // Also match visible text across emphasis, inline code and numbered link labels.
    // Keep the original Markdown and line numbers in the excerpt.
    fn matches(&self, line: &str, pattern: &str) -> bool {
        if line.to_lowercase().contains(pattern) {
            return true;
        }
        if !matches!(self.format, Format::Markdown) || !line.contains(['*', '_', '[', '`', '\\']) {
            return false;
        }
        visible_text(line).to_lowercase().contains(pattern)
    }
}

pub(crate) fn visible_text(markdown: &str) -> String {
    let mut visible = String::new();
    let mut boundary = false;
    for event in Parser::new(markdown) {
        match event {
            Event::Text(text) | Event::Code(text) => {
                if boundary && !visible.is_empty() && !visible.ends_with(char::is_whitespace) {
                    visible.push(' ');
                }
                boundary = false;
                visible.push_str(&text);
            }
            Event::SoftBreak
            | Event::HardBreak
            | Event::End(TagEnd::Paragraph | TagEnd::Item | TagEnd::Heading(_)) => boundary = true,
            _ => {}
        }
    }
    visible
}

// PDFium inserts line breaks at the physical margin. Search a page as flowing
// text, retaining byte offsets into the folded text for the original citation.
fn pdf_match(lines: &[String], first: usize, pattern: &str) -> Option<(usize, usize)> {
    let mut text = String::new();
    let mut offsets = Vec::with_capacity(lines.len() - first);
    for line in &lines[first..] {
        let line = line.trim();
        if line.is_empty() {
            text.push('\n');
        } else if !text.is_empty() && !text.ends_with(['-', '\n']) {
            text.push(' ');
        }
        offsets.push(text.len());
        text.push_str(&line.to_lowercase());
    }
    let start = text.find(pattern)?;
    let line_at = |byte| first + offsets.partition_point(|&offset| offset <= byte) - 1;
    Some((line_at(start), line_at(start + pattern.len() - 1)))
}

// File pages often repeat human-readable licenses in hidden machine metadata.
// Remove it before numbering links, extracting alt text or formatting a citation.
pub(crate) fn remove_hidden(doc: &Document) {
    doc.select("script, style, noscript, template, [hidden], [aria-hidden=true]")
        .remove();
    for element in doc.select("[style]").iter() {
        let Some(style) = element.attr("style") else {
            continue;
        };
        let display = style
            .split(';')
            .filter_map(|declaration| declaration.split_once(':'))
            .filter(|(name, _)| name.trim().eq_ignore_ascii_case("display"))
            .map(|(_, value)| {
                let (value, priority) = value.split_once('!').unwrap_or((value, ""));
                (
                    priority.trim().eq_ignore_ascii_case("important"),
                    value.trim(),
                )
            })
            .max_by_key(|(important, _)| *important);
        if display.is_some_and(|(_, value)| value.eq_ignore_ascii_case("none")) {
            element.remove();
        }
    }
}

fn article(url: &Url, html: &str) -> Result<Article, String> {
    let doc = Document::from(html);
    let title = doc
        .select_single("title")
        .text()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let title = title.chars().take(256).collect();
    let base = doc
        .select_single("base[href]")
        .attr("href")
        .and_then(|href| page_url(url.join(&href).ok()).ok())
        .unwrap_or_else(|| url.clone());
    remove_hidden(&doc);
    doc.select("nav, footer, aside, iframe, svg, [role=navigation]")
        .remove();
    let main = doc.select_single("main, [role=main]");
    let articles = doc.select("article");
    let body = doc.select_single("body");
    let content = if main.exists() {
        &main
    } else if articles.length() == 1 {
        &articles
    } else {
        &body
    };
    let mut links = Vec::new();
    let mut bytes = 0;
    for anchor in content.select("a[href]").iter() {
        let dest = anchor
            .attr("href")
            .and_then(|href| page_url(base.join(&href).ok()).ok());
        if let Some(mut dest) = dest {
            // Older publishers still emit absolute HTTP links to their own
            // HTTPS articles. Upgrade before review, never after authorization.
            if url.scheme() == "https"
                && dest.scheme() == "http"
                && url.port().is_none()
                && dest.port().is_none()
                && url.host() == dest.host()
            {
                dest.set_scheme("https").map_err(|_| "Invalid linked URL")?;
            }
            bytes += dest.as_str().len();
            if links.len() >= MAX_LINKS || bytes > MAX_LINK_BYTES {
                return Err("Page exceeds the snapshot link limit".into());
            }
            links.push(dest);
            anchor.set_attr("href", &format!("link:{}", links.len()));
            anchor.remove_attr("title");
        } else {
            anchor.remove_attr("href");
        }
    }
    // Keep labels for image-only links. The Markdown serializer also discovers
    // lazy image URLs in srcset and data-src, so replace the entire element.
    let images = content.select("img");
    for image in images.nodes() {
        if let Some(alt) = image.attr("alt").filter(|s| !s.trim().is_empty()) {
            image.insert_before(&doc.tree.new_text(alt));
        }
    }
    images.remove();
    let markers = super::anchors::mark(&doc, content);
    let text = content
        .get(0)
        .ok_or("Page has no body")?
        .md(None)
        .to_string();
    Ok(Article {
        title,
        text,
        links,
        markers,
    })
}

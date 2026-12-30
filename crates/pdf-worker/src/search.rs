//! Native text search shared by the reader and the saved-file plugin. The helper
//! owns exactly one immutable PDF, so its index expires on every revision change.

use super::MAX_TEXT_CHARS;
use super::TextPageTransform;
use super::pdf_error;
use ash_pdf::PdfRect;
use ash_pdf::PdfSearchCursor;
use ash_pdf::PdfSearchMatch;
use ash_pdf::PdfSearchRequest;
use ash_pdf::PdfSearchResult;
use pdfium_render::prelude::*;
use regex::Regex;
use regex::RegexBuilder;
use std::collections::HashMap;
use std::mem::size_of;

const BATCH_PAGES: u32 = 32;
const BATCH_MATCHES: usize = 128;
const MAX_RECTS: usize = 16;
const INDEX_BYTES: usize = 8 * 1024 * 1024;

/// Most pages retain only their searchable text and coverage flags. A page
/// split across batches can retain its UTF-16 and glyph map to resume in place.
#[derive(Default)]
pub(super) struct Index {
    pages: HashMap<(u32, bool), PageText>,
    bytes: usize,
}

struct Position {
    byte: u32,
    glyph: u32,
    start: u32,
    end: u32,
}

#[derive(Default)]
struct PageText {
    value: String,
    positions: Vec<Position>,
    truncated: bool,
    sparse_image: bool,
}

fn cjk(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}'
        | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{323af}')
}

impl PageText {
    /// Literal find ignores discretionary hyphens and layout line breaks. Regex
    /// uses the original page text. Both report offsets into the same original.
    fn collect(chars: impl Iterator<Item = (usize, char)>, literal: bool) -> Self {
        let mut page = Self::default();
        let mut offset = 0;
        let mut whitespace = None;
        let mut line_break = false;
        for (glyph, ch) in chars {
            let start = offset;
            offset += ch.len_utf16() as u32;
            let position = Position {
                byte: page.value.len() as u32,
                glyph: glyph as u32,
                start,
                end: offset,
            };
            if literal {
                if ch == '\u{ad}' {
                    continue;
                }
                if ch.is_whitespace() {
                    line_break |= matches!(ch, '\r' | '\n');
                    whitespace.get_or_insert(position);
                    continue;
                }
                if let Some(space) = whitespace.take() {
                    let previous = page.value.chars().next_back();
                    if line_break
                        && previous == Some('-')
                        && ch.is_alphabetic()
                        && page
                            .value
                            .chars()
                            .rev()
                            .nth(1)
                            .is_some_and(char::is_alphabetic)
                    {
                        page.positions.pop();
                        page.value.pop();
                    } else if previous.is_some() && !(previous.is_some_and(cjk) && cjk(ch)) {
                        page.positions.push(space);
                        page.value.push(' ');
                    }
                    line_break = false;
                }
            }
            page.positions.push(Position {
                byte: page.value.len() as u32,
                ..position
            });
            page.value.push(ch);
        }
        page
    }

    fn cost(&self) -> usize {
        self.value.capacity()
            + self.positions.capacity() * size_of::<Position>()
            + size_of::<Self>()
    }

    fn hits<'a>(&'a self, regex: &'a Regex, offset: u32) -> impl Iterator<Item = regex::Match<'a>> {
        let index = self.positions.partition_point(|p| p.start < offset);
        let mut from = self
            .positions
            .get(index)
            .map_or(self.value.len(), |p| p.byte as usize);
        // Keep the prefix in the haystack so anchors and word boundaries retain
        // their meaning when a dense page continues in another response.
        std::iter::from_fn(move || {
            while from < self.value.len() {
                let hit = regex.find_at(&self.value, from)?;
                from = hit.end();
                if !hit.is_empty() {
                    return Some(hit);
                }
                from += self.value[from..].chars().next()?.len_utf8();
            }
            None
        })
    }

    fn excerpt(&self, first: usize, last: usize) -> String {
        let start = first.saturating_sub(40);
        let end = (last + 40).min(start + 160);
        let from = self.positions[start].byte as usize;
        let to = self
            .positions
            .get(end)
            .map_or(self.value.len(), |p| p.byte as usize);
        self.value[from..to].to_owned()
    }
}

fn pattern(request: &PdfSearchRequest) -> Option<Regex> {
    let query = if request.is_regex {
        request.query.clone()
    } else {
        let value = PageText::collect(request.query.chars().enumerate(), true).value;
        if value.is_empty() {
            return None;
        }
        regex::escape(&value)
    };
    let query = if request.whole_word {
        format!(r"\b(?:{query})\b")
    } else {
        query
    };
    RegexBuilder::new(&query)
        .case_insensitive(!request.match_case)
        .size_limit(1024 * 1024)
        .build()
        .ok()
}

impl Index {
    fn cached(&self, key: (u32, bool), regex: &Regex) -> Option<&PageText> {
        let page = self.pages.get(&key)?;
        // A miss can be answered entirely from the small text index. Load
        // PDFium and rebuild the exact mapping only when a new query hits.
        if page.positions.is_empty() && regex.is_match(&page.value) {
            return None;
        }
        Some(page)
    }

    fn remember(&mut self, key: (u32, bool), mut page: PageText, continuing: bool) {
        let previous = self.pages.get(&key);
        if previous.is_none() && self.pages.len() >= 4096 {
            return;
        }
        if !continuing {
            if previous.is_some() {
                return;
            }
            page.positions = Vec::new();
        }
        let cost = self.bytes - previous.map_or(0, PageText::cost) + page.cost();
        if cost <= INDEX_BYTES {
            self.bytes = cost;
            self.pages.insert(key, page);
        }
    }

    pub(super) fn search(
        &mut self,
        document: &PdfDocument<'_>,
        request: PdfSearchRequest,
        sha256: &str,
    ) -> Result<PdfSearchResult, String> {
        let start = request.cursor;
        let page_count = document.pages().len() as u32;
        if !(1..=page_count).contains(&start.page)
            || start.offset > 120_000
            || !(1..=512).contains(&request.query.chars().count())
        {
            return Err("Invalid PDF search query or position".into());
        }
        let mut result = PdfSearchResult {
            sha256: sha256.into(),
            page_count,
            matches: Vec::new(),
            next: None,
            empty_pages: Vec::new(),
            sparse_image_pages: Vec::new(),
            truncated_pages: Vec::new(),
            invalid_pattern: false,
        };
        let Some(regex) = pattern(&request) else {
            result.invalid_pattern = true;
            return Ok(result);
        };
        let last = (start.page + BATCH_PAGES - 1).min(page_count);
        for number in start.page..=last {
            let key = (number, request.is_regex);
            let load = || document.pages().get((number - 1) as i32).map_err(pdf_error);
            let mut page = None;
            let mut fresh = None;
            let indexed = if let Some(cached) = self.cached(key, &regex) {
                cached
            } else {
                let current = page.insert(load()?);
                let text = current.text().map_err(pdf_error)?;
                let mut value = PageText::collect(
                    text.chars()
                        .iter()
                        .take(MAX_TEXT_CHARS)
                        .filter_map(|ch| ch.unicode_char().map(|value| (ch.index(), value))),
                    !request.is_regex,
                );
                value.truncated = text.len() > MAX_TEXT_CHARS as i32;
                value.sparse_image =
                    !value.truncated && super::sparse_text_over_image(current, &value.value);
                fresh.insert(value)
            };
            if indexed.truncated {
                result.truncated_pages.push(number);
            }
            if indexed.value.trim().is_empty() {
                result.empty_pages.push(number);
            } else if indexed.sparse_image {
                result.sparse_image_pages.push(number);
            }
            let offset = if number == start.page {
                start.offset
            } else {
                0
            };
            {
                let mut hits = indexed.hits(&regex, offset).peekable();
                if hits.peek().is_some() {
                    let current = match page.as_ref() {
                        Some(current) => current,
                        None => page.insert(load()?),
                    };
                    let text = current.text().map_err(pdf_error)?;
                    let chars = text.chars();
                    let config = PdfRenderConfig::new().set_fixed_size(1600, 1600);
                    let transform = TextPageTransform::new(current, &config, 1600, 1600)?;
                    let vertical = matches!(
                        current.rotation().map_err(pdf_error)?,
                        PdfPageRenderRotation::Degrees90 | PdfPageRenderRotation::Degrees270
                    );
                    for m in hits {
                        let first = indexed
                            .positions
                            .partition_point(|p| (p.byte as usize) < m.start());
                        let last = indexed
                            .positions
                            .partition_point(|p| (p.byte as usize) < m.end());
                        let positions = &indexed.positions[first..last];
                        let offset = positions[0].start;
                        if result.matches.len() == BATCH_MATCHES {
                            result.next = Some(PdfSearchCursor {
                                page: number,
                                offset,
                            });
                            break;
                        }
                        let mut bounds = Vec::new();
                        let mut bounds_truncated = positions.len() > 1024;
                        for position in positions.iter().take(1024) {
                            let Ok(glyph) = chars.get(position.glyph as usize) else {
                                continue;
                            };
                            if glyph.unicode_char().is_some_and(char::is_whitespace) {
                                continue;
                            }
                            if let Ok(rect) = glyph.tight_bounds()
                                && !append_rect(&mut bounds, transform.rect(rect), vertical)
                            {
                                bounds_truncated = true;
                                break;
                            }
                        }
                        result.matches.push(PdfSearchMatch {
                            page: number,
                            start: offset,
                            end: positions[positions.len() - 1].end,
                            excerpt: indexed.excerpt(first, last),
                            bounds,
                            bounds_truncated,
                        });
                    }
                }
            }
            if let Some(value) = fresh {
                self.remember(key, value, result.next.is_some());
            }
            if result.next.is_some() {
                return Ok(result);
            }
        }
        if last < page_count {
            result.next = Some(PdfSearchCursor {
                page: last + 1,
                offset: 0,
            });
        }
        Ok(result)
    }
}

/// Merge adjacent glyphs only along the line, never across columns or rows.
fn append_rect(rects: &mut Vec<PdfRect>, rect: PdfRect, vertical: bool) -> bool {
    if ![rect.x, rect.y, rect.width, rect.height]
        .into_iter()
        .all(f32::is_finite)
    {
        return true;
    }
    let left = rect.x.max(0.0);
    let top = rect.y.max(0.0);
    let right = (rect.x + rect.width).min(1.0);
    let bottom = (rect.y + rect.height).min(1.0);
    if left >= right || top >= bottom {
        return true;
    }
    if let Some(prev) = rects.last_mut() {
        let x_overlap = (prev.x + prev.width).min(right) - prev.x.max(left);
        let y_overlap = (prev.y + prev.height).min(bottom) - prev.y.max(top);
        let same_line = if vertical {
            x_overlap > 0.0 && y_overlap > -2.0 * prev.width
        } else {
            y_overlap > 0.0 && x_overlap > -2.0 * prev.height
        };
        if same_line {
            let x = prev.x.min(left);
            let y = prev.y.min(top);
            prev.width = (prev.x + prev.width).max(right) - x;
            prev.height = (prev.y + prev.height).max(bottom) - y;
            prev.x = x;
            prev.y = y;
            return true;
        }
    }
    if rects.len() == MAX_RECTS {
        return false;
    }
    rects.push(PdfRect {
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
    });
    true
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod tests;

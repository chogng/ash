//! Shape text once per scene. Run offsets use canvas UTF-16 coordinates,
//! line breaks use Unicode boundaries, and resvg measures the actual fonts.
use std::fmt::Write;
use std::ops::Range;

use anyhow::Result;
use anyhow::ensure;
use resvg::usvg;
use serde::Deserialize;
use serde_json::Value;
use unicode_segmentation::UnicodeSegmentation;

use crate::Shape;
use crate::artwork::tree;
use crate::artwork::xml;

#[derive(Deserialize)]
pub(super) struct Run {
    start: u32,
    end: u32,
    style: Value,
}

struct Span {
    range: Range<usize>,
    attrs: String,
}

struct Paragraphs {
    text: String,
    spans: Vec<Span>,
}

fn metric(value: &Value, unit: &Value, size: f32, fallback: f32) -> f32 {
    value
        .as_f64()
        .map(|n| n as f32 * if unit == "percent" { size / 100. } else { 1. })
        .unwrap_or(fallback)
}

impl Paragraphs {
    fn new(shape: &Shape, value: &str, size: f32, runs: &[Run]) -> Result<Self> {
        let source: Vec<_> = value.encode_utf16().collect();
        let offsets: Vec<_> = runs.iter().map(|r| [r.start, r.end]).collect();
        ensure!(
            offsets
                .iter()
                .all(|&[a, b]| a < b && (b as usize) <= source.len())
                && offsets.windows(2).all(|pair| pair[0][1] <= pair[1][0]),
            "Invalid canvas text runs"
        );
        let mut text = String::new();
        let mut spans = Vec::new();
        let segments = ash_canvas::store::text::segments(&offsets, 0, source.len().try_into()?);
        for row in segments.chunks_exact(3) {
            let style = if row[2] == 0 {
                &Value::Null
            } else {
                &runs[row[2] as usize - 1].style
            };
            let get = |key: &str| {
                style
                    .get(key)
                    .or_else(|| shape.style.get(key))
                    .unwrap_or(&Value::Null)
            };
            let start = text.len();
            let part = String::from_utf16(&source[row[0] as usize..row[1] as usize])?;
            match get("textCase").as_str() {
                Some("upper") => text.push_str(&part.to_uppercase()),
                Some("lower") => text.push_str(&part.to_lowercase()),
                _ => text.push_str(&part),
            }
            let font_size = style["fontSize"].as_f64().map_or(size, |n| n as f32);
            let family = xml(get("fontFamily").as_str().unwrap_or("Arial"));
            let weight = get("fontWeight").as_u64().unwrap_or(400);
            let face = xml(get("fontStyle").as_str().unwrap_or("normal"));
            let spacing = metric(
                get("letterSpacing"),
                get("letterSpacingUnit"),
                font_size,
                0.,
            );
            let decoration = xml(get("textDecoration").as_str().unwrap_or("none"));
            let mut attrs = format!(
                r#"font-family="{family}, sans-serif" font-size="{font_size}" font-weight="{weight}" font-style="{face}" letter-spacing="{spacing}" text-decoration="{decoration}""#
            );
            if let Some(fill) = style["fill"].as_str() {
                write!(attrs, r#" fill="{}""#, xml(fill))?;
            }
            spans.push(Span {
                range: start..text.len(),
                attrs,
            });
        }
        Ok(Self { text, spans })
    }

    fn line(&self, range: Range<usize>, anchor: &str, x: f32, y: f32) -> Result<String> {
        let mut body =
            format!(r#"<text xml:space="preserve" x="{x}" y="{y}" text-anchor="{anchor}">"#);
        let first = self
            .spans
            .partition_point(|span| span.range.end <= range.start);
        for span in &self.spans[first..] {
            if span.range.start >= range.end {
                break;
            }
            let slice = span.range.start.max(range.start)..span.range.end.min(range.end);
            write!(
                body,
                "<tspan {}>{}</tspan>",
                span.attrs,
                xml(&self.text[slice])
            )?;
        }
        body.push_str("</text>");
        Ok(body)
    }

    fn wrap(
        &self,
        range: Range<usize>,
        shape: &Shape,
        options: &usvg::Options<'_>,
        lines: &mut Vec<Range<usize>>,
    ) -> Result<()> {
        if range.is_empty()
            || shape
                .style
                .get("textAutoResize")
                .is_some_and(|v| v == "width")
        {
            lines.push(range);
            return Ok(());
        }
        let paragraph = &self.text[range.clone()];
        let mut breaks: Vec<_> = paragraph
            .grapheme_indices(true)
            .map(|(i, _)| range.start + i)
            .collect();
        breaks.push(range.end);
        let words: Vec<_> = paragraph
            .split_word_bound_indices()
            .map(|(i, _)| range.start + i)
            .collect();
        let mut start = 0;
        while start + 1 < breaks.len() {
            let fits = |end: usize| -> Result<bool> {
                let label = self.line(breaks[start]..breaks[end], "start", 0., 0.)?;
                Ok(tree(shape.width, shape.height, &label, options)?
                    .root()
                    .abs_bounding_box()
                    .width()
                    <= shape.width)
            };
            // Grow a bounded probe, then bisect the first overflowing range.
            let mut low = start + 1;
            let mut high = (start + 32).min(breaks.len() - 1);
            while high > low && fits(high)? {
                low = high;
                high = (start + 2 * (high - start)).min(breaks.len() - 1);
            }
            while high > low + 1 {
                let mid = low.midpoint(high);
                if fits(mid)? {
                    low = mid;
                } else {
                    high = mid;
                }
            }
            if low + 1 < breaks.len() {
                let word = words[words.partition_point(|&i| i <= breaks[low]) - 1];
                if word > breaks[start]
                    && let Ok(end) = breaks.binary_search(&word)
                {
                    low = end;
                }
            }
            lines.push(breaks[start]..breaks[low]);
            start = low;
            while start + 1 < breaks.len()
                && self.text[breaks[start]..breaks[start + 1]]
                    .trim()
                    .is_empty()
            {
                start += 1;
            }
        }
        Ok(())
    }
}

pub(super) fn render(
    shape: &Shape,
    value: &str,
    size: f32,
    runs: &[Run],
    options: &usvg::Options<'_>,
) -> Result<String> {
    ensure!(size.is_finite() && size > 0., "Invalid font size");
    let paragraphs = Paragraphs::new(shape, value, size, runs)?;
    let get = |key: &str| shape.style.get(key).unwrap_or(&Value::Null);
    let advance = metric(get("lineHeight"), get("lineHeightUnit"), size, size * 1.2);
    let spacing = get("paragraphSpacing").as_f64().unwrap_or_default() as f32;
    let (anchor, x) = match get("textAlign").as_str() {
        Some("right") => ("end", shape.width),
        Some("center") => ("middle", shape.width / 2.),
        _ => ("start", 0.),
    };
    let mut lines = Vec::new();
    let mut start = 0;
    for paragraph in paragraphs.text.split('\n') {
        let end = start + paragraph.len();
        paragraphs.wrap(start..end, shape, options, &mut lines)?;
        start = end + 1;
    }
    if get("textTruncate") == true
        && let Some(count) = get("maxLines").as_u64()
    {
        lines.truncate(count as usize);
    }
    let new_paragraph =
        |line: &Range<usize>| line.start > 0 && paragraphs.text.as_bytes()[line.start - 1] == b'\n';
    let space = shape.height
        - advance * lines.len() as f32
        - spacing * lines.iter().filter(|line| new_paragraph(line)).count() as f32;
    let mut y = match get("textVerticalAlign").as_str() {
        Some("center") => space / 2.,
        Some("bottom") => space,
        _ => 0.,
    } + advance * 0.5
        + size * 0.35;
    let mut body = String::new();
    for line in lines {
        if new_paragraph(&line) {
            y += spacing;
        }
        body.push_str(&paragraphs.line(line, anchor, x, y)?);
        y += advance;
    }
    Ok(body)
}

//! Shape text once per scene. Run offsets use canvas UTF-16 coordinates,
//! line breaks use Unicode boundaries, and resvg measures the actual fonts.
use std::fmt::Write;
use std::ops::Range;

use anyhow::Result;
use anyhow::ensure;
use resvg::usvg;
use serde::Deserialize;
use serde::Serialize;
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

#[derive(Clone, Copy, PartialEq)]
enum Slant {
    Upright,
    Italic,
}

struct Span<'a> {
    style: &'a Value,
    advance: f32,
    slant: Slant,
    small_caps: Option<f32>,
    range: Range<usize>,
    attrs: String,
}

struct Paragraphs<'a> {
    text: String,
    spans: Vec<Span<'a>>,
    // A case conversion can expand one character into multiple glyphs.
    // Map the converted byte offsets back to the editable UTF-16 source.
    expansions: Vec<(Range<usize>, usize)>,
}

fn metric(value: &Value, unit: &Value, size: f32, fallback: f32) -> f32 {
    value
        .as_f64()
        .map(|n| n as f32 * if unit == "percent" { size / 100. } else { 1. })
        .unwrap_or(fallback)
}

impl<'a> Paragraphs<'a> {
    fn new(shape: &Shape, value: &str, size: f32, runs: &'a [Run]) -> Result<Self> {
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
        let mut expansions = Vec::new();
        let segments = ash_canvas::store::text::segments(&offsets, 0, source.len().try_into()?);
        for row in segments.as_chunks::<3>().0 {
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
            let case = get("textCase").as_str();
            match case {
                Some("upper" | "lower" | "title") => {
                    // Lowercasing a whole run preserves context-sensitive forms
                    // such as Greek final sigma. Consume each source scalar's
                    // mapped length when recording UTF-16 expansion offsets.
                    let lower = (case == Some("lower")).then(|| part.to_lowercase());
                    let mut lowercase = lower.as_deref().map(str::chars);
                    let mut append = |c: char, convert: bool| {
                        let before = text.len();
                        if !convert {
                            text.push(c);
                        } else if let Some(chars) = &mut lowercase {
                            text.extend(chars.by_ref().take(c.to_lowercase().count()));
                        } else {
                            text.extend(c.to_uppercase());
                        }
                        let extra = text[before..]
                            .encode_utf16()
                            .count()
                            .saturating_sub(c.len_utf16());
                        if extra != 0 {
                            expansions.push((before..text.len(), extra));
                        }
                    };
                    if case == Some("title") {
                        for word in part.split_word_bounds() {
                            for (index, c) in word.chars().enumerate() {
                                append(c, index == 0);
                            }
                        }
                    } else {
                        for c in part.chars() {
                            append(c, true);
                        }
                    }
                }
                _ => text.push_str(&part),
            }
            let font_size = style["fontSize"].as_f64().map_or(size, |n| n as f32);
            let family = xml(get("fontFamily").as_str().unwrap_or("Arial"));
            let weight = get("weightAxis")
                .as_f64()
                .or_else(|| get("fontWeight").as_f64())
                .unwrap_or(400.)
                .round()
                .clamp(1., 1000.);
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
            // The bundled serif and mono fonts have OpenType small capitals.
            // Ash Sans needs the same synthetic fallback as the editor.
            let mut small_caps = None;
            if get("textCase") == "small-caps" {
                if matches!(
                    family.split(',').next().unwrap_or_default().trim(),
                    "Ash Serif" | "Ash Mono" | "monospace" | "serif"
                ) {
                    attrs.push_str(r#" font-variant="small-caps""#);
                } else {
                    small_caps = Some(font_size);
                }
            }
            if get("kerning") == 0 {
                attrs.push_str(r#" font-kerning="none""#);
            }
            if !shape.style.contains_key("fills")
                && let Some(fill) = style["fill"].as_str()
            {
                write!(attrs, r#" fill="{}""#, xml(fill))?;
            }
            spans.push(Span {
                style,
                slant: if face == "italic" {
                    Slant::Italic
                } else {
                    Slant::Upright
                },
                small_caps,
                advance: metric(get("lineHeight"), get("lineHeightUnit"), font_size, 0.),
                range: start..text.len(),
                attrs,
            });
        }
        Ok(Self {
            text,
            spans,
            expansions,
        })
    }

    // An uppercase expansion such as ß -> SS still has one caret stop.
    // Neither wrapping nor an ellipsis may split the editable character.
    fn breaks(&self, range: Range<usize>) -> Vec<usize> {
        let mut i = self
            .expansions
            .partition_point(|(chars, _)| chars.end <= range.start);
        self.text[range.clone()]
            .grapheme_indices(true)
            .map(|(offset, _)| range.start + offset)
            .filter(|&offset| {
                while self
                    .expansions
                    .get(i)
                    .is_some_and(|(chars, _)| chars.end <= offset)
                {
                    i += 1;
                }
                self.expansions
                    .get(i)
                    .is_none_or(|(chars, _)| offset <= chars.start)
            })
            .chain([range.end])
            .collect()
    }

    fn spans(&self, range: Range<usize>) -> &[Span<'a>] {
        let start = self.spans.partition_point(|s| s.range.end <= range.start);
        let end = self.spans.partition_point(|s| s.range.start < range.end);
        &self.spans[start..end.max(start)]
    }

    fn label(
        &self,
        range: Range<usize>,
        prefix: &str,
        ellipsis: bool,
        pass: Option<Slant>,
    ) -> Result<String> {
        let mut body = String::new();
        let spans = self.spans(range.clone());
        for (index, span) in spans.iter().enumerate() {
            let slice = span.range.start.max(range.start)..span.range.end.min(range.end);
            let before = if index == 0 { prefix } else { "" };
            let after = if ellipsis && index + 1 == spans.len() {
                "…"
            } else {
                ""
            };
            let hidden = if pass.is_some_and(|slant| slant != span.slant) {
                r#" visibility="hidden""#
            } else {
                ""
            };
            write!(body, "<tspan {}{hidden}>{before}", span.attrs)?;
            let content = &self.text[slice];
            if let Some(size) = span.small_caps {
                let mut reduced = false;
                for grapheme in content.graphemes(true) {
                    let lower = grapheme.starts_with(char::is_lowercase);
                    if lower != reduced {
                        if lower {
                            write!(body, r#"<tspan font-size="{}">"#, size * 0.7)?;
                        } else {
                            body.push_str("</tspan>");
                        }
                        reduced = lower;
                    }
                    body.push_str(&xml(&grapheme.to_uppercase()));
                }
                if reduced {
                    body.push_str("</tspan>");
                }
            } else {
                body.push_str(&xml(content));
            }
            write!(body, "{after}</tspan>")?;
        }
        if spans.is_empty() && (!prefix.is_empty() || ellipsis) {
            let index = self.spans.partition_point(|s| s.range.end <= range.start);
            if let Some(span) = self.spans.get(index).or_else(|| self.spans.last()) {
                let after = if ellipsis { "…" } else { "" };
                write!(body, "<tspan {}>{prefix}{after}</tspan>", span.attrs)?;
            }
        }
        Ok(body)
    }
}

struct Paragraph<'a> {
    source: &'a Paragraphs<'a>,
    shape: &'a Shape,
    options: &'a usvg::Options<'a>,
    range: Range<usize>,
    indent: f32,
    marker: String,
    rtl: bool,
}

impl Paragraph<'_> {
    fn label(&self, range: Range<usize>, ellipsis: bool) -> Result<String> {
        self.label_for(range, ellipsis, None)
    }

    fn label_for(
        &self,
        range: Range<usize>,
        ellipsis: bool,
        pass: Option<Slant>,
    ) -> Result<String> {
        let prefix = if range.start == self.range.start {
            self.marker.as_str()
        } else {
            ""
        };
        let label = self.source.label(range, prefix, ellipsis, pass)?;
        Ok(if self.rtl {
            format!("\u{202b}{label}\u{202c}")
        } else {
            label
        })
    }

    fn measure(&self, label: &str) -> Result<resvg::tiny_skia::Rect> {
        let svg = format!(r#"<text xml:space="preserve">{label}</text>"#);
        Ok(
            tree(self.shape.width, self.shape.height, &svg, self.options)?
                .root()
                .abs_bounding_box(),
        )
    }

    fn wrap(&self, width: f32) -> Result<Vec<Range<usize>>> {
        let range = self.range.clone();
        let mut lines = Vec::new();
        if range.is_empty()
            || self
                .shape
                .style
                .get("textAutoResize")
                .is_some_and(|v| v == "width")
        {
            lines.push(range);
            return Ok(lines);
        }
        let paragraph = &self.source.text[range.clone()];
        let breaks = self.source.breaks(range.clone());
        let words: Vec<_> = paragraph
            .split_word_bound_indices()
            .map(|(i, _)| range.start + i)
            .collect();
        let mut start = 0;
        while start + 1 < breaks.len() {
            let available = width - if start == 0 { self.indent } else { 0. };
            let fits = |end: usize| -> Result<bool> {
                let label = self.label(breaks[start]..breaks[end], false)?;
                Ok(self.measure(&label)?.width() <= available)
            };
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
                && self.source.text[breaks[start]..breaks[start + 1]]
                    .trim()
                    .is_empty()
            {
                start += 1;
            }
        }
        Ok(lines)
    }

    fn lines(&self, wrap: Option<&str>) -> Result<Vec<Range<usize>>> {
        let mut lines = self.wrap(self.shape.width)?;
        if (2..=6).contains(&lines.len())
            && (wrap == Some("balance")
                || wrap == Some("pretty")
                    && lines.last().is_some_and(|r| {
                        self.source.text[r.clone()].split_whitespace().count() == 1
                    }))
        {
            let mut low = self.shape.width * 0.5;
            let mut high = self.shape.width;
            for _ in 0..7 {
                if high - low < 1. {
                    break;
                }
                let mid = (low + high) * 0.5;
                let probe = self.wrap(mid)?;
                if probe.len() > lines.len() {
                    low = mid;
                } else {
                    high = mid;
                    lines = probe;
                }
            }
        }
        Ok(lines)
    }

    fn truncate(&self, range: &mut Range<usize>, width: f32) -> Result<String> {
        let ends = self.source.breaks(range.clone());
        let mut low = 0;
        let mut high = ends.len();
        while high > low + 1 {
            let mid = low.midpoint(high);
            let label = self.label(range.start..ends[mid], true)?;
            if self.measure(&label)?.width() <= width {
                low = mid;
            } else {
                high = mid;
            }
        }
        range.end = ends[low];
        self.label(range.clone(), true)
    }
}

/// Metrics from the same shaping and wrapping pass used to paint a layer.
#[derive(Serialize, Default)]
pub struct TextLayout {
    pub width: f32,
    pub height: f32,
    pub lines: Vec<TextLine>,
}

#[derive(Serialize)]
pub struct TextLine {
    /// Offset into the original UTF-16 string, before case conversion.
    pub start: usize,
    pub height: f32,
}

pub fn measure_text(shape: &Shape) -> Result<TextLayout> {
    let crate::scene::Kind::Text {
        text,
        font_size,
        text_runs,
    } = &shape.kind
    else {
        anyhow::bail!("Expected a text layer");
    };
    layout(
        shape,
        text,
        *font_size,
        text_runs,
        &crate::artwork::options(),
        None,
    )
}

pub(super) fn render(
    shape: &Shape,
    value: &str,
    size: f32,
    runs: &[Run],
    options: &usvg::Options<'_>,
) -> Result<String> {
    let mut body = String::new();
    let metrics = layout(shape, value, size, runs, options, Some(&mut body))?;
    let space = shape.height - metrics.height;
    let offset = match shape.style.get("textVerticalAlign").and_then(Value::as_str) {
        Some("center") => space / 2.,
        Some("bottom") => space,
        _ => 0.,
    };
    Ok(format!(
        r#"<g transform="translate(0 {offset})">{body}</g>"#
    ))
}

fn layout(
    shape: &Shape,
    value: &str,
    size: f32,
    runs: &[Run],
    options: &usvg::Options<'_>,
    mut body: Option<&mut String>,
) -> Result<TextLayout> {
    ensure!(size.is_finite() && size > 0., "Invalid font size");
    let source = Paragraphs::new(shape, value, size, runs)?;
    let base = |key: &str| shape.style.get(key).unwrap_or(&Value::Null);
    let advance = metric(base("lineHeight"), base("lineHeightUnit"), size, size * 1.2);
    let limit = if base("textTruncate") == true {
        base("maxLines")
            .as_u64()
            .map_or_else(
                || (shape.height / advance.max(0.001)) as usize,
                |n| n as usize,
            )
            .max(1)
    } else {
        usize::MAX
    };
    let mut metrics = TextLayout::default();
    let mut cursor = 0;
    let mut utf16 = 0;
    let mut expansions = source.expansions.iter().peekable();
    let mut start = 0;
    let mut number = 0;
    let mut count = 0;
    let mut y = 0.;
    for text in source.text.split('\n') {
        if count >= limit {
            break;
        }
        let end = start + text.len();
        let style = source
            .spans
            .get(source.spans.partition_point(|s| s.range.end <= start));
        let get = |k: &str| {
            style
                .and_then(|s| s.style.get(k))
                .unwrap_or_else(|| base(k))
        };
        if start > 0 {
            y += get("paragraphSpacing").as_f64().unwrap_or_default() as f32;
        }
        number = if get("listType") == "number" {
            number + 1
        } else {
            0
        };
        let marker = match get("listType").as_str() {
            Some("number") => format!("{number}. "),
            Some("bullet") => "• ".into(),
            _ => String::new(),
        };
        let paragraph = Paragraph {
            source: &source,
            shape,
            options,
            range: start..end,
            marker,
            indent: get("paragraphIndent").as_f64().unwrap_or_default() as f32,
            rtl: get("textDirection") == "rtl",
        };
        let lines = paragraph.lines(get("textWrap").as_str())?;
        let total = lines.len();
        for (index, mut range) in lines.into_iter().enumerate() {
            if count >= limit {
                break;
            }
            count += 1;
            let indent = if index == 0 { paragraph.indent } else { 0. };
            let width = shape.width - indent;
            let left = if paragraph.rtl { 0. } else { indent };
            let last = index + 1 == total;
            let mut label = paragraph.label(range.clone(), false)?;
            let mut bounds = paragraph.measure(&label)?;
            let truncated =
                count == limit && (!last || end < source.text.len() || bounds.width() > width);
            if truncated {
                label = paragraph.truncate(&mut range, width)?;
                bounds = paragraph.measure(&label)?;
            }
            // CSS normal line height follows the resolved faces. The editor
            // only uses the 1.2 estimate to infer the truncation line count.
            let ascent = -bounds.top().round();
            let descent = bounds.bottom().round();
            let normal = if bounds.height() > 0. {
                ascent + descent
            } else {
                size
            };
            let leading = |span: &Span<'_>| {
                if span.advance == 0. {
                    normal.max(span.small_caps.unwrap_or_default())
                } else {
                    span.advance
                }
            };
            let spans = source.spans(range.clone());
            let height = spans
                .iter()
                .map(leading)
                .fold(style.map_or(advance, leading), f32::max);
            let baseline = (height + ascent - descent) * 0.5;
            let trim = get("textTrim") == "cap-height";
            if trim && index == 0 {
                y -= baseline - size * 0.7;
            }
            metrics.width = metrics.width.max(bounds.width() + indent);
            if let Some(body) = body.as_deref_mut() {
                let (anchor, x) = match get("textAlign").as_str() {
                    Some("center") => ("middle", left + width / 2.),
                    Some("right") => ("end", left + width),
                    _ => ("start", left),
                };
                let gaps = source.text[range.clone()].trim_end().matches(' ').count();
                let spacing = if get("textAlign") == "justify" && !last && !truncated && gaps > 0 {
                    (width - bounds.width()).max(0.) / gaps as f32
                } else {
                    0.
                };
                // The bundled faces are upright. Shear italic glyphs about the
                // baseline, retaining all advances on both passes of a mixed line.
                let italic = spans.iter().any(|s| s.slant == Slant::Italic);
                let upright = !italic || spans.iter().any(|s| s.slant == Slant::Upright);
                for slant in [Slant::Upright, Slant::Italic] {
                    if slant == Slant::Upright && !upright || slant == Slant::Italic && !italic {
                        continue;
                    }
                    if upright && italic {
                        label = paragraph.label_for(range.clone(), truncated, Some(slant))?;
                    }
                    let skew = if slant == Slant::Italic {
                        " skewX(-12)"
                    } else {
                        ""
                    };
                    write!(
                        body,
                        r#"<text xml:space="preserve" x="{x}" transform="translate(0 {}){skew}" text-anchor="{anchor}" word-spacing="{spacing}">{label}</text>"#,
                        y + baseline
                    )?;
                }
            } else {
                utf16 += source.text[cursor..range.start].encode_utf16().count();
                cursor = range.start;
                while let Some((chars, extra)) = expansions.peek()
                    && chars.end <= cursor
                {
                    utf16 -= extra;
                    expansions.next();
                }
                if metrics.lines.last().is_none_or(|line| line.start < utf16) {
                    metrics.lines.push(TextLine {
                        start: utf16,
                        height,
                    });
                }
            }
            y += if trim && (last || truncated) {
                baseline
            } else {
                height
            };
        }
        start = end + 1;
    }
    metrics.height = y;
    Ok(metrics)
}

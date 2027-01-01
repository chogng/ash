//! Shape the exact, user-selected face and outline each distinct glyph once.
//! The host owns family selection, line breaking, caret geometry and baselines.
use std::collections::BTreeMap;
use std::collections::HashMap;

use anyhow::{Context, Result, ensure};
use ash_canvas::scene::contour;
use rustybuzz::ttf_parser::{self, GlyphId, OutlineBuilder, Tag};
use rustybuzz::{Direction, Face, Feature, UnicodeBuffer, Variation};
use serde::{Deserialize, Serialize};

#[derive(Serialize)]
struct Axis {
    min: f32,
    max: f32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    index: u32,
    family_name: String,
    postscript_name: String,
    italic_angle: f32,
    weight: u16,
    units_per_em: u16,
    underline_position: i16,
    underline_thickness: i16,
    x_height: i16,
    variation_axes: BTreeMap<String, Axis>,
}

fn name(face: &ttf_parser::Face<'_>, id: u16) -> Option<String> {
    let mut fallback = None;
    for record in face.names().into_iter().filter(|n| n.name_id == id) {
        let value = record
            .to_string()
            .or_else(|| {
                record
                    .name
                    .is_ascii()
                    .then(|| std::str::from_utf8(record.name).ok().map(str::to_owned))
                    .flatten()
            })
            .filter(|s| !s.trim().is_empty() && !s.contains(char::is_control));
        if record.language_id == 0x0409 && value.is_some() {
            return value;
        }
        if fallback.is_none() {
            fallback = value;
        }
    }
    fallback
}

pub fn faces(bytes: &[u8]) -> Result<Vec<Metadata>> {
    ensure!(bytes.len() <= 64 * 1024 * 1024, "font size");
    let count = ttf_parser::fonts_in_collection(bytes).unwrap_or(1);
    ensure!((1..=32).contains(&count), "invalid font collection");
    (0..count)
        .map(|index| {
            let face = ttf_parser::Face::parse(bytes, index).context("invalid font")?;
            let family_name = name(&face, ttf_parser::name_id::FAMILY)
                .or_else(|| name(&face, ttf_parser::name_id::TYPOGRAPHIC_FAMILY))
                .context("font family")?;
            let postscript_name = name(&face, ttf_parser::name_id::POST_SCRIPT_NAME)
                .unwrap_or_else(|| format!("{family_name}-{index}"));
            let underline = face.underline_metrics();
            let variation_axes = face
                .variation_axes()
                .into_iter()
                .map(|a| {
                    (
                        a.tag.to_string(),
                        Axis {
                            min: a.min_value,
                            max: a.max_value,
                        },
                    )
                })
                .collect();
            Ok(Metadata {
                index,
                family_name,
                postscript_name,
                italic_angle: face.italic_angle(),
                weight: face.weight().to_number(),
                units_per_em: face.units_per_em(),
                underline_position: underline.as_ref().map_or(0, |m| m.position),
                underline_thickness: underline.as_ref().map_or(0, |m| m.thickness),
                x_height: face.x_height().unwrap_or(0),
                variation_axes,
            })
        })
        .collect()
}

pub fn covers(bytes: &[u8], index: u32, text: &str) -> bool {
    ttf_parser::Face::parse(bytes, index).is_ok_and(|face| {
        text.chars().all(|c| {
            c.is_whitespace()
                || matches!(c, '\u{200c}' | '\u{200d}' | '\u{fe00}'..='\u{fe0f}')
                || face.glyph_index(c).is_some()
        })
    })
}

type Node = [f64; 6];

#[derive(Default)]
struct Pen {
    path: Vec<Vec<Node>>,
    nodes: Vec<Node>,
}

impl Pen {
    fn push(&mut self, x: f32, y: f32) {
        let (x, y) = (f64::from(x), f64::from(y));
        self.nodes.push([x, y, x, y, x, y]);
    }

    fn finish(mut self) -> Ink {
        self.close();
        let mut segments = Vec::new();
        for path in &self.path {
            for (a, b) in path.iter().zip(path.iter().cycle().skip(1)) {
                segments.push([a[0], a[1], a[4], a[5], b[2], b[3], b[0], b[1]]);
            }
        }
        if segments.is_empty() {
            return Ink::default();
        }
        let [_, _, w, h, left, bottom] = contour::fit([0., 0., 1., 1., 0.].into(), &segments);
        let top = bottom + h;
        for node in self.path.iter_mut().flatten() {
            for p in node.as_chunks_mut::<2>().0 {
                p[0] = (p[0] - left) / w;
                p[1] = (top - p[1]) / h;
            }
        }
        Ink {
            bounds: [left, top, w, h],
            contours: self.path,
        }
    }
}

impl OutlineBuilder for Pen {
    fn move_to(&mut self, x: f32, y: f32) {
        self.close();
        self.push(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.push(x, y);
    }
    fn quad_to(&mut self, ax: f32, ay: f32, x: f32, y: f32) {
        let Some(start) = self.nodes.last_mut() else {
            return;
        };
        // Elevate the quadratic exactly. Keep control points outside the
        // ink bounds when a font needs them.
        let (a, b) = (f64::from(ax), f64::from(ay));
        start[4] = start[0] + (a - start[0]) * 2. / 3.;
        start[5] = start[1] + (b - start[1]) * 2. / 3.;
        self.push(x, y);
        let end = self.nodes.last_mut().unwrap();
        end[2] = end[0] + (a - end[0]) * 2. / 3.;
        end[3] = end[1] + (b - end[1]) * 2. / 3.;
    }
    fn curve_to(&mut self, ax: f32, ay: f32, bx: f32, by: f32, x: f32, y: f32) {
        let Some(start) = self.nodes.last_mut() else {
            return;
        };
        start[4] = f64::from(ax);
        start[5] = f64::from(ay);
        self.push(x, y);
        let end = self.nodes.last_mut().unwrap();
        end[2] = f64::from(bx);
        end[3] = f64::from(by);
    }
    fn close(&mut self) {
        let mut nodes = std::mem::take(&mut self.nodes);
        if nodes.len() < 2 {
            return;
        }
        let last = *nodes.last().unwrap();
        if nodes[0][..2] == last[..2] {
            nodes[0][2..4].copy_from_slice(&last[2..4]);
            nodes.pop();
        }
        if nodes.len() >= 2 {
            self.path.push(nodes);
        }
    }
}

#[derive(Default, Serialize)]
struct Ink {
    bounds: [f64; 4],
    contours: Vec<Vec<Node>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Glyph {
    id: u32,
    cluster: u32,
    ink: usize,
    x_advance: i32,
    x_offset: i32,
    y_offset: i32,
}

#[derive(Serialize)]
pub struct Run {
    glyphs: Vec<Glyph>,
    outlines: Vec<Ink>,
}

#[derive(Deserialize)]
struct Options {
    #[serde(default)]
    features: BTreeMap<String, u32>,
    #[serde(default)]
    variations: BTreeMap<String, f32>,
}

fn tag(key: &str) -> Result<Tag> {
    Ok(Tag::from_bytes(
        key.as_bytes().try_into().context("invalid font tag")?,
    ))
}

pub fn shape(bytes: &[u8], index: u32, text: &str, rtl: bool, options: &str) -> Result<Run> {
    ensure!(
        text.len() <= 256 * 1024 && bytes.len() <= 64 * 1024 * 1024,
        "outline input size"
    );
    let mut face = Face::from_slice(bytes, index).context("invalid font face")?;
    let options: Options = serde_json::from_str(options)?;
    ensure!(
        options.features.len() <= 64 && options.variations.len() <= 64,
        "font options"
    );
    let variations = options
        .variations
        .into_iter()
        .map(|(name, value)| {
            Ok(Variation {
                tag: tag(&name)?,
                value,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    face.set_variations(&variations);
    let features = options
        .features
        .into_iter()
        .map(|(name, value)| Ok(Feature::new(tag(&name)?, value, ..)))
        .collect::<Result<Vec<_>>>()?;
    let mut buffer = UnicodeBuffer::new();
    let mut offset = 0;
    for ch in text.chars() {
        buffer.add(ch, offset);
        offset += ch.len_utf16() as u32;
    }
    buffer.guess_segment_properties();
    buffer.set_direction(if rtl {
        Direction::RightToLeft
    } else {
        Direction::LeftToRight
    });
    let result = rustybuzz::shape(&face, &features, buffer);
    let mut glyphs = Vec::with_capacity(result.len());
    let mut outlines = Vec::new();
    let mut ids = HashMap::new();
    let mut count = 0;
    for (info, pos) in result.glyph_infos().iter().zip(result.glyph_positions()) {
        let id = info.glyph_id;
        let ink = *ids.entry(id).or_insert_with(|| {
            let mut pen = Pen::default();
            let shape = match face.outline_glyph(GlyphId(id as u16), &mut pen) {
                Some(_) => pen.finish(),
                None => Ink::default(),
            };
            count += shape.contours.iter().map(Vec::len).sum::<usize>();
            outlines.push(shape);
            outlines.len() - 1
        });
        ensure!(count <= 250_000, "glyph outline budget exceeded");
        glyphs.push(Glyph {
            id,
            cluster: info.cluster,
            ink,
            x_advance: pos.x_advance,
            x_offset: pos.x_offset,
            y_offset: pos.y_offset,
        });
    }
    Ok(Run { glyphs, outlines })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTO: &[u8] = include_bytes!("../../../test/smoke/fixtures/design-fonts/NotoSans.ttf");

    #[test]
    fn one_ink_per_distinct_glyph_and_utf16_clusters() {
        let faces = faces(NOTO).unwrap();
        assert_eq!(faces.len(), 1);
        assert!(faces[0].variation_axes.contains_key("wght"));
        assert!(covers(NOTO, 0, "office"));
        assert!(!covers(NOTO, 1, "office"));
        let ligature = shape(NOTO, 0, "ffi", false, "{}").unwrap();
        assert_eq!(ligature.glyphs.len(), 1);
        let expanded = shape(NOTO, 0, "ffi", false, r#"{"features":{"liga":0}}"#).unwrap();
        assert_eq!(expanded.glyphs.len(), 3);
        assert_eq!(expanded.glyphs[0].ink, expanded.glyphs[1].ink);
        assert_eq!(expanded.outlines.len(), 2);
        let variable = shape(NOTO, 0, "ffi", false, r#"{"variations":{"wght":780}}"#).unwrap();
        assert_ne!(variable.outlines[0].bounds, ligature.outlines[0].bounds);
        let mixed = shape(NOTO, 0, "a\u{1f680}b", false, "{}").unwrap();
        assert_eq!(mixed.glyphs.last().unwrap().cluster, 3);
        let marks = shape(NOTO, 0, "q\u{301}q\u{301}", false, "{}").unwrap();
        assert_eq!(
            marks.glyphs.iter().map(|g| g.cluster).collect::<Vec<_>>(),
            [0, 0, 2, 2]
        );
        assert!(marks.outlines.iter().all(|outline| {
            !outline.contours.is_empty()
                && outline
                    .contours
                    .iter()
                    .flatten()
                    .flatten()
                    .all(|x| x.is_finite())
        }));
    }

    #[test]
    fn invalid_fonts_do_not_yield_partial_paths() {
        assert!(faces(&[0; 32]).is_err());
        assert!(shape(NOTO, 1, "a", false, "{}").is_err());
        assert!(shape(NOTO, 0, "a", false, r#"{"features":{"illegal":1}}"#).is_err());
        let sc = include_bytes!("../../../resources/fonts/runtime/AshSansSC-Regular.ttf");
        let run = shape(sc, 0, "\u{5de5}\u{4f5c}", false, "{}").unwrap();
        assert!(run.glyphs.iter().all(|g| g.id != 0));
        assert_eq!(run.outlines.len(), 2);
        assert!(!covers(NOTO, 0, "\u{5de5}"));
    }
}

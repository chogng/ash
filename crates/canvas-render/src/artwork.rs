//! Compile each vector or text layer once. Imported media never enters the SVG parser.
use std::fmt::Write;

use anyhow::Result;
use resvg::tiny_skia::Mask;
use resvg::tiny_skia::MaskType;
use resvg::tiny_skia::Transform;
use resvg::usvg;
use serde::Deserialize;

use crate::IntRect;
use crate::Pixmap;
use crate::Shape;
use crate::cache::Scratch;
use crate::effects::Effects;
use crate::paint::Fill;
use crate::scene::Kind;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Path {
    d: String,
    fill: Option<String>,
    fill_rule: Option<String>,
    stroke: Option<String>,
    stroke_width: Option<f32>,
    cap: Option<String>,
    join: Option<String>,
    dash: Option<String>,
    alignment: Option<String>,
    #[serde(default)]
    stroke_outline: bool,
}

pub(super) fn options() -> usvg::Options<'static> {
    usvg::Options {
        fontdb: crate::fonts::database(),
        image_href_resolver: usvg::ImageHrefResolver {
            resolve_data: Box::new(|_, _, _| None),
            resolve_string: Box::new(|_, _| None),
        },
        ..usvg::Options::default()
    }
}

pub(super) fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub(super) fn tree(
    width: f32,
    height: f32,
    body: &str,
    options: &usvg::Options<'_>,
) -> Result<usvg::Tree> {
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" overflow="visible">{body}</svg>"#
    );
    Ok(usvg::Tree::from_str(&svg, options)?)
}

pub(super) fn caption(
    text: &str,
    w: f32,
    h: f32,
    options: &usvg::Options<'_>,
) -> Result<usvg::Tree> {
    let size = (w / 23.)
        .min(h / 18.)
        .min(w * 0.85 / text.chars().count() as f32);
    tree(
        w,
        h,
        &format!(
            r##"<text x="{}" y="{}" text-anchor="middle" font-family="sans-serif" font-size="{size}" font-weight="600" fill="white" stroke="#000000" stroke-opacity="0.65" stroke-width="{}" paint-order="stroke">{}</text>"##,
            w / 2.,
            h * 0.9,
            size * 0.12,
            xml(text)
        ),
        options,
    )
}

pub(super) struct Artwork {
    pub(super) base: usvg::Tree,
    pub(super) strokes: Option<usvg::Tree>,
    geometry: Option<usvg::Tree>,
    pub(super) fills: Option<Vec<Fill>>,
}

impl Artwork {
    pub(super) fn silhouette(&self) -> Option<&usvg::Tree> {
        match &self.fills {
            Some(fills) => (!fills.is_empty()).then_some(&self.base),
            None => self.geometry.as_ref(),
        }
    }

    pub(super) fn paint(
        &self,
        target: &mut Pixmap,
        transform: Transform,
        area: IntRect,
        scratch: &mut Scratch,
    ) -> Result<()> {
        if let Some(fills) = &self.fills {
            if !fills.is_empty() {
                let mut source = scratch.take(area.size())?;
                let transform = transform.post_translate(-area.x() as f32, -area.y() as f32);
                resvg::render(&self.base, transform, &mut source.as_mut());
                let mask = Mask::from_pixmap(source.as_ref(), MaskType::Alpha);
                scratch.recycle(source);
                let unit = transform.pre_scale(self.base.size().width(), self.base.size().height());
                for fill in fills {
                    fill.draw(target, &mask, unit, area, scratch)?;
                }
                scratch.recycle_mask(mask);
            }
        } else {
            resvg::render(&self.base, transform, &mut target.as_mut());
        }
        Ok(())
    }
}

pub(super) fn compile(
    shape: &mut Shape,
    options: &usvg::Options<'_>,
    effects: Option<&Effects>,
) -> Result<Option<Artwork>> {
    let stack = shape.style.get("fills").and_then(|v| v.as_array());
    let fills = stack
        .map(|items| {
            items
                .iter()
                .rev()
                .filter(|item| item["visible"] != false)
                .map(Fill::compile)
                .collect::<Result<Vec<_>>>()
        })
        .transpose()?;
    let mut strokes = String::new();
    let (w, h) = (shape.width, shape.height);
    let layer = match &shape.kind {
        Kind::Group { .. } | Kind::Image { .. } => return Ok(None),
        Kind::Rectangle | Kind::Frame { .. } => format!(r#"<rect width="{w}" height="{h}"/>"#),
        Kind::Ellipse => format!(
            r#"<ellipse cx="{0}" cy="{1}" rx="{0}" ry="{1}"/>"#,
            w / 2.,
            h / 2.
        ),
        Kind::Text {
            text: value,
            font_size,
            text_runs,
        } => crate::text::render(shape, value, *font_size, text_runs, options)?,
        Kind::Path { paths } => {
            // A single stroke has no overlapping fill or siblings to isolate.
            // Avoid compositing its entire bounding box for a diagonal hairline.
            let stroke_opacity = if let [path] = paths.as_slice()
                && path.fill.as_deref() == Some("none")
                && path.stroke.is_some()
                && shape.motion.is_none()
                && !shape.style.contains_key("fills")
                && effects.is_none()
            {
                shape.opacity.take().unwrap_or(1.)
            } else {
                1.
            };
            let mut s = String::new();
            for (index, path) in paths.iter().enumerate() {
                let stroke = path.stroke.is_some() || path.stroke_outline;
                let s = if stroke && (stack.is_some() || effects.is_some()) {
                    &mut strokes
                } else {
                    &mut s
                };
                let mut clip = String::new();
                if let Some(alignment @ ("inside" | "outside")) = path.alignment.as_deref() {
                    let d = xml(&path.d);
                    let rule = xml(path.fill_rule.as_deref().unwrap_or("nonzero"));
                    if alignment == "inside" {
                        write!(
                            s,
                            r#"<clipPath id="c{index}"><path d="{d}" clip-rule="{rule}"/></clipPath>"#
                        )?;
                        clip = format!(r#" clip-path="url(#c{index})""#);
                    } else {
                        let p = path.stroke_width.unwrap_or_default() * 4. + 1.;
                        let bounds = format!(
                            r#"x="-{p}" y="-{p}" width="{}" height="{}""#,
                            w + 2. * p,
                            h + 2. * p
                        );
                        write!(
                            s,
                            r#"<mask id="c{index}" maskUnits="userSpaceOnUse" {bounds}><rect {bounds} fill="white"/><path d="{d}" fill-rule="{rule}" fill="black"/></mask>"#
                        )?;
                        clip = format!(r#" mask="url(#c{index})""#);
                    }
                }
                write!(
                    s,
                    r#"<path{clip} d="{}" stroke-width="{}" stroke-opacity="{stroke_opacity}""#,
                    xml(&path.d),
                    path.stroke_width.unwrap_or(0.)
                )?;
                for (key, attr) in [
                    ("fill", &path.fill),
                    ("fill-rule", &path.fill_rule),
                    ("stroke", &path.stroke),
                    ("stroke-linecap", &path.cap),
                    ("stroke-linejoin", &path.join),
                    ("stroke-dasharray", &path.dash),
                ] {
                    if key == "fill" && !stroke && stack.is_some() {
                        continue;
                    }
                    if let Some(value) = attr {
                        write!(s, r#" {key}="{}""#, xml(value))?;
                    }
                }
                s.push_str("/>");
            }
            s
        }
    };
    // A paint stack uses the same opaque shape for every fill. Strokes stay
    // above the stack and inner shadows, even when all fills are hidden.
    let fill = if stack.is_some() {
        "white"
    } else {
        shape
            .style
            .get("fill")
            .and_then(|v| v.as_str())
            .unwrap_or("none")
    };
    let base = tree(
        w,
        h,
        &format!(r#"<g fill="{}">{layer}</g>"#, xml(fill)),
        options,
    )?;
    let strokes = (!strokes.is_empty())
        .then(|| tree(w, h, &strokes, options))
        .transpose()?;
    let geometry = (effects.is_some_and(Effects::uses_mask) && stack.is_none() && fill != "none")
        .then(|| tree(w, h, &format!(r#"<g fill="white">{layer}</g>"#), options))
        .transpose()?;
    Ok(Some(Artwork {
        base,
        strokes,
        geometry,
        fills,
    }))
}

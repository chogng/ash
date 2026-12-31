//! Compile each vector or text layer once. Imported media never enters the SVG parser.
use std::fmt::Write;

use anyhow::Result;
use resvg::usvg;
use serde::Deserialize;

use crate::Shape;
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

pub(super) fn compile(
    shape: &mut Shape,
    options: &usvg::Options<'_>,
) -> Result<Option<usvg::Tree>> {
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
                && shape
                    .style
                    .get("effects")
                    .is_none_or(|v| v.as_array().is_none_or(Vec::is_empty))
            {
                shape.opacity.take().unwrap_or(1.)
            } else {
                1.
            };
            let mut s = String::new();
            for path in paths {
                write!(
                    s,
                    r#"<path d="{}" stroke-width="{}" stroke-opacity="{stroke_opacity}""#,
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
                    if let Some(value) = attr {
                        write!(s, r#" {key}="{}""#, xml(value))?;
                    }
                }
                s.push_str("/>");
            }
            s
        }
    };
    let mut body = String::new();
    crate::paint::fills(&mut body, shape, &layer)?;
    Ok(Some(tree(
        w,
        h,
        &crate::effects::apply(shape, body)?,
        options,
    )?))
}

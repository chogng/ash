//! Compile each vector or text layer once. Imported media never enters the SVG parser.
use std::fmt::Write;
use std::sync::Arc;
use std::sync::OnceLock;

use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use resvg::tiny_skia::BlendMode;
use resvg::tiny_skia::Color;
use resvg::usvg;
use serde::Deserialize;
use serde_json::Value;

use crate::Kind;
use crate::Shape;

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
    static FONTS: OnceLock<Arc<usvg::fontdb::Database>> = OnceLock::new();
    let fonts = FONTS.get_or_init(|| {
        let mut db = usvg::fontdb::Database::new();
        db.load_system_fonts();
        for name in ["Arial", "Liberation Sans", "DejaVu Sans", "Noto Sans"] {
            if db
                .faces()
                .any(|face| face.families.iter().any(|(family, _)| family == name))
            {
                db.set_sans_serif_family(name);
                break;
            }
        }
        Arc::new(db)
    });
    usvg::Options {
        fontdb: Arc::clone(fonts),
        image_href_resolver: usvg::ImageHrefResolver {
            resolve_data: Box::new(|_, _, _| None),
            resolve_string: Box::new(|_, _| None),
        },
        ..usvg::Options::default()
    }
}

pub(super) fn background(input: Option<&str>) -> Result<Color> {
    let Some(input) = input else {
        return Ok(Color::TRANSPARENT);
    };
    let hex = input.strip_prefix('#').context("Invalid background")?;
    ensure!(
        matches!(hex.len(), 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid background"
    );
    let n = u32::from_str_radix(hex, 16)?;
    let [r, g, b, a] = if hex.len() == 6 {
        (n << 8 | 255).to_be_bytes()
    } else {
        n.to_be_bytes()
    };
    Ok(Color::from_rgba8(r, g, b, a))
}

pub(super) fn blend(mode: Option<&str>) -> BlendMode {
    match mode {
        Some("multiply") => BlendMode::Multiply,
        Some("darken") => BlendMode::Darken,
        Some("lighten") => BlendMode::Lighten,
        Some("overlay") => BlendMode::Overlay,
        Some("screen") => BlendMode::Screen,
        Some("color-burn") => BlendMode::ColorBurn,
        Some("color-dodge") => BlendMode::ColorDodge,
        Some("plus-lighter") => BlendMode::Plus,
        Some("hard-light") => BlendMode::HardLight,
        Some("soft-light") => BlendMode::SoftLight,
        Some("difference") => BlendMode::Difference,
        Some("exclusion") => BlendMode::Exclusion,
        Some("hue") => BlendMode::Hue,
        Some("saturation") => BlendMode::Saturation,
        Some("color") => BlendMode::Color,
        Some("luminosity") => BlendMode::Luminosity,
        _ => BlendMode::SourceOver,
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

fn paint(body: &mut String, shape: &Shape, layer: &str) -> Result<()> {
    let Some(fills) = shape.style.get("fills").and_then(Value::as_array) else {
        let fill = xml(shape
            .style
            .get("fill")
            .and_then(Value::as_str)
            .unwrap_or("none"));
        write!(body, r#"<g fill="{fill}">{layer}</g>"#)?;
        return Ok(());
    };
    for (i, fill) in fills.iter().enumerate().rev() {
        if fill["visible"] == false {
            continue;
        }
        let color = if let Some(color) = fill["color"].as_str() {
            xml(color)
        } else {
            let handles = &fill["handles"];
            let point = |n: usize| {
                (
                    handles[n]["x"].as_f64().unwrap_or_default(),
                    handles[n]["y"].as_f64().unwrap_or_default(),
                )
            };
            let ((x, y), (a, b), (c, d)) = (point(0), point(1), point(2));
            let (tag, coords) = if fill["type"] == "linear" {
                ("linearGradient", r#"x1="0" y1="0" x2="1" y2="0""#)
            } else {
                ("radialGradient", r#"cx="0" cy="0" r="1""#)
            };
            write!(
                body,
                r#"<defs><{tag} id="g{i}" {coords} gradientTransform="matrix({} {} {} {} {x} {y})">"#,
                a - x,
                b - y,
                c - x,
                d - y
            )?;
            for stop in fill["stops"].as_array().context("Missing gradient stops")? {
                write!(
                    body,
                    r#"<stop offset="{}" stop-color="{}"/>"#,
                    stop["position"].as_f64().unwrap_or_default(),
                    xml(stop["color"].as_str().context("Gradient color")?)
                )?;
            }
            write!(body, "</{tag}></defs>")?;
            format!("url(#g{i})")
        };
        let opacity = fill["opacity"].as_f64().unwrap_or(1.);
        write!(body, r#"<g opacity="{opacity}" fill="{color}">{layer}</g>"#)?;
    }
    Ok(())
}

/// Effects on vector artwork are part of the compiled tree. The filter
/// region is in canvas coordinates, including the halo outside the shape.
fn effects(shape: &Shape, body: String) -> Result<String> {
    let Some(stack) = shape.style.get("effects").and_then(Value::as_array) else {
        return Ok(body);
    };
    let mut filter = String::new();
    let mut outset = 0.;
    for effect in stack.iter().rev() {
        if effect["visible"] == false {
            continue;
        }
        let radius = effect["blur"].as_f64().unwrap_or_default().max(0.) / 2.;
        match effect["type"].as_str() {
            Some("layer-blur") if radius > 0. => {
                write!(filter, r#"<feGaussianBlur stdDeviation="{radius}"/>"#)?;
            }
            Some("drop-shadow") => {
                let dx = effect["x"].as_f64().unwrap_or_default();
                let dy = effect["y"].as_f64().unwrap_or_default();
                let color = effect["color"].as_str().context("Missing shadow color")?;
                let opacity = background(Some(color))?.alpha();
                let fill = &color[..7];
                write!(
                    filter,
                    r#"<feDropShadow dx="{dx}" dy="{dy}" stdDeviation="{radius}" flood-color="{fill}" flood-opacity="{opacity}"/>"#
                )?;
                outset += dx.abs().max(dy.abs());
            }
            _ => continue,
        }
        outset += radius * 3.;
    }
    if filter.is_empty() {
        return Ok(body);
    }
    let width = f64::from(shape.width) + 2. * outset;
    let height = f64::from(shape.height) + 2. * outset;
    Ok(format!(
        r#"<defs><filter id="fx" filterUnits="userSpaceOnUse" x="-{outset}" y="-{outset}" width="{width}" height="{height}" color-interpolation-filters="sRGB">{filter}</filter></defs><g filter="url(#fx)">{body}</g>"#
    ))
}

pub(super) fn compile(shape: &Shape, options: &usvg::Options<'_>) -> Result<Option<usvg::Tree>> {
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
            let mut s = String::new();
            for path in paths {
                write!(
                    s,
                    r#"<path d="{}" stroke-width="{}""#,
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
    paint(&mut body, shape, &layer)?;
    Ok(Some(tree(w, h, &effects(shape, body)?, options)?))
}

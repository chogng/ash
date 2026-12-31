//! Canvas colors, blending, and ordered fill stacks.
use std::fmt::Write;

use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use resvg::tiny_skia::BlendMode;
use resvg::tiny_skia::Color;
use serde_json::Value;

use crate::Shape;
use crate::artwork::xml;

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

pub(super) fn fills(body: &mut String, shape: &Shape, layer: &str) -> Result<()> {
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
                let color = stop["color"].as_str().context("Gradient color")?;
                let alpha = background(Some(color))?.alpha();
                write!(
                    body,
                    r#"<stop offset="{}" stop-color="{}" stop-opacity="{alpha}"/>"#,
                    stop["position"].as_f64().unwrap_or_default(),
                    &color[..7]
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

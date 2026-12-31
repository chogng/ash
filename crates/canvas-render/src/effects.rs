//! Compile supported vector effects into the layer's reusable filter graph.
use std::fmt::Write;

use anyhow::Context;
use anyhow::Result;
use serde_json::Value;

use crate::Shape;
use crate::paint::background;

/// Effects on vector artwork are part of the compiled tree. The filter
/// region is in canvas coordinates, including the halo outside the shape.
pub(super) fn apply(shape: &Shape, body: String) -> Result<String> {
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

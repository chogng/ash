//! Property changes shared by the editor, chart resolution and bound tools.

use serde_json::Value;
use serde_json::json;

use super::invalid;
use crate::Error;

/// A group has a single scale. Asking for one axis determines the other.
pub fn group_size([w, h]: [f64; 2], width: Option<f64>, height: Option<f64>) -> Option<[f64; 2]> {
    let width = width.or_else(|| height.map(|y| y * (w / h)))?;
    let height = height.unwrap_or_else(|| width * (h / w));
    let difference = width / w - height / h;
    ([w, h, width, height]
        .iter()
        .all(|&v| v.is_finite() && v > 0.)
        && difference.abs() <= 1e-8)
        .then_some([width, height])
}

/// Manual input overrides automatic sizing only on the requested axes.
/// Return both dimensions for groups so callers also detach affected bindings.
pub fn manual_size(
    shape: &mut Value,
    width: Option<f64>,
    height: Option<f64>,
) -> Result<[Option<f64>; 2], Error> {
    if width.is_none() && height.is_none() {
        return Ok([None, None]);
    }
    for (axis, value) in [("width", width), ("height", height)] {
        if value.is_none() {
            continue;
        }
        for key in ["sizing", "autoLayout"] {
            if let Some(layout) = shape.get_mut(key) {
                layout
                    .as_object_mut()
                    .ok_or_else(invalid)?
                    .insert(axis.into(), json!("fixed"));
            }
        }
    }
    if shape["kind"] == "text" {
        let auto = height.is_none()
            && matches!(shape["textAutoResize"].as_str(), Some("width" | "height"));
        shape["textAutoResize"] = json!(if auto { "height" } else { "none" });
    }
    if shape["kind"] == "group" {
        let content = [
            shape["contentWidth"].as_f64().ok_or_else(invalid)?,
            shape["contentHeight"].as_f64().ok_or_else(invalid)?,
        ];
        return group_size(content, width, height)
            .map(|size| size.map(Some))
            .ok_or_else(invalid);
    }
    Ok([width, height])
}

pub fn translate_motion(motion: &mut Value, from: [f64; 3], to: [f64; 3]) -> Result<(), Error> {
    if from == to {
        return Ok(());
    }
    for frame in motion["keyframes"].as_array_mut().ok_or_else(invalid)? {
        for (i, key) in ["x", "y", "rotation"].into_iter().enumerate() {
            if from[i] == to[i] {
                continue;
            }
            let value = frame[key].as_f64().ok_or_else(invalid)? + (to[i] - from[i]);
            if !value.is_finite() {
                return Err(invalid());
            }
            frame[key] = json!(value);
        }
    }
    Ok(())
}

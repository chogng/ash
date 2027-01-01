//! Adapter for the layout solver's packed preorder input.
use serde_json::Value;
use serde_json::json;

use super::Node;
use super::TextMeasure;
use super::apply_patch;
use super::invalid;
use crate::Error;
use crate::layout::layout_tree;
use crate::scene::SceneError;

fn align(v: &Value) -> f64 {
    match v.as_str() {
        Some("center") => 0.5,
        Some("end") => 1.,
        Some("space-between") => -1.,
        _ => 0.,
    }
}

fn pin(v: &Value) -> f64 {
    ["start", "center", "end", "stretch", "scale"]
        .iter()
        .position(|name| v == name)
        .map_or(-1., |i| i as f64)
}

fn settings(out: &mut Vec<f64>, layout: &Value) -> Result<(), Error> {
    let pad = &layout["padding"];
    let gap = layout["gap"].as_f64().ok_or_else(invalid)?;
    out.extend([
        f64::from(layout["width"] == "hug"),
        f64::from(layout["height"] == "hug"),
        pad["left"].as_f64().ok_or_else(invalid)?,
        pad["top"].as_f64().ok_or_else(invalid)?,
        pad["right"].as_f64().ok_or_else(invalid)?,
        pad["bottom"].as_f64().ok_or_else(invalid)?,
        gap,
        layout["crossGap"].as_f64().unwrap_or(gap),
        f64::from(layout["direction"] == "vertical"),
        f64::from(layout["wrap"] == true),
        align(&layout["align"]),
        align(&layout["justify"]),
    ]);
    if layout["direction"] == "grid" {
        let grid = &layout["grid"];
        let cols = grid["columns"].as_array().ok_or_else(invalid)?;
        let rows = grid["rows"].as_array().ok_or_else(invalid)?;
        out.extend([
            cols.len() as f64,
            rows.len() as f64,
            f64::from(grid["autoRows"] == true),
            f64::from(grid["positioning"] == "manual"),
        ]);
        for track in cols.iter().chain(rows) {
            out.push(match track["sizing"].as_str() {
                Some("hug") => 0.,
                Some("fixed") => track["value"].as_f64().ok_or_else(invalid)?,
                Some("fill") => -track["value"].as_f64().ok_or_else(invalid)?,
                _ => return Err(invalid()),
            });
        }
    }
    Ok(())
}

pub(super) fn resolve(
    art: &mut Value,
    old: &Value,
    nodes: &[Node],
    reuse: bool,
    measure: &mut TextMeasure<'_>,
) -> Result<(), Error> {
    let shapes = &art["objects"];
    let mut rows = Vec::with_capacity(nodes.len() * 24);
    let mut layouts = vec![];
    for node in nodes {
        let s = &shapes[&node.id];
        let before = &old["objects"][&node.id];
        let flow = node
            .parent
            .is_some_and(|p| old["objects"][&nodes[p].id].get("autoLayout").is_some());
        let start = layouts.len();
        if let Some(layout) = s.get("autoLayout") {
            settings(&mut layouts, layout)?;
        }
        let mut flags = match s["kind"].as_str() {
            Some("frame") => 1,
            Some("text") => match s["textAutoResize"].as_str() {
                Some("width") => 2 | 4,
                Some("height") => 2 | 8,
                _ => 2,
            },
            _ => 0,
        };
        if s["layoutPositioning"] == "absolute" {
            flags |= 16;
        }
        if s["visible"] == false {
            flags |= 32;
        }
        if s["scrollPosition"] == "fixed" {
            flags |= 64;
        }
        // Only a leaf can prove its whole subtree is unchanged by comparing
        // one record. The layout engine still measures it when its allocated
        // frame changes or its former parent managed its position.
        if reuse && s.get("children").is_none() && s == before {
            flags |= 128;
        }
        if flow && before["layoutPositioning"] != "absolute" {
            flags |= 512;
        }
        let limits = &s["sizeLimits"];
        let cell = &s["gridCell"];
        let sizing = &s["sizing"];
        rows.extend([
            node.end as f64,
            f64::from(flags),
            before["width"].as_f64().unwrap_or_default(),
            before["height"].as_f64().unwrap_or_default(),
            s["x"].as_f64().ok_or_else(invalid)?,
            s["y"].as_f64().ok_or_else(invalid)?,
            s["width"].as_f64().ok_or_else(invalid)?,
            s["height"].as_f64().ok_or_else(invalid)?,
            limits["minWidth"].as_f64().unwrap_or(0.),
            limits["minHeight"].as_f64().unwrap_or(0.),
            limits["maxWidth"].as_f64().unwrap_or(f64::INFINITY),
            limits["maxHeight"].as_f64().unwrap_or(f64::INFINITY),
            pin(&s["constraints"]["horizontal"]),
            pin(&s["constraints"]["vertical"]),
            f64::from(sizing["width"] == "fill"),
            f64::from(sizing["height"] == "fill"),
            align(&cell["horizontal"]),
            align(&cell["vertical"]),
            cell["column"].as_f64().unwrap_or(0.),
            cell["row"].as_f64().unwrap_or(0.),
            cell["columnSpan"].as_f64().unwrap_or(1.),
            cell["rowSpan"].as_f64().unwrap_or(1.),
            start as f64,
            (layouts.len() - start) as f64,
        ]);
    }
    let output = layout_tree(&rows, &layouts, &mut |index, size, auto, wrap| {
        measure(&shapes[&nodes[index].id], size, auto, wrap).map_err(|_| SceneError::InvalidScene)
    })
    .map_err(|_| invalid())?;
    for (node, &[x, y, w, h, unpin, order]) in nodes.iter().zip(output.as_chunks::<6>().0) {
        let shape = &mut art["objects"][&node.id];
        let mut patch = json!({});
        for (name, value) in [("x", x), ("y", y), ("width", w), ("height", h)] {
            if shape[name].as_f64() != Some(value) {
                patch[name] = json!(value);
            }
        }
        if unpin != 0. {
            patch["scrollPosition"] = json!("scroll");
        }
        if patch.as_object().is_some_and(|p| !p.is_empty()) {
            apply_patch(shape, patch)?;
        }
        if order >= 0. {
            let siblings = if let Some(parent) = node.parent {
                &mut art["objects"][&nodes[parent].id]["children"]
            } else {
                &mut art["roots"]
            };
            *siblings.get_mut(order as usize).ok_or_else(invalid)? = Value::String(node.id.clone());
        }
    }
    Ok(())
}

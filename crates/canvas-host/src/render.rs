//! Render the pinned authored pose, excluding selection, comments, previews
//! and animation tracks. Coordinates are relative to the export rectangle.
use std::collections::HashMap;

mod bounds;

use ash_canvas_render::Scene;
use ash_canvas_render::Shape;
use ash_canvas_render::still;
use ash_canvas_render::vector;
use bounds::Extent;
use serde_json::Value;
use serde_json::json;

use crate::Document;
use crate::Error;
use crate::Mount;
use crate::Result;
use crate::package::composition;

fn style(s: &mut Value) {
    if s.get("textDecoration").is_none() && s.get("textLink").is_some() {
        s["textDecoration"] = json!("underline");
    }
    if let Some(v) = s["fontFeatures"].get("kern") {
        s["kerning"] = v.clone();
    }
    if let Some(v) = s["fontVariations"].get("wght") {
        s["weightAxis"] = v.clone();
    }
}

fn typography(s: &mut Value) {
    style(s);
    if s["textAutoResize"] == "width"
        && (s["sizing"]["width"] == "fill" || s["sizeLimits"].get("maxWidth").is_some())
    {
        s["textAutoResize"] = json!("height");
    }
    for run in s
        .get_mut("textRuns")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        style(&mut run["style"]);
    }
}

pub(super) fn measure(
    text: &Value,
    [w, h]: [f64; 2],
    auto: bool,
    wrap: bool,
) -> std::result::Result<[f64; 2], ash_canvas::Error> {
    let mut s = text.clone();
    s["width"] = json!(w);
    s["height"] = json!(h);
    if wrap {
        s["textAutoResize"] = json!("height");
    } else if auto {
        s["textAutoResize"] = json!("width");
    }
    typography(&mut s);
    let layer: Shape = serde_json::from_value(s).map_err(|_| ash_canvas::Error::InvalidDocument)?;
    let layout =
        ash_canvas_render::measure_text(&layer).map_err(|_| ash_canvas::Error::InvalidDocument)?;
    Ok([f64::from(layout.width), f64::from(layout.height)])
}

fn num(value: &Value) -> Result<f64> {
    value.as_f64().ok_or(Error::Invalid)
}

fn operand(objects: &Value, layer: &Value, depth: usize, rows: &mut Vec<f64>) -> Result<()> {
    if depth > 96 {
        return Err(Error::Invalid);
    }
    for key in ["x", "y", "width", "height", "rotation"] {
        rows.push(num(&layer[key])?);
    }
    if layer["visible"] == false {
        rows.push(-1.);
    } else if layer["kind"] == "group" {
        let op = match layer["booleanOperation"].as_str() {
            Some("subtract") => 2.,
            Some("intersect") => 3.,
            Some("exclude") => 4.,
            _ => 1.,
        };
        let children = layer["children"].as_array().ok_or(Error::Invalid)?;
        rows.extend([
            op,
            num(&layer["contentWidth"])?,
            num(&layer["contentHeight"])?,
            children.len() as f64,
        ]);
        for id in children {
            let item = &objects[id.as_str().ok_or(Error::Invalid)?];
            operand(objects, item, depth + 1, rows)?;
        }
    } else {
        vector::write_operand(layer, rows).map_err(|_| Error::Render)?;
    }
    Ok(())
}

fn boolean_paths(objects: &Value, layer: &Value) -> Result<Value> {
    let mut rows = Vec::new();
    operand(objects, layer, 0, &mut rows)?;
    let paths = ash_canvas_geometry::contours(&rows, false, &[]).map_err(|_| Error::Render)?;
    let bounds = [num(&layer["width"])?, num(&layer["height"])?];
    let d = vector::path_data(&paths, bounds).map_err(|_| Error::Render)?;
    Ok(json!([{"d":d}]))
}

fn visible(shape: &Value) -> bool {
    shape["visible"] != false && shape["opacity"].as_f64() != Some(0.)
}

fn layers(
    objects: &Value,
    keys: &[Value],
    measure_bounds: bool,
    depth: usize,
) -> Result<(Vec<Value>, Extent)> {
    if depth > 96 {
        return Err(Error::Invalid);
    }
    let mut output = vec![];
    let mut extents = Vec::new();
    for id in keys {
        let mut layer = objects[id.as_str().ok_or(Error::Invalid)?].clone();
        if !visible(&layer) {
            continue;
        }
        let fields = layer.as_object_mut().ok_or(Error::Invalid)?;
        for name in [
            "comments",
            "interactions",
            "motion",
            "scene",
            "speakerNotes",
        ] {
            fields.shift_remove(name);
        }
        let mut extent = Extent::layer(&mut layer)?;
        let angle = extent.frame.values()[4];
        match layer["kind"].as_str() {
            Some("path") => {
                layer["paths"] = if measure_bounds {
                    extent.path(&layer)?
                } else {
                    vector::paths(&layer).map_err(|_| Error::Render)?
                }
            }
            Some("group") if layer.get("booleanOperation").is_some() => {
                layer["paths"] = boolean_paths(objects, &layer)?;
                layer["kind"] = json!("path");
                layer.as_object_mut().unwrap().shift_remove("children");
            }
            Some("text") => {
                typography(&mut layer);
                if measure_bounds {
                    extent.text(&layer)?;
                }
            }
            Some("frame" | "group") => {
                let overflow = measure_bounds && layer["clip"] != true;
                let (children, bounds) = layers(
                    objects,
                    layer["children"].as_array().ok_or(Error::Invalid)?,
                    overflow,
                    depth + 1,
                )?;
                if overflow && !children.is_empty() {
                    extent.include(&layer, bounds)?;
                }
                layer["children"] = Value::Array(children);
            }
            _ => {}
        }
        if measure_bounds {
            extents.push((extent, angle));
        }
        output.push(layer);
    }
    Ok((output, Extent::union(extents.into_iter())))
}

impl Document {
    pub fn png(&self, mount: &Mount, frame: Option<&str>, scale: f64) -> Result<Vec<u8>> {
        if self.resource != mount.resource() || !scale.is_finite() || scale <= 0. || scale > 8. {
            return Err(Error::Invalid);
        }
        let file = self.store.checkpoint().manifest();
        let art = composition(&file)?;
        let mut roots = art["roots"].as_array().ok_or(Error::Invalid)?.clone();
        if let Some(id) = frame {
            roots.retain(|key| key == id);
            if roots.is_empty() {
                return Err(Error::MissingLayer);
            }
        }
        let objects = &art["objects"];
        let (mut children, extents) = layers(objects, &roots, true, 0)?;
        let [x, y, w, h] = extents.viewport();
        // Match canvasBitmapExport, including quarter-turn roundoff.
        let width = (w * scale).round().max(1.);
        let height = (h * scale).round().max(1.);
        if !w.is_finite()
            || !h.is_finite()
            || width * height > 32_000_000.
            || width > 16384.
            || height > 16384.
        {
            return Err(Error::TooLarge);
        }
        for layer in &mut children {
            layer["x"] = json!(num(&layer["x"])? - x);
            layer["y"] = json!(num(&layer["y"])? - y);
        }
        let root = json!({"kind":"group","id":"","x":0,"y":0,"rotation":0,"width":w,"height":h,"contentWidth":w,"contentHeight":h,"children":children});
        let scene = Scene::new(serde_json::from_value(root)?, w as f32, h as f32, None)
            .map_err(|_| Error::Render)?;
        let mut images = HashMap::new();
        let mut required = std::collections::HashSet::new();
        scene.visit_images(|_, key| {
            required.insert(key.to_string());
        });
        for asset in file["assets"].as_object().ok_or(Error::Invalid)?.values() {
            for version in asset["versions"].as_array().ok_or(Error::Media)? {
                let id = version["id"].as_str().ok_or(Error::Media)?;
                if required.remove(id) {
                    let bytes = mount.media(version["sha256"].as_str().ok_or(Error::Media)?)?;
                    images.insert(
                        id.to_string(),
                        still::decode(&bytes).map_err(|_| Error::Media)?,
                    );
                }
            }
        }
        if !required.is_empty() {
            return Err(Error::Media);
        }
        let pixels = still::draw(
            scene,
            width as u32,
            height as u32,
            &images,
            art["background"].as_str(),
        )
        .map_err(|_| Error::Render)?;
        let mut png = Vec::new();
        still::write_png(pixels, &mut png).map_err(|_| Error::Render)?;
        Ok(png)
    }
}

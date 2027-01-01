//! Bound tools see the same public fields and size limit in either host.
use serde_json::Value;
use serde_json::json;

use crate::Document;
use crate::Error;
use crate::Result;
use crate::package::composition;

pub struct Inspection {
    pub format: &'static str,
    pub content: String,
    pub revision: String,
}

fn subset(s: &Value, keys: &[&str]) -> Value {
    Value::Object(
        keys.iter()
            .filter_map(|&key| Some((key.into(), s.get(key)?.clone())))
            .collect(),
    )
}

fn layer(s: &Value, detail: bool) -> Value {
    let mut result = subset(
        s,
        &[
            "id", "name", "kind", "x", "y", "width", "height", "rotation", "visible", "locked",
            "opacity", "fill",
        ],
    );
    match s["kind"].as_str() {
        Some("image") => {
            result["assetId"] = s["assetId"].clone();
            result["assetVersionId"] = s["assetVersionId"].clone();
        }
        Some("text") => {
            result["text"] = s["text"].clone();
            result["font"] = s["fontSize"].clone();
            if let Some(font) = s.get("fontFamily") {
                result["fontFamily"] = font.clone();
            }
        }
        Some("frame" | "group") => {
            result["childCount"] = json!(s["children"].as_array().map(Vec::len))
        }
        _ => {}
    }
    if let Some(track) = s.get("motion") {
        result["motion"] = json!({"duration":track["duration"],"repeat":track["loop"]});
        if detail {
            result["motion"]["keyframes"] = track["keyframes"].clone();
        } else {
            result["motion"]["keyframeCount"] = json!(track["keyframes"].as_array().map(Vec::len));
        }
    }
    result
}

fn visible(shape: &Value) -> bool {
    shape["visible"] != false && shape["opacity"].as_f64() != Some(0.)
}

fn scene(shape: &Value, objects: &Value, position: usize) -> Result<Value> {
    let mut info = shape["scene"].clone();
    let map = info.as_object_mut().ok_or(Error::Invalid)?;
    map.shift_remove("portrait");
    if let Some(chart) = map.get_mut("chart") {
        *chart = subset(chart, &["kind", "headline", "link"]);
    }
    for key in ["id", "name", "locked", "fill"] {
        if let Some(v) = shape.get(key) {
            info[key] = v.clone();
        }
    }
    info["position"] = json!(position);
    info["visible"] = json!(visible(shape));
    let mut texts = vec![];
    let mut stack = vec![shape];
    while let Some(s) = stack.pop() {
        if s["kind"] == "text" {
            texts.push(subset(s, &["id", "text", "visible", "locked"]));
        }
        for child in s["children"].as_array().into_iter().flatten().rev() {
            stack.push(&objects[child.as_str().ok_or(Error::Invalid)?]);
        }
    }
    info["texts"] = Value::Array(texts);
    Ok(info)
}

fn motion(art: &Value, id: Option<&str>) -> Result<Option<Value>> {
    let objects = &art["objects"];
    let mut shots = vec![];
    let mut scenes = vec![];
    let mut others = vec![];
    let mut dimensions = None;
    for key in art["roots"].as_array().ok_or(Error::Invalid)? {
        let s = &objects[key.as_str().ok_or(Error::Invalid)?];
        if s["kind"] != "frame" || s.get("scene").is_none() {
            others.push(layer(s, false));
            continue;
        }
        if visible(s) {
            dimensions.get_or_insert_with(|| match s["scene"]["ratio"].as_str() {
                Some("16:9") => (json!(1280), json!(720)),
                Some("9:16") => (json!(720), json!(1280)),
                Some("1:1") => (json!(1080), json!(1080)),
                _ => (s["width"].clone(), s["height"].clone()),
            });
            shots.push([
                0.,
                s["scene"]["duration"].as_f64().ok_or(Error::Invalid)?,
                0.,
                0.,
            ]);
        }
        scenes.push(scene(s, objects, scenes.len() + 1)?);
    }
    if scenes.is_empty() {
        return Ok(None);
    }
    if let Some(key) = id {
        let s = objects.get(key).ok_or(Error::MissingLayer)?;
        let mut info = layer(s, true);
        for field in ["clip", "scene", "contentWidth", "contentHeight"] {
            if let Some(v) = s.get(field) {
                info[field] = v.clone();
            }
        }
        if let Some(children) = s["children"].as_array() {
            info["children"] = Value::Array(
                children
                    .iter()
                    .map(|id| layer(&objects[id.as_str().unwrap_or_default()], false))
                    .collect(),
            );
        }
        return Ok(Some(info));
    }
    ash_canvas::motion::cuts(&mut shots)?;
    let duration = shots.last().map_or(0., |s| s[0]);
    let (width, height) = dimensions.unwrap_or((json!(1280), json!(720)));
    Ok(Some(
        json!({"width":width,"height":height,"duration":duration,"scenes":scenes,"otherRoots":others}),
    ))
}

impl Document {
    pub fn inspect(&self, id: Option<&str>) -> Result<Inspection> {
        let mut file = self.store.checkpoint().manifest();
        let motion = if self.kind == "motion" {
            motion(composition(&file)?, id)?
        } else {
            None
        };
        let (format, content) = if let Some(value) = motion {
            ("ash-motion-json", value.to_string())
        } else {
            if id.is_some() {
                return Err(Error::MissingLayer);
            }
            let libraries = file
                .get_mut("resources")
                .and_then(|v| v.get_mut("libraries"))
                .and_then(Value::as_array_mut);
            let text = if let Some(items) = libraries
                && !items.is_empty()
            {
                items.retain(|v| v["enabled"] == true);
                for item in items {
                    *item = subset(item, &["id", "name", "version"]);
                }
                file.to_string()
            } else {
                self.content()
            };
            ("ash-canvas-json", text)
        };
        if content.len() > 512 * 1024 {
            return Err(Error::TooLarge);
        }
        Ok(Inspection {
            format,
            content,
            revision: self.revision(),
        })
    }
}

//! Tool intents operate on a private copy. Only host-resolved images and enabled
//! libraries are available to the batch. A rejected operation drops the whole copy.

mod design;
mod timing;

use serde::Deserialize;
use serde_json::Map;
use serde_json::Value;
use serde_json::json;
use thiserror::Error;

use super::validate_id;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fields {
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    rotation: Option<f64>,
    fill: Option<String>,
    // The tool schema can send all fields with null for the unchanged ones.
    text: Option<String>,
    font: Option<f64>,
}

#[derive(Debug, Error, Eq, PartialEq)]
#[error("edit[{index}].{reason}")]
pub struct ToolError {
    pub index: usize,
    pub reason: &'static str,
}

type Result<T> = std::result::Result<T, &'static str>;
const INVALID: &str = "invalidObject";

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Design,
    Whiteboard,
    Slides,
    Motion,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Operation {
    Add {
        id: String,
        parent: Option<String>,
        shape: Addition,
    },
    Remove {
        id: String,
    },
    Update {
        id: String,
        fields: Fields,
    },
    BindDesign(design::Binding),
    Motion {
        id: String,
        duration: Option<u32>,
        repeat: Option<bool>,
        keyframes: Option<Vec<Value>>,
    },
    ClearMotion {
        id: String,
    },
    SlideExit(timing::Exit),
    Scene {
        id: String,
        name: Option<String>,
        duration: Option<u32>,
        position: Option<usize>,
        caption: Option<String>,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Addition {
    Rectangle {
        bounds: Bounds,
        fill: String,
    },
    Ellipse {
        bounds: Bounds,
        fill: String,
    },
    Frame {
        bounds: Bounds,
        fill: String,
        clip: bool,
    },
    Text {
        bounds: Bounds,
        fill: String,
        text: String,
        font: f64,
    },
    LibraryImage {
        bounds: Bounds,
        asset: String,
    },
}

struct Draft {
    kind: Kind,
    roots: Vec<Value>,
    objects: Map<String, Value>,
    assets: Map<String, Value>,
    images: Value,
    resources: Value,
}

fn remove_field(value: &mut Value, key: &str) {
    if let Some(map) = value.as_object_mut() {
        map.shift_remove(key);
    }
}

fn update(shape: &mut Value, fields: Fields) -> Result<()> {
    if shape["kind"] != "text" && (fields.text.is_some() || fields.font.is_some()) {
        return Err(INVALID);
    }
    let transform = |node: &Value| -> Result<_> {
        Ok([
            node["x"].as_f64().ok_or(INVALID)?,
            node["y"].as_f64().ok_or(INVALID)?,
            node["rotation"].as_f64().ok_or(INVALID)?,
        ])
    };
    let previous = transform(shape)?;
    for (key, next) in [
        ("x", fields.x),
        ("y", fields.y),
        ("rotation", fields.rotation),
        ("width", fields.width),
        ("height", fields.height),
        ("fontSize", fields.font),
    ] {
        let Some(next) = next else {
            continue;
        };
        let old = shape[key].as_f64().ok_or(INVALID)?;
        if next == old {
            continue;
        }
        if matches!(key, "width" | "height" | "fontSize") {
            if next <= 0.0 {
                return Err(INVALID);
            }
            if let Some(bindings) = shape.get_mut("bindings") {
                remove_field(bindings, key);
            }
            if key == "fontSize"
                && let Some(styles) = shape.get_mut("styleBindings")
            {
                remove_field(styles, "text");
            }
        }
        shape[key] = json!(next);
    }
    let current = transform(shape)?;
    if let Some(motion) = shape.get_mut("motion") {
        super::translate_motion(motion, previous, current).map_err(|_| INVALID)?;
    }
    for (key, next) in [("fill", fields.fill), ("text", fields.text)] {
        if let Some(next) = next
            && shape[key] != next
        {
            if let Some(bindings) = shape.get_mut("bindings") {
                remove_field(bindings, key);
            }
            if key == "fill"
                && let Some(styles) = shape.get_mut("styleBindings")
            {
                remove_field(styles, key);
            }
            if key == "text" {
                let runs = super::replace_text_runs(
                    shape["text"].as_str().ok_or(INVALID)?,
                    &next,
                    shape["textRuns"].as_array().map_or(&[], Vec::as_slice),
                )
                .map_err(|_| INVALID)?;
                shape["textRuns"] = Value::Array(runs);
            }
            shape[key] = Value::String(next);
        }
    }
    Ok(())
}

impl Draft {
    fn add(&mut self, id: String, parent: Option<String>, shape: Addition) -> Result<()> {
        if validate_id(&id).is_err() || self.objects.contains_key(&id) {
            return Err(INVALID);
        }
        let (kind, bounds, fill, extra) = match shape {
            Addition::Rectangle { bounds, fill } => ("rectangle", bounds, fill, json!({})),
            Addition::Ellipse { bounds, fill } => ("ellipse", bounds, fill, json!({})),
            Addition::Frame { bounds, fill, clip } => {
                ("frame", bounds, fill, json!({"clip":clip,"children":[]}))
            }
            Addition::Text {
                bounds,
                fill,
                text,
                font,
            } => ("text", bounds, fill, json!({"text":text,"fontSize":font})),
            Addition::LibraryImage { bounds, asset } => {
                if self.kind == Kind::Slides
                    && !parent
                        .as_ref()
                        .and_then(|p| self.objects.get(p))
                        .is_some_and(|node| node["kind"] == "frame")
                {
                    return Err(INVALID);
                }
                let image = self
                    .images
                    .get(&asset)
                    .filter(|v| v["id"] == asset)
                    .ok_or(INVALID)?;
                let version = image["versions"].get(0).ok_or(INVALID)?;
                if let Some(old) = self.assets.get(&asset) {
                    if !old["versions"].as_array().is_some_and(|versions| {
                        versions
                            .iter()
                            .any(|v| v["id"] == version["id"] && v["sha256"] == version["sha256"])
                    }) {
                        return Err(INVALID);
                    }
                } else {
                    self.assets.insert(asset.clone(), image.clone());
                }
                (
                    "image",
                    bounds,
                    "#ffffff".into(),
                    json!({"assetId":asset,"assetVersionId":version["id"],"crop":{"x":0,"y":0,"width":1,"height":1}}),
                )
            }
        };
        if bounds.width <= 0.0 || bounds.height <= 0.0 {
            return Err(INVALID);
        }
        let mut node = json!({"id":id,"x":bounds.x,"y":bounds.y,"width":bounds.width,"height":bounds.height,"rotation":0,"fill":fill,"kind":kind});
        node.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let siblings = if let Some(parent) = parent {
            self.objects
                .get_mut(&parent)
                .and_then(|p| p.get_mut("children"))
                .and_then(Value::as_array_mut)
                .ok_or(INVALID)?
        } else {
            &mut self.roots
        };
        siblings.push(json!(id));
        self.objects.insert(id, node);
        Ok(())
    }

    fn remove(&mut self, id: String) -> Result<()> {
        let owner = if self.roots.iter().any(|v| *v == id) {
            &mut self.roots
        } else {
            self.objects
                .values_mut()
                .filter_map(|o| o.get_mut("children")?.as_array_mut())
                .find(|children| children.iter().any(|v| *v == id))
                .ok_or(INVALID)?
        };
        owner.retain(|v| *v != id);
        let mut pending = vec![id];
        while let Some(key) = pending.pop() {
            let object = self.objects.shift_remove(&key).ok_or(INVALID)?;
            for child in object["children"].as_array().into_iter().flatten() {
                pending.push(child.as_str().ok_or(INVALID)?.to_owned());
            }
        }
        Ok(())
    }

    fn apply(&mut self, edit: Operation) -> Result<()> {
        let objects = &mut self.objects;
        match edit {
            Operation::Add { id, parent, shape } => self.add(id, parent, shape),
            Operation::Remove { id } => self.remove(id),
            Operation::Update { id, fields } => {
                update(objects.get_mut(&id).ok_or(INVALID)?, fields)
            }
            Operation::BindDesign(binding) => {
                if !matches!(self.kind, Kind::Design | Kind::Slides) {
                    return Err(INVALID);
                }
                binding.apply(
                    objects.get_mut(&binding.id).ok_or(INVALID)?,
                    &self.resources,
                )
            }
            Operation::Motion {
                id,
                duration,
                repeat,
                keyframes,
            } => {
                let shape = objects.get_mut(&id).ok_or(INVALID)?;
                let motion = &mut shape["motion"];
                if let Some(v) = duration {
                    motion["duration"] = json!(v);
                }
                if let Some(v) = repeat {
                    motion["loop"] = json!(v);
                }
                if let Some(v) = keyframes {
                    motion["keyframes"] = Value::Array(v);
                }
                if motion["duration"].is_null()
                    || motion["loop"].is_null()
                    || motion["keyframes"].is_null()
                {
                    return Err("incompleteMotion");
                }
                Ok(())
            }
            Operation::ClearMotion { id } => {
                remove_field(objects.get_mut(&id).ok_or(INVALID)?, "motion");
                Ok(())
            }
            Operation::SlideExit(exit) => exit.apply(
                objects.get_mut(&exit.id).ok_or(INVALID)?,
                self.kind == Kind::Slides,
            ),
            Operation::Scene {
                id,
                name,
                duration,
                position,
                caption,
            } => self.scene(id, name, duration, position, caption),
        }
    }
}

/// Generate a candidate for the common resolution and commit path. Never publish a partial batch.
pub fn plan_tools(
    kind: &str,
    input: &str,
    edits: &str,
    images: &str,
) -> std::result::Result<String, ToolError> {
    let file = serde_json::from_str(input).map_err(|_| BAD_INPUT)?;
    plan(kind, file, edits, images)
}

const BAD_INPUT: ToolError = ToolError {
    index: 0,
    reason: INVALID,
};

pub(super) fn plan(
    kind: &str,
    mut manifest: Value,
    edits: &str,
    images: &str,
) -> std::result::Result<String, ToolError> {
    let invalid = |_| BAD_INPUT;
    let kind: Kind = serde_json::from_value(json!(kind)).map_err(invalid)?;
    let items: Vec<&serde_json::value::RawValue> = serde_json::from_str(edits).map_err(invalid)?;
    let artifact = manifest["artifactOrder"][0]
        .as_str()
        .ok_or(BAD_INPUT)?
        .to_owned();
    let table = |value: &mut Value| match value.take() {
        Value::Object(table) => Ok(table),
        _ => Err(BAD_INPUT),
    };
    let resources = manifest
        .get_mut("resources")
        .map(Value::take)
        .unwrap_or_default();
    let assets = table(manifest.get_mut("assets").ok_or(BAD_INPUT)?)?;
    let composition = manifest
        .get_mut("artifacts")
        .and_then(|v| v.get_mut(&artifact))
        .ok_or(BAD_INPUT)?;
    let mut draft = Draft {
        kind,
        roots: serde_json::from_value(composition.get_mut("roots").ok_or(BAD_INPUT)?.take())
            .map_err(invalid)?,
        objects: table(composition.get_mut("objects").ok_or(BAD_INPUT)?)?,
        assets,
        resources,
        images: serde_json::from_str(images).map_err(invalid)?,
    };
    if draft.roots.iter().any(|id| {
        id.as_str()
            .is_none_or(|key| !draft.objects.contains_key(key))
    }) || draft.objects.values().any(|shape| !shape.is_object())
    {
        return Err(BAD_INPUT);
    }
    for (index, item) in items.into_iter().enumerate() {
        let operation = serde_json::from_str(item.get()).map_err(|_| ToolError {
            index,
            reason: INVALID,
        })?;
        draft
            .apply(operation)
            .map_err(|reason| ToolError { index, reason })?;
    }
    if composition
        .get("coverFrameId")
        .is_some_and(|cover| !draft.roots.contains(cover))
    {
        remove_field(composition, "coverFrameId");
    }
    composition["roots"] = Value::Array(draft.roots);
    composition["objects"] = Value::Object(draft.objects);
    manifest["assets"] = Value::Object(draft.assets);
    if !draft.resources.is_null() {
        manifest["resources"] = draft.resources;
    }
    Ok(manifest.to_string())
}

//! Tool intents operate on a private copy. Only host-resolved images and enabled
//! libraries are available to the batch. A rejected operation drops the whole copy.

mod design;
mod prototype;
mod timing;

use std::collections::HashMap;
use std::collections::HashSet;

use serde::Deserialize;
use serde_json::Map;
use serde_json::Value;
use serde_json::json;
use thiserror::Error;

use super::file::Root;
use super::file::valid_color;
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
    Artboard {
        id: String,
        name: Option<String>,
        flow: Option<String>,
    },
    Interaction(prototype::Rule),
    RemoveInteraction {
        id: String,
        rule: String,
    },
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
    locked: HashSet<String>,
    inherited: HashSet<String>,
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
    if (shape["kind"] != "text" && (fields.text.is_some() || fields.font.is_some()))
        || fields
            .fill
            .as_deref()
            .is_some_and(|color| !valid_color(color))
    {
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
    let [width, height] =
        super::manual_size(shape, fields.width, fields.height).map_err(|_| INVALID)?;
    for (key, next) in [
        ("x", fields.x),
        ("y", fields.y),
        ("rotation", fields.rotation),
        ("width", width),
        ("height", height),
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
    fn new(kind: &str, images: &str) -> std::result::Result<Self, ToolError> {
        Ok(Self {
            kind: serde_json::from_value(json!(kind)).map_err(|_| BAD_INPUT)?,
            images: serde_json::from_str(images).map_err(|_| BAD_INPUT)?,
            roots: Vec::new(),
            objects: Map::new(),
            locked: HashSet::new(),
            inherited: HashSet::new(),
            assets: Map::new(),
            resources: Value::Null,
        })
    }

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
        if bounds.width <= 0.0
            || bounds.height <= 0.0
            || !valid_color(&fill)
            || extra["fontSize"].as_f64().is_some_and(|font| font <= 0.)
        {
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
        let target = Removals::default().mark(&id, |child| {
            self.objects.values().find(|object| {
                object["children"]
                    .as_array()
                    .is_some_and(|children| children.iter().any(|key| key == child))
            })
        })?;
        let owner = if self.roots.iter().any(|v| *v == target) {
            &mut self.roots
        } else {
            self.objects
                .values_mut()
                .filter_map(|o| o.get_mut("children")?.as_array_mut())
                .find(|children| children.iter().any(|v| *v == target))
                .ok_or(INVALID)?
        };
        owner.retain(|v| *v != target);
        let mut pending = vec![target];
        while let Some(key) = pending.pop() {
            let object = self.objects.shift_remove(&key).ok_or(INVALID)?;
            self.locked.remove(&key);
            self.inherited.remove(&key);
            for child in object["children"].as_array().into_iter().flatten() {
                pending.push(child.as_str().ok_or(INVALID)?.to_owned());
            }
        }
        Ok(())
    }

    fn run(&mut self, items: Vec<Operation>) -> std::result::Result<(), ToolError> {
        let mut links = Vec::new();
        for (index, operation) in items.into_iter().enumerate() {
            if let Operation::Interaction(rule) = &operation {
                links.push((index, rule.id.clone(), rule.rule.clone()));
            }
            self.apply(operation)
                .map_err(|reason| ToolError { index, reason })?;
        }
        self.validate_links(&links)
    }

    fn apply(&mut self, edit: Operation) -> Result<()> {
        let target = match &edit {
            Operation::Add { parent, .. } => parent.as_ref(),
            Operation::BindDesign(binding) => Some(&binding.id),
            Operation::Interaction(rule) => Some(&rule.id),
            Operation::SlideExit(exit) => Some(&exit.id),
            Operation::Update { id, .. }
            | Operation::Artboard { id, .. }
            | Operation::RemoveInteraction { id, .. }
            | Operation::Remove { id }
            | Operation::Motion { id, .. }
            | Operation::ClearMotion { id }
            | Operation::Scene { id, .. } => Some(id),
        };
        if target.is_some_and(|id| self.locked.contains(id)) {
            return Err("lockedLayer");
        }
        // An instance permits property overrides, but its source owns the child list.
        match &edit {
            Operation::Remove { id } if self.inherited.contains(id) => return Err(INVALID),
            Operation::Add {
                parent: Some(id), ..
            } if self.inherited.contains(id)
                || self
                    .objects
                    .get(id)
                    .is_some_and(|layer| layer.get("instance").is_some()) =>
            {
                return Err(INVALID);
            }
            _ => {}
        }
        let objects = &mut self.objects;
        match edit {
            Operation::Add { id, parent, shape } => self.add(id, parent, shape),
            Operation::Remove { id } => self.remove(id),
            Operation::Artboard { id, name, flow } => self.artboard(&id, name, flow),
            Operation::Interaction(rule) => rule.apply(self),
            Operation::RemoveInteraction { id, rule } => self.remove_interaction(&id, &rule),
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
    candidate(kind, file, edits, images).map(|value| value.to_string())
}

pub(super) fn candidate(
    kind: &str,
    file: Value,
    edits: &str,
    images: &str,
) -> std::result::Result<Value, ToolError> {
    plan(Draft::new(kind, images)?, file, operations(edits)?)
}

const BAD_INPUT: ToolError = ToolError {
    index: 0,
    reason: INVALID,
};

fn operations(edits: &str) -> std::result::Result<Vec<Operation>, ToolError> {
    let items: Vec<&serde_json::value::RawValue> =
        serde_json::from_str(edits).map_err(|_| BAD_INPUT)?;
    items
        .into_iter()
        .enumerate()
        .map(|(index, item)| {
            serde_json::from_str(item.get()).map_err(|_| ToolError {
                index,
                reason: INVALID,
            })
        })
        .collect()
}

/// Track deleted siblings in a private batch. The last deletion also removes an
/// empty group, recursively. A frame can remain empty. The mixed interpreter
/// applies each deletion immediately, so it starts with fresh counts.
#[derive(Default)]
struct Removals {
    ids: HashSet<String>,
    counts: HashMap<String, usize>,
}

impl Removals {
    fn mark<'a>(&mut self, id: &str, parent: impl Fn(&str) -> Option<&'a Value>) -> Result<String> {
        let mut target = id.to_owned();
        loop {
            if !self.ids.insert(target.clone()) {
                return Err(INVALID);
            }
            let Some(owner) = parent(&target) else { break };
            if owner["kind"] != "group" {
                break;
            }
            let key = owner["id"].as_str().ok_or(INVALID)?;
            let count = self.counts.entry(key.to_owned()).or_default();
            *count += 1;
            if *count < owner["children"].as_array().ok_or(INVALID)?.len() {
                break;
            }
            target = key.to_owned();
        }
        Ok(target)
    }

    fn remove(&mut self, root: &Root, id: &str) -> Result<()> {
        if !root.contains(id) {
            return Err(INVALID);
        }
        if root.locked(id, true) {
            return Err("lockedLayer");
        }
        let mut owner = root.parent(id);
        while let Some(parent) = owner {
            let key = parent["id"].as_str().ok_or(INVALID)?;
            if self.ids.contains(key) || parent.get("instance").is_some() {
                return Err(INVALID);
            }
            owner = root.parent(key);
        }
        self.mark(id, |key| root.parent(key))?;
        Ok(())
    }
}

/// Pure deletions and leaf updates need only the affected IDs or replacement
/// records. Mixed batches and library changes use the full ordered draft.
pub(super) fn plan_live(
    root: &Root,
    kind: &str,
    edits: &str,
    images: &str,
    resources: Option<&str>,
) -> std::result::Result<String, crate::Error> {
    let items = operations(edits)?;
    let draft = Draft::new(kind, images)?;
    if resources.is_none()
        && items
            .iter()
            .all(|item| matches!(item, Operation::Remove { .. }))
    {
        let mut removed = Removals::default();
        for (index, item) in items.iter().enumerate() {
            if let Operation::Remove { id } = item {
                removed
                    .remove(root, id)
                    .map_err(|reason| ToolError { index, reason })?;
            }
        }
        return Ok(json!({"removed":removed.ids}).to_string());
    }
    if resources.is_none()
        && items
            .iter()
            .all(|item| matches!(item, Operation::Update { id, .. } if root.leaf(id).is_some()))
    {
        return Ok(leaf_updates(root, draft, items)?.to_string());
    }
    let mut file = root.manifest();
    if let Some(input) = resources {
        file["resources"] = serde_json::from_str(input).map_err(|_| super::invalid())?;
        Root::resolve_libraries(&mut file, true)?;
    }
    Ok(plan(draft, file, items)?.to_string())
}

fn leaf_updates(
    root: &Root,
    mut draft: Draft,
    items: Vec<Operation>,
) -> std::result::Result<Value, ToolError> {
    for item in &items {
        if let Operation::Update { id, .. } = item
            && !draft.objects.contains_key(id)
        {
            let layer = root.leaf(id).ok_or(BAD_INPUT)?;
            if root.locked(id, true) {
                draft.locked.insert(id.clone());
            }
            draft.objects.insert(id.clone(), layer.materialize());
        }
    }
    draft.run(items)?;
    // A batch may touch the same ID repeatedly and in any order. The store
    // accepts each final record once, in document order.
    let mut layers: Vec<_> = draft.objects.into_iter().collect();
    layers.sort_unstable_by_key(|(id, _)| root.slot(id));
    Ok(Value::Array(
        layers.into_iter().map(|(_, layer)| layer).collect(),
    ))
}

impl<T> super::Store<T> {
    /// An independent board needs no layout, library or connector pass for
    /// position-only leaf edits. All other batches use the complete resolver.
    pub fn position_changes(
        &self,
        base: &str,
        kind: &str,
        edits: &str,
        images: &str,
    ) -> std::result::Result<Option<Value>, crate::Error> {
        self.check(base)?;
        let root = &self.current.root;
        if root.mode() != kind {
            return Err(super::invalid());
        }
        let items = operations(edits)?;
        if items.is_empty() || !items.iter().all(|op| matches!(op,
            Operation::Update { id, fields: Fields {
                width: None, height: None, rotation: None, fill: None, text: None, font: None, x: _, y: _,
            } } if root.leaf(id).is_some()
        )) || !self.independent_positions() {
            return Ok(None);
        }
        Ok(Some(leaf_updates(root, Draft::new(kind, images)?, items)?))
    }
}

fn descendants<'a>(objects: &'a Map<String, Value>, mut pending: Vec<&'a str>) -> HashSet<String> {
    let mut seen = HashSet::new();
    while let Some(id) = pending.pop() {
        if seen.insert(id.to_owned())
            && let Some(layer) = objects.get(id)
        {
            pending.extend(
                layer["children"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str),
            );
        }
    }
    seen
}

fn plan(
    mut draft: Draft,
    mut manifest: Value,
    items: Vec<Operation>,
) -> std::result::Result<Value, ToolError> {
    let invalid = |_| BAD_INPUT;
    let artifact = manifest["artifactOrder"][0]
        .as_str()
        .ok_or(BAD_INPUT)?
        .to_owned();
    let table = |value: &mut Value| match value.take() {
        Value::Object(table) => Ok(table),
        _ => Err(BAD_INPUT),
    };
    draft.resources = manifest
        .get_mut("resources")
        .map(Value::take)
        .unwrap_or_default();
    draft.assets = table(manifest.get_mut("assets").ok_or(BAD_INPUT)?)?;
    let composition = manifest
        .get_mut("artifacts")
        .and_then(|v| v.get_mut(&artifact))
        .ok_or(BAD_INPUT)?;
    draft.objects = table(composition.get_mut("objects").ok_or(BAD_INPUT)?)?;
    draft.roots = serde_json::from_value(composition.get_mut("roots").ok_or(BAD_INPUT)?.take())
        .map_err(invalid)?;
    let mut locked = Vec::new();
    let mut inherited = Vec::new();
    for (id, layer) in &draft.objects {
        if layer["locked"] == true {
            locked.push(id.as_str());
        }
        if layer.get("instance").is_some() {
            inherited.extend(
                layer["children"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str),
            );
        }
    }
    draft.locked = descendants(&draft.objects, locked);
    draft.inherited = descendants(&draft.objects, inherited);
    if draft.roots.iter().any(|id| {
        id.as_str()
            .is_none_or(|key| !draft.objects.contains_key(key))
    }) || draft.objects.values().any(|shape| !shape.is_object())
    {
        return Err(BAD_INPUT);
    }
    draft.run(items)?;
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
    Ok(manifest)
}

//! Lossless v2 persistence for resolved Ash documents, including embedded libraries.
//! Store the ordered object table separately so history can share unchanged layers.

pub(super) mod binary;
mod document;
mod edit;
mod modes;
mod selection;
mod vector;

use std::collections::HashMap;
use std::collections::HashSet;
use std::sync::Arc;
use std::sync::Weak;

use serde::Serialize;
use serde::Serializer;
use serde::ser::SerializeMap;
use serde_json::Map;
use serde_json::Value;
use serde_json::json;

use super::codec;
use super::path::PackedPath;
use super::validate_id;
use crate::Error;
use crate::scene::Frame;
use crate::scene::FrameTree;
use crate::scene::Kind;
use crate::scene::Node;
use crate::scene::Region;
use crate::scene::Scene;
use crate::scene::SceneError;

use super::invalid;

// Keep plain geometry typed through save. Only a tool inspecting a leaf or
// building a full draft needs an editable JSON object for it.
#[derive(PartialEq)]
pub(super) enum Layer {
    Primitive {
        id: String,
        kind: &'static str,
        fill: String,
        frame: [f64; 5],
    },
    Rich(Value),
    Path(PackedPath),
}

impl Layer {
    fn frame(&self) -> Result<Frame, Error> {
        match self {
            Self::Primitive { frame, .. } => Ok((*frame).into()),
            Self::Path(path) if let Some(header) = path.header() => {
                Ok(header.frame.each_ref().map(|n| n.as_f64().unwrap()).into())
            }
            _ => coordinates(self.record().ok_or_else(invalid)?)
                .map(Frame::from)
                .ok_or_else(invalid),
        }
    }

    fn id(&self) -> &str {
        match self {
            Self::Primitive { id, .. } => id,
            Self::Rich(shape) => shape["id"].as_str().unwrap(),
            Self::Path(path) => path
                .header()
                .map_or_else(|| path.fields()["id"].as_str().unwrap(), |h| &h.id),
        }
    }

    fn kind(&self) -> &str {
        match self {
            Self::Primitive { kind, .. } => kind,
            Self::Rich(shape) => shape["kind"].as_str().unwrap(),
            Self::Path(_) => "path",
        }
    }

    // Compact leaves never own children, locks, pages or special effects.
    // Do not expand their maps for queries about those optional fields.
    fn record(&self) -> Option<&Value> {
        match self {
            Self::Primitive { .. } => None,
            Self::Rich(shape) => Some(shape),
            Self::Path(path) => path.header().is_none().then(|| path.fields()),
        }
    }

    pub(super) fn materialize(&self) -> Value {
        match self {
            Self::Primitive { .. } | Self::Path(_) => {
                serde_json::to_value(self).expect("finite canvas geometry")
            }
            Self::Rich(shape) => shape.clone(),
        }
    }
}

impl Serialize for Layer {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Rich(shape) => shape.serialize(serializer),
            Self::Path(path) => path.serialize(serializer),
            Self::Primitive {
                id,
                kind,
                fill,
                frame,
            } => {
                let mut map = serializer.serialize_map(Some(8))?;
                map.serialize_entry("id", id)?;
                for (name, value) in ["x", "y", "width", "height", "rotation"]
                    .into_iter()
                    .zip(frame)
                {
                    map.serialize_entry(name, &codec::Coordinate(*value))?;
                }
                map.serialize_entry("fill", fill)?;
                map.serialize_entry("kind", kind)?;
                map.end()
            }
        }
    }
}

#[derive(Clone)]
pub(super) struct Root {
    header: Arc<Value>,
    layers: Vec<Arc<Layer>>,
    // Reuse the ownership check's lookup table for all writes with stable topology.
    index: Arc<Index>,
}

// Ownership is derived from the ordered records. Comparing the index again
// would walk every ID, even if an edit reused the whole table.
impl PartialEq for Root {
    fn eq(&self, other: &Self) -> bool {
        self.header == other.header && self.same_layers(other, Layer::eq)
    }
}

struct Index {
    // The source directory outlives any one resident window. Only sparse
    // roots retain it, and stable leaf edits share the same index.
    directory: Option<Arc<binary::Directory>>,
    slots: HashMap<String, usize>,
    parents: Vec<Option<usize>>,
}

impl Index {
    fn register(&mut self, id: &str, parent: Option<usize>) -> Result<(), Error> {
        validate_id(id)?;
        if self
            .slots
            .insert(id.to_owned(), self.parents.len())
            .is_some()
        {
            return Err(Error::InvalidOwnership);
        }
        self.parents.push(parent);
        Ok(())
    }
}

/// Retain only the last write's rich records. A weak pointer is an exact
/// identity check without keeping a removed layer or history root alive.
#[derive(Default)]
pub(super) struct TableCache {
    entries: Vec<(Weak<Layer>, Box<[u8]>)>,
}

impl TableCache {
    fn write(&mut self, writer: &mut codec::Writer, layers: &[Arc<Layer>]) {
        let mut slot = 0;
        for layer in layers {
            if let Layer::Primitive {
                id,
                kind,
                fill,
                frame,
            } = layer.as_ref()
            {
                writer.primitive(id, kind, fill, *frame);
                continue;
            }
            if slot == self.entries.len() {
                self.entries.push((Weak::new(), Box::default()));
            }
            let (saved, bytes) = &mut self.entries[slot];
            let current = Arc::downgrade(layer);
            if saved.ptr_eq(&current) {
                writer.reuse(layer.id(), bytes);
            } else {
                *saved = current;
                *bytes = writer.layer(layer.id(), layer).into();
            }
            slot += 1;
        }
        self.entries.truncate(slot);
    }
}

// Compare persisted bytes only for records with different identities. A
// packed path can be edited back to its original values as an ordinary
// record. Value equality alone also ignores the order of object fields.
fn same_layer_bytes(a: &Layer, b: &Layer) -> bool {
    if let (Layer::Path(left), Layer::Path(right)) = (a, b)
        && left.shares_geometry(right)
    {
        return codec::Writer::same_value(left.fields(), right.fields());
    }
    codec::Writer::same_value(a, b)
}

impl super::Checkpoint {
    /// Layout, bindings and connectors can adjust a few records at open.
    /// Preserve the other layers and their shared control buffers.
    pub fn with_layers(&self, changes: &str) -> Result<Self, Error> {
        Ok(Self(Arc::new(self.0.with_layers(changes)?)))
    }

    pub fn bind_paths(&self, frames: &mut FrameTree) {
        frames.paths = self.0.shared_paths();
    }

    /// Construct in ownership order without a host frame table. Boolean
    /// operands and paths needing host stroke outlines use the pane builder.
    pub fn scene(&self) -> Result<Option<Scene>, SceneError> {
        self.scene_with_outlines(Vec::new())
    }

    pub fn mixed_scene(&self, extras: &str, data: &[f64]) -> Result<Option<Scene>, SceneError> {
        self.scene_with_outlines(Scene::outlines(extras, data)?)
    }

    fn scene_with_outlines(
        &self,
        outlines: Vec<(usize, Arc<[Region]>)>,
    ) -> Result<Option<Scene>, SceneError> {
        let mut outlines = outlines.into_iter().peekable();
        let root = &self.0;
        let mut nodes = Vec::with_capacity(root.layers.len());
        for (slot, layer) in root.layers.iter().enumerate() {
            let fields = layer.record();
            let frame = layer.frame().map_err(|_| SceneError::InvalidScene)?;
            let kind = match layer.kind() {
                "rectangle" => Kind::Rectangle,
                "ellipse" => Kind::Ellipse,
                "image" => Kind::Image,
                "text" => Kind::Text,
                "frame" => Kind::Frame,
                "group" if fields.is_none_or(|v| v.get("booleanOperation").is_none()) => {
                    Kind::Group
                }
                "path" => Kind::Path,
                _ => return Ok(None),
            };
            let regions = if let Some((_, regions)) =
                outlines.next_if(|(i, _)| *i == slot && kind == Kind::Path)
            {
                Some(regions)
            } else if kind == Kind::Path {
                let Layer::Path(path) = layer.as_ref() else {
                    return Ok(None);
                };
                let Some(region) = path.region() else {
                    return Ok(None);
                };
                Some(Arc::from([region]))
            } else {
                None
            };
            nodes.push(Node {
                kind,
                frame,
                parent: root.index.parents[slot],
                content_width: if kind == Kind::Group {
                    fields.and_then(|v| v["contentWidth"].as_f64())
                } else {
                    None
                },
                hidden: fields.is_some_and(|v| v["visible"] == false),
                locked: fields.is_some_and(|v| v["locked"] == true),
                clip: kind == Kind::Frame && fields.is_some_and(|v| v["clip"] == true),
                atomic: kind == Kind::Frame
                    && fields.is_some_and(|v| {
                        v.get("instance").is_some() || v["component"]["kind"] == "main"
                    }),
                regions,
                reuse_regions: false,
            });
        }
        if outlines.next().is_some() {
            return Err(SceneError::InvalidScene);
        }
        Scene::build(nodes, None).map(Some)
    }
}

impl Root {
    fn same_layers(&self, other: &Self, equal: impl Fn(&Layer, &Layer) -> bool) -> bool {
        self.layers.len() == other.layers.len()
            && self
                .layers
                .iter()
                .zip(&other.layers)
                .all(|(a, b)| Arc::ptr_eq(a, b) || equal(a, b))
    }

    pub(super) fn same_file(&self, other: &Self) -> bool {
        self.same_layers(other, same_layer_bytes)
            && (Arc::ptr_eq(&self.header, &other.header)
                || codec::Writer::same_value(self.header.as_ref(), other.header.as_ref()))
    }

    pub(super) fn shared_paths(&self) -> Vec<(usize, Arc<[Region]>)> {
        self.layers
            .iter()
            .enumerate()
            .filter_map(|(slot, layer)| {
                let Layer::Path(path) = layer.as_ref() else {
                    return None;
                };
                Some((slot, Arc::from([path.region()?])))
            })
            .collect()
    }

    pub fn id(&self) -> &str {
        self.header["documentId"].as_str().unwrap()
    }

    pub fn artifact(&self) -> &str {
        self.header["artifactOrder"][0].as_str().unwrap()
    }

    pub(super) fn mode(&self) -> &'static str {
        super::schema::artifact_mode(&self.header["artifacts"][self.artifact()])
    }

    pub(super) fn slot(&self, id: &str) -> Option<usize> {
        self.index.slots.get(id).copied()
    }

    pub fn pages(&self) -> impl Iterator<Item = u32> + '_ {
        self.layers.iter().filter_map(|item| {
            item.record()?["sourcePage"]
                .as_u64()
                .and_then(|i| i.try_into().ok())
        })
    }

    pub(super) fn encode(&self, mut cache: Option<&mut TableCache>) -> String {
        let artifact = self.artifact();
        codec::Writer::encode(|writer| {
            for (key, value) in self.header.as_object().unwrap() {
                if key == "artifacts" {
                    writer.object_field(key, |writer| {
                        writer.object_field(artifact, |writer| {
                            for (name, field) in value[artifact].as_object().unwrap() {
                                writer.field(name, field);
                            }
                            writer.object_field("objects", |writer| {
                                self.write_layers(writer, cache.take())
                            });
                        });
                    });
                } else {
                    writer.field(key, value);
                }
            }
        })
    }

    fn write_layers(&self, writer: &mut codec::Writer, cache: Option<&mut TableCache>) {
        if let Some(cache) = cache {
            cache.write(writer, &self.layers);
        } else {
            for layer in &self.layers {
                writer.field(layer.id(), layer);
            }
        }
    }

    pub(super) fn locked(&self, id: &str, include_self: bool) -> bool {
        let Some(&slot) = self.index.slots.get(id) else {
            return true;
        };
        let mut current = if include_self {
            Some(slot)
        } else {
            self.index.parents[slot]
        };
        while let Some(i) = current {
            if self.layers[i]
                .record()
                .is_some_and(|shape| shape["locked"] == true)
            {
                return true;
            }
            current = self.index.parents[i];
        }
        false
    }

    pub(super) fn link_layers(&self) -> impl Iterator<Item = (&str, bool)> {
        self.layers.iter().map(|layer| {
            let frame = layer.kind() == "frame"
                && layer
                    .record()
                    .is_some_and(|r| r["component"].is_null() || r["component"]["kind"] == "main");
            (layer.id(), frame)
        })
    }

    pub(super) fn contains(&self, id: &str) -> bool {
        self.index.slots.contains_key(id)
    }

    pub(super) fn parent(&self, id: &str) -> Option<&Value> {
        let &i = self.index.slots.get(id)?;
        self.layers[self.index.parents[i]?].record()
    }

    pub(super) fn leaf(&self, id: &str) -> Option<&Layer> {
        let shape = &self.layers[*self.index.slots.get(id)?];
        shape
            .record()
            .and_then(|s| s.get("children"))
            .is_none()
            .then_some(shape)
    }

    pub fn manifest(&self) -> Value {
        let mut file = self.header.as_ref().clone();
        let table = self
            .layers
            .iter()
            .map(|shape| (shape.id().to_owned(), shape.materialize()))
            .collect();
        file["artifacts"][self.artifact()]["objects"] = Value::Object(table);
        file
    }

    pub(super) fn resolve_libraries(file: &mut Value, validate: bool) -> Result<(), Error> {
        if let Some(libraries) = file
            .get_mut("resources")
            .and_then(|r| r.get_mut("libraries"))
            .and_then(Value::as_array_mut)
        {
            for library in libraries {
                let nested = library.get_mut("document").ok_or_else(invalid)?;
                *nested = Self::resolve(nested.take(), None, validate, None, &[])?.manifest();
            }
        }
        Ok(())
    }

    /// Retain ownership and controls across same-topology updates. A binding
    /// change can also replace document metadata in the same transaction.
    pub fn with_layers(&self, input: &str) -> Result<Self, Error> {
        self.with_layer_values(serde_json::from_str(input).map_err(|_| invalid())?)
    }

    pub(super) fn with_layer_values(&self, mut delta: Value) -> Result<Self, Error> {
        let mut next = self.clone();
        if delta.is_object() {
            let mut metadata = Self::resolve(delta["header"].take(), None, true, None, &[])?;
            if !metadata.layers.is_empty()
                || metadata.id() != self.id()
                || metadata.artifact() != self.artifact()
                || metadata.header["assets"] != self.header["assets"]
            {
                return Err(invalid());
            }
            let artifact = self.artifact();
            Arc::make_mut(&mut metadata.header)["artifacts"][artifact]["roots"] =
                self.header["artifacts"][artifact]["roots"].clone();
            next.header = metadata.header;
            delta = delta["layers"].take();
        }
        let Value::Array(updates) = delta else {
            return Err(invalid());
        };
        let assets = self.header["assets"].as_object().unwrap();
        let mut start = 0;
        for mut change in updates {
            let id = change["id"].as_str().ok_or(Error::InvalidOwnership)?;
            let &index = self.index.slots.get(id).ok_or(Error::InvalidOwnership)?;
            let slot = &mut next.layers[index];
            let children = slot.record().and_then(|shape| shape.get("children"));
            if index < start
                || change["kind"] != slot.kind()
                || !change["children"].is_null()
                || (change.get("children").is_some() && children.is_none())
            {
                return Err(Error::InvalidOwnership);
            }
            start = index + 1;
            validate_shape(&change, assets)?;
            if let Some(children) = children {
                change["children"] = children.clone();
            }
            // A null node list borrows both contours from the checked base.
            // Full writes and newly drawn paths can still use ordinary JSON.
            if slot.kind() == "path" && change.get("nodes") == Some(&Value::Null) {
                let old = match slot.as_ref() {
                    Layer::Path(path) => path.fields(),
                    _ => slot.record().ok_or_else(invalid)?,
                };
                if old.get("network").is_some()
                    || change.get("network").is_some()
                    || !change["subpaths"].is_null()
                    || old.get("subpaths").is_some() != change.get("subpaths").is_some()
                {
                    return Err(invalid());
                }
                change["nodes"] = old.get("nodes").ok_or_else(invalid)?.clone();
                if let Some(subpaths) = old.get("subpaths") {
                    change["subpaths"] = subpaths.clone();
                }
                if let Layer::Path(path) = slot.as_ref() {
                    vector::fields(&mut change);
                    if &change != path.fields() {
                        *slot = Arc::new(Layer::Path(path.with_fields(change)));
                    }
                    continue;
                }
            }
            *slot = layer(Some(slot), change);
        }
        Ok(next)
    }

    pub fn new(input: &str, previous: Option<&Self>) -> Result<Self, Error> {
        let data = serde_json::from_str(input).map_err(|_| invalid())?;
        Self::resolve(data, previous, true, None, &[])
    }

    pub(super) fn from_frames(
        input: &str,
        frames: &FrameTree,
        controls: &[f64],
    ) -> Result<Self, Error> {
        let data = serde_json::from_str(input).map_err(|_| invalid())?;
        Self::resolve(data, None, true, Some(frames), controls)
    }

    fn resolve(
        mut data: Value,
        previous: Option<&Self>,
        validate: bool,
        frames: Option<&FrameTree>,
        mut controls: &[f64],
    ) -> Result<Self, Error> {
        let doc = data.as_object_mut().ok_or_else(invalid)?;
        let document_id = doc
            .get("documentId")
            .and_then(Value::as_str)
            .ok_or_else(invalid)?;
        let artifact = doc
            .get("artifactId")
            .and_then(Value::as_str)
            .ok_or_else(invalid)?
            .to_owned();
        if validate {
            validate_id(document_id)?;
            validate_id(&artifact)?;
            if doc.get("schemaVersion").is_none_or(|v| v != 2) {
                return Err(invalid());
            }
        }
        let mut file = json!({"schemaVersion":2,"documentId":document_id});
        for key in ["title", "createdAt", "resources"] {
            if let Some(value) = doc.shift_remove(key) {
                file[key] = value;
            }
        }
        Self::resolve_libraries(&mut file, validate)?;
        let mut assets = Map::new();
        let mut versions = HashSet::new();
        for asset in doc
            .get_mut("assets")
            .and_then(Value::as_array_mut)
            .ok_or_else(invalid)?
        {
            let id = asset["id"].as_str().ok_or_else(invalid)?.to_owned();
            if validate {
                validate_id(&id)?;
                for version in asset["versions"].as_array().ok_or_else(invalid)? {
                    let key = version["id"].as_str().ok_or_else(invalid)?;
                    if !versions.insert(key.to_owned()) {
                        return Err(invalid());
                    }
                }
            }
            if assets.insert(id, asset.take()).is_some() && validate {
                return Err(invalid());
            }
        }
        let mut composition = json!({"kind":"composition"});
        for key in ["coverFrameId", "commentPins", "background", "mode"] {
            if let Some(value) = doc.shift_remove(key) {
                if key == "mode" && value == "design"
                    || key == "commentPins" && value.as_array().is_some_and(Vec::is_empty)
                {
                    continue;
                }
                composition[key] = value;
            }
        }
        let count = frames.map_or(0, FrameTree::len);
        let mut layers = Vec::with_capacity(count);
        let mut index = Index {
            directory: None,
            slots: HashMap::with_capacity(count),
            parents: Vec::with_capacity(count),
        };
        let mut shapes = doc.shift_remove("shapes").ok_or_else(invalid)?;
        composition["roots"] = ids(&shapes)?;
        let mut pending: Vec<_> = shapes
            .as_array_mut()
            .ok_or_else(invalid)?
            .drain(..)
            .rev()
            .map(|shape| (shape, None))
            .collect();
        while let Some((mut shape, parent)) = pending.pop() {
            if let Some(frames) = frames {
                let (kind, frame, content) = frames
                    .local(layers.len(), parent)
                    .ok_or(Error::InvalidOwnership)?;
                // The UUID has a fixed byte width. A single string avoids a
                // container allocation per plain leaf on both sides.
                if let Value::String(mut id) = shape {
                    if !id.is_char_boundary(36) {
                        return Err(invalid());
                    }
                    let fill = id.split_off(36);
                    let frame = frame.values();
                    if !matches!(kind, "rectangle" | "ellipse")
                        || !valid_color(&fill)
                        || frame[2] <= 0.0
                        || frame[3] <= 0.0
                    {
                        return Err(invalid());
                    }
                    index.register(&id, parent)?;
                    layers.push(Arc::new(Layer::Primitive {
                        id,
                        kind,
                        fill,
                        frame,
                    }));
                    continue;
                }
                if shape["kind"] != kind
                    || coordinates(&shape) != Some(frame.values())
                    || content.is_some() && shape["contentWidth"].as_f64() != content
                {
                    return Err(invalid());
                }
            }
            let id = shape["id"].as_str().ok_or_else(invalid)?;
            let kind = shape["kind"].as_str().ok_or_else(invalid)?;
            if validate {
                index.register(id, parent)?;
                validate_shape(&shape, &assets)?;
            }
            if matches!(kind, "frame" | "group") {
                let children = shape.get_mut("children").ok_or_else(invalid)?;
                let order = ids(children)?;
                pending.extend(
                    children
                        .as_array_mut()
                        .ok_or_else(invalid)?
                        .drain(..)
                        .rev()
                        .map(|child| (child, Some(layers.len()))),
                );
                *children = order;
            } else if validate && shape.get("children").is_some() {
                return Err(Error::InvalidOwnership);
            }
            if frames.is_some() && shape["kind"] == "path" && shape["nodes"].is_number() {
                vector::fields(&mut shape);
                layers.push(Arc::new(Layer::Path(PackedPath::read(
                    shape,
                    &mut controls,
                )?)));
                continue;
            }
            let old = previous.and_then(|root| root.layers.get(layers.len()));
            layers.push(layer(old, shape));
        }
        if !controls.is_empty() || (frames.is_some() && count != layers.len()) {
            return Err(invalid());
        }
        file["artifactOrder"] = json!([artifact]);
        file["artifacts"] = json!({(artifact):composition});
        file["assets"] = Value::Object(assets);
        Ok(Self {
            header: share(previous.map(|root| &root.header), file),
            layers,
            index: Arc::new(index),
        })
    }
}

fn coordinates(shape: &Value) -> Option<[f64; 5]> {
    Some([
        shape["x"].as_f64()?,
        shape["y"].as_f64()?,
        shape["width"].as_f64()?,
        shape["height"].as_f64()?,
        shape["rotation"].as_f64()?,
    ])
}

fn validate_shape(shape: &Value, assets: &Map<String, Value>) -> Result<(), Error> {
    super::validate_properties(shape).map_err(|_| invalid())?;
    let kind = shape["kind"].as_str().ok_or_else(invalid)?;
    let [_, _, width, height, _] = coordinates(shape).ok_or_else(invalid)?;
    if !matches!(
        kind,
        "frame" | "group" | "path" | "image" | "text" | "rectangle" | "ellipse"
    ) || !shape["fill"].as_str().is_some_and(valid_color)
        || width <= 0.0
        || height <= 0.0
    {
        return Err(invalid());
    }
    if kind == "group" {
        let content = [
            shape["contentWidth"].as_f64().ok_or_else(invalid)?,
            shape["contentHeight"].as_f64().ok_or_else(invalid)?,
        ];
        if super::group_size(content, Some(width), Some(height)).is_none()
            || shape["children"].as_array().is_some_and(Vec::is_empty)
        {
            return Err(invalid());
        }
    }
    if kind == "image" {
        let asset = shape["assetId"]
            .as_str()
            .and_then(|k| assets.get(k))
            .ok_or_else(invalid)?;
        if !asset["versions"]
            .as_array()
            .is_some_and(|items| items.iter().any(|v| v["id"] == shape["assetVersionId"]))
        {
            return Err(invalid());
        }
    }
    Ok(())
}

// Fresh primitives and reopened tool edits must have the same digest regardless of
// JavaScript property insertion order. Preserve the original order of rich records.
fn order_primitive(shape: &mut Value) {
    const FIELDS: [&str; 10] = [
        "id", "x", "y", "width", "height", "rotation", "fill", "kind", "clip", "children",
    ];
    let keys = match shape["kind"].as_str() {
        Some("rectangle" | "ellipse") => &FIELDS[..8],
        Some("frame") => &FIELDS[..],
        Some("group") => &[
            "id",
            "x",
            "y",
            "width",
            "height",
            "rotation",
            "fill",
            "kind",
            "children",
            "contentWidth",
            "contentHeight",
        ][..],
        _ => return,
    };
    let record = shape.as_object_mut().unwrap();
    if record.len() == keys.len()
        && !record.keys().map(String::as_str).eq(keys.iter().copied())
        && keys.iter().all(|key| record.contains_key(*key))
    {
        *record = keys
            .iter()
            .map(|&key| (key.to_owned(), record.swap_remove(key).unwrap()))
            .collect();
    }
}

fn layer(previous: Option<&Arc<Layer>>, mut shape: Value) -> Arc<Layer> {
    if let Some(kind) = ["rectangle", "ellipse"]
        .into_iter()
        .find(|&kind| shape["kind"] == kind)
        && shape.as_object().is_some_and(|o| o.len() == 8)
        && let Some(frame) = coordinates(&shape)
        // Native JSON can contain exact integers beyond the JS safe range.
        && frame.iter().all(|v| v.abs() <= codec::MAX_SAFE_INTEGER)
        && let Some(fill) = shape["fill"].as_str()
    {
        return share(
            previous,
            Layer::Primitive {
                id: shape["id"].as_str().unwrap().to_owned(),
                kind,
                fill: fill.to_owned(),
                frame,
            },
        );
    }
    if shape["kind"] == "path" {
        vector::fields(&mut shape);
    } else {
        order_primitive(&mut shape);
    }
    if shape["kind"] == "path" && shape.get("network").is_some() {
        let record = shape.as_object_mut().unwrap();
        record.shift_remove("nodes");
        record.shift_remove("closed");
    }
    // A full projection or sparse edit may re-submit the packed path unchanged.
    if let Some(old) = previous
        && matches!(old.as_ref(), Layer::Path(_))
        && old.materialize() == shape
    {
        return Arc::clone(old);
    }
    share(previous, Layer::Rich(shape))
}

fn ids(items: &Value) -> Result<Value, Error> {
    Ok(Value::Array(
        items
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .map(|s| {
                if let Some(packed) = s.as_str() {
                    Value::from(packed.get(..36).unwrap_or_default())
                } else {
                    s["id"].clone()
                }
            })
            .collect(),
    ))
}

fn share<T: PartialEq>(previous: Option<&Arc<T>>, value: T) -> Arc<T> {
    if let Some(old) = previous
        && **old == value
    {
        return Arc::clone(old);
    }
    Arc::new(value)
}

/// Standalone codec for export, Save As and compatibility checks. Live writes use a checked root.
pub fn encode_projection(input: &str) -> Result<String, Error> {
    let data = serde_json::from_str(input).map_err(|_| invalid())?;
    Ok(Root::resolve(data, None, false, None, &[])?.encode(None))
}

pub(crate) fn valid_color(color: &str) -> bool {
    matches!(color.len(), 7 | 9)
        && color.starts_with('#')
        && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

//! Lossless v2 persistence for resolved Ash documents, including embedded libraries.
//! Store the ordered object table separately so history can share unchanged layers.

use std::collections::HashMap;
use std::collections::HashSet;
use std::sync::Arc;

use serde::Serialize;
use serde::Serializer;
use serde::ser::SerializeMap;
use serde_json::Map;
use serde_json::Value;
use serde_json::json;

use super::codec;
use super::validate_id;
use crate::Error;

use super::invalid;

struct Js<'a>(&'a Value);

impl Serialize for Js<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self.0 {
            Value::Array(items) => serializer.collect_seq(items.iter().map(Js)),
            Value::Object(items) => serializer.collect_map(items.iter().map(|(k, v)| (k, Js(v)))),
            Value::Number(n) if n.is_f64() => codec::number(&n.as_f64().unwrap(), serializer),
            scalar => scalar.serialize(serializer),
        }
    }
}

#[derive(Clone, PartialEq)]
pub(super) struct Root {
    header: Arc<Value>,
    layers: Vec<Arc<Value>>,
    // Reuse the ownership check's lookup table for all writes with stable topology.
    index: Arc<Index>,
}

#[derive(Default, PartialEq)]
struct Index {
    slots: HashMap<String, usize>,
    parents: Vec<Option<usize>>,
}

/// Stream shared layers directly into the ordered v2 table on save.
struct Objects<'a>(&'a [Arc<Value>]);
impl Serialize for Objects<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(
            self.0
                .iter()
                .map(|layer| (layer["id"].as_str().unwrap(), Js(layer))),
        )
    }
}

struct Composition<'a>(&'a Root);
impl Serialize for Composition<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let fields = self.0.header["artifacts"][self.0.artifact()]
            .as_object()
            .unwrap();
        let mut map = serializer.serialize_map(Some(fields.len() + 1))?;
        for (key, value) in fields {
            map.serialize_entry(key, &Js(value))?;
        }
        map.serialize_entry("objects", &Objects(&self.0.layers))?;
        map.end()
    }
}

impl Serialize for Root {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let fields = self.header.as_object().unwrap();
        let mut map = serializer.serialize_map(Some(fields.len()))?;
        for (key, value) in fields {
            if key == "artifacts" {
                map.serialize_entry(
                    key,
                    &std::collections::BTreeMap::from([(self.artifact(), Composition(self))]),
                )?;
            } else {
                map.serialize_entry(key, &Js(value))?;
            }
        }
        map.end()
    }
}

impl Root {
    pub fn id(&self) -> &str {
        self.header["documentId"].as_str().unwrap()
    }

    pub fn artifact(&self) -> &str {
        self.header["artifactOrder"][0].as_str().unwrap()
    }

    pub fn pages(&self) -> impl Iterator<Item = u32> + '_ {
        self.layers
            .iter()
            .filter_map(|item| item["sourcePage"].as_u64().and_then(|i| i.try_into().ok()))
    }

    pub fn encode(&self) -> String {
        codec::encode(self)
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
            if self.layers[i]["locked"] == true {
                return true;
            }
            current = self.index.parents[i];
        }
        false
    }

    pub(super) fn contains(&self, id: &str) -> bool {
        self.index.slots.contains_key(id)
    }

    pub(super) fn parent(&self, id: &str) -> Option<&Value> {
        let &i = self.index.slots.get(id)?;
        Some(&self.layers[self.index.parents[i]?])
    }

    pub(super) fn leaf(&self, id: &str) -> Option<&Value> {
        let shape = &self.layers[*self.index.slots.get(id)?];
        shape.get("children").is_none().then_some(shape)
    }

    pub fn manifest(&self) -> Value {
        let mut file = self.header.as_ref().clone();
        let table = self
            .layers
            .iter()
            .map(|shape| {
                (
                    shape["id"].as_str().unwrap().to_owned(),
                    shape.as_ref().clone(),
                )
            })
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
                *nested = Self::resolve(nested.take(), None, validate)?.manifest();
            }
        }
        Ok(())
    }

    /// Only host projections with unchanged topology and metadata may use this path.
    /// Match replacements against existing IDs in preorder and retain all ownership edges.
    pub fn with_layers(&self, input: &str) -> Result<Self, Error> {
        let updates: Vec<Value> = serde_json::from_str(input).map_err(|_| invalid())?;
        let mut next = self.clone();
        let assets = self.header["assets"].as_object().unwrap();
        let mut start = 0;
        for mut change in updates {
            let id = change["id"].as_str().ok_or(Error::InvalidOwnership)?;
            let &index = self.index.slots.get(id).ok_or(Error::InvalidOwnership)?;
            let slot = &mut next.layers[index];
            if index < start
                || change["kind"] != slot["kind"]
                || !change["children"].is_null()
                || (change.get("children").is_some() && slot.get("children").is_none())
            {
                return Err(Error::InvalidOwnership);
            }
            start = index + 1;
            validate_shape(&change, assets)?;
            if let Some(children) = slot.get("children") {
                change["children"] = children.clone();
            }
            *slot = layer(Some(slot), change);
        }
        Ok(next)
    }

    pub fn new(input: &str, previous: Option<&Self>) -> Result<Self, Error> {
        let data = serde_json::from_str(input).map_err(|_| invalid())?;
        Self::resolve(data, previous, true)
    }

    fn resolve(mut data: Value, previous: Option<&Self>, validate: bool) -> Result<Self, Error> {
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
        let mut layers = Vec::new();
        let mut index = Index::default();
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
            let id = shape["id"].as_str().ok_or_else(invalid)?;
            let kind = shape["kind"].as_str().ok_or_else(invalid)?;
            if validate {
                validate_id(id)?;
                if index.slots.insert(id.to_owned(), layers.len()).is_some() {
                    return Err(Error::InvalidOwnership);
                }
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
            let old = previous.and_then(|root| root.layers.get(layers.len()));
            index.parents.push(parent);
            layers.push(layer(old, shape));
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

fn validate_shape(shape: &Value, assets: &Map<String, Value>) -> Result<(), Error> {
    let kind = shape["kind"].as_str().ok_or_else(invalid)?;
    if !matches!(
        kind,
        "frame" | "group" | "path" | "image" | "text" | "rectangle" | "ellipse"
    ) || ["x", "y", "width", "height", "rotation"]
        .iter()
        .any(|key| shape[key].as_f64().is_none())
        || !shape["fill"].as_str().is_some_and(valid_color)
        || shape["width"].as_f64().is_none_or(|v| v <= 0.0)
        || shape["height"].as_f64().is_none_or(|v| v <= 0.0)
    {
        return Err(invalid());
    }
    if kind == "group" {
        let content = [
            shape["contentWidth"].as_f64().ok_or_else(invalid)?,
            shape["contentHeight"].as_f64().ok_or_else(invalid)?,
        ];
        if super::group_size(content, shape["width"].as_f64(), shape["height"].as_f64()).is_none()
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

fn layer(previous: Option<&Arc<Value>>, mut shape: Value) -> Arc<Value> {
    order_primitive(&mut shape);
    if shape["kind"] == "path" && shape.get("network").is_some() {
        let record = shape.as_object_mut().unwrap();
        record.shift_remove("nodes");
        record.shift_remove("closed");
    }
    share(previous, shape)
}

fn ids(items: &Value) -> Result<Value, Error> {
    Ok(Value::Array(
        items
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .map(|s| s["id"].clone())
            .collect(),
    ))
}

fn share(previous: Option<&Arc<Value>>, value: Value) -> Arc<Value> {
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
    Ok(Root::resolve(data, None, false)?.encode())
}

pub(super) fn valid_color(color: &str) -> bool {
    matches!(color.len(), 7 | 9)
        && color.starts_with('#')
        && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

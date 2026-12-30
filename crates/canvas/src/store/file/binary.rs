//! ASH4 stores a typed, ordered table. Each independently addressed block
//! restarts its key dictionary and owns its contiguous little-endian controls.
use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Map;
use serde_json::Value;

use super::Index;
use super::Layer;
use super::PackedPath;
use super::Root;
use super::invalid;
use super::layer;
use super::validate_id;
use super::validate_shape;
use crate::Error;
use crate::store::Checkpoint;

const MAGIC: &[u8] = b"ASH4";
const LIMIT: usize = 256 * 1024 * 1024;

#[derive(Default)]
struct Writer {
    bytes: Vec<u8>,
    keys: HashMap<String, u32>,
}

impl Writer {
    fn count(&mut self, n: usize) -> Result<(), Error> {
        self.bytes
            .extend(u32::try_from(n).map_err(|_| invalid())?.to_le_bytes());
        Ok(())
    }

    fn text(&mut self, s: &str) -> Result<(), Error> {
        self.count(s.len())?;
        self.bytes.extend(s.as_bytes());
        Ok(())
    }

    fn value(&mut self, value: &Value, depth: u8) -> Result<(), Error> {
        if depth > 96 || self.bytes.len() > LIMIT {
            return Err(invalid());
        }
        match value {
            Value::Null => self.bytes.push(0),
            Value::Bool(v) => self.bytes.push(1 + u8::from(*v)),
            Value::Number(n) => {
                if let Some(v) = n.as_u64() {
                    self.bytes.push(3);
                    self.bytes.extend(v.to_le_bytes());
                } else if let Some(v) = n.as_i64() {
                    self.bytes.push(4);
                    self.bytes.extend(v.to_le_bytes());
                } else {
                    self.bytes.push(5);
                    self.bytes
                        .extend(n.as_f64().ok_or_else(invalid)?.to_le_bytes());
                }
            }
            Value::String(s) => {
                self.bytes.push(6);
                self.text(s)?;
            }
            Value::Array(a) => {
                self.bytes.push(7);
                self.count(a.len())?;
                for v in a {
                    self.value(v, depth + 1)?;
                }
            }
            Value::Object(o) => {
                self.bytes.push(8);
                self.count(o.len())?;
                for (key, v) in o {
                    if let Some(index) = self.keys.get(key) {
                        self.bytes.extend(index.to_le_bytes());
                    } else {
                        self.bytes.extend(0u32.to_le_bytes());
                        self.text(key)?;
                        self.keys.insert(key.clone(), self.keys.len() as u32 + 1);
                    }
                    self.value(v, depth + 1)?;
                }
            }
        }
        Ok(())
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    keys: Vec<String>,
}

impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N], Error> {
        self.bytes
            .split_off(..N)
            .ok_or_else(invalid)?
            .try_into()
            .map_err(|_| invalid())
    }

    fn count(&mut self) -> Result<usize, Error> {
        Ok(u32::from_le_bytes(self.take()?) as usize)
    }

    fn text(&mut self) -> Result<String, Error> {
        let len = self.count()?;
        let s = self.bytes.split_off(..len).ok_or_else(invalid)?;
        Ok(std::str::from_utf8(s).map_err(|_| invalid())?.to_owned())
    }

    fn value(&mut self, depth: u8) -> Result<Value, Error> {
        if depth > 96 {
            return Err(invalid());
        }
        Ok(match self.take::<1>()?[0] {
            0 => Value::Null,
            1 => Value::Bool(false),
            2 => Value::Bool(true),
            3 => Value::from(u64::from_le_bytes(self.take()?)),
            4 => Value::from(i64::from_le_bytes(self.take()?)),
            5 => {
                let v = f64::from_le_bytes(self.take()?);
                if !v.is_finite() {
                    return Err(invalid());
                }
                Value::from(v)
            }
            6 => Value::from(self.text()?),
            7 => {
                let len = self.count()?;
                if len > self.bytes.len() {
                    return Err(invalid());
                }
                let mut a = Vec::new();
                for _ in 0..len {
                    a.push(self.value(depth + 1)?);
                }
                Value::Array(a)
            }
            8 => {
                let count = self.count()?;
                if count > self.bytes.len() / 5 {
                    return Err(invalid());
                }
                let mut o = Map::with_capacity(count.min(1024));
                for _ in 0..count {
                    let i = self.count()?;
                    let key = if i == 0 {
                        let k = self.text()?;
                        self.keys.push(k.clone());
                        k
                    } else {
                        self.keys.get(i - 1).ok_or_else(invalid)?.clone()
                    };
                    if o.insert(key, self.value(depth + 1)?).is_some() {
                        return Err(invalid());
                    }
                }
                Value::Object(o)
            }
            _ => return Err(invalid()),
        })
    }
}

// An ordinary edited path can be a rich record until the next reopen.
// Only strip fields that the packed representation reproduces exactly.
fn pack_rich(shape: &Value, controls: &mut Vec<f64>) -> Option<Value> {
    if shape["kind"] != "path" || shape.get("network").is_some() {
        return None;
    }
    let mut fields = shape.clone();
    let closed = fields["closed"].as_bool()?;
    let mut pack = |path: &mut Value| -> Option<()> {
        if path["closed"] != closed {
            return None;
        }
        let nodes = path["nodes"].as_array()?;
        for node in nodes {
            if !node
                .as_object()?
                .keys()
                .map(String::as_str)
                .eq(["x", "y", "incoming", "outgoing"])
            {
                return None;
            }
            for point in [node, &node["incoming"], &node["outgoing"]] {
                if !std::ptr::eq(point, node)
                    && !point.as_object()?.keys().map(String::as_str).eq(["x", "y"])
                {
                    return None;
                }
                controls.extend([point["x"].as_f64()?, point["y"].as_f64()?]);
            }
        }
        path["nodes"] = Value::from(nodes.len());
        Some(())
    };
    pack(&mut fields)?;
    if let Some(subpaths) = fields.get_mut("subpaths") {
        for p in subpaths.as_array_mut()? {
            if !p
                .as_object()?
                .keys()
                .map(String::as_str)
                .eq(["nodes", "closed"])
            {
                return None;
            }
            pack(p)?;
        }
    }
    Some(fields)
}

impl Checkpoint {
    /// A directory chunk includes the header. A slide may replace a range of
    /// children by an indexed page reference without touching the live root.
    pub fn binary(
        &self,
        start: usize,
        end: usize,
        document: Option<&str>,
        deferred: &[u32],
    ) -> Result<Vec<u8>, Error> {
        let root = &self.0;
        let layers = root.layers.get(start..end).ok_or_else(invalid)?;
        let mut writer = Writer::default();
        writer.bytes.extend(MAGIC);
        writer.count(0)?;
        writer.count(0)?;
        writer.count(0)?;
        if let Some(id) = document {
            validate_id(id)?;
            let mut header = root.header.as_ref().clone();
            header["documentId"] = Value::from(id);
            if start != 0 {
                let artifact = &mut header["artifacts"][root.artifact()];
                artifact
                    .as_object_mut()
                    .ok_or_else(invalid)?
                    .shift_remove("coverFrameId");
                artifact["roots"] =
                    Value::Array(vec![Value::from(layers.first().ok_or_else(invalid)?.id())]);
            }
            writer.value(&header, 0)?;
        } else {
            writer.value(&Value::Null, 0)?;
        }
        let mut controls = Vec::new();
        let mut count = 0u32;
        let mut skip = false;
        let mut pages = deferred.iter().enumerate().peekable();
        for (i, item) in layers.iter().enumerate() {
            let slot = i + start;
            if root.index.parents[slot].is_none() {
                skip = false;
            }
            if skip {
                continue;
            }
            let fields = if let Some((page, _)) = pages.next_if(|(_, n)| **n as usize == slot) {
                let mut value = item.materialize();
                if value["kind"] != "frame" {
                    return Err(invalid());
                }
                value["children"] = Value::Array(Vec::new());
                value["sourcePage"] = Value::from(page);
                skip = true;
                value
            } else {
                match item.as_ref() {
                    Layer::Path(path) => path.pack(&mut controls),
                    Layer::Rich(value) => {
                        let offset = controls.len();
                        if let Some(fields) = pack_rich(value, &mut controls) {
                            fields
                        } else {
                            controls.truncate(offset);
                            writer.value(value, 0)?;
                            count += 1;
                            continue;
                        }
                    }
                    Layer::Primitive { .. } => item.materialize(),
                }
            };
            writer.value(&fields, 0)?;
            count += 1;
        }
        if pages.next().is_some() {
            return Err(invalid());
        }
        let offset = writer.bytes.len().next_multiple_of(8);
        let size = offset + controls.len() * 8;
        if size > LIMIT {
            return Err(invalid());
        }
        writer.bytes.resize(offset, 0);
        writer.bytes[4..8].copy_from_slice(&(size as u32).to_le_bytes());
        writer.bytes[8..12].copy_from_slice(&(offset as u32).to_le_bytes());
        writer.bytes[12..16].copy_from_slice(&count.to_le_bytes());
        for n in controls {
            writer.bytes.extend(n.to_le_bytes());
        }
        Ok(writer.bytes)
    }

    /// Sparse saves can retain the original header only when every loaded
    /// slot still belongs to the same ordered frame and all references agree.
    pub fn same_order(&self, previous: &Self) -> bool {
        Arc::ptr_eq(&self.0.header, &previous.0.header)
            && Arc::ptr_eq(&self.0.index, &previous.0.index)
    }

    pub fn unchanged(&self, previous: &Self, start: usize, end: usize) -> bool {
        let Some(a) = self.0.layers.get(start..end) else {
            return false;
        };
        let Some(b) = previous.0.layers.get(start..end) else {
            return false;
        };
        a.iter().zip(b).all(|(x, y)| Arc::ptr_eq(x, y))
    }
}

/// A decoded root and its compact browser projection share one validation pass.
pub struct Archive {
    pub checkpoint: Checkpoint,
    pub projection: String,
    pub controls: Vec<f64>,
}

impl Archive {
    pub fn read(mut input: &[u8], partial: bool) -> Result<Self, Error> {
        if input.len() > LIMIT {
            return Err(invalid());
        }
        let mut header = Value::Null;
        let mut rows = Vec::new();
        let mut controls = Vec::new();
        while !input.is_empty() {
            let mut prefix = Reader {
                bytes: input,
                keys: Vec::new(),
            };
            if prefix.take::<4>()? != MAGIC {
                return Err(invalid());
            }
            let size = prefix.count()?;
            let offset = prefix.count()?;
            let count = prefix.count()?;
            let chunk = input.split_off(..size).ok_or_else(invalid)?;
            let mut r = Reader {
                bytes: chunk.get(16..offset).ok_or_else(invalid)?,
                keys: Vec::new(),
            };
            let value = r.value(0)?;
            if header.is_null() {
                if !value.is_object() {
                    return Err(invalid());
                }
                header = value;
            } else if !value.is_null() {
                return Err(invalid());
            }
            for _ in 0..count {
                rows.push(r.value(0)?);
            }
            if r.bytes.len() >= 8
                || r.bytes.iter().any(|b| *b != 0)
                || !offset.is_multiple_of(8)
                || !size.is_multiple_of(8)
            {
                return Err(invalid());
            }
            controls.extend(
                chunk[offset..]
                    .as_chunks::<8>()
                    .0
                    .iter()
                    .map(|v| f64::from_le_bytes(*v)),
            );
        }
        let artifact = header["artifactOrder"][0]
            .as_str()
            .ok_or_else(invalid)?
            .to_owned();
        validate_id(&artifact)?;
        validate_id(header["documentId"].as_str().ok_or_else(invalid)?)?;
        let composition = header
            .get_mut("artifacts")
            .and_then(|a| a.get_mut(&artifact))
            .filter(|c| c.is_object() && c.get("objects").is_none())
            .ok_or_else(invalid)?;
        if partial {
            let frame = rows.first().is_some_and(|row| row["kind"] == "frame");
            let ids = rows
                .iter()
                .skip(usize::from(frame))
                .map(|row| row["id"].clone())
                .collect();
            if frame {
                rows[0]["children"] = Value::Array(ids);
            } else {
                composition["roots"] = Value::Array(ids);
            }
        }
        // Transfer compact fields to the browser schema validator before
        // moving the same ordered records into the immutable native layers.
        let projection = serde_json::to_string(&(&header, &rows)).map_err(|_| invalid())?;
        let assets = header["assets"].as_object().ok_or_else(invalid)?;
        let mut index = Index {
            slots: HashMap::with_capacity(rows.len()),
            parents: Vec::with_capacity(rows.len()),
        };
        let mut layers = Vec::with_capacity(rows.len());
        let mut data = controls.as_slice();
        for row in rows {
            let id = row["id"].as_str().ok_or_else(invalid)?;
            validate_shape(&row, assets)?;
            index.register(id, None)?;
            let shape = if row["kind"] == "path" && row["nodes"].is_number() {
                Arc::new(Layer::Path(PackedPath::read(row, &mut data)?))
            } else {
                layer(None, row)
            };
            layers.push(shape);
        }
        if !data.is_empty() {
            return Err(invalid());
        }
        let composition = &header["artifacts"][&artifact];
        // The writer and scene use the same preorder. Refuse cycles, detached
        // layers, or a table with any reordered ownership edge.
        let mut stack = Vec::new();
        let mut siblings = composition["roots"].as_array().ok_or_else(invalid)?.iter();
        let mut parent = None;
        let mut slot = 0;
        loop {
            if let Some(child) = siblings.next() {
                let record = layers.get(slot).ok_or(Error::InvalidOwnership)?;
                if child.as_str() != Some(record.id()) {
                    return Err(Error::InvalidOwnership);
                }
                index.parents[slot] = parent;
                if let Some(children) = record.record().and_then(|v| v.get("children")) {
                    stack.push((parent, siblings));
                    parent = Some(slot);
                    siblings = children.as_array().ok_or_else(invalid)?.iter();
                }
                slot += 1;
            } else if let Some((outer, rest)) = stack.pop() {
                parent = outer;
                siblings = rest;
            } else {
                break;
            }
        }
        if slot != layers.len() {
            return Err(Error::InvalidOwnership);
        }
        Ok(Self {
            checkpoint: Checkpoint(Arc::new(Root {
                header: Arc::new(header),
                layers,
                index: Arc::new(index),
            })),
            projection,
            controls,
        })
    }
}

impl Root {
    /// Original slots arrive in order. A high bit borrows a newly visible
    /// leaf from the validated disk table. No path or metadata is re-encoded.
    pub(in crate::store) fn expand(&self, disk: &Self, order: &[u32]) -> Result<Self, Error> {
        if self.id() != disk.id() || self.artifact() != disk.artifact() {
            return Err(invalid());
        }
        let mut index = Index {
            slots: HashMap::with_capacity(order.len()),
            parents: Vec::with_capacity(order.len()),
        };
        let mut layers = Vec::with_capacity(order.len());
        let mut original = 0;
        let mut siblings = Vec::new();
        let owner = disk
            .layers
            .first()
            .filter(|l| l.kind() == "frame")
            .map(|l| l.id());
        let mut branch = Vec::new();
        for &key in order {
            let (source, slot) = if key & (1 << 31) == 0 {
                if key as usize != original {
                    return Err(invalid());
                }
                original += 1;
                (self, key as usize)
            } else {
                (disk, (!key) as usize)
            };
            let item = source.layers.get(slot).ok_or_else(invalid)?;
            let parent = source.index.parents[slot].map(|i| source.layers[i].id());
            if key & (1 << 31) != 0 && (parent != owner || matches!(item.kind(), "group" | "frame"))
            {
                return Err(invalid());
            }
            if parent == owner {
                siblings.push(Value::from(item.id()));
            }
            let parent_slot = parent
                .map(|p| index.slots.get(p).copied().ok_or_else(invalid))
                .transpose()?;
            while branch.last().copied() != parent_slot {
                branch.pop().ok_or_else(invalid)?;
            }
            if matches!(item.kind(), "group" | "frame") {
                branch.push(layers.len());
            }
            index.register(item.id(), parent_slot)?;
            layers.push(Arc::clone(item));
        }
        if original != self.layers.len() {
            return Err(invalid());
        }
        if layers.len() == original {
            return Ok(self.clone());
        }
        let mut header = Arc::clone(&self.header);
        if let Some(owner) = owner {
            let slot = *index.slots.get(owner).ok_or_else(invalid)?;
            let mut frame = layers[slot].materialize();
            if frame["kind"] != "frame" {
                return Err(invalid());
            }
            frame["children"] = Value::Array(siblings);
            layers[slot] = layer(None, frame);
        } else {
            Arc::make_mut(&mut header)["artifacts"][self.artifact()]["roots"] =
                Value::Array(siblings);
        }
        // Keep the expanded baseline's identities for the next sparse save.
        // A structural edit must never qualify for range replacement.
        let same_order = layers.len() == disk.layers.len()
            && index.parents == disk.index.parents
            && layers
                .iter()
                .zip(&disk.layers)
                .all(|(a, b)| a.id() == b.id());
        let index = if same_order {
            if header == disk.header {
                header = Arc::clone(&disk.header);
            }
            for (item, saved) in layers.iter_mut().zip(&disk.layers) {
                if item == saved {
                    *item = Arc::clone(saved);
                }
            }
            Arc::clone(&disk.index)
        } else {
            Arc::new(index)
        };
        Ok(Self {
            header,
            layers,
            index,
        })
    }
}

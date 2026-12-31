//! ASH4 stores a typed, ordered table. Each independently addressed block
//! restarts its key dictionary and owns its contiguous little-endian controls.
mod ranges;

use std::collections::HashMap;
use std::sync::Arc;

use crate::store::path::PathHeader;
use serde_json::Map;
use serde_json::Number;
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
    // Adjacent rows usually have the same ordered keys. Keep the last
    // top-level layout separate from dictionaries in nested records.
    layout: Vec<(String, u32)>,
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
            Value::Object(o) => self.object(o, depth, None)?,
        }
        Ok(())
    }

    // Packed contours keep their scalar records separate from the parent.
    // Emit them in field order without reconstructing a temporary JSON tree.
    fn object(
        &mut self,
        o: &Map<String, Value>,
        depth: u8,
        path: Option<&PackedPath>,
    ) -> Result<(), Error> {
        self.bytes.push(8);
        self.count(o.len())?;
        for (slot, (key, v)) in o.iter().enumerate() {
            if depth == 0
                && let Some((name, index)) = self.layout.get(slot)
                && name == key
            {
                self.bytes.extend(index.to_le_bytes());
            } else {
                let index = if let Some(index) = self.keys.get(key) {
                    self.bytes.extend(index.to_le_bytes());
                    *index
                } else {
                    self.bytes.extend(0u32.to_le_bytes());
                    self.text(key)?;
                    let index = self.keys.len() as u32 + 1;
                    self.keys.insert(key.clone(), index);
                    index
                };
                if depth == 0 {
                    if let Some(field) = self.layout.get_mut(slot) {
                        field.0.clone_from(key);
                        field.1 = index;
                    } else {
                        self.layout.push((key.clone(), index));
                    }
                }
            }
            if key == "subpaths"
                && let Some(path) = path
            {
                self.bytes.push(7);
                self.count(path.subpaths().len())?;
                for contour in path.subpaths() {
                    self.value(contour.fields(), depth + 2)?;
                }
            } else {
                self.value(v, depth + 1)?;
            }
        }
        Ok(())
    }
}

// Emit field locations while validating. The browser already owns the
// input. A word carries the type in the high four bits and either an
// immediate value, collection length or byte offset in the low 28 bits.
#[derive(Default)]
struct Strings {
    text: String,
    count: u32,
}

enum Row {
    Record(Value),
    Path(Box<PathHeader>),
    Ready(Arc<Layer>),
}

impl Row {
    fn id(&self) -> Result<&str, Error> {
        match self {
            Self::Record(row) => row["id"].as_str().ok_or_else(invalid),
            Self::Path(header) => Ok(&header.id),
            Self::Ready(layer) => Ok(layer.id()),
        }
    }
}

struct Reader<'a, 'p> {
    bytes: &'a [u8],
    end: usize,
    keys: Vec<(&'a str, u32)>,
    fields: &'p mut Vec<u32>,
    strings: &'p mut Strings,
}

impl<'a> Reader<'a, '_> {
    fn offset(&self) -> u32 {
        (self.end - self.bytes.len()) as u32
    }

    #[inline(always)]
    fn take<const N: usize>(&mut self) -> Result<[u8; N], Error> {
        self.bytes
            .split_off(..N)
            .ok_or_else(invalid)?
            .try_into()
            .map_err(|_| invalid())
    }

    #[inline(always)]
    fn count(&mut self) -> Result<usize, Error> {
        Ok(u32::from_le_bytes(self.take()?) as usize)
    }

    // Decode a single UTF-8 pool at the boundary. Text containing the
    // delimiter keeps a direct reference to the original length prefix.
    fn text(&mut self) -> Result<(&'a str, u32), Error> {
        let offset = self.offset();
        let len = self.count()?;
        let bytes = self.bytes.split_off(..len).ok_or_else(invalid)?;
        let s = std::str::from_utf8(bytes).map_err(|_| invalid())?;
        if bytes.contains(&0) || matches!(s, "path" | "rectangle" | "ellipse") {
            return Ok((s, (10 << 28) | offset));
        }
        self.strings.text.push('\0');
        self.strings.text.push_str(s);
        self.strings.count += 1;
        Ok((s, (6 << 28) | self.strings.count))
    }

    // A packed path needs no property names or nested contour records on
    // the wire. Keep the original descriptors for every other shape. The
    // caller still validates the row, coordinates and controls before export.
    fn project_leaf(&mut self, start: usize, row: &Value) {
        let tag = match row["kind"].as_str() {
            Some("path") if row["nodes"].is_u64() => 11,
            Some("rectangle") if row.as_object().unwrap().len() == 8 => 12,
            Some("ellipse") if row.as_object().unwrap().len() == 8 => 13,
            _ => return,
        };
        let mut fields = [0; 11];
        fields[0] = tag << 28;
        let mut next = start + 1;
        let mut contours = None;
        for (key, value) in row.as_object().unwrap() {
            let position = match key.as_str() {
                "id" => 1,
                "x" => 2,
                "y" => 3,
                "width" => 4,
                "height" => 5,
                "rotation" => 6,
                "fill" => 7,
                "fillRule" if value == "evenodd" || value == "nonzero" => 8,
                "closed" => 9,
                "strokeWidth" => 10,
                "kind" | "nodes" => 0,
                "subpaths" => {
                    let Some(items) = value.as_array() else {
                        return;
                    };
                    if items.len() > 1000
                        || !items.iter().all(|item| {
                            item.as_object().is_some_and(|o| o.len() == 2)
                                && item["closed"] == row["closed"]
                                && item["nodes"].is_u64()
                        })
                    {
                        return;
                    }
                    fields[0] |= (items.len() + 1) as u32;
                    contours = Some(items);
                    next += 2 + 5 * items.len();
                    continue;
                }
                _ => return,
            };
            if value.is_array() || value.is_object() {
                return;
            }
            if position != 0 {
                fields[position] = self.fields[next + 1];
            }
            next += 2;
        }
        self.fields.truncate(start);
        if tag != 11 {
            self.fields.extend(&fields[..8]);
            return;
        }
        self.fields.extend(fields);
        self.fields.push(row["nodes"].as_u64().unwrap() as u32);
        if let Some(items) = contours {
            for item in items {
                self.fields.push(item["nodes"].as_u64().unwrap() as u32);
            }
        }
    }

    #[inline(always)]
    fn name(&mut self) -> Result<(&'a str, u32), Error> {
        match self.count()? {
            0 => {
                let key = self.text()?;
                self.keys.push(key);
                Ok(key)
            }
            i => self.keys.get(i - 1).copied().ok_or_else(invalid),
        }
    }

    #[inline(always)]
    fn key(&mut self, expected: &str) -> Option<()> {
        (self.name().ok()?.0 == expected).then_some(())
    }

    fn number(&mut self, name: &str) -> Option<Number> {
        self.key(name)?;
        let tag = self.take::<1>().ok()?[0];
        let pos = self.fields.len();
        self.fields.push(u32::from(tag) << 28);
        self.scalar(tag, pos).ok()
    }

    #[inline(always)]
    fn scalar(&mut self, tag: u8, pos: usize) -> Result<Number, Error> {
        let offset = self.offset();
        Ok(match tag {
            3 => {
                let n = u64::from_le_bytes(self.take()?);
                self.fields[pos] = if n < LIMIT as u64 {
                    (3 << 28) | n as u32
                } else {
                    (9 << 28) | offset
                };
                Number::from(n)
            }
            4 => {
                self.fields[pos] |= offset;
                Number::from(i64::from_le_bytes(self.take()?))
            }
            5 => {
                self.fields[pos] |= offset;
                Number::from_f64(f64::from_le_bytes(self.take()?)).ok_or_else(invalid)?
            }
            _ => return Err(invalid()),
        })
    }

    fn string(&mut self) -> Option<&'a str> {
        if self.take::<1>().ok()? != [6] {
            return None;
        }
        let (s, field) = self.text().ok()?;
        self.fields.push(field);
        Some(s)
    }

    #[inline(always)]
    fn path_closed(&mut self) -> Option<bool> {
        self.key("closed")?;
        match self.take::<1>().ok()? {
            [1] => Some(false),
            [2] => Some(true),
            _ => None,
        }
    }

    // Read the canonical shape order without first allocating a JSON map.
    // The same dictionary and scalar decoder serve rich and compact rows.
    fn compact(&mut self) -> Option<Row> {
        if self.take::<1>().ok()? != [8] {
            return None;
        }
        let len = self.count().ok()?;
        if len != 8 && !(11..=13).contains(&len) {
            return None;
        }
        let start = self.fields.len();
        self.fields.push(11 << 28);
        self.key("id")?;
        let id = self.string()?;
        let frame = [
            self.number("x")?,
            self.number("y")?,
            self.number("width")?,
            self.number("height")?,
            self.number("rotation")?,
        ];
        self.key("fill")?;
        let fill = self.string()?;
        if !super::valid_color(fill) || frame[2].as_f64()? <= 0. || frame[3].as_f64()? <= 0. {
            return None;
        }
        let mut key = self.name().ok()?.0;
        if len == 8 {
            if key != "kind" {
                return None;
            }
            let (kind, tag) = match self.string()? {
                "rectangle" => ("rectangle", 12),
                "ellipse" => ("ellipse", 13),
                _ => return None,
            };
            let frame = frame.map(|n| n.as_f64().unwrap());
            if frame
                .iter()
                .any(|n| n.abs() > super::codec::MAX_SAFE_INTEGER)
            {
                return None;
            }
            self.fields[start] = tag << 28;
            self.fields.truncate(start + 8);
            return Some(Row::Ready(Arc::new(Layer::Primitive {
                id: id.to_owned(),
                kind,
                fill: fill.to_owned(),
                frame,
            })));
        }
        let rule = if key == "fillRule" {
            let rule = match self.string()? {
                "nonzero" => "nonzero",
                "evenodd" => "evenodd",
                _ => return None,
            };
            key = self.name().ok()?.0;
            Some(rule)
        } else {
            self.fields.push(0);
            None
        };
        let mut contour_closed = None;
        let subpaths = match len - usize::from(rule.is_some()) {
            11 => None,
            12 => {
                if key != "subpaths" {
                    return None;
                }
                if self.take::<1>().ok()? != [7] {
                    return None;
                }
                let n = self.count().ok()?;
                if n > 1000 {
                    return None;
                }
                self.fields[start] |= n as u32 + 1;
                let mut counts = Vec::with_capacity(n);
                for _ in 0..n {
                    if self.take::<1>().ok()? != [8] || self.count().ok()? != 2 {
                        return None;
                    }
                    counts.push(self.number("nodes")?.as_u64()?);
                    let closed = self.path_closed()?;
                    if *contour_closed.get_or_insert(closed) != closed {
                        return None;
                    }
                }
                key = self.name().ok()?.0;
                Some(counts)
            }
            _ => return None,
        };
        if key != "kind" || self.string()? != "path" {
            return None;
        }
        let count = self.number("nodes")?.as_u64()?;
        let closed = self.path_closed()?;
        if contour_closed.is_some_and(|v| v != closed) {
            return None;
        }
        self.fields.truncate(start + 9);
        self.fields.push((1 + u32::from(closed)) << 28);
        let stroke = self.number("strokeWidth")?;
        if stroke.as_f64()? < 0. {
            return None;
        }
        self.fields.push(count as u32);
        if let Some(counts) = &subpaths {
            self.fields.extend(counts.iter().map(|&n| n as u32));
        }
        Some(Row::Path(Box::new(PathHeader {
            id: id.to_owned(),
            frame,
            fill: fill.to_owned(),
            rule,
            stroke,
            closed,
            count,
            subpaths,
        })))
    }

    fn row(&mut self) -> Result<Row, Error> {
        let start = self.fields.len();
        let bytes = self.bytes;
        let text = self.strings.text.len();
        let count = self.strings.count;
        let keys = self.keys.len();
        if let Some(row) = self.compact() {
            return Ok(row);
        }
        // Roll back the entire speculative read. The fallback must reject
        // malformed records exactly as if no shape prefix had been consumed.
        self.keys.truncate(keys);
        self.bytes = bytes;
        self.fields.truncate(start);
        self.strings.text.truncate(text);
        self.strings.count = count;
        let row = self.value(0)?;
        self.project_leaf(start, &row);
        Ok(Row::Record(row))
    }

    fn value(&mut self, depth: u8) -> Result<Value, Error> {
        if depth > 96 {
            return Err(invalid());
        }
        let tag = self.take::<1>()?[0];
        let pos = self.fields.len();
        self.fields.push(u32::from(tag) << 28);
        Ok(match tag {
            0 => Value::Null,
            1 => Value::Bool(false),
            2 => Value::Bool(true),
            3..=5 => Value::Number(self.scalar(tag, pos)?),
            6 => {
                let (s, field) = self.text()?;
                self.fields[pos] = field;
                Value::from(s)
            }
            7 => {
                let len = self.count()?;
                self.fields[pos] |= len as u32;
                if len > self.bytes.len() {
                    return Err(invalid());
                }
                let mut a = Vec::with_capacity(len.min(1024));
                for _ in 0..len {
                    a.push(self.value(depth + 1)?);
                }
                Value::Array(a)
            }
            8 => {
                let count = self.count()?;
                self.fields[pos] |= count as u32;
                if count > self.bytes.len() / 5 {
                    return Err(invalid());
                }
                let mut o = Map::with_capacity(count.min(1024));
                for _ in 0..count {
                    let (key, field) = self.name()?;
                    self.fields.push(field);
                    if o.insert(key.to_owned(), self.value(depth + 1)?).is_some() {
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
fn pack_rich(shape: &Value, controls: &mut Vec<u8>) -> Option<Value> {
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
                controls.extend_from_slice(&point["x"].as_f64()?.to_le_bytes());
                controls.extend_from_slice(&point["y"].as_f64()?.to_le_bytes());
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
        writer.bytes.reserve(layers.len().min(4096) * 192);
        writer.bytes.extend(MAGIC);
        writer.count(0)?;
        writer.count(0)?;
        writer.count(0)?;
        if let Some(id) = document {
            validate_id(id)?;
            let mut header = std::borrow::Cow::Borrowed(root.header.as_ref());
            if header["documentId"] != id {
                header.to_mut()["documentId"] = Value::from(id);
            }
            if start != 0 {
                let artifact = &mut header.to_mut()["artifacts"][root.artifact()];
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
                    Layer::Path(path) => {
                        writer.object(
                            path.fields().as_object().ok_or_else(invalid)?,
                            0,
                            Some(path),
                        )?;
                        path.pack_controls(&mut controls);
                        count += 1;
                        continue;
                    }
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
        let size = offset + controls.len();
        if size > LIMIT {
            return Err(invalid());
        }
        writer.bytes.resize(offset, 0);
        writer.bytes[4..8].copy_from_slice(&(size as u32).to_le_bytes());
        writer.bytes[8..12].copy_from_slice(&(offset as u32).to_le_bytes());
        writer.bytes[12..16].copy_from_slice(&count.to_le_bytes());
        writer.bytes.extend_from_slice(&controls);
        Ok(writer.bytes)
    }

    /// Conservative file bounds for independent leaves, in document space.
    /// Walk only the changed range of the pinned root. No scene or editor
    /// projection is needed for saving, including after a viewport change.
    pub fn tile_bounds(&self, start: usize, end: usize) -> Result<[f64; 4], Error> {
        let root = &self.0;
        let layers = root
            .layers
            .get(start..end)
            .filter(|s| !s.is_empty())
            .ok_or_else(invalid)?;
        let mut left = f64::INFINITY;
        let mut top = f64::INFINITY;
        let mut right = f64::NEG_INFINITY;
        let mut bottom = f64::NEG_INFINITY;
        let parent = root.index.parents[start];
        let mut ancestors = Vec::new();
        let mut next = parent;
        while let Some(slot) = next {
            ancestors.push(slot);
            next = root.index.parents[slot];
        }
        let mut world = None;
        let mut scale = 1.;
        for slot in ancestors.into_iter().rev() {
            let owner = &root.layers[slot];
            let local = owner.frame()?;
            let placed = world.map_or(local, |p| local.placed(p, scale));
            if owner.kind() == "group" {
                let width = owner
                    .record()
                    .and_then(|v| v["contentWidth"].as_f64())
                    .ok_or_else(invalid)?;
                scale = placed.values()[2] / width;
            }
            world = Some(placed);
        }
        for (index, layer) in layers.iter().enumerate() {
            if root.index.parents[start + index] != parent {
                return Err(invalid());
            }
            let local = layer.frame()?;
            let frame = world.map_or(local, |p| local.placed(p, scale));
            let [x, y, w, h, angle] = frame.values();
            let (radius, pad) = match layer.as_ref() {
                Layer::Path(path) => (
                    path.control_radius(),
                    path.stroke_width().ok_or_else(invalid)? * 4. + 4.,
                ),
                Layer::Rich(shape) if shape["kind"] == "path" => {
                    let mut radius = [0.5_f64; 2];
                    for path in std::iter::once(shape)
                        .chain(shape["subpaths"].as_array().into_iter().flatten())
                    {
                        for node in path["nodes"].as_array().ok_or_else(invalid)? {
                            for p in [node, &node["incoming"], &node["outgoing"]] {
                                for (i, key) in ["x", "y"].iter().enumerate() {
                                    radius[i] = radius[i]
                                        .max((p[*key].as_f64().ok_or_else(invalid)? - 0.5).abs());
                                }
                            }
                        }
                    }
                    (
                        radius,
                        shape["strokeWidth"].as_f64().ok_or_else(invalid)? * 4. + 4.,
                    )
                }
                _ => ([0.5; 2], 0.),
            };
            let pad = pad * scale.max(1.);
            let (sin, cos) = (angle * std::f64::consts::PI / 180.).sin_cos();
            let dx = cos.abs() * w * radius[0] + sin.abs() * h * radius[1] + pad + 1.;
            let dy = sin.abs() * w * radius[0] + cos.abs() * h * radius[1] + pad + 1.;
            left = left.min(x + w / 2. - dx);
            top = top.min(y + h / 2. - dy);
            right = right.max(x + w / 2. + dx);
            bottom = bottom.max(y + h / 2. + dy);
        }
        Ok([left.floor(), top.floor(), right.ceil(), bottom.ceil()])
    }

    /// Reuse complete native layers when the viewport moves. Only new
    /// ranges have gone through the ASH4 reader.
    pub fn window(&self, incoming: &Self, order: &[u32]) -> Result<Self, Error> {
        Ok(Self(Arc::new(self.0.expand(
            &incoming.0,
            order,
            &self.0,
        )?)))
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

/// Original preorder ID and parent slot, including nonresident leaves.
pub(super) struct Directory(Vec<(String, Option<usize>)>);

/// A decoded root and its compact browser projection share one validation pass.
pub struct Archive {
    pub checkpoint: Checkpoint,
    pub projection: Vec<u32>,
    pub strings: String,
}

impl Archive {
    pub fn read(input: &[u8], partial: bool) -> Result<Self, Error> {
        Self::decode(input, partial, None, &[], None)
    }

    /// Additional ranges share the validated header of the exact saved
    /// revision. Never parse or transfer the full sibling ID array again.
    pub fn leaves(input: &[u8], saved: &Checkpoint) -> Result<Self, Error> {
        Self::decode(input, true, Some(&saved.0), &[], None)
    }

    fn decode(
        mut input: &[u8],
        partial: bool,
        saved: Option<&Root>,
        mut plan: &[u32],
        prior: Option<&Checkpoint>,
    ) -> Result<Self, Error> {
        let incremental = prior.filter(|_| plan.get(1) == Some(&2));
        if (input.is_empty() && incremental.is_none()) || input.len() > LIMIT {
            return Err(invalid());
        }
        let mut header = saved.map_or(Value::Null, |root| root.header.as_ref().clone());
        let mut rows = Vec::new();
        if let Some(frame) = saved
            .and_then(|root| root.layers.first())
            .filter(|layer| layer.kind() == "frame")
        {
            rows.push(Row::Record(frame.materialize()));
        }
        let mut strings = Strings::default();
        let mut controls = Vec::new();
        let mut projection = vec![0];
        let length = input.len();
        let sparse = !plan.is_empty();
        let mut mask = Vec::new();
        while !input.is_empty() || !plan.is_empty() {
            let mut expected = 0;
            if sparse {
                let [count, source] = *plan.first_chunk::<2>().ok_or_else(invalid)?;
                plan = &plan[2..];
                expected = count as usize;
                if expected == 0 || expected > 32768 - mask.len() {
                    return Err(invalid());
                }
                mask.resize(mask.len() + expected, source != 0);
                if source == 0 {
                    continue;
                }
                if source > 1 {
                    let start = (source - 2) as usize;
                    let retained = prior
                        .and_then(|root| root.0.layers.get(start..)?.get(..expected))
                        .ok_or_else(invalid)?;
                    for layer in retained {
                        if incremental.is_none() && matches!(layer.kind(), "frame" | "group") {
                            return Err(invalid());
                        }
                        rows.push(Row::Ready(Arc::clone(layer)));
                    }
                    continue;
                }
            }
            let start = length - input.len();
            let mut prefix = Reader {
                bytes: input,
                end: length,
                keys: Vec::new(),
                fields: &mut projection,
                strings: &mut strings,
            };
            if prefix.take::<4>()? != MAGIC {
                return Err(invalid());
            }
            let size = prefix.count()?;
            let offset = prefix.count()?;
            let count = prefix.count()?;
            if sparse && count != expected {
                return Err(invalid());
            }
            let chunk = input.split_off(..size).ok_or_else(invalid)?;
            let metadata = chunk.get(16..offset).ok_or_else(invalid)?;
            projection.extend([
                count as u32,
                (start + offset) as u32,
                (size - offset) as u32,
            ]);
            let mut r = Reader {
                bytes: metadata,
                end: start + offset,
                keys: Vec::new(),
                fields: &mut projection,
                strings: &mut strings,
            };
            let value = r.value(0)?;
            if header.is_null() && incremental.is_none() {
                if !value.is_object() {
                    return Err(invalid());
                }
                header = value;
            } else if !value.is_null() {
                return Err(invalid());
            }
            for _ in 0..count {
                let item = r.row()?;
                if saved.is_some()
                    && let Row::Record(row) = &item
                    && !matches!(
                        row["kind"].as_str(),
                        Some("rectangle" | "ellipse" | "image" | "path")
                    )
                {
                    return Err(invalid());
                }
                rows.push(item);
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
        let mut directory = None;
        let header = if let Some(root) = incremental {
            let original = root.0.index.directory.as_ref().ok_or_else(invalid)?;
            original.restore(&mut rows, &mask)?;
            directory = Some(Arc::clone(original));
            Arc::clone(&root.0.header)
        } else {
            let artifact = header["artifactOrder"][0]
                .as_str()
                .ok_or_else(invalid)?
                .to_owned();
            validate_id(&artifact)?;
            let document = header["documentId"].as_str().ok_or_else(invalid)?;
            validate_id(document)?;
            if prior.is_some_and(|p| p.0.id() != document || p.0.artifact() != artifact) {
                return Err(invalid());
            }
            let composition = header
                .get_mut("artifacts")
                .and_then(|a| a.get_mut(&artifact))
                .filter(|c| c.is_object() && c.get("objects").is_none())
                .ok_or_else(invalid)?;
            if sparse {
                let mut present = mask.iter();
                let mut items = rows.iter_mut();
                let mut tree = Directory(Vec::with_capacity(mask.len()));
                ranges::prune(
                    &mut tree,
                    None,
                    composition["roots"].as_array_mut().ok_or_else(invalid)?,
                    &mut items,
                    &mut present,
                    0,
                )?;
                directory = Some(Arc::new(tree));
                if present.len() != 0 || items.len() != 0 {
                    return Err(invalid());
                }
            }
            if partial {
                let frame =
                    matches!(rows.first(), Some(Row::Record(row)) if row["kind"] == "frame");
                let ids = rows
                    .iter()
                    .skip(usize::from(frame))
                    .map(|row| row.id().map(Value::from))
                    .collect::<Result<Vec<_>, _>>()?;
                if frame && let Row::Record(first) = &mut rows[0] {
                    first["children"] = Value::Array(ids);
                } else {
                    composition["roots"] = Value::Array(ids);
                }
            }
            Arc::new(header)
        };
        let artifact = header["artifactOrder"][0].as_str().ok_or_else(invalid)?;
        projection[0] = controls.len() as u32;
        let assets = header["assets"].as_object().ok_or_else(invalid)?;
        let mut index = Index {
            directory,
            slots: HashMap::with_capacity(rows.len()),
            parents: Vec::with_capacity(rows.len()),
        };
        let mut layers = Vec::with_capacity(rows.len());
        let mut data = controls.as_slice();
        for row in rows {
            index.register(row.id()?, None)?;
            let fresh = incremental.is_some() && !matches!(row, Row::Ready(_));
            let shape = match row {
                Row::Path(header) => Arc::new(Layer::Path(if sparse {
                    PackedPath::deferred(header, &mut data)?
                } else {
                    PackedPath::indexed(header, &mut data)?
                })),
                Row::Ready(layer) => layer,
                Row::Record(row) => {
                    validate_shape(&row, assets)?;
                    if row["kind"] == "path" && row["nodes"].is_number() {
                        Arc::new(Layer::Path(PackedPath::read(row, &mut data)?))
                    } else {
                        layer(None, row)
                    }
                }
            };
            if fresh && !ranges::independent(&shape) {
                return Err(invalid());
            }
            layers.push(shape);
        }
        if !data.is_empty() {
            return Err(invalid());
        }
        let composition = &header["artifacts"][artifact];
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
                header,
                layers,
                index: Arc::new(index),
            })),
            projection,
            strings: strings.text,
        })
    }
}

impl Root {
    /// Original slots arrive in order. A high bit borrows a newly visible
    /// leaf from the validated disk table. No path or metadata is re-encoded.
    pub(in crate::store) fn expand(
        &self,
        disk: &Self,
        order: &[u32],
        saved: &Self,
    ) -> Result<Self, Error> {
        if self.id() != disk.id() || self.artifact() != disk.artifact() {
            return Err(invalid());
        }
        let mut index = Index {
            directory: None,
            slots: HashMap::with_capacity(order.len()),
            parents: Vec::with_capacity(order.len()),
        };
        let mut layers = Vec::with_capacity(order.len());
        // A skipped slot is an eviction. Every history root must still
        // match its saved leaf. Reject any plan that would lose an edit.
        let can_skip = |start: usize, end: usize| -> Result<(), Error> {
            if start == end {
                return Ok(());
            }
            let skipped = self.layers.get(start..end).ok_or_else(invalid)?;
            let baseline = saved.layers.get(start..end).ok_or_else(invalid)?;
            if !skipped.iter().zip(baseline).all(|(a, b)| {
                !matches!(a.kind(), "group" | "frame")
                    && (Arc::ptr_eq(a, b) || super::same_layer_bytes(a, b))
            }) {
                return Err(invalid());
            }
            Ok(())
        };
        let mut original = 0;
        let mut kept = 0;
        let mut children: HashMap<Option<usize>, Vec<Value>> = HashMap::new();
        let mut branch = Vec::new();
        for &key in order {
            let (source, slot) = if key & (1 << 31) == 0 {
                can_skip(original, key as usize)?;
                original = key as usize + 1;
                kept += 1;
                (self, key as usize)
            } else {
                (disk, (!key) as usize)
            };
            let item = source.layers.get(slot).ok_or_else(invalid)?;
            let parent = source.index.parents[slot].map(|i| source.layers[i].id());
            if key & (1 << 31) != 0 && matches!(item.kind(), "group" | "frame") {
                return Err(invalid());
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
            children
                .entry(parent_slot)
                .or_default()
                .push(Value::from(item.id()));
            index.register(item.id(), parent_slot)?;
            layers.push(Arc::clone(item));
        }
        can_skip(original, self.layers.len())?;
        if layers.len() == kept && kept == self.layers.len() {
            return Ok(self.clone());
        }
        let mut header = Arc::clone(&self.header);
        // An incoming run belongs to its disk parent, even when an edit
        // moved that parent. Rebuild only child lists that actually changed.
        for (slot, item) in layers.iter_mut().enumerate() {
            if !matches!(item.kind(), "frame" | "group") {
                continue;
            }
            let ids = Value::Array(children.remove(&Some(slot)).unwrap_or_default());
            if item.record().ok_or_else(invalid)?["children"] != ids {
                let mut value = item.materialize();
                value["children"] = ids;
                *item = layer(None, value);
            }
        }
        let roots = Value::Array(children.remove(&None).unwrap_or_default());
        if header["artifacts"][self.artifact()]["roots"] != roots {
            Arc::make_mut(&mut header)["artifacts"][self.artifact()]["roots"] = roots;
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

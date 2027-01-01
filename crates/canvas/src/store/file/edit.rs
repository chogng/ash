//! Plan structural edits against the pinned preorder table. The host projects
//! sibling indices directly into its immutable arrays, including lazy paths.

use std::collections::BTreeMap;
use std::collections::HashSet;
use std::sync::Arc;

use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;

use super::Layer;
use super::Root;
use crate::Error;
use crate::scene::Frame;
use crate::store::Store;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "type", deny_unknown_fields)]
enum Edit {
    Insert {
        center: [f64; 2],
        target: Option<String>,
    },
    Sizes {
        sizes: Vec<[f64; 2]>,
    },
    Component {
        change: VariantChange,
    },
    Front,
    Back,
    Forward,
    Backward,
    Duplicate,
    Wrap,
    Replace {
        parent: Option<String>,
    },
    Place {
        target: String,
        after: bool,
        copy: bool,
    },
    Arrange {
        axis: Axis,
        alignment: Option<Alignment>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", tag = "type", deny_unknown_fields)]
enum VariantChange {
    Append {
        source: String,
        label: String,
    },
    Properties {
        properties: Vec<String>,
        renamed: Option<[String; 2]>,
        default: String,
    },
    Value {
        source: String,
        property: String,
        value: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Axis {
    Horizontal,
    Vertical,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Alignment {
    Start,
    Center,
    End,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Plan<'a> {
    Order(Vec<(Option<&'a str>, Vec<Option<usize>>)>),
    Positions(Vec<f64>),
    Parent(Option<&'a str>),
    Variants(Vec<[f64; 5]>),
    Component(Value),
}

impl<T> Store<T> {
    /// A move on a drawing made entirely of primitives and plain frames
    /// cannot affect flow, inherited fields, interactions or connector routes.
    pub fn independent_positions(&self) -> bool {
        self.current
            .root
            .layers
            .iter()
            .all(|layer| match layer.as_ref() {
                super::Layer::Primitive { frame, .. } => frame[2] >= 0.001 && frame[3] >= 0.001,
                super::Layer::Rich(record) if record["kind"] == "frame" => {
                    record.as_object().is_some_and(|map| {
                        map.keys().all(|k| {
                            matches!(
                                k.as_str(),
                                "kind"
                                    | "id"
                                    | "x"
                                    | "y"
                                    | "width"
                                    | "height"
                                    | "rotation"
                                    | "fill"
                                    | "children"
                                    | "clip"
                                    | "name"
                                    | "locked"
                                    | "visible"
                            )
                        })
                    }) && record["width"].as_f64().is_some_and(|v| v >= 0.001)
                        && record["height"].as_f64().is_some_and(|v| v >= 0.001)
                }
                _ => false,
            })
    }

    /// Null entries in a sibling order insert the next prepared set of layers.
    /// Positions are in document order, even for distribution by visual bounds.
    pub fn plan_edit(&self, base: &str, slots: &[u32], command: &str) -> Result<String, Error> {
        self.check(base)?;
        let root = &self.current.root;
        let command = serde_json::from_str(command).map_err(|_| Error::InvalidBatch)?;
        let slots: Vec<_> = slots.iter().map(|&slot| slot as usize).collect();
        if slots.iter().any(|&slot| slot >= root.layers.len()) {
            return Err(Error::InvalidId);
        }
        let plan = root.plan(&slots, command)?;
        serde_json::to_string(&plan).map_err(|_| Error::InvalidBatch)
    }
}

impl Root {
    pub(super) fn in_instance(&self, mut slot: Option<usize>) -> bool {
        while let Some(i) = slot {
            if self.layers[i]
                .record()
                .is_some_and(|r| !r["instance"].is_null())
            {
                return true;
            }
            slot = self.index.parents[i];
        }
        false
    }

    /// Search the committed paint order without asking the host to construct
    /// an entry for every layer. Only candidate frames need world coordinates.
    fn insertion_parent(
        &self,
        center: [f64; 2],
        target: Option<&str>,
    ) -> Result<Option<&str>, Error> {
        let mut chain = Vec::new();
        for (slot, layer) in self.layers.iter().enumerate().rev() {
            if layer.kind() != "frame"
                || target.is_some_and(|id| id != layer.id())
                || layer
                    .record()
                    .is_some_and(|r| r["component"]["kind"] == "set")
                || self.in_instance(Some(slot))
            {
                continue;
            }
            if target.is_some() {
                return Ok(Some(layer.id()));
            }
            let mut parent = self.index.parents[slot];
            chain.clear();
            while let Some(i) = parent {
                chain.push(i);
                parent = self.index.parents[i];
            }
            let mut world = None;
            let mut scale = 1.;
            for &i in chain.iter().rev() {
                let ancestor = &self.layers[i];
                let frame = ancestor.frame()?;
                world = Some(world.map_or(frame, |p| frame.placed(p, scale)));
                if ancestor.kind() == "group" {
                    let width = ancestor
                        .record()
                        .and_then(|r| r["contentWidth"].as_f64())
                        .ok_or(Error::InvalidBatch)?;
                    scale *= frame.values()[2] / width;
                }
            }
            let frame = layer.frame()?;
            let frame = world.map_or(frame, |p| frame.placed(p, scale));
            let [x, y] = frame.local(center);
            let [_, _, w, h, _] = frame.values();
            if x >= 0. && y >= 0. && x <= w && y <= h {
                return Ok(Some(layer.id()));
            }
        }
        Ok(None)
    }

    fn variants(&self, slot: usize, sizes: &[[f64; 2]]) -> Result<Vec<[f64; 5]>, Error> {
        let layer = &self.layers[slot];
        if !self.size_variant(slot) {
            return Err(Error::InvalidBatch);
        }
        let [x, _, w, h, _] = layer.frame()?.values();
        let mut right = x + w;
        for (layer, parent) in self.layers.iter().zip(&self.index.parents) {
            if parent.is_none() {
                let [left, _, width, _, _] = layer.frame()?.values();
                right = right.max(left + width);
            }
        }
        let mut result = Vec::with_capacity(sizes.len());
        for &[width, height] in sizes {
            if width <= 0. || height <= 0. || w <= 0. || h <= 0. {
                return Err(Error::InvalidBatch);
            }
            let scale = (width / w).min(height / h);
            let (cw, ch) = (scale * w, scale * h);
            right += 40.;
            result.push([right - x, (width - cw) / 2., (height - ch) / 2., cw, ch]);
            right += width;
        }
        Ok(result)
    }

    /// Use committed component metadata. A property edit never needs child geometry,
    /// rich layer contents or another serialized copy of the variant table.
    fn variant_edit(&self, slot: usize, change: &VariantChange) -> Result<Value, Error> {
        let layer = &self.layers[slot];
        let set = &layer.record().ok_or(Error::InvalidBatch)?["component"];
        if set["kind"] != "set" {
            return Err(Error::InvalidBatch);
        }
        let children = (slot + 1..self.layers.len())
            .take_while(|&i| self.index.parents[i].is_some_and(|p| p >= slot))
            .filter(|&i| self.index.parents[i] == Some(slot))
            .map(|i| &self.layers[i]);
        if let VariantChange::Append { source, label } = change {
            let property = set["properties"][0].as_str().ok_or(Error::InvalidBatch)?;
            let mut names = HashSet::new();
            let mut right = 0_f64;
            let mut size = None;
            let mut suffix = 1;
            for child in children {
                let [x, _, w, h, _] = child.frame()?.values();
                right = right.max(x + w);
                if child.id() == source {
                    size = Some((w, h));
                }
                let main = child.record().ok_or(Error::InvalidBatch)?;
                names.insert(
                    main["component"]["variant"][property]
                        .as_str()
                        .ok_or(Error::InvalidBatch)?,
                );
                suffix += 1;
            }
            let (width, height) = size.ok_or(Error::InvalidId)?;
            if !label.contains("{0}") {
                return Err(Error::InvalidBatch);
            }
            let name = loop {
                let name = label.replace("{0}", &suffix.to_string());
                if !names.contains(name.as_str()) {
                    break name;
                }
                suffix += 1;
            };
            let height = layer.frame()?.values()[3].max(height + 48.);
            return Ok(
                json!({"x":right+24., "y":24., "width":right+width+48., "height":height, "name":name}),
            );
        }

        let mut mains = Vec::new();
        let mut changed = None;
        for child in children {
            let main = &child.record().ok_or(Error::InvalidBatch)?["component"];
            let mut values = json!({});
            match change {
                VariantChange::Properties {
                    properties,
                    renamed,
                    default,
                } => {
                    for property in properties {
                        let key = renamed
                            .as_ref()
                            .filter(|pair| pair[1] == *property)
                            .map_or(property, |pair| &pair[0]);
                        values[property] = main["variant"]
                            .get(key)
                            .cloned()
                            .unwrap_or_else(|| Value::from(default.as_str()));
                    }
                }
                VariantChange::Value {
                    source,
                    property,
                    value,
                } => {
                    if child.id() != source {
                        mains.push(main.clone());
                        continue;
                    }
                    changed = Some(mains.len());
                    values = main["variant"].clone();
                    values[property] = Value::from(value.as_str());
                }
                VariantChange::Append { .. } => unreachable!(),
            }
            mains.push(json!({"kind":"main", "variant":values}));
        }
        let component = match change {
            VariantChange::Properties { properties, .. } => {
                json!({"kind":"set","properties":properties})
            }
            _ => set.clone(),
        };
        let mut proposal = json!({"set":component, "mains":mains});
        if !crate::components::valid_variants(&proposal) {
            return Ok(Value::Null);
        }
        match change {
            VariantChange::Value { .. } => {
                Ok(proposal["mains"][changed.ok_or(Error::InvalidId)?].take())
            }
            _ => Ok(proposal),
        }
    }

    fn plan(&self, slots: &[usize], edit: Edit) -> Result<Plan<'_>, Error> {
        let selected: HashSet<_> = slots.iter().copied().collect();
        if selected.len() != slots.len() {
            return Err(Error::InvalidBatch);
        }
        let mut scopes = BTreeMap::new();
        for &slot in slots {
            if self.locked(self.layers[slot].id(), true) {
                return Err(Error::InvalidBatch);
            }
            let mut parent = self.index.parents[slot];
            while let Some(index) = parent {
                if selected.contains(&index)
                    || self.layers[index]
                        .record()
                        .is_some_and(|r| r.get("instance").is_some())
                {
                    return Err(Error::InvalidBatch);
                }
                parent = self.index.parents[index];
            }
            scopes
                .entry(self.index.parents[slot])
                .or_insert_with(Vec::new);
        }
        match &edit {
            Edit::Insert { center, target } => {
                if !slots.is_empty() {
                    return Err(Error::InvalidBatch);
                }
                return self
                    .insertion_parent(*center, target.as_deref())
                    .map(Plan::Parent);
            }
            Edit::Component { change } => {
                let &[slot] = slots else {
                    return Err(Error::InvalidBatch);
                };
                return self.variant_edit(slot, change).map(Plan::Component);
            }
            Edit::Sizes { sizes } => {
                let &[slot] = slots else {
                    return Err(Error::InvalidBatch);
                };
                return self.variants(slot, sizes).map(Plan::Variants);
            }
            Edit::Arrange { axis, alignment } => {
                if scopes.len() != 1 {
                    return Err(Error::InvalidBatch);
                }
                let frames = slots
                    .iter()
                    .map(|&i| self.layers[i].frame())
                    .collect::<Result<Vec<_>, _>>()?;
                let parent = self.index.parents[slots[0]]
                    .map(|p| {
                        let layer = &self.layers[p];
                        let mut size = layer.frame()?.values();
                        if let Some(group) = layer.record().filter(|r| r["kind"] == "group") {
                            size[2] = group["contentWidth"].as_f64().ok_or(Error::InvalidBatch)?;
                            size[3] = group["contentHeight"].as_f64().ok_or(Error::InvalidBatch)?;
                        }
                        Ok::<_, Error>([size[2], size[3]])
                    })
                    .transpose()?;
                return arrange(&frames, axis, alignment.as_ref(), parent).map(Plan::Positions);
            }
            Edit::Replace { parent } => {
                let parent = parent
                    .as_ref()
                    .map(|id| {
                        let &slot = self.index.slots.get(id).ok_or(Error::InvalidId)?;
                        if self.locked(id, true)
                            || self.in_instance(Some(slot))
                            || !matches!(self.layers[slot].kind(), "frame" | "group")
                        {
                            return Err(Error::InvalidBatch);
                        }
                        Ok(slot)
                    })
                    .transpose()?;
                if scopes.keys().any(|p| *p != parent) {
                    return Err(Error::InvalidBatch);
                }
                scopes.entry(parent).or_default();
            }
            Edit::Wrap if scopes.len() != 1 => return Err(Error::InvalidBatch),
            Edit::Place { .. } if slots.len() != 1 || self.index.parents[slots[0]].is_some() => {
                return Err(Error::InvalidBatch);
            }
            _ => {}
        }
        if scopes.is_empty() {
            return Ok(Plan::Order(vec![]));
        }
        for (slot, parent) in self.index.parents.iter().enumerate() {
            if let Some(siblings) = scopes.get_mut(parent) {
                siblings.push(slot);
            }
        }
        let mut result = Vec::new();
        for (parent, siblings) in scopes {
            let marked = |i: usize| selected.contains(&siblings[i]);
            let mut order: Vec<_> = (0..siblings.len()).map(Some).collect();
            match &edit {
                Edit::Front | Edit::Back => {
                    order.sort_by_key(|i| marked(i.unwrap()) == matches!(edit, Edit::Front));
                }
                Edit::Forward => {
                    for i in (1..order.len()).rev() {
                        if marked(order[i - 1].unwrap()) && !marked(order[i].unwrap()) {
                            order.swap(i - 1, i);
                        }
                    }
                }
                Edit::Backward => {
                    for i in 1..order.len() {
                        if marked(order[i].unwrap()) && !marked(order[i - 1].unwrap()) {
                            order.swap(i - 1, i);
                        }
                    }
                }
                Edit::Duplicate => {
                    order.clear();
                    for i in 0..siblings.len() {
                        order.push(Some(i));
                        if marked(i) {
                            order.push(None);
                        }
                    }
                }
                Edit::Wrap | Edit::Replace { .. } => {
                    let anchor = if matches!(edit, Edit::Wrap) {
                        slots.last()
                    } else {
                        slots.first()
                    };
                    order = siblings
                        .iter()
                        .enumerate()
                        .filter_map(|(i, s)| {
                            if Some(s) == anchor {
                                Some(None)
                            } else if marked(i) {
                                None
                            } else {
                                Some(Some(i))
                            }
                        })
                        .collect();
                    if anchor.is_none() {
                        order.push(None);
                    }
                }
                Edit::Place {
                    target,
                    after,
                    copy,
                } => {
                    let frames: Vec<_> = siblings
                        .iter()
                        .enumerate()
                        .filter_map(|(i, &slot)| (self.layers[slot].kind() == "frame").then_some(i))
                        .collect();
                    let src = frames
                        .iter()
                        .position(|&i| marked(i))
                        .ok_or(Error::InvalidBatch)?;
                    let dst = frames
                        .iter()
                        .position(|&i| self.layers[siblings[i]].id() == target)
                        .ok_or(Error::InvalidBatch)?;
                    if *copy {
                        order.insert(frames[dst] + usize::from(*after), None);
                    } else {
                        let mut moved = frames.clone();
                        let item = moved.remove(src);
                        let gap = dst + usize::from(*after);
                        moved.insert(gap - usize::from(gap > src), item);
                        for (&i, j) in frames.iter().zip(moved) {
                            order[i] = Some(j);
                        }
                    }
                }
                Edit::Arrange { .. }
                | Edit::Insert { .. }
                | Edit::Sizes { .. }
                | Edit::Component { .. } => unreachable!(),
            }
            if order.len() != siblings.len()
                || order.iter().copied().ne((0..siblings.len()).map(Some))
            {
                result.push((parent.map(|p| self.layers[p].id()), order));
            }
        }
        Ok(Plan::Order(result))
    }
}

fn arrange(
    frames: &[Frame],
    axis: &Axis,
    alignment: Option<&Alignment>,
    parent: Option<[f64; 2]>,
) -> Result<Vec<f64>, Error> {
    let axis = match axis {
        Axis::Horizontal => 0,
        Axis::Vertical => 1,
    };
    let mut bounds: Vec<_> = frames
        .iter()
        .enumerate()
        .map(|(i, &frame)| {
            let values = Frame::union([frame]).values();
            (i, values[axis], values[axis + 2])
        })
        .collect();
    let mut positions: Vec<_> = frames.iter().map(|f| f.values()[axis]).collect();
    if let Some(alignment) = alignment {
        let fraction = match alignment {
            Alignment::Start => 0.,
            Alignment::Center => 0.5,
            Alignment::End => 1.,
        };
        let (start, size) = if frames.len() == 1 {
            (0., parent.ok_or(Error::InvalidBatch)?[axis])
        } else {
            let union = Frame::union(frames.iter().copied()).values();
            (union[axis], union[axis + 2])
        };
        for (i, x, w) in bounds {
            positions[i] = positions[i] + start + size * fraction - x - w * fraction;
        }
    } else {
        if frames.len() < 3 {
            return Err(Error::InvalidBatch);
        }
        bounds.sort_by(|a, b| a.1.total_cmp(&b.1));
        let mut cursor = bounds[0].1;
        let last = bounds[bounds.len() - 1];
        let gap = (last.1 + last.2 - cursor - bounds.iter().map(|b| b.2).sum::<f64>())
            / (bounds.len() - 1) as f64;
        for (i, x, w) in bounds {
            positions[i] = positions[i] + cursor - x;
            cursor += w + gap;
        }
    }
    if !positions.iter().all(|x| x.is_finite()) {
        return Err(Error::InvalidBatch);
    }
    Ok(positions)
}

impl Root {
    fn affected_route(&self, other: &Root, slot: usize, link: &Value) -> bool {
        if !Arc::ptr_eq(&self.index, &other.index) {
            return true;
        }
        let changed = |i: usize| !Arc::ptr_eq(&self.layers[i], &other.layers[i]);
        let touches = |i| {
            let mut parent = Some(i);
            while let Some(index) = parent {
                if changed(index) {
                    return true;
                }
                parent = self.index.parents[index];
            }
            false
        };
        touches(slot)
            || ["from", "to"].iter().any(|field| {
                let Some(index) = link[field].as_str().and_then(|id| self.slot(id)) else {
                    return true;
                };
                // The first child of a labeled symbol supplies the port outline.
                touches(index)
                    || self.layers[index]
                        .record()
                        .filter(|shape| shape["kind"] == "group")
                        .and_then(|shape| shape["children"][0].as_str())
                        .and_then(|id| self.slot(id))
                        .is_some_and(changed)
            })
    }

    /// Ordinary edits on static artwork need no dependent pass. In particular,
    /// reading these flags must never expand packed controls or indexed leaves.
    pub(in crate::store) fn needs_resolution(&self, other: &Root) -> bool {
        self.layers
            .iter()
            .enumerate()
            .any(|(i, layer)| match layer.as_ref() {
                Layer::Primitive { frame, .. } => frame[2] < 0.001 || frame[3] < 0.001,
                Layer::Path(path) if path.header().is_some() => false,
                _ => layer.record().is_some_and(|s| {
                    s["width"].as_f64().is_some_and(|n| n < 0.001)
                        || s["height"].as_f64().is_some_and(|n| n < 0.001)
                        || s.get("connector")
                            .is_some_and(|link| self.affected_route(other, i, link))
                        || s["scrollPosition"] == "fixed"
                        || s["scene"].get("chart").is_some()
                        || matches!(s["textAutoResize"].as_str(), Some("width" | "height"))
                        || [
                            "autoLayout",
                            "constraints",
                            "sizeLimits",
                            "instance",
                            "interactions",
                            "flowStart",
                            "textRuns",
                            "bindings",
                            "styleBindings",
                        ]
                        .into_iter()
                        .any(|k| s.get(k).is_some())
                }),
            })
    }

    /// The host already owns the literal projection. Send only derived changes
    /// when every ownership edge and all sibling orders stayed in place.
    pub(in crate::store) fn projection_changes(&self, art: &Value) -> Option<Vec<Value>> {
        let rows = art["objects"].as_object()?;
        if rows.len() != self.layers.len()
            || art["roots"] != self.header["artifacts"][self.artifact()]["roots"]
        {
            return None;
        }
        let mut changes = vec![];
        for layer in &self.layers {
            let projected = rows.get(layer.id())?;
            let original = layer.record().and_then(|s| s.get("children"));
            if projected.get("children") != original || projected["kind"] != layer.kind() {
                return None;
            }
            let unchanged = match layer.as_ref() {
                Layer::Rich(value) => value == projected,
                _ => layer.materialize() == *projected,
            };
            // Layout and routing produce doubles, even for integral inputs.
            // Compare their canonical representation before replacing a row.
            if !unchanged && !super::codec::Writer::same_value(layer.as_ref(), projected) {
                changes.push(projected.clone());
            }
        }
        Some(changes)
    }
}

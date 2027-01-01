//! Component inheritance on the native object table. Slot numbers are local
//! to this batch. The retained layer IDs are the only persisted identities.
use std::cell::RefCell;
use std::collections::HashMap;
use std::collections::HashSet;

use serde_json::Value;
use serde_json::json;

use super::Node;
use super::TextMeasure;
use super::invalid;
use super::layout;
use super::merge;
use super::preorder;
use super::resources;
use crate::Error;
use crate::components;
use crate::components::Layer;
use crate::components::Patch;
use crate::components::Projection;

fn value<'a>(shape: &'a Value, key: &str) -> &'a Value {
    match key.split_once(':') {
        Some((group, name)) => &shape[group][name],
        None => &shape[key],
    }
}

fn differences(a: &Value, b: &Value) -> Vec<String> {
    let mut result = crate::store::schema::OVERRIDE_FIELDS
        .iter()
        .filter(|&&key| a[key] != b[key])
        .map(|&key| key.to_owned())
        .collect::<Vec<_>>();
    for group in ["bindings", "styleBindings", "variableModes"] {
        let mut keys = HashSet::new();
        for name in [a, b]
            .into_iter()
            .filter_map(|v| v[group].as_object())
            .flat_map(|m| m.keys())
        {
            if keys.insert(name) && a[group][name] != b[group][name] {
                result.push(format!("{group}:{name}"));
            }
        }
    }
    result
}

pub(super) fn record(art: &mut Value, old: &Value, nodes: &[Node]) -> Result<(), Error> {
    let mut inherited = vec![false; nodes.len()];
    for (slot, node) in nodes.iter().enumerate() {
        let shape = &mut art["objects"][&node.id];
        inherited[slot] =
            shape.get("instance").is_some() || node.parent.is_some_and(|p| inherited[p]);
        let prior = &old["objects"][&node.id];
        if !inherited[slot] || prior.is_null() || shape["overrides"] != prior["overrides"] {
            continue;
        }
        let fields = differences(shape, prior);
        if fields.is_empty() {
            continue;
        }
        let patch = components::literal_edit(&json!({"kind":shape["kind"],"fields":fields,
            "overrides":shape["overrides"].as_array().map_or(&[][..],Vec::as_slice)}));
        merge(shape, patch)?;
    }
    Ok(())
}

#[derive(Clone)]
struct Item {
    value: Value,
    children: Option<Vec<u32>>,
}

#[derive(Default)]
struct Graph {
    slots: HashMap<String, u32>,
    items: RefCell<Vec<Item>>,
    constraints: RefCell<HashMap<String, [Value; 2]>>,
}

impl Graph {
    fn load(&mut self, art: &Value) -> Result<Vec<u32>, Error> {
        let nodes = preorder(art)?;
        let mut roots = vec![];
        for node in &nodes {
            let slot = self.slots.len() as u32;
            if self.slots.insert(node.id.clone(), slot).is_some() {
                return Err(Error::InvalidOwnership);
            }
            if node.parent.is_none() {
                roots.push(slot);
            }
        }
        for node in nodes {
            let value = art["objects"][&node.id].clone();
            let children = value["children"]
                .as_array()
                .map(|list| {
                    list.iter()
                        .map(|id| {
                            id.as_str()
                                .and_then(|key| self.slots.get(key))
                                .copied()
                                .ok_or_else(invalid)
                        })
                        .collect::<Result<Vec<_>, _>>()
                })
                .transpose()?;
            self.items.get_mut().push(Item { value, children });
        }
        Ok(roots)
    }

    fn publish(
        self,
        roots: Vec<u32>,
        art: &mut Value,
        measure: &mut TextMeasure<'_>,
    ) -> Result<(), Error> {
        let items = self.items.into_inner();
        let mut shapes = json!({});
        let mut stack = roots;
        let mut visited = HashSet::new();
        while let Some(index) = stack.pop() {
            if !visited.insert(index) {
                return Err(Error::InvalidOwnership);
            }
            let item = &items[index as usize];
            let id = item.value["id"].as_str().ok_or_else(invalid)?;
            if shapes.get(id).is_some() {
                return Err(Error::InvalidOwnership);
            }
            shapes[id] = item.value.clone();
            if let Some(children) = &item.children {
                shapes[id]["children"] = Value::Array(
                    children
                        .iter()
                        .map(|&slot| items[slot as usize].value["id"].clone())
                        .collect(),
                );
                stack.extend(children);
            }
        }
        art["objects"] = shapes;
        if !self.constraints.borrow().is_empty() {
            let mut previous = art.clone();
            for (id, [w, h]) in self.constraints.into_inner() {
                if let Some(layer) = previous["objects"].get_mut(&id) {
                    layer["width"] = w;
                    layer["height"] = h;
                }
            }
            let nodes = preorder(art)?;
            layout::resolve(art, &previous, &nodes, false, measure)?;
        }
        Ok(())
    }
}

fn set(row: &mut Value, field: &str, val: &Value) -> Result<(), Error> {
    let (dest, key) = match field.split_once(':') {
        Some((group, key)) => {
            if row.get(group).is_none() {
                row[group] = json!({});
            }
            (&mut row[group], key)
        }
        None => (row, field),
    };
    let map = dest.as_object_mut().ok_or_else(invalid)?;
    if val.is_null() {
        map.shift_remove(key);
    } else {
        map.insert(key.to_owned(), val.clone());
    }
    Ok(())
}

impl Projection for Graph {
    type Failure = Error;

    fn read(&self, slot: u32) -> Result<Layer, Error> {
        let items = self.items.borrow();
        let item = items.get(slot as usize).ok_or_else(invalid)?;
        let s = &item.value;
        serde_json::from_value(json!({"id":s["id"],"kind":s["kind"],"name":s["name"],"sourceId":s["sourceId"],
            "overrides":s["overrides"].as_array().map_or(&[][..],Vec::as_slice),"hasOverrides":s.get("overrides").is_some(),
            "component":s["component"],"main":s["component"]["kind"]=="main","instance":s["instance"]["componentId"],
            "children":item.children})).map_err(|_|invalid())
    }

    fn find(&self, id: &str) -> Option<u32> {
        self.slots.get(id).copied()
    }
    fn cycle(&self) -> Error {
        Error::InvalidOwnership
    }

    fn apply(&self, slot: u32, patch: Patch) -> Result<u32, Error> {
        let mut items = self.items.borrow_mut();
        let mut item = items.get(slot as usize).ok_or_else(invalid)?.clone();
        let s = &mut item.value;
        for key in patch.remove {
            set(s, key, &Value::Null)?;
        }
        if let Some(id) = patch.id {
            s["id"] = Value::String(id);
        } else if patch.fresh {
            s["id"] = json!(uuid::Uuid::new_v4().to_string());
        }
        if let Some(id) = patch.source_id {
            s["sourceId"] = Value::String(id);
        }
        if let Some(main) = patch.instance {
            s["instance"] = json!({"componentId":main});
        }
        if let Some(values) = patch.overrides {
            s["overrides"] = json!(values);
        }
        if let Some(prev) = patch.previous {
            let previous = &items[prev as usize].value;
            for field in patch.copy {
                set(s, &field, value(previous, &field))?;
            }
            if let Some(base) = patch.layout {
                let original = &items[base as usize].value;
                self.constraints.borrow_mut().insert(
                    s["id"].as_str().ok_or_else(invalid)?.into(),
                    [original["width"].clone(), original["height"].clone()],
                );
            }
        }
        for key in patch.clear {
            if !value(s, &key).is_null() {
                set(s, &key, &Value::Null)?;
            }
        }
        if patch.children.is_some() {
            item.children = patch.children;
        }
        let index = items.len() as u32;
        items.push(item);
        Ok(index)
    }

    fn equal(&self, a: u32, b: u32, key: &str) -> bool {
        let rows = self.items.borrow();
        value(&rows[a as usize].value, key) == value(&rows[b as usize].value, key)
    }

    fn changes(&self, a: u32, b: u32) -> Vec<String> {
        let rows = self.items.borrow();
        differences(&rows[a as usize].value, &rows[b as usize].value)
    }
}

pub(super) fn resolve(
    art: &mut Value,
    resources: &Value,
    measure: &mut TextMeasure<'_>,
) -> Result<bool, Error> {
    let shapes = art["objects"].as_object().ok_or_else(invalid)?;
    if !shapes.values().any(|s| {
        s.get("instance").is_some()
            || s.get("component").is_some()
            || s.get("sourceId").is_some()
            || s.get("overrides").is_some()
    }) {
        return Ok(false);
    }
    let mut graph = Graph::default();
    let roots = graph.load(art)?;
    let mut all = roots.clone();
    for library in resources["libraries"].as_array().into_iter().flatten() {
        let file = &library["document"];
        let key = file["artifactOrder"][0].as_str().ok_or_else(invalid)?;
        let mut published = file["artifacts"][key].clone();
        let nodes = preorder(&published)?;
        resources::resolve(&mut published, resources, &nodes)?;
        all.extend(graph.load(&published)?);
    }
    if !components::validate(&graph, &all)? {
        return Err(Error::InvalidOwnership);
    }
    let operation = components::Operation::Resolve {
        styles: serde_json::from_value(crate::store::schema::style_fields())
            .map_err(|_| invalid())?,
    };
    let result = components::project(&graph, &roots, operation)?;
    graph.publish(result, art, measure)?;
    Ok(true)
}

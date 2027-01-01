//! Resolve published variables with the same alias graph and binding projector
//! as the inspector. A disabled publication still supplies existing bindings.
use std::collections::HashMap;

use serde_json::Value;
use serde_json::json;

use super::Node;
use super::apply_patch;
use super::invalid;
use super::merge;
use crate::Error;
use crate::bindings;

struct Graph<'a> {
    rows: Vec<i32>,
    literals: Vec<&'a Value>,
    variables: HashMap<&'a str, usize>,
    collections: &'a [Value],
    styles: HashMap<&'a str, &'a Value>,
}

impl<'a> Graph<'a> {
    fn new(catalog: &'a Value) -> Result<Self, Error> {
        let collections = catalog["collections"].as_array().ok_or_else(invalid)?;
        let entries = catalog["variables"].as_array().ok_or_else(invalid)?;
        let variables = entries
            .iter()
            .enumerate()
            .filter_map(|(i, v)| Some((v["id"].as_str()?, i)))
            .collect::<HashMap<_, _>>();
        let mut rows = vec![];
        let mut literals = vec![&Value::Null];
        for variable in entries {
            let i = collections
                .iter()
                .position(|c| c["id"] == variable["collectionId"])
                .ok_or_else(invalid)?;
            let owner = &collections[i];
            let modes = owner["modes"].as_array().ok_or_else(invalid)?;
            let fallback = modes
                .iter()
                .position(|m| m["id"] == owner["defaultMode"])
                .ok_or_else(invalid)?;
            rows.extend([i as i32, fallback as i32, modes.len() as i32]);
            for mode in modes {
                let val = &variable["values"][mode["id"].as_str().ok_or_else(invalid)?];
                if let Some(alias) = val["alias"].as_str() {
                    rows.push(variables.get(alias).map_or(0, |slot| -1 - *slot as i32));
                } else if val.is_null() {
                    rows.push(0);
                } else {
                    rows.push(literals.len() as i32);
                    literals.push(val);
                }
            }
        }
        let styles = catalog["styles"]
            .as_array()
            .ok_or_else(invalid)?
            .iter()
            .filter_map(|style| Some((style["id"].as_str()?, style)))
            .collect();
        Ok(Self {
            rows,
            literals,
            variables,
            collections,
            styles,
        })
    }

    fn selection(&self, modes: &Value) -> Vec<i32> {
        self.collections
            .iter()
            .map(|c| {
                let selected = &modes[c["id"].as_str().unwrap_or_default()];
                c["modes"]
                    .as_array()
                    .and_then(|m| m.iter().position(|item| item["id"] == *selected))
                    .map_or(-1, |i| i as i32)
            })
            .collect()
    }

    fn project(
        &self,
        s: &mut Value,
        modes: &Value,
        resolved: &[i32],
        fields: &Value,
    ) -> Result<(), Error> {
        let pairs = |map: &Value| {
            let mut result = json!({});
            for (name, id) in map.as_object().into_iter().flatten() {
                let value = id
                    .as_str()
                    .and_then(|key| self.variables.get(key))
                    .and_then(|&i| self.literals.get(resolved[i] as usize));
                result[name] = json!([value]);
            }
            result
        };
        let mut sources = vec![];
        let mut styles = vec![];
        let mut add = |key: &str, id: &Value, run: Option<usize>| {
            let Some(&style) = id.as_str().and_then(|id| self.styles.get(id)) else {
                return;
            };
            let kind = style["kind"].as_str().unwrap_or_default();
            let mut input = json!({"kind":kind,"expected":key,"run":run,"fields":fields[kind],"bindings":pairs(&style["bindings"])});
            if let Some(r) = run {
                input["overrides"] = s["textRuns"][r]["overrides"].clone();
            }
            if let Some(collection) = style["modeEffects"]["collectionId"].as_str() {
                input["modes"] = json!(
                    style["modeEffects"]["values"]
                        .as_object()
                        .map(|values| values.keys().collect::<Vec<_>>())
                );
                input["mode"] = modes[collection].clone();
                input["fallback"] = json!(
                    self.collections
                        .iter()
                        .find(|c| c["id"] == collection)
                        .map(|c| &c["defaultMode"])
                );
            }
            styles.push(input);
            sources.push((style, run));
        };
        for (key, id) in s["styleBindings"].as_object().into_iter().flatten() {
            add(key, id, None);
        }
        for (i, run) in s["textRuns"].as_array().into_iter().flatten().enumerate() {
            add("text", &run["styleId"], Some(i));
        }
        let plan = bindings::project(
            &json!({"kind":s["kind"],"layout":s.get("autoLayout").is_some(),"limits":s["sizeLimits"],
            "bindings":pairs(&s["bindings"]), "styles":styles}),
        );
        for step in plan["styles"].as_array().ok_or_else(invalid)? {
            let (style, run) = sources[step["index"].as_u64().ok_or_else(invalid)? as usize];
            let mut patch = json!({});
            for field in step["copy"].as_array().ok_or_else(invalid)? {
                let name = field.as_str().ok_or_else(invalid)?;
                patch[name] = style["values"][name].clone();
            }
            if let Some(mode) = step["mode"].as_str() {
                patch["effects"] = style["modeEffects"]["values"][mode].clone();
            }
            if let Some(r) = run {
                let target = &mut s["textRuns"][r]["style"];
                merge(target, patch)?;
                merge(target, step["set"].clone())?;
            } else {
                merge(s, patch)?;
                assign(s, &step["set"])?;
            }
        }
        assign(s, &plan["set"])
    }
}

fn assign(shape: &mut Value, fields: &Value) -> Result<(), Error> {
    for (key, value) in fields.as_object().ok_or_else(invalid)? {
        match key.as_str() {
            "minWidth" | "maxWidth" | "minHeight" | "maxHeight" => {
                shape["sizeLimits"][key] = value.clone()
            }
            "gap" | "crossGap" => shape["autoLayout"][key] = value.clone(),
            name if name.starts_with("padding") => {
                shape["autoLayout"]["padding"][name[7..].to_lowercase()] = value.clone()
            }
            "text" => apply_patch(shape, json!({"text":value}))?,
            // The legacy fill is a fallback only. A paint stack owns its own
            // color, including when a new solid has to populate an empty stack.
            "fill" if shape.get("fills").is_some() => {
                let paints = shape["fills"].as_array_mut().ok_or_else(invalid)?;
                let Some(paint) = paints.first_mut() else {
                    paints.push(
                        json!({"id":uuid::Uuid::new_v4().to_string(),"type":"solid","color":value}),
                    );
                    continue;
                };
                if paint["type"] == "solid" {
                    paint["color"] = value.clone();
                } else if let Some(stop) = paint["stops"].get_mut(0) {
                    stop["color"] = value.clone();
                }
            }
            _ => shape[key] = value.clone(),
        }
    }
    Ok(())
}

/// Read the requested variables in every mode of their own collection. Alias
/// references in other collections retain their published default selection.
pub fn variable_values(catalog: &Value, ids: &[&str]) -> Result<Value, Error> {
    let graph = Graph::new(catalog)?;
    let variables = catalog["variables"].as_array().ok_or_else(invalid)?;
    let empty = vec![0; graph.variables.len()];
    let mut cache = HashMap::new();
    let mut result = json!({});
    for &id in ids {
        let index = *graph.variables.get(id).ok_or_else(invalid)?;
        let collection = graph
            .collections
            .iter()
            .find(|item| item["id"] == variables[index]["collectionId"])
            .ok_or_else(invalid)?;
        let collection_id = collection["id"].as_str().ok_or_else(invalid)?;
        let mut values = json!({});
        for mode in collection["modes"].as_array().ok_or_else(invalid)? {
            let key = graph.selection(&json!({(collection_id):mode["id"]}));
            let resolved = match cache.entry(key) {
                std::collections::hash_map::Entry::Occupied(v) => v.into_mut(),
                std::collections::hash_map::Entry::Vacant(v) => {
                    let values = bindings::resolve(&graph.rows, v.key(), &empty)?;
                    v.insert(values)
                }
            };
            let slot = *resolved.get(index).ok_or_else(invalid)?;
            if slot != 0 {
                values[mode["name"].as_str().ok_or_else(invalid)?] =
                    (*graph.literals.get(slot as usize).ok_or_else(invalid)?).clone();
            }
        }
        result[id] = values;
    }
    Ok(result)
}

pub(super) fn resolve(art: &mut Value, resources: &Value, nodes: &[Node]) -> Result<(), Error> {
    if resources.is_null() {
        return Ok(());
    }
    let data = crate::store::schema::resource_catalog(resources, art)?;
    let graph = Graph::new(&data)?;
    let fields = crate::store::schema::style_fields();
    let mut scopes = vec![(
        nodes.len(),
        resources.get("modes").cloned().unwrap_or(json!({})),
    )];
    let mut cache = HashMap::new();
    let empty = vec![0; graph.variables.len()];
    for (i, node) in nodes.iter().enumerate() {
        while scopes.last().is_some_and(|(end, _)| *end <= i) {
            scopes.pop();
        }
        let shape = &mut art["objects"][&node.id];
        if let Some(overrides) = shape.get("variableModes") {
            let mut selection = scopes.last().ok_or_else(invalid)?.1.clone();
            merge(&mut selection, overrides.clone())?;
            scopes.push((node.end, selection));
        }
        if shape.get("bindings").is_none()
            && shape.get("styleBindings").is_none()
            && shape.get("sizeLimits").is_none()
            && shape.get("textRuns").is_none()
        {
            continue;
        }
        let modes = &scopes.last().ok_or_else(invalid)?.1;
        let key = graph.selection(modes);
        let resolved = match cache.entry(key) {
            std::collections::hash_map::Entry::Occupied(v) => v.into_mut(),
            std::collections::hash_map::Entry::Vacant(v) => {
                let values = bindings::resolve(&graph.rows, v.key(), &empty)?;
                v.insert(values)
            }
        };
        graph.project(shape, modes, resolved, &fields)?;
    }
    Ok(())
}

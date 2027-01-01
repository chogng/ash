//! The tool page is intentionally a projection. It must never reveal a
//! publication's source URI, disabled libraries or private layer trees.
use crate::Document;
use crate::Error;
use crate::Result;
use serde_json::Value;
use serde_json::json;
use std::collections::HashSet;

fn array(value: &Value) -> Result<&[Value]> {
    value.as_array().map(Vec::as_slice).ok_or(Error::Invalid)
}

pub fn validate_library(item: &Value) -> Result<()> {
    let file = &item["document"];
    let order = array(&file["artifactOrder"])?;
    if item["enabled"] != true
        || !item["id"].is_string()
        || item["id"] != file["documentId"]
        || !item["name"].is_string()
        || !item["version"].is_string()
        || !item["uri"].is_string()
        || order.len() != 1
        || !file["assets"].as_object().is_some_and(|m| m.is_empty())
        || !array(&file["resources"]["libraries"])?.is_empty()
    {
        return Err(Error::Invalid);
    }
    let key = order[0].as_str().ok_or(Error::Invalid)?;
    let composition = &file["artifacts"][key];
    if !array(&composition["roots"])?.is_empty()
        || !composition["objects"]
            .as_object()
            .is_some_and(|m| m.is_empty())
    {
        return Err(Error::Invalid);
    }
    ash_canvas::store::Store::open_manifest(file.clone(), ())?;
    Ok(())
}

fn fields(source: &Value, names: &[&str]) -> Value {
    Value::Object(
        names
            .iter()
            .filter_map(|&k| Some((k.to_string(), source.get(k)?.clone())))
            .collect(),
    )
}

fn number(n: &Value) -> String {
    n.as_f64().unwrap_or_default().to_string()
}

fn effects(value: &Value) -> String {
    let stack = if value.get("x").is_some() {
        std::slice::from_ref(value)
    } else {
        value.as_array().map_or(&[][..], Vec::as_slice)
    };
    let parts = stack
        .iter()
        .map(|e| {
            if e.get("x").is_some() {
                let prefix = if e["type"] == "inner-shadow" {
                    "inset "
                } else {
                    ""
                };
                format!(
                    "{prefix}{}px {}px {}px {}px {}",
                    number(&e["x"]),
                    number(&e["y"]),
                    number(&e["blur"]),
                    number(&e["spread"]),
                    e["color"].as_str().unwrap_or_default()
                )
            } else {
                format!(
                    "{} {}px",
                    e["type"].as_str().unwrap_or_default(),
                    number(&e["blur"])
                )
            }
        })
        .collect::<Vec<_>>();
    if parts.is_empty() {
        "none".to_owned()
    } else {
        parts.join(", ")
    }
}

fn shadows(resources: &Value, style: &Value) -> Result<Value> {
    let themed = &style["modeEffects"];
    if let Some(c) = array(&resources["collections"])?
        .iter()
        .find(|c| c["id"] == themed["collectionId"])
    {
        let mut result = json!({});
        for mode in array(&c["modes"])? {
            let id = mode["id"].as_str().ok_or(Error::Invalid)?;
            result[mode["name"].as_str().ok_or(Error::Invalid)?] =
                json!(effects(&themed["values"][id]));
        }
        Ok(result)
    } else {
        Ok(json!({"default":effects(&style["values"]["effects"])}))
    }
}

impl Document {
    pub fn resources_for_edit(&self, edits: &Value, approved: &[&Value]) -> Result<Option<Value>> {
        if approved.is_empty() {
            return Ok(None);
        }
        let mut resources = self
            .store
            .checkpoint()
            .manifest()
            .get("resources")
            .cloned()
            .unwrap_or_else(|| json!({"collections":[],"variables":[],"styles":[],"libraries":[]}));
        let libraries = resources["libraries"]
            .as_array_mut()
            .ok_or(Error::Invalid)?;
        let mut added = false;
        for &lib in approved {
            if !libraries.iter().any(|item| item["id"] == lib["id"])
                && array(edits)?
                    .iter()
                    .any(|e| e["type"] == "bindDesign" && e["system"] == lib["id"])
            {
                validate_library(lib)?;
                libraries.push(lib.clone());
                added = true;
            }
        }
        Ok(added.then_some(resources))
    }

    pub fn systems(&self, offset: usize, approved: &[&Value]) -> Result<Value> {
        if !matches!(self.kind.as_str(), "design" | "slides") {
            return Err(Error::Invalid);
        }
        let file = self.store.checkpoint().manifest();
        let resources = &file["resources"];
        let mut seen = HashSet::new();
        let mut available = Vec::new();
        for lib in resources["libraries"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(approved.iter().copied())
        {
            if !seen.insert(lib["id"].as_str().ok_or(Error::Invalid)?) || lib["enabled"] != true {
                continue;
            }
            let r = &lib["document"]["resources"];
            if !r.is_object() {
                continue;
            }
            let items = array(&r["variables"])?
                .iter()
                .filter(|v| v["type"] == "number" || v["type"] == "color")
                .chain(
                    array(&r["styles"])?
                        .iter()
                        .filter(|s| s["kind"] == "text" || s["kind"] == "effect"),
                )
                .collect::<Vec<_>>();
            if !items.is_empty() {
                available.push((lib, r, items));
            }
        }
        let mut index = offset;
        for (position, (lib, r, items)) in available.iter().enumerate() {
            if index >= items.len() {
                index -= items.len();
                continue;
            }
            let page = &items[index..items.len().min(index + 40)];
            let mut system = fields(lib, &["id", "name", "version"]);
            if index == 0 && lib["guidance"].as_str().is_some_and(|s| !s.is_empty()) {
                system["guidance"] = lib["guidance"].clone();
            }
            let mut themes = vec![];
            for collection in array(&r["collections"])? {
                let id = collection["id"].as_str().ok_or(Error::Invalid)?;
                let selected = resources["modes"]
                    .get(id)
                    .or_else(|| r["modes"].get(id))
                    .unwrap_or(&collection["defaultMode"]);
                for mode in array(&collection["modes"])? {
                    themes.push(json!({"id":mode["id"],"collectionId":id,"name":mode["name"],"default":mode["id"]==*selected}));
                }
            }
            let ids = page
                .iter()
                .filter(|v| v.get("type").is_some())
                .filter_map(|v| v["id"].as_str())
                .collect::<Vec<_>>();
            let values = ash_canvas::store::variable_values(r, &ids)?;
            let mut variables = vec![];
            let mut text = vec![];
            let mut effect = vec![];
            for &item in page {
                let id = item["id"].as_str().ok_or(Error::Invalid)?;
                let mut row = fields(item, &["id", "name", "usage", "type"]);
                if item["kind"] == "text" {
                    for (k, v) in item["values"].as_object().ok_or(Error::Invalid)? {
                        row[k] = v.clone();
                    }
                    text.push(row);
                } else if item["kind"] == "effect" {
                    row["values"] = shadows(r, item)?;
                    effect.push(row);
                } else {
                    if let Some(f) = item.get("tokenFamily") {
                        row["family"] = f.clone();
                    }
                    row["values"] = values[id].clone();
                    variables.push(row);
                }
            }
            system["themes"] = json!(themes);
            system["variables"] = json!(variables);
            system["textStyles"] = json!(text);
            system["effects"] = json!(effect);
            let next = (index + page.len() < items.len() || position + 1 < available.len())
                .then_some(offset + page.len());
            let response = json!({"systems":[system],"nextOffset":next});
            if response.to_string().len() > 512 * 1024 {
                return Err(Error::TooLarge);
            }
            return Ok(response);
        }
        Ok(json!({"systems":[],"nextOffset":null}))
    }
}

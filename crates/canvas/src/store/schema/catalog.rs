//! Catalog import and edited resource snapshots share the same alias graph.
//! Published libraries contribute symbols, never their embedded document trees.
use std::collections::{HashMap, HashSet};

use crate::Error;
use crate::store::invalid;
use serde_json::Value;
use serde_json::json;

use super::{color, digest, id, only, positive, valid_style};
use crate::bindings::{supports, validate_aliases};
use crate::store::validate_id;

fn named(v: &Value) -> bool {
    id(&v["id"])
        && v["name"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= 256)
}
fn within(value: &Value, limit: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| Some(s.encode_utf16().count() as u64) <= limit.as_u64())
}
fn modes(v: &Value) -> bool {
    v.as_object().is_some_and(|map| {
        map.iter()
            .all(|(key, val)| validate_id(key).is_ok() && id(val))
    })
}
pub(super) fn style_kind(kind: &str) -> bool {
    matches!(kind, "text" | "grid" | "fill" | "effect")
}

fn guide(g: &Value) -> bool {
    only(g, &["size", "color"]) && positive(&g["size"]) && color(&g["color"])
}

pub(super) fn valid_bindings(v: &Value) -> bool {
    let kind = v["kind"].as_str().unwrap_or_default();
    let layout = v.get("autoLayout").is_some();
    v.get("layoutGuide")
        .is_none_or(|g| kind == "frame" && guide(g))
        && v.get("variableModes").is_none_or(modes)
        && v.get("bindings").is_none_or(|b| {
            b.as_object().is_some_and(|m| {
                m.iter()
                    .all(|(key, value)| id(value) && supports(kind, layout, key))
            })
        })
        && v.get("styleBindings").is_none_or(|b| {
            b.as_object().is_some_and(|m| {
                m.iter().all(|(key, value)| {
                    id(value)
                        && style_kind(key)
                        && match key.as_str() {
                            "text" => kind == "text",
                            "grid" => kind == "frame",
                            _ => true,
                        }
                })
            })
        })
}

fn literal(kind: &str, v: &Value) -> bool {
    match kind {
        "number" => v.is_number(),
        "boolean" => v.is_boolean(),
        "string" => v.is_string(),
        "color" => color(v),
        _ => false,
    }
}

fn collection_modes(row: &Value) -> Option<HashSet<&str>> {
    if !named(row) || !only(row, &["id", "name", "modes", "defaultMode"]) {
        return None;
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for mode in row["modes"].as_array()? {
        if !named(mode)
            || !only(mode, &["id", "name"])
            || !ids.insert(mode["id"].as_str()?)
            || !names.insert(mode["name"].as_str()?)
        {
            return None;
        }
    }
    ids.contains(row["defaultMode"].as_str()?).then_some(ids)
}

fn publication(row: &Value, limit: &Value) -> bool {
    named(row)
        && only(
            row,
            &[
                "id", "name", "uri", "version", "enabled", "document", "guidance",
            ],
        )
        && row["uri"].as_str().is_some_and(|s| !s.is_empty())
        && digest(&row["version"])
        && row["enabled"].is_boolean()
        && row.get("guidance").is_none_or(|v| within(v, limit))
        && row["document"] == row["id"]
}

fn compatible(
    bindings: Option<&Value>,
    fields: Option<&Value>,
    types: &Value,
    variables: &HashMap<&str, usize>,
    rows: &[Value],
) -> Option<()> {
    if let Some(bindings) = bindings {
        for (key, target) in bindings.as_object()? {
            if !id(target)
                || types.get(key).is_none()
                || fields.is_some_and(|f| !f.as_array().is_some_and(|a| a.iter().any(|v| v == key)))
                || variables
                    .get(target.as_str()?)
                    .is_some_and(|&i| rows[i]["type"] != types[key])
            {
                return None;
            }
        }
    }
    Some(())
}

pub fn catalog(input: &Value) -> Option<()> {
    let v = &input["catalog"];
    if !only(
        v,
        &["collections", "variables", "styles", "modes", "libraries"],
    ) || v.get("modes").is_some_and(|m| !modes(m))
    {
        return None;
    }
    let mut ids = HashSet::new();
    let mut collections = HashMap::new();
    for collection in v["collections"].as_array()? {
        let key = collection["id"].as_str()?;
        if !ids.insert(key) {
            return None;
        }
        collections.insert(key, collection_modes(collection)?);
    }
    for lib in v["libraries"].as_array()? {
        if !publication(lib, &input["guidanceLimit"]) || !ids.insert(lib["id"].as_str()?) {
            return None;
        }
    }
    let rows = v["variables"].as_array()?;
    let mut variables = HashMap::new();
    let mut names = HashSet::new();
    let mut graph = Vec::new();
    for (i, row) in rows.iter().enumerate() {
        let key = row["id"].as_str()?;
        if !ids.insert(key) {
            return None;
        }
        variables.insert(key, i);
    }
    for row in rows {
        let owner = row["collectionId"].as_str()?;
        let expected = collections.get(owner)?;
        let values = row["values"].as_object()?;
        let kind = row["type"].as_str()?;
        if !named(row)
            || !only(
                row,
                &[
                    "id",
                    "name",
                    "collectionId",
                    "type",
                    "values",
                    "tokenFamily",
                    "usage",
                ],
            )
            || !matches!(kind, "number" | "color" | "string" | "boolean")
            || !names.insert((owner, row["name"].as_str()?))
            || values.len() != expected.len()
            || row
                .get("usage")
                .is_some_and(|s| !within(s, &input["usageLimit"]))
            || row.get("tokenFamily").is_some_and(|f| {
                kind != "number" || !matches!(f.as_str(), Some("spacing" | "radius" | "size"))
            })
        {
            return None;
        }
        graph.extend([0, 0, values.len() as i32]);
        for (mode, value) in values {
            if !expected.contains(mode.as_str()) {
                return None;
            }
            let mut edge = 0;
            if value.is_object() {
                if !only(value, &["alias"]) || !id(&value["alias"]) {
                    return None;
                }
                if let Some(&index) = variables.get(value["alias"].as_str()?) {
                    if rows[index]["type"] != kind {
                        return None;
                    }
                    edge = -(index as i32 + 1);
                }
            } else if !literal(kind, value) {
                return None;
            }
            graph.push(edge);
        }
    }
    validate_aliases(&graph).ok()?;
    let mut styles = HashMap::new();
    for style in v["styles"].as_array()? {
        let kind = style["kind"].as_str()?;
        let fields = input["fields"].get(kind)?;
        let values = &style["values"];
        let key = style["id"].as_str()?;
        if !named(style)
            || !ids.insert(key)
            || !only(
                style,
                &[
                    "id",
                    "name",
                    "kind",
                    "values",
                    "bindings",
                    "usage",
                    "modeEffects",
                ],
            )
            || style
                .get("usage")
                .is_some_and(|s| !within(s, &input["usageLimit"]))
            || !values.as_object()?.keys().all(|key| {
                fields
                    .as_array()
                    .is_some_and(|a| a.iter().any(|k| k == key))
            })
            || kind == "text" && !valid_style(values)
            || super::appearance::validate(values).is_err()
            || values.get("layoutGuide").is_some_and(|g| !guide(g))
            || values.get("fill").is_some_and(|c| !color(c))
        {
            return None;
        }
        if let Some(theme) = style.get("modeEffects") {
            let expected = collections.get(theme["collectionId"].as_str()?)?;
            let map = theme["values"].as_object()?;
            if kind != "effect"
                || !only(theme, &["collectionId", "values"])
                || !map.values().all(super::appearance::effects)
                || map.len() != expected.len()
                || !map.keys().all(|k| expected.contains(k.as_str()))
            {
                return None;
            }
        }
        compatible(
            style.get("bindings"),
            Some(fields),
            &input["types"],
            &variables,
            rows,
        )?;
        styles.insert(key, kind);
    }
    for subscriber in input["subscribers"].as_array()? {
        compatible(
            subscriber.get("bindings"),
            None,
            &input["types"],
            &variables,
            rows,
        )?;
        if let Some(bindings) = subscriber.get("styleBindings") {
            for (kind, key) in bindings.as_object()? {
                if styles
                    .get(key.as_str()?)
                    .is_some_and(|&target| target != kind)
                {
                    return None;
                }
            }
        }
    }
    Some(())
}

pub(in crate::store) fn style_fields() -> Value {
    json!({
        "fill":["fill","fills"],
        "text":["fontFamily","fontSize","fontWeight","fontStyle","lineHeight","lineHeightUnit",
            "letterSpacing","letterSpacingUnit","textDecoration","textCase","textWrap","textTrim",
            "paragraphSpacing","paragraphIndent","listType","fontFeatures","fontVariations"],
        "effect":["effects"], "grid":["layoutGuide"]
    })
}

pub(in crate::store) fn resource_catalog(resources: &Value, art: &Value) -> Result<Value, Error> {
    let mut catalog = Value::Object(
        resources
            .as_object()
            .ok_or_else(invalid)?
            .iter()
            .filter(|(key, _)| *key != "libraries")
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
    );
    let mut subscribers = vec![];
    let mut collect = |composition: &Value| {
        for shape in composition["objects"]
            .as_object()
            .into_iter()
            .flat_map(|map| map.values())
        {
            let mut entry = json!({});
            for key in ["bindings", "styleBindings"] {
                if let Some(value) = shape.get(key) {
                    entry[key] = value.clone();
                }
            }
            if entry.as_object().is_some_and(|v| !v.is_empty()) {
                subscribers.push(entry);
            }
        }
    };
    collect(art);
    let mut libraries = vec![];
    for item in resources["libraries"].as_array().ok_or_else(invalid)? {
        let mut metadata = Value::Object(
            item.as_object()
                .ok_or_else(invalid)?
                .iter()
                .filter(|(key, _)| *key != "document")
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
        );
        let file = &item["document"];
        metadata["document"] = file["documentId"].clone();
        libraries.push(metadata);
        let key = file["artifactOrder"][0].as_str().ok_or_else(invalid)?;
        collect(&file["artifacts"][key]);
        for k in ["collections", "variables", "styles"] {
            if let Some(values) = file["resources"][k].as_array() {
                catalog[k]
                    .as_array_mut()
                    .ok_or_else(invalid)?
                    .extend(values.iter().cloned());
            }
        }
    }
    catalog["libraries"] = Value::Array(libraries);
    let mut types =
        json!({"fill":"color","visible":"boolean","text":"string","fontFamily":"string"});
    for name in [
        "width",
        "height",
        "opacity",
        "fontSize",
        "fontWeight",
        "lineHeight",
        "letterSpacing",
        "strokeWidth",
        "minWidth",
        "maxWidth",
        "minHeight",
        "maxHeight",
        "gap",
        "crossGap",
        "paddingTop",
        "paddingRight",
        "paddingBottom",
        "paddingLeft",
    ] {
        types[name] = json!("number");
    }
    let mut input = json!({"subscribers":subscribers,"fields":style_fields(),"types":types,"guidanceLimit":16384,"usageLimit":1024});
    input["catalog"] = catalog;
    if !crate::store::valid_record("catalog", &input) {
        return Err(invalid());
    }
    Ok(input["catalog"].take())
}

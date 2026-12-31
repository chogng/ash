use std::collections::HashSet;

use serde_json::Value;

use super::Projection;
use super::link_checks;

/// Component names and property values have the same UTF-16 limits as the inspector.
pub fn valid_component(value: &Value) -> bool {
    fn name(s: &str) -> bool {
        !s.trim().is_empty() && s.encode_utf16().count() <= 256
    }
    let Some(object) = value.as_object() else {
        return false;
    };
    match value["kind"].as_str() {
        Some("set") => {
            object.len() == 2
                && value["properties"].as_array().is_some_and(|fields| {
                    let mut seen = HashSet::new();
                    (1..=32).contains(&fields.len())
                        && fields
                            .iter()
                            .all(|field| field.as_str().is_some_and(|s| name(s) && seen.insert(s)))
                })
        }
        Some("main") => {
            object.len() == 1
                || object.len() == 2
                    && value["variant"].as_object().is_some_and(|fields| {
                        fields
                            .iter()
                            .all(|(k, v)| name(k) && v.as_str().is_some_and(name))
                    })
        }
        _ => false,
    }
}

fn variant_key(set: &Value, main: &Value) -> Option<Vec<String>> {
    let keys = set["properties"].as_array()?;
    let values = main["variant"].as_object()?;
    if keys.len() != values.len() {
        return None;
    }
    keys.iter()
        .map(|k| values.get(k.as_str()?)?.as_str().map(str::to_owned))
        .collect()
}

/// Edits carry only the proposed component metadata, never the layer tree.
pub fn valid_variants(input: &Value) -> bool {
    let set = &input["set"];
    let mut combinations = HashSet::new();
    set["kind"] == "set"
        && valid_component(set)
        && input["mains"].as_array().is_some_and(|mains| {
            mains.iter().all(|main| {
                main["kind"] == "main"
                    && valid_component(main)
                    && variant_key(set, main).is_some_and(|key| combinations.insert(key))
            })
        })
}

/// Match the requested property, retaining as many other values as possible.
/// A tie keeps the first variant in document order.
pub fn match_variant(input: &Value) -> Option<usize> {
    let property = input["property"].as_str()?;
    let current = input["current"].as_object()?;
    input["variants"]
        .as_array()?
        .iter()
        .enumerate()
        .filter(|(_, row)| row.get(property) == input.get("value"))
        .max_by_key(|(i, row)| {
            (
                current
                    .iter()
                    .filter(|(key, value)| row.get(*key) == Some(*value))
                    .count(),
                std::cmp::Reverse(*i),
            )
        })
        .map(|(i, _)| i)
}

/// Ownership follows containment only. Cycle detection also follows links,
/// including local instances of a component supplied by an imported library.
pub fn validate<P: Projection>(host: &P, roots: &[u32]) -> Result<bool, P::Failure> {
    let mut stack: Vec<_> = roots.iter().map(|&s| (s, false, false)).collect();
    let mut seen = HashSet::new();
    let mut links = false;
    while let Some((slot, inside, in_set)) = stack.pop() {
        if !seen.insert(slot) {
            return Ok(false);
        }
        let node = host.read(slot)?;
        if !inside && (node.source_id.is_some() || node.has_overrides && node.instance.is_none()) {
            return Ok(false);
        }
        let set = node.component["kind"] == "set";
        if !node.component.is_null()
            && (inside
                || !valid_component(&node.component)
                || !in_set && node.component.get("variant").is_some())
        {
            return Ok(false);
        }
        if let Some(id) = &node.instance {
            links = true;
            if let Some(source) = host.find(id)
                && !host.read(source)?.main
            {
                return Ok(false);
            }
        }
        let mut combinations = HashSet::new();
        for child in node.children.unwrap_or_default() {
            if set {
                let variant = host.read(child)?;
                if !variant.main
                    || !variant_key(&node.component, &variant.component)
                        .is_some_and(|key| combinations.insert(key))
                {
                    return Ok(false);
                }
            }
            stack.push((child, inside || node.instance.is_some(), set));
        }
    }
    if links {
        for allowed in link_checks(host, roots, None) {
            if !allowed? {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

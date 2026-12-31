use std::collections::HashSet;

use serde_json::Value;

use super::Projection;
use super::can_link;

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
                let Some(values) = variant.component["variant"].as_object() else {
                    return Ok(false);
                };
                let Some(keys) = node.component["properties"].as_array() else {
                    return Ok(false);
                };
                if !variant.main || values.len() != keys.len() {
                    return Ok(false);
                }
                let Some(key) = keys
                    .iter()
                    .map(|k| values.get(k.as_str()?)?.as_str().map(str::to_owned))
                    .collect::<Option<Vec<_>>>()
                else {
                    return Ok(false);
                };
                if !combinations.insert(key) {
                    return Ok(false);
                }
            }
            stack.push((child, inside || node.instance.is_some(), set));
        }
    }
    if links {
        can_link(host, roots, None)
    } else {
        Ok(true)
    }
}

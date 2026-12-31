//! References embedded in rich layers. Copying and deleting targets traverse
//! the same action tree. Neither operation needs any vector control data.

use std::collections::HashMap;
use std::collections::HashSet;

use serde::Deserialize;
use serde_json::Value;

use crate::Error;

fn actions(items: &mut Value, keep: &mut impl FnMut(&mut Value) -> bool) {
    if let Some(items) = items.as_array_mut() {
        items.retain_mut(|action| {
            if !keep(action) {
                return false;
            }
            if let Some(branches) = action.get_mut("branches").and_then(Value::as_array_mut) {
                for branch in branches {
                    actions(&mut branch["actions"], keep);
                }
            }
            true
        });
    }
}

fn references(layer: &mut Value, resolve: impl Fn(&str, bool) -> Option<String>) {
    if let Some(rules) = layer.get_mut("interactions").and_then(Value::as_array_mut) {
        rules.retain_mut(|rule| {
            actions(&mut rule["actions"], &mut |action| {
                let Some(target) = action["destination"].as_str() else {
                    return true;
                };
                let Some(next) = resolve(target, action["action"] == "scrollTo") else {
                    return false;
                };
                action["destination"] = Value::String(next);
                true
            });
            !rule["actions"].as_array().is_some_and(Vec::is_empty)
        });
    }
    if let Some(runs) = layer.get_mut("textRuns").and_then(Value::as_array_mut) {
        for run in runs {
            let Some(id) = run["style"]["textLink"]
                .as_str()
                .and_then(|s| s.strip_prefix("#frame-"))
            else {
                continue;
            };
            match resolve(id, false) {
                Some(id) => run["style"]["textLink"] = Value::String(format!("#frame-{id}")),
                None => {
                    if let Some(style) = run["style"].as_object_mut() {
                        style.shift_remove("textLink");
                    }
                }
            }
        }
    }
}

pub fn copy_links(input: &str, ids: &str) -> Result<String, Error> {
    let ids: HashMap<&str, &str> = serde_json::from_str(ids).map_err(|_| Error::InvalidBatch)?;
    let mut layers: Vec<Value> = serde_json::from_str(input).map_err(|_| Error::InvalidBatch)?;
    let remap = |id: &mut Value| {
        if let Some(next) = id.as_str().and_then(|key| ids.get(key)) {
            *id = Value::from(*next);
        }
    };
    for layer in &mut layers {
        references(layer, |id, _| {
            Some(ids.get(id).copied().unwrap_or(id).to_owned())
        });
        if let Some(wire) = layer.get_mut("connector") {
            if ["from", "to"]
                .iter()
                .all(|key| wire[key].as_str().is_some_and(|id| ids.contains_key(id)))
            {
                remap(&mut wire["from"]);
                remap(&mut wire["to"]);
            } else {
                *wire = Value::Null;
            }
        }
        if let Some(scene) = layer.get_mut("scene") {
            if let Some(items) = scene.get_mut("portrait").and_then(Value::as_array_mut) {
                for item in items {
                    remap(&mut item["id"]);
                }
            }
            if let Some(chart) = scene.get_mut("chart") {
                remap(&mut chart["headline"]);
                if let Some(items) = chart.get_mut("markers").and_then(Value::as_array_mut) {
                    for item in items {
                        remap(item);
                    }
                }
                if let Some(items) = chart.get_mut("columns").and_then(Value::as_array_mut) {
                    for item in items {
                        remap(&mut item["bar"]);
                        remap(&mut item["label"]);
                    }
                }
            }
        }
    }
    serde_json::to_string(&layers).map_err(|_| Error::InvalidBatch)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layer<'a> {
    id: &'a str,
    source_id: Option<&'a str>,
    frame: bool,
    component: Option<&'a str>,
    instance: bool,
    parent: Option<usize>,
    links: Option<Value>,
}

impl<T> super::Store<T> {
    pub fn reconcile_links(&self, input: &str) -> Result<String, Error> {
        reconcile(input, self.current.root.link_layers())
    }
}

pub(super) fn reconcile<'a>(
    input: &str,
    previous: impl Iterator<Item = (&'a str, bool)>,
) -> Result<String, Error> {
    process(input, previous, None)
}

/// Import and deletion use the same scope index, including source IDs
/// projected into nested instances. Unpublished library targets stay inert.
pub fn invalid_links(input: &str, types: &str) -> bool {
    let Ok(types) = serde_json::from_str(types) else {
        return true;
    };
    process(input, std::iter::empty(), Some(&types)).is_err()
}

fn valid_types(action: &Value, variables: &Value) -> bool {
    use crate::prototype::infer;
    if action["action"] == "setVariable" {
        let value = &action["value"];
        let Some(kind) = infer(value, variables) else {
            return false;
        };
        let target = action["variableId"]
            .as_str()
            .and_then(|id| variables[id].as_str());
        if let Some(expected) = target
            && !kind.is_empty()
            && kind != expected
            && !(expected == "color"
                && value["kind"] == "literal"
                && value["value"]
                    .as_str()
                    .is_some_and(super::file::valid_color))
        {
            return false;
        }
    }
    action
        .get("branches")
        .and_then(Value::as_array)
        .is_none_or(|branches| {
            branches.iter().all(|branch| {
                branch.get("condition").is_none_or(|condition| {
                    matches!(infer(condition, variables), Some("" | "boolean"))
                })
            })
        })
}

fn process<'a>(
    input: &str,
    previous: impl Iterator<Item = (&'a str, bool)>,
    variables: Option<&Value>,
) -> Result<String, Error> {
    let mut layers: Vec<Layer<'_>> =
        serde_json::from_str(input).map_err(|_| Error::InvalidBatch)?;
    let current: HashSet<_> = layers.iter().map(|l| l.id).collect();
    let screen = |l: &Layer<'_>| l.frame && l.parent.is_none() && l.component.is_none();
    let targets: HashSet<_> = layers
        .iter()
        .filter(|l| screen(l) || l.component == Some("main"))
        .map(|l| l.id)
        .collect();
    let variants: HashSet<_> = layers
        .iter()
        .filter(|l| l.component == Some("main"))
        .map(|l| l.id)
        .collect();
    let mut removed = HashSet::new();
    let mut deleted = HashSet::new();
    for (id, frame) in previous {
        if frame && !targets.contains(id) {
            removed.insert(id);
        }
        if !current.contains(id) {
            deleted.insert(id);
        }
    }
    let mut results = Vec::new();
    let mut scopes: Vec<(Option<usize>, Option<usize>)> = Vec::new();
    let mut allowed: HashMap<usize, HashSet<&str>> = HashMap::new();
    for (i, layer) in layers.iter().enumerate() {
        let (mut root, mut component) = match layer.parent {
            Some(parent) => *scopes.get(parent).ok_or(Error::InvalidOwnership)?,
            None => (None, None),
        };
        if screen(layer) {
            root = Some(i);
        }
        if layer.component == Some("main") || layer.instance {
            component = Some(i);
        }
        scopes.push((root, component));
        // A nested instance owns its own actions but its contents are
        // still scroll targets of the enclosing component definition.
        let mut scope = root.or(component);
        while let Some(index) = scope {
            let ids = allowed.entry(index).or_default();
            ids.insert(layer.id);
            ids.extend(layer.source_id);
            if root.is_some() {
                break;
            }
            scope = layers[index].parent.and_then(|parent| scopes[parent].1);
        }
    }
    for (layer, (root, component)) in layers.iter_mut().zip(scopes) {
        let Some(mut links) = layer.links.take() else {
            continue;
        };
        let scope = root.or(component).and_then(|s| allowed.get(&s));
        if let Some(types) = variables {
            if links.get("flowStart").is_some() && !screen(layer) {
                return Err(Error::InvalidOwnership);
            }
            if let Some(rules) = links.get_mut("interactions").and_then(Value::as_array_mut) {
                let mut valid = true;
                for rule in rules {
                    actions(&mut rule["actions"], &mut |action| {
                        if !valid_types(action, types) {
                            valid = false;
                        }
                        if let Some(id) = action["destination"]
                            .as_str()
                            .filter(|id| current.contains(id))
                        {
                            let accepted = match action["action"].as_str() {
                                Some("scrollTo") => scope.is_some_and(|ids| ids.contains(id)),
                                Some("changeTo") => variants.contains(id),
                                Some("navigate" | "swap" | "overlay") => {
                                    targets.contains(id) && !variants.contains(id)
                                }
                                _ => true,
                            };
                            if !accepted {
                                valid = false;
                            }
                        }
                        true
                    });
                }
                if !valid {
                    return Err(Error::InvalidDocument);
                }
            }
            continue;
        }
        let before = links.clone();
        references(&mut links, |id, scroll| {
            let keep = if scroll {
                !deleted.contains(id)
                    && (!current.contains(id) || scope.is_some_and(|ids| ids.contains(id)))
            } else {
                !removed.contains(id)
            };
            keep.then(|| id.to_owned())
        });
        if links.get("flowStart").is_some() && !screen(layer) {
            links["flowStart"] = Value::Null;
        }
        if before != links {
            results.push((layer.id, links));
        }
    }
    serde_json::to_string(&results).map_err(|_| Error::InvalidBatch)
}

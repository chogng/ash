//! A host retains immutable layer payloads and can lay out a projected tree.
//! The resolver only traverses ownership and instance edges. Vector data,
//! glyphs and assets never have to cross the boundary during inheritance.

mod edit;
mod validate;
pub use validate::validate;
pub use validate::{match_variant, valid_component, valid_variants};
#[cfg(test)]
mod tests;

pub use edit::link_checks;

use std::collections::HashMap;
use std::collections::HashSet;
use std::collections::VecDeque;

use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    id: String,
    kind: String,
    name: Option<String>,
    main: bool,
    #[serde(default)]
    component: serde_json::Value,
    #[serde(default)]
    has_overrides: bool,
    instance: Option<String>,
    source_id: Option<String>,
    #[serde(default)]
    overrides: Vec<String>,
    children: Option<Vec<u32>>,
}

fn can_override(kind: &str, key: &str) -> bool {
    kind != "text" || !matches!(key, "width" | "height")
}

/// Process only the field names whose immutable payloads differ. Explicit
/// rebindings are left to the originating command, including instance resets.
pub fn literal_edit(input: &serde_json::Value) -> serde_json::Value {
    use serde_json::{Value, json};
    let mut patch = json!({});
    let fields = input["fields"].as_array().map_or(&[][..], Vec::as_slice);
    let mut changes = fields.to_vec();
    for group in ["bindings", "styleBindings"] {
        let Some(mut entries) = input[group].as_object().cloned() else {
            continue;
        };
        let before = entries.len();
        entries.retain(|key, _| {
            let detach = if group == "bindings" {
                input["properties"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| v == key.as_str()))
            } else {
                input["styles"][key]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|v| fields.contains(v)))
            };
            if detach {
                changes.push(Value::String(format!("{group}:{key}")));
            }
            !detach
        });
        if before != entries.len() {
            patch[group] = Value::Object(entries);
        }
    }
    if let Some(current) = input["overrides"].as_array() {
        let mut owned = current.clone();
        for field in changes {
            if field
                .as_str()
                .is_some_and(|key| can_override(input["kind"].as_str().unwrap_or_default(), key))
                && !owned.contains(&field)
            {
                owned.push(field);
            }
        }
        if owned.len() != current.len() {
            patch["overrides"] = Value::Array(owned);
        }
    }
    patch
}

impl Layer {
    fn key(&self) -> (String, String) {
        (
            self.kind.clone(),
            self.name.as_ref().unwrap_or(&self.kind).clone(),
        )
    }
    fn owns(&self, key: &str) -> bool {
        self.overrides.iter().any(|s| s == key)
    }
}

/// A projection has transaction-local handles. The host copies opaque fields
/// by name, preserving absent properties and sharing unchanged objects.
pub trait Projection {
    type Failure;
    fn read(&self, slot: u32) -> Result<Layer, Self::Failure>;
    fn find(&self, id: &str) -> Option<u32>;
    fn apply(&self, slot: u32, patch: Patch) -> Result<u32, Self::Failure>;
    fn equal(&self, first: u32, second: u32, key: &str) -> bool;
    fn changes(&self, first: u32, second: u32) -> Vec<String>;
    fn cycle(&self) -> Self::Failure;
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub(crate) previous: Option<u32>,
    pub(crate) id: Option<String>,
    pub(crate) fresh: bool,
    pub(crate) source_id: Option<String>,
    pub(crate) instance: Option<String>,
    pub(crate) overrides: Option<Vec<String>>,
    pub(crate) remove: Vec<&'static str>,
    pub(crate) copy: Vec<String>,
    pub(crate) clear: Vec<String>,
    pub(crate) children: Option<Vec<u32>>,
    pub(crate) layout: Option<u32>,
    pub(crate) main_x: Option<f64>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Operation {
    Resolve {
        styles: HashMap<String, Vec<String>>,
    },
    Remap {
        target: u32,
        previous: Option<u32>,
        variant: bool,
    },
    Reset {
        field: Option<String>,
    },
    Detach,
    Clone,
    Push {
        target: u32,
    },
    Restore {
        id: String,
        x: f64,
        width: f64,
    },
}

struct Resolver<'a, P> {
    host: &'a P,
    styles: HashMap<String, Vec<String>>,
    cache: HashMap<String, u32>,
    active: HashSet<String>,
}

pub fn project<P: Projection>(
    host: &P,
    roots: &[u32],
    operation: Operation,
) -> Result<Vec<u32>, P::Failure> {
    let mut resolver = Resolver {
        host,
        styles: HashMap::new(),
        cache: HashMap::new(),
        active: HashSet::new(),
    };
    if let Operation::Resolve { styles } = operation {
        resolver.styles = styles;
        return roots.iter().map(|&slot| resolver.resolve(slot)).collect();
    }
    roots
        .iter()
        .map(|&slot| match &operation {
            Operation::Remap {
                target,
                previous,
                variant,
            } => resolver.remap(slot, *target, *previous, *variant, true),
            Operation::Reset { field } => resolver.reset(slot, field.as_deref()),
            Operation::Detach => resolver.detach(slot, Detach::Root),
            Operation::Clone => resolver.duplicate(slot),
            Operation::Push { target } => resolver.push(slot, *target),
            Operation::Restore { id, x, width } => {
                let mut used = HashSet::from([id.clone()]);
                resolver.restore(slot, Some((id, x - width - 40.)), &mut used)
            }
            Operation::Resolve { .. } => unreachable!(),
        })
        .collect()
}

#[derive(Copy, Clone, PartialEq)]
enum Detach {
    Root,
    Child,
    Unwrap,
}

impl<P: Projection> Resolver<'_, P> {
    fn resolve(&mut self, slot: u32) -> Result<u32, P::Failure> {
        let layer = self.host.read(slot)?;
        if let Some(&resolved) = self.cache.get(&layer.id) {
            return Ok(resolved);
        }
        if !self.active.insert(layer.id.clone()) {
            return Err(self.host.cycle());
        }
        let mut result = slot;
        if let Some(main) = &layer.instance {
            if let Some(source) = self.host.find(main)
                && self.host.read(source)?.main
            {
                let resolved = self.resolve(source)?;
                result = self.inherit(resolved, Some(slot), true)?;
            }
        } else if let Some(children) = layer.children {
            let children = children
                .into_iter()
                .map(|s| self.resolve(s))
                .collect::<Result<_, _>>()?;
            result = self.host.apply(
                slot,
                Patch {
                    children: Some(children),
                    layout: Some(slot),
                    ..Patch::default()
                },
            )?;
        }
        self.active.remove(&layer.id);
        self.cache.insert(layer.id, result);
        Ok(result)
    }

    fn inherit(&mut self, slot: u32, previous: Option<u32>, root: bool) -> Result<u32, P::Failure> {
        let source = self.host.read(slot)?;
        let old = previous.map(|s| self.host.read(s)).transpose()?;
        let mut patch = Patch {
            previous,
            id: old.as_ref().map(|l| l.id.clone()),
            fresh: old.is_none(),
            ..Patch::default()
        };
        let compatible = old.filter(|l| l.kind == source.kind);
        patch.remove = vec![
            "comments",
            "commentsResolved",
            "commentsStartedBy",
            "component",
            "sourceId",
            "overrides",
        ];
        if let Some(old) = &compatible {
            patch
                .copy
                .extend(["comments", "commentsResolved", "commentsStartedBy"].map(String::from));
            if root {
                patch.copy.extend(
                    [
                        "instance",
                        "flowStart",
                        "x",
                        "y",
                        "rotation",
                        "constraints",
                        "sizing",
                        "gridCell",
                        "layoutPositioning",
                        "scrollPosition",
                        "sourceId",
                    ]
                    .map(String::from),
                );
                // Free-frame constraints always start from the definition size.
                patch.layout = Some(slot);
            }
            if !old.overrides.is_empty() {
                patch.overrides = Some(old.overrides.clone());
                patch.copy.extend(old.overrides.iter().cloned());
                self.detach_bindings(old, &mut patch);
            }
        }
        if !root {
            patch.source_id = Some(source.id);
        }
        if let Some(children) = source.children {
            let swapped = !root
                && compatible
                    .as_ref()
                    .is_some_and(|l| l.instance.is_some() && l.owns("instance"));
            let existing = compatible.and_then(|l| l.children).unwrap_or_default();
            if swapped {
                patch.children = Some(existing);
                let next = self.host.apply(slot, patch)?;
                return self.resolve(next);
            }
            let mut peers = HashMap::new();
            for child in existing {
                if let Some(source) = self.host.read(child)?.source_id {
                    peers.insert(source, child);
                }
            }
            let mut inherited = Vec::with_capacity(children.len());
            for child in children {
                let old = peers.get(&self.host.read(child)?.id).copied();
                inherited.push(self.inherit(child, old, false)?);
            }
            patch.children = Some(inherited);
        }
        self.host.apply(slot, patch)
    }

    fn detach_bindings(&self, old: &Layer, patch: &mut Patch) {
        for field in &old.overrides {
            if !old.owns("bindings") && !field.contains(':') {
                let keys: &[&str] = match field.as_str() {
                    "autoLayout" => &[
                        "gap",
                        "crossGap",
                        "paddingTop",
                        "paddingRight",
                        "paddingBottom",
                        "paddingLeft",
                    ],
                    "sizeLimits" => &["minWidth", "maxWidth", "minHeight", "maxHeight"],
                    key => &[key],
                };
                for key in keys {
                    let binding = format!("bindings:{key}");
                    if !old.owns(&binding) {
                        patch.clear.push(binding);
                    }
                }
            }
            if !old.owns("styleBindings") {
                for (kind, fields) in &self.styles {
                    let binding = format!("styleBindings:{kind}");
                    if fields.contains(field) && !old.owns(&binding) {
                        patch.clear.push(binding);
                    }
                }
            }
        }
    }

    fn reset(&self, slot: u32, field: Option<&str>) -> Result<u32, P::Failure> {
        let layer = self.host.read(slot)?;
        let overrides = layer
            .overrides
            .into_iter()
            .filter(|key| field.is_some_and(|f| f != key && !(f == "text" && key == "textRuns")))
            .collect();
        let children = layer
            .children
            .map(|list| {
                list.into_iter()
                    .map(|i| self.reset(i, field))
                    .collect::<Result<_, _>>()
            })
            .transpose()?;
        self.host.apply(
            slot,
            Patch {
                overrides: Some(overrides),
                children,
                ..Patch::default()
            },
        )
    }

    fn detach(&self, slot: u32, mode: Detach) -> Result<u32, P::Failure> {
        let layer = self.host.read(slot)?;
        let nested = mode == Detach::Child && layer.instance.is_some();
        let mut patch = Patch {
            remove: vec!["sourceId", "overrides"],
            ..Patch::default()
        };
        if nested || mode == Detach::Unwrap {
            let source = layer
                .source_id
                .as_deref()
                .and_then(|key| self.host.find(key))
                .map(|s| self.host.read(s))
                .transpose()?;
            if mode == Detach::Unwrap {
                patch.source_id = source.as_ref().and_then(|l| l.source_id.clone());
            }
            let mut overrides = source.map(|l| l.overrides).unwrap_or_default();
            for field in &layer.overrides {
                if !overrides.contains(field) {
                    overrides.push(field.clone());
                }
            }
            if nested {
                overrides.retain(|key| key != "instance");
            }
            patch.overrides = Some(overrides);
        } else {
            patch.remove.push("instance");
        }
        if !(nested && layer.owns("instance")) {
            let next = if nested || mode == Detach::Unwrap {
                Detach::Unwrap
            } else {
                Detach::Child
            };
            patch.children = layer
                .children
                .map(|list| {
                    list.into_iter()
                        .map(|i| self.detach(i, next))
                        .collect::<Result<_, _>>()
                })
                .transpose()?;
        }
        self.host.apply(slot, patch)
    }

    fn remap(
        &self,
        slot: u32,
        target: u32,
        previous: Option<u32>,
        variant: bool,
        root: bool,
    ) -> Result<u32, P::Failure> {
        let current = self.host.read(slot)?;
        let next = self.host.read(target)?;
        let mut overrides = current.overrides.clone();
        if variant && let Some(old) = previous {
            overrides.retain(|key| {
                matches!(key.as_str(), "text" | "name" | "instance" | "interactions")
                    || key == "textRuns" && current.owns("text")
                    || root && matches!(key.as_str(), "width" | "height")
                    || self.host.equal(old, target, key)
            });
        }
        let mut patch = Patch {
            overrides: Some(overrides),
            ..Patch::default()
        };
        if root {
            patch.instance = Some(next.id);
        } else {
            patch.source_id = Some(next.id);
        }
        if let (Some(existing), Some(children)) = (current.children, next.children) {
            let mut old = HashMap::new();
            if let Some(source) = previous
                && let Some(items) = self.host.read(source)?.children
            {
                for item in items {
                    let child = self.host.read(item)?;
                    old.insert(child.id.clone(), (item, child));
                }
            }
            // Duplicate names match by occurrence, never by the edited layer name.
            let mut peers = HashMap::new();
            for child in existing {
                let record = self.host.read(child)?;
                let original = record.source_id.as_ref().and_then(|id| old.get(id));
                let key = original.map_or(&record, |(_, l)| l).key();
                peers
                    .entry(key)
                    .or_insert_with(VecDeque::new)
                    .push_back((child, original.map(|(s, _)| *s)));
            }
            let mut matched = Vec::new();
            for child in children {
                let key = self.host.read(child)?.key();
                if let Some((item, source)) = peers.get_mut(&key).and_then(VecDeque::pop_front) {
                    matched.push(self.remap(item, child, source, variant, false)?);
                }
            }
            patch.children = Some(matched);
        }
        self.host.apply(slot, patch)
    }
}

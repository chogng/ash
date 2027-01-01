//! Resolve all dependants while a proposed edit is still private. Native and
//! browser hosts supply only the font measurements their renderer will use.
mod components;
mod layout;
mod links;
mod resources;
pub use resources::variable_values;

use std::collections::HashSet;
use std::sync::Arc;

use serde_json::Value;
use serde_json::json;

use super::Prepared;
use super::Store;
use super::file::Root;
use super::invalid;
use super::tools;
use crate::Error;

pub type TextMeasure<'a> = dyn FnMut(&Value, [f64; 2], bool, bool) -> Result<[f64; 2], Error> + 'a;

struct Node {
    id: String,
    parent: Option<usize>,
    end: usize,
}

fn preorder(art: &Value) -> Result<Vec<Node>, Error> {
    let records = art["objects"].as_object().ok_or_else(invalid)?;
    let mut seen = HashSet::with_capacity(records.len());
    let mut result = Vec::with_capacity(records.len());
    let mut stack = vec![(None, art["roots"].as_array().ok_or_else(invalid)?.iter())];
    while let Some((parent, siblings)) = stack.last_mut() {
        if let Some(id) = siblings.next() {
            let id = id.as_str().ok_or_else(invalid)?;
            let shape = records
                .get(id)
                .filter(|row| row["id"] == id)
                .ok_or(Error::InvalidOwnership)?;
            if !seen.insert(id) {
                return Err(Error::InvalidOwnership);
            }
            let index = result.len();
            result.push(Node {
                id: id.into(),
                parent: *parent,
                end: index + 1,
            });
            if let Some(children) = shape.get("children") {
                stack.push((Some(index), children.as_array().ok_or_else(invalid)?.iter()));
            }
        } else {
            if let Some(index) = *parent {
                result[index].end = result.len();
            }
            stack.pop();
        }
    }
    if records.len() != result.len() {
        return Err(Error::InvalidOwnership);
    }
    Ok(result)
}

fn merge(target: &mut Value, patch: Value) -> Result<(), Error> {
    let Value::Object(fields) = patch else {
        return Err(invalid());
    };
    let map = target.as_object_mut().ok_or_else(invalid)?;
    for (key, value) in fields {
        if value.is_null() {
            map.shift_remove(&key);
        } else {
            map.insert(key, value);
        }
    }
    Ok(())
}

fn apply_patch(shape: &mut Value, patch: Value) -> Result<(), Error> {
    let pose = |shape: &Value| {
        Ok::<_, Error>([
            shape["x"].as_f64().ok_or_else(invalid)?,
            shape["y"].as_f64().ok_or_else(invalid)?,
            shape["rotation"].as_f64().ok_or_else(invalid)?,
        ])
    };
    let previous = pose(shape)?;
    if let Some(text) = patch["text"].as_str()
        && shape["text"] != text
    {
        let runs = super::replace_text_runs(
            shape["text"].as_str().ok_or_else(invalid)?,
            text,
            shape["textRuns"].as_array().map_or(&[], Vec::as_slice),
        )
        .map_err(|_| invalid())?;
        shape["textRuns"] = Value::Array(runs);
    }
    merge(shape, patch)?;
    let current = pose(shape)?;
    if let Some(motion) = shape.get_mut("motion") {
        super::translate_motion(motion, previous, current)?;
    }
    Ok(())
}

fn charts(art: &mut Value, old: &Value, nodes: &[Node]) -> Result<(), Error> {
    let mut scenes = vec![];
    for (slot, node) in nodes.iter().enumerate() {
        let frame = &art["objects"][&node.id];
        if node.parent.is_some()
            || frame["scene"]["chart"].is_null()
            || frame["locked"] == true
            || frame.get("instance").is_some()
        {
            continue;
        }
        let mut layers = json!({});
        let mut i = slot + 1;
        while i < node.end {
            let id = &nodes[i].id;
            let layer = &art["objects"][id];
            if layer["locked"] == true || layer.get("instance").is_some() {
                i = nodes[i].end;
                continue;
            }
            if layer.get("children").is_none() {
                layers[id] = json!({"kind":layer["kind"],"y":layer["y"],"height":layer["height"],"text":layer["text"],
                    "changed":layer["kind"]=="text" && old["objects"][id]["kind"]=="text" && old["objects"][id]["text"]!=layer["text"]});
            }
            i += 1;
        }
        scenes.push(json!({"chart":frame["scene"]["chart"],"layers":layers}));
    }
    if !scenes.is_empty() {
        let response = super::chart_updates(&Value::Array(scenes).to_string())?;
        let updates: Vec<(String, Value)> =
            serde_json::from_str(&response).map_err(|_| invalid())?;
        for (id, patch) in updates {
            let layer = art["objects"].get_mut(&id).ok_or_else(invalid)?;
            apply_patch(layer, patch)?;
        }
    }
    Ok(())
}

/// A dependency pass either changes individual rows or replaces the ownership
/// graph. Only the latter requires a complete projection in the host.
pub struct EditorResolution {
    base: String,
    root: Root,
    input: String,
}

impl EditorResolution {
    pub fn input(&self) -> &str {
        &self.input
    }

    pub fn prepare<T>(self, projection: T) -> Prepared<T> {
        Prepared {
            base: self.base,
            next: super::State {
                root: Arc::new(self.root),
                projection,
            },
        }
    }
}

fn resolve(
    root: &Root,
    file: &mut Value,
    old: &Value,
    tool: bool,
    measure: &mut TextMeasure<'_>,
) -> Result<(), Error> {
    let key = root.artifact();
    let assets = file["resources"].clone();
    let art = &mut file["artifacts"][key];
    let nodes = preorder(art)?;
    if root.mode() == "motion" {
        charts(art, old, &nodes)?;
    }
    // Editor inputs already distinguish literal edits from explicit resets.
    // The tool vocabulary records its literal overrides at this boundary.
    if tool {
        components::record(art, old, &nodes)?;
    }
    resources::resolve(art, &assets, &nodes)?;
    layout::resolve(art, old, &nodes, true, measure)?;
    if components::resolve(art, &assets, measure)? {
        let nodes = preorder(art)?;
        resources::resolve(art, &assets, &nodes)?;
        layout::resolve(art, &art.clone(), &nodes, false, measure)?;
    }
    links::resolve(art, root)
}

impl<T> Store<T> {
    /// Derive layout, inherited values and links from one checked editor input.
    /// The literal proposal remains private. Only the resolved root can be committed.
    pub fn resolve_editor(
        &self,
        edit: &Prepared<T>,
        measure: &mut TextMeasure<'_>,
    ) -> Result<Option<EditorResolution>, Error> {
        self.check(&edit.base)?;
        let root = &self.current.root;
        let candidate = &edit.next.root;
        if !candidate.needs_resolution(root) && !root.needs_resolution(candidate) {
            return Ok(None);
        }
        let mut file = candidate.manifest();
        let prior = root.manifest();
        let key = root.artifact();
        resolve(root, &mut file, &prior["artifacts"][key], false, measure)?;
        let (root, input) = match candidate.projection_changes(&file["artifacts"][key]) {
            Some(changes) if changes.is_empty() => return Ok(None),
            Some(mut changes) => {
                let input = serde_json::to_string(&changes).map_err(|_| invalid())?;
                // The host checks the IDs against its retained children. The store
                // borrows those same edges and the original sparse file index.
                for row in &mut changes {
                    if let Some(children) = row.get_mut("children") {
                        *children = Value::Null;
                    }
                }
                (candidate.with_layer_values(Value::Array(changes))?, input)
            }
            None => {
                let input = file.to_string();
                (Root::from_manifest(file, Some(candidate), true)?, input)
            }
        };
        Ok(Some(EditorResolution {
            base: edit.base.clone(),
            root,
            input,
        }))
    }

    /// Return an uncommitted canonical manifest. The caller still has to
    /// recheck its lease and the store version after any asynchronous I/O.
    pub fn resolve_tools(
        &self,
        base: &str,
        kind: &str,
        edits: &str,
        images: &str,
        resources: Option<Value>,
        measure: &mut TextMeasure<'_>,
    ) -> Result<Value, Error> {
        self.check(base)?;
        let root = &self.current.root;
        let previous = root.manifest();
        let key = root.artifact();
        let old = &previous["artifacts"][key];
        if root.mode() != kind {
            return Err(invalid());
        }
        let mut source = previous.clone();
        if let Some(resources) = resources {
            source["resources"] = resources;
        }
        let mut file = tools::candidate(kind, source, edits, images)?;
        resolve(root, &mut file, old, true, measure)?;
        Ok(file)
    }
}

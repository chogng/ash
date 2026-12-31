//! Sparse mode changes follow component links in the committed preorder
//! table. The host only visits subscribers and the ancestors on their paths.

use std::collections::HashMap;
use std::collections::HashSet;

use serde::Serialize;

use super::Layer;
use crate::Error;
use crate::store::Store;

#[derive(Serialize)]
struct Plan {
    active: Vec<usize>,
    edits: Vec<(usize, bool)>,
    connectors: Vec<usize>,
    layout: &'static [&'static str],
}

fn source(layer: &Layer) -> Option<&str> {
    let record = layer.record()?;
    record["sourceId"]
        .as_str()
        .or_else(|| record["instance"]["componentId"].as_str())
}

impl<T> Store<T> {
    pub fn mode_plan(
        &self,
        base: &str,
        ids: &str,
        subscribers: &[u32],
        collection: &str,
        mode: &str,
    ) -> Result<String, Error> {
        self.check(base)?;
        let root = &self.current.root;
        let ids: Vec<&str> = serde_json::from_str(ids).map_err(|_| Error::InvalidBatch)?;
        let selected: HashSet<_> = ids
            .iter()
            .filter_map(|id| root.index.slots.get(*id).copied())
            .collect();
        let mut copies: HashMap<&str, Vec<usize>> = HashMap::new();
        let mut active = Vec::new();
        let mut included = vec![false; root.layers.len()];
        let mut include = |slot: usize| {
            let mut next = Some(slot);
            while let Some(i) = next {
                if included[i] {
                    break;
                }
                included[i] = true;
                active.push(i);
                next = root.index.parents[i];
            }
        };
        let mut connectors = Vec::new();
        for &slot in subscribers {
            let slot = slot as usize;
            let layer = root.layers.get(slot).ok_or(Error::InvalidOwnership)?;
            let Some(record) = layer.record() else {
                continue;
            };
            if !record["bindings"].is_null()
                || !record["styleBindings"].is_null()
                || record["textRuns"]
                    .as_array()
                    .is_some_and(|runs| runs.iter().any(|run| !run["styleId"].is_null()))
            {
                include(slot);
            }
            if !record["connector"].is_null() {
                connectors.push(slot);
            }
            if !selected.is_empty()
                && let Some(key) = source(layer)
            {
                copies.entry(key).or_default().push(slot);
            }
        }
        let field = format!("variableModes:{collection}");
        let mut edits = Vec::new();
        let mut seen = HashSet::new();
        let mut pending: Vec<_> = ids
            .iter()
            .rev()
            .filter_map(|id| root.index.slots.get(*id).copied())
            .collect();
        while let Some(slot) = pending.pop() {
            if !seen.insert(slot) {
                continue;
            }
            let layer = &root.layers[slot];
            let record = layer.record();
            let current = record
                .and_then(|r| r["variableModes"][collection].as_str())
                .unwrap_or_default();
            if current == mode {
                continue;
            }
            let explicit = selected.contains(&slot);
            let pinned = record
                .and_then(|r| r["overrides"].as_array())
                .is_some_and(|keys| {
                    keys.iter()
                        .any(|key| key == "variableModes" || key == &field)
                });
            if pinned && !explicit {
                continue;
            }
            include(slot);
            edits.push((slot, explicit && !pinned && source(layer).is_some()));
            if let Some(peers) = copies.get(layer.id()) {
                pending.extend(peers.iter().rev().copied());
            }
        }
        serde_json::to_string(&Plan {
            active,
            edits,
            connectors,
            layout: &[
                "width",
                "height",
                "visible",
                "sizeLimits",
                "autoLayout",
                "text",
                "fontFamily",
                "fontSize",
                "fontWeight",
                "lineHeight",
                "letterSpacing",
                "textRuns",
            ],
        })
        .map_err(|_| Error::InvalidBatch)
    }

    /// A changed child affects its owner's flow. Only hugging can propagate
    /// the allocation into the next flow. Groups isolate their contents.
    pub fn mode_layout(&self, base: &str, changed: &[u32]) -> Result<Vec<u32>, Error> {
        self.check(base)?;
        let root = &self.current.root;
        let mut visited = HashSet::new();
        let mut dirty = Vec::new();
        for &slot in changed {
            let mut i = slot as usize;
            loop {
                let layer = root.layers.get(i).ok_or(Error::InvalidOwnership)?;
                if visited.insert(i) {
                    dirty.push(i as u32);
                } else if i != slot as usize {
                    break;
                }
                let Some(parent) = root.index.parents[i] else {
                    break;
                };
                if layer
                    .record()
                    .is_some_and(|r| r["layoutPositioning"] == "absolute")
                {
                    break;
                }
                let Some(layout) = root.layers[parent]
                    .record()
                    .and_then(|r| r["autoLayout"].as_object())
                else {
                    break;
                };
                if !["width", "height"]
                    .iter()
                    .any(|key| layout.get(*key).is_some_and(|s| s == "hug"))
                {
                    if visited.insert(parent) {
                        dirty.push(parent as u32);
                    }
                    break;
                }
                i = parent;
            }
        }
        Ok(dirty)
    }

    /// The sparse host patch carries new frames, group scales and whether a
    /// labeled symbol changed its outline. Endpoints inherit every ancestor pose.
    pub fn mode_routes(
        &self,
        base: &str,
        connectors: &[u32],
        changes: &[f64],
    ) -> Result<Vec<u32>, Error> {
        self.check(base)?;
        let root = &self.current.root;
        let (rows, tail) = changes.as_chunks::<9>();
        if !tail.is_empty() {
            return Err(Error::InvalidBatch);
        }
        let mut moved = HashSet::new();
        let mut outlines = HashSet::new();
        for &[slot, x, y, w, h, rotation, cw, ch, outline] in rows {
            let i = slot as usize;
            if slot != i as f64 {
                return Err(Error::InvalidBatch);
            }
            let layer = root.layers.get(i).ok_or(Error::InvalidOwnership)?;
            if layer.frame()? != [x, y, w, h, rotation].into()
                || layer.kind() == "group"
                    && layer.record().is_some_and(|r| {
                        r["contentWidth"].as_f64() != Some(cw)
                            || r["contentHeight"].as_f64() != Some(ch)
                    })
            {
                moved.insert(i);
            }
            if outline != 0. {
                outlines.insert(i);
            }
        }
        let affected = |i: usize| {
            if outlines.contains(&i) {
                return true;
            }
            let mut next = Some(i);
            while let Some(slot) = next {
                if moved.contains(&slot) {
                    return true;
                }
                next = root.index.parents[slot];
            }
            false
        };
        let mut result = Vec::new();
        let mut seen = HashSet::new();
        for &slot in connectors {
            let i = slot as usize;
            let layer = root.layers.get(i).ok_or(Error::InvalidOwnership)?;
            let Some(link) = layer.record().and_then(|r| r["connector"].as_object()) else {
                continue;
            };
            if !affected(i)
                && !["from", "to"].iter().any(|key| {
                    link.get(*key)
                        .and_then(|s| s.as_str())
                        .and_then(|id| root.index.slots.get(id))
                        .is_some_and(|&slot| affected(slot))
                })
            {
                continue;
            }
            let mut next = Some(i);
            while let Some(slot) = next {
                if !seen.insert(slot) {
                    break;
                }
                result.push(slot as u32);
                next = root.index.parents[slot];
            }
        }
        Ok(result)
    }
}

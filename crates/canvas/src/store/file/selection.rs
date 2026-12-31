//! Command availability and execution share the same committed slots.
//! Retain only the selected IDs in the browser. A document change invalidates
//! the plan even when the IDs stay the same.

use std::collections::HashSet;

use serde_json::Value;
use serde_json::json;

use super::Root;
use crate::Error;
use crate::store::Store;

impl<T> Store<T> {
    pub fn selection_plan(&self, base: &str, ids: &str) -> Result<String, Error> {
        self.check(base)?;
        let selected: Vec<&str> = serde_json::from_str(ids).map_err(|_| Error::InvalidBatch)?;
        let root = &self.current.root;
        let mut slots: Vec<_> = selected
            .iter()
            .filter_map(|id| root.index.slots.get(*id).copied())
            .collect();
        slots.sort_unstable();
        slots.dedup();
        Ok(root.selection(&slots, selected.len()).to_string())
    }
}

impl Root {
    fn is_set(&self, i: usize) -> bool {
        self.layers[i]
            .record()
            .is_some_and(|v| v["component"]["kind"] == "set")
    }

    fn vector(&self, slot: usize) -> bool {
        if self.layers[slot].kind() != "group" {
            return matches!(self.layers[slot].kind(), "rectangle" | "ellipse" | "path");
        }
        // Preorder descendants end at the first owner before this group.
        (slot + 1..self.layers.len())
            .take_while(|&i| self.index.parents[i].is_some_and(|p| p >= slot))
            .all(|i| {
                matches!(
                    self.layers[i].kind(),
                    "group" | "rectangle" | "ellipse" | "path"
                )
            })
    }

    pub(super) fn size_variant(&self, i: usize) -> bool {
        let layer = &self.layers[i];
        self.index.parents[i].is_none()
            && layer.kind() == "frame"
            && layer.record().is_some_and(|r| {
                ["instance", "component", "scene"]
                    .iter()
                    .all(|&key| r[key].is_null())
            })
    }

    fn selection(&self, slots: &[usize], count: usize) -> Value {
        let selected: HashSet<_> = slots.iter().copied().collect();
        let unlocked: Vec<_> = slots
            .iter()
            .copied()
            .filter(|&i| {
                if self.locked(self.layers[i].id(), true) {
                    return false;
                }
                let mut parent = self.index.parents[i];
                while let Some(p) = parent {
                    if selected.contains(&p) {
                        return false;
                    }
                    parent = self.index.parents[p];
                }
                true
            })
            .collect();
        let editable: Vec<_> = unlocked
            .iter()
            .copied()
            .filter(|&i| !self.in_instance(self.index.parents[i]))
            .collect();
        let owner = editable.first().and_then(|&i| self.index.parents[i]);
        let siblings = !editable.is_empty()
            && unlocked.len() == editable.len()
            && editable.iter().all(|&i| self.index.parents[i] == owner);
        let ordinary = siblings && !owner.is_some_and(|i| self.is_set(i));
        let group = ordinary && slots.len() >= 2 && slots.len() == editable.len();
        let layout = owner
            .and_then(|i| self.layers[i].record())
            .and_then(|v| v.get("autoLayout"));
        let can_arrange = siblings && (editable.len() > 1 || owner.is_some());
        let flow = layout.is_some()
            && editable.iter().any(|&i| {
                self.layers[i]
                    .record()
                    .is_none_or(|r| r["layoutPositioning"] != "absolute")
            });
        let grid = flow && layout.is_some_and(|v| v["direction"] == "grid");
        let one = editable
            .first()
            .copied()
            .filter(|_| editable.len() == 1 && count == 1);
        let variant = unlocked.first().copied().filter(|&i| {
            unlocked.len() == 1 && self.index.parents[i].is_some_and(|p| self.is_set(p))
        });
        let copies: Vec<_> = editable
            .iter()
            .copied()
            .filter(|&i| !self.index.parents[i].is_some_and(|p| self.is_set(p)))
            .collect();
        json!({
            "editable":editable, "copies":copies, "variant":variant,
            "group":group, "combine":group && editable.iter().all(|&i|self.vector(i)),
            "component":ordinary && slots.len()==editable.len() && editable.iter().all(|&i|self.layers[i].record().is_none_or(|r|r["component"].is_null() && r["instance"].is_null())),
            "layout":ordinary && !editable.iter().any(|&i|self.is_set(i)),
            "align":can_arrange && (!flow || grid), "grid":grid, "distribute":can_arrange && !flow,
            "sizes":one.is_some_and(|i|self.size_variant(i)),
            "ungroup":one.is_some_and(|i|self.layers[i].kind()=="group" && self.layers[i].record().is_some_and(|r|r["motion"].is_null()))
        })
    }
}

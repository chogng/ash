//! Command availability and execution share the same committed slots.
//! A document change invalidates the plan even when the IDs stay the same.

use std::collections::HashSet;

use serde_json::Value;
use serde_json::json;

use super::Root;
use crate::Error;
use crate::store::Store;

impl<T> Store<T> {
    pub fn selection_plan(&self, base: &str, slots: &[u32]) -> Result<String, Error> {
        self.check(base)?;
        let root = &self.current.root;
        // Keep missing IDs in the requested count for exact selection checks.
        let selected = slots
            .iter()
            .map(|&i| i as usize)
            .filter(|&i| i < root.layers.len());
        Ok(root.plan_selection(selected, slots.len(), true).to_string())
    }

    /// A pane only needs the flags. Keep IDs and command slot lists in Rust.
    pub fn selection_capabilities(&self, selection: &crate::scene::Selection) -> String {
        let root = &self.current.root;
        let ids = selection.ids();
        let selected = ids
            .iter()
            .filter_map(|id| root.index.slots.get(id.as_str()).copied());
        root.plan_selection(selected, ids.len(), false).to_string()
    }
}

impl Root {
    fn plan_selection(
        &self,
        selected: impl Iterator<Item = usize>,
        count: usize,
        commands: bool,
    ) -> Value {
        let mut slots: Vec<_> = selected.collect();
        slots.sort_unstable();
        slots.dedup();
        self.selection(&slots, count, commands)
    }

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

    fn selection(&self, slots: &[usize], count: usize, commands: bool) -> Value {
        let selected: HashSet<_> = slots.iter().copied().collect();
        let mut unlocked = Vec::new();
        let mut editable = Vec::new();
        // A selected container covers its descendants. The inspector needs
        // instance membership even when a lock prevents a structural edit.
        let mut has_instance_child = false;
        let mut has_independent = false;
        let mut roots = 0;
        let mut text = 0;
        'roots: for &i in slots {
            let mut parent = self.index.parents[i];
            while let Some(p) = parent {
                if selected.contains(&p) {
                    continue 'roots;
                }
                parent = self.index.parents[p];
            }
            roots += 1;
            if self.layers[i].kind() == "text" {
                text += 1;
            }
            let inherited = self.in_instance(self.index.parents[i]);
            has_instance_child |= inherited;
            has_independent |= !inherited;
            if !self.locked(self.layers[i].id(), true) {
                unlocked.push(i);
                if !inherited {
                    editable.push(i);
                }
            }
        }
        let owner = editable.first().and_then(|&i| self.index.parents[i]);
        let siblings = !editable.is_empty()
            && unlocked.len() == editable.len()
            && editable.iter().all(|&i| self.index.parents[i] == owner);
        let ordinary = siblings && !owner.is_some_and(|i| self.is_set(i));
        let group = ordinary && slots.len() >= 2 && slots.len() == editable.len();
        // Flatten can outline text first. Boolean operations need vectors as-is.
        let vector = count == 1 && slots.first().is_some_and(|&i| self.vector(i));
        let flatten_group = group
            && editable
                .iter()
                .all(|&i| self.layers[i].kind() == "text" || self.vector(i));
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
        let mut result = json!({
            "componentSet": group && editable.iter().all(|&i| self.layers[i].record().is_some_and(|r| r["component"]["kind"] == "main")),
            "hasInstanceChild": has_instance_child, "hasIndependent": has_independent,
            "hasText":text > 0, "textOnly":text > 0 && text == roots,
            "vector":vector, "flatten":vector || (roots == 1 && text == 1) || flatten_group,
            "group":group, "combine":flatten_group && text == 0,
            "component":ordinary && slots.len()==editable.len() && editable.iter().all(|&i|self.layers[i].record().is_none_or(|r|r["component"].is_null() && r["instance"].is_null())),
            "layout":ordinary && !editable.iter().any(|&i|self.is_set(i)),
            "align":can_arrange && (!flow || grid), "grid":grid, "distribute":siblings && editable.len() >= 3 && !flow,
            "sizes":one.is_some_and(|i|self.size_variant(i)),
            "ungroup":one.is_some_and(|i|self.layers[i].kind()=="group" && self.layers[i].record().is_some_and(|r|r["motion"].is_null()))
        });
        if commands {
            result["variant"] = json!(unlocked.first().copied().filter(|&i| {
                unlocked.len() == 1 && self.index.parents[i].is_some_and(|p| self.is_set(p))
            }));
            result["copies"] = editable
                .iter()
                .copied()
                .filter(|&i| !self.index.parents[i].is_some_and(|p| self.is_set(p)))
                .map(Value::from)
                .collect();
            result["editable"] = Value::from(editable);
        }
        result
    }
}

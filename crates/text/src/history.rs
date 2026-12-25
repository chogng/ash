//! The stacks own both the immutable editor payloads and recent tree revisions.
//! Payloads contain JS strings, line identities and cursor objects. They stay
//! opaque so importing an existing undo stack never transcodes document text.
use super::Root;
use super::Store;
use std::collections::VecDeque;
use std::rc::Rc;
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
use wasm_bindgen::prelude::*;

#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
type Payload = JsValue;
#[cfg(not(all(feature = "wasm", target_arch = "wasm32")))]
type Payload = u32;

// Older steps are still replayable via their edits. Bound extra persistent
// nodes independently of the user-configured undo count and text budget.
const ROOT_WINDOW: usize = 64;

struct Step {
    payload: Payload,
    units: f64,
    group: f64,
    expected: Root,
    target: Root,
}

#[derive(Default)]
pub(super) struct History {
    undo: VecDeque<Step>,
    redo: VecDeque<Step>,
    units: f64,
}
impl History {
    fn stack(&self, redo: bool) -> &VecDeque<Step> {
        if redo { &self.redo } else { &self.undo }
    }
    fn stack_mut(&mut self, redo: bool) -> &mut VecDeque<Step> {
        if redo { &mut self.redo } else { &mut self.undo }
    }
    pub(super) fn invalidate_roots(&mut self) {
        for step in self
            .undo
            .iter_mut()
            .rev()
            .take(ROOT_WINDOW)
            .chain(self.redo.iter_mut().rev().take(ROOT_WINDOW))
        {
            step.expected = None;
            step.target = None;
        }
    }
}

fn same_root(left: &Root, right: &Root) -> bool {
    matches!((left,right),(Some(a),Some(b)) if Rc::ptr_eq(a,b))
}

#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), wasm_bindgen)]
impl Store {
    pub fn history_len(&self, redo: bool) -> usize {
        self.history.stack(redo).len()
    }
    pub fn history_units(&self) -> f64 {
        self.history.units
    }
    pub fn history_entry(&self, redo: bool, index: usize) -> Option<Payload> {
        self.history
            .stack(redo)
            .get(index)
            .map(|step| step.payload.clone())
    }
    pub fn history_pop(&mut self, redo: bool) -> Option<Payload> {
        let step = self.history.stack_mut(redo).pop_back()?;
        self.history.units -= step.units;
        Some(step.payload)
    }
    pub fn history_clear(&mut self, redo: bool) {
        while self.history_pop(redo).is_some() {}
    }
    pub fn history_push(
        &mut self,
        redo: bool,
        payload: Payload,
        units: f64,
        group: f64,
        replace: bool,
        capture: bool,
    ) {
        let mut target = if capture { self.previous.take() } else { None };
        if replace {
            let prior = self
                .history
                .stack_mut(redo)
                .pop_back()
                .expect("replacement requires an open step");
            self.history.units -= prior.units;
            target = if same_root(&prior.expected, &target) {
                prior.target
            } else {
                None
            };
        }
        let expected = target.as_ref().and(self.root.clone());
        self.history.units += units;
        let stack = self.history.stack_mut(redo);
        stack.push_back(Step {
            payload,
            units,
            group,
            expected,
            target,
        });
        if stack.len() > ROOT_WINDOW {
            let i = stack.len() - ROOT_WINDOW - 1;
            stack[i].expected = None;
            stack[i].target = None;
        }
    }
    pub fn history_trim(&mut self, count: f64, units: f64, protected: f64) {
        let h = &mut self.history;
        while (h.undo.len() + h.redo.len()) as f64 > count || h.units > units {
            if protected >= 0.0 && h.undo.len() == 1 && h.undo[0].group == protected {
                break;
            }
            let Some(step) = h.undo.pop_front().or_else(|| h.redo.pop_front()) else {
                break;
            };
            h.units -= step.units;
        }
    }

    // Only an exact revision match is safe. After compaction, an unrecorded
    // edit, or a history import the caller replays the canonical edit batch.
    pub(super) fn restore_root(&mut self, redo: bool, length: u32) -> bool {
        let Some(step) = self.history.stack(redo).back() else {
            return false;
        };
        if !same_root(&step.expected, &self.root) || super::sum(&step.target).len != length {
            return false;
        }
        self.previous = std::mem::replace(&mut self.root, step.target.clone());
        self.caret = None;
        true
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests;

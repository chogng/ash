//! Edits traverse the same source and ownership edges as inheritance.
use std::collections::HashMap;
use std::collections::HashSet;

use super::Layer;
use super::Patch;
use super::Projection;
use super::Resolver;

/// A swap must not reach the edited instance. Pushes check the whole graph
/// for cycles. All candidates share one traversal of common dependencies.
pub fn link_checks<'a, P: Projection>(
    host: &'a P,
    roots: &'a [u32],
    forbidden: Option<&'a str>,
) -> impl Iterator<Item = Result<bool, P::Failure>> + 'a {
    let mut allowed = HashMap::new();
    let mut work = Vec::new();
    roots.iter().map(move |&root| {
        work.clear();
        work.push((root, false));
        while let Some((slot, leaving)) = work.pop() {
            if leaving {
                allowed.insert(slot, true);
                continue;
            }
            if let Some(&ok) = allowed.get(&slot) {
                if !ok {
                    return Ok(false);
                }
                continue;
            }
            // Until a node exits it is on the active path. A cycle or a
            // forbidden descendant invalidates exactly that path, so the
            // early return also memoizes every rejected ancestor.
            allowed.insert(slot, false);
            let layer = host.read(slot)?;
            if forbidden == Some(layer.id.as_str()) {
                return Ok(false);
            }
            work.push((slot, true));
            if let Some(children) = layer.children {
                work.extend(children.into_iter().map(|s| (s, false)));
            }
            if let Some(source) = layer.instance.and_then(|id| host.find(&id)) {
                work.push((source, false));
            }
        }
        Ok(true)
    })
}

impl<P: Projection> Resolver<'_, P> {
    fn copies(&self, layer: &Layer) -> Result<Option<Vec<u32>>, P::Failure> {
        layer
            .children
            .as_ref()
            .map(|items| items.iter().map(|&s| self.duplicate(s)).collect())
            .transpose()
    }

    pub(super) fn duplicate(&self, slot: u32) -> Result<u32, P::Failure> {
        let layer = self.host.read(slot)?;
        self.host.apply(
            slot,
            Patch {
                fresh: true,
                children: self.copies(&layer)?,
                ..Patch::default()
            },
        )
    }

    pub(super) fn push(&self, slot: u32, target: u32) -> Result<u32, P::Failure> {
        let node = self.host.read(slot)?;
        let source = self.host.read(target)?;
        let mut patch = Patch {
            previous: Some(slot),
            copy: node.overrides.clone(),
            ..Patch::default()
        };
        if let (Some(existing), Some(children)) = (&node.children, source.children) {
            // A nested swap updates the local copy inside the main, leaving
            // its new referenced definition untouched.
            if node.instance.is_some() && node.owns("instance") {
                patch.children = self.copies(&node)?;
            } else {
                let mut peers = HashMap::new();
                for &child in existing {
                    if let Some(source_id) = self.host.read(child)?.source_id {
                        peers.entry(source_id).or_insert(child);
                    }
                }
                let mut next = Vec::with_capacity(children.len());
                for child in children {
                    let id = self.host.read(child)?.id;
                    next.push(match peers.get(&id) {
                        Some(&peer) => self.push(peer, child)?,
                        None => child,
                    });
                }
                patch.children = Some(next);
            }
        }
        self.host.apply(target, patch)
    }

    pub(super) fn restore(
        &self,
        slot: u32,
        root: Option<(&str, f64)>,
        used: &mut HashSet<String>,
    ) -> Result<u32, P::Failure> {
        let layer = self.host.read(slot)?;
        let mut patch = Patch {
            remove: vec!["sourceId", "overrides"],
            ..Patch::default()
        };
        if let Some((id, x)) = root {
            patch.id = Some(id.to_owned());
            patch.main_x = Some(x);
        } else {
            patch.id = layer
                .source_id
                .clone()
                .filter(|id| self.host.find(id).is_none() && used.insert(id.clone()));
            patch.fresh = patch.id.is_none();
        }
        if root.is_none()
            && let Some(inner) = &layer.instance
        {
            patch.children = self.copies(&layer)?;
            let recovered = self.host.apply(slot, patch)?;
            if let Some(source) = self.host.find(inner)
                && self.host.read(source)?.kind == "frame"
            {
                return self.recover(recovered, source, true);
            }
            return Ok(recovered);
        }
        if layer.kind == "frame" {
            patch.remove.push("instance");
        }
        if let Some(children) = layer.children {
            patch.children = Some(
                children
                    .into_iter()
                    .map(|child| self.restore(child, None, used))
                    .collect::<Result<_, _>>()?,
            );
        }
        self.host.apply(slot, patch)
    }

    /// Prefer name and kind, then consume the next compatible sibling.
    /// Source IDs in a deleted outer definition are no longer authoritative.
    fn recover(&self, slot: u32, target: u32, root: bool) -> Result<u32, P::Failure> {
        let layer = self.host.read(slot)?;
        let source = self.host.read(target)?;
        let mut overrides = self.host.changes(slot, target);
        overrides
            .retain(|key| super::can_override(&layer.kind, key) && (!root || key != "instance"));
        let mut patch = Patch {
            overrides: Some(overrides),
            source_id: (!root).then_some(source.id),
            ..Patch::default()
        };
        if let (Some(existing), Some(children)) = (layer.children, source.children) {
            let mut remaining = Vec::with_capacity(existing.len());
            for s in existing {
                remaining.push((s, self.host.read(s)?));
            }
            let mut matched = Vec::new();
            for child in children {
                let source = self.host.read(child)?;
                let index = remaining
                    .iter()
                    .position(|(_, l)| l.kind == source.kind && l.name == source.name)
                    .or_else(|| remaining.iter().position(|(_, l)| l.kind == source.kind));
                if let Some(i) = index {
                    let (old, _) = remaining.remove(i);
                    matched.push(self.recover(old, child, false)?);
                }
            }
            patch.children = Some(matched);
        }
        self.host.apply(slot, patch)
    }
}

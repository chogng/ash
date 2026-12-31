//! The ASH4 stream stays in preorder. Required runs hold the ownership
//! graph and every input to derived geometry. Only independent leaves
//! have a viewport test, so a missing row never hides a subtree.
use super::{Archive, Checkpoint, Error, Layer, Row, invalid};
use serde_json::Value;

fn independent(layer: &Layer) -> bool {
    let Some(record) = layer.record() else {
        return true;
    };
    layer.kind() == "path"
        && record.as_object().is_some_and(|fields| {
            fields.keys().all(|key| {
                matches!(
                    key.as_str(),
                    "id" | "kind"
                        | "fill"
                        | "x"
                        | "y"
                        | "width"
                        | "height"
                        | "rotation"
                        | "fillRule"
                        | "nodes"
                        | "closed"
                        | "strokeWidth"
                        | "subpaths"
                )
            })
        })
}

impl Checkpoint {
    /// A sparse write may replace a leaf run only if the edit did not
    /// introduce any new dependencies, container effects or ownership.
    pub fn independent(&self, start: usize, end: usize) -> bool {
        self.0
            .layers
            .get(start..end)
            .is_some_and(|layers| layers.iter().all(|layer| independent(layer)))
    }

    /// Five words per block. A required run has no finite rectangle.
    pub fn ranges(&self) -> Result<Vec<f64>, Error> {
        let root = &self.0;
        let n = root.layers.len();
        let mut pinned = vec![false; n];
        let mut protected = vec![false; n];
        for (i, layer) in root.layers.iter().enumerate() {
            let parent = root.index.parents[i];
            if let Some(p) = parent {
                // Keep an anchor even for otherwise empty offscreen groups.
                pinned[i] |= p + 1 == i
                    || protected[p]
                    || root.layers[p]
                        .record()
                        .is_some_and(|v| v.get("autoLayout").is_some());
            }
            let Some(v) = layer.record() else { continue };
            // Prototype targets and motion timelines can cross subtrees.
            if v.get("interactions").is_some() || v.get("motion").is_some() {
                return Ok(Vec::new());
            }
            protected[i] = parent.is_some_and(|p| protected[p])
                || [
                    "instance",
                    "component",
                    "booleanOperation",
                    "scene",
                    "effects",
                    "blendMode",
                ]
                .iter()
                .any(|key| v.get(*key).is_some());
            if let Some(link) = v.get("connector") {
                for key in ["from", "to"] {
                    if let Some(target) = link[key].as_str().and_then(|id| root.index.slots.get(id))
                    {
                        pinned[*target] = true;
                    }
                }
            }
        }
        let mut result = Vec::new();
        let mut first = 0;
        let mut pending = 0;
        while first < n {
            let parent = root.index.parents[first];
            if parent.is_none() || pinned[first] || !independent(&root.layers[first]) {
                first += 1;
                continue;
            }
            let mut end = first + 1;
            while end < n
                && end - first < 64
                && root.index.parents[end] == parent
                && !pinned[end]
                && independent(&root.layers[end])
            {
                end += 1;
            }
            if pending < first {
                result.push(first as f64);
                result.extend([f64::NAN; 4]);
            }
            result.push(end as f64);
            result.extend(self.tile_bounds(first, end)?);
            if result.len() > 512 * 5 {
                return Ok(Vec::new());
            }
            pending = end;
            first = end;
        }
        if pending > 0 && pending < n {
            result.push(n as f64);
            result.extend([f64::NAN; 4]);
        }
        Ok(result)
    }
}

impl Archive {
    pub fn visible(ranges: &[f64], x: f64, y: f64, right: f64, bottom: f64) -> Vec<u32> {
        ranges
            .chunks_exact(5)
            .enumerate()
            .filter_map(|(i, r)| {
                (!(r[3] < x || r[4] < y || r[1] > right || r[2] > bottom)).then_some(i as u32)
            })
            .collect()
    }

    /// Each pair is a row count and a source. Zero omits leaves, one
    /// consumes the next verified block, and larger values borrow from
    /// slot (source - 2) of the prior, unedited disk checkpoint.
    pub fn sparse(input: &[u8], plan: &[u32], prior: Option<&Checkpoint>) -> Result<Self, Error> {
        if plan.get(1) != Some(&1) || !plan.len().is_multiple_of(2) {
            return Err(invalid());
        }
        Self::decode(input, false, None, plan, prior)
    }
}

// Walk the original child IDs against the selection before publishing any
// shortened child arrays. A gap consumes exactly one child, never a parent.
pub(super) fn prune(
    ids: &mut Vec<Value>,
    rows: &mut std::slice::IterMut<'_, Row>,
    mask: &mut std::slice::Iter<'_, bool>,
    depth: usize,
) -> Result<(), Error> {
    if depth > 256 {
        return Err(invalid());
    }
    let mut kept = 0;
    for i in 0..ids.len() {
        if !*mask.next().ok_or_else(invalid)? {
            if depth == 0 {
                return Err(invalid());
            }
            continue;
        }
        let row = rows.next().ok_or_else(invalid)?;
        if ids[i].as_str() != Some(row.id()?) {
            return Err(Error::InvalidOwnership);
        }
        if let Row::Record(record) = row
            && let Some(children) = record.get_mut("children")
        {
            prune(
                children.as_array_mut().ok_or_else(invalid)?,
                rows,
                mask,
                depth + 1,
            )?;
        }
        ids.swap(i, kept);
        kept += 1;
    }
    ids.truncate(kept);
    Ok(())
}

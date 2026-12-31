//! The ASH4 stream stays in preorder. Required runs hold the ownership
//! graph and every input to derived geometry. Only independent leaves
//! have a viewport test, so a missing row never hides a subtree.
use super::{Archive, Checkpoint, Directory, Error, Layer, Row, invalid};
use serde_json::Value;

pub(super) fn independent(layer: &Layer) -> bool {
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

    /// Sweep the camera along its measured velocity for at most 120 ms
    /// and three screens. Intersect travel times on both axes so diagonal
    /// movement does not fetch the empty corners of the enclosing box.
    pub fn predict(ranges: &[f64], motion: &[f64], sizes: &[u32]) -> Vec<u32> {
        let &[px, py, pw, ph, x, y, w, h, ms] = motion else {
            return vec![];
        };
        let (dx, dy) = (x - px, y - py);
        if !motion.iter().all(|v| v.is_finite())
            || ms <= 0.
            || ms > 200.
            || w != pw
            || h != ph
            || w <= 0.
            || h <= 0.
            || dx == 0. && dy == 0.
        {
            return vec![];
        }
        let horizon = (120. / ms).min(3. * w / dx.abs()).min(3. * h / dy.abs());
        let mut candidates = Vec::new();
        for (i, (r, &size)) in ranges.chunks_exact(5).zip(sizes).enumerate() {
            // Zero means resident. Required inputs have no rectangle.
            if size == 0 || !r[1].is_finite() {
                continue;
            }
            let mut enter = 0_f64;
            let mut exit = horizon;
            for (near, far, velocity) in
                [(r[1] - x - w, r[3] - x, dx), (r[2] - y - h, r[4] - y, dy)]
            {
                if velocity == 0. {
                    if near > 0. || far < 0. {
                        exit = -1.;
                    }
                } else {
                    let (a, b) = (near / velocity, far / velocity);
                    enter = enter.max(a.min(b));
                    exit = exit.min(a.max(b));
                }
            }
            if enter > 0. && enter <= exit {
                candidates.push((enter, i as u32, size));
            }
        }
        let mut result = Vec::new();
        let mut remaining = 512 * 1024;
        while result.len() < 3 {
            let Some((_, slot, size)) = candidates
                .iter_mut()
                .filter(|(_, _, bytes)| *bytes != 0 && *bytes <= remaining)
                .min_by(|a, b| a.0.total_cmp(&b.0))
            else {
                break;
            };
            remaining -= *size;
            *size = 0;
            result.push(*slot);
        }
        result
    }

    /// Each pair is a row count and a source. Zero omits leaves, one
    /// consumes the next verified block, and larger values borrow from
    /// slot (source - 2) of the prior, unedited disk checkpoint.
    pub fn sparse(input: &[u8], plan: &[u32], prior: Option<&Checkpoint>) -> Result<Self, Error> {
        if !(plan.get(1) == Some(&1)
            || plan.get(1) == Some(&2) && prior.is_some_and(Checkpoint::has_directory))
            || !plan.len().is_multiple_of(2)
        {
            return Err(invalid());
        }
        Self::decode(input, false, None, plan, prior)
    }
}

impl Checkpoint {
    pub fn has_directory(&self) -> bool {
        self.0.index.directory.is_some()
    }

    pub fn parents(&self) -> Vec<u32> {
        self.0
            .index
            .parents
            .iter()
            .map(|parent| parent.map_or(0, |i| i as u32 + 1))
            .collect()
    }
}

impl Directory {
    /// Rebuild just the affected sibling lists. The input contains only
    /// new leaf blocks. No header, variable catalog or container is decoded.
    pub(super) fn restore(&self, rows: &mut [Row], mask: &[bool]) -> Result<(), Error> {
        if self.0.len() != mask.len() {
            return Err(invalid());
        }
        let mut slots = vec![None::<usize>; mask.len()];
        let mut children = vec![Vec::new(); rows.len()];
        let mut next = 0;
        for (i, (id, owner)) in self.0.iter().enumerate() {
            if !mask[i] {
                if owner.is_none() || self.0.get(i + 1).is_some_and(|next| next.1 == Some(i)) {
                    return Err(invalid());
                }
                continue;
            }
            let row = rows.get(next).ok_or_else(invalid)?;
            if row.id()? != id {
                return Err(Error::InvalidOwnership);
            }
            if let Some(parent) = *owner {
                let parent = slots[parent].ok_or(Error::InvalidOwnership)?;
                children[parent].push(id.as_str());
            }
            slots[i] = Some(next);
            next += 1;
        }
        if next != rows.len() {
            return Err(invalid());
        }
        for (i, ids) in children.into_iter().enumerate() {
            if ids.is_empty() {
                continue;
            }
            let Row::Ready(item) = &mut rows[i] else {
                return Err(invalid());
            };
            let value = item.record().ok_or_else(invalid)?;
            let old = value["children"].as_array().ok_or_else(invalid)?;
            if old.len() != ids.len() || old.iter().zip(&ids).any(|(a, b)| a != b) {
                let mut shape = value.clone();
                shape["children"] = Value::Array(ids.into_iter().map(Value::from).collect());
                *item = super::layer(None, shape);
            }
        }
        Ok(())
    }
}

// Walk the original child IDs against the selection before publishing any
// shortened child arrays. A gap consumes exactly one child, never a parent.
pub(super) fn prune(
    directory: &mut Directory,
    owner: Option<usize>,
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
        let slot = directory.0.len();
        let Value::String(id) = &mut ids[i] else {
            return Err(invalid());
        };
        if !*mask.next().ok_or_else(invalid)? {
            if depth == 0 {
                return Err(invalid());
            }
            // The pruned list no longer needs this allocation.
            directory.0.push((std::mem::take(id), owner));
            continue;
        }
        let row = rows.next().ok_or_else(invalid)?;
        if id != row.id()? {
            return Err(Error::InvalidOwnership);
        }
        directory.0.push((id.clone(), owner));
        if let Row::Record(record) = row
            && let Some(children) = record.get_mut("children")
        {
            prune(
                directory,
                Some(slot),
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

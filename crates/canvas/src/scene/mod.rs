//! A pane's resolved, read-only geometry. Slots follow the scoped tree in preorder.
//! Paint order, ancestor checks and geometry deltas all address this same sequence.

mod drag;
mod path;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::collections::BTreeSet;

use rstar::AABB;
use rstar::RTree;
use rstar::RTreeObject;
use serde::Deserialize;
use thiserror::Error;

use drag::Drag;
pub use drag::parent_delta;
use path::Point;
use path::Region;
pub use path::{project_segment, winding};

#[derive(Debug, Error, PartialEq)]
pub enum SceneError {
    #[error("invalidScene")]
    InvalidScene,
    #[error("stalePreview")]
    StalePreview,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Rectangle,
    Ellipse,
    Frame,
    Group,
    Path,
    Image,
    Text,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    rotation: f64,
}

pub fn rotate([x, y]: Point, degrees: f64) -> Point {
    let (sin, cos) = (degrees * std::f64::consts::PI / 180.0).sin_cos();
    [x * cos - y * sin, x * sin + y * cos]
}

impl From<[f64; 5]> for Frame {
    fn from([x, y, width, height, rotation]: [f64; 5]) -> Self {
        Self {
            x,
            y,
            width,
            height,
            rotation,
        }
    }
}

impl Frame {
    pub fn values(self) -> [f64; 5] {
        [self.x, self.y, self.width, self.height, self.rotation]
    }

    pub fn union(frames: impl IntoIterator<Item = Frame>) -> Frame {
        let mut min = [f64::INFINITY; 2];
        let mut max = [f64::NEG_INFINITY; 2];
        for frame in frames {
            let (center, half) = frame.bounds();
            for axis in 0..2 {
                min[axis] = min[axis].min(center[axis] - half[axis]);
                max[axis] = max[axis].max(center[axis] + half[axis]);
            }
        }
        if min[0] == f64::INFINITY {
            return Frame::from([0., 0., 1., 1., 0.]);
        }
        Frame {
            x: min[0],
            y: min[1],
            width: max[0] - min[0],
            height: max[1] - min[1],
            rotation: 0.0,
        }
    }

    fn resolve(self, parent: Option<(Frame, f64)>) -> (Frame, f64) {
        match parent {
            Some((world, scale)) => (self.placed(world, scale), scale),
            None => (self, 1.0),
        }
    }

    fn bounds(self) -> (Point, Point) {
        let (w, h) = (self.width / 2.0, self.height / 2.0);
        let (sin, cos) = (self.rotation * std::f64::consts::PI / 180.0).sin_cos();
        (
            [self.x + w, self.y + h],
            [w * cos.abs() + h * sin.abs(), w * sin.abs() + h * cos.abs()],
        )
    }

    pub fn local(self, [x, y]: Point) -> Point {
        let [dx, dy] = rotate(
            [
                x - self.x - self.width / 2.0,
                y - self.y - self.height / 2.0,
            ],
            -self.rotation,
        );
        [dx + self.width / 2.0, dy + self.height / 2.0]
    }

    /// Inverse of placed, including a scaled parent's coordinate system.
    pub fn relative_to(self, parent: Self, scale: f64) -> Self {
        let [x, y] = parent.local([self.x + self.width / 2., self.y + self.height / 2.]);
        Self {
            x: (x - self.width / 2.) / scale,
            y: (y - self.height / 2.) / scale,
            width: self.width / scale,
            height: self.height / scale,
            rotation: self.rotation - parent.rotation,
        }
    }

    pub fn scaled(self, [x, y]: Point, scale: f64) -> Self {
        Self {
            x: x + (self.x - x) * scale,
            y: y + (self.y - y) * scale,
            width: self.width * scale,
            height: self.height * scale,
            rotation: self.rotation,
        }
    }

    pub fn placed(self, parent: Self, scale: f64) -> Self {
        let [x, y] = rotate(
            [
                (self.x + self.width / 2.0) * scale - parent.width / 2.0,
                (self.y + self.height / 2.0) * scale - parent.height / 2.0,
            ],
            parent.rotation,
        );
        Self {
            x: parent.x + parent.width / 2.0 + x - self.width * scale / 2.0,
            y: parent.y + parent.height / 2.0 + y - self.height * scale / 2.0,
            width: self.width * scale,
            height: self.height * scale,
            rotation: self.rotation + parent.rotation,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    parent: Option<usize>,
    kind: Kind,
    frame: Frame,
    content_width: Option<f64>,
    #[serde(default)]
    hidden: bool,
    #[serde(default)]
    locked: bool,
    #[serde(default)]
    clip: bool,
    #[serde(default)]
    atomic: bool,
    regions: Option<Vec<Region>>,
}

impl Node {
    fn valid(&self) -> bool {
        self.frame.width > 0.0
            && self.frame.height > 0.0
            && (self.kind != Kind::Group || self.content_width.is_some_and(|w| w > 0.0))
    }

    fn scale(&self) -> f64 {
        self.content_width
            .map_or(1.0, |width| self.frame.width / width)
    }

    fn inside(&self, [x, y]: Point) -> bool {
        let (w, h) = (self.frame.width / 2.0, self.frame.height / 2.0);
        if self.kind == Kind::Ellipse {
            ((x - w) / w).powi(2) + ((y - h) / h).powi(2) <= 1.0
        } else {
            (x - w).abs() <= w && (y - h).abs() <= h
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Bounds {
    slot: usize,
    area: AABB<Point>,
}

impl RTreeObject for Bounds {
    type Envelope = AABB<Point>;
    fn envelope(&self) -> Self::Envelope {
        self.area
    }
}

#[derive(Clone, Copy)]
struct Placement {
    world: Frame,
    scale: f64,
    bounds: Bounds,
}

impl Placement {
    fn new(slot: usize, node: &Node, parent: Option<(Self, f64)>) -> Result<Self, SceneError> {
        let (world, scale) = node
            .frame
            .resolve(parent.map(|(p, factor)| (p.world, p.scale * factor)));
        let (w, h) = (world.width / 2.0, world.height / 2.0);
        let (center, mut half) = world.bounds();
        for region in node.regions.iter().flatten() {
            region.bounds(|[x, y], pad| {
                let offset = rotate([x * scale - w, y * scale - h], world.rotation);
                for axis in 0..2 {
                    half[axis] = half[axis].max(offset[axis].abs() + pad * scale);
                }
            });
        }
        // Include boundaries after the forward and inverse rotations round differently.
        for axis in 0..2 {
            half[axis] += (1.0 + center[axis].abs() + half[axis]) * 1e-12;
        }
        let min = [center[0] - half[0], center[1] - half[1]];
        let max = [center[0] + half[0], center[1] + half[1]];
        if !min.into_iter().chain(max).all(f64::is_finite)
            || !world.rotation.is_finite()
            || scale <= 0.0
        {
            return Err(SceneError::InvalidScene);
        }
        Ok(Self {
            world,
            scale,
            bounds: Bounds {
                slot,
                area: AABB::from_corners(min, max),
            },
        })
    }

    fn write(self, out: &mut Vec<f64>) {
        let world = self.world;
        out.extend([
            self.bounds.slot as f64,
            world.x,
            world.y,
            world.width,
            world.height,
            world.rotation,
            self.scale,
        ]);
    }
}

/// Each view indexes only its presented board or slide. Replacing the scope drops its drag.
pub struct Scene {
    nodes: Vec<Node>,
    placements: Vec<Placement>,
    ends: Vec<usize>,
    index: RTree<Bounds>,
    drag: Option<Drag>,
}

impl Scene {
    pub fn open(input: &str) -> Result<Self, SceneError> {
        let nodes: Vec<Node> = serde_json::from_str(input).map_err(|_| SceneError::InvalidScene)?;
        let mut placements = Vec::with_capacity(nodes.len());
        let mut ends = vec![nodes.len(); nodes.len()];
        let mut ancestors = Vec::<usize>::new();
        for (slot, node) in nodes.iter().enumerate() {
            while ancestors.last().copied() != node.parent {
                ends[ancestors.pop().ok_or(SceneError::InvalidScene)?] = slot;
            }
            if !node.valid() {
                return Err(SceneError::InvalidScene);
            }
            let parent = node.parent.map(|i| (placements[i], nodes[i].scale()));
            placements.push(Placement::new(slot, node, parent)?);
            if matches!(node.kind, Kind::Group | Kind::Frame) {
                ancestors.push(slot);
            } else {
                ends[slot] = slot + 1;
            }
        }
        let index = RTree::bulk_load(placements.iter().map(|p| p.bounds).collect());
        Ok(Self {
            nodes,
            placements,
            ends,
            index,
            drag: None,
        })
    }

    /// Seven numbers per slot, in the same format as the sparse patch response.
    pub fn geometry(&self) -> Vec<f64> {
        let mut output = Vec::with_capacity(self.nodes.len() * 7);
        for placement in &self.placements {
            placement.write(&mut output);
        }
        output
    }

    /// Validate the whole delta before replacing placements or touching the index.
    pub fn patch(&mut self, input: &str) -> Result<Vec<f64>, SceneError> {
        let edits: Vec<(usize, Node)> =
            serde_json::from_str(input).map_err(|_| SceneError::InvalidScene)?;
        let mut dirty = BTreeSet::new();
        let mut replacements = BTreeMap::new();
        for (slot, node) in edits {
            let old = self.nodes.get(slot).ok_or(SceneError::InvalidScene)?;
            if !node.valid() || old.kind != node.kind || old.parent != node.parent {
                return Err(SceneError::InvalidScene);
            }
            if old.frame != node.frame || old.content_width != node.content_width {
                dirty.extend(slot..self.ends[slot]);
            } else {
                dirty.insert(slot);
            }
            if replacements.insert(slot, node).is_some() {
                return Err(SceneError::InvalidScene);
            }
        }
        let node_at = |i: usize| replacements.get(&i).unwrap_or(&self.nodes[i]);
        let mut pending = BTreeMap::new();
        for slot in dirty {
            let node = node_at(slot);
            let parent = node.parent.map(|i| {
                (
                    *pending.get(&i).unwrap_or(&self.placements[i]),
                    node_at(i).scale(),
                )
            });
            pending.insert(slot, Placement::new(slot, node, parent)?);
        }
        for (slot, node) in replacements {
            self.nodes[slot] = node;
        }
        let mut output = Vec::with_capacity(pending.len() * 7);
        for (slot, placement) in pending {
            let previous = &mut self.placements[slot];
            if previous.bounds != placement.bounds {
                self.index.remove(&previous.bounds);
                self.index.insert(placement.bounds);
            }
            *previous = placement;
            placement.write(&mut output);
        }
        Ok(output)
    }

    pub fn hit(&self, point: Point, deep: bool, contours: bool) -> Option<usize> {
        let mut candidates: Vec<_> = self
            .index
            .locate_in_envelope_intersecting(AABB::from_point(point))
            .map(|bounds| bounds.slot)
            .collect();
        candidates.sort_unstable_by(|a, b| b.cmp(a));
        candidates
            .into_iter()
            .find(|&slot| self.matches(slot, point, deep, contours))
    }

    fn matches(&self, slot: usize, mut point: Point, deep: bool, contours: bool) -> bool {
        let mut ancestors = Vec::new();
        let mut parent = self.nodes[slot].parent;
        while let Some(index) = parent {
            ancestors.push(index);
            parent = self.nodes[index].parent;
        }
        for index in ancestors.into_iter().rev() {
            let ancestor = &self.nodes[index];
            let local = ancestor.frame.local(point);
            let inside = ancestor.inside(local);
            if ancestor.hidden
                || (ancestor.locked && inside)
                || (ancestor.kind == Kind::Group && !deep)
                || (ancestor.kind == Kind::Frame
                    && ((!inside && ancestor.clip) || (inside && !deep && ancestor.atomic)))
            {
                return false;
            }
            point = local.map(|value| value / ancestor.scale());
        }
        let node = &self.nodes[slot];
        if node.hidden {
            return false;
        }
        let local = node.frame.local(point);
        if node.kind == Kind::Path
            || (node.kind == Kind::Group && !deep && contours && node.regions.is_some())
        {
            return node.regions.iter().flatten().any(|r| r.hit(local));
        }
        node.inside(local)
    }
}

/// Resolve model queries without allocating a spatial index or sampling path contours.
/// Rows are parent slot (-1 for a root), local frame and optional group content width.
pub fn resolve_frames(rows: &[f64]) -> Result<Vec<f64>, SceneError> {
    let (rows, remainder) = rows.as_chunks::<7>();
    if !remainder.is_empty() {
        return Err(SceneError::InvalidScene);
    }
    let mut parents = Vec::with_capacity(rows.len());
    let mut result = Vec::with_capacity(rows.len() * 7);
    for (slot, row) in rows.iter().enumerate() {
        if !row.iter().all(|value| value.is_finite()) {
            return Err(SceneError::InvalidScene);
        }
        let &[parent, x, y, width, height, rotation, content] = row;
        let ancestor = if parent == -1.0 {
            None
        } else {
            if parent < 0. || parent.fract() != 0. {
                return Err(SceneError::InvalidScene);
            }
            Some(
                *parents
                    .get(parent as usize)
                    .ok_or(SceneError::InvalidScene)?,
            )
        };
        let (world, scale) = Frame::from([x, y, width, height, rotation]).resolve(ancestor);
        result.push(slot as f64);
        result.extend(world.values());
        result.push(scale);
        parents.push((
            world,
            if content > 0. {
                scale * (width / content)
            } else {
                scale
            },
        ));
    }
    Ok(result)
}

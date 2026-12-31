//! A pane's resolved, read-only geometry. Slots follow the scoped tree in preorder.
//! Paint order, ancestor checks and geometry deltas all address this same sequence.

mod connector;
pub mod contour;
mod drag;
mod path;
mod scroll;
pub use scroll::ScrollTree;
pub mod stroke;
pub mod vector;
mod view;
pub use view::Camera;
pub use view::Selection;
pub use view::snap_angle;
pub use view::split_cubic;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use rstar::AABB;
use rstar::Envelope;
use serde::Deserialize;
use thiserror::Error;

pub use connector::connector_route;
use drag::Drag;
pub use drag::drag_coordinate;
pub use drag::parent_delta;
use path::Curves;
use path::Point;
pub(crate) use path::Region;
pub use path::{flatten_cubic, project_segment, winding};

#[derive(Debug, Error, PartialEq)]
pub enum SceneError {
    #[error("invalidScene")]
    InvalidScene,
    #[error("networkComplexity")]
    NetworkComplexity,
    #[error("stalePreview")]
    StalePreview,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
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

fn sin_cos(degrees: f64) -> (f64, f64) {
    (degrees * std::f64::consts::PI / 180.0).sin_cos()
}

pub fn rotate([x, y]: Point, degrees: f64) -> Point {
    let (sin, cos) = sin_cos(degrees);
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

    #[inline(always)]
    fn resolve(self, parent: Option<(Frame, f64)>) -> (Frame, f64) {
        match parent {
            Some((world, scale)) => (self.placed(world, scale), scale),
            None => (self, 1.0),
        }
    }

    fn bounds(self) -> (Point, Point) {
        self.rotated_bounds(sin_cos(self.rotation))
    }

    #[inline(always)]
    fn rotated_bounds(self, (sin, cos): (f64, f64)) -> (Point, Point) {
        let (w, h) = (self.width / 2.0, self.height / 2.0);
        (
            [self.x + w, self.y + h],
            [w * cos.abs() + h * sin.abs(), w * sin.abs() + h * cos.abs()],
        )
    }

    pub fn local(self, [x, y]: Point) -> Point {
        if self.rotation == 0. {
            return [x - self.x, y - self.y];
        }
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

    #[inline(always)]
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

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Node {
    pub(crate) parent: Option<usize>,
    pub(crate) kind: Kind,
    pub(crate) frame: Frame,
    pub(crate) content_width: Option<f64>,
    #[serde(default)]
    pub(crate) hidden: bool,
    #[serde(default)]
    pub(crate) locked: bool,
    #[serde(default)]
    pub(crate) clip: bool,
    #[serde(default)]
    pub(crate) atomic: bool,
    pub(crate) regions: Option<Arc<[Region]>>,
    #[serde(default)]
    pub(crate) reuse_regions: bool,
}

impl Node {
    fn bind(&mut self, curves: &mut Curves<'_>) -> Result<(), SceneError> {
        if let Some(regions) = &mut self.regions {
            // Only newly decoded regions still need their control ranges bound.
            for region in Arc::get_mut(regions).ok_or(SceneError::InvalidScene)? {
                region.bind(curves)?;
            }
        }
        Ok(())
    }

    #[inline(always)]
    fn valid(&self) -> bool {
        self.frame.width > 0.0
            && self.frame.height > 0.0
            && (self.kind != Kind::Group || self.content_width.is_some_and(|w| w > 0.0))
    }

    #[inline(always)]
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

#[derive(Clone, Copy)]
pub(crate) struct Placement {
    world: Frame,
    scale: f64,
    bounds: Bounds,
    loose: bool,
}

impl Placement {
    #[inline(always)]
    fn new(slot: usize, node: &Node, parent: Option<(Self, f64)>) -> Result<Self, SceneError> {
        let (world, scale) = node
            .frame
            .resolve(parent.map(|(p, factor)| (p.world, p.scale * factor)));
        Self::resolved(slot, node, world, scale)
    }

    fn resolved(slot: usize, node: &Node, world: Frame, scale: f64) -> Result<Self, SceneError> {
        Self::ink(slot, node, world, scale, false)
    }

    fn ink(
        slot: usize,
        node: &Node,
        world: Frame,
        scale: f64,
        exact: bool,
    ) -> Result<Self, SceneError> {
        let (w, h) = (world.width / 2.0, world.height / 2.0);
        let (sin, cos) = sin_cos(world.rotation);
        let (center, mut half) = world.rotated_bounds((sin, cos));
        let mut loose = false;
        for region in node.regions.as_deref().unwrap_or_default() {
            // Rotate the checked control envelope once, without walking its
            // contours or transforming every corner of an offscreen path.
            if !exact
                && let Some(([x, y], pad)) =
                    region.deferred_bounds([node.frame.width, node.frame.height])
            {
                if (x + pad) * scale > w || (y + pad) * scale > h {
                    half[0] = half[0].max((x * cos.abs() + y * sin.abs() + pad) * scale);
                    half[1] = half[1].max((x * sin.abs() + y * cos.abs() + pad) * scale);
                    loose = true;
                }
                continue;
            }
            region.bounds(|[x, y], pad| {
                let (x, y) = (x * scale - w, y * scale - h);
                let offset = [x * cos - y * sin, x * sin + y * cos];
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
        if !min[0].is_finite()
            || !min[1].is_finite()
            || !max[0].is_finite()
            || !max[1].is_finite()
            || !world.rotation.is_finite()
            || scale <= 0.0
        {
            return Err(SceneError::InvalidScene);
        }
        Ok(Self {
            world,
            scale,
            loose,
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

// A checkpoint and its panes can share all placement and hit data until
// the first local patch. Neither a drag nor a viewport query detaches it.
#[derive(Clone)]
struct SpatialIndex {
    nodes: Vec<Node>,
    placements: Vec<Placement>,
    ends: Vec<usize>,
    blocks: Vec<AABB<Point>>,
    extent: AABB<Point>,
    // Text ink can extend beyond its layout frame until fonts settle.
    text: Vec<usize>,
}

// File order places nearby siblings together. Keep their bounding boxes
// contiguous so rebuilding a sparse window needs no sorting or tree nodes.
const BLOCK: usize = 16;

fn envelope(areas: impl Iterator<Item = AABB<Point>>) -> AABB<Point> {
    areas.fold(AABB::new_empty(), |mut total, area| {
        total.merge(&area);
        total
    })
}

impl SpatialIndex {
    fn refresh(&mut self, block: usize) {
        let start = block * BLOCK;
        let end = (start + BLOCK).min(self.placements.len());
        self.blocks[block] = envelope(self.placements[start..end].iter().map(|p| p.bounds.area));
    }
}

pub struct Scene {
    spatial: Arc<SpatialIndex>,
    paint_marks: Vec<bool>,
    drag: Option<Drag>,
    // One leaf translation is local to a pane. Keep the shared index intact
    // through press, repeated previews, commit and cancellation.
    translated: Option<(Frame, Placement)>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Properties {
    hidden: bool,
    locked: bool,
    clip: bool,
    atomic: bool,
    regions: Option<Arc<[Region]>>,
}

fn properties(extras: &str) -> Result<Vec<(usize, Properties)>, SceneError> {
    serde_json::from_str(extras).map_err(|_| SceneError::InvalidScene)
}

impl Scene {
    /// Attach editor-computed outlines only to paths that need them.
    pub(crate) fn outlines(
        extras: &str,
        data: &[f64],
    ) -> Result<Vec<(usize, Arc<[Region]>)>, SceneError> {
        let mut curves = Curves::new(data);
        let mut result = Vec::new();
        for (slot, extra) in properties(extras)? {
            let mut regions = extra.regions.ok_or(SceneError::InvalidScene)?;
            for region in Arc::get_mut(&mut regions).ok_or(SceneError::InvalidScene)? {
                region.bind(&mut curves)?;
            }
            result.push((slot, regions));
        }
        curves.finish()?;
        Ok(result)
    }

    pub fn fork(&self) -> Self {
        Self {
            spatial: Arc::clone(&self.spatial),
            paint_marks: Vec::new(),
            drag: None,
            translated: self.translated,
        }
    }

    pub fn open(input: &str) -> Result<Self, SceneError> {
        let mut nodes: Vec<Node> =
            serde_json::from_str(input).map_err(|_| SceneError::InvalidScene)?;
        for node in &mut nodes {
            node.bind(&mut Curves::default())?;
        }
        Self::build(nodes, None)
    }

    /// A pane adds its own contours and index to the model's resolved frames.
    pub fn from_frames(frames: &FrameTree, extras: &str) -> Result<Self, SceneError> {
        Self::from_curves(frames, extras, &[])
    }

    pub fn from_curves(frames: &FrameTree, extras: &str, data: &[f64]) -> Result<Self, SceneError> {
        let mut curves = Curves::new(data);
        let mut extras = properties(extras)?.into_iter().peekable();
        let mut paths = frames.paths.iter().peekable();
        let mut nodes = Vec::with_capacity(frames.len());
        for (slot, frame) in frames.rows.iter().enumerate() {
            let properties = extras
                .next_if(|(i, _)| *i == slot)
                .map(|(_, p)| p)
                .unwrap_or_default();
            let shared_path = paths.next_if(|(i, _)| *i == slot);
            let mut node = Node {
                parent: frame.parent,
                frame: frame.local,
                content_width: frame.content_width,
                kind: frames.kinds[slot],
                hidden: properties.hidden,
                locked: properties.locked,
                clip: properties.clip,
                atomic: properties.atomic,
                regions: properties.regions,
                reuse_regions: false,
            };
            node.bind(&mut curves)?;
            if node.regions.is_none() {
                node.regions = shared_path.map(|(_, regions)| Arc::clone(regions));
            }
            nodes.push(node);
        }
        if extras.next().is_some() {
            return Err(SceneError::InvalidScene);
        }
        curves.finish()?;
        Self::build(nodes, Some(frames))
    }

    pub(crate) fn build(nodes: Vec<Node>, frames: Option<&FrameTree>) -> Result<Self, SceneError> {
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
            placements.push(if let Some(frames) = frames {
                let frame = &frames.rows[slot];
                Placement::resolved(slot, node, frame.world, frame.scale)?
            } else {
                let parent = node.parent.map(|i| (placements[i], nodes[i].scale()));
                Placement::new(slot, node, parent)?
            });
            if matches!(node.kind, Kind::Group | Kind::Frame) {
                ancestors.push(slot);
            } else {
                ends[slot] = slot + 1;
            }
        }
        let blocks: Vec<_> = placements
            .chunks(BLOCK)
            .map(|chunk| envelope(chunk.iter().map(|p| p.bounds.area)))
            .collect();
        let extent = envelope(blocks.iter().copied());
        let text = nodes
            .iter()
            .enumerate()
            .filter_map(|(i, n)| (n.kind == Kind::Text).then_some(i))
            .collect();
        Ok(Self {
            spatial: Arc::new(SpatialIndex {
                text,
                nodes,
                placements,
                ends,
                blocks,
                extent,
            }),
            paint_marks: Vec::new(),
            drag: None,
            translated: None,
        })
    }

    fn placement(&self, slot: usize) -> Placement {
        match self.translated {
            Some((_, p)) if p.bounds.slot == slot => p,
            _ => self.spatial.placements[slot],
        }
    }

    fn local_frame(&self, slot: usize) -> Frame {
        match self.translated {
            Some((frame, p)) if p.bounds.slot == slot => frame,
            _ => self.spatial.nodes[slot].frame,
        }
    }

    /// Set an absolute local pose against the immutable source, never against
    /// the previous pointer sample. A new pose replaces the previous overlay.
    pub fn translate(&mut self, slot: usize, x: f64, y: f64) -> Result<(), SceneError> {
        let node = self
            .spatial
            .nodes
            .get(slot)
            .ok_or(SceneError::InvalidScene)?;
        if matches!(node.kind, Kind::Frame | Kind::Group) {
            return Err(SceneError::InvalidScene);
        }
        let frame = Frame { x, y, ..node.frame };
        let parent = node.parent.map(|i| {
            (
                self.spatial.placements[i].world,
                self.spatial.placements[slot].scale,
            )
        });
        let (world, scale) = frame.resolve(parent);
        let placed = Placement::resolved(slot, node, world, scale)?;
        let changed = frame != node.frame;
        if self.translated.is_some_and(|(_, p)| p.bounds.slot != slot) {
            self.apply_translation();
        }
        self.translated = changed.then_some((frame, placed));
        Ok(())
    }

    // Only a subsequent edit to another layer needs to fold the previous
    // translation into this pane's spatial index.
    fn apply_translation(&mut self) {
        if let Some((frame, placed)) = self.translated.take() {
            let spatial = Arc::make_mut(&mut self.spatial);
            let slot = placed.bounds.slot;
            spatial.nodes[slot].frame = frame;
            spatial.placements[slot] = placed;
            spatial.refresh(slot / BLOCK);
            spatial.extent = envelope(spatial.blocks.iter().copied());
        }
    }

    /// Paint order, center, local size, affine basis and conservative ink
    /// bounds. Path controls and paints are addressed by the same slot.
    pub fn draw(&mut self, min: Point, max: Point) -> Vec<f64> {
        let visible = self.viewport(min, max);
        let count = visible.as_ref().map_or(self.spatial.nodes.len(), Vec::len);
        let mut out = Vec::with_capacity(count * 11);
        for i in 0..count {
            let slot = visible.as_ref().map_or(i, |slots| slots[i] as usize);
            let mut p = self.placement(slot);
            let node = &self.spatial.nodes[slot];
            // Decode tight contour bounds only for candidates returned by
            // this camera. The coarse envelope still handles a later jump.
            if p.loose {
                p = Placement::ink(slot, node, p.world, p.scale, true).unwrap_or(p);
            }
            let frame = node.frame;
            let (sin, cos) = sin_cos(p.world.rotation);
            let [left, top] = p.bounds.area.lower();
            let [right, bottom] = p.bounds.area.upper();
            out.extend([
                slot as f64,
                p.world.x + p.world.width / 2.,
                p.world.y + p.world.height / 2.,
                frame.width,
                frame.height,
                cos * p.scale,
                sin * p.scale,
                left,
                top,
                right,
                bottom,
            ]);
        }
        out
    }

    /// Seven numbers per slot, in the same format as the sparse patch response.
    pub fn geometry(&self) -> Vec<f64> {
        let mut output = Vec::with_capacity(self.spatial.nodes.len() * 7);
        for slot in 0..self.spatial.placements.len() {
            self.placement(slot).write(&mut output);
        }
        output
    }

    /// Validate the whole delta before replacing placements or touching the index.
    pub fn patch(&mut self, input: &str) -> Result<Vec<f64>, SceneError> {
        self.patch_curves(input, &[])
    }

    pub fn patch_curves(&mut self, input: &str, data: &[f64]) -> Result<Vec<f64>, SceneError> {
        let mut output = Vec::new();
        self.update_curves(input, data, |placement| placement.write(&mut output))?;
        Ok(output)
    }

    // The browser only consumes visible draw rows. Native callers can
    // additionally collect the exact changed placements for diagnostics.
    pub(crate) fn update_curves(
        &mut self,
        input: &str,
        data: &[f64],
        mut changed: impl FnMut(Placement),
    ) -> Result<(), SceneError> {
        let mut curves = Curves::new(data);
        let mut edits: Vec<(usize, Node)> =
            serde_json::from_str(input).map_err(|_| SceneError::InvalidScene)?;
        for (slot, node) in &mut edits {
            node.bind(&mut curves)?;
            let old = self
                .spatial
                .nodes
                .get(*slot)
                .ok_or(SceneError::InvalidScene)?;
            if std::mem::take(&mut node.reuse_regions) {
                // Controls are local design pixels. A pose change leaves the
                // bound curves and their lazily sampled hit contours intact.
                if node.kind != Kind::Path
                    || node.regions.is_some()
                    || old.frame.width != node.frame.width
                    || old.frame.height != node.frame.height
                {
                    return Err(SceneError::InvalidScene);
                }
                node.regions.clone_from(&old.regions);
            }
            if !node.valid() || old.kind != node.kind || old.parent != node.parent {
                return Err(SceneError::InvalidScene);
            }
        }
        curves.finish()?;

        // Slots are preorder, so a transformed subtree is one contiguous span.
        // Bind the wire data first. Native callers may supply edits out of order.
        edits.sort_unstable_by_key(|edit| edit.0);
        if edits.windows(2).any(|pair| pair[0].0 == pair[1].0) {
            return Err(SceneError::InvalidScene);
        }
        if edits.is_empty() {
            return Ok(());
        }
        self.apply_translation();
        let node_at = |i: usize| match edits.binary_search_by_key(&i, |edit| edit.0) {
            Ok(index) => &edits[index].1,
            Err(_) => &self.spatial.nodes[i],
        };
        let mut pending: Vec<Placement> = Vec::with_capacity(edits.len());
        let mut end = 0;
        for &(start, ref node) in &edits {
            if start < end {
                continue;
            }
            let old = &self.spatial.nodes[start];
            end = if old.frame != node.frame || old.content_width != node.content_width {
                self.spatial.ends[start]
            } else {
                start + 1
            };
            for slot in start..end {
                let node = node_at(slot);
                let parent = node.parent.map(|i| {
                    let placement = match pending.binary_search_by_key(&i, |p| p.bounds.slot) {
                        Ok(index) => pending[index],
                        Err(_) => self.spatial.placements[i],
                    };
                    (placement, node_at(i).scale())
                });
                pending.push(Placement::new(slot, node, parent)?);
            }
        }
        let spatial = Arc::make_mut(&mut self.spatial);
        for (slot, node) in edits {
            spatial.nodes[slot] = node;
        }
        let mut dirty = None;
        for placement in pending {
            let slot = placement.bounds.slot;
            if spatial.placements[slot].bounds != placement.bounds {
                let block = slot / BLOCK;
                if let Some(old) = dirty.replace(block)
                    && old != block
                {
                    spatial.refresh(old);
                }
            }
            spatial.placements[slot] = placement;
            changed(placement);
        }
        if let Some(last) = dirty {
            spatial.refresh(last);
            spatial.extent = envelope(spatial.blocks.iter().copied());
        }
        Ok(())
    }

    /// The camera can pan over an already complete backing store without
    /// transferring slots or submitting another draw.
    pub fn covered_by(&self, min: Point, max: Point) -> bool {
        let area = AABB::from_corners(min, max);
        area.contains_envelope(&self.spatial.extent)
            && self
                .translated
                .is_none_or(|(_, p)| area.contains_envelope(&p.bounds.area))
    }

    fn intersecting(&self, view: AABB<Point>) -> impl Iterator<Item = usize> + '_ {
        let moved = self.translated.map(|(_, p)| p.bounds);
        self.spatial
            .blocks
            .iter()
            .zip(self.spatial.placements.chunks(BLOCK))
            .filter(move |(area, _)| area.intersects(&view))
            .flat_map(|(_, chunk)| chunk)
            .filter(move |p| {
                p.bounds.area.intersects(&view) && moved.is_none_or(|b| b.slot != p.bounds.slot)
            })
            .map(|p| p.bounds.slot)
            .chain(moved.filter(|b| view.intersects(&b.area)).map(|b| b.slot))
    }

    /// Paint candidates in document order. None keeps the existing full tree.
    /// An overflowing descendant needs its ancestors even when their own
    /// frames miss the viewport. Clipping stays with the painter.
    pub fn viewport(&mut self, min: Point, max: Point) -> Option<Vec<u32>> {
        if !min.into_iter().chain(max).all(f64::is_finite) || self.spatial.nodes.is_empty() {
            return None;
        }
        if self.covered_by(min, max) {
            return None;
        }
        let view = AABB::from_corners(min, max);
        // Reuse the marks and clear only visited slots on sparse pans.
        let mut selected = std::mem::take(&mut self.paint_marks);
        selected.resize(self.spatial.nodes.len(), false);
        let mut slots = Vec::new();
        for mut slot in self
            .intersecting(view)
            .chain(self.spatial.text.iter().copied())
        {
            while !selected[slot] {
                selected[slot] = true;
                slots.push(slot as u32);
                let Some(parent) = self.spatial.nodes[slot].parent else {
                    break;
                };
                slot = parent;
            }
        }
        for &slot in &slots {
            selected[slot as usize] = false;
        }
        self.paint_marks = selected;
        if slots.len() == self.spatial.nodes.len() {
            return None;
        }
        slots.sort_unstable();
        Some(slots)
    }

    pub fn hit(&self, point: Point, deep: bool, contours: bool) -> Option<usize> {
        // Placements and blocks are in paint order. The transient overlay
        // changes bounds without changing its layer's stacking position.
        let moved = self.translated.map(|(_, p)| p.bounds);
        let overlay = moved.filter(|b| b.area.contains_point(&point));
        for (block, area) in self.spatial.blocks.iter().enumerate().rev() {
            let start = block * BLOCK;
            let end = (start + BLOCK).min(self.spatial.placements.len());
            if !area.contains_point(&point)
                && !overlay.is_some_and(|b| (start..end).contains(&b.slot))
            {
                continue;
            }
            for placement in self.spatial.placements[start..end].iter().rev() {
                let slot = placement.bounds.slot;
                let bounds = moved.filter(|b| b.slot == slot).unwrap_or(placement.bounds);
                if bounds.area.contains_point(&point) && self.matches(slot, point, deep, contours) {
                    return Some(slot);
                }
            }
        }
        None
    }

    fn matches(&self, slot: usize, mut point: Point, deep: bool, contours: bool) -> bool {
        let mut ancestors = Vec::new();
        let mut parent = self.spatial.nodes[slot].parent;
        while let Some(index) = parent {
            ancestors.push(index);
            parent = self.spatial.nodes[index].parent;
        }
        for index in ancestors.into_iter().rev() {
            let ancestor = &self.spatial.nodes[index];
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
        let node = &self.spatial.nodes[slot];
        if node.hidden {
            return false;
        }
        let local = self.local_frame(slot).local(point);
        if node.kind == Kind::Path
            || (node.kind == Kind::Group && !deep && contours && node.regions.is_some())
        {
            return node
                .regions
                .as_deref()
                .unwrap_or_default()
                .iter()
                .any(|r| r.hit(local));
        }
        node.inside(local)
    }
}

struct ResolvedFrame {
    parent: Option<usize>,
    local: Frame,
    content_width: Option<f64>,
    world: Frame,
    scale: f64,
}

/// Immutable geometry shared by a working copy and panes with the exact same scope.
pub struct FrameTree {
    rows: Vec<ResolvedFrame>,
    kinds: Vec<Kind>,
    pub(crate) paths: Vec<(usize, Arc<[Region]>)>,
}

impl FrameTree {
    /// Each row contains a parent slot (-1 for roots), local frame and group content width.
    pub fn new(rows: &[f64], kinds: &str) -> Result<Self, SceneError> {
        let kinds: Vec<Kind> = serde_json::from_str(kinds).map_err(|_| SceneError::InvalidScene)?;
        Self::with_kinds(rows, kinds)
    }

    /// The renderer supplies one byte per layer alongside the frame buffer.
    pub fn from_codes(rows: &[f64], codes: &[u8]) -> Result<Self, SceneError> {
        let kinds = codes
            .iter()
            .map(|code| {
                Ok(match code {
                    0 => Kind::Rectangle,
                    1 => Kind::Ellipse,
                    2 => Kind::Frame,
                    3 => Kind::Group,
                    4 => Kind::Path,
                    5 => Kind::Image,
                    6 => Kind::Text,
                    _ => return Err(SceneError::InvalidScene),
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        Self::with_kinds(rows, kinds)
    }

    fn with_kinds(rows: &[f64], kinds: Vec<Kind>) -> Result<Self, SceneError> {
        let rows = Self::resolve(rows)?;
        if kinds.len() != rows.len()
            || kinds
                .iter()
                .zip(&rows)
                .any(|(kind, row)| (*kind == Kind::Group) != row.content_width.is_some())
        {
            return Err(SceneError::InvalidScene);
        }
        Ok(Self {
            rows,
            kinds,
            paths: Vec::new(),
        })
    }

    fn resolve(rows: &[f64]) -> Result<Vec<ResolvedFrame>, SceneError> {
        let (rows, remainder) = rows.as_chunks::<7>();
        if !remainder.is_empty() {
            return Err(SceneError::InvalidScene);
        }
        let mut frames = Vec::<ResolvedFrame>::with_capacity(rows.len());
        for row in rows {
            let &[parent, x, y, width, height, rotation, content] = row;
            if !row.iter().all(|value| value.is_finite())
                || content < 0.0
                || parent < -1.0
                || parent.fract() != 0.0
                || parent >= frames.len() as f64
            {
                return Err(SceneError::InvalidScene);
            }
            let parent = (parent != -1.0).then_some(parent as usize);
            let ancestor = parent.map(|slot| {
                let p = &frames[slot];
                let factor = p.content_width.map_or(1.0, |w| p.local.width / w);
                (p.world, p.scale * factor)
            });
            let local = Frame::from([x, y, width, height, rotation]);
            let (world, scale) = local.resolve(ancestor);
            frames.push(ResolvedFrame {
                parent,
                local,
                content_width: (content > 0.0).then_some(content),
                world,
                scale,
            });
        }
        Ok(frames)
    }

    pub(crate) fn len(&self) -> usize {
        self.rows.len()
    }

    pub(crate) fn local(
        &self,
        slot: usize,
        parent: Option<usize>,
    ) -> Option<(&'static str, Frame, Option<f64>)> {
        let row = self.rows.get(slot).filter(|frame| frame.parent == parent)?;
        let kind = match self.kinds[slot] {
            Kind::Rectangle => "rectangle",
            Kind::Ellipse => "ellipse",
            Kind::Frame => "frame",
            Kind::Group => "group",
            Kind::Path => "path",
            Kind::Image => "image",
            Kind::Text => "text",
        };
        Some((kind, row.local, row.content_width))
    }

    pub fn geometry(&self) -> Vec<f64> {
        Self::write(&self.rows)
    }

    fn write(rows: &[ResolvedFrame]) -> Vec<f64> {
        let mut result = Vec::with_capacity(rows.len() * 7);
        for (slot, frame) in rows.iter().enumerate() {
            result.push(slot as f64);
            result.extend(frame.world.values());
            result.push(frame.scale);
        }
        result
    }
}

pub fn resolve_frames(rows: &[f64]) -> Result<Vec<f64>, SceneError> {
    Ok(FrameTree::write(&FrameTree::resolve(rows)?))
}

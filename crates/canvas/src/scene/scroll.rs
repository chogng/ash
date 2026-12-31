//! Scrolling is derived from immutable local frames. A viewport consumes only
//! the part of a gesture it can scroll. The remainder travels to its parent.
use super::Frame;
use super::Point;
use super::SceneError;
use crate::motion::transition;

const X: u32 = 1;
const Y: u32 = 2;
const FIXED: u32 = 4;
const STICKY: u32 = 8;
const FRAME: u32 = 16;
const CLIP: u32 = 32;
const HIDDEN: u32 = 64;
const FLOW: u32 = 128;
const ABSOLUTE: u32 = 256;
const GROUP: u32 = 512;
const ZERO: Point = [0.; 2];

type Corners = [Point; 4];

#[derive(Clone, Copy)]
struct Node {
    parent: Option<usize>,
    frame: Frame,
    content: Point,
    flags: u32,
    range: Point,
    offset: Point,
}

impl Node {
    fn has(self, flags: u32) -> bool {
        self.flags & flags != 0
    }
    fn local(self, p: Point) -> Point {
        let [x, y] = self.frame.local(p);
        if self.has(GROUP) {
            [
                x * self.content[0] / self.frame.width,
                y * self.content[1] / self.frame.height,
            ]
        } else {
            [x, y]
        }
    }
    fn outer(self, [x, y]: Point) -> Point {
        let scale = if self.has(GROUP) {
            self.frame.width / self.content[0]
        } else {
            1.
        };
        let p = Frame::from([x, y, 0., 0., 0.]).placed(self.frame, scale);
        [p.x, p.y]
    }
    fn corners(self) -> Corners {
        let [w, h] = self.content;
        [ZERO, [w, 0.], [w, h], [0., h]].map(|p| self.outer(p))
    }
    fn clamp(self, [x, y]: Point) -> Point {
        [x.max(0.).min(self.range[0]), y.max(0.).min(self.range[1])]
    }
    fn visible(self, points: &Corners) -> bool {
        points.iter().any(|p| p[0] > 0.)
            && points.iter().any(|p| p[0] < self.frame.width)
            && points.iter().any(|p| p[1] > 0.)
            && points.iter().any(|p| p[1] < self.frame.height)
    }
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

#[derive(Clone, Copy)]
struct Viewport {
    origin: Point,
    compensation: Point,
    vertical: bool,
    owner: bool,
}

pub struct ScrollTree(Vec<Node>);

fn parent_slot(i: usize, parent: f64) -> Result<Option<usize>, SceneError> {
    if (i == 0 && parent != -1.)
        || (i > 0 && (parent < 0. || parent as usize >= i || parent.fract() != 0.))
    {
        return Err(SceneError::InvalidScene);
    }
    Ok((i != 0).then_some(parent as usize))
}

impl ScrollTree {
    /// Rows contain parent, frame, content size, flags and requested offset.
    pub fn new(rows: &[f64]) -> Result<Self, SceneError> {
        let (rows, tail) = rows.as_chunks::<11>();
        if !tail.is_empty() || rows.is_empty() {
            return Err(SceneError::InvalidScene);
        }
        let mut nodes = Vec::with_capacity(rows.len());
        for (i, &[parent, x, y, w, h, r, cw, ch, flags, dx, dy]) in rows.iter().enumerate() {
            nodes.push(Node {
                parent: parent_slot(i, parent)?,
                frame: [x, y, w, h, r].into(),
                content: [cw, ch],
                flags: flags as u32,
                range: ZERO,
                offset: [dx, dy],
            });
        }
        // A nested viewport contributes its own box but hides its overflow.
        for i in 1..nodes.len() {
            let node = nodes[i];
            if node.has(HIDDEN | FIXED) {
                continue;
            }
            let mut points = node.corners();
            let mut parent = node.parent;
            while let Some(j) = parent {
                let p = nodes[j];
                if p.has(X | Y) {
                    for [x, y] in points {
                        if p.has(X) {
                            nodes[j].range[0] = nodes[j].range[0].max(x - p.frame.width);
                        }
                        if p.has(Y) {
                            nodes[j].range[1] = nodes[j].range[1].max(y - p.frame.height);
                        }
                    }
                    break;
                }
                if p.has(CLIP | FIXED | HIDDEN) {
                    break;
                }
                points = points.map(|pnt| p.outer(pnt));
                parent = p.parent;
            }
        }
        for node in &mut nodes {
            node.offset = node.clamp(node.offset);
        }
        Ok(Self(nodes))
    }

    pub fn metrics(&self) -> [f64; 4] {
        let node = self.0[0];
        [node.range[0], node.range[1], node.offset[0], node.offset[1]]
    }

    pub fn carry(&self, to: &Self, names: &[u32], reset: bool) -> Result<Vec<f64>, SceneError> {
        let mut updates = Vec::new();
        if reset {
            for (i, node) in to.0.iter().enumerate() {
                if node.has(X | Y) {
                    updates.extend([i as f64, 0., 0.]);
                }
            }
            return Ok(updates);
        }
        if names.len() != self.0.len() + to.0.len() {
            return Err(SceneError::InvalidScene);
        }
        let layers = |nodes: &[Node], keys: &[u32]| {
            nodes
                .iter()
                .zip(keys)
                .map(|(node, &name)| {
                    let mut row = [0.; 11];
                    row[0] = node.parent.map_or(-1., |p| p as f64);
                    row[1] = name as f64;
                    row
                })
                .collect::<Vec<_>>()
        };
        let (source, target) = names.split_at(self.0.len());
        let pairs = transition::pairs(&layers(&self.0, source), &layers(&to.0, target))
            .map_err(|_| SceneError::InvalidScene)?;
        for pair in pairs {
            if pair[1] < 0. || pair[2] < 0. {
                continue;
            }
            let a = self.0[pair[1] as usize];
            let b = to.0[pair[2] as usize];
            if a.has(FRAME) && b.has(FRAME) {
                let [x, y] = b.clamp(a.offset);
                updates.extend([pair[2], x, y]);
            }
        }
        Ok(updates)
    }

    fn path(&self, target: usize) -> Vec<usize> {
        let mut result = Vec::new();
        let mut next = (target < self.0.len()).then_some(target);
        while let Some(i) = next {
            result.push(i);
            next = self.0[i].parent;
        }
        result
    }

    pub fn visible(&self, clip: bool) -> Vec<u32> {
        let mut result = Vec::new();
        'layer: for (i, node) in self.0.iter().enumerate() {
            if node.has(HIDDEN) {
                continue;
            }
            let mut points = node.corners();
            let mut parent = node.parent;
            while let Some(j) = parent {
                let p = self.0[j];
                if p.has(HIDDEN) || (clip && (j == 0 || p.has(CLIP)) && !p.visible(&points)) {
                    continue 'layer;
                }
                points = points.map(|point| p.outer(point));
                parent = p.parent;
            }
            result.push(i as u32);
        }
        result
    }

    /// One byte per preorder slot. Target eligibility does not depend on
    /// offsets, extents or the source, so it survives scrolling and selection.
    pub fn target_kinds(rows: &[f64]) -> Result<Vec<u8>, SceneError> {
        let (rows, tail) = rows.as_chunks::<11>();
        if !tail.is_empty() || rows.is_empty() {
            return Err(SceneError::InvalidScene);
        }
        let mut kinds = vec![0; rows.len()];
        let mut visible = vec![false; rows.len()];
        for (i, row) in rows.iter().enumerate() {
            let parent = parent_slot(i, row[0])?;
            visible[i] = (row[8] as u32 & HIDDEN) == 0 && parent.is_none_or(|p| visible[p]);
            if visible[i]
                && let Some(p) = parent
            {
                if rows[p][8] as u32 & (X | Y) != 0 {
                    kinds[i] = 1;
                } else if kinds[p] != 0 {
                    kinds[i] = 2;
                }
            }
        }
        Ok(kinds)
    }

    fn place(
        mut node: Node,
        parent: Node,
        inherited: Option<Viewport>,
    ) -> (Node, Option<Viewport>) {
        let offset = parent.offset;
        let view = if parent.has(X | Y) {
            Some(Viewport {
                origin: ZERO,
                compensation: offset,
                vertical: parent.has(Y),
                owner: true,
            })
        } else {
            inherited
        };
        let original = node.frame;
        node.frame.x -= offset[0];
        node.frame.y -= offset[1];
        let Some(view) = view else {
            return (node, None);
        };
        if node.has(FIXED) && (!parent.has(FLOW) || node.has(ABSOLUTE)) {
            node.frame.x += view.compensation[0];
            node.frame.y += view.compensation[1];
            return (node, None);
        }
        if view.vertical && node.has(STICKY) {
            let limit = if view.owner {
                f64::INFINITY
            } else {
                parent.content[1] - node.frame.height - node.frame.y
            };
            node.frame.y += (view.origin[1] - node.frame.y).min(limit).max(0.);
        }
        let change = [
            node.frame.x - original.x + offset[0],
            node.frame.y - original.y + offset[1],
        ];
        (
            node,
            Some(Viewport {
                origin: node.local(view.origin),
                compensation: sub(node.local(sub(view.compensation, change)), node.local(ZERO)),
                vertical: view.vertical,
                owner: false,
            }),
        )
    }

    /// Emit coordinates by slot, plus a separate order for reconstructing
    /// siblings. Fixed children paint last without changing hit-test IDs.
    pub fn projection(&self) -> Vec<f64> {
        let mut views = vec![None; self.0.len()];
        let mut output = Vec::with_capacity(3 * self.0.len());
        let mut fixed = Vec::new();
        for (i, &node) in self.0.iter().enumerate() {
            let mut placed = node;
            if let Some(p) = node.parent {
                (placed, views[i]) = Self::place(node, self.0[p], views[p]);
            }
            let pose = [i as f64, placed.frame.x, placed.frame.y];
            if i != 0 && node.has(FIXED) {
                fixed.extend(pose);
            } else {
                output.extend(pose);
            }
        }
        output.append(&mut fixed);
        output
    }

    /// Walk only the target ancestry. Each inner viewport must be resolved
    /// before computing the target's visual bounds in the outer viewport.
    pub fn reveal(&mut self, target: usize) -> Vec<f64> {
        let path = self.path(target);
        if path.is_empty()
            || self.0[target].has(FIXED)
            || path.iter().any(|&i| self.0[i].has(HIDDEN))
        {
            return Vec::new();
        }
        let mut updates = Vec::new();
        for (depth, &i) in path.iter().enumerate().skip(1) {
            let ancestor = self.0[i];
            if ancestor.has(X | Y) {
                let mut placed = Vec::new();
                let mut parent = Node {
                    offset: ZERO,
                    ..ancestor
                };
                let mut view = None;
                for &child in path[..depth].iter().rev() {
                    (parent, view) = Self::place(self.0[child], parent, view);
                    placed.push(parent);
                }
                let mut points = parent.corners();
                for node in placed[..depth - 1].iter().rev() {
                    points = points.map(|p| node.outer(p));
                }
                let mut min = ancestor.range;
                for p in points {
                    min = [min[0].min(p[0]), min[1].min(p[1])];
                }
                let [x, y] = ancestor.clamp(min);
                self.0[i].offset = [x, y];
                updates.extend([i as f64, x, y]);
            }
            if ancestor.has(FIXED) {
                break;
            }
        }
        updates
    }

    pub fn scroll(&self, target: usize, mut delta: Point, edge: Option<bool>) -> Vec<f64> {
        let path = self.path(target);
        let mut updates = Vec::new();
        for (depth, &i) in path.iter().enumerate() {
            let node = self.0[i];
            if !node.has(X | Y) {
                continue;
            }
            let chain = &path[depth..path.len() - 1];
            let mut local = delta;
            for &j in chain.iter().rev() {
                let p = self.0[j];
                local = sub(p.local(local), p.local(ZERO));
            }
            let [x, y] = match edge {
                Some(true) => node.range,
                Some(false) => ZERO,
                None => node.clamp([node.offset[0] + local[0], node.offset[1] + local[1]]),
            };
            if [x, y] != node.offset {
                updates.extend([i as f64, x, y]);
            }
            if edge.is_some() {
                break;
            }
            let mut consumed = sub([x, y], node.offset);
            for &j in chain {
                let p = self.0[j];
                consumed = sub(p.outer(consumed), p.outer(ZERO));
            }
            delta = sub(delta, consumed);
        }
        updates
    }
}

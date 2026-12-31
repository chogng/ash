//! Resolve a preorder forest in one transaction. Each allocation starts
//! from its source box, so nested constraints never accumulate rounding or
//! motion offsets across intrinsic measurement and subsequent fill passes.
use super::Bounds;
use super::Pair;
use super::constrain;
use super::layout_frame;
use crate::scene::SceneError;
use crate::scene::SceneError::InvalidScene;

const FRAME: u32 = 1;
const TEXT: u32 = 2;
const AUTO_WIDTH: u32 = 4;
const AUTO_HEIGHT: u32 = 8;
const ABSOLUTE: u32 = 16;
const HIDDEN: u32 = 32;
const FIXED: u32 = 64;
const REUSE: u32 = 128;
const CLEAN: u32 = 256;
const OLD_FLOW: u32 = 512;
const FREE: Pair = [f64::NAN; 2];

type Measure<'a, E> = dyn FnMut(usize, Pair, bool, bool) -> Result<Pair, E> + 'a;

struct Node<'a> {
    children: Vec<usize>,
    end: usize,
    flags: u32,
    previous: Pair,
    rect: [f64; 4],
    bounds: Bounds,
    pins: Pair,
    sizing: Pair,
    align: Pair,
    cell: [f64; 4],
    layout: &'a [f64],
}

impl Node<'_> {
    fn has(&self, flag: u32) -> bool {
        self.flags & flag != 0
    }
    fn hug(&self, axis: usize) -> bool {
        self.layout.get(axis).is_some_and(|v| *v != 0.)
    }
    fn size(&self) -> Pair {
        [self.rect[2], self.rect[3]]
    }
    fn initial(&self) -> [f64; 6] {
        let [x, y, w, h] = self.rect;
        [x, y, w, h, 0., -1.]
    }
}

fn parse<'a>(rows: &[f64], layouts: &'a [f64]) -> Result<Vec<Node<'a>>, SceneError> {
    let (rows, tail) = rows.as_chunks::<24>();
    if !tail.is_empty() {
        return Err(InvalidScene);
    }
    let mut nodes: Vec<Node<'a>> = Vec::with_capacity(rows.len());
    let mut stack: Vec<usize> = Vec::new();
    for (
        i,
        &[
            end,
            flags,
            old_w,
            old_h,
            x,
            y,
            w,
            h,
            min_w,
            min_h,
            max_w,
            max_h,
            pin_x,
            pin_y,
            fill_x,
            fill_y,
            align_x,
            align_y,
            col,
            row,
            cols,
            lines,
            start,
            len,
        ],
    ) in rows.iter().enumerate()
    {
        let end = end as usize;
        if end <= i || end > rows.len() {
            return Err(InvalidScene);
        }
        while stack.last().is_some_and(|&j| nodes[j].end == i) {
            stack.pop();
        }
        if let Some(&parent) = stack.last() {
            if nodes[parent].end < end {
                return Err(InvalidScene);
            }
            nodes[parent].children.push(i);
        }
        if stack.len() > 256 {
            return Err(InvalidScene);
        }
        if end > i + 1 {
            stack.push(i);
        }
        let layout = layouts
            .get(start as usize..)
            .and_then(|s| s.get(..len as usize))
            .ok_or(InvalidScene)?;
        let mut min = [min_w.max(0.001), min_h.max(0.001)];
        if !layout.is_empty() {
            if layout.len() < 12 {
                return Err(InvalidScene);
            }
            for axis in 0..2 {
                min[axis] = min[axis].max(layout[2 + axis] + layout[4 + axis]);
            }
        }
        nodes.push(Node {
            children: Vec::new(),
            end,
            flags: flags as u32,
            previous: [old_w, old_h],
            rect: [x, y, w, h],
            bounds: Bounds {
                min,
                max: [max_w, max_h],
            },
            pins: [pin_x, pin_y],
            sizing: [fill_x, fill_y],
            align: [align_x, align_y],
            cell: [col, row, cols, lines],
            layout,
        });
    }
    Ok(nodes)
}

struct Tree<'a, E> {
    nodes: &'a [Node<'a>],
    output: Vec<[f64; 6]>,
    measure: &'a mut Measure<'a, E>,
}

impl<E: From<SceneError>> Tree<'_, E> {
    fn solve(&mut self, i: usize, rect: [f64; 4], imposed: Pair) -> Result<Pair, E> {
        let node = &self.nodes[i];
        let [x, y, w, h] = rect;
        let mut size = [w, h];
        if node.has(CLEAN)
            && size == node.previous
            && (0..2).all(|a| imposed[a].is_nan() || imposed[a] == size[a])
        {
            for &j in &node.children {
                if !self.nodes[j].has(REUSE) {
                    self.solve(j, self.nodes[j].rect, FREE)?;
                }
            }
            self.output[i][..4].copy_from_slice(&rect);
            return Ok(size);
        }
        for a in 0..2 {
            size[a] = node.bounds.limit(
                a,
                if imposed[a].is_nan() {
                    size[a]
                } else {
                    imposed[a]
                },
            );
        }
        if node.has(AUTO_WIDTH | AUTO_HEIGHT) {
            let auto = node.has(AUTO_WIDTH) && imposed[0].is_nan();
            let mut natural = (self.measure)(i, size, auto, false)?;
            if auto {
                size[0] = node.bounds.limit(0, natural[0]);
                if size[0] < natural[0] {
                    natural = (self.measure)(i, size, false, true)?;
                }
            }
            if imposed[1].is_nan() {
                size[1] = node.bounds.limit(1, natural[1]);
            }
        }
        let flow = !node.layout.is_empty();
        if flow {
            size = self.flow(i, size, imposed)?;
        }
        let mut fixed = 0;
        for &j in &node.children {
            let child = &self.nodes[j];
            if !flow || child.has(ABSOLUTE) {
                let mut rect = child.rect;
                if node.has(FRAME)
                    && node.previous[0] > 0.
                    && child.previous[0] > 0.
                    && child.pins[0] >= 0.
                    && size != node.previous
                {
                    let mut data = [
                        node.previous[0],
                        node.previous[1],
                        size[0],
                        size[1],
                        rect[0],
                        rect[1],
                        rect[2],
                        rect[3],
                        child.pins[0],
                        child.pins[1],
                    ];
                    constrain(&mut data)?;
                    rect.copy_from_slice(&data[4..8]);
                }
                if rect != child.rect || !child.has(REUSE) || child.has(OLD_FLOW) {
                    self.solve(j, rect, FREE)?;
                }
            }
            if child.has(FIXED) {
                if flow && !child.has(ABSOLUTE) {
                    self.output[j][4] = 1.;
                } else {
                    fixed += 1;
                }
            }
        }
        // Canonical paint order is a stable partition, after unpinning
        // children that reentered flow.
        if fixed != 0 {
            let mut next = [0, node.children.len() - fixed];
            for &j in &node.children {
                let k = usize::from(self.nodes[j].has(FIXED) && self.output[j][4] == 0.);
                self.output[j][5] = next[k] as f64;
                next[k] += 1;
            }
        }
        self.output[i][..4].copy_from_slice(&[x, y, size[0], size[1]]);
        Ok(size)
    }

    fn flow(&mut self, i: usize, size: Pair, imposed: Pair) -> Result<Pair, E> {
        let node = &self.nodes[i];
        let mut header = [0.; 18];
        header[..2].copy_from_slice(&size);
        header[2..4].copy_from_slice(&node.bounds.min);
        header[4..6].copy_from_slice(&node.bounds.max);
        header[6..].copy_from_slice(&node.layout[..12]);
        for axis in 0..2 {
            if imposed[axis].is_finite() {
                header[6 + axis] = 0.;
            }
        }
        let mut grid = node.layout[12..].to_vec();
        let mut visible = Vec::with_capacity(node.children.len());
        let mut items = Vec::with_capacity(node.children.len() * 11);
        for &j in &node.children {
            let child = &self.nodes[j];
            if child.has(ABSOLUTE | HIDDEN) {
                continue;
            }
            let measured = self.solve(j, child.rect, FREE)?;
            visible.push((j, measured));
            items.extend(measured);
            items.extend(child.bounds.min);
            items.extend(child.bounds.max);
            items.extend(child.sizing);
            items.push(f64::from(child.has(FRAME | TEXT)));
            items.extend(child.align);
            if !grid.is_empty() {
                grid.extend(child.cell);
            }
        }
        let result = layout_frame(&header, &items, &grid, &mut |k, allocation| {
            let (j, measured) = visible[k];
            let child = &self.nodes[j];
            if !child.has(TEXT)
                && (0..2).all(|a| {
                    allocation[a].is_nan() || allocation[a] == child.size()[a] && !child.hug(a)
                })
            {
                return Ok::<_, E>(measured);
            }
            for slot in j..child.end {
                self.output[slot] = self.nodes[slot].initial();
            }
            self.solve(j, child.rect, allocation)
        })?;
        for ((j, _), rect) in visible.into_iter().zip(result[2..].chunks_exact(4)) {
            self.output[j][..4].copy_from_slice(rect);
        }
        Ok([result[0], result[1]])
    }
}

/// Return x, y, width, height, unpin and destination ordinal per input row.
/// Only font metrics cross the host boundary during the solve.
pub fn layout_tree<E: From<SceneError>>(
    rows: &[f64],
    layouts: &[f64],
    measure: &mut Measure<'_, E>,
) -> Result<Vec<f64>, E> {
    let nodes = parse(rows, layouts)?;
    let mut tree = Tree {
        nodes: &nodes,
        output: nodes.iter().map(Node::initial).collect(),
        measure,
    };
    let mut i = 0;
    while i < nodes.len() {
        if !nodes[i].has(REUSE) {
            tree.solve(i, nodes[i].rect, FREE)?;
        }
        i = nodes[i].end;
    }
    Ok(tree.output.into_flattened())
}

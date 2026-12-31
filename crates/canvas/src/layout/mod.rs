//! Frame-local layout. Only a fill allocation that can change intrinsic content
//! needs another measurement from the host (text or a nested frame).
mod grid;
mod tree;
pub use grid::grid_cells;
pub use tree::layout_tree;

use crate::scene::SceneError;
use crate::scene::SceneError::InvalidScene;

type Pair = [f64; 2];

#[derive(Clone, Copy)]
struct Bounds {
    min: Pair,
    max: Pair,
}

impl Bounds {
    fn limit(self, axis: usize, value: f64) -> f64 {
        value.min(self.max[axis]).max(self.min[axis])
    }
}

struct Frame {
    size: Pair,
    bounds: Bounds,
    hug: [bool; 2],
    start: Pair,
    padding: Pair,
    gap: Pair,
}

struct Item {
    size: Pair,
    bounds: Bounds,
    fill: [bool; 2],
    measure: bool,
    align: Pair,
    allocated: Pair,
    position: Pair,
}

type Measure<'a, E> = dyn FnMut(usize, Pair) -> Result<Pair, E> + 'a;

impl Item {
    fn resize<E>(
        &mut self,
        index: usize,
        axis: usize,
        size: f64,
        measure: &mut Measure<'_, E>,
    ) -> Result<(), E> {
        self.allocated[axis] = size;
        if self.measure {
            self.size = measure(index, self.allocated)?;
        } else {
            self.size[axis] = self.bounds.limit(axis, size);
        }
        Ok(())
    }
}

/// Header and child rows are written by the tree scheduler. Output
/// starts with the frame size, followed by local x, y, width, height per child.
pub fn layout_frame<E: From<SceneError>>(
    header: &[f64],
    children: &[f64],
    grid: &[f64],
    measure: &mut Measure<'_, E>,
) -> Result<Vec<f64>, E> {
    let &[
        w,
        h,
        min_w,
        min_h,
        max_w,
        max_h,
        hug_w,
        hug_h,
        left,
        top,
        right,
        bottom,
        gap,
        cross_gap,
        vertical,
        wrap,
        align,
        justify,
    ] = header
    else {
        return Err(InvalidScene.into());
    };
    let mut frame = Frame {
        size: [w, h],
        bounds: Bounds {
            min: [min_w, min_h],
            max: [max_w, max_h],
        },
        hug: [hug_w != 0., hug_h != 0.],
        start: [left, top],
        padding: [left + right, top + bottom],
        gap: [gap, cross_gap],
    };
    let (rows, extra) = children.as_chunks::<11>();
    if !extra.is_empty() {
        return Err(InvalidScene.into());
    }
    let mut items: Vec<_> = rows
        .iter()
        .map(
            |&[
                w,
                h,
                min_w,
                min_h,
                max_w,
                max_h,
                fill_w,
                fill_h,
                measure,
                x,
                y,
            ]| Item {
                size: [w, h],
                bounds: Bounds {
                    min: [min_w, min_h],
                    max: [max_w, max_h],
                },
                fill: [fill_w != 0., fill_h != 0.],
                measure: measure != 0.,
                align: [x, y],
                allocated: [f64::NAN; 2],
                position: [0.; 2],
            },
        )
        .collect();
    if grid.is_empty() {
        let flow = Flow {
            main: usize::from(vertical != 0.),
            wrap: wrap != 0.,
            align,
            justify,
        };
        flow.layout(&mut frame, &mut items, measure)?;
    } else {
        grid::layout(grid, &mut frame, &mut items, measure)?;
    }
    let mut output = Vec::with_capacity(2 + items.len() * 4);
    output.extend(frame.size);
    for item in items {
        output.extend(item.position);
        output.extend(item.size);
    }
    Ok(output)
}

fn gaps(count: usize, gap: f64) -> f64 {
    count.saturating_sub(1) as f64 * gap
}

// Freeze only the violated bounds on the oversubscribed (or undersubscribed)
// side. Recompute the share before freezing siblings on the opposite side.
fn distribute(items: &[Item], axis: usize, available: f64, gap: f64) -> Vec<(usize, f64)> {
    let mut pending = Vec::new();
    let mut fixed = 0.;
    for (index, item) in items.iter().enumerate() {
        if item.fill[axis] {
            pending.push(index);
        } else {
            fixed += item.size[axis];
        }
    }
    let mut available = available - fixed - gaps(items.len(), gap);
    let mut result = Vec::with_capacity(pending.len());
    while !pending.is_empty() {
        let share = available / pending.len() as f64;
        let size = |i: usize| items[i].bounds.limit(axis, share);
        let over = pending.iter().map(|&i| size(i)).sum::<f64>() > available;
        let count = pending.len();
        pending.retain(|&i| {
            let value = size(i);
            let frozen = if over { value > share } else { value < share };
            if frozen {
                available -= value;
                result.push((i, value));
                false
            } else {
                true
            }
        });
        if count == pending.len() {
            result.extend(pending.iter().map(|&i| (i, size(i))));
            break;
        }
    }
    result
}

struct Flow {
    main: usize,
    wrap: bool,
    align: f64,
    justify: f64,
}

impl Flow {
    fn layout<E>(
        &self,
        frame: &mut Frame,
        items: &mut [Item],
        measure: &mut Measure<'_, E>,
    ) -> Result<(), E> {
        let main = self.main;
        let cross = 1 - main;
        let [gap, cross_gap] = frame.gap;
        if !self.wrap && !frame.hug[cross] {
            for (index, item) in items.iter_mut().enumerate() {
                if item.fill[cross] {
                    item.resize(
                        index,
                        cross,
                        frame.size[cross] - frame.padding[cross],
                        measure,
                    )?;
                }
            }
        }
        if frame.hug[main] {
            let natural = items.iter().map(|item| item.size[main]).sum::<f64>()
                + gaps(items.len(), gap)
                + frame.padding[main];
            frame.size[main] = frame.bounds.limit(main, natural);
        }
        let available = (frame.size[main] - frame.padding[main]).max(0.);
        // A fill item wraps at its minimum, independent of any previous allocation.
        let mut lines = Vec::new();
        let mut start = 0;
        while start < items.len() {
            let mut end = start;
            let mut used = 0.;
            for item in &items[start..] {
                let basis = if item.fill[main] && !frame.hug[main] {
                    item.bounds.min[main]
                } else {
                    item.size[main]
                };
                if end > start {
                    if self.wrap && used + gap + basis > available + 1e-9 {
                        break;
                    }
                    used += gap;
                }
                used += basis;
                end += 1;
            }
            let line = &mut items[start..end];
            if !frame.hug[main] {
                for (index, size) in distribute(line, main, available, gap) {
                    line[index].resize(start + index, main, size, measure)?;
                }
            }
            let height = line.iter().map(|item| item.size[cross]).fold(0., f64::max);
            lines.push((start..end, height));
            start = end;
        }
        let natural = lines.iter().map(|(_, h)| h).sum::<f64>()
            + gaps(lines.len(), cross_gap)
            + frame.padding[cross];
        if frame.hug[cross] {
            frame.size[cross] = frame.bounds.limit(cross, natural);
        }
        let mut top = frame.start[cross];
        if self.wrap {
            top += self.align * (frame.size[cross] - natural);
        }
        for (range, mut height) in lines {
            if !self.wrap {
                height = frame.size[cross] - frame.padding[cross];
            } else if !frame.hug[cross] {
                for i in range.clone() {
                    if items[i].fill[cross] {
                        items[i].resize(i, cross, height, measure)?;
                    }
                }
            }
            let line = &mut items[range];
            let remaining = (available
                - gaps(line.len(), gap)
                - line.iter().map(|item| item.size[main]).sum::<f64>())
            .max(0.);
            // Negative justify denotes space-between. Other alignments are fractions.
            let mut cursor = frame.start[main] + self.justify.max(0.) * remaining;
            let spacing = if self.justify < 0. && line.len() > 1 {
                gap + remaining / (line.len() - 1) as f64
            } else {
                gap
            };
            for item in line {
                item.position[main] = cursor;
                item.position[cross] = top + self.align * (height - item.size[cross]);
                cursor += item.size[main] + spacing;
            }
            top += height + cross_gap;
        }
        Ok(())
    }
}

/// Batch free and absolutely positioned children when their owner changes size.
pub fn constrain(input: &mut [f64]) -> Result<(), SceneError> {
    let Some((&mut [w, h, new_w, new_h], rows)) = input.split_first_chunk_mut::<4>() else {
        return Err(InvalidScene);
    };
    let (children, extra) = rows.as_chunks_mut::<6>();
    if !extra.is_empty() || w <= 0. || h <= 0. {
        return Err(InvalidScene);
    }
    for child in children {
        for axis in 0..2 {
            let old = [w, h][axis];
            let new = [new_w, new_h][axis];
            let delta = new - old;
            match child[axis + 4] {
                0. => (),
                1. => child[axis] += delta / 2.,
                2. => child[axis] += delta,
                3. => child[axis + 2] = (child[axis + 2] + delta).max(0.001),
                4. => {
                    child[axis] = child[axis] * new / old;
                    child[axis + 2] = (child[axis + 2] * new / old).max(0.001);
                }
                _ => return Err(InvalidScene),
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;

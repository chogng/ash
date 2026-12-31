use super::Frame;
use super::InvalidScene;
use super::Item;
use super::Measure;
use super::SceneError;
use super::gaps;

struct Cell {
    start: [usize; 2],
    span: [usize; 2],
}

struct Grid<'a> {
    tracks: [&'a [f64]; 2],
    rows: usize,
    cells: Vec<Cell>,
}

// Columns, rows, auto rows, manual positioning, signed track sizes, then
// one-based column/row (zero means automatic) and spans per visible child.
fn place(input: &[f64]) -> Result<Grid<'_>, SceneError> {
    let Some((&[width, height, auto, manual], values)) = input.split_first_chunk::<4>() else {
        return Err(InvalidScene);
    };
    let columns = width as usize;
    let rows = height as usize;
    if !(1..=1000).contains(&columns)
        || !(1..=1000).contains(&rows)
        || values.len() < columns + rows
    {
        return Err(InvalidScene);
    }
    let (x, values) = values.split_at(columns);
    let (y, values) = values.split_at(rows);
    let (items, extra) = values.as_chunks::<4>();
    if !extra.is_empty() {
        return Err(InvalidScene);
    }
    let mut cells = Vec::with_capacity(items.len());
    let mut cursor = 0;
    // Store horizontal runs so a wide span doesn't need one entry per column.
    let mut occupied: Vec<Vec<(usize, usize)>> = Vec::new();
    for &[x, y, w, h] in items {
        if !(0.0..=1000.).contains(&x)
            || !(0.0..=1000.).contains(&y)
            || !(1.0..=1000.).contains(&w)
            || !(1.0..=1000.).contains(&h)
        {
            return Err(InvalidScene);
        }
        let w = columns.min(w as usize);
        let h = h as usize;
        let manual = manual != 0. && (x != 0. || y != 0.);
        let mut cell = if manual {
            (y as usize).saturating_sub(1) * columns
                + (x as usize).saturating_sub(1).min(columns - w)
        } else {
            cursor
        };
        let (col, row) = loop {
            let col = cell % columns;
            let row = cell / columns;
            if col + w > columns {
                cell += columns - col;
                continue;
            }
            if occupied.len() < row + h {
                occupied.resize_with(row + h, Vec::new);
            }
            if let Some(&(_, end)) = occupied[row..row + h]
                .iter()
                .flatten()
                .find(|&&(start, end)| col < end && col + w > start)
            {
                cell += end - col;
            } else {
                break (col, row);
            }
        };
        for runs in &mut occupied[row..row + h] {
            runs.push((col, col + w));
        }
        if !manual {
            cursor = cell + w;
        }
        cells.push(Cell {
            start: [col, row],
            span: [w, h],
        });
    }
    let rows = if auto != 0. {
        occupied.len()
    } else {
        rows.max(occupied.len())
    };
    Ok(Grid {
        tracks: [x, y],
        rows,
        cells,
    })
}

/// Inspector and export use the measured layout's placement without measuring text.
pub fn grid_cells(input: &[f64]) -> Result<Vec<u32>, SceneError> {
    let grid = place(input)?;
    let mut result = Vec::with_capacity(1 + grid.cells.len() * 4);
    result.push(grid.rows as u32);
    for cell in grid.cells {
        result.extend(cell.start.map(|n| n as u32));
        result.extend(cell.span.map(|n| n as u32));
    }
    Ok(result)
}

fn span_size(sizes: &[f64], gap: f64, cell: &Cell, axis: usize) -> f64 {
    let start = cell.start[axis];
    let span = cell.span[axis];
    sizes[start..start + span].iter().sum::<f64>() + gaps(span, gap)
}

impl Grid<'_> {
    // Positive sizes are fixed, zero hugs content, negative sizes are fill weights.
    // Single-track contributions establish minima before longer spans share excess.
    fn sizes(&self, axis: usize, frame: &mut Frame, items: &[Item]) -> Vec<f64> {
        let gap = frame.gap[axis];
        let count = if axis == 0 {
            self.tracks[0].len()
        } else {
            self.rows
        };
        let track = |i: usize| self.tracks[axis].get(i).copied().unwrap_or(-1.);
        let mut sizes: Vec<_> = (0..count).map(|i| track(i).max(0.)).collect();
        // The file format caps spans at 1,000. Bucketing by span preserves
        // paint order for ties without sorting the entire child list.
        let mut buckets = Vec::new();
        for (item, cell) in items.iter().zip(&self.cells) {
            let span = cell.span[axis];
            if buckets.len() < span {
                buckets.resize_with(span, Vec::new);
            }
            buckets[span - 1].push((item, cell));
        }
        for (item, cell) in buckets.into_iter().flatten() {
            let start = cell.start[axis];
            let span = cell.span[axis];
            let extra =
                item.size[axis] - gaps(span, gap) - sizes[start..start + span].iter().sum::<f64>();
            if extra > 0. {
                let flexible = (start..start + span).filter(|&i| track(i) <= 0.);
                let n = flexible.clone().count();
                for index in flexible {
                    sizes[index] += extra / n as f64;
                }
            }
        }
        let mut weights = 0.;
        let mut fixed = 0.;
        let mut fraction: f64 = 0.;
        for (i, &size) in sizes.iter().enumerate() {
            if track(i) < 0. {
                weights -= track(i);
                fraction = fraction.max(size / -track(i));
            } else {
                fixed += size;
            }
        }
        if frame.hug[axis] {
            let natural = sizes
                .iter()
                .enumerate()
                .map(|(i, &size)| {
                    if track(i) < 0. {
                        -track(i) * fraction
                    } else {
                        size
                    }
                })
                .sum::<f64>();
            frame.size[axis] = frame
                .bounds
                .limit(axis, natural + gaps(count, gap) + frame.padding[axis]);
        }
        if weights > 0. {
            let fraction = (frame.size[axis] - frame.padding[axis] - gaps(count, gap) - fixed)
                .max(0.)
                / weights;
            for (i, size) in sizes.iter_mut().enumerate() {
                if track(i) < 0. {
                    *size = -track(i) * fraction;
                }
            }
        }
        sizes
    }
}

pub(super) fn layout<E: From<SceneError>>(
    input: &[f64],
    frame: &mut Frame,
    items: &mut [Item],
    measure: &mut Measure<'_, E>,
) -> Result<(), E> {
    let grid = place(input)?;
    if grid.cells.len() != items.len() {
        return Err(InvalidScene.into());
    }
    // Definite dimensions first. Reflow at the allocated size can change the
    // intrinsic size of the opposite axis (wrapped frames and auto-sized text).
    let first = usize::from(frame.hug[0] && !frame.hug[1]);
    let mut tracks = [Vec::new(), Vec::new()];
    for axis in [first, 1 - first] {
        tracks[axis] = grid.sizes(axis, frame, items);
        for (i, item) in items.iter_mut().enumerate() {
            if item.fill[axis] {
                item.resize(
                    i,
                    axis,
                    span_size(&tracks[axis], frame.gap[axis], &grid.cells[i], axis),
                    measure,
                )?;
            }
        }
    }
    for (axis, sizes) in tracks.iter().enumerate() {
        let gap = frame.gap[axis];
        let mut total = 0.;
        let offsets: Vec<_> = sizes
            .iter()
            .map(|size| {
                let offset = total;
                total += size;
                offset
            })
            .collect();
        for (cell, item) in grid.cells.iter().zip(items.iter_mut()) {
            let start = cell.start[axis];
            item.position[axis] = frame.start[axis]
                + offsets[start]
                + start as f64 * gap
                + item.align[axis] * (span_size(sizes, gap, cell, axis) - item.size[axis]);
        }
    }
    Ok(())
}

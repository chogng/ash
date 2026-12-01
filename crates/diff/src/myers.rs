use std::collections::HashSet;
use std::hash::Hash;

use crate::{DiffCancellation, DiffError, DiffLimits};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Edit {
    Equal { old: usize, new: usize },
    Delete { old: usize },
    Insert { new: usize },
}

pub(crate) fn edits<T: Eq + Hash>(
    old: &[T],
    new: &[T],
    limits: DiffLimits,
    cancellation: &dyn DiffCancellation,
) -> Result<Vec<Edit>, DiffError> {
    let mut trace = Vec::new();
    let distance = search(old, new, limits, cancellation, |layer| {
        trace.push(layer.to_vec())
    })?;
    if distance == old.len() + new.len() {
        // With no equal tokens the existing Myers tie-break deletes first.
        let mut edits = Vec::with_capacity(distance);
        for index in 0..distance {
            if index > 0 && index & 1023 == 0 && cancellation.is_cancelled() {
                return Err(DiffError::Cancelled);
            }
            edits.push(if index < old.len() {
                Edit::Delete { old: index }
            } else {
                Edit::Insert {
                    new: index - old.len(),
                }
            });
        }
        return Ok(edits);
    }
    Ok(reconstruct(old.len(), new.len(), distance, &trace))
}

pub(crate) fn distance<T: Eq + Hash>(
    old: &[T],
    new: &[T],
    limits: DiffLimits,
    cancellation: &dyn DiffCancellation,
) -> Result<usize, DiffError> {
    search(old, new, limits, cancellation, |_| {})
}

// Both consumers admit the same edit distances and trace budgets. Only callers
// that need the actual row alignment retain the layers used for backtracking.
fn search<T: Eq + Hash>(
    old: &[T],
    new: &[T],
    limits: DiffLimits,
    cancellation: &dyn DiffCancellation,
    mut save_layer: impl FnMut(&[isize]),
) -> Result<usize, DiffError> {
    if cancellation.is_cancelled() {
        return Err(DiffError::Cancelled);
    }
    if old.is_empty() || new.is_empty() {
        let distance = old.len().max(new.len());
        return if distance <= limits.max_edit_distance() {
            Ok(distance)
        } else {
            Err(DiffError::EditDistanceLimit {
                limit: limits.max_edit_distance(),
            })
        };
    }

    let n = old.len() as isize;
    let m = new.len() as isize;
    let max = old.len().saturating_add(new.len());
    let frontier_len = max
        .checked_mul(2)
        .and_then(|value| value.checked_add(1))
        .ok_or(DiffError::TraceLimit {
            limit: limits.max_trace_cells(),
        })?;
    if frontier_len > limits.max_trace_cells() {
        return Err(DiffError::TraceLimit {
            limit: limits.max_trace_cells(),
        });
    }
    // Depth d needs (d+1)² trace cells under the shared budget. Reserve
    // diagonals only up to an admissible depth, even for very long inputs.
    let trace_depth = limits.max_trace_cells().isqrt() - 1;
    let max_depth = max.min(limits.max_edit_distance()).min(trace_depth);
    let offset = (max_depth.max(1)) as isize;
    let mut frontier = vec![0isize; 2 * offset as usize + 1];
    // Probe for a wholesale replacement once the search has already visited
    // O(N+M) diagonals without finding a match. Sparse edits avoid hashing.
    let probe_depth = max.isqrt().max(32);
    let mut matched = false;
    for depth in 0..=max_depth {
        if cancellation.is_cancelled() {
            return Err(DiffError::Cancelled);
        }

        if depth == probe_depth && !matched && disjoint(old, new, cancellation)? {
            if max <= max_depth {
                return Ok(max);
            }
            break;
        }
        let depth = depth as isize;
        for diagonal in (-depth..=depth).step_by(2) {
            if diagonal & 255 == 0 && cancellation.is_cancelled() {
                return Err(DiffError::Cancelled);
            }
            let index = (offset + diagonal) as usize;
            let mut x = if diagonal == -depth
                || (diagonal != depth && frontier[index - 1] < frontier[index + 1])
            {
                frontier[index + 1]
            } else {
                frontier[index - 1] + 1
            };
            let mut y = x - diagonal;
            let mut snake_steps = 0usize;
            while x < n && y < m && old[x as usize] == new[y as usize] {
                x += 1;
                y += 1;
                snake_steps += 1;
                if snake_steps & 1023 == 0 && cancellation.is_cancelled() {
                    return Err(DiffError::Cancelled);
                }
            }
            matched |= snake_steps != 0;
            frontier[index] = x;
            if x >= n && y >= m {
                return Ok(depth as usize);
            }
        }
        save_layer(&frontier[(offset - depth) as usize..=(offset + depth) as usize]);
    }
    // At the first disallowed depth the distance check precedes the trace check.
    if limits.max_edit_distance() <= trace_depth {
        Err(DiffError::EditDistanceLimit {
            limit: limits.max_edit_distance(),
        })
    } else {
        Err(DiffError::TraceLimit {
            limit: limits.max_trace_cells(),
        })
    }
}

fn disjoint<T: Eq + Hash>(
    a: &[T],
    b: &[T],
    cancellation: &dyn DiffCancellation,
) -> Result<bool, DiffError> {
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    let mut seen = HashSet::with_capacity(short.len());
    for (index, item) in short.iter().enumerate() {
        if index & 255 == 0 && cancellation.is_cancelled() {
            return Err(DiffError::Cancelled);
        }
        seen.insert(item);
    }
    for (index, item) in long.iter().enumerate() {
        if index & 255 == 0 && cancellation.is_cancelled() {
            return Err(DiffError::Cancelled);
        }
        if seen.contains(item) {
            return Ok(false);
        }
    }
    Ok(true)
}

fn reconstruct(
    old_len: usize,
    new_len: usize,
    final_depth: usize,
    trace: &[Vec<isize>],
) -> Vec<Edit> {
    let mut result = Vec::with_capacity(old_len.max(new_len));
    let mut x = old_len as isize;
    let mut y = new_len as isize;
    for depth in (1..=final_depth).rev() {
        let diagonal = x - y;
        let previous = &trace[depth - 1];
        let offset = depth as isize - 1;
        let previous_diagonal = if diagonal == -(depth as isize)
            || (diagonal != depth as isize
                && previous[(offset + diagonal - 1) as usize]
                    < previous[(offset + diagonal + 1) as usize])
        {
            diagonal + 1
        } else {
            diagonal - 1
        };
        let previous_x = previous[(offset + previous_diagonal) as usize];
        let previous_y = previous_x - previous_diagonal;
        while x > previous_x && y > previous_y {
            x -= 1;
            y -= 1;
            result.push(Edit::Equal {
                old: x as usize,
                new: y as usize,
            });
        }
        if x == previous_x {
            debug_assert!(y > 0);
            y -= 1;
            result.push(Edit::Insert { new: y as usize });
        } else {
            debug_assert!(x > 0);
            x -= 1;
            result.push(Edit::Delete { old: x as usize });
        }
        x = previous_x;
        y = previous_y;
    }
    while x > 0 && y > 0 {
        x -= 1;
        y -= 1;
        result.push(Edit::Equal {
            old: x as usize,
            new: y as usize,
        });
    }
    while x > 0 {
        x -= 1;
        result.push(Edit::Delete { old: x as usize });
    }
    while y > 0 {
        y -= 1;
        result.push(Edit::Insert { new: y as usize });
    }
    result.reverse();
    result
}

#[cfg(test)]
#[path = "myers_tests.rs"]
mod tests;

//! Sparse editor line changes. The editor keeps the text and performs language-aware
//! character alignment. Avoid constructing owned rows, inline ranges and a Myers trace.

use crate::DiffLimits;
use std::collections::HashMap;

/// Zero-based, half-open source intervals, in original then modified order.
pub type LineSpan = [u32; 4];

/// Match LF snapshots, retaining the editor's final empty line. None requests the
/// caller's interruptible fallback rather than publishing an approximate alignment.
pub fn editor_line_spans(before: &str, after: &str, trim: bool) -> Option<Vec<LineSpan>> {
    let limits = DiffLimits::default();
    let index = |text: &str| {
        if text.len() > limits.max_input_bytes_per_side() {
            return None;
        }
        let count = memchr::memchr_iter(b'\n', text.as_bytes()).count() + 1;
        (count <= limits.max_lines_per_side()).then_some(count)
    };
    let n = index(before)?;
    let m = index(after)?;
    let mut ids = HashMap::with_capacity(n);
    // Zero denotes a modified line that cannot match anything on the left.
    let mut left = Vec::with_capacity(n);
    let mut right = Vec::with_capacity(m);
    for line in before.split('\n') {
        let next = ids.len() as u32 + 1;
        left.push(*ids.entry(key(line, trim)).or_insert(next));
    }
    let mut shared = vec![false; ids.len() + 1];
    for line in after.split('\n') {
        let id = ids.get(key(line, trim)).copied().unwrap_or(0);
        if id != 0 {
            shared[id as usize] = true;
        }
        right.push(id);
    }
    drop(ids);
    // If removing lines absent on the opposite side leaves identical sequences,
    // every remaining occurrence must match in order, even with duplicate lines.
    // This is linear for independent edits and whole-file replacements.
    if let Some(spans) = ordered(&left, &right, &shared) {
        return Some(spans);
    }
    bisect(&left, &right)
}

fn key(line: &str, trim: bool) -> &str {
    if !trim {
        return line;
    }
    // ECMAScript trim includes BOM and excludes NEXT LINE.
    line.trim_matches(|c: char| c == '\u{feff}' || c != '\u{85}' && c.is_whitespace())
}

fn ordered(left: &[u32], right: &[u32], shared: &[bool]) -> Option<Vec<LineSpan>> {
    let mut spans = Vec::new();
    let (mut a, mut b) = (0, 0);
    loop {
        let (start_a, start_b) = (a, b);
        while a < left.len() && !shared[left[a] as usize] {
            a += 1;
        }
        while b < right.len() && right[b] == 0 {
            b += 1;
        }
        if start_a != a || start_b != b {
            spans.push([start_a as u32, a as u32, start_b as u32, b as u32]);
        }
        if left.get(a) != right.get(b) {
            return None;
        }
        if a == left.len() {
            return Some(spans);
        }
        a += 1;
        b += 1;
    }
}

// Repeated lines and reordering require the same bidirectional Myers tie-break
// as the editor. Bound each synchronous Wasm call, including disjoint subranges.
fn bisect(left: &[u32], right: &[u32]) -> Option<Vec<LineSpan>> {
    let mut budget = 2_000_000usize;
    let mut pending = vec![[0, left.len(), 0, right.len()]];
    let mut spans: Vec<LineSpan> = Vec::new();
    let mut frontiers = Vec::new();
    while let Some([mut a, mut x, mut b, mut y]) = pending.pop() {
        while a < x && b < y && left[a] == right[b] {
            a += 1;
            b += 1;
        }
        while a < x && b < y && left[x - 1] == right[y - 1] {
            x -= 1;
            y -= 1;
        }
        if a == x && b == y {
            continue;
        }
        if a < x && b < y {
            let l = &left[a..x];
            let r = &right[b..y];
            let split = if l.len() == 1 {
                r.iter().position(|id| *id == l[0]).map(|i| (0, i))
            } else if r.len() == 1 {
                l.iter().position(|id| *id == r[0]).map(|i| (i, 0))
            } else {
                Some(partition(l, r, &mut frontiers, &mut budget)?)
            };
            if let Some((i, j)) = split {
                if (i == 0 && j == 0) || (i == l.len() && j == r.len()) {
                    return None;
                }
                pending.push([a + i, x, b + j, y]);
                pending.push([a, a + i, b, b + j]);
                continue;
            }
        }
        if let Some(last) = spans.last_mut()
            && last[1] == a as u32
            && last[3] == b as u32
        {
            last[1] = x as u32;
            last[3] = y as u32;
        } else {
            spans.push([a as u32, x as u32, b as u32, y as u32]);
        }
    }
    Some(spans)
}

fn partition(
    left: &[u32],
    right: &[u32],
    scratch: &mut Vec<i32>,
    budget: &mut usize,
) -> Option<(usize, usize)> {
    let n = left.len() as i32;
    let m = right.len() as i32;
    let delta = n - m;
    let limit = (n + m + 1) / 2;
    let offset = limit + 1;
    let width = (2 * offset + 1) as usize;
    *budget = budget.checked_sub(width)?;
    scratch.resize(2 * width, -1);
    scratch.fill(-1);
    let (forward, backward) = scratch.split_at_mut(width);
    forward[offset as usize + 1] = 0;
    backward[offset as usize + 1] = 0;
    for depth in 0..=limit {
        *budget = budget.checked_sub(2 * (depth as usize + 1))?;
        for reverse in [false, true] {
            let (current, other) = if reverse {
                (&mut *backward, &*forward)
            } else {
                (&mut *forward, &*backward)
            };
            for k in (-depth..=depth).step_by(2) {
                let i = (offset + k) as usize;
                let mut x = if k == -depth || (k != depth && current[i - 1] < current[i + 1]) {
                    current[i + 1]
                } else {
                    current[i - 1] + 1
                };
                let mut y = x - k;
                while x < n && y < m {
                    let l = if reverse { n - 1 - x } else { x };
                    let r = if reverse { m - 1 - y } else { y };
                    if left[l as usize] != right[r as usize] {
                        break;
                    }
                    *budget = budget.checked_sub(1)?;
                    x += 1;
                    y += 1;
                }
                current[i] = x;
                let cross = delta - k;
                if reverse == (delta % 2 == 0) && cross.abs() <= depth - i32::from(!reverse) {
                    let previous = other[(offset + cross) as usize];
                    if previous >= 0 && x + previous >= n {
                        let (i, j) = if reverse {
                            (previous, previous - cross)
                        } else {
                            (x, y)
                        };
                        return Some((i as usize, j as usize));
                    }
                }
            }
        }
    }
    None
}

/// The only Wasm payload is four integers per changed span. An absent result
/// means the host should continue with the cancellable TypeScript matcher.
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
#[wasm_bindgen::prelude::wasm_bindgen(js_name = editorLineSpans)]
pub fn wasm_editor_line_spans(before: &str, after: &str, trim: bool) -> Option<Vec<u32>> {
    editor_line_spans(before, after, trim).map(Vec::into_flattened)
}

#[cfg(test)]
#[path = "editor_tests.rs"]
mod tests;

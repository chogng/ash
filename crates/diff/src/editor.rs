//! Sparse editor line changes. The editor keeps the text and performs language-aware
//! character alignment. Avoid constructing owned rows, inline ranges and a Myers trace.

use crate::DiffLimits;
use std::collections::HashMap;

/// Zero-based, half-open source intervals, in original then modified order.
pub type LineSpan = [u32; 4];

fn check_input_bytes(before: &str, after: &str) -> Option<()> {
    (before.len().max(after.len()) <= DiffLimits::default().max_input_bytes_per_side())
        .then_some(())
}

fn line_count(text: &str) -> Option<usize> {
    let limits = DiffLimits::default();
    if text.len() > limits.max_input_bytes_per_side() {
        return None;
    }
    let count = memchr::memchr_iter(b'\n', text.as_bytes()).count() + 1;
    (count <= limits.max_lines_per_side()).then_some(count)
}

fn line_at(text: &str, offset: usize) -> Option<&str> {
    let rest = text.get(offset..)?;
    let end = memchr::memchr(b'\n', rest.as_bytes()).unwrap_or(rest.len());
    Some(&rest[..end])
}

const EDGE_BLOCK: usize = 256;

/// Skip only whole lines from equal byte blocks. A block can end in the
/// middle of a UTF-8 code point, so only slice strings at a verified LF.
fn common_lines(before: &str, after: &str) -> (usize, u32) {
    let length = before
        .as_bytes()
        .chunks_exact(EDGE_BLOCK)
        .zip(after.as_bytes().chunks_exact(EDGE_BLOCK))
        .take_while(|(a, b)| a == b)
        .count()
        * EDGE_BLOCK;
    let bytes = &before.as_bytes()[..length];
    let Some(end) = memchr::memrchr(b'\n', bytes) else {
        return (0, 0);
    };
    (end + 1, memchr::memchr_iter(b'\n', bytes).count() as u32)
}

/// Keep a whole row on each side of the unmatched window. A shared suffix
/// starts at the separator before the first omitted row, even at EOF.
fn common_suffix(before: &str, after: &str) -> usize {
    let length = before
        .as_bytes()
        .rchunks_exact(EDGE_BLOCK)
        .zip(after.as_bytes().rchunks_exact(EDGE_BLOCK))
        .take_while(|(a, b)| a == b)
        .count()
        * EDGE_BLOCK;
    let tail = &before.as_bytes()[before.len() - length..];
    memchr::memchr(b'\n', tail).map_or(0, |start| length - start)
}

/// Compute the general alignment for a Git preview without indexing equal
/// edges. The editor Worker has already removed these before calling Wasm.
///
/// The matcher prefers its longest equal prefix before consuming any suffix.
/// Finish the prefix under the selected policy, then omit only exact whole
/// lines from the tail. Both slices retain at least one row, possibly empty.
pub fn preview_line_spans(before: &str, after: &str, trim: bool) -> Option<Vec<LineSpan>> {
    check_input_bytes(before, after)?;
    let (start, mut prefix) = common_lines(before, after);
    let (mut left, mut right) = (&before[start..], &after[start..]);
    while let (Some((a, rest_a)), Some((b, rest_b))) =
        (left.split_once('\n'), right.split_once('\n'))
    {
        if key(a, trim) != key(b, trim) {
            break;
        }
        left = rest_a;
        right = rest_b;
        prefix += 1;
        if prefix as usize >= DiffLimits::default().max_lines_per_side() {
            return None;
        }
    }
    let suffix = common_suffix(left, right);
    // With no shared block, let the full matcher validate the inputs once.
    if start == 0 && suffix == 0 {
        return editor_line_spans(before, after, trim);
    }
    // Enforce the limits on the original documents, including omitted rows.
    line_count(before)?;
    line_count(after)?;
    let mut spans = editor_line_spans(
        &left[..left.len() - suffix],
        &right[..right.len() - suffix],
        trim,
    )?;
    for span in &mut spans {
        for line in span {
            *line += prefix;
        }
    }
    Some(spans)
}

/// A bounded exact alignment and whether trimming preserves it. Native previews
/// need both answers. Fall back to the general matcher if either is uncertain.
pub fn sparse_editor_line_spans(before: &str, after: &str) -> Option<(Vec<LineSpan>, bool)> {
    check_input_bytes(before, after)?;
    const LIMIT: usize = 64;
    let mut removed = Vec::new();
    let mut added = Vec::new();
    let mut spans = Vec::new();
    let (mut i, mut j) = (0u32, 0u32);
    let (mut before_byte, mut after_byte) = (0, 0);
    // A cursor at len() still represents a final empty line. Counting rows
    // as we go avoids a separate scan before a possible general alignment.
    while before_byte <= before.len() || after_byte <= after.len() {
        if before_byte <= before.len() && after_byte <= after.len() {
            let (bytes, lines) = common_lines(&before[before_byte..], &after[after_byte..]);
            before_byte += bytes;
            after_byte += bytes;
            i += lines;
            j += lines;
        }
        let mut a = line_at(before, before_byte);
        let mut b = line_at(after, after_byte);
        while let Some(line) = a
            && Some(line) == b
        {
            before_byte += line.len() + 1;
            after_byte += line.len() + 1;
            i += 1;
            j += 1;
            a = line_at(before, before_byte);
            b = line_at(after, after_byte);
        }
        if a == b {
            break;
        }
        let start = [i, j];
        // A one-line lookahead proposes a candidate. Only publish it after
        // proving that all matched pairs are forced under both policies.
        while a != b {
            let next_a = a.and_then(|line| line_at(before, before_byte + line.len() + 1));
            let next_b = b.and_then(|line| line_at(after, after_byte + line.len() + 1));
            // Repeated rows on a boundary make greedy lookahead ambiguous.
            if next_a.is_some() && next_a == next_b && (a == next_a || b == next_b) {
                return None;
            }
            let delete = b.is_none() || next_a == b;
            let insert = a.is_none() || next_b == a;
            if delete && insert {
                return None;
            }
            let left_start = before_byte;
            if !insert {
                let line = a?;
                removed.push((after_byte, key(line, true)));
                before_byte += line.len() + 1;
                i += 1;
                a = next_a;
            }
            if !delete {
                let line = b?;
                added.push((left_start, key(line, true)));
                after_byte += line.len() + 1;
                j += 1;
                b = next_b;
            }
            if added.len() > LIMIT || removed.len() > LIMIT {
                return None;
            }
        }
        spans.push([start[0], i, start[1], j]);
    }

    if i.max(j) as usize > DiffLimits::default().max_lines_per_side() {
        return None;
    }
    // A single replacement is pinned by the matcher's greedy edges.
    if let ([(_, a)], [(_, b)]) = (removed.as_slice(), added.as_slice())
        && spans.len() == 1
    {
        return Some((spans, a != b));
    }

    // Each dirty line points to the opposite byte cursor, so validation
    // never rescans the intervening file. In any equally good or better
    // alignment, the cursor can shift by at most the total skipped rows.
    // Exclude even trimmed matches in that band to force all context pairs.
    let mut budget = 1024 * 1024usize;
    let radius = removed.len() + added.len();
    let mut isolated = |dirty: &[(usize, &str)], other: &str| {
        for &(offset, value) in dirty {
            let (head, tail) = other.split_at(offset.min(other.len()));
            let previous = head.rsplit_terminator('\n').take(radius);
            let following = tail.split('\n').take(radius + 1);
            for line in previous.chain(following) {
                budget = budget.checked_sub(line.len() + 1)?;
                if value == key(line, true) {
                    return None;
                }
            }
        }
        Some(())
    };
    isolated(&removed, after)?;
    isolated(&added, before)?;
    Some((spans, true))
}

/// Match LF snapshots, retaining the editor's final empty line. None requests the
/// caller's interruptible fallback rather than publishing an approximate alignment.
pub fn editor_line_spans(before: &str, after: &str, trim: bool) -> Option<Vec<LineSpan>> {
    let n = line_count(before)?;
    let m = line_count(after)?;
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

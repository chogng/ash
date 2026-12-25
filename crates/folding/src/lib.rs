//! Document-local folding index. Physical rows are zero-based and inclusive.
//! The host classifies marker regexes and indentation, never transfers source text.
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
use wasm_bindgen::prelude::*;

const BLANK: u32 = u32::MAX;
const OPEN: u32 = 1 << 30;
const CLOSE: u32 = 1 << 31;
const INDENT: u32 = OPEN - 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Span {
    start: u32,
    end: u32,
}

impl Span {
    fn shift(self, delta: i64) -> Self {
        Self {
            start: (i64::from(self.start) + delta) as u32,
            end: (i64::from(self.end) + delta) as u32,
        }
    }
}

// Each pending header ends at the next line of equal or smaller indentation.
// A matched marker shields the surrounding headers from its interior.
fn scan(lines: &[u32], base: u32, off_side: bool) -> Vec<Span> {
    let mut pairs = Vec::new();
    let mut starts = Vec::new();
    for (i, &line) in lines.iter().enumerate() {
        if line == BLANK {
            continue;
        }
        match line & !INDENT {
            OPEN => starts.push(i),
            CLOSE => {
                if let Some(start) = starts.pop() {
                    pairs.push((start, i));
                }
            }
            _ => {}
        }
    }
    pairs.sort_unstable_by_key(|pair| pair.0);
    let mut markers = pairs.into_iter().peekable();
    let mut ranges: Vec<Span> = Vec::new();
    let mut active: Vec<(u32, usize)> = Vec::new();
    let mut scopes = Vec::new();
    let mut floor = 0;
    let mut last = 0;
    let mut pending: Option<u32> = None;
    for (i, &line) in lines
        .iter()
        .enumerate()
        .chain(std::iter::once((lines.len(), &0)))
    {
        if line == BLANK {
            continue;
        }
        let indent = line & INDENT;
        let closing = line & CLOSE != 0;
        while active.len() > floor
            && (closing || active.last().is_some_and(|&(level, _)| level >= indent))
        {
            let (_, index) = active.pop().unwrap();
            let end = if off_side { last } else { i.saturating_sub(1) };
            ranges[index] = Span {
                start: ranges[index].start,
                end: base + end as u32,
            };
        }
        if let Some(level) = pending.take().filter(|&level| !closing && level < indent) {
            active.push((level, ranges.len()));
            let start = base + last as u32;
            ranges.push(Span { start, end: start });
        }
        last = i;
        if closing {
            floor = scopes.pop().unwrap_or(0);
            continue;
        }
        let start = base + i as u32;
        if let Some((_, end)) = markers.next_if(|pair| pair.0 == i) {
            scopes.push(floor);
            floor = active.len();
            ranges.push(Span {
                start,
                end: base + end as u32,
            });
        } else if i < lines.len() {
            pending = Some(indent);
        }
    }
    ranges.retain(|span| span.end > span.start);
    ranges
}

#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), wasm_bindgen)]
#[derive(Default)]
pub struct FoldingIndex {
    lines: Vec<u32>,
    ranges: Vec<Span>,
    limited: Option<Vec<Span>>,
    limit: usize,
    off_side: bool,
    markers: Vec<(usize, bool)>,
    outer: Vec<Span>,
    #[cfg(test)]
    scanned: usize,
}

// The oldest still-open marker may be unmatched. Collect pairs on close,
// replacing completed children only when their parent actually closes.
fn outer_regions(markers: &[(usize, bool)]) -> Vec<Span> {
    let mut stack = Vec::new();
    let mut outer = Vec::new();
    for &(line, opening) in markers {
        if opening {
            stack.push((line, outer.len()));
        } else if let Some((start, count)) = stack.pop() {
            outer.truncate(count);
            outer.push(Span {
                start: start as u32,
                end: line as u32,
            });
        }
    }
    outer
}

fn crossing(outer: &[Span], boundary: usize) -> Option<Span> {
    let next = outer.partition_point(|span| (span.start as usize) < boundary);
    next.checked_sub(1)
        .map(|i| outer[i])
        .filter(|span| span.end as usize >= boundary)
}

impl FoldingIndex {
    // A cut must be safe both before and after the edit. A new close can
    // pair with a previously unmatched opener arbitrarily far above it.
    fn rescan_window(&mut self, at: usize, removed: usize, facts: &[u32]) -> (usize, usize) {
        let end = at + removed;
        let first = self.markers.partition_point(|&(row, _)| row < at);
        let after = self.markers.partition_point(|&(row, _)| row < end);
        let inserted: Vec<_> = facts
            .iter()
            .enumerate()
            .filter_map(|(i, &word)| match word & !INDENT {
                OPEN => Some((at + i, true)),
                CLOSE => Some((at + i, false)),
                _ => None,
            })
            .collect();
        let delta = facts.len() as i64 - removed as i64;
        let same = delta == 0 && self.markers[first..after] == inserted;
        let old = if same {
            None
        } else {
            if delta != 0 {
                for (row, _) in &mut self.markers[after..] {
                    *row = (*row as i64 + delta) as usize;
                }
            }
            self.markers.splice(first..after, inserted);
            Some(std::mem::replace(
                &mut self.outer,
                outer_regions(&self.markers),
            ))
        };
        // Inside an unchanged region, two reset lines in the same marker-free
        // run isolate a local indentation edit, even in a very large region.
        if same && first == after && !self.markers.is_empty() {
            let lo = first.checked_sub(1).map_or(0, |i| self.markers[i].0 + 1);
            let hi = self.markers.get(first).map_or(self.lines.len(), |m| m.0);
            if let (Some(left), Some(right)) = (
                self.lines[lo..at].iter().rposition(|&n| n == 0),
                self.lines[end..hi].iter().position(|&n| n == 0),
            ) {
                return (lo + left, end + right);
            }
        }
        let before = old.as_deref().unwrap_or(&self.outer);
        let reset = |&n: &u32| n == 0 || n == OPEN;
        let mut left = at;
        while left > 0 {
            left = self.lines[..left].iter().rposition(reset).unwrap_or(0);
            if let Some(span) = crossing(before, left).or_else(|| crossing(&self.outer, left)) {
                left = span.start as usize + 1;
            } else {
                break;
            }
        }
        let mut right = end;
        while right < self.lines.len() {
            right = self.lines[right..]
                .iter()
                .position(reset)
                .map_or(self.lines.len(), |i| right + i);
            if let Some(span) = crossing(before, right) {
                right = span.end as usize + 1;
            } else if let Some(span) = crossing(&self.outer, (right as i64 + delta) as usize) {
                right = (i64::from(span.end) + 1 - delta) as usize;
            } else {
                break;
            }
        }
        (left, right)
    }
}

#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), wasm_bindgen)]
impl FoldingIndex {
    #[cfg_attr(
        all(feature = "wasm", target_arch = "wasm32"),
        wasm_bindgen(constructor)
    )]
    pub fn new(limit: usize, off_side: bool) -> Self {
        Self {
            limit,
            off_side,
            ..Self::default()
        }
    }

    pub fn count(&self) -> usize {
        self.ranges.len()
    }

    /// Replace a contiguous batch in the old revision. Zero-indent lines
    /// isolate independent blocks unless a marker can span their boundaries.
    pub fn replace(&mut self, at: usize, removed: usize, facts: &[u32]) -> Vec<u32> {
        let Some(old) = at
            .checked_add(removed)
            .and_then(|end| self.lines.get(at..end))
        else {
            return vec![];
        };
        if old == facts {
            return vec![0, 0, 0];
        }
        let delta = facts.len() as i64 - removed as i64;
        let (left, right) = self.rescan_window(at, removed, facts);
        #[cfg(test)]
        {
            self.scanned = right - left - removed + facts.len();
        }
        self.lines.splice(at..at + removed, facts.iter().copied());
        let first = self.ranges.partition_point(|r| r.start < left as u32);
        let after = self.ranges.partition_point(|r| r.start < right as u32);
        let block = scan(
            &self.lines[left..(right as i64 + delta) as usize],
            left as u32,
            self.off_side,
        );
        let new_count = self.ranges.len() - (after - first) + block.len();
        // With no truncation, only the edited block needs comparing. Keep a
        // separate projection only when limiting can change distant winners.
        let patch = if self.limited.is_none() && new_count <= self.limit {
            let mut words = diff(&self.ranges[first..after], &block, delta);
            words[0] += first as u32;
            if after < self.ranges.len() {
                words[2] = delta as u32;
            }
            Some(words)
        } else {
            None
        };
        let previous = if patch.is_none() {
            self.limited.take().unwrap_or_else(|| self.ranges.clone())
        } else {
            Vec::new()
        };
        if delta != 0 {
            for span in &mut self.ranges[after..] {
                *span = span.shift(delta);
            }
        }
        self.ranges.splice(first..after, block);
        if let Some(words) = patch {
            return words;
        }
        if new_count > self.limit {
            let mut selected = self.ranges.clone();
            selected.select_nth_unstable_by_key(self.limit, |s| {
                (self.lines[s.start as usize] & INDENT, s.start)
            });
            selected.truncate(self.limit);
            selected.sort_unstable_by_key(|s| s.start);
            selected.shrink_to_fit();
            self.limited = Some(selected);
        }
        diff(
            &previous,
            self.limited.as_deref().unwrap_or(&self.ranges),
            delta,
        )
    }
}

// One splice plus a uniform row shift for the untouched suffix.
fn diff(old: &[Span], new: &[Span], delta: i64) -> Vec<u32> {
    let prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a.shift(delta) == **b)
        .count();
    let mut patch = vec![
        prefix as u32,
        (old.len() - prefix - suffix) as u32,
        if suffix == 0 { 0 } else { delta as u32 },
    ];
    for span in &new[prefix..new.len() - suffix] {
        patch.extend([span.start, span.end]);
    }
    patch
}

/// Provider order breaks ties. Discard invalid, duplicate and crossing spans.
/// The first word reports the valid count before limiting by nesting depth.
#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), wasm_bindgen)]
pub fn merge_ranges(input: &[u32], lines: u32, limit: usize) -> Vec<u32> {
    let mut spans: Vec<_> = input
        .chunks_exact(2)
        .filter(|p| p[0] < p[1] && p[1] < lines)
        .map(|p| Span {
            start: p[0],
            end: p[1],
        })
        .collect();
    spans.sort_by_key(|r| r.start);
    let mut ends = Vec::new();
    let mut valid = Vec::new();
    for span in spans {
        while ends.last().is_some_and(|&end| end < span.start) {
            ends.pop();
        }
        if ends.last().is_some_and(|&end| end < span.end)
            || valid
                .last()
                .is_some_and(|&(_, s): &(usize, Span)| s.start == span.start)
        {
            continue;
        }
        valid.push((ends.len(), span));
        ends.push(span.end);
    }
    let mut output = vec![valid.len() as u32];
    if valid.len() > limit {
        valid.select_nth_unstable_by_key(limit, |(depth, s)| (*depth, s.start));
        valid.truncate(limit);
        valid.sort_unstable_by_key(|(_, s)| s.start);
    }
    for (_, span) in valid {
        output.extend([span.start, span.end]);
    }
    output
}

#[cfg(test)]
mod tests;

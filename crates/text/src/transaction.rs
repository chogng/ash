//! Batch coordinate and slice queries for the editor transaction boundary.
use super::Store;
use super::position;
use super::select;
use super::spans;
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
use wasm_bindgen::prelude::*;

#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), wasm_bindgen)]
impl Store {
    /// Validate the furthest column of a single-line LF edit. The caller
    /// checks UTF-16 boundaries in its character pages before committing.
    pub fn checked_line_start(&self, line: u32, column: u32) -> Option<u32> {
        if line >= self.line_count() {
            return None;
        }
        let start = select(&self.root, line, &self.lines);
        let end = if line + 1 == self.line_count() {
            self.length()
        } else {
            select(&self.root, line + 1, &self.lines) - 1
        };
        (column <= end - start).then_some(start)
    }

    /// Resolve zero-based LF coordinates in bulk. Return the backing index
    /// of the preceding unit only for interior columns, so the host can
    /// preserve its UTF-16 surrogate policy without a call per character.
    pub fn resolve(&self, points: &[u32]) -> Vec<u32> {
        let mut out = Vec::with_capacity(points.len());
        let mut previous = None;
        let mut start = 0;
        let mut end = 0;
        for point in points.chunks_exact(2) {
            let (line, col) = (point[0], point[1]);
            if line >= self.line_count() {
                return Vec::new();
            }
            if previous != Some(line) {
                start = select(&self.root, line, &self.lines);
                end = if line + 1 == self.line_count() {
                    self.length()
                } else {
                    select(&self.root, line + 1, &self.lines) - 1
                };
                previous = Some(line);
            }
            if col > end - start {
                return Vec::new();
            }
            let offset = start + col;
            out.push(offset);
            if col > 0 && offset < end {
                spans(&self.root, offset - 1, offset, &mut out);
                out.pop();
            } else {
                out.push(u32::MAX)
            }
        }
        out
    }

    /// Resolve pre-edit ranges and deleted source spans in one crossing.
    /// Per range: start line/column, end line/column, span word count, pairs.
    pub fn inspect(&self, ranges: &[u32]) -> Vec<u32> {
        let mut result = Vec::with_capacity(ranges.len() / 2 * 7);
        for range in ranges.chunks_exact(2) {
            let (a, b) = (range[0], range[1]);
            if a > b || b > self.length() {
                return Vec::new();
            }
            let start = position(&self.root, a, &self.lines);
            let end = if a == b {
                start
            } else {
                position(&self.root, b, &self.lines)
            };
            result.extend([start.lines, start.tail, end.lines, end.tail, 0]);
            let index = result.len() - 1;
            spans(&self.root, a, b, &mut result);
            result[index] = (result.len() - index - 1) as u32;
        }
        result
    }

    /// One LF edit with at most one inserted line break. line_end is the
    /// relative offset after that break, or zero. A negative node count
    /// means history supplied the text, so the host must skip appending it.
    pub fn replace_one(&mut self, a: u32, b: u32, size: u32, line_end: u32, direction: u32) -> i32 {
        if self.root.is_none() || a > b || b > self.length() || line_end > size || direction > 2 {
            return 0;
        }
        let Some(next) = self.retained.checked_add(size) else {
            return 0;
        };
        if direction != 0 && self.restore_root(direction == 2, self.length() - (b - a) + size) {
            return -(self.root.as_ref().unwrap().nodes as i32);
        }
        let edit = super::Edit {
            a,
            b,
            len: size,
            source: self.retained,
        };
        let ends = (line_end != 0).then_some(self.retained + line_end);
        self.publish(&[edit], ends.as_slice(), next);
        self.root.as_ref().unwrap().nodes as i32
    }

    /// A nonzero direction selects the matching top history step. Restoring
    /// a root does not consume backing text or duplicate line end entries.
    pub fn transact(&mut self, input: &[u32], ends: &[u32], direction: u32) -> Vec<u32> {
        if input.is_empty() || !input.len().is_multiple_of(3) {
            return Vec::new();
        }
        let replay = match direction {
            0 => None,
            1 => Some(false),
            2 => Some(true),
            _ => return Vec::new(),
        };
        if !self.commit_or_restore(input, ends, replay) {
            return Vec::new();
        }
        let mut out = Vec::with_capacity(5 + input.len() / 3 * 5);
        out.extend([
            self.length(),
            self.line_count(),
            self.retained,
            self.pieces(),
            self.root.as_ref().map_or(0, |node| node.nodes),
        ]);
        let mut old = 0;
        let mut new = 0;
        for edit in input.chunks_exact(3) {
            let a = new + (edit[0] - old);
            let b = a + edit[2];
            let start = position(&self.root, a, &self.lines);
            let end = if a == b {
                start
            } else {
                position(&self.root, b, &self.lines)
            };
            out.extend([a, start.lines, start.tail, end.lines, end.tail]);
            old = edit[1];
            new = b;
        }
        out
    }
}

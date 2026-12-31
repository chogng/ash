//! Persistent UTF-16 text transactions. The host owns immutable character pages.
//! All positions, including line ends, count UTF-16 code units.
mod history;
mod transaction;
use std::rc::Rc;
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
use wasm_bindgen::prelude::*;

#[derive(Default)]
struct Lines(Vec<u32>);
impl Lines {
    fn prefix(&self, offset: u32) -> (u32, u32) {
        let i = self.0.partition_point(|&end| end <= offset);
        (i as u32, if i == 0 { 0 } else { self.0[i - 1] })
    }
    fn end(&self, n: u32) -> u32 {
        self.0[n as usize - 1]
    }
}

struct Edit {
    a: u32,
    b: u32,
    len: u32,
    source: u32,
}

#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), wasm_bindgen)]
#[derive(Default)]
pub struct Store {
    lines: Lines,
    root: Root,
    previous: Root,
    history: history::History,
    retained: u32,
    caret: Option<u32>,
    path: Vec<usize>,
    located_column: u32,
}

fn valid_ends(ends: &[u32], start: u32, end: u32) -> bool {
    ends.first().is_none_or(|&x| x > start)
        && ends.last().is_none_or(|&x| x <= end)
        && ends.windows(2).all(|w| w[0] < w[1])
}

#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), wasm_bindgen)]
impl Store {
    #[cfg_attr(
        all(feature = "wasm", target_arch = "wasm32"),
        wasm_bindgen(constructor)
    )]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn reset(&mut self, len: u32, ends: &[u32]) -> bool {
        if !valid_ends(ends, 0, len) {
            return false;
        }
        self.history.invalidate_roots();
        self.lines = Lines(ends.to_vec());
        self.root = self.piece(0, len);
        self.previous = None;
        self.retained = len;
        self.caret = None;
        true
    }

    /// Each triple is (start, exclusive end, inserted length) in the old
    /// revision. Validate the complete batch before publishing any changes.
    pub fn commit(&mut self, input: &[u32], ends: &[u32]) -> bool {
        self.commit_or_restore(input, ends, None)
    }
}

impl Store {
    fn commit_or_restore(&mut self, input: &[u32], ends: &[u32], replay: Option<bool>) -> bool {
        if self.root.is_none() || input.is_empty() || !input.len().is_multiple_of(3) {
            return false;
        }
        let mut source = self.retained;
        let mut edits = Vec::with_capacity(input.len() / 3);
        let len = sum(&self.root).len;
        for triple in input.chunks_exact(3) {
            let (a, b, size) = (triple[0], triple[1], triple[2]);
            if a > b || b > len || edits.last().is_some_and(|e: &Edit| a < e.b || a == e.a) {
                return false;
            }
            edits.push(Edit {
                a,
                b,
                len: size,
                source,
            });
            let Some(next) = source.checked_add(size) else {
                return false;
            };
            source = next;
        }
        if !valid_ends(ends, self.retained, source) {
            return false;
        }
        if let Some(redo) = replay {
            let removed: u32 = edits.iter().map(|edit| edit.b - edit.a).sum();
            if self.restore_root(redo, (len - removed) + (source - self.retained)) {
                return true;
            }
        }
        self.publish(&edits, ends, source);
        true
    }

    fn publish(&mut self, edits: &[Edit], ends: &[u32], source: u32) {
        self.lines.0.extend_from_slice(ends);
        let tail = self.caret.take();
        let next = if let [e] = edits
            && e.a == e.b
            && e.len > 0
        {
            let root = if tail == Some(e.a) {
                Some(extend_path(
                    self.root.as_ref().unwrap(),
                    &self.path,
                    e.source,
                    self.lines.range(e.source, e.len),
                ))
            } else {
                let root = self.batch(edits);
                self.path.clear();
                if find_tail(root.as_ref().unwrap(), e.a + e.len, source, &mut self.path) {
                    self.caret = Some(e.a + e.len);
                }
                root
            };
            if tail == Some(e.a) {
                self.caret = Some(e.a + e.len)
            }
            root
        } else {
            self.batch(edits)
        };
        self.retained = source;
        self.previous = std::mem::replace(&mut self.root, next);
    }
}

#[cfg_attr(all(feature = "wasm", target_arch = "wasm32"), wasm_bindgen)]
impl Store {
    /// A single insertion without line ends. Return the node count, or zero
    /// on rejection. Use the same path-copy and history logic as a batch.
    pub fn insert_inline(&mut self, at: u32, size: u32) -> u32 {
        let Some(retained) = self.retained.checked_add(size) else {
            return 0;
        };
        if size == 0 || self.root.is_none() || at > self.length() {
            return 0;
        }
        let edit = Edit {
            a: at,
            b: at,
            len: size,
            source: self.retained,
        };
        self.publish(&[edit], &[], retained);
        self.root.as_ref().map_or(0, |node| node.nodes)
    }

    pub fn pieces(&self) -> u32 {
        sum(&self.root).pieces
    }
    pub fn line_count(&self) -> u32 {
        sum(&self.root).lines + 1
    }
    pub fn length(&self) -> u32 {
        sum(&self.root).len
    }
    pub fn starts(&self, first: u32, count: u32) -> Vec<u32> {
        let count = count.min(self.line_count().saturating_sub(first)) as usize;
        let mut starts = Vec::with_capacity(count);
        if first == 0 && count > 0 {
            starts.push(0);
        }
        // A viewport usually spans only a few pieces. Locate each piece once
        // and project its consecutive source line ends into document offsets.
        while starts.len() < count {
            let line = first + starts.len() as u32;
            let (offset, piece, index) = select_piece(&self.root, line).expect("indexed line");
            let from = (piece.first_line + index - 1) as usize;
            let take = (count - starts.len()).min((piece.part.lines - index + 1) as usize);
            starts.extend(
                self.lines.0[from..from + take]
                    .iter()
                    .map(|end| offset + (end - piece.start)),
            );
        }
        starts
    }
    /// Scalar alternative to allocating a two-word array on both sides of
    /// Wasm. Read located_column immediately after this synchronous query.
    pub fn locate(&mut self, offset: u32) -> u32 {
        let p = position(&self.root, offset, &self.lines);
        self.located_column = p.tail;
        p.lines
    }
    pub fn located_column(&self) -> u32 {
        self.located_column
    }

    /// Return a backing offset for a nonempty slice within one piece.
    /// A split slice requires the full spans query.
    pub fn contiguous(&self, mut at: u32, length: u32) -> u32 {
        let Some(mut node) = self.root.as_deref() else {
            return u32::MAX;
        };
        'walk: loop {
            match &node.body {
                Body::Branch(children) => {
                    for child in children {
                        if at < child.total.len {
                            node = child;
                            continue 'walk;
                        }
                        at -= child.total.len;
                    }
                }
                Body::Leaf(pieces) => {
                    for p in pieces {
                        if at < p.part.len {
                            if length > 0 && length <= p.part.len - at {
                                return p.start + at;
                            }
                            break;
                        }
                        at -= p.part.len;
                    }
                }
            }
            return u32::MAX;
        }
    }

    pub fn position(&self, offset: u32) -> Vec<u32> {
        let p = position(&self.root, offset, &self.lines);
        vec![p.lines, p.tail]
    }
    pub fn spans(&self, a: u32, b: u32) -> Vec<u32> {
        let mut out = if a == 0 && b == self.length() {
            Vec::with_capacity(self.pieces() as usize * 2)
        } else {
            Vec::new()
        };
        spans(&self.root, a, b.min(self.length()), &mut out);
        out
    }
}
impl Lines {
    fn range(&self, start: u32, len: u32) -> Measure {
        self.range_from(start, len, self.prefix(start).0)
    }

    fn range_from(&self, start: u32, len: u32, first_line: u32) -> Measure {
        let (n, last) = self.prefix(start + len);
        let lines = n - first_line;
        Measure {
            len,
            pieces: u32::from(len > 0),
            lines,
            tail: len.min(start + len - last),
        }
    }
}

#[derive(Default, Clone, Copy)]
struct Measure {
    pieces: u32,
    len: u32,
    lines: u32,
    tail: u32,
}
impl Measure {
    fn then(self, b: Self) -> Self {
        Self {
            len: self.len + b.len,
            pieces: self.pieces + b.pieces,
            lines: self.lines + b.lines,
            tail: if b.lines == 0 {
                self.tail + b.len
            } else {
                b.tail
            },
        }
    }
}

// Persistent B+ tree. Rewrite only intersected leaves and their ancestors.
// All siblings have the same height. Underfull nodes after deletes are allowed.
const FAN: usize = 16;
type Root = Option<Rc<Node>>;
#[derive(Clone, Copy)]
struct Span {
    start: u32,
    first_line: u32,
    part: Measure,
}
struct Node {
    nodes: u32,
    total: Measure,
    body: Body,
}
enum Body {
    Leaf(Vec<Span>),
    Branch(Vec<Rc<Node>>),
}
fn sum(t: &Root) -> Measure {
    t.as_ref().map_or(Measure::default(), |p| p.total)
}
fn pack<T>(
    items: Vec<T>,
    out: &mut Vec<Rc<Node>>,
    body: fn(Vec<T>) -> Body,
    measure: impl Fn(&T) -> Measure,
) {
    if items.is_empty() {
        return;
    }
    let mut emit = |group: Vec<T>| {
        let total = group
            .iter()
            .fold(Measure::default(), |a, x| a.then(measure(x)));
        let body = body(group);
        let nodes = match &body {
            Body::Leaf(_) => 1,
            Body::Branch(children) => 1 + children.iter().map(|c| c.nodes).sum::<u32>(),
        };
        out.push(Rc::new(Node { nodes, total, body }));
    };
    // Most replacements fit in the existing fanout. Transfer the rewritten
    // vector directly, including its child references, without a second copy.
    if items.len() <= FAN {
        emit(items);
        return;
    }
    let size = items.len().div_ceil(items.len().div_ceil(FAN));
    let mut iter = items.into_iter();
    while iter.len() > 0 {
        emit(iter.by_ref().take(size).collect());
    }
}
fn branches(nodes: Vec<Rc<Node>>, out: &mut Vec<Rc<Node>>) {
    pack(nodes, out, Body::Branch, |n| n.total)
}
fn position(t: &Root, mut at: u32, lines: &Lines) -> Measure {
    let mut m = Measure::default();
    let Some(mut node) = t.as_deref() else {
        return m;
    };
    'walk: loop {
        match &node.body {
            Body::Branch(v) => {
                for c in v {
                    if at < c.total.len {
                        node = c;
                        continue 'walk;
                    }
                    at -= c.total.len;
                    m = m.then(c.total);
                }
            }
            Body::Leaf(v) => {
                for p in v {
                    if at < p.part.len {
                        if at == 0 {
                            return m;
                        }
                        let end = p.start + at;
                        let (count, last) = lines.prefix(end);
                        return m.then(Measure {
                            len: at,
                            lines: count - p.first_line,
                            tail: at.min(end - last),
                            pieces: 1,
                        });
                    }
                    at -= p.part.len;
                    m = m.then(p.part);
                }
            }
        }
        return m;
    }
}
fn select(t: &Root, line: u32, lines: &Lines) -> u32 {
    if line == 0 {
        return 0;
    }
    select_piece(t, line).map_or(0, |(offset, piece, index)| {
        offset + (lines.end(piece.first_line + index) - piece.start)
    })
}

// Locate the one-based line break, retaining its index within the piece.
fn select_piece(t: &Root, mut line: u32) -> Option<(u32, &Span, u32)> {
    debug_assert!(line > 0);
    let mut offset = 0;
    let mut node = t.as_deref()?;
    'walk: loop {
        match &node.body {
            Body::Branch(v) => {
                for c in v {
                    if line <= c.total.lines {
                        node = c;
                        continue 'walk;
                    }
                    line -= c.total.lines;
                    offset += c.total.len;
                }
            }
            Body::Leaf(v) => {
                for p in v {
                    if line <= p.part.lines {
                        return Some((offset, p, line));
                    }
                    line -= p.part.lines;
                    offset += p.part.len;
                }
            }
        }
        return None;
    }
}
fn spans(t: &Root, a: u32, b: u32, out: &mut Vec<u32>) {
    fn visit(n: &Node, a: u32, b: u32, out: &mut Vec<u32>) {
        let mut x = 0;
        match &n.body {
            Body::Branch(v) => {
                for c in v {
                    let end = x + c.total.len;
                    if a < end {
                        visit(c, a.saturating_sub(x), b.min(end) - x, out)
                    }
                    x = end;
                    if x >= b {
                        break;
                    }
                }
            }
            Body::Leaf(v) => {
                for p in v {
                    let end = x + p.part.len;
                    if a < end {
                        out.extend([p.start + a.saturating_sub(x), b.min(end) - a.max(x)])
                    }
                    x = end;
                    if x >= b {
                        break;
                    }
                }
            }
        }
    }
    if a < b {
        visit(t.as_ref().unwrap(), a, b, out)
    }
}
struct Walker<'a> {
    lines: &'a Lines,
    pending: &'a [Edit],
    skip: u32,
}
impl Walker<'_> {
    fn emit(&self, v: &mut Vec<Span>, start: u32, len: u32) {
        if len == 0 {
            return;
        }
        let first_line = self.lines.prefix(start).0;
        let part = self.lines.range_from(start, len, first_line);
        if let Some(last) = v.last_mut() {
            if last.start + last.part.len == start {
                last.part = last.part.then(part);
                last.part.pieces = 1;
                return;
            }
        }
        v.push(Span {
            start,
            first_line,
            part,
        })
    }
    fn rewrite(&mut self, n: &Rc<Node>, mut x: u32, out: &mut Vec<Rc<Node>>) {
        let end = x + n.total.len;
        if self.skip <= x && self.pending.first().is_none_or(|e| e.a > end) {
            out.push(n.clone());
            return;
        }
        if x < end && self.skip >= end {
            return;
        }
        match &n.body {
            Body::Branch(v) => {
                let mut next = Vec::with_capacity(v.len() + 1);
                for c in v {
                    self.rewrite(c, x, &mut next);
                    x += c.total.len
                }
                branches(next, out)
            }
            Body::Leaf(v) => {
                let mut next = Vec::with_capacity(v.len() + 2);
                for p in v {
                    let stop = x + p.part.len;
                    let mut at = x.max(self.skip);
                    while let Some((e, rest)) = self.pending.split_first() {
                        if e.a > stop {
                            break;
                        }
                        self.emit(&mut next, p.start + (at - x), e.a - at);
                        self.emit(&mut next, e.source, e.len);
                        at = e.b;
                        self.skip = at;
                        self.pending = rest;
                    }
                    if at == x
                        && p.part.len > 0
                        && stop > x
                        && next.last().is_none_or(|q| q.start + q.part.len != p.start)
                    {
                        next.push(*p)
                    } else if at < stop {
                        self.emit(&mut next, p.start + (at - x), stop - at)
                    }
                    x = stop;
                }
                pack(next, out, Body::Leaf, |p| p.part)
            }
        }
    }
}
impl Store {
    fn piece(&self, start: u32, len: u32) -> Root {
        let first_line = self.lines.prefix(start).0;
        let part = self.lines.range_from(start, len, first_line);
        Some(Rc::new(Node {
            nodes: 1,
            total: part,
            body: Body::Leaf(vec![Span {
                start,
                first_line,
                part,
            }]),
        }))
    }
    fn batch(&self, edits: &[Edit]) -> Root {
        let mut walker = Walker {
            lines: &self.lines,
            pending: edits,
            skip: 0,
        };
        let mut level = Vec::new();
        walker.rewrite(self.root.as_ref().unwrap(), 0, &mut level);
        assert!(walker.pending.is_empty());
        while level.len() > 1 {
            let mut up = Vec::new();
            branches(level, &mut up);
            level = up
        }
        let mut root = level.pop().or_else(|| self.piece(0, 0));
        while let Body::Branch(v) = &root.as_ref().unwrap().body {
            if v.len() != 1 {
                break;
            }
            root = Some(v[0].clone())
        }
        root
    }
}
fn find_tail(n: &Node, mut at: u32, source_end: u32, path: &mut Vec<usize>) -> bool {
    match &n.body {
        Body::Leaf(v) => {
            for (i, p) in v.iter().enumerate() {
                if at <= p.part.len {
                    path.push(i);
                    return at == p.part.len && p.start + p.part.len == source_end;
                }
                at -= p.part.len
            }
        }
        Body::Branch(v) => {
            for (i, c) in v.iter().enumerate() {
                if at <= c.total.len {
                    path.push(i);
                    return find_tail(c, at, source_end, path);
                }
                at -= c.total.len
            }
        }
    }
    false
}

// Path-copy only the modified spine. Never mutate nodes held by history or readers.
fn extend_path(n: &Node, path: &[usize], source: u32, part: Measure) -> Rc<Node> {
    let i = path[0];
    let (total, body) = match &n.body {
        Body::Leaf(v) => {
            let mut next = v.clone();
            let p = &mut next[i];
            debug_assert_eq!(p.start + p.part.len, source);
            p.part = p.part.then(part);
            p.part.pieces = 1;
            let sum = next.iter().fold(Measure::default(), |a, s| a.then(s.part));
            (sum, Body::Leaf(next))
        }
        Body::Branch(v) => {
            let mut next = v.clone();
            next[i] = extend_path(&v[i], &path[1..], source, part);
            let sum = next.iter().fold(Measure::default(), |a, c| a.then(c.total));
            (sum, Body::Branch(next))
        }
    };
    Rc::new(Node {
        nodes: n.nodes,
        total,
        body,
    })
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::Store;

    #[test]
    fn checked_columns_follow_line_splits_and_empty_last_line() {
        let mut s = Store::new();
        assert!(s.reset(5, &[3, 5]));
        assert_eq!(s.checked_line_start(0, 2), Some(0));
        assert_eq!(s.checked_line_start(0, 3), None);
        assert_eq!(s.checked_line_start(2, 0), Some(5));
        assert_eq!(s.checked_line_start(3, 0), None);
        assert!(s.replace_one(1, 4, 2, 1, 0) > 0);
        assert_eq!(s.checked_line_start(1, 1), Some(2));
        assert_eq!(s.checked_line_start(1, 2), None);
    }

    #[test]
    fn scalar_queries_match_fragmented_ranges() {
        let mut store = Store::new();
        assert!(store.reset(200, &[7, 99, 150]));
        for i in 0..50 {
            assert!(store.insert_inline(i * 4, 1) > 0);
        }
        for a in 0..=store.length() {
            let line = store.locate(a);
            assert_eq!(store.position(a), [line, store.located_column()]);
            for size in 1..=4 {
                let spans = store.spans(a, a + size);
                let expected = if spans.len() == 2 && spans[1] == size {
                    spans[0]
                } else {
                    u32::MAX
                };
                assert_eq!(store.contiguous(a, size), expected);
            }
        }
    }

    #[test]
    fn scalar_insert_matches_batch_and_rejects_invalid_input() {
        let mut scalar = Store::new();
        let mut batch = Store::new();
        for store in [&mut scalar, &mut batch] {
            assert!(store.reset(4, &[2]));
        }
        for at in [0, 1, 2, 6, 7, 3, 0] {
            assert!(scalar.insert_inline(at, 1) > 0);
            assert!(batch.commit(&[at, at, 1], &[]));
            assert_eq!(
                scalar.spans(0, scalar.length()),
                batch.spans(0, batch.length())
            );
            for offset in 0..=batch.length() {
                assert_eq!(scalar.position(offset), batch.position(offset));
            }
        }
        let before = scalar.spans(0, scalar.length());
        assert_eq!(scalar.insert_inline(0, 0), 0);
        assert_eq!(scalar.insert_inline(scalar.length() + 1, 1), 0);
        assert_eq!(scalar.insert_inline(1, u32::MAX), 0);
        assert_eq!(scalar.spans(0, scalar.length()), before);
    }

    #[test]
    fn atomic_batch_and_inverse() {
        let mut s = Store::new();
        assert!(s.reset(6, &[2, 5]));
        assert!(!s.commit(&[0, 3, 1, 2, 5, 1], &[7]));
        assert!(!s.commit(&[0, 3, 1], &[8]));
        assert!(!s.restore_root(false, 6));
        assert_eq!(s.spans(0, 6), [0, 6]);
        assert!(s.commit(&[0, 2, 1, 4, 6, 3], &[7, 9]));
        assert_eq!(s.spans(0, 6), [6, 1, 2, 2, 7, 3]);
        assert_eq!(s.starts(0, 128), [0, 1, 5]);
        s.history_push(false, 1, 4.0, -1.0, false, true);
        assert!(s.restore_root(false, 6));
        assert_eq!(s.starts(0, 128), [0, 2, 5]);
        s.history_push(false, 1, 4.0, -1.0, false, true);
        assert!(s.restore_root(false, 6));
        assert_eq!(s.position(6), [2, 1]);
        assert!(s.reset(0, &[]));
        assert!(!s.restore_root(false, 6));
    }

    #[test]
    fn windows_match_document_offsets_across_many_discontiguous_pieces() {
        let mut store = Store::new();
        let original: Vec<u32> = (1..=400).map(|n| 3 * n).collect();
        assert!(store.reset(1200, &original));
        let edits: Vec<_> = (0..100).flat_map(|i| [12 * i, 12 * i + 1, 2]).collect();
        let ends: Vec<_> = (1..=100).map(|n| 1200 + 2 * n).collect();
        assert!(store.commit(&edits, &ends));
        let expected: Vec<_> = std::iter::once(0)
            .chain((0..100).flat_map(|i| [2, 4, 7, 10, 13].map(|x| i * 13 + x)))
            .collect();
        for first in 0..=expected.len() {
            for count in [0, 1, 2, 39, 128, u32::MAX] {
                let length = (count as usize).min(expected.len() - first);
                assert_eq!(
                    store.starts(first as u32, count),
                    expected[first..first + length]
                );
            }
        }
        assert!(store.starts(u32::MAX, 1).is_empty());
    }

    #[test]
    fn typing_extends_one_piece_after_multiple_splits() {
        let mut s = Store::new();
        assert!(s.reset(600, &[]));
        let edits: Vec<_> = (0..300).flat_map(|i| [2 * i, 2 * i + 1, 1]).collect();
        assert!(s.commit(&edits, &[]));
        assert_eq!(s.pieces(), 600);
        for i in 0..200 {
            assert!(s.commit(&[301 + i, 301 + i, 1], &[901 + i]));
        }
        assert_eq!(s.pieces(), 601);
        assert_eq!(s.starts(199, 8), [500, 501]);
        assert!(s.commit(&[0, 800, 0], &[]));
        assert_eq!(s.pieces(), 0);
        assert!(s.commit(&[0, 0, 2], &[1102]));
        assert_eq!(s.starts(0, 3), [0, 2]);
    }
}

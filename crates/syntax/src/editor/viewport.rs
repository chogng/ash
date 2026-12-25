//! Visible token and bracket queries. No structural facts request is required.
use super::super::syntax_range;
use super::{
    EditorBracket, EditorRow, EditorToken, SyntaxDocument, SyntaxError, SyntaxRange, indentation,
};
use std::borrow::Cow;
use std::collections::{BinaryHeap, HashMap};
use std::ops::Range;
use tree_sitter::{Point, QueryCursor, StreamingIterator};

impl SyntaxDocument {
    /// Row coordinates and capture columns are UTF-16; parsing stays UTF-8 internally.
    pub fn editor_highlight(
        &self,
        rows: Range<usize>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<EditorRow>, SyntaxError> {
        self.highlight_with_injections(rows, cancelled, 0)
    }

    pub(in super::super) fn highlight_with_injections(
        &self,
        rows: Range<usize>,
        cancelled: &impl Fn() -> bool,
        depth: usize,
    ) -> Result<Vec<EditorRow>, SyntaxError> {
        let input = self.query_input();
        let query = &input.configuration.editor_highlights;
        let mut cursor = QueryCursor::new();
        cursor.set_point_range(Point::new(rows.start, 0)..Point::new(rows.end, 0));
        // Never infer this from a rendered style or an embedded capture.
        let check_identifiers = depth == 0
            && self.language == crate::SyntaxLanguage::Javascript
            && input.configuration.injections.is_none()
            && !input.root().has_error();
        let mut captures = cursor.captures(query, input.root(), input.source());
        let mut lines = vec![Vec::new(); rows.len()];
        let mut text_lines = vec![None; rows.len()];
        let included = input.tree.included_ranges();
        while let Some((matched, index)) = captures.next() {
            if cancelled() {
                return Err(SyntaxError::ParseCancelled);
            }
            let capture = matched.captures[*index];
            let name = query.capture_names()[capture.index as usize];
            if name.starts_with('_') || matches!(name, "spell" | "nospell") {
                continue;
            }
            let node = capture.node;
            let candidate = check_identifiers
                && match (name, node.kind()) {
                    // Member properties admit reserved words and have no text predicates.
                    ("property", "property_identifier") => node.parent().is_some_and(|p| {
                        p.kind() == "member_expression"
                            && p.child_by_field_name("property") == Some(node)
                    }),
                    ("variable", "identifier") => node.parent().is_some_and(|p| {
                        p.kind() == "variable_declarator"
                            && p.child_by_field_name("name") == Some(node)
                    }),
                    _ => false,
                };
            for row in
                rows.start.max(node.start_position().row)..rows.end.min(node.end_position().row + 1)
            {
                let line = text_lines[row - rows.start].get_or_insert_with(|| self.line(row));
                let start = if row == node.start_position().row {
                    node.start_position().column
                } else {
                    0
                };
                let end = if row == node.end_position().row {
                    node.end_position().column.min(line.len())
                } else {
                    line.len()
                };
                // A capture can span excluded bytes between included ranges. Never
                // paint host delimiters such as Diff's +/- markers as embedded code.
                let mut record = |start: usize, end: usize| {
                    if start < end {
                        lines[row - rows.start].push((
                            start,
                            end,
                            matched.pattern_index,
                            name,
                            candidate,
                        ));
                    }
                };
                if depth == 0 {
                    record(start, end);
                    continue;
                }
                for range in &included {
                    if row < range.start_point.row || row > range.end_point.row {
                        continue;
                    }
                    let from = if row == range.start_point.row {
                        start.max(range.start_point.column)
                    } else {
                        start
                    };
                    let to = if row == range.end_point.row {
                        end.min(range.end_point.column)
                    } else {
                        end
                    };
                    record(from, to);
                }
            }
        }

        // Sweep byte boundaries once per row. Reuse storage across rows and
        // convert each piece of text to UTF-16 only once, including gaps.
        let mut events = Vec::new();
        let mut active = BinaryHeap::<(usize, usize)>::new();
        let mut result = Vec::with_capacity(rows.len());
        for (index, captures) in lines.into_iter().enumerate() {
            if cancelled() {
                return Err(SyntaxError::ParseCancelled);
            }
            let line = text_lines[index].as_deref().unwrap_or_default();
            events.clear();
            active.clear();
            for (order, &(start, end, _, _, _)) in captures.iter().enumerate() {
                events.push((start, Some(order)));
                events.push((end, None));
            }
            events.sort_unstable();
            let mut tokens: Vec<EditorToken> = Vec::new();
            let mut byte = 0;
            let mut column = 0;
            for &(boundary, opening) in &events {
                if boundary > byte {
                    let end = column + line[byte..boundary].encode_utf16().count();
                    if let Some(&(_, order)) = active.peek() {
                        let name = captures[order].3;
                        if let Some(last) = tokens
                            .last_mut()
                            .filter(|last| last.end == column && last.name == name)
                        {
                            last.end = end;
                            last.stable_identifier = false;
                        } else {
                            let (from, to, _, _, candidate) = captures[order];
                            tokens.push(EditorToken {
                                stable_identifier: candidate
                                    && from == byte
                                    && to == boundary
                                    && stable_identifier(name, &line.as_bytes()[byte..boundary]),
                                language_id: (depth > 0).then(|| self.language.editor_id()),
                                start: column,
                                end,
                                name: name.into(),
                            });
                        }
                    }
                    byte = boundary;
                    column = end;
                }
                // Higher pattern priority wins, then the later capture.
                if let Some(order) = opening {
                    active.push((captures[order].2, order));
                } else {
                    while active
                        .peek()
                        .is_some_and(|&(_, order)| captures[order].1 <= boundary)
                    {
                        active.pop();
                    }
                }
            }
            result.push(EditorRow {
                row: rows.start + index,
                tokens,
            });
        }
        self.highlight_injections(&mut result, cancelled, depth)?;
        Ok(result)
    }

    /// Resolve one revision's visible text and bracket guides together.
    /// Highlighting already populates nested injection trees for these ranges.
    pub fn editor_viewport(
        &self,
        ranges: &[Range<usize>],
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
    ) -> Result<(Vec<EditorRow>, Vec<EditorBracket>), SyntaxError> {
        let mut rows = Vec::new();
        for range in ranges {
            rows.extend(self.editor_highlight(range.clone(), cancelled)?);
        }
        let brackets = self.brackets_with_injections(ranges, tab_size, cancelled, 0)?;
        Ok((rows, brackets))
    }

    /// Viewport delimiters and their ancestors provide colors and guides without a second AST.
    pub fn editor_brackets(
        &self,
        rows: &[Range<usize>],
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<EditorBracket>, SyntaxError> {
        // Standalone callers may not have requested highlights yet.
        if self.query_input().configuration.injections.is_some() {
            for range in rows {
                self.editor_highlight(range.clone(), cancelled)?;
            }
        }
        self.brackets_with_injections(rows, tab_size, cancelled, 0)
    }

    // The closing line participates in the minimum unless recovery left it blank.
    // A flush-left closing line proves the minimum without scanning the block.
    pub(super) fn bracket_indent(
        &self,
        start: usize,
        closing_row: usize,
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
    ) -> Result<i64, SyntaxError> {
        let indent = |line: &str| (!line.trim().is_empty()).then(|| indentation(line, tab_size));
        let mut minimum = indent(&self.line(closing_row));
        if minimum == Some(0) {
            return Ok(0);
        }
        // Reuse folding data only when all edits for this tab size have been applied.
        let cache = self.editor_cache.borrow();
        let lines = &cache.lines;
        let cached = lines.tab_size == tab_size && lines.dirty.is_empty();
        let mut source = None;
        for row in start..closing_row {
            if cancelled() {
                return Err(SyntaxError::ParseCancelled);
            }
            let value = if cached && let Some(Some(facts)) = lines.lines.get(row) {
                source = None;
                facts.indent
            } else {
                let iter = source.get_or_insert_with(|| self.text.lines_at(row));
                let line: Cow<'_, str> = iter.next().expect("row inside bracket range").into();
                indent(&line)
            };
            if let Some(value) = value {
                if value == 0 {
                    return Ok(0);
                }
                minimum = Some(minimum.map_or(value, |old| old.min(value)));
            }
        }
        Ok(minimum.map_or(-1, |value| value as i64))
    }

    fn brackets_with_injections(
        &self,
        rows: &[Range<usize>],
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
        depth: usize,
    ) -> Result<Vec<EditorBracket>, SyntaxError> {
        let input = self.query_input();
        // Cached embedded trees may have been prepared for another viewport
        // or for the outline. Keep the entire root span for multi-range
        // injections: a delimiter pair can straddle a gap between captures.
        let span = (depth > 0).then(|| input.root().range());
        let mut parents = HashMap::new();
        let mut intersects = false;
        for rows in rows {
            if span.as_ref().is_some_and(|span| {
                rows.end <= span.start_point.row || rows.start > span.end_point.row
            }) {
                continue;
            }
            intersects = true;
            if cancelled() {
                return Err(SyntaxError::ParseCancelled);
            }
            let mut cursor = QueryCursor::new();
            cursor.set_point_range(Point::new(rows.start, 0)..Point::new(rows.end, 0));
            let mut captures = cursor.captures(
                &input.configuration.editor_brackets,
                input.root(),
                input.source(),
            );
            while let Some((matched, index)) = captures.next() {
                if cancelled() {
                    return Err(SyntaxError::ParseCancelled);
                }
                if let Some(parent) = matched.captures[*index].node.parent() {
                    parents.insert(parent.id(), parent);
                }
            }
            let mut node = input
                .root()
                .descendant_for_point_range(Point::new(rows.start, 0), Point::new(rows.start, 0));
            // At leading whitespace the smallest covering node can already
            // be the enclosing block, not a leaf inside a statement.
            while let Some(current) = node {
                parents.insert(current.id(), current);
                node = current.parent();
            }
        }
        if !intersects {
            return Ok(Vec::new());
        }
        let mut pairs = Vec::new();
        for parent in parents.values() {
            // Program/module ancestors can contain thousands of declarations,
            // all named. They cannot own a delimiter pair; avoid walking every
            // sibling when only a small viewport was queried.
            if parent.named_child_count() == parent.child_count() {
                continue;
            }
            let mut cursor = parent.walk();
            // A delimited block with exactly two anonymous boundary tokens
            // has no other direct delimiters. Skip its named statements.
            let count = parent.child_count();
            let children = if count > 32
                && count - parent.named_child_count() == 2
                && let Some(first) = parent.child(0).filter(|node| !node.is_named())
                && let Some(last) = parent
                    .child((count - 1) as u32)
                    .filter(|node| !node.is_named())
            {
                vec![first, last]
            } else {
                parent.children(&mut cursor).collect::<Vec<_>>()
            };
            for open in children
                .iter()
                .filter(|node| !node.is_named() && closing(node.kind()).is_some())
            {
                let close_kind = closing(open.kind()).unwrap();
                let close = children.iter().find(|node| {
                    !node.is_named()
                        && node.kind() == close_kind
                        && node.start_byte() >= open.end_byte()
                });
                let mut level = 0;
                let mut equal_level = 0;
                let mut ancestor = parent.parent();
                while let Some(node) = ancestor {
                    if let Some(first) = node
                        .child(0)
                        .filter(|node| !node.is_named() && closing(node.kind()).is_some())
                    {
                        level += 1;
                        equal_level += usize::from(first.kind() == open.kind());
                    }
                    ancestor = node.parent();
                }
                let min_indent = match close {
                    Some(close) if close.start_position().row > open.end_position().row => self
                        .bracket_indent(
                            open.end_position().row + 1,
                            close.start_position().row,
                            tab_size,
                            cancelled,
                        )?,
                    _ => -1,
                };
                let end = close.copied().unwrap_or(*parent);
                pairs.push(EditorBracket {
                    range: SyntaxRange {
                        bytes: open.start_byte()..end.end_byte(),
                        start: open.start_position().into(),
                        end: end.end_position().into(),
                    },
                    opening: syntax_range(*open),
                    closing: close.map(|node| syntax_range(*node)),
                    text: open.kind().into(),
                    close_text: close.map(|_| close_kind.into()),
                    level,
                    equal_level,
                    min_indent,
                });
            }
        }
        if depth < 4 {
            for child in self.injection_cache.borrow().values() {
                pairs.extend(child.brackets_with_injections(
                    rows,
                    tab_size,
                    cancelled,
                    depth + 1,
                )?);
            }
        }
        pairs.sort_by_key(|pair| (pair.range.bytes.start, pair.range.bytes.end));
        pairs.dedup_by_key(|pair| (pair.opening.bytes.start, pair.opening.bytes.end));
        Ok(pairs)
    }
}

fn stable_identifier(name: &str, bytes: &[u8]) -> bool {
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'_' | b'$'))
    {
        return false;
    }
    // Interior edits keep both endpoints. In a binding, exclude the uppercase
    // and constant predicates and retain a non-letter so no JS keyword or
    // builtin in the bundled query can match the edited spelling.
    name == "property"
        || bytes[0] == b'$'
        || (bytes[0].is_ascii_lowercase() && !bytes[bytes.len() - 1].is_ascii_alphabetic())
}

fn closing(kind: &str) -> Option<&'static str> {
    match kind {
        "(" => Some(")"),
        "[" => Some("]"),
        "{" => Some("}"),
        _ => None,
    }
}

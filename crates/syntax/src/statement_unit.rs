//! Replace the interior of one top-level declaration without asking the
//! native parser to reduce the entire program's list of statements.
use super::local_viewport::same_statement;
use super::local_viewport::supported_statement;
use super::*;

const MAX_WINDOW: usize = 32 * 1024;
// Bound the number of retained parser windows and the work to relocate them.
const MAX_UNITS: usize = 32;

/// The main tree supplies only top-level origins for this slot. All queries
/// inside it use the replacement tree at absolute document coordinates.
pub(crate) struct StatementUnit {
    pub(super) index: usize,
    pub(super) children: Range<u32>,
    pub(super) local: SyntaxDocument,
    rows: Range<usize>,
}

fn declaration(node: Node<'_>, text: &Rope) -> bool {
    matches!(
        node.kind(),
        "lexical_declaration"
            | "variable_declaration"
            | "function_declaration"
            | "generator_function_declaration"
            | "class_declaration"
            | "export_statement"
    ) && supported_statement(node, text)
}

fn isolated(text: &Rope, start: usize, end: usize) -> bool {
    let first = text.byte_to_line(start);
    let last = text.byte_to_line(end);
    let line_end = if last + 1 < text.len_lines() {
        text.line_to_byte(last + 1)
    } else {
        text.len_bytes()
    };
    line_end - text.line_to_byte(first) <= MAX_WINDOW
        && text
            .byte_slice(text.line_to_byte(first)..start)
            .bytes()
            .all(|b| matches!(b, b' ' | b'\t'))
        && text
            .byte_slice(end..line_end)
            .bytes()
            .all(|b| b.is_ascii_whitespace())
}

impl SyntaxDocument {
    pub(crate) fn fork_tree(&self) -> Result<Self, SyntaxError> {
        let mut parser = Parser::new();
        parser
            .set_language(&self.tree.language())
            .map_err(|source| SyntaxError::Language {
                language: self.language,
                source,
            })?;
        Ok(Self {
            language: self.language,
            revision: self.revision,
            text: self.text.clone(),
            parser,
            tree: self.tree.clone(),
            configuration: Arc::clone(&self.configuration),
            limits: self.limits,
            editor_cache: RefCell::default(),
            injection_cache: RefCell::default(),
        })
    }

    pub(crate) fn statement_unit(
        &self,
        text: &Rope,
        revision: DocumentRevision,
        base: Range<usize>,
        current: Range<usize>,
        previous: &[StatementUnit],
        cancelled: &impl Fn() -> bool,
    ) -> Result<Option<(Self, StatementUnit)>, SyntaxError> {
        let root = self.tree.root_node();
        if !matches!(
            self.language,
            SyntaxLanguage::Javascript | SyntaxLanguage::Typescript
        ) || self.configuration.injections.is_some()
            || root.has_error()
            || base.start != current.start
            || current.len() > MAX_WINDOW
            || (base.is_empty() && current.is_empty())
        {
            return Ok(None);
        }
        let index = editor::child_boundary(root, |n| n.end_byte() <= base.start);
        let Some(old) = root.child(index as u32) else {
            return Ok(None);
        };
        let start = old.start_byte();
        if start > base.start
            || base.end > old.end_byte()
            || old.end_byte() - start > MAX_WINDOW
            || base.start == old.end_byte()
            || !isolated(&self.text, start, old.end_byte())
            // Guards must be native subtrees, never a neighboring placeholder.
            || previous.iter().any(|unit| unit.index.abs_diff(index) == 1)
            || (!previous.iter().any(|unit| unit.index == index)
                && (previous.len() >= MAX_UNITS || !declaration(old, &self.text)))
        {
            return Ok(None);
        }
        let end = old.end_byte() - base.len() + current.len();
        if end <= start || !isolated(text, start, end) || !matches!(text.byte(end - 1), b';' | b'}')
        {
            return Ok(None);
        }
        // Include a complete statement on either side. A leading comment or
        // an ASI-dependent neighbor is not a reliable grammar boundary.
        let first = index.saturating_sub(1);
        let last = (index + 1).min(root.child_count() as usize - 1);
        let left = root.child(first as u32).unwrap();
        let right = root.child(last as u32).unwrap();
        let window_start = left.start_byte();
        let window_end = right.end_byte() - base.len() + current.len();
        if window_end - window_start > MAX_WINDOW
            || (first != index && !declaration(left, &self.text))
            || (last != index && !declaration(right, &self.text))
        {
            return Ok(None);
        }
        let mut local = self.fork_tree()?;
        local.text = text.clone();
        local.revision = revision;
        local
            .parser
            .set_included_ranges(&[tree_sitter::Range {
                start_byte: window_start,
                end_byte: window_end,
                start_point: point_at(text, window_start).into(),
                end_point: point_at(text, window_end).into(),
            }])
            .expect("one validated statement window");
        local.tree = parse_cancellable(&mut local.parser, text, None, cancelled)?;
        let program = local.tree.root_node();
        let from = (index - first) as u32;
        let Some(to) = (program.child_count() as u32).checked_sub((last - index) as u32) else {
            return Ok(None);
        };
        if program.kind() != "program"
            || to <= from
            || program.child(from).unwrap().start_byte() != start
            || program.child(to - 1).unwrap().end_byte() != end
        {
            return Ok(None);
        }

        // Replace the complete slot, even for a prefix insertion. An edit
        // exactly at its start would otherwise move the old node's origin.
        let mut layout = self.fork_tree()?;
        layout.text = text.clone();
        layout.revision = revision;
        layout.tree.edit(&InputEdit {
            start_byte: start,
            old_end_byte: old.end_byte(),
            new_end_byte: end,
            start_position: old.start_position(),
            old_end_position: old.end_position(),
            new_end_position: point_at(text, end).into(),
        });
        let shifted = layout.tree.root_node();
        if shifted.child(index as u32).unwrap().byte_range() != (start..end)
            || (first != index
                && !same_statement(
                    shifted.child(first as u32).unwrap(),
                    program.child(0).unwrap(),
                    0,
                ))
            || (last != index
                && !same_statement(
                    shifted.child(last as u32).unwrap(),
                    program.child(to).unwrap(),
                    0,
                ))
        {
            return Ok(None);
        }
        if program.has_error() {
            if self.language != SyntaxLanguage::Javascript
                || !recovered_binding(program, from..to, text)
            {
                return Ok(None);
            }
        } else if !(from..to).all(|i| declaration(program.child(i).unwrap(), text)) {
            return Ok(None);
        }
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        let rows = text.byte_to_line(start)..text.byte_to_line(end) + 1;
        Ok(Some((
            layout,
            StatementUnit {
                index,
                children: from..to,
                local,
                rows,
            },
        )))
    }

    /// Before a consumer needs a single native tree, discard the layout
    /// representation. Never supply its placeholder descendants to a query.
    pub(crate) fn materialize(
        &mut self,
        revision: DocumentRevision,
        edits: &[SyntaxEdit],
        cancelled: &impl Fn() -> bool,
    ) -> Result<(), SyntaxError> {
        // Apply any pending cross-unit edit before re-entering the native parser,
        // so there is only one traversal even when the representation changes.
        let edits = self.validate_batch(&self.text, edits)?;
        let (text, edited) = edit_input(&self.text, &self.tree, &edits, cancelled)?;
        let tree = parse_cancellable(&mut self.parser, &text, Some(&edited), cancelled)?;
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        self.tree = tree;
        self.revision = revision;
        self.text = text;
        self.editor_cache = RefCell::default();
        Ok(())
    }
}

// Permit a narrowly bounded error during typing: a stray identifier before
// a simple assignment. A program's first statement recovers differently from
// subsequent ones. Require exactly one complete identifier error and a
// fully delimited assignment. For longer names the grammar may instead
// insert a missing semicolon immediately after the stray identifier.
fn recovered_binding(root: Node<'_>, children: Range<u32>, text: &Rope) -> bool {
    let identifier_error = |n: Node<'_>| {
        n.is_error()
            && n.child_count() == 1
            && n.child(0).is_some_and(|id| {
                id.kind() == "identifier" && id.byte_range() == n.byte_range() && !id.has_error()
            })
    };
    let statement = root.child(children.end - 1).unwrap();
    if statement.kind() != "expression_statement"
        || statement.child_count() != 2
        || statement.start_position().row != statement.end_position().row
        || statement
            .child(1)
            .is_none_or(|n| n.kind() != ";" || n.is_missing())
        || text.byte(statement.end_byte() - 1) != b';'
    {
        return false;
    }
    let assignment = statement.child(0).unwrap();
    if assignment.kind() != "assignment_expression"
        || assignment
            .child_by_field_name("left")
            .is_none_or(|n| n.kind() != "identifier" || n.has_error())
        || assignment
            .child_by_field_name("right")
            .is_none_or(|n| n.has_error() || n.is_missing())
    {
        return false;
    }
    match children.len() {
        2 => {
            let prefix = root.child(children.start).unwrap();
            let missing_semicolon = prefix.kind() == "expression_statement"
                && prefix.child_count() == 2
                && prefix
                    .child(0)
                    .is_some_and(|n| n.kind() == "identifier" && !n.has_error())
                && prefix
                    .child(1)
                    .is_some_and(|n| n.kind() == ";" && n.is_missing());
            prefix.start_position().row == statement.start_position().row
                && (identifier_error(prefix) || missing_semicolon)
                && !statement.has_error()
        }
        1 => {
            assignment.child_count() == 4
                && identifier_error(assignment.child(1).unwrap())
                && assignment
                    .child(2)
                    .is_some_and(|n| n.kind() == "=" && !n.is_missing())
        }
        _ => false,
    }
}

impl StatementUnit {
    // Used only when staged insertions and deletions cancelled each other.
    pub(crate) fn advance_revision(&mut self, revision: DocumentRevision) {
        self.local.revision = revision;
    }

    pub(crate) fn fork(&self) -> Result<Self, SyntaxError> {
        Ok(Self {
            index: self.index,
            children: self.children.clone(),
            local: self.local.fork_tree()?,
            rows: self.rows.clone(),
        })
    }

    pub(crate) fn install(
        self,
        units: &mut Vec<Self>,
        before: &SyntaxDocument,
        layout: &SyntaxDocument,
        base: Range<usize>,
        current: Range<usize>,
    ) {
        let edit = InputEdit {
            start_byte: base.start,
            old_end_byte: base.end,
            new_end_byte: current.end,
            start_position: point_at(&before.text, base.start).into(),
            old_end_position: point_at(&before.text, base.end).into(),
            new_end_position: point_at(&layout.text, current.end).into(),
        };
        for other in units.iter_mut() {
            if other.index > self.index {
                // The edit precedes the whole included window. Shift the tree
                // and its absolute coordinates together, without reparsing.
                other.local.tree.edit(&edit);
                let node = layout.tree.root_node().child(other.index as u32).unwrap();
                other.rows = node.start_position().row..node.end_position().row + 1;
            }
            other.local.text = layout.text.clone();
            other.local.revision = layout.revision;
        }
        match units.binary_search_by_key(&self.index, |u| u.index) {
            Ok(i) => units[i] = self,
            Err(i) => units.insert(i, self),
        }
    }

    pub(crate) fn viewport(
        units: &[Self],
        layout: &SyntaxDocument,
        ranges: &[Range<usize>],
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
    ) -> Result<(Vec<EditorRow>, Vec<EditorBracket>), SyntaxError> {
        if units.is_empty() {
            return layout.editor_viewport(ranges, tab_size, cancelled);
        }
        let mut rows = Vec::new();
        let mut outside = Vec::new();
        let mut inside = vec![Vec::new(); units.len()];
        for range in ranges {
            let mut start = range.start;
            for (i, unit) in units.iter().enumerate() {
                if start >= range.end || unit.rows.start >= range.end {
                    break;
                }
                if unit.rows.end <= start {
                    continue;
                }
                if start < unit.rows.start {
                    let part = start..unit.rows.start;
                    rows.extend(layout.editor_highlight(part.clone(), cancelled)?);
                    outside.push(part);
                    start = unit.rows.start;
                }
                let part = start..range.end.min(unit.rows.end);
                rows.extend(unit.local.editor_highlight(part.clone(), cancelled)?);
                start = part.end;
                inside[i].push(part);
            }
            if start < range.end {
                rows.extend(layout.editor_highlight(start..range.end, cancelled)?);
                outside.push(start..range.end);
            }
        }
        if units.iter().any(|u| u.local.tree.root_node().has_error()) {
            for row in &mut rows {
                for token in &mut row.tokens {
                    token.stable_identifier = false;
                }
            }
        }
        let mut brackets = layout.editor_brackets(&outside, tab_size, cancelled)?;
        for (unit, ranges) in units.iter().zip(inside) {
            if !ranges.is_empty() {
                brackets.extend(unit.local.editor_brackets(&ranges, tab_size, cancelled)?);
            }
        }
        brackets.sort_by_key(|pair| (pair.range.bytes.start, pair.range.bytes.end));
        Ok((rows, brackets))
    }
}

//! Shared query input, editor-facing values and document cache ownership.
use super::ParsedEdit;
use super::RopeTextProvider;
use super::SyntaxDiagnosticKind;
use super::SyntaxDocument;
use super::SyntaxEdit;
use super::SyntaxError;
use super::SyntaxPoint;
use super::SyntaxRange;
use super::parse_edits;
use super::point_at;
use ash_language::FoldingMarker;
use ash_language::FoldingRules;
use ropey::Rope;
use std::borrow::Cow;
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;
use std::sync::Weak;
use tree_sitter::Node;
use tree_sitter::Point;
use tree_sitter::Tree;

#[path = "editor/delta.rs"]
mod delta;
#[path = "editor/structure.rs"]
mod structure;
#[path = "editor/viewport.rs"]
mod viewport;

// A borrow ties every query to the text and grammar of one committed tree.
// The mutable parser and publication state stay with the document.
struct QueryInput<'a> {
    revision: super::DocumentRevision,
    tree: &'a Tree,
    text: &'a Rope,
    configuration: &'a super::LanguageConfiguration,
}

impl<'a> QueryInput<'a> {
    fn root(&self) -> Node<'a> {
        self.tree.root_node()
    }
    fn source(&self) -> RopeTextProvider<'a> {
        RopeTextProvider(self.text.slice(..))
    }
}

impl From<Point> for SyntaxPoint {
    fn from(point: Point) -> Self {
        Self {
            row: point.row,
            column: point.column,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EditorToken {
    /// Editor configuration ID for embedded text; the host language is otherwise implied.
    pub language_id: Option<&'static str>,
    /// Strictly interior ASCII identifier edits preserve this capture and its context.
    pub stable_identifier: bool,
    pub start: usize,
    pub end: usize,
    pub name: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EditorRow {
    pub row: usize,
    pub tokens: Vec<EditorToken>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EditorFold {
    pub start_line_index: usize,
    pub end_line_index: usize,
    pub kind: Option<&'static str>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EditorBracket {
    pub range: SyntaxRange,
    pub opening: SyntaxRange,
    pub closing: Option<SyntaxRange>,
    pub text: String,
    pub close_text: Option<String>,
    pub level: usize,
    pub equal_level: usize,
    pub min_indent: i64,
}

/// Editor coordinates are zero-based UTF-16 columns. Each cached subtree stores
/// them relative to its origin, so moving a subtree never re-reads its text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EditorSymbol {
    pub name: String,
    pub kind: super::DocumentSymbolKind,
    pub range: [usize; 4],
    pub selection_range: [usize; 4],
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EditorDiagnostic {
    pub range: [usize; 4],
    pub kind: SyntaxDiagnosticKind,
}

#[derive(Debug)]
pub struct EditorFactsSplice<T> {
    pub start: usize,
    pub delete_count: usize,
    pub items: Vec<T>,
}

#[derive(Debug)]
pub struct EditorFactsDelta {
    pub symbols: EditorFactsSplice<EditorSymbol>,
    pub folds: EditorFactsSplice<EditorFold>,
    pub diagnostics: EditorFactsSplice<EditorDiagnostic>,
}

/// Immutable facts share unchanged subtrees across revisions. Only the changed
/// middle is expanded when producing a patch; a full request expands once.
pub struct EditorFacts {
    revision: super::DocumentRevision,
    tab_size: usize,
    tree: Tree,
    text: Rope,
    nodes: Vec<Arc<NodeFacts>>,
    folds: Arc<Vec<EditorFold>>,
    offsets: Vec<(usize, usize)>,
    change: Option<FactChange>,
    limits: super::AnalysisLimits,
}

struct FactChange {
    base: super::DocumentRevision,
    left: usize,
    old_right: usize,
    right: usize,
}

pub(super) fn child_boundary(root: Node<'_>, before: impl Fn(Node<'_>) -> bool) -> usize {
    let mut low = 0;
    let mut high = root.child_count() as usize;
    while low < high {
        let middle = low + (high - low) / 2;
        if before(root.child(middle as u32).unwrap()) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    low
}

fn shift_row(row: usize, edit: [usize; 6]) -> usize {
    if row < edit[0] || row == edit[0] && edit[1] > 0 {
        row
    } else if row < edit[2] || row == edit[2] && edit[3] > 0 {
        edit[0]
    } else {
        row - edit[2] + edit[4]
    }
}

impl SyntaxDocument {
    fn query_input(&self) -> QueryInput<'_> {
        QueryInput {
            revision: self.revision,
            tree: &self.tree,
            text: &self.text,
            configuration: &self.configuration,
        }
    }

    pub fn line_count(&self) -> usize {
        self.text.len_lines()
    }

    /// Converts a parser-owned byte column on one known row to the editor's UTF-16 column.
    pub fn utf16_column(&self, point: SyntaxPoint) -> usize {
        if point.column == 0 {
            return 0;
        }
        // Most lines fit in one Rope chunk. Slice that line before counting UTF-16,
        // avoiding a second lookup from the document root for every output field.
        self.text
            .line(point.row)
            .byte_slice(..point.column)
            .len_utf16_cu()
    }

    pub(super) fn line(&self, row: usize) -> Cow<'_, str> {
        let line = self.text.line(row);
        let mut end = line.len_bytes();
        while end > 0 && matches!(line.byte(end - 1), b'\r' | b'\n') {
            end -= 1;
        }
        line.byte_slice(..end).into()
    }

    /// A hypothetical edit uses a fork, leaving the persistent document and its revision intact.
    pub fn editor_preview(
        &self,
        row: usize,
        lines: &[String],
        cancelled: &impl Fn() -> bool,
    ) -> Result<Vec<EditorRow>, SyntaxError> {
        let start = self.text.line_to_byte(row);
        let end_row = (row + lines.len()).min(self.line_count());
        let end = self.text.line_to_byte(end_row);
        let mut ends_with_cr = false;
        let crlf = self.text.chunks().any(|chunk| {
            let found = chunk.contains("\r\n") || (ends_with_cr && chunk.starts_with('\n'));
            ends_with_cr = chunk.ends_with('\r');
            found
        });
        let eol = if crlf { "\r\n" } else { "\n" };
        let replacement = lines.join(eol) + if end_row < self.line_count() { eol } else { "" };
        let edit = SyntaxEdit::replace(start..end, replacement);
        let mut parser = tree_sitter::Parser::new();
        let configuration =
            crate::language::LanguageConfiguration::load(self.language, &mut parser)?;
        let ParsedEdit { text, tree, .. } = parse_edits(
            &mut parser,
            &self.text,
            &self.tree,
            &[&edit],
            None,
            cancelled,
        )?;
        let fork = Self {
            language: self.language,
            revision: self.revision,
            text,
            parser,
            tree,
            configuration,
            limits: self.limits,
            editor_cache: Default::default(),
            injection_cache: Default::default(),
        };
        fork.editor_highlight(row..(row + lines.len()).min(fork.line_count()), cancelled)
    }
}

fn indentation(line: &str, tab_size: usize) -> usize {
    let mut indent = 0;
    for ch in line.chars() {
        match ch {
            ' ' => indent += 1,
            '\t' => indent += tab_size - indent % tab_size,
            _ => break,
        }
    }
    indent
}

fn merge_dirty_ranges(ranges: &mut Vec<Range<usize>>) {
    ranges.sort_by_key(|range| range.start);
    let mut length = 0;
    for index in 0..ranges.len() {
        let range = ranges[index].clone();
        if length > 0 && range.start <= ranges[length - 1].end {
            ranges[length - 1].end = ranges[length - 1].end.max(range.end);
        } else {
            ranges[length] = range;
            length += 1;
        }
    }
    ranges.truncate(length);
    // Bound retained invalidation history while facts have no active consumer.
    // Falling back to one enclosing interval preserves correctness.
    if ranges.len() > 1024 {
        let range = ranges[0].start..ranges.last().unwrap().end;
        ranges.clear();
        ranges.push(range);
    }
}

// Cached values are derived from the caller's text. Keeping the source Tree
// alive protects node IDs, including work completed before cancellation.
#[derive(Default)]
pub(super) struct EditorCache {
    tree: Option<Tree>,
    result: Option<Arc<EditorFacts>>,
    undo: Option<UndoTree>,
    pending: HashMap<usize, Arc<NodeFacts>>,
    dirty: Vec<Range<usize>>,
    needs_tree_diff: bool,
    rows_moved: bool,
    lines: LineFoldCache,
    line_folds: Arc<Vec<EditorFold>>,
}
// The session may still own this snapshot as a delta base. Never keep an
// additional document or syntax tree alive just to accelerate undo.
struct UndoTree {
    source: Weak<EditorFacts>,
    before: Range<usize>,
    after: Range<usize>,
}

impl EditorCache {
    pub(super) fn restored_tree(&self, edits: &[&SyntaxEdit]) -> Option<Tree> {
        let [edit] = edits else { return None };
        let undo = self.undo.as_ref()?;
        if edit.range() != undo.after || edit.replacement().len() != undo.before.len() {
            return None;
        }
        let source = undo.source.upgrade()?;
        (source.text.byte_slice(undo.before.clone()) == edit.replacement())
            .then(|| source.tree.clone())
    }

    pub(super) fn apply_edits(&mut self, edits: &[&SyntaxEdit], text: &Rope, edited_tree: Tree) {
        self.needs_tree_diff = true;
        self.shift_baseline(edits, text, edited_tree);
    }

    // A checked statement already matches the shifted tree node for node.
    // Keep any earlier unverified edit pending until facts are published.
    pub(super) fn shift_baseline(&mut self, edits: &[&SyntaxEdit], text: &Rope, edited_tree: Tree) {
        self.pending.clear();
        if self.result.is_none() {
            // Legacy snapshot consumers never request editor facts. Do not retain
            // edit history or a cancelled initial cache for those documents.
            *self = Self::default();
            return;
        }
        // The first edit since publication already produced the exact shifted
        // tree. Only subsequent revisions need to shift that baseline again.
        let first = self.dirty.is_empty();
        self.undo = match (&self.result, edits) {
            (Some(source), [edit]) if first => Some(UndoTree {
                source: Arc::downgrade(source),
                before: edit.range(),
                after: edit.range().start..edit.range().start + edit.replacement().len(),
            }),
            _ => None,
        };
        if first {
            self.tree = Some(edited_tree);
        }
        for edit in edits {
            let start = point_at(text, edit.range().start);
            let end = point_at(text, edit.range().end);
            let next = super::advance_point(start, edit.replacement());
            if !first && let Some(tree) = &mut self.tree {
                tree.edit(&tree_sitter::InputEdit {
                    start_byte: edit.range().start,
                    old_end_byte: edit.range().end,
                    new_end_byte: edit.range().start + edit.replacement().len(),
                    start_position: start.into(),
                    old_end_position: end.into(),
                    new_end_position: next.into(),
                });
            }
            let shift = |offset: usize| {
                if offset < edit.range().start {
                    offset
                } else if offset < edit.range().end {
                    edit.range().start
                } else {
                    offset - edit.range().end + edit.range().start + edit.replacement().len()
                }
            };
            let new_end = edit.range().start + edit.replacement().len();
            for dirty in &mut self.dirty {
                *dirty = shift(dirty.start)..shift(dirty.end);
            }
            self.dirty.push(edit.range().start..new_end);
            self.rows_moved |= start.row != end.row || end.row != next.row;
            self.lines.apply_edit(start, end, next);
        }
        merge_dirty_ranges(&mut self.dirty);
    }
}
struct NodeFacts {
    folds: Vec<EditorFold>,
    symbols: Vec<EditorSymbol>,
    diagnostics: Vec<EditorDiagnostic>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct LineFacts {
    indent: Option<usize>,
    region: FoldingMarker,
}
impl LineFacts {
    fn new(line: &str, tab_size: usize, rules: &FoldingRules) -> Self {
        Self {
            indent: (!line.trim().is_empty()).then(|| indentation(line, tab_size)),
            region: rules.marker(line),
        }
    }
}

#[derive(Clone, Default, Eq, PartialEq)]
struct FoldState {
    stack: Vec<(usize, usize)>,
    regions: Vec<usize>,
    previous: Option<(usize, usize)>,
}
impl FoldState {
    fn shift(&mut self, edit: [usize; 6]) {
        let shift = |row: &mut usize| *row = shift_row(*row, edit);
        for (row, _) in &mut self.stack {
            shift(row);
        }
        for row in &mut self.regions {
            shift(row);
        }
        if let Some((row, _)) = &mut self.previous {
            shift(row);
        }
    }
    fn step(&mut self, row: usize, line: LineFacts, off_side: bool) -> Vec<EditorFold> {
        let mut folds = Vec::new();
        match line.region {
            FoldingMarker::End => {
                if let Some(start) = self.regions.pop() {
                    if row > start {
                        folds.push(EditorFold {
                            start_line_index: start,
                            end_line_index: row,
                            kind: Some("region"),
                        });
                    }
                }
            }
            FoldingMarker::Start => self.regions.push(row),
            FoldingMarker::None => {}
        }
        if let Some(indent) = line.indent {
            while self
                .stack
                .last()
                .is_some_and(|(_, current)| indent <= *current)
            {
                let (start, _) = self.stack.pop().unwrap();
                let end = if off_side {
                    row - 1
                } else {
                    self.previous.map_or(row - 1, |(row, _)| row)
                };
                if end > start {
                    folds.push(EditorFold {
                        start_line_index: start,
                        end_line_index: end,
                        kind: None,
                    });
                }
            }
            if let Some((start, current)) = self.previous {
                if indent > current {
                    self.stack.push((start, current));
                }
            }
            self.previous = Some((row, indent));
        }
        folds
    }
}

#[derive(Default)]
struct LineFoldCache {
    tab_size: usize,
    lines: Vec<Option<LineFacts>>,
    dirty: Vec<Range<usize>>,
    checkpoints: std::collections::BTreeMap<usize, FoldState>,
    emissions: std::collections::BTreeMap<usize, Vec<EditorFold>>,
    folds: Arc<Vec<EditorFold>>,
    rows_changed: bool,
}
impl LineFoldCache {
    fn apply_edit(&mut self, start: SyntaxPoint, end: SyntaxPoint, next: SyntaxPoint) {
        if self.lines.is_empty() {
            return;
        }
        // For line origins only zero versus nonzero column matters, so these
        // parser byte columns have the same row affinity as UTF-16 positions.
        let edit = [
            start.row,
            start.column,
            end.row,
            end.column,
            next.row,
            next.column,
        ];
        let (start, end, next) = (start.row, end.row, next.row);
        let shift = |row| shift_row(row, edit);
        for dirty in &mut self.dirty {
            *dirty = shift(dirty.start)..shift(dirty.end - 1) + 1;
        }
        self.dirty.push(start..next + 1);
        merge_dirty_ranges(&mut self.dirty);
        if end != next {
            self.rows_changed = true;
            self.lines
                .splice(start..=end, std::iter::repeat_n(None, next - start + 1));
            let checkpoints = self.checkpoints.split_off(&(start + 1));
            self.checkpoints
                .extend(checkpoints.into_iter().filter_map(|(row, mut state)| {
                    if row > start && row <= end {
                        return None;
                    }
                    state.shift(edit);
                    Some((if row > start { row - end + next } else { row }, state))
                }));
            let emissions = self.emissions.split_off(&start);
            self.emissions
                .extend(emissions.into_iter().filter_map(|(row, mut folds)| {
                    if row >= start && row <= end {
                        return None;
                    }
                    for fold in &mut folds {
                        fold.start_line_index = shift(fold.start_line_index);
                        fold.end_line_index = shift(fold.end_line_index);
                    }
                    Some((if row > end { row - end + next } else { row }, folds))
                }));
        }
    }

    fn update(
        &mut self,
        document: &SyntaxDocument,
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Arc<Vec<EditorFold>>, SyntaxError> {
        let rules = document.configuration.folding;
        if self.tab_size != tab_size || self.lines.len() != document.line_count() {
            *self = Self {
                tab_size,
                lines: vec![None; document.line_count()],
                dirty: vec![0..document.line_count()],
                rows_changed: true,
                ..Self::default()
            };
        }
        if self.dirty.is_empty() {
            return Ok(Arc::clone(&self.folds));
        }
        let dirty = self.dirty.clone();
        let mut changed = self.rows_changed;
        for range in &dirty {
            // Seek once per dirty interval; consecutive lines reuse the Rope iterator.
            for (row, line) in range.clone().zip(document.text.lines_at(range.start)) {
                if cancelled() {
                    return Err(SyntaxError::ParseCancelled);
                }
                let line: Cow<'_, str> = line.into();
                let line = LineFacts::new(line.trim_end_matches(['\r', '\n']), tab_size, rules);
                changed |= self.lines[row] != Some(line);
                self.rows_changed = changed;
                self.lines[row] = Some(line);
            }
        }
        // Preserve this flag until a successful scan, including across cancellation.
        self.rows_changed = changed;
        if !changed {
            self.dirty.clear();
            return Ok(Arc::clone(&self.folds));
        }
        let mut windows = Vec::new();
        let mut last_end = 0;
        let mut checkpoints = Vec::new();
        let mut emissions = Vec::new();
        for dirty in dirty {
            if last_end >= dirty.end {
                continue;
            }
            let (mut start, mut state) = self
                .checkpoints
                .range(..=dirty.start)
                .next_back()
                .map(|(row, state)| (*row, state.clone()))
                .unwrap_or_default();
            // A prior window can already have propagated through this edit. Its
            // stopping checkpoint is known to have the same old and new state.
            if start < last_end {
                start = last_end;
                state = self.checkpoints.get(&start).cloned().unwrap_or_default();
            }
            let mut end = document.line_count() + 1;
            for row in start..document.line_count() {
                if cancelled() {
                    return Err(SyntaxError::ParseCancelled);
                }
                if row >= dirty.end && self.checkpoints.get(&row) == Some(&state) {
                    end = row;
                    break;
                }
                // Deep region/indent stacks must not be copied at every checkpoint;
                // cap checkpoint depth so adversarial nesting stays memory-bounded.
                if row % 128 == 0 && state.stack.len() + state.regions.len() <= 128 {
                    checkpoints.push((row, state.clone()));
                }
                let line = *self.lines[row]
                    .get_or_insert_with(|| LineFacts::new(&document.line(row), tab_size, rules));
                let folds = state.step(row, line, rules.off_side());
                if !folds.is_empty() {
                    emissions.push((row, folds));
                }
            }
            if end > document.line_count() {
                let last_row = if rules.off_side() {
                    document.line_count() - 1
                } else {
                    state.previous.map_or(0, |(row, _)| row)
                };
                let folds = state
                    .stack
                    .into_iter()
                    .filter_map(|(start, _)| {
                        (last_row > start).then_some(EditorFold {
                            start_line_index: start,
                            end_line_index: last_row,
                            kind: None,
                        })
                    })
                    .collect::<Vec<_>>();
                if !folds.is_empty() {
                    emissions.push((document.line_count(), folds));
                }
            }
            windows.push(start..end);
            last_end = end;
        }
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        // Remove only recomputed windows; split_off leaves unrelated map entries
        // and suffix states intact, including between distant multi-cursor edits.
        for window in windows {
            let mut suffix = self.checkpoints.split_off(&window.end);
            drop(self.checkpoints.split_off(&window.start));
            self.checkpoints.append(&mut suffix);
            let mut suffix = self.emissions.split_off(&window.end);
            drop(self.emissions.split_off(&window.start));
            self.emissions.append(&mut suffix);
        }
        self.checkpoints.extend(checkpoints);
        self.emissions.extend(emissions);
        self.folds = Arc::new(self.emissions.values().flatten().cloned().collect());
        self.dirty.clear();
        self.rows_changed = false;
        Ok(Arc::clone(&self.folds))
    }
}

#[cfg(test)]
#[path = "editor_tests.rs"]
mod tests;

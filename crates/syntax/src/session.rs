use crate::AnalysisLimits;
use crate::DocumentRevision;
use crate::EditorFacts;
use crate::EditorFactsDelta;
use crate::SyntaxDocument;
use crate::SyntaxEdit;
use crate::SyntaxError;
use crate::SyntaxLanguage;
use crate::SyntaxSnapshot;
use crate::Utf16PositionIndex;
use crate::document::StatementUnit;
use ropey::Rope;
use std::ops::Range;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;

/// Incremental analysis of one document, with either a complete snapshot or
/// editor facts that can be requested against a previously observed revision.
pub struct SyntaxSession {
    document: SyntaxDocument,
    analysis: Analysis,
    initial_revision: DocumentRevision,
    parse_time: Duration,
}

enum Analysis {
    Complete(SyntaxSnapshot),
    Shared(FactsHistory),
}

#[derive(Default)]
struct FactsHistory {
    latest: Option<FactsBase>,
    acknowledged: Option<FactsBase>,
}

struct FactsBase {
    facts: Arc<EditorFacts>,
    edits: Vec<[usize; 6]>,
}

/// A missing base revision denotes a full result. Otherwise apply the UTF-16
/// edits to the base before applying the symbol, fold and diagnostic splices.
pub struct RevisionedFactsDelta {
    pub base_revision: Option<DocumentRevision>,
    pub edits: Vec<[usize; 6]>,
    pub delta: EditorFactsDelta,
}

impl SyntaxSession {
    pub fn open(
        language: SyntaxLanguage,
        revision: DocumentRevision,
        text: &str,
    ) -> Result<Self, SyntaxError> {
        let document = SyntaxDocument::open(language, revision, text)?;
        let analysis = Analysis::Complete(document.snapshot());
        Ok(Self {
            document,
            analysis,
            initial_revision: revision,
            parse_time: Duration::ZERO,
        })
    }

    pub fn open_shared(
        language: SyntaxLanguage,
        revision: DocumentRevision,
        text: &str,
    ) -> Result<Self, SyntaxError> {
        let started = Instant::now();
        // Shared sessions query viewport ranges on demand. Keep the smaller
        // snapshot budget for callers that materialize all facts on open.
        let limits = AnalysisLimits {
            max_document_bytes: 20 * 1024 * 1024,
            ..AnalysisLimits::default()
        };
        let document = SyntaxDocument::open_with_limits(language, revision, text, limits)?;
        Ok(Self {
            document,
            analysis: Analysis::Shared(FactsHistory::default()),
            initial_revision: revision,
            parse_time: started.elapsed(),
        })
    }

    pub fn document(&self) -> &SyntaxDocument {
        &self.document
    }
    pub fn is_incremental(&self) -> bool {
        self.document.revision() != self.initial_revision
    }
    pub fn take_parse_time(&mut self) -> Duration {
        std::mem::take(&mut self.parse_time)
    }

    pub fn snapshot(&self) -> Option<&SyntaxSnapshot> {
        match &self.analysis {
            Analysis::Complete(snapshot) => Some(snapshot),
            Analysis::Shared(_) => None,
        }
    }

    pub fn update(
        &mut self,
        revision: DocumentRevision,
        edits: &[SyntaxEdit],
    ) -> Result<(), SyntaxError> {
        self.update_cancellable(revision, edits, &|| false)
    }

    fn update_cancellable(
        &mut self,
        revision: DocumentRevision,
        edits: &[SyntaxEdit],
        cancelled: &impl Fn() -> bool,
    ) -> Result<(), SyntaxError> {
        match &mut self.analysis {
            Analysis::Complete(snapshot) => {
                *snapshot = self.document.apply_edits(revision, edits)?
            }
            Analysis::Shared(history) => {
                // Clone the Rope before the atomic edit to translate the reduced replacements
                // against the same coordinates as the consumer's previous text.
                let previous: Option<ropey::Rope> =
                    history.latest.as_ref().map(|_| self.document.text().into());
                let started = Instant::now();
                let effective = self
                    .document
                    .update_cancellable(revision, edits, cancelled)?;
                self.parse_time += started.elapsed();
                if let Some(previous) = previous {
                    history.record(previous.slice(..), &effective);
                }
            }
        }
        Ok(())
    }

    pub fn facts_delta(
        &mut self,
        tab_size: usize,
        requested: Option<(DocumentRevision, usize)>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<RevisionedFactsDelta, SyntaxError> {
        self.facts_with_units(tab_size, requested, &[], cancelled)
    }

    fn facts_with_units(
        &mut self,
        tab_size: usize,
        requested: Option<(DocumentRevision, usize)>,
        units: &[StatementUnit],
        cancelled: &impl Fn() -> bool,
    ) -> Result<RevisionedFactsDelta, SyntaxError> {
        let Analysis::Shared(history) = &mut self.analysis else {
            return Err(SyntaxError::RequiresSharedSession);
        };
        let current = self.document.facts_with_units(tab_size, units, cancelled)?;
        let matches =
            |base: &FactsBase| requested == Some((base.facts.revision(), base.facts.tab_size()));
        // A response may be lost. Keep the last base actually observed by the
        // consumer alongside the latest response until it acknowledges a newer one.
        if history.latest.as_ref().is_some_and(matches) {
            history.acknowledged = history.latest.take();
        }
        let base = history.acknowledged.as_ref().filter(|base| matches(base));
        let edits = base.map(|base| base.edits.clone()).unwrap_or_default();
        let update = RevisionedFactsDelta {
            base_revision: base.map(|base| base.facts.revision()),
            delta: current.delta(base.map(|base| base.facts.as_ref()), &edits),
            edits,
        };
        history.latest = Some(FactsBase {
            facts: current,
            edits: Vec::new(),
        });
        Ok(update)
    }
}

impl FactsHistory {
    fn record(&mut self, previous: ropey::RopeSlice<'_>, effective: &[SyntaxEdit]) {
        if self.latest.is_some() || self.acknowledged.is_some() {
            let edits = fact_edits(previous, effective);
            Self::extend(&mut self.latest, &edits);
            Self::extend(&mut self.acknowledged, &edits);
        }
    }

    fn extend(base: &mut Option<FactsBase>, edits: &[[usize; 6]]) {
        if let Some(value) = base {
            // A slow consumer gets a full snapshot when its edit history exceeds the limit.
            if value.edits.len() + edits.len() > 1024 {
                *base = None;
            } else {
                value.edits.extend_from_slice(edits);
            }
        }
    }
}

fn fact_edits(text: ropey::RopeSlice<'_>, edits: &[SyntaxEdit]) -> Vec<[usize; 6]> {
    let offsets = edits
        .iter()
        .flat_map(|edit| [edit.range().start, edit.range().end])
        .collect();
    let positions = Utf16PositionIndex::for_text(text, offsets);
    edits
        .iter()
        .map(|edit| {
            let start = positions.position(edit.range().start);
            let end = positions.position(edit.range().end);
            let rows = edit
                .replacement()
                .bytes()
                .filter(|byte| *byte == b'\n')
                .count();
            let column = edit
                .replacement()
                .rsplit('\n')
                .next()
                .unwrap()
                .encode_utf16()
                .count();
            [
                start.line_index,
                start.column_index,
                end.line_index,
                end.column_index,
                start.line_index + rows,
                if rows == 0 {
                    start.column_index + column
                } else {
                    column
                },
            ]
        })
        .collect()
}

/// Keeps the accepted source separate from the last successfully parsed tree.
/// A superseded query can abandon its fork without rolling back an acknowledged edit.
pub struct ScheduledSyntaxSession {
    parsed: SyntaxSession,
    revision: DocumentRevision,
    text: Rope,
    changes: Vec<Change>,
    // Only the current revision may reuse a successful statement proof.
    checked: Option<SyntaxDocument>,
    // A delta must start from a parsed or previously proven revision.
    highlight_base: Option<DocumentRevision>,
    // While present, the internal tree supplies positions outside these units.
    // prepare() materializes a single tree before exposing a SyntaxSession.
    units: Vec<StatementUnit>,
}

#[derive(Clone)]
struct Change {
    base: Range<usize>,
    current: Range<usize>,
}

impl ScheduledSyntaxSession {
    pub fn new(parsed: SyntaxSession) -> Self {
        Self {
            revision: parsed.document.revision(),
            text: parsed.document.text().into(),
            parsed,
            changes: Vec::new(),
            checked: None,
            highlight_base: None,
            units: Vec::new(),
        }
    }

    /// Independent parser and caches, sharing immutable Rope and tree storage.
    pub fn fork_shared(&self) -> Result<Self, SyntaxError> {
        if self.parsed.snapshot().is_some() {
            return Err(SyntaxError::RequiresSharedSession);
        }
        Ok(Self {
            parsed: SyntaxSession {
                document: self.parsed.document.fork_tree()?,
                analysis: Analysis::Shared(FactsHistory::default()),
                initial_revision: self.parsed.initial_revision,
                parse_time: Duration::ZERO,
            },
            revision: self.revision,
            text: self.text.clone(),
            changes: self.changes.clone(),
            checked: None,
            highlight_base: None,
            units: self
                .units
                .iter()
                .map(StatementUnit::fork)
                .collect::<Result<_, _>>()?,
        })
    }

    pub fn revision(&self) -> DocumentRevision {
        self.revision
    }

    /// Snapshot the latest accepted edits without preparing either syntax tree.
    pub fn text_snapshot(&self) -> Rope {
        self.text.clone()
    }

    pub fn byte_offset_at_utf16_index(&self, requested: usize) -> Option<usize> {
        let index = self.text.try_utf16_cu_to_char(requested).ok()?;
        (self.text.char_to_utf16_cu(index) == requested).then(|| self.text.char_to_byte(index))
    }

    /// Return the accepted batch for an independent structure session. Hosts
    /// may send an entire snapshot for a one-character change. Trim it before
    /// staging or charging it to the journal, including unchanged revisions.
    pub fn update_recorded(
        &mut self,
        revision: DocumentRevision,
        mut edits: Vec<SyntaxEdit>,
    ) -> Result<Vec<SyntaxEdit>, SyntaxError> {
        if let [edit] = edits.as_slice()
            && !edit.range().is_empty()
            && !edit.replacement().is_empty()
        {
            self.parsed.document.validate_batch(&self.text, &edits)?;
            if let Some(reduced) = crate::document::reduce_edit(&self.text, edit) {
                edits[0] = reduced;
            } else {
                edits.clear();
            }
        }
        self.update(revision, &edits)?;
        Ok(edits)
    }

    pub fn update(
        &mut self,
        revision: DocumentRevision,
        edits: &[SyntaxEdit],
    ) -> Result<(), SyntaxError> {
        if revision <= self.revision {
            return Err(SyntaxError::NonIncreasingRevision {
                current: self.revision,
                requested: revision,
            });
        }
        if self.parsed.snapshot().is_some() {
            self.parsed.update(revision, edits)?;
            self.text = self.parsed.document.text().into();
        } else {
            let edits = self.parsed.document.validate_batch(&self.text, edits)?;
            // Publish an already proven token edit before moving elsewhere.
            // Otherwise a later edit in a different declaration would be
            // unnecessarily combined with the previous, uncommitted one.
            if self.checked.is_some()
                && let [change] = self.changes.as_slice()
                && edits.iter().any(|e| {
                    e.range().end < change.current.start || e.range().start > change.current.end
                })
            {
                self.commit_changes(&|| false)?;
            }
            self.highlight_base = (edits.len() == 1
                && (self.changes.is_empty() || self.checked.is_some()))
            .then_some(self.revision);
            for edit in edits {
                self.stage(edit);
            }
        }
        self.checked = None;
        self.revision = revision;
        Ok(())
    }

    // Changes stay disjoint in both coordinate systems. Touching replacements
    // become one span, including edits within a previous insertion or deletion.
    fn stage(&mut self, edit: &SyntaxEdit) {
        let range = edit.range();
        let first = self
            .changes
            .partition_point(|c| c.current.end < range.start);
        let last = self
            .changes
            .partition_point(|c| c.current.start <= range.end);
        let map_gap = |index: usize, offset: usize| {
            if index == 0 {
                offset
            } else {
                let prev = &self.changes[index - 1];
                prev.base.end + (offset - prev.current.end)
            }
        };
        let mut start = range.start;
        let mut end = range.end;
        if first < last {
            start = start.min(self.changes[first].current.start);
            end = end.max(self.changes[last - 1].current.end);
        }
        let base = map_gap(first, start)..map_gap(last, end);
        let shift = |offset: usize| offset - range.len() + edit.replacement().len();
        for change in &mut self.changes[last..] {
            change.current = shift(change.current.start)..shift(change.current.end);
        }
        let current = start..shift(end);
        if base.is_empty() && current.is_empty() {
            self.changes.drain(first..last);
        } else {
            self.changes.splice(first..last, [Change { base, current }]);
        }
        let at = self.text.byte_to_char(range.start);
        self.text.remove(at..self.text.byte_to_char(range.end));
        self.text.insert(at, edit.replacement());
    }

    /// The accepted text may be ahead of the structural tree.
    pub fn line_count(&self) -> usize {
        self.text.len_lines()
    }

    pub fn is_incremental(&self) -> bool {
        self.revision != self.parsed.initial_revision
    }

    pub fn utf16_column(&self, point: crate::SyntaxPoint) -> usize {
        self.text
            .line(point.row)
            .byte_slice(..point.column)
            .len_utf16_cu()
    }

    pub fn take_parse_time(&mut self) -> Duration {
        self.parsed.take_parse_time()
    }

    fn check_statement(&mut self, cancelled: &impl Fn() -> bool) -> Result<(), SyntaxError> {
        if self.units.is_empty()
            && self.checked.is_none()
            && let [change] = self.changes.as_slice()
        {
            let started = Instant::now();
            self.checked = self.parsed.document.checked_viewport_document(
                &self.text,
                self.revision,
                change.base.clone(),
                change.current.clone(),
                cancelled,
            )?;
            self.parsed.parse_time += started.elapsed();
        }
        Ok(())
    }

    fn prepare_editor(&mut self, cancelled: &impl Fn() -> bool) -> Result<(), SyntaxError> {
        if self.parsed.snapshot().is_some() {
            return Err(SyntaxError::RequiresSharedSession);
        }
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        self.check_statement(cancelled)?;
        if self.checked.is_none() && self.revision != self.parsed.document.revision() {
            // Paired delimiters and multi-cursor edits can still lie wholly
            // within one declaration. Bound the entire span including gaps.
            if let (Some(first), Some(last)) = (self.changes.first(), self.changes.last()) {
                let base = first.base.start..last.base.end;
                let current = first.current.start..last.current.end;
                let started = Instant::now();
                let replacement = self.parsed.document.statement_unit(
                    &self.text,
                    self.revision,
                    base.clone(),
                    current.clone(),
                    &self.units,
                    cancelled,
                )?;
                self.parsed.parse_time += started.elapsed();
                if let Some((layout, unit)) = replacement {
                    if cancelled() {
                        return Err(SyntaxError::ParseCancelled);
                    }
                    // The last cancellation check precedes the entire publication.
                    // No observer may ever see a layout without its replacement.
                    unit.install(
                        &mut self.units,
                        &self.parsed.document,
                        &layout,
                        base,
                        current,
                    );
                    self.checked = Some(layout);
                    self.commit_changes(&|| false)?;
                    return Ok(());
                }
            }
            if self.units.is_empty() || self.changes.is_empty() {
                self.commit_changes(cancelled)?;
                for unit in &mut self.units {
                    unit.advance_revision(self.revision);
                }
            } else {
                self.prepare(cancelled)?;
            }
        }
        Ok(())
    }

    /// The viewport and structure paths use the same versioned statement proof.
    pub fn viewport_document(
        &mut self,
        cancelled: &impl Fn() -> bool,
    ) -> Result<ViewportDocument<'_>, SyntaxError> {
        self.prepare_editor(cancelled)?;
        // The checked tree has identical node shapes and no injections.
        // JavaScript capture predicates only inspect the captured identifier.
        // A structure reparse, skipped proof or changed line break rules out a patch.
        let changed_row = match (&self.checked, self.highlight_base, self.changes.as_slice()) {
            (Some(document), Some(base), [change])
                if document.language() == SyntaxLanguage::Javascript
                    && self.text.byte_to_line(change.current.start)
                        == self.text.byte_to_line(change.current.end)
                    && self.parsed.document.text().byte_to_line(change.base.start)
                        == self.parsed.document.text().byte_to_line(change.base.end) =>
            {
                Some((base, self.text.byte_to_line(change.current.start)))
            }
            _ => None,
        };
        Ok(ViewportDocument {
            document: self.checked.as_ref().unwrap_or(&self.parsed.document),
            units: &self.units,
            changed_row,
        })
    }

    pub fn prepare_structure(&mut self, cancelled: &impl Fn() -> bool) -> Result<(), SyntaxError> {
        self.prepare_editor(cancelled)?;
        self.commit_changes(cancelled)
    }

    pub fn facts_delta(
        &mut self,
        tab_size: usize,
        requested: Option<(DocumentRevision, usize)>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<RevisionedFactsDelta, SyntaxError> {
        self.prepare_structure(cancelled)?;
        self.parsed
            .facts_with_units(tab_size, requested, &self.units, cancelled)
    }

    /// The duration covers the query alone, excluding tree preparation.
    pub fn query_viewport(
        &mut self,
        ranges: &[Range<usize>],
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
    ) -> Result<(Vec<crate::EditorRow>, Vec<crate::EditorBracket>, Duration), SyntaxError> {
        let doc = self.viewport_document(cancelled)?;
        let queried = Instant::now();
        let (rows, brackets) = doc.editor_viewport(ranges, tab_size, cancelled)?;
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        Ok((rows, brackets, queried.elapsed()))
    }

    pub fn prepare(
        &mut self,
        cancelled: &impl Fn() -> bool,
    ) -> Result<&mut SyntaxSession, SyntaxError> {
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        if !self.units.is_empty() {
            let started = Instant::now();
            let edits = self.pending_edits();
            let previous: Rope = self.parsed.document.text().into();
            self.parsed
                .document
                .materialize(self.revision, &edits, cancelled)?;
            if let Analysis::Shared(history) = &mut self.parsed.analysis {
                history.record(previous.slice(..), &edits);
            }
            self.parsed.parse_time += started.elapsed();
            self.units.clear();
            self.changes.clear();
            return Ok(&mut self.parsed);
        }
        self.check_statement(cancelled)?;
        self.commit_changes(cancelled)?;
        Ok(&mut self.parsed)
    }

    fn pending_edits(&self) -> Vec<SyntaxEdit> {
        self.changes
            .iter()
            // The consumer applies UTF-16 replacements in descending order.
            .rev()
            .map(|change| {
                SyntaxEdit::replace(
                    change.base.clone(),
                    self.text.byte_slice(change.current.clone()).to_string(),
                )
            })
            .collect()
    }

    fn commit_changes(&mut self, cancelled: &impl Fn() -> bool) -> Result<(), SyntaxError> {
        if self.revision != self.parsed.document.revision() {
            let edits = self.pending_edits();
            if cancelled() {
                return Err(SyntaxError::ParseCancelled);
            }
            if let Some(checked) = self.checked.take() {
                let Analysis::Shared(history) = &mut self.parsed.analysis else {
                    return Err(SyntaxError::RequiresSharedSession);
                };
                history.record(self.parsed.document.text(), &edits);
                self.parsed
                    .document
                    .commit_checked_statement(checked, &edits);
            } else {
                self.parsed
                    .update_cancellable(self.revision, &edits, cancelled)?;
            }
            self.changes.clear();
            self.text = self.parsed.document.text().into();
        }
        Ok(())
    }
}

pub struct ViewportDocument<'a> {
    document: &'a SyntaxDocument,
    units: &'a [StatementUnit],
    changed_row: Option<(DocumentRevision, usize)>,
}

/// Visible captures, optionally relative to a predecessor, and complete bracket guides.
pub struct ViewportHighlights {
    pub base_revision: Option<DocumentRevision>,
    pub rows: Vec<crate::EditorRow>,
    pub brackets: Vec<crate::EditorBracket>,
}

impl ViewportDocument<'_> {
    pub fn editor_viewport_since(
        &self,
        ranges: &[Range<usize>],
        tab_size: usize,
        base: Option<DocumentRevision>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<ViewportHighlights, SyntaxError> {
        if let Some((previous, row)) = self.changed_row
            && base == Some(previous)
            && let [range] = ranges
            && range.contains(&row)
        {
            return Ok(ViewportHighlights {
                base_revision: base,
                rows: self.document.editor_highlight(row..row + 1, cancelled)?,
                brackets: self.document.editor_brackets(ranges, tab_size, cancelled)?,
            });
        }
        let (rows, brackets) = self.editor_viewport(ranges, tab_size, cancelled)?;
        Ok(ViewportHighlights {
            base_revision: None,
            rows,
            brackets,
        })
    }

    pub fn editor_viewport(
        &self,
        ranges: &[Range<usize>],
        tab_size: usize,
        cancelled: &impl Fn() -> bool,
    ) -> Result<(Vec<crate::EditorRow>, Vec<crate::EditorBracket>), SyntaxError> {
        StatementUnit::viewport(self.units, self.document, ranges, tab_size, cancelled)
    }
}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;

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
        let Analysis::Shared(history) = &mut self.analysis else {
            return Err(SyntaxError::RequiresSharedSession);
        };
        let current = self.document.editor_facts(tab_size, cancelled)?;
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
}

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
        }
    }

    pub fn revision(&self) -> DocumentRevision {
        self.revision
    }

    pub fn byte_offset_at_utf16_index(&self, requested: usize) -> Option<usize> {
        let index = self.text.try_utf16_cu_to_char(requested).ok()?;
        (self.text.char_to_utf16_cu(index) == requested).then(|| self.text.char_to_byte(index))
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
            for edit in self.parsed.document.validate_batch(&self.text, edits)? {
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
        self.changes.splice(
            first..last,
            [Change {
                base,
                current: start..shift(end),
            }],
        );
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
        if self.checked.is_none()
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

    /// Prepare just the tree required for the requested rows. A checked tree
    /// does not publish facts or advance their consumer's acknowledged base.
    pub fn viewport_document(
        &mut self,
        cancelled: &impl Fn() -> bool,
    ) -> Result<&SyntaxDocument, SyntaxError> {
        if self.parsed.snapshot().is_some() {
            return Err(SyntaxError::RequiresSharedSession);
        }
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        self.check_statement(cancelled)?;
        if self.checked.is_none() {
            self.commit_changes(cancelled)?;
        }
        Ok(self.checked.as_ref().unwrap_or(&self.parsed.document))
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
        self.check_statement(cancelled)?;
        self.commit_changes(cancelled)?;
        Ok(&mut self.parsed)
    }

    fn commit_changes(&mut self, cancelled: &impl Fn() -> bool) -> Result<(), SyntaxError> {
        if self.revision != self.parsed.document.revision() {
            let edits = self
                .changes
                .iter()
                .map(|change| {
                    SyntaxEdit::replace(
                        change.base.clone(),
                        self.text.byte_slice(change.current.clone()).to_string(),
                    )
                })
                .collect::<Vec<_>>();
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
                    .commit_checked_statement(checked, &edits[0]);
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

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;

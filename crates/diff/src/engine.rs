use std::borrow::Cow;
use std::hash::Hash;

use crate::inline;
use crate::model::{
    DiffDocument, DiffHunk, DiffLine, DiffRow, DiffRowKind, DiffStatistics, LineEnding,
};
use crate::myers::{self, Edit};
use crate::{
    CaseSensitivity, DiffError, DiffLimits, DiffOptions, DiffSide, InlineDiffMode,
    LineEndingPolicy, WhitespacePolicy,
};

/// Cancellation probe observed throughout line and inline Myers searches.
///
/// Implementations should make `is_cancelled` cheap, thread-safe, and monotonic for the lifetime
/// of one computation. The engine never owns or resets the cancellation source.
pub trait DiffCancellation: Send + Sync {
    fn is_cancelled(&self) -> bool;
}

/// Cancellation source used by synchronous callers that do not need interruption.
#[derive(Clone, Copy, Debug, Default)]
pub struct NeverCancel;

impl DiffCancellation for NeverCancel {
    fn is_cancelled(&self) -> bool {
        false
    }
}

/// Reusable immutable diff policy.
#[derive(Clone, Copy, Debug, Default)]
pub struct DiffEngine {
    options: DiffOptions,
}

impl DiffEngine {
    pub const fn new(options: DiffOptions) -> Self {
        Self { options }
    }

    pub const fn options(self) -> DiffOptions {
        self.options
    }

    pub fn compute(&self, original: &str, modified: &str) -> Result<DiffDocument, DiffError> {
        self.compute_cancellable(original, modified, &NeverCancel)
    }

    /// Applies the same bounded line matching as `compute`, without building display data.
    pub fn statistics(&self, original: &str, modified: &str) -> Result<DiffStatistics, DiffError> {
        validate_text(original, DiffSide::Original, self.options)?;
        validate_text(modified, DiffSide::Modified, self.options)?;
        let (_, _, counts) = match_lines(original, modified, self.options, &NeverCancel)?;
        Ok(counts)
    }

    pub fn compute_cancellable(
        &self,
        original: &str,
        modified: &str,
        cancellation: &dyn DiffCancellation,
    ) -> Result<DiffDocument, DiffError> {
        validate_text(original, DiffSide::Original, self.options)?;
        validate_text(modified, DiffSide::Modified, self.options)?;
        compute_valid_text(original, modified, self.options, cancellation)
    }

    pub fn compute_bytes(
        &self,
        original: &[u8],
        modified: &[u8],
    ) -> Result<DiffDocument, DiffError> {
        self.compute_bytes_cancellable(original, modified, &NeverCancel)
    }

    pub fn compute_bytes_cancellable(
        &self,
        original: &[u8],
        modified: &[u8],
        cancellation: &dyn DiffCancellation,
    ) -> Result<DiffDocument, DiffError> {
        validate_bytes(original, DiffSide::Original, self.options)?;
        validate_bytes(modified, DiffSide::Modified, self.options)?;
        let original = std::str::from_utf8(original).map_err(|_| DiffError::InvalidUtf8 {
            side: DiffSide::Original,
        })?;
        let modified = std::str::from_utf8(modified).map_err(|_| DiffError::InvalidUtf8 {
            side: DiffSide::Modified,
        })?;
        compute_valid_text(original, modified, self.options, cancellation)
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct SourceLine<'a> {
    text: &'a str,
    ending: LineEnding,
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct ComparisonKey<'a> {
    text: Cow<'a, str>,
    ending: Option<LineEnding>,
}

fn compute_valid_text(
    original: &str,
    modified: &str,
    options: DiffOptions,
    cancellation: &dyn DiffCancellation,
) -> Result<DiffDocument, DiffError> {
    let (old_lines, new_lines, edits) = match_lines(original, modified, options, cancellation)?;
    let rows = map_rows(edits, &old_lines, &new_lines, options, cancellation)?;
    let hunks = group_hunks(&rows, options.context_lines());
    Ok(DiffDocument::new(
        rows,
        hunks,
        old_lines.len(),
        new_lines.len(),
    ))
}

/// Both results compare the same keys under the same budget. Statistics need
/// only the distance; display rows also need the exact alignment.
trait LineComparison: Sized {
    fn compare<T: Eq + Hash>(
        old: &[T],
        new: &[T],
        limits: DiffLimits,
        cancellation: &dyn DiffCancellation,
    ) -> Result<Self, DiffError>;
}

impl LineComparison for DiffStatistics {
    fn compare<T: Eq + Hash>(
        old: &[T],
        new: &[T],
        limits: DiffLimits,
        cancellation: &dyn DiffCancellation,
    ) -> Result<Self, DiffError> {
        let distance = myers::distance(old, new, limits, cancellation)?;
        let equal = (old.len() + new.len() - distance) / 2;
        Ok(Self {
            additions: new.len() - equal,
            deletions: old.len() - equal,
        })
    }
}

impl LineComparison for Vec<Edit> {
    fn compare<T: Eq + Hash>(
        old: &[T],
        new: &[T],
        limits: DiffLimits,
        cancellation: &dyn DiffCancellation,
    ) -> Result<Self, DiffError> {
        myers::edits(old, new, limits, cancellation)
    }
}

fn match_lines<'a, R: LineComparison>(
    original: &'a str,
    modified: &'a str,
    options: DiffOptions,
    cancellation: &dyn DiffCancellation,
) -> Result<(Vec<SourceLine<'a>>, Vec<SourceLine<'a>>, R), DiffError> {
    if cancellation.is_cancelled() {
        return Err(DiffError::Cancelled);
    }
    let limit = options.limits().max_lines_per_side();
    let old_lines = split_lines(original, DiffSide::Original, limit, cancellation)?;
    let new_lines = split_lines(modified, DiffSide::Modified, limit, cancellation)?;

    let result = if options.whitespace() == WhitespacePolicy::Exact
        && options.case_sensitivity() == CaseSensitivity::Sensitive
        && options.line_endings() == LineEndingPolicy::Sensitive
    {
        R::compare(&old_lines, &new_lines, options.limits(), cancellation)?
    } else {
        let old_keys = comparison_keys(&old_lines, options, cancellation)?;
        let new_keys = comparison_keys(&new_lines, options, cancellation)?;
        R::compare(&old_keys, &new_keys, options.limits(), cancellation)?
    };
    Ok((old_lines, new_lines, result))
}

fn validate_text(text: &str, side: DiffSide, options: DiffOptions) -> Result<(), DiffError> {
    validate_bytes(text.as_bytes(), side, options)
}

fn validate_bytes(bytes: &[u8], side: DiffSide, options: DiffOptions) -> Result<(), DiffError> {
    let limit = options.limits().max_input_bytes_per_side();
    if bytes.len() > limit {
        return Err(DiffError::InputTooLarge {
            side,
            actual: bytes.len(),
            limit,
        });
    }
    if memchr::memchr(0, bytes).is_some() {
        return Err(DiffError::BinaryInput { side });
    }
    Ok(())
}

fn split_lines<'a>(
    text: &'a str,
    side: DiffSide,
    limit: usize,
    cancellation: &dyn DiffCancellation,
) -> Result<Vec<SourceLine<'a>>, DiffError> {
    const CHUNK_BYTES: usize = 4096;
    let bytes = text.as_bytes();
    let mut lines = Vec::new();
    // Count through EOF for the diagnostic, retaining at most the accepted lines.
    let mut actual = 0;
    let mut push_line = |text, ending| {
        actual += 1;
        if actual <= limit {
            lines.push(SourceLine { text, ending });
        }
    };
    let mut start = 0;
    for (chunk_index, chunk) in bytes.chunks(CHUNK_BYTES).enumerate() {
        if cancellation.is_cancelled() {
            return Err(DiffError::Cancelled);
        }
        let base = chunk_index * CHUNK_BYTES;
        let chunk_end = base + chunk.len();
        // A CR at the preceding chunk's end may already have consumed this chunk's first LF.
        let mut cursor = start.max(base);
        while cursor < chunk_end {
            // Empty lines need no search. Consume CRLF together to skip its second delimiter.
            let end = if matches!(bytes[cursor], b'\r' | b'\n') {
                cursor
            } else if let Some(offset) = memchr::memchr2(b'\r', b'\n', &bytes[cursor..chunk_end]) {
                cursor + offset
            } else {
                break;
            };
            let (ending, width) = if bytes[end] == b'\n' {
                (LineEnding::Lf, 1)
            } else if bytes.get(end + 1) == Some(&b'\n') {
                (LineEnding::CrLf, 2)
            } else {
                (LineEnding::Cr, 1)
            };
            push_line(&text[start..end], ending);
            start = end + width;
            cursor = start;
        }
    }
    if start < text.len() {
        push_line(&text[start..], LineEnding::None);
    }
    if actual > limit {
        return Err(DiffError::TooManyLines {
            side,
            actual,
            limit,
        });
    }
    Ok(lines)
}

fn comparison_keys<'a>(
    lines: &[SourceLine<'a>],
    options: DiffOptions,
    cancellation: &dyn DiffCancellation,
) -> Result<Vec<ComparisonKey<'a>>, DiffError> {
    lines
        .iter()
        .enumerate()
        .map(|(index, line)| {
            if index & 1023 == 0 && cancellation.is_cancelled() {
                return Err(DiffError::Cancelled);
            }
            let text = match options.whitespace() {
                WhitespacePolicy::Exact => Cow::Borrowed(line.text),
                WhitespacePolicy::TrimEdges => Cow::Borrowed(line.text.trim()),
                WhitespacePolicy::CollapseRuns => {
                    Cow::Owned(line.text.split_whitespace().collect::<Vec<_>>().join(" "))
                }
            };
            let text = match options.case_sensitivity() {
                CaseSensitivity::Sensitive => text,
                CaseSensitivity::Insensitive => Cow::Owned(text.to_lowercase()),
            };
            Ok(ComparisonKey {
                text,
                ending: match options.line_endings() {
                    LineEndingPolicy::Sensitive => Some(line.ending),
                    LineEndingPolicy::Ignore => None,
                },
            })
        })
        .collect()
}

fn map_rows(
    edits: Vec<Edit>,
    old: &[SourceLine<'_>],
    new: &[SourceLine<'_>],
    options: DiffOptions,
    cancellation: &dyn DiffCancellation,
) -> Result<Vec<DiffRow>, DiffError> {
    let mut rows = Vec::with_capacity(edits.len());
    let mut index = 0;
    while index < edits.len() {
        let run_start = index;
        while index < edits.len() && !matches!(edits[index], Edit::Equal { .. }) {
            index += 1;
        }
        if run_start == index {
            let Edit::Equal {
                old: old_index,
                new: new_index,
            } = edits[index]
            else {
                unreachable!()
            };
            rows.push(DiffRow::new(
                DiffRowKind::Context,
                Some(diff_line(old_index, &old[old_index])),
                Some(diff_line(new_index, &new[new_index])),
                Vec::new(),
            ));
            index += 1;
            continue;
        }

        let removed = edits[run_start..index]
            .iter()
            .filter_map(|edit| match edit {
                Edit::Delete { old } => Some(*old),
                _ => None,
            })
            .collect::<Vec<_>>();
        let added = edits[run_start..index]
            .iter()
            .filter_map(|edit| match edit {
                Edit::Insert { new } => Some(*new),
                _ => None,
            })
            .collect::<Vec<_>>();
        let paired = removed.len().min(added.len());
        for pair in 0..paired {
            let old_line = &old[removed[pair]];
            let new_line = &new[added[pair]];
            let inline_changes = match options.inline() {
                InlineDiffMode::Disabled => Vec::new(),
                InlineDiffMode::Grapheme => inline::changes(
                    &old_line.text,
                    &new_line.text,
                    options.limits(),
                    cancellation,
                )?,
            };
            rows.push(DiffRow::new(
                DiffRowKind::Modified,
                Some(diff_line(removed[pair], old_line)),
                Some(diff_line(added[pair], new_line)),
                inline_changes,
            ));
        }
        for old_index in removed.into_iter().skip(paired) {
            rows.push(DiffRow::new(
                DiffRowKind::Removed,
                Some(diff_line(old_index, &old[old_index])),
                None,
                Vec::new(),
            ));
        }
        for new_index in added.into_iter().skip(paired) {
            rows.push(DiffRow::new(
                DiffRowKind::Added,
                None,
                Some(diff_line(new_index, &new[new_index])),
                Vec::new(),
            ));
        }
    }
    Ok(rows)
}

fn diff_line(index: usize, source: &SourceLine<'_>) -> DiffLine {
    DiffLine::new(index + 1, source.text.to_owned(), source.ending)
}

fn group_hunks(rows: &[DiffRow], context_lines: usize) -> Vec<DiffHunk> {
    let mut changes = rows
        .iter()
        .enumerate()
        .filter_map(|(index, row)| (row.kind() != DiffRowKind::Context).then_some(index));
    let Some(first_change) = changes.next() else {
        return Vec::new();
    };
    let mut hunks = Vec::new();
    let context_end = |change: usize| (change + 1).saturating_add(context_lines).min(rows.len());
    let mut start = first_change.saturating_sub(context_lines);
    let mut end = context_end(first_change);
    for change in changes {
        let next_start = change.saturating_sub(context_lines);
        if next_start > end {
            hunks.push(hunk(rows, start, end));
            start = next_start;
        }
        end = context_end(change);
    }
    hunks.push(hunk(rows, start, end));
    hunks
}

fn hunk(rows: &[DiffRow], start: usize, end: usize) -> DiffHunk {
    let old_count = rows[start..end]
        .iter()
        .filter(|row| row.old_line().is_some())
        .count();
    let new_count = rows[start..end]
        .iter()
        .filter(|row| row.new_line_number().is_some())
        .count();
    let old_start = side_start(rows, start, end, DiffRow::old_line);
    let new_start = side_start(rows, start, end, DiffRow::new_line_number);
    DiffHunk::new(start, end, old_start, old_count, new_start, new_count)
}

fn side_start(
    rows: &[DiffRow],
    start: usize,
    end: usize,
    line_number: fn(&DiffRow) -> Option<usize>,
) -> usize {
    rows[start..end]
        .iter()
        .find_map(line_number)
        .or_else(|| rows[..start].iter().rev().find_map(line_number))
        .unwrap_or(0)
}

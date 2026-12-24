use crate::Error;
use crate::SourceIndex;
use crate::Utf16Range;
use crate::check_source_size;
use serde::Deserialize;
use serde::Serialize;

const MAX_TRANSACTION_EDITS: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TextEdit {
    pub range: Utf16Range,
    pub text: String,
}

/// All edit ranges address the source at expected_revision, not intermediate text.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Transaction {
    pub expected_revision: u32,
    pub edits: Vec<TextEdit>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Edit,
    Undo,
    Redo,
    External,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Change {
    pub revision: u32,
    pub changed: bool,
    pub kind: ChangeKind,
    /// Applied edits in ascending order, with ranges in the preceding revision.
    pub edits: Vec<TextEdit>,
}

pub struct PreparedEdit {
    pub range: std::ops::Range<usize>,
    pub forward: TextEdit,
}

/// Validate the entire batch before mutation and omit replacements that preserve the source.
pub fn prepare_edits(source: &str, mut edits: Vec<TextEdit>) -> Result<Vec<PreparedEdit>, Error> {
    if edits.len() > MAX_TRANSACTION_EDITS {
        return Err(Error::TooManyEdits {
            count: edits.len(),
            limit: MAX_TRANSACTION_EDITS,
        });
    }
    let index = SourceIndex::new(source)?;
    edits.sort_by_key(|edit| (edit.range.start, edit.range.end));
    let mut prepared = Vec::new();
    let mut previous: Option<Utf16Range> = None;
    let mut next_len = source.len();
    for forward in edits {
        let range = index.byte_range(forward.range)?;
        if previous.is_some_and(|prior| {
            forward.range.start < prior.end || forward.range.start == prior.start
        }) {
            return Err(Error::OverlappingEdits);
        }
        previous = Some(forward.range);
        if source[range.clone()] == forward.text {
            continue;
        }
        next_len -= range.len();
        next_len = next_len
            .checked_add(forward.text.len())
            .ok_or(Error::SourceTooLarge {
                bytes: usize::MAX,
                limit: crate::MAX_SOURCE_BYTES,
            })?;
        prepared.push(PreparedEdit { range, forward });
    }
    check_source_size(next_len)?;
    Ok(prepared)
}

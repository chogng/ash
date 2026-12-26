//! Share an immutable revision between the connection, manager and LSP route.
//! Index only documents that receive edits. Flatten an edited rope once, on demand.
use std::sync::{Arc, OnceLock, Weak};

use lsp_types::{Position, PositionEncodingKind, Range, TextDocumentContentChangeEvent};
use ropey::Rope;

use crate::document::incremental_change;

#[derive(Debug)]
pub struct Utf16Edit {
    pub start: usize,
    pub end: usize,
    pub text: String,
}

#[derive(Clone, Debug)]
pub struct DocumentText(Arc<Revision>);

#[derive(Debug)]
struct Revision {
    flat: OnceLock<String>,
    indexed: OnceLock<Rope>,
    // Ropey's LF line index differs from LSP for isolated CRs.
    needs_diff: bool,
    changes: Option<(Weak<Revision>, Vec<Replacement>)>,
}

#[derive(Debug)]
struct Replacement {
    utf16: Range,
    utf8: Range,
    text: String,
}

impl PartialEq for DocumentText {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0) || self.as_str() == other.as_str()
    }
}

impl Eq for DocumentText {}

impl DocumentText {
    pub fn new(text: String) -> Self {
        Self(Arc::new(Revision {
            needs_diff: has_lone_cr(&text),
            flat: OnceLock::from(text),
            indexed: OnceLock::new(),
            changes: None,
        }))
    }

    pub fn as_str(&self) -> &str {
        self.0.flat.get_or_init(|| {
            self.0
                .indexed
                .get()
                .expect("edited text has a rope")
                .to_string()
        })
    }

    /// Each edit is relative to the preceding result. Reject the entire batch
    /// on invalid boundaries or overflow, leaving the acknowledged base intact.
    pub fn edited(&self, edits: Vec<Utf16Edit>, limit: usize) -> Option<Self> {
        if edits.is_empty() {
            return None;
        }
        let mut next = self
            .0
            .indexed
            .get_or_init(|| Rope::from_str(self.as_str()))
            .clone();
        let mut replacements = Vec::with_capacity(edits.len());
        let mut needs_diff = self.0.needs_diff;
        for edit in edits {
            if edit.start > edit.end || edit.end > next.len_utf16_cu() {
                return None;
            }
            let start = next.utf16_cu_to_char(edit.start);
            let end = next.utf16_cu_to_char(edit.end);
            if next.char_to_utf16_cu(start) != edit.start || next.char_to_utf16_cu(end) != edit.end
            {
                return None;
            }
            let retained = next.len_bytes() - (next.char_to_byte(end) - next.char_to_byte(start));
            if retained.checked_add(edit.text.len())? > limit {
                return None;
            }
            needs_diff |=
                splits_crlf(&next, start) || splits_crlf(&next, end) || has_lone_cr(&edit.text);
            let (from16, from8) = positions(&next, start, edit.start);
            let (to16, to8) = positions(&next, end, edit.end);
            next.remove(start..end);
            next.insert(start, &edit.text);

            replacements.push(Replacement {
                utf16: Range::new(from16, to16),
                utf8: Range::new(from8, to8),
                text: edit.text,
            });
        }
        Some(Self(Arc::new(Revision {
            flat: OnceLock::new(),
            indexed: OnceLock::from(next),
            needs_diff,
            changes: (!needs_diff).then(|| (Arc::downgrade(&self.0), replacements)),
        })))
    }

    pub(crate) fn changes_since(
        &self,
        previous: &Self,
        encoding: &PositionEncodingKind,
    ) -> Vec<TextDocumentContentChangeEvent> {
        // A failed write or replay may leave the router on a different base.
        // A weak identity check avoids retaining the whole document history.
        if let Some((base, edits)) = &self.0.changes
            && base.ptr_eq(&Arc::downgrade(&previous.0))
        {
            return edits
                .iter()
                .map(|edit| TextDocumentContentChangeEvent {
                    range: Some(if *encoding == PositionEncodingKind::UTF8 {
                        edit.utf8
                    } else {
                        edit.utf16
                    }),
                    range_length: None,
                    text: edit.text.clone(),
                })
                .collect();
        }
        vec![incremental_change(
            previous.as_str(),
            self.as_str(),
            encoding,
        )]
    }
}

fn has_lone_cr(text: &str) -> bool {
    let bytes = text.as_bytes();
    memchr::memchr_iter(b'\r', bytes).any(|i| bytes.get(i + 1) != Some(&b'\n'))
}

fn splits_crlf(text: &Rope, index: usize) -> bool {
    index > 0 && text.get_char(index - 1) == Some('\r') && text.get_char(index) == Some('\n')
}

fn positions(text: &Rope, char_index: usize, utf16: usize) -> (Position, Position) {
    let line = text.char_to_line(char_index);
    let start = text.line_to_char(line);
    (
        Position::new(line as u32, (utf16 - text.char_to_utf16_cu(start)) as u32),
        Position::new(
            line as u32,
            (text.char_to_byte(char_index) - text.char_to_byte(start)) as u32,
        ),
    )
}

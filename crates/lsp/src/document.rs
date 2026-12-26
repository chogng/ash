use lsp_types::{
    Position, PositionEncodingKind, Range, TextDocumentContentChangeEvent,
    TextDocumentSyncCapability, TextDocumentSyncKind,
};

use crate::LanguageServerError;

/// Monotonic version assigned to one open text document.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct DocumentVersion(i32);

impl DocumentVersion {
    pub const INITIAL: Self = Self(1);

    pub const fn value(self) -> i32 {
        self.0
    }

    pub(crate) fn next(self) -> Result<Self, LanguageServerError> {
        self.0
            .checked_add(1)
            .map(Self)
            .ok_or(LanguageServerError::DocumentVersionOverflow)
    }
}

/// Change representation selected for one `textDocument/didChange` notification.
#[derive(Clone, Debug)]
pub enum DocumentChange {
    Full(String),
    Incremental(Vec<TextDocumentContentChangeEvent>),
}

/// Compare against the last text sent to this server. Coalesced editor revisions may
/// contain multiple edits, so replace the single span enclosing all of them.
pub(crate) fn incremental_change(
    old: &str,
    new: &str,
    encoding: &PositionEncodingKind,
) -> TextDocumentContentChangeEvent {
    // Compare equal blocks with slice equality, then resolve the first
    // differing byte. Never interpret intermediate block boundaries as UTF-8.
    let prefix = common_bytes::<false>(old.as_bytes(), new.as_bytes());
    let mut start = old.floor_char_boundary(prefix);
    if splits_crlf(old, start) || splits_crlf(new, start) {
        start -= 1;
    }
    let suffix = common_bytes::<true>(&old.as_bytes()[start..], &new.as_bytes()[start..]);
    let mut end = old.ceil_char_boundary(old.len() - suffix);
    let mut new_end = new.len() - (old.len() - end);
    if splits_crlf(old, end) || splits_crlf(new, new_end) {
        end += 1;
        new_end += 1;
    }

    let from = advance(Position::default(), &old[..start], encoding);
    let to = advance(from, &old[start..end], encoding);
    TextDocumentContentChangeEvent {
        range: Some(Range::new(from, to)),
        range_length: None,
        text: new[start..new_end].to_owned(),
    }
}

fn common_bytes<const REVERSE: bool>(a: &[u8], b: &[u8]) -> usize {
    const BLOCK: usize = 1024;
    if REVERSE {
        let matched = a
            .rchunks_exact(BLOCK)
            .zip(b.rchunks_exact(BLOCK))
            .take_while(|(a, b)| a == b)
            .count()
            * BLOCK;
        matched
            + a[..a.len() - matched]
                .iter()
                .rev()
                .zip(b[..b.len() - matched].iter().rev())
                .take_while(|(a, b)| a == b)
                .count()
    } else {
        let matched = a
            .chunks_exact(BLOCK)
            .zip(b.chunks_exact(BLOCK))
            .take_while(|(a, b)| a == b)
            .count()
            * BLOCK;
        matched
            + a[matched..]
                .iter()
                .zip(&b[matched..])
                .take_while(|(a, b)| a == b)
                .count()
    }
}

fn splits_crlf(text: &str, offset: usize) -> bool {
    text[..offset].ends_with('\r') && text[offset..].starts_with('\n')
}

fn advance(mut position: Position, text: &str, encoding: &PositionEncodingKind) -> Position {
    let mut line_start = 0;
    let bytes = text.as_bytes();
    if memchr::memchr(b'\r', bytes).is_none() {
        if let Some(last) = memchr::memrchr(b'\n', bytes) {
            line_start = last + 1;
            position.line += memchr::memchr_iter(b'\n', bytes).count() as u32;
            position.character = 0;
        }
    } else {
        for index in memchr::memchr2_iter(b'\r', b'\n', bytes) {
            if bytes[index] == b'\n' || bytes.get(index + 1) != Some(&b'\n') {
                position.line += 1;
                position.character = 0;
                line_start = index + 1;
            }
        }
    }
    let tail = &text[line_start..];
    position.character += if *encoding == PositionEncodingKind::UTF8 {
        tail.len()
    } else {
        tail.encode_utf16().count()
    } as u32;
    position
}

/// Saved-text payload selected by a caller.
#[derive(Clone, Copy, Debug)]
pub enum DocumentSave<'a> {
    WithoutText,
    WithText(&'a str),
}

/// Change synchronization negotiated with a language server.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DocumentChangeSync {
    None,
    Full,
    Incremental,
}

/// Save synchronization negotiated with a language server.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DocumentSaveSync {
    None,
    WithoutText,
    IncludeText,
}

/// Immutable document synchronization contract derived from server capabilities.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DocumentSyncPolicy {
    pub open_close: bool,
    pub change: DocumentChangeSync,
    pub save: DocumentSaveSync,
}

impl Default for DocumentSyncPolicy {
    fn default() -> Self {
        Self {
            open_close: false,
            change: DocumentChangeSync::None,
            save: DocumentSaveSync::None,
        }
    }
}

impl DocumentSyncPolicy {
    pub(crate) fn from_capability(capability: Option<&TextDocumentSyncCapability>) -> Self {
        match capability {
            None => Self::default(),
            Some(TextDocumentSyncCapability::Kind(kind)) => Self {
                open_close: *kind != TextDocumentSyncKind::NONE,
                change: change_sync(*kind),
                save: DocumentSaveSync::None,
            },
            Some(TextDocumentSyncCapability::Options(options)) => {
                let save = match options.save.as_ref() {
                    None => DocumentSaveSync::None,
                    Some(lsp_types::TextDocumentSyncSaveOptions::Supported(false)) => {
                        DocumentSaveSync::None
                    }
                    Some(lsp_types::TextDocumentSyncSaveOptions::Supported(true)) => {
                        DocumentSaveSync::WithoutText
                    }
                    Some(lsp_types::TextDocumentSyncSaveOptions::SaveOptions(options)) => {
                        if options.include_text == Some(true) {
                            DocumentSaveSync::IncludeText
                        } else {
                            DocumentSaveSync::WithoutText
                        }
                    }
                };
                Self {
                    open_close: options.open_close.unwrap_or(false),
                    change: options
                        .change
                        .map(change_sync)
                        .unwrap_or(DocumentChangeSync::None),
                    save,
                }
            }
        }
    }
}

fn change_sync(kind: TextDocumentSyncKind) -> DocumentChangeSync {
    if kind == TextDocumentSyncKind::FULL {
        DocumentChangeSync::Full
    } else if kind == TextDocumentSyncKind::INCREMENTAL {
        DocumentChangeSync::Incremental
    } else {
        DocumentChangeSync::None
    }
}

#[derive(Debug)]
pub(crate) struct OpenDocument {
    pub(crate) version: DocumentVersion,
}

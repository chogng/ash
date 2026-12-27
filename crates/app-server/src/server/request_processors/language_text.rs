//! Keep the shared byte limit out of the async dispatcher's codegen unit.
//! These synchronous calls borrow the host's snapshots and authorized filesystem.

use super::LanguageDocumentSnapshots;
use super::RpcError;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::language::LanguageDocumentEditDto;
use ash_lsp_manager::LanguageDocumentRevision;
use ash_lsp_manager::LspDocumentSnapshot;
use ash_lsp_manager::Utf16Edit;
use std::path::Path;

pub(super) const MAX_LANGUAGE_TARGET_BYTES: usize = 10 * 1024 * 1024;

#[inline(never)]
pub(super) fn validate_edit_size(edits: &[LanguageDocumentEditDto]) -> Result<(), RpcError> {
    validate_text_size(edits.iter().map(|edit| edit.text.len()).sum())
}

#[inline(never)]
pub(super) fn validate_text_size(bytes: usize) -> Result<(), RpcError> {
    if bytes > MAX_LANGUAGE_TARGET_BYTES {
        return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
    }
    Ok(())
}

#[inline(never)]
pub(super) fn apply_document_edits(
    base: &LspDocumentSnapshot,
    revision: LanguageDocumentRevision,
    edits: Vec<LanguageDocumentEditDto>,
) -> Option<LspDocumentSnapshot> {
    let edits = edits
        .into_iter()
        .map(|edit| Utf16Edit {
            start: edit.start_offset as usize,
            end: edit.end_offset as usize,
            text: edit.text,
        })
        .collect();
    base.edited(revision, edits, MAX_LANGUAGE_TARGET_BYTES)
}

#[inline(never)]
pub(super) fn target_text(
    documents: &LanguageDocumentSnapshots,
    file_system: &dyn ash_file_system::FileSystem,
    absolute: &Path,
    relative: &Path,
) -> Option<String> {
    // Server coordinates refer to didOpen/didChange text until didClose returns the file to disk.
    documents.text(absolute).or_else(|| {
        String::from_utf8(
            file_system
                .read_file(relative, MAX_LANGUAGE_TARGET_BYTES)
                .ok()?,
        )
        .ok()
    })
}

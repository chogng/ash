//! Conversion from negotiated LSP positions into product-neutral editor byte ranges.

use ash_lsp::lsp_types::{
    Diagnostic, DiagnosticSeverity, NumberOrString, Position, PositionEncodingKind,
};

use crate::LanguageLocationPosition;
use crate::{LanguageDiagnostic, LanguageDiagnosticSeverity, LanguageTextRange};

/// Coordinates for one immutable document batch. Ordered ranges advance from the
/// last scalar boundary, including on very long lines. Diagnostics may arrive out
/// of order, so earlier positions still resolve against the original line.
pub struct DocumentCoordinates<'a> {
    text: &'a str,
    starts: Option<Vec<usize>>,
    row: usize,
    byte: usize,
    utf16: usize,
}

impl<'a> DocumentCoordinates<'a> {
    pub fn new(text: &'a str) -> Self {
        Self {
            text,
            starts: None,
            row: 0,
            byte: 0,
            utf16: 0,
        }
    }

    // A diagnostics publication can also clear a document's diagnostics.
    // Empty batches must not scan or allocate for the document.
    fn line_starts(text: &str) -> Vec<usize> {
        std::iter::once(0)
            .chain(text.match_indices('\n').map(|(i, _)| i + 1))
            .collect()
    }

    fn byte_offset(
        &mut self,
        position: Position,
        encoding: &PositionEncodingKind,
    ) -> Option<usize> {
        let row = position.line as usize;
        let column = position.character as usize;
        let starts = self
            .starts
            .get_or_insert_with(|| Self::line_starts(self.text));
        let start = *starts.get(row)?;
        let end = starts.get(row + 1).map_or(self.text.len(), |next| next - 1);
        let line = &self.text[start..end];
        let line = line.strip_suffix('\r').unwrap_or(line);
        if *encoding != PositionEncodingKind::UTF16 {
            return Some(start + byte_column(line, column, encoding)?);
        }
        let (byte, units) = if self.row == row && self.utf16 <= column {
            (self.byte - start, self.utf16)
        } else {
            (0, 0)
        };
        let offset = start + byte + byte_column(line.get(byte..)?, column - units, encoding)?;
        self.row = row;
        self.byte = offset;
        self.utf16 = column;
        Some(offset)
    }

    pub(super) fn byte_range(
        &mut self,
        start: Position,
        end: Position,
        encoding: &PositionEncodingKind,
    ) -> Option<std::ops::Range<usize>> {
        let start = self.byte_offset(start, encoding)?;
        let end = self.byte_offset(end, encoding)?;
        (start <= end).then_some(start..end)
    }

    pub fn utf16_position(&mut self, offset: usize) -> Option<LanguageLocationPosition> {
        if !self.text.is_char_boundary(offset) {
            return None;
        }
        let starts = self
            .starts
            .get_or_insert_with(|| Self::line_starts(self.text));
        if offset < self.byte || starts.get(self.row + 1).is_some_and(|next| offset >= *next) {
            self.row = starts.partition_point(|&start| start <= offset) - 1;
            self.byte = starts[self.row];
            self.utf16 = 0;
        }
        self.utf16 += self.text[self.byte..offset].encode_utf16().count();
        self.byte = offset;
        Some(LanguageLocationPosition {
            row: self.row.try_into().ok()?,
            character: self.utf16.try_into().ok()?,
        })
    }
}

pub(super) fn project_diagnostic(
    coordinates: &mut DocumentCoordinates<'_>,
    diagnostic: Diagnostic,
    encoding: &PositionEncodingKind,
) -> Option<LanguageDiagnostic> {
    let range = coordinates.byte_range(diagnostic.range.start, diagnostic.range.end, encoding)?;
    Some(LanguageDiagnostic {
        range: LanguageTextRange::new(range),
        severity: severity(diagnostic.severity),
        message: diagnostic.message,
        source: diagnostic.source,
        code: diagnostic.code.map(code_string),
    })
}

pub(super) fn byte_range_for_lsp_range(
    text: &str,
    start: Position,
    end: Position,
    encoding: &PositionEncodingKind,
) -> Option<std::ops::Range<usize>> {
    let start = byte_offset_for_position(text, start, encoding)?;
    let end = byte_offset_for_position(text, end, encoding)?;
    (start <= end).then_some(start..end)
}

pub(super) fn byte_offset_for_position(
    text: &str,
    position: Position,
    encoding: &PositionEncodingKind,
) -> Option<usize> {
    let line = usize::try_from(position.line).ok()?;
    let character = usize::try_from(position.character).ok()?;
    let (start, content) = line_at(text, line)?;
    Some(start + byte_column(content, character, encoding)?)
}

pub(super) fn byte_column(
    content: &str,
    character: usize,
    encoding: &PositionEncodingKind,
) -> Option<usize> {
    if *encoding == PositionEncodingKind::UTF8 {
        return (character <= content.len() && content.is_char_boundary(character))
            .then_some(character);
    }
    if *encoding != PositionEncodingKind::UTF16 {
        return None;
    }
    let mut units = 0;
    for (offset, scalar) in content.char_indices() {
        if units == character {
            return Some(offset);
        }
        units += scalar.len_utf16();
        if units > character {
            return None;
        }
    }
    (units == character).then_some(content.len())
}

pub(super) fn line_at(text: &str, requested: usize) -> Option<(usize, &str)> {
    let mut start = 0;
    // split preserves the first line of an empty document and the final empty line after LF.
    for (index, line) in text.split('\n').enumerate() {
        let content = line.strip_suffix('\r').unwrap_or(line);
        if index == requested {
            return Some((start, content));
        }
        start += line.len() + 1;
    }
    None
}

pub(super) fn severity(value: Option<DiagnosticSeverity>) -> LanguageDiagnosticSeverity {
    match value {
        Some(DiagnosticSeverity::ERROR) => LanguageDiagnosticSeverity::Error,
        Some(DiagnosticSeverity::WARNING) => LanguageDiagnosticSeverity::Warning,
        Some(DiagnosticSeverity::HINT) => LanguageDiagnosticSeverity::Hint,
        Some(DiagnosticSeverity::INFORMATION) | None | Some(_) => {
            LanguageDiagnosticSeverity::Information
        }
    }
}

pub(super) fn code_string(code: NumberOrString) -> String {
    match code {
        NumberOrString::Number(number) => number.to_string(),
        NumberOrString::String(code) => code,
    }
}

use crate::SyntaxDocument;
use crate::SyntaxRange;
use crate::SyntaxSnapshot;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Utf16Position {
    pub line_index: usize,
    pub column_index: usize,
}

/// Batch conversion of UTF-8 syntax boundaries into editor coordinates.
pub struct Utf16PositionIndex {
    byte_offsets: Vec<usize>,
    positions: Vec<Utf16Position>,
}

impl Utf16PositionIndex {
    pub fn for_snapshot(document: &SyntaxDocument, snapshot: &SyntaxSnapshot) -> Self {
        let mut byte_offsets = Vec::with_capacity(
            snapshot.tokens().len() * 2
                + snapshot.folding_ranges().len() * 2
                + snapshot.symbols().len() * 4
                + snapshot.diagnostics().len() * 2,
        );
        for token in snapshot.tokens() {
            push_range_offsets(&mut byte_offsets, &token.range);
        }
        for folding_range in snapshot.folding_ranges() {
            push_range_offsets(&mut byte_offsets, &folding_range.range);
        }
        for symbol in snapshot.symbols() {
            push_range_offsets(&mut byte_offsets, &symbol.range);
            push_range_offsets(&mut byte_offsets, &symbol.selection_range);
        }
        for diagnostic in snapshot.diagnostics() {
            push_range_offsets(&mut byte_offsets, &diagnostic.range);
        }
        Self::for_offsets(document, byte_offsets)
    }

    pub fn for_selection_ranges(
        document: &SyntaxDocument,
        ranges: &[crate::SelectionRange],
    ) -> Self {
        let mut byte_offsets = Vec::with_capacity(ranges.len() * 2);
        for selection in ranges {
            push_range_offsets(&mut byte_offsets, &selection.range);
        }
        Self::for_offsets(document, byte_offsets)
    }

    fn for_offsets(document: &SyntaxDocument, byte_offsets: Vec<usize>) -> Self {
        Self::for_text(document.text(), byte_offsets)
    }

    pub(crate) fn for_text(text: ropey::RopeSlice<'_>, mut byte_offsets: Vec<usize>) -> Self {
        byte_offsets.sort_unstable();
        byte_offsets.dedup();

        // Small patches use Rope metrics instead of walking from the document's start.
        // Full snapshots keep the sorted linear walk, avoiding a tree lookup per field.
        if byte_offsets.len() <= 128 {
            let positions = byte_offsets
                .iter()
                .map(|offset| {
                    let row = text.byte_to_line(*offset);
                    let index = text.byte_to_char(*offset);
                    assert_eq!(
                        text.char_to_byte(index),
                        *offset,
                        "syntax range boundary must be UTF-8"
                    );
                    Utf16Position {
                        line_index: row,
                        column_index: text.char_to_utf16_cu(index)
                            - text.char_to_utf16_cu(text.line_to_char(row)),
                    }
                })
                .collect();
            return Self {
                byte_offsets,
                positions,
            };
        }
        let mut positions = Vec::with_capacity(byte_offsets.len());
        let mut next_offset = 0;
        let mut line_index = 0;
        let mut column_index = 0;
        let mut byte_offset = 0;
        for character in text.chars() {
            while byte_offsets.get(next_offset) == Some(&byte_offset) {
                positions.push(Utf16Position {
                    line_index,
                    column_index,
                });
                next_offset += 1;
            }
            if next_offset == byte_offsets.len() {
                break;
            }
            if character == '\n' {
                line_index += 1;
                column_index = 0;
            } else {
                column_index += character.len_utf16();
            }
            byte_offset += character.len_utf8();
        }
        while byte_offsets.get(next_offset) == Some(&text.len_bytes()) {
            positions.push(Utf16Position {
                line_index,
                column_index,
            });
            next_offset += 1;
        }
        assert_eq!(
            next_offset,
            byte_offsets.len(),
            "syntax ranges must contain only UTF-8 boundaries"
        );
        Self {
            byte_offsets,
            positions,
        }
    }

    /// Looks up a range boundary included when constructing this index.
    pub fn position(&self, byte_offset: usize) -> Utf16Position {
        let index = self
            .byte_offsets
            .binary_search(&byte_offset)
            .expect("syntax range boundary must be indexed");
        self.positions[index]
    }
}

impl SyntaxDocument {
    pub fn byte_offset_at_utf16_index(&self, requested: usize) -> Option<usize> {
        let text = self.text();
        let index = text.try_utf16_cu_to_char(requested).ok()?;
        (text.char_to_utf16_cu(index) == requested).then(|| text.char_to_byte(index))
    }

    pub fn byte_offset_at_utf16_position(&self, requested: Utf16Position) -> Option<usize> {
        let text = self.text();
        let line = text.get_line(requested.line_index)?;
        let has_lf = line.len_bytes() > 0 && line.byte(line.len_bytes() - 1) == b'\n';
        if requested.column_index > line.len_utf16_cu() - usize::from(has_lf) {
            return None;
        }
        let index = line.try_utf16_cu_to_char(requested.column_index).ok()?;
        (line.char_to_utf16_cu(index) == requested.column_index)
            .then(|| text.line_to_byte(requested.line_index) + line.char_to_byte(index))
    }
}

fn push_range_offsets(offsets: &mut Vec<usize>, range: &SyntaxRange) {
    offsets.push(range.bytes.start);
    offsets.push(range.bytes.end);
}

#[cfg(test)]
#[path = "coordinates_tests.rs"]
mod tests;

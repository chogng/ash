use super::*;
use crate::DocumentRevision;
use crate::SyntaxLanguage;

#[test]
fn rejects_utf16_positions_inside_surrogate_pairs() {
    let document =
        SyntaxDocument::open(SyntaxLanguage::Rust, DocumentRevision::new(1), "😀").unwrap();
    assert_eq!(
        document.byte_offset_at_utf16_position(Utf16Position {
            line_index: 0,
            column_index: 1,
        },),
        None
    );
}

#[test]
fn rope_protocol_coordinates_match_utf16_across_chunks_and_reject_split_surrogates() {
    let source = format!(
        "{}fn café() {{\r\n  \"中文😀\";\r\n}}\n",
        "// 😀中文\r\n".repeat(512)
    );
    let document =
        SyntaxDocument::open(SyntaxLanguage::Rust, DocumentRevision::new(1), &source).unwrap();
    let mut offsets = source
        .char_indices()
        .map(|(offset, _)| offset)
        .collect::<Vec<_>>();
    offsets.push(source.len());
    let dense = Utf16PositionIndex::for_offsets(&document, offsets.clone());
    for offset in offsets {
        let prefix = &source[..offset];
        let expected = Utf16Position {
            line_index: prefix.bytes().filter(|byte| *byte == b'\n').count(),
            column_index: prefix.rsplit('\n').next().unwrap().encode_utf16().count(),
        };
        assert_eq!(dense.position(offset), expected);
        assert_eq!(
            document.byte_offset_at_utf16_position(expected),
            Some(offset)
        );
        assert_eq!(
            document.byte_offset_at_utf16_index(prefix.encode_utf16().count()),
            Some(offset)
        );
    }
    let emoji = source.rfind('😀').unwrap();
    let index = source[..emoji].encode_utf16().count();
    assert_eq!(document.byte_offset_at_utf16_index(index + 1), None);
    assert_eq!(
        document.byte_offset_at_utf16_index(document.text().len_utf16_cu() + 1),
        None
    );
    let sparse = Utf16PositionIndex::for_offsets(&document, vec![0, emoji, source.len()]);
    for offset in [0, emoji, source.len()] {
        assert_eq!(sparse.position(offset), dense.position(offset));
    }
    assert_eq!(
        document.byte_offset_at_utf16_position(Utf16Position {
            line_index: document.line_count(),
            column_index: 0
        }),
        None
    );
}

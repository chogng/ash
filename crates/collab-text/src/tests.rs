use crate::Buffer;
use crate::Error;
use crate::SourceIndex;
use crate::TextEdit;
use crate::Transaction;
use crate::Utf16Range;

fn edit(start: u32, end: u32, text: &str) -> TextEdit {
    TextEdit {
        range: Utf16Range { start, end },
        text: text.to_owned(),
    }
}

#[test]
fn collaborative_updates_converge_and_selective_history_preserves_remote_text() {
    let mut a = Buffer::new("text", 11, "alpha🙂 beta").unwrap();
    let mut b = Buffer::new("text", 22, "").unwrap();
    b.apply_update(&a.encode_update(&[]).unwrap()).unwrap();
    assert!(!b.can_undo());
    for (doc, text) in [(&mut a, "甲"), (&mut b, "乙")] {
        doc.apply(Transaction {
            expected_revision: doc.revision(),
            edits: vec![edit(2, 2, text)],
        })
        .unwrap();
    }
    let ua = a.encode_update(&b.state_vector()).unwrap();
    let ub = b.encode_update(&a.state_vector()).unwrap();
    a.apply_update(&ub).unwrap();
    b.apply_update(&ua).unwrap();
    assert_eq!(a.source(), b.source());
    assert!(a.source().contains('甲') && a.source().contains('乙'));
    let before = a.source();
    let revision = a.revision();
    assert!(!a.apply_update(&ub).unwrap().changed);
    assert_eq!(a.revision(), revision);
    assert!(a.can_undo());
    a.undo(a.revision()).unwrap();
    assert!(!a.source().contains('甲'));
    assert!(a.source().contains('乙'));
    b.apply_update(&a.encode_update(&b.state_vector()).unwrap())
        .unwrap();
    assert_eq!(a.source(), b.source());
    a.redo(a.revision()).unwrap();
    assert_eq!(a.source(), before);
    b.apply_update(&a.encode_update(&b.state_vector()).unwrap())
        .unwrap();
    assert_eq!(a.source(), b.source());
    let revision = a.revision();
    assert!(a.apply_update(&[255]).is_err());
    assert_eq!(a.source(), before);
    assert_eq!(a.revision(), revision);
    assert!(
        a.apply(Transaction {
            expected_revision: revision - 1,
            edits: vec![edit(0, 0, "bad")]
        })
        .is_err()
    );
}

#[test]
fn collaborative_updates_buffer_missing_dependencies_and_validate_unicode_edits() {
    let mut a = Buffer::new("text", 31, "🙂").unwrap();
    let initial = a.encode_update(&[]).unwrap();
    let state = a.state_vector();
    a.apply(Transaction {
        expected_revision: 0,
        edits: vec![edit(2, 2, "one")],
    })
    .unwrap();
    let first = a.encode_update(&state).unwrap();
    let state = a.state_vector();
    a.apply(Transaction {
        expected_revision: 1,
        edits: vec![edit(5, 5, "two")],
    })
    .unwrap();
    let second = a.encode_update(&state).unwrap();
    let mut b = Buffer::new("text", 32, "").unwrap();
    b.apply_update(&second).unwrap();
    b.apply_update(&first).unwrap();
    b.apply_update(&initial).unwrap();
    assert_eq!(a.source(), b.source());
    assert!(!b.can_undo());
    assert!(
        b.apply(Transaction {
            expected_revision: b.revision(),
            edits: vec![edit(1, 2, "bad")]
        })
        .is_err()
    );
    assert_eq!(a.source(), b.source());
}

#[test]
fn collaborative_undo_size_limit_preserves_live_source_and_history() {
    let mut a = Buffer::new("text", 51, "").unwrap();
    a.apply(Transaction {
        expected_revision: 0,
        edits: vec![edit(0, 0, &"x".repeat(crate::MAX_SOURCE_BYTES))],
    })
    .unwrap();
    let mut b = Buffer::new("text", 52, "").unwrap();
    b.apply_update(&a.encode_update(&[]).unwrap()).unwrap();
    a.apply(Transaction {
        expected_revision: a.revision(),
        edits: vec![edit(0, 1, "")],
    })
    .unwrap();
    b.apply_update(&a.encode_update(&b.state_vector()).unwrap())
        .unwrap();
    b.apply(Transaction {
        expected_revision: b.revision(),
        edits: vec![edit(0, 0, "r")],
    })
    .unwrap();
    a.apply_update(&b.encode_update(&a.state_vector()).unwrap())
        .unwrap();
    let before = a.source();
    let revision = a.revision();
    assert!(matches!(
        a.undo(revision),
        Err(Error::SourceTooLarge { .. })
    ));
    assert_eq!(a.source(), before);
    assert_eq!(a.revision(), revision);
    assert!(a.can_undo());
}

#[test]
fn collaborative_preview_and_gc_preserve_selective_undo() {
    let mut local = Buffer::new("text", 301, "abcdef").unwrap();
    let initial = local.encode_update(&[]).unwrap();
    let sizes = local
        .preview(
            crate::BufferAction::Edit {
                edits: vec![edit(1, 4, "")],
            },
            &[],
        )
        .unwrap();
    assert_eq!(local.source(), "abcdef");
    assert!(!local.can_undo());
    local
        .apply(Transaction {
            expected_revision: 0,
            edits: vec![edit(1, 4, "")],
        })
        .unwrap();
    assert_eq!(
        sizes.snapshot_bytes,
        local.encode_update(&[]).unwrap().len()
    );
    let mut server = Buffer::new("text", 302, "").unwrap();
    server.apply_update(&initial).unwrap();
    server
        .apply_update(&local.encode_update(&server.state_vector()).unwrap())
        .unwrap();
    server.compact();
    local
        .apply_update(&server.encode_update(&[]).unwrap())
        .unwrap();
    let preview = local
        .preview(crate::BufferAction::Undo, &server.state_vector())
        .unwrap();
    assert!(preview.update_bytes > 2);
    assert_eq!(local.source(), "aef");
    local.undo(local.revision()).unwrap();
    server
        .apply_update(&local.encode_update(&server.state_vector()).unwrap())
        .unwrap();
    assert_eq!(server.source(), "abcdef");
}

#[test]
fn collaborative_history_checkpoints_bound_deleted_contents() {
    let mut local = Buffer::new("text", 303, "x".repeat(1024).as_str()).unwrap();
    let mut server = Buffer::new("text", 304, "").unwrap();
    server
        .apply_update(&local.encode_update(&[]).unwrap())
        .unwrap();
    for i in 0..600 {
        let next = if i % 2 == 0 { "y" } else { "x" }.repeat(1024);
        local
            .apply(Transaction {
                expected_revision: local.revision(),
                edits: vec![edit(0, 1024, &next)],
            })
            .unwrap();
        server
            .apply_update(&local.encode_update(&server.state_vector()).unwrap())
            .unwrap();
    }
    assert!(local.encode_update(&[]).unwrap().len() < 256 * 1024);
    assert!(server.encode_update(&[]).unwrap().len() < 8 * 1024);
    assert_eq!(server.source(), local.source());
    assert!(local.can_undo());
}

#[test]
fn unicode_offsets_round_trip_and_reject_partial_encodings() {
    for source in ["", "ASCII\r\n", "中文🙂e\u{301}👩‍👩‍👧‍👦!", "𐐷aé\0"] {
        let index = SourceIndex::new(source).unwrap();
        for byte in 0..=source.len() {
            let actual = index.byte_to_utf16(byte);
            if source.is_char_boundary(byte) {
                let units = source[..byte].encode_utf16().count() as u32;
                assert_eq!(actual.unwrap(), units);
                assert_eq!(index.utf16_to_byte(units).unwrap(), byte);
            } else {
                assert_eq!(actual, Err(Error::InvalidByteOffset { offset: byte }));
            }
        }
        for units in 0..=index.utf16_len() {
            if let Ok(byte) = index.utf16_to_byte(units) {
                assert_eq!(index.byte_to_utf16(byte).unwrap(), units);
            }
        }
        assert!(index.utf16_to_byte(index.utf16_len() + 1).is_err());
    }
    assert_eq!(
        SourceIndex::new("🙂").unwrap().utf16_to_byte(1),
        Err(Error::InvalidUtf16Offset { offset: 1 })
    );
}

#[test]
fn cursor_movement_respects_graphemes_and_crlf() {
    let source = "a👩‍👩‍👧‍👦e\u{301}\r\n中";
    let index = SourceIndex::new(source).unwrap();
    let boundaries = [0, 1, 12, 14, 16, 17];
    for pair in boundaries.windows(2) {
        assert_eq!(index.next_grapheme(pair[0]).unwrap(), pair[1]);
        assert_eq!(index.previous_grapheme(pair[1]).unwrap(), pair[0]);
    }
    assert_eq!(index.previous_grapheme(13).unwrap(), 12);
    assert_eq!(index.next_grapheme(13).unwrap(), 14);
    assert_eq!(index.previous_grapheme(0).unwrap(), 0);
    assert_eq!(index.next_grapheme(17).unwrap(), 17);
}

#[test]
fn plain_text_batches_are_atomic_and_skip_no_ops() {
    let mut buffer = Buffer::new("code", 19, "🙂ab").unwrap();
    let batch = |edits| Transaction {
        expected_revision: 0,
        edits,
    };
    let original = buffer.state_vector();
    assert_eq!(
        buffer.apply(batch(vec![edit(2, 4, "x"), edit(3, 4, "y")])),
        Err(Error::OverlappingEdits)
    );
    assert!(!buffer.apply(batch(vec![edit(0, 2, "🙂")])).unwrap().changed);
    assert_eq!(buffer.state_vector(), original);
    assert!(!buffer.can_undo());
    let change = buffer
        .apply(batch(vec![edit(3, 4, "B"), edit(0, 2, "中")]))
        .unwrap();
    assert_eq!(change.edits, vec![edit(0, 2, "中"), edit(3, 4, "B")]);
    assert_eq!(buffer.source(), "中aB");
    assert_eq!(change.revision, 1);
    buffer.undo(1).unwrap();
    assert_eq!(buffer.source(), "🙂ab");
}

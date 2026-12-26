use lsp_types::{Position, PositionEncodingKind, Range};

use crate::document::incremental_change;

#[test]
fn replacement_uses_negotiated_columns_and_whole_unicode_scalars() {
    for (encoding, start, end) in [
        (PositionEncodingKind::UTF8, 7, 11),
        (PositionEncodingKind::UTF16, 3, 5),
    ] {
        let change = incremental_change("中🦀😀!", "中🦀😁!", &encoding);
        assert_eq!(
            change.range,
            Some(Range::new(Position::new(0, start), Position::new(0, end)))
        );
        assert_eq!(change.text, "😁");
    }
    // The final UTF-8 byte of these two characters is the same.
    let change = incremental_change("xé", "xĩ", &PositionEncodingKind::UTF16);
    assert_eq!(change.text, "ĩ");
}

#[test]
fn replacement_preserves_line_endings_and_coalesced_edits() {
    for (old, new, start, end, text) in [
        ("a\r\nb", "a\nb", (0, 1), (1, 0), "\n"),
        ("a\nb", "a\r\nb", (0, 1), (1, 0), "\r\n"),
        ("a\r\nb", "a\rX\nb", (0, 1), (1, 0), "\rX\n"),
        ("a\rb\r\nc\nd", "a\r中\r\n🦀\nd", (1, 0), (2, 1), "中\r\n🦀"),
        ("a\r\n", "a\r\n!", (1, 0), (1, 0), "!"),
        ("", "中", (0, 0), (0, 0), "中"),
        ("中", "", (0, 0), (0, 1), ""),
        ("a", "a", (0, 1), (0, 1), ""),
    ] {
        let change = incremental_change(old, new, &PositionEncodingKind::UTF16);
        assert_eq!(
            change.range,
            Some(Range::new(
                Position::new(start.0, start.1),
                Position::new(end.0, end.1)
            )),
            "{old:?} -> {new:?}"
        );
        assert_eq!(change.text, text);
    }
}

#[test]
fn shared_edits_preserve_sequential_utf16_offsets_and_fall_back_on_unrelated_bases() {
    use crate::{DocumentText, Utf16Edit};

    let base = DocumentText::new("a🦀\nend".into());
    let edit = |start, end, text: &str| Utf16Edit {
        start,
        end,
        text: text.to_owned(),
    };
    let changed = base
        .edited(vec![edit(3, 3, "中\n"), edit(5, 6, "!")], 64)
        .unwrap();
    let utf16 = changed.changes_since(&base, &PositionEncodingKind::UTF16);
    let utf8 = changed.changes_since(&base, &PositionEncodingKind::UTF8);
    assert_eq!(utf16.len(), 2);
    assert_eq!(utf16[0].range.unwrap().start, Position::new(0, 3));
    assert_eq!(utf8[0].range.unwrap().start, Position::new(0, 5));
    assert_eq!(
        utf16[1].range.unwrap(),
        Range::new(Position::new(1, 0), Position::new(2, 0))
    );
    assert_eq!(changed.as_str(), "a🦀中\n!end");
    assert_eq!(base.as_str(), "a🦀\nend");
    let stale = DocumentText::new("other".into());
    assert_eq!(
        changed.changes_since(&stale, &PositionEncodingKind::UTF16),
        [incremental_change(
            "other",
            changed.as_str(),
            &PositionEncodingKind::UTF16
        )]
    );
    for edits in [
        vec![],
        vec![edit(2, 2, "b")],
        vec![edit(3, 0, "b")],
        vec![edit(0, 0, "ok"), edit(100, 100, "bad")],
    ] {
        assert!(base.edited(edits, 64).is_none());
    }
    assert!(
        base.edited(vec![edit(0, 0, "b")], base.as_str().len())
            .is_none()
    );
    assert_eq!(base.as_str(), "a🦀\nend");
}

#[test]
fn block_comparisons_keep_character_and_line_boundaries() {
    for n in [1022, 1023, 1024, 1025, 2048] {
        let prefix = "x".repeat(n);
        let suffix = "z".repeat(n);
        let old = format!("{prefix}😀\r\n{suffix}");
        let new = format!("{prefix}😁\n{suffix}");
        let change = incremental_change(&old, &new, &PositionEncodingKind::UTF16);
        assert_eq!(
            change.range,
            Some(Range::new(Position::new(0, n as u32), Position::new(1, 0)))
        );
        assert_eq!(change.text, "😁\n");
    }
}

#[test]
fn windows_edits_keep_utf16_positions_and_recover_split_line_endings() {
    use crate::{DocumentText, Utf16Edit};
    let old = DocumentText::new("a\r\n中\r\nc".into());
    let edit = |start, end| Utf16Edit {
        start,
        end,
        text: "x".into(),
    };
    let next = old.edited(vec![edit(4, 4), edit(0, 0)], 64).unwrap();
    let edits = next.changes_since(&old, &PositionEncodingKind::UTF16);
    assert_eq!(edits.len(), 2);
    assert_eq!(edits[0].range.unwrap().start, Position::new(1, 1));
    let split = old.edited(vec![edit(2, 2)], 64).unwrap();
    assert_eq!(
        split.changes_since(&old, &PositionEncodingKind::UTF16)[0].text,
        "\rx\n"
    );
}

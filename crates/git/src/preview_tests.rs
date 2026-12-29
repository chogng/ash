use super::GitPreviewDelta;

#[test]
fn edits_preserve_empty_lines_eol_and_exact_source() {
    for (before, after) in [
        ("", "one\n"),
        ("one\n", "one"),
        ("one", "one\n"),
        ("a\n\nb", "a\nb"),
        ("a\r\nb\r\n", "a\r\nchanged\r\n"),
        ("a\nb\n", "a\r\nb\r\n"),
        ("a\nx\nb", "a\n\nb"),
        ("old\n", "new\n"),
        ("a\nb\nc", "b\nc"),
    ] {
        let delta = GitPreviewDelta::between(before, after).unwrap();
        let mut lines: Vec<_> = before
            .replace("\r\n", "\n")
            .split('\n')
            .map(str::to_owned)
            .collect();
        for edit in delta.edits.iter().rev() {
            lines.splice(
                edit.start as usize..edit.end as usize,
                edit.replacement
                    .iter()
                    .flat_map(|text| text.split('\n').map(str::to_owned)),
            );
        }
        assert_eq!(lines.join(if delta.crlf { "\r\n" } else { "\n" }), after);
    }
}

#[test]
fn trim_differences_require_editor_recomputation() {
    assert!(
        !GitPreviewDelta::between("  a\n", "a\n")
            .unwrap()
            .trim_compatible
    );
    assert!(
        GitPreviewDelta::between("  a\n", "  b\n")
            .unwrap()
            .trim_compatible
    );
    assert!(GitPreviewDelta::between("a\n", "a\r\nb\n").is_none());
    assert!(GitPreviewDelta::between("a\rb", "a\nb").is_none());
}

#[test]
fn repeated_and_expensive_deltas_have_a_bounded_fallback() {
    assert!(GitPreviewDelta::between(&"a\nx\n".repeat(5000), &"a\ny\n".repeat(5000)).is_none());
    assert!(GitPreviewDelta::between(&"a\nx\n".repeat(40), &"a\ny\n".repeat(40)).is_none());
}

#[test]
fn mixed_preview_edits_reconstruct_both_sides_and_preserve_trim_semantics() {
    let left = "  one\r\ncommon\r\n猫\r\nsecond\r\nold\r\nlast\r\n";
    let right = "  two\ncommon\nsecond\nnew\nlast\nextra\n";
    // Include enough context for four edits to fit the preview transfer budget.
    let left = format!("{left}{}", "unchanged\r\n".repeat(40));
    let right = format!("{right}{}", "unchanged\n".repeat(40));
    for (a, b) in [(&left, &right), (&right, &left)] {
        let delta = GitPreviewDelta::between(a, b).unwrap();
        assert_eq!(delta.crlf, b.contains('\r'));
        assert!(delta.trim_compatible);
        assert_eq!(delta.edits.len(), 4);
        let lf = a.replace("\r\n", "\n");
        let mut lines = lf.split('\n').collect::<Vec<_>>();
        for edit in delta.edits.iter().rev() {
            lines.splice(
                edit.start as usize..edit.end as usize,
                edit.replacement.iter().flat_map(|line| line.split('\n')),
            );
        }
        assert_eq!(lines.join(if delta.crlf { "\r\n" } else { "\n" }), *b);
    }
}

#[test]
fn long_preview_gaps_preserve_utf8_and_distinguish_empty_from_missing_lines() {
    // A 2048-byte block can end inside any of the multibyte characters.
    for length in 0..12 {
        let head = " ".repeat(length) + &"🦀猫🌿\n".repeat(350);
        let before = format!("{head}old\n\nend\n");
        let after = format!("{head}first\n\nend\n");
        let delta = GitPreviewDelta::between(&before, &after).unwrap();
        assert_eq!(delta.edits.len(), 1);
        let change = &delta.edits[0];
        assert_eq!((change.start, change.end), (350, 351));
        assert_eq!(change.replacement.as_deref(), Some("first"));
        let next = format!("{head}second\n\nend\n");
        let updated = delta.refresh(&before, &next).unwrap();
        assert_eq!(updated.edits[0].replacement.as_deref(), Some("second"));
        assert!(delta.refresh(&before, next.trim_end()).is_none());
        assert!(
            delta
                .refresh(&before, &format!("{head}second\nend\n"))
                .is_none()
        );
        let longer_line = head.trim_end().to_owned() + "suffix\nsecond\n\nend\n";
        assert!(delta.refresh(&before, &longer_line).is_none());
    }
}

#[test]
fn refreshing_an_eof_change_checks_the_exact_gap_and_line_count() {
    for (before, after, invalid) in [
        ("head\nold", "head", "head\n"),
        ("head", "head\nextra", "headextra"),
        ("head\nold\n", "head\nfirst\n", "head\nfirst"),
        ("head\nold", "head\nfirst", "head\nfirst\n"),
        ("head\n", "head\n\n", "head\n"),
    ] {
        let delta = GitPreviewDelta::between(before, after).unwrap();
        assert!(delta.refresh(before, after).is_some(), "{after:?}");
        assert!(delta.refresh(before, invalid).is_none(), "{invalid:?}");
    }
}

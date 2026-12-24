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

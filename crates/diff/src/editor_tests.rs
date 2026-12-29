use super::editor_line_spans;
use super::preview_line_spans;
use super::sparse_editor_line_spans;

#[test]
fn preserves_empty_last_lines_and_ecmascript_trim() {
    assert_eq!(
        editor_line_spans("a", "a\n", false).unwrap(),
        [[1, 1, 1, 2]]
    );
    assert_eq!(editor_line_spans("", "b", false).unwrap(), [[0, 1, 0, 1]]);
    assert_eq!(
        editor_line_spans(" \u{feff}name\n\u{85}tail\n", "name\ntail\n", true).unwrap(),
        [[1, 2, 1, 2]]
    );
}

#[test]
fn sparse_changes_skip_unchanged_runs_even_beyond_the_display_trace_budget() {
    let a = "shared\nleft\n".repeat(5000);
    let b = "shared\nright\n".repeat(5000);
    let spans = editor_line_spans(&a, &b, false).unwrap();
    assert_eq!(spans.len(), 5000);
    assert_eq!(spans[4999], [9999, 10000, 9999, 10000]);
}

#[test]
fn ambiguous_duplicate_lines_preserve_the_shortest_edit_script() {
    let sequences: Vec<_> = (1..128u32)
        .map(|bits| {
            (0..bits.ilog2().max(1))
                .map(|i| if bits & (1 << i) == 0 { "a" } else { "b" })
                .collect::<Vec<_>>()
        })
        .collect();
    for a in &sequences {
        for b in &sequences {
            let spans = editor_line_spans(&a.join("\n"), &b.join("\n"), false).unwrap();
            let (mut l, mut r, mut edits) = (0, 0, 0);
            for span in spans {
                let [start, end, other, stop] = span.map(|n| n as usize);
                assert_eq!(a[l..start], b[r..other]);
                assert!(end > start || stop > other);
                edits += end - start + stop - other;
                l = end;
                r = stop;
            }
            assert_eq!(a[l..], b[r..]);
            let distance =
                crate::myers::distance(a, b, crate::DiffLimits::default(), &crate::NeverCancel)
                    .unwrap();
            assert_eq!(edits, distance, "{a:?} -> {b:?}");
        }
    }
}

#[test]
fn a_large_ambiguous_reordering_requests_fallback() {
    let a = "a\n".repeat(2500) + &"b\n".repeat(2500);
    let b = "b\n".repeat(2500) + &"a\n".repeat(2500);
    assert_eq!(editor_line_spans(&a, &b, false), None);
}

#[test]
fn sparse_alignment_agrees_with_both_policies_for_short_inputs() {
    let alphabet = ["", "a", " a", "\u{feff}a", "\u{85}a", "😀"];
    let mut samples = Vec::new();
    for a in alphabet {
        samples.push(a.to_owned());
        for b in alphabet {
            samples.push(format!("{a}\n{b}"));
            for c in alphabet {
                samples.push(format!("{a}\n{b}\n{c}"));
            }
        }
    }
    let mut checked = 0;
    for a in &samples {
        for b in &samples {
            if let Some((spans, compatible)) = sparse_editor_line_spans(a, b) {
                checked += 1;
                assert_eq!(
                    spans,
                    editor_line_spans(a, b, false).unwrap(),
                    "{a:?} -> {b:?}"
                );
                assert_eq!(
                    compatible,
                    spans == editor_line_spans(a, b, true).unwrap(),
                    "{a:?} -> {b:?}"
                );
            }
        }
    }
    assert!(checked > 1000);
}

#[test]
fn sparse_alignment_tracks_both_cursors_and_declines_unproved_matches() {
    let left = "  let a = 1;\ncommon\n猫\nmore\nleft\nlast\n";
    let right = "  let a = 2;\ncommon\nmore\nright\nlast\nextra\n";
    for (a, b) in [(left, right), (right, left)] {
        let (spans, compatible) = sparse_editor_line_spans(a, b).unwrap();
        assert_eq!(spans, editor_line_spans(a, b, false).unwrap());
        assert!(compatible);
    }
    assert!(!sparse_editor_line_spans("a\n b\nc", "a\nb\nc").unwrap().1);
    assert!(sparse_editor_line_spans("x\ny\nz", "y\nx\nz").is_none());
    assert!(sparse_editor_line_spans("a\nb\nc", "x\nb\n a").is_none());
    assert!(sparse_editor_line_spans(&"a\n".repeat(65), &"b\n".repeat(65)).is_none());
    let too_many = "a\n".repeat(200_000);
    let at_limit = &too_many[..too_many.len() - 1];
    assert!(sparse_editor_line_spans(at_limit, at_limit).is_some());
    assert!(sparse_editor_line_spans(at_limit, &too_many).is_none());
    assert!(sparse_editor_line_spans(&too_many, &too_many).is_none());
    assert!(sparse_editor_line_spans("", &"b".repeat(8 * 1024 * 1024 + 1)).is_none());
}

#[test]
fn preview_windows_pin_the_prefix_before_repeated_suffix_rows() {
    let head = "λ😀\n".repeat(97);
    let tail = "  }\n猫\n\n".repeat(109);
    for (left, right) in [
        ("right", "left\nright"),
        ("x\ny\nx", "y\nx\ny"),
        ("  }\n猫\n", " }\n猫\n\n  }\n猫\n"),
        ("a\n b", "a\nb\n  }"),
        ("", "\n"),
        ("\u{feff}end\n", "end\n\n"),
    ] {
        for (a, b) in [(left, right), (right, left)] {
            for (leading, trailing) in [
                (head.as_str(), tail.as_str()),
                ("", tail.as_str()),
                (head.as_str(), ""),
            ] {
                let a = format!("{leading}{a}\n{trailing}");
                let b = format!("{leading}{b}\n{trailing}");
                for trim in [false, true] {
                    assert_eq!(
                        preview_line_spans(&a, &b, trim),
                        editor_line_spans(&a, &b, trim)
                    );
                }
            }
        }
    }
    let too_many = "same\n".repeat(200_000);
    assert!(preview_line_spans(&too_many, &too_many, true).is_none());
    let too_long = "λ".repeat(4 * 1024 * 1024 + 1);
    assert!(preview_line_spans(&too_long, &too_long, false).is_none());
}

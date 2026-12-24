use super::editor_line_spans;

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

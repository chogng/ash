use super::parse;
use crate::MatchRange;
use serde_json::json;
use std::path::Path;

#[test]
fn multiline_previews_keep_later_ranges_and_line_boundaries() {
    let record = json!({
        "type": "match",
        "data": {
            "path": {"text":"./src/a\"b.rs"},
            "line_number": 7,
            "lines": {"text":"é\r\nab\ncd\n"},
            "submatches":[
                {"start":0,"end":5,"match":{"text":"é\r\na"}},
                {"start":5,"end":6},
                {"start":7,"end":7},
                {"start":8,"end":9},
                {"start":9,"end":10}
            ]
        }
    });
    let input = format!("{{\"type\":\"begin\"}}\n{record}\n{{\"type\":\"end\"}}\n");
    let result = parse(input.as_bytes(), 4).unwrap();
    assert!(!result.limit_hit);
    assert_eq!(result.matches.len(), 4);
    let rows = result.matches;
    assert_eq!(rows[0].path, Path::new("src/a\"b.rs"));
    assert_eq!(rows[0].content, "é\r\nab");
    assert_eq!(rows[1].line_number, 8);
    assert_eq!(rows[1].content, "ab");
    assert_eq!(rows[1].ranges, [MatchRange { start: 1, end: 2 }]);
    assert_eq!(rows[2].line_number, 9);
    assert_eq!(rows[2].content, "cd");
    assert_eq!(
        rows[2].ranges,
        [
            MatchRange { start: 0, end: 0 },
            MatchRange { start: 1, end: 2 }
        ]
    );
    assert_eq!(rows[3].content, "cd\n");
    let limited = parse(input.as_bytes(), 3).unwrap();
    assert!(limited.limit_hit);
    assert_eq!(limited.matches, rows[..3]);
}

#[test]
fn rejects_invalid_byte_ranges_and_line_numbers() {
    for (line, start, end) in [
        (1, 1, 2),
        (1, 2, 1),
        (1, 0, 6),
        (0, 0, 2),
        (usize::MAX, 3, 4),
    ] {
        let event = json!({
            "type": "match",
            "data": {
                "path":{"text":"path"},
                "line_number":line,
                "lines":{"text":"é\na\n"},
                "submatches":[{"start":start,"end":end}]
            }
        });
        assert!(parse(event.to_string().as_bytes(), 10).is_err());
    }
}

#[test]
fn summaries_parse_delimited_paths_and_reject_incomplete_counts() {
    use crate::SummaryMode;
    let files = super::parse_summaries(&b"./a:b\nx.rs\0"[..], 2, SummaryMode::Files).unwrap();
    assert_eq!(files.files[0].path, Path::new("a:b\nx.rs"));
    let counts = super::parse_summaries(
        &b"a:b\nx.rs\0\x31\x32\nb.rs\0\x31\n"[..],
        1,
        SummaryMode::Count,
    )
    .unwrap();
    assert_eq!(counts.files[0].path, files.files[0].path);
    assert_eq!(counts.files[0].lines, Some(12));
    assert!(counts.limit_hit);
    for invalid in [
        "unfinished",
        "path\0",
        "path\0n\n",
        "path\0\x30\n",
        "path\0\x32",
    ] {
        assert!(super::parse_summaries(invalid.as_bytes(), 1, SummaryMode::Count).is_err());
    }
}

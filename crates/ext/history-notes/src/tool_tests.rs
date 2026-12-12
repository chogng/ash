use super::*;
use async_utils::CancellationSource;

#[test]
fn search_resumes_at_the_51st_match_across_gaps_and_stops_at_the_end() {
    let entries = (0..103).collect::<Vec<_>>();
    let token = CancellationSource::new().token();
    let search = |entries: &[i32], offset| {
        search_page(entries, offset, &token, |id| {
            Ok((id % 2 == 1).then(|| json!(id)))
        })
        .unwrap()
    };
    let (first, next) = search(&entries, 0);
    assert_eq!(first.len(), 50);
    assert_eq!(first.last(), Some(&json!(99)));
    assert_eq!(next, Some(101));
    assert_eq!(search(&entries, next.unwrap()), (vec![json!(101)], None));
    assert_eq!(search(&entries[..101], 0).1, None);
    assert_eq!(search(&entries[..1], 0), (vec![], None));
    assert_eq!(search(&entries, usize::MAX), (vec![], None));
}

#[test]
fn late_match_offsets_reopen_the_same_unicode_excerpt() {
    let body = format!("{}命中🌱{}", "多字节".repeat(6000), "后".repeat(1200));
    let (start, excerpt) = match_excerpt(&body, "命中🌱").unwrap();
    assert!(start > 16_000);
    assert_eq!(excerpt.chars().count(), EXCERPT_CHARS);
    assert!(excerpt.contains("命中🌱"));
    let read = page(&body, start).unwrap();
    assert!(read["content"].as_str().unwrap().starts_with(&excerpt));
    let long_query = "q".repeat(MAX_QUERY_BYTES);
    assert_eq!(
        match_excerpt(&format!("前{long_query}后"), &long_query),
        Some((1, long_query))
    );
}

#[test]
fn note_search_distinguishes_body_offsets_from_path_only_hits() {
    let note = crate::Note {
        path: "项目/进度".into(),
        body: format!("{}项目完成", "🌱".repeat(2000)),
        revision: 3,
    };
    let path = note_hit(&note, "进度").unwrap();
    assert_eq!(path["matched_in"], "path");
    assert_eq!(path["excerpt"], note.path);
    assert!(path.get("excerpt_offset").is_none());
    let body = note_hit(&note, "项目").unwrap();
    assert_eq!(body["matched_in"], "body");
    assert!(body["excerpt_offset"].as_u64().unwrap() > 0);
    assert!(body["excerpt"].as_str().unwrap().ends_with("项目完成"));
    assert!(note_hit(&note, "缺失").is_none());
}

#[test]
fn list_pages_stop_at_the_end_and_search_observes_cancellation() {
    let entries = (0..101).collect::<Vec<_>>();
    let (first, next) = list_page(&entries, 0, |id| json!(id));
    assert_eq!(first.len(), 100);
    assert_eq!(
        list_page(&entries, next.unwrap(), |id| json!(id)),
        (vec![json!(100)], None)
    );
    let source = CancellationSource::new();
    let result = search_page(&entries, 0, &source.token(), |id| {
        assert_eq!(*id, 0);
        source.cancel();
        Ok(None)
    });
    assert!(result.is_err());
}

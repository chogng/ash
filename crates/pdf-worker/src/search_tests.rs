use super::INDEX_BYTES;
use super::Index;
use super::PageText;
use super::append_rect;
use super::pattern;
use ash_pdf::PdfRect;
use ash_pdf::PdfSearchCursor;
use ash_pdf::PdfSearchRequest;

fn literal(query: &str) -> PdfSearchRequest {
    PdfSearchRequest {
        query: query.to_owned(),
        is_regex: false,
        match_case: false,
        whole_word: false,
        cursor: PdfSearchCursor { page: 1, offset: 0 },
    }
}

#[test]
fn normalized_search_maps_back_to_original_utf16() {
    let raw = "\u{1f600} \u{4e2d} \u{6587}  hy-\r\nphen\u{ad}ated\nword";
    let text = PageText::collect(raw.chars().enumerate(), true);
    assert_eq!(text.value, "\u{1f600} \u{4e2d}\u{6587} hyphenated word");
    let re = pattern(&literal("\u{4e2d}\u{6587} HYPHENATED word")).unwrap();
    let hit = text.hits(&re, 0).next().unwrap();
    assert_eq!(hit.start(), text.positions[2].byte as usize);
    assert_eq!(text.positions[2].start, 3);
    assert_eq!(text.positions[3].end, 6);
    assert_eq!(
        text.positions.last().unwrap().end as usize,
        raw.encode_utf16().count()
    );
    assert_eq!(text.hits(&re, 4).count(), 0);
    assert_eq!(PageText::collect(raw.chars().enumerate(), false).value, raw);
}

#[test]
fn repeated_search_retains_text_and_reloads_mapping_only_on_hits() {
    let text = "Evidence row for the current page. ".repeat(40);
    let mut cache = Index::default();
    for page in 1..=1000 {
        cache.remember(
            (page, false),
            PageText::collect(text.chars().enumerate(), true),
            false,
        );
    }
    assert_eq!(cache.pages.len(), 1000);
    assert!(cache.bytes < INDEX_BYTES);
    let miss = pattern(&literal("absent")).unwrap();
    let hit = pattern(&literal("row")).unwrap();
    let key = (999, false);
    assert_eq!(cache.cached(key, &miss).unwrap().positions.capacity(), 0);
    assert!(cache.cached(key, &hit).is_none());
    assert!(cache.cached((999, true), &miss).is_none());
    let compact = cache.bytes;
    cache.remember(key, PageText::collect(text.chars().enumerate(), true), true);
    let resumed = cache.cached(key, &hit).unwrap();
    assert_eq!(resumed.hits(&hit, 13).count(), 39);
    let indexed = cache.bytes;
    assert!(indexed > compact);
    cache.remember(key, PageText::collect(text.chars().enumerate(), true), true);
    assert_eq!(cache.bytes, indexed);
    assert_eq!(cache.pages.len(), 1000);
}

#[test]
fn patterns_respect_options_and_page_boundaries_on_resume() {
    let text = PageText::collect("Beta beta alphabetabeta beta".chars().enumerate(), true);
    let mut query = literal("beta");
    assert_eq!(text.hits(&pattern(&query).unwrap(), 0).count(), 5);
    query.whole_word = true;
    assert_eq!(text.hits(&pattern(&query).unwrap(), 0).count(), 3);
    query.match_case = true;
    assert_eq!(text.hits(&pattern(&query).unwrap(), 0).count(), 2);
    assert_eq!(text.hits(&pattern(&query).unwrap(), 15).count(), 1);
    query.is_regex = true;
    query.query = "^beta".into();
    assert_eq!(text.hits(&pattern(&query).unwrap(), 5).count(), 0);
    query.query = "[".into();
    assert!(pattern(&query).is_none());
    query.query = r"\b".into();
    assert_eq!(text.hits(&pattern(&query).unwrap(), 0).count(), 0);
    assert!(pattern(&literal("\t  ")).is_none());
}

#[test]
fn fragments_follow_the_display_orientation_and_skip_invalid_boxes() {
    let rect = |x, y| PdfRect {
        x,
        y,
        width: 0.04,
        height: 0.04,
    };
    for vertical in [false, true] {
        let mut rects = Vec::new();
        append_rect(&mut rects, rect(f32::NAN, 0.0), vertical);
        append_rect(&mut rects, rect(-0.01, -0.01), vertical);
        append_rect(&mut rects, rect(0.05, 0.0), vertical);
        assert_eq!(rects.len(), if vertical { 2 } else { 1 });
        assert_eq!((rects[0].x, rects[0].y), (0.0, 0.0));
        append_rect(&mut rects, rect(0.05, 0.06), vertical);
        assert_eq!(rects.len(), 2);
        append_rect(&mut rects, rect(0.8, 0.06), vertical);
        assert_eq!(rects.len(), 3);
    }
}

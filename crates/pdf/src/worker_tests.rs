use super::EngineResult;
use super::SEARCH_MEMORY_PROBE_INTERVAL;
use super::needs_memory_probe;
use crate::PdfSearchCursor;
use crate::PdfSearchResult;
use std::time::Duration;

#[test]
fn only_in_flight_text_batches_can_share_a_recent_retention_check() {
    let mut batch = EngineResult::Search(PdfSearchResult {
        sha256: "a".repeat(64),
        page_count: 33,
        matches: Vec::new(),
        next: Some(PdfSearchCursor {
            page: 33,
            offset: 0,
        }),
        truncated_pages: Vec::new(),
        empty_pages: Vec::new(),
        sparse_image_pages: Vec::new(),
        invalid_pattern: false,
    });
    assert!(needs_memory_probe(&batch, None));
    assert!(!needs_memory_probe(&batch, Some(Duration::ZERO)));
    assert!(needs_memory_probe(
        &batch,
        Some(SEARCH_MEMORY_PROBE_INTERVAL)
    ));
    if let EngineResult::Search(result) = &mut batch {
        result.next = None;
    }
    assert!(needs_memory_probe(&batch, Some(Duration::ZERO)));
    assert!(needs_memory_probe(
        &EngineResult::Outline(Vec::new()),
        Some(Duration::ZERO)
    ));
}

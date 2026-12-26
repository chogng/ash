use super::*;
use crate::tests::issue;
use crate::tests::repository;
use ash_http_client::HttpHeader;
use serde_json::json;

fn response(status: u16, body: serde_json::Value) -> HttpResponse {
    HttpResponse::new(
        status,
        vec![
            HttpHeader::new("Date", "Thu, 01 Jan 2026 00:02:00 GMT"),
            HttpHeader::new("ETag", "W/\"empty\""),
        ],
        serde_json::to_vec(&body).unwrap(),
    )
}

#[test]
fn open_filter_never_splits_one_label_into_two() {
    let open = IssueSyncQuery::Open {
        labels: vec!["needs,review".into(), "high priority".into()],
    };
    let (path, validator) = endpoint(&repository(), &open, 1).unwrap();
    assert!(path.contains("labels=high+priority&"));
    assert!(!path.contains("needs"));
    assert_eq!(validator, None);
    let page = decode(response(200, json!([])), &open, 1, 0).unwrap();
    assert_eq!(
        page.cursor,
        IssueSyncCursor {
            since_ms: 1_767_225_600_000,
            etag: None
        }
    );
}

#[test]
fn only_an_empty_first_delta_can_reuse_the_validator_and_lower_bound() {
    let changes = IssueSyncQuery::Changes {
        since_ms: 123,
        etag: None,
    };
    let empty = decode(response(200, json!([])), &changes, 1, 0).unwrap();
    assert_eq!(
        empty.cursor,
        IssueSyncCursor {
            since_ms: 123,
            etag: Some("W/\"empty\"".into())
        }
    );
    assert!(decode(response(304, json!(null)), &changes, 1, 0).is_err());
    let conditional = IssueSyncQuery::Changes {
        since_ms: 123,
        etag: empty.cursor.etag.clone(),
    };
    let same = decode(response(304, json!(null)), &conditional, 1, 0).unwrap();
    assert_eq!(same.cursor, empty.cursor);
    assert_eq!(same.data, IssueSyncData::Unchanged);
    assert_eq!(endpoint(&repository(), &conditional, 2).unwrap().1, None);
    assert!(decode(response(304, json!(null)), &conditional, 2, 0).is_err());
    let mut pr = issue(1);
    pr["pull_request"] = json!({});
    for (page, rows) in [(1, json!([pr])), (1, json!([issue(2)])), (2, json!([]))] {
        let delta = decode(response(200, rows), &conditional, page, 0).unwrap();
        assert_eq!(delta.cursor.etag, None);
        assert_eq!(delta.cursor.since_ms, 1_767_225_600_000);
    }
}

#[test]
fn full_pages_count_pr_rows_and_cannot_complete_at_the_page_or_quota_limit() {
    let query = IssueSyncQuery::Open { labels: vec![] };
    let mut row = issue(1);
    row["pull_request"] = json!({});
    let rows = json!(vec![row; 100]);
    let first = decode(response(200, rows.clone()), &query, 1, 0).unwrap();
    assert_eq!(first.next_page, Some(2));
    assert!(matches!(first.data, IssueSyncData::Page { issues, .. } if issues.is_empty()));
    let last = decode(response(200, rows.clone()), &query, MAX_PAGES, 0).unwrap();
    assert_eq!(last.data, IssueSyncData::PageLimit);
    let low = HttpResponse::new(
        200,
        vec![
            HttpHeader::new("X-RateLimit-Limit", "100"),
            HttpHeader::new("X-RateLimit-Remaining", "10"),
        ],
        serde_json::to_vec(&rows).unwrap(),
    );
    let stopped = decode(low, &query, 1, 0).unwrap();
    assert_eq!(stopped.data, IssueSyncData::RateLimited);
    assert!(stopped.retry_at_ms.is_some());
    assert!(decode(response(200, json!([issue(0)])), &query, 1, 0).is_err());
}

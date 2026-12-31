use crate::api::Operation;
use crate::issues::RemoteIssue;
use ash_http_client::HttpResponse;
use chrono::DateTime;
use github::Error;
use github::IssueReader;
use github::IssueScan;
use github::IssueScanResult;
use github::IssueSyncCursor;
use github::IssueSyncData;
use github::IssueSyncPage;
use github::IssueSyncQuery;
use github::Repository;
use github::Result;

#[cfg(test)]
#[path = "issue_sync_tests.rs"]
mod tests;

const MAX_PAGES: u32 = 100;
// GitHub's since is exclusive with second precision. Replay the boundary
// relative to the start of the first page, never the end of pagination.
const OVERLAP_MS: u64 = 120_000;

/// Return one page per invocation so a large repository never becomes one IPC message.
/// A fresh open baseline supersedes a long delta. Recent deltas still catch label removals.
pub(super) async fn scan(
    reader: &IssueReader,
    repository: &Repository,
    scan: IssueScan,
) -> Result<IssueScanResult> {
    const MAX_DELTA_AGE_MS: u64 = 24 * 60 * 60 * 1000;
    let first = !matches!(scan, IssueScan::Continue { .. });
    let (query, page, then_open, allow_missing) = match scan {
        IssueScan::Start {
            previous,
            reconcile,
            labels,
            started_ms,
        } => {
            let baseline = labels.filter(|_| reconcile);
            if let Some(cursor) = previous
                .filter(|c| !reconcile || started_ms.saturating_sub(c.since_ms) < MAX_DELTA_AGE_MS)
            {
                (
                    IssueSyncQuery::Changes {
                        since_ms: cursor.since_ms,
                        etag: cursor.etag,
                    },
                    1,
                    baseline,
                    false,
                )
            } else if let Some(labels) = baseline {
                (IssueSyncQuery::Open { labels }, 1, None, false)
            } else {
                return Ok(IssueScanResult::Page {
                    issues: vec![],
                    missing: None,
                    listed: false,
                    cursor: None,
                    next: None,
                    retry_at_ms: None,
                });
            }
        }
        IssueScan::Continue {
            query,
            page,
            then_open,
        } => {
            if matches!(query, IssueSyncQuery::Tracked { .. }) {
                return Err(Error::InvalidInput("Invalid list continuation".into()));
            }
            (query, page, then_open, false)
        }
        IssueScan::Confirm { number, listed } => (
            IssueSyncQuery::Tracked { number },
            1,
            None,
            listed && reader.authorization().is_some(),
        ),
    };
    let result = reader.sync_issues(repository, query.clone(), page).await?;
    let mut missing = None;
    let issues = match result.data {
        IssueSyncData::Page { issues, .. } => issues,
        IssueSyncData::Unchanged => Vec::new(),
        IssueSyncData::PageLimit => return Ok(IssueScanResult::PageLimit),
        IssueSyncData::RateLimited => {
            return Ok(IssueScanResult::RateLimited(
                result.retry_at_ms.unwrap_or_default(),
            ));
        }
        IssueSyncData::Missing => {
            // A private repository can look like a missing issue to a signed-out reader.
            let IssueSyncQuery::Tracked { number } = query else {
                return Err(Error::NotFound);
            };
            if !allow_missing {
                return Err(Error::NotFound);
            }
            missing = Some(number);
            Vec::new()
        }
    };
    let listed = matches!(query, IssueSyncQuery::Open { .. }) && result.next_page.is_none();
    let next = if let Some(next) = result.next_page {
        if next != page + 1 || next > MAX_PAGES {
            return Ok(IssueScanResult::PageLimit);
        }
        Some(IssueScan::Continue {
            query,
            page: next,
            then_open,
        })
    } else {
        then_open.map(|labels| IssueScan::Continue {
            query: IssueSyncQuery::Open { labels },
            page: 1,
            then_open: None,
        })
    };
    Ok(IssueScanResult::Page {
        issues,
        missing,
        listed,
        next,
        cursor: first.then_some(result.cursor),
        retry_at_ms: result.retry_at_ms,
    })
}

pub(super) async fn refresh(
    reader: &IssueReader,
    repository: &Repository,
    number: u64,
) -> Result<Option<github::Issue>> {
    match reader.issue_metadata(repository, number).await {
        Ok(metadata) => Ok(Some(metadata.issue)),
        Err(Error::NotFound) if reader.authorization().is_some() => Ok(None),
        Err(error) => Err(error),
    }
}

pub(super) async fn read<F>(
    repository: &Repository,
    query: IssueSyncQuery,
    page: u32,
    fetch: impl Fn(String, Option<String>) -> F,
) -> Result<IssueSyncPage>
where
    F: Future<Output = Result<HttpResponse>> + Send,
{
    if !(1..=MAX_PAGES).contains(&page) {
        return Err(Error::InvalidInput("Invalid issue sync page".into()));
    }
    let (endpoint, validator) = endpoint(repository, &query, page)?;
    let started = chrono::Utc::now().timestamp_millis() as u64;
    let response = fetch(endpoint, validator.map(str::to_owned)).await?;
    decode(response, &query, page, started)
}

fn endpoint<'a>(
    repository: &Repository,
    query: &'a IssueSyncQuery,
    page: u32,
) -> Result<(String, Option<&'a str>)> {
    let mut params = url::form_urlencoded::Serializer::new(String::new());
    let validator = match query {
        IssueSyncQuery::Tracked { number } => {
            if *number == 0 || page != 1 {
                return Err(Error::InvalidInput("Invalid tracked issue".into()));
            }
            return Ok((
                crate::endpoint(repository, &format!("issues/{number}")),
                None,
            ));
        }
        IssueSyncQuery::Open { labels } => {
            // A comma is a separator in the REST filter. The scheduler still
            // evaluates the full set of required labels locally.
            let labels = labels
                .iter()
                .filter(|name| !name.contains(','))
                .cloned()
                .collect::<Vec<_>>();
            crate::issues::validate_names(&labels, &[])?;
            params.append_pair("state", "open");
            if !labels.is_empty() {
                params.append_pair("labels", &labels.join(","));
            }
            None
        }
        IssueSyncQuery::Changes { since_ms, etag } => {
            let since = i64::try_from(*since_ms)
                .ok()
                .and_then(DateTime::from_timestamp_millis)
                .ok_or_else(|| Error::InvalidInput("Invalid issue sync time".into()))?;
            params.append_pair("state", "all").append_pair(
                "since",
                &since.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            );
            etag.as_deref().filter(|_| page == 1)
        }
    };
    params
        .append_pair("sort", "updated")
        .append_pair("direction", "desc")
        .append_pair("per_page", "100")
        .append_pair("page", &page.to_string());
    let endpoint = crate::endpoint(repository, &format!("issues?{}", params.finish()));
    Ok((endpoint, validator))
}

fn decode(
    response: HttpResponse,
    query: &IssueSyncQuery,
    page: u32,
    started: u64,
) -> Result<IssueSyncPage> {
    let header = |name: &str| {
        response
            .headers()
            .iter()
            .find(|h| h.name().eq_ignore_ascii_case(name))
            .map(|h| h.value().trim())
    };
    let number = |name| header(name).and_then(|v| v.parse::<u64>().ok());
    let server_time_ms = header("date")
        .and_then(|v| DateTime::parse_from_rfc2822(v).ok())
        .and_then(|v| u64::try_from(v.timestamp_millis()).ok());
    let now = chrono::Utc::now().timestamp_millis() as u64;
    let remaining = number("x-ratelimit-remaining");
    let limited = response.status() == 429
        || (response.status() == 403 && (remaining == Some(0) || number("retry-after").is_some()));
    // Keep a reserve for interactive operations. Reset is an absolute server time.
    let low = remaining.is_some_and(|left| left <= number("x-ratelimit-limit").unwrap_or(0) / 10);
    let retry_at_ms = (low || limited).then(|| {
        let reset = number("x-ratelimit-reset").map(|s| {
            s.saturating_mul(1000)
                .saturating_sub(server_time_ms.unwrap_or(now))
        });
        let delay = number("retry-after")
            .map(|s| s.saturating_mul(1000))
            .into_iter()
            .chain(reset)
            .max()
            .unwrap_or(3_600_000);
        now.saturating_add(delay.max(60_000))
    });
    let mut cursor = IssueSyncCursor {
        since_ms: server_time_ms.unwrap_or(started).saturating_sub(OVERLAP_MS),
        etag: None,
    };
    let mut next_page = None;
    let data = if limited {
        IssueSyncData::RateLimited
    } else if let IssueSyncQuery::Tracked { number } = query {
        if matches!(response.status(), 404 | 410) {
            IssueSyncData::Missing
        } else {
            let row = crate::api::decode_response::<RemoteIssue>(response, false, Operation::Read)?
                .into_issue();
            if row.number != *number || row.pull_request.is_some() {
                return Err(Error::InvalidResponse(
                    "Expected a tracked GitHub issue".into(),
                ));
            }
            IssueSyncData::Page {
                issues: vec![row],
                more: false,
                etag: None,
            }
        }
    } else if response.status() == 304 {
        let IssueSyncQuery::Changes {
            since_ms,
            etag: Some(etag),
        } = query
        else {
            return Err(Error::InvalidResponse("Unexpected GitHub 304".into()));
        };
        if page != 1 {
            return Err(Error::InvalidResponse("Unexpected GitHub 304".into()));
        }
        cursor = IssueSyncCursor {
            since_ms: *since_ms,
            etag: Some(etag.clone()),
        };
        IssueSyncData::Unchanged
    } else {
        let etag = header("etag")
            .filter(|v| v.len() <= 1024 && !v.chars().any(char::is_control))
            .map(str::to_owned);
        let rows: Vec<RemoteIssue> = crate::api::decode_response(response, false, Operation::Read)?;
        if rows.len() > 100 {
            return Err(Error::InvalidResponse("Unexpected issue page size".into()));
        }
        let more = rows.len() == 100;
        // A validator on the first page says nothing about later pages.
        // Reuse only an empty delta at the same exclusive lower bound.
        if let IssueSyncQuery::Changes { since_ms, .. } = query
            && page == 1
            && rows.is_empty()
            && etag.is_some()
        {
            cursor = IssueSyncCursor {
                since_ms: *since_ms,
                etag: etag.clone(),
            };
        }
        let issues = rows
            .into_iter()
            .map(RemoteIssue::into_issue)
            .filter(|issue| issue.pull_request.is_none())
            .collect();
        if more && page == MAX_PAGES {
            IssueSyncData::PageLimit
        } else if more && retry_at_ms.is_some() {
            IssueSyncData::RateLimited
        } else {
            next_page = more.then_some(page + 1);
            IssueSyncData::Page { issues, more, etag }
        }
    };
    if let IssueSyncData::Page { issues, .. } = &data
        && issues
            .iter()
            .any(|row| row.number == 0 || !matches!(row.state.as_str(), "open" | "closed"))
    {
        return Err(Error::InvalidResponse("Invalid issue in sync".into()));
    }
    Ok(IssueSyncPage {
        cursor,
        next_page,
        data,
        server_time_ms,
        retry_at_ms,
    })
}

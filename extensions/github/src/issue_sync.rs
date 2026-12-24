use crate::api::Operation;
use ash_http_client::HttpResponse;
use chrono::DateTime;
use github::Error;
use github::Issue;
use github::IssueSyncData;
use github::IssueSyncPage;
use github::IssueSyncQuery;
use github::Repository;
use github::Result;

pub(super) async fn read<F>(
    repository: &Repository,
    query: IssueSyncQuery,
    page: u32,
    fetch: impl Fn(String, Option<String>) -> F,
) -> Result<IssueSyncPage>
where
    F: Future<Output = Result<HttpResponse>> + Send,
{
    if !(1..=100).contains(&page) {
        return Err(Error::InvalidInput("Invalid issue sync page".into()));
    }
    let (endpoint, validator) = endpoint(repository, &query, page)?;
    let response = fetch(endpoint, validator.map(str::to_owned)).await?;
    decode(response, &query, validator.is_some())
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
            crate::issues::validate_names(labels, &[])?;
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
    conditional: bool,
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
    let data = if limited {
        IssueSyncData::RateLimited
    } else if let IssueSyncQuery::Tracked { number } = query {
        if matches!(response.status(), 404 | 410) {
            IssueSyncData::Missing
        } else {
            let row: Issue = crate::api::decode_response(response, false, Operation::Read)?;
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
    } else if response.status() == 304 && conditional {
        IssueSyncData::Unchanged
    } else {
        let etag = header("etag")
            .filter(|v| v.len() <= 1024 && !v.chars().any(char::is_control))
            .map(str::to_owned);
        let rows: Vec<Issue> = crate::api::decode_response(response, false, Operation::Read)?;
        if rows.len() > 100 {
            return Err(Error::InvalidResponse("Unexpected issue page size".into()));
        }
        let more = rows.len() == 100;
        let issues = rows
            .into_iter()
            .filter(|issue| issue.pull_request.is_none())
            .collect();
        IssueSyncData::Page { issues, more, etag }
    };
    Ok(IssueSyncPage {
        data,
        server_time_ms,
        retry_at_ms,
    })
}

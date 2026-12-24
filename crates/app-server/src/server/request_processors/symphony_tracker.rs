use super::RpcError;
use super::github_processor::github_error;
use super::symphony_operations::error;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_async_utils::CancellationToken;
use ash_symphony::Issue;
use ash_symphony::IssueBatch;
use ash_symphony::PublishError;
use ash_symphony::SyncCheckpoint;
use ash_symphony::SyncError;
use ash_symphony::SyncInput;
use ash_symphony::Tracker;
use ash_symphony::Workflow;
use github::IssueSyncData;
use github::IssueSyncQuery;
use std::collections::BTreeMap;
use tokio_util::context::RuntimeExt as _;

/// Coordinates the existing owners needed by the symphony tracker adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait SymphonyTrackerRequestProcessorContext: Send + Sync {
    fn github_processor(
        &self,
    ) -> Result<&super::github_processor::GitHubRequestProcessor, RpcError>;

    fn github_client(&self, cancellation: &CancellationToken) -> Result<github::GitHub, RpcError> {
        self.github_processor()?.client(cancellation)
    }
}

pub(super) struct SymphonyTrackerRequestProcessor<
    'ctx,
    C: SymphonyTrackerRequestProcessorContext + ?Sized,
> {
    context: &'ctx C,
}

impl<'ctx, C: SymphonyTrackerRequestProcessorContext + ?Sized>
    SymphonyTrackerRequestProcessor<'ctx, C>
{
    pub(super) fn new(context: &'ctx C) -> Self {
        Self { context }
    }
}

impl<'ctx, C: SymphonyTrackerRequestProcessorContext + ?Sized>
    SymphonyTrackerRequestProcessor<'ctx, C>
{
    pub(super) async fn create_issue(
        &self,
        repo: &str,
        title: &str,
        body: &str,
        labels: &[String],
        cancellation: &CancellationToken,
    ) -> Result<Issue, PublishError<RpcError>> {
        let (owner, name) = repo
            .split_once('/')
            .ok_or_else(|| ash_symphony::Error::Invalid("invalid repository".into()))?;
        let repository = github::Repository::new("github.com".into(), owner.into(), name.into())
            .map_err(|err| PublishError::Rejected(github_error(err)))?;
        let request = github::CreateIssue {
            title,
            body,
            labels,
            assignees: &[],
        };
        let github = self
            .context
            .github_client(cancellation)
            .map_err(PublishError::Rejected)?;
        if !github
            .authorization()
            .host
            .eq_ignore_ascii_case("github.com")
        {
            return Err(PublishError::Rejected(github_error(
                github::Error::AuthenticationRequired,
            )));
        }
        let runtime = super::request_dispatch::runtime().map_err(|err| {
            PublishError::Rejected(RpcError::with_details(
                -32070,
                AppServerErrorName::GitHubUnavailable,
                err.to_string(),
            ))
        })?;
        let issue = runtime
            .wrap(github.create_issue(&repository, request))
            .await
            .map_err(|err| match err {
                github::Error::SubmissionUncertain => PublishError::Uncertain,
                err => PublishError::Rejected(github_error(err)),
            })?;
        Ok(tracked_issue(repo, issue))
    }

    pub(crate) async fn poll_symphony(
        &self,
        workflow: &Workflow,
        input: &SyncInput,
        cancellation: &CancellationToken,
    ) -> Result<IssueBatch, SyncError> {
        let Tracker::Github { repo } = &workflow.tracker else {
            return Ok(IssueBatch::default());
        };
        self.read_tracker(repo, cancellation, async |reader, repository| {
            poll_issues(reader, repository, repo, workflow, input, cancellation).await
        })
        .await?
    }

    pub(crate) async fn refresh_symphony(
        &self,
        workflow: &Workflow,
        id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Option<Issue>, String> {
        let Tracker::Github { repo } = &workflow.tracker else {
            return Ok(None);
        };
        self.read_tracker(repo, cancellation, async |reader, repository| {
            refresh_issue(reader, repository, repo, id).await
        })
        .await
    }

    async fn read_tracker<T>(
        &self,
        repo: &str,
        cancellation: &CancellationToken,
        read: impl AsyncFn(&github::IssueReader, &github::Repository) -> github::Result<T>,
    ) -> Result<T, String> {
        let (owner, name) = repo.split_once('/').ok_or("symphony.pullInvalid")?;
        let processor = self.context.github_processor().map_err(pull_error)?;
        let runtime = super::request_dispatch::runtime().map_err(|_| "symphony.pullUnavailable")?;
        let read = &read;
        runtime
            .wrap(
                processor.read_repository(None, None, cancellation, |reader| async move {
                    let host = reader
                        .authorization()
                        .map_or("github.com", |grant| &grant.host);
                    let repository =
                        github::Repository::new(host.into(), owner.into(), name.into())?;
                    read(&reader, &repository).await
                }),
            )
            .await
            .map_err(pull_error)
    }
}

const DAY_MS: u64 = 24 * 60 * 60 * 1000;
// GitHub's since is exclusive and has second precision. Anchor it before page
// one, not at the end of pagination, and replay the boundary idempotently.
const OVERLAP_MS: u64 = 120_000;

fn sync_queries(
    repo: &str,
    workflow: &Workflow,
    input: &SyncInput,
    previous: Option<&SyncCheckpoint>,
    started: u64,
    full: bool,
) -> github::Result<Vec<IssueSyncQuery>> {
    let mut queries = Vec::new();
    // After a long absence the open baseline plus checks of known jobs bounds
    // the cost independently of how many unrelated issues have closed since.
    if let Some(cursor) = previous
        && (!full || started.saturating_sub(cursor.since_ms) < DAY_MS)
    {
        // A remote label filter would hide removals. Apply it locally.
        queries.push(IssueSyncQuery::Changes {
            since_ms: cursor.since_ms,
            etag: cursor.etag.clone(),
        });
    }
    if full {
        if !workflow.published_only {
            // GitHub treats commas as separators. The scheduler checks every name.
            queries.push(IssueSyncQuery::Open {
                labels: workflow
                    .required_labels
                    .iter()
                    .filter(|name| !name.contains(','))
                    .cloned()
                    .collect(),
            });
        }
        // Page boundaries can move. Confirm missing open jobs individually
        // before closing anything, including jobs outside the label filter.
        for id in input.tracked.union(&workflow.published_ids) {
            queries.push(IssueSyncQuery::Tracked {
                number: issue_number(repo, id)?,
            });
        }
    }

    Ok(queries)
}

async fn poll_issues(
    reader: &github::IssueReader,
    repository: &github::Repository,
    repo: &str,
    workflow: &Workflow,
    input: &SyncInput,
    cancellation: &CancellationToken,
) -> github::Result<Result<IssueBatch, SyncError>> {
    let started = ash_symphony::now();
    let account_id = reader.authorization().map(|grant| grant.account_id.clone());
    let previous = input
        .checkpoint
        .as_ref()
        .filter(|c| c.account_id == account_id);
    let full = previous.is_none_or(|c| started.saturating_sub(c.last_full_ms) >= DAY_MS);
    let queries = sync_queries(repo, workflow, input, previous, started, full)?;
    let mut checkpoint = SyncCheckpoint {
        account_id,
        since_ms: started.saturating_sub(OVERLAP_MS),
        last_full_ms: previous
            .filter(|_| !full)
            .map_or(started, |c| c.last_full_ms),
        etag: None,
    };
    let mut batch = IssueBatch::default();
    let mut issues = BTreeMap::<String, Issue>::new();
    for (index, query) in queries.into_iter().enumerate() {
        if let IssueSyncQuery::Tracked { number } = &query
            && issues.contains_key(&format!("{repo}#{number}"))
        {
            continue;
        }
        for page in 1..=100 {
            cancellation.check().map_err(|_| github::Error::Cancelled)?;
            if batch.retry_at_ms > 0 {
                return Ok(Err(limited(batch.retry_at_ms)));
            }
            let result = reader.sync_issues(repository, query.clone(), page).await?;
            batch.retry_at_ms = result.retry_at_ms.unwrap_or_default();
            if index == 0 && page == 1 {
                checkpoint.since_ms = result
                    .server_time_ms
                    .unwrap_or(started)
                    .saturating_sub(OVERLAP_MS);
            }
            let (rows, more, etag) = match result.data {
                IssueSyncData::RateLimited => return Ok(Err(limited(batch.retry_at_ms))),
                IssueSyncData::Unchanged => {
                    let IssueSyncQuery::Changes {
                        since_ms,
                        etag: Some(ref etag),
                    } = query
                    else {
                        return Err(github::Error::InvalidResponse(
                            "Unexpected GitHub 304".into(),
                        ));
                    };
                    checkpoint.since_ms = since_ms;
                    checkpoint.etag = Some(etag.clone());
                    break;
                }
                IssueSyncData::Missing => {
                    // An ID alone cannot distinguish an inaccessible repository
                    // from a deleted issue. Require a successful list on this read.
                    let IssueSyncQuery::Tracked { number } = query else {
                        return Err(github::Error::NotFound);
                    };
                    if workflow.published_only || reader.authorization().is_none() {
                        return Err(github::Error::NotFound);
                    }
                    batch.missing.insert(format!("{repo}#{number}"));
                    break;
                }
                IssueSyncData::Page { issues, more, etag } => (issues, more, etag),
            };
            // Only an empty, single-page delta can be reused without a body.
            // A validator on the first page says nothing about later pages.
            if let IssueSyncQuery::Changes { since_ms, .. } = &query
                && page == 1
                && !more
                && rows.is_empty()
                && etag.is_some()
            {
                checkpoint.since_ms = *since_ms;
                checkpoint.etag = etag;
            }
            for row in rows {
                if row.number == 0 || !matches!(row.state.as_str(), "open" | "closed") {
                    return Err(github::Error::InvalidResponse(
                        "Invalid issue in sync".into(),
                    ));
                }
                let issue = tracked_issue(repo, row);
                if !input.tracked.contains(&issue.id)
                    && !input.retired.contains(&issue.id)
                    && !workflow.published_ids.contains(&issue.id)
                    && !workflow.active(&issue)
                {
                    continue;
                }
                if issues
                    .get(&issue.id)
                    .is_none_or(|old| old.updated_at_ms() <= issue.updated_at_ms())
                {
                    issues.insert(issue.id.clone(), issue);
                }
            }
            if issues.len() > 2000 {
                return Ok(Err("symphony.pullIssueLimit".into()));
            }
            if !more {
                break;
            }
            if page == 100 {
                return Ok(Err("symphony.pullPageLimit".into()));
            }
        }
    }
    batch.issues = issues.into_values().collect();
    batch.checkpoint = checkpoint;
    Ok(Ok(batch))
}

fn issue_number(repo: &str, id: &str) -> github::Result<u64> {
    id.strip_prefix(&format!("{repo}#"))
        .and_then(|number| number.parse().ok())
        .ok_or_else(|| github::Error::InvalidInput("Invalid GitHub issue ID".into()))
}

fn limited(retry_at_ms: u64) -> SyncError {
    SyncError {
        message: "symphony.pullRateLimited".into(),
        retry_at_ms,
    }
}

async fn refresh_issue(
    reader: &github::IssueReader,
    repository: &github::Repository,
    repo: &str,
    id: &str,
) -> github::Result<Option<Issue>> {
    let number = issue_number(repo, id)?;
    match reader.issue_metadata(repository, number).await {
        Ok(metadata) => Ok(Some(tracked_issue(repo, metadata.issue))),
        // A signed-out 404 may hide an entire private repository.
        Err(github::Error::NotFound) if reader.authorization().is_some() => Ok(None),
        Err(error) => Err(error),
    }
}

// Only stable, localizable reasons are persisted in the scheduler store.
fn pull_error(error: RpcError) -> String {
    use AppServerErrorName::*;
    match error.message {
        AccountAuthenticationRequired => "symphony.pullAuthentication",
        GitHubPermissionDenied => "symphony.pullDenied",
        GitHubRateLimited => "symphony.pullRateLimited",
        GitHubNotFound => "symphony.pullNotFound",
        GitHubTimedOut => "symphony.pullTimedOut",
        AccountUnavailable | GitHubUnavailable => "symphony.pullUnavailable",
        InvalidParams => "symphony.pullInvalid",
        GitHubConflict => "symphony.pullConflict",
        RequestCancelled => "symphony.pullCancelled",
        GitHubOperationFailed => "symphony.pullResponse",
        _ => "symphony.pullFailed",
    }
    .into()
}

pub(super) fn tracked_issue(repo: &str, issue: github::Issue) -> Issue {
    let identifier = format!("{repo}#{}", issue.number);
    let assignees: Vec<_> = issue.assignees.into_iter().map(|user| user.login).collect();
    let (milestone, due_at) = match issue.milestone {
        Some(milestone) => (Some(milestone.title), milestone.due_on),
        None => (None, None),
    };
    Issue {
        id: identifier.clone(),
        identifier,
        title: issue.title,
        description: issue.body.unwrap_or_default(),
        state: issue.state,
        url: Some(issue.html_url),
        labels: issue.labels.into_iter().map(|label| label.name).collect(),
        priority: None,
        created_at: issue.created_at,
        updated_at: Some(issue.updated_at),
        closed_at: issue.closed_at,
        milestone,
        due_at,
        creator: issue.user.map(|user| user.login),
        parent_issue_id: issue
            .parent_issue_url
            .as_deref()
            .and_then(parent_identifier),
        branch_name: None,
        assignee_id: assignees.first().cloned(),
        assignees,
        blocked_by: BTreeMap::new(),
        local: false,
        dispatchable: issue.pull_request.is_none(),
    }
}

/// Parents can be in another repository. Extract only the stable identifier,
/// without following the URL or forwarding its query to the board.
fn parent_identifier(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    if !matches!(url.scheme(), "https" | "http") {
        return None;
    }
    let mut parts = url.path_segments()?.rev();
    let number = parts.next()?.parse::<u64>().ok()?;
    if number == 0 || parts.next()? != "issues" {
        return None;
    }
    let repo = parts.next()?;
    let owner = parts.next()?;
    match owner {
        "repositories" if repo.parse::<u64>().is_ok() => Some(format!("{repo}#{number}")),
        _ if parts.next()? == "repos" && !owner.is_empty() && !repo.is_empty() => {
            Some(format!("{owner}/{repo}#{number}"))
        }
        _ => None,
    }
}

pub(super) fn publish_error(err: PublishError<RpcError>) -> RpcError {
    match err {
        PublishError::Scheduler(err) => error(err),
        PublishError::Rejected(err) => err,
        PublishError::Uncertain => github_error(github::Error::SubmissionUncertain),
    }
}

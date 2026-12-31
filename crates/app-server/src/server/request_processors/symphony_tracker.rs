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
use github::IssueScan;
use github::IssueScanResult;
use std::collections::BTreeMap;

/// Coordinates the existing owners needed by the symphony tracker adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait SymphonyTrackerRequestProcessorContext: Send + Sync {
    fn github_processor(
        &self,
    ) -> Result<&super::github_processor::GitHubRequestProcessor, RpcError>;

    async fn github_client(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<github::GitHub, RpcError> {
        self.github_processor()?.client(cancellation).await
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
            .await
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
        let issue = github
            .create_issue(&repository, request)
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
        self.read_tracker(repo, cancellation, |reader, repository| async move {
            poll_issues(&reader, &repository, repo, workflow, input, cancellation).await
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
        self.read_tracker(repo, cancellation, |reader, repository| async move {
            let issue = reader
                .refresh_issue(&repository, issue_number(repo, id)?)
                .await?;
            Ok(issue.map(|item| tracked_issue(repo, item)))
        })
        .await
    }

    async fn read_tracker<T, F: Future<Output = github::Result<T>> + Send>(
        &self,
        repo: &str,
        cancellation: &CancellationToken,
        read: impl Fn(github::IssueReader, github::Repository) -> F + Send + Sync,
    ) -> Result<T, String> {
        let (owner, name) = repo.split_once('/').ok_or("symphony.pullInvalid")?;
        let processor = self.context.github_processor().map_err(pull_error)?;
        let read = &read;
        processor
            .read_repository(None, None, cancellation, |reader| async move {
                let host = reader
                    .authorization()
                    .map_or("github.com", |grant| &grant.host);
                let repository = github::Repository::new(host.into(), owner.into(), name.into())?;
                read(reader, repository).await
            })
            .await
            .map_err(pull_error)
    }
}

const DAY_MS: u64 = 24 * 60 * 60 * 1000;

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
    let mut pending = Some(IssueScan::Start {
        previous: previous.map(|c| github::IssueSyncCursor {
            since_ms: c.since_ms,
            etag: c.etag.clone(),
        }),
        reconcile: full,
        labels: (!workflow.published_only).then(|| workflow.required_labels.clone()),
        started_ms: started,
    });
    let mut tracked = input.tracked.union(&workflow.published_ids);
    let mut first = true;
    let mut listed = false;
    let mut checkpoint = SyncCheckpoint {
        account_id,
        since_ms: started,
        last_full_ms: previous
            .filter(|_| !full)
            .map_or(started, |c| c.last_full_ms),
        etag: None,
    };
    let mut batch = IssueBatch::default();
    let mut issues = BTreeMap::<String, Issue>::new();
    loop {
        let scan = if let Some(scan) = pending.take() {
            scan
        } else if full && let Some(id) = tracked.find(|id| !issues.contains_key(*id)) {
            IssueScan::Confirm {
                number: issue_number(repo, id)?,
                listed,
            }
        } else {
            break;
        };
        cancellation.check().map_err(|_| github::Error::Cancelled)?;
        if batch.retry_at_ms > 0 {
            return Ok(Err(limited(batch.retry_at_ms)));
        }
        let result = reader.scan_issues(repository, scan).await?;
        cancellation.check().map_err(|_| github::Error::Cancelled)?;
        let rows = match result {
            IssueScanResult::PageLimit => return Ok(Err("symphony.pullPageLimit".into())),
            IssueScanResult::RateLimited(at) => return Ok(Err(limited(at))),
            IssueScanResult::Page {
                issues,
                missing,
                listed: completed_list,
                cursor,
                next,
                retry_at_ms,
            } => {
                listed |= completed_list;
                if first && let Some(cursor) = cursor {
                    checkpoint.since_ms = cursor.since_ms;
                    checkpoint.etag = cursor.etag;
                    first = false;
                }
                if let Some(number) = missing {
                    batch.missing.insert(format!("{repo}#{number}"));
                }
                pending = next;
                batch.retry_at_ms = retry_at_ms.unwrap_or_default();
                issues
            }
        };
        for row in rows {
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
    }
    batch.issues = issues.into_values().collect();
    batch.checkpoint = checkpoint;
    Ok(Ok(batch))
}

pub(super) fn issue_number(repo: &str, id: &str) -> github::Result<u64> {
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
        parent_issue_id: issue.parent_issue_id,
        branch_name: None,
        assignee_id: assignees.first().cloned(),
        assignees,
        blocked_by: BTreeMap::new(),
        local: false,
        dispatchable: issue.pull_request.is_none(),
    }
}

pub(super) fn publish_error(err: PublishError<RpcError>) -> RpcError {
    match err {
        PublishError::Scheduler(err) => error(err),
        PublishError::Rejected(err) => err,
        PublishError::Uncertain => github_error(github::Error::SubmissionUncertain),
    }
}

use super::RpcError;
use super::github_processor::github_error;
use super::symphony_operations::error;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_async_utils::CancellationToken;
use ash_symphony::Issue;
use ash_symphony::PublishError;
use ash_symphony::Tracker;
use ash_symphony::Workflow;
use std::collections::BTreeMap;

/// Coordinates the existing owners needed by the symphony tracker adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait SymphonyTrackerRequestProcessorContext: Send + Sync {
    fn github_client(
        &self,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<github::GitHub, RpcError>;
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
    pub(super) fn create_issue(
        &self,
        repo: &str,
        title: &str,
        body: &str,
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
            labels: &[],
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
            .block_on(github.create_issue(&repository, request))
            .map_err(|err| match err {
                github::Error::SubmissionUncertain => PublishError::Uncertain,
                err => PublishError::Rejected(github_error(err)),
            })?;
        Ok(tracked_issue(repo, issue))
    }

    pub(crate) fn poll_symphony(
        &self,
        workflow: &Workflow,
        cancellation: &CancellationToken,
    ) -> Result<Vec<Issue>, String> {
        match &workflow.tracker {
            Tracker::Local => Ok(Vec::new()),
            Tracker::Github { repo } => {
                let (owner, name) = repo.split_once('/').ok_or("Invalid GitHub repository")?;
                let github = self
                    .context
                    .github_client(cancellation)
                    .map_err(|error| error.to_string())?;
                let repository = github::Repository::new(
                    github.authorization().host.clone(),
                    owner.into(),
                    name.into(),
                )
                .map_err(|error| error.to_string())?;
                let runtime =
                    super::request_dispatch::runtime().map_err(|error| error.to_string())?;
                let mut issues = Vec::new();
                // Until the first explicit pull, refresh only issues posted from this board.
                if workflow.published_only {
                    for id in &workflow.published_ids {
                        if let Some(issue) = self.refresh_symphony(workflow, id, cancellation)? {
                            issues.push(issue);
                        }
                    }
                    return Ok(issues);
                }
                // GitHub treats commas as separators. The scheduler still checks
                // every selected name, including names the API cannot express.
                let labels: Vec<_> = workflow
                    .required_labels
                    .iter()
                    .filter(|name| !name.contains(','))
                    .cloned()
                    .collect();
                // Read both states before reconciling. A failed page never retires existing work.
                for state in [github::IssueState::Open, github::IssueState::Closed] {
                    let mut page = 1;
                    loop {
                        cancellation.check().map_err(|error| error.to_string())?;
                        let result = runtime
                            .block_on(github.issues(&repository, &labels, state, page))
                            .map_err(|_| {
                                "GitHub issue polling failed; check account access".to_owned()
                            })?;
                        for issue in result
                            .issues
                            .into_iter()
                            .filter(|issue| issue.pull_request.is_none())
                        {
                            issues.push(tracked_issue(repo, issue));
                        }
                        if issues.len() > 2000 {
                            return Err(
                                "GitHub workflow exceeds 2000 issues; select a smaller repository"
                                    .into(),
                            );
                        }
                        match result.next_page {
                            Some(next) if next > page && next <= 100 => page = next,
                            Some(_) => {
                                return Err(
                                    "GitHub issue pagination exceeds the workflow limit".into()
                                );
                            }
                            None => break,
                        }
                    }
                }
                // Import filters do not remove issues deliberately created in this project.
                if !labels.is_empty() {
                    for id in &workflow.published_ids {
                        if !issues.iter().any(|issue| &issue.id == id)
                            && let Some(issue) =
                                self.refresh_symphony(workflow, id, cancellation)?
                        {
                            issues.push(issue);
                        }
                    }
                }
                Ok(issues)
            }
        }
    }

    pub(crate) fn refresh_symphony(
        &self,
        workflow: &Workflow,
        id: &str,
        cancellation: &CancellationToken,
    ) -> Result<Option<Issue>, String> {
        match &workflow.tracker {
            Tracker::Github { repo } => {
                let number = id
                    .strip_prefix(&format!("{repo}#"))
                    .and_then(|number| number.parse().ok())
                    .ok_or("Invalid GitHub issue ID")?;
                let (owner, name) = repo.split_once('/').ok_or("Invalid GitHub repository")?;
                let github = self
                    .context
                    .github_client(cancellation)
                    .map_err(|error| error.to_string())?;
                let repository = github::Repository::new(
                    github.authorization().host.clone(),
                    owner.into(),
                    name.into(),
                )
                .map_err(|error| error.to_string())?;
                let result = super::request_dispatch::runtime()
                    .map_err(|error| error.to_string())?
                    .block_on(github.issue(&repository, number));
                match result {
                    Ok(snapshot) => Ok(Some(tracked_issue(repo, snapshot.issue))),
                    Err(github::Error::NotFound) => Ok(None),
                    Err(_) => Err("GitHub issue refresh failed; check account access".into()),
                }
            }
            Tracker::Local => Ok(None),
        }
    }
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

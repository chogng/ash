use super::RpcError;
use ash_async_utils::CancellationToken;
use ash_symphony::Issue;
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
                // Read both states before reconciling. A failed page never retires existing work.
                for state in [github::IssueState::Open, github::IssueState::Closed] {
                    let mut page = 1;
                    loop {
                        cancellation.check().map_err(|error| error.to_string())?;
                        let result = runtime
                            .block_on(github.issues(&repository, state, page))
                            .map_err(|_| {
                                "GitHub issue polling failed; check account access".to_owned()
                            })?;
                        for issue in result
                            .issues
                            .into_iter()
                            .filter(|issue| issue.pull_request.is_none())
                        {
                            issues.push(Issue {
                                id: format!("{repo}#{}", issue.number),
                                identifier: format!("{repo}#{}", issue.number),
                                title: issue.title,
                                description: issue.body.unwrap_or_default(),
                                state: issue.state,
                                url: Some(issue.html_url),
                                labels: issue.labels.into_iter().map(|label| label.name).collect(),
                                priority: None,
                                created_at: issue.created_at,
                                updated_at: Some(issue.updated_at),
                                branch_name: None,
                                assignee_id: None,
                                blocked_by: BTreeMap::new(),
                                local: false,
                                dispatchable: true,
                            });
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
                    Ok(snapshot) => {
                        let issue = snapshot.issue;
                        Ok(Some(Issue {
                            id: id.into(),
                            identifier: id.into(),
                            title: issue.title,
                            description: issue.body.unwrap_or_default(),
                            state: issue.state,
                            url: Some(issue.html_url),
                            labels: issue.labels.into_iter().map(|label| label.name).collect(),
                            priority: None,
                            created_at: issue.created_at,
                            updated_at: Some(issue.updated_at),
                            branch_name: None,
                            assignee_id: None,
                            blocked_by: BTreeMap::new(),
                            local: false,
                            dispatchable: issue.pull_request.is_none(),
                        }))
                    }
                    Err(github::Error::NotFound) => Ok(None),
                    Err(_) => Err("GitHub issue refresh failed; check account access".into()),
                }
            }
            Tracker::Local => Ok(None),
        }
    }
}

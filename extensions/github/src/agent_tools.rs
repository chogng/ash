//! Dispatch an authorized tool and project its model-visible result.
use github::GitHubRequest;
use github::GitHubResponse;
use github::GitHubToolArguments as Arguments;
use github::GitHubToolOperation as Operation;
use github::GitHubToolState as State;
use github::MAX_TOOL_ID as MAX_ID;
use github::Repository;
use serde_json::Value;
use serde_json::json;

const HOST: &str = "github.com";
const CHECK_TEXT_BYTES: usize = 8_192;

pub(super) async fn execute(
    client: &crate::GitHub,
    operation: Operation,
    arguments: Arguments,
) -> github::Result<GitHubResponse> {
    let account = &client.authorization.account_id;
    if client.authorization.host != HOST
        || arguments
            .account_id
            .as_ref()
            .is_some_and(|id| id != account)
        || (operation.requires_account() && arguments.account_id.is_none())
    {
        return Err(github::Error::AuthenticationRequired);
    }
    let request = request(operation, &arguments)?;
    let response = Box::pin(crate::dispatch::dispatch(client, request)).await?;
    let output = project(operation, &arguments, account, response)?;
    Ok(GitHubResponse::AgentTool { operation, output })
}

fn project(
    operation: Operation,
    arguments: &Arguments,
    account: &str,
    response: GitHubResponse,
) -> github::Result<Value> {
    let result = match (operation, response) {
        (Operation::Repository, GitHubResponse::Repository(repo)) => {
            json!({"account_id": account, "repository": repo})
        }
        (Operation::Issues, GitHubResponse::Issues(page) | GitHubResponse::SearchIssues(page)) => {
            json!({
                "account_id": account,
                "next_page": page.next_page,
                "notice": page.notice,
                "issues": page.issues.into_iter().map(|item| json!({
                    "number": item.number,
                    "title": item.title,
                    "state": item.state,
                    "url": item.html_url,
                    "updated_at": item.updated_at,
                })).collect::<Vec<_>>(),
            })
        }
        (Operation::Issue, GitHubResponse::IssueMetadata(metadata)) => {
            issue_result(&account, metadata.issue)
        }
        (Operation::CreateIssue, GitHubResponse::CreateIssue(issue))
        | (Operation::UpdateIssue, GitHubResponse::UpdateIssue(issue)) => {
            issue_result(&account, issue)
        }
        (Operation::Comments, GitHubResponse::Comments(mut page)) => {
            for comment in &mut page.items {
                comment.body = bounded_text(&comment.body, 1_024);
            }
            json!({"account_id": account, "next_page": page.next_page, "comments": page.items})
        }
        (Operation::Labels, GitHubResponse::IssueLabels(labels)) => names_page(
            &account,
            arguments.page,
            "labels",
            labels.into_iter().map(|label| label.name),
        ),
        (Operation::Assignees, GitHubResponse::IssueAssignees(users)) => names_page(
            &account,
            arguments.page,
            "assignees",
            users.into_iter().map(|user| user.login),
        ),
        (Operation::CreateComment, GitHubResponse::CreateComment(comment)) => json!({
            "account_id": account, "id": comment.id, "url": comment.html_url,
        }),
        (Operation::PullRequests, GitHubResponse::PullRequests(page)) => json!({
            "account_id": account,
            "next_page": page.next_page,
            "pull_requests": page.pull_requests.into_iter().map(|pr| json!({
                "number": pr.number,
                "title": pr.title,
                "state": pr.state,
                "url": pr.html_url,
                "head_sha": pr.head.sha,
                "draft": pr.draft,
            })).collect::<Vec<_>>(),
        }),
        (Operation::Files, GitHubResponse::PullRequestFiles(page)) => json!({
            "account_id": account,
            "next_page": page.next_page,
            "limit_reached": page.limit_reached,
            "files": page.files.into_iter().map(|file| json!({
                "path": file.filename,
                "previous_path": file.previous_filename,
                "status": file.status,
                "additions": file.additions,
                "deletions": file.deletions,
            })).collect::<Vec<_>>(),
        }),
        (Operation::Reviews, GitHubResponse::PullRequestReviews(mut page)) => {
            for review in &mut page.items {
                review.body = bounded_text(&review.body, 1_024);
            }
            json!({"account_id": account, "next_page": page.next_page, "reviews": page.items})
        }
        (Operation::CreatePullRequest, GitHubResponse::CreatePullRequest(pr))
        | (Operation::PullRequest, GitHubResponse::PullRequest(pr)) => json!({
            "account_id": account,
            "number": pr.number,
            "url": pr.html_url,
            "title": pr.title,
            "state": pr.state,
            "draft": pr.draft,
            "head_sha": pr.head.sha,
            "body": pr.body.as_deref().map(|body| bounded_text(body, 4_096)),
        }),
        (Operation::Checks, GitHubResponse::Checks(checks)) => json!({
            "account_id": account,
            "head_sha": arguments.head_sha,
            "checks": checks,
        }),
        (Operation::CheckDetails, GitHubResponse::CheckDetails(details)) => json!({
            "account_id": account,
            "head_sha": arguments.head_sha,
            "check_id": arguments.check_id,
            "title": details.title,
            "summary": bounded_text(&details.summary, CHECK_TEXT_BYTES),
            "text": bounded_text(&details.text, CHECK_TEXT_BYTES),
            "annotations": details.annotations.into_iter().map(|annotation| json!({
                "path": annotation.path,
                "start_line": annotation.start_line,
                "end_line": annotation.end_line,
                "level": annotation.annotation_level,
                "message": bounded_text(&annotation.message, 512),
            })).collect::<Vec<_>>(),
            "next_page": details.next_page,
        }),
        _ if operation.writes() => return Err(github::Error::SubmissionUncertain),
        _ => {
            return Err(github::Error::InvalidResponse(
                "GitHub provider returned a different operation".into(),
            ));
        }
    };
    Ok(result)
}
fn request(operation: Operation, arguments: &Arguments) -> github::Result<GitHubRequest> {
    let repository = Repository::new(
        HOST.into(),
        arguments.owner.clone(),
        arguments.repository.clone(),
    )?;
    let number = || positive_id(arguments.number, "Issue or pull request number");
    let head_sha = || {
        arguments
            .head_sha
            .as_deref()
            .filter(|sha| sha.len() == 40 && sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
            .map(str::to_owned)
            .ok_or_else(|| invalid("Use the complete head_sha returned by github_pr_read"))
    };
    let state = || {
        arguments
            .state
            .map(|state| match state {
                State::Open => github::IssueState::Open,
                State::Closed => github::IssueState::Closed,
            })
            .ok_or_else(|| invalid("Select open or closed"))
    };
    let page = || {
        arguments
            .page
            .filter(|page| (1..=operation.max_page()).contains(page))
            .ok_or_else(|| invalid("Invalid GitHub page"))
    };
    let body = || {
        arguments
            .body
            .clone()
            .ok_or_else(|| invalid("Provide a body"))
    };
    let title = || {
        arguments
            .title
            .clone()
            .ok_or_else(|| invalid("Provide a title"))
    };
    let request = match operation {
        Operation::Repository => GitHubRequest::Repository { repository },
        Operation::Issues => match &arguments.query {
            Some(query) if !query.trim().is_empty() => GitHubRequest::SearchIssues {
                repository,
                query: query.clone(),
                state: state()?,
                page: page()?,
            },
            _ => GitHubRequest::Issues {
                repository,
                labels: Vec::new(),
                state: state()?,
                page: page()?,
            },
        },
        Operation::Issue => GitHubRequest::IssueMetadata {
            repository,
            number: number()?,
        },
        Operation::Comments => GitHubRequest::Comments {
            repository,
            number: number()?,
            page: page()?,
        },
        Operation::Labels => {
            page()?;
            GitHubRequest::IssueLabels { repository }
        }
        Operation::Assignees => {
            page()?;
            GitHubRequest::IssueAssignees { repository }
        }
        Operation::CreateIssue => GitHubRequest::CreateIssue {
            repository,
            request: github::OwnedCreateIssue {
                title: title()?,
                body: body()?,
                labels: arguments
                    .labels
                    .clone()
                    .ok_or_else(|| invalid("Provide labels"))?,
                assignees: arguments
                    .assignees
                    .clone()
                    .ok_or_else(|| invalid("Provide assignees"))?,
            },
        },
        Operation::UpdateIssue => {
            if arguments.title.is_none()
                && arguments.body.is_none()
                && arguments.state.is_none()
                && arguments.labels.is_none()
                && arguments.assignees.is_none()
            {
                return Err(invalid("Issue update is empty"));
            }
            GitHubRequest::UpdateIssue {
                expected: None,
                repository,
                number: number()?,
                update: github::OwnedUpdateIssue {
                    title: arguments.title.clone(),
                    body: arguments.body.clone(),
                    state: arguments.state.map(|state| match state {
                        State::Open => github::IssueState::Open,
                        State::Closed => github::IssueState::Closed,
                    }),
                    labels: arguments.labels.clone(),
                    assignees: arguments.assignees.clone(),
                },
            }
        }
        Operation::CreateComment => GitHubRequest::CreateComment {
            repository,
            number: number()?,
            body: body()?,
        },
        Operation::PullRequests => GitHubRequest::PullRequests {
            repository,
            state: state()?,
            page: page()?,
            head: arguments.head.clone(),
        },
        Operation::Files => GitHubRequest::PullRequestFiles {
            repository,
            number: number()?,
            page: page()?,
        },
        Operation::Reviews => GitHubRequest::PullRequestReviews {
            repository,
            number: number()?,
            page: page()?,
        },
        Operation::CreatePullRequest => GitHubRequest::CreatePullRequest {
            repository,
            request: github::OwnedCreatePullRequest {
                title: title()?,
                body: body()?,
                head: arguments
                    .head
                    .clone()
                    .ok_or_else(|| invalid("Provide the pushed head branch"))?,
                base: arguments
                    .base
                    .clone()
                    .ok_or_else(|| invalid("Provide the base branch"))?,
                draft: arguments
                    .draft
                    .ok_or_else(|| invalid("Choose whether to open a draft"))?,
            },
        },
        Operation::PullRequest => GitHubRequest::PullRequest {
            repository,
            number: number()?,
        },
        Operation::Checks => GitHubRequest::Checks {
            repository,
            commit: head_sha()?,
            page: page()?,
        },
        Operation::CheckDetails => GitHubRequest::CheckDetails {
            repository,
            number: number()?,
            commit: head_sha()?,
            check_id: positive_id(arguments.check_id, "check run ID")?,
            page: page()?,
        },
    };
    if request.is_write() != operation.writes() {
        return Err(invalid(
            "GitHub operation does not match its reviewed authority",
        ));
    }
    Ok(request)
}

fn invalid(message: &str) -> github::Error {
    github::Error::InvalidInput(message.into())
}

fn issue_result(account: &str, issue: github::Issue) -> Value {
    json!({
        "account_id": account,
        "number": issue.number,
        "title": issue.title,
        "url": issue.html_url,
        "state": issue.state,
        "state_reason": issue.state_reason,
        "updated_at": issue.updated_at,
        "body": issue.body.as_deref().map(|body| bounded_text(body, 16_384)),
        "labels": issue.labels.into_iter().map(|label| label.name).collect::<Vec<_>>(),
        "assignees": issue.assignees.into_iter().map(|user| user.login).collect::<Vec<_>>(),
    })
}

// The provider owns GitHub pagination for these two catalogs. Bound the model-visible slice.
fn names_page(
    account: &str,
    page: Option<u32>,
    field: &str,
    names: impl ExactSizeIterator<Item = String>,
) -> Value {
    let page = page.expect("page validated before dispatch");
    let next = (names.len() > page as usize * 100).then_some(page + 1);
    let items = names
        .skip((page as usize - 1) * 100)
        .take(100)
        .collect::<Vec<_>>();
    json!({"account_id": account, "next_page": next, (field): items})
}

fn positive_id(id: Option<u64>, label: &str) -> github::Result<u64> {
    id.filter(|id| (1..=MAX_ID).contains(id))
        .ok_or_else(|| github::Error::InvalidInput(format!("Invalid {label}")))
}

fn bounded_text(text: &str, max_bytes: usize) -> String {
    ash_utils_string::truncate_middle_with_marker(text, max_bytes, "\n[truncated]\n")
}

#[cfg(test)]
#[path = "agent_tools_tests.rs"]
mod tests;

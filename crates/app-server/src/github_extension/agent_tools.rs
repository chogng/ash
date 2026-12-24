use std::sync::Arc;

use ash_async_utils::CancellationToken;
use ash_extension_api::CapabilityToolContribution;
use ash_extension_api::CapabilityToolContributor;
use ash_extension_api::ExtensionError;
use ash_extension_api::ExtensionRegistryBuilder;
use ash_extension_api::ExtensionToolAuthority;
use ash_tools::ToolContent;
use ash_tools::ToolDefinition;
use ash_tools::ToolExecutionFuture;
use ash_tools::ToolExecutionOutcome;
use ash_tools::ToolExecutor;
use ash_tools::ToolExposure;
use ash_tools::ToolInputSchema;
use ash_tools::ToolInvocation;
use ash_tools::ToolLoading;
use ash_tools::ToolName;
use ash_tools::ToolOutput;
use ash_tools::ToolOutputSchema;
use ash_tools::ToolPayload;
use ash_tools::ToolSchemaMode;
use ash_tools::ToolStartFailure;
use github::GitHubCredentialProvider;
use github::GitHubProvider;
use github::GitHubRequest;
use github::GitHubResponse;
use github::Repository;
use serde::Deserialize;
use serde_json::Value;
use serde_json::json;

const HOST: &str = "github.com";
const MAX_ID: u64 = 9_007_199_254_740_991;
const CHECK_TEXT_BYTES: usize = 8_192;

pub(crate) fn install(
    builder: &mut ExtensionRegistryBuilder,
    credentials: Arc<dyn GitHubCredentialProvider>,
    provider: Arc<dyn GitHubProvider>,
) {
    builder.capability_tool_contributor(
        "github-agent-tools",
        Arc::new(GitHubTools {
            credentials,
            provider,
        }),
    );
}

struct GitHubTools {
    credentials: Arc<dyn GitHubCredentialProvider>,
    provider: Arc<dyn GitHubProvider>,
}

impl CapabilityToolContributor for GitHubTools {
    fn contribute(&self) -> Result<Vec<CapabilityToolContribution>, ExtensionError> {
        if self.provider.check_available().is_err() {
            return Ok(Vec::new());
        }
        Ok(Operation::ALL
            .into_iter()
            .map(|operation| {
                CapabilityToolContribution::new(
                    Arc::new(GitHubTool {
                        operation,
                        definition: operation.definition(),
                        credentials: self.credentials.clone(),
                        provider: self.provider.clone(),
                    }),
                    operation.authority(),
                )
            })
            .collect())
    }
}

pub(crate) const TOOL_SET: &str = "core.github";
pub(crate) const ISSUE_TOOL_SET: &str = "core.github.issues";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Operation {
    PullRequest,
    Checks,
    CheckDetails,
    Repository,
    Issues,
    Issue,
    Comments,
    Labels,
    Assignees,
    CreateIssue,
    UpdateIssue,
    CreateComment,
    PullRequests,
    Files,
    Reviews,
    CreatePullRequest,
}

impl Operation {
    const ALL: [Self; 16] = [
        Self::PullRequest,
        Self::Checks,
        Self::CheckDetails,
        Self::Repository,
        Self::Issues,
        Self::Issue,
        Self::Comments,
        Self::Labels,
        Self::Assignees,
        Self::CreateIssue,
        Self::UpdateIssue,
        Self::CreateComment,
        Self::PullRequests,
        Self::Files,
        Self::Reviews,
        Self::CreatePullRequest,
    ];

    fn signature(self) -> (&'static str, &'static str, &'static [&'static str]) {
        use crate::tool_descriptions as descriptions;
        match self {
            Self::PullRequest => ("github_pr_read", descriptions::GITHUB_PR_READ, &["number"]),
            Self::Checks => (
                "github_pr_checks",
                descriptions::GITHUB_PR_CHECKS,
                &["head_sha", "page"],
            ),
            Self::CheckDetails => (
                "github_pr_check_details",
                descriptions::GITHUB_PR_CHECK_DETAILS,
                &["number", "head_sha", "check_id", "page"],
            ),
            Self::Repository => (
                "github_repository_read",
                descriptions::GITHUB_REPOSITORY_READ,
                &[],
            ),
            Self::Issues => (
                "github_issue_list",
                descriptions::GITHUB_ISSUE_LIST,
                &["state", "query", "page"],
            ),
            Self::Issue => (
                "github_issue_read",
                descriptions::GITHUB_ISSUE_READ,
                &["number"],
            ),
            Self::Comments => (
                "github_issue_comments",
                descriptions::GITHUB_ISSUE_COMMENTS,
                &["number", "page"],
            ),
            Self::Labels => (
                "github_issue_labels",
                descriptions::GITHUB_ISSUE_LABELS,
                &["page"],
            ),
            Self::Assignees => (
                "github_issue_assignees",
                descriptions::GITHUB_ISSUE_ASSIGNEES,
                &["page"],
            ),
            Self::CreateIssue => (
                "github_issue_create",
                descriptions::GITHUB_ISSUE_CREATE,
                &["title", "body", "labels", "assignees"],
            ),
            Self::UpdateIssue => (
                "github_issue_update",
                descriptions::GITHUB_ISSUE_UPDATE,
                &["number", "title", "body", "state", "labels", "assignees"],
            ),
            Self::CreateComment => (
                "github_issue_comment",
                descriptions::GITHUB_ISSUE_COMMENT,
                &["number", "body"],
            ),
            Self::PullRequests => (
                "github_pr_list",
                descriptions::GITHUB_PR_LIST,
                &["state", "head", "page"],
            ),
            Self::Files => (
                "github_pr_files",
                descriptions::GITHUB_PR_FILES,
                &["number", "page"],
            ),
            Self::Reviews => (
                "github_pr_reviews",
                descriptions::GITHUB_PR_REVIEWS,
                &["number", "page"],
            ),
            Self::CreatePullRequest => (
                "github_pr_create",
                descriptions::GITHUB_PR_CREATE,
                &["title", "body", "head", "base", "draft"],
            ),
        }
    }

    fn is_issue_tool(self) -> bool {
        matches!(
            self,
            Self::Issues
                | Self::Issue
                | Self::Comments
                | Self::Labels
                | Self::Assignees
                | Self::UpdateIssue
                | Self::CreateComment
        )
    }

    fn writes(self) -> bool {
        matches!(
            self,
            Self::CreateIssue | Self::UpdateIssue | Self::CreateComment | Self::CreatePullRequest
        )
    }

    fn requires_account(self) -> bool {
        self.writes() || matches!(self, Self::Checks | Self::CheckDetails)
    }

    fn authority(self) -> ExtensionToolAuthority {
        let service = HOST.to_owned();
        let network_scopes = vec!["https://api.github.com".to_owned()];
        let credential_reference = Some("github".to_owned());
        if self.writes() {
            ExtensionToolAuthority::ExternalWrite {
                service,
                network_scopes,
                credential_reference,
                artifact_root: None,
            }
        } else {
            ExtensionToolAuthority::ExternalRead {
                service,
                network_scopes,
                credential_reference,
            }
        }
    }
}

pub(crate) fn is_issue_tool(name: &ToolName) -> bool {
    Operation::ALL
        .into_iter()
        .any(|op| op.is_issue_tool() && op.signature().0 == name.as_str())
}

/// Never transfer a saved grant to a different contribution with the same tool name.
pub(crate) fn owns_native(
    contribution: &CapabilityToolContribution,
    definition: &ToolDefinition,
) -> bool {
    Operation::ALL.into_iter().any(|operation| {
        operation.signature().0 == definition.name().as_str()
            && operation.authority() == *contribution.authority()
            && operation.definition() == *definition
    })
}

/// The permission editor also needs disabled tools, which are absent from the live catalog.
pub(crate) fn permission_tools() -> impl ExactSizeIterator<Item = (ToolDefinition, bool)> {
    Operation::ALL
        .into_iter()
        .map(|operation| (operation.definition(), !operation.writes()))
}

pub(crate) fn definitions() -> impl Iterator<Item = ToolDefinition> {
    Operation::ALL.into_iter().map(Operation::definition)
}

#[derive(Clone)]
struct GitHubTool {
    operation: Operation,
    definition: ToolDefinition,
    credentials: Arc<dyn GitHubCredentialProvider>,
    provider: Arc<dyn GitHubProvider>,
}

impl ToolExecutor for GitHubTool {
    fn definition(&self) -> ToolDefinition {
        self.definition.clone()
    }

    fn tool_set(&self) -> Option<&'static str> {
        Some(TOOL_SET)
    }

    fn category(&self) -> Option<ash_tools::ToolCategory> {
        Some(if self.operation.writes() {
            ash_tools::ToolCategory::Edit
        } else {
            ash_tools::ToolCategory::Read
        })
    }

    fn exposure(&self) -> ToolExposure {
        ToolExposure::Deferred
    }

    fn execute(&self, invocation: ToolInvocation) -> ToolExecutionFuture<'_> {
        let service = self.clone();
        Box::pin(async move {
            if let Err(signal) = invocation.context().cancellation().check() {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    signal.reason().to_string(),
                ));
            }
            let ToolPayload::FunctionArguments(arguments) = invocation.payload() else {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    "GitHub tools require function arguments",
                ));
            };
            let arguments = match service.operation.parse(arguments) {
                Ok(arguments) => arguments,
                Err(error) => {
                    return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                        error.to_string(),
                    ));
                }
            };
            match service
                .invoke(arguments, invocation.context().cancellation())
                .await
            {
                Ok(output) => {
                    ToolExecutionOutcome::Returned(ToolOutput::success(vec![ToolContent::Text(
                        output.to_string(),
                    )]))
                }
                Err(error) => {
                    ToolExecutionOutcome::Returned(ToolOutput::error(vec![ToolContent::Text(
                        error.to_string(),
                    )]))
                }
            }
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Arguments {
    owner: String,
    repository: String,
    account_id: Option<String>,
    number: Option<u64>,
    head_sha: Option<String>,
    page: Option<u32>,
    check_id: Option<u64>,
    title: Option<String>,
    body: Option<String>,
    state: Option<State>,
    labels: Option<Vec<String>>,
    assignees: Option<Vec<String>>,
    query: Option<String>,
    head: Option<String>,
    base: Option<String>,
    draft: Option<bool>,
}

impl GitHubTool {
    async fn invoke(
        &self,
        arguments: Arguments,
        cancellation: &CancellationToken,
    ) -> github::Result<Value> {
        let request = self.operation.request(&arguments)?;
        cancellation.check().map_err(|_| github::Error::Cancelled)?;
        self.provider.check_available()?;
        let credentials = self.credentials.clone();
        let required = self.operation.requires_account();
        let grant = blocking::unblock(move || -> github::Result<_> {
            let grant = match arguments.account_id {
                Some(id) if !id.is_empty() && id.len() <= 512 => {
                    credentials.authorization_for(&id)?
                }
                Some(_) => {
                    return Err(github::Error::InvalidInput(
                        "Invalid GitHub account ID".into(),
                    ));
                }
                None if !required => credentials.authorization()?,
                None => {
                    return Err(github::Error::InvalidInput(
                        "Use the account_id returned by the preceding GitHub read".into(),
                    ));
                }
            };
            Ok(grant)
        })
        .await?;
        if grant.host != HOST {
            return Err(github::Error::InvalidInput(
                "Select a github.com account".into(),
            ));
        }
        let account = grant.account_id.clone();
        let response = self
            .provider
            .call(Some(grant), request, cancellation)
            .await?;
        // An acknowledged write remains definitive even if cancellation raced the response.
        if !self.operation.writes() {
            cancellation.check().map_err(|_| github::Error::Cancelled)?;
        }
        let result = match (self.operation, response) {
            (Operation::Repository, GitHubResponse::Repository(repo)) => {
                json!({"account_id": account, "repository": repo})
            }
            (
                Operation::Issues,
                GitHubResponse::Issues(page) | GitHubResponse::SearchIssues(page),
            ) => json!({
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
            }),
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
            _ if self.operation.writes() => return Err(github::Error::SubmissionUncertain),
            _ => {
                return Err(github::Error::InvalidResponse(
                    "GitHub provider returned a different operation".into(),
                ));
            }
        };
        Ok(result)
    }
}

impl Operation {
    fn parse(self, value: &Value) -> github::Result<Arguments> {
        let fields = self.signature().2;
        let Some(object) = value.as_object() else {
            return Err(invalid("Expected a GitHub tool argument object"));
        };
        if object.keys().any(|key| {
            !matches!(key.as_str(), "owner" | "repository" | "account_id")
                && !fields.contains(&key.as_str())
        }) {
            return Err(invalid("Unexpected argument for this GitHub tool"));
        }
        serde_json::from_value(value.clone()).map_err(|_| invalid("Invalid GitHub tool arguments"))
    }

    fn request(self, arguments: &Arguments) -> github::Result<GitHubRequest> {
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
                .map(State::domain)
                .ok_or_else(|| invalid("Select open or closed"))
        };
        let page = || {
            arguments
                .page
                .filter(|page| (1..=self.max_page()).contains(page))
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
        let request = match self {
            Self::Repository => GitHubRequest::Repository { repository },
            Self::Issues => match &arguments.query {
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
            Self::Issue => GitHubRequest::IssueMetadata {
                repository,
                number: number()?,
            },
            Self::Comments => GitHubRequest::Comments {
                repository,
                number: number()?,
                page: page()?,
            },
            Self::Labels => {
                page()?;
                GitHubRequest::IssueLabels { repository }
            }
            Self::Assignees => {
                page()?;
                GitHubRequest::IssueAssignees { repository }
            }
            Self::CreateIssue => GitHubRequest::CreateIssue {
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
            Self::UpdateIssue => {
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
                        state: arguments.state.map(State::domain),
                        labels: arguments.labels.clone(),
                        assignees: arguments.assignees.clone(),
                    },
                }
            }
            Self::CreateComment => GitHubRequest::CreateComment {
                repository,
                number: number()?,
                body: body()?,
            },
            Self::PullRequests => GitHubRequest::PullRequests {
                repository,
                state: state()?,
                page: page()?,
                head: arguments.head.clone(),
            },
            Self::Files => GitHubRequest::PullRequestFiles {
                repository,
                number: number()?,
                page: page()?,
            },
            Self::Reviews => GitHubRequest::PullRequestReviews {
                repository,
                number: number()?,
                page: page()?,
            },
            Self::CreatePullRequest => GitHubRequest::CreatePullRequest {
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
            Self::PullRequest => GitHubRequest::PullRequest {
                repository,
                number: number()?,
            },
            Self::Checks => GitHubRequest::Checks {
                repository,
                commit: head_sha()?,
                page: page()?,
            },
            Self::CheckDetails => GitHubRequest::CheckDetails {
                repository,
                number: number()?,
                commit: head_sha()?,
                check_id: positive_id(arguments.check_id, "check run ID")?,
                page: page()?,
            },
        };
        if request.is_write() != self.writes() {
            return Err(invalid(
                "GitHub operation does not match its reviewed authority",
            ));
        }
        Ok(request)
    }

    fn max_page(self) -> u32 {
        match self {
            Self::Files => 30,
            Self::Issues | Self::Comments | Self::PullRequests | Self::Reviews | Self::Checks => {
                10_000
            }
            _ => 100,
        }
    }

    fn definition(self) -> ToolDefinition {
        let (name, description, fields) = self.signature();
        let mut properties = json!({
            "owner": {"type":"string"},
            "repository": {"type":"string"},
            "account_id": if self.requires_account() {
                json!({"type":"string","description":"The exact account_id returned by the preceding GitHub read."})
            } else {
                json!({"type":["string","null"],"description":"GitHub account ID, or null to use the primary github.com account."})
            },
        });
        let mut required = vec!["owner", "repository", "account_id"];
        for &field in fields {
            required.push(field);
            let nullable = self == Self::UpdateIssue;
            properties[field] = match field {
                "head_sha" => {
                    json!({"type":"string","description":"The exact 40-character PR head commit SHA."})
                }
                "page" => json!({"type":"integer","minimum":1,"maximum":self.max_page()}),
                "number" | "check_id" => json!({"type":"integer","minimum":1,"maximum":MAX_ID}),
                "state" if nullable => {
                    json!({"type":["string","null"],"enum":["open","closed",null]})
                }
                "state" => json!({"type":"string","enum":["open","closed"]}),
                "labels" | "assignees" if nullable => {
                    json!({"type":["array","null"],"items":{"type":"string"}})
                }
                "labels" | "assignees" => json!({"type":"array","items":{"type":"string"}}),
                "draft" => json!({"type":"boolean"}),
                "query" => json!({"type":["string","null"]}),
                "head" if self == Self::PullRequests => json!({"type":["string","null"]}),
                "title" | "body" if nullable => json!({"type":["string","null"]}),
                "title" | "body" | "head" | "base" => json!({"type":"string"}),
                _ => unreachable!("unknown GitHub tool field"),
            };
        }
        ToolDefinition::function(
            ToolName::new(name).expect("valid GitHub tool name"),
            description,
            ToolInputSchema::parse(json!({
                "type":"object", "properties":properties, "required":required, "additionalProperties":false,
            })).expect("valid GitHub tool schema"),
            ToolOutputSchema::Unspecified,
            ToolSchemaMode::Strict,
            ToolLoading::Deferred,
        ).expect("valid GitHub tool definition")
    }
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

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Open,
    Closed,
}

impl State {
    fn domain(self) -> github::IssueState {
        match self {
            Self::Open => github::IssueState::Open,
            Self::Closed => github::IssueState::Closed,
        }
    }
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

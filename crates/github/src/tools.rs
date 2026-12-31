//! Frozen native tool identities, argument types and authority limits.
use serde::Deserialize;
use serde::Serialize;

pub const MAX_TOOL_ID: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum GitHubToolOperation {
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

impl GitHubToolOperation {
    pub const ALL: [Self; 16] = [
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

    // The API adapter accepts only these wire argument names. The extension supplies
    // descriptions, field schemas and group membership, never execution authority.
    pub fn binding(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::PullRequest => ("github_pr_read", &["number"]),
            Self::Checks => ("github_pr_checks", &["head_sha", "page"]),
            Self::CheckDetails => (
                "github_pr_check_details",
                &["number", "head_sha", "check_id", "page"],
            ),
            Self::Repository => ("github_repository_read", &[]),
            Self::Issues => ("github_issue_list", &["state", "query", "page"]),
            Self::Issue => ("github_issue_read", &["number"]),
            Self::Comments => ("github_issue_comments", &["number", "page"]),
            Self::Labels => ("github_issue_labels", &["page"]),
            Self::Assignees => ("github_issue_assignees", &["page"]),
            Self::CreateIssue => (
                "github_issue_create",
                &["title", "body", "labels", "assignees"],
            ),
            Self::UpdateIssue => (
                "github_issue_update",
                &["number", "title", "body", "state", "labels", "assignees"],
            ),
            Self::CreateComment => ("github_issue_comment", &["number", "body"]),
            Self::PullRequests => ("github_pr_list", &["state", "head", "page"]),
            Self::Files => ("github_pr_files", &["number", "page"]),
            Self::Reviews => ("github_pr_reviews", &["number", "page"]),
            Self::CreatePullRequest => (
                "github_pr_create",
                &["title", "body", "head", "base", "draft"],
            ),
        }
    }

    pub fn writes(self) -> bool {
        matches!(
            self,
            Self::CreateIssue | Self::UpdateIssue | Self::CreateComment | Self::CreatePullRequest
        )
    }

    pub fn requires_account(self) -> bool {
        self.writes() || matches!(self, Self::Checks | Self::CheckDetails)
    }

    pub fn max_page(self) -> u32 {
        match self {
            Self::Files => 30,
            Self::Issues | Self::Comments | Self::PullRequests | Self::Reviews | Self::Checks => {
                10_000
            }
            _ => 100,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GitHubToolArguments {
    pub owner: String,
    pub repository: String,
    pub account_id: Option<String>,
    pub number: Option<u64>,
    pub head_sha: Option<String>,
    pub page: Option<u32>,
    pub check_id: Option<u64>,
    pub title: Option<String>,
    pub body: Option<String>,
    pub state: Option<GitHubToolState>,
    pub labels: Option<Vec<String>>,
    pub assignees: Option<Vec<String>>,
    pub query: Option<String>,
    pub head: Option<String>,
    pub base: Option<String>,
    pub draft: Option<bool>,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GitHubToolState {
    Open,
    Closed,
}

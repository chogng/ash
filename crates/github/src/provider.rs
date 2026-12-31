//! Versioned GitHub capability contract; implementations run outside the shared backend.
use crate::*;
use ash_async_utils::CancellationToken;
/// Product consumers bind one immutable grant to every provider invocation.
#[async_trait::async_trait]
pub trait GitHubProvider: Send + Sync {
    /// Rejects cache access when a dynamically selected capability has been disabled.
    /// In-process implementations without an activation lifecycle are always available.
    fn check_available(&self) -> Result<()> {
        Ok(())
    }

    /// Refuse reviewed writes on providers without preflight support. Negotiate before dispatch,
    /// never by retrying a failed mutation.
    async fn supports_reviewed_actions(&self) -> Result<bool> {
        Ok(false)
    }

    async fn call(
        &self,
        authorization: Option<GitHubAuthorization>,
        request: GitHubRequest,
        cancellation: &CancellationToken,
    ) -> Result<GitHubResponse>;
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(
    tag = "operation",
    content = "params",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum GitHubRequest {
    AgentTool {
        operation: GitHubToolOperation,
        arguments: Box<GitHubToolArguments>,
    },
    ObservePullRequest {
        repository: Repository,
        number: u64,
        purpose: PullRequestObservation,
    },
    Sandbox {
        environment: String,
        action: SandboxAction,
    },
    SearchRepositories {
        query: String,
        page: u32,
    },
    CreateRepository {
        name: String,
        description: String,
        visibility: RepositoryVisibility,
    },
    RepositoryBranches {
        repository: Repository,
        page: u32,
    },
    BranchProtection {
        repository: Repository,
    },
    ShareLink(ShareLink),
    Commit {
        repository: Repository,
        sha: String,
    },
    Issues {
        repository: Repository,
        labels: Vec<String>,
        state: IssueState,
        page: u32,
    },
    ValidateIssueQuery {
        query: String,
        page: u32,
    },
    ScanIssues {
        repository: Repository,
        scan: IssueScan,
    },
    RefreshIssue {
        repository: Repository,
        number: u64,
    },
    RequestReview {
        repository: Repository,
        number: u64,
        head: String,
        reviewers: Vec<String>,
    },
    SyncIssues {
        repository: Repository,
        query: IssueSyncQuery,
        page: u32,
    },
    SearchIssues {
        repository: Repository,
        state: IssueState,
        query: String,
        page: u32,
    },
    Issue {
        repository: Repository,
        number: u64,
    },
    Comments {
        repository: Repository,
        number: u64,
        page: u32,
    },
    CreateIssue {
        repository: Repository,
        request: OwnedCreateIssue,
    },
    IssueAccess {
        repository: Repository,
        number: u64,
    },
    ApplyIssueUpdate {
        repository: Repository,
        expected: Box<IssueMetadata>,
        update: OwnedUpdateIssue,
    },
    UpdateIssue {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expected: Option<Box<IssueMetadata>>,
        repository: Repository,
        number: u64,
        update: OwnedUpdateIssue,
    },
    CreateComment {
        repository: Repository,
        number: u64,
        body: String,
    },
    UpdateComment {
        repository: Repository,
        comment_id: u64,
        body: String,
    },
    DeleteComment {
        repository: Repository,
        comment_id: u64,
    },
    UpdateIssueLabelColor {
        repository: Repository,
        name: String,
        color: String,
    },
    AutomaticIssueCandidates {
        repository: Repository,
        labels: Vec<String>,
        assignee: Option<String>,
        limit: usize,
    },
    UnassignIssue {
        repository: Repository,
        number: u64,
        owner: String,
    },
    CloseCompletedIssue {
        repository: Repository,
        number: u64,
    },
    IssueRepository {
        repository: Repository,
    },
    IssueMetadata {
        repository: Repository,
        number: u64,
    },
    IssueLabels {
        repository: Repository,
    },
    IssueAssignees {
        repository: Repository,
    },
    CreateIssueLabel {
        repository: Repository,
        name: String,
        color: String,
    },
    AssignIssue {
        repository: Repository,
        number: u64,
        login: String,
    },
    SyncIssueLabels {
        repository: Repository,
        number: u64,
        managed: Vec<String>,
        desired: Option<String>,
        expected: Vec<String>,
    },
    LinkedIssueBranches {
        repository: Repository,
        issue_id: String,
    },
    CreateLinkedIssueBranch {
        repository: Repository,
        issue_id: String,
        name: String,
        commit: String,
    },
    Repository {
        repository: Repository,
    },
    PullRequests {
        repository: Repository,
        state: IssueState,
        page: u32,
        head: Option<String>,
    },
    PullRequestFiles {
        repository: Repository,
        number: u64,
        page: u32,
    },
    PullRequestReviews {
        repository: Repository,
        number: u64,
        page: u32,
    },
    ReviewPullRequest {
        repository: Repository,
        number: u64,
        commit: String,
        event: ReviewEvent,
        body: String,
        comments: Vec<ReviewCommentInput>,
    },
    ApplyPullRequest {
        repository: Repository,
        number: u64,
        commit: String,
        action: PullRequestAction,
    },
    MergePullRequest {
        repository: Repository,
        number: u64,
        commit: String,
        method: MergeMethod,
    },
    MarkReady {
        repository: Repository,
        pull_request: PullRequest,
    },
    DisableAutoMerge {
        repository: Repository,
        pull_request: PullRequest,
    },
    EnableAutoMerge {
        repository: Repository,
        pull_request: PullRequest,
        method: MergeMethod,
    },
    MergeOptions {
        repository: Repository,
    },
    FindPullRequest {
        repository: Repository,
        head: String,
        base: String,
    },
    Checks {
        repository: Repository,
        commit: String,
        page: u32,
    },
    CommitDescendsFrom {
        repository: Repository,
        base: String,
        head: String,
    },
    ActionsRetest {
        repository: Repository,
        number: u64,
        commit: String,
        branch: String,
        workflow: String,
        artifact: String,
    },
    PullRequestChecks {
        repository: Repository,
        number: u64,
        head_commit: String,
    },
    CheckDetails {
        repository: Repository,
        number: u64,
        commit: String,
        check_id: u64,
        page: u32,
    },
    CheckLog {
        repository: Repository,
        number: u64,
        commit: String,
        check_id: u64,
    },
    RerunCheck {
        repository: Repository,
        number: u64,
        commit: String,
        check_id: u64,
    },
    PullRequest {
        repository: Repository,
        number: u64,
    },
    CreatePullRequest {
        repository: Repository,
        request: OwnedCreatePullRequest,
    },
    UpdatePullRequest {
        repository: Repository,
        number: u64,
        request: OwnedUpdatePullRequest,
    },
    RequestedReviewers {
        repository: Repository,
        number: u64,
    },
    ChangeReviewers {
        repository: Repository,
        number: u64,
        change: ReviewerChange,
        users: Vec<String>,
        teams: Vec<String>,
    },
    UpdateReviewComment {
        repository: Repository,
        number: u64,
        comment: String,
        body: String,
    },
    DeleteReviewComment {
        repository: Repository,
        number: u64,
        comment: String,
    },
    ReviewDiff {
        repository: Repository,
        number: u64,
        commit: String,
        page: u32,
    },
    RepositoryTree {
        repository: Repository,
        reference: String,
    },
    RepositoryBlob {
        repository: Repository,
        sha: String,
    },
    FileContent {
        repository: Repository,
        commit: String,
        path: String,
    },
    ReviewThreads {
        repository: Repository,
        number: u64,
        cursor: Option<String>,
    },
    ThreadComments {
        repository: Repository,
        number: u64,
        thread: String,
        cursor: Option<String>,
    },
    ReplyReviewThread {
        repository: Repository,
        number: u64,
        thread: String,
        body: String,
    },
    ResolveReviewThread {
        repository: Repository,
        number: u64,
        thread: String,
        state: ThreadState,
    },
    CreateFork {
        repository: Repository,
        fork: CreateFork,
    },
    Notifications {
        filter: NotificationFilter,
        page: u32,
    },
    MarkNotificationRead {
        thread_id: String,
    },
    MarkNotificationsRead,
    ManagedSettings {
        mode: ManagedSettingsReadMode,
    },
    ReporterSearch {
        target: String,
        title: String,
    },
    ReporterSubmit {
        target: String,
        title: String,
        body: String,
    },
}
impl GitHubRequest {
    pub fn channel(&self) -> &'static str {
        match self {
            Self::ObservePullRequest { .. }
            | Self::AgentTool { .. }
            | Self::ValidateIssueQuery { .. }
            | Self::ScanIssues { .. }
            | Self::RefreshIssue { .. }
            | Self::RequestReview { .. }
            | Self::ApplyIssueUpdate { .. }
            | Self::Sandbox {
                action: SandboxAction::Preview(_),
                ..
            } => "github.api.v4",
            Self::ApplyPullRequest { .. } => "github.api.v3",
            _ => "github.api.v2",
        }
    }
    /// A lost invocation result after a possible mutation must never invite automatic retry.
    pub fn is_write(&self) -> bool {
        match self {
            Self::AgentTool { operation, .. } => operation.writes(),
            Self::ObservePullRequest { .. }
            | Self::ValidateIssueQuery { .. }
            | Self::ScanIssues { .. }
            | Self::RefreshIssue { .. } => false,
            Self::RequestReview { .. } | Self::ApplyIssueUpdate { .. } => true,
            Self::Sandbox {
                action: SandboxAction::Forward(_) | SandboxAction::Stop(_),
                ..
            }
            | Self::CreateRepository { .. }
            | Self::CreateIssue { .. }
            | Self::UpdateIssue { .. }
            | Self::CreateComment { .. }
            | Self::UpdateComment { .. }
            | Self::DeleteComment { .. }
            | Self::UpdateIssueLabelColor { .. }
            | Self::UnassignIssue { .. }
            | Self::CloseCompletedIssue { .. }
            | Self::CreateIssueLabel { .. }
            | Self::AssignIssue { .. }
            | Self::SyncIssueLabels { .. }
            | Self::CreateLinkedIssueBranch { .. }
            | Self::ReviewPullRequest { .. }
            | Self::ApplyPullRequest { .. }
            | Self::MergePullRequest { .. }
            | Self::MarkReady { .. }
            | Self::DisableAutoMerge { .. }
            | Self::EnableAutoMerge { .. }
            | Self::RerunCheck { .. }
            | Self::CreatePullRequest { .. }
            | Self::UpdatePullRequest { .. }
            | Self::ChangeReviewers { .. }
            | Self::UpdateReviewComment { .. }
            | Self::DeleteReviewComment { .. }
            | Self::ReplyReviewThread { .. }
            | Self::ResolveReviewThread { .. }
            | Self::CreateFork { .. }
            | Self::MarkNotificationRead { .. }
            | Self::MarkNotificationsRead
            | Self::ReporterSubmit { .. } => true,
            Self::Sandbox {
                action: SandboxAction::Environment | SandboxAction::List | SandboxAction::Preview(_),
                ..
            }
            | Self::SearchRepositories { .. }
            | Self::RepositoryBranches { .. }
            | Self::BranchProtection { .. }
            | Self::ShareLink(_)
            | Self::Commit { .. }
            | Self::Issues { .. }
            | Self::SyncIssues { .. }
            | Self::SearchIssues { .. }
            | Self::Issue { .. }
            | Self::Comments { .. }
            | Self::AutomaticIssueCandidates { .. }
            | Self::IssueRepository { .. }
            | Self::IssueAccess { .. }
            | Self::IssueMetadata { .. }
            | Self::IssueLabels { .. }
            | Self::IssueAssignees { .. }
            | Self::LinkedIssueBranches { .. }
            | Self::Repository { .. }
            | Self::PullRequests { .. }
            | Self::PullRequestFiles { .. }
            | Self::PullRequestReviews { .. }
            | Self::MergeOptions { .. }
            | Self::FindPullRequest { .. }
            | Self::Checks { .. }
            | Self::CommitDescendsFrom { .. }
            | Self::ActionsRetest { .. }
            | Self::PullRequestChecks { .. }
            | Self::CheckDetails { .. }
            | Self::CheckLog { .. }
            | Self::PullRequest { .. }
            | Self::RequestedReviewers { .. }
            | Self::ReviewDiff { .. }
            | Self::RepositoryTree { .. }
            | Self::RepositoryBlob { .. }
            | Self::FileContent { .. }
            | Self::ReviewThreads { .. }
            | Self::ThreadComments { .. }
            | Self::Notifications { .. }
            | Self::ManagedSettings { .. }
            | Self::ReporterSearch { .. } => false,
        }
    }
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(
    tag = "operation",
    content = "result",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub enum GitHubResponse {
    AgentTool {
        operation: GitHubToolOperation,
        output: serde_json::Value,
    },
    PullRequestObserved(PullRequestFollowUp),
    PullRequestSnapshot(Option<PullRequestSnapshot>),
    ReviewEvidence(ReviewEvidence),
    CurrentApproval(bool),
    CheckRunReport(CheckRunReport),
    Sandbox(SandboxResult),
    SearchRepositories(Page<RemoteRepository>),
    CreateRepository(RemoteRepository),
    RepositoryBranches(Page<RepositoryBranch>),
    BranchProtection(BranchProtection),
    ShareLink(String),
    Commit(Commit),
    Issues(IssuePage),
    IssueQueryValid,
    ScannedIssues(IssueScanResult),
    RefreshedIssue(Option<Issue>),
    ReviewRequested,
    SyncIssues(IssueSyncPage),
    SearchIssues(IssuePage),
    Issue(IssueSnapshot),
    Comments(Page<Comment>),
    CreateIssue(Issue),
    IssueAccess(IssueAccess),
    UpdateIssue(Issue),
    AppliedIssueUpdate(IssueUpdateResult),
    CreateComment(super::Comment),
    UpdateComment(super::Comment),
    DeleteComment(()),
    UpdateIssueLabelColor(IssueLabel),
    AutomaticIssueCandidates(Vec<IssueMetadata>),
    UnassignIssue(()),
    CloseCompletedIssue(()),
    IssueRepository(IssueRepositoryInfo),
    IssueMetadata(IssueMetadata),
    IssueLabels(Vec<IssueLabel>),
    IssueAssignees(Vec<IssueAssignee>),
    CreateIssueLabel(IssueLabel),
    AssignIssue(()),
    SyncIssueLabels(Vec<String>),
    LinkedIssueBranches(Vec<LinkedIssueBranch>),
    CreateLinkedIssueBranch(LinkedIssueBranch),
    Repository(RepositoryInfo),
    PullRequests(PullRequestPage),
    PullRequestFiles(PullRequestFiles),
    PullRequestReviews(Page<PullRequestReview>),
    ReviewPullRequest(PullRequestReview),
    /// Validation or read failed before the provider attempted a mutation.
    PreflightFailed(Error),
    MergePullRequest(MergeResult),
    MarkReady(()),
    DisableAutoMerge(()),
    EnableAutoMerge(()),
    MergeOptions(MergeOptions),
    FindPullRequest(Option<PullRequest>),
    Checks(CheckStatus),
    CommitDescendsFrom(bool),
    ActionsRetest(Option<ActionsRetest>),
    PullRequestChecks(PullRequestChecks),
    CheckDetails(CheckDetails),
    CheckLog(String),
    RerunCheck(()),
    PullRequest(PullRequest),
    CreatePullRequest(PullRequest),
    UpdatePullRequest(PullRequest),
    RequestedReviewers(RequestedReviewers),
    ChangeReviewers(RequestedReviewers),
    UpdateReviewComment(ReviewComment),
    DeleteReviewComment(()),
    ReviewDiff(ReviewDiff),
    RepositoryTree(RepositoryTree),
    RepositoryBlob(RepositoryBlob),
    FileContent(FileContent),
    ReviewThreads(ReviewThreadPage),
    ThreadComments(ThreadComments),
    ReplyReviewThread(ReviewComment),
    ResolveReviewThread(()),
    CreateFork(ForkRepository),
    Notifications(NotificationPage),
    MarkNotificationRead(()),
    MarkNotificationsRead(()),
    ManagedSettings(ManagedSettingsSnapshot),
    ReporterSearch(std::result::Result<Vec<ReporterIssue>, ReporterError>),
    ReporterSubmit(std::result::Result<ReporterIssue, ReporterError>),
}
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GitHubInvocation {
    pub authorization: Option<GitHubAuthorization>,
    pub request: GitHubRequest,
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
pub enum SandboxAction {
    Preview(u16),
    Environment,
    List,
    Forward(u16),
    Stop(u16),
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct SandboxPort {
    pub port: u16,
    pub url: String,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub enum SandboxResult {
    PreviewSupported(bool),
    Environment(Vec<String>),
    Ports(Vec<SandboxPort>),
    Forwarded(SandboxPort),
    Stopped,
}

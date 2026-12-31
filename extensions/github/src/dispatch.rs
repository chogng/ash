use crate::*;
/// Dispatches domain operations after the host has bound an exact credential grant.
pub(crate) async fn dispatch(client: &GitHub, request: GitHubRequest) -> Result<GitHubResponse> {
    match request {
        GitHubRequest::AgentTool {
            operation,
            arguments,
        } => crate::agent_tools::execute(client, operation, *arguments).await,
        GitHubRequest::RequestReview {
            repository,
            number,
            head,
            reviewers,
        } => {
            client
                .request_review(&repository, number, &head, &reviewers)
                .await?;
            Ok(GitHubResponse::ReviewRequested)
        }
        GitHubRequest::ValidateIssueQuery { .. }
        | GitHubRequest::ScanIssues { .. }
        | GitHubRequest::RefreshIssue { .. }
        | GitHubRequest::ObservePullRequest { .. } => Err(Error::InvalidInput(
            "Observation requires a scoped API provider".into(),
        )),
        GitHubRequest::Sandbox {
            environment,
            action,
        } => crate::mission_control::execute(client, &environment, action)
            .await
            .map(GitHubResponse::Sandbox),
        GitHubRequest::SearchRepositories { query, page } => client
            .search_repositories(&query, page)
            .await
            .map(GitHubResponse::SearchRepositories),
        GitHubRequest::CreateRepository {
            name,
            description,
            visibility,
        } => client
            .create_repository(&name, &description, visibility)
            .await
            .map(GitHubResponse::CreateRepository),
        GitHubRequest::RepositoryBranches { repository, page } => client
            .repository_branches(&repository, page)
            .await
            .map(GitHubResponse::RepositoryBranches),
        GitHubRequest::BranchProtection { repository } => client
            .branch_protection(&repository)
            .await
            .map(GitHubResponse::BranchProtection),
        GitHubRequest::ShareLink(_) => Err(Error::InvalidInput(
            "Link generation does not require an account".into(),
        )),
        GitHubRequest::Commit { repository, sha } => client
            .commit(&repository, &sha)
            .await
            .map(GitHubResponse::Commit),
        GitHubRequest::Issues {
            repository,
            labels,
            state,
            page,
        } => client
            .issues(&repository, &labels, state, page)
            .await
            .map(GitHubResponse::Issues),
        GitHubRequest::SyncIssues {
            repository,
            query,
            page,
        } => {
            let repository = Repository::new(repository.host, repository.owner, repository.name)?;
            let host = &repository.host;
            crate::issue_sync::read(&repository, query, page, |endpoint, etag| async move {
                client
                    .request_with_validator(
                        host,
                        HttpMethod::Get,
                        &endpoint,
                        None,
                        crate::api::Operation::Read,
                        etag.as_deref(),
                    )
                    .await
            })
            .await
            .map(GitHubResponse::SyncIssues)
        }
        GitHubRequest::SearchIssues {
            repository,
            state,
            query,
            page,
        } => client
            .search_issues(&repository, state, &query, page)
            .await
            .map(GitHubResponse::SearchIssues),
        GitHubRequest::Issue { repository, number } => client
            .issue(&repository, number)
            .await
            .map(GitHubResponse::Issue),
        GitHubRequest::Comments {
            repository,
            number,
            page,
        } => client
            .comments(&repository, number, page)
            .await
            .map(GitHubResponse::Comments),
        GitHubRequest::CreateIssue {
            repository,
            request,
        } => client
            .create_issue(&repository, request.as_borrowed())
            .await
            .map(GitHubResponse::CreateIssue),
        GitHubRequest::IssueAccess { repository, number } => client
            .issue_access(&repository, number)
            .await
            .map(GitHubResponse::IssueAccess),
        GitHubRequest::ApplyIssueUpdate {
            repository,
            expected,
            update,
        } => {
            let issue = client
                .update_issue(
                    &repository,
                    expected.issue.number,
                    update.as_borrowed(),
                    Some(&expected),
                )
                .await?;
            let applied = crate::issues::applied(&issue, update.as_borrowed());
            Ok(GitHubResponse::AppliedIssueUpdate(IssueUpdateResult {
                issue,
                applied,
            }))
        }
        GitHubRequest::UpdateIssue {
            expected,
            repository,
            number,
            update,
        } => client
            .update_issue(
                &repository,
                number,
                update.as_borrowed(),
                expected.as_deref(),
            )
            .await
            .map(GitHubResponse::UpdateIssue),
        GitHubRequest::CreateComment {
            repository,
            number,
            body,
        } => client
            .create_comment(&repository, number, &body)
            .await
            .map(GitHubResponse::CreateComment),
        GitHubRequest::UpdateComment {
            repository,
            comment_id,
            body,
        } => client
            .update_comment(&repository, comment_id, &body)
            .await
            .map(GitHubResponse::UpdateComment),
        GitHubRequest::DeleteComment {
            repository,
            comment_id,
        } => client
            .delete_comment(&repository, comment_id)
            .await
            .map(GitHubResponse::DeleteComment),
        GitHubRequest::UpdateIssueLabelColor {
            repository,
            name,
            color,
        } => client
            .update_issue_label_color(&repository, &name, &color)
            .await
            .map(GitHubResponse::UpdateIssueLabelColor),
        GitHubRequest::AutomaticIssueCandidates {
            repository,
            labels,
            assignee,
            limit,
        } => client
            .automatic_issue_candidates(&repository, &labels, assignee.as_deref(), limit)
            .await
            .map(GitHubResponse::AutomaticIssueCandidates),
        GitHubRequest::UnassignIssue {
            repository,
            number,
            owner,
        } => client
            .unassign_issue(&repository, number, &owner)
            .await
            .map(GitHubResponse::UnassignIssue),
        GitHubRequest::CloseCompletedIssue { repository, number } => client
            .close_completed_issue(&repository, number)
            .await
            .map(GitHubResponse::CloseCompletedIssue),
        GitHubRequest::IssueRepository { repository } => client
            .issue_repository(&repository)
            .await
            .map(GitHubResponse::IssueRepository),
        GitHubRequest::IssueMetadata { repository, number } => client
            .issue_metadata(&repository, number)
            .await
            .map(GitHubResponse::IssueMetadata),
        GitHubRequest::IssueLabels { repository } => client
            .issue_labels(&repository)
            .await
            .map(GitHubResponse::IssueLabels),
        GitHubRequest::IssueAssignees { repository } => client
            .issue_assignees(&repository)
            .await
            .map(GitHubResponse::IssueAssignees),
        GitHubRequest::CreateIssueLabel {
            repository,
            name,
            color,
        } => client
            .create_issue_label(&repository, &name, &color)
            .await
            .map(GitHubResponse::CreateIssueLabel),
        GitHubRequest::AssignIssue {
            repository,
            number,
            login,
        } => client
            .assign_issue(&repository, number, &login)
            .await
            .map(GitHubResponse::AssignIssue),
        GitHubRequest::SyncIssueLabels {
            repository,
            number,
            managed,
            desired,
            expected,
        } => client
            .sync_issue_labels(&repository, number, &managed, desired.as_deref(), &expected)
            .await
            .map(GitHubResponse::SyncIssueLabels),
        GitHubRequest::LinkedIssueBranches {
            repository,
            issue_id,
        } => client
            .linked_issue_branches(&repository, &issue_id)
            .await
            .map(GitHubResponse::LinkedIssueBranches),
        GitHubRequest::CreateLinkedIssueBranch {
            repository,
            issue_id,
            name,
            commit,
        } => client
            .create_linked_issue_branch(&repository, &issue_id, &name, &commit)
            .await
            .map(GitHubResponse::CreateLinkedIssueBranch),
        GitHubRequest::Repository { repository } => client
            .repository(&repository)
            .await
            .map(GitHubResponse::Repository),
        GitHubRequest::PullRequests {
            repository,
            state,
            page,
            head,
        } => client
            .pull_requests(&repository, state, page, head.as_deref())
            .await
            .map(GitHubResponse::PullRequests),
        GitHubRequest::PullRequestFiles {
            repository,
            number,
            page,
        } => client
            .pull_request_files(&repository, number, page)
            .await
            .map(GitHubResponse::PullRequestFiles),
        GitHubRequest::PullRequestReviews {
            repository,
            number,
            page,
        } => client
            .pull_request_reviews(&repository, number, page)
            .await
            .map(GitHubResponse::PullRequestReviews),
        GitHubRequest::ReviewPullRequest {
            repository,
            number,
            commit,
            event,
            body,
            comments,
        } => client
            .review_pull_request(&repository, number, &commit, event, &body, &comments)
            .await
            .map(GitHubResponse::ReviewPullRequest),
        GitHubRequest::ApplyPullRequest {
            repository,
            number,
            commit,
            action,
        } => {
            client
                .apply_pull_request(&repository, number, &commit, action)
                .await
        }
        GitHubRequest::MergePullRequest {
            repository,
            number,
            commit,
            method,
        } => client
            .merge_pull_request(&repository, number, &commit, method)
            .await
            .map(GitHubResponse::MergePullRequest),
        GitHubRequest::MarkReady {
            repository,
            pull_request,
        } => client
            .mark_ready(&repository, &pull_request)
            .await
            .map(GitHubResponse::MarkReady),
        GitHubRequest::DisableAutoMerge {
            repository,
            pull_request,
        } => client
            .disable_auto_merge(&repository, &pull_request)
            .await
            .map(GitHubResponse::DisableAutoMerge),
        GitHubRequest::EnableAutoMerge {
            repository,
            pull_request,
            method,
        } => client
            .enable_auto_merge(&repository, &pull_request, method)
            .await
            .map(GitHubResponse::EnableAutoMerge),
        GitHubRequest::MergeOptions { repository } => client
            .merge_options(&repository)
            .await
            .map(GitHubResponse::MergeOptions),
        GitHubRequest::FindPullRequest {
            repository,
            head,
            base,
        } => client
            .find_pull_request(&repository, &head, &base)
            .await
            .map(GitHubResponse::FindPullRequest),
        GitHubRequest::Checks {
            repository,
            commit,
            page,
        } => client
            .checks(&repository, &commit, page)
            .await
            .map(GitHubResponse::Checks),
        GitHubRequest::CommitDescendsFrom {
            repository,
            base,
            head,
        } => client
            .commit_descends_from(&repository, &base, &head)
            .await
            .map(GitHubResponse::CommitDescendsFrom),
        GitHubRequest::ActionsRetest {
            repository,
            number,
            commit,
            branch,
            workflow,
            artifact,
        } => client
            .actions_retest(&repository, number, &commit, &branch, &workflow, &artifact)
            .await
            .map(GitHubResponse::ActionsRetest),
        GitHubRequest::PullRequestChecks {
            repository,
            number,
            head_commit,
        } => client
            .pull_request_checks(&repository, number, &head_commit)
            .await
            .map(GitHubResponse::PullRequestChecks),
        GitHubRequest::CheckDetails {
            repository,
            number,
            commit,
            check_id,
            page,
        } => client
            .check_details(&repository, number, &commit, check_id, page)
            .await
            .map(GitHubResponse::CheckDetails),
        GitHubRequest::CheckLog {
            repository,
            number,
            commit,
            check_id,
        } => client
            .check_log(&repository, number, &commit, check_id)
            .await
            .map(GitHubResponse::CheckLog),
        GitHubRequest::RerunCheck {
            repository,
            number,
            commit,
            check_id,
        } => client
            .rerun_check(&repository, number, &commit, check_id)
            .await
            .map(GitHubResponse::RerunCheck),
        GitHubRequest::PullRequest { repository, number } => client
            .pull_request(&repository, number)
            .await
            .map(GitHubResponse::PullRequest),
        GitHubRequest::CreatePullRequest {
            repository,
            request,
        } => client
            .create_pull_request(&repository, request.as_borrowed())
            .await
            .map(GitHubResponse::CreatePullRequest),
        GitHubRequest::UpdatePullRequest {
            repository,
            number,
            request,
        } => client
            .update_pull_request(&repository, number, request.as_borrowed())
            .await
            .map(GitHubResponse::UpdatePullRequest),
        GitHubRequest::RequestedReviewers { repository, number } => client
            .requested_reviewers(&repository, number)
            .await
            .map(GitHubResponse::RequestedReviewers),
        GitHubRequest::ChangeReviewers {
            repository,
            number,
            change,
            users,
            teams,
        } => client
            .change_reviewers(&repository, number, change, &users, &teams)
            .await
            .map(GitHubResponse::ChangeReviewers),
        GitHubRequest::UpdateReviewComment {
            repository,
            number,
            comment,
            body,
        } => client
            .update_review_comment(&repository, number, &comment, &body)
            .await
            .map(GitHubResponse::UpdateReviewComment),
        GitHubRequest::DeleteReviewComment {
            repository,
            number,
            comment,
        } => client
            .delete_review_comment(&repository, number, &comment)
            .await
            .map(GitHubResponse::DeleteReviewComment),
        GitHubRequest::ReviewDiff {
            repository,
            number,
            commit,
            page,
        } => client
            .review_diff(&repository, number, &commit, page)
            .await
            .map(GitHubResponse::ReviewDiff),
        GitHubRequest::RepositoryTree {
            repository,
            reference,
        } => client
            .repository_tree(&repository, &reference)
            .await
            .map(GitHubResponse::RepositoryTree),
        GitHubRequest::RepositoryBlob { repository, sha } => client
            .repository_blob(&repository, &sha)
            .await
            .map(GitHubResponse::RepositoryBlob),
        GitHubRequest::FileContent {
            repository,
            commit,
            path,
        } => client
            .file_content(&repository, &commit, &path)
            .await
            .map(GitHubResponse::FileContent),
        GitHubRequest::ReviewThreads {
            repository,
            number,
            cursor,
        } => client
            .review_threads(&repository, number, cursor.as_deref())
            .await
            .map(GitHubResponse::ReviewThreads),
        GitHubRequest::ThreadComments {
            repository,
            number,
            thread,
            cursor,
        } => client
            .thread_comments(&repository, number, &thread, cursor.as_deref())
            .await
            .map(GitHubResponse::ThreadComments),
        GitHubRequest::ReplyReviewThread {
            repository,
            number,
            thread,
            body,
        } => client
            .reply_review_thread(&repository, number, &thread, &body)
            .await
            .map(GitHubResponse::ReplyReviewThread),
        GitHubRequest::ResolveReviewThread {
            repository,
            number,
            thread,
            state,
        } => client
            .resolve_review_thread(&repository, number, &thread, state)
            .await
            .map(GitHubResponse::ResolveReviewThread),
        GitHubRequest::CreateFork { repository, fork } => client
            .create_fork(&repository, &fork)
            .await
            .map(GitHubResponse::CreateFork),
        GitHubRequest::Notifications { filter, page } => client
            .notifications(filter, page)
            .await
            .map(GitHubResponse::Notifications),
        GitHubRequest::MarkNotificationRead { thread_id } => client
            .mark_notification_read(&thread_id)
            .await
            .map(GitHubResponse::MarkNotificationRead),
        GitHubRequest::MarkNotificationsRead => client
            .mark_notifications_read()
            .await
            .map(GitHubResponse::MarkNotificationsRead),
        GitHubRequest::ManagedSettings { .. } => Err(Error::InvalidInput(
            "Managed settings require the provider-owned refresh store".into(),
        )),
        GitHubRequest::ReporterSearch { .. } | GitHubRequest::ReporterSubmit { .. } => Err(
            Error::InvalidInput("reporter requires its product target".into()),
        ),
    }
}

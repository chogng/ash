use super::*;
use crate::GitHub;
use crate::api::Operation;

#[derive(Deserialize)]
struct CombinedStatus {
    state: String,
    statuses: Vec<CommitStatus>,
    total_count: u64,
}
#[derive(Deserialize)]
struct CheckRuns {
    check_runs: Vec<CheckRun>,
    total_count: u64,
}

pub(super) fn mergeability(pr: &PullRequest) -> github::Mergeability {
    use github::Mergeability::*;
    match (pr.mergeable, pr.mergeable_state.as_deref()) {
        (Some(false), _) | (_, Some("dirty")) => Conflict,
        (_, Some("behind")) => Behind,
        (Some(true), Some("clean")) => Clean,
        (Some(true), Some("has_hooks")) => HasHooks,
        (None, _) | (_, None | Some("unknown")) => Pending,
        _ => Blocked,
    }
}

impl GitHub {
    pub async fn repository(&self, repository: &Repository) -> Result<RepositoryInfo> {
        self.api(
            repository,
            HttpMethod::Get,
            &format!("repos/{}/{}", repository.owner, repository.name),
            None,
        )
        .await
    }
    pub async fn pull_requests(
        &self,
        repository: &Repository,
        state: IssueState,
        page: u32,
        head: Option<&str>,
    ) -> Result<PullRequestPage> {
        validate_page(page)?;
        // The URL serializer is not Send; release it before awaiting network I/O.
        let query = {
            let mut query = url::form_urlencoded::Serializer::new(String::new());
            query
                .append_pair("state", state.as_str())
                .append_pair("sort", "updated")
                .append_pair("direction", "desc")
                .append_pair("per_page", "100")
                .append_pair("page", &page.to_string());
            if let Some(head) = head {
                query.append_pair("head", head);
            }
            query.finish()
        };
        let pull_requests: Vec<PullRequest> = self
            .api(
                repository,
                HttpMethod::Get,
                &crate::endpoint(repository, &format!("pulls?{query}")),
                None,
            )
            .await?;
        let next_page = (pull_requests.len() == 100).then_some(page + 1);
        Ok(PullRequestPage {
            pull_requests,
            next_page,
        })
    }

    pub async fn pull_request_files(
        &self,
        repository: &Repository,
        number: u64,
        page: u32,
    ) -> Result<PullRequestFiles> {
        validate_number(number)?;
        validate_page(page)?;
        // GitHub caps this endpoint at 3000 files. Never claim a complete diff beyond it.
        if page > 30 {
            return Err(Error::InvalidInput("PR files support pages 1–30".into()));
        }
        let items: Vec<PullRequestFile> = self
            .api(
                repository,
                HttpMethod::Get,
                &crate::endpoint(
                    repository,
                    &format!("pulls/{number}/files?per_page=100&page={page}"),
                ),
                None,
            )
            .await?;
        let next_page = (items.len() == 100 && page < 30).then_some(page + 1);
        Ok(PullRequestFiles {
            limit_reached: page == 30 && items.len() == 100,
            files: items,
            next_page,
        })
    }

    pub async fn pull_request_reviews(
        &self,
        repository: &Repository,
        number: u64,
        page: u32,
    ) -> Result<Page<PullRequestReview>> {
        validate_number(number)?;
        validate_page(page)?;
        let items: Vec<PullRequestReview> = self
            .api(
                repository,
                HttpMethod::Get,
                &crate::endpoint(
                    repository,
                    &format!("pulls/{number}/reviews?per_page=100&page={page}"),
                ),
                None,
            )
            .await?;
        let next_page = (items.len() == 100).then_some(page + 1);
        Ok(Page { items, next_page })
    }

    pub async fn review_pull_request(
        &self,
        repository: &Repository,
        number: u64,
        commit: &str,
        event: ReviewEvent,
        body: &str,
        comments: &[ReviewCommentInput],
    ) -> Result<PullRequestReview> {
        validate_number(number)?;
        validate_commit(commit)?;
        crate::issues::validate_body(body)?;
        crate::reviews::validate_comments(comments)?;
        if event == ReviewEvent::RequestChanges
            || (event == ReviewEvent::Comment && comments.is_empty())
        {
            crate::issues::validate_text(body, 65_536, "Review")?;
        }
        let current = self.pull_request(repository, number).await?;
        if !current.head.sha.eq_ignore_ascii_case(commit) {
            return Err(Error::Conflict(
                "PR changed since it was opened for review".into(),
            ));
        }
        let review: PullRequestReview = self
            .api(
                repository,
                HttpMethod::Post,
                &crate::endpoint(repository, &format!("pulls/{number}/reviews")),
                Some(json!({"commit_id":commit,"event":event,"body":body,"comments":comments})),
            )
            .await?;
        if review.id == 0 || !review.commit_id.eq_ignore_ascii_case(commit) {
            return Err(Error::SubmissionUncertain);
        }
        Ok(review)
    }

    pub(crate) async fn apply_pull_request(
        &self,
        repository: &Repository,
        number: u64,
        commit: &str,
        action: github::PullRequestAction,
    ) -> Result<GitHubResponse> {
        use github::PullRequestAction;
        let preflight = async {
            validate_number(number)?;
            validate_commit(commit)?;
            let pr = self.pull_request(repository, number).await?;
            let target_matches = match &action {
                PullRequestAction::Merge {
                    target: Some(target),
                    ..
                } => {
                    target.base_sha.as_ref().is_none_or(|base| {
                        *base == pr.base.sha
                            && pr.auto_merge.is_none()
                            && mergeability(&pr) == github::Mergeability::Clean
                    }) && pr.base.name == target.base_branch
                        && pr.base.repo.as_ref().is_some_and(|repo| {
                            repo.full_name.eq_ignore_ascii_case(&format!(
                                "{}/{}",
                                repository.owner, repository.name
                            ))
                        })
                        && pr.head.name == target.head_branch
                        && pr.head.repo.as_ref().is_some_and(|repo| {
                            repo.full_name.eq_ignore_ascii_case(&target.head_repository)
                        })
                }
                PullRequestAction::MarkReady { base_branch }
                | PullRequestAction::DisableAutoMerge { base_branch } => {
                    pr.base.name == *base_branch
                }
                _ => true,
            };
            if !target_matches
                || !pr.head.sha.eq_ignore_ascii_case(commit)
                || pr.state != "open"
                || pr.merged_at.is_some()
            {
                return Err(Error::Conflict(
                    "Pull request target changed since review".into(),
                ));
            }
            if matches!(action, PullRequestAction::Merge { .. }) && pr.draft {
                return Err(Error::Conflict("Cannot merge a draft pull request".into()));
            }
            if matches!(action, PullRequestAction::EnableAutoMerge { .. })
                && pr.auto_merge.is_some()
            {
                return Err(Error::Conflict("Auto-merge is already enabled".into()));
            }
            Ok(pr)
        }
        .await;
        let pr = match preflight {
            Ok(pr) => pr,
            Err(error) => return Ok(GitHubResponse::PreflightFailed(error)),
        };
        match action {
            PullRequestAction::Merge { method, .. } => self
                .merge_pull_request(repository, number, commit, method)
                .await
                .map(GitHubResponse::MergePullRequest),
            PullRequestAction::EnableAutoMerge { method } => self
                .enable_auto_merge(repository, &pr, method)
                .await
                .map(GitHubResponse::EnableAutoMerge),
            PullRequestAction::MarkReady { .. } => self
                .mark_ready(repository, &pr)
                .await
                .map(GitHubResponse::MarkReady),
            PullRequestAction::DisableAutoMerge { .. } => self
                .disable_auto_merge(repository, &pr)
                .await
                .map(GitHubResponse::DisableAutoMerge),
        }
    }

    /// GitHub checks the reviewed commit atomically while merging.
    pub async fn merge_pull_request(
        &self,
        repository: &Repository,
        number: u64,
        commit: &str,
        method: MergeMethod,
    ) -> Result<MergeResult> {
        validate_number(number)?;
        validate_commit(commit)?;
        let method = match method {
            MergeMethod::Merge => "merge",
            MergeMethod::Squash => "squash",
            MergeMethod::Rebase => "rebase",
        };
        self.api(
            repository,
            HttpMethod::Put,
            &crate::endpoint(repository, &format!("pulls/{number}/merge")),
            Some(json!({"sha":commit,"merge_method":method})),
        )
        .await
    }

    pub async fn mark_ready(&self, repository: &Repository, pr: &PullRequest) -> Result<()> {
        if !pr.draft {
            return Err(Error::Conflict("Pull request is no longer a draft".into()));
        }
        self.change_pull_request_state(repository, pr,
            "mutation($input:MarkPullRequestReadyForReviewInput!){change:markPullRequestReadyForReview(input:$input){pullRequest{id headRefOid baseRefName isDraft}}}",
            "isDraft", json!(false)).await
    }

    pub async fn disable_auto_merge(
        &self,
        repository: &Repository,
        pr: &PullRequest,
    ) -> Result<()> {
        if pr.auto_merge.is_none() {
            return Err(Error::Conflict("Auto-merge is no longer enabled".into()));
        }
        self.change_pull_request_state(repository, pr,
            "mutation($input:DisablePullRequestAutoMergeInput!){change:disablePullRequestAutoMerge(input:$input){pullRequest{id headRefOid baseRefName autoMergeRequest{enabledAt}}}}",
            "autoMergeRequest", json!(null)).await
    }

    async fn change_pull_request_state(
        &self,
        repository: &Repository,
        pr: &PullRequest,
        query: &str,
        field: &str,
        expected: serde_json::Value,
    ) -> Result<()> {
        validate_commit(&pr.head.sha)?;
        if !valid_pull_request(repository, pr) || pr.state != "open" || pr.merged_at.is_some() {
            return Err(Error::Conflict(
                "Pull request is no longer available".into(),
            ));
        }
        // Neither mutation accepts expectedHeadOid. Verify the returned target before confirming the write.
        let response = self
            .graphql(
                repository,
                query,
                json!({"input":{"pullRequestId":pr.node_id}}),
                Operation::Write,
            )
            .await?;
        let updated = response
            .pointer("/data/change/pullRequest")
            .ok_or(Error::SubmissionUncertain)?;
        if updated["id"] != pr.node_id
            || updated["headRefOid"] != pr.head.sha
            || updated["baseRefName"] != pr.base.name
            || updated.get(field) != Some(&expected)
        {
            return Err(Error::SubmissionUncertain);
        }
        Ok(())
    }

    /// Auto-merge is enabled for the reviewed head, with GitHub's expectedHeadOid gate.
    pub async fn enable_auto_merge(
        &self,
        repository: &Repository,
        pull_request: &PullRequest,
        method: MergeMethod,
    ) -> Result<()> {
        if pull_request.draft || pull_request.state != "open" {
            return Err(Error::InvalidInput(
                "Automatic merge requires an open, non-draft PR".into(),
            ));
        }
        validate_commit(&pull_request.head.sha)?;
        if !valid_pull_request(repository, pull_request) {
            return Err(Error::InvalidInput(
                "PR identity must belong to the selected repository".into(),
            ));
        }
        let method = match method {
            MergeMethod::Merge => "MERGE",
            MergeMethod::Squash => "SQUASH",
            MergeMethod::Rebase => "REBASE",
        };
        let response = self.graphql(repository,
            "mutation($input:EnablePullRequestAutoMergeInput!){enablePullRequestAutoMerge(input:$input){pullRequest{id headRefOid autoMergeRequest{mergeMethod}}}}",
            json!({"input":{"pullRequestId":pull_request.node_id,"expectedHeadOid":pull_request.head.sha,"mergeMethod":method}}), Operation::Write).await?;
        let result = response
            .pointer("/data/enablePullRequestAutoMerge/pullRequest")
            .ok_or(Error::SubmissionUncertain)?;
        if result.get("id").and_then(serde_json::Value::as_str)
            != Some(pull_request.node_id.as_str())
            || result.get("headRefOid").and_then(serde_json::Value::as_str)
                != Some(pull_request.head.sha.as_str())
            || result
                .pointer("/autoMergeRequest/mergeMethod")
                .and_then(serde_json::Value::as_str)
                != Some(method)
        {
            return Err(Error::SubmissionUncertain);
        }
        Ok(())
    }
    pub async fn merge_options(&self, repository: &Repository) -> Result<MergeOptions> {
        self.api(
            repository,
            HttpMethod::Get,
            &format!("repos/{}/{}", repository.owner, repository.name),
            None,
        )
        .await
    }

    pub async fn find_pull_request(
        &self,
        repository: &Repository,
        head: &str,
        base: &str,
    ) -> Result<Option<PullRequest>> {
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("state", "all")
            .append_pair("head", &format!("{}:{head}", repository.owner))
            .append_pair("base", base)
            .append_pair("per_page", "100")
            .finish();
        let requests: Vec<PullRequest> = self
            .api(
                repository,
                HttpMethod::Get,
                &crate::endpoint(repository, &format!("pulls?{query}")),
                None,
            )
            .await?;
        if requests.len() > 1 {
            return Err(Error::Conflict(
                "Multiple PRs exist for this task branch; select the intended PR on GitHub".into(),
            ));
        }
        Ok(requests.into_iter().next())
    }

    pub async fn checks(
        &self,
        repository: &Repository,
        commit: &str,
        page: u32,
    ) -> Result<CheckStatus> {
        validate_commit(commit)?;
        validate_page(page)?;
        let statuses: CombinedStatus = self
            .api(
                repository,
                HttpMethod::Get,
                &crate::endpoint(
                    repository,
                    &format!("commits/{commit}/status?per_page=100&page={page}"),
                ),
                None,
            )
            .await?;
        let runs: CheckRuns = self
            .api(
                repository,
                HttpMethod::Get,
                &crate::endpoint(
                    repository,
                    &format!("commits/{commit}/check-runs?per_page=100&page={page}"),
                ),
                None,
            )
            .await?;
        let next_page = ((u64::from(page) * 100 < statuses.total_count)
            || (u64::from(page) * 100 < runs.total_count))
            .then_some(page + 1);
        Ok(CheckStatus {
            state: statuses.state,
            statuses: statuses.statuses,
            checks: runs.check_runs,
            next_page,
        })
    }
    pub async fn pull_request(&self, repository: &Repository, number: u64) -> Result<PullRequest> {
        if number == 0 {
            return Err(Error::InvalidInput("PR number must be positive".into()));
        }
        let pull_request: PullRequest = self
            .api(
                repository,
                HttpMethod::Get,
                &crate::endpoint(repository, &format!("pulls/{number}")),
                None,
            )
            .await?;
        if pull_request.number != number || !valid_pull_request(repository, &pull_request) {
            return Err(Error::InvalidResponse(
                "GitHub returned a different PR".into(),
            ));
        }
        Ok(pull_request)
    }

    pub async fn create_pull_request(
        &self,
        repository: &Repository,
        request: CreatePullRequest<'_>,
    ) -> Result<PullRequest> {
        crate::issues::validate_text(request.title, 256, "PR title")?;
        crate::issues::validate_body(request.body)?;
        crate::issues::validate_text(request.head, 255, "PR head branch")?;
        crate::issues::validate_text(request.base, 255, "PR base branch")?;
        if request.head == request.base {
            return Err(Error::InvalidInput(
                "PR requires a title and distinct head/base branches".into(),
            ));
        }
        let result: PullRequest = self
            .api(
                repository,
                HttpMethod::Post,
                &crate::endpoint(repository, "pulls"),
                Some(json!({
                    "title": request.title, "body": request.body, "head": request.head,
                    "base": request.base, "draft": request.draft,
                })),
            )
            .await?;
        if !valid_pull_request(repository, &result) {
            return Err(Error::SubmissionUncertain);
        }
        Ok(result)
    }

    pub async fn update_pull_request(
        &self,
        repository: &Repository,
        number: u64,
        request: UpdatePullRequest<'_>,
    ) -> Result<PullRequest> {
        validate_number(number)?;
        let mut body = serde_json::Map::new();
        if let Some(title) = request.title {
            crate::issues::validate_text(title, 256, "PR title")?;
            body.insert("title".into(), json!(title));
        }
        if let Some(text) = request.body {
            crate::issues::validate_body(text)?;
            body.insert("body".into(), json!(text));
        }
        if let Some(state) = request.state {
            body.insert("state".into(), json!(state.as_str()));
        }
        if let Some(base) = request.base {
            crate::issues::validate_text(base, 255, "PR base branch")?;
            body.insert("base".into(), json!(base));
        }
        if body.is_empty() {
            return Err(Error::InvalidInput("PR update requires a change".into()));
        }
        let result: PullRequest = self
            .api(
                repository,
                HttpMethod::Patch,
                &crate::endpoint(repository, &format!("pulls/{number}")),
                Some(json!(body)),
            )
            .await?;
        if result.number != number || !valid_pull_request(repository, &result) {
            return Err(Error::SubmissionUncertain);
        }
        Ok(result)
    }
}

fn valid_pull_request(repository: &Repository, pull_request: &PullRequest) -> bool {
    pull_request.number > 0
        && !pull_request.node_id.is_empty()
        && pull_request.html_url.eq_ignore_ascii_case(&format!(
            "https://{}/{}/{}/pull/{}",
            repository.host, repository.owner, repository.name, pull_request.number
        ))
}

pub(crate) fn validate_number(number: u64) -> Result<()> {
    if number == 0 {
        return Err(Error::InvalidInput("PR number must be positive".into()));
    }
    Ok(())
}

pub(crate) fn validate_page(page: u32) -> Result<()> {
    if !(1..=10_000).contains(&page) {
        return Err(Error::InvalidInput(
            "Page must be between 1 and 10000".into(),
        ));
    }
    Ok(())
}

pub(crate) fn validate_commit(commit: &str) -> Result<()> {
    if !matches!(commit.len(), 40 | 64) || !commit.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(Error::InvalidInput(
            "An exact Git commit is required".into(),
        ));
    }
    Ok(())
}

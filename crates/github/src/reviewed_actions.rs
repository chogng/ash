use crate::*;

impl GitHub {
    pub async fn merge_reviewed_pull_request(
        &self,
        repository: &Repository,
        number: u64,
        commit: &str,
        method: MergeMethod,
        target: Option<PullRequestTarget>,
    ) -> Result<MergeResult> {
        match self
            .apply_reviewed_action(
                repository,
                number,
                commit,
                PullRequestAction::Merge { method, target },
            )
            .await?
        {
            GitHubResponse::MergePullRequest(result) => Ok(result),
            _ => Err(Error::SubmissionUncertain),
        }
    }

    pub async fn update_reviewed_pull_request(
        &self,
        repository: &Repository,
        number: u64,
        commit: &str,
        action: PullRequestAction,
    ) -> Result<()> {
        if matches!(action, PullRequestAction::Merge { .. }) {
            return Err(Error::InvalidInput("Merge requires a merge result".into()));
        }
        let response = self
            .apply_reviewed_action(repository, number, commit, action.clone())
            .await?;
        match (action, response) {
            (PullRequestAction::MarkReady { .. }, GitHubResponse::MarkReady(()))
            | (PullRequestAction::DisableAutoMerge { .. }, GitHubResponse::DisableAutoMerge(()))
            | (PullRequestAction::EnableAutoMerge { .. }, GitHubResponse::EnableAutoMerge(())) => {
                Ok(())
            }
            _ => Err(Error::SubmissionUncertain),
        }
    }

    async fn apply_reviewed_action(
        &self,
        repository: &Repository,
        number: u64,
        commit: &str,
        action: PullRequestAction,
    ) -> Result<GitHubResponse> {
        if !self.provider.supports_reviewed_actions().await? {
            if matches!(&action,PullRequestAction::Merge{target:Some(target),..} if target.base_sha.is_some())
            {
                return Err(Error::Unavailable(
                    "This provider cannot recheck the reviewed base".into(),
                ));
            }
            return self.legacy_action(repository, number, commit, action).await;
        }
        match self
            .invoke(GitHubRequest::ApplyPullRequest {
                repository: repository.clone(),
                number,
                commit: commit.to_owned(),
                action,
            })
            .await
        {
            Ok(GitHubResponse::PreflightFailed(error)) => Err(error),
            response => response.map_err(write_failure),
        }
    }

    // Only for providers which did not advertise reviewed writes. Never enter
    // this branch on an invocation error, even if the selected provider changed.
    async fn legacy_action(
        &self,
        repository: &Repository,
        number: u64,
        commit: &str,
        action: PullRequestAction,
    ) -> Result<GitHubResponse> {
        if let PullRequestAction::Merge { method, .. } = action {
            return self
                .merge_pull_request(repository, number, commit, method)
                .await
                .map(GitHubResponse::MergePullRequest)
                .map_err(write_failure);
        }
        let pr = self.pull_request(repository, number).await?;
        let base = match &action {
            PullRequestAction::MarkReady { base_branch }
            | PullRequestAction::DisableAutoMerge { base_branch } => Some(base_branch),
            _ => None,
        };
        if !pr.head.sha.eq_ignore_ascii_case(commit)
            || base.is_some_and(|base| &pr.base.name != base)
        {
            return Err(Error::Conflict(
                "Pull request target changed since review".into(),
            ));
        }
        match action {
            PullRequestAction::MarkReady { .. } => self
                .mark_ready(repository, &pr)
                .await
                .map(GitHubResponse::MarkReady),
            PullRequestAction::DisableAutoMerge { .. } => self
                .disable_auto_merge(repository, &pr)
                .await
                .map(GitHubResponse::DisableAutoMerge),
            PullRequestAction::EnableAutoMerge { method } => self
                .enable_auto_merge(repository, &pr, method)
                .await
                .map(GitHubResponse::EnableAutoMerge),
            PullRequestAction::Merge { .. } => unreachable!(),
        }
        .map_err(write_failure)
    }
}

// Only a definite refusal may close an admitted action as failed after dispatch.
fn write_failure(error: Error) -> Error {
    match error {
        Error::InvalidInput(_)
        | Error::AuthenticationRequired
        | Error::PermissionDenied
        | Error::RateLimited
        | Error::NotFound
        | Error::Conflict(_) => error,
        _ => Error::SubmissionUncertain,
    }
}

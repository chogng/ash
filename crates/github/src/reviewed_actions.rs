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
            return Err(Error::Unavailable(
                "GitHub provider does not support reviewed writes".into(),
            ));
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

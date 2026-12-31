use crate::*;

#[derive(serde::Serialize, serde::Deserialize)]
pub enum PullRequestObservation {
    Snapshot,
    Checks,
    Feedback,
    Reviews {
        head: String,
    },
    Approval {
        head: String,
    },
    Report {
        head: String,
        name: String,
        app_slug: String,
    },
    Merge {
        head_repository: String,
        head_branch: String,
        base_branch: String,
    },
}

/// An open PR's identity and merge gates, without its title, body or review content.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct PullRequestSnapshot {
    pub number: u64,
    pub head: PullRequestBranch,
    pub base: PullRequestBranch,
    pub same_repository: bool,
    pub draft: bool,
    pub auto_merge: bool,
    pub mergeability: Mergeability,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum Mergeability {
    Clean,
    HasHooks,
    Pending,
    Conflict,
    Behind,
    Blocked,
}

/// A complete observation of a PR at one head; partial or moving snapshots never trigger work.
#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum PullRequestFollowUp {
    Closed,
    Waiting,
    WaitingFor {
        head: String,
        reason: String,
    },
    MergeReady {
        head: String,
        method: crate::MergeMethod,
    },
    Failed {
        head: String,
        context: String,
    },
}

/// Review evidence contains identities and counts only. Workflow policy never consumes review bodies.
#[derive(serde::Serialize, serde::Deserialize)]
pub struct ReviewEvidence {
    pub review_ids: Vec<String>,
    pub changes_by: Vec<String>,
    pub approved_by: Vec<String>,
    pub requested: Vec<String>,
    pub threads: u32,
}

#[derive(serde::Serialize, serde::Deserialize)]
pub enum CheckRunReport {
    Pending,
    Invalid,
    Complete { id: u64, summary: String },
}

impl GitHub {
    pub async fn open_pull_request(
        &self,
        repository: &Repository,
        number: u64,
    ) -> Result<Option<PullRequestSnapshot>> {
        match self
            .observation(repository, number, PullRequestObservation::Snapshot)
            .await?
        {
            GitHubResponse::PullRequestSnapshot(None) => Ok(None),
            GitHubResponse::PullRequestSnapshot(Some(snapshot)) if snapshot.number == number => {
                Ok(Some(snapshot))
            }
            _ => Err(Error::InvalidResponse("Unexpected PR snapshot".into())),
        }
    }

    pub async fn review_evidence(
        &self,
        repository: &Repository,
        number: u64,
        head: &str,
    ) -> Result<ReviewEvidence> {
        match self
            .observation(
                repository,
                number,
                PullRequestObservation::Reviews { head: head.into() },
            )
            .await?
        {
            GitHubResponse::ReviewEvidence(value) => Ok(value),
            _ => Err(Error::InvalidResponse("Unexpected review evidence".into())),
        }
    }

    pub async fn has_current_approval(
        &self,
        repository: &Repository,
        number: u64,
        head: &str,
    ) -> Result<bool> {
        match self
            .observation(
                repository,
                number,
                PullRequestObservation::Approval { head: head.into() },
            )
            .await?
        {
            GitHubResponse::CurrentApproval(value) => Ok(value),
            _ => Err(Error::InvalidResponse(
                "Unexpected approval response".into(),
            )),
        }
    }

    pub async fn check_run_report(
        &self,
        repository: &Repository,
        number: u64,
        head: &str,
        name: &str,
        app_slug: &str,
    ) -> Result<CheckRunReport> {
        match self
            .observation(
                repository,
                number,
                PullRequestObservation::Report {
                    head: head.into(),
                    name: name.into(),
                    app_slug: app_slug.into(),
                },
            )
            .await?
        {
            GitHubResponse::CheckRunReport(value) => Ok(value),
            _ => Err(Error::InvalidResponse("Unexpected check run report".into())),
        }
    }

    async fn observation(
        &self,
        repository: &Repository,
        number: u64,
        purpose: PullRequestObservation,
    ) -> Result<GitHubResponse> {
        self.invoke(GitHubRequest::ObservePullRequest {
            repository: repository.clone(),
            number,
            purpose,
        })
        .await
    }

    pub async fn pull_request_follow_up(
        &self,
        repository: &Repository,
        number: u64,
    ) -> Result<PullRequestFollowUp> {
        self.observe(repository, number, PullRequestObservation::Checks)
            .await
    }
    pub async fn pull_request_feedback(
        &self,
        repository: &Repository,
        number: u64,
    ) -> Result<PullRequestFollowUp> {
        self.observe(repository, number, PullRequestObservation::Feedback)
            .await
    }
    pub async fn agent_merge_follow_up(
        &self,
        repository: &Repository,
        number: u64,
        head_repository: &str,
        head_branch: &str,
        base_branch: &str,
    ) -> Result<PullRequestFollowUp> {
        self.observe(
            repository,
            number,
            PullRequestObservation::Merge {
                head_repository: head_repository.to_owned(),
                head_branch: head_branch.to_owned(),
                base_branch: base_branch.to_owned(),
            },
        )
        .await
    }

    async fn observe(
        &self,
        repository: &Repository,
        number: u64,
        purpose: PullRequestObservation,
    ) -> Result<PullRequestFollowUp> {
        let merge = matches!(purpose, PullRequestObservation::Merge { .. });
        match self.observation(repository, number, purpose).await? {
            GitHubResponse::PullRequestObserved(PullRequestFollowUp::MergeReady { .. })
                if !merge =>
            {
                Err(Error::InvalidResponse(
                    "Unexpected merge recommendation".into(),
                ))
            }
            GitHubResponse::PullRequestObserved(result) => Ok(result),
            _ => Err(Error::InvalidResponse(
                "Unexpected pull request observation".into(),
            )),
        }
    }
}

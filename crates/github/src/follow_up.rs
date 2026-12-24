use crate::Error;
use crate::GitHub;
use crate::Repository;
use std::collections::BTreeSet;

/// A complete observation of a PR at one head; partial or moving snapshots never trigger work.
#[derive(Debug, PartialEq)]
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

impl GitHub {
    /// Reads through the selected API Provider and rechecks the head after all check pages.
    /// One repair is admitted per head, so a growing set of failures cannot create a repair loop.
    pub async fn pull_request_follow_up(
        &self,
        repository: &Repository,
        number: u64,
    ) -> crate::Result<PullRequestFollowUp> {
        self.validate_authorization().await?;
        let before = self.pull_request(repository, number).await?;
        if before.state != "open" || before.merged_at.is_some() {
            return Ok(PullRequestFollowUp::Closed);
        }
        let head = before.head.sha;
        let mut page = Some(1);
        let mut pages = BTreeSet::new();
        let mut failures = BTreeSet::new();
        let mut failed_checks = BTreeSet::new();
        let mut pending = false;
        while let Some(current) = page {
            if !pages.insert(current) || pages.len() > 100 {
                return Err(Error::InvalidResponse("Incomplete PR checks".into()));
            }
            let checks = self.checks(repository, &head, current).await?;
            for check in checks.checks {
                pending |= check.status != "completed";
                if check.status == "completed"
                    && matches!(
                        check.conclusion.as_deref(),
                        Some("failure" | "timed_out" | "action_required" | "startup_failure")
                    )
                {
                    failed_checks.insert(check.id);
                    failures.insert(format!(
                        "{}: {}",
                        check.name,
                        check.details_url.unwrap_or_default()
                    ));
                }
            }
            for status in checks.statuses {
                pending |= status.state == "pending";
                if matches!(status.state.as_str(), "failure" | "error") {
                    failures.insert(format!(
                        "{}: {}",
                        status.context,
                        status.target_url.unwrap_or_default()
                    ));
                }
            }
            page = checks.next_page;
        }
        // Supply useful initial diagnostics through the same head-pinned read used by manual Fix CI.
        // Bounds apply to prompt context, not to check completeness; full result links remain available.
        let mut diagnostics = Vec::new();
        let mut truncated = failed_checks.len() > 10;
        if !pending {
            for check_id in failed_checks.into_iter().take(10) {
                let details = self
                    .check_details(repository, number, &head, check_id, 1)
                    .await?;
                truncated |= details.next_page.is_some();
                let mut text = format!("{}\n{}\n{}", details.title, details.summary, details.text);
                for annotation in details.annotations {
                    text.push_str(&format!(
                        "\n{}:{}-{}: {}",
                        annotation.path,
                        annotation.start_line,
                        annotation.end_line,
                        annotation.message
                    ));
                }
                let mut end = text.len().min(6_000);
                while !text.is_char_boundary(end) {
                    end -= 1;
                }
                truncated |= end < text.len();
                text.truncate(end);
                diagnostics.push(serde_json::json!({ "checkId": check_id, "text": text }));
            }
        }
        let after = self.pull_request(repository, number).await?;
        self.validate_authorization().await?;
        if after.state != "open" || after.merged_at.is_some() {
            return Ok(PullRequestFollowUp::Closed);
        }
        if head != after.head.sha || pending || failures.is_empty() {
            return Ok(PullRequestFollowUp::Waiting);
        }
        let context = serde_json::json!({
            "pullRequest": format!("https://{}/{}/{}/pull/{}", repository.host, repository.owner, repository.name, number),
            "headCommit": head,
            "failedChecks": failures.into_iter().take(200).collect::<Vec<_>>(),
            "diagnostics": diagnostics,
            "diagnosticsTruncated": truncated,
        }).to_string();
        if context.len() > 100_000 {
            return Err(Error::InvalidResponse(
                "PR check context exceeds its limit".into(),
            ));
        }
        Ok(PullRequestFollowUp::Failed { head, context })
    }
}

impl GitHub {
    /// Observes an explicitly selected PR. The final read discards evidence collected for a
    /// different head or base. GitHub rechecks branch protection when the host submits the SHA.
    pub async fn agent_merge_follow_up(
        &self,
        repository: &Repository,
        number: u64,
        head_repository: &str,
        head_branch: &str,
        base_branch: &str,
    ) -> crate::Result<PullRequestFollowUp> {
        self.observe_pull_request(
            repository,
            number,
            Some((head_repository, head_branch, base_branch)),
        )
        .await
    }

    /// Read-only review of a linked PR, including drafts. It can request repairs,
    /// but never evaluates merge permissions or returns a merge method.
    pub async fn pull_request_feedback(
        &self,
        repository: &Repository,
        number: u64,
    ) -> crate::Result<PullRequestFollowUp> {
        self.observe_pull_request(repository, number, None).await
    }

    async fn observe_pull_request(
        &self,
        repository: &Repository,
        number: u64,
        merge_target: Option<(&str, &str, &str)>,
    ) -> crate::Result<PullRequestFollowUp> {
        self.validate_authorization().await?;
        let matches_target = |pr: &crate::PullRequest| {
            pr.number == number
                && pr.state == "open"
                && pr.merged_at.is_none()
                && merge_target.is_none_or(|(head_repository, head_branch, base_branch)| {
                    pr.head.name == head_branch
                        && pr.base.name == base_branch
                        && pr.head.repo.as_ref().is_some_and(|repo| {
                            repo.full_name.eq_ignore_ascii_case(head_repository)
                        })
                        && pr.base.repo.as_ref().is_some_and(|repo| {
                            repo.full_name.eq_ignore_ascii_case(&format!(
                                "{}/{}",
                                repository.owner, repository.name
                            ))
                        })
                })
        };
        let pr = self.pull_request(repository, number).await?;
        if !matches_target(&pr) {
            return Ok(PullRequestFollowUp::Closed);
        }
        let head = &pr.head.sha;
        let wait = |reason: &str| PullRequestFollowUp::WaitingFor {
            head: head.clone(),
            reason: reason.to_owned(),
        };
        if pr.draft && merge_target.is_some() {
            return Ok(wait("Pull request is a draft"));
        }
        let checks = self.pull_request_checks(repository, number, head).await?;
        let mut cursor = None;
        let mut seen = BTreeSet::new();
        let mut feedback = Vec::new();
        loop {
            let threads = self
                .review_threads(repository, number, cursor.as_deref())
                .await?;
            for thread in threads.nodes {
                if !thread.is_resolved && !thread.is_outdated && feedback.len() < 10 {
                    let comments = thread
                        .comments
                        .nodes
                        .iter()
                        .rev()
                        .take(5)
                        .map(|comment| comment.body.chars().take(180).collect::<String>())
                        .collect::<Vec<_>>();
                    feedback.push(serde_json::json!({"id":thread.id,"path":thread.path,"line":thread.line,"comments":comments}));
                }
            }
            if !threads.page_info.has_next_page {
                break;
            }
            let next = threads
                .page_info
                .end_cursor
                .filter(|value| !value.is_empty())
                .ok_or_else(|| Error::InvalidResponse("Missing review thread cursor".into()))?;
            if !seen.insert(next.clone()) || seen.len() >= 100 {
                return Err(Error::InvalidResponse(
                    "Incomplete PR review threads".into(),
                ));
            }
            cursor = Some(next);
        }
        // Review summaries may request changes without an inline thread. A later approval
        // by the same reviewer supersedes that request; ordinary comments do not.
        let mut reviews = std::collections::BTreeMap::new();
        let mut next_page = Some(1);
        let mut pages = BTreeSet::new();
        while let Some(page) = next_page {
            if !pages.insert(page) || pages.len() > 100 {
                return Err(Error::InvalidResponse("Incomplete PR reviews".into()));
            }
            let response = self.pull_request_reviews(repository, number, page).await?;
            for review in response.items {
                let Some(user) = review.user else {
                    continue;
                };
                match review.state.as_str() {
                    "CHANGES_REQUESTED" => {
                        reviews.insert(
                            user.login,
                            review.body.chars().take(300).collect::<String>(),
                        );
                    }
                    "APPROVED" | "DISMISSED" => {
                        reviews.remove(&user.login);
                    }
                    _ => {}
                }
            }
            next_page = response.next_page;
        }
        let failure = if checks.status == crate::PullRequestChecksStatus::Failure {
            match self.pull_request_follow_up(repository, number).await? {
                PullRequestFollowUp::Failed {
                    head: failed_head,
                    context,
                } if &failed_head == head => Some(context.chars().take(6000).collect::<String>()),
                _ => return Ok(PullRequestFollowUp::Waiting),
            }
        } else {
            None
        };
        let after = self.pull_request(repository, number).await?;
        self.validate_authorization().await?;
        if !matches_target(&after) {
            return Ok(PullRequestFollowUp::Closed);
        }
        if after.head != pr.head || after.base != pr.base || after.draft != pr.draft {
            return Ok(PullRequestFollowUp::Waiting);
        }
        let conflicts =
            after.mergeable == Some(false) || after.mergeable_state.as_deref() == Some("dirty");
        let behind = after.mergeable_state.as_deref() == Some("behind");
        if failure.is_some()
            || !feedback.is_empty()
            || !reviews.is_empty()
            || (merge_target.is_some() && (conflicts || behind))
        {
            let context = serde_json::json!({"pullRequest":pr.html_url,"headCommit":head,"headBranch":pr.head.name,
                "baseBranch":pr.base.name,"baseCommit":after.base.sha,"mergeConflicts":conflicts,"behind":behind,
                "checks":failure,"reviewThreads":feedback,"changesRequested":reviews.into_iter().take(5).collect::<Vec<_>>()}).to_string();
            return Ok(PullRequestFollowUp::Failed {
                head: head.clone(),
                context,
            });
        }
        if merge_target.is_none() {
            return Ok(PullRequestFollowUp::Waiting);
        }
        if matches!(
            checks.status,
            crate::PullRequestChecksStatus::Success | crate::PullRequestChecksStatus::Neutral
        ) && checks.unreported_required_checks.is_empty()
            && after.mergeable == Some(true)
            && after.mergeable_state.as_deref() == Some("clean")
        {
            let options = self.merge_options(repository).await?;
            let method = if options.allow_squash_merge {
                crate::MergeMethod::Squash
            } else if options.allow_merge_commit {
                crate::MergeMethod::Merge
            } else if options.allow_rebase_merge {
                crate::MergeMethod::Rebase
            } else {
                return Ok(wait("Repository has no enabled merge method"));
            };
            return Ok(PullRequestFollowUp::MergeReady {
                head: head.clone(),
                method,
            });
        }
        Ok(wait(&format!(
            "GitHub checks: {:?}, merge state: {}",
            checks.status,
            after.mergeable_state.as_deref().unwrap_or("unknown")
        )))
    }
}

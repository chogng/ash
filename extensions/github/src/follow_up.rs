use crate::pull_requests::mergeability;
use github::Error;
use github::GitHub;
use github::Mergeability;
use github::PullRequestFollowUp;
use github::PullRequestObservation;
use github::Repository;
use std::collections::BTreeSet;

/// Read a consistent snapshot using only the grant bound to this invocation.
pub async fn observe(
    client: &GitHub,
    repository: &Repository,
    number: u64,
    purpose: PullRequestObservation,
) -> github::Result<github::GitHubResponse> {
    use github::GitHubResponse as Response;
    match purpose {
        PullRequestObservation::Snapshot => {
            let pr = client.pull_request(repository, number).await?;
            if pr.state != "open" || pr.merged_at.is_some() {
                return Ok(Response::PullRequestSnapshot(None));
            }
            let full_name = format!("{}/{}", repository.owner, repository.name);
            let same_repository = [&pr.head, &pr.base].iter().all(|branch| {
                branch
                    .repo
                    .as_ref()
                    .is_some_and(|repo| repo.full_name.eq_ignore_ascii_case(&full_name))
            });
            return Ok(Response::PullRequestSnapshot(Some(
                github::PullRequestSnapshot {
                    number: pr.number,
                    same_repository,
                    mergeability: mergeability(&pr),
                    draft: pr.draft,
                    auto_merge: pr.auto_merge.is_some(),
                    head: pr.head,
                    base: pr.base,
                },
            )));
        }
        PullRequestObservation::Reviews { head } => {
            return crate::evidence::evidence(client, repository, number, &head)
                .await
                .map(Response::ReviewEvidence);
        }
        PullRequestObservation::Approval { head } => {
            return crate::evidence::approval(client, repository, number, &head)
                .await
                .map(Response::CurrentApproval);
        }
        PullRequestObservation::Report {
            head,
            name,
            app_slug,
        } => {
            return crate::evidence::check_report(
                client, repository, number, &head, &name, &app_slug,
            )
            .await
            .map(Response::CheckRunReport);
        }
        PullRequestObservation::Checks => check_failures(client, repository, number).await,
        PullRequestObservation::Feedback => {
            observe_pull_request(client, repository, number, None).await
        }
        PullRequestObservation::Merge {
            head_repository,
            head_branch,
            base_branch,
        } => {
            observe_pull_request(
                client,
                repository,
                number,
                Some((&head_repository, &head_branch, &base_branch)),
            )
            .await
        }
    }
    .map(Response::PullRequestObserved)
}

/// Reads through the selected API Provider and rechecks the head after all check pages.
async fn check_failures(
    client: &GitHub,
    repository: &Repository,
    number: u64,
) -> github::Result<PullRequestFollowUp> {
    client.validate_authorization().await?;
    let before = client.pull_request(repository, number).await?;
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
        let checks = client.checks(repository, &head, current).await?;
        for check in checks.checks {
            let status = crate::pull_request_checks::check_status(
                &check.status,
                check.conclusion.as_deref(),
            );
            pending |= status == github::PullRequestChecksStatus::Pending;
            // Cancelled and unknown checks can block a merge without requesting a repair.
            if status == github::PullRequestChecksStatus::Failure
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
            let result = crate::pull_request_checks::context_status(&status.state);
            pending |= result == github::PullRequestChecksStatus::Pending;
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
            let details = client
                .check_details(repository, number, &head, check_id, 1)
                .await?;
            truncated |= details.next_page.is_some();
            let mut text = format!("{}\n{}\n{}", details.title, details.summary, details.text);
            for annotation in details.annotations {
                text.push_str(&format!(
                    "\n{}:{}-{}: {}",
                    annotation.path, annotation.start_line, annotation.end_line, annotation.message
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
    let after = client.pull_request(repository, number).await?;
    client.validate_authorization().await?;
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

async fn observe_pull_request(
    client: &GitHub,
    repository: &Repository,
    number: u64,
    merge_target: Option<(&str, &str, &str)>,
) -> github::Result<PullRequestFollowUp> {
    client.validate_authorization().await?;
    let matches_target =
        |pr: &github::PullRequest| {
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
    let pr = client.pull_request(repository, number).await?;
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
    let checks = client.pull_request_checks(repository, number, head).await?;
    let mut feedback = Vec::new();
    crate::evidence::active_threads(client, repository, number, 100, |thread| {
        if feedback.len() < 10 {
            let comments = thread
                .comments
                .nodes
                .iter()
                .rev()
                .take(5)
                .map(|comment| comment.body.chars().take(180).collect::<String>())
                .collect::<Vec<_>>();
            feedback.push(serde_json::json!({
                "id": thread.id, "path": thread.path, "line": thread.line, "comments": comments
            }));
        }
    })
    .await?;
    let reviews = crate::evidence::changes(client, repository, number).await?;
    let failure = if checks.status == github::PullRequestChecksStatus::Failure {
        match check_failures(client, repository, number).await? {
            PullRequestFollowUp::Failed {
                head: failed_head,
                context,
            } if &failed_head == head => Some(context.chars().take(6000).collect::<String>()),
            _ => return Ok(PullRequestFollowUp::Waiting),
        }
    } else {
        None
    };
    let after = client.pull_request(repository, number).await?;
    client.validate_authorization().await?;
    if !matches_target(&after) {
        return Ok(PullRequestFollowUp::Closed);
    }
    if after.head != pr.head || after.base != pr.base || after.draft != pr.draft {
        return Ok(PullRequestFollowUp::Waiting);
    }
    let status = mergeability(&after);
    let conflicts = status == Mergeability::Conflict;
    let behind = status == Mergeability::Behind;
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
        github::PullRequestChecksStatus::Success | github::PullRequestChecksStatus::Neutral
    ) && checks.unreported_required_checks.is_empty()
        && status == Mergeability::Clean
    {
        let options = client.merge_options(repository).await?;
        let method = if options.allow_squash_merge {
            github::MergeMethod::Squash
        } else if options.allow_merge_commit {
            github::MergeMethod::Merge
        } else if options.allow_rebase_merge {
            github::MergeMethod::Rebase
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

#[cfg(test)]
#[path = "follow_up_tests.rs"]
mod tests;

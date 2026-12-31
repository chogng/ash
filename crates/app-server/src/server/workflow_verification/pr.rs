//! Only actionable reviews on the exact head can start another repair.
//! Review bodies, inline code and comments never become workflow instructions.
use super::*;
use ash_protocol::{WorkflowPrEvidence, WorkflowPrState as State};
use github::Mergeability;
fn classify(
    reviews: &github::ReviewEvidence,
    pr: &github::PullRequestSnapshot,
    advanced: bool,
    ci: Check,
) -> State {
    if pr.draft || pr.auto_merge {
        return if pr.draft {
            State::Draft
        } else {
            State::Blocked
        };
    }
    if pr.mergeability == Mergeability::Conflict {
        return State::Conflict;
    }
    if advanced {
        return State::BaseChanged;
    }
    if pr.mergeability == Mergeability::Behind {
        return State::Behind;
    }
    if !reviews.changes_by.is_empty() {
        return State::ChangesRequested;
    }
    if !reviews.requested.is_empty() {
        return State::ReviewPending;
    }
    if !reviews.review_ids.is_empty() {
        return State::AwaitingReview;
    }
    if reviews.threads > 0 {
        return State::ReviewThreads;
    }
    if ci == Check::Passed {
        match pr.mergeability {
            Mergeability::Clean | Mergeability::HasHooks => State::Ready,
            Mergeability::Pending => State::Pending,
            _ => State::Blocked,
        }
    } else {
        State::Pending
    }
}

pub(super) async fn read(
    client: &github::GitHub,
    repo: &github::Repository,
    pr: &github::PullRequestSnapshot,
    previous: Option<&WorkflowObservation>,
    ci: Check,
) -> Result<WorkflowPrEvidence, Check> {
    let mut evidence = WorkflowPrEvidence {
        state: State::Unavailable,
        review_ids: vec![],
        changes_by: vec![],
        approved_by: vec![],
        requested: vec![],
        threads: 0,
        previous_base: None,
        tested_merge: None,
    };
    if !pr.same_repository
        || !repo.host.eq_ignore_ascii_case("github.com")
        || pr.base.sha.len() != 40
        || !pr.base.sha.bytes().all(|c| c.is_ascii_hexdigit())
    {
        evidence.state = State::Blocked;
        return Ok(evidence);
    }
    if let Some(old) = previous
        && let Some(a) = &old.actions
    {
        let same_head = old.checks.heads == [pr.head.sha.as_str()];
        if a.base_sha != pr.base.sha {
            if !same_head || a.base != pr.base.name || a.branch != pr.head.name {
                return Err(Check::Changed);
            }
            evidence.previous_base = Some(a.base_sha.clone());
            if !client
                .commit_descends_from(repo, &a.base_sha, &pr.base.sha)
                .await
                .map_err(|_| Check::Unavailable)?
            {
                evidence.state = State::BaseRewritten;
                return Ok(evidence);
            }
        } else if same_head {
            evidence.previous_base = a.pr.as_ref().and_then(|v| v.previous_base.clone());
            if a.pr
                .as_ref()
                .is_some_and(|v| v.state == State::BaseRewritten)
            {
                evidence.state = State::BaseRewritten;
                return Ok(evidence);
            }
        } else if let [old_head] = old.checks.heads.as_slice() {
            // A manually published fix is subject to the same ancestry checks.
            if !client
                .commit_descends_from(repo, old_head, &pr.head.sha)
                .await
                .map_err(|_| Check::Unavailable)?
                || (a.pr.as_ref().is_some_and(|p| p.integrate_base())
                    && !client
                        .commit_descends_from(repo, &pr.base.sha, &pr.head.sha)
                        .await
                        .map_err(|_| Check::Unavailable)?)
            {
                return Err(Check::Changed);
            }
        }
    }
    let Ok(reviews) = client.review_evidence(repo, pr.number, &pr.head.sha).await else {
        return Ok(evidence);
    };
    evidence.state = classify(&reviews, pr, evidence.previous_base.is_some(), ci);
    evidence.threads = reviews.threads;
    evidence.changes_by = reviews.changes_by;
    evidence.approved_by = reviews.approved_by;
    evidence.requested = reviews.requested;
    evidence.review_ids = reviews.review_ids;
    Ok(evidence)
}

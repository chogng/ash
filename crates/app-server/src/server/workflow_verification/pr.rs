//! Only actionable reviews on the exact head can start another repair.
//! Review bodies, inline code and comments never become workflow instructions.
use super::*;
use ash_protocol::{WorkflowPrEvidence, WorkflowPrState as State};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct Reviews {
    requests: BTreeMap<String, (String, String)>,
    approvals: BTreeMap<String, String>,
    requested: BTreeSet<String>,
    threads: u32,
}

impl Reviews {
    fn record(&mut self, r: github::PullRequestReview) -> Result<(), Check> {
        if !matches!(
            r.state.as_str(),
            "CHANGES_REQUESTED" | "APPROVED" | "DISMISSED"
        ) {
            return Ok(());
        }
        let login = r
            .user
            .filter(|u| !u.login.is_empty())
            .ok_or(Check::Unavailable)?
            .login
            .to_ascii_lowercase();
        self.approvals.remove(&login);
        if r.state == "APPROVED" {
            self.approvals.insert(login.clone(), r.commit_id.clone());
        }
        if r.state == "CHANGES_REQUESTED" {
            self.requests.insert(login, (r.id.to_string(), r.commit_id));
        } else {
            self.requests.remove(&login);
        }
        Ok(())
    }

    fn classify(&self, pr: &github::PullRequest, advanced: bool, ci: Check) -> State {
        if pr.draft || pr.auto_merge.is_some() {
            return if pr.draft {
                State::Draft
            } else {
                State::Blocked
            };
        }
        if pr.mergeable == Some(false) || pr.mergeable_state.as_deref() == Some("dirty") {
            return State::Conflict;
        }
        if advanced {
            return State::BaseChanged;
        }
        if pr.mergeable_state.as_deref() == Some("behind") {
            return State::Behind;
        }
        if self
            .requests
            .iter()
            .any(|(login, (_, sha))| sha == &pr.head.sha && !login.ends_with("[bot]"))
        {
            return State::ChangesRequested;
        }
        if !self.requested.is_empty() {
            return State::ReviewPending;
        }
        if !self.requests.is_empty() {
            return State::AwaitingReview;
        }
        if self.threads > 0 {
            return State::ReviewThreads;
        }
        if ci == Check::Passed {
            match (pr.mergeable, pr.mergeable_state.as_deref()) {
                (Some(true), Some("clean" | "has_hooks")) => State::Ready,
                (None, _) | (_, None | Some("unknown")) => State::Pending,
                _ => State::Blocked,
            }
        } else {
            State::Pending
        }
    }
}

async fn reviews(
    client: &github::GitHub,
    repo: &github::Repository,
    number: u64,
) -> Result<Reviews, Check> {
    let mut result = Reviews::default();
    let mut page = 1;
    loop {
        let items = client
            .pull_request_reviews(repo, number, page)
            .await
            .map_err(|_| Check::Unavailable)?;
        for review in items.items {
            result.record(review)?;
        }
        let Some(next) = items.next_page else { break };
        if next != page + 1 || next > 10 {
            return Err(Check::Unavailable);
        }
        page = next;
    }
    let pending = client
        .requested_reviewers(repo, number)
        .await
        .map_err(|_| Check::Unavailable)?;
    result.requested.extend(
        pending
            .users
            .into_iter()
            .map(|u| u.login.to_ascii_lowercase()),
    );
    result.requested.extend(
        pending
            .teams
            .into_iter()
            .map(|team| format!("team/{}", team.slug)),
    );
    let mut cursor = None;
    let mut seen = BTreeSet::new();
    loop {
        let threads = client
            .review_threads(repo, number, cursor.as_deref())
            .await
            .map_err(|_| Check::Unavailable)?;
        result.threads += threads
            .nodes
            .iter()
            .filter(|t| !t.is_resolved && !t.is_outdated)
            .count() as u32;
        if !threads.page_info.has_next_page {
            break;
        }
        let next = threads
            .page_info
            .end_cursor
            .filter(|s| !s.is_empty())
            .ok_or(Check::Unavailable)?;
        if !seen.insert(next.clone()) || seen.len() >= 10 {
            return Err(Check::Unavailable);
        }
        cursor = Some(next);
    }
    Ok(result)
}

pub(super) async fn read(
    client: &github::GitHub,
    repo: &github::Repository,
    pr: &github::PullRequest,
    previous: Option<&WorkflowObservation>,
    ci: Check,
    same_repo: bool,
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
    if !same_repo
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
    let Ok(reviews) = reviews(client, repo, pr.number).await else {
        return Ok(evidence);
    };
    evidence.state = reviews.classify(pr, evidence.previous_base.is_some(), ci);
    evidence.threads = reviews.threads;
    evidence.changes_by = reviews
        .requests
        .iter()
        .filter(|(login, (_, head))| head == &pr.head.sha && !login.ends_with("[bot]"))
        .map(|(login, _)| login.clone())
        .collect();
    evidence.approved_by = reviews
        .approvals
        .into_iter()
        .filter(|(login, head)| head == &pr.head.sha && !login.ends_with("[bot]"))
        .map(|(login, _)| login)
        .collect();
    evidence.requested = reviews.requested.into_iter().collect();
    evidence.review_ids = reviews
        .requests
        .values()
        .map(|(id, _)| id.clone())
        .collect();
    Ok(evidence)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn review_decisions_replace_only_that_reviewers_active_request() {
        let mut reviews = Reviews::default();
        let review = |id, login: &str, state: &str| {
            serde_json::from_value(serde_json::json!({
            "id":id,"user":{"login":login},"commit_id":"a".repeat(40),"state":state,"body":"untrusted","html_url":""
        })).unwrap()
        };
        for (id, login, state) in [
            (1, "Alice", "CHANGES_REQUESTED"),
            (2, "Bob", "CHANGES_REQUESTED"),
            (3, "alice", "COMMENTED"),
            (4, "BOB", "DISMISSED"),
        ] {
            reviews.record(review(id, login, state)).unwrap();
        }
        assert_eq!(reviews.requests.len(), 1);
        assert_eq!(reviews.requests["alice"].0, "1");
        reviews.record(review(5, "ALICE", "APPROVED")).unwrap();
        assert!(reviews.requests.is_empty());
    }
}

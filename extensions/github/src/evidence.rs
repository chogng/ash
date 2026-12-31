//! Read-only review and CI evidence for an exact pull request head.
use github::CheckRunReport;
use std::collections::BTreeMap;
use std::collections::BTreeSet;

#[derive(Default)]
struct Reviews {
    requests: BTreeMap<String, (String, String)>,
    approvals: BTreeMap<String, String>,
    summaries: BTreeMap<String, String>,
    requested: BTreeSet<String>,
}

impl Reviews {
    fn record(&mut self, r: github::PullRequestReview) -> github::Result<()> {
        if !matches!(
            r.state.as_str(),
            "CHANGES_REQUESTED" | "APPROVED" | "DISMISSED"
        ) {
            return Ok(());
        }
        let login = r
            .user
            .filter(|u| !u.login.is_empty())
            .ok_or_else(invalid_review)?
            .login
            .to_ascii_lowercase();
        self.approvals.remove(&login);
        if r.state == "APPROVED" {
            self.approvals.insert(login.clone(), r.commit_id.clone());
        }
        if r.state == "CHANGES_REQUESTED" {
            self.summaries
                .insert(login.clone(), r.body.chars().take(300).collect());
            self.requests.insert(login, (r.id.to_string(), r.commit_id));
        } else {
            self.summaries.remove(&login);
            self.requests.remove(&login);
        }
        Ok(())
    }

    fn approvals(&self, head: &str) -> Vec<String> {
        self.approvals
            .iter()
            .filter(|(login, sha)| *sha == head && !login.ends_with("[bot]"))
            .map(|(login, _)| login.clone())
            .collect()
    }
}

fn invalid_review() -> github::Error {
    github::Error::InvalidResponse("Incomplete GitHub reviews".into())
}

fn approved(reviews: github::Page<github::PullRequestReview>, head: &str) -> github::Result<bool> {
    if reviews.next_page.is_some() {
        return Ok(false);
    }
    let mut decisions = Reviews::default();
    for review in reviews.items {
        decisions.record(review)?;
    }
    Ok(!decisions.approvals(head).is_empty())
}

pub(super) async fn approval(
    client: &github::GitHub,
    repo: &github::Repository,
    number: u64,
    head: &str,
) -> github::Result<bool> {
    approved(client.pull_request_reviews(repo, number, 1).await?, head)
}

async fn decisions(
    client: &github::GitHub,
    repo: &github::Repository,
    number: u64,
    max_pages: u32,
) -> github::Result<Reviews> {
    let mut result = Reviews::default();
    let mut page = 1;
    loop {
        let items = client.pull_request_reviews(repo, number, page).await?;
        for review in items.items {
            result.record(review)?;
        }
        let Some(next) = items.next_page else { break };
        if next != page + 1 || next > max_pages {
            return Err(invalid_review());
        }
        page = next;
    }

    Ok(result)
}

pub(super) async fn changes(
    client: &github::GitHub,
    repo: &github::Repository,
    number: u64,
) -> github::Result<BTreeMap<String, String>> {
    Ok(decisions(client, repo, number, 100).await?.summaries)
}

pub(super) async fn active_threads(
    client: &github::GitHub,
    repo: &github::Repository,
    number: u64,
    max_pages: usize,
    mut visit: impl FnMut(github::ReviewThread),
) -> github::Result<()> {
    let mut cursor = None;
    let mut seen = BTreeSet::new();
    loop {
        let threads = client
            .review_threads(repo, number, cursor.as_deref())
            .await?;
        for thread in threads.nodes {
            if !thread.is_resolved && !thread.is_outdated {
                visit(thread);
            }
        }
        if !threads.page_info.has_next_page {
            break;
        }
        let next = threads
            .page_info
            .end_cursor
            .filter(|s| !s.is_empty())
            .ok_or_else(invalid_review)?;
        if !seen.insert(next.clone()) || seen.len() >= max_pages {
            return Err(invalid_review());
        }
        cursor = Some(next);
    }

    Ok(())
}

pub(super) async fn evidence(
    client: &github::GitHub,
    repo: &github::Repository,
    number: u64,
    head: &str,
) -> github::Result<github::ReviewEvidence> {
    let mut result = decisions(client, repo, number, 10).await?;
    let pending = client.requested_reviewers(repo, number).await?;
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
    let mut threads = 0;
    active_threads(client, repo, number, 10, |_| threads += 1).await?;

    Ok(github::ReviewEvidence {
        changes_by: result
            .requests
            .iter()
            .filter(|(login, (_, commit))| commit == head && !login.ends_with("[bot]"))
            .map(|(login, _)| login.clone())
            .collect(),
        approved_by: result.approvals(head),
        review_ids: result.requests.values().map(|(id, _)| id.clone()).collect(),
        requested: result.requested.into_iter().collect(),
        threads,
    })
}

pub(super) async fn check_report(
    client: &github::GitHub,
    repo: &github::Repository,
    number: u64,
    head: &str,
    name: &str,
    app_slug: &str,
) -> github::Result<CheckRunReport> {
    let mut found = None;
    let mut page = 1;
    loop {
        if page > 10 {
            return Ok(CheckRunReport::Invalid);
        }
        let runs = client.checks(repo, head, page).await?;
        for run in runs.checks.into_iter().filter(|r| r.name == name) {
            if found.replace(run).is_some() {
                return Ok(CheckRunReport::Invalid);
            }
        }
        let Some(next) = runs.next_page else { break };
        if next != page + 1 {
            return Ok(CheckRunReport::Invalid);
        }
        page = next;
    }
    let Some(run) = found else {
        return Ok(CheckRunReport::Pending);
    };
    if run.status != "completed" {
        return Ok(CheckRunReport::Pending);
    }
    if run.conclusion.as_deref() != Some("success") {
        return Ok(CheckRunReport::Invalid);
    }
    let details = client.check_details(repo, number, head, run.id, 1).await?;
    if details.app_slug.as_deref() != Some(app_slug) || details.summary.len() > 64 * 1024 {
        return Ok(CheckRunReport::Invalid);
    }
    Ok(CheckRunReport::Complete {
        id: run.id,
        summary: details.summary,
    })
}

#[cfg(test)]
#[path = "evidence_tests.rs"]
mod tests;

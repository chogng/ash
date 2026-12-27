//! Only a verified replacement can notify reviewers. The recipient list is
//! derived from the failed head before the upstream repair is delivered.
use super::*;
use ash_protocol::{
    WorkflowCheckState as Check, WorkflowIntervention as Reason, WorkflowPrState as Pr,
};
use std::time::Duration;
use tokio::time::timeout;

const REVIEW_MS: u64 = 24 * 60 * 60 * 1000;
const DEADLINE: Duration = Duration::from_secs(30);

fn evidence(step: &WorkflowStep) -> Option<&ash_protocol::WorkflowPrEvidence> {
    step.observation.as_ref()?.actions.as_ref()?.pr.as_ref()
}

pub(super) fn outstanding(step: &WorkflowStep) -> Vec<String> {
    let pr = evidence(step);
    step.publication
        .reviewers
        .iter()
        .filter(|name| !pr.is_some_and(|p| p.approved_by.contains(name)))
        .cloned()
        .collect()
}

pub(super) fn remember_reviewers(step: &mut WorkflowStep) {
    if !publication::auto_review(step) {
        return;
    }
    let mut reviewers = outstanding(step);
    if let Some(pr) = evidence(step) {
        reviewers.extend(pr.changes_by.iter().cloned());
    }
    reviewers.sort();
    reviewers.dedup();
    step.publication.reviewers = reviewers;
    step.publication.review_started_ms = None;
    step.publication.review_request_head = None;
}

fn valid_recipient(name: &str) -> bool {
    (1..=39).contains(&name.len())
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

impl AppServer {
    // Return true to keep this claim out of the normal CI repair and merge paths.
    pub(super) async fn follow_reviews(
        &self,
        catalog: &WorkflowCatalog,
        main: &WorkflowRecord,
        step: &mut WorkflowStep,
        results: &Results,
    ) -> Result<bool, String> {
        let Some(obs) = step.observation.as_ref() else {
            return Ok(false);
        };
        let Some(pr) = evidence(step) else {
            return Ok(false);
        };
        if !matches!(
            pr.state,
            Pr::Ready | Pr::AwaitingReview | Pr::ReviewPending | Pr::ReviewThreads
        ) || obs.checks.ci != Some(Check::Passed)
            || obs.checks.report != Some(Check::Passed)
        {
            return Ok(false);
        }
        let waiting = outstanding(step);
        if waiting.is_empty() && pr.requested.is_empty() {
            return Ok(false);
        }
        let now = repair::now()?;
        if step
            .publication
            .review_started_ms
            .is_some_and(|start| now.saturating_sub(start) >= REVIEW_MS)
        {
            self.intervene(catalog, main, step, Reason::ReviewTimeout)
                .await?;
            return Ok(true);
        }
        let [head] = obs.checks.heads.as_slice() else {
            return Ok(false);
        };
        let missing: Vec<_> = waiting
            .iter()
            .filter(|name| !pr.requested.contains(name))
            .cloned()
            .collect();
        let claimed = step.publication.review_request_head.as_ref() == Some(head);
        if missing.is_empty() {
            // Existing requests can satisfy the notification obligation, even if
            // someone else sent them. Never recreate a removed request.
            if step.publication.review_started_ms.is_none() || (!claimed && !waiting.is_empty()) {
                step.publication.review_started_ms.get_or_insert(now);
                if !waiting.is_empty() {
                    step.publication.review_request_head = Some(head.clone());
                }
                self.save_publication(catalog, main, step).await?;
            }
            return Ok(true);
        }
        if claimed
            || !publication::auto_review(step)
            || step.repair.report_id.is_none()
            || step.repair.failed_heads.contains(head)
            || missing.len() > 10
            || !missing.iter().all(|n| valid_recipient(n))
        {
            self.intervene(catalog, main, step, Reason::ReviewRequired)
                .await?;
            return Ok(true);
        }
        let source = ash_async_utils::CancellationSource::new();
        let preflight = async {
            let (a, _) = publication::authorized(step)?;
            let [root] = results.roots.as_slice() else {
                return None;
            };
            let links = self
                .history_store
                .as_ref()?
                .list_pull_requests(root)
                .await
                .ok()?;
            let [(repo, number, true, Some(_), _)] = links.as_slice() else {
                return None;
            };
            let client = self.github_client(&source.token()).await.ok()?;
            let fresh = self
                .workflow_ci_with_client(
                    &client,
                    &results.roots,
                    None,
                    step.rule.actions.as_ref(),
                    Some(obs),
                )
                .await
                .ok()?;
            if fresh.heads != obs.checks.heads
                || fresh.state != Check::Passed
                || fresh.actions.as_ref() != Some(a)
                || Some(&fresh.origin) != step.publication.authorized_origin.as_ref()
                || Some(&fresh.binding) != obs.ci_binding.as_ref()
                || !matches!(fresh.report,Some(Ok((ms,hash))) if Some(ms)==obs.checks.p95_ms && Some(&hash)==obs.report_digest.as_ref())
            {
                return None;
            }
            let latest = self.step_results(main, step, &mut Vec::new()).await.ok()?;
            if latest.roots != results.roots || latest.turns != results.turns {
                return None;
            }
            Some((client, repo.clone(), *number))
        };
        let Ok(Some((client, repo, number))) = timeout(DEADLINE, preflight).await else {
            self.intervene(catalog, main, step, Reason::ReviewRequired)
                .await?;
            return Ok(true);
        };
        step.publication.review_request_head = Some(head.clone());
        step.publication.review_started_ms = Some(now);
        step.publication.requesting_review = true;
        self.save_publication(catalog, main, step).await?;
        if !self.repair_current(catalog, main, step).await? {
            return Ok(true);
        }
        let response = timeout(
            DEADLINE,
            client.change_reviewers(
                &repo,
                number,
                github::ReviewerChange::Request,
                &missing,
                &[],
            ),
        )
        .await;
        step.publication.requesting_review = false;
        if matches!(response, Ok(Ok(ref reviewers)) if missing.iter().all(|name| reviewers.users.iter().any(|u|u.login.eq_ignore_ascii_case(name))))
        {
            self.save_publication(catalog, main, step).await?;
        } else {
            self.intervene(catalog, main, step, Reason::ReviewUnconfirmed)
                .await?;
        }
        Ok(true)
    }
}

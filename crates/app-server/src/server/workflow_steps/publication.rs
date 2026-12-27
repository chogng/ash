//! Publication is a product operation. Bind consent to the account, PR artifact,
//! branches and base revision. Revalidate the actual head before each mutation.
use super::*;
use ash_git::{GitClient, GitHead, GitRepository};
use ash_protocol::{
    ThreadId, WorkflowActionsEvidence, WorkflowIntervention as Reason, WorkflowMergePolicy as Merge,
};
use std::time::Duration;
use tokio::time::timeout;

const DEADLINE: Duration = Duration::from_secs(30);

pub(super) fn push_enabled(step: &WorkflowStep) -> bool {
    step.rule.actions.as_ref().is_some_and(|a| a.push)
}

pub(super) fn merge_pending(step: &WorkflowStep) -> bool {
    step.publication.merged.is_none()
        && step
            .rule
            .actions
            .as_ref()
            .is_some_and(|a| a.merge != Merge::Never)
}

pub(super) fn auto_review(step: &WorkflowStep) -> bool {
    step.rule
        .actions
        .as_ref()
        .is_some_and(|a| a.checks_pr() && a.request_review == Some(true))
}

pub(super) fn requires_authorization(step: &WorkflowStep) -> bool {
    use ash_protocol::WorkflowPrState as Pr;
    if step.publication.authorized_origin.is_some()
        || !(push_enabled(step) || merge_pending(step) || auto_review(step))
    {
        return false;
    }
    let Some(actions) = step.observation.as_ref().and_then(|o| o.actions.as_ref()) else {
        return false;
    };
    // Resolve known blockers before asking the user for write access.
    match actions.pr.as_ref().map(|p| p.state) {
        None | Some(Pr::Ready | Pr::Pending) => true,
        Some(Pr::Conflict | Pr::Behind | Pr::BaseChanged | Pr::ChangesRequested) => {
            push_enabled(step) || auto_review(step)
        }
        Some(
            Pr::BaseRewritten
            | Pr::Draft
            | Pr::Blocked
            | Pr::AwaitingReview
            | Pr::ReviewPending
            | Pr::ReviewThreads
            | Pr::Unavailable,
        ) => false,
    }
}

pub(super) fn matches_head(step: &WorkflowStep, head: &str) -> bool {
    step.observation.as_ref().is_some_and(|o| {
        o.checks.heads == [head]
            && o.actions.as_ref().is_some_and(|a| a.writable)
            && o.ci_origin.is_some()
            && (step.publication.authorized_origin.is_none()
                || step.publication.authorized_origin == o.ci_origin)
    })
}

pub(super) fn authorized(step: &WorkflowStep) -> Option<(&WorkflowActionsEvidence, &str)> {
    let obs = step.observation.as_ref()?;
    let head = obs.checks.heads.first()?;
    step.publication.authorized_origin.as_ref()?;
    matches_head(step, head).then_some((obs.actions.as_ref()?, head))
}

pub(super) struct Checkout {
    pub(super) path: String,
    repo: GitRepository,
    head: String,
    url: String,
}

fn github_url(url: &str, repository: &str) -> bool {
    let Some(path) = url
        .strip_prefix("https://github.com/")
        .or_else(|| url.strip_prefix("git@github.com:"))
    else {
        return false;
    };
    path.eq_ignore_ascii_case(repository)
        || path
            .strip_suffix(".git")
            .is_some_and(|name| name.eq_ignore_ascii_case(repository))
}

fn approved(reviews: &github::Page<github::PullRequestReview>, head: &str) -> bool {
    if reviews.next_page.is_some() {
        return false;
    }
    let mut approved = std::collections::BTreeSet::new();
    for review in &reviews.items {
        let Some(user) = &review.user else { continue };
        let login = user.login.to_ascii_lowercase();
        match review.state.as_str() {
            "APPROVED"
                if review.commit_id == head && !login.is_empty() && !login.ends_with("[bot]") =>
            {
                approved.insert(login);
            }
            "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED" => {
                approved.remove(&login);
            }
            _ => {}
        }
    }
    !approved.is_empty()
}

struct MergeRequest {
    repository: github::Repository,
    number: u64,
    artifact: String,
    target: github::PullRequestTarget,
    head: String,
    automatic: bool,
}

impl AppServer {
    pub(super) async fn repair_checkout(
        &self,
        step: &WorkflowStep,
        initial: bool,
    ) -> Option<Checkout> {
        let (evidence, head) = authorized(step)?;
        let thread = match &step.rule.repair.as_ref()?.source {
            WorkflowTarget::Session { thread_id, .. } => thread_id.clone(),
            WorkflowTarget::Issue { job_id, .. } => {
                let store = self.symphony.clone()?;
                let id = job_id.clone();
                tokio::task::spawn_blocking(move || store.job(&id))
                    .await
                    .ok()?
                    .ok()?
                    .thread_id?
            }
        };
        // The session execution target is the source directory. Only the
        // owning host knows the thread's actual checkout, including Symphony.
        let runtime = self.git_turn_changes.as_ref()?;
        let binding = runtime.binding(&thread)?;
        let ash_protocol::SessionExecutionTarget::Local { root } =
            self.thread_directory(&thread).ok()??
        else {
            return None;
        };
        if binding.dir() != root {
            return None;
        }
        let git = GitClient::system();
        let repo = git.open_repository(&root).await.ok()?;
        let path = tokio::fs::canonicalize(repo.worktree_root()).await.ok()?;
        if path != tokio::fs::canonicalize(&root).await.ok()? {
            return None;
        }
        let path = path.to_str()?.to_owned();
        if step
            .publication
            .checkout
            .as_ref()
            .is_some_and(|p| *p != path)
        {
            return None;
        }
        let snapshot = git.snapshot(&repo).await.ok()?;
        let GitHead::Branch {
            name, object_id, ..
        } = snapshot.head()
        else {
            return None;
        };
        if !snapshot.is_clean() || name != &evidence.branch || initial != (object_id == head) {
            return None;
        }
        let remotes = git.remotes(&repo).await.ok()?;
        let origin = remotes
            .iter()
            .find(|r| r.name() == "origin" && r.has_single_identity())?;
        let [url] = origin.push_urls() else {
            return None;
        };
        if !github_url(url, &evidence.repository) {
            return None;
        }
        Some(Checkout {
            path,
            repo,
            head: object_id.clone(),
            url: url.clone(),
        })
    }

    pub(super) async fn save_publication(
        &self,
        catalog: &WorkflowCatalog,
        main: &WorkflowRecord,
        step: &mut WorkflowStep,
    ) -> Result<(), String> {
        catalog
            .save_step(step, main.revision)
            .await
            .map_err(|e| e.to_string())?;
        self.updates.publish_workflow_changed();
        Ok(())
    }

    pub(super) async fn publish_repair(
        &self,
        catalog: &WorkflowCatalog,
        main: &WorkflowRecord,
        step: &mut WorkflowStep,
        checkout_host: Option<&AppServer>,
    ) -> Result<bool, String> {
        if step.publication.push_attempt == Some(step.repair.attempts) {
            if step.publication.pushed.is_some() {
                return Ok(true);
            }
            self.intervene(catalog, main, step, Reason::PushUnconfirmed)
                .await?;
            return Ok(false);
        }
        let preflight = async {
            let (evidence, parent) = authorized(step)?;
            let results = self.step_results(main, step, &mut Vec::new()).await.ok()?;
            let read = self
                .read_workflow_ci(
                    &results.roots,
                    None,
                    step.rule.actions.as_ref(),
                    step.observation.as_ref(),
                )
                .await
                .ok()?;
            if read.heads != [parent]
                || Some(&read.origin) != step.publication.authorized_origin.as_ref()
                || !read.actions.is_some_and(|a| {
                    a.writable && a.base_sha == evidence.base_sha && a.pr == evidence.pr
                })
            {
                return None;
            }
            let checkout = checkout_host?.repair_checkout(step, false).await?;
            let latest = self.step_results(main, step, &mut Vec::new()).await.ok()?;
            if results.turns != latest.turns
                || !self
                    .replacement(step, &latest, step.repair.pending.as_ref()?)
                    .await
                    .ok()?
            {
                return None;
            }
            let integrate = evidence
                .pr
                .as_ref()
                .filter(|p| p.integrate_base())
                .map(|_| evidence.base_sha.clone());
            Some((
                checkout,
                evidence.branch.clone(),
                parent.to_owned(),
                integrate,
            ))
        };
        let Ok(Some((checkout, branch, parent, integrate))) = timeout(DEADLINE, preflight).await
        else {
            self.intervene(catalog, main, step, Reason::PublicationBlocked)
                .await?;
            return Ok(false);
        };
        // Never repeat a write with an unknown outcome, including after a crash.
        step.publication.push_attempt = Some(step.repair.attempts);
        self.save_publication(catalog, main, step).await?;
        if !self.repair_current(catalog, main, step).await? {
            return Ok(false);
        }
        let result = timeout(
            DEADLINE,
            GitClient::system().push_repair_commit(
                &checkout.repo,
                &branch,
                &parent,
                &checkout.head,
                &checkout.url,
                integrate.as_deref(),
            ),
        )
        .await;
        if !matches!(result, Ok(Ok(()))) {
            self.intervene(catalog, main, step, Reason::PushUnconfirmed)
                .await?;
            return Ok(false);
        }
        // The repository's push / pull_request.synchronize triggers are the
        // only CI producer. A second workflow_dispatch would race this run.
        step.publication.pushed = Some(checkout.head);
        self.save_publication(catalog, main, step).await?;
        Ok(true)
    }

    async fn merge_request(
        &self,
        client: &github::GitHub,
        step: &WorkflowStep,
        root: &ThreadId,
    ) -> Option<MergeRequest> {
        let (a, head) = authorized(step)?;
        let links = self
            .history_store
            .as_ref()?
            .list_pull_requests(root)
            .await
            .ok()?;
        let [(repo, number, true, Some(artifact), _)] = links.as_slice() else {
            return None;
        };
        if !repo.host.eq_ignore_ascii_case("github.com")
            || number.to_string() != a.number
            || !format!("{}/{}", repo.owner, repo.name).eq_ignore_ascii_case(&a.repository)
        {
            return None;
        }
        if let Some(store) = self.automation_processor.store() {
            for plan in store.list().await.ok()? {
                if plan.status == ash_protocol::AutomationStatus::Enabled
                    && matches!(&plan.definition.condition,Some(ash_protocol::AutomationCondition::GitHubChecks{host,owner,repository,number:n,agent_merge:Some(_),..}) if n==number && host.eq_ignore_ascii_case(&repo.host) && owner.eq_ignore_ascii_case(&repo.owner) && repository.eq_ignore_ascii_case(&repo.name))
                {
                    return None;
                }
            }
        }
        let ready = client
            .agent_merge_follow_up(repo, *number, &a.repository, &a.branch, &a.base)
            .await
            .ok()?;
        if !matches!(ready,github::PullRequestFollowUp::MergeReady{head:ref h,method:github::MergeMethod::Squash} if h==head)
        {
            return None;
        }
        let pr = client.pull_request(repo, *number).await.ok()?;
        if pr.auto_merge.is_some()
            || pr.head.sha != head
            || pr.base.sha != a.base_sha
            || pr.draft
            || pr.mergeable_state.as_deref() != Some("clean")
        {
            return None;
        }
        let automatic = step.rule.actions.as_ref()?.merge == Merge::Automatic
            && approved(
                &client.pull_request_reviews(repo, *number, 1).await.ok()?,
                head,
            );
        let checks = self
            .workflow_ci_with_client(
                client,
                std::slice::from_ref(root),
                None,
                step.rule.actions.as_ref(),
                step.observation.as_ref(),
            )
            .await
            .ok()?;
        if checks.heads != [head]
            || Some(&checks.origin) != step.publication.authorized_origin.as_ref()
            || checks.state != ash_protocol::WorkflowCheckState::Passed
            || checks.actions != Some(a.clone())
            || !matches!(checks.report,Some(Ok((ms,digest))) if step.observation.as_ref().is_some_and(|o|o.checks.p95_ms==Some(ms) && o.report_digest.as_ref()==Some(&digest)))
        {
            return None;
        }
        Some(MergeRequest {
            repository: repo.clone(),
            number: *number,
            artifact: artifact.clone(),
            head: head.to_owned(),
            automatic,
            target: github::PullRequestTarget {
                base_sha: Some(a.base_sha.clone()),
                head_repository: a.repository.clone(),
                head_branch: a.branch.clone(),
                base_branch: a.base.clone(),
            },
        })
    }

    pub(super) async fn notify_merge(
        &self,
        catalog: &WorkflowCatalog,
        main: &WorkflowRecord,
        step: &mut WorkflowStep,
    ) -> Result<(), String> {
        if step.publication.merge_notified || !self.repair_current(catalog, main, step).await? {
            return Ok(());
        }
        let wake=WorkflowDispatch{command_id:step_command(step,"merge"),workflow_id:main.workflow_id.clone(),expected_revision:main.revision,
            objective:"The verified PR needs user confirmation to squash merge. Direct the user to review the commit in the task overview. Do not call tools, grant approval, or merge.".into(),
            destination:WorkflowDestination::Append{session_id:main.session_id.clone(),thread_id:main.thread_id.clone()}};
        let connection = self.product_host_connection();
        let result = self
            .deliver_scheduled_request(&connection, main, &wake)
            .await;
        self.close_connection(connection).await;
        if let Err(e) = result {
            log::warn!("Cannot wake workflow for merge review: {:?}", e.message);
        }
        step.publication.merge_notified = true;
        self.save_publication(catalog, main, step).await
    }

    pub(super) async fn advance_merge(
        &self,
        catalog: &WorkflowCatalog,
        main: &WorkflowRecord,
        step: &mut WorkflowStep,
        roots: &[ThreadId],
    ) -> Result<(), String> {
        let [root] = roots else {
            return Err("Missing PR root".into());
        };
        let source = ash_async_utils::CancellationSource::new();
        let preflight = async {
            let client = self.github_client(&source.token()).await.ok()?;
            let request = self.merge_request(&client, step, root).await?;
            Some((client, request))
        };
        let Ok(Some((client, request))) = timeout(DEADLINE, preflight).await else {
            return self
                .intervene(catalog, main, step, Reason::MergeBlocked)
                .await;
        };
        let latest = self
            .step_results(main, step, &mut Vec::new())
            .await
            .map_err(|e| format!("{:?}", e.message))?;
        if latest.view(step).status != Status::Ready || latest.roots != roots {
            return self
                .intervene(catalog, main, step, Reason::ResultChanged)
                .await;
        }
        if !request.automatic && step.publication.confirmed_merge.as_ref() != Some(&request.head) {
            step.publication.confirm_merge = Some(request.head);
            self.save_publication(catalog, main, step).await?;
            return self.notify_merge(catalog, main, step).await;
        }
        step.publication.merging = Some(request.head.clone());
        self.save_publication(catalog, main, step).await?;
        if !self.repair_current(catalog, main, step).await? {
            return Ok(());
        }
        let store = self.history_store.as_ref().ok_or("Missing PR journal")?;
        let operation = step_command(step, &format!("squash-{}", step.revision)).to_string();
        let admitted = store
            .begin_artifact_action(ash_state::ArtifactActionRequest {
                operation_id: &operation,
                thread: root,
                artifact: &request.artifact,
                repository: &request.repository,
                number: request.number,
                action: "merge",
                head: &request.head,
                method: "squash",
            })
            .await;
        let result = if admitted.is_ok() {
            match timeout(
                DEADLINE,
                client.merge_reviewed_pull_request(
                    &request.repository,
                    request.number,
                    &request.head,
                    github::MergeMethod::Squash,
                    Some(request.target),
                ),
            )
            .await
            {
                Ok(Ok(r)) => Some(r.merged),
                Ok(Err(e)) if !matches!(e, github::Error::SubmissionUncertain) => Some(false),
                _ => None,
            }
        } else {
            None
        };
        if let Some(merged) = result {
            store
                .finish_artifact_action(&operation, merged)
                .await
                .map_err(|e| e.to_string())?;
        }
        step.publication.merging = None;
        if result == Some(true) {
            step.publication.merged = Some(request.head);
            self.save_publication(catalog, main, step).await
        } else {
            self.intervene(
                catalog,
                main,
                step,
                if result.is_none() {
                    Reason::MergeUnconfirmed
                } else {
                    Reason::MergeBlocked
                },
            )
            .await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn automatic_merge_requires_current_non_bot_approval_and_complete_history() {
        let review = |login: &str, state: &str, head: &str| github::PullRequestReview {
            id: 1,
            user: Some(github::ReviewAuthor {
                login: login.into(),
            }),
            body: String::new(),
            state: state.into(),
            html_url: String::new(),
            commit_id: head.into(),
            submitted_at: None,
        };
        let mut reviews = github::Page {
            items: vec![
                review("ci[bot]", "APPROVED", "new"),
                review("reader", "APPROVED", "old"),
            ],
            next_page: None,
        };
        assert!(!approved(&reviews, "new"));
        reviews.items.push(review("Reader", "APPROVED", "new"));
        assert!(approved(&reviews, "new"));
        reviews.next_page = Some(2);
        assert!(!approved(&reviews, "new"));
        reviews.next_page = None;
        reviews.items.push(review("reader", "DISMISSED", "new"));
        assert!(!approved(&reviews, "new"));
    }

    #[test]
    fn publication_requires_one_ci_owner_and_explicit_repair_permission() {
        let task = json!({"type":"session","sessionId":"task","threadId":"work"});
        let mut rule:ash_protocol::WorkflowStepRule=serde_json::from_value(json!({
            "source":task,"ciSources":[task],"objective":"Ship","maxP95Ms":250,"automatic":true,
            "destination":{"type":"session","projectId":null,"root":null,"team":{"teamId":"qa","revision":1}},
            "actions":{"workflow":"perf.yml","artifact":"ash-retest","merge":"automatic","push":true}
        })).unwrap();
        assert!(!verification::valid_rule(&rule));
        rule.actions.as_mut().unwrap().push = false;
        assert!(verification::valid_rule(&rule));
        rule.report_check = Some(ash_protocol::WorkflowReportCheck {
            name: "check".into(),
            app_slug: "app".into(),
        });
        assert!(!verification::valid_rule(&rule));
        rule.report_check = None;
        rule.actions.as_mut().unwrap().workflow = "../perf.yml".into();
        assert!(!verification::valid_rule(&rule));
        rule.actions.as_mut().unwrap().workflow = "perf.yml".into();
        rule.ci_sources = None;
        assert!(!verification::valid_rule(&rule));
        assert!(github_url("git@github.com:Team/Repo.git", "team/repo"));
        assert!(github_url("https://github.com/team/repo", "team/repo"));
        assert!(!github_url(
            "https://github.com@other.com/team/repo",
            "team/repo"
        ));
        assert!(!github_url(
            "https://github.com/team/repo-2.git",
            "team/repo"
        ));
    }
}

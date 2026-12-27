//! Acceptance authorizes a single concrete result. The model cannot grant, modify
//! or consume this authorization. The profile worker is the only dispatch writer.
mod publication;
mod repair;
mod review;
use super::workflow_operations::{error, invalid};
use super::workflow_verification as verification;
use super::{AppServer, ConnectionState, RpcError, core_error, decode, result};
use ash_app_server_protocol::protocol::workflows::{
    WorkflowStepAction, WorkflowStepParams, WorkflowStepStatus as Status, WorkflowStepView,
};
use ash_projects::{WorkflowCatalog, WorkflowError, WorkflowStep};
use ash_protocol::{
    CommandId, SessionStatus, SymphonyBoardStage, ThreadItem, ThreadStatus, TurnStatus,
    WorkflowDestination, WorkflowDispatch, WorkflowEvidence, WorkflowRecord, WorkflowTarget,
};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub(super) fn is_step_command(command: &CommandId) -> bool {
    command.as_str().starts_with("workflow-step:")
}

fn conflict() -> RpcError {
    error(WorkflowError::Conflict)
}

fn step_command(step: &WorkflowStep, action: &str) -> CommandId {
    // A subsequent acceptance must not replay the notification for the old proof.
    let key = if matches!(action, "review" | "merge" | "help")
        && step.rule.actions.as_ref().is_some_and(|a| a.checks_pr())
    {
        Sha256::digest(
            serde_json::to_vec(&(
                &step.id,
                step.repair.attempts,
                &step.accepted_checks,
                step.repair.intervention,
                step.observation
                    .as_ref()
                    .and_then(|o| o.actions.as_ref())
                    .map(|a| (&a.base_sha, &a.pr)),
            ))
            .expect("workflow command"),
        )
    } else {
        Sha256::digest(step.id.as_str().as_bytes())
    };
    CommandId::new(format!("workflow-step:{action}:{key:x}")).expect("bounded step command")
}

#[derive(Clone)]
enum Source {
    Unavailable,
    Waiting,
    Result(WorkflowEvidence, ash_protocol::ThreadId),
}

struct Results {
    joint: Source,
    turns: Vec<Option<ash_protocol::TurnId>>,
    roots: Vec<ash_protocol::ThreadId>,
}

impl Results {
    fn view(&self, step: &WorkflowStep) -> WorkflowStepView {
        WorkflowStepView {
            source_turns: self.turns.clone(),
            ..view(step, &self.joint)
        }
    }

    fn combine(rule: &ash_protocol::WorkflowStepRule, sources: &[Source]) -> Self {
        let mut turns = Vec::new();
        let mut roots = Vec::new();
        let mut versions = Vec::new();
        for (target, source) in rule.sources().zip(sources) {
            if let Source::Result(proof, root) = source {
                turns.push(Some(proof.turn_id.clone()));
                versions.push(&proof.version);
                if rule.ci_tasks().contains(target) {
                    roots.push(root.clone());
                }
            } else {
                turns.push(None);
            }
        }
        let joint = if sources.iter().any(|s| matches!(s, Source::Unavailable)) {
            Source::Unavailable
        } else if versions.len() != sources.len() {
            Source::Waiting
        } else if let Some(Source::Result(proof, root)) = sources.first() {
            let mut proof = proof.clone();
            if sources.len() > 1 {
                proof.version = format!(
                    "{:x}",
                    Sha256::digest(serde_json::to_vec(&versions).expect("versions"))
                );
            }
            Source::Result(proof, root.clone())
        } else {
            Source::Unavailable
        };
        Self {
            joint,
            turns,
            roots,
        }
    }
}

fn needs_acceptance(step: &WorkflowStep) -> bool {
    step.rule
        .sources()
        .any(|s| matches!(s, WorkflowTarget::Session { .. }))
}

fn accept(step: &mut WorkflowStep, mut proof: WorkflowEvidence) {
    if let Some(obs) = &step.observation {
        step.accepted_checks = Some(verification::signature(obs));
        if step.rule.has_report() {
            proof.report = step
                .rule
                .report_file
                .as_ref()
                .map(|file| file.path.clone())
                .or_else(|| step.rule.report_check.as_ref().map(|c| c.name.clone()))
                .or_else(|| step.rule.actions.as_ref().map(|a| a.artifact.clone()));
            proof.p95_ms = obs.checks.p95_ms;
        }
    }
    step.evidence = Some(proof);
}

fn invalidate_pr_acceptance(step: &mut WorkflowStep, next: &ash_projects::WorkflowObservation) {
    if step.rule.actions.as_ref().is_some_and(|a| a.checks_pr())
        && step.dispatch.is_none()
        && step.publication.merged.is_none()
        && step
            .evidence
            .as_ref()
            .is_some_and(|proof| proof.version == next.version)
        && step.accepted_checks.as_ref() != Some(&verification::signature(next))
    {
        step.evidence = None;
        step.accepted_checks = None;
        step.confirmed = false;
        step.notified = false;
        step.publication.confirm_merge = None;
        step.publication.confirmed_merge = None;
        step.publication.merge_notified = false;
        step.repair.waiting_since_ms = None;
    }
}

fn view(step: &WorkflowStep, source: &Source) -> WorkflowStepView {
    let current = match source {
        Source::Result(e, _) => Some(e),
        _ => None,
    };
    let changed = step
        .evidence
        .as_ref()
        .is_some_and(|e| current.is_none_or(|c| c.version != e.version));
    let observation = step.observation.as_ref();
    let changed = changed
        || observation.is_some_and(|o| {
            current.is_none_or(|c| c.version != o.version)
                || o.checks.ci == Some(ash_protocol::WorkflowCheckState::Changed)
                || (verification::passed(o)
                    && step
                        .accepted_checks
                        .as_ref()
                        .is_some_and(|v| v != &verification::signature(o)))
        });
    let status = if step.target.is_some() {
        if changed {
            Status::Reopened
        } else {
            Status::Dispatched
        }
    } else if step.detached {
        Status::Stale
    } else if step.repair.intervention.is_some() {
        Status::NeedsIntervention
    } else if step.publication.merging.is_some() {
        Status::Merging
    } else if step.repair.pending.is_some() {
        if current.is_some_and(|c| observation.is_some_and(|o| o.version != c.version)) {
            Status::Retesting
        } else {
            Status::Repairing
        }
    } else if changed {
        Status::Stale
    } else if matches!(source, Source::Unavailable) {
        Status::Unavailable
    } else if current.is_none() {
        Status::Waiting
    } else if publication::requires_authorization(step) {
        Status::AuthorizePublication
    } else if step.rule.has_checks()
        && (observation.is_none_or(|o| !verification::passed(o))
            || !review::outstanding(step).is_empty())
    {
        if step.repair.attempts > 0 {
            Status::Retesting
        } else {
            Status::Checking
        }
    } else if step.blocked {
        Status::Blocked
    } else if step.dispatch.is_some() {
        Status::Dispatching
    } else if needs_acceptance(step) && step.evidence.is_none() {
        Status::Review
    } else if !step.rule.has_report()
        && step.rule.max_p95_ms.is_some()
        && step.evidence.as_ref().is_none_or(|e| {
            e.p95_ms.is_none()
                || e.report
                    .as_ref()
                    .is_none_or(|report| report.trim().is_empty())
        })
    {
        Status::NeedsEvidence
    } else if let Some(limit) = step.rule.max_p95_ms
        && step
            .evidence
            .as_ref()
            .and_then(|e| e.p95_ms)
            .is_some_and(|value| value > limit)
    {
        Status::ThresholdMissed
    } else if !step.rule.automatic && !step.confirmed {
        Status::Confirm
    } else if step.publication.confirm_merge != step.publication.confirmed_merge {
        Status::ConfirmMerge
    } else {
        Status::Ready
    };
    WorkflowStepView {
        step_id: step.id.clone(),
        revision: step.revision,
        rule: step.rule.clone(),
        status,
        source_turns: Vec::new(),
        repair_attempts: step.repair.attempts,
        awaiting_reviewers: review::outstanding(step),
        review_request_head: step.publication.review_request_head.clone(),
        actions: observation.and_then(|o| o.actions.clone()),
        published_head: step.publication.pushed.clone(),
        merged_head: step.publication.merged.clone(),
        intervention: step.repair.intervention,
        verification: observation.map(|o| o.checks.clone()),
        result_version: current.map(|e| e.version.clone()),
        evidence: step.evidence.clone(),
        target: step.target.clone(),
    }
}

impl AppServer {
    /// A board stage, closed tracker issue, approved plan, archive, or text
    /// claiming success is insufficient. Re-read the current execution owner.
    async fn step_source(&self, target: &WorkflowTarget) -> Result<Source, RpcError> {
        let (session, thread, accepted) = match target {
            WorkflowTarget::Session {
                session_id,
                thread_id,
            } => (session_id.clone(), thread_id.clone(), None),
            WorkflowTarget::Issue { project_id, job_id } => {
                let Some(store) = self.symphony.clone() else {
                    return Ok(Source::Unavailable);
                };
                let id = job_id.clone();
                let Ok((job, stage)) = tokio::task::spawn_blocking(move || store.board_job(&id))
                    .await
                    .map_err(|_| invalid())?
                else {
                    return Ok(Source::Unavailable);
                };
                if job.project_id.as_ref() != Some(project_id) || !job.issue.local {
                    return Ok(Source::Unavailable);
                }
                if stage != SymphonyBoardStage::Done
                    || job.tracker_missing
                    || job.tracker_retired
                    || job.pending_plan_turn_id().is_some()
                    || job.accepted_turn_id.is_none()
                    || job.accepted_turn_id != job.turn_id
                {
                    return Ok(Source::Waiting);
                }
                let (Some(session), Some(thread)) = (job.session_id, job.thread_id) else {
                    return Ok(Source::Unavailable);
                };
                (session, thread, job.accepted_turn_id)
            }
        };
        if self
            .threads
            .read_session_catalog(&session)
            .await
            .map_err(core_error)?
            .is_none_or(|s| s.status != SessionStatus::Active)
        {
            return Ok(Source::Unavailable);
        }
        let Ok(snapshot) = self.threads.read_thread(&thread).await else {
            return Ok(Source::Unavailable);
        };
        if snapshot.session_id != session || snapshot.status != ThreadStatus::Active {
            return Ok(Source::Unavailable);
        }
        let Some(turn) = snapshot.turns.last() else {
            return Ok(Source::Waiting);
        };
        if turn.status != TurnStatus::Completed
            || accepted.as_ref().is_some_and(|id| *id != turn.turn_id)
        {
            return Ok(Source::Waiting);
        }
        if let Some(queue) = &self.queue
            && queue
                .list(&session, &thread)
                .await
                .map_err(|_| invalid())?
                .iter()
                .any(|m| {
                    matches!(
                        m.status,
                        queue::QueueStatus::Pending
                            | queue::QueueStatus::Paused
                            | queue::QueueStatus::Delivering
                    )
                })
        {
            return Ok(Source::Waiting);
        }
        let Some(text) = snapshot.items.iter().rev().find_map(|item| match item {
            ThreadItem::AgentMessage {
                turn_id,
                text,
                phase: None | Some(ash_protocol::MessagePhase::FinalAnswer),
                ..
            } if turn_id == &turn.turn_id && !text.trim().is_empty() => Some(text),
            _ => None,
        }) else {
            return Ok(Source::Waiting);
        };
        let fingerprint = serde_json::to_vec(&(
            target,
            &session,
            thread,
            &turn.turn_id,
            turn.status_changed_at_unix_ms,
            text,
        ))
        .map_err(|_| invalid())?;
        Ok(Source::Result(
            WorkflowEvidence {
                version: format!("{:x}", Sha256::digest(fingerprint)),
                turn_id: turn.turn_id.clone(),
                p95_ms: None,
                report: None,
            },
            ash_protocol::ThreadId::new(session.as_str()).map_err(|_| invalid())?,
        ))
    }

    async fn step_results(
        &self,
        main: &WorkflowRecord,
        step: &WorkflowStep,
        cache: &mut Vec<(WorkflowTarget, Source)>,
    ) -> Result<Results, RpcError> {
        let mut sources = Vec::new();
        for target in step.rule.sources() {
            if !step.linked(main) {
                sources.push(Source::Unavailable);
            } else if let Some((_, source)) = cache.iter().find(|(t, _)| t == target) {
                sources.push(source.clone());
            } else {
                let source = self.step_source(target).await?;
                cache.push((target.clone(), source.clone()));
                sources.push(source);
            }
        }
        Ok(Results::combine(&step.rule, &sources))
    }

    pub(super) async fn workflow_step_views(
        &self,
        catalog: &WorkflowCatalog,
        main: &WorkflowRecord,
    ) -> Result<Vec<WorkflowStepView>, RpcError> {
        let mut views = Vec::new();
        let mut cache = Vec::new();
        for step in catalog.steps(&main.workflow_id).await.map_err(error)? {
            views.push(
                self.step_results(main, &step, &mut cache)
                    .await?
                    .view(&step),
            );
        }
        Ok(views)
    }

    // Read slow provider data outside the catalog lock. Before acting, confirm that
    // the same results and the same user authorization are still current.
    async fn checked_results(
        &self,
        catalog: &WorkflowCatalog,
        main: &WorkflowRecord,
        step: &mut WorkflowStep,
    ) -> Result<Option<Results>, String> {
        let get = async |step: &WorkflowStep| {
            self.step_results(main, step, &mut Vec::new())
                .await
                .map_err(|e| format!("{:?}", e.message))
        };
        let results = get(step).await?;
        let Source::Result(proof, _) = &results.joint else {
            return Ok(None);
        };
        if !step.rule.has_checks() || step.publication.merged.is_some() {
            // A successful merge closes the PR. Only deliver for the accepted result.
            if !self.repair_current(catalog, main, step).await? {
                return Ok(None);
            }
            return Ok(Some(results));
        }
        if results.view(step).status == Status::Stale {
            return Ok(None);
        }
        let turns = results.turns.iter().flatten().cloned().collect::<Vec<_>>();
        let next = self
            .observe_step(main, step, &proof.version, &turns, &results.roots)
            .await;
        let latest = get(step).await?;
        if !matches!(&latest.joint, Source::Result(p,_) if p.version==proof.version) {
            return Ok(None);
        }
        if let Some(attempt) = &step.repair.pending {
            if !matches!(self.replacement(step, &latest, attempt).await, Ok(true)) {
                return Ok(None);
            }
            // A repair cannot consume the previous commit's checks, even if it turned green.
            if !step.rule.ci_tasks().is_empty()
                && next.checks.ci != Some(ash_protocol::WorkflowCheckState::Changed)
                && (next.checks.heads.is_empty()
                    || step
                        .observation
                        .as_ref()
                        .is_none_or(|old| old.checks.heads == next.checks.heads))
            {
                return Ok(None);
            }
            if (publication::push_enabled(step)
                && next.checks.heads.first() != step.publication.pushed.as_ref())
                || next
                    .checks
                    .heads
                    .iter()
                    .any(|head| step.repair.failed_heads.contains(head))
            {
                self.intervene(
                    catalog,
                    main,
                    step,
                    ash_protocol::WorkflowIntervention::ResultChanged,
                )
                .await?;
                return Ok(None);
            }
            step.repair.report_id = Some(attempt.command.clone());
            step.repair.pending = None;
            step.repair.waiting_since_ms = None;
        }
        if step.observation.as_ref() != Some(&next) {
            invalidate_pr_acceptance(step, &next);
            step.observation = Some(next);
            // A cold open may outlive the evidence. Drop an unreserved claim so the user
            // can cancel or replace it, but never discard a delivery in progress.
            if let Some(request) = &step.dispatch
                && latest.view(step).status != Status::Dispatching
            {
                let activity = catalog
                    .activity(&main.workflow_id)
                    .await
                    .map_err(|e| e.to_string())?;
                if !activity.pending.contains(request)
                    && !activity.dispatched.iter().any(|(sent, _)| sent == request)
                {
                    step.dispatch = None;
                }
            }
            catalog
                .save_step(step, main.revision)
                .await
                .map_err(|e| e.to_string())?;
            self.updates.publish_workflow_observed();
        } else if !catalog
            .steps(&main.workflow_id)
            .await
            .map_err(|e| e.to_string())?
            .iter()
            .any(|s| s.id == step.id && s.revision == step.revision)
        {
            return Ok(None);
        }
        Ok(Some(latest))
    }

    pub(super) async fn workflow_step(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let request: WorkflowStepParams = decode(params)?;
        let processor = self.workflow_processor();
        let catalog = processor.catalog(connection)?;
        let main = catalog
            .read(&request.workflow_id)
            .await
            .map_err(error)?
            .ok_or_else(invalid)?;
        if main.definition.paused == Some(true)
            && !matches!(request.action, WorkflowStepAction::Cancel)
        {
            return Err(conflict());
        }
        if let WorkflowStepAction::Create { rule } = request.action {
            if request.expected_revision != 0
                || rule.objective.trim().is_empty()
                || rule.objective.len() > 4000
                || rule.objective.contains('\0')
                || rule.max_p95_ms == Some(0)
                || !verification::valid_rule(&rule)
            {
                return Err(invalid());
            }
            if let Some(file) = &rule.report_file
                && !self.report_project_active(&main, file).await
            {
                return Err(invalid());
            }
            self.validate_workflow_destination(&main, Some(&rule.destination))
                .await?;
            let step = WorkflowStep::new(request.workflow_id, request.step_id, rule);
            if !step.linked(&main)
                || matches!(
                    self.step_results(&main, &step, &mut Vec::new())
                        .await?
                        .joint,
                    Source::Unavailable
                )
            {
                return Err(invalid());
            }
            catalog.insert_step(&main, &step).await.map_err(error)?;
        } else {
            let mut step = catalog
                .steps(&main.workflow_id)
                .await
                .map_err(error)?
                .into_iter()
                .find(|step| step.id == request.step_id)
                .ok_or_else(conflict)?;
            if step.revision != request.expected_revision
                || step.target.is_some()
                || step.publication.merging.is_some()
                || step.publication.requesting_review
            {
                return Err(conflict());
            }
            if matches!(request.action, WorkflowStepAction::Check) && step.rule.has_checks() {
                if let Some(reason) = step.repair.intervention
                    && matches!(
                        reason,
                        ash_protocol::WorkflowIntervention::EvidenceTimeout
                            | ash_protocol::WorkflowIntervention::AttemptsExhausted
                            | ash_protocol::WorkflowIntervention::MergeBlocked
                            | ash_protocol::WorkflowIntervention::PrBlocked
                            | ash_protocol::WorkflowIntervention::ReviewRequired
                            | ash_protocol::WorkflowIntervention::ReviewTimeout
                            | ash_protocol::WorkflowIntervention::ReviewUnconfirmed
                            | ash_protocol::WorkflowIntervention::IntegrationRequired
                    )
                {
                    if matches!(
                        reason,
                        ash_protocol::WorkflowIntervention::ReviewUnconfirmed
                            | ash_protocol::WorkflowIntervention::ReviewTimeout
                    ) {
                        step.publication.review_started_ms = None;
                    }
                    step.repair.intervention = None;
                    if step.rule.actions.as_ref().is_some_and(|a| a.checks_pr()) {
                        step.repair.notified = false;
                    }
                    step.repair.waiting_since_ms = None;
                    catalog
                        .save_step(&mut step, main.revision)
                        .await
                        .map_err(error)?;
                    self.updates.publish_workflow_changed();
                }
                self.updates.workflow_ready.notify_one();
                return result(&serde_json::json!({}));
            }
            if matches!(request.action, WorkflowStepAction::Cancel) {
                if let Some(dispatch) = &step.dispatch {
                    let activity = catalog.activity(&main.workflow_id).await.map_err(error)?;
                    if !step.blocked
                        || activity.pending.contains(dispatch)
                        || activity.dispatched.iter().any(|(p, _)| p == dispatch)
                    {
                        return Err(conflict());
                    }
                }
                step.cancelled = true;
            } else {
                let source = self
                    .step_results(&main, &step, &mut Vec::new())
                    .await?
                    .joint;
                let status = view(&step, &source).status;
                let Source::Result(mut proof, _) = source else {
                    return Err(conflict());
                };
                match request.action {
                    WorkflowStepAction::AuthorizePublication { version, head }
                        if version == proof.version
                            && status == Status::AuthorizePublication
                            && publication::matches_head(&step, &head) =>
                    {
                        let origin = step
                            .observation
                            .as_ref()
                            .and_then(|o| o.ci_origin.clone())
                            .ok_or_else(conflict)?;
                        step.publication.authorized_origin = Some(origin);
                    }
                    WorkflowStepAction::ConfirmMerge { version, head }
                        if version == proof.version
                            && status == Status::ConfirmMerge
                            && publication::matches_head(&step, &head)
                            && step.publication.confirm_merge.as_ref() == Some(&head) =>
                    {
                        step.publication.confirmed_merge = Some(head);
                    }
                    WorkflowStepAction::Accept {
                        version,
                        p95_ms,
                        report,
                    } if version == proof.version
                        && matches!(
                            status,
                            Status::Review | Status::NeedsEvidence | Status::ThresholdMissed
                        ) =>
                    {
                        match (
                            step.rule.max_p95_ms.filter(|_| !step.rule.has_report()),
                            p95_ms,
                            report,
                        ) {
                            (Some(_), Some(value), Some(reference))
                                if !reference.trim().is_empty()
                                    && reference.len() <= 1024
                                    && !reference.contains('\0') =>
                            {
                                proof.p95_ms = Some(value);
                                proof.report = Some(reference.trim().into());
                            }
                            (None, None, None) => {}
                            _ => return Err(invalid()),
                        }
                        accept(&mut step, proof);
                    }
                    WorkflowStepAction::Confirm { version }
                        if version == proof.version && status == Status::Confirm =>
                    {
                        if step.evidence.is_none() {
                            accept(&mut step, proof);
                        }
                        step.confirmed = true;
                    }
                    WorkflowStepAction::Retry { version }
                        if version == proof.version && status == Status::Blocked =>
                    {
                        step.blocked = false;
                    }
                    _ => return Err(conflict()),
                }
            }
            catalog
                .save_step(&mut step, main.revision)
                .await
                .map_err(error)?;
        }
        self.updates.publish_workflow_changed();
        result(&serde_json::json!({}))
    }
}

impl AppServer {
    /// Reconcile a stored rule on startup or an authorization change. Never run
    /// downstream instructions in the coordinator, including for manual review.
    pub(crate) async fn claim_workflow_step(
        &self,
        catalog: &WorkflowCatalog,
        mut step: WorkflowStep,
        checkout_host: Option<&AppServer>,
    ) -> Result<Option<WorkflowStep>, String> {
        let Some(main) = catalog
            .read(&step.workflow_id)
            .await
            .map_err(|e| e.to_string())?
        else {
            return Ok(None);
        };
        if let Some(dispatch) = &step.dispatch {
            let activity = catalog
                .activity(&main.workflow_id)
                .await
                .map_err(|e| e.to_string())?;
            if let Some((_, target)) = activity.dispatched.into_iter().find(|(p, _)| p == dispatch)
            {
                step.target = Some(target);
                catalog
                    .save_step(&mut step, main.revision)
                    .await
                    .map_err(|e| e.to_string())?;
                self.updates.publish_workflow_changed();
                return Ok(None);
            }
        }
        if step.blocked || step.detached || main.definition.paused == Some(true) {
            return Ok(None);
        }
        if step.publication.requesting_review {
            step.publication.requesting_review = false;
            self.intervene(
                catalog,
                &main,
                &mut step,
                ash_protocol::WorkflowIntervention::ReviewUnconfirmed,
            )
            .await?;
            return Ok(None);
        }
        if step.publication.merging.take().is_some() {
            self.intervene(
                catalog,
                &main,
                &mut step,
                ash_protocol::WorkflowIntervention::MergeUnconfirmed,
            )
            .await?;
            return Ok(None);
        }
        let monitored = step.rule.repair.is_some() || step.rule.actions.is_some();
        if monitored && !self.reconcile_repair(catalog, &main, &mut step).await? {
            return Ok(None);
        }
        if step.repair.pending.is_some()
            && publication::push_enabled(&step)
            && !self
                .publish_repair(catalog, &main, &mut step, checkout_host)
                .await?
        {
            return Ok(None);
        }
        let Some(results) = self.checked_results(catalog, &main, &mut step).await? else {
            return Ok(None);
        };
        let status = results.view(&step).status;
        if status == Status::AuthorizePublication {
            if !step
                .observation
                .as_ref()
                .and_then(|o| o.actions.as_ref())
                .is_some_and(|a| a.writable)
            {
                self.intervene(
                    catalog,
                    &main,
                    &mut step,
                    ash_protocol::WorkflowIntervention::PublicationBlocked,
                )
                .await?;
            }
            return Ok(None);
        }
        if matches!(status, Status::Checking | Status::Retesting)
            && self
                .follow_reviews(catalog, &main, &mut step, &results)
                .await?
        {
            return Ok(None);
        }
        if monitored && matches!(status, Status::Checking | Status::Retesting | Status::Stale) {
            return self
                .handle_failed_gate(catalog, &main, step, &results, status, checkout_host)
                .await;
        }
        let Source::Result(proof, _) = results.joint else {
            return Ok(None);
        };
        if matches!(
            status,
            Status::Stale
                | Status::Checking
                | Status::Retesting
                | Status::Repairing
                | Status::NeedsIntervention
        ) {
            return Ok(None);
        }
        if status == Status::Dispatching {
            return Ok(Some(step));
        }
        let record_acceptance = step.evidence.is_none() && !needs_acceptance(&step);
        if record_acceptance {
            accept(&mut step, proof);
        }
        match status {
            Status::Confirm if record_acceptance => {} // Persist the accepted version before the wake.
            Status::Confirm if !step.notified => {
                if catalog
                    .read(&main.workflow_id)
                    .await
                    .map_err(|e| e.to_string())?
                    .as_ref()
                    != Some(&main)
                    || !catalog
                        .steps(&main.workflow_id)
                        .await
                        .map_err(|e| e.to_string())?
                        .contains(&step)
                {
                    return Ok(None);
                }
                let wake = WorkflowDispatch {
                    command_id: step_command(&step, "review"), workflow_id: main.workflow_id.clone(),
                    expected_revision: main.revision,
                    objective: "An upstream result was accepted. Briefly flag the pending follow-up in the task overview for the user. Do not call tools, dispatch work, or approve it.".into(),
                    destination: WorkflowDestination::Append { session_id: main.session_id.clone(), thread_id: main.thread_id.clone() },
                };
                let connection = self.product_host_connection();
                let wake = self
                    .deliver_scheduled_request(&connection, &main, &wake)
                    .await;
                self.close_connection(connection).await;
                // The review card remains actionable even if the model is offline.
                step.notified = true;
                if let Err(e) = wake {
                    log::warn!("Cannot wake workflow for review: {:?}", e.message);
                }
            }
            Status::ConfirmMerge => {
                self.notify_merge(catalog, &main, &mut step).await?;
                return Ok(None);
            }
            Status::Ready if publication::merge_pending(&step) => {
                if !record_acceptance {
                    self.advance_merge(catalog, &main, &mut step, &results.roots)
                        .await?;
                    return Ok(None);
                }
            }
            Status::Ready => {
                step.dispatch = Some(WorkflowDispatch {
                    command_id: step_command(&step, "dispatch"),
                    workflow_id: main.workflow_id.clone(),
                    expected_revision: main.revision,
                    objective: step.rule.objective.clone(),
                    destination: step.rule.destination.clone(),
                });
            }
            _ if !record_acceptance => return Ok(None),
            _ => {}
        }
        catalog
            .save_step(&mut step, main.revision)
            .await
            .map_err(|e| e.to_string())?;
        self.updates.publish_workflow_changed();
        Ok(step.dispatch.is_some().then_some(step))
    }

    /// Called on the directory owner only after the durable claim. Check the
    /// result again after a potentially slow cold open, then replay by step ID.
    pub(crate) async fn execute_workflow_step(
        &self,
        catalog: &WorkflowCatalog,
        mut step: WorkflowStep,
        host_available: bool,
    ) -> Result<(), String> {
        let Some(main) = catalog
            .read(&step.workflow_id)
            .await
            .map_err(|e| e.to_string())?
        else {
            return Ok(());
        };
        if main.definition.paused == Some(true) {
            return Ok(());
        }
        if step.repair.pending.is_some() {
            return self
                .execute_repair(catalog, &main, step, host_available)
                .await;
        }
        let Some(results) = self.checked_results(catalog, &main, &mut step).await? else {
            return Ok(());
        };
        if results.view(&step).status != Status::Dispatching {
            return Ok(());
        }
        let request = step.dispatch.as_ref().ok_or("Missing workflow claim")?;
        let delivery = if host_available {
            let connection = self.product_host_connection();
            let result = self
                .deliver_scheduled_request(&connection, &main, request)
                .await;
            self.close_connection(connection).await;
            result
        } else {
            Err(invalid())
        };
        match delivery {
            Ok(target) => step.target = Some(target),
            Err(e) => {
                log::warn!("Cannot dispatch workflow follow-up: {:?}", e.message);
                step.blocked = true;
                // Before a reservation, a retry may take the latest workflow revision.
                let activity = catalog
                    .activity(&main.workflow_id)
                    .await
                    .map_err(|e| e.to_string())?;
                if !activity.pending.contains(request) {
                    step.dispatch = None;
                }
            }
        }
        let Some(latest) = catalog
            .read(&step.workflow_id)
            .await
            .map_err(|e| e.to_string())?
        else {
            return Ok(());
        };
        catalog
            .save_step(&mut step, latest.revision)
            .await
            .map_err(|e| e.to_string())?;
        self.updates.publish_workflow_changed();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn all_inputs_must_be_current_and_a_secondary_change_invalidates_approval() {
        let mut step=WorkflowStep::new(ash_protocol::WorkflowId::new("all").unwrap(), CommandId::new("join").unwrap(),
            serde_json::from_value(json!({
                "source":{"type":"issue","projectId":"app","jobId":"job"},
                "additionalSources":[{"type":"session","sessionId":"review","threadId":"review"}],
                "objective":"Update notes","automatic":true,"maxP95Ms":null,
                "destination":{"type":"session","projectId":null,"root":null,"team":{"teamId":"docs","revision":1}}
            })).unwrap());
        let result = |id: &str| {
            Source::Result(
                WorkflowEvidence {
                    turn_id: ash_protocol::TurnId::new(id).unwrap(),
                    version: id.into(),
                    p95_ms: None,
                    report: None,
                },
                ash_protocol::ThreadId::new("session").unwrap(),
            )
        };
        let first = Results::combine(&step.rule, &[result("fix"), Source::Waiting]);
        assert_eq!(first.view(&step).status, Status::Waiting);
        let all = Results::combine(&step.rule, &[result("fix"), result("review")]);
        assert_eq!(all.view(&step).status, Status::Review);
        let Source::Result(proof, _) = all.joint.clone() else {
            panic!("missing results")
        };
        accept(&mut step, proof);
        assert_eq!(all.view(&step).status, Status::Ready);
        let next = Results::combine(&step.rule, &[result("fix"), result("other")]);
        assert_eq!(next.view(&step).status, Status::Stale);
        step.rule.additional_sources = Some(vec![step.rule.source.clone()]);
        assert!(!verification::valid_rule(&step.rule));
    }

    #[test]
    fn evidence_gates_are_independent_of_completion_confirmation_and_reopening() {
        let mut step = WorkflowStep::new(
            ash_protocol::WorkflowId::new("release").unwrap(),
            CommandId::new("follow").unwrap(),
            serde_json::from_value(json!({
                "source":{"type":"session","sessionId":"source","threadId":"worker"},
                "objective":"Update docs","automatic":false,"maxP95Ms":1500,
                "destination":{"type":"session","projectId":null,"root":null,"team":{"teamId":"docs","revision":1}}
            })).unwrap(),
        );
        let mut evidence = WorkflowEvidence {
            version: "v1".into(),
            turn_id: ash_protocol::TurnId::new("turn").unwrap(),
            p95_ms: None,
            report: None,
        };
        let result = Source::Result(
            evidence.clone(),
            ash_protocol::ThreadId::new("root").unwrap(),
        );
        assert_eq!(view(&step, &Source::Waiting).status, Status::Waiting);
        assert_eq!(view(&step, &result).status, Status::Review);
        step.evidence = Some(evidence.clone());
        assert_eq!(view(&step, &result).status, Status::NeedsEvidence);
        evidence.p95_ms = Some(1501);
        step.evidence = Some(evidence.clone());
        assert_eq!(view(&step, &result).status, Status::NeedsEvidence);
        evidence.report = Some("bench/run-1".into());
        step.evidence = Some(evidence.clone());
        assert_eq!(view(&step, &result).status, Status::ThresholdMissed);
        evidence.p95_ms = Some(1500);
        step.evidence = Some(evidence.clone());
        assert_eq!(view(&step, &result).status, Status::Confirm);
        step.confirmed = true;
        assert_eq!(view(&step, &result).status, Status::Ready);
        evidence.version = "v2".into();
        assert_eq!(
            view(
                &step,
                &Source::Result(evidence, ash_protocol::ThreadId::new("root").unwrap())
            )
            .status,
            Status::Stale
        );
        step.target = Some(step.rule.source.clone());
        assert_eq!(view(&step, &result).status, Status::Dispatched);
        assert_eq!(view(&step, &Source::Waiting).status, Status::Reopened);
    }
}

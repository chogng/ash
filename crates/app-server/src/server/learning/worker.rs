use super::AppServer;
use super::LearningRuntime;
use super::UpdateBroker;
use ash_app_server_protocol::protocol::memory::MemoryChanged;
use ash_async_utils::CancellationToken;
use ash_core::LightweightModelService;
use ash_core::ThreadController;
use ash_core::ThreadSnapshot;
use ash_learning::*;
use ash_protocol::ModelRef;
use ash_protocol::ModelUsagePurpose;
use ash_protocol::SessionAccess;
use ash_protocol::SessionId;
use ash_protocol::ThreadItem;
use ash_protocol::TurnStatus;
use memories::MemoryReadMode;
use memories::MemoryWriteMode;
use memories_extension::MemoryScopeProvider;
use std::sync::Arc;
use std::time::Duration;

struct Execution<'a> {
    runtime: &'a LearningRuntime,
    threads: Arc<ThreadController>,
    session: SessionId,
    access: SessionAccess,
    model: ModelRef,
    stop: &'a CancellationToken,
    observed: Vec<i64>,
    // Both consent and the catalog must still match the snapshot sent for review.
    memory_revision: Option<(u64, u64)>,
}

impl AppServer {
    /// Keep the scheduler independent of directory lifetime. Only a claimed batch needs
    /// a profile host, model selection and access to the original Thread.
    pub(crate) async fn run_learning_queue(
        store: &LearningStore,
        updates: &UpdateBroker,
        stop: &CancellationToken,
        execute: impl for<'a> Fn(
            &'a mut LearningJob,
            &'a CancellationToken,
        ) -> futures::future::BoxFuture<'a, Result<(), Interruption>>
        + Send
        + Sync,
    ) {
        loop {
            let changed = store.changed();
            let delay = store.next_delay().await.unwrap_or(Duration::from_secs(60));
            tokio::select! {
                _ = stop.cancelled() => break,
                _ = changed => {
                    updates.publish_learning_changed();
                    continue;
                },
                _ = tokio::time::sleep(delay) => {}
            }
            let mut job = match store.claim(now_ms()).await {
                Ok(Some(job)) => job,
                Ok(None) => {
                    // A due request can resolve without a model call (empty queue or daily cap).
                    if delay < Duration::from_secs(60) {
                        updates.publish_learning_changed();
                    }
                    continue;
                }
                Err(error) => {
                    log::warn!("Learning queue unavailable: {error}");
                    tokio::select! {
                        _ = stop.cancelled() => break,
                        _ = tokio::time::sleep(Duration::from_secs(30)) => continue,
                    }
                }
            };
            updates.publish_learning_changed();
            if let Err(reason) = execute(&mut job, stop).await
                && let Err(error) = store.interrupt(&job, reason).await
            {
                log::warn!("Could not release Learning job: {error}");
            }
            updates.publish_learning_changed();
        }
    }

    pub(crate) async fn run_learning_job(
        &self,
        job: &mut LearningJob,
        stop: &CancellationToken,
    ) -> Result<(), Interruption> {
        self.learning
            .get()
            .ok_or(Interruption::Unavailable)?
            .run(job, stop)
            .await
    }
}

impl LearningRuntime {
    pub(super) fn start(self: &Arc<Self>) {
        let runtime = Arc::downgrade(self);
        let store = self.store.clone();
        let Some(updates) = self.updates.upgrade() else {
            return;
        };
        self.background.spawn(move |stop| async move {
            let token = stop.token();
            AppServer::run_learning_queue(&store, &updates, &token, move |job, stop| {
                let runtime = runtime.upgrade();
                Box::pin(async move {
                    runtime
                        .ok_or(Interruption::Unavailable)?
                        .run(job, stop)
                        .await
                })
            })
            .await;
        });
    }

    fn occupied(&self, job: &LearningJob) -> bool {
        self.observations
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .any(|work| work.space == job.space)
            || !job.manual
                && self.updates.upgrade().is_some_and(|u| {
                    job.items
                        .iter()
                        .any(|i| u.recap_presence.is_focused(&i.thread))
                })
    }

    pub(super) async fn run(
        &self,
        job: &mut LearningJob,
        stop: &CancellationToken,
    ) -> Result<(), Interruption> {
        if !self.active(&job.space).await {
            return Err(Interruption::Unavailable);
        }
        if self.occupied(job) || stop.is_cancelled() {
            return Err(Interruption::Busy);
        }
        let threads = self.threads.upgrade().ok_or(Interruption::Unavailable)?;
        let mut observations = Vec::new();
        let mut selected = None;
        let mut deferred = Vec::new();
        for item in &job.items {
            if self.space(&item.session).await.as_ref() != Some(&job.space) {
                continue;
            }
            let Ok(snapshot) = threads.read_thread(&item.thread).await else {
                continue;
            };
            if snapshot.session_id != item.session
                || snapshot.archived_at_unix_ms.is_some()
                || !snapshot.origin.is_root()
                || snapshot.sequence < item.sequence
            {
                continue;
            }
            if busy(&snapshot) {
                return Err(Interruption::Busy);
            }
            let Some(turn) = snapshot
                .turns
                .iter()
                .find(|t| t.turn_id == item.turn && t.status == TurnStatus::Completed)
            else {
                continue;
            };
            let Some(model) = turn.model.clone() else {
                continue;
            };
            let Some(observation) = observe(&snapshot, item) else {
                continue;
            };
            // Separate providers and models. Leave other tasks for their own batch.
            if let Some((_, _, prior)) = &selected {
                if prior != &model {
                    deferred.push(item.id);
                    continue;
                }
            } else {
                selected = Some((item.session.clone(), snapshot.access, model));
            }
            observations.push(observation);
        }
        job.items.retain(|i| !deferred.contains(&i.id));
        // A batch whose fresh tasks became ineligible cannot run on unrelated examples.
        if job.items.iter().any(|item| item.pending)
            && !job
                .items
                .iter()
                .any(|item| item.pending && observations.iter().any(|o| o.work == item.id))
        {
            selected = None;
        }
        let Some((session, access, model)) = selected else {
            self.store
                .finish(job, &LearningPlan::default(), 0)
                .await
                .map_err(|_| Interruption::Failed)?;
            return Ok(());
        };
        let mut execution = Execution {
            runtime: self,
            threads,
            session,
            access,
            model,
            stop,
            observed: observations.iter().map(|o| o.work).collect(),
            memory_revision: None,
        };
        let memories = execution.memory_snapshot(job).await;
        if !job.policy.organize && !job.policy.suggest_skills && memories.is_none() {
            // Revoking either permission also stops a memory-only batch already in the queue.
            return Err(Interruption::Unavailable);
        }
        let installed = if job.policy.suggest_skills
            && let Some(runtime) = self.skills.as_ref().and_then(|r| r.upgrade())
        {
            let catalog = runtime
                .list_context_for_session(&execution.session)
                .await
                .map_err(|_| Interruption::Failed)?;
            catalog
                .entries
                .iter()
                .filter(|e| !ash_skills::ManagedSkill::matches(e.catalog_entry.id()))
                .map(|e| {
                    let name = &e.catalog_entry.id().name;
                    if e.enablement == ash_config::SkillEnablement::Enabled {
                        format!(
                            "{name}: {}",
                            excerpt(e.catalog_entry.metadata().description(), 200)
                        )
                    } else {
                        format!("{name}: disabled")
                    }
                })
                .collect()
        } else {
            vec![]
        };
        let review = self
            .store
            .review(job, observations, memories, installed)
            .await
            .map_err(|_| Interruption::Failed)?;
        if review.is_empty() {
            self.store
                .finish(job, &LearningPlan::default(), 0)
                .await
                .map_err(|_| Interruption::Failed)?;
            return Ok(());
        }
        let output = execution
            .call(job, review.input(job), ORGANIZE_INSTRUCTIONS, 4096)
            .await?;
        let mut plan = review
            .plan(job, &output)
            .map_err(|_| Interruption::Failed)?;
        if let Some(experiment) = plan.experiment.take() {
            if job.remaining_calls < experiment.calls_required() {
                plan.defer_experiment(Interruption::Budget);
            } else {
                match execution.evaluate(job, &experiment).await {
                    Ok(evaluation) => plan.evaluation(evaluation),
                    Err(Interruption::Failed) if !job.skill_only => {
                        plan.defer_experiment(Interruption::Failed)
                    }
                    Err(Interruption::Budget) => plan.defer_experiment(Interruption::Budget),
                    Err(reason) => return Err(reason),
                }
            }
        }
        execution.revalidate(job).await?;
        let mut count = 0;
        for change in &plan.memories {
            if execution.save_memory(job, change).await? {
                count += 1;
            }
        }
        execution.revalidate(job).await?;
        self.store
            .finish(job, &plan, count)
            .await
            .map_err(|_| Interruption::Failed)?;
        Ok(())
    }
}

fn busy(thread: &ThreadSnapshot) -> bool {
    thread.turns.last().is_some_and(|turn| {
        !matches!(
            turn.status,
            TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted
        )
    })
}

/// Credit only a direct validation command with a completed exit status. Text that mentions
/// a test, a shell script, or a process that is still running is not validation evidence.
pub(super) fn check_command(arguments: &str) -> bool {
    let Ok(request) = serde_json::from_str::<ash_shell_command::ShellCommandRequest>(arguments)
    else {
        return false;
    };
    let program = request
        .program()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default();
    let program = program.strip_suffix(".exe").unwrap_or(program);
    let args = request.arguments();
    if args.iter().any(|arg| {
        matches!(
            arg.as_str(),
            "--help" | "--version" | "--list" | "--collect-only" | "--no-run" | "--dry-run"
        )
    }) {
        return false;
    }
    let first = args.first().map(String::as_str).unwrap_or_default();
    let second = args.get(1).map(String::as_str).unwrap_or_default();
    match program {
        "cargo" => {
            matches!(first, "test" | "check" | "clippy") || (first == "nextest" && second == "run")
        }
        "go" => matches!(first, "test" | "vet"),
        "pytest" | "jest" | "vitest" | "eslint" | "ruff" | "ctest" => true,
        "python" | "python3" => first == "-m" && matches!(second, "pytest" | "unittest"),
        "just" | "npm" | "bun" | "pnpm" | "yarn" | "make" => {
            let task = if first == "run" { second } else { first };
            matches!(task, "check" | "test" | "verify" | "typecheck" | "lint")
                || task.starts_with("test:")
        }
        _ => false,
    }
}

pub(super) fn check_exit(result: &str) -> Option<i64> {
    let result: serde_json::Value = serde_json::from_str(result).ok()?;
    if result["tool"] != "shell-command" {
        return None;
    }
    result["result"]["exit_code"].as_i64()
}

/// Keep the original user message, final public answer and subsequent user correction.
/// Tool arguments, process output, attachments, hidden reasoning and plans stay local.
fn observe(thread: &ThreadSnapshot, item: &WorkItem) -> Option<Observation> {
    let (answer_id, answer) = super::final_answer(thread, &item.turn)?;
    let mut observation = Observation {
        work: item.id,
        user_item: String::new(),
        user: String::new(),
        answer: String::new(),
        followup: String::new(),
        successful_checks: 0,
        failed_checks: 0,
    };
    let mut checks = Vec::new();
    for entry in &thread.items {
        if entry.turn_id() != &item.turn {
            if !observation.answer.is_empty()
                && let ThreadItem::UserMessage { text, .. } = entry
            {
                if item.followup.as_ref() == Some(entry.turn_id()) {
                    observation.followup = excerpt(text, 800);
                }
                break;
            }
            continue;
        }
        match entry {
            ThreadItem::UserMessage { item_id, text, .. } if observation.user_item.is_empty() => {
                observation.user = excerpt(text, 1600);
                observation.user_item = item_id.as_str().to_owned();
            }
            ThreadItem::AgentMessage { item_id, .. } if item_id.as_str() == answer_id => {
                observation.answer = excerpt(answer, 2000);
            }
            ThreadItem::ToolCall {
                name,
                arguments_json,
                tool_call_id,
                ..
            } => {
                if name.as_str() == "shell-command" && check_command(arguments_json) {
                    checks.push(tool_call_id);
                }
            }
            ThreadItem::ToolResult {
                tool_call_id,
                is_error,
                text,
                ..
            } if checks.contains(&tool_call_id) => {
                if *is_error {
                    observation.failed_checks += 1;
                } else if let Some(exit) = check_exit(text) {
                    if exit == 0 {
                        observation.successful_checks += 1;
                    } else {
                        observation.failed_checks += 1;
                    }
                }
            }
            _ => {}
        }
    }
    (!observation.user.is_empty() && !observation.answer.is_empty()).then_some(observation)
}

impl Execution<'_> {
    async fn memory_consent(&self, job: &LearningJob) -> Option<(memories::MemoryScope, u64)> {
        if !job.policy.maintain_memory {
            return None;
        }
        let scope = job.space.memory_scope()?;
        let item = job.items.iter().find(|w| self.observed.contains(&w.id))?;
        let scopes = self
            .runtime
            .scopes
            .automatic_scopes(&item.session, &item.thread)
            .await
            .ok()?;
        if !scopes.contains(&scope) {
            return None;
        }
        let policy = self.runtime.memories.as_ref()?.policy(&scope).await.ok()?;
        (policy.automatic_read == MemoryReadMode::FirstInvocation
            && policy.model_write == MemoryWriteMode::Enabled)
            .then_some((scope, policy.revision))
    }

    async fn memory_snapshot(&mut self, job: &LearningJob) -> Option<Vec<MemorySnapshot>> {
        let (scope, revision) = self.memory_consent(job).await?;
        let memories = self.runtime.memories.as_ref()?;
        let list = memories
            .list(memories::ListMemoriesRequest {
                scope: scope.clone(),
                limit: 12,
                cursor: None,
            })
            .await
            .ok()?;
        let mut snapshot = Vec::new();
        for summary in list.memories {
            let memory = memories
                .read(memories::ReadMemoryRequest {
                    scope: scope.clone(),
                    memory_id: summary.memory_id,
                })
                .await
                .ok()?;
            if let Some(record) = MemorySnapshot::from_memory(&memory).ok()? {
                snapshot.push(record);
            }
        }
        self.memory_revision = Some((revision, list.catalog_revision));
        Some(snapshot)
    }

    async fn memory_unchanged(&self, job: &LearningJob) -> bool {
        let Some((policy, catalog)) = self.memory_revision else {
            return true;
        };
        let Some((scope, revision)) = self.memory_consent(job).await else {
            return false;
        };
        let Some(memories) = self.runtime.memories.as_ref() else {
            return false;
        };
        policy == revision
            && memories
                .list(memories::ListMemoriesRequest {
                    scope,
                    limit: 1,
                    cursor: None,
                })
                .await
                .is_ok_and(|page| page.catalog_revision == catalog)
    }

    async fn save_memory(
        &mut self,
        job: &LearningJob,
        change: &MemoryChange,
    ) -> Result<bool, Interruption> {
        let (scope, revision) = self.memory_consent(job).await.ok_or(Interruption::Busy)?;
        let memories = self
            .runtime
            .memories
            .as_ref()
            .ok_or(Interruption::Unavailable)?;
        if Some(revision) != self.memory_revision.map(|r| r.0) {
            return Err(Interruption::Busy);
        }
        self.revalidate(job).await?;
        let command_id = change
            .command_id(&job.space)
            .map_err(|_| Interruption::Failed)?;
        let request = memories::SaveModelMemoryRequest {
            command_id,
            scope: scope.clone(),
            expected_revision: change.revision,
            title: change.title.clone(),
            body: change.body.clone(),
            session_id: change.source.session.clone(),
            thread_id: change.source.thread.clone(),
            turn_id: change.source.turn.clone(),
        };
        let saved = match memories.save_model_memory(request, self.stop).await {
            Ok(saved) => saved,
            Err(memories::MemoryError::Storage(_)) => return Err(Interruption::Failed),
            Err(
                memories::MemoryError::Cancelled(_)
                | memories::MemoryError::RevisionConflict { .. }
                | memories::MemoryError::StaleCursor { .. },
            ) => return Err(Interruption::Busy),
            // Respect deleted titles and user ownership. A rejected suggestion must
            // never be retried under a different title or a new command identity.
            Err(_) => return Ok(false),
        };
        self.memory_revision = Some((revision, saved.catalog_revision));
        if let Some(updates) = self.runtime.updates.upgrade() {
            updates.publish_memory_changed(MemoryChanged {
                scope,
                catalog_revision: saved.catalog_revision,
            });
        }
        Ok(true)
    }

    async fn revalidate(&self, job: &LearningJob) -> Result<(), Interruption> {
        if self.stop.is_cancelled()
            || self.runtime.occupied(job)
            || !self.runtime.store.valid(job).await.unwrap_or(false)
        {
            return Err(Interruption::Busy);
        }
        if !self.memory_unchanged(job).await {
            return Err(Interruption::Busy);
        }
        for item in job.items.iter().filter(|i| self.observed.contains(&i.id)) {
            if self.runtime.space(&item.session).await.as_ref() != Some(&job.space) {
                return Err(Interruption::Busy);
            }
            let snapshot = self
                .threads
                .read_thread(&item.thread)
                .await
                .map_err(|_| Interruption::Busy)?;
            if busy(&snapshot)
                || snapshot.archived_at_unix_ms.is_some()
                || snapshot.session_id != item.session
                || !snapshot.turns.iter().any(|t| {
                    t.turn_id == item.turn
                        && t.status == TurnStatus::Completed
                        && t.model.as_ref() == Some(&self.model)
                })
            {
                return Err(Interruption::Busy);
            }
        }
        Ok(())
    }

    async fn call(
        &self,
        job: &mut LearningJob,
        input: String,
        instructions: &str,
        limit: u32,
    ) -> Result<String, Interruption> {
        self.revalidate(job).await?;
        if !self
            .runtime
            .store
            .reserve_call(job)
            .await
            .map_err(|_| Interruption::Failed)?
        {
            return Err(Interruption::Budget);
        }
        let source = self.stop.child_source();
        let cancellation = source.token();
        let service =
            LightweightModelService::new(self.runtime.model.as_ref(), self.model.clone(), None);
        let request = service.generate(
            &self.threads,
            (&self.session, self.access),
            ModelUsagePurpose::Dreaming,
            input,
            instructions,
            limit,
            &cancellation,
        );
        let timed =
            self.runtime
                .background
                .with_deadline(&source, Duration::from_secs(90), request);
        let hard_stop = tokio::time::sleep(Duration::from_secs(95));
        tokio::pin!(timed, hard_stop);
        loop {
            tokio::select! {
                result = &mut timed => return result.ok().flatten().ok_or(Interruption::Failed),
                _ = self.stop.cancelled() => {
                    source.cancel();
                    return Err(Interruption::Busy);
                },
                _ = &mut hard_stop => {
                    source.cancel();
                    return Err(Interruption::Failed);
                },
                _ = self.runtime.store.changed() => {},
                _ = tokio::time::sleep(Duration::from_secs(2)) => {},
            }
            if self.runtime.occupied(job)
                || !self.runtime.store.valid(job).await.unwrap_or(false)
                || !self.runtime.active(&job.space).await
                || !self.memory_unchanged(job).await
            {
                source.cancel();
                let _ = tokio::time::timeout(Duration::from_secs(3), &mut timed).await;
                return Err(Interruption::Busy);
            }
        }
    }

    async fn evaluate(
        &self,
        job: &mut LearningJob,
        experiment: &SkillExperiment,
    ) -> Result<LearningEvaluation, Interruption> {
        let mut answers = Vec::new();
        for input in experiment.trial_inputs() {
            let output = self.call(job, input, TRIAL_INSTRUCTIONS, 2400).await?;
            answers.push(
                experiment
                    .parse_trial(&output)
                    .map_err(|_| Interruption::Failed)?,
            );
        }
        let grading = experiment
            .grading_input(&answers)
            .map_err(|_| Interruption::Failed)?;
        let output = self.call(job, grading, GRADING_INSTRUCTIONS, 2000).await?;
        experiment
            .grade(
                format!(
                    "{}/{}",
                    self.model.provider.as_str(),
                    self.model.model.as_str()
                ),
                &answers,
                &output,
            )
            .map_err(|_| Interruption::Failed)
    }
}

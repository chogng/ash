use super::AppServer;
use super::operations::ThreadMutation;
use super::operations::TurnInstructionSelection;
use super::operations::TurnModelSelection;
use super::operations::TurnToolModeSelection;
use super::team_operations::team_task_prompt;
use ash_app_server_protocol::protocol::turn::InputItem;
use ash_async_utils::CancellationToken;
use ash_protocol::CommandId;
use ash_protocol::SymphonyControl;
use ash_protocol::SymphonyTaskStatus;
use ash_protocol::TurnStatus;
use ash_symphony::DispatchWorkspace;
use ash_symphony::Job;
use ash_symphony::Observation;
use ash_symphony::Review;
use ash_teams::Team;
use ash_teams::TeamRun;
use ash_teams::TeamRunRequest;
use ash_teams::TeamStatus;
use core_api::AgentRuntime;
use core_api::CoreError;
use core_api::StartThreadRequest;
use core_api::ThreadWorktreeBinder;
use core_api::ThreadWorktreeBindingRequest;
use std::path::Path;
use std::time::Duration;

enum Assignment {
    Individual,
    Start(Team),
    Resume(TeamRun),
}

impl AppServer {
    // Resolve the project only on first dispatch. Retries, continuations and host
    // restarts use the committed run, even after the roster or project changes.
    async fn symphony_assignment(&self, job: &Job) -> Result<Assignment, String> {
        let Some(project_id) = job.project_id.clone() else {
            return Ok(Assignment::Individual);
        };
        let teams = self.teams.clone().ok_or("Team service is unavailable")?;
        if let Some((_, run)) = teams
            .read_run_command(&command("team", &job.id, 0)?)
            .await
            .map_err(|error| error.to_string())?
        {
            return Ok(Assignment::Resume(run));
        }
        if job.session_id.is_some() {
            return Ok(Assignment::Individual);
        }
        let project = self
            .projects
            .clone()
            .map(ash_symphony::project_catalog::Catalog)
            .ok_or("Symphony project catalog is unavailable")?
            .read(&project_id)
            .map_err(|error| error.to_string())?;
        if project.archived {
            return Err("The Symphony project is archived".into());
        }
        let default_team = job
            .invocation
            .as_ref()
            .and_then(|input| input.issue_settings.team_id.clone());
        let Some(id) = project
            .details
            .issue_team_id
            .or(project.default_team_id)
            .or(default_team)
        else {
            return Ok(Assignment::Individual);
        };
        let team = teams.read(&id).await.map_err(|error| error.to_string())?;
        if team.status != TeamStatus::Active {
            return Err("The Symphony issue team is archived".into());
        }
        Ok(Assignment::Start(team))
    }

    pub(crate) async fn cleanup_terminal_symphony(
        &self,
        workflow: &ash_symphony::Workflow,
        issues: &[ash_symphony::Issue],
        cancellation: &CancellationToken,
    ) -> Result<(), String> {
        let Some(root) = workflow.workspace_root.as_deref().map(Path::new) else {
            return Ok(());
        };
        let Some(runtime) = &self.git_turn_changes else {
            return Ok(());
        };
        let jobs = self
            .symphony
            .as_ref()
            .ok_or("Symphony store is unavailable")?
            .jobs()
            .map_err(|error| error.to_string())?;
        for issue in issues.iter().filter(|issue| workflow.terminal(issue)) {
            // Known jobs first stop their accepted Turn and then clean up through the durable job.
            // This path covers terminal directories left behind before this host's first snapshot.
            if jobs
                .iter()
                .any(|job| job.issue.identifier == issue.identifier)
            {
                continue;
            }
            let directory = root.join(workspace_key(&issue.identifier));
            if !directory.is_dir() {
                continue;
            }
            cancellation.check().map_err(|error| error.to_string())?;
            if let Err(error) = self
                .symphony_hook_at(
                    &directory,
                    workflow,
                    "before_remove",
                    workflow.hooks.before_remove.as_deref(),
                    cancellation,
                )
                .await
            {
                eprintln!(
                    "Symphony startup before_remove issue={} error={error}",
                    issue.identifier
                );
            }
            if let Err(error) = runtime
                .dirs
                .worktrees
                .remove_prepared_directory(root, &directory)
            {
                eprintln!(
                    "Symphony terminal cleanup issue={} error={error}",
                    issue.identifier
                );
            }
        }
        Ok(())
    }

    pub(crate) async fn cleanup_symphony(
        &self,
        job: &Job,
        cancellation: &CancellationToken,
    ) -> Result<(), String> {
        let store = self
            .symphony
            .as_ref()
            .ok_or("Symphony store is unavailable")?;
        // A workflow edit cannot transfer ownership of an existing Thread directory.
        let Some(root) = job.workspace_root.as_deref().map(Path::new) else {
            return store.cleaned(&job.id).map_err(|error| error.to_string());
        };
        let runtime = self
            .git_turn_changes
            .as_ref()
            .ok_or("Symphony requires directory services")?;
        if let Some(thread) = &job.thread_id
            && runtime.binding(thread).is_some()
        {
            if let Err(error) = self
                .symphony_hook(thread, job, "before_remove", cancellation)
                .await
            {
                eprintln!(
                    "Symphony before_remove issue={} error={error}",
                    job.issue.identifier
                );
            }
            runtime.cleanup_workflow_thread(thread).await?;
        } else {
            let directory = root.join(workspace_key(&job.issue.identifier));
            if directory.is_dir() {
                let workflow = store
                    .workflow(&job.workflow_id)
                    .map_err(|error| error.to_string())?;
                if let Err(error) = self
                    .symphony_hook_at(
                        &directory,
                        &workflow,
                        "before_remove",
                        workflow.hooks.before_remove.as_deref(),
                        cancellation,
                    )
                    .await
                {
                    eprintln!(
                        "Symphony before_remove issue={} error={error}",
                        job.issue.identifier
                    );
                }
            }
            runtime
                .dirs
                .worktrees
                .remove_prepared_directory(root, &directory)
                .map_err(|error| error.to_string())?;
        }
        store.cleaned(&job.id).map_err(|error| error.to_string())
    }

    /// Read only PRs already linked to this session. A GitHub issue cannot route
    /// a worker to a different repository through a link in the issue body.
    pub(crate) async fn review_symphony(
        &self,
        job: &Job,
        workflow: &ash_symphony::Workflow,
        cancellation: &CancellationToken,
    ) -> Result<Review, String> {
        let (Some(history), Some(session), Some(thread)) =
            (&self.history_store, &job.session_id, &job.thread_id)
        else {
            return Ok(Review::Detached);
        };
        let root = ash_protocol::ThreadId::new(session.as_str()).map_err(|e| e.to_string())?;
        let links = async || {
            history
                .list_pull_requests(&root)
                .await
                .map_err(|e| e.to_string())
        };
        let references = links().await?;
        if references.is_empty() {
            return Ok(Review::Detached);
        }
        let snapshot = self
            .agent_runtime()
            .read_thread(thread)
            .await
            .map_err(|e| e.to_string())?;
        if snapshot.archived_at_unix_ms.is_some() || snapshot.session_id != *session {
            return Ok(Review::Detached);
        }
        if let Some(project) = &job.project_id
            && let Some(catalog) = self
                .projects
                .clone()
                .map(ash_symphony::project_catalog::Catalog)
            && catalog.read(project).map_err(|e| e.to_string())?.archived
        {
            return Ok(Review::Detached);
        }
        let client = self
            .github_client(cancellation)
            .await
            .map_err(|e| e.to_string())?;
        let automations = match self.automation_processor.store() {
            Some(store) => store.list().await.map_err(|e| e.to_string())?,
            None => Vec::new(),
        };
        let mut result = Review::Detached;
        for link in &references {
            let (repository, number, _, artifact, _) = link;
            if !repository
                .host
                .eq_ignore_ascii_case(&client.authorization().host)
                || matches!(&workflow.tracker, ash_symphony::Tracker::Github { repo }
                    if !repo.eq_ignore_ascii_case(&format!("{}/{}", repository.owner, repository.name)))
            {
                continue;
            }
            // An explicit PR automation in this session owns follow-up for its target.
            if automations.iter().any(|plan| {
                plan.status == ash_protocol::AutomationStatus::Enabled
                    && matches!(&plan.definition.session, ash_protocol::AutomationSession::Continue { session_id, .. } if session_id == session)
                    && matches!(&plan.definition.condition, Some(ash_protocol::AutomationCondition::GitHubChecks {
                        host, owner, repository: name, number: target, ..
                    }) if target == number && host.eq_ignore_ascii_case(&repository.host)
                        && owner.eq_ignore_ascii_case(&repository.owner) && name.eq_ignore_ascii_case(&repository.name))
            }) {
                result = Review::Waiting;
                continue;
            }
            let feedback = async {
                tokio::time::timeout(
                    Duration::from_secs(30),
                    client.pull_request_feedback(repository, *number),
                )
                .await
            }
            .await
            .map_err(|_| "PR review timed out".to_owned())?
            .map_err(|e| e.to_string())?;
            match feedback {
                github::PullRequestFollowUp::Closed => continue,
                github::PullRequestFollowUp::Failed { head, context } => {
                    // Pin the observation to the account, link generation and revision.
                    let key = ash_protocol::ContentDigest::sha256(
                        &serde_json::to_vec(&(
                            client.authorization(),
                            repository,
                            number,
                            artifact,
                            head,
                            &context,
                        ))
                        .map_err(|e| e.to_string())?,
                    )
                    .to_string();
                    if job
                        .rework_key()
                        .map_or_else(|| !job.handled_review(&key), |expected| key == expected)
                        && links().await?.contains(link)
                    {
                        client
                            .validate_authorization()
                            .await
                            .map_err(|e| e.to_string())?;
                        return Ok(Review::Changes { key, context });
                    }
                }
                github::PullRequestFollowUp::Waiting
                | github::PullRequestFollowUp::WaitingFor { .. }
                | github::PullRequestFollowUp::MergeReady { .. } => {}
            }
            result = Review::Waiting;
        }
        Ok(result)
    }

    pub(crate) async fn advance_symphony(
        &self,
        original: &Job,
        cancellation: &CancellationToken,
    ) -> Result<Observation, String> {
        let store = self
            .symphony
            .as_ref()
            .ok_or("Symphony store is unavailable")?;
        let mut job = store.job(&original.id).map_err(|error| error.to_string())?;
        if job.desired == SymphonyControl::Run
            && !job.issue.local
            && job.invocation.as_ref().is_some_and(|input| !input.prepared)
        {
            let workflow = store
                .workflow(&job.workflow_id)
                .map_err(|error| error.to_string())?;
            match self
                .symphony_tracker_processor()
                .refresh_symphony(&workflow, &job.issue.id, cancellation)
                .await
            {
                Ok(issue) => {
                    job = store
                        .revalidate(&job, issue)
                        .map_err(|error| error.to_string())?;
                }
                Err(error) => {
                    return Ok(Observation {
                        status: SymphonyTaskStatus::Retrying,
                        session_id: job.session_id,
                        thread_id: job.thread_id,
                        turn_id: job.turn_id,
                        error: Some(error),
                    });
                }
            }
        }
        let invocation = job
            .invocation
            .as_ref()
            .ok_or("Symphony invocation is missing")?;
        let mut observed = Observation {
            status: SymphonyTaskStatus::Starting,
            session_id: job.session_id.clone(),
            thread_id: job.thread_id.clone(),
            turn_id: job.turn_id.clone(),
            error: None,
        };
        let turn_command = command(&format!("turn-{}", job.turn_number), &job.id, job.attempt)?;
        let session_command = command("session", &job.id, 0)?;
        cancellation.check().map_err(|error| error.to_string())?;
        let assignment = if job.desired == SymphonyControl::Run && job.turn_id.is_none() {
            match self.symphony_assignment(&job).await {
                Ok(assignment) => assignment,
                Err(error) => {
                    observed.status = SymphonyTaskStatus::Retrying;
                    observed.error = Some(error);
                    return Ok(observed);
                }
            }
        } else {
            Assignment::Individual
        };
        // Core runs this hook before committing a new Thread. Resuming a Thread skips it.
        let binder = SymphonyBinder {
            server: self,
            job: &job,
            workflow: &invocation.workflow,
            workspace: invocation.workspace(),
            cancellation,
        };
        let snapshot = match &job.thread_id {
            Some(id) => self
                .agent_runtime()
                .read_thread(id)
                .await
                .map_err(|error| error.to_string())?,
            None => match self
                .agent_runtime()
                .read_started_thread(&session_command)
                .await
                .map_err(|error| error.to_string())?
            {
                Some(snapshot) => snapshot,
                None if job.desired != SymphonyControl::Run => {
                    observed.status = SymphonyTaskStatus::Paused;
                    return Ok(observed);
                }
                None => {
                    let (agent_id, agent) = match &assignment {
                        Assignment::Start(team) => {
                            let lead = team
                                .members
                                .get(&team.coordinator_id)
                                .ok_or("Symphony team lead is missing")?;
                            let agent = match self.resolve_root_agent(&lead.role).await {
                                Ok(agent) => agent,
                                Err(error) => {
                                    observed.status = SymphonyTaskStatus::Retrying;
                                    observed.error = Some(error.to_string());
                                    return Ok(observed);
                                }
                            };
                            (Some(lead.agent_id.clone()), agent)
                        }
                        Assignment::Resume(_) => {
                            return Err("Symphony team session is missing".into());
                        }
                        Assignment::Individual => (None, None),
                    };
                    match self
                        .threads
                        .start_thread(
                            &binder,
                            StartThreadRequest {
                                access: ash_protocol::SessionAccess::Workspace,
                                command_id: session_command.clone(),
                                title: job.issue.title.clone(),
                                branch_name: None,
                                worktree_start: None,
                                agent_id,
                                agent,
                                execution_target: Some(
                                    ash_protocol::SessionExecutionTarget::Local {
                                        root: invocation.workflow.directory.clone().into(),
                                    },
                                ),
                            },
                        )
                        .await
                        .map(Into::<core_api::ThreadView>::into)
                    {
                        Ok(snapshot) => snapshot,
                        Err(error) => match self
                            .agent_runtime()
                            .read_started_thread(&session_command)
                            .await
                            .map_err(|error| error.to_string())?
                        {
                            Some(snapshot) => snapshot,
                            None => {
                                observed.status = SymphonyTaskStatus::Retrying;
                                observed.error = Some(error.to_string());
                                return Ok(observed);
                            }
                        },
                    }
                }
            },
        };
        let team_run = match assignment {
            Assignment::Individual => None,
            Assignment::Resume(run) => {
                if run.session_id != snapshot.session_id
                    || run.coordinator_thread_id != snapshot.thread_id
                {
                    return Err("Symphony team run belongs to a different session".into());
                }
                Some(run)
            }
            Assignment::Start(team) => {
                // A crash can leave only the session receipt. Never attach a new
                // coordinator to the previous lead's already-created Thread.
                if snapshot.agent_id != team.coordinator_id {
                    observed.status = SymphonyTaskStatus::Retrying;
                    observed.error = Some("Symphony team lead changed during dispatch".into());
                    return Ok(observed);
                }
                let request = TeamRunRequest {
                    command_id: command("team", &job.id, 0)?,
                    run_id: ash_protocol::TeamRunId::new(format!("symphony:{}", job.id))
                        .map_err(|error| error.to_string())?,
                    team_id: team.team_id,
                    expected_team_revision: team.revision,
                    session_id: snapshot.session_id.clone(),
                    coordinator_thread_id: snapshot.thread_id.clone(),
                    objective: format!("{} · {}", job.issue.identifier, job.issue.title),
                };
                let (run, _) = self
                    .teams
                    .as_ref()
                    .ok_or("Team service is unavailable")?
                    .start_run(&request)
                    .await
                    .map_err(|error| error.to_string())?;
                Some(run)
            }
        };
        observed.session_id = Some(snapshot.session_id.clone());
        observed.thread_id = Some(snapshot.thread_id.clone());
        // Only hook-populated directories live outside the normal Thread recovery index.
        if let Some(root) = &job.workspace_root {
            binder
                .bind_issue_directory(&snapshot.thread_id, Path::new(root))
                .await
                .map_err(|error| error.to_string())?;
        }
        self.bind_session_runtime(&snapshot.session_id)
            .map_err(|error| error.to_string())?;
        if job.session_id.as_ref() != Some(&snapshot.session_id) {
            // The scheduler creates Sessions outside the foreground Session RPC.
            self.updates.publish_session_changed(&snapshot.session_id);
        }
        let accepted = self
            .agent_runtime()
            .accepted_turn(&snapshot.thread_id, &turn_command)
            .await
            .map_err(|error| error.to_string())?;
        if accepted.is_none() {
            if job.desired != SymphonyControl::Run {
                observed.status = SymphonyTaskStatus::Paused;
                return Ok(observed);
            }
            if job.rework_key().is_some() && job.turn_number == 1 {
                // An accepted turn is reconciled above even after a link is removed.
                // An unaccepted turn must still have current, actionable feedback.
                match self
                    .review_symphony(&job, &invocation.workflow, cancellation)
                    .await
                {
                    Ok(Review::Changes { .. })
                        if store.rework_enabled(&job).map_err(|e| e.to_string())? => {}
                    Ok(_) => {
                        observed.status = SymphonyTaskStatus::Completed;
                        return Ok(observed);
                    }
                    Err(error) => {
                        observed.status = SymphonyTaskStatus::Retrying;
                        observed.error = Some(error);
                        return Ok(observed);
                    }
                }
            }
            if !invocation.prepared {
                let prepared = async {
                    if !job.setup_done
                        && job.workspace_root.is_none()
                        && matches!(binder.workspace, DispatchWorkspace::Worktree)
                    {
                        self.symphony_hook(&snapshot.thread_id, &job, "after_create", cancellation)
                            .await?;
                    }
                    if !job.worker_prepared {
                        self.symphony_hook(&snapshot.thread_id, &job, "before_run", cancellation)
                            .await?;
                    }
                    store
                        .prepared(
                            &job,
                            snapshot.session_id.clone(),
                            snapshot.thread_id.clone(),
                        )
                        .map_err(|error| error.to_string())
                }
                .await;
                if let Err(error) = prepared {
                    let _ = self
                        .symphony_hook(&snapshot.thread_id, &job, "after_run", cancellation)
                        .await;
                    observed.status = SymphonyTaskStatus::Retrying;
                    observed.error = Some(error);
                    return Ok(observed);
                }
            }
            // A pause racing preparation wins before submission; an accepted Turn is stopped below.
            if store
                .job(&job.id)
                .map_err(|error| error.to_string())?
                .desired
                != SymphonyControl::Run
            {
                observed.status = SymphonyTaskStatus::Paused;
                return Ok(observed);
            }
            cancellation.check().map_err(|error| error.to_string())?;
            let (model, reasoning_effort) = invocation
                .workflow
                .codex
                .model_selection()
                .map_err(|error| error.to_string())?;
            let model_selection = if let Some(model) = model {
                let current = self
                    .model_catalog
                    .configured_default()
                    .await
                    .map_err(|error| error.to_string())?;
                let matching: Vec<_> = self
                    .model_catalog
                    .list()
                    .await
                    .map_err(|error| error.to_string())?
                    .into_iter()
                    .filter(|entry| entry.model.model.as_str() == model)
                    .map(|entry| entry.model)
                    .collect();
                let selected = current
                    .filter(|current| matching.contains(current))
                    .or_else(|| (matching.len() == 1).then(|| matching[0].clone()))
                    .ok_or("Select an unambiguous Ash connection for the workflow model")?;
                TurnModelSelection::Explicit(selected)
            } else {
                TurnModelSelection::Current
            };
            let approval_mode = match invocation.workflow.codex.approval_policy.as_str() {
                Some("never") => ash_protocol::ApprovalMode::Auto,
                Some("on-request" | "untrusted" | "on-failure") => {
                    ash_protocol::ApprovalMode::Manual
                }
                _ => match invocation.workflow.approval_mode {
                    Some(mode) => mode,
                    None => self
                        .agent_processor()
                        .default_approval_mode()
                        .map_err(|error| error.to_string())?,
                },
            };
            let mutation = ThreadMutation {
                window: None,
                ide_window_id: None,
                connection_id: None,
                command_id: turn_command.clone(),
                session_id: snapshot.session_id.clone(),
                expected_sequence: snapshot.sequence,
            };
            let started = if job.planning() || team_run.is_some() {
                let prompt = match team_run {
                    Some(run) => team_task_prompt(&run, &invocation.prompt)
                        .map_err(|error| error.to_string())?,
                    None => invocation.prompt.clone(),
                };
                // Use Core's enforced analysis mode, including for delegated planning work.
                let execution = if job.planning() {
                    ash_protocol::TaskExecution::Plan
                } else {
                    ash_protocol::TaskExecution::Swarm
                };
                match self
                    .resolve_turn_approval_mode(&snapshot.session_id, Some(approval_mode))
                    .await
                {
                    Ok(mode) => {
                        self.agent_processor()
                            .start_agent_turn_request(
                                mutation,
                                snapshot.thread_id.clone(),
                                mode,
                                execution,
                                TurnToolModeSelection::ConfiguredDefault,
                                vec![ash_protocol::UserInput::Text { text: prompt }],
                                ash_protocol::TurnKind::Coding,
                                TurnInstructionSelection::TaskCommand,
                                model_selection,
                                reasoning_effort,
                            )
                            .await
                    }
                    Err(error) => Err(error),
                }
            } else {
                self.agent_processor()
                    .start_turn_request(
                        mutation,
                        snapshot.thread_id.clone(),
                        Some(approval_mode),
                        model_selection,
                        reasoning_effort,
                        None,
                        ash_protocol::CommandInterpretation::Product,
                        vec![InputItem::Text {
                            text: invocation.prompt.clone(),
                        }],
                    )
                    .await
            };
            if self
                .agent_runtime()
                .accepted_turn(&snapshot.thread_id, &turn_command)
                .await
                .map_err(|error| error.to_string())?
                .is_none()
            {
                match started {
                    Ok(_) => return Err("Accepted Symphony Turn is not yet observable".into()),
                    Err(error) => {
                        observed.status = SymphonyTaskStatus::Retrying;
                        observed.error = Some(error.to_string());
                        return Ok(observed);
                    }
                }
            }
        }
        let snapshot = self
            .agent_runtime()
            .read_thread(&snapshot.thread_id)
            .await
            .map_err(|error| error.to_string())?;
        let turn_id = self
            .agent_runtime()
            .accepted_turn(&snapshot.thread_id, &turn_command)
            .await
            .map_err(|error| error.to_string())?
            .ok_or("Symphony Turn receipt is missing")?;
        let turn = snapshot
            .turns
            .iter()
            .find(|turn| turn.turn_id == turn_id)
            .ok_or("Symphony Turn is missing")?;
        observed.turn_id = Some(turn_id.clone());
        observed.status = match turn.status {
            TurnStatus::Created | TurnStatus::Running => SymphonyTaskStatus::Running,
            TurnStatus::WaitingForApproval
            | TurnStatus::WaitingForUserInput
            | TurnStatus::WaitingForCapability => SymphonyTaskStatus::Blocked,
            TurnStatus::Cancelling => SymphonyTaskStatus::Stopping,
            TurnStatus::Completed => job.after_turn(turn.plan.as_ref()),
            TurnStatus::Failed => SymphonyTaskStatus::Retrying,
            TurnStatus::Interrupted => SymphonyTaskStatus::Paused,
        };
        if turn.status == TurnStatus::Completed && observed.status == SymphonyTaskStatus::Paused {
            observed.error = Some("symphony.planUnfinished".into());
        }
        if turn.started_at_unix_ms.is_some_and(|started| {
            ash_symphony::now().saturating_sub(started) > invocation.workflow.codex.turn_timeout_ms
        }) && !matches!(
            turn.status,
            TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted
        ) {
            store.timed_out(&job).map_err(|error| error.to_string())?;
        }
        let stalled = if matches!(
            turn.status,
            TurnStatus::Created
                | TurnStatus::Running
                | TurnStatus::WaitingForApproval
                | TurnStatus::WaitingForUserInput
                | TurnStatus::WaitingForCapability
        ) {
            store
                .stalled(
                    &job,
                    snapshot.sequence,
                    observed.status == SymphonyTaskStatus::Blocked,
                    ash_symphony::now(),
                )
                .map_err(|error| error.to_string())?
        } else {
            job.timing_out
        };
        if matches!(
            turn.status,
            TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted
        ) {
            let current_workflow = store
                .workflow(&job.workflow_id)
                .map_err(|error| error.to_string())?;
            let mut completed_job = store.job(&job.id).map_err(|error| error.to_string())?;
            if turn.status == TurnStatus::Completed
                && !job.issue.local
                && job.desired == SymphonyControl::Run
            {
                match self
                    .symphony_tracker_processor()
                    .refresh_symphony(&current_workflow, &job.issue.id, cancellation)
                    .await
                {
                    Ok(issue) => {
                        completed_job = store
                            .revalidate(&job, issue)
                            .map_err(|error| error.to_string())?;
                    }
                    Err(error) => {
                        observed.status = SymphonyTaskStatus::Retrying;
                        observed.error = Some(error);
                    }
                }
            }
            observed.error = observed.error.or_else(|| {
                if stalled {
                    Some("Turn stopped after its workflow progress timeout".into())
                } else {
                    turn.failure.as_ref().map(|error| error.message.clone())
                }
            });
            if stalled {
                observed.status = SymphonyTaskStatus::Retrying;
            }
            if (observed.status != SymphonyTaskStatus::Pending
                || completed_job.desired != SymphonyControl::Run)
                && let Err(error) = self
                    .symphony_hook(&snapshot.thread_id, &job, "after_run", cancellation)
                    .await
            {
                // Upstream cleanup hooks log failures without changing the worker outcome.
                eprintln!(
                    "Symphony after_run issue={} error={error}",
                    job.issue.identifier
                );
            }
        } else if (job.desired != SymphonyControl::Run || stalled)
            && turn.status != TurnStatus::Cancelling
        {
            self.agent_processor()
                .interrupt_turn_request(
                    ThreadMutation {
                        window: None,
                        ide_window_id: None,
                        connection_id: None,
                        command_id: command(
                            &format!("stop-{}", job.turn_number),
                            &job.id,
                            job.attempt,
                        )?,
                        session_id: snapshot.session_id,
                        expected_sequence: snapshot.sequence,
                    },
                    snapshot.thread_id,
                    turn_id,
                )
                .await
                .map_err(|error| error.to_string())?;
            observed.status = SymphonyTaskStatus::Stopping;
        }
        Ok(observed)
    }

    async fn symphony_hook(
        &self,
        thread: &ash_protocol::ThreadId,
        job: &Job,
        name: &str,
        cancellation: &CancellationToken,
    ) -> Result<(), String> {
        // Reloads affect future hook executions, including the cleanup of an accepted batch.
        let workflow = self
            .symphony
            .as_ref()
            .ok_or("Symphony store is unavailable")?
            .workflow(&job.workflow_id)
            .map_err(|error| error.to_string())?;
        let script = match name {
            "after_create" => workflow.hooks.after_create.as_deref(),
            "before_run" => workflow.hooks.before_run.as_deref(),
            "after_run" => workflow.hooks.after_run.as_deref(),
            "before_remove" => workflow.hooks.before_remove.as_deref(),
            _ => return Err("Unknown Symphony hook".into()),
        };
        if script.is_none_or(|script| script.trim().is_empty()) {
            return Ok(());
        }
        let binding = self
            .git_turn_changes
            .as_ref()
            .and_then(|runtime| runtime.binding(thread))
            .ok_or("Symphony requires an isolated Thread directory for hooks")?;
        self.symphony_hook_at(binding.dir(), &workflow, name, script, cancellation)
            .await
    }

    async fn symphony_hook_at(
        &self,
        directory: &std::path::Path,
        workflow: &ash_symphony::Workflow,
        name: &str,
        script: Option<&str>,
        cancellation: &CancellationToken,
    ) -> Result<(), String> {
        let Some(script) = script.filter(|script| !script.trim().is_empty()) else {
            return Ok(());
        };
        let source = std::path::Path::new(&workflow.directory);
        if directory == source {
            return Err("Symphony hooks cannot run in the source directory".into());
        }
        let dir = ash_file_access::Dir::open_local(directory).map_err(|error| error.to_string())?;
        let hook = ash_config::HookConfig {
            id: ash_config::HookId::new(format!("user:hook:symphony-{}", name.replace('_', "-")))
                .map_err(|error| error.to_string())?,
            event: ash_protocol::HookEvent::Setup,
            matcher: Default::default(),
            enablement: ash_config::HookEnablement::Enabled,
            claude_pre_tool_use: None,
            action: ash_config::HookAction::Process {
                program: "bash".into(),
                args: vec!["-lc".into(), script.into()],
            },
        };
        let hooks = self
            .local_hook_runtime()
            .ok_or("Hook runtime is unavailable")?;
        let output = hooks
            .execute_process(
                &hook,
                dir,
                Duration::from_millis(workflow.hooks.timeout_ms.unwrap_or(60_000)),
                cancellation,
            )
            .await
            .map_err(|error| error.to_string())?;
        if output.exit_code != Some(0) {
            return Err(format!("Symphony {name} hook exited unsuccessfully"));
        }
        Ok(())
    }
}

fn command(action: &str, id: &str, attempt: u32) -> Result<CommandId, String> {
    CommandId::new(format!("symphony-{action}-{id}-{attempt}")).map_err(|error| error.to_string())
}

fn workspace_key(identifier: &str) -> String {
    let safe: String = identifier
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || "._-".contains(character) {
                character
            } else {
                '_'
            }
        })
        .collect();
    if safe == identifier && safe != "." && safe != ".." {
        safe
    } else {
        let hash = ash_protocol::ContentDigest::sha256(identifier.as_bytes()).to_string();
        format!(
            "{safe}--{}",
            &hash.strip_prefix("sha256:").unwrap_or(&hash)[..16]
        )
    }
}

struct SymphonyBinder<'a> {
    server: &'a AppServer,
    job: &'a Job,
    workflow: &'a ash_symphony::Workflow,
    workspace: DispatchWorkspace<'a>,
    cancellation: &'a CancellationToken,
}

impl ThreadWorktreeBinder for SymphonyBinder<'_> {
    fn provision<'a>(
        &'a self,
        request: &'a ThreadWorktreeBindingRequest,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<(), CoreError>> + Send + 'a>> {
        Box::pin(async move {
            match self.workspace {
                DispatchWorkspace::Worktree => {
                    self.server.thread_worktree_binder.provision(request).await
                }
                DispatchWorkspace::Project(path) => {
                    self.server
                        .git_turn_changes
                        .as_ref()
                        .ok_or_else(|| {
                            CoreError::InvalidInput("Symphony requires directory services".into())
                        })?
                        .bind_project_directory(&request.thread_id, path)
                        .await
                }
                DispatchWorkspace::IssueDirectory(root) => {
                    self.bind_issue_directory(&request.thread_id, root).await
                }
            }
        })
    }
}

impl SymphonyBinder<'_> {
    async fn bind_issue_directory(
        &self,
        thread: &ash_protocol::ThreadId,
        root: &Path,
    ) -> Result<(), CoreError> {
        let runtime = self.server.git_turn_changes.as_ref().ok_or_else(|| {
            CoreError::InvalidInput("Symphony requires directory services".into())
        })?;
        if runtime.binding(thread).is_some() {
            return Ok(());
        }
        let (directory, created) = runtime
            .dirs
            .worktrees
            .prepare_directory(root, &workspace_key(&self.job.issue.identifier))
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        if created
            && let Err(error) = self
                .server
                .symphony_hook_at(
                    &directory,
                    self.workflow,
                    "after_create",
                    self.workflow.hooks.after_create.as_deref(),
                    self.cancellation,
                )
                .await
        {
            let _ = runtime
                .dirs
                .worktrees
                .remove_prepared_directory(root, &directory);
            return Err(CoreError::InvalidInput(error));
        }
        let binding = runtime
            .dirs
            .worktrees
            .adopt_directory(
                root,
                &directory,
                &runtime.dirs.root,
                runtime.dirs.id.as_str(),
                &worktree::ManagedDirOwner::Thread {
                    thread_id: thread.to_string(),
                },
            )
            .await
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        self.server
            .symphony
            .as_ref()
            .ok_or_else(|| CoreError::InvalidInput("Symphony store is unavailable".into()))?
            .bound_workspace(&self.job.id, root.to_string_lossy().into_owned())
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        runtime.bind_prepared_directory(thread, binding).await
    }
}

use super::AppServer;
use super::RpcError;
use super::automation_operations::error as automation_error;
use super::core_error;
use super::operations::{ThreadMutation, TurnModelSelection};
use ash_app_server_protocol::protocol::projects::ProjectChanged;
use ash_app_server_protocol::protocol::turn::InputItem;
use ash_projects::ProjectCommand;
use ash_projects::ProjectCommandDisposition;
use ash_projects::ProjectCommandRequest;
use ash_protocol::AutomationRun;
use ash_protocol::AutomationRunStatus;
use ash_protocol::AutomationSession;
use ash_protocol::CommandId;
use ash_protocol::ContentDigest;
use ash_protocol::SessionAccess;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::TurnStatus;
use ash_protocol::UnixMillis;
use core_api::AgentRuntime;
use core_api::CoreError;
use core_api::StartThreadRequest;
use thread_store::ThreadEventPrecondition;

impl AppServer {
    /// Called after archiving has committed the Session's terminal events and before deleting
    /// its Threads. Finish durable runs first so concurrent observations cannot revive them.
    pub(super) async fn stop_session_automations(
        &self,
        session_id: &SessionId,
    ) -> Result<(), RpcError> {
        let Some(store) = self.automation_processor.store() else {
            return Ok(());
        };
        let now = ash_automation::now().map_err(automation_error)?;
        let mut changed = false;
        for plan in store.list().await.map_err(automation_error)? {
            if plan.status == ash_protocol::AutomationStatus::Enabled
                && plan.definition.condition.is_some()
                && matches!(&plan.definition.session, AutomationSession::Continue { session_id: target, .. } if target == session_id)
            {
                store
                    .write(
                        &ash_automation::AutomationWrite {
                            command_id: command_id(
                                "retire",
                                &format!("{}:{}", plan.id, plan.revision),
                            )
                            .map_err(|error| core_error(CoreError::Execution(error)))?
                            .to_string(),
                            id: plan.id,
                            expected_revision: plan.revision,
                            definition: plan.definition,
                            status: ash_protocol::AutomationStatus::Paused,
                        },
                        now,
                    )
                    .await
                    .map_err(automation_error)?;
                changed = true;
            }
        }
        for mut run in store.active_runs().await.map_err(automation_error)? {
            let target_session = match &run.session_id {
                Some(id) => Some(id.clone()),
                None => match &run.definition.session {
                    AutomationSession::Workflow { .. } => continue,
                    AutomationSession::Continue { session_id, .. } => Some(session_id.clone()),
                    AutomationSession::New | AutomationSession::NewChat => {
                        // Execution may have created the Session before the scheduler saved its
                        // first observation. Resolve the same durable creation receipt.
                        let command = command_id("session", &run.id)
                            .map_err(|error| core_error(CoreError::Execution(error)))?;
                        self.agent_runtime()
                            .read_started_thread(&command)
                            .await
                            .map_err(core_error)?
                            .map(|thread| thread.session_id)
                    }
                },
            };
            if target_session.as_ref() != Some(session_id) {
                continue;
            }
            run.status = AutomationRunStatus::Stopped;
            run.finished_at = Some(now);
            run.message = None;
            store.observe(&run).await.map_err(automation_error)?;
            changed = true;
        }
        if changed {
            self.updates.publish_automation_changed();
        }
        Ok(())
    }

    /// Stops are driven by the request thread as well as the scheduler: an unrelated slow
    /// Provider observation must not delay interruption of an already accepted Turn.
    pub(super) async fn advance_stopping_automations(&self) -> Result<(), RpcError> {
        let Some(store) = self.automation_processor.store() else {
            return Ok(());
        };
        let now = ash_automation::now().map_err(automation_error)?;
        let mut changed = false;
        for run in store.active_runs().await.map_err(automation_error)? {
            if run.status != AutomationRunStatus::Stopping {
                continue;
            }
            let observed = self
                .advance_automation_run(&run, now)
                .await
                .unwrap_or_else(|error| {
                    let mut observed = run;
                    observed.message = Some(error);
                    observed
                });
            store.observe(&observed).await.map_err(automation_error)?;
            changed = true;
        }
        if changed {
            self.updates.publish_automation_changed();
        }
        Ok(())
    }

    fn link_scheduled_session(
        &self,
        project_id: &ash_protocol::ProjectId,
        session_id: &SessionId,
        run_id: &str,
    ) -> Result<(), String> {
        let projects = self.projects.as_ref().ok_or("Projects are unavailable")?;
        let project = projects.read(project_id).map_err(|e| e.to_string())?;
        if !project.is_active() {
            return Err("The scheduled project is archived".into());
        }
        // A restart can replay session creation after the link was committed.
        if project.session_ids.contains(session_id) {
            return Ok(());
        }
        let result = projects
            .apply(ProjectCommandRequest {
                command_id: command_id("project", run_id)?,
                project_id: project_id.clone(),
                expected_revision: project.revision,
                command: ProjectCommand::LinkSession {
                    session_id: session_id.clone(),
                },
            })
            .map_err(|e| e.to_string())?;
        if result.disposition == ProjectCommandDisposition::Committed {
            for previous in &result.previous_owners {
                self.updates.publish_project_changed(ProjectChanged {
                    project: super::project_projection::project(previous),
                });
            }
            self.updates.publish_project_changed(ProjectChanged {
                project: super::project_projection::project(&result.project),
            });
        }
        Ok(())
    }

    /// Advances one durable automation run through the existing Session and Turn execution path.
    /// The caller supplies the execution host and retains the original run identity.
    pub async fn advance_automation_run(
        &self,
        run: &AutomationRun,
        now: UnixMillis,
    ) -> Result<AutomationRun, String> {
        // Always reload the durable stop/event state; the scheduler's snapshot may predate a write.
        let current;
        let run = if let Some(store) = self.automation_processor.store() {
            current = store
                .get_run(&run.id)
                .await
                .map_err(|error| error.to_string())?;
            &current
        } else {
            run
        };
        if run.status.is_finished() {
            return Ok(run.clone());
        }
        if matches!(run.definition.session, AutomationSession::Workflow { .. }) {
            return Box::pin(self.advance_workflow_delivery(run, now)).await;
        }
        if run.status != AutomationRunStatus::Stopping
            && !self.artifact_binding_is_current(&run.definition).await?
        {
            self.pause_follow_up(run, now).await?;
            let store = self
                .automation_processor
                .store()
                .ok_or("Automation store unavailable")?;
            let stopping = store
                .stop_run(&run.id)
                .await
                .map_err(|error| error.to_string())?;
            return Box::pin(self.advance_automation_run(&stopping, now)).await;
        }
        let mut observed = run.clone();
        observed.message = None;
        let command = command_id(AUTOMATION_START_ACTION, &run.id)?;
        let chat = run.definition.session == AutomationSession::NewChat;
        let snapshot = match &run.thread_id {
            Some(id) => self.agent_runtime().read_thread(id).await,
            None => match &run.definition.session {
                AutomationSession::Workflow { .. } => {
                    unreachable!("handled before creating sessions")
                }
                AutomationSession::New | AutomationSession::NewChat => {
                    let session_command = command_id("session", &run.id)?;
                    match self
                        .agent_runtime()
                        .read_started_thread(&session_command)
                        .await
                        .map_err(|error| error.to_string())?
                    {
                        Some(snapshot) => Ok(snapshot),
                        None if run.status == AutomationRunStatus::Stopping => {
                            observed.status = AutomationRunStatus::Stopped;
                            observed.finished_at = Some(now);
                            return Ok(observed);
                        }
                        None => match self
                            .agent_runtime()
                            .start_thread(StartThreadRequest {
                                access: if chat {
                                    SessionAccess::Profile
                                } else {
                                    SessionAccess::Workspace
                                },
                                branch_name: None,
                                worktree_start: None,
                                agent_id: None,
                                agent: None,
                                command_id: session_command.clone(),
                                title: run.definition.title.clone(),
                                execution_target: (!run.definition.directory.is_empty()).then(
                                    || ash_protocol::SessionExecutionTarget::Local {
                                        root: run.definition.directory.clone().into(),
                                    },
                                ),
                            })
                            .await
                        {
                            Ok(snapshot) => Ok(snapshot),
                            Err(error) => {
                                // Session creation does not dispatch a Turn. Check durable creation
                                // before classifying a rejected provision as a terminal failure.
                                match self
                                    .agent_runtime()
                                    .read_started_thread(&session_command)
                                    .await
                                    .map_err(|error| error.to_string())?
                                {
                                    Some(snapshot) => Ok(snapshot),
                                    None => {
                                        observed.status = AutomationRunStatus::Failed;
                                        observed.finished_at = Some(now);
                                        observed.message = Some(if chat {
                                            format!("Chat creation failed: {error}")
                                        } else {
                                            format!("Session creation failed: {error}")
                                        });
                                        return Ok(observed);
                                    }
                                }
                            }
                        },
                    }
                }
                AutomationSession::Continue { thread_id, .. } => {
                    self.agent_runtime().read_thread(thread_id).await
                }
            },
        };
        let snapshot = match snapshot {
            Ok(snapshot) => snapshot,
            // A deleted target cannot make progress or be interrupted. It is a terminal
            // cancellation, whereas storage/transport errors still require reconciliation.
            Err(CoreError::NotFound(_)) => {
                observed.status = AutomationRunStatus::Stopped;
                observed.finished_at = Some(now);
                return Ok(observed);
            }
            Err(error) => return Err(error.to_string()),
        };
        if let AutomationSession::Continue { session_id, .. } = &run.definition.session {
            if session_id != &snapshot.session_id {
                return Err("Automation session and thread do not match".into());
            }
        }
        observed.session_id = Some(snapshot.session_id.clone());
        observed.thread_id = Some(snapshot.thread_id.clone());
        let accepted = self
            .agent_runtime()
            .accepted_turn(&snapshot.thread_id, &command)
            .await
            .map_err(|error| error.to_string())?;
        if accepted.is_none() && run.status == AutomationRunStatus::Stopping {
            observed.status = AutomationRunStatus::Stopped;
            observed.finished_at = Some(now);
            return Ok(observed);
        }
        if accepted.is_none() && run.definition.condition.is_some() {
            if snapshot.turns.iter().any(|turn| {
                !matches!(
                    turn.status,
                    TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted
                )
            }) {
                return Ok(observed);
            }
            match self.prepare_automation_event(run, now).await? {
                Some(prepared) if prepared.status.is_finished() => return Ok(prepared),
                Some(prepared) => observed.event = prepared.event,
                None => {
                    let latest = self
                        .automation_processor
                        .store()
                        .ok_or("Automation store unavailable")?
                        .get_run(&run.id)
                        .await
                        .map_err(|error| error.to_string())?;
                    observed.status = if latest.status == AutomationRunStatus::Stopping {
                        AutomationRunStatus::Stopped
                    } else {
                        AutomationRunStatus::Skipped
                    };
                    observed.finished_at = Some(now);
                    return Ok(observed);
                }
            }
        }
        self.bind_session_runtime(&snapshot.session_id)
            .map_err(|error| error.to_string())?;
        let snapshot = if accepted.is_none() {
            let dispatch = async || {
                if !self
                    .artifact_binding_is_current(&run.definition)
                    .await
                    .map_err(|message| core_error(CoreError::Execution(message)))?
                {
                    return Err(core_error(CoreError::Execution(
                        "PR artifact authorization was revoked".into(),
                    )));
                }
                if let Some(condition) = &run.definition.condition {
                    self.validate_follow_up_account(condition).await.map_err(|message| RpcError::with_details(
                        -32030, ash_app_server_protocol::protocol::error::AppServerErrorName::AccountAuthenticationRequired, message,
                    ))?;
                }
                if let Some(project_id) = &run.definition.project_id {
                    self.link_scheduled_session(project_id, &snapshot.session_id, &run.id)
                        .map_err(|message| core_error(CoreError::Execution(message)))?;
                }
                let precondition = artifact_admission(&run.definition).map_err(core_error)?;
                self.agent_processor()
                    .with_turn_precondition(precondition)
                    .start_turn_request(
                        ThreadMutation {
                            window: None,
                            ide_window_id: None,
                            connection_id: None,
                            command_id: command.clone(),
                            session_id: snapshot.session_id.clone(),
                            expected_sequence: snapshot.sequence,
                        },
                        snapshot.thread_id.clone(),
                        (!chat).then(ash_protocol::ApprovalMode::default),
                        run.definition
                            .model
                            .clone()
                            .map_or(TurnModelSelection::Current, TurnModelSelection::Explicit),
                        run.definition.reasoning_effort,
                        None,
                        ash_protocol::CommandInterpretation::Product,
                        vec![InputItem::Text {
                            text: match &observed.event {
                                Some(event) => {
                                    format!("{}\n\n{}", run.definition.prompt, event.context)
                                }
                                None => run.definition.prompt.clone(),
                            },
                        }],
                    )
                    .await
            };
            let start = if let Some(store) = self.automation_processor.store() {
                match store
                    .dispatch_if_current(&run.id, dispatch)
                    .await
                    .map_err(|error| error.to_string())?
                {
                    Some(result) => result,
                    None => {
                        observed.status = AutomationRunStatus::Stopped;
                        observed.finished_at = Some(now);
                        return Ok(observed);
                    }
                }
            } else {
                dispatch().await
            };
            let current = self
                .agent_runtime()
                .read_thread(&snapshot.thread_id)
                .await
                .map_err(|error| error.to_string())?;
            if self
                .agent_runtime()
                .accepted_turn(&current.thread_id, &command)
                .await
                .map_err(|error| error.to_string())?
                .is_none()
            {
                if let Err(error) = start {
                    if matches!(
                        error.cause.as_deref(),
                        Some(CoreError::ThreadStore(
                            thread_store::ThreadStoreError::AuthorizationRevoked
                        ))
                    ) {
                        // Admission rejected before any receipt was written. Retire the plan
                        // only after releasing AutomationStore's dispatch mutex.
                        self.pause_follow_up(run, now).await?;
                        observed.status = AutomationRunStatus::Stopped;
                        observed.finished_at = Some(now);
                        return Ok(observed);
                    }
                    observed.message = Some(format!("Agent start failed: {:?}", error.message));
                    if run.definition.condition.is_some()
                        && matches!(
                            error.cause.as_deref(),
                            Some(CoreError::ThreadStore(
                                thread_store::ThreadStoreError::SequenceConflict { .. }
                            ))
                        )
                    {
                        // A synchronous sequence rejection with no durable acceptance can
                        // retry. Keep the active run, event claim and command ID together:
                        // the next poll (or restart) reconciles this same command before
                        // submitting with the latest sequence. Other failures retain the
                        // claim and must not authorize a replacement execution.
                        return Ok(observed);
                    }
                    observed.status = AutomationRunStatus::Failed;
                    observed.finished_at = Some(now);
                    return Ok(observed);
                }
                return Err("Accepted automation turn is not yet observable".into());
            }
            current
        } else {
            snapshot
        };
        let turn_id = self
            .agent_runtime()
            .accepted_turn(&snapshot.thread_id, &command)
            .await
            .map_err(|error| error.to_string())?
            .ok_or("Automation command receipt is missing")?;
        let turn = snapshot
            .turns
            .iter()
            .find(|turn| turn.turn_id == turn_id)
            .ok_or("Automation turn is missing")?;
        observed.turn_id = Some(turn_id.clone());
        observed.started_at = turn
            .started_at_unix_ms
            .map(UnixMillis::new)
            .transpose()
            .map_err(str::to_owned)?;
        observed.status = match turn.status {
            TurnStatus::Created | TurnStatus::Running => AutomationRunStatus::Running,
            TurnStatus::WaitingForApproval
            | TurnStatus::WaitingForUserInput
            | TurnStatus::WaitingForCapability => AutomationRunStatus::NeedsInput,
            TurnStatus::Cancelling => AutomationRunStatus::Stopping,
            TurnStatus::Completed => AutomationRunStatus::Completed,
            TurnStatus::Failed => AutomationRunStatus::Failed,
            TurnStatus::Interrupted => AutomationRunStatus::Stopped,
        };
        if observed.status.is_finished() {
            // Local edits may precede a push. Once a repair changes files, a pinned
            // authorization also requires the user to review the next commit.
            if matches!(
                &run.definition.condition,
                Some(ash_protocol::AutomationCondition::GitHubChecks {
                    agent_merge: Some(ash_protocol::AgentMergePolicy {
                        merge_pull_request: ash_protocol::AgentMergeBehavior::IfUnchanged,
                        ..
                    }),
                    ..
                })
            ) && run.event.is_some()
            {
                let changed = match &self.git_turn_changes {
                    Some(runtime) => runtime
                        .list(&snapshot.session_id, &snapshot.thread_id)
                        .await
                        .ok(),
                    None => None,
                }
                .is_none_or(|changes| {
                    changes.iter().any(|change| {
                        change.turn_id == turn_id
                            && (!change.files.is_empty() || change.attribution_incomplete)
                    })
                });
                if changed {
                    self.demote_agent_merge(run, now).await?;
                }
            }
            observed.message = turn.failure.as_ref().map(|error| error.message.clone());
            observed.finished_at =
                Some(UnixMillis::new(turn.status_changed_at_unix_ms).map_err(str::to_owned)?);
        } else if run.status == AutomationRunStatus::Stopping
            && turn.status != TurnStatus::Cancelling
        {
            self.agent_processor()
                .interrupt_turn_request(
                    ThreadMutation {
                        window: None,
                        ide_window_id: None,
                        connection_id: None,
                        command_id: command_id("stop", &run.id)?,
                        session_id: snapshot.session_id,
                        expected_sequence: snapshot.sequence,
                    },
                    snapshot.thread_id,
                    turn_id,
                )
                .await
                .map_err(|error| format!("Agent stop failed: {:?}", error.message))?;
            observed.status = AutomationRunStatus::Stopping;
        }
        Ok(observed)
    }

    /// Keeps recovery admission under the automation store's dispatch guard while the server
    /// assembly owns the concrete turn submission. Accepted commands remain replayable.
    pub(super) async fn with_workflow_recovery_admission<T, F, Fut>(
        &self,
        thread: &ThreadId,
        command: &CommandId,
        precondition: Option<&ThreadEventPrecondition>,
        submit: F,
    ) -> Result<T, CoreError>
    where
        F: FnOnce(Option<ThreadEventPrecondition>) -> Fut,
        Fut: Future<Output = Result<T, CoreError>> + Send,
    {
        if !is_automation_start(command) {
            return submit(precondition.cloned()).await;
        }

        let revoked =
            || CoreError::ThreadStore(thread_store::ThreadStoreError::AuthorizationRevoked);
        let replay_if_accepted = async |submit: F| {
            if self
                .agent_runtime()
                .accepted_turn(thread, command)
                .await?
                .is_some()
            {
                submit(precondition.cloned()).await
            } else {
                Err(revoked())
            }
        };
        // Core replays an accepted receipt before evaluating any admission precondition.
        if self
            .agent_runtime()
            .accepted_turn(thread, command)
            .await?
            .is_some()
        {
            return submit(precondition.cloned()).await;
        }
        let store = self.automation_processor.store().ok_or_else(revoked)?;
        let run = store
            .active_runs()
            .await
            .map_err(|error| CoreError::Journal(error.to_string()))?
            .into_iter()
            .find(|run| command_id(AUTOMATION_START_ACTION, &run.id).as_ref() == Ok(command));
        let Some(run) = run else {
            return replay_if_accepted(submit).await;
        };
        // Older workflow records omitted the condition. Recover the original binding from the
        // immutable run, since a fresh lookup of the PR could select a replacement artifact.
        let original = artifact_admission(&run.definition)?;
        if precondition.is_some() && precondition != original.as_ref() {
            return Err(revoked());
        }
        let mut submit = Some(submit);
        match store
            .dispatch_if_current(&run.id, async || {
                submit.take().expect("one admission")(original).await
            })
            .await
            .map_err(|error| CoreError::Journal(error.to_string()))?
        {
            Some(result) => result,
            None => replay_if_accepted(submit.expect("dispatch skipped")).await,
        }
    }

    /// The durable record owns the binding. Recreating a PR association cannot revive consent.
    pub(super) async fn artifact_binding_is_current(
        &self,
        definition: &ash_protocol::AutomationDefinition,
    ) -> Result<bool, String> {
        if matches!(
            definition.condition,
            Some(
                ash_protocol::AutomationCondition::GitHubChecks {
                    agent_merge: Some(_),
                    ..
                } | ash_protocol::AutomationCondition::GitHubPullRequestCreation { .. }
            )
        ) {
            let AutomationSession::Continue { thread_id, .. } = &definition.session else {
                return Ok(false);
            };
            // A hydrated Thread exposes its isolated checkout. An unhydrated conversation
            // exposes the source root until its first Turn allocates a worktree.
            let directory = std::path::Path::new(&definition.directory);
            let source_matches = self
                .agent_runtime()
                .has_local_execution_root(thread_id, directory)
                .await
                .map_err(|error| error.to_string())?;
            if !source_matches
                && !matches!(
                    self.thread_directory(thread_id).map_err(|error| format!("{:?}", error.message))?,
                    Some(ash_protocol::SessionExecutionTarget::Local { root }) if root == directory
                )
            {
                return Ok(false);
            }
        }
        let Some(ash_protocol::AutomationCondition::GitHubChecks {
            host,
            owner,
            repository,
            number,
            artifact_id: Some(expected),
            ..
        }) = &definition.condition
        else {
            return Ok(true);
        };
        let AutomationSession::Continue { session_id, .. } = &definition.session else {
            return Ok(false);
        };
        let Some(store) = &self.history_store else {
            return Ok(false);
        };
        let thread =
            ash_protocol::ThreadId::new(session_id.as_str()).map_err(|error| error.to_string())?;
        let repository = github::Repository::new(host.clone(), owner.clone(), repository.clone())
            .map_err(|error| error.to_string())?;
        Ok(store
            .pull_request_artifact_id(&thread, &repository, *number)
            .await
            .map_err(|error| error.to_string())?
            .as_ref()
            == Some(expected))
    }

    async fn pause_follow_up(&self, run: &AutomationRun, now: UnixMillis) -> Result<(), String> {
        let store = self
            .automation_processor
            .store()
            .ok_or("Automation store unavailable")?;
        let Some(plan) = store
            .list()
            .await
            .map_err(|error| error.to_string())?
            .into_iter()
            .find(|plan| {
                plan.id == run.automation_id
                    && plan.revision == run.revision
                    && plan.status == ash_protocol::AutomationStatus::Enabled
            })
        else {
            return Ok(());
        };
        match store
            .write(
                &ash_automation::AutomationWrite {
                    command_id: command_id("retire-binding", &run.id)?.to_string(),
                    id: plan.id,
                    expected_revision: plan.revision,
                    definition: plan.definition,
                    status: ash_protocol::AutomationStatus::Paused,
                },
                now,
            )
            .await
        {
            Ok(_) => self.updates.publish_automation_changed(),
            // A concurrent explicit edit or stop won the revision.
            Err(
                ash_automation::AutomationError::Conflict
                | ash_automation::AutomationError::NotFound,
            ) => (),
            Err(error) => return Err(error.to_string()),
        }
        Ok(())
    }

    async fn validate_follow_up_account(
        &self,
        condition: &ash_protocol::AutomationCondition,
    ) -> Result<(), String> {
        use ash_protocol::AutomationCondition::*;
        let (GitHubChecks {
            host,
            account_id,
            credential_revision,
            ..
        }
        | GitHubPullRequestCreation {
            host,
            account_id,
            credential_revision,
            ..
        }) = condition;
        let accounts = self
            .github_accounts
            .as_ref()
            .ok_or("GitHub accounts unavailable")?
            .accounts()
            .await
            .map_err(|error| error.to_string())?;
        if !accounts.iter().any(|account| {
            account.id == *account_id
                && account.host == *host
                && account.credential_revision.to_string() == *credential_revision
                && account.status == ash_login::AccountStatus::Ready
        }) {
            return Err(
                "PR follow-up account changed; enable follow-up again with the current account"
                    .into(),
            );
        }
        Ok(())
    }

    /// The authenticated tool call records its producing Thread and Turn. A URL in model
    /// output or an unrelated PR on the same branch cannot satisfy a pending form request.
    async fn bind_created_pull_request(
        &self,
        run: &AutomationRun,
        condition: &ash_protocol::AutomationCondition,
        now: UnixMillis,
    ) -> Result<(), String> {
        let ash_protocol::AutomationCondition::GitHubPullRequestCreation {
            host,
            owner,
            repository,
            account_id,
            credential_revision,
            command_id: submitted,
            agent_merge,
        } = condition
        else {
            return Ok(());
        };
        let AutomationSession::Continue {
            session_id,
            thread_id,
        } = &run.definition.session
        else {
            return Err("Missing Agent Merge source session".into());
        };
        self.validate_follow_up_account(condition).await?;
        let Some(turn) = self
            .agent_runtime()
            .accepted_turn(thread_id, submitted)
            .await
            .map_err(|e| e.to_string())?
        else {
            // Recover a queued submission across restarts. A form that closed before sending
            // never grants a different Turn permission to use its pending plan.
            if let ash_protocol::AutomationSchedule::Interval { anchor, .. } =
                &run.definition.schedule
                && now.get().saturating_sub(anchor.get()) > 600_000
            {
                let queued = match &self.queue {
                    Some(queue) => Some(queue.list(session_id, thread_id).await),
                    None => None,
                }
                .transpose()
                .map_err(|e| e.to_string())?
                .is_some_and(|items| {
                    items.iter().any(|item| {
                        &item.request.command_id == submitted
                            && matches!(
                                item.status,
                                queue::QueueStatus::Pending
                                    | queue::QueueStatus::Paused
                                    | queue::QueueStatus::Delivering
                            )
                    })
                });
                if !queued {
                    self.pause_follow_up(run, now).await?;
                }
            }
            return Ok(());
        };
        let root = ThreadId::new(session_id.as_str()).map_err(|e| e.to_string())?;
        let artifacts = self
            .history_store
            .as_ref()
            .ok_or("PR artifact store unavailable")?
            .list_pull_requests(&root)
            .await
            .map_err(|e| e.to_string())?;
        let mut created =
            artifacts
                .into_iter()
                .filter_map(|(repo, number, recorded, artifact, origin)| {
                    (recorded
                        && repo.host.eq_ignore_ascii_case(host)
                        && repo.owner.eq_ignore_ascii_case(owner)
                        && repo.name.eq_ignore_ascii_case(repository)
                        && origin.as_ref().is_some_and(|(thread, source)| {
                            thread == thread_id.as_str() && source == turn.as_str()
                        }))
                    .then_some((number, artifact?))
                });
        let Some((number, artifact_id)) = created.next() else {
            self.pause_follow_up(run, now).await?;
            return Ok(());
        };
        if created.next().is_some() {
            self.pause_follow_up(run, now).await?;
            return Ok(());
        }
        let mut definition = run.definition.clone();
        definition.condition = Some(ash_protocol::AutomationCondition::GitHubChecks {
            host: host.clone(),
            owner: owner.clone(),
            repository: repository.clone(),
            number,
            account_id: account_id.clone(),
            credential_revision: credential_revision.clone(),
            artifact_id: Some(artifact_id),
            agent_merge: Some(agent_merge.clone()),
        });
        let store = self
            .automation_processor
            .store()
            .ok_or("Automation store unavailable")?;
        match store
            .write(
                &ash_automation::AutomationWrite {
                    id: run.automation_id.clone(),
                    expected_revision: run.revision,
                    command_id: command_id("bind-created-pr", &run.id)?.to_string(),
                    definition,
                    status: ash_protocol::AutomationStatus::Enabled,
                },
                now,
            )
            .await
        {
            Ok(_) => self.updates.publish_automation_changed(),
            Err(
                ash_automation::AutomationError::Conflict
                | ash_automation::AutomationError::NotFound,
            ) => {}
            Err(error) => return Err(error.to_string()),
        }
        Ok(())
    }

    /// Keep the displayed policy in sync with the authority that remains after a repair.
    async fn demote_agent_merge(&self, run: &AutomationRun, now: UnixMillis) -> Result<(), String> {
        let store = self
            .automation_processor
            .store()
            .ok_or("Automation store unavailable")?;
        let mut definition = run.definition.clone();
        if let Some(ash_protocol::AutomationCondition::GitHubChecks {
            agent_merge: Some(policy),
            ..
        }) = &mut definition.condition
        {
            policy.merge_pull_request = ash_protocol::AgentMergeBehavior::Never;
        }
        match store
            .write(
                &ash_automation::AutomationWrite {
                    id: run.automation_id.clone(),
                    expected_revision: run.revision,
                    command_id: command_id("merge-demote", &run.id)?.to_string(),
                    definition,
                    status: ash_protocol::AutomationStatus::Enabled,
                },
                now,
            )
            .await
        {
            Ok(_) => self.updates.publish_automation_changed(),
            Err(
                ash_automation::AutomationError::Conflict
                | ash_automation::AutomationError::NotFound,
            ) => {}
            Err(error) => return Err(error.to_string()),
        }
        Ok(())
    }

    /// Admit the exact commit under the plan and artifact guards, then reconcile the
    /// GitHub response against its durable receipt without holding a database lock.
    async fn merge_ready_pull_request(
        &self,
        run: &AutomationRun,
        now: UnixMillis,
        client: &github::GitHub,
        repository: &github::Repository,
        head: &str,
        method: github::MergeMethod,
    ) -> Result<Option<AutomationRun>, String> {
        let Some(ash_protocol::AutomationCondition::GitHubChecks {
            number,
            artifact_id,
            agent_merge: Some(policy),
            ..
        }) = &run.definition.condition
        else {
            return Err("Agent Merge requires a pull request".into());
        };
        let store = self
            .automation_processor
            .store()
            .ok_or("Automation store unavailable")?;
        let ash_protocol::AutomationSession::Continue { session_id, .. } = &run.definition.session
        else {
            return Err("Agent Merge requires an existing Session".into());
        };
        let thread = ThreadId::new(session_id.as_str()).map_err(|error| error.to_string())?;
        let artifact = artifact_id
            .as_ref()
            .ok_or("Agent Merge requires a recorded PR")?;
        let actions = self
            .history_store
            .as_ref()
            .ok_or("PR action journal unavailable")?;
        let operation = command_id(
            "agent-merge",
            &format!("{}:{}:{artifact}:{head}", run.automation_id, run.revision),
        )?
        .to_string();
        // Stop and detach serialize with this durable admission. Networking runs outside
        // both stores' locks. Losing the write response never admits a second merge.
        let admission = store
            .dispatch_if_current(&run.id, async || {
                if !self.artifact_binding_is_current(&run.definition).await? {
                    return Err("The Agent Merge worktree or artifact changed".to_owned());
                }
                actions
                    .begin_artifact_action(ash_state::ArtifactActionRequest {
                        operation_id: &operation,
                        thread: &thread,
                        artifact,
                        repository,
                        number: *number,
                        action: "merge",
                        head,
                        method: match method {
                            github::MergeMethod::Squash => "squash",
                            github::MergeMethod::Merge => "merge",
                            github::MergeMethod::Rebase => "rebase",
                        },
                    })
                    .await
                    .map_err(|error| error.to_string())
            })
            .await
            .map_err(|error| error.to_string())?;
        let Some(admission) = admission else {
            return Ok(None);
        };
        let mut outcome = run.clone();
        outcome.finished_at = Some(now);
        outcome.status = AutomationRunStatus::Failed;
        outcome.message = Some(match admission {
            Err(error) => format!("Agent Merge could not admit this commit: {error}"),
            Ok(()) => {
                async {
                    let result = tokio::time::timeout(
                        std::time::Duration::from_secs(30),
                        client.merge_reviewed_pull_request(
                            repository,
                            *number,
                            head,
                            method,
                            Some(github::PullRequestTarget {
                                base_sha: None,
                                head_repository: policy.head_repository.clone(),
                                head_branch: policy.head_branch.clone(),
                                base_branch: policy.base_branch.clone(),
                            }),
                        ),
                    )
                    .await;
                    Ok::<_, String>(match result {
                        Ok(Ok(result)) => {
                            actions
                                .finish_artifact_action(&operation, result.merged)
                                .await
                                .map_err(|error| error.to_string())?;
                            if result.merged {
                                outcome.status = AutomationRunStatus::Completed;
                            }
                            result.message
                        }
                        Ok(Err(error)) => {
                            if !matches!(error, github::Error::SubmissionUncertain) {
                                actions
                                    .finish_artifact_action(&operation, false)
                                    .await
                                    .map_err(|e| e.to_string())?;
                            }
                            format!("GitHub merge response: {error}")
                        }
                        Err(_) => "GitHub merge response was not confirmed".into(),
                    })
                }
                .await?
            }
        });
        self.pause_follow_up(run, now).await?;
        Ok(Some(outcome))
    }

    /// Conditions consume optional domain Providers; the automation store owns dispatch and receipts.
    async fn prepare_automation_event(
        &self,
        run: &AutomationRun,
        now: UnixMillis,
    ) -> Result<Option<AutomationRun>, String> {
        if let Some(
            condition @ ash_protocol::AutomationCondition::GitHubPullRequestCreation { .. },
        ) = &run.definition.condition
        {
            self.bind_created_pull_request(run, condition, now).await?;
            return Ok(None);
        }
        let Some(ash_protocol::AutomationCondition::GitHubChecks {
            host,
            owner,
            repository,
            number,
            account_id,
            agent_merge,
            artifact_id,
            ..
        }) = &run.definition.condition
        else {
            return Ok(Some(run.clone()));
        };
        self.validate_follow_up_account(
            run.definition
                .condition
                .as_ref()
                .ok_or("Missing provider condition")?,
        )
        .await?;
        let source = ash_async_utils::CancellationSource::new();
        let _guard = source.cancel_on_drop();
        let client = self
            .github_processor()
            .map_err(|error| format!("{:?}", error.message))?
            .selected_client(&source.token(), account_id)
            .await
            .map_err(|error| format!("{:?}", error.message))?;
        let repository = github::Repository::new(host.clone(), owner.clone(), repository.clone())
            .map_err(|error| error.to_string())?;
        let observation = async {
            tokio::time::timeout(std::time::Duration::from_secs(30), async {
                match agent_merge {
                    Some(policy) => {
                        client
                            .agent_merge_follow_up(
                                &repository,
                                *number,
                                &policy.head_repository,
                                &policy.head_branch,
                                &policy.base_branch,
                            )
                            .await
                    }
                    None => client.pull_request_follow_up(&repository, *number).await,
                }
            })
            .await
        }
        .await
        .map_err(|_| "PR follow-up observation timed out".to_owned())?
        .map_err(|error| error.to_string())?;
        self.validate_follow_up_account(
            run.definition
                .condition
                .as_ref()
                .ok_or("Missing provider condition")?,
        )
        .await?;
        let store = self
            .automation_processor
            .store()
            .ok_or("Automation store unavailable")?;
        // Once a changed head is observed, a pinned authorization becomes repair-only
        // and cannot be revived by a force push back to the originally approved commit.
        let head = match &observation {
            github::PullRequestFollowUp::MergeReady { head, .. }
            | github::PullRequestFollowUp::WaitingFor { head, .. }
            | github::PullRequestFollowUp::Failed { head, .. } => Some(head),
            _ => None,
        };
        if let Some(policy) = agent_merge
            && policy.merge_pull_request == ash_protocol::AgentMergeBehavior::IfUnchanged
            && head.is_some_and(|head| head != &policy.approved_head)
        {
            self.demote_agent_merge(run, now).await?;
            return Ok(None);
        }
        match observation {
            github::PullRequestFollowUp::Closed => {
                self.pause_follow_up(run, now).await?;
                Ok(None)
            }
            github::PullRequestFollowUp::MergeReady { head, method } => {
                if agent_merge.as_ref().is_none_or(|policy| {
                    policy.merge_pull_request == ash_protocol::AgentMergeBehavior::Never
                }) {
                    return Ok(None);
                }
                self.merge_ready_pull_request(run, now, &client, &repository, &head, method)
                    .await
            }
            github::PullRequestFollowUp::WaitingFor { reason, .. } => {
                let mut observed = run.clone();
                observed.status = AutomationRunStatus::Skipped;
                observed.finished_at = Some(now);
                observed.message = Some(reason);
                Ok(Some(observed))
            }
            github::PullRequestFollowUp::Waiting => Ok(None),
            github::PullRequestFollowUp::Failed { head, context } => {
                let key = if agent_merge.is_some() {
                    if run.event.is_none()
                        && store
                            .agent_merge_repair_budget_exhausted(
                                &run.automation_id,
                                run.revision,
                                &head,
                            )
                            .await
                            .map_err(|error| error.to_string())?
                    {
                        self.pause_follow_up(run, now).await?;
                        return Ok(None);
                    }
                    let evidence = ContentDigest::sha256(context.as_bytes());
                    serde_json::to_string(&("agentMergeRepair", artifact_id, head, evidence))
                } else {
                    serde_json::to_string(&(host, owner, &repository.name, number, head))
                }
                .map_err(|error| error.to_string())?;
                if run.event.as_ref().is_some_and(|event| event.key != key) {
                    return Ok(None);
                }
                let event = run
                    .event
                    .clone()
                    .unwrap_or(ash_protocol::AutomationEvent { key, context });
                if !store
                    .claim_event(&run.id, event)
                    .await
                    .map_err(|error| error.to_string())?
                {
                    return Ok(None);
                }
                store
                    .get_run(&run.id)
                    .await
                    .map(Some)
                    .map_err(|error| error.to_string())
            }
        }
    }
}

fn artifact_admission(
    definition: &ash_protocol::AutomationDefinition,
) -> Result<Option<ThreadEventPrecondition>, CoreError> {
    let Some(ash_protocol::AutomationCondition::GitHubChecks {
        artifact_id: Some(artifact_id),
        ..
    }) = &definition.condition
    else {
        return Ok(None);
    };
    let AutomationSession::Continue { session_id, .. } = &definition.session else {
        return Err(CoreError::InvalidInput(
            "PR artifact follow-up requires an existing session".into(),
        ));
    };
    let source_thread_id = ThreadId::new(session_id.as_str())
        .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
    Ok(Some(ThreadEventPrecondition::PullRequestArtifact {
        source_thread_id,
        artifact_id: artifact_id.clone(),
    }))
}

const AUTOMATION_START_ACTION: &str = "start";
const AUTOMATION_START_PREFIX: &str = "automation-start-sha256-";

fn is_automation_start(command: &CommandId) -> bool {
    command
        .as_str()
        .strip_prefix(AUTOMATION_START_PREFIX)
        .is_some_and(|digest| {
            digest.len() == 64
                && digest
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
}

pub(super) fn command_id(action: &str, run_id: &str) -> Result<CommandId, String> {
    let digest = ContentDigest::sha256(run_id.as_bytes())
        .to_string()
        .replace(':', "-");
    CommandId::new(format!("automation-{action}-{digest}")).map_err(|error| error.to_string())
}

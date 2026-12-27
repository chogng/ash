//! The product host admits each dispatch. Execution and approval stay with
//! the existing Session, TeamRun and Symphony owners, including on receipt recovery.
use super::AppServer;
use super::ConnectionState;
use super::RpcError;
use super::core_error;
use super::decode;
use super::operations::ThreadMutation;
use super::operations::TurnModelSelection;
use super::result;
use super::team_operations::team_error;
use super::workflow_operations::error;
use super::workflow_operations::invalid;
use ash_app_server_protocol::protocol::session::SessionCreateParams;
use ash_app_server_protocol::protocol::turn::InputItem;
use ash_app_server_protocol::protocol::workflows::WorkflowActivityParams;
use ash_app_server_protocol::protocol::workflows::WorkflowActivityResult;
use ash_app_server_protocol::protocol::workflows::WorkflowDismissParams;
use ash_async_utils::CancellationToken;
use ash_projects::WorkflowError;
use ash_protocol::CommandId;
use ash_protocol::SessionAccess;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::TurnStatus;
use ash_protocol::WorkflowDestination;
use ash_protocol::WorkflowDispatch;
use ash_protocol::WorkflowTarget;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;

fn conflict() -> RpcError {
    error(WorkflowError::Conflict)
}

pub(super) fn step(request: &WorkflowDispatch, name: &str) -> CommandId {
    // Keep the origin of an automated review visible after queue delivery and reload.
    command_for(&request.command_id, name)
}

pub(super) fn command_for(command: &CommandId, name: &str) -> CommandId {
    let name = if name == "turn" && command.as_str().starts_with("workflow-step:help:") {
        "help"
    } else if name == "turn" && command.as_str().starts_with("workflow-step:merge:") {
        "merge"
    } else if name == "turn" && command.as_str().starts_with("workflow-step:review:") {
        "review"
    } else {
        name
    };
    let hash = sha2::Sha256::digest(command.as_str().as_bytes());
    CommandId::new(format!("workflow:{name}:{hash:x}")).expect("fixed length command")
}

impl AppServer {
    pub(super) async fn workflow_activity(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let request: WorkflowActivityParams = decode(params)?;
        let processor = self.workflow_processor();
        let catalog = processor.catalog(connection)?;
        let main = catalog
            .read(&request.workflow_id)
            .await
            .map_err(error)?
            .ok_or_else(invalid)?;
        let activity = catalog.activity(&main.workflow_id).await.map_err(error)?;
        let reports = super::workflow_context::reports(
            &main,
            &activity,
            &self.threads,
            self.symphony.as_ref(),
        )
        .await;
        let steps = self.workflow_step_views(catalog, &main).await?;
        result(&WorkflowActivityResult {
            steps: (!steps.is_empty()).then_some(steps),
            proposals: activity.proposals,
            pending: activity
                .pending
                .into_iter()
                .filter(|request| !super::workflow_steps::is_step_command(&request.command_id))
                .collect(),
            reports,
        })
    }

    pub(super) async fn dismiss_workflow(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let request: WorkflowDismissParams = decode(params)?;
        self.workflow_processor()
            .catalog(connection)?
            .dismiss(&request.workflow_id, &request.command_id)
            .await
            .map_err(error)?;
        self.updates.publish_workflow_changed();
        Ok(json!({}))
    }

    pub(super) async fn dispatch_workflow(
        &self,
        connection: &ConnectionState,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let request: WorkflowDispatch = decode(params)?;
        if request.command_id.as_str().starts_with("background:")
            || (connection.is_initialized()
                && super::workflow_steps::is_step_command(&request.command_id))
        {
            return Err(invalid());
        }
        self.dispatch_workflow_request(connection, request, None, cancellation)
            .await
    }

    pub(super) async fn dispatch_workflow_request(
        &self,
        connection: &ConnectionState,
        mut request: WorkflowDispatch,
        parent: Option<&core_api::TurnView>,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let processor = self.workflow_processor();
        let catalog = processor.catalog(connection)?;
        let main = catalog
            .read(&request.workflow_id)
            .await
            .map_err(error)?
            .ok_or_else(invalid)?;
        let activity = catalog.activity(&main.workflow_id).await.map_err(error)?;
        if parent.is_some() {
            // A tool retry has the original call identity, even after finish advanced the revision.
            request.expected_revision = activity
                .pending
                .iter()
                .chain(activity.dispatched.iter().map(|(request, _)| request))
                .find(|previous| previous.command_id == request.command_id)
                .map_or(main.revision, |previous| previous.expected_revision);
        }
        if let Some((previous, target)) = activity
            .dispatched
            .iter()
            .find(|(p, _)| p.command_id == request.command_id)
        {
            return if previous == &request {
                result(target)
            } else {
                Err(conflict())
            };
        }
        if main.definition.paused == Some(true) {
            return Err(conflict());
        }
        let retry = activity.pending.contains(&request);
        if !retry && main.revision != request.expected_revision {
            return Err(conflict());
        }
        if request.objective.trim().is_empty()
            || request.objective.len() > 4000
            || (main.definition.targets.len() >= 256
                && !matches!(request.destination, WorkflowDestination::Append { .. }))
        {
            return Err(invalid());
        }
        let owner = self
            .threads
            .read_session_catalog(&main.session_id)
            .await
            .map_err(core_error)?
            .ok_or_else(invalid)?;
        if owner.status != ash_protocol::SessionStatus::Active
            || !owner.threads.iter().any(|t| {
                t.thread_id == main.thread_id && t.status == ash_protocol::ThreadStatus::Active
            })
        {
            return Err(invalid());
        }
        let project_id = match &request.destination {
            WorkflowDestination::Session { project_id, .. } => project_id.clone(),
            WorkflowDestination::Issue { project_id, .. } => {
                Some(ash_protocol::ProjectId::new(project_id.as_str()).map_err(|_| invalid())?)
            }
            WorkflowDestination::Append { .. } => None,
        };
        let project = if let Some(id) = project_id {
            if !main.definition.project_ids.contains(&id) {
                return Err(invalid());
            }
            let project = self
                .projects
                .as_ref()
                .ok_or_else(invalid)?
                .read_async(&id)
                .await
                .map_err(|_| invalid())?;
            if !project.is_active() {
                return Err(invalid());
            }
            Some(project)
        } else {
            None
        };
        let title = request
            .objective
            .trim()
            .lines()
            .next()
            .unwrap_or_default()
            .chars()
            .take(80)
            .collect::<String>();
        let target = match &request.destination {
            WorkflowDestination::Issue {
                project_id,
                directory,
                template,
                mode,
            } => {
                if !project.as_ref().is_some_and(|p| {
                    p.folder_paths()
                        .any(|path| path == std::path::Path::new(directory))
                }) {
                    return Err(invalid());
                }
                catalog.reserve(&request, None).await.map_err(error)?;
                let job = self.symphony_processor().symphony_submit(connection, &json!({
                    "commandId":step(&request, "issue"), "projectId":project_id, "title":title,
                    "directory":directory, "mode":mode, "template":template, "prompt":request.objective
                }), cancellation).await?;
                WorkflowTarget::Issue {
                    project_id: project_id.clone(),
                    job_id: job["id"].as_str().ok_or_else(invalid)?.to_owned(),
                }
            }
            WorkflowDestination::Append {
                session_id,
                thread_id,
            } => {
                let target = WorkflowTarget::Session {
                    session_id: session_id.clone(),
                    thread_id: thread_id.clone(),
                };
                let model = self.workflow_append_model(catalog, &main, &target).await?;
                catalog.reserve(&request, None).await.map_err(error)?;
                self.bind_session_runtime(session_id).map_err(core_error)?;
                self.deliver_workflow_input(
                    connection,
                    &request,
                    session_id,
                    thread_id,
                    model.or(owner.model),
                    None,
                )
                .await?;
                target
            }
            WorkflowDestination::Session { root, team, .. } => {
                let folder = root.as_deref().map(std::path::Path::new);
                if parent.is_some() {
                    if owner.execution_target
                        != folder.map(|path| SessionExecutionTarget::Local {
                            root: path.to_owned(),
                        })
                        || team.is_some()
                        || cancellation.is_cancelled()
                    {
                        return Err(invalid());
                    }
                } else if let Some(folder) = folder
                    && !project
                        .as_ref()
                        .is_some_and(|p| p.folder_paths().any(|path| path == folder))
                {
                    return Err(invalid());
                }
                let execution_target =
                    super::session_execution_router::SessionExecutionRoute::admit_creation(
                        folder.map(|path| SessionExecutionTarget::Local {
                            root: path.to_owned(),
                        }),
                        self.dir_services.as_deref(),
                    )
                    .map_err(core_error)?;
                let run_command = step(&request, "team");
                let lead = match team {
                    Some(team) => Some(self.workflow_lead(&run_command, team).await?),
                    None => None,
                };
                // Serialize workflow writes in one checkout, including simultaneous confirmations
                // from other windows. A resumed request retains the same creation receipt.
                if let Some(target) = &execution_target
                    && !retry
                {
                    self.check_workflow_directory(&main, target).await?;
                }
                let directory = execution_target
                    .as_ref()
                    .and_then(|_| self.dir_services.as_ref())
                    .map(|dirs| dirs.id.to_string());
                catalog
                    .reserve(&request, directory.as_deref())
                    .await
                    .map_err(error)?;
                let task = self
                    .session_processor()
                    .create_session(SessionCreateParams {
                        command_id: step(&request, "session"),
                        title,
                        access: if parent.is_some() {
                            owner.access
                        } else if execution_target.is_some() {
                            SessionAccess::Workspace
                        } else {
                            SessionAccess::Profile
                        },
                        execution_target,
                        agent_id: lead.as_ref().map(|member| member.agent_id.clone()),
                        agent: lead.map_or(ash_protocol::AgentRoleSelection::Default, |member| {
                            member.role
                        }),
                        defer_catalog: false,
                        branch_name: None,
                        worktree_start: None,
                        environment_variables: None,
                    })
                    .await?;
                let session_id = task.session.session_id;
                let thread_id = task
                    .agent_tree
                    .roots
                    .first()
                    .ok_or_else(invalid)?
                    .thread_id
                    .clone();
                if let Some(project) = project
                    && !project.session_ids.contains(&session_id)
                {
                    if self
                        .projects
                        .as_ref()
                        .ok_or_else(invalid)?
                        .active_for_session(&session_id)
                        .await
                        .map_err(|_| invalid())?
                        .is_some()
                    {
                        return Err(conflict());
                    }
                    self.project_processor().project_session_link(connection, &json!({
                        "projectId": project.project_id, "sessionId":session_id, "commandId":step(&request,"link"), "expectedRevision":project.revision
                    })).await?;
                }
                if let Some(team) = team {
                    let run_id = step(&request, "run");
                    self.team_processor().team_run_attach(connection, &json!({
                        "commandId":run_command, "runId":run_id,"teamId":team.team_id,"expectedTeamRevision":team.revision,
                        "sessionId":session_id,"coordinatorThreadId":thread_id,"objective":request.objective
                    })).await?;
                    let run = self
                        .teams
                        .as_deref()
                        .ok_or_else(invalid)?
                        .read_run_command(&run_command)
                        .await
                        .map_err(team_error)?
                        .ok_or_else(invalid)?
                        .1;
                    self.team_processor()
                        .ensure_team_turn(
                            connection,
                            &run,
                            owner
                                .model
                                .map_or(TurnModelSelection::Current, TurnModelSelection::Explicit),
                        )
                        .await?;
                } else if let Some(parent) = parent {
                    self.start_background_turn(
                        &request,
                        &session_id,
                        &thread_id,
                        parent,
                        cancellation,
                    )
                    .await?;
                } else {
                    self.deliver_workflow_input(
                        connection,
                        &request,
                        &session_id,
                        &thread_id,
                        owner.model,
                        None,
                    )
                    .await?;
                }
                WorkflowTarget::Session {
                    session_id,
                    thread_id,
                }
            }
        };
        catalog.finish(&request, &target).await.map_err(error)?;
        self.updates.publish_workflow_changed();
        result(&target)
    }

    async fn workflow_lead(
        &self,
        command: &CommandId,
        selection: &ash_protocol::WorkflowTeam,
    ) -> Result<ash_teams::TeamMember, RpcError> {
        let teams = self.teams.as_deref().ok_or_else(invalid)?;
        if let Some((_, run)) = teams.read_run_command(command).await.map_err(team_error)? {
            if run.team_id != selection.team_id || run.team_revision != selection.revision {
                return Err(conflict());
            }
            return run
                .members
                .get(&run.coordinator_id)
                .cloned()
                .ok_or_else(invalid);
        }
        let current = teams.read(&selection.team_id).await.map_err(team_error)?;
        if current.status != ash_teams::TeamStatus::Active || selection.revision != current.revision
        {
            return Err(conflict());
        }
        current
            .members
            .get(&current.coordinator_id)
            .cloned()
            .ok_or_else(invalid)
    }

    async fn check_workflow_directory(
        &self,
        main: &ash_protocol::WorkflowRecord,
        target: &SessionExecutionTarget,
    ) -> Result<(), RpcError> {
        let ids = main
            .definition
            .targets
            .iter()
            .filter_map(|target| match target {
                WorkflowTarget::Session { session_id, .. } => Some(session_id.clone()),
                _ => None,
            })
            .collect::<Vec<_>>();
        if !ids.is_empty()
            && self
                .threads
                .list_sessions_by_ids(&ids)
                .await
                .map_err(core_error)?
                .iter()
                .any(|s| {
                    s.status == ash_protocol::SessionStatus::Active
                        && s.execution_target.as_ref() == Some(target)
                        && matches!(
                            s.manager.status,
                            ash_protocol::SessionManagerStatus::Working
                                | ash_protocol::SessionManagerStatus::NeedsInput
                        )
                })
        {
            return Err(conflict());
        }
        Ok(())
    }

    pub(super) async fn workflow_input_received(
        &self,
        command_id: &CommandId,
        items: &[ash_protocol::ThreadItem],
    ) -> Result<bool, RpcError> {
        if items.iter().any(|item| matches!(item, ash_protocol::ThreadItem::UserMessage { client_id: Some(id), .. } if id == command_id)) {
            return Ok(true);
        }
        match &self.queue {
            Some(store) => Ok(store
                .get(command_id)
                .await
                .map_err(|_| invalid())?
                .is_some()),
            None => Ok(false),
        }
    }

    pub(super) async fn workflow_append_model(
        &self,
        catalog: &ash_projects::WorkflowCatalog,
        main: &ash_protocol::WorkflowRecord,
        target: &WorkflowTarget,
    ) -> Result<Option<ash_protocol::ModelRef>, RpcError> {
        let WorkflowTarget::Session {
            session_id,
            thread_id,
        } = target
        else {
            return Err(invalid());
        };
        if !main.definition.targets.contains(target)
            || catalog
                .for_session(session_id)
                .await
                .map_err(error)?
                .is_some()
        {
            return Err(invalid());
        }
        let session = self
            .threads
            .read_session_catalog(session_id)
            .await
            .map_err(core_error)?
            .ok_or_else(invalid)?;
        if session.status != ash_protocol::SessionStatus::Active
            || !session.threads.iter().any(|t| {
                &t.thread_id == thread_id && t.status == ash_protocol::ThreadStatus::Active
            })
        {
            return Err(invalid());
        }
        if let Some(store) = self.symphony.clone()
            && tokio::task::spawn_blocking(move || store.jobs())
                .await
                .map_err(|_| invalid())?
                .map_err(|_| invalid())?
                .iter()
                .any(|job| job.session_id.as_ref() == Some(session_id))
        {
            return Err(invalid());
        }
        Ok(session.model)
    }

    pub(super) async fn deliver_workflow_input(
        &self,
        connection: &ConnectionState,
        request: &WorkflowDispatch,
        session_id: &SessionId,
        thread_id: &ThreadId,
        model: Option<ash_protocol::ModelRef>,
        expected_turn: Option<&ash_protocol::TurnId>,
    ) -> Result<(), RpcError> {
        let thread = self
            .threads
            .read_thread(thread_id)
            .await
            .map_err(core_error)?;
        if thread.session_id != *session_id || thread.status != ash_protocol::ThreadStatus::Active {
            return Err(invalid());
        }
        let command_id = step(request, "turn");
        if self
            .workflow_input_received(&command_id, &thread.items)
            .await?
        {
            return Ok(());
        }
        let queued = if let Some(store) = &self.queue {
            matches!(request.destination, WorkflowDestination::Append { .. })
                && store
                    .list(session_id, thread_id)
                    .await
                    .map_err(|_| invalid())?
                    .iter()
                    .any(|message| {
                        matches!(
                            message.status,
                            queue::QueueStatus::Pending
                                | queue::QueueStatus::Paused
                                | queue::QueueStatus::Delivering
                        )
                    })
        } else {
            false
        };
        if let Some(expected) = expected_turn
            && (queued
                || thread.turns.last().is_none_or(|turn| {
                    turn.turn_id != *expected || turn.status != TurnStatus::Completed
                }))
        {
            return Err(conflict());
        }
        if matches!(request.destination, WorkflowDestination::Session { .. })
            && !thread.turns.is_empty()
        {
            return Err(conflict());
        }
        if queued
            || thread.turns.iter().any(|turn| {
                !matches!(
                    turn.status,
                    TurnStatus::Completed | TurnStatus::Failed | TurnStatus::Interrupted
                )
            })
        {
            self.queue_processor().queue_enqueue(connection, &json!({
                "commandId":command_id,"sessionId":session_id,"threadId":thread_id,"commandInterpretation":"literal", "model": model,
                "input":[{"type":"text","text":request.objective}]
            })).await?;
        } else {
            self.agent_processor()
                .start_turn_request(
                    ThreadMutation {
                        window: connection.window(),
                        connection_id: connection.initiating_client(),
                        ide_window_id: None,
                        command_id,
                        session_id: session_id.clone(),
                        expected_sequence: thread.sequence,
                    },
                    thread_id.clone(),
                    None,
                    model.map_or(TurnModelSelection::Current, TurnModelSelection::Explicit),
                    None,
                    None,
                    ash_protocol::CommandInterpretation::Literal,
                    vec![InputItem::Text {
                        text: request.objective.clone(),
                    }],
                )
                .await?;
        }
        Ok(())
    }
}

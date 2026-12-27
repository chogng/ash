//! The scheduler owns time and one durable admission per occurrence. The workflow
//! owns delivery to its coordinator or to a destination explicitly chosen at save.
use super::automation_execution::command_id;
use super::workflow_operations::invalid;
use super::{AppServer, ConnectionState, RpcError, core_error};
use ash_protocol::{
    AutomationDefinition, AutomationRun, AutomationRunStatus, AutomationSession, SessionStatus,
    UnixMillis, WorkflowDestination, WorkflowDispatch, WorkflowRecord, WorkflowTarget,
};

impl AppServer {
    pub(super) async fn validate_workflow_schedule(
        &self,
        connection: &ConnectionState,
        definition: &AutomationDefinition,
    ) -> Result<(), RpcError> {
        let AutomationSession::Workflow {
            workflow_id,
            destination,
        } = &definition.session
        else {
            return Err(invalid());
        };
        let main = self
            .workflow_processor()
            .catalog(connection)?
            .read(workflow_id)
            .await
            .map_err(super::workflow_operations::error)?
            .ok_or_else(invalid)?;
        self.validate_workflow_destination(&main, destination.as_ref())
            .await
    }

    pub(super) async fn validate_workflow_destination(
        &self,
        main: &WorkflowRecord,
        destination: Option<&WorkflowDestination>,
    ) -> Result<(), RpcError> {
        let (project, folder) = match destination {
            None => return Ok(()),
            Some(WorkflowDestination::Session {
                team: Some(team),
                root,
                project_id,
            }) => {
                let current = self
                    .teams
                    .as_ref()
                    .ok_or_else(invalid)?
                    .read(&team.team_id)
                    .await
                    .map_err(super::team_operations::team_error)?;
                if (root.is_some() && project_id.is_none())
                    || current.status != ash_teams::TeamStatus::Active
                    || current.revision != team.revision
                {
                    return Err(invalid());
                }
                (project_id.clone(), root.as_deref())
            }
            Some(WorkflowDestination::Issue {
                project_id,
                directory,
                ..
            }) if self.symphony.is_some() => (
                Some(ash_protocol::ProjectId::new(project_id.as_str()).map_err(|_| invalid())?),
                Some(directory.as_str()),
            ),
            _ => return Err(invalid()),
        };
        if let Some(id) = project {
            let project = self
                .projects
                .as_ref()
                .ok_or_else(invalid)?
                .read_async(&id)
                .await
                .map_err(|_| invalid())?;
            if !main.definition.project_ids.contains(&id)
                || !project.is_active()
                || folder.is_some_and(|folder| {
                    !project
                        .folder_paths()
                        .any(|path| path == std::path::Path::new(folder))
                })
            {
                return Err(invalid());
            }
        }
        Ok(())
    }

    pub(super) async fn advance_workflow_delivery(
        &self,
        run: &AutomationRun,
        now: UnixMillis,
    ) -> Result<AutomationRun, String> {
        let AutomationSession::Workflow {
            workflow_id,
            destination,
        } = &run.definition.session
        else {
            return Err("Expected a workflow schedule".into());
        };
        let store = self
            .automation_processor
            .store()
            .ok_or("Automation store unavailable")?;
        let catalog = self
            .projects
            .as_ref()
            .and_then(|p| p.workflows())
            .ok_or("Workflow store unavailable")?;
        let mut observed = store
            .admit_workflow(&run.id, now)
            .await
            .map_err(|e| e.to_string())?;
        if observed.status.is_finished() {
            return Ok(observed);
        }
        observed.finished_at = Some(now);
        let Some(main) = catalog.read(workflow_id).await.map_err(|e| e.to_string())? else {
            observed.status = AutomationRunStatus::Skipped;
            observed.message = Some("Workflow is paused or unavailable".into());
            return Ok(observed);
        };

        let command = command_id("workflow", &run.id)?;
        let mut request = WorkflowDispatch {
            command_id: command,
            workflow_id: workflow_id.clone(),
            expected_revision: main.revision,
            objective: run.definition.prompt.clone(),
            destination: destination
                .clone()
                .unwrap_or_else(|| WorkflowDestination::Append {
                    session_id: main.session_id.clone(),
                    thread_id: main.thread_id.clone(),
                }),
        };
        // An interrupted run can already have a receipt, even if the workflow was
        // paused before the scheduler could record the observation.
        let paused = main.definition.paused == Some(true);
        let mut accepted = None;
        if run.started_at.is_some() && destination.is_some() {
            let activity = catalog
                .activity(workflow_id)
                .await
                .map_err(|e| e.to_string())?;
            if let Some((previous, target)) = activity
                .dispatched
                .into_iter()
                .find(|(p, _)| p.command_id == request.command_id)
            {
                request.expected_revision = previous.expected_revision;
                if request == previous {
                    accepted = Some(target);
                }
            } else if let Some(previous) = activity
                .pending
                .iter()
                .find(|p| p.command_id == request.command_id)
            {
                request.expected_revision = previous.expected_revision;
            }
        } else if paused && run.started_at.is_some() {
            let thread = self
                .threads
                .read_thread(&main.thread_id)
                .await
                .map_err(|e| e.to_string())?;
            let command = super::workflow_dispatch::step(&request, "turn");
            if self
                .workflow_input_received(&command, &thread.items)
                .await
                .map_err(|_| "Workflow queue unavailable")?
            {
                accepted = Some(WorkflowTarget::Session {
                    session_id: main.session_id.clone(),
                    thread_id: main.thread_id.clone(),
                });
            }
        }
        let delivery = if let Some(target) = accepted {
            Ok(target)
        } else if paused {
            observed.status = AutomationRunStatus::Skipped;
            observed.message = Some("Workflow is paused".into());
            return Ok(observed);
        } else {
            let connection = self.product_host_connection();
            let delivery = self
                .deliver_scheduled_request(&connection, &main, &request)
                .await;
            self.close_connection(connection).await;
            delivery
        };
        match delivery {
            Ok(target) => {
                observed.status = AutomationRunStatus::Completed;
                observed.session_id = Some(main.session_id);
                observed.thread_id = Some(main.thread_id);
                observed.workflow_target = Some(target);
                observed.message = None;
            }
            Err(error) => {
                observed.status = AutomationRunStatus::Failed;
                observed.message = Some(format!(
                    "Workflow delivery failed ({:?}). Check the workflow, team and folder.",
                    error.message
                ));
            }
        }
        Ok(observed)
    }

    pub(super) async fn deliver_scheduled_request(
        &self,
        connection: &ConnectionState,
        main: &WorkflowRecord,
        request: &WorkflowDispatch,
    ) -> Result<WorkflowTarget, RpcError> {
        if matches!(request.destination, WorkflowDestination::Append { .. }) {
            let owner = self
                .threads
                .read_session_catalog(&main.session_id)
                .await
                .map_err(core_error)?
                .filter(|owner| owner.status == SessionStatus::Active)
                .ok_or_else(invalid)?;
            self.bind_session_runtime(&main.session_id)
                .map_err(core_error)?;
            self.deliver_workflow_input(
                connection,
                request,
                &main.session_id,
                &main.thread_id,
                owner.model,
                None,
            )
            .await?;
            return Ok(WorkflowTarget::Session {
                session_id: main.session_id.clone(),
                thread_id: main.thread_id.clone(),
            });
        }
        let source = ash_async_utils::CancellationSource::new();
        let target = self
            .dispatch_workflow(
                connection,
                &serde_json::to_value(request).map_err(|_| invalid())?,
                &source.token(),
            )
            .await?;
        serde_json::from_value(target).map_err(|_| invalid())
    }
}

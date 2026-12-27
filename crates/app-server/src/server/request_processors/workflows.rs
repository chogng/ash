use super::ConnectionState;
use super::RpcError;
use super::UpdateBroker;
use super::core_error;
use super::decode;
use super::result;
use super::session_operations::SessionRequestProcessor;
use super::session_operations::SessionRequestProcessorContext;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::session::SessionCreateParams;
use ash_app_server_protocol::protocol::workflows::WorkflowListResult;
use ash_app_server_protocol::protocol::workflows::WorkflowWriteParams;
use ash_projects::ProjectCoordinator;
use ash_projects::WorkflowCatalog;
use ash_projects::WorkflowError;
use ash_protocol::CommandId;
use ash_protocol::SessionAccess;
use ash_protocol::WorkflowRecord;
use ash_protocol::WorkflowTarget;
use serde_json::Value;

pub(super) struct WorkflowRequestProcessor<'a, C: SessionRequestProcessorContext> {
    pub(super) projects: Option<&'a ProjectCoordinator>,
    pub(super) threads: &'a super::ThreadController,
    pub(super) symphony: Option<&'a std::sync::Arc<ash_symphony::Store>>,
    pub(super) sessions: SessionRequestProcessor<'a, C>,
    pub(super) updates: &'a UpdateBroker,
}

impl<C: SessionRequestProcessorContext> WorkflowRequestProcessor<'_, C> {
    pub(super) fn catalog(
        &self,
        connection: &ConnectionState,
    ) -> Result<&WorkflowCatalog, RpcError> {
        if !connection.allows_workflows() {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        self.projects
            .and_then(ProjectCoordinator::workflows)
            .ok_or_else(|| RpcError::new(-32094, AppServerErrorName::ProjectsUnavailable))
    }

    pub(super) async fn list(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _: ash_app_server_protocol::protocol::common::EmptyParams = decode(params)?;
        let workflows = self.catalog(connection)?.list().await.map_err(error)?;
        result(&WorkflowListResult { workflows })
    }

    pub(super) async fn write(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let catalog = self.catalog(connection)?;
        let request: WorkflowWriteParams = decode(params)?;
        let revision = request
            .expected_revision
            .checked_add(1)
            .ok_or_else(invalid)?;
        if let Some(record) = catalog.receipt(&request.command_id).await.map_err(error)? {
            if record.workflow_id != request.workflow_id
                || record.revision != revision
                || record.definition != request.definition
            {
                return Err(error(WorkflowError::Conflict));
            }
            return result(&record);
        }
        WorkflowCatalog::validate(&request.definition).map_err(error)?;
        let current = catalog.read(&request.workflow_id).await.map_err(error)?;
        if current.as_ref().map_or(0, |row| row.revision) != request.expected_revision {
            return Err(error(WorkflowError::Conflict));
        }
        self.validate_links(catalog, &request, current.as_ref())
            .await?;
        let (session_id, thread_id) = if let Some(record) = current {
            (record.session_id, record.thread_id)
        } else {
            // The same workflow reuses the creation receipt if the profile stopped
            // between Session creation and the catalog transaction.
            let session = self
                .sessions
                .create_session(SessionCreateParams {
                    access: SessionAccess::Profile,
                    agent_id: None,
                    agent: ash_protocol::AgentRoleSelection::Default,
                    command_id: CommandId::new(format!("workflow:main:{}", request.workflow_id))
                        .map_err(|_| invalid())?,
                    defer_catalog: false,
                    title: request.definition.name.clone(),
                    execution_target: None,
                    branch_name: None,
                    worktree_start: None,
                    environment_variables: None,
                })
                .await?;
            let root = session.agent_tree.roots.first().ok_or_else(invalid)?;
            (session.session.session_id, root.thread_id.clone())
        };
        let record = WorkflowRecord {
            workflow_id: request.workflow_id,
            revision,
            session_id,
            thread_id,
            definition: request.definition,
        };
        if catalog
            .commit(&request.command_id, &record)
            .await
            .map_err(error)?
        {
            self.updates.publish_workflow_changed();
        }
        result(&record)
    }

    async fn validate_links(
        &self,
        catalog: &WorkflowCatalog,
        request: &WorkflowWriteParams,
        current: Option<&WorkflowRecord>,
    ) -> Result<(), RpcError> {
        let projects = self.projects.ok_or_else(invalid)?;
        let previous = current.map(|record| &record.definition);
        // Missing sources stay removable. Never silently retarget or re-create them.
        for id in &request.definition.project_ids {
            if !previous.is_some_and(|d| d.project_ids.contains(id))
                && !projects
                    .read_async(id)
                    .await
                    .map_err(|_| invalid())?
                    .is_active()
            {
                return Err(invalid());
            }
        }
        let additions = request
            .definition
            .targets
            .iter()
            .filter(|target| !previous.is_some_and(|d| d.targets.contains(target)))
            .cloned()
            .collect::<Vec<_>>();
        if additions.is_empty() {
            return Ok(());
        }
        let jobs = if let Some(store) = self.symphony.cloned() {
            tokio::task::spawn_blocking(move || store.board())
                .await
                .map_err(|_| RpcError::new(-32603, AppServerErrorName::InternalError))?
                .map_err(|_| RpcError::new(-32603, AppServerErrorName::InternalError))?
                .jobs
        } else {
            Vec::new()
        };
        for target in &additions {
            match target {
                WorkflowTarget::Session {
                    session_id,
                    thread_id,
                } => {
                    let session = self
                        .threads
                        .read_session_catalog(session_id)
                        .await
                        .map_err(core_error)?
                        .ok_or_else(invalid)?;
                    if session.status != ash_protocol::SessionStatus::Active
                        || !session.threads.iter().any(|thread| {
                            &thread.thread_id == thread_id
                                && thread.status == ash_protocol::ThreadStatus::Active
                        })
                        || catalog
                            .for_session(session_id)
                            .await
                            .map_err(error)?
                            .is_some()
                        || jobs
                            .iter()
                            .any(|(job, _)| job.session_id.as_ref() == Some(session_id))
                    {
                        return Err(invalid());
                    }
                }
                WorkflowTarget::Issue { project_id, job_id } => {
                    if !jobs.iter().any(|(job, _)| {
                        job.id == *job_id && job.project_id.as_ref() == Some(project_id)
                    }) {
                        return Err(invalid());
                    }
                }
            }
        }
        Ok(())
    }
}

pub(super) fn invalid() -> RpcError {
    RpcError::new(-32602, AppServerErrorName::InvalidParams)
}

pub(super) fn error(error: WorkflowError) -> RpcError {
    match error {
        WorkflowError::Invalid => invalid(),
        WorkflowError::Conflict => RpcError::new(-32012, AppServerErrorName::CommandConflict),
        WorkflowError::Storage(_) | WorkflowError::Record(_) => {
            RpcError::new(-32603, AppServerErrorName::InternalError)
        }
    }
}

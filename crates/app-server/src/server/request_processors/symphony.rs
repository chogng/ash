use super::RpcError;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::symphony::SymphonyConfigureParams;
use ash_app_server_protocol::protocol::symphony::SymphonyControlParams;
use ash_app_server_protocol::protocol::symphony::SymphonyEnableParams;
use ash_app_server_protocol::protocol::symphony::SymphonyIssueSettingsUpdateParams;
use ash_app_server_protocol::protocol::symphony::SymphonyMessagesParams;
use ash_app_server_protocol::protocol::symphony::SymphonyPullParams;
use ash_app_server_protocol::protocol::symphony::SymphonySubmitParams;
use ash_protocol::SymphonyBoardStage;
use ash_protocol::SymphonyControl;
use ash_protocol::SymphonyConversation;
use ash_protocol::SymphonyMessage;
use ash_protocol::SymphonyMessageRole;
use ash_protocol::SymphonyMessages;
use ash_protocol::SymphonySnapshot;
use ash_protocol::ThreadItem;
use core_api::AgentRuntime;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// Coordinates the existing owners needed by the symphony adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait SymphonyRequestProcessorContext: Send + Sync {
    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_;
}

pub(super) struct SymphonyRequestProcessor<'ctx, C: SymphonyRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    symphony: &'ctx Option<super::Arc<ash_symphony::Store>>,
    projects: super::symphony_projects::SymphonyProjectProcessor<'ctx>,
    updates: &'ctx super::Arc<super::UpdateBroker>,
}

impl<'ctx, C: SymphonyRequestProcessorContext + ?Sized> SymphonyRequestProcessor<'ctx, C> {
    pub(super) fn new(
        context: &'ctx C,
        symphony: &'ctx Option<super::Arc<ash_symphony::Store>>,
        projects: super::symphony_projects::SymphonyProjectProcessor<'ctx>,
        updates: &'ctx super::Arc<super::UpdateBroker>,
    ) -> Self {
        Self {
            context,
            symphony,
            projects,
            updates,
        }
    }
}

impl<'ctx, C: SymphonyRequestProcessorContext + ?Sized> SymphonyRequestProcessor<'ctx, C> {
    pub(super) fn symphony_read(&self) -> Result<Value, RpcError> {
        let store = self.symphony_store()?;
        let ash_symphony::BoardSnapshot {
            jobs,
            workflows,
            issue_settings,
        } = store.board().map_err(error)?;
        let mut ids: Vec<_> = jobs
            .iter()
            .filter_map(|(job, _)| job.session_id.clone())
            .collect();
        ids.sort_unstable();
        ids.dedup();
        let runtime = self.context.agent_runtime();
        let mut summaries = BTreeMap::new();
        // Limit bound parameters. Missing, hidden and legacy catalog entries use the
        // same exact thread read as before, also preserving per-job read errors.
        for batch in ids.chunks(512) {
            if let Ok(sessions) = runtime.list_sessions_by_ids(batch) {
                for thread in sessions.into_iter().flat_map(|session| session.threads) {
                    if thread.last_activity_at_unix_ms.is_some() {
                        summaries.insert(thread.thread_id.clone(), thread);
                    }
                }
            }
        }
        let conversations = jobs
            .into_iter()
            .map(|(job, stage)| {
                let summary = job.thread_id.as_ref().and_then(|id| summaries.get(id));
                self.symphony_conversation(&job, stage, summary)
            })
            .collect();
        result(&SymphonySnapshot {
            issue_settings,
            workflows,
            conversations,
        })
    }

    pub(super) fn symphony_configure(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyConfigureParams = decode(params)?;
        self.projects
            .validate_dispatch_owner(connection, params.project_id.as_ref())?;
        let workflow = ash_symphony::Workflow::load(Path::new(&params.path)).map_err(error)?;
        self.symphony_store()?
            .configure(&params.command_id, params.project_id.as_ref(), workflow)
            .map_err(error)?;
        self.updates.publish_symphony_changed();
        self.symphony_read()
    }

    pub(super) fn symphony_submit(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonySubmitParams = decode(params)?;
        self.projects
            .validate_dispatch_owner(connection, params.project_id.as_ref())?;
        let store = self.symphony_store()?;
        let mode = params.mode.unwrap_or_default();
        let id = match (&params.workflow_id, &params.directory, params.template) {
            (Some(workflow_id), None, None) => store.submit(
                &params.command_id,
                params.project_id.as_ref(),
                workflow_id,
                &params.title,
                &params.prompt,
                mode,
            ),
            (None, Some(directory), None) => store.submit_builtin(
                &params.command_id,
                params.project_id.as_ref(),
                Path::new(directory),
                &params.title,
                &params.prompt,
                mode,
            ),
            (None, Some(directory), Some(template)) => store.submit_template(
                &params.command_id,
                params.project_id.as_ref(),
                Path::new(directory),
                template,
                &params.title,
                &params.prompt,
                mode,
            ),
            _ => Err(ash_symphony::Error::Invalid(
                "select a workflow or a task directory".into(),
            )),
        }
        .map_err(error)?;
        self.updates.publish_symphony_changed();
        let (job, stage) = store.board_job(&id).map_err(error)?;
        result(&self.symphony_conversation(&job, stage, None))
    }

    pub(super) fn symphony_control(&self, params: &Value) -> Result<Value, RpcError> {
        let params: SymphonyControlParams = decode(params)?;
        let store = self.symphony_store()?;
        match (params.control, params.plan_turn_id) {
            (SymphonyControl::Run, Some(turn)) => {
                store.approve_plan(&params.command_id, &params.id, &turn)
            }
            (control, None) => store.control(&params.command_id, &params.id, control),
            _ => Err(ash_symphony::Error::Invalid(
                "plan approval requires dispatch".into(),
            )),
        }
        .map_err(error)?;
        self.updates.publish_symphony_changed();
        Ok(Value::Null)
    }

    pub(super) fn symphony_update_issue_settings(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyIssueSettingsUpdateParams = decode(params)?;
        self.projects
            .validate_settings_change(connection, &params.change)?;
        self.symphony_store()?
            .update_issue_settings(&params.command_id, params.change)
            .map_err(error)?;
        self.updates.publish_symphony_changed();
        Ok(Value::Null)
    }

    pub(super) fn symphony_enable(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyEnableParams = decode(params)?;
        let store = self.symphony_store()?;
        match (&params.project_id, &params.automation) {
            (Some(project), options) => {
                self.projects
                    .validate_dispatch_owner(connection, Some(project))?;
                store.configure_automation(
                    &params.command_id,
                    project,
                    &params.workflow_id,
                    params.enabled,
                    options.as_ref(),
                )
            }
            (None, None) => {
                store.set_enabled(&params.command_id, &params.workflow_id, params.enabled)
            }
            _ => Err(ash_symphony::Error::Invalid(
                "automation requires its project".into(),
            )),
        }
        .map_err(error)?;
        self.updates.publish_symphony_changed();
        Ok(Value::Null)
    }

    pub(super) fn symphony_pull(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyPullParams = decode(params)?;
        let (SymphonyPullParams::Existing { project_id, .. }
        | SymphonyPullParams::Repository { project_id, .. }) = &params;
        self.projects
            .validate_dispatch_owner(connection, project_id.as_ref())?;
        let store = self.symphony_store()?;
        match params {
            SymphonyPullParams::Existing {
                workflow_id,
                project_id,
                required_labels,
            } => store.request_pull(&workflow_id, project_id.as_ref(), required_labels),
            SymphonyPullParams::Repository {
                project_id,
                directory,
                repository,
                required_labels,
            } => store.request_repository_pull(
                Path::new(&directory),
                &repository,
                project_id.as_ref(),
                required_labels,
            ),
        }
        .map_err(error)?;
        self.updates.publish_symphony_changed();
        Ok(Value::Null)
    }

    pub(super) fn symphony_messages(&self, params: &Value) -> Result<Value, RpcError> {
        let params: SymphonyMessagesParams = decode(params)?;
        let (job, stage) = self
            .symphony_store()?
            .board_job(&params.id)
            .map_err(error)?;
        let mut conversation = Self::conversation(&job, stage);
        let mut messages = Vec::new();
        if let Some(id) = &job.thread_id {
            let thread = self
                .context
                .agent_runtime()
                .read_thread(id)
                .map_err(super::core_error)?;
            set_thread_activity(&mut conversation, &thread);
            messages = thread
                .items
                .into_iter()
                .rev()
                .filter_map(|item| match item {
                    ThreadItem::UserMessage { item_id, text, .. } => Some(SymphonyMessage {
                        id: item_id.to_string(),
                        text,
                        role: SymphonyMessageRole::User,
                    }),
                    ThreadItem::AgentMessage { item_id, text, .. } => Some(SymphonyMessage {
                        id: item_id.to_string(),
                        text,
                        role: SymphonyMessageRole::Assistant,
                    }),
                    _ => None,
                })
                .take(300)
                .collect();
            messages.reverse();
        }
        result(&SymphonyMessages {
            conversation,
            description: job.issue.description,
            messages,
        })
    }

    fn symphony_conversation(
        &self,
        job: &ash_symphony::Job,
        stage: SymphonyBoardStage,
        summary: Option<&ash_protocol::SessionThread>,
    ) -> SymphonyConversation {
        let mut conversation = Self::conversation(job, stage);
        if let Some(thread) = summary {
            conversation.duration_ms = duration_ms(
                thread.completed_turn_duration_ms,
                thread.active_turn_started_at_unix_ms,
            );
            conversation.usage = thread.usage.clone();
        } else if let Some(thread_id) = &job.thread_id {
            match self.context.agent_runtime().read_thread(thread_id) {
                Ok(thread) => set_thread_activity(&mut conversation, &thread),
                Err(error) => conversation.error = Some(error.to_string()),
            }
        }
        conversation
    }

    fn conversation(job: &ash_symphony::Job, stage: SymphonyBoardStage) -> SymphonyConversation {
        let created_at_ms = job.issue.created_at_ms();
        // A successful run can still be awaiting human review. Only Done is final.
        let completed_at_ms = if stage == SymphonyBoardStage::Done {
            job.issue.closed_at_ms().or(job.status_changed_at_ms)
        } else {
            None
        };
        SymphonyConversation {
            pending_plan_turn_id: job.pending_plan_turn_id().cloned(),
            id: job.id.clone(),
            workflow_id: job.workflow_id.clone(),
            project_id: job.project_id.clone(),
            identifier: job.issue.identifier.clone(),
            title: job.issue.title.clone(),
            issue_url: job.issue.url.clone(),
            issue_state: (!job.issue.local).then(|| job.issue.state.clone()),
            labels: job.issue.labels.clone(),
            priority: job.issue.board_priority(),
            assignees: job.issue.assignees.clone(),
            creator: job.issue.creator.clone(),
            parent_issue_id: job.issue.parent_issue_id.clone(),
            milestone: job.issue.milestone.clone(),
            due_at_ms: job.issue.due_at_ms(),
            created_at_ms,
            updated_at_ms: job
                .updated_at_ms
                .max(job.issue.updated_at_ms())
                .or(created_at_ms),
            status_changed_at_ms: completed_at_ms.or(job.status_changed_at_ms),
            completed_at_ms,
            status: job.status,
            stage,
            session_id: job.session_id.clone(),
            thread_id: job.thread_id.clone(),
            attempt: job.attempt,
            usage: Default::default(),
            duration_ms: 0,
            error: job.error.clone(),
        }
    }

    fn symphony_store(&self) -> Result<&'ctx ash_symphony::Store, RpcError> {
        self.symphony
            .as_deref()
            .ok_or_else(|| RpcError::new(-32200, AppServerErrorName::SymphonyUnavailable))
    }
}

fn set_thread_activity(conversation: &mut SymphonyConversation, thread: &core_api::ThreadView) {
    conversation.duration_ms = duration_ms(
        thread.completed_turn_duration_ms(),
        thread.active_turn_started_at_unix_ms(),
    );
    conversation.usage = thread.usage.clone();
}

fn duration_ms(completed: u64, started: Option<u64>) -> u64 {
    completed.saturating_add(started.map_or(0, |start| ash_symphony::now().saturating_sub(start)))
}

fn error(error: ash_symphony::Error) -> RpcError {
    match error {
        ash_symphony::Error::NotFound => {
            RpcError::new(-32201, AppServerErrorName::SymphonyNotFound)
        }
        ash_symphony::Error::Conflict => {
            RpcError::new(-32202, AppServerErrorName::SymphonyConflict)
        }
        ash_symphony::Error::Invalid(detail) => {
            RpcError::with_details(-32203, AppServerErrorName::SymphonyInvalid, detail)
        }
        ash_symphony::Error::Storage(_)
        | ash_symphony::Error::Record(_)
        | ash_symphony::Error::LockPoisoned => {
            RpcError::new(-32204, AppServerErrorName::SymphonyOperationFailed)
        }
    }
}

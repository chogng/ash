use super::RpcError;
use super::decode;
use super::github_processor::github_error;
use super::result;
use super::symphony_tracker::tracked_issue;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::issues::IssueRepository;
use ash_app_server_protocol::protocol::issues::IssueState;
use ash_app_server_protocol::protocol::symphony::SymphonyControlParams;
use ash_app_server_protocol::protocol::symphony::SymphonyEnableParams;
use ash_app_server_protocol::protocol::symphony::SymphonyIssueEditor;
use ash_app_server_protocol::protocol::symphony::SymphonyIssueReadParams;
use ash_app_server_protocol::protocol::symphony::SymphonyIssueSettingsUpdateParams;
use ash_app_server_protocol::protocol::symphony::SymphonyIssueUpdateParams;
use ash_app_server_protocol::protocol::symphony::SymphonyMessagesParams;
use ash_app_server_protocol::protocol::symphony::SymphonyPublishParams;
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
use ash_symphony::GitHubSubmission;
use core_api::AgentRuntime;
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// Coordinates the existing owners needed by the symphony adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait SymphonyRequestProcessorContext:
    super::symphony_tracker::SymphonyTrackerRequestProcessorContext
{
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
    pub(super) async fn symphony_read(&self) -> Result<Value, RpcError> {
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
            if let Ok(sessions) = runtime.list_sessions_by_ids(batch).await {
                for thread in sessions.into_iter().flat_map(|session| session.threads) {
                    if thread.last_activity_at_unix_ms.is_some() {
                        summaries.insert(thread.thread_id.clone(), thread);
                    }
                }
            }
        }
        let mut conversations = Vec::new();
        for (job, stage) in jobs {
            let summary = job.thread_id.as_ref().and_then(|id| summaries.get(id));
            conversations.push(self.symphony_conversation(&job, stage, summary).await);
        }
        result(&SymphonySnapshot {
            issue_settings,
            workflows,
            conversations,
        })
    }

    pub(super) async fn symphony_submit(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: SymphonySubmitParams = decode(params)?;
        let mut labels = params.labels.unwrap_or_default();
        if let Some(priority) = params.priority {
            if priority > 4 {
                return Err(error(ash_symphony::Error::Invalid(
                    "invalid priority".into(),
                )));
            }
            if params.repository.is_some() {
                labels.push(format!("P{priority}"));
            }
        }
        if labels.len() > 100
            || labels.iter().any(|label| {
                label.trim().is_empty() || label.len() > 256 || label.chars().any(char::is_control)
            })
        {
            return Err(error(ash_symphony::Error::Invalid(
                "invalid issue labels".into(),
            )));
        }
        self.projects.validate_dispatch_owner(
            connection,
            params.project_id.as_ref(),
            params.repository.as_deref(),
        )?;
        let store = self.symphony_store()?;
        let template = params
            .template
            .unwrap_or(ash_protocol::SymphonyTemplate::Maintenance);
        let mode = params.mode.unwrap_or_default();
        let directory = Path::new(&params.directory);
        let id = if let Some(repo) = params.repository {
            let project = params.project_id.as_ref().ok_or_else(|| {
                error(ash_symphony::Error::Invalid(
                    "publishing requires a project".into(),
                ))
            })?;
            let repo = repo.to_ascii_lowercase();
            let submission = GitHubSubmission {
                labels: &labels,
                command: &params.command_id,
                project,
                directory,
                repository: &repo,
                template,
                title: &params.title,
                description: &params.prompt,
                mode,
            };
            let tracker =
                super::symphony_tracker::SymphonyTrackerRequestProcessor::new(self.context);
            store
                .publish(submission, async || {
                    tracker
                        .create_issue(&repo, &params.title, &params.prompt, &labels, cancellation)
                        .await
                })
                .await
                .map_err(super::symphony_tracker::publish_error)?
        } else {
            store
                .submit_with_fields(
                    &params.command_id,
                    params.project_id.as_ref(),
                    directory,
                    template,
                    &params.title,
                    &params.prompt,
                    mode,
                    ash_symphony::IssueFields {
                        labels,
                        priority: params.priority,
                    },
                )
                .map_err(error)?
        };
        self.submission_result(&id).await
    }

    pub(super) async fn symphony_publish(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: SymphonyPublishParams = decode(params)?;
        self.projects.validate_dispatch_owner(
            connection,
            Some(&params.project_id),
            Some(&params.repository),
        )?;
        let repo = params.repository.to_ascii_lowercase();
        let tracker = super::symphony_tracker::SymphonyTrackerRequestProcessor::new(self.context);
        let id = self
            .symphony_store()?
            .publish_local(
                &params.project_id,
                &params.id,
                &repo,
                async |title, body| {
                    tracker
                        .create_issue(&repo, title, body, &[], cancellation)
                        .await
                },
            )
            .await
            .map_err(super::symphony_tracker::publish_error)?;
        self.submission_result(&id).await
    }

    async fn issue_access(
        &self,
        connection: &super::ConnectionState,
        project: &ash_protocol::SymphonyProjectId,
        id: &str,
        repository: &IssueRepository,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<IssueAccess, RpcError> {
        let repo = format!("{}/{}", repository.owner, repository.name).to_ascii_lowercase();
        self.projects
            .validate_dispatch_owner(connection, Some(project), Some(&repo))?;
        let store = self.symphony_store()?;
        let job = store.job(id).map_err(error)?;
        let workflow = store.workflow(&job.workflow_id).map_err(error)?;
        if job.project_id.as_ref() != Some(project)
            || job.issue.local
            || repository.host != "github.com"
            || !matches!(workflow.tracker, ash_symphony::Tracker::Github { repo: ref source } if source == &repo)
        {
            return Err(error(ash_symphony::Error::Conflict));
        }
        // The job owns the issue number. A request can never redirect a card to another issue.
        let number = job
            .issue
            .id
            .strip_prefix(&format!("{repo}#"))
            .and_then(|n| n.parse().ok())
            .ok_or_else(|| error(ash_symphony::Error::Conflict))?;
        let repository = github::Repository::new(
            repository.host.clone(),
            repository.owner.clone(),
            repository.name.clone(),
        )
        .map_err(github_error)?;
        let client = self.context.github_client(cancellation).await?;
        if !client
            .authorization()
            .host
            .eq_ignore_ascii_case(&repository.host)
        {
            return Err(github_error(github::Error::AuthenticationRequired));
        }
        let access = client
            .issue_access(&repository, number)
            .await
            .map_err(github_error)?;
        let metadata = access.metadata;
        let issue = &metadata.issue;
        let state = match issue.state.as_str() {
            "open" => IssueState::Open,
            "closed" => IssueState::Closed,
            _ => {
                return Err(github_error(github::Error::InvalidResponse(
                    "Unknown issue state".into(),
                )));
            }
        };
        let tracked = tracked_issue(&repo, issue.clone());
        if store.sync_issue(&job, tracked.clone()).map_err(error)? {
            self.updates.publish_symphony_changed();
        }
        let snapshot = serde_json::to_vec(&(id, client.authorization(), &metadata))
            .map_err(|e| error(ash_symphony::Error::Record(e)))?;
        let permissions = access.permissions;
        let editor = SymphonyIssueEditor {
            revision: ash_protocol::ContentDigest::sha256(&snapshot)
                .as_str()
                .to_owned(),
            title: tracked.title,
            body: tracked.description,
            state,
            labels: tracked.labels,
            assignees: tracked.assignees,
            can_edit: permissions.viewer_can_update,
            can_close: state == IssueState::Open && permissions.viewer_can_close,
            can_reopen: state == IssueState::Closed && permissions.viewer_can_reopen,
            can_label: permissions.viewer_can_label,
            can_assign: permissions.viewer_can_assign,
        };
        Ok(IssueAccess {
            editor,
            client,
            repository,
            repo,
            metadata,
        })
    }

    pub(super) async fn symphony_issue_read(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<Value, RpcError> {
        let p: SymphonyIssueReadParams = decode(params)?;
        let access = self
            .issue_access(
                connection,
                &p.project_id,
                &p.id,
                &p.repository,
                cancellation,
            )
            .await?;
        result(&access.editor)
    }

    pub(super) async fn symphony_issue_update(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<Value, RpcError> {
        let p: SymphonyIssueUpdateParams = decode(params)?;
        let IssueAccess {
            editor,
            client,
            repository,
            repo,
            metadata,
        } = self
            .issue_access(
                connection,
                &p.project_id,
                &p.id,
                &p.repository,
                cancellation,
            )
            .await?;
        if editor.revision != p.expected_revision {
            return Err(error(ash_symphony::Error::Conflict));
        }
        if ((p.title.is_some() || p.body.is_some()) && !editor.can_edit)
            || (p.labels.is_some() && !editor.can_label)
            || (p.assignees.is_some() && !editor.can_assign)
            || (p.state == Some(IssueState::Open) && !editor.can_reopen)
            || (p.state == Some(IssueState::Closed) && !editor.can_close)
        {
            return Err(github_error(github::Error::PermissionDenied));
        }
        let store = self.symphony_store()?;
        let job = store.job(&p.id).map_err(error)?;
        let update = github::UpdateIssue {
            title: p.title.as_deref(),
            body: p.body.as_deref(),
            state: p.state.map(|state| match state {
                IssueState::Open => github::IssueState::Open,
                IssueState::Closed => github::IssueState::Closed,
            }),
            labels: p.labels.as_deref(),
            assignees: p.assignees.as_deref(),
        };
        let saved = client
            .update_issue_checked(&repository, metadata.issue.number, update, Some(metadata))
            .await
            .map_err(github_error)?;
        let saved = tracked_issue(&repo, saved);
        // GitHub can silently ignore unsupported assignments or labels. Always keep its result.
        let applied = p
            .labels
            .as_ref()
            .is_none_or(|names| same_names(names, &saved.labels))
            && p.assignees
                .as_ref()
                .is_none_or(|names| same_names(names, &saved.assignees))
            && p.title
                .as_ref()
                .is_none_or(|title| title.trim() == saved.title)
            && p.body
                .as_ref()
                .is_none_or(|body| body == &saved.description)
            && p.state.is_none_or(|state| match state {
                IssueState::Open => saved.state == "open",
                IssueState::Closed => saved.state == "closed",
            });
        store
            .sync_issue(&job, saved)
            .map_err(|_| github_error(github::Error::SubmissionUncertain))?;
        self.updates.publish_symphony_changed();
        if !applied {
            return Err(github_error(github::Error::SubmissionUncertain));
        }
        Ok(Value::Null)
    }

    async fn submission_result(&self, id: &str) -> Result<Value, RpcError> {
        self.updates.publish_symphony_changed();
        let (job, stage) = self.symphony_store()?.board_job(id).map_err(error)?;
        result(&self.symphony_conversation(&job, stage, None).await)
    }

    pub(super) fn symphony_control(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyControlParams = decode(params)?;
        let accepts_result = params.result_turn_id.is_some();
        if accepts_result && !connection.allows_workflows() {
            return Err(super::workflow_operations::invalid());
        }
        let store = self.symphony_store()?;
        match (params.control, params.plan_turn_id, params.result_turn_id) {
            (SymphonyControl::Complete, None, Some(turn)) => {
                store.accept_result(&params.command_id, &params.id, &turn)
            }
            (SymphonyControl::Run, Some(turn), None) => {
                store.approve_plan(&params.command_id, &params.id, &turn)
            }
            (control, None, None) => store.control(&params.command_id, &params.id, control),
            _ => Err(ash_symphony::Error::Invalid(
                "invalid turn for this action".into(),
            )),
        }
        .map_err(error)?;
        self.updates.publish_symphony_changed();
        if accepts_result {
            self.updates.publish_workflow_changed();
        }
        Ok(Value::Null)
    }

    pub(super) async fn symphony_update_issue_settings(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SymphonyIssueSettingsUpdateParams = decode(params)?;
        self.projects
            .validate_settings_change(connection, &params.change)
            .await?;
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
        self.projects
            .validate_dispatch_owner(connection, Some(&params.project_id), None)?;
        store
            .configure_automation(
                &params.command_id,
                &params.project_id,
                &params.workflow_id,
                params.enabled,
                params.automation.as_ref(),
            )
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
            .validate_dispatch_owner(connection, project_id.as_ref(), None)?;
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

    pub(super) async fn symphony_messages(&self, params: &Value) -> Result<Value, RpcError> {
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
                .await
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

    async fn symphony_conversation(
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
            match self.context.agent_runtime().read_thread(thread_id).await {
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
            backlog: job.published_backlog().then_some(true),
            plan_first: (!job.issue.local && job.plan_first()).then_some(true),
            pending_plan_turn_id: job.pending_plan_turn_id().cloned(),
            review_turn_id: if stage == SymphonyBoardStage::InReview {
                job.review_turn_id().cloned()
            } else {
                None
            },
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

struct IssueAccess {
    editor: SymphonyIssueEditor,
    client: github::GitHub,
    repository: github::Repository,
    repo: String,
    metadata: github::IssueMetadata,
}

fn same_names(expected: &[String], actual: &[String]) -> bool {
    expected.len() == actual.len()
        && expected
            .iter()
            .all(|name| actual.iter().any(|item| item.eq_ignore_ascii_case(name)))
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

pub(super) fn error(error: ash_symphony::Error) -> RpcError {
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
        ash_symphony::Error::Open(_)
        | ash_symphony::Error::Storage(_)
        | ash_symphony::Error::Record(_)
        | ash_symphony::Error::LockPoisoned => {
            RpcError::new(-32204, AppServerErrorName::SymphonyOperationFailed)
        }
    }
}

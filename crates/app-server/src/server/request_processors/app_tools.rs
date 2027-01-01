#[cfg(test)]
#[path = "../comparison_submission_tests.rs"]
mod comparison_submission_tests;
#[cfg(test)]
#[path = "../ide_display_tests.rs"]
mod ide_display_tests;
#[path = "app_tools/sheets.rs"]
mod sheets;

use super::operations::SessionMutation;
use super::project_projection;
use app_tools::AppToolContext;
use app_tools::AppToolOperation;
use app_tools::ModelEvaluationSelection;
use app_tools::ModelEvaluationWorkspace;
use app_tools::OpenTarget;
use ash_app_server_protocol::protocol::app_tools::AppHostOperation;
use ash_app_server_protocol::protocol::app_tools::AppHostRequestParams;
use ash_app_server_protocol::protocol::app_tools::AppHostResult;
use ash_app_server_protocol::protocol::app_tools::ArtifactInitialContent;
use ash_app_server_protocol::protocol::app_tools::ModelComparisonSelection;
use ash_app_server_protocol::protocol::app_tools::ModelComparisonWorkspaceMode;
use ash_app_server_protocol::protocol::automation::AutomationDeleteParams;
use ash_app_server_protocol::protocol::automation::AutomationRunParams;
use ash_app_server_protocol::protocol::automation::AutomationRunsParams;
use ash_app_server_protocol::protocol::automation::AutomationStopParams;
use ash_app_server_protocol::protocol::automation::AutomationWriteParams;
use ash_app_server_protocol::protocol::registry::host_requests;
use ash_app_server_protocol::protocol::session::SessionCreateParams;
use ash_async_utils::CancellationToken;
use ash_protocol::CommandId;
use ash_protocol::ThreadItem;
use ash_protocol::TurnId;
use core_api::CoreError;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;

#[derive(Clone, Copy, Eq, PartialEq)]
enum TaskDirectoryAccess {
    Read,
    Execute,
}

/// Coordinates the existing owners needed by the app tools adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait AppToolsRequestProcessorContext: Send + Sync {
    fn project_source(&self, thread: &ash_protocol::ThreadId) -> Option<std::path::PathBuf>;
    async fn start_background_task(
        &self,
        context: &AppToolContext,
        parent: &core_api::TurnView,
        objective: String,
        cancellation: &CancellationToken,
    ) -> Result<Value, super::RpcError>;
    async fn record_pull_request_artifact(
        &self,
        context: &AppToolContext,
        repository: &github::Repository,
        number: u64,
    ) -> Result<(), CoreError>;
    fn list_sessions_page(
        &self,
        query: &thread_store::SessionCatalogQuery,
    ) -> impl std::future::Future<Output = Result<thread_store::SessionCatalogPage, CoreError>> + Send;
    async fn archive_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError>;
    async fn create_session(
        &self,
        params: ash_app_server_protocol::protocol::session::SessionCreateParams,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError>;
    async fn fork_session_request(
        &self,
        mutation: super::operations::SessionMutation,
        parent_thread_id: ash_protocol::ThreadId,
        title: String,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionThreadResult, super::RpcError>;
    async fn read_session_thread_snapshot(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<core_api::ThreadView, super::RpcError>;
    async fn restore_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError>;
    fn session_thread_read(
        &self,
        params: &serde_json::Value,
    ) -> impl std::future::Future<Output = Result<serde_json::Value, super::RpcError>> + Send;
    async fn session_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<ash_protocol::Session, super::RpcError>;
}

pub(super) struct AppToolsRequestProcessor<'ctx, C: AppToolsRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    projects: &'ctx Option<std::sync::Arc<ash_projects::ProjectCoordinator>>,
    automation_processor: &'ctx super::automation_operations::AutomationRequestProcessor,
    canvas: Option<&'ctx super::canvas::CanvasRuntime>,
    client_host: &'ctx super::Arc<crate::client_host::ClientHost>,
    environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
}

impl<'ctx, C: AppToolsRequestProcessorContext + ?Sized> AppToolsRequestProcessor<'ctx, C> {
    pub(super) fn new(
        context: &'ctx C,
        projects: &'ctx Option<std::sync::Arc<ash_projects::ProjectCoordinator>>,
        automation_processor: &'ctx super::automation_operations::AutomationRequestProcessor,
        canvas: Option<&'ctx super::canvas::CanvasRuntime>,
        client_host: &'ctx super::Arc<crate::client_host::ClientHost>,
        environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
    ) -> Self {
        Self {
            context,
            projects,
            automation_processor,
            canvas,
            client_host,
            environment_runtime,
        }
    }
}

impl<'ctx, C: AppToolsRequestProcessorContext + ?Sized> AppToolsRequestProcessor<'ctx, C> {
    pub(super) async fn execute_app_tool(
        &self,
        operation: AppToolOperation,
        context: &AppToolContext,
        cancellation: &CancellationToken,
    ) -> Result<Value, CoreError> {
        let caller = self
            .context
            .read_session_thread_snapshot(&context.session_id, &context.thread_id)
            .await
            .map_err(rpc_error)?;
        let command_id = CommandId::new(format!(
            "app-tool:{}:{}:{}",
            context.thread_id, context.turn_id, context.call_id
        ))
        .map_err(|error| CoreError::Execution(error.to_string()))?;
        let automation_access = || {
            self.client_host
                .binding(&context.thread_id, &context.turn_id)
                .ok()
                .flatten()
                .map(|binding| binding.automations)
                .unwrap_or_default()
        };
        let host_operation = match operation {
            AppToolOperation::AshExtensionCreate {
                directory,
                name,
                template,
            } => AppHostOperation::AshExtensionCreate {
                directory: self
                    .validate_extension_directory(
                        &directory,
                        context,
                        ash_file_access::Permission::WriteFiles,
                    )
                    .await?,
                name,
                template,
            },
            AppToolOperation::AshExtensionCheck { directory } => {
                AppHostOperation::AshExtensionCheck {
                    directory: self
                        .validate_extension_directory(
                            &directory,
                            context,
                            ash_file_access::Permission::ReadFiles,
                        )
                        .await?,
                }
            }
            AppToolOperation::AshExtensionRun { directory, target } => {
                AppHostOperation::AshExtensionRun {
                    directory: self
                        .validate_extension_directory(
                            &directory,
                            context,
                            ash_file_access::Permission::ExecuteCommands,
                        )
                        .await?,
                    target,
                }
            }
            AppToolOperation::ReadAttemptComparison {} => {
                return comparison_evidence(&caller.items, &context.turn_id);
            }
            AppToolOperation::CompleteAttemptComparison { verdict_json } => {
                let evidence = submission_evidence(&caller.items, &context.turn_id)?;
                let verdict: Value = serde_json::from_str(&verdict_json).map_err(json_error)?;
                super::comparison_verdict::validate(&evidence, &verdict, cancellation).await?;
                return Ok(json!({"verdict": verdict}));
            }
            AppToolOperation::ListThreads {
                archived,
                limit,
                cursor,
            } => {
                let page = self
                    .context
                    .list_sessions_page(&thread_store::SessionCatalogQuery {
                        search: None,
                        after: cursor,
                        limit,
                        access: None,
                        archived: Some(archived),
                    })
                    .await?;
                return Ok(json!({"sessions": page.sessions, "next_cursor": page.next_cursor}));
            }
            AppToolOperation::ReadThread {
                session_id,
                thread_id,
            } => {
                let params = json!({
                    "sessionId": session_id,
                    "threadId": thread_id,
                    "history": {"type": "latest", "turnLimit": 20},
                });
                return self
                    .context
                    .session_thread_read(&params)
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::CreateThread { title } => {
                let caller = self
                    .context
                    .session_view(&context.session_id)
                    .await
                    .map_err(rpc_error)?;
                return serde_json::to_value(
                    self.context
                        .create_session(SessionCreateParams {
                            defer_catalog: false,
                            access: caller.access,
                            agent_id: None,
                            agent: Default::default(),
                            command_id,
                            title,
                            execution_target: caller.execution_target,
                            branch_name: None,
                            worktree_start: None,
                            environment_variables: None,
                        })
                        .await
                        .map_err(rpc_error)?,
                )
                .map_err(json_error);
            }
            AppToolOperation::ForkThread {
                session_id,
                thread_id,
                title,
            } => {
                return serde_json::to_value(
                    self.context
                        .fork_session_request(
                            SessionMutation {
                                command_id,
                                session_id,
                            },
                            thread_id,
                            title,
                        )
                        .await
                        .map_err(rpc_error)?,
                )
                .map_err(json_error);
            }
            AppToolOperation::SetThreadArchived {
                session_id,
                archived,
            } => {
                if archived && session_id == context.session_id {
                    return Err(CoreError::Execution(
                        "cannot archive the task executing this tool".into(),
                    ));
                }
                let mutation = SessionMutation {
                    command_id,
                    session_id,
                };
                let result = if archived {
                    self.context.archive_session_request(mutation).await
                } else {
                    self.context.restore_session_request(mutation).await
                };
                return serde_json::to_value(result.map_err(rpc_error)?).map_err(json_error);
            }
            AppToolOperation::StartBackgroundTask { objective } => {
                let denied =
                    || CoreError::Policy("Background tasks require an active conversation".into());
                let parent = caller
                    .turns
                    .last()
                    .filter(|turn| {
                        turn.turn_id == context.turn_id
                            && turn.status == ash_protocol::TurnStatus::Running
                            && turn.kind == ash_protocol::TurnKind::Coding
                            && turn.execution_approach().is_default()
                            && caller.origin == ash_protocol::ThreadOrigin::Root
                    })
                    .ok_or_else(denied)?;
                let binding = self
                    .client_host
                    .binding(&context.thread_id, &context.turn_id)
                    .ok()
                    .flatten()
                    .ok_or_else(denied)?;
                if !self.client_host.allows_workflows(binding.connection_id) {
                    return Err(denied());
                }
                return self
                    .context
                    .start_background_task(context, parent, objective, cancellation)
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::ProposeWorkflowTask { route, objective } => {
                let denied =
                    || CoreError::Policy("Workflow proposals require the main conversation".into());
                let catalog = self
                    .projects
                    .as_deref()
                    .and_then(ash_projects::ProjectCoordinator::workflows)
                    .ok_or_else(denied)?;
                let main = catalog
                    .for_session(&context.session_id)
                    .await
                    .map_err(|e| CoreError::Execution(e.to_string()))?
                    .filter(|record| record.thread_id == context.thread_id)
                    .ok_or_else(denied)?;
                if objective.trim().is_empty() || objective.len() > 4000 {
                    return Err(CoreError::Policy("Invalid task objective".into()));
                }
                let proposal = ash_protocol::WorkflowProposal {
                    command_id: CommandId::new(format!(
                        "proposal:{:x}",
                        sha2::Sha256::digest(
                            serde_json::to_vec(&(
                                &context.session_id,
                                &context.thread_id,
                                &context.turn_id,
                                &context.call_id
                            ))
                            .map_err(json_error)?
                        )
                    ))
                    .map_err(|_| denied())?,
                    turn_id: context.turn_id.clone(),
                    route,
                    objective,
                };
                catalog
                    .propose(&main.workflow_id, &proposal)
                    .await
                    .map_err(|e| CoreError::Execution(e.to_string()))?;
                return Ok(
                    json!({"status":"awaiting_confirmation","commandId":proposal.command_id}),
                );
            }
            AppToolOperation::ListProjects {} => {
                let projects = self
                    .projects
                    .as_deref()
                    .ok_or_else(|| CoreError::Execution("projects are unavailable".into()))?
                    .list()
                    .map_err(|error| CoreError::Execution(error.to_string()))?;
                let summaries: Vec<_> = projects.iter().map(project_projection::summary).collect();
                return Ok(json!({"projects": summaries}));
            }
            AppToolOperation::RecordPullRequestArtifact {
                host,
                owner,
                repository,
                number,
            } => {
                if cancellation.is_cancelled() {
                    return Err(CoreError::Execution("artifact recording cancelled".into()));
                }
                let repository = github::Repository::new(host, owner, repository)
                    .map_err(|error| CoreError::Policy(error.to_string()))?;
                self.context
                    .record_pull_request_artifact(context, &repository, number)
                    .await?;
                return Ok(json!({"recorded":true}));
            }
            AppToolOperation::AutomationList {} => {
                return self
                    .automation_processor
                    .automation_list(automation_access().scope)
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::AutomationView { id } => {
                return self
                    .automation_processor
                    .automation_view(&id, automation_access().scope)
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::AutomationRuns { id } => {
                return self
                    .automation_processor
                    .automation_runs(
                        AutomationRunsParams {
                            id,
                            limit: 20,
                            include_workflows: None,
                        },
                        automation_access().scope,
                    )
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::AutomationSave {
                id,
                expected_revision,
                definition,
                status,
            } => {
                let access = automation_access();
                if definition.project_id.is_some() && !access.allow_projects {
                    return Err(CoreError::Policy(
                        "project schedules require a product host".into(),
                    ));
                }
                if definition.session != ash_protocol::AutomationSession::NewChat {
                    self.validate_app_path(&definition.directory, context)?;
                }
                if let ash_protocol::AutomationSession::Continue {
                    session_id,
                    thread_id,
                } = &definition.session
                {
                    self.context
                        .read_session_thread_snapshot(session_id, thread_id)
                        .await
                        .map_err(rpc_error)?;
                }
                return self
                    .automation_processor
                    .automation_write(
                        AutomationWriteParams {
                            command_id: automation_command_id(context),
                            id,
                            expected_revision,
                            definition,
                            status,
                        },
                        access.scope,
                    )
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::AutomationDelete {
                id,
                expected_revision,
            } => {
                return self
                    .automation_processor
                    .automation_delete(
                        AutomationDeleteParams {
                            include_workflows: None,
                            id,
                            expected_revision,
                        },
                        automation_access().scope,
                    )
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::AutomationRun { id } => {
                return self
                    .automation_processor
                    .automation_run(
                        AutomationRunParams {
                            include_workflows: None,
                            id,
                            command_id: automation_command_id(context),
                        },
                        automation_access().scope,
                    )
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::AutomationStop { run_id } => {
                return self
                    .automation_processor
                    .automation_stop(
                        AutomationStopParams {
                            run_id,
                            include_workflows: None,
                        },
                        automation_access().scope,
                    )
                    .await
                    .map_err(rpc_error);
            }
            AppToolOperation::CreateArtifact {
                kind,
                title,
                content,
            } => {
                if let ArtifactInitialContent::Sheet { rows } = &content {
                    sheets::validate_creation(rows)?;
                }
                AppHostOperation::CreateArtifact {
                    kind,
                    title,
                    content,
                }
            }
            AppToolOperation::ReadBoundArtifact { object_id, sheet } => {
                AppHostOperation::ReadBoundArtifact { object_id, sheet }
            }
            AppToolOperation::SearchArtifactAssets { query, offset } => {
                AppHostOperation::SearchArtifactAssets { query, offset }
            }
            AppToolOperation::ListDesignSystems { offset } => {
                AppHostOperation::ListDesignSystems { offset }
            }
            AppToolOperation::DraftDesignSystem {
                name,
                tokens_json,
                guidance,
                sources,
            } => AppHostOperation::DraftDesignSystem {
                name,
                tokens_json,
                guidance,
                sources,
            },
            AppToolOperation::ReadBoundData { offset } => {
                AppHostOperation::ReadBoundData { offset }
            }
            AppToolOperation::EditBoundData { revision, edits } => {
                AppHostOperation::EditBoundData { revision, edits }
            }
            AppToolOperation::EditBoundDocument { revision, edits } => {
                AppHostOperation::EditBoundDocument { revision, edits }
            }
            AppToolOperation::EditBoundSheet { revision, edits } => {
                sheets::validate_edits(&edits)?;
                AppHostOperation::EditBoundSheet { revision, edits }
            }
            AppToolOperation::EditBoundCanvas { revision, edits } => {
                AppHostOperation::EditBoundCanvas { revision, edits }
            }
            AppToolOperation::ExportBoundCanvas {
                revision,
                filename,
                frame,
                scale,
            } => {
                let denied = || {
                    CoreError::Policy(
                        "Canvas export requires a saved binding and a writable local project"
                            .into(),
                    )
                };
                let accepted = caller
                    .turns
                    .iter()
                    .find(|turn| turn.turn_id == context.turn_id)
                    .ok_or_else(denied)?;
                let intent = accepted
                    .tool_profile
                    .as_ref()
                    .and_then(|profile| profile.artifact())
                    .ok_or_else(denied)?;
                let Some(ash_protocol::SessionExecutionTarget::Local { root }) =
                    &accepted.directory
                else {
                    return Err(denied());
                };
                let binding = self
                    .client_host
                    .binding(&context.thread_id, &context.turn_id)
                    .map_err(host_error)?
                    .and_then(|owner| owner.canvas)
                    .filter(|turn| turn.native_only)
                    .ok_or_else(denied)?;
                let authorization = self
                    .workspace_authorizations(
                        &context.session_id,
                        &context.thread_id,
                        ash_file_access::Permission::WriteFiles,
                    )?
                    .into_iter()
                    .find(|proof| {
                        proof.dir().canonical_path() == root
                            && proof.ensure_active().is_ok()
                            && proof.path_policy().allows(
                                std::path::Path::new(&filename),
                                ash_file_access::PathOperation::Write,
                            )
                    })
                    .ok_or_else(denied)?;
                return self
                    .canvas
                    .ok_or_else(denied)?
                    .export(
                        &binding,
                        intent,
                        context,
                        super::canvas::Export {
                            revision,
                            filename,
                            frame,
                            scale: scale.unwrap_or(1.0),
                            authorization,
                        },
                        cancellation,
                    )
                    .await;
            }
            AppToolOperation::GetComparisonModels { workspace_mode } => {
                AppHostOperation::GetComparisonModels {
                    workspace_mode: comparison_workspace(workspace_mode),
                }
            }
            AppToolOperation::CreateModelComparison {
                workspace_mode,
                prompt,
                attempts,
                judge,
                synthesizer,
            } => {
                if matches!(caller.origin, ash_protocol::ThreadOrigin::Comparison { .. })
                    || comparison_evidence(&caller.items, &context.turn_id).is_ok()
                {
                    return Err(CoreError::Policy(
                        "comparison participants cannot launch further comparisons".into(),
                    ));
                }
                AppHostOperation::CreateModelComparison {
                    workspace_mode: comparison_workspace(workspace_mode),
                    prompt,
                    attempts: attempts.into_iter().map(comparison_selection).collect(),
                    judge: judge.map(comparison_selection),
                    synthesizer: synthesizer.map(comparison_selection),
                }
            }
            AppToolOperation::ListModelComparisons {
                include_archived,
                workspace,
                comparison_ids,
                cursor,
            } => AppHostOperation::ListModelComparisons {
                include_archived,
                workspace,
                comparison_ids,
                cursor,
            },
            AppToolOperation::ReadModelComparison { comparison_id } => {
                AppHostOperation::ReadModelComparison { comparison_id }
            }
            AppToolOperation::CloudTest {
                os,
                device,
                command,
            } => {
                // Only the approved local request can nominate the checkout. Keep the
                // request alive until the initiating window consumes it or disconnects.
                let turn = caller
                    .turns
                    .iter()
                    .find(|t| t.turn_id == context.turn_id)
                    .ok_or_else(|| CoreError::Policy("Missing Cloud test turn".into()))?;
                let repo = self.cloud_test_root(context, turn)?;
                let mut file = tempfile::Builder::new()
                    .prefix("ash-cloud-test-")
                    .rand_bytes(32)
                    .tempfile()
                    .map_err(|e| CoreError::Execution(e.to_string()))?;
                serde_json::to_writer(
                    &mut file,
                    &json!({
                        "repo": repo, "os": os, "device": device, "command": command,
                        "includeUntracked": true,
                    }),
                )
                .map_err(json_error)?;
                let path = file.into_temp_path();
                let ticket = path.file_name().unwrap().to_string_lossy().into_owned();
                return self
                    .execute_app_host(
                        AppHostOperation::CloudTest { ticket },
                        context,
                        None,
                        cancellation,
                    )
                    .await;
            }
            AppToolOperation::CloudTestResult { job_id } => {
                cloud_test_result(&caller.items, job_id.as_deref())?
            }
            AppToolOperation::TasksList { directory } => {
                let directory = self
                    .validate_task_directory(&directory, context, TaskDirectoryAccess::Read)
                    .await?;
                AppHostOperation::TasksList { directory }
            }
            AppToolOperation::TasksDescribe {
                directory,
                task_id,
                revision,
            } => {
                let directory = self
                    .validate_task_directory(&directory, context, TaskDirectoryAccess::Execute)
                    .await?;
                AppHostOperation::TasksDescribe {
                    directory,
                    task_id,
                    revision,
                }
            }
            AppToolOperation::TasksRun {
                directory,
                task_id,
                revision,
            } => {
                let directory = self
                    .validate_task_directory(&directory, context, TaskDirectoryAccess::Execute)
                    .await?;
                AppHostOperation::TasksRun {
                    directory,
                    task_id,
                    revision,
                }
            }
            AppToolOperation::TasksStatus { directory, run_id } => {
                let directory = self
                    .validate_task_directory(&directory, context, TaskDirectoryAccess::Read)
                    .await?;
                AppHostOperation::TasksStatus { directory, run_id }
            }
            AppToolOperation::TasksOutput {
                directory,
                run_id,
                cursor,
                max_characters,
            } => {
                let directory = self
                    .validate_task_directory(&directory, context, TaskDirectoryAccess::Read)
                    .await?;
                AppHostOperation::TasksOutput {
                    directory,
                    run_id,
                    cursor,
                    max_characters,
                }
            }
            AppToolOperation::TasksCancel { directory, run_id } => {
                let directory = self
                    .validate_task_directory(&directory, context, TaskDirectoryAccess::Execute)
                    .await?;
                AppHostOperation::TasksCancel { directory, run_id }
            }
            AppToolOperation::OpenInAsh { target } => match target {
                OpenTarget::File { path, line } => {
                    self.validate_app_path(&path, context)?;
                    AppHostOperation::OpenFile { path, line }
                }
                OpenTarget::Browser { url } => {
                    let parsed = url::Url::parse(&url)
                        .map_err(|error| CoreError::Policy(error.to_string()))?;
                    if !matches!(parsed.scheme(), "http" | "https") {
                        return Err(CoreError::Policy(
                            "browser targets require http or https".into(),
                        ));
                    }
                    AppHostOperation::OpenBrowser { url }
                }
                OpenTarget::Terminal {} => AppHostOperation::OpenTerminal {},
                OpenTarget::Review { original, modified } => {
                    self.validate_app_path(&original, context)?;
                    self.validate_app_path(&modified, context)?;
                    AppHostOperation::OpenReview { original, modified }
                }
            },
            AppToolOperation::NavigateToAshPage {
                session_id,
                thread_id,
            } => {
                self.context
                    .read_session_thread_snapshot(&session_id, &thread_id)
                    .await
                    .map_err(rpc_error)?;
                AppHostOperation::Navigate {
                    session_id,
                    thread_id,
                }
            }
            AppToolOperation::ListSidebarSections {} => AppHostOperation::ListSections {},
            AppToolOperation::CreateSidebarSection { name } => {
                AppHostOperation::CreateSection { name }
            }
            AppToolOperation::RenameSidebarSection { section_id, name } => {
                AppHostOperation::RenameSection { section_id, name }
            }
            AppToolOperation::DeleteSidebarSection { section_id } => {
                AppHostOperation::DeleteSection { section_id }
            }
            AppToolOperation::MoveThreadToSidebarSection {
                session_id,
                section_id,
            } => {
                self.context
                    .session_view(&session_id)
                    .await
                    .map_err(rpc_error)?;
                AppHostOperation::MoveSession {
                    session_id,
                    section_id,
                }
            }
            AppToolOperation::ReorderSection {
                section_id,
                session_ids,
            } => AppHostOperation::ReorderSection {
                section_id,
                session_ids,
            },
            AppToolOperation::CheckAppUpdate {} => AppHostOperation::CheckUpdate {},
            AppToolOperation::FireConfetti {} => AppHostOperation::Confetti {},
        };
        let artifact = caller
            .turns
            .iter()
            .find(|turn| turn.turn_id == context.turn_id)
            .and_then(|turn| turn.tool_profile.as_ref()?.artifact());
        if let AppHostOperation::CreateArtifact { kind, .. } = &host_operation
            && !matches!(artifact, Some(ash_protocol::ArtifactIntent::Create { kind: requested, .. }) if kind == requested)
        {
            return Err(CoreError::Policy(
                "Artifact creation does not match the submitted intent".into(),
            ));
        }
        let system_tool = match &host_operation {
            AppHostOperation::ListDesignSystems { .. } => Some("list_design_systems"),
            AppHostOperation::DraftDesignSystem { .. } => Some("draft_design_system"),
            _ => None,
        };
        if let Some(tool) = system_tool
            && !artifact.is_some_and(|intent| app_tools::artifact_tools(intent).contains(&tool))
        {
            return Err(CoreError::Policy(
                "Design system tool is outside the submitted artifact scope".into(),
            ));
        }
        self.execute_app_host(host_operation, context, artifact, cancellation)
            .await
    }

    async fn open_local_directory(
        &self,
        directory: &str,
        context: &AppToolContext,
    ) -> Result<ash_file_access::Dir, CoreError> {
        if matches!(
            self.context
                .session_view(&context.session_id)
                .await
                .map_err(rpc_error)?
                .execution_target,
            Some(
                ash_protocol::SessionExecutionTarget::Ssh { .. }
                    | ash_protocol::SessionExecutionTarget::Provider { .. }
            )
        ) {
            return Err(CoreError::Policy(
                "IDE workspace access is only available for local execution targets".into(),
            ));
        }
        if !std::path::Path::new(directory).is_absolute() {
            return Err(CoreError::Policy(
                "workspace directory must be absolute".into(),
            ));
        }
        ash_file_access::Dir::open_local(directory)
            .map_err(|error| CoreError::Execution(error.to_string()))
    }

    async fn validate_extension_directory(
        &self,
        directory: &str,
        context: &AppToolContext,
        permission: ash_file_access::Permission,
    ) -> Result<String, CoreError> {
        let dir = self.open_local_directory(directory, context).await?;
        let path = dir.canonical_path();
        let access = if permission == ash_file_access::Permission::WriteFiles {
            ash_file_access::PathOperation::Write
        } else {
            ash_file_access::PathOperation::Read
        };
        // A normal IDE folder is an environment grant. Managed checkouts and
        // explicitly added session roots are separate sources of authority.
        let authorized =
            |permission, operation| -> Result<bool, CoreError> {
                Ok(self
                    .workspace_authorizations(&context.session_id, &context.thread_id, permission)?
                    .iter()
                    .any(|authorization| {
                        authorization.ensure_active().is_ok()
                            && authorization.dir().strip_canonical_prefix(path).is_ok_and(
                                |relative| authorization.path_policy().allows(relative, operation),
                            )
                    }))
            };
        if authorized(permission, access)?
            && (permission == ash_file_access::Permission::ReadFiles
                || authorized(
                    ash_file_access::Permission::ReadFiles,
                    ash_file_access::PathOperation::Read,
                )?)
        {
            return Ok(path.to_string_lossy().into_owned());
        }
        Err(CoreError::Policy(
            "extension project is outside the caller's granted capabilities".into(),
        ))
    }

    /// Use the calling turn's frozen checkout, including its uncommitted
    /// worktree edits. Neither a focused editor nor a different grant can
    /// substitute a directory if the binding has changed since submission.
    fn cloud_test_root(
        &self,
        context: &AppToolContext,
        turn: &core_api::TurnView,
    ) -> Result<std::path::PathBuf, CoreError> {
        use ash_file_access::Permission;
        use ash_protocol::SessionExecutionTarget;
        let Some(SessionExecutionTarget::Local { root }) = turn.directory.as_ref() else {
            return Err(CoreError::Policy(
                "Open a local Git project in this conversation before running a Cloud test".into(),
            ));
        };
        let source = self.context.project_source(&context.thread_id);
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let grants = &runtime.dir_grants;
        let session = grants.session_grants(&context.session_id);
        let thread = grants.thread_grant(&context.thread_id);
        let grant = thread
            .iter()
            .chain(&session)
            .find(|grant| grant.dir().canonical_path() == root)
            .ok_or_else(|| {
                CoreError::Policy(
                    "The current project is no longer granted to this conversation".into(),
                )
            })?;
        // A managed working copy has host-issued permissions of its own.
        // An explicit read-only grant on its source still bounds remote tests.
        let project = session.iter().filter(|g| {
            let path = g.dir().canonical_path();
            path == root || source.as_deref() == Some(path)
        });
        for entry in std::iter::once(grant).chain(project) {
            for permission in [Permission::ReadFiles, Permission::ExecuteCommands] {
                entry.authorize(permission).map_err(|_| {
                    CoreError::Policy(
                        "Cloud tests require read and execution access to the current project"
                            .into(),
                    )
                })?;
            }
        }
        Ok(root.clone())
    }

    async fn validate_task_directory(
        &self,
        directory: &str,
        context: &AppToolContext,
        access: TaskDirectoryAccess,
    ) -> Result<String, CoreError> {
        let dir = self.open_local_directory(directory, context).await?;
        let path = dir.canonical_path();
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !runtime
            .dir_grants
            .list(&context.session_id)
            .iter()
            .any(|entry| {
                entry
                    .permissions()
                    .allows(ash_file_access::Permission::ReadFiles)
                    && (access == TaskDirectoryAccess::Read
                        || entry
                            .permissions()
                            .allows(ash_file_access::Permission::ExecuteCommands))
                    && entry.dir().strip_canonical_prefix(path).is_ok()
            })
        {
            return Err(CoreError::Policy(
                "task directory is outside the caller's granted capabilities".into(),
            ));
        }
        Ok(path.to_string_lossy().into_owned())
    }

    /// Uses execution's live read grants: the Thread checkout and environment root are both
    /// available for absolute paths, with configured and explicit Session directories additive.
    pub(super) fn display_read_authorizations(
        &self,
        session: &ash_protocol::SessionId,
        thread: &ash_protocol::ThreadId,
    ) -> Result<Vec<ash_file_access::Authorization>, CoreError> {
        self.workspace_authorizations(session, thread, ash_file_access::Permission::ReadFiles)
    }

    fn workspace_authorizations(
        &self,
        session: &ash_protocol::SessionId,
        thread: &ash_protocol::ThreadId,
        permission: ash_file_access::Permission,
    ) -> Result<Vec<ash_file_access::Authorization>, CoreError> {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut authorizations: Vec<ash_file_access::Authorization> = match runtime
            .dir_grants
            .thread_scope(thread, permission)
            .map_err(|error| CoreError::Policy(error.to_string()))?
        {
            Some(scope) => scope.authorizations().cloned().collect(),
            None => runtime
                .selected_grant
                .as_ref()
                .and_then(|grant| grant.authorize(permission).ok())
                .into_iter()
                .collect(),
        };
        if let Some(default) = runtime
            .selected_grant
            .as_ref()
            .and_then(|grant| grant.authorize(permission).ok())
            && !authorizations
                .iter()
                .any(|authorization| authorization.dir() == default.dir())
        {
            authorizations.push(default);
        }
        authorizations.extend(
            runtime
                .dirs
                .values()
                .filter_map(|dir| dir.grant.authorize(permission).ok()),
        );
        if let Some(snapshot) = runtime
            .dir_grants
            .snapshot_for(session, permission)
            .map_err(|error| CoreError::Policy(error.to_string()))?
        {
            authorizations.extend(snapshot.authorizations().iter().cloned());
        }
        if let Some(primary) = &runtime.selected_grant {
            authorizations = authorizations
                .into_iter()
                .map(|authorization| authorization.constrained_by(primary.path_policy()))
                .collect();
        }
        Ok(authorizations)
    }

    fn validate_app_path(&self, path: &str, context: &AppToolContext) -> Result<(), CoreError> {
        let path = std::path::Path::new(path);
        if !path.is_absolute() {
            return Err(CoreError::Policy(
                "application file targets require absolute paths".into(),
            ));
        }
        // Canonical paths prevent '..' and symlinks from escaping the caller's granted directory.
        let path = ash_utils_absolute_path::canonicalize_native(path)
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        if !self
            .display_read_authorizations(&context.session_id, &context.thread_id)?
            .iter()
            .any(|authorization| {
                authorization.ensure_active().is_ok()
                    && authorization
                        .dir()
                        .strip_canonical_prefix(&path)
                        .is_ok_and(|relative| {
                            authorization
                                .path_policy()
                                .allows(relative, ash_file_access::PathOperation::Read)
                        })
            })
        {
            return Err(CoreError::Policy(
                "application target is outside the task's granted directories".into(),
            ));
        }
        Ok(())
    }

    async fn execute_app_host(
        &self,
        operation: AppHostOperation,
        context: &AppToolContext,
        artifact: Option<&ash_protocol::ArtifactIntent>,
        cancellation: &CancellationToken,
    ) -> Result<Value, CoreError> {
        let binding = self
            .client_host
            .binding(&context.thread_id, &context.turn_id)
            .map_err(host_error)?
            .ok_or_else(|| CoreError::Execution("this turn has no application window".into()))?;
        if let (Some(runtime), Some(turn), Some(intent)) = (self.canvas, &binding.canvas, artifact)
            && let Some(result) = runtime
                .route(turn, intent, &operation, context, cancellation)
                .await?
        {
            return Ok(result);
        }
        if let Some(target) = binding.ide.as_ref() {
            let request = match &operation {
                AppHostOperation::OpenFile { path, line } => Some(
                    ash_app_server_protocol::protocol::ide::IdeHostRequest::OpenFile {
                        path: path.clone(),
                        line: *line,
                    },
                ),
                AppHostOperation::OpenReview { original, modified } => Some(
                    ash_app_server_protocol::protocol::ide::IdeHostRequest::OpenReview {
                        original: original.clone(),
                        modified: modified.clone(),
                    },
                ),
                _ => None,
            };
            if let Some(request) = request {
                let paths = match &request {
                    ash_app_server_protocol::protocol::ide::IdeHostRequest::OpenFile {
                        path,
                        ..
                    } => vec![path],
                    ash_app_server_protocol::protocol::ide::IdeHostRequest::OpenReview {
                        original,
                        modified,
                    } => vec![original, modified],
                    ash_app_server_protocol::protocol::ide::IdeHostRequest::Context { .. }
                    | ash_app_server_protocol::protocol::ide::IdeHostRequest::OpenConversation {
                        ..
                    } => {
                        unreachable!()
                    }
                };
                if paths.iter().any(|path| {
                    !ash_utils_absolute_path::canonicalize_native(path).is_ok_and(|canonical| {
                        target.window.roots.iter().any(|root| {
                            let root = std::path::Path::new(root);
                            ash_utils_path::strip_native_prefix(&canonical, root).is_ok()
                                && ash_utils_path::strip_native_prefix(
                                    std::path::Path::new(path),
                                    root,
                                )
                                .is_ok()
                        })
                    })
                }) {
                    return Err(CoreError::Policy(
                        "IDE display target is outside the selected workspace".into(),
                    ));
                }
                return match target
                    .request(&request, cancellation)
                    .await
                    .map_err(host_error)?
                {
                    ash_app_server_protocol::protocol::ide::IdeHostResult::Opened {} => {
                        Ok(json!({ "opened": true }))
                    }
                    ash_app_server_protocol::protocol::ide::IdeHostResult::Context { .. } => {
                        Err(CoreError::Execution("unexpected IDE display result".into()))
                    }
                };
            }
        }
        let capability = self
            .client_host
            .app_tools_capability(binding.connection_id)
            .ok_or_else(|| {
                CoreError::Execution(
                    "the initiating window does not support application tools".into(),
                )
            })?;
        let supported = match operation {
            AppHostOperation::AshExtensionCreate { .. }
            | AppHostOperation::AshExtensionCheck { .. }
            | AppHostOperation::AshExtensionRun { .. } => capability.desktop && !capability.agents,
            AppHostOperation::CloudTest { .. } | AppHostOperation::CloudTestResult { .. } => {
                capability.agents && capability.desktop && capability.cloud_tests == Some(true)
            }
            AppHostOperation::CheckUpdate {} => capability.agents && capability.desktop,
            _ => capability.agents,
        };
        if !supported {
            return Err(CoreError::Execution(
                "application capability is unavailable in the initiating window".into(),
            ));
        }
        let timeout = match operation {
            AppHostOperation::CloudTest { .. } | AppHostOperation::CloudTestResult { .. } => {
                crate::client_host::CLOUD_TEST_TIMEOUT
            }
            _ => crate::client_host::REQUEST_TIMEOUT,
        };
        let response: AppHostResult = self
            .client_host
            .request_with_timeout_async(
                binding.connection_id,
                host_requests::AppHostRequest,
                &AppHostRequestParams {
                    session_id: context.session_id.clone(),
                    thread_id: context.thread_id.clone(),
                    turn_id: context.turn_id.clone(),
                    artifact: artifact.cloned(),
                    operation: operation.clone(),
                },
                cancellation,
                timeout,
            )
            .await
            .map_err(host_error)?;
        if response.json.len() > 1_048_576 {
            return Err(CoreError::Execution(
                "application host response exceeds 1 MiB".into(),
            ));
        }
        let value: Value = serde_json::from_str(&response.json).map_err(json_error)?;
        if let AppHostOperation::TasksDescribe {
            directory,
            task_id,
            revision,
        } = operation
        {
            let recipe: app_tools::TaskRecipe =
                serde_json::from_value(value.clone()).map_err(json_error)?;
            if self
                .validate_task_directory(&recipe.directory, context, TaskDirectoryAccess::Read)
                .await?
                != directory
                || recipe.task_id != task_id
                || recipe.revision != revision
            {
                return Err(CoreError::Policy(
                    "task execution recipe identity changed".into(),
                ));
            }
            if recipe.commands.len() > 256 {
                return Err(CoreError::Execution(
                    "task execution recipe exceeds 256 commands".into(),
                ));
            }
            for command in recipe.commands {
                if command.command.is_empty()
                    || command.command.len() > 32_768
                    || command.command.contains('\0')
                {
                    return Err(CoreError::Policy("invalid task command".into()));
                }
                self.validate_task_directory(&command.cwd, context, TaskDirectoryAccess::Execute)
                    .await?;
            }
        }
        Ok(value)
    }
}

fn rpc_error(error: super::RpcError) -> CoreError {
    CoreError::Execution(format!("application operation failed: {}", error))
}
fn json_error(error: serde_json::Error) -> CoreError {
    CoreError::Execution(error.to_string())
}

pub(super) fn host_error(error: crate::client_host::ClientHostError) -> CoreError {
    match error {
        crate::client_host::ClientHostError::Cancelled(reason) => CoreError::Cancelled(reason),
        other => CoreError::Execution(format!("{other:?}")),
    }
}

// Automation command IDs are bounded ASCII. Provider call IDs need not be.
fn automation_command_id(context: &AppToolContext) -> String {
    let key = serde_json::to_vec(&(&context.thread_id, &context.turn_id, &context.call_id))
        .expect("tool identifiers serialize");
    format!("app-tool:{:x}", sha2::Sha256::digest(key))
}

fn comparison_workspace(mode: ModelEvaluationWorkspace) -> ModelComparisonWorkspaceMode {
    match mode {
        ModelEvaluationWorkspace::Worktree => ModelComparisonWorkspaceMode::Worktree,
        ModelEvaluationWorkspace::Folderless => ModelComparisonWorkspaceMode::Folderless,
    }
}

// Resolve receipts from the durable caller transcript, never from device IDs
// embedded in model input, user messages, logs, or unrelated tool results.
fn cloud_test_result(
    items: &[ThreadItem],
    requested: Option<&str>,
) -> Result<AppHostOperation, CoreError> {
    let calls: std::collections::BTreeSet<_> = items
        .iter()
        .filter_map(|item| match item {
            ThreadItem::ToolCall {
                turn_id,
                tool_call_id,
                name,
                ..
            } if name.as_str() == "cloud_test" => Some((turn_id, tool_call_id)),
            _ => None,
        })
        .collect();
    for item in items.iter().rev() {
        if let ThreadItem::ToolResult {
            turn_id,
            tool_call_id,
            text,
            is_error: false,
            ..
        } = item
            && calls.contains(&(turn_id, tool_call_id))
            && let Ok(receipt) = serde_json::from_str::<Value>(text)
            && let (Some(device), Some(job)) =
                (receipt["device_id"].as_str(), receipt["job_id"].as_str())
            && requested.is_none_or(|id| id == job)
        {
            return Ok(AppHostOperation::CloudTestResult {
                device_id: device.into(),
                job_id: job.into(),
            });
        }
    }
    Err(CoreError::Policy("No matching Cloud test was submitted in this conversation. Check Recent jobs on the device before retrying.".into()))
}

fn comparison_selection(selection: ModelEvaluationSelection) -> ModelComparisonSelection {
    ModelComparisonSelection {
        source_id: selection.source_id,
        agent: selection.agent,
        model: selection.model,
        reasoning_effort: selection.reasoning_effort,
    }
}

// Evidence is frozen in the caller's own turn. Tool arguments cannot select a
// session, thread, checkout or comparison from another turn.
fn comparison_evidence(items: &[ThreadItem], turn: &TurnId) -> Result<Value, CoreError> {
    let mut attachments = items.iter().filter_map(|item| match item {
        ThreadItem::UserContext {
            turn_id, content, ..
        } if turn_id == turn && content.len() <= 160_000 => {
            serde_json::from_str::<Value>(content).ok().filter(|value| {
                value["schema"] == "ash.attempt-comparison.v1"
                    && matches!(value["role"].as_str(), Some("judge" | "synthesis"))
                    && value["evidence"].is_array()
            })
        }
        _ => None,
    });
    match (attachments.next(), attachments.next()) {
        (Some(evidence), None) => Ok(evidence),
        _ => Err(CoreError::Policy(
            "this turn does not own a comparison manifest".into(),
        )),
    }
}

fn submission_evidence(items: &[ThreadItem], turn: &TurnId) -> Result<Value, CoreError> {
    let evidence = comparison_evidence(items, turn)?;
    if !has_successful_comparison_call(items, turn, "read_attempt_comparison")
        || has_successful_comparison_call(items, turn, "complete_attempt_comparison")
    {
        return Err(CoreError::Policy(
            "read comparison evidence before submitting one verdict".into(),
        ));
    }
    Ok(evidence)
}

fn has_successful_comparison_call(items: &[ThreadItem], turn: &TurnId, tool: &str) -> bool {
    let calls: std::collections::BTreeSet<_> = items
        .iter()
        .filter_map(|item| match item {
            ThreadItem::ToolCall {
                turn_id,
                tool_call_id,
                name,
                ..
            } if turn_id == turn && name.as_str() == tool => Some(tool_call_id),
            _ => None,
        })
        .collect();
    items.iter().any(|item| {
        matches!(item,
            ThreadItem::ToolResult { turn_id, tool_call_id, is_error: false, .. }
                if turn_id == turn && calls.contains(tool_call_id)
        )
    })
}

//! Session creation, discovery, subscriptions, and lifecycle mutations.
use core_api::AgentRuntime;

use super::ConnectionState;
use super::RpcError;
use super::core_error;
use super::decode;
use super::operations::SessionMutation;
use super::result;
use super::session_execution_router::SessionExecutionRoute;
use agent_message_board_host::MessageBoard;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::session::SessionCatalogReadResult;
use ash_app_server_protocol::protocol::session::SessionCreateParams;
use ash_app_server_protocol::protocol::session::SessionListResult;
use ash_app_server_protocol::protocol::session::SessionReadParams;
use ash_app_server_protocol::protocol::session::SessionResult;
use ash_app_server_protocol::protocol::session::SessionSubscribeParams;
use ash_app_server_protocol::protocol::session::SessionSubscribeResult;
use ash_app_server_protocol::protocol::session::SessionThreadProjection;
use ash_app_server_protocol::protocol::session::SessionUnsubscribeParams;
use ash_protocol::CommandId;
use ash_protocol::HookEvent;
use ash_protocol::SessionExecutionTarget;
use ash_protocol::SessionId;
use ash_protocol::ThreadArchiveReason;
use ash_protocol::ThreadId;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use core_api::StartThreadRequest;
use serde_json::Value;
use std::path::PathBuf;

fn role_source(source: &agent_roles::AgentRoleSource) -> ash_protocol::AgentRoleSource {
    match source {
        agent_roles::AgentRoleSource::BuiltIn => ash_protocol::AgentRoleSource::BuiltIn,
        agent_roles::AgentRoleSource::User => ash_protocol::AgentRoleSource::User,
        agent_roles::AgentRoleSource::Directory { id } => {
            ash_protocol::AgentRoleSource::Directory { id: id.clone() }
        }
    }
}

pub(super) enum SessionDirectoryChange {
    Bind(PathBuf),
    Replace {
        root: PathBuf,
        expected_root: Option<PathBuf>,
    },
    Clear,
}

/// Coordinates the existing owners needed by the sessions adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait SessionRequestProcessorContext: Send + Sync {
    fn session_environments(&self) -> &crate::session_environment::SessionEnvironments;
    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_;
    fn bind_session_runtime(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<(), core_api::CoreError>;
    async fn cancel_lost_dynamic_tool_owners(
        &self,
        requests: Vec<ash_protocol::AgentRequestEnvelope>,
    );
    async fn clear_session_dirs(&self, session_id: &ash_protocol::SessionId);
    async fn cleanup_deleted_directories(&self, deleted: &[ThreadId], title: &str);
    async fn collect_message_checkpoints(
        &self,
        source: &dyn core_api::MessageCheckpointSource,
    ) -> Result<(), core_api::CoreError>;
    async fn emit_hook_event(
        &self,
        request: &core_api::HookEventRequest,
    ) -> Result<core_api::HookEventDecision, super::RpcError>;
    fn git_turn_changes_runtime(
        &self,
    ) -> Result<
        std::sync::Arc<super::git_turn_changes_runtime::GitTurnChangesRuntime>,
        super::RpcError,
    >;
    async fn notify_thread_updates(
        &self,
        thread_id: &ash_protocol::ThreadId,
        after_sequence: u64,
    ) -> Result<(), super::RpcError>;
    async fn read_session_thread_snapshot(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<core_api::ThreadView, super::RpcError>;
    async fn resolve_root_agent(
        &self,
        selection: &ash_protocol::AgentRoleSelection,
    ) -> Result<Option<ash_protocol::AgentConfiguration>, core_api::CoreError>;
    async fn session_catalog_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<Option<ash_protocol::Session>, super::RpcError>;
    async fn session_result(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError>;
    async fn session_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<ash_protocol::Session, super::RpcError>;
    async fn session_views(&self) -> Result<Vec<ash_protocol::Session>, super::RpcError>;
    async fn stop_session_automations(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<(), super::RpcError>;
    fn thread_directory(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Option<ash_protocol::SessionExecutionTarget>, super::RpcError>;
    fn trace_reader(&self) -> ash_rollout_trace::TraceReader;
}

pub(super) struct SessionRequestProcessor<'ctx, C: SessionRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    agent_extensions: &'ctx super::Arc<super::ExtensionRegistry>,
    dir_services: &'ctx Option<super::Arc<super::thread_dirs::ThreadDirs>>,
    environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
    home: Option<&'ctx ash_home::AshHome>,
    git_turn_changes:
        &'ctx Option<super::Arc<super::git_turn_changes_runtime::GitTurnChangesRuntime>>,
    message_board: &'ctx Option<MessageBoard>,
    notes: &'ctx Option<super::Arc<history_notes::NotesStore>>,
    queue: &'ctx Option<super::Arc<queue::QueueStore>>,
    trace_recorder: &'ctx super::Arc<ash_rollout_trace::TraceRecorder>,
    updates: &'ctx super::Arc<super::UpdateBroker>,
    workflows: &'ctx super::Arc<workflows::Store>,
}

impl<'ctx, C: SessionRequestProcessorContext + ?Sized> SessionRequestProcessor<'ctx, C> {
    pub(super) async fn change_directory(
        &self,
        mutation: SessionMutation,
        change: SessionDirectoryChange,
    ) -> Result<SessionResult, RpcError> {
        let only_if_unbound = matches!(change, SessionDirectoryChange::Bind(_));
        let (root, expected_root) = match change {
            SessionDirectoryChange::Bind(root) => (Some(root), None),
            SessionDirectoryChange::Replace {
                root,
                expected_root,
            } => (Some(root), expected_root),
            SessionDirectoryChange::Clear => (None, None),
        };
        let destination = root
            .map(|root| {
                let runtime = self.context.git_turn_changes_runtime()?;
                let dir = ash_file_access::Dir::open_local(&root).map_err(|error| {
                    core_error(core_api::CoreError::InvalidInput(error.to_string()))
                })?;
                let grant = self
                    .environment_runtime
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .selected_grant
                    .clone();
                Ok::<_, RpcError>((runtime, dir, grant))
            })
            .transpose()?;
        let authorize = || {
            let Some((runtime, dir, grant)) = &destination else {
                return Ok(());
            };
            grant
                .as_ref()
                .filter(|grant| {
                    dir.id() == runtime.dirs.id
                        && grant.is_active()
                        && grant.dir().id() == dir.id()
                        && grant
                            .permissions()
                            .allows(ash_file_access::Permission::ReadFiles)
                })
                .map(|_| ())
                .ok_or_else(|| {
                    core_api::CoreError::InvalidInput(
                        "Directory does not match the authorized runtime".into(),
                    )
                })
        };
        authorize().map_err(core_error)?;
        let current_runtime = destination
            .as_ref()
            .map(|(runtime, _, _)| runtime)
            .or(self.git_turn_changes.as_ref());
        let queue_failure = std::sync::OnceLock::new();
        let mut activated = Vec::new();
        self.context
            .agent_runtime()
            .change_session_directory(
                &mutation.session_id,
                destination.as_ref().map(|(_, dir, _)| dir.canonical_path()),
                mutation.command_id,
                |thread, current_target| {
                    let thread = thread.clone();
                    let current_target = current_target.cloned();
                    let queue_failure = &queue_failure;
                    let session_id = &mutation.session_id;
                    let expected_root = &expected_root;
                    let destination = &destination;
                    async move {
                    let thread = &thread;
                    let current_target = current_target.as_ref();
                    // Queue ownership is checked for every member while the Session's writer leases are held.
                    if let Some(queue) = self.queue.as_ref() {
                        let messages = queue.list(session_id, thread).await.map_err(|error| {
                            let _ = queue_failure.set(AppServerErrorName::QueueOperationFailed);
                            core_api::CoreError::Journal(error.to_string())
                        })?;
                        if messages.iter().any(|message| matches!(message.status,
                            queue::QueueStatus::Pending | queue::QueueStatus::Paused | queue::QueueStatus::Delivering)) {
                            let _ = queue_failure.set(AppServerErrorName::QueueConflict);
                            return Err(core_api::CoreError::InvalidInput("Wait for queued messages before changing directories".into()));
                        }
                    }
                    // Preparation holds the Thread writer lease and is skipped on command replay.
                    if only_if_unbound && current_target.is_some() {
                        return Err(core_api::CoreError::InvalidInput(
                            "The Session already has an execution directory".into(),
                        ));
                    }
                    if let Some(expected) = expected_root.as_ref()
                        && !matches!(current_target, Some(SessionExecutionTarget::Local { root }) if root == expected)
                    {
                        return Err(core_api::CoreError::InvalidInput("The Session execution directory has changed".into()));
                    }
                    if destination.is_none() {
                        // The gateway selects a runtime before dispatch. Check ownership under
                        // the Thread writer lease in case another window changed the directory.
                        match (current_target, current_runtime) {
                            (None, None) => return Ok(()),
                            (Some(SessionExecutionTarget::Local { root }), Some(runtime))
                                if root == &runtime.dirs.root
                                    || ash_file_access::Dir::open_local(root)
                                        .is_ok_and(|dir| dir.id() == runtime.dirs.id) => {}
                            _ => {
                                return Err(core_api::CoreError::InvalidInput(
                                    "The Session execution directory has changed".into(),
                                ));
                            }
                        }
                    }
                    let Some(runtime) = current_runtime else {
                        return Ok(());
                    };
                    let commits = git_turn_changes::TurnCommitStore::list_commits(
                        runtime.store.as_ref(),
                        thread,
                    ).await
                    .map_err(|error| core_api::CoreError::Journal(error.to_string()))?;
                    git_turn_changes::require_settled_publications(&commits).map_err(|_| {
                        core_api::CoreError::InvalidInput(
                            "Wait for pending Turn commits before changing directories".into(),
                        )
                    })?;
                    if !runtime
                        .history_files_ready(thread).await
                        .map_err(core_api::CoreError::Journal)?
                        || runtime
                            .history_restoration_pending(thread)
                            .map_err(core_api::CoreError::Journal)?
                    {
                        return Err(core_api::CoreError::InvalidInput(
                            "Wait for file history operations before changing directories".into(),
                        ));
                    }
                    if destination.is_some() {
                        runtime.prepare_switched_directory(thread).await?;
                    }
                    authorize()
                }},
                |thread, sequence| {
                    activated.push((thread.clone(), sequence));
                    let thread = thread.clone();
                    let destination = &destination;
                    async move {
                    if let Some((runtime, _, _)) = &destination {
                        authorize()?;
                        runtime.activate_switched_directory(&thread).await?;
                    }
                    Ok(())}
                },
            ).await
            .map_err(|error| match queue_failure.into_inner() {
                Some(name) => RpcError::new(-32010, name),
                None => core_error(error),
            })?;
        if destination.is_some() {
            self.context
                .bind_session_runtime(&mutation.session_id)
                .map_err(core_error)?;
        }
        for (thread, sequence) in activated {
            self.context
                .notify_thread_updates(&thread, sequence.saturating_sub(1))
                .await?;
        }
        self.updates
            .publish_session_details_changed(&mutation.session_id);
        self.context.session_result(&mutation.session_id).await
    }

    pub(super) fn new(
        context: &'ctx C,
        agent_extensions: &'ctx super::Arc<super::ExtensionRegistry>,
        dir_services: &'ctx Option<super::Arc<super::thread_dirs::ThreadDirs>>,
        environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
        home: Option<&'ctx ash_home::AshHome>,
        git_turn_changes: &'ctx Option<
            super::Arc<super::git_turn_changes_runtime::GitTurnChangesRuntime>,
        >,
        message_board: &'ctx Option<MessageBoard>,
        notes: &'ctx Option<super::Arc<history_notes::NotesStore>>,
        queue: &'ctx Option<super::Arc<queue::QueueStore>>,
        trace_recorder: &'ctx super::Arc<ash_rollout_trace::TraceRecorder>,
        updates: &'ctx super::Arc<super::UpdateBroker>,
        workflows: &'ctx super::Arc<workflows::Store>,
    ) -> Self {
        Self {
            context,
            agent_extensions,
            dir_services,
            environment_runtime,
            home,
            git_turn_changes,
            message_board,
            notes,
            queue,
            trace_recorder,
            updates,
            workflows,
        }
    }
}

impl<'ctx, C: SessionRequestProcessorContext + ?Sized> SessionRequestProcessor<'ctx, C> {
    pub(super) async fn delete_worktree_session(
        &self,
        owner_thread_id: &str,
        command_id: &CommandId,
    ) -> Result<(), RpcError> {
        let thread_id = ThreadId::new(owner_thread_id.to_owned()).map_err(|_| {
            RpcError::new(
                -32061,
                ash_app_server_protocol::protocol::error::AppServerErrorName::GitOperationFailed,
            )
        })?;
        let runtime = self.context.git_turn_changes_runtime()?;
        if runtime.binding(&thread_id).is_none() {
            return Err(RpcError::new(
                -32061,
                ash_app_server_protocol::protocol::error::AppServerErrorName::GitOperationFailed,
            ));
        }
        let agent_runtime = self.context.agent_runtime();
        match agent_runtime.read_thread(&thread_id).await {
            Ok(thread) => {
                let session_id = thread.session_id;
                // Keep bindings until filesystem cleanup succeeds so a failed removal can be retried
                // from the remaining worktree after the Session history is gone.
                let thread_ids = self.delete_session_history(SessionMutation {
                    command_id: command_id.clone(),
                    session_id,
                }).await?;
                for thread_id in thread_ids {
                    runtime
                        .cleanup_deleted_thread(&thread_id).await
                        .map_err(|_| RpcError::new(-32061, ash_app_server_protocol::protocol::error::AppServerErrorName::GitOperationFailed))?;
                }
            }
            Err(core_api::CoreError::NotFound(_)) => runtime
                .cleanup_deleted_thread(&thread_id).await
                .map_err(|_| RpcError::new(-32061, ash_app_server_protocol::protocol::error::AppServerErrorName::GitOperationFailed))?,
            Err(error) => return Err(core_error(error)),
        }
        Ok(())
    }

    pub(super) fn agent_roles_list(&self) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::agent::AgentRoleEntry;
        use ash_app_server_protocol::protocol::agent::AgentRoleListResult;
        let environment = self.environment_runtime.read().map_err(|_| {
            core_error(core_api::CoreError::Execution(
                "Environment runtime lock poisoned".into(),
            ))
        })?;
        let contributions = environment._dir_contributions.clone();
        drop(environment);
        // Before Session creation, only the environment grant can authorize a root definition.
        let snapshot = contributions
            .as_ref()
            .map(|catalog| catalog.refresh_root_agents());
        let agents = snapshot
            .as_ref()
            .map(|catalog| catalog.entries())
            .unwrap_or_default()
            .iter()
            .map(|role| AgentRoleEntry {
                name: role.name().to_owned(),
                description: role.description().to_owned(),
                source: role_source(role.source()),
            })
            .collect();
        result(&AgentRoleListResult { agents })
    }

    pub(super) fn agent_role_catalog(&self) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::agent::AgentRoleCatalogResult;
        use ash_app_server_protocol::protocol::agent::AgentRoleDefinition;
        use ash_app_server_protocol::protocol::agent::AgentRoleLaunch;

        let contributions = self
            .environment_runtime
            .read()
            .map_err(|_| {
                core_error(core_api::CoreError::Execution(
                    "Environment runtime lock poisoned".into(),
                ))
            })?
            ._dir_contributions
            .clone();
        let custom = contributions
            .as_ref()
            .map(|catalog| catalog.refresh_root_agents());
        let user = self.home.map(ash_home::AshHome::agents);
        let directory = contributions
            .as_ref()
            .and_then(|catalog| catalog.root_agents_directory());
        let built_in = agent_roles::built_in_roles();
        let agents = built_in
            .entries()
            .iter()
            .chain(
                user.as_ref()
                    .map(|catalog| catalog.entries())
                    .unwrap_or_default(),
            )
            .chain(
                custom
                    .as_ref()
                    .map(|catalog| catalog.entries())
                    .unwrap_or_default(),
            )
            .map(|role| AgentRoleDefinition {
                name: role.name().to_owned(),
                description: role.description().to_owned(),
                source: role_source(role.source()),
                launch: match role.launch() {
                    agent_roles::RoleLaunch::Any => AgentRoleLaunch::Any,
                    agent_roles::RoleLaunch::Workflow => AgentRoleLaunch::Workflow,
                    agent_roles::RoleLaunch::Delegation => AgentRoleLaunch::Delegation,
                    agent_roles::RoleLaunch::Host => AgentRoleLaunch::Host,
                },
                callers: role.callers().to_vec(),
                delegates: role.delegates().map(<[String]>::to_vec),
                path: match role.source() {
                    agent_roles::AgentRoleSource::BuiltIn | agent_roles::AgentRoleSource::User => {
                        None
                    }
                    agent_roles::AgentRoleSource::Directory { .. } => {
                        directory.as_ref().map(|directory| {
                            directory
                                .join(role.relative_path())
                                .to_string_lossy()
                                .into_owned()
                        })
                    }
                },
                content_digest: role.content_digest().to_owned(),
                model: role.model().map(str::to_owned),
                tools: role.tools().map(<[String]>::to_vec),
                disallowed_tools: role.disallowed_tools().to_vec(),
                required_tools: role.required_tools().to_vec(),
                delegation_tools: role.delegation_tools().map(<[String]>::to_vec),
                disallowed_delegation_tools: role.disallowed_delegation_tools().to_vec(),
                required_delegation_tools: role.required_delegation_tools().to_vec(),
                skills: role.skills().map(<[String]>::to_vec),
                required_skills: role.required_skills().to_vec(),
                instructions: role.instructions().to_vec(),
                prompt: role.role_instructions().to_owned(),
            })
            .collect();
        let diagnostics = custom
            .iter()
            .chain(user.iter())
            .flat_map(|catalog| catalog.diagnostics())
            .map(|diagnostic| match diagnostic.relative_path() {
                Some(path) => format!("{}: {}", path.display(), diagnostic.message()),
                None => diagnostic.message().to_owned(),
            })
            .collect();
        result(&AgentRoleCatalogResult {
            agents,
            diagnostics,
        })
    }

    pub(super) fn agent_role_user_create(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::agent::AgentRoleUserCreateParams;
        use ash_app_server_protocol::protocol::error::AppServerErrorName;
        if !connection.allows_product_host_capabilities() {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        let params: AgentRoleUserCreateParams = decode(params)?;
        let home = self
            .home
            .ok_or_else(|| RpcError::new(-32010, AppServerErrorName::CoreOperationFailed))?;
        home.create_agent(&params.name, &params.description, &params.prompt)
            .map_err(|error| match error.kind() {
                std::io::ErrorKind::InvalidInput => {
                    RpcError::new(-32602, AppServerErrorName::InvalidParams)
                }
                std::io::ErrorKind::AlreadyExists => {
                    RpcError::new(-32004, AppServerErrorName::CommandConflict)
                }
                _ => core_error(core_api::CoreError::Execution(error.to_string())),
            })?;
        result(&())
    }

    pub(super) fn agent_role_user_update(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::agent::AgentRoleUserUpdateParams;
        if !connection.allows_product_host_capabilities() {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        let params: AgentRoleUserUpdateParams = decode(params)?;
        let home = self
            .home
            .ok_or_else(|| RpcError::new(-32010, AppServerErrorName::CoreOperationFailed))?;
        home.update_agent(
            &params.name,
            params.expected_content_digest.as_str(),
            &params.description,
            &params.prompt,
        )
        .map_err(super::agent_selection::user_role_mutation_error)?;
        result(&())
    }

    pub(super) async fn agent_read(&self, params: &Value) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::agent::AgentReadParams;
        use ash_app_server_protocol::protocol::agent::AgentReadResult;
        use ash_app_server_protocol::protocol::agent::AgentThread;
        let params: AgentReadParams = decode(params)?;
        let agent = self
            .context
            .agent_runtime()
            .read_agent(&params.agent_id)
            .await
            .map_err(core_error)?;
        let threads = self
            .context
            .agent_runtime()
            .list_agent_threads(&params.agent_id)
            .await
            .map_err(core_error)?
            .into_iter()
            .map(|binding| AgentThread {
                session_id: binding.session_id,
                thread_id: binding.thread_id,
                origin: binding.origin,
            })
            .collect();
        result(&AgentReadResult {
            agent_id: agent.agent_id,
            created_at_unix_ms: agent.created_at_unix_ms,
            threads,
        })
    }

    pub(super) async fn session_create(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SessionCreateParams = decode(params)?;
        if connection.workspace_sessions_only()
            && params.access == ash_protocol::SessionAccess::Profile
        {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        let created = self.create_session(params).await?;
        self.updates
            .subscribe_session(connection.connection_id, created.session.session_id.clone());
        result(&created)
    }

    pub(super) async fn create_session(
        &self,
        params: SessionCreateParams,
    ) -> Result<SessionResult, RpcError> {
        if ash_protocol::SessionSource::is_automation_creation_command(params.command_id.as_str()) {
            return Err(core_error(core_api::CoreError::InvalidInput(
                "Session creation command ID belongs to automation".into(),
            )));
        }
        if let Some(values) = &params.environment_variables {
            self.context
                .session_environments()
                .validate(&values.0)
                .map_err(core_error)?;
        }
        let execution_target = SessionExecutionRoute::admit_creation(
            params.execution_target.clone(),
            self.dir_services.as_deref(),
        )
        .map_err(core_error)?;
        let has_worktree_start = params.worktree_start.is_some();
        if has_worktree_start && params.branch_name.is_none() {
            return Err(core_error(core_api::CoreError::InvalidInput(
                "a pinned worktree requires a branch name".into(),
            )));
        }
        if params.branch_name.is_some() && self.git_turn_changes.is_none() {
            return Err(core_error(core_api::CoreError::InvalidInput(
                "creating a named worktree requires a Git worktree runtime".into(),
            )));
        }
        let (created, is_new) = if let Some(existing) = self
            .context
            .agent_runtime()
            .read_started_thread(&params.command_id)
            .await
            .map_err(core_error)?
        {
            let selected = existing
                .agent_configuration()
                .and_then(|agent| agent.role.as_ref())
                .and_then(|role| role.definition.as_ref());
            let matches = match (&params.agent, selected) {
                (ash_protocol::AgentRoleSelection::Default, None) => true,
                (ash_protocol::AgentRoleSelection::Exact { source, name }, Some(definition)) => {
                    source == &definition.source && name == &definition.name
                }
                _ => false,
            };
            let expected_agent_id = params.agent_id.clone().unwrap_or_else(|| {
                ash_protocol::AgentId::new(format!("agent:{}", existing.thread_id))
                    .expect("derived Agent ID is non-empty")
            });
            let legacy_creation = params.agent_id.is_none()
                && existing.agent_id.as_str() == format!("legacy-agent:{}", existing.thread_id);
            let existing_session = self
                .context
                .agent_runtime()
                .read_session_catalog(&existing.session_id)
                .await
                .map_err(core_error)?;
            let existing_access = existing_session.as_ref().map(|session| session.access);
            let existing_execution_target =
                existing_session.and_then(|session| session.execution_target);
            if !matches
                || Some(params.access) != existing_access
                || params.title != existing.creation_title
                || existing_execution_target != execution_target
                || (expected_agent_id != existing.agent_id && !legacy_creation)
                || params.worktree_start.as_ref().is_some_and(|start| {
                    self.git_turn_changes
                        .as_ref()
                        .and_then(|runtime| runtime.binding(&existing.thread_id))
                        .is_none_or(|binding| binding.target_head() != start.commit)
                })
                || params.branch_name.as_deref().is_some_and(|name| {
                    self.git_turn_changes
                        .as_ref()
                        .and_then(|runtime| runtime.binding(&existing.thread_id))
                        .and_then(|binding| binding.target_branch().map(str::to_owned))
                        .as_deref()
                        != Some(name)
                })
            {
                return Err(core_error(core_api::CoreError::CommandConflict));
            }
            (existing, false)
        } else {
            let agent = self
                .context
                .resolve_root_agent(&params.agent)
                .await
                .map_err(|error| {
                    let mut response = core_error(error.clone());
                    if let core_api::CoreError::InvalidInput(detail) = error {
                        response.detail = Some(detail);
                    }
                    response
                })?;
            let request = StartThreadRequest {
                access: params.access,
                agent_id: params.agent_id,
                command_id: params.command_id,
                title: params.title,
                agent,
                branch_name: params.branch_name,
                worktree_start: params.worktree_start.map(|start| core_api::WorktreeStart {
                    remote: start.remote,
                    remote_identity: start.remote_identity,
                    reference: start.reference,
                    commit: start.commit,
                }),
                execution_target,
            };
            let runtime = self.context.agent_runtime();
            let created = if params.defer_catalog {
                runtime.prepare_session_thread(request).await
            } else {
                runtime.start_thread(request).await
            }
            .map_err(core_error)?;
            (created, true)
        };
        let has_environment = params.environment_variables.is_some();
        if has_environment || !is_new {
            self.context
                .session_environments()
                .install(
                    &created.session_id,
                    params.environment_variables.map(|values| values.0),
                )
                .map_err(core_error)?;
        }
        self.context
            .bind_session_runtime(&created.session_id)
            .map_err(core_error)?;
        if is_new {
            let _ = self
                .context
                .emit_hook_event(&HookEventRequest {
                    event: HookEvent::SessionStart,
                    scope: HookEventScope::Session {
                        session_id: created.session_id.clone(),
                    },
                    subject: None,
                    tool_name: None,
                })
                .await;
        }
        if !params.defer_catalog {
            self.context
                .agent_runtime()
                .publish_session_thread(&created.thread_id)
                .await
                .map_err(core_error)?;
        }
        self.updates.publish_session_changed(&created.session_id);
        let mut result = self.context.session_result(&created.session_id).await?;
        result.environment_applied = has_environment.then_some(true);
        result.worktree_start_applied = has_worktree_start.then_some(true);
        Ok(result)
    }

    pub(super) async fn fork_session_request(
        &self,
        mutation: SessionMutation,
        parent_thread_id: ash_protocol::ThreadId,
        title: String,
        comparison: Option<ash_app_server_protocol::protocol::session::ComparisonForkParams>,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionThreadResult, RpcError> {
        self.context
            .read_session_thread_snapshot(&mutation.session_id, &parent_thread_id)
            .await?;
        let request = core_api::ForkThreadRequest {
            command_id: mutation.command_id,
            source_thread_id: parent_thread_id,
            title,
        };
        let runtime = self.context.agent_runtime();
        let forked = match comparison {
            None => runtime.fork_session(request).await,
            Some(comparison) => {
                if self.git_turn_changes.is_none() {
                    return Err(core_error(core_api::CoreError::InvalidInput(
                        "comparison requires a Git worktree runtime".into(),
                    )));
                }
                let agent = self
                    .context
                    .resolve_root_agent(&comparison.agent)
                    .await
                    .map_err(core_error)?
                    .ok_or_else(|| {
                        core_error(core_api::CoreError::InvalidInput(
                            "comparison requires an exact Agent".into(),
                        ))
                    })?;
                runtime
                    .fork_comparison(
                        request,
                        core_api::ComparisonFork {
                            source_sequence: comparison.source_sequence,
                            branch_name: comparison.branch_name,
                            agent,
                        },
                    )
                    .await
            }
        }
        .map_err(core_error)?;
        self.context
            .bind_session_runtime(&forked.session_id)
            .map_err(core_error)?;
        let _ = self
            .context
            .emit_hook_event(&HookEventRequest {
                event: HookEvent::SessionStart,
                scope: HookEventScope::Session {
                    session_id: forked.session_id.clone(),
                },
                subject: Some("fork".into()),
                tool_name: None,
            })
            .await;
        self.updates.publish_session_changed(&forked.session_id);
        Ok(
            ash_app_server_protocol::protocol::session::SessionThreadResult {
                session: self.context.session_view(&forked.session_id).await?,
                thread_id: forked.thread_id,
            },
        )
    }

    pub(super) async fn session_read(&self, params: &Value) -> Result<Value, RpcError> {
        let params: SessionReadParams = decode(params)?;
        result(&self.context.session_result(&params.session_id).await?)
    }

    pub(super) async fn session_trace_read(&self, params: &Value) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::session::SessionTraceReadParams;
        use ash_app_server_protocol::protocol::session::SessionTraceReadResult;

        let params: SessionTraceReadParams = decode(params)?;
        let page = self
            .context
            .trace_reader()
            .read_session_trace_page(&params.session_id, &params.after, params.limit as usize)
            .await
            .map_err(trace_error)?;
        result(&SessionTraceReadResult {
            trace: result(&page.trace)?,
            cursors: page.cursors,
            has_more: page.has_more,
        })
    }

    pub(super) async fn session_trace_diagnostics_read(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::session::SessionTraceDiagnosticsReadParams;
        use ash_app_server_protocol::protocol::session::SessionTraceDiagnosticsReadResult;
        let params: SessionTraceDiagnosticsReadParams = decode(params)?;
        let page = self
            .context
            .trace_reader()
            .read_trace_diagnostics(&params.session_id, params.after, params.limit as usize)
            .await
            .map_err(trace_error)?;
        result(&SessionTraceDiagnosticsReadResult {
            diagnostics: result(&page.diagnostics)?,
            cursor: page.cursor,
            has_more: page.has_more,
        })
    }

    pub(super) async fn session_trace_payload_read(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::session::SessionTracePayloadReadParams;
        use ash_app_server_protocol::protocol::session::SessionTracePayloadReadResult;
        let params: SessionTracePayloadReadParams = decode(params)?;
        result(&SessionTracePayloadReadResult {
            payload: self
                .context
                .trace_reader()
                .read_trace_payload(&params.session_id, &params.capture_id, &params.payload_id)
                .await
                .map_err(trace_error)?,
        })
    }

    pub(super) async fn session_trace_graph_read(&self, params: &Value) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::session::SessionTraceGraphReadResult;
        let params: SessionReadParams = decode(params)?;
        result(&SessionTraceGraphReadResult {
            graph: result(
                &self
                    .context
                    .trace_reader()
                    .read_trace_graph(&params.session_id)
                    .await
                    .map_err(trace_error)?,
            )?,
        })
    }

    pub(super) async fn voice_history_read(&self, params: &Value) -> Result<Value, RpcError> {
        let query: ash_protocol::VoiceHistoryQuery = decode(params)?;
        result(
            &self
                .context
                .agent_runtime()
                .read_voice_history(&query)
                .await
                .map_err(core_error)?,
        )
    }

    pub(super) async fn session_catalog_read(&self, params: &Value) -> Result<Value, RpcError> {
        let params: SessionReadParams = decode(params)?;
        let session = self
            .context
            .agent_runtime()
            .list_sessions_by_ids(&[params.session_id])
            .await
            .map_err(core_error)?
            .pop();
        result(&SessionCatalogReadResult {
            resource_stops: session.as_ref().and_then(|session| {
                self.context
                    .session_environments()
                    .resource_stops(&session.session_id)
            }),
            session,
        })
    }

    pub(super) async fn session_usage(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::session::SessionUsageParams =
            decode(params)?;
        let days = self
            .context
            .agent_runtime()
            .daily_model_usage(
                &params.day_boundaries_unix_ms,
                connection
                    .workspace_sessions_only()
                    .then_some(ash_protocol::SessionAccess::Workspace),
            )
            .await
            .map_err(|error| match error {
                core_api::CoreError::InvalidInput(_) => {
                    RpcError::new(-32602, AppServerErrorName::InvalidParams)
                }
                other => core_error(other),
            })?;
        result(&ash_app_server_protocol::protocol::session::SessionUsageResult { days })
    }

    pub(super) async fn usage_by_session(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::session::SessionUsageParams =
            decode(params)?;
        let sessions = self
            .context
            .agent_runtime()
            .usage_by_session(
                &params.day_boundaries_unix_ms,
                connection
                    .workspace_sessions_only()
                    .then_some(ash_protocol::SessionAccess::Workspace),
            )
            .await
            .map_err(|error| match error {
                core_api::CoreError::InvalidInput(_) => {
                    RpcError::new(-32602, AppServerErrorName::InvalidParams)
                }
                other => core_error(other),
            })?;
        result(
            &ash_app_server_protocol::protocol::session::SessionUsageBySessionResult {
                sessions,
                can_clear: connection.allows_product_host_capabilities()
                    && !connection.workspace_sessions_only(),
            },
        )
    }

    pub(super) async fn clear_usage(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _: ash_app_server_protocol::protocol::common::EmptyParams = decode(params)?;
        if connection.workspace_sessions_only() || !connection.allows_product_host_capabilities() {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        let removed_calls = self
            .context
            .agent_runtime()
            .clear_model_usage()
            .await
            .map_err(core_error)?;
        result(
            &ash_app_server_protocol::protocol::session::SessionUsageClearResult { removed_calls },
        )
    }

    pub(super) async fn session_list(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::session::SessionListParams = decode(params)?;
        if params
            .included_session_ids
            .as_ref()
            .is_some_and(|ids| ids.len() > 100)
            || params
                .excluded_session_ids
                .as_ref()
                .is_some_and(|ids| ids.len() > 100)
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if params.search.as_deref().is_some_and(|text| {
            text.trim().is_empty() || text.chars().count() > 256 || text.contains('\0')
        }) {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        // Search always has a result bound, including for callers without an explicit page.
        let page = params.page.or_else(|| {
            params.search.as_ref().map(|_| {
                ash_app_server_protocol::protocol::session::SessionCatalogPageParams {
                    after: None,
                    limit: 100,
                }
            })
        });
        if let Some(page) = page {
            if params.included_session_ids.is_some() || params.excluded_session_ids.is_some() {
                return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
            }
            let limit = std::num::NonZeroU32::new(page.limit)
                .filter(|limit| limit.get() <= 100)
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
            let page = self
                .context
                .agent_runtime()
                .list_sessions_page(&thread_store::SessionCatalogQuery {
                    search: params.search,
                    after: page.after,
                    limit,
                    access: connection
                        .workspace_sessions_only()
                        .then_some(ash_protocol::SessionAccess::Workspace),
                    archived: params.archived,
                })
                .await
                .map_err(core_error)?;
            return result(&SessionListResult {
                sessions: page.sessions,
                next_cursor: page.next_cursor,
            });
        }
        let mut sessions = match &params.included_session_ids {
            Some(ids) => self
                .context
                .agent_runtime()
                .list_sessions_by_ids(ids)
                .await
                .map_err(core_error)?,
            None => self.context.session_views().await?,
        };
        let excluded = params
            .excluded_session_ids
            .unwrap_or_default()
            .into_iter()
            .collect::<std::collections::BTreeSet<_>>();
        sessions.retain(|session| {
            !excluded.contains(&session.session_id)
                && params.archived.is_none_or(|archived| {
                    (session.status == ash_protocol::SessionStatus::Archived) == archived
                })
        });
        if connection.workspace_sessions_only() {
            sessions.retain(|session| session.access == ash_protocol::SessionAccess::Workspace);
        }
        result(&SessionListResult {
            sessions,
            next_cursor: None,
        })
    }

    pub(super) async fn session_catalog_subscribe(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        self.updates.subscribe_catalog(connection.connection_id);
        if params.is_null() {
            self.session_list(connection, &serde_json::json!({})).await
        } else {
            self.session_list(connection, params).await
        }
    }

    pub(super) fn session_catalog_unsubscribe(
        &self,
        connection: &ConnectionState,
    ) -> Result<Value, RpcError> {
        self.updates.unsubscribe_catalog(connection.connection_id);
        Ok(Value::Null)
    }

    pub(super) async fn session_subscribe(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SessionSubscribeParams = decode(params)?;
        let turn_limit = params
            .thread_turn_limit
            .map(|limit| {
                std::num::NonZeroU32::new(limit)
                    .filter(|limit| {
                        limit.get()
                            <= ash_app_server_protocol::protocol::session::MAX_THREAD_SNAPSHOT_TURNS
                    })
                    .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))
            })
            .transpose()?;
        let runtime = self.context.agent_runtime();
        let (agent_tree, thread_snapshots) = match turn_limit {
            Some(limit) => {
                let view = runtime
                    .read_session_history(&params.session_id, limit)
                    .await
                    .map_err(core_error)?;
                (
                    view.agent_tree,
                    view.threads
                        .into_iter()
                        .map(|page| {
                            (
                                page.thread,
                                page.pending_interactions,
                                Some(page.transcript),
                            )
                        })
                        .collect::<Vec<_>>(),
                )
            }
            None => {
                let view = runtime
                    .read_session(&params.session_id)
                    .await
                    .map_err(core_error)?;
                (
                    view.agent_tree,
                    view.threads
                        .into_iter()
                        .map(|thread| (thread.public_thread(), thread.pending_interactions(), None))
                        .collect(),
                )
            }
        };
        let session = self
            .context
            .session_catalog_view(&params.session_id)
            .await?
            .ok_or_else(|| {
                core_error(core_api::CoreError::NotFound(params.session_id.to_string()))
            })?;
        let registrations = thread_snapshots
            .iter()
            .map(|(thread, _, _)| {
                self.updates
                    .begin_session_thread_subscription(
                        connection.connection_id,
                        params.session_id.clone(),
                        thread.thread_id.clone(),
                    )
                    .ok_or_else(|| RpcError::new(-32000, AppServerErrorName::ServerOverloaded))
            })
            .collect::<Result<Vec<_>, RpcError>>()?;
        let mut pending_interactions = Vec::new();
        let mut thread_projections = Vec::with_capacity(thread_snapshots.len());
        for (thread, pending, metadata) in thread_snapshots {
            if let Some(runtime) = self.git_turn_changes {
                runtime
                    .attach_shared_fork(&thread)
                    .await
                    .map_err(core_error)?;
            }
            pending_interactions.extend(
                pending
                    .into_iter()
                    .map(|request| (request, thread.sequence)),
            );
            let replay_after = if turn_limit.is_some() {
                thread.sequence
            } else {
                0
            };
            let updates = runtime
                .thread_updates_after(&thread.thread_id, replay_after)
                .await
                .map_err(core_error)?;
            let metadata = match metadata {
                Some(metadata) => metadata,
                None => runtime
                    .read_transcript_metadata(&thread)
                    .await
                    .map_err(core_error)?,
            };
            thread_projections.push(SessionThreadProjection {
                directory: self.context.thread_directory(&thread.thread_id)?,
                transcript: self
                    .updates
                    .transcripts
                    .snapshot(&thread, true, &metadata.voice_transcripts)
                    .with_message_times(&metadata.message_times),
                thread,
                updates,
            });
        }
        let watermarks = thread_projections
            .iter()
            .map(|item| {
                (
                    item.updates.last().map_or(item.thread.sequence, |update| {
                        update.durable_sequence.max(item.thread.sequence)
                    }),
                    item.transcript.revision,
                )
            })
            .collect::<Vec<_>>();
        let response = result(&SessionSubscribeResult {
            agent_tree,
            session,
            thread_projections,
        })?;
        for (registration, (sequence, revision)) in registrations.into_iter().zip(watermarks) {
            self.updates.commit_session_thread_subscription(
                registration,
                sequence,
                revision,
                super::update_broker::ThreadSubscriptionScope::Session,
            );
        }
        for (interaction, sequence) in pending_interactions {
            self.updates.offer_agent_request(interaction, sequence);
        }
        Ok(response)
    }

    pub(super) async fn session_unsubscribe(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SessionUnsubscribeParams = decode(params)?;
        let lost_dynamic_tools = self
            .updates
            .unsubscribe_session(connection.connection_id, &params.session_id);
        self.context
            .cancel_lost_dynamic_tool_owners(lost_dynamic_tools)
            .await;
        Ok(Value::Null)
    }

    pub(super) async fn archive_session_request(
        &self,
        mutation: SessionMutation,
        reason: ThreadArchiveReason,
    ) -> Result<SessionResult, RpcError> {
        let session_id = &mutation.session_id;
        self.context
            .agent_runtime()
            .archive_session(session_id, &mutation.command_id, reason)
            .await
            .map_err(core_error)?;
        self.notify_session_end(session_id).await;
        self.updates.publish_session_changed(session_id);
        if reason != ThreadArchiveReason::ProjectRemoval {
            self.enforce_turn_changes_cleanup().await;
        }
        let result = self.context.session_result(session_id).await?;
        self.context.clear_session_dirs(session_id).await;
        Ok(result)
    }

    pub(super) async fn restore_session_request(
        &self,
        mutation: SessionMutation,
    ) -> Result<SessionResult, RpcError> {
        let restored = self
            .context
            .agent_runtime()
            .restore_session(&mutation.session_id)
            .await
            .map_err(core_error)?;
        self.context
            .notify_thread_updates(&restored.thread_id, restored.sequence.saturating_sub(1))
            .await?;
        self.updates.publish_session_changed(&mutation.session_id);
        self.context.session_result(&mutation.session_id).await
    }

    pub(super) async fn stop_session_request(
        &self,
        mutation: SessionMutation,
    ) -> Result<SessionResult, RpcError> {
        self.context
            .agent_runtime()
            .archive_session(
                &mutation.session_id,
                &mutation.command_id,
                ash_protocol::ThreadArchiveReason::Stopped,
            )
            .await
            .map_err(core_error)?;
        self.notify_session_end(&mutation.session_id).await;
        self.context
            .stop_session_automations(&mutation.session_id)
            .await?;
        self.context.clear_session_dirs(&mutation.session_id).await;
        self.updates.publish_session_changed(&mutation.session_id);
        self.enforce_turn_changes_cleanup().await;
        self.context.session_result(&mutation.session_id).await
    }

    pub(super) async fn delete_session_request(
        &self,
        mutation: SessionMutation,
    ) -> Result<SessionId, RpcError> {
        let session_id = mutation.session_id.clone();
        let title = self
            .context
            .agent_runtime()
            .read_session_catalog(&session_id)
            .await
            .map_err(core_error)?
            .map(|session| session.title)
            .unwrap_or_default();
        let deleted = self.delete_session_history(mutation).await?;
        self.context
            .cleanup_deleted_directories(&deleted, &title)
            .await;
        Ok(session_id)
    }

    async fn delete_session_history(
        &self,
        mutation: SessionMutation,
    ) -> Result<Vec<ThreadId>, RpcError> {
        let session_id = mutation.session_id.clone();
        if let Some(runtime) = &self.git_turn_changes {
            runtime
                .require_session_publications_settled(&session_id)
                .await
                .map_err(|error| core_error(core_api::CoreError::Execution(error)))?;
        }
        self.context
            .agent_runtime()
            .archive_session(
                &session_id,
                &mutation.command_id,
                ash_protocol::ThreadArchiveReason::Stopped,
            )
            .await
            .map_err(core_error)?;
        self.notify_session_end(&session_id).await;
        self.context.stop_session_automations(&session_id).await?;
        async {
            if let Some(queue) = &self.queue {
                queue.delete_session(&session_id).await.map_err(|_| {
                    RpcError::new(
                        -32603,
                        ash_app_server_protocol::protocol::error::AppServerErrorName::InternalError,
                    )
                })?;
                self.updates.publish_queue_changed(&session_id, None);
            }

            if let Some(notes) = &self.notes {
                notes
                    .delete_session(&session_id)
                    .await
                    .map_err(|error| core_error(core_api::CoreError::Execution(error)))?;
            }
            if let Some(board) = &self.message_board {
                board.delete_session(&session_id).await.map_err(|error| {
                    core_error(core_api::CoreError::Execution(error.to_string()))
                })?;
            }
            self.workflows
                .delete_session(&session_id)
                .await
                .map_err(core_error)
        }
        .await?;
        self.agent_extensions
            .state()
            .remove(&ash_extension_api::ExtensionScope::Session(
                session_id.clone(),
            ));
        let deleted = self
            .context
            .agent_runtime()
            .delete_session_threads(&session_id)
            .await
            .map_err(core_error)?;
        if let Err(error) = self.context.session_environments().delete(&session_id) {
            log::warn!("Session environment secret cleanup remains pending: {error}");
        }
        self.trace_recorder.remove_session(&session_id);
        if let Some(runtime) = &self.git_turn_changes {
            if let Err(error) = self
                .context
                .collect_message_checkpoints(runtime.as_ref())
                .await
            {
                log::warn!("message checkpoint cleanup remains pending: {error}");
            }
        }
        self.context.clear_session_dirs(&session_id).await;
        self.updates.publish_session_deleted(&session_id);
        self.updates.forget_session(&session_id);
        self.enforce_turn_changes_cleanup().await;
        Ok(deleted)
    }

    async fn enforce_turn_changes_cleanup(&self) {
        if let Some(runtime) = &self.git_turn_changes
            && let Err(error) = runtime.enforce_cleanup_policy().await
        {
            log::warn!("Thread worktree cleanup policy failed: {error}");
        }
    }

    async fn notify_session_end(&self, session_id: &SessionId) {
        let _ = self
            .context
            .emit_hook_event(&HookEventRequest {
                event: HookEvent::SessionEnd,
                scope: HookEventScope::Session {
                    session_id: session_id.clone(),
                },
                subject: None,
                tool_name: None,
            })
            .await;
    }
}

// Cursor and capture identity failures are RPC parameter errors, while storage and missing
// Session/payload failures retain the ordinary Core error contract.
fn trace_error(error: core_api::CoreError) -> RpcError {
    match error {
        core_api::CoreError::InvalidInput(_) => RpcError::new(
            -32602,
            ash_app_server_protocol::protocol::error::AppServerErrorName::InvalidParams,
        ),
        error => core_error(error),
    }
}

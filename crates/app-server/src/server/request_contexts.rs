use super::AppServer;
use super::RpcError;
use super::environment_runtime::FileSystemRoute;
use super::environment_runtime::FileSystemTarget;
use crate::lightweight_model::LightweightTask;
use ash_app_server_protocol::protocol::session::ActivityTitleParams;
use ash_app_server_protocol::protocol::session::ActivityTitleResult;
use ash_async_utils::CancellationToken;
use ash_file_access::Permission;
use ash_file_system::FileMetadata;
use ash_file_system::FileSystem;
use ash_file_system::FileSystemError;
use ash_file_system::SystemFileTransferOperation;
use std::path::Path;
use std::sync::Arc;

impl super::attachment_operations::AttachmentRequestProcessorContext for AppServer {
    async fn read_session_thread(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<ash_protocol::Thread, super::RpcError> {
        self.agent_processor()
            .read_session_thread(session_id, thread_id)
            .await
    }
}

impl super::cloud_codebase_operations::CloudCodebaseRequestProcessorContext for AppServer {
    fn cloud_codebase_service(
        &self,
    ) -> Result<std::sync::Arc<ash_cloud_codebase::CloudCodebaseController>, super::RpcError> {
        AppServer::cloud_codebase_service(self)
    }
}

impl super::codebase_operations::CodebaseRequestProcessorContext for AppServer {
    fn codebase_semantic_job(
        &self,
    ) -> Option<std::sync::Arc<super::semantic_index_job::SemanticIndexJobController>> {
        AppServer::codebase_semantic_job(self)
    }
    fn codebase_service(
        &self,
    ) -> Result<std::sync::Arc<super::codebase_runtime::CodebaseRuntime>, super::RpcError> {
        AppServer::codebase_service(self)
    }
    fn symbol_index_service(
        &self,
    ) -> Result<std::sync::Arc<super::symbol_index_runtime::SymbolIndexRuntime>, super::RpcError>
    {
        AppServer::symbol_index_service(self)
    }
}

impl super::codebase_retrieval_operations::CodebaseRetrievalRequestProcessorContext for AppServer {
    fn cloud_codebase_service(
        &self,
    ) -> Result<std::sync::Arc<ash_cloud_codebase::CloudCodebaseController>, super::RpcError> {
        AppServer::cloud_codebase_service(self)
    }
    fn codebase_semantic_service(
        &self,
    ) -> Option<std::sync::Arc<ash_codebase::CodebaseSemanticService>> {
        AppServer::codebase_semantic_service(self)
    }
    fn codebase_service(
        &self,
    ) -> Result<std::sync::Arc<super::codebase_runtime::CodebaseRuntime>, super::RpcError> {
        AppServer::codebase_service(self)
    }
    fn project_codebase_status(
        &self,
        runtime: &super::codebase_runtime::CodebaseRuntime,
    ) -> ash_app_server_protocol::protocol::codebase::CodebaseStatusResult {
        self.codebase_processor().project_codebase_status(runtime)
    }
    fn symbol_index_service(
        &self,
    ) -> Result<std::sync::Arc<super::symbol_index_runtime::SymbolIndexRuntime>, super::RpcError>
    {
        AppServer::symbol_index_service(self)
    }
}

impl super::config_operations::ConfigRequestProcessorContext for AppServer {
    fn managed_workspace_trust_source(
        &self,
        dir: &ash_file_access::Dir,
    ) -> Option<ash_file_access::DirId> {
        let dirs = self.dir_services.as_ref()?;
        let bindings = dirs
            .bindings
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let binding = bindings.values().find(|binding| {
            binding.kind() == worktree::ManagedDirKind::Git && binding.dir() == dir.canonical_path()
        })?;
        // Check the recovered binding against the current source directory identity.
        let source = ash_file_access::Dir::open_local(binding.source_directory()).ok()?;
        (source.id().as_str() == binding.source_dir_id() && source.id() != dir.id())
            .then(|| source.id())
    }
    fn active_dir_id(&self) -> Option<ash_file_access::DirId> {
        AppServer::active_dir_id(self)
    }
    fn codebase_semantic_service(
        &self,
    ) -> Option<std::sync::Arc<ash_codebase::CodebaseSemanticService>> {
        AppServer::codebase_semantic_service(self)
    }
    async fn emit_hook_event(
        &self,
        request: &core_api::HookEventRequest,
    ) -> Result<core_api::HookEventDecision, super::RpcError> {
        AppServer::emit_hook_event(self, request).await
    }
    fn environment_runtime_control(
        &self,
    ) -> Option<super::environment_runtime::EnvironmentRuntimeControl> {
        AppServer::environment_runtime_control(self)
    }
    fn grep_index_context(
        &self,
    ) -> Result<(std::sync::Arc<search::Service>, ash_file_access::Dir), super::RpcError> {
        AppServer::grep_index_context(self)
    }
    async fn reconcile_active_directory_grant(
        &self,
        config: &ash_config::ResolvedConfig,
    ) -> Result<(), super::environment_runtime::EnvironmentRuntimeError> {
        AppServer::reconcile_active_directory_grant(self, config).await
    }
    async fn reconcile_codebase_runtime(
        &self,
    ) -> Result<(), super::environment_runtime::EnvironmentRuntimeError> {
        AppServer::reconcile_codebase_runtime(self).await
    }
    fn reconcile_language_configuration(&self, configuration: &ash_config::LanguageServersConfig) {
        if let Ok(mut runtime) = self.language.lock() {
            runtime.reconcile_configuration(configuration);
        }
    }
    fn tool_search_embedding_status(
        &self,
    ) -> crate::tool_composition::search::configuration::ToolSearchEmbeddingStatus {
        AppServer::tool_search_embedding_status(self)
    }
}

impl super::debug_operations::DebugRequestProcessorContext for AppServer {
    fn configured_debug_adapter_services(
        &self,
    ) -> Vec<std::sync::Arc<ash_debug_manager::DebugManager>> {
        AppServer::configured_debug_adapter_services(self)
    }

    fn debug_sessions(&self) -> std::sync::Arc<ash_debug_manager::DebugSessions> {
        self.debug_sessions.clone()
    }

    fn debug_workspace_store(
        &self,
    ) -> Result<std::sync::Arc<ash_debug_manager::DebugWorkspaceStore>, super::RpcError> {
        self.debug_workspaces.clone().ok_or_else(|| {
            super::RpcError::new(
                -32070,
                ash_app_server_protocol::protocol::error::AppServerErrorName::DebugAdapterUnavailable,
            )
        })
    }

    async fn debug_adapter_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<ash_debug_manager::DebugManager>, super::RpcError> {
        AppServer::debug_adapter_service_for(self, dir_id).await
    }
}

impl super::environment_operations::EnvironmentRequestProcessorContext for AppServer {
    fn environment_directory(
        &self,
        id: &str,
    ) -> Option<(std::path::PathBuf, ash_file_access::Permissions)> {
        self.environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .directory_snapshot(id)
    }

    async fn activate_local_dirs(
        &self,
        dirs: Vec<(String, ash_file_access::Grant)>,
    ) -> Result<
        Vec<(String, std::path::PathBuf, ash_file_access::Permissions)>,
        super::environment_runtime::EnvironmentRuntimeError,
    > {
        AppServer::activate_local_dirs(self, dirs).await
    }
    async fn add_session_dir(
        &self,
        session_id: &ash_protocol::SessionId,
        root: std::path::PathBuf,
        permissions: ash_file_access::Permissions,
    ) -> Result<
        (
            std::path::PathBuf,
            ash_file_access::Mutation,
            super::environment_runtime::SessionDirEntrySnapshotSet,
        ),
        super::environment_runtime::EnvironmentRuntimeError,
    > {
        AppServer::add_session_dir(self, session_id, root, permissions).await
    }
    fn authorize_local_dir_root(
        &self,
        root: std::path::PathBuf,
        grant: Option<(ash_file_access::GrantSource, ash_file_access::Permissions)>,
    ) -> Result<ash_file_access::Grant, super::environment_runtime::EnvironmentRuntimeError> {
        AppServer::authorize_local_dir_root(self, root, grant)
    }
    async fn list_session_dirs(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<
        super::environment_runtime::SessionDirEntrySnapshotSet,
        super::environment_runtime::EnvironmentRuntimeError,
    > {
        AppServer::list_session_dirs(self, session_id).await
    }
    async fn session_folder_grant(
        &self,
        session_id: &ash_protocol::SessionId,
        path: &std::path::Path,
    ) -> Result<ash_file_access::Grant, super::RpcError> {
        AppServer::session_folder_grant(self, session_id, path).await
    }
    async fn move_session_dir(
        &self,
        session_id: &ash_protocol::SessionId,
        root: std::path::PathBuf,
        permissions: ash_file_access::Permissions,
    ) -> Result<
        (
            std::path::PathBuf,
            super::environment_runtime::SessionDirEntrySnapshotSet,
        ),
        super::environment_runtime::EnvironmentRuntimeError,
    > {
        AppServer::move_session_dir(self, session_id, root, permissions).await
    }
    async fn remove_session_dir(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
    ) -> Result<
        (
            ash_file_access::Mutation,
            super::environment_runtime::SessionDirEntrySnapshotSet,
        ),
        super::environment_runtime::EnvironmentRuntimeError,
    > {
        AppServer::remove_session_dir(self, session_id, root).await
    }
    async fn set_session_directory_grant(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        expected_revision: u64,
        permissions: ash_file_access::Permissions,
    ) -> Result<
        (
            ash_file_access::Mutation,
            super::environment_runtime::SessionDirEntrySnapshotSet,
        ),
        super::environment_runtime::EnvironmentRuntimeError,
    > {
        AppServer::set_session_directory_grant(
            self,
            session_id,
            root,
            expected_revision,
            permissions,
        )
        .await
    }
}

impl super::extension_config_operations::ExtensionConfigRequestProcessorContext for AppServer {
    async fn hook_session_grants(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<Vec<ash_file_access::Grant>, super::environment_runtime::EnvironmentRuntimeError>
    {
        AppServer::hook_session_grants(self, session_id).await
    }

    fn project_hooks_changed(&self, dir: &ash_file_access::Dir) {
        self.refresh_project_hooks(dir);
        self.updates.publish_project_hooks_changed();
    }
}

impl super::extension_host_operations::ExtensionHostRequestProcessorContext for AppServer {
    async fn file_system_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<dyn ash_file_system::FileSystem>, super::RpcError> {
        AppServer::file_system_service_for(self, dir_id).await
    }
}

impl super::fs_operations::FileSystemRequestProcessorContext for AppServer {
    fn read_document_content(
        &self,
        owner: u64,
        access: &str,
        path: &std::path::Path,
        maximum_bytes: usize,
    ) -> Result<ash_file_system::FileContent, ash_file_system::FileSystemError> {
        self.text_document_host
            .read_content(owner, access, path, maximum_bytes)
    }

    async fn resolve_file_path(
        &self,
        path: &std::path::Path,
    ) -> Result<ash_app_server_protocol::protocol::fs::FsResolvePathResult, super::RpcError> {
        AppServer::resolve_file_path(self, path).await
    }
    async fn file_system_for_target(
        &self,
        target: FileSystemTarget<'_>,
        permission: Permission,
    ) -> Result<Arc<dyn FileSystem>, RpcError> {
        self.authorized_file_system_route(target, permission)
            .await
            .map(FileSystemRoute::into_files)
    }

    async fn copy_files(
        &self,
        source: FileSystemTarget<'_>,
        source_path: &Path,
        target: FileSystemTarget<'_>,
        target_path: &Path,
    ) -> Result<(), RpcError> {
        self.copy_directory_entry(source, source_path, target, target_path)
            .await
    }

    async fn paste_system_files(
        &self,
        target: FileSystemTarget<'_>,
        path: &Path,
        operation: SystemFileTransferOperation,
    ) -> Result<bool, RpcError> {
        self.authorized_file_system_route(target, Permission::WriteFiles)
            .await?
            .into_directory()
            .ok_or_else(|| {
                RpcError::from(FileSystemError::PermissionDenied(
                    "system file paste requires a directory grant".into(),
                ))
            })?
            .paste_system_files(path, operation)
            .map_err(RpcError::from)
    }

    async fn write_file_elevated(
        &self,
        target: FileSystemTarget<'_>,
        path: &Path,
        content: &[u8],
        expected_revision: Option<&str>,
        cancellation: &CancellationToken,
    ) -> Result<FileMetadata, RpcError> {
        self.authorized_file_system_route(target, Permission::WriteFiles)
            .await?
            .into_directory()
            .ok_or_else(|| RpcError::from(FileSystemError::ElevationUnavailable))?
            .write_file_elevated(path, content, expected_revision, cancellation)
            .map_err(RpcError::from)
    }
}

impl super::git_operations::GitRequestProcessorContext for AppServer {
    fn git_executor(&self) -> &tokio::runtime::Handle {
        self.executor()
    }

    fn git_previews(&self) -> &super::git_previews::GitPreviews {
        &self.git_previews
    }

    fn authorize_worktree_source(
        &self,
        path: std::path::PathBuf,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError> {
        let denied = || super::RpcError::new(-32073, super::AppServerErrorName::PermissionRequired);
        let grant = self
            .authorize_local_dir_root(path, None)
            .map_err(|_| denied())?;
        if grant.source() != ash_file_access::GrantSource::ExplicitUser {
            return Err(denied());
        }
        grant.authorize(permission).map_err(|_| denied())
    }

    async fn session_dir_authorization(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError> {
        AppServer::session_dir_authorization(self, session_id, root, permission).await
    }
    async fn delete_worktree_session(
        &self,
        owner_thread_id: &str,
        command_id: &ash_protocol::CommandId,
    ) -> Result<(), super::RpcError> {
        self.session_processor()
            .delete_worktree_session(owner_thread_id, command_id)
            .await
    }
    async fn emit_hook_event(
        &self,
        request: &core_api::HookEventRequest,
    ) -> Result<core_api::HookEventDecision, super::RpcError> {
        AppServer::emit_hook_event(self, request).await
    }
    fn git_runtime_service(
        &self,
    ) -> Result<std::sync::Arc<super::git_runtime::GitRuntime>, super::RpcError> {
        AppServer::git_runtime_service(self)
    }
}

impl super::ide_operations::IdeRequestProcessorContext for AppServer {
    fn display_read_authorizations(
        &self,
        session: &ash_protocol::SessionId,
        thread: &ash_protocol::ThreadId,
    ) -> Result<Vec<ash_file_access::Authorization>, core_api::CoreError> {
        self.app_tools_processor()
            .display_read_authorizations(session, thread)
    }
    async fn read_session_thread_snapshot(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<core_api::ThreadView, super::RpcError> {
        self.agent_processor()
            .read_session_thread_snapshot(session_id, thread_id)
            .await
    }
    async fn session_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<ash_protocol::Session, super::RpcError> {
        self.agent_processor().session_view(session_id).await
    }
}

impl super::instruction_import::InstructionImportRequestProcessorContext for AppServer {
    async fn file_system_service_for_session_directory(
        &self,
        selector: &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        permission: ash_file_access::Permission,
    ) -> Result<std::sync::Arc<dyn ash_file_system::FileSystem>, super::RpcError> {
        AppServer::file_system_service_for_session_directory(self, selector, permission).await
    }
    async fn session_dir_authorization(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError> {
        AppServer::session_dir_authorization(self, session_id, root, permission).await
    }
}

impl super::language_operations::LanguageRequestProcessorContext for AppServer {
    async fn file_system_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<dyn ash_file_system::FileSystem>, super::RpcError> {
        AppServer::file_system_service_for(self, dir_id).await
    }
    async fn language_dir_root_for(
        &self,
        dir_id: Option<&str>,
        session_directory: Option<
            &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        >,
    ) -> Result<ash_file_access::Dir, super::RpcError> {
        AppServer::language_dir_root_for(self, dir_id, session_directory).await
    }
}

impl super::language_document_features::LanguageDocumentRequestProcessorContext for AppServer {
    async fn language_dir_root_for(
        &self,
        dir_id: Option<&str>,
        session_directory: Option<
            &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        >,
    ) -> Result<ash_file_access::Dir, super::RpcError> {
        AppServer::language_dir_root_for(self, dir_id, session_directory).await
    }
    async fn prepare_document_runtime(
        &self,
        connection_id: u64,
        dir: &ash_file_access::Dir,
        source_path: &std::path::Path,
        document: &ash_app_server_protocol::protocol::language::LanguageDocumentDto,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<super::language_runtime::LanguageRuntimeGuard, super::RpcError> {
        self.language_processor(connection_id)
            .prepare_document_runtime(dir, source_path, document, cancellation)
            .await
    }
}

impl super::mcp_operations::McpRequestProcessorContext for AppServer {
    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_ {
        AppServer::agent_runtime(self)
    }
    async fn read_session_thread(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<ash_protocol::Thread, super::RpcError> {
        self.agent_processor()
            .read_session_thread(session_id, thread_id)
            .await
    }
    fn list_app_tools(
        &self,
        origin: &ash_protocol::ToolCall,
        binding: &ash_protocol::ToolCallBinding,
    ) -> Result<Vec<serde_json::Value>, core_api::CoreError> {
        self.turn_executor_snapshot()
            .list_app_tools(origin, binding)
    }
    fn resolve_app_tool_call(
        &self,
        origin: &ash_protocol::ToolCall,
        binding: &ash_protocol::ToolCallBinding,
        name: &str,
        arguments: serde_json::Value,
        id: ash_protocol::ToolCallId,
    ) -> Result<(ash_protocol::ToolCall, ash_protocol::ToolCallBinding), core_api::CoreError> {
        self.turn_executor_snapshot()
            .resolve_app_tool_call(origin, binding, name, arguments, id)
    }
    async fn read_tool_resource(
        &self,
        call: &ash_protocol::ToolCall,
        binding: &ash_protocol::ToolCallBinding,
        uri: &str,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<ash_protocol::ToolOutputArtifact, core_api::CoreError> {
        self.turn_executor_snapshot()
            .read_tool_resource(call, binding, uri, cancellation)
            .await
    }
    async fn completed_tool_result(
        &self,
        thread_id: &ash_protocol::ThreadId,
        turn_id: &ash_protocol::TurnId,
        call_id: &ash_protocol::ToolCallId,
    ) -> Result<Option<ash_protocol::ThreadItem>, core_api::CoreError> {
        self.threads
            .completed_tool_result(thread_id, turn_id, call_id)
            .await
    }
}

impl super::memories_operations::MemoriesRequestProcessorContext for AppServer {
    fn refresh_analytics(&self) -> Result<(), super::RpcError> {
        self.diagnostics_processor().refresh_analytics()
    }
    async fn memory_scope_labels(
        &self,
        thread_id: Option<&ash_protocol::ThreadId>,
    ) -> Result<Vec<(memories::MemoryScope, String)>, String> {
        AppServer::memory_scope_labels(self, thread_id).await
    }

    async fn validate_memory_origin(
        &self,
        origin: &memories::MemoryTurnSource,
        scope: &memories::MemoryScope,
    ) -> Result<(), super::RpcError> {
        AppServer::validate_memory_origin(self, origin, scope).await
    }
}

impl super::network_operations::NetworkRequestProcessorContext for AppServer {
    async fn account_read(&self) -> Result<serde_json::Value, super::RpcError> {
        self.account_processor().account_read().await
    }
    async fn account_rate_limits_read(
        &self,
        params: &serde_json::Value,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<serde_json::Value, super::RpcError> {
        self.account_processor()
            .account_rate_limits_read(params, cancellation)
            .await
    }
    async fn provider_list(&self) -> Result<serde_json::Value, super::RpcError> {
        self.provider_processor().provider_list().await
    }
}

impl super::search_operations::SearchRequestProcessorContext for AppServer {
    async fn content_search_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<search::Jobs>, super::RpcError> {
        AppServer::content_search_service_for(self, dir_id).await
    }
    async fn content_search_service_for_session_directory(
        &self,
        selector: &ash_app_server_protocol::protocol::environment::SessionDirSelector,
    ) -> Result<std::sync::Arc<search::Jobs>, super::RpcError> {
        AppServer::content_search_service_for_session_directory(self, selector).await
    }
    fn grep_index_context(
        &self,
    ) -> Result<(std::sync::Arc<search::Service>, ash_file_access::Dir), super::RpcError> {
        AppServer::grep_index_context(self)
    }
    async fn session_dir_authorization(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError> {
        AppServer::session_dir_authorization(self, session_id, root, permission).await
    }
}

impl super::session_operations::SessionRequestProcessorContext for AppServer {
    fn session_environments(&self) -> &crate::session_environment::SessionEnvironments {
        &self.session_environments
    }
    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_ {
        AppServer::agent_runtime(self)
    }
    fn bind_session_runtime(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<(), core_api::CoreError> {
        AppServer::bind_session_runtime(self, session_id)
    }
    async fn cancel_lost_dynamic_tool_owners(
        &self,
        requests: Vec<ash_protocol::AgentRequestEnvelope>,
    ) {
        AppServer::cancel_lost_dynamic_tool_owners(self, requests).await
    }
    async fn clear_session_dirs(&self, session_id: &ash_protocol::SessionId) {
        AppServer::clear_session_dirs(self, session_id).await
    }
    async fn collect_message_checkpoints(
        &self,
        source: &dyn core_api::MessageCheckpointSource,
    ) -> Result<(), core_api::CoreError> {
        AppServer::collect_message_checkpoints(self, source).await
    }
    async fn emit_hook_event(
        &self,
        request: &core_api::HookEventRequest,
    ) -> Result<core_api::HookEventDecision, super::RpcError> {
        AppServer::emit_hook_event(self, request).await
    }
    fn git_turn_changes_runtime(
        &self,
    ) -> Result<
        std::sync::Arc<super::git_turn_changes_runtime::GitTurnChangesRuntime>,
        super::RpcError,
    > {
        self.git_turn_changes_processor().git_turn_changes_runtime()
    }
    async fn notify_thread_updates(
        &self,
        thread_id: &ash_protocol::ThreadId,
        after_sequence: u64,
    ) -> Result<(), super::RpcError> {
        self.agent_processor()
            .notify_thread_updates(thread_id, after_sequence)
            .await
    }
    async fn read_session_thread_snapshot(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<core_api::ThreadView, super::RpcError> {
        self.agent_processor()
            .read_session_thread_snapshot(session_id, thread_id)
            .await
    }
    async fn resolve_root_agent(
        &self,
        selection: &ash_protocol::AgentRoleSelection,
    ) -> Result<Option<ash_protocol::AgentConfiguration>, core_api::CoreError> {
        AppServer::resolve_root_agent(self, selection).await
    }
    async fn session_catalog_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<Option<ash_protocol::Session>, super::RpcError> {
        self.agent_processor()
            .session_catalog_view(session_id)
            .await
    }
    async fn session_result(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError> {
        self.agent_processor().session_result(session_id).await
    }
    async fn session_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<ash_protocol::Session, super::RpcError> {
        self.agent_processor().session_view(session_id).await
    }
    async fn session_views(&self) -> Result<Vec<ash_protocol::Session>, super::RpcError> {
        self.agent_processor().session_views().await
    }
    async fn stop_session_automations(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<(), super::RpcError> {
        AppServer::stop_session_automations(self, session_id).await
    }
    fn thread_directory(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Option<ash_protocol::SessionExecutionTarget>, super::RpcError> {
        AppServer::thread_directory(self, thread_id)
    }
    fn trace_reader(&self) -> ash_rollout_trace::TraceReader {
        AppServer::trace_reader(self)
    }
}

impl super::symbol_index_operations::SymbolIndexRequestProcessorContext for AppServer {
    fn codebase_service(
        &self,
    ) -> Result<std::sync::Arc<super::codebase_runtime::CodebaseRuntime>, super::RpcError> {
        AppServer::codebase_service(self)
    }
    fn symbol_index_service(
        &self,
    ) -> Result<std::sync::Arc<super::symbol_index_runtime::SymbolIndexRuntime>, super::RpcError>
    {
        AppServer::symbol_index_service(self)
    }
}

impl super::symphony_operations::SymphonyRequestProcessorContext for AppServer {
    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_ {
        AppServer::agent_runtime(self)
    }
}

impl super::symphony_tracker::SymphonyTrackerRequestProcessorContext for AppServer {
    fn github_processor(
        &self,
    ) -> Result<&super::github_processor::GitHubRequestProcessor, RpcError> {
        AppServer::github_processor(self).map(AsRef::as_ref)
    }
}

impl super::terminal_operations::TerminalRequestProcessorContext for AppServer {
    fn configured_terminal_services(
        &self,
    ) -> Vec<std::sync::Arc<exec_server::terminal::TerminalService>> {
        AppServer::configured_terminal_services(self)
    }

    fn command_terminals(
        &self,
    ) -> Option<std::sync::Arc<dyn crate::local_tools::CommandTerminalService>> {
        self.local_tool_runtime()?.command_terminals()
    }

    async fn session_dir_authorization(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError> {
        AppServer::session_dir_authorization(self, session_id, root, permission).await
    }
    async fn session_terminal_service(
        &self,
        session_id: &ash_protocol::SessionId,
        authorization: &ash_file_access::Authorization,
    ) -> Result<std::sync::Arc<exec_server::terminal::TerminalService>, super::RpcError> {
        AppServer::session_terminal_service(self, session_id, authorization).await
    }
    async fn terminal_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<exec_server::terminal::TerminalService>, super::RpcError> {
        AppServer::terminal_service_for(self, dir_id).await
    }
}

impl super::team_operations::TeamRequestProcessorContext for AppServer {
    fn user_role_exists(&self, name: &str) -> bool {
        self.home
            .as_ref()
            .is_some_and(|home| home.agents().get(name).is_some())
    }

    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_ {
        AppServer::agent_runtime(self)
    }
    fn bind_session_runtime(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<(), core_api::CoreError> {
        AppServer::bind_session_runtime(self, session_id)
    }
    async fn resolve_root_agent(
        &self,
        selection: &ash_protocol::AgentRoleSelection,
    ) -> Result<Option<ash_protocol::AgentConfiguration>, core_api::CoreError> {
        AppServer::resolve_root_agent(self, selection).await
    }
    async fn start_agent_turn_request(
        &self,
        mutation: super::operations::ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        approval_mode: ash_protocol::ApprovalMode,
        mode: ash_protocol::TaskExecution,
        tool_mode_selection: super::operations::TurnToolModeSelection,
        input: Vec<ash_protocol::UserInput>,
        kind: ash_protocol::TurnKind,
        selection: super::operations::TurnInstructionSelection,
        model_selection: super::operations::TurnModelSelection,
        reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<ash_app_server_protocol::protocol::turn::TurnStartResult, super::RpcError> {
        self.agent_processor()
            .start_agent_turn_request(
                mutation,
                thread_id,
                approval_mode,
                mode,
                tool_mode_selection,
                input,
                kind,
                selection,
                model_selection,
                reasoning_effort,
            )
            .await
    }
}

impl super::operations::AgentRequestProcessorContext for AppServer {
    fn session_environments(&self) -> &crate::session_environment::SessionEnvironments {
        &self.session_environments
    }

    fn resolve_code_review_agent(
        &self,
    ) -> Result<ash_protocol::AgentConfiguration, core_api::CoreError> {
        AppServer::resolve_code_review_agent(self)
    }

    async fn resolve_project_bot(
        &self,
        project_id: &ash_protocol::ProjectId,
        session_id: &ash_protocol::SessionId,
        member_id: &ash_protocol::AgentId,
    ) -> Result<Option<ash_protocol::AgentConfiguration>, super::RpcError> {
        use ash_app_server_protocol::protocol::error::AppServerErrorName;
        let unauthorized = || super::RpcError::new(-32073, AppServerErrorName::PermissionRequired);
        let member = self
            .project_agents()
            .ok_or_else(unauthorized)?
            .resolve(Some(project_id), session_id, member_id)
            .await
            .map_err(|_| unauthorized())?;
        self.resolve_root_agent(&member.role)
            .await
            .map_err(|error| {
                let mut response = super::core_error(error.clone());
                if let core_api::CoreError::InvalidInput(detail) = error {
                    response.detail = Some(detail);
                }
                response
            })
    }
    async fn resolve_turn_approval_mode(
        &self,
        session_id: &ash_protocol::SessionId,
        requested: Option<ash_protocol::ApprovalMode>,
    ) -> Result<ash_protocol::ApprovalMode, super::RpcError> {
        AppServer::resolve_turn_approval_mode(self, session_id, requested).await
    }

    fn set_recap_presence(
        &self,
        connection: u64,
        thread: ash_protocol::ThreadId,
        surface: String,
        focused: Option<bool>,
    ) {
        if let Some(worker) = &self.thread_recaps {
            self.updates
                .set_recap_presence(worker, connection, thread, surface, focused);
        }
    }

    async fn generate_activity_title(
        &self,
        thread: &core_api::ThreadView,
        params: &ActivityTitleParams,
        cancellation: &CancellationToken,
    ) -> Option<ActivityTitleResult> {
        let request = ash_core::PreparedActivityTitle::prepare(
            thread,
            &params.turn_id,
            &params.tool_item_ids,
            &params.locale,
        )?;
        // Cosmetic requests must not queue behind other title generations.
        static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
        let _slot = SLOTS.try_acquire().ok()?;
        let config = self.config.as_ref()?.read_snapshot_async().await.ok()?;
        let selected = LightweightTask::ActivityTitle
            .resolve(
                &config.values,
                self.model_catalog.as_ref(),
                self.model.as_ref(),
                &request.conversation_model,
            )
            .await?;
        let source = cancellation.child_source();
        let result = self
            .background
            .handle()
            .with_deadline(
                &source,
                std::time::Duration::from_secs(6),
                request.generate(&self.threads, &selected, &source.token()),
            )
            .await;
        let title = result.ok().flatten()?;
        Some(ActivityTitleResult {
            active: title.active,
            completed: title.completed,
        })
    }

    async fn generate_recap(
        &self,
        thread: &ash_protocol::ThreadId,
    ) -> Result<String, core_api::CoreError> {
        self.thread_recaps
            .as_ref()
            .ok_or_else(|| core_api::CoreError::Execution("Recaps are unavailable.".into()))?
            .manual(thread)
            .await
    }
    async fn change_session_directory_request(
        &self,
        mutation: super::operations::SessionMutation,
        change: super::session_operations::SessionDirectoryChange,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError> {
        self.session_processor()
            .change_directory(mutation, change)
            .await
    }
    async fn read_host_context(
        &self,
        owner: u64,
        resource: &ash_app_server_protocol::protocol::host_resource::HostResourceRef,
    ) -> Result<String, super::RpcError> {
        crate::host_resource_host::read_context(&self.client_host, owner, resource)
            .await
            .map_err(|_| {
                super::RpcError::new(
                    -32602,
                    ash_app_server_protocol::protocol::error::AppServerErrorName::InvalidParams,
                )
            })
    }
    async fn submit_bound_turn_with_ide(
        &self,
        thread: &ash_protocol::ThreadId,
        request: core_api::SubmitTurnRequest,
        connection: Option<u64>,
        document_mode: crate::client_host::TextDocumentMode,
        expected_ide: Option<&str>,
        precondition: Option<&thread_store::ThreadEventPrecondition>,
    ) -> Result<core_api::TurnReceipt, core_api::CoreError> {
        // Core prepares the admission and dispatches only after the host releases its
        // document binding lock. The processor sees only the complete operation.
        AppServer::agent_runtime(self)
            .submit_turn_with_admission(
                thread,
                request,
                async |thread, request, model_routing| {
                    AppServer::admit_bound_turn_with_ide(
                        self,
                        thread,
                        request,
                        connection,
                        document_mode,
                        expected_ide,
                        model_routing,
                        precondition,
                    )
                    .await
                },
                |request, updates| self.schedule_thread_title(request, updates),
            )
            .await
    }
    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_ {
        AppServer::agent_runtime(self)
    }
    async fn archive_session_request(
        &self,
        mutation: super::operations::SessionMutation,
        reason: ash_protocol::ThreadArchiveReason,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError> {
        self.session_processor()
            .archive_session_request(mutation, reason)
            .await
    }
    fn attach_instruction(
        &self,
        session_id: &ash_protocol::SessionId,
        path: &str,
    ) -> Result<ash_protocol::UserInput, super::RpcError> {
        self.instruction_processor()
            .attach_instruction(session_id, path)
    }
    async fn cancel_lost_dynamic_tool_owners(
        &self,
        requests: Vec<ash_protocol::AgentRequestEnvelope>,
    ) {
        AppServer::cancel_lost_dynamic_tool_owners(self, requests).await
    }
    async fn delete_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_protocol::SessionId, super::RpcError> {
        self.session_processor()
            .delete_session_request(mutation)
            .await
    }
    async fn emit_hook_event(
        &self,
        request: &core_api::HookEventRequest,
    ) -> Result<core_api::HookEventDecision, super::RpcError> {
        AppServer::emit_hook_event(self, request).await
    }
    async fn fork_session_request(
        &self,
        mutation: super::operations::SessionMutation,
        parent_thread_id: ash_protocol::ThreadId,
        title: String,
        comparison: Option<ash_app_server_protocol::protocol::session::ComparisonForkParams>,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionThreadResult, super::RpcError>
    {
        self.session_processor()
            .fork_session_request(mutation, parent_thread_id, title, comparison)
            .await
    }
    fn local_tool_runtime(
        &self,
    ) -> Option<std::sync::Arc<super::environment_runtime::EnvironmentToolRuntime>> {
        AppServer::local_tool_runtime(self)
    }
    fn refresh_analytics(&self) -> Result<(), super::RpcError> {
        self.diagnostics_processor().refresh_analytics()
    }
    async fn restore_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError> {
        self.session_processor()
            .restore_session_request(mutation)
            .await
    }
    async fn stop_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError> {
        self.session_processor()
            .stop_session_request(mutation)
            .await
    }
    async fn submit_workflow(
        &self,
        thread: &ash_protocol::ThreadId,
        command: workflows::Command,
        request: core_api::SubmitTurnRequest,
        connection: Option<u64>,
        document_mode: crate::client_host::TextDocumentMode,
        expected_ide: Option<&str>,
        precondition: Option<&thread_store::ThreadEventPrecondition>,
    ) -> Result<workflows::Receipt, core_api::CoreError> {
        AppServer::submit_workflow(
            self,
            thread,
            command,
            request,
            connection,
            document_mode,
            expected_ide,
            precondition,
        )
        .await
    }
    fn workflow_store(&self) -> &workflows::Store {
        &self.workflows
    }
    async fn terminal_service(
        &self,
    ) -> Result<std::sync::Arc<exec_server::terminal::TerminalService>, super::RpcError> {
        AppServer::terminal_service(self).await
    }
    fn thread_directory(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Option<ash_protocol::SessionExecutionTarget>, super::RpcError> {
        AppServer::thread_directory(self, thread_id)
    }

    async fn reply_directory_fallback(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Option<ash_protocol::SessionExecutionTarget>, super::RpcError> {
        let Some(directory) = self.bound_turn_directory(thread_id) else {
            return Ok(None);
        };
        let record = self
            .threads
            .thread_catalog_record(thread_id)
            .await
            .map_err(super::core_error)?;
        // A managed binding can supply a missing reply directory while the root
        // Thread still uses its original directory. Reading the catalog after the
        // binding detects a concurrent directory change before applying the fallback.
        if record.directory_configured {
            return Ok(None);
        }
        Ok(Some(directory))
    }
}

impl super::app_tools_operations::AppToolsRequestProcessorContext for AppServer {
    async fn record_pull_request_artifact(
        &self,
        context: &app_tools::AppToolContext,
        repository: &github::Repository,
        number: u64,
    ) -> Result<(), core_api::CoreError> {
        let store = self.history_store.as_ref().ok_or_else(|| {
            core_api::CoreError::Execution("artifact records are unavailable".into())
        })?;
        let root = ash_protocol::ThreadId::new(context.session_id.as_str())
            .map_err(|error| core_api::CoreError::Execution(error.to_string()))?;
        if store
            .record_agent_pull_request(
                &root,
                repository,
                number,
                &context.thread_id,
                &context.turn_id,
            )
            .await
            .map_err(core_api::CoreError::ThreadStore)?
        {
            self.updates.publish_session_changed(&context.session_id);
        }
        Ok(())
    }

    async fn list_sessions_page(
        &self,
        query: &thread_store::SessionCatalogQuery,
    ) -> Result<thread_store::SessionCatalogPage, core_api::CoreError> {
        use core_api::AgentRuntime;
        self.agent_runtime().list_sessions_page(query).await
    }

    async fn archive_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError> {
        self.session_processor()
            .archive_session_request(mutation, ash_protocol::ThreadArchiveReason::Completed)
            .await
    }
    async fn create_session(
        &self,
        params: ash_app_server_protocol::protocol::session::SessionCreateParams,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError> {
        self.session_processor().create_session(params).await
    }
    async fn fork_session_request(
        &self,
        mutation: super::operations::SessionMutation,
        parent_thread_id: ash_protocol::ThreadId,
        title: String,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionThreadResult, super::RpcError>
    {
        self.session_processor()
            .fork_session_request(mutation, parent_thread_id, title, None)
            .await
    }
    async fn read_session_thread_snapshot(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<core_api::ThreadView, super::RpcError> {
        self.agent_processor()
            .read_session_thread_snapshot(session_id, thread_id)
            .await
    }
    async fn restore_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError> {
        self.session_processor()
            .restore_session_request(mutation)
            .await
    }
    async fn session_thread_read(
        &self,
        params: &serde_json::Value,
    ) -> Result<serde_json::Value, super::RpcError> {
        self.agent_processor().session_thread_read(params).await
    }
    async fn session_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<ash_protocol::Session, super::RpcError> {
        self.agent_processor().session_view(session_id).await
    }
}

impl super::queue_operations::QueueRequestProcessorContext for AppServer {
    fn artifact_host(&self, connection: u64) -> Option<String> {
        self.client_host.artifact_host(connection)
    }

    fn artifact_connection(&self, instance: &str) -> Option<u64> {
        self.client_host.artifact_connection(instance)
    }

    async fn queue_uses_profile_host(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<bool, core_api::CoreError> {
        let thread = self.threads.thread_catalog_record(thread_id).await?;
        let route = super::session_execution_router::SessionExecutionRouter::new(&self.threads)
            .resolve(session_id)
            .await?;
        Ok(route.uses_profile_host(thread.execution_target.as_ref()))
    }

    async fn resolve_turn_approval_mode(
        &self,
        session_id: &ash_protocol::SessionId,
        requested: Option<ash_protocol::ApprovalMode>,
    ) -> Result<ash_protocol::ApprovalMode, super::RpcError> {
        AppServer::resolve_turn_approval_mode(self, session_id, requested).await
    }

    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_ {
        AppServer::agent_runtime(self)
    }
    fn bind_session_runtime(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<(), core_api::CoreError> {
        AppServer::bind_session_runtime(self, session_id)
    }
    async fn normalize_input(
        &self,
        owner: Option<u64>,
        session_id: &ash_protocol::SessionId,
        input: Vec<ash_app_server_protocol::protocol::turn::InputItem>,
    ) -> Result<Vec<ash_protocol::UserInput>, super::RpcError> {
        self.agent_processor()
            .normalize_input(owner, session_id, input)
            .await
    }
    async fn read_session_thread(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<ash_protocol::Thread, super::RpcError> {
        self.agent_processor()
            .read_session_thread(session_id, thread_id)
            .await
    }
    fn refresh_analytics(&self) -> Result<(), super::RpcError> {
        self.diagnostics_processor().refresh_analytics()
    }
    async fn start_agent_turn_request(
        &self,
        mutation: super::operations::ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        approval_mode: ash_protocol::ApprovalMode,
        mode: ash_protocol::TaskExecution,
        tool_mode_selection: super::operations::TurnToolModeSelection,
        input: Vec<ash_protocol::UserInput>,
        kind: ash_protocol::TurnKind,
        selection: super::operations::TurnInstructionSelection,
        model_selection: super::operations::TurnModelSelection,
        reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<ash_app_server_protocol::protocol::turn::TurnStartResult, super::RpcError> {
        self.agent_processor()
            .start_agent_turn_request(
                mutation,
                thread_id,
                approval_mode,
                mode,
                tool_mode_selection,
                input,
                kind,
                selection,
                model_selection,
                reasoning_effort,
            )
            .await
    }
    fn turn_instruction_selection(
        &self,
        input: &mut Vec<ash_protocol::UserInput>,
        command_interpretation: ash_protocol::CommandInterpretation,
    ) -> Result<super::operations::TurnInstructionSelection, super::RpcError> {
        self.agent_processor()
            .turn_instruction_selection(input, command_interpretation)
    }
}

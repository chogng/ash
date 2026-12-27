use crate::SlashCommandCatalog;
use crate::browser_host::BrowserHost;
use crate::browser_tool::BrowserToolPolicy;
use crate::browser_tool::BrowserToolService;
use crate::model_catalog::ModelCatalog;
use crate::model_catalog::unavailable_model_catalog;
use crate::resource_store::ResourceError;
use crate::resource_store::ResourceStore;
use ash_app_server_protocol::protocol::error::AppServerError;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::protocol::registry::client_method;
use ash_app_server_protocol::protocol::registry::client_method_definition;
use ash_app_server_protocol::rpc::JsonRpcFailure;
use ash_app_server_protocol::rpc::JsonRpcId;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_app_server_protocol::rpc::JsonRpcSuccess;
use ash_app_server_transport::DEFAULT_MAX_MESSAGE_BYTES;
use ash_app_server_transport::JsonlReader;
use ash_app_server_transport::JsonlWriter;
use ash_async_utils::CancellationToken;
use ash_attachments::AttachmentUploads;
use ash_config::ConfigStore;
use ash_core::AgentTreeLimits;
use ash_core::MultiAgentCoordinator;
use ash_core::ThreadController;
use ash_core::ToolService;
use ash_core::TurnActionPolicy;
use ash_core::TurnExecutor;
use ash_extension_api::ExtensionRegistry;
use ash_external_ext::packages::ExtensionPackages;
use ash_external_ext::packages::ExtensionRoot;
use ash_model_provider::ProviderCredentialService;
use ash_protocol::InteractionCancelReason;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadUpdateEnvelope;
use ash_skills_extension::SkillConfigSnapshotProvider;
use ash_skills_extension::SkillRuntime;
use ash_skills_extension::SkillWatcher;
use ash_turn_milestones::MilestoneSource;
use ash_turn_milestones::MilestoneWatches;
use core_api::ActionPolicyService;
use core_api::AgentRuntime;
use core_api::CoreError;
use core_api::ModelService;
use core_api::ThreadUpdateSink;
use core_api::TurnExecutionTerminalState;
pub(crate) use network_operations::http_transport_mode;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::io::BufRead;
use std::io::BufReader;
use std::io::Write;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::RwLock;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;

#[path = "server/request_processors/account.rs"]
mod account_operations;
mod account_usage;
mod agent_environment_source;
#[cfg(test)]
mod agent_runtime_tests;
mod agent_selection;
mod agent_tools;
mod app_tools_adapter;
#[path = "server/request_processors/app_tools.rs"]
mod app_tools_operations;
#[path = "server/request_processors/approval_environment.rs"]
mod approval_environment_operations;
#[path = "server/request_processors/artifact_catalog.rs"]
mod artifact_catalog_processor;
#[path = "server/request_processors/assets.rs"]
mod asset_operations;
#[cfg(test)]
mod asset_operations_tests;
#[path = "server/request_processors/attachments.rs"]
mod attachment_operations;
#[cfg(test)]
mod attachment_operations_tests;
mod automation_execution;
#[path = "server/request_processors/automation.rs"]
mod automation_operations;
#[path = "server/request_processors/backup.rs"]
mod backup_processor;
mod browser_file_access;
#[path = "server/request_processors/browser.rs"]
mod browser_processor;
mod browser_workspace;
mod comparison_verdict;
#[path = "server/request_processors/documents.rs"]
mod documents_processor;
#[path = "server/request_processors/pdf.rs"]
mod pdf_operations;
pub(crate) use browser_workspace::WebWorkspaceRollback;

mod call_adapters;
#[path = "server/request_processors/calls.rs"]
mod call_operations;
mod call_runtime;
mod call_video;
#[path = "server/request_processors/channels.rs"]
mod channel_operations;
#[cfg(test)]
mod channel_operations_tests;
#[path = "server/request_processors/collaboration.rs"]
mod collaboration_operations;
mod collaboration_runtime;
mod computer_use;
#[path = "server/request_processors/configuration.rs"]
mod config_operations;
pub(crate) mod config_runtime;
mod connector_catalog;
#[path = "server/request_processors/connectors.rs"]
mod connector_operations;
pub(crate) mod connector_runtime;
#[cfg(test)]
mod context_read_tests;
#[path = "server/request_processors/debug.rs"]
mod debug_operations;
mod desktop_capabilities;
mod development_publication;
#[path = "server/request_processors/diagnostics.rs"]
mod diagnostics_operations;
#[path = "server/request_processors/dictation.rs"]
mod dictation_operations;
#[path = "server/request_processors/diff.rs"]
mod diff_operations;
mod dir_contributions;
mod directory_permissions;
#[path = "server/request_processors/environment.rs"]
mod environment_operations;
mod environment_runtime;
mod execution_policy;
mod extension_binary;
#[path = "server/request_processors/extension_configuration.rs"]
mod extension_config_operations;
#[path = "server/request_processors/extension_hosts.rs"]
mod extension_host_operations;
pub(crate) mod extension_host_runtime;
#[path = "server/request_processors/extensions.rs"]
mod extension_operations;
mod extension_packages_extension_sources;
pub(crate) mod extension_packages_language_runtime;
#[cfg(test)]
#[path = "server/extension_packages_language_runtime_tests.rs"]
mod extension_packages_language_runtime_tests;
#[path = "server/request_processors/extension_packages.rs"]
mod extension_packages_operations;
#[cfg(test)]
#[path = "server/extension_packages_operations_tests.rs"]
mod extension_packages_operations_tests;
mod extension_packages_projection;
pub(crate) mod extension_packages_runtime;
mod extension_packages_skill_sources;
mod extension_recommendations;
#[path = "server/request_processors/filesystem.rs"]
mod fs_operations;
mod fs_watcher;
#[path = "server/request_processors/git.rs"]
mod git_operations;
mod git_previews;
mod git_runtime;
mod git_turn_changes_commit;
mod git_turn_changes_message;
mod git_turn_changes_observer;
#[path = "server/request_processors/git_turn_changes.rs"]
mod git_turn_changes_operations;
mod git_turn_changes_runtime;
mod semantic_models;
#[path = "server/request_processors/settings_search.rs"]
mod settings_search;
mod tool_catalog_export;
pub(crate) use git_turn_changes_runtime::ProfileTurnChanges;
#[cfg(test)]
#[path = "github_issue_tests.rs"]
mod github_issue_tests;
#[path = "server/request_processors/github.rs"]
mod github_processor;
mod home_context;
mod hook_events;
#[path = "server/request_processors/ide.rs"]
mod ide_operations;
mod initialize;
#[path = "server/request_processors/input_completions.rs"]
mod input_completions_processor;
#[path = "server/request_processors/instruction_import.rs"]
mod instruction_import;
#[path = "server/request_processors/instructions.rs"]
mod instruction_operations;
mod instruction_tool;
mod interaction_runtime;
#[path = "server/request_processors/issues.rs"]
mod issue_operations;
#[path = "server/request_processors/issue_reporter.rs"]
mod issue_reporter_operations;
#[path = "server/request_processors/language_documents.rs"]
mod language_document_features;
#[path = "server/request_processors/language.rs"]
mod language_operations;
mod language_runtime;
#[path = "server/request_processors/mcp.rs"]
mod mcp_operations;
mod memories_context;
#[path = "server/request_processors/memories.rs"]
mod memories_operations;
#[path = "server/request_processors/memory_diagnostics.rs"]
mod memory_diagnostics_processor;
mod message_checkpoints;
#[path = "server/request_processors/message_history.rs"]
mod message_history_processor;
pub(crate) mod message_queue;
#[path = "server/request_processors/sandbox.rs"]
mod sandbox;
pub(crate) use git_runtime::SESSION_GIT_REPOSITORY_PREFIX;
#[path = "server/request_processors/models.rs"]
mod models_processor;
#[path = "server/request_processors/network.rs"]
mod network_operations;
pub(crate) mod notification_queue;
#[path = "server/request_processors/agent.rs"]
mod operations;
mod plugin_extension_sources;
#[path = "server/request_processors/plugins.rs"]
mod plugin_operations;
mod plugin_runtime;
mod plugin_skill_sources;
mod prepared_extension_sources;
pub(crate) mod product_resources;
mod project_context;
#[path = "server/request_processors/projects.rs"]
mod project_operations;
#[cfg(test)]
#[path = "server/project_operations_tests.rs"]
mod project_operations_tests;
mod project_projection;
mod project_roster;
#[path = "server/request_processors/providers.rs"]
mod provider_operations;
mod queue_execution;
#[path = "server/request_processors/queue.rs"]
mod queue_operations;
mod request_contexts;
pub(crate) mod request_dispatch;
mod request_processing;
mod request_serialization;
#[path = "server/request_processors/resources.rs"]
mod resources_processor;
mod runtime_extensions;
#[path = "server/request_processors/search.rs"]
mod search_operations;
#[path = "server/request_processors/secrets.rs"]
mod secret_operations;
#[path = "server/request_processors/sessions.rs"]
mod session_operations;
#[path = "server/request_processors/session_runtime.rs"]
mod session_runtime_processor;
pub(crate) mod subscription_worker;
mod wire_log;
mod workflow_automation;
mod workflow_background;
mod workflow_context;
mod workflow_dispatch;
#[path = "server/request_processors/workflows.rs"]
mod workflow_operations;
mod workflow_steps;
mod workflow_verification;

#[path = "server/request_processors/skills.rs"]
mod skill_operations;
mod subscription_adapter;
mod symphony_execution;
#[path = "server/request_processors/symphony.rs"]
mod symphony_operations;
#[path = "server/request_processors/symphony_projects.rs"]
mod symphony_projects;
#[path = "server/request_processors/symphony_tracker.rs"]
mod symphony_tracker;
#[path = "server/request_processors/syntax.rs"]
mod syntax_operations;
#[path = "server/request_processors/task_delivery.rs"]
mod task_delivery_processor;
#[path = "server/request_processors/teams.rs"]
mod team_operations;
#[cfg(test)]
#[path = "server/team_operations_tests.rs"]
mod team_operations_tests;
#[path = "server/request_processors/terminals.rs"]
mod terminal_operations;
#[path = "server/request_processors/testing.rs"]
mod testing_operations;

pub(crate) mod session_directory_cleanup;
mod session_execution_router;
mod speech_instructions;
#[cfg(test)]
mod speech_instructions_tests;
mod speech_policy;
mod storage_overview;
mod storage_watch;
#[cfg(test)]
mod testing_operations_tests;
mod thread_dir_binding;
mod thread_dirs;
mod thread_history_files;
mod thread_recap;
mod thread_title;
mod turn_backend_router;
pub(crate) mod update_broker;
pub(crate) mod update_plan_tool;
pub(crate) mod user_input_tool;
#[path = "server/request_processors/voice.rs"]
mod voice_operations;
#[cfg(test)]
#[path = "server/voice_operations_tests.rs"]
mod voice_operations_tests;

const OUTBOUND_MESSAGE_QUEUE_CAPACITY: usize = 256;

use ash_mcp_extension::McpRuntimeControl;
pub(crate) use environment_runtime::DirGrantPolicy;
use environment_runtime::EnvironmentRuntime;
pub(crate) use environment_runtime::EnvironmentRuntimeControl;
pub(crate) use environment_runtime::EnvironmentRuntimeError;
pub(crate) use environment_runtime::EnvironmentToolRuntime;
use environment_runtime::LocalEnvironmentHost;
use notification_queue::NotificationListener;
use notification_queue::NotificationQueue;
use request_serialization::RequestCancellationRegistry;
use request_serialization::RequestScheduler;
use update_broker::UpdateBroker;

pub struct AppServer {
    // Drain admitted work before releasing directory services or the embedded runtime.
    background: crate::host_runtime::BackgroundTasks,
    pub(crate) session_runtimes:
        Option<Arc<crate::session_runtime_provider::SessionRuntimeProvider>>,
    pub(crate) task_delivery: Option<Arc<task_delivery::Runtime>>,
    backup_processor: backup_processor::BackupRequestProcessor,
    artifact_catalog_processor: artifact_catalog_processor::ArtifactCatalogRequestProcessor,
    documents_processor: documents_processor::DocumentPublication,
    diff_processor: diff_operations::DiffRequestProcessor,
    git_previews: git_previews::GitPreviews,
    queue: Option<Arc<queue::QueueStore>>,
    queue_directory: Option<String>,
    diagnostics: diagnostics::Diagnostics,
    build_info: build_info::BuildInfo,
    pub(crate) telemetry: ash_otel::Telemetry,
    analytics: Arc<analytics::Analytics>,
    feedback: feedback::Feedback,
    pub(super) threads: Arc<ThreadController>,
    trace_recorder: Arc<ash_rollout_trace::TraceRecorder>,
    thread_worktree_binder: Arc<dyn core_api::ThreadWorktreeBinder>,
    pub(super) multi_agent: Arc<MultiAgentCoordinator>,
    model: Arc<dyn ModelService>,
    model_catalog: Arc<dyn ModelCatalog>,
    thread_recaps: Option<Arc<thread_recap::ThreadRecaps>>,
    model_instructions: Arc<ash_models_manager::ModelInstructionCatalog>,
    request_scheduler: RequestScheduler,
    request_cancellations: RequestCancellationRegistry,
    browser_favicons: Arc<std::sync::OnceLock<Option<crate::browser_favicons::BrowserFavicons>>>,
    pub(super) resources: Arc<Mutex<ResourceStore>>,
    asset_processor: asset_operations::AssetsRequestProcessor,
    pdf: ash_pdf::PdfService,
    memory_diagnostics_processor: memory_diagnostics_processor::MemoryDiagnosticsRequestProcessor,
    memories: Option<Arc<memories::Memories>>,
    approval_environment: Option<Arc<guardian_environment::Environment>>,
    attachment_uploads: AttachmentUploads,
    network_policy: ash_http_client::OutboundNetworkPolicy,
    calls: Arc<call_runtime::Calls>,
    voices: voice_operations::Voices,
    dictation: realtime_voice::DictationManager,
    dictation_models: realtime_voice::DictationModelManager,
    microphone_gate: tokio::sync::Mutex<()>,
    collaboration_processor: collaboration_operations::CollaborationRequestProcessor,
    channels: ash_collab::channel_client::ChannelAccount,
    pub(super) extensions: Mutex<ExtensionPackages>,
    pub(super) config: Option<Arc<ConfigStore>>,
    home: Option<Arc<ash_home::AshHome>>,
    terminal_host: Option<std::path::PathBuf>,
    pub(super) provider_credentials: Option<Arc<ProviderCredentialService>>,
    secret_processor: secret_operations::SecretRequestProcessor,
    environment_config: Arc<RwLock<environment_runtime::EnvironmentRuntimeConfig>>,
    connector_processor: connector_operations::ConnectorRequestProcessor,
    pub(super) mcp_oauth: Option<Arc<ash_mcp_extension::McpOAuthService>>,
    pub(super) plugins: Option<ash_core_plugins::PluginActivationAuthority>,
    extension_hosts: Option<extension_host_runtime::ExtensionHostRuntime>,
    built_in_editor_extensions: extension_host_runtime::source::BuiltInEditorExtensions,
    extension_state: Option<Arc<ash_state::SqliteExtensionStateStore>>,
    session_environments: Arc<crate::session_environment::SessionEnvironments>,
    extension_secrets: Option<Arc<dyn ash_secrets::SecretStore>>,
    pub(super) plugin_package_service: Option<Arc<dyn ash_core_plugins::ExtensionPackageService>>,
    plugins_manager: Option<Arc<ash_core_plugins::ExtensionPackageManager>>,
    extension_packages_editor_extension_admission:
        Option<Arc<dyn crate::ExtensionsEditorExtensionAdmission>>,
    editor_extension_policy: Option<Arc<ash_core_plugins::EditorExtensionPolicy>>,
    pub(crate) apps: Arc<crate::ash_apps::AppRegistry>,
    built_in_extension_runtimes: Vec<Arc<dyn ash_external_ext::BuiltInExtensionRuntime>>,
    extension_packages_language_runtime:
        Option<extension_packages_language_runtime::ExtensionsLanguageRuntime>,
    plugin_skill_sources: Option<Arc<dyn ash_skills_extension::DynamicSkillSourceProvider>>,
    extension_packages_skill_sources:
        Option<Arc<dyn ash_skills_extension::DynamicSkillSourceProvider>>,
    plugin_extension_sources:
        Option<Arc<dyn ash_external_ext::packages::DynamicExtensionSourceProvider>>,
    prepared_extension_sources:
        Option<Arc<dyn ash_external_ext::packages::DynamicExtensionSourceProvider>>,
    extension_packages_extension_sources:
        Option<Arc<dyn ash_external_ext::packages::DynamicExtensionSourceProvider>>,
    pub(super) mcp_runtime: Arc<McpRuntimeControl>,
    language: Arc<Mutex<language_runtime::AppServerLanguageRuntime>>,
    syntax_processor: syntax_operations::SyntaxRequestProcessor,
    testing: testing::TestingService,
    approval_review_model: Option<ash_core::ApprovalReviewerFactory>,
    login: Option<Arc<ash_login::LoginService>>,
    github_accounts: Option<Arc<dyn github::GitHubAccountManager>>,
    github_credentials: Option<Arc<dyn github::GitHubCredentialProvider>>,
    github_processor: Option<Arc<github_processor::GitHubRequestProcessor>>,
    issue_reporter: Option<github::GitHubIssueReporter>,
    chatgpt: Option<Arc<ash_chatgpt::ChatGptAccount>>,
    kimi: Option<Arc<ash_kimi::KimiOAuth>>,
    supergrok: Option<Arc<supergrok::SuperGrokOAuth>>,
    glm_accounts: std::collections::BTreeMap<String, Arc<ash_glm::GlmOAuth>>,
    pub(super) environment_runtime_gate: Arc<async_lock::Mutex<()>>,
    environment_runtime: Arc<RwLock<EnvironmentRuntime>>,
    web_configuration: Arc<RwLock<Option<browser_workspace::ConfigurationFile>>>,
    turn_backend: Arc<turn_backend_router::TurnBackendHandle>,
    local_environment_host: Option<LocalEnvironmentHost>,
    dynamic_tool_source: Option<crate::tool_composition::ToolSource>,
    execution_tool_source: Option<crate::tool_composition::ToolSource>,
    extension_tool_source: Option<crate::tool_composition::ToolSource>,
    browser_host: Arc<BrowserHost>,
    ide_registry: Arc<crate::ide_registry::IdeRegistry>,
    pub(super) client_host: Arc<crate::client_host::ClientHost>,
    pub(super) text_document_host: Arc<crate::text_document_host::TextDocumentHost>,
    browser_tool_source: crate::tool_composition::ToolSource,
    app_tool_source: crate::tool_composition::ToolSource,
    app_tools_host: Arc<crate::app_tools_host::AppToolsHost>,
    environment_state: EnvironmentStateMode,
    debug_workspaces: Option<Arc<ash_debug_manager::DebugWorkspaceStore>>,
    debug_sessions: Arc<ash_debug_manager::DebugSessions>,
    settings_search: settings_search::SettingsSearch,
    provider_runtime: Option<Arc<ash_model_provider::ModelProviderRuntime>>,
    network_diagnostics: Option<network_operations::NetworkDiagnostics>,
    semantic_model_provider: Option<Arc<dyn ash_model_provider::SemanticModelProvider>>,
    pub(super) slash_commands: SlashCommandCatalog,
    agent_extensions: Arc<ExtensionRegistry>,
    git_attribution_policy: Option<Arc<dyn git_attribution::GitAttributionPolicySource>>,
    notes: Option<Arc<history_notes::NotesStore>>,
    message_board: Option<agent_message_board_host::MessageBoard>,
    workflows: Arc<workflows::Store>,
    pub(super) skills: Option<Arc<SkillRuntime>>,
    _skill_watcher: Option<SkillWatcher>,
    _config_watcher: Option<config_runtime::ConfigWatcher>,
    _subscription_observer: Option<ash_subscriptions::SubscriptionObserver>,
    _plugin_watcher: Option<plugin_runtime::PluginWatcher>,
    _extension_packages_watcher: Option<extension_packages_runtime::ExtensionsChangeWatcher>,
    _language_extension_watcher: Option<extension_packages_runtime::ExtensionsChangeWatcher>,
    _tool_config_watcher: Option<crate::local::ToolConfigWatcher>,
    _interaction_deadline_watcher: interaction_runtime::InteractionDeadlineWatcher,
    git_turn_changes: Option<Arc<git_turn_changes_runtime::GitTurnChangesRuntime>>,
    pub(crate) session_directory_cleanup:
        Option<Arc<session_directory_cleanup::ProfileDirectoryCleanup>>,
    dir_services: Option<Arc<thread_dirs::ThreadDirs>>,
    issue_processor: Option<Arc<issue_operations::IssueRequestProcessor>>,
    history_store: Option<Arc<ash_state::SqliteThreadStore>>,
    projects: Option<Arc<ash_projects::ProjectCoordinator>>,
    teams: Option<Arc<ash_teams::TeamCoordinator>>,
    session_members: Arc<OnceLock<Arc<dyn agent::SessionMemberResolver>>>,
    team_memberships: Arc<OnceLock<Arc<ash_teams::TeamCoordinator>>>,
    automation_processor: automation_operations::AutomationRequestProcessor,
    message_history_processor: message_history_processor::MessageHistoryRequestProcessor,
    symphony: Option<Arc<ash_symphony::Store>>,
    pub(crate) updates: Arc<UpdateBroker>,
    // Drop services and their subscriptions before the embedded runtime.
    host_runtime: crate::host_runtime::HostRuntime,
}

#[derive(Clone, Default)]
enum EnvironmentStateMode {
    #[default]
    Unconfigured,
    Ephemeral,
    Persistent(std::sync::Arc<ash_state::StateRuntime>),
}

impl EnvironmentStateMode {
    fn runtime(&self) -> Option<std::sync::Arc<ash_state::StateRuntime>> {
        match self {
            Self::Persistent(runtime) => Some(std::sync::Arc::clone(runtime)),
            Self::Unconfigured | Self::Ephemeral => None,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct ConnectionState {
    config_reads: Arc<request_dispatch::ConfigReads>,
    glob_reads: Arc<request_dispatch::GlobReads>,
    project_reads: Arc<request_dispatch::ListReads>,
    artifact_reads: Arc<request_dispatch::ListReads>,
    tcp_streams: Arc<network_proxy::TcpStreams>,
    sandbox_relays: Arc<sandbox::Relays>,
    pub(super) connection_id: u64,
    authority: ConnectionAuthority,
    chat_project_memories: bool,
    pub(crate) ide_attachment: Arc<crate::client_host::IdeAttachment>,
    state: Arc<Mutex<ConnectionMutableState>>,
    outbound_notifications: NotificationQueue,
    wire_log: Arc<Mutex<wire_log::WireLog>>,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum ConnectionAuthority {
    #[default]
    Client,
    ProductHost,
    RemoteHost,
    Browser,
}

#[derive(Debug, Default)]
struct ConnectionWatches {
    session_git: Option<Arc<git_runtime::SessionGitScope>>,
    storage: Option<storage_watch::StorageWatch>,
    worktrees: BTreeMap<ash_protocol::CommandId, git_runtime::GitWatcher>,
}

impl ConnectionWatches {
    async fn shutdown(self) {
        let git = self
            .session_git
            .and_then(Arc::into_inner)
            .map(|scope| scope.watcher);
        let watches = git.into_iter().chain(self.worktrees.into_values());
        tokio::join!(
            futures::future::join_all(watches.map(git_runtime::GitWatcher::shutdown)),
            async {
                if let Some(watch) = self.storage {
                    watch.shutdown().await;
                }
            },
        );
    }
}

#[derive(Debug, Default)]
struct ConnectionMutableState {
    watches: ConnectionWatches,
    extension_hosts: Option<extension_host_runtime::ExtensionHostRuntime>,
    closed: bool,
    initialized: bool,
    request_ids: request_processing::RequestIds,
    extension_packages_leases: BTreeSet<String>,
    directory_grants_host: bool,
    file_uploads: ash_file_system::FileImports<fs_operations::FileImportScope>,
    workspace_sessions_only: bool,
    window: Option<ash_protocol::WorkbenchWindow>,
}

impl ConnectionState {
    fn session_git_runtime(
        &self,
        repository_id: Option<&str>,
    ) -> Result<Option<Arc<git_runtime::GitRuntime>>, RpcError> {
        if !repository_id
            .is_some_and(|id| id.starts_with(git_runtime::SESSION_GIT_REPOSITORY_PREFIX))
        {
            return Ok(None);
        }
        self.session_git_scope()
            .map(|scope| Some(Arc::clone(&scope.runtime)))
            .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::GitRepositoryNotFound))
    }

    fn session_git_scope(&self) -> Option<Arc<git_runtime::SessionGitScope>> {
        connection_state(self).watches.session_git.clone()
    }

    fn replace_session_git_scope(&self, scope: Option<Arc<git_runtime::SessionGitScope>>) {
        let previous = {
            let mut state = connection_state(self);
            if state.closed {
                return;
            }
            std::mem::replace(&mut state.watches.session_git, scope)
        };
        // A watcher can be waiting for Git I/O. Never join it with the connection locked.
        drop(previous);
    }

    pub(crate) fn wire_received(&self, raw: &str, envelope: &Value) {
        self.wire_log.lock().unwrap().received(raw, envelope);
    }

    pub(crate) fn wire_sent(&self, raw: &str) {
        self.wire_log.lock().unwrap().sent(raw);
    }

    fn is_closed(&self) -> bool {
        connection_state(self).closed
    }

    fn mark_closed(&self) -> Option<ConnectionWatches> {
        let mut state = connection_state(self);
        if state.closed {
            return None;
        }
        state.closed = true;
        let watches = std::mem::take(&mut state.watches);
        let uploads = std::mem::take(&mut state.file_uploads);
        drop(state);
        drop(uploads);
        Some(watches)
    }

    fn is_initialized(&self) -> bool {
        connection_state(self).initialized
    }

    /// Scheduled workflow turns use a local host scope without an attached client.
    /// External requests must finish initialization before reaching a processor.
    fn initiating_client(&self) -> Option<u64> {
        self.is_initialized().then_some(self.connection_id)
    }

    fn set_initialized(&self, window: Option<ash_protocol::WorkbenchWindow>) {
        let mut state = connection_state(self);
        state.window = window;
        state.initialized = true;
    }

    fn window(&self) -> Option<ash_protocol::WorkbenchWindow> {
        connection_state(self).window
    }

    fn workspace_sessions_only(&self) -> bool {
        connection_state(self).workspace_sessions_only
    }

    fn automation_scope(&self) -> ash_automation::AutomationScope {
        if self.workspace_sessions_only() {
            ash_automation::AutomationScope::CodeOnly
        } else {
            ash_automation::AutomationScope::Profile
        }
    }

    fn schedule_scope(&self, include_workflows: bool) -> ash_automation::AutomationScope {
        if include_workflows && self.allows_workflows() {
            ash_automation::AutomationScope::WithWorkflows
        } else {
            self.automation_scope()
        }
    }

    fn reference_read_scope(&self) -> queue::ReferenceReadScope {
        if self.workspace_sessions_only() {
            queue::ReferenceReadScope::Workspace
        } else {
            queue::ReferenceReadScope::Profile
        }
    }

    fn record_request_id(&self, request_id: u64) -> bool {
        connection_state(self).request_ids.insert(request_id)
    }

    fn set_directory_grants_host(&self, supported: bool) {
        connection_state(self).directory_grants_host = supported;
    }

    fn allows_chat_project_memories(&self) -> bool {
        self.chat_project_memories && !self.workspace_sessions_only()
    }

    fn allows_product_host_capabilities(&self) -> bool {
        matches!(
            self.authority,
            ConnectionAuthority::ProductHost | ConnectionAuthority::RemoteHost
        )
    }

    fn allows_workflows(&self) -> bool {
        self.authority == ConnectionAuthority::ProductHost && !self.workspace_sessions_only()
    }

    fn allows_local_media(&self) -> bool {
        self.authority == ConnectionAuthority::ProductHost
    }

    fn allows_extension_source_configuration(&self) -> bool {
        matches!(
            self.authority,
            ConnectionAuthority::ProductHost
                | ConnectionAuthority::RemoteHost
                | ConnectionAuthority::Browser
        )
    }

    fn allows_extension_activation(&self) -> bool {
        // Both authenticated editor transports own first-use activation. This
        // does not grant the product host's unrelated privileged capabilities.
        matches!(
            self.authority,
            ConnectionAuthority::ProductHost
                | ConnectionAuthority::RemoteHost
                | ConnectionAuthority::Browser
        )
    }

    fn allows_file_unlock(&self) -> bool {
        // Authenticated Web saves may change ordinary file attributes, but cannot elevate.
        matches!(
            self.authority,
            ConnectionAuthority::ProductHost
                | ConnectionAuthority::RemoteHost
                | ConnectionAuthority::Browser
        )
    }

    fn allows_team_capabilities(&self) -> bool {
        matches!(
            self.authority,
            ConnectionAuthority::ProductHost
                | ConnectionAuthority::RemoteHost
                | ConnectionAuthority::Browser
        )
    }

    pub(super) fn supports_directory_grants_host(&self) -> bool {
        connection_state(self).directory_grants_host
    }

    /// Enforces the connection authority negotiated by initialize, shared by grant RPC owners.
    fn require_directory_grants_host(&self) -> Result<(), RpcError> {
        if self.supports_directory_grants_host() {
            Ok(())
        } else {
            Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ))
        }
    }

    fn extension_packages_leases(&self) -> Vec<String> {
        connection_state(self)
            .extension_packages_leases
            .iter()
            .cloned()
            .collect()
    }

    pub(super) fn add_extension_packages_lease(&self, lease_id: String) {
        connection_state(self)
            .extension_packages_leases
            .insert(lease_id);
    }

    pub(super) fn remove_extension_packages_lease(&self, lease_id: &str) {
        connection_state(self)
            .extension_packages_leases
            .remove(lease_id);
    }

    pub(super) fn owns_extension_packages_lease(&self, lease_id: &str) -> bool {
        connection_state(self)
            .extension_packages_leases
            .contains(lease_id)
    }
}

fn connection_state(
    connection: &ConnectionState,
) -> std::sync::MutexGuard<'_, ConnectionMutableState> {
    connection
        .state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Own the cancellation entry even while the request is queued or suspended.
/// A dropped dispatch future must release it just like a completed response.
struct RequestRegistration {
    registry: RequestCancellationRegistry,
    connection_id: u64,
    request_id: u64,
}

impl Drop for RequestRegistration {
    fn drop(&mut self) {
        self.registry.finish(self.connection_id, self.request_id);
    }
}

struct RequestTiming {
    received: Instant,
    admitted: Instant,
    executing: Instant,
}

struct PreparedRequest {
    registration: RequestRegistration,
    request: JsonRpcRequest<Value>,
    cancellation: CancellationToken,
    scope: Option<request_serialization::RequestSerializationScope>,
    admitted_git_runtime: Option<Arc<git_runtime::GitRuntime>>,
    received_at: Instant,
    received_time: SystemTime,
}

enum InputEnd {
    ProcessStdio,
    Drain,
    Disconnect,
}

/// A wakeable source for outbound notifications owned by one App Server connection.
///
/// Connection hosts wait on this source independently from request dispatch, then drain the
/// pending protocol notifications. Closing the connection wakes any blocked listener.
pub struct ConnectionNotifications {
    listener: NotificationListener,
}

impl ConnectionNotifications {
    /// Waits until notifications are available or the connection closes.
    pub async fn wait(&self) -> bool {
        self.listener.wait().await
    }

    /// Drains all currently queued notifications as JSON-RPC messages.
    pub fn drain(&self) -> Vec<String> {
        self.drain_payloads()
            .into_iter()
            .map(notification_queue::NotificationPayload::into_json)
            .collect()
    }

    pub(crate) fn drain_payloads(&self) -> Vec<notification_queue::NotificationPayload> {
        self.listener.drain_payloads()
    }

    #[cfg(test)]
    pub(crate) fn drain_values(&self) -> Vec<Value> {
        self.listener.drain()
    }

    /// Closes this notification source and wakes blocked listeners.
    pub fn close(&self) {
        self.listener.close();
    }
}

impl AppServer {
    pub(crate) fn with_extension_state_store(
        mut self,
        store: Arc<ash_state::SqliteExtensionStateStore>,
    ) -> Self {
        self.extension_state = Some(store);
        self
    }

    fn task_delivery_processor(&self) -> task_delivery_processor::TaskDeliveryRequestProcessor<'_> {
        task_delivery_processor::TaskDeliveryRequestProcessor::new(
            &self.task_delivery,
            &self.updates,
        )
    }

    pub(crate) fn with_history_store(
        mut self,
        store: std::sync::Arc<ash_state::SqliteThreadStore>,
    ) -> Self {
        self.history_store = Some(store);
        self
    }
    fn session_github_processor(&self) -> github_processor::GitHubSessionRequestProcessor<'_> {
        github_processor::GitHubSessionRequestProcessor::new(
            self.symphony.as_deref(),
            &self.threads,
            &self.history_store,
            &self.updates,
        )
    }

    fn browser_processor(&self) -> browser_processor::BrowserRequestProcessor<'_> {
        browser_processor::BrowserRequestProcessor::new(
            &self.browser_host,
            &self.network_policy,
            &self.local_environment_host,
            &self.request_cancellations,
            &self.request_scheduler,
        )
    }
    fn session_runtime_processor(
        &self,
    ) -> session_runtime_processor::SessionRuntimeRequestProcessor<'_> {
        session_runtime_processor::SessionRuntimeRequestProcessor::new(
            &self.request_cancellations,
            &self.request_scheduler,
        )
    }
    fn models_processor(&self) -> models_processor::ModelRequestProcessor<'_> {
        models_processor::ModelRequestProcessor::new(&self.model_catalog, &self.secret_processor)
    }
    fn resources_processor(&self) -> resources_processor::ResourceRequestProcessor<'_> {
        resources_processor::ResourceRequestProcessor::new(&self.resources)
    }

    fn agent_processor(&self) -> operations::AgentRequestProcessor<'_, Self> {
        operations::AgentRequestProcessor::new(
            self,
            &self.config,
            &self.environment_config,
            &self.environment_runtime,
            &self.environment_runtime_gate,
            &self.git_turn_changes,
            &self.home,
            &self.model_catalog,
            &self.model_instructions,
            &self.updates,
        )
    }
    fn app_tools_processor(&self) -> app_tools_operations::AppToolsRequestProcessor<'_, Self> {
        app_tools_operations::AppToolsRequestProcessor::new(
            self,
            &self.projects,
            &self.automation_processor,
            &self.client_host,
            &self.environment_runtime,
        )
    }
    fn queue_processor(&self) -> queue_operations::QueueRequestProcessor<'_, Self> {
        queue_operations::QueueRequestProcessor::new(
            self,
            &self.agent_extensions,
            &self.analytics,
            &self.config,
            &self.queue,
            &self.queue_directory,
            &self.updates,
        )
    }

    fn approval_environment_processor(
        &self,
    ) -> approval_environment_operations::ApprovalEnvironmentRequestProcessor<'_> {
        approval_environment_operations::ApprovalEnvironmentRequestProcessor::new(
            &self.approval_environment,
            &self.environment_runtime,
            &self.model,
            &self.request_cancellations,
            &self.request_scheduler,
            &self.threads,
        )
    }
    fn attachment_processor(&self) -> attachment_operations::AttachmentRequestProcessor<'_, Self> {
        attachment_operations::AttachmentRequestProcessor::new(
            self,
            &self.attachment_uploads,
            &self.resources,
            &self.threads,
        )
    }
    fn config_processor(&self) -> config_operations::ConfigRequestProcessor<'_, Self> {
        config_operations::ConfigRequestProcessor::new(
            self,
            &self.config,
            &self.provider_credentials,
            &self.provider_runtime,
            &self.semantic_model_provider,
            &self.trace_recorder,
        )
    }
    fn debug_processor(&self) -> debug_operations::DebugRequestProcessor<'_, Self> {
        debug_operations::DebugRequestProcessor::new(self)
    }
    fn environment_processor(
        &self,
    ) -> environment_operations::EnvironmentRequestProcessor<'_, Self> {
        environment_operations::EnvironmentRequestProcessor::new(self, self.config.as_deref())
    }
    fn extension_config_processor(
        &self,
    ) -> extension_config_operations::ExtensionConfigRequestProcessor<'_, Self> {
        extension_config_operations::ExtensionConfigRequestProcessor::new(self, &self.config)
    }
    fn extension_host_processor(
        &self,
    ) -> extension_host_operations::ExtensionHostRequestProcessor<'_, Self> {
        extension_host_operations::ExtensionHostRequestProcessor::new(self, &self.extension_hosts)
    }
    fn fs_processor(&self) -> fs_operations::FileSystemRequestProcessor<'_, Self> {
        fs_operations::FileSystemRequestProcessor::new(
            self,
            &self.request_cancellations,
            &self.request_scheduler,
            &self.resources,
        )
    }
    fn git_runtime_for_connection(
        &self,
        connection: &ConnectionState,
        repository_id: Option<&str>,
    ) -> Result<Arc<git_runtime::GitRuntime>, RpcError> {
        match connection.session_git_runtime(repository_id)? {
            Some(runtime) => Ok(runtime),
            None => self.git_runtime_service(),
        }
    }
    fn git_processor<'a>(
        &'a self,
        connection: &'a ConnectionState,
        admitted_git_runtime: Option<&'a Arc<git_runtime::GitRuntime>>,
        repository_id: Option<&'a str>,
    ) -> git_operations::GitRequestProcessor<'a, Self> {
        git_operations::GitRequestProcessor::new(
            self,
            connection,
            admitted_git_runtime,
            repository_id,
            &self.updates,
            &self.environment_runtime,
            &self.environment_runtime_gate,
            &self.config,
            &self.dir_services,
            &self.git_attribution_policy,
            &self.git_turn_changes,
            &self.request_cancellations,
            &self.request_scheduler,
        )
    }
    fn ide_processor(&self) -> ide_operations::IdeRequestProcessor<'_, Self> {
        ide_operations::IdeRequestProcessor::new(
            self,
            &self.client_host,
            &self.ide_registry,
            &self.updates,
            &self.environment_runtime_gate,
            &self.queue,
        )
    }
    fn instruction_import_processor(
        &self,
    ) -> instruction_import::InstructionImportRequestProcessor<'_, Self> {
        instruction_import::InstructionImportRequestProcessor::new(self, &self.home)
    }
    fn language_processor(
        &self,
        connection_id: u64,
    ) -> language_operations::LanguageRequestProcessor<'_, Self> {
        language_operations::LanguageRequestProcessor::new(
            self,
            connection_id,
            &self.config,
            &self.language,
            &self.extensions,
            &self.editor_extension_policy,
            &self.request_cancellations,
            &self.request_scheduler,
        )
    }
    fn language_document_processor(
        &self,
        connection_id: u64,
    ) -> language_document_features::LanguageDocumentRequestProcessor<'_, Self> {
        language_document_features::LanguageDocumentRequestProcessor::new(self, connection_id)
    }
    fn mcp_processor(&self) -> mcp_operations::McpRequestProcessor<'_, Self> {
        mcp_operations::McpRequestProcessor::new(
            self,
            &self._tool_config_watcher,
            &self.config,
            &self.local_environment_host,
            &self.mcp_oauth,
            &self.mcp_runtime,
            &self.request_cancellations,
            &self.request_scheduler,
            &self.resources,
        )
    }
    fn memories_processor(&self) -> memories_operations::MemoriesRequestProcessor<'_, Self> {
        memories_operations::MemoriesRequestProcessor::new(
            self,
            &self.analytics,
            &self.memories,
            &self.projects,
            &self.teams,
            &self.updates,
        )
    }
    fn network_processor(&self) -> network_operations::NetworkRequestProcessor<'_, Self> {
        network_operations::NetworkRequestProcessor::new(
            self,
            &self.config,
            &self.network_diagnostics,
            &self.provider_runtime,
        )
    }
    fn search_processor(&self) -> search_operations::SearchRequestProcessor<'_, Self> {
        search_operations::SearchRequestProcessor::new(
            self,
            &self.environment_runtime,
            &self.request_cancellations,
            &self.request_scheduler,
        )
    }
    fn session_processor(&self) -> session_operations::SessionRequestProcessor<'_, Self> {
        session_operations::SessionRequestProcessor::new(
            self,
            &self.agent_extensions,
            &self.dir_services,
            &self.environment_runtime,
            self.home.as_deref(),
            &self.git_turn_changes,
            &self.message_board,
            &self.notes,
            &self.queue,
            &self.trace_recorder,
            &self.updates,
            &self.workflows,
        )
    }
    fn symphony_processor(&self) -> symphony_operations::SymphonyRequestProcessor<'_, Self> {
        symphony_operations::SymphonyRequestProcessor::new(
            self,
            &self.symphony,
            self.symphony_project_processor(),
            &self.updates,
        )
    }
    fn symphony_tracker_processor(
        &self,
    ) -> symphony_tracker::SymphonyTrackerRequestProcessor<'_, Self> {
        symphony_tracker::SymphonyTrackerRequestProcessor::new(self)
    }
    fn terminal_processor(&self) -> terminal_operations::TerminalRequestProcessor<'_, Self> {
        terminal_operations::TerminalRequestProcessor::new(self)
    }
    fn team_processor(&self) -> team_operations::TeamRequestProcessor<'_, Self> {
        team_operations::TeamRequestProcessor::new(
            self,
            &self.dir_services,
            &self.teams,
            &self.updates,
        )
    }

    fn account_processor(&self) -> account_operations::AccountRequestProcessor<'_> {
        account_operations::AccountRequestProcessor::new(
            &self.chatgpt,
            &self.glm_accounts,
            &self.kimi,
            &self.login,
            &self.supergrok,
            &self.updates,
        )
    }

    async fn secret_storage_recovery_response(
        &self,
        state: ash_app_server_protocol::protocol::secrets::SecretStorageStatusResult,
    ) -> Result<Value, RpcError> {
        if state.status
            == ash_app_server_protocol::protocol::secrets::SecretStorageStatus::Available
            && let Some(login) = &self.login
            && let Err(error) = login.refresh().await
        {
            // The storage action succeeded independently of optional account providers.
            // A successful projection refresh publishes account/updated through its owner.
            log::warn!(
                "Could not refresh accounts after credential storage recovery: {:?}",
                error.kind()
            );
        }
        result(&state)
    }

    fn call_processor(&self) -> call_operations::CallRequestProcessor<'_> {
        call_operations::CallRequestProcessor::new(
            &self.calls,
            &self.dictation,
            &self.home,
            &self.microphone_gate,
        )
    }

    fn diagnostics_processor(&self) -> diagnostics_operations::DiagnosticsRequestProcessor<'_> {
        diagnostics_operations::DiagnosticsRequestProcessor::new(
            &self.analytics,
            &self.config,
            &self.diagnostics,
            &self.build_info,
            &self.feedback,
            &self.telemetry,
            &self.home,
            &self.resources,
        )
    }

    fn dictation_processor(&self) -> dictation_operations::DictationRequestProcessor<'_> {
        dictation_operations::DictationRequestProcessor::new(
            &self.calls,
            &self.network_policy,
            &self.config,
            &self.dictation,
            &self.dictation_models,
            &self.home,
            &self.microphone_gate,
            &self.provider_runtime,
            &self.updates,
        )
    }

    fn extension_processor(&self) -> extension_operations::ExtensionRequestProcessor<'_> {
        extension_operations::ExtensionRequestProcessor::new(&self.extensions, &self.resources)
    }

    fn extension_packages_processor(
        &self,
    ) -> extension_packages_operations::ExtensionPackagesRequestProcessor<'_> {
        extension_packages_operations::ExtensionPackagesRequestProcessor::new(
            self.local_tool_runtime(),
            &self.apps,
            &self.built_in_extension_runtimes,
            &self.editor_extension_policy,
            &self.extension_hosts,
            &self.extension_packages_language_runtime,
            &self.extensions,
            &self.language,
            &self.plugin_package_service,
            &self.plugins_manager,
            &self.skills,
            &self.updates,
        )
    }

    fn git_turn_changes_processor(
        &self,
    ) -> git_turn_changes_operations::GitTurnChangesRequestProcessor<'_> {
        git_turn_changes_operations::GitTurnChangesRequestProcessor::new(
            &self.git_turn_changes,
            &self.threads,
        )
    }

    fn instruction_processor(&self) -> instruction_operations::InstructionRequestProcessor<'_> {
        instruction_operations::InstructionRequestProcessor::new(
            &self.environment_runtime,
            &self.home,
        )
    }

    fn issue_reporter_processor(
        &self,
    ) -> issue_reporter_operations::IssueReporterRequestProcessor<'_> {
        issue_reporter_operations::IssueReporterRequestProcessor::new(
            &self.github_processor,
            &self.issue_reporter,
            &self.request_cancellations,
            &self.request_scheduler,
        )
    }

    fn plugin_processor(&self) -> plugin_operations::PluginRequestProcessor<'_> {
        plugin_operations::PluginRequestProcessor::new(&self.environment_runtime, &self.plugins)
    }

    fn workflow_processor(&self) -> workflow_operations::WorkflowRequestProcessor<'_, Self> {
        workflow_operations::WorkflowRequestProcessor {
            projects: self.projects.as_deref(),
            threads: &self.threads,
            symphony: self.symphony.as_ref(),
            sessions: self.session_processor(),
            updates: &self.updates,
        }
    }

    fn project_processor(&self) -> project_operations::ProjectRequestProcessor<'_> {
        project_operations::ProjectRequestProcessor::new(
            &self.environment_runtime,
            &self.projects,
            &self.teams,
            &self.threads,
            &self.updates,
        )
    }

    fn symphony_project_processor(&self) -> symphony_projects::SymphonyProjectProcessor<'_> {
        symphony_projects::SymphonyProjectProcessor {
            store: self.symphony.as_deref(),
            catalog: self
                .projects
                .clone()
                .map(ash_symphony::project_catalog::Catalog),
            teams: self.teams.as_deref(),
            updates: &self.updates,
        }
    }

    fn provider_processor(&self) -> provider_operations::ProviderRequestProcessor<'_> {
        provider_operations::ProviderRequestProcessor::new(
            &self.config,
            &self.login,
            &self.provider_credentials,
            &self.provider_runtime,
            &self.updates,
        )
    }

    fn skill_processor(&self) -> skill_operations::SkillRequestProcessor<'_> {
        skill_operations::SkillRequestProcessor::new(&self.config, &self.resources, &self.skills)
    }

    fn testing_processor(&self) -> testing_operations::TestingRequestProcessor<'_> {
        testing_operations::TestingRequestProcessor::new(&self.environment_runtime, &self.testing)
    }

    fn voice_source(&self) -> voice_operations::VoiceSource {
        voice_operations::VoiceSource::new(
            self.threads.clone(),
            self.client_host.clone(),
            self.environment_runtime.clone(),
            self.updates.clone(),
            self.queue.clone(),
        )
    }

    /// Resolves the source runtime at the composition boundary; speech receives only its domain handles.
    pub(crate) fn bind_voice_source<F, Fut>(&self, lookup: F)
    where
        F: Fn(ash_protocol::SessionId, CancellationToken) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Result<Option<Arc<AppServer>>, String>> + Send + 'static,
    {
        self.voice_processor()
            .bind_voice_source(move |session, cancellation| {
                let resolved = lookup(session, cancellation);
                async move {
                    resolved
                        .await
                        .map(|server| server.map(|server| server.voice_source()))
                }
            });
    }

    fn voice_processor(&self) -> voice_operations::VoiceRequestProcessor<'_> {
        voice_operations::VoiceRequestProcessor::new(
            self.voice_source(),
            &self.calls,
            &self.network_policy,
            &self.config,
            &self.dictation,
            &self.home,
            &self.microphone_gate,
            &self.provider_runtime,
            &self.request_cancellations,
            &self.request_scheduler,
            &self.voices,
        )
    }

    pub(crate) fn with_ide_registry(
        mut self,
        registry: Option<Arc<crate::ide_registry::IdeRegistry>>,
    ) -> Self {
        if let Some(registry) = registry {
            self.ide_registry = registry;
        }
        self
    }

    pub(crate) async fn with_artifact_catalog(
        mut self,
        store: Arc<ash_artifact_catalog::SqliteArtifactCatalog>,
        directory: std::path::PathBuf,
        completions: Option<Arc<ash_state::SqliteThreadStore>>,
    ) -> Result<Self, ash_artifact_catalog::ArtifactCatalogError> {
        let documents = Arc::new(ash_documents::Documents::new(
            store.clone(),
            dunce::simplified(&directory).to_owned(),
        ));
        self.artifact_catalog_processor =
            artifact_catalog_processor::ArtifactCatalogRequestProcessor::new(
                store,
                Some(documents.clone()),
            );
        self.documents_processor =
            documents_processor::DocumentPublication::new(documents, completions);
        self.documents_processor.publish_native(&self.updates).await;
        let executor = self
            .turn_executor_snapshot()
            .with_thread_updates(self.thread_update_sink());
        self.turn_backend.install_executor(executor.clone());
        self.environment_runtime_mut().turn_executor = executor;
        Ok(self)
    }

    pub(crate) fn with_backup_store(mut self, backups: Arc<ash_state::SqliteBackupStore>) -> Self {
        self.backup_processor = backup_processor::BackupRequestProcessor::new(backups);
        self
    }

    pub(crate) fn with_message_history_store(
        mut self,
        store: Arc<dyn message_history::MessageHistoryStore>,
    ) -> Self {
        self.message_history_processor =
            message_history_processor::MessageHistoryRequestProcessor::new(store);
        self
    }

    pub(crate) fn with_automation_store(
        mut self,
        store: Arc<ash_automation::AutomationStore>,
    ) -> Self {
        self.automation_processor = self.automation_processor.with_store(store);
        self
    }

    pub(crate) fn agent_extension_registry(&self) -> Arc<ExtensionRegistry> {
        self.agent_extensions.clone()
    }

    /// Returns the number of live PTYs, including terminals waiting for a reconnect lease.
    ///
    /// Long-lived process hosts use this signal to avoid stopping while a detached terminal can
    /// still be recovered. A poisoned terminal registry is conservatively treated as non-empty.
    pub fn active_terminal_count(&self) -> usize {
        self.configured_terminal_services()
            .into_iter()
            .map(|terminals| terminals.active_count())
            .sum()
    }

    /// Opens the shared services on the calling host's Tokio runtime.
    pub async fn new(
        threads: Arc<ThreadController>,
        model: Arc<dyn ModelService>,
        diff_handler: crate::DiffRequestHandler,
    ) -> std::io::Result<Self> {
        let host = crate::host_runtime::HostRuntime::current()?;
        let workflows = workflows::Store::in_memory()
            .await
            .map_err(std::io::Error::other)?;
        Ok(Self::new_with_updates(
            threads,
            model,
            Arc::default(),
            ash_http_client::OutboundNetworkPolicy::default(),
            diff_handler,
            host,
            Arc::new(workflows),
        ))
    }

    /// Stop admitting background work and wait for the directory's admitted jobs to settle.
    pub async fn shutdown(&self) {
        // Stop recomposition before retiring the services it can publish into.
        if let Some(watcher) = &self._tool_config_watcher {
            watcher.shutdown().await;
        }
        if let Some(watcher) = &self._config_watcher {
            watcher.shutdown().await;
        }
        if let Some(watcher) = &self._plugin_watcher {
            watcher.shutdown().await;
        }
        if let Some(hosts) = &self.extension_hosts {
            hosts.shutdown().await;
        }
        self.dictation_models.shutdown().await;
        self.background.shutdown().await;
    }

    pub(crate) fn executor(&self) -> &tokio::runtime::Handle {
        self.host_runtime.handle()
    }

    pub(crate) fn new_with_updates(
        threads: Arc<ThreadController>,
        model: Arc<dyn ModelService>,
        updates: Arc<UpdateBroker>,
        network_policy: ash_http_client::OutboundNetworkPolicy,
        diff_handler: crate::DiffRequestHandler,
        host_runtime: crate::host_runtime::HostRuntime,
        workflows: Arc<workflows::Store>,
    ) -> Self {
        let mut builder = ash_extension_api::ExtensionRegistryBuilder::new();
        goal::install(&mut builder, &threads);
        let agent_extensions = Arc::new(builder.build());
        threads
            .install_extensions(Arc::clone(&agent_extensions))
            .expect("a new Thread controller accepts its initial extension registry");
        let environment_runtime_gate = Arc::new(async_lock::Mutex::new(()));
        let interaction_deadline_watcher = interaction_runtime::InteractionDeadlineWatcher::start(
            host_runtime.handle(),
            threads.clone(),
            updates.clone(),
            environment_runtime_gate.clone(),
        );
        let resources = Arc::new(Mutex::new(ResourceStore::default()));
        let client_host = Arc::new(crate::client_host::ClientHost::default());
        let text_document_host = Arc::new(crate::text_document_host::TextDocumentHost::new(
            Arc::clone(&client_host),
        ));
        let app_tools_host = Arc::new(crate::app_tools_host::AppToolsHost::default());
        let app_tool_source = crate::tool_composition::ToolSource::application(
            Arc::new(app_tools::AppToolService::new(app_tools_host.clone())),
            Arc::new(app_tools::AppToolPolicy),
        )
        .expect("static application tool definitions are valid");
        let application = crate::tool_composition::compose_tool_generation(
            vec![app_tool_source.clone()],
            ash_tools::ToolRegistryGeneration::new(1),
            Default::default(),
        )
        .expect("static application tools compose")
        .expect("application tools are present");
        let directory_grants = Arc::new(crate::dir_grants::DirGrants::default());
        let turn_executor = TurnExecutor::new_with_executor(
            threads.clone(),
            model.clone(),
            application.tools,
            application.policy,
            host_runtime.handle().clone(),
        )
        .with_execution_activity(runtime_extensions::ExecutionActivity::shared())
        .with_thread_updates(Arc::new(AppServerThreadUpdates {
            client_host: Arc::clone(&client_host),
            threads: Arc::clone(&threads),
            grants: Arc::clone(&directory_grants),
            updates: updates.clone(),
            documents: Default::default(),
        }))
        .with_extensions(Arc::clone(&agent_extensions));
        let multi_agent = Arc::new(MultiAgentCoordinator::new(
            Arc::clone(&threads),
            AgentTreeLimits::default(),
        ));
        multi_agent
            .install_turn_submission(Arc::new(AppServerAgentTurnSubmission {
                clients: Arc::clone(&client_host),
                threads: Arc::clone(&threads),
                directories: None,
            }))
            .expect("new Agent coordinator accepts its product submission owner");
        let turn_backend = Arc::new(turn_backend_router::TurnBackendHandle::new(
            turn_executor.clone(),
        ));
        let mut initial_runtime = EnvironmentRuntime::empty(turn_executor);
        initial_runtime.dir_grants = directory_grants;
        let environment_runtime = Arc::new(RwLock::new(initial_runtime));
        let environment_config = Arc::new(RwLock::new(
            environment_runtime::EnvironmentRuntimeConfig::default(),
        ));
        let browser_config = Arc::downgrade(&environment_config);
        let browser_files = Arc::downgrade(&environment_runtime);
        let browser_threads = Arc::downgrade(&threads);
        let browser_host = Arc::new(BrowserHost::new(
            Arc::clone(&resources),
            Arc::clone(&client_host),
            Arc::new(move |thread, turn, paths, cancellation| {
                // Runtime tool composition owns this host; weak references avoid retaining it.
                let files = browser_files.upgrade();
                let config = browser_config.upgrade();
                let threads = browser_threads.upgrade();
                Box::pin(async move {
                    let files = files.ok_or(core_api::BrowserError::CapabilityUnavailable)?;
                    let config = config.ok_or(core_api::BrowserError::CapabilityUnavailable)?;
                    let threads = threads.ok_or(core_api::BrowserError::CapabilityUnavailable)?;
                    browser_file_access::read(
                        &files,
                        &config,
                        &threads,
                        thread,
                        turn,
                        paths,
                        cancellation,
                    )
                    .await
                })
            }),
        ));
        let browser_tool_source = crate::tool_composition::ToolSource::host(
            Arc::new(BrowserToolService::new(Arc::clone(&browser_host))),
            Arc::new(BrowserToolPolicy),
        )
        .expect("static browser tool definitions are valid");
        let diagnostics = diagnostics::Diagnostics::default();
        let telemetry = ash_otel::Telemetry::new(diagnostics.clone());
        let request_scheduler = RequestScheduler::default();
        let request_cancellations = RequestCancellationRegistry::default();
        let syntax_processor = syntax_operations::SyntaxRequestProcessor::new(
            request_scheduler.clone(),
            request_cancellations.clone(),
        );
        let mut channels = ash_collab::channel_client::ChannelAccount::default();
        channels.set_network_policy(network_policy.clone());
        let mut language = language_runtime::AppServerLanguageRuntime::new(updates.clone());
        language.set_network_policy(network_policy.clone());
        let dictation = realtime_voice::DictationManager::default();
        let dictation_models = realtime_voice::DictationModelManager::with_dictation(&dictation);
        Self {
            background: crate::host_runtime::BackgroundTasks::new(host_runtime.handle()),
            trace_recorder: Arc::new(ash_rollout_trace::TraceRecorder::default()),
            task_delivery: None,
            queue: None,
            queue_directory: None,
            diagnostics,
            build_info: build_info::BuildInfo::new(None, None),
            telemetry,
            analytics: Arc::new(analytics::Analytics::default()),
            feedback: feedback::Feedback::default(),
            threads,
            thread_worktree_binder: Arc::new(ash_core::NoThreadWorktreeBinder),
            multi_agent,
            model,
            model_catalog: unavailable_model_catalog(),
            thread_recaps: None,
            model_instructions: ash_models_manager::ModelInstructionCatalog::built_in(),
            request_scheduler,
            request_cancellations,
            browser_favicons: Arc::default(),
            session_runtimes: None,
            memory_diagnostics_processor:
                memory_diagnostics_processor::MemoryDiagnosticsRequestProcessor::new(Arc::clone(
                    &resources,
                )),
            resources,
            asset_processor: asset_operations::AssetsRequestProcessor::default(),
            pdf: ash_pdf::PdfService::installed(),
            backup_processor: backup_processor::BackupRequestProcessor::default(),
            artifact_catalog_processor:
                artifact_catalog_processor::ArtifactCatalogRequestProcessor::default(),
            documents_processor: documents_processor::DocumentPublication::default(),
            diff_processor: diff_operations::DiffRequestProcessor::new(diff_handler),
            git_previews: git_previews::GitPreviews::default(),
            memories: None,
            approval_environment: None,
            attachment_uploads: AttachmentUploads::default(),
            calls: Arc::new(call_runtime::Calls::new(
                network_policy.clone(),
                host_runtime.handle().clone(),
            )),
            network_policy,
            voices: voice_operations::Voices::default(),
            dictation,
            dictation_models,
            microphone_gate: tokio::sync::Mutex::new(()),
            channels,
            collaboration_processor: collaboration_operations::CollaborationRequestProcessor::new(
                Arc::clone(&updates),
            ),
            extensions: Mutex::new(ExtensionPackages::default()),
            config: None,
            home: None,
            terminal_host: None,
            provider_credentials: None,
            secret_processor: secret_operations::SecretRequestProcessor::default(),
            environment_config,
            connector_processor: connector_operations::ConnectorRequestProcessor::default(),
            mcp_oauth: None,
            plugins: None,
            extension_hosts: None,
            extension_state: None,
            session_environments: Arc::new(crate::session_environment::SessionEnvironments::new(
                &updates,
            )),
            extension_secrets: None,
            built_in_editor_extensions:
                extension_host_runtime::source::BuiltInEditorExtensions::Omitted,
            plugin_package_service: None,
            plugins_manager: None,
            extension_packages_editor_extension_admission: None,
            editor_extension_policy: None,
            apps: Arc::default(),
            built_in_extension_runtimes: Vec::new(),
            extension_packages_language_runtime: None,
            plugin_skill_sources: None,
            extension_packages_skill_sources: None,
            plugin_extension_sources: None,
            prepared_extension_sources: None,
            extension_packages_extension_sources: None,
            mcp_runtime: Arc::default(),
            language: Arc::new(Mutex::new(language)),
            syntax_processor,
            testing: testing::TestingService::default(),
            approval_review_model: None,
            login: None,
            github_accounts: None,
            github_credentials: None,
            github_processor: None,
            issue_reporter: None,
            chatgpt: None,
            kimi: None,
            supergrok: None,
            glm_accounts: std::collections::BTreeMap::new(),
            environment_runtime_gate,
            environment_runtime,
            web_configuration: Arc::new(RwLock::new(None)),
            turn_backend,
            local_environment_host: None,
            dynamic_tool_source: None,
            execution_tool_source: None,
            extension_tool_source: None,
            browser_host,
            ide_registry: Arc::new(crate::ide_registry::IdeRegistry::default()),
            client_host,
            text_document_host,
            browser_tool_source,
            app_tool_source,
            app_tools_host,
            environment_state: EnvironmentStateMode::Unconfigured,
            debug_workspaces: None,
            debug_sessions: Arc::default(),
            settings_search: settings_search::SettingsSearch::default(),
            provider_runtime: None,
            network_diagnostics: None,
            semantic_model_provider: None,
            slash_commands: SlashCommandCatalog::default(),
            agent_extensions,
            git_attribution_policy: None,
            notes: None,
            message_board: None,
            workflows,
            skills: None,
            _skill_watcher: None,
            _config_watcher: None,
            _subscription_observer: None,
            _plugin_watcher: None,
            _extension_packages_watcher: None,
            _language_extension_watcher: None,
            _tool_config_watcher: None,
            _interaction_deadline_watcher: interaction_deadline_watcher,
            git_turn_changes: None,
            session_directory_cleanup: None,
            dir_services: None,
            issue_processor: None,
            history_store: None,
            projects: None,
            teams: None,
            session_members: Arc::new(OnceLock::new()),
            team_memberships: Arc::new(OnceLock::new()),
            automation_processor: automation_operations::AutomationRequestProcessor::new(
                Arc::clone(&updates),
            ),
            message_history_processor:
                message_history_processor::MessageHistoryRequestProcessor::default(),
            symphony: None,
            updates,
            host_runtime,
        }
    }

    async fn with_git_turn_changes_runtime(
        mut self,
        runtime: Arc<git_turn_changes_runtime::GitTurnChangesRuntime>,
    ) -> Result<Self, String> {
        self.thread_worktree_binder = runtime.clone();
        if let Err(error) = self
            .threads
            .collect_message_checkpoints(runtime.as_ref())
            .await
        {
            log::warn!("message checkpoint cleanup remains pending: {error}");
        }
        let callbacks = Arc::new(git_turn_changes_runtime::GitRuntimeHandle(Arc::downgrade(
            &runtime,
        )));
        self.multi_agent
            .install_thread_worktree_binder(callbacks.clone())
            .map_err(|error| error.to_string())?;
        let observer: Arc<dyn core_api::TurnExecutionObserver> = callbacks;
        let executor = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .turn_executor
            .clone()
            .with_execution_observer(observer);
        self.environment_runtime
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .turn_executor = executor;
        // Workspace rebinding replaces the authorized catalogs in environment_runtime. Keep
        // Turn dispatch live after adding this observer instead of pinning its snapshot.
        self.use_current_environment_turn_backend();
        self.multi_agent
            .install_turn_submission(Arc::new(AppServerAgentTurnSubmission {
                clients: Arc::clone(&self.client_host),
                threads: Arc::clone(&self.threads),
                directories: Some(Arc::downgrade(&runtime)),
            }))
            .map_err(|error| error.to_string())?;
        self.git_turn_changes = Some(runtime);
        Ok(self)
    }

    pub(crate) fn with_terminal_host(mut self, executable: Option<std::path::PathBuf>) -> Self {
        self.terminal_host = executable;
        self
    }

    fn create_terminal_service(
        &self,
        authorization: ash_file_access::Authorization,
    ) -> Result<exec_server::terminal::TerminalService, exec_server::terminal::TerminalError> {
        match (&self.terminal_host, &self.home) {
            (Some(executable), Some(home)) => exec_server::terminal::TerminalService::hosted(
                authorization,
                home.root(),
                executable,
            ),
            (None, _) => exec_server::terminal::TerminalService::new(authorization),
            (Some(_), None) => Err(exec_server::terminal::TerminalError::OperationFailed),
        }
    }

    pub(crate) fn with_home(mut self, home: Arc<ash_home::AshHome>) -> Self {
        self.session_environments
            .tools_home
            .set(home.root().to_owned())
            .expect("profile tools home bound twice");
        desktop_capabilities::install_native_grammar_resolver(
            home.root().to_owned(),
            self.network_policy.clone(),
        );
        self.language
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .set_home(home.root());
        let executor = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .turn_executor
            .clone()
            .with_harness_context_provider(Arc::new(home_context::HomeContext::new(Arc::clone(
                &home,
            ))));
        self.turn_backend.install_executor(executor.clone());
        self.environment_runtime
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .turn_executor = executor;
        self.home = Some(home);
        self
    }

    pub(crate) fn has_directory_host(&self) -> bool {
        self.dir_services.is_some()
    }

    pub(crate) async fn with_local_dir_services(
        self,
        profile_root: &std::path::Path,
        dir_root: &std::path::Path,
        turn_changes: &ProfileTurnChanges,
        workflows: Arc<workflows::Store>,
        issue_cache: Option<Arc<ash_state::SqliteIssueCache>>,
    ) -> Result<Self, String> {
        let config = self
            .config
            .as_ref()
            .cloned()
            .ok_or_else(|| "local directory services require the ConfigStore".to_string())?;
        let file_access = Arc::clone(
            &self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .dir_grants,
        );
        let hooks = self
            .local_hook_runtime()
            .ok_or_else(|| "local directory services require the Hook runtime".to_string())?;
        let dirs = thread_dirs::ThreadDirs::open(
            self.executor().clone(),
            profile_root,
            dir_root,
            &config,
            file_access,
            hooks,
            Arc::downgrade(&self.environment_runtime),
            Arc::downgrade(&self.language),
            &self.threads,
        )
        .await?;
        let runtime = git_turn_changes_runtime::GitTurnChangesRuntime::open(
            turn_changes,
            self.background.handle().clone(),
            config,
            Arc::clone(&self.threads),
            Arc::clone(&self.model),
            Arc::clone(&dirs),
            Arc::clone(&self.updates),
            workflows,
        )
        .await?;
        let mut server = self.with_git_turn_changes_runtime(runtime).await?;
        server.dir_services = Some(dirs);
        server.issue_processor = Some(Arc::new(issue_operations::IssueRequestProcessor::open(
            dir_root,
            issue_cache,
        )?));
        Ok(server)
    }

    pub(crate) fn with_debug_workspace_store(
        mut self,
        store: Arc<ash_debug_manager::DebugWorkspaceStore>,
    ) -> Self {
        self.debug_workspaces = Some(store);
        self
    }

    #[cfg(test)]
    pub(crate) async fn with_local_projects(
        self,
        database_path: &std::path::Path,
    ) -> Result<Self, String> {
        let store: Arc<dyn ash_projects::ProjectStore> = Arc::new(
            ash_projects::SqliteProjectStore::open(database_path)
                .await
                .map_err(|error| error.to_string())?
                .with_delete_hook(ash_symphony::retire_shared_project),
        );
        self.with_projects(Arc::new(ash_projects::ProjectCoordinator::new(store)))
    }

    pub(crate) fn with_projects(
        mut self,
        projects: Arc<ash_projects::ProjectCoordinator>,
    ) -> Result<Self, String> {
        self.projects = Some(projects);
        self.bind_session_members()?;
        self.with_context_extensions()
    }

    #[cfg(test)]
    pub(crate) async fn with_local_teams(
        self,
        database_path: &std::path::Path,
    ) -> Result<Self, String> {
        let store: Arc<dyn ash_teams::TeamStore> = Arc::new(
            ash_state::SqliteTeamStore::open(database_path)
                .await
                .map_err(|error| error.to_string())?,
        );
        self.with_teams(Arc::new(ash_teams::TeamCoordinator::new(store)))
    }

    pub(crate) fn with_teams(
        mut self,
        teams: Arc<ash_teams::TeamCoordinator>,
    ) -> Result<Self, String> {
        self.team_memberships
            .set(teams.clone())
            .map_err(|_| "Team coordinator is already initialized".to_string())?;
        self.teams = Some(teams);
        self.bind_session_members()?;
        Ok(self)
    }

    #[cfg(test)]
    pub(crate) async fn with_local_assets(
        self,
        database_path: &std::path::Path,
    ) -> Result<Self, String> {
        let store = Arc::new(
            ash_state::SqliteAssetStore::open(database_path)
                .await
                .map_err(|error| error.to_string())?,
        );
        Ok(self.with_asset_store(store))
    }

    pub(crate) fn with_asset_store(mut self, store: Arc<ash_state::SqliteAssetStore>) -> Self {
        self.asset_processor =
            asset_operations::AssetsRequestProcessor::new(Arc::new(assets::Assets::new(store)));
        self
    }

    #[cfg(test)]
    pub(crate) async fn with_local_memories(
        self,
        database_path: &std::path::Path,
    ) -> Result<Self, String> {
        let store = ash_state::SqliteMemoryStore::open(database_path)
            .await
            .map_err(|error| error.to_string())?;
        self.with_memories(Some(Arc::new(memories::Memories::new(Arc::new(store)))))
    }

    pub(crate) fn with_memories(
        mut self,
        memories: Option<Arc<memories::Memories>>,
    ) -> Result<Self, String> {
        self.memories = memories;
        self.with_context_extensions()
    }

    /// Publishes a configured backend and binds application tools without retaining a strong cycle.
    pub fn into_shared(self) -> Arc<Self> {
        let server = Arc::new(self);
        server.app_tools_host.bind(&server);
        server
    }

    pub fn connection(&self) -> ConnectionState {
        self.open_connection(ConnectionAuthority::Client)
    }

    /// Creates a connection whose host-only capabilities may be enabled during initialization.
    ///
    /// Only a product composition root may hand this connection to a client. Wire clients cannot
    /// promote a regular connection by declaring a capability in their initialize payload.
    pub fn product_host_connection(&self) -> ConnectionState {
        self.open_connection(ConnectionAuthority::ProductHost)
    }

    pub(crate) fn agents_gateway_connection(&self) -> ConnectionState {
        self.open_connection_for_surface(ConnectionAuthority::ProductHost, true)
    }

    fn browser_connection(&self) -> ConnectionState {
        self.open_connection(ConnectionAuthority::Browser)
    }

    fn open_connection(&self, authority: ConnectionAuthority) -> ConnectionState {
        self.open_connection_for_surface(authority, false)
    }

    fn open_connection_for_surface(
        &self,
        authority: ConnectionAuthority,
        chat_project_memories: bool,
    ) -> ConnectionState {
        let connection = ConnectionState {
            outbound_notifications: NotificationQueue::before_initialize(),
            connection_id: self.updates.allocate_connection_id(),
            authority,
            chat_project_memories,
            ..ConnectionState::default()
        };
        self.updates.register(
            connection.connection_id,
            matches!(
                authority,
                ConnectionAuthority::ProductHost | ConnectionAuthority::RemoteHost
            ),
            &connection.outbound_notifications,
        );
        if chat_project_memories {
            self.updates
                .enable_chat_memory_notifications(connection.connection_id);
        }
        connection
    }

    /// Installs immutable language-server providers prepared by the product composition root.
    pub fn with_language_server_providers(
        self,
        providers: ash_lsp_server_provider::LspServerProviders,
    ) -> Self {
        self.language
            .lock()
            .expect("new App Server language runtime mutex is not poisoned")
            .set_server_providers(providers);
        self
    }

    pub(crate) fn with_extension_packages_language_runtime(
        mut self,
        mut runtime: extension_packages_language_runtime::ExtensionsLanguageRuntime,
    ) -> Result<Self, String> {
        if let Some(policy) = &self.editor_extension_policy {
            runtime.set_editor_extension_policy(Arc::clone(policy));
        }
        // Subscribe before the first snapshot so changes during discovery are delivered
        // after the initial providers have been installed.
        let changes = extension_packages_runtime::LanguageExtensionChanges::subscribe(
            self.editor_extension_policy.as_deref(),
            &runtime,
        );
        let providers = runtime.providers()?;
        self.language
            .lock()
            .map_err(|_| "new App Server language runtime mutex is poisoned".to_string())?
            .set_server_providers(providers);
        self._language_extension_watcher =
            changes.and_then(|changes| changes.start(runtime.clone(), Arc::clone(&self.language)));
        self.extension_packages_language_runtime = Some(runtime);
        Ok(self)
    }

    /// Installs a Plugin package service when no local Plugins Manager is available.
    pub fn with_plugin_package_service(
        mut self,
        service: Arc<dyn ash_core_plugins::ExtensionPackageService>,
    ) -> Self {
        self._extension_packages_watcher = None;
        self.plugins_manager = None;
        self.plugin_package_service = Some(service);
        self
    }

    /// Installs the local Plugins Manager and its trusted capability sources.
    pub fn with_plugins_manager(
        self,
        manager: Arc<ash_core_plugins::ExtensionPackageManager>,
    ) -> Self {
        let watcher = extension_packages_runtime::ExtensionsChangeWatcher::start(
            &manager,
            Arc::clone(&self.updates),
        );
        self.bind_plugins_manager(manager, watcher)
    }

    pub(crate) fn with_profile_plugins_manager(
        self,
        manager: Arc<ash_core_plugins::ExtensionPackageManager>,
    ) -> Self {
        self.bind_plugins_manager(manager, None)
    }

    fn bind_plugins_manager(
        mut self,
        manager: Arc<ash_core_plugins::ExtensionPackageManager>,
        watcher: Option<extension_packages_runtime::ExtensionsChangeWatcher>,
    ) -> Self {
        self._extension_packages_watcher = watcher;
        let source: Arc<dyn ash_skills_extension::DynamicSkillSourceProvider> = Arc::new(
            extension_packages_skill_sources::ExtensionsSkillSourceProvider::new(
                Arc::clone(&manager),
                self.editor_extension_policy.clone(),
            ),
        );
        self.extension_packages_skill_sources = Some(source);
        let extension_source: Arc<dyn ash_external_ext::packages::DynamicExtensionSourceProvider> =
            Arc::new(
                extension_packages_extension_sources::ExtensionsExtensionSourceProvider::new(
                    Arc::clone(&manager),
                    self.editor_extension_policy.clone(),
                ),
            );
        self.extension_packages_extension_sources = Some(extension_source);
        self.plugin_package_service = Some(manager.clone());
        self.plugins_manager = Some(manager);
        self.rebind_dynamic_skill_sources();
        self.rebind_dynamic_extension_sources();
        self
    }

    /// Opens a wakeable outbound-notification source for `connection`.
    pub fn connection_notifications(
        &self,
        connection: &ConnectionState,
    ) -> ConnectionNotifications {
        ConnectionNotifications {
            listener: connection.outbound_notifications.listener(),
        }
    }

    pub(crate) fn cancel_connection_requests(&self, connection: &ConnectionState) {
        let id = connection.connection_id;
        connection.tcp_streams.close_all();
        connection.sandbox_relays.close_all();
        self.request_cancellations.cancel_connection(id);
        self.mcp_processor().cancel_connection_logins(id);
        self.request_scheduler.cancel_connection(id);
        // Pending host calls must be woken before joining their request workers.
        self.ide_processor().disconnect(id);
        self.browser_processor().disconnect(id);
    }

    /// Releases connection-scoped subscriptions and runtime resources.
    pub async fn close_connection(&self, connection: ConnectionState) {
        let Some(watches) = connection.mark_closed() else {
            return;
        };
        let id = connection.connection_id;
        self.request_scheduler.cancel_connection(id);
        self.request_cancellations.cancel_connection(id);
        self.terminal_processor().release_command_terminals(id);
        connection.wire_log.lock().unwrap().close();
        connection.tcp_streams.close_all();
        connection.sandbox_relays.close_all();
        self.mcp_processor().cancel_connection_logins(id);
        self.account_processor().cancel_connection_logins(id).await;
        self.memory_diagnostics_processor.connection_closed(id);
        self.feedback.close(id);
        self.voices.close(id);
        self.calls.close(id).await;
        self.dictation.close(id).await;
        watches.shutdown().await;
        self.syntax_processor.connection_closed(id);
        self.language_processor(id).connection_closed();
        self.git_processor(&connection, None, None)
            .connection_closed()
            .await;
        self.extension_packages_processor()
            .connection_closed(&connection);
        self.ide_processor().disconnect(id);
        self.browser_processor().connection_closed(id);
        let lost_dynamic_tools = self.updates.unregister(id);
        if !lost_dynamic_tools.is_empty() {
            self.cancel_lost_dynamic_tool_owners(lost_dynamic_tools)
                .await;
        }
        connection.outbound_notifications.close();
        self.resources_processor().connection_closed(id);
        self.attachment_processor().connection_closed(id);
        self.terminal_processor().connection_closed(id);
        self.asset_processor.connection_closed(id);
        self.pdf.close_owner(id);
        self.testing.close_owner(id);
        self.debug_processor().connection_closed(id);
        self.extension_host_processor()
            .connection_closed(&connection)
            .await;
        self.request_scheduler.finish_connection(id);
    }

    fn synchronize_browser_tool_availability(&self) -> Result<(), String> {
        self.browser_processor().synchronize_tool_availability()
    }

    async fn cancel_lost_dynamic_tool_owners(
        &self,
        requests: Vec<ash_protocol::AgentRequestEnvelope>,
    ) {
        for request in requests {
            let _mutation = self.environment_runtime_gate.lock().await;
            if let Err(error) = self
                .agent_runtime()
                .cancel_interaction(
                    &request.thread_id,
                    &request.turn_id,
                    &request.interaction.request_id,
                    InteractionCancelReason::OwnerDisconnected,
                )
                .await
            {
                log::warn!("Agent interaction cancellation failed: {error}");
            }
        }
    }

    pub(crate) fn with_build_info(mut self, build_info: build_info::BuildInfo) -> Self {
        self.build_info = build_info;
        self
    }

    pub(crate) fn with_telemetry(
        mut self,
        diagnostics: diagnostics::Diagnostics,
        telemetry: ash_otel::Telemetry,
        analytics: Arc<analytics::Analytics>,
    ) -> Self {
        let metrics = diagnostics.metrics();
        let profiles = metrics.clone();
        self.threads.bind_turn_milestones(
            MilestoneWatches::new(move |event| match event.source {
                MilestoneSource::AssistantText { .. } => {
                    metrics.turn_first_assistant_text(event.snapshot.durations)
                }
                MilestoneSource::DirectToolStart { .. } => {
                    metrics.turn_first_direct_tool_start(event.snapshot.durations)
                }
            })
            .with_assistant_text(|candidate| !candidate.text.trim().is_empty())
            .with_direct_tool_start(|_, _| true),
            move |profile| {
                let kind = match profile.kind {
                    ash_protocol::TurnKind::Coding => "coding",
                    ash_protocol::TurnKind::Review => "review",
                    ash_protocol::TurnKind::Shell => "shell",
                    ash_protocol::TurnKind::Tool => "tool",
                    ash_protocol::TurnKind::Advisor => "advisor",
                    ash_protocol::TurnKind::ContextCompaction => "context_compaction",
                };
                let path = profile.snapshot.map(|snapshot| snapshot.durations);
                let outcome = match profile.terminal_state {
                    TurnExecutionTerminalState::Completed => diagnostics::MetricOutcome::Succeeded,
                    TurnExecutionTerminalState::Failed => diagnostics::MetricOutcome::Failed,
                    TurnExecutionTerminalState::Interrupted => {
                        diagnostics::MetricOutcome::Cancelled
                    }
                };
                profiles.turn_profile(kind, outcome, path);
            },
        );
        let metrics = diagnostics.metrics();
        self.threads.bind_goal_creation_observer(move |effort| {
            metrics.goal_created(effort.map_or("unknown", ash_protocol::ReasoningEffort::as_str));
        });
        self.diagnostics = diagnostics;
        self.telemetry = telemetry;
        self.analytics = analytics;
        self
    }

    fn update_extension_config_watcher(&mut self) {
        if let Some(watcher) = &self._config_watcher {
            watcher.replace_extensions(self.agent_extensions.clone());
        }
    }

    pub fn with_config_store(self, config: Arc<ConfigStore>) -> Self {
        let notifications =
            config_runtime::ConfigNotifications::Standalone(Arc::clone(&self.updates));
        self.install_config_store(config, notifications)
    }

    pub(crate) fn with_profile_config_store(
        self,
        config: Arc<ConfigStore>,
        subscription: Arc<config_runtime::ConfigSubscription>,
    ) -> Self {
        self.install_config_store(
            config,
            config_runtime::ConfigNotifications::Profile {
                _subscription: subscription,
            },
        )
    }

    fn install_config_store(
        mut self,
        config: Arc<ConfigStore>,
        notifications: config_runtime::ConfigNotifications,
    ) -> Self {
        let mut builder =
            ash_extension_api::ExtensionRegistryBuilder::from_registry(&self.agent_extensions);
        builder.lifecycle_observer(
            "analytics",
            Arc::new(runtime_extensions::UsageObserver {
                analytics: self.analytics.clone(),
                config: config.clone(),
            }),
        );
        self.agent_extensions = Arc::new(builder.build());
        self.threads
            .install_extensions(self.agent_extensions.clone())
            .expect("new extension registry");
        self.agent_extensions.config_changed(0);
        self._config_watcher = Some(config_runtime::ConfigWatcher::start(
            &config,
            notifications,
            Arc::clone(&self.agent_extensions),
            self.local_hook_runtime(),
        ));
        self._config_watcher
            .as_ref()
            .expect("config watcher exists")
            .bind_language(Arc::clone(&config), &self.language);
        self.config = Some(config);
        self.bind_thread_recaps();
        if let Some(login) = &self.login {
            login
                .install_events(Arc::new(account_operations::AppServerLoginEvents::new(
                    Arc::clone(&self.updates),
                )))
                .expect("login event sink updated during composition");
        }
        self.with_context_extensions()
            .expect("configured memory extension")
    }

    /// Installs the redacted interactive-account control plane.
    pub fn with_login_service(mut self, login: Arc<ash_login::LoginService>) -> Self {
        login
            .install_events(Arc::new(account_operations::AppServerLoginEvents::new(
                Arc::clone(&self.updates),
            )))
            .expect("a newly composed login service accepts its App Server event sink");
        self.login = Some(login);
        self
    }

    pub fn with_github_accounts(mut self, accounts: Arc<dyn github::GitHubAccountManager>) -> Self {
        self.github_accounts = Some(accounts);
        self
    }

    /// Installs GitHub credentials independently of the optional API capability.
    pub fn with_github_credentials(
        mut self,
        credentials: Arc<dyn github::GitHubCredentialProvider>,
    ) -> Self {
        self.github_credentials = Some(credentials);
        if let Some(runtime) = &self.extension_hosts {
            self.bind_extension_credentials(runtime);
        }
        self
    }

    pub fn with_github_provider(
        self,
        credentials: Arc<dyn github::GitHubCredentialProvider>,
        provider: Arc<dyn github::GitHubProvider>,
    ) -> Result<Self, String> {
        let mut server = self.with_github_credentials(credentials.clone());
        let processor = Arc::new(github_processor::GitHubRequestProcessor::new(
            credentials,
            provider,
        ));
        server.github_processor = Some(processor.clone());
        // Product startup installs GitHub in with_agent_capabilities. Only a live
        // directory needs a refresh here. Standalone hosts own their tool service.
        if server.local_environment_host.is_none() {
            return Ok(server);
        }
        let mut builder =
            ash_extension_api::ExtensionRegistryBuilder::from_registry(&server.agent_extensions);
        processor.install_agent_tools(&mut builder);
        server.with_agent_extensions(builder)
    }

    fn bind_extension_credentials(&self, runtime: &extension_host_runtime::ExtensionHostRuntime) {
        let Some(credentials) = self.github_credentials.clone() else {
            return;
        };
        runtime.register_credentials(
            "github".into(),
            Arc::new(move |host, account, cancellation| {
                let credentials = credentials.clone();
                Box::pin(async move {
                    let denied = || external_ext_protocol::HostFailure {
                        code: external_ext_protocol::HostErrorCode::PermissionDenied,
                        message: "GitHub credential is unavailable for this host".into(),
                    };
                    cancellation.check().map_err(|_| denied())?;
                    let grant = if let Some(account) = account {
                        credentials.authorization_for(account).await
                    } else {
                        credentials.authorization().await
                    }
                    .map_err(|_| denied())?;
                    if grant.host != host {
                        return Err(denied());
                    }
                    let password = credentials.token(&grant).await.map_err(|_| denied())?;
                    cancellation.check().map_err(|_| denied())?;
                    Ok(
                        external_ext_protocol::services::CoreServiceResponse::Credential {
                            username: "x-access-token".into(),
                            password: password.expose().to_vec(),
                        },
                    )
                })
            }),
        );
    }
    fn github_processor(&self) -> Result<&Arc<github_processor::GitHubRequestProcessor>, RpcError> {
        self.github_processor
            .as_ref()
            .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::AccountUnavailable))
    }

    async fn github_client(
        &self,
        cancellation: &CancellationToken,
    ) -> Result<github::GitHub, RpcError> {
        self.github_processor()?.client(cancellation).await
    }

    pub fn with_issue_reporter(mut self, reporter: github::GitHubIssueReporter) -> Self {
        self.issue_reporter = Some(reporter);
        self
    }

    pub(crate) fn start_subscription_observer(mut self, subscriptions: Vec<&'static str>) -> Self {
        let login = self
            .login
            .as_ref()
            .expect("subscription observation requires a login service");
        self._subscription_observer = Some(subscription_adapter::start(
            self.executor(),
            Arc::clone(login),
            subscriptions,
            Arc::clone(&self.model_catalog),
            Arc::clone(&self.updates),
        ));
        self
    }

    pub fn with_supergrok_account(mut self, account: Arc<supergrok::SuperGrokOAuth>) -> Self {
        self.supergrok = Some(account);
        self
    }

    pub fn with_glm_accounts(
        mut self,
        accounts: impl IntoIterator<Item = Arc<ash_glm::GlmOAuth>>,
    ) -> Self {
        self.glm_accounts = accounts
            .into_iter()
            .map(|auth| (auth.connection_id().into(), auth))
            .collect();
        self
    }

    pub fn with_kimi_account(mut self, account: Arc<ash_kimi::KimiOAuth>) -> Self {
        self.kimi = Some(account);
        self
    }

    pub fn with_chatgpt_account(mut self, chatgpt: Arc<ash_chatgpt::ChatGptAccount>) -> Self {
        self.chatgpt = Some(chatgpt);
        self
    }

    /// Installs the product-owned Connector credential service and change notifications.
    pub fn with_connector_service(
        self,
        connectors: Arc<connectors::ConnectorCredentialService>,
    ) -> Self {
        let watcher = Arc::new(connector_runtime::ConnectorWatcher::start(
            connectors.authority(),
            Arc::clone(&self.updates),
        ));
        self.with_profile_connector_service(connectors, watcher)
    }

    pub(crate) fn with_profile_connector_service(
        mut self,
        connectors: Arc<connectors::ConnectorCredentialService>,
        watcher: Arc<connector_runtime::ConnectorWatcher>,
    ) -> Self {
        self.connector_processor = self.connector_processor.with_service(connectors, watcher);
        self
    }

    /// Installs product-owned OAuth provider adapters over the configured Connector authority.
    pub fn with_connector_oauth_service(
        mut self,
        oauth: Arc<connectors::ConnectorOAuthService>,
    ) -> Self {
        self.connector_processor = self.connector_processor.with_oauth(oauth);
        self
    }

    /// Installs product-owned OAuth device provider adapters over Connector authority.
    pub fn with_connector_device_oauth_service(
        mut self,
        oauth: Arc<connectors::ConnectorDeviceOAuthService>,
    ) -> Self {
        self.connector_processor = self.connector_processor.with_device_oauth(oauth);
        self
    }

    /// Installs product-owned OAuth provider adapters for standalone MCP servers.
    pub fn with_mcp_oauth_service(
        mut self,
        oauth: Arc<ash_mcp_extension::McpOAuthService>,
    ) -> Self {
        self.mcp_oauth = Some(oauth);
        self
    }

    /// Installs live Plugin lifecycle authority and product notifications.
    pub fn with_plugin_authority(
        mut self,
        plugins: ash_core_plugins::PluginActivationAuthority,
    ) -> Self {
        self._plugin_watcher = Some(plugin_runtime::PluginWatcher::start(
            &plugins,
            Arc::clone(&self.updates),
            self.skills.clone(),
        ));
        let skill_sources: Arc<dyn ash_skills_extension::DynamicSkillSourceProvider> = Arc::new(
            plugin_skill_sources::PluginSkillSourceProvider::new(plugins.clone()),
        );
        self.plugin_skill_sources = Some(skill_sources);
        self.rebind_dynamic_skill_sources();
        let extension_sources: Arc<dyn ash_external_ext::packages::DynamicExtensionSourceProvider> =
            Arc::new(plugin_extension_sources::PluginExtensionSourceProvider::new(plugins.clone()));
        self.plugin_extension_sources = Some(extension_sources);
        self.rebind_dynamic_extension_sources();
        self.plugins = Some(plugins);
        self
    }

    fn rebind_dynamic_skill_sources(&self) {
        let Some(combined) = self.combined_dynamic_skill_sources() else {
            return;
        };
        if let Some(runtime) = &self.skills
            && let Err(error) = runtime.bind_dynamic_sources(combined)
        {
            log::error!("failed to bind dynamic Skill sources: {error}");
        }
    }

    fn combined_dynamic_skill_sources(
        &self,
    ) -> Option<Arc<dyn ash_skills_extension::DynamicSkillSourceProvider>> {
        let providers = [
            self.plugin_skill_sources.clone(),
            self.extension_packages_skill_sources.clone(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
        (!providers.is_empty()).then(|| {
            Arc::new(extension_packages_skill_sources::CombinedSkillSourceProvider::new(providers))
                as Arc<dyn ash_skills_extension::DynamicSkillSourceProvider>
        })
    }

    fn rebind_dynamic_extension_sources(&self) {
        let Some(provider) = self.combined_dynamic_extension_sources() else {
            return;
        };
        if let Ok(mut catalog) = self.extensions.lock() {
            catalog.bind_dynamic_sources(provider);
        }
    }

    fn combined_dynamic_extension_sources(
        &self,
    ) -> Option<Arc<dyn ash_external_ext::packages::DynamicExtensionSourceProvider>> {
        let providers = [
            self.prepared_extension_sources.clone(),
            self.plugin_extension_sources.clone(),
            self.extension_packages_extension_sources.clone(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
        (!providers.is_empty()).then(|| {
            Arc::new(
                extension_packages_extension_sources::CombinedExtensionSourceProvider::new(
                    providers,
                ),
            ) as Arc<dyn ash_external_ext::packages::DynamicExtensionSourceProvider>
        })
    }

    /// Enables executable Editor Extensions over one explicitly injected process launcher.
    ///
    /// Requires product modules, Plugin authority, or Extensions Manager paired with admission policy.
    /// Without this opt-in,
    /// App Server advertises no executable Extension Host capability and never starts package code.
    pub async fn with_extension_host_runtime(
        mut self,
        launcher: Arc<dyn ash_external_ext::ExtensionHostLauncher>,
        limits: ash_external_ext::ExtensionHostLimits,
        restart_policy: ash_external_ext::RestartPolicy,
    ) -> Result<Self, String> {
        let extension_packages_source = self.plugins_manager.is_some()
            && self.extension_packages_editor_extension_admission.is_some();
        if self.plugins.is_none()
            && !extension_packages_source
            && self.built_in_editor_extensions
                == extension_host_runtime::source::BuiltInEditorExtensions::Omitted
        {
            return Err(
                "Plugin authority or Extensions Editor Extension admission must be installed before Extension Host runtime"
                    .to_string(),
            );
        }
        let debug_access = self
            .home
            .as_ref()
            .filter(|_| desktop_capabilities::is_declared(desktop_capabilities::DEBUG))
            .map(|home| desktop_capabilities::DebugAccess {
                home: home.root().to_owned(),
                network_policy: self.network_policy.clone(),
            });
        let runtime = extension_host_runtime::ExtensionHostRuntime::start_with_debug(
            self.host_runtime.clone(),
            self.built_in_editor_extensions,
            self.plugins.clone(),
            self.plugins_manager.clone(),
            self.extension_packages_editor_extension_admission.clone(),
            launcher,
            limits,
            restart_policy,
            Arc::clone(&self.updates),
            Arc::clone(&self.client_host),
            Default::default(),
            debug_access,
        )
        .await
        .map_err(|error| error.to_string())?;
        if let Some(storage) = &self.extension_state {
            runtime.bind_storage(Arc::clone(storage));
        }
        if let Some(secrets) = &self.extension_secrets {
            runtime.bind_secrets(Arc::clone(secrets));
        }
        if let Some(authorization) = self.extension_dir_authorization() {
            runtime
                .bind_dir(authorization)
                .await
                .map_err(|_| "failed to bind Extension Host directory authority".to_string())?;
        }
        self.bind_extension_credentials(&runtime);
        self.extension_hosts = Some(runtime);
        Ok(self)
    }

    /// Admits only modules compiled into the product JS host, without installing or granting user packages.
    pub fn with_built_in_editor_extensions(mut self) -> Self {
        self.built_in_editor_extensions =
            extension_host_runtime::source::BuiltInEditorExtensions::Product;
        self
    }

    /// Installs product-local enable and grant authority for Extensions Editor Extensions.
    ///
    /// This policy does not install packages and does not launch processes. It is consulted only
    /// when an explicitly configured Extension Host runtime consumes Extensions deployments.
    pub fn with_extension_packages_editor_extension_admission(
        mut self,
        admission: Arc<dyn crate::ExtensionsEditorExtensionAdmission>,
    ) -> Self {
        self.extension_packages_editor_extension_admission = Some(admission);
        self
    }

    pub fn with_editor_extension_policy(
        mut self,
        policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
    ) -> Self {
        self.extension_packages_editor_extension_admission = Some(Arc::new(
            crate::extension_packages_editor_extensions::ProfileEditorExtensionAdmission(
                Arc::clone(&policy),
            ),
        ));
        if let Some(runtime) = &mut self.extension_packages_language_runtime {
            runtime.set_editor_extension_policy(Arc::clone(&policy));
        }
        self.editor_extension_policy = Some(policy);
        self.rebind_language_extension_watcher();
        if let Some(manager) = &self.plugins_manager {
            self.extension_packages_skill_sources = Some(Arc::new(
                extension_packages_skill_sources::ExtensionsSkillSourceProvider::new(
                    Arc::clone(manager),
                    self.editor_extension_policy.clone(),
                ),
            ));
            self.extension_packages_extension_sources = Some(Arc::new(
                extension_packages_extension_sources::ExtensionsExtensionSourceProvider::new(
                    Arc::clone(manager),
                    self.editor_extension_policy.clone(),
                ),
            ));
            self.rebind_dynamic_skill_sources();
            self.rebind_dynamic_extension_sources();
            self.extension_packages_processor()
                .reconcile_extension_packages_consumers();
        }
        self
    }

    fn rebind_language_extension_watcher(&mut self) {
        self._language_extension_watcher = self
            .extension_packages_language_runtime
            .as_ref()
            .and_then(|runtime| {
                extension_packages_runtime::LanguageExtensionChanges::subscribe(
                    self.editor_extension_policy.as_deref(),
                    runtime,
                )
                .and_then(|changes| changes.start(runtime.clone(), Arc::clone(&self.language)))
            });
    }

    pub(crate) fn with_built_in_extension_runtime(
        mut self,
        runtime: Arc<dyn ash_external_ext::BuiltInExtensionRuntime>,
    ) -> Self {
        self.built_in_extension_runtimes.push(runtime);
        self
    }

    #[cfg(test)]
    pub(crate) fn with_mcp_status_snapshot(
        self,
        snapshot: ash_mcp_extension::McpRuntimeStatusSnapshot,
    ) -> Self {
        self.mcp_runtime.publish_status(snapshot);
        self
    }

    pub(crate) fn with_approval_review_model(
        mut self,
        review_model: Option<ash_core::ApprovalReviewerFactory>,
    ) -> Self {
        self.approval_review_model = review_model;
        self
    }

    pub(crate) fn with_agent_capabilities(
        mut self,
        install_item_tools: crate::InstallItemTools,
        notes: Arc<history_notes::NotesStore>,
        message_board: agent_message_board_host::MessageBoard,
        image_backend: Option<Arc<dyn image_generation::ImageGenerationBackend>>,
        artifact_root: &std::path::Path,
        attribution: Arc<dyn git_attribution::GitAttributionPolicySource>,
    ) -> Result<Self, String> {
        let mut builder =
            ash_extension_api::ExtensionRegistryBuilder::from_registry(&self.agent_extensions);
        if let Some(github) = &self.github_processor {
            github.install_agent_tools(&mut builder);
        }
        let items = Arc::new(ash_extension_api::ExtensionItemStore::new(builder.state()));
        builder.item_contributor("results", items.clone());
        install_item_tools(&mut builder, items.clone());
        history_notes::install(&mut builder, &self.threads, notes.clone());
        message_board.install(&mut builder, &self.threads);
        if let Some(service) = &self.task_delivery {
            let dirs = self
                .environment_runtime
                .read()
                .map_err(|_| "Environment runtime lock poisoned")?
                .dir_grants
                .clone();
            crate::task_delivery_host::install(&mut builder, service.clone(), dirs);
        }
        self.git_attribution_policy = Some(Arc::clone(&attribution));
        git_attribution::install(&mut builder, attribution);
        if let Some(backend) = image_backend {
            image_generation::install(
                &mut builder,
                backend,
                artifact_root,
                items,
                Arc::new(crate::image_references::ThreadImageReferences::new(
                    &self.threads,
                )),
            )?;
        }
        self.notes = Some(notes);
        self.message_board = Some(message_board);
        self.with_agent_extensions(builder)
    }

    /// Publish the same extension snapshot to turns and tools, including providers
    /// attached by an embedded host after the initial directory composition.
    fn with_agent_extensions(
        mut self,
        builder: ash_extension_api::ExtensionRegistryBuilder,
    ) -> Result<Self, String> {
        let registry = Arc::new(builder.build());
        let port = crate::extension_tools::compose_extension_tools(
            &registry,
            self.editor_extension_policy.as_ref(),
        )
        .map_err(|e| e.to_string())?;
        self.threads
            .install_extensions(registry.clone())
            .map_err(|e| e.to_string())?;
        let executor = self
            .turn_executor_snapshot()
            .with_extensions(registry.clone());
        self.turn_backend.install_executor(executor.clone());
        self.environment_runtime_mut().turn_executor = executor;
        self.agent_extensions = registry;
        self.update_extension_config_watcher();
        self.with_extension_tool_source(port)
            .map_err(|e| e.to_string())
    }

    pub fn with_slash_command_catalog(mut self, slash_commands: SlashCommandCatalog) -> Self {
        self.slash_commands = slash_commands;
        self
    }

    pub(crate) fn with_skill_runtime(
        mut self,
        built_in_source: ash_skills_extension::BuiltInSkillSource,
        config: Arc<dyn SkillConfigSnapshotProvider>,
        web_search_backend: Option<Arc<dyn ash_web_search_extension::WebSearchBackend>>,
    ) -> Result<Self, String> {
        let runtime = SkillRuntime::with_dynamic_sources(
            built_in_source,
            config,
            self.updates.clone(),
            self.combined_dynamic_skill_sources(),
        )?;
        runtime.bind_metrics(self.diagnostics.metrics());
        let session_sources = session_execution_router::SessionExecutionRouter::new(&self.threads)
            .skills(Arc::clone(&self.environment_runtime_mut().dir_grants));
        runtime.bind_session_sources(session_sources)?;
        let mut builder =
            ash_extension_api::ExtensionRegistryBuilder::from_registry(&self.agent_extensions);
        ash_skills_extension::install(&mut builder, Arc::clone(&runtime));
        if let Some(backend) = web_search_backend {
            ash_web_search_extension::install(&mut builder, backend);
        }
        self._skill_watcher = Some(
            runtime
                .start_watching(self.executor())
                .map_err(|error| error.to_string())?,
        );
        self.skills = Some(runtime);
        self.with_agent_extensions(builder)
    }

    #[cfg(test)]
    pub(crate) fn with_file_system(
        mut self,
        file_system: Arc<ash_file_system::LocalFileSystem>,
    ) -> Self {
        self.environment_runtime_mut().selected_file_system = Some(file_system);
        self
    }

    pub fn with_extension_roots(mut self, roots: Vec<ExtensionRoot>) -> Self {
        let mut catalog = ExtensionPackages::new(roots);
        if let Some(provider) = self.combined_dynamic_extension_sources() {
            catalog.bind_dynamic_sources(provider);
        }
        self.extensions = Mutex::new(catalog);
        self
    }

    pub(crate) fn with_prepared_extension_sources(mut self, root: std::path::PathBuf) -> Self {
        self.prepared_extension_sources = Some(Arc::new(
            prepared_extension_sources::PreparedExtensionSourceProvider::new(root),
        ));
        self.rebind_dynamic_extension_sources();
        self
    }

    pub(crate) fn with_state_runtime(
        mut self,
        storage: std::sync::Arc<ash_state::StateRuntime>,
    ) -> Self {
        self.environment_state = EnvironmentStateMode::Persistent(storage);
        self
    }

    /// Selects process-local directory indexes for hosts that intentionally do not persist them.
    pub fn with_ephemeral_environment_state(mut self) -> Self {
        self.environment_state = EnvironmentStateMode::Ephemeral;
        self
    }

    pub(crate) fn with_provider_runtime(
        mut self,
        runtime: Arc<ash_model_provider::ModelProviderRuntime>,
    ) -> Self {
        self.provider_runtime = Some(runtime);
        self
    }

    pub(crate) fn with_semantic_model_provider(
        mut self,
        provider: Arc<dyn ash_model_provider::SemanticModelProvider>,
    ) -> Self {
        self.semantic_model_provider = Some(provider);
        self
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn with_file_system_watcher(
        mut self,
        dir: ash_file_access::Dir,
    ) -> Result<Self, fs_watcher::FileSystemWatcherError> {
        let watcher =
            fs_watcher::FileSystemWatcher::start(self.executor(), dir, Arc::clone(&self.updates))?;
        self.environment_runtime_mut()
            .workspace
            ._file_system_watcher = Some(watcher);
        Ok(self)
    }

    pub(crate) fn with_model_catalog(mut self, model_catalog: Arc<dyn ModelCatalog>) -> Self {
        self.model_catalog = model_catalog;
        self.bind_thread_recaps();
        self
    }

    pub(crate) fn with_provider_credentials(
        mut self,
        provider_credentials: Arc<ProviderCredentialService>,
    ) -> Self {
        self.provider_credentials = Some(provider_credentials);
        self
    }

    pub(crate) fn with_secret_store(mut self, store: Arc<dyn ash_secrets::SecretStore>) -> Self {
        self.session_environments.bind(store.clone());
        self.extension_secrets = Some(store.clone());
        if let Some(runtime) = &self.extension_hosts {
            runtime.bind_secrets(store.clone());
        }
        self.channels.set_secret_store(store.clone());
        self.secret_processor = secret_operations::SecretRequestProcessor::new(store);
        self
    }

    /// Installs a synthetic backend for App Server unit tests.
    #[cfg(test)]
    pub(crate) fn with_turn_backend(
        self,
        backend: Arc<dyn ash_core::TurnExecutionBackend>,
    ) -> Self {
        self.turn_backend.replace_for_test(backend);
        self
    }

    pub(super) fn use_current_environment_turn_backend(&self) {
        self.turn_backend
            .install_current_environment(&self.environment_runtime);
    }

    #[cfg(test)]
    pub(crate) fn turn_executor_backend(&self) -> Arc<dyn ash_core::TurnExecutionBackend> {
        Arc::new(
            self.environment_runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .turn_executor
                .clone(),
        )
    }

    /// Test host with both repository access and explicitly granted directory watching.
    #[cfg(test)]
    pub(crate) async fn with_git_root(
        mut self,
        authorization: ash_file_access::Authorization,
    ) -> Result<Self, git_runtime::GitRuntimeError> {
        let watch = ash_file_access::Grant::for_environment(
            authorization.dir().clone(),
            ash_file_access::GrantSource::HostConfiguration,
            ash_file_access::Permissions::new([ash_file_access::Permission::WatchFiles]),
        )
        .authorize(ash_file_access::Permission::WatchFiles)
        .expect("test host grants watching");
        let runtime =
            git_runtime::GitRuntime::new(self.executor(), authorization, Arc::clone(&self.updates))
                .await?;
        let watcher = runtime.start_watching(self.config.clone(), vec![watch]);
        {
            let mut state = self.environment_runtime_mut();
            state.workspace._git_watcher = Some(watcher);
            state.workspace.git = Some(runtime);
        }
        Ok(self)
    }

    /// Enables connection-owned and leased interactive terminals under one execution authorization.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn with_terminal_root(
        mut self,
        authorization: ash_file_access::Authorization,
    ) -> Result<Self, exec_server::terminal::TerminalError> {
        let terminals = Arc::new(exec_server::terminal::TerminalService::new(authorization)?);
        self.environment_runtime_mut().execution.terminals = Some(terminals);
        Ok(self)
    }

    /// Enables connection-owned debug adapters under explicit config and execution authorizations.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn with_debug_adapter_root(
        mut self,
        executable_configuration: ash_file_access::Authorization,
        process_execution: ash_file_access::Authorization,
    ) -> Result<Self, ash_debug_adapter::DebugAdapterError> {
        let service = Arc::new(ash_debug_manager::DebugManager::new(
            executable_configuration,
            process_execution,
            exec_server::terminal::safe_process_environment(),
        )?);
        self.environment_runtime_mut().execution.debug_adapters = Some(service);
        Ok(self)
    }

    /// Installs the tool registry and policy used by every Turn executed by this server.
    pub fn with_tool_service(
        mut self,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Self {
        let policy = self.shared_action_policy(policy);
        let policy = Arc::new(match &self.approval_review_model {
            Some(factory) => TurnActionPolicy::with_reviewer_factory(policy, factory.clone()),
            None => TurnActionPolicy::new(policy, ash_extension_api::ApprovalReviewer::Unavailable),
        });
        let mut executor = self
            .turn_executor_snapshot()
            .with_tool_service(tools, policy)
            .with_thread_updates(self.thread_update_sink());
        executor = executor.with_extensions(Arc::clone(&self.agent_extensions));
        self.turn_backend.install_executor(executor.clone());
        self.environment_runtime_mut().turn_executor = executor;
        self
    }

    pub(crate) fn with_tool_config_watcher(
        mut self,
        watcher: crate::local::ToolConfigWatcher,
    ) -> Self {
        self._tool_config_watcher = Some(watcher);
        self
    }

    fn environment_runtime_mut(&mut self) -> std::sync::RwLockWriteGuard<'_, EnvironmentRuntime> {
        // Directory cleanup retains this runtime during composition so it always releases the
        // current search service, including services replaced when environment config changes.
        self.environment_runtime
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Creates a root Thread using this environment's directory authority.
    /// The profile-wide Thread controller must not retain a mutable environment binder.
    pub async fn start_thread(
        &self,
        request: core_api::StartThreadRequest,
    ) -> Result<ash_core::ThreadSnapshot, core_api::CoreError> {
        self.threads
            .start_thread(self.thread_worktree_binder.as_ref(), request)
            .await
    }

    /// Installs validated model guidance before environment tools are composed.
    pub fn with_model_instructions(
        mut self,
        catalog: ash_models_manager::ModelInstructionCatalog,
    ) -> Result<Self, CoreError> {
        if self.local_environment_host.is_some() {
            return Err(CoreError::InvalidInput(
                "Model instructions must be installed before the environment runtime".into(),
            ));
        }
        self.model_instructions = Arc::new(catalog);
        Ok(self)
    }

    pub(super) fn agent_runtime(&self) -> ash_core::Runtime<'_> {
        ash_core::Runtime::new(
            self.threads.as_ref(),
            self.multi_agent.as_ref(),
            self.turn_executor_snapshot(),
            self.turn_backend.as_ref(),
            self.thread_worktree_binder.as_ref(),
            self.thread_update_sink(),
        )
    }

    fn thread_update_sink(&self) -> Arc<AppServerThreadUpdates> {
        Arc::new(AppServerThreadUpdates {
            client_host: Arc::clone(&self.client_host),
            threads: Arc::clone(&self.threads),
            grants: self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .dir_grants
                .clone(),
            updates: Arc::clone(&self.updates),
            documents: self.documents_processor.clone(),
        })
    }

    pub(super) fn bind_session_runtime(
        &self,
        session_id: &SessionId,
    ) -> Result<(), core_api::CoreError> {
        self.threads
            .install_session_extensions(session_id.clone(), Arc::clone(&self.agent_extensions))?;
        self.updates.bind_session_scope(session_id.clone());
        Ok(())
    }

    pub(crate) async fn release_switched_session_directory(&self, session_id: &SessionId) {
        let Ok(thread) = ash_protocol::ThreadId::new(session_id.as_str()) else {
            return;
        };
        let members = match self.threads.read_session_catalog(session_id).await {
            Ok(Some(session)) => session.threads,
            Ok(None) => return,
            Err(error) => {
                log::warn!("Cannot read previous Session directory: {error}");
                return;
            }
        };
        // Acquire the transition gate before borrowing a thread snapshot. Retire resources
        // synchronously under the same target check that fences a subsequent switch back.
        let transition = self.environment_runtime_gate.lock().await;
        if let Err(error) = self
            .threads
            .with_execution_target(&thread, |target| {
                if matches!(target, Some(ash_protocol::SessionExecutionTarget::Local { root })
                if self.dir_services.as_ref().is_some_and(|dirs| &dirs.root == root))
                {
                    return;
                }
                if let Some(runtime) = &self.git_turn_changes {
                    for member in members {
                        runtime.release_switched_directory(&member.thread_id);
                    }
                }
                self.release_session_directory_resources(session_id, &transition);
            })
            .await
        {
            log::warn!("Cannot retire old Session directory: {error}");
        }
    }

    pub(super) async fn collect_message_checkpoints(
        &self,
        source: &dyn core_api::MessageCheckpointSource,
    ) -> Result<(), CoreError> {
        self.threads.collect_message_checkpoints(source).await
    }

    pub(crate) fn with_queue_store(
        mut self,
        store: Arc<queue::QueueStore>,
        directory: Option<String>,
    ) -> Result<Self, String> {
        let mut builder =
            ash_extension_api::ExtensionRegistryBuilder::from_registry(&self.agent_extensions);
        queue::install(&mut builder, store.clone());
        self.agent_extensions = Arc::new(builder.build());
        self.threads
            .install_extensions(self.agent_extensions.clone())
            .map_err(|error| error.to_string())?;
        let executor = self
            .turn_executor_snapshot()
            .with_extensions(self.agent_extensions.clone());
        self.turn_backend.install_executor(executor.clone());
        self.environment_runtime_mut().turn_executor = executor;
        self.update_extension_config_watcher();
        self.queue = Some(store);
        self.queue_directory = directory;
        Ok(self)
    }

    /// Shares the profile recorder already installed as Core's observation port.
    pub fn with_trace_recorder(mut self, recorder: Arc<ash_rollout_trace::TraceRecorder>) -> Self {
        self.trace_recorder = recorder;
        self
    }

    pub(super) fn trace_reader(&self) -> ash_rollout_trace::TraceReader {
        ash_rollout_trace::TraceReader::new(self.threads.clone(), self.trace_recorder.clone())
    }

    pub fn threads(&self) -> &Arc<ThreadController> {
        &self.threads
    }

    async fn agent_tools_read(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::agent::AgentToolsReadParams =
            decode(params)?;
        let mut disabled_mcp = BTreeSet::new();
        let mut scope = params
            .turn
            .as_ref()
            .map(|turn| crate::tool_composition::ArtifactScope {
                session: params.session_id.as_ref(),
                thread: turn.thread_id.as_ref(),
                intent: turn.artifact.as_ref(),
                workflow_tool: None,
            });
        if let Some(scope) = &mut scope
            && scope.intent.is_none()
            && connection.allows_workflows()
            && let (Some(session), Some(thread)) = (scope.session, scope.thread)
        {
            scope.workflow_tool = self.workflow_tool(session, thread).await;
        }
        if scope
            .and_then(|scope| scope.intent)
            .is_some_and(|intent| !intent.is_valid())
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if let Some(session) = params.session_id.clone() {
            if self
                .agent_runtime()
                .read_session_catalog(&session)
                .await
                .map_err(core_error)?
                .is_none()
            {
                return Err(core_error(CoreError::NotFound(session.to_string())));
            }
            if let Some(store) = &self.history_store {
                disabled_mcp = store
                    .disabled_mcp_servers(&session)
                    .await
                    .map_err(|error| core_error(error.into()))?;
            }
        }
        let window = connection
            .window()
            .map(|_| operations::WindowToolCapabilities {
                application: self
                    .client_host
                    .app_tools_capability(connection.connection_id),
                browser: self.browser_host.supports_tools(connection.connection_id),
            });
        self.agent_processor()
            .agent_tools_read(&disabled_mcp, window, scope)
    }

    pub fn with_workflow_store(mut self, store: Arc<workflows::Store>) -> Self {
        self.workflows = store;
        self
    }

    fn workflow_runtime(&self) -> workflows::Runtime<'_> {
        workflows::Runtime {
            store: &self.workflows,
            threads: &self.threads,
            agents: &self.multi_agent,
            backend: self.turn_backend.as_ref(),
        }
    }

    #[cfg(test)]
    pub(super) async fn admit_bound_turn(
        &self,
        thread: &ash_protocol::ThreadId,
        request: ash_core::StartTurnRequest,
        connection: Option<u64>,
        document_mode: crate::client_host::TextDocumentMode,
    ) -> Result<ash_core::StartTurnResult, CoreError> {
        self.admit_bound_turn_with_ide(thread, request, connection, document_mode, None, None, None)
            .await
    }

    pub(super) async fn admit_bound_turn_with_ide(
        &self,
        thread: &ash_protocol::ThreadId,
        mut request: ash_core::StartTurnRequest,
        connection: Option<u64>,
        document_mode: crate::client_host::TextDocumentMode,
        expected_ide: Option<&str>,
        model_routing: Option<ash_protocol::TurnModelRouting>,
        precondition: Option<&thread_store::ThreadEventPrecondition>,
    ) -> Result<ash_core::StartTurnResult, CoreError> {
        let record = self.threads.thread_catalog_record(thread).await?;
        let intent = ash_protocol::ArtifactIntent::from_input(&request.input);
        if intent.is_some()
            && (self.local_tool_runtime().is_none()
                || request.tool_profile.is_none()
                || !connection
                    .and_then(|id| self.client_host.app_tools_capability(id))
                    .is_some_and(|host| host.agents))
        {
            return Err(CoreError::Policy(
                "The originating artifact window is unavailable".into(),
            ));
        }
        if let (Some(ports), Some(profile)) = (self.local_tool_runtime(), &mut request.tool_profile)
        {
            let disabled = match &self.history_store {
                Some(store) => store.disabled_mcp_servers(&record.session_id).await?,
                None => Default::default(),
            };
            let host = connection.and_then(|id| self.client_host.app_tools_capability(id));
            ports.restrict_turn_tools(
                profile,
                &disabled,
                host.as_ref(),
                crate::tool_composition::ArtifactScope {
                    intent,
                    session: Some(&record.session_id),
                    thread: Some(thread),
                    workflow_tool: if intent.is_none()
                        && request.kind == ash_protocol::TurnKind::Coding
                        && request
                            .instructions
                            .task_command()
                            .unwrap_or_default()
                            .is_default()
                        && connection.is_some_and(|id| self.client_host.allows_workflows(id))
                    {
                        self.workflow_tool(&record.session_id, thread).await
                    } else {
                        None
                    },
                },
                || self.agent_runtime().agent_tool_catalog(),
            )?;
        }
        let route = session_execution_router::SessionExecutionRouter::new(&self.threads)
            .resolve(&record.session_id)
            .await?;
        if record.directory_configured
            && record.execution_target.is_none()
            && self.dir_services.is_some()
        {
            return Err(CoreError::InvalidInput(
                "The Session execution directory has changed".into(),
            ));
        }
        let directory_bound = route.validate_turn_host(
            record.execution_target.as_ref(),
            self.dir_services.as_deref(),
        )?;
        if (directory_bound || record.directory_configured)
            && request.expected_sequence == core_api::SequenceExpectation::Any
        {
            // A queued admission must not race a directory change after the route check.
            request.expected_sequence = core_api::SequenceExpectation::Exact(record.sequence);
        }
        let directory = self.bound_turn_directory(thread);
        let mut started = None;
        self.client_host
            .submit_turn_with_ide(
                thread,
                connection,
                document_mode,
                expected_ide,
                async || {
                    let result = self
                        .threads
                        .start_turn_with_admission(
                            thread,
                            request,
                            directory,
                            model_routing,
                            precondition,
                        )
                        .await?;
                    let receipt = core_api::TurnReceipt {
                        turn_id: result.turn_id.clone(),
                        sequence: result.sequence,
                    };
                    started = Some(result);
                    Ok(receipt)
                },
            )
            .await?;
        Ok(started.expect("successful admission retains its receipt"))
    }

    async fn resolve_turn_approval_mode(
        &self,
        session_id: &SessionId,
        requested: Option<ash_protocol::ApprovalMode>,
    ) -> Result<ash_protocol::ApprovalMode, RpcError> {
        session_execution_router::SessionExecutionRouter::new(&self.threads)
            .resolve(session_id)
            .await
            .map_err(core_error)?
            .approval_mode(requested, || self.agent_processor().default_approval_mode())
    }

    pub(super) async fn submit_workflow(
        &self,
        thread: &ash_protocol::ThreadId,
        command: workflows::Command,
        request: core_api::SubmitTurnRequest,
        connection: Option<u64>,
        document_mode: crate::client_host::TextDocumentMode,
        expected_ide: Option<&str>,
        precondition: Option<&thread_store::ThreadEventPrecondition>,
    ) -> Result<workflows::Receipt, CoreError> {
        let model_routing = request.model_routing;
        self.workflow_runtime()
            .execute_with_turn_submission(
                thread,
                command,
                ash_core::StartTurnRequest {
                    context_policy: request.context_policy,

                    command_id: request.command_id,
                    expected_sequence: request.expected_sequence,
                    model: request.model,
                    reasoning_effort: request.reasoning_effort,
                    advisor: request.advisor,
                    kind: request.kind,
                    instructions: request.instructions,
                    policy_revision: self.turn_executor_snapshot().policy_revision(),
                    approval_mode: request.approval_mode,
                    tool_mode: request.tool_mode,
                    tool_profile: Some(self.agent_runtime().tool_profile()?),
                    activated_skills: request.activated_skills,
                    input: request.input,
                },
                model_routing,
                precondition.cloned(),
                async |thread, request, model_routing| {
                    self.admit_bound_turn_with_ide(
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
            )
            .await
    }

    pub(crate) async fn bind_session_extensions(&self) -> Result<(), CoreError> {
        for session_id in self.session_ids().await? {
            self.bind_session_runtime(&session_id)?;
        }
        Ok(())
    }

    /// Reconciles durable Agent spawn/delivery sagas and starts newly materialized child Turns.
    pub async fn resume_recovered_agent_coordinations(&self) -> Result<usize, CoreError> {
        let workflows = self
            .workflow_runtime()
            .recover(|thread, request, routing, precondition| async move {
                let command = request.command_id.clone();
                let thread_for_submit = thread.clone();
                self.with_workflow_recovery_admission(
                    &thread,
                    &command,
                    precondition.as_ref(),
                    |admission: Option<ash_core::ThreadEventPrecondition>| async move {
                        self.threads
                            .start_turn_with_admission(
                                &thread_for_submit,
                                request,
                                None,
                                routing,
                                admission.as_ref(),
                            )
                            .await
                    },
                )
                .await
            })
            .await?;
        Ok(workflows + self.agent_runtime().recover_agents().await?)
    }

    /// Re-enqueues durable running Tool continuations after host services are installed.
    pub async fn resume_recovered_tool_continuations(&self) -> Result<usize, CoreError> {
        self.agent_runtime().recover_tools().await
    }

    /// Restarts extension-owned work after the local runtime has been restored.
    pub async fn resume_recovered_extension_turns(&self) -> Result<usize, CoreError> {
        self.agent_runtime().recover_extensions().await
    }

    async fn session_ids(&self) -> Result<BTreeSet<ash_protocol::SessionId>, CoreError> {
        Ok(self
            .threads
            .list_sessions()
            .await?
            .into_iter()
            .map(|session| session.session_id)
            .collect())
    }

    pub fn drain_notifications(&self, connection: &mut ConnectionState) -> Vec<String> {
        connection
            .outbound_notifications
            .drain_payloads()
            .into_iter()
            .map(notification_queue::NotificationPayload::into_json)
            .collect()
    }

    #[cfg(test)]
    pub(crate) fn publish_fs_changed_for_test(
        &self,
        changed: ash_app_server_protocol::protocol::fs::FsChanged,
    ) {
        self.updates.publish_fs_changed(changed);
    }

    pub fn create_resource(
        &self,
        connection: &ConnectionState,
        mime_type: String,
        bytes: Vec<u8>,
    ) -> Result<String, String> {
        self.resources
            .lock()
            .map_err(|_| "resource lock poisoned".to_string())?
            .create(
                connection.connection_id,
                mime_type,
                bytes,
                Duration::from_secs(300),
            )
            .map(|resource| resource.resource_id)
            .map_err(resource_error)
    }

    /// Only the CLI's top-level Runtime::block_on owns a dedicated calling thread.
    /// Embedded hosts and sockets must keep their async reader interruptible.
    pub(crate) async fn serve_process_stdio(self: &Arc<Self>) -> std::io::Result<()> {
        self.serve_jsonl_connection(
            std::io::stdin(),
            std::io::stdout(),
            self.product_host_connection(),
            InputEnd::ProcessStdio,
        )
        .await
    }

    pub async fn serve_stdio(self: &Arc<Self>) -> Result<(), std::io::Error> {
        self.serve_product_host_jsonl(std::io::stdin(), std::io::stdout())
            .await
    }

    pub async fn serve_jsonl<R: BufRead + Send + 'static, W: Write + Send + 'static>(
        self: &Arc<Self>,
        reader: R,
        writer: W,
    ) -> Result<(), std::io::Error> {
        self.serve_jsonl_connection(reader, writer, self.connection(), InputEnd::Drain)
            .await
    }

    /// Serves a product-owned transport that may negotiate host-only capabilities.
    ///
    /// The caller must restrict the transport to the product's own process boundary, such as
    /// process stdio or a user-private local socket. Arbitrary JSONL peers must use `serve_jsonl`.
    pub async fn serve_product_host_jsonl<
        R: std::io::Read + Send + 'static,
        W: Write + Send + 'static,
    >(
        self: &Arc<Self>,
        reader: R,
        writer: W,
    ) -> Result<(), std::io::Error> {
        self.serve_jsonl_connection(
            reader,
            writer,
            self.product_host_connection(),
            InputEnd::Drain,
        )
        .await
    }

    /// Unlike finite stdio input, a socket EOF ends its renderer's request and host lifetimes.
    pub(crate) async fn serve_product_host_stream<
        R: BufRead + Send + 'static,
        W: Write + Send + 'static,
    >(
        self: &Arc<Self>,
        reader: R,
        writer: W,
    ) -> Result<(), std::io::Error> {
        self.serve_jsonl_connection(
            reader,
            writer,
            self.product_host_connection(),
            InputEnd::Disconnect,
        )
        .await
    }

    /// Continues a managed connection that already answered its first protocol request.
    pub(crate) async fn serve_product_host_stream_after_hello<
        R: BufRead + Send + 'static,
        W: Write + Send + 'static,
    >(
        self: &Arc<Self>,
        reader: R,
        writer: W,
        hello_id: u64,
    ) -> Result<(), std::io::Error> {
        let connection = self.product_host_connection();
        connection.record_request_id(hello_id);
        self.serve_jsonl_connection(reader, writer, connection, InputEnd::Disconnect)
            .await
    }

    /// Remote workspaces retain editor/Agent host services, while devices stay on the client.
    pub(crate) async fn serve_remote_jsonl<
        R: BufRead + Send + 'static,
        W: Write + Send + 'static,
    >(
        self: &Arc<Self>,
        reader: R,
        writer: W,
    ) -> Result<(), std::io::Error> {
        self.serve_jsonl_connection(
            reader,
            writer,
            self.open_connection(ConnectionAuthority::RemoteHost),
            InputEnd::Drain,
        )
        .await
    }

    pub(crate) async fn serve_remote_stream<
        R: BufRead + Send + 'static,
        W: Write + Send + 'static,
    >(
        self: &Arc<Self>,
        reader: R,
        writer: W,
    ) -> Result<(), std::io::Error> {
        self.serve_jsonl_connection(
            reader,
            writer,
            self.open_connection(ConnectionAuthority::RemoteHost),
            InputEnd::Disconnect,
        )
        .await
    }

    /// Delivers a host response from a profile gateway to the App Server that issued it.
    pub(crate) fn handle_product_host_response(
        &self,
        connection: &ConnectionState,
        response: Value,
    ) -> std::io::Result<()> {
        if self
            .client_host
            .handle_response(connection.connection_id, response)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?
        {
            Ok(())
        } else {
            Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "App Server received an unknown JSON-RPC response",
            ))
        }
    }

    /// The authenticated browser listener creates this authority after validating its ticket.
    pub(crate) async fn serve_browser_jsonl<
        R: BufRead + Send + 'static,
        W: Write + Send + 'static,
    >(
        self: &Arc<Self>,
        reader: R,
        writer: W,
    ) -> Result<(), std::io::Error> {
        self.serve_jsonl_connection(
            reader,
            writer,
            self.browser_connection(),
            InputEnd::Disconnect,
        )
        .await
    }

    async fn serve_jsonl_connection<
        R: std::io::Read + Send + 'static,
        W: Write + Send + 'static,
    >(
        self: &Arc<Self>,
        reader: R,
        writer: W,
        mut connection: ConnectionState,
        input_end: InputEnd,
    ) -> Result<(), std::io::Error> {
        let mut reader = JsonlReader::new(BufReader::new(reader), DEFAULT_MAX_MESSAGE_BYTES);
        let notifications = self.connection_notifications(&connection);
        let (outbound_tx, outbound_rx) =
            message_queue::outbound_queue(OUTBOUND_MESSAGE_QUEUE_CAPACITY);

        let requests = match request_dispatch::RequestDispatcher::start(self.executor()) {
            Ok(requests) => requests,
            Err(error) => {
                self.close_connection(connection).await;
                return Err(error);
            }
        };
        let wire_log = Arc::clone(&connection.wire_log);
        let telemetry = self.telemetry.clone();
        let writer_handle = tokio::task::spawn_blocking(move || {
            let mut writer = JsonlWriter::new(writer, DEFAULT_MAX_MESSAGE_BYTES);
            while let Ok(message) = outbound_rx.recv() {
                message.write_to(&mut writer, &telemetry, |raw| {
                    wire_log.lock().unwrap().sent(raw);
                })?;
            }
            Ok::<(), std::io::Error>(())
        });
        let notification_tx = outbound_tx.clone();
        let notification_handle = self.executor().spawn(async move {
            while notifications.wait().await {
                for notification in notifications.drain() {
                    if notification_tx
                        .send_response(notification.into())
                        .await
                        .is_err()
                    {
                        return Ok(());
                    }
                }
            }
            Ok::<(), std::io::Error>(())
        });
        let read_result = async {
            loop {
                // Dispatch one frame at a time, but avoid a blocking-pool round trip
                // when the previous read already brought in the entire next frame.
                let line = if matches!(input_end, InputEnd::ProcessStdio) {
                    let Some(line) = reader.read_message()? else {
                        break;
                    };
                    line
                } else if let Some(line) = reader.read_buffered_message()? {
                    line
                } else {
                    let (next_reader, Some(line)) = read_connection_frame(reader).await? else {
                        break;
                    };
                    reader = next_reader;
                    line
                };
                let mut line = request_dispatch::IncomingRequest::from(line);
                let envelope = serde_json::from_str::<Value>(&line).map_err(|error| {
                    std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!("invalid App Server inbound JSON: {error}"),
                    )
                })?;
                connection
                    .wire_log
                    .lock()
                    .unwrap()
                    .received(&line, &envelope);
                if envelope.get("method").is_none() {
                    let handled = self
                        .client_host
                        .handle_response(connection.connection_id, envelope)
                        .map_err(|error| {
                            std::io::Error::new(std::io::ErrorKind::InvalidData, error)
                        })?;
                    line.clear();
                    if handled {
                        continue;
                    }
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        "App Server received an unknown JSON-RPC response",
                    ));
                }
                if connection.is_initialized() {
                    let output = outbound_tx.clone();
                    requests
                        .dispatch_decoded(
                            Arc::clone(self),
                            &connection,
                            line,
                            envelope,
                            move |response| async move {
                                output.send_response(response.into()).await.map_err(|_| {
                                    std::io::Error::new(
                                        std::io::ErrorKind::BrokenPipe,
                                        "App Server outbound writer closed",
                                    )
                                })
                            },
                        )
                        .await?;
                } else {
                    self.handle_json_with_delivery(&mut connection, &line, async |response| {
                        outbound_tx
                            .send_response(response.into())
                            .await
                            .map_err(|_| {
                                std::io::Error::new(
                                    std::io::ErrorKind::BrokenPipe,
                                    "App Server outbound writer closed",
                                )
                            })
                    })
                    .await?;
                    line.clear();
                }
            }
            Ok::<(), std::io::Error>(())
        }
        .await;
        if read_result.is_err() || matches!(input_end, InputEnd::Disconnect) {
            self.cancel_connection_requests(&connection);
        } else {
            // EOF cannot provide another host reply, even when accepted stdio requests drain.
            self.ide_registry
                .unregister(&self.client_host, connection.connection_id);
            self.browser_host.unregister(connection.connection_id);
        }
        let request_result = requests.finish().await;
        self.close_connection(connection).await;
        drop(outbound_tx);
        let notification_result = notification_handle
            .await
            .map_err(|_| std::io::Error::other("App Server notification task panicked"))?;
        let writer_result = writer_handle
            .await
            .map_err(|_| std::io::Error::other("App Server writer thread panicked"))?;
        read_result?;
        request_result?;
        notification_result?;
        writer_result
    }

    async fn check_workspace_session_access(&self, params: &Value) -> Result<(), RpcError> {
        let check_session = async |id: &str| {
            let id = SessionId::new(id)
                .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
            read_scoped_session(
                &self.agent_runtime(),
                queue::ReferenceReadScope::Workspace,
                &id,
            )
            .await
        };
        let session = match params.get("sessionId").and_then(Value::as_str) {
            Some(id) => check_session(id).await?,
            None => None,
        };
        if let Some(thread_id) = params.get("threadId").and_then(Value::as_str)
            && !session.as_ref().is_some_and(|session| {
                session
                    .threads
                    .iter()
                    .any(|thread| thread.thread_id.as_str() == thread_id)
            })
        {
            // A request may carry a Thread without a Session, or an unrelated Session ID.
            let thread_id = ThreadId::new(thread_id)
                .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
            match self.threads.thread_catalog_record(&thread_id).await {
                Ok(record) => {
                    check_session(record.session_id.as_str()).await?;
                }
                Err(CoreError::NotFound(_)) => {}
                Err(error) => return Err(core_error(error)),
            }
        }
        if let Some(destination) = params
            .pointer("/request/destinationSessionId")
            .and_then(Value::as_str)
        {
            check_session(destination).await?;
        }
        Ok(())
    }

    // All methods share one future. Box large handlers at the selected arm so
    // ordinary requests never move their task or agent state through dispatch.
    async fn dispatch_request<'a>(
        &self,
        connection: &mut ConnectionState,
        request: &mut JsonRpcRequest<Value>,
        cancellation: &CancellationToken,
        admitted_git_runtime: Option<&Arc<git_runtime::GitRuntime>>,
        timing: RequestTiming,
        read_batch: Option<&'a request_dispatch::ReadBatch>,
    ) -> Result<request_dispatch::Reply<'a>, RpcError> {
        use request_dispatch::Reply;
        match client_method(&request.method) {
            Some(ClientMethod::TransportHello) => {
                decode::<()>(&request.params)?;
                return result(
                    &ash_app_server_protocol::protocol::initialize::TransportHelloResult::current(),
                )
                .map(Reply::Value);
            }
            Some(ClientMethod::Initialize) => {
                return self
                    .initialize(connection, &request.params)
                    .map(Reply::Value);
            }
            _ => {}
        }
        if !connection.is_initialized() {
            return Err(RpcError::new(-32001, AppServerErrorName::NotInitialized));
        }
        if connection.workspace_sessions_only() {
            self.check_workspace_session_access(&request.params).await?;
        }
        if request.method.starts_with("language/")
            && request.params.get("syntaxDocumentId").is_some()
        {
            self.syntax_processor
                .resolve_language_text(connection, &mut request.params, cancellation)
                .await?;
        }
        let git = || {
            self.git_processor(
                connection,
                admitted_git_runtime,
                request.params.get("repositoryId").and_then(Value::as_str),
            )
        };
        match client_method(&request.method) {
            Some(ClientMethod::Initialize | ClientMethod::TransportHello) => {
                unreachable!("startup requests are handled before the initialization gate")
            }
            Some(ClientMethod::StorageOverview) => {
                self.storage_overview(connection, decode(&request.params)?, cancellation)
                    .await
            }
            Some(ClientMethod::StorageWorktrees) => {
                decode::<ash_app_server_protocol::protocol::common::EmptyParams>(&request.params)?;
                self.storage_worktrees(connection, cancellation).await
            }
            Some(ClientMethod::StorageRetainedDirectories) => {
                Box::pin(self.storage_retained_directories(connection, decode(&request.params)?)).await
            }
            Some(ClientMethod::StorageDiscardDirectory) => {
                Box::pin(self.storage_discard_directory(connection, decode(&request.params)?)).await
            }
            Some(ClientMethod::StorageWorktreeConfigure) => {
                self.configure_storage_worktrees(connection, decode(&request.params)?)
            }
            Some(ClientMethod::StorageWorktreeCleanup) => {
                self.storage_worktree_cleanup(connection, decode(&request.params)?)
                    .await
            }
            Some(ClientMethod::BrowserConfigure) => self
                .browser_processor()
                .configure(connection, &request.params),
            Some(
                ClientMethod::BrowserTcpOpen
                | ClientMethod::BrowserTcpRead
                | ClientMethod::BrowserTcpWrite
                | ClientMethod::BrowserTcpClose,
            ) => {
                self.browser_processor()
                    .tcp(
                        connection,
                        client_method(&request.method).unwrap(),
                        &request.params,
                    )
                    .await
            }
            Some(ClientMethod::BrowserNetworkAuthorize) => {
                self.browser_processor()
                    .authorize_network(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::BrowserFaviconRead) => {
                browser_processor::BrowserRequestProcessor::read_favicon(
                    connection.authority,
                    &self.browser_favicons,
                    self.network_policy.clone(),
                    &request.params,
                    cancellation,
                )
                .await
            }
            Some(ClientMethod::BrowserFaviconCancel) => self
                .browser_processor()
                .cancel_favicon(connection, &request.params),
            Some(ClientMethod::BrowserSharingSet) => {
                self.browser_processor()
                    .set_sharing(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::EnvDirRead) => {
                self.environment_processor()
                    .env_dir_read(&request.params)
                    .await
            }
            Some(ClientMethod::EnvDirsSet) => {
                self.environment_processor()
                    .env_dirs_set(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionDirMove) => {
                self.environment_processor()
                    .session_dir_move(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionDirList) => {
                self.environment_processor()
                    .session_dir_list(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionDirAdd) => {
                self.environment_processor()
                    .session_dir_add(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionDirRemove) => {
                self.environment_processor()
                    .session_dir_remove(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionDirectoryGrantSet) => {
                self.environment_processor()
                    .session_directory_grant_set(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DirectoryGrantsRead) => {
                self.config_processor()
                    .directory_grants_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DirectoryGrantsList) => {
                self.config_processor()
                    .directory_grants_list(connection)
                    .await
            }
            Some(ClientMethod::DirectoryGrantsSet) => {
                self.config_processor()
                    .directory_grants_set(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DirectoryGrantsForget) => {
                self.config_processor()
                    .directory_grants_forget(connection, &request.params)
                    .await
            }
            Some(
                method @ (ClientMethod::CallStart
                | ClientMethod::CallRead
                | ClientMethod::CallScreenSources
                | ClientMethod::CallScreenFrames
                | ClientMethod::CallControl
                | ClientMethod::CallLeave
                | ClientMethod::CallEnd
                | ClientMethod::CallDocument
                | ClientMethod::CallInvite
                | ClientMethod::CallRemove
                | ClientMethod::CallRole),
            ) => {
                self.call_processor()
                    .call_operation(connection, method, &request.params)
                    .await
            }
            Some(
                method @ (ClientMethod::ChannelConnect
                | ClientMethod::ChannelRead
                | ClientMethod::ChannelEdit
                | ClientMethod::ChannelInvite
                | ClientMethod::ChannelSignInKey
                | ClientMethod::ChannelDisconnect
                | ClientMethod::ChannelMessages
                | ClientMethod::ChannelNotes
                | ClientMethod::ChannelCall),
            ) => {
                channel_operations::execute(&self.channels, connection, method, &request.params)
                    .await
            }
            Some(ClientMethod::RoomStatus) => {
                self.collaboration_processor.room_status(&request.params)
            }
            Some(ClientMethod::RoomOpen) => self
                .collaboration_processor
                .room_open(connection, &request.params),
            Some(ClientMethod::RoomSubmit) => {
                self.collaboration_processor.room_submit(&request.params)
            }
            Some(ClientMethod::RoomPresencePublish) => self
                .collaboration_processor
                .room_presence_publish(&request.params),
            Some(ClientMethod::RoomPresenceRead) => self
                .collaboration_processor
                .room_presence_read(&request.params),
            Some(ClientMethod::GitHubSandbox) => {
                let params = decode(&request.params)?;
                let network = self.network_diagnostics.as_ref().map(|d| d.network.clone());
                result(
                    &sandbox::execute(
                        self.github_processor()?.as_ref(),
                        connection,
                        network,
                        params,
                        cancellation,
                    )
                    .await?,
                )
            }
            Some(
                method @ (ClientMethod::GitHubNotificationsList
                | ClientMethod::GitHubManagedSettings
                | ClientMethod::GitHubNotificationRead
                | ClientMethod::GitHubNotificationsRead
                | ClientMethod::GitHubForkCreate
                | ClientMethod::GitHubReviewersRead
                | ClientMethod::GitHubReviewersChange
                | ClientMethod::GitHubReviewCommentEdit
                | ClientMethod::GitHubReviewCommentDelete
                | ClientMethod::GitHubCommitRead
                | ClientMethod::GitHubRepositorySearch
                | ClientMethod::GitHubRepositoryCreate
                | ClientMethod::GitHubRepositoryBranches
                | ClientMethod::GitHubBranchProtection
                | ClientMethod::GitHubShareLink
                | ClientMethod::GitHubRepositoryRead
                | ClientMethod::GitHubIssueList
                | ClientMethod::GitHubIssueRead
                | ClientMethod::GitHubIssueCreate
                | ClientMethod::GitHubIssueUpdate
                | ClientMethod::GitHubCommentList
                | ClientMethod::GitHubCommentCreate
                | ClientMethod::GitHubCommentUpdate
                | ClientMethod::GitHubCommentDelete
                | ClientMethod::GitHubPullRequestList
                | ClientMethod::GitHubPullRequestRead
                | ClientMethod::GitHubPullRequestCreate
                | ClientMethod::GitHubPullRequestUpdate
                | ClientMethod::GitHubPullRequestFiles
                | ClientMethod::GitHubPullRequestReviews
                | ClientMethod::GitHubPullRequestDiff
                | ClientMethod::GitHubRepositoryTree
                | ClientMethod::GitHubRepositoryBlob
                | ClientMethod::GitHubFileRead
                | ClientMethod::GitHubReviewThreads
                | ClientMethod::GitHubReviewThreadRead
                | ClientMethod::GitHubReviewThreadReply
                | ClientMethod::GitHubReviewThreadResolve
                | ClientMethod::GitHubPullRequestReview
                | ClientMethod::GitHubPullRequestMerge
                | ClientMethod::GitHubPullRequestAutoMerge
                | ClientMethod::GitHubPullRequestMarkReady
                | ClientMethod::GitHubPullRequestDisableAutoMerge
                | ClientMethod::GitHubCheckDetails
                | ClientMethod::GitHubCheckLog
                | ClientMethod::GitHubCheckRerun
                | ClientMethod::GitHubChecks
                | ClientMethod::GitHubPullRequestChecks
                | ClientMethod::GitHubLabelsList
                | ClientMethod::GitHubLabelCreate
                | ClientMethod::GitHubLabelUpdate
                | ClientMethod::GitHubAssigneesList),
            ) => {
                github_processor::GitHubRequestProcessor::dispatch(
                    self.github_processor.as_deref(),
                    self.history_store.as_deref(),
                    method,
                    &request.params,
                    cancellation,
                )
                .await
            }
            Some(
                method @ (ClientMethod::GitHubAccountList | ClientMethod::GitHubAccountConnect),
            ) => {
                github_processor::account_request(
                    self.github_accounts.as_ref(),
                    method,
                    &request.params,
                    cancellation,
                )
                .await
            }
            Some(
                method @ (ClientMethod::GitHubSessionPullRequests
                | ClientMethod::GitHubSessionPullRequestAttach
                | ClientMethod::GitHubSessionPullRequestDetach
                | ClientMethod::GitHubSessionIssues
                | ClientMethod::GitHubSessionIssueAttach
                | ClientMethod::GitHubSessionIssueDetach),
            ) => {
                self.session_github_processor()
                    .session_github_references(method, &request.params)
                    .await
            }
            Some(ClientMethod::GitHubCancel) => github_processor::cancel(
                &self.request_scheduler,
                &self.request_cancellations,
                connection,
                &request.params,
            ),
            Some(ClientMethod::IssueConfigure) => {
                self.config_processor()
                    .issue_configure(&request.params)
                    .await
            }
            Some(method @ (ClientMethod::IssueList | ClientMethod::IssueRead)) => {
                issue_operations::IssueRequestProcessor::dispatch(
                    self.issue_processor.as_deref(),
                    method,
                    &request.params,
                    self.github_processor.as_deref(),
                    self.config.as_deref(),
                    cancellation,
                )
                .await
            }
            Some(ClientMethod::IssueReporterRead) => {
                self.issue_reporter_processor().issue_reporter_read()
            }
            Some(ClientMethod::IssueReporterSearch) => {
                self.issue_reporter_processor()
                    .issue_reporter_search(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::IssueReporterSearchCancel) => self
                .issue_reporter_processor()
                .issue_reporter_search_cancel(connection, &request.params),
            Some(ClientMethod::IssueReporterSubmit) => {
                self.issue_reporter_processor()
                    .issue_reporter_submit(&request.params)
                    .await
            }
            Some(ClientMethod::SessionEnvironmentProfileSave) => (|| {
                let params: ash_app_server_protocol::protocol::session::SessionEnvironmentProfileSaveParams = decode(&request.params)?;
                self.session_environments
                    .save_profile(&params.environment_id, &params.variables.0)
                    .map_err(core_error)?;
                result(&())
            })(),
            Some(ClientMethod::SessionEnvironmentProfileRead) => (|| {
                use ash_app_server_protocol::protocol::session::SessionEnvironmentProfileReadParams;
                use ash_app_server_protocol::protocol::session::SessionEnvironmentProfileReadResult;
                use ash_app_server_protocol::protocol::session::SessionEnvironmentVariables;
                let params: SessionEnvironmentProfileReadParams = decode(&request.params)?;
                let variables = self
                    .session_environments
                    .read_profile(&params.environment_id)
                    .map_err(core_error)?;
                result(&SessionEnvironmentProfileReadResult {
                    variables: variables.map(SessionEnvironmentVariables),
                })
            })(),
            Some(ClientMethod::SessionCreate) => {
                self.session_processor()
                    .session_create(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionRuntimeInvoke) => {
                session_runtime_processor::SessionRuntimeRequestProcessor::invoke(
                    self.session_runtimes.as_ref(),
                    &request.params,
                    cancellation,
                )
                .await
            }
            Some(ClientMethod::SessionRuntimeCancel) => self
                .session_runtime_processor()
                .cancel(connection, &request.params),
            Some(ClientMethod::SessionRead) => {
                self.session_processor().session_read(&request.params).await
            }
            Some(ClientMethod::WireLogStart) => {
                let params: ash_app_server_protocol::protocol::diagnostics::WireLogParams =
                    decode(&request.params)?;
                connection.wire_log.lock().unwrap().start(&params)?;
                result(&())
            }
            Some(ClientMethod::WireLogStop) => {
                let params: ash_app_server_protocol::protocol::diagnostics::WireLogParams =
                    decode(&request.params)?;
                connection.wire_log.lock().unwrap().stop(&params)?;
                result(&())
            }
            Some(ClientMethod::WireLogRead) => {
                let params: ash_app_server_protocol::protocol::diagnostics::WireLogReadParams =
                    decode(&request.params)?;
                result(
                    &connection
                        .wire_log
                        .lock()
                        .unwrap()
                        .read(connection.connection_id, &params)?,
                )
            }
            Some(ClientMethod::SessionTraceRead) => {
                self.session_processor()
                    .session_trace_read(&request.params)
                    .await
            }
            Some(ClientMethod::SessionDebugLogsCollect) => {
                let params: ash_app_server_protocol::protocol::diagnostics::AgentHostDebugLogsParams =
                    decode(&request.params)?;
                self.threads
                    .read_session_catalog(&params.session_id)
                    .await
                    .map_err(core_error)?
                    .ok_or_else(|| {
                        RpcError::new(-32011, AppServerErrorName::CoreOperationFailed)
                    })?;
                self.diagnostics_processor()
                    .collect_debug_logs(connection, cancellation)
            }
            Some(ClientMethod::SessionTraceDiagnosticsRead) => {
                self.session_processor()
                    .session_trace_diagnostics_read(&request.params)
                    .await
            }
            Some(ClientMethod::SessionTracePayloadRead) => {
                self.session_processor()
                    .session_trace_payload_read(&request.params)
                    .await
            }
            Some(ClientMethod::SessionTraceGraphRead) => {
                self.session_processor()
                    .session_trace_graph_read(&request.params)
                    .await
            }
            Some(ClientMethod::SessionCatalogRead) => {
                self.session_processor()
                    .session_catalog_read(&request.params)
                    .await
            }
            Some(ClientMethod::MessageCheckpoints) => {
                self.agent_processor()
                    .message_checkpoints(&request.params)
                    .await
            }
            Some(ClientMethod::VoiceHistoryRead) => {
                self.session_processor()
                    .voice_history_read(&request.params)
                    .await
            }
            Some(ClientMethod::ThreadHistoryState) => {
                self.agent_processor()
                    .thread_history_state(&request.params)
                    .await
            }
            Some(ClientMethod::AgentRead) => {
                self.session_processor().agent_read(&request.params).await
            }
            Some(ClientMethod::AgentRoleList) => self.session_processor().agent_roles_list(),
            Some(ClientMethod::AgentRoleCatalog) => self.session_processor().agent_role_catalog(),
            Some(ClientMethod::AgentRoleUserCreate) => self
                .session_processor()
                .agent_role_user_create(connection, &request.params),
            Some(ClientMethod::AgentRoleUserUpdate) => self
                .session_processor()
                .agent_role_user_update(connection, &request.params),
            Some(ClientMethod::AgentRoleUserDelete) => {
                self.agent_role_user_delete(connection, &request.params)
                    .await
            }
            Some(ClientMethod::AgentCapabilitiesRead) => {
                self.agent_processor().agent_capabilities_read(connection)
            }
            Some(ClientMethod::AgentToolsRead) => {
                self.agent_tools_read(connection, &request.params).await
            }
            Some(ClientMethod::SessionUsageBySession) => {
                self.session_processor()
                    .usage_by_session(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionUsageClear) => {
                self.session_processor()
                    .clear_usage(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionUsage) => {
                self.session_processor()
                    .session_usage(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionList) => {
                self.session_processor()
                    .session_list(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionCatalogSubscribe) => {
                self.session_processor()
                    .session_catalog_subscribe(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionCatalogUnsubscribe) => self
                .session_processor()
                .session_catalog_unsubscribe(connection),
            Some(ClientMethod::SessionSubscribe) => {
                self.session_processor()
                    .session_subscribe(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionActivityTitle) => {
                self.agent_processor()
                    .activity_title(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::SessionRequest) => {
                Box::pin(
                    self.agent_processor()
                        .session_request(connection, &request.params),
                )
                .await
            }
            Some(ClientMethod::SessionUnsubscribe) => {
                self.session_processor()
                    .session_unsubscribe(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ContextRead) => {
                self.agent_processor()
                    .context_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionThreadRead) => {
                self.agent_processor()
                    .session_thread_read(&request.params)
                    .await
            }
            Some(ClientMethod::ToolResultTextRead) => {
                self.agent_processor()
                    .tool_result_text_read(&request.params)
                    .await
            }
            Some(ClientMethod::ThreadGoalGet) => {
                self.agent_processor()
                    .thread_goal_get(&request.params)
                    .await
            }
            Some(ClientMethod::ThreadGoalSet) => {
                self.agent_processor()
                    .thread_goal_set(&request.params)
                    .await
            }
            Some(ClientMethod::ThreadGoalClear) => {
                self.agent_processor()
                    .thread_goal_clear(&request.params)
                    .await
            }
            Some(ClientMethod::SessionThreadSubscribe) => {
                self.agent_processor()
                    .session_thread_subscribe(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SessionThreadUnsubscribe) => {
                self.agent_processor()
                    .session_thread_unsubscribe(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesList) => {
                self.git_turn_changes_processor()
                    .turn_changes_list(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesSummary) => {
                self.git_turn_changes_processor()
                    .turn_changes_summary(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesSummaryFile) => {
                self.git_turn_changes_processor()
                    .turn_changes_summary_file(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesRead) => {
                self.git_turn_changes_processor()
                    .turn_changes_read(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesReadFile) => {
                self.git_turn_changes_processor()
                    .turn_changes_read_file(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesGenerateMessage) => {
                self.git_turn_changes_processor()
                    .turn_changes_generate_message(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesUpdateDraft) => {
                self.git_turn_changes_processor()
                    .turn_changes_update_draft(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesPrepareCommit) => {
                self.git_turn_changes_processor()
                    .turn_changes_prepare_commit(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesReadCommit) => {
                self.git_turn_changes_processor()
                    .turn_changes_read_commit(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesReadCommitFile) => {
                self.git_turn_changes_processor()
                    .turn_changes_read_commit_file(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesCommit) => {
                self.git_turn_changes_processor()
                    .turn_changes_commit(&request.params)
                    .await
            }
            Some(ClientMethod::TurnChangesDiscardThread) => {
                self.git_turn_changes_processor()
                    .turn_changes_discard_thread(&request.params)
                    .await
            }
            Some(ClientMethod::ProjectList) => {
                connection
                    .project_reads
                    .read(read_batch, &request.params, async || {
                        self.project_processor()
                            .project_list(connection, &request.params)
                            .await
                    })
                    .await
            }
            Some(ClientMethod::ExtensionItems) => {
                self.queue_processor()
                    .extension_items(&request.params)
                    .await
            }
            Some(ClientMethod::QueueEdit) => {
                self.queue_processor()
                    .queue_edit(connection, &request.params)
                    .await
            }
            Some(ClientMethod::QueueEnqueue) => {
                self.queue_processor()
                    .queue_enqueue(connection, &request.params)
                    .await
            }
            Some(ClientMethod::QueueList) => {
                self.queue_processor().queue_list(&request.params).await
            }
            Some(ClientMethod::QueueCancel) => {
                self.queue_processor().queue_cancel(&request.params).await
            }
            Some(
                method @ (ClientMethod::TaskSnapshotInfo
                | ClientMethod::TaskReceive
                | ClientMethod::TaskRead),
            ) => {
                self.task_delivery_processor()
                    .task_delivery_request(method, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::NetworkRead) => self.network_processor().network_read().await,
            Some(ClientMethod::SpeechInstructionsRead) => speech_instructions::request(
                self.home.as_deref(),
                connection,
                speech_instructions::Operation::Read,
                &request.params,
            ),
            Some(ClientMethod::SpeechInstructionsWrite) => speech_instructions::request(
                self.home.as_deref(),
                connection,
                speech_instructions::Operation::Write,
                &request.params,
            ),
            Some(ClientMethod::NetworkHttpConfigure) => {
                self.network_processor()
                    .network_http_configure(&request.params)
                    .await
            }
            Some(ClientMethod::NetworkDiagnosticsRun) => {
                self.network_processor()
                    .network_diagnostics_run(cancellation)
                    .await
            }
            Some(ClientMethod::DiagnosticsRead) => self.diagnostics_processor().diagnostics_read(),
            Some(ClientMethod::FeedbackPrepare) => self
                .diagnostics_processor()
                .feedback_prepare(connection, &request.params),
            Some(ClientMethod::FeedbackUpload) => {
                self.diagnostics_processor()
                    .feedback_upload(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::MemoryDiagnosticsStart) => self
                .memory_diagnostics_processor
                .start(connection, &request.params),
            Some(ClientMethod::MemoryDiagnosticsRead) => self
                .memory_diagnostics_processor
                .read(connection, &request.params),
            Some(ClientMethod::MemoryDiagnosticsStop) => self
                .memory_diagnostics_processor
                .stop(connection, &request.params),
            Some(ClientMethod::MemoryDiagnosticsSubmit) => self
                .memory_diagnostics_processor
                .submit(connection, &request.params),
            Some(ClientMethod::MemoryDiagnosticsExport) => self
                .memory_diagnostics_processor
                .export(connection, &request.params),
            Some(ClientMethod::MemoryCitationRead) => {
                self.memories_processor()
                    .memory_citation_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::MemoryPolicyRead) => {
                self.memories_processor()
                    .memory_policy_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::MemoryPolicyUpdate) => {
                self.memories_processor()
                    .memory_policy_update(connection, &request.params)
                    .await
            }
            Some(ClientMethod::MemoryScopes) => {
                self.memories_processor()
                    .memory_scopes(connection, &request.params)
                    .await
            }
            Some(ClientMethod::MemoryUpdate) => {
                self.memories_processor()
                    .memory_update(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::MemoryAdd) => {
                self.memories_processor()
                    .memory_add(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::MemoryList) => {
                self.memories_processor()
                    .memory_list(connection, &request.params)
                    .await
            }
            Some(ClientMethod::MemoryRead) => {
                self.memories_processor()
                    .memory_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::MemorySearch) => {
                self.memories_processor()
                    .memory_search(connection, &request.params)
                    .await
            }
            Some(ClientMethod::MemoryDelete) => {
                self.memories_processor()
                    .memory_delete(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SymphonyRead) => self.symphony_processor().symphony_read().await,
            Some(ClientMethod::SymphonySubmit) => {
                self.symphony_processor()
                    .symphony_submit(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::SymphonyPublish) => {
                self.symphony_processor()
                    .symphony_publish(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::SymphonyIssueRead) => {
                self.symphony_processor()
                    .symphony_issue_read(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::SymphonyIssueUpdate) => {
                self.symphony_processor()
                    .symphony_issue_update(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::SymphonyControl) => {
                self.symphony_processor().symphony_control(connection, &request.params)
            }
            Some(ClientMethod::SymphonyIssueSettingsUpdate) => {
                self.symphony_processor()
                    .symphony_update_issue_settings(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SymphonyEnable) => self
                .symphony_processor()
                .symphony_enable(connection, &request.params),
            Some(ClientMethod::SymphonyPull) => self
                .symphony_processor()
                .symphony_pull(connection, &request.params),
            Some(ClientMethod::SymphonyMessages) => {
                self.symphony_processor()
                    .symphony_messages(&request.params)
                    .await
            }
            Some(ClientMethod::SymphonyProjectList) => self
                .symphony_project_processor()
                .list(connection, &request.params),
            Some(ClientMethod::SymphonyProjectRead) => self
                .symphony_project_processor()
                .read(connection, &request.params),
            Some(ClientMethod::SymphonyProjectCreate) => {
                self.symphony_project_processor()
                    .create(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SymphonyProjectUpdate) => {
                self.symphony_project_processor()
                    .update(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SymphonyProjectDelete) => self
                .symphony_project_processor()
                .delete(connection, &request.params),
            Some(ClientMethod::SymphonyProjectTeamEnsure) => {
                self.symphony_project_processor()
                    .ensure_team(connection, &request.params)
                    .await
            }
            Some(ClientMethod::SymphonyProjectBotRemove) => {
                self.symphony_project_processor()
                    .remove_bot(connection, &request.params)
                    .await
            }
            Some(ClientMethod::MessageHistoryAppend) => {
                self.message_history_processor
                    .append(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::MessageHistoryRead) => {
                self.message_history_processor
                    .read(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::MessageHistoryClear) => {
                self.message_history_processor
                    .clear(connection.authority)
                    .await
            }
            Some(ClientMethod::AutomationList) => {
                let scope = if request.params.is_null() {
                    ash_automation::AutomationScope::CodeOnly
                } else {
                    let params: ash_app_server_protocol::protocol::automation::AutomationListParams = decode(&request.params)?;
                    if params.include_chat == Some(true) {
                        connection.schedule_scope(params.include_workflows == Some(true))
                    } else {
                        ash_automation::AutomationScope::CodeOnly
                    }
                };
                self.automation_processor.automation_list(scope).await
            }
            Some(ClientMethod::AutomationPreview) => self
                .automation_processor
                .automation_preview(&request.params),
            Some(ClientMethod::AutomationWrite) => {
                let params: ash_app_server_protocol::protocol::automation::AutomationWriteParams =
                    decode(&request.params)?;
                let workflow = matches!(params.definition.session, ash_protocol::AutomationSession::Workflow { .. });
                let scope = connection.schedule_scope(workflow);
                if workflow && params.status == ash_protocol::AutomationStatus::Enabled {
                    Box::pin(self.validate_workflow_schedule(connection, &params.definition)).await?;
                }
                if params.definition.project_id.is_some()
                    && !connection.allows_product_host_capabilities()
                {
                    return Err(RpcError::new(
                        -32073,
                        AppServerErrorName::PermissionRequired,
                    ));
                }
                if params.status == ash_protocol::AutomationStatus::Enabled
                    && !self
                        .artifact_binding_is_current(&params.definition)
                        .await
                        .map_err(|message| core_error(core_api::CoreError::Execution(message)))?
                {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                let response = self
                    .automation_processor
                    .automation_write(params, scope)
                    .await?;
                Box::pin(self.advance_stopping_automations()).await?;
                Ok(response)
            }
            Some(ClientMethod::AutomationDelete) => {
                let params: ash_app_server_protocol::protocol::automation::AutomationDeleteParams =
                    decode(&request.params)?;
                let scope = connection.schedule_scope(params.include_workflows == Some(true));
                self.automation_processor
                    .automation_delete(params, scope)
                    .await
            }
            Some(ClientMethod::AutomationRun) => {
                let params: ash_app_server_protocol::protocol::automation::AutomationRunParams =
                    decode(&request.params)?;
                let scope = connection.schedule_scope(params.include_workflows == Some(true));
                self.automation_processor
                    .automation_run(params, scope)
                    .await
            }
            Some(ClientMethod::AutomationRunRead) => {
                let params: ash_app_server_protocol::protocol::automation::AutomationRunReadParams =
                    decode(&request.params)?;
                let scope = connection.schedule_scope(params.include_workflows == Some(true));
                self.automation_processor
                    .automation_run_read(params, scope)
                    .await
            }
            Some(ClientMethod::AutomationRuns) => {
                let params: ash_app_server_protocol::protocol::automation::AutomationRunsParams =
                    decode(&request.params)?;
                let scope = connection.schedule_scope(params.include_workflows == Some(true));
                self.automation_processor
                    .automation_runs(params, scope)
                    .await
            }
            Some(ClientMethod::AutomationStop) => {
                let params: ash_app_server_protocol::protocol::automation::AutomationStopParams =
                    decode(&request.params)?;
                let scope = connection.schedule_scope(params.include_workflows == Some(true));
                let response = self
                    .automation_processor
                    .automation_stop(params, scope)
                    .await?;
                Box::pin(self.advance_stopping_automations()).await?;
                Ok(response)
            }
            Some(ClientMethod::ProjectRead) => {
                self.project_processor()
                    .project_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectCreate) => {
                self.project_processor()
                    .project_create(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectDetailsUpdate) => {
                self.project_processor()
                    .project_details_update(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectTeamEnsure) => {
                self.project_processor()
                    .project_team_ensure(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectBotRemove) => {
                self.project_processor()
                    .project_bot_remove(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectAppearanceUpdate) => {
                self.project_processor()
                    .project_appearance_update(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectRootAdd) => {
                self.project_processor()
                    .project_root_add(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectRootUpdate) => {
                self.project_processor()
                    .project_root_update(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectRootRemove) => {
                self.project_processor()
                    .project_root_remove(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectSessionLink) => {
                self.project_processor()
                    .project_session_link(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectSessionUnlink) => {
                self.project_processor()
                    .project_session_unlink(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectConversationMembership) => {
                self.project_processor()
                    .project_conversation_membership(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectArchive) => {
                self.project_processor()
                    .project_archive(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectRestore) => {
                self.project_processor()
                    .project_restore(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ProjectDelete) => {
                self.project_processor()
                    .project_delete(connection, &request.params)
                    .await
            }
            Some(ClientMethod::WorkflowStep) => Box::pin(self.workflow_step(connection, &request.params)).await,
            Some(ClientMethod::WorkflowDispatch) => Box::pin(self.dispatch_workflow(connection, &request.params, cancellation)).await,
            Some(ClientMethod::WorkflowActivity) => self.workflow_activity(connection, &request.params).await,
            Some(ClientMethod::WorkflowDismiss) => self.dismiss_workflow(connection, &request.params).await,
            Some(ClientMethod::WorkflowList) => self.workflow_processor().list(connection, &request.params).await,
            Some(ClientMethod::WorkflowWrite) => self.workflow_processor().write(connection, &request.params).await,
            Some(ClientMethod::TeamList) => {
                self.team_processor()
                    .team_list(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TeamRead) => {
                self.team_processor()
                    .team_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TeamCommand) => {
                self.team_processor()
                    .team_command(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TeamRunStart) => {
                Box::pin(
                    self.team_processor()
                        .team_run_start(connection, &request.params),
                )
                .await
            }
            Some(ClientMethod::TeamRunAttach) => {
                self.team_processor()
                    .team_run_attach(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TeamRunRead) => {
                self.team_processor()
                    .team_run_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TeamRunList) => {
                self.team_processor()
                    .team_run_list(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TeamMessagePost) => {
                self.team_processor()
                    .team_message_post(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TeamMessageList) => {
                self.team_processor()
                    .team_message_list(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ConfigRead) => match read_batch {
                Some(request_dispatch::ReadBatch::Config(batch, slots)) => {
                    return connection
                        .config_reads
                        .read(batch, slots, async || {
                            self.config_processor().config_read().await
                        })
                        .await.map(Reply::Shared);
                }
                _ => self.config_processor().config_read().await,
            },
            Some(ClientMethod::ApprovalEnvironmentRead) => {
                self.approval_environment_processor()
                    .approval_environment_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ApprovalEnvironmentScan) => {
                self.approval_environment_processor()
                    .approval_environment_scan(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::ApprovalEnvironmentSave) => {
                self.approval_environment_processor()
                    .approval_environment_save(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ApprovalEnvironmentCancel) => self
                .approval_environment_processor()
                .approval_environment_cancel(connection, &request.params),
            Some(ClientMethod::AccountRead) => self.account_processor().account_read().await,
            Some(ClientMethod::AccountRateLimitsRead) => {
                self.account_processor()
                    .account_rate_limits_read(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::AccountLoginStart) => {
                self.account_processor()
                    .account_login_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::AccountLoginCancel) => {
                self.account_processor()
                    .account_login_cancel(connection, &request.params)
                    .await
            }
            Some(ClientMethod::AccountLogout) => {
                self.account_processor()
                    .account_logout(&request.params)
                    .await
            }
            Some(ClientMethod::ConnectorList) => self.connector_processor.connector_list().await,
            Some(ClientMethod::ConnectorApiTokenConnect) => self
                .connector_processor
                .connector_api_token_connect(std::mem::take(&mut request.params)),
            Some(ClientMethod::ConnectorOAuthStart) => {
                self.connector_processor
                    .connector_oauth_start(&request.params)
                    .await
            }
            Some(ClientMethod::ConnectorOAuthComplete) => {
                self.connector_processor
                    .connector_oauth_complete(std::mem::take(&mut request.params))
                    .await
            }
            Some(ClientMethod::ConnectorOAuthCancel) => self
                .connector_processor
                .connector_oauth_cancel(&request.params),
            Some(ClientMethod::ConnectorDeviceOAuthStart) => {
                self.connector_processor
                    .connector_device_oauth_start(&request.params)
                    .await
            }
            Some(ClientMethod::ConnectorDeviceOAuthPoll) => {
                self.connector_processor
                    .connector_device_oauth_poll(&request.params)
                    .await
            }
            Some(ClientMethod::ConnectorDeviceOAuthCancel) => self
                .connector_processor
                .connector_device_oauth_cancel(&request.params),
            Some(ClientMethod::ConnectorOAuthRefresh) => {
                self.connector_processor
                    .connector_oauth_refresh(&request.params)
                    .await
            }
            Some(ClientMethod::ConnectorOAuthRevoke) => {
                self.connector_processor
                    .connector_oauth_revoke(&request.params)
                    .await
            }
            Some(ClientMethod::ConnectorSetEnabled) => self
                .connector_processor
                .connector_set_enabled(&request.params),
            Some(ClientMethod::ConnectorDisconnect) => self
                .connector_processor
                .connector_disconnect(&request.params),
            Some(ClientMethod::ConnectorCredentialCleanupRetry) => self
                .connector_processor
                .connector_credential_cleanup_retry(&request.params),
            Some(ClientMethod::PluginList) => self.plugin_processor().plugin_list(),
            Some(ClientMethod::PluginInstallLocal) => self
                .plugin_processor()
                .plugin_install_local(&request.params),
            Some(
                method @ (ClientMethod::PluginInstallArchive | ClientMethod::PluginExportArchive),
            ) => {
                if !connection.allows_extension_source_configuration() {
                    return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
                }
                if method == ClientMethod::PluginInstallArchive {
                    self.plugin_processor()
                        .plugin_install_archive(&request.params, |archive| {
                            self.extension_packages_processor().install_offline(archive)
                        })
                } else {
                    self.plugin_processor()
                        .plugin_export_archive(&request.params, self.plugins_manager.as_deref())
                }
            }
            Some(ClientMethod::ExtensionsSources) => self
                .extension_packages_processor()
                .extension_sources(&request.params),
            Some(ClientMethod::ExtensionsUpdates) => self
                .extension_packages_processor()
                .extension_updates(connection, &request.params),
            Some(
                ClientMethod::ExtensionsSetUpdatePolicy | ClientMethod::ExtensionsCheckUpdates,
            ) => {
                if !connection.allows_extension_source_configuration() {
                    return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
                }
                if client_method(&request.method) == Some(ClientMethod::ExtensionsSetUpdatePolicy) {
                    self.extension_packages_processor()
                        .extension_update_policy(connection, &request.params)
                } else {
                    self.extension_packages_processor()
                        .extension_check_updates(connection, &request.params)
                }
            }
            Some(ClientMethod::ExtensionsAddSource | ClientMethod::ExtensionsSetSourceEnabled) => {
                if !connection.allows_extension_source_configuration() {
                    return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
                }
                if client_method(&request.method) == Some(ClientMethod::ExtensionsAddSource) {
                    self.extension_packages_processor()
                        .extension_source_add(&request.params)
                } else {
                    self.extension_packages_processor()
                        .extension_source_set_enabled(&request.params)
                }
            }
            Some(ClientMethod::ExtensionsRecommendationEnvironment) => self
                .extension_packages_processor()
                .extension_recommendations_environment(&request.params),
            Some(ClientMethod::ExtensionsLookup) => self
                .extension_packages_processor()
                .extension_packages_lookup(&request.params),
            Some(ClientMethod::ExtensionsSearch) => self
                .extension_packages_processor()
                .extension_packages_search(&request.params),
            Some(ClientMethod::ExtensionsSearchPage) => self
                .extension_packages_processor()
                .extension_packages_search_page(&request.params),
            Some(ClientMethod::ExtensionsIcon) => self
                .extension_packages_processor()
                .extension_packages_icon(&request.params),
            Some(ClientMethod::ExtensionsGet) => self
                .extension_packages_processor()
                .extension_packages_get(&request.params),
            Some(ClientMethod::ExtensionsDownload) => self
                .extension_packages_processor()
                .extension_packages_download(&request.params),
            Some(ClientMethod::ExtensionsInstall) => self
                .extension_packages_processor()
                .extension_packages_install(&request.params),
            Some(ClientMethod::ExtensionsUpdate) => self
                .extension_packages_processor()
                .extension_packages_update(&request.params),
            Some(ClientMethod::ExtensionsUninstall) => self
                .extension_packages_processor()
                .extension_packages_uninstall(&request.params),
            Some(ClientMethod::ExtensionsListInstalled) => self
                .extension_packages_processor()
                .extension_packages_list_installed(&request.params),
            Some(
                ClientMethod::ExtensionsEditorExtensions
                | ClientMethod::ExtensionsSetEditorExtensionPolicy,
            ) => {
                if !connection.allows_product_host_capabilities() {
                    return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
                }
                if client_method(&request.method) == Some(ClientMethod::ExtensionsEditorExtensions)
                {
                    self.extension_packages_processor()
                        .extension_packages_editor_extensions(&request.params)
                } else {
                    self.extension_packages_processor()
                        .extension_packages_set_editor_extension_policy(&request.params)
                        .await
                }
            }
            Some(ClientMethod::ExtensionsAcquireCapability) => self
                .extension_packages_processor()
                .extension_packages_acquire_capability(connection, &request.params),
            Some(
                method @ (ClientMethod::ExtensionsBuiltInProviders
                | ClientMethod::ExtensionsToolDetails),
            ) => {
                // Authenticated Browser clients may inspect shared provider state without
                // receiving the product host's authority to change it.
                if !connection.allows_product_host_capabilities()
                    && connection.authority != ConnectionAuthority::Browser
                {
                    return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
                }
                let processor = self.extension_packages_processor();
                if method == ClientMethod::ExtensionsToolDetails {
                    processor.extension_packages_tool_details(&request.params)
                } else {
                    processor.extension_packages_built_in_providers(connection, &request.params)
                }
            }
            Some(ClientMethod::ExtensionsSetToolPermission) => {
                if !connection.allows_product_host_capabilities() {
                    return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
                }
                self.extension_packages_processor()
                    .extension_packages_set_tool_permission(connection, &request.params)
            }
            Some(ClientMethod::ExtensionsSetBuiltInProviderEnablement) => {
                if !connection.allows_product_host_capabilities() {
                    return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotOwner));
                }
                self.extension_packages_processor()
                    .extension_packages_set_built_in_provider_enablement(
                        connection,
                        &request.params,
                    )
                    .await
            }
            Some(ClientMethod::ExtensionsReleaseCapability) => self
                .extension_packages_processor()
                .extension_packages_release_capability(connection, &request.params),
            Some(ClientMethod::ExtensionsOpenResource) => self
                .extension_packages_processor()
                .extension_packages_open_resource(connection, &request.params),
            Some(ClientMethod::PluginEnable) => {
                self.plugin_processor().plugin_enable(&request.params)
            }
            Some(ClientMethod::PluginDisable) => {
                self.plugin_processor().plugin_disable(&request.params)
            }
            Some(ClientMethod::PluginGrant) => {
                self.plugin_processor().plugin_grant(&request.params)
            }
            Some(ClientMethod::PluginRevokeGrant) => {
                self.plugin_processor().plugin_revoke_grant(&request.params)
            }
            Some(ClientMethod::PluginUninstall) => {
                self.plugin_processor().plugin_uninstall(&request.params)
            }
            Some(ClientMethod::ModelList) => {
                self.models_processor().model_list(&request.params).await
            }
            Some(ClientMethod::ModelAvailability) => {
                self.models_processor()
                    .model_availability(&request.params)
                    .await
            }
            Some(ClientMethod::ModelPreferencesUpdate) => {
                self.models_processor()
                    .model_preferences_update(&request.params)
                    .await
            }
            Some(ClientMethod::ProviderModelsList) => {
                self.models_processor()
                    .provider_models_list(&request.params)
                    .await
            }
            Some(ClientMethod::ProviderProbe) => {
                self.provider_processor()
                    .provider_probe(std::mem::take(&mut request.params))
                    .await
            }
            Some(ClientMethod::ProviderList) => self.provider_processor().provider_list().await,
            Some(ClientMethod::ProviderSubscriptionQuotaRead) => {
                self.provider_processor()
                    .provider_subscription_quota_read(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::ProviderSubscriptionReuseSet) => {
                self.provider_processor()
                    .provider_subscription_reuse_set(&request.params)
                    .await
            }
            Some(ClientMethod::SecretsStatus) => {
                self.secret_processor.secrets_status(&request.params)
            }
            Some(ClientMethod::SecretsAuthorize) => {
                self.secret_storage_recovery_response(
                    self.secret_processor.secrets_authorize(&request.params)?,
                )
                .await
            }
            Some(ClientMethod::SecretsStorageModeSet) => {
                self.secret_storage_recovery_response(
                    self.secret_processor
                        .secrets_storage_mode_set(&request.params)?,
                )
                .await
            }
            Some(ClientMethod::ProviderApiKeySet) => self
                .provider_processor()
                .provider_api_key_set(std::mem::take(&mut request.params)),
            Some(ClientMethod::ProviderApiKeyRemove) => self
                .provider_processor()
                .provider_api_key_remove(std::mem::take(&mut request.params)),
            Some(ClientMethod::ConfigUpdate) => {
                self.config_processor().config_update(&request.params).await
            }
            Some(ClientMethod::ExecPolicyRuleUpsert) => {
                self.config_processor()
                    .exec_policy_rule_upsert(&request.params)
                    .await
            }
            Some(ClientMethod::ExecPolicyRuleRemove) => {
                self.config_processor()
                    .exec_policy_rule_remove(&request.params)
                    .await
            }
            Some(ClientMethod::SettingsSearch) => {
                self.settings_search
                    .search(
                        &request.params,
                        self.config.as_deref(),
                        self.semantic_model_provider.as_ref(),
                        cancellation,
                    )
                    .await
            }
            Some(ClientMethod::ToolSearchConfigure) => {
                self.config_processor()
                    .tool_search_configure(&request.params)
                    .await
            }
            Some(ClientMethod::CommitMessageAuthorize) => {
                self.config_processor()
                    .commit_message_authorize(&request.params)
                    .await
            }
            Some(ClientMethod::CommitMessageRevoke) => {
                self.config_processor()
                    .commit_message_revoke(&request.params)
                    .await
            }
            Some(ClientMethod::LanguageServerConfigure) => {
                self.config_processor()
                    .language_server_configure(&request.params)
                    .await
            }
            Some(ClientMethod::LanguageServerSetEnabled) => {
                self.config_processor()
                    .language_server_set_enabled(&request.params)
                    .await
            }
            Some(ClientMethod::LanguageServerRemove) => {
                self.config_processor()
                    .language_server_remove(&request.params)
                    .await
            }
            Some(ClientMethod::ProviderConfigure) => {
                self.config_processor()
                    .provider_configure(&request.params)
                    .await
            }
            Some(ClientMethod::ProviderRemove) => {
                self.config_processor()
                    .provider_remove(&request.params)
                    .await
            }
            Some(ClientMethod::McpServerUpsert) => {
                self.config_processor()
                    .mcp_server_upsert(&request.params)
                    .await
            }
            Some(ClientMethod::McpServerRemove) => {
                self.config_processor()
                    .mcp_server_remove(&request.params)
                    .await
            }
            Some(ClientMethod::McpServerSetEnablement) => {
                self.config_processor()
                    .mcp_server_set_enablement(&request.params)
                    .await
            }
            Some(ClientMethod::McpChatProvider) => {
                self.mcp_processor().chat_provider(&request.params).await
            }
            Some(ClientMethod::McpServerStatus) => self.mcp_processor().mcp_server_status().await,
            Some(ClientMethod::SessionMcpServersRead) => {
                let params: ash_app_server_protocol::protocol::mcp::SessionMcpServersParams =
                    decode(&request.params)?;
                self.session_mcp_servers(&params.session_id, None).await
            }
            Some(ClientMethod::SessionMcpServerEnablementSet) => {
                let params: ash_app_server_protocol::protocol::mcp::SessionMcpServerEnablementParams = decode(&request.params)?;
                self.session_mcp_servers(
                    &params.session_id,
                    Some((&params.server_id, params.enabled)),
                )
                .await
            }
            Some(ClientMethod::McpServerConnect) => {
                self.mcp_processor()
                    .mcp_server_connect(&request.params)
                    .await
            }
            Some(ClientMethod::McpServerDisconnect) => {
                self.mcp_processor()
                    .mcp_server_disconnect(&request.params)
                    .await
            }
            Some(ClientMethod::McpOAuthStart) => {
                self.mcp_processor()
                    .mcp_oauth_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::McpOAuthComplete) => {
                self.mcp_processor()
                    .mcp_oauth_complete(connection, std::mem::take(&mut request.params))
                    .await
            }
            Some(ClientMethod::McpOAuthCancel) => self
                .mcp_processor()
                .mcp_oauth_cancel(connection, &request.params),
            Some(ClientMethod::McpOAuthLogout) => {
                self.mcp_processor().mcp_oauth_logout(&request.params).await
            }
            Some(ClientMethod::McpOAuthRefresh) => {
                self.mcp_processor()
                    .mcp_oauth_refresh(&request.params)
                    .await
            }
            Some(ClientMethod::McpOAuthRevoke) => {
                self.mcp_processor().mcp_oauth_revoke(&request.params).await
            }
            Some(ClientMethod::SkillSourceAdd) => {
                self.config_processor()
                    .skill_source_add(&request.params)
                    .await
            }
            Some(ClientMethod::SkillSourceRemove) => {
                self.config_processor()
                    .skill_source_remove(&request.params)
                    .await
            }
            Some(ClientMethod::SkillSourceSetEnablement) => {
                self.config_processor()
                    .skill_source_set_enablement(&request.params)
                    .await
            }
            Some(ClientMethod::PluginRequestUpsert) => {
                self.extension_config_processor()
                    .plugin_request_upsert(&request.params)
                    .await
            }
            Some(ClientMethod::PluginRequestRemove) => {
                self.extension_config_processor()
                    .plugin_request_remove(&request.params)
                    .await
            }
            Some(ClientMethod::PluginRequestSetEnablement) => {
                self.extension_config_processor()
                    .plugin_request_set_enablement(&request.params)
                    .await
            }
            Some(ClientMethod::AgentToolsList) => {
                let _: ash_app_server_protocol::protocol::config::AgentToolsListParams =
                    decode(&request.params)?;
                self.agent_tools(connection, None).await
            }
            Some(ClientMethod::AgentToolsUpdate) => {
                self.agent_tools(connection, Some(decode(&request.params)?))
                    .await
            }
            Some(ClientMethod::HookList) => {
                self.extension_config_processor()
                    .hook_list(&request.params)
                    .await
            }
            Some(ClientMethod::HookUpsert) => {
                self.extension_config_processor()
                    .hook_upsert(&request.params)
                    .await
            }
            Some(ClientMethod::HookRemove) => {
                self.extension_config_processor()
                    .hook_remove(&request.params)
                    .await
            }
            Some(ClientMethod::HookSetEnablement) => {
                self.extension_config_processor()
                    .hook_set_enablement(&request.params)
                    .await
            }
            Some(ClientMethod::ProjectHookSetEnablement) => {
                self.extension_config_processor()
                    .project_hook_set_enablement(&request.params)
                    .await
            }
            Some(ClientMethod::HookEventSetEnablement) => {
                self.extension_config_processor()
                    .hook_event_set_enablement(&request.params)
                    .await
            }
            Some(ClientMethod::ProjectHookEventSetEnablement) => {
                self.extension_config_processor()
                    .project_hook_event_set_enablement(&request.params)
                    .await
            }
            Some(ClientMethod::InstructionImportPreview) => {
                self.instruction_import_processor()
                    .instruction_import_preview(&request.params)
                    .await
            }
            Some(ClientMethod::InstructionImport) => {
                self.instruction_import_processor()
                    .instruction_import(&request.params)
                    .await
            }
            Some(ClientMethod::InstructionList) => self
                .instruction_processor()
                .instruction_list(&request.params),
            Some(ClientMethod::SkillList) => self.skill_processor().skill_list(&request.params),
            Some(ClientMethod::SkillSetEnablement) => {
                self.skill_processor().skill_set_enablement(&request.params)
            }
            Some(ClientMethod::SkillResourceOpen) => self
                .skill_processor()
                .skill_resource_open(connection, &request.params),
            Some(ClientMethod::ExtensionList) => {
                self.extension_processor().extension_list(&request.params)
            }
            Some(ClientMethod::ExtensionResourceOpen) => self
                .extension_processor()
                .extension_resource_open(connection, &request.params),
            Some(ClientMethod::ExtensionColorThemeRead) => self
                .extension_processor()
                .extension_color_theme_read(&request.params),
            Some(ClientMethod::ExtensionHostActivate) => {
                self.extension_host_processor()
                    .extension_host_activate(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ExtensionHostStart) => {
                self.extension_host_processor()
                    .extension_host_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ExtensionHostList) => self
                .extension_host_processor()
                .extension_host_list(connection),
            Some(ClientMethod::ExtensionHostReconcile) => {
                self.extension_host_processor()
                    .extension_host_reconcile(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ExtensionHostInvokeStart) => {
                self.extension_host_processor()
                    .extension_host_invoke_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ExtensionHostInvokeRead) => self
                .extension_host_processor()
                .extension_host_invoke_read(connection, &request.params),
            Some(ClientMethod::ExtensionHostInvokeCancel) => self
                .extension_host_processor()
                .extension_host_invoke_cancel(connection, &request.params),
            Some(ClientMethod::AssetCatalog) => {
                self.asset_processor.asset_catalog(&request.params).await
            }
            Some(ClientMethod::AssetCatalogUpdate) => {
                self.asset_processor
                    .asset_catalog_update(&request.params)
                    .await
            }
            Some(ClientMethod::AssetCollectionCreate) => {
                self.asset_processor
                    .asset_collection_create(&request.params)
                    .await
            }
            Some(ClientMethod::AssetCollectionDelete) => {
                self.asset_processor
                    .asset_collection_delete(&request.params)
                    .await
            }
            Some(ClientMethod::AssetImportStart) => self
                .asset_processor
                .asset_import_start(connection, &request.params),
            Some(ClientMethod::AssetImportWrite) => self
                .asset_processor
                .asset_import_write(connection, &request.params),
            Some(ClientMethod::AssetImportFinish) => {
                self.asset_processor
                    .asset_import_finish(connection, &request.params)
                    .await
            }
            Some(ClientMethod::AssetImportCancel) => self
                .asset_processor
                .asset_import_cancel(connection, &request.params),
            Some(ClientMethod::AssetVersion) => {
                self.asset_processor.asset_version(&request.params).await
            }
            Some(ClientMethod::AssetRead) => self.asset_processor.asset_read(&request.params).await,
            Some(ClientMethod::PdfOpen) => self.pdf_open(connection, &request.params),
            Some(ClientMethod::PdfOpenResource) => {
                self.pdf_open_resource(connection, &request.params)
            }
            Some(ClientMethod::PdfAppend) => self.pdf_append(connection, &request.params),
            Some(ClientMethod::PdfPage) => self.pdf_page(connection, &request.params),
            Some(ClientMethod::PdfRenderPage) => {
                self.pdf_render_page(connection, &request.params, cancellation)
            }
            Some(ClientMethod::PdfPrefetchRegion) => {
                self.pdf_prefetch_region(connection, &request.params, cancellation)
            }
            Some(ClientMethod::PdfOutline) => {
                self.pdf_outline(connection, &request.params, cancellation)
            }
            Some(ClientMethod::PdfCancelRender) => {
                self.pdf_cancel_render(connection, &request.params)
            }
            Some(ClientMethod::PdfRead) => self.pdf_read(connection, &request.params),
            Some(ClientMethod::PdfClose) => self.pdf_close(connection, &request.params),
            Some(ClientMethod::ResourceMetadata) => self
                .resources_processor()
                .resource_metadata(connection, &request.params),
            Some(ClientMethod::ResourceRead) => self
                .resources_processor()
                .resource_read(connection, &request.params),
            Some(ClientMethod::ResourceRelease) => self
                .resources_processor()
                .resource_release(connection, &request.params),
            Some(ClientMethod::VoiceStart) => {
                self.voice_processor()
                    .voice_start(connection, &request.params, cancellation)
                    .await
            }
            Some(
                ClientMethod::VoiceStartCancel
                | ClientMethod::VoiceRead
                | ClientMethod::VoiceInput
                | ClientMethod::VoiceStop
                | ClientMethod::VoiceInterrupt
                | ClientMethod::VoiceRejectDelegation
                | ClientMethod::VoiceOptions,
            ) => {
                self.voice_processor()
                    .voice_operation(
                        connection,
                        client_method(&request.method).expect("matched Voice method"),
                        &request.params,
                    )
                    .await
            }
            Some(ClientMethod::ToolAppList) => {
                self.mcp_processor().tool_app_list(&request.params).await
            }
            Some(ClientMethod::ToolAppCall) => {
                Box::pin(self.mcp_processor().tool_app_call(
                    connection,
                    &request.params,
                    cancellation,
                ))
                .await
            }
            Some(ClientMethod::ToolAppResourceOpen) => {
                self.mcp_processor()
                    .tool_app_resource_open(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::ToolAppCancel) => {
                self.mcp_processor()
                    .tool_resource_cancel(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ToolResourceOpen) => {
                self.mcp_processor()
                    .tool_resource_open(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::ToolResourceCancel) => {
                self.mcp_processor()
                    .tool_resource_cancel(connection, &request.params)
                    .await
            }
            Some(ClientMethod::AttachmentResourceOpen) => {
                self.attachment_processor()
                    .attachment_resource_open(connection, &request.params)
                    .await
            }
            Some(ClientMethod::AttachmentUploadStart) => self
                .attachment_processor()
                .attachment_upload_start(connection, &request.params),
            Some(ClientMethod::DictationStart) => {
                self.dictation_processor()
                    .dictation_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DictationAudio) => self
                .dictation_processor()
                .dictation_audio(connection, &request.params),
            Some(ClientMethod::DictationCleanup) => {
                self.dictation_processor()
                    .dictation_cleanup(
                        connection,
                        &request.params,
                        self.model.as_ref(),
                        cancellation,
                    )
                    .await
            }
            Some(ClientMethod::DictationOptions) => {
                self.dictation_processor()
                    .dictation_options(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DictationStop) => {
                self.dictation_processor()
                    .dictation_stop(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DictationCancel) => {
                self.dictation_processor()
                    .dictation_cancel(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DictationModelRead) => self
                .dictation_processor()
                .dictation_model_read(connection, &request.params),
            Some(ClientMethod::DictationModelStart) => {
                self.dictation_processor()
                    .dictation_model_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DictationModelStop) => {
                self.dictation_processor()
                    .dictation_model_stop(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DictationModelList) => {
                self.dictation_processor().dictation_model_list(connection)
            }
            Some(ClientMethod::DictationModelCancel) => {
                self.dictation_processor()
                    .dictation_model_cancel(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DictationModelDelete) => {
                self.dictation_processor()
                    .dictation_model_delete(connection, &request.params)
                    .await
            }
            Some(ClientMethod::AttachmentUploadWrite) => self
                .attachment_processor()
                .attachment_upload_write(connection, &request.params),
            Some(ClientMethod::AttachmentUploadFinish) => self
                .attachment_processor()
                .attachment_upload_finish(connection, &request.params),
            Some(ClientMethod::AttachmentUploadCancel) => self
                .attachment_processor()
                .attachment_upload_cancel(connection, &request.params),
            Some(ClientMethod::AttachmentImportRemote) => {
                self.attachment_processor()
                    .attachment_import_remote(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::FsGetMetadata) => {
                self.fs_processor().fs_get_metadata(&request.params).await
            }
            Some(ClientMethod::FsResolvePath) => {
                self.fs_processor().fs_resolve_path(&request.params).await
            }
            Some(ClientMethod::FsReadPathCaseSensitivity) => {
                self.fs_processor()
                    .fs_read_path_case_sensitivity(&request.params)
                    .await
            }
            Some(ClientMethod::FsReadDirectory) => {
                self.fs_processor().fs_read_directory(&request.params).await
            }
            Some(ClientMethod::FsReadFile) => {
                self.fs_processor()
                    .fs_read_file(connection.connection_id, &request.params)
                    .await
            }
            Some(ClientMethod::TextDocumentConfirmRename) => {
                let params: ash_app_server_protocol::protocol::text_document::TextDocumentConfirmRenameParams =
                    decode(&request.params)?;
                self.text_document_host
                    .confirm_rename(connection.connection_id, &params.access)
                    .map_err(|error| {
                        RpcError::with_details(
                            -32044,
                            AppServerErrorName::FileSystemPermissionDenied,
                            error.to_string(),
                        )
                    })?;
                result(&())
            }
            Some(ClientMethod::ArtifactCatalogRegister) => {
                self.artifact_catalog_processor
                    .register(connection.authority, &request.params, &self.updates)
                    .await
            }
            Some(ClientMethod::ArtifactCatalogRemoveDocument) => self
                .artifact_catalog_processor
                .remove_document(connection.authority, &request.params, &self.updates),
            Some(ClientMethod::ArtifactCatalogList) => {
                connection
                    .artifact_reads
                    .read(read_batch, &request.params, async || {
                        self.artifact_catalog_processor
                            .list(connection.authority, &request.params)
                            .await
                    })
                    .await
            }
            Some(ClientMethod::BackupWorkspaces) => {
                self.backup_processor
                    .workspaces(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::BackupList) => {
                self.backup_processor
                    .list(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::BackupListPage) => {
                self.backup_processor
                    .list_page(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::BackupRead) => {
                self.backup_processor
                    .read(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::BackupWrite) => {
                self.backup_processor
                    .write(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::BackupMove) => {
                self.backup_processor
                    .move_records(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::BackupDiscard) => {
                self.backup_processor
                    .discard(connection.authority, &request.params)
                    .await
            }
            Some(ClientMethod::FsReadBinaryFile) => {
                self.fs_processor()
                    .fs_read_binary_file(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::FsCancelBinaryRead) => self
                .fs_processor()
                .fs_cancel_binary_read(connection, &request.params),
            Some(ClientMethod::DiffCompute) => self.diff_processor.diff_compute(&request.params),
            Some(ClientMethod::SyntaxOpen) => self
                .syntax_processor
                .syntax_open(connection, &request.params),
            Some(ClientMethod::SyntaxOpenShared) => self
                .syntax_processor
                .syntax_open_shared(connection, &request.params),
            Some(ClientMethod::SyntaxQuery) => {
                let query = || {
                    self.syntax_processor.syntax_query_at(
                        connection,
                        &request.params,
                        cancellation,
                        timing,
                    )
                };
                // A cold structure traversal can occupy a runtime thread for
                // hundreds of milliseconds. Let Tokio service input meanwhile.
                if request.params.get("kind").and_then(Value::as_str) == Some("facts")
                    && tokio::runtime::Handle::current().runtime_flavor()
                        == tokio::runtime::RuntimeFlavor::MultiThread
                {
                    tokio::task::block_in_place(query)
                } else {
                    query()
                }
            }
            Some(ClientMethod::SyntaxCancel) => self
                .syntax_processor
                .syntax_cancel(connection, &request.params),
            Some(ClientMethod::SyntaxUpdate) => self
                .syntax_processor
                .syntax_update(connection, &request.params),
            Some(ClientMethod::SyntaxAnalyze) => self
                .syntax_processor
                .syntax_analyze(connection, &request.params),
            Some(ClientMethod::SyntaxSelectionRanges) => self
                .syntax_processor
                .syntax_selection_ranges(connection, &request.params),
            Some(ClientMethod::SyntaxClose) => self
                .syntax_processor
                .syntax_close(connection, &request.params),
            Some(ClientMethod::IdeRequest) => {
                self.ide_processor()
                    .ide_request(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageServers) => {
                self.language_processor(connection.connection_id)
                    .language_servers(&request.params)
                    .await
            }
            Some(ClientMethod::LanguageServerControl) => {
                self.language_processor(connection.connection_id)
                    .language_server_control(&request.params)
                    .await
            }
            Some(ClientMethod::LanguageSynchronize) => {
                self.language_processor(connection.connection_id)
                    .language_synchronize(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageSynchronizeEdits) => {
                self.language_processor(connection.connection_id)
                    .language_synchronize_edits(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageSave) => {
                self.language_processor(connection.connection_id)
                    .language_save(&request.params)
                    .await
            }
            Some(ClientMethod::LanguageClose) => {
                self.language_processor(connection.connection_id)
                    .language_close(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageCancel) => self
                .language_processor(connection.connection_id)
                .language_cancel(connection, &request.params),
            Some(ClientMethod::LanguageHover) => {
                self.language_processor(connection.connection_id)
                    .language_hover(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageCompletions) => {
                self.language_processor(connection.connection_id)
                    .language_completions(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageResolveCompletion) => {
                self.language_processor(connection.connection_id)
                    .language_resolve_completion(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageExecuteCommand) => {
                self.language_processor(connection.connection_id)
                    .language_execute_command(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageDocumentDiagnostics) => {
                self.language_processor(connection.connection_id)
                    .language_document_diagnostics(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageDirectoryDiagnostics) => {
                self.language_processor(connection.connection_id)
                    .language_directory_diagnostics(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageDocumentFormatting) => {
                self.language_processor(connection.connection_id)
                    .language_document_formatting(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageRangeFormatting) => {
                self.language_processor(connection.connection_id)
                    .language_range_formatting(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageOnTypeFormatting) => {
                self.language_processor(connection.connection_id)
                    .language_on_type_formatting(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageSignatureHelp) => {
                self.language_processor(connection.connection_id)
                    .language_signature_help(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageInlayHints) => {
                self.language_processor(connection.connection_id)
                    .language_inlay_hints(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageLinkedEditingRanges) => {
                self.language_processor(connection.connection_id)
                    .language_linked_editing_ranges(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageSemanticTokens) => {
                self.language_processor(connection.connection_id)
                    .language_semantic_tokens(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageDocumentSymbols) => {
                self.language_document_processor(connection.connection_id)
                    .language_document_symbols(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageCodeLenses) => {
                self.language_document_processor(connection.connection_id)
                    .language_code_lenses(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageResolveCodeLens) => {
                self.language_document_processor(connection.connection_id)
                    .language_resolve_code_lens(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageDocumentLinks) => {
                self.language_document_processor(connection.connection_id)
                    .language_document_links(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageResolveDocumentLink) => {
                self.language_document_processor(connection.connection_id)
                    .language_resolve_document_link(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageDocumentColors) => {
                self.language_document_processor(connection.connection_id)
                    .language_document_colors(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageColorPresentations) => {
                self.language_document_processor(connection.connection_id)
                    .language_color_presentations(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageFoldingRanges) => {
                self.language_document_processor(connection.connection_id)
                    .language_folding_ranges(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageLocations) => {
                self.language_processor(connection.connection_id)
                    .language_locations(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageHierarchy) => {
                self.language_processor(connection.connection_id)
                    .language_hierarchy(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageDirectorySymbols) => {
                self.language_processor(connection.connection_id)
                    .language_directory_symbols(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguagePrepareRename) => {
                self.language_processor(connection.connection_id)
                    .language_prepare_rename(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageRename) => {
                self.language_processor(connection.connection_id)
                    .language_rename(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageCodeActions) => {
                self.language_processor(connection.connection_id)
                    .language_code_actions(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::LanguageResolveCodeAction) => {
                self.language_processor(connection.connection_id)
                    .language_resolve_code_action(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::FsWriteFile) => {
                self.fs_processor()
                    .fs_write_file(connection, &request.params)
                    .await
            }
            Some(ClientMethod::FsWriteFileElevated) => {
                self.fs_processor()
                    .fs_write_file_elevated(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::FsCancelElevatedWrite) => self
                .fs_processor()
                .fs_cancel_elevated_write(connection, &request.params),
            Some(ClientMethod::FsWriteBinaryFile) => {
                self.fs_processor()
                    .fs_write_binary_file(connection, &request.params)
                    .await
            }
            Some(ClientMethod::FsUploadStart) => {
                self.fs_processor()
                    .fs_upload_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::FsUploadWrite) => self
                .fs_processor()
                .fs_upload_write(connection, &request.params),
            Some(ClientMethod::FsUploadFinish) => {
                self.fs_processor()
                    .fs_upload_finish(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::FsUploadCancel) => self
                .fs_processor()
                .fs_upload_cancel(connection, &request.params),
            Some(ClientMethod::FsCreateFile) => {
                self.fs_processor().fs_create_file(&request.params).await
            }
            Some(ClientMethod::FsCreateDirectory) => {
                self.fs_processor()
                    .fs_create_directory(&request.params)
                    .await
            }
            Some(ClientMethod::FsCopy) => self.fs_processor().fs_copy(&request.params).await,
            Some(ClientMethod::FsPasteSystemFiles) => {
                self.fs_processor()
                    .fs_paste_system_files(&request.params)
                    .await
            }
            Some(ClientMethod::FsRename) => self.fs_processor().fs_rename(&request.params).await,
            Some(ClientMethod::FsDelete) => self.fs_processor().fs_delete(&request.params).await,
            Some(ClientMethod::FsDeleteFileIfUnchanged) => {
                self.fs_processor()
                    .fs_delete_file_if_unchanged(&request.params)
                    .await
            }
            Some(ClientMethod::GitInit) => git().git_init(&request.params, cancellation).await,
            Some(ClientMethod::GitCatalog) => git().git_catalog(&request.params).await,
            Some(ClientMethod::GitCommand) => {
                git().git_command(&request.params, cancellation).await
            }
            Some(ClientMethod::GitIndexDiff) => git().git_index_diff(&request.params).await,
            Some(ClientMethod::GitIndexEdit) => git().git_index_edit(&request.params).await,
            Some(ClientMethod::GitRepositoryContexts) => {
                git()
                    .git_repository_contexts(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::GitSessionComparison) => {
                git()
                    .git_session_comparison(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::GitWorktreeChanges) => {
                git()
                    .git_worktree_changes(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::GitRepositories) => git().git_repositories(&request.params).await,
            Some(ClientMethod::GitClone) => {
                git()
                    .git_clone(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::GitCloneTo) => {
                git()
                    .git_clone_to(connection, &request.params, cancellation)
                    .await
            }
            Some(ClientMethod::GitCloneCancel) => {
                git().git_clone_cancel(connection, &request.params)
            }
            Some(ClientMethod::GitStatus) => git().git_status(&request.params).await,
            Some(ClientMethod::GitStagedCommitPreview) => {
                git().git_staged_commit_preview(&request.params).await
            }
            Some(ClientMethod::GitTransport) => {
                git().git_transport(&request.params, cancellation).await
            }
            Some(ClientMethod::GitTransportCancel) => {
                git().git_check_ignore_cancel(connection, &request.params)
            }
            Some(ClientMethod::GitVersion) => git().git_version(&request.params).await,
            Some(ClientMethod::GitPullPreflight) => git().git_pull_preflight(&request.params).await,
            Some(ClientMethod::GitBlame) => git().git_blame(&request.params).await,
            Some(ClientMethod::GitFileHistory) => git().git_file_history(&request.params).await,
            Some(ClientMethod::GitCheckIgnore) => {
                git().git_check_ignore(&request.params, cancellation).await
            }
            Some(ClientMethod::GitCheckIgnoreCancel) => {
                git().git_check_ignore_cancel(connection, &request.params)
            }
            Some(ClientMethod::GitChangesSummary) => {
                git().git_changes_summary(&request.params).await
            }
            Some(ClientMethod::GitTextDiff) => git().git_text_diff(&request.params).await,
            Some(ClientMethod::GitBranchList) => git().git_branch_list(&request.params).await,
            Some(ClientMethod::GitHistory) => git().git_history(&request.params).await,
            Some(ClientMethod::GitHistoryRefs) => git().git_history_refs(&request.params).await,
            Some(ClientMethod::GitGraph) => git().git_graph(&request.params).await,
            Some(ClientMethod::GitCommitChanges) => git().git_commit_changes(&request.params).await,
            Some(ClientMethod::GitCompareChanges) => {
                git().git_compare_changes(&request.params).await
            }
            Some(ClientMethod::GitCommitMessage) => git().git_commit_message(&request.params).await,
            Some(ClientMethod::GitCommitDetails) => git().git_commit_details(&request.params).await,
            Some(ClientMethod::GitCommitFile) => git().git_commit_file(&request.params).await,
            Some(ClientMethod::GitChangeFile) => git().git_change_file(&request.params).await,
            Some(ClientMethod::GitChangeFiles) => git().git_change_files(&request.params).await,
            Some(ClientMethod::GitConflictFile) => git().git_conflict_file(&request.params).await,
            Some(ClientMethod::GitCompleteConflict) => {
                git().git_complete_conflict(&request.params).await
            }
            Some(ClientMethod::GitBranchSwitch) => git().git_branch_switch(&request.params).await,
            Some(ClientMethod::GitBranchCreate) => git().git_branch_create(&request.params).await,
            Some(ClientMethod::GitBranchDelete) => git().git_branch_delete(&request.params).await,
            Some(ClientMethod::GitWorktreeCreate) => {
                git().git_worktree_create(&request.params).await
            }
            Some(ClientMethod::GitWorktreeDelete) => {
                Box::pin(git().git_worktree_delete(&request.params)).await
            }
            Some(ClientMethod::GitWorktreeList) => {
                git().git_worktree_list(connection, &request.params).await
            }
            Some(ClientMethod::GitWorktreeWatch) => git().git_worktree_watch(&request.params).await,
            Some(ClientMethod::GitWorktreeUnwatch) => {
                git().git_worktree_unwatch(&request.params).await
            }
            Some(ClientMethod::GitWorktreeResolve) => {
                git().git_worktree_resolve(&request.params).await
            }
            Some(ClientMethod::GitStage) => git().git_stage(&request.params).await,
            Some(ClientMethod::GitUnstage) => git().git_unstage(&request.params).await,
            Some(ClientMethod::GitAIContribution) => {
                git().git_ai_contribution(&request.params).await
            }
            Some(ClientMethod::GitReviewRemoval) => git().git_review_removal(&request.params).await,
            Some(ClientMethod::GitRemoveFiles) => git().git_remove_files(&request.params).await,
            Some(ClientMethod::GitDiscardWorktree) => {
                git().git_discard_worktree(&request.params).await
            }
            Some(ClientMethod::GitCommit) => git().git_commit(&request.params).await,
            Some(ClientMethod::GitFetch) => git().git_fetch(&request.params, cancellation).await,
            Some(ClientMethod::GitPull) => git().git_pull(&request.params, cancellation).await,
            Some(ClientMethod::GitPush) => git().git_push(&request.params, cancellation).await,
            Some(ClientMethod::FileGlob) => {
                let snapshot = match read_batch {
                    Some(request_dispatch::ReadBatch::Glob(batch, slots)) => {
                        Some((connection.glob_reads.as_ref(), batch, slots))
                    }
                    _ => None,
                };
                self.search_processor()
                    .file_glob(&request.params, cancellation, snapshot)
                    .await
            }
            Some(ClientMethod::FileFuzzy) => {
                self.search_processor()
                    .file_fuzzy(&request.params, cancellation)
                    .await
            }
            Some(ClientMethod::InputCompletions) => {
                self.input_completions(&request.params, cancellation).await
            }
            Some(ClientMethod::InputCompletionsCancel | ClientMethod::DictationCleanupCancel) => {
                self.search_processor()
                    .file_glob_cancel(connection, &request.params)
            }
            Some(ClientMethod::FileFuzzyCancel) => self
                .search_processor()
                .file_glob_cancel(connection, &request.params),
            Some(ClientMethod::FileGlobCancel) => self
                .search_processor()
                .file_glob_cancel(connection, &request.params),
            Some(ClientMethod::ContentSearchStart) => {
                self.search_processor()
                    .content_search_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ContentSearchRead) => {
                self.search_processor()
                    .content_search_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::ContentSearchCancel) => {
                self.search_processor()
                    .content_search_cancel(connection, &request.params)
                    .await
            }
            Some(ClientMethod::GrepIndexStatus) => self
                .search_processor()
                .grep_index_status(&request.params, cancellation),
            Some(ClientMethod::GrepIndexRebuild) => self
                .search_processor()
                .grep_index_rebuild(&request.params, cancellation),
            Some(ClientMethod::GrepIndexDisableAndDelete) => {
                self.config_processor()
                    .grep_index_disable_and_delete(&request.params)
                    .await
            }
            Some(ClientMethod::TerminalProfileList) => {
                self.terminal_processor()
                    .terminal_profile_list(&request.params)
                    .await
            }
            Some(ClientMethod::TerminalProfileResolve) => {
                self.terminal_processor()
                    .terminal_profile_resolve(&request.params)
                    .await
            }
            Some(ClientMethod::TerminalEnvironmentRead) => {
                self.terminal_processor()
                    .terminal_environment_read(&request.params)
                    .await
            }
            Some(ClientMethod::TerminalCreate) => {
                self.terminal_processor()
                    .terminal_create(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalCreateInSessionDirectory) => {
                self.terminal_processor()
                    .terminal_create_in_session_directory(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalDetach) => {
                self.terminal_processor()
                    .terminal_detach(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalAttach) => {
                self.terminal_processor()
                    .terminal_attach(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalCommandSession) => self
                .terminal_processor()
                .terminal_command_session(connection, &request.params),
            Some(ClientMethod::TerminalBackgroundShells) => self
                .terminal_processor()
                .terminal_background_shells(connection, &request.params),
            Some(ClientMethod::TerminalBackgroundShellStop) => self
                .terminal_processor()
                .terminal_background_shell_stop(connection, &request.params),
            Some(ClientMethod::TerminalWrite) => {
                self.terminal_processor()
                    .terminal_write(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalWriteBinary) => {
                self.terminal_processor()
                    .terminal_write_binary(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalProcessInfo) => {
                self.terminal_processor()
                    .terminal_process_info(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalSendSignal) => {
                self.terminal_processor()
                    .terminal_send_signal(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalSetAutoReplies) => {
                self.terminal_processor()
                    .terminal_set_auto_replies(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalResize) => {
                self.terminal_processor()
                    .terminal_resize(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalRead) => {
                self.terminal_processor()
                    .terminal_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TerminalClose) => {
                self.terminal_processor()
                    .terminal_close(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugAdapterStart) => {
                self.debug_processor()
                    .debug_adapter_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::TestingDiscover) => self
                .testing_processor()
                .testing_discover(connection, &request.params),
            Some(ClientMethod::TestingRun) => self
                .testing_processor()
                .testing_run(connection, &request.params),
            Some(ClientMethod::TestingPrepareDebug) => self
                .testing_processor()
                .testing_prepare_debug(connection, &request.params),
            Some(ClientMethod::TestingRead) => self
                .testing_processor()
                .testing_read(connection, &request.params),
            Some(ClientMethod::TestingCancel) => self
                .testing_processor()
                .testing_cancel(connection, &request.params),
            Some(ClientMethod::TestingRelease) => self
                .testing_processor()
                .testing_release(connection, &request.params),
            Some(ClientMethod::DebugWorkspaceRead) => {
                self.debug_processor().debug_workspace_read(&request.params)
            }
            Some(ClientMethod::DebugWorkspaceWrite) => self
                .debug_processor()
                .debug_workspace_write(&request.params),
            Some(ClientMethod::DebugBreakpointsSet) => {
                self.debug_processor()
                    .debug_breakpoints_set(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugBreakpointsRead) => {
                self.debug_processor()
                    .debug_breakpoints_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugInspectionStart) => {
                self.debug_processor()
                    .debug_inspection_start(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugInspectionRead) => {
                self.debug_processor()
                    .debug_inspection_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugSessionPrepare) => self
                .debug_processor()
                .debug_session_prepare(connection, &request.params),
            Some(ClientMethod::DebugSessionReserve) => self
                .debug_processor()
                .debug_session_reserve(connection, &request.params),
            Some(ClientMethod::DebugSessionLifecycle) => self
                .debug_processor()
                .debug_session_lifecycle(connection, &request.params),
            Some(ClientMethod::DebugConsole) => self
                .debug_processor()
                .debug_console(connection, &request.params),
            Some(ClientMethod::DebugSessionInitialize) => {
                self.debug_processor()
                    .debug_session_initialize(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugExceptionsSet) => {
                self.debug_processor()
                    .debug_exceptions_set(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugSessionConfigure) => {
                self.debug_processor()
                    .debug_session_configure(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugSessionRequest) => {
                self.debug_processor()
                    .debug_session_request(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugSessionResponse) => {
                self.debug_processor()
                    .debug_session_response(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugSessionInput) => {
                self.debug_processor()
                    .debug_session_input(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugAdapterSend) => {
                self.debug_processor()
                    .debug_adapter_send(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugAdapterRead) => {
                self.debug_processor()
                    .debug_adapter_read(connection, &request.params)
                    .await
            }
            Some(ClientMethod::DebugAdapterClose) => {
                self.debug_processor()
                    .debug_adapter_close(connection, &request.params)
                    .await
            }
            None => Err(RpcError::new(-32601, AppServerErrorName::MethodNotFound)),
        }
        .map(Reply::Value)
    }
}

struct AppServerThreadUpdates {
    grants: Arc<crate::dir_grants::DirGrants>,
    client_host: Arc<crate::client_host::ClientHost>,
    threads: Arc<ThreadController>,
    updates: Arc<UpdateBroker>,
    documents: documents_processor::DocumentPublication,
}

#[async_trait::async_trait]
impl ThreadUpdateSink for AppServerThreadUpdates {
    fn publish(&self, update: ThreadUpdateEnvelope) {
        self.updates.publish_thread_update(update);
    }

    async fn publish_committed(&self, update: ThreadUpdateEnvelope) {
        if let ash_protocol::ThreadUpdate::Committed { event } = &update.update {
            if matches!(event, ash_protocol::ThreadEvent::TurnCompleted { .. }) {
                self.documents.publish_native(&self.updates).await;
            }
            match event {
                ash_protocol::ThreadEvent::TurnCompleted { turn_id, .. }
                | ash_protocol::ThreadEvent::TurnFailed { turn_id, .. }
                | ash_protocol::ThreadEvent::TurnInterrupted { turn_id, .. } => {
                    self.grants.expire_turn(&update.thread_id, turn_id)
                }
                _ => {}
            }
            match event {
                ash_protocol::ThreadEvent::TurnCompleted { turn_id, .. } => self.client_host.finish_turn(&update.thread_id, turn_id, ash_app_server_protocol::protocol::text_document::TextDocumentTurnOutcome::Completed),
                ash_protocol::ThreadEvent::TurnFailed { turn_id, .. } => self.client_host.finish_turn(&update.thread_id, turn_id, ash_app_server_protocol::protocol::text_document::TextDocumentTurnOutcome::Failed),
                ash_protocol::ThreadEvent::TurnInterrupted { turn_id, .. } => self.client_host.finish_turn(&update.thread_id, turn_id, ash_app_server_protocol::protocol::text_document::TextDocumentTurnOutcome::Interrupted),
                _ => {}
            }
        }
        enum GoalNotification {
            Updated(ash_app_server_protocol::protocol::goal::ThreadGoalUpdatedNotification),
            Cleared(ash_app_server_protocol::protocol::goal::ThreadGoalClearedNotification),
        }

        let goal_notification = match &update.update {
            ash_protocol::ThreadUpdate::Committed { event } => match event {
                ash_protocol::ThreadEvent::GoalCreated { goal, .. }
                | ash_protocol::ThreadEvent::GoalUpdated { goal, .. } => {
                    Some(GoalNotification::Updated(
                        ash_app_server_protocol::protocol::goal::ThreadGoalUpdatedNotification {
                            thread_id: update.thread_id.clone(),
                            turn_id: None,
                            goal: goal.clone(),
                        },
                    ))
                }
                ash_protocol::ThreadEvent::GoalCleared { .. } => Some(GoalNotification::Cleared(
                    ash_app_server_protocol::protocol::goal::ThreadGoalClearedNotification {
                        thread_id: update.thread_id.clone(),
                    },
                )),
                ash_protocol::ThreadEvent::ModelUsageRecorded { turn_id, .. }
                | ash_protocol::ThreadEvent::ModelInvocationRecorded { turn_id, .. }
                | ash_protocol::ThreadEvent::TurnFailed { turn_id, .. } => self
                    .threads
                    .get_goal(&update.thread_id)
                    .await
                    .ok()
                    .flatten()
                    .map(|goal| {
                        GoalNotification::Updated(
                            ash_app_server_protocol::protocol::goal::ThreadGoalUpdatedNotification {
                                thread_id: update.thread_id.clone(),
                                turn_id: Some(turn_id.clone()),
                                goal,
                            },
                        )
                    }),
                _ => None,
            },
            _ => None,
        };
        self.publish(update);
        match goal_notification {
            Some(GoalNotification::Updated(updated)) => {
                self.updates.publish_thread_goal_updated(updated)
            }
            Some(GoalNotification::Cleared(cleared)) => {
                self.updates.publish_thread_goal_cleared(cleared)
            }
            None => {}
        }
    }
}

#[derive(Debug)]
pub(super) struct RpcError {
    code: i64,
    message: AppServerErrorName,
    detail: Option<String>,
    // Keep admission failures typed internally; the wire still exposes only stable names.
    cause: Option<Box<CoreError>>,
}

impl std::fmt::Display for RpcError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.detail {
            Some(detail) => formatter.write_str(detail),
            None => write!(formatter, "{:?}", self.message),
        }
    }
}

impl RpcError {
    pub(super) fn with_details(code: i64, message: AppServerErrorName, detail: String) -> Self {
        Self {
            code,
            message,
            detail: Some(detail),
            cause: None,
        }
    }
    pub(super) fn new(code: i64, message: AppServerErrorName) -> Self {
        Self {
            code,
            message,
            detail: None,
            cause: None,
        }
    }
}

impl From<ash_config::ConfigError> for RpcError {
    fn from(_: ash_config::ConfigError) -> Self {
        Self::new(-32030, AppServerErrorName::ConfigUnavailable)
    }
}

impl From<ash_config::ConfigCommandError> for RpcError {
    fn from(error: ash_config::ConfigCommandError) -> Self {
        use ash_config::ConfigCommandError;

        match error {
            ConfigCommandError::CommandConflict => {
                Self::new(-32004, AppServerErrorName::CommandConflict)
            }
            ConfigCommandError::RevisionConflict { .. } => {
                Self::new(-32031, AppServerErrorName::ConfigRevisionConflict)
            }
            ConfigCommandError::Config(error) => error.into(),
        }
    }
}

impl From<ash_file_system::FileSystemError> for RpcError {
    fn from(error: ash_file_system::FileSystemError) -> Self {
        use ash_file_system::FileSystemError;

        match error {
            FileSystemError::NotFound(_) => {
                Self::new(-32043, AppServerErrorName::FileSystemNotFound)
            }
            FileSystemError::RevisionConflict(_) => {
                Self::new(-32042, AppServerErrorName::FileSystemRevisionConflict)
            }
            FileSystemError::ReadOnly(_) => {
                Self::new(-32050, AppServerErrorName::FileSystemWriteLocked)
            }
            FileSystemError::OsPermissionDenied(_) => {
                Self::new(-32044, AppServerErrorName::FileSystemPermissionDenied)
            }
            FileSystemError::ElevationDenied => {
                Self::new(-32045, AppServerErrorName::FileSystemElevationDenied)
            }
            FileSystemError::ElevationUnavailable => {
                Self::new(-32046, AppServerErrorName::FileSystemElevationUnavailable)
            }
            FileSystemError::ElevationTimedOut => {
                Self::new(-32048, AppServerErrorName::FileSystemElevationTimedOut)
            }
            FileSystemError::ElevationFailed => {
                Self::new(-32049, AppServerErrorName::FileSystemElevationFailed)
            }
            FileSystemError::WriteOutcomeUnknown => {
                Self::new(-32047, AppServerErrorName::FileSystemWriteOutcomeUnknown)
            }
            FileSystemError::Cancelled => Self::new(-32800, AppServerErrorName::RequestCancelled),
            _ => Self::new(-32041, AppServerErrorName::FileSystemOperationFailed),
        }
    }
}

impl From<environment_runtime::EnvironmentRuntimeError> for RpcError {
    fn from(error: environment_runtime::EnvironmentRuntimeError) -> Self {
        use environment_runtime::EnvironmentRuntimeError;

        match error {
            EnvironmentRuntimeError::Unavailable => {
                Self::new(-32070, AppServerErrorName::EnvironmentUnavailable)
            }
            EnvironmentRuntimeError::Busy => Self::new(-32071, AppServerErrorName::EnvironmentBusy),
            EnvironmentRuntimeError::AccessRevisionConflict => {
                Self::new(-32074, AppServerErrorName::RevisionConflict)
            }
            EnvironmentRuntimeError::PermissionRequired => {
                Self::new(-32073, AppServerErrorName::PermissionRequired)
            }
            EnvironmentRuntimeError::Failed(_) => {
                Self::new(-32072, AppServerErrorName::EnvironmentFailed)
            }
        }
    }
}

pub(super) fn decode<T: for<'a> Deserialize<'a>>(params: &Value) -> Result<T, RpcError> {
    serde_json::from_value(params.clone())
        .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))
}

fn require_absolute_path(path: &std::path::Path) -> Result<(), RpcError> {
    if path.is_absolute() {
        Ok(())
    } else {
        Err(RpcError::new(-32602, AppServerErrorName::InvalidParams))
    }
}

pub(super) fn result<T: serde::Serialize>(value: &T) -> Result<Value, RpcError> {
    serde_json::to_value(value)
        .map_err(|_| RpcError::new(-32000, AppServerErrorName::InternalError))
}

async fn read_scoped_session(
    runtime: &impl AgentRuntime,
    scope: queue::ReferenceReadScope,
    id: &SessionId,
) -> Result<Option<ash_protocol::Session>, RpcError> {
    let session = runtime.read_session_catalog(id).await.map_err(core_error)?;
    if matches!(scope, queue::ReferenceReadScope::Workspace)
        && session
            .as_ref()
            .is_some_and(|session| session.access == ash_protocol::SessionAccess::Profile)
    {
        return Err(core_error(CoreError::NotFound(id.to_string())));
    }
    Ok(session)
}

async fn check_chat_reference_sources<'a>(
    runtime: &impl AgentRuntime,
    scope: queue::ReferenceReadScope,
    references: impl IntoIterator<Item = (&'a SessionId, &'a ThreadId)>,
) -> Result<(), RpcError> {
    for (session_id, thread_id) in references {
        // Authorize the source pair without loading its history. Core also binds the
        // excerpt to this pair when it reads the thread, so moves cannot redirect it.
        let session = read_scoped_session(runtime, scope, session_id).await?;
        if !session.is_some_and(|session| {
            session
                .threads
                .iter()
                .any(|thread| &thread.thread_id == thread_id)
        }) {
            return Err(core_error(CoreError::NotFound(thread_id.to_string())));
        }
    }
    Ok(())
}

fn worktree_setup_failure(
    error: &(dyn std::error::Error + 'static),
) -> Option<core_api::WorktreeSetupFailure> {
    let reason = std::iter::successors(Some(error), |error| error.source()).find_map(|error| {
        match error.downcast_ref::<ash_git::GitError>() {
            Some(ash_git::GitError::WorktreeSetupFailed { reason, .. }) => Some(reason),
            _ => None,
        }
    })?;
    Some(match reason {
        ash_git::GitWorktreeSetupFailure::PathTooLong => {
            core_api::WorktreeSetupFailure::PathTooLong
        }
        ash_git::GitWorktreeSetupFailure::LfsUnavailable => {
            core_api::WorktreeSetupFailure::LfsUnavailable
        }
        ash_git::GitWorktreeSetupFailure::Locked => core_api::WorktreeSetupFailure::Locked,
    })
}

fn worktree_setup_error_name(reason: core_api::WorktreeSetupFailure) -> AppServerErrorName {
    match reason {
        core_api::WorktreeSetupFailure::PathTooLong => AppServerErrorName::GitWorktreePathTooLong,
        core_api::WorktreeSetupFailure::LfsUnavailable => {
            AppServerErrorName::GitWorktreeLfsUnavailable
        }
        core_api::WorktreeSetupFailure::Locked => AppServerErrorName::GitWorktreeLocked,
    }
}

pub(super) fn core_error(error: CoreError) -> RpcError {
    // Keep private diagnostics actionable while the public protocol uses stable error names.
    eprintln!("App Server core operation failed: {error}");
    let mut rpc = match &error {
        CoreError::WorkspaceCheckpointConflict => {
            RpcError::new(-32010, AppServerErrorName::ThreadHistoryConflict)
        }
        CoreError::WorktreeSetupFailed { reason, .. } => {
            RpcError::new(-32010, worktree_setup_error_name(*reason))
        }
        CoreError::CommandConflict => RpcError::new(-32004, AppServerErrorName::CommandConflict),
        CoreError::NotFound(_) => RpcError::new(-32011, AppServerErrorName::CoreOperationFailed),
        _ => RpcError::new(-32010, AppServerErrorName::CoreOperationFailed),
    };
    rpc.cause = Some(Box::new(error));
    rpc
}

fn serialize_response(value: Value) -> String {
    serde_json::to_string(&value).expect("JSON-RPC response must serialize")
}

fn error_response(id: JsonRpcId, code: i64, message: AppServerErrorName) -> Value {
    serde_json::to_value(JsonRpcFailure::new(id, AppServerError::new(code, message)))
        .expect("JSON-RPC error response must serialize")
}

fn resource_error(error: ResourceError) -> String {
    match error {
        ResourceError::NotFound => "ResourceNotFound",
        ResourceError::NotOwner => "ResourceNotOwner",
        ResourceError::TooLarge => "ResourceTooLarge",
        ResourceError::InvalidChunkSize => "InvalidResourceChunkSize",
        ResourceError::InvalidOffset => "InvalidResourceOffset",
        ResourceError::ReadFailed => "FileSystemOperationFailed",
    }
    .into()
}

#[cfg(test)]
#[path = "server/agent_session_tests.rs"]
mod agent_session_tests;

#[cfg(test)]
#[path = "server/agent_benchmarks.rs"]
mod agent_benchmarks;

struct AppServerAgentTurnSubmission {
    clients: Arc<crate::client_host::ClientHost>,
    threads: Arc<ThreadController>,
    directories: Option<std::sync::Weak<git_turn_changes_runtime::GitTurnChangesRuntime>>,
}

#[async_trait::async_trait]
impl ash_core::AgentTurnSubmission for AppServerAgentTurnSubmission {
    async fn submit(
        &self,
        parent_thread: &ash_protocol::ThreadId,
        parent_turn: &ash_protocol::TurnId,
        child_thread: &ash_protocol::ThreadId,
        request: ash_core::StartTurnRequest,
    ) -> Result<ash_core::StartTurnResult, core_api::CoreError> {
        let child = self.threads.read_thread(child_thread).await?;
        let replayed_turn = child
            .commands
            .iter()
            .find(|entry| entry.receipt.command_id == request.command_id)
            .and_then(|entry| match &entry.result {
                ash_core::ThreadCommandResult::TurnAccepted { turn_id } => Some(turn_id),
                _ => None,
            });
        // Reconciliation of terminal children validates the recorded command without
        // acquiring an execution context: it cannot schedule another document tool.
        if replayed_turn.is_some_and(|id| {
            child.turns.iter().any(|turn| {
                &turn.turn_id == id
                    && matches!(
                        turn.status,
                        ash_protocol::TurnStatus::Completed
                            | ash_protocol::TurnStatus::Failed
                            | ash_protocol::TurnStatus::Interrupted
                    )
            })
        }) {
            return self.threads.start_turn(child_thread, request).await;
        }
        let directories = self
            .directories
            .as_ref()
            .map(|directories| {
                directories
                    .upgrade()
                    .ok_or_else(|| CoreError::Execution("Thread file owner was disposed".into()))
            })
            .transpose()?;
        let (mode, directory) = match &directories {
            Some(directories) => match (
                directories.binding(parent_thread),
                directories.binding(child_thread),
            ) {
                (Some(parent), Some(child)) => {
                    let mode = if parent.checkout_root() == child.checkout_root() {
                        crate::client_host::TextDocumentMode::Client
                    } else {
                        crate::client_host::TextDocumentMode::FileSystem
                    };
                    let directory = ash_protocol::SessionExecutionTarget::Local {
                        root: child.dir().to_path_buf(),
                    };
                    (mode, Some(directory))
                }
                (None, None) => (crate::client_host::TextDocumentMode::Client, None),
                _ => {
                    return Err(CoreError::Execution(
                        "parent and child directory bindings are incomplete".into(),
                    ));
                }
            },
            None => (crate::client_host::TextDocumentMode::Client, None),
        };
        self.clients
            .submit_agent_turn(
                parent_thread,
                parent_turn,
                child_thread,
                replayed_turn,
                mode,
                async || {
                    self.threads
                        .start_turn_in_directory(child_thread, request, directory)
                        .await
                },
            )
            .await
    }
}

#[cfg(test)]
#[path = "server/mcp_resource_tests.rs"]
mod mcp_resource_tests;

impl AppServer {
    #[cfg(test)]
    pub(crate) async fn with_local_approval_environment(
        self,
        database: &std::path::Path,
    ) -> Result<Self, String> {
        let store = std::sync::Arc::new(
            ash_state::SqliteEnvironmentStore::open(database)
                .await
                .map_err(|error| error.to_string())?,
        );
        Ok(self.with_approval_environment_store(store))
    }

    pub(crate) fn with_approval_environment_store(
        mut self,
        store: Arc<ash_state::SqliteEnvironmentStore>,
    ) -> Self {
        let environment = std::sync::Arc::new(guardian_environment::Environment::new(store));
        let owner = self
            .local_environment_host
            .as_ref()
            .map(|host| host.permission_policy())
            .unwrap_or_else(|| {
                std::sync::Arc::new(crate::execution_environments::EnvironmentPolicy::default())
            });
        let policy = self.shared_action_policy(owner);
        let dirs = self.environment_runtime_mut().dir_grants.clone();
        let service =
            std::sync::Arc::new(approval_environment_operations::ThreadReviewEnvironment {
                environment: environment.clone(),
                dirs,
                threads: self.threads.clone(),
                policy,
            });
        let executor = self
            .environment_runtime_mut()
            .turn_executor
            .clone()
            .with_review_environment(service);
        self.turn_backend.install_executor(executor.clone());
        self.environment_runtime_mut().turn_executor = executor;
        self.approval_environment = Some(environment);
        self
    }
    pub(crate) fn with_network_diagnostics(
        mut self,
        network: ash_http_client::OutboundNetworkSnapshot,
        http: std::sync::Arc<dyn ash_http_client::HttpClient>,
        services: Vec<(String, String)>,
    ) -> Self {
        self.network_diagnostics = Some(network_operations::NetworkDiagnostics {
            network,
            http,
            services,
        });
        self
    }
    pub(crate) fn with_symphony_store(
        mut self,
        store: std::sync::Arc<ash_symphony::Store>,
    ) -> Self {
        self.symphony = Some(store);
        self
    }
}

impl AppServer {
    pub(crate) fn session_directory_from_workspace_id(
        dir_id: Option<&str>,
    ) -> Result<Option<(ash_protocol::SessionId, std::path::PathBuf)>, String> {
        environment_runtime::session_directory_from_workspace_id(dir_id)
    }
    pub(crate) async fn poll_symphony(
        &self,
        workflow: &ash_symphony::Workflow,
        input: &ash_symphony::SyncInput,
        cancellation: &CancellationToken,
    ) -> Result<ash_symphony::IssueBatch, ash_symphony::SyncError> {
        self.symphony_tracker_processor()
            .poll_symphony(workflow, input, cancellation)
            .await
    }
}

impl AppServer {
    pub async fn queued_message_ready(
        &self,
        message: &queue::QueuedMessage,
    ) -> Result<bool, String> {
        self.queue_processor().queued_message_ready(message).await
    }
    pub async fn queue_needs_host(&self) -> Result<bool, String> {
        self.queue_processor().queue_needs_host().await
    }
    pub async fn deliver_queued_message(
        &self,
        message: &queue::QueuedMessage,
    ) -> Result<queue::Delivery, String> {
        self.queue_processor().deliver_queued_message(message).await
    }
}
#[cfg(test)]
#[path = "test_shell.rs"]
pub(crate) mod test_shell;

/// Keep the native reader in one blocking operation at a time. Reading the next
/// frame only after dispatch applies backpressure and leaves no detached read on error.
pub(crate) async fn read_connection_frame<R: BufRead + Send + 'static>(
    mut reader: JsonlReader<R>,
) -> std::io::Result<(JsonlReader<R>, Option<String>)> {
    tokio::task::spawn_blocking(move || {
        let message = reader.read_message()?;
        Ok((reader, message))
    })
    .await
    .map_err(std::io::Error::other)?
}

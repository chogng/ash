use super::AppServer;
use super::CodebaseModels;
use super::EnvironmentStateMode;
use super::RpcError;
use super::agent_environment_source::RepositoryInspection;
use super::codebase_runtime::CodebaseRuntime;
use super::dir_contributions::DirContributions;
use super::fs_watcher::FileSystemWatcher;
use super::git_runtime::GitRuntime;
use super::git_runtime::GitWatcher;
use super::home_context::HomeContext;
use super::semantic_index_job::AppServerSemanticIndexMetrics;
use super::semantic_index_job::SemanticIndexJobController;
use super::session_execution_router::SessionExecutionRouter;
use super::symbol_index_runtime::SymbolIndexRuntime;
use super::update_broker::UpdateBroker;
use super::update_plan_tool::UpdatePlanToolService;
use crate::codebase_retrieval_context::CodebaseRetrievalContextSource;
use crate::codebase_retrieval_tool::CodebaseRetrievalTool;
use crate::dir_grants::DirGrants;
use crate::dynamic_tools::DynamicToolCompositionError;
use crate::dynamic_tools::compose_dynamic_tools;
use crate::local::InitialDirGrantPolicy;
use crate::local_tools::LocalToolConfig;
use crate::local_tools::compose_local_tools_with_config;
use crate::tool_composition::ReloadableTools;
use crate::tool_composition::ToolSource;
use crate::tool_composition::compose_tool_generation;
use crate::tool_composition::search::ToolSearchOptions;
use crate::tool_composition::search::configuration::ToolSearchEmbeddingStatus;
use crate::tool_composition::search::configuration::resolve_tool_search;
use agent::MultiAgentToolService;
use ash_app_server_daemon::startup_trace::StartupTrace;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::fs::FsDirectoryTarget;
use ash_app_server_protocol::protocol::fs::FsResolvePathResult;
use ash_cloud_codebase::CloudCodebaseController;
use ash_cloud_codebase::CloudCodebaseStorage;
use ash_codebase::CodebaseSemanticService;
use ash_codebase::CodebaseVectorStore;
use ash_codebase::EmbeddingIndexKey;
use ash_codebase_store::CodebaseStore;
use ash_config::CodebaseModelSelection;
use ash_config::ConfigStore;
use ash_config::DirConfigScope;
use ash_config::DirConfigStore;
use ash_config::ToolSearchConfig;
use ash_core::MultiAgentCoordinator;
use ash_core::ThreadController;
use ash_core::TurnActionPolicy;
use ash_core::TurnExecutor;
use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Mutation;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use ash_file_system::FileSystem;
use ash_file_system::FileSystemError;
use ash_file_system::LocalFileSystem;
use ash_hooks::DeclarativeHookRuntime;
use ash_model_provider::EmbeddingRuntimeIdentity;
use ash_model_provider::EmbeddingRuntimeRequest;
use ash_model_provider::ModelProviderError;
use ash_model_provider::RerankRuntimeRequest;
use ash_model_provider::SemanticModelProvider;
use ash_model_provider::SemanticRuntimeLocation;
use ash_protocol::CommandId;
use ash_protocol::ProviderId;
use ash_protocol::SessionId;
use ash_protocol::TurnStatus;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::RerankInvoker;
use ash_tools::ToolRegistryGeneration;
use core_api::HookService;
use core_api::InterruptTurnRequest;
use core_api::SequenceExpectation;
use goal::GoalToolService;
use grep::Jobs as ContentSearchService;
use model_provider_info::ModelProviderConfig;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::fmt;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::RwLock;
use std::sync::RwLockReadGuard;
use std::thread::JoinHandle;

pub(super) struct EnvironmentRuntime {
    pub(super) selected_grant: Option<Grant>,
    pub(super) selected_file_system: Option<Arc<LocalFileSystem>>,
    pub(super) dirs: BTreeMap<String, DirRuntime>,
    primary_dir_id: Option<String>,
    pub(super) _dir_contributions: Option<Arc<DirContributions>>,
    pub(super) dir_grants: Arc<DirGrants>,
    pub(super) turn_executor: TurnExecutor,
    pub(super) workspace: WorkspaceRuntime,
    pub(super) execution: ExecutionRuntime,
}

/// Resources share the exact directory grant and are retired together on replacement.
pub(super) struct DirRuntime {
    pub(super) grant: Grant,
    file_system: Arc<LocalFileSystem>,
    _file_system_watcher: Option<FileSystemWatcher>,
    content_search: Option<Arc<ContentSearchService>>,
    terminals: Option<Arc<exec_server::terminal::TerminalService>>,
    debug_adapters: Option<Arc<ash_debug_manager::DebugManager>>,
}

/// Scope selected by a filesystem request. Selection does not grant any action.
#[derive(Clone, Copy)]
pub(super) enum FileSystemTarget<'a> {
    Environment(Option<&'a str>),
    Session {
        session_id: &'a SessionId,
        root: &'a Path,
    },
}

/// Exact-file routes deliberately cannot acquire host directory operations.
pub(super) enum FileSystemRoute {
    Directory(Arc<LocalFileSystem>),
    ExactFile(Arc<dyn FileSystem>),
}

impl FileSystemRoute {
    fn files(&self) -> &dyn FileSystem {
        match self {
            Self::Directory(files) => files.as_ref(),
            Self::ExactFile(files) => files.as_ref(),
        }
    }

    pub(super) fn into_files(self) -> Arc<dyn FileSystem> {
        match self {
            Self::Directory(files) => files,
            Self::ExactFile(files) => files,
        }
    }

    pub(super) fn into_directory(self) -> Option<Arc<LocalFileSystem>> {
        match self {
            Self::Directory(files) => Some(files),
            Self::ExactFile(_) => None,
        }
    }
}

impl DirRuntime {
    /// Reconciliation installs file routes before an explicit rebind initializes
    /// search and execution. Equal grants alone cannot retain that partial runtime.
    fn can_retain(&self, next: &Grant) -> bool {
        self.grant.dir() == next.dir()
            && self.grant.source() == next.source()
            && self.grant.permissions() == next.permissions()
            && self.grant.is_active()
            && next.is_active()
            && (!next.permissions().allows(Permission::SearchFiles)
                || self.content_search.is_some())
            && (!next.permissions().allows(Permission::ExecuteCommands) || self.terminals.is_some())
    }

    /// Replace the same directory's file capabilities without a fallible watcher startup
    /// delaying revocation. Existing authorized watches keep their route; executable
    /// services require an explicit rebind. The caller retires the returned old grant.
    fn replace_file_access(&mut self, grant: Grant) -> Self {
        let watcher = if grant.permissions().allows(Permission::WatchFiles) {
            self._file_system_watcher.take()
        } else {
            None
        };
        let replacement = Self {
            file_system: Arc::new(LocalFileSystem::new(grant.clone())),
            grant,
            _file_system_watcher: watcher,
            content_search: None,
            terminals: None,
            debug_adapters: None,
        };
        std::mem::replace(self, replacement)
    }

    fn retire(
        self,
        retained_search: Option<&Arc<ContentSearchService>>,
        retained_terminals: Option<&Arc<exec_server::terminal::TerminalService>>,
        retained_debug_adapters: Option<&Arc<ash_debug_manager::DebugManager>>,
    ) {
        if let Some(search) = self.content_search
            && !retained_search.is_some_and(|retained| Arc::ptr_eq(retained, &search))
        {
            search.cancel_all();
        }
        if let Some(terminals) = self.terminals
            && !retained_terminals.is_some_and(|retained| Arc::ptr_eq(retained, &terminals))
        {
            terminals.terminate_all();
        }
        if let Some(debug_adapters) = self.debug_adapters
            && !retained_debug_adapters
                .is_some_and(|retained| Arc::ptr_eq(retained, &debug_adapters))
        {
            debug_adapters.terminate_all();
        }
        self.grant.revoke();
    }
}

/// Code-local analysis and watcher resources; never delegated to an execution target.
#[derive(Default)]
pub(super) struct WorkspaceRuntime {
    pub(super) _file_system_watcher: Option<FileSystemWatcher>,
    pub(super) session_dir_watchers: BTreeMap<(SessionId, PathBuf), SessionDirEntryWatcher>,
    pub(super) _git_watcher: Option<GitWatcher>,
    pub(super) git: Option<Arc<GitRuntime>>,
    pub(super) content_search: Option<Arc<ContentSearchService>>,
    pub(super) session_dir_search: BTreeMap<(SessionId, PathBuf), Arc<ContentSearchService>>,
    pub(super) grep: Option<Arc<grep::Service>>,
    grep_warmup: Option<ash_async_utils::CancelOnDrop>,
    grep_warmup_workers: Vec<JoinHandle<()>>,
    pub(super) codebase: Option<Arc<CodebaseRuntime>>,
    pub(super) symbol_index: Option<Arc<SymbolIndexRuntime>>,
    pub(super) codebase_semantic: Option<Arc<CodebaseSemanticService>>,
    pub(super) codebase_semantic_job: Option<Arc<SemanticIndexJobController>>,
    pub(super) cloud_codebase: Option<Arc<CloudCodebaseController>>,
}

impl Drop for WorkspaceRuntime {
    fn drop(&mut self) {
        self.grep_warmup = None;
        // Warmup owns directory grants independently of EnvironmentRuntime. The last host must wait
        // for cancellation to release those handles before its directory can be removed.
        for worker in self.grep_warmup_workers.drain(..) {
            let _ = worker.join();
        }
    }
}

/// Interactive execution resources bound to the selected directory authorization.
#[derive(Default)]
pub(super) struct ExecutionRuntime {
    pub(super) terminals: Option<Arc<exec_server::terminal::TerminalService>>,
    /// Terminal-only host grant for a native window without a selected directory.
    projectless_terminal_grant: Option<Grant>,
    pub(super) session_terminals: Option<Arc<exec_server::terminal::TerminalService>>,
    pub(super) debug_adapters: Option<Arc<ash_debug_manager::DebugManager>>,
}

pub(super) struct SessionDirEntryWatcher {
    authorization: ash_file_access::Authorization,
    _watcher: FileSystemWatcher,
}

pub(super) struct SessionDirEntrySnapshot {
    pub(super) path: PathBuf,
    pub(super) permissions: ash_file_access::Permissions,
}

pub(super) struct SessionDirEntrySnapshotSet {
    pub(super) revision: u64,
    pub(super) dirs: Vec<SessionDirEntrySnapshot>,
}

impl EnvironmentRuntime {
    pub(super) fn empty(turn_executor: TurnExecutor) -> Self {
        Self {
            selected_grant: None,
            selected_file_system: None,
            dirs: BTreeMap::new(),
            primary_dir_id: None,
            _dir_contributions: None,
            dir_grants: Arc::new(DirGrants::default()),
            turn_executor,
            workspace: WorkspaceRuntime::default(),
            execution: ExecutionRuntime::default(),
        }
    }

    /// Snapshot an active route without opening any caller-supplied path.
    pub(super) fn directory_snapshot(&self, id: &str) -> Option<(PathBuf, Permissions)> {
        let grant = &self.dirs.get(id)?.grant;
        grant.is_active().then(|| {
            (
                grant.dir().canonical_path().to_path_buf(),
                grant.permissions().clone(),
            )
        })
    }

    fn schedule_grep_warmup(&mut self) {
        self.workspace.grep_warmup = None;
        self.workspace
            .grep_warmup_workers
            .retain(|worker| !worker.is_finished());
        let Some(grep) = self
            .workspace
            .grep
            .clone()
            .filter(|grep| grep.backend() == grep::Backend::Tgrep)
        else {
            return;
        };
        let directories = self
            .selected_grant
            .iter()
            .chain(self.dirs.values().map(|directory| &directory.grant))
            .filter(|grant| grant.permissions().allows(Permission::SearchFiles))
            .cloned()
            .collect::<Vec<_>>();
        if directories.is_empty() {
            return;
        }
        let cancellation = ash_async_utils::CancellationSource::new();
        let token = cancellation.token();
        match std::thread::Builder::new()
            .name("grep-warmup".into())
            .spawn(move || {
                let mut roots = BTreeSet::new();
                for grant in directories {
                    if token.is_cancelled() {
                        break;
                    }
                    let Ok(authorization) = grant.authorize(Permission::SearchFiles) else {
                        continue;
                    };
                    if !roots.insert(authorization.dir().id()) {
                        continue;
                    }
                    let result = authorization.execute(
                        authorization.subject(),
                        authorization.dir(),
                        Permission::SearchFiles,
                        || grep.prepare_index(authorization.dir(), &token),
                    );
                    if let Ok(Err(error)) = result
                        && !token.is_cancelled()
                    {
                        log::debug!("grep index warmup failed: {error}");
                    }
                }
                // Use the existing cancellable worker so a slow detach never
                // stalls directory admission or configuration updates.
                const IDLE: std::time::Duration = std::time::Duration::from_secs(30);
                while ash_async_utils::block_on(ash_async_utils::wait_until(
                    std::future::pending::<()>(),
                    std::time::Instant::now() + IDLE,
                    &token,
                ))
                .is_ok()
                {
                    if let Err(error) = grep.suspend_idle_indexes(IDLE, &token)
                        && !token.is_cancelled()
                    {
                        log::debug!("failed to suspend idle search index: {error}");
                    }
                }
            }) {
            Ok(worker) => {
                self.workspace.grep_warmup_workers.push(worker);
                self.workspace.grep_warmup = Some(cancellation.cancel_on_drop());
            }
            Err(error) => log::debug!("failed to start grep index warmup: {error}"),
        }
    }

    fn unused_grep_roots<'a>(
        &self,
        retired: impl IntoIterator<Item = &'a Grant>,
    ) -> BTreeSet<PathBuf> {
        let retired = retired
            .into_iter()
            .filter(|grant| grant.permissions().allows(Permission::SearchFiles))
            .map(|grant| grant.dir().canonical_path().to_path_buf())
            .collect::<BTreeSet<_>>();
        if retired.is_empty() {
            return retired;
        }
        let mut authorized = self.dir_grants.dirs_for(Permission::SearchFiles);
        authorized.extend(
            self.selected_grant
                .iter()
                .chain(self.dirs.values().map(|directory| &directory.grant))
                .filter(|grant| grant.permissions().allows(Permission::SearchFiles))
                .map(|grant| grant.dir().canonical_path().to_path_buf()),
        );
        retired
            .into_iter()
            .filter(|root| !authorized.contains(root))
            .collect()
    }
}

fn release_grep_indexes(grep: Option<Arc<grep::Service>>, roots: BTreeSet<PathBuf>) {
    if let Some(grep) = grep {
        let token = ash_async_utils::CancellationSource::new().token();
        for root in roots {
            if let Err(error) = grep.release_directory(&root, &token) {
                log::warn!("failed to release grep index for a retired directory: {error}");
            }
        }
    }
}

pub(super) struct LocalEnvironmentHost {
    tools: Arc<EnvironmentToolRuntime>,
    hooks: Arc<DeclarativeHookRuntime>,
    pub(super) grants: DirGrantPolicy,
}

impl LocalEnvironmentHost {
    /// Review facts observe the same live domain composition used for execution.
    pub(super) fn permission_policy(&self) -> Arc<dyn core_api::ActionPolicyService> {
        self.tools.reloadable.policy()
    }

    pub(super) fn replace_browser_host_available(
        &self,
        available: bool,
    ) -> Result<(), EnvironmentRuntimeError> {
        self.tools.replace_host_available(available)
    }

    pub(super) fn record_tool_reconcile_failure(&self, error: impl Into<String>) {
        self.tools.record_reconcile_failure(error);
    }
}

/// Host-owned configuration for independently composed environment capabilities.
#[derive(Clone)]
pub(super) struct EnvironmentRuntimeConfig {
    pub(super) tools: LocalToolConfig,
    grep_backend: grep::Backend,
}

impl EnvironmentRuntimeConfig {
    fn from_resolved(config: &ash_config::ResolvedConfig) -> Self {
        Self {
            tools: LocalToolConfig::from_resolved(config),
            grep_backend: match config.grep_backend {
                ash_config::GrepBackend::Ripgrep => grep::Backend::Ripgrep,
                ash_config::GrepBackend::Tgrep => grep::Backend::Tgrep,
            },
        }
    }
}

impl Default for EnvironmentRuntimeConfig {
    fn default() -> Self {
        Self::from_resolved(&ash_config::ResolvedConfig::default())
    }
}

#[derive(Clone)]
pub(crate) struct EnvironmentRuntimeControl {
    text_document_host: Arc<crate::text_document_host::TextDocumentHost>,
    authority_gate: Arc<Mutex<()>>,
    runtime: Arc<RwLock<EnvironmentRuntime>>,
    web_configuration: Arc<RwLock<Option<super::browser_workspace::ConfigurationFile>>>,
    language: Arc<Mutex<super::language_runtime::AppServerLanguageRuntime>>,
    tools: Arc<EnvironmentToolRuntime>,
    threads: Arc<ThreadController>,
    multi_agent: Arc<MultiAgentCoordinator>,
    project_agents: Arc<std::sync::OnceLock<Arc<dyn agent::ProjectAgentResolver>>>,
    team_memberships: Arc<std::sync::OnceLock<Arc<ash_teams::TeamCoordinator>>>,
    model_instructions: Arc<ash_models_manager::ModelInstructionCatalog>,
    turn_backend: Arc<dyn ash_core::TurnExecutionBackend>,
    updates: Arc<super::update_broker::UpdateBroker>,
    hooks: Arc<DeclarativeHookRuntime>,
    config: Option<Arc<ConfigStore>>,
    grant_policy: DirGrantPolicy,
    environment_config: Arc<RwLock<EnvironmentRuntimeConfig>>,
    session_environments: Arc<crate::session_environment::SessionEnvironments>,
    file_search: Arc<file_search::Service>,
    codebase_models: Option<CodebaseModels>,
    semantic_model_provider: Option<Arc<dyn SemanticModelProvider>>,
    extension_hosts: Option<super::extension_host_runtime::ExtensionHostRuntime>,
}

impl EnvironmentRuntimeControl {
    pub(super) fn is_web_session(&self) -> bool {
        self.grant_policy.is_web_session()
    }

    pub(crate) fn reconcile_grep_backend(
        &self,
        backend: grep::Backend,
    ) -> Result<(), EnvironmentRuntimeError> {
        let _authority = self.authority_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let grep = self
            .runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .workspace
            .grep
            .clone();
        self.apply_grep_backend(grep.as_deref(), backend)?;
        // This operation owns grep only. Rebuilding from profile configuration here would
        // discard the directory execution policy already installed in the environment.
        self.environment_config
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .grep_backend = backend;
        Ok(())
    }

    fn apply_grep_backend(
        &self,
        grep: Option<&grep::Service>,
        backend: grep::Backend,
    ) -> Result<(), EnvironmentRuntimeError> {
        let Some(grep) = grep else {
            return Ok(());
        };
        let changed = grep.backend() != backend;
        if changed {
            self.runtime
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .workspace
                .grep_warmup = None;
        }
        grep.configure(backend)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        if changed && backend == grep::Backend::Tgrep {
            self.runtime
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .schedule_grep_warmup();
        }
        Ok(())
    }

    pub(crate) fn reconcile_environment_config(
        &self,
        config: &ash_config::ResolvedConfig,
    ) -> Result<(), EnvironmentRuntimeError> {
        let _authority = self.authority_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let environment_config = EnvironmentRuntimeConfig::from_resolved(config);
        let tool_policy_changed = self
            .environment_config
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .tools
            != environment_config.tools;
        let (
            authorization,
            codebase,
            symbol_index,
            semantic,
            cloud,
            customizations,
            dir_grants,
            grep,
        ) = {
            let runtime = self
                .runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            (
                runtime.selected_grant.clone(),
                runtime.workspace.codebase.clone(),
                runtime.workspace.symbol_index.clone(),
                runtime.workspace.codebase_semantic.clone(),
                runtime.workspace.cloud_codebase.clone(),
                runtime._dir_contributions.clone(),
                Arc::clone(&runtime.dir_grants),
                runtime.workspace.grep.clone(),
            )
        };
        self.apply_grep_backend(grep.as_deref(), environment_config.grep_backend)?;
        let Some(authorization) = authorization else {
            *self
                .environment_config
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = environment_config;
            return Ok(());
        };
        if !authorization
            .permissions()
            .allows(Permission::ExecuteCommands)
        {
            *self
                .environment_config
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) = environment_config;
            return Ok(());
        }
        let mut local = compose_local_tools_with_config(
            authorization.clone(),
            &environment_config.tools,
            dir_grants,
            grep.ok_or_else(|| {
                EnvironmentRuntimeError::Failed("grep capability is unavailable".into())
            })?,
            Arc::clone(&self.file_search),
            Some(self.text_document_host.clone()),
            self.threads.clone(),
            Arc::clone(&self.session_environments),
        )
        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        if let Some(codebase) = codebase
            && authorization.permissions().allows(Permission::SearchFiles)
        {
            let action_policy_revision = local.action_policy_revision().clone();
            local = local.with_service(Arc::new(
                CodebaseRetrievalTool::new(
                    agent_search_authorization(&authorization, &environment_config.tools)?,
                    codebase.retrieval(),
                    symbol_index.map(|runtime| runtime.index()),
                    semantic,
                    cloud,
                )
                .with_action_policy_revision(action_policy_revision),
            ));
        }
        local = append_multi_agent_tools(
            local,
            &self.multi_agent,
            &self.team_memberships,
            &self.project_agents,
            &self.model_instructions,
            &self.threads,
            self.hooks.clone(),
            &self.turn_backend,
            customizations.as_ref(),
        );
        let local_port = local
            .into_tool_source()
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        self.tools.replace_local(Some(local_port))?;
        *self
            .environment_config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = environment_config;
        // Permission changes can leave the catalog identical. Publish after both the
        // executors and their effective configuration are installed, so diagnostics
        // do not remain on a snapshot read before asynchronous reconciliation.
        if tool_policy_changed {
            self.tools.updates.publish_agent_tools_changed(None);
        }
        Ok(())
    }

    pub(crate) fn reconcile_hooks(
        &self,
        config: &ash_config::HooksConfig,
    ) -> Result<(), EnvironmentRuntimeError> {
        let _authority = self.authority_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        self.hooks.replace_config(config.clone());
        let dir = self
            .runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .selected_grant
            .as_ref()
            .filter(|authorization| {
                authorization
                    .permissions()
                    .allows(Permission::DiscoverHooks)
            })
            .map(|authorization| authorization.dir().clone());
        match dir {
            Some(dir) => self
                .hooks
                .bind_dir(dir)
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string())),
            None => {
                self.hooks.unbind_dir();
                Ok(())
            }
        }
    }

    pub(crate) fn reconcile_codebase_runtime(&self) -> Result<(), EnvironmentRuntimeError> {
        let _authority = self.authority_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let (authorization, codebase, symbol_index, cloud, customizations) = {
            let runtime = self
                .runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(authorization) = runtime.selected_grant.as_ref().cloned() else {
                return Ok(());
            };
            if !authorization
                .permissions()
                .allows(Permission::ExecuteCommands)
            {
                return Ok(());
            }
            let Some(codebase) = runtime.workspace.codebase.clone() else {
                return Ok(());
            };
            let Some(symbol_index) = runtime.workspace.symbol_index.clone() else {
                return Ok(());
            };
            let Some(customizations) = runtime._dir_contributions.clone() else {
                return Ok(());
            };
            (
                authorization,
                codebase,
                symbol_index,
                runtime.workspace.cloud_codebase.clone(),
                customizations,
            )
        };
        // Prepare the complete replacement before retiring any active tools, indexing job,
        // or file watcher. A storage or composition failure leaves the current generation intact.
        let semantic = open_codebase_semantic_runtime(
            &codebase,
            self.codebase_models.as_ref(),
            self.semantic_model_provider.as_ref(),
            self.config.as_ref(),
        )?;
        let semantic_job = semantic
            .as_ref()
            .map(|service| SemanticIndexJobController::start(Arc::clone(service)))
            .transpose()
            .map_err(EnvironmentRuntimeError::Failed)?;
        let environment_config = self
            .environment_config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let dir_grants = self
            .runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .dir_grants
            .clone();
        let local = compose_local_tools_with_config(
            authorization.clone(),
            &environment_config.tools,
            dir_grants,
            self.runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .workspace
                .grep
                .clone()
                .ok_or_else(|| {
                    EnvironmentRuntimeError::Failed("grep capability is unavailable".into())
                })?,
            Arc::clone(&self.file_search),
            Some(self.text_document_host.clone()),
            self.threads.clone(),
            Arc::clone(&self.session_environments),
        )
        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let action_policy_revision = local.action_policy_revision().clone();
        let local = if authorization.permissions().allows(Permission::SearchFiles) {
            local.with_service(Arc::new(
                CodebaseRetrievalTool::new(
                    agent_search_authorization(&authorization, &environment_config.tools)?,
                    codebase.retrieval(),
                    Some(symbol_index.index()),
                    semantic.clone(),
                    cloud.clone(),
                )
                .with_action_policy_revision(action_policy_revision),
            ))
        } else {
            local
        };
        let turn_backend: Arc<dyn ash_core::TurnExecutionBackend> = self.turn_backend.clone();
        let local = append_multi_agent_tools(
            local,
            &self.multi_agent,
            &self.team_memberships,
            &self.project_agents,
            &self.model_instructions,
            &self.threads,
            self.hooks.clone(),
            &turn_backend,
            Some(&customizations),
        );
        let watcher = if authorization.permissions().allows(Permission::WatchFiles) {
            Some(
                FileSystemWatcher::start_with_observers(
                    authorization.dir().clone(),
                    Arc::clone(&self.updates),
                    Arc::clone(&codebase),
                    Arc::clone(&symbol_index),
                    semantic_job.clone(),
                    customizations,
                )
                .map_err(|error| {
                    EnvironmentRuntimeError::Failed(format!(
                        "failed to rebind semantic codebase watcher: {error}"
                    ))
                })?,
            )
        } else {
            None
        };
        let local_port = local
            .into_tool_source()
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        self.tools.replace_local(Some(local_port))?;
        let context_source = if authorization.permissions().allows(Permission::SearchFiles) {
            Some(Arc::new(CodebaseRetrievalContextSource::new(
                codebase
                    .retrieval()
                    .with_authorization(agent_search_authorization(
                        &authorization,
                        &environment_config.tools,
                    )?)
                    .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?,
                Some(symbol_index.index()),
                semantic.clone(),
                cloud.clone(),
                self.config.clone(),
            )))
        } else {
            None
        };
        let mut runtime = self
            .runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        runtime.workspace.codebase_semantic = semantic;
        let previous_job =
            std::mem::replace(&mut runtime.workspace.codebase_semantic_job, semantic_job);
        let previous_watcher =
            std::mem::replace(&mut runtime.workspace._file_system_watcher, watcher);
        runtime.turn_executor = match context_source {
            Some(source) => runtime.turn_executor.clone().with_context_source(
                "codebase",
                SessionExecutionRouter::new(&self.threads).workspace_evidence(source),
            ),
            None => runtime
                .turn_executor
                .clone()
                .without_context_source("codebase"),
        };
        drop(runtime);
        // The replacement is committed. Retired watchers can still be indexing a large
        // directory; joining them must not hold the gate needed by other windows to bind it.
        drop(_authority);
        drop(previous_watcher);
        drop(previous_job);
        Ok(())
    }

    /// Replaces changed non-selected file routes before cached services can reuse old grants.
    pub(crate) fn reconcile_user_directory_routes(
        &self,
        config: &ash_config::ResolvedConfig,
    ) -> Result<(), EnvironmentRuntimeError> {
        super::browser_workspace::ConfigurationFile::reconcile(
            &self.web_configuration,
            config,
            &self.updates,
        )?;
        let _authority = self.authority_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let mut runtime = self
            .runtime
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let stale = runtime
            .dirs
            .iter()
            .filter_map(|(id, dir)| {
                let grant = &dir.grant;
                if runtime
                    .selected_grant
                    .as_ref()
                    .is_some_and(|selected| selected.dir() == grant.dir())
                {
                    return None;
                }
                let permissions = self.grant_policy.reconciled_permissions(grant, config)?;
                (permissions != *grant.permissions()).then(|| {
                    let replacement =
                        Grant::for_environment(grant.dir().clone(), grant.source(), permissions)
                            .with_path_policy(grant.path_policy().clone());
                    (id.clone(), replacement)
                })
            })
            .collect::<Vec<_>>();
        let retired = stale
            .into_iter()
            .filter_map(|(id, grant)| {
                runtime
                    .dirs
                    .get_mut(&id)
                    .map(|route| route.replace_file_access(grant))
            })
            .collect::<Vec<_>>();
        if !retired.is_empty() {
            runtime.workspace.grep_warmup = None;
        }
        for dir in &retired {
            dir.grant.revoke();
        }
        let grep = runtime.workspace.grep.clone();
        let retired_grep_roots = runtime.unused_grep_roots(retired.iter().map(|dir| &dir.grant));
        if !retired.is_empty() {
            runtime.schedule_grep_warmup();
        }
        let language_roots = language_roots_for(&runtime);
        drop(runtime);
        release_grep_indexes(grep, retired_grep_roots);
        if !retired.is_empty() {
            self.language
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .retain_dir_roots(language_roots);
        }
        for dir in retired {
            dir.retire(None, None, None);
        }
        Ok(())
    }

    pub(crate) fn reconcile_user_directory_grants(
        &self,
        config: &ash_config::ResolvedConfig,
    ) -> Result<(), EnvironmentRuntimeError> {
        self.reconcile_user_directory_routes(config)?;
        let _authority = self.authority_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let mut runtime = self
            .runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(authorization) = runtime.selected_grant.as_ref() else {
            return Ok(());
        };
        let Some(permissions) = self
            .grant_policy
            .reconciled_permissions(authorization, config)
        else {
            return Ok(());
        };
        if authorization.permissions() == &permissions {
            return Ok(());
        }

        let root = authorization.dir().clone();
        let replacement =
            Grant::for_environment(root.clone(), authorization.source(), permissions.clone())
                .with_path_policy(authorization.path_policy().clone());
        let git_permission = if permissions.allows(Permission::MutateRepository) {
            Permission::MutateRepository
        } else {
            Permission::InspectRepository
        };
        let replacement_git = replacement
            .authorize(git_permission)
            .ok()
            .map(|authorization| GitRuntime::new(authorization, Arc::clone(&self.updates)))
            .transpose()
            .map_err(|_| {
                EnvironmentRuntimeError::Failed("failed to initialize Git runtime".into())
            })?;
        let replacement_git_watcher = replacement_git.as_ref().map(|git| {
            git.start_watching(
                self.config.clone(),
                replacement
                    .authorize(Permission::WatchFiles)
                    .ok()
                    .into_iter()
                    .collect(),
            )
        });
        // Retain every alias of the selected root, and leave unrelated workspace roots intact.
        let replacements = runtime
            .dirs
            .iter()
            .filter(|(_, directory)| directory.grant.dir() == &root)
            .map(|(id, directory)| {
                let permissions = self
                    .grant_policy
                    .reconciled_permissions(&directory.grant, config)
                    .unwrap_or_else(|| directory.grant.permissions().clone());
                let route_grant =
                    Grant::for_environment(root.clone(), directory.grant.source(), permissions)
                        .with_path_policy(directory.grant.path_policy().clone());
                (id.clone(), route_grant)
            })
            .collect::<Vec<_>>();
        if let Some(extension_hosts) = &self.extension_hosts {
            extension_hosts.unbind_dir();
        }
        let authorization = authorization.clone();
        runtime.workspace.grep_warmup = None;
        authorization.revoke();
        self.hooks.unbind_dir();
        let directories = replacements
            .into_iter()
            .filter_map(|(id, grant)| {
                runtime
                    .dirs
                    .get_mut(&id)
                    .map(|route| route.replace_file_access(grant))
            })
            .collect::<Vec<_>>();
        let cloud_codebase = runtime.workspace.cloud_codebase.clone();
        let old_file_system_watcher = runtime.workspace._file_system_watcher.take();
        let codebase = runtime.workspace.codebase.clone();
        let symbol_index = runtime.workspace.symbol_index.clone();
        let customizations = runtime._dir_contributions.clone();
        let terminals = runtime.execution.terminals.take();
        let debug_adapters = runtime.execution.debug_adapters.take();
        let search = runtime.workspace.content_search.take();
        let git = runtime.workspace.git.take();
        let git_watcher = runtime.workspace._git_watcher.take();
        runtime.workspace.cloud_codebase = None;
        runtime.workspace.codebase_semantic = None;
        runtime.workspace.codebase_semantic_job = None;
        runtime.selected_file_system = Some(Arc::new(LocalFileSystem::new(replacement.clone())));
        if let Some(customizations) = &customizations {
            customizations.replace_repository_grant(&replacement);
        }
        runtime.selected_grant = Some(replacement);
        runtime.workspace.git = replacement_git;
        runtime.workspace._git_watcher = replacement_git_watcher;
        let grep = runtime.workspace.grep.clone();
        let retired_grep_roots = runtime.unused_grep_roots([&authorization]);
        runtime.schedule_grep_warmup();
        let language_roots = language_roots_for(&runtime);
        drop(runtime);
        release_grep_indexes(grep, retired_grep_roots);
        self.language
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain_dir_roots(language_roots);

        for directory in directories {
            directory.retire(None, None, None);
        }
        drop(old_file_system_watcher);
        let (watcher, watcher_error) = match (
            permissions.allows(Permission::WatchFiles),
            codebase,
            symbol_index,
            customizations,
        ) {
            (true, Some(codebase), Some(symbol_index), Some(customizations)) => {
                match FileSystemWatcher::start_with_observers(
                    root.clone(),
                    Arc::clone(&self.updates),
                    codebase,
                    symbol_index,
                    None,
                    customizations,
                ) {
                    Ok(watcher) => (Some(watcher), None),
                    Err(error) => (None, Some(error)),
                }
            }
            _ => (None, None),
        };
        self.runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .workspace
            ._file_system_watcher = watcher;

        let tool_result = self.tools.replace_executable(None, false);
        if let Some(terminals) = terminals {
            terminals.terminate_all();
        }
        if let Some(debug_adapters) = debug_adapters {
            debug_adapters.terminate_all();
        }
        if let Some(search) = search {
            search.cancel_all();
        }
        drop(git_watcher);
        drop(git);
        let interrupt_result = self.interrupt_active_turns();
        if let Some(controller) = cloud_codebase
            && controller.revoke().is_err()
        {
            log::warn!("cloud codebase deletion remains pending after permission revocation");
        }
        tool_result?;
        interrupt_result?;
        if let Some(error) = watcher_error {
            return Err(EnvironmentRuntimeError::Failed(format!(
                "failed to update filesystem watcher permissions: {error}"
            )));
        }
        Ok(())
    }

    fn interrupt_active_turns(&self) -> Result<(), EnvironmentRuntimeError> {
        for snapshot in self
            .threads
            .list_threads()
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?
        {
            let Some(turn) = snapshot.turns.iter().find(|turn| {
                matches!(
                    turn.status,
                    TurnStatus::Created
                        | TurnStatus::Running
                        | TurnStatus::WaitingForApproval
                        | TurnStatus::WaitingForUserInput
                        | TurnStatus::WaitingForCapability
                        | TurnStatus::Cancelling
                )
            }) else {
                continue;
            };
            let after_sequence = snapshot.sequence;
            self.threads
                .interrupt_turn(
                    &snapshot.thread_id,
                    InterruptTurnRequest {
                        command_id: CommandId::new(format!(
                            "dir-permission-revocation-{}-{}",
                            snapshot.thread_id, turn.turn_id
                        ))
                        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?,
                        expected_sequence: SequenceExpectation::Exact(after_sequence),
                        turn_id: turn.turn_id.clone(),
                    },
                )
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
            let updates = self
                .threads
                .thread_updates_after(&snapshot.thread_id, after_sequence)
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
            self.updates.publish_thread(&snapshot.thread_id, &updates);
        }
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) enum DirGrantPolicy {
    /// Keeps directory activation limited to inspection capabilities.
    #[cfg(test)]
    InspectOnly,
    /// Treats the local protocol connection as the host selection authority and binds every
    /// accepted selection to its exact canonical root.
    #[cfg(test)]
    HostSelectedDirs(ash_file_access::GrantSource),
    /// Resolves each client-requested root against the durable user Config authority.
    UserConfig(Arc<ConfigStore>),
    /// Native approvals belong only to this Web listener; Config remains a reducing ceiling.
    WebSession(Arc<ConfigStore>),
}

impl DirGrantPolicy {
    pub(super) fn is_web_session(&self) -> bool {
        matches!(self, Self::WebSession(_))
    }

    pub(super) fn reconciled_permissions(
        &self,
        grant: &Grant,
        config: &ash_config::ResolvedConfig,
    ) -> Option<Permissions> {
        if self.is_web_session() {
            return Some(config.directory_grants.restrict_issued_grant(grant));
        }
        (grant.source() == GrantSource::ExplicitUser).then(|| {
            config
                .directory_grants
                .explicit_permissions_for(&grant.dir().id())
                .cloned()
                .unwrap_or_else(Permissions::inspection)
        })
    }

    pub(super) fn approve_web_directory(&self, dir: Dir) -> Result<Grant, EnvironmentRuntimeError> {
        let Self::WebSession(config) = self else {
            return self.grant(dir);
        };
        let snapshot = config
            .read_snapshot()
            .map_err(|error| EnvironmentRuntimeError::Failed(error.0))?;
        let grant = Grant::for_environment(
            dir,
            GrantSource::HostConfiguration,
            Permissions::new(
                Permissions::inspection()
                    .entries()
                    .chain([Permission::WriteFiles]),
            ),
        );
        let permissions = snapshot
            .values
            .directory_grants
            .restrict_issued_grant(&grant);
        Ok(Grant::for_environment(
            grant.dir().clone(),
            GrantSource::HostConfiguration,
            permissions,
        ))
    }

    fn grant(&self, dir: Dir) -> Result<Grant, EnvironmentRuntimeError> {
        match self {
            #[cfg(test)]
            Self::InspectOnly => Ok(Grant::for_environment(
                dir,
                GrantSource::HostConfiguration,
                Permissions::inspection(),
            )),
            #[cfg(test)]
            Self::HostSelectedDirs(source) => Ok(Grant::for_environment(
                dir,
                *source,
                host_directory_capabilities(),
            )),
            Self::UserConfig(config) | Self::WebSession(config) => config
                .directory_grant_for_environment(dir)
                .map_err(|error| EnvironmentRuntimeError::Failed(error.0)),
        }
    }
}

fn host_directory_capabilities() -> Permissions {
    Permissions::new([
        Permission::ReadFiles,
        Permission::WriteFiles,
        Permission::ExecuteCommands,
        Permission::WatchFiles,
        Permission::BrowseFiles,
        Permission::SearchFiles,
        Permission::LoadInstructions,
        Permission::LoadConfig,
        Permission::DiscoverSkills,
        Permission::DiscoverMcp,
        Permission::UseLanguageServices,
        Permission::DiscoverHooks,
        Permission::DiscoverPlugins,
        Permission::InspectRepository,
        Permission::MutateRepository,
    ])
}

struct EnvironmentToolState {
    environment: Option<ToolSource>,
    dynamic: Option<ToolSource>,
    executables_enabled: bool,
    extension: Option<ToolSource>,
    host: Option<ToolSource>,
    host_available: bool,
    local: Option<ToolSource>,
    mcp: Option<ToolSource>,
    search: ToolSearchOptions,
    search_status: ToolSearchEmbeddingStatus,
    registry_generation: ToolRegistryGeneration,
}

pub(crate) struct EnvironmentToolRuntime {
    state: Mutex<EnvironmentToolState>,
    reloadable: Arc<ReloadableTools>,
    updates: Arc<UpdateBroker>,
    host: ToolSource,
    desktop_tools: Option<ToolSource>,
    application: ToolSource,
    semantic_model_provider: Option<Arc<dyn SemanticModelProvider>>,
}

impl Drop for EnvironmentToolRuntime {
    fn drop(&mut self) {
        // Agent tools retain their Hook policy, whose reloadable view points back to
        // this catalogue. Retire the host-owned generation to break that cycle when
        // the directory closes. Prepared calls still own their bound generation.
        self.reloadable.replace(None);
    }
}

impl EnvironmentToolRuntime {
    pub(super) fn command_terminals(
        &self,
    ) -> Option<Arc<dyn crate::local_tools::CommandTerminalService>> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .local
            .as_ref()?
            .command_terminals
            .clone()
    }

    pub(crate) fn capabilities_snapshot(
        &self,
    ) -> (
        Vec<ash_app_server_protocol::protocol::agent::AgentToolCapabilityDto>,
        Vec<ash_protocol::ToolSetDefinition>,
        bool,
    ) {
        // Replacement updates this state and the registry under the same lock.
        let state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let (tools, sets) = self.tool_catalog(&std::collections::BTreeSet::new());
        (tools, sets, state.executables_enabled)
    }

    /// Retain denied tools for editing without registering them for execution.
    pub(super) fn plugin_tools(
        &self,
    ) -> Arc<std::collections::BTreeMap<String, ash_mcp_extension::PluginTool>> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .mcp
            .as_ref()
            .and_then(|source| source.mcp_runtime.as_ref())
            .map(|runtime| Arc::clone(&runtime.plugin_tools))
            .unwrap_or_default()
    }

    pub(crate) fn tool_catalog(
        &self,
        disabled_mcp: &std::collections::BTreeSet<String>,
    ) -> (
        Vec<ash_app_server_protocol::protocol::agent::AgentToolCapabilityDto>,
        Vec<ash_protocol::ToolSetDefinition>,
    ) {
        self.reloadable.capability_catalog(disabled_mcp)
    }

    pub(crate) fn restrict_turn_tools(
        &self,
        profile: &mut ash_protocol::ToolProfileSnapshot,
        disabled: &std::collections::BTreeSet<String>,
        host: Option<&ash_app_server_protocol::protocol::app_tools::AppToolsCapability>,
        active_catalog: impl FnOnce() -> core_api::AgentToolCatalog,
    ) -> Result<(), core_api::CoreError> {
        self.reloadable
            .restrict_turn_tools(profile, disabled, host, active_catalog)
    }

    pub(crate) fn definitions(&self) -> Vec<ash_protocol::ToolDefinition> {
        self.reloadable.tools().definitions()
    }

    #[cfg(test)]
    pub(crate) fn test_tool_service(&self) -> Arc<dyn ash_core::ToolService> {
        self.reloadable.tools()
    }

    fn new(
        updates: Arc<UpdateBroker>,
        host: ToolSource,
        desktop_tools: Option<ToolSource>,
        application: ToolSource,
        environment: Option<ToolSource>,
        mcp: Option<ToolSource>,
        dynamic: Option<ToolSource>,
        extension: Option<ToolSource>,
        search_config: &ToolSearchConfig,
        providers: &std::collections::BTreeMap<ProviderId, ModelProviderConfig>,
        semantic_model_provider: Option<Arc<dyn SemanticModelProvider>>,
    ) -> Result<Arc<Self>, EnvironmentRuntimeError> {
        let search =
            resolve_tool_search(search_config, providers, semantic_model_provider.as_ref());
        let registry_generation = ToolRegistryGeneration::new(1);
        let sources = std::iter::once(&application)
            .chain(extension.iter())
            .chain(environment.iter())
            .chain(dynamic.iter())
            .chain(mcp.iter())
            .cloned()
            .collect();
        let generation =
            compose_tool_generation(sources, registry_generation, search.options.clone())
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        Ok(Arc::new(Self {
            state: Mutex::new(EnvironmentToolState {
                environment,
                dynamic,
                executables_enabled: false,
                extension,
                host: None,
                host_available: false,
                local: None,
                mcp,
                search: search.options,
                search_status: search.status,
                registry_generation,
            }),
            reloadable: ReloadableTools::new(generation),
            updates,
            host,
            desktop_tools,
            application,
            semantic_model_provider,
        }))
    }

    fn replace_local(&self, local: Option<ToolSource>) -> Result<(), EnvironmentRuntimeError> {
        self.replace(|state| {
            state.local = local;
            Ok(())
        })
    }

    fn replace_executable(
        &self,
        local: Option<ToolSource>,
        executables_enabled: bool,
    ) -> Result<(), EnvironmentRuntimeError> {
        let host = self.host.clone();
        self.replace(|state| {
            state.executables_enabled = executables_enabled;
            state.host = (executables_enabled && state.host_available).then_some(host);
            state.local = local;
            Ok(())
        })
    }

    pub(crate) fn replace_host_available(
        &self,
        host_available: bool,
    ) -> Result<(), EnvironmentRuntimeError> {
        let host = self.host.clone();
        self.replace(|state| {
            state.host_available = host_available;
            state.host = (host_available && state.executables_enabled).then_some(host);
            Ok(())
        })
    }

    fn replace_dynamic(&self, dynamic: Option<ToolSource>) -> Result<(), EnvironmentRuntimeError> {
        self.replace(|state| {
            state.dynamic = dynamic;
            Ok(())
        })
    }

    pub(crate) fn replace_extension(
        &self,
        extension: Option<ToolSource>,
    ) -> Result<(), EnvironmentRuntimeError> {
        self.replace(|state| {
            state.extension = extension;
            // Reproject the same live catalog after a permission change. No reconnect
            // or new MCP session is needed to hide or restore a denied tool.
            if let Some(runtime) = state
                .mcp
                .as_ref()
                .and_then(|source| source.mcp_runtime.as_ref())
                && !runtime.plugin_tools.is_empty()
            {
                state.mcp = Some(
                    ToolSource::from_mcp(Arc::clone(runtime))
                        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?,
                );
            }
            Ok(())
        })
    }

    pub(crate) fn reconcile_user_config(
        &self,
        mcp: Option<ToolSource>,
        search_config: &ToolSearchConfig,
        providers: &std::collections::BTreeMap<ProviderId, ModelProviderConfig>,
    ) -> Result<(), EnvironmentRuntimeError> {
        let search = resolve_tool_search(
            search_config,
            providers,
            self.semantic_model_provider.as_ref(),
        );
        let mut plugin_tools_changed = false;
        self.replace(|state| {
            let inventory = |source: &Option<ToolSource>| {
                source
                    .as_ref()
                    .and_then(|source| source.mcp_runtime.as_ref())
                    .map(|runtime| Arc::clone(&runtime.plugin_tools))
                    .unwrap_or_default()
            };
            // Denied tools can change without affecting the live agent catalog.
            plugin_tools_changed = !inventory(&state.mcp)
                .values()
                .map(|tool| &tool.binding.digest)
                .eq(inventory(&mcp).values().map(|tool| &tool.binding.digest));
            state.mcp = mcp;
            state.search = search.options;
            state.search_status = search.status;
            Ok(())
        })?;
        if plugin_tools_changed {
            self.updates.publish_extension_packages_changed();
        }
        Ok(())
    }

    fn replace(
        &self,
        update: impl FnOnce(&mut EnvironmentToolState) -> Result<(), EnvironmentRuntimeError>,
    ) -> Result<(), EnvironmentRuntimeError> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| EnvironmentRuntimeError::Failed("Directory tool state poisoned".into()))?;
        let mut next = EnvironmentToolState {
            environment: state.environment.clone(),
            dynamic: state.dynamic.clone(),
            executables_enabled: state.executables_enabled,
            extension: state.extension.clone(),
            host: state.host.clone(),
            host_available: state.host_available,
            local: state.local.clone(),
            mcp: state.mcp.clone(),
            search: state.search.clone(),
            search_status: state.search_status.clone(),
            registry_generation: ToolRegistryGeneration::new(
                state
                    .registry_generation
                    .get()
                    .checked_add(1)
                    .ok_or_else(|| {
                        EnvironmentRuntimeError::Failed(
                            "Directory tool registry generation overflow".into(),
                        )
                    })?,
            ),
        };
        update(&mut next)?;
        let sources = std::iter::once(&self.application)
            .chain(next.extension.iter())
            .chain(next.environment.iter())
            .chain(next.dynamic.iter())
            .chain(next.host.iter())
            .chain(
                self.desktop_tools
                    .iter()
                    .filter(|_| next.executables_enabled),
            )
            .chain(next.local.iter())
            .chain(next.mcp.iter())
            .cloned()
            .collect();
        let generation =
            compose_tool_generation(sources, next.registry_generation, next.search.clone())
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let previous_catalog = self.reloadable.catalog();
        *state = next;
        self.reloadable.replace(generation);
        let catalog_changed = previous_catalog != self.reloadable.catalog();
        drop(state);
        // Notify only after installation. Configuration and provider events can precede
        // reconciliation, so they cannot serve as tool-catalog invalidations.
        if catalog_changed {
            self.updates.publish_agent_tools_changed(None);
        }
        Ok(())
    }

    pub(crate) fn record_reconcile_failure(&self, error: impl Into<String>) {
        self.reloadable.record_reconcile_failure(error);
    }

    pub(crate) fn tool_search_status(&self) -> ToolSearchEmbeddingStatus {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .search_status
            .clone()
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum EnvironmentRuntimeError {
    Unavailable,
    Busy,
    AccessRevisionConflict,
    PermissionRequired,
    Failed(String),
}

impl fmt::Display for EnvironmentRuntimeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Unavailable => formatter.write_str("local Directory switching is unavailable"),
            Self::Busy => formatter.write_str("a Turn is still active in the current Directory"),
            Self::AccessRevisionConflict => {
                formatter.write_str("the directory permissions changed")
            }
            Self::PermissionRequired => formatter.write_str(
                "the selected directory does not grant the capability required by this service",
            ),
            Self::Failed(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for EnvironmentRuntimeError {}

/// Decodes a projected Session workspace folder identity. Callers must authorize access separately.
pub(super) fn session_directory_from_workspace_id(
    dir_id: Option<&str>,
) -> Result<Option<(ash_protocol::SessionId, std::path::PathBuf)>, String> {
    let Some(identity) = dir_id.and_then(|id| id.strip_prefix("session:")) else {
        return Ok(None);
    };
    let (session, path) = identity
        .split_once(':')
        .ok_or("Invalid Session folder identity")?;
    let decode = |value: &str| {
        url::form_urlencoded::parse(value.as_bytes())
            .next()
            .map(|(key, _)| key.into_owned())
            .ok_or("Empty Session folder identity")
    };
    let session =
        ash_protocol::SessionId::new(decode(session)?).map_err(|error| error.to_string())?;
    let path = decode(path)?;
    if (!std::path::Path::new(&path).is_absolute()
        && ash_remote::RemoteDirPath::parse(&path).is_err())
        || path.contains('\0')
    {
        return Err("Session directory must be absolute".into());
    }
    Ok(Some((session, path.into())))
}

impl AppServer {
    /// Installs explicit execution targets without coupling them to the selected local directory.
    pub fn with_execution_environments(
        mut self,
        environments: Vec<exec_server::ExecutionEnvironment>,
    ) -> Result<Self, String> {
        if self.execution_tool_source.is_some() {
            return Err("execution environments are already installed".into());
        }
        if environments.is_empty() {
            return Ok(self);
        }
        let config = self.environment_config.clone();
        let store = self.config.clone();
        let (source, context_source) = crate::execution_environments::tool_source(
            environments,
            Arc::downgrade(&self.threads),
            Arc::new(move || {
                let tools = config
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .tools
                    .clone();
                match &store {
                    Some(store) => tools
                        .with_current_user_policy(store.committed_snapshot().values.exec_policy),
                    None => tools,
                }
            }),
        )?;
        if let Some(host) = &self.local_environment_host {
            host.tools
                .replace(|state| {
                    state.environment = Some(source.clone());
                    Ok(())
                })
                .map_err(|error| error.to_string())?;
        } else {
            let sources = std::iter::once(&self.app_tool_source)
                .chain(self.extension_tool_source.iter())
                .chain(self.dynamic_tool_source.iter())
                .cloned()
                .chain(std::iter::once(source.clone()))
                .collect();
            let generation = compose_tool_generation(
                sources,
                ToolRegistryGeneration::new(1),
                ToolSearchOptions::default(),
            )
            .map_err(|error| error.to_string())?
            .expect("environment source is present");
            self = self.with_tool_service(generation.tools, generation.policy);
        }
        let context_source =
            SessionExecutionRouter::new(&self.threads).workspace_evidence(context_source);
        let executor = self
            .turn_executor_snapshot()
            .with_context_source("execution-environments", context_source);
        self.environment_runtime_mut().turn_executor = executor.clone();
        if self.local_environment_host.is_none() {
            self.turn_backend.install_executor(executor);
        }
        self.execution_tool_source = Some(source);
        Ok(self)
    }

    pub(crate) fn with_extension_tool_source(
        mut self,
        extension: Option<ToolSource>,
    ) -> Result<Self, EnvironmentRuntimeError> {
        let Some(extension) = extension else {
            return Ok(self);
        };
        if let Some(tools) = self
            .local_environment_host
            .as_ref()
            .map(|host| Arc::clone(&host.tools))
        {
            tools.replace_extension(Some(extension.clone()))?;
        } else {
            let sources = std::iter::once(self.app_tool_source.clone())
                .chain(std::iter::once(extension.clone()))
                .chain(self.dynamic_tool_source.iter().cloned())
                .chain(self.execution_tool_source.iter().cloned())
                .collect();
            let generation = compose_tool_generation(
                sources,
                ToolRegistryGeneration::new(1),
                ToolSearchOptions::default(),
            )
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?
            .expect("an extension source produces a tool generation");
            self = self.with_tool_service(generation.tools, generation.policy);
        }
        self.extension_tool_source = Some(extension);
        Ok(self)
    }

    /// Installs client-hosted tools that execute through durable agent interactions.
    ///
    /// The definitions are validated and frozen before they enter the shared registry. A live
    /// connection must separately declare `DynamicTool` interaction support, list the exact hosted
    /// tool name, and subscribe to the target Thread before App Server can route an authorized
    /// invocation to it.
    pub fn with_dynamic_tools(
        mut self,
        specifications: Vec<ash_protocol::DynamicToolSpec>,
    ) -> Result<Self, DynamicToolCompositionError> {
        if self.dynamic_tool_source.is_some() {
            return Err(DynamicToolCompositionError::configuration(
                "dynamic tools are already installed",
            ));
        }
        let Some(composition) = compose_dynamic_tools(specifications)? else {
            return Ok(self);
        };
        let source = ToolSource::dynamic(composition);
        if let Some(tools) = self
            .local_environment_host
            .as_ref()
            .map(|host| Arc::clone(&host.tools))
        {
            tools
                .replace_dynamic(Some(source.clone()))
                .map_err(|error| DynamicToolCompositionError::configuration(error.to_string()))?;
        } else {
            let sources = std::iter::once(&self.app_tool_source)
                .chain(self.extension_tool_source.iter())
                .cloned()
                .chain(self.execution_tool_source.iter().cloned())
                .chain(std::iter::once(source.clone()))
                .collect();
            let generation = compose_tool_generation(
                sources,
                ToolRegistryGeneration::new(1),
                ToolSearchOptions::default(),
            )
            .map_err(|error| DynamicToolCompositionError::configuration(error.to_string()))?
            .expect("a dynamic source produces a tool generation");
            self = self.with_tool_service(generation.tools, generation.policy);
        }
        self.dynamic_tool_source = Some(source);
        Ok(self)
    }

    pub(super) fn tool_search_embedding_status(&self) -> ToolSearchEmbeddingStatus {
        self.local_environment_host
            .as_ref()
            .map(|host| host.tools.tool_search_status())
            .unwrap_or(ToolSearchEmbeddingStatus::Disabled)
    }

    pub(super) fn active_dir_id(&self) -> Option<ash_file_access::DirId> {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .selected_grant
            .as_ref()
            .map(|authorization| authorization.dir().id())
    }

    pub(super) fn reconcile_codebase_runtime(&self) -> Result<(), EnvironmentRuntimeError> {
        let Some(control) = self.environment_runtime_control() else {
            return Ok(());
        };
        control.reconcile_codebase_runtime()
    }

    pub(crate) fn with_local_environment_host(
        mut self,
        mcp: Option<ToolSource>,
        grants: DirGrantPolicy,
    ) -> Result<Self, EnvironmentRuntimeError> {
        if self.local_environment_host.is_some() {
            return Err(EnvironmentRuntimeError::Failed(
                "local Directory host is already installed".into(),
            ));
        }
        if matches!(self.environment_state, EnvironmentStateMode::Unconfigured) {
            return Err(EnvironmentRuntimeError::Failed(
                "local Directory host requires an explicit Directory state mode".into(),
            ));
        }
        let (search_config, providers, hook_config) = match &self.config {
            Some(config) => {
                let snapshot = config
                    .read_snapshot()
                    .map_err(|error| EnvironmentRuntimeError::Failed(error.0))?;
                (
                    snapshot.values.tool_search,
                    snapshot.values.providers,
                    snapshot.values.hooks,
                )
            }
            None => (
                ToolSearchConfig::default(),
                Default::default(),
                Default::default(),
            ),
        };
        let tools = EnvironmentToolRuntime::new(
            Arc::clone(&self.updates),
            self.browser_tool_source.clone(),
            super::computer_use::tool_source(
                &self.client_host,
                &self.network_policy,
                self.home.as_deref(),
            ),
            self.app_tool_source.clone(),
            self.execution_tool_source.clone(),
            mcp,
            self.dynamic_tool_source.clone(),
            self.extension_tool_source.clone(),
            &search_config,
            &providers,
            self.semantic_model_provider.clone(),
        )?;
        let base_policy = self.shared_action_policy(tools.reloadable.policy());
        let policy = Arc::new(match &self.approval_review_model {
            Some(factory) => {
                TurnActionPolicy::with_reviewer_factory(base_policy.clone(), factory.clone())
            }
            None => TurnActionPolicy::new(
                base_policy.clone(),
                ash_extension_api::ApprovalReviewer::Unavailable,
            ),
        });
        let hook_environment = Arc::downgrade(&self.environment_runtime);
        let hook_router =
            super::session_execution_router::SessionExecutionRouter::new(&self.threads);
        let hooks = Arc::new(
            DeclarativeHookRuntime::new(hook_config, base_policy)
                .with_tools_home(self.home.as_ref().map(|home| home.root().to_owned()))
                .with_workspace_grant_resolver(move |session, thread| {
                    let workspace = hook_environment
                        .upgrade()?
                        .read()
                        .unwrap_or_else(std::sync::PoisonError::into_inner)
                        .selected_grant
                        .clone()?;
                    [
                        Permission::DiscoverHooks,
                        Permission::ExecuteCommands,
                        Permission::ReadFiles,
                    ]
                    .into_iter()
                    .all(|permission| workspace.permissions().allows(permission))
                    .then_some(workspace)
                    .and_then(|workspace| {
                        hook_router.hook_workspace_grant(session, thread, workspace)
                    })
                }),
        );
        hooks.set_run_observer(Arc::new(super::hook_events::HookRunUpdates {
            threads: Arc::downgrade(&self.threads),
            updates: Arc::downgrade(&self.updates),
            published: std::sync::Mutex::new(BTreeMap::new()),
        }));
        self.multi_agent
            .install_hooks(hooks.clone())
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        self.updates.bind_hooks(hooks.clone());
        if let Some(watcher) = &self._config_watcher {
            watcher.bind_hooks(hooks.clone());
        }
        let mut executor = self
            .turn_executor_snapshot()
            .with_tool_service(tools.reloadable.tools(), policy)
            .with_hooks(hooks.clone())
            .with_thread_updates(self.thread_update_sink());
        executor = executor.with_extensions(Arc::clone(&self.agent_extensions));
        self.turn_backend.install_executor(executor.clone());
        self.environment_runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .turn_executor = executor;
        self.local_environment_host = Some(LocalEnvironmentHost {
            tools,
            hooks,
            grants,
        });
        self.use_current_environment_turn_backend();
        Ok(self)
    }

    pub(crate) fn with_environment_config(self, config: &ash_config::ResolvedConfig) -> Self {
        *self
            .environment_config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) =
            EnvironmentRuntimeConfig::from_resolved(config);
        self
    }

    pub(crate) fn local_tool_runtime(&self) -> Option<Arc<EnvironmentToolRuntime>> {
        self.local_environment_host
            .as_ref()
            .map(|host| Arc::clone(&host.tools))
    }

    pub(crate) fn local_hook_runtime(&self) -> Option<Arc<DeclarativeHookRuntime>> {
        self.local_environment_host
            .as_ref()
            .map(|host| Arc::clone(&host.hooks))
    }

    pub(crate) fn environment_runtime_control(&self) -> Option<EnvironmentRuntimeControl> {
        self.local_environment_host
            .as_ref()
            .map(|host| EnvironmentRuntimeControl {
                text_document_host: Arc::clone(&self.text_document_host),
                authority_gate: Arc::clone(&self.environment_runtime_gate),
                runtime: Arc::clone(&self.environment_runtime),
                web_configuration: Arc::clone(&self.web_configuration),
                language: Arc::clone(&self.language),
                tools: Arc::clone(&host.tools),
                threads: self.threads.clone(),
                multi_agent: Arc::clone(&self.multi_agent),
                project_agents: Arc::clone(&self.project_agents),
                team_memberships: Arc::clone(&self.team_memberships),
                model_instructions: Arc::clone(&self.model_instructions),
                turn_backend: self.turn_backend.clone(),
                updates: Arc::clone(&self.updates),
                hooks: Arc::clone(&host.hooks),
                config: self.config.clone(),
                grant_policy: host.grants.clone(),
                environment_config: Arc::clone(&self.environment_config),
                session_environments: Arc::clone(&self.session_environments),
                file_search: Arc::clone(&self.file_search),
                codebase_models: self.codebase_models.clone(),
                semantic_model_provider: self.semantic_model_provider.clone(),
                extension_hosts: self.extension_hosts.clone(),
            })
    }

    #[cfg(test)]
    pub(crate) fn switch_local_dir_root(
        &self,
        root: PathBuf,
    ) -> Result<PathBuf, EnvironmentRuntimeError> {
        let host = self
            .local_environment_host
            .as_ref()
            .ok_or(EnvironmentRuntimeError::Unavailable)?;
        let _environment_runtime = self.environment_runtime_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        self.ensure_directory_transition_is_idle()?;
        let dir = Dir::open_local(root)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let authorization = host.grants.grant(dir)?;
        self.activate_and_warm_dir_runtime(authorization, host)
    }

    /// Installs the first Directory before recovered execution is resumed. Durable active
    /// Turns are not live work yet, and need these services to reconcile their tools.
    pub(crate) fn initialize_local_dir_root(
        &self,
        root: PathBuf,
        policy: InitialDirGrantPolicy,
    ) -> Result<PathBuf, EnvironmentRuntimeError> {
        let host = self
            .local_environment_host
            .as_ref()
            .ok_or(EnvironmentRuntimeError::Unavailable)?;
        let _environment_runtime = self.environment_runtime_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let grant_span = StartupTrace::span("directory-initial-grant");
        let dir = Dir::open_local(root)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let authorization = match policy {
            InitialDirGrantPolicy::HostConfiguration => Grant::for_environment(
                dir,
                GrantSource::HostConfiguration,
                host_directory_capabilities(),
            ),
            InitialDirGrantPolicy::UserConfig => host.grants.grant(dir)?,
            InitialDirGrantPolicy::WebSession {
                dir: approved,
                permissions,
                authority_revision,
            } => {
                if dir != approved || approved.directory().ensure_current().is_err() {
                    return Err(EnvironmentRuntimeError::PermissionRequired);
                }
                let grant = host.grants.approve_web_directory(approved)?;
                let snapshot = self
                    .config
                    .as_ref()
                    .ok_or(EnvironmentRuntimeError::Unavailable)?
                    .read_snapshot()
                    .map_err(|error| EnvironmentRuntimeError::Failed(error.0))?;
                let inspection = Permissions::inspection();
                let unchanged_or_explicit = snapshot.revision == authority_revision
                    || snapshot
                        .values
                        .directory_grants
                        .explicit_permissions_for(&grant.dir().id())
                        .is_some();
                Grant::for_environment(
                    grant.dir().clone(),
                    GrantSource::HostConfiguration,
                    Permissions::new(grant.permissions().entries().filter(|permission| {
                        permissions.allows(*permission)
                            && (unchanged_or_explicit || inspection.allows(*permission))
                    })),
                )
            }
        };
        let authorization = if host.grants.is_web_session() {
            let snapshot = self
                .config
                .as_ref()
                .ok_or(EnvironmentRuntimeError::Unavailable)?
                .read_snapshot()
                .map_err(|error| EnvironmentRuntimeError::Failed(error.0))?;
            Grant::for_environment(
                authorization.dir().clone(),
                authorization.source(),
                snapshot
                    .values
                    .directory_grants
                    .restrict_issued_grant(&authorization),
            )
        } else {
            authorization
        };
        drop(grant_span);
        self.activate_and_warm_dir_runtime(authorization, host)
    }

    /// Bring active directory routes and the selected runtime up to date with a committed configuration.
    pub(super) fn reconcile_active_directory_grant(
        &self,
        config: &ash_config::ResolvedConfig,
    ) -> Result<(), EnvironmentRuntimeError> {
        let Some(runtime) = self.environment_runtime_control() else {
            return Ok(());
        };
        if runtime.is_web_session() {
            return runtime.reconcile_user_directory_grants(config);
        }
        runtime.reconcile_user_directory_routes(config)?;
        let active = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .selected_grant
            .clone();
        let Some(active) = active else {
            return Ok(());
        };
        match config
            .directory_grants
            .explicit_permissions_for(&active.dir().id())
        {
            Some(permissions) if permissions != active.permissions() => {
                self.switch_local_dir_root_with_permissions(
                    active.dir().canonical_path().to_owned(),
                    GrantSource::ExplicitUser,
                    permissions.clone(),
                )?;
                Ok(())
            }
            None if active.source() == GrantSource::ExplicitUser => {
                runtime.reconcile_user_directory_grants(config)
            }
            _ => Ok(()),
        }
    }

    pub(crate) fn switch_local_dir_root_with_permissions(
        &self,
        root: PathBuf,
        source: GrantSource,
        permissions: Permissions,
    ) -> Result<PathBuf, EnvironmentRuntimeError> {
        let host = self
            .local_environment_host
            .as_ref()
            .ok_or(EnvironmentRuntimeError::Unavailable)?;
        let _environment_runtime = self.environment_runtime_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        self.ensure_directory_transition_is_idle()?;
        let dir = Dir::open_local(root)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        self.activate_and_warm_dir_runtime(Grant::for_environment(dir, source, permissions), host)
    }

    pub(crate) fn approve_web_directory(&self, dir: Dir) -> Result<Grant, EnvironmentRuntimeError> {
        let host = self
            .local_environment_host
            .as_ref()
            .ok_or(EnvironmentRuntimeError::Unavailable)?;
        let approved = host.grants.approve_web_directory(dir.clone())?;
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let retained = runtime
            .dirs
            .values()
            .find(|entry| entry.grant.dir() == &dir && entry.grant.is_active());
        Ok(match retained {
            Some(entry) if host.grants.is_web_session() => Grant::for_environment(
                dir,
                GrantSource::HostConfiguration,
                Permissions::new(
                    approved
                        .permissions()
                        .entries()
                        .filter(|permission| entry.grant.permissions().allows(*permission)),
                ),
            ),
            _ => approved,
        })
    }

    pub(crate) fn authorize_local_dir_root(
        &self,
        root: PathBuf,
        grant: Option<(GrantSource, Permissions)>,
    ) -> Result<Grant, EnvironmentRuntimeError> {
        let host = self
            .local_environment_host
            .as_ref()
            .ok_or(EnvironmentRuntimeError::Unavailable)?;
        let dir = Dir::open_local(root)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        match grant {
            Some((source, permissions)) => Ok(Grant::for_environment(dir, source, permissions)),
            None => host.grants.grant(dir),
        }
    }

    /// Resolve the trusted launch directory to a service identifier without
    /// allowing the browser to supply or widen directory grants.
    pub(crate) fn browser_workspace_id(
        &self,
        root: &std::path::Path,
    ) -> Result<String, EnvironmentRuntimeError> {
        let dir = Dir::open_local(root)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let (id, dirs) = {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if let Some((id, _)) = runtime
                .dirs
                .iter()
                .find(|(_, entry)| entry.grant.dir().id() == dir.id())
            {
                return Ok(id.clone());
            }
            let grant = runtime
                .selected_grant
                .as_ref()
                .filter(|grant| grant.dir().id() == dir.id())
                .ok_or(EnvironmentRuntimeError::PermissionRequired)?;
            let id = dir.id().to_string();
            let mut dirs = runtime
                .dirs
                .iter()
                .map(|(id, dir)| (id.clone(), dir.grant.clone()))
                .collect::<Vec<_>>();
            dirs.sort_by_key(|(id, _)| runtime.primary_dir_id.as_ref() != Some(id));
            dirs.push((id.clone(), grant.clone()));
            (id, dirs)
        };
        self.activate_local_dirs(dirs)?;
        Ok(id)
    }

    pub(crate) fn activate_local_dirs(
        &self,
        mut dirs: Vec<(String, Grant)>,
    ) -> Result<Vec<(String, PathBuf, Permissions)>, EnvironmentRuntimeError> {
        let host = self
            .local_environment_host
            .as_ref()
            .ok_or(EnvironmentRuntimeError::Unavailable)?;
        if host.grants.is_web_session() {
            let snapshot = self
                .config
                .as_ref()
                .ok_or(EnvironmentRuntimeError::Unavailable)?
                .read_snapshot()
                .map_err(|error| EnvironmentRuntimeError::Failed(error.0))?;
            for (_, grant) in &mut dirs {
                let permissions = snapshot
                    .values
                    .directory_grants
                    .restrict_issued_grant(grant);
                if &permissions != grant.permissions() {
                    *grant =
                        Grant::for_environment(grant.dir().clone(), grant.source(), permissions)
                            .with_path_policy(grant.path_policy().clone());
                }
            }
        }
        let _environment_runtime = self.environment_runtime_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        // Existing windows retain their identifiers while another window binds
        // the same authorized directory under its own workspace identifier.
        // A removed directory or changed permission set never retains an alias.
        {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let aliases = runtime
                .dirs
                .iter()
                .filter(|(id, dir)| {
                    let grant = &dir.grant;
                    !dirs.iter().any(|(next_id, _)| next_id == *id)
                        && dirs.iter().any(|(_, next)| {
                            next.dir().id() == grant.dir().id()
                                && next.permissions() == grant.permissions()
                        })
                })
                .map(|(id, dir)| (id.clone(), dir.grant.clone()))
                .collect::<Vec<_>>();
            dirs.extend(aliases);
            // Display order belongs to the window. Keep the selected execution
            // directory while it remains authorized, so reordering folders does
            // not replace live processes or the Agent's execution context.
            if let Some(position) = dirs.iter().position(|(id, grant)| {
                runtime.primary_dir_id.as_ref() == Some(id)
                    && grant.is_active()
                    && runtime.selected_grant.as_ref().is_some_and(|current| {
                        current.dir() == grant.dir()
                            && current.source() == grant.source()
                            && current.permissions() == grant.permissions()
                            && current.is_active()
                    })
            }) {
                dirs.swap(0, position);
            }
        }
        // Opening another renderer repeats its workspace binding. Identical active
        // authorization is not a transition: preserve the executor, grants and watchers
        // even while a Turn waits for that renderer's approval. Compare the selected
        // root as well as the normalized mapping so reordering roots cannot switch it.
        let same_primary = dirs
            .first()
            .is_some_and(|(_, grant)| grant.is_active() && self.selected_grant_is_current(grant));
        if same_primary {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let unchanged = runtime.dirs.len() == dirs.len()
                && dirs.iter().all(|(id, next)| {
                    runtime
                        .dirs
                        .get(id)
                        .is_some_and(|current| current.can_retain(next))
                });
            if unchanged {
                return Ok(runtime
                    .dirs
                    .iter()
                    .map(|(id, dir)| {
                        let grant = &dir.grant;
                        (
                            id.clone(),
                            grant.dir().canonical_path().to_path_buf(),
                            grant.permissions().clone(),
                        )
                    })
                    .collect());
            }
        }
        self.ensure_directory_transition_is_idle()?;
        if dirs.is_empty() {
            host.hooks.unbind_dir();
            host.tools.replace_executable(None, false)?;
            if let Some(skills) = &self.skills {
                skills
                    .unbind_dir_root()
                    .map_err(EnvironmentRuntimeError::Failed)?;
            }
            if let Some(extension_hosts) = &self.extension_hosts {
                extension_hosts.unbind_dir();
            }
            let mut current = self
                .environment_runtime
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            current.dir_grants.clear();
            host.hooks.clear_session_dirs();
            let executor = current
                .turn_executor
                .clone()
                .without_context_source("codebase");
            let executor = match &self.home {
                Some(home) => executor
                    .with_harness_context_provider(Arc::new(HomeContext::new(Arc::clone(home)))),
                None => {
                    executor.with_instructions(Arc::new(ash_core::HarnessInstructions::default()))
                }
            };
            let mut next = EnvironmentRuntime::empty(executor);
            next.dir_grants = Arc::clone(&current.dir_grants);
            let previous = std::mem::replace(&mut *current, next);
            drop(current);
            retire_environment_runtime(previous, None, None, None);
            self.reset_language_dir_runtimes();
            return Ok(Vec::new());
        }
        let Some((primary_id, primary)) = dirs.first() else {
            unreachable!("empty directory sets are handled above");
        };
        let git_dirs = dirs
            .iter()
            .filter_map(|(id, grant)| {
                grant
                    .authorize(Permission::MutateRepository)
                    .ok()
                    .or_else(|| grant.authorize(Permission::InspectRepository).ok())
                    .map(|permission| (id.clone(), permission))
            })
            .collect::<Vec<_>>();
        let watch_dirs = dirs
            .iter()
            .filter_map(|(_, grant)| grant.authorize(Permission::WatchFiles).ok())
            .collect::<Vec<_>>();
        // Git requests discover repositories on demand. Binding file routes only
        // needs the authorized roots and can start discovery after preparation.
        let git = (!git_dirs.is_empty())
            .then(|| GitRuntime::new_for_dirs(git_dirs, Arc::clone(&self.updates)));
        let primary_id = primary_id.clone();
        let primary = primary.clone();
        let dirs = dirs.into_iter().collect::<BTreeMap<_, _>>();
        // Prepare every fallible added-directory resource before retiring the old
        // execution root. Restoring a map cannot resurrect a terminated process.
        let retained_ids = {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let ids = runtime
                .dirs
                .iter()
                .filter(|(id, current)| dirs.get(*id).is_some_and(|next| current.can_retain(next)))
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>();
            ids
        };
        let grep = Some(self.open_grep()?);
        let prepared = (|| {
            let mut directories = BTreeMap::new();
            for (id, grant) in &dirs {
                if retained_ids.contains(id) || id == &primary_id {
                    continue;
                }
                // Input order selects the primary; map ordering must not change its resource owner.
                let is_primary = id == &primary_id;
                let file_system = Arc::new(LocalFileSystem::new(grant.clone()));
                let file_system_watcher =
                    if !is_primary && grant.permissions().allows(Permission::WatchFiles) {
                        Some(
                            FileSystemWatcher::start_for_dir(
                                grant.dir().clone(),
                                Arc::clone(&self.updates),
                                id.clone(),
                            )
                            .map_err(|error| {
                                EnvironmentRuntimeError::Failed(format!(
                                    "failed to initialize dir folder watcher: {error}"
                                ))
                            })?,
                        )
                    } else {
                        None
                    };
                let content_search = if !grant.permissions().allows(Permission::SearchFiles) {
                    None
                } else {
                    grep.as_ref().and_then(|grep| {
                        let permission = grant.authorize(Permission::SearchFiles).ok()?;
                        ContentSearchService::new_authorized(permission, grep.clone())
                            .ok()
                            .map(Arc::new)
                    })
                };
                let terminals = if !grant.permissions().allows(Permission::ExecuteCommands) {
                    None
                } else {
                    let capability = grant
                        .authorize(Permission::ExecuteCommands)
                        .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?;
                    Some(Arc::new(self.create_terminal_service(capability).map_err(
                        |_| {
                            EnvironmentRuntimeError::Failed(
                                "failed to initialize dir folder terminal runtime".into(),
                            )
                        },
                    )?))
                };
                let debug_adapters = if !grant.permissions().allows(Permission::LoadConfig)
                    || !grant.permissions().allows(Permission::ExecuteCommands)
                {
                    None
                } else {
                    Some(Arc::new(
                        ash_debug_manager::DebugManager::new(
                            grant
                                .authorize(Permission::LoadConfig)
                                .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?,
                            grant
                                .authorize(Permission::ExecuteCommands)
                                .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?,
                            exec_server::terminal::safe_process_environment(),
                        )
                        .map_err(|_| {
                            EnvironmentRuntimeError::Failed(
                                "failed to initialize dir folder debug adapter runtime".into(),
                            )
                        })?,
                    ))
                };
                directories.insert(
                    id.clone(),
                    DirRuntime {
                        grant: grant.clone(),
                        file_system,
                        _file_system_watcher: file_system_watcher,
                        content_search,
                        terminals,
                        debug_adapters,
                    },
                );
            }
            Ok::<_, EnvironmentRuntimeError>(directories)
        })();
        let mut directories = prepared?;
        let retained = {
            let mut runtime = self
                .environment_runtime
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            retained_ids
                .into_iter()
                .filter_map(|id| runtime.dirs.remove(&id).map(|directory| (id, directory)))
                .collect::<BTreeMap<_, _>>()
        };
        if let Err(error) = self.activate_dir_runtime(primary.clone(), host) {
            self.environment_runtime
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .dirs
                .extend(retained);
            return Err(error);
        }
        if !retained.contains_key(&primary_id) {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            directories.insert(
                primary_id.clone(),
                DirRuntime {
                    grant: primary,
                    file_system: runtime
                        .selected_file_system
                        .clone()
                        .expect("activated directory has a filesystem"),
                    _file_system_watcher: None,
                    content_search: runtime.workspace.content_search.clone(),
                    terminals: runtime.execution.terminals.clone(),
                    debug_adapters: runtime.execution.debug_adapters.clone(),
                },
            );
        }
        directories.extend(retained);
        let watcher = git
            .as_ref()
            .filter(|_| !watch_dirs.is_empty())
            .map(|git| git.start_watching(self.config.clone(), watch_dirs));
        let (previous_watcher, previous_directories) = {
            let mut runtime = self
                .environment_runtime
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let previous_watcher = runtime.workspace._git_watcher.take();
            let previous_directories = std::mem::replace(&mut runtime.dirs, directories);
            if let Some(primary) = runtime.dirs.get(&primary_id) {
                let search = primary.content_search.clone();
                let terminals = primary.terminals.clone();
                let adapters = primary.debug_adapters.clone();
                runtime.workspace.content_search = search;
                runtime.execution.terminals = terminals;
                runtime.execution.debug_adapters = adapters;
            }
            runtime.primary_dir_id = Some(primary_id);
            runtime.workspace.git = git;
            runtime.workspace._git_watcher = watcher;
            runtime.schedule_grep_warmup();
            (previous_watcher, previous_directories)
        };
        drop(previous_watcher);
        for (_, directory) in previous_directories {
            directory.retire(None, None, None);
        }
        self.reset_language_dir_runtimes();
        Ok(dirs
            .into_iter()
            .map(|(id, authorization)| {
                (
                    id,
                    authorization.dir().canonical_path().to_path_buf(),
                    authorization.permissions().clone(),
                )
            })
            .collect())
    }

    pub(super) fn list_session_dirs(
        &self,
        session_id: &SessionId,
    ) -> Result<SessionDirEntrySnapshotSet, EnvironmentRuntimeError> {
        ensure_session_exists(&self.threads, session_id)?;
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if runtime.selected_grant.is_none() {
            return Err(EnvironmentRuntimeError::Unavailable);
        }
        Ok(session_dir_snapshots(&runtime.dir_grants, session_id))
    }

    pub(super) fn hook_session_grants(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<Grant>, EnvironmentRuntimeError> {
        ensure_session_exists(&self.threads, session_id)?;
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if runtime.selected_grant.is_none() {
            return Err(EnvironmentRuntimeError::Unavailable);
        }
        Ok(runtime.dir_grants.session_grants(session_id))
    }

    pub(super) fn refresh_project_hooks(&self, dir: &Dir) {
        if let Some(host) = &self.local_environment_host {
            let access = Arc::clone(
                &self
                    .environment_runtime
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .dir_grants,
            );
            for session_id in access.sessions_granted_dir(dir) {
                refresh_session_hooks(&host.hooks, &access, &session_id);
            }
        }
    }

    pub(super) fn add_session_dir(
        &self,
        session_id: &SessionId,
        root: PathBuf,
        permissions: ash_file_access::Permissions,
    ) -> Result<(PathBuf, Mutation, SessionDirEntrySnapshotSet), EnvironmentRuntimeError> {
        ensure_session_exists(&self.threads, session_id)?;
        let _environment_runtime = self.environment_runtime_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let (primary, dir_grants) = {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let primary = runtime
                .selected_grant
                .as_ref()
                .map(|authorization| authorization.dir().clone())
                .ok_or(EnvironmentRuntimeError::Unavailable)?;
            (primary, Arc::clone(&runtime.dir_grants))
        };
        let requested = if root.is_absolute() {
            root
        } else {
            primary.canonical_path().join(root)
        };
        let dir = Dir::open_local(requested)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let path = dir.canonical_path().to_path_buf();
        let authorization = Grant::for_session_tree(
            session_id.clone(),
            dir,
            GrantSource::ExplicitUser,
            permissions,
        );
        let mutation = dir_grants
            .add_dir(session_id.clone(), authorization)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        self.reconcile_session_dir_consumers(session_id)?;
        if matches!(mutation, Mutation::AddedDir | Mutation::AddedSource)
            && let Some(hooks) = self.local_hook_runtime()
        {
            let cancellation = ash_async_utils::CancellationSource::new();
            if let Err(error) = hooks.event(
                &core_api::HookEventRequest {
                    event: ash_protocol::HookEvent::DirectoryAdded,
                    scope: core_api::HookEventScope::Session {
                        session_id: session_id.clone(),
                    },
                    subject: Some(path.display().to_string()),
                    tool_name: None,
                },
                &cancellation.token(),
            ) {
                log::warn!("DirectoryAdded Hook failed: {error}");
            }
        }
        let snapshots = session_dir_snapshots(&dir_grants, session_id);
        Ok((path, mutation, snapshots))
    }

    pub(super) fn move_session_dir(
        &self,
        session_id: &SessionId,
        root: PathBuf,
        permissions: Permissions,
    ) -> Result<(PathBuf, SessionDirEntrySnapshotSet), EnvironmentRuntimeError> {
        ensure_session_exists(&self.threads, session_id)?;
        let (primary, contributions) = {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let primary = runtime
                .selected_grant
                .as_ref()
                .ok_or(EnvironmentRuntimeError::Unavailable)?;
            let contributions = runtime
                ._dir_contributions
                .clone()
                .ok_or(EnvironmentRuntimeError::Unavailable)?;
            (primary.dir().canonical_path().to_path_buf(), contributions)
        };
        let current = contributions
            .session_directory(session_id)
            .unwrap_or(primary);
        // Resolve the path on the App Server host so remote sessions use their own filesystem.
        let requested = if let Ok(suffix) = root.strip_prefix("~") {
            dirs::home_dir()
                .ok_or(EnvironmentRuntimeError::Unavailable)?
                .join(suffix)
        } else {
            current.join(root)
        };
        let dir = Dir::open_local(requested)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let path = dir.canonical_path().to_path_buf();
        let inspection = if permissions.allows(Permission::InspectRepository) {
            RepositoryInspection::Allowed
        } else {
            RepositoryInspection::Omit
        };
        let environment = contributions
            .environment_for_directory(&path, inspection)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let (path, _, snapshots) = self.add_session_dir(session_id, path, permissions)?;
        // Turn context is immutable once assembled; only later snapshots see this selection.
        contributions.move_session(session_id.clone(), environment);
        if current != path
            && let Some(hooks) = self.local_hook_runtime()
        {
            let cancellation = ash_async_utils::CancellationSource::new();
            if let Err(error) = hooks.event(
                &core_api::HookEventRequest {
                    event: ash_protocol::HookEvent::CwdChanged,
                    scope: core_api::HookEventScope::Session {
                        session_id: session_id.clone(),
                    },
                    subject: Some(path.display().to_string()),
                    tool_name: None,
                },
                &cancellation.token(),
            ) {
                log::warn!("CwdChanged Hook failed: {error}");
            }
        }
        Ok((path, snapshots))
    }

    pub(super) fn remove_session_dir(
        &self,
        session_id: &SessionId,
        root: &std::path::Path,
    ) -> Result<(Mutation, SessionDirEntrySnapshotSet), EnvironmentRuntimeError> {
        ensure_session_exists(&self.threads, session_id)?;
        let _environment_runtime = self.environment_runtime_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let dir_grants = {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if runtime.selected_grant.is_none() {
                return Err(EnvironmentRuntimeError::Unavailable);
            }
            Arc::clone(&runtime.dir_grants)
        };
        let mutation = dir_grants.remove_dir(session_id, root);
        let reconciled = self.reconcile_session_dir_consumers(session_id);
        if let Some(contributions) = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            ._dir_contributions
            .as_ref()
        {
            contributions.forget_ungranted_session_directory(session_id);
        }
        self.terminate_revoked_terminal_sessions();
        reconciled?;
        let snapshots = session_dir_snapshots(&dir_grants, session_id);
        Ok((mutation, snapshots))
    }

    pub(super) fn set_session_directory_grant(
        &self,
        session_id: &SessionId,
        root: &std::path::Path,
        expected_revision: u64,
        permissions: ash_file_access::Permissions,
    ) -> Result<(Mutation, SessionDirEntrySnapshotSet), EnvironmentRuntimeError> {
        ensure_session_exists(&self.threads, session_id)?;
        let _environment_runtime = self.environment_runtime_gate.lock().map_err(|_| {
            EnvironmentRuntimeError::Failed("Environment runtime gate poisoned".into())
        })?;
        let dir_grants = {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if runtime.selected_grant.is_none() {
                return Err(EnvironmentRuntimeError::Unavailable);
            }
            Arc::clone(&runtime.dir_grants)
        };
        let mutation = dir_grants
            .set_permissions(session_id, root, expected_revision, permissions)
            .map_err(|error| match error {
                ash_file_access::AccessError::RevisionConflict { .. } => {
                    EnvironmentRuntimeError::AccessRevisionConflict
                }
                other => EnvironmentRuntimeError::Failed(other.to_string()),
            })?;
        let reconciled = self.reconcile_session_dir_consumers(session_id);
        self.terminate_revoked_terminal_sessions();
        reconciled?;
        let snapshots = session_dir_snapshots(&dir_grants, session_id);
        Ok((mutation, snapshots))
    }

    fn reconcile_session_dir_consumers(
        &self,
        session_id: &SessionId,
    ) -> Result<(), EnvironmentRuntimeError> {
        let (access, customizations) = {
            let runtime = self
                .environment_runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            (
                Arc::clone(&runtime.dir_grants),
                runtime._dir_contributions.clone(),
            )
        };
        if let Some(host) = &self.local_environment_host {
            refresh_session_hooks(&host.hooks, &access, session_id);
        }
        let instruction_dirs = access
            .snapshot_for(session_id, Permission::LoadInstructions)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?
            .map(|snapshot| snapshot.authorizations().to_vec())
            .unwrap_or_default();
        let watched_dirs = access
            .snapshot_for(session_id, Permission::WatchFiles)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?
            .map(|snapshot| snapshot.authorizations().to_vec())
            .unwrap_or_default();
        let language_roots = language_roots_for(
            &self
                .environment_runtime
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        self.language
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain_dir_roots(language_roots);
        if let Some(customizations) = &customizations {
            customizations.reconcile_session(session_id, instruction_dirs);
        }
        let desired = watched_dirs
            .into_iter()
            .map(|authorization| {
                (
                    authorization.dir().canonical_path().to_path_buf(),
                    authorization,
                )
            })
            .collect::<BTreeMap<_, _>>();
        let mut runtime = self
            .environment_runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        runtime
            .workspace
            .session_dir_watchers
            .retain(|(candidate_session, root), _| {
                candidate_session != session_id || desired.contains_key(root)
            });
        runtime
            .workspace
            .session_dir_search
            .retain(|(candidate_session, root), _| {
                if candidate_session != session_id {
                    return true;
                }
                access
                    .authorize(session_id, root, Permission::SearchFiles)
                    .ok()
                    .flatten()
                    .is_some()
            });
        let Some(customizations) = customizations else {
            return Ok(());
        };
        for (root, dir) in desired {
            let key = (session_id.clone(), root);
            if let Some(existing) = runtime.workspace.session_dir_watchers.get_mut(&key) {
                existing.authorization = dir;
                continue;
            }
            let watcher = FileSystemWatcher::start_for_session_directory(
                dir.dir().clone(),
                Arc::clone(&self.updates),
                session_id.clone(),
                customizations.clone(),
            )
            .map_err(|error| {
                EnvironmentRuntimeError::Failed(format!(
                    "failed to initialize directory watcher: {error}"
                ))
            })?;
            runtime.workspace.session_dir_watchers.insert(
                key,
                SessionDirEntryWatcher {
                    authorization: dir,
                    _watcher: watcher,
                },
            );
        }
        Ok(())
    }

    pub(super) fn clear_session_dirs(&self, session_id: &SessionId) {
        let executor = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .turn_executor
            .clone();
        executor.close_code_mode_session(session_id);
        self.release_session_directory_resources(session_id);
    }

    pub(super) fn release_session_directory_resources(&self, session_id: &SessionId) {
        let _environment_runtime = self
            .environment_runtime_gate
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut runtime = self
            .environment_runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        runtime.turn_executor.close_directory_code_mode(session_id);
        runtime.dir_grants.clear_session(session_id);
        runtime
            .workspace
            .session_dir_watchers
            .retain(|(candidate, _), _| candidate != session_id);
        runtime
            .workspace
            .session_dir_search
            .retain(|(candidate, _), _| candidate != session_id);
        if let Some(customizations) = &runtime._dir_contributions {
            customizations.remove_session(session_id);
        }
        if let Some(host) = &self.local_environment_host {
            host.hooks.remove_session(session_id);
        }
        drop(runtime);
        self.terminate_revoked_terminal_sessions();
    }

    fn activate_and_warm_dir_runtime(
        &self,
        authorization: Grant,
        host: &LocalEnvironmentHost,
    ) -> Result<PathBuf, EnvironmentRuntimeError> {
        let current_root = authorization.dir().canonical_path().to_path_buf();
        if let Some(root) = self.activate_dir_runtime(authorization, host)? {
            self.environment_runtime
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .schedule_grep_warmup();
            return Ok(root);
        }
        Ok(current_root)
    }

    fn activate_dir_runtime(
        &self,
        authorization: Grant,
        host: &LocalEnvironmentHost,
    ) -> Result<Option<PathBuf>, EnvironmentRuntimeError> {
        if self.selected_grant_is_current(&authorization) {
            return Ok(None);
        }
        let result = if !authorization
            .permissions()
            .allows(Permission::ExecuteCommands)
        {
            self.commit_limited_dir_runtime(authorization, host)
        } else {
            let environment_config = self
                .environment_config
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .clone();
            let dir_grants = self
                .environment_runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .dir_grants
                .clone();
            let grep = {
                let _span = StartupTrace::span("directory-grep");
                self.open_grep()?
            };
            let tools_span = StartupTrace::span("directory-tools");
            let local = compose_local_tools_with_config(
                authorization.clone(),
                &environment_config.tools,
                dir_grants,
                Arc::clone(&grep),
                Arc::clone(&self.file_search),
                Some(self.text_document_host.clone()),
                self.threads.clone(),
                Arc::clone(&self.session_environments),
            )
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
            drop(tools_span);
            self.commit_full_environment_runtime(authorization, local, grep, host)
        };
        if result.is_ok() {
            self.reset_language_dir_runtimes();
        }
        result.map(Some)
    }

    fn reset_language_dir_runtimes(&self) {
        let environment = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Ok(mut language) = self.language.lock() {
            language.reset_dirs();
            language.retain_dir_roots(language_roots_for(&environment));
        }
    }

    fn commit_limited_dir_runtime(
        &self,
        authorization: Grant,
        host: &LocalEnvironmentHost,
    ) -> Result<PathBuf, EnvironmentRuntimeError> {
        let dir = authorization.dir().clone();
        let canonical_root = dir.canonical_path().to_path_buf();
        self.revoke_cloud_index_for_dir(&dir);
        let file_system = Arc::new(LocalFileSystem::new(authorization.clone()));
        let search_span = StartupTrace::span("directory-search");
        let grep = if authorization.permissions().allows(Permission::SearchFiles) {
            Some(self.open_grep()?)
        } else {
            None
        };
        let content_search = grep
            .as_ref()
            .map(|grep| {
                let permission = authorization
                    .authorize(Permission::SearchFiles)
                    .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?;
                ContentSearchService::new_authorized(permission, grep.clone())
                    .map(Arc::new)
                    .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))
            })
            .transpose()?;
        let codebase = if authorization.permissions().allows(Permission::SearchFiles) {
            Some(self.open_codebase_runtime(
                dir.clone(),
                grep.clone().map(|s| s as Arc<dyn grep::Search>),
            )?)
        } else {
            None
        };
        let symbol_index = codebase
            .as_ref()
            .map(|codebase| self.open_symbol_index_runtime(codebase))
            .transpose()?;
        if let Some(codebase) = &codebase {
            self.retry_persisted_cloud_index_deletion(codebase);
        }
        drop(search_span);
        let git_span = StartupTrace::span("directory-git");
        let git = authorization
            .authorize(Permission::InspectRepository)
            .ok()
            .map(|permission| GitRuntime::new_deferred(permission, Arc::clone(&self.updates)));
        drop(git_span);
        let dir_grants = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .dir_grants
            .clone();
        let contributions_span = StartupTrace::span("directory-agent-contributions");
        let customizations = DirContributions::discover(
            &canonical_root,
            dir_grants,
            authorization.authorize(Permission::LoadInstructions).ok(),
            self.home.clone(),
            authorization
                .authorize(Permission::InspectRepository)
                .map_or(RepositoryInspection::Omit, RepositoryInspection::OnSnapshot),
        )
        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        drop(contributions_span);
        let watch_span = StartupTrace::span("directory-file-watcher");
        let file_system_watcher = if authorization.permissions().allows(Permission::WatchFiles) {
            Some(
                match (&codebase, &symbol_index) {
                    (Some(codebase), Some(symbol_index)) => {
                        FileSystemWatcher::start_with_observers(
                            dir,
                            Arc::clone(&self.updates),
                            Arc::clone(codebase),
                            Arc::clone(symbol_index),
                            None,
                            customizations.clone(),
                        )
                    }
                    _ => FileSystemWatcher::start(dir, Arc::clone(&self.updates)),
                }
                .map_err(|error| {
                    EnvironmentRuntimeError::Failed(format!(
                        "failed to initialize filesystem watcher: {error}"
                    ))
                })?,
            )
        } else {
            None
        };
        drop(watch_span);

        host.hooks.unbind_dir();
        host.tools.replace_executable(None, false)?;
        self.bind_dir_skills(&authorization)?;
        if let Some(extension_hosts) = &self.extension_hosts {
            extension_hosts.unbind_dir();
        }
        let mut current = self
            .environment_runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        current.dir_grants.clear();
        host.hooks.clear_session_dirs();
        let next = EnvironmentRuntime {
            selected_grant: Some(authorization),
            selected_file_system: Some(file_system),
            dirs: BTreeMap::new(),
            primary_dir_id: None,
            _dir_contributions: Some(Arc::clone(&customizations)),
            dir_grants: Arc::clone(&current.dir_grants),
            turn_executor: current
                .turn_executor
                .clone()
                .with_harness_context_provider(
                    SessionExecutionRouter::new(&self.threads)
                        .harness(customizations, self.home.clone()),
                )
                .without_context_source("codebase"),
            workspace: WorkspaceRuntime {
                _file_system_watcher: file_system_watcher,
                session_dir_watchers: BTreeMap::new(),
                _git_watcher: None,
                git: git.clone(),
                content_search,
                session_dir_search: BTreeMap::new(),
                grep,
                grep_warmup: None,
                grep_warmup_workers: Vec::new(),
                codebase,
                symbol_index,
                codebase_semantic: None,
                codebase_semantic_job: None,
                cloud_codebase: None,
            },
            execution: ExecutionRuntime {
                terminals: None,
                projectless_terminal_grant: None,
                session_terminals: None,
                debug_adapters: None,
            },
        };
        let previous = std::mem::replace(&mut *current, next);
        drop(current);
        retire_environment_runtime(previous, None, None, None);
        Ok(canonical_root)
    }

    fn commit_full_environment_runtime(
        &self,
        authorization: Grant,
        local: crate::local_tools::LocalToolComposition,
        grep: Arc<grep::Service>,
        host: &LocalEnvironmentHost,
    ) -> Result<PathBuf, EnvironmentRuntimeError> {
        let environment_config = self
            .environment_config
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let dir = authorization.dir().clone();
        let file_system = Arc::new(LocalFileSystem::new(authorization.clone()));
        let search_span = StartupTrace::span("directory-search");
        let codebase = if authorization.permissions().allows(Permission::SearchFiles) {
            Some(self.open_codebase_runtime(dir.clone(), Some(grep.clone()))?)
        } else {
            None
        };
        let symbol_index = codebase
            .as_ref()
            .map(|codebase| self.open_symbol_index_runtime(codebase))
            .transpose()?;
        let codebase_semantic = codebase
            .as_ref()
            .map(|codebase| self.open_codebase_semantic(codebase))
            .transpose()?
            .flatten();
        let codebase_semantic_job =
            codebase_semantic
                .as_ref()
                .and_then(
                    |service| match SemanticIndexJobController::start(Arc::clone(service)) {
                        Ok(job) => Some(job),
                        Err(error) => {
                            log::warn!("semantic codebase job is unavailable: {error}");
                            None
                        }
                    },
                );
        let cloud_codebase = codebase
            .as_ref()
            .and_then(|codebase| self.open_cloud_codebase_controller(codebase));
        drop(search_span);
        let canonical_root = dir.canonical_path().to_path_buf();
        let dir_grants = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .dir_grants
            .clone();
        let contributions_span = StartupTrace::span("directory-agent-contributions");
        let customizations = DirContributions::discover(
            &canonical_root,
            dir_grants,
            authorization.authorize(Permission::LoadInstructions).ok(),
            self.home.clone(),
            authorization
                .authorize(Permission::InspectRepository)
                .map_or(RepositoryInspection::Omit, RepositoryInspection::OnSnapshot),
        )
        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        drop(contributions_span);
        let git_span = StartupTrace::span("directory-git");
        let git = authorization
            .authorize(Permission::MutateRepository)
            .ok()
            .or_else(|| authorization.authorize(Permission::InspectRepository).ok())
            .map(|permission| GitRuntime::new_deferred(permission, Arc::clone(&self.updates)));
        drop(git_span);
        let watch_span = StartupTrace::span("directory-file-watcher");
        let file_system_watcher = if authorization.permissions().allows(Permission::WatchFiles) {
            Some(
                match (&codebase, &symbol_index) {
                    (Some(codebase), Some(symbol_index)) => {
                        FileSystemWatcher::start_with_observers(
                            dir.clone(),
                            Arc::clone(&self.updates),
                            Arc::clone(codebase),
                            Arc::clone(symbol_index),
                            codebase_semantic_job.clone(),
                            customizations.clone(),
                        )
                    }
                    _ => FileSystemWatcher::start(dir.clone(), Arc::clone(&self.updates)),
                }
                .map_err(|error| {
                    EnvironmentRuntimeError::Failed(format!(
                        "failed to initialize filesystem watcher: {error}"
                    ))
                })?,
            )
        } else {
            None
        };
        drop(watch_span);
        let action_policy_revision = local.action_policy_revision().clone();
        let local = if let Some(codebase) = &codebase {
            local.with_service(Arc::new(
                CodebaseRetrievalTool::new(
                    agent_search_authorization(&authorization, &environment_config.tools)?,
                    codebase.retrieval(),
                    symbol_index.as_ref().map(|index| index.index()),
                    codebase_semantic.clone(),
                    cloud_codebase.clone(),
                )
                .with_action_policy_revision(action_policy_revision),
            ))
        } else {
            local
        };
        let turn_backend: Arc<dyn ash_core::TurnExecutionBackend> = self.turn_backend.clone();
        let local = append_multi_agent_tools(
            local,
            &self.multi_agent,
            &self.team_memberships,
            &self.project_agents,
            &self.model_instructions,
            &self.threads,
            host.hooks.clone(),
            &turn_backend,
            Some(&customizations),
        );
        let local_port = local
            .into_tool_source()
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        let (existing_search, existing_terminals) = {
            let current = self
                .environment_runtime
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            (
                current.workspace.content_search.clone(),
                current.execution.terminals.clone(),
            )
        };
        if let Some(search) = existing_search {
            search.cancel_all();
        }
        let content_search = authorization
            .authorize(Permission::SearchFiles)
            .ok()
            .map(|permission| ContentSearchService::new_authorized(permission, grep.clone()))
            .transpose()
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?
            .map(Arc::new);
        let terminal_capability = authorization
            .authorize(Permission::ExecuteCommands)
            .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?;
        let terminals = match existing_terminals {
            Some(terminals) => {
                terminals.terminate_all();
                terminals.set_dir(terminal_capability).map_err(|_| {
                    EnvironmentRuntimeError::Failed("failed to switch terminal runtime".into())
                })?;
                terminals
            }
            None => Arc::new(
                self.create_terminal_service(terminal_capability)
                    .map_err(|_| {
                        EnvironmentRuntimeError::Failed(
                            "failed to initialize terminal runtime".into(),
                        )
                    })?,
            ),
        };
        // Execution permission does not imply permission to read launch configuration.
        // Optional services must not prevent an otherwise authorized directory from starting.
        let debug_adapters = if authorization.permissions().allows(Permission::LoadConfig) {
            Some(Arc::new(
                ash_debug_manager::DebugManager::new(
                    authorization
                        .authorize(Permission::LoadConfig)
                        .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?,
                    authorization
                        .authorize(Permission::ExecuteCommands)
                        .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?,
                    exec_server::terminal::safe_process_environment(),
                )
                .map_err(|_| {
                    EnvironmentRuntimeError::Failed(
                        "failed to initialize debug adapter runtime".into(),
                    )
                })?,
            ))
        } else {
            None
        };
        if authorization
            .permissions()
            .allows(Permission::DiscoverHooks)
        {
            host.hooks
                .bind_dir(dir.clone())
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
        } else {
            host.hooks.unbind_dir();
        }
        customizations.bind_hooks(Arc::clone(&host.hooks));
        host.tools.replace_executable(Some(local_port), true)?;
        let skills_span = StartupTrace::span("directory-skills");
        self.bind_dir_skills(&authorization)?;
        drop(skills_span);
        let context_source = if let Some(codebase) = &codebase {
            Some(Arc::new(CodebaseRetrievalContextSource::new(
                codebase
                    .retrieval()
                    .with_authorization(agent_search_authorization(
                        &authorization,
                        &environment_config.tools,
                    )?)
                    .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?,
                symbol_index.as_ref().map(|index| index.index()),
                codebase_semantic.clone(),
                cloud_codebase.clone(),
                self.config.clone(),
            )))
        } else {
            None
        };
        let extension_authorization = if authorization
            .permissions()
            .allows(Permission::DiscoverPlugins)
        {
            Some(
                authorization
                    .authorize(Permission::DiscoverPlugins)
                    .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?,
            )
        } else {
            None
        };
        if let Some(extension_hosts) = &self.extension_hosts {
            extension_hosts.unbind_dir();
        }
        let mut current = self
            .environment_runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        current.dir_grants.clear();
        host.hooks.clear_session_dirs();
        let next = EnvironmentRuntime {
            selected_grant: Some(authorization),
            selected_file_system: Some(file_system),
            dirs: BTreeMap::new(),
            primary_dir_id: None,
            _dir_contributions: Some(Arc::clone(&customizations)),
            dir_grants: Arc::clone(&current.dir_grants),
            turn_executor: {
                let router = SessionExecutionRouter::new(&self.threads);
                let executor = current.turn_executor.clone().with_harness_context_provider(
                    router.clone().harness(customizations, self.home.clone()),
                );
                match context_source {
                    Some(source) => {
                        executor.with_context_source("codebase", router.workspace_evidence(source))
                    }
                    None => executor.without_context_source("codebase"),
                }
            },
            workspace: WorkspaceRuntime {
                _file_system_watcher: file_system_watcher,
                session_dir_watchers: BTreeMap::new(),
                _git_watcher: None,
                git: git.clone(),
                content_search: content_search.clone(),
                session_dir_search: BTreeMap::new(),
                grep: Some(grep),
                grep_warmup: None,
                grep_warmup_workers: Vec::new(),
                codebase,
                symbol_index,
                codebase_semantic,
                codebase_semantic_job,
                cloud_codebase,
            },
            execution: ExecutionRuntime {
                terminals: Some(Arc::clone(&terminals)),
                projectless_terminal_grant: None,
                session_terminals: None,
                debug_adapters: debug_adapters.clone(),
            },
        };
        let previous = std::mem::replace(&mut *current, next);
        drop(current);
        retire_environment_runtime(
            previous,
            content_search.as_ref(),
            Some(&terminals),
            debug_adapters.as_ref(),
        );
        if let Some(extension_hosts) = &self.extension_hosts
            && let Some(extension_authorization) = extension_authorization
            && extension_hosts.bind_dir(extension_authorization).is_err()
        {
            log::warn!("failed to bind executable Editor Extensions to the new dir");
        }
        let git_watch_span = StartupTrace::span("directory-git-watcher");
        let git_watcher = git
            .as_ref()
            .filter(|_| {
                self.environment_runtime
                    .read()
                    .unwrap_or_else(|p| p.into_inner())
                    .selected_grant
                    .as_ref()
                    .is_some_and(|grant| grant.permissions().allows(Permission::WatchFiles))
            })
            .map(|git| {
                let watch_dirs = self
                    .environment_runtime
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .selected_grant
                    .as_ref()
                    .and_then(|grant| grant.authorize(Permission::WatchFiles).ok())
                    .into_iter()
                    .collect();
                git.start_watching(self.config.clone(), watch_dirs)
            });
        drop(git_watch_span);
        let mut runtime = self
            .environment_runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        runtime.workspace._git_watcher = git_watcher;
        Ok(canonical_root)
    }

    fn bind_dir_skills(&self, grant: &Grant) -> Result<(), EnvironmentRuntimeError> {
        let Some(skills) = &self.skills else {
            return Ok(());
        };
        let result = if grant.permissions().allows(Permission::DiscoverSkills) {
            skills.bind_dir_root(grant.dir().canonical_path().to_path_buf())
        } else {
            skills.unbind_dir_root()
        };
        result.map(|_| ()).map_err(|error| {
            EnvironmentRuntimeError::Failed(format!(
                "failed to bind Directory Skill source: {error}"
            ))
        })
    }

    fn selected_grant_is_current(&self, authorization: &Grant) -> bool {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        runtime.selected_grant.as_ref().is_some_and(|current| {
            current.dir() == authorization.dir()
                && current.source() == authorization.source()
                && current.permissions() == authorization.permissions()
                && current.is_active()
                && authorization.is_active()
                && (!authorization.permissions().allows(Permission::SearchFiles)
                    || runtime.workspace.content_search.is_some())
                && (!authorization
                    .permissions()
                    .allows(Permission::ExecuteCommands)
                    || runtime.execution.terminals.is_some())
        })
    }

    #[cfg(test)]
    pub(crate) fn selected_dir_allows(&self, permission: Permission) -> bool {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .selected_grant
            .as_ref()
            .is_some_and(|grant| grant.permissions().allows(permission))
    }

    pub(super) fn environment_features(&self) -> (bool, bool, bool, bool, bool, bool, bool) {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let switchable = self.local_environment_host.is_some();
        (
            switchable || runtime.selected_file_system.is_some(),
            switchable || runtime.workspace.git.is_some(),
            switchable || runtime.workspace.content_search.is_some(),
            switchable || runtime.workspace.codebase.is_some(),
            (switchable && !self.cloud_codebase_providers.is_empty())
                || runtime.workspace.cloud_codebase.is_some(),
            switchable || runtime.execution.terminals.is_some(),
            switchable || runtime.execution.debug_adapters.is_some(),
        )
    }

    pub(super) fn extension_dir_authorization(&self) -> Option<ash_file_access::Authorization> {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .selected_grant
            .as_ref()?
            .authorize(Permission::DiscoverPlugins)
            .ok()
    }

    fn open_grep(&self) -> Result<Arc<grep::Service>, EnvironmentRuntimeError> {
        let backend = self
            .environment_config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .grep_backend;
        grep::Service::installed(backend, self.environment_state.runtime())
            .map(Arc::new)
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))
    }

    fn open_codebase_runtime(
        &self,
        dir: Dir,
        search: Option<Arc<dyn grep::Search>>,
    ) -> Result<Arc<CodebaseRuntime>, EnvironmentRuntimeError> {
        let dir_id = dir.id();
        let store = match &self.environment_state {
            EnvironmentStateMode::Persistent(state) => CodebaseStore::open(state, &dir_id)
                .map_err(|error| {
                    EnvironmentRuntimeError::Failed(format!(
                        "failed to lock Codebase storage: {error}"
                    ))
                })?,
            EnvironmentStateMode::Ephemeral => CodebaseStore::memory(),
            EnvironmentStateMode::Unconfigured => {
                return Err(EnvironmentRuntimeError::Failed(
                    "Directory state mode is not configured".into(),
                ));
            }
        };
        CodebaseRuntime::open(dir, Arc::new(store), search).map_err(|error| {
            EnvironmentRuntimeError::Failed(format!("failed to open Codebase: {error}"))
        })
    }

    pub(super) fn codebase_service(&self) -> Result<Arc<CodebaseRuntime>, RpcError> {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .workspace
            .codebase
            .clone()
            .ok_or_else(|| RpcError::new(-32090, AppServerErrorName::CodebaseUnavailable))
    }

    pub(super) fn grep_index_context(&self) -> Result<(Arc<grep::Service>, Dir), RpcError> {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let root = runtime
            .selected_grant
            .as_ref()
            .map(|authorization| authorization.dir().clone())
            .ok_or_else(|| RpcError::new(-32050, AppServerErrorName::SearchUnavailable))?;
        let service = runtime
            .workspace
            .grep
            .clone()
            .ok_or_else(|| RpcError::new(-32050, AppServerErrorName::SearchUnavailable))?;
        Ok((service, root))
    }

    fn open_symbol_index_runtime(
        &self,
        codebase: &Arc<CodebaseRuntime>,
    ) -> Result<Arc<SymbolIndexRuntime>, EnvironmentRuntimeError> {
        SymbolIndexRuntime::open(codebase.index(), codebase.store()).map_err(|error| {
            EnvironmentRuntimeError::Failed(format!("failed to open symbol index: {error}"))
        })
    }

    pub(super) fn symbol_index_service(&self) -> Result<Arc<SymbolIndexRuntime>, RpcError> {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .workspace
            .symbol_index
            .clone()
            .ok_or_else(|| RpcError::new(-32092, AppServerErrorName::CodebaseSymbolsUnavailable))
    }

    fn open_codebase_semantic(
        &self,
        codebase: &Arc<CodebaseRuntime>,
    ) -> Result<Option<Arc<CodebaseSemanticService>>, EnvironmentRuntimeError> {
        open_codebase_semantic_runtime(
            codebase,
            self.codebase_models.as_ref(),
            self.semantic_model_provider.as_ref(),
            self.config.as_ref(),
        )
    }

    pub(crate) fn codebase_semantic_service(&self) -> Option<Arc<CodebaseSemanticService>> {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .workspace
            .codebase_semantic
            .clone()
    }

    pub(super) fn codebase_semantic_job(&self) -> Option<Arc<SemanticIndexJobController>> {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .workspace
            .codebase_semantic_job
            .clone()
    }

    fn open_cloud_codebase_controller(
        &self,
        codebase: &Arc<CodebaseRuntime>,
    ) -> Option<Arc<CloudCodebaseController>> {
        if self.cloud_codebase_providers.is_empty() {
            return None;
        }
        let dir_id = codebase.root().id();
        let digest = dir_id
            .as_str()
            .strip_prefix("sha256:")
            .unwrap_or(dir_id.as_str());
        let storage = self
            .cloud_codebase_storage_root
            .as_ref()
            .map_or(CloudCodebaseStorage::Memory, |root| {
                CloudCodebaseStorage::Persistent(root.join(format!("{digest}.sqlite3")))
            });
        match CloudCodebaseController::open(
            codebase.index(),
            self.cloud_codebase_providers.clone(),
            storage,
        ) {
            Ok(controller) => Some(controller),
            Err(error) => {
                log::warn!("cloud codebase authority is unavailable: {error}");
                None
            }
        }
    }

    fn revoke_cloud_index_for_dir(&self, dir: &Dir) {
        let mut runtime = self
            .environment_runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let same_root = runtime
            .selected_grant
            .as_ref()
            .is_some_and(|authorization| authorization.dir() == dir);
        let controller = if same_root {
            if let Some(authorization) = runtime.selected_grant.as_ref() {
                authorization.revoke();
            }
            runtime.workspace.cloud_codebase.take()
        } else {
            None
        };
        drop(runtime);
        if let Some(controller) = controller
            && controller.revoke().is_err()
        {
            log::warn!("cloud codebase deletion remains pending after directory access revocation");
        }
    }

    fn retry_persisted_cloud_index_deletion(&self, codebase: &Arc<CodebaseRuntime>) {
        let Some(controller) = self.open_cloud_codebase_controller(codebase) else {
            return;
        };
        if controller.revoke().is_err() {
            log::warn!("cloud codebase deletion remains pending for the directory");
        }
    }

    pub(super) fn cloud_codebase_service(&self) -> Result<Arc<CloudCodebaseController>, RpcError> {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .workspace
            .cloud_codebase
            .clone()
            .ok_or_else(|| RpcError::new(-32093, AppServerErrorName::CloudCodebaseUnavailable))
    }

    /// Directory discovery is independent of the visible Workspace. Returned selectors carry no
    /// authority: the ordinary filesystem endpoints check current permissions on every use.
    pub(crate) fn resolve_file_path(
        &self,
        path: &std::path::Path,
    ) -> Result<FsResolvePathResult, RpcError> {
        use std::path::Component;
        let path = dunce::simplified(path);
        if self
            .local_environment_host
            .as_ref()
            .is_some_and(|host| host.grants.is_web_session())
            && let Some(route) = self.documents_processor.web_file_route(path)
        {
            return Ok(route);
        }
        if let Some(route) = self.web_configuration_route(path) {
            return Ok(route);
        }
        if !path.is_absolute()
            || path
                .components()
                .any(|part| matches!(part, Component::ParentDir))
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let catalog = self
            .threads
            .list_thread_catalog()
            .map_err(super::core_error)?;
        let runtime = self.directory_runtime_for_request()?;
        let mut candidates = Vec::new();
        let mut add = |dir: &Dir, target: FsDirectoryTarget| {
            // Match aliases of the granted root without resolving the leaf: creating a missing
            // file must work, and each operation's existing path policy still checks symlinks.
            let root = [dir.requested_path(), dir.canonical_path()]
                .into_iter()
                .find(|root| ash_utils_path::strip_native_prefix(path, root).is_ok());
            if let Some(root) = root {
                candidates.push(FsResolvePathResult {
                    root: root.to_path_buf(),
                    target,
                    exact_file: None,
                });
            }
        };
        for (id, dir) in &runtime.dirs {
            if dir.grant.authorize(Permission::BrowseFiles).is_ok() {
                add(
                    dir.grant.dir(),
                    FsDirectoryTarget::Environment { dir_id: id.clone() },
                );
            }
        }
        // Thread catalog reads do not replay conversations. Managed worktree bindings and extra
        // Session grants remain owned by DirGrants, including archived conversations.
        let mut sessions = std::collections::HashSet::new();
        for entry in catalog {
            let session_id = entry.session_id;
            if let Ok(Some(scope)) = runtime
                .dir_grants
                .thread_scope(&entry.thread.thread_id, Permission::BrowseFiles)
            {
                let dir = scope.primary().dir();
                add(
                    dir,
                    FsDirectoryTarget::Session {
                        session_directory:
                            ash_app_server_protocol::protocol::environment::SessionDirSelector {
                                session_id: session_id.clone(),
                                path: dir.canonical_path().to_path_buf(),
                            },
                    },
                );
            }
            if sessions.insert(session_id.clone()) {
                for grant in runtime.dir_grants.list(&session_id) {
                    if let Ok(Some(_)) = runtime.dir_grants.authorize(
                        &session_id,
                        grant.dir().canonical_path(),
                        Permission::BrowseFiles,
                    ) {
                        add(grant.dir(), FsDirectoryTarget::Session { session_directory: ash_app_server_protocol::protocol::environment::SessionDirSelector { session_id: session_id.clone(), path: grant.dir().canonical_path().to_path_buf() } });
                    }
                }
            }
        }
        // The most specific route is stable regardless of the selected conversation. At equal
        // roots prefer the environment route, then the stable Session identity.
        candidates.sort_by(|a, b| {
            b.root
                .components()
                .count()
                .cmp(&a.root.components().count())
                .then_with(|| match (&a.target, &b.target) {
                    (
                        FsDirectoryTarget::Environment { dir_id: a },
                        FsDirectoryTarget::Environment { dir_id: b },
                    ) => a.cmp(b),
                    (FsDirectoryTarget::Environment { .. }, FsDirectoryTarget::Session { .. }) => {
                        std::cmp::Ordering::Less
                    }
                    (FsDirectoryTarget::Session { .. }, FsDirectoryTarget::Environment { .. }) => {
                        std::cmp::Ordering::Greater
                    }
                    (
                        FsDirectoryTarget::Session {
                            session_directory: a,
                        },
                        FsDirectoryTarget::Session {
                            session_directory: b,
                        },
                    ) => a.session_id.as_str().cmp(b.session_id.as_str()),
                })
        });
        candidates
            .into_iter()
            .next()
            .ok_or_else(|| RpcError::new(-32043, AppServerErrorName::PermissionRequired))
    }

    // Root changes temporarily extract retained routes while rebuilding the execution
    // owner. Requests must wait for that transaction, then keep its table stable with
    // the read guard until they have acquired the existing service instance.
    fn directory_runtime_for_request(
        &self,
    ) -> Result<RwLockReadGuard<'_, EnvironmentRuntime>, RpcError> {
        let _transition = self
            .environment_runtime_gate
            .lock()
            .map_err(|_| RpcError::new(-32070, AppServerErrorName::EnvironmentUnavailable))?;
        Ok(self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner))
    }

    pub(super) fn file_system_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<Arc<dyn FileSystem>, RpcError> {
        self.environment_file_system_route(dir_id)
            .map(FileSystemRoute::into_files)
    }

    fn environment_file_system_route(
        &self,
        dir_id: Option<&str>,
    ) -> Result<FileSystemRoute, RpcError> {
        if self
            .local_environment_host
            .as_ref()
            .is_some_and(|host| host.grants.is_web_session())
        {
            let snapshot = self
                .config
                .as_ref()
                .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
                .read_snapshot()
                .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?;
            self.environment_runtime_control()
                .ok_or_else(|| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?
                .reconcile_user_directory_grants(&snapshot.values)
                .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?;
        }
        if self
            .local_environment_host
            .as_ref()
            .is_some_and(|host| host.grants.is_web_session())
            && let Some(files) = self.documents_processor.web_file_system(dir_id)?
        {
            return Ok(FileSystemRoute::ExactFile(files));
        }
        if let Some(files) = self.web_configuration_file_system(dir_id)? {
            return Ok(FileSystemRoute::ExactFile(files));
        }
        let runtime = self.directory_runtime_for_request()?;
        if let Some(dir_id) = dir_id {
            return runtime
                .dirs
                .get(dir_id)
                .map(|dir| FileSystemRoute::Directory(Arc::clone(&dir.file_system)))
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        runtime
            .selected_file_system
            .clone()
            .map(FileSystemRoute::Directory)
            .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::FileSystemUnavailable))
    }

    pub(super) fn authorized_file_system_route(
        &self,
        target: FileSystemTarget<'_>,
        permission: Permission,
    ) -> Result<FileSystemRoute, RpcError> {
        match target {
            FileSystemTarget::Environment(dir_id) => {
                let route = self.environment_file_system_route(dir_id)?;
                route
                    .files()
                    .ensure_permission(permission)
                    .map_err(RpcError::from)?;
                Ok(route)
            }
            FileSystemTarget::Session { session_id, root } => {
                let authorization = self.session_dir_authorization(session_id, root, permission)?;
                Ok(FileSystemRoute::Directory(Arc::new(
                    LocalFileSystem::from_authorization(authorization),
                )))
            }
        }
    }

    pub(super) fn copy_directory_entry(
        &self,
        source: FileSystemTarget<'_>,
        source_path: &Path,
        target: FileSystemTarget<'_>,
        target_path: &Path,
    ) -> Result<(), RpcError> {
        let source = match source {
            FileSystemTarget::Session { session_id, root } => {
                let read =
                    self.session_dir_authorization(session_id, root, Permission::ReadFiles)?;
                let browse =
                    self.session_dir_authorization(session_id, root, Permission::BrowseFiles)?;
                Some(Arc::new(
                    LocalFileSystem::from_authorizations(read, [browse]).map_err(RpcError::from)?,
                ))
            }
            FileSystemTarget::Environment(_) => self
                .authorized_file_system_route(source, Permission::ReadFiles)?
                .into_directory(),
        };
        let target = self
            .authorized_file_system_route(target, Permission::WriteFiles)?
            .into_directory();
        let (Some(source), Some(target)) = (source, target) else {
            return Err(RpcError::from(FileSystemError::PermissionDenied(
                "copy requires two directory grants".into(),
            )));
        };
        source
            .copy_to(source_path, target.as_ref(), target_path)
            .map_err(RpcError::from)
    }

    pub(super) fn file_system_service_for_session_directory(
        &self,
        selector: &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        permission: Permission,
    ) -> Result<Arc<dyn FileSystem>, RpcError> {
        self.authorized_file_system_route(
            FileSystemTarget::Session {
                session_id: &selector.session_id,
                root: &selector.path,
            },
            permission,
        )
        .map(FileSystemRoute::into_files)
    }

    pub(super) fn language_dir_root_for(
        &self,
        dir_id: Option<&str>,
        session_directory: Option<
            &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        >,
    ) -> Result<Dir, RpcError> {
        if dir_id.is_some() && session_directory.is_some() {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let projected = session_directory_from_workspace_id(dir_id)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let session = session_directory
            .map(|selector| (&selector.session_id, selector.path.as_path()))
            .or_else(|| projected.as_ref().map(|(id, root)| (id, root.as_path())));
        if let Some((session_id, path)) = session {
            let grant = self.session_folder_grant(session_id, path)?;
            let language = grant
                .authorize(Permission::UseLanguageServices)
                .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?;
            grant
                .authorize(Permission::ExecuteCommands)
                .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?;
            return Ok(language.dir().clone());
        }
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let authorization = match dir_id {
            Some(id) => runtime
                .dirs
                .get(id)
                .map(|dir| &dir.grant)
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?,
            None => runtime.selected_grant.as_ref().ok_or_else(|| {
                RpcError::new(-32040, AppServerErrorName::LanguageServiceUnavailable)
            })?,
        };
        authorization
            .authorize(Permission::UseLanguageServices)
            .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?;
        authorization
            .authorize(Permission::ExecuteCommands)
            .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?;
        Ok(authorization.dir().clone())
    }

    pub(super) fn git_runtime_service(&self) -> Result<Arc<GitRuntime>, RpcError> {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .workspace
            .git
            .clone()
            .ok_or_else(|| RpcError::new(-32060, AppServerErrorName::GitWorkspaceUnavailable))
    }

    pub(super) fn content_search_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<Arc<ContentSearchService>, RpcError> {
        let runtime = self.directory_runtime_for_request()?;
        if let Some(dir_id) = dir_id {
            return runtime
                .dirs
                .get(dir_id)
                .and_then(|dir| dir.content_search.clone())
                .ok_or_else(|| RpcError::new(-32050, AppServerErrorName::SearchUnavailable));
        }
        runtime
            .workspace
            .content_search
            .clone()
            .ok_or_else(|| RpcError::new(-32050, AppServerErrorName::SearchUnavailable))
    }

    pub(super) fn content_search_service_for_session_directory(
        &self,
        selector: &ash_app_server_protocol::protocol::environment::SessionDirSelector,
    ) -> Result<Arc<ContentSearchService>, RpcError> {
        let dir = self.session_dir_authorization(
            &selector.session_id,
            &selector.path,
            Permission::SearchFiles,
        )?;
        let key = (
            selector.session_id.clone(),
            dir.dir().canonical_path().to_path_buf(),
        );
        let mut runtime = self
            .environment_runtime
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(search) = runtime.workspace.session_dir_search.get(&key) {
            return Ok(Arc::clone(search));
        }
        let grep = runtime
            .workspace
            .grep
            .clone()
            .ok_or_else(|| RpcError::new(-32050, AppServerErrorName::SearchUnavailable))?;
        let search = Arc::new(
            ContentSearchService::new_authorized(dir, grep)
                .map_err(|_| RpcError::new(-32043, AppServerErrorName::PermissionRequired))?,
        );
        runtime
            .workspace
            .session_dir_search
            .insert(key, Arc::clone(&search));
        Ok(search)
    }

    pub(super) fn terminal_service(
        &self,
    ) -> Result<Arc<exec_server::terminal::TerminalService>, RpcError> {
        self.terminal_service_for(None)
    }

    pub(super) fn session_dir_authorization(
        &self,
        session_id: &SessionId,
        root: &std::path::Path,
        permission: Permission,
    ) -> Result<ash_file_access::Authorization, RpcError> {
        let threads = self
            .threads
            .list_session_threads(session_id)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        if threads.is_empty() {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        // Session identities cross a path-string boundary. Collapse Windows verbatim
        // aliases before looking up the grant, while retaining the same permission proof.
        let root = ash_utils_absolute_path::canonicalize_native(root).map_err(|error| {
            log::warn!("Session terminal directory canonicalization failed: {error}");
            RpcError::new(-32602, AppServerErrorName::InvalidParams)
        })?;
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let authorization = runtime
            .dir_grants
            .authorize(session_id, &root, permission)
            .map_err(|error| {
                log::warn!(
                    "Session terminal directory grant rejected {permission:?} for {}: {error}",
                    root.display()
                );
                RpcError::new(-32064, AppServerErrorName::TerminalOperationFailed)
            })?;
        if let Some(authorization) = authorization {
            return Ok(authorization);
        }
        // A managed directory is accessible only through a Thread in this Session tree.
        // Do not turn knowing a managed path into a grant for another Session's files.
        for thread in threads {
            if let Some(scope) = runtime
                .dir_grants
                .thread_scope(&thread.thread_id, permission)
                .map_err(|error| {
                    log::warn!(
                        "Session terminal thread grant rejected {permission:?} for {}: {error}",
                        root.display()
                    );
                    RpcError::new(-32064, AppServerErrorName::TerminalOperationFailed)
                })?
            {
                if scope.primary().dir().canonical_path() == root {
                    return Ok(scope.primary().clone());
                }
            }
        }
        log::warn!(
            "Session terminal directory has no matching {permission:?} grant: {}",
            root.display()
        );
        Err(RpcError::new(
            -32064,
            AppServerErrorName::TerminalOperationFailed,
        ))
    }

    /// Resolves an exact projected folder through the grants owned by its Session.
    pub(super) fn session_folder_grant(
        &self,
        session_id: &SessionId,
        root: &std::path::Path,
    ) -> Result<Grant, RpcError> {
        let denied = || RpcError::new(-32043, AppServerErrorName::PermissionRequired);
        let root = ash_utils_absolute_path::canonicalize_native(root).map_err(|_| denied())?;
        let threads = self
            .threads
            .list_session_threads(session_id)
            .map_err(|_| denied())?;
        if threads.is_empty() {
            return Err(denied());
        }
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let matches_root =
            |grant: &Grant| grant.dir().canonical_path() == root && grant.is_active();
        if let Some(grant) = runtime
            .dir_grants
            .session_grants(session_id)
            .into_iter()
            .find(matches_root)
        {
            return Ok(grant);
        }
        // A managed checkout may run LSP only while its execution workspace permits it.
        if !runtime
            .selected_grant
            .as_ref()
            .is_some_and(allows_language_services)
        {
            return Err(denied());
        }
        threads
            .iter()
            .filter_map(|thread| runtime.dir_grants.thread_grant(&thread.thread_id))
            .find(matches_root)
            .ok_or_else(denied)
    }

    /// Records where the Turn ran. Filesystem operations authorize access separately.
    pub(super) fn bound_turn_directory(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Option<ash_protocol::SessionExecutionTarget> {
        self.environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .dir_grants
            .thread_dir(thread_id)
            .map(|dir| ash_protocol::SessionExecutionTarget::Local {
                root: dir.canonical_path().to_path_buf(),
            })
    }

    pub(super) fn thread_directory(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Option<ash_protocol::SessionExecutionTarget>, RpcError> {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let scope = runtime
            .dir_grants
            .thread_scope(thread_id, Permission::ReadFiles)
            .map_err(|_| RpcError::new(-32064, AppServerErrorName::TerminalOperationFailed))?;
        Ok(
            scope.map(|scope| ash_protocol::SessionExecutionTarget::Local {
                root: scope.primary().dir().canonical_path().to_path_buf(),
            }),
        )
    }

    fn terminate_revoked_terminal_sessions(&self) {
        for terminals in self.configured_terminal_services() {
            terminals.terminate_revoked_dirs();
        }
    }

    pub(super) fn terminal_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<Arc<exec_server::terminal::TerminalService>, RpcError> {
        if let Some((session_id, path)) = Self::session_directory_from_workspace_id(dir_id)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?
        {
            let authorization =
                self.session_dir_authorization(&session_id, &path, Permission::ExecuteCommands)?;
            return self.session_terminal_service(&session_id, &authorization);
        }
        let _transition = self
            .environment_runtime_gate
            .lock()
            .map_err(|_| RpcError::new(-32070, AppServerErrorName::EnvironmentUnavailable))?;
        let mut runtime = self
            .environment_runtime
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(dir_id) = dir_id {
            return runtime
                .dirs
                .get(dir_id)
                .and_then(|dir| dir.terminals.clone())
                .ok_or_else(|| RpcError::new(-32060, AppServerErrorName::TerminalUnavailable));
        }
        if runtime.execution.terminals.is_none()
            && runtime.dirs.is_empty()
            && runtime.selected_grant.is_none()
            && self
                .local_environment_host
                .as_ref()
                .is_some_and(|host| matches!(host.grants, DirGrantPolicy::UserConfig(_)))
        {
            // An empty native window has no project grant. Give only its interactive
            // terminal an execution root; never activate home as a workspace or use
            // this path to bypass a selected folder's restricted permissions.
            let root = dirs::home_dir()
                .and_then(|path| Dir::open_local(path).ok())
                .ok_or_else(|| RpcError::new(-32060, AppServerErrorName::TerminalUnavailable))?;
            let grant = Grant::for_environment(
                root,
                GrantSource::HostConfiguration,
                Permissions::new([Permission::ExecuteCommands]),
            );
            let authorization = grant
                .authorize(Permission::ExecuteCommands)
                .map_err(|_| RpcError::new(-32060, AppServerErrorName::TerminalUnavailable))?;
            let service = self
                .create_terminal_service(authorization)
                .map_err(|_| RpcError::new(-32064, AppServerErrorName::TerminalOperationFailed))?;
            runtime.execution.projectless_terminal_grant = Some(grant);
            runtime.execution.terminals = Some(Arc::new(service));
        }
        runtime
            .execution
            .terminals
            .clone()
            .ok_or_else(|| RpcError::new(-32060, AppServerErrorName::TerminalUnavailable))
    }

    pub(super) fn session_terminal_service(
        &self,
        session_id: &SessionId,
        authorization: &Authorization,
    ) -> Result<Arc<exec_server::terminal::TerminalService>, RpcError> {
        let source = self
            .agent_processor()
            .session_view(session_id)?
            .execution_target;
        let mut runtime = self
            .environment_runtime
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(primary) = &runtime.execution.terminals {
            return Ok(Arc::clone(primary));
        }
        // A projectless Agents window has no selected Terminal owner. Reuse the
        // Session source's configured owner; creation still uses its Session grant.
        if let Some(ash_protocol::SessionExecutionTarget::Local { root }) = source {
            if let Some(directory) = runtime
                .dirs
                .values()
                .find(|dir| dir.grant.dir().canonical_path() == root)
            {
                if let Some(service) = &directory.terminals {
                    return Ok(Arc::clone(service));
                }
            }
        }
        if runtime.execution.session_terminals.is_none() {
            let service = self
                .create_terminal_service(authorization.clone())
                .map_err(|_| RpcError::new(-32064, AppServerErrorName::TerminalOperationFailed))?;
            runtime.execution.session_terminals = Some(Arc::new(service));
        }
        Ok(Arc::clone(
            runtime.execution.session_terminals.as_ref().unwrap(),
        ))
    }

    pub(super) fn configured_terminal_services(
        &self,
    ) -> Vec<Arc<exec_server::terminal::TerminalService>> {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut services = Vec::new();
        if let Some(primary) = &runtime.execution.terminals {
            services.push(Arc::clone(primary));
        }
        if let Some(session) = &runtime.execution.session_terminals {
            services.push(Arc::clone(session));
        }
        for service in runtime
            .dirs
            .values()
            .filter_map(|dir| dir.terminals.as_ref())
        {
            if !services
                .iter()
                .any(|existing| Arc::ptr_eq(existing, service))
            {
                services.push(Arc::clone(service));
            }
        }
        services
    }

    pub(super) fn debug_adapter_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<Arc<ash_debug_manager::DebugManager>, RpcError> {
        let runtime = self.directory_runtime_for_request()?;
        if let Some(dir_id) = dir_id {
            return runtime
                .dirs
                .get(dir_id)
                .and_then(|dir| dir.debug_adapters.clone())
                .ok_or_else(|| RpcError::new(-32070, AppServerErrorName::DebugAdapterUnavailable));
        }
        runtime
            .execution
            .debug_adapters
            .clone()
            .ok_or_else(|| RpcError::new(-32070, AppServerErrorName::DebugAdapterUnavailable))
    }

    pub(super) fn configured_debug_adapter_services(
        &self,
    ) -> Vec<Arc<ash_debug_manager::DebugManager>> {
        let runtime = self
            .environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut services = Vec::new();
        if let Some(primary) = &runtime.execution.debug_adapters {
            services.push(Arc::clone(primary));
        }
        for service in runtime
            .dirs
            .values()
            .filter_map(|dir| dir.debug_adapters.as_ref())
        {
            if !services
                .iter()
                .any(|existing| Arc::ptr_eq(existing, service))
            {
                services.push(Arc::clone(service));
            }
        }
        services
    }

    pub(super) fn turn_executor_snapshot(&self) -> TurnExecutor {
        self.environment_runtime
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .turn_executor
            .clone()
    }

    fn ensure_directory_transition_is_idle(&self) -> Result<(), EnvironmentRuntimeError> {
        if self
            .threads
            .has_active_turns()
            .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?
        {
            return Err(EnvironmentRuntimeError::Busy);
        }
        Ok(())
    }
}

pub(super) fn refresh_session_hooks(
    hooks: &DeclarativeHookRuntime,
    access: &DirGrants,
    session_id: &SessionId,
) {
    // Hook declarations are a projection of committed directory grants. A broken config
    // cannot prevent the other grant consumers from reconciling or invalidate the mutation.
    if let Err(error) = hooks.refresh_session_dirs(session_id, || {
        session_hook_bindings(access, session_id).map_err(|error| error.to_string())
    }) {
        log::warn!("failed to refresh directory Hooks: {error}");
    }
}

/// Loads the complete authorized Hook set before either registration or filesystem refresh
/// commits it. A rejected document must not be interpreted as an empty declaration set.
pub(super) fn session_hook_bindings(
    access: &DirGrants,
    session_id: &SessionId,
) -> Result<Vec<(ash_config::HooksConfig, Grant)>, EnvironmentRuntimeError> {
    let mut bindings = Vec::new();
    for grant in access.session_grants(session_id) {
        if !grant.permissions().allows(Permission::DiscoverHooks)
            || !grant.permissions().allows(Permission::ExecuteCommands)
        {
            continue;
        }
        let discovery = grant
            .authorize(Permission::DiscoverHooks)
            .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?;
        let (_, hooks) = discovery
            .execute(
                grant.subject(),
                grant.dir(),
                Permission::DiscoverHooks,
                || read_dir_hooks(grant.dir()),
            )
            .map_err(|_| EnvironmentRuntimeError::PermissionRequired)??;
        bindings.push((hooks, grant));
    }
    Ok(bindings)
}

pub(super) fn read_dir_config(
    root: &Dir,
) -> Result<ash_config::DirConfigDocument, EnvironmentRuntimeError> {
    DirConfigStore::open(
        root.canonical_path().join(".ash/config.toml"),
        DirConfigScope::new(root.id()),
    )
    .read_document()
    .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))
}

pub(super) fn read_dir_hooks(
    root: &Dir,
) -> Result<(PathBuf, ash_config::HooksConfig), EnvironmentRuntimeError> {
    ash_config::read_project_hooks(root)
        .map(|document| (document.path, document.hooks))
        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))
}

fn session_dir_snapshots(access: &DirGrants, session_id: &SessionId) -> SessionDirEntrySnapshotSet {
    let dirs = access
        .list(session_id)
        .iter()
        .map(|entry| SessionDirEntrySnapshot {
            path: entry.dir().canonical_path().to_path_buf(),
            permissions: entry.permissions().clone(),
        })
        .collect();
    SessionDirEntrySnapshotSet {
        revision: access.revision(session_id),
        dirs,
    }
}

fn ensure_session_exists(
    threads: &ThreadController,
    session_id: &SessionId,
) -> Result<(), EnvironmentRuntimeError> {
    if threads
        .list_session_threads(session_id)
        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?
        .is_empty()
    {
        return Err(EnvironmentRuntimeError::Failed(format!(
            "Session {session_id} has no Threads"
        )));
    }
    Ok(())
}

fn append_multi_agent_tools(
    local: crate::local_tools::LocalToolComposition,
    coordinator: &Arc<MultiAgentCoordinator>,
    teams: &Arc<std::sync::OnceLock<Arc<ash_teams::TeamCoordinator>>>,
    project_agents: &Arc<std::sync::OnceLock<Arc<dyn agent::ProjectAgentResolver>>>,
    model_instructions: &Arc<ash_models_manager::ModelInstructionCatalog>,
    threads: &Arc<ThreadController>,
    hooks: Arc<dyn core_api::HookService>,
    turn_backend: &Arc<dyn ash_core::TurnExecutionBackend>,
    customizations: Option<&Arc<DirContributions>>,
) -> crate::local_tools::LocalToolComposition {
    let action_policy_revision = local.action_policy_revision().clone();
    let local = local.with_service(Arc::new(
        UpdatePlanToolService::new(Arc::clone(threads), hooks)
            .with_action_policy_revision(action_policy_revision.clone()),
    ));
    let local = local.with_service(Arc::new(GoalToolService::new(
        Arc::clone(threads),
        action_policy_revision.clone(),
    )));
    let local = local.with_service(Arc::new(advisor::AdvisorToolService::new(
        Arc::clone(threads),
        action_policy_revision.clone(),
    )));
    let local = match customizations {
        Some(catalogs) => local.with_service(Arc::new(
            super::instruction_operations::InstructionToolService::new(
                Arc::clone(catalogs),
                action_policy_revision.clone(),
            ),
        )),
        None => local,
    };
    let mut multi_agent = MultiAgentToolService::new(
        Arc::clone(coordinator),
        Arc::clone(threads),
        Arc::clone(turn_backend),
        action_policy_revision,
    )
    .with_model_instructions(Arc::clone(model_instructions))
    .with_teams(Arc::clone(teams))
    .with_project_agents(Arc::clone(project_agents));
    if let Some(customizations) = customizations {
        multi_agent = multi_agent.with_dir_contributions(customizations.clone());
    }
    local.with_service(Arc::new(multi_agent))
}

fn open_codebase_semantic_runtime(
    codebase: &Arc<CodebaseRuntime>,
    fixed_models: Option<&CodebaseModels>,
    provider: Option<&Arc<dyn SemanticModelProvider>>,
    config: Option<&Arc<ConfigStore>>,
) -> Result<Option<Arc<CodebaseSemanticService>>, EnvironmentRuntimeError> {
    let configured_models;
    let models = match fixed_models {
        Some(models) => models,
        None => {
            let (Some(provider), Some(config)) = (provider, config) else {
                return Ok(None);
            };
            let Some(resolved) = resolve_configured_codebase_models(provider, config) else {
                return Ok(None);
            };
            configured_models = resolved;
            &configured_models
        }
    };
    let store: Arc<dyn CodebaseVectorStore> =
        codebase.store().open_vector_store().map_err(|error| {
            EnvironmentRuntimeError::Failed(format!("failed to open Codebase vector data: {error}"))
        })?;
    let service = CodebaseSemanticService::new(
        codebase.index(),
        models.embedding_index_key().clone(),
        models.embedding(),
        store,
    );
    let service = match models.rerank() {
        Some(rerank) => service.with_rerank(rerank),
        None => service,
    };
    Ok(Some(Arc::new(
        service.with_metrics(Arc::new(AppServerSemanticIndexMetrics)),
    )))
}

fn resolve_configured_codebase_models(
    provider: &Arc<dyn SemanticModelProvider>,
    config: &Arc<ConfigStore>,
) -> Option<CodebaseModels> {
    let snapshot = config.committed_snapshot();
    let models = snapshot.values.codebase.models.clone()?;
    let invokers =
        match resolve_semantic_model_invokers(provider, &models, &snapshot.values.providers) {
            Ok(invokers) => invokers,
            Err(error) => {
                log::warn!("configured semantic codebase models are unavailable: {error}");
                return None;
            }
        };
    let model_id = EmbeddingIndexKey::for_device_model(
        models.embedding_model.provider.as_str(),
        models.embedding_model.model.as_str(),
        invokers.embedding_identity.as_str(),
    )
    .ok()?;
    let mut resolved = CodebaseModels::new(model_id, invokers.embedding);
    if let Some(rerank) = invokers.rerank {
        resolved = resolved.with_rerank(rerank);
    }
    Some(resolved)
}

struct ResolvedSemanticModelInvokers {
    embedding_identity: EmbeddingRuntimeIdentity,
    embedding: Arc<dyn EmbeddingInvoker>,
    rerank: Option<Arc<dyn RerankInvoker>>,
}

fn resolve_semantic_model_invokers(
    provider: &Arc<dyn SemanticModelProvider>,
    models: &CodebaseModelSelection,
    providers: &BTreeMap<ProviderId, ModelProviderConfig>,
) -> Result<ResolvedSemanticModelInvokers, ModelProviderError> {
    let embedding_config = providers
        .get(&models.embedding_model.provider)
        .cloned()
        .ok_or_else(|| {
            ModelProviderError::Unavailable(format!(
                "semantic embedding provider '{}' is not configured",
                models.embedding_model.provider
            ))
        })?;
    let embedding_request =
        EmbeddingRuntimeRequest::new(models.embedding_model.clone(), embedding_config.clone());
    if provider.embedding_runtime_location(&embedding_request)? != SemanticRuntimeLocation::Device {
        return Err(ModelProviderError::Unavailable(
            "Codebase embedding model must run on this device".into(),
        ));
    }
    let embedding_identity = provider.embedding_runtime_identity(&embedding_request)?;
    let embedding = provider.embedding_runtime(embedding_request)?;
    let rerank = models
        .rerank_model
        .as_ref()
        .map(|model| {
            let config = providers.get(&model.provider).cloned().ok_or_else(|| {
                ModelProviderError::Unavailable(format!(
                    "semantic rerank provider '{}' is not configured",
                    model.provider
                ))
            })?;
            let request = RerankRuntimeRequest::new(model.clone(), config);
            if provider.rerank_runtime_location(&request)? != SemanticRuntimeLocation::Device {
                return Err(ModelProviderError::Unavailable(
                    "Codebase rerank model must run on this device".into(),
                ));
            }
            provider.rerank_runtime(request)
        })
        .transpose()?;
    Ok(ResolvedSemanticModelInvokers {
        embedding_identity,
        embedding,
        rerank,
    })
}

fn retire_environment_runtime(
    mut runtime: EnvironmentRuntime,
    retained_search: Option<&Arc<ContentSearchService>>,
    retained_terminals: Option<&Arc<exec_server::terminal::TerminalService>>,
    retained_debug_adapters: Option<&Arc<ash_debug_manager::DebugManager>>,
) {
    runtime.workspace.grep_warmup = None;
    let warmup_workers = std::mem::take(&mut runtime.workspace.grep_warmup_workers);
    if let Some(grant) = runtime.execution.projectless_terminal_grant.take() {
        grant.revoke();
    }
    for (_, directory) in std::mem::take(&mut runtime.dirs) {
        directory.retire(retained_search, retained_terminals, retained_debug_adapters);
    }
    if let Some(authorization) = runtime.selected_grant.take() {
        authorization.revoke();
    }
    if let Some(terminals) = runtime.execution.terminals.take()
        && !retained_terminals.is_some_and(|retained| Arc::ptr_eq(retained, &terminals))
    {
        terminals.terminate_all();
    }
    if let Some(debug_adapters) = runtime.execution.debug_adapters.take()
        && !retained_debug_adapters.is_some_and(|retained| Arc::ptr_eq(retained, &debug_adapters))
    {
        debug_adapters.terminate_all();
    }
    if let Some(search) = runtime.workspace.content_search.take()
        && !retained_search.is_some_and(|retained| Arc::ptr_eq(retained, &search))
    {
        search.cancel_all();
    }
    let grep = runtime.workspace.grep.take();
    drop(runtime);
    // Directory switches retire workers and the last service reference off the directory-open
    // path. Final host disposal still joins its own warmup workers in WorkspaceRuntime::drop.
    if grep.is_some() || !warmup_workers.is_empty() {
        let _ = std::thread::Builder::new()
            .name("grep-retire".into())
            .spawn(move || {
                for worker in warmup_workers {
                    let _ = worker.join();
                }
                drop(grep);
            });
    }
}

#[cfg(test)]
#[path = "env_runtime_tests.rs"]
mod tests;

/// One live directory set shared by selected, multi-folder, and session LSP consumers.
pub(super) fn language_roots_for(
    runtime: &EnvironmentRuntime,
) -> super::language_runtime::LanguageDirectoryRoots {
    let mut roots = runtime.dir_grants.dirs_for(Permission::UseLanguageServices);
    let executable = runtime.dir_grants.dirs_for(Permission::ExecuteCommands);
    roots.retain(|root| executable.contains(root));
    for grant in runtime
        .dirs
        .values()
        .map(|dir| &dir.grant)
        .chain(runtime.selected_grant.iter())
    {
        if allows_language_services(grant) {
            roots.insert(grant.dir().canonical_path().to_path_buf());
        }
    }
    let worktrees = runtime
        .dir_grants
        .managed_language_roots()
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>();
    if runtime
        .selected_grant
        .as_ref()
        .is_some_and(allows_language_services)
    {
        roots.extend(worktrees.iter().cloned());
    }
    super::language_runtime::LanguageDirectoryRoots {
        granted: roots,
        worktrees,
    }
}

fn allows_language_services(grant: &Grant) -> bool {
    grant.is_active()
        && grant.permissions().allows(Permission::UseLanguageServices)
        && grant.permissions().allows(Permission::ExecuteCommands)
}

/// Retrieval consumes SearchFiles and the same applied profile as Agent file tools.
fn agent_search_authorization(
    grant: &Grant,
    config: &LocalToolConfig,
) -> Result<Authorization, EnvironmentRuntimeError> {
    let profile = config
        .requirements
        .as_ref()
        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?
        .values
        .constrain(
            config
                .profile()
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?,
        )
        .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?;
    Ok(grant
        .authorize(Permission::SearchFiles)
        .map_err(|_| EnvironmentRuntimeError::PermissionRequired)?
        .constrained_by(
            &profile
                .path_policy()
                .map_err(|error| EnvironmentRuntimeError::Failed(error.to_string()))?,
        ))
}

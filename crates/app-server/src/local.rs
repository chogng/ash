use crate::AppServer;
use crate::CodebaseModels;
use crate::SlashCommandCatalog;
use crate::ash_apps::Accounts;
use crate::ash_apps::AppRegistry;
use crate::github_authentication::GitHubAuthenticationProvider;
use crate::github_authentication::GitHubAuthenticationRuntime;
use crate::github_extension::GitHubExtensionRuntime;
use crate::model_catalog::ModelCatalog;
use crate::model_provider_error::map_model_provider_error;
use crate::server::DirGrantPolicy;
use crate::server::EnvironmentToolRuntime;
use crate::server::ProfileTurnChanges;
use crate::server::update_broker::UpdateBroker;
use crate::tool_composition::ToolSource;
use ash_async_utils::CancellationToken;
use ash_async_utils::FutureCancellationExt;
use ash_chatgpt::ChatGptOAuth;
use ash_client::OperationClient;
use ash_cloud_codebase::CloudCodebaseProviderRegistry;
use ash_config::ConfigStore;
use ash_config::DirConfigDocument;
use ash_config::DirConfigInput;
use ash_config::DirConfigRevision;
use ash_config::DirConfigScope;
use ash_config::DirConfigStore;
use ash_config::DirId;
use ash_config::McpServerId;
use ash_config::ResolvedConfig;
use ash_config::ResolvedConfigSnapshot;
use ash_config::resolve_scoped_config;
use ash_connectors::SignIn;
use ash_core::ContextBudget;
use ash_core::ContextTokenMeasurementCapability;
use ash_core::ContextTokenMeasurementOutcome;
use ash_core::InMemoryThreadStore;
use ash_core::ThreadController;
use ash_core_plugins::PluginActivationAuthority;
use ash_core_plugins::PluginActivationSnapshot;
use ash_external_ext::packages::ExtensionRoot;
use ash_file_access::Dir;
use ash_file_access::Permission as DirPermission;
use ash_glm::GlmOAuth;
use ash_glm::GlmProvider;
use ash_http_client::NetworkAccess;
use ash_http_client::OutboundNetworkPolicy;
use ash_install_context::InstallContext;
use ash_install_context::InstallMethod;
use ash_kimi::KimiCli;
use ash_kimi::KimiDesktop;
use ash_kimi::KimiOAuth;
use ash_login::AccountMetadataRefresher;
use ash_login::InteractiveLoginDriver;
use ash_login::LoginService;
use ash_lsp_server_provider::ManagedNodeRuntime;
use ash_mcp_extension::ConnectorMcpRuntimeProvider;
use ash_mcp_extension::McpCatalogUpdateSubscription;
use ash_mcp_extension::McpCatalogUpdates;
use ash_mcp_extension::McpOAuthProvider;
use ash_mcp_extension::McpOAuthService;
use ash_mcp_extension::McpRuntimeStatusSnapshot;
use ash_mcp_extension::PluginConnectorMcpRuntimeProvider;
use ash_mcp_extension::compose_mcp_tools_at_generation_with_runtime_intents_and_updates;
use ash_mcp_extension::compose_mcp_tools_with_connectors_and_runtime_intents_and_updates;
use ash_model_provider::ModelEventSink;
use ash_model_provider::ModelInvoker;
use ash_model_provider::ModelProvider;
use ash_model_provider::ModelProviderRuntime;
use ash_model_provider::ModelRuntimeRequest;
use ash_model_provider::UnavailableModel;
use ash_models_manager::CatalogQuery;
use ash_models_manager::ModelRequirements;
use ash_models_manager::ModelsManager;
use ash_protocol::ContextWindow;
use ash_protocol::ModelAccess;
use ash_protocol::ModelBillingScope;
use ash_rollout::LocalStateRepository;
use ash_secrets::ProfileSecretStore;
use ash_secrets::SecretStore;
use ash_skills_extension::BuiltInSkillSource;
use ash_skills_extension::SkillConfigSnapshotProvider;
use ash_utils_image::PromptImageDetailLimits;
use core_api::CoreError;
use core_api::ModelSelection;
use core_api::ModelService;
use core_api::ModelStreamSink as CoreModelStreamSink;
use model_provider_info::ModelProviderConfig;
use model_provider_info::ProviderAccessMode;
use model_provider_info::ProviderConfigRegistry;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::fmt;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::Duration;

mod model_context;
mod picker_catalog;

use model_context::ModelContext;
use model_context::ModelContextCatalog;

/// Inputs for opening an App Server with its profile and execution environments.
#[derive(Clone)]
pub struct AppServerOptions {
    execution_environments: Vec<exec_server::ExecutionEnvironment>,
    pub profile_root: PathBuf,
    codex_home: Option<PathBuf>,
    grok_auth_path: Option<PathBuf>,
    host_kimi_credentials: bool,
    host_zcode_credentials: bool,
    pub dir_config: Option<LocalDirConfigOptions>,
    pub slash_commands: SlashCommandCatalog,
    pub dir_root: Option<PathBuf>,
    pub built_in_skills: BuiltInSkillRoot,
    pub session_state_mode: SessionStateMode,
    initial_dir_grant_policy: InitialDirGrantPolicy,
    directory_authority: DirectoryAuthority,
    agent_model_service: Option<Arc<dyn ModelService>>,
    model_operation_client: Option<Arc<dyn OperationClient>>,
    web_search_backend: Option<Arc<dyn ash_web_search_extension::WebSearchBackend>>,
    image_generation_backend: Option<Arc<dyn image_generation::ImageGenerationBackend>>,
    git_attribution: Option<Arc<dyn git_attribution::GitAttributionPolicySource>>,
    connector_runtime: Option<LocalConnectorRuntime>,
    mcp_oauth_providers: Vec<(McpServerId, Arc<dyn McpOAuthProvider>)>,
    plugin_package_service: Option<Arc<dyn ash_core_plugins::ExtensionPackageService>>,
    plugins_manager: Option<Arc<ash_core_plugins::ExtensionPackageManager>>,
    language_server_providers: ash_lsp_server_provider::LspServerProviders,
    product_services: Option<crate::LocalProductServicesConfig>,
    github_authentication_extension: Option<PathBuf>,
    github_extension: Option<PathBuf>,
    profile_runtime: Option<Arc<LocalProfileRuntime>>,
    trace_exporter: Option<otel_trace_websocket::Exporter>,
    build_info: Option<build_info::BuildInfo>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) enum InitialDirGrantPolicy {
    #[default]
    HostConfiguration,
    UserConfig,
    WebSession {
        dir: ash_file_access::Dir,
        permissions: ash_file_access::Permissions,
        authority_revision: ash_config::ConfigRevision,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DirectoryAuthority {
    UserConfig,
    WebSession,
}

impl AppServerOptions {
    pub fn with_execution_environments(
        mut self,
        environments: Vec<exec_server::ExecutionEnvironment>,
    ) -> Self {
        self.execution_environments = environments;
        self
    }

    pub fn with_image_generation_backend(
        mut self,
        backend: Arc<dyn image_generation::ImageGenerationBackend>,
    ) -> Self {
        self.image_generation_backend = Some(backend);
        self
    }
    pub fn with_git_attribution(
        mut self,
        source: Arc<dyn git_attribution::GitAttributionPolicySource>,
    ) -> Self {
        self.git_attribution = Some(source);
        self
    }

    pub fn new(profile_root: impl Into<PathBuf>) -> Self {
        Self {
            profile_root: profile_root.into(),
            execution_environments: Vec::new(),
            codex_home: None,
            grok_auth_path: None,
            host_kimi_credentials: false,
            host_zcode_credentials: false,
            dir_config: None,
            slash_commands: SlashCommandCatalog::default(),
            dir_root: None,
            built_in_skills: BuiltInSkillRoot::AutoDetect,
            session_state_mode: SessionStateMode::Durable,
            initial_dir_grant_policy: InitialDirGrantPolicy::HostConfiguration,
            directory_authority: DirectoryAuthority::UserConfig,
            agent_model_service: None,
            model_operation_client: None,
            web_search_backend: None,
            image_generation_backend: None,
            git_attribution: None,
            connector_runtime: None,
            mcp_oauth_providers: Vec::new(),
            plugin_package_service: None,
            plugins_manager: None,
            language_server_providers: ash_lsp_server_provider::LspServerProviders::new(),
            product_services: None,
            github_authentication_extension: None,
            github_extension: None,
            profile_runtime: None,
            trace_exporter: None,
            build_info: None,
        }
    }

    /// Supplies the embedding product's compiled provenance without coupling the runtime to Git.
    pub fn with_build_info(mut self, build_info: build_info::BuildInfo) -> Self {
        self.build_info = Some(build_info);
        self
    }

    pub fn with_dir_config(mut self, dir_config: LocalDirConfigOptions) -> Self {
        self.dir_config = Some(dir_config);
        self
    }

    /// Selects the Codex credential home for an isolated host or test environment.
    pub fn with_codex_home(mut self, home: impl Into<PathBuf>) -> Self {
        self.codex_home = Some(home.into());
        self
    }

    /// Reads the backend host's Grok login when Ash has no xAI credential.
    pub fn with_host_grok_auth(mut self) -> Self {
        self.grok_auth_path = supergrok::grok_auth_path();
        self
    }

    /// Exposes the backend host's Kimi Desktop and Kimi Code logins as model connections.
    pub(crate) fn with_host_kimi_credentials(mut self) -> Self {
        self.host_kimi_credentials = true;
        self
    }

    /// Reads the backend host's ZCode login for both GLM Coding Plan connections.
    pub fn with_host_zcode_credentials(mut self) -> Self {
        self.host_zcode_credentials = true;
        self
    }

    /// Selects a Grok credential file for an isolated host or test environment.
    pub fn with_grok_auth_file(mut self, path: impl Into<PathBuf>) -> Self {
        self.grok_auth_path = Some(path.into());
        self
    }

    pub fn with_slash_command_catalog(mut self, slash_commands: SlashCommandCatalog) -> Self {
        self.slash_commands = slash_commands;
        self
    }

    /// Enables local filesystem and shell tools under one canonical Directory root.
    pub fn with_dir_root(mut self, dir_root: impl Into<PathBuf>) -> Self {
        self.dir_root = Some(dir_root.into());
        self.initial_dir_grant_policy = InitialDirGrantPolicy::HostConfiguration;
        self
    }

    /// Resolves the initial directory through durable user configuration.
    pub fn with_user_config_dir_root(mut self, dir_root: impl Into<PathBuf>) -> Self {
        self.dir_root = Some(dir_root.into());
        self.initial_dir_grant_policy = InitialDirGrantPolicy::UserConfig;
        self
    }

    /// Keeps native folder approvals local to this listener, before recovered execution starts.
    pub(crate) fn with_web_directory_authority(mut self) -> Self {
        self.directory_authority = DirectoryAuthority::WebSession;
        self
    }

    pub(crate) fn with_native_web_directory(
        mut self,
        grant: ash_file_access::Grant,
        authority_revision: ash_config::ConfigRevision,
    ) -> Self {
        self.directory_authority = DirectoryAuthority::WebSession;
        self.initial_dir_grant_policy = InitialDirGrantPolicy::WebSession {
            dir: grant.dir().clone(),
            permissions: grant.permissions().clone(),
            authority_revision,
        };
        self
    }

    pub fn with_built_in_skill_root(mut self, root: impl Into<PathBuf>) -> Self {
        self.built_in_skills = BuiltInSkillRoot::Explicit(root.into());
        self
    }

    pub fn without_built_in_skills(mut self) -> Self {
        self.built_in_skills = BuiltInSkillRoot::Unavailable;
        self
    }

    /// Selects whether Session and Thread event history is recovered from profile storage.
    pub fn with_session_state_mode(mut self, mode: SessionStateMode) -> Self {
        self.session_state_mode = mode;
        self
    }

    /// Replaces only the model used by Agent Turns while retaining the configured model catalog.
    ///
    /// Embedded hosts can use this boundary to run deterministic or instrumented model subjects
    /// through the complete App Server execution stack. Product hosts normally use the model
    /// resolved from profile configuration.
    pub fn with_agent_model_service(mut self, model: Arc<dyn ModelService>) -> Self {
        self.agent_model_service = Some(model);
        self
    }

    /// Reuses one process-wide profile authority while composing a Directory-scoped runtime.
    pub fn with_profile_runtime(mut self, runtime: Arc<LocalProfileRuntime>) -> Self {
        self.profile_runtime = Some(runtime);
        self
    }

    /// Streams this server's completed spans to an explicitly configured local viewer.
    /// Shared profiles configure the exporter on `LocalProfileRuntime` instead.
    pub fn with_trace_exporter(mut self, exporter: otel_trace_websocket::Exporter) -> Self {
        self.trace_exporter = Some(exporter);
        self
    }

    /// Runs tgrep indexing and mmap-backed search in a private long-lived process.
    /// Configures the executable that dispatches the internal sandbox PTY role.

    /// Replaces the production model operation client for this composition root.
    ///
    /// Embedded hosts and tests can use this to keep model transport offline while exercising the
    /// complete App Server stack. Product hosts normally leave the lazy production client in use.
    pub fn with_model_operation_client(mut self, client: Arc<dyn OperationClient>) -> Self {
        self.model_operation_client = Some(client);
        self
    }

    /// Installs the opt-in capability-bearing Web Search extension.
    ///
    /// Without an injected backend the `web_search` tool is absent. The backend's network and
    /// credential scopes are still reviewed by the ordinary extension policy before each call.
    pub fn with_web_search_backend(
        mut self,
        backend: Arc<dyn ash_web_search_extension::WebSearchBackend>,
    ) -> Self {
        self.web_search_backend = Some(backend);
        self
    }

    /// Installs product/plugin Connector authority, secret storage, and MCP materialization.
    pub fn with_connector_runtime(mut self, runtime: LocalConnectorRuntime) -> Self {
        self.connector_runtime = Some(runtime);
        self
    }

    /// Installs exact OAuth wire adapters for standalone MCP server declarations.
    pub fn with_mcp_oauth_providers(
        mut self,
        providers: impl IntoIterator<Item = (McpServerId, Arc<dyn McpOAuthProvider>)>,
    ) -> Self {
        self.mcp_oauth_providers = providers.into_iter().collect();
        self
    }

    /// Projects one immutable Plugin activation into durable Connector authority and MCP runtime.
    pub fn with_plugin_activation(
        self,
        activation: &PluginActivationSnapshot,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, OpenAppServerError> {
        let state = ash_state::StateRuntime::open(&self.profile_root).map_err(open_error)?;
        let runtime = LocalConnectorRuntime::from_plugin_activation(&state, activation, secrets)?;
        Ok(self.with_connector_runtime(runtime))
    }

    /// Installs a live Plugin authority whose generations drive Connector and MCP replacement.
    pub fn with_plugin_authority(
        self,
        authority: PluginActivationAuthority,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, OpenAppServerError> {
        let state = ash_state::StateRuntime::open(&self.profile_root).map_err(open_error)?;
        let runtime = LocalConnectorRuntime::from_plugin_authority(&state, authority, secrets)?;
        Ok(self.with_connector_runtime(runtime))
    }

    /// Installs a Plugin package service when no local Plugins Manager is available.
    pub fn with_plugin_package_service(
        mut self,
        service: Arc<dyn ash_core_plugins::ExtensionPackageService>,
    ) -> Self {
        self.plugins_manager = None;
        self.plugin_package_service = Some(service);
        self
    }

    /// Composes one profile-owned manager with explicitly named source providers.
    pub fn with_plugin_providers(
        self,
        providers: ash_core_plugins::ExtensionSources,
    ) -> Result<Self, OpenAppServerError> {
        let manager = Arc::new(open_plugin_manager(&self.profile_root, providers)?);
        let client: Arc<dyn ash_core_plugins::ExtensionPackageService> = manager.clone();
        Ok(Self {
            plugin_package_service: Some(client),
            plugins_manager: Some(manager),
            ..self
        })
    }

    /// Installs exact, already materialized language-server providers for this App Server.
    pub fn with_language_server_providers(
        mut self,
        providers: ash_lsp_server_provider::LspServerProviders,
    ) -> Self {
        self.language_server_providers = providers;
        self
    }

    /// Selects the product authentication extension. Embedded clients, including TUI,
    /// leave it absent unless they explicitly request GitHub authentication.
    pub fn with_github_authentication_extension(mut self, executable: impl Into<PathBuf>) -> Self {
        self.github_authentication_extension = Some(executable.into());
        self
    }

    /// Selects the optional product GitHub API extension; default embedded/TUI
    /// composition does not activate a GitHub provider.
    pub fn with_github_extension(mut self, executable: impl Into<PathBuf>) -> Self {
        self.github_extension = Some(executable.into());
        self
    }

    /// Installs distribution-pinned Extensions roots and public OAuth product adapters.
    pub fn with_product_services(mut self, services: crate::LocalProductServicesConfig) -> Self {
        self.product_services = Some(services);
        self
    }
}

impl fmt::Debug for AppServerOptions {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("AppServerOptions")
            .field(
                "execution_environments",
                &self
                    .execution_environments
                    .iter()
                    .map(|environment| environment.info())
                    .collect::<Vec<_>>(),
            )
            .field("profile_root", &self.profile_root)
            .field("codex_home", &self.codex_home)
            .field("host_kimi_credentials", &self.host_kimi_credentials)
            .field("host_zcode_credentials", &self.host_zcode_credentials)
            .field("dir_config", &self.dir_config)
            .field("slash_commands", &self.slash_commands)
            .field("dir_root", &self.dir_root)
            .field("initial_dir_grant_policy", &self.initial_dir_grant_policy)
            .field("directory_authority", &self.directory_authority)
            .field("built_in_skills", &self.built_in_skills)
            .field("session_state_mode", &self.session_state_mode)
            .field(
                "agent_model_service_injected",
                &self.agent_model_service.is_some(),
            )
            .field(
                "model_operation_client_injected",
                &self.model_operation_client.is_some(),
            )
            .field(
                "web_search_backend_injected",
                &self.web_search_backend.is_some(),
            )
            .field(
                "connector_runtime_injected",
                &self.connector_runtime.is_some(),
            )
            .field(
                "image_generation_backend_injected",
                &self.image_generation_backend.is_some(),
            )
            .field("git_attribution_injected", &self.git_attribution.is_some())
            .field("mcp_oauth_provider_count", &self.mcp_oauth_providers.len())
            .field(
                "plugin_package_service_injected",
                &self.plugin_package_service.is_some(),
            )
            .field("plugins_manager_injected", &self.plugins_manager.is_some())
            .field(
                "language_server_provider_count",
                &self.language_server_providers.len(),
            )
            .field(
                "product_services_injected",
                &self.product_services.is_some(),
            )
            .finish()
    }
}

impl PartialEq for AppServerOptions {
    fn eq(&self, other: &Self) -> bool {
        self.execution_environments
            .iter()
            .map(|env| env.info())
            .eq(other.execution_environments.iter().map(|env| env.info()))
            && self.profile_root == other.profile_root
            && self.codex_home == other.codex_home
            && self.host_kimi_credentials == other.host_kimi_credentials
            && self.host_zcode_credentials == other.host_zcode_credentials
            && self.dir_config == other.dir_config
            && self.slash_commands == other.slash_commands
            && self.dir_root == other.dir_root
            && self.initial_dir_grant_policy == other.initial_dir_grant_policy
            && self.directory_authority == other.directory_authority
            && self.built_in_skills == other.built_in_skills
            && self.session_state_mode == other.session_state_mode
            && match (&self.agent_model_service, &other.agent_model_service) {
                (Some(left), Some(right)) => Arc::ptr_eq(left, right),
                (None, None) => true,
                _ => false,
            }
            && match (&self.model_operation_client, &other.model_operation_client) {
                (Some(left), Some(right)) => Arc::ptr_eq(left, right),
                (None, None) => true,
                _ => false,
            }
            && match (&self.web_search_backend, &other.web_search_backend) {
                (Some(left), Some(right)) => Arc::ptr_eq(left, right),
                (None, None) => true,
                _ => false,
            }
            && match (
                &self.image_generation_backend,
                &other.image_generation_backend,
            ) {
                (Some(a), Some(b)) => Arc::ptr_eq(a, b),
                (None, None) => true,
                _ => false,
            }
            && match (&self.git_attribution, &other.git_attribution) {
                (Some(a), Some(b)) => Arc::ptr_eq(a, b),
                (None, None) => true,
                _ => false,
            }
            && match (&self.connector_runtime, &other.connector_runtime) {
                (Some(left), Some(right)) => left.ptr_eq(right),
                (None, None) => true,
                _ => false,
            }
            && self.mcp_oauth_providers.len() == other.mcp_oauth_providers.len()
            && self
                .mcp_oauth_providers
                .iter()
                .zip(&other.mcp_oauth_providers)
                .all(|((left_id, left), (right_id, right))| {
                    left_id == right_id && Arc::ptr_eq(left, right)
                })
            && match (&self.plugin_package_service, &other.plugin_package_service) {
                (Some(left), Some(right)) => Arc::ptr_eq(left, right),
                (None, None) => true,
                _ => false,
            }
            && match (&self.plugins_manager, &other.plugins_manager) {
                (Some(left), Some(right)) => Arc::ptr_eq(left, right),
                (None, None) => true,
                _ => false,
            }
            && self
                .language_server_providers
                .ptr_eq(&other.language_server_providers)
            && self.github_authentication_extension == other.github_authentication_extension
            && self.github_extension == other.github_extension
            && self.product_services == other.product_services
    }
}

impl Eq for AppServerOptions {}

/// Host-provided Connector runtime ports used by the local App Server composition root.
#[derive(Clone)]
pub struct LocalConnectorRuntime {
    tools_home: Option<PathBuf>,
    service: Arc<connectors::ConnectorCredentialService>,
    secrets: Arc<dyn SecretStore>,
    mcp: Arc<dyn ConnectorMcpRuntimeProvider>,
    base_definitions: Vec<connectors::ConnectorDefinition>,
    base_mcp: Arc<dyn ConnectorMcpRuntimeProvider>,
    apps: Arc<AppRegistry>,
    package_policy: Option<Arc<ash_core_plugins::EditorExtensionPolicy>>,
    plugin_authority: Option<PluginActivationAuthority>,
    plugin_activation_generation: Option<u64>,
    plugins_manager: Option<Arc<ash_core_plugins::ExtensionPackageManager>>,
    // Product routes are profile-wide. The HTTP adapters themselves belong to each Directory.
    product_connector_ids: BTreeSet<connectors::ConnectorId>,
    oauth: Option<Arc<connectors::ConnectorOAuthService>>,
    device_oauth: Option<Arc<connectors::ConnectorDeviceOAuthService>>,
}

impl LocalConnectorRuntime {
    pub fn new(
        service: Arc<connectors::ConnectorCredentialService>,
        secrets: Arc<dyn SecretStore>,
        mcp: Arc<dyn ConnectorMcpRuntimeProvider>,
    ) -> Self {
        let base_definitions = service
            .authority()
            .snapshot()
            .entries()
            .iter()
            .map(|entry| entry.definition().clone())
            .collect();
        Self {
            tools_home: None,
            service,
            secrets,
            mcp: Arc::clone(&mcp),
            base_definitions,
            base_mcp: mcp,
            apps: Arc::default(),
            package_policy: None,
            plugin_authority: None,
            plugin_activation_generation: None,
            plugins_manager: None,
            product_connector_ids: BTreeSet::new(),
            oauth: None,
            device_oauth: None,
        }
    }

    /// Installs concrete provider adapters while keeping PKCE and credentials in the shared runtime.
    pub fn with_oauth_providers(
        mut self,
        providers: impl IntoIterator<
            Item = (
                connectors::ConnectorId,
                Arc<dyn connectors::ConnectorOAuthProvider>,
            ),
        >,
    ) -> Self {
        self.oauth = Some(Arc::new(connectors::ConnectorOAuthService::new(
            Arc::clone(&self.service),
            providers,
        )));
        self
    }

    /// Installs public-client device adapters over the canonical Connector authority.
    pub fn with_device_oauth_providers(
        mut self,
        providers: impl IntoIterator<
            Item = (
                connectors::ConnectorId,
                Arc<dyn connectors::ConnectorDeviceOAuthProvider>,
            ),
        >,
    ) -> Self {
        self.device_oauth = Some(Arc::new(connectors::ConnectorDeviceOAuthService::new(
            Arc::clone(&self.service),
            providers,
        )));
        self
    }

    /// Builds the canonical local Connector runtime from an exact Plugin activation snapshot.
    pub fn from_plugin_activation(
        state: &ash_state::StateRuntime,
        activation: &PluginActivationSnapshot,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, OpenAppServerError> {
        let catalog = connectors::ConnectorCatalog::from_activation(activation)
            .map_err(|error| OpenAppServerError(error.to_string()))?;
        let authority = connectors::ConnectorAuthority::open_sqlite(
            state.connectors_database_path(),
            catalog
                .snapshot()
                .entries()
                .iter()
                .map(|entry| entry.definition().clone()),
        )
        .map_err(|error| OpenAppServerError(error.to_string()))?;
        let mcp = PluginConnectorMcpRuntimeProvider::from_activation(activation)
            .map_err(|error| OpenAppServerError(error.to_string()))?;
        let service = Arc::new(connectors::ConnectorCredentialService::new(
            authority,
            Arc::clone(&secrets),
        ));
        Ok(Self::new(service, secrets, Arc::new(mcp)))
    }

    /// Builds a reloadable Connector/MCP projection from one live Plugin authority.
    pub fn from_plugin_authority(
        state: &ash_state::StateRuntime,
        plugin_authority: PluginActivationAuthority,
        secrets: Arc<dyn SecretStore>,
    ) -> Result<Self, OpenAppServerError> {
        let snapshot = plugin_authority.snapshot();
        let catalog = connectors::ConnectorCatalog::from_activation(snapshot.activation())
            .map_err(|error| OpenAppServerError(error.to_string()))?;
        let authority = connectors::ConnectorAuthority::open_sqlite(
            state.connectors_database_path(),
            catalog
                .snapshot()
                .entries()
                .iter()
                .map(|entry| entry.definition().clone()),
        )
        .map_err(|error| OpenAppServerError(error.to_string()))?;
        let mcp: Arc<dyn ConnectorMcpRuntimeProvider> = Arc::new(
            PluginConnectorMcpRuntimeProvider::from_authority(
                &plugin_authority,
                snapshot.activation(),
            )
            .map_err(|error| OpenAppServerError(error.to_string()))?,
        );
        let service = Arc::new(connectors::ConnectorCredentialService::new(
            authority,
            Arc::clone(&secrets),
        ));
        Ok(Self {
            tools_home: None,
            service,
            secrets,
            mcp: Arc::clone(&mcp),
            base_definitions: catalog
                .snapshot()
                .entries()
                .iter()
                .map(|entry| entry.definition().clone())
                .collect(),
            base_mcp: mcp,
            apps: Arc::default(),
            package_policy: None,
            plugin_authority: Some(plugin_authority),
            plugin_activation_generation: Some(snapshot.activation().generation()),
            plugins_manager: None,
            product_connector_ids: BTreeSet::new(),
            oauth: None,
            device_oauth: None,
        })
    }

    fn bind_sources(
        &mut self,
        tools_home: &std::path::Path,
        policy: &Arc<ash_core_plugins::EditorExtensionPolicy>,
        apps: Arc<AppRegistry>,
        manager: Option<&Arc<ash_core_plugins::ExtensionPackageManager>>,
        product_connector_ids: BTreeSet<connectors::ConnectorId>,
    ) -> Result<(), OpenAppServerError> {
        self.tools_home = Some(tools_home.to_owned());
        self.apps = apps;
        self.package_policy = Some(Arc::clone(policy));
        self.plugins_manager = manager.cloned();
        self.product_connector_ids = product_connector_ids;
        if self.apps.remotes().next().is_none() && self.plugins_manager.is_none() {
            return Ok(());
        }
        self.reconcile_sources()
    }

    fn reconcile_sources(&mut self) -> Result<(), OpenAppServerError> {
        let (mut definitions, mut mcp, plugin_activation_generation) = if let Some(authority) =
            &self.plugin_authority
        {
            let snapshot = authority.snapshot();
            let catalog = connectors::ConnectorCatalog::from_activation(snapshot.activation())
                .map_err(open_error)?;
            let definitions = catalog
                .snapshot()
                .entries()
                .iter()
                .map(|entry| entry.definition().clone())
                .collect();
            let provider =
                PluginConnectorMcpRuntimeProvider::from_authority(authority, snapshot.activation())
                    .map_err(open_error)?;
            (
                definitions,
                Arc::new(provider) as Arc<dyn ConnectorMcpRuntimeProvider>,
                Some(snapshot.activation().generation()),
            )
        } else {
            (
                self.base_definitions.clone(),
                Arc::clone(&self.base_mcp),
                None,
            )
        };
        for connector in self.apps.remotes() {
            connector.contribute(&mut definitions, &mut mcp);
        }
        let mut issues = BTreeMap::new();
        if let Some(manager) = &self.plugins_manager {
            let home = self.tools_home.clone();
            let catalog =
                ash_mcp_extension::ExtensionsConnectorCatalog::from_manager_with_runtimes(
                    Arc::clone(manager),
                    self.package_policy.clone(),
                    || {
                        let node =
                            ManagedNodeRuntime::from_install_context(&InstallContext::current())
                                .ok()?;
                        Some((
                        node.verified_executable().ok()?.to_path_buf(),
                        node.source()
                            == ash_lsp_server_provider::ManagedNodeRuntimeSource::ElectronRunAsNode,
                    ))
                    },
                    move || {
                        let python =
                            ash_package_store::tools::resolve(home.as_deref()?, "python").ok()?;
                        Some((python.path, python.package_root, Box::new(python.lease)))
                    },
                    crate::shared_runtimes::resolve,
                    |package| {
                        self.apps.accepts_package(package)
                            && self
                                .package_policy
                                .as_ref()
                                .is_some_and(|policy| policy.is_extension_enabled(package))
                    },
                    |id| {
                        self.product_connector_ids.contains(id)
                            || self
                                .oauth
                                .as_ref()
                                .is_some_and(|provider| provider.supports(id))
                            || self
                                .device_oauth
                                .as_ref()
                                .is_some_and(|provider| provider.supports(id))
                    },
                )
                .map_err(OpenAppServerError)?;
            issues.clone_from(catalog.issues());
            definitions.extend(catalog.definitions().iter().cloned());
            mcp = ash_mcp_extension::combined_provider(mcp, catalog.provider());
        }
        self.service
            .authority()
            .reconcile_definitions(definitions, issues)
            .map_err(open_error)?;
        self.mcp = mcp;
        self.plugin_activation_generation = plugin_activation_generation;
        Ok(())
    }

    fn ptr_eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.service, &other.service)
            && Arc::ptr_eq(&self.secrets, &other.secrets)
            && Arc::ptr_eq(&self.base_mcp, &other.base_mcp)
    }
}

/// Selects the lifecycle of Session and Thread state in a local App Server.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum SessionStateMode {
    /// Recover and append Session and Thread event history in profile SQLite storage.
    #[default]
    Durable,
    /// Keep Session and Thread state in memory for this App Server process only.
    Ephemeral,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BuiltInSkillRoot {
    AutoDetect,
    Explicit(PathBuf),
    Unavailable,
}

/// Read-only directory configuration source used by one local App Server composition root.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LocalDirConfigOptions {
    pub config_path: PathBuf,
    pub dir_id: DirId,
}

impl LocalDirConfigOptions {
    pub fn new(config_path: impl Into<PathBuf>, dir_id: DirId) -> Self {
        Self {
            config_path: config_path.into(),
            dir_id,
        }
    }
}

/// Failure to compose or recover a persistent local App Server.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenAppServerError(pub String);

impl fmt::Display for OpenAppServerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for OpenAppServerError {}

/// Process-wide durable authority shared by all Directory runtimes for one profile.
///
/// The profile runtime owns the single recovered Session projection, config store, secret store,
/// Connector and Extensions authorities, and live profile notification graph. Directory
/// filesystem, terminal, Git, language, and execution services remain in separately composed
/// [`AppServer`] instances.
pub struct LocalProfileRuntime {
    config_notifications: Arc<crate::server::config_runtime::ConfigSubscription>,
    ide_registry: Arc<crate::ide_registry::IdeRegistry>,
    diagnostics: diagnostics::Diagnostics,
    pub(crate) build_info: build_info::BuildInfo,
    telemetry: ash_otel::Telemetry,
    analytics: Arc<analytics::Analytics>,
    queue: Arc<queue::QueueStore>,
    automation: Arc<ash_automation::AutomationStore>,
    message_history: Arc<ash_state::SqliteMessageHistory>,
    symphony: Arc<ash_symphony::Store>,
    profile_root: PathBuf,
    pub(crate) terminal_host: Option<PathBuf>,
    state: Arc<ash_state::StateRuntime>,
    stores: Arc<LocalProfileStores>,
    extension_state: Arc<ash_state::SqliteExtensionStateStore>,
    threads: Arc<ThreadController>,
    trace_recorder: Arc<ash_rollout_trace::TraceRecorder>,
    history: Arc<ash_state::SqliteThreadStore>,
    config: Arc<ConfigStore>,
    network_policy: OutboundNetworkPolicy,
    secrets: Arc<dyn SecretStore>,
    mcp_oauth_transports: Arc<ash_mcp_extension::McpOAuthTransports>,
    plugin_authority: PluginActivationAuthority,
    connectors: Mutex<Option<ProfileConnectors>>,
    updates: Arc<UpdateBroker>,
    update_scopes: Mutex<BTreeMap<ProfileUpdateScopeKey, Arc<UpdateBroker>>>,
    extension_packages: Mutex<Option<ProfileExtensionsAuthority>>,
    github_authentication: Mutex<Option<Arc<GitHubAuthenticationRuntime>>>,
    github_extension: Mutex<Option<Arc<GitHubExtensionRuntime>>>,
    editor_extension_policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
    pub(crate) session_runtimes: Arc<crate::session_runtime_provider::SessionRuntimeProvider>,
}

struct LocalProfileStores {
    backup: Arc<ash_state::SqliteBackupStore>,
    artifact_catalog: Arc<ash_artifact_catalog::SqliteArtifactCatalog>,
    debug_workspaces: Arc<ash_debug_manager::DebugWorkspaceStore>,
    projects: Arc<ash_projects::ProjectCoordinator>,
    teams: Arc<ash_teams::TeamCoordinator>,
    assets: Arc<ash_state::SqliteAssetStore>,
    memories: Option<Arc<memories::Memories>>,
    approval_environment: Arc<ash_state::SqliteEnvironmentStore>,
    notes: Arc<history_notes::NotesStore>,
    workflows: Arc<workflows::Store>,
    issue_cache: tokio::sync::OnceCell<Arc<ash_state::SqliteIssueCache>>,
    turn_changes: tokio::sync::OnceCell<Arc<ProfileTurnChanges>>,
    message_board: agent_message_board_host::MessageBoardStorage,
    task_delivery: tokio::sync::OnceCell<Arc<task_delivery::Store>>,
}

impl LocalProfileStores {
    async fn open(
        state: &ash_state::StateRuntime,
        mode: SessionStateMode,
    ) -> Result<Self, OpenAppServerError> {
        let path = state.database_path();
        let project_store = ash_projects::SqliteProjectStore::open(path)
            .await
            .map_err(open_error)?
            .with_delete_hook(ash_symphony::retire_shared_project);
        let legacy = path.with_file_name("symphony-catalog.sqlite3");
        if matches!(mode, SessionStateMode::Durable) && legacy.try_exists().map_err(open_error)? {
            project_store
                .import_once("symphony", async |tx, existing| {
                    ash_symphony::project_catalog::import_legacy(&legacy, tx, existing)
                        .await
                        .map_err(|error| error.to_string())
                })
                .await
                .map_err(open_error)?;
        }
        let artifact_catalog = ash_artifact_catalog::SqliteArtifactCatalog::open(path)
            .await
            .map_err(open_error)?;
        let debug_workspaces = ash_debug_manager::DebugWorkspaceStore::open(path)
            .await
            .map_err(open_error)?;
        let notes = match mode {
            SessionStateMode::Durable => history_notes::NotesStore::open(path).await,
            SessionStateMode::Ephemeral => history_notes::NotesStore::in_memory().await,
        }
        .map_err(open_error)?;
        let workflows = match mode {
            SessionStateMode::Durable => workflows::Store::open(path).await,
            SessionStateMode::Ephemeral => workflows::Store::in_memory().await,
        }
        .map_err(open_error)?;
        let backup = ash_state::SqliteBackupStore::open(path)
            .await
            .map_err(open_error)?;
        let memories_path = state.memories_database_path();
        let memories = match ash_state::SqliteMemoryStore::open(memories_path).await {
            Ok(store) => Some(Arc::new(memories::Memories::new(Arc::new(store)))),
            Err(error) => {
                eprintln!(
                    "App Server could not open Memories database at {memories_path:?}: {error}"
                );
                None
            }
        };
        Ok(Self {
            backup: Arc::new(backup),
            artifact_catalog: Arc::new(artifact_catalog),
            debug_workspaces: Arc::new(debug_workspaces),
            projects: Arc::new(ash_projects::ProjectCoordinator::new(Arc::new(
                project_store,
            ))),
            teams: Arc::new(ash_teams::TeamCoordinator::new(Arc::new(
                ash_state::SqliteTeamStore::open(path)
                    .await
                    .map_err(open_error)?,
            ))),
            assets: Arc::new(
                ash_state::SqliteAssetStore::open(path)
                    .await
                    .map_err(open_error)?,
            ),
            memories,
            approval_environment: Arc::new(
                ash_state::SqliteEnvironmentStore::open(path)
                    .await
                    .map_err(open_error)?,
            ),
            notes: Arc::new(notes),
            workflows: Arc::new(workflows),
            issue_cache: tokio::sync::OnceCell::new(),
            turn_changes: tokio::sync::OnceCell::new(),
            message_board: agent_message_board_host::MessageBoardStorage::new(match mode {
                SessionStateMode::Durable => Some(path.to_path_buf()),
                SessionStateMode::Ephemeral => None,
            }),
            task_delivery: tokio::sync::OnceCell::new(),
        })
    }

    async fn issue_cache(
        &self,
        state: &ash_state::StateRuntime,
    ) -> Option<Arc<ash_state::SqliteIssueCache>> {
        let path = state.cache_root().join("github-issues.sqlite3");
        match self
            .issue_cache
            .get_or_try_init(async || ash_state::SqliteIssueCache::open(&path).await.map(Arc::new))
            .await
            .cloned()
        {
            Ok(cache) => Some(cache),
            Err(error) => {
                eprintln!("App Server could not open the Issue cache at {path:?}: {error}");
                None
            }
        }
    }
}

struct ProfileExtensionsAuthority {
    config:
        BTreeMap<ash_utils_plugins::ExtensionSourceId, ash_core_plugins::RemoteExtensionsConfig>,
    manager: Arc<ash_core_plugins::ExtensionPackageManager>,
    _watcher: Option<crate::server::extension_packages_runtime::ExtensionsChangeWatcher>,
}

#[derive(Clone)]
struct ProfileConnectors {
    runtime: Arc<Mutex<LocalConnectorRuntime>>,
    watcher: Arc<crate::server::connector_runtime::ConnectorWatcher>,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct ProfileUpdateScopeKey {
    dir_id: Option<ash_file_access::DirId>,
    path: Option<PathBuf>,
}

impl From<Option<ash_file_access::DirBinding>> for ProfileUpdateScopeKey {
    fn from(dir: Option<ash_file_access::DirBinding>) -> Self {
        match dir {
            Some(dir) => Self {
                dir_id: Some(dir.id),
                path: Some(dir.path),
            },
            None => Self {
                dir_id: None,
                path: None,
            },
        }
    }
}

impl LocalProfileRuntime {
    pub(crate) fn imported_history_hosts(&self) -> Result<Vec<String>, String> {
        ash_async_utils::block_on(self.history.imported_history_hosts())
            .map_err(|error| error.to_string())
    }
    pub(crate) async fn local_session(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<Option<ash_protocol::Session>, String> {
        self.threads
            .read_session_catalog(session_id)
            .await
            .map_err(|error| error.to_string())
    }

    pub(crate) async fn local_thread_session(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Option<ash_protocol::Session>, String> {
        match self.threads.read_thread(thread_id).await {
            Ok(thread) => self.local_session(&thread.session_id).await,
            Err(CoreError::NotFound(_)) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }
    /// Attaches one trace listener before this profile is shared by Directory runtimes.
    pub fn with_trace_exporter(mut self, exporter: otel_trace_websocket::Exporter) -> Self {
        self.telemetry = ash_otel::Telemetry::with_exporter(self.diagnostics.clone(), exporter);
        self
    }

    /// Opens and recovers one durable profile authority.
    pub fn open(profile_root: impl Into<PathBuf>) -> Result<Self, OpenAppServerError> {
        ash_async_utils::block_on(async {
            let requested_root = profile_root.into();
            std::fs::create_dir_all(&requested_root).map_err(open_error)?;
            let profile_root = std::fs::canonicalize(&requested_root).map_err(open_error)?;
            let state = Arc::new(ash_state::StateRuntime::open(&profile_root).map_err(open_error)?);
            let database_path = state.database_path().to_path_buf();
            let repository = LocalStateRepository::open(&state)
                .await
                .map_err(open_error)?;
            let history = repository.thread_store();
            require_history_owner(&history).await?;
            let config = Arc::new(
                ConfigStore::open_with_paths(
                    database_path.clone(),
                    profile_root.join("config.toml"),
                )
                .map_err(|error| OpenAppServerError(error.0))?,
            );
            let snapshot = config
                .read_snapshot()
                .map_err(|error| OpenAppServerError(error.0))?;
            let network_policy =
                OutboundNetworkPolicy::new(network_access(&snapshot.values.network));
            let attachments = open_attachments(state.profile_root(), network_policy.clone())?;
            let trace_recorder = configured_trace_recorder(&snapshot);
            let threads = repository
                .recover_threads_with_attachments_and_diagnostics(
                    attachments,
                    Some(trace_recorder.clone()),
                )
                .await
                .map_err(open_error)?;
            threads
                .install_time_context_provider(Arc::new(
                    crate::time_context::ConfigTimeContext::new(config.clone()),
                ))
                .map_err(open_error)?;
            let secrets = open_profile_secrets(
                &profile_root,
                std::env::var("ASH_USE_INMEMORY_SECRETSTORAGE"),
                std::env::var("ASH_USE_DEVELOPMENT_SECRETSTORAGE"),
            )?;
            let diagnostics = diagnostics::Diagnostics::default();
            let telemetry = ash_otel::Telemetry::new(diagnostics.clone());
            let plugin_authority = PluginActivationAuthority::open(profile_root.join("plugins"))
                .map_err(|error| OpenAppServerError(error.to_string()))?;
            let editor_extension_policy = Arc::new(
                ash_core_plugins::EditorExtensionPolicy::open(
                    profile_root.join("editor-extension-policy.json"),
                )
                .map_err(|error| {
                    open_error(format!("editor extension policy unavailable: {error:?}"))
                })?,
            );
            let session_runtimes = crate::session_runtime_provider::SessionRuntimeProvider::open(
                &profile_root,
                editor_extension_policy.clone(),
                crate::session_runtime_provider::product_installation(),
                crate::managed::probe_runtime,
            )
            .map_err(open_error)?;
            let updates = Arc::new(UpdateBroker::default());
            // Directory runtimes reconcile their own services, while the profile publishes
            // each committed configuration generation once to the shared update broker.
            let config_updates = Arc::clone(&updates);
            let config_notifications =
                crate::server::config_runtime::ConfigSubscription::start(&config, move |change| {
                    config_updates.publish_config_changed(change)
                });
            Ok(Self {
                config_notifications: Arc::new(config_notifications),
                terminal_host: None,
                ide_registry: Arc::new(crate::ide_registry::IdeRegistry::default()),
                editor_extension_policy,
                session_runtimes,
                diagnostics,
                build_info: build_info::BuildInfo::new(None, None),
                telemetry,
                analytics: Arc::new(analytics::Analytics::default()),
                profile_root,
                message_history: Arc::new(
                    ash_state::SqliteMessageHistory::open(
                        &database_path,
                        message_history::MessageHistoryRetention::default(),
                    )
                    .await
                    .map_err(open_error)?,
                ),
                automation: Arc::new(
                    ash_automation::AutomationStore::open(&database_path).map_err(open_error)?,
                ),
                symphony: Arc::new(ash_symphony::Store::open(&database_path).map_err(open_error)?),
                queue: Arc::new(
                    queue::QueueStore::open(&database_path)
                        .await
                        .map_err(open_error)?,
                ),
                stores: Arc::new(
                    LocalProfileStores::open(&state, SessionStateMode::Durable).await?,
                ),
                state,
                extension_state: Arc::new(
                    ash_state::SqliteExtensionStateStore::open(&database_path)
                        .await
                        .map_err(open_error)?,
                ),
                threads,
                trace_recorder,
                history,
                config,
                network_policy,
                secrets,
                mcp_oauth_transports: Arc::default(),
                plugin_authority,
                connectors: Mutex::new(None),
                updates,
                update_scopes: Mutex::new(BTreeMap::new()),
                extension_packages: Mutex::new(None),
                github_authentication: Mutex::new(None),
                github_extension: Mutex::new(None),
            })
        })
    }

    /// Returns the one secret store used by every Directory runtime in this profile authority.
    pub fn secret_store(&self) -> Arc<dyn SecretStore> {
        Arc::clone(&self.secrets)
    }

    /// Shared plan and run store; the profile host owns its single scheduling loop.
    pub fn queue_store(&self) -> Result<Arc<queue::QueueStore>, OpenAppServerError> {
        Ok(self.queue.clone())
    }

    pub fn queue_changed(&self, changes: Option<&[queue::QueueChange]>) {
        self.updates.publish_queue_changes(changes);
    }

    pub fn symphony_store(&self) -> Arc<ash_symphony::Store> {
        Arc::clone(&self.symphony)
    }

    pub fn symphony_changed(&self) {
        self.updates.publish_symphony_changed();
    }

    pub fn automation_store(&self) -> Arc<ash_automation::AutomationStore> {
        Arc::clone(&self.automation)
    }

    /// Invalidates automation views across all directory connections in this profile.
    pub fn automation_changed(&self) {
        self.updates.publish_automation_changed();
    }

    fn state_runtime(&self) -> Arc<ash_state::StateRuntime> {
        Arc::clone(&self.state)
    }

    /// Explicitly clears all rebuildable local indexes for one inactive Directory.
    pub fn clear_dir_indexes(
        &self,
        dir: &ash_file_access::DirId,
    ) -> std::io::Result<ash_state::ClearOutcome> {
        self.state.clear_dir(dir)
    }

    /// Explicitly clears every rebuildable local Directory index in this profile.
    pub fn clear_all_dir_indexes(&self) -> std::io::Result<ash_state::ClearOutcome> {
        self.state.clear_all()
    }

    fn scoped_updates(
        &self,
        dir: Option<ash_file_access::DirBinding>,
    ) -> Result<Arc<UpdateBroker>, OpenAppServerError> {
        let key = ProfileUpdateScopeKey::from(dir);
        let mut scopes = self
            .update_scopes
            .lock()
            .map_err(|_| OpenAppServerError("profile update-scope lock poisoned".into()))?;
        Ok(Arc::clone(
            scopes
                .entry(key)
                .or_insert_with(|| Arc::new(self.updates.fork_scope())),
        ))
    }

    fn connector_runtime(
        &self,
        injected: Option<LocalConnectorRuntime>,
        apps: Arc<AppRegistry>,
        manager: Option<&Arc<ash_core_plugins::ExtensionPackageManager>>,
        product_connector_ids: BTreeSet<connectors::ConnectorId>,
    ) -> Result<ProfileConnectors, OpenAppServerError> {
        let mut shared = self.connectors.lock().map_err(open_error)?;
        if let Some(shared) = shared.as_ref() {
            let mut runtime = shared.runtime.lock().map_err(open_error)?;
            let same_manager = match (runtime.plugins_manager.as_ref(), manager) {
                (Some(current), Some(requested)) => Arc::ptr_eq(current, requested),
                (None, None) => true,
                _ => false,
            };
            if !same_manager
                || !runtime.apps.same_hosts(&apps)
                || runtime.product_connector_ids != product_connector_ids
                || injected
                    .as_ref()
                    .is_some_and(|injected| !runtime.ptr_eq(injected))
            {
                return Err(open_error("Connector profile configuration conflict"));
            }
            // Package sources can change while no Directory watcher is running.
            runtime.reconcile_sources()?;
            return Ok(shared.clone());
        }
        let mut runtime = match injected {
            Some(runtime) => runtime,
            None => LocalConnectorRuntime::from_plugin_authority(
                &self.state,
                self.plugin_authority.clone(),
                Arc::clone(&self.secrets),
            )?,
        };
        runtime.bind_sources(
            &self.profile_root,
            &self.editor_extension_policy,
            apps,
            manager,
            product_connector_ids,
        )?;
        let watcher = crate::server::connector_runtime::ConnectorWatcher::start(
            runtime.service.authority(),
            Arc::clone(&self.updates),
        );
        let connectors = ProfileConnectors {
            runtime: Arc::new(Mutex::new(runtime)),
            watcher: Arc::new(watcher),
        };
        *shared = Some(connectors.clone());
        Ok(connectors)
    }

    fn plugins_manager(
        &self,
        config: BTreeMap<
            ash_utils_plugins::ExtensionSourceId,
            ash_core_plugins::RemoteExtensionsConfig,
        >,
    ) -> Result<Arc<ash_core_plugins::ExtensionPackageManager>, OpenAppServerError> {
        let mut extension_packages = self
            .extension_packages
            .lock()
            .map_err(|_| OpenAppServerError("profile Extensions lock poisoned".into()))?;
        if let Some(authority) = extension_packages.as_ref() {
            if authority.config == config {
                return Ok(Arc::clone(&authority.manager));
            }
            return Err(OpenAppServerError(
                "one profile runtime cannot use multiple Extensions authorities".into(),
            ));
        }
        let providers = extension_packages_providers(&config)?;
        let manager = Arc::new(open_plugin_manager(&self.profile_root, providers)?);
        let watcher = crate::server::extension_packages_runtime::ExtensionsChangeWatcher::start(
            &manager,
            Arc::clone(&self.updates),
        );
        *extension_packages = Some(ProfileExtensionsAuthority {
            config,
            manager: Arc::clone(&manager),
            _watcher: watcher,
        });
        Ok(manager)
    }
}

fn open_plugin_manager(
    profile: &std::path::Path,
    providers: ash_core_plugins::ExtensionSources,
) -> Result<ash_core_plugins::ExtensionPackageManager, OpenAppServerError> {
    let home = profile.to_owned();
    let manager = ash_core_plugins::ExtensionPackageManager::open(
        profile.join("extensions-manager"),
        providers,
    )
    .and_then(|manager| {
        manager.with_offline_plugins(include_bytes!(
            "../../../resources/product-services/offline-plugins.json"
        ))
    })
    .map_err(|error| OpenAppServerError(error.to_string()))?;
    Ok(manager.with_mcp_interpreters(move |kind| {
        let name = match kind {
            ash_core_plugins::RuntimeKind::Python => "python",
            ash_core_plugins::RuntimeKind::Node => "node",
        };
        let tool = ash_package_store::tools::Tool::for_host(&home, name)?;
        let interpreter = ash_package_store::tools::resolve(&home, name).ok()?;
        Some(ash_core_plugins::McpInterpreter {
            package_root: interpreter.package_root,
            path: interpreter.path,
            version: tool.release().version.clone(),
            lease: Box::new(interpreter.lease),
        })
    }))
}

/// Device-side model and remote codebase adapters installed before directory activation.
#[derive(Default)]
pub struct CodebaseProviders {
    models: Option<CodebaseModels>,
    cloud: CloudCodebaseProviderRegistry,
}

impl CodebaseProviders {
    pub fn new() -> Self {
        Self::default()
    }

    /// Installs optional device-side models used by Codebase and Tool Search.
    pub fn with_models(mut self, models: CodebaseModels) -> Self {
        self.models = Some(models);
        self
    }

    /// Installs optional remote codebase provider adapters.
    pub fn with_cloud(mut self, cloud: CloudCodebaseProviderRegistry) -> Self {
        self.cloud = cloud;
        self
    }
}

fn open_profile_secrets(
    profile_root: &Path,
    memory_setting: Result<String, std::env::VarError>,
    development_setting: Result<String, std::env::VarError>,
) -> Result<Arc<dyn SecretStore>, OpenAppServerError> {
    // The development host supplies this policy; a released host explicitly clears it.
    // Keep the previous encrypted store untouched instead of attempting an implicit migration.
    let (storage_root, default_mode) = match development_setting.as_deref() {
        Ok("1") => (
            profile_root.join("development-secrets"),
            ash_secrets::SecretStorageMode::File,
        ),
        Ok("0") | Err(std::env::VarError::NotPresent) => (
            profile_root.join("secrets"),
            ash_secrets::SecretStorageMode::Encrypted,
        ),
        Ok(_) | Err(std::env::VarError::NotUnicode(_)) => {
            return Err(open_error(
                "ASH_USE_DEVELOPMENT_SECRETSTORAGE must be 0 or 1",
            ));
        }
    };
    match memory_setting.as_deref() {
        Ok("1") => return Ok(Arc::new(ash_secrets::MemorySecretStore::default())),
        Ok("0") | Err(std::env::VarError::NotPresent) => {}
        Ok(_) | Err(std::env::VarError::NotUnicode(_)) => {
            return Err(open_error("ASH_USE_INMEMORY_SECRETSTORAGE must be 0 or 1"));
        }
    }
    #[cfg(not(test))]
    let keyring =
        ash_keyring_store::KeyringSecretStore::for_profile(profile_root).map_err(open_error)?;
    // Unit tests reopen profiles but must never allocate persistent entries in the developer's
    // OS keyring. Keep their injected keys inside the fixture so TempDir owns their lifetime.
    #[cfg(test)]
    let keyring = ash_secrets::FileSecretStore::open(profile_root.join("test-keyring"))
        .map_err(open_error)?;
    ProfileSecretStore::open_with_default_mode(storage_root, Arc::new(keyring), default_mode)
        .map(|store| {
            Arc::new(ash_secrets::SessionSecretStore::new(Arc::new(store))) as Arc<dyn SecretStore>
        })
        .map_err(open_error)
}

/// Opens the App Server used by embedded clients and server process hosts.
pub fn open_app_server(
    options: AppServerOptions,
    adapters: crate::HostAdapters,
) -> Result<AppServer, OpenAppServerError> {
    open_app_server_with_codebase_providers(options, CodebaseProviders::default(), adapters)
}

/// Opens an App Server with explicit cloud codebase provider adapters.
pub fn open_app_server_with_cloud_providers(
    options: AppServerOptions,
    cloud_codebase_providers: CloudCodebaseProviderRegistry,
    adapters: crate::HostAdapters,
) -> Result<AppServer, OpenAppServerError> {
    open_app_server_with_codebase_providers(
        options,
        CodebaseProviders::new().with_cloud(cloud_codebase_providers),
        adapters,
    )
}

async fn require_history_owner(
    store: &ash_state::SqliteThreadStore,
) -> Result<(), OpenAppServerError> {
    if store
        .history_receiver()
        .await
        .map_err(open_error)?
        .is_some()
    {
        return Err(open_error("profile history belongs to another host"));
    }
    Ok(())
}

/// Opens an App Server with semantic model and/or remote index provider adapters.
pub fn open_app_server_with_codebase_providers(
    options: AppServerOptions,
    providers: CodebaseProviders,
    adapters: crate::HostAdapters,
) -> Result<AppServer, OpenAppServerError> {
    ash_async_utils::block_on(Box::pin(open_directory_server(
        options, providers, adapters,
    )))
}

async fn open_directory_server(
    mut options: AppServerOptions,
    providers: CodebaseProviders,
    adapters: crate::HostAdapters,
) -> Result<AppServer, OpenAppServerError> {
    use ash_app_server_daemon::startup_trace::StartupTrace;

    let profile_services = StartupTrace::span("directory-profile-services");
    let product_services = options.product_services.take();
    let mut github_browser_configurations = product_services
        .as_ref()
        .map(|services| services.github_enterprise_accounts.clone())
        .unwrap_or_default();
    let github_account = product_services
        .as_ref()
        .and_then(|services| services.github_account.clone());
    let report_issue_url = product_services
        .as_ref()
        .and_then(|services| services.report_issue_url.clone());
    if options.plugin_package_service.is_none()
        && let Some(sources) = product_services
            .as_ref()
            .map(crate::LocalProductServicesConfig::extension_sources)
            .cloned()
    {
        if let Some(runtime) = &options.profile_runtime {
            let manager = runtime.plugins_manager(sources)?;
            let client: Arc<dyn ash_core_plugins::ExtensionPackageService> = manager.clone();
            options.plugin_package_service = Some(client);
            options.plugins_manager = Some(manager);
        } else {
            options = options.with_plugin_providers(extension_packages_providers(&sources)?)?;
        }
    }
    let plugin_package_service = options.plugin_package_service.take();
    let plugins_manager = options.plugins_manager.take();
    let mcp_oauth_providers = std::mem::take(&mut options.mcp_oauth_providers);
    let profile_runtime = options.profile_runtime.take();
    if profile_runtime.is_some() && options.trace_exporter.is_some() {
        return Err(OpenAppServerError(
            "configure trace export on the shared profile runtime".into(),
        ));
    }
    if profile_runtime.is_some() && options.session_state_mode != SessionStateMode::Durable {
        return Err(OpenAppServerError(
            "a shared profile runtime requires durable Session state".into(),
        ));
    }
    if let Some(runtime) = &profile_runtime {
        let requested_root = std::fs::canonicalize(&options.profile_root).map_err(open_error)?;
        if requested_root != runtime.profile_root {
            return Err(OpenAppServerError(
                "shared profile runtime does not match the requested profile root".into(),
            ));
        }
    }
    let editor_extension_policy = match &profile_runtime {
        Some(runtime) => Arc::clone(&runtime.editor_extension_policy),
        None => Arc::new(
            ash_core_plugins::EditorExtensionPolicy::open(
                options.profile_root.join("editor-extension-policy.json"),
            )
            .map_err(|error| {
                open_error(format!("editor extension policy unavailable: {error:?}"))
            })?,
        ),
    };
    let state_runtime = match &profile_runtime {
        Some(runtime) => runtime.state_runtime(),
        None => Arc::new(ash_state::StateRuntime::open(&options.profile_root).map_err(open_error)?),
    };
    let extension_state = match &profile_runtime {
        Some(runtime) => Arc::clone(&runtime.extension_state),
        None => Arc::new(
            ash_state::SqliteExtensionStateStore::open(state_runtime.database_path())
                .await
                .map_err(open_error)?,
        ),
    };
    let network_policy = profile_runtime
        .as_ref()
        .map(|runtime| runtime.network_policy.clone())
        .unwrap_or_else(|| OutboundNetworkPolicy::new(NetworkAccess::Any));
    let (database_path, threads, config, trace_recorder, history) =
        match (&profile_runtime, options.session_state_mode) {
            (Some(runtime), SessionStateMode::Durable) => (
                runtime.state.database_path().to_path_buf(),
                Arc::clone(&runtime.threads),
                Arc::clone(&runtime.config),
                Arc::clone(&runtime.trace_recorder),
                Some(Arc::clone(&runtime.history)),
            ),
            (Some(_), SessionStateMode::Ephemeral) => unreachable!("validated above"),
            (None, SessionStateMode::Durable) => {
                let database_path = state_runtime.database_path().to_path_buf();
                let repository = LocalStateRepository::open(&state_runtime)
                    .await
                    .map_err(open_error)?;
                let history = repository.thread_store();
                require_history_owner(&history).await?;
                let config = Arc::new(
                    ConfigStore::open_with_paths(
                        database_path.clone(),
                        options.profile_root.join("config.toml"),
                    )
                    .map_err(|error| OpenAppServerError(error.0))?,
                );
                let snapshot = config
                    .read_snapshot()
                    .map_err(|error| OpenAppServerError(error.0))?;
                network_policy.update(network_access(&snapshot.values.network));
                let attachments = open_attachments(&options.profile_root, network_policy.clone())?;
                let trace_recorder = configured_trace_recorder(&snapshot);
                let threads = repository
                    .recover_threads_with_attachments_and_diagnostics(
                        attachments,
                        Some(trace_recorder.clone()),
                    )
                    .await
                    .map_err(open_error)?;
                (
                    database_path,
                    threads,
                    config,
                    trace_recorder,
                    Some(history),
                )
            }
            (None, SessionStateMode::Ephemeral) => {
                let database_path = state_runtime.database_path().to_path_buf();
                let config = Arc::new(
                    ConfigStore::open_with_paths(
                        database_path.clone(),
                        options.profile_root.join("config.toml"),
                    )
                    .map_err(|error| OpenAppServerError(error.0))?,
                );
                let snapshot = config
                    .read_snapshot()
                    .map_err(|error| OpenAppServerError(error.0))?;
                network_policy.update(network_access(&snapshot.values.network));
                let attachments = open_attachments(&options.profile_root, network_policy.clone())?;
                let trace_recorder = configured_trace_recorder(&snapshot);
                let threads = Arc::new(
                    ThreadController::with_store_and_attachments(
                        Arc::new(InMemoryThreadStore::default()),
                        attachments,
                    )
                    .with_diagnostics(trace_recorder.clone()),
                );
                (database_path, threads, config, trace_recorder, None)
            }
        };
    let stores = match &profile_runtime {
        Some(runtime) => runtime.stores.clone(),
        None => {
            Arc::new(LocalProfileStores::open(&state_runtime, options.session_state_mode).await?)
        }
    };
    threads
        .migrate_model_providers(&model_provider_info::legacy_model_providers())
        .await
        .map_err(open_error)?;

    if profile_runtime.is_none() {
        threads
            .install_time_context_provider(Arc::new(crate::time_context::ConfigTimeContext::new(
                config.clone(),
            )))
            .map_err(open_error)?;
    }
    let user_config = config
        .read_snapshot()
        .map_err(|error| OpenAppServerError(error.0))?;
    network_policy.update(network_access(&user_config.values.network));
    let network = ash_http_client::OutboundNetworkSnapshot::with_policy(
        ash_http_client::HttpClientConfig::default(),
        network_policy.clone(),
    )
    .map_err(open_error)?;
    network.set_http_compatibility_mode(
        crate::server::http_transport_mode(user_config.values.network.http_mode),
        user_config.revision.get(),
    );
    let application_http: Arc<dyn ash_http_client::HttpClient> = Arc::new(
        ash_http_client::ReqwestHttpClient::with_network(network.clone()).map_err(open_error)?,
    );
    let dir_config_access = if options.dir_config.is_some() {
        InitialDirGrantPolicy::HostConfiguration
    } else {
        options.initial_dir_grant_policy.clone()
    };
    if options.dir_config.is_none()
        && let Some(dir_root) = &options.dir_root
    {
        options.dir_config = Some(default_dir_config(dir_root)?);
    }
    let profile_secrets = match (&profile_runtime, options.connector_runtime.as_ref()) {
        (Some(runtime), Some(connectors)) => {
            if !Arc::ptr_eq(&runtime.secrets, &connectors.secrets) {
                return Err(OpenAppServerError(
                    "shared profile runtime and Connector runtime use different SecretStore authorities"
                        .into(),
                ));
            }
            Arc::clone(&runtime.secrets)
        }
        (Some(runtime), None) => Arc::clone(&runtime.secrets),
        (None, Some(connectors)) => Arc::clone(&connectors.secrets),
        (None, None) => open_profile_secrets(
            &options.profile_root,
            std::env::var("ASH_USE_INMEMORY_SECRETSTORAGE"),
            std::env::var("ASH_USE_DEVELOPMENT_SECRETSTORAGE"),
        )?,
    };
    let github = match (
        &options.github_extension,
        &options.github_authentication_extension,
    ) {
        (None, _) => None,
        (Some(_), Some(_)) => Some(SignIn::ProductAccount),
        (Some(_), None) => Some(SignIn::RemoteMcp(
            crate::github_extension::mcp_connector(editor_extension_policy.clone())
                .map_err(open_error)?,
        )),
    };
    let apps = Arc::new(crate::ash_apps::register(github).map_err(open_error)?);
    let injected = options.connector_runtime.take();
    let product_connector_ids = product_services
        .as_ref()
        .into_iter()
        .filter(|_| plugins_manager.is_some())
        .flat_map(|services| &services.connector_oauth)
        .map(|config| config.connector_id().clone())
        .collect();
    let (connector_sources, connector_watcher) = if let Some(profile) = &profile_runtime {
        let shared = profile.connector_runtime(
            injected,
            apps,
            plugins_manager.as_ref(),
            product_connector_ids,
        )?;
        (shared.runtime, Some(shared.watcher))
    } else {
        let mut runtime = match injected {
            Some(runtime) => runtime,
            None => {
                let plugins = PluginActivationAuthority::open(options.profile_root.join("plugins"))
                    .map_err(open_error)?;
                LocalConnectorRuntime::from_plugin_authority(
                    &state_runtime,
                    plugins,
                    Arc::clone(&profile_secrets),
                )?
            }
        };
        runtime.bind_sources(
            state_runtime.profile_root(),
            &editor_extension_policy,
            apps,
            plugins_manager.as_ref(),
            product_connector_ids,
        )?;
        (Arc::new(Mutex::new(runtime)), None)
    };
    // OAuth adapters use this Directory's HTTP client and the shared credential service.
    let mut connector_runtime = connector_sources.lock().map_err(open_error)?.clone();
    drop(profile_services);
    let node_runtime = StartupTrace::span("directory-node-runtime");
    let managed_node = ManagedNodeRuntime::from_install_context(&InstallContext::current()).ok();
    drop(node_runtime);
    let provider_services = StartupTrace::span("directory-providers");
    let extension_packages_language_runtime = plugins_manager.as_ref().map(|manager| {
        crate::server::extension_packages_language_runtime::ExtensionsLanguageRuntime::new(
            Arc::clone(manager),
            managed_node.clone(),
            options.language_server_providers.clone(),
        )
    });
    if let Some(runtime) = &extension_packages_language_runtime {
        options.language_server_providers = runtime.providers().map_err(OpenAppServerError)?;
    }
    if let Some(services) = &product_services {
        if let Some(image) = &services.image_generation {
            if options.image_generation_backend.is_some() {
                return Err(OpenAppServerError(
                    "image backend is configured twice".into(),
                ));
            }
            let mut headers = Vec::new();
            if let Some(reference) = &image.credential_reference {
                let key = ash_secrets::SecretKey::new(reference).map_err(open_error)?;
                let secret = profile_secrets
                    .load(&key)
                    .map_err(open_error)?
                    .ok_or_else(|| {
                        OpenAppServerError("configured image service credential is missing".into())
                    })?;
                let token = std::str::from_utf8(secret.expose()).map_err(|_| {
                    OpenAppServerError("image service credential must be UTF-8".into())
                })?;
                if token.is_empty() || token.chars().any(char::is_control) {
                    return Err(OpenAppServerError(
                        "image service credential is invalid".into(),
                    ));
                }
                headers.push(ash_http_client::HttpHeader::new(
                    "authorization",
                    format!("Bearer {token}"),
                ));
            }
            let client = Arc::new(ash_client::AshClient::new(Arc::clone(&application_http)));
            options.image_generation_backend = Some(Arc::new(
                image_generation::JsonImageGenerationBackend::new(
                    image.service_name.clone(),
                    image.endpoint.clone(),
                    image.credential_reference.clone(),
                    headers,
                    client,
                )
                .map_err(OpenAppServerError)?,
            ));
        }
        if let Some(policy) = &services.git_attribution {
            if options.git_attribution.is_some() {
                return Err(OpenAppServerError(
                    "Git attribution is configured twice".into(),
                ));
            }
            options.git_attribution = Some(Arc::new(policy.policy()));
        }
    }
    let mut network_services = Vec::new();
    if let Some(services) = &product_services {
        for (name, extension_packages) in &services.extension_sources {
            network_services.push((
                format!("marketplace:{name}"),
                extension_packages.metadata_base_url().to_string(),
            ));
            network_services.push((
                format!("marketplace:{name}"),
                extension_packages.targets_base_url().to_string(),
            ));
        }
        if let Some(image) = &services.image_generation {
            network_services.push((image.service_name.clone(), image.endpoint.clone()));
        }
        if let Some(github) = &services.github_account {
            network_services.push(("github-account".into(), github.broker_base_url.to_string()));
        }
        for github in &services.github_enterprise_accounts {
            network_services.push((
                format!("github-account/{}", github.host),
                github.broker_base_url.to_string(),
            ));
        }
        for oauth in &services.connector_oauth {
            if let crate::product_services::ProductConnectorOAuthConfig::GitHubBrokered {
                connector_id,
                config,
            } = oauth
            {
                network_services
                    .push((connector_id.to_string(), config.broker_base_url.to_string()));
            }
        }
    }
    if let Some(services) = product_services {
        configure_product_connector_oauth(
            &mut connector_runtime,
            services.connector_oauth,
            Arc::clone(&application_http),
        )?;
    }
    let dir_config = options.dir_config.map(|dir_config| {
        Arc::new(DirConfigTracker::new(
            DirConfigStore::open(
                dir_config.config_path,
                DirConfigScope::new(dir_config.dir_id),
            ),
            dir_config_access,
        ))
    });
    if let Some(dir_config) = &dir_config {
        dir_config
            .read_authorized(&user_config)
            .map_err(|error| OpenAppServerError(error.0))?;
    }
    let provider_configs = ProviderConfigRegistry::builtin();
    let (diagnostics, telemetry, analytics) = match &profile_runtime {
        Some(runtime) => (
            runtime.diagnostics.clone(),
            runtime.telemetry.clone(),
            runtime.analytics.clone(),
        ),
        None => {
            let diagnostics = diagnostics::Diagnostics::default();
            let telemetry = match options.trace_exporter.take() {
                Some(exporter) => ash_otel::Telemetry::with_exporter(diagnostics.clone(), exporter),
                None => ash_otel::Telemetry::new(diagnostics.clone()),
            };
            (
                diagnostics,
                telemetry,
                Arc::new(analytics::Analytics::default()),
            )
        }
    };
    let model_client = match options.model_operation_client.take() {
        Some(client) => client,
        None => Arc::new(ash_client::AshClient::new(
            telemetry.instrument_http(Arc::clone(&application_http)),
        )),
    };
    let model_operation_client = Some(Arc::clone(&model_client));
    let codex_home = match options.codex_home.take() {
        Some(home) => home,
        None => ash_chatgpt::codex_home().map_err(|error| OpenAppServerError(error.to_string()))?,
    };
    let chatgpt_oauth = match &model_operation_client {
        Some(client) => ChatGptOAuth::with_client(
            codex_home,
            Arc::clone(&profile_secrets),
            Arc::clone(client),
            ash_chatgpt::ChatGptAuthManagement::Codex,
        ),
        None => ChatGptOAuth::production(codex_home, Arc::clone(&profile_secrets))
            .map_err(|error| OpenAppServerError(error.to_string()))?,
    };
    let chatgpt_plan = ash_chatgpt::ChatGptPlanOAuth::with_client(
        Arc::clone(&profile_secrets),
        options.profile_root.join("chatgpt-plan.lock"),
        Arc::clone(&model_client),
    );
    let kimi_oauth = match &model_operation_client {
        Some(client) => KimiOAuth::with_client(Arc::clone(&profile_secrets), Arc::clone(client)),
        None => KimiOAuth::production(Arc::clone(&profile_secrets))
            .map_err(|error| OpenAppServerError(error.to_string()))?,
    };
    let glm_auth = |provider| {
        if options.host_zcode_credentials {
            GlmOAuth::with_zcode_credentials(
                provider,
                Arc::clone(&profile_secrets),
                Arc::clone(&model_client),
            )
            .map_err(|error| OpenAppServerError(error.to_string()))
        } else {
            Ok(GlmOAuth::with_client(
                provider,
                Arc::clone(&profile_secrets),
                Arc::clone(&model_client),
            ))
        }
    };
    let bigmodel_oauth = glm_auth(GlmProvider::BigModel)?;
    let zai_oauth = glm_auth(GlmProvider::Zai)?;
    let glm_accounts = [
        bigmodel_oauth,
        zai_oauth,
        glm_auth(GlmProvider::BigModelStartPlan)?,
        glm_auth(GlmProvider::ZaiStartPlan)?,
    ];
    let supergrok_oauth = match (&model_operation_client, &options.grok_auth_path) {
        (Some(client), Some(path)) => supergrok::SuperGrokOAuth::with_grok_auth_file(
            Arc::clone(&profile_secrets),
            Arc::clone(client),
            options.profile_root.join("xai.lock"),
            path.clone(),
        ),
        (Some(client), None) => supergrok::SuperGrokOAuth::with_client(
            Arc::clone(&profile_secrets),
            Arc::clone(client),
            options.profile_root.join("xai.lock"),
        ),
        (None, _) => supergrok::SuperGrokOAuth::production(
            Arc::clone(&profile_secrets),
            options.profile_root.join("xai.lock"),
        )
        .map_err(|error| OpenAppServerError(error.to_string()))?,
    };
    let catalog_cache = options.profile_root.join("cache/models");
    // The retired shared catalog cannot be attributed to either provider.
    let _ = std::fs::remove_file(catalog_cache.join("glm.json"));
    let mut model_provider = match model_operation_client {
        Some(client) => ModelProviderRuntime::with_client_and_secrets(
            provider_configs.clone(),
            telemetry.instrument_model(client),
            Arc::clone(&profile_secrets),
        ),
        None => ModelProviderRuntime::with_secrets(
            provider_configs.clone(),
            Arc::clone(&profile_secrets),
        ),
    }
    .with_catalog_cache(catalog_cache)
    .with_response_diagnostics(Arc::new(diagnostics.clone()))
    .with_chatgpt_oauth(Arc::clone(&chatgpt_oauth))
    .with_chatgpt_plan(Arc::clone(&chatgpt_plan))
    .with_kimi_oauth(Arc::clone(&kimi_oauth))
    .with_glm_accounts(glm_accounts.clone())
    .with_supergrok_oauth(Arc::clone(&supergrok_oauth));
    let kimi_desktop = options
        .host_kimi_credentials
        .then(|| KimiDesktop::production(Arc::clone(&profile_secrets)))
        .flatten()
        .map(Arc::new);
    if let Some(desktop) = &kimi_desktop {
        model_provider = model_provider.with_kimi_desktop(Arc::clone(desktop));
    }
    if options.host_kimi_credentials {
        if let Some(cli) = KimiCli::production() {
            model_provider = model_provider.with_kimi_cli(Arc::new(cli));
        }
    }
    let models_manager = model_provider.models_manager();
    let model_provider = Arc::new(model_provider);
    let catalog_runtime = crate::server::request_dispatch::runtime()
        .map_err(|error| OpenAppServerError(error.to_string()))?;
    let configured_model = Arc::new(ConfigBackedModelService {
        config: config.clone(),
        dir_config: dir_config.clone(),
        provider_configs: provider_configs.clone(),
        models_manager,
        catalog_provider: model_provider.clone(),
        catalog_runtime,
        resolver: Arc::new(ModelProviderSnapshotResolver {
            model_provider: model_provider.clone(),
        }),
    });
    let mut runtime_config = resolve_local_config(&user_config, dir_config.as_deref())
        .map_err(|error| OpenAppServerError(error.0))?;
    runtime_config.providers.extend(
        model_provider
            .preferred_connections(&runtime_config.connections)
            .map_err(open_error)?,
    );
    let review_metrics = diagnostics.metrics();
    let approval_review_model: ash_core::ApprovalReviewerFactory = Arc::new(move |model| {
        let Some((identity, runtime)) = model.approval_review_model()? else {
            return Ok(ash_extension_api::ApprovalReviewer::Unavailable);
        };
        let reasoning = runtime.reasoning_config(ModelSelection::ConfiguredDefault, None)?;
        Ok(guardian_v2::reviewer(
            guardian_v2::ProviderReviewModel::new(
                identity,
                Arc::new(ReviewModelInvoker::new(runtime)?),
            )
            .with_reasoning(reasoning)
            .with_metrics(review_metrics.clone()),
        ))
    });
    let skill_config = Arc::new(LocalSkillConfigProvider {
        config: Arc::clone(&config),
    });
    let built_in_skill_root = resolve_built_in_skill_root(options.built_in_skills);
    let installation = InstallContext::current();
    let (mut extension_roots, prepared_extension_root) = resolve_extension_sources(
        &options.profile_root,
        installation.method(),
        installation.bundled_resource_directory("extensions"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.build/builtin"),
    );
    if installation.method() == InstallMethod::Package
        && let Some(layout) = installation.package_layout()
        && let Some(root) = extension_roots.first_mut()
        && root.kind == ash_external_ext::packages::ExtensionRootKind::BuiltIn
    {
        *root = root
            .clone()
            .with_package_metadata(layout.metadata_file().to_path_buf());
    }
    if let Some(config) = github_account {
        github_browser_configurations.push(github::GitHubBrowserConfig {
            host: "github.com".into(),
            client_id: config.client_id,
            broker_base_url: config.broker_base_url,
        });
    }
    let github_oauth = if let Some(executable) = options.github_authentication_extension.take() {
        let runtime = if let Some(profile) = &profile_runtime {
            let mut shared = profile
                .github_authentication
                .lock()
                .map_err(|_| open_error("GitHub authentication authority unavailable"))?;
            if let Some(runtime) = shared.as_ref() {
                if !runtime.matches(&executable, &github_browser_configurations) {
                    return Err(open_error(
                        "GitHub authentication profile configuration conflict",
                    ));
                }
                runtime.clone()
            } else {
                let runtime = GitHubAuthenticationRuntime::open(
                    executable,
                    github_browser_configurations,
                    application_http.clone(),
                    profile_secrets.clone(),
                    editor_extension_policy.clone(),
                )
                .map_err(open_error)?;
                *shared = Some(runtime.clone());
                runtime
            }
        } else {
            GitHubAuthenticationRuntime::open(
                executable,
                github_browser_configurations,
                application_http.clone(),
                profile_secrets.clone(),
                editor_extension_policy.clone(),
            )
            .map_err(open_error)?
        };
        Some(GitHubAuthenticationProvider::new(runtime))
    } else {
        None
    };
    let github_extension = if let Some(executable) = options.github_extension.take() {
        let runtime = if let Some(profile) = &profile_runtime {
            let mut shared = profile
                .github_extension
                .lock()
                .map_err(|_| open_error("GitHub API authority unavailable"))?;
            if let Some(runtime) = shared.as_ref() {
                if !runtime.matches(&executable) {
                    return Err(open_error("GitHub API profile configuration conflict"));
                }
                runtime.clone()
            } else {
                let runtime =
                    GitHubExtensionRuntime::open(executable, editor_extension_policy.clone())
                        .map_err(open_error)?;
                *shared = Some(runtime.clone());
                runtime
            }
        } else {
            GitHubExtensionRuntime::open(executable, editor_extension_policy.clone())
                .map_err(open_error)?
        };
        Some(runtime)
    } else {
        None
    };
    // Subscribe before the initial tool snapshot so a policy change while opening
    // a directory cannot be lost. Each directory reuses its existing config watcher.
    let apps = &connector_runtime.apps;
    let built_in_tool_changes = (!apps.is_empty() || plugins_manager.is_some())
        .then(|| editor_extension_policy.subscribe());
    let accounts = crate::ash_apps::accounts(apps, github_oauth.as_ref(), &editor_extension_policy);
    let github_api = github_extension.as_ref().map(|runtime| {
        runtime.provider(
            github_oauth
                .clone()
                .map(|provider| provider as Arc<dyn github::GitHubCredentialProvider>),
            application_http.clone(),
        )
    });
    drop(provider_services);
    let server_services = StartupTrace::span("directory-server-services");
    let mut login_drivers: Vec<Arc<dyn InteractiveLoginDriver>> = vec![
        chatgpt_plan.clone(),
        chatgpt_oauth.clone(),
        kimi_oauth.clone(),
        supergrok_oauth.clone(),
    ];
    login_drivers.extend(
        glm_accounts
            .iter()
            .cloned()
            .map(|auth| auth as Arc<dyn InteractiveLoginDriver>),
    );
    if let Some(github) = &github_oauth {
        login_drivers.push(github.clone());
    }
    let metadata_refreshers: Vec<Arc<dyn AccountMetadataRefresher>> = vec![
        kimi_oauth.account_metadata_refresher(kimi_desktop),
        supergrok_oauth.clone(),
    ];
    let login_service = Arc::new(
        LoginService::deferred_with_drivers(login_drivers)
            .and_then(|service| service.with_account_metadata_refreshers(metadata_refreshers))
            .map_err(|error| OpenAppServerError(error.to_string()))?,
    );
    chatgpt_plan
        .install_login_service(&login_service)
        .map_err(|error| OpenAppServerError(error.to_string()))?;
    chatgpt_oauth
        .install_login_service(&login_service)
        .map_err(|error| OpenAppServerError(error.to_string()))?;
    kimi_oauth
        .install_login_service(&login_service)
        .map_err(|error| OpenAppServerError(error.to_string()))?;
    for auth in &glm_accounts {
        auth.install_login_service(&login_service)
            .map_err(|error| OpenAppServerError(error.to_string()))?;
    }
    supergrok_oauth
        .install_login_service(&login_service)
        .map_err(|error| OpenAppServerError(error.to_string()))?;
    if let Some(github) = &github_oauth {
        github.install_login_service(&login_service);
    }
    let subscription_connections = vec![
        ash_chatgpt::CHATGPT_PLAN_PROVIDER_ID,
        ash_chatgpt::CHATGPT_SUBSCRIPTION_PROVIDER_ID,
        ash_kimi::KIMI_PROVIDER_ID,
        supergrok::SUPERGROK_SUBSCRIPTION_PROVIDER_ID,
        ash_glm::BIGMODEL_PROVIDER_ID,
        ash_glm::ZAI_PROVIDER_ID,
        ash_glm::BIGMODEL_START_PLAN_PROVIDER_ID,
        ash_glm::ZAI_START_PLAN_PROVIDER_ID,
    ];
    let direct_catalog: Arc<dyn ModelCatalog> = configured_model.clone();
    let agent_model: Arc<dyn ModelService> = options
        .agent_model_service
        .take()
        .unwrap_or_else(|| configured_model.clone());
    let update_dir = if dir_config.is_some() {
        options
            .dir_root
            .as_deref()
            .map(Dir::open_local)
            .transpose()
            .map_err(open_error)?
            .as_ref()
            .map(ash_file_access::DirBinding::from_dir)
    } else {
        None
    };
    let cloud_codebase_root = state_runtime.cloud_codebase_root().to_path_buf();
    let home = Arc::new(ash_home::AshHome::new(
        ash_utils_absolute_path::AbsolutePathBuf::from_absolute(state_runtime.profile_root())
            .map_err(open_error)?,
    ));
    let server_construct = StartupTrace::span("directory-server-construct");
    let updates = match &profile_runtime {
        Some(runtime) => runtime.scoped_updates(update_dir)?,
        None => Arc::new(UpdateBroker::default()),
    };
    let server = AppServer::new_with_updates(
        threads,
        agent_model,
        updates,
        network_policy.clone(),
        adapters.diff,
    )
    .with_ide_registry(
        profile_runtime
            .as_ref()
            .map(|profile| profile.ide_registry.clone()),
    )
    .with_trace_recorder(trace_recorder)
    .with_terminal_host(
        profile_runtime
            .as_ref()
            .and_then(|profile| profile.terminal_host.clone()),
    )
    .with_home(home)
    .with_network_diagnostics(network.clone(), application_http.clone(), network_services)
    .with_telemetry(diagnostics.clone(), telemetry, analytics)
    .with_build_info(options.build_info.take().unwrap_or_else(|| {
        profile_runtime
            .as_ref()
            .map(|runtime| runtime.build_info.clone())
            .unwrap_or_else(|| build_info::BuildInfo::new(None, None))
    }))
    .with_model_catalog(direct_catalog)
    .with_secret_store(Arc::clone(&profile_secrets))
    .with_provider_credentials(Arc::new(
        ash_model_provider::ProviderCredentialService::new(
            provider_configs.clone(),
            Arc::clone(&profile_secrets),
        ),
    ))
    .with_approval_review_model(Some(approval_review_model));
    drop(server_construct);
    let mut server = if let Some(profile) = &profile_runtime {
        server.with_profile_config_store(
            Arc::clone(&config),
            Arc::clone(&profile.config_notifications),
        )
    } else {
        server.with_config_store(Arc::clone(&config))
    }
    .with_extension_state_store(extension_state)
    .with_backup_store(stores.backup.clone())
    .with_artifact_catalog(
        stores.artifact_catalog.clone(),
        state_runtime.profile_root().join("documents"),
        history.clone(),
    )
    .map_err(open_error)?
    .with_login_service(login_service)
    .with_chatgpt_account(Arc::new(ash_chatgpt::ChatGptAccount::new(chatgpt_oauth)))
    .with_kimi_account(kimi_oauth)
    .with_supergrok_account(supergrok_oauth)
    .with_glm_accounts(glm_accounts)
    .with_language_server_providers(options.language_server_providers)
    .with_slash_command_catalog(options.slash_commands)
    .with_state_runtime(Arc::clone(&state_runtime))
    .with_provider_runtime(model_provider.clone())
    .with_semantic_model_provider(model_provider)
    .with_cloud_codebase_storage_root(cloud_codebase_root)
    .with_cloud_codebase_providers(providers.cloud)
    .with_extension_roots(extension_roots);
    if let Some(root) = prepared_extension_root {
        server = server.with_prepared_extension_sources(root);
    }
    server.apps = apps.clone();
    if let Some(runtime) = github_extension {
        server = server.with_built_in_extension_runtime(runtime);
    }
    if let Some(github) = github_oauth {
        server = server.with_built_in_extension_runtime(github.runtime());
        server = server
            .with_github_accounts(github.clone())
            .with_github_credentials(github.clone());
        if let Some(provider) = &github_api {
            server = server
                .with_github_provider(github, provider.clone())
                .map_err(open_error)?;
        }
    }
    if let (Some(target), Some(provider)) = (report_issue_url, github_api) {
        server = server.with_issue_reporter(
            github::GitHubIssueReporter::new(&target, provider).map_err(open_error)?,
        );
    }
    let queue = StartupTrace::span("directory-server-queue");
    if options.session_state_mode == SessionStateMode::Durable {
        let directory = options
            .dir_root
            .as_ref()
            .map(std::fs::canonicalize)
            .transpose()
            .map_err(open_error)?
            .map(|directory| {
                directory
                    .into_os_string()
                    .into_string()
                    .map_err(|_| OpenAppServerError("queue directory must be UTF-8".into()))
            })
            .transpose()?;
        let queue = match &profile_runtime {
            Some(runtime) => runtime.queue_store()?,
            None => Arc::new(
                queue::QueueStore::open(&database_path)
                    .await
                    .map_err(open_error)?,
            ),
        };
        server = server
            .with_queue_store(queue.clone(), directory)
            .map_err(OpenAppServerError)?;
        if let Some(directory) = &options.dir_root {
            let identity = history
                .as_ref()
                .expect("durable history store")
                .history_identity()
                .await
                .map_err(open_error)?;
            server.task_delivery = Some(Arc::new(
                task_delivery::Runtime::new(
                    stores
                        .task_delivery
                        .get_or_try_init(async || {
                            task_delivery::Store::open(&database_path)
                                .await
                                .map(Arc::new)
                        })
                        .await
                        .map_err(open_error)?
                        .clone(),
                    task_delivery::RuntimeServices {
                        profile_root: options.profile_root.clone(),
                        directory: directory.clone(),
                        profile_id: identity,
                        threads: Arc::downgrade(server.threads()),
                        queue,
                        config: config.clone(),
                        peer: Arc::new(crate::task_delivery_host::SshPeer(
                            options.profile_root.clone(),
                        )),
                    },
                )
                .map_err(open_error)?,
            ));
        }
    }
    drop(queue);
    let agent = StartupTrace::span("directory-server-agent");
    server = server
        .with_skill_runtime(
            built_in_skill_root,
            skill_config,
            options.web_search_backend.take(),
        )
        .map_err(OpenAppServerError)?;
    let message_board = {
        let message_board = stores
            .message_board
            .open(&user_config.values.message_board, &application_http)
            .await
            .map_err(open_error)?;
        if options.session_state_mode == SessionStateMode::Durable {
            message_board
                .recover_deleted_sessions(
                    &user_config.values.message_board_cleanup,
                    server.threads(),
                )
                .await;
        }
        message_board
    };
    server = server
        // Both agent tools and package discovery need the profile policy on their first pass.
        .with_editor_extension_policy(editor_extension_policy.clone())
        .with_agent_capabilities(
            adapters.install_item_tools,
            stores.notes.clone(),
            message_board,
            options.image_generation_backend.take(),
            &options.profile_root.join("generated-images"),
            options
                .git_attribution
                .clone()
                .unwrap_or_else(|| Arc::new(git_attribution::GitAttributionPolicy::Disabled)),
        )
        .map_err(OpenAppServerError)?;
    drop(agent);
    let local_state = StartupTrace::span("directory-server-local-state");
    server = server
        .with_debug_workspace_store(stores.debug_workspaces.clone())
        .with_projects(stores.projects.clone())
        .map_err(OpenAppServerError)?;
    if let Some(history) = history {
        require_history_owner(&history).await?;
        server = server.with_history_store(history);
    }
    server = server
        .with_teams(stores.teams.clone())
        .map_err(OpenAppServerError)?
        .with_asset_store(stores.assets.clone())
        .with_memories(stores.memories.clone())
        .map_err(OpenAppServerError)?;
    drop(local_state);
    if let Some(profile) = &profile_runtime {
        server = server.with_message_history_store(profile.message_history.clone());
        server.session_runtimes = Some(profile.session_runtimes.clone());
        server = server.with_automation_store(profile.automation_store());
        server = server.with_symphony_store(profile.symphony_store());
    } else {
        server = server.with_message_history_store(Arc::new(
            ash_state::SqliteMessageHistory::open(
                &database_path,
                message_history::MessageHistoryRetention::default(),
            )
            .await
            .map_err(open_error)?,
        ));
    }
    if let Some(models) = providers.models {
        server = server.with_codebase_models(models);
    }
    let language = StartupTrace::span("directory-server-language");
    if let Some(runtime) = extension_packages_language_runtime {
        server = server
            .with_extension_packages_language_runtime(runtime)
            .map_err(OpenAppServerError)?;
    }
    drop(language);
    let extension_sources = StartupTrace::span("directory-server-extension-sources");
    if let Some(manager) = plugins_manager {
        server = if profile_runtime.is_some() {
            server.with_profile_plugins_manager(manager)
        } else {
            server.with_plugins_manager(manager)
        };
    } else if let Some(client) = plugin_package_service {
        server = server.with_plugin_package_service(client);
    }
    drop(extension_sources);
    drop(server_services);
    let extension_host = StartupTrace::span("directory-extension-host");
    let mcp_updates = McpCatalogUpdates::default()
        .with_execution_environments(&options.execution_environments)
        .map_err(OpenAppServerError)?
        .with_metrics(diagnostics.metrics());
    mcp_updates.bind_extensions(server.agent_extension_registry());
    let mcp_changes = mcp_updates.subscribe();
    let mcp_runtime = server.mcp_runtime.clone();
    let mcp_runtime_intent_changes = mcp_runtime.subscribe();
    let mcp_runtime_intent_snapshot = mcp_runtime.intents();
    let oauth_targets = match network_access(&user_config.values.network) {
        NetworkAccess::Any => ash_http_client::NetworkTargetPolicy::PublicInternetOnly,
        NetworkAccess::Hosts(_) => ash_http_client::NetworkTargetPolicy::Any,
    };
    let mut oauth_http_config = ash_http_client::HttpClientConfig::default()
        .with_network_target_policy(oauth_targets)
        .with_response_body_limit(
            ash_http_client::ResponseBodyLimit::new(
                std::num::NonZeroUsize::new(1024 * 1024).expect("nonzero OAuth response limit"),
            )
            .map_err(open_error)?,
        )
        .with_timeouts(ash_http_client::TransportTimeouts::new(
            ash_http_client::Timeout::After(Duration::from_secs(15)),
            ash_http_client::Timeout::After(Duration::from_secs(30)),
            ash_http_client::Timeout::Disabled,
            ash_http_client::Timeout::After(Duration::from_secs(45)),
        ));
    if oauth_targets == ash_http_client::NetworkTargetPolicy::PublicInternetOnly {
        oauth_http_config =
            oauth_http_config.with_proxy_policy(ash_http_client::ProxyPolicy::Direct);
    }
    let oauth_network = ash_http_client::OutboundNetworkSnapshot::with_policy(
        oauth_http_config,
        network_policy.clone(),
    )
    .map_err(open_error)?;
    let oauth_http: Arc<dyn ash_http_client::HttpClient> = Arc::new(
        ash_http_client::ReqwestHttpClient::with_network(oauth_network).map_err(open_error)?,
    );
    let browser_oauth = connector_runtime.oauth.get_or_insert_with(|| {
        Arc::new(connectors::ConnectorOAuthService::new(
            Arc::clone(&connector_runtime.service),
            [],
        ))
    });
    if let Some(service) = Arc::get_mut(browser_oauth) {
        service.set_mcp_provider(Arc::new(ash_mcp_extension::McpConnectorOAuth::new(
            Arc::clone(&oauth_http),
        )));
    }
    let mcp_oauth = Arc::new(
        McpOAuthService::new(Arc::clone(&profile_secrets), mcp_oauth_providers)
            .with_transports(
                profile_runtime
                    .as_ref()
                    .map(|runtime| Arc::clone(&runtime.mcp_oauth_transports))
                    .unwrap_or_default(),
            )
            .with_http_provider(oauth_http, options.profile_root.join("mcp-oauth-locks")),
    );
    server = server.with_mcp_oauth_service(Arc::clone(&mcp_oauth));
    let mcp = compose_mcp_tools_with_connectors_and_runtime_intents_and_updates(
        &runtime_config,
        1,
        &mcp_runtime_intent_snapshot,
        connector_runtime.service.authority().clone(),
        ash_mcp_extension::McpAuthentication {
            secrets: Arc::clone(&connector_runtime.secrets),
            oauth: Arc::clone(&mcp_oauth),
            account_servers: Vec::new(),
        },
        Arc::clone(&connector_runtime.mcp),
        mcp_updates.clone(),
    )
    .map_err(|error| OpenAppServerError(error.to_string()))?;
    let chat_providers = mcp
        .as_ref()
        .map(|mcp| mcp.chat_providers.clone())
        .unwrap_or_default();
    let mcp_status = mcp
        .as_ref()
        .map(|mcp| mcp.status.clone())
        .unwrap_or_else(|| McpRuntimeStatusSnapshot::empty(1));
    let mcp = mcp
        .map(ToolSource::from_mcp)
        .transpose()
        .map_err(open_error)?;
    mcp_runtime.publish_catalog(mcp_status, chat_providers);
    server = if let Some(watcher) = connector_watcher {
        server.with_profile_connector_service(connector_runtime.service, watcher)
    } else {
        server.with_connector_service(connector_runtime.service)
    };
    if let Some(authority) = connector_runtime.plugin_authority {
        server = server.with_plugin_authority(authority);
    }
    if let Some(oauth) = connector_runtime.oauth {
        server = server.with_connector_oauth_service(oauth);
    }
    if let Some(oauth) = connector_runtime.device_oauth {
        server = server.with_connector_device_oauth_service(oauth);
    }
    {
        let mut launcher = ash_external_ext::ProductNodeLauncher::default();
        if let Some(node) = &managed_node {
            let bootstrap = InstallContext::current()
                .bundled_resource("extension-host/node.mjs")
                .ok_or_else(|| {
                    OpenAppServerError("missing Node extension host bootstrap".into())
                })?;
            let mut environment: BTreeMap<std::ffi::OsString, std::ffi::OsString> =
                exec_server::terminal::safe_process_environment()
                    .into_iter()
                    .map(|(key, value)| (key.into(), value.into()))
                    .collect();
            if node.source() == ash_lsp_server_provider::ManagedNodeRuntimeSource::ElectronRunAsNode
            {
                environment.insert("ELECTRON_RUN_AS_NODE".into(), "1".into());
            }
            launcher = ash_external_ext::ProductNodeLauncher::with_runtime_digest(
                node.executable().to_path_buf(),
                bootstrap,
                environment,
                node.electron_digest(),
            )
            .map_err(|error| OpenAppServerError(error.to_string()))?;
        }
        server = server
            .with_built_in_editor_extensions()
            .with_extension_host_runtime(
                Arc::new(launcher),
                ash_external_ext::ExtensionHostLimits::default(),
                ash_external_ext::RestartPolicy::default(),
            )
            .map_err(OpenAppServerError)?;
    }
    server = server
        .with_execution_environments(options.execution_environments)
        .map_err(OpenAppServerError)?;
    drop(extension_host);
    let directory_services = StartupTrace::span("directory-workspace-services");
    let environment = StartupTrace::span("directory-workspace-environment");
    // Install the background provider before the local host shares the environment runtime.
    // Later tool-service composition retains it in the executor's immutable dependencies.
    server = server.with_approval_environment_store(stores.approval_environment.clone());
    server = server
        .with_environment_config(&runtime_config)
        .with_local_environment_host(
            mcp,
            match options.directory_authority {
                DirectoryAuthority::WebSession => DirGrantPolicy::WebSession(Arc::clone(&config)),
                DirectoryAuthority::UserConfig => DirGrantPolicy::UserConfig(Arc::clone(&config)),
            },
        )
        .map_err(|error| OpenAppServerError(error.to_string()))?;
    if let Some(hooks) = server.local_hook_runtime() {
        mcp_updates.bind_hooks(hooks);
    }
    drop(environment);
    let workspace_grant = StartupTrace::span("directory-workspace-grant");
    let local_dir_root = options.dir_root.clone();
    let workflow_store = stores.workflows.clone();
    if let Some(dir_root) = options.dir_root {
        server
            .initialize_local_dir_root(dir_root, options.initial_dir_grant_policy)
            .map_err(|error| OpenAppServerError(error.to_string()))?;
    }
    drop(workspace_grant);
    let integrations = StartupTrace::span("directory-workspace-integrations");
    if let Some(dir_root) = local_dir_root {
        let turn_changes = stores
            .turn_changes
            .get_or_try_init(async || ProfileTurnChanges::open(&database_path).await.map(Arc::new))
            .await
            .map_err(open_error)?
            .clone();
        server = server
            .with_local_dir_services(
                &options.profile_root,
                &dir_root,
                &turn_changes,
                Arc::clone(&workflow_store),
                stores.issue_cache(&state_runtime).await,
            )
            .await
            .map_err(OpenAppServerError)?;
    }
    drop(integrations);
    server = server.with_workflow_store(workflow_store);
    drop(directory_services);
    let recovery = StartupTrace::span("directory-recovery");
    server.bind_session_extensions().await.map_err(open_error)?;
    server
        .resume_recovered_agent_coordinations()
        .await
        .map_err(open_error)?;
    server
        .resume_recovered_tool_continuations()
        .await
        .map_err(open_error)?;
    server
        .resume_recovered_extension_turns()
        .await
        .map_err(open_error)?;
    drop(recovery);
    let environment_tools = server
        .local_tool_runtime()
        .ok_or_else(|| OpenAppServerError("local Directory tools are unavailable".into()))?;
    let environment_runtime = server
        .environment_runtime_control()
        .ok_or_else(|| OpenAppServerError("local Directory runtime is unavailable".into()))?;
    let built_in_tools = built_in_tool_changes.map(|changes| BuiltInToolUpdates {
        accounts,
        policy: editor_extension_policy,
        changes,
        registry: server.agent_extension_registry(),
    });
    server = server.with_tool_config_watcher(ToolConfigWatcher::start(ToolConfigWatcherInputs {
        built_in_tools,
        config,
        network_policy,
        network,
        dir_config,
        environment_tools,
        environment_runtime,
        connector_runtime: Some(connector_sources),
        mcp_oauth,
        mcp_runtime,
        mcp_updates,
        mcp_changes,
        mcp_runtime_intent_changes,
    }));
    Ok(server.start_subscription_observer(subscription_connections))
}

fn default_dir_config(
    dir_root: &std::path::Path,
) -> Result<LocalDirConfigOptions, OpenAppServerError> {
    let dir = Dir::open_local(dir_root).map_err(open_error)?;
    Ok(LocalDirConfigOptions::new(
        dir.canonical_path().join(".ash/config.toml"),
        dir.id(),
    ))
}

fn network_access(config: &ash_config::NetworkConfig) -> NetworkAccess {
    match &config.allowed_hosts {
        Some(hosts) => NetworkAccess::Hosts(hosts.iter().cloned().collect::<BTreeSet<_>>()),
        None => NetworkAccess::Any,
    }
}

fn open_attachments(
    profile_root: &Path,
    network_policy: OutboundNetworkPolicy,
) -> Result<Arc<ash_attachments::Attachments>, OpenAppServerError> {
    let image_store = attachment_store::FileAttachmentStore::open(profile_root.join("attachments"))
        .map_err(|error| OpenAppServerError(error.to_string()))?;
    let remote_images = ash_attachments::SafeRemoteImageFetcher::with_policy(network_policy)
        .map_err(|error| OpenAppServerError(error.to_string()))?;
    Ok(Arc::new(
        ash_attachments::Attachments::new(Arc::new(image_store))
            .with_remote_fetcher(Arc::new(remote_images)),
    ))
}

pub(crate) struct ToolConfigWatcher {
    _worker: crate::server::subscription_worker::SubscriptionWorker,
}

struct BuiltInToolUpdates {
    accounts: Accounts,
    policy: Arc<ash_core_plugins::EditorExtensionPolicy>,
    changes: std::sync::mpsc::Receiver<u64>,
    registry: Arc<ash_extension_api::ExtensionRegistry>,
}

struct ToolConfigWatcherInputs {
    built_in_tools: Option<BuiltInToolUpdates>,
    config: Arc<ConfigStore>,
    network: ash_http_client::OutboundNetworkSnapshot,
    network_policy: OutboundNetworkPolicy,
    dir_config: Option<Arc<DirConfigTracker>>,
    environment_tools: Arc<EnvironmentToolRuntime>,
    environment_runtime: crate::server::EnvironmentRuntimeControl,
    connector_runtime: Option<Arc<Mutex<LocalConnectorRuntime>>>,
    mcp_oauth: Arc<McpOAuthService>,
    mcp_runtime: Arc<ash_mcp_extension::McpRuntimeControl>,
    mcp_updates: McpCatalogUpdates,
    mcp_changes: McpCatalogUpdateSubscription,
    mcp_runtime_intent_changes: std::sync::mpsc::Receiver<()>,
}

impl ToolConfigWatcher {
    fn start(inputs: ToolConfigWatcherInputs) -> Self {
        let ToolConfigWatcherInputs {
            built_in_tools,
            config,
            network_policy,
            network,
            dir_config,
            environment_tools,
            environment_runtime,
            connector_runtime,
            mcp_oauth,
            mcp_runtime,
            mcp_updates,
            mcp_changes,
            mcp_runtime_intent_changes,
        } = inputs;
        let (changes, unsubscribe) = config.subscribe_changes_cancellable();
        let mut semantic_binding = None;
        let connectors = connector_runtime.as_ref().map(|runtime| {
            runtime
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
        });
        let connector_changes = connectors
            .as_ref()
            .map(|runtime| runtime.service.authority().subscribe());
        let plugin_authority = connectors
            .as_ref()
            .and_then(|runtime| runtime.plugin_authority.as_ref())
            .cloned();
        let plugin_changes = plugin_authority
            .as_ref()
            .map(PluginActivationAuthority::subscribe);
        let extension_packages_changes = connectors
            .as_ref()
            .and_then(|runtime| runtime.plugins_manager.as_ref())
            .and_then(|manager| manager.subscribe().ok());
        let mut plugin_activation_generation = plugin_authority
            .as_ref()
            .map(|authority| authority.snapshot().activation().generation());
        let apps = connectors
            .as_ref()
            .map(|runtime| runtime.apps.clone())
            .unwrap_or_default();
        drop(connectors);
        let worker = crate::server::subscription_worker::SubscriptionWorker::start(
            "ash-tool-config",
            unsubscribe,
            move || {
                let mut catalog_generation = 1_u64;
                // Initial composition and watcher startup are separate moments. Apply the
                // current snapshots once after subscribing; an observed version is not proof
                // that initial composition installed that version.
                let mut dir_revision = None;
                let mut config_dirty = true;
                let mut environment_config_dirty = true;
                let mut catalog_dirty = true;
                let accounts = built_in_tools.as_ref().map(|updates| &updates.accounts);
                let mut account_revisions = Vec::new();
                let mut enabled_apps = built_in_tools
                    .as_ref()
                    .map(|updates| apps.enabled(&updates.policy))
                    .unwrap_or_default();
                let mut plugin_dirty = plugin_changes.is_some() || apps.remotes().next().is_some();
                let mut extension_packages_dirty = extension_packages_changes.is_some();
                // Config commits and shutdown wake the receiver immediately. Other
                // providers expose only snapshots or independent change queues.
                let mut last_change = std::time::Instant::now();
                loop {
                    let interval = if last_change.elapsed() < Duration::from_secs(3) {
                        Duration::from_millis(100)
                    } else {
                        Duration::from_secs(1)
                    };
                    let config_changed = match changes.recv_timeout(interval) {
                        Ok(_) => {
                            while changes.try_recv().is_ok() {}
                            true
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => false,
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    };
                    if let Some(accounts) = accounts
                        && !accounts.is_current(&account_revisions)
                    {
                        account_revisions = accounts.revisions();
                        catalog_dirty = true;
                    }
                    if let Some(updates) = &built_in_tools
                        && updates.changes.try_recv().is_ok()
                    {
                        while updates.changes.try_recv().is_ok() {}
                        extension_packages_dirty |= extension_packages_changes.is_some();
                        let enabled = apps.enabled(&updates.policy);
                        if enabled != enabled_apps {
                            plugin_dirty |= apps.remotes().next().is_some();
                            catalog_dirty |= !account_revisions.is_empty();
                            enabled_apps = enabled;
                        }
                        let refreshed = crate::extension_tools::compose_extension_tools(
                            &updates.registry,
                            Some(&updates.policy),
                        )
                        .map_err(|error| error.to_string())
                        .and_then(|source| {
                            environment_tools
                                .replace_extension(source)
                                .map_err(|error| error.to_string())
                        });
                        if let Err(error) = refreshed {
                            environment_tools.record_reconcile_failure(error);
                        }
                    }
                    config_dirty |= config_changed;
                    environment_config_dirty |= config_changed;
                    catalog_dirty |= config_changed;
                    let snapshot = config.committed_snapshot();
                    let (dir_document, environment_config_ready) =
                        if let Some(dir_config) = &dir_config {
                            match dir_config.read_authorized(&snapshot) {
                                Ok(document) => {
                                    let revision = document.as_ref().map(|(_, revision)| *revision);
                                    if dir_revision != revision {
                                        dir_revision = revision;
                                        environment_config_dirty = true;
                                    }
                                    (document, true)
                                }
                                Err(error) => {
                                    environment_tools.record_reconcile_failure(error.to_string());
                                    (None, false)
                                }
                            }
                        } else {
                            (None, true)
                        };
                    // Only environment configuration depends on this directory document.
                    // A rejected edit must not prevent committed profile or package updates.
                    if let Some(connector_changes) = &connector_changes {
                        while connector_changes.try_recv().is_ok() {
                            catalog_dirty = true;
                        }
                    }
                    while mcp_changes.try_recv().is_ok() {
                        catalog_dirty = true;
                    }
                    while mcp_runtime_intent_changes.try_recv().is_ok() {
                        catalog_dirty = true;
                    }
                    if let Some(plugin_changes) = &plugin_changes {
                        while let Ok(change) = plugin_changes.try_recv() {
                            if plugin_activation_generation != Some(change.activation_generation) {
                                plugin_activation_generation = Some(change.activation_generation);
                                plugin_dirty = true;
                            }
                        }
                    }
                    if let Some(extension_packages_changes) = &extension_packages_changes {
                        while extension_packages_changes.try_recv().is_ok() {
                            extension_packages_dirty = true;
                        }
                    }
                    if !config_dirty
                        && !(environment_config_dirty && environment_config_ready)
                        && !catalog_dirty
                        && !plugin_dirty
                        && !extension_packages_dirty
                    {
                        continue;
                    }
                    last_change = std::time::Instant::now();
                    if config_dirty {
                        let mut applied = true;
                        network_policy.update(network_access(&snapshot.values.network));
                        network.set_http_compatibility_mode(
                            crate::server::http_transport_mode(snapshot.values.network.http_mode),
                            snapshot.revision.get(),
                        );
                        if let Err(error) =
                            environment_runtime.reconcile_user_directory_grants(&snapshot.values)
                        {
                            environment_tools.record_reconcile_failure(error.to_string());
                            applied = false;
                        }
                        if let Err(error) =
                            environment_runtime.reconcile_hooks(&snapshot.values.hooks)
                        {
                            environment_tools.record_reconcile_failure(error.to_string());
                            applied = false;
                        }
                        let next_semantic_binding = (
                            snapshot.values.codebase.clone(),
                            snapshot.values.providers.clone(),
                        );
                        if semantic_binding.as_ref() != Some(&next_semantic_binding) {
                            if let Err(error) = environment_runtime.reconcile_codebase_runtime() {
                                environment_tools.record_reconcile_failure(error.to_string());
                                applied = false;
                            } else {
                                semantic_binding = Some(next_semantic_binding);
                            }
                        }
                        config_dirty = !applied;
                    }
                    if environment_config_dirty && environment_config_ready {
                        // Resolve the document already validated during this iteration; rereading
                        // it here would let an intervening edit change the observed revision.
                        let input = dir_config.as_ref().zip(dir_document.as_ref()).map(
                            |(dir, (document, revision))| {
                                DirConfigInput::new(dir.scope(), *revision, document)
                            },
                        );
                        match resolve_scoped_config(&snapshot, input) {
                            Ok(resolved) => {
                                match environment_runtime
                                    .reconcile_environment_config(&resolved.values)
                                {
                                    Ok(()) => environment_config_dirty = false,
                                    Err(error) => {
                                        environment_tools
                                            .record_reconcile_failure(error.to_string());
                                    }
                                }
                            }
                            Err(error) => {
                                environment_tools.record_reconcile_failure(error.to_string());
                            }
                        }
                    }
                    if (plugin_dirty || extension_packages_dirty)
                        && let Some(connectors) = &connector_runtime
                    {
                        // Serialize source reads and catalog commits across Directory watchers.
                        let result = connectors
                            .lock()
                            .map_err(open_error)
                            .and_then(|mut connectors| connectors.reconcile_sources());
                        match result {
                            Ok(()) => {
                                plugin_dirty = false;
                                extension_packages_dirty = false;
                                catalog_dirty = true;
                            }
                            Err(error) => {
                                environment_tools.record_reconcile_failure(error.to_string())
                            }
                        }
                    }
                    if !catalog_dirty {
                        continue;
                    }
                    catalog_generation = match catalog_generation.checked_add(1) {
                        Some(generation) => generation,
                        None => {
                            environment_tools
                                .record_reconcile_failure("MCP catalog generation overflow");
                            continue;
                        }
                    };
                    let mut composed_plugin_generation = None;
                    let composition = match &connector_runtime {
                        Some(connectors) => {
                            let (authority, secrets, provider, plugin_generation) = match connectors
                                .lock()
                            {
                                Ok(connectors) => (
                                    connectors.service.authority().clone(),
                                    Arc::clone(&connectors.secrets),
                                    Arc::clone(&connectors.mcp),
                                    connectors.plugin_activation_generation,
                                ),
                                Err(error) => {
                                    environment_tools.record_reconcile_failure(error.to_string());
                                    continue;
                                }
                            };
                            composed_plugin_generation = plugin_generation;
                            let runtime_intents = mcp_runtime.intents();
                            compose_mcp_tools_with_connectors_and_runtime_intents_and_updates(
                                &snapshot.values,
                                catalog_generation,
                                &runtime_intents,
                                authority,
                                ash_mcp_extension::McpAuthentication {
                                    secrets,
                                    oauth: Arc::clone(&mcp_oauth),
                                    account_servers: accounts
                                        .map(|accounts| accounts.servers(&account_revisions))
                                        .unwrap_or_default(),
                                },
                                provider,
                                mcp_updates.clone(),
                            )
                        }
                        None => {
                            let runtime_intents = mcp_runtime.intents();
                            compose_mcp_tools_at_generation_with_runtime_intents_and_updates(
                                &snapshot.values,
                                catalog_generation,
                                &runtime_intents,
                                mcp_updates.clone(),
                            )
                        }
                    };
                    // Account and plugin changes can overtake blocking MCP discovery.
                    // Invocation fences cover changes after these checks.
                    if accounts.is_some_and(|accounts| !accounts.is_current(&account_revisions)) {
                        continue;
                    }
                    if plugin_authority
                        .as_ref()
                        .zip(composed_plugin_generation)
                        .is_some_and(|(authority, generation)| {
                            authority.snapshot().activation().generation() != generation
                        })
                    {
                        plugin_dirty = true;
                        continue;
                    }
                    let (mcp, mcp_status, chat_providers) = match composition {
                        Ok(Some(mcp)) => {
                            let status = mcp.status.clone();
                            let chat = mcp.chat_providers.clone();
                            match ToolSource::from_mcp(mcp) {
                                Ok(port) => (Some(port), status, chat),
                                Err(error) => {
                                    environment_tools.record_reconcile_failure(error.to_string());
                                    continue;
                                }
                            }
                        }
                        Ok(None) => (
                            None,
                            McpRuntimeStatusSnapshot::empty(catalog_generation),
                            Default::default(),
                        ),
                        Err(error) => {
                            environment_tools.record_reconcile_failure(error.to_string());
                            continue;
                        }
                    };
                    if let Err(error) = environment_tools.reconcile_user_config(
                        mcp,
                        &snapshot.values.tool_search,
                        &snapshot.values.providers,
                    ) {
                        log::error!("requested tool-search configuration is unavailable: {error}");
                        environment_tools.record_reconcile_failure(error.to_string());
                        continue;
                    }
                    mcp_runtime.publish_catalog(mcp_status, chat_providers);
                    catalog_dirty = false;
                }
            },
        );
        Self { _worker: worker }
    }
}

struct LocalSkillConfigProvider {
    config: Arc<ConfigStore>,
}

impl SkillConfigSnapshotProvider for LocalSkillConfigProvider {
    fn snapshot(&self) -> Result<ash_config::SkillsConfig, String> {
        self.config
            .read_snapshot()
            .map(|snapshot| snapshot.values.skills)
            .map_err(|error| error.0)
    }

    fn config_changes(
        &self,
    ) -> Option<tokio::sync::watch::Receiver<ash_config::ResolvedConfigSnapshot>> {
        Some(self.config.subscribe_committed())
    }
}

fn resolve_built_in_skill_root(selection: BuiltInSkillRoot) -> BuiltInSkillSource {
    match selection {
        BuiltInSkillRoot::Explicit(root) => BuiltInSkillSource::Root(root),
        BuiltInSkillRoot::Unavailable => BuiltInSkillSource::Omitted,
        BuiltInSkillRoot::AutoDetect => InstallContext::current()
            .bundled_resource_directory("skills")
            .or_else(development_built_in_skill_root)
            .map(BuiltInSkillSource::Root)
            .unwrap_or(BuiltInSkillSource::Missing),
    }
}

fn resolve_extension_sources(
    profile_root: &std::path::Path,
    installation: InstallMethod,
    bundled_extensions: Option<PathBuf>,
    prepared_extensions: PathBuf,
) -> (Vec<ExtensionRoot>, Option<PathBuf>) {
    let mut roots = Vec::new();
    let prepared = match installation {
        InstallMethod::Package => {
            if let Some(root) = bundled_extensions {
                roots.push(ExtensionRoot::built_in(root));
            }
            None
        }
        // Development runtimes also bundle resources, but those immutable copies do not
        // follow Vite's package publication. Binding both would let stale built-ins win.
        InstallMethod::Development | InstallMethod::Other => Some(prepared_extensions),
    };
    roots.push(ExtensionRoot::user(profile_root.join("extensions")));
    (roots, prepared)
}

fn development_built_in_skill_root() -> Option<PathBuf> {
    let candidate = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../skills/assets");
    candidate.is_dir().then_some(candidate)
}

/// Resolves an immutable model runtime from one persisted configuration snapshot.
///
/// Implementations must not retain a mutable view of `config`: one resolved model belongs to one
/// invocation, so configuration changes can affect later invocations without changing one already
/// in progress.
trait ModelSnapshotResolver: Send + Sync {
    fn resolve(
        &self,
        config: &ResolvedConfig,
        info: Option<&ash_protocol::Model>,
    ) -> Arc<dyn ModelInvoker>;
}

struct ModelProviderSnapshotResolver {
    model_provider: Arc<dyn ModelProvider>,
}

impl ModelSnapshotResolver for ModelProviderSnapshotResolver {
    fn resolve(
        &self,
        config: &ResolvedConfig,
        info: Option<&ash_protocol::Model>,
    ) -> Arc<dyn ModelInvoker> {
        let Some(model_ref) = config.model.as_ref() else {
            return Arc::new(UnavailableModel::from_error(
                ash_model_provider::ModelProviderError::ConfigurationMissing,
            ));
        };
        let provider = config.selected_provider().cloned();
        let Some(provider) = provider else {
            return Arc::new(UnavailableModel::from_error(
                ash_model_provider::ModelProviderError::ConfigurationMissing,
            ));
        };
        self.model_provider
            .runtime({
                let request = ModelRuntimeRequest::new(model_ref.clone(), provider);
                match info {
                    Some(info) => request.with_info(info.clone()),
                    None => request,
                }
            })
            .unwrap_or_else(|error| Arc::new(UnavailableModel::from_error(error)))
    }
}

struct ConfigBackedModelService {
    config: Arc<ConfigStore>,
    dir_config: Option<Arc<DirConfigTracker>>,
    provider_configs: ProviderConfigRegistry,
    models_manager: ModelsManager,
    catalog_provider: Arc<ModelProviderRuntime>,
    catalog_runtime: &'static tokio::runtime::Runtime,
    resolver: Arc<dyn ModelSnapshotResolver>,
}

impl ModelService for ConfigBackedModelService {
    fn output_transport(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<ash_protocol::ModelOutputTransport, CoreError> {
        self.snapshot(selection)?
            .expect("configuration-backed model snapshot")
            .output_transport(ModelSelection::ConfiguredDefault)
    }

    fn snapshot(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
        self.snapshot_for_turn(selection, None)
    }

    fn snapshot_for_turn(
        &self,
        selection: ModelSelection<'_>,
        directory: Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
        let mut config = self.resolved_config_for_turn(directory)?;
        if let ModelSelection::Session(model) = selection {
            config.select_model(model.clone());
        }
        let contexts = self.context_catalog(&config)?;
        let source = Arc::new(FrozenModelSource {
            config,
            contexts,
            resolver: self.resolver.clone(),
        });
        Ok(Some(source.resolve(selection)?))
    }

    fn billing_scope(&self, selection: ModelSelection<'_>) -> Result<ModelBillingScope, CoreError> {
        let (config, _) = self.execution_config(selection)?;
        Ok(billing_scope_for_config(&config))
    }

    fn context_budget(&self, selection: ModelSelection<'_>) -> Result<ContextBudget, CoreError> {
        let (config, catalog) = self.execution_config(selection)?;
        catalog.budget(&config)
    }

    fn image_input_policy(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<PromptImageDetailLimits, CoreError> {
        let (config, catalog) = self.execution_config(selection)?;
        Ok(self
            .resolver
            .resolve(&config, Some(&catalog.info(&config)?))
            .image_input_policy())
    }

    fn reasoning_config(
        &self,
        selection: ModelSelection<'_>,
        requested: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<Option<ash_protocol::ReasoningConfig>, CoreError> {
        let (config, catalog) = self.execution_config(selection)?;
        if config.model.is_none() {
            return Ok(None);
        }
        let info = catalog.info(&config)?;
        Ok(invocation_reasoning_config(&config, &info, requested))
    }

    fn input_token_measurement_capability(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<ContextTokenMeasurementCapability, CoreError> {
        let (config, catalog) = self.execution_config(selection)?;
        ProviderModelService::new(
            self.resolver
                .resolve(&config, Some(&catalog.info(&config)?)),
        )
        .input_token_measurement_capability(ModelSelection::ConfiguredDefault)
    }

    fn measure_input(
        &self,
        selection: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ContextTokenMeasurementOutcome, CoreError> {
        let (config, catalog) = self.execution_config(selection)?;
        ProviderModelService::new(
            self.resolver
                .resolve(&config, Some(&catalog.info(&config)?)),
        )
        .measure_input(ModelSelection::ConfiguredDefault, request, cancellation)
    }
    fn measure_input_async<'a>(
        &'a self,
        selection: ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::MeasurementFuture<'a> {
        Box::pin(async move {
            let (config, catalog) = self.execution_config(selection)?;
            ProviderModelService::new(
                self.resolver
                    .resolve(&config, Some(&catalog.info(&config)?)),
            )
            .measure_input_async(ModelSelection::ConfiguredDefault, request, cancellation)
            .await
        })
    }

    fn supports_async(&self) -> bool {
        true
    }
    fn execute_async<'a>(
        &'a self,
        selection: ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn CoreModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let (config, catalog) =
                core_api::run_sync_callback(|| self.execution_config(selection))?;
            let request =
                model_context::request_with_output_limit(request, catalog.budget(&config)?);
            let provider = ProviderModelService::new(
                self.resolver
                    .resolve(&config, Some(&catalog.info(&config)?)),
            );
            match sink {
                Some(sink) => {
                    provider
                        .execute_async(
                            ModelSelection::ConfiguredDefault,
                            &request,
                            cancellation,
                            Some(sink),
                        )
                        .await
                }
                None => {
                    provider
                        .execute_async(
                            ModelSelection::ConfiguredDefault,
                            &request,
                            cancellation,
                            None,
                        )
                        .await
                }
            }
        })
    }
    fn invoke(
        &self,
        selection: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ModelResponse, CoreError> {
        ash_async_utils::block_on(self.execute_async(selection, request, cancellation, None))
    }

    fn stream(
        &self,
        selection: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn CoreModelStreamSink,
    ) -> Result<ash_protocol::ModelResponse, CoreError> {
        ash_async_utils::block_on(self.execute_async(selection, request, cancellation, Some(sink)))
    }
}

impl ModelCatalog for ConfigBackedModelService {
    fn set_preferences(
        &self,
        command: crate::model_catalog::ModelPreferencesCommand,
    ) -> Result<ash_config::ConfigCommandResult, crate::model_catalog::ModelPreferencesError> {
        use crate::model_catalog::ModelPreferencesError;
        let config = self
            .resolved_config()
            .map_err(ModelPreferencesError::Catalog)?;
        let contexts = self
            .context_catalog(&config)
            .map_err(ModelPreferencesError::Catalog)?;
        let model = contexts
            .subscription_route(&config, &command.model)
            .unwrap_or(command.model);
        let entry = contexts
            .entry(&model)
            .map_err(ModelPreferencesError::Catalog)?;
        let mut provider = config
            .providers
            .get(&model.provider)
            .cloned()
            .unwrap_or_else(|| ModelProviderConfig::new(model.provider.clone()));
        if let ash_protocol::Patch::Value(selected) = &command.update.acceleration {
            let info = entry
                .model_info(&provider)
                .map_err(ModelPreferencesError::InvalidPreferences)?;
            let options = self
                .catalog_provider
                .acceleration_options(&provider, &info)
                .map_err(|error| {
                    ModelPreferencesError::Catalog(CoreError::Model(error.to_string()))
                })?;
            if !options.iter().any(|option| &option.id == selected) {
                return Err(ModelPreferencesError::InvalidPreferences(
                    model_provider_info::ProviderConfigError::InvalidProvider {
                        provider: provider.provider.clone(),
                        message: "acceleration option is unavailable for this model connection"
                            .into(),
                    },
                ));
            }
        }
        entry
            .apply_preferences(&mut provider, &command.update)
            .map_err(ModelPreferencesError::InvalidPreferences)?;
        self.config
            .apply(ash_config::ConfigCommandRequest {
                command_id: command.command_id,
                expected_revision: command.expected_revision,
                command: ash_config::UserConfigCommand::SaveConnection {
                    connection: provider.connection.clone(),
                    config: provider,
                },
            })
            .map_err(ModelPreferencesError::Configuration)
    }

    fn refresh_with_cancellation(
        &self,
        id: &ash_protocol::ModelConnectionId,
        cancellation: &CancellationToken,
    ) -> Result<
        Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>,
        crate::model_catalog::ModelCatalogRefreshError,
    > {
        use crate::model_catalog::ModelCatalogRefreshError;
        let mut config = self
            .resolved_config()
            .map_err(|_| ModelCatalogRefreshError::InvalidConfiguration)?;
        let connection = config
            .connections
            .get(id)
            .cloned()
            .or_else(|| {
                // Login can be ready before the user selects a subscription connection.
                matches!(
                    id.as_str(),
                    "chatgpt-subscription"
                        | "chatgpt-plan"
                        | "kimi-subscription"
                        | "kimi-desktop"
                        | "kimi-cli"
                        | "xai-subscription"
                        | "bigmodel-coding-plan"
                        | "zai-coding-plan"
                        | "bigmodel-start-plan"
                        | "zai-start-plan"
                )
                .then(|| model_provider_info::ModelProviderConfig::for_connection(id.clone()))
            })
            .ok_or(ModelCatalogRefreshError::InvalidConfiguration)?;
        config
            .providers
            .insert(connection.provider.clone(), connection.clone());
        let registry = self
            .provider_configs
            .with_configs([&connection])
            .map_err(|_| ModelCatalogRefreshError::InvalidConfiguration)?;
        let manager = self.models_manager.with_registry(registry.clone());
        let binding = self
            .catalog_provider
            .catalog_binding(&connection)
            .map_err(|error| match error {
                ash_model_provider::ModelProviderError::Credential(_) => {
                    ModelCatalogRefreshError::Authentication
                }
                _ => ModelCatalogRefreshError::InvalidConfiguration,
            })?
            .ok_or(ModelCatalogRefreshError::Unsupported)?;
        self.catalog_runtime
            .block_on(
                manager
                    .refresh(binding.scope().clone(), binding.source())
                    .with_cancellation(cancellation.clone()),
            )
            .map_err(|_| ModelCatalogRefreshError::Cancelled)?
            .map_err(ModelCatalogRefreshError::from)?;
        manager
            .list_discovered(&[binding.scope().clone()], &CatalogQuery::all())
            .map_err(ModelCatalogRefreshError::from)?
            .into_iter()
            .filter(|entry| entry.availability() == ash_protocol::ModelAvailability::Available)
            .map(|entry| {
                let mut result =
                    runtime_catalog_entry(&entry, &config, &registry, &self.catalog_provider)
                        .map_err(|_| ModelCatalogRefreshError::InvalidConfiguration)?;
                result.discovered = Some(true);
                Ok(result)
            })
            .collect()
    }
    fn list(
        &self,
    ) -> Result<Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>, CoreError> {
        Ok(self.catalog_snapshot()?.models)
    }

    fn lightweight_candidates(
        &self,
        provider: &ash_protocol::ProviderId,
    ) -> Result<Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>, CoreError> {
        let config = self.resolved_config()?;
        let contexts = self.context_catalog(&config)?;
        let Some(definition) = contexts.registry().get(provider) else {
            return Ok(Vec::new());
        };
        Ok(definition
            .defaults
            .lightweight_models
            .iter()
            .filter_map(|id| {
                let model = ash_protocol::ModelRef::new(provider.clone(), id.clone());
                let entry = contexts.execution_entry(&model).ok()?;
                self.routed_catalog_entry(&entry, &config, &contexts).ok()
            })
            .collect())
    }

    fn external_scope(
        &self,
        id: &ash_protocol::ModelConnectionId,
    ) -> Result<Option<String>, crate::model_catalog::ModelCatalogRefreshError> {
        let config = self
            .resolved_config()
            .map_err(|_| crate::model_catalog::ModelCatalogRefreshError::InvalidConfiguration)?;
        let connection = config
            .connections
            .get(id)
            .cloned()
            .unwrap_or_else(|| ModelProviderConfig::for_connection(id.clone()));
        match self.catalog_provider.catalog_binding(&connection) {
            Ok(binding) => {
                Ok(binding.map(|binding| binding.scope().source_scope().as_str().to_owned()))
            }
            Err(ash_model_provider::ModelProviderError::Credential(_)) => Ok(None),
            Err(_) => Err(crate::model_catalog::ModelCatalogRefreshError::InvalidConfiguration),
        }
    }

    fn catalog_snapshot(
        &self,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelListResult, CoreError> {
        let mut config = self.resolved_config()?;
        // External credentials do not create login accounts. Include their implicit connection
        // so the same capture supplies both cached rows and the identity that authorized them.
        for connection in ["kimi-desktop", "kimi-cli"] {
            let id =
                ash_protocol::ModelConnectionId::new(connection).expect("external connection ID");
            config
                .providers
                .entry(ash_protocol::ProviderId::new(connection).expect("external provider ID"))
                .or_insert_with(|| ModelProviderConfig::for_connection(id));
        }
        let product_manager = self
            .models_manager
            .with_registry(ProviderConfigRegistry::builtin());
        let contexts = self.context_catalog(&config)?;
        let registry = contexts.registry();
        // Product identities and order stay fixed. Unconfigured rows still use the product's
        // effective defaults; connection definitions only affect their configured provider.
        let mut models: Vec<_> = model_provider_info::STATIC_MODEL_CATALOG
            .iter()
            .map(|spec| {
                let model = spec.model_ref();
                let entry = if config.providers.contains_key(&model.provider) {
                    contexts.entry(&model)?
                } else {
                    product_manager
                        .resolve_static(&model, &ModelRequirements::agent())
                        .map_err(|error| CoreError::Model(error.to_string()))?
                        .entry()
                        .clone()
                };
                self.routed_catalog_entry(&entry, &config, &contexts)
            })
            .collect::<Result<_, CoreError>>()?;
        let mut custom: Vec<_> = config
            .providers
            .values()
            .filter(|provider| provider.custom.is_some())
            .collect();
        custom.sort_by_key(|provider| {
            std::cmp::Reverse(provider.custom.as_ref().expect("custom provider").order)
        });
        for provider in custom {
            let mut discovered = std::collections::BTreeSet::new();
            // Listing and execution consume the same captured account metadata.
            for entry in contexts.discovered(&provider.provider) {
                discovered.insert(entry.model().model.clone());
                if !provider.model_context.contains_key(&entry.model().model) {
                    let mut result =
                        runtime_catalog_entry(entry, &config, registry, &self.catalog_provider)?;
                    result.discovered = Some(true);
                    models.push(result);
                }
            }
            // Explicit per-model context declarations also enroll custom model IDs in the product
            // catalog. They do not imply remote availability; the model probe verifies invocation.
            for id in provider.model_context.keys() {
                let model = ash_protocol::ModelRef::new(provider.provider.clone(), id.clone());
                let mut entry = runtime_catalog_entry(
                    &contexts.entry(&model)?,
                    &config,
                    registry,
                    &self.catalog_provider,
                )?;
                entry.discovered = Some(discovered.contains(id));
                models.push(entry);
            }
        }
        let mut scopes = Vec::new();
        for connection in ["kimi-desktop", "kimi-cli"] {
            let provider = ash_protocol::ProviderId::new(connection).expect("external provider ID");
            for entry in contexts.discovered(&provider) {
                if models.iter().any(|model| &model.model == entry.model()) {
                    continue;
                }
                let mut model = self.routed_catalog_entry(entry, &config, &contexts)?;
                model.discovered = Some(true);
                models.push(model);
            }
            scopes.push(
                ash_app_server_protocol::protocol::model::ModelCatalogScope {
                    connection: connection.into(),
                    identity: contexts.scope(connection),
                },
            );
        }
        Ok(catalog_result(&contexts, models, scopes))
    }

    fn picker_snapshot(
        &self,
        read: ash_app_server_protocol::protocol::model::ModelPickerRead,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelListResult, CoreError> {
        self.picker_catalog(read)
    }

    fn current_access(&self, model: &ash_protocol::ModelRef) -> Result<ModelAccess, CoreError> {
        let (config, _) = self.execution_config(ModelSelection::Session(model))?;
        let routed = config.model.as_ref().expect("explicit model selection");
        let provider = config.providers.get(&routed.provider).ok_or_else(|| {
            CoreError::Model(format!("provider '{}' is not configured", routed.provider))
        })?;
        self.catalog_provider
            .model_info(provider, routed)
            .map(|info| info.access)
            .map_err(|error| CoreError::Model(error.to_string()))
    }

    fn configured_default(&self) -> Result<Option<ash_protocol::ModelRef>, CoreError> {
        Ok(self.resolved_config()?.model)
    }

    fn configured_default_for_turn(
        &self,
        directory: Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<Option<ash_protocol::ModelRef>, CoreError> {
        Ok(self.resolved_config_for_turn(directory)?.model)
    }

    fn select_automatic_model(
        &self,
        input: &[ash_protocol::UserInput],
        continuation: Option<crate::model_catalog::AutomaticModelContinuation<'_>>,
    ) -> Result<Option<ash_protocol::ModelRef>, CoreError> {
        use ash_protocol::ModelInputModality;
        use ash_protocol::UserInput;

        let snapshot = self.config_snapshot()?;
        if snapshot.values.auto_model_candidates.is_empty() {
            return Ok(None);
        }
        let (mut config, preferred) = self.resolve_config_connections(&snapshot)?;
        let ready: BTreeSet<_> = preferred.keys().cloned().collect();
        config.providers.extend(preferred);
        let contexts = self.context_catalog(&config)?;
        let models = match &continuation {
            Some(current) => {
                let Some(index) = config
                    .auto_model_candidates
                    .iter()
                    .position(|model| model == current.model)
                else {
                    return Ok(None);
                };
                &config.auto_model_candidates[index..]
            }
            None => &config.auto_model_candidates[..],
        };
        let candidates = models.iter().filter_map(|model| {
            let route = contexts.subscription_route(&config, model);
            let routed = route.as_ref().unwrap_or(model);
            if !ready.contains(&routed.provider) {
                return None;
            }
            let provider = config.providers.get(&routed.provider)?;
            let entry = contexts.execution_entry(routed).ok()?;
            if let Some(effort) = continuation.as_ref().and_then(|current| current.effort)
                && !entry
                    .info()
                    .supported_reasoning_levels
                    .iter()
                    .any(|option| option.effort == effort)
            {
                return None;
            }
            let context = ModelContext::resolve(&entry, provider, contexts.registry()).ok()?;
            Some((model.clone(), entry, context.usable_input()?))
        });

        let mut text_bytes = 0usize;
        let mut modalities = Vec::new();
        for item in input {
            let (bytes, modality) = match item {
                UserInput::Text { text } => (text.len(), None),
                UserInput::Context { name, content, .. } => {
                    (name.len().saturating_add(content.len()), None)
                }
                UserInput::Image { .. }
                | UserInput::LocalImage { .. }
                | UserInput::ImageAttachment { .. } => (0, Some(ModelInputModality::Image)),
                UserInput::Audio { .. } | UserInput::AudioAttachment { .. } => {
                    (0, Some(ModelInputModality::Audio))
                }
                _ => (0, None),
            };
            text_bytes = text_bytes.saturating_add(bytes);
            if let Some(modality) = modality
                && !modalities.contains(&modality)
            {
                modalities.push(modality);
            }
        }
        // Reuse the previous request's context measure. Core still budgets the complete prompt.
        let input_tokens = ash_utils_string::approx_tokens_from_byte_count(text_bytes) as u64;
        let input_tokens = u32::try_from(
            input_tokens.saturating_add(
                continuation
                    .as_ref()
                    .map_or(0, |current| current.used_tokens),
            ),
        )
        .unwrap_or(u32::MAX);
        Ok(ash_models_manager::select_automatic_model(
            candidates,
            input_tokens,
            &modalities,
        ))
    }

    fn execution_availability(
        &self,
        model: Option<&ash_protocol::ModelRef>,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelAvailabilityResult, CoreError> {
        use ash_app_server_protocol::protocol::model::ModelAvailabilityResult;
        use ash_app_server_protocol::protocol::model::ModelExecutionAvailability;
        use ash_models_manager::ModelsManagerError;
        let (mut config, preferred) = self.resolve_config_connections(&self.config_snapshot()?)?;
        let ready: BTreeSet<_> = preferred.keys().cloned().collect();
        config.providers.extend(preferred);
        let contexts = self.context_catalog(&config)?;
        let availability = |model: &ash_protocol::ModelRef| {
            let route = contexts.subscription_route(&config, model);
            let model = route.as_ref().unwrap_or(model);
            let Some(provider) = config.providers.get(&model.provider) else {
                return ModelExecutionAvailability::ConnectionUnavailable;
            };
            let entry = match contexts.execution_entry(model) {
                Ok(entry) => entry,
                Err(ModelsManagerError::ModelRetired { .. }) => {
                    return ModelExecutionAvailability::Retired;
                }
                Err(ModelsManagerError::ModelUnavailable { .. }) => {
                    return ModelExecutionAvailability::ModelUnavailable;
                }
                // A discovery-backed catalog can be incomplete while loading or reconnecting.
                Err(ModelsManagerError::ModelNotListed { .. })
                    if contexts
                        .registry()
                        .get(&model.provider)
                        .is_some_and(|definition| {
                            definition.model_catalog_policy
                                == model_provider_info::ModelCatalogPolicy::ListedOnly
                        }) =>
                {
                    return ModelExecutionAvailability::ModelUnavailable;
                }
                Err(_) => return ModelExecutionAvailability::Unknown,
            };
            if !ready.contains(&model.provider) {
                return ModelExecutionAvailability::ConnectionUnavailable;
            }
            match model_context::ModelContext::resolve(&entry, provider, contexts.registry()) {
                Err(_) => ModelExecutionAvailability::Unknown,
                Ok(context) if context.usable_input().is_none() => {
                    ModelExecutionAvailability::ContextUnavailable
                }
                Ok(_) => ModelExecutionAvailability::Ready,
            }
        };
        Ok(ModelAvailabilityResult {
            selected: model.map_or(ModelExecutionAvailability::Unknown, availability),
            default_availability: config
                .model
                .as_ref()
                .map_or(ModelExecutionAvailability::Unknown, availability),
            configured_default: config.model,
        })
    }
}

impl ConfigBackedModelService {
    fn routed_catalog_entry(
        &self,
        entry: &ash_models_manager::ModelCatalogEntry,
        config: &ResolvedConfig,
        contexts: &ModelContextCatalog,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelCatalogEntry, CoreError> {
        let route = contexts.subscription_route(config, entry.model());
        let routed = route
            .as_ref()
            .map(|model| contexts.entry(model))
            .transpose()?;
        runtime_catalog_entry_for_model(
            entry.model(),
            routed.as_ref().unwrap_or(entry),
            config,
            contexts.registry(),
            &self.catalog_provider,
        )
    }

    fn execution_config(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<(ResolvedConfig, ModelContextCatalog), CoreError> {
        let mut config = self.config_for_selection(selection)?;
        let catalog = self.context_catalog(&config)?;
        catalog.route_selected_subscription(&mut config);
        Ok((config, catalog))
    }

    fn context_catalog(&self, config: &ResolvedConfig) -> Result<ModelContextCatalog, CoreError> {
        ModelContextCatalog::capture(
            config,
            &self.provider_configs,
            &self.models_manager,
            &self.catalog_provider,
        )
    }

    fn config_for_selection(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<ResolvedConfig, CoreError> {
        let mut config = self.resolved_config()?;
        if let ModelSelection::Session(model) = selection {
            config.select_model(model.clone());
        }
        Ok(config)
    }

    fn resolved_config(&self) -> Result<ResolvedConfig, CoreError> {
        self.resolve_config(&self.config_snapshot()?)
    }

    fn resolved_config_for_turn(
        &self,
        directory: Option<&ash_protocol::SessionExecutionTarget>,
    ) -> Result<ResolvedConfig, CoreError> {
        let (Some(ash_protocol::SessionExecutionTarget::Local { root }), Some(dir_config)) =
            (directory, self.dir_config.as_deref())
        else {
            return self.resolved_config();
        };
        let user = self.config_snapshot()?;
        let mut config = dir_config.resolve_checkout(&user, root).map_err(|error| {
            CoreError::Model(format!("failed to resolve checkout config: {}", error.0))
        })?;
        config.providers.extend(
            self.catalog_provider
                .preferred_connections(&config.connections)
                .map_err(|error| CoreError::Model(error.to_string()))?,
        );
        Ok(config)
    }

    fn config_snapshot(&self) -> Result<ResolvedConfigSnapshot, CoreError> {
        self.config
            .read_snapshot()
            .map_err(|error| CoreError::Model(format!("failed to read model config: {}", error.0)))
    }

    fn resolve_config(&self, user: &ResolvedConfigSnapshot) -> Result<ResolvedConfig, CoreError> {
        let (mut config, preferred) = self.resolve_config_connections(user)?;
        config.providers.extend(preferred);
        Ok(config)
    }

    fn resolve_config_connections(
        &self,
        user: &ResolvedConfigSnapshot,
    ) -> Result<
        (
            ResolvedConfig,
            BTreeMap<ash_protocol::ProviderId, ModelProviderConfig>,
        ),
        CoreError,
    > {
        let config = resolve_local_config(user, self.dir_config.as_deref()).map_err(|error| {
            CoreError::Model(format!("failed to resolve directory config: {}", error.0))
        })?;
        // Account readiness chooses the request path, but an unready connection still
        // owns saved preferences. Keep that configuration until a ready path replaces it.
        let preferred = self
            .catalog_provider
            .preferred_connections(&config.connections)
            .map_err(|error| CoreError::Model(error.to_string()))?;
        Ok((config, preferred))
    }
}

fn resolve_local_config(
    user: &ResolvedConfigSnapshot,
    dir_config: Option<&DirConfigTracker>,
) -> Result<ResolvedConfig, ash_config::ConfigError> {
    let Some(dir_config) = dir_config else {
        return Ok(user.values.clone());
    };
    let Some((document, revision)) = dir_config.read_authorized(user)? else {
        return Ok(user.values.clone());
    };
    resolve_scoped_config(
        user,
        Some(DirConfigInput::new(dir_config.scope(), revision, &document)),
    )
    .map(|resolved| resolved.values)
}

fn catalog_result(
    contexts: &ModelContextCatalog,
    models: Vec<ash_app_server_protocol::protocol::model::ModelCatalogEntry>,
    scopes: Vec<ash_app_server_protocol::protocol::model::ModelCatalogScope>,
) -> ash_app_server_protocol::protocol::model::ModelListResult {
    ash_app_server_protocol::protocol::model::ModelListResult {
        models,
        catalog_statuses: contexts
            .catalog_snapshots()
            .map(|(connection, snapshot)| {
                use ash_app_server_protocol::protocol::model::ModelCatalogIssue;
                use ash_app_server_protocol::protocol::model::ModelCatalogStatus;
                use ash_models_manager::CatalogWarningCode;
                ModelCatalogStatus {
                    provider: snapshot.scope().provider().to_string(),
                    connection: connection.to_owned(),
                    freshness: snapshot.freshness(),
                    issues: snapshot
                        .warnings()
                        .iter()
                        .map(|warning| match warning.code() {
                            CatalogWarningCode::RefreshFailed => ModelCatalogIssue::RefreshFailed,
                            CatalogWarningCode::DiscoveryUnsupported => {
                                ModelCatalogIssue::DiscoveryUnsupported
                            }
                            CatalogWarningCode::AuthenticationRequired => {
                                ModelCatalogIssue::AuthenticationRequired
                            }
                            CatalogWarningCode::StaleCatalog => ModelCatalogIssue::StaleCatalog,
                            CatalogWarningCode::UnknownCapability => {
                                ModelCatalogIssue::UnknownCapability
                            }
                            CatalogWarningCode::UnlistedModel => ModelCatalogIssue::UnlistedModel,
                        })
                        .collect(),
                }
            })
            .collect(),
        catalog_scopes: Some(scopes),
    }
}

fn runtime_catalog_entry(
    entry: &ash_models_manager::ModelCatalogEntry,
    config: &ResolvedConfig,
    registry: &ProviderConfigRegistry,
    runtime: &ModelProviderRuntime,
) -> Result<ash_app_server_protocol::protocol::model::ModelCatalogEntry, CoreError> {
    runtime_catalog_entry_for_model(entry.model(), entry, config, registry, runtime)
}

// A subscription route supplies the capabilities. Preferences follow the model the user picked.
fn runtime_catalog_entry_for_model(
    selected: &ash_protocol::ModelRef,
    entry: &ash_models_manager::ModelCatalogEntry,
    config: &ResolvedConfig,
    registry: &ProviderConfigRegistry,
    runtime: &ModelProviderRuntime,
) -> Result<ash_app_server_protocol::protocol::model::ModelCatalogEntry, CoreError> {
    let default_config = ModelProviderConfig::new(entry.model().provider.clone());
    let provider_config = config
        .providers
        .get(&entry.model().provider)
        .unwrap_or(&default_config);
    let context = ModelContext::resolve(entry, provider_config, registry)?;
    let mut result = ash_app_server_protocol::protocol::model::ModelCatalogEntry::from_info(
        selected.clone(),
        &context.info,
    );
    result.effective_reasoning_effort =
        model_reasoning_config(&context.info, config.reasoning_effort_for(selected), None)
            .map(|reasoning| reasoning.effort);
    result.source = Some(
        ash_app_server_protocol::protocol::model::ModelCatalogSource {
            provider_id: provider_config.provider.clone(),
            connection_id: provider_config.connection.clone(),
            metadata: entry.metadata_quality(),
        },
    );
    // Public API reference prices do not describe subscriptions, custom gateways or endpoint overrides.
    if provider_config.custom.is_none()
        && provider_config.access_mode() == model_provider_info::ProviderAccessMode::Api
        && provider_config
            .base_url
            .as_deref()
            .is_none_or(|url| url.trim().is_empty())
    {
        static PRICES: std::sync::LazyLock<ash_model_accounting::RateCard> =
            std::sync::LazyLock::new(|| {
                ash_model_accounting::RateCard::bundled_accelerated_public_prices()
                    .expect("bundled reference rate card is valid")
            });
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|error| CoreError::Model(error.to_string()))?
            .as_millis();
        result.pricing = PRICES.catalog_prices(
            entry.model(),
            i64::try_from(now).map_err(|error| CoreError::Model(error.to_string()))?,
        );
    }
    result.maximum_context_window = context.maximum_window;
    result.long_context = entry.long_context(provider_config);
    result.ultra = provider_config.ultra_mode(&context.info);
    result.reasoning_effort_override =
        ModelProviderRuntime::ultra_override_reasoning_effort(provider_config, &context.info);
    result.selected_acceleration = provider_config
        .model_acceleration
        .get(&entry.model().model)
        .cloned();
    result.acceleration_options = runtime
        .acceleration_options(provider_config, &context.info)
        .map_err(|error| CoreError::Model(error.to_string()))?;
    result.default_context_window = match entry.default_context_window(provider_config) {
        ContextWindow::Known(tokens) => Some(tokens),
        ContextWindow::Unknown => None,
    };
    result.available_context_window = context.available_input();
    result.usable_context_window = context.usable_input();
    Ok(result)
}

struct DirConfigTracker {
    store: DirConfigStore,
    access: InitialDirGrantPolicy,
    observed: Mutex<Option<DirConfigObservation>>,
}

struct DirConfigObservation {
    document: DirConfigDocument,
    revision: DirConfigRevision,
}

impl DirConfigTracker {
    fn new(store: DirConfigStore, access: InitialDirGrantPolicy) -> Self {
        Self {
            store,
            access,
            observed: Mutex::new(None),
        }
    }

    fn read_authorized(
        &self,
        user: &ResolvedConfigSnapshot,
    ) -> Result<Option<(DirConfigDocument, DirConfigRevision)>, ash_config::ConfigError> {
        if self.can_load(user) {
            self.read().map(Some)
        } else {
            Ok(None)
        }
    }

    fn can_load(&self, user: &ResolvedConfigSnapshot) -> bool {
        // Permission is part of each resolution, not a startup decision. In particular,
        // revocation must stop both filesystem reads and directory model/policy overrides.
        if let InitialDirGrantPolicy::WebSession { permissions, .. } = &self.access
            && !permissions.allows(DirPermission::LoadConfig)
        {
            return false;
        }
        if matches!(
            self.access,
            InitialDirGrantPolicy::UserConfig | InitialDirGrantPolicy::WebSession { .. }
        ) && !user
            .values
            .directory_grants
            .permissions_for(&self.scope().dir_id)
            .allows(DirPermission::LoadConfig)
        {
            return false;
        }
        true
    }

    fn resolve_checkout(
        &self,
        user: &ResolvedConfigSnapshot,
        root: &Path,
    ) -> Result<ResolvedConfig, ash_config::ConfigError> {
        // The checkout inherits configuration-read permission from its selected source.
        if !self.can_load(user) {
            return Ok(user.values.clone());
        }
        let checkout = ash_file_access::Dir::open_local(root)
            .map_err(|error| ash_config::ConfigError(error.to_string()))?;
        let scope = DirConfigScope::new(checkout.id());
        if &scope == self.scope() {
            return resolve_local_config(user, Some(self));
        }
        let document = DirConfigDocument::read_directory(&checkout)?;
        resolve_scoped_config(
            user,
            Some(DirConfigInput::new(
                &scope,
                DirConfigRevision::INITIAL,
                &document,
            )),
        )
        .map(|resolved| resolved.values)
    }

    fn read(&self) -> Result<(DirConfigDocument, DirConfigRevision), ash_config::ConfigError> {
        let mut observed = self.observed.lock().map_err(|_| {
            ash_config::ConfigError("directory config tracker lock poisoned".into())
        })?;
        let document = self.store.read_document()?;
        if let Some(previous) = observed.as_ref()
            && previous.document == document
        {
            return Ok((previous.document.clone(), previous.revision));
        }
        let revision = observed
            .as_ref()
            .map_or(DirConfigRevision::INITIAL, |previous| {
                previous.revision.next()
            });
        *observed = Some(DirConfigObservation {
            document: document.clone(),
            revision,
        });
        Ok((document, revision))
    }

    fn scope(&self) -> &DirConfigScope {
        self.store.scope()
    }
}

pub(crate) struct ProviderModelService {
    invoker: Arc<dyn ModelInvoker>,
}

impl ProviderModelService {
    pub(crate) fn new(invoker: Arc<dyn ModelInvoker>) -> Self {
        Self { invoker }
    }
}

impl ModelService for ProviderModelService {
    fn output_transport(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<ash_protocol::ModelOutputTransport, CoreError> {
        Ok(self.invoker.output_transport())
    }

    fn image_input_policy(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<PromptImageDetailLimits, CoreError> {
        Ok(self.invoker.image_input_policy())
    }

    fn input_token_measurement_capability(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<ContextTokenMeasurementCapability, CoreError> {
        Ok(self.invoker.input_token_measurement_capability())
    }

    fn measure_input(
        &self,
        _: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ContextTokenMeasurementOutcome, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let outcome = self
            .invoker
            .measure_input_with_cancellation(request, cancellation)
            .map_err(map_model_provider_error)?;
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        Ok(outcome)
    }
    fn measure_input_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::MeasurementFuture<'a> {
        Box::pin(async move {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            let outcome = self
                .invoker
                .measure_input_async(request, cancellation)
                .await
                .map_err(map_model_provider_error)?;
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            Ok(outcome)
        })
    }

    fn supports_async(&self) -> bool {
        self.invoker.supports_async()
    }
    fn execute_async<'a>(
        &'a self,
        _selection: ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn CoreModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            let mut adapter = sink.map(|inner| CoreProviderStreamSink {
                inner,
                failure: None,
            });
            let stream =
                if self.invoker.output_transport() == ash_protocol::ModelOutputTransport::Unary {
                    None
                } else {
                    adapter.as_mut().map(|s| s as &mut dyn ModelEventSink)
                };
            let response = self
                .invoker
                .execute_async(request, cancellation, stream)
                .await;
            if let Some(error) = adapter.and_then(|a| a.failure) {
                return Err(error);
            }
            let response = response.map_err(map_model_provider_error)?;
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            Ok(response)
        })
    }
    fn invoke(
        &self,
        selection: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ModelResponse, CoreError> {
        ash_async_utils::block_on(self.execute_async(selection, request, cancellation, None))
    }

    fn stream(
        &self,
        selection: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn CoreModelStreamSink,
    ) -> Result<ash_protocol::ModelResponse, CoreError> {
        ash_async_utils::block_on(self.execute_async(selection, request, cancellation, Some(sink)))
    }
}

struct CoreProviderStreamSink<'a> {
    inner: &'a mut dyn CoreModelStreamSink,
    failure: Option<CoreError>,
}

impl ModelEventSink for CoreProviderStreamSink<'_> {
    fn emit(
        &mut self,
        event: ash_protocol::ModelStreamEvent,
    ) -> Result<(), ash_model_provider::ModelProviderError> {
        if let Err(error) = self.inner.emit(event) {
            self.failure = Some(error);
            return Err(ash_model_provider::ModelProviderError::Unavailable(
                "model stream consumer rejected an event".into(),
            ));
        }
        Ok(())
    }
}

fn configure_product_connector_oauth(
    runtime: &mut LocalConnectorRuntime,
    configurations: Vec<crate::product_services::ProductConnectorOAuthConfig>,
    http: Arc<dyn ash_http_client::HttpClient>,
) -> Result<(), OpenAppServerError> {
    let mut browser = Vec::new();
    let mut device = Vec::new();
    for configuration in configurations {
        match configuration {
            crate::product_services::ProductConnectorOAuthConfig::GitHubBrokered {
                connector_id,
                config,
            } => {
                let provider =
                    connectors::GitHubBrokeredOAuthProvider::new(config, Arc::clone(&http))
                        .map_err(|error| OpenAppServerError(error.to_string()))?;
                browser.push((
                    connector_id,
                    Arc::new(provider) as Arc<dyn connectors::ConnectorOAuthProvider>,
                ));
            }
            crate::product_services::ProductConnectorOAuthConfig::GitHubDevice {
                connector_id,
                config,
            } => {
                let provider =
                    connectors::GitHubDeviceOAuthProvider::new(config, Arc::clone(&http))
                        .map_err(|error| OpenAppServerError(error.to_string()))?;
                device.push((
                    connector_id,
                    Arc::new(provider) as Arc<dyn connectors::ConnectorDeviceOAuthProvider>,
                ));
            }
        }
    }
    if !browser.is_empty() {
        runtime.oauth = Some(Arc::new(connectors::ConnectorOAuthService::new(
            Arc::clone(&runtime.service),
            browser,
        )));
    }
    if !device.is_empty() {
        runtime.device_oauth = Some(Arc::new(connectors::ConnectorDeviceOAuthService::new(
            Arc::clone(&runtime.service),
            device,
        )));
    }
    Ok(())
}

fn open_error(error: impl fmt::Display) -> OpenAppServerError {
    OpenAppServerError(error.to_string())
}

fn extension_packages_providers(
    sources: &BTreeMap<
        ash_utils_plugins::ExtensionSourceId,
        ash_core_plugins::RemoteExtensionsConfig,
    >,
) -> Result<ash_core_plugins::ExtensionSources, OpenAppServerError> {
    let providers = sources
        .iter()
        .map(|(name, config)| {
            let provider = ash_core_plugins::ExtensionsRemoteClient::new(config.clone());
            (
                name.clone(),
                Arc::new(provider) as Arc<dyn ash_core_plugins::ExtensionSource>,
            )
        })
        .collect::<Vec<_>>();
    ash_core_plugins::ExtensionSources::new(providers).map_err(open_error)
}

#[cfg(test)]
#[path = "local_tests.rs"]
mod tests;

fn billing_scope_for_config(config: &ash_config::ResolvedConfig) -> ModelBillingScope {
    let Some(model) = config.model.as_ref() else {
        return ModelBillingScope::Unavailable;
    };
    if config
        .providers
        .get(&model.provider)
        .is_some_and(|provider| provider.access_mode() == ProviderAccessMode::Subscription)
    {
        return ModelBillingScope::SubscriptionPlan;
    }
    let uses_provider_endpoint = config
        .providers
        .get(&model.provider)
        .is_some_and(|provider| {
            provider
                .base_url
                .as_deref()
                .is_none_or(|base_url| base_url.trim().is_empty())
        });
    if uses_provider_endpoint {
        ModelBillingScope::PublicApi
    } else {
        ModelBillingScope::Unavailable
    }
}

/// Approval reviews share the Turn's model selection while retaining Guardian's request contract.
struct ReviewModelInvoker(Arc<dyn ModelService>, ash_protocol::ModelOutputTransport);
impl ReviewModelInvoker {
    fn new(service: Arc<dyn ModelService>) -> Result<Self, CoreError> {
        let transport = service.output_transport(ModelSelection::ConfiguredDefault)?;
        Ok(Self(service, transport))
    }
}
impl ModelInvoker for ReviewModelInvoker {
    fn supports_async(&self) -> bool {
        self.0.supports_async()
    }
    fn execute_async<'a>(
        &'a self,
        request: &'a ash_protocol::ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn ModelEventSink>,
    ) -> ash_model_provider::ModelFuture<'a> {
        Box::pin(async move {
            let mut adapter = sink.map(ReviewStreamSink);
            self.0
                .execute_async(
                    ModelSelection::ConfiguredDefault,
                    request,
                    cancellation,
                    adapter.as_mut().map(|s| s as &mut dyn CoreModelStreamSink),
                )
                .await
                .map_err(review_model_error)
        })
    }

    fn output_transport(&self) -> ash_protocol::ModelOutputTransport {
        self.1
    }
    fn invoke_with_cancellation(
        &self,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ModelResponse, ash_model_provider::ModelProviderError> {
        self.0
            .invoke(ModelSelection::ConfiguredDefault, request, cancellation)
            .map_err(review_model_error)
    }
    fn stream_with_cancellation(
        &self,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn ModelEventSink,
    ) -> Result<ash_protocol::ModelResponse, ash_model_provider::ModelProviderError> {
        self.0
            .stream(
                ModelSelection::ConfiguredDefault,
                request,
                cancellation,
                &mut ReviewStreamSink(sink),
            )
            .map_err(review_model_error)
    }
}
struct ReviewStreamSink<'a>(&'a mut dyn ModelEventSink);
impl CoreModelStreamSink for ReviewStreamSink<'_> {
    fn emit(&mut self, event: ash_protocol::ModelStreamEvent) -> Result<(), CoreError> {
        self.0
            .emit(event)
            .map_err(|error| CoreError::Execution(error.to_string()))
    }
}
fn review_model_error(error: CoreError) -> ash_model_provider::ModelProviderError {
    match error {
        CoreError::Cancelled(reason) => ash_model_provider::ModelProviderError::Cancelled(reason),
        CoreError::ModelTransient { failure, retry_at }
            if failure.code == ash_protocol::StableTurnErrorCode::RateLimited =>
        {
            ash_model_provider::ModelProviderError::Api(ash_model_provider::ApiError::RateLimited {
                retry_at,
            })
        }
        CoreError::ModelTransient { failure, .. } => {
            ash_model_provider::ModelProviderError::Unavailable(failure.message)
        }
        error => ash_model_provider::ModelProviderError::InvalidResponse(error.to_string()),
    }
}

/// All model consultations in a Turn resolve against this one profile configuration.
struct FrozenModelSource {
    config: ResolvedConfig,
    contexts: ModelContextCatalog,
    resolver: Arc<dyn ModelSnapshotResolver>,
}
impl FrozenModelSource {
    fn resolve(
        self: &Arc<Self>,
        selection: ModelSelection<'_>,
    ) -> Result<Arc<dyn ModelService>, CoreError> {
        let mut config = self.config.clone();
        if let ModelSelection::Session(model) = selection {
            config.select_model(model.clone());
        }
        self.contexts.route_selected_subscription(&mut config);
        Ok(self.bind(config))
    }

    fn bind(self: &Arc<Self>, config: ResolvedConfig) -> Arc<dyn ModelService> {
        // Freeze configuration failures too: execution persists their actionable cause on the
        // Turn instead of rejecting snapshot creation with a generic dispatch error.
        let budget = self.contexts.budget(&config);
        let info = self.contexts.info(&config);
        let provider = match &info {
            Ok(info) => self.resolver.resolve(&config, Some(info)),
            Err(error) => {
                Arc::new(UnavailableModel::new(error.to_string())) as Arc<dyn ModelInvoker>
            }
        };
        let ultra_default_effort =
            config
                .selected_provider()
                .zip(info.as_ref().ok())
                .and_then(|(provider, model)| {
                    ModelProviderRuntime::ultra_default_reasoning_effort(provider, model)
                });
        Arc::new(FrozenModelService {
            source: self.clone(),
            provider: ProviderModelService::new(provider),
            budget,
            billing_scope: billing_scope_for_config(&config),
            reasoning_model: info.ok(),
            preferred_effort: ultra_default_effort.or(config.model_reasoning_effort),
        })
    }
}

fn invocation_reasoning_config(
    config: &ResolvedConfig,
    info: &ash_protocol::ModelInfo,
    requested: Option<ash_protocol::ReasoningEffort>,
) -> Option<ash_protocol::ReasoningConfig> {
    let ultra_default_effort = config
        .selected_provider()
        .and_then(|provider| ModelProviderRuntime::ultra_default_reasoning_effort(provider, info));
    model_reasoning_config(
        info,
        ultra_default_effort.or(config.model_reasoning_effort),
        requested,
    )
}

fn model_reasoning_config(
    info: &ash_protocol::ModelInfo,
    preferred: Option<ash_protocol::ReasoningEffort>,
    requested: Option<ash_protocol::ReasoningEffort>,
) -> Option<ash_protocol::ReasoningConfig> {
    let supports_effort = |effort| {
        effort != ash_protocol::ReasoningEffort::Ultra
            && info
                .supported_reasoning_levels
                .iter()
                .any(|option| option.effort == effort)
    };
    // Unlisted models can still accept an explicit request when their capabilities are unknown.
    let effort_is_unknown = info.supported_reasoning_levels.is_empty()
        && info.capabilities.reasoning == ash_protocol::CapabilitySupport::Unknown;
    requested
        .filter(|effort| (effort_is_unknown && effort.is_fixed()) || supports_effort(*effort))
        .or_else(|| preferred.filter(|effort| supports_effort(*effort)))
        .or(info.default_reasoning_level)
        .map(|effort| ash_protocol::ReasoningConfig {
            effort,
            summary: false,
        })
}

/// One model/provider snapshot shared by auxiliary context preparation and execution.
struct FrozenModelService {
    source: Arc<FrozenModelSource>,
    provider: ProviderModelService,
    budget: Result<ContextBudget, CoreError>,
    billing_scope: ModelBillingScope,
    reasoning_model: Option<ash_protocol::ModelInfo>,
    preferred_effort: Option<ash_protocol::ReasoningEffort>,
}
impl ModelService for FrozenModelService {
    fn output_transport(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<ash_protocol::ModelOutputTransport, CoreError> {
        self.provider
            .output_transport(ModelSelection::ConfiguredDefault)
    }

    fn approval_review_model(
        &self,
    ) -> Result<Option<(ash_protocol::ModelRef, Arc<dyn ModelService>)>, CoreError> {
        let Ok(config) = self
            .source
            .config
            .resolve_approval_review_config(self.source.contexts.registry())
        else {
            return Ok(None);
        };
        let model = config.model.clone().expect("resolved review model");
        let source = Arc::new(FrozenModelSource {
            config,
            contexts: self.source.contexts.clone(),
            resolver: self.source.resolver.clone(),
        });
        let runtime = if matches!(
            source.config.approval_review_model,
            ash_config::ApprovalReviewModelSelection::Explicit {
                connection: Some(_),
                ..
            }
        ) {
            source.bind(source.config.clone())
        } else {
            source.resolve(ModelSelection::ConfiguredDefault)?
        };
        Ok(Some((model, runtime)))
    }

    fn snapshot(
        &self,
        selection: ModelSelection<'_>,
    ) -> Result<Option<Arc<dyn ModelService>>, CoreError> {
        Ok(Some(self.source.resolve(selection)?))
    }

    fn billing_scope(&self, _: ModelSelection<'_>) -> Result<ModelBillingScope, CoreError> {
        Ok(self.billing_scope)
    }
    fn context_budget(&self, _: ModelSelection<'_>) -> Result<ContextBudget, CoreError> {
        self.budget.clone()
    }
    fn image_input_policy(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<PromptImageDetailLimits, CoreError> {
        self.provider
            .image_input_policy(ModelSelection::ConfiguredDefault)
    }
    fn reasoning_config(
        &self,
        _: ModelSelection<'_>,
        requested: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<Option<ash_protocol::ReasoningConfig>, CoreError> {
        Ok(self
            .reasoning_model
            .as_ref()
            .and_then(|info| model_reasoning_config(info, self.preferred_effort, requested)))
    }
    fn input_token_measurement_capability(
        &self,
        _: ModelSelection<'_>,
    ) -> Result<ContextTokenMeasurementCapability, CoreError> {
        self.provider
            .input_token_measurement_capability(ModelSelection::ConfiguredDefault)
    }
    fn measure_input(
        &self,
        _: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ContextTokenMeasurementOutcome, CoreError> {
        self.provider
            .measure_input(ModelSelection::ConfiguredDefault, request, cancellation)
    }
    fn measure_input_async<'a>(
        &'a self,
        _: ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::MeasurementFuture<'a> {
        Box::pin(async move {
            self.provider
                .measure_input_async(ModelSelection::ConfiguredDefault, request, cancellation)
                .await
        })
    }
    fn supports_async(&self) -> bool {
        self.provider.supports_async()
    }
    fn execute_async<'a>(
        &'a self,
        _selection: ModelSelection<'a>,
        request: &'a ash_protocol::ModelRequest,
        cancellation: &'a CancellationToken,
        sink: Option<&'a mut dyn CoreModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            let request = model_context::request_with_output_limit(request, self.budget.clone()?);
            match sink {
                Some(sink) => {
                    self.provider
                        .execute_async(
                            ModelSelection::ConfiguredDefault,
                            &request,
                            cancellation,
                            Some(sink),
                        )
                        .await
                }
                None => {
                    self.provider
                        .execute_async(
                            ModelSelection::ConfiguredDefault,
                            &request,
                            cancellation,
                            None,
                        )
                        .await
                }
            }
        })
    }
    fn stream(
        &self,
        selection: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
        sink: &mut dyn CoreModelStreamSink,
    ) -> Result<ash_protocol::ModelResponse, CoreError> {
        ash_async_utils::block_on(self.execute_async(selection, request, cancellation, Some(sink)))
    }
    fn invoke(
        &self,
        selection: ModelSelection<'_>,
        request: &ash_protocol::ModelRequest,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ModelResponse, CoreError> {
        ash_async_utils::block_on(self.execute_async(selection, request, cancellation, None))
    }
}

// One profile owner freezes recording for all its Directory runtimes. Explicit saved intent
// overrides the legacy launch variable, including when recording is disabled.
fn configured_trace_recorder(
    snapshot: &ash_config::ResolvedConfigSnapshot,
) -> Arc<ash_rollout_trace::TraceRecorder> {
    Arc::new(match &snapshot.values.trace {
        Some(trace) => {
            ash_rollout_trace::TraceRecorder::new(trace.directory.clone().filter(|_| trace.enabled))
        }
        None => ash_rollout_trace::TraceRecorder::from_environment(),
    })
}

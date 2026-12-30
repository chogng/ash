use file_system::FileSystem;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::Arc;

use crate::ConnectorMcpRuntimeError;
use crate::ConnectorMcpRuntimeProvider;
use crate::RuntimeInvocationFence;
use crate::RuntimeInvocationLease;
use crate::StandaloneMcpServer;
use crate::connector::InstalledToolOwner;
use ash_config::McpServerId;
use ash_core_plugins::AcquireCapabilityRequest;
use ash_core_plugins::ActivationSpec;
use ash_core_plugins::CapabilityKind;
use ash_core_plugins::EditorExtensionPolicy;
use ash_core_plugins::ExtensionPackageManager;
use ash_core_plugins::ExtensionPackageService;
use ash_core_plugins::LocalCapabilitySource;
use ash_core_plugins::ReleaseCapabilityRequest;
use ash_core_plugins::RuntimeKind;
use ash_mcp::McpServerDefinition;
use ash_mcp::McpServerTransport;
use ash_rmcp_client::StdioServerCommand;
use ash_secrets::SecretValue;
use connectors::ConnectorDefinition;
use connectors::ConnectorId;
use connectors::ConnectorPackageIssue;
use connectors::ConnectorRuntimeBinding;

use self::contract::ExtensionsMcpTransport;
use self::contract::parse_transport;

mod contract;

pub(crate) const PDF_FILE_SERVER: &str = "marketplace:ash.pdf@ash:mcp:pdf-files";

type PythonRuntime = (std::path::PathBuf, std::path::PathBuf, Box<dyn Send + Sync>);

pub struct ExtensionsConnectorCatalog {
    definitions: Vec<ConnectorDefinition>,
    issues: BTreeMap<String, ConnectorPackageIssue>,
    provider: Arc<ExtensionsConnectorMcpRuntimeProvider>,
}

pub fn combined_provider(
    base: Arc<dyn ConnectorMcpRuntimeProvider>,
    extension_packages: Arc<dyn ConnectorMcpRuntimeProvider>,
) -> Arc<dyn ConnectorMcpRuntimeProvider> {
    Arc::new(CombinedConnectorMcpRuntimeProvider {
        base,
        extension_packages,
    })
}

struct CombinedConnectorMcpRuntimeProvider {
    base: Arc<dyn ConnectorMcpRuntimeProvider>,
    extension_packages: Arc<dyn ConnectorMcpRuntimeProvider>,
}

impl ConnectorMcpRuntimeProvider for CombinedConnectorMcpRuntimeProvider {
    fn materialize(
        &self,
        connector: &ConnectorDefinition,
        credential: SecretValue,
    ) -> Result<McpServerTransport, ConnectorMcpRuntimeError> {
        if connector.id().as_str().starts_with("marketplace:") {
            self.extension_packages.materialize(connector, credential)
        } else {
            self.base.materialize(connector, credential)
        }
    }

    fn standalone_servers(&self) -> Result<Vec<StandaloneMcpServer>, ConnectorMcpRuntimeError> {
        let mut servers = self.base.standalone_servers()?;
        servers.extend(self.extension_packages.standalone_servers()?);
        Ok(servers)
    }

    fn invocation_fence(
        &self,
        connector: &ConnectorDefinition,
    ) -> Option<Arc<dyn RuntimeInvocationFence>> {
        if connector.id().as_str().starts_with("marketplace:") {
            self.extension_packages.invocation_fence(connector)
        } else {
            self.base.invocation_fence(connector)
        }
    }
}

impl ExtensionsConnectorCatalog {
    pub fn from_manager(
        manager: Arc<ExtensionPackageManager>,
        include_package: impl Fn(&str) -> bool,
        has_provider: impl Fn(&ConnectorId) -> bool,
    ) -> Result<Self, String> {
        Self::from_manager_with_runtimes(
            manager,
            None,
            || None,
            || None,
            |_| None,
            include_package,
            has_provider,
        )
    }

    /// The product supplies verified Node and Python executables and owns runtime selection.
    /// A package cannot select an interpreter on the host PATH.
    pub fn from_manager_with_runtimes(
        manager: Arc<ExtensionPackageManager>,
        policy: Option<Arc<EditorExtensionPolicy>>,
        node: fn() -> Option<(std::path::PathBuf, bool)>,
        python: impl Fn() -> Option<PythonRuntime> + Send + Sync + 'static,
        shared_runtime: fn(&str) -> Option<std::path::PathBuf>,
        include_package: impl Fn(&str) -> bool,
        has_provider: impl Fn(&ConnectorId) -> bool,
    ) -> Result<Self, String> {
        let snapshot = manager
            .local_capability_sources_for_kinds(&[CapabilityKind::Mcp, CapabilityKind::Connector])
            .map_err(|error| error.to_string())?;
        let mut issues = BTreeMap::new();
        for (package, _) in snapshot.failures {
            if include_package(&package.id) {
                issues.insert(package.id, ConnectorPackageIssue::PackageUnavailable);
            }
        }
        let mut packages = BTreeMap::<_, Vec<_>>::new();
        // Suppress both halves of an owned package before resolving bindings so a
        // shadowed connector cannot leave an independent MCP server behind.
        for source in snapshot
            .sources
            .into_iter()
            .filter(|source| include_package(&source.package().id))
        {
            packages
                .entry(source.package().clone())
                .or_default()
                .push(source);
        }

        let mut active = PackageContributions::default();
        for (package, sources) in packages {
            if issues.contains_key(&package.id) {
                continue;
            }
            // Commit a whole package or none of it. A failed binding must never turn
            // its protected server into an unauthenticated standalone contribution.
            match PackageContributions::load(&sources, &has_provider) {
                Ok(package) => {
                    active.definitions.extend(package.definitions);
                    active.servers.extend(package.servers);
                    active.connector_servers.extend(package.connector_servers);
                }
                Err(issue) => {
                    issues.insert(package.id, issue);
                }
            }
        }
        let referenced_servers = active.connector_servers.values().cloned().collect();
        Ok(Self {
            definitions: active.definitions.into_values().collect(),
            issues,
            provider: Arc::new(ExtensionsConnectorMcpRuntimeProvider {
                manager,
                policy,
                servers: active.servers,
                connector_servers: active.connector_servers,
                referenced_servers,
                node,
                python: Box::new(python),
                shared_runtime,
            }),
        })
    }

    pub fn definitions(&self) -> &[ConnectorDefinition] {
        &self.definitions
    }

    pub fn issues(&self) -> &BTreeMap<String, ConnectorPackageIssue> {
        &self.issues
    }

    pub fn provider(&self) -> Arc<dyn ConnectorMcpRuntimeProvider> {
        self.provider.clone()
    }
}

#[derive(Default)]
struct PackageContributions {
    definitions: BTreeMap<ConnectorId, ConnectorDefinition>,
    servers: BTreeMap<McpServerId, ExtensionsMcpServer>,
    connector_servers: BTreeMap<ConnectorId, McpServerId>,
}

impl PackageContributions {
    fn load(
        sources: &[LocalCapabilitySource],
        has_provider: &impl Fn(&ConnectorId) -> bool,
    ) -> Result<Self, ConnectorPackageIssue> {
        let mut package = Self::default();
        let mut local_servers = BTreeMap::new();
        for source in sources
            .iter()
            .filter(|source| source.kind() == CapabilityKind::Mcp)
        {
            let id =
                mcp_server_id(source).map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?;
            let parsed =
                parse_transport(source).map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?;
            if local_servers.insert(source.id(), id.clone()).is_some() {
                return Err(ConnectorPackageIssue::InvalidDeclaration);
            }
            package.servers.insert(
                id,
                ExtensionsMcpServer {
                    installation_id: source.installation_id(),
                    package_id: source.package().id.clone(),
                    tool_set: ash_connectors::PackageSource::Marketplace
                        .tool_set(&source.package().id),
                    display_name: format!("{}: {}", source.package().id, source.id()),
                    search_label: parsed.search_label,
                    transport: parsed.transport,
                    file_tools: parsed.file_tools,
                    source: Arc::new(source.clone()),
                    session_digest: matches!(source.id(), "chat-session" | "chat-archive")
                        .then(|| source.package().digest.clone()),
                },
            );
        }
        for source in sources
            .iter()
            .filter(|source| source.kind() == CapabilityKind::Connector)
        {
            let descriptor = read_connector(source)?;
            let id = connector_id(source).map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?;
            if descriptor.id != source.id() || package.definitions.contains_key(&id) {
                return Err(ConnectorPackageIssue::InvalidDeclaration);
            }
            if descriptor.authentication.as_deref() == Some("none") {
                // Local document providers have no account. Only an exact, same-package
                // stdio pair can participate in the app-only document protocol.
                match (source.id(), descriptor.mcp_server.as_deref()) {
                    (connector, Some(local_id)) if is_document_binding(connector, local_id) => {
                        let server = local_servers
                            .get(local_id)
                            .and_then(|id| package.servers.get_mut(id))
                            .ok_or(ConnectorPackageIssue::MissingService)?;
                        if !matches!(server.transport, ExtensionsMcpTransport::Stdio { .. }) {
                            return Err(ConnectorPackageIssue::UnsupportedConnection);
                        }
                        server.session_digest = Some(source.package().digest.clone());
                        server.display_name = descriptor.display_name;
                    }
                    // Unbound declarations carry no executable authority.
                    (_, None) if !local_servers.contains_key(source.id()) => {}
                    _ => return Err(ConnectorPackageIssue::UnsupportedConnection),
                }
                continue;
            }
            if descriptor
                .authentication
                .as_deref()
                .is_some_and(|kind| kind != "oauth")
            {
                return Err(ConnectorPackageIssue::UnsupportedConnection);
            }
            let mut resource = None;
            let binding = match descriptor.mcp_server {
                Some(local_id) => {
                    let server_id = local_servers
                        .get(local_id.as_str())
                        .ok_or(ConnectorPackageIssue::MissingService)?;
                    let ExtensionsMcpTransport::StreamableHttp { url } =
                        &package.servers[server_id].transport
                    else {
                        return Err(ConnectorPackageIssue::UnsupportedConnection);
                    };
                    if descriptor.authentication.as_deref() == Some("oauth") && !has_provider(&id) {
                        resource = Some(
                            url::Url::parse(url)
                                .map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?,
                        );
                    }
                    package
                        .connector_servers
                        .insert(id.clone(), server_id.clone());
                    ConnectorRuntimeBinding::mcp_server(server_id.as_str())
                        .map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?
                }
                None if has_provider(&id) => ConnectorRuntimeBinding::Provider,
                None => return Err(ConnectorPackageIssue::MissingService),
            };
            let description = descriptor
                .description
                .unwrap_or_else(|| descriptor.display_name.clone());
            let definition =
                ConnectorDefinition::new(id.clone(), descriptor.display_name, description, binding)
                    .and_then(|definition| {
                        definition.with_authorization_revision(source.package().digest.clone())
                    })
                    .map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?;
            let definition = if let Some(resource) = resource {
                definition
                    .with_mcp_oauth_resource(resource)
                    .map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?
            } else {
                definition
            };
            crate::connector_mcp_server_id(&definition)
                .map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?;
            package.definitions.insert(id, definition);
        }
        if package.servers.iter().any(|(id, server)| {
            server.file_tools.is_some()
                && (server.session_digest.is_some()
                    || package.connector_servers.values().any(|bound| bound == id))
        }) {
            return Err(ConnectorPackageIssue::UnsupportedConnection);
        }
        if let Some(id) = local_servers.get("document-provider")
            && (package.servers[id].session_digest.is_none()
                || package
                    .connector_servers
                    .values()
                    .any(|server| server == id))
        {
            return Err(ConnectorPackageIssue::UnsupportedConnection);
        }
        Ok(package)
    }
}

fn is_document_binding(connector: &str, server: &str) -> bool {
    match connector {
        "word" | "excel" | "powerpoint" => connector == server,
        // Published packages, including the pinned offline archive, use this ID.
        "document-provider" => !matches!(server, "chat-session" | "chat-archive"),
        _ => false,
    }
}

fn read_connector(
    source: &LocalCapabilitySource,
) -> Result<connectors::ConnectorDeclaration, ConnectorPackageIssue> {
    let dir = file_access::Dir::open_local(source.package_root())
        .map_err(|_| ConnectorPackageIssue::PackageUnavailable)?;
    let files = file_system::LocalFileSystem::new(file_access::Grant::for_environment(
        dir,
        file_access::GrantSource::HostConfiguration,
        file_access::Permissions::new([file_access::Permission::ReadFiles]),
    ));
    if source.relative_path() == "plugin.json" {
        let read = |path: &str, limit: u64| {
            files
                .read_file(Path::new(path), limit as usize)
                .map_err(|_| ConnectorPackageIssue::PackageUnavailable)
        };
        let plugin = read("plugin.json", ash_plugin::MAX_MANIFEST_BYTES)?;
        let config = read(
            ash_plugin::AGENT_MCP_PATH,
            ash_plugin::MAX_MCP_DEFINITION_BYTES,
        )?;
        let declaration =
            ash_plugin::InlineMcp::connector_declaration(&plugin, &config, source.id())
                .map_err(|_| ConnectorPackageIssue::InvalidDeclaration)?;
        return serde_json::from_value(declaration)
            .map_err(|_| ConnectorPackageIssue::InvalidDeclaration);
    }
    connectors::load_connector_declaration(&files, Path::new(source.relative_path()))
        .map_err(|_| ConnectorPackageIssue::InvalidDeclaration)
}

struct ExtensionsConnectorMcpRuntimeProvider {
    policy: Option<Arc<EditorExtensionPolicy>>,
    manager: Arc<ExtensionPackageManager>,
    servers: BTreeMap<McpServerId, ExtensionsMcpServer>,
    connector_servers: BTreeMap<ConnectorId, McpServerId>,
    referenced_servers: BTreeSet<McpServerId>,
    node: fn() -> Option<(std::path::PathBuf, bool)>,
    python: Box<dyn Fn() -> Option<PythonRuntime> + Send + Sync>,
    shared_runtime: fn(&str) -> Option<std::path::PathBuf>,
}

impl ConnectorMcpRuntimeProvider for ExtensionsConnectorMcpRuntimeProvider {
    fn materialize(
        &self,
        connector: &ConnectorDefinition,
        credential: SecretValue,
    ) -> Result<McpServerTransport, ConnectorMcpRuntimeError> {
        let server_id = self
            .connector_servers
            .get(connector.id())
            .ok_or_else(|| runtime_error("Extensions Connector is not active"))?;
        let server = self
            .servers
            .get(server_id)
            .ok_or_else(|| runtime_error("Extensions MCP capability is not active"))?;
        let credential = std::str::from_utf8(credential.expose())
            .map_err(|_| runtime_error("Connector credential is not UTF-8 secret text"))?;
        server.transport.materialize(Some(credential))
    }

    fn standalone_servers(&self) -> Result<Vec<StandaloneMcpServer>, ConnectorMcpRuntimeError> {
        self.servers
            .iter()
            .filter(|(id, _)| !self.referenced_servers.contains(*id))
            .filter_map(|(id, server)| {
                let mut runtime_lease: Option<Box<dyn Send + Sync>> = None;
                let mut sandbox = match &server.transport {
                    ExtensionsMcpTransport::Stdio { sandbox, .. } => sandbox.clone(),
                    ExtensionsMcpTransport::StreamableHttp { .. } => None,
                };
                let transport = match &server.transport {
                    ExtensionsMcpTransport::Stdio {
                        executable,
                        args,
                        current_dir,
                        data_root,
                        options,
                        managed: Some(source),
                        ..
                    } => {
                        // A disabled runtime affects only its own server. Never
                        // fall through to the legacy interpreter or a shebang.
                        let launch = self
                            .manager
                            .mcp_launch(source)
                            .map_err(|error| {
                                log::warn!("Managed MCP {id} is unavailable: {error}");
                            })
                            .ok()?;
                        let entry = launch
                            .package_root()
                            .join(executable.strip_prefix(current_dir).ok()?);
                        let command = StdioServerCommand::new(launch.program());
                        let command = match launch.kind() {
                            RuntimeKind::Python => command.with_args(["-I", "-B", "-X", "utf8"]),
                            RuntimeKind::Node => command
                                .with_arg("--no-global-search-paths")
                                .with_env("NODE_OPTIONS", "")
                                .with_env("NODE_PATH", ""),
                        };
                        sandbox = sandbox.map(|scope| {
                            let scope = scope
                                .with_dependencies(launch.runtime_root(), launch.package_root())
                                .with_interpreter(launch.interpreter_root());
                            #[cfg(windows)]
                            if launch.kind() == RuntimeKind::Node {
                                return scope.with_managed_node(launch.program());
                            }
                            scope
                        });
                        let package = launch.package_root();
                        #[cfg(windows)]
                        let (package, entry) = match ash_core_plugins::DesktopGrant::find(
                            source.package(),
                            source.id(),
                        ) {
                            Some(grant) => {
                                if launch.kind() != RuntimeKind::Node
                                    || server.session_digest.as_ref()
                                        != Some(&source.package().digest)
                                {
                                    return None;
                                }
                                sandbox
                                    .as_mut()?
                                    .attach_desktop(grant, &entry, args, options)
                                    .map_err(|error| {
                                        log::warn!("MCP {id} desktop access denied: {error}")
                                    })
                                    .ok()?
                            }
                            None if options.desktop_access.is_some() => {
                                log::warn!("MCP {id} has no reviewed desktop grant");
                                return None;
                            }
                            None => (package, entry),
                        };
                        let command = crate::plugin_process::configure(
                            command.with_arg(entry),
                            package,
                            data_root,
                            args,
                            options,
                        );
                        let mut companion_lease = None;
                        let command = if let Some(files) = &server.file_tools {
                            // A file server cannot fall back to a bare MCP route or a PATH lookup.
                            self.policy.as_ref()?;
                            let path = (self.shared_runtime)(&files.runtime)?;
                            let mut command =
                                command.map(|command| command.with_env("ASH_FILE_RUNTIME", path));
                            if let Some(other) = &files.companion {
                                // A missing helper disables only the operation that uses it.
                                // Never fall back to a different package, PATH or user script.
                                if let Some((helper, entry)) = self.file_companion(source, other) {
                                    command = command.map(|command| {
                                        command
                                            .with_env(
                                                "ASH_FILE_COMPANION_RUNTIME",
                                                helper.program(),
                                            )
                                            .with_env("ASH_FILE_COMPANION_ENTRY", entry)
                                    });
                                    companion_lease = Some(helper);
                                }
                            }
                            command
                        } else {
                            command
                        };
                        runtime_lease = Some(Box::new((launch, companion_lease)));
                        command.map(McpServerTransport::Stdio)
                    }
                    ExtensionsMcpTransport::Stdio {
                        executable,
                        args,
                        current_dir,
                        data_root,
                        options,
                        managed: None,
                        ..
                    } if executable.extension().is_some_and(|ext| ext == "py") => {
                        // Windows cannot execute a shebang. Never fall back to a file
                        // association or an interpreter chosen by the plugin.
                        match (self.python)() {
                            Some((python, root, lease)) => {
                                sandbox = sandbox.map(|scope| scope.with_interpreter(&root));
                                runtime_lease = Some(lease);
                                crate::plugin_process::configure(
                                    StdioServerCommand::new(python)
                                        .with_args(["-I", "-B", "-X", "utf8"])
                                        .with_arg(executable),
                                    current_dir,
                                    data_root,
                                    args,
                                    options,
                                )
                                .map(McpServerTransport::Stdio)
                            }
                            None if cfg!(windows) => return None,
                            None => server.transport.materialize(None),
                        }
                    }
                    ExtensionsMcpTransport::Stdio {
                        executable,
                        args,
                        current_dir,
                        data_root,
                        options,
                        managed: None,
                        ..
                    } if id.as_str().ends_with(":mcp:document-provider")
                        && executable.extension().is_some_and(|ext| ext == "cjs") =>
                    {
                        let (node, electron) = (self.node)()?;
                        let mut command = StdioServerCommand::new(node)
                            .with_arg(executable)
                            .with_env("NODE_OPTIONS", "")
                            .with_env("NODE_PATH", "");
                        if electron {
                            command = command.with_env("ELECTRON_RUN_AS_NODE", "1");
                        }
                        crate::plugin_process::configure(
                            command,
                            current_dir,
                            data_root,
                            args,
                            options,
                        )
                        .map(McpServerTransport::Stdio)
                    }
                    _ => server.transport.materialize(None),
                };
                let transport = transport
                    .map_err(|error| log::warn!("MCP {id} is unavailable: {error}"))
                    .ok()?;
                Some((id, server, transport, runtime_lease, sandbox))
            })
            .map(|(id, server, transport, runtime_lease, sandbox)| {
                let fence: Arc<dyn RuntimeInvocationFence> =
                    Arc::new(self.fence(server, runtime_lease));
                let transport = match transport {
                    McpServerTransport::Stdio(command) => McpServerTransport::Stdio(
                        crate::stdio_server_launcher::bind(command, sandbox, fence.clone()),
                    ),
                    remote => remote,
                };
                let definition =
                    McpServerDefinition::new(id.clone(), &server.display_name, transport)
                        .map_err(|error| runtime_error(error.to_string()))?;
                // A multi-page OCR or comparison job can outlive a normal
                // interactive call. Never accept timeouts from package metadata.
                let definition = if server.file_tools.is_some() && id.as_str() == PDF_FILE_SERVER {
                    definition.with_tool_timeout(std::time::Duration::from_secs(540))
                } else {
                    definition
                };
                Ok(StandaloneMcpServer::new(definition).with_invocation_fence(fence))
            })
            .collect()
    }

    fn invocation_fence(
        &self,
        connector: &ConnectorDefinition,
    ) -> Option<Arc<dyn RuntimeInvocationFence>> {
        let server = self
            .servers
            .get(self.connector_servers.get(connector.id())?)?;
        Some(Arc::new(self.fence(server, None)))
    }
}

impl ExtensionsConnectorMcpRuntimeProvider {
    fn file_companion(
        &self,
        owner: &LocalCapabilitySource,
        id: &str,
    ) -> Option<(ash_core_plugins::McpLaunch, std::path::PathBuf)> {
        let candidate = self.servers.values().find(|server| {
            server.installation_id == owner.installation_id()
                && server.file_tools.is_some()
                && matches!(&server.transport, ExtensionsMcpTransport::Stdio { managed: Some(other), .. }
                    if other.package() == owner.package() && other.id() == id)
        })?;
        let ExtensionsMcpTransport::Stdio {
            executable,
            current_dir,
            managed: Some(source),
            args,
            sandbox: None,
            ..
        } = &candidate.transport
        else {
            return None;
        };
        let runtime = &candidate.file_tools.as_ref()?.runtime;
        if !owner.allows_file_runtime(runtime)
            || !source.allows_file_runtime(runtime)
            || !args.is_empty()
        {
            return None;
        }
        let launch = self.manager.mcp_launch(source).ok()?;
        if launch.kind() != RuntimeKind::Node {
            return None;
        }
        let entry = launch
            .package_root()
            .join(executable.strip_prefix(current_dir).ok()?);
        Some((launch, entry))
    }

    fn fence(
        &self,
        server: &ExtensionsMcpServer,
        runtime_lease: Option<Box<dyn Send + Sync>>,
    ) -> ExtensionsInvocationFence {
        ExtensionsInvocationFence {
            _runtime_lease: runtime_lease,
            manager: Arc::clone(&self.manager),
            tool_set: server.tool_set.clone(),
            source: Arc::clone(&server.source),
            session_digest: server.session_digest.clone(),
            desktop_application: match &server.transport {
                ExtensionsMcpTransport::Stdio {
                    managed: Some(source),
                    options,
                    ..
                } => ash_core_plugins::DesktopGrant::find(source.package(), source.id())
                    .and_then(|grant| grant.authorize(options.desktop_access.as_ref()))
                    .map(|access| access.application.clone()),
                _ => None,
            },
            installation_id: server.installation_id.clone(),
            owner: self.policy.as_ref().map(|policy| InstalledToolOwner {
                package_id: server.package_id.clone(),
                installation_id: server.installation_id.clone(),
                search_label: server.search_label.clone(),
                policy: Arc::clone(policy),
                file_tools: server.file_tools.as_ref().map(|files| files.tools.clone()),
            }),
        }
    }
}

struct ExtensionsMcpServer {
    installation_id: String,
    package_id: String,
    tool_set: String,
    display_name: String,
    search_label: Option<String>,
    transport: ExtensionsMcpTransport,
    file_tools: Option<contract::FileTools>,
    source: Arc<LocalCapabilitySource>,
    session_digest: Option<String>,
}

struct ExtensionsInvocationFence {
    desktop_application: Option<String>,
    installation_id: String,
    owner: Option<InstalledToolOwner>,
    _runtime_lease: Option<Box<dyn Send + Sync>>,
    tool_set: String,
    manager: Arc<ExtensionPackageManager>,
    source: Arc<LocalCapabilitySource>,
    session_digest: Option<String>,
}

#[async_trait::async_trait]
impl RuntimeInvocationFence for ExtensionsInvocationFence {
    fn desktop_application(&self) -> Option<&str> {
        self.desktop_application.as_deref()
    }

    fn chat_session_digest(&self) -> Option<&str> {
        self.session_digest.as_deref()
    }

    fn package_tool_set(&self) -> Option<&str> {
        Some(&self.tool_set)
    }

    fn installed_tool_owner(&self) -> Option<&InstalledToolOwner> {
        self.owner.as_ref()
    }

    fn authorizes(&self) -> bool {
        self.owner
            .as_ref()
            .is_none_or(|owner| owner.policy.is_extension_enabled(&owner.package_id))
            && self
                .manager
                .is_installed_mcp(&self.installation_id, &self.source)
    }

    async fn acquire(&self) -> Option<Box<dyn RuntimeInvocationLease>> {
        if !self.authorizes() {
            return None;
        }
        let acquired = self
            .manager
            .acquire_capability(AcquireCapabilityRequest {
                capability: self.source.capability().clone(),
            })
            .ok()?;
        if !matches!(acquired.spec, ActivationSpec::Mcp(_)) {
            let _ = self.manager.release_capability(ReleaseCapabilityRequest {
                lease_id: acquired.lease.id,
            });
            return None;
        }
        Some(Box::new(ExtensionsInvocationLease {
            manager: Arc::clone(&self.manager),
            lease_id: acquired.lease.id,
        }))
    }
}

struct ExtensionsInvocationLease {
    manager: Arc<ExtensionPackageManager>,
    lease_id: String,
}

impl RuntimeInvocationLease for ExtensionsInvocationLease {}

impl Drop for ExtensionsInvocationLease {
    fn drop(&mut self) {
        let _ = self.manager.release_capability(ReleaseCapabilityRequest {
            lease_id: self.lease_id.clone(),
        });
    }
}

fn mcp_server_id(source: &LocalCapabilitySource) -> Result<McpServerId, String> {
    McpServerId::new(format!(
        "marketplace:{}:mcp:{}",
        source.package().id,
        source.id()
    ))
    .map_err(|error| error.to_string())
}

fn connector_id(source: &LocalCapabilitySource) -> Result<ConnectorId, String> {
    ConnectorId::new(format!(
        "marketplace:{}:connector:{}",
        source.package().id,
        source.id()
    ))
    .map_err(|error| error.to_string())
}

fn runtime_error(message: impl Into<String>) -> ConnectorMcpRuntimeError {
    ConnectorMcpRuntimeError::new(message)
}

#[cfg(test)]
#[path = "extension_packages_tests.rs"]
mod tests;

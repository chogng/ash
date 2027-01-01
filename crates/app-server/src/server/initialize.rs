use super::AppServer;
use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::common::SchemaHash;
use ash_app_server_protocol::protocol::common::ServerInfo;
use ash_app_server_protocol::protocol::common::ServerOperatingSystem;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::initialize::InitializeParams;
use ash_app_server_protocol::protocol::initialize::InitializeResult;
use ash_app_server_protocol::protocol::initialize::ProtocolVersion;
use ash_app_server_protocol::protocol::initialize::ServerCapabilities;
use ash_app_server_protocol::schema_hash;
use serde_json::Value;

impl AppServer {
    pub(super) fn initialize(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _initialize = ash_app_server_daemon::startup_trace::StartupTrace::span("initialize");
        if connection.is_initialized() {
            return Err(RpcError::new(
                -32002,
                AppServerErrorName::AlreadyInitialized,
            ));
        }
        let params: InitializeParams = decode(params)?;
        if let Some(version) = params
            .capabilities
            .artifact_storage
            .or(params.capabilities.artifact_tasks)
            && (version != 1
                || params.capabilities.artifact_storage.is_some()
                    && params.capabilities.artifact_tasks.is_some()
                || connection.authority != super::ConnectionAuthority::ProductHost
                || self.canvas.is_none()
                || params.capabilities.window.is_some()
                || params.capabilities.app_tools.is_some())
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if params
            .capabilities
            .app_tools
            .as_ref()
            .is_some_and(|capability| {
                capability.version != 1
                    || !connection.allows_team_capabilities()
                    || capability.desktop && !connection.allows_product_host_capabilities()
                    || (capability.cloud_tests == Some(true)
                        && !(capability.desktop && capability.agents))
                    || !capability.agents
                        && (!capability.desktop
                            || params.capabilities.window
                                != Some(ash_protocol::WorkbenchWindow::Ide))
            })
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if params.client_info.name.trim().is_empty() || params.client_info.version.trim().is_empty()
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if params
            .capabilities
            .agent_interactions
            .as_ref()
            .is_some_and(|capability| {
                let supports_dynamic = capability
                    .kinds
                    .contains(&ash_protocol::AgentInteractionKind::DynamicTool);
                let dynamic_tools = capability.dynamic_tools.as_deref().unwrap_or_default();
                let unique_dynamic_tools = dynamic_tools
                    .iter()
                    .collect::<std::collections::BTreeSet<_>>()
                    .len()
                    == dynamic_tools.len();
                capability.version != 1
                    || capability.kinds.is_empty()
                    || !unique_dynamic_tools
                    || supports_dynamic != !dynamic_tools.is_empty()
            })
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if params
            .capabilities
            .browser
            .as_ref()
            .is_some_and(|capability| {
                !matches!(capability.version, 3 | 4) || (!capability.observe && !capability.input)
            })
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if params
            .capabilities
            .directory_grants_host
            .as_ref()
            .is_some_and(|capability| capability.version != 1)
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        if params.capabilities.directory_grants_host.is_some()
            && !connection.allows_product_host_capabilities()
        {
            return Err(RpcError::new(
                -32073,
                AppServerErrorName::PermissionRequired,
            ));
        }
        connection.set_directory_grants_host(params.capabilities.directory_grants_host.is_some());
        if params.capabilities.scoped_queue_notifications == Some(true) {
            self.updates
                .enable_scoped_queue_notifications(connection.connection_id);
        }
        if params.capabilities.transcript_text_appends == Some(true) {
            self.updates
                .enable_transcript_text_appends(connection.connection_id);
        }
        self.updates.set_agent_interaction_capability(
            connection.connection_id,
            params.capabilities.agent_interactions,
        );
        if let Some(capability) = params.capabilities.browser {
            self.browser_host.register(
                connection.connection_id,
                capability,
                connection.outbound_notifications.clone(),
            );
            if self.synchronize_browser_tool_availability().is_err() {
                self.browser_host.unregister(connection.connection_id);
                return Err(RpcError::new(-32603, AppServerErrorName::InternalError));
            }
        }
        if params
            .capabilities
            .text_documents
            .as_ref()
            .is_some_and(|capability| capability.version != 2)
        {
            self.browser_host.unregister(connection.connection_id);
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        self.client_host.register(
            connection.connection_id,
            params.capabilities.text_documents.is_some(),
            connection.outbound_notifications.clone(),
        );
        self.client_host.install_ide_attachment(
            connection.connection_id,
            std::sync::Arc::clone(&connection.ide_attachment),
        );
        // The built-in CLI clients expose Code conversations. This product scope is separate
        // from the transport authority that controls host capabilities.
        super::connection_state(connection).workspace_sessions_only = matches!(
            params.client_info.name.as_str(),
            "ash-cli" | "ash-cli-remote" | "ash-cli-management" | "ash-cli-exec"
        );
        self.client_host.register_app_tools(
            connection.connection_id,
            params.capabilities.app_tools.clone(),
            crate::client_host::AutomationAccess {
                scope: connection.automation_scope(),
                allow_projects: connection.allows_product_host_capabilities(),
            },
            connection.allows_workflows(),
        );
        if let Some(canvas) = &self.canvas {
            if params.capabilities.artifact_storage.is_some() {
                if !canvas.attach(connection.connection_id, &self.client_host) {
                    self.client_host.unregister(connection.connection_id);
                    return Err(RpcError::new(
                        -32002,
                        AppServerErrorName::ArtifactCatalogUnavailable,
                    ));
                }
            } else if params.capabilities.artifact_tasks.is_some() {
                canvas.register_task_client(connection.connection_id);
            } else if connection.authority == super::ConnectionAuthority::ProductHost
                && params
                    .capabilities
                    .app_tools
                    .as_ref()
                    .is_some_and(|tools| tools.agents && tools.desktop)
            {
                canvas.register_window(connection.connection_id, &self.client_host);
            }
            if connection.is_closed() {
                canvas.disconnect(connection.connection_id);
            }
        }
        connection.set_initialized(params.capabilities.window);
        let (file_system, git, content_search, terminal, debug_adapter) =
            self.environment_features();
        let extensions = self
            .extensions
            .lock()
            .map(|catalog| catalog.is_available())
            .unwrap_or(false);
        let mut capabilities = ServerCapabilities {
            input_completions: Some(super::input_completions_processor::capability(
                self.skills.is_some(),
            )),
            agent_interactions: true,
            document_collaboration: true,
            sessions: true,
            threads: true,
            turns: true,
            projects: self.projects.is_some(),
            memories: self.memories.is_some(),
            learning: (self.learning.get().is_some()
                && matches!(
                    connection.authority,
                    super::ConnectionAuthority::ProductHost
                ))
            .then_some(true),
            approval_environment: self.approval_environment.is_some()
                && matches!(
                    connection.authority,
                    super::ConnectionAuthority::ProductHost | super::ConnectionAuthority::Browser
                ),
            resources: true,
            attachments: true,
            file_system,
            git,
            github: self.github_processor.is_some(),
            content_search,
            terminal,
            debug_adapter,
            update_replay: true,
            extensions,
            extension_host: self.extension_hosts.is_some(),
            connectors: self.connector_processor.is_available(),
            plugins: self.plugins.is_some(),
            extension_management: self.plugin_package_service.is_some(),
            mcp: self.config.is_some(),
            mcp_oauth: self.mcp_oauth.is_some(),
            contracts: Default::default(),
        };
        capabilities.advertise_contracts();
        if self.canvas.is_some() && connection.authority == super::ConnectionAuthority::ProductHost
        {
            capabilities.contracts.insert(
                "artifactArchive".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "artifactStorage".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if file_system {
            capabilities.contracts.insert(
                "fileImport".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if self
            .artifact_catalog_processor
            .is_available(connection.authority)
        {
            capabilities.contracts.insert(
                "artifactCatalog".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            self.updates.enable_artifact_catalog_notifications(
                connection.connection_id,
                connection.authority == super::ConnectionAuthority::Browser,
            );
        }

        if capabilities.mcp && self.history_store.is_some() && self.local_tool_runtime().is_some() {
            capabilities.contracts.insert(
                "sessionMcpServers".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if capabilities.github && self.history_store.is_some() {
            capabilities.contracts.insert(
                "githubArtifactActions".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if capabilities.threads {
            if connection.authority == super::ConnectionAuthority::RemoteHost
                && self.dir_services.is_some()
            {
                capabilities.contracts.insert(
                    "bindPublishedSessionDirectory".into(),
                    ash_app_server_protocol::protocol::initialize::CapabilityContract {
                        version: 1,
                    },
                );
            }
            for contract in [
                "sideChats",
                "inlineSideChats",
                "inlineQuestions",
                "conversationHandoff",
                "moveThreadToSession",
                "changeSessionDirectory",
                "bindSessionDirectory",
                "sessionDirectoryTransactions",
                "clearSessionDirectory",
            ] {
                capabilities.contracts.insert(
                    contract.into(),
                    ash_app_server_protocol::protocol::initialize::CapabilityContract {
                        version: 1,
                    },
                );
            }
        }
        if self.plugins_manager.is_some() {
            capabilities.contracts.insert(
                "extensionUpdates".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if self.task_delivery.is_some() {
            capabilities.contracts.insert(
                "taskDelivery".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if self.issue_reporter.is_some() {
            capabilities.contracts.insert(
                "issueReporter".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        capabilities.contracts.insert(
            "memoryDiagnostics".into(),
            ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
        );
        if self.asset_processor.is_available() {
            capabilities.contracts.insert(
                "assets".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if self.pdf.is_available() {
            capabilities.contracts.insert(
                "pdf".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "pdfEditRegion".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 3 },
            );
            capabilities.contracts.insert(
                "pdfResource".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "pdfOutline".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "pdfPreparation".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "pdfTools".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "pdfSearch".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "pdfRender".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "pdfPageRaster".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "pdfRenderRegion".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 2 },
            );
            if connection.allows_local_media() {
                capabilities.contracts.insert(
                    "pdfLocalPagePrefetch".into(),
                    ash_app_server_protocol::protocol::initialize::CapabilityContract {
                        version: 1,
                    },
                );
                capabilities.contracts.insert(
                    "pdfLocalRaster".into(),
                    ash_app_server_protocol::protocol::initialize::CapabilityContract {
                        version: 2,
                    },
                );
            }
        }
        if self.home.is_some()
            && self.provider_runtime.is_some()
            && self.config.is_some()
            && connection.allows_product_host_capabilities()
        {
            capabilities.contracts.insert(
                "voiceConversation".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 2 },
            );
        }
        if self.home.is_some() {
            capabilities.contracts.insert(
                "channels".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "calls".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if connection.allows_workflows()
            && self
                .projects
                .as_ref()
                .is_some_and(|projects| projects.workflows().is_some())
        {
            capabilities.contracts.insert(
                "workflows".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "workflowDispatch".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            if self.automation_processor.is_available() {
                capabilities.contracts.insert(
                    "workflowSchedules".into(),
                    ash_app_server_protocol::protocol::initialize::CapabilityContract {
                        version: 1,
                    },
                );
            }
            capabilities.contracts.insert(
                "workflowReviewRequests".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "workflowPrGate".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "workflowActions".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "workflowRepair".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "workflowVerification".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "workflowSteps".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            self.updates.subscribe_workflows(connection.connection_id);
        }
        if self.symphony.is_some() {
            capabilities.contracts.insert(
                "symphony".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 4 },
            );
        }
        if self.projects.is_some()
            && self.symphony.is_some()
            && connection.allows_product_host_capabilities()
        {
            capabilities.contracts.insert(
                "symphonyProjects".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 10 },
            );
        }
        if self
            .message_history_processor
            .is_available(connection.authority)
        {
            capabilities.contracts.insert(
                "messageHistory".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if self.automation_processor.is_available() {
            if !connection.workspace_sessions_only() {
                capabilities.contracts.insert(
                    "chatSchedules".into(),
                    ash_app_server_protocol::protocol::initialize::CapabilityContract {
                        version: 1,
                    },
                );
            }
            if capabilities.github && self.history_store.is_some() {
                capabilities.contracts.insert(
                    "agentMerge".into(),
                    ash_app_server_protocol::protocol::initialize::CapabilityContract {
                        version: 1,
                    },
                );
            }
            capabilities.contracts.insert(
                "automationReasoningEffort".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "automationSchedules".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "automationConditions".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "automation".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        if self.session_runtimes.is_some() {
            capabilities.contracts.insert(
                "sessionRuntimes".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "sessionRuntimeAvailabilityWatch".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
            capabilities.contracts.insert(
                "sessionRuntimeEngineAvailability".into(),
                ash_app_server_protocol::protocol::initialize::CapabilityContract { version: 1 },
            );
        }
        result(&InitializeResult {
            server_info: ServerInfo {
                name: "ash-app-server".into(),
                version: build_info::VERSION.into(),
                user_home: dirs::home_dir()
                    .filter(|path| path.is_absolute())
                    .and_then(|path| path.into_os_string().into_string().ok()),
                operating_system: if cfg!(windows) {
                    Some(ServerOperatingSystem::Windows)
                } else if cfg!(target_os = "macos") {
                    Some(ServerOperatingSystem::Mac)
                } else if cfg!(target_os = "linux") {
                    Some(ServerOperatingSystem::Linux)
                } else {
                    None
                },
            },
            protocol_version: ProtocolVersion::current(),
            schema_hash: SchemaHash(schema_hash()),
            capabilities,
            slash_commands: self.slash_commands.commands().to_vec(),
        })
    }
}

use ash_app_server_protocol::protocol::common::EmptyParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsAcquireCapabilityParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsDownloadParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsGetParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsInstallParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsListInstalledResult;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsLookupParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsOpenResourceParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsProviderToolDto;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsReleaseCapabilityParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsSearchParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsSetToolPermissionParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsToolDetailsParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsToolDetailsResult;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsToolPermission;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsUninstallModeDto;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsUninstallParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsUpdateParams;
use ash_core_plugins::AcquireCapabilityRequest;
use ash_core_plugins::BuiltInToolPermission;
use ash_core_plugins::CapabilityRef;
use ash_core_plugins::DownloadPackageRequest;
use ash_core_plugins::ExtensionPackageService;
use ash_core_plugins::ExtensionsClientError;
use ash_core_plugins::ExtensionsClientErrorKind;
use ash_core_plugins::ExtensionsErrorCode;
use ash_core_plugins::GetPackageRequest;
use ash_core_plugins::InstallPackageRequest;
use ash_core_plugins::ListInstalledRequest;
use ash_core_plugins::OpenResourceRequest;
use ash_core_plugins::ReleaseCapabilityRequest;
use ash_core_plugins::ResourceRef;
use ash_core_plugins::SearchPackagesRequest;
use ash_core_plugins::UninstallMode;
use ash_core_plugins::UninstallPackageRequest;
use ash_core_plugins::UpdatePackageRequest;
use ash_external_ext::packages::ExtensionPackagesReload;
use ash_skills_extension::SkillCatalogReload;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;

use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::extension_packages_projection;
use super::result;
use crate::ash_apps::AppRegistry;
use crate::ash_apps::RegisteredApp;

/// Borrows only the extension packages domain services for one request.
/// Composition retains their lifetimes; this adapter cannot access other server state.
pub(super) struct ExtensionPackagesRequestProcessor<'a> {
    tool_runtime: Option<Arc<super::environment_runtime::EnvironmentToolRuntime>>,
    apps: &'a AppRegistry,
    built_in_extension_runtimes: &'a Vec<super::Arc<dyn ash_external_ext::BuiltInExtensionRuntime>>,
    editor_extension_policy: &'a Option<super::Arc<ash_core_plugins::EditorExtensionPolicy>>,
    extension_hosts: &'a Option<super::extension_host_runtime::ExtensionHostRuntime>,
    extension_packages_language_runtime:
        &'a Option<super::extension_packages_language_runtime::ExtensionsLanguageRuntime>,
    extensions: &'a super::Mutex<super::ExtensionPackages>,
    language: &'a super::Arc<super::Mutex<super::language_runtime::AppServerLanguageRuntime>>,
    plugin_package_service: &'a Option<super::Arc<dyn ash_core_plugins::ExtensionPackageService>>,
    plugins_manager: &'a Option<super::Arc<ash_core_plugins::ExtensionPackageManager>>,
    skills: &'a Option<super::Arc<super::SkillRuntime>>,
    updates: &'a super::Arc<super::UpdateBroker>,
}

impl<'a> ExtensionPackagesRequestProcessor<'a> {
    pub(super) fn new(
        tool_runtime: Option<Arc<super::environment_runtime::EnvironmentToolRuntime>>,
        apps: &'a AppRegistry,
        built_in_extension_runtimes: &'a Vec<
            super::Arc<dyn ash_external_ext::BuiltInExtensionRuntime>,
        >,
        editor_extension_policy: &'a Option<super::Arc<ash_core_plugins::EditorExtensionPolicy>>,
        extension_hosts: &'a Option<super::extension_host_runtime::ExtensionHostRuntime>,
        extension_packages_language_runtime: &'a Option<
            super::extension_packages_language_runtime::ExtensionsLanguageRuntime,
        >,
        extensions: &'a super::Mutex<super::ExtensionPackages>,
        language: &'a super::Arc<super::Mutex<super::language_runtime::AppServerLanguageRuntime>>,
        plugin_package_service: &'a Option<
            super::Arc<dyn ash_core_plugins::ExtensionPackageService>,
        >,
        plugins_manager: &'a Option<super::Arc<ash_core_plugins::ExtensionPackageManager>>,
        skills: &'a Option<super::Arc<super::SkillRuntime>>,
        updates: &'a super::Arc<super::UpdateBroker>,
    ) -> Self {
        Self {
            tool_runtime,
            apps,
            built_in_extension_runtimes,
            editor_extension_policy,
            extension_hosts,
            extension_packages_language_runtime,
            extensions,
            language,
            plugin_package_service,
            plugins_manager,
            skills,
            updates,
        }
    }
}

impl<'a> ExtensionPackagesRequestProcessor<'a> {
    pub(super) fn connection_closed(&self, connection: &ConnectionState) {
        let Some(packages) = self.plugin_package_service else {
            return;
        };
        let _change = self.updates.lock_extension_packages_change();
        for lease_id in connection.extension_packages_leases() {
            match packages.release_capability(ReleaseCapabilityRequest { lease_id }) {
                Ok(outcome) => self
                    .reconcile_released_extension_packages_capability(outcome.installation_changed),
                Err(error) => {
                    log::warn!("failed to release Extensions capability on disconnect: {error}")
                }
            }
        }
    }

    pub(super) fn extension_packages_built_in_providers(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        result(&self.built_in_providers_snapshot(connection)?)
    }

    pub(super) async fn extension_packages_set_built_in_provider_enablement(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsBuiltInProviderEnablementParams;
        let params: ExtensionsBuiltInProviderEnablementParams = decode(params)?;
        let (runtime, editor_runtime) = {
            let _change = self.updates.lock_extension_packages_change();
            let runtime = self
                .built_in_extension_runtimes
                .iter()
                .find(|runtime| runtime.id() == params.id);
            let editor_runtime = self.extension_hosts.as_ref().filter(|runtime| {
                runtime
                    .product_extension_states()
                    .iter()
                    .any(|(id, _)| id == &params.id)
            });
            let snapshot = self
                .extensions
                .lock()
                .map_err(|_| RpcError::new(-32000, AppServerErrorName::ServerOverloaded))?
                .list(ExtensionPackagesReload::Cached);
            let language_extensions =
                super::extension_packages_language_runtime::language_server_contributions(
                    &snapshot,
                )
                .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
            if runtime.is_none()
                && editor_runtime.is_none()
                && !language_extensions.contains_key(&params.id)
            {
                return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
            }
            let policy = self
                .editor_extension_policy
                .as_ref()
                .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
            let action = if params.enabled {
                ash_core_plugins::EditorExtensionPolicyAction::Enable
            } else {
                ash_core_plugins::EditorExtensionPolicyAction::Disable
            };
            policy
                .set_built_in_enablement(&params.id, action, params.expected_revision)
                .map_err(|error| match error {
                    ash_core_plugins::EditorExtensionPolicyError::RevisionConflict => {
                        RpcError::new(-32041, AppServerErrorName::PluginRevisionConflict)
                    }
                    ash_core_plugins::EditorExtensionPolicyError::InvalidBinding => {
                        RpcError::new(-32602, AppServerErrorName::InvalidParams)
                    }
                    ash_core_plugins::EditorExtensionPolicyError::Storage => {
                        RpcError::new(-32042, AppServerErrorName::PluginOperationFailed)
                    }
                })?;
            self.language
                .lock()
                .map_err(|_| RpcError::new(-32000, AppServerErrorName::ServerOverloaded))?
                .reconcile_extensions(&snapshot, Some(policy))
                .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
            (runtime, editor_runtime)
        };
        if let Some(runtime) = runtime {
            runtime
                .reconcile_enablement()
                .await
                .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
        }
        if let Some(runtime) = editor_runtime {
            runtime
                .reconcile(super::extension_host_runtime::ExtensionHostReconcileMode::Refresh)
                .await
                .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
        }
        self.updates.publish_extension_packages_changed();
        result(&self.built_in_providers_snapshot(connection)?)
    }

    fn plugin_tools(&self) -> Arc<BTreeMap<String, ash_mcp_extension::PluginTool>> {
        self.tool_runtime
            .as_ref()
            .map(|runtime| runtime.plugin_tools())
            .unwrap_or_default()
    }

    fn require_tool_provider(&self, id: &str) -> Result<&RegisteredApp, RpcError> {
        self.apps
            .get(id)
            .filter(|_| {
                self.built_in_extension_runtimes
                    .iter()
                    .any(|runtime| runtime.id() == id)
            })
            .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))
    }

    // Both sources use the same summary and persisted policy. Full schemas are read on demand.
    fn provider_tools(
        &self,
        app: &RegisteredApp,
        policy: &ash_core_plugins::EditorExtensionPolicy,
    ) -> Option<Vec<ExtensionsProviderToolDto>> {
        let connected = self.plugin_tools();
        let tools = app.tools(
            policy,
            connected
                .values()
                .filter(|tool| tool.installation_id.is_none())
                .filter_map(ash_mcp_extension::PluginTool::connected_tool),
        )?;
        Some(tools.into_iter().map(Self::tool_dto).collect())
    }

    fn tool_dto(tool: ash_connectors::ToolSummary) -> ExtensionsProviderToolDto {
        ExtensionsProviderToolDto {
            name: tool.name,
            title: tool.title,
            description: tool.description,
            read_only: tool.read_only,
            permission: match tool.permission {
                BuiltInToolPermission::Ask => ExtensionsToolPermission::Ask,
                BuiltInToolPermission::Allow => ExtensionsToolPermission::Allow,
                BuiltInToolPermission::Deny => ExtensionsToolPermission::Deny,
            },
            definition_digest: tool.digest,
        }
    }

    pub(super) fn extension_packages_tool_details(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ExtensionsToolDetailsParams = decode(params)?;
        let invalid = || RpcError::new(-32602, AppServerErrorName::InvalidParams);
        let connected = self.plugin_tools();
        let tool = connected.get(&params.tool);
        let details =
            if let Some(installation) = tool.and_then(|tool| tool.installation_id.as_ref()) {
                if installation != &params.id {
                    return Err(invalid());
                }
                tool.and_then(|tool| tool.connected_tool())
                    .map(|tool| tool.details())
            } else {
                self.require_tool_provider(&params.id)?
                    .tool_details(&params.tool, tool.and_then(|tool| tool.connected_tool()))
            }
            .ok_or_else(invalid)?;
        result(&ExtensionsToolDetailsResult {
            description: details.description,
            input_schema: details.input_schema,
        })
    }

    pub(super) fn extension_packages_set_tool_permission(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ExtensionsSetToolPermissionParams = decode(params)?;
        let _change = self.updates.lock_extension_packages_change();
        let invalid = || RpcError::new(-32602, AppServerErrorName::InvalidParams);
        let policy = self
            .editor_extension_policy
            .as_ref()
            .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
        let connected = self.plugin_tools();
        let permission = match params.permission {
            ExtensionsToolPermission::Ask => BuiltInToolPermission::Ask,
            ExtensionsToolPermission::Allow => BuiltInToolPermission::Allow,
            ExtensionsToolPermission::Deny => BuiltInToolPermission::Deny,
        };
        let mut installed = connected
            .values()
            .filter(|tool| tool.installation_id.as_ref() == Some(&params.id))
            .filter_map(ash_mcp_extension::PluginTool::connected_tool);
        if let Some(first) = installed.next() {
            let id = first.app_id;
            let tools = std::iter::once(first)
                .chain(installed)
                .map(|tool| tool.summary(policy))
                .collect();
            ash_connectors::set_provider_permission(
                id,
                policy,
                tools,
                &params.tools,
                permission,
                params.expected_revision,
            )
        } else {
            self.require_tool_provider(&params.id)?.set_tool_permission(
                policy,
                connected
                    .values()
                    .filter(|tool| tool.installation_id.is_none())
                    .filter_map(ash_mcp_extension::PluginTool::connected_tool),
                &params.tools,
                permission,
                params.expected_revision,
            )
        }
        .map_err(|error| match error {
            ash_core_plugins::EditorExtensionPolicyError::RevisionConflict => {
                RpcError::new(-32041, AppServerErrorName::PluginRevisionConflict)
            }
            ash_core_plugins::EditorExtensionPolicyError::InvalidBinding => invalid(),
            ash_core_plugins::EditorExtensionPolicyError::Storage => {
                RpcError::new(-32042, AppServerErrorName::PluginOperationFailed)
            }
        })?;
        self.updates.publish_extension_packages_changed();
        result(&self.built_in_providers_snapshot(connection)?)
    }

    fn built_in_providers_snapshot(
        &self,
        connection: &ConnectionState,
    ) -> Result<
        ash_app_server_protocol::protocol::extension_packages::ExtensionsBuiltInProvidersResult,
        RpcError,
    > {
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsBuiltInProviderDto;
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsBuiltInProvidersResult;
        let policy = self
            .editor_extension_policy
            .as_ref()
            .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
        let snapshot = self
            .extensions
            .lock()
            .map_err(|_| RpcError::new(-32000, AppServerErrorName::ServerOverloaded))?
            .list(ExtensionPackagesReload::Cached);
        let language_extensions =
            super::extension_packages_language_runtime::language_server_contributions(&snapshot)
                .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
        let language = self
            .language
            .lock()
            .map_err(|_| RpcError::new(-32000, AppServerErrorName::ServerOverloaded))?;
        let revision = policy.generation();
        let mut installed_tools = BTreeMap::<String, Vec<_>>::new();
        for tool in self.plugin_tools().values() {
            if let Some(id) = &tool.installation_id
                && let Some(connected) = tool.connected_tool()
            {
                installed_tools
                    .entry(id.clone())
                    .or_default()
                    .push(Self::tool_dto(connected.summary(policy)));
            }
        }
        Ok(ExtensionsBuiltInProvidersResult {
            revision,
            installed_tools: (!installed_tools.is_empty()).then_some(installed_tools),
            can_change_enablement: connection.allows_product_host_capabilities(),
            providers: self
                .built_in_extension_runtimes
                .iter()
                .map(|runtime| ExtensionsBuiltInProviderDto {
                    id: runtime.id().into(),
                    connector_id: self
                        .apps
                        .get(runtime.id())
                        .and_then(RegisteredApp::remote)
                        .map(|connector| connector.id().to_owned()),
                    enabled: policy.is_extension_enabled(runtime.id()),
                    running: runtime.is_running(),
                    tools: self
                        .apps
                        .get(runtime.id())
                        .and_then(|app| self.provider_tools(app, policy)),
                })
                .chain(
                    self.extension_hosts
                        .iter()
                        .flat_map(|runtime| runtime.product_extension_states())
                        .map(|(id, running)| ExtensionsBuiltInProviderDto {
                            connector_id: None,
                            tools: None,
                            enabled: policy.is_extension_enabled(&id),
                            id,
                            running,
                        }),
                )
                .chain(language_extensions.into_iter().map(|(id, servers)| {
                    ExtensionsBuiltInProviderDto {
                        connector_id: None,
                        enabled: policy.is_extension_enabled(&id),
                        tools: None,
                        running: servers
                            .iter()
                            .any(|server| language.server_running(&server.id)),
                        id,
                    }
                }))
                .collect(),
        })
    }

    pub(super) fn extension_packages_editor_extensions(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        result(&self.editor_extension_policy_snapshot()?)
    }

    pub(super) async fn extension_packages_set_editor_extension_policy(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsEditorExtensionPolicyActionDto as Action;
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsEditorExtensionPolicyParams;
        use ash_core_plugins::EditorExtensionPolicyAction as PolicyAction;
        use ash_core_plugins::EditorExtensionPolicyError;
        let params: ExtensionsEditorExtensionPolicyParams = decode(params)?;
        {
            let _change = self.updates.lock_extension_packages_change();
            let policy = self
                .editor_extension_policy
                .as_ref()
                .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
            let manager = self
                .plugins_manager
                .as_ref()
                .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
            let installed = manager
                .list_installed(ListInstalledRequest {})
                .map_err(extension_packages_error)?
                .into_iter()
                .find(|package| {
                    package.installation_id == params.installation_id
                        && package.package.digest == params.package_digest
                })
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
            let source = self
                .editor_extension_policy_sources()?
                .into_iter()
                .find(|source| *source.package() == installed.package)
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
            let executable_admitted =
                crate::extension_packages_editor_extensions::product_runtime_extension_id(&source)
                    .is_ok_and(|id| id.is_some());
            let javascript_admitted = source.kind()
                == ash_core_plugins::CapabilityKind::EditorExtension
                && ash_external_ext::ProductNodeLauncher::supports_platform()
                && crate::extension_packages_editor_extensions::javascript_entrypoint(&source)
                    .is_ok_and(|entry| entry.is_some());
            if matches!(params.action, Action::Grant)
                && !executable_admitted
                && !javascript_admitted
            {
                return Err(extension_packages_error(ExtensionsClientError::business(
                    ExtensionsErrorCode::PackageIncompatible,
                    "This extension has no admitted JavaScript entry on this platform",
                    false,
                )));
            }
            let action = match params.action {
                Action::Enable => PolicyAction::Enable,
                Action::Disable => PolicyAction::Disable,
                Action::Grant => PolicyAction::Grant,
                Action::Revoke => PolicyAction::Revoke,
            };
            policy
                .set(
                    source.package(),
                    source.capability(),
                    action,
                    params.expected_revision,
                )
                .map_err(|error| match error {
                    EditorExtensionPolicyError::RevisionConflict => {
                        RpcError::new(-32041, AppServerErrorName::PluginRevisionConflict)
                    }
                    EditorExtensionPolicyError::InvalidBinding => {
                        RpcError::new(-32602, AppServerErrorName::InvalidParams)
                    }
                    EditorExtensionPolicyError::Storage => {
                        RpcError::new(-32042, AppServerErrorName::PluginOperationFailed)
                    }
                })?;
        }
        if let Some(runtime) = &self.extension_hosts {
            runtime
                .reconcile(super::extension_host_runtime::ExtensionHostReconcileMode::Refresh)
                .await
                .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
        }
        // Executable consent also controls trusted renderer contributions. Retire the
        // catalog generation after revocation before reporting the committed policy.
        self.reconcile_extension_packages_consumers();
        self.updates.publish_extension_packages_changed();
        result(&self.editor_extension_policy_snapshot()?)
    }

    fn editor_extension_policy_snapshot(
        &self,
    ) -> Result<
        ash_app_server_protocol::protocol::extension_packages::ExtensionsEditorExtensionsResult,
        RpcError,
    > {
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsEditorExecutionKindDto;
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsEditorExtensionPolicyDto;
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsEditorExtensionsResult;
        let policy = self
            .editor_extension_policy
            .as_ref()
            .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
        let manager = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
        let installed = manager
            .list_installed(ListInstalledRequest {})
            .map_err(extension_packages_error)?;
        let sources = self.editor_extension_policy_sources()?;
        let mut extensions = Vec::new();
        for source in sources {
            let Some(package) = installed
                .iter()
                .find(|package| package.package == *source.package())
            else {
                continue;
            };
            if extensions
                .iter()
                .any(|extension: &ExtensionsEditorExtensionPolicyDto| {
                    extension.installation_id == package.installation_id
                })
            {
                continue;
            }
            let state = policy.snapshot(source.package(), source.capability());
            let (entrypoint, execution_kind) = if source.kind()
                == ash_core_plugins::CapabilityKind::EditorExtension
                && ash_external_ext::ProductNodeLauncher::supports_platform()
            {
                let entry =
                    crate::extension_packages_editor_extensions::javascript_entrypoint(&source)
                        .ok()
                        .flatten();
                let kind = entry
                    .as_ref()
                    .map(|_| ExtensionsEditorExecutionKindDto::Node);
                (entry, kind)
            } else if crate::extension_packages_editor_extensions::product_runtime_extension_id(
                &source,
            )
            .is_ok_and(|id| id.is_some())
            {
                (
                    Some(source.relative_path().into()),
                    Some(ExtensionsEditorExecutionKindDto::Native),
                )
            } else {
                (None, None)
            };
            extensions.push(ExtensionsEditorExtensionPolicyDto {
                installation_id: package.installation_id.clone(),
                package: extension_packages_projection::package_ref(source.package().clone()),
                entrypoint,
                execution_kind,
                enabled: state.enabled,
                granted: state.granted,
            });
        }
        Ok(ExtensionsEditorExtensionsResult {
            revision: policy.generation(),
            extensions,
        })
    }

    fn editor_extension_policy_sources(
        &self,
    ) -> Result<Vec<ash_core_plugins::LocalCapabilitySource>, RpcError> {
        let manager = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
        let mut sources = Vec::new();
        // Select executable consent before other editor assets in a multi-capability package.
        for kind in [
            ash_core_plugins::CapabilityKind::Executable,
            ash_core_plugins::CapabilityKind::EditorExtension,
            ash_core_plugins::CapabilityKind::Language,
            ash_core_plugins::CapabilityKind::Theme,
            ash_core_plugins::CapabilityKind::Cli,
            ash_core_plugins::CapabilityKind::Mcp,
            ash_core_plugins::CapabilityKind::Connector,
        ] {
            sources.extend(
                manager
                    .local_capability_source_snapshot(kind)
                    .map_err(extension_packages_error)?.sources
                    .into_iter()
                    .filter(|source| kind != ash_core_plugins::CapabilityKind::Executable
                        || crate::extension_packages_editor_extensions::product_runtime_extension_id(source)
                            .is_ok_and(|id| id.is_some())),
            );
        }
        Ok(sources)
    }

    pub(super) fn extension_packages_lookup(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ExtensionsLookupParams = decode(params)?;
        let found = self
            .plugin_packages()?
            .lookup(&params.package_ids)
            .map_err(extension_packages_error)?;
        result(&extension_packages_projection::search_result(found))
    }

    pub(super) fn extension_packages_search(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ExtensionsSearchParams = decode(params)?;
        let found = self
            .plugin_packages()?
            .search(SearchPackagesRequest {
                query: params.query,
                force_refresh: params.force_refresh.unwrap_or_default(),
                package_type: params.package_type,
                capability_kind: params
                    .capability_kind
                    .map(extension_packages_projection::domain_capability_kind),
                language_id: params.language_id,
                limit: params.limit.map(|limit| limit as usize),
            })
            .map_err(extension_packages_error)?;
        result(&extension_packages_projection::search_result(found))
    }

    pub(super) fn extension_recommendations_environment(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        result(&super::extension_recommendations::environment())
    }

    pub(super) fn extension_packages_icon(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::extension_packages::ExtensionsIconParams =
            decode(params)?;
        let icon = self
            .plugin_packages()?
            .icon(&params.package_id, &params.version)
            .map_err(extension_packages_error)?;
        result(&icon.map(extension_packages_projection::resource_content))
    }

    pub(super) fn extension_packages_get(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ExtensionsGetParams = decode(params)?;
        let details = self
            .plugin_packages()?
            .get(GetPackageRequest {
                force_refresh: params.force_refresh.unwrap_or_default(),
                package_id: params.package_id,
                version: params.version,
            })
            .map_err(extension_packages_error)?;
        result(&extension_packages_projection::package_details(details))
    }

    pub(super) fn extension_packages_search_page(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::extension_packages::ExtensionsSearchPageParams = decode(params)?;
        let found = self
            .plugin_packages()?
            .search_page(ash_core_plugins::SearchPackagesPageRequest {
                source_id: params.source_id,
                cursor: params.cursor,
                search: SearchPackagesRequest {
                    query: params.query,
                    force_refresh: params.force_refresh.unwrap_or_default(),
                    package_type: params.package_type,
                    capability_kind: params
                        .capability_kind
                        .map(extension_packages_projection::domain_capability_kind),
                    language_id: params.language_id,
                    limit: Some(params.page_size as usize),
                },
            })
            .map_err(extension_packages_error)?;
        result(
            &ash_app_server_protocol::protocol::extension_packages::ExtensionsSearchPageResult {
                packages: found
                    .packages
                    .into_iter()
                    .map(extension_packages_projection::package_summary)
                    .collect(),
                total: found.total as u64,
                next_cursor: found.next_cursor,
            },
        )
    }

    pub(super) fn extension_packages_download(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ExtensionsDownloadParams = decode(params)?;
        let artifact = self
            .plugin_packages()?
            .download(DownloadPackageRequest {
                package_id: params.package_id,
                version: params.version,
            })
            .map_err(extension_packages_error)?;
        result(&extension_packages_projection::artifact_handle(artifact))
    }

    pub(super) fn install_offline(
        &self,
        archive: ash_core_plugins::PluginArchive,
    ) -> Result<ash_core_plugins::InstalledPackage, RpcError> {
        let _change = self.updates.lock_extension_packages_change();
        let installed = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?
            .install_offline(archive)
            .map_err(extension_packages_error)?;
        self.reconcile_extension_packages_consumers();
        self.publish_committed_extension_packages_change();
        Ok(installed)
    }

    pub(super) fn extension_packages_install(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ExtensionsInstallParams = decode(params)?;
        let _change = self.updates.lock_extension_packages_change();
        let installed = self
            .plugin_packages()?
            .install(InstallPackageRequest {
                package_id: params.package_id,
                version: params.version,
            })
            .map_err(extension_packages_error)?;
        self.reconcile_extension_packages_consumers();
        self.publish_committed_extension_packages_change();
        result(&extension_packages_projection::installed_package(installed))
    }

    pub(super) fn extension_packages_update(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ExtensionsUpdateParams = decode(params)?;
        let _change = self.updates.lock_extension_packages_change();
        let installed = self
            .plugin_packages()?
            .update(UpdatePackageRequest {
                installation_id: params.installation_id,
                version: params.version,
            })
            .map_err(extension_packages_error)?;
        self.reconcile_extension_packages_consumers();
        self.publish_committed_extension_packages_change();
        result(&extension_packages_projection::installed_package(installed))
    }

    pub(super) fn extension_packages_uninstall(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ExtensionsUninstallParams = decode(params)?;
        let _change = self.updates.lock_extension_packages_change();
        self.plugin_packages()?
            .uninstall(UninstallPackageRequest {
                installation_id: params.installation_id,
                mode: match params.mode {
                    ExtensionsUninstallModeDto::IfUnused => UninstallMode::IfUnused,
                    ExtensionsUninstallModeDto::WhenUnused => UninstallMode::WhenUnused,
                },
            })
            .map_err(extension_packages_error)?;
        self.reconcile_extension_packages_consumers();
        self.publish_committed_extension_packages_change();
        result(&())
    }

    pub(super) fn extension_packages_list_installed(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let packages = self
            .plugin_packages()?
            .list_installed(ListInstalledRequest {})
            .map_err(extension_packages_error)?
            .into_iter()
            .map(extension_packages_projection::installed_package)
            .collect();
        result(&ExtensionsListInstalledResult {
            instance_id: self.updates.extension_packages_instance_id().to_owned(),
            generation: self.updates.extension_packages_generation(),
            packages,
        })
    }

    pub(super) fn extension_packages_acquire_capability(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ExtensionsAcquireCapabilityParams = decode(params)?;
        let acquired = self
            .plugin_packages()?
            .acquire_capability(AcquireCapabilityRequest {
                capability: CapabilityRef {
                    id: params.capability.id,
                },
            })
            .map_err(extension_packages_error)?;
        connection.add_extension_packages_lease(acquired.lease.id.clone());
        result(&extension_packages_projection::acquired_capability(
            acquired,
        ))
    }

    pub(super) fn extension_packages_release_capability(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ExtensionsReleaseCapabilityParams = decode(params)?;
        require_owned_lease(connection, &params.lease_id)?;
        let _change = self.updates.lock_extension_packages_change();
        let outcome = self
            .plugin_packages()?
            .release_capability(ReleaseCapabilityRequest {
                lease_id: params.lease_id.clone(),
            })
            .map_err(extension_packages_error)?;
        connection.remove_extension_packages_lease(&params.lease_id);
        self.reconcile_released_extension_packages_capability(outcome.installation_changed);
        result(&())
    }

    pub(super) fn extension_packages_open_resource(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ExtensionsOpenResourceParams = decode(params)?;
        require_owned_lease(connection, &params.lease_id)?;
        let content = self
            .plugin_packages()?
            .open_resource(OpenResourceRequest {
                lease_id: params.lease_id,
                resource: ResourceRef {
                    id: params.resource.id,
                },
            })
            .map_err(extension_packages_error)?;
        result(&extension_packages_projection::resource_content(content))
    }

    fn plugin_packages(
        &self,
    ) -> Result<&'a dyn ash_core_plugins::ExtensionPackageService, RpcError> {
        self.plugin_package_service
            .as_deref()
            .ok_or_else(|| RpcError::new(-32100, AppServerErrorName::ExtensionsUnavailable))
    }

    fn reconcile_released_extension_packages_capability(&self, installation_changed: bool) {
        if installation_changed {
            self.reconcile_extension_packages_consumers();
            self.publish_committed_extension_packages_change();
        }
    }

    fn publish_committed_extension_packages_change(&self) {
        if let Some(manager) = &self.plugins_manager {
            match manager.generation() {
                Ok(generation) => {
                    self.updates.publish_extension_packages_manager_changed(
                        manager.change_source_id(),
                        generation,
                    );
                }
                Err(error) => {
                    log::error!("failed to read committed Extensions generation: {error}");
                }
            }
        } else {
            self.updates.publish_extension_packages_changed();
        }
    }

    pub(super) fn reconcile_extension_packages_consumers(&self) {
        if let Some(skills) = &self.skills
            && let Err(error) = skills.list(SkillCatalogReload::Refresh)
        {
            log::error!("failed to reconcile Extensions Skills: {error}");
        }
        if let Ok(mut extensions) = self.extensions.lock() {
            extensions.list(ExtensionPackagesReload::Refresh);
        }
        if let Some(runtime) = &self.extension_packages_language_runtime {
            match runtime.providers() {
                Ok(providers) => {
                    if let Ok(mut language) = self.language.lock() {
                        language.set_server_providers(providers);
                    }
                }
                Err(error) => {
                    log::error!("failed to reconcile Extensions language servers: {error}");
                    if let Ok(mut language) = self.language.lock() {
                        language.set_server_providers(
                            ash_lsp_server_provider::LspServerProviders::new(),
                        );
                    }
                }
            }
        }
    }
}

fn require_owned_lease(connection: &ConnectionState, lease_id: &str) -> Result<(), RpcError> {
    if connection.owns_extension_packages_lease(lease_id) {
        Ok(())
    } else {
        Err(RpcError::new(
            -32101,
            AppServerErrorName::ExtensionsNotFound,
        ))
    }
}

pub(super) fn extension_packages_error(error: ExtensionsClientError) -> RpcError {
    let name = match error.kind() {
        ExtensionsClientErrorKind::Unavailable => AppServerErrorName::ExtensionsUnavailable,
        ExtensionsClientErrorKind::Protocol => AppServerErrorName::ExtensionsOperationFailed,
        ExtensionsClientErrorKind::Remote(code) => match code {
            ExtensionsErrorCode::PackageNotFound
            | ExtensionsErrorCode::VersionNotFound
            | ExtensionsErrorCode::CapabilityNotFound
            | ExtensionsErrorCode::LeaseNotFound
            | ExtensionsErrorCode::ResourceNotFound
            | ExtensionsErrorCode::InstallationNotFound => AppServerErrorName::ExtensionsNotFound,
            ExtensionsErrorCode::PackageUntrusted => AppServerErrorName::ExtensionsUntrusted,
            ExtensionsErrorCode::PackageIncompatible
            | ExtensionsErrorCode::CapabilityUnsupported => {
                AppServerErrorName::ExtensionsIncompatible
            }
            ExtensionsErrorCode::InstallationInUse => {
                AppServerErrorName::ExtensionsInstallationInUse
            }
            ExtensionsErrorCode::StorageUnavailable | ExtensionsErrorCode::ServiceUnavailable => {
                AppServerErrorName::ExtensionsUnavailable
            }
            ExtensionsErrorCode::InvalidRequest | ExtensionsErrorCode::MethodNotFound => {
                AppServerErrorName::ExtensionsOperationFailed
            }
        },
    };
    RpcError::new(-32101, name)
}

impl<'a> ExtensionPackagesRequestProcessor<'a> {
    pub(super) fn extension_sources(&self, params: &Value) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let manager = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| extension_packages_error(ExtensionsClientError::unavailable()))?;
        sources_result(manager.sources().map_err(extension_packages_error)?)
    }

    pub(super) fn extension_updates(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let manager = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| extension_packages_error(ExtensionsClientError::unavailable()))?;
        update_result(
            manager.updates().map_err(extension_packages_error)?,
            connection.allows_extension_source_configuration(),
        )
    }

    pub(super) fn extension_update_policy(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::extension_packages::ExtensionsSetUpdatePolicyParams = decode(params)?;
        let manager = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| extension_packages_error(ExtensionsClientError::unavailable()))?;
        let snapshot = manager
            .set_update_policy(
                ash_core_plugins::ExtensionUpdatePolicy {
                    auto_check_updates: params.policy.auto_check_updates,
                    auto_update: params.policy.auto_update,
                },
                params.expected_revision,
            )
            .map_err(extension_packages_error)?;
        update_result(snapshot, connection.allows_extension_source_configuration())
    }

    pub(super) fn extension_check_updates(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let _: EmptyParams = decode(params)?;
        let manager = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| extension_packages_error(ExtensionsClientError::unavailable()))?;
        let snapshot = manager
            .check_for_updates()
            .map_err(extension_packages_error)?;
        self.reconcile_extension_packages_consumers();
        self.publish_committed_extension_packages_change();
        update_result(snapshot, connection.allows_extension_source_configuration())
    }

    pub(super) fn extension_source_add(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::extension_packages::ExtensionsAddSourceParams = decode(params)?;
        let id = ash_utils_plugins::ExtensionSourceId::new(params.source_id)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let manager = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| extension_packages_error(ExtensionsClientError::unavailable()))?;
        sources_result(
            manager
                .add_source(
                    ash_core_plugins::AshExtensionSourceConfig {
                        id,
                        metadata_base_url: params.metadata_base_url,
                        targets_base_url: params.targets_base_url,
                        trusted_root_json: params.trusted_root_json,
                        enabled: true,
                    },
                    params.expected_revision,
                )
                .map_err(extension_packages_error)?,
        )
    }

    pub(super) fn extension_source_set_enabled(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::extension_packages::ExtensionsSetSourceEnabledParams = decode(params)?;
        let id = ash_utils_plugins::ExtensionSourceId::new(params.source_id)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let manager = self
            .plugins_manager
            .as_ref()
            .ok_or_else(|| extension_packages_error(ExtensionsClientError::unavailable()))?;
        sources_result(
            manager
                .set_source_enabled(&id, params.enabled, params.expected_revision)
                .map_err(extension_packages_error)?,
        )
    }
}

fn update_result(
    snapshot: ash_core_plugins::ExtensionUpdatesSnapshot,
    can_manage: bool,
) -> Result<Value, RpcError> {
    use ash_app_server_protocol::protocol::extension_packages::ExtensionsAvailableUpdateDto;
    use ash_app_server_protocol::protocol::extension_packages::ExtensionsUpdatePolicyDto;
    use ash_app_server_protocol::protocol::extension_packages::ExtensionsUpdatesResult;
    result(&ExtensionsUpdatesResult {
        revision: snapshot.revision,
        policy: ExtensionsUpdatePolicyDto {
            auto_check_updates: snapshot.policy.auto_check_updates,
            auto_update: snapshot.policy.auto_update,
        },
        can_manage,
        checking: snapshot.checking,
        last_checked_at: snapshot.last_checked_at,
        available: snapshot
            .available
            .into_iter()
            .map(|update| ExtensionsAvailableUpdateDto {
                installation_id: update.installation_id,
                current: extension_packages_projection::package_ref(update.current),
                available: extension_packages_projection::package_ref(update.available),
            })
            .collect(),
        updated: snapshot
            .updated
            .into_iter()
            .map(extension_packages_projection::package_ref)
            .collect(),
        failures: snapshot.failures,
    })
}

fn sources_result(snapshot: ash_core_plugins::ExtensionSourcesSnapshot) -> Result<Value, RpcError> {
    use ash_app_server_protocol::protocol::extension_packages::ExtensionRegistryKindDto;
    use ash_app_server_protocol::protocol::extension_packages::ExtensionsSourceDto;
    use ash_app_server_protocol::protocol::extension_packages::ExtensionsSourcesResult;
    result(&ExtensionsSourcesResult {
        revision: snapshot.revision,
        sources: snapshot
            .sources
            .into_iter()
            .map(|source| ExtensionsSourceDto {
                id: source.id.to_string(),
                kind: match source.kind {
                    ash_core_plugins::ExtensionRegistryKind::Ash => ExtensionRegistryKindDto::Ash,
                },
                enabled: source.enabled,
                product_owned: source.product_owned,
            })
            .collect(),
    })
}

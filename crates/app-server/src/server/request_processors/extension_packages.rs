use ash_app_server_protocol::protocol::common::EmptyParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsAcquireCapabilityParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsDownloadParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsGetParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsInstallParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsListInstalledResult;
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
use crate::github_extension::GitHubRoute;

/// Borrows only the extension packages domain services for one request.
/// Composition retains their lifetimes; this adapter cannot access other server state.
pub(super) struct ExtensionPackagesRequestProcessor<'a> {
    tool_runtime: Option<Arc<super::environment_runtime::EnvironmentToolRuntime>>,
    github_route: GitHubRoute,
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
        github_route: GitHubRoute,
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
            github_route,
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

    pub(super) fn extension_packages_set_built_in_provider_enablement(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsBuiltInProviderEnablementParams;
        let params: ExtensionsBuiltInProviderEnablementParams = decode(params)?;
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
            super::extension_packages_language_runtime::language_server_contributions(&snapshot)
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
        if let Some(runtime) = runtime {
            runtime
                .reconcile_enablement()
                .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
        }
        if let Some(runtime) = editor_runtime {
            runtime
                .reconcile(super::extension_host_runtime::ExtensionHostReconcileMode::Refresh)
                .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
        }
        self.language
            .lock()
            .map_err(|_| RpcError::new(-32000, AppServerErrorName::ServerOverloaded))?
            .reconcile_extensions(&snapshot, Some(policy))
            .map_err(|_| RpcError::new(-32042, AppServerErrorName::PluginOperationFailed))?;
        self.updates.publish_extension_packages_changed();
        result(&self.built_in_providers_snapshot(connection)?)
    }

    fn plugin_tools(&self) -> Arc<BTreeMap<String, ash_mcp_extension::PluginTool>> {
        self.tool_runtime
            .as_ref()
            .map(|runtime| runtime.plugin_tools())
            .unwrap_or_default()
    }

    fn require_tool_provider(&self, id: &str) -> Result<(), RpcError> {
        if id != crate::github_extension::ID
            || !self
                .built_in_extension_runtimes
                .iter()
                .any(|runtime| runtime.id() == id)
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        Ok(())
    }

    // Both sources use the same summary and persisted policy. Full schemas are read on demand.
    fn provider_tools(
        &self,
        id: &str,
        policy: &ash_core_plugins::EditorExtensionPolicy,
    ) -> Vec<ExtensionsProviderToolDto> {
        let permission = |name: &str, digest: &str| match policy.tool_permission(id, name, digest) {
            BuiltInToolPermission::Ask => ExtensionsToolPermission::Ask,
            BuiltInToolPermission::Allow => ExtensionsToolPermission::Allow,
            BuiltInToolPermission::Deny => ExtensionsToolPermission::Deny,
        };
        let native = (self.github_route == GitHubRoute::Account)
            .then(crate::github_extension::agent_tools::permission_tools)
            .into_iter()
            .flatten()
            .map(|(definition, read_only)| {
                let digest = definition.digest().to_string();
                ExtensionsProviderToolDto {
                    name: definition.name().to_string(),
                    title: None,
                    description: definition.description().to_owned(),
                    read_only,
                    permission: permission(definition.name().as_str(), &digest),
                    definition_digest: digest,
                }
            });
        let connected = self.plugin_tools();
        native
            .chain(
                connected
                    .values()
                    .filter(|tool| tool.plugin_id == id && tool.is_current())
                    .map(|tool| ExtensionsProviderToolDto {
                        name: tool.definition.name.to_string(),
                        title: Some(tool.title.clone()),
                        description: tool.definition.description.clone(),
                        read_only: tool.read_only,
                        permission: permission(tool.definition.name.as_str(), &tool.digest),
                        definition_digest: tool.digest.clone(),
                    }),
            )
            .collect()
    }

    pub(super) fn extension_packages_tool_details(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ExtensionsToolDetailsParams = decode(params)?;
        let invalid = || RpcError::new(-32602, AppServerErrorName::InvalidParams);
        self.require_tool_provider(&params.id)?;
        if let Some(tool) = self.plugin_tools().get(&params.tool)
            && tool.plugin_id == params.id
            && tool.is_current()
        {
            return result(&ExtensionsToolDetailsResult {
                description: tool.definition.description.clone(),
                input_schema: tool.definition.parameters.clone(),
            });
        }
        if self.github_route != GitHubRoute::Account {
            return Err(invalid());
        }
        let (definition, _) = crate::github_extension::agent_tools::permission_tools()
            .find(|(definition, _)| definition.name().as_str() == params.tool)
            .ok_or_else(invalid)?;
        let ash_tools::ToolInvocationKind::Function { input_schema } = definition.invocation()
        else {
            return Err(invalid());
        };
        result(&ExtensionsToolDetailsResult {
            description: definition.description().to_owned(),
            input_schema: input_schema.as_value().clone(),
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
        self.require_tool_provider(&params.id)?;
        let policy = self
            .editor_extension_policy
            .as_ref()
            .ok_or_else(|| RpcError::new(-32040, AppServerErrorName::PluginsUnavailable))?;
        let tools = self.provider_tools(&params.id, policy);
        if params.tools.is_empty() || params.tools.len() > tools.len() {
            return Err(invalid());
        }
        // The MCP catalog can change without a profile revision. Never grant a replacement
        // definition on the strength of a previously rendered row or batch.
        let mut matched = 0;
        for tool in tools {
            if let Some(expected) = params.tools.get(&tool.name) {
                if expected != &tool.definition_digest {
                    return Err(RpcError::new(
                        -32041,
                        AppServerErrorName::PluginRevisionConflict,
                    ));
                }
                matched += 1;
            }
        }
        if matched != params.tools.len() {
            return Err(invalid());
        }
        let permission = match params.permission {
            ExtensionsToolPermission::Ask => BuiltInToolPermission::Ask,
            ExtensionsToolPermission::Allow => BuiltInToolPermission::Allow,
            ExtensionsToolPermission::Deny => BuiltInToolPermission::Deny,
        };
        policy
            .set_tool_permission(
                &params.id,
                &params.tools,
                permission,
                params.expected_revision,
            )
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
        Ok(ExtensionsBuiltInProvidersResult {
            revision: policy.generation(),
            can_change_enablement: connection.allows_product_host_capabilities(),
            providers: self
                .built_in_extension_runtimes
                .iter()
                .map(|runtime| ExtensionsBuiltInProviderDto {
                    id: runtime.id().into(),
                    connector_id: self
                        .github_route
                        .connector_id()
                        .filter(|_| runtime.id() == crate::github_extension::ID)
                        .map(str::to_owned),
                    enabled: policy.is_extension_enabled(runtime.id()),
                    running: runtime.is_running(),
                    tools: (runtime.id() == crate::github_extension::ID)
                        .then(|| self.provider_tools(runtime.id(), policy)),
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

    pub(super) fn extension_packages_set_editor_extension_policy(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsEditorExtensionPolicyActionDto as Action;
        use ash_app_server_protocol::protocol::extension_packages::ExtensionsEditorExtensionPolicyParams;
        use ash_core_plugins::EditorExtensionPolicyAction as PolicyAction;
        use ash_core_plugins::EditorExtensionPolicyError;
        let params: ExtensionsEditorExtensionPolicyParams = decode(params)?;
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
        if matches!(params.action, Action::Grant) && !executable_admitted && !javascript_admitted {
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
        if let Some(runtime) = &self.extension_hosts {
            runtime
                .reconcile(super::extension_host_runtime::ExtensionHostReconcileMode::Refresh)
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

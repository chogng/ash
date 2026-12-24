use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;

use ash_app_server_protocol::protocol::agent::AgentToolCapabilityDto;
use ash_app_server_protocol::protocol::agent::ToolAuthorityDto;
use ash_app_server_protocol::protocol::agent::ToolExposureDto;
use ash_app_server_protocol::protocol::agent::ToolSourceDto;
use ash_core::ToolService;
use ash_mcp_extension::McpToolComposition;
use ash_protocol::ToolDefinition as ProtocolToolDefinition;
use ash_protocol::ToolName;
use ash_protocol::ToolSourceProvenance;
use ash_tools::ProtocolToolAdapterError;
use ash_tools::TOOL_SEARCH_TOOL_NAME;
use ash_tools::ToolDefinition;
use ash_tools::ToolExposure;
use ash_tools::ToolInvocationKind;
use ash_tools::ToolLoading;
use ash_tools::ToolRegistryBuilder;
use ash_tools::ToolRegistryGeneration;
use ash_tools::ToolRegistryRegistration;
use ash_tools::ToolRegistrySnapshot;
use ash_tools::ToolRuntimeKey;
use ash_tools::ToolSearchMetadata;
use ash_tools::from_protocol_tool_definition;
use core_api::ActionPolicyService;

use executor::ToolExecutorReviewer;
use executor::ToolExecutorRuntime;

mod artifact_scope;
pub(crate) use artifact_scope::ArtifactScope;
pub(crate) mod executor;
mod file_tools;
mod mcp_exposure;
mod policy;
mod reloadable;
mod router;
pub(crate) mod search;

use crate::github_extension::agent_tools as github_tools;
pub(crate) use file_tools::file_policy_rules as plugin_file_policy_rules;
use mcp_exposure::McpMetaToolService;
use mcp_exposure::should_defer_mcp_catalog;
use policy::ToolPolicyRouter;
pub(crate) use reloadable::ReloadableTools;
use router::ToolRoute;
use router::ToolRouter;
use search::ToolSearchOptions;
use search::ToolSearchRuntime;
use search::tool_search_definition;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ToolSourceKind {
    Environment,
    Application,
    Dynamic,
    Extension,
    Host,
    Local,
    Mcp,
}

impl ToolSourceKind {
    fn runtime_namespace(self) -> &'static str {
        match self {
            Self::Environment => "environment",
            Self::Application => "application",
            Self::Dynamic => "dynamic",
            Self::Extension => "extension",
            Self::Host => "host",
            Self::Local => "local",
            Self::Mcp => "mcp",
        }
    }

    fn search_label(self) -> &'static str {
        match self {
            Self::Environment => "execution environment",
            Self::Application => "Ash application tool",
            Self::Dynamic => "client-hosted dynamic tool",
            Self::Extension => "host-installed extension tool",
            Self::Host => "product-hosted capability",
            Self::Local => "built-in directory tool",
            Self::Mcp => "MCP external tool",
        }
    }

    fn source_provenance(self, name: &ToolName) -> ToolSourceProvenance {
        match self {
            Self::Application => ToolSourceProvenance::Product {
                component: "ash-app-tools".into(),
            },
            Self::Environment => ToolSourceProvenance::Product {
                component: "ash-app-server/execution-environment".into(),
            },
            Self::Dynamic => ToolSourceProvenance::Dynamic {
                name: name.to_string(),
            },
            Self::Extension => ToolSourceProvenance::Extension {
                id: name.to_string(),
            },
            Self::Host => ToolSourceProvenance::Product {
                component: "ash-app-server/browser-host".into(),
            },
            Self::Local => ToolSourceProvenance::Product {
                component: "ash-app-server".into(),
            },
            Self::Mcp => ToolSourceProvenance::Mcp {
                server_id: "registry-projected".into(),
                remote_name: name.to_string(),
                catalog_generation: 0,
                connection_generation: 0,
            },
        }
    }
}

#[derive(Clone)]
pub(crate) struct ToolSource {
    kind: ToolSourceKind,
    contributions: Vec<ToolContribution>,
    mcp_catalog: Option<Arc<McpMetaToolService>>,
    pub(crate) mcp_runtime: Option<Arc<McpToolComposition>>,
    policy: Arc<dyn ActionPolicyService>,
    pub(crate) plugin_files: Option<Arc<dyn crate::local_tools::PluginFileAccess>>,
    pub(crate) command_terminals: Option<Arc<dyn crate::local_tools::CommandTerminalService>>,
}

impl ToolSource {
    pub(crate) fn environment(
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Result<Self, ToolCompositionError> {
        Self::from_service(
            ToolSourceKind::Environment,
            ToolExposure::Direct,
            tools,
            policy,
        )
    }

    pub(crate) fn application(
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Result<Self, ToolCompositionError> {
        Self::from_service(
            ToolSourceKind::Application,
            ToolExposure::Direct,
            tools,
            policy,
        )
    }

    pub(crate) fn host(
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Result<Self, ToolCompositionError> {
        Self::from_service(ToolSourceKind::Host, ToolExposure::Direct, tools, policy)
    }

    pub(crate) fn dynamic(composition: crate::dynamic_tools::DynamicToolComposition) -> Self {
        let kind = ToolSourceKind::Dynamic;
        let search =
            ToolSearchMetadata::new(kind.search_label()).expect("static dynamic tool search label");
        let contributions = composition
            .definitions
            .iter()
            .cloned()
            .map(|definition| {
                ToolContribution::service(
                    Arc::clone(&composition.tools),
                    definition,
                    ToolExposure::Direct,
                    search.clone(),
                )
            })
            .collect();
        Self {
            kind,
            contributions,
            mcp_catalog: None,
            mcp_runtime: None,
            policy: composition.policy,
            plugin_files: None,
            command_terminals: None,
        }
    }

    pub(crate) fn extension(
        executors: Vec<Arc<dyn ash_tools::ToolExecutor>>,
        environment_id: ash_tools::EnvironmentId,
        reviewer: Arc<dyn ToolExecutorReviewer>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Self {
        let mut source = Self {
            kind: ToolSourceKind::Extension,
            contributions: Vec::new(),
            mcp_catalog: None,
            mcp_runtime: None,
            policy,
            plugin_files: None,
            command_terminals: None,
        };
        for executor in executors {
            source = source.with_executor(executor, environment_id.clone(), Arc::clone(&reviewer));
        }
        source
    }

    pub(crate) fn local(
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Result<Self, ToolCompositionError> {
        Self::from_service(ToolSourceKind::Local, ToolExposure::Direct, tools, policy)
    }

    #[cfg(test)]
    pub(crate) fn mcp(
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Result<Self, ToolCompositionError> {
        Self::mcp_projection(tools, policy, None)
    }

    fn mcp_projection(
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
        runtime: Option<&McpToolComposition>,
    ) -> Result<Self, ToolCompositionError> {
        // A hosted operation must never be invocable as an unmediated call_mcp_tool.
        let hosted = |name: &ToolName| {
            runtime.is_some_and(|mcp| file_tools::permission(mcp, name).is_some())
        };
        let definitions = tools
            .definitions()
            .into_iter()
            .filter(|tool| !hosted(&tool.name))
            .collect::<Vec<_>>();
        let mut source = if should_defer_mcp_catalog(&definitions) {
            let catalog = Arc::new(McpMetaToolService::new(Arc::clone(&tools), &definitions));
            let mut source = Self::from_service(
                ToolSourceKind::Mcp,
                ToolExposure::Direct,
                catalog.clone(),
                policy,
            )?;
            source.mcp_catalog = Some(catalog);
            source
        } else {
            Self::from_service(
                ToolSourceKind::Mcp,
                ToolExposure::Direct,
                Arc::clone(&tools),
                policy,
            )?
        };
        let search = ToolSearchMetadata::new(ToolSourceKind::Mcp.search_label())
            .expect("static MCP search label");
        if source.mcp_catalog.is_some() {
            for definition in &definitions {
                source.contributions.push(ToolContribution::from_service(
                    Arc::clone(&tools),
                    definition,
                    ToolExposure::Deferred,
                    search.clone(),
                )?);
            }
        }
        // Session-bound MCP operations must be callable directly even when the general
        // catalog uses search. Never index them in the shared MCP discovery bridge.
        for definition in tools.conditional_tool_definitions() {
            source.contributions.push(ToolContribution::from_service(
                Arc::clone(&tools),
                &definition,
                ToolExposure::DirectModelOnly,
                search.clone(),
            )?);
        }
        let exposed_names = source
            .contributions
            .iter()
            .map(|tool| tool.definition.name().clone())
            .collect::<BTreeSet<_>>();
        for definition in tools
            .app_tool_definitions()
            .into_iter()
            .filter(|definition| !exposed_names.contains(&definition.name))
        {
            source.contributions.push(ToolContribution::from_service(
                Arc::clone(&tools),
                &definition,
                ToolExposure::Hidden,
                search.clone(),
            )?);
        }
        source
            .contributions
            .retain(|tool| !hosted(tool.definition.name()));
        for contribution in &mut source.contributions {
            if contribution.tool_set.is_some_and(|id| {
                id == github_tools::ISSUE_TOOL_SET || crate::ash_apps::CATALOG.reserved_tool_set(id)
            }) {
                contribution.tool_set = None;
            }
        }
        Ok(source)
    }

    pub(crate) fn from_mcp(
        composition: impl Into<Arc<McpToolComposition>>,
    ) -> Result<Self, ToolCompositionError> {
        let composition = composition.into();
        let mut source = Self::mcp_projection(
            Arc::clone(&composition.tools),
            Arc::clone(&composition.policy),
            Some(&composition),
        )?;
        for contribution in &mut source.contributions {
            if contribution.exposure != ToolExposure::Hidden
                && mcp_exposure::is_github_issue_tool(
                    &contribution.source_chain,
                    &composition.status,
                )
            {
                contribution.tool_set = Some(github_tools::ISSUE_TOOL_SET);
            }
        }
        source.mcp_runtime = Some(composition);
        Ok(source)
    }

    fn from_service(
        kind: ToolSourceKind,
        exposure: ToolExposure,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Result<Self, ToolCompositionError> {
        Self {
            kind,
            contributions: Vec::new(),
            mcp_catalog: None,
            mcp_runtime: None,
            policy,
            plugin_files: None,
            command_terminals: None,
        }
        .with_service(tools, exposure)
    }

    pub(crate) fn with_service(
        mut self,
        tools: Arc<dyn ToolService>,
        exposure: ToolExposure,
    ) -> Result<Self, ToolCompositionError> {
        let search = ToolSearchMetadata::new(self.kind.search_label())
            .expect("static App Server tool search metadata is valid");
        for definition in tools.definitions() {
            self.contributions.push(ToolContribution::from_service(
                Arc::clone(&tools),
                &definition,
                exposure,
                search.clone(),
            )?);
        }
        Ok(self)
    }

    pub(crate) fn with_executor(
        mut self,
        executor: Arc<dyn ash_tools::ToolExecutor>,
        environment_id: ash_tools::EnvironmentId,
        reviewer: Arc<dyn ToolExecutorReviewer>,
    ) -> Self {
        let definition = executor.definition();
        let runtime = Arc::new(ToolExecutorRuntime::new(executor, environment_id, reviewer));
        let contribution = ToolContribution {
            category: runtime.executor().category(),
            tool_set: runtime.executor().tool_set(),
            source_chain: vec![self.kind.source_provenance(definition.name())],
            definition,
            exposure: runtime.executor().exposure(),
            search: ToolSearchMetadata::new(self.kind.search_label())
                .expect("static App Server tool search metadata is valid"),
            runtime: ToolRoute::Executor(runtime),
        };
        self.contributions.push(contribution);
        self
    }

    #[cfg(test)]
    /// Overrides how one named tool enters the model catalog without changing its runtime source.
    pub(crate) fn with_tool_exposure(
        mut self,
        name: &ToolName,
        exposure: ToolExposure,
    ) -> Result<Self, ToolCompositionError> {
        let contribution = self
            .contributions
            .iter_mut()
            .find(|contribution| contribution.definition.name() == name)
            .ok_or_else(|| {
                ToolCompositionError(format!(
                    "cannot set exposure for unavailable tool contribution: {name}"
                ))
            })?;
        let loading = loading_for_exposure(exposure);
        match &contribution.runtime {
            ToolRoute::Service(_) => contribution.definition.set_loading(loading),
            ToolRoute::Executor(_) => {
                let declared = contribution.definition.loading();
                if declared != loading {
                    return Err(ToolCompositionError(format!(
                        "executable tool {name} declares {declared:?} loading and cannot use {exposure:?} exposure"
                    )));
                }
            }
        }
        contribution.exposure = exposure;
        Ok(self)
    }
}

#[derive(Clone)]
struct ToolContribution {
    tool_set: Option<&'static str>,
    category: Option<ash_protocol::ToolCategory>,
    definition: ToolDefinition,
    exposure: ToolExposure,
    search: ToolSearchMetadata,
    runtime: ToolRoute,
    source_chain: Vec<ToolSourceProvenance>,
}

impl ToolContribution {
    fn from_service(
        tools: Arc<dyn ToolService>,
        definition: &ProtocolToolDefinition,
        exposure: ToolExposure,
        search: ToolSearchMetadata,
    ) -> Result<Self, ToolCompositionError> {
        let definition = from_protocol_tool_definition(definition, loading_for_exposure(exposure))
            .map_err(|error| {
                ToolCompositionError(format!(
                    "could not validate model tool '{}': {error}",
                    definition.name
                ))
            })?;
        Ok(Self::service(tools, definition, exposure, search))
    }

    fn service(
        tools: Arc<dyn ToolService>,
        definition: ToolDefinition,
        exposure: ToolExposure,
        search: ToolSearchMetadata,
    ) -> Self {
        let name = definition.name();
        Self {
            category: tools.tool_category(name),
            tool_set: tools.tool_set(name),
            source_chain: tools.source_provenance(name),
            definition,
            exposure,
            search,
            runtime: ToolRoute::Service(tools),
        }
    }
}

pub(crate) struct ToolGeneration {
    documents: ash_mcp_extension::McpChatProviders,
    pub(crate) tools: Arc<ToolRouter>,
    pub(crate) policy: Arc<dyn ActionPolicyService>,
    catalog: Vec<AgentToolCapabilityDto>,
}

#[cfg(test)]
pub(crate) fn compose_test_tools(
    sources: Vec<ToolSource>,
) -> Result<Option<ToolGeneration>, ToolCompositionError> {
    compose_test_tools_at_generation(sources, ToolRegistryGeneration::new(1))
}

#[cfg(test)]
pub(crate) fn compose_test_tools_at_generation(
    sources: Vec<ToolSource>,
    registry_generation: ToolRegistryGeneration,
) -> Result<Option<ToolGeneration>, ToolCompositionError> {
    compose_tool_generation(sources, registry_generation, ToolSearchOptions::default())
}

pub(crate) fn compose_tool_generation(
    sources: Vec<ToolSource>,
    registry_generation: ToolRegistryGeneration,
    search_options: ToolSearchOptions,
) -> Result<Option<ToolGeneration>, ToolCompositionError> {
    if sources.is_empty() {
        return Ok(None);
    }
    let mut definitions = Vec::new();
    let mut mcp_catalog = None;
    let mut mcp_runtime = None;
    let mut names = BTreeSet::new();
    let mut local_policy = None;
    let mut mcp_policy = None;
    let mut dynamic_policy = None;
    let mut extension_policy = None;
    let mut host_policies = BTreeMap::new();
    let mut application_policy = None;
    let mut environment_policy = None;
    let file_host = sources.iter().find_map(|source| {
        source
            .plugin_files
            .clone()
            .map(|files| (files, source.policy.clone()))
    });
    for (source_index, mut source) in sources.into_iter().enumerate() {
        if let Some((files, policy)) = &file_host
            && let Some(runtime) = &source.mcp_runtime
            && let Some(service) = file_tools::Service::bind(runtime, files.clone(), policy.clone())
        {
            source.policy = service.clone();
            source = source.with_service(service, ToolExposure::Direct)?;
        }
        for contribution in source.contributions {
            if !names.insert(contribution.definition.name().clone()) {
                return Err(ToolCompositionError(format!(
                    "duplicate model tool name during App Server composition: {}",
                    contribution.definition.name()
                )));
            }
            definitions.push(CollectedToolDefinition {
                contribution,
                kind: source.kind,
                source_index,
            });
        }
        match source.kind {
            ToolSourceKind::Application if application_policy.is_none() => {
                application_policy = Some(Arc::clone(&source.policy));
            }
            ToolSourceKind::Application => {
                return Err(ToolCompositionError(
                    "multiple application tool policy ports".into(),
                ));
            }
            ToolSourceKind::Environment if environment_policy.is_none() => {
                environment_policy = Some(Arc::clone(&source.policy));
            }
            ToolSourceKind::Environment => {
                return Err(ToolCompositionError(
                    "multiple execution environment ports".into(),
                ));
            }
            ToolSourceKind::Dynamic if dynamic_policy.is_none() => {
                dynamic_policy = Some(Arc::clone(&source.policy));
            }
            ToolSourceKind::Extension if extension_policy.is_none() => {
                extension_policy = Some(Arc::clone(&source.policy));
            }
            ToolSourceKind::Host => {
                let revision = source.policy.revision();
                if host_policies
                    .insert(revision.clone(), source.policy)
                    .is_some()
                {
                    return Err(ToolCompositionError(format!(
                        "duplicate product-hosted action policy revision: {revision}"
                    )));
                }
            }
            ToolSourceKind::Local if local_policy.is_none() => {
                local_policy = Some(Arc::clone(&source.policy));
            }
            ToolSourceKind::Mcp if mcp_policy.is_none() => {
                mcp_policy = Some(Arc::clone(&source.policy));
                mcp_catalog = source.mcp_catalog;
                mcp_runtime = source.mcp_runtime;
            }
            ToolSourceKind::Dynamic => {
                return Err(ToolCompositionError(
                    "multiple dynamic tool policy ports are not supported".into(),
                ));
            }
            ToolSourceKind::Extension => {
                return Err(ToolCompositionError(
                    "multiple extension tool policy ports are not supported".into(),
                ));
            }
            ToolSourceKind::Local => {
                return Err(ToolCompositionError(
                    "multiple local policy ports are not supported".into(),
                ));
            }
            ToolSourceKind::Mcp => {
                return Err(ToolCompositionError(
                    "multiple MCP policy ports are not supported".into(),
                ));
            }
        }
    }
    let mut catalog = definitions
        .iter()
        .map(|collected| AgentToolCapabilityDto {
            category: collected.contribution.category,
            name: collected.contribution.definition.name().to_string(),
            description: collected.contribution.definition.description().to_owned(),
            source: match collected.kind {
                ToolSourceKind::Environment => ToolSourceDto::Environment,
                ToolSourceKind::Dynamic => ToolSourceDto::Dynamic,
                ToolSourceKind::Extension => ToolSourceDto::Extension,
                ToolSourceKind::Host | ToolSourceKind::Application => ToolSourceDto::Host,
                ToolSourceKind::Local => ToolSourceDto::Local,
                ToolSourceKind::Mcp => ToolSourceDto::Mcp,
            },
            source_chain: tool_source_chain(collected),
            exposure: match collected.contribution.exposure {
                ToolExposure::Direct => ToolExposureDto::Direct,
                ToolExposure::Deferred => ToolExposureDto::Deferred,
                ToolExposure::DirectModelOnly => ToolExposureDto::ModelOnly,
                ToolExposure::Hidden => ToolExposureDto::Hidden,
            },
            authority: tool_authority(collected, mcp_runtime.as_deref()),
        })
        .collect::<Vec<_>>();
    let mut tool_sets = BTreeMap::<String, Vec<ToolName>>::new();
    for collected in &definitions {
        let name = collected.contribution.definition.name();
        if collected.kind == ToolSourceKind::Mcp
            && collected.contribution.exposure != ToolExposure::Hidden
            && let Some(set) = mcp_runtime.as_ref().and_then(|runtime| {
                crate::ash_apps::CATALOG.mcp_tool_set(
                    runtime
                        .plugin_tools
                        .get(name.as_str())
                        .filter(|tool| tool.installation_id.is_none())
                        .map(|tool| tool.binding.app_id.as_str()),
                    &runtime.package_tool_sets,
                    &collected.contribution.source_chain,
                )
            })
        {
            tool_sets
                .entry(set.to_owned())
                .or_default()
                .push(name.clone());
        }
        if let Some(id) = collected.contribution.tool_set {
            // Only MCP membership verified in from_mcp can declare this reserved set.
            if id == github_tools::ISSUE_TOOL_SET && collected.kind != ToolSourceKind::Mcp {
                continue;
            }
            tool_sets.entry(id.into()).or_default().push(name.clone());
            if id == github_tools::TOOL_SET
                && collected.kind == ToolSourceKind::Extension
                && github_tools::is_issue_tool(name)
            {
                tool_sets
                    .entry(github_tools::ISSUE_TOOL_SET.into())
                    .or_default()
                    .push(name.clone());
            }
        }
    }
    let tool_sets = tool_sets
        .into_iter()
        .map(|(id, tools)| ash_protocol::ToolSetDefinition { id, tools })
        .collect();
    let mut definition_names = definitions
        .iter()
        .map(|collected| {
            let definition = &collected.contribution.definition;
            match definition.invocation() {
                ToolInvocationKind::Function { .. } => Ok(definition.name().clone()),
                ToolInvocationKind::Freeform { .. } => Err(ToolCompositionError(format!(
                    "could not project executable tool '{}': {}",
                    definition.name(),
                    ProtocolToolAdapterError::FreeformToolsUnsupported,
                ))),
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    let search_definition = definitions
        .iter()
        .any(|tool| tool.contribution.exposure == ToolExposure::Deferred)
        .then(tool_search_definition);
    let (registry, mut routes) =
        build_registry(registry_generation, definitions, search_definition.as_ref())?;
    let search = search_definition.map(|definition| {
        Arc::new(ToolSearchRuntime::new(
            Arc::clone(&registry),
            definition,
            &search_options,
        ))
    });
    if let Some(search) = &search {
        let name = &search.definition.name;
        let entry = registry
            .resolve(name)
            .expect("registered discovery control");
        definition_names.push(name.clone());
        routes.insert(
            entry.binding().runtime_key().clone(),
            ToolRoute::Service(search.clone()),
        );
        catalog.push(AgentToolCapabilityDto {
            category: Some(ash_protocol::ToolCategory::Search),
            name: name.to_string(),
            description: entry.definition().description().to_owned(),
            source: ToolSourceDto::Host,
            source_chain: vec![ToolSourceProvenance::Product {
                component: "tool-search".into(),
            }],
            exposure: ToolExposureDto::Direct,
            authority: ToolAuthorityDto::ProductService,
        });
    }
    let definition_order = definition_names
        .iter()
        .map(|name| {
            registry
                .position(name)
                .expect("registry contains every contribution")
        })
        .collect();
    let categories = catalog
        .iter()
        .map(|tool| {
            (
                ToolName::new(tool.name.clone()).expect("validated catalog name"),
                tool.category,
            )
        })
        .collect();
    let search_enabled = search.is_some();
    Ok(Some(ToolGeneration {
        documents: mcp_runtime
            .as_ref()
            .map(|mcp| mcp.chat_providers.clone())
            .unwrap_or_default(),
        tools: Arc::new(ToolRouter {
            tool_sets,
            categories,
            definition_order,
            routes: routes.into(),
            registry,
            search,
            mcp_catalog,
        }),
        policy: Arc::new(ToolPolicyRouter {
            dynamic: dynamic_policy,
            extension: extension_policy,
            host: host_policies,
            application: application_policy,
            environment: environment_policy,
            local: local_policy,
            mcp: mcp_policy,
            search_enabled,
        }),
        catalog,
    }))
}

fn tool_authority(
    tool: &CollectedToolDefinition,
    runtime: Option<&McpToolComposition>,
) -> ToolAuthorityDto {
    let name = tool.contribution.definition.name();
    let permission = match tool.kind {
        ToolSourceKind::Mcp => runtime.and_then(|mcp| file_tools::permission(mcp, name)),
        ToolSourceKind::Local => crate::local_tools::suite_file_permission(name.as_str()),
        _ => None,
    };
    if let Some(permission) = permission {
        return if permission == ash_file_access::Permission::WriteFiles {
            ToolAuthorityDto::DirectoryWrite
        } else {
            ToolAuthorityDto::DirectoryRead
        };
    }
    if tool.kind != ToolSourceKind::Local {
        return match tool.kind {
            ToolSourceKind::Environment
            | ToolSourceKind::Dynamic
            | ToolSourceKind::Extension
            | ToolSourceKind::Mcp => ToolAuthorityDto::ProviderDefined,
            ToolSourceKind::Host | ToolSourceKind::Application => ToolAuthorityDto::ProductService,
            ToolSourceKind::Local => unreachable!(),
        };
    }
    match name.as_str() {
        crate::codebase_retrieval_tool::CODE_RETRIEVAL_TOOL_NAME => ToolAuthorityDto::DirectoryRead,
        "apply_patch" => ToolAuthorityDto::DirectoryWrite,
        "shell-command" | "shell-session" => ToolAuthorityDto::ProcessExecution,
        _ => ToolAuthorityDto::ProductService,
    }
}

fn tool_source_chain(tool: &CollectedToolDefinition) -> Vec<ToolSourceProvenance> {
    if tool.contribution.source_chain.is_empty() {
        vec![
            tool.kind
                .source_provenance(tool.contribution.definition.name()),
        ]
    } else {
        tool.contribution.source_chain.clone()
    }
}

struct CollectedToolDefinition {
    contribution: ToolContribution,
    kind: ToolSourceKind,
    source_index: usize,
}

fn build_registry(
    generation: ToolRegistryGeneration,
    definitions: Vec<CollectedToolDefinition>,
    search: Option<&ProtocolToolDefinition>,
) -> Result<
    (
        Arc<ToolRegistrySnapshot>,
        BTreeMap<ToolRuntimeKey, ToolRoute>,
    ),
    ToolCompositionError,
> {
    let mut builder = ToolRegistryBuilder::new(generation);
    let mut routes = BTreeMap::new();
    for collected in definitions {
        let source_chain = tool_source_chain(&collected);
        let contribution = collected.contribution;
        let runtime_key = ToolRuntimeKey::new(format!(
            "{}:{}:{}",
            collected.kind.runtime_namespace(),
            collected.source_index,
            contribution.definition.name()
        ))
        .map_err(|error| ToolCompositionError(error.to_string()))?;
        if routes
            .insert(runtime_key.clone(), contribution.runtime)
            .is_some()
        {
            return Err(ToolCompositionError(format!(
                "duplicate runtime route during App Server composition: {runtime_key}"
            )));
        }
        builder
            .register(
                ToolRegistryRegistration::new(
                    contribution.definition,
                    runtime_key,
                    contribution.exposure,
                    contribution.search,
                )
                .map_err(|error| ToolCompositionError(error.to_string()))?
                .with_source_chain(source_chain),
            )
            .map_err(|error| ToolCompositionError(error.to_string()))?;
    }
    if let Some(search) = search {
        let registration = ToolRegistryRegistration::new(
            from_protocol_tool_definition(search, ToolLoading::Eager)
                .map_err(|error| ToolCompositionError(error.to_string()))?,
            ToolRuntimeKey::new("system:tool_search").expect("valid search route key"),
            ToolExposure::Direct,
            ToolSearchMetadata::new("Discover deferred tools").expect("valid search metadata"),
        )
        .map_err(|error| ToolCompositionError(error.to_string()))?
        .with_source_chain(vec![ToolSourceProvenance::System {
            id: TOOL_SEARCH_TOOL_NAME.into(),
        }]);
        builder
            .register_tool_search(registration)
            .map_err(|error| ToolCompositionError(error.to_string()))?;
    }
    let registry = builder
        .build()
        .map(Arc::new)
        .map_err(|error| ToolCompositionError(error.to_string()))?;
    Ok((registry, routes))
}

fn loading_for_exposure(exposure: ToolExposure) -> ToolLoading {
    match exposure {
        ToolExposure::Deferred => ToolLoading::Deferred,
        ToolExposure::Direct | ToolExposure::DirectModelOnly | ToolExposure::Hidden => {
            ToolLoading::Eager
        }
    }
}

/// Product composition is explicit. Future tools cannot join Code merely by sharing a category.
pub(crate) fn product_tool_profiles() -> Vec<ash_protocol::ToolProductProfile> {
    vec![
        ash_protocol::ToolProductProfile {
            id: "code".into(),
            sets: [
                "core.files",
                "core.search",
                "core.execution",
                "core.browser",
                "core.web",
                github_tools::TOOL_SET,
                "core.memory",
                "core.skills",
                "core.images",
                "agent.control",
                "agent.collaboration",
                "agent.planning",
                "agent.instructions",
                "app.sessions",
                "app.projects",
                "app.automations",
                "app.workbench",
                "app.application",
            ]
            .into_iter()
            .map(str::to_owned)
            .collect(),
            status: ash_protocol::ToolProductStatus::Ready,
        },
        ash_protocol::ToolProductProfile {
            id: "cowork".into(),
            sets: Vec::new(),
            status: ash_protocol::ToolProductStatus::Planned,
        },
        ash_protocol::ToolProductProfile {
            id: "design".into(),
            sets: Vec::new(),
            status: ash_protocol::ToolProductStatus::Planned,
        },
    ]
}

pub(crate) fn discovery_tool_definitions() -> Vec<ProtocolToolDefinition> {
    let mut definitions = mcp_exposure::meta_definitions();
    definitions.push(tool_search_definition());
    definitions
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ToolCompositionError(String);

impl std::fmt::Display for ToolCompositionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for ToolCompositionError {}

#[cfg(test)]
#[path = "tool_composition_tests.rs"]
mod tests;

/// Isolate host integrations whose SDK still requires synchronous callbacks.
/// Deliver output in order and return the real consumer error to the producer.
pub(crate) fn execute_legacy<'a, T: ToolService + 'static>(
    service: T,
    call: &'a ash_protocol::ToolCall,
    authorization: &'a ash_core::ToolAuthorization,
    cancellation: &'a ash_async_utils::CancellationToken,
    facts: &'a ash_core::ToolExecutionFacts,
    interactions: Arc<dyn ash_core::ToolInteractionService>,
    sink: &'a mut dyn ash_core::ToolOutputSink,
) -> ash_core::ToolServiceFuture<'a> {
    Box::pin(async move {
        if tokio::runtime::Handle::try_current().is_err() {
            return service.execute_streaming_with_facts_and_interactions(
                call,
                authorization,
                cancellation,
                facts,
                interactions,
                sink,
            );
        }
        let call = call.clone();
        let authorization = authorization.clone();
        let facts = facts.clone();
        let token = cancellation.clone();
        let (send, mut receive) = tokio::sync::mpsc::channel(1);
        let task = tokio::task::spawn_blocking(move || {
            token
                .check()
                .map_err(|signal| core_api::CoreError::Cancelled(signal.reason().to_string()))?;
            service.execute_streaming_with_facts_and_interactions(
                &call,
                &authorization,
                &token,
                &facts,
                interactions,
                &mut LegacyOutput(send),
            )
        });
        while let Some(LegacyChunk {
            stream,
            text,
            reply,
        }) = receive.recv().await
        {
            let _ = reply.send(sink.emit(stream, text));
        }
        task.await
            .map_err(|error| core_api::CoreError::Execution(error.to_string()))?
    })
}

struct LegacyChunk {
    stream: ash_protocol::ToolOutputStream,
    text: String,
    reply: tokio::sync::oneshot::Sender<Result<(), core_api::CoreError>>,
}
struct LegacyOutput(tokio::sync::mpsc::Sender<LegacyChunk>);
impl ash_core::ToolOutputSink for LegacyOutput {
    fn emit(
        &mut self,
        stream: ash_protocol::ToolOutputStream,
        text: String,
    ) -> Result<(), core_api::CoreError> {
        let (reply, result) = tokio::sync::oneshot::channel();
        let stopped = || core_api::CoreError::Cancelled("tool output consumer stopped".into());
        self.0
            .blocking_send(LegacyChunk {
                stream,
                text,
                reply,
            })
            .map_err(|_| stopped())?;
        result.blocking_recv().map_err(|_| stopped())?
    }
}

use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ToolCallScope;
use ash_async_utils::CancellationToken;
use ash_core::ModelToolCatalogSnapshot;
use ash_core::ToolActivationResult;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_protocol::ReviewEvidence;
use ash_protocol::ThreadId;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallBinding;
use ash_protocol::ToolCallCaller;
use ash_protocol::ToolCallId;
use ash_protocol::ToolDefinition as ProtocolToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::TurnId;
use ash_tools::ToolExposure;
use ash_tools::ToolRegistrySnapshot;
use ash_tools::ToolRuntimeKey;
use ash_tools::to_protocol_tool_definition;
use core_api::AgentToolCatalog;
use core_api::CoreError;

use super::executor::ToolExecutorRuntime;

use super::discovery_tool_definitions;
use super::mcp_exposure::MCP_CALL_TOOL_NAME;
use super::mcp_exposure::MCP_SEARCH_TOOLS_NAME;
use super::mcp_exposure::McpMetaToolService;
use super::product_tool_profiles;
use super::search::ToolSearchRuntime;

#[derive(Clone)]
pub(super) enum ToolRoute {
    Service(Arc<dyn ToolService>),
    Executor(Arc<ToolExecutorRuntime>),
}

impl ToolRoute {
    pub(super) fn finish_call(&self, scope: &ToolCallScope) {
        match self {
            Self::Service(service) => service.finish_call(scope),
            Self::Executor(executor) => executor.finish_call(scope),
        }
    }

    pub(super) fn finish_turn(&self, thread: &ThreadId, turn: &TurnId) {
        match self {
            Self::Service(service) => service.finish_turn(thread, turn),
            Self::Executor(executor) => executor.finish_turn(thread, turn),
        }
    }
}

/// Each registered name resolves to a runtime. A service shared by several
/// names owns just one set of lifecycle callbacks in the fixed router.
#[derive(Default)]
pub(super) struct ToolRoutes {
    by_key: BTreeMap<ToolRuntimeKey, usize>,
    owners: Vec<ToolRoute>,
}

impl From<BTreeMap<ToolRuntimeKey, ToolRoute>> for ToolRoutes {
    fn from(routes: BTreeMap<ToolRuntimeKey, ToolRoute>) -> Self {
        let mut services = BTreeMap::new();
        let mut owners = Vec::new();
        let mut by_key = BTreeMap::new();
        for (key, route) in routes {
            let index = match &route {
                ToolRoute::Service(service) => *services
                    .entry(Arc::as_ptr(service).cast::<()>())
                    .or_insert(owners.len()),
                ToolRoute::Executor(_) => owners.len(),
            };
            if index == owners.len() {
                owners.push(route);
            }
            by_key.insert(key, index);
        }
        Self { by_key, owners }
    }
}

pub(crate) struct ToolRouter {
    pub(super) tool_sets: Vec<ash_protocol::ToolSetDefinition>,
    pub(super) categories: BTreeMap<ToolName, Option<ash_protocol::ToolCategory>>,
    /// Composition order for the full catalog. Model selection uses registry order.
    pub(super) definition_order: Vec<usize>,
    pub(super) routes: ToolRoutes,
    pub(super) registry: Arc<ToolRegistrySnapshot>,
    pub(super) search: Option<Arc<ToolSearchRuntime>>,
    pub(super) mcp_catalog: Option<Arc<McpMetaToolService>>,
}

impl ToolRouter {
    fn execute_mcp_search(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: Option<&ToolExecutionFacts>,
    ) -> Option<Result<ToolExecutionOutput, CoreError>> {
        if call.name.as_str() != MCP_SEARCH_TOOLS_NAME {
            return None;
        }
        self.mcp_catalog.as_ref().map(|catalog| {
            catalog.execute_search(call, &self.registry, authorization, cancellation, facts)
        })
    }

    pub(super) fn runtime(
        &self,
        call: &ToolCall,
    ) -> Result<(&ash_tools::ToolBinding, &ToolRoute), CoreError> {
        let binding = self
            .registry
            .resolve(&call.name)
            .map(|entry| entry.binding())
            .ok_or_else(|| CoreError::Policy(format!("tool is not available: {}", call.name)))?;
        self.routes
            .by_key
            .get(binding.runtime_key())
            .map(|&index| (binding, &self.routes.owners[index]))
            .ok_or_else(|| {
                CoreError::Execution(format!(
                    "tool binding {} has no runtime route in registry generation {}",
                    binding.id(),
                    binding.registry_generation()
                ))
            })
    }
}

impl ToolService for ToolRouter {
    fn bind_session_parameters(&self, catalog: &mut ModelToolCatalogSnapshot) {
        for owner in &self.routes.owners {
            if let ToolRoute::Service(service) = owner {
                service.bind_session_parameters(catalog);
            }
        }
    }

    fn conditional_tool_definitions(&self) -> Vec<ProtocolToolDefinition> {
        discovery_tool_definitions()
    }

    fn finish_call(&self, scope: &ToolCallScope) {
        for route in &self.routes.owners {
            route.finish_call(scope);
        }
    }

    fn finish_turn(&self, thread_id: &ThreadId, turn_id: &TurnId) {
        for route in &self.routes.owners {
            route.finish_turn(thread_id, turn_id);
        }
    }

    fn tool_sets(&self) -> Vec<ash_protocol::ToolSetDefinition> {
        self.tool_sets.clone()
    }
    fn supports_parallel(&self, call: &ToolCall) -> bool {
        matches!(self.runtime(call), Ok((_, ToolRoute::Service(service))) if service.supports_parallel(call))
    }

    fn tool_category(&self, name: &ToolName) -> Option<ash_protocol::ToolCategory> {
        self.categories.get(name).copied().flatten()
    }

    fn resolve_tool_scope(
        &self,
        scope: &ash_protocol::ToolScope,
    ) -> Result<Vec<ToolName>, CoreError> {
        scope.validate().map_err(CoreError::InvalidInput)?;
        if scope
            .tools
            .iter()
            .any(|name| !self.categories.contains_key(name))
        {
            return Err(CoreError::InvalidInput(
                "Tool scope contains an unknown tool".into(),
            ));
        }
        if scope
            .sets
            .iter()
            .any(|id| !self.tool_sets.iter().any(|set| &set.id == id))
        {
            return Err(CoreError::InvalidInput(
                "Tool scope contains an unknown tool set".into(),
            ));
        }
        let members = self
            .tool_sets
            .iter()
            .filter(|set| scope.sets.contains(&set.id))
            .flat_map(|set| &set.tools)
            .collect::<BTreeSet<_>>();
        let profile_members = scope
            .profile
            .as_ref()
            .map(|id| {
                let profile = product_tool_profiles()
                    .into_iter()
                    .find(|profile| &profile.id == id)
                    .ok_or_else(|| {
                        CoreError::InvalidInput(format!("Unknown tool product profile: {id}"))
                    })?;
                if profile.status == ash_protocol::ToolProductStatus::Planned {
                    return Err(CoreError::InvalidInput(format!(
                        "Tool product profile {id} is planned and has no available capabilities"
                    )));
                }
                Ok::<BTreeSet<ToolName>, CoreError>(
                    self.tool_sets
                        .iter()
                        .filter(|set| profile.sets.contains(&set.id))
                        .flat_map(|set| set.tools.iter().cloned())
                        .collect(),
                )
            })
            .transpose()?;

        let mut names = self
            .categories
            .iter()
            .filter(|(name, category)| {
                (scope.tools.contains(name)
                    || members.contains(name)
                    || (scope.sets.is_empty()
                        && scope.tools.is_empty()
                        && profile_members.is_some()))
                    && profile_members
                        .as_ref()
                        .is_none_or(|members| members.contains(name))
                    && (scope.categories.is_empty()
                        || category.is_some_and(|category| scope.categories.contains(&category)))
            })
            .map(|(name, _)| name.clone())
            .collect::<BTreeSet<_>>();
        // Discovery and MCP routing are infrastructure: their targets are still checked
        // against the resolved scope, so selecting a bridge never grants its whole catalog.
        if !names.is_empty() {
            if let Some(search) = &self.search {
                names.insert(search.definition.name.clone());
            }
            if self
                .mcp_catalog
                .as_ref()
                .is_some_and(|catalog| names.iter().any(|name| catalog.contains(name)))
            {
                for name in [MCP_SEARCH_TOOLS_NAME, MCP_CALL_TOOL_NAME] {
                    let name = ToolName::new(name).expect("static MCP bridge name");
                    if self.categories.contains_key(&name) {
                        names.insert(name);
                    }
                }
            }
        }
        Ok(names.into_iter().collect())
    }

    fn list_app_tools(
        &self,
        origin: &ToolCall,
        binding: &ToolCallBinding,
    ) -> Result<Vec<serde_json::Value>, CoreError> {
        self.validate_call_binding(origin, Some(binding))?;
        let (_, runtime) = self.runtime(origin)?;
        let ToolRoute::Service(service) = runtime else {
            return Err(CoreError::Policy("App origin is not a service".into()));
        };
        service.list_app_tools(origin, binding)
    }

    fn resolve_app_tool_call(
        &self,
        origin: &ToolCall,
        binding: &ToolCallBinding,
        name: &str,
        arguments: serde_json::Value,
        id: ToolCallId,
    ) -> Result<(ToolCall, ToolCallBinding), CoreError> {
        self.validate_call_binding(origin, Some(binding))?;
        let (_, runtime) = self.runtime(origin)?;
        let ToolRoute::Service(service) = runtime else {
            return Err(CoreError::Policy("App origin is not a service".into()));
        };
        let (call, _) = service.resolve_app_tool_call(origin, binding, name, arguments, id)?;
        let binding = self
            .bind_call(&call, ToolCallCaller::Direct)?
            .ok_or_else(|| CoreError::Policy("App tool registry binding is unavailable".into()))?;
        Ok((call, binding))
    }

    fn read_resource(
        &self,
        call: &ToolCall,
        uri: &str,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ToolOutputArtifact, CoreError> {
        let (_, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => service.read_resource(call, uri, cancellation),
            ToolRoute::Executor(_) => Err(CoreError::Execution(
                "this tool executor cannot read resources".into(),
            )),
        }
    }

    fn definitions(&self) -> Vec<ProtocolToolDefinition> {
        let entries = self.registry.entries();
        self.definition_order
            .iter()
            .map(|&position| {
                to_protocol_tool_definition(entries[position].definition())
                    .expect("App Server composition accepts only function tools")
            })
            .collect()
    }

    fn agent_tool_catalog(&self) -> AgentToolCatalog {
        let tools = self
            .registry
            .entries()
            .iter()
            .filter(|entry| entry.exposure() != ToolExposure::Hidden)
            .map(|entry| entry.definition().name().clone())
            .collect();
        AgentToolCatalog {
            tools,
            sets: self.tool_sets.clone(),
        }
    }

    fn code_mode_catalog_snapshot(
        &self,
        results: &mut dyn Iterator<Item = &ToolActivationResult<'_>>,
    ) -> Result<ModelToolCatalogSnapshot, CoreError> {
        let eligible = ash_tools::CodeModeProjection::from_registry(&self.registry)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        let bindings = eligible
            .bindings()
            .iter()
            .map(|binding| &binding.binding_id)
            .collect::<BTreeSet<_>>();
        let catalog = self.model_catalog_snapshot(results)?;
        let names = catalog
            .definitions()
            .iter()
            .filter(|definition| {
                self.registry
                    .resolve(&definition.name)
                    .is_some_and(|entry| bindings.contains(entry.binding().id()))
            })
            .map(|definition| definition.name.clone())
            .collect::<Vec<_>>();
        Ok(catalog.restrict_to_names(&names))
    }

    fn bind_call(
        &self,
        call: &ToolCall,
        caller: ToolCallCaller,
    ) -> Result<Option<ToolCallBinding>, CoreError> {
        let (binding, runtime) = self.runtime(call)?;
        let activity = match runtime {
            ToolRoute::Service(service) => service.activity(call),
            ToolRoute::Executor(executor) => executor.executor().activity(call),
        };
        Ok(Some(ToolCallBinding {
            registry_incarnation: None,
            registry_generation: binding.registry_generation().get(),
            definition_digest: binding.definition_digest().to_string(),
            source_chain: binding.source_chain().to_vec(),
            activity,
            caller,
        }))
    }

    fn validate_call_binding(
        &self,
        call: &ToolCall,
        binding: Option<&ToolCallBinding>,
    ) -> Result<(), CoreError> {
        let binding = binding.ok_or_else(|| {
            CoreError::Execution(format!(
                "legacy Tool Call {} has no durable source binding",
                call.id
            ))
        })?;
        let expected = self
            .bind_call(call, binding.caller.clone())?
            .ok_or_else(|| CoreError::Execution("tool binding is unavailable".into()))?;
        if !expected.matches_execution_source(binding) {
            return Err(CoreError::Execution(format!(
                "tool {} no longer matches registry generation {}, definition {}, and source chain",
                call.name, binding.registry_generation, binding.definition_digest
            )));
        }
        Ok(())
    }

    fn model_definitions(
        &self,
        activated: &BTreeSet<ToolName>,
    ) -> Result<Vec<ProtocolToolDefinition>, CoreError> {
        self.registry
            .model_definitions(activated)
            .map(to_protocol_tool_definition)
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| CoreError::Execution(error.to_string()))
    }

    fn activated_tool_names(
        &self,
        result: &ToolActivationResult<'_>,
    ) -> Result<Vec<ToolName>, CoreError> {
        match &self.search {
            Some(search) => search.activated_tool_names(result),
            None => Ok(Vec::new()),
        }
    }

    fn execution_interaction(
        &self,
        call: &ToolCall,
    ) -> Result<Option<ash_protocol::AgentRequest>, CoreError> {
        let (_, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => service.execution_interaction(call),
            ToolRoute::Executor(_) => Ok(None),
        }
    }

    fn resolve_execution_interaction(
        &self,
        call: &ToolCall,
        request: &ash_protocol::AgentRequest,
        response: &ash_protocol::AgentResponse,
    ) -> Result<Option<ToolExecutionOutput>, CoreError> {
        let (_, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => {
                service.resolve_execution_interaction(call, request, response)
            }
            ToolRoute::Executor(_) => Ok(None),
        }
    }

    fn prepare(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        let (_, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => service.prepare(call),
            ToolRoute::Executor(executor) => executor.prepare(call),
        }
    }

    fn prepare_with_facts(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
    ) -> Result<ActionReviewRequest, CoreError> {
        if !facts.allows_tool(&call.name) {
            return Err(CoreError::Policy(format!(
                "Tool '{}' is outside the current capability scope",
                call.name
            )));
        }

        let (_, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => service.prepare_with_facts(call, facts),
            ToolRoute::Executor(executor) => executor.prepare_with_facts(call, facts),
        }
    }

    fn review_evidence(&self, call: &ToolCall) -> Result<Vec<ReviewEvidence>, CoreError> {
        let (_, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => service.review_evidence(call),
            ToolRoute::Executor(executor) => executor.evidence(call),
        }
    }

    fn execute(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        if let Some(result) = self.execute_mcp_search(call, authorization, cancellation, None) {
            return result;
        }
        let (_, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => service.execute(call, authorization, cancellation),
            ToolRoute::Executor(_) => Err(CoreError::Execution(
                "ToolExecutor invocation requires durable execution facts".into(),
            )),
        }
    }

    fn execute_streaming(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        if let Some(result) = self.execute_mcp_search(call, authorization, cancellation, None) {
            return result;
        }
        let (_, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => {
                service.execute_streaming(call, authorization, cancellation, sink)
            }
            ToolRoute::Executor(_) => Err(CoreError::Execution(
                "ToolExecutor invocation requires durable execution facts".into(),
            )),
        }
    }

    fn execute_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolExecutionOutput, CoreError> {
        if let Some(result) =
            self.execute_mcp_search(call, authorization, cancellation, Some(facts))
        {
            return result;
        }
        let (binding, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => {
                service.execute_with_facts(call, authorization, cancellation, facts)
            }
            ToolRoute::Executor(executor) => executor.execute(
                binding,
                call,
                authorization,
                cancellation,
                facts,
                &mut NoopToolOutputSink,
            ),
        }
    }

    fn execute_streaming_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        if let Some(result) =
            self.execute_mcp_search(call, authorization, cancellation, Some(facts))
        {
            return result;
        }
        let (binding, runtime) = self.runtime(call)?;
        match runtime {
            ToolRoute::Service(service) => {
                service.execute_streaming_with_facts(call, authorization, cancellation, facts, sink)
            }
            ToolRoute::Executor(executor) => {
                executor.execute(binding, call, authorization, cancellation, facts, sink)
            }
        }
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        facts: &'a ToolExecutionFacts,
        interactions: Arc<dyn ash_core::ToolInteractionService>,
        sink: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move {
            if let Some(result) =
                self.execute_mcp_search(call, authorization, cancellation, Some(facts))
            {
                return result;
            }
            let (binding, runtime) = self.runtime(call)?;
            match runtime {
                ToolRoute::Service(service) => {
                    service
                        .execute_async(call, authorization, cancellation, facts, interactions, sink)
                        .await
                }
                ToolRoute::Executor(executor) => {
                    executor
                        .execute_with_interactions(
                            binding,
                            call,
                            authorization,
                            cancellation,
                            facts,
                            interactions,
                            sink,
                        )
                        .await
                }
            }
        })
    }

    fn execute_streaming_with_facts_and_interactions(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        interactions: Arc<dyn ash_core::ToolInteractionService>,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        ash_async_utils::block_on(self.execute_async(
            call,
            authorization,
            cancellation,
            facts,
            interactions,
            sink,
        ))
    }
}

struct NoopToolOutputSink;

impl ToolOutputSink for NoopToolOutputSink {
    fn emit(&mut self, _: ash_protocol::ToolOutputStream, _: String) -> Result<(), CoreError> {
        Ok(())
    }
}

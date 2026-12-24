use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::RwLock;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::ToolCallScope;
use ash_app_server_protocol::protocol::agent::AgentToolCapabilityDto;
use ash_async_utils::CancellationToken;
use ash_core::ModelToolCatalogSnapshot;
use ash_core::ToolActivationResult;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_protocol::ActionProvenance;
use ash_protocol::ReviewEvidence;
use ash_protocol::ThreadId;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallBinding;
use ash_protocol::ToolCallCaller;
use ash_protocol::ToolCallId;
use ash_protocol::ToolDefinition as ProtocolToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolSourceProvenance;
use ash_protocol::TurnId;
use core_api::ActionPolicyService;
use core_api::AgentToolCatalog;
use core_api::CoreError;

use super::ToolGeneration;
use super::ToolRoute;
use super::ToolRouter;
use super::discovery_tool_definitions;

type ToolTurn = (ThreadId, TurnId);

struct PinnedCall {
    generation: Arc<ToolGeneration>,
    name: ToolName,
    route: ToolRoute,
}

#[derive(Default)]
struct TurnToolCalls {
    calls: BTreeMap<ToolCallId, PinnedCall>,
    // A selected window spans calls and registry replacements. Keep the participating
    // services until Turn end, while each call releases its generation independently.
    services: Vec<Arc<dyn ToolService>>,
}

/// Atomically switches future Tool safe points while retaining bindings for prepared calls.
pub(crate) struct ReloadableTools {
    incarnation: String,
    current: RwLock<Arc<ToolGeneration>>,
    turns: Mutex<BTreeMap<ToolTurn, TurnToolCalls>>,
    diagnostic: Mutex<Option<String>>,
}

impl ReloadableTools {
    pub(crate) fn new(initial: Option<ToolGeneration>) -> Arc<Self> {
        Arc::new(Self {
            incarnation: new_registry_incarnation(),
            current: RwLock::new(Arc::new(initial.unwrap_or_else(empty_generation))),
            turns: Mutex::new(BTreeMap::new()),
            diagnostic: Mutex::new(None),
        })
    }

    pub(crate) fn replace(&self, next: Option<ToolGeneration>) {
        *self
            .current
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) =
            Arc::new(next.unwrap_or_else(empty_generation));
        *self
            .diagnostic
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }

    pub(crate) fn catalog(&self) -> Vec<AgentToolCapabilityDto> {
        self.current_generation().catalog.clone()
    }

    pub(crate) fn capability_catalog(
        &self,
        disabled_mcp: &BTreeSet<String>,
        scope: Option<super::ArtifactScope<'_>>,
    ) -> (
        Vec<AgentToolCapabilityDto>,
        Vec<ash_protocol::ToolSetDefinition>,
    ) {
        let generation = self.current_generation();
        let mut sets = generation.tools.tool_sets();
        if disabled_mcp.is_empty() && scope.is_none() {
            return (generation.catalog.clone(), sets);
        }
        let filter = ToolFilter::new(&generation, disabled_mcp, scope);
        let tools = generation
            .catalog
            .iter()
            .filter(|tool| filter.allows(&tool.name))
            .cloned()
            .collect();
        for set in &mut sets {
            set.tools.retain(|name| filter.allows(name.as_str()));
        }
        sets.retain(|set| !set.tools.is_empty());
        (tools, sets)
    }

    /// The turn executor can have an explicitly installed tool service. Its catalog
    /// supplies eligible names, while the local registry owns window and MCP exclusions.
    pub(crate) fn restrict_turn_tools(
        &self,
        profile: &mut ash_protocol::ToolProfileSnapshot,
        disabled: &BTreeSet<String>,
        host: Option<&ash_app_server_protocol::protocol::app_tools::AppToolsCapability>,
        scope: super::ArtifactScope<'_>,
        active_catalog: impl FnOnce() -> AgentToolCatalog,
    ) -> Result<(), CoreError> {
        let generation = self.current_generation();
        let mut filter = ToolFilter::new(&generation, disabled, Some(scope));
        // The catalog shown in the picker and the model's frozen scope must agree.
        // Only filter product tools here. Plugins own their own names and policies.
        filter
            .denied
            .extend(generation.catalog.iter().filter_map(|tool| {
                (tool.source == ash_app_server_protocol::protocol::agent::ToolSourceDto::Host
                    && !app_tools::supports_window(&tool.name, host))
                .then_some(tool.name.as_str())
            }));
        if filter.allowed.is_none() && filter.denied.is_empty() && disabled.is_empty() {
            return Ok(());
        }
        let catalog = active_catalog();
        // Do not combine a new tool catalog with exclusions from an earlier generation.
        if !Arc::ptr_eq(&generation, &self.current_generation()) {
            return Err(CoreError::Policy(
                "Tool registry changed while resolving the turn scope".into(),
            ));
        }
        let tools: Vec<_> = catalog
            .tools
            .into_iter()
            .filter(|name| filter.allows(name.as_str()) && profile.allows_tool(name))
            .collect();
        if let Some(intent) = scope.intent {
            let available = match intent {
                ash_protocol::ArtifactIntent::External { .. } => !tools.is_empty(),
                _ => tools
                    .iter()
                    .any(|name| app_tools::is_artifact_tool(name.as_str())),
            };
            if !available {
                return Err(CoreError::Policy(
                    "The submitted artifact binding is unavailable".into(),
                ));
            }
        }
        profile.allowed_tools = Some(tools);
        Ok(())
    }

    pub(crate) fn record_reconcile_failure(&self, error: impl Into<String>) {
        *self
            .diagnostic
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(error.into());
    }

    #[cfg(test)]
    pub(crate) fn diagnostic(&self) -> Option<String> {
        self.diagnostic
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn tools(self: &Arc<Self>) -> Arc<dyn ToolService> {
        Arc::new(ReloadableToolService {
            runtime: Arc::clone(self),
            turn: None,
        })
    }

    pub(crate) fn policy(self: &Arc<Self>) -> Arc<dyn ActionPolicyService> {
        Arc::new(ReloadableActionPolicyService {
            runtime: Arc::clone(self),
        })
    }

    pub(super) fn current_generation(&self) -> Arc<ToolGeneration> {
        Arc::clone(
            &self
                .current
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
    }

    fn pinned_generation(
        &self,
        turn: &ToolTurn,
        call: &ToolCallId,
    ) -> Result<Option<Arc<ToolGeneration>>, CoreError> {
        self.turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(turn)
            .map(|state| state.calls.get(call).map(|pin| Arc::clone(&pin.generation)))
            .ok_or_else(|| CoreError::Cancelled("tool Turn is no longer active".into()))
    }

    fn pin_call(
        &self,
        turn: &ToolTurn,
        call: &ToolCall,
        generation: &Arc<ToolGeneration>,
    ) -> Result<(), CoreError> {
        let mut turns = self
            .turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let state = turns
            .get_mut(turn)
            .ok_or_else(|| CoreError::Cancelled("tool Turn is no longer active".into()))?;
        if let Some(pinned) = state.calls.get(&call.id) {
            if !Arc::ptr_eq(&pinned.generation, generation) || pinned.name != call.name {
                return Err(CoreError::Policy(format!(
                    "tool call {} is already bound to another tool or registry generation",
                    call.id
                )));
            }
            return Ok(());
        }
        let (_, route) = generation.tools.runtime(call)?;
        if let ToolRoute::Service(service) = route
            && !state
                .services
                .iter()
                .any(|other| Arc::ptr_eq(service, other))
        {
            state.services.push(Arc::clone(service));
        }
        state.calls.insert(
            call.id.clone(),
            PinnedCall {
                generation: Arc::clone(generation),
                name: call.name.clone(),
                route: route.clone(),
            },
        );
        Ok(())
    }
}

fn new_registry_incarnation() -> String {
    use std::fmt::Write as _;

    let mut random = [0_u8; 16];
    getrandom::getrandom(&mut random).expect("registry incarnation entropy must be available");
    let mut value = String::with_capacity("tools_".len() + random.len() * 2);
    value.push_str("tools_");
    for byte in random {
        write!(value, "{byte:02x}").expect("writing to a String cannot fail");
    }
    value
}

fn with_registry_incarnation(
    binding: Option<ToolCallBinding>,
    incarnation: &str,
) -> Option<ToolCallBinding> {
    binding.map(|mut binding| {
        binding.registry_incarnation = Some(incarnation.into());
        binding
    })
}

#[derive(Clone)]
struct ReloadableToolService {
    runtime: Arc<ReloadableTools>,
    turn: Option<ToolTurn>,
}

impl ToolService for ReloadableToolService {
    fn scoped_to_turn(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> Option<Arc<dyn ToolService>> {
        let turn = (thread_id.clone(), turn_id.clone());
        self.runtime
            .turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .entry(turn.clone())
            .or_default();
        Some(Arc::new(Self {
            runtime: Arc::clone(&self.runtime),
            turn: Some(turn),
        }))
    }

    fn finish_call(&self, scope: &ToolCallScope) {
        let pinned = self
            .runtime
            .turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get_mut(&(scope.thread_id.clone(), scope.turn_id.clone()))
            .and_then(|state| state.calls.remove(&scope.call_id));
        if let Some(pinned) = pinned {
            pinned.route.finish_call(scope);
        }
    }

    fn finish_turn(&self, thread_id: &ThreadId, turn_id: &TurnId) {
        // Detach first: cleanup can block or call back into the host.
        let state = self
            .runtime
            .turns
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&(thread_id.clone(), turn_id.clone()));
        let Some(state) = state else { return };
        for (call_id, pinned) in state.calls {
            pinned.route.finish_call(&ToolCallScope {
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                call_id,
            });
        }
        for service in state.services {
            service.finish_turn(thread_id, turn_id);
        }
    }

    fn list_app_tools(
        &self,
        origin: &ToolCall,
        binding: &ToolCallBinding,
    ) -> Result<Vec<serde_json::Value>, CoreError> {
        if binding.registry_incarnation.as_deref() != Some(self.runtime.incarnation.as_str()) {
            return Err(CoreError::Policy(
                "App origin registry is unavailable".into(),
            ));
        }
        let generation = self.runtime.current_generation();
        let mut inner = binding.clone();
        inner.registry_incarnation = None;
        generation
            .tools
            .validate_call_binding(origin, Some(&inner))?;
        generation.tools.list_app_tools(origin, &inner)
    }

    fn resolve_app_tool_call(
        &self,
        origin: &ToolCall,
        binding: &ToolCallBinding,
        name: &str,
        arguments: serde_json::Value,
        id: ToolCallId,
    ) -> Result<(ToolCall, ToolCallBinding), CoreError> {
        if binding.registry_incarnation.as_deref() != Some(self.runtime.incarnation.as_str()) {
            return Err(CoreError::Policy(
                "App origin registry is unavailable".into(),
            ));
        }
        let generation = self.runtime.current_generation();
        let mut inner = binding.clone();
        inner.registry_incarnation = None;
        let (call, _) = generation
            .tools
            .resolve_app_tool_call(origin, &inner, name, arguments, id)?;
        let binding = self
            .bind_call_in_generation(&generation, &call, ToolCallCaller::Direct)?
            .ok_or_else(|| CoreError::Policy("App tool registry binding is unavailable".into()))?;
        Ok((call, binding))
    }

    fn read_resource(
        &self,
        call: &ToolCall,
        uri: &str,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ToolOutputArtifact, CoreError> {
        self.bound_tools(call)?
            .read_resource(call, uri, cancellation)
    }

    fn definitions(&self) -> Vec<ProtocolToolDefinition> {
        self.runtime.current_generation().tools.definitions()
    }

    fn conditional_tool_definitions(&self) -> Vec<ProtocolToolDefinition> {
        discovery_tool_definitions()
    }

    fn agent_tool_catalog(&self) -> AgentToolCatalog {
        self.runtime.current_generation().tools.agent_tool_catalog()
    }

    fn tool_sets(&self) -> Vec<ash_protocol::ToolSetDefinition> {
        self.runtime.current_generation().tools.tool_sets()
    }

    fn supports_parallel(&self, call: &ToolCall) -> bool {
        self.generation_for_call(call)
            .is_ok_and(|generation| generation.tools.supports_parallel(call))
    }

    fn tool_category(&self, name: &ToolName) -> Option<ash_protocol::ToolCategory> {
        self.runtime.current_generation().tools.tool_category(name)
    }

    fn resolve_tool_scope(
        &self,
        scope: &ash_protocol::ToolScope,
    ) -> Result<Vec<ToolName>, CoreError> {
        self.runtime
            .current_generation()
            .tools
            .resolve_tool_scope(scope)
    }

    fn model_definitions(
        &self,
        activated: &BTreeSet<ToolName>,
    ) -> Result<Vec<ProtocolToolDefinition>, CoreError> {
        self.runtime
            .current_generation()
            .tools
            .model_definitions(activated)
    }

    fn model_catalog_snapshot(
        &self,
        results: &mut dyn Iterator<Item = &ToolActivationResult<'_>>,
    ) -> Result<ModelToolCatalogSnapshot, CoreError> {
        let generation = self.runtime.current_generation();
        let catalog = generation
            .tools
            .model_catalog_snapshot(&mut results.filter(|result| self.owns_result(result)))?;
        let tools = self.clone();
        Ok(catalog.with_binder(move |call, caller| {
            tools.bind_call_in_generation(&generation, call, caller)
        }))
    }

    fn code_mode_catalog_snapshot(
        &self,
        results: &mut dyn Iterator<Item = &ToolActivationResult<'_>>,
    ) -> Result<ModelToolCatalogSnapshot, CoreError> {
        let generation = self.runtime.current_generation();
        let catalog = generation
            .tools
            .code_mode_catalog_snapshot(&mut results.filter(|result| self.owns_result(result)))?;
        let tools = self.clone();
        Ok(catalog.with_binder(move |call, caller| {
            tools.bind_call_in_generation(&generation, call, caller)
        }))
    }

    fn bind_call(
        &self,
        call: &ToolCall,
        caller: ToolCallCaller,
    ) -> Result<Option<ToolCallBinding>, CoreError> {
        let generation = self.runtime.current_generation();
        self.bind_call_in_generation(&generation, call, caller)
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
        if binding.registry_incarnation.as_deref() != Some(self.runtime.incarnation.as_str()) {
            return Err(CoreError::Execution(format!(
                "tool {} belongs to an unavailable registry incarnation",
                call.name
            )));
        }
        let mut inner_binding = binding.clone();
        inner_binding.registry_incarnation = None;
        let generation = self.generation_for_call(call)?;
        generation
            .tools
            .validate_call_binding(call, Some(&inner_binding))?;
        if let Some(turn) = &self.turn {
            self.runtime.pin_call(turn, call, &generation)?;
        }
        Ok(())
    }

    fn execution_interaction(
        &self,
        call: &ToolCall,
    ) -> Result<Option<ash_protocol::AgentRequest>, CoreError> {
        self.bound_tools(call)?.execution_interaction(call)
    }

    fn resolve_execution_interaction(
        &self,
        call: &ToolCall,
        request: &ash_protocol::AgentRequest,
        response: &ash_protocol::AgentResponse,
    ) -> Result<Option<ToolExecutionOutput>, CoreError> {
        self.bound_tools(call)?
            .resolve_execution_interaction(call, request, response)
    }

    fn prepare(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        self.prepare_bound(call, None)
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

        self.prepare_bound(call, Some(facts))
    }

    fn review_evidence(&self, call: &ToolCall) -> Result<Vec<ReviewEvidence>, CoreError> {
        self.bound_tools(call)?.review_evidence(call)
    }

    fn execute(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.bound_tools(call)?
            .execute(call, authorization, cancellation)
    }

    fn execute_streaming(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.bound_tools(call)?
            .execute_streaming(call, authorization, cancellation, sink)
    }

    fn execute_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.bound_tools(call)?
            .execute_with_facts(call, authorization, cancellation, facts)
    }

    fn execute_streaming_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.bound_tools(call)?.execute_streaming_with_facts(
            call,
            authorization,
            cancellation,
            facts,
            sink,
        )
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
            self.bound_tools(call)?
                .execute_async(call, authorization, cancellation, facts, interactions, sink)
                .await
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

impl ReloadableToolService {
    fn owns_result(&self, result: &ToolActivationResult<'_>) -> bool {
        result.binding.as_ref().is_some_and(|binding| {
            binding.registry_incarnation.as_deref() == Some(self.runtime.incarnation.as_str())
        })
    }

    fn bind_call_in_generation(
        &self,
        generation: &Arc<ToolGeneration>,
        call: &ToolCall,
        caller: ToolCallCaller,
    ) -> Result<Option<ToolCallBinding>, CoreError> {
        let binding = generation.tools.bind_call(call, caller)?;
        if let Some(turn) = &self.turn
            && binding.is_some()
        {
            self.runtime.pin_call(turn, call, generation)?;
        }
        Ok(with_registry_incarnation(
            binding,
            &self.runtime.incarnation,
        ))
    }

    fn generation_for_call(&self, call: &ToolCall) -> Result<Arc<ToolGeneration>, CoreError> {
        if let Some(turn) = &self.turn
            && let Some(generation) = self.runtime.pinned_generation(turn, &call.id)?
        {
            return Ok(generation);
        }
        Ok(self.runtime.current_generation())
    }

    fn prepare_bound(
        &self,
        call: &ToolCall,
        facts: Option<&ToolExecutionFacts>,
    ) -> Result<ActionReviewRequest, CoreError> {
        let generation = self.generation_for_call(call)?;
        if let Some(turn) = &self.turn {
            self.runtime.pin_call(turn, call, &generation)?;
        }
        let request = match facts {
            Some(facts) => generation.tools.prepare_with_facts(call, facts)?,
            None => generation.tools.prepare(call)?,
        };
        if let Some(turn @ (thread_id, turn_id)) = &self.turn {
            let scope = ToolCallScope {
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                call_id: call.id.clone(),
            };
            // Preparation can finish after the Turn was interrupted and its leases released.
            if !matches!(
                self.runtime.pinned_generation(turn, &call.id),
                Ok(Some(pinned)) if Arc::ptr_eq(&pinned, &generation)
            ) {
                generation.tools.runtime(call)?.1.finish_call(&scope);
                return Err(CoreError::Cancelled("tool call is no longer active".into()));
            }
            return Ok(request.with_tool_call_scope(scope));
        }
        Ok(request)
    }

    fn bound_tools(&self, call: &ToolCall) -> Result<Arc<ToolRouter>, CoreError> {
        self.generation_for_call(call)
            .map(|generation| Arc::clone(&generation.tools))
    }
}

struct ReloadableActionPolicyService {
    runtime: Arc<ReloadableTools>,
}

impl ReloadableActionPolicyService {
    fn policy_generation(
        &self,
        request: &ActionReviewRequest,
    ) -> Result<Arc<ToolGeneration>, CoreError> {
        Ok(match request.tool_call_scope() {
            Some(scope) => self
                .runtime
                .pinned_generation(
                    &(scope.thread_id.clone(), scope.turn_id.clone()),
                    &scope.call_id,
                )?
                .ok_or_else(|| {
                    CoreError::Policy("tool call policy binding is unavailable".into())
                })?,
            None => self.runtime.current_generation(),
        })
    }
}

impl ActionPolicyService for ReloadableActionPolicyService {
    fn check_approval_mode(&self, mode: ash_protocol::ApprovalMode) -> Result<(), CoreError> {
        self.runtime
            .current_generation()
            .policy
            .check_approval_mode(mode)
    }

    fn permission_context(
        &self,
        session: &ash_protocol::SessionId,
        thread: &ash_protocol::ThreadId,
    ) -> Result<Vec<ash_protocol::ReviewEvidence>, CoreError> {
        self.runtime
            .current_generation()
            .policy
            .permission_context(session, thread)
    }

    fn revision_for(&self, provenance: &ActionProvenance) -> String {
        self.runtime
            .current_generation()
            .policy
            .revision_for(provenance)
    }

    fn revision(&self) -> String {
        self.runtime.current_generation().policy.revision()
    }

    fn decide(
        &self,
        request: &ActionReviewRequest,
        cancellation: &CancellationToken,
    ) -> Result<ExecutionDecision, CoreError> {
        ash_async_utils::block_on(self.decide_async(None, request, cancellation))
    }

    fn validate_execution_async<'a>(
        &'a self,
        context: &'a core_api::ActionPolicyContext<'_>,
        request: &'a ActionReviewRequest,
        authority: ash_protocol::ToolExecutionAuthority,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ()> {
        Box::pin(async move {
            self.policy_generation(request)?
                .policy
                .validate_execution_async(context, request, authority, cancellation)
                .await
        })
    }

    fn decide_async<'a>(
        &'a self,
        context: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            let generation = self.policy_generation(request)?;
            generation
                .policy
                .decide_async(context, request, cancellation)
                .await
        })
    }
}

struct ToolFilter<'a> {
    denied: BTreeSet<&'a str>,
    allowed: Option<BTreeSet<&'a str>>,
}

impl<'a> ToolFilter<'a> {
    fn new(
        generation: &'a ToolGeneration,
        disabled: &BTreeSet<String>,
        scope: Option<super::ArtifactScope<'_>>,
    ) -> Self {
        // Unscoped inventory reads include every provider. Chat only exposes bound operations.
        let ordinary = scope.is_some_and(|scope| scope.intent.is_none());
        let denied = generation
            .catalog
            .iter()
            .filter(|tool| {
                (ordinary && app_tools::is_artifact_tool(&tool.name))
                    || tool.source_chain.iter().any(|source| {
                        matches!(source,
                ToolSourceProvenance::Mcp { server_id, .. } if disabled.contains(server_id.as_str())
                    || (ordinary && generation.documents.is_document_server(server_id.as_str())))
                    })
            })
            .map(|tool| tool.name.as_str())
            .collect();
        Self {
            denied,
            allowed: scope.and_then(|scope| scope.allowed(generation)),
        }
    }

    fn allows(&self, name: &str) -> bool {
        !self.denied.contains(name)
            && self
                .allowed
                .as_ref()
                .is_none_or(|names| names.contains(name))
    }
}

fn empty_generation() -> ToolGeneration {
    let registry = ash_tools::ToolRegistryBuilder::new(ash_tools::ToolRegistryGeneration::new(0))
        .build()
        .expect("empty registry is valid");
    ToolGeneration {
        documents: Default::default(),
        tools: Arc::new(ToolRouter {
            registry: Arc::new(registry),
            tool_sets: Vec::new(),
            categories: BTreeMap::new(),
            definition_order: Vec::new(),
            routes: Default::default(),
            search: None,
            mcp_catalog: None,
        }),
        policy: Arc::new(EmptyActionPolicyService),
        catalog: Vec::new(),
    }
}

struct EmptyActionPolicyService;

impl ActionPolicyService for EmptyActionPolicyService {
    fn revision(&self) -> String {
        "empty-policy-v1".into()
    }

    fn decide(
        &self,
        _: &ActionReviewRequest,
        _: &CancellationToken,
    ) -> Result<ExecutionDecision, CoreError> {
        Err(CoreError::Policy(
            "no policy owns the requested tool action".into(),
        ))
    }
}

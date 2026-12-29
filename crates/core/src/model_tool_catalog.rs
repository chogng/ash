use crate::CoreError;
use crate::ToolServiceFuture;
use ash_protocol::SessionId;
use ash_protocol::ThreadItem;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallBinding;
use ash_protocol::ToolCallCaller;
use ash_protocol::ToolDefinition;
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;

type ModelToolCallBinder =
    dyn Fn(&ToolCall, ToolCallCaller) -> Result<Option<ToolCallBinding>, CoreError> + Send + Sync;

type SessionVisibility = dyn Fn(&SessionId) -> bool + Send + Sync;

type SessionParameters = dyn for<'a> Fn(&'a SessionId, &'a mut serde_json::Value) -> ToolServiceFuture<'a, ()>
    + Send
    + Sync;

/// A durable successful Tool Result and the exact call that produced it.
pub struct ToolActivationResult<'a> {
    pub call: ToolCall,
    pub binding: Option<ToolCallBinding>,
    pub text: Cow<'a, str>,
}

impl ToolActivationResult<'_> {
    pub(crate) fn into_owned(self) -> ToolActivationResult<'static> {
        ToolActivationResult {
            call: self.call,
            binding: self.binding,
            text: Cow::Owned(self.text.into_owned()),
        }
    }
}

/// Frozen tool catalog selected for one model invocation safe point.
///
/// Reloadable registries attach a binder that resolves model-produced calls against this exact
/// catalog generation. Static services may omit the binder and let Core use their ordinary live
/// binding method because their definitions cannot change during the invocation.
#[derive(Clone)]
pub struct ModelToolCatalogSnapshot {
    // Shared only after the invocation's wording and scope have been selected. Mutating a
    // derived catalog uses copy-on-write so an in-flight generation remains immutable.
    definitions: Arc<Vec<ToolDefinition>>,
    binder: Option<Arc<ModelToolCallBinder>>,
    session_visibility: BTreeMap<String, Arc<SessionVisibility>>,
    session_parameters: BTreeMap<String, Arc<SessionParameters>>,
    activated: BTreeSet<ash_protocol::ToolName>,
}

impl ModelToolCatalogSnapshot {
    /// Freezes one static catalog that continues to use the service's ordinary binder.
    pub fn new(definitions: Vec<ToolDefinition>) -> Self {
        Self {
            definitions: Arc::new(definitions),
            binder: None,
            session_visibility: BTreeMap::new(),
            session_parameters: BTreeMap::new(),
            activated: BTreeSet::new(),
        }
    }

    /// Freezes a reloadable catalog with the exact binder that produced its definitions.
    pub fn with_binder(
        mut self,
        binder: impl Fn(&ToolCall, ToolCallCaller) -> Result<Option<ToolCallBinding>, CoreError>
        + Send
        + Sync
        + 'static,
    ) -> Self {
        self.binder = Some(Arc::new(binder));
        self
    }

    /// Returns the definitions visible to this model invocation.
    pub fn definitions(&self) -> &[ToolDefinition] {
        &self.definitions
    }

    pub(crate) fn shared_definitions(&self) -> Arc<Vec<ToolDefinition>> {
        Arc::clone(&self.definitions)
    }

    /// Do not accept a function call when search is hosted, unavailable or out of scope.
    pub(crate) fn without_web_search_function(mut self) -> Self {
        if self
            .definitions
            .iter()
            .any(|tool| tool.name.as_str() == ash_protocol::ToolName::WEB_SEARCH)
        {
            Arc::make_mut(&mut self.definitions)
                .retain(|tool| tool.name.as_str() != ash_protocol::ToolName::WEB_SEARCH);
        }
        self
    }

    /// Narrows an owned tool's parameters after profile validation. The callback
    /// only runs if this tool survives the invocation's capability filters.
    pub fn bind_session_parameters(
        &mut self,
        name: &str,
        apply: impl for<'a> Fn(&'a SessionId, &'a mut serde_json::Value) -> ToolServiceFuture<'a, ()>
        + Send
        + Sync
        + 'static,
    ) {
        self.session_parameters
            .insert(name.to_owned(), Arc::new(apply));
    }

    /// Hide tools that require a live Session grant. Dispatch still checks the exact Thread.
    pub fn bind_session_visibility(
        &mut self,
        name: &str,
        visible: impl Fn(&SessionId) -> bool + Send + Sync + 'static,
    ) {
        self.session_visibility
            .insert(name.to_owned(), Arc::new(visible));
    }

    pub(crate) async fn for_session(mut self, session: &SessionId) -> Result<Self, CoreError> {
        if !self.session_visibility.is_empty() {
            Arc::make_mut(&mut self.definitions).retain(|definition| {
                self.session_visibility
                    .get(definition.name.as_str())
                    .is_none_or(|visible| visible(session))
            });
        }
        if !self.session_parameters.is_empty() {
            for definition in Arc::make_mut(&mut self.definitions) {
                if let Some(apply) = self.session_parameters.get(definition.name.as_str()) {
                    apply(session, &mut definition.parameters).await?;
                }
            }
        }
        Ok(self)
    }

    pub(crate) fn with_activated_names(
        mut self,
        activated: BTreeSet<ash_protocol::ToolName>,
    ) -> Self {
        self.activated = activated;
        self
    }

    pub(crate) fn activated_names(&self) -> &BTreeSet<ash_protocol::ToolName> {
        &self.activated
    }

    /// Applies captured model wording without changing tool identity, binding or parameter contracts.
    pub(crate) fn with_model_descriptions(
        mut self,
        instructions: &ash_protocol::TurnInstructions,
    ) -> Self {
        crate::context::apply_model_tool_descriptions(
            instructions,
            Arc::make_mut(&mut self.definitions).as_mut_slice(),
        );
        self
    }

    /// Restricts a host-selected invocation while preserving its exact catalog binder.
    pub fn restrict_to_names(mut self, names: &[ash_protocol::ToolName]) -> Self {
        Arc::make_mut(&mut self.definitions).retain(|definition| names.contains(&definition.name));
        self
    }

    /// Applies the same frozen capability ceiling to direct and nested catalogs.
    pub(crate) fn with_tool_scope(mut self, profile: &ash_protocol::ToolProfileSnapshot) -> Self {
        Arc::make_mut(&mut self.definitions)
            .retain(|definition| profile.allows_tool(&definition.name));
        self
    }

    /// Keeps frozen direct tools and definitions activated through validated search results.
    pub(crate) fn with_frozen_tool_names(
        mut self,
        profile: &ash_protocol::ToolProfileSnapshot,
    ) -> Self {
        Arc::make_mut(&mut self.definitions).retain(|definition| {
            profile.tool_names.contains(&definition.name)
                || self.activated.contains(&definition.name)
        });
        self
    }

    /// Appends definitions owned by Core while preserving the frozen binder for ordinary tools.
    #[cfg(feature = "code-mode")]
    pub(crate) fn with_additional_definitions(
        mut self,
        mut definitions: Vec<ToolDefinition>,
    ) -> Self {
        Arc::make_mut(&mut self.definitions).append(&mut definitions);
        self
    }

    /// Uses the frozen binder when the service supplied one.
    ///
    /// `None` means Core must use the static service's ordinary `bind_call` implementation.
    pub fn bind_call(
        &self,
        call: &ToolCall,
        caller: ToolCallCaller,
    ) -> Option<Result<Option<ToolCallBinding>, CoreError>> {
        if !self
            .definitions
            .iter()
            .any(|definition| definition.name == call.name)
        {
            return Some(Err(CoreError::Policy(format!(
                "Tool '{}' is not available in this frozen invocation",
                call.name
            ))));
        }
        self.binder.as_ref().map(|binder| binder(call, caller))
    }
}

/// Pairs successful results with their exact calls, in transcript result order.
pub(crate) fn tool_activation_results<'a>(
    items: impl IntoIterator<Item = &'a ThreadItem>,
) -> Result<Vec<ToolActivationResult<'a>>, CoreError> {
    let mut calls = BTreeMap::new();
    let mut results = Vec::new();
    for item in items {
        match item {
            ThreadItem::ToolCall {
                tool_call_id,
                name,
                arguments_json,
                binding,
                ..
            } => {
                let arguments = serde_json::from_str(arguments_json).map_err(|error| {
                    CoreError::Execution(format!(
                        "durable Tool Call arguments could not be reconstructed: {error}"
                    ))
                })?;
                calls.insert(
                    tool_call_id,
                    (
                        ToolCall {
                            id: tool_call_id.clone(),
                            name: name.clone(),
                            arguments,
                        },
                        binding.clone(),
                    ),
                );
            }
            ThreadItem::ToolResult {
                tool_call_id,
                text,
                is_error: false,
                ..
            } => results.push((tool_call_id, text.as_str())),
            _ => {}
        }
    }
    Ok(results
        .into_iter()
        .filter_map(|(id, text)| {
            let (call, binding) = calls.remove(id)?;
            Some(ToolActivationResult {
                call,
                binding,
                text: Cow::Borrowed(text),
            })
        })
        .collect())
}

use crate::CoreError;
use crate::model_tool_catalog::ModelToolCatalogSnapshot;
use crate::model_tool_catalog::ToolActivationResult;
use crate::tool_execution_facts::ToolExecutionFacts;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::AutoReviewGrant;
use ash_action_policy::DeterministicPolicyGrant;
use ash_action_policy::GrantId;
use ash_action_policy::PermissionBypassGrant;
use ash_async_utils::CancellationToken;
use ash_protocol::ActionApprovalRequest;
use ash_protocol::InteractionCancelReason;
use ash_protocol::RequestId;
use ash_protocol::RequestUserInput;
use ash_protocol::RequestUserInputResponse;
use ash_protocol::ReviewEvidence;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallBinding;
use ash_protocol::ToolCallCaller;
use ash_protocol::ToolCallId;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolOutputStream;
use ash_protocol::ToolSourceProvenance;
use ash_sandboxing::SandboxPolicy;
use core_api::AgentToolCatalog;
use core_api::ThreadUpdateSink;
use sha2::Digest;
use sha2::Sha256;
use std::collections::BTreeSet;
use std::sync::Arc;

pub use ash_context_fragments::ContextEvidence;
pub use ash_extension_api::ContextSourceRequest;

/// Supplies optional, low-trust evidence without owning context ordering or budget policy.
///
/// Implementations must return bounded data, preserve revision/provenance identities, observe
/// cancellation, and avoid mutating Thread state. Core treats all returned bodies as untrusted
/// user-level data and may omit them under budget pressure.
#[async_trait::async_trait]
pub trait ContextSource: Send + Sync {
    async fn collect(
        &self,
        request: &ContextSourceRequest<'_>,
        cancellation: &CancellationToken,
    ) -> Result<Vec<ContextEvidence>, CoreError>;
}

/// Receives transient, typed output from one running Tool Call.
///
/// Implementations publish best-effort output only. The durable Tool Result remains the
/// authoritative replay and recovery boundary.
pub trait ToolOutputSink: Send {
    fn emit(&mut self, stream: ToolOutputStream, text: String) -> Result<(), CoreError>;
}

/// Durable outcome of one user-input request raised while a Tool Call is already running.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ToolUserInputOutcome {
    Answered(RequestUserInputResponse),
    Cancelled(InteractionCancelReason),
}

/// A durable live request resolves with its response or cancellation.
pub type ToolInteractionFuture<'a, T> =
    std::pin::Pin<Box<dyn Future<Output = Result<T, CoreError>> + Send + 'a>>;

/// Core-owned interaction port available to a running Tool Call.
///
/// Implementations durably commit and route requests through the current Thread authority, then
/// wait for the exact response or cancellation. Tool services must never mutate Thread state or
/// contact product clients directly.
pub trait ToolInteractionService: Send + Sync {
    /// Resolves after input is committed for this call's Turn. Hosts without steering
    /// leave the wait pending until the caller's deadline or cancellation.
    fn wait_for_turn_input(&self) -> ToolInteractionFuture<'_, ()> {
        Box::pin(std::future::pending())
    }

    fn request_permissions_async<'a>(
        &'a self,
        _: ash_protocol::PermissionRequest,
    ) -> ToolInteractionFuture<'a, Option<ash_protocol::PermissionResponse>> {
        Box::pin(async move {
            Err(CoreError::Policy(
                "permission requests are unavailable in this host".into(),
            ))
        })
    }

    /// Commit an in-conversation message without blocking for a response.
    fn send_message_to_user_async(&self, _: String) -> ToolInteractionFuture<'_, ()> {
        Box::pin(async {
            Err(CoreError::Policy(
                "Async messages are unavailable in this host".into(),
            ))
        })
    }

    fn request_user_input_async<'a>(
        &'a self,
        request: RequestUserInput,
    ) -> ToolInteractionFuture<'a, ToolUserInputOutcome>;

    /// Checks existing network authority without prompting or requesting a model review.
    /// Hosts that only support interactive approval cannot authorize passive loads.
    fn check_network_async<'a>(
        &'a self,
        _request: &'a ash_action_policy::ActionReviewRequest,
        _cancellation: &'a CancellationToken,
    ) -> ToolInteractionFuture<'a, ash_protocol::ActionApprovalDecision> {
        Box::pin(async { Ok(ash_protocol::ActionApprovalDecision::Decline) })
    }

    /// Waits for a durable decision without changing the running process sandbox.
    fn approve_network_async<'a>(
        &'a self,
        request: &'a ash_action_policy::ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> ToolInteractionFuture<'a, ash_protocol::ActionApprovalDecision>;
}

/// Update sink used by hosts that do not expose live Thread subscriptions.
pub struct NoThreadUpdates;

impl ThreadUpdateSink for NoThreadUpdates {
    fn publish(&self, _: ThreadUpdateEnvelope) {}
}

/// Explicit authority under which a prepared tool call may execute.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ToolAuthorization {
    Sandboxed(SandboxPolicy),
    UnsandboxedGrant { grant_id: GrantId },
    ExecPolicyGranted(ExecPolicyToolGrant),
    AutoReviewed(AutoReviewedToolGrant),
    PermissionBypassed(PermissionBypassToolGrant),
    ApprovedOnce(OneTimeToolGrant),
}

/// Non-reusable deterministic-policy authority bound to one exact durable Tool Call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExecPolicyToolGrant {
    tool_call_id: ToolCallId,
    policy_grant: DeterministicPolicyGrant,
}

impl ExecPolicyToolGrant {
    pub(crate) fn new(tool_call_id: ToolCallId, policy_grant: DeterministicPolicyGrant) -> Self {
        Self {
            tool_call_id,
            policy_grant,
        }
    }

    pub fn tool_call_id(&self) -> &ToolCallId {
        &self.tool_call_id
    }

    pub fn policy_grant(&self) -> &DeterministicPolicyGrant {
        &self.policy_grant
    }
}

/// Non-reusable automatic-review authority bound to one exact durable Tool Call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AutoReviewedToolGrant {
    tool_call_id: ToolCallId,
    policy_grant: AutoReviewGrant,
}

impl AutoReviewedToolGrant {
    pub(crate) fn new(tool_call_id: ToolCallId, policy_grant: AutoReviewGrant) -> Self {
        Self {
            tool_call_id,
            policy_grant,
        }
    }

    pub fn tool_call_id(&self) -> &ToolCallId {
        &self.tool_call_id
    }

    pub fn policy_grant(&self) -> &AutoReviewGrant {
        &self.policy_grant
    }
}

/// Non-reusable permission-bypass authority bound to one exact durable Tool Call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PermissionBypassToolGrant {
    tool_call_id: ToolCallId,
    policy_grant: PermissionBypassGrant,
}

impl PermissionBypassToolGrant {
    pub(crate) fn new(tool_call_id: ToolCallId, policy_grant: PermissionBypassGrant) -> Self {
        Self {
            tool_call_id,
            policy_grant,
        }
    }

    pub fn tool_call_id(&self) -> &ToolCallId {
        &self.tool_call_id
    }

    pub fn policy_grant(&self) -> &PermissionBypassGrant {
        &self.policy_grant
    }
}

/// A non-reusable user grant bound to one durable interaction and exact Tool Call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OneTimeToolGrant {
    request_id: RequestId,
    tool_call_id: ToolCallId,
    approval: ActionApprovalRequest,
}

impl OneTimeToolGrant {
    pub(crate) fn new(
        request_id: RequestId,
        tool_call_id: ToolCallId,
        approval: ActionApprovalRequest,
    ) -> Self {
        Self {
            request_id,
            tool_call_id,
            approval,
        }
    }

    pub fn request_id(&self) -> &RequestId {
        &self.request_id
    }

    pub fn tool_call_id(&self) -> &ToolCallId {
        &self.tool_call_id
    }

    pub fn approval(&self) -> &ActionApprovalRequest {
        &self.approval
    }
}

/// Preparation and execution borrow their inputs until the service finishes.
pub type ToolServiceFuture<'a, T = ToolExecutionOutput> =
    std::pin::Pin<Box<dyn Future<Output = Result<T, CoreError>> + Send + 'a>>;

/// Read-only preparation of one streamed call, without reserving execution state.
pub struct ToolReviewPreview {
    pub binding: ToolCallBinding,
    pub request: ActionReviewRequest,
    pub evidence: Vec<ReviewEvidence>,
}

/// A check over the successful results of this turn. No I/O or tool execution.
pub trait AnswerReview: Send + Sync {
    /// Optional static guidance selected by the tool for this step, before context budgeting.
    fn guidance(&self) -> Option<&'static str> {
        None
    }

    /// Returns bounded feedback for a private retry, or None to accept the answer.
    fn correction(
        &self,
        draft: &str,
        response: &ash_protocol::ModelResponse,
    ) -> Option<AnswerCorrection>;

    /// A requested source audit may first need the original behind an index entry.
    fn prepare_audit(&self, _draft: &str) -> Option<AnswerCorrection> {
        None
    }

    /// Only substantive drafts that pass the local checks need a separate inference.
    fn audit(&self, _draft: &str) -> Option<AnswerAudit> {
        None
    }
}

/// A one-based reference to an image already in a successful result, never a URL to fetch.
pub struct AuditImage {
    pub result_id: ToolCallId,
    pub index: usize,
    pub passage: usize,
}

/// A private check with the current model. Core owns the model selection,
/// request isolation, cancellation and accounting. The tool owns the evidence and rubric.
pub struct AnswerAudit {
    pub instructions: &'static str,
    /// Tool-specific format guidance for a malformed review, never a transport retry.
    pub format_retry: &'static str,
    /// Serialized untrusted data. Never elevated to the instruction channel.
    pub input: String,
    pub images: Vec<AuditImage>,
    pub evaluate: Box<dyn Fn(&str) -> AuditVerdict + Send + Sync>,
    pub fallback: &'static str,
}

pub enum AuditVerdict {
    Supported,
    Correct(AnswerCorrection),
    /// A malformed or incomplete review is not evidence in favor of the draft.
    Inconclusive,
}

pub struct AnswerCorrection {
    /// Trusted static guidance only. A focused retry can narrow, never expand, the tool list.
    pub instruction: &'static str,
    pub focus: Option<ash_protocol::ToolName>,
    /// Keep untrusted evidence at tool-result priority, outside system instructions.
    pub result_id: ToolCallId,
    pub feedback: String,
    /// Trusted plain text used if correction is exhausted or the evidence was compacted.
    pub fallback: &'static str,
}

/// Executes tools selected and durably recorded by Core.
///
/// Implementations expose immutable definitions and execute only the exact materialized call
/// passed by Core. They must enforce their sandbox and resource policy, preserve the call ID, and
/// never mutate Thread state directly.
#[async_trait::async_trait]
pub trait ToolService: Send + Sync {
    /// Opt in only when the current turn has evidence owned by this service.
    fn answer_review(
        &self,
        _: &[ToolActivationResult<'_>],
        _: &str,
    ) -> Option<Box<dyn AnswerReview>> {
        None
    }

    /// Opt in only when preparation can be discarded without pinning the call,
    /// registering an execution, or interacting with the user.
    fn preview_review<'a>(
        &'a self,
        _: &'a ToolCall,
        _: &'a ToolExecutionFacts,
    ) -> ToolServiceFuture<'a, Option<ToolReviewPreview>> {
        Box::pin(async { Ok(None) })
    }

    /// Opt in only when this resolved handler can run alongside other readers.
    fn supports_parallel(&self, _call: &ToolCall) -> bool {
        false
    }

    fn definitions(&self) -> Vec<ToolDefinition>;

    /// Captures Session-specific parameter providers from this exact catalog generation.
    fn bind_session_parameters(&self, _catalog: &mut ModelToolCatalogSnapshot) {}

    /// Returns canonical definitions for infrastructure whose exposure depends on a live catalog.
    /// These definitions may verify a frozen profile and grant no invocation authority.
    fn conditional_tool_definitions(&self) -> Vec<ToolDefinition> {
        Vec::new()
    }

    /// Returns the full Agent capability ceiling, including eligible deferred tools and sets.
    fn agent_tool_catalog(&self) -> AgentToolCatalog {
        AgentToolCatalog {
            tools: self
                .definitions()
                .into_iter()
                .map(|tool| tool.name)
                .collect(),
            sets: self.tool_sets(),
        }
    }

    /// Creates a view that pins in-flight calls independently of other Turns. Core keeps the view
    /// across approval waits and releases it on completion or interruption.
    fn scoped_to_turn(
        &self,
        _: &ash_protocol::ThreadId,
        _: &ash_protocol::TurnId,
    ) -> Option<Arc<dyn ToolService>> {
        None
    }

    /// Releases process-local execution state after Core commits this call's terminal result.
    fn finish_call(&self, _: &ash_action_policy::ToolCallScope) {}

    /// Releases unfinished calls and resources shared across calls when a Turn ends.
    /// A service can still own Turn resources after its last call has finished.
    fn finish_turn(&self, _: &ash_protocol::ThreadId, _: &ash_protocol::TurnId) {}

    /// Semantic category contributed by the capability owner. Unclassified external tools
    /// remain selectable by exact identity, without guessing their behavior from their names.
    fn tool_category(&self, _: &ash_protocol::ToolName) -> Option<ash_protocol::ToolCategory> {
        None
    }

    /// Product-authored reusable membership; external adapters cannot acquire membership by category.
    fn tool_set(&self, _: &ash_protocol::ToolName) -> Option<&'static str> {
        None
    }

    /// Reusable sets supplied by capability owners; provider groupings are separate metadata.
    fn tool_sets(&self) -> Vec<ash_protocol::ToolSetDefinition> {
        let mut sets = std::collections::BTreeMap::<String, Vec<ash_protocol::ToolName>>::new();
        for definition in self.definitions() {
            if let Some(id) = self.tool_set(&definition.name) {
                sets.entry(id.into()).or_default().push(definition.name);
            }
        }
        sets.into_iter()
            .map(|(id, tools)| ash_protocol::ToolSetDefinition { id, tools })
            .collect()
    }

    /// Resolves capability groups against the complete catalog, including deferred tools.
    fn resolve_tool_scope(
        &self,
        scope: &ash_protocol::ToolScope,
    ) -> Result<Vec<ash_protocol::ToolName>, CoreError> {
        scope.validate().map_err(CoreError::InvalidInput)?;
        if scope.profile.is_some() {
            return Err(CoreError::InvalidInput(
                "Product profiles require the product tool registry".into(),
            ));
        }
        let definitions = self.definitions();
        if scope.sets.iter().any(|id| {
            !definitions
                .iter()
                .any(|definition| self.tool_set(&definition.name) == Some(id.as_str()))
        }) {
            return Err(CoreError::InvalidInput(
                "Tool scope contains an unknown tool set".into(),
            ));
        }
        if scope.tools.iter().any(|name| {
            !definitions
                .iter()
                .any(|definition| &definition.name == name)
        }) {
            return Err(CoreError::InvalidInput(
                "Tool scope contains an unknown tool".into(),
            ));
        }
        Ok(definitions
            .into_iter()
            .filter(|definition| {
                scope.includes(
                    &definition.name,
                    self.tool_category(&definition.name),
                    self.tool_set(&definition.name),
                )
            })
            .map(|definition| definition.name)
            .collect())
    }

    /// Definitions admitted for an App on this provider. They need not be available to models.
    fn app_tool_definitions(&self) -> Vec<ToolDefinition> {
        Vec::new()
    }

    /// Lists the immutable MCP Tool contracts visible to this origin's App.
    fn list_app_tools(
        &self,
        _origin: &ToolCall,
        _binding: &ToolCallBinding,
    ) -> Result<Vec<serde_json::Value>, CoreError> {
        Err(CoreError::Policy(
            "this tool provider does not support App catalogs".into(),
        ))
    }

    /// Selects a same-origin App tool and freezes its executable binding without executing it.
    fn resolve_app_tool_call(
        &self,
        _origin: &ToolCall,
        _binding: &ToolCallBinding,
        _name: &str,
        _arguments: serde_json::Value,
        _id: ash_protocol::ToolCallId,
    ) -> Result<(ToolCall, ToolCallBinding), CoreError> {
        Err(CoreError::Policy(
            "this tool provider does not support App calls".into(),
        ))
    }

    /// Reads a user-selected resource through a validated originating tool service.
    /// Non-resource providers reject this optional capability; callers must validate the frozen binding first.
    async fn read_resource(
        &self,
        _call: &ToolCall,
        _uri: &str,
        _cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<ash_protocol::ToolOutputArtifact, CoreError> {
        Err(CoreError::Execution(
            "this tool provider cannot read resources".into(),
        ))
    }

    /// Declares a call's transcript activity independently of execution authorization.
    fn activity(&self, _call: &ToolCall) -> Option<ash_protocol::ToolActivity> {
        None
    }

    /// Freezes the exact host definition and stable source chain selected for a model Tool Call.
    ///
    /// The default bridge hashes the canonical protocol definition at generation zero. A
    /// generation-bound registry must override this method with its exact definition digest and
    /// stable source chain before Core commits the call.
    fn bind_call(
        &self,
        call: &ToolCall,
        caller: ToolCallCaller,
    ) -> Result<Option<ToolCallBinding>, CoreError> {
        let definition = self
            .definitions()
            .into_iter()
            .find(|definition| definition.name == call.name)
            .ok_or_else(|| {
                CoreError::Execution(format!("tool definition is unavailable: {}", call.name))
            })?;
        let canonical = serde_json::to_vec(&definition)
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        let source_chain = self.source_provenance(&call.name);
        Ok(Some(ToolCallBinding {
            registry_incarnation: None,
            registry_generation: 0,
            definition_digest: format!("sha256:{:x}", Sha256::digest(canonical)),
            source_chain: if source_chain.is_empty() {
                vec![ToolSourceProvenance::System {
                    id: "tool-service".into(),
                }]
            } else {
                source_chain
            },
            activity: self.activity(call),
            caller,
        }))
    }

    /// Verifies that a durable call still maps to the exact frozen definition and source chain.
    ///
    /// Implementations must not silently accept a same-named tool from a newer generation.
    fn validate_call_binding(
        &self,
        call: &ToolCall,
        binding: Option<&ToolCallBinding>,
    ) -> Result<(), CoreError> {
        let Some(binding) = binding else {
            return Ok(());
        };
        let expected = self
            .bind_call(call, binding.caller.clone())?
            .ok_or_else(|| CoreError::Execution("tool binding is unavailable".into()))?;
        if !expected.matches_execution_source(binding) {
            return Err(CoreError::Execution(format!(
                "tool {} no longer matches its durable definition and source binding",
                call.name
            )));
        }
        Ok(())
    }

    /// Returns a stable, secret-free source chain for a callable tool definition.
    fn source_provenance(&self, _: &ash_protocol::ToolName) -> Vec<ToolSourceProvenance> {
        Vec::new()
    }

    /// Selects the exact definitions visible to the next model invocation.
    ///
    /// Implementations with no deferred catalog retain the complete definition set. Registry-backed
    /// implementations must include their direct tools and may additionally expose only the
    /// generation-validated names supplied in `activated`.
    fn model_definitions(
        &self,
        activated: &BTreeSet<ash_protocol::ToolName>,
    ) -> Result<Vec<ToolDefinition>, CoreError> {
        let _ = activated;
        Ok(self.definitions())
    }

    /// Validates search results and freezes definitions and binding authority for one model call.
    ///
    /// Reloadable implementations resolve results and bind calls against the same immutable
    /// registry snapshot, even when a replacement is published during the invocation.
    fn model_catalog_snapshot(
        &self,
        results: &mut dyn Iterator<Item = &ToolActivationResult<'_>>,
    ) -> Result<ModelToolCatalogSnapshot, CoreError> {
        let mut activated = BTreeSet::new();
        for result in results {
            activated.extend(self.activated_tool_names(result)?);
        }
        let mut catalog = ModelToolCatalogSnapshot::new(self.model_definitions(&activated)?)
            .with_activated_names(activated);
        self.bind_session_parameters(&mut catalog);
        Ok(catalog)
    }

    /// Freezes the tools eligible for nested execution in one cell. Registry-backed
    /// services must exclude hidden and direct-model-only tools before returning this catalog.
    fn code_mode_catalog_snapshot(
        &self,
        results: &mut dyn Iterator<Item = &ToolActivationResult<'_>>,
    ) -> Result<ModelToolCatalogSnapshot, CoreError> {
        self.model_catalog_snapshot(results)
    }

    /// Interprets one successful tool result as additive model-tool activation.
    ///
    /// Ordinary tools return no names. A tool-search implementation must validate its own result,
    /// call binding, source identity and definition digest before returning names. Stale bindings
    /// may be omitted when the current registry no longer offers the same source or contract.
    fn activated_tool_names(
        &self,
        _: &ToolActivationResult<'_>,
    ) -> Result<Vec<ash_protocol::ToolName>, CoreError> {
        Ok(Vec::new())
    }

    /// Returns a durable client interaction required to execute this exact Tool Call.
    ///
    /// Ordinary host and MCP tools return `None`. Dynamic tools return a request carrying the same
    /// Tool Call identity. Core persists and routes the request only after policy authorization;
    /// implementations must not contact a client or perform the action from this method.
    fn execution_interaction(
        &self,
        _: &ToolCall,
    ) -> Result<Option<ash_protocol::AgentRequest>, CoreError> {
        Ok(None)
    }

    /// Converts a resolved execution interaction into the canonical Tool execution outcome.
    ///
    /// Implementations must validate request kind, Tool Call identity, and output shape. Returning
    /// `None` declares that the response is not owned by this tool service.
    fn resolve_execution_interaction(
        &self,
        _: &ToolCall,
        _: &ash_protocol::AgentRequest,
        _: &ash_protocol::AgentResponse,
    ) -> Result<Option<ToolExecutionOutput>, CoreError> {
        Ok(None)
    }

    /// Materializes a call using the durable Session and Turn identity that will execute it.
    ///
    /// Session-scoped services use this hook when their authorized resource set cannot be selected
    /// safely from the Tool Call alone. Other services retain the ordinary preparation path.
    /// Materializes a review bound to the current call and its execution facts.
    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        facts: &'a ToolExecutionFacts,
    ) -> ToolServiceFuture<'a, ActionReviewRequest>;

    /// Collects bounded, secret-free evidence needed to interpret an otherwise opaque action.
    ///
    /// Implementations may inspect local state but must not perform the proposed action, use
    /// credentials, access the network, or mutate anything. Repository and file contents must be
    /// labeled as untrusted evidence by their constructors.
    fn review_evidence(&self, _: &ToolCall) -> Result<Vec<ReviewEvidence>, CoreError> {
        Ok(Vec::new())
    }

    /// Async execution boundary for Core and forwarding services.
    /// Executes an authorized call and streams output until completion or cancellation.
    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        facts: &'a ToolExecutionFacts,
        interactions: Arc<dyn ToolInteractionService>,
        sink: &'a mut dyn ToolOutputSink,
    ) -> ToolServiceFuture<'a>;
}

/// Tool service used by hosts that expose no tools.
pub struct NoTools;

impl ToolService for NoTools {
    fn definitions(&self) -> Vec<ToolDefinition> {
        Vec::new()
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a ToolAuthorization,
        _: &'a CancellationToken,
        _: &'a crate::ToolExecutionFacts,
        _: std::sync::Arc<dyn crate::ToolInteractionService>,
        _: &'a mut dyn crate::ToolOutputSink,
    ) -> crate::ToolServiceFuture<'a> {
        Box::pin(async move {
            Ok(ToolExecutionOutput::Failure(format!(
                "tool is not available: {}",
                call.name
            )))
        })
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        _: &'a crate::ToolExecutionFacts,
    ) -> crate::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            Err(CoreError::Policy(format!(
                "tool is not available for policy review: {}",
                call.name
            )))
        })
    }
}

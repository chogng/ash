use std::sync::Arc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::GrantId;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_config::ToolSearchModeConfig;
use ash_core::ToolActivationResult;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::CapabilitySet;
use ash_protocol::ContentDigest;
use ash_protocol::ToolActivity;
use ash_protocol::ToolCall;
use ash_protocol::ToolDefinition as ProtocolToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_semantic_model::EmbeddingInvoker;
use ash_semantic_model::EmbeddingRequest;
use ash_semantic_model::SemanticModelError;
use ash_tools::TOOL_SEARCH_TOOL_NAME;
use ash_tools::ToolBinding;
use ash_tools::ToolExposure;
use ash_tools::ToolRegistrySnapshot;
use ash_tools::ToolSearchLimit;
use ash_tools::ToolSearchQuery;
use ash_tools::ToolSearchQuerySyntax;
use core_api::CoreError;

pub(crate) mod configuration;
mod embedding;

use embedding::ToolSearchEmbeddingRuntime;

use super::ToolCompositionError;

const TOOL_SEARCH_EMBEDDING_PROBE_TEXT: &str = "ash tool search embedding readiness probe";
const TOOL_SEARCH_POLICY_REVISION: &str = "tool-search-v1";

#[derive(Clone)]
pub(crate) struct ToolSearchOptions {
    state: ToolSearchOptionState,
}

#[derive(Clone)]
enum ToolSearchOptionState {
    Lexical {
        embedding_candidate: Option<Arc<dyn EmbeddingInvoker>>,
    },
    Hybrid {
        embedding: Arc<dyn EmbeddingInvoker>,
    },
    Unavailable {
        reason: Arc<str>,
    },
}

impl ToolSearchOptions {
    pub(crate) fn new() -> Self {
        Self {
            state: ToolSearchOptionState::Lexical {
                embedding_candidate: None,
            },
        }
    }

    #[cfg(test)]
    pub(crate) fn mode(&self) -> ToolSearchModeConfig {
        match self.state {
            ToolSearchOptionState::Lexical { .. } => ToolSearchModeConfig::Lexical,
            ToolSearchOptionState::Hybrid { .. } | ToolSearchOptionState::Unavailable { .. } => {
                ToolSearchModeConfig::HybridEmbedding
            }
        }
    }

    pub(crate) fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            state: ToolSearchOptionState::Unavailable {
                reason: Arc::from(reason.into()),
            },
        }
    }

    pub(crate) fn with_embedding(
        mut self,
        embedding: Arc<dyn EmbeddingInvoker>,
    ) -> Result<Self, ToolCompositionError> {
        match &mut self.state {
            ToolSearchOptionState::Lexical {
                embedding_candidate,
            } => *embedding_candidate = Some(embedding),
            ToolSearchOptionState::Hybrid { .. } | ToolSearchOptionState::Unavailable { .. } => {
                return Err(ToolCompositionError(
                    "tool-search embedding adapter must be installed before hybrid mode is enabled"
                        .into(),
                ));
            }
        }
        Ok(self)
    }

    pub(crate) fn with_mode(
        self,
        mode: ToolSearchModeConfig,
    ) -> Result<Self, ToolCompositionError> {
        match (self.state, mode) {
            (state @ ToolSearchOptionState::Lexical { .. }, ToolSearchModeConfig::Lexical)
            | (
                state @ ToolSearchOptionState::Hybrid { .. },
                ToolSearchModeConfig::HybridEmbedding,
            )
            | (
                state @ ToolSearchOptionState::Unavailable { .. },
                ToolSearchModeConfig::HybridEmbedding,
            ) => Ok(Self { state }),
            (
                ToolSearchOptionState::Lexical {
                    embedding_candidate,
                },
                ToolSearchModeConfig::HybridEmbedding,
            ) => {
                let embedding = embedding_candidate.ok_or_else(|| {
                    ToolCompositionError(
                        "hybrid embedding tool search requires an installed embedding adapter"
                            .into(),
                    )
                })?;
                Self::probe_embedding(embedding.as_ref())?;
                Ok(Self {
                    state: ToolSearchOptionState::Hybrid { embedding },
                })
            }
            (_, ToolSearchModeConfig::Lexical) => Ok(Self::new()),
        }
    }

    fn runtime_state(&self, registry: Arc<ToolRegistrySnapshot>) -> ToolSearchRuntimeState {
        match &self.state {
            ToolSearchOptionState::Lexical { .. } => ToolSearchRuntimeState::Lexical,
            ToolSearchOptionState::Hybrid { embedding } => ToolSearchRuntimeState::Hybrid(
                ToolSearchEmbeddingRuntime::new(registry, Arc::clone(embedding)),
            ),
            ToolSearchOptionState::Unavailable { reason } => {
                ToolSearchRuntimeState::Unavailable(Arc::clone(reason))
            }
        }
    }

    fn probe_embedding(embedding: &dyn EmbeddingInvoker) -> Result<(), ToolCompositionError> {
        let request = EmbeddingRequest::new(vec![TOOL_SEARCH_EMBEDDING_PROBE_TEXT.into()])
            .map_err(|error| ToolCompositionError(error.to_string()))?;
        let response = embedding.embed(&request).map_err(|error| {
            ToolCompositionError(format!(
                "hybrid embedding tool-search readiness probe failed: {error}"
            ))
        })?;
        if response.vectors().len() != 1 {
            return Err(ToolCompositionError(format!(
                "hybrid embedding tool-search readiness probe returned {} vectors instead of 1",
                response.vectors().len()
            )));
        }
        let magnitude = response.vectors()[0]
            .values()
            .iter()
            .map(|value| value * value)
            .sum::<f32>();
        if magnitude == 0.0 {
            return Err(ToolCompositionError(
                "hybrid embedding tool-search readiness probe returned a zero vector".into(),
            ));
        }
        Ok(())
    }
}

impl Default for ToolSearchOptions {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(serde::Deserialize)]
struct ToolSearchArguments {
    query: String,
    limit: Option<usize>,
    #[serde(default)]
    strategy: ToolSearchStrategy,
}

#[derive(Clone, Copy, Default, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
enum ToolSearchStrategy {
    #[default]
    Bm25,
    Regex,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
struct ToolSearchOutput {
    registry_generation: u64,
    tools: Vec<ToolSearchOutputMatch>,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
struct ToolSearchOutputMatch {
    name: ToolName,
    description: String,
    definition_digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_digest: Option<ContentDigest>,
    score: u64,
}

pub(super) struct ToolSearchRuntime {
    registry: Arc<ToolRegistrySnapshot>,
    pub(super) definition: ProtocolToolDefinition,
    state: ToolSearchRuntimeState,
}

enum ToolSearchRuntimeState {
    Lexical,
    Hybrid(ToolSearchEmbeddingRuntime),
    Unavailable(Arc<str>),
}

impl ToolSearchRuntime {
    pub(super) fn new(
        registry: Arc<ToolRegistrySnapshot>,
        definition: ProtocolToolDefinition,
        options: &ToolSearchOptions,
    ) -> Self {
        Self {
            state: options.runtime_state(Arc::clone(&registry)),
            registry,
            definition,
        }
    }

    fn query(&self, call: &ToolCall) -> Result<ToolSearchQuery, CoreError> {
        if call.name != self.definition.name {
            return Err(CoreError::Policy(format!(
                "tool search cannot handle call for {}",
                call.name
            )));
        }
        let arguments = serde_json::from_value::<ToolSearchArguments>(call.arguments.clone())
            .map_err(|error| {
                CoreError::Policy(format!("invalid tool search arguments: {error}"))
            })?;
        let limit = arguments
            .limit
            .map(ToolSearchLimit::new)
            .transpose()
            .map_err(|error| CoreError::Policy(error.to_string()))?
            .unwrap_or_default();
        match arguments.strategy {
            ToolSearchStrategy::Bm25 => ToolSearchQuery::new(arguments.query, limit),
            ToolSearchStrategy::Regex => ToolSearchQuery::regex(arguments.query, limit),
        }
        .map_err(|error| CoreError::Policy(error.to_string()))
    }

    fn prepare_review(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        let query = self.query(call)?;
        let canonical = serde_json::to_vec(&serde_json::json!({
            "registry_generation": self.registry.generation().get(),
            "query": query.text(),
            "limit": query.limit().get(),
            "strategy": match query.syntax() {
                ToolSearchQuerySyntax::NaturalLanguage => "bm25",
                ToolSearchQuerySyntax::Regex => "regex",
            },
        }))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        Ok(ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::SystemOperation,
                "search the current authorized tool registry",
                CapabilitySet::new([]),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, TOOL_SEARCH_TOOL_NAME),
            SandboxCompatibility::NotApplicable {
                reason: "tool search reads only an immutable in-process registry".into(),
            },
            ActionPolicyRevision::new(TOOL_SEARCH_POLICY_REVISION),
        ))
    }

    fn excluded(&self, facts: &ToolExecutionFacts) -> Vec<ToolName> {
        self.registry
            .entries()
            .iter()
            .filter(|entry| {
                entry.exposure() == ToolExposure::Deferred
                    && !facts.allows_tool(entry.definition().name())
            })
            .map(|entry| entry.definition().name().clone())
            .collect()
    }
    async fn execute_selected(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        disabled: &[ToolName],
    ) -> Result<ToolExecutionOutput, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        if !matches!(authorization, ToolAuthorization::UnsandboxedGrant { .. }) {
            return Err(CoreError::Policy(
                "tool search requires the host's read-only registry grant".into(),
            ));
        }
        let query = self.query(call)?;
        let result = match (&self.state, query.syntax()) {
            (ToolSearchRuntimeState::Hybrid(embedding), ToolSearchQuerySyntax::NaturalLanguage) => {
                embedding
                    .search(&query, disabled, cancellation)
                    .await
                    .map_err(|error| match error {
                        SemanticModelError::Cancelled(reason) => CoreError::Cancelled(reason),
                        error => CoreError::Execution(format!(
                            "hybrid embedding tool search is unavailable: {error}"
                        )),
                    })?
            }
            (
                ToolSearchRuntimeState::Unavailable(reason),
                ToolSearchQuerySyntax::NaturalLanguage,
            ) => {
                return Err(CoreError::Execution(format!(
                    "hybrid embedding tool search is unavailable: {reason}"
                )));
            }
            (ToolSearchRuntimeState::Lexical, ToolSearchQuerySyntax::NaturalLanguage)
            | (_, ToolSearchQuerySyntax::Regex) => self.registry.search_excluding(&query, disabled),
        };
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let output = ToolSearchOutput {
            registry_generation: result.registry_generation().get(),
            tools: result
                .matches()
                .iter()
                .filter(|matched| !disabled.contains(matched.loadable().definition().name()))
                .map(|matched| ToolSearchOutputMatch {
                    name: matched.loadable().definition().name().clone(),
                    description: matched.loadable().definition().description().to_owned(),
                    definition_digest: matched.loadable().binding().definition_digest().to_string(),
                    source_digest: Some(tool_search_source_digest(matched.loadable().binding())),
                    score: matched.score().get(),
                })
                .collect(),
        };
        serde_json::to_string(&output)
            .map(ToolExecutionOutput::Success)
            .map_err(|error| CoreError::Execution(error.to_string()))
    }

    pub(super) fn activated_tool_names(
        &self,
        result: &ToolActivationResult<'_>,
    ) -> Result<Vec<ToolName>, CoreError> {
        if result.call.name != self.definition.name {
            return Ok(Vec::new());
        }
        let output = serde_json::from_str::<ToolSearchOutput>(&result.text).map_err(|error| {
            CoreError::Execution(format!("invalid durable tool search result: {error}"))
        })?;
        if result
            .binding
            .as_ref()
            .is_some_and(|binding| output.registry_generation != binding.registry_generation)
        {
            return Err(CoreError::Execution(
                "tool search result does not match its call's registry generation".into(),
            ));
        }
        let same_generation = output.registry_generation == self.registry.generation().get();
        Ok(output
            .tools
            .into_iter()
            .filter_map(|matched| {
                let entry = self.registry.resolve(&matched.name)?;
                if entry.exposure() != ToolExposure::Deferred
                    || entry.binding().definition_digest().as_str() != matched.definition_digest
                {
                    return None;
                }
                // Older results can only establish the source while their registry is current.
                let same_source = match matched.source_digest {
                    Some(digest) => digest == tool_search_source_digest(entry.binding()),
                    None => same_generation,
                };
                same_source.then_some(matched.name)
            })
            .collect())
    }
}

impl ToolService for ToolSearchRuntime {
    fn definitions(&self) -> Vec<ProtocolToolDefinition> {
        vec![self.definition.clone()]
    }

    fn activity(&self, _: &ToolCall) -> Option<ToolActivity> {
        Some(ToolActivity::Search {
            target: "tools".into(),
        })
    }

    fn prepare(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        self.prepare_review(call)
    }

    fn execute(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        ash_async_utils::block_on(self.execute_selected(call, authorization, cancellation, &[]))
    }

    fn execute_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolExecutionOutput, CoreError> {
        ash_async_utils::block_on(self.execute_selected(
            call,
            authorization,
            cancellation,
            &self.excluded(facts),
        ))
    }
    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        facts: &'a ToolExecutionFacts,
        _: Arc<dyn ash_core::ToolInteractionService>,
        _: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move {
            self.execute_selected(call, authorization, cancellation, &self.excluded(facts))
                .await
        })
    }

    fn execute_streaming_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        _: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.execute_with_facts(call, authorization, cancellation, facts)
    }
}

fn tool_search_source_digest(binding: &ToolBinding) -> ContentDigest {
    let bytes = serde_json::to_vec(binding.source_chain()).expect("serializable tool provenance");
    ContentDigest::sha256(&bytes)
}

pub(super) fn tool_search_definition() -> ProtocolToolDefinition {
    ProtocolToolDefinition {
        name: ToolName::new(TOOL_SEARCH_TOOL_NAME).expect("static tool search name is valid"),
        description: crate::tool_descriptions::TOOL_SEARCH.into(),
        parameters: serde_json::json!({
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": "Natural-language description of the capability to load."
                },
                "limit": {
                    "type": ["integer", "null"],
                    "minimum": 1,
                    "maximum": 32,
                    "description": "Maximum matches to load. Use null for the default."
                },
                "strategy": {
                    "type": "string",
                    "enum": ["bm25", "regex"],
                    "description": "Use bm25 for natural-language capability queries or regex for explicit catalog patterns."
                }
            },
            "required": ["query", "limit", "strategy"],
            "additionalProperties": false
        }),
        strict: true,
    }
}

pub(super) fn decide_tool_search(
    request: &ActionReviewRequest,
    cancellation: &CancellationToken,
) -> Result<ExecutionDecision, CoreError> {
    cancellation
        .check()
        .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
    if request.action_policy_revision().as_str() != TOOL_SEARCH_POLICY_REVISION
        || request.provenance().source() != &ActionSource::BuiltInTool
        || request.provenance().source_id() != TOOL_SEARCH_TOOL_NAME
        || request.action().kind() != &ActionKind::SystemOperation
        || !request.action().required_capabilities().is_empty()
    {
        return Err(CoreError::Policy(
            "tool search policy rejected an action outside its read-only registry contract".into(),
        ));
    }
    Ok(ExecutionDecision::RunUnsandboxed {
        grant_id: GrantId::new("tool-search-read-only"),
    })
}

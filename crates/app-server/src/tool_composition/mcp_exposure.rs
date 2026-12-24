use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::GrantId;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolInteractionService;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::AgentRequest;
use ash_protocol::AgentResponse;
use ash_protocol::CapabilitySet;
use ash_protocol::ReviewEvidence;
use ash_protocol::ToolCall;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolSourceProvenance;
use ash_tools::ToolRegistrySnapshot;
use ash_tools::ToolSearchLimit;
use ash_tools::ToolSearchQuery;
use ash_tools::to_protocol_tool_definition;
use core_api::CoreError;
use sha2::Digest;
use sha2::Sha256;

pub(super) const MCP_SEARCH_TOOLS_NAME: &str = "search_tools";
pub(super) const MCP_CALL_TOOL_NAME: &str = "call_mcp_tool";
const MCP_DIRECT_TOOL_LIMIT: usize = 15;
const MCP_DIRECT_TOKEN_LIMIT: usize = 5_000;
const MCP_SEARCH_RESULT_LIMIT: usize = 5;
const MCP_SEARCH_QUERY_BYTE_LIMIT: usize = 1_000;
const MCP_CATALOG_POLICY_REVISION: &str = "mcp-catalog-search-v1";

pub(super) fn should_defer_mcp_catalog(definitions: &[ToolDefinition]) -> bool {
    definitions.len() > MCP_DIRECT_TOOL_LIMIT
        || estimate_definition_tokens(definitions) > MCP_DIRECT_TOKEN_LIMIT
}

pub(super) fn is_github_issue_tool(
    sources: &[ToolSourceProvenance],
    status: &ash_mcp_extension::McpRuntimeStatusSnapshot,
) -> bool {
    sources.iter().any(|source| {
        let ToolSourceProvenance::Mcp {
            server_id,
            remote_name,
            catalog_generation,
            connection_generation,
        } = source
        else {
            return false;
        };
        // The host obtains the origin from the configured transport. MCP tool metadata and
        // user-chosen server names cannot claim membership in a product tool set.
        matches!(
            remote_name.as_str(),
            "issue_read"
                | "list_issues"
                | "search_issues"
                | "issue_write"
                | "add_issue_comment"
                | "get_label"
        ) && status.server(server_id).is_some_and(|server| {
            server.state == ash_mcp_extension::McpServerRuntimeState::Connected
                && server.http_origin.as_deref() == Some("https://api.githubcopilot.com")
                && server.catalog_generation == *catalog_generation
                && server.connection_generation == Some(*connection_generation)
        })
    })
}

pub(super) fn decide_mcp_catalog_search(
    request: &ActionReviewRequest,
    cancellation: &CancellationToken,
) -> Result<ExecutionDecision, CoreError> {
    cancellation
        .check()
        .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
    if request.action_policy_revision().as_str() != MCP_CATALOG_POLICY_REVISION
        || request.provenance().source() != &ActionSource::BuiltInTool
        || request.provenance().source_id() != MCP_SEARCH_TOOLS_NAME
        || request.action().kind() != &ActionKind::SystemOperation
        || !request.action().required_capabilities().is_empty()
    {
        return Err(CoreError::Policy(
            "MCP catalog search policy rejected an action outside its read-only contract".into(),
        ));
    }
    Ok(ExecutionDecision::RunUnsandboxed {
        grant_id: GrantId::new("mcp-catalog-search-read-only"),
    })
}

fn estimate_definition_tokens(definitions: &[ToolDefinition]) -> usize {
    // Stable, local v1 estimate: canonical JSON bytes divided by four, rounded up.
    let bytes = serde_json::to_vec(definitions).map_or(usize::MAX, |value| value.len());
    ash_utils_string::approx_tokens_from_byte_count(bytes)
}

pub(super) struct McpMetaToolService {
    tools: Arc<dyn ToolService>,
    definition_digests: BTreeMap<ToolName, String>,
    catalog_digest: String,
    meta_definitions: Vec<ToolDefinition>,
}

impl McpMetaToolService {
    fn parse_selected(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
    ) -> Result<MetaCall, CoreError> {
        let parsed = self.parse(call)?;
        if let MetaCall::Invoke(nested) = &parsed
            && !facts.allows_tool(&nested.name)
        {
            return Err(CoreError::Policy(format!(
                "Tool '{}' is outside the current capability scope",
                nested.name
            )));
        }
        Ok(parsed)
    }

    pub(super) fn new(tools: Arc<dyn ToolService>, definitions: &[ToolDefinition]) -> Self {
        let definition_digests = definitions
            .iter()
            .map(|definition| {
                let provenance = tools.source_provenance(&definition.name);
                let digest = digest_json(&(definition, provenance));
                (definition.name.clone(), digest)
            })
            .collect::<BTreeMap<_, _>>();
        let catalog_digest = digest_json(&definition_digests);
        let meta_definitions = meta_definitions();
        Self {
            tools,
            definition_digests,
            catalog_digest,
            meta_definitions,
        }
    }

    pub(super) fn contains(&self, name: &ToolName) -> bool {
        self.definition_digests.contains_key(name)
    }

    fn parse(&self, call: &ToolCall) -> Result<MetaCall, CoreError> {
        match call.name.as_str() {
            MCP_SEARCH_TOOLS_NAME => {
                let arguments = serde_json::from_value::<SearchArguments>(call.arguments.clone())
                    .map_err(|error| {
                    CoreError::Policy(format!("invalid MCP catalog search arguments: {error}"))
                })?;
                let query = arguments.query.trim();
                if query.is_empty() || query.len() > MCP_SEARCH_QUERY_BYTE_LIMIT {
                    return Err(CoreError::Policy(format!(
                        "MCP catalog search query must contain between 1 and {MCP_SEARCH_QUERY_BYTE_LIMIT} bytes"
                    )));
                }
                Ok(MetaCall::Search(query.to_owned()))
            }
            MCP_CALL_TOOL_NAME => {
                let arguments = serde_json::from_value::<CallArguments>(call.arguments.clone())
                    .map_err(|error| {
                        CoreError::Policy(format!("invalid MCP tool call arguments: {error}"))
                    })?;
                if arguments.catalog_digest != self.catalog_digest {
                    return Err(CoreError::Policy(
                        "MCP catalog changed; use search_tools again".into(),
                    ));
                }
                let name = ToolName::new(arguments.tool)
                    .map_err(|error| CoreError::Policy(error.to_string()))?;
                if self.definition_digests.get(&name) != Some(&arguments.definition_digest) {
                    return Err(CoreError::Policy(format!(
                        "unknown tool {name}; use search_tools first"
                    )));
                }
                Ok(MetaCall::Invoke(ToolCall {
                    id: call.id.clone(),
                    name,
                    arguments: serde_json::Value::Object(arguments.arguments),
                }))
            }
            _ => Err(CoreError::Policy(format!(
                "MCP meta-tool service cannot handle {}",
                call.name
            ))),
        }
    }

    fn prepare_search(&self, query: &str) -> Result<ActionReviewRequest, CoreError> {
        let canonical = serde_json::to_vec(&serde_json::json!({
            "catalog_digest": self.catalog_digest,
            "query": query,
        }))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        Ok(ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::SystemOperation,
                "search the frozen MCP tool catalog",
                CapabilitySet::new([]),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, MCP_SEARCH_TOOLS_NAME),
            SandboxCompatibility::NotApplicable {
                reason: "MCP catalog search reads an immutable in-process projection".into(),
            },
            ActionPolicyRevision::new(MCP_CATALOG_POLICY_REVISION),
        ))
    }

    pub(super) fn execute_search(
        &self,
        call: &ToolCall,
        registry: &ToolRegistrySnapshot,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: Option<&ToolExecutionFacts>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        if !matches!(
            authorization,
            ToolAuthorization::UnsandboxedGrant { grant_id }
                if grant_id.as_str() == "mcp-catalog-search-read-only"
        ) {
            return Err(CoreError::Policy(
                "MCP catalog search requires the host read-only grant".into(),
            ));
        }
        let MetaCall::Search(query) = self.parse(call)? else {
            return Err(CoreError::Policy("expected an MCP search call".into()));
        };
        let query = ToolSearchQuery::new(
            query,
            ToolSearchLimit::new(MCP_SEARCH_RESULT_LIMIT).expect("valid MCP search limit"),
        )
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        let excluded = registry
            .search_documents()
            .iter()
            .map(|document| document.name())
            .filter(|name| {
                !self.contains(name) || facts.is_some_and(|facts| !facts.allows_tool(name))
            })
            .cloned()
            .collect::<Vec<_>>();
        // The compatibility bridge has an in-process review grant. The shared lexical
        // index also works when the optional embedding provider is unavailable.
        let ranked = registry.search_excluding(&query, &excluded);
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        if ranked.matches().is_empty() {
            let servers = self
                .definition_digests
                .keys()
                .filter(|name| !excluded.contains(name))
                .filter_map(|name| name.as_str().split_once("__"))
                .map(|(server, _)| server)
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect::<Vec<_>>()
                .join(", ");
            return Ok(ToolExecutionOutput::Failure(format!(
                "no MCP tools match {:?}. Available servers: {servers}",
                query.text()
            )));
        }
        let tools = ranked
            .matches()
            .iter()
            .map(|matched| {
                let definition = to_protocol_tool_definition(matched.loadable().definition())
                    .map_err(|error| CoreError::Execution(error.to_string()))?;
                Ok(SearchMatch {
                    definition_digest: self.definition_digests[&definition.name].clone(),
                    name: definition.name,
                    description: definition.description,
                    schema: definition.parameters,
                    catalog_digest: self.catalog_digest.clone(),
                })
            })
            .collect::<Result<Vec<_>, CoreError>>()?;
        serde_json::to_string(&SearchOutput { tools })
            .map(ToolExecutionOutput::Success)
            .map_err(|error| CoreError::Execution(error.to_string()))
    }

    fn nested_call(&self, call: &ToolCall) -> Result<ToolCall, CoreError> {
        match self.parse(call)? {
            MetaCall::Invoke(call) => Ok(call),
            MetaCall::Search(_) => Err(CoreError::Policy(
                "search_tools does not route to an MCP executor".into(),
            )),
        }
    }

    fn selected_nested_call(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolCall, CoreError> {
        match self.parse_selected(call, facts)? {
            MetaCall::Invoke(call) => Ok(call),
            MetaCall::Search(_) => Err(CoreError::Execution(
                "MCP search requires the composed tool registry".into(),
            )),
        }
    }
}

impl ToolService for McpMetaToolService {
    fn list_app_tools(
        &self,
        origin: &ToolCall,
        binding: &ash_protocol::ToolCallBinding,
    ) -> Result<Vec<serde_json::Value>, CoreError> {
        self.tools
            .list_app_tools(&self.nested_call(origin)?, binding)
    }

    fn resolve_app_tool_call(
        &self,
        origin: &ToolCall,
        binding: &ash_protocol::ToolCallBinding,
        name: &str,
        arguments: serde_json::Value,
        id: ash_protocol::ToolCallId,
    ) -> Result<(ToolCall, ash_protocol::ToolCallBinding), CoreError> {
        self.tools
            .resolve_app_tool_call(&self.nested_call(origin)?, binding, name, arguments, id)
    }

    fn read_resource(
        &self,
        call: &ToolCall,
        uri: &str,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ToolOutputArtifact, CoreError> {
        self.tools
            .read_resource(&self.nested_call(call)?, uri, cancellation)
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        self.meta_definitions.clone()
    }

    fn tool_category(&self, name: &ToolName) -> Option<ash_protocol::ToolCategory> {
        match name.as_str() {
            MCP_SEARCH_TOOLS_NAME => Some(ash_protocol::ToolCategory::Search),
            MCP_CALL_TOOL_NAME => Some(ash_protocol::ToolCategory::Agent),
            _ => self.tools.tool_category(name),
        }
    }

    fn source_provenance(&self, _: &ToolName) -> Vec<ToolSourceProvenance> {
        vec![ToolSourceProvenance::System {
            id: format!("mcp-catalog:{}", self.catalog_digest),
        }]
    }

    fn execution_interaction(&self, call: &ToolCall) -> Result<Option<AgentRequest>, CoreError> {
        match self.parse(call)? {
            MetaCall::Search(_) => Ok(None),
            MetaCall::Invoke(call) => self.tools.execution_interaction(&call),
        }
    }

    fn resolve_execution_interaction(
        &self,
        call: &ToolCall,
        request: &AgentRequest,
        response: &AgentResponse,
    ) -> Result<Option<ToolExecutionOutput>, CoreError> {
        self.tools
            .resolve_execution_interaction(&self.nested_call(call)?, request, response)
    }

    fn prepare_with_facts(
        &self,
        call: &ToolCall,
        facts: &ToolExecutionFacts,
    ) -> Result<ActionReviewRequest, CoreError> {
        match self.parse_selected(call, facts)? {
            MetaCall::Search(query) => self.prepare_search(&query),
            MetaCall::Invoke(call) => self.tools.prepare_with_facts(&call, facts),
        }
    }

    fn prepare(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        match self.parse(call)? {
            MetaCall::Search(query) => self.prepare_search(&query),
            MetaCall::Invoke(call) => self.tools.prepare(&call),
        }
    }

    fn review_evidence(&self, call: &ToolCall) -> Result<Vec<ReviewEvidence>, CoreError> {
        match self.parse(call)? {
            MetaCall::Search(_) => Ok(Vec::new()),
            MetaCall::Invoke(call) => self.tools.review_evidence(&call),
        }
    }

    fn execute(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.tools
            .execute(&self.nested_call(call)?, authorization, cancellation)
    }

    fn execute_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.tools.execute_with_facts(
            &self.selected_nested_call(call, facts)?,
            authorization,
            cancellation,
            facts,
        )
    }

    fn execute_streaming(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.tools
            .execute_streaming(&self.nested_call(call)?, authorization, cancellation, sink)
    }

    fn execute_streaming_with_facts(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        sink: &mut dyn ToolOutputSink,
    ) -> Result<ToolExecutionOutput, CoreError> {
        self.tools.execute_streaming_with_facts(
            &self.selected_nested_call(call, facts)?,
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
        interactions: Arc<dyn ToolInteractionService>,
        sink: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(async move {
            self.tools
                .execute_async(
                    &self.selected_nested_call(call, facts)?,
                    authorization,
                    cancellation,
                    facts,
                    interactions,
                    sink,
                )
                .await
        })
    }

    fn execute_streaming_with_facts_and_interactions(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
        interactions: Arc<dyn ToolInteractionService>,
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

enum MetaCall {
    Search(String),
    Invoke(ToolCall),
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchArguments {
    query: String,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct CallArguments {
    tool: String,
    catalog_digest: String,
    definition_digest: String,
    arguments: serde_json::Map<String, serde_json::Value>,
}

#[derive(serde::Serialize)]
struct SearchOutput {
    tools: Vec<SearchMatch>,
}

#[derive(serde::Serialize)]
struct SearchMatch {
    name: ToolName,
    description: String,
    schema: serde_json::Value,
    catalog_digest: String,
    definition_digest: String,
}

fn digest_json(value: &impl serde::Serialize) -> String {
    let bytes = serde_json::to_vec(value).expect("protocol tool definitions serialize");
    format!("sha256:{:x}", Sha256::digest(bytes))
}

pub(super) fn meta_definitions() -> Vec<ToolDefinition> {
    // Catalog identity travels in search results and call arguments. Keeping it out of
    // declarations preserves the model's tool prefix when a new catalog is published.
    vec![
        ToolDefinition {
            name: ToolName::new(MCP_SEARCH_TOOLS_NAME).expect("static tool name is valid"),
            description: crate::tool_descriptions::SEARCH_TOOLS.into(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Keywords describing the needed capability."
                    }
                },
                "required": ["query"],
                "additionalProperties": false
            }),
            strict: true,
        },
        ToolDefinition {
            name: ToolName::new(MCP_CALL_TOOL_NAME).expect("static tool name is valid"),
            description: crate::tool_descriptions::CALL_MCP_TOOL.into(),
            parameters: serde_json::json!({
                "type": "object",
                "properties": {
                    "tool": {
                        "type": "string",
                        "description": "Exact fully qualified name returned by search_tools."
                    },
                    "catalog_digest": {
                        "type": "string",
                        "description": "Exact catalog digest returned by search_tools."
                    },
                    "definition_digest": {
                        "type": "string",
                        "description": "Exact definition digest returned by search_tools."
                    },
                    "arguments": {
                        "type": "object",
                        "description": "Arguments matching the returned tool schema.",
                        "additionalProperties": true
                    }
                },
                "required": ["tool", "catalog_digest", "definition_digest", "arguments"],
                "additionalProperties": false
            }),
            // Only the selected MCP definition knows the keys inside arguments.
            // A strict closed object here would discard the target's parameters.
            strict: false,
        },
    ]
}

#[cfg(test)]
#[path = "mcp_exposure_tests.rs"]
mod tests;

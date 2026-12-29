use std::sync::Arc;

use ash_tools::ToolContent;
use ash_tools::ToolDefinition;
use ash_tools::ToolExecutionFuture;
use ash_tools::ToolExecutionOutcome;
use ash_tools::ToolExecutor;
use ash_tools::ToolInputSchema;
use ash_tools::ToolInvocation;
use ash_tools::ToolLoading;
use ash_tools::ToolName;
use ash_tools::ToolOutput;
use ash_tools::ToolOutputSchema;
use ash_tools::ToolPayload;
use ash_tools::ToolSchemaMode;
use ash_tools::ToolStartFailure;
use serde_json::json;

use crate::WebSearchBackend;
use crate::WebSearchRequest;

pub const WEB_SEARCH_TOOL_NAME: &str = ToolName::WEB_SEARCH;

/// A host-owned lookup into the active turn's immutable connection snapshot.
pub type TurnWebSearch = dyn Fn(&ash_protocol::ThreadId, &ash_protocol::TurnId) -> Option<Arc<dyn WebSearchBackend>>
    + Send
    + Sync;

/// Build the model-bound function. Resolving the backend does not issue a search request.
pub fn turn_web_search_tool(
    backend: Arc<TurnWebSearch>,
    state: Arc<ash_extension_api::ExtensionState>,
) -> Arc<dyn ToolExecutor> {
    Arc::new(WebSearchTool {
        backend,
        state,
        definition: web_search_definition(),
        model_only: true,
    })
}

pub(crate) struct WebSearchTool {
    backend: Arc<TurnWebSearch>,
    model_only: bool,
    state: Arc<ash_extension_api::ExtensionState>,
    definition: ToolDefinition,
}

impl WebSearchTool {
    pub(crate) fn new(
        backend: Arc<dyn WebSearchBackend>,
        state: Arc<ash_extension_api::ExtensionState>,
    ) -> Self {
        Self {
            backend: Arc::new(move |_, _| Some(Arc::clone(&backend))),
            model_only: false,
            state,
            definition: web_search_definition(),
        }
    }
}

impl ToolExecutor for WebSearchTool {
    fn exposure(&self) -> ash_tools::ToolExposure {
        if self.model_only {
            ash_tools::ToolExposure::DirectModelOnly
        } else {
            ash_tools::ToolExposure::Direct
        }
    }

    fn tool_set(&self) -> Option<&'static str> {
        Some("core.web")
    }

    fn category(&self) -> Option<ash_tools::ToolCategory> {
        Some(ash_tools::ToolCategory::Web)
    }

    fn activity(&self, _call: &ash_tools::ToolCall) -> Option<ash_tools::ToolActivity> {
        Some(ash_tools::ToolActivity::Search {
            target: "web".into(),
        })
    }

    fn definition(&self) -> ToolDefinition {
        self.definition.clone()
    }

    fn execute(&self, invocation: ToolInvocation) -> ToolExecutionFuture<'_> {
        Box::pin(async move {
            let ToolPayload::FunctionArguments(arguments) = invocation.payload() else {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    "Web Search requires function arguments",
                ));
            };
            let request = match serde_json::from_value::<WebSearchRequest>(arguments.clone()) {
                Ok(request) => request,
                Err(error) => {
                    return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(format!(
                        "invalid Web Search arguments: {error}"
                    )));
                }
            };
            if let Err(error) = request.validate() {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(error.to_string()));
            }
            let (Some(session), Some(thread)) = (
                invocation.context().session_id(),
                invocation.context().thread_id(),
            ) else {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    "Search requires a bound Session and Thread",
                ));
            };
            let Some(backend) = (self.backend)(thread, invocation.turn_id()) else {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    "Web Search is unavailable on this turn",
                ));
            };
            match backend
                .search_for_tool(&request, invocation.context().cancellation())
                .await
            {
                Ok(ash_web_search::WebSearchOutput::DisplayOnly(answer)) => {
                    if invocation.context().cancellation().is_cancelled() {
                        return ToolExecutionOutcome::Returned(ToolOutput::error(vec![
                            ToolContent::Text("Search cancelled".into()),
                        ]));
                    }
                    if let Err(error) = crate::grounding::deliver(
                        &self.state,
                        session,
                        thread,
                        invocation.turn_id(),
                        invocation.call_id(),
                        answer,
                    ) {
                        return ToolExecutionOutcome::Returned(ToolOutput::error(vec![
                            ToolContent::Text(error.to_string()),
                        ]));
                    }
                    let receipt = ash_protocol::ToolOutputArtifact::new(
                        ash_protocol::ToolOutputArtifactSource::ViewMetadata,
                        "application/vnd.ash.google-search".into(),
                        ash_protocol::ToolOutputArtifactData::Text {
                            text: String::new(),
                        },
                    );
                    ToolExecutionOutcome::Returned(ToolOutput::success(vec![
                        ToolContent::Text("Google Search returned a grounded answer for direct display in chat. Refer the user to the search result above. Do not repeat this search or invent a summary.".into()),
                        ToolContent::Artifact(receipt),
                    ]))
                }
                Ok(ash_web_search::WebSearchOutput::Sources(response)) => {
                    let item = extension_items::ExtensionItem {
                        extension: "web-search".into(),
                        id: invocation.call_id().as_str().into(),
                        title: "Web search".into(),
                        body: request
                            .search_query
                            .iter()
                            .map(|q| q.q.as_str())
                            .collect::<Vec<_>>()
                            .join("\n"),
                        status: extension_items::ExtensionItemStatus::Completed,
                        content: extension_items::ExtensionItemContent::WebSearch {
                            queries: request.search_query.iter().map(|q| q.q.clone()).collect(),
                            sources: response
                                .results
                                .iter()
                                .map(|result| extension_items::SearchSource {
                                    title: result.title.clone(),
                                    url: result.url.clone(),
                                })
                                .collect(),
                        },
                    };
                    if let Err(error) =
                        ash_extension_api::ExtensionItemStore::new(Arc::clone(&self.state))
                            .publish(session, thread, item)
                    {
                        return ToolExecutionOutcome::Returned(ToolOutput::error(vec![
                            ToolContent::Text(error.to_string()),
                        ]));
                    }
                    match serde_json::to_string(&response) {
                        Ok(response) => ToolExecutionOutcome::Returned(ToolOutput::success(vec![
                            ToolContent::Text(response),
                        ])),
                        Err(error) => ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                            error.to_string(),
                        )),
                    }
                }
                Err(error) => {
                    ToolExecutionOutcome::Returned(ToolOutput::error(vec![ToolContent::Text(
                        error.to_string(),
                    )]))
                }
            }
        })
    }
}

/// Returns the native Web Search definition without opening a provider.
pub fn web_search_definition() -> ToolDefinition {
    ToolDefinition::function(
        ToolName::new(WEB_SEARCH_TOOL_NAME).expect("Web Search tool name is valid"),
        crate::tool_descriptions::WEB_SEARCH,
        ToolInputSchema::parse(json!({
            "type": "object",
            "properties": {
                "search_query": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 4,
                    "items": {
                        "type": "object",
                        "properties": {
                            "q": {"type": "string"},
                            "domains": {
                                "type": "array",
                                "items": {"type": "string"}
                            },
                            "recency_days": {"type": "integer", "minimum": 1}
                        },
                        "required": ["q"],
                        "additionalProperties": false
                    }
                },
                "response_length": {
                    "type": "string",
                    "enum": ["short", "medium", "long"]
                }
            },
            "required": ["search_query"],
            "additionalProperties": false
        }))
        .expect("Web Search schema is valid"),
        ToolOutputSchema::Unspecified,
        // Query filters and response length can be omitted to use backend defaults.
        ToolSchemaMode::ProviderDefault,
        ToolLoading::Eager,
    )
    .expect("Web Search definition is valid")
}

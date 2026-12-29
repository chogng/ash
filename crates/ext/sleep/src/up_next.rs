//! A successful Tool Result commits the status alongside the call in the Turn history.
use serde_json::Value;
use serde_json::json;
use tools::ToolContent;
use tools::ToolDefinition;
use tools::ToolExecutionFuture;
use tools::ToolExecutionOutcome;
use tools::ToolExecutor;
use tools::ToolExposure;
use tools::ToolInputSchema;
use tools::ToolInvocation;
use tools::ToolLoading;
use tools::ToolName;
use tools::ToolOutput;
use tools::ToolOutputSchema;
use tools::ToolPayload;
use tools::ToolSchemaMode;

pub(super) struct UpNext;

impl ToolExecutor for UpNext {
    fn tool_set(&self) -> Option<&'static str> {
        Some("agent.control")
    }

    fn category(&self) -> Option<tools::ToolCategory> {
        Some(tools::ToolCategory::Agent)
    }

    fn exposure(&self) -> ToolExposure {
        ToolExposure::DirectModelOnly
    }

    fn definition(&self) -> ToolDefinition {
        ToolDefinition::function(
            ToolName::new("update_up_next").unwrap(),
            crate::tool_descriptions::UPDATE_UP_NEXT,
            ToolInputSchema::parse(json!({
                "type": "object",
                "properties": {
                    "status": {"type": ["string", "null"], "minLength": 1, "maxLength": 90},
                    "history_summary": {"type": "string", "minLength": 1, "maxLength": 300},
                    "result_ready": {"type": "boolean"}
                },
                "required": ["status"],
                "additionalProperties": false
            }))
            .expect("valid status schema"),
            ToolOutputSchema::Unspecified,
            ToolSchemaMode::ProviderDefault,
            ToolLoading::Eager,
        )
        .expect("valid status tool")
    }

    fn execute(&self, invocation: ToolInvocation) -> ToolExecutionFuture<'_> {
        Box::pin(async move {
            let output = match validate(invocation.payload()) {
                Ok(()) => ToolOutput::success(vec![ToolContent::Text(
                    json!({"updated":true}).to_string(),
                )]),
                Err(error) => ToolOutput::error(vec![ToolContent::Text(error.into())]),
            };
            ToolExecutionOutcome::Returned(output)
        })
    }
}

pub(super) fn validate(payload: &ToolPayload) -> Result<(), &'static str> {
    let ToolPayload::FunctionArguments(Value::Object(args)) = payload else {
        return Err("Expected status arguments");
    };
    if args
        .keys()
        .any(|key| !matches!(key.as_str(), "status" | "history_summary" | "result_ready"))
    {
        return Err("Unexpected status argument");
    }
    let valid = |value: &Value, limit| {
        value
            .as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= limit)
    };
    if !args
        .get("status")
        .is_some_and(|s| s.is_null() || valid(s, 90))
    {
        return Err("status must be null or a sentence of 1 to 90 characters");
    }
    if args.get("history_summary").is_some_and(|s| !valid(s, 300)) {
        return Err("history_summary must contain 1 to 300 characters");
    }
    match args.get("result_ready") {
        Some(Value::Bool(true))
            if args["status"].is_null() || !args.contains_key("history_summary") =>
        {
            Err("Provide both status and history_summary when the result is ready")
        }
        None | Some(Value::Bool(_)) => Ok(()),
        Some(_) => Err("result_ready must be a boolean"),
    }
}

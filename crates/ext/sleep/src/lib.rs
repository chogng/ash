//! Model-requested delays; clocks and scheduling stay in the runtime.
mod up_next;

use async_utils::WaitOutcome;
use extension_api::ExtensionError;
use extension_api::ExtensionItemStore;
use extension_api::ExtensionRegistryBuilder;
use extension_api::ReadOnlyToolContributor;
use serde_json::json;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;
use tools::ToolContent;
use tools::ToolDefinition;
use tools::ToolExecutionFuture;
use tools::ToolExecutionOutcome;
use tools::ToolExecutor;
use tools::ToolInputSchema;
use tools::ToolInvocation;
use tools::ToolLoading;
use tools::ToolName;
use tools::ToolOutput;
use tools::ToolOutputSchema;
use tools::ToolPayload;
use tools::ToolSchemaMode;

const MAX_WAIT_MS: u64 = 12 * 60 * 60 * 1000;
struct Sleep(Arc<ExtensionItemStore>);

/// Installs a cancellation-aware delay tool. Task conditions belong to their task tools.
pub fn install(builder: &mut ExtensionRegistryBuilder, items: Arc<ExtensionItemStore>) {
    builder.read_only_tool_contributor("sleep", Arc::new(Sleep(items)));
}

impl ReadOnlyToolContributor for Sleep {
    fn contribute(&self) -> Result<Vec<Arc<dyn ToolExecutor>>, ExtensionError> {
        Ok(vec![
            Arc::new(Sleep(Arc::clone(&self.0))),
            Arc::new(CurrentTime),
            Arc::new(up_next::UpNext),
        ])
    }
}

struct CurrentTime;

impl ToolExecutor for CurrentTime {
    fn tool_set(&self) -> Option<&'static str> {
        Some("agent.control")
    }

    fn category(&self) -> Option<tools::ToolCategory> {
        Some(tools::ToolCategory::Agent)
    }

    fn exposure(&self) -> tools::ToolExposure {
        tools::ToolExposure::DirectModelOnly
    }

    fn definition(&self) -> ToolDefinition {
        ToolDefinition::function(
            ToolName::new("curr_time").unwrap(),
            crate::tool_descriptions::CURR_TIME,
            ToolInputSchema::parse(json!({
                "type": "object", "properties": {}, "required": [], "additionalProperties": false
            }))
            .unwrap(),
            ToolOutputSchema::Unspecified,
            ToolSchemaMode::Strict,
            ToolLoading::Eager,
        )
        .expect("valid current time definition")
    }

    fn execute(&self, invocation: ToolInvocation) -> ToolExecutionFuture<'_> {
        Box::pin(async move {
            let result = match invocation.payload() {
                ToolPayload::FunctionArguments(serde_json::Value::Object(args))
                    if args.is_empty() =>
                {
                    let now = chrono::Utc::now()
                        .format("%Y-%m-%d %H:%M:%S UTC")
                        .to_string();
                    ToolOutput::success(vec![ToolContent::Text(
                        json!({"current_time": now}).to_string(),
                    )])
                }
                _ => ToolOutput::error(vec![ToolContent::Text(
                    "curr_time takes no arguments".into(),
                )]),
            };
            ToolExecutionOutcome::Returned(result)
        })
    }
}

impl ToolExecutor for Sleep {
    fn tool_set(&self) -> Option<&'static str> {
        Some("agent.control")
    }

    fn category(&self) -> Option<tools::ToolCategory> {
        Some(tools::ToolCategory::Agent)
    }

    fn definition(&self) -> ToolDefinition {
        ToolDefinition::function(
            ToolName::new("sleep").unwrap(),
            crate::tool_descriptions::SLEEP,
            ToolInputSchema::parse(json!({
                "type": "object",
                "properties": {"duration_ms": {"type": "integer", "minimum": 0, "maximum": MAX_WAIT_MS}},
                "required": ["duration_ms"],
                "additionalProperties": false
            })).unwrap(),
            ToolOutputSchema::Unspecified,
            ToolSchemaMode::Strict,
            ToolLoading::Eager,
        ).expect("valid wait tool definition")
    }

    fn execute(&self, invocation: ToolInvocation) -> ToolExecutionFuture<'_> {
        Box::pin(async move {
            let output = match self.run(&invocation).await {
                Ok(output) => ToolOutput::success(vec![ToolContent::Text(output)]),
                Err(error) => ToolOutput::error(vec![ToolContent::Text(error)]),
            };
            ToolExecutionOutcome::Returned(output)
        })
    }
}

impl Sleep {
    async fn run(&self, invocation: &ToolInvocation) -> Result<String, String> {
        let (Some(session), Some(thread)) = (
            invocation.context().session_id(),
            invocation.context().thread_id(),
        ) else {
            return Err("Wait requires a bound Session and Thread".into());
        };
        let ToolPayload::FunctionArguments(args) = invocation.payload() else {
            return Err("Wait requires function arguments".into());
        };
        if args.as_object().is_none_or(|args| args.len() != 1) {
            return Err("Wait takes only duration_ms".into());
        }
        let ms = args["duration_ms"]
            .as_u64()
            .filter(|ms| *ms <= MAX_WAIT_MS)
            .ok_or("duration_ms must be between 0 and 43200000")?;
        let start = Instant::now();
        let outcome = async_utils::wait_until(
            invocation.context().wait_for_turn_input(),
            start + Duration::from_millis(ms),
            invocation.context().cancellation(),
        )
        .await
        .map_err(|signal| signal.reason().to_string())?;
        invocation
            .context()
            .cancellation()
            .check()
            .map_err(|signal| signal.reason().to_string())?;
        let elapsed = start.elapsed().as_millis();
        if let WaitOutcome::Ready(input) = outcome {
            input?;
            return Ok(json!({"reason":"input", "elapsed_ms":elapsed}).to_string());
        }
        self.0
            .publish(
                session,
                thread,
                extension_items::ExtensionItem {
                    extension: "sleep".into(),
                    id: invocation.call_id().as_str().into(),
                    title: "Wait completed".into(),
                    body: format!("Waited {elapsed} ms"),
                    status: extension_items::ExtensionItemStatus::Completed,
                    content: extension_items::ExtensionItemContent::Sleep {
                        duration_ms: ms as u32,
                    },
                },
            )
            .map_err(|error| error.to_string())?;
        Ok(json!({"reason": "elapsed", "elapsed_ms": elapsed}).to_string())
    }
}

#[cfg(test)]
#[path = "wait_tests.rs"]
mod tests;

#[deny(dead_code)]
mod tool_descriptions {
    include!(concat!(env!("OUT_DIR"), "/tool_descriptions.rs"));
}

use crate::extension::Runtime;
use crate::model::OUTPUT_BYTES;
use serde_json::Value;
use serde_json::json;
use std::sync::Arc;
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
use tools::ToolSchemaMode;
use tools::ToolStartFailure;

#[derive(Clone, Copy)]
pub(crate) enum Access {
    Read,
    Write,
}

impl Access {
    fn name(self) -> &'static str {
        match self {
            Self::Read => "board_read",
            Self::Write => "board_write",
        }
    }

    fn definition(self) -> ToolDefinition {
        let (description, schema) = match self {
            Self::Read => (crate::tool_descriptions::BOARD_READ, read_schema()),
            Self::Write => (crate::tool_descriptions::BOARD_WRITE, write_schema()),
        };
        ToolDefinition::function(
            ToolName::new(self.name()).expect("board tool name"),
            description,
            ToolInputSchema::parse(schema).expect("board argument schema"),
            ToolOutputSchema::Unspecified,
            ToolSchemaMode::ProviderDefault,
            ToolLoading::Eager,
        )
        .expect("board tool definition")
    }
}

pub(crate) fn executor(runtime: Arc<Runtime>, access: Access) -> Arc<dyn ToolExecutor> {
    Arc::new(BoardTool { runtime, access })
}

#[derive(Clone)]
struct BoardTool {
    runtime: Arc<Runtime>,
    access: Access,
}

impl ToolExecutor for BoardTool {
    fn tool_set(&self) -> Option<&'static str> {
        Some("agent.collaboration")
    }

    fn category(&self) -> Option<protocol::ToolCategory> {
        Some(protocol::ToolCategory::Agent)
    }

    fn definition(&self) -> ToolDefinition {
        self.access.definition()
    }

    fn execute(&self, call: ToolInvocation) -> ToolExecutionFuture<'_> {
        let service = self.clone();
        Box::pin(async move {
            if let Err(signal) = call.context().cancellation().check() {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    signal.reason().to_string(),
                ));
            }
            if call.binding().exposed_name().as_str() != service.access.name() {
                return ToolExecutionOutcome::NotStarted(ToolStartFailure::new(
                    "board tool binding does not match",
                ));
            }
            let result = service
                .runtime
                .execute(service.access, &call)
                .await
                .and_then(|value| {
                    let text = serde_json::to_string(&value)?;
                    if text.len() > OUTPUT_BYTES {
                        return Err(crate::model::input("board output exceeds 8000 bytes"));
                    }
                    Ok(text)
                });
            let output = match result {
                Ok(text) => ToolOutput::success(vec![ToolContent::Text(text)]),
                Err(error) => ToolOutput::error(vec![ToolContent::Text(error.to_string())]),
            };
            ToolExecutionOutcome::Returned(output)
        })
    }
}

fn read_schema() -> Value {
    json!({
        "type": "object", "additionalProperties": false, "required": ["action"],
        "properties": {
            "action": {"type":"string", "enum":["channels","topics","posts","unread","post"]},
            "channel": {"type":"string", "description":"Required for topics; optional filter for posts."},
            "topic": {"type":"integer", "minimum":1, "description":"For posts: root post ID; returns the root and replies."},
            "author": {"type":"string", "description":"For posts: exact agent Thread ID."},
            "query": {"type":"string", "description":"For channels or posts: Unicode case-insensitive substring, at most 2048 bytes."},
            "cursor": {"type":"string", "description":"For lists: next_cursor from the previous page with the same filters."},
            "limit": {"type":"integer", "minimum":1, "maximum":50, "description":"For lists: default 20. The byte limit can shorten pages."},
            "id": {"type":"integer", "minimum":1, "description":"Required for post: message ID."},
            "offset": {"type":"integer", "minimum":0, "description":"For post: Unicode character offset, default 0."},
            "chars": {"type":"integer", "minimum":1, "maximum":4000, "description":"For post: requested character count, default 1000."}
        }
    })
}

fn write_schema() -> Value {
    json!({
        "type":"object", "additionalProperties":false, "required":["action"],
        "properties": {
            "action": {"type":"string", "enum":["create_channel","post","subscription","acknowledge"]},
            "channel": {"type":"string", "description":"Channel name, 1–128 bytes without surrounding whitespace or control characters."},
            "topic": {"type":"integer", "minimum":1, "description":"For post or subscription: root post ID in this channel."},
            "text": {"type":"string", "description":"Required for post: nonblank message, at most 65536 bytes."},
            "notify": {"type":"array", "maxItems":256, "items":{"type":"string"}, "description":"For post: extra agent Thread IDs to notify; does not subscribe them."},
            "state": {"type":"string", "enum":["on","off"], "description":"Required for subscription."},
            "through": {"type":"integer", "minimum":1, "description":"For acknowledge: clear your unread notices through this post ID after review."}
        }
    })
}

use std::io::Read;

use rmcp::ErrorData;
use rmcp::RoleServer;
use rmcp::ServerHandler;
use rmcp::ServiceExt;
use rmcp::model::CallToolRequestParams;
use rmcp::model::CallToolResponse;
use rmcp::model::CallToolResult;
use rmcp::model::ContentBlock;
use rmcp::model::ListToolsResult;
use rmcp::model::PaginatedRequestParams;
use rmcp::model::ServerCapabilities;
use rmcp::model::ServerConfig;
use rmcp::model::Tool;
use rmcp::model::ToolAnnotations;
use rmcp::service::RequestContext;
use serde_json::Value;
use serde_json::json;

const NAME: &str = "count_words";
const MAX_CHARS: usize = 64 * 1024;

fn count_words(text: &str) -> usize {
    text.split_whitespace().count()
}

struct Tools;

impl ServerHandler for Tools {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
    }

    fn get_tool(&self, name: &str) -> Option<Tool> {
        if name != NAME {
            return None;
        }
        let schema = json!({
            "type": "object",
            "properties": { "text": { "type": "string", "maxLength": MAX_CHARS } },
            "required": ["text"],
            "additionalProperties": false
        });
        Some(
            Tool::new(
                NAME,
                "Count whitespace-separated words in the supplied text. Reads no files.",
                schema.as_object().unwrap().clone(),
            )
            .with_annotations(ToolAnnotations::new().read_only(true).open_world(false)),
        )
    }

    async fn list_tools(
        &self,
        _: Option<PaginatedRequestParams>,
        _: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(vec![
            self.get_tool(NAME).unwrap(),
        ]))
    }

    async fn call_tool(
        &self,
        request: CallToolRequestParams,
        _: RequestContext<RoleServer>,
    ) -> Result<CallToolResponse, ErrorData> {
        if request.name != NAME {
            return Err(ErrorData::invalid_params("Unknown tool", None));
        }
        let arguments = request.arguments.unwrap_or_default();
        let text = arguments
            .get("text")
            .and_then(Value::as_str)
            .filter(|text| arguments.len() == 1 && text.chars().count() <= MAX_CHARS)
            .ok_or_else(|| ErrorData::invalid_params("Expected one bounded text string", None))?;
        let count = count_words(text);
        Ok(CallToolResult::success(vec![ContentBlock::text(count.to_string())]).into())
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    match std::env::args().nth(1).as_deref() {
        // The debugger and editor command exercise the same implementation as the Agent.
        Some("--sample") => println!("{}", count_words("Hello from Ash")),
        Some("--count") => {
            let mut text = String::new();
            std::io::stdin()
                .take((MAX_CHARS * 4 + 1) as u64)
                .read_to_string(&mut text)?;
            if text.chars().count() > MAX_CHARS {
                return Err("Input is too long".into());
            }
            println!("{}", count_words(&text));
        }
        None => {
            // stdout belongs to MCP. Use stderr for diagnostics.
            Tools
                .serve(rmcp::transport::stdio())
                .await?
                .waiting()
                .await?;
        }
        Some(_) => return Err("Unknown argument".into()),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::count_words;

    #[test]
    fn counts_whitespace_separated_words() {
        assert_eq!(count_words(" hello\n世界\t! "), 3);
        assert_eq!(count_words(" "), 0);
    }
}

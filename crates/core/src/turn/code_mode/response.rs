use super::super::super::ThreadSnapshot;
use crate::CoreError;
use crate::ToolExecutionOutput;
use ash_code_mode_protocol::CellId;
use ash_code_mode_protocol::OutputItem;
use ash_code_mode_protocol::RuntimeResponse;
use ash_code_mode_protocol::WaitOutcome;
use ash_protocol::ContentPart;
use ash_protocol::ImageDetail;
use ash_protocol::ItemId;
use ash_protocol::ThreadItem;
use ash_protocol::ToolCallId;
use ash_protocol::TurnId;

pub(super) fn runtime_wait_output(outcome: WaitOutcome) -> Result<ToolExecutionOutput, CoreError> {
    match outcome {
        WaitOutcome::MissingCell { cell_id } => Ok(ToolExecutionOutput::Failure(format!(
            "Code Mode cell is unavailable: {cell_id}"
        ))),
        WaitOutcome::LiveCell { response } => response_output(response),
    }
}

fn response_output(response: RuntimeResponse) -> Result<ToolExecutionOutput, CoreError> {
    match response {
        RuntimeResponse::Running {
            cell_id,
            content_items,
        } => live_response_output("running", cell_id, content_items),
        RuntimeResponse::Yielded {
            cell_id,
            content_items,
        } => live_response_output("yielded", cell_id, content_items),
        RuntimeResponse::Terminated {
            cell_id,
            content_items,
        } => terminal_response_output("terminated", cell_id, content_items, true),
        RuntimeResponse::Result {
            cell_id,
            content_items,
            error_text,
        } => {
            let content = output_items_to_content(content_items)?;
            match error_text {
                Some(error) if content.is_empty() => Ok(ToolExecutionOutput::Failure(format!(
                    "Code Mode cell {cell_id} failed: {error}"
                ))),
                Some(error) => {
                    let mut content = content;
                    content.insert(
                        0,
                        ContentPart::Text(format!("Code Mode cell failed: {error}")),
                    );
                    Ok(ToolExecutionOutput::FailureContent(content))
                }
                None if content.is_empty() => Ok(ToolExecutionOutput::Success(format!(
                    "Code Mode cell {cell_id} completed"
                ))),
                None => Ok(ToolExecutionOutput::SuccessContent(content)),
            }
        }
        RuntimeResponse::Unknown {
            cell_id,
            reason,
            content_items: _,
        } => Ok(ToolExecutionOutput::OutcomeUnknown(format!(
            "Code Mode cell {cell_id} has unknown outcome: {reason}"
        ))),
    }
}

fn live_response_output(
    state: &str,
    cell_id: CellId,
    content_items: Vec<OutputItem>,
) -> Result<ToolExecutionOutput, CoreError> {
    let mut content = output_items_to_content(content_items)?;
    content.insert(
        0,
        ContentPart::Text(format!(
            "Code Mode cell {cell_id} is {state}; call wait with cellId `{cell_id}` to continue"
        )),
    );
    Ok(ToolExecutionOutput::SuccessContent(content))
}

fn terminal_response_output(
    state: &str,
    cell_id: CellId,
    content_items: Vec<OutputItem>,
    failed: bool,
) -> Result<ToolExecutionOutput, CoreError> {
    let mut content = output_items_to_content(content_items)?;
    content.insert(
        0,
        ContentPart::Text(format!("Code Mode cell {cell_id} was {state}")),
    );
    if failed {
        Ok(ToolExecutionOutput::FailureContent(content))
    } else {
        Ok(ToolExecutionOutput::SuccessContent(content))
    }
}

fn output_items_to_content(items: Vec<OutputItem>) -> Result<Vec<ContentPart>, CoreError> {
    items
        .into_iter()
        .map(|item| match item {
            OutputItem::Text { text } => Ok(ContentPart::Text(text)),
            OutputItem::Image { image_url, detail } => Ok(ContentPart::ImageUrl {
                url: image_url,
                detail: parse_image_detail(detail.as_deref())?,
            }),
        })
        .collect()
}

fn parse_image_detail(detail: Option<&str>) -> Result<ImageDetail, CoreError> {
    match detail.unwrap_or("auto") {
        "auto" => Ok(ImageDetail::Auto),
        "low" => Ok(ImageDetail::Low),
        "high" => Ok(ImageDetail::High),
        "original" => Ok(ImageDetail::Original),
        value => Err(CoreError::InvalidInput(format!(
            "unsupported Code Mode image detail: {value}"
        ))),
    }
}

pub(super) struct ToolResultRef<'a> {
    text: &'a str,
    content: Option<&'a [ContentPart]>,
    is_error: bool,
}

pub(super) fn find_tool_result<'a>(
    items: &'a [ThreadItem],
    tool_call_id: &ToolCallId,
) -> Option<ToolResultRef<'a>> {
    items.iter().rev().find_map(|item| match item {
        ThreadItem::ToolResult {
            tool_call_id: result_id,
            text,
            content,
            is_error,
            ..
        } if result_id == tool_call_id => Some(ToolResultRef {
            text,
            content: content.as_deref(),
            is_error: *is_error,
        }),
        _ => None,
    })
}

pub(super) fn result_to_value(result: ToolResultRef<'_>) -> Result<serde_json::Value, CoreError> {
    if let Some(content) = result.content {
        return Ok(serde_json::json!({
            "text": result.text,
            "content": content,
            "isError": result.is_error,
        }));
    }
    if result.is_error {
        return Err(CoreError::Execution(result.text.to_owned()));
    }
    Ok(serde_json::Value::String(result.text.to_owned()))
}

pub(super) fn interaction_pending_for_item(
    snapshot: &ThreadSnapshot,
    turn_id: &TurnId,
    item_id: &ItemId,
) -> bool {
    snapshot
        .turns
        .iter()
        .find(|turn| &turn.turn_id == turn_id)
        .and_then(|turn| turn.pending_interaction.as_ref())
        .is_some_and(|interaction| interaction.item_id.as_ref() == Some(item_id))
}

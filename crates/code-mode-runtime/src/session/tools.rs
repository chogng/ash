use super::ToolCompletion;
use ash_code_mode_protocol::CellId;
use ash_code_mode_protocol::NestedToolCall;
use ash_code_mode_protocol::RuntimeNotification;
use ash_code_mode_protocol::ToolInvoker;
use serde_json::Value;
use std::sync::Arc;
use std::sync::mpsc::Sender;

/// Delivers one nested result to the owning cell without retaining any V8 handles.
pub struct ToolReply {
    runtime_tool_call_id: String,
    sender: Sender<ToolCompletion>,
}

impl ToolReply {
    pub(crate) fn new(runtime_tool_call_id: String, sender: Sender<ToolCompletion>) -> Self {
        Self {
            runtime_tool_call_id,
            sender,
        }
    }

    pub fn complete(self, result: Result<Value, String>) {
        // The cell may already have exited or been cancelled.
        let _ = self.sender.send(ToolCompletion {
            runtime_tool_call_id: self.runtime_tool_call_id,
            result,
        });
    }
}

/// Starts calls without waiting on the V8 thread. The dispatcher owns each reply
/// until completion or cancellation. Only the cell thread resolves JS promises.
pub trait ToolDispatcher: Send + Sync {
    fn dispatch(self: Arc<Self>, call: NestedToolCall, reply: ToolReply);
    fn notify(&self, notification: RuntimeNotification) -> Result<(), String>;
    fn cancel_cell(&self, cell_id: &CellId);
    fn cancel(&self) {}
}

// In-process brokers may block on approval. The stdio host can dispatch directly.
impl<T: ToolInvoker + 'static> ToolDispatcher for T {
    fn dispatch(self: Arc<Self>, call: NestedToolCall, reply: ToolReply) {
        self.invoke(
            call,
            ash_code_mode_protocol::ToolCompletion::new(move |result| reply.complete(result)),
        );
    }

    fn notify(&self, notification: RuntimeNotification) -> Result<(), String> {
        ToolInvoker::notify(self, notification)
    }

    fn cancel_cell(&self, cell_id: &CellId) {
        ToolInvoker::cancel_cell(self, cell_id);
    }

    fn cancel(&self) {
        ToolInvoker::cancel(self);
    }
}

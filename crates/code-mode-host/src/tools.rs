use crate::output::send;
use ash_code_mode_protocol::CellId;
use ash_code_mode_protocol::HostFrame;
use ash_code_mode_protocol::HostToClient;
use ash_code_mode_protocol::NestedToolCall;
use ash_code_mode_protocol::RuntimeNotification;
use ash_code_mode_protocol::write_frame;
use ash_code_mode_runtime::ToolDispatcher;
use ash_code_mode_runtime::ToolReply;
use std::collections::BTreeMap;
use std::io;
use std::io::BufWriter;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::mpsc;

type Writer = Arc<Mutex<BufWriter<io::Stdout>>>;
type ActiveCells = Mutex<BTreeMap<CellId, BTreeMap<String, ToolReply>>>;

pub(super) struct StdioToolInvoker {
    writer: Writer,
    cells: Arc<ActiveCells>,
    calls: mpsc::Sender<(NestedToolCall, ToolReply)>,
}

impl StdioToolInvoker {
    pub(super) fn new(writer: Writer) -> io::Result<Self> {
        let (calls, receiver) = mpsc::channel();
        let cells = Arc::new(Mutex::new(BTreeMap::new()));
        let output = Arc::clone(&writer);
        let pending = Arc::clone(&cells);
        // A slow pipe must not block the isolate. One writer handles every cell,
        // and the stdin reader completes calls directly in any order.
        std::thread::Builder::new()
            .name("code-mode-tools".into())
            .spawn(move || {
                for (call, reply) in receiver {
                    forward(&output, &pending, call, reply);
                }
            })?;
        Ok(Self {
            writer,
            cells,
            calls,
        })
    }

    pub(super) fn register(&self, cell_id: CellId) {
        self.cells.lock().unwrap().insert(cell_id, BTreeMap::new());
    }

    pub(super) fn complete(
        &self,
        cell_id: &CellId,
        runtime_call_id: &str,
        result: Result<serde_json::Value, String>,
    ) {
        // Late completion after cancellation has no authority over another cell.
        let reply = self
            .cells
            .lock()
            .unwrap()
            .get_mut(cell_id)
            .and_then(|calls| calls.remove(runtime_call_id));
        if let Some(reply) = reply {
            reply.complete(result);
        }
    }

    pub(super) fn close_pending(&self) {
        let cells = std::mem::take(&mut *self.cells.lock().unwrap());
        for reply in cells.into_values().flat_map(BTreeMap::into_values) {
            reply.complete(Err(
                "Code Mode Host closed before the tool callback completed".into(),
            ));
        }
    }
}

impl ToolDispatcher for StdioToolInvoker {
    fn dispatch(self: Arc<Self>, call: NestedToolCall, reply: ToolReply) {
        if let Err(mpsc::SendError((_, reply))) = self.calls.send((call, reply)) {
            reply.complete(Err("Code Mode Host tool writer closed".into()));
        }
    }

    fn notify(&self, notification: RuntimeNotification) -> Result<(), String> {
        send(&self.writer, None, HostToClient::Notification(notification))
            .map_err(|error| error.to_string())
    }

    fn cancel_cell(&self, cell_id: &CellId) {
        let Some(calls) = self.cells.lock().unwrap().remove(cell_id) else {
            return;
        };
        for reply in calls.into_values() {
            reply.complete(Err(
                "Code Mode cell closed before the tool callback completed".into(),
            ));
        }
        let _ = send(
            &self.writer,
            None,
            HostToClient::CancelCellTools {
                cell_id: cell_id.clone(),
            },
        );
    }
}

fn forward(writer: &Writer, cells: &ActiveCells, call: NestedToolCall, reply: ToolReply) {
    // Register under the writer lock so a cancellation frame can never overtake
    // a registered call. Never hold the cell registry while writing to the pipe.
    let Ok(mut writer) = writer.lock() else {
        reply.complete(Err("Code Mode Host output writer was poisoned".into()));
        return;
    };
    let cell_id = call.cell_id.clone();
    let id = call.runtime_tool_call_id.clone();
    {
        let mut cells = cells.lock().unwrap();
        let Some(calls) = cells.get_mut(&cell_id) else {
            reply.complete(Err("Code Mode cell has been cancelled".into()));
            return;
        };
        calls.insert(id.clone(), reply);
    }
    if let Err(error) = write_frame(
        &mut *writer,
        &HostFrame {
            request_id: None,
            message: HostToClient::ToolCall(call),
        },
    ) && let Some(reply) = cells
        .lock()
        .unwrap()
        .get_mut(&cell_id)
        .and_then(|calls| calls.remove(&id))
    {
        reply.complete(Err(error.to_string()));
    }
}

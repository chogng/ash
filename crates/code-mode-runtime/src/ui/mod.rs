//! Dedicated UI plugin process. The dispatcher owns admission, deadlines and reply
//! ordering. Only one isolate executes at a time, always on its own thread.

mod dispatcher;
mod engine;
mod stdio;
mod worker;

use ash_plugin_host::protocol::ErrorCode;
use ash_plugin_host::protocol::HostMessage;
use ash_plugin_host::protocol::MAX_IN_FLIGHT_TURNS;
use ash_plugin_host::protocol::Packet;
use ash_plugin_host::protocol::PluginScriptError;
use ash_plugin_host::protocol::RuntimeMessage;
use dispatcher::Dispatcher;
use std::io;
use std::sync::mpsc;
use v8_runtime::V8JitMode;

#[derive(Debug)]
struct Failure {
    code: ErrorCode,
    detail: Option<PluginScriptError>,
}

impl From<ErrorCode> for Failure {
    fn from(code: ErrorCode) -> Self {
        Self { code, detail: None }
    }
}

type Response = Result<Vec<RuntimeMessage>, Failure>;

enum Event {
    Request(Packet<HostMessage>),
    Complete(Response),
    Stopped(io::Result<()>),
}

/// The executable selects this entry point before any other V8 user can enable JIT.
pub fn run() -> io::Result<()> {
    v8_runtime::initialize_v8(V8JitMode::Disabled).map_err(io::Error::other)?;
    let (sender, events) = mpsc::sync_channel(MAX_IN_FLIGHT_TURNS);
    let (output, writer) = stdio::connect(sender.clone())?;
    Dispatcher::new(sender, output).serve(events)?;
    writer
        .join()
        .map_err(|_| io::Error::other("UI output thread failed"))?
}

//! Embedded V8 execution for Ash Code Mode.
//!
//! The runtime owns only JavaScript state. Tool execution crosses the [`ToolDispatcher`] boundary,
//! so JavaScript never receives filesystem, network, or process handles. Core can implement the
//! boundary with its ordinary approval and durable nested-call broker.

mod callbacks;
mod globals;
mod session;
mod ui;
mod value;

pub use ash_code_mode_protocol::RuntimeError;
pub use ash_code_mode_protocol::ToolInvoker;
pub use ash_code_mode_protocol::limit_output;
pub use session::CodeModeRuntime;
pub use session::CodeModeStore;
pub use session::StoreSnapshot;
pub use session::ToolDispatcher;
pub use session::ToolReply;
pub use ui::run as run_ui_sandbox;
pub use v8_runtime::V8JitMode;
pub use v8_runtime::initialize_v8;

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;

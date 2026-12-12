// Adapted for Ash from OpenAI Codex (Apache-2.0). See crates/plugin-host/NOTICE.
//! Bounded IPC and lifetime management for the dedicated V8 plugin process.

pub mod framing;
mod process;
pub mod protocol;

pub use process::PluginExit;
pub use process::PluginProcess;
pub use process::PluginProcessError;

pub const HELPER_ARGUMENT: &str = "--ash-ui-plugin-process";
pub const READY: &[u8] = b"ash-ui-plugin-process/3";

pub const MAX_INSTANCES: usize = 32;

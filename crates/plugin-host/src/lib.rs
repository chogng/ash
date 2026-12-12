//! Process boundary shared by Ash and the UI plugin mode of ash-code-mode-host.

pub mod framing;
mod process;
pub mod protocol;

pub use process::PluginExit;
pub use process::PluginProcess;
pub use process::PluginProcessError;

pub const READY: &[u8] = b"ash-ui-plugin-process/3";
pub const HELPER_ARGUMENT: &str = "--ash-ui-plugin-process";
pub const MAX_INSTANCES: usize = 32;

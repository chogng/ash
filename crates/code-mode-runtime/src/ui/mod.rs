// Adapted for Ash from OpenAI Codex (Apache-2.0). See crates/plugin-host/NOTICE.
//! Lightweight UI isolates share one bounded executor in the plugin process.
//! No ordinary CodeMode tools or globals.
//! Script failures discard their isolate without affecting its peers.

mod engine;
mod failures;
mod transport;
mod watchdog;
mod workers;

use std::io;

/// Run the plugin protocol on stdio in a dedicated process. V8 must start with JIT disabled.
pub fn run() -> io::Result<()> {
    crate::initialize_v8(crate::V8JitMode::Disabled).map_err(io::Error::other)?;
    workers::run()
}

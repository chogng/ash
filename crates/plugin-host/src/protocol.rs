//! JSON payloads for version 3 of the Ash UI plugin pipe.
//!
//! Instance numbers are allocated in ascending order by the host. A dispatch ID
//! belongs to one instance and stays live across a pending notification.

use serde::Deserialize;
use serde::Serialize;
use std::fmt;
use std::time::Duration;

pub const TURN_TIMEOUT: Duration = Duration::from_millis(100);
pub const MAX_IN_FLIGHT_TURNS: usize = 8;
pub const MAX_PENDING_PROMISES: usize = 1024;

pub const MAX_METHOD: usize = 1024;
pub const MAX_SCRIPT_ERROR_BYTES: usize = 16 * 1024;
pub const MAX_RESULT: usize = 64 * 1024;
pub const MAX_SOURCE: usize = 128 * 1024;

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Packet<T> {
    pub instance: u64,
    pub message: T,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, Copy, Clone)]
#[serde(rename_all = "camelCase")]
pub enum ReturnMode {
    Sync,
    MaybeAsync,
}

// Empty struct variants keep serde's unknown-field check active on control messages.
#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(
    deny_unknown_fields,
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HostMessage {
    Initialize {
        source: String,
    },
    Dispatch {
        id: u64,
        export: String,
        return_mode: ReturnMode,
    },
    Close {},
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq, Copy, Clone)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidProgram,
    ExecutionFailed,
    ExecutionTimedOut,
    InvalidResult,
    QuotaExceeded,
    InstanceClosed,
}

/// Script text is untrusted. Retain it on the wire, but omit it from diagnostics.
#[derive(Serialize, Deserialize, Clone, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct PluginScriptError {
    pub message: String,
    pub line: Option<usize>,
    pub column: Option<usize>,
    pub truncated: bool,
}

impl fmt::Debug for PluginScriptError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("PluginScriptError")
            .field("line", &self.line)
            .field("column", &self.column)
            .field("truncated", &self.truncated)
            .finish_non_exhaustive()
    }
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(
    deny_unknown_fields,
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RuntimeMessage {
    Initialized {},
    Pending {
        id: u64,
    },
    Reply {
        id: u64,
        value: String,
    },
    Error {
        code: ErrorCode,
        script_error: Option<PluginScriptError>,
    },
    Closed {},
}

#[cfg(test)]
#[path = "protocol_tests.rs"]
mod tests;

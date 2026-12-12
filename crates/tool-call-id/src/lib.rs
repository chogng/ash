//! Durable tool invocation identity shared by the agent and Code Mode.
//! The JavaScript runtime's call counter is local to a single cell.

use ash_utils_string::InvalidIdentifier;
use ash_utils_string::validate_identifier;
use schemars::JsonSchema;
use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;
use std::fmt;
use ts_rs::TS;

/// Stable identity for one model-requested tool call and its eventual result.
#[derive(Clone, Debug, Eq, Hash, JsonSchema, Ord, PartialEq, PartialOrd, Serialize, TS)]
pub struct ToolCallId(#[schemars(length(min = 1))] String);

impl ToolCallId {
    pub fn new(value: impl Into<String>) -> Result<Self, InvalidIdentifier> {
        validate_identifier(value, "tool call ID").map(Self)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Preserves the ID recorded in transcripts for a nested call under this execution.
    pub fn code_mode_child(&self, runtime_call_id: &str) -> Self {
        Self(format!("code-{self}-{runtime_call_id}"))
    }
}

impl fmt::Display for ToolCallId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

impl<'de> Deserialize<'de> for ToolCallId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(String::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;

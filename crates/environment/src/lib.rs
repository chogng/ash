//! Shared identity for an execution environment.

use schemars::JsonSchema;
use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;
use std::fmt;
use std::str::FromStr;
use ts_rs::TS;

const LOCAL_ENVIRONMENT_ID: &str = "local";

/// Stable host-selected identity for one execution and filesystem environment.
#[derive(Clone, Debug, Eq, Hash, JsonSchema, Ord, PartialEq, PartialOrd, Serialize, TS)]
// The exported schema name participates in the App Server compatibility hash.
#[schemars(transparent, rename = "EnvId")]
#[ts(type = "string")]
pub struct EnvironmentId(String);

impl EnvironmentId {
    pub fn new(value: impl Into<String>) -> Result<Self, EnvironmentIdError> {
        let value = value.into();
        if value.trim().is_empty() {
            return Err(EnvironmentIdError);
        }
        Ok(Self(value))
    }

    /// Identifies the host-local execution environment.
    pub fn local() -> Self {
        Self(LOCAL_ENVIRONMENT_ID.to_owned())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for EnvironmentId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl FromStr for EnvironmentId {
    type Err = EnvironmentIdError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::new(value)
    }
}

impl<'de> Deserialize<'de> for EnvironmentId {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::new(String::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct EnvironmentIdError;

impl fmt::Display for EnvironmentIdError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("environment ID must not be empty")
    }
}

impl std::error::Error for EnvironmentIdError {}

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;

mod directory;
pub use directory::DirPathError;
pub use directory::Directory;
pub use directory::LocalFileDriver;

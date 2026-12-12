//! Pairs executor routing identities with their aliases in one session.

pub use ash_environment::EnvironmentId as RegisteredEnvironmentId;
use ash_utils_model_facing_id::ModelFacingId;
use ash_utils_model_facing_id::ModelIdKind;
use serde::Deserialize;
use serde::Serialize;
use std::fmt;

pub type EnvironmentIdMap = ash_utils_model_facing_id::SessionModelIdMapping<EnvironmentIdPair>;

/// The alias visible in environment tool arguments, never a routing key.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ModelEnvironmentId(ModelFacingId);

impl ModelEnvironmentId {
    pub const PREFIX: &'static str = "env";
}

impl fmt::Display for ModelEnvironmentId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", Self::PREFIX, self.0)
    }
}

impl From<ModelFacingId> for ModelEnvironmentId {
    fn from(id: ModelFacingId) -> Self {
        Self(id)
    }
}

/// A registered executor and the model-facing name assigned by its session's store.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct EnvironmentIdPair {
    registered: RegisteredEnvironmentId,
    model: ModelEnvironmentId,
}

impl EnvironmentIdPair {
    pub fn registered(&self) -> &RegisteredEnvironmentId {
        &self.registered
    }

    pub fn model(&self) -> ModelEnvironmentId {
        self.model
    }
}

impl ModelIdKind for EnvironmentIdPair {
    const PREFIX: &'static str = ModelEnvironmentId::PREFIX;
    type Key = RegisteredEnvironmentId;
    type Alias = ModelEnvironmentId;

    fn from_parts(registered: Self::Key, model: Self::Alias) -> Self {
        Self { registered, model }
    }
}

#[cfg(test)]
#[path = "environment_id_tests.rs"]
mod tests;

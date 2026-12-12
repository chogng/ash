//! Session-scoped environment aliases. Only registered IDs are used for routing.

pub use ash_environment::EnvironmentId as RegisteredEnvironmentId;
use ash_utils_model_facing_id::Alias;
use ash_utils_model_facing_id::AliasSequence;
use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;
use std::collections::BTreeSet;
use std::fmt;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EnvironmentIdMap {
    seed: AliasSequence,
    // List indices are stable across persistence and forks. Never sort or
    // compact this list when an environment is temporarily unavailable.
    #[serde(deserialize_with = "read_registration_order")]
    keys: Vec<RegisteredEnvironmentId>,
}

fn read_registration_order<'de, D: Deserializer<'de>>(
    input: D,
) -> Result<Vec<RegisteredEnvironmentId>, D::Error> {
    let keys = Vec::<RegisteredEnvironmentId>::deserialize(input)?;
    let mut seen = BTreeSet::new();
    if keys.iter().any(|key| !seen.insert(key)) {
        return Err(serde::de::Error::custom(
            "duplicate environment registration",
        ));
    }
    Ok(keys)
}

impl EnvironmentIdMap {
    fn binding(&self, index: usize) -> EnvironmentIdPair {
        EnvironmentIdPair(
            self.keys[index].clone(),
            ModelEnvironmentId(self.seed.at(index as u64)),
        )
    }

    pub fn lookup(&self, registered: &RegisteredEnvironmentId) -> Option<EnvironmentIdPair> {
        self.keys
            .iter()
            .position(|item| item == registered)
            .map(|index| self.binding(index))
    }

    pub fn get_or_assign(&mut self, registered: RegisteredEnvironmentId) -> EnvironmentIdPair {
        if let Some(pair) = self.lookup(&registered) {
            return pair;
        }
        let next = self.keys.len();
        self.keys.push(registered);
        self.binding(next)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvironmentIdPair(RegisteredEnvironmentId, ModelEnvironmentId);

impl EnvironmentIdPair {
    pub fn registered(&self) -> &RegisteredEnvironmentId {
        &self.0
    }

    pub fn model(&self) -> ModelEnvironmentId {
        self.1
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ModelEnvironmentId(Alias);

impl fmt::Display for ModelEnvironmentId {
    fn fmt(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(output, "env{}", self.0)
    }
}

#[cfg(test)]
mod environment_id_tests;

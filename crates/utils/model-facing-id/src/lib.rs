//! Stable aliases for small, session-scoped namespaces. The seed and key order
//! are sufficient to restore every name, including names inherited by a fork.

use serde::Deserialize;
use serde::Deserializer;
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::collections::HashSet;
use std::fmt;
use std::hash::Hash;

/// Binds a stable external key to an alias in a distinct model namespace.
pub trait ModelIdKind {
    const PREFIX: &'static str;
    type Key: Clone + Eq + Hash + Serialize + DeserializeOwned;
    type Alias: From<ModelFacingId>;

    fn from_parts(key: Self::Key, alias: Self::Alias) -> Self;
}

/// Numeric part of an alias. Decimal groups of three keep short names token efficient.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ModelFacingId(u64);

impl fmt::Display for ModelFacingId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let width = (self.0.checked_ilog10().unwrap_or(0) as usize + 1).next_multiple_of(3);
        write!(f, "{:0width$}", self.0)
    }
}

/// Append-only allocation order for one kind. Stores commit changes before exposing aliases.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(bound = "", deny_unknown_fields)]
pub struct SessionModelIdMapping<I: ModelIdKind> {
    seed: u64,
    #[serde(deserialize_with = "unique_keys")]
    keys: Vec<I::Key>,
}

fn unique_keys<'de, D: Deserializer<'de>, K: Deserialize<'de> + Eq + Hash>(
    deserializer: D,
) -> Result<Vec<K>, D::Error> {
    let keys = Vec::<K>::deserialize(deserializer)?;
    let mut seen = HashSet::with_capacity(keys.len());
    if keys.iter().any(|key| !seen.insert(key)) {
        return Err(serde::de::Error::custom("duplicate model ID key"));
    }
    Ok(keys)
}

impl<I: ModelIdKind> Default for SessionModelIdMapping<I> {
    fn default() -> Self {
        Self {
            seed: derive_seed(rand::random(), I::PREFIX),
            keys: Vec::new(),
        }
    }
}

impl<I: ModelIdKind> SessionModelIdMapping<I> {
    pub fn lookup(&self, key: &I::Key) -> Option<I> {
        let ordinal = self.keys.iter().position(|bound| bound == key)?;
        Some(self.pair(key, ordinal))
    }

    pub fn get_or_assign(&mut self, key: I::Key) -> I {
        if let Some(pair) = self.lookup(&key) {
            return pair;
        }
        let pair = self.pair(&key, self.keys.len());
        self.keys.push(key);
        pair
    }

    fn pair(&self, key: &I::Key, ordinal: usize) -> I {
        I::from_parts(
            key.clone(),
            ModelFacingId(permute(self.seed, ordinal as u64)).into(),
        )
    }
}

fn derive_seed(seed: u64, prefix: &str) -> u64 {
    let mut hasher = blake3::Hasher::new();
    hasher.update(&seed.to_le_bytes());
    hasher.update(prefix.as_bytes());
    let mut bytes = [0; 8];
    hasher.finalize_xof().fill(&mut bytes);
    u64::from_le_bytes(bytes)
}

// Codex v1 permutation. Pool boundaries, the four rounds and the input encoding
// are part of the stored format. Complete each decimal width before widening.
fn permute(seed: u64, ordinal: u64) -> u64 {
    const GROUP_SIZE: u64 = 1_000;
    let mut start = 0;
    let mut end = GROUP_SIZE - 1;
    while ordinal > end {
        start = end + 1;
        end = start
            .checked_mul(GROUP_SIZE)
            .map_or(u64::MAX, |next| next - 1);
    }
    let size = end - start + 1;
    let bits = u64::BITS - (size - 1).leading_zeros();
    let half_bits = bits.div_ceil(2);
    let half_mask = (1_u64 << half_bits) - 1;
    let input_len = 17 + half_bits.div_ceil(8) as usize;
    let mut input = [0; 25];
    input[..8].copy_from_slice(&seed.to_le_bytes());
    input[8..16].copy_from_slice(&(start / GROUP_SIZE).to_le_bytes());

    let mut slot = ordinal - start;
    loop {
        let (mut left, mut right) = (slot >> half_bits, slot & half_mask);
        for round in 0..4 {
            input[16] = round;
            input[17..].copy_from_slice(&right.to_le_bytes());
            let hash = blake3::hash(&input[..input_len]);
            let mut bytes = [0; 8];
            bytes.copy_from_slice(&hash.as_bytes()[..8]);
            let f = u64::from_le_bytes(bytes) & half_mask;
            (left, right) = (right, left ^ f);
        }
        slot = (left << half_bits) | right;
        // Cycle-walk the balanced Feistel domain until the slot is in this pool.
        if slot < size {
            return start + slot;
        }
    }
}

#[cfg(test)]
#[path = "model_facing_id_tests.rs"]
mod tests;

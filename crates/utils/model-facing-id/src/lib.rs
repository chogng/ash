//! Deterministic, numeric aliases for positions in an append-only session list.

use serde::Deserialize;
use serde::Serialize;
use std::fmt;

/// The seed is the only part of the sequence stored alongside the session.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(transparent)]
pub struct AliasSequence(u64);

impl Default for AliasSequence {
    fn default() -> Self {
        Self(rand::random())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Alias(u64);

impl fmt::Display for Alias {
    fn fmt(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
        let digits = self.0.checked_ilog10().unwrap_or_default() as usize + 1;
        let width = digits.next_multiple_of(3);
        write!(output, "{:0width$}", self.0)
    }
}

impl AliasSequence {
    /// Each block fills all remaining aliases of one display width. The upper
    /// bound on the last block is exclusive, so it needs one extra bit.
    pub fn at(self, position: u64) -> Alias {
        let ceiling = 1_u128 << u64::BITS;
        let mut block = 0..1000_u128;
        while u128::from(position) >= block.end {
            block = block.end..ceiling.min(block.end * 1000);
        }
        let count = block.end - block.start;
        let half_bits = count.next_power_of_two().ilog2().div_ceil(2);
        let radix = 1_u64 << half_bits;
        let mut domain = blake3::Hasher::new();
        domain.update(&self.0.to_le_bytes());
        domain.update(&((block.start / 1000) as u64).to_le_bytes());

        // A Feistel permutation on a square of powers of two is invertible.
        // Skipping values outside the block preserves uniqueness without a
        // reverse map or a table of unused IDs.
        let mask = |step: u8, input: u64| {
            let mut bytes = [0; 8];
            domain
                .clone()
                .update(&[step])
                .update(&input.to_le_bytes()[..half_bits.div_ceil(8) as usize])
                .finalize_xof()
                .fill(&mut bytes);
            u64::from_le_bytes(bytes) % radix
        };
        let mut index = position - block.start as u64;
        loop {
            let mut hi = index / radix;
            let mut lo = index % radix;
            for step in [0, 2] {
                hi ^= mask(step, lo);
                lo ^= mask(step + 1, hi);
            }
            index = hi * radix + lo;
            if u128::from(index) < count {
                return Alias(block.start as u64 + index);
            }
        }
    }
}

#[cfg(test)]
mod model_facing_id_tests;

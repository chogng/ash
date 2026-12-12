use super::*;
use std::collections::BTreeSet;

#[test]
fn a_session_uses_every_short_code_once() {
    let sequence = AliasSequence(123);
    let labels = (0..1000)
        .map(|i| sequence.at(i).to_string())
        .collect::<BTreeSet<_>>();
    assert_eq!(labels, (0..1000).map(|n| format!("{n:03}")).collect());
    assert_eq!(sequence.at(1000).to_string().len(), 6);
    assert_ne!(sequence.at(0), AliasSequence(124).at(0));
}

#[test]
fn persisted_positions_are_random_access_and_stable() {
    // Same seed as the persisted environment record in the consumer test.
    // Position 999999 leaves its block on the first permutation.
    let session = AliasSequence(42);
    let positions = [u64::MAX, 8080, 999_999, 1000, 999, 1_000_000, 0];
    assert_eq!(
        positions.map(|index| session.at(index).to_string()),
        [
            "010340202346279504919",
            "685009",
            "325050",
            "071405",
            "297",
            "330365577",
            "097"
        ]
    );
}

#[test]
fn every_display_width_is_disjoint_including_the_last_partial_block() {
    let sequence = AliasSequence(u64::MAX);
    let mut lower = 0;
    for width in (3..=21).step_by(3) {
        let upper = 10_u64.checked_pow(width).map_or(u64::MAX, |n| n - 1);
        for index in [lower, lower + 1, upper - 1, upper] {
            let code = sequence.at(index);
            assert!((lower..=upper).contains(&code.0));
            assert_eq!(code.to_string().len(), width as usize);
        }
        lower = upper.saturating_add(1);
    }
}

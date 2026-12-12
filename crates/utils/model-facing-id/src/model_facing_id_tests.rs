use super::*;

#[test]
fn v1_matches_codex_at_pool_boundaries_and_after_cycle_walking() {
    assert_eq!(derive_seed(42, "environment"), 0xc9b5_d0ac_9722_ea42);
    let seed = 0x1234_5678_9abc_def0;
    for (ordinal, expected) in [
        (0, "895"),
        (999, "553"),
        (1_000, "661326"),
        (1_605, "765577"),
        (999_999, "753874"),
        (1_000_000, "286136338"),
        (1_000_000_000_000_000_000, "012827849051678362461"),
    ] {
        assert_eq!(ModelFacingId(permute(seed, ordinal)).to_string(), expected);
    }
}

#[test]
fn exhausts_every_three_digit_alias_before_allocating_six_digits() {
    let mut values = (0..1_000)
        .map(|ordinal| permute(42, ordinal))
        .collect::<Vec<_>>();
    values.sort_unstable();
    assert_eq!(values, (0..1_000).collect::<Vec<_>>());
    assert_eq!(ModelFacingId(0).to_string(), "000");
    assert_eq!(ModelFacingId(1_000).to_string(), "001000");
    assert!((1_000..1_000_000).contains(&permute(42, 1_000)));
}

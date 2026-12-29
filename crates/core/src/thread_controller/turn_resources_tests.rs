use super::budget_window_start;

#[test]
fn persistent_renewal_uses_the_next_model_step_even_after_a_long_wait() {
    let start = 1_000_000;
    let interval = 43_200_000;
    let mut renewal = None;
    let mut step = |elapsed, advance| {
        budget_window_start(&mut renewal, start, start + elapsed, Some(43_200), advance)
    };
    assert_eq!(step(interval - 1, true), start);
    assert_eq!(step(interval, true), start + interval);
    assert_eq!(step(interval - 1, true), start + interval);
    assert_eq!(step(2 * interval - 1, true), start + interval);
    assert_eq!(step(2 * interval, false), start + 2 * interval);
    assert_eq!(step(2 * interval + 100, true), start + 2 * interval + 100);
    let wake = 7 * interval + 800;
    assert_eq!(step(wake, true), start + wake);
    assert_eq!(step(wake + interval - 1, true), start + wake);
}

#[test]
fn persistent_deadline_without_a_positive_refresh_interval_is_fixed() {
    for interval in [None, Some(0)] {
        let mut renewal = None;
        assert_eq!(
            budget_window_start(&mut renewal, 100, u64::MAX, interval, true),
            100
        );
        assert_eq!(renewal, None);
    }
}

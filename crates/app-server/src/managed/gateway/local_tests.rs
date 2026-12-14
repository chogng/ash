use super::*;

#[test]
fn route_idle_is_fenced_by_requests_leases_and_fresh_demand() {
    let now = Instant::now();
    let mut state = State {
        last_use: Some(now),
        ..State::default()
    };
    assert!(!state.idle(now));
    let later = now + ROUTE_GRACE;
    assert!(state.idle(later));
    assert_eq!(
        state.next_check(later - Duration::from_secs(1)),
        Duration::from_secs(1)
    );
    assert_eq!(state.next_check(later), ROUTE_GRACE);
    state.ordinary = 1;
    assert!(!state.idle(later));
    state.ordinary = 0;
    state.control = 1;
    assert!(!state.idle(later));
    state.control = 0;
    state.last_use = Some(later);
    assert!(!state.idle(later));
    state.owns_handles = true;
    assert!(!state.idle(later + ROUTE_GRACE));
    assert!(!replayable(None));
    assert!(!replayable(client_method("git/repositories")));
    assert!(replayable(client_method("session/thread/read")));
}

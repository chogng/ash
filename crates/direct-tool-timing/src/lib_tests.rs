use super::*;
use ash_utils_critical_path::Work;
use std::time::Duration;
use std::time::Instant;

#[test]
fn only_the_last_returning_branch_releases_the_batch() {
    let start = Instant::now();
    let root = CriticalPath::new(start);
    drop(root.measure(Work::Sampling));
    let tools = Arc::new(DirectToolTimings::new(root.clone()));
    let slow = tools.start_direct_call();
    let fast = tools.start_direct_call();
    let late_review = fast.path().measure(Work::AutoReview);
    let stale = fast.path().clone();
    drop(fast);
    assert!(tools.owner(&stale).is_none());
    assert_eq!(
        root.snapshot().unwrap().durations.auto_review,
        Duration::ZERO
    );
    let wait = slow.path().measure(Work::UserWait);
    drop(late_review);
    let live = slow.snapshot().unwrap();
    assert!(live.durations.user_wait > Duration::ZERO);
    assert_eq!(live.durations.sampling_requests, 1);
    assert_eq!(root.snapshot().unwrap().durations.user_wait, Duration::ZERO);
    drop(wait);
    drop(slow);
    let done = tools.finish(None).unwrap();
    assert_eq!(done.durations.elapsed(), done.cutoff - start);
    assert_eq!(done.durations.auto_review, Duration::ZERO);
    assert!(done.durations.user_wait >= live.durations.user_wait);
    assert_eq!(done.durations.sampling_requests, 1);
}

#[test]
fn a_durable_wait_keeps_only_its_own_invocation_alive() {
    let root = CriticalPath::new(Instant::now());
    let tools = Arc::new(DirectToolTimings::new(root.clone()));
    let call = tools.start_direct_call();
    let path = call.path().clone();
    assert!(tools.owner(&path.fork_tool()).is_none());
    let pin = tools.owner(&path).unwrap();
    let wait = path.measure(Work::UserWait);
    drop(call);
    assert!(pin.snapshot().unwrap().durations.user_wait > Duration::ZERO);
    drop(wait);
    drop(pin);
    let next = tools.start_direct_call();
    assert!(tools.owner(&path).is_none());
    assert!(next.snapshot().unwrap().durations.user_wait > Duration::ZERO);
}

#[test]
fn cancellation_includes_live_review_and_rejects_late_dispatch() {
    let tools = Arc::new(DirectToolTimings::new(CriticalPath::new(Instant::now())));
    let call = tools.start_direct_call();
    let review = call.path().measure(Work::AutoReview);
    let terminal = tools.finish(None).unwrap();
    assert!(terminal.durations.auto_review > Duration::ZERO);
    assert!(call.snapshot().is_none());
    drop(call);
    drop(review);
    assert!(tools.finish(None).is_none());
}

#[test]
fn ordered_commit_inherits_only_a_predecessor_that_blocked_the_result() {
    let root = CriticalPath::new(Instant::now());
    let tools = Arc::new(DirectToolTimings::new(root.clone()));
    let first = tools.start_direct_call();
    let fast = tools.start_direct_call();
    let slow = tools.start_direct_call();
    let ready = Instant::now();
    drop(first.path().measure(Work::UserWait));
    drop(first);
    fast.join_completed_since(ready);
    assert!(fast.snapshot().unwrap().durations.user_wait > Duration::ZERO);
    drop(fast);
    slow.join_completed_since(Instant::now());
    assert_eq!(slow.snapshot().unwrap().durations.user_wait, Duration::ZERO);
    drop(slow);
    assert_eq!(root.snapshot().unwrap().durations.user_wait, Duration::ZERO);
}

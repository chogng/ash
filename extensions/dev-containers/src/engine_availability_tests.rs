use super::*;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

#[test]
fn cancelling_a_window_retires_only_the_last_shared_observation() {
    let monitor = Arc::new(EngineMonitor::default());
    let first_closed = AtomicBool::new(false);
    let second_closed = AtomicBool::new(false);
    let first_cancelled = || first_closed.load(Ordering::Relaxed);
    let second_cancelled = || second_closed.load(Ordering::Relaxed);
    let first = monitor.subscribe(&first_cancelled).unwrap();
    let second = monitor.subscribe(&second_cancelled).unwrap();
    monitor.publish(true);
    assert!(first.wait(None).unwrap());
    assert!(second.wait(None).unwrap());

    first_closed.store(true, Ordering::Relaxed);
    drop(first);
    assert!(!monitor.should_stop());
    monitor.publish(false);
    assert!(!second.wait(Some(true)).unwrap());

    second_closed.store(true, Ordering::Relaxed);
    drop(second);
    assert!(monitor.should_stop());
    monitor.close();
    assert!(monitor.subscribe(&|| false).is_none());
    assert_eq!(monitor.state.lock().unwrap().available, None);
}

#[test]
fn a_normal_reply_hands_off_the_cached_snapshot_to_its_next_observation() {
    let monitor = Arc::new(EngineMonitor::default());
    let first = monitor.subscribe(&|| false).unwrap();
    monitor.publish(true);
    assert!(first.wait(None).unwrap());
    drop(first);

    assert!(!monitor.should_stop());
    let renewed = monitor.subscribe(&|| false).unwrap();
    assert!(renewed.wait(None).unwrap());
    assert!(monitor.state.lock().unwrap().idle_until.is_none());
}

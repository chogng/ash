use super::Store;

#[test]
fn grouped_typing_and_replay_share_storage() {
    let mut s = Store::new();
    assert!(s.reset(2, &[2]));
    assert!(s.commit(&[1, 1, 1], &[]));
    s.history_push(false, 1, 0.0, -1.0, false, true);
    assert!(s.commit(&[2, 2, 1], &[]));
    s.history_push(false, 2, 0.0, -1.0, true, true);
    assert_eq!(s.history_len(false), 1);
    assert!(s.transact(&[1, 3, 0, 2, 4, 0], &[], 1).is_empty());
    assert_eq!(s.length(), 4);
    assert_eq!(s.history_entry(false, 0), Some(2));
    assert_eq!(s.transact(&[1, 3, 0], &[], 1)[0], 2);
    assert_eq!(s.history_pop(false), Some(2));
    s.history_push(true, 3, 2.0, -1.0, false, true);
    assert_eq!(s.transact(&[1, 1, 2], &[], 2)[0], 4);
    assert_eq!(s.spans(0, 4), [0, 1, 2, 2, 1, 1]);
    assert_eq!(s.retained, 4);
    assert_eq!(s.starts(0, 10), [0, 4]);
}

#[test]
fn reset_and_untracked_edits_invalidate_cached_roots_only() {
    let mut s = Store::new();
    assert!(s.reset(100, &[]));
    assert!(s.commit(&[2, 3, 1], &[]));
    s.history_push(false, 1, 1.0, -1.0, false, true);
    assert!(s.commit(&[99, 100, 1], &[]));
    assert!(!s.restore_root(false, 100));
    assert!(s.reset(100, &[]));
    assert!(!s.restore_root(false, 100));
    assert_eq!(s.history_len(false), 1);
    assert_eq!(s.transact(&[2, 3, 1], &[], 1)[2], 101);
}

#[test]
fn budgets_protect_only_the_active_group() {
    let mut s = Store::new();
    s.history_push(false, 1, 4.0, -1.0, false, false);
    s.history_push(false, 2, 8.0, 4.0, false, false);
    s.history_trim(1.0, 3.0, 4.0);
    assert_eq!(s.history_entry(false, 0), Some(2));
    assert_eq!(s.history_units(), 8.0);
    s.history_trim(1.0, 3.0, -1.0);
    assert_eq!(s.history_units(), 0.0);
    s.history_push(true, 3, 2.0, -1.0, false, false);
    s.history_clear(true);
    assert_eq!(s.history_len(true), 0);
    assert_eq!(s.history_units(), 0.0);
}

#[test]
fn scalar_replacement_replays_and_falls_back_after_reset() {
    let mut s = Store::new();
    assert!(s.reset(6, &[3]));
    assert_eq!(s.replace_one(2, 1, 1, 0, 0), 0);
    assert_eq!(s.replace_one(1, 7, 1, 0, 0), 0);
    assert_eq!(s.replace_one(1, 4, 1, 2, 0), 0);
    assert_eq!(s.replace_one(1, 4, 1, 0, 3), 0);
    assert_eq!(s.retained, 6);
    assert!(s.replace_one(1, 4, 2, 1, 0) > 0);
    assert_eq!(s.starts(0, 2), [0, 2]);
    s.history_push(false, 1, 3.0, -1.0, false, true);
    assert!(s.replace_one(1, 3, 3, 2, 1) < 0);
    assert_eq!(s.retained, 8);
    assert_eq!(s.starts(0, 2), [0, 3]);
    s.history_pop(false);
    s.history_push(true, 2, 2.0, -1.0, false, true);
    assert!(s.reset(6, &[3]));
    assert!(s.replace_one(1, 4, 2, 1, 2) > 0);
    assert_eq!(s.retained, 8);
    assert_eq!(s.starts(0, 2), [0, 2]);
}

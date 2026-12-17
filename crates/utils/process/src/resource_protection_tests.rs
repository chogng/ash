use super::*;

const GB: u64 = 1 << 30;

fn registration(pid: u32, session: Option<SessionProtection>) -> Arc<Registration> {
    Arc::new(Registration {
        session,
        leader: Pid::from_u32(pid),
        storage: vec![],
        pending: OnceLock::new(),
        stopped: Arc::default(),
    })
}

#[test]
fn requires_pressure_and_two_extreme_samples_of_one_process() {
    assert!(!under_pressure(0, 0));
    assert!(!under_pressure(1000, 50));
    assert!(under_pressure(1000, 49));
    let watch = registration(1, None);
    let mut guard = PressureGuard::default();
    let sample = |id, start, gb| [(&watch, Pid::from_u32(id), start, gb * GB)];
    for (id, start, gb) in [(2, 1, 31), (2, 1, 31), (2, 1, 32), (3, 1, 32), (3, 2, 32)] {
        guard.observe(8 * GB, sample(id, start, gb), false);
    }
    guard.history.get_mut(&Pid::from_u32(3)).unwrap().2 -= Duration::from_secs(61);
    guard.observe(8 * GB, sample(3, 2, 32), false);
    assert!(watch.stopped.get().is_none());
    guard.observe(8 * GB, sample(3, 2, 32), false);
    assert_eq!(watch.stopped.get().unwrap(), STOPPED);
}

#[test]
fn only_the_largest_process_stops_and_new_owners_do_not_inherit_strikes() {
    let first = registration(1, None);
    let second = registration(2, None);
    let replacement = registration(2, None);
    let mut guard = PressureGuard::default();
    let a = (&first, first.leader, 1, 65 * GB);
    let b = (&replacement, second.leader, 2, 70 * GB);
    guard.observe(32 * GB, [a, (&second, second.leader, 2, 70 * GB)], false);
    guard.observe(32 * GB, [a, b], false);
    assert_eq!(first.stopped.get().unwrap(), STOPPED);
    assert!(replacement.stopped.get().is_none());
    let other = registration(3, None);
    let c = (&other, other.leader, 3, 64 * GB);
    for _ in 0..2 {
        guard.observe(32 * GB, [c, b], true);
    }
    assert!(guard.warned);
    assert!(replacement.stopped.get().is_none());
    for _ in 0..2 {
        guard.observe(32 * GB, [c, b], false);
    }
    assert_eq!(replacement.stopped.get().unwrap(), STOPPED);
    assert!(other.stopped.get().is_none());
}

#[test]
fn scoped_stop_requires_owner_confirmation_and_respects_live_session_approval() {
    let (tx, rx) = std::sync::mpsc::channel();
    let session = SessionProtection::default();
    let command = session.for_command(move |used, total| tx.send((used, total)).unwrap());
    let first = registration(1, Some(command.clone()));
    let next = registration(2, Some(command));
    let other = registration(3, None);
    let mut guard = PressureGuard::default();
    for watch in [&first, &next] {
        for _ in 0..2 {
            guard.observe(16 * GB, [(watch, watch.leader, 1, 50 * GB)], false);
        }
        assert!(Watch(watch.clone()).failure().is_some());
    }
    assert!(rx.try_recv().is_err());
    let watch = Watch(first.clone());
    let failure = watch
        .stop_if_needed(|| Err(io::Error::other("close failed")))
        .unwrap_err();
    assert_eq!(failure.to_string(), "close failed");
    assert!(rx.try_recv().is_err());
    assert_eq!(
        watch.stop_if_needed(|| Ok(())).unwrap_err().to_string(),
        STOPPED
    );
    assert_eq!(rx.try_recv().unwrap(), (50 * GB, 16 * GB));
    session.allow_high_memory();
    assert!(Watch(next.clone()).failure().is_none());
    for _ in 0..2 {
        guard.observe(
            16 * GB,
            [
                (&next, next.leader, 2, 50 * GB),
                (&other, other.leader, 3, 33 * GB),
            ],
            false,
        );
    }
    assert_eq!(other.stopped.get().unwrap(), STOPPED);
    assert!(rx.try_recv().is_err());
}

#[test]
fn linux_accounting_includes_swap_but_not_shared_files_or_address_space() {
    assert_eq!(
        linux_private_bytes(
            "VmSize: 70000 kB\nRssFile: 3000 kB\nRssAnon:\t2000 kB\nVmSwap: 1500 kB\n"
        ),
        Some(3500 * 1024)
    );
    assert_eq!(linux_private_bytes("VmSize: 70000 kB"), None);
}

#[cfg(target_os = "macos")]
#[test]
fn native_footprint_identifies_the_current_process() {
    let mut system = System::new();
    let pid = Pid::from_u32(std::process::id());
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing(),
    );
    let (start, used) = footprint(pid, system.process(pid).unwrap()).unwrap();
    assert!(start > 0 && used > 0);
}

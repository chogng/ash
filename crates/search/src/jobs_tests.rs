use super::*;

fn job(completed: bool, remaining: Duration) -> Job {
    Job {
        owner: Owner::new(1),
        cancellation: CancellationSource::new(),
        state: Arc::new(Mutex::new(JobState {
            completed,
            ..JobState::default()
        })),
        expires_at: Instant::now() + remaining,
    }
}

#[test]
fn idle_expiry_drops_completed_results_without_a_read_and_preserves_running_jobs() {
    let store = JobStore::default();
    let finished = job(true, Duration::from_millis(30));
    let results = Arc::downgrade(&finished.state);
    let mut entries = store.entries.lock().unwrap();
    entries.items.insert("done".into(), finished);
    entries
        .items
        .insert("running".into(), job(false, Duration::ZERO));
    drop(entries);

    store.expire_completed();
    assert!(results.upgrade().is_none());
    let entries = store.entries.lock().unwrap();
    assert!(!entries.waiting);
    assert_eq!(entries.items.len(), 1);
    assert!(!entries.items["running"].cancellation.token().is_cancelled());
}

#[test]
fn cancelling_the_last_result_wakes_the_idle_supervisor() {
    let root = tempfile::tempdir().unwrap();
    let jobs = Jobs::new(
        Dir::open_local(root.path()).unwrap(),
        Arc::new(crate::Service::installed(crate::Backend::Ripgrep, None).unwrap()),
    );
    let store = &jobs.jobs;
    store
        .entries
        .lock()
        .unwrap()
        .items
        .insert("done".into(), job(true, Duration::from_secs(5)));
    thread::scope(|scope| {
        let waiter = scope.spawn(|| store.expire_completed());
        let deadline = Instant::now() + Duration::from_secs(2);
        while !store.entries.lock().unwrap().waiting {
            assert!(Instant::now() < deadline);
            thread::yield_now();
        }
        jobs.cancel(Owner::new(1), "done").unwrap();
        waiter.join().unwrap();
        assert!(Instant::now() < deadline);
    });
    assert!(!store.entries.lock().unwrap().waiting);
}

use super::CAPACITY;
use super::GitPreviews;
use super::IDLE;
use super::expire;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSource;
use ash_file_access::Permission;
use ash_file_access::Permissions;
use std::sync::Arc;
use std::time::Instant;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scopes_are_lazy_bounded_and_release_idle_data() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::InspectRepository]),
    )
    .authorize(Permission::InspectRepository)
    .unwrap();
    let previews = GitPreviews::default();
    assert!(previews.repositories.lock().unwrap().is_empty());
    let first = previews.acquire(test_host.handle(), &grant, dir.path());
    assert!(Arc::ptr_eq(
        &first,
        &previews.acquire(test_host.handle(), &grant, dir.path())
    ));
    let weak = Arc::downgrade(&first);
    drop(first);
    for i in 0..CAPACITY {
        previews.acquire(test_host.handle(), &grant, &dir.path().join(i.to_string()));
    }
    assert!(weak.upgrade().is_none());
    let last = Arc::downgrade(&previews.acquire(test_host.handle(), &grant, dir.path()));
    let mut entries = previews.repositories.lock().unwrap();
    assert_eq!(entries.len(), CAPACITY);
    assert!(expire(&mut entries, Instant::now()).is_some());
    assert_eq!(expire(&mut entries, Instant::now() + IDLE), None);
    assert!(last.upgrade().is_none());
}

#[test]
fn invalidation_coalesces_edits_and_escalates_metadata_overflow_and_event_loss() {
    use super::Invalidations;
    use super::MAX_PATHS;
    use ash_file_watcher::FileWatcherEvent;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let changes = |name: &str| FileWatcherEvent::PathsChanged {
        paths: vec![root.join(name)],
    };
    let mut pending = Invalidations::default();
    pending.record(root, changes(".git/tgrep-view-v2.json"));
    assert!(!pending.full && pending.paths.is_empty());
    for _ in 0..MAX_PATHS * 2 {
        pending.record(root, changes("dir/note"));
    }
    assert_eq!(pending.paths.len(), 1);
    for name in [
        ".git/index",
        ".git/HEAD",
        ".git/refs/heads/other",
        ".git/config",
        ".git/info/exclude",
    ] {
        pending.record(root, changes(name));
        assert!(pending.full && pending.paths.is_empty());
        pending = Invalidations::default();
    }
    for i in 0..=MAX_PATHS {
        pending.record(root, changes(&format!("file{i}")));
    }
    assert!(pending.full && pending.paths.is_empty());
    let mut pending = Invalidations::default();
    pending.record(
        root,
        FileWatcherEvent::RescanRequired {
            watched_paths: vec![root.to_owned()],
        },
    );
    pending.record(root, changes("dir/note"));
    assert!(pending.full && pending.paths.is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn preview_watch_observes_external_edits_and_stops_on_revocation() {
    let test_host = crate::host_runtime::HostRuntime::current().unwrap();
    use super::Observation;
    let dir = tempfile::tempdir().unwrap();
    let grant = Grant::for_environment(
        Dir::open_local(dir.path()).unwrap(),
        GrantSource::HostConfiguration,
        Permissions::new([Permission::InspectRepository, Permission::WatchFiles]),
    );
    let watch = grant.authorize(Permission::WatchFiles).unwrap();
    let observation = Observation::start(test_host.handle(), watch, None).unwrap();
    std::fs::write(dir.path().join("new.txt"), "new").unwrap();
    let deadline = Instant::now() + std::time::Duration::from_secs(5);
    loop {
        let pending = observation.take_changes();
        if pending.full || pending.paths.contains(std::path::Path::new("new.txt")) {
            break;
        }
        assert!(Instant::now() < deadline, "missed an external write");
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    grant.revoke();
    assert!(!observation.active());
    std::fs::write(dir.path().join("new.txt"), "revoked").unwrap();
    while !observation.task.is_finished() {
        assert!(Instant::now() < deadline, "revoked watch still running");
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

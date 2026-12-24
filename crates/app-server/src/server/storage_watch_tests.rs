use super::*;
use ash_async_utils::CancellationSource;
use std::fs;
use std::thread;

#[test]
fn ignores_only_own_estimate_and_atomic_replacements() {
    let state = Path::new("desktop/state");
    assert!(is_estimate_write(state, state));
    for suffix in ["-journal", "-shm", "-wal"] {
        assert!(is_estimate_write(
            Path::new(&format!("desktop/state{suffix}")),
            state
        ));
    }
    assert!(!is_estimate_write(
        Path::new("desktop/state-wal.bak"),
        state
    ));
    assert!(is_estimate_write(Path::new("desktop/state.123.tmp"), state));
    assert!(!is_estimate_write(Path::new("desktop/state.other"), state));
    assert!(!is_estimate_write(
        Path::new("external/state.123.tmp"),
        state
    ));
}

#[test]
fn watches_current_roots_and_releases_on_connection_close() {
    let runtime = crate::host_runtime::build().unwrap();
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().canonicalize().unwrap();
    let profile = root.join("profile");
    let desktop = root.join("desktop");
    let external = root.join("external");
    let moved = root.join("moved");
    for folder in [&profile, &desktop, &external, &moved] {
        fs::create_dir(folder).unwrap();
    }
    let connection = ConnectionState::default();
    connection.outbound_notifications.initialized();
    let cancel = CancellationSource::new();
    let register = |copies: &Path| {
        runtime.block_on(subscribe(
            runtime.handle(),
            &connection,
            &profile,
            &profile.join("worktrees"),
            &StorageOverviewParams {
                desktop_root: Some(desktop.display().to_string()),
                project_files_root: Some(copies.display().to_string()),
                ..Default::default()
            },
            &desktop.join("state"),
            &cancel.token(),
        ))
    };
    assert!(register(&external));
    let check = |folder: &Path| {
        connection.outbound_notifications.drain();
        fs::write(folder.join("changed"), "updated").unwrap();
        let start = std::time::Instant::now();
        loop {
            if connection
                .outbound_notifications
                .drain()
                .iter()
                .any(|n| n["method"] == "storage/changed")
            {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(6),
                "no change for {folder:?}"
            );
            thread::park_timeout(Duration::from_millis(10));
        }
    };
    check(&desktop);
    check(&profile);
    check(&external);
    assert!(register(&moved));
    check(&moved);
    assert!(
        !connection_state(&connection)
            .watches
            .storage
            .as_ref()
            .unwrap()
            .roots
            .contains(&external)
    );
    runtime.block_on(connection.mark_closed().unwrap().shutdown());
    assert!(connection_state(&connection).watches.storage.is_none());
    assert!(!register(&external));
}

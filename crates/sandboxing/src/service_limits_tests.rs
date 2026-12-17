use super::*;

#[test]
fn storage_is_shared_between_private_roots_and_never_follows_symlinks() {
    let base = tempfile::tempdir().unwrap();
    let data = base.path().join("data");
    let scratch = base.path().join("tmp");
    fs::create_dir(&data).unwrap();
    fs::create_dir(&scratch).unwrap();
    fs::write(data.join("file"), [0; 6]).unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(base.path(), data.join("outside")).unwrap();
    let monitor = ServiceMonitor::new(
        ServiceLimits {
            storage_bytes: 10,
            ..Default::default()
        },
        [data, scratch.clone()],
    )
    .unwrap();
    fs::write(scratch.join("scratch"), [0; 5]).unwrap();
    assert!(monitor.check_storage().is_err());
}

#[cfg(unix)]
#[test]
fn exceeding_the_memory_budget_closes_the_owned_process() {
    let mut command = std::process::Command::new("/bin/sleep");
    command.arg("30");
    let child = crate::ProcessHandle::spawn_command(command).unwrap();
    let mut monitor = ServiceMonitor::new(
        ServiceLimits {
            memory_bytes: 1,
            ..Default::default()
        },
        [],
    )
    .unwrap();
    monitor.last_sample -= Duration::from_secs(2);
    let mut child = child.with_monitor(monitor).unwrap();
    let error = child.try_wait().unwrap_err();
    assert!(
        error.to_string().contains("exceeded service limits"),
        "{error}"
    );
    assert!(child.try_wait().unwrap().is_some());
}

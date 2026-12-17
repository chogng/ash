use super::*;
use std::time::Duration;
use std::time::Instant;

#[test]
fn dropping_an_execution_terminates_its_descendants() {
    let temp = tempfile::tempdir().unwrap();
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "(sleep 0.3; touch escaped) & touch ready; wait"]);
    command.current_dir(temp.path());
    let process = ProcessHandle::spawn_command(command).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !temp.path().join("ready").exists() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
    drop(process);
    std::thread::sleep(Duration::from_millis(400));
    assert!(!temp.path().join("escaped").exists());
}

#[test]
fn session_child() {
    let Some(directory) = std::env::var_os("ASH_TEST_SESSION_CHILD") else {
        return;
    };
    use std::os::unix::process::CommandExt;
    let directory = std::path::PathBuf::from(directory);
    Command::new("/bin/sh")
        .args(["-c", "touch ready; sleep 0.6; touch escaped"])
        .current_dir(directory)
        .process_group(0)
        .status()
        .unwrap();
}

#[test]
fn dropping_a_session_terminates_children_in_their_own_process_groups() {
    let temp = tempfile::tempdir().unwrap();
    let mut command = Command::new("/bin/sh");
    command.args([
        "-c",
        "\"$ASH_TEST_EXE\" --exact process::tests::session_child --nocapture & wait",
    ]);
    command.env("ASH_TEST_EXE", std::env::current_exe().unwrap());
    command.env("ASH_TEST_SESSION_CHILD", temp.path());
    let process = ProcessHandle::spawn_command(command).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !temp.path().join("ready").exists() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
    drop(process);
    std::thread::sleep(Duration::from_millis(800));
    assert!(!temp.path().join("escaped").exists());
}

#[test]
fn isolated_services_do_not_require_quotas() {
    let command = crate::SandboxPolicy::new(
        crate::FileSystemAccess::ReadOnly,
        crate::NetworkAccess::Denied,
    );
    assert!(!command.is_isolated_service());
    let service = command.with_isolated_service(None);
    assert!(service.is_isolated_service());
    assert_eq!(service.service_limits(), None);
    let limits = crate::ServiceLimits {
        cpu_percent: 70,
        memory_bytes: 123456,
    };
    assert_eq!(
        command.with_isolated_service(Some(limits)).service_limits(),
        Some(limits)
    );
}

#[cfg(unix)]
#[test]
fn only_the_retained_handle_stops_the_tree_and_reports_incomplete_work() {
    let mut command = std::process::Command::new("/bin/sleep");
    command.arg("30");
    let mut child = crate::ProcessHandle::spawn_command(command)
        .unwrap()
        .with_resource_protection([], None)
        .unwrap();
    child
        .protection_failure()
        .unwrap()
        .set("Do not retry".into())
        .unwrap();
    let error = child.try_wait().unwrap_err();
    assert!(error.to_string().contains("Do not retry"));
    assert!(child.try_wait().unwrap().is_some());
}

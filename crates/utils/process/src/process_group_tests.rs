use super::*;
use std::os::unix::process::ExitStatusExt;
use std::process::Stdio;
use std::time::Duration;
use std::time::Instant;

#[test]
fn rejects_special_or_unrepresentable_targets() {
    for id in [0, 1, u32::MAX] {
        assert_eq!(
            owned_id(id).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
        assert_eq!(
            signal_process_group_id(id as pid_t, 0).unwrap_err().kind(),
            io::ErrorKind::InvalidInput
        );
    }
}

#[test]
fn observing_exit_twice_keeps_the_child_waitable() -> io::Result<()> {
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", "read line; exit 37"])
        .stdin(Stdio::piped());
    configure_command_session(&mut command);
    let mut child = command.spawn()?;
    let id = child.id();
    assert!(!child_has_exited(id)?);
    drop(child.stdin.take());
    let until = Instant::now() + Duration::from_secs(3);
    while !child_has_exited(id)? {
        assert!(Instant::now() < until, "the exit status was never observed");
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(child_has_exited(id)?);
    kill_process_session(id)?;
    assert_eq!(child.wait()?.code(), Some(37));
    Ok(())
}

#[test]
fn group_delivery_reaches_the_new_session_only() -> io::Result<()> {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "read line"]).stdin(Stdio::piped());
    configure_command_session(&mut command);
    let mut child = command.spawn()?;
    let id = child.id();
    assert_eq!(unsafe { libc::getsid(id as pid_t) }, id as pid_t);
    assert!(signal_process_group_id(id as pid_t, 0)?);
    kill_process_group(id)?;
    wait_for_child_exit(id)?;
    assert!(child_has_exited(id)?);
    assert_eq!(child.wait()?.signal(), Some(libc::SIGKILL));
    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
fn darwin_snapshot_filters_sessions_and_ignores_unreaped_zombies() -> io::Result<()> {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "read line"]).stdin(Stdio::piped());
    configure_command_session(&mut command);
    let mut child = command.spawn()?;
    let id = child.id() as pid_t;
    let in_session = |pid| unsafe { libc::getsid(pid) == id };
    let live = matching_pids(&in_session);
    drop(child.stdin.take());
    wait_for_child_exit(child.id())?;
    let exited = matching_pids(&in_session);
    child.wait()?;
    assert_eq!(live, Some(vec![id]));
    assert_eq!(exited, Some(vec![]));
    Ok(())
}

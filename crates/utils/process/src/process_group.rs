//! The owner retains either an unreaped leader or a live guard until cleanup.
//! That pins the session number while foreground or background jobs change.

use libc::pid_t;
use std::io;
use std::os::unix::process::CommandExt;
use std::process::Command;
use sysinfo::ProcessRefreshKind;
use sysinfo::ProcessStatus;
use sysinfo::ProcessesToUpdate;
use sysinfo::System;

#[cfg(test)]
#[path = "process_group_tests.rs"]
mod tests;

pub fn configure_command_session(command: &mut Command) {
    // SAFETY: setsid is async-signal-safe and changes only the forked child.
    unsafe {
        command.pre_exec(|| match libc::setsid() {
            -1 => Err(io::Error::last_os_error()),
            _ => Ok(()),
        });
    }
}

fn owned_id(id: u32) -> io::Result<pid_t> {
    match pid_t::try_from(id) {
        Ok(value) if value > 1 => Ok(value),
        _ => Err(io::ErrorKind::InvalidInput.into()),
    }
}

/// Observes exit without consuming the status or releasing the child's PID.
/// The owner must serialize this operation with its final wait.
pub fn child_has_exited(pid: u32) -> io::Result<bool> {
    observe_exit(pid, Observation::Poll)
}

/// Blocks until the child exits while reserving its PID for tree cleanup.
/// As with child_has_exited, the caller must subsequently reap the child.
pub fn wait_for_child_exit(pid: u32) -> io::Result<()> {
    observe_exit(pid, Observation::Wait).map(drop)
}

enum Observation {
    Poll,
    Wait,
}

fn observe_exit(pid: u32, mode: Observation) -> io::Result<bool> {
    let target = owned_id(pid)?;
    // A successful nonblocking wait can leave the output untouched.
    // SAFETY: an all-zero siginfo_t is valid as the output buffer for waitid.
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let flags = libc::WNOWAIT
        | libc::WEXITED
        | match mode {
            Observation::Poll => libc::WNOHANG,
            Observation::Wait => 0,
        };
    loop {
        // SAFETY: P_PID selects the named child and info is uniquely borrowed.
        if unsafe { libc::waitid(libc::P_PID, target as libc::id_t, &mut info, flags) } == 0 {
            // SAFETY: WEXITED selects the child-status layout.
            return Ok(unsafe { info.si_pid() } == target);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

pub fn interrupt_process_group(id: u32) -> io::Result<()> {
    signal_process_group_id(owned_id(id)?, libc::SIGINT).map(drop)
}

pub fn kill_process_group(id: u32) -> io::Result<()> {
    signal_process_group_id(owned_id(id)?, libc::SIGKILL).map(drop)
}

/// True means the kernel accepted the signal. A vanished group is a normal race
/// between observing the child and sending a terminal signal.
pub fn signal_process_group_id(pgid: pid_t, signal: libc::c_int) -> io::Result<bool> {
    if pgid <= 1 {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // SAFETY: pgid is positive and cannot denote the caller's group via zero.
    if unsafe { libc::killpg(pgid, signal) } == 0 {
        return Ok(true);
    }
    let failure = io::Error::last_os_error();
    if failure.raw_os_error() == Some(libc::ESRCH) {
        return Ok(false);
    }
    // Darwin can deny signalling a group whose last member is already a zombie.
    #[cfg(target_os = "macos")]
    if failure.kind() == io::ErrorKind::PermissionDenied
        && live_processes(&mut System::new(), |pid| unsafe {
            libc::getpgid(pid) == pgid
        })
        .is_empty()
    {
        return Ok(false);
    }
    Err(failure)
}

// A full system refresh reads metadata for every process. On Darwin, filter
// by session/group first and fetch status only for the few matching PIDs.
#[cfg(target_os = "macos")]
fn matching_pids(matches: &impl Fn(pid_t) -> bool) -> Option<Vec<pid_t>> {
    // SAFETY: a null buffer asks libproc for the current PID count.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    if count <= 0 {
        return None;
    }
    let mut pids = vec![0 as pid_t; count as usize + 64];
    let bytes = i32::try_from(std::mem::size_of_val(pids.as_slice())).ok()?;
    // SAFETY: pids owns a writable buffer of the supplied byte length.
    let written = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
    if written <= 0 || written as usize >= pids.len() {
        // Fall back to the portable snapshot if the list may have been truncated.
        return None;
    }
    pids.truncate(written as usize);
    pids.retain(|&pid| {
        if pid <= 1 || !matches(pid) {
            return false;
        }
        let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
        // SAFETY: the flavor matches the output buffer. Only inspect a complete result.
        let read = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        read != size || unsafe { info.assume_init() }.pbi_status != libc::SZOMB
    });
    Some(pids)
}

fn live_processes(system: &mut System, matches: impl Fn(pid_t) -> bool) -> Vec<pid_t> {
    #[cfg(target_os = "macos")]
    if let Some(pids) = matching_pids(&matches) {
        return pids;
    }
    // In particular, do not enumerate Linux thread IDs. A guard running on a
    // secondary thread must be able to exclude itself by process ID.
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().without_tasks(),
    );
    system
        .processes()
        .values()
        .filter_map(|process| {
            if process.status() == ProcessStatus::Zombie {
                return None;
            }
            owned_id(process.pid().as_u32()).ok()
        })
        .filter(|&pid| matches(pid))
        .collect()
}

/// Called from the owner or its private in-session guard. Always exclude this
/// process so the guard can finish its sweep even if the leader is already gone.
pub(super) fn kill_session_members(session: pid_t) -> io::Result<()> {
    let mut system = System::new();
    let mut failure = None;
    // A process can fork between enumeration and delivery. Repeat with a fresh
    // snapshot while there are still matching live processes.
    let member =
        |pid: pid_t| pid as u32 != std::process::id() && unsafe { libc::getsid(pid) } == session;
    for _ in 0..3 {
        let mut found = false;
        for pid in live_processes(&mut system, member) {
            // Recheck after enumeration in case the process exited or changed session.
            if !member(pid) {
                continue;
            }
            found = true;
            if unsafe { libc::kill(pid, libc::SIGKILL) } != 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(libc::ESRCH) {
                    failure.get_or_insert(error);
                }
            }
        }
        if !found {
            break;
        }
    }
    failure.map_or(Ok(()), Err)
}

pub fn kill_process_session(session_id: u32) -> io::Result<()> {
    let session = owned_id(session_id)?;
    // SAFETY: zero queries the calling process, which cannot own its own session as a child.
    if unsafe { libc::getsid(0) } == session {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let foreground = kill_process_group(session_id);
    let other_jobs = kill_session_members(session);
    foreground.and(other_jobs)
}

//! Command construction for background processes that must not open a Windows console window.
//! Callers own environment, stdio, and process lifetime. Interactive, detached, PTY,
//! and sandbox launches select their console policy in their owning modules.

use std::ffi::OsStr;
use std::process::Command;

/// Construct a background command, suppressing console window creation on Windows.
///
/// Convert with `tokio::process::Command::from` for asynchronous execution.
/// Subsequent Windows `creation_flags` calls replace the flags and must retain
/// `CREATE_NO_WINDOW` when the process should remain windowless.
pub fn background_command(program: impl AsRef<OsStr>) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        let mut command = Command::new(program);
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        command
    }
    #[cfg(not(windows))]
    Command::new(program)
}

/// Isolates a Unix helper's descriptors, retaining only its configured standard streams.
#[cfg(all(feature = "process-tree", unix))]
pub fn configure_command_descriptor_isolation(command: &mut Command) {
    use std::os::unix::process::CommandExt;

    // SAFETY: cleanup uses the child's private descriptor table and preserves the
    // CLOEXEC spawn-error channel until exec. No parent descriptors are modified.
    unsafe {
        command.pre_exec(|| descriptors::close_inherited_fds_except(&[]));
    }
}

#[cfg(feature = "process-tree")]
mod owned_child;
#[cfg(feature = "process-tree")]
pub mod resource_protection;
#[cfg(feature = "process-tree")]
pub use owned_child::OwnedChild;

#[cfg(test)]
mod background_command_tests;

#[cfg(all(feature = "process-tree", unix))]
mod descriptors;
#[cfg(all(feature = "process-tree", windows))]
mod job;
#[cfg(all(feature = "process-tree", target_os = "linux"))]
mod linux_fds;
#[cfg(all(feature = "process-tree", unix))]
pub mod process_group;
#[cfg(all(feature = "process-tree", unix))]
pub mod process_guard;
#[cfg(all(feature = "process-tree", windows))]
pub use job::JobObject;
#[cfg(all(
    test,
    feature = "process-tree",
    any(target_os = "linux", target_os = "macos")
))]
mod descriptor_tests;

#[cfg(all(feature = "windows-security", windows))]
extern crate windows_sys_061 as windows_sys;
#[cfg(all(feature = "windows-security", windows))]
pub mod windows_security;

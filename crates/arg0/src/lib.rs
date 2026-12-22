//! Shared internal process roles for executables that embed Ash helper capabilities.

use std::ffi::OsString;

mod mcp_child;
pub use mcp_child::registered_host;

/// The parent holds its product lease while this sandboxed child runs. Enter before
/// the regular launcher tries to open the installation lock for writing.
pub fn dispatch_hook() -> Option<Result<(), String>> {
    #[cfg(windows)]
    if std::env::args_os()
        .skip(1)
        .eq([OsString::from(ash_windows_desktop::ROLE)])
    {
        return Some(ash_windows_desktop::run().map_err(|error| error.to_string()));
    }
    if let Some(result) = mcp_child::dispatch() {
        return Some(result);
    }
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new(ash_hook_actions::ARGUMENT)) {
        return None;
    }
    Some(ash_hook_actions::run(args).map_err(|error| error.to_string()))
}

/// Dispatches an internal process role before normal product argument parsing.
/// `None` leaves ordinary arguments to the product; a recognized role returns its final result.
/// Arguments exclude the executable name. Malformed helper invocations fail before execution.
pub fn dispatch(arguments: impl IntoIterator<Item = OsString>) -> Option<Result<(), String>> {
    let mut arguments = arguments.into_iter();
    let role = arguments.next();
    #[cfg(windows)]
    if role.as_deref()
        == Some(std::ffi::OsStr::new(
            mxc_sdk::v1::PSEC_PTY_EXECUTOR_ARGUMENT,
        ))
    {
        return Some(
            mxc_sdk::v1::run_psec_pty_executor(role.into_iter().chain(arguments))
                .map_err(|error| error.to_string()),
        );
    }
    #[cfg(unix)]
    {
        if role.as_deref()
            == Some(std::ffi::OsStr::new(
                ash_utils_process::process_guard::PROCESS_GUARD_ARGUMENT,
            ))
        {
            if arguments.next().is_some() {
                return Some(Err("Process session guard accepts no arguments".into()));
            }
            return Some(
                ash_utils_process::process_guard::run_process_guard()
                    .map_err(|error| error.to_string()),
            );
        }
        if let Err(error) = ash_utils_process::process_guard::enable_process_guard() {
            return Some(Err(error.to_string()));
        }
    }
    #[cfg(target_os = "macos")]
    if role.as_deref()
        == Some(std::ffi::OsStr::new(
            ash_file_watcher::NATIVE_WATCHER_ARGUMENT,
        ))
    {
        if arguments.next().is_some() {
            return Some(Err("Native file watcher helper accepts no arguments".into()));
        }
        return Some(ash_file_watcher::run_native_watcher());
    }
    #[cfg(target_os = "macos")]
    if role.as_deref()
        == Some(std::ffi::OsStr::new(
            ash_file_watcher::POLLING_WATCHER_ARGUMENT,
        ))
    {
        if arguments.next().is_some() {
            return Some(Err(
                "Polling file watcher helper accepts no arguments".into()
            ));
        }
        return Some(ash_file_watcher::run_polling_watcher());
    }
    if role.as_deref()
        == Some(std::ffi::OsStr::new(
            ash_file_system::ELEVATED_FILE_WRITE_ARGUMENT,
        ))
    {
        return Some(
            ash_file_system::run_elevated_file_helper(arguments).map_err(|error| error.to_string()),
        );
    }
    None
}

#[cfg(test)]
#[path = "dispatch_tests.rs"]
mod tests;

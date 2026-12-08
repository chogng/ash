use std::ffi::OsString;
use std::io;
use std::path::PathBuf;
use std::process::Command;

use crate::CliError;

const DAEMON_PATH_ENV: &str = "ASH_APP_SERVER_DAEMON_PATH";

/// Source-tree debuggers can select the connector from a prepared runtime package.
pub(super) fn daemon_executable() -> io::Result<PathBuf> {
    resolve_daemon_executable(std::env::var_os(DAEMON_PATH_ENV), std::env::current_exe)
}

fn resolve_daemon_executable(
    explicit: Option<OsString>,
    current_exe: impl FnOnce() -> io::Result<PathBuf>,
) -> io::Result<PathBuf> {
    if let Some(path) = explicit {
        let path = PathBuf::from(path);
        if !path.is_absolute() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("{DAEMON_PATH_ENV} must be an absolute path"),
            ));
        }
        return Ok(path);
    }
    // Installed clients use the adjacent connector, never re-enter the CLI parser.
    Ok(current_exe()?.with_file_name(format!(
        "ash-app-server-daemon{}",
        std::env::consts::EXE_SUFFIX
    )))
}

#[cfg(test)]
#[path = "app_server_tests.rs"]
mod tests;

pub(super) fn backend_executable() -> Result<PathBuf, CliError> {
    if let Some(path) = std::env::var_os("ASH_APP_SERVER_PATH") {
        let path = PathBuf::from(path);
        if !path.is_absolute() {
            return Err(CliError::failure(
                "ASH_APP_SERVER_PATH must be an absolute path",
            ));
        }
        return Ok(path);
    }
    Ok(std::env::current_exe()
        .map_err(CliError::failure)?
        .with_file_name(format!("ash-app-server{}", std::env::consts::EXE_SUFFIX)))
}

pub(super) fn run(mut arguments: Vec<String>) -> Result<i32, CliError> {
    let executable = match arguments.first().map(String::as_str) {
        Some("connect") => daemon_executable().map_err(CliError::failure)?,
        Some("daemon") => {
            arguments.remove(0);
            daemon_executable().map_err(CliError::failure)?
        }
        _ => backend_executable()?,
    };
    let mut command = Command::new(executable);
    command.args(arguments);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Replace this adapter so signals, PID and exit status belong to the selected runtime.
        Err(CliError::failure(command.exec()))
    }
    #[cfg(windows)]
    {
        let status = command.status().map_err(CliError::failure)?;
        status
            .code()
            .ok_or_else(|| CliError::failure(format!("App Server terminated: {status}")))
    }
}

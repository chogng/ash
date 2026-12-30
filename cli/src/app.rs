//! Launches the installed desktop host without starting terminal or backend services.

use crate::CliError;
use crate::InterruptSignal;
use crate::nls;
use crate::nls::Message;
use clap::Args;
use std::path::Path;
use std::path::PathBuf;
use std::process::Command;
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::time::Duration;

#[derive(Args)]
pub(crate) struct Options {
    #[arg(value_name = "PATH", default_value = ".", help = nls::text(Message::Workspace))]
    pub(crate) paths: Vec<PathBuf>,
    #[arg(short = 'n', long, conflicts_with = "reuse_window", help = nls::text(Message::AppNewWindow))]
    new_window: bool,
    #[arg(short = 'r', long, help = nls::text(Message::AppReuseWindow))]
    reuse_window: bool,
    #[arg(short = 'g', long, conflicts_with = "diff", help = nls::text(Message::AppGoto))]
    goto: bool,
    #[arg(short = 'd', long, help = nls::text(Message::AppDiff))]
    diff: bool,
    #[arg(short = 'w', long, help = nls::text(Message::AppWait))]
    wait: bool,
    #[arg(long, value_name = "PATH", help = nls::text(Message::AppPath))]
    pub(crate) app_path: Option<PathBuf>,
}

pub(crate) fn run(options: Options) -> Result<(), CliError> {
    let targets = options.resolve_targets()?;
    let app = match &options.app_path {
        Some(path) => resolve_existing_path(path).map_err(|error| {
            CliError::failure(nls::format(
                Message::InvalidApp,
                format!("{}: {error}", path.display()),
            ))
        })?,
        None => installed_application()
            .ok_or_else(|| CliError::failure(nls::text(Message::AppMissing)))?,
    };
    let mut command = launch_command(&app, &options)?;
    let wait = if options.wait {
        // Close the handle before handing the marker to Electron. Windows must allow
        // the window owner to unlink it while the CLI is still running.
        let interrupt = InterruptSignal::register()?;
        let marker = tempfile::Builder::new()
            .prefix("ash-wait-")
            .tempfile()
            .map_err(launch_error)?
            .into_temp_path();
        Some((marker, interrupt))
    } else {
        None
    };
    options.forward(
        &mut command,
        &targets,
        wait.as_ref().map(|(path, _)| path.as_ref()),
    );
    command.env_remove("ELECTRON_RUN_AS_NODE");
    command.stdin(Stdio::null());
    command.stdout(Stdio::null());
    command.stderr(Stdio::null());

    #[cfg(target_os = "macos")]
    if !options.wait && app.extension().is_some_and(|extension| extension == "app") {
        // LaunchServices reports launch failure before returning; -n forwards arguments even
        // when Ash is already open, and Ash's existing instance handler selects the window.
        let status = command.status().map_err(launch_error)?;
        return if status.success() {
            Ok(())
        } else {
            Err(launch_error(status))
        };
    }

    // The GUI owns its lifetime after this short-lived CLI exits. Isolate it from terminal
    // interrupts and inherited pipes so callers can capture CLI output without waiting for it.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x00000008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
    }
    let mut child = command.spawn().map_err(launch_error)?;
    if let Some((marker, interrupt)) = wait {
        // A cold start can outlive the editor. The marker follows the requested
        // tabs or window through both initial startup and single-instance handoff.
        while marker.try_exists().map_err(launch_error)? {
            if interrupt.cancellation().load(Ordering::Relaxed) {
                return Err(CliError {
                    message: "Interrupted".into(),
                    exit_code: 130,
                });
            }
            if let Some(status) = child.try_wait().map_err(launch_error)? {
                if !status.success() || marker.try_exists().map_err(launch_error)? {
                    return Err(launch_error(format!(
                        "Desktop exited before completing the request ({status})"
                    )));
                }
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    Ok(())
}

impl Options {
    fn resolve_targets(&self) -> Result<Vec<PathBuf>, CliError> {
        if self.diff && self.paths.len() != 2 {
            return Err(CliError::usage("--diff requires exactly two files"));
        }
        self.paths
            .iter()
            .map(|target| {
                let (path, suffix) = if self.goto {
                    split_location(target)?
                } else {
                    (target.as_path(), "")
                };
                let resolved = resolve_existing_path(path).map_err(|error| {
                    CliError::failure(nls::format(
                        Message::InvalidWorkspace,
                        format!("{}: {error}", path.display()),
                    ))
                })?;
                if (self.diff || self.goto) && !resolved.is_file() {
                    return Err(CliError::usage(format!(
                        "Expected a file: {}",
                        path.display()
                    )));
                }
                let mut argument = resolved.into_os_string();
                argument.push(suffix);
                Ok(PathBuf::from(argument))
            })
            .collect()
    }

    fn forward(&self, command: &mut Command, targets: &[PathBuf], marker: Option<&Path>) {
        if self.new_window {
            command.arg("--new-window");
        }
        if self.reuse_window {
            command.arg("--reuse-window");
        }
        if self.goto {
            command.arg("--goto");
        }
        if self.diff {
            command.arg("--diff");
        }
        if let Some(marker) = marker {
            command.args(["--wait", "--waitMarkerFilePath"]).arg(marker);
        }
        command.arg("--").args(targets);
    }
}

// Strip only the numeric suffix before resolving the path, preserving drive letters.
fn split_location(target: &Path) -> Result<(&Path, &str), CliError> {
    let invalid = || CliError::usage("--goto requires FILE:LINE[:COLUMN] with positive positions");
    let value = target.to_str().ok_or_else(invalid)?;
    let (prefix, last) = value.rsplit_once(':').ok_or_else(invalid)?;
    let valid = |part: &str| {
        part.bytes().all(|b| b.is_ascii_digit()) && part.parse::<u32>().is_ok_and(|n| n > 0)
    };
    if !valid(last) {
        return Err(invalid());
    }
    let path = match prefix.rsplit_once(':') {
        Some((path, line)) if line.bytes().all(|b| b.is_ascii_digit()) => {
            if !valid(line) {
                return Err(invalid());
            }
            path
        }
        _ => prefix,
    };
    if path.is_empty() {
        return Err(invalid());
    }
    Ok((Path::new(path), &value[path.len()..]))
}

fn resolve_existing_path(path: &Path) -> std::io::Result<PathBuf> {
    #[cfg(windows)]
    {
        // canonicalize adds a verbatim \\?\ prefix. Keep ordinary Windows paths at the
        // Electron argument boundary while still rejecting missing targets before launch.
        std::fs::metadata(path)?;
        std::path::absolute(path)
    }
    #[cfg(not(windows))]
    {
        path.canonicalize()
    }
}

fn launch_error(error: impl std::fmt::Display) -> CliError {
    CliError::failure(nls::format(Message::LaunchFailed, error.to_string()))
}

fn installed_application() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let mut candidates = std::iter::once(PathBuf::from("/Applications/Ash.app")).chain(
        std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications/Ash.app")),
    );
    #[cfg(target_os = "windows")]
    let mut candidates = std::env::var_os("LOCALAPPDATA")
        .map(|root| PathBuf::from(root).join("Programs/Ash/Ash.exe"))
        .into_iter()
        .chain(
            ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
                .into_iter()
                .filter_map(|key| {
                    std::env::var_os(key).map(|root| PathBuf::from(root).join("Ash/Ash.exe"))
                }),
        );
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut candidates = std::iter::empty::<PathBuf>();
    candidates.find(|path| application_executable(path).is_file())
}

fn application_executable(app: &Path) -> PathBuf {
    #[cfg(target_os = "macos")]
    if app.extension().is_some_and(|extension| extension == "app") {
        return app.join("Contents/MacOS/Ash");
    }
    app.to_owned()
}

fn launch_command(app: &Path, _options: &Options) -> Result<Command, CliError> {
    if !application_executable(app).is_file() {
        return Err(CliError::failure(nls::format(
            Message::InvalidApp,
            app.display().to_string(),
        )));
    }
    #[cfg(target_os = "macos")]
    if !_options.wait && app.extension().is_some_and(|extension| extension == "app") {
        let mut command = Command::new("/usr/bin/open");
        command.args(["-n", "-a"]).arg(app).arg("--args");
        return Ok(command);
    }
    // LaunchServices returns as soon as it hands off the request. In wait mode
    // monitor the bundle executable itself so a startup failure also ends the wait.
    Ok(Command::new(application_executable(app)))
}

#[cfg(test)]
#[path = "app_tests.rs"]
mod tests;

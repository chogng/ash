use std::env;
use std::io::IsTerminal;
use std::path::PathBuf;
use std::time::Instant;

use ash_app_server_client::AppServerSession;
use ash_app_server_client::ClientError;
use ash_app_server_client::StdioAppServerCommand;
use ash_app_server_protocol::protocol::common::ClientInfo;

use crate::reconnect;
use crate::reconnect::Failure;

pub(super) async fn run(dir_root: PathBuf, profile_root: PathBuf) -> Result<(), String> {
    run_entry(dir_root, profile_root, Entry::New).await
}

pub(super) async fn resume(
    dir_root: PathBuf,
    profile_root: PathBuf,
    recovery: ash_tui::TuiRecoveryState,
) -> Result<(), String> {
    run_entry(dir_root, profile_root, Entry::Resume(recovery)).await
}

enum Entry {
    New,
    Resume(ash_tui::TuiRecoveryState),
}

async fn run_entry(
    mut dir_root: PathBuf,
    profile_root: PathBuf,
    entry: Entry,
) -> Result<(), String> {
    if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
        return Err("interactive mode requires a TTY; use `ash ask` or `ash exec` instead".into());
    }
    let executable = crate::app_server::daemon_executable()
        .map_err(|error| format!("could not resolve App Server daemon: {error}"))?;
    // During F5 the daemon can live in a different package than the CLI.
    // Keep that generation available through worktree switches and reconnections.
    let _runtime_lease = ash_package_store::acquire_package_lease_for_executable(&executable)
        .map_err(|error| format!("could not lease App Server daemon: {error}"))?;
    let mut session = connect_or_reconnect(&executable, &dir_root, &profile_root).await?;
    let announcement = crate::announcement::start()?;
    let (updater, notices) = match crate::update::AutomaticUpdater::start(session.client()) {
        Some((updater, notices)) => (Some(updater), Some(notices)),
        None => (None, None),
    };
    let mut recovery = match entry {
        Entry::New => None,
        Entry::Resume(recovery) => Some(recovery),
    };
    let mut drafts = None;
    let mut start_empty = false;
    loop {
        let mut options = ash_tui::TuiOptions::new("")
            .with_announcement(announcement.clone())
            .with_dir_root(&dir_root)
            .with_profile_root(&profile_root);
        if let Some(key) = env::var("ASH_IDE_WINDOW")
            .ok()
            .filter(|key| key.len() == 32 && key.bytes().all(|byte| byte.is_ascii_hexdigit()))
        {
            options = options.with_ide_window_key(key);
        }
        if let Some(process_id) = session.process_id() {
            options = options.with_app_server_process_id(process_id);
        }
        if let Some(notices) = &notices {
            options = options.with_notices(notices.clone());
        }
        if let Some(state) = recovery.take() {
            options = options.with_recovery(state);
        }
        if let Some(state) = drafts.take() {
            options = options.with_drafts(state);
        }
        if start_empty {
            options = options.with_empty_start();
        }
        match ash_tui::run(session, options)
            .await
            .map_err(|error| error.to_string())?
        {
            ash_tui::TuiExit::UserRequested | ash_tui::TuiExit::TerminationRequested => {
                return Ok(());
            }
            ash_tui::TuiExit::OpenWorkspace { path } => {
                dir_root = std::fs::canonicalize(path)
                    .map_err(|error| format!("could not open worktree: {error}"))?;
                session = connect_or_reconnect(&executable, &dir_root, &profile_root).await?;
                if let Some(updater) = &updater {
                    updater.replace_client(session.client());
                }
                recovery = None;
                drafts = None;
                start_empty = true;
            }
            ash_tui::TuiExit::ConnectionLost {
                kind: ash_tui::TuiConnectionLossKind::Transport,
                recovery: next_recovery,
                drafts: next_drafts,
                reason,
            } => {
                eprintln!("Local App Server disconnected: {reason}");
                let reconnect_executable = executable.clone();
                let reconnect_dir = dir_root.clone();
                let reconnect_profile = profile_root.clone();
                let Some(ready) = ash_tui::wait_for_reconnect(
                    reconnect(
                        &reconnect_executable,
                        &reconnect_dir,
                        &reconnect_profile,
                        &reason,
                        true,
                    ),
                    next_recovery.as_ref(),
                    &next_drafts,
                )
                .await
                .map_err(|error| {
                    reconnect::recovery_error(error, &recovery_command(next_recovery.as_ref()))
                })?
                else {
                    return Ok(());
                };
                session = ready;
                if let Some(updater) = &updater {
                    updater.replace_client(session.client());
                }
                recovery = next_recovery;
                drafts = Some(next_drafts);
                start_empty = recovery.is_none() && start_empty;
            }
            ash_tui::TuiExit::ConnectionLost {
                kind,
                recovery,
                drafts: _,
                reason,
            } => {
                return Err(reconnect::recovery_error(
                    format!("Local App Server recovery stopped after {kind:?}: {reason}"),
                    &recovery_command(recovery.as_ref()),
                ));
            }
        }
    }
}

fn recovery_command(recovery: Option<&ash_tui::TuiRecoveryState>) -> Vec<String> {
    let Some(recovery) = recovery else {
        return vec!["ash".into()];
    };
    vec![
        "ash".into(),
        "resume".into(),
        recovery.session_id().to_string(),
        recovery.thread_id().to_string(),
    ]
}

async fn connect(
    executable: &std::path::Path,
    dir_root: &std::path::Path,
    profile_root: &std::path::Path,
) -> Result<AppServerSession, ClientError> {
    let command = StdioAppServerCommand::new(executable)
        .with_argument("connect")
        .with_environment_variable("ASH_HOME", profile_root.as_os_str())
        .with_environment_variable("ASH_WORKSPACE_ROOT", dir_root.as_os_str());
    AppServerSession::start_stdio(
        command,
        ClientInfo {
            name: "ash-cli".into(),
            version: env!("CARGO_PKG_VERSION").into(),
        },
        ash_tui::client_capabilities(),
    )
    .await
}

async fn connect_or_reconnect(
    executable: &std::path::Path,
    dir_root: &std::path::Path,
    profile_root: &std::path::Path,
) -> Result<AppServerSession, String> {
    match connect(executable, dir_root, profile_root).await {
        Err(ClientError::ServerShuttingDown) => {
            reconnect(
                executable,
                dir_root,
                profile_root,
                &ClientError::ServerShuttingDown.to_string(),
                false,
            )
            .await
        }
        result => result.map_err(|error| error.to_string()),
    }
}

async fn reconnect(
    executable: &std::path::Path,
    dir_root: &std::path::Path,
    profile_root: &std::path::Path,
    initial_reason: &str,
    interactive: bool,
) -> Result<AppServerSession, String> {
    let started = Instant::now();
    reconnect::retry(
        "Local App Server",
        initial_reason,
        async || {
            connect(executable, dir_root, profile_root)
                .await
                .map_err(classify_error)
        },
        || started.elapsed(),
        |attempt, delay| {
            if !interactive {
                eprintln!(
                    "Reconnecting to Local App Server (attempt {attempt}, retrying in {} ms)...",
                    delay.as_millis()
                );
            }
        },
    )
    .await
}

fn classify_error(error: ClientError) -> Failure {
    match error {
        ClientError::Transport(_) | ClientError::ServerShuttingDown => {
            Failure::Retryable(error.to_string())
        }
        ClientError::Protocol(_) | ClientError::Server { .. } => Failure::Terminal(format!(
            "Local App Server reconnect stopped because the server rejected the connection: {error}"
        )),
    }
}

#[cfg(test)]
#[path = "local_tui_tests.rs"]
mod tests;

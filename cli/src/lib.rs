//! Command parsing and product composition for the shared Ash command.

mod announcement;
mod app;
mod app_server;
mod doctor;
mod exec;
mod install;
mod local_tui;
mod login;
mod management;
mod mcp_login;
mod nls;
mod reconnect;
mod remote;
mod secrets;
mod uninstall;
mod update;

#[cfg(windows)]
pub use install::run_managed_launcher;

use clap::Args;
use clap::Parser;
use clap::Subcommand;
use signal_hook::SigId;
use signal_hook::consts::SIGINT;
use std::env;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

#[derive(Parser)]
#[command(name = "ash", bin_name = "ash", version = build_info::VERSION)]
#[command(about = "Ash command-line tools. Run without a command to open the TUI.")]
struct Cli {
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    #[command(about = nls::text(nls::Message::CodeAbout))]
    Code,
    #[command(hide = true)]
    InstallManaged(install::Options),
    #[command(about = nls::text(nls::Message::UninstallAbout))]
    Uninstall(uninstall::Options),
    #[command(about = nls::text(nls::Message::AppAbout))]
    App(app::Options),
    /// Run a prompt non-interactively and print the final answer.
    Ask {
        #[arg(required = true, num_args = 1..)]
        prompt: Vec<String>,
    },
    /// Run a task non-interactively.
    Exec(exec::Options),
    /// Resume a saved interactive session and thread.
    Resume {
        session_id: String,
        thread_id: String,
    },
    /// List saved sessions as JSON.
    Sessions,
    /// Copy a thread into an independent session and print its identity as JSON.
    Fork {
        session_id: String,
        thread_id: String,
        #[arg(long, default_value = "Forked session")]
        title: String,
    },
    /// Archive a saved session.
    Archive { session_id: String },
    /// Restore an archived session.
    Unarchive { session_id: String },
    /// Sign in, inspect accounts, or store an API key from stdin.
    Login(login::Options),
    /// Sign out of the selected provider.
    Logout { provider: String },
    /// Manage standalone MCP server declarations.
    #[command(after_help = "Server IDs use user:mcp:NAME, for example user:mcp:docs.")]
    Mcp {
        #[command(subcommand)]
        command: management::McpCommand,
    },
    /// Manage installed plugins and their permissions.
    Plugin {
        #[command(subcommand)]
        command: management::PluginCommand,
    },
    /// Check the installation, local App Server, configuration, and accounts.
    Doctor(doctor::Options),
    #[command(about = nls::text(nls::Message::SecretsAbout))]
    Secrets {
        #[command(subcommand)]
        command: secrets::Command,
    },
    /// Run the App Server or manage its daemon.
    #[command(
        after_help = "Examples:\n  ash app-server --listen stdio://\n  ash app-server connect\n  ash app-server daemon start|update|ensure-selected|restart|stop|version"
    )]
    AppServer(ForwardArgs),
    /// Connect to or manage a remote installation.
    #[command(after_help = "Commands: connect, probe, install, fetch-runtime, profile")]
    Remote(ForwardArgs),
    /// Update Ash or inspect the current update status.
    Update {
        #[arg(long, value_parser = ["latest", "stable"], conflicts_with = "status")]
        channel: Option<String>,
        #[arg(long)]
        status: bool,
    },
}

#[derive(Args)]
struct ForwardArgs {
    #[arg(num_args = 0.., allow_hyphen_values = true, trailing_var_arg = true)]
    arguments: Vec<String>,
}

/// Runs arguments including the executable name and returns the process exit code.
///
/// The executable owns process hardening and internal helper dispatch before this entry.
/// Help and version output do not start an App Server or access user configuration.
pub async fn run(arguments: impl IntoIterator<Item = impl Into<OsString> + Clone>) -> i32 {
    let cli = match cli::parse_arguments::<Cli>(arguments) {
        cli::ParseOutcome::Parsed(cli) => cli,
        cli::ParseOutcome::Exit(code) => return code,
    };
    match dispatch(cli).await {
        Ok(code) => code,
        Err(error) => {
            eprintln!("ash: {}", error.message);
            error.exit_code
        }
    }
}

async fn dispatch(cli: Cli) -> Result<i32, CliError> {
    // Register custom ASH_HOME before any command can create it. Forwarded
    // backend commands and non-interactive clients need the same ownership as TUI.
    if !matches!(
        &cli.command,
        Some(
            Command::InstallManaged(_)
                | Command::Uninstall(_)
                | Command::App(_)
                | Command::Update { .. }
        )
    ) && !matches!(&cli.command, Some(Command::AppServer(args) | Command::Remote(args)) if args.arguments.iter().any(|arg| arg == "--help" || arg == "-h"))
    {
        profile_root()?;
    }
    let result = match cli.command {
        Some(Command::InstallManaged(options)) => install::run(options),
        Some(Command::Uninstall(options)) => uninstall::run(options),
        None | Some(Command::Code) => local_tui::run(configured_dir()?, profile_root()?)
            .await
            .map_err(CliError::failure),
        Some(Command::App(options)) => app::run(options),
        Some(Command::Ask { prompt }) => exec::ask(prompt.join(" ")).await,
        Some(Command::Exec(options)) => exec::execute(options).await,
        Some(Command::Resume {
            session_id,
            thread_id,
        }) => {
            let recovery = ash_tui::TuiRecoveryState::new(
                ash_protocol::SessionId::new(session_id).map_err(CliError::usage)?,
                ash_protocol::ThreadId::new(thread_id).map_err(CliError::usage)?,
            );
            local_tui::resume(configured_dir()?, profile_root()?, recovery)
                .await
                .map_err(CliError::failure)
        }
        Some(Command::Sessions) => {
            management::with_client(async |client| print_json(&client.list_sessions().await?)).await
        }
        Some(Command::Fork {
            session_id,
            thread_id,
            title,
        }) => management::fork(session_id, thread_id, title).await,
        Some(Command::Archive { session_id }) => {
            management::session_request(
                session_id,
                ash_app_server_protocol::protocol::session::SessionRequest::Archive,
            )
            .await
        }
        Some(Command::Unarchive { session_id }) => {
            management::session_request(
                session_id,
                ash_app_server_protocol::protocol::session::SessionRequest::Restore,
            )
            .await
        }
        Some(Command::Login(options)) => login::run(options).await,
        Some(Command::Logout { provider }) => login::logout(provider).await,
        Some(Command::Mcp { command }) => management::mcp(command).await,
        Some(Command::Plugin { command }) => management::plugin(command).await,
        Some(Command::Doctor(options)) => doctor::run(options).await,
        Some(Command::Secrets { command }) => secrets::run(command).await,
        Some(Command::AppServer(arguments)) => return app_server::run(arguments.arguments),
        Some(Command::Remote(arguments)) => remote::run(arguments.arguments)
            .await
            .map_err(CliError::failure),
        Some(Command::Update { channel, status }) => {
            let arguments = if status {
                vec!["--status".into()]
            } else if let Some(channel) = channel {
                vec!["--channel".into(), channel]
            } else {
                Vec::new()
            };
            update::run_manual(arguments).map_err(CliError::failure)
        }
    };
    result.map(|()| 0)
}

fn configured_dir() -> Result<PathBuf, String> {
    env::var_os("ASH_WORKSPACE_ROOT")
        .map(PathBuf::from)
        .map(Ok)
        .unwrap_or_else(|| {
            env::current_dir()
                .map_err(|error| format!("could not resolve current directory: {error}"))
        })
}

fn profile_root() -> Result<PathBuf, CliError> {
    let profile = ash_utils_home_dir::find_ash_home().map_err(CliError::failure)?;
    if let Ok(root) = update::managed_root() {
        let directory = ash_installation::registry_directory().map_err(CliError::failure)?;
        ash_installation::Registry::open(&directory)
            .and_then(|mut registry| {
                registry.register(
                    ash_installation::Product::Cli,
                    &root,
                    None,
                    Some((&profile, None)),
                )
            })
            .map_err(CliError::failure)?;
    }
    Ok(profile)
}

fn print_json(value: &impl serde::Serialize) -> Result<(), CliError> {
    use std::io::Write;
    let mut stdout = std::io::stdout().lock();
    serde_json::to_writer_pretty(&mut stdout, value).map_err(CliError::failure)?;
    writeln!(stdout).map_err(CliError::failure)
}

#[derive(Debug)]
struct CliError {
    message: String,
    exit_code: i32,
}

impl CliError {
    fn failure(message: impl std::fmt::Display) -> Self {
        Self {
            message: message.to_string(),
            exit_code: 1,
        }
    }

    fn usage(message: impl std::fmt::Display) -> Self {
        Self {
            message: message.to_string(),
            exit_code: 2,
        }
    }
}

impl From<String> for CliError {
    fn from(message: String) -> Self {
        Self::failure(message)
    }
}

impl From<ash_app_server_client::ClientError> for CliError {
    fn from(error: ash_app_server_client::ClientError) -> Self {
        Self::failure(error)
    }
}

struct InterruptSignal {
    requested: Arc<AtomicBool>,
    registration: SigId,
}

impl InterruptSignal {
    fn register() -> Result<Self, CliError> {
        let requested = Arc::new(AtomicBool::new(false));
        let registration = signal_hook::flag::register(SIGINT, Arc::clone(&requested))
            .map_err(|error| CliError::failure(format!("could not register Ctrl-C: {error}")))?;
        Ok(Self {
            requested,
            registration,
        })
    }

    fn cancellation(&self) -> &Arc<AtomicBool> {
        &self.requested
    }
}

impl Drop for InterruptSignal {
    fn drop(&mut self) {
        signal_hook::low_level::unregister(self.registration);
    }
}

#[cfg(test)]
#[path = "cli_tests.rs"]
mod tests;

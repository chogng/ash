//! Built-in product command dispatch for the active Session and Thread.

use crate::app::AppEvent;
use crate::dirs;
use crate::hooks;
use crate::mcp;
use crate::sessions;
use crate::sessions::ActiveConversation;
use crate::sessions::ConversationChange;
use crate::skills::load_selection;
use crate::status;
use crate::thread::composer::SlashCommandInvocation;
use crate::thread::composer::TuiSlashCommandAction;
use crate::thread::rewind;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_protocol::protocol::skills::SkillCatalogReloadDto;
use ash_protocol::TurnId;
use std::fmt;
use std::path::Path;
use std::path::PathBuf;

pub(crate) struct ProductCommandOutput {
    pub(crate) conversation: Option<ActiveConversation>,
    pub(crate) command: String,
    pub(crate) desktop_handoff: bool,
    pub(crate) events: Vec<AppEvent>,
    pub(crate) conversation_change: Option<ConversationChange>,
}

pub(crate) fn execute_product_command<T>(
    mut conversation: Option<ActiveConversation>,
    client: &mut AppServerClient<T>,
    workspace: &Path,
    invocation: SlashCommandInvocation,
) -> Result<ProductCommandOutput, String>
where
    T: JsonRpcTransport,
{
    let command = invocation.display_text();
    dispatch(&mut conversation, client, workspace, invocation)
        .map(|output| ProductCommandOutput {
            conversation,
            command,
            events: output.events,
            conversation_change: output.conversation_change,
            desktop_handoff: output.desktop_handoff,
        })
        .map_err(|error| error.to_string())
}

fn dispatch<T>(
    conversation: &mut Option<ActiveConversation>,
    client: &mut AppServerClient<T>,
    workspace: &Path,
    invocation: SlashCommandInvocation,
) -> Result<CommandOutput, CommandExecutionError>
where
    T: JsonRpcTransport,
{
    let command = invocation
        .command
        .name
        .parse::<TuiSlashCommandAction>()
        .map_err(|_| {
            CommandExecutionError("server command reached the TUI-local dispatcher".into())
        })?;
    let arguments = invocation.text_arguments().map_err(CommandExecutionError)?;
    let mut output = CommandOutput::default();

    match command {
        TuiSlashCommandAction::Pr
        | TuiSlashCommandAction::Side
        | TuiSlashCommandAction::Voice
        | TuiSlashCommandAction::Issue
        | TuiSlashCommandAction::Dashboard
        | TuiSlashCommandAction::Subagents => {
            return Err(CommandExecutionError(format!(
                "/{} must be handled by the TUI navigation layer",
                command.command()
            )));
        }
        TuiSlashCommandAction::Recap => {
            use ash_app_server_protocol::protocol::session::{
                SessionRequest, SessionRequestParams, SessionRequestResult,
            };
            let current = require_conversation(conversation)?;
            let result = client
                .request_session(SessionRequestParams {
                    command_id: crate::client::new_command_id("recap"),
                    session_id: current.session_id().clone(),
                    request: SessionRequest::GenerateRecap {
                        thread_id: current.thread_id().clone(),
                    },
                })
                .map_err(|error| CommandExecutionError(error.to_string()))?;
            let SessionRequestResult::Recap(result) = result else {
                return Err(CommandExecutionError(
                    "Expected a conversation recap".into(),
                ));
            };
            output.events.push(
                crate::thread::Event::CommandCompleted {
                    command: "/recap".into(),
                    result,
                }
                .into(),
            );
        }
        TuiSlashCommandAction::Status => {
            output.events.push(
                status::Event::PanelOpened(status::load_status_panel(
                    client,
                    conversation
                        .as_ref()
                        .map(|conversation| status::StatusRequestScope {
                            session_id: conversation.session_id(),
                            thread_id: conversation.thread_id(),
                        }),
                )?)
                .into(),
            );
        }
        TuiSlashCommandAction::DebugContext => {
            output.events.push(
                crate::context::Event::Opened(crate::context::load_panel(
                    client,
                    conversation
                        .as_ref()
                        .map(|conversation| crate::context::RequestScope {
                            session_id: conversation.session_id(),
                            thread_id: conversation.thread_id(),
                        }),
                    ash_app_server_protocol::protocol::model::ContextReadDetail::Diagnostics,
                )?)
                .into(),
            );
        }
        TuiSlashCommandAction::Usage => {
            output.events.push(
                crate::usage::open(
                    client,
                    conversation
                        .as_ref()
                        .map(|conversation| crate::context::RequestScope {
                            session_id: conversation.session_id(),
                            thread_id: conversation.thread_id(),
                        }),
                )
                .into(),
            );
        }
        TuiSlashCommandAction::Guardian => {
            if !arguments.is_empty() && arguments != "setup" {
                return Err(CommandExecutionError(
                    "Use /guardian or /guardian setup".into(),
                ));
            }
            let scope = conversation.as_ref().map_or_else(
                || ash_app_server_protocol::protocol::approval_environment::ApprovalEnvironmentScope::Directory { root: workspace.display().to_string() },
                |conversation| ash_app_server_protocol::protocol::approval_environment::ApprovalEnvironmentScope::Thread { thread_id: conversation.thread_id().clone() },
            );
            output.events.push(
                crate::guardian::execute(client, crate::guardian::Command::Open(scope))
                    .map_err(CommandExecutionError)?
                    .into(),
            );
        }
        TuiSlashCommandAction::Memories => {
            let command = if arguments.is_empty() {
                crate::memories::Command::Scopes
            } else {
                crate::memories::Command::Citation(arguments)
            };
            output.events.push(
                crate::memories::execute(
                    client,
                    conversation.as_ref().map(ActiveConversation::thread_id),
                    command,
                )
                .map_err(CommandExecutionError)?
                .into(),
            );
        }
        TuiSlashCommandAction::Extensions | TuiSlashCommandAction::Plugins => {
            let request = if command == TuiSlashCommandAction::Plugins {
                crate::extension_packages::Command::Plugins
            } else {
                crate::extension_packages::Command::Browse(
                    ash_app_server_protocol::protocol::extension_packages::ExtensionsSearchParams {
                        query: arguments,
                        ..Default::default()
                    },
                )
            };
            output.events.push(
                crate::extension_packages::execute(client, request)
                    .map_err(CommandExecutionError)?
                    .into(),
            );
        }
        TuiSlashCommandAction::Lsp => {
            output.events.push(
                crate::lsp::execute(
                    client,
                    conversation.as_ref().map(ActiveConversation::session_id),
                    crate::lsp::Command::Load(crate::lsp::Scope {
                        language_id: (!arguments.is_empty()).then_some(arguments),
                        ..Default::default()
                    }),
                )
                .map_err(CommandExecutionError)?
                .into(),
            );
        }
        TuiSlashCommandAction::Skills => {
            output.events.push(
                crate::skills::Event::SettingsOpened(load_selection(
                    client,
                    conversation.as_ref().map(ActiveConversation::session_id),
                    SkillCatalogReloadDto::Refresh,
                )?)
                .into(),
            );
        }
        TuiSlashCommandAction::Mcp => {
            output
                .events
                .push(mcp::Event::SettingsOpened(mcp::load_selection(client)?).into());
        }
        TuiSlashCommandAction::Hooks => {
            output.events.push(
                hooks::Event::Opened(hooks::load(
                    client,
                    conversation.as_ref().map(ActiveConversation::session_id),
                )?)
                .into(),
            );
        }
        TuiSlashCommandAction::Ide => {
            output
                .events
                .push(crate::ide::toggle(client, workspace, &arguments)?.into());
        }
        TuiSlashCommandAction::Desktop => {
            if !arguments.is_empty() {
                return Err(CommandExecutionError("Usage: /desktop".into()));
            }
            let Some(conversation) = conversation.as_ref() else {
                output.events.push(
                    crate::ide::Event::Notice(
                        "Start or resume a conversation before running /desktop.".into(),
                    )
                    .into(),
                );
                return Ok(output);
            };
            match crate::ide::open_conversation(
                client,
                conversation.session_id().clone(),
                conversation.thread_id().clone(),
            )? {
                crate::ide::DesktopHandoff::Opened => output.desktop_handoff = true,
                crate::ide::DesktopHandoff::Stay(notice) => {
                    output.events.push(crate::ide::Event::Notice(notice).into())
                }
            }
        }
        TuiSlashCommandAction::Connectors => {
            output.events.push(
                crate::connectors::Event::PickerOpened(crate::connectors::load_selection(client)?)
                    .into(),
            );
        }
        TuiSlashCommandAction::Resume => {
            if arguments.is_empty() {
                output.events.push(
                    sessions::Event::PickerOpened(sessions::load_selection(
                        client,
                        conversation.as_ref().map(|c| c.session_id().as_str()),
                    )?)
                    .into(),
                );
            } else {
                let next =
                    ActiveConversation::open(client, &arguments, None).map_err(session_error)?;
                output.conversation_change = Some(ConversationChange {
                    notice: format!(
                        "Resumed session {} on thread {}.",
                        next.session_id(),
                        next.thread_id()
                    ),
                    transcript: crate::sessions::ConversationTranscript::Replace,
                });
                *conversation = Some(next);
            }
        }
        TuiSlashCommandAction::Archive => {
            output.conversation_change = Some(
                require_conversation_mut(conversation)?
                    .archive_and_replace(client, workspace)
                    .map_err(session_error)?,
            );
        }
        TuiSlashCommandAction::Rewind => {
            if arguments.is_empty() {
                output.events.push(
                    crate::thread::Event::RewindPickerOpened(rewind::load_selection(
                        client,
                        require_conversation(conversation)?.session_id(),
                        require_conversation(conversation)?.thread_id(),
                    )?)
                    .into(),
                );
            } else {
                let before_turn_id = TurnId::new(&arguments).map_err(|error| {
                    CommandExecutionError(format!(
                        "invalid rewind checkpoint '{arguments}': {error}"
                    ))
                })?;
                output.conversation_change = Some(
                    require_conversation_mut(conversation)?
                        .rewind_active_thread(client, before_turn_id, &arguments)
                        .map_err(session_error)?,
                );
            }
        }
        TuiSlashCommandAction::New => {
            if let Some(active) = conversation.as_mut() {
                // The selected Session owns its execution target; the startup
                // workspace does not describe every active conversation.
                output.conversation_change = Some(
                    active
                        .replace_with_new(client, &arguments, workspace)
                        .map_err(session_error)?,
                );
                return Ok(output);
            }
            *conversation = Some(ActiveConversation::start_at(client, arguments, workspace)?);
            output.conversation_change = Some(ConversationChange {
                notice: "Started a new session.".into(),
                transcript: crate::sessions::ConversationTranscript::Clear,
            });
        }
        TuiSlashCommandAction::AddDir => {
            if arguments.is_empty() {
                output.events.push(
                    dirs::Event::PickerOpened(dirs::load_selection(
                        client,
                        require_conversation(conversation)?.session_id(),
                    )?)
                    .into(),
                );
            } else {
                let command = format!("/add-dir {arguments}");
                let update = dirs::add(
                    client,
                    require_conversation(conversation)?.session_id(),
                    std::path::PathBuf::from(&arguments),
                )
                .map_err(CommandExecutionError)?;
                let result = if update.already_present {
                    format!("Directory already added: {arguments}")
                } else {
                    format!(
                        "Added directory {arguments} with no permissions; use /config to grant access"
                    )
                };
                output
                    .events
                    .push(crate::thread::Event::CommandStarted(command.clone()).into());
                output
                    .events
                    .push(crate::thread::Event::CommandCompleted { command, result }.into());
            }
        }
        TuiSlashCommandAction::Cd => {
            let session_id = require_conversation(conversation)?.session_id();
            let target = arguments.trim();
            if target.is_empty() {
                return Err(CommandExecutionError(
                    "/cd requires a target directory path".into(),
                ));
            }
            let expanded = if let Some(stripped) = target.strip_prefix("~/") {
                ::dirs::home_dir()
                    .map(|h| h.join(stripped))
                    .unwrap_or_else(|| PathBuf::from(target))
            } else if target == "~" {
                ::dirs::home_dir().unwrap_or_else(|| PathBuf::from(target))
            } else {
                PathBuf::from(target)
            };
            let target_path = if expanded.is_relative() {
                workspace.join(expanded)
            } else {
                expanded
            };
            let canonical = target_path.canonicalize().map_err(|error| {
                CommandExecutionError(format!(
                    "Cannot access directory {}: {error}",
                    target_path.display()
                ))
            })?;
            if !canonical.is_dir() {
                return Err(CommandExecutionError(format!(
                    "Path is not a directory: {}",
                    canonical.display()
                )));
            }
            dirs::move_session(client, session_id, canonical.clone())
                .map_err(|error| CommandExecutionError(error.to_string()))?;
            let command = format!("/cd {target}");
            let result = format!("Moved session to {}", canonical.display());
            output
                .events
                .push(crate::dirs::Event::Moved { path: canonical }.into());
            output
                .events
                .push(crate::thread::Event::CommandStarted(command.clone()).into());
            output
                .events
                .push(crate::thread::Event::CommandCompleted { command, result }.into());
        }
        TuiSlashCommandAction::Branch => {
            output.conversation_change = Some(
                require_conversation_mut(conversation)?
                    .branch_active_thread(client, &arguments)
                    .map_err(session_error)?,
            );
        }
        TuiSlashCommandAction::Fork
        | TuiSlashCommandAction::Config
        | TuiSlashCommandAction::Diff
        | TuiSlashCommandAction::Export
        | TuiSlashCommandAction::Help
        | TuiSlashCommandAction::Shortcuts
        | TuiSlashCommandAction::Home
        | TuiSlashCommandAction::StatusLine => {
            return Err(CommandExecutionError(
                "host command reached the App Server dispatcher".into(),
            ));
        }
        TuiSlashCommandAction::Permission | TuiSlashCommandAction::Effort => {
            unreachable!("composer selectors are handled locally")
        }
        TuiSlashCommandAction::Model => unreachable!("model commands are handled by AppDriver"),
        TuiSlashCommandAction::Theme => unreachable!("theme commands are handled locally"),
        TuiSlashCommandAction::Quit => {
            return Err(CommandExecutionError(
                "quit command reached the product dispatcher".into(),
            ));
        }
    }
    Ok(output)
}

#[derive(Default)]
struct CommandOutput {
    events: Vec<AppEvent>,
    desktop_handoff: bool,
    conversation_change: Option<ConversationChange>,
}

fn require_conversation(
    conversation: &Option<ActiveConversation>,
) -> Result<&ActiveConversation, CommandExecutionError> {
    conversation.as_ref().ok_or_else(|| {
        CommandExecutionError("Start or resume a session before using this command".into())
    })
}

fn require_conversation_mut(
    conversation: &mut Option<ActiveConversation>,
) -> Result<&mut ActiveConversation, CommandExecutionError> {
    conversation.as_mut().ok_or_else(|| {
        CommandExecutionError("Start or resume a session before using this command".into())
    })
}

fn session_error(error: impl fmt::Display) -> CommandExecutionError {
    CommandExecutionError(error.to_string())
}

#[derive(Debug)]
struct CommandExecutionError(String);

impl fmt::Display for CommandExecutionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl From<ClientError> for CommandExecutionError {
    fn from(error: ClientError) -> Self {
        Self(error.to_string())
    }
}

#[cfg(all(test, feature = "in-process-tests"))]
#[path = "dispatch_tests.rs"]
mod tests;

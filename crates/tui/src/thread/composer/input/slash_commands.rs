//! TUI-local product commands contributed to the shared Slash Commands catalog.

use super::state::ChatInputItem;
use super::state::ChatSubmission;
use ash_slash_commands::ProductSlashCommand;
use ash_slash_commands::SlashCommandArgumentMode;
use ash_slash_commands::SlashCommandDefinition;
use ash_slash_commands::SlashCommandInvocation as ParsedSlashCommand;
use ash_slash_commands::SlashCommandOrigin;
use strum::IntoEnumIterator;
use strum_macros::EnumIter;
use strum_macros::IntoStaticStr;

#[cfg(test)]
use ash_slash_commands::SlashCommandCatalog;

/// TUI execution binding for a locally contributed Slash Command definition.
#[derive(Clone, Copy, Debug, EnumIter, Eq, IntoStaticStr, PartialEq)]
#[strum(serialize_all = "kebab-case")]
pub(crate) enum TuiSlashCommandAction {
    Status,
    Usage,
    #[strum(serialize = "statusline")]
    StatusLine,
    Skills,
    Memories,
    Mcp,
    Hooks,
    Side,
    Resume,
    Archive,
    Connectors,
    Ide,
    Desktop,
    Diff,
    Rewind,
    Config,
    Home,
    AddDir,
    Cd,
    Branch,
    Fork,
    Help,
    Shortcuts,
    Export,
    Recap,
    Model,
    Effort,
    Permission,
    Guardian,
    Theme,
    New,
    Quit,
    Dashboard,
    Subagents,
    Issue,
    Pr,
    Extensions,
    Plugins,
    Lsp,
    Voice,
    DebugContext,
}

impl TuiSlashCommandAction {
    // Command discovery and dispatch must agree; a hidden internal command cannot be typed manually.
    fn is_available(self) -> bool {
        self != Self::DebugContext || cfg!(debug_assertions)
    }

    /// Enter can open these panels from a candidate because invoking them only opens a view.
    pub(super) fn opens_panel_from_completion(self) -> bool {
        matches!(
            self,
            Self::Config
                | Self::Connectors
                | Self::Dashboard
                | Self::DebugContext
                | Self::Diff
                | Self::Help
                | Self::Hooks
                | Self::Mcp
                | Self::Plugins
                | Self::Shortcuts
                | Self::Skills
                | Self::Status
                | Self::StatusLine
                | Self::Usage
        )
    }

    pub(crate) fn completion(
        self,
        arguments: &[ChatInputItem],
    ) -> crate::thread::transcript::LocalCommandCompletion {
        use crate::thread::transcript::LocalCommandCompletion;
        match self {
            Self::New | Self::Branch | Self::Fork | Self::Archive | Self::Recap => {
                LocalCommandCompletion::Deferred
            }
            Self::Theme | Self::AddDir | Self::Cd | Self::Resume | Self::Rewind
                if !arguments.is_empty() =>
            {
                LocalCommandCompletion::Deferred
            }
            _ => LocalCommandCompletion::Immediate,
        }
    }

    pub(crate) fn command(self) -> String {
        self.definition().name
    }

    pub(crate) fn definition(self) -> SlashCommandDefinition {
        let description = match self {
            Self::Pr => "ask the Agent to create or inspect a pull request",
            Self::Issue => "select issues to develop together",
            Self::Status => "show session state and thread totals",
            Self::DebugContext => "Developer: inspect context tool estimates and full definitions",
            Self::Usage => "show context usage and account quotas",
            Self::StatusLine => "choose the items shown in the status line",
            Self::Dashboard => "open Dashboard",
            Self::Subagents => "focus the current Session Thread list",
            Self::Memories => "manage memories, reading consent and model saving",
            Self::Extensions => return ProductSlashCommand::Extensions.definition(),
            Self::Plugins => return ProductSlashCommand::Plugins.definition(),
            Self::Lsp => return ProductSlashCommand::Lsp.definition(),
            Self::Skills => return ProductSlashCommand::Skills.definition(),
            Self::Mcp => "list configured MCP tools",
            Self::Hooks => "browse and manage Hooks",
            Self::Side => return ProductSlashCommand::Side.definition(),
            Self::Connectors => "show external service connections",
            Self::Ide => "turn Ash IDE context on or off",
            Self::Desktop => "continue this conversation in Ash desktop",
            Self::Diff => "view file differences in the current conversation",
            Self::Resume => "list or resume a saved session",
            Self::Archive => "archive the current session and start a new chat",
            Self::Rewind => "return to an earlier message checkpoint",
            Self::Config => "show the current configuration",
            Self::Home => "return to the home page",
            Self::AddDir => "add or manage a session directory",
            Self::Cd => "move this session to a new working directory",
            Self::Branch => "copy this conversation and switch to the new branch",
            Self::Fork => {
                "copy to an independent session; optionally run a prompt in the background"
            }
            Self::Help => "show shortcuts and commands",
            Self::Shortcuts => "browse and customize terminal shortcuts",
            Self::Export => "export this conversation as Markdown",
            Self::Recap => "Generate a recap of this conversation",
            Self::Model => "show or set the preferred provider/model",
            Self::Effort => "set thinking effort",
            Self::Permission => return ProductSlashCommand::Permission.definition(),
            Self::Guardian => return ProductSlashCommand::Guardian.definition(),
            Self::Theme => "show or set the terminal color theme",
            Self::New => "start a new chat",
            Self::Quit => "quit Ash",
            Self::Voice => "dictate into the current draft; run again to stop",
        };
        let name: &'static str = self.into();
        SlashCommandDefinition {
            name: name.into(),
            description: description.into(),
            argument_mode: self.argument_mode(),
            argument_hint: self.argument_hint().map(Into::into),
        }
    }

    fn argument_mode(self) -> SlashCommandArgumentMode {
        match self {
            Self::Resume
            | Self::Memories
            | Self::Rewind
            | Self::AddDir
            | Self::Cd
            | Self::Branch
            | Self::Fork
            | Self::Export
            | Self::Model
            | Self::Effort
            | Self::Permission
            | Self::Guardian
            | Self::Theme
            | Self::New => SlashCommandArgumentMode::Optional,
            _ => SlashCommandArgumentMode::None,
        }
    }

    fn argument_hint(self) -> Option<&'static str> {
        match self {
            Self::Cd | Self::AddDir | Self::Export => Some("<path>"),
            Self::Model => Some("<model> [effort]"),
            Self::Effort => Some("<effort>"),
            Self::Permission => Some("<manual|auto|bypassPermissions>"),
            Self::Guardian => Some("[setup]"),
            Self::Theme => Some("<theme>"),
            Self::Resume => Some("<session-id>"),
            Self::Rewind => Some("<checkpoint>"),
            Self::Branch => Some("<name>"),
            Self::Fork => Some("<prompt>"),
            Self::New => Some("<prompt>"),
            _ => None,
        }
    }
}

impl std::str::FromStr for TuiSlashCommandAction {
    type Err = ();

    fn from_str(name: &str) -> Result<Self, Self::Err> {
        Self::iter()
            .filter(|action| action.is_available())
            .find(|action| action.definition().name == name)
            .ok_or(())
    }
}

pub(crate) fn built_in_slash_command_definitions() -> Vec<SlashCommandDefinition> {
    TuiSlashCommandAction::iter()
        .filter(|action| action.is_available())
        .map(TuiSlashCommandAction::definition)
        .collect()
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct SlashCommandInvocation {
    pub(crate) command: SlashCommandDefinition,
    pub(crate) origin: SlashCommandOrigin,
    pub(crate) display_arguments: String,
    pub(crate) arguments: Vec<ChatInputItem>,
}

impl SlashCommandInvocation {
    pub(crate) fn text_arguments(&self) -> Result<String, String> {
        let texts = self
            .arguments
            .iter()
            .map(|argument| match argument {
                ChatInputItem::Text(text) => Ok(text.as_str()),
                _ => Err(
                    "product commands do not accept image arguments or Skill selections".to_owned(),
                ),
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(texts.join(" ").trim().to_owned())
    }

    pub(crate) fn display_text(&self) -> String {
        let command = format!("/{}", self.command.name);
        if self.display_arguments.is_empty() {
            command
        } else {
            format!("{command} {}", self.display_arguments)
        }
    }

    pub(crate) fn into_forwarded_submission(mut self) -> ChatSubmission {
        let display_text = self.display_text();
        let command_text = format!("/{}", self.command.name);

        match self.arguments.first_mut() {
            Some(ChatInputItem::Text(text)) => {
                *text = format!("{command_text} {text}");
            }
            Some(ChatInputItem::Image { .. })
            | Some(ChatInputItem::Attachment(_))
            | Some(ChatInputItem::Audio { .. })
            | Some(ChatInputItem::AudioAttachment(_))
            | Some(ChatInputItem::Context { .. })
            | Some(ChatInputItem::WorkspaceResource { .. })
            | Some(ChatInputItem::ChatReference { .. })
            | Some(ChatInputItem::Skill { .. })
            | None => {
                self.arguments.insert(0, ChatInputItem::Text(command_text));
            }
        }

        ChatSubmission {
            command_id: crate::client::new_command_id("input"),
            display_text,
            input: self.arguments,
        }
    }
}

pub(super) fn into_command_invocation(
    mut submission: ChatSubmission,
    parsed: ParsedSlashCommand,
) -> Result<SlashCommandInvocation, ChatSubmission> {
    let command_prefix = &submission.display_text[parsed.command_range];
    let Some(ChatInputItem::Text(first_text)) = submission.input.first_mut() else {
        return Err(submission);
    };
    let Some(arguments) = first_text.strip_prefix(command_prefix) else {
        return Err(submission);
    };
    let arguments = arguments.trim_start().to_owned();
    if arguments.is_empty() {
        submission.input.remove(0);
    } else {
        *first_text = arguments;
    }

    Ok(SlashCommandInvocation {
        command: parsed.command,
        origin: parsed.origin,
        display_arguments: submission.display_text[parsed.arguments_range].to_owned(),
        arguments: submission.input,
    })
}

pub(crate) fn is_advisor_config_argument(argument: &str) -> bool {
    matches!(argument, "off" | "clear")
        || argument.split_once('/').is_some_and(|(provider, model)| {
            !provider.is_empty() && !model.is_empty() && !argument.chars().any(char::is_whitespace)
        })
}

#[cfg(test)]
pub(crate) fn default_slash_command_catalog() -> SlashCommandCatalog {
    crate::thread::composer::slash_command_registry(&[])
        .expect("the TUI built-in Slash Commands catalog is valid")
}

#[cfg(test)]
pub(crate) fn built_in_catalog_command(command: TuiSlashCommandAction) -> SlashCommandDefinition {
    default_slash_command_catalog()
        .command_named(&command.command())
        .expect("the requested TUI built-in command is registered")
        .clone()
}

#[cfg(test)]
#[path = "slash_commands_tests.rs"]
mod tests;

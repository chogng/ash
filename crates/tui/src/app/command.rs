use crate::thread::composer::TuiSlashCommandAction;
use std::path::PathBuf;

/// A typed side-effect intent emitted by the single-writer application state.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum AppCommand {
    SetPunctuationSettings(crate::config::PunctuationSettings),
    SaveSessionGrouping(crate::sessions::SessionGrouping),
    SetDictationShortcutSettings(crate::config::DictationShortcutSettings),
    DictationStart { resource_id: String },
    DictationStop { resource_id: String },
    Config(crate::config::Command),
    Connectors(crate::connectors::Command),
    Ide(crate::ide::Command),
    Dirs(crate::dirs::Command),
    Git(crate::git::Command),
    Host(crate::host::Command),
    Issues(crate::issues::Command),
    Keymap(crate::keymap_setup::Command),
    Extensions(crate::extension_packages::Command),
    Lsp(crate::lsp::Command),
    Mcp(crate::mcp::Command),
    Hooks(crate::hooks::Command),
    Memories(crate::memories::Command),
    Guardian(crate::guardian::Command),
    Models(crate::models::Command),
    Projects(crate::projects::Command),
    Sessions(crate::sessions::Command),
    Skills(crate::skills::Command),
    Status(crate::status::Command),
    Usage(crate::usage::Command),
    Diff(crate::diff::Command),
    Theme(crate::theme::Command),
    Thread(crate::thread::Command),
    OpenWorkspace { path: PathBuf },
    Quit,
    Suspend,
}

impl AppCommand {
    pub(super) fn panel_title(&self) -> Option<&'static str> {
        match self {
            Self::Guardian(_) => Some("Guardian"),
            Self::Config(crate::config::Command::OpenEditor) => Some("Settings"),
            Self::Git(crate::git::Command::OpenPicker) => Some("Project branches"),
            Self::Git(crate::git::Command::OpenWorktrees) => Some("Project worktrees"),
            Self::Projects(crate::projects::Command::OpenRoots) => Some("Switch project folder"),
            Self::Projects(crate::projects::Command::OpenAddRoot) => Some("Add project folder"),
            Self::Usage(crate::usage::Command::Open) => Some("Usage"),
            Self::Keymap(crate::keymap_setup::Command::OpenEditor) => Some("Shortcuts"),
            Self::Status(crate::status::Command::OpenLineEditor) => Some("Status line"),
            Self::Theme(crate::theme::Command::OpenPicker) => Some("Theme"),
            Self::Thread(crate::thread::Command::OpenRewindPicker) => Some("Rewind"),
            Self::Thread(crate::thread::Command::ExecuteProductCommand(invocation)) => {
                match invocation
                    .command
                    .name
                    .parse::<TuiSlashCommandAction>()
                    .ok()?
                {
                    TuiSlashCommandAction::Extensions => Some("Extensions"),
                    TuiSlashCommandAction::Plugins => Some("Plugins"),
                    TuiSlashCommandAction::Lsp => Some("Language servers"),
                    _ if !invocation.arguments.is_empty() => None,
                    TuiSlashCommandAction::Model => Some("Model"),
                    TuiSlashCommandAction::Resume => Some("Resume session"),
                    TuiSlashCommandAction::Skills => Some("Skills"),
                    TuiSlashCommandAction::Memories => Some("Memories"),
                    TuiSlashCommandAction::Guardian => Some("Guardian"),
                    TuiSlashCommandAction::Mcp => Some("MCP"),
                    TuiSlashCommandAction::Hooks => Some("Hooks"),
                    TuiSlashCommandAction::Connectors => Some("Connectors"),
                    TuiSlashCommandAction::Ide => Some("Ash IDE"),
                    TuiSlashCommandAction::DebugContext => Some("Developer: Context diagnostics"),
                    TuiSlashCommandAction::Status => Some("Session status"),
                    TuiSlashCommandAction::Usage => Some("Usage"),
                    TuiSlashCommandAction::Rewind => Some("Rewind"),
                    TuiSlashCommandAction::AddDir => Some("Directories"),
                    _ => None,
                }
            }
            _ => None,
        }
    }
}

macro_rules! app_command_from {
    ($command:ty, $variant:ident) => {
        impl From<$command> for AppCommand {
            fn from(command: $command) -> Self {
                Self::$variant(command)
            }
        }
    };
}

app_command_from!(crate::config::Command, Config);
app_command_from!(crate::connectors::Command, Connectors);
app_command_from!(crate::ide::Command, Ide);
app_command_from!(crate::dirs::Command, Dirs);
app_command_from!(crate::git::Command, Git);
app_command_from!(crate::host::Command, Host);
app_command_from!(crate::keymap_setup::Command, Keymap);
app_command_from!(crate::extension_packages::Command, Extensions);
app_command_from!(crate::lsp::Command, Lsp);
app_command_from!(crate::mcp::Command, Mcp);
app_command_from!(crate::hooks::Command, Hooks);
app_command_from!(crate::models::Command, Models);
app_command_from!(crate::projects::Command, Projects);
app_command_from!(crate::sessions::Command, Sessions);
app_command_from!(crate::skills::Command, Skills);
app_command_from!(crate::status::Command, Status);
app_command_from!(crate::theme::Command, Theme);
app_command_from!(crate::thread::Command, Thread);

app_command_from!(crate::issues::Command, Issues);

app_command_from!(crate::memories::Command, Memories);

app_command_from!(crate::guardian::Command, Guardian);

app_command_from!(crate::usage::Command, Usage);
app_command_from!(crate::diff::Command, Diff);

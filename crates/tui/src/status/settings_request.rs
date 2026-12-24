use ash_app_server_client::AppServerClient;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_protocol::protocol::config::ConfigUpdateParams;
use ash_protocol::Patch;

use super::Command;
use super::Event;
use super::StatusLineChoices;
use super::StatusLineItem;
use super::StatusLineSettings;
use super::setup::list_selection;
use crate::client::new_command_id;

impl Command {
    pub(crate) const fn request_name(&self) -> &'static str {
        match self {
            Self::OpenLineEditor => "ash-tui-read-status-line",
            Self::EditLine(_) => "ash-tui-set-status-line",
        }
    }
}

pub(crate) async fn execute<T>(
    client: &mut AppServerClient<T>,
    command: Command,
) -> Result<Event, String>
where
    T: JsonRpcTransport,
{
    match command {
        Command::OpenLineEditor => read_status_line(client).await.map(Event::LineEditorOpened),
        Command::EditLine(edit) => set_status_line(client, edit)
            .await
            .map(Event::LineEditorUpdated),
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StatusLineEdit {
    pub(crate) expected_revision: u64,
    pub(crate) item: StatusLineItem,
    pub(crate) enabled: bool,
}

pub(crate) struct StatusLineEditorUpdate {
    pub(crate) settings: StatusLineSettings,
    pub(crate) choices: StatusLineChoices,
}

pub(crate) async fn read_status_line<T>(
    client: &mut AppServerClient<T>,
) -> Result<StatusLineEditorUpdate, String>
where
    T: JsonRpcTransport,
{
    let config = client
        .read_config()
        .await
        .map_err(|error| error.to_string())?;
    let settings = crate::config::TuiSettings::from_tui(&config.tui)?.status_line;
    let choices = list_selection(&settings, config.revision);
    Ok(StatusLineEditorUpdate { settings, choices })
}

pub(crate) async fn set_status_line<T>(
    client: &mut AppServerClient<T>,
    edit: StatusLineEdit,
) -> Result<StatusLineEditorUpdate, String>
where
    T: JsonRpcTransport,
{
    let config = client
        .read_config()
        .await
        .map_err(|error| error.to_string())?;
    if config.revision != edit.expected_revision {
        return Err(
            "configuration changed after the status-line editor opened; reopen /statusline and try again"
                .into(),
        );
    }
    let mut settings = crate::config::TuiSettings::from_tui(&config.tui)?.status_line;
    settings.set(edit.item, edit.enabled);
    let tui = settings.write_to_tui(&config.tui);
    crate::config::TuiSettings::from_tui(&tui)?;
    client
        .update_config(ConfigUpdateParams {
            execution: ash_protocol::Patch::Missing,
            trace: Patch::Missing,
            context: ash_protocol::Patch::Missing,
            advisor: Default::default(),
            time_context: Default::default(),
            features: Default::default(),
            command_id: new_command_id("status-line"),
            expected_revision: config.revision,
            model: Patch::Missing,
            model_reasoning_effort: Patch::Missing,
            approval_review_model: Patch::Missing,
            thread_title_model: Patch::Missing,
            thread_recap_model: Patch::Missing,
            thread_recap_enabled: Patch::Missing,
            code_review_model: Patch::Missing,
            commit_message_model: Patch::Missing,
            commit_message_enabled: Patch::Missing,
            commit_message_instructions: Patch::Missing,
            tool_mode: Patch::Missing,
            grep_backend: Patch::Missing,
            git: Patch::Missing,
            gui: Patch::Missing,
            tui: Patch::Value(tui),
        })
        .await
        .map_err(|error| error.to_string())?;

    let config = client
        .read_config()
        .await
        .map_err(|error| error.to_string())?;
    let settings = crate::config::TuiSettings::from_tui(&config.tui)?.status_line;
    let choices = list_selection(&settings, config.revision);
    Ok(StatusLineEditorUpdate { settings, choices })
}

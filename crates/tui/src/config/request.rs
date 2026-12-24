use super::Command;
use super::ConfigChoices;
use super::ConfigEdit;
use super::ConfigEditResult;
use super::Event;
use super::ProviderApiKeyEdit;
use super::advisor_choices;
use super::config_choices;
use crate::client::new_command_id;
use crate::nls;
use crate::nls::Message;
use ash_app_server_client::AppServerClient;
use ash_app_server_client::ClientError;
use ash_app_server_client::JsonRpcTransport;
use ash_app_server_client::ProviderApiKeySetRequest;
use ash_app_server_protocol::protocol::config::ConfigUpdateParams;
use ash_app_server_protocol::protocol::provider::ProviderModelsListResult;
use ash_protocol::Patch;
use std::fmt;

pub(crate) struct ProviderApiKeyUpdate {
    pub(crate) provider: String,
    pub(crate) choices: ConfigChoices,
    pub(crate) models: Option<Result<usize, String>>,
}

impl Command {
    pub(crate) const fn request_name(&self) -> &'static str {
        match self {
            Self::Network(_) => "ash-tui-network-diagnostics",
            Self::OpenAdvisor => "ash-tui-read-advisor-config",
            Self::SelectAdvisor(_) => "ash-tui-select-advisor-config",
            Self::SetAdvisor(_) => "ash-tui-set-advisor-config",
            Self::SetMemories(_) => "ash-tui-set-memories",
            Self::SetIssues(_) => "ash-tui-configure-issues",
            Self::SetGit(_) => "ash-tui-configure-git",
            Self::Connection(_) => "ash-tui-provider-connection",
            Self::Subscription(_, _) => "ash-tui-subscription-account",
            Self::OpenEditor => "ash-tui-read-config",
            Self::Edit(_) => "ash-tui-set-config",
            Self::SetProviderApiKey(_) => "ash-tui-set-provider-api-key",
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
        Command::Network(request) => {
            let result = match request.operation {
                super::network::Operation::Domains => {
                    client
                        .read_network()
                        .await
                        .map(|network| super::network::Report {
                            network,
                            checks: Vec::new(),
                        })
                }
                super::network::Operation::Diagnose => {
                    client.run_network_diagnostics().await.map(Into::into)
                }
            }
            .map_err(|_| "Could not run network diagnostics. Retry from this page.".into());
            return Ok(Event::Network(super::network::Reply {
                id: request.id,
                result,
            }));
        }
        Command::OpenAdvisor => {
            (async || -> Result<Event, ConfigCommandError> {
                let config = client
                    .read_config()
                    .await
                    .map_err(ConfigCommandError::from)?;
                let models = client
                    .list_models()
                    .await
                    .map_err(ConfigCommandError::from)?;
                let settings =
                    super::TuiSettings::from_tui(&config.tui).map_err(ConfigCommandError)?;
                let terminal = settings.terminal;
                let status_line = settings.status_line;
                let providers = client
                    .list_providers()
                    .await
                    .map_err(ConfigCommandError::from)?;
                Ok(Event::AdvisorOpened {
                    root: config_choices(&config, &providers, terminal, status_line),
                    advisor: advisor_choices(&config, &models, terminal.language()),
                })
            })()
            .await
        }
        Command::SelectAdvisor(selection) => {
            select_advisor(client, selection).await.map(Event::Updated)
        }
        Command::SetAdvisor(advisor) => {
            (async || -> Result<Event, ConfigCommandError> {
                let models = client.list_models().await?;
                let (result, config) = set_advisor(client, advisor).await?;
                let choices = advisor_choices(&config, &models, result.terminal.language());
                Ok(Event::AdvisorSaved(result, choices))
            })()
            .await
        }
        Command::SetMemories(edit) => set_memories(client, edit).await.map(Event::Updated),
        Command::SetIssues(edit) => set_issue_settings(client, edit).await.map(Event::Updated),
        Command::SetGit(edit) => set_git_settings(client, edit).await.map(Event::Updated),
        Command::Connection(request) => {
            let id = request.id.clone();
            let result = execute_connection(client, request).await;
            return Ok(Event::Connection(super::provider::Reply { id, result }));
        }
        Command::Subscription(provider, command) => Ok(Event::SubscriptionReply(
            provider,
            super::subscription::execute(client, provider, command).await,
        )),
        Command::OpenEditor => read_config_choices(client).await.map(Event::EditorOpened),
        Command::Edit(edit) => set_settings(client, edit).await.map(Event::Updated),
        Command::SetProviderApiKey(edit) => {
            set_provider_api_key(client, edit)
                .await
                .map(|update| Event::ApiKeySaved {
                    provider: update.provider,
                    choices: update.choices,
                    models: update.models,
                })
        }
    }
    .map_err(|error| error.to_string())
}

async fn select_advisor<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    selection: String,
) -> Result<ConfigEditResult, ConfigCommandError> {
    let config = client.read_config().await?;
    let terminal = super::TuiSettings::from_tui(&config.tui)
        .map_err(ConfigCommandError)?
        .terminal;
    let advisor = if selection == "clear" {
        None
    } else if selection == "off" {
        config.advisor.map(|mut advisor| {
            advisor.enabled = false;
            advisor
        })
    } else {
        let models = client.list_models().await?;
        let model = models
            .models
            .iter()
            .find(|entry| format!("{}/{}", entry.model.provider, entry.model.model) == selection)
            .map(|entry| entry.model.clone())
            .ok_or_else(|| {
                ConfigCommandError(format!(
                    "{}: {selection}",
                    nls::text(terminal.language(), Message::ConfigAdvisorModelUnavailable)
                ))
            })?;
        let mut advisor = config
            .advisor
            .filter(|advisor| advisor.model.as_ref() == Some(&model))
            .unwrap_or_else(|| ash_protocol::AdvisorConfig::new(model));
        advisor.enabled = true;
        Some(advisor)
    };
    set_advisor(client, advisor).await.map(|(result, _)| result)
}

async fn set_advisor<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    advisor: Option<ash_protocol::AdvisorConfig>,
) -> Result<
    (
        ConfigEditResult,
        ash_app_server_protocol::protocol::config::ConfigReadResult,
    ),
    ConfigCommandError,
> {
    let config = client.read_config().await?;
    client
        .update_config(ConfigUpdateParams {
            execution: ash_protocol::Patch::Missing,
            trace: Patch::Missing,
            context: ash_protocol::Patch::Missing,
            command_id: new_command_id("advisor-config"),
            expected_revision: config.revision,
            advisor: advisor.map(Patch::Value).unwrap_or(Patch::Null),
            time_context: Patch::Missing,
            features: Patch::Missing,
            model: Patch::Missing,
            model_reasoning_effort: Patch::Missing,
            thread_title_model: Patch::Missing,
            thread_recap_model: Patch::Missing,
            thread_recap_enabled: Patch::Missing,
            code_review_model: Patch::Missing,
            commit_message_model: Patch::Missing,
            commit_message_enabled: Patch::Missing,
            commit_message_instructions: Patch::Missing,
            approval_review_model: Patch::Missing,
            tool_mode: Patch::Missing,
            grep_backend: Patch::Missing,
            git: Patch::Missing,
            gui: Patch::Missing,
            tui: Patch::Missing,
        })
        .await?;
    let config = client.read_config().await?;
    let settings = super::TuiSettings::from_tui(&config.tui).map_err(ConfigCommandError)?;
    let terminal = settings.terminal;
    let status_line = settings.status_line;
    let providers = client.list_providers().await?;
    let result = ConfigEditResult {
        terminal,
        status_line: status_line.clone(),
        choices: config_choices(&config, &providers, terminal, status_line),
    };
    Ok((result, config))
}

async fn set_memories<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    edit: ConfigEdit,
) -> Result<ConfigEditResult, ConfigCommandError> {
    let overrides = edit
        .server_config
        .features
        .iter()
        .filter(|state| {
            state.source == features::FeatureSource::User
                || state.feature == features::Feature::Memories
        })
        .map(|state| (state.feature, state.enabled))
        .collect();
    client
        .update_config(ConfigUpdateParams {
            execution: ash_protocol::Patch::Missing,
            trace: Patch::Missing,
            context: ash_protocol::Patch::Missing,
            advisor: Default::default(),
            features: Patch::Value(overrides),
            command_id: new_command_id("memories-config"),
            expected_revision: edit.server_config.revision,
            time_context: Patch::Missing,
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
            tui: Patch::Missing,
        })
        .await?;
    let config = client.read_config().await?;
    let settings = super::TuiSettings::from_tui(&config.tui).map_err(ConfigCommandError)?;
    let terminal = settings.terminal;
    let status_line = settings.status_line;
    Ok(ConfigEditResult {
        terminal,
        status_line: status_line.clone(),
        choices: config_choices(&config, &edit.providers, terminal, status_line),
    })
}

async fn set_issue_settings<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    edit: super::IssueConfigEdit,
) -> Result<ConfigEditResult, ConfigCommandError> {
    client
        .configure_issues(
            ash_app_server_protocol::protocol::issues::IssueConfigureParams {
                command_id: new_command_id("issues-config"),
                expected_revision: edit.expected_revision,
                config: edit.config,
            },
        )
        .await?;
    let config = client.read_config().await?;
    let settings = super::TuiSettings::from_tui(&config.tui).map_err(ConfigCommandError)?;
    let terminal = settings.terminal;
    let status_line = settings.status_line;
    let providers = client.list_providers().await?;
    Ok(ConfigEditResult {
        terminal,
        status_line: status_line.clone(),
        choices: config_choices(&config, &providers, terminal, status_line),
    })
}

async fn set_git_settings<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    edit: ConfigEdit,
) -> Result<ConfigEditResult, ConfigCommandError> {
    client
        .update_config(ConfigUpdateParams {
            execution: ash_protocol::Patch::Missing,
            trace: Patch::Missing,
            context: ash_protocol::Patch::Missing,
            advisor: Patch::Missing,
            time_context: Patch::Missing,
            features: Patch::Missing,
            command_id: new_command_id("git-config"),
            expected_revision: edit.server_config.revision,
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
            git: Patch::Value(edit.server_config.git),
            gui: Patch::Missing,
            tui: Patch::Missing,
        })
        .await?;
    let config = client.read_config().await?;
    let settings = super::TuiSettings::from_tui(&config.tui).map_err(ConfigCommandError)?;
    let terminal = settings.terminal;
    let status_line = settings.status_line;
    Ok(ConfigEditResult {
        terminal,
        status_line: status_line.clone(),
        choices: config_choices(&config, &edit.providers, terminal, status_line),
    })
}

async fn execute_connection<T: JsonRpcTransport>(
    client: &mut AppServerClient<T>,
    mut request: super::provider::Request,
) -> Result<(ConfigChoices, Option<Result<Vec<String>, String>>), String> {
    let provider = request.config.provider.clone();
    let connection = request.config.connection.clone();
    if matches!(request.operation, super::provider::Operation::Test) {
        use ash_app_server_protocol::protocol::provider::ProviderProbeResult;
        let model = request.model.clone();
        let key = request.key.map(|key| key.into_parts().1);
        let result = match client
            .probe_provider(request.config, key, model)
            .await
            .map_err(|error| error.to_string())?
        {
            ProviderProbeResult::Passed
                if request.operation == super::provider::Operation::Test =>
            {
                Ok(Vec::new())
            }
            ProviderProbeResult::Failed { message } => Err(message),
            _ => Err("Unexpected endpoint test response".into()),
        };
        return Ok((
            read_config_choices(client)
                .await
                .map_err(|error| error.to_string())?,
            Some(result),
        ));
    }
    if request.operation == super::provider::Operation::Remove {
        client
            .remove_provider(
                ash_app_server_protocol::protocol::config::ProviderRemoveParams {
                    command_id: request.id,
                    expected_revision: request.revision,
                    connection: connection.clone(),
                },
            )
            .await
            .map_err(|error| error.to_string())?;
        crate::models::remove_provider_pins(client, &provider).await?;
        return Ok((
            read_config_choices(client)
                .await
                .map_err(|error| error.to_string())?,
            None,
        ));
    }

    let current = client
        .read_config()
        .await
        .map_err(|error| error.to_string())?;
    if let Some(custom) = &mut request.config.custom {
        if let Some(saved) = current
            .connections
            .get(&connection)
            .and_then(|config| config.custom.as_ref())
        {
            custom.order = saved.order;
        }
    }

    if request.operation == super::provider::Operation::Save
        && (current.connections.get(&connection) != Some(&request.config)
            || current.model.is_none())
    {
        client
            .configure_provider(
                ash_app_server_protocol::protocol::config::ProviderConfigureParams {
                    command_id: request.id,
                    expected_revision: request.revision,
                    config: request.config,
                },
            )
            .await
            .map_err(|error| error.to_string())?;
    }
    if let Some(key) = request
        .key
        .filter(|_| request.operation == super::provider::Operation::Save)
    {
        let (provider, key) = key.into_parts();
        client
            .set_provider_api_key(ProviderApiKeySetRequest::new(provider, key))
            .await
            .map_err(|error| format!("Provider settings saved; API key was not saved: {error}"))?;
    }

    Ok((
        read_config_choices(client)
            .await
            .map_err(|error| format!("Saved; could not refresh provider settings: {error}"))?,
        None,
    ))
}

pub(crate) async fn read_config_choices<T>(
    client: &mut AppServerClient<T>,
) -> Result<ConfigChoices, ConfigCommandError>
where
    T: JsonRpcTransport,
{
    let server_config = client.read_config().await?;
    let settings = super::TuiSettings::from_tui(&server_config.tui).map_err(ConfigCommandError)?;
    let terminal = settings.terminal;
    let status_line = settings.status_line;
    let providers = client.list_providers().await?;
    Ok(config_choices(
        &server_config,
        &providers,
        terminal,
        status_line,
    ))
}

pub(crate) async fn set_provider_api_key<T>(
    client: &mut AppServerClient<T>,
    edit: ProviderApiKeyEdit,
) -> Result<ProviderApiKeyUpdate, ConfigCommandError>
where
    T: JsonRpcTransport,
{
    let (provider, api_key) = edit.into_parts();
    client
        .set_provider_api_key(ProviderApiKeySetRequest::new(provider.clone(), api_key))
        .await?;
    let models = Some({
        client
            .list_provider_models(provider.clone())
            .await
            .map(|result| match result {
                ProviderModelsListResult::Models { models } => Ok(models.len()),
                ProviderModelsListResult::Empty => Ok(0),
                ProviderModelsListResult::Failed { failure } => Err(format!("{:?}", failure.code)),
            })
            .unwrap_or_else(|error| Err(error.to_string()))
    });
    let choices = read_config_choices(client).await?;
    Ok(ProviderApiKeyUpdate {
        provider,
        choices,
        models,
    })
}

pub(crate) async fn set_settings<T>(
    client: &mut AppServerClient<T>,
    edit: ConfigEdit,
) -> Result<ConfigEditResult, ConfigCommandError>
where
    T: JsonRpcTransport,
{
    let tui = edit
        .terminal
        .write_to_tui(&edit.server_config.tui)
        .map_err(ConfigCommandError)?;
    let tui = edit.status_line.write_to_tui(&tui);
    super::TuiSettings::from_tui(&tui).map_err(ConfigCommandError)?;
    client
        .update_config(ConfigUpdateParams {
            execution: ash_protocol::Patch::Missing,
            trace: Patch::Missing,
            context: ash_protocol::Patch::Missing,
            advisor: Default::default(),
            time_context: Default::default(),
            features: Default::default(),
            command_id: new_command_id("tui"),
            expected_revision: edit.server_config.revision,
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
        .await?;
    let config = client.read_config().await?;
    let settings = super::TuiSettings::from_tui(&config.tui).map_err(ConfigCommandError)?;
    let terminal = settings.terminal;
    let status_line = settings.status_line;
    Ok(ConfigEditResult {
        terminal,
        status_line: status_line.clone(),
        choices: config_choices(&config, &edit.providers, terminal, status_line),
    })
}

#[derive(Debug)]
pub(crate) struct ConfigCommandError(String);

impl fmt::Display for ConfigCommandError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl From<ClientError> for ConfigCommandError {
    fn from(error: ClientError) -> Self {
        Self(error.to_string())
    }
}

#[cfg(test)]
#[path = "request_tests.rs"]
mod tests;

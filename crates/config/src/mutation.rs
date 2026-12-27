use crate::{ConfigError, PreferencesUpdate, UserConfigCommand, UserConfigDocument};
use ash_protocol::Patch;
use model_provider_info::STATIC_MODEL_CATALOG;

pub(crate) fn apply_command(
    document: &mut UserConfigDocument,
    command: &UserConfigCommand,
) -> Result<(), ConfigError> {
    match command {
        UserConfigCommand::SetHttpCompatibilityMode { mode } => document.network.http_mode = *mode,
        UserConfigCommand::ConfigureIssues { config } => document.issues = config.clone(),
        UserConfigCommand::UpdatePreferences(update) => apply_preferences(document, update),
        UserConfigCommand::ConfigureConnection { connection, config }
        | UserConfigCommand::SaveConnection { connection, config } => {
            if &config.connection != connection {
                return Err(ConfigError(
                    "connection command identity does not match its configuration".into(),
                ));
            }
            config
                .validate_static()
                .map_err(|error| ConfigError(error.to_string()))?;
            let mut config = config.clone();
            if let Some(custom) = &mut config.custom {
                custom.order = match document
                    .connections
                    .get(connection)
                    .and_then(|entry| entry.custom.as_ref())
                {
                    Some(previous) => previous.order,
                    None => document
                        .connections
                        .values()
                        .filter_map(|entry| entry.custom.as_ref())
                        .map(|entry| entry.order)
                        .max()
                        .unwrap_or(0)
                        .checked_add(1)
                        .ok_or_else(|| ConfigError("connection order exhausted".into()))?,
                };
            }
            if document.agent.model.is_none()
                && matches!(command, UserConfigCommand::ConfigureConnection { .. })
            {
                let model = STATIC_MODEL_CATALOG
                    .iter()
                    .find(|model| model.provider_id == config.provider.as_str())
                    .map(|model| model.model_ref());
                document.agent.select_model(model);
            }
            document.connections.insert(connection.clone(), config);
        }
        UserConfigCommand::RemoveConnection { connection } => {
            document.connections.remove(connection);
        }
        UserConfigCommand::UpsertMcpServer { server } => {
            document
                .mcp
                .servers
                .insert(server.id.clone(), server.clone());
        }
        UserConfigCommand::RemoveMcpServer { server_id } => {
            document.mcp.servers.remove(server_id);
        }
        UserConfigCommand::SetMcpServerEnablement {
            server_id,
            enablement,
        } => {
            let server = document.mcp.servers.get_mut(server_id).ok_or_else(|| {
                ConfigError(format!("MCP server '{}' is not configured", server_id))
            })?;
            server.enablement = *enablement;
        }
        UserConfigCommand::AddSkillSource { source } => {
            document
                .skills
                .sources
                .insert(source.id.clone(), source.clone());
        }
        UserConfigCommand::RemoveSkillSource { source_id } => {
            document.skills.sources.remove(source_id);
        }
        UserConfigCommand::SetSkillSourceEnablement {
            source_id,
            enablement,
        } => {
            let source = document.skills.sources.get_mut(source_id).ok_or_else(|| {
                ConfigError(format!("Skill source '{}' is not configured", source_id))
            })?;
            source.enablement = *enablement;
        }
        UserConfigCommand::SetSkillEnablement {
            skill_id,
            enablement,
        } => {
            document.skills.set_skill_enablement(skill_id, *enablement);
        }
        UserConfigCommand::UpsertPluginRequest { request } => {
            document
                .plugins
                .requests
                .insert(request.plugin_id.clone(), request.clone());
        }
        UserConfigCommand::RemovePluginRequest { plugin_id } => {
            document.plugins.requests.remove(plugin_id);
        }
        UserConfigCommand::SetPluginRequestEnablement {
            plugin_id,
            enablement,
        } => {
            let request = document
                .plugins
                .requests
                .get_mut(plugin_id)
                .ok_or_else(|| ConfigError(format!("Plugin '{}' is not requested", plugin_id)))?;
            request.enablement = *enablement;
        }
        UserConfigCommand::UpsertHook { hook } => {
            document.hooks.hooks.insert(hook.id.clone(), hook.clone());
        }
        UserConfigCommand::RemoveHook { hook_id } => {
            if hook_id.builtin().is_some() {
                return Err(ConfigError(format!(
                    "Built-in Hook '{hook_id}' cannot be removed"
                )));
            }
            document.hooks.hooks.remove(hook_id);
        }
        UserConfigCommand::SetHookEnablement {
            hook_id,
            enablement,
        } => {
            document
                .hooks
                .set_global_hook_enablement(hook_id, *enablement)?;
        }
        UserConfigCommand::SetHookEventEnablement { event, enablement } => {
            document.hooks.set_event_enablement(*event, *enablement)?;
        }
        UserConfigCommand::ConfigureLanguageServer { server_id, config } => {
            config.validate()?;
            document
                .language_servers
                .servers
                .insert(server_id.clone(), config.clone());
        }
        UserConfigCommand::SetLanguageServersEnabled { enabled } => {
            document.language_servers.enabled = *enabled;
        }
        UserConfigCommand::SetWorktreeLanguageServersEnabled { enabled } => {
            document.language_servers.worktrees_enabled = *enabled;
        }
        UserConfigCommand::SetProjectLanguageServersEnabled {
            dir,
            server_id,
            enabled,
        } => {
            let projects = &mut document.language_servers.projects;
            let project = projects.entry(dir.clone()).or_default();
            match server_id {
                Some(id) if *enabled => {
                    project.disabled_servers.remove(id);
                }
                Some(id) => {
                    project.disabled_servers.insert(id.clone());
                }
                None => project.disabled = !enabled,
            }
            if !project.disabled && project.disabled_servers.is_empty() {
                projects.remove(dir);
            }
        }
        UserConfigCommand::RemoveLanguageServerConfiguration { server_id } => {
            document.language_servers.servers.remove(server_id);
        }
        UserConfigCommand::ConfigureToolSearch { config } => {
            document.tool_search = config.clone();
        }
        UserConfigCommand::AuthorizeCommitMessageEgress { dir, model } => {
            if let (Some(configured), Some(requested)) =
                (&document.agent.commit_message_model, model)
                && configured != requested
            {
                return Err(ConfigError(
                    "authorization model does not match the commit-message override".into(),
                ));
            }
            document
                .commit_messages
                .authorize(
                    dir.clone(),
                    document
                        .agent
                        .commit_message_model
                        .as_ref()
                        .or(model.as_ref()),
                    &crate::ResolvedConfig::from(&*document).providers,
                )
                .map_err(|message| ConfigError(message.into()))?;
        }
        UserConfigCommand::RevokeCommitMessageEgress { dir } => {
            document.commit_messages.revoke(dir);
        }
        UserConfigCommand::SetDirectoryGrant {
            dir,
            permissions,
            display_path,
        } => {
            document
                .directory_grants
                .entries
                .insert(dir.clone(), permissions.clone());
            if let Some(display_path) = display_path {
                document
                    .directory_grants
                    .paths
                    .insert(dir.clone(), display_path.clone());
            }
        }
        UserConfigCommand::ForgetDirectoryGrant { dir } => {
            document.directory_grants.entries.remove(dir);
            document.directory_grants.paths.remove(dir);
        }
        UserConfigCommand::UpsertExecPolicyRule { rule } => {
            document.exec_policy.upsert(rule.clone());
        }
        UserConfigCommand::RemoveExecPolicyRule { rule_id } => {
            if !document.exec_policy.remove(rule_id) {
                return Err(ConfigError(format!(
                    "execution-policy rule '{}' is not configured",
                    rule_id.as_str()
                )));
            }
        }
    }
    Ok(())
}

fn apply_preferences(document: &mut UserConfigDocument, update: &PreferencesUpdate) {
    match &update.execution {
        Patch::Missing => {}
        Patch::Null => document.agent.execution = crate::ExecutionConfig::default(),
        Patch::Value(execution) => document.agent.execution = *execution,
    }
    match &update.trace {
        Patch::Missing => {}
        // Reset stays disabled instead of falling back to a launch environment value.
        Patch::Null => document.agent.trace = Some(crate::TraceConfig::default()),
        Patch::Value(trace) => document.agent.trace = Some(trace.clone()),
    }
    match &update.features {
        Patch::Missing => {}
        Patch::Null => document.features.clear(),
        Patch::Value(values) => document.features = values.clone(),
    }
    match &update.model {
        Patch::Missing => {}
        Patch::Null => document.agent.select_model(None),
        Patch::Value(model) => document.agent.select_model(Some(model.clone())),
    }
    match &update.model_reasoning_effort {
        Patch::Missing => {}
        Patch::Null => document.agent.model_reasoning_effort = None,
        Patch::Value(effort) => document.agent.model_reasoning_effort = Some(*effort),
    }
    match &update.approval_review_model {
        Patch::Missing => {}
        Patch::Null => {
            document.agent.approval_review_model = crate::ApprovalReviewModelSelection::Automatic;
        }
        Patch::Value(selection) => {
            document.agent.approval_review_model = selection.clone();
        }
    }
    match &update.advisor {
        Patch::Missing => {}
        Patch::Null => document.agent.advisor = None,
        Patch::Value(advisor) => document.agent.advisor = Some(advisor.clone()),
    }
    match &update.thread_title_model {
        Patch::Missing => {}
        Patch::Null => document.agent.thread_title_model = None,
        Patch::Value(model) => document.agent.thread_title_model = Some(model.clone()),
    }
    match update.thread_recap_enabled {
        Patch::Missing => {}
        Patch::Null => document.agent.thread_recap_enabled = false,
        Patch::Value(enabled) => document.agent.thread_recap_enabled = enabled,
    }
    match &update.thread_recap_model {
        Patch::Missing => {}
        Patch::Null => document.agent.thread_recap_model = None,
        Patch::Value(model) => document.agent.thread_recap_model = Some(model.clone()),
    }
    match &update.code_review_model {
        Patch::Missing => {}
        Patch::Null => document.agent.code_review_model = None,
        Patch::Value(model) => document.agent.code_review_model = Some(model.clone()),
    }
    match update.commit_message_enabled {
        Patch::Missing => {}
        Patch::Null => document.agent.commit_message_enabled = false,
        Patch::Value(enabled) => document.agent.commit_message_enabled = enabled,
    }
    match &update.commit_message_instructions {
        Patch::Missing => {}
        Patch::Null => document.agent.commit_message_instructions.clear(),
        Patch::Value(instructions) => {
            document
                .agent
                .commit_message_instructions
                .clone_from(instructions);
        }
    }
    match &update.commit_message_model {
        Patch::Missing => {}
        Patch::Null => {
            if document.agent.commit_message_model.take().is_some() {
                document.commit_messages.revoke_all();
            }
        }
        Patch::Value(model) => {
            if document.agent.commit_message_model.as_ref() != Some(model) {
                document.agent.commit_message_model = Some(model.clone());
                document.commit_messages.revoke_all();
            }
        }
    }
    match &update.tool_mode {
        Patch::Missing => {}
        Patch::Null => document.agent.tool_mode = ash_protocol::ToolMode::Direct,
        Patch::Value(tool_mode) => document.agent.tool_mode = *tool_mode,
    }
    match &update.grep_backend {
        Patch::Missing => {}
        Patch::Null => document.grep.backend = crate::GrepBackend::default(),
        Patch::Value(backend) => document.grep.backend = *backend,
    }
    match &update.git {
        Patch::Missing => {}
        Patch::Null => document.git = None,
        Patch::Value(git) => document.git = Some(*git),
    }
    match &update.time_context {
        Patch::Missing => {}
        Patch::Null => document.agent.time_context = crate::TimeContextConfig::default(),
        Patch::Value(config) => document.agent.time_context = config.clone(),
    }
    match &update.context {
        Patch::Missing => {}
        Patch::Null => document.agent.context = Default::default(),
        Patch::Value(policy) => document.agent.context = policy.clone(),
    }
    if let Some(worktrees) = &update.worktrees {
        worktrees.write_to(&mut document.desktop);
    }
    match &update.gui {
        Patch::Missing => {}
        Patch::Null => document.gui.clear(),
        Patch::Value(gui) => document.gui = gui.clone(),
    }
    match &update.tui {
        Patch::Missing => {}
        Patch::Null => document.tui.clear(),
        Patch::Value(tui) => document.tui = tui.clone(),
    }
}

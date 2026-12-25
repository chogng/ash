use super::RpcError;
use super::config_operations::config_command_result;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::config::HookActionDto;
use ash_app_server_protocol::protocol::config::HookConfigDto;
use ash_app_server_protocol::protocol::config::HookEnablementDto;
use ash_app_server_protocol::protocol::config::HookEnablementTarget;
use ash_app_server_protocol::protocol::config::HookEventDto;
use ash_app_server_protocol::protocol::config::HookEventSetEnablementParams;
use ash_app_server_protocol::protocol::config::HookMatcherDto;
use ash_app_server_protocol::protocol::config::HookRemoveParams;
use ash_app_server_protocol::protocol::config::HookSetEnablementParams;
use ash_app_server_protocol::protocol::config::HookUpsertParams;
use ash_app_server_protocol::protocol::config::PluginRequestDto;
use ash_app_server_protocol::protocol::config::PluginRequestEnablementDto;
use ash_app_server_protocol::protocol::config::PluginRequestRemoveParams;
use ash_app_server_protocol::protocol::config::PluginRequestSetEnablementParams;
use ash_app_server_protocol::protocol::config::PluginRequestUpsertParams;
use ash_app_server_protocol::protocol::config::ProjectHookEventSetEnablementParams;
use ash_app_server_protocol::protocol::config::ProjectHookSetEnablementParams;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_config::ConfigCommandRequest;
use ash_config::ConfigRevision;
use ash_config::HookAction;
use ash_config::HookConfig;
use ash_config::HookEnablement;
use ash_config::HookEvent;
use ash_config::HookId;
use ash_config::HookMatcher;
use ash_config::PROJECT_HOOKS_PATH;
use ash_config::PluginPackageId;
use ash_config::PluginRequest;
use ash_config::PluginRequestEnablement;
use ash_config::PluginVersion;
use ash_config::ProjectHookDocument;
use ash_config::UserConfigCommand;
use ash_file_access::DirId;
use ash_file_access::Grant;
use ash_file_access::PathOperation;
use ash_file_access::Permission;
use ash_file_system::FileSystem;
use ash_file_system::FileSystemError;
use ash_file_system::FileWriteCondition;
use ash_file_system::LocalFileSystem;
use ash_file_system::file_revision;
use ash_protocol::SessionId;
use serde_json::Value;
use std::path::Path;

/// Coordinates the existing owners needed by the extension configuration adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait ExtensionConfigRequestProcessorContext: Send + Sync {
    async fn hook_session_grants(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<Grant>, super::environment_runtime::EnvironmentRuntimeError>;
    fn project_hooks_changed(&self, dir: &ash_file_access::Dir);
}

pub(super) struct ExtensionConfigRequestProcessor<
    'ctx,
    C: ExtensionConfigRequestProcessorContext + ?Sized,
> {
    context: &'ctx C,
    config: &'ctx Option<super::Arc<super::ConfigStore>>,
}

impl<'ctx, C: ExtensionConfigRequestProcessorContext + ?Sized>
    ExtensionConfigRequestProcessor<'ctx, C>
{
    pub(super) fn new(
        context: &'ctx C,
        config: &'ctx Option<super::Arc<super::ConfigStore>>,
    ) -> Self {
        Self { context, config }
    }
}

impl<'ctx, C: ExtensionConfigRequestProcessorContext + ?Sized>
    ExtensionConfigRequestProcessor<'ctx, C>
{
    pub(super) async fn plugin_request_upsert(&self, params: &Value) -> Result<Value, RpcError> {
        let params: PluginRequestUpsertParams = decode(params)?;
        let request = plugin_request_from_dto(params.request)?;
        let outcome = self
            .config_store()?
            .apply_async(ConfigCommandRequest {
                command_id: params.command_id,
                expected_revision: ConfigRevision::new(params.expected_revision),
                command: UserConfigCommand::UpsertPluginRequest { request },
            })
            .await?;
        result(&config_command_result(outcome))
    }

    pub(super) async fn plugin_request_remove(&self, params: &Value) -> Result<Value, RpcError> {
        let params: PluginRequestRemoveParams = decode(params)?;
        let plugin_id = PluginPackageId::new(params.plugin_id).map_err(invalid_params)?;
        let outcome = self
            .config_store()?
            .apply_async(ConfigCommandRequest {
                command_id: params.command_id,
                expected_revision: ConfigRevision::new(params.expected_revision),
                command: UserConfigCommand::RemovePluginRequest { plugin_id },
            })
            .await?;
        result(&config_command_result(outcome))
    }

    pub(super) async fn plugin_request_set_enablement(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: PluginRequestSetEnablementParams = decode(params)?;
        let plugin_id = PluginPackageId::new(params.plugin_id).map_err(invalid_params)?;
        let outcome = self
            .config_store()?
            .apply_async(ConfigCommandRequest {
                command_id: params.command_id,
                expected_revision: ConfigRevision::new(params.expected_revision),
                command: UserConfigCommand::SetPluginRequestEnablement {
                    plugin_id,
                    enablement: plugin_enablement_from_dto(params.enablement),
                },
            })
            .await?;
        result(&config_command_result(outcome))
    }

    pub(super) async fn hook_list(&self, params: &Value) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::config::HookListParams;
        use ash_app_server_protocol::protocol::config::HookListResult;
        use ash_app_server_protocol::protocol::config::HookSourceDto;

        let params: HookListParams = decode(params)?;
        let store = self.config_store()?;
        let snapshot = store
            .read_snapshot_async()
            .await
            .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?;
        let mut sources = vec![HookSourceDto {
            namespace: "user".into(),
            config_path: store.hooks_path(),
            hooks: snapshot
                .values
                .hooks
                .hooks
                .values()
                .cloned()
                .chain(snapshot.values.hooks.builtin_declarations())
                .map(hook_config_dto)
                .collect(),
            paused_events: snapshot
                .values
                .hooks
                .paused_events
                .into_iter()
                .map(hook_event_dto)
                .collect(),
            enablement_target: Some(HookEnablementTarget::User {
                revision: snapshot.revision.get(),
            }),
        }];
        if let Some(session_id) = params.session_id {
            for grant in self.context.hook_session_grants(&session_id).await? {
                if !grant.permissions().allows(Permission::LoadConfig)
                    || !grant.permissions().allows(Permission::DiscoverHooks)
                {
                    continue;
                }
                let document = read_project_hook_document(&grant)?;
                let dir_id = grant.dir().id();
                let enablement_target = grant
                    .authorize(Permission::WriteFiles)
                    .ok()
                    .filter(|authorization| {
                        authorization
                            .path_policy()
                            .allows(Path::new(PROJECT_HOOKS_PATH), PathOperation::Write)
                    })
                    .map(|_| HookEnablementTarget::Project {
                        dir_id: dir_id.clone(),
                        revision: file_revision(document.source().as_bytes()),
                    });
                sources.push(HookSourceDto {
                    namespace: format!("dir:{dir_id}"),
                    config_path: document.path,
                    hooks: document
                        .hooks
                        .hooks
                        .into_values()
                        .map(hook_config_dto)
                        .collect(),
                    paused_events: document
                        .hooks
                        .paused_events
                        .into_iter()
                        .map(hook_event_dto)
                        .collect(),
                    enablement_target,
                });
            }
        }
        result(&HookListResult { sources })
    }

    pub(super) async fn hook_upsert(&self, params: &Value) -> Result<Value, RpcError> {
        let params: HookUpsertParams = decode(params)?;
        let hook = hook_config_from_dto(params.hook)?;
        let outcome = self
            .config_store()?
            .apply_async(ConfigCommandRequest {
                command_id: params.command_id,
                expected_revision: ConfigRevision::new(params.expected_revision),
                command: UserConfigCommand::UpsertHook { hook },
            })
            .await?;
        result(&config_command_result(outcome))
    }

    pub(super) async fn hook_remove(&self, params: &Value) -> Result<Value, RpcError> {
        let params: HookRemoveParams = decode(params)?;
        let hook_id = HookId::new(params.hook_id).map_err(invalid_params)?;
        let outcome = self
            .config_store()?
            .apply_async(ConfigCommandRequest {
                command_id: params.command_id,
                expected_revision: ConfigRevision::new(params.expected_revision),
                command: UserConfigCommand::RemoveHook { hook_id },
            })
            .await?;
        result(&config_command_result(outcome))
    }

    pub(super) async fn hook_set_enablement(&self, params: &Value) -> Result<Value, RpcError> {
        let params: HookSetEnablementParams = decode(params)?;
        let hook_id = HookId::new(params.hook_id).map_err(invalid_params)?;
        let outcome = self
            .config_store()?
            .apply_async(ConfigCommandRequest {
                command_id: params.command_id,
                expected_revision: ConfigRevision::new(params.expected_revision),
                command: UserConfigCommand::SetHookEnablement {
                    hook_id,
                    enablement: hook_enablement_from_dto(params.enablement),
                },
            })
            .await?;
        result(&config_command_result(outcome))
    }

    pub(super) async fn project_hook_set_enablement(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectHookSetEnablementParams = decode(params)?;
        let hook_id = HookId::new(params.hook_id).map_err(invalid_params)?;
        let enablement = hook_enablement_from_dto(params.enablement);
        self.edit_project_hooks(
            &params.session_id,
            params.dir_id,
            &params.expected_revision,
            |document| document.edit_enablement(&hook_id, enablement),
        )
        .await
    }

    pub(super) async fn hook_event_set_enablement(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: HookEventSetEnablementParams = decode(params)?;
        let outcome = self
            .config_store()?
            .apply_async(ConfigCommandRequest {
                command_id: params.command_id,
                expected_revision: ConfigRevision::new(params.expected_revision),
                command: UserConfigCommand::SetHookEventEnablement {
                    event: hook_event_from_dto(params.event),
                    enablement: hook_enablement_from_dto(params.enablement),
                },
            })
            .await?;
        result(&config_command_result(outcome))
    }

    pub(super) async fn project_hook_event_set_enablement(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: ProjectHookEventSetEnablementParams = decode(params)?;
        let event = hook_event_from_dto(params.event);
        let enablement = hook_enablement_from_dto(params.enablement);
        self.edit_project_hooks(
            &params.session_id,
            params.dir_id,
            &params.expected_revision,
            |document| document.edit_event_enablement(event, enablement),
        )
        .await
    }

    async fn edit_project_hooks(
        &self,
        session_id: &SessionId,
        dir_id: DirId,
        expected_revision: &str,
        edit: impl FnOnce(&ProjectHookDocument) -> Result<Option<String>, ash_config::ConfigError>,
    ) -> Result<Value, RpcError> {
        if expected_revision.len() != 64
            || !expected_revision
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(invalid_params("Invalid file revision"));
        }
        let grant = self
            .context
            .hook_session_grants(session_id)
            .await?
            .into_iter()
            .find(|grant| grant.dir().id() == dir_id)
            .ok_or_else(hook_permission_required)?;
        let authorization = grant
            .authorize(Permission::WriteFiles)
            .map_err(|_| hook_permission_required())?;
        let document = read_project_hook_document(&grant)?;
        let path = Path::new(PROJECT_HOOKS_PATH);
        if file_revision(document.source().as_bytes()) != expected_revision {
            return Err(FileSystemError::RevisionConflict(path.into()).into());
        }
        if let Some(updated) = edit(&document)? {
            LocalFileSystem::from_authorization(authorization)
                .write_file_with_condition(
                    path,
                    updated.as_bytes(),
                    document.source().len().max(updated.len()),
                    &FileWriteCondition::ExpectedRevision(expected_revision.into()),
                )
                .map_err(|error| match error {
                    FileSystemError::PermissionDenied(_) => hook_permission_required(),
                    FileSystemError::ReadLimitExceeded { .. } => {
                        FileSystemError::RevisionConflict(path.into()).into()
                    }
                    other => other.into(),
                })?;
            self.context.project_hooks_changed(grant.dir());
        }
        result(&())
    }

    fn config_store(&self) -> Result<std::sync::Arc<ash_config::ConfigStore>, RpcError> {
        self.config
            .clone()
            .ok_or_else(|| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))
    }
}

fn read_project_hook_document(grant: &Grant) -> Result<ProjectHookDocument, RpcError> {
    if !grant.permissions().allows(Permission::LoadConfig) {
        return Err(hook_permission_required());
    }
    let discovery = grant
        .authorize(Permission::DiscoverHooks)
        .map_err(|_| hook_permission_required())?;
    Ok(discovery
        .execute(
            grant.subject(),
            grant.dir(),
            Permission::DiscoverHooks,
            || ash_config::read_project_hooks(grant.dir()),
        )
        .map_err(|_| hook_permission_required())??)
}

fn hook_permission_required() -> RpcError {
    RpcError::new(-32073, AppServerErrorName::PermissionRequired)
}

pub(super) fn plugin_request_dto(request: PluginRequest) -> PluginRequestDto {
    PluginRequestDto {
        plugin_id: request.plugin_id.to_string(),
        version: request.version.to_string(),
        enablement: plugin_enablement_dto(request.enablement),
    }
}

fn plugin_request_from_dto(request: PluginRequestDto) -> Result<PluginRequest, RpcError> {
    Ok(PluginRequest {
        plugin_id: PluginPackageId::new(request.plugin_id).map_err(invalid_params)?,
        version: PluginVersion::new(request.version).map_err(invalid_params)?,
        enablement: plugin_enablement_from_dto(request.enablement),
    })
}

fn plugin_enablement_dto(enablement: PluginRequestEnablement) -> PluginRequestEnablementDto {
    match enablement {
        PluginRequestEnablement::Disabled => PluginRequestEnablementDto::Disabled,
        PluginRequestEnablement::Enabled => PluginRequestEnablementDto::Enabled,
    }
}

fn plugin_enablement_from_dto(enablement: PluginRequestEnablementDto) -> PluginRequestEnablement {
    match enablement {
        PluginRequestEnablementDto::Disabled => PluginRequestEnablement::Disabled,
        PluginRequestEnablementDto::Enabled => PluginRequestEnablement::Enabled,
    }
}

pub(super) fn hook_config_dto(hook: HookConfig) -> HookConfigDto {
    HookConfigDto {
        id: hook.id.to_string(),
        builtin: hook.id.builtin(),
        event: hook_event_dto(hook.event),
        matcher: HookMatcherDto {
            tool_names: hook.matcher.tool_names.into_iter().collect(),
        },
        action: hook_action_dto(hook.action),
        enablement: hook_enablement_dto(hook.enablement),
        claude_pre_tool_use: hook.claude_pre_tool_use,
    }
}

fn hook_config_from_dto(hook: HookConfigDto) -> Result<HookConfig, RpcError> {
    if hook.builtin.is_some() {
        return Err(invalid_params("Built-in Hooks can only change enablement"));
    }
    Ok(HookConfig {
        id: HookId::new(hook.id).map_err(invalid_params)?,
        event: hook_event_from_dto(hook.event),
        matcher: HookMatcher {
            tool_names: hook.matcher.tool_names.into_iter().collect(),
        },
        action: hook_action_from_dto(hook.action),
        enablement: hook_enablement_from_dto(hook.enablement),
        claude_pre_tool_use: hook.claude_pre_tool_use,
    })
}

fn hook_event_dto(event: HookEvent) -> HookEventDto {
    match event {
        HookEvent::PreToolUse => HookEventDto::PreToolUse,
        HookEvent::PostToolUse => HookEventDto::PostToolUse,
        HookEvent::PostToolUseFailure => HookEventDto::PostToolUseFailure,
        HookEvent::PostToolBatch => HookEventDto::PostToolBatch,
        HookEvent::PermissionDenied => HookEventDto::PermissionDenied,
        HookEvent::Notification => HookEventDto::Notification,
        HookEvent::UserPromptSubmit => HookEventDto::UserPromptSubmit,
        HookEvent::UserPromptExpansion => HookEventDto::UserPromptExpansion,
        HookEvent::SessionStart => HookEventDto::SessionStart,
        HookEvent::Stop => HookEventDto::Stop,
        HookEvent::StopFailure => HookEventDto::StopFailure,
        HookEvent::SubagentStart => HookEventDto::SubagentStart,
        HookEvent::SubagentStop => HookEventDto::SubagentStop,
        HookEvent::PreCompact => HookEventDto::PreCompact,
        HookEvent::PostCompact => HookEventDto::PostCompact,
        HookEvent::PreModelSwitch => HookEventDto::PreModelSwitch,
        HookEvent::PostModelSwitch => HookEventDto::PostModelSwitch,
        HookEvent::SessionEnd => HookEventDto::SessionEnd,
        HookEvent::PermissionRequest => HookEventDto::PermissionRequest,
        HookEvent::Setup => HookEventDto::Setup,
        HookEvent::TeammateIdle => HookEventDto::TeammateIdle,
        HookEvent::TaskCreated => HookEventDto::TaskCreated,
        HookEvent::TaskCompleted => HookEventDto::TaskCompleted,
        HookEvent::Elicitation => HookEventDto::Elicitation,
        HookEvent::ElicitationResult => HookEventDto::ElicitationResult,
        HookEvent::ConfigChange => HookEventDto::ConfigChange,
        HookEvent::InstructionsLoaded => HookEventDto::InstructionsLoaded,
        HookEvent::WorktreeCreate => HookEventDto::WorktreeCreate,
        HookEvent::WorktreeRemove => HookEventDto::WorktreeRemove,
        HookEvent::CwdChanged => HookEventDto::CwdChanged,
        HookEvent::FileChanged => HookEventDto::FileChanged,
        HookEvent::DirectoryAdded => HookEventDto::DirectoryAdded,
        HookEvent::MessageDisplay => HookEventDto::MessageDisplay,
        HookEvent::BeforeTool => HookEventDto::BeforeTool,
        HookEvent::AfterTool => HookEventDto::AfterTool,
        HookEvent::TurnCompleted => HookEventDto::TurnCompleted,
    }
}

fn hook_event_from_dto(event: HookEventDto) -> HookEvent {
    match event {
        HookEventDto::PreToolUse => HookEvent::PreToolUse,
        HookEventDto::PostToolUse => HookEvent::PostToolUse,
        HookEventDto::PostToolUseFailure => HookEvent::PostToolUseFailure,
        HookEventDto::PostToolBatch => HookEvent::PostToolBatch,
        HookEventDto::PermissionDenied => HookEvent::PermissionDenied,
        HookEventDto::Notification => HookEvent::Notification,
        HookEventDto::UserPromptSubmit => HookEvent::UserPromptSubmit,
        HookEventDto::UserPromptExpansion => HookEvent::UserPromptExpansion,
        HookEventDto::SessionStart => HookEvent::SessionStart,
        HookEventDto::Stop => HookEvent::Stop,
        HookEventDto::StopFailure => HookEvent::StopFailure,
        HookEventDto::SubagentStart => HookEvent::SubagentStart,
        HookEventDto::SubagentStop => HookEvent::SubagentStop,
        HookEventDto::PreCompact => HookEvent::PreCompact,
        HookEventDto::PostCompact => HookEvent::PostCompact,
        HookEventDto::PreModelSwitch => HookEvent::PreModelSwitch,
        HookEventDto::PostModelSwitch => HookEvent::PostModelSwitch,
        HookEventDto::SessionEnd => HookEvent::SessionEnd,
        HookEventDto::PermissionRequest => HookEvent::PermissionRequest,
        HookEventDto::Setup => HookEvent::Setup,
        HookEventDto::TeammateIdle => HookEvent::TeammateIdle,
        HookEventDto::TaskCreated => HookEvent::TaskCreated,
        HookEventDto::TaskCompleted => HookEvent::TaskCompleted,
        HookEventDto::Elicitation => HookEvent::Elicitation,
        HookEventDto::ElicitationResult => HookEvent::ElicitationResult,
        HookEventDto::ConfigChange => HookEvent::ConfigChange,
        HookEventDto::InstructionsLoaded => HookEvent::InstructionsLoaded,
        HookEventDto::WorktreeCreate => HookEvent::WorktreeCreate,
        HookEventDto::WorktreeRemove => HookEvent::WorktreeRemove,
        HookEventDto::CwdChanged => HookEvent::CwdChanged,
        HookEventDto::FileChanged => HookEvent::FileChanged,
        HookEventDto::DirectoryAdded => HookEvent::DirectoryAdded,
        HookEventDto::MessageDisplay => HookEvent::MessageDisplay,
        HookEventDto::BeforeTool => HookEvent::BeforeTool,
        HookEventDto::AfterTool => HookEvent::AfterTool,
        HookEventDto::TurnCompleted => HookEvent::TurnCompleted,
    }
}

fn hook_action_dto(action: HookAction) -> HookActionDto {
    match action {
        HookAction::Recipe { recipe, message } => HookActionDto::Recipe { recipe, message },
        HookAction::Runtime { runtime, args } => HookActionDto::Runtime { runtime, args },
        HookAction::Process { program, args } => HookActionDto::Process { program, args },
    }
}

fn hook_action_from_dto(action: HookActionDto) -> HookAction {
    match action {
        HookActionDto::Recipe { recipe, message } => HookAction::Recipe { recipe, message },
        HookActionDto::Runtime { runtime, args } => HookAction::Runtime { runtime, args },
        HookActionDto::Process { program, args } => HookAction::Process { program, args },
    }
}

fn hook_enablement_dto(enablement: HookEnablement) -> HookEnablementDto {
    match enablement {
        HookEnablement::Disabled => HookEnablementDto::Disabled,
        HookEnablement::Enabled => HookEnablementDto::Enabled,
    }
}

fn hook_enablement_from_dto(enablement: HookEnablementDto) -> HookEnablement {
    match enablement {
        HookEnablementDto::Disabled => HookEnablement::Disabled,
        HookEnablementDto::Enabled => HookEnablement::Enabled,
    }
}

fn invalid_params(_: impl std::fmt::Display) -> RpcError {
    RpcError::new(-32602, AppServerErrorName::InvalidParams)
}

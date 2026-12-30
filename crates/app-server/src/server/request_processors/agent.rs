use super::ConnectionState;
use super::RpcError;
use super::core_error;
use super::decode;
use super::result;
use super::session_operations::SessionDirectoryChange;
use ash_app_server_protocol::protocol::agent::AgentCapabilitiesReadResult;
use ash_app_server_protocol::protocol::agent::AgentToolCapabilityDto;
use ash_app_server_protocol::protocol::agent::AgentToolSourceGroupDto;
use ash_app_server_protocol::protocol::agent::AgentToolsReadResult;
use ash_app_server_protocol::protocol::agent::ToolExposureDto;
use ash_app_server_protocol::protocol::agent::ToolSourceDto;
use ash_app_server_protocol::protocol::app_tools::AppToolsCapability;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::goal::ThreadGoalClearParams;
use ash_app_server_protocol::protocol::goal::ThreadGoalClearResponse;
use ash_app_server_protocol::protocol::goal::ThreadGoalGetParams;
use ash_app_server_protocol::protocol::goal::ThreadGoalGetResponse;
use ash_app_server_protocol::protocol::goal::ThreadGoalSetParams;
use ash_app_server_protocol::protocol::goal::ThreadGoalSetResponse;

use ash_app_server_protocol::protocol::session::ActivityTitleParams;
use ash_app_server_protocol::protocol::session::ActivityTitleResult;
use ash_app_server_protocol::protocol::session::InlineQuestionParams;
use ash_app_server_protocol::protocol::session::MAX_THREAD_SNAPSHOT_TURNS;
use ash_app_server_protocol::protocol::session::RewriteCommandInterpretation;
use ash_app_server_protocol::protocol::session::SessionRequest;
use ash_app_server_protocol::protocol::session::SessionRequestParams;
use ash_app_server_protocol::protocol::session::SessionRequestResult;
use ash_app_server_protocol::protocol::session::SessionRewriteResult;
use ash_app_server_protocol::protocol::session::SessionStartTurnParams;
use ash_app_server_protocol::protocol::session::SessionThreadReadParams;
use ash_app_server_protocol::protocol::session::SessionThreadReadResult;
use ash_app_server_protocol::protocol::session::SessionThreadResult;
use ash_app_server_protocol::protocol::session::SessionThreadSubscribeParams;
use ash_app_server_protocol::protocol::session::SessionThreadSubscribeResult;
use ash_app_server_protocol::protocol::session::SessionThreadUnsubscribeParams;
use ash_app_server_protocol::protocol::session::ThreadHistoryBoundary;
use ash_app_server_protocol::protocol::session::ThreadSnapshotHistory;
use ash_app_server_protocol::protocol::session::ToolResultPreview;
use ash_app_server_protocol::protocol::session::ToolResultTextReadParams;
use ash_app_server_protocol::protocol::session::ToolResultTextReadResult;
use ash_app_server_protocol::protocol::turn::InputItem;
use ash_app_server_protocol::protocol::turn::TurnInteractionResolveResult;
use ash_app_server_protocol::protocol::turn::TurnInterruptResult;
use ash_app_server_protocol::protocol::turn::TurnStartResult;
use ash_app_server_protocol::protocol::turn::TurnSteerResult;
use ash_protocol::AgentRequestEnvelope;
use ash_protocol::ContentPart;
use ash_protocol::HookEvent;
use ash_protocol::ModelAccess;
use ash_protocol::Session;
use ash_protocol::ThreadArchiveReason;
use ash_protocol::ThreadItem;
use ash_protocol::ThreadStatus;
use ash_protocol::UserInput;
use ash_slash_commands::TaskSlashCommand;

use core_api::AgentRuntime;
use core_api::CreateBranchRequest;
use core_api::ForkThreadRequest;
use core_api::HookEventDecision;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use core_api::InterruptTurnRequest;
use core_api::ResolveTurnInteractionRequest;
use core_api::RewindThreadRequest;
use core_api::SequenceExpectation;
use core_api::ShellTurnInvocation;
use core_api::SteerTurnRequest;
use core_api::ThreadView;
use core_api::TurnView;
use serde_json::Value;

pub(super) enum TurnInstructionSelection {
    Agent,
    TaskCommand,
    Review,
    Setup(ash_protocol::TurnInstructions),
    Workflow(workflows::Command),
}

const INIT_PROMPT_ID: &str = "instructions/init";

fn init_prompt() -> ash_protocol::TurnInstructions {
    ash_protocol::TurnInstructions::new(
        "app-server",
        INIT_PROMPT_ID,
        "instructions-init-v1",
        format!(
            "{}\n\n<always-on-template>\n{}\n</always-on-template>",
            include_str!("../../../templates/instructions/init.md").trim(),
            ash_instructions::STARTER_ALWAYS_ON_TEMPLATE.trim()
        ),
    )
    .expect("built-in Ash initialization prompt is valid")
}

pub(super) fn check_local_attachments(
    connection: &ConnectionState,
    input: &[InputItem],
) -> Result<(), RpcError> {
    if connection.authority != super::ConnectionAuthority::ProductHost
        && input
            .iter()
            .any(|item| matches!(item, InputItem::LocalAttachment { .. }))
    {
        return Err(RpcError::new(
            -32073,
            AppServerErrorName::PermissionRequired,
        ));
    }
    Ok(())
}

fn product_command(input: &[UserInput]) -> Option<&str> {
    input
        .iter()
        .find_map(|item| match item {
            UserInput::Text { text } => Some(text),
            _ => None,
        })
        .and_then(|text| text.split_whitespace().next())
}

pub(super) fn resolve_task_command(
    input: &[UserInput],
    interpretation: ash_protocol::CommandInterpretation,
) -> Option<ash_protocol::TaskExecution> {
    if !interpretation.is_product() {
        return None;
    }
    let command = TaskSlashCommand::parse(product_command(input)?)?;
    Some(match command {
        TaskSlashCommand::Ask => ash_protocol::TaskExecution::Ask,
        TaskSlashCommand::Plan => ash_protocol::TaskExecution::Plan,
        TaskSlashCommand::Debug => ash_protocol::TaskExecution::Debug,
        TaskSlashCommand::Swarm => ash_protocol::TaskExecution::Swarm,
    })
}

pub(super) struct WindowToolCapabilities {
    pub(super) application: Option<AppToolsCapability>,
    pub(super) browser: bool,
}

pub(super) struct SessionMutation {
    pub(super) command_id: ash_protocol::CommandId,
    pub(super) session_id: ash_protocol::SessionId,
}

pub(super) struct ThreadMutation {
    pub(super) window: Option<ash_protocol::WorkbenchWindow>,
    pub(super) connection_id: Option<u64>,
    pub(super) ide_window_id: Option<String>,
    pub(super) command_id: ash_protocol::CommandId,
    pub(super) session_id: ash_protocol::SessionId,
    pub(super) expected_sequence: u64,
}

struct RewriteSessionMutation {
    parent_thread_id: ash_protocol::ThreadId,
    before_turn_id: ash_protocol::TurnId,
    title: String,
    command_interpretation: Option<RewriteCommandInterpretation>,
    tool_mode: Option<ash_protocol::ToolMode>,
    input: Vec<InputItem>,
}

fn rewrite_source_turn<'a>(
    thread: &'a ThreadView,
    before_turn_id: &ash_protocol::TurnId,
) -> Result<&'a TurnView, RpcError> {
    thread
        .turns
        .iter()
        .find(|turn| &turn.turn_id == before_turn_id)
        .ok_or_else(|| core_error(core_api::CoreError::NotFound(before_turn_id.to_string())))
}

pub(super) enum TurnToolModeSelection {
    ConfiguredDefault,
    Explicit(ash_protocol::ToolMode),
}

pub(super) enum TurnModelSelection {
    Current,
    Auto,
    Explicit(ash_protocol::ModelRef),
}

impl TurnModelSelection {
    pub(super) fn from_request(
        model: Option<ash_protocol::ModelRef>,
        routing: Option<ash_protocol::ModelRoutingMode>,
    ) -> Result<Self, RpcError> {
        match (model, routing) {
            (Some(_), Some(_)) => Err(RpcError::new(-32602, AppServerErrorName::InvalidParams)),
            (Some(model), None) => Ok(Self::Explicit(model)),
            (None, Some(ash_protocol::ModelRoutingMode::Auto)) => Ok(Self::Auto),
            (None, None) => Ok(Self::Current),
        }
    }
}

enum RewritePhase {
    Rewind,
    Start,
}

impl RewritePhase {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Rewind => "rewind",
            Self::Start => "start",
        }
    }
}

/// Coordinates the existing owners needed by the agent adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait AgentRequestProcessorContext: Send + Sync {
    fn session_environments(&self) -> &crate::session_environment::SessionEnvironments;
    fn set_recap_presence(
        &self,
        connection: u64,
        thread: ash_protocol::ThreadId,
        surface: String,
        focused: Option<bool>,
    );
    async fn generate_activity_title(
        &self,
        thread: &ThreadView,
        params: &ActivityTitleParams,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Option<ActivityTitleResult>;

    async fn generate_recap(
        &self,
        thread: &ash_protocol::ThreadId,
    ) -> Result<String, core_api::CoreError>;

    async fn read_host_context(
        &self,
        owner: u64,
        resource: &ash_app_server_protocol::protocol::host_resource::HostResourceRef,
    ) -> Result<String, super::RpcError>;

    async fn submit_bound_turn_with_ide(
        &self,
        thread: &ash_protocol::ThreadId,
        request: core_api::SubmitTurnRequest,
        connection: Option<u64>,
        document_mode: crate::client_host::TextDocumentMode,
        expected_ide: Option<&str>,
        precondition: Option<&thread_store::ThreadEventPrecondition>,
    ) -> Result<core_api::TurnReceipt, core_api::CoreError>;
    async fn resolve_turn_approval_mode(
        &self,
        session_id: &ash_protocol::SessionId,
        requested: Option<ash_protocol::ApprovalMode>,
    ) -> Result<ash_protocol::ApprovalMode, RpcError>;
    fn agent_runtime(&self) -> impl core_api::AgentRuntime + '_;
    fn resolve_code_review_agent(
        &self,
    ) -> Result<ash_protocol::AgentConfiguration, core_api::CoreError>;
    async fn change_session_directory_request(
        &self,
        mutation: SessionMutation,
        change: SessionDirectoryChange,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, RpcError>;
    async fn archive_session_request(
        &self,
        mutation: super::operations::SessionMutation,
        reason: ThreadArchiveReason,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError>;
    fn attach_instruction(
        &self,
        session_id: &ash_protocol::SessionId,
        path: &str,
    ) -> Result<ash_protocol::UserInput, super::RpcError>;
    async fn cancel_lost_dynamic_tool_owners(
        &self,
        requests: Vec<ash_protocol::AgentRequestEnvelope>,
    );
    async fn delete_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_protocol::SessionId, super::RpcError>;
    async fn emit_hook_event(
        &self,
        request: &core_api::HookEventRequest,
    ) -> Result<core_api::HookEventDecision, super::RpcError>;
    async fn fork_session_request(
        &self,
        mutation: super::operations::SessionMutation,
        parent_thread_id: ash_protocol::ThreadId,
        title: String,
        comparison: Option<ash_app_server_protocol::protocol::session::ComparisonForkParams>,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionThreadResult, super::RpcError>;
    async fn resolve_project_bot(
        &self,
        project_id: &ash_protocol::ProjectId,
        session_id: &ash_protocol::SessionId,
        member_id: &ash_protocol::AgentId,
    ) -> Result<Option<ash_protocol::AgentConfiguration>, RpcError>;
    fn local_tool_runtime(
        &self,
    ) -> Option<std::sync::Arc<super::environment_runtime::EnvironmentToolRuntime>>;
    fn refresh_analytics(&self) -> Result<(), super::RpcError>;
    async fn restore_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError>;
    async fn stop_session_request(
        &self,
        mutation: super::operations::SessionMutation,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, super::RpcError>;
    async fn submit_workflow(
        &self,
        thread: &ash_protocol::ThreadId,
        command: workflows::Command,
        request: core_api::SubmitTurnRequest,
        connection: Option<u64>,
        document_mode: crate::client_host::TextDocumentMode,
        expected_ide: Option<&str>,
        precondition: Option<&thread_store::ThreadEventPrecondition>,
    ) -> Result<workflows::Receipt, core_api::CoreError>;
    fn workflow_store(&self) -> &workflows::Store;
    async fn terminal_service(
        &self,
    ) -> Result<std::sync::Arc<exec_server::terminal::TerminalService>, super::RpcError>;
    fn thread_directory(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Option<ash_protocol::SessionExecutionTarget>, super::RpcError>;
    async fn reply_directory_fallback(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<Option<ash_protocol::SessionExecutionTarget>, super::RpcError>;
}

pub(super) struct AgentRequestProcessor<'ctx, C: AgentRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    turn_precondition: Option<thread_store::ThreadEventPrecondition>,
    config: &'ctx Option<super::Arc<super::ConfigStore>>,
    environment_config:
        &'ctx super::Arc<super::RwLock<super::environment_runtime::EnvironmentRuntimeConfig>>,
    environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
    environment_runtime_gate: &'ctx super::Arc<async_lock::Mutex<()>>,
    git_turn_changes:
        &'ctx Option<super::Arc<super::git_turn_changes_runtime::GitTurnChangesRuntime>>,
    home: &'ctx Option<super::Arc<ash_home::AshHome>>,
    model_catalog: &'ctx super::Arc<dyn super::ModelCatalog>,
    model_instructions: &'ctx super::Arc<ash_models_manager::ModelInstructionCatalog>,
    updates: &'ctx super::Arc<super::UpdateBroker>,
}

impl<'ctx, C: AgentRequestProcessorContext + ?Sized> AgentRequestProcessor<'ctx, C> {
    pub(super) fn new(
        context: &'ctx C,
        config: &'ctx Option<super::Arc<super::ConfigStore>>,
        environment_config: &'ctx super::Arc<
            super::RwLock<super::environment_runtime::EnvironmentRuntimeConfig>,
        >,
        environment_runtime: &'ctx super::Arc<super::RwLock<super::EnvironmentRuntime>>,
        environment_runtime_gate: &'ctx super::Arc<async_lock::Mutex<()>>,
        git_turn_changes: &'ctx Option<
            super::Arc<super::git_turn_changes_runtime::GitTurnChangesRuntime>,
        >,
        home: &'ctx Option<super::Arc<ash_home::AshHome>>,
        model_catalog: &'ctx super::Arc<dyn super::ModelCatalog>,
        model_instructions: &'ctx super::Arc<ash_models_manager::ModelInstructionCatalog>,
        updates: &'ctx super::Arc<super::UpdateBroker>,
    ) -> Self {
        Self {
            context,
            turn_precondition: None,
            config,
            environment_config,
            environment_runtime,
            environment_runtime_gate,
            git_turn_changes,
            home,
            model_catalog,
            model_instructions,
            updates,
        }
    }
}

impl<'ctx, C: AgentRequestProcessorContext + ?Sized> AgentRequestProcessor<'ctx, C> {
    /// Carries the scheduler's artifact generation to the durable acceptance boundary.
    pub(super) fn with_turn_precondition(
        mut self,
        precondition: Option<thread_store::ThreadEventPrecondition>,
    ) -> Self {
        self.turn_precondition = precondition;
        self
    }

    async fn config_snapshot(
        &self,
    ) -> Result<Option<ash_config::ResolvedConfigSnapshot>, ash_config::ConfigError> {
        match self.config.as_ref() {
            Some(config) => config.read_snapshot_async().await.map(Some),
            None => Ok(None),
        }
    }

    pub(super) fn default_approval_mode(&self) -> Result<ash_protocol::ApprovalMode, RpcError> {
        self.config
            .as_ref()
            .map(|config| config.read_snapshot())
            .transpose()
            .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))
            .map(|snapshot| {
                snapshot
                    .map(|snapshot| snapshot.values.execution.approval_mode)
                    .unwrap_or_default()
            })
    }
    pub(super) async fn context_read(
        &self,
        connection: &ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::model::ContextReadParams;
        use ash_app_server_protocol::protocol::model::ContextReadResult;
        use ash_app_server_protocol::protocol::model::ContextReadScope;
        let params: ContextReadParams = decode(params)?;
        let thread = match &params.scope {
            ContextReadScope::Environment => None,
            ContextReadScope::Thread {
                session_id,
                thread_id,
            } => Some(
                self.read_session_thread_snapshot(session_id, thread_id)
                    .await?,
            ),
        };
        let latest = thread.as_ref().and_then(|thread| thread.turns.last());
        let model = match thread
            .as_ref()
            .and_then(|thread| thread.agent_configuration())
            .and_then(|agent| agent.model())
        {
            Some(model) => Some(model.clone()),
            None => self
                .model_catalog
                .configured_default()
                .await
                .map_err(core_error)?,
        };
        let instructions = match latest
            // A manual checkpoint freezes only its own writing guidance, not an Agent base.
            .filter(|turn| turn.kind != ash_protocol::TurnKind::ContextCompaction)
            .filter(|turn| turn.model == model)
            .and_then(|turn| turn.instructions.as_ref())
        {
            Some(instructions) => instructions.clone(),
            None => {
                let base = thread
                    .as_ref()
                    .and_then(|thread| thread.agent_configuration())
                    .and_then(|agent| agent.base_instructions.clone())
                    .unwrap_or_else(|| ash_prompts::AGENT_INSTRUCTIONS.freeze());
                let base = if base
                    .model_guidance()
                    .is_some_and(|guidance| guidance.model() == model.as_ref())
                {
                    base
                } else {
                    self.model_instructions.for_turn(base, model.as_ref())
                };
                let mode = latest
                    .map(|turn| turn.execution_approach())
                    .unwrap_or_default();
                base.with_task_instructions(&task_command_templates::instructions(mode))
                    .with_window(connection.window().map(ash_prompts::window_instructions))
            }
        };
        let scope = match &params.scope {
            ContextReadScope::Environment => core_api::ContextInspectionScope::Environment,
            ContextReadScope::Thread { thread_id, .. } => {
                core_api::ContextInspectionScope::Thread(thread_id)
            }
        };
        let approval_mode = match (latest, thread.as_ref()) {
            (Some(turn), _) => turn.approval_mode,
            (None, Some(thread)) => {
                self.context
                    .resolve_turn_approval_mode(&thread.session_id, None)
                    .await?
            }
            (None, None) => self.default_approval_mode()?,
        };
        let inspection = self
            .context
            .agent_runtime()
            .inspect_context(core_api::ContextInspectionRequest {
                context_policy: self
                    .config_snapshot()
                    .await
                    .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
                    .map(|snapshot| snapshot.values.context)
                    .unwrap_or_default(),
                scope,
                model,
                instructions,
                approval_mode,
                tool_mode: latest.map(|turn| turn.tool_mode).unwrap_or_default(),
            })
            .await
            .map_err(core_error)?;
        let tool_definitions = match params.detail {
            ash_app_server_protocol::protocol::model::ContextReadDetail::Usage => Vec::new(),
            ash_app_server_protocol::protocol::model::ContextReadDetail::Diagnostics => {
                let sources = &inspection
                    .context
                    .categories
                    .iter()
                    .find(|category| {
                        category.category == ash_protocol::ModelContextCategory::SystemTools
                    })
                    .expect("inspection always includes the tool category")
                    .sources;
                inspection
                    .tool_definitions
                    .into_iter()
                    .map(|tool| {
                        let tokens = sources
                            .iter()
                            .find(|source| source.name == tool.name.as_str())
                            .expect("each inspected tool has an estimate from the same catalog")
                            .tokens;
                        ash_app_server_protocol::protocol::model::ContextToolDefinition {
                            name: tool.name.to_string(),
                            description: tool.description,
                            parameters: tool.parameters,
                            strict: tool.strict,
                            tokens,
                        }
                    })
                    .collect()
            }
        };
        result(&ContextReadResult {
            context: inspection.context,
            tool_definitions,
        })
    }

    pub(super) fn agent_tools_read(
        &self,
        disabled_mcp: &std::collections::BTreeSet<String>,
        window: Option<WindowToolCapabilities>,
        scope: Option<crate::tool_composition::ArtifactScope<'_>>,
    ) -> Result<Value, RpcError> {
        let (mut tools, mut tool_sets) = self
            .context
            .local_tool_runtime()
            .map(|ports| ports.tool_catalog(scope, disabled_mcp))
            .unwrap_or_default();
        // Project a single generation into the requesting window. This is a
        // discovery view only; individual turns still enforce their own scope.
        if let Some(window) = window {
            let desktop = window
                .application
                .as_ref()
                .is_some_and(|host| host.agents && host.desktop);
            let computer_use = tool_sets.iter().find(|set| set.id == "core.computer-use");
            tools.retain(|tool| {
                if tool.source != ToolSourceDto::Host {
                    return true;
                }
                if tool.category == Some(ash_protocol::ToolCategory::Browser) {
                    return window.browser;
                }
                if !desktop
                    && computer_use
                        .is_some_and(|set| set.tools.iter().any(|name| name.as_str() == tool.name))
                {
                    return false;
                }
                app_tools::supports_window(&tool.name, window.application.as_ref())
            });
            let names = tools
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<std::collections::BTreeSet<_>>();
            for set in &mut tool_sets {
                set.tools.retain(|name| names.contains(name.as_str()));
            }
            tool_sets.retain(|set| !set.tools.is_empty());
        }
        result(&AgentToolsReadResult {
            source_groups: tool_source_groups(&tools)?,
            tools,
            tool_sets,
            profiles: crate::tool_composition::product_tool_profiles(),
        })
    }

    pub(super) fn agent_capabilities_read(
        &self,
        connection: &ConnectionState,
    ) -> Result<Value, RpcError> {
        let (tools, capability_sets, configured) = match self.context.local_tool_runtime() {
            Some(ports) => ports.capabilities_snapshot(),
            None => (Vec::new(), Vec::new(), false),
        };
        #[cfg(windows)]
        let candidates = vec!["mxc".to_owned(), "windows".to_owned()];
        #[cfg(not(windows))]
        let candidates = vec!["mxc".to_owned()];
        let sandbox_backends = if configured { candidates } else { Vec::new() };
        let configuration = if configured {
            let config = self
                .environment_config
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let (profile, policy) = config
                .tools
                .sandbox_configuration()
                .map_err(|error| core_error(core_api::CoreError::Policy(error.to_string())))?;
            let managed = config
                .tools
                .requirements
                .as_ref()
                .map_err(|error| core_error(core_api::CoreError::Policy(error.to_string())))?
                .values
                .has_execution_ceiling();
            Some((profile, policy, managed))
        } else {
            None
        };
        let grant = self
            .environment_runtime
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .selected_grant
            .clone();
        let sandbox_diagnostics = if let Some((grant, (profile, policy, _))) =
            grant.zip(configuration.as_ref())
        {
            use ash_app_server_protocol::protocol::agent::SandboxDiagnosticDto;
            use ash_app_server_protocol::protocol::agent::SandboxNetworkModeDto;
            use ash_app_server_protocol::protocol::agent::SandboxReadinessDto;
            let grant = grant.with_path_policy(
                profile
                    .path_policy()
                    .map_err(|error| core_error(core_api::CoreError::Policy(error.to_string())))?,
            );
            let authorization = grant
                .authorize(ash_file_access::Permission::ExecuteCommands)
                .map_err(|error| core_error(core_api::CoreError::Policy(error.to_string())))?;
            let files = [
                ash_file_access::Permission::ReadFiles,
                ash_file_access::Permission::WriteFiles,
            ]
            .into_iter()
            .filter_map(|permission| grant.authorize(permission).ok())
            .collect::<Vec<_>>();
            let scope = crate::local_tools::local_sandbox_scope(&authorization, &files, None)
                .map_err(core_error)?;
            let executable = std::env::current_exe()
                .map_err(|_| RpcError::new(-32603, AppServerErrorName::InternalError))?;
            let sandbox =
                exec_server::LocalSandbox::new(ash_install_context::InstallContext::current());
            let command = ash_sandboxing::SandboxCommand::new(
                executable,
                Vec::<String>::new(),
                authorization.dir().canonical_path(),
            );
            sandbox
                .build()
                .diagnostics(&command, *policy, &scope)
                .into_iter()
                .map(|diagnostic| SandboxDiagnosticDto {
                    backend: diagnostic.backend,
                    network: match diagnostic.network {
                        ash_sandboxing::NetworkAccess::Denied => SandboxNetworkModeDto::Denied,
                        ash_sandboxing::NetworkAccess::Allowed => SandboxNetworkModeDto::Allowed,
                        ash_sandboxing::NetworkAccess::Managed => SandboxNetworkModeDto::Managed,
                    },
                    readiness: match diagnostic.readiness {
                        ash_sandboxing::SandboxReadiness::Ready => SandboxReadinessDto::Ready,
                        ash_sandboxing::SandboxReadiness::Unsupported(reason) => {
                            SandboxReadinessDto::Unsupported { reason }
                        }
                        ash_sandboxing::SandboxReadiness::Unavailable(reason) => {
                            SandboxReadinessDto::Unavailable { reason }
                        }
                    },
                })
                .collect()
        } else {
            Vec::new()
        };
        result(&AgentCapabilitiesReadResult {
            source_groups: tool_source_groups(&tools)?,
            tools,
            tool_sets: capability_sets,
            profiles: crate::tool_composition::product_tool_profiles(),
            local_process_sandbox_configured: configured,
            sandbox_backends,
            sandbox_diagnostics,
            sandbox_policy: configuration.map(|(profile, policy, managed)| {
                use ash_app_server_protocol::protocol::agent::SandboxHostReadDto;
                use ash_app_server_protocol::protocol::agent::SandboxNetworkModeDto;
                ash_app_server_protocol::protocol::agent::SandboxPolicyDto {
                    profile: profile.name,
                    file_system: profile.file_system,
                    network: match policy.network() {
                        ash_sandboxing::NetworkAccess::Denied => SandboxNetworkModeDto::Denied,
                        ash_sandboxing::NetworkAccess::Allowed => SandboxNetworkModeDto::Allowed,
                        ash_sandboxing::NetworkAccess::Managed => SandboxNetworkModeDto::Managed,
                    },
                    host_read: match profile.host_read {
                        ash_config::HostReadAccess::Host => SandboxHostReadDto::Host,
                        ash_config::HostReadAccess::GrantedRoots => {
                            SandboxHostReadDto::GrantedRoots
                        }
                    },
                    managed_constraints: managed,
                    path_rule_count: profile.paths.len() as u32,
                }
            }),
            directory_grants_readable: connection.supports_directory_grants_host(),
        })
    }

    /// Routes one canonical mutation through the owning Session aggregate.
    pub(super) async fn session_request(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let SessionRequestParams {
            command_id,
            session_id,
            request,
        } = decode(params)?;
        let submitted = match &request {
            SessionRequest::StartTurn(SessionStartTurnParams {
                thread_id, input, ..
            })
            | SessionRequest::SteerTurn {
                thread_id, input, ..
            } => Some((thread_id, input)),
            SessionRequest::RewriteThread {
                parent_thread_id,
                input,
                ..
            }
            | SessionRequest::AskInline(InlineQuestionParams {
                parent_thread_id,
                input,
                ..
            }) => Some((parent_thread_id, input)),
            _ => None,
        };
        if let Some((_, input)) = submitted {
            check_local_attachments(connection, input)?;
        }
        if let Some((thread_id, input)) = submitted
            && input
                .iter()
                .any(|item| matches!(item, InputItem::ChatReference { .. }))
        {
            let target = self
                .read_session_thread_snapshot(&session_id, thread_id)
                .await?;
            if let Some(replayed) = self
                .replay_referenced_request(&target, &command_id, &request, input)
                .await?
            {
                return result(&replayed);
            }
            super::check_chat_reference_sources(
                &self.context.agent_runtime(),
                connection.reference_read_scope(),
                input
                    .iter()
                    .filter_map(|item| {
                        if let InputItem::ChatReference {
                            session_id,
                            thread_id,
                            ..
                        } = item
                        {
                            Some((session_id, thread_id))
                        } else {
                            None
                        }
                    })
                    .collect::<Vec<_>>(),
            )
            .await?;
        }
        let session = if matches!(
            &request,
            SessionRequest::SetRecapPresence { focused: None, .. }
        ) {
            None
        } else {
            Some(self.session_view(&session_id).await?)
        };
        let mutation = SessionMutation {
            command_id: command_id.clone(),
            session_id: session_id.clone(),
        };

        match request {
            SessionRequest::ReadyConversationHandoff {
                thread_id,
                handoff_id,
            } => {
                self.read_session_thread_snapshot(&session_id, &thread_id)
                    .await?;
                if !self.updates.acknowledge_conversation_handoff(
                    &handoff_id,
                    connection.connection_id,
                    &session_id,
                    &thread_id,
                ) {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                result(&SessionRequestResult::ConversationHandoffReady)
            }
            SessionRequest::SetRecapPresence {
                thread_id,
                surface,
                focused,
            } => {
                if surface.is_empty()
                    || surface.len() > 80
                    || !surface
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                // Release is tied to the caller's surface, even if the Thread moved or was deleted.
                if session.is_some_and(|session| {
                    !session
                        .threads
                        .iter()
                        .any(|thread| thread.thread_id == thread_id)
                }) {
                    return Err(RpcError::new(
                        -32010,
                        AppServerErrorName::CoreOperationFailed,
                    ));
                }
                self.context.set_recap_presence(
                    connection.connection_id,
                    thread_id,
                    surface,
                    focused,
                );
                result(&SessionRequestResult::RecapPresenceUpdated)
            }
            SessionRequest::AllowHighMemory {
                thread_id,
                stopped_at_unix_ms,
            } => {
                self.read_session_thread_snapshot(&session_id, &thread_id)
                    .await?;
                if !self.context.session_environments().allow_high_memory(
                    &session_id,
                    &thread_id,
                    stopped_at_unix_ms,
                ) {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                result(&SessionRequestResult::Session(
                    self.session_result(&session_id).await?,
                ))
            }
            SessionRequest::GenerateRecap { thread_id } => {
                self.read_session_thread_snapshot(&session_id, &thread_id)
                    .await?;
                result(&SessionRequestResult::Recap(
                    self.context
                        .generate_recap(&thread_id)
                        .await
                        .map_err(core_error)?,
                ))
            }
            SessionRequest::RenameSession { title } => {
                // The backend's Session identity is owned by its root Thread. Keep
                // this relationship here rather than asking UI providers to infer it.
                let thread_id = ash_protocol::ThreadId::new(session_id.to_string())
                    .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
                self.read_session_thread(&session_id, &thread_id).await?;
                self.context
                    .agent_runtime()
                    .rename_thread(
                        &thread_id,
                        command_id,
                        title,
                        ash_protocol::ThreadTitleSource::Manual,
                    )
                    .await
                    .map_err(core_error)?;
                result(&SessionRequestResult::Session(
                    self.session_result(&session_id).await?,
                ))
            }
            SessionRequest::RenameThread {
                thread_id,
                title,
                source,
            } => {
                self.read_session_thread(&session_id, &thread_id).await?;
                self.context
                    .agent_runtime()
                    .rename_thread(&thread_id, command_id, title, source)
                    .await
                    .map_err(core_error)?;
                result(&SessionRequestResult::Session(
                    self.session_result(&session_id).await?,
                ))
            }
            SessionRequest::ArchiveThread { thread_id } => {
                self.context
                    .agent_runtime()
                    .archive_thread(&session_id, &thread_id, &command_id)
                    .await
                    .map_err(core_error)?;
                self.updates.publish_session_changed(&session_id);
                result(&SessionRequestResult::Session(
                    self.session_result(&session_id).await?,
                ))
            }
            SessionRequest::Archive | SessionRequest::ArchiveProjectMember => {
                let reason = if matches!(request, SessionRequest::ArchiveProjectMember) {
                    ThreadArchiveReason::ProjectRemoval
                } else {
                    ThreadArchiveReason::Completed
                };
                result(&SessionRequestResult::Session(
                    self.context
                        .archive_session_request(mutation, reason)
                        .await?,
                ))
            }
            SessionRequest::Restore => result(&SessionRequestResult::Session(
                self.context.restore_session_request(mutation).await?,
            )),
            SessionRequest::Delete => result(&SessionRequestResult::Deleted(
                self.context.delete_session_request(mutation).await?,
            )),
            SessionRequest::Stop => result(&SessionRequestResult::Session(
                self.context.stop_session_request(mutation).await?,
            )),
            SessionRequest::CreateThread { agent_id, title } => {
                result(&SessionRequestResult::Thread(
                    self.create_session_thread_request(
                        connection.connection_id,
                        mutation,
                        agent_id,
                        title,
                    )
                    .await?,
                ))
            }
            SessionRequest::ForkProjectBot {
                parent_thread_id,
                project_id,
                member_id,
                source_sequence,
                title,
            } => {
                if !connection.allows_team_capabilities()
                    || !connection.allows_product_host_capabilities()
                {
                    return Err(RpcError::new(
                        -32073,
                        AppServerErrorName::PermissionRequired,
                    ));
                }
                let parent = self
                    .read_session_thread_snapshot(&session_id, &parent_thread_id)
                    .await?;
                if parent.status != ThreadStatus::Active
                    || !session.is_some_and(|session| {
                        session.status == ash_protocol::SessionStatus::Active
                    })
                {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                let agent = self
                    .context
                    .resolve_project_bot(&project_id, &session_id, &member_id)
                    .await?;
                let fork = self
                    .context
                    .agent_runtime()
                    .fork_team_member(
                        ForkThreadRequest {
                            command_id,
                            source_thread_id: parent_thread_id,
                            title,
                        },
                        core_api::TeamMemberFork {
                            agent_id: member_id,
                            source_sequence,
                            agent,
                        },
                    )
                    .await
                    .map_err(core_error)?;
                self.updates.publish_session_changed(&session_id);
                result(&SessionRequestResult::Thread(SessionThreadResult {
                    session: self.session_view(&session_id).await?,
                    thread_id: fork.thread_id,
                }))
            }
            SessionRequest::ReplaceThread {
                source_thread_id,
                title,
            } => result(&SessionRequestResult::Thread(
                self.replace_session_thread_request(
                    connection.connection_id,
                    mutation,
                    source_thread_id,
                    title,
                )
                .await?,
            )),
            SessionRequest::RestoreMessage {
                thread_id,
                item_id,
                boundary,
                history_only,
                title,
            } => result(&SessionRequestResult::Thread(
                self.restore_message_request(
                    connection.connection_id,
                    mutation,
                    thread_id,
                    item_id,
                    boundary,
                    history_only,
                    title,
                )
                .await?,
            )),
            SessionRequest::MoveThreadHistory {
                thread_id,
                expected_sequence,
                direction,
            } => {
                self.read_session_thread_snapshot(&mutation.session_id, &thread_id)
                    .await?;
                self.context
                    .agent_runtime()
                    .move_thread_history(core_api::MoveThreadHistoryRequest {
                        command_id: mutation.command_id.clone(),
                        thread_id: thread_id.clone(),
                        expected_sequence,
                        direction,
                    })
                    .await
                    .map_err(core_error)?;
                self.notify_thread_updates(&thread_id, expected_sequence)
                    .await?;
                self.updates.publish_session_changed(&mutation.session_id);
                result(&SessionRequestResult::Thread(SessionThreadResult {
                    session: self.session_view(&mutation.session_id).await?,
                    thread_id,
                }))
            }
            SessionRequest::ChangeDirectory {
                root,
                expected_root,
            } => {
                self.change_session_directory(
                    connection,
                    mutation,
                    SessionDirectoryChange::Replace {
                        root,
                        expected_root,
                    },
                )
                .await
            }
            SessionRequest::BindDirectory { root } => {
                self.change_session_directory(
                    connection,
                    mutation,
                    SessionDirectoryChange::Bind(root),
                )
                .await
            }
            SessionRequest::ClearDirectory => {
                self.change_session_directory(connection, mutation, SessionDirectoryChange::Clear)
                    .await
            }
            SessionRequest::MoveThreadToSession {
                thread_id,
                destination_session_id,
            } => {
                self.session_view(&destination_session_id).await?;
                self.context
                    .agent_runtime()
                    .move_thread_to_session(
                        &thread_id,
                        &mutation.session_id,
                        &destination_session_id,
                        mutation.command_id,
                    )
                    .await
                    .map_err(core_error)?;
                self.updates.publish_thread_moved(
                    &mutation.session_id,
                    &destination_session_id,
                    &thread_id,
                );
                result(&SessionRequestResult::Thread(SessionThreadResult {
                    session: self.session_view(&destination_session_id).await?,
                    thread_id,
                }))
            }
            SessionRequest::ForkSession {
                parent_thread_id,
                title,
            } => result(&SessionRequestResult::Thread(
                self.context
                    .fork_session_request(mutation, parent_thread_id, title, None)
                    .await?,
            )),
            SessionRequest::ForkComparison {
                parent_thread_id,
                title,
                comparison,
            } => result(&SessionRequestResult::Thread(
                self.context
                    .fork_session_request(mutation, parent_thread_id, title, Some(comparison))
                    .await?,
            )),
            SessionRequest::CreateSideChat {
                parent_thread_id,
                source_turn_id,
                title,
                presentation,
                selection,
            } => {
                self.read_session_thread_snapshot(&mutation.session_id, &parent_thread_id)
                    .await?;
                let branch = self
                    .context
                    .agent_runtime()
                    .create_side_chat(core_api::CreateSideChatRequest {
                        command_id: mutation.command_id,
                        source_thread_id: parent_thread_id,
                        source_turn_id,
                        title,
                        presentation,
                        selection,
                    })
                    .await
                    .map_err(core_error)?;
                self.updates.subscribe_session_thread(
                    connection.connection_id,
                    mutation.session_id.clone(),
                    branch.thread_id.clone(),
                    0,
                );
                self.notify_thread_updates(&branch.thread_id, 0).await?;
                self.updates.publish_session_changed(&mutation.session_id);
                result(&SessionRequestResult::Thread(SessionThreadResult {
                    session: self.session_view(&mutation.session_id).await?,
                    thread_id: branch.thread_id,
                }))
            }
            SessionRequest::AskInline(params) => result(&SessionRequestResult::Thread(
                self.ask_inline(connection, mutation, params).await?,
            )),
            SessionRequest::ForkThread {
                parent_thread_id,
                title,
            } => result(&SessionRequestResult::Thread(
                self.fork_session_thread_request(
                    connection.connection_id,
                    mutation,
                    parent_thread_id,
                    title,
                )
                .await?,
            )),
            SessionRequest::RewindThread {
                parent_thread_id,
                before_turn_id,
                title,
            } => result(&SessionRequestResult::Thread(
                self.rewind_session_thread_request(
                    connection.connection_id,
                    mutation,
                    parent_thread_id,
                    before_turn_id,
                    title,
                )
                .await?,
            )),
            SessionRequest::RewriteThread {
                parent_thread_id,
                before_turn_id,
                title,
                command_interpretation,
                tool_mode,
                input,
            } => result(&SessionRequestResult::Rewrite(
                self.rewrite_session_thread_request(
                    connection,
                    mutation,
                    RewriteSessionMutation {
                        parent_thread_id,
                        before_turn_id,
                        title,
                        command_interpretation,
                        tool_mode,
                        input,
                    },
                )
                .await?,
            )),
            SessionRequest::StartTurn(SessionStartTurnParams {
                command_interpretation,
                ide_window_id,
                thread_id,
                expected_sequence,
                approval_mode,
                model,
                model_routing,
                reasoning_effort,
                tool_mode,
                input,
            }) => result(&SessionRequestResult::Turn(
                self.start_turn_request(
                    ThreadMutation {
                        ide_window_id,
                        ..thread_mutation(mutation, expected_sequence, connection)
                    },
                    thread_id,
                    approval_mode,
                    TurnModelSelection::from_request(model, model_routing)?,
                    reasoning_effort,
                    tool_mode,
                    command_interpretation.unwrap_or_default(),
                    input,
                )
                .await?,
            )),
            SessionRequest::StartReview {
                thread_id,
                expected_sequence,
                target,
            } => result(&SessionRequestResult::Turn(
                self.start_review_request(
                    thread_mutation(mutation, expected_sequence, connection),
                    thread_id,
                    target,
                )
                .await?,
            )),
            SessionRequest::StartShellTurn {
                thread_id,
                expected_sequence,
                approval_mode,
                command,
                working_directory,
            } => result(&SessionRequestResult::Turn(
                self.start_shell_turn_request(
                    thread_mutation(mutation, expected_sequence, connection),
                    thread_id,
                    approval_mode,
                    command,
                    working_directory,
                )
                .await?,
            )),
            SessionRequest::ConfigureAdvisor {
                thread_id,
                expected_sequence,
                selection,
            } => {
                self.read_session_thread(&mutation.session_id, &thread_id)
                    .await?;
                if let Some(sequence) = self
                    .context
                    .agent_runtime()
                    .replay_advisor_configuration(&thread_id, &mutation.command_id, &selection)
                    .await
                    .map_err(core_error)?
                {
                    return result(&SessionRequestResult::AdvisorConfigured(
                        ash_app_server_protocol::protocol::session::AdvisorConfigureResult {
                            sequence,
                        },
                    ));
                }
                if let ash_protocol::AdvisorSelection::Model { config } = &selection {
                    config
                        .validate()
                        .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
                    if let Some(model) = &config.model {
                        let saved = self.config_snapshot().await.map_err(|_| {
                            RpcError::new(-32603, AppServerErrorName::InternalError)
                        })?;
                        if !self
                            .model_catalog
                            .list()
                            .await
                            .map_err(core_error)?
                            .iter()
                            .any(|entry| &entry.model == model)
                            && !saved.is_some_and(|snapshot| {
                                snapshot.values.providers.contains_key(&model.provider)
                            })
                        {
                            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                        }
                    }
                }
                let sequence = self
                    .context
                    .agent_runtime()
                    .configure_advisor(
                        &thread_id,
                        mutation.command_id,
                        SequenceExpectation::Exact(expected_sequence),
                        selection,
                    )
                    .await
                    .map_err(core_error)?;
                result(&SessionRequestResult::AdvisorConfigured(
                    ash_app_server_protocol::protocol::session::AdvisorConfigureResult { sequence },
                ))
            }
            SessionRequest::ConsultAdvisor {
                thread_id,
                expected_sequence,
                question,
            } => {
                if question.trim().is_empty() || question.len() > 8000 {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                result(&SessionRequestResult::Turn(
                    self.start_agent_turn_request(
                        thread_mutation(mutation, expected_sequence, connection),
                        thread_id,
                        ash_protocol::ApprovalMode::default(),
                        ash_protocol::TaskExecution::Ask,
                        TurnToolModeSelection::Explicit(ash_protocol::ToolMode::Direct),
                        vec![UserInput::Text { text: question }],
                        ash_protocol::TurnKind::Advisor,
                        TurnInstructionSelection::TaskCommand,
                        TurnModelSelection::Current,
                        None,
                    )
                    .await?,
                ))
            }
            SessionRequest::CompactContext {
                thread_id,
                expected_sequence,
                retention_prompt,
            } => result(&SessionRequestResult::Turn(
                self.start_context_compaction_request(
                    thread_mutation(mutation, expected_sequence, connection),
                    thread_id,
                    retention_prompt,
                )
                .await?,
            )),
            SessionRequest::SteerTurn {
                thread_id,
                expected_sequence,
                turn_id,
                input,
            } => result(&SessionRequestResult::TurnSteer(
                self.steer_turn_request(
                    thread_mutation(mutation, expected_sequence, connection),
                    thread_id,
                    turn_id,
                    input,
                )
                .await?,
            )),
            SessionRequest::InterruptTurn {
                thread_id,
                expected_sequence,
                turn_id,
            } => result(&SessionRequestResult::TurnInterrupt(
                self.interrupt_turn_request(
                    thread_mutation(mutation, expected_sequence, connection),
                    thread_id,
                    turn_id,
                )
                .await?,
            )),
            SessionRequest::CancelUserInput {
                thread_id,
                turn_id,
                request_id,
            } => result(&SessionRequestResult::Interaction(
                self.cancel_user_input_request(
                    connection.connection_id,
                    &mutation.session_id,
                    &thread_id,
                    &turn_id,
                    &request_id,
                )
                .await?,
            )),
            SessionRequest::ResolveInteraction {
                thread_id,
                expected_sequence,
                turn_id,
                request_id,
                response,
            } => result(&SessionRequestResult::Interaction(
                self.resolve_turn_interaction_request(
                    connection.connection_id,
                    thread_mutation(mutation, expected_sequence, connection),
                    thread_id,
                    turn_id,
                    request_id,
                    response,
                )
                .await?,
            )),
        }
    }

    /// A successful replay returns a receipt without resolving source excerpts or admitting work.
    async fn replay_referenced_request(
        &self,
        target: &ThreadView,
        command_id: &ash_protocol::CommandId,
        request: &SessionRequest,
        input: &[InputItem],
    ) -> Result<Option<SessionRequestResult>, RpcError> {
        // The journal keeps materialized input, so these original sources cannot be matched
        // without reading them again. Do not open files, resources, or URLs on the replay path.
        if input.iter().any(|item| {
            matches!(
                item,
                InputItem::HostResource { .. }
                    | InputItem::Instruction { .. }
                    | InputItem::Image { .. }
                    | InputItem::Audio { .. }
            )
        }) {
            return Ok(None);
        }
        let runtime = self.context.agent_runtime();
        let normalize = || self.normalize_input(None, &target.session_id, input.to_vec());
        match request {
            SessionRequest::StartTurn(SessionStartTurnParams {
                command_interpretation,
                approval_mode,
                model,
                model_routing,
                reasoning_effort,
                tool_mode,
                ..
            }) => {
                if target.status != ThreadStatus::Active {
                    return Ok(None);
                }
                let Some(turn_id) = runtime
                    .accepted_turn(&target.thread_id, command_id)
                    .await
                    .map_err(core_error)?
                else {
                    return Ok(None);
                };
                let Some(turn) = target.turns.iter().find(|turn| turn.turn_id == turn_id) else {
                    return Ok(None);
                };
                TurnModelSelection::from_request(model.clone(), *model_routing)?;
                if model_routing.is_some() != turn.model_routing.is_some()
                    || approval_mode.is_some_and(|mode| mode != turn.approval_mode)
                    || model
                        .as_ref()
                        .is_some_and(|model| Some(model) != turn.model.as_ref())
                    || *reasoning_effort != turn.reasoning_effort
                {
                    return Err(core_error(core_api::CoreError::CommandConflict));
                }
                let mut input = normalize().await?;
                let (mode, selection) = self.prepare_coding_request(
                    &mut input,
                    command_interpretation.unwrap_or_default(),
                )?;
                let receipt = self
                    .replay_referenced_turn(
                        target,
                        command_id,
                        &input,
                        mode,
                        tool_mode.unwrap_or(turn.tool_mode),
                        turn.approval_mode,
                        &selection,
                        model_routing.is_some(),
                    )
                    .await?;
                Ok(receipt.map(SessionRequestResult::Turn))
            }
            SessionRequest::SteerTurn { turn_id, .. } => {
                let receipt = runtime
                    .replay_steer(&target.thread_id, command_id, turn_id, &normalize().await?)
                    .await
                    .map_err(core_error)?;
                Ok(receipt.map(|receipt| {
                    SessionRequestResult::TurnSteer(TurnSteerResult {
                        turn_id: receipt.turn_id,
                        sequence: receipt.sequence,
                    })
                }))
            }
            SessionRequest::RewriteThread {
                before_turn_id,
                title,
                command_interpretation,
                tool_mode,
                ..
            } => {
                let Some(branch) = runtime
                    .read_rewound_thread(&RewindThreadRequest {
                        command_id: rewrite_phase_command_id(command_id, RewritePhase::Rewind)?,
                        source_thread_id: target.thread_id.clone(),
                        before_turn_id: before_turn_id.clone(),
                        title: title.clone(),
                    })
                    .await
                    .map_err(core_error)?
                else {
                    return Ok(None);
                };
                if branch.session_id != target.session_id {
                    return Err(core_error(core_api::CoreError::NotFound(
                        branch.thread_id.to_string(),
                    )));
                }
                let start_command_id = rewrite_phase_command_id(command_id, RewritePhase::Start)?;
                let Some(turn_id) = runtime
                    .accepted_turn(&branch.thread_id, &start_command_id)
                    .await
                    .map_err(core_error)?
                else {
                    return Ok(None);
                };
                let Some(turn) = branch.turns.iter().find(|turn| turn.turn_id == turn_id) else {
                    return Ok(None);
                };
                let source_turn = rewrite_source_turn(target, before_turn_id)?;
                let mut input = normalize().await?;
                let (mode, selection) = self.prepare_rewrite_request(
                    &mut input,
                    source_turn,
                    *command_interpretation,
                    self.is_profile_session(&target.session_id).await?,
                )?;
                let Some(turn) = self
                    .replay_referenced_turn(
                        &branch,
                        &start_command_id,
                        &input,
                        mode,
                        tool_mode.unwrap_or(turn.tool_mode),
                        turn.approval_mode,
                        &selection,
                        turn.model_routing.is_some(),
                    )
                    .await?
                else {
                    return Ok(None);
                };
                Ok(Some(SessionRequestResult::Rewrite(SessionRewriteResult {
                    session: self.session_view(&target.session_id).await?,
                    thread_id: branch.thread_id,
                    turn,
                })))
            }
            SessionRequest::AskInline(_) => Ok(None),
            _ => unreachable!("only requests with Chat reference input can be replayed here"),
        }
    }

    async fn replay_referenced_turn(
        &self,
        target: &ThreadView,
        command_id: &ash_protocol::CommandId,
        input: &[UserInput],
        mode: ash_protocol::TaskExecution,
        tool_mode: ash_protocol::ToolMode,
        approval_mode: ash_protocol::ApprovalMode,
        selection: &TurnInstructionSelection,
        automatic_model: bool,
    ) -> Result<Option<TurnStartResult>, RpcError> {
        let receipt = if matches!(selection, TurnInstructionSelection::Workflow(_)) {
            self.context
                .workflow_store()
                .replay_completed(
                    &target.session_id,
                    &target.thread_id,
                    command_id,
                    input,
                    None,
                    tool_mode,
                    approval_mode,
                    automatic_model,
                )
                .await
        } else {
            self.context
                .agent_runtime()
                .replay_turn(
                    &target.thread_id,
                    command_id,
                    core_api::SubmittedCommand::Turn {
                        kind: ash_protocol::TurnKind::Coding,
                        task_command: matches!(selection, TurnInstructionSelection::TaskCommand)
                            .then_some(mode),
                        tool_mode,
                        input,
                        automatic_model,
                    },
                )
                .await
        };
        Ok(receipt.map_err(core_error)?.map(turn_start_result))
    }

    async fn change_session_directory(
        &self,
        connection: &ConnectionState,
        mutation: SessionMutation,
        change: SessionDirectoryChange,
    ) -> Result<Value, RpcError> {
        if !connection.allows_product_host_capabilities() {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        result(&SessionRequestResult::Session(
            self.context
                .change_session_directory_request(mutation, change)
                .await?,
        ))
    }

    async fn create_session_thread_request(
        &self,
        connection_id: u64,
        mutation: SessionMutation,
        agent_id: Option<ash_protocol::AgentId>,
        title: String,
    ) -> Result<SessionThreadResult, RpcError> {
        let created = self
            .context
            .agent_runtime()
            .create_branch(CreateBranchRequest {
                agent_id,
                command_id: mutation.command_id,
                session_id: mutation.session_id.clone(),
                title,
            })
            .await
            .map_err(core_error)?;
        self.updates.subscribe_session_thread(
            connection_id,
            mutation.session_id.clone(),
            created.thread_id.clone(),
            0,
        );
        self.notify_thread_updates(&created.thread_id, 0).await?;
        self.updates.publish_session_changed(&mutation.session_id);
        Ok(SessionThreadResult {
            session: self.session_view(&mutation.session_id).await?,
            thread_id: created.thread_id,
        })
    }

    async fn replace_session_thread_request(
        &self,
        connection_id: u64,
        mutation: SessionMutation,
        source_thread_id: ash_protocol::ThreadId,
        title: String,
    ) -> Result<SessionThreadResult, RpcError> {
        self.read_session_thread_snapshot(&mutation.session_id, &source_thread_id)
            .await?;
        let replaced = self
            .context
            .agent_runtime()
            .replace_thread(core_api::ReplaceThreadRequest {
                command_id: mutation.command_id,
                source_thread_id,
                title,
            })
            .await
            .map_err(core_error)?;
        self.updates.subscribe_session_thread(
            connection_id,
            mutation.session_id.clone(),
            replaced.thread_id.clone(),
            0,
        );
        self.notify_thread_updates(&replaced.thread_id, 0).await?;
        self.updates.publish_session_changed(&mutation.session_id);
        Ok(SessionThreadResult {
            session: self.session_view(&mutation.session_id).await?,
            thread_id: replaced.thread_id,
        })
    }

    pub(super) async fn activity_title(
        &self,
        params: &Value,
        cancellation: &ash_async_utils::CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: ActivityTitleParams = decode(params)?;
        let thread = self
            .read_session_thread_snapshot(&params.session_id, &params.thread_id)
            .await?;
        // No label is a normal outcome when generation is off or no model is available.
        result(
            &self
                .context
                .generate_activity_title(&thread, &params, cancellation)
                .await,
        )
    }

    pub(super) async fn message_checkpoints(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::session::MessageCheckpointsParams =
            decode(params)?;
        self.read_session_thread_snapshot(&params.session_id, &params.thread_id)
            .await?;
        result(
            &ash_app_server_protocol::protocol::session::MessageCheckpointsResult {
                checkpoints: self
                    .context
                    .agent_runtime()
                    .message_checkpoints(&params.thread_id)
                    .await
                    .map_err(core_error)?,
            },
        )
    }

    async fn restore_message_request(
        &self,
        connection_id: u64,
        mutation: SessionMutation,
        thread_id: ash_protocol::ThreadId,
        item_id: ash_protocol::ItemId,
        boundary: ash_protocol::MessageBoundary,
        history_only: bool,
        title: String,
    ) -> Result<SessionThreadResult, RpcError> {
        self.read_session_thread_snapshot(&mutation.session_id, &thread_id)
            .await?;
        let restored = self
            .context
            .agent_runtime()
            .restore_message(core_api::RestoreMessageRequest {
                command_id: mutation.command_id.clone(),
                source_thread_id: thread_id.clone(),
                item_id,
                boundary,
                history_only,
                title,
            })
            .await
            .map_err(core_error)?;
        self.updates.subscribe_session_thread(
            connection_id,
            mutation.session_id.clone(),
            restored.thread_id.clone(),
            0,
        );
        self.notify_thread_updates(&restored.thread_id, 0).await?;
        self.updates.publish_session_changed(&mutation.session_id);
        Ok(SessionThreadResult {
            session: self.session_view(&mutation.session_id).await?,
            thread_id: restored.thread_id,
        })
    }

    pub(super) async fn thread_history_state(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::session::MessageCheckpointsParams =
            decode(params)?;
        self.read_session_thread_snapshot(&params.session_id, &params.thread_id)
            .await?;
        let has_directory = self
            .session_view(&params.session_id)
            .await?
            .execution_target
            .is_some();
        let mut state = self
            .context
            .agent_runtime()
            .thread_history_state(&params.thread_id)
            .await
            .map_err(core_error)?;
        if let Some(runtime) = &self.git_turn_changes {
            if runtime
                .history_restoration_pending(&params.thread_id)
                .map_err(|_| RpcError::new(-32010, AppServerErrorName::CoreOperationFailed))?
            {
                return Err(core_error(core_api::CoreError::WorkspaceCheckpointConflict));
            }
            if (has_directory && runtime.binding(&params.thread_id).is_none())
                || !runtime
                    .history_files_ready(&params.thread_id)
                    .await
                    .map_err(|_| RpcError::new(-32010, AppServerErrorName::CoreOperationFailed))?
            {
                state.can_undo = false;
                state.can_redo = false;
            }
        }
        result(&state)
    }

    async fn fork_session_thread_request(
        &self,
        connection_id: u64,
        mutation: SessionMutation,
        parent_thread_id: ash_protocol::ThreadId,
        title: String,
    ) -> Result<SessionThreadResult, RpcError> {
        self.read_session_thread_snapshot(&mutation.session_id, &parent_thread_id)
            .await?;
        let forked = self
            .context
            .agent_runtime()
            .fork_thread(ForkThreadRequest {
                command_id: mutation.command_id,
                source_thread_id: parent_thread_id,
                title,
            })
            .await
            .map_err(core_error)?;
        self.updates.subscribe_session_thread(
            connection_id,
            mutation.session_id.clone(),
            forked.thread_id.clone(),
            0,
        );
        self.notify_thread_updates(&forked.thread_id, 0).await?;
        self.updates.publish_session_changed(&mutation.session_id);
        Ok(SessionThreadResult {
            session: self.session_view(&mutation.session_id).await?,
            thread_id: forked.thread_id,
        })
    }

    async fn rewind_session_thread_request(
        &self,
        connection_id: u64,
        mutation: SessionMutation,
        parent_thread_id: ash_protocol::ThreadId,
        before_turn_id: ash_protocol::TurnId,
        title: String,
    ) -> Result<SessionThreadResult, RpcError> {
        self.read_session_thread_snapshot(&mutation.session_id, &parent_thread_id)
            .await?;
        let rewound = self
            .context
            .agent_runtime()
            .rewind_thread(RewindThreadRequest {
                command_id: mutation.command_id,
                source_thread_id: parent_thread_id,
                before_turn_id,
                title,
            })
            .await
            .map_err(core_error)?;
        self.updates.subscribe_session_thread(
            connection_id,
            mutation.session_id.clone(),
            rewound.thread_id.clone(),
            0,
        );
        self.notify_thread_updates(&rewound.thread_id, 0).await?;
        self.updates.publish_session_changed(&mutation.session_id);
        Ok(SessionThreadResult {
            session: self.session_view(&mutation.session_id).await?,
            thread_id: rewound.thread_id,
        })
    }

    async fn rewrite_session_thread_request(
        &self,
        connection: &ConnectionState,
        mutation: SessionMutation,
        rewrite: RewriteSessionMutation,
    ) -> Result<SessionRewriteResult, RpcError> {
        let connection_id = connection.connection_id;
        let source = self
            .read_session_thread_snapshot(&mutation.session_id, &rewrite.parent_thread_id)
            .await?;
        let source_turn = rewrite_source_turn(&source, &rewrite.before_turn_id)?;
        let mut normalized_input = self
            .normalize_input(Some(connection_id), &mutation.session_id, rewrite.input)
            .await?;
        let profile_access = self.is_profile_session(&mutation.session_id).await?;
        let (mode, selection) = self.prepare_rewrite_request(
            &mut normalized_input,
            source_turn,
            rewrite.command_interpretation,
            profile_access,
        )?;
        let rewound = self
            .context
            .agent_runtime()
            .rewind_thread(RewindThreadRequest {
                command_id: rewrite_phase_command_id(&mutation.command_id, RewritePhase::Rewind)?,
                source_thread_id: rewrite.parent_thread_id,
                before_turn_id: rewrite.before_turn_id,
                title: rewrite.title,
            })
            .await
            .map_err(core_error)?;
        let thread_id = rewound.thread_id;
        let thread_before = self
            .context
            .agent_runtime()
            .read_thread(&thread_id)
            .await
            .map_err(core_error)?;
        let start_command_id = rewrite_phase_command_id(&mutation.command_id, RewritePhase::Start)?;
        let turn = match self
            .context
            .agent_runtime()
            .replay_turn(
                &thread_id,
                &start_command_id,
                core_api::SubmittedCommand::Input {
                    input: &normalized_input,
                    task_command: matches!(selection, TurnInstructionSelection::TaskCommand)
                        .then_some(mode),
                },
            )
            .await
            .map_err(core_error)?
        {
            Some(replayed) => turn_start_result(replayed),
            // Normalization releases host snapshot handles. Admit the captured input
            // directly so rewriting never tries to read those handles a second time.
            None => {
                let (approval_mode, model_selection, reasoning_effort) = if profile_access {
                    (
                        self.context
                            .resolve_turn_approval_mode(
                                &mutation.session_id,
                                Some(source_turn.approval_mode),
                            )
                            .await?,
                        if source_turn.model_routing.is_some() {
                            TurnModelSelection::Auto
                        } else {
                            source_turn
                                .model
                                .clone()
                                .map_or(TurnModelSelection::Current, TurnModelSelection::Explicit)
                        },
                        source_turn.reasoning_effort,
                    )
                } else {
                    (
                        ash_protocol::ApprovalMode::default(),
                        TurnModelSelection::Current,
                        None,
                    )
                };
                self.start_agent_turn_request(
                    ThreadMutation {
                        window: connection.window(),
                        ide_window_id: None,
                        connection_id: Some(connection_id),
                        command_id: start_command_id,
                        session_id: mutation.session_id.clone(),
                        expected_sequence: thread_before.sequence,
                    },
                    thread_id.clone(),
                    approval_mode,
                    mode,
                    rewrite.tool_mode.map_or(
                        TurnToolModeSelection::ConfiguredDefault,
                        TurnToolModeSelection::Explicit,
                    ),
                    normalized_input,
                    ash_protocol::TurnKind::Coding,
                    selection,
                    model_selection,
                    reasoning_effort,
                )
                .await?
            }
        };
        self.updates.subscribe_session_thread(
            connection_id,
            mutation.session_id.clone(),
            thread_id.clone(),
            0,
        );
        self.notify_thread_updates(&thread_id, 0).await?;
        self.updates.publish_session_changed(&mutation.session_id);
        Ok(SessionRewriteResult {
            session: self.session_view(&mutation.session_id).await?,
            thread_id,
            turn,
        })
    }

    async fn is_profile_session(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<bool, RpcError> {
        Ok(self
            .context
            .agent_runtime()
            .read_session_catalog(session_id)
            .await
            .map_err(core_error)?
            .is_some_and(|session| session.access == ash_protocol::SessionAccess::Profile))
    }

    fn prepare_rewrite_request(
        &self,
        input: &mut Vec<UserInput>,
        source: &TurnView,
        requested: Option<RewriteCommandInterpretation>,
        profile_access: bool,
    ) -> Result<(ash_protocol::TaskExecution, TurnInstructionSelection), RpcError> {
        use ash_protocol::CommandInterpretation::{Literal, Product};
        let interpretation = match requested {
            Some(RewriteCommandInterpretation::Accepted) => {
                if let Some(command) = source
                    .instructions
                    .as_ref()
                    .and_then(ash_protocol::TurnInstructions::task_command)
                {
                    return Ok((command, TurnInstructionSelection::TaskCommand));
                }
                if source
                    .instructions
                    .as_ref()
                    .is_some_and(|instructions| instructions.id() == INIT_PROMPT_ID)
                    && product_command(input) == Some("/init")
                {
                    Product
                } else {
                    Literal
                }
            }
            Some(RewriteCommandInterpretation::Product) => Product,
            Some(RewriteCommandInterpretation::Literal) => Literal,
            None if profile_access && resolve_task_command(input, Product).is_none() => Literal,
            None => Product,
        };
        self.prepare_coding_request(input, interpretation)
    }

    pub(super) async fn session_thread_read(&self, params: &Value) -> Result<Value, RpcError> {
        let params: SessionThreadReadParams = decode(params)?;
        let include_transient = !matches!(
            params.history.as_ref(),
            Some(ThreadSnapshotHistory::Before { .. })
        );
        let (thread, history, _, metadata) = self
            .read_session_thread_history(&params.session_id, &params.thread_id, params.history)
            .await?;
        let transcript = self
            .project_thread_transcript(&thread, include_transient, metadata)
            .await?;
        result(&SessionThreadReadResult {
            directory: self.context.thread_directory(&params.thread_id)?,
            thread,
            transcript,
            history,
        })
    }

    pub(super) async fn tool_result_text_read(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ToolResultTextReadParams = decode(params)?;
        let source = params.source;
        let item = self
            .context
            .agent_runtime()
            .read_history_item(
                &params.session_id,
                &params.thread_id,
                &source.turn_id,
                source.item_ordinal,
            )
            .await
            .map_err(core_error)?;
        let Some(ThreadItem::ToolResult {
            item_id,
            text,
            content,
            ..
        }) = item
        else {
            return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotFound));
        };
        if item_id != source.item_id {
            return Err(RpcError::new(-32000, AppServerErrorName::ResourceNotFound));
        }
        let page =
            tool_result_text_page(&text, content.as_deref().unwrap_or_default(), params.offset)
                .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        result(&page)
    }

    pub(super) async fn thread_goal_get(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ThreadGoalGetParams = decode(params)?;
        let thread = self.read_goal_thread(&params.thread_id).await?;
        result(&ThreadGoalGetResponse { goal: thread.goal })
    }

    pub(super) async fn thread_goal_set(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ThreadGoalSetParams = decode(params)?;
        self.read_goal_thread(&params.thread_id).await?;
        let result_goal = self
            .context
            .agent_runtime()
            .set_goal(
                &params.thread_id,
                core_api::SetGoalRequest {
                    objective: params.objective,
                    status: params.status,
                    token_budget: params.token_budget,
                },
            )
            .await
            .map_err(core_error)?;
        result(&ThreadGoalSetResponse {
            goal: result_goal.goal,
        })
    }

    pub(super) async fn thread_goal_clear(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ThreadGoalClearParams = decode(params)?;
        self.read_goal_thread(&params.thread_id).await?;
        let cleared = self
            .context
            .agent_runtime()
            .clear_goal(&params.thread_id)
            .await
            .map_err(core_error)?;
        result(&ThreadGoalClearResponse { cleared })
    }

    pub(super) async fn session_thread_subscribe(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SessionThreadSubscribeParams = decode(params)?;
        // Buffer concurrent updates without granting interaction ownership until validation,
        // replay and response construction succeed. Drop discards only this attempt on failure.
        let registration = self
            .updates
            .begin_session_thread_subscription(
                connection.connection_id,
                params.session_id.clone(),
                params.thread_id.clone(),
            )
            .ok_or_else(|| RpcError::new(-32000, AppServerErrorName::ServerOverloaded))?;
        self.session_thread_subscribe_after_registration(registration, params)
            .await
    }

    async fn session_thread_subscribe_after_registration(
        &self,
        registration: super::update_broker::ThreadSubscriptionRegistration,
        params: SessionThreadSubscribeParams,
    ) -> Result<Value, RpcError> {
        let bounded_history = params.history.is_some();
        let include_transient = !matches!(
            params.history.as_ref(),
            Some(ThreadSnapshotHistory::Before { .. })
        );
        let (thread, history, pending_interactions, metadata) = self
            .read_session_thread_history(&params.session_id, &params.thread_id, params.history)
            .await?;
        let sequence = thread.sequence;
        if params.after_sequence > sequence {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let transcript = self
            .project_thread_transcript(&thread, include_transient, metadata)
            .await?;
        let replay_after = if bounded_history {
            params.after_sequence.max(thread.sequence)
        } else {
            params.after_sequence
        };
        let updates = self
            .context
            .agent_runtime()
            .thread_updates_after(&params.thread_id, replay_after)
            .await
            .map_err(|error| thread_read_error(&params.thread_id, error))?;
        let delivered_sequence = updates
            .last()
            .map_or(sequence, |update| update.durable_sequence.max(sequence));
        let transcript_revision = transcript.revision;
        let response = result(&SessionThreadSubscribeResult {
            directory: self.context.thread_directory(&params.thread_id)?,
            thread,
            transcript,
            updates,
            history,
        })?;
        self.updates.commit_session_thread_subscription(
            registration,
            delivered_sequence,
            transcript_revision,
            super::update_broker::ThreadSubscriptionScope::Thread,
        );
        for request in pending_interactions {
            self.updates.offer_agent_request(request, sequence);
        }
        Ok(response)
    }

    pub(super) async fn session_thread_unsubscribe(
        &self,
        connection: &mut ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: SessionThreadUnsubscribeParams = decode(params)?;
        let lost_dynamic_tools = self.updates.unsubscribe_session_thread(
            connection.connection_id,
            &params.session_id,
            &params.thread_id,
        );
        self.context
            .cancel_lost_dynamic_tool_owners(lost_dynamic_tools)
            .await;
        Ok(Value::Null)
    }

    pub(super) async fn read_session_thread(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<ash_protocol::Thread, RpcError> {
        self.read_session_thread_snapshot(session_id, thread_id)
            .await
            .map(|thread| thread.public_thread())
    }

    async fn project_thread_transcript(
        &self,
        thread: &ash_protocol::Thread,
        include_transient: bool,
        metadata: Option<core_api::ThreadTranscriptMetadata>,
    ) -> Result<ash_thread_transcript::ThreadTranscriptSnapshot, RpcError> {
        let metadata = match metadata {
            Some(metadata) => metadata,
            None => self
                .context
                .agent_runtime()
                .read_transcript_metadata(thread)
                .await
                .map_err(core_error)?,
        };
        Ok(self
            .updates
            .transcripts
            .snapshot(thread, include_transient, &metadata.voice_transcripts)
            .with_message_times(&metadata.message_times))
    }

    async fn read_session_thread_history(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
        history: Option<ThreadSnapshotHistory>,
    ) -> Result<
        (
            ash_protocol::Thread,
            Option<ThreadHistoryBoundary>,
            Vec<AgentRequestEnvelope>,
            Option<core_api::ThreadTranscriptMetadata>,
        ),
        RpcError,
    > {
        let Some(history) = history else {
            let snapshot = self
                .read_session_thread_snapshot(session_id, thread_id)
                .await?;
            let pending = snapshot
                .turns
                .iter()
                .filter_map(|turn| {
                    turn.pending_interaction
                        .as_ref()
                        .map(|interaction| AgentRequestEnvelope {
                            session_id: session_id.clone(),
                            thread_id: thread_id.clone(),
                            turn_id: turn.turn_id.clone(),
                            interaction: interaction.clone(),
                        })
                })
                .collect();
            let mut thread = snapshot.public_thread();
            self.resolve_thread_directories(&mut thread).await?;
            return Ok((thread, None, pending, None));
        };
        let preview = match &history {
            ThreadSnapshotHistory::Latest {
                preview_tool_results,
                ..
            }
            | ThreadSnapshotHistory::Before {
                preview_tool_results,
                ..
            } => *preview_tool_results == Some(true),
        };
        let mut page = self
            .context
            .agent_runtime()
            .read_thread_history(thread_id, &history_window(history)?)
            .await
            .map_err(|error| {
                if matches!(error, core_api::CoreError::InvalidInput(_)) {
                    RpcError::new(-32602, AppServerErrorName::InvalidParams)
                } else {
                    thread_read_error(thread_id, error)
                }
            })?;
        if page.thread.session_id != *session_id {
            return Err(RpcError::new(
                -32010,
                AppServerErrorName::CoreOperationFailed,
            ));
        }
        let boundary = ThreadHistoryBoundary {
            has_older_turns: page.has_older_turns,
            oldest_turn_id: page.thread.turns.first().map(|turn| turn.turn_id.clone()),
            tool_result_previews: preview
                .then(|| preview_tool_results(&mut page.thread))
                .filter(|items| !items.is_empty()),
        };
        self.resolve_thread_directories(&mut page.thread).await?;
        Ok((
            page.thread,
            Some(boundary),
            page.pending_interactions,
            page.transcript,
        ))
    }

    async fn resolve_thread_directories(
        &self,
        thread: &mut ash_protocol::Thread,
    ) -> Result<(), RpcError> {
        if !thread.origin.is_root() {
            if let Some(runtime) = self.git_turn_changes {
                runtime
                    .attach_shared_fork(thread)
                    .await
                    .map_err(core_error)?;
            }
            return Ok(());
        }
        let turns_without_directory: Vec<_> = thread
            .turns
            .iter_mut()
            .filter(|turn: &&mut ash_protocol::Turn| {
                turn.directory.is_none()
                    && turn
                        .items
                        .iter()
                        .any(|item| matches!(item, ash_protocol::ThreadItem::AgentMessage { .. }))
            })
            .collect();
        if !turns_without_directory.is_empty()
            && let Some(directory) = self
                .context
                .reply_directory_fallback(&thread.thread_id)
                .await?
        {
            for turn in turns_without_directory {
                turn.directory = Some(directory.clone());
            }
        }
        Ok(())
    }

    pub(super) async fn read_session_thread_snapshot(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<ThreadView, RpcError> {
        let thread = self
            .context
            .agent_runtime()
            .read_thread(thread_id)
            .await
            .map_err(|error| thread_read_error(thread_id, error))?;
        if thread.session_id != *session_id {
            return Err(RpcError::new(
                -32010,
                AppServerErrorName::CoreOperationFailed,
            ));
        }
        Ok(thread)
    }

    async fn read_goal_thread(
        &self,
        thread_id: &ash_protocol::ThreadId,
    ) -> Result<ThreadView, RpcError> {
        let thread = self
            .context
            .agent_runtime()
            .read_thread(thread_id)
            .await
            .map_err(core_error)?;
        Ok(thread)
    }

    #[cfg(test)]
    pub(super) fn offer_pending_interactions(&self, thread: &ThreadView) {
        for interaction in thread.pending_interactions() {
            self.updates
                .offer_agent_request(interaction, thread.sequence);
        }
    }

    pub(super) async fn start_turn_request(
        &self,
        mutation: ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        approval_mode: Option<ash_protocol::ApprovalMode>,
        model_selection: TurnModelSelection,
        reasoning_effort: Option<ash_protocol::ReasoningEffort>,
        requested_tool_mode: Option<ash_protocol::ToolMode>,
        command_interpretation: ash_protocol::CommandInterpretation,
        input: Vec<InputItem>,
    ) -> Result<TurnStartResult, RpcError> {
        let tool_mode = match requested_tool_mode {
            Some(tool_mode) => TurnToolModeSelection::Explicit(tool_mode),
            None => TurnToolModeSelection::ConfiguredDefault,
        };
        let approval_mode = self
            .context
            .resolve_turn_approval_mode(&mutation.session_id, approval_mode)
            .await?;
        let mut input = self
            .normalize_input(mutation.connection_id, &mutation.session_id, input)
            .await?;
        let (mode, selection) = self.prepare_coding_request(&mut input, command_interpretation)?;
        self.start_agent_turn_request(
            mutation,
            thread_id,
            approval_mode,
            mode,
            tool_mode,
            input,
            ash_protocol::TurnKind::Coding,
            selection,
            model_selection,
            reasoning_effort,
        )
        .await
    }

    async fn ask_inline(
        &self,
        connection: &ConnectionState,
        mutation: SessionMutation,
        params: InlineQuestionParams,
    ) -> Result<SessionThreadResult, RpcError> {
        let InlineQuestionParams {
            parent_thread_id,
            source_turn_id,
            follow_up_thread_id,
            selection,
            approval_mode,
            model,
            model_routing,
            reasoning_effort,
            input,
        } = params;
        let source = self
            .read_session_thread_snapshot(&mutation.session_id, &parent_thread_id)
            .await?;
        if source.status != ThreadStatus::Active
            || source.origin.inline_follow_up_source().is_some()
            || !source
                .turns
                .iter()
                .any(|turn| turn.turn_id == source_turn_id)
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let approval_mode = self
            .context
            .resolve_turn_approval_mode(&mutation.session_id, approval_mode)
            .await?;
        let model = TurnModelSelection::from_request(model, model_routing)?;
        let mut input = self
            .normalize_input(Some(connection.connection_id), &mutation.session_id, input)
            .await?;
        let question = input
            .iter_mut()
            .find_map(|item| match item {
                UserInput::Text { text } => Some(text),
                _ => None,
            })
            .filter(|text| !text.trim().is_empty())
            .ok_or_else(|| {
                core_error(core_api::CoreError::InvalidInput(
                    "An inline question requires text".into(),
                ))
            })?;
        // Keep the same journal representation as previously submitted inline questions.
        let title = question
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(100)
            .collect();
        question.insert_str(0, "/ask ");
        if selection
            .as_ref()
            .is_some_and(|text| text.trim().is_empty() || text.len() > 65_536)
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let runtime = self.context.agent_runtime();
        // Re-read the catalog while branch creation is serialized. Both frontends can
        // submit against the same source Turn before either sees its new child.
        let environment = self.environment_runtime_gate.lock().await;
        let session = self.session_view(&mutation.session_id).await?;
        let mut latest = None;
        let mut replay = None;
        for thread in &session.threads {
            let Some(ash_protocol::ThreadOrigin::SideChat {
                parent_thread_id: parent,
                source_turn_id: turn_id,
                selection: original_selection,
                presentation: Some(ash_protocol::SideChatPresentation::Inline),
                ..
            }) = &thread.origin
            else {
                continue;
            };
            if parent != &parent_thread_id
                || turn_id != &source_turn_id
                || follow_up_thread_id
                    .as_ref()
                    .map_or(original_selection != &selection, |id| {
                        id != &thread.thread_id
                    })
            {
                continue;
            }
            if runtime
                .accepted_turn(&thread.thread_id, &mutation.command_id)
                .await
                .map_err(core_error)?
                .is_some()
            {
                replay = Some(thread);
                break;
            }
            if thread.status == ThreadStatus::Active
                && latest.is_none_or(|previous: &ash_protocol::SessionThread| {
                    previous.created_at_unix_ms <= thread.created_at_unix_ms
                })
            {
                latest = Some(thread);
            }
        }
        let (thread_id, sequence) = match replay.or(latest) {
            Some(thread) => {
                let current = runtime
                    .read_thread(&thread.thread_id)
                    .await
                    .map_err(core_error)?;
                (current.thread_id, current.sequence)
            }
            None => {
                if follow_up_thread_id.is_some() {
                    return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
                }
                let branch = runtime
                    .create_side_chat(core_api::CreateSideChatRequest {
                        command_id: mutation.command_id.clone(),
                        source_thread_id: parent_thread_id,
                        source_turn_id,
                        title,
                        presentation: Some(ash_protocol::SideChatPresentation::Inline),
                        selection,
                    })
                    .await
                    .map_err(core_error)?;
                self.notify_thread_updates(&branch.thread_id, 0).await?;
                self.updates.publish_session_changed(&mutation.session_id);
                (branch.thread_id, branch.sequence)
            }
        };
        drop(environment);
        self.updates.subscribe_session_thread(
            connection.connection_id,
            mutation.session_id.clone(),
            thread_id.clone(),
            0,
        );
        let session_id = mutation.session_id.clone();
        self.start_agent_turn_request(
            thread_mutation(mutation, sequence, connection),
            thread_id.clone(),
            approval_mode,
            ash_protocol::TaskExecution::Ask,
            TurnToolModeSelection::ConfiguredDefault,
            input,
            ash_protocol::TurnKind::Coding,
            TurnInstructionSelection::TaskCommand,
            model,
            reasoning_effort,
        )
        .await?;
        Ok(SessionThreadResult {
            session: self.session_view(&session_id).await?,
            thread_id,
        })
    }

    fn prepare_coding_request(
        &self,
        input: &mut Vec<UserInput>,
        interpretation: ash_protocol::CommandInterpretation,
    ) -> Result<(ash_protocol::TaskExecution, TurnInstructionSelection), RpcError> {
        if let Some(command) = resolve_task_command(input, interpretation) {
            return Ok((command, TurnInstructionSelection::TaskCommand));
        }
        let mode = ash_protocol::TaskExecution::Agent;
        Ok((
            mode,
            self.turn_instruction_selection(input, interpretation)?,
        ))
    }

    pub(super) fn turn_instruction_selection(
        &self,
        input: &mut Vec<UserInput>,
        command_interpretation: ash_protocol::CommandInterpretation,
    ) -> Result<TurnInstructionSelection, RpcError> {
        if command_interpretation == ash_protocol::CommandInterpretation::Literal {
            return Ok(TurnInstructionSelection::Agent);
        }
        if product_command(input) != Some("/init") {
            let command = input
                .iter()
                .find_map(|item| match item {
                    UserInput::Text { text } => Some(workflows::Command::parse(text)),
                    _ => None,
                })
                .transpose()
                .map_err(core_error)?
                .flatten();
            return Ok(match command {
                Some(command) => TurnInstructionSelection::Workflow(command),
                None => TurnInstructionSelection::Agent,
            });
        }
        if let Some(home) = &self.home {
            let context = UserInput::Context {
                local_attachment: None,
                source_url: None,
                name: "ash-home".into(),
                content: home.root().display().to_string(),
            };
            // Queue acceptance freezes this same expanded input before eventual delivery.
            if !input.contains(&context) {
                input.push(context);
            }
        }
        Ok(TurnInstructionSelection::Setup(init_prompt()))
    }

    async fn start_review_request(
        &self,
        mutation: ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        target: ash_protocol::ReviewTarget,
    ) -> Result<TurnStartResult, RpcError> {
        let prompt = ash_prompts::review_target_prompt(&target)
            .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
        let selection = self
            .config_snapshot()
            .await
            .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
            .and_then(|snapshot| snapshot.values.code_review_model);
        let (model, effort) = selection.map_or((TurnModelSelection::Current, None), |selection| {
            (
                TurnModelSelection::Explicit(selection.model),
                selection.reasoning_effort,
            )
        });
        self.start_agent_turn_request(
            mutation,
            thread_id,
            ash_protocol::ApprovalMode::default(),
            ash_protocol::TaskExecution::Agent,
            TurnToolModeSelection::Explicit(ash_protocol::ToolMode::Direct),
            vec![UserInput::Text { text: prompt }],
            ash_protocol::TurnKind::Review,
            TurnInstructionSelection::Review,
            model,
            effort,
        )
        .await
    }

    async fn resolve_turn_model(
        &self,
        thread: &ThreadView,
        selection: TurnModelSelection,
        input: &[UserInput],
        mode: ash_protocol::TaskExecution,
        effort: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<
        (
            Option<ash_protocol::ModelRef>,
            Option<ash_protocol::TurnModelRouting>,
        ),
        RpcError,
    > {
        use ash_protocol::TurnModelRouting;

        let routing = match selection {
            TurnModelSelection::Explicit(model) => return Ok((Some(model), None)),
            TurnModelSelection::Current => None,
            TurnModelSelection::Auto => {
                let coding_turns = thread
                    .turns
                    .iter()
                    .filter(|turn| turn.kind == ash_protocol::TurnKind::Coding);
                if let Some(model) = coding_turns.clone().rev().find_map(|turn| {
                    matches!(
                        turn.model_routing,
                        Some(
                            TurnModelRouting::Selected
                                | TurnModelRouting::Reused
                                | TurnModelRouting::Upgraded
                        )
                    )
                    .then_some(turn.model.as_ref())
                    .flatten()
                }) {
                    let used_tokens = coding_turns
                        .clone()
                        .rev()
                        .find_map(|turn| turn.context_usage.as_ref())
                        .map_or(0, |usage| usage.used_tokens);
                    let effort = effort.or_else(|| {
                        matches!(
                            mode,
                            ash_protocol::TaskExecution::Debug | ash_protocol::TaskExecution::Swarm
                        )
                        .then_some(ash_protocol::ReasoningEffort::High)
                    });
                    let next = self
                        .model_catalog
                        .select_automatic_model(
                            input,
                            Some(crate::model_catalog::AutomaticModelContinuation {
                                model,
                                used_tokens,
                                effort,
                            }),
                        )
                        .await
                        .map_err(core_error)?;
                    return match next {
                        Some(next) if next != *model => {
                            Ok((Some(next), Some(TurnModelRouting::Upgraded)))
                        }
                        _ => Ok((Some(model.clone()), Some(TurnModelRouting::Reused))),
                    };
                }
                if coding_turns.count() == 0
                    && let Some(model) = self
                        .model_catalog
                        .select_automatic_model(input, None)
                        .await
                        .map_err(core_error)?
                {
                    return Ok((Some(model), Some(TurnModelRouting::Selected)));
                }
                Some(TurnModelRouting::Fallback)
            }
        };
        let model = match thread.agent_configuration().and_then(|agent| agent.model()) {
            Some(model) => Some(model.clone()),
            None => self
                .model_catalog
                .configured_default_for_turn(
                    self.context.thread_directory(&thread.thread_id)?.as_ref(),
                )
                .await
                .map_err(core_error)?,
        };
        Ok((model, routing))
    }

    pub(super) async fn start_agent_turn_request(
        &self,
        mutation: ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        approval_mode: ash_protocol::ApprovalMode,
        mode: ash_protocol::TaskExecution,
        tool_mode_selection: TurnToolModeSelection,
        input: Vec<UserInput>,
        kind: ash_protocol::TurnKind,
        selection: TurnInstructionSelection,
        model_selection: TurnModelSelection,
        reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    ) -> Result<TurnStartResult, RpcError> {
        let task_command = matches!(selection, TurnInstructionSelection::TaskCommand);
        let thread_before = self
            .context
            .agent_runtime()
            .read_thread(&thread_id)
            .await
            .map_err(core_error)?;
        if thread_before.session_id != mutation.session_id {
            return Err(RpcError::new(
                -32010,
                AppServerErrorName::CoreOperationFailed,
            ));
        }
        if thread_before.status != ThreadStatus::Active {
            return Err(RpcError::new(
                -32010,
                AppServerErrorName::CoreOperationFailed,
            ));
        }
        let tool_mode = match tool_mode_selection {
            _ if ash_protocol::ArtifactIntent::from_input(&input).is_some() => {
                ash_protocol::ToolMode::Direct
            }
            TurnToolModeSelection::Explicit(tool_mode) => tool_mode,
            TurnToolModeSelection::ConfiguredDefault => match self.config.as_ref() {
                Some(config) => {
                    config
                        .read_snapshot_async()
                        .await
                        .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
                        .values
                        .tool_mode
                }
                None => ash_protocol::ToolMode::Direct,
            },
        };
        if !matches!(selection, TurnInstructionSelection::Workflow(_))
            && let Some(replayed) = self
                .context
                .agent_runtime()
                .replay_turn(
                    &thread_id,
                    &mutation.command_id,
                    core_api::SubmittedCommand::Turn {
                        kind,
                        tool_mode,
                        task_command: task_command.then_some(mode),
                        input: &input,
                        automatic_model: matches!(&model_selection, TurnModelSelection::Auto),
                    },
                )
                .await
                .map_err(core_error)?
        {
            return Ok(turn_start_result(replayed));
        }
        if kind == ash_protocol::TurnKind::Coding
            && let Some(text) = input.iter().find_map(|item| match item {
                UserInput::Text { text } => Some(text),
                _ => None,
            })
            && let HookEventDecision::Deny { reason } = self
                .context
                .emit_hook_event(&HookEventRequest {
                    event: HookEvent::UserPromptSubmit,
                    scope: HookEventScope::Session {
                        session_id: mutation.session_id.clone(),
                    },
                    subject: Some(text.clone()),
                    tool_name: None,
                })
                .await?
        {
            return Err(core_error(core_api::CoreError::Policy(reason)));
        }
        if !matches!(
            mode,
            ash_protocol::TaskExecution::Plan | ash_protocol::TaskExecution::Ask
        ) && matches!(&selection, TurnInstructionSelection::Setup(_))
            && let HookEventDecision::Deny { reason } = self
                .context
                .emit_hook_event(&HookEventRequest {
                    event: HookEvent::Setup,
                    scope: HookEventScope::Session {
                        session_id: mutation.session_id.clone(),
                    },
                    subject: None,
                    tool_name: None,
                })
                .await?
        {
            return Err(core_error(core_api::CoreError::Policy(reason)));
        }
        if matches!(
            &selection,
            TurnInstructionSelection::Workflow(_) | TurnInstructionSelection::Setup(_)
        ) && let HookEventDecision::Deny { reason } = self
            .context
            .emit_hook_event(&HookEventRequest {
                event: HookEvent::UserPromptExpansion,
                scope: HookEventScope::Session {
                    session_id: mutation.session_id.clone(),
                },
                subject: input.iter().find_map(|item| match item {
                    UserInput::Text { text } => Some(text.clone()),
                    _ => None,
                }),
                tool_name: None,
            })
            .await?
        {
            return Err(core_error(core_api::CoreError::Policy(reason)));
        }
        if tool_mode != ash_protocol::ToolMode::Direct
            && let Some(config) = &self.config
            && !features::Feature::CodeMode.enabled(
                &config
                    .read_snapshot_async()
                    .await
                    .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
                    .values
                    .features,
            )
        {
            return Err(RpcError::new(-32125, AppServerErrorName::FeatureDisabled));
        }
        self.context.refresh_analytics()?;
        let (model, model_routing) = self
            .resolve_turn_model(
                &thread_before,
                model_selection,
                &input,
                mode,
                reasoning_effort,
            )
            .await?;
        let base = thread_before
            .agent_configuration()
            .and_then(|agent| agent.base_instructions.clone())
            .unwrap_or_else(|| ash_prompts::AGENT_INSTRUCTIONS.freeze());
        let base = if base
            .model_guidance()
            .is_some_and(|guidance| guidance.model() == model.as_ref())
        {
            base
        } else {
            self.model_instructions.for_turn(base, model.as_ref())
        };
        let guidance = base
            .model_guidance()
            .cloned()
            .expect("Agent base records its model selection");
        let mut review_scope = None;
        let (workflow, instructions) = match selection {
            TurnInstructionSelection::Agent => (None, base),
            TurnInstructionSelection::TaskCommand => (None, base.with_task_command(Some(mode))),
            TurnInstructionSelection::Review => {
                let agent = self
                    .context
                    .resolve_code_review_agent()
                    .map_err(core_error)?;
                let role = agent
                    .role
                    .expect("Code Review has a resolved built-in role");
                let definition = role
                    .definition
                    .expect("Code Review has a frozen role definition");
                let prompt = ash_protocol::TurnInstructions::new(
                    "agent-roles",
                    role.name,
                    definition.content_digest.to_string(),
                    role.instructions,
                )
                .expect("validated Code Review instructions");
                let mut prompt = prompt.with_shared(&base);
                if let Some(asset) = guidance
                    .messages()
                    .and_then(|messages| messages.review.as_ref())
                {
                    let review = ash_protocol::TurnInstructions::new(
                        &asset.owner,
                        &asset.id,
                        &asset.revision,
                        &asset.body,
                    )
                    .expect("validated model review instructions");
                    prompt = prompt.with_shared(&review);
                }
                review_scope = Some(agent.capability_scope);
                (None, prompt)
            }
            TurnInstructionSelection::Setup(prompt) => (None, prompt.with_shared(&base)),
            TurnInstructionSelection::Workflow(command) => (Some(command), base),
        };
        let instructions = instructions
            .with_window(mutation.window.map(ash_prompts::window_instructions))
            .with_task_instructions(&task_command_templates::instructions(mode))
            .with_model_guidance(guidance);
        let advisor_default = self
            .config_snapshot()
            .await
            .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
            .and_then(|snapshot| snapshot.values.advisor);
        let advisor = if advisor_default
            .as_ref()
            .is_some_and(|config| !config.enabled)
        {
            None
        } else if kind == ash_protocol::TurnKind::Advisor {
            advisor_default.clone()
        } else {
            thread_before.advisor.resolve(advisor_default.as_ref())
        };
        if kind == ash_protocol::TurnKind::Advisor && advisor.is_none() {
            return Err(RpcError::new(-32602, AppServerErrorName::AdvisorDisabled));
        }
        let (allowed_tools, activated_skills) = match review_scope {
            Some(scope) => (Some(scope.tools), scope.skills),
            None => (
                None,
                thread_before
                    .agent_configuration()
                    .map(|agent| agent.capability_scope.skills.clone())
                    .unwrap_or_default(),
            ),
        };
        let _environment_runtime = self.environment_runtime_gate.lock().await;
        let is_workflow = workflow.is_some();
        let mut workflow_child = None;
        // Explicit product requests use their initiating host for the Turn's absolute
        // directory paths, including managed checkouts. Capability negotiation selects
        // disk for headless hosts; delegated Agents retain their own directory policy.
        let document_mode = crate::client_host::TextDocumentMode::Client;
        let request = core_api::SubmitTurnRequest {
            context_policy: self
                .config_snapshot()
                .await
                .map_err(|_| RpcError::new(-32030, AppServerErrorName::ConfigUnavailable))?
                .map(|snapshot| snapshot.values.context)
                .unwrap_or_default(),
            command_id: mutation.command_id,
            expected_sequence: SequenceExpectation::Exact(mutation.expected_sequence),
            model,
            model_routing,
            reasoning_effort,
            advisor,
            kind,
            instructions,
            approval_mode,
            tool_mode,
            allowed_tools,
            activated_skills,
            input,
        };
        let receipt = if let Some(command) = workflow {
            let result = self
                .context
                .submit_workflow(
                    &thread_id,
                    command,
                    request,
                    mutation.connection_id,
                    document_mode,
                    mutation.ide_window_id.as_deref(),
                    self.turn_precondition.as_ref(),
                )
                .await
                .map_err(core_error)?;
            workflow_child = result.child;
            core_api::TurnReceipt {
                turn_id: result.turn_id,
                sequence: result.sequence,
            }
        } else {
            self.context
                .submit_bound_turn_with_ide(
                    &thread_id,
                    request,
                    mutation.connection_id,
                    document_mode,
                    mutation.ide_window_id.as_deref(),
                    self.turn_precondition.as_ref(),
                )
                .await
                .map_err(core_error)?
        };
        if is_workflow {
            self.notify_thread_updates(&thread_id, thread_before.sequence)
                .await?;
            if let Some(child) = workflow_child {
                self.notify_thread_updates(&child, 0).await?;
            }
        }
        Ok(turn_start_result(receipt))
    }

    async fn start_shell_turn_request(
        &self,
        mutation: ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        approval_mode: ash_protocol::ApprovalMode,
        command: String,
        working_directory: String,
    ) -> Result<TurnStartResult, RpcError> {
        let thread_before = self
            .read_session_thread(&mutation.session_id, &thread_id)
            .await?;
        if thread_before.status != ThreadStatus::Active {
            return Err(RpcError::new(
                -32010,
                AppServerErrorName::CoreOperationFailed,
            ));
        }
        let (program, arguments) = self
            .context
            .terminal_service()
            .await?
            .default_shell_command(&command);
        let receipt = self
            .context
            .agent_runtime()
            .submit_shell(
                &thread_id,
                core_api::SubmitShellRequest {
                    command_id: mutation.command_id,
                    expected_sequence: SequenceExpectation::Exact(mutation.expected_sequence),
                    approval_mode,
                    invocation: ShellTurnInvocation {
                        command,
                        program,
                        arguments,
                        working_directory,
                    },
                },
            )
            .await
            .map_err(core_error)?;
        Ok(turn_start_result(receipt))
    }

    async fn start_context_compaction_request(
        &self,
        mutation: ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        retention_prompt: Option<String>,
    ) -> Result<TurnStartResult, RpcError> {
        let thread = self
            .read_session_thread(&mutation.session_id, &thread_id)
            .await?;
        if thread.status != ThreadStatus::Active {
            return Err(RpcError::new(
                -32010,
                AppServerErrorName::CoreOperationFailed,
            ));
        }
        let model = self
            .model_catalog
            .configured_default()
            .await
            .map_err(core_error)?;
        let receipt = self
            .context
            .agent_runtime()
            .compact_thread(
                &thread_id,
                core_api::CompactThreadRequest {
                    command_id: mutation.command_id,
                    expected_sequence: SequenceExpectation::Exact(mutation.expected_sequence),
                    compact_guidance: self
                        .model_instructions
                        .resolve(model.as_ref())
                        .messages()
                        .and_then(|messages| messages.compact.clone()),
                    model,
                    retention_prompt,
                },
            )
            .await
            .map_err(core_error)?;
        Ok(turn_start_result(receipt))
    }

    pub(super) async fn interrupt_turn_request(
        &self,
        mutation: ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        turn_id: ash_protocol::TurnId,
    ) -> Result<TurnInterruptResult, RpcError> {
        self.read_session_thread(&mutation.session_id, &thread_id)
            .await?;
        let sequence = self
            .context
            .agent_runtime()
            .interrupt_turn(
                &thread_id,
                InterruptTurnRequest {
                    command_id: mutation.command_id,
                    expected_sequence: SequenceExpectation::Exact(mutation.expected_sequence),
                    turn_id,
                },
            )
            .await
            .map_err(core_error)?;
        Ok(TurnInterruptResult { sequence })
    }

    async fn steer_turn_request(
        &self,
        mutation: ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        turn_id: ash_protocol::TurnId,
        input: Vec<InputItem>,
    ) -> Result<TurnSteerResult, RpcError> {
        let thread = self
            .read_session_thread(&mutation.session_id, &thread_id)
            .await?;
        let turn = thread
            .turns
            .iter()
            .find(|turn| turn.turn_id == turn_id)
            .ok_or_else(|| RpcError::new(-32011, AppServerErrorName::CoreOperationFailed))?;
        let subscription = match turn.model.as_ref() {
            Some(model) => {
                self.model_catalog
                    .current_access(model)
                    .await
                    .map_err(core_error)?
                    == ModelAccess::Subscription
            }
            None => false,
        };
        if subscription
            && input.iter().any(|item| {
                !matches!(
                    item,
                    InputItem::Text { .. }
                        | InputItem::Context { .. }
                        | InputItem::LocalAttachment { .. }
                        | InputItem::ChatReference { .. }
                        | InputItem::HostResource { .. }
                        | InputItem::Issue { .. }
                        | InputItem::ToolSelection { .. }
                )
            })
        {
            return Err(RpcError::new(
                -32010,
                AppServerErrorName::CoreOperationFailed,
            ));
        }
        let input = self
            .normalize_input(mutation.connection_id, &mutation.session_id, input)
            .await?;
        if resolve_task_command(&input, ash_protocol::CommandInterpretation::Product).is_some() {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let receipt = self
            .context
            .agent_runtime()
            .steer_turn(
                &thread_id,
                SteerTurnRequest {
                    command_id: mutation.command_id,
                    expected_sequence: SequenceExpectation::Exact(mutation.expected_sequence),
                    turn_id,
                    input,
                },
            )
            .await
            .map_err(core_error)?;
        Ok(TurnSteerResult {
            turn_id: receipt.turn_id,
            sequence: receipt.sequence,
        })
    }

    async fn cancel_user_input_request(
        &self,
        connection_id: u64,
        session_id: &ash_protocol::SessionId,
        thread_id: &ash_protocol::ThreadId,
        turn_id: &ash_protocol::TurnId,
        request_id: &ash_protocol::RequestId,
    ) -> Result<TurnInteractionResolveResult, RpcError> {
        let _environment_runtime = self.environment_runtime_gate.lock().await;
        let runtime = self.context.agent_runtime();
        let thread = runtime.read_thread(thread_id).await.map_err(core_error)?;
        let is_pending_question = thread.session_id == *session_id
            && thread.turns.iter().any(|turn| {
                turn.turn_id == *turn_id
                    && turn
                        .pending_interaction
                        .as_ref()
                        .is_some_and(|interaction| {
                            interaction.request_id == *request_id
                                && matches!(
                                    interaction.request,
                                    ash_protocol::AgentRequest::UserInput { .. }
                                )
                        })
            });
        if !is_pending_question
            || !self
                .updates
                .is_agent_interaction_owner(connection_id, request_id)
        {
            return Err(RpcError::new(
                -32030,
                AppServerErrorName::AgentInteractionNotOwner,
            ));
        }
        if self
            .updates
            .is_agent_interaction_expired(request_id, super::update_broker::unix_time_millis())
        {
            return Err(RpcError::new(
                -32031,
                AppServerErrorName::AgentInteractionExpired,
            ));
        }
        runtime
            .cancel_interaction(
                thread_id,
                turn_id,
                request_id,
                ash_protocol::InteractionCancelReason::UserCancelled,
            )
            .await
            .map_err(core_error)?;
        let sequence = runtime
            .read_thread(thread_id)
            .await
            .map_err(core_error)?
            .sequence;
        Ok(TurnInteractionResolveResult { sequence })
    }

    async fn resolve_turn_interaction_request(
        &self,
        connection_id: u64,
        mutation: ThreadMutation,
        thread_id: ash_protocol::ThreadId,
        turn_id: ash_protocol::TurnId,
        request_id: ash_protocol::RequestId,
        response: ash_protocol::AgentResponse,
    ) -> Result<TurnInteractionResolveResult, RpcError> {
        let _environment_runtime = self.environment_runtime_gate.lock().await;
        let before = self
            .context
            .agent_runtime()
            .read_thread(&thread_id)
            .await
            .map_err(core_error)?;
        if before.session_id != mutation.session_id {
            return Err(RpcError::new(
                -32010,
                AppServerErrorName::CoreOperationFailed,
            ));
        }
        let request = ResolveTurnInteractionRequest {
            command_id: mutation.command_id,
            expected_sequence: SequenceExpectation::Exact(mutation.expected_sequence),
            turn_id,
            request_id,
            response,
        };
        // Delivery ownership ends at resolution. Exact retries use Core's durable command
        // receipt, including after reconnect, instead of retaining stale broker assignments.
        if let Some(sequence) = self
            .context
            .agent_runtime()
            .replay_interaction_resolution(&thread_id, &request)
            .await
            .map_err(core_error)?
        {
            return Ok(TurnInteractionResolveResult { sequence });
        }
        if !self
            .updates
            .is_agent_interaction_owner(connection_id, &request.request_id)
        {
            return Err(RpcError::new(
                -32030,
                AppServerErrorName::AgentInteractionNotOwner,
            ));
        }
        if self.updates.is_agent_interaction_expired(
            &request.request_id,
            super::update_broker::unix_time_millis(),
        ) {
            return Err(RpcError::new(
                -32031,
                AppServerErrorName::AgentInteractionExpired,
            ));
        }
        let sequence = self
            .context
            .agent_runtime()
            .resolve_interaction(&thread_id, request)
            .await
            .map_err(core_error)?;
        Ok(TurnInteractionResolveResult { sequence })
    }

    pub(super) async fn session_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<Session, RpcError> {
        self.session_result(session_id)
            .await
            .map(|result| result.session)
    }

    pub(super) async fn session_result(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionResult, RpcError> {
        let view = self
            .context
            .agent_runtime()
            .read_session(session_id)
            .await
            .map_err(core_error)?;
        // Core writes root facts and branch management into one durable catalog. Detailed
        // reads share that source instead of maintaining a second status classifier here.
        let session = self
            .context
            .agent_runtime()
            .read_session_catalog(session_id)
            .await
            .map_err(core_error)?
            .ok_or_else(|| core_error(core_api::CoreError::NotFound(session_id.to_string())))?;
        let agent_tree = view.agent_tree;
        Ok(ash_app_server_protocol::protocol::session::SessionResult {
            environment_applied: None,
            resource_stops: self
                .context
                .session_environments()
                .resource_stops(session_id),
            worktree_start_applied: None,
            session,
            agent_tree,
        })
    }

    pub(super) async fn session_views(&self) -> Result<Vec<Session>, RpcError> {
        self.context
            .agent_runtime()
            .list_sessions()
            .await
            .map_err(core_error)
    }

    pub(super) async fn session_catalog_view(
        &self,
        session_id: &ash_protocol::SessionId,
    ) -> Result<Option<Session>, RpcError> {
        self.context
            .agent_runtime()
            .read_session_catalog(session_id)
            .await
            .map_err(core_error)
    }

    pub(super) async fn notify_thread_updates(
        &self,
        thread_id: &ash_protocol::ThreadId,
        after_sequence: u64,
    ) -> Result<(), RpcError> {
        let updates = self
            .context
            .agent_runtime()
            .thread_updates_after(thread_id, after_sequence)
            .await
            .map_err(core_error)?;
        self.updates.publish_thread(thread_id, &updates);
        Ok(())
    }
}

fn thread_mutation(
    mutation: SessionMutation,
    expected_sequence: u64,
    connection: &ConnectionState,
) -> ThreadMutation {
    ThreadMutation {
        window: connection.window(),
        ide_window_id: None,
        connection_id: Some(connection.connection_id),
        command_id: mutation.command_id,
        session_id: mutation.session_id,
        expected_sequence,
    }
}

impl<'ctx, C: AgentRequestProcessorContext + ?Sized> AgentRequestProcessor<'ctx, C> {
    pub(super) async fn normalize_input(
        &self,
        owner: Option<u64>,
        session_id: &ash_protocol::SessionId,
        input: Vec<InputItem>,
    ) -> Result<Vec<UserInput>, RpcError> {
        if input
            .iter()
            .filter(|item| matches!(item, InputItem::ToolSelection { .. }))
            .count()
            > 1
        {
            return Err(core_error(core_api::CoreError::InvalidInput(
                "Turn input may contain only one tool selection".into(),
            )));
        }
        let mut normalized = Vec::with_capacity(input.len());
        for item in input {
            normalized.push(match item {
                InputItem::Issue { number } => {
                    if number == 0 {
                        return Err(core_error(core_api::CoreError::InvalidInput(
                            "Issue number must be positive".into(),
                        )));
                    }
                    UserInput::Context {
                        local_attachment: None,
                        source_url: None,
                        name: "issue".into(),
                        content: format!("[issue #{number}]"),
                    }
                }
                InputItem::Text { text } => UserInput::Text { text },
                InputItem::LocalAttachment { uri, kind } => {
                    crate::local_attachments::input(uri, kind).ok_or_else(|| {
                        core_error(core_api::CoreError::InvalidInput(
                            "Invalid or unavailable local attachment".into(),
                        ))
                    })?
                }
                InputItem::ChatReference {
                    name,
                    session_id,
                    thread_id,
                } => UserInput::ChatReference {
                    name,
                    session_id,
                    thread_id,
                },
                InputItem::Context {
                    name,
                    content,
                    source_url,
                } => {
                    if source_url.as_ref().is_some_and(|source| {
                        source.len() > 4096
                            || url::Url::parse(source).map_or(true, |url| {
                                url.scheme() != "https"
                                    || url.host_str().is_none()
                                    || !url.username().is_empty()
                                    || url.password().is_some()
                            })
                    }) {
                        return Err(core_error(core_api::CoreError::InvalidInput(
                            "context source must be an HTTPS URL without credentials".into(),
                        )));
                    }
                    UserInput::Context {
                        name,
                        content,
                        local_attachment: None,
                        source_url,
                    }
                }
                InputItem::HostResource { name, resource } => {
                    let owner = owner
                        .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))?;
                    UserInput::Context {
                        local_attachment: None,
                        source_url: None,
                        name,
                        content: self.context.read_host_context(owner, &resource).await?,
                    }
                }
                InputItem::ToolSelection {
                    deep_search,
                    disabled,
                    scope,
                    artifact,
                } => {
                    if artifact.as_ref().is_some_and(|intent| !intent.is_valid()) {
                        return Err(core_error(core_api::CoreError::InvalidInput(
                            "Invalid artifact binding".into(),
                        )));
                    }
                    if disabled.len() > 4096
                        || disabled
                            .iter()
                            .collect::<std::collections::BTreeSet<_>>()
                            .len()
                            != disabled.len()
                    {
                        return Err(core_error(core_api::CoreError::InvalidInput(
                            "Tool selection must contain at most 4096 unique tool names".into(),
                        )));
                    }
                    UserInput::ToolSelection {
                        deep_search,
                        artifact,
                        disabled,
                        allowed: scope
                            .as_ref()
                            .map(|scope| self.context.agent_runtime().resolve_tool_scope(scope))
                            .transpose()
                            .map_err(core_error)?,
                    }
                }
                InputItem::AudioAttachment { attachment } => {
                    UserInput::AudioAttachment { attachment }
                }
                InputItem::Audio { url } => UserInput::Audio { url },
                InputItem::ImageAttachment { attachment } => {
                    UserInput::ImageAttachment { attachment }
                }
                InputItem::Image { url } => UserInput::Image { url },
                InputItem::Instruction { path } => {
                    self.context.attach_instruction(session_id, &path)?
                }
                InputItem::Skill { skill } => UserInput::Skill { skill },
            });
        }
        if let Some(intent) = ash_protocol::ArtifactIntent::from_input(&normalized) {
            let context = app_tools::artifact_context(intent);
            let index = normalized
                .iter()
                .position(|item| matches!(item, UserInput::Text { .. }))
                .unwrap_or(normalized.len());
            normalized.insert(index, context);
        }
        Ok(normalized)
    }
}

fn rewrite_phase_command_id(
    operation_id: &ash_protocol::CommandId,
    phase: RewritePhase,
) -> Result<ash_protocol::CommandId, RpcError> {
    ash_protocol::CommandId::new(format!(
        "session-rewrite/{}/{}",
        phase.as_str(),
        operation_id.as_str()
    ))
    .map_err(|_| RpcError::new(-32602, AppServerErrorName::InvalidParams))
}

fn thread_read_error(thread_id: &ash_protocol::ThreadId, error: core_api::CoreError) -> RpcError {
    // A missing history cursor or related resource must not invalidate the thread.
    let missing = matches!(&error, core_api::CoreError::NotFound(id) if id == thread_id.as_str());
    let mut rpc = core_error(error);
    if missing {
        rpc.message = AppServerErrorName::ThreadNotFound;
    }
    rpc
}

fn history_window(
    history: ThreadSnapshotHistory,
) -> Result<thread_store::ThreadHistoryWindow, RpcError> {
    let limit = match &history {
        ThreadSnapshotHistory::Latest { turn_limit, .. }
        | ThreadSnapshotHistory::Before { turn_limit, .. } => *turn_limit,
    };
    if limit == 0 || limit > MAX_THREAD_SNAPSHOT_TURNS {
        return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
    }
    let turn_limit = std::num::NonZeroU32::new(limit).expect("history page size was validated");
    Ok(match history {
        ThreadSnapshotHistory::Latest { .. } => {
            thread_store::ThreadHistoryWindow::Latest { turn_limit }
        }
        ThreadSnapshotHistory::Before { turn_id, .. } => {
            thread_store::ThreadHistoryWindow::Before {
                turn_id,
                turn_limit,
            }
        }
    })
}

const TOOL_RESULT_PREVIEW_BYTES: usize = 4 * 1024;
const TOOL_RESULT_PAGE_BYTES: usize = 64 * 1024;

fn clip_text(text: &mut String, budget: usize) -> bool {
    if text.len() <= budget {
        return false;
    }
    *text = text[..text.floor_char_boundary(budget)].to_owned();
    true
}

fn preview_tool_results(thread: &mut ash_protocol::Thread) -> Vec<ToolResultPreview> {
    let mut previews = Vec::new();
    for turn in &mut thread.turns {
        // Advisor and interactive shell results carry structured presentation data.
        // An MCP App consumes its original tool result through the app bridge.
        let calls = turn
            .items
            .iter()
            .filter_map(|item| match item {
                ThreadItem::ToolCall {
                    name, tool_call_id, ..
                } if !matches!(name.as_str(), "advisor" | "shell-session") => {
                    Some(tool_call_id.clone())
                }
                _ => None,
            })
            .collect::<std::collections::BTreeSet<_>>();
        for (ordinal, item) in turn.items.iter_mut().enumerate() {
            let ThreadItem::ToolResult {
                item_id,
                turn_id,
                tool_call_id,
                text,
                content,
                ..
            } = item
            else {
                continue;
            };
            if !calls.contains(tool_call_id) || content.iter().flatten().any(|part| matches!(
                part, ContentPart::Artifact { artifact } if matches!(artifact.source, ash_protocol::ToolOutputArtifactSource::McpApp { .. })
            )) {
                continue;
            }
            let Ok(item_ordinal) = u32::try_from(ordinal) else {
                continue;
            };
            let mut budget = TOOL_RESULT_PREVIEW_BYTES;
            let mut has_parts = false;
            let mut parts_clipped = false;
            for part in content.iter_mut().flatten() {
                if let ContentPart::Text(text) = part {
                    if has_parts {
                        budget = budget.saturating_sub(1);
                    }
                    has_parts = true;
                    if clip_text(text, budget) {
                        parts_clipped = true;
                        budget = 0;
                    } else {
                        budget -= text.len();
                    }
                }
            }
            let text_clipped = clip_text(text, TOOL_RESULT_PREVIEW_BYTES);
            if parts_clipped || (!has_parts && text_clipped) {
                previews.push(ToolResultPreview {
                    turn_id: turn_id.clone(),
                    item_id: item_id.clone(),
                    item_ordinal,
                });
            }
        }
    }
    previews
}

/// Page the same literal text that the tool Result disclosure displays. Part indexes in
/// the original Item remain unchanged, including media and interactive app coordinates.
fn tool_result_text_page(
    text: &str,
    content: &[ContentPart],
    offset: u64,
) -> Option<ToolResultTextReadResult> {
    let mut skip = usize::try_from(offset).ok()?;
    let mut text_parts = content.iter().filter_map(|part| match part {
        ContentPart::Text(text) => Some(text.as_str()),
        _ => None,
    });
    let first = text_parts.next().unwrap_or(text);
    let segments = std::iter::once(first).chain(text_parts.flat_map(|text| ["\n", text]));
    let mut page = String::new();
    for segment in segments {
        if skip >= segment.len() {
            skip -= segment.len();
            continue;
        }
        let remaining = segment.get(skip..)?;
        skip = 0;
        let end = remaining.floor_char_boundary(TOOL_RESULT_PAGE_BYTES - page.len());
        page.push_str(&remaining[..end]);
        if end < remaining.len() {
            return Some(ToolResultTextReadResult {
                next_offset: Some(offset + page.len() as u64),
                text: page,
            });
        }
    }
    (skip == 0).then_some(ToolResultTextReadResult {
        text: page,
        next_offset: None,
    })
}

fn turn_start_result(receipt: core_api::TurnReceipt) -> TurnStartResult {
    TurnStartResult {
        turn_id: receipt.turn_id,
        sequence: receipt.sequence,
    }
}

fn tool_source_groups(
    tools: &[AgentToolCapabilityDto],
) -> Result<Vec<AgentToolSourceGroupDto>, RpcError> {
    let mut tool_sets = std::collections::BTreeMap::new();
    for tool in tools
        .iter()
        .filter(|tool| tool.exposure != ToolExposureDto::Hidden)
    {
        // Source identity excludes catalog generations and remote tool names so a group's
        // identity survives reconnects and does not merge independent MCP servers.
        let source_id = tool
            .source_chain
            .iter()
            .rev()
            .find_map(|source| match source {
                ash_protocol::ToolSourceProvenance::Mcp { server_id, .. } => {
                    Some(server_id.to_string())
                }
                ash_protocol::ToolSourceProvenance::Plugin { plugin_id, .. } => {
                    Some(plugin_id.to_string())
                }
                ash_protocol::ToolSourceProvenance::Extension { id } => Some(id.clone()),
                ash_protocol::ToolSourceProvenance::Product { component } => {
                    Some(component.clone())
                }
                ash_protocol::ToolSourceProvenance::Dynamic { .. }
                | ash_protocol::ToolSourceProvenance::System { .. } => None,
            })
            .unwrap_or_default();
        let id = serde_json::to_string(&(tool.source, &source_id))
            .map_err(|_| RpcError::new(-32603, AppServerErrorName::InternalError))?;
        let group = tool_sets
            .entry(id.clone())
            .or_insert_with(|| AgentToolSourceGroupDto {
                id,
                source: tool.source,
                source_id,
                tools: Vec::new(),
            });
        group.tools.push(tool.name.clone());
    }
    Ok(tool_sets.into_values().collect())
}

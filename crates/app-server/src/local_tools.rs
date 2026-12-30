use ash_action_policy::ActionClassifier;
use ash_action_policy::ActionPolicyEngine;
use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::FileWriteReview;
use ash_action_policy::ResolvedAction;
use ash_action_policy::ReviewFailurePolicy;
use ash_action_policy::SandboxCompatibility;
use ash_action_policy::ShellReview;
use ash_apply_patch::ApplyPatchLimits;
use ash_apply_patch::ApplyPatchTool;
use ash_async_utils::CancellationToken;
use ash_config::DirExecPolicyConfig;
use ash_config::DirId;
use ash_config::ResolvedConfig;
use ash_config::UserExecPolicyConfig;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolService;
use ash_execpolicy::ExecPolicyActionKind;
use ash_execpolicy::ExecPolicyDefault;
use ash_execpolicy::ExecPolicyEffect;
use ash_execpolicy::ExecPolicyLayer;
use ash_execpolicy::ExecPolicyLayerId;
use ash_execpolicy::ExecPolicyLayerKind;
use ash_execpolicy::ExecPolicyRule;
use ash_execpolicy::ExecPolicyRuleId;
use ash_execpolicy::ExecPolicySelector;
use ash_execpolicy::ExecPolicySnapshot;
use ash_file_access::Authorization;
use ash_file_access::Dir;
use ash_file_access::Permission as DirPermission;
use ash_install_context::ExecutableCandidates;
use ash_install_context::InstallContext;
use ash_install_context::ManagedExecutable;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::AssessmentId;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ClassifierAssessment;
use ash_protocol::ClassifierRecommendation;
use ash_protocol::ProcessInvocationKind;
use ash_protocol::ToolCall;
use ash_sandboxing::FileSystemAccess;
use ash_sandboxing::NetworkAccess;
use ash_sandboxing::PatternMatchTiming;
use ash_sandboxing::SandboxBackend;
use ash_sandboxing::SandboxPathAccess;
use ash_sandboxing::SandboxPathRule;
use ash_sandboxing::SandboxPolicy;
use ash_sandboxing::SandboxScope;
use ash_shell_command::ApprovalPolicy;
use ash_shell_command::ApprovalRequirement;
use ash_shell_command::CommandExecutionAuthority;
use ash_shell_command::ExecutionError;
use ash_shell_command::RipgrepDiscoveryError;
use ash_shell_command::RipgrepExecutable;
use ash_shell_command::ShellCommandLimits;
use ash_shell_command::ShellCommandRequest;
use ash_shell_command::ShellCommandTool;
use ash_shell_command::shell_review;
use ash_shell_command::shell_review::Redirect;
use ash_shell_command::shell_review::ShellInvocation;
use ash_tools::ToolPayload;
use core_api::ActionPolicyService;
use core_api::CoreError;
use serde_json::json;
use std::fmt;
use std::path::Component;
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::LazyLock;
use std::time::Duration;

use crate::dir_grants::DirGrants;
use crate::tool_composition::ToolCompositionError;
use crate::tool_composition::ToolSource;
use crate::tool_composition::executor::PreparedToolExecution;
use crate::tool_composition::executor::ToolExecutorReviewer;

mod grep_output;
mod permission_requests;
mod suite;

pub(crate) use suite::CommandTerminalAction;
pub(crate) use suite::CommandTerminalService;
pub(crate) use suite::CommandTerminalTarget;
pub(crate) use suite::LocalToolSuite;
pub(crate) use suite::PluginFileAccess;
pub(crate) use suite::PluginFileOperation;
pub(crate) use suite::suite_file_permission;

const LOCAL_GRANT_SNAPSHOT_REVISION: &str = "local-static-grants-v1";
const LOCAL_REVIEWER_POLICY_REVISION: &str = "local-execution-review-v8";
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_OUTPUT_BYTES: usize = 256 * 1024;

pub(crate) struct LocalToolComposition {
    suite: Arc<dyn ToolService>,
    plugin_files: Option<Arc<dyn PluginFileAccess>>,
    services: Vec<Arc<dyn ToolService>>,
    policy: Arc<dyn ActionPolicyService>,
    action_policy_revision: ActionPolicyRevision,
    executors: Vec<LocalExecutorContribution>,
    command_terminals: Option<Arc<dyn CommandTerminalService>>,
}

/// Durable configuration inputs used to compose the local Agent Tool suite.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LocalToolConfig {
    execution: ash_config::ExecutionConfig,
    pub(super) requirements: Result<ash_config::ManagedPermissions, ash_config::ConfigError>,
    user: UserExecPolicyConfig,
    permissions: ash_config::PermissionsConfig,
    dir_config: Option<(DirId, DirExecPolicyConfig)>,
}

impl Default for LocalToolConfig {
    fn default() -> Self {
        Self::from_resolved(&ResolvedConfig::default())
    }
}

impl LocalToolConfig {
    /// Shares file-tool profile and managed ceilings with browser upload reads.
    pub(crate) fn file_access_policy(
        &self,
    ) -> Result<ash_file_access::PathAccessPolicy, LocalToolError> {
        let requirements = self
            .requirements
            .as_ref()
            .map_err(|error| LocalToolError::policy(error.clone()))?;
        let (profile, _) = self.sandbox_configuration()?;
        let mut policy = profile.path_policy().map_err(LocalToolError::policy)?;
        if requirements.values.maximum_file_system == Some(ash_protocol::SandboxMode::ReadOnly) {
            policy = policy.intersect(
                &ash_file_access::PathAccessPolicy::new(
                    ash_file_access::PathAccess::ReadOnly,
                    vec![],
                )
                .map_err(LocalToolError::policy)?,
            );
        }
        Ok(policy)
    }
    /// The store owns execution rules; remote operation snapshots must not wait for local tool recomposition.
    pub(crate) fn with_current_user_policy(mut self, user: UserExecPolicyConfig) -> Self {
        self.user = user;
        self
    }

    pub(crate) fn networking_matches(&self, user: &UserExecPolicyConfig) -> bool {
        let needs_managed = user
            .rules
            .iter()
            .any(|rule| rule.selector().targets_network());
        !needs_managed
            || self.common_policy_snapshot(None).is_ok_and(|snapshot| {
                snapshot
                    .layers()
                    .iter()
                    .flat_map(|layer| layer.rules())
                    .any(|rule| rule.selector().targets_network())
            })
    }

    pub(crate) fn from_resolved(config: &ResolvedConfig) -> Self {
        Self {
            execution: config.execution,
            requirements: ash_config::load_system_permission_requirements(),
            user: config.exec_policy.clone(),
            permissions: config.permissions.clone(),
            dir_config: config
                .dir_config
                .as_ref()
                .map(|dir| (dir.dir_id.clone(), dir.exec_policy.clone())),
        }
    }

    pub(super) fn approval_controls(&self) -> &ash_config::ApprovalPromptControls {
        &self.permissions.approval_prompts
    }

    pub(super) fn permission_revision(&self, user: Option<&ResolvedConfig>) -> String {
        let desired = user.map(|user| user.permissions.active(user.execution));
        ActionDigest::from_canonical_bytes(
            format!(
                "{:?}:{desired:?}:{:?}:{:?}:{:?}",
                self.profile(),
                self.requirements,
                self.approval_controls(),
                user.map(|user| &user.permissions.approval_prompts)
            )
            .as_bytes(),
        )
        .as_str()
        .to_owned()
    }

    pub(super) fn matches_runtime_permissions(&self, user: &ResolvedConfig) -> bool {
        self.profile().ok() == user.permissions.active(user.execution).ok()
    }

    pub(super) fn profile(
        &self,
    ) -> Result<ash_config::ResolvedPermissionProfile, ash_config::ConfigError> {
        self.permissions.active(self.execution)
    }

    /// Resolves the same profile, managed ceilings and process authority used by local tools.
    pub(crate) fn sandbox_configuration(
        &self,
    ) -> Result<(ash_config::ResolvedPermissionProfile, SandboxPolicy), LocalToolError> {
        let requirements = self
            .requirements
            .as_ref()
            .map_err(|error| LocalToolError::policy(error.clone()))?;
        let profile = requirements
            .values
            .constrain(
                self.permissions
                    .active(self.execution)
                    .map_err(LocalToolError::policy)?,
            )
            .map_err(LocalToolError::policy)?;
        let exec_policy = self.snapshot()?;
        let mut execution = self.execution;
        execution.command_file_access = match profile.file_system {
            ash_protocol::SandboxMode::ReadOnly => ash_config::CommandFileAccess::ReadOnly,
            ash_protocol::SandboxMode::DirectoryWrite | ash_protocol::SandboxMode::FullAccess => {
                ash_config::CommandFileAccess::DirectoryWrite
            }
        };
        execution.command_network_access = profile.network;
        let configured = configured_shell_policy(&exec_policy, execution);
        let shell_policy = SandboxPolicy::new(
            match profile.file_system {
                ash_protocol::SandboxMode::ReadOnly => FileSystemAccess::ReadOnly,
                ash_protocol::SandboxMode::DirectoryWrite => FileSystemAccess::DirectoryWrite,
                ash_protocol::SandboxMode::FullAccess => FileSystemAccess::FullAccess,
            },
            if (profile.scope == ash_config::PermissionProfileScope::AllOperations
                || requirements.values.maximum_network.is_some())
                && profile.network == ash_config::CommandNetworkAccess::Denied
            {
                NetworkAccess::Denied
            } else {
                configured.network()
            },
        )
        .with_host_acl_changes(local_acl_changes())
        .with_file_system_isolation(local_isolation());
        Ok((profile, shell_policy))
    }

    pub(crate) fn common_policy_snapshot(
        &self,
        user: Option<&UserExecPolicyConfig>,
    ) -> Result<ExecPolicySnapshot, ash_config::ConfigError> {
        ash_config::compose_exec_policy(
            ExecPolicyDefault::Continue,
            vec![
                self.requirements
                    .as_ref()
                    .map_err(Clone::clone)?
                    .values
                    .layer()?,
            ],
            user.unwrap_or(&self.user),
            self.dir_config.as_ref().map(|(id, config)| (id, config)),
        )
    }

    /// Share the configured action policy without installing any directory executors.
    pub(crate) fn profile_agent_source(
        &self,
        agents: Arc<dyn ToolService>,
    ) -> Result<ToolSource, String> {
        let policy = LocalShellPolicy {
            exec_policy: self.snapshot().map_err(|error| error.to_string())?,
            action_policy_revision: local_policy_revision(),
        };
        ToolSource::local(agents, Arc::new(policy)).map_err(|error| error.to_string())
    }

    fn snapshot(&self) -> Result<ExecPolicySnapshot, LocalToolError> {
        ash_config::compose_exec_policy(
            ExecPolicyDefault::Deny("action is outside the local Tool policy contract".into()),
            vec![
                LOCAL_EXEC_POLICY_HOST_LAYER.clone(),
                self.requirements
                    .as_ref()
                    .map_err(|error| LocalToolError::policy(error.clone()))?
                    .values
                    .layer()
                    .map_err(LocalToolError::policy)?,
            ],
            &self.user,
            self.dir_config.as_ref().map(|(dir_id, dir)| (dir_id, dir)),
        )
        .map_err(LocalToolError::policy)
    }
}

struct LocalExecutorContribution {
    executor: Arc<dyn ash_tools::ToolExecutor>,
    environment_id: ash_tools::EnvironmentId,
    reviewer: Arc<dyn ToolExecutorReviewer>,
}

pub(crate) fn compose_local_tools_with_config(
    grant: ash_file_access::Grant,
    config: &LocalToolConfig,
    dir_grants: Arc<DirGrants>,
    search: Arc<search::Service>,
    documents: Option<Arc<crate::text_document_host::TextDocumentHost>>,
    threads: Arc<ash_core::ThreadController>,
    session_environments: Arc<crate::session_environment::SessionEnvironments>,
) -> Result<LocalToolComposition, LocalToolError> {
    let requirements = config
        .requirements
        .as_ref()
        .map_err(|error| LocalToolError::policy(error.clone()))?;
    let (profile, shell_policy) = config.sandbox_configuration()?;
    let path_policy = config.file_access_policy()?;
    let grant = grant.with_path_policy(path_policy);
    let authorization = grant
        .authorize(DirPermission::ExecuteCommands)
        .map_err(|error| LocalToolError::permission(error.to_string()))?;
    let install_context = InstallContext::current();
    let sandbox = || {
        let sandbox = exec_server::LocalSandbox::new(install_context.clone());
        sandbox.build()
    };
    let ripgrep = resolve_ripgrep(&install_context).map_err(LocalToolError::ripgrep)?;
    let environment_id = ash_tools::EnvironmentId::local();
    let exec_policy = config.snapshot()?;
    let profile_policy = (config.permissions.default_profile.is_some()
        || requirements.values.has_execution_ceiling())
    .then_some(shell_policy);
    let host_contract = ash_execpolicy::ExecPolicySnapshot::new(
        ExecPolicyDefault::Continue,
        vec![LOCAL_EXEC_POLICY_HOST_LAYER.clone()],
    )
    .map_err(|error| LocalToolError::policy(ash_config::ConfigError(error.to_string())))?;
    let action_policy_revision = ash_action_policy::derive_action_policy_revision(
        host_contract.revision(),
        LOCAL_GRANT_SNAPSHOT_REVISION,
        &format!("{LOCAL_REVIEWER_POLICY_REVISION}:{profile:?}:{requirements:?}"),
    );
    let mut apply_patch = ApplyPatchTool::new(
        environment_id.clone(),
        authorization.dir().clone(),
        ApplyPatchLimits::default(),
    )
    .map_err(LocalToolError::definition)?;
    if let Some(documents) = &documents {
        apply_patch = apply_patch.with_text_document_editor(documents.clone());
    }
    let apply_patch_executor: Arc<dyn ash_tools::ToolExecutor> = Arc::new(apply_patch);
    let policy = LocalShellPolicy {
        exec_policy,
        action_policy_revision: action_policy_revision.clone(),
    };
    let mut shell = LocalShellSessions::new_with_action_policy_revision(
        authorization.clone(),
        ripgrep.clone(),
        sandbox(),
        action_policy_revision.clone(),
        shell_policy,
        Arc::new(LocalCommandEnvironments {
            sessions: session_environments,
            dirs: Arc::clone(&dir_grants),
        }),
    )?;
    shell.profile_policy = profile_policy;
    let reviewer = shell.reviewer(
        grant.clone(),
        Arc::clone(&dir_grants),
        Some(threads.clone()),
    );
    let shell_executor = Arc::clone(&shell.executor);
    let requests = permission_requests::PermissionRequests {
        threads,
        grants: Arc::clone(&dir_grants),
        authorization: authorization.clone(),
        profile,
        requirements: requirements.values.clone(),
        enabled: config.permissions.approval_prompts.permission_requests,
        revision: action_policy_revision.clone(),
    };
    let mut service =
        LocalToolSuite::new(shell, search, dir_grants, grant).with_permission_requests(requests);
    if let Some(documents) = documents {
        service = service.with_text_document_editor(documents);
    }
    let service = Arc::new(service);
    Ok(LocalToolComposition {
        suite: service.clone(),
        plugin_files: Some(service.clone()),
        services: Vec::new(),
        command_terminals: Some(service),
        policy: Arc::new(policy),
        action_policy_revision,
        executors: vec![
            LocalExecutorContribution {
                executor: shell_executor,
                environment_id: environment_id.clone(),
                reviewer: Arc::clone(&reviewer),
            },
            LocalExecutorContribution {
                executor: apply_patch_executor,
                environment_id,
                reviewer,
            },
        ],
    })
}

impl LocalToolComposition {
    #[cfg(test)]
    pub(crate) fn without_executors(
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Self {
        Self {
            suite: tools,
            plugin_files: None,
            services: Vec::new(),
            policy,
            action_policy_revision: local_policy_revision(),
            executors: Vec::new(),
            command_terminals: None,
        }
    }

    pub(crate) fn action_policy_revision(&self) -> &ActionPolicyRevision {
        &self.action_policy_revision
    }

    pub(crate) fn with_service(mut self, service: Arc<dyn ToolService>) -> Self {
        self.services.push(service);
        self
    }

    pub(crate) fn into_tool_source(self) -> Result<ToolSource, ToolCompositionError> {
        let mut source = ToolSource::local(self.suite, self.policy)?;
        source.command_terminals = self.command_terminals;
        source.plugin_files = self.plugin_files;
        // Each route retains the service that owns its call and turn state.
        for service in self.services {
            source = source.with_service(service, ash_tools::ToolExposure::Direct)?;
        }
        for contribution in self.executors {
            source = source.with_executor(
                contribution.executor,
                contribution.environment_id,
                contribution.reviewer,
            );
        }
        Ok(source)
    }
}

fn resolve_ripgrep(context: &InstallContext) -> Result<RipgrepExecutable, RipgrepDiscoveryError> {
    match context.executable_candidates(ManagedExecutable::Ripgrep) {
        ExecutableCandidates::ExplicitOverride(explicit_override) => {
            RipgrepExecutable::from_override(explicit_override.variable(), explicit_override.path())
        }
        ExecutableCandidates::SearchPaths(paths) => RipgrepExecutable::discover_candidates(paths),
    }
}

struct CoreAuthorized;

impl ApprovalPolicy for CoreAuthorized {
    fn requirement_for(&self, _: &str) -> ApprovalRequirement {
        ApprovalRequirement::NotRequired
    }
}

#[derive(Default)]
struct LocalCommandEnvironments {
    sessions: Arc<crate::session_environment::SessionEnvironments>,
    dirs: Arc<DirGrants>,
}

impl LocalCommandEnvironments {
    fn resolve(
        &self,
        session: Option<&ash_protocol::SessionId>,
        thread: Option<&ash_protocol::ThreadId>,
    ) -> Result<exec_server::execution::CommandEnvironment, CoreError> {
        let mut environment = self.sessions.command_environment(session, thread)?;
        // A directory copy can live inside an unrelated checkout. Stop Git before
        // the parent, while allowing repositories created in or below the copy.
        if let Some((dir, worktree::ManagedDirKind::Directory)) =
            thread.and_then(|id| self.dirs.thread_dir_binding(id))
            && let Some(parent) = dir.canonical_path().parent()
        {
            const KEY: &str = "GIT_CEILING_DIRECTORIES";
            let existing = environment
                .variables
                .get(KEY)
                .into_iter()
                .flat_map(std::env::split_paths);
            let ceilings =
                std::env::join_paths(std::iter::once(parent.to_path_buf()).chain(existing))
                    .ok()
                    .and_then(|value| value.into_string().ok())
                    .ok_or_else(|| {
                        CoreError::Execution("Cannot encode Git directory boundary".into())
                    })?;
            environment.variables.insert(KEY.into(), ceilings);
        }
        Ok(environment)
    }
}

struct LocalShellSessions<B> {
    environments: Arc<LocalCommandEnvironments>,
    authorization: Authorization,
    ripgrep: RipgrepExecutable,
    executor: Arc<ShellCommandTool<CoreAuthorized, B>>,
    action_policy_revision: ActionPolicyRevision,
    shell_policy: SandboxPolicy,
    profile_policy: Option<SandboxPolicy>,
}

impl<B: SandboxBackend> LocalShellSessions<B> {
    #[cfg(all(test, unix))]
    fn new(
        authorization: Authorization,
        ripgrep: RipgrepExecutable,
        backend: B,
    ) -> Result<Self, LocalToolError> {
        Self::new_with_action_policy_revision(
            authorization,
            ripgrep,
            backend,
            local_policy_revision(),
            shell_sandbox(),
            Arc::default(),
        )
    }

    fn new_with_action_policy_revision(
        authorization: Authorization,
        ripgrep: RipgrepExecutable,
        backend: B,
        action_policy_revision: ActionPolicyRevision,
        shell_policy: SandboxPolicy,
        environments: Arc<LocalCommandEnvironments>,
    ) -> Result<Self, LocalToolError> {
        let shell = ShellCommandTool::new(
            ash_tools::EnvironmentId::local(),
            authorization.dir().clone(),
            backend,
            CoreAuthorized,
            ShellCommandLimits {
                timeout: DEFAULT_TIMEOUT,
                max_output_bytes: DEFAULT_OUTPUT_BYTES,
            },
        )
        .map_err(LocalToolError::definition)?;
        let shell = shell
            .with_execution_guidance(&format!(
                "{} For standalone work on supported hosts use ash:python (isolated Python with python-docx, python-pptx, openpyxl, XlsxWriter, pypdf, pypdfium2, ReportLab, Pillow, pandas and NumPy; check availability of SciPy, Matplotlib, DuckDB and PyArrow), ash:node (Node.js) or ash:office with arguments [input document, new PDF path] to export Word, Excel or PowerPoint to PDF. Never install automatically. Use the project toolchain for project commands.",
                shell_execution_guidance(shell_policy)
            ))
            .map_err(LocalToolError::definition)?;
        let commands = Arc::clone(&environments);
        let executor = Arc::new(shell.with_session_environment(move |context| {
            commands
                .resolve(context.session_id(), context.thread_id())
                .map_err(|error| error.to_string())
        }));
        Ok(Self {
            authorization,
            ripgrep,
            environments,
            executor,
            shell_policy,
            profile_policy: None,
            action_policy_revision,
        })
    }

    fn reviewer(
        &self,
        grant: ash_file_access::Grant,
        dir_grants: Arc<DirGrants>,
        threads: Option<Arc<ash_core::ThreadController>>,
    ) -> Arc<dyn ToolExecutorReviewer> {
        Arc::new(LocalExecutorReviewer {
            session_environments: Arc::clone(&self.environments.sessions),
            shell_policy: self.shell_policy,
            profile_policy: self.profile_policy,
            grant,
            threads,
            authorization: self.authorization.clone(),
            ripgrep: self.ripgrep.clone(),
            action_policy_revision: self.action_policy_revision.clone(),
            dir_grants,
        })
    }

    fn materialize_at(
        &self,
        mut request: ShellCommandRequest,
        selected_root: &Dir,
        relative: PathBuf,
    ) -> Result<ShellCommandRequest, CoreError> {
        request = request
            .with_working_directory(if relative.as_os_str().is_empty() {
                PathBuf::from(".")
            } else {
                relative
            })
            .with_dir_root(selected_root.canonical_path());
        if request.program() == "rg" {
            validate_dir_arguments(selected_root, &request)?;
        }
        let working_directory = selected_root
            .resolve_existing(request.working_directory())
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        if !working_directory.is_dir() {
            return Err(CoreError::Policy(
                "shell-command working directory must be a directory".into(),
            ));
        }
        if request.program() == "rg" {
            self.ripgrep
                .materialize(request)
                .map_err(|error| CoreError::Policy(error.to_string()))
        } else {
            Ok(request)
        }
    }

    fn prepare_session_at(
        &self,
        request: ShellCommandRequest,
        authorization: &Authorization,
        relative: PathBuf,
        scope: &SandboxScope,
    ) -> Result<ActionReviewRequest, CoreError> {
        let request = self.materialize_at(request, authorization.dir(), relative)?;
        self.review_request_scoped(&request, scope)
    }

    fn review_request_scoped(
        &self,
        request: &ShellCommandRequest,
        sandbox_scope: &SandboxScope,
    ) -> Result<ActionReviewRequest, CoreError> {
        let selected_root = request
            .dir_root()
            .map(Dir::open_local)
            .transpose()
            .map_err(|error| CoreError::Policy(error.to_string()))?
            .unwrap_or_else(|| self.authorization.dir().clone());
        let canonical_working_directory = selected_root
            .resolve_existing(request.working_directory())
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        let canonical = serde_json::to_vec(&json!({
            "program": request.program(),
            "arguments": request.arguments(),
            "working_directory": canonical_working_directory,
            "sandboxScope": {
                "commandDir": sandbox_scope.command_dir().id(),
                "grants": sandbox_scope.grants().iter().map(|grant| json!({
                    "dirId": grant.dir().id(),
                    "access": format!("{:?}", grant.access()),
                })).collect::<Vec<_>>(),
                "hiddenDirs": sandbox_scope.hidden_dirs().iter().map(Dir::id).collect::<Vec<_>>(),
                "constraints": sandbox_scope.policy_identity(),
            },
        }))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        let is_ripgrep = request.program() == self.ripgrep.path().to_string_lossy();
        let capabilities = if is_ripgrep {
            local_capabilities(&selected_root, &self.ripgrep)
        } else {
            shell_capabilities()
        };
        let sandbox = if is_ripgrep {
            read_only_sandbox()
        } else {
            sandbox_scope
                .policy_ceiling()
                .filter(|policy| policy.network() == NetworkAccess::Managed)
                .map(|_| {
                    SandboxPolicy::new(self.shell_policy.file_system(), NetworkAccess::Managed)
                        .with_host_acl_changes(local_acl_changes())
                        .with_file_system_isolation(local_isolation())
                })
                .unwrap_or(self.shell_policy)
        };
        let review = ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::LocalProcess(if is_ripgrep {
                    ProcessInvocationKind::Direct
                } else {
                    ProcessInvocationKind::Shell
                }),
                format!(
                    "run {} in {}",
                    request.program(),
                    canonical_working_directory.display()
                ),
                capabilities,
            )
            .with_command(request.program().to_owned(), request.arguments().to_vec()),
            ActionProvenance::new(ActionSource::BuiltInTool, "shell-command"),
            SandboxCompatibility::Supported(sandbox),
            self.action_policy_revision.clone(),
        );
        review_shell_invocation(
            review,
            request,
            &canonical_working_directory,
            sandbox_scope,
            sandbox,
            ShellInput::Interactive,
        )
    }
}

/// Only the explicit one-shot aliases opt into managed interpreters. Resolve before
/// constructing the action digest and never consult PATH if a selection fails.
fn resolve_agent_command(
    environments: &crate::session_environment::SessionEnvironments,
    request: ShellCommandRequest,
) -> Result<(ShellCommandRequest, Option<ash_package_store::PackageLease>), CoreError> {
    let runtime = match request.program() {
        "ash:office" if request.arguments().len() != 2 => {
            return Err(CoreError::Policy(
                "ash:office requires an input document and a new PDF path".into(),
            ));
        }
        "ash:office" | "ash:node" => ash_protocol::ToolRuntime::Node,
        "ash:python" => ash_protocol::ToolRuntime::Python,
        _ => return Ok((request, None)),
    };
    let home = environments
        .tools_home
        .get()
        .ok_or_else(|| CoreError::Policy("Agent tools require an Ash profile".into()))?;
    let tool = ash_package_store::tools::resolve(home, runtime.name()).map_err(|error| {
        CoreError::Policy(format!(
            "{}: {error}. See Settings > Environment > Agent tools on this host.",
            request.program()
        ))
    })?;
    let mut arguments = runtime.launch_arguments(request.arguments());
    if request.program() == "ash:office" {
        let converter = tool
            .path
            .parent()
            .and_then(|bin| bin.parent())
            .map(|root| root.join("office.mjs"))
            .and_then(|script| script.into_os_string().into_string().ok())
            .ok_or_else(|| CoreError::Policy("Office converter path is invalid".into()))?;
        arguments.insert(0, converter);
    }
    let path = tool
        .path
        .into_os_string()
        .into_string()
        .map_err(|_| CoreError::Policy("Tool path is not UTF-8".into()))?;
    Ok((
        request.replace_program_and_arguments(path, arguments),
        Some(tool.lease),
    ))
}

struct LocalExecutorReviewer {
    session_environments: Arc<crate::session_environment::SessionEnvironments>,
    shell_policy: SandboxPolicy,
    profile_policy: Option<SandboxPolicy>,
    grant: ash_file_access::Grant,
    threads: Option<Arc<ash_core::ThreadController>>,
    authorization: Authorization,
    ripgrep: RipgrepExecutable,
    action_policy_revision: ActionPolicyRevision,
    dir_grants: Arc<DirGrants>,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum ShellInput {
    Closed,
    Interactive,
}

fn review_shell_invocation(
    review: ActionReviewRequest,
    request: &ShellCommandRequest,
    working_directory: &Path,
    scope: &SandboxScope,
    sandbox: SandboxPolicy,
    input: ShellInput,
) -> Result<ActionReviewRequest, CoreError> {
    let (commands, redirects, allow_config_prefix) =
        match shell_review::analyze(request.program(), request.arguments()) {
            ShellInvocation::Direct => {
                let command = review
                    .action()
                    .command()
                    .expect("shell reviews have explicit argv");
                if input == ShellInput::Interactive
                    || shell_review::session_prefix(command).is_none()
                {
                    return Ok(review);
                }
                (vec![command.clone()], Vec::new(), true)
            }
            ShellInvocation::Literal {
                commands,
                redirects,
                login_shell,
            } => {
                let allow_prefix =
                    redirects.is_empty() && !login_shell && input == ShellInput::Closed;
                (commands, redirects, allow_prefix)
            }
            ShellInvocation::Opaque => (Vec::new(), Vec::new(), false),
        };
    let session_prefixes = if allow_config_prefix {
        commands
            .iter()
            .map(shell_review::session_prefix)
            .collect::<Option<Vec<_>>>()
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let requires_confirmation =
        commands.len() != 1 || !allow_config_prefix || !session_prefixes.is_empty();
    let targets = if redirects.is_empty() {
        Vec::new()
    } else {
        let filesystem = scope
            .resolve_filesystem_with_continuous_patterns(
                scope.constrain_policy(sandbox).file_system(),
            )
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        redirects
            .into_iter()
            .map(|redirect| review_shell_redirect(redirect, working_directory, scope, &filesystem))
            .collect::<Result<Vec<_>, _>>()?
    };
    Ok(review.with_shell(
        ShellReview {
            commands,
            session_prefixes,
            working_directory: working_directory.to_path_buf(),
            scope: scope.policy_identity(),
            allow_config_prefix,
            requires_confirmation,
        },
        targets,
    ))
}

fn review_shell_redirect(
    redirect: Redirect,
    working_directory: &Path,
    scope: &SandboxScope,
    filesystem: &ash_sandboxing::ResolvedFileSystem,
) -> Result<Capability, CoreError> {
    use ash_file_access::PathAccess;
    use ash_file_access::PathOperation;
    let (operation, target) = match redirect {
        Redirect::Read(target) => (PathOperation::Read, target),
        Redirect::Write(target) => (PathOperation::Write, target),
    };
    let path = working_directory.join(target);
    let denied = || {
        CoreError::Policy(format!(
            "shell redirection target is outside the permitted paths: {}",
            path.display()
        ))
    };
    let (owner, relative) = scope
        .grants()
        .iter()
        .find_map(|grant| {
            let dir = grant.dir();
            dir.strip_canonical_prefix(&path)
                .or_else(|_| ash_utils_path::strip_native_prefix(&path, dir.requested_path()))
                .ok()
                .map(|relative| (dir, relative))
        })
        .ok_or_else(denied)?;
    let canonical = match operation {
        PathOperation::Read => owner.resolve_existing(relative),
        PathOperation::Write => owner.resolve_for_write(relative),
    }
    .map_err(|_| denied())?;
    let requested = owner.canonical_path().join(relative);
    let resolved = owner
        .strip_canonical_prefix(&canonical)
        .map_err(|_| denied())?;
    for candidate in [&requested, &canonical] {
        let allowed = match operation {
            PathOperation::Read => filesystem.allows_read(candidate),
            PathOperation::Write => filesystem.allows_write(candidate),
        };
        if !allowed {
            return Err(denied());
        }
    }
    if !LOCAL_FILE_ACCESS_POLICY.allows(relative, operation)
        || !LOCAL_FILE_ACCESS_POLICY.allows(resolved, operation)
    {
        return Err(denied());
    }
    for rule in scope
        .path_rules()
        .iter()
        .filter(|rule| rule.owner() == owner)
    {
        let Some(pattern) = rule.continuous_pattern() else {
            continue;
        };
        let access = match rule.access() {
            SandboxPathAccess::Denied => PathAccess::Denied,
            SandboxPathAccess::ReadOnly => PathAccess::ReadOnly,
            SandboxPathAccess::ReadWrite => continue,
        };
        let policy = ash_file_access::PathAccessPolicy::new(
            PathAccess::ReadWrite,
            vec![ash_file_access::PathAccessRule {
                pattern: pattern.to_owned(),
                access,
            }],
        )
        .map_err(CoreError::Policy)?;
        if !policy.allows(relative, operation) || !policy.allows(resolved, operation) {
            return Err(denied());
        }
    }
    ensure_local_file_access(owner, &canonical)?;
    let kind = match operation {
        PathOperation::Read => CapabilityKind::FileRead,
        PathOperation::Write => CapabilityKind::FileWrite,
    };
    Ok(Capability::new(
        kind,
        canonical.to_str().ok_or_else(denied)?,
    ))
}

impl ToolExecutorReviewer for LocalExecutorReviewer {
    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        facts: &'a ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, PreparedToolExecution> {
        Box::pin(async move {
            let identity = facts.execution_identity().ok_or_else(|| {
                CoreError::Policy("local executors require durable caller identity".into())
            })?;
            self.prepare_for_session(
                call,
                Some(identity.session_id()),
                Some(identity.thread_id()),
            )
            .await
        })
    }
}

impl LocalExecutorReviewer {
    async fn prepare_for_session(
        &self,
        call: &ToolCall,
        session_id: Option<&ash_protocol::SessionId>,
        thread_id: Option<&ash_protocol::ThreadId>,
    ) -> Result<PreparedToolExecution, CoreError> {
        self.authorization
            .ensure_active()
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        if call.name.as_str() == "shell-command" {
            return self.prepare_shell(call, session_id, thread_id).await;
        }
        if call.name.as_str() == "apply_patch" {
            let (review, patch, authorization) = self
                .prepare_apply_patch(call, session_id, thread_id)
                .await?;
            let execution_dir = authorization.dir().canonical_path().to_path_buf();
            return Ok(PreparedToolExecution::new(
                review,
                ToolPayload::FunctionArguments(json!({"patch": patch})),
            )
            .with_dir_authorization(authorization)
            .with_execution_dir(execution_dir));
        }
        let review = match call.name.as_str() {
            _ => Err(CoreError::Policy(format!(
                "local executor reviewer does not own tool {}",
                call.name
            ))),
        }?;
        Ok(PreparedToolExecution::new(
            review,
            ToolPayload::FunctionArguments(call.arguments.clone()),
        )
        .with_dir_authorization(self.authorization.clone()))
    }

    async fn prepare_shell(
        &self,
        call: &ToolCall,
        session_id: Option<&ash_protocol::SessionId>,
        thread_id: Option<&ash_protocol::ThreadId>,
    ) -> Result<PreparedToolExecution, CoreError> {
        if call.arguments.get("dir_root").is_some() {
            return Err(CoreError::Policy(
                "shell-command dir_root is host-owned".into(),
            ));
        }
        let mut request = ShellCommandRequest::from_arguments(&ToolPayload::FunctionArguments(
            call.arguments.clone(),
        ))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        let (authorization, relative_working_directory, working_directory) = self
            .resolve_execution_dir(request.working_directory(), session_id, thread_id)
            .await?;
        request = request
            .with_working_directory(relative_working_directory)
            .with_dir_root(authorization.dir().canonical_path());
        if request.program() == "rg" {
            validate_dir_arguments(authorization.dir(), &request)?;
        }
        if !working_directory.is_dir() {
            return Err(CoreError::Policy(
                "shell-command working directory must be a directory".into(),
            ));
        }
        if request.program() == "rg" {
            request = self
                .ripgrep
                .materialize(request)
                .map_err(|error| CoreError::Policy(error.to_string()))?;
        }
        let (request, lease) = resolve_agent_command(&self.session_environments, request)?;
        let is_ripgrep = request.program() == self.ripgrep.path().to_string_lossy();
        let capabilities = if is_ripgrep {
            local_capabilities(authorization.dir(), &self.ripgrep)
        } else {
            shell_capabilities()
        };
        let sandbox = if is_ripgrep {
            read_only_sandbox()
        } else {
            self.shell_policy
        };
        let turn = match thread_id.zip(self.threads.as_ref()) {
            Some((thread, threads)) => running_turn(threads, thread).await?,
            None => None,
        };
        let file_authorizations = local_file_authorizations(
            &self.grant,
            &self.dir_grants,
            session_id,
            thread_id,
            turn.as_ref(),
        )?;
        let mut scope =
            local_sandbox_scope(&authorization, &file_authorizations, self.profile_policy)?;
        if let (Some(session), Some(thread), Some(threads)) = (session_id, thread_id, &self.threads)
        {
            let snapshot = threads.read_thread(thread).await?;
            if let Some(turn) = snapshot
                .turns
                .iter()
                .rev()
                .find(|turn| turn.status == ash_protocol::TurnStatus::Running)
                && self
                    .dir_grants
                    .has_requested_network(session, thread, &turn.turn_id)
            {
                scope = scope.with_policy_ceiling(
                    SandboxPolicy::new(FileSystemAccess::FullAccess, NetworkAccess::Managed)
                        .with_host_acl_changes(local_acl_changes())
                        .with_file_system_isolation(local_isolation()),
                );
            }
        }
        let sandbox = if scope
            .policy_ceiling()
            .is_some_and(|policy| policy.network() == NetworkAccess::Managed)
            && !is_ripgrep
        {
            SandboxPolicy::new(sandbox.file_system(), NetworkAccess::Managed)
                .with_host_acl_changes(local_acl_changes())
                .with_file_system_isolation(local_isolation())
        } else {
            sandbox
        };
        let canonical = serde_json::to_vec(&json!({
            "program": request.program(),
            "arguments": request.arguments(),
            "working_directory": working_directory,
            "sandboxDir": scope.command_dir().id(),
            "deniedPathPatterns": LOCAL_DENIED_GLOBS,
            "constraints": scope.policy_identity(),
        }))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        let review = ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::LocalProcess(if is_ripgrep {
                    ProcessInvocationKind::Direct
                } else {
                    ProcessInvocationKind::Shell
                }),
                format!(
                    "run {} in {}",
                    request.program(),
                    working_directory.display()
                ),
                capabilities,
            )
            .with_command(request.program().to_owned(), request.arguments().to_vec()),
            ActionProvenance::new(ActionSource::BuiltInTool, "shell-command"),
            SandboxCompatibility::Supported(sandbox),
            self.action_policy_revision.clone(),
        );
        let review = review_shell_invocation(
            review,
            &request,
            &working_directory,
            &scope,
            sandbox,
            ShellInput::Closed,
        )?;
        // Keep the reviewed host scope with the frozen payload. Reconstructing
        // a plain directory scope in the executor drops denied path rules.
        let mut prepared = PreparedToolExecution::new(
            review,
            ToolPayload::FunctionArguments(json!({
                "program": request.program(),
                "arguments": request.arguments(),
                "working_directory": request.working_directory(),
                "dir_root": request.dir_root(),
            })),
        )
        .with_executable_lease(lease)
        .with_dir_authorization(authorization)
        .with_sandbox_scope(scope);
        // Freeze every filesystem lease used by the reviewed sandbox, so revocation
        // during an approval wait cannot leave an extra root in the prepared process.
        for authorization in file_authorizations {
            prepared = prepared.with_dir_authorization(authorization);
        }
        Ok(prepared)
    }

    async fn resolve_execution_dir(
        &self,
        requested: &Path,
        session_id: Option<&ash_protocol::SessionId>,
        thread_id: Option<&ash_protocol::ThreadId>,
    ) -> Result<(Authorization, std::path::PathBuf, std::path::PathBuf), CoreError> {
        let thread_scope = thread_id
            .map(|thread_id| {
                self.dir_grants
                    .thread_scope(thread_id, DirPermission::ExecuteCommands)
                    .map_err(|error| CoreError::Policy(error.to_string()))
            })
            .transpose()?
            .flatten();
        if requested.is_relative() {
            let authorization = thread_scope
                .as_ref()
                .map(|scope| scope.primary().clone())
                .unwrap_or_else(|| self.authorization.clone())
                .constrained_by(self.authorization.path_policy());
            let absolute = authorization
                .dir()
                .resolve_existing(requested)
                .map_err(|error| CoreError::Policy(error.to_string()))?;
            return Ok((authorization, requested.to_path_buf(), absolute));
        }
        let mut authorizations = thread_scope
            .as_ref()
            .map(|scope| scope.authorizations().cloned().collect::<Vec<_>>())
            .unwrap_or_else(|| vec![self.authorization.clone()]);
        if !authorizations
            .iter()
            .any(|value| value.dir() == self.authorization.dir())
        {
            authorizations.push(self.authorization.clone());
        }
        if let Some(session_id) = session_id
            && let Some(snapshot) = self
                .dir_grants
                .snapshot_for(session_id, DirPermission::ExecuteCommands)
                .map_err(|error| CoreError::Policy(error.to_string()))?
        {
            authorizations.extend(snapshot.authorizations().iter().cloned());
        }
        if let (Some(session), Some(thread), Some(threads)) = (session_id, thread_id, &self.threads)
        {
            let snapshot = threads.read_thread(thread).await?;
            if let Some(turn) = snapshot
                .turns
                .iter()
                .rev()
                .find(|turn| turn.status == ash_protocol::TurnStatus::Running)
            {
                authorizations.extend(self.dir_grants.requested_authorizations(
                    session,
                    thread,
                    &turn.turn_id,
                    DirPermission::ExecuteCommands,
                ));
            }
        }
        let (authorization, relative) = authorizations
            .into_iter()
            .map(|authorization| authorization.constrained_by(self.authorization.path_policy()))
            .filter_map(|authorization| {
                authorization
                    .dir()
                    .strip_canonical_prefix(&requested)
                    .or_else(|_| {
                        ash_utils_path::strip_native_prefix(
                            &requested,
                            authorization.dir().requested_path(),
                        )
                    })
                    .ok()
                    .map(|relative| (authorization, relative.to_path_buf()))
            })
            .max_by_key(|(authorization, _)| {
                authorization.dir().canonical_path().components().count()
            })
            .ok_or_else(|| {
                CoreError::Policy(format!(
                    "shell-command working directory is not authorized: {}",
                    requested.display()
                ))
            })?;
        let relative = if relative.as_os_str().is_empty() {
            std::path::PathBuf::from(".")
        } else {
            relative
        };
        let absolute = authorization
            .dir()
            .resolve_existing(&relative)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        Ok((authorization, relative, absolute))
    }

    async fn prepare_apply_patch(
        &self,
        call: &ToolCall,
        session_id: Option<&ash_protocol::SessionId>,
        thread_id: Option<&ash_protocol::ThreadId>,
    ) -> Result<(ActionReviewRequest, String, Authorization), CoreError> {
        if call.arguments.get("dir_root").is_some() {
            return Err(CoreError::Policy(
                "apply_patch dir_root is host-owned".into(),
            ));
        }
        let patch = call
            .arguments
            .get("patch")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| CoreError::Policy("apply_patch patch must be a string".into()))?;
        let thread_scope = thread_id
            .map(|thread_id| {
                self.dir_grants
                    .thread_scope(thread_id, DirPermission::WriteFiles)
                    .map_err(|error| CoreError::Policy(error.to_string()))
            })
            .transpose()?
            .flatten();
        let mut authorizations = thread_scope
            .as_ref()
            .map(|scope| scope.authorizations().cloned().collect::<Vec<_>>())
            .unwrap_or_else(|| {
                self.grant
                    .authorize(DirPermission::WriteFiles)
                    .ok()
                    .into_iter()
                    .collect()
            });
        if let Ok(default) = self.grant.authorize(DirPermission::WriteFiles)
            && !authorizations
                .iter()
                .any(|value| value.dir() == default.dir())
        {
            authorizations.push(default);
        }
        if let Some(session_id) = session_id
            && let Some(snapshot) = self
                .dir_grants
                .snapshot_for(session_id, DirPermission::WriteFiles)
                .map_err(|error| CoreError::Policy(error.to_string()))?
        {
            authorizations.extend(snapshot.authorizations().iter().cloned());
        }
        if let (Some(session), Some(thread), Some(threads)) = (session_id, thread_id, &self.threads)
        {
            let snapshot = threads.read_thread(thread).await?;
            if let Some(turn) = snapshot
                .turns
                .iter()
                .rev()
                .find(|turn| turn.status == ash_protocol::TurnStatus::Running)
            {
                authorizations.extend(self.dir_grants.requested_authorizations(
                    session,
                    thread,
                    &turn.turn_id,
                    DirPermission::WriteFiles,
                ));
            }
        }
        let authorizations = authorizations
            .into_iter()
            .map(|authorization| authorization.constrained_by(self.authorization.path_policy()))
            .collect::<Vec<_>>();
        let relative_root = thread_scope
            .as_ref()
            .map(|scope| scope.primary().dir())
            .unwrap_or_else(|| self.authorization.dir());
        let (authorization, rewritten_patch, file_write) =
            materialize_patch_targets(&authorizations, relative_root, patch, &[])?;
        let targets = &file_write.targets;
        let capabilities = targets.iter().flat_map(|target| {
            [
                Capability::new(CapabilityKind::FileRead, target.to_string_lossy()),
                Capability::new(CapabilityKind::FileWrite, target.to_string_lossy()),
            ]
        });
        let canonical = serde_json::to_vec(&json!({
            "tool": call.name,
            "patch": patch,
            "targets": &targets,
        }))
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        let review = ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::FileSystemMutation,
                format!("apply patch to {} directory file(s)", targets.len()),
                CapabilitySet::new(capabilities),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, "apply_patch"),
            SandboxCompatibility::NotApplicable {
                reason: "apply_patch validates every target through Dir and commits host-mediated file mutations".into(),
            },
            self.action_policy_revision.clone(),
        )
        .with_file_write(file_write);
        Ok((review, rewritten_patch, authorization))
    }
}

fn materialize_patch_targets(
    authorizations: &[Authorization],
    relative_root: &Dir,
    patch: &str,
    source_aliases: &[(Dir, Authorization)],
) -> Result<(Authorization, String, FileWriteReview), CoreError> {
    let mut selected: Option<Authorization> = None;
    let mut targets = Vec::new();
    let mut rewritten = Vec::new();
    let mut protected = false;
    for line in patch.lines() {
        let operation = [
            ("*** Update File: ", true),
            ("*** Delete File: ", true),
            ("*** Add File: ", false),
            ("*** Move to: ", false),
        ]
        .into_iter()
        .find_map(|(prefix, existing)| {
            line.strip_prefix(prefix)
                .map(|path| (path, existing, prefix))
        });
        let Some((path, existing, prefix)) = operation else {
            rewritten.push(line.to_owned());
            continue;
        };
        if path.trim().is_empty() {
            return Err(CoreError::Policy(
                "apply_patch contains an empty target path".into(),
            ));
        }
        // Relative patch paths always name the execution directory, even when
        // only an extra root has write permission.
        let path = if Path::new(path).is_absolute() {
            PathBuf::from(path)
        } else {
            relative_root.canonical_path().join(path)
        };
        let (authorization, relative) = {
            if let Some((authorization, relative)) = source_aliases
                .iter()
                .filter_map(|(source, authorization)| {
                    source
                        .strip_canonical_prefix(&path)
                        .or_else(|_| {
                            ash_utils_path::strip_native_prefix(&path, source.requested_path())
                        })
                        .ok()
                        .map(|relative| {
                            (
                                authorization.clone(),
                                relative.to_path_buf(),
                                source.canonical_path().components().count(),
                            )
                        })
                })
                .max_by_key(|(_, _, depth)| *depth)
                .map(|(authorization, relative, _)| (authorization, relative))
            {
                (authorization, relative)
            } else {
                authorizations
                    .iter()
                    .filter_map(|authorization| {
                        authorization
                            .dir()
                            .strip_canonical_prefix(&path)
                            .or_else(|_| {
                                ash_utils_path::strip_native_prefix(
                                    &path,
                                    authorization.dir().requested_path(),
                                )
                            })
                            .ok()
                            .map(|relative| (authorization.clone(), relative.to_path_buf()))
                    })
                    .max_by_key(|(authorization, _)| {
                        authorization.dir().canonical_path().components().count()
                    })
                    .ok_or_else(|| {
                        CoreError::Policy(format!(
                            "apply_patch target is not in an authorized writable directory: {}",
                            path.display()
                        ))
                    })?
            }
        };
        if let Some(selected) = &selected
            && selected.dir() != authorization.dir()
        {
            return Err(CoreError::Policy(
                "one apply_patch call cannot modify more than one directory".into(),
            ));
        }
        selected = Some(authorization.clone());
        let resolved = if existing {
            authorization.dir().resolve_existing(&relative)
        } else {
            authorization.dir().resolve_for_write(&relative)
        }
        .map_err(|error| CoreError::Policy(error.to_string()))?;
        ensure_local_file_access(authorization.dir(), &resolved)?;
        if !authorization
            .path_policy()
            .allows(&relative, ash_file_access::PathOperation::Write)
            || !authorization.path_policy().allows(
                authorization
                    .dir()
                    .strip_canonical_prefix(&resolved)
                    .map_err(|error| CoreError::Policy(error.to_string()))?,
                ash_file_access::PathOperation::Write,
            )
        {
            return Err(CoreError::Policy(
                "apply_patch target is denied by the permission profile".into(),
            ));
        }
        let canonical_relative = authorization
            .dir()
            .strip_canonical_prefix(&resolved)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        let canonical_path = canonical_relative.to_str().ok_or_else(|| {
            CoreError::Policy("apply_patch target path is not valid UTF-8".into())
        })?;
        protected |= is_protected_write_path(&path)
            || is_protected_write_path(&authorization.dir().requested_path().join(&relative))
            || is_protected_write_path(&resolved);
        rewritten.push(format!("{prefix}{canonical_path}"));
        targets.push(resolved);
    }
    targets.sort();
    targets.dedup();
    if targets.is_empty() {
        return Err(CoreError::Policy(
            "apply_patch contains no file operations to review".into(),
        ));
    }
    let authorization = selected.expect("a patch with targets selected one directory");
    let root = authorization.dir();
    let relative_targets = targets.iter().map(|target| {
        root.strip_canonical_prefix(target)
            .expect("resolved patch target is in its directory")
    });
    let exact_paths = ash_file_access::PathAccessPolicy::for_exact_writes(relative_targets)
        .map_err(CoreError::Policy)?;
    let file_write = FileWriteReview {
        directory_id: root.id().to_string(),
        targets,
        protected,
    };
    Ok((
        authorization.constrained_by(&exact_paths),
        rewritten.join("\n"),
        file_write,
    ))
}

/// Files whose contents can register commands outside the current tool invocation.
fn is_protected_write_path(path: &std::path::Path) -> bool {
    let Some(name) = path.file_name() else {
        return false;
    };
    let components = path
        .components()
        .map(|part| part.as_os_str())
        .collect::<Vec<_>>();
    name.eq_ignore_ascii_case(".devcontainer.json")
        || name.eq_ignore_ascii_case("devcontainer.json")
            && components
                .iter()
                .any(|part| part.eq_ignore_ascii_case(".devcontainer"))
        || path
            .parent()
            .and_then(std::path::Path::file_name)
            .is_some_and(|parent| {
                parent.eq_ignore_ascii_case(".vscode")
                    && path
                        .extension()
                        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
                    || parent.eq_ignore_ascii_case(".ash")
                        && name.eq_ignore_ascii_case("config.toml")
                    || parent.eq_ignore_ascii_case(".git") && name.eq_ignore_ascii_case("config")
            })
        || components.windows(2).any(|parts| {
            parts[1].eq_ignore_ascii_case("hooks")
                && [".ash", ".git", ".github"]
                    .iter()
                    .any(|parent| parts[0].eq_ignore_ascii_case(parent))
        })
}

struct LocalShellPolicy {
    exec_policy: ExecPolicySnapshot,
    action_policy_revision: ActionPolicyRevision,
}

impl Default for LocalShellPolicy {
    fn default() -> Self {
        let exec_policy = LocalToolConfig::default()
            .snapshot()
            .expect("static local execution policy is valid");
        Self {
            exec_policy,
            action_policy_revision: local_policy_revision(),
        }
    }
}

static LOCAL_EXEC_POLICY_HOST_LAYER: LazyLock<ExecPolicyLayer> = LazyLock::new(|| {
    let rules = [
        local_rule(
            "local-shell",
            "shell-command",
            ExecPolicyActionKind::LocalProcess,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "local-read-file",
            "read_file",
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "local-find-symbol-references",
            "find_symbol_references",
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "local-rename-symbol",
            "rename_symbol",
            ExecPolicyActionKind::FileSystemMutation,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "local-grep",
            "grep",
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "permission-request",
            "request_permissions",
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "local-glob",
            "glob",
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "local-write-file",
            "write_file",
            ExecPolicyActionKind::FileSystemMutation,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "local-edit",
            "edit",
            ExecPolicyActionKind::FileSystemMutation,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "local-apply-patch",
            "apply_patch",
            ExecPolicyActionKind::FileSystemMutation,
            ExecPolicyEffect::Continue,
        ),
        local_rule(
            "built-in:read_instruction",
            "read_instruction",
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:request_user_input",
            crate::server::user_input_tool::NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:request_user_input_async",
            crate::server::user_input_tool::ASYNC_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:send_message_to_user_async",
            crate::server::user_input_tool::MESSAGE_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:update_plan",
            crate::server::update_plan_tool::UPDATE_PLAN_TOOL_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:advisor",
            advisor::TOOL_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:get_goal",
            goal::GET_GOAL_TOOL_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:create_goal",
            goal::CREATE_GOAL_TOOL_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:update_goal",
            goal::UPDATE_GOAL_TOOL_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:spawn_agent",
            agent::SPAWN_AGENT_TOOL_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:send_agent_message",
            agent::SEND_AGENT_MESSAGE_TOOL_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
        local_rule(
            "built-in:wait_agent",
            agent::WAIT_AGENT_TOOL_NAME,
            ExecPolicyActionKind::SystemOperation,
            ExecPolicyEffect::AllowUnsandboxed,
        ),
    ];
    ExecPolicyLayer::new(
        ExecPolicyLayerId::new("local-host"),
        ExecPolicyLayerKind::Host,
        rules
            .into_iter()
            .chain(crate::tool_composition::plugin_file_policy_rules())
            .chain(ash_protocol::BuiltinHook::ALL.map(|hook| {
                local_rule(
                    hook.hook_id(),
                    hook.hook_id(),
                    ExecPolicyActionKind::LocalProcess,
                    ExecPolicyEffect::RequireSandbox,
                )
            })),
    )
});

static LOCAL_ACTION_POLICY_REVISION: LazyLock<ActionPolicyRevision> = LazyLock::new(|| {
    let exec_policy = ExecPolicySnapshot::new(
        ExecPolicyDefault::Continue,
        vec![LOCAL_EXEC_POLICY_HOST_LAYER.clone()],
    )
    .expect("static local execution policy is valid");
    ash_action_policy::derive_action_policy_revision(
        exec_policy.revision(),
        LOCAL_GRANT_SNAPSHOT_REVISION,
        &format!(
            "{LOCAL_REVIEWER_POLICY_REVISION}:{:?}:{:?}",
            ash_config::CommandFileAccess::default(),
            ash_config::CommandNetworkAccess::default()
        ),
    )
});

fn local_rule(
    rule_id: &str,
    source_id: &str,
    action_kind: ExecPolicyActionKind,
    effect: ExecPolicyEffect,
) -> ExecPolicyRule {
    ExecPolicyRule::new(
        ExecPolicyRuleId::new(rule_id),
        ExecPolicySelector::all([
            ExecPolicySelector::source(Some("built_in_tool".into()), Some(source_id.into())),
            ExecPolicySelector::ActionKind { action_kind },
        ]),
        effect,
    )
}

pub(crate) fn local_policy_revision() -> ActionPolicyRevision {
    LOCAL_ACTION_POLICY_REVISION.clone()
}

struct LocalPolicyClassifier;

impl ActionClassifier for LocalPolicyClassifier {
    type Error = std::convert::Infallible;

    async fn classify_async<'a>(
        &'a self,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> Result<ClassifierAssessment, Self::Error> {
        let _ = cancellation.check();
        let reason = if matches!(
            request.phase(),
            ash_protocol::ActionReviewPhase::SandboxDenial(_)
        ) {
            "the command requires authority outside the configured sandbox"
        } else {
            "the action requires user approval"
        };
        Ok(ClassifierAssessment::new(
            AssessmentId::from_response(
                request.action().digest(),
                request.action_policy_revision(),
                LOCAL_REVIEWER_POLICY_REVISION,
                reason,
            ),
            request.action().digest().clone(),
            request.action_policy_revision().clone(),
            LOCAL_REVIEWER_POLICY_REVISION,
            ClassifierRecommendation::AskUser {
                reason: reason.into(),
            },
        ))
    }
}

impl ActionPolicyService for LocalShellPolicy {
    fn revision(&self) -> String {
        self.action_policy_revision.as_str().to_owned()
    }

    fn decide_async<'a>(
        &'a self,
        _: Option<&'a core_api::ActionPolicyContext<'_>>,
        request: &'a ActionReviewRequest,
        cancellation: &'a CancellationToken,
    ) -> core_api::PolicyFuture<'a, ExecutionDecision> {
        Box::pin(async move {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            ActionPolicyEngine::new(
                self.action_policy_revision.clone(),
                self.exec_policy.clone(),
                LocalPolicyClassifier,
                ReviewFailurePolicy::Block,
            )
            .decide(request, cancellation)
            .await
            .map_err(|error| CoreError::Policy(error.to_string()))
        })
    }
}

fn local_capabilities(authorization: &Dir, ripgrep: &RipgrepExecutable) -> CapabilitySet {
    CapabilitySet::new([
        Capability::new(
            CapabilityKind::FileRead,
            authorization.canonical_path().to_string_lossy(),
        ),
        Capability::new(
            CapabilityKind::ProcessSpawn,
            ripgrep.path().to_string_lossy(),
        ),
    ])
}

fn shell_capabilities() -> CapabilitySet {
    CapabilitySet::new([
        Capability::new(CapabilityKind::FileRead, "/"),
        Capability::new(CapabilityKind::FileWrite, "/"),
        Capability::new(CapabilityKind::ProcessSpawn, "*"),
        Capability::new(CapabilityKind::Network, "*"),
        Capability::new(CapabilityKind::CredentialUse, "*"),
        Capability::new(CapabilityKind::ExternalMutation, "*"),
        Capability::new(CapabilityKind::SystemConfiguration, "*"),
        Capability::new(CapabilityKind::UserInterface, "*"),
    ])
}

fn local_acl_changes() -> ash_sandboxing::HostAclChanges {
    if cfg!(windows) {
        ash_sandboxing::HostAclChanges::ScopedWithTraversal
    } else {
        ash_sandboxing::HostAclChanges::Scoped
    }
}

fn local_isolation() -> ash_sandboxing::FileSystemIsolation {
    if cfg!(windows) {
        ash_sandboxing::FileSystemIsolation::WindowsAccount
    } else {
        ash_sandboxing::FileSystemIsolation::Strict
    }
}

const LOCAL_DENIED_GLOBS: &[&str] = &["**/.env"];

/// Built-in path ceilings shared by preflight checks and the authorization used for final reads.
pub(crate) static LOCAL_FILE_ACCESS_POLICY: LazyLock<ash_file_access::PathAccessPolicy> =
    LazyLock::new(|| {
        ash_file_access::PathAccessPolicy::new(
            ash_file_access::PathAccess::ReadWrite,
            LOCAL_DENIED_GLOBS
                .iter()
                .map(|pattern| ash_file_access::PathAccessRule {
                    pattern: (*pattern).into(),
                    access: ash_file_access::PathAccess::Denied,
                })
                .collect(),
        )
        .expect("built-in local filesystem patterns are valid")
    });

async fn running_turn(
    threads: &ash_core::ThreadController,
    thread: &ash_protocol::ThreadId,
) -> Result<Option<ash_protocol::TurnId>, CoreError> {
    Ok(threads
        .read_thread(thread)
        .await?
        .turns
        .iter()
        .rev()
        .find(|turn| turn.status == ash_protocol::TurnStatus::Running)
        .map(|turn| turn.turn_id.clone()))
}

/// Reads file capabilities independently of the directory selected for command execution.
fn local_file_authorizations(
    default: &ash_file_access::Grant,
    grants: &DirGrants,
    session: Option<&ash_protocol::SessionId>,
    thread: Option<&ash_protocol::ThreadId>,
    turn: Option<&ash_protocol::TurnId>,
) -> Result<Vec<Authorization>, CoreError> {
    let mut files = Vec::new();
    for permission in [DirPermission::ReadFiles, DirPermission::WriteFiles] {
        files.extend(default.authorize(permission).ok());
        if let Some(thread) = thread {
            if let Some(scope) = grants
                .thread_scope(thread, permission)
                .map_err(|error| CoreError::Policy(error.to_string()))?
            {
                files.extend(scope.authorizations().cloned());
            }
        }
        if let Some(session) = session {
            if let Some(snapshot) = grants
                .snapshot_for(session, permission)
                .map_err(|error| CoreError::Policy(error.to_string()))?
            {
                files.extend(snapshot.authorizations().iter().cloned());
            }
        }
        if let (Some(session), Some(thread), Some(turn)) = (session, thread, turn) {
            files.extend(grants.requested_authorizations(session, thread, turn, permission));
        }
    }
    Ok(files
        .into_iter()
        .map(|files| files.constrained_by(default.path_policy()))
        .collect())
}

pub(crate) fn local_sandbox_scope(
    authorization: &Authorization,
    file_authorizations: &[Authorization],
    ceiling: Option<SandboxPolicy>,
) -> Result<SandboxScope, CoreError> {
    let dir = authorization.dir();
    let policy = authorization.path_policy();
    authorization
        .ensure_active()
        .map_err(|error| CoreError::Policy(error.to_string()))?;
    // Command location is required to launch the process; it does not confer write
    // access. Only separate file authorizations may add writable sandbox roots.
    let mut roots = std::collections::BTreeMap::from([(
        dir.id(),
        (
            dir.clone(),
            ash_sandboxing::SandboxDirAccess::ReadOnly,
            policy.clone(),
        ),
    )]);
    for files in file_authorizations {
        files
            .ensure_active()
            .map_err(|error| CoreError::Policy(error.to_string()))?;
        let files = files.clone().constrained_by(policy);
        let access = match (files.permission(), files.path_policy().baseline()) {
            (_, ash_file_access::PathAccess::Denied) => continue,
            (DirPermission::WriteFiles, ash_file_access::PathAccess::ReadWrite) => {
                ash_sandboxing::SandboxDirAccess::ReadWrite
            }
            (DirPermission::ReadFiles | DirPermission::WriteFiles, _) => {
                ash_sandboxing::SandboxDirAccess::ReadOnly
            }
            _ => continue,
        };
        roots
            .entry(files.dir().id())
            .and_modify(|(_, current, constraints)| {
                if access == ash_sandboxing::SandboxDirAccess::ReadWrite {
                    *current = access;
                }
                *constraints = constraints.intersect(files.path_policy());
            })
            .or_insert_with(|| (files.dir().clone(), access, files.path_policy().clone()));
    }
    let timing = if cfg!(target_os = "macos") {
        PatternMatchTiming::Continuous
    } else {
        PatternMatchTiming::PreparationSnapshot
    };
    let mut rules = Vec::new();
    let mut grants = Vec::new();
    for (dir, access, policy) in roots.into_values() {
        rules.extend(
            LOCAL_DENIED_GLOBS
                .iter()
                .map(|pattern| {
                    SandboxPathRule::pattern(
                        dir.clone(),
                        *pattern,
                        SandboxPathAccess::Denied,
                        timing,
                    )
                })
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| CoreError::Policy(error.to_string()))?,
        );
        for rule in policy.rules() {
            let access = match rule.access {
                ash_file_access::PathAccess::Denied => SandboxPathAccess::Denied,
                ash_file_access::PathAccess::ReadOnly => SandboxPathAccess::ReadOnly,
                ash_file_access::PathAccess::ReadWrite => continue,
            };
            // Configured rules describe continuous ceilings. Unsupported backends reject these
            // rather than turning them into a snapshot that new files could escape.
            rules.push(
                SandboxPathRule::pattern(
                    dir.clone(),
                    rule.pattern.clone(),
                    access,
                    PatternMatchTiming::Continuous,
                )
                .map_err(|error| CoreError::Policy(error.to_string()))?,
            );
        }
        let access = match policy.baseline() {
            ash_file_access::PathAccess::ReadOnly => ash_sandboxing::SandboxDirAccess::ReadOnly,
            ash_file_access::PathAccess::ReadWrite => access,
            ash_file_access::PathAccess::Denied => {
                return Err(CoreError::Policy(
                    "profile denies the execution directory".into(),
                ));
            }
        };
        grants.push(ash_sandboxing::SandboxDirGrant::new(dir, access));
    }
    let mut scope = SandboxScope::new(dir.clone(), grants, vec![])
        .map_err(|error| CoreError::Policy(error.to_string()))?
        .with_host_read(match policy.host_read() {
            ash_file_access::HostReadAccess::Host => ash_sandboxing::HostReadScope::Host,
            ash_file_access::HostReadAccess::GrantedRoots => ash_sandboxing::HostReadScope::Minimal,
        })
        .with_path_rules(rules)
        .map_err(|error| CoreError::Policy(error.to_string()))?;
    if let Some(ceiling) = ceiling {
        scope = scope.with_policy_ceiling(ceiling);
    }
    Ok(scope)
}

pub(crate) fn local_command_authority(
    authorization: &ToolAuthorization,
    shell_policy: SandboxPolicy,
    scope: Option<&SandboxScope>,
) -> Result<CommandExecutionAuthority, CoreError> {
    let sandboxed_approval;
    let authorization = match authorization {
        ToolAuthorization::ApprovedOnce(grant)
            if grant.approval().sandbox_denial.is_none()
                && grant.approval().command.as_ref().is_some_and(|command| {
                    !matches!(
                        shell_review::analyze(&command.program, &command.arguments),
                        ShellInvocation::Direct
                    ) || shell_review::session_prefix(&ash_execpolicy::ExecPolicyCommand::new(
                        command.program.clone(),
                        command.arguments.clone(),
                    ))
                    .is_some()
                }) =>
        {
            sandboxed_approval = ToolAuthorization::Sandboxed(shell_policy);
            &sandboxed_approval
        }
        _ => authorization,
    };
    // Approval may authorize a broader command, but cannot erase directory or
    // profile read-only constraints when choosing the process launch path.
    let restricted = scope
        .map(|scope| {
            if cfg!(windows) {
                return scope.can_run_unrestricted().map(|allowed| !allowed);
            }
            if scope.host_read() == ash_sandboxing::HostReadScope::Minimal
                || scope
                    .grants()
                    .iter()
                    .any(|grant| grant.access() == ash_sandboxing::SandboxDirAccess::ReadOnly)
            {
                return Ok(true);
            }
            if scope.path_rules().iter().any(|rule| {
                matches!(
                    rule.access(),
                    SandboxPathAccess::Denied | SandboxPathAccess::ReadOnly
                ) && rule.pattern_timing() == Some(PatternMatchTiming::Continuous)
            }) {
                return Ok(true);
            }
            scope
                .resolve_filesystem(FileSystemAccess::FullAccess)
                .map(|filesystem| {
                    !filesystem.denied_paths().is_empty() || !filesystem.readonly_paths().is_empty()
                })
        })
        .transpose()
        .map_err(|error| CoreError::Policy(error.to_string()))?
        .unwrap_or(false);
    // Windows account execution represents protected paths through scoped ACLs.
    // Normalize after applying every authority source, including profile ceilings.
    let platform_policy = |policy: SandboxPolicy| {
        if restricted && cfg!(windows) && policy.file_system() == FileSystemAccess::FullAccess {
            SandboxPolicy::new(FileSystemAccess::DirectoryWrite, policy.network())
                .with_host_acl_changes(policy.host_acl_changes())
                .with_file_system_isolation(policy.file_system_isolation())
        } else {
            policy
        }
    };
    if let Some(scope) = scope.filter(|scope| scope.policy_ceiling().is_some()) {
        let requested = match authorization {
            ToolAuthorization::Sandboxed(policy) => *policy,
            ToolAuthorization::UnsandboxedGrant { .. }
            | ToolAuthorization::ExecPolicyGranted(_)
            | ToolAuthorization::AutoReviewed(_)
            | ToolAuthorization::PermissionBypassed(_)
            | ToolAuthorization::ApprovedOnce(_) => {
                SandboxPolicy::new(FileSystemAccess::FullAccess, NetworkAccess::Allowed)
                    .with_host_acl_changes(shell_policy.host_acl_changes())
                    .with_file_system_isolation(shell_policy.file_system_isolation())
            }
        };
        return Ok(CommandExecutionAuthority::Sandboxed(platform_policy(
            scope.constrain_policy(requested),
        )));
    }
    match authorization {
        ToolAuthorization::Sandboxed(policy) => {
            return Ok(CommandExecutionAuthority::Sandboxed(platform_policy(
                *policy,
            )));
        }
        ToolAuthorization::UnsandboxedGrant { .. }
        | ToolAuthorization::ExecPolicyGranted(_)
        | ToolAuthorization::AutoReviewed(_)
        | ToolAuthorization::PermissionBypassed(_)
        | ToolAuthorization::ApprovedOnce(_) => {}
    }
    let network = shell_policy.network();
    if restricted || network == NetworkAccess::Managed {
        return Ok(CommandExecutionAuthority::Sandboxed(platform_policy(
            SandboxPolicy::new(
                FileSystemAccess::FullAccess,
                if network == NetworkAccess::Managed {
                    NetworkAccess::Managed
                } else {
                    NetworkAccess::Allowed
                },
            )
            .with_host_acl_changes(shell_policy.host_acl_changes())
            .with_file_system_isolation(shell_policy.file_system_isolation()),
        )));
    }
    Ok(CommandExecutionAuthority::Unrestricted)
}

pub(crate) fn ensure_local_file_access(dir: &Dir, path: &Path) -> Result<(), CoreError> {
    let relative = dir.strip_canonical_prefix(path).map_err(|_| {
        CoreError::Policy(format!(
            "path is outside the authorized directory: {}",
            path.display()
        ))
    })?;
    if !LOCAL_FILE_ACCESS_POLICY.allows(relative, ash_file_access::PathOperation::Read) {
        return Err(CoreError::Policy(format!(
            "path is denied by the local filesystem policy: {}",
            path.display()
        )));
    }
    if path.exists() {
        ash_sandboxing::reject_linked_file(path)
            .map_err(|error| CoreError::Policy(error.to_string()))?;
    }
    Ok(())
}

fn read_only_sandbox() -> SandboxPolicy {
    SandboxPolicy::new(FileSystemAccess::ReadOnly, NetworkAccess::Denied)
        .with_host_acl_changes(local_acl_changes())
        .with_file_system_isolation(local_isolation())
}

#[cfg(test)]
fn shell_sandbox() -> SandboxPolicy {
    SandboxPolicy::new(FileSystemAccess::DirectoryWrite, NetworkAccess::Denied)
        .with_host_acl_changes(local_acl_changes())
        .with_file_system_isolation(local_isolation())
}

fn shell_execution_guidance(policy: SandboxPolicy) -> String {
    let files = match policy.file_system() {
        FileSystemAccess::ReadOnly => "Filesystem access is read-only.",
        FileSystemAccess::DirectoryWrite => {
            "Writes are limited to authorized directories and paths."
        }
        FileSystemAccess::FullAccess => {
            "Filesystem access is subject to active path grants and restrictions."
        }
    };
    let network = match policy.network() {
        NetworkAccess::Denied => "Network access is blocked.",
        NetworkAccess::Managed => "Network destinations are checked by the host proxy.",
        NetworkAccess::Allowed => "Network access is allowed by the baseline policy.",
    };
    format!(
        "\n\nBaseline command sandbox: {files} {network} The host checks the effective permissions for each command."
    )
}

fn configured_shell_policy(
    policy: &ExecPolicySnapshot,
    config: ash_config::ExecutionConfig,
) -> SandboxPolicy {
    let network = if policy
        .layers()
        .iter()
        .flat_map(|layer| layer.rules())
        .any(|rule| rule.selector().targets_network())
    {
        NetworkAccess::Managed
    } else {
        match config.command_network_access {
            ash_config::CommandNetworkAccess::Denied => NetworkAccess::Denied,
            ash_config::CommandNetworkAccess::Allowed => NetworkAccess::Allowed,
        }
    };
    let files = match config.command_file_access {
        ash_config::CommandFileAccess::ReadOnly => FileSystemAccess::ReadOnly,
        ash_config::CommandFileAccess::DirectoryWrite => FileSystemAccess::DirectoryWrite,
    };
    SandboxPolicy::new(files, network)
        .with_host_acl_changes(local_acl_changes())
        .with_file_system_isolation(local_isolation())
}

fn validate_dir_arguments(
    authorization: &Dir,
    request: &ShellCommandRequest,
) -> Result<(), CoreError> {
    for argument in request.arguments() {
        let path = Path::new(argument);
        if path.is_absolute()
            || path
                .components()
                .any(|component| matches!(component, Component::ParentDir))
        {
            return Err(CoreError::Policy(format!(
                "ripgrep argument escapes the directory: {argument}"
            )));
        }
        let dir_relative = request.working_directory().join(path);
        if authorization.canonical_path().join(&dir_relative).exists() {
            authorization.resolve_existing(&dir_relative).map_err(|_| {
                CoreError::Policy(format!(
                    "ripgrep argument resolves outside the directory: {argument}"
                ))
            })?;
        }
    }
    Ok(())
}

fn execution_error(error: ExecutionError) -> String {
    match error {
        ExecutionError::Network(message) => format!("shell command network failed: {message}"),
        ExecutionError::ApprovalRequired => {
            "shell command unexpectedly requires host approval".into()
        }
        ExecutionError::Denied => "shell command was denied by the execution policy".into(),
        ExecutionError::Spawn(reason) => format!("could not execute shell command: {reason}"),
        ExecutionError::CancelledBeforeStart(reason) => {
            format!("ripgrep was cancelled before process start: {reason}")
        }
        ExecutionError::CancelledAfterStart(reason) => {
            format!("ripgrep was cancelled after process start: {reason}")
        }
        ExecutionError::TimedOut => "shell command timed out".into(),
        ExecutionError::Sandbox(error) => format!("shell command sandbox failed: {error}"),
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LocalToolError(String);

impl LocalToolError {
    fn permission(error: impl fmt::Display) -> Self {
        Self(format!(
            "directory permission rejected local tools: {error}"
        ))
    }

    fn ripgrep(error: impl fmt::Display) -> Self {
        Self(format!("could not resolve ripgrep: {error}"))
    }

    fn definition(error: impl fmt::Display) -> Self {
        Self(format!("could not construct local tool registry: {error}"))
    }

    fn policy(error: impl fmt::Display) -> Self {
        Self(format!("could not compose local execution policy: {error}"))
    }
}

impl fmt::Display for LocalToolError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for LocalToolError {}

#[cfg(test)]
#[path = "local_tools_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "tool_composition/pdf_integration_tests.rs"]
mod pdf_integration;

#[cfg(test)]
#[path = "local_tools_policy_tests.rs"]
mod policy_tests;

use crate::matcher::matches_event;
use crate::outcome::HookDecision;
use crate::policy::execution_authority;
use crate::process::HookProcessExecutor;
use crate::process::LocalHookProcessExecutor;
use crate::protocol::HookInvocation;
use crate::protocol::encode_input;
use crate::records::HookRunLog;
use crate::records::HookRunRecord;
use ash_async_utils::CancellationToken;
use ash_config::HookAction;
use ash_config::HookConfig;
use ash_config::HookEnablement;
use ash_config::HooksConfig;
use ash_file_access::Dir;
use ash_file_access::Grant;
use ash_file_access::GrantSubject;
use ash_file_access::Permission;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use core_api::ActionPolicyService;
use core_api::AfterToolHookRequest;
use core_api::BeforeToolHookDecision;
use core_api::BeforeToolHookRequest;
use core_api::CoreError;
use core_api::HookEventDecision;
use core_api::HookEventRequest;
use core_api::HookExecutionEvent;
use core_api::HookExecutionObserver;
use core_api::HookService;
use core_api::NoHookExecutionObserver;
use core_api::TurnCompletedHookRequest;
use std::collections::BTreeMap;
use std::collections::btree_map::Entry;
use std::sync::Arc;
use std::sync::RwLock;

struct SessionHookBinding {
    config: HooksConfig,
    process: LocalHookProcessExecutor,
}

#[derive(Default)]
struct SessionHookBindings {
    pending_refresh: Option<Arc<()>>,
    bindings: Vec<Arc<SessionHookBinding>>,
}

struct ThreadDirHookBinding {
    dir: Dir,
    process: Option<Arc<dyn HookProcessExecutor>>,
}

type WorkspaceGrantFuture<'a> = std::pin::Pin<Box<dyn Future<Output = Option<Grant>> + Send + 'a>>;
type WorkspaceGrantResolver =
    dyn for<'a> Fn(&'a SessionId, Option<&'a ThreadId>) -> WorkspaceGrantFuture<'a> + Send + Sync;

/// Shared host runtime for declarative Hooks.
///
/// The runtime keeps configuration separate from the current directory executor. A directory
/// without execution permission has no process runner, while a configuration update can
/// replace the immutable Hook snapshot without rebuilding Core's Turn executor.
pub struct DeclarativeHookRuntime {
    config: RwLock<HooksConfig>,
    policy: Arc<dyn ActionPolicyService>,
    process: RwLock<Option<Arc<dyn HookProcessExecutor>>>,
    tools_home: Option<std::path::PathBuf>,
    workspace_grant: Option<Arc<WorkspaceGrantResolver>>,
    thread_dir_bindings: RwLock<BTreeMap<ThreadId, ThreadDirHookBinding>>,
    session_bindings: RwLock<BTreeMap<SessionId, SessionHookBindings>>,
    execution_observer: RwLock<Arc<dyn HookExecutionObserver>>,
    run_observer: RwLock<Option<Arc<dyn core_api::HookRunObserver>>>,
    runs: HookRunLog,
}

impl DeclarativeHookRuntime {
    /// Runs a host-configured process Hook under the same action policy and directory sandbox.
    /// Output stays bounded; cancellation and timeout terminate the owned process tree.
    pub async fn execute_process(
        &self,
        hook: &ash_config::HookConfig,
        dir: Dir,
        timeout: std::time::Duration,
        cancellation: &CancellationToken,
    ) -> Result<ash_tool_executor::CommandOutput, CoreError> {
        if timeout.is_zero() {
            return Err(CoreError::InvalidInput(
                "Workflow Hook timeout must be positive".into(),
            ));
        }
        let authority =
            execution_authority(hook, &dir, None, self.policy.as_ref(), cancellation).await?;
        core_api::run_sync_callback(|| {
            LocalHookProcessExecutor::execute_process(dir, hook, authority, timeout, cancellation)
        })
    }

    /// Creates an unbound runtime from an initial declaration snapshot and host policy.
    pub fn new(config: HooksConfig, policy: Arc<dyn ActionPolicyService>) -> Self {
        Self {
            config: RwLock::new(config),
            policy,
            process: RwLock::new(None),
            tools_home: None,
            workspace_grant: None,
            thread_dir_bindings: RwLock::new(BTreeMap::new()),
            session_bindings: RwLock::new(BTreeMap::new()),
            execution_observer: RwLock::new(Arc::new(NoHookExecutionObserver)),
            run_observer: RwLock::new(None),
            runs: HookRunLog::new(),
        }
    }

    /// Only explicitly selected runtime actions use this profile. Executing a Hook never installs tools.
    pub fn with_tools_home(mut self, home: Option<std::path::PathBuf>) -> Self {
        self.tools_home = home;
        self
    }

    fn resolve_action<'a>(
        &self,
        hook: &'a HookConfig,
    ) -> Result<
        (
            std::borrow::Cow<'a, HookConfig>,
            Option<ash_package_store::PackageLease>,
        ),
        CoreError,
    > {
        let (path, args, lease) = match &hook.action {
            HookAction::Process { .. } => return Ok((std::borrow::Cow::Borrowed(hook), None)),
            HookAction::Recipe { recipe, message } => {
                let path =
                    std::env::current_exe().map_err(|e| CoreError::Execution(e.to_string()))?;
                let recipe = serde_json::to_string(recipe)
                    .map_err(|e| CoreError::InvalidInput(e.to_string()))?;
                (
                    path,
                    vec![
                        ash_hook_actions::ARGUMENT.to_owned(),
                        recipe,
                        message.clone(),
                    ],
                    None,
                )
            }
            HookAction::Runtime { runtime, args } => {
                let home = self.tools_home.as_ref().ok_or_else(|| {
                    CoreError::Execution("Agent tools require an Ash profile".into())
                })?;
                let tool = ash_package_store::tools::resolve(home, runtime.name())
                    .map_err(|e| CoreError::Execution(format!("{}: {e}", runtime.name())))?;
                (tool.path, runtime.launch_arguments(args), Some(tool.lease))
            }
        };
        let program = path
            .into_os_string()
            .into_string()
            .map_err(|_| CoreError::Execution("Hook executable path is not UTF-8".into()))?;
        let mut resolved = hook.clone();
        resolved.action = HookAction::Process { program, args };
        Ok((std::borrow::Cow::Owned(resolved), lease))
    }

    /// Resolves the host workspace only when a built-in has no attached or managed directory.
    pub fn with_workspace_grant_resolver(
        mut self,
        resolve: impl for<'a> Fn(&'a SessionId, Option<&'a ThreadId>) -> WorkspaceGrantFuture<'a>
        + Send
        + Sync
        + 'static,
    ) -> Self {
        self.workspace_grant = Some(Arc::new(resolve));
        self
    }

    /// Replaces the declaration snapshot used by future Hook invocations.
    pub fn replace_config(&self, config: HooksConfig) {
        *self
            .config
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = config;
    }

    /// Binds process execution to an explicitly authorized directory.
    pub fn bind_dir(&self, dir: Dir) -> Result<(), HookDirBindingError> {
        let has_enabled_hooks = has_enabled_hooks(
            &self
                .config
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        );
        if !has_enabled_hooks {
            self.unbind_dir();
            return Ok(());
        }
        let process = LocalHookProcessExecutor::new(dir);
        *self
            .process
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(Arc::new(process));
        Ok(())
    }

    /// Removes the active directory executor so future Hook invocations cannot spawn processes.
    pub fn unbind_dir(&self) {
        *self
            .process
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    }

    /// Binds Hook execution for one Thread to its managed directory.
    pub fn bind_thread_dir(
        &self,
        thread_id: ThreadId,
        dir: Dir,
    ) -> Result<(), HookDirBindingError> {
        let process = if has_enabled_hooks(
            &self
                .config
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        ) {
            Some(Arc::new(LocalHookProcessExecutor::new(dir.clone()))
                as Arc<dyn HookProcessExecutor>)
        } else {
            None
        };
        self.thread_dir_bindings
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(thread_id, ThreadDirHookBinding { dir, process });
        Ok(())
    }

    pub fn unbind_thread_dir(&self, thread_id: &ThreadId) {
        self.thread_dir_bindings
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(thread_id);
    }

    pub fn set_execution_observer(&self, observer: Arc<dyn HookExecutionObserver>) {
        *self
            .execution_observer
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = observer;
    }

    /// Installs the host's history sink independently of the process-write observer.
    pub fn set_run_observer(&self, observer: Arc<dyn core_api::HookRunObserver>) {
        *self
            .run_observer
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(observer);
    }

    /// Loads and replaces one Session's Hook bindings. A failed refresh retains live bindings.
    pub fn refresh_session_dirs(
        &self,
        session_id: &SessionId,
        load: impl FnOnce() -> Result<Vec<(HooksConfig, Grant)>, String>,
    ) -> Result<(), HookDirBindingError> {
        // Only the latest refresh may publish. Removing the entry also invalidates a refresh
        // already reading the filesystem, without holding the cache lock across that read.
        let ticket = Arc::new(());
        {
            let mut sessions = self
                .session_bindings
                .write()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let session = sessions.entry(session_id.clone()).or_default();
            session
                .bindings
                .retain(|binding| binding.process.is_authorized());
            session.pending_refresh = Some(Arc::clone(&ticket));
        }
        let bindings = load()
            .map_err(|message| HookDirBindingError { message })
            .and_then(|workspaces| Self::prepare_session_dirs(session_id, workspaces));
        let mut sessions = self
            .session_bindings
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Entry::Occupied(mut entry) = sessions.entry(session_id.clone()) else {
            return Ok(());
        };
        let session = entry.get_mut();
        if session
            .pending_refresh
            .take_if(|pending| Arc::ptr_eq(pending, &ticket))
            .is_none()
        {
            return Ok(());
        }
        let result = bindings.map(|bindings| session.bindings = bindings);
        session
            .bindings
            .retain(|binding| binding.process.is_authorized());
        if session.bindings.is_empty() {
            entry.remove();
        }
        result
    }

    fn prepare_session_dirs(
        session_id: &SessionId,
        workspaces: Vec<(HooksConfig, Grant)>,
    ) -> Result<Vec<Arc<SessionHookBinding>>, HookDirBindingError> {
        let mut bindings = Vec::with_capacity(workspaces.len());
        let subject = GrantSubject::SessionTree(session_id.clone());
        for (config, grant) in workspaces {
            if grant.subject() != &subject {
                return Err(HookDirBindingError {
                    message: "Hook directory grant belongs to another subject".into(),
                });
            }
            grant
                .authorize(Permission::DiscoverHooks)
                .map_err(|error| HookDirBindingError {
                    message: error.to_string(),
                })?;
            let process = LocalHookProcessExecutor::for_grant(&grant).map_err(|error| {
                HookDirBindingError {
                    message: error.to_string(),
                }
            })?;
            bindings.push(Arc::new(SessionHookBinding { config, process }));
        }
        Ok(bindings)
    }

    pub fn remove_session(&self, session_id: &SessionId) {
        self.session_bindings
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(session_id);
    }

    /// Releases every Session binding after the host clears its directory grants.
    pub fn clear_session_dirs(&self) {
        self.session_bindings
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
    }

    /// Returns the bounded, non-durable projection of recent Hook invocations.
    pub fn recent_runs(&self) -> Vec<HookRunRecord> {
        self.runs.snapshot()
    }

    #[cfg(test)]
    pub(crate) fn with_process(
        config: HooksConfig,
        policy: Arc<dyn ActionPolicyService>,
        process: Arc<dyn HookProcessExecutor>,
    ) -> Self {
        Self {
            tools_home: None,
            config: RwLock::new(config),
            policy,
            process: RwLock::new(Some(process)),
            workspace_grant: None,
            thread_dir_bindings: RwLock::new(BTreeMap::new()),
            session_bindings: RwLock::new(BTreeMap::new()),
            execution_observer: RwLock::new(Arc::new(NoHookExecutionObserver)),
            run_observer: RwLock::new(None),
            runs: HookRunLog::new(),
        }
    }

    #[cfg(test)]
    pub(crate) fn bind_thread_process(
        &self,
        thread_id: ThreadId,
        process: Arc<dyn HookProcessExecutor>,
    ) {
        self.thread_dir_bindings
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(
                thread_id,
                ThreadDirHookBinding {
                    dir: process.dir().clone(),
                    process: Some(process),
                },
            );
    }

    async fn run_event(
        &self,
        invocation: &HookInvocation<'_>,
        cancellation: &CancellationToken,
    ) -> Result<HookDecision, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let config = self
            .config
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        let thread_process = invocation
            .thread_id()
            .map(|thread_id| self.thread_process(thread_id, &config))
            .transpose()?
            .flatten();
        let process = thread_process.clone().or_else(|| {
            self.process
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone()
        });
        if let Some(process) = process {
            let decision = self
                .run_hooks(
                    &config,
                    config.hooks.values(),
                    process.as_ref(),
                    invocation,
                    cancellation,
                )
                .await?;
            if matches!(decision, HookDecision::Deny { .. }) {
                return Ok(decision);
            }
        }
        // Built-ins prefer the managed checkout or attached directories for this Session.
        let builtins = if config.enabled_builtins.is_empty() {
            Vec::new()
        } else {
            config
                .builtin_declarations()
                .filter(|hook| is_enabled(&config, hook) && matches_event(hook, invocation))
                .collect::<Vec<_>>()
        };
        let builtin_thread_process = if !builtins.is_empty()
            && matches!(invocation, HookInvocation::Event(request) if request.event == ash_protocol::HookEvent::SessionStart)
            && let Some(session_id) = invocation.session_id()
            && let Ok(root_thread) = ThreadId::new(session_id.as_str())
        {
            self.thread_process(&root_thread, &config)?
        } else {
            thread_process
        };
        if let Some(process) = &builtin_thread_process {
            self.run_hooks(
                &config,
                builtins.iter(),
                process.as_ref(),
                invocation,
                cancellation,
            )
            .await?;
        }
        if let Some(session_id) = invocation.session_id() {
            // The process checks its lease at launch. Keep the cache unlocked while running Hooks
            // and calling observers so reconciliation and watcher shutdown can make progress.
            let bindings = self
                .session_bindings
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .get(session_id)
                .map(|session| session.bindings.clone())
                .unwrap_or_default();
            if !builtins.is_empty()
                && builtin_thread_process.is_none()
                && bindings.is_empty()
                && let Some(resolve) = &self.workspace_grant
                && let Some(grant) = resolve(session_id, invocation.thread_id()).await
                && let Ok(process) = LocalHookProcessExecutor::for_grant(&grant)
            {
                self.run_hooks(&config, builtins.iter(), &process, invocation, cancellation)
                    .await?;
            }
            for binding in bindings {
                if !binding.process.is_authorized() {
                    continue;
                }
                if builtin_thread_process.is_none() {
                    self.run_hooks(
                        &config,
                        builtins.iter(),
                        &binding.process,
                        invocation,
                        cancellation,
                    )
                    .await?;
                }
                let decision = self
                    .run_hooks(
                        &binding.config,
                        binding.config.hooks.values(),
                        &binding.process,
                        invocation,
                        cancellation,
                    )
                    .await?;
                if matches!(decision, HookDecision::Deny { .. }) {
                    return Ok(decision);
                }
            }
        }
        Ok(HookDecision::Continue)
    }

    async fn run_hooks<'a>(
        &self,
        config: &HooksConfig,
        hooks: impl Iterator<Item = &'a HookConfig>,
        process: &dyn HookProcessExecutor,
        invocation: &HookInvocation<'_>,
        cancellation: &CancellationToken,
    ) -> Result<HookDecision, CoreError> {
        for hook in hooks {
            cancellation
                .check()
                .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
            if !is_enabled(config, hook) || !matches_event(hook, invocation) {
                continue;
            }
            let started = self.runs.start(hook, invocation);
            let builtin = hook.id.builtin().is_some();
            let scope = invocation.scope();
            let run_observer = self
                .run_observer
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clone();
            let mut evidence = core_api::HookRunEvidence {
                program: String::new(),
                arguments: Vec::new(),
                directory: process.dir().canonical_path().to_path_buf(),
                input: String::new(),
                stdout: String::new(),
                stderr: String::new(),
                exit_code: None,
                stdout_truncated: false,
                stderr_truncated: false,
            };
            let mut completion = None;
            let result = async {
                if let Some(observer) = run_observer {
                    completion = observer.start(scope, started.record.clone()).await?;
                }
                let environment = crate::process::recipe_environment(hook);
                let (resolved, _lease) = core_api::run_sync_callback(|| self.resolve_action(hook))?;
                let hook = resolved.as_ref();
                let HookAction::Process { program, args } = &hook.action else {
                    return Err(CoreError::InvalidInput("unresolved Hook action".into()));
                };
                evidence.program.clone_from(program);
                evidence.arguments.clone_from(args);
                let authority = execution_authority(
                    hook,
                    process.dir(),
                    process.sandbox_scope(),
                    self.policy.as_ref(),
                    cancellation,
                )
                .await?;
                let input = if builtin {
                    Vec::new()
                } else {
                    encode_input(hook, invocation, process.dir().canonical_path())?
                };
                evidence.input = String::from_utf8_lossy(&input).into_owned();
                let observer = self
                    .execution_observer
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .clone();
                let event = match (
                    invocation.session_id(),
                    invocation.thread_id(),
                    invocation.turn_id(),
                ) {
                    (Some(session_id), Some(thread_id), Some(turn_id)) => {
                        Some(HookExecutionEvent {
                            session_id: session_id.clone(),
                            thread_id: thread_id.clone(),
                            turn_id: turn_id.clone(),
                            hook_id: hook.id.to_string(),
                            dir: process.dir().canonical_path().to_path_buf(),
                        })
                    }
                    _ => None,
                };
                let _execution = if let Some(event) = &event {
                    observer.will_execute(event).await?
                } else {
                    None
                };
                let result = core_api::run_sync_callback(|| {
                    process.execute(
                        hook,
                        input,
                        environment,
                        authority,
                        cancellation,
                        &mut evidence,
                    )
                });
                if let Some(event) = &event {
                    observer.did_finish(event).await;
                }
                let decision = result?;
                if matches!(
                    invocation,
                    HookInvocation::AfterTool(_) | HookInvocation::TurnCompleted(_)
                ) {
                    require_observational_result(decision.clone(), "observational")?;
                }
                Ok(decision)
            }
            .await;
            let completed = self.runs.finish(started, &result);
            if let Some(completion) = completion {
                completion.finish(completed, evidence).await?;
            }
            let decision = match result {
                // Built-ins report their own failure without suppressing other observations.
                Err(CoreError::Execution(_) | CoreError::Policy(_)) if builtin => continue,
                result => result?,
            };
            if matches!(decision, HookDecision::Deny { .. }) {
                return Ok(decision);
            }
        }
        Ok(HookDecision::Continue)
    }

    fn thread_process(
        &self,
        thread_id: &ThreadId,
        config: &HooksConfig,
    ) -> Result<Option<Arc<dyn HookProcessExecutor>>, CoreError> {
        let mut bindings = self
            .thread_dir_bindings
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let Some(binding) = bindings.get_mut(thread_id) else {
            return Ok(None);
        };
        if binding.process.is_none() && has_enabled_hooks(config) {
            binding.process = Some(Arc::new(LocalHookProcessExecutor::new(binding.dir.clone())));
        }
        Ok(binding.process.clone())
    }
}

fn has_enabled_hooks(config: &HooksConfig) -> bool {
    config.hooks.values().any(|hook| is_enabled(config, hook))
        || config
            .enabled_builtins
            .iter()
            .any(|builtin| !config.paused_events.contains(&builtin.event()))
}

fn is_enabled(config: &HooksConfig, hook: &ash_config::HookConfig) -> bool {
    hook.enablement == HookEnablement::Enabled && !config.paused_events.contains(&hook.event)
}

#[async_trait::async_trait]
impl HookService for DeclarativeHookRuntime {
    fn has_enabled_event(&self, event: ash_protocol::HookEvent) -> bool {
        let config = self
            .config
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if config
            .hooks
            .values()
            .any(|hook| is_enabled(&config, hook) && hook.event == event)
        {
            return true;
        }
        if !config.paused_events.contains(&event)
            && config
                .enabled_builtins
                .iter()
                .any(|builtin| builtin.event() == event)
        {
            return true;
        }
        self.session_bindings
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .values()
            .flat_map(|session| &session.bindings)
            .any(|binding| {
                binding
                    .config
                    .hooks
                    .values()
                    .any(|hook| is_enabled(&binding.config, hook) && hook.event == event)
                    && binding.process.is_authorized()
            })
    }

    async fn event(
        &self,
        request: &HookEventRequest,
        cancellation: &CancellationToken,
    ) -> Result<HookEventDecision, CoreError> {
        match self
            .run_event(&HookInvocation::Event(request), cancellation)
            .await?
        {
            HookDecision::Continue => Ok(HookEventDecision::Continue),
            HookDecision::Deny { reason } => Ok(HookEventDecision::Deny { reason }),
        }
    }

    async fn before_tool(
        &self,
        request: &BeforeToolHookRequest,
        cancellation: &CancellationToken,
    ) -> Result<BeforeToolHookDecision, CoreError> {
        match self
            .run_event(&HookInvocation::BeforeTool(request), cancellation)
            .await?
        {
            HookDecision::Continue => Ok(BeforeToolHookDecision::Continue),
            HookDecision::Deny { reason } => Ok(BeforeToolHookDecision::Deny { reason }),
        }
    }

    async fn after_tool(
        &self,
        request: &AfterToolHookRequest,
        cancellation: &CancellationToken,
    ) -> Result<(), CoreError> {
        require_observational_result(
            self.run_event(&HookInvocation::AfterTool(request), cancellation)
                .await?,
            "afterTool",
        )
    }

    async fn turn_completed(
        &self,
        request: &TurnCompletedHookRequest,
        cancellation: &CancellationToken,
    ) -> Result<(), CoreError> {
        require_observational_result(
            self.run_event(&HookInvocation::TurnCompleted(request), cancellation)
                .await?,
            "turnCompleted",
        )
    }
}

fn require_observational_result(decision: HookDecision, event_name: &str) -> Result<(), CoreError> {
    match decision {
        HookDecision::Continue => Ok(()),
        HookDecision::Deny { .. } => Err(CoreError::Execution(format!(
            "{event_name} Hook cannot deny an operation that has already completed"
        ))),
    }
}

/// Failure to construct the sandboxed process executor for a authorized directory.
#[derive(Debug)]
pub struct HookDirBindingError {
    message: String,
}

impl std::fmt::Display for HookDirBindingError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "could not bind declarative Hooks to the directory: {}",
            self.message
        )
    }
}

impl std::error::Error for HookDirBindingError {}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;

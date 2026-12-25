use super::super::tool_execution::ToolExecutionContext;
use super::arguments::optional_u64;
use super::arguments::parse_exec_source;
use super::arguments::required_string;
use super::invoker::BrokerToolInvoker;
use super::response::runtime_wait_output;
use super::runtime_wait::cancellation_aware_terminate_or_wait;
use super::runtime_wait::observe_runtime;
use super::runtime_wait::runtime_error;
use super::tool_projection::projected_tools;
use crate::ActionPolicyService;
use crate::CoreError;
use crate::HookService;
use crate::ThreadController;
use crate::ThreadUpdateSink;
use crate::ToolExecutionOutput;
use crate::ToolService;
use crate::code_mode_controls::EXEC_TOOL_NAME;
use crate::code_mode_controls::WAIT_TOOL_NAME;
use crate::code_mode_controls::control_definition;
use crate::code_mode_controls::control_definitions;
use crate::code_mode_controls::is_control_name;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_async_utils::CancellationToken;
use ash_async_utils::runtime::blocking;
use ash_code_mode::CodeModeHost;
use ash_code_mode::CodeModeSession;
use ash_code_mode_protocol::CellId;
use ash_code_mode_protocol::CodeModeLimits;
use ash_code_mode_protocol::CodeModeSessionId;
use ash_code_mode_protocol::ExecuteRequest;
use ash_code_mode_protocol::RuntimeResponse;
use ash_code_mode_protocol::WaitOutcome;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionSource;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ThreadId;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallBinding;
use ash_protocol::ToolCallCaller;
use ash_protocol::ToolCallId;
use ash_protocol::ToolMode;
use ash_protocol::TurnId;
use ash_utils_critical_path::CriticalPath;
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::Mutex;

/// Core-owned broker that connects Code Mode cells to the ordinary durable Tool scheduler.
#[derive(Clone)]
pub struct CodeModeBroker {
    inner: Arc<CodeModeBrokerInner>,
    tools: Arc<dyn ToolService>,
    policy: Arc<dyn ActionPolicyService>,
}

pub(super) struct CodeModeBrokerInner {
    pub(super) executor: tokio::runtime::Handle,
    pub(super) threads: Arc<ThreadController>,
    pub(super) sessions: Mutex<BTreeMap<(String, String), CodeModeSession>>,
    host: CodeModeHost,
    pub(super) cell_calls: Mutex<BTreeMap<(TurnKey, String), CellCall>>,
}

#[derive(Clone)]
pub(super) struct CellCall {
    pub(super) path: Option<CriticalPath>,
    pub(super) parent: ToolCallId,
    pub(super) catalog: crate::ModelToolCatalogSnapshot,
    pub(super) tools: Arc<dyn ToolService>,
    pub(super) policy: Arc<dyn ActionPolicyService>,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) struct TurnKey {
    pub(super) session_id: String,
    pub(super) thread_id: String,
    pub(super) turn_id: String,
}

impl TurnKey {
    pub(super) fn new(
        session_id: impl Into<String>,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> Self {
        Self {
            session_id: session_id.into(),
            thread_id: thread_id.to_string(),
            turn_id: turn_id.to_string(),
        }
    }

    pub(super) fn session_key(&self) -> (String, String) {
        (self.session_id.clone(), self.thread_id.clone())
    }

    pub(super) fn session_id(&self) -> Result<CodeModeSessionId, CoreError> {
        CodeModeSessionId::new(format!("code-mode-{}-{}", self.session_id, self.thread_id))
            .map_err(|error| CoreError::Execution(error.to_string()))
    }

    pub(super) fn thread_id(&self) -> Result<ThreadId, CoreError> {
        ThreadId::new(self.thread_id.clone())
            .map_err(|error| CoreError::Execution(error.to_string()))
    }

    pub(super) fn turn_id(&self) -> Result<TurnId, CoreError> {
        TurnId::new(self.turn_id.clone()).map_err(|error| CoreError::Execution(error.to_string()))
    }
}

impl CodeModeBroker {
    pub(crate) fn new(
        executor: tokio::runtime::Handle,
        threads: Arc<ThreadController>,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Self {
        Self {
            tools,
            policy,
            inner: Arc::new(CodeModeBrokerInner {
                executor,
                threads,
                sessions: Mutex::new(BTreeMap::new()),
                host: CodeModeHost::default(),
                cell_calls: Mutex::new(BTreeMap::new()),
            }),
        }
    }

    /// Rebinds future execution services while retaining live cells and their frozen invokers.
    pub(crate) fn with_tool_service(
        &self,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Self {
        Self {
            inner: Arc::clone(&self.inner),
            tools,
            policy,
        }
    }

    /// Releases this Turn's cells without retaining the broker or the Thread controller.
    pub(crate) fn turn_cleanup(
        &self,
        session_id: &ash_protocol::SessionId,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> impl FnOnce() + Send + use<> {
        let inner = Arc::downgrade(&self.inner);
        let key = TurnKey::new(session_id.to_string(), thread_id, turn_id);
        move || {
            if let Some(inner) = inner.upgrade() {
                Self::close_turn(&inner, &key);
            }
        }
    }

    fn close_turn(inner: &CodeModeBrokerInner, key: &TurnKey) {
        let runtime = inner
            .sessions
            .lock()
            .unwrap()
            .get(&key.session_key())
            .cloned();
        let cells = {
            let mut calls = inner.cell_calls.lock().unwrap();
            let cells = calls
                .keys()
                .filter(|(owner, _)| owner == key)
                .map(|(_, id)| id.clone())
                .collect::<Vec<_>>();
            calls.retain(|(owner, _), _| owner != key);
            cells
        };
        if let Some(runtime) = runtime {
            for id in cells {
                if let Ok(id) = CellId::new(id) {
                    let _ = blocking(|| runtime.terminate(&id));
                }
            }
        }
    }

    pub(crate) fn close_session(&self, session_id: &ash_protocol::SessionId) {
        let session_id = session_id.as_str();
        let removed = {
            let mut runtimes = self
                .inner
                .sessions
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let keys = runtimes
                .keys()
                .filter(|(session, _)| session == session_id)
                .cloned()
                .collect::<Vec<_>>();
            keys.into_iter()
                .filter_map(|key| runtimes.remove(&key))
                .collect::<Vec<_>>()
        };
        for runtime in removed {
            blocking(|| runtime.close());
        }
        self.inner
            .cell_calls
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|(key, _), _| key.session_id != session_id);
    }

    pub(crate) fn augment_catalog(
        &self,
        catalog: crate::ModelToolCatalogSnapshot,
        mode: ToolMode,
    ) -> Result<crate::ModelToolCatalogSnapshot, CoreError> {
        if !mode.requires_code_mode() {
            return Ok(catalog);
        }
        let definitions = control_definitions();
        if catalog
            .definitions()
            .iter()
            .any(|definition| is_control_name(&definition.name))
        {
            return Err(CoreError::Policy(
                "ordinary Tool catalog conflicts with the reserved Code Mode control tool name"
                    .into(),
            ));
        }
        if mode == ToolMode::CodeModeOnly {
            return Ok(crate::ModelToolCatalogSnapshot::new(definitions));
        }
        Ok(catalog.with_additional_definitions(definitions))
    }

    pub(crate) fn bind_control_call(
        &self,
        call: &ToolCall,
        caller: ToolCallCaller,
    ) -> Result<Option<ToolCallBinding>, CoreError> {
        let Some(definition) = control_definition(&call.name) else {
            return Ok(None);
        };
        if !matches!(caller, ToolCallCaller::Direct) {
            return Err(CoreError::Policy(
                "Code Mode control tools may only be called directly by the model".into(),
            ));
        }
        let definition_digest = ActionDigest::from_canonical_bytes(
            serde_json::to_vec(&definition)
                .map_err(|error| CoreError::Execution(error.to_string()))?,
        );
        Ok(Some(ToolCallBinding {
            registry_incarnation: None,
            registry_generation: 0,
            definition_digest: format!("sha256:{}", definition_digest.as_str()),
            source_chain: vec![ash_protocol::ToolSourceProvenance::System {
                id: "code-mode".into(),
            }],
            activity: None,
            caller,
        }))
    }

    pub(crate) fn owns_control_binding(
        &self,
        call: &ToolCall,
        binding: Option<&ToolCallBinding>,
    ) -> bool {
        let Some(binding) = binding else {
            return false;
        };
        self.bind_control_call(call, ToolCallCaller::Direct)
            .ok()
            .flatten()
            .is_some_and(|expected| &expected == binding)
    }

    pub(crate) fn validate_control_binding(
        &self,
        call: &ToolCall,
        binding: Option<&ToolCallBinding>,
    ) -> Result<(), CoreError> {
        let expected = self
            .bind_control_call(call, ToolCallCaller::Direct)?
            .ok_or_else(|| {
                CoreError::Execution(format!("not a Code Mode control tool: {}", call.name))
            })?;
        if Some(&expected) != binding {
            return Err(CoreError::Execution(format!(
                "Code Mode control binding is unavailable or no longer matches {}",
                call.name
            )));
        }
        Ok(())
    }

    pub(crate) fn prepare_control(
        &self,
        call: &ToolCall,
    ) -> Result<ash_action_policy::ActionReviewRequest, CoreError> {
        if !is_control_name(&call.name) {
            return Err(CoreError::Policy(format!(
                "not a Code Mode control tool: {}",
                call.name
            )));
        }
        let digest = ActionDigest::from_canonical_bytes(
            serde_json::to_vec(call).map_err(|error| CoreError::Execution(error.to_string()))?,
        );
        Ok(ash_action_policy::ActionReviewRequest::new(
            ResolvedAction::new(
                digest,
                ActionKind::SystemOperation,
                format!("execute Code Mode {} control request", call.name),
                CapabilitySet::new([Capability::new(
                    CapabilityKind::SystemConfiguration,
                    "code-mode",
                )]),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, "code-mode"),
            SandboxCompatibility::NotApplicable {
                reason: "Code Mode control execution is isolated by the runtime; nested ordinary tools are reviewed separately".into(),
            },
            ActionPolicyRevision::new(self.policy.revision()),
        ))
    }

    pub(crate) async fn execute(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
        updates: Arc<dyn ThreadUpdateSink>,
        hooks: Arc<dyn HookService>,
        observer: Arc<dyn crate::TurnExecutionObserver>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        match call.name.as_str() {
            EXEC_TOOL_NAME => {
                self.execute_cell(context, call, updates, hooks, observer)
                    .await
            }
            WAIT_TOOL_NAME => self.wait_cell(context, call).await,
            _ => Err(CoreError::InvalidInput(format!(
                "not a Code Mode control tool: {}",
                call.name
            ))),
        }
    }

    async fn execute_cell(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
        updates: Arc<dyn ThreadUpdateSink>,
        hooks: Arc<dyn HookService>,
        observer: Arc<dyn crate::TurnExecutionObserver>,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let source = required_string(&call.arguments, &["source", "code"], "source")?;
        let parsed_source = parse_exec_source(&source)?;
        let yield_time_ms = optional_u64(&call.arguments, &["yieldTimeMs", "yield_time_ms"])?
            .or(parsed_source.yield_time_ms)
            .unwrap_or(ash_code_mode_protocol::DEFAULT_EXEC_YIELD_TIME_MS);
        let max_output_tokens =
            optional_u64(&call.arguments, &["maxOutputTokens", "max_output_tokens"])?
                .or(parsed_source.max_output_tokens.map(u64::from))
                .map(|value| {
                    u32::try_from(value)
                        .map_err(|_| CoreError::InvalidInput("maxOutputTokens is too large".into()))
                })
                .transpose()?;
        let thread_id = context.thread_id().clone();
        let turn_id = context.turn_id().clone();
        let snapshot = self.inner.threads.read_thread(&thread_id).await?;
        let key = TurnKey::new(snapshot.session_id.to_string(), &thread_id, &turn_id);
        let tool_results = crate::model_tool_catalog::tool_activation_results(
            snapshot
                .items
                .iter()
                .filter(|item| item.turn_id() == &turn_id),
        )?;
        // CodeModeOnly hides ordinary tools from the model, but those same tools must remain
        // available through the JavaScript projection. Keep the runtime catalog independent from
        // the model-facing mode filter while retaining the exact activated registry snapshot.
        let frozen_catalog = self
            .tools
            .code_mode_catalog_snapshot(&mut tool_results.iter())?;
        let frozen_catalog = match snapshot.agent_configuration() {
            Some(seed) => frozen_catalog.restrict_to_names(&seed.capability_scope.tools),
            None => frozen_catalog,
        };
        let frozen_catalog = match snapshot
            .turns
            .iter()
            .find(|turn| &turn.turn_id == context.turn_id())
            .and_then(|turn| turn.tool_profile.as_ref())
        {
            Some(profile) if profile.id == crate::tool_profile::SELECTED_CODING_TOOL_PROFILE_ID => {
                frozen_catalog.restrict_to_names(&profile.tool_names)
            }
            _ => frozen_catalog,
        };
        let frozen_catalog = match snapshot
            .turns
            .iter()
            .find(|turn| &turn.turn_id == context.turn_id())
            .and_then(|turn| turn.tool_profile.as_ref())
        {
            Some(profile) => frozen_catalog
                .with_frozen_tool_names(profile)
                .with_tool_scope(profile),
            None => frozen_catalog,
        };
        // Nested execution validates the original tool-owned definition. Session
        // parameters and model wording only affect the JavaScript declarations.
        let mut model_catalog = frozen_catalog
            .clone()
            .for_session(&snapshot.session_id)
            .await?;
        if let Some(instructions) = snapshot
            .turns
            .iter()
            .find(|turn| &turn.turn_id == context.turn_id())
            .and_then(|turn| turn.instructions.as_ref())
        {
            model_catalog = model_catalog.with_model_descriptions(instructions);
        }
        let projected = projected_tools(model_catalog.definitions())?;
        let runtime = self.session_for(&key, context.cancellation())?;
        let invoker = Arc::new(BrokerToolInvoker::new(
            Arc::downgrade(&self.inner),
            key.clone(),
            context.cancellation(),
            updates,
            hooks,
            observer,
            self.inner.threads.next_stream_instance_id(),
        ));
        let path = context.timing.path().map(CriticalPath::fork_tool);
        // The synchronous Host protocol can wait on tools scheduled on this
        // same runtime. Keep registration and cleanup attached to the caller.
        let (started, outcome) = blocking(|| {
            let started = runtime
                .execute(
                    ExecuteRequest {
                        session_id: key.session_id()?,
                        tool_call_id: call.id.clone(),
                        source: parsed_source.source,
                        enabled_tools: projected,
                        yield_time_ms,
                        max_output_tokens,
                    },
                    invoker,
                )
                .map_err(runtime_error)?;
            if let Err(error) = self.register_cell(
                &key,
                &started.cell_id,
                CellCall {
                    path: path.clone(),
                    parent: call.id.clone(),
                    catalog: frozen_catalog,
                    tools: Arc::clone(&self.tools),
                    policy: Arc::clone(&self.policy),
                },
                context.cancellation(),
            ) {
                let _ = runtime.terminate(&started.cell_id);
                return Err(error);
            }
            let outcome = observe_runtime(
                &runtime,
                started.cell_id.clone(),
                yield_time_ms,
                max_output_tokens,
                context.cancellation(),
            );
            Ok::<_, CoreError>((started, outcome))
        })?;
        join_observed_cell(context, path.as_ref(), &outcome);
        self.release_finished_cell(&key, &runtime, &started.cell_id);
        runtime_wait_output(outcome?)
    }

    fn register_cell(
        &self,
        key: &TurnKey,
        cell_id: &CellId,
        call: CellCall,
        cancellation: &CancellationToken,
    ) -> Result<(), CoreError> {
        let mut calls = self
            .inner
            .cell_calls
            .lock()
            .map_err(|_| CoreError::Execution("Code Mode cell registry was poisoned".into()))?;
        // Interruption cancels the Turn before clearing this registry. Registering under
        // the same lock gives that cleanup ownership even when the host starts a cell late.
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        calls.insert((key.clone(), cell_id.to_string()), call);
        Ok(())
    }

    async fn wait_cell(
        &self,
        context: &ToolExecutionContext<'_>,
        call: &ToolCall,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let cell_id = required_string(&call.arguments, &["cellId", "cell_id"], "cellId").and_then(
            |value| CellId::new(value).map_err(|error| CoreError::InvalidInput(error.to_string())),
        )?;
        let yield_time_ms = optional_u64(&call.arguments, &["yieldTimeMs", "yield_time_ms"])?
            .unwrap_or(ash_code_mode_protocol::DEFAULT_EXEC_YIELD_TIME_MS);
        let max_output_tokens =
            optional_u64(&call.arguments, &["maxOutputTokens", "max_output_tokens"])?
                .map(|value| {
                    u32::try_from(value)
                        .map_err(|_| CoreError::InvalidInput("maxOutputTokens is too large".into()))
                })
                .transpose()?;
        let terminate = call
            .arguments
            .get("terminate")
            .or_else(|| call.arguments.get("terminateCell"))
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(false);
        let snapshot = self.inner.threads.read_thread(context.thread_id()).await?;
        let key = TurnKey::new(
            snapshot.session_id.to_string(),
            context.thread_id(),
            context.turn_id(),
        );
        let runtime = self
            .inner
            .sessions
            .lock()
            .map_err(|_| CoreError::Execution("Code Mode runtime registry was poisoned".into()))?
            .get(&key.session_key())
            .cloned();
        let Some(runtime) = runtime else {
            return Ok(ToolExecutionOutput::Failure(
                "Code Mode cell is unavailable; a process restart never replays a cell".into(),
            ));
        };
        let Some(path) = self
            .inner
            .cell_calls
            .lock()
            .unwrap()
            .get(&(key.clone(), cell_id.to_string()))
            .map(|cell| cell.path.clone())
        else {
            return Ok(ToolExecutionOutput::Failure(
                "Code Mode cell does not belong to this turn".into(),
            ));
        };
        let outcome = blocking(|| {
            if terminate {
                cancellation_aware_terminate_or_wait(
                    &runtime,
                    cell_id.clone(),
                    yield_time_ms,
                    max_output_tokens,
                    context.cancellation(),
                )
            } else {
                observe_runtime(
                    &runtime,
                    cell_id.clone(),
                    yield_time_ms,
                    max_output_tokens,
                    context.cancellation(),
                )
            }
        });
        join_observed_cell(context, path.as_ref(), &outcome);
        self.release_finished_cell(&key, &runtime, &cell_id);
        runtime_wait_output(outcome?)
    }

    fn release_finished_cell(&self, key: &TurnKey, runtime: &CodeModeSession, cell_id: &CellId) {
        if !runtime.has_cell(cell_id) {
            self.inner
                .cell_calls
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .remove(&(key.clone(), cell_id.to_string()));
        }
    }

    fn session_for(
        &self,
        key: &TurnKey,
        cancellation: &CancellationToken,
    ) -> Result<CodeModeSession, CoreError> {
        let session_id = key.session_id()?;
        let mut runtimes =
            self.inner.sessions.lock().map_err(|_| {
                CoreError::Execution("Code Mode session registry was poisoned".into())
            })?;
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        // Constructing the handle does no process I/O while holding the registry.
        Ok(runtimes
            .entry(key.session_key())
            .or_insert_with(|| {
                self.inner
                    .host
                    .session(session_id, CodeModeLimits::default())
            })
            .clone())
    }
}

// A deadline, termination or failed lookup releases the caller independently
// of the cell. A yielded value or result observes its completed dependencies.
fn join_observed_cell(
    context: &ToolExecutionContext<'_>,
    cell: Option<&CriticalPath>,
    outcome: &Result<WaitOutcome, CoreError>,
) {
    if let (Some(parent), Some(cell)) = (context.timing.path(), cell)
        && matches!(
            outcome,
            Ok(WaitOutcome::LiveCell {
                response: RuntimeResponse::Result { .. } | RuntimeResponse::Yielded { .. },
            })
        )
    {
        parent.join_tool(cell);
    }
}

#[cfg(test)]
#[path = "broker_tests.rs"]
mod tests;

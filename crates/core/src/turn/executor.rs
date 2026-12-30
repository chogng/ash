#[path = "answer_review.rs"]
mod answer_review;

use super::code_mode::CodeModeBroker;
use super::recover_dispatch;
use super::tool_scheduler::EarlyReviews;
use super::tool_scheduler::ToolScheduler;
use super::tool_scheduler::ToolSchedulingProgress;
use crate::ActionPolicyService;
use crate::CompletedTurn;
use crate::ContextAssembler;
use crate::ContextCompactionRequest;
use crate::ContextCompactionResult;
use crate::ContextCompactionService;
use crate::CoreError;
use crate::HarnessContext;
use crate::HarnessContextProvider;
use crate::HarnessInstructions;
use crate::HookService;
use crate::ModelSelection;
use crate::ModelService;
use crate::ModelStreamSink;
use crate::NoHooks;
use crate::NoThreadUpdates;
use crate::NoTools;
use crate::ThreadController;
use crate::ThreadExecutionContext;
use crate::ThreadUpdateSink;
use crate::ToolActivationResult;
use crate::ToolService;
use crate::TurnCompletedHookRequest;
use crate::TurnExecutionFinished;
use crate::TurnExecutionKind;
use crate::TurnExecutionObserver;
use crate::TurnExecutionStarted;
use crate::TurnExecutionTerminalState;
use crate::context::CONTEXT_CALIBRATION_REVISION;
use crate::context::CONTEXT_ESTIMATOR_REVISION;
use crate::context::ContextMeasurementDisposition;
use crate::context::ContextMeasurementPolicy;
use crate::context::ContextOverflowRecoveryPreparation;
use crate::context::InstructionFragment;
use crate::context::InstructionPlacement;
use crate::context::InstructionRetention;
use crate::context::InstructionSource;
use crate::context::ManualContextCompactionPreparation;
use crate::context::ModelContextCompactionService;
use crate::context::ModelInvocationPreparation;
use crate::context::calibrated_budget;
use crate::context::resolve_extension_fragment;
use crate::thread_controller::CommitContextCheckpointRequest;
use crate::thread_controller::CommitModelResponseResult;
use crate::thread_controller::PrepareModelInvocationRequest;
use crate::thread_controller::TurnInterruption;
use crate::thread_controller::TurnModelServices;
use crate::thread_controller::TurnStart;
use crate::turn::TurnExecutionBackend;
use crate::turn_policy::UnavailableActionPolicyService;
use ash_async_utils::Cancellation;
use ash_async_utils::CancellationReason;
use ash_async_utils::CancellationToken;
use ash_context_engine::ContextTokenMeasurementOutcome;
use ash_protocol::HookEvent;
use ash_protocol::ItemId;
use ash_protocol::ModelInputEstimate;
use ash_protocol::ModelResponse;
use ash_protocol::ModelStreamEvent;
use ash_protocol::ResponseItem;
use ash_protocol::SessionId;
use ash_protocol::StableTurnError;
use ash_protocol::StreamCursor;
use ash_protocol::StreamInstanceId;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ThreadUpdate;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolCall;
use ash_protocol::TurnId;
use ash_protocol::TurnKind;
use ash_protocol::TurnStatus;
use ash_turn_milestones::AssistantTextCandidate;
use ash_turn_milestones::MatchedMilestone;
use ash_turn_milestones::TurnMilestones;
use ash_utils_critical_path::Work;
use ash_utils_stream_parser::AssistantTextMode;
use ash_utils_stream_parser::AssistantTextStreamParser;
use ash_utils_stream_parser::strip_citations;
use core_api::HookEventDecision;
use core_api::HookEventRequest;
use core_api::HookEventScope;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;
use tokio::runtime::Handle;

/// Executes provider-independent model and tool steps for one already-started Turn.
///
/// The executor derives every invocation from the latest durable Thread snapshot. It delegates
/// all mutations to [`ThreadController`], so model and tool I/O never owns the Thread projection
/// lock or writer lease. The loop continues while the model requests follow-up work; it does not
/// impose a process-local model-invocation count that would reset after approval or recovery.
#[derive(Clone)]
pub struct TurnExecutor {
    tool_executor: Handle,
    pub(super) threads: Arc<ThreadController>,
    model: Arc<dyn ModelService>,
    web_search: core_api::ModelWebSearch,
    web_search_fallback: Option<Arc<dyn core_api::WebSearchBackend>>,
    // A continuation starts a new Turn and must read the profile again, even when launched by a frozen executor.
    pub(super) model_source: Arc<dyn ModelService>,
    model_compaction: bool,
    pub(super) tools: Arc<dyn ToolService>,
    policy: Arc<dyn ActionPolicyService>,
    policy_source: Arc<dyn ActionPolicyService>,
    review_environment: Option<Arc<dyn core_api::ReviewEnvironmentService>>,
    compaction: Arc<dyn ContextCompactionService>,
    updates: Arc<dyn ThreadUpdateSink>,
    pub(super) harness_context: Arc<dyn HarnessContextProvider>,
    context_sources: std::collections::BTreeMap<&'static str, Arc<dyn crate::ContextSource>>,
    hooks: Arc<dyn HookService>,
    execution_observer: Arc<dyn TurnExecutionObserver>,
    answer_retries: Arc<std::sync::atomic::AtomicUsize>,
    tool_gate: Arc<ash_direct_tool_timing::ToolGateTiming>,
    milestones: Option<Arc<TurnMilestones>>,
    activity: Option<Arc<dyn core_api::TurnExecutionActivity>>,
    pub(super) extensions: Arc<ash_extension_api::ExtensionRegistry>,
    code_mode: CodeModeBroker,
}

struct FixedHarnessContext {
    snapshot: Arc<HarnessContext>,
}

#[async_trait::async_trait]
impl HarnessContextProvider for FixedHarnessContext {
    async fn snapshot(
        &self,
        _: &crate::HarnessContextRequest<'_>,
    ) -> Result<Arc<HarnessContext>, CoreError> {
        Ok(Arc::clone(&self.snapshot))
    }
}

/// Terminal result of one executor run.
pub enum TurnExecutionOutcome {
    Completed(CompletedTurn),
    ShellCompleted { sequence: u64 },
    ToolCompleted { sequence: u64 },
    ContextCompacted { sequence: u64 },
    AdvisorCompleted { sequence: u64 },
    WaitingForApproval,
    WaitingForCapability,
}

impl TurnExecutor {
    pub(crate) async fn goal_creation_effort(
        &self,
        last_turn: Option<&crate::thread_reducer::TurnSnapshot>,
    ) -> Option<ash_protocol::ReasoningEffort> {
        let selection = last_turn
            .and_then(|turn| turn.model.as_ref())
            .map_or(ModelSelection::ConfiguredDefault, ModelSelection::Session);
        let requested = last_turn.and_then(|turn| turn.reasoning_effort);
        self.model_source
            .reasoning_config(selection, requested)
            .await
            .ok()
            .flatten()
            .map(|reasoning| reasoning.effort)
    }

    /// Releases process-local cells and stored values when a session is stopped or archived.
    pub fn close_code_mode_session(&self, session_id: &SessionId) {
        self.threads.finish_session_turns(session_id);
        self.close_directory_code_mode(session_id);
    }

    /// Closes the cells in this directory runtime without changing shared Thread model state.
    pub fn close_directory_code_mode(&self, session_id: &SessionId) {
        self.code_mode.close_session(session_id);
    }

    /// Captures the model-neutral direct tool surface for a newly accepted Turn.
    pub fn tool_profile_snapshot(&self) -> Result<ash_protocol::ToolProfileSnapshot, CoreError> {
        let catalog = self.tools.model_catalog_snapshot(&mut std::iter::empty())?;
        crate::tool_profile::snapshot_tool_profile(catalog.definitions())
    }

    pub(crate) fn agent_tool_catalog(&self) -> core_api::AgentToolCatalog {
        self.tools.agent_tool_catalog()
    }

    /// Resolves a product capability scope against the host's complete tool catalog.
    pub fn resolve_tool_scope(
        &self,
        scope: &ash_protocol::ToolScope,
    ) -> Result<Vec<ash_protocol::ToolName>, CoreError> {
        self.tools.resolve_tool_scope(scope)
    }

    /// Freezes an explicitly selected subset of the current tool definitions for a worker.
    pub fn tool_profile_for_names(
        &self,
        names: &[ash_protocol::ToolName],
    ) -> Result<ash_protocol::ToolProfileSnapshot, CoreError> {
        let catalog = self.tools.model_catalog_snapshot(&mut std::iter::empty())?;
        let selected = catalog
            .definitions()
            .iter()
            .filter(|definition| names.contains(&definition.name))
            .cloned()
            .collect::<Vec<_>>();
        if selected.len() != names.iter().collect::<BTreeSet<_>>().len() {
            return Err(CoreError::InvalidInput(
                "Requested worker tools are no longer available".into(),
            ));
        }
        let mut profile = crate::tool_profile::snapshot_tool_profile(&selected)?;
        profile.id = crate::tool_profile::SELECTED_CODING_TOOL_PROFILE_ID.into();
        Ok(profile)
    }

    /// Shares the execution tool surface with inspections before or during a Turn.
    pub(super) fn context_tool_catalog(
        &self,
        results: &[ToolActivationResult<'_>],
        turn: Option<&crate::TurnSnapshot>,
        persistent: bool,
        mode: ash_protocol::ToolMode,
        instructions: Option<&ash_protocol::TurnInstructions>,
    ) -> Result<crate::ModelToolCatalogSnapshot, CoreError> {
        let catalog = self.tools.model_catalog_snapshot(&mut results.iter())?;
        let profile = turn.and_then(|turn| turn.tool_profile.as_ref());
        let catalog = match profile {
            Some(profile) if profile.id == crate::tool_profile::SELECTED_CODING_TOOL_PROFILE_ID => {
                catalog.restrict_to_names(&profile.tool_names)
            }
            _ => catalog,
        };
        let catalog = if let Some(profile) = profile {
            let frozen_definitions = catalog
                .definitions()
                .iter()
                .filter(|definition| !catalog.activated_names().contains(&definition.name))
                .cloned()
                .collect::<Vec<_>>();
            crate::tool_profile::validate_tool_profile_definitions(
                profile,
                &frozen_definitions,
                self.tools.as_ref(),
            )?;
            catalog.with_frozen_tool_names(profile)
        } else {
            catalog
        };
        let advisor = turn.is_some_and(|turn| turn.advisor.is_some());
        let catalog = if !advisor || !persistent {
            let names = catalog
                .definitions()
                .iter()
                .filter(|tool| match tool.name.as_str() {
                    "advisor" => advisor,
                    "update_up_next" | "curr_time" | "send_message_to_user_async" => persistent,
                    _ => true,
                })
                .map(|tool| tool.name.clone())
                .collect::<Vec<_>>();
            catalog.restrict_to_names(&names)
        } else {
            catalog
        };
        let catalog = self.code_mode.augment_catalog(catalog, mode)?;
        let catalog = match profile {
            Some(profile) => catalog.with_tool_scope(profile),
            None => catalog,
        };
        Ok(match instructions {
            Some(instructions) => catalog.with_model_descriptions(instructions),
            None => catalog,
        })
    }

    pub fn list_app_tools(
        &self,
        origin: &ash_protocol::ToolCall,
        binding: &ash_protocol::ToolCallBinding,
    ) -> Result<Vec<serde_json::Value>, CoreError> {
        self.tools.validate_call_binding(origin, Some(binding))?;
        self.tools.list_app_tools(origin, binding)
    }

    /// Resolves an App target and its immutable binding through the originating service.
    pub fn resolve_app_tool_call(
        &self,
        origin: &ToolCall,
        binding: &ash_protocol::ToolCallBinding,
        name: &str,
        arguments: serde_json::Value,
        id: ash_protocol::ToolCallId,
    ) -> Result<(ToolCall, ash_protocol::ToolCallBinding), CoreError> {
        self.tools
            .resolve_app_tool_call(origin, binding, name, arguments, id)
    }

    /// Opens a resource without executing the tool again or altering its committed result.
    pub async fn read_tool_resource(
        &self,
        call: &ash_protocol::ToolCall,
        binding: &ash_protocol::ToolCallBinding,
        uri: &str,
        cancellation: &CancellationToken,
    ) -> Result<ash_protocol::ToolOutputArtifact, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        self.tools.validate_call_binding(call, Some(binding))?;
        self.tools.read_resource(call, uri, cancellation).await
    }

    /// Freezes the exact durable binding for a host-created Tool Call.
    pub fn bind_tool_call(
        &self,
        call: &ToolCall,
        caller: ash_protocol::ToolCallCaller,
    ) -> Result<ash_protocol::ToolCallBinding, CoreError> {
        self.tools
            .bind_call(call, caller)?
            .ok_or_else(|| CoreError::Execution("tool service did not return a binding".into()))
    }

    /// Creates and durably commits one code-mode nested call through the ordinary scheduler path.
    ///
    /// The code runtime supplies only stable cell/runtime identities and canonical arguments. Core
    /// allocates the nested Tool Call identity, freezes the ordinary binding, and records the call;
    /// approval, execution, cancellation, and uncertain-outcome handling remain unchanged.
    pub async fn record_code_mode_nested_call(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        parent_tool_call_id: &ash_protocol::ToolCallId,
        cell_id: impl Into<String>,
        runtime_call_id: impl Into<String>,
        name: ash_protocol::ToolName,
        arguments: serde_json::Value,
    ) -> Result<ash_protocol::ToolCallId, CoreError> {
        let runtime_call_id = runtime_call_id.into();
        let call_id = parent_tool_call_id.code_mode_child(&runtime_call_id);
        let call = ToolCall {
            id: call_id.clone(),
            name: name.clone(),
            arguments,
        };
        let binding = self.bind_tool_call(
            &call,
            ash_protocol::ToolCallCaller::CodeMode {
                parent_tool_call_id: parent_tool_call_id.clone(),
                cell_id: cell_id.into(),
                runtime_call_id,
            },
        )?;
        self.threads
            .record_tool_call(
                thread_id,
                turn_id,
                crate::RecordToolCallRequest {
                    tool_call_id: Some(call_id.clone()),
                    name,
                    arguments_json: serde_json::to_string(&call.arguments)
                        .map_err(|error| CoreError::Context(error.to_string()))?,
                    binding: Some(binding),
                },
            )
            .await?;
        Ok(call_id)
    }

    pub fn new(
        threads: Arc<ThreadController>,
        model: Arc<dyn ModelService>,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Self {
        Self::new_with_executor(
            threads,
            model,
            tools,
            policy,
            tokio::runtime::Handle::current(),
        )
    }

    /// Shares one executor across ordinary batches, nested Code Mode calls and clones.
    pub fn new_with_executor(
        threads: Arc<ThreadController>,
        model: Arc<dyn ModelService>,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
        tool_executor: Handle,
    ) -> Self {
        let model: Arc<dyn ModelService> = Arc::new(
            crate::attachment_model_service::AttachmentModelService::new(
                model,
                threads.attachments(),
            ),
        );
        let compaction = Arc::new(ModelContextCompactionService::new(
            model.clone(),
            threads.diagnostics.clone(),
        ));
        let code_mode = CodeModeBroker::new(
            tool_executor.clone(),
            Arc::clone(&threads),
            Arc::clone(&tools),
            Arc::clone(&policy),
        );
        Self {
            tool_executor,
            threads,
            model_source: Arc::clone(&model),
            web_search: core_api::ModelWebSearch::Unavailable,
            web_search_fallback: None,
            model,
            model_compaction: true,
            tools,
            policy_source: Arc::clone(&policy),
            policy,
            review_environment: None,
            compaction,
            updates: Arc::new(NoThreadUpdates),
            harness_context: Arc::new(FixedHarnessContext {
                snapshot: Arc::new(HarnessContext::default()),
            }),
            context_sources: std::collections::BTreeMap::new(),
            hooks: Arc::new(NoHooks),
            execution_observer: Arc::new(crate::NoTurnExecutionObserver),
            answer_retries: Arc::default(),
            tool_gate: Arc::default(),
            milestones: None,
            activity: None,
            extensions: Arc::new(ash_extension_api::ExtensionRegistry::default()),
            code_mode,
        }
    }

    pub fn without_tools(threads: Arc<ThreadController>, model: Arc<dyn ModelService>) -> Self {
        Self::new(
            threads,
            model,
            Arc::new(NoTools),
            Arc::new(UnavailableActionPolicyService),
        )
    }

    pub fn with_review_environment(
        mut self,
        environment: Arc<dyn core_api::ReviewEnvironmentService>,
    ) -> Self {
        self.review_environment = Some(environment);
        self
    }

    /// Adds the outer transport sink for durable and transient Thread updates.
    pub fn with_thread_updates(mut self, updates: Arc<dyn ThreadUpdateSink>) -> Self {
        self.updates = updates;
        self
    }

    /// Uses immutable prompt additions captured by the host for this environment runtime.
    pub fn with_instructions(mut self, instructions: Arc<HarnessInstructions>) -> Self {
        self.harness_context = Arc::new(FixedHarnessContext {
            snapshot: Arc::new(HarnessContext::new(instructions.as_ref().clone())),
        });
        self
    }

    /// Resolves immutable host context at model-invocation boundaries.
    pub fn with_harness_context_provider(
        mut self,
        harness_context: Arc<dyn HarnessContextProvider>,
    ) -> Self {
        self.harness_context = harness_context;
        self
    }

    /// Rebinds execution capabilities while preserving installed context and lifecycle services.
    pub fn with_tool_service(
        mut self,
        tools: Arc<dyn ToolService>,
        policy: Arc<dyn ActionPolicyService>,
    ) -> Self {
        self.code_mode = self
            .code_mode
            .with_tool_service(Arc::clone(&tools), Arc::clone(&policy));
        self.tools = tools;
        self.policy_source = Arc::clone(&policy);
        self.policy = policy;
        self
    }

    /// Installs one named evidence source without replacing other domains. Rebinding the same
    /// name replaces only that source; names define deterministic collection order.
    pub fn with_context_source(
        mut self,
        name: &'static str,
        source: Arc<dyn crate::ContextSource>,
    ) -> Self {
        self.context_sources.insert(name, source);
        self
    }

    /// Removes the named domain when its host authority or runtime is retired.
    pub fn without_context_source(mut self, name: &'static str) -> Self {
        self.context_sources.remove(name);
        self
    }

    /// Overrides checkpoint generation while retaining Core-owned provenance and commit checks.
    pub fn with_context_compaction_service(
        mut self,
        compaction: Arc<dyn ContextCompactionService>,
    ) -> Self {
        self.compaction = compaction;
        self.model_compaction = false;
        self
    }

    /// Installs the host-owned Hook runtime used at Core safe-points.
    pub fn with_hooks(mut self, hooks: Arc<dyn HookService>) -> Self {
        self.hooks = hooks;
        self
    }

    /// Installs the host-owned durable change checkpoint observer.
    pub fn with_execution_observer(mut self, observer: Arc<dyn TurnExecutionObserver>) -> Self {
        self.execution_observer = observer;
        self
    }

    /// Installs host resources scoped to execution, including resumed and Shell Turns.
    pub fn with_execution_activity(
        mut self,
        activity: Arc<dyn core_api::TurnExecutionActivity>,
    ) -> Self {
        self.activity = Some(activity);
        self
    }

    /// Installs the shared agent extension registry used at model-invocation safe points.
    pub fn with_extensions(
        mut self,
        extensions: Arc<ash_extension_api::ExtensionRegistry>,
    ) -> Self {
        self.extensions = extensions;
        self
    }

    /// Sets the host service to use only when the selected connection has no native search.
    pub fn with_web_search_fallback(
        mut self,
        backend: Arc<dyn core_api::WebSearchBackend>,
    ) -> Self {
        self.web_search_fallback = Some(backend);
        self
    }

    pub fn policy_revision(&self) -> String {
        self.policy.revision()
    }

    /// Enqueues one Turn on its Thread-owned execution mailbox and returns after acceptance.
    ///
    /// The mailbox runs model and tool I/O away from the caller and from the Thread projection
    /// lock. Completion, failure, and cancellation remain durable Core transitions.
    pub async fn start(&self, thread_id: &ThreadId, turn_id: &TurnId) -> Result<(), CoreError> {
        self.enqueue_turn(thread_id, turn_id, TurnStart::New).await
    }

    async fn freeze_turn_models(
        &self,
        turn: &crate::TurnSnapshot,
    ) -> Result<TurnModelServices, CoreError> {
        // Older Goal continuations may contain an unresolved Advisor preference.
        let advisor_model = turn
            .advisor
            .as_ref()
            .map(|advisor| {
                advisor.model.as_ref().ok_or_else(|| {
                    CoreError::Execution("Turn Advisor configuration has no frozen model".into())
                })
            })
            .transpose()?;
        let selection = turn
            .model
            .as_ref()
            .map_or(ModelSelection::ConfiguredDefault, ModelSelection::Session);
        let model = self
            .model_source
            .snapshot_for_turn(selection, turn.directory.as_ref())
            .await?
            .unwrap_or_else(|| Arc::clone(&self.model_source));
        let policy = self
            .policy_source
            .snapshot_for_mode(Arc::clone(&model), turn.approval_mode)
            .await?
            .unwrap_or_else(|| Arc::clone(&self.policy_source));
        let advisor = if let Some(advisor_model) = advisor_model {
            let auxiliary = model
                .snapshot(ModelSelection::Session(advisor_model))
                .await?
                .unwrap_or_else(|| Arc::clone(&model));
            Some((advisor_model.clone(), auxiliary))
        } else {
            None
        };
        let web_search = if turn.kind == TurnKind::Coding {
            let has_window = turn
                .instructions
                .as_ref()
                .is_some_and(|instructions| instructions.window_instructions().is_some());
            model
                .web_search()
                .for_turn(has_window, self.web_search_fallback.as_ref())
        } else {
            core_api::ModelWebSearch::Unavailable
        };
        Ok(TurnModelServices {
            web_search,
            image_input: model.tool_image_support(),
            model,
            policy,
            advisor,
        })
    }

    async fn enqueue_turn(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        start: TurnStart,
    ) -> Result<(), CoreError> {
        let executor = self.clone();
        let queued_thread_id = thread_id.clone();
        let queued_turn_id = turn_id.clone();
        self.threads
            .enqueue_runtime_turn(
                thread_id,
                turn_id,
                start,
                async |turn| self.freeze_turn_models(turn).await,
                |session_id| Box::new(self.code_mode.turn_cleanup(session_id, thread_id, turn_id)),
                move |execution| {
                    executor.run_queued_turn(queued_thread_id, queued_turn_id, execution)
                },
            )
            .await
    }

    fn run_queued_turn(
        mut self,
        thread_id: ThreadId,
        turn_id: TurnId,
        execution: ThreadExecutionContext,
    ) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(async move {
            let (thread_id, turn_id, execution) = (&thread_id, &turn_id, &execution);
            let Some((runtime, tools)) =
                self.threads
                    .scope_turn_execution(thread_id, turn_id, &self.tools, execution)
            else {
                return;
            };
            self.answer_retries = runtime.answer_retries.clone();
            self.tool_gate = runtime.tool_gate.clone();
            self.milestones = runtime.milestones.clone();
            if let Some(services) = &runtime.models {
                self.model = Arc::clone(&services.model);
                self.web_search = services.web_search.clone();
                self.policy = Arc::clone(&services.policy);
                if self.model_compaction {
                    self.compaction = Arc::new(ModelContextCompactionService::new(
                        Arc::clone(&self.model),
                        self.threads.diagnostics.clone(),
                    ));
                }
            }
            let cancellation = execution.cancellation();
            self.tools = tools;
            self.code_mode = self
                .code_mode
                .with_tool_service(Arc::clone(&self.tools), Arc::clone(&self.policy));
            let result = self.execute(thread_id, turn_id, cancellation).await;
            // Errors before terminal notification still release the admitted resources.
            if result.is_err() {
                self.threads
                    .release_failed_execution(thread_id, turn_id, execution);
            }
        })
    }

    /// In-process wakeups reuse the admitted resources. Only recovery lacks a monotonic start.
    pub async fn resume(&self, thread_id: &ThreadId, turn_id: &TurnId) -> Result<(), CoreError> {
        self.enqueue_turn(thread_id, turn_id, TurnStart::Recovered)
            .await
    }

    /// Enqueues every recovered running Turn that owns an unresolved durable Tool Call.
    ///
    /// Hosts should call this only after installing the same tool and policy services used for
    /// normal execution. A call that crossed its durable execution-start boundary is converted
    /// into an unknown-outcome Tool failure and is never replayed.
    pub async fn resume_recovered_tool_continuations(&self) -> Result<usize, CoreError> {
        self.resume_recovered_tool_continuations_matching(|_| true)
            .await
    }

    /// Resumes durable Tool continuations owned by the supplied Session authorities.
    pub async fn resume_recovered_tool_continuations_in_sessions(
        &self,
        session_ids: &BTreeSet<SessionId>,
    ) -> Result<usize, CoreError> {
        self.resume_recovered_tool_continuations_matching(|session_id| {
            session_ids.contains(session_id)
        })
        .await
    }

    /// Recovers durable extension work using its owning contributors.
    pub async fn resume_recovered_extension_turns_in_sessions(
        &self,
        sessions: &BTreeSet<SessionId>,
    ) -> Result<usize, CoreError> {
        let turns = self
            .extensions
            .recover_turns(sessions)
            .await
            .map_err(|error| CoreError::Execution(error.to_string()))?;
        let mut resumed = 0;
        for turn in &turns {
            if self
                .resume_recovered_turn(&turn.thread_id, &turn.turn_id)
                .await?
            {
                resumed += 1;
            }
        }
        Ok(resumed)
    }

    /// Re-evaluates extension work after an explicit user state change.
    pub async fn resume_extension_continuation(
        &self,
        thread: &ThreadId,
    ) -> Result<bool, CoreError> {
        let snapshot = self.threads.read_thread(thread).await?;
        let Some(completed) = snapshot
            .turns
            .iter()
            .rev()
            .find(|turn| turn.status == TurnStatus::Completed)
        else {
            return Ok(false);
        };
        self.start_extension_continuation(thread, &completed.turn_id)
            .await
    }

    async fn resume_recovered_tool_continuations_matching(
        &self,
        matches_session: impl Fn(&SessionId) -> bool,
    ) -> Result<usize, CoreError> {
        let mut resumed = 0;
        for snapshot in self.threads.list_loaded_threads()? {
            if !matches_session(&snapshot.session_id) {
                continue;
            }
            for turn in &snapshot.turns {
                if turn.status == TurnStatus::Running
                    && snapshot.has_resumable_tool_continuation(&turn.turn_id)
                    && self
                        .resume_recovered_turn(&snapshot.thread_id, &turn.turn_id)
                        .await?
                {
                    resumed += 1;
                }
            }
        }
        Ok(resumed)
    }

    async fn resume_recovered_turn(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> Result<bool, CoreError> {
        recover_dispatch(
            &self.threads,
            self.updates.as_ref(),
            thread_id,
            turn_id,
            self.resume(thread_id, turn_id).await,
        )
        .await
    }

    async fn notify_failed_turn(
        &self,
        execution: &TurnExecutionStarted,
        cancellation: &CancellationToken,
    ) {
        // A failed Turn is already durable; a Hook failure cannot rewrite its terminal fact.
        let _ = self
            .hooks
            .event(
                &HookEventRequest {
                    event: HookEvent::StopFailure,
                    scope: HookEventScope::Turn {
                        session_id: execution.session_id.clone(),
                        thread_id: execution.thread_id.clone(),
                        turn_id: execution.turn_id.clone(),
                    },
                    subject: None,
                    tool_name: None,
                },
                cancellation,
            )
            .await;
    }

    async fn execute(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        cancellation: &CancellationToken,
    ) -> Result<TurnExecutionOutcome, CoreError> {
        let _activity = self.activity.as_ref().and_then(|activity| activity.enter());
        let (session_id, sequence_before_execution, kind) = self
            .threads
            .with_thread_snapshot(thread_id, |snapshot| {
                let kind = snapshot.find_turn(turn_id)?.kind;
                Ok((snapshot.session_id.clone(), snapshot.sequence, kind))
            })
            .await?;
        let execution = TurnExecutionStarted {
            session_id,
            thread_id: thread_id.clone(),
            turn_id: turn_id.clone(),
            kind: match kind {
                TurnKind::Coding | TurnKind::Review | TurnKind::Advisor => TurnExecutionKind::Agent,
                TurnKind::Shell => TurnExecutionKind::Shell,
                TurnKind::Tool => TurnExecutionKind::Tool,
                TurnKind::ContextCompaction => TurnExecutionKind::ContextCompaction,
            },
        };
        let steps = match self
            .execution_observer
            .will_execute(&execution)
            .await
            .map_err(|error| ExecutionFailure::Failed {
                error,
                stable: StableTurnError::change_capture_failed(),
            }) {
            Ok(()) => {
                self.execute_steps(thread_id, turn_id, kind, cancellation)
                    .await
            }
            Err(error) => Err(error),
        };
        let (result, terminal_state) = match steps {
            Ok(completion @ TurnExecutionOutcome::WaitingForApproval)
            | Ok(completion @ TurnExecutionOutcome::WaitingForCapability) => (Ok(completion), None),
            Ok(completion) => {
                if matches!(
                    completion,
                    TurnExecutionOutcome::Completed(_)
                        | TurnExecutionOutcome::ShellCompleted { .. }
                        | TurnExecutionOutcome::ToolCompleted { .. }
                ) {
                    let _ = self
                        .hooks
                        .turn_completed(
                            &TurnCompletedHookRequest {
                                session_id: execution.session_id.clone(),
                                thread_id: thread_id.clone(),
                                turn_id: turn_id.clone(),
                            },
                            cancellation,
                        )
                        .await;
                }
                (Ok(completion), Some(TurnExecutionTerminalState::Completed))
            }
            Err(ExecutionFailure::Cancelled(error)) => {
                self.threads
                    .interrupt_execution(thread_id, turn_id, TurnInterruption::Cancelled)
                    .await?;
                (Err(error), Some(TurnExecutionTerminalState::Interrupted))
            }
            Err(ExecutionFailure::Interrupted { error, reason }) => {
                self.threads
                    .interrupt_execution(
                        thread_id,
                        turn_id,
                        TurnInterruption::PolicyCircuitBreaker(reason),
                    )
                    .await?;
                (Err(error), Some(TurnExecutionTerminalState::Interrupted))
            }
            Err(ExecutionFailure::Failed { error, stable }) => {
                // Response rejection commits its failure with the decision so replay cannot
                // resume a model result already rejected before a process exit.
                let snapshot = self.threads.read_thread(thread_id).await?;
                if !snapshot.turns.iter().any(|turn| {
                    &turn.turn_id == turn_id && turn.status == ash_protocol::TurnStatus::Failed
                }) {
                    self.threads.fail_turn(thread_id, turn_id, stable).await?;
                }
                self.notify_failed_turn(&execution, cancellation).await;
                (Err(error), Some(TurnExecutionTerminalState::Failed))
            }
        };
        self.publish_committed_after(thread_id, sequence_before_execution)
            .await;
        if let Some(terminal_state) = terminal_state {
            self.threads
                .finish_turn_execution(thread_id, turn_id, terminal_state);
            self.execution_observer
                .did_finish(&TurnExecutionFinished {
                    session_id: execution.session_id,
                    thread_id: execution.thread_id,
                    turn_id: execution.turn_id,
                    terminal_state,
                })
                .await;
        }
        if matches!(&result, Ok(TurnExecutionOutcome::Completed(_))) {
            let _ = self.start_extension_continuation(thread_id, turn_id).await;
        }
        result
    }

    async fn run_pending_tools(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        cancellation: &CancellationToken,
        publish_after: Option<(u64, EarlyReviews)>,
    ) -> Result<Option<TurnExecutionOutcome>, ExecutionFailure> {
        let scheduler = self.tool_scheduler();
        let progress = match publish_after {
            Some((sequence, early)) => {
                scheduler
                    .with_early_reviews(early)
                    .run_while_publishing(
                        thread_id,
                        turn_id,
                        cancellation,
                        self.publish_committed_after(thread_id, sequence),
                    )
                    .await
            }
            None => {
                scheduler
                    .run_pending(thread_id, turn_id, cancellation)
                    .await
            }
        }
        .map_err(ExecutionFailure::service)?;
        Ok(match progress {
            ToolSchedulingProgress::Complete => None,
            ToolSchedulingProgress::WaitingForApproval => {
                Some(TurnExecutionOutcome::WaitingForApproval)
            }
            ToolSchedulingProgress::WaitingForCapability => {
                Some(TurnExecutionOutcome::WaitingForCapability)
            }
        })
    }

    async fn execute_steps(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        kind: TurnKind,
        cancellation: &CancellationToken,
    ) -> Result<TurnExecutionOutcome, ExecutionFailure> {
        check_cancellation(cancellation)?;
        self.require_running_turn(thread_id, turn_id).await?;
        if kind == TurnKind::ContextCompaction {
            return self
                .execute_manual_context_compaction(thread_id, turn_id, cancellation)
                .await;
        }
        if kind == TurnKind::Advisor {
            return self
                .execute_consultation(thread_id, turn_id, cancellation)
                .await;
        }
        if let Some(waiting) = self
            .run_pending_tools(thread_id, turn_id, cancellation, None)
            .await?
        {
            return Ok(waiting);
        }
        if matches!(kind, TurnKind::Shell | TurnKind::Tool) {
            let sequence = self
                .threads
                .complete_turn_without_agent_message(thread_id, turn_id)
                .await
                .map_err(ExecutionFailure::persistence)?;
            return Ok(if kind == TurnKind::Tool {
                TurnExecutionOutcome::ToolCompleted { sequence }
            } else {
                TurnExecutionOutcome::ShellCompleted { sequence }
            });
        }
        let mut measurement_policy = ContextMeasurementPolicy::default();
        let path = self.milestones.as_ref().map(|turn| turn.path());
        let mut sampling = Work::Sampling;
        'model_steps: loop {
            check_cancellation(cancellation)?;
            let step = self
                .threads
                .read_model_step(thread_id, turn_id)
                .await
                .map_err(ExecutionFailure::model)?;
            let turn = &step.turn;
            let frozen_model = turn.model.clone();
            let model = frozen_model
                .as_ref()
                .map_or(ModelSelection::ConfiguredDefault, ModelSelection::Session);
            // Resolve once, before selecting tools. Defaults and unsupported presets can
            // change the effective effort without changing the user's saved preference.
            let reasoning = self
                .model
                .reasoning_config(model, turn.reasoning_effort)
                .await
                .map_err(ExecutionFailure::service)?;
            let persistent = step.primary
                && reasoning.as_ref().is_some_and(|config| {
                    config.effort == ash_protocol::ReasoningEffort::Persistent
                });
            let tool_catalog = self
                .context_tool_catalog(
                    &step.tool_results,
                    Some(turn),
                    persistent,
                    turn.tool_mode,
                    turn.instructions.as_ref(),
                )
                .map_err(ExecutionFailure::model)?
                .for_session(&step.session_id)
                .await
                .map_err(ExecutionFailure::model)?;
            let hosted_web_search = step.allows_web_search
                && matches!(self.web_search, core_api::ModelWebSearch::Hosted);
            let tool_catalog = if step.allows_web_search
                && matches!(self.web_search, core_api::ModelWebSearch::Backend(_))
            {
                tool_catalog
            } else {
                tool_catalog.without_web_search_function()
            };
            let tools = tool_catalog.shared_definitions();
            let configured_budget = self
                .model
                .context_budget(model)
                .await
                .map_err(ExecutionFailure::service)?;
            let budget = measurement_policy.adjusted_budget(configured_budget);
            let harness_context = self
                .harness_context
                .snapshot(&crate::HarnessContextRequest {
                    scope: crate::HarnessContextScope::Turn {
                        session_id: &step.session_id,
                        thread_id: thread_id,
                        turn_id: turn_id,
                    },
                    read_paths: &step.read_paths,
                })
                .await
                .map_err(ExecutionFailure::model)?;
            let mut evidence = Vec::new();
            if let Some(query) = &step.first_query {
                let request = crate::ContextSourceRequest {
                    session_id: &step.session_id,
                    thread_id,
                    turn_id,
                    query,
                };
                let contributed = self
                    .extensions
                    .collect_context(&request, cancellation)
                    .await;
                check_cancellation(cancellation)?;
                evidence.extend(contributed.map_err(|error| {
                    ExecutionFailure::model(CoreError::Context(error.to_string()))
                })?);
                // Recollect at each preparation attempt so compaction or token measurement cannot
                // retain evidence after its source was deleted or its read permission revoked.
                for source in self.context_sources.values() {
                    check_cancellation(cancellation)?;
                    evidence.extend(source.collect(&request, cancellation).await.map_err(
                        |error| match error {
                            CoreError::Cancelled(_) => ExecutionFailure::Cancelled(error),
                            error => ExecutionFailure::model(error),
                        },
                    )?);
                }
            }
            let extension_fragments = self
                .extensions
                .contribute_turn_input(
                    ash_extension_api::TurnInputContext::for_session(
                        &step.session_id,
                        thread_id,
                        turn_id,
                        &turn.activated_skills,
                    )
                    .with_cancellation(cancellation.clone()),
                )
                .await;
            check_cancellation(cancellation)?;
            let mut additional_instructions = extension_fragments
                .map_err(|error| ExecutionFailure::model(CoreError::Context(error.to_string())))?
                .into_iter()
                .map(resolve_extension_fragment)
                .collect::<Result<Vec<_>, _>>()
                .map_err(ExecutionFailure::model)?;
            let deep_search = turn
                .tool_profile
                .as_ref()
                .is_some_and(|profile| profile.deep_search());
            if deep_search {
                additional_instructions.push(InstructionFragment::new(
                    InstructionSource::new("core", "deep-search", "v1"),
                    InstructionPlacement::Product,
                    InstructionRetention::Required,
                    answer_review::DEEP_SEARCH,
                ));
            }
            let review = if step.tool_results.is_empty() {
                None
            } else {
                self.tools
                    .answer_review(&step.tool_results, &step.review_query)
            };
            if let Some(guidance) = review.as_ref().and_then(|review| review.guidance()) {
                additional_instructions.push(InstructionFragment::new(
                    InstructionSource::new("core", "tool-answer-guidance", "v1"),
                    InstructionPlacement::Product,
                    InstructionRetention::Required,
                    guidance,
                ));
            }
            if step.needs_continuation_instruction {
                additional_instructions.push(InstructionFragment::new(
                    InstructionSource::new("core", "turn-loop-continuation", "v1"),
                    InstructionPlacement::Product,
                    InstructionRetention::Required,
                    "Your last response declared progress or a partial answer but supplied no next action. Continue with the necessary tool calls, or provide your final answer for this turn. Do not repeat a progress-only response.",
                ));
            }
            for fact in self
                .policy
                .permission_context(&step.session_id, thread_id)
                .await
                .map_err(ExecutionFailure::model)?
            {
                additional_instructions.push(InstructionFragment::new(
                    InstructionSource::new("host", fact.source(), self.policy.revision()),
                    InstructionPlacement::Product,
                    InstructionRetention::Required,
                    format!("Current host permission facts: {}", fact.content()),
                ));
            }
            let harness_context = harness_context.as_ref().clone().with_time_context(
                self.threads
                    .sample_time_context()
                    .map_err(ExecutionFailure::model)?,
            );
            if persistent {
                additional_instructions.push(persistent_instruction(&tools));
                additional_instructions.extend(
                    self.persistent_budget_instruction(
                        thread_id,
                        turn,
                        harness_context.time_context(),
                        true,
                    )
                    .map_err(ExecutionFailure::model)?,
                );
            }
            let invocation = match self
                .threads
                .prepare_model_invocation(
                    thread_id,
                    PrepareModelInvocationRequest {
                        turn_id,
                        harness_context: &harness_context,
                        additional_instructions,
                        evidence,
                        tools: tools.clone(),
                        budget,
                    },
                )
                .await
                .map_err(ExecutionFailure::model)?
            {
                ModelInvocationPreparation::Ready(invocation) => invocation,
                ModelInvocationPreparation::NeedsCompaction { model, plan } => {
                    let request = ContextCompactionRequest::from_plan(&plan, &model);
                    let (result, source_thread_sequence) = self
                        .compact_context(thread_id, turn_id, &request, cancellation)
                        .await?;
                    check_cancellation(cancellation)?;
                    self.threads
                        .commit_context_checkpoint(
                            thread_id,
                            CommitContextCheckpointRequest {
                                referenced_items: request.referenced_items(),
                                source_thread_sequence,
                                covered: request.covered(),
                                summary: result.summary().into(),
                                schema_revision: result.schema_revision().into(),
                                prompt_revision: result.prompt_revision().into(),
                                context_policy_revision: result.context_policy_revision().into(),
                                generator_model: request.generator_model().cloned(),
                            },
                        )
                        .await
                        .map_err(ExecutionFailure::persistence)?;
                    measurement_policy.note_compaction();
                    continue;
                }
            };
            let mut request = ContextAssembler::assemble(invocation.context())
                .map_err(ExecutionFailure::model)?;
            request.prompt_cache_key = Some(invocation.session_id().as_str().to_owned());
            if hosted_web_search {
                request.hosted_web_search = true;
                request.tool_choice = ash_protocol::ToolChoice::Auto;
            }
            if let Some(profile) = &turn.tool_profile {
                request.parallel_tool_calls = profile.parallel_tool_calls;
            }
            let model = invocation.model().as_service_selection();
            request.reasoning = reasoning;
            let billing_scope = self
                .model
                .billing_scope(model)
                .await
                .map_err(ExecutionFailure::service)?;
            let limits = invocation.context().budget().resolved_budget();
            let estimated_input = invocation.context().budget().total_input();
            let input_estimate = frozen_model.as_ref().map(|_| ModelInputEstimate {
                estimated_input_tokens: u64::from(estimated_input.get()),
                estimator_revision: invocation.context().budget().estimator_revision().into(),
                calibration_revision: CONTEXT_CALIBRATION_REVISION.into(),
            });
            let measurement_capability = self
                .model
                .input_token_measurement_capability(model)
                .await
                .map_err(ExecutionFailure::service)?;
            if measurement_policy.should_measure(limits, estimated_input, measurement_capability) {
                let measure = || {
                    self.model
                        .measure_input_async(model, &request, cancellation)
                };
                let measured = match measure().await {
                    Err(CoreError::ModelInvalidResponse) => measure().await,
                    result => result,
                };
                match measured.map_err(ExecutionFailure::service)? {
                    ContextTokenMeasurementOutcome::Unavailable => {}
                    ContextTokenMeasurementOutcome::Measured(measurement) => {
                        let disposition = measurement_policy
                            .assess(limits, estimated_input, measurement)
                            .map_err(|error| {
                                ExecutionFailure::model(CoreError::Context(error.to_string()))
                            })?;
                        if disposition == ContextMeasurementDisposition::Replan {
                            continue;
                        }
                    }
                }
            }
            let request_skills = turn
                .activated_skills
                .iter()
                .filter(|skill| {
                    let identity = format!("{}:{}", skill.id.source, skill.id.name);
                    invocation.context().instructions().iter().any(|fragment| {
                        let source = fragment.source();
                        fragment.registered_contributor()
                            == Some(ash_extension_api::SKILL_TURN_INPUT_CONTRIBUTOR)
                            && source.kind() == "skill"
                            && source.identity() == identity
                            && source.revision() == skill.content_digest.as_str()
                            && fragment.layer() == InstructionPlacement::Skill
                            && !fragment.body().trim().is_empty()
                    })
                })
                .cloned()
                .collect();
            check_cancellation(cancellation)?;
            let source_sequence = invocation.context().source_thread_sequence();
            let loaded_at = self
                .threads
                .record_turn_skill_loads(thread_id, turn_id, request_skills)
                .await
                .map_err(ExecutionFailure::persistence)?;
            if loaded_at.is_some() {
                self.publish_committed_after(thread_id, source_sequence)
                    .await;
            }
            let stream_sequence = loaded_at.unwrap_or(source_sequence);
            let context = invocation.context();
            let tools = context
                .selected_items()
                .iter()
                .filter_map(|item| match item {
                    ash_protocol::ThreadItem::ToolResult {
                        turn_id: owner,
                        tool_call_id,
                        is_error: false,
                        ..
                    } if owner == turn_id => Some(tool_call_id),
                    _ => None,
                })
                .collect::<Vec<_>>();
            if !context.exposure().is_empty() || !tools.is_empty() {
                self.updates
                    .context_exposure(thread_id, turn_id, context.exposure(), &tools);
            }
            // A verification is a real model invocation, but has no transcript stream,
            // speculative tools, history, or input estimate from the agent's context.
            let sample_model = async |attempt_request: &ash_protocol::ModelRequest,
                                      downstream: Option<&mut InvocationStream>,
                                      work: Work| {
                check_cancellation(cancellation)?;
                let private = downstream.is_none();
                let started_at_unix_ms = current_unix_ms().map_err(ExecutionFailure::model)?;
                let mut attempt = crate::diagnostic_model::start_attempt(
                    self.threads.diagnostics.as_deref(),
                    core_api::InferenceContext {
                        session_id: invocation.session_id().clone(),
                        thread_id: thread_id.clone(),
                        turn_id: turn_id.clone(),
                        source_thread_sequence: invocation.context().source_thread_sequence(),
                        model: frozen_model.clone(),
                        purpose: if private {
                            core_api::InferencePurpose::Tool
                        } else {
                            core_api::InferencePurpose::Agent
                        },
                    },
                    attempt_request,
                );
                let sample = path.map(|path| path.measure(work));
                let mut timing = crate::diagnostic_model::InvocationTimer::start();
                let response = self
                    .model
                    .execute_async(
                        model,
                        attempt_request,
                        cancellation,
                        Some(&mut crate::diagnostic_model::DiagnosticStream {
                            timing: &mut timing,
                            attempt: &mut attempt,
                            downstream: downstream.map(|s| s as &mut dyn ModelStreamSink),
                        }),
                    )
                    .await;
                let timing = timing.finish(response.as_ref().ok());
                drop(sample);
                crate::diagnostic_model::finish_attempt(&mut attempt, &response);
                if let Ok(response) = &response {
                    let receipt = self
                        .threads
                        .record_model_invocation(
                            thread_id,
                            turn_id,
                            frozen_model.as_ref(),
                            response.billing.as_ref(),
                            billing_scope,
                            response.usage.clone(),
                            if private {
                                None
                            } else {
                                input_estimate.clone()
                            },
                            if private {
                                None
                            } else {
                                harness_context.time_context().cloned()
                            },
                            started_at_unix_ms,
                            current_unix_ms().map_err(ExecutionFailure::model)?,
                            Some(timing),
                        )
                        .await
                        .map_err(ExecutionFailure::persistence)?;
                    if let Some(attempt) = &mut attempt {
                        attempt.accounted(&receipt);
                    }
                    check_cancellation(cancellation)?;
                }
                Ok::<_, ExecutionFailure>(response)
            };
            let mut correction_request = None;
            let mut transient_attempt = 0;
            let mut invalid_response_attempt = false;
            let mut empty_attempt = false;
            let (response, mut stream) = loop {
                let attempt_request = correction_request.as_ref().unwrap_or(&request);
                let mut stream = InvocationStream::new(
                    self,
                    invocation.session_id().clone(),
                    invocation.thread_id().clone(),
                    invocation.turn_id().clone(),
                    stream_sequence,
                    cancellation.clone(),
                );
                stream.hold_messages = review.is_some();
                if turn.approval_mode == ash_protocol::ApprovalMode::Auto
                    && turn.tool_mode.exposes_direct_tools()
                {
                    stream.preview = Some((
                        self.tool_scheduler(),
                        attempt_request
                            .tools
                            .iter()
                            .map(|tool| tool.name.clone())
                            .collect(),
                    ));
                }
                let response = sample_model(attempt_request, Some(&mut stream), sampling).await?;
                sampling = Work::SamplingRetry;
                match response {
                    Ok(mut response) => {
                        stream.finish_text();
                        let tool_calls = response.tool_calls().count();
                        let text = final_text(&response, &stream);
                        if tool_calls == 0
                            && text.trim().is_empty()
                            && response_refusal_message(&response).is_none()
                        {
                            if !empty_attempt {
                                empty_attempt = true;
                                continue;
                            }
                            return Err(ExecutionFailure::model(CoreError::Execution(
                                "model returned no final text or Tool Call".into(),
                            )));
                        }
                        if let Some(review) = &review
                            && tool_calls == 0
                            && response_refusal_message(&response).is_none()
                            && decide_model_response(&response, turn.nonterminal_continuations)
                                .action
                                == ash_protocol::TurnLoopAction::Complete
                        {
                            let mut correction = review.correction(&text, &response);
                            if deep_search && correction.is_none() {
                                correction = review.prepare_audit(&text);
                            }
                            if deep_search
                                && correction.is_none()
                                && let Some(audit) = review.audit(&text)
                            {
                                let decision =
                                    answer_review::verify(
                                        &request,
                                        &audit,
                                        self.model.tool_image_support(),
                                        cancellation,
                                        |check| {
                                            let sample = &sample_model;
                                            async move {
                                                sample(&check, None, Work::SamplingRetry).await
                                            }
                                        },
                                    )
                                    .await?;
                                match decision {
                                    crate::AuditVerdict::Supported => {}
                                    crate::AuditVerdict::Correct(issue) => correction = Some(issue),
                                    crate::AuditVerdict::Inconclusive => {
                                        response.output =
                                            vec![ResponseItem::Text(audit.fallback.to_owned())];
                                    }
                                }
                            }
                            if let Some(correction) = correction {
                                // Rejected drafts must never enter the transcript.
                                if let Some(retry) = answer_review::corrected_request(
                                    &request,
                                    &correction,
                                    &self.answer_retries,
                                ) {
                                    correction_request = Some(retry);
                                    continue;
                                }
                                response.output =
                                    vec![ResponseItem::Text(correction.fallback.to_owned())];
                            }
                        }
                        break (response, stream);
                    }
                    Err(CoreError::ModelTransient { retry_at, .. }) if transient_attempt < 3 => {
                        wait_for_model_retry(cancellation, transient_attempt, retry_at).await?;
                        transient_attempt += 1;
                    }
                    Err(CoreError::ModelInvalidResponse) if !invalid_response_attempt => {
                        invalid_response_attempt = true;
                    }
                    Err(CoreError::ModelContextOverflow) => {
                        self.recover_context_overflow(thread_id, turn_id, cancellation)
                            .await?;
                        measurement_policy.note_compaction();
                        continue 'model_steps;
                    }
                    Err(error) => return Err(ExecutionFailure::service(error)),
                }
            };
            sampling = Work::Sampling;
            let source_thread_sequence = invocation.context().source_thread_sequence();
            measurement_policy.finish_invocation();
            let tool_calls = response.tool_calls().cloned().collect::<Vec<_>>();
            if tool_calls.len() != 1 {
                stream.early = EarlyReviews::default();
            }
            let mut decision = decide_model_response(&response, turn.nonterminal_continuations);
            let sent_request = correction_request.as_ref().unwrap_or(&request);
            let validation = validate_model_tool_calls(&tool_calls, &sent_request.tools);
            if validation.is_err() {
                decision.action = ash_protocol::TurnLoopAction::Fail;
                decision.reason = ash_protocol::TurnLoopReason::InvalidToolRequest;
            }
            let mut response_items = self.model_reasoning_items(turn_id, &response, &mut stream);
            response_items.extend(stream.message_items(&response));
            if decision.action == ash_protocol::TurnLoopAction::ExecuteTools {
                response_items.extend(self.bind_model_tool_calls(
                    turn_id,
                    &tool_calls,
                    &tool_catalog,
                    &stream,
                )?);
            }
            let action = decision.action.clone();
            let reason = decision.reason.clone();
            let final_text_match = stream.match_final_text(&response_items);
            let baseline =
                frozen_model
                    .as_ref()
                    .zip(response.usage.as_ref())
                    .and_then(|(model, usage)| {
                        crate::context::UsageBaseline::from_response(
                            model,
                            turn.reasoning_effort,
                            invocation.context(),
                            &response_items,
                            usage,
                        )
                    });
            let committed = self
                .threads
                .commit_model_response(
                    thread_id,
                    turn_id,
                    source_thread_sequence,
                    response_items,
                    decision,
                    baseline,
                )
                .await
                .map_err(ExecutionFailure::persistence)?;
            if !matches!(committed, CommitModelResponseResult::SupersededBySteer)
                && let Some(matched) = final_text_match
                && !cancellation.is_cancelled()
            {
                matched.record();
            }
            match committed {
                CommitModelResponseResult::SupersededBySteer => continue 'model_steps,
                CommitModelResponseResult::Completed(completion) => {
                    return Ok(TurnExecutionOutcome::Completed(completion));
                }
                CommitModelResponseResult::Committed => {}
            }
            match action {
                ash_protocol::TurnLoopAction::Continue => continue 'model_steps,
                ash_protocol::TurnLoopAction::ExecuteTools => {}
                ash_protocol::TurnLoopAction::Fail => {
                    validation.map_err(ExecutionFailure::model)?;
                    return Err(ExecutionFailure::model(CoreError::Execution(format!(
                        "model response cannot complete the Turn: {reason:?}"
                    ))));
                }
                ash_protocol::TurnLoopAction::Complete
                | ash_protocol::TurnLoopAction::Superseded => {
                    return Err(ExecutionFailure::model(CoreError::Execution(
                        "model response commit did not match its decision".into(),
                    )));
                }
            }
            // Only the committed attempt may hand off its advisory work. The
            // scheduler keeps execution and interaction behind publication.
            let publish_after = if turn.approval_mode == ash_protocol::ApprovalMode::Auto {
                Some((step.sequence, stream.early))
            } else {
                self.publish_committed_after(thread_id, step.sequence).await;
                None
            };
            if let Some(waiting) = self
                .run_pending_tools(thread_id, turn_id, cancellation, publish_after)
                .await?
            {
                return Ok(waiting);
            }
        }
    }

    async fn execute_consultation(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        cancellation: &CancellationToken,
    ) -> Result<TurnExecutionOutcome, ExecutionFailure> {
        let snapshot = self
            .threads
            .read_thread(thread_id)
            .await
            .map_err(ExecutionFailure::persistence)?;
        if !snapshot.items.iter().any(
            |item| matches!(item, ThreadItem::ToolCall { turn_id: owner, .. } if owner == turn_id),
        ) {
            let question = snapshot
                .items
                .iter()
                .find_map(|item| match item {
                    ThreadItem::UserMessage {
                        turn_id: owner,
                        text,
                        ..
                    } if owner == turn_id => Some(text.clone()),
                    _ => None,
                })
                .ok_or_else(|| {
                    ExecutionFailure::model(CoreError::InvalidInput(
                        "consultation question is missing".into(),
                    ))
                })?;
            let call = ToolCall {
                id: ash_protocol::ToolCallId::new(format!("advisor-{turn_id}")).map_err(
                    |error| ExecutionFailure::model(CoreError::InvalidInput(error.to_string())),
                )?,
                name: ash_protocol::ToolName::new("advisor").expect("valid advisor tool name"),
                arguments: serde_json::json!({ "question": question }),
            };
            let binding = self
                .bind_tool_call(&call, ash_protocol::ToolCallCaller::Direct)
                .map_err(ExecutionFailure::service)?;
            self.threads
                .record_tool_call(
                    thread_id,
                    turn_id,
                    crate::RecordToolCallRequest {
                        tool_call_id: Some(call.id),
                        name: call.name,
                        arguments_json: call.arguments.to_string(),
                        binding: Some(binding),
                    },
                )
                .await
                .map_err(ExecutionFailure::persistence)?;
            self.publish_committed_after(thread_id, snapshot.sequence)
                .await;
        }
        if let Some(waiting) = self
            .run_pending_tools(thread_id, turn_id, cancellation, None)
            .await?
        {
            return Ok(waiting);
        }
        check_cancellation(cancellation)?;
        let sequence = self
            .threads
            .complete_turn_without_agent_message(thread_id, turn_id)
            .await
            .map_err(ExecutionFailure::persistence)?;
        Ok(TurnExecutionOutcome::AdvisorCompleted { sequence })
    }

    async fn execute_manual_context_compaction(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        cancellation: &CancellationToken,
    ) -> Result<TurnExecutionOutcome, ExecutionFailure> {
        loop {
            check_cancellation(cancellation)?;
            let snapshot = self
                .threads
                .read_thread(thread_id)
                .await
                .map_err(ExecutionFailure::model)?;
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| &turn.turn_id == turn_id)
                .ok_or_else(|| ExecutionFailure::model(CoreError::NotFound(turn_id.to_string())))?;
            let frozen_model = turn.model.clone();
            let selection = match frozen_model.as_ref() {
                Some(model) => ModelSelection::Session(model),
                None => ModelSelection::ConfiguredDefault,
            };
            let configured_budget = self
                .model
                .context_budget(selection)
                .await
                .map_err(ExecutionFailure::service)?;
            let calibration = frozen_model
                .as_ref()
                .and_then(|model| snapshot.context_calibration(model, CONTEXT_ESTIMATOR_REVISION));
            let budget = calibrated_budget(configured_budget, calibration)
                .map_err(|error| ExecutionFailure::model(CoreError::Context(error.to_string())))?;
            let (model, retention_prompt, plan) = match self
                .threads
                .prepare_manual_context_compaction(thread_id, turn_id, budget)
                .await
                .map_err(ExecutionFailure::model)?
            {
                ManualContextCompactionPreparation::Complete => {
                    let sequence = self
                        .threads
                        .complete_turn_without_agent_message(thread_id, turn_id)
                        .await
                        .map_err(ExecutionFailure::persistence)?;
                    return Ok(TurnExecutionOutcome::ContextCompacted { sequence });
                }
                ManualContextCompactionPreparation::NeedsCompaction {
                    model,
                    retention_prompt,
                    plan,
                } => (model, retention_prompt, plan),
            };
            let request =
                ContextCompactionRequest::from_manual_plan(&plan, &model, retention_prompt);
            let (result, source_thread_sequence) = self
                .compact_context(thread_id, turn_id, &request, cancellation)
                .await?;
            check_cancellation(cancellation)?;
            self.threads
                .commit_context_checkpoint(
                    thread_id,
                    CommitContextCheckpointRequest {
                        referenced_items: request.referenced_items(),
                        source_thread_sequence,
                        covered: request.covered(),
                        summary: result.summary().into(),
                        schema_revision: result.schema_revision().into(),
                        prompt_revision: result.prompt_revision().into(),
                        context_policy_revision: result.context_policy_revision().into(),
                        generator_model: request.generator_model().cloned(),
                    },
                )
                .await
                .map_err(ExecutionFailure::persistence)?;
            let _ = self
                .compaction_hook(HookEvent::PostCompact, thread_id, turn_id, cancellation)
                .await;
        }
    }

    async fn recover_context_overflow(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        cancellation: &CancellationToken,
    ) -> Result<(), ExecutionFailure> {
        let (model, plan) = match self
            .threads
            .prepare_context_overflow_recovery(thread_id, turn_id)
            .await
            .map_err(ExecutionFailure::model)?
        {
            ContextOverflowRecoveryPreparation::AlreadyAttempted
            | ContextOverflowRecoveryPreparation::Unavailable => {
                return Err(ExecutionFailure::service(CoreError::ModelContextOverflow));
            }
            ContextOverflowRecoveryPreparation::NeedsCompaction { model, plan } => (model, plan),
        };
        let request = ContextCompactionRequest::from_plan(&plan, &model);
        let (result, source_thread_sequence) = self
            .compact_context(thread_id, turn_id, &request, cancellation)
            .await?;
        check_cancellation(cancellation)?;
        self.threads
            .commit_context_overflow_recovery(
                thread_id,
                turn_id,
                CommitContextCheckpointRequest {
                    referenced_items: request.referenced_items(),
                    source_thread_sequence,
                    covered: request.covered(),
                    summary: result.summary().into(),
                    schema_revision: result.schema_revision().into(),
                    prompt_revision: result.prompt_revision().into(),
                    context_policy_revision: result.context_policy_revision().into(),
                    generator_model: request.generator_model().cloned(),
                },
            )
            .await
            .map_err(ExecutionFailure::persistence)?;
        let _ = self
            .compaction_hook(HookEvent::PostCompact, thread_id, turn_id, cancellation)
            .await;
        Ok(())
    }

    async fn compaction_hook(
        &self,
        event: HookEvent,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        cancellation: &CancellationToken,
    ) -> Result<HookEventDecision, ExecutionFailure> {
        let session_id = self
            .threads
            .read_thread(thread_id)
            .await
            .map_err(ExecutionFailure::persistence)?
            .session_id;
        self.hooks
            .event(
                &HookEventRequest {
                    event,
                    scope: HookEventScope::Turn {
                        session_id,
                        thread_id: thread_id.clone(),
                        turn_id: turn_id.clone(),
                    },
                    subject: None,
                    tool_name: None,
                },
                cancellation,
            )
            .await
            .map_err(ExecutionFailure::service)
    }

    async fn compact_context(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request: &ContextCompactionRequest,
        cancellation: &CancellationToken,
    ) -> Result<(ContextCompactionResult, u64), ExecutionFailure> {
        let _compaction = self
            .milestones
            .as_ref()
            .map(|turn| turn.path().measure(Work::Compaction));
        let snapshot = self
            .threads
            .read_thread(thread_id)
            .await
            .map_err(ExecutionFailure::persistence)?;
        let request = request
            .clone()
            .with_trace_context(core_api::InferenceContext {
                session_id: snapshot.session_id,
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                source_thread_sequence: request.source_thread_sequence(),
                model: request.generator_model().cloned(),
                purpose: core_api::InferencePurpose::Compaction,
            });
        if let HookEventDecision::Deny { reason } = self
            .compaction_hook(HookEvent::PreCompact, thread_id, turn_id, cancellation)
            .await?
        {
            return Err(ExecutionFailure::service(CoreError::Policy(reason)));
        }
        let input_estimate = request
            .generator_model()
            .map(|_| {
                request
                    .estimated_input_tokens()
                    .map(|estimated_input| ModelInputEstimate {
                        estimated_input_tokens: u64::from(estimated_input.get()),
                        estimator_revision: CONTEXT_ESTIMATOR_REVISION.into(),
                        calibration_revision: CONTEXT_CALIBRATION_REVISION.into(),
                    })
            })
            .transpose()
            .map_err(ExecutionFailure::model)?;
        let model_selection = request
            .generator_model()
            .map_or(ModelSelection::ConfiguredDefault, ModelSelection::Session);
        let billing_scope = self
            .model
            .billing_scope(model_selection)
            .await
            .map_err(ExecutionFailure::service)?;
        let started_at_unix_ms = current_unix_ms().map_err(ExecutionFailure::model)?;
        let mut recorder = CompactionUsage {
            threads: &self.threads,
            thread_id,
            turn_id,
            model: request.generator_model(),
            billing_scope,
            input_estimate,
            started_at_unix_ms,
            sequence: request.source_thread_sequence(),
            failure: None,
        };
        let mut result = self
            .compaction
            .compact(&request, cancellation, &mut recorder)
            .await;
        if matches!(result, Err(CoreError::ModelInvalidResponse)) {
            result = self
                .compaction
                .compact(&request, cancellation, &mut recorder)
                .await;
        }
        if let Some(error) = recorder.failure {
            return Err(ExecutionFailure::persistence(error));
        }
        Ok((
            result.map_err(ExecutionFailure::service)?,
            recorder.sequence,
        ))
    }

    async fn require_running_turn(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
    ) -> Result<(), ExecutionFailure> {
        let status = self
            .threads
            .with_thread_snapshot(thread_id, |snapshot| {
                snapshot
                    .turns
                    .iter()
                    .rev()
                    .find(|turn| &turn.turn_id == turn_id)
                    .map(|turn| turn.status)
                    .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))
            })
            .await
            .map_err(ExecutionFailure::model)?;
        if status == TurnStatus::Running {
            Ok(())
        } else {
            Err(ExecutionFailure::model(CoreError::Execution(format!(
                "cannot execute a {status:?} Turn"
            ))))
        }
    }

    fn model_reasoning_items(
        &self,
        turn_id: &TurnId,
        response: &ModelResponse,
        stream: &mut InvocationStream,
    ) -> Vec<ash_protocol::ThreadItem> {
        let state = response
            .output
            .iter()
            .filter_map(|item| match item {
                ResponseItem::ReasoningState(state) => Some(state.clone()),
                _ => None,
            })
            .collect::<Vec<_>>();
        let (item_id, text) = stream.take_reasoning().unwrap_or_else(|| {
            (
                self.threads.next_stream_item_id(),
                response
                    .output
                    .iter()
                    .filter_map(|item| match item {
                        ResponseItem::Reasoning(text) => Some(text.as_str()),
                        _ => None,
                    })
                    .collect(),
            )
        });
        if text.trim().is_empty() && state.is_empty() {
            Vec::new()
        } else {
            vec![ash_protocol::ThreadItem::Reasoning {
                item_id,
                turn_id: turn_id.clone(),
                text,
                state,
            }]
        }
    }

    async fn publish_committed_after(&self, thread_id: &ThreadId, sequence: u64) {
        if let Ok(updates) = self.threads.thread_updates_after(thread_id, sequence).await {
            for update in updates {
                self.updates.publish_committed(update).await;
            }
        }
    }

    async fn start_extension_continuation(
        &self,
        thread_id: &ThreadId,
        completed: &TurnId,
    ) -> Result<bool, CoreError> {
        let Some(turn) = self
            .extensions
            .next_turn(thread_id, completed)
            .await
            .map_err(|error| CoreError::Execution(error.to_string()))?
        else {
            return Ok(false);
        };
        self.start(&turn.thread_id, &turn.turn_id).await?;
        Ok(true)
    }

    fn bind_model_tool_calls(
        &self,
        turn_id: &TurnId,
        calls: &[ToolCall],
        catalog: &crate::ModelToolCatalogSnapshot,
        stream: &InvocationStream,
    ) -> Result<Vec<ash_protocol::ThreadItem>, ExecutionFailure> {
        calls
            .iter()
            .map(|call| {
                let caller = ash_protocol::ToolCallCaller::Direct;
                let binding = match self
                    .code_mode
                    .bind_control_call(call, caller.clone())
                    .map_err(ExecutionFailure::service)?
                {
                    Some(binding) => Ok(Some(binding)),
                    None => match catalog.bind_call(call, caller.clone()) {
                        Some(binding) => binding,
                        None => self.tools.bind_call(call, caller),
                    },
                }
                .map_err(ExecutionFailure::service)?
                .ok_or_else(|| {
                    ExecutionFailure::service(CoreError::Execution(format!(
                        "tool service did not freeze a durable binding for {}",
                        call.name
                    )))
                })?;
                Ok(ash_protocol::ThreadItem::ToolCall {
                    item_id: stream
                        .tool_items
                        .get(call.id.as_str())
                        .cloned()
                        .unwrap_or_else(|| self.threads.next_stream_item_id()),
                    turn_id: turn_id.clone(),
                    tool_call_id: call.id.clone(),
                    name: call.name.clone(),
                    arguments_json: serde_json::to_string(&call.arguments).map_err(|error| {
                        ExecutionFailure::model(CoreError::Context(error.to_string()))
                    })?,
                    binding: Some(binding),
                })
            })
            .collect()
    }

    fn tool_scheduler(&self) -> ToolScheduler {
        ToolScheduler::new(
            self.tool_executor.clone(),
            self.threads.clone(),
            self.tools.clone(),
            self.policy.clone(),
        )
        .with_thread_updates(self.updates.clone())
        .with_review_environment(self.review_environment.clone())
        .with_harness_context(self.harness_context.clone())
        .with_hooks(self.hooks.clone())
        .with_code_mode(self.code_mode.clone())
        .with_execution_observer(self.execution_observer.clone())
        .with_tool_gate(self.tool_gate.clone())
        .with_milestones(self.milestones.clone())
    }
}

#[async_trait::async_trait]
impl TurnExecutionBackend for TurnExecutor {
    async fn start(&self, thread_id: &ThreadId, turn_id: &TurnId) -> Result<(), CoreError> {
        TurnExecutor::start(self, thread_id, turn_id).await
    }

    async fn resume(&self, thread_id: &ThreadId, turn_id: &TurnId) -> Result<(), CoreError> {
        TurnExecutor::resume(self, thread_id, turn_id).await
    }

    fn steer(
        &self,
        _: &ThreadId,
        _: &TurnId,
        _: &ash_protocol::CommandId,
        _: &[ash_protocol::UserInput],
    ) -> Result<(), CoreError> {
        // The durable input is already visible to the next local model/tool safe point.
        Ok(())
    }
}

impl TurnExecutor {
    /// Assemble one current deadline in each fresh request. No reminders accumulate in history.
    pub(super) fn persistent_budget_instruction(
        &self,
        thread_id: &ash_protocol::ThreadId,
        turn: &crate::TurnSnapshot,
        time: Option<&ash_protocol::TimeContext>,
        advance: bool,
    ) -> Result<Option<InstructionFragment>, CoreError> {
        let budget = turn
            .instructions
            .as_ref()
            .and_then(|instructions| instructions.model_guidance())
            .and_then(|selection| selection.messages())
            .and_then(|messages| messages.persistent_turn_budget.as_ref());
        let (Some(budget), Some(start)) = (budget, turn.started_at_unix_ms) else {
            return Ok(None);
        };
        let now = match time {
            Some(time) => time.sampled_at_unix_ms.get(),
            None => current_unix_ms()?,
        };
        let anchor = self.threads.persistent_budget_start(
            thread_id,
            &turn.turn_id,
            start,
            now,
            budget.refresh_interval_seconds,
            advance,
        );
        let deadline = anchor
            .checked_add(u64::from(budget.budget_seconds) * 1000)
            .ok_or_else(|| CoreError::Context("Persistent deadline overflow".into()))?;
        let utc = ash_agent_environment::TimeSnapshot::format_utc(deadline)
            .map_err(|error| CoreError::Context(error.to_string()))?;
        let text = format!(
            "{}\n\n{}",
            budget.instructions.body,
            budget
                .deadline_template
                .body
                .replace("{{ deadline }}", &utc)
        );
        Ok(Some(InstructionFragment::new(
            InstructionSource::new(
                "models-manager",
                "persistent-turn-budget",
                ash_protocol::ContentDigest::sha256(text.as_bytes()).to_string(),
            ),
            InstructionPlacement::Product,
            InstructionRetention::Required,
            text,
        )))
    }
}

pub(super) fn persistent_instruction(
    tools: &[ash_protocol::ToolDefinition],
) -> InstructionFragment {
    let mut text = String::from(
        "Persistent mode is active. Keep working on the authorized task through verification. Follow up on outstanding results that directly affect the task. Respect the user's timing and stop conditions. Do not invent new work or expand permissions. Finish with a final answer when the goal is met, cancelled, or progress requires the user's decision. A final answer ends this turn.",
    );
    let available = |name: &str| tools.iter().any(|tool| tool.name.as_str() == name);
    if available("send_message_to_user_async") {
        text.push_str(" Use send_message_to_user_async for an important finding or an answer the user needs while work continues. Do not repeat an update without a meaningful change.");
    }
    if available("curr_time") {
        text.push_str(" Use curr_time to check UTC when an absolute deadline matters. Never use clock reads for polling.");
    }
    if available("sleep") {
        text.push_str(" When waiting for an external change, prefer a completion signal. Otherwise use sleep between checks, choosing a useful interval and backing off if progress is slow. After waking, handle new input first, then recheck the actual condition. Avoid duplicate updates. Share a usable result in the conversation before waiting if only monitoring remains.");
        if available("update_up_next") {
            text.push_str(" Before each sleep, call update_up_next with the next check. Include result_ready and history_summary once when only monitoring remains. Correct rejected arguments before sleeping.");
        }
    }
    InstructionFragment::new(
        InstructionSource::new("core", "persistent-mode", "v2"),
        InstructionPlacement::Product,
        InstructionRetention::Required,
        text,
    )
}

fn decide_model_response(
    response: &ModelResponse,
    continuations: u32,
) -> ash_protocol::TurnLoopDecision {
    use ash_protocol::MessagePhase;
    use ash_protocol::StopReason;
    use ash_protocol::TurnLoopAction;
    use ash_protocol::TurnLoopReason;
    let tool_call_count = response.tool_calls().count() as u32;
    let message_phases = response
        .output
        .iter()
        .filter_map(|item| match item {
            ResponseItem::Message(message) if !message.text.trim().is_empty() => {
                Some(message.phase.clone())
            }
            ResponseItem::Text(text) | ResponseItem::Refusal(text) if !text.trim().is_empty() => {
                Some(None)
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    let phase = message_phases.last().and_then(Option::as_ref);
    let (action, reason) = match &response.stop_reason {
        StopReason::MaxOutputTokens => (TurnLoopAction::Fail, TurnLoopReason::TruncatedOutput),
        StopReason::Other(_) => (TurnLoopAction::Fail, TurnLoopReason::UnknownStopReason),
        StopReason::ToolUse if tool_call_count == 0 => {
            (TurnLoopAction::Fail, TurnLoopReason::InvalidToolRequest)
        }
        StopReason::Refusal if tool_call_count > 0 => {
            (TurnLoopAction::Fail, TurnLoopReason::InvalidToolRequest)
        }
        StopReason::Refusal => (TurnLoopAction::Complete, TurnLoopReason::Refusal),
        StopReason::Completed | StopReason::ToolUse if tool_call_count > 0 => {
            (TurnLoopAction::ExecuteTools, TurnLoopReason::ToolRequests)
        }
        StopReason::Completed | StopReason::ToolUse => match phase {
            Some(MessagePhase::Commentary | MessagePhase::PartialAnswer) if continuations == 0 => {
                (TurnLoopAction::Continue, TurnLoopReason::NonterminalMessage)
            }
            Some(MessagePhase::Commentary | MessagePhase::PartialAnswer) => {
                (TurnLoopAction::Fail, TurnLoopReason::ContinuationLimit)
            }
            Some(MessagePhase::FinalAnswer) => {
                (TurnLoopAction::Complete, TurnLoopReason::FinalAnswer)
            }
            Some(MessagePhase::Other(_)) | None => (
                TurnLoopAction::Complete,
                TurnLoopReason::CompatibleCompletion,
            ),
        },
    };
    ash_protocol::TurnLoopDecision {
        action,
        reason,
        stop_reason: response.stop_reason.clone(),
        message_phases,
        tool_call_count,
    }
}

fn validate_model_tool_calls(
    calls: &[ToolCall],
    definitions: &[ash_protocol::ToolDefinition],
) -> Result<(), CoreError> {
    let allowed = definitions
        .iter()
        .map(|definition| &definition.name)
        .collect::<BTreeSet<_>>();
    if let Some(call) = calls.iter().find(|call| !allowed.contains(&call.name)) {
        return Err(CoreError::Policy(format!(
            "model requested a Tool outside the current invocation capability scope: {}",
            call.name
        )));
    }
    Ok(())
}

struct InvocationStream {
    hold_messages: bool,
    preview: Option<(ToolScheduler, BTreeSet<ash_protocol::ToolName>)>,
    early: EarlyReviews,
    completed_messages: Vec<ThreadItem>,
    milestones: Option<Arc<TurnMilestones>>,
    tool_items: BTreeMap<String, ItemId>,
    threads: Arc<ThreadController>,
    updates: Arc<dyn ThreadUpdateSink>,
    session_id: ash_protocol::SessionId,
    thread_id: ThreadId,
    turn_id: TurnId,
    durable_sequence: u64,
    stream_instance_id: StreamInstanceId,
    next_stream_sequence: u64,
    cancellation: CancellationToken,
    text_item_id: Option<ItemId>,
    reasoning_item_id: Option<ItemId>,
    assistant_text: AssistantTextStreamParser,
    text: String,
    reasoning: String,
    messages: BTreeMap<String, StreamedMessage>,
}

struct StreamedMessage {
    item_id: ItemId,
    parser: AssistantTextStreamParser,
}

impl InvocationStream {
    fn new(
        executor: &TurnExecutor,
        session_id: ash_protocol::SessionId,
        thread_id: ThreadId,
        turn_id: TurnId,
        durable_sequence: u64,
        cancellation: CancellationToken,
    ) -> Self {
        let stream_instance_id = executor.threads.next_stream_instance_id();
        Self {
            hold_messages: false,
            preview: None,
            early: EarlyReviews::default(),
            completed_messages: Vec::new(),
            milestones: executor.milestones.clone(),
            threads: executor.threads.clone(),
            updates: executor.updates.clone(),
            session_id,
            thread_id,
            turn_id,
            durable_sequence,
            stream_instance_id,
            next_stream_sequence: 0,
            cancellation,
            text_item_id: None,
            reasoning_item_id: None,
            assistant_text: AssistantTextStreamParser::new(AssistantTextMode::Message),
            text: String::new(),
            reasoning: String::new(),
            messages: BTreeMap::new(),
            tool_items: BTreeMap::new(),
        }
    }

    fn text_item_id(&self) -> Option<ItemId> {
        self.text_item_id.clone()
    }

    fn start_message(&mut self, id: &str, phase: Option<ash_protocol::MessagePhase>) -> ItemId {
        if let Some(message) = self.messages.get(id) {
            return message.item_id.clone();
        }
        let legacy_item = if self.messages.is_empty() {
            self.text_item_id()
        } else {
            None
        };
        let item_id = legacy_item
            .clone()
            .unwrap_or_else(|| self.threads.next_stream_item_id());
        // Older endpoints stream unscoped text before returning a message snapshot.
        // Reuse that entry without replacing its already displayed text with an empty start.
        if legacy_item.is_none() {
            self.publish(ThreadUpdate::ItemStarted {
                turn_id: self.turn_id.clone(),
                item: ThreadItem::AgentMessage {
                    item_id: item_id.clone(),
                    turn_id: self.turn_id.clone(),
                    text: String::new(),
                    phase,
                    citations: None,
                },
            });
        }
        self.messages.insert(
            id.into(),
            StreamedMessage {
                item_id: item_id.clone(),
                parser: AssistantTextStreamParser::new(AssistantTextMode::Message),
            },
        );
        item_id
    }

    fn message_items(&mut self, response: &ModelResponse) -> Vec<ThreadItem> {
        let mut items = Vec::new();
        for output in &response.output {
            if let ResponseItem::Message(message) = output
                && !message.text.trim().is_empty()
            {
                let item_id = self.start_message(&message.id, message.phase.clone());
                items.push(ThreadItem::AgentMessage {
                    item_id,
                    turn_id: self.turn_id.clone(),
                    text: strip_citations(&message.text).0,
                    phase: message.phase.clone(),
                    citations: message.citations.clone(),
                });
            }
        }
        if let Some(text) = response_refusal_message(response) {
            let item_id = if items.is_empty() {
                self.text_item_id()
            } else {
                None
            }
            .unwrap_or_else(|| self.threads.next_stream_item_id());
            items.push(ThreadItem::AgentMessage {
                item_id,
                turn_id: self.turn_id.clone(),
                text,
                phase: None,
                citations: None,
            });
        } else if items.is_empty() {
            let text = final_text(response, self);
            if !text.trim().is_empty() {
                items.push(ThreadItem::AgentMessage {
                    item_id: self
                        .text_item_id()
                        .unwrap_or_else(|| self.threads.next_stream_item_id()),
                    turn_id: self.turn_id.clone(),
                    text,
                    phase: None,
                    citations: None,
                });
            }
        }
        items
    }

    fn take_reasoning(&mut self) -> Option<(ItemId, String)> {
        self.reasoning_item_id
            .take()
            .map(|item_id| (item_id, std::mem::take(&mut self.reasoning)))
    }

    fn match_final_text(&self, items: &[ThreadItem]) -> Option<MatchedMilestone<'_>> {
        let milestones = self.milestones.as_ref()?;
        items.iter().find_map(|item| {
            let ThreadItem::AgentMessage { item_id, text, .. } = item else {
                return None;
            };
            milestones.match_assistant_text(AssistantTextCandidate {
                item_id,
                text,
                stream_id: None,
            })
        })
    }

    fn publish(&mut self, update: ThreadUpdate) {
        // Committed messages are published by the normal Turn update path. Hold both
        // legacy text and structured message streams until their final snapshot passes.
        if self.hold_messages
            && matches!(
                &update,
                ThreadUpdate::ItemStarted {
                    item: ThreadItem::AgentMessage { .. },
                    ..
                } | ThreadUpdate::ItemDelta {
                    delta: ash_protocol::ItemDelta::AgentMessage { .. }
                        | ash_protocol::ItemDelta::AgentMessagePhase { .. },
                    ..
                }
            )
        {
            return;
        }
        let matched = self.milestones.as_ref().and_then(|milestones| {
            let ThreadUpdate::ItemDelta {
                item_id,
                delta: ash_protocol::ItemDelta::AgentMessage { text },
                ..
            } = &update
            else {
                return None;
            };
            milestones.match_assistant_text(AssistantTextCandidate {
                item_id,
                text,
                stream_id: Some(&self.stream_instance_id),
            })
        });
        self.next_stream_sequence = self.next_stream_sequence.saturating_add(1);
        self.updates.publish(ThreadUpdateEnvelope {
            session_id: self.session_id.clone(),
            thread_id: self.thread_id.clone(),
            durable_sequence: self.durable_sequence,
            recorded_at_unix_ms: None,
            stream_cursor: Some(StreamCursor {
                stream_instance_id: self.stream_instance_id.clone(),
                sequence: self.next_stream_sequence,
            }),
            update,
        });
        if let Some(matched) = matched
            && !self.cancellation.is_cancelled()
        {
            matched.record();
        }
    }

    fn start_text_item(&mut self) -> ItemId {
        if let Some(item_id) = &self.text_item_id {
            return item_id.clone();
        }
        let item_id = self.threads.next_stream_item_id();
        self.publish(ThreadUpdate::ItemStarted {
            turn_id: self.turn_id.clone(),
            item: ThreadItem::AgentMessage {
                phase: None,
                citations: None,
                item_id: item_id.clone(),
                turn_id: self.turn_id.clone(),
                text: String::new(),
            },
        });
        self.text_item_id = Some(item_id.clone());
        item_id
    }

    fn start_reasoning_item(&mut self) -> ItemId {
        if let Some(item_id) = &self.reasoning_item_id {
            return item_id.clone();
        }
        let item_id = self.threads.next_stream_item_id();
        self.publish(ThreadUpdate::ItemStarted {
            turn_id: self.turn_id.clone(),
            item: ThreadItem::Reasoning {
                state: Vec::new(),
                item_id: item_id.clone(),
                turn_id: self.turn_id.clone(),
                text: String::new(),
            },
        });
        self.reasoning_item_id = Some(item_id.clone());
        item_id
    }

    fn publish_text_delta(&mut self, text: String) {
        if text.is_empty() {
            return;
        }
        let item_id = self.start_text_item();
        self.text.push_str(&text);
        self.publish(ThreadUpdate::ItemDelta {
            turn_id: self.turn_id.clone(),
            item_id,
            delta: ash_protocol::ItemDelta::AgentMessage { text },
        });
    }

    fn finish_text(&mut self) {
        let parsed = self.assistant_text.finish();
        self.publish_text_delta(parsed.visible_text);
    }
}

impl ModelStreamSink for InvocationStream {
    fn emit(&mut self, event: ModelStreamEvent) -> Result<(), CoreError> {
        self.cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        match event {
            ModelStreamEvent::ToolCallCompleted(call) => {
                // Sibling calls are themselves review evidence. Speculate at most
                // once per response and never reuse a partial batch's context.
                if let Some((scheduler, allowed)) = self.preview.take()
                    && allowed.contains(&call.name)
                    && call.arguments.is_object()
                    && self.messages.len() == self.completed_messages.len()
                    && self.tool_items.keys().all(|id| id == call.id.as_str())
                {
                    let item_id = self
                        .tool_items
                        .entry(call.id.to_string())
                        .or_insert_with(|| self.threads.next_stream_item_id())
                        .clone();
                    self.early = scheduler.prefetch(
                        ash_action_policy::ToolCallScope {
                            thread_id: self.thread_id.clone(),
                            turn_id: self.turn_id.clone(),
                            call_id: call.id.clone(),
                        },
                        call,
                        item_id,
                        self.durable_sequence,
                        std::mem::take(&mut self.completed_messages),
                        &self.cancellation,
                    );
                }
            }
            ModelStreamEvent::ToolCallDelta {
                id,
                name,
                arguments,
            } => {
                let tool_call_id = ash_protocol::ToolCallId::new(id.clone())
                    .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
                let name = ash_protocol::ToolName::new(name)
                    .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
                let item_id = match self.tool_items.get(&id) {
                    Some(item) => item.clone(),
                    None => {
                        let item = self.threads.next_stream_item_id();
                        self.tool_items.insert(id, item.clone());
                        self.publish(ThreadUpdate::ItemStarted {
                            turn_id: self.turn_id.clone(),
                            item: ThreadItem::ToolCall {
                                item_id: item.clone(),
                                turn_id: self.turn_id.clone(),
                                tool_call_id: tool_call_id.clone(),
                                name: name.clone(),
                                arguments_json: String::new(),
                                binding: None,
                            },
                        });
                        item
                    }
                };
                self.publish(ThreadUpdate::ItemDelta {
                    turn_id: self.turn_id.clone(),
                    item_id,
                    delta: ash_protocol::ItemDelta::ToolCallArguments {
                        tool_call_id,
                        name,
                        arguments,
                    },
                });
            }
            ModelStreamEvent::MessageStarted { id, phase } => {
                let item_id = self.start_message(&id, phase.clone());
                self.publish(ThreadUpdate::ItemDelta {
                    turn_id: self.turn_id.clone(),
                    item_id,
                    delta: ash_protocol::ItemDelta::AgentMessagePhase { phase },
                });
            }
            ModelStreamEvent::MessageDelta { id, text } => {
                let item_id = self.start_message(&id, None);
                let parsed = self.messages.get_mut(&id).unwrap().parser.push_str(&text);
                if !parsed.visible_text.is_empty() {
                    self.publish(ThreadUpdate::ItemDelta {
                        turn_id: self.turn_id.clone(),
                        item_id,
                        delta: ash_protocol::ItemDelta::AgentMessage {
                            text: parsed.visible_text,
                        },
                    });
                }
            }
            ModelStreamEvent::MessageCompleted(message) => {
                let item_id = self.start_message(&message.id, message.phase.clone());
                if self.preview.is_some() && !message.text.trim().is_empty() {
                    self.completed_messages.push(ThreadItem::AgentMessage {
                        item_id: item_id.clone(),
                        turn_id: self.turn_id.clone(),
                        text: strip_citations(&message.text).0,
                        phase: message.phase.clone(),
                        citations: message.citations.clone(),
                    });
                }
                let state = self.messages.get_mut(&message.id).unwrap();
                let parsed = state.parser.finish();
                if !parsed.visible_text.is_empty() {
                    self.publish(ThreadUpdate::ItemDelta {
                        turn_id: self.turn_id.clone(),
                        item_id: item_id.clone(),
                        delta: ash_protocol::ItemDelta::AgentMessage {
                            text: parsed.visible_text,
                        },
                    });
                }
                self.publish(ThreadUpdate::ItemDelta {
                    turn_id: self.turn_id.clone(),
                    item_id,
                    delta: ash_protocol::ItemDelta::AgentMessagePhase {
                        phase: message.phase,
                    },
                });
            }
            ModelStreamEvent::TextDelta(text) if !text.is_empty() => {
                let parsed = self.assistant_text.push_str(&text);
                self.publish_text_delta(parsed.visible_text);
            }
            ModelStreamEvent::ReasoningDelta(text) if !text.is_empty() => {
                let item_id = self.start_reasoning_item();
                self.reasoning.push_str(&text);
                self.publish(ThreadUpdate::ItemDelta {
                    turn_id: self.turn_id.clone(),
                    item_id,
                    delta: ash_protocol::ItemDelta::Reasoning { text },
                });
            }
            ModelStreamEvent::TextDelta(_) | ModelStreamEvent::ReasoningDelta(_) => {}
        }
        Ok(())
    }
}

fn final_text(response: &ModelResponse, stream: &InvocationStream) -> String {
    let text = response.text();
    if text.is_empty() {
        stream.text.clone()
    } else {
        strip_citations(&text).0
    }
}

enum ExecutionFailure {
    Cancelled(CoreError),
    Interrupted {
        error: CoreError,
        reason: String,
    },
    Failed {
        error: CoreError,
        stable: StableTurnError,
    },
}

impl ExecutionFailure {
    fn model(error: CoreError) -> Self {
        Self::Failed {
            error,
            stable: StableTurnError::model_invocation_failed(),
        }
    }

    fn service(error: CoreError) -> Self {
        match error {
            CoreError::ModelFailure(ref stable)
            | CoreError::ModelTransient {
                failure: ref stable,
                ..
            } => Self::Failed {
                stable: stable.clone(),
                error,
            },
            CoreError::Cancelled(_) => Self::Cancelled(error),
            CoreError::PolicyCircuitBreaker(ref reason) => Self::Interrupted {
                reason: reason.clone(),
                error,
            },
            error @ CoreError::ModelContextOverflow => Self::Failed {
                error,
                stable: StableTurnError::context_overflow(),
            },
            error @ CoreError::ModelAuthFailed => Self::Failed {
                error,
                stable: StableTurnError::provider_auth(),
            },
            error @ CoreError::ModelInvalidRequest => Self::Failed {
                error,
                stable: StableTurnError::invalid_request(),
            },
            error @ CoreError::ModelInvalidResponse => Self::Failed {
                error,
                stable: StableTurnError::invalid_response(),
            },
            error @ CoreError::ModelUsageLimited => Self::Failed {
                error,
                stable: StableTurnError::usage_limited(),
            },
            error @ CoreError::ToolRepetition(_) => Self::Failed {
                error,
                stable: StableTurnError::tool_repetition(),
            },
            _ => Self::model(error),
        }
    }

    fn persistence(error: CoreError) -> Self {
        if matches!(error, CoreError::Cancelled(_)) {
            return Self::Cancelled(error);
        }
        Self::Failed {
            error,
            stable: StableTurnError::completion_persistence_failed(),
        }
    }
}

struct CompactionUsage<'a> {
    threads: &'a ThreadController,
    thread_id: &'a ThreadId,
    turn_id: &'a TurnId,
    model: Option<&'a ash_protocol::ModelRef>,
    billing_scope: ash_protocol::ModelBillingScope,
    input_estimate: Option<ModelInputEstimate>,
    started_at_unix_ms: u64,
    sequence: u64,
    failure: Option<CoreError>,
}

#[async_trait::async_trait]
impl crate::CompactionUsageRecorder for CompactionUsage<'_> {
    async fn record(
        &mut self,
        usage: Option<ash_protocol::ModelUsage>,
        timing: Option<ash_protocol::ModelInvocationTiming>,
    ) -> Result<core_api::ModelInvocationReceipt, CoreError> {
        let result = self
            .threads
            .record_model_invocation(
                self.thread_id,
                self.turn_id,
                self.model,
                None,
                self.billing_scope,
                usage,
                self.input_estimate.clone(),
                None,
                self.started_at_unix_ms,
                current_unix_ms()?,
                timing,
            )
            .await;
        match &result {
            Ok(receipt) => self.sequence = receipt.sequence,
            Err(error) => self.failure = Some(error.clone()),
        }
        result
    }
}

fn check_cancellation(cancellation: &CancellationToken) -> Result<(), ExecutionFailure> {
    cancellation
        .check()
        .map_err(|signal| ExecutionFailure::Cancelled(cancelled_error(&signal)))
}

fn cancelled_error(signal: &Cancellation<CancellationReason>) -> CoreError {
    CoreError::Cancelled(signal.reason().to_string())
}

fn response_refusal_message(response: &ash_protocol::ModelResponse) -> Option<String> {
    response.output.iter().find_map(|item| match item {
        ResponseItem::Refusal(message) => Some(message.clone()),
        _ => None,
    })
}

fn current_unix_ms() -> Result<u64, CoreError> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| {
            CoreError::Execution(format!("system clock precedes Unix epoch: {error}"))
        })?;
    u64::try_from(elapsed.as_millis())
        .map_err(|_| CoreError::Execution("current Unix timestamp overflowed u64".into()))
}

async fn wait_for_model_retry(
    cancellation: &CancellationToken,
    attempt: u32,
    retry_at: Option<Instant>,
) -> Result<(), ExecutionFailure> {
    let delay = match retry_at {
        Some(deadline) => deadline
            .saturating_duration_since(Instant::now())
            .min(Duration::from_secs(60)),
        None => {
            let base = 1_000_u64.saturating_mul(2_u64.saturating_pow(attempt));
            let jitter = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.subsec_nanos() as u64 % 51)
                .unwrap_or(25);
            Duration::from_millis((base.saturating_mul(75 + jitter) / 100).min(30_000))
        }
    };
    ash_async_utils::wait_until(
        std::future::pending::<()>(),
        Instant::now() + delay,
        cancellation,
    )
    .await
    .map_err(|signal| ExecutionFailure::Cancelled(cancelled_error(&signal)))?;
    Ok(())
}

#[cfg(test)]
#[path = "executor_tests.rs"]
mod tests;

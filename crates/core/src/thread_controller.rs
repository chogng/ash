use crate::ContextBudget;
use crate::CoreError;
use crate::CreateBranchRequest;
use crate::ForkThreadRequest;
use crate::HarnessContext;
use crate::InterruptTurnRequest;
use crate::ReplaceThreadRequest;
use crate::ResolveTurnInteractionRequest;
use crate::RewindThreadRequest;
use crate::SequenceExpectation;
use crate::SetGoalRequest;
use crate::SetGoalResult;
use crate::ShellTurnInvocation;
use crate::StartThreadRequest;
use crate::SteerTurnRequest;
use crate::ThreadCommandResult;
use crate::ThreadEventBatch;
use crate::ThreadSnapshot;
use crate::ThreadStore;
use crate::ThreadWorktreeBinder;
use crate::ThreadWorktreeBindingRequest;
use crate::WriterLease;
use ash_utils_string::take_bytes_at_char_boundary;
use core_api::CreateSideChatRequest;

use crate::thread_reducer::validate_agent_request;
use ash_attachments::Attachments;
use ash_history::CURRENT_STORED_EVENT_SCHEMA_VERSION;
use ash_history::EventId;
use ash_history::StoredEvent;
use ash_history::ThreadCommandReceipt;
use ash_history::Timestamp;
use ash_protocol::AgentRequest;
use ash_protocol::AgentResponse;
use ash_protocol::ApprovalMode;
use ash_protocol::CommandId;
use ash_protocol::ContentPart;
use ash_protocol::ContextSourceRange;
use ash_protocol::FrozenSkillActivation;
use ash_protocol::InteractionCancelReason;
use ash_protocol::InteractionDeadline;
use ash_protocol::ItemId;
use ash_protocol::ModelRef;
use ash_protocol::RequestId;
use ash_protocol::Session;
use ash_protocol::SessionAccess;
use ash_protocol::SessionId;
use ash_protocol::SessionManagerActivity;
use ash_protocol::SessionManagerInfo;
use ash_protocol::SessionManagerStatus;
use ash_protocol::SessionThread;
use ash_protocol::SkillActivationReason;
use ash_protocol::StableTurnError;
use ash_protocol::ThreadCommand;
use ash_protocol::ThreadEvent;
use ash_protocol::ThreadGoal;
use ash_protocol::ThreadGoalStatus;
use ash_protocol::ThreadId;
use ash_protocol::ThreadItem;
use ash_protocol::ThreadOrigin;
use ash_protocol::ThreadStatus;
use ash_protocol::ThreadUpdate;
use ash_protocol::ThreadUpdateEnvelope;
use ash_protocol::ToolCallBinding;
use ash_protocol::ToolCallId;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolName;
use ash_protocol::TurnId;
use ash_protocol::TurnInstructions;
use ash_protocol::TurnInteraction;
use ash_protocol::TurnKind;
use ash_protocol::TurnStatus;
use ash_protocol::UserGoalChange;
use ash_protocol::UserInput;
use ash_thread_store::AppendBatchResult;
use ash_thread_store::ThreadCatalogRecord;
use ash_thread_store::ThreadStoreError;
use ash_thread_store::session_from_catalog;
use ash_thread_store::validate_append_batch;
use ash_usage_store::ModelUsageEvent;
use ash_usage_store::UsageStore;
use ash_usage_store::UsageStoreError;
use ash_utils_critical_path::CriticalPath;
use std::borrow::Cow;
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::OnceLock;
use std::sync::RwLock;
use std::sync::Weak;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::Ordering;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

mod agent;
mod context;
mod execution;
mod graph;
mod identity;
pub(crate) mod live_interaction;
mod loaded_thread;
mod mailbox;
mod restart;
mod restore;
mod steering;
mod turn_resources;
mod user_input;
mod voice_history;
pub(crate) use user_input::chat_reference_source;

pub use agent::CreateAgentThreadRequest;
pub use mailbox::ThreadExecutionContext;
pub(crate) use turn_resources::TurnModelServices;
use turn_resources::TurnObservers;
pub use turn_resources::TurnProfile;
use turn_resources::TurnResources;
pub(crate) use turn_resources::TurnStart;

pub(crate) enum TurnInterruption {
    Cancelled,
    PolicyCircuitBreaker(String),
}

pub struct StartTurnRequest {
    pub context_policy: ash_protocol::ContextCompactionPolicy,
    pub command_id: CommandId,
    pub expected_sequence: SequenceExpectation,
    pub model: Option<ModelRef>,
    pub reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    pub advisor: Option<ash_protocol::AdvisorConfig>,
    pub kind: TurnKind,

    pub instructions: TurnInstructions,
    pub policy_revision: String,
    /// Host-seeded automatic activations. Explicit selections are resolved by extensions.
    pub approval_mode: ApprovalMode,
    pub tool_mode: ash_protocol::ToolMode,
    pub tool_profile: Option<ash_protocol::ToolProfileSnapshot>,
    pub activated_skills: Vec<FrozenSkillActivation>,
    pub input: Vec<UserInput>,
}

/// Internal continuation request created when an active Thread Goal reaches a Turn boundary.
///
/// Goal continuations intentionally carry no user input. The Goal prompt is injected at the next
/// model-invocation boundary, so the continuation is durable without manufacturing a user
/// message that was never sent.
pub struct StartGoalTurnRequest {
    pub context_policy: ash_protocol::ContextCompactionPolicy,

    pub advisor: Option<ash_protocol::AdvisorConfig>,
    pub command_id: CommandId,
    pub model: Option<ModelRef>,
    pub reasoning_effort: Option<ash_protocol::ReasoningEffort>,
    pub instructions: TurnInstructions,
    pub policy_revision: String,
    pub approval_mode: ApprovalMode,
    pub tool_mode: ash_protocol::ToolMode,
    pub tool_profile: Option<ash_protocol::ToolProfileSnapshot>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UpdatePlanDisposition {
    Changed,
    Unchanged,
}

/// A provider transcript delta from an authorized media epoch, unrelated to model Turn input.
#[derive(Clone, Debug)]
pub struct RecordVoiceTranscriptRequest {
    pub voice_session_id: String,
    pub media_epoch: u64,
    pub speaker: ash_protocol::VoiceTranscriptSpeaker,
    pub text: String,
    pub start_ms: u64,
    pub end_ms: u64,
}

#[derive(Clone, Debug)]
pub struct RecordVoiceTranscriptResult {
    pub sequence: u64,
    pub transcript: ash_protocol::VoiceTranscript,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdatePlanResult {
    pub sequence: u64,
    pub disposition: UpdatePlanDisposition,
}

/// Named inputs for preparing one immutable model invocation from durable Thread state.
pub(crate) struct PrepareModelInvocationRequest<'a> {
    pub turn_id: &'a TurnId,
    pub harness_context: &'a HarnessContext,
    pub additional_instructions: Vec<crate::context::InstructionFragment>,
    pub evidence: Vec<crate::ContextEvidence>,
    pub tools: Arc<Vec<ToolDefinition>>,
    pub budget: ContextBudget,
}

/// A host-resolved tool Turn. Approval and execution still use the ordinary durable scheduler.
pub struct StartToolTurnRequest {
    pub command_id: CommandId,
    pub expected_sequence: SequenceExpectation,
    pub policy_revision: String,
    pub approval_mode: ApprovalMode,
    pub call: ash_protocol::ToolCall,
    pub binding: ToolCallBinding,
}

/// Client command that starts a model-free Turn containing one durable shell Tool Call.
pub struct StartShellTurnRequest {
    pub command_id: CommandId,
    pub expected_sequence: SequenceExpectation,
    pub policy_revision: String,
    pub approval_mode: ApprovalMode,
    pub tool_call_id: ToolCallId,
    pub binding: ToolCallBinding,
    pub invocation: ShellTurnInvocation,
}

/// Client command that runs standalone manual context compaction without adding a user message.
pub struct StartContextCompactionRequest {
    pub command_id: CommandId,
    pub expected_sequence: SequenceExpectation,
    pub model: Option<ModelRef>,
    pub policy_revision: String,
    /// Model-specific wording chosen for this manual checkpoint before dispatch.
    pub compact_guidance: Option<ash_protocol::InstructionText>,
    pub retention_prompt: Option<String>,
}

pub struct CreateThreadRequest {
    pub agent_id: ash_protocol::AgentId,
    pub origin: ThreadOrigin,
    pub agent: Option<ash_protocol::AgentConfiguration>,
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub title: String,
    pub execution_target: Option<ash_protocol::SessionExecutionTarget>,
}

enum InitialCatalogVisibility {
    Listed,
    Deferred,
}

enum ForkDestination {
    CurrentSession,
    NewSession,
    Comparison(core_api::ComparisonFork),
    TeamMember(core_api::TeamMemberFork),
}

pub struct CreateRewoundThreadRequest {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub title: String,
    pub source_thread_id: ThreadId,
    pub before_turn_id: TurnId,
}

pub struct CreateForkedThreadRequest {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub title: String,
    pub source_thread_id: ThreadId,
    pub source_sequence: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StartTurnDisposition {
    Created,
    Replayed,
}

pub struct StartTurnResult {
    pub turn_id: TurnId,
    pub sequence: u64,
    pub disposition: StartTurnDisposition,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InterruptTurnDisposition {
    Interrupted,
    Replayed,
}

pub struct InterruptTurnResult {
    pub sequence: u64,
    pub disposition: InterruptTurnDisposition,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SteerTurnDisposition {
    Steered,
    Replayed,
}

pub struct SteerTurnResult {
    pub sequence: u64,
    pub disposition: SteerTurnDisposition,
}

/// Execution request to place a running Turn in a durable interaction wait state.
pub struct RequestTurnInteraction {
    pub request_id: RequestId,
    pub item_id: Option<ItemId>,
    pub request: AgentRequest,
    pub deadline: Option<InteractionDeadline>,
}

pub struct RequestedTurnInteraction {
    pub interaction: TurnInteraction,
    pub sequence: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ResolveTurnInteractionDisposition {
    Resolved,
    Replayed,
}

pub struct ResolveTurnInteractionResult {
    pub sequence: u64,
    pub disposition: ResolveTurnInteractionDisposition,
    /// True when the response resumed an in-process Tool Call that is still executing.
    pub live_execution_woken: bool,
}

/// Execution action that closes an outstanding interaction without accepting a client response.
pub struct CancelTurnInteractionRequest {
    pub turn_id: TurnId,
    pub request_id: RequestId,
    pub reason: InteractionCancelReason,
}

pub struct CancelledTurnInteraction {
    pub sequence: u64,
    /// True when cancellation resumed an in-process Tool Call that is still executing.
    pub live_execution_woken: bool,
}

pub struct CompletedTurn {
    pub item: ThreadItem,
    pub sequence: u64,
}

pub(crate) enum CommitModelResponseResult {
    Completed(CompletedTurn),
    Committed,
    SupersededBySteer,
}

pub struct RecordToolCallRequest {
    pub tool_call_id: Option<ToolCallId>,
    pub name: ToolName,
    pub arguments_json: String,
    pub binding: Option<ToolCallBinding>,
}

pub struct RecordedToolCall {
    pub item: ThreadItem,
    pub tool_call_id: ToolCallId,
    pub sequence: u64,
}

pub enum ToolCallOutput {
    Success(String),
    Failure(String),
    SuccessContent(Vec<ContentPart>),
    FailureContent(Vec<ContentPart>),
}

pub struct RecordToolResultRequest {
    pub tool_call_id: ToolCallId,
    pub output: ToolCallOutput,
}

pub struct RecordedToolResult {
    pub item: ThreadItem,
    pub sequence: u64,
}

pub(crate) struct CommitContextCheckpointRequest {
    pub(crate) referenced_items: Vec<ItemId>,
    pub(crate) source_thread_sequence: u64,
    pub(crate) covered: ContextSourceRange,
    pub(crate) summary: String,
    pub(crate) schema_revision: String,
    pub(crate) prompt_revision: String,
    pub(crate) context_policy_revision: String,
    pub(crate) generator_model: Option<ModelRef>,
}

enum ContextCheckpointCommitKind {
    Automatic,
    OverflowRecovery(TurnId),
}

pub(crate) struct RecordToolExecutionStart {
    pub tool_call_id: ToolCallId,
    pub action_digest: String,
    pub policy_revision: String,
    pub authority: ash_protocol::ToolExecutionAuthority,
    pub expected_review_sequence: Option<u64>,
}

pub(crate) struct RecordToolExecutionEscalation {
    pub tool_call_id: ToolCallId,
    pub action_digest: String,
    pub policy_revision: String,
    pub denial: ash_protocol::SandboxDenialOutput,
    pub authority: ash_protocol::ToolExecutionAuthority,
    pub expected_review_sequence: Option<u64>,
}

enum BatchCommand {
    None,
    AtEvent {
        index: usize,
        receipt: ThreadCommandReceipt,
    },
    AtEvents(BTreeMap<usize, ThreadCommandReceipt>),
}

struct ExtensionRegistries {
    fallback: Arc<ash_extension_api::ExtensionRegistry>,
    sessions: BTreeMap<SessionId, Arc<ash_extension_api::ExtensionRegistry>>,
}

impl Default for ExtensionRegistries {
    fn default() -> Self {
        Self {
            fallback: Arc::new(ash_extension_api::ExtensionRegistry::default()),
            sessions: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum GoalWriteSource {
    Client,
    Agent,
}

type GoalCreationObserver = dyn Fn(Option<ash_protocol::ReasoningEffort>) + Send + Sync;

/// Coordinates durable mutations for each loaded Thread.
pub struct ThreadController {
    turn_resources: Mutex<BTreeMap<(ThreadId, TurnId), TurnResources>>,
    turn_observers: OnceLock<TurnObservers>,
    time_context: RwLock<Arc<dyn crate::TimeContextProvider>>,
    checkpoint_sources: RwLock<BTreeMap<ThreadId, Weak<dyn crate::MessageCheckpointSource>>>,
    store: Arc<dyn ThreadStore>,
    pub(crate) usage: Arc<dyn UsageStore>,
    pub(crate) diagnostics: Option<Arc<dyn core_api::ExecutionDiagnostics>>,
    writer_lease: Option<Arc<dyn WriterLease<ThreadId>>>,
    loaded_threads: Arc<loaded_thread::LoadedThreads>,
    agent_spawn_gates: Mutex<BTreeMap<SessionId, Weak<tokio::sync::Mutex<()>>>>,
    execution_mailboxes: mailbox::ThreadExecutionMailboxes,
    pub(crate) live_interactions: live_interaction::LiveInteractionWaiters,
    extensions: RwLock<ExtensionRegistries>,
    attachments: Arc<Attachments>,
    goal_creation_observer: OnceLock<Box<GoalCreationObserver>>,
    next_id: AtomicU64,
}

impl ThreadController {
    /// Resolves only the execution targets supplied by the host for this Session.
    pub async fn environment_ids(
        &self,
        session_id: &SessionId,
        registered: &[ash_environment_id::RegisteredEnvironmentId],
    ) -> Result<Vec<ash_environment_id::EnvironmentIdPair>, CoreError> {
        Ok(self.store.environment_ids(session_id, registered).await?)
    }

    /// Commits display-only observations in the same writer order as Turn and tool facts.
    pub async fn record_hook_run(
        &self,
        scope: &core_api::HookEventScope,
        run: &ash_protocol::HookRunRecord,
        evidence: Option<&core_api::HookRunEvidence>,
    ) -> Result<Option<ThreadUpdateEnvelope>, CoreError> {
        let (session_id, thread_id) = match scope {
            core_api::HookEventScope::User => return Ok(None),
            core_api::HookEventScope::Session { session_id } => {
                if run.turn_id.is_some() {
                    return Err(CoreError::InvalidInput(
                        "Session Hook cannot own a Turn".into(),
                    ));
                }
                let Some(root) = self
                    .list_session_threads(session_id)
                    .await?
                    .into_iter()
                    .find(|thread| thread.origin.is_root())
                else {
                    return Ok(None);
                };
                (session_id, root.thread_id)
            }
            core_api::HookEventScope::Turn {
                session_id,
                thread_id,
                turn_id,
            } => {
                if run.turn_id.as_ref() != Some(turn_id) {
                    return Err(CoreError::InvalidInput(
                        "Hook Turn identity does not match its scope".into(),
                    ));
                }
                (session_id, thread_id.clone())
            }
        };
        let event = ThreadEvent::HookRunUpdated {
            thread_id: thread_id.clone(),
            run: run.clone(),
        };
        let sequence = self
            .mutate_thread(&thread_id, async |snapshot| {
                if &snapshot.session_id != session_id {
                    return Err(CoreError::InvalidInput(
                        "Hook Session does not own this Thread".into(),
                    ));
                }
                self.record_batch(snapshot, vec![event.clone()]).await?;
                Ok(snapshot.sequence)
            })
            .await?;
        if let Some(evidence) = evidence {
            if let Some(diagnostics) = &self.diagnostics {
                diagnostics.record_hook(
                    session_id,
                    &thread_id,
                    run.turn_id.as_ref(),
                    &run.run_id,
                    evidence,
                );
            }
        }
        Ok(Some(ThreadUpdateEnvelope {
            session_id: session_id.clone(),
            thread_id,
            durable_sequence: sequence,
            recorded_at_unix_ms: None,
            stream_cursor: None,
            update: ThreadUpdate::Committed { event },
        }))
    }

    /// Attaches optional observations without granting control over durable execution.
    pub fn with_diagnostics(
        mut self,
        diagnostics: Arc<dyn core_api::ExecutionDiagnostics>,
    ) -> Self {
        self.diagnostics = Some(diagnostics);
        self
    }

    /// Installs the profile's clock/policy owner before accepting user input.
    pub fn install_time_context_provider(
        &self,
        provider: Arc<dyn crate::TimeContextProvider>,
    ) -> Result<(), CoreError> {
        *self
            .time_context
            .write()
            .map_err(|_| CoreError::Context("time context lock poisoned".into()))? = provider;
        Ok(())
    }

    /// Samples the configured clock for model input and host-owned Agent extensions.
    pub fn sample_time_context(&self) -> Result<Option<ash_protocol::TimeContext>, CoreError> {
        let provider = self
            .time_context
            .read()
            .map_err(|_| CoreError::Context("time context lock poisoned".into()))?
            .clone();
        let context = provider.snapshot()?;
        if let Some(context) = &context {
            ash_agent_environment::TimeSnapshot::new(context.clone())
                .map_err(|error| CoreError::Context(error.to_string()))?;
        }
        Ok(context)
    }
    /// Subscribes before the caller checks durable state. Wakeups only request a recheck;
    /// the journal remains authoritative, including after restart.
    pub fn thread_changed(
        &self,
        thread_id: &ThreadId,
    ) -> Result<impl std::future::Future<Output = ()> + Send + use<>, CoreError> {
        Ok(self.loaded_threads.slot(thread_id)?.activity.listen())
    }

    /// Binds file capture to the owner of this Thread's managed working directory.
    pub fn install_message_checkpoint_source(
        &self,
        thread_id: ThreadId,
        source: Arc<dyn crate::MessageCheckpointSource>,
    ) -> Result<(), CoreError> {
        self.checkpoint_sources
            .write()
            .map_err(|_| CoreError::Journal("checkpoint source lock poisoned".into()))?
            .insert(thread_id, Arc::downgrade(&source));
        Ok(())
    }

    /// Releases unreferenced files through the caller's live host, then acknowledges durable cleanup.
    pub async fn collect_message_checkpoints(
        &self,
        source: &dyn crate::MessageCheckpointSource,
    ) -> Result<(), CoreError> {
        let pending = self.store.pending_checkpoint_cleanup().await?;
        for (key, checkpoint) in pending {
            source.release(&checkpoint).await?;
            self.store.acknowledge_checkpoint_cleanup(&key).await?;
        }
        Ok(())
    }
    /// A single backend can provide both ports while keeping their contracts independent.
    pub fn with_store<S: ThreadStore + UsageStore + 'static>(store: Arc<S>) -> Self {
        Self::with_store_and_attachments(store, Arc::new(Attachments::in_memory()))
    }

    pub fn with_store_and_attachments<S: ThreadStore + UsageStore + 'static>(
        store: Arc<S>,
        attachments: Arc<Attachments>,
    ) -> Self {
        Self::with_stores(store.clone(), store, None, attachments)
    }

    pub fn with_store_and_lease<S: ThreadStore + UsageStore + 'static>(
        store: Arc<S>,
        writer_lease: Arc<dyn WriterLease<ThreadId>>,
    ) -> Self {
        Self::with_stores(
            store.clone(),
            store,
            Some(writer_lease),
            Arc::new(Attachments::in_memory()),
        )
    }

    /// The usage port must read the same Profile that receives committed conversation calls.
    pub fn with_stores(
        store: Arc<dyn ThreadStore>,
        usage: Arc<dyn UsageStore>,
        writer_lease: Option<Arc<dyn WriterLease<ThreadId>>>,
        attachments: Arc<Attachments>,
    ) -> Self {
        let loaded_threads = Arc::new(loaded_thread::LoadedThreads::new(store.clone()));
        Self {
            store,
            usage,
            diagnostics: None,
            turn_resources: Mutex::new(BTreeMap::new()),
            turn_observers: OnceLock::new(),
            checkpoint_sources: RwLock::new(BTreeMap::new()),
            time_context: RwLock::new(Arc::new(crate::context::time::NoTimeContext)),
            writer_lease,
            execution_mailboxes: mailbox::ThreadExecutionMailboxes::new(loaded_threads.clone()),
            live_interactions: live_interaction::LiveInteractionWaiters::default(),
            extensions: RwLock::new(ExtensionRegistries::default()),
            attachments,
            loaded_threads,
            agent_spawn_gates: Mutex::new(BTreeMap::new()),
            goal_creation_observer: OnceLock::new(),
            next_id: AtomicU64::new(1),
        }
    }

    /// Returns the canonical service used by this Thread authority and its model executors.
    pub fn attachments(&self) -> Arc<Attachments> {
        Arc::clone(&self.attachments)
    }

    /// Installs the shared agent extension registry before product Turns are accepted.
    pub fn install_extensions(
        &self,
        extensions: Arc<ash_extension_api::ExtensionRegistry>,
    ) -> Result<(), CoreError> {
        self.extensions
            .write()
            .map_err(|_| CoreError::Journal("extension registry lock poisoned".into()))?
            .fallback = extensions;
        Ok(())
    }

    /// Installs the extension registry used when starting Turns in one Session.
    ///
    /// Profile daemons call this for each durable Session so concurrently open environments cannot
    /// replace one another's automatic Skill activation authority.
    pub fn install_session_extensions(
        &self,
        session_id: SessionId,
        extensions: Arc<ash_extension_api::ExtensionRegistry>,
    ) -> Result<(), CoreError> {
        self.extensions
            .write()
            .map_err(|_| CoreError::Journal("extension registry lock poisoned".into()))?
            .sessions
            .insert(session_id, extensions);
        Ok(())
    }

    /// Creates the child Thread already planned by its owning Session.
    ///
    /// Repeating the same request is safe when the durable Thread identity, owner, and title all
    /// match. Child threads inherit the access boundary of the owning Session.
    pub async fn create_thread(
        &self,
        request: CreateThreadRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        let access = self
            .read_session_catalog(&request.session_id)
            .await?
            .map_or(SessionAccess::Workspace, |session| session.access);
        self.create_thread_with_history(request, access, Vec::new(), Vec::new())
            .await
    }

    async fn create_thread_with_history(
        &self,
        request: CreateThreadRequest,
        access: SessionAccess,
        initial_events: Vec<ThreadEvent>,
        history_prefixes: Vec<ash_history::HistoryPrefix>,
    ) -> Result<ThreadSnapshot, CoreError> {
        if let Some(agent) = &request.agent {
            agent
                .validate()
                .map_err(|error| CoreError::InvalidInput(error.into()))?;
        }
        let slot = self.loaded_threads.slot(&request.thread_id)?;
        let _permit = slot.enter_mutation().await;
        let _lease = self.acquire_writer_lease(&request.thread_id)?;
        if let Some(existing) = slot.state()?.as_ref() {
            return matching_created_thread(&existing.snapshot, &request, access);
        }
        let durable = self.store.load(&request.thread_id).await?;
        if !durable.is_empty() {
            let existing = self
                .loaded_threads
                .load_snapshot(&request.thread_id, None)
                .await?;
            let existing = matching_created_thread(&existing, &request, access)?;
            *slot.state()? = Some(self.loaded_threads.install(existing.clone()));
            return Ok(existing);
        }
        let mut events = vec![ThreadEvent::ThreadCreated {
            agent_id: Some(request.agent_id),
            origin: request.origin,
            agent: request.agent,
            session_id: request.session_id,
            thread_id: request.thread_id.clone(),
            title: request.title,
            access,
            execution_target: request.execution_target,
        }];
        events.extend(initial_events);
        let (snapshot, batch) = self
            .project_batch_with_history(
                None,
                &request.thread_id,
                events,
                BatchCommand::None,
                history_prefixes,
            )
            .await?;
        self.commit_batch(&batch).await?;
        *slot.state()? = Some(self.loaded_threads.install(snapshot.clone()));
        slot.activity.notify();
        Ok(snapshot)
    }

    /// Looks up durable root Thread creation without provisioning or starting execution.
    pub async fn read_started_thread(
        &self,
        command_id: &CommandId,
    ) -> Result<Option<ThreadSnapshot>, CoreError> {
        let thread_id = self.root_thread_id(command_id).await?;
        match self.read_thread(&thread_id).await {
            Ok(snapshot) => Ok(Some(snapshot)),
            Err(CoreError::NotFound(_)) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Starts one root Thread. Its Thread ID is also the Session tree identity.
    pub async fn start_thread(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: StartThreadRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        self.start_session_thread(binder, request, InitialCatalogVisibility::Listed)
            .await
    }

    pub(crate) async fn prepare_session_thread(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: StartThreadRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        self.start_session_thread(binder, request, InitialCatalogVisibility::Deferred)
            .await
    }

    async fn start_session_thread(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: StartThreadRequest,
        visibility: InitialCatalogVisibility,
    ) -> Result<ThreadSnapshot, CoreError> {
        // An empty title opts a root Thread into automatic naming. Explicit names
        // still use the same validation as a rename.
        if request.title.is_empty() {
            validate_command_id(&request.command_id)?;
        } else {
            validate_thread_title(&request.command_id, &request.title)?;
        }
        if let Some(agent) = &request.agent {
            agent
                .validate()
                .map_err(|error| CoreError::InvalidInput(error.into()))?;
        }
        let thread_id = self.root_thread_id(&request.command_id).await?;
        let initial_events = match visibility {
            InitialCatalogVisibility::Listed => Vec::new(),
            InitialCatalogVisibility::Deferred => {
                vec![ThreadEvent::SessionCatalogVisibilityChanged {
                    thread_id: thread_id.clone(),
                    listed: false,
                }]
            }
        };
        let agent_id = self
            .select_agent_id(request.agent_id.as_ref(), &thread_id)
            .await?;
        let session_id = SessionId::new(thread_id.as_str().to_owned())
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        binder
            .provision(&ThreadWorktreeBindingRequest {
                session_id: session_id.clone(),
                thread_id: thread_id.clone(),
                origin: ThreadOrigin::Root,
                branch_name: request.branch_name,
                worktree_start: request.worktree_start,
            })
            .await?;
        self.create_thread_with_history(
            CreateThreadRequest {
                agent_id,
                origin: ThreadOrigin::Root,
                agent: request.agent,
                session_id,
                thread_id,
                title: request.title,
                execution_target: request.execution_target,
            },
            request.access,
            initial_events,
            Vec::new(),
        )
        .await
    }

    pub(crate) async fn publish_session_thread(
        &self,
        thread_id: &ThreadId,
    ) -> Result<(), CoreError> {
        self.mutate_thread(thread_id, async |snapshot| {
            if snapshot.catalog_hidden {
                let (next, batch) = self
                    .project_batch(
                        Some(snapshot.clone()),
                        thread_id,
                        vec![ThreadEvent::SessionCatalogVisibilityChanged {
                            thread_id: thread_id.clone(),
                            listed: true,
                        }],
                        BatchCommand::None,
                    )
                    .await?;
                self.commit_batch(&batch).await?;
                *snapshot = next;
            }
            Ok(())
        })
        .await
    }

    /// Creates an empty branch in an existing Session tree.
    pub async fn create_branch(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: CreateBranchRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        validate_thread_title(&request.command_id, &request.title)?;
        if self
            .store
            .list_session_thread_ids(&request.session_id)
            .await?
            .is_empty()
        {
            return Err(CoreError::NotFound(request.session_id.to_string()));
        }
        let thread_id = command_thread_id("branch", &request.command_id)?;
        let agent_id = self
            .select_agent_id(request.agent_id.as_ref(), &thread_id)
            .await?;
        binder
            .provision(&ThreadWorktreeBindingRequest {
                session_id: request.session_id.clone(),
                thread_id: thread_id.clone(),
                origin: ThreadOrigin::Root,
                branch_name: None,
                worktree_start: None,
            })
            .await?;
        let execution_target = self
            .read_session_catalog(&request.session_id)
            .await?
            .and_then(|session| session.execution_target);
        self.create_thread(CreateThreadRequest {
            agent_id,
            origin: ThreadOrigin::Root,
            agent: None,
            session_id: request.session_id,
            thread_id,
            title: request.title,
            execution_target,
        })
        .await
    }

    /// Forks one durable Thread at its current sequence while preserving its Session tree ID.
    pub async fn fork_thread(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: ForkThreadRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        self.fork_into(binder, request, ForkDestination::CurrentSession)
            .await
    }

    pub async fn fork_team_member(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: ForkThreadRequest,
        member: core_api::TeamMemberFork,
    ) -> Result<ThreadSnapshot, CoreError> {
        self.fork_into(binder, request, ForkDestination::TeamMember(member))
            .await
    }

    /// Pins context at the selected Turn; importing history never transfers active execution.
    /// Pins history through the selected Turn in a new Thread while execution stays in the source.
    pub async fn create_side_chat(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: CreateSideChatRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        validate_thread_title(&request.command_id, &request.title)?;
        if request
            .selection
            .as_ref()
            .is_some_and(|text| text.trim().is_empty() || text.len() > 65_536)
        {
            return Err(CoreError::InvalidInput(
                "side chat selection must contain at most 65536 bytes of non-empty text".into(),
            ));
        }
        let thread_id = command_thread_id("side-chat", &request.command_id)?;
        if let Some(binding) = self.store.read_thread_binding(&thread_id).await? {
            if matches!(&binding.origin, ThreadOrigin::SideChat { parent_thread_id, source_turn_id, selection, presentation, .. }
                if parent_thread_id == &request.source_thread_id && source_turn_id == &request.source_turn_id
                    && selection == &request.selection && presentation == &request.presentation)
            {
                let snapshot = self.read_thread(&thread_id).await?;
                if snapshot.title == request.title {
                    return Ok(snapshot);
                }
            }
            return Err(CoreError::CommandConflict);
        }
        let source = self.read_thread(&request.source_thread_id).await?;
        if !source
            .turns
            .iter()
            .any(|turn| turn.turn_id == request.source_turn_id)
        {
            return Err(CoreError::NotFound(request.source_turn_id.to_string()));
        }
        // Inherited turns retain the ancestor that owns their immutable history.
        let owner = source
            .message_checkpoints
            .values()
            .find(|point| point.turn_id == request.source_turn_id)
            .map(|point| point.source_thread_id.clone())
            .unwrap_or_else(|| source.thread_id.clone());
        let events = self.source_history(&source, &owner).await?;
        let start = events.iter().position(|event| matches!(&event.event, ThreadEvent::TurnAccepted { turn_id, .. } if turn_id == &request.source_turn_id))
            .ok_or_else(|| CoreError::NotFound(request.source_turn_id.to_string()))?;
        let end = events
            .iter()
            .enumerate()
            .skip(start + 1)
            .find(|(_, event)| matches!(&event.event, ThreadEvent::TurnAccepted { .. }))
            .map_or(events.len(), |(index, _)| index);
        let prefix = ash_history::HistoryPrefix {
            events: events.into_iter().take(end).collect(),
        };
        let reference = prefix.reference().map_err(CoreError::Journal)?;
        let origin = ThreadOrigin::SideChat {
            parent_thread_id: source.thread_id.clone(),
            parent_sequence: source.sequence,
            source_turn_id: request.source_turn_id,
            context_thread_id: reference.source_thread_id.clone(),
            context_sequence: reference.source_sequence,
            presentation: request.presentation,
            selection: request.selection,
        };
        binder
            .provision(&ThreadWorktreeBindingRequest {
                session_id: source.session_id.clone(),
                thread_id: thread_id.clone(),
                branch_name: None,
                worktree_start: None,
                origin: origin.clone(),
            })
            .await?;
        self.create_thread_with_history(
            CreateThreadRequest {
                agent_id: source.agent_id.clone(),
                origin,
                agent: source.agent_configuration().cloned(),
                session_id: source.session_id,
                thread_id: thread_id.clone(),
                title: request.title,
                execution_target: source.execution_target,
            },
            source.access,
            vec![ThreadEvent::HistoryPrefixBound {
                thread_id,
                prefix: reference,
            }],
            vec![prefix],
        )
        .await
    }

    /// Copies the current history into the root Thread of an independent Session.
    pub async fn fork_session(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: ForkThreadRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        self.fork_into(binder, request, ForkDestination::NewSession)
            .await
    }

    pub async fn fork_comparison(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: ForkThreadRequest,
        comparison: core_api::ComparisonFork,
    ) -> Result<ThreadSnapshot, CoreError> {
        comparison
            .agent
            .validate()
            .map_err(|error| CoreError::InvalidInput(error.into()))?;
        self.fork_into(binder, request, ForkDestination::Comparison(comparison))
            .await
    }

    async fn fork_into(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: ForkThreadRequest,
        destination: ForkDestination,
    ) -> Result<ThreadSnapshot, CoreError> {
        validate_thread_title(&request.command_id, &request.title)?;
        let prefix = match &destination {
            ForkDestination::CurrentSession => "fork",
            ForkDestination::NewSession => "session-fork",
            ForkDestination::Comparison(_) => "comparison-fork",
            ForkDestination::TeamMember(_) => "team-member-fork",
        };
        let comparison = match &destination {
            ForkDestination::Comparison(comparison) => Some(comparison),
            _ => None,
        };
        let member = match &destination {
            ForkDestination::TeamMember(member) => Some(member),
            _ => None,
        };
        let thread_id = command_thread_id(prefix, &request.command_id)?;
        if let Some(binding) = self.store.read_thread_binding(&thread_id).await? {
            let matches_source = match (&binding.origin, &destination) {
                (
                    ThreadOrigin::Fork {
                        parent_thread_id, ..
                    },
                    ForkDestination::CurrentSession | ForkDestination::NewSession,
                ) => parent_thread_id == &request.source_thread_id,
                (
                    ThreadOrigin::TeamMember {
                        parent_thread_id,
                        parent_sequence,
                    },
                    ForkDestination::TeamMember(member),
                ) => {
                    parent_thread_id == &request.source_thread_id
                        && *parent_sequence == member.source_sequence
                }
                (
                    ThreadOrigin::Comparison {
                        parent_thread_id,
                        parent_sequence,
                    },
                    ForkDestination::Comparison(options),
                ) => {
                    parent_thread_id == &request.source_thread_id
                        && *parent_sequence == options.source_sequence
                }
                _ => false,
            };
            if matches_source {
                let snapshot = self.read_thread(&thread_id).await?;
                if (if member.is_some() {
                    &snapshot.creation_title
                } else {
                    &snapshot.title
                }) == &request.title
                    && comparison.is_none_or(|options| {
                        snapshot.agent_configuration() == Some(&options.agent)
                    })
                    && member.is_none_or(|member| snapshot.agent_id == member.agent_id)
                {
                    if let Some(options) = comparison {
                        binder
                            .provision(&ThreadWorktreeBindingRequest {
                                session_id: snapshot.session_id.clone(),
                                thread_id,
                                origin: binding.origin,
                                branch_name: Some(options.branch_name.clone()),
                                worktree_start: None,
                            })
                            .await?;
                    }
                    return Ok(snapshot);
                }
            }
            return Err(CoreError::CommandConflict);
        }
        let source = match comparison
            .map(|options| options.source_sequence)
            .or_else(|| member.map(|member| member.source_sequence))
        {
            Some(sequence) => {
                self.load_snapshot_at_sequence(&request.source_thread_id, sequence)
                    .await?
            }
            None => self.read_thread(&request.source_thread_id).await?,
        };
        let session_id = match &destination {
            ForkDestination::CurrentSession | ForkDestination::TeamMember(_) => {
                source.session_id.clone()
            }
            ForkDestination::NewSession | ForkDestination::Comparison(_) => {
                SessionId::new(thread_id.as_str())
                    .map_err(|error| CoreError::InvalidInput(error.to_string()))?
            }
        };
        let origin = if member.is_some() {
            ThreadOrigin::TeamMember {
                parent_thread_id: source.thread_id.clone(),
                parent_sequence: source.sequence,
            }
        } else {
            fork_origin(&source.thread_id, source.sequence, comparison.is_some())
        };
        binder
            .provision(&ThreadWorktreeBindingRequest {
                session_id: session_id.clone(),
                thread_id: thread_id.clone(),
                branch_name: comparison.map(|options| options.branch_name.clone()),
                worktree_start: None,
                origin: origin.clone(),
            })
            .await?;
        self.create_forked_thread_with_agent(
            CreateForkedThreadRequest {
                session_id,
                thread_id,
                title: request.title,
                source_thread_id: source.thread_id,
                source_sequence: source.sequence,
            },
            origin,
            comparison.map(|options| &options.agent),
            member,
        )
        .await
    }

    /// Rewinds one durable Thread into a new branch before the selected Turn.
    pub async fn rewind_thread(
        &self,
        binder: &dyn ThreadWorktreeBinder,
        request: RewindThreadRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        validate_thread_title(&request.command_id, &request.title)?;
        let source = self.read_thread(&request.source_thread_id).await?;
        if !source
            .turns
            .iter()
            .any(|turn| turn.turn_id == request.before_turn_id)
        {
            return Err(CoreError::NotFound(request.before_turn_id.to_string()));
        }
        let thread_id = command_thread_id("rewind", &request.command_id)?;
        binder
            .provision(&ThreadWorktreeBindingRequest {
                session_id: source.session_id.clone(),
                thread_id: thread_id.clone(),
                branch_name: None,
                worktree_start: None,
                origin: ThreadOrigin::Rewind {
                    parent_thread_id: source.thread_id.clone(),
                    before_turn_id: request.before_turn_id.clone(),
                },
            })
            .await?;
        self.create_rewound_thread(CreateRewoundThreadRequest {
            session_id: source.session_id,
            thread_id,
            title: request.title,
            source_thread_id: source.thread_id,
            before_turn_id: request.before_turn_id,
        })
        .await
    }

    pub(crate) async fn read_rewound_thread(
        &self,
        request: &RewindThreadRequest,
    ) -> Result<Option<ThreadSnapshot>, CoreError> {
        let thread_id = command_thread_id("rewind", &request.command_id)?;
        let thread = match self.read_thread(&thread_id).await {
            Ok(thread) => thread,
            Err(CoreError::NotFound(_)) => return Ok(None),
            Err(error) => return Err(error),
        };
        let origin = ThreadOrigin::Rewind {
            parent_thread_id: request.source_thread_id.clone(),
            before_turn_id: request.before_turn_id.clone(),
        };
        if thread.origin != origin || thread.creation_title != request.title {
            return Err(CoreError::CommandConflict);
        }
        Ok(Some(thread))
    }

    /// Creates a child Thread containing the source's terminal Turns before one checkpoint.
    ///
    /// The source remains immutable. Repeating the request after the import event committed is
    /// safe and returns the already-created child projection.
    pub async fn create_rewound_thread(
        &self,
        request: CreateRewoundThreadRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        let source = self.read_thread(&request.source_thread_id).await?;
        if source.session_id != request.session_id {
            return Err(CoreError::InvalidInput(
                "rewind source belongs to another Session".into(),
            ));
        }
        let owner = source
            .message_checkpoints
            .values()
            .find(|point| point.turn_id == request.before_turn_id)
            .map(|point| point.source_thread_id.clone())
            .unwrap_or_else(|| source.thread_id.clone());
        let events = self.source_history(&source, &owner).await?;
        let boundary = events.iter().find(|event| matches!(&event.event, ThreadEvent::TurnAccepted { turn_id, .. } if turn_id == &request.before_turn_id))
            .ok_or_else(|| CoreError::NotFound(request.before_turn_id.to_string()))?.sequence;
        let prefix = ash_history::HistoryPrefix {
            events: events
                .into_iter()
                .take_while(|event| event.sequence < boundary)
                .collect(),
        };
        let reference = prefix.reference().map_err(CoreError::Journal)?;
        self.create_thread_with_history(
            CreateThreadRequest {
                agent_id: source.agent_id.clone(),
                origin: ThreadOrigin::Rewind {
                    parent_thread_id: source.thread_id.clone(),
                    before_turn_id: request.before_turn_id,
                },
                agent: source.agent_configuration().cloned(),
                session_id: request.session_id,
                thread_id: request.thread_id.clone(),
                title: request.title,
                execution_target: source.execution_target.clone(),
            },
            source.access,
            vec![ThreadEvent::HistoryPrefixBound {
                thread_id: request.thread_id,
                prefix: reference,
            }],
            vec![prefix],
        )
        .await
    }

    /// Creates a branch or an independent Session root from one exact history point.
    ///
    /// The source prefix is replayed from durable events so Session saga recovery cannot import
    /// parent updates committed after the recorded fork sequence.
    pub async fn create_forked_thread(
        &self,
        request: CreateForkedThreadRequest,
    ) -> Result<ThreadSnapshot, CoreError> {
        let origin = fork_origin(&request.source_thread_id, request.source_sequence, false);
        self.create_forked_thread_with_agent(request, origin, None, None)
            .await
    }

    async fn create_forked_thread_with_agent(
        &self,
        request: CreateForkedThreadRequest,
        origin: ThreadOrigin,
        agent: Option<&ash_protocol::AgentConfiguration>,
        member: Option<&core_api::TeamMemberFork>,
    ) -> Result<ThreadSnapshot, CoreError> {
        let source = self
            .load_snapshot_at_sequence(&request.source_thread_id, request.source_sequence)
            .await?;
        if source.session_id != request.session_id
            && request.thread_id.as_str() != request.session_id.as_str()
        {
            return Err(CoreError::InvalidInput(
                "cross-Session history copy must create a Session root".into(),
            ));
        }
        let prefix = ash_history::HistoryPrefix {
            events: self
                .store
                .load(&request.source_thread_id)
                .await?
                .into_iter()
                .take_while(|event| event.sequence <= request.source_sequence)
                .collect(),
        };
        let reference = prefix.reference().map_err(CoreError::Journal)?;
        self.create_thread_with_history(
            CreateThreadRequest {
                agent_id: if let Some(member) = member {
                    self.select_agent_id(Some(&member.agent_id), &request.thread_id)
                        .await?
                } else if agent.is_some() {
                    self.select_agent_id(None, &request.thread_id).await?
                } else {
                    source.agent_id.clone()
                },
                origin,
                agent: match member {
                    Some(member) => member.agent.clone(),
                    None => agent.or_else(|| source.agent_configuration()).cloned(),
                },
                session_id: request.session_id,
                thread_id: request.thread_id.clone(),
                title: request.title,
                execution_target: source.execution_target.clone(),
            },
            source.access,
            vec![ThreadEvent::HistoryPrefixBound {
                thread_id: request.thread_id,
                prefix: reference,
            }],
            vec![prefix],
        )
        .await
    }
    async fn require_execution_target(&self, thread_id: &ThreadId) -> Result<(), CoreError> {
        self.store
            .execution_binding(thread_id)
            .await?
            .require_bound()?;
        Ok(())
    }

    pub async fn start_turn(
        &self,
        thread_id: &ThreadId,
        request: StartTurnRequest,
    ) -> Result<StartTurnResult, CoreError> {
        self.start_turn_in_directory(thread_id, request, None).await
    }

    /// Accepts a Turn with the host's effective checkout while leaving the Thread's route intact.
    pub async fn start_turn_in_directory(
        &self,
        thread_id: &ThreadId,
        request: StartTurnRequest,
        directory: Option<ash_protocol::SessionExecutionTarget>,
    ) -> Result<StartTurnResult, CoreError> {
        self.start_turn_with_model_routing(thread_id, request, directory, None)
            .await
    }

    /// Persists the host's automatic model decision in the same receipt as Turn acceptance.
    pub async fn start_turn_with_model_routing(
        &self,
        thread_id: &ThreadId,
        request: StartTurnRequest,
        directory: Option<ash_protocol::SessionExecutionTarget>,
        model_routing: Option<ash_protocol::TurnModelRouting>,
    ) -> Result<StartTurnResult, CoreError> {
        self.start_turn_with_admission(thread_id, request, directory, model_routing, None)
            .await
    }

    /// Commits an optional durable authorization precondition with Turn acceptance.
    /// No authority lock or transaction survives this call into backend dispatch.
    pub async fn start_turn_with_admission(
        &self,
        thread_id: &ThreadId,
        mut request: StartTurnRequest,
        directory: Option<ash_protocol::SessionExecutionTarget>,
        model_routing: Option<ash_protocol::TurnModelRouting>,
        precondition: Option<&ash_thread_store::ThreadEventPrecondition>,
    ) -> Result<StartTurnResult, CoreError> {
        self.require_execution_target(thread_id).await?;
        validate_command_id(&request.command_id)?;
        request
            .context_policy
            .validate()
            .map_err(|message| CoreError::InvalidInput(message.into()))?;
        if matches!(
            request.kind,
            TurnKind::Shell | TurnKind::Tool | TurnKind::ContextCompaction
        ) {
            return Err(CoreError::InvalidInput(
                "independent actions require their owning Core command".into(),
            ));
        }
        request.advisor = resolve_turn_advisor(
            request.advisor,
            request.model.as_ref(),
            request.reasoning_effort,
        )?;
        if request.kind == ash_protocol::TurnKind::Advisor && request.advisor.is_none() {
            return Err(CoreError::InvalidInput("advisor is off".into()));
        }
        validate_policy_revision(&request.policy_revision)?;
        if let Some(selection) = user_input::tool_selection(&request.input)? {
            let profile = request.tool_profile.as_mut().ok_or_else(|| {
                CoreError::InvalidInput("Tool selection requires a frozen tool profile".into())
            })?;
            profile.requested = Some(ash_protocol::RequestedToolScope {
                deep_search: selection.deep_search,
                allowed: selection.allowed.map(<[_]>::to_vec),
                artifact: selection.artifact.cloned(),
            });
            profile.disabled_tools = selection.disabled.to_vec();
            if let Some(allowed) = selection.allowed {
                match &mut profile.allowed_tools {
                    Some(ceiling) => ceiling.retain(|name| allowed.contains(name)),
                    None => profile.allowed_tools = Some(allowed.to_vec()),
                }
            }
            crate::tool_profile::validate_tool_profile_snapshot(profile)
                .map_err(CoreError::InvalidInput)?;
        }
        request
            .instructions
            .validate()
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        if request
            .instructions
            .model_guidance()
            .is_some_and(|guidance| guidance.model() != request.model.as_ref())
        {
            return Err(CoreError::InvalidInput(
                "Model guidance does not match the Turn model".into(),
            ));
        }
        let normalized_input =
            user_input::normalize_attachments(&request.input, &self.attachments).await?;
        let thread = self.read_thread(thread_id).await?;
        let session_id = thread.session_id.clone();
        let agent_skill_ceiling = thread
            .agent_configuration()
            .map(|agent| agent.capability_scope.skills.clone());
        if let Some(existing) = thread
            .commands
            .into_iter()
            .find(|existing| existing.receipt.command_id == request.command_id)
        {
            let ThreadCommand::StartTurn {
                kind,
                instructions,
                model,
                model_routing: accepted_routing,
                reasoning_effort,
                activated_skills,
                host_activated_skills,
                approval_mode,
                tool_mode,
                tool_profile,
                input,
                ..
            } = &existing.receipt.command
            else {
                return Err(CoreError::CommandConflict);
            };
            if kind != &request.kind
                || instructions.as_ref() != Some(&request.instructions)
                || model != &request.model
                || accepted_routing.is_some() != model_routing.is_some()
                || reasoning_effort != &request.reasoning_effort
                || replay_host_activations(host_activated_skills.as_deref(), activated_skills)
                    != request.activated_skills
                || approval_mode != &request.approval_mode
                || tool_mode != &request.tool_mode
                || tool_profile.as_deref() != request.tool_profile.as_ref()
                || input != &normalized_input
            {
                return Err(CoreError::CommandConflict);
            }
            let ThreadCommandResult::TurnAccepted { turn_id } = existing.result else {
                return Err(CoreError::Journal(
                    "start-Turn command has an invalid result".into(),
                ));
            };
            return Ok(StartTurnResult {
                turn_id,
                sequence: existing.response_sequence,
                disposition: StartTurnDisposition::Replayed,
            });
        }
        let is_review = request.kind == TurnKind::Review;
        // Review uses the dedicated host-selected role, while ordinary Turns
        // remain limited by their Thread's frozen Agent configuration.
        if !is_review
            && request.activated_skills.iter().any(|activation| {
                !skill_is_within_ceiling(agent_skill_ceiling.as_deref(), activation)
            })
        {
            return Err(CoreError::InvalidInput(
                "Agent Turn cannot expand its frozen Skill capability ceiling".into(),
            ));
        }
        let mut activated_skills = request.activated_skills.clone();
        let extensions = {
            let registries = self
                .extensions
                .read()
                .map_err(|_| CoreError::Journal("extension registry lock poisoned".into()))?;
            registries
                .sessions
                .get(&session_id)
                .unwrap_or(&registries.fallback)
                .clone()
        };
        let contributed_activations = if is_review {
            Vec::new()
        } else {
            extensions
                .contribute_skill_activations(
                    ash_extension_api::SkillActivationContext::for_session(
                        &session_id,
                        &normalized_input,
                    ),
                )
                .await
                .map_err(|error| CoreError::InvalidInput(error.to_string()))?
        };
        for activation in contributed_activations {
            if !skill_is_within_ceiling(agent_skill_ceiling.as_deref(), &activation) {
                if activation.reason == SkillActivationReason::Automatic {
                    continue;
                }
                return Err(CoreError::InvalidInput(format!(
                    "Agent Turn cannot activate Skill '{}:{}' outside its frozen capability ceiling",
                    activation.id.source, activation.id.name
                )));
            }
            if let Some(existing) = activated_skills
                .iter()
                .find(|existing| existing.id == activation.id)
            {
                if existing.content_digest == activation.content_digest
                    && existing.catalog_generation == activation.catalog_generation
                {
                    continue;
                }
                return Err(CoreError::InvalidInput(format!(
                    "Skill '{}:{}' resolved to conflicting frozen activations",
                    activation.id.source, activation.id.name
                )));
            }
            activated_skills.push(activation);
        }
        let resolved_input = user_input::resolve_chat_references(self, &normalized_input).await;
        let validated_input = user_input::validate(&resolved_input, &activated_skills)?;
        let command = ThreadCommand::StartTurn {
            context_policy: request.context_policy.clone(),
            kind: request.kind,

            instructions: Some(request.instructions.clone()),
            model: request.model.clone(),
            model_routing,
            reasoning_effort: request.reasoning_effort,
            advisor: request.advisor.clone(),
            activated_skills: activated_skills.clone(),
            host_activated_skills: Some(request.activated_skills.clone()),
            approval_mode: request.approval_mode,
            tool_mode: request.tool_mode,
            tool_profile: request.tool_profile.clone().map(Box::new),
            input: normalized_input.clone(),
        };
        self.mutate_thread(thread_id, async |snapshot| {
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|existing| existing.receipt.command_id == request.command_id)
            {
                if existing.receipt.command != command {
                    return Err(CoreError::CommandConflict);
                }
                let ThreadCommandResult::TurnAccepted { turn_id } = &existing.result else {
                    return Err(CoreError::Journal(
                        "start-Turn command has an invalid result".into(),
                    ));
                };
                return Ok(StartTurnResult {
                    turn_id: turn_id.clone(),
                    sequence: existing.response_sequence,
                    disposition: StartTurnDisposition::Replayed,
                });
            }
            // A recap written after the client read the last Turn changes only catalog text.
            let only_recap_changed = matches!(
                (request.expected_sequence, &snapshot.recap),
                (SequenceExpectation::Exact(expected), Some(recap))
                    if recap.sequence == snapshot.sequence && expected.checked_add(1) == Some(snapshot.sequence)
            );
            if !only_recap_changed {
                validate_thread_expectation(request.expected_sequence, snapshot.sequence)?;
            }
            let turn_id =
                TurnId::new(self.next_identifier("turn")).expect("generated Turn ID is non-empty");
            let input_items =
                user_input::thread_items(&validated_input, &turn_id, &request.command_id, || {
                    ItemId::new(self.next_identifier("item"))
                        .expect("generated Item ID is non-empty")
                });
            let mut events = Vec::with_capacity(input_items.len() + 2);
            events.push(ThreadEvent::TurnAccepted {
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                kind: request.kind,

                instructions: Some(request.instructions.clone()),
                directory: directory.or_else(|| snapshot.execution_target.clone()),
                policy_revision: request.policy_revision.clone(),
                approval_mode: request.approval_mode,
                tool_mode: request.tool_mode,
                activated_skills: activated_skills.clone(),
                model: request.model.clone(),
                reasoning_effort: request.reasoning_effort,
                advisor: request.advisor.clone(),
                tool_profile: request.tool_profile.clone(),
            });
            events.extend(
                input_items
                    .into_iter()
                    .map(|item| ThreadEvent::ItemCompleted {
                        checkpoint_after_sequence: None,
                        workspace_checkpoint: None,
                        thread_id: thread_id.clone(),
                        turn_id: turn_id.clone(),
                        item,
                    }),
            );
            events.push(ThreadEvent::TurnStarted {
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
            });
            let (next_snapshot, batch) = self.project_batch(
                Some(snapshot.clone()),
                &snapshot.thread_id,
                events,
                BatchCommand::AtEvent {
                    index: 0,
                    receipt: ThreadCommandReceipt {
                        command_id: request.command_id,
                        command,
                    },
                },
            ).await?;
            self.commit_batch_with_precondition(&batch, precondition).await?;
            *snapshot = next_snapshot;
            Ok(StartTurnResult {
                turn_id,
                sequence: snapshot.sequence,
                disposition: StartTurnDisposition::Created,
            })
        }).await
    }

    /// Starts one durable no-input continuation for the active Goal, if the Thread is idle.
    ///
    /// The mutation is guarded by the same per-Thread gate as ordinary Turns. This makes the
    /// completion-to-continuation boundary safe when a user command, recovery pass, or another
    /// executor observes the same completed Turn concurrently.
    pub async fn start_goal_turn(
        &self,
        thread_id: &ThreadId,
        request: StartGoalTurnRequest,
    ) -> Result<Option<StartTurnResult>, CoreError> {
        self.start_continuation(thread_id, request, None).await
    }

    async fn start_continuation(
        &self,
        thread_id: &ThreadId,
        mut request: StartGoalTurnRequest,
        restart: Option<(u64, &crate::TurnSnapshot)>,
    ) -> Result<Option<StartTurnResult>, CoreError> {
        let previous = restart.map(|(_, turn)| turn);
        let skills = previous
            .map(|turn| turn.activated_skills.clone())
            .unwrap_or_default();
        let selections = skills
            .iter()
            .filter(|skill| skill.reason == SkillActivationReason::Explicit)
            .map(|skill| UserInput::Skill {
                skill: ash_protocol::SkillRef::pinned(
                    skill.id.clone(),
                    skill.content_digest.clone(),
                ),
            })
            .collect();
        request
            .context_policy
            .validate()
            .map_err(|message| CoreError::InvalidInput(message.into()))?;
        validate_command_id(&request.command_id)?;
        validate_policy_revision(&request.policy_revision)?;
        request
            .instructions
            .validate()
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        request.advisor = resolve_turn_advisor(
            request.advisor,
            request.model.as_ref(),
            request.reasoning_effort,
        )?;
        let command = ThreadCommand::StartTurn {
            context_policy: request.context_policy.clone(),
            kind: TurnKind::Coding,

            instructions: Some(request.instructions.clone()),
            model: request.model.clone(),
            model_routing: previous.and_then(|turn| turn.model_routing),
            reasoning_effort: request.reasoning_effort,
            advisor: request.advisor.clone(),
            activated_skills: skills.clone(),
            host_activated_skills: Some(
                skills
                    .iter()
                    .filter(|skill| skill.reason == SkillActivationReason::Automatic)
                    .cloned()
                    .collect(),
            ),
            approval_mode: request.approval_mode,
            tool_mode: request.tool_mode,
            tool_profile: request.tool_profile.clone().map(Box::new),
            input: selections,
        };
        self.mutate_thread(thread_id, async |snapshot| {
            let eligible = match restart {
                Some((expected, _)) => snapshot.sequence == expected,
                None => snapshot.goal.as_ref().is_some_and(|goal| {
                    goal.status.is_active()
                        && goal
                            .token_budget
                            .is_none_or(|budget| goal.tokens_used < budget)
                }),
            };
            if !eligible
                || snapshot
                    .hook_runs
                    .iter()
                    .any(|run| run.status == ash_protocol::HookRunStatus::Running)
                || snapshot.has_active_turn()
            {
                return Ok(None);
            }
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|existing| existing.receipt.command_id == request.command_id)
            {
                if existing.receipt.command != command {
                    return Err(CoreError::CommandConflict);
                }
                let ThreadCommandResult::TurnAccepted { turn_id } = &existing.result else {
                    return Err(CoreError::Journal(
                        "Continuation command has an invalid result".into(),
                    ));
                };
                return Ok(Some(StartTurnResult {
                    turn_id: turn_id.clone(),
                    sequence: existing.response_sequence,
                    disposition: StartTurnDisposition::Replayed,
                }));
            }

            let turn_id =
                TurnId::new(self.next_identifier("turn")).expect("generated Turn ID is non-empty");
            let (next_snapshot, batch) = self
                .project_batch(
                    Some(snapshot.clone()),
                    &snapshot.thread_id,
                    vec![
                        ThreadEvent::TurnAccepted {
                            thread_id: thread_id.clone(),
                            turn_id: turn_id.clone(),
                            kind: TurnKind::Coding,

                            instructions: Some(request.instructions.clone()),
                            directory: previous.and_then(|turn| turn.directory.clone()),
                            policy_revision: request.policy_revision.clone(),
                            approval_mode: request.approval_mode,
                            tool_mode: request.tool_mode,
                            activated_skills: skills.clone(),
                            model: request.model.clone(),
                            reasoning_effort: request.reasoning_effort,
                            advisor: request.advisor.clone(),
                            tool_profile: request.tool_profile.clone(),
                        },
                        ThreadEvent::TurnStarted {
                            thread_id: thread_id.clone(),
                            turn_id: turn_id.clone(),
                        },
                    ],
                    BatchCommand::AtEvent {
                        index: 0,
                        receipt: ThreadCommandReceipt {
                            command_id: request.command_id,
                            command,
                        },
                    },
                )
                .await?;
            self.commit_batch(&batch).await?;
            *snapshot = next_snapshot;
            Ok(Some(StartTurnResult {
                turn_id,
                sequence: snapshot.sequence,
                disposition: StartTurnDisposition::Created,
            }))
        })
        .await
    }

    /// Changes future Turn consultations while preserving the active Turn's frozen selection.
    /// Appends one migration record for each affected Thread. Current catalog rows keep
    /// unaffected histories unloaded; older rows are backfilled without changing their events.
    /// The caller owns the reviewed identity mapping; Core preserves immutable call history.
    pub async fn migrate_model_providers(
        &self,
        providers: &BTreeMap<ash_protocol::ProviderId, ash_protocol::ProviderId>,
    ) -> Result<(), CoreError> {
        if providers.is_empty() {
            return Ok(());
        }
        for record in self.list_thread_catalog().await? {
            if record
                .resumable_model_providers
                .as_ref()
                .is_some_and(|ids| !ids.iter().any(|provider| providers.contains_key(provider)))
            {
                continue;
            }
            self.mutate_thread(&record.thread.thread_id, async |snapshot| {
                if crate::thread_reducer::resumable_model_providers(snapshot)
                    .iter()
                    .any(|provider| providers.contains_key(provider))
                {
                    self.record_batch(
                        snapshot,
                        vec![ThreadEvent::ModelProvidersMigrated {
                            thread_id: record.thread.thread_id.clone(),
                            providers: providers.clone(),
                        }],
                    )
                    .await?;
                } else if record.resumable_model_providers.is_none() {
                    self.store
                        .backfill_catalog(&thread_catalog_record(snapshot))
                        .await?;
                }
                Ok(())
            })
            .await?;
        }
        Ok(())
    }

    /// Renames the existing aggregate without changing its identity or conversation history.
    pub async fn rename_thread(
        &self,
        thread_id: &ThreadId,
        command_id: CommandId,
        title: String,
        source: ash_protocol::ThreadTitleSource,
    ) -> Result<u64, CoreError> {
        self.rename_thread_with_initial_turn(thread_id, command_id, title, source, None)
            .await
    }

    pub(crate) async fn rename_thread_with_initial_turn(
        &self,
        thread_id: &ThreadId,
        command_id: CommandId,
        title: String,
        source: ash_protocol::ThreadTitleSource,
        initial_turn: Option<&TurnId>,
    ) -> Result<u64, CoreError> {
        validate_thread_title(&command_id, &title)?;
        if title.chars().count() > 256 {
            return Err(CoreError::InvalidInput(
                "Thread title exceeds 256 characters".into(),
            ));
        }
        let command = ThreadCommand::Rename {
            title: title.clone(),
            source,
        };
        self.mutate_thread(thread_id, async |snapshot| {
            if let Some(entry) = snapshot
                .commands
                .iter()
                .find(|entry| entry.receipt.command_id == command_id)
            {
                return if entry.receipt.command == command {
                    Ok(entry.response_sequence)
                } else {
                    Err(CoreError::CommandConflict)
                };
            }
            if let Some(turn) = initial_turn
                && (!snapshot.title.is_empty()
                    || snapshot.status != ash_protocol::ThreadStatus::Active
                    || crate::thread_title::first_message(snapshot).map(|(id, _)| id) != Some(turn))
            {
                return Err(CoreError::CommandConflict);
            }
            // A late automatic result must not overwrite an explicit name, even when
            // that name happens to equal an earlier automatic title.
            if source == ash_protocol::ThreadTitleSource::Automatic
                && snapshot.commands.iter().any(|entry| {
                    matches!(
                        entry.receipt.command,
                        ThreadCommand::Rename {
                            source: ash_protocol::ThreadTitleSource::Manual,
                            ..
                        }
                    )
                })
            {
                return Err(CoreError::CommandConflict);
            }
            let (next, batch) = self
                .project_batch(
                    Some(snapshot.clone()),
                    thread_id,
                    vec![ThreadEvent::ThreadTitleChanged {
                        thread_id: thread_id.clone(),
                        title,
                        source,
                    }],
                    BatchCommand::AtEvent {
                        index: 0,
                        receipt: ThreadCommandReceipt {
                            command_id,
                            command,
                        },
                    },
                )
                .await?;
            self.commit_batch(&batch).await?;
            *snapshot = next;
            Ok(snapshot.sequence)
        })
        .await
    }

    pub async fn configure_advisor(
        &self,
        thread_id: &ThreadId,
        command_id: CommandId,
        expected_sequence: SequenceExpectation,
        selection: ash_protocol::AdvisorSelection,
    ) -> Result<u64, CoreError> {
        validate_command_id(&command_id)?;
        if let ash_protocol::AdvisorSelection::Model { config } = &selection {
            config
                .validate()
                .map_err(|message| CoreError::InvalidInput(message.into()))?;
        }
        let command = ThreadCommand::ConfigureAdvisor {
            selection: selection.clone(),
        };
        self.mutate_thread(thread_id, async |snapshot| {
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|entry| entry.receipt.command_id == command_id)
            {
                return if existing.receipt.command == command {
                    Ok(existing.response_sequence)
                } else {
                    Err(CoreError::CommandConflict)
                };
            }
            validate_thread_expectation(expected_sequence, snapshot.sequence)?;
            if snapshot.status != ash_protocol::ThreadStatus::Active {
                return Err(CoreError::InvalidInput(
                    "cannot configure an archived Thread".into(),
                ));
            }
            let (next, batch) = self
                .project_batch(
                    Some(snapshot.clone()),
                    thread_id,
                    vec![ThreadEvent::AdvisorConfigured {
                        thread_id: thread_id.clone(),
                        selection,
                    }],
                    BatchCommand::AtEvent {
                        index: 0,
                        receipt: ThreadCommandReceipt {
                            command_id,
                            command,
                        },
                    },
                )
                .await?;
            self.commit_batch(&batch).await?;
            *snapshot = next;
            Ok(snapshot.sequence)
        })
        .await
    }

    pub async fn get_goal(&self, thread_id: &ThreadId) -> Result<Option<ThreadGoal>, CoreError> {
        self.with_thread_snapshot(thread_id, |snapshot| Ok(snapshot.goal.clone()))
            .await
    }

    /// Creates or updates the single Goal owned by a Thread. Explicit client objective and status
    /// submissions are recorded even when the Goal value is unchanged.
    pub(crate) async fn set_goal(
        &self,
        thread_id: &ThreadId,
        request: SetGoalRequest,
    ) -> Result<SetGoalResult, CoreError> {
        self.set_goal_with_source(thread_id, request, GoalWriteSource::Client)
            .await
    }

    /// Updates Goal lifecycle through an Agent tool without adding user authorization evidence.
    pub async fn update_goal_status_from_agent(
        &self,
        thread_id: &ThreadId,
        status: ThreadGoalStatus,
    ) -> Result<ThreadGoal, CoreError> {
        self.set_goal_with_source(
            thread_id,
            SetGoalRequest {
                status: Some(status),
                ..SetGoalRequest::default()
            },
            GoalWriteSource::Agent,
        )
        .await
        .map(|result| result.goal)
    }

    async fn set_goal_with_source(
        &self,
        thread_id: &ThreadId,
        request: SetGoalRequest,
        source: GoalWriteSource,
    ) -> Result<SetGoalResult, CoreError> {
        self.mutate_thread(thread_id, async |snapshot| {
            let Some(current) = snapshot.goal.clone() else {
                let objective = request.objective.clone().ok_or_else(|| {
                    CoreError::InvalidInput("creating a Goal requires an objective".into())
                })?;
                let goal = make_goal(
                    snapshot.thread_id.clone(),
                    self.next_identifier("goal"),
                    objective,
                    request.status.unwrap_or(ThreadGoalStatus::Active),
                    request.token_budget.flatten(),
                    0,
                )?;
                let mut events = vec![ThreadEvent::GoalCreated {
                    thread_id: snapshot.thread_id.clone(),
                    goal: goal.clone(),
                }];
                if source == GoalWriteSource::Client {
                    events.push(ThreadEvent::UserGoalChanged {
                        thread_id: snapshot.thread_id.clone(),
                        change: UserGoalChange::Set {
                            goal_id: goal.goal_id.clone(),
                            objective: request.objective.clone(),
                            status: request.status,
                        },
                    });
                }
                self.record_batch(snapshot, events).await?;
                return Ok(SetGoalResult {
                    goal,
                    changed: true,
                    created: true,
                });
            };

            let goal = make_goal(
                snapshot.thread_id.clone(),
                current.goal_id.clone(),
                request
                    .objective
                    .clone()
                    .unwrap_or_else(|| current.objective.clone()),
                request.status.unwrap_or(current.status),
                request.token_budget.unwrap_or(current.token_budget),
                current.tokens_used,
            )?;
            let user_change = (source == GoalWriteSource::Client
                && (request.objective.is_some() || request.status.is_some()))
            .then(|| ThreadEvent::UserGoalChanged {
                thread_id: snapshot.thread_id.clone(),
                change: UserGoalChange::Set {
                    goal_id: goal.goal_id.clone(),
                    objective: request.objective,
                    status: request.status,
                },
            });
            if goal == current {
                if let Some(event) = user_change {
                    self.record_batch(snapshot, vec![event]).await?;
                }
                return Ok(SetGoalResult {
                    goal,
                    changed: false,
                    created: false,
                });
            }
            let mut events = vec![ThreadEvent::GoalUpdated {
                thread_id: snapshot.thread_id.clone(),
                goal: goal.clone(),
            }];
            if let Some(event) = user_change {
                events.push(event);
            }
            self.record_batch(snapshot, events).await?;
            Ok(SetGoalResult {
                goal,
                changed: true,
                created: false,
            })
        })
        .await
    }

    /// Creates a new Goal, rejecting another unfinished Goal. A completed Goal is cleared and
    /// replaced atomically in the same Thread event batch.
    pub async fn create_goal(
        &self,
        thread_id: &ThreadId,
        objective: String,
        token_budget: Option<u64>,
    ) -> Result<ThreadGoal, CoreError> {
        self.mutate_thread(thread_id, async |snapshot| {
            if let Some(current) = snapshot.goal.as_ref()
                && !current.status.is_complete()
            {
                return Err(CoreError::InvalidInput(
                    "Thread already has an unfinished Goal".into(),
                ));
            }
            let goal = make_goal(
                snapshot.thread_id.clone(),
                self.next_identifier("goal"),
                objective,
                ThreadGoalStatus::Active,
                token_budget,
                0,
            )?;
            let mut events = Vec::with_capacity(2);
            if let Some(current) = snapshot.goal.as_ref() {
                events.push(ThreadEvent::GoalCleared {
                    thread_id: snapshot.thread_id.clone(),
                    goal_id: current.goal_id.clone(),
                });
            }
            events.push(ThreadEvent::GoalCreated {
                thread_id: snapshot.thread_id.clone(),
                goal: goal.clone(),
            });
            self.record_batch(snapshot, events).await?;
            Ok(goal)
        })
        .await
    }

    /// Creates a Goal from the exact Turn that invoked the tool.
    pub async fn create_goal_from_tool(
        &self,
        identity: &crate::ToolExecutionIdentity,
        objective: String,
        token_budget: Option<u64>,
    ) -> Result<ThreadGoal, CoreError> {
        let goal = self
            .create_goal(identity.thread_id(), objective, token_budget)
            .await?;
        self.observe_goal_creation(async || identity.reasoning_effort())
            .await;
        Ok(goal)
    }

    /// Installs the host meter once for a Thread store shared by multiple connections.
    pub fn bind_goal_creation_observer(
        &self,
        observer: impl Fn(Option<ash_protocol::ReasoningEffort>) + Send + Sync + 'static,
    ) {
        self.goal_creation_observer
            .get_or_init(|| Box::new(observer));
    }

    pub(crate) async fn observe_goal_creation(
        &self,
        effort: impl AsyncFnOnce() -> Option<ash_protocol::ReasoningEffort>,
    ) {
        if let Some(observer) = self.goal_creation_observer.get() {
            observer(effort().await);
        }
    }

    pub(crate) async fn clear_goal(&self, thread_id: &ThreadId) -> Result<bool, CoreError> {
        self.mutate_thread(thread_id, async |snapshot| {
            let Some(goal_id) = snapshot.goal.as_ref().map(|goal| goal.goal_id.clone()) else {
                return Ok(false);
            };
            self.record_batch(
                snapshot,
                vec![
                    ThreadEvent::GoalCleared {
                        thread_id: snapshot.thread_id.clone(),
                        goal_id: goal_id.clone(),
                    },
                    ThreadEvent::UserGoalChanged {
                        thread_id: snapshot.thread_id.clone(),
                        change: UserGoalChange::Clear { goal_id },
                    },
                ],
            )
            .await?;
            Ok(true)
        })
        .await
    }

    pub async fn start_context_compaction(
        &self,
        thread_id: &ThreadId,
        request: StartContextCompactionRequest,
    ) -> Result<StartTurnResult, CoreError> {
        self.require_execution_target(thread_id).await?;
        const MAX_RETENTION_PROMPT_BYTES: usize = 8 * 1024;

        validate_command_id(&request.command_id)?;
        validate_policy_revision(&request.policy_revision)?;
        let retention_prompt = request
            .retention_prompt
            .as_deref()
            .map(str::trim)
            .filter(|prompt| !prompt.is_empty())
            .map(str::to_owned);
        if retention_prompt
            .as_ref()
            .is_some_and(|prompt| prompt.len() > MAX_RETENTION_PROMPT_BYTES)
        {
            return Err(CoreError::InvalidInput(format!(
                "context compaction retention prompt exceeds {MAX_RETENTION_PROMPT_BYTES} bytes"
            )));
        }
        let command = ThreadCommand::CompactContext {
            model: request.model.clone(),
            retention_prompt: retention_prompt.clone(),
        };
        self.mutate_thread(thread_id, async |snapshot| {
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|existing| existing.receipt.command_id == request.command_id)
            {
                if existing.receipt.command != command {
                    return Err(CoreError::CommandConflict);
                }
                let ThreadCommandResult::TurnAccepted { turn_id } = &existing.result else {
                    return Err(CoreError::Journal(
                        "context compaction command has an invalid result".into(),
                    ));
                };
                return Ok(StartTurnResult {
                    turn_id: turn_id.clone(),
                    sequence: existing.response_sequence,
                    disposition: StartTurnDisposition::Replayed,
                });
            }
            validate_thread_expectation(request.expected_sequence, snapshot.sequence)?;
            if snapshot.turns.iter().any(|turn| {
                !matches!(
                    turn.status,
                    ash_protocol::TurnStatus::Completed
                        | ash_protocol::TurnStatus::Failed
                        | ash_protocol::TurnStatus::Interrupted
                )
            }) {
                return Err(CoreError::InvalidInput(
                    "manual context compaction requires every existing Turn to be terminal".into(),
                ));
            }
            let turn_id =
                TurnId::new(self.next_identifier("turn")).expect("generated Turn ID is non-empty");
            let events = vec![
                ThreadEvent::TurnAccepted {
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                    kind: TurnKind::ContextCompaction,
                    instructions: request
                        .compact_guidance
                        .map(|asset| {
                            ash_protocol::TurnInstructions::new(
                                asset.owner,
                                asset.id,
                                asset.revision,
                                asset.body,
                            )
                        })
                        .transpose()
                        .map_err(|err| CoreError::InvalidInput(err.to_string()))?,
                    directory: None,
                    policy_revision: request.policy_revision.clone(),
                    approval_mode: ApprovalMode::Manual,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    activated_skills: Vec::new(),
                    model: request.model.clone(),
                    reasoning_effort: None,
                    advisor: None,
                    tool_profile: None,
                },
                ThreadEvent::TurnStarted {
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                },
            ];
            let (next_snapshot, batch) = self
                .project_batch(
                    Some(snapshot.clone()),
                    &snapshot.thread_id,
                    events,
                    BatchCommand::AtEvent {
                        index: 0,
                        receipt: ThreadCommandReceipt {
                            command_id: request.command_id,
                            command,
                        },
                    },
                )
                .await?;
            self.commit_batch(&batch).await?;
            *snapshot = next_snapshot;
            Ok(StartTurnResult {
                turn_id,
                sequence: snapshot.sequence,
                disposition: StartTurnDisposition::Created,
            })
        })
        .await
    }

    pub async fn start_shell_turn(
        &self,
        thread_id: &ThreadId,
        request: StartShellTurnRequest,
    ) -> Result<StartTurnResult, CoreError> {
        self.require_execution_target(thread_id).await?;
        validate_command_id(&request.command_id)?;
        validate_policy_revision(&request.policy_revision)?;
        let command_text = request.invocation.command.trim();
        if command_text.is_empty() {
            return Err(CoreError::InvalidInput(
                "Shell Turn command must not be empty".into(),
            ));
        }
        if request.invocation.program.trim().is_empty() {
            return Err(CoreError::InvalidInput(
                "Shell Turn program must not be empty".into(),
            ));
        }
        if request.invocation.arguments.is_empty() {
            return Err(CoreError::InvalidInput(
                "Shell Turn arguments must contain the command invocation".into(),
            ));
        }
        if request.invocation.working_directory.trim().is_empty() {
            return Err(CoreError::InvalidInput(
                "Shell Turn working directory must not be empty".into(),
            ));
        }
        let command = ThreadCommand::StartShellTurn {
            command: request.invocation.command.clone(),
            approval_mode: request.approval_mode,
        };
        let call = ash_protocol::ToolCall {
            id: request.tool_call_id,
            name: ToolName::new("shell-command").expect("built-in shell-command name is valid"),
            arguments: serde_json::json!({ "program": request.invocation.program, "arguments": request.invocation.arguments, "working_directory": request.invocation.working_directory }),
        };
        self.start_model_free_turn(
            thread_id,
            StartToolTurnRequest {
                command_id: request.command_id,
                expected_sequence: request.expected_sequence,
                policy_revision: request.policy_revision,
                approval_mode: request.approval_mode,
                call,
                binding: request.binding,
            },
            command,
            TurnKind::Shell,
        )
        .await
    }

    pub async fn start_tool_turn(
        &self,
        thread_id: &ThreadId,
        request: StartToolTurnRequest,
    ) -> Result<StartTurnResult, CoreError> {
        self.require_execution_target(thread_id).await?;
        validate_command_id(&request.command_id)?;
        validate_policy_revision(&request.policy_revision)?;
        let command = ThreadCommand::StartToolTurn {
            tool_call_id: request.call.id.clone(),
            name: request.call.name.clone(),
            arguments_json: serde_json::to_string(&request.call.arguments)
                .map_err(|error| CoreError::InvalidInput(error.to_string()))?,
            approval_mode: request.approval_mode,
        };
        self.start_model_free_turn(thread_id, request, command, TurnKind::Tool)
            .await
    }

    async fn start_model_free_turn(
        &self,
        thread_id: &ThreadId,
        request: StartToolTurnRequest,
        command: ThreadCommand,
        kind: TurnKind,
    ) -> Result<StartTurnResult, CoreError> {
        self.mutate_thread(thread_id, async |snapshot| {
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|existing| existing.receipt.command_id == request.command_id)
            {
                if existing.receipt.command != command {
                    return Err(CoreError::CommandConflict);
                }
                let ThreadCommandResult::TurnAccepted { turn_id } = &existing.result else {
                    return Err(CoreError::Journal(
                        "model-free Tool Turn command has an invalid result".into(),
                    ));
                };
                return Ok(StartTurnResult {
                    turn_id: turn_id.clone(),
                    sequence: existing.response_sequence,
                    disposition: StartTurnDisposition::Replayed,
                });
            }
            validate_thread_expectation(request.expected_sequence, snapshot.sequence)?;
            let turn_id =
                TurnId::new(self.next_identifier("turn")).expect("generated Turn ID is non-empty");
            let tool_call = ThreadItem::ToolCall {
                item_id: ItemId::new(self.next_identifier("item"))
                    .expect("generated Item ID is non-empty"),
                turn_id: turn_id.clone(),
                tool_call_id: request.call.id.clone(),
                name: request.call.name.clone(),
                arguments_json: serde_json::to_string(&request.call.arguments)
                    .map_err(|error| CoreError::InvalidInput(error.to_string()))?,
                binding: Some(request.binding.clone()),
            };
            let events = vec![
                ThreadEvent::TurnAccepted {
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                    kind,

                    instructions: None,
                    directory: None,
                    policy_revision: request.policy_revision.clone(),
                    approval_mode: request.approval_mode,
                    tool_mode: ash_protocol::ToolMode::Direct,
                    activated_skills: Vec::new(),
                    model: None,
                    reasoning_effort: None,
                    advisor: None,
                    tool_profile: None,
                },
                ThreadEvent::ItemCompleted {
                    checkpoint_after_sequence: None,
                    workspace_checkpoint: None,
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                    item: tool_call,
                },
                ThreadEvent::TurnStarted {
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                },
            ];
            let (next_snapshot, batch) = self
                .project_batch(
                    Some(snapshot.clone()),
                    &snapshot.thread_id,
                    events,
                    BatchCommand::AtEvent {
                        index: 0,
                        receipt: ThreadCommandReceipt {
                            command_id: request.command_id,
                            command,
                        },
                    },
                )
                .await?;
            self.commit_batch(&batch).await?;
            *snapshot = next_snapshot;
            Ok(StartTurnResult {
                turn_id,
                sequence: snapshot.sequence,
                disposition: StartTurnDisposition::Created,
            })
        })
        .await
    }

    /// Reads only the normal Core Turn that accepted one authorized voice task context.
    pub async fn read_voice_task_progress(
        &self,
        thread_id: &ThreadId,
        command_id: &CommandId,
        transcript: &str,
    ) -> Result<Option<(TurnId, TurnStatus, Option<String>)>, CoreError> {
        self.with_thread_snapshot(thread_id, |snapshot| {
            let turn_id = snapshot.items.iter().rev().find_map(|item| match item {
                ThreadItem::UserContext {
                    turn_id,
                    client_id: Some(id),
                    content,
                    ..
                } if id == command_id && content == transcript => Some(turn_id),
                _ => None,
            });
            let Some(turn_id) = turn_id else {
                return Ok(None);
            };
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| &turn.turn_id == turn_id)
                .ok_or_else(|| {
                    CoreError::Journal("Voice task context has no execution Turn".into())
                })?;
            let summary = snapshot
                .items
                .iter()
                .rev()
                .find_map(|item| match item {
                    ThreadItem::AgentMessage {
                        turn_id: owner,
                        text,
                        ..
                    } if owner == turn_id => Some(text),
                    _ => None,
                })
                .map(|text| take_bytes_at_char_boundary(text, 500).to_owned());
            Ok(Some((turn_id.clone(), turn.status, summary)))
        })
        .await
    }

    /// Reads transcript metadata from the exact journal boundary of the supplied history page.
    pub async fn read_transcript_metadata(
        &self,
        thread: &ash_protocol::Thread,
    ) -> Result<core_api::ThreadTranscriptMetadata, CoreError> {
        if let Some(slot) = self.loaded_threads.existing_slot(&thread.thread_id)? {
            let loaded = slot
                .loaded
                .lock()
                .map_err(|_| CoreError::Journal("loaded Thread state lock poisoned".into()))?;
            if let Some(current) = loaded
                .as_ref()
                .filter(|state| state.snapshot.sequence == thread.sequence)
            {
                return Ok(current.snapshot.transcript_metadata(thread));
            }
        }
        Ok(self
            .load_snapshot_at_sequence(&thread.thread_id, thread.sequence)
            .await?
            .transcript_metadata(thread))
    }

    /// Commits speech without acquiring an execution Turn or modifying its accepted inputs.
    pub async fn record_voice_transcript(
        &self,
        thread_id: &ThreadId,
        request: RecordVoiceTranscriptRequest,
    ) -> Result<RecordVoiceTranscriptResult, CoreError> {
        const MAX_DELTA_BYTES: usize = 16 * 1024;
        const MAX_SPAN_BYTES: usize = 64 * 1024;
        if request.voice_session_id.is_empty()
            || request.voice_session_id.len() > 128
            || request.voice_session_id.chars().any(char::is_control)
            || request.media_epoch == 0
            || request.text.is_empty()
            || request.text.len() > MAX_DELTA_BYTES
            || request.end_ms < request.start_ms
        {
            return Err(CoreError::InvalidInput(
                "Invalid voice transcript delta".into(),
            ));
        }
        self.mutate_thread(thread_id, async |snapshot| {
            if snapshot.status == ash_protocol::ThreadStatus::Archived {
                return Err(CoreError::InvalidInput("Voice target is archived".into()));
            }
            let previous = snapshot.voice_transcripts.last().filter(|entry| {
                entry.voice_session_id == request.voice_session_id
                    && entry.media_epoch == request.media_epoch
                    && entry.speaker == request.speaker
                    && entry.after_item_id
                        == snapshot.items.last().map(|item| item.item_id().clone())
                    && entry.text.len() + request.text.len() <= MAX_SPAN_BYTES
                    && entry.end_ms <= request.end_ms
            });
            let transcript = if let Some(previous) = previous {
                let mut transcript = previous.clone();
                transcript.text.push_str(&request.text);
                transcript.end_ms = request.end_ms;
                transcript
            } else {
                ash_protocol::VoiceTranscript {
                    item_id: ItemId::new(self.next_identifier("voice"))
                        .expect("generated voice Item ID is non-empty"),
                    voice_session_id: request.voice_session_id.clone(),
                    media_epoch: request.media_epoch,
                    speaker: request.speaker,
                    text: request.text.clone(),
                    start_ms: request.start_ms,
                    end_ms: request.end_ms,
                    after_item_id: snapshot.items.last().map(|item| item.item_id().clone()),
                }
            };
            self.record_batch(
                snapshot,
                vec![ThreadEvent::VoiceTranscriptRecorded {
                    thread_id: thread_id.clone(),
                    transcript: transcript.clone(),
                }],
            )
            .await?;
            Ok(RecordVoiceTranscriptResult {
                sequence: snapshot.sequence,
                transcript,
            })
        })
        .await
    }

    /// Reads the canonical result of a completed model-free Tool Turn without copying its history.
    pub async fn completed_tool_result(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        call_id: &ToolCallId,
    ) -> Result<Option<ThreadItem>, CoreError> {
        self.with_thread_snapshot(thread_id, |snapshot| {
            let turn = snapshot.turns.iter().find(|turn| &turn.turn_id == turn_id).ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            match turn.status {
                TurnStatus::Completed => snapshot.items.iter().find(|item| matches!(item, ThreadItem::ToolResult { tool_call_id, turn_id: owner, .. } if tool_call_id == call_id && owner == turn_id)).cloned().map(Some).ok_or_else(|| CoreError::Journal("completed Tool Turn has no result".into())),
                TurnStatus::Failed => Err(CoreError::Execution("Tool Turn failed".into())),
                TurnStatus::Interrupted => Err(CoreError::Cancelled("Tool Turn interrupted".into())),
                TurnStatus::Created | TurnStatus::Running | TurnStatus::WaitingForApproval | TurnStatus::WaitingForUserInput | TurnStatus::WaitingForCapability | TurnStatus::Cancelling => Ok(None),
            }
        }).await
    }

    pub async fn complete_turn(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        output: String,
    ) -> Result<CompletedTurn, CoreError> {
        self.complete_turn_with_agent_message(
            thread_id,
            turn_id,
            ItemId::new(self.next_identifier("item")).expect("generated Item ID is non-empty"),
            output,
        )
        .await
    }

    /// Persists a request that pauses the running Turn until a matching response or cancellation.
    ///
    /// This is an execution action rather than a user command: the Agent loop creates the request,
    /// while a client response is accepted through `resolve_turn_interaction`.
    pub async fn request_turn_interaction(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request: RequestTurnInteraction,
    ) -> Result<RequestedTurnInteraction, CoreError> {
        self.request_turn_interaction_on_path(thread_id, turn_id, request, None)
            .await
    }

    pub(crate) async fn request_turn_interaction_on_path(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request: RequestTurnInteraction,
        path: Option<&CriticalPath>,
    ) -> Result<RequestedTurnInteraction, CoreError> {
        let milestones = self.turn_milestones(thread_id, turn_id);
        validate_request_id(&request.request_id)?;
        validate_agent_request(&request.request).map_err(CoreError::InvalidInput)?;
        let interaction = TurnInteraction {
            request_id: request.request_id,
            item_id: request.item_id,
            request: request.request,
            deadline: request.deadline,
        };
        self.mutate_thread(thread_id, async |snapshot| {
            self.record_batch(
                snapshot,
                vec![ThreadEvent::InteractionRequested {
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                    interaction: interaction.clone(),
                }],
            )
            .await?;
            if let Some(turn) = &milestones {
                turn.interaction_started(path, &interaction.request);
            }
            Ok(RequestedTurnInteraction {
                interaction,
                sequence: snapshot.sequence,
            })
        })
        .await
    }

    /// Looks up an exact committed resolution without requiring a live delivery assignment.
    pub(crate) async fn replay_interaction_resolution(
        &self,
        thread_id: &ThreadId,
        request: &ResolveTurnInteractionRequest,
    ) -> Result<Option<u64>, CoreError> {
        validate_command_id(&request.command_id)?;
        self.with_thread_snapshot(thread_id, |snapshot| {
            let Some(entry) = snapshot
                .commands
                .iter()
                .find(|entry| entry.receipt.command_id == request.command_id)
            else {
                return Ok(None);
            };
            if entry.receipt.command != resolution_command(request) {
                return Err(CoreError::CommandConflict);
            }
            Ok(Some(entry.response_sequence))
        })
        .await
    }

    /// Resolves a durable interaction through a retry-safe client command.
    pub(crate) async fn record_permission_policy_change(
        &self,
        thread: &ThreadId,
        turn: &TurnId,
        request: &RequestId,
        revision: String,
    ) -> Result<(), CoreError> {
        self.mutate_thread(thread, async |snapshot| {
            self.record_batch(
                snapshot,
                vec![ThreadEvent::TurnPermissionPolicyChanged {
                    thread_id: thread.clone(),
                    turn_id: turn.clone(),
                    request_id: request.clone(),
                    policy_revision: revision,
                }],
            )
            .await
        })
        .await
    }

    pub async fn resolve_turn_interaction(
        &self,
        thread_id: &ThreadId,
        request: ResolveTurnInteractionRequest,
    ) -> Result<ResolveTurnInteractionResult, CoreError> {
        self.require_execution_target(thread_id).await?;
        validate_command_id(&request.command_id)?;
        validate_request_id(&request.request_id)?;
        let command = resolution_command(&request);
        let live_key = live_interaction::LiveInteractionKey {
            thread_id: thread_id.clone(),
            turn_id: request.turn_id.clone(),
            request_id: request.request_id.clone(),
        };
        let live_response = request.response.clone();
        let milestones = self.turn_milestones(thread_id, &request.turn_id);
        let result = self
            .mutate_thread(thread_id, async |snapshot| {
                if let Some(existing) = snapshot
                    .commands
                    .iter()
                    .find(|existing| existing.receipt.command_id == request.command_id)
                {
                    if existing.receipt.command != command {
                        return Err(CoreError::CommandConflict);
                    }
                    if !matches!(
                        &existing.result,
                        ThreadCommandResult::InteractionResolved { turn_id, request_id }
                            if turn_id == &request.turn_id && request_id == &request.request_id
                    ) {
                        return Err(CoreError::Journal(
                            "interaction resolution command has an invalid result".into(),
                        ));
                    }
                    return Ok(ResolveTurnInteractionResult {
                        sequence: existing.response_sequence,
                        disposition: ResolveTurnInteractionDisposition::Replayed,
                        live_execution_woken: false,
                    });
                }
                validate_thread_expectation(request.expected_sequence, snapshot.sequence)?;
                let (next_snapshot, batch) = self
                    .project_batch(
                        Some(snapshot.clone()),
                        thread_id,
                        vec![ThreadEvent::InteractionResolved {
                            thread_id: thread_id.clone(),
                            turn_id: request.turn_id.clone(),
                            request_id: request.request_id.clone(),
                            response: request.response,
                        }],
                        BatchCommand::AtEvent {
                            index: 0,
                            receipt: ThreadCommandReceipt {
                                command_id: request.command_id,
                                command,
                            },
                        },
                    )
                    .await?;
                self.commit_batch(&batch).await?;
                *snapshot = next_snapshot;
                if let Some(turn) = &milestones {
                    turn.interaction_ended();
                }
                Ok(ResolveTurnInteractionResult {
                    sequence: snapshot.sequence,
                    disposition: ResolveTurnInteractionDisposition::Resolved,
                    live_execution_woken: false,
                })
            })
            .await?;
        if result.disposition == ResolveTurnInteractionDisposition::Resolved {
            let live_execution_woken = self.live_interactions.resolve(&live_key, live_response);
            return Ok(ResolveTurnInteractionResult {
                live_execution_woken,
                ..result
            });
        }
        Ok(result)
    }

    /// Closes an outstanding interaction when its execution policy cannot accept a response.
    ///
    /// The caller decides the next Turn outcome after this durable fact; this method only makes
    /// the wait state explicit and returns the Turn to `Running` for that decision.
    pub async fn cancel_turn_interaction(
        &self,
        thread_id: &ThreadId,
        request: CancelTurnInteractionRequest,
    ) -> Result<CancelledTurnInteraction, CoreError> {
        validate_request_id(&request.request_id)?;
        let live_key = live_interaction::LiveInteractionKey {
            thread_id: thread_id.clone(),
            turn_id: request.turn_id.clone(),
            request_id: request.request_id.clone(),
        };
        let reason = request.reason;
        let milestones = self.turn_milestones(thread_id, &request.turn_id);
        let result = self
            .mutate_thread(thread_id, async |snapshot| {
                self.record_batch(
                    snapshot,
                    vec![ThreadEvent::InteractionCancelled {
                        thread_id: thread_id.clone(),
                        turn_id: request.turn_id,
                        request_id: request.request_id,
                        reason: request.reason,
                    }],
                )
                .await?;
                if let Some(turn) = &milestones {
                    turn.interaction_ended();
                }
                Ok(CancelledTurnInteraction {
                    sequence: snapshot.sequence,
                    live_execution_woken: false,
                })
            })
            .await?;
        Ok(CancelledTurnInteraction {
            live_execution_woken: self.live_interactions.cancel(&live_key, reason),
            ..result
        })
    }

    pub async fn record_tool_call(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request: RecordToolCallRequest,
    ) -> Result<RecordedToolCall, CoreError> {
        let tool_call_id = request.tool_call_id.unwrap_or_else(|| {
            ToolCallId::new(self.next_identifier("tool"))
                .expect("generated tool call ID is non-empty")
        });
        let item = ThreadItem::ToolCall {
            item_id: ItemId::new(self.next_identifier("item"))
                .expect("generated Item ID is non-empty"),
            turn_id: turn_id.clone(),
            tool_call_id: tool_call_id.clone(),
            name: request.name,
            arguments_json: request.arguments_json,
            binding: request.binding,
        };
        let sequence = self.record_item(thread_id, turn_id, item.clone()).await?;
        Ok(RecordedToolCall {
            item,
            tool_call_id,
            sequence,
        })
    }

    /// Replaces the current Turn plan with one validated durable projection.
    pub async fn update_plan(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        plan: ash_protocol::PlanUpdate,
    ) -> Result<UpdatePlanResult, CoreError> {
        crate::turn::validate_plan_update(&plan).map_err(CoreError::InvalidInput)?;
        self.mutate_thread(thread_id, async |snapshot| {
            let turn = snapshot
                .turns
                .iter()
                .find(|turn| &turn.turn_id == turn_id)
                .ok_or_else(|| CoreError::NotFound(turn_id.to_string()))?;
            if turn.status != TurnStatus::Running {
                return Err(CoreError::Execution(format!(
                    "cannot update the plan for a {:?} Turn",
                    turn.status
                )));
            }
            if turn.plan.as_ref() == Some(&plan) {
                return Ok(UpdatePlanResult {
                    sequence: snapshot.sequence,
                    disposition: UpdatePlanDisposition::Unchanged,
                });
            }
            self.record_batch(
                snapshot,
                vec![ThreadEvent::PlanUpdated {
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                    plan,
                }],
            )
            .await?;
            Ok(UpdatePlanResult {
                sequence: snapshot.sequence,
                disposition: UpdatePlanDisposition::Changed,
            })
        })
        .await
    }

    pub async fn record_tool_result(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        request: RecordToolResultRequest,
    ) -> Result<RecordedToolResult, CoreError> {
        let (mut text, mut content, is_error) = match request.output {
            ToolCallOutput::Success(text) => (text, None, false),
            ToolCallOutput::Failure(text) => (text, None, true),
            ToolCallOutput::SuccessContent(mut content) => {
                crate::attachment_preparation::prepare_tool_content(
                    &mut content,
                    &self.attachments,
                )
                .await?;
                (tool_content_preview(&content), Some(content), false)
            }
            ToolCallOutput::FailureContent(mut content) => {
                crate::attachment_preparation::prepare_tool_content(
                    &mut content,
                    &self.attachments,
                )
                .await?;
                (tool_content_preview(&content), Some(content), true)
            }
        };
        let item_id =
            ItemId::new(self.next_identifier("item")).expect("generated Item ID is non-empty");
        let scope = ash_action_policy::ToolCallScope {
            thread_id: thread_id.clone(),
            turn_id: turn_id.clone(),
            call_id: request.tool_call_id.clone(),
        };
        let result = self
            .mutate_thread(thread_id, async |snapshot| {
                let failure_count = crate::tool_failure_streak::next_tool_failure_count(
                    &snapshot.items,
                    turn_id,
                    &request.tool_call_id,
                    is_error,
                )?;
                if failure_count == crate::tool_failure_streak::TOOL_REPETITION_REMINDER_THRESHOLD {
                    append_tool_repetition_reminder(&mut text, &mut content);
                }
                let item = ThreadItem::ToolResult {
                    item_id,
                    turn_id: turn_id.clone(),
                    tool_call_id: request.tool_call_id,
                    text,
                    content,
                    is_error,
                };
                self.record_batch(
                    snapshot,
                    vec![ThreadEvent::ItemCompleted {
                        checkpoint_after_sequence: None,
                        workspace_checkpoint: None,
                        thread_id: thread_id.clone(),
                        turn_id: turn_id.clone(),
                        item: item.clone(),
                    }],
                )
                .await?;
                Ok(RecordedToolResult {
                    item,
                    sequence: snapshot.sequence,
                })
            })
            .await?;
        self.finish_tool_call(&scope);
        Ok(result)
    }

    pub async fn fail_turn(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        error: StableTurnError,
    ) -> Result<(), CoreError> {
        self.transition_turn(
            thread_id,
            vec![ThreadEvent::TurnFailed {
                thread_id: thread_id.clone(),
                turn_id: turn_id.clone(),
                error,
            }],
        )
        .await?;
        self.release_turn_resources(thread_id, turn_id);
        Ok(())
    }

    pub async fn interrupt_turn(
        &self,
        thread_id: &ThreadId,
        request: InterruptTurnRequest,
    ) -> Result<InterruptTurnResult, CoreError> {
        validate_command_id(&request.command_id)?;
        let turn_id_for_cancellation = request.turn_id.clone();
        let command = ThreadCommand::InterruptTurn {
            turn_id: request.turn_id.clone(),
        };
        let result = self.mutate_thread(thread_id, async |snapshot| {
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|existing| existing.receipt.command_id == request.command_id)
            {
                if existing.receipt.command != command {
                    return Err(CoreError::CommandConflict);
                }
                if !matches!(
                    &existing.result,
                    ThreadCommandResult::TurnInterrupted { turn_id }
                        if turn_id == &request.turn_id
                ) {
                    return Err(CoreError::Journal(
                        "interrupt-Turn command has an invalid result".into(),
                    ));
                }
                return Ok(InterruptTurnResult {
                    sequence: existing.response_sequence,
                    disposition: InterruptTurnDisposition::Replayed,
                });
            }
            let turn = snapshot.find_turn(&request.turn_id)?;
            // Output can advance the journal between clicking Stop and taking the Thread lock.
            // Accept an older observation only if it already included this still-active Turn.
            let observed_active_turn = matches!(request.expected_sequence,
                SequenceExpectation::Exact(expected) if expected < snapshot.sequence
                    && turn.is_active()
                    && snapshot.commands.iter().rev().any(|entry| {
                        entry.response_sequence <= expected
                            && matches!(&entry.result, ThreadCommandResult::TurnAccepted { turn_id }
                                if turn_id == &turn.turn_id)
                    })
            );
            if !observed_active_turn {
                validate_thread_expectation(request.expected_sequence, snapshot.sequence)?;
            }
            let mut events = Vec::with_capacity(3);
            let command_event_index = append_turn_interruption(&mut events, thread_id, turn);
            self.record_command_batch(
                snapshot,
                events,
                BatchCommand::AtEvent {
                    index: command_event_index,
                    receipt: ThreadCommandReceipt {
                        command_id: request.command_id,
                        command,
                    },
                },
            ).await?;
            Ok(InterruptTurnResult {
                sequence: snapshot.sequence,
                disposition: InterruptTurnDisposition::Interrupted,
            })
        }).await?;
        self.finish_interrupted_turn(thread_id, &turn_id_for_cancellation);
        Ok(result)
    }

    fn finish_interrupted_turn(&self, thread_id: &ThreadId, turn_id: &TurnId) {
        self.live_interactions.cancel_turn(
            thread_id,
            turn_id,
            InteractionCancelReason::TurnInterrupted,
        );
        self.finish_turn_execution(
            thread_id,
            turn_id,
            crate::TurnExecutionTerminalState::Interrupted,
        );
    }

    /// Reads the published position of an active thread without loading history from storage.
    #[cfg(feature = "code-mode")]
    pub(crate) fn loaded_stream_position(
        &self,
        thread_id: &ThreadId,
    ) -> Result<(ash_protocol::SessionId, u64), CoreError> {
        let slot = self.loaded_threads.slot(thread_id)?;
        let state = slot.state()?;
        let thread = state
            .as_ref()
            .ok_or_else(|| CoreError::NotFound(thread_id.to_string()))?;
        Ok((thread.snapshot.session_id.clone(), thread.snapshot.sequence))
    }

    pub(crate) async fn thread_sequence(&self, thread_id: &ThreadId) -> Result<u64, CoreError> {
        self.with_thread_snapshot(thread_id, |snapshot| Ok(snapshot.sequence))
            .await
    }

    pub async fn read_thread(&self, thread_id: &ThreadId) -> Result<ThreadSnapshot, CoreError> {
        self.with_thread_snapshot(thread_id, |snapshot| Ok(snapshot.into_owned()))
            .await
    }

    pub(crate) async fn with_thread_snapshot<R>(
        &self,
        thread_id: &ThreadId,
        operation: impl FnOnce(Cow<'_, ThreadSnapshot>) -> Result<R, CoreError>,
    ) -> Result<R, CoreError> {
        // Never retain the slot guard across a database await. A reload or a
        // newly committed batch invalidates the binding read for this snapshot.
        loop {
            let slot = self.loaded_threads.slot(thread_id)?;
            let version = slot
                .loaded
                .lock()
                .map_err(|_| CoreError::Journal("loaded Thread state lock poisoned".into()))?
                .as_ref()
                .map(|state| (state.incarnation, state.snapshot.sequence));
            let Some(version) = version else {
                let snapshot = crate::history::HistoryReader::new(self.store.as_ref(), &[])
                    .load_thread(thread_id, None)
                    .await?;
                return operation(Cow::Owned(snapshot));
            };
            let binding = self.store.execution_binding(thread_id).await?;
            let mut loaded = slot
                .loaded
                .lock()
                .map_err(|_| CoreError::Journal("loaded Thread state lock poisoned".into()))?;
            if let Some(state) = loaded.as_mut()
                && (state.incarnation, state.snapshot.sequence) == version
            {
                binding.apply(&mut state.snapshot.execution_target);
                return operation(Cow::Borrowed(&state.snapshot));
            }
        }
    }

    /// Keeps the recorded execution target stable for the duration of the operation.
    pub async fn with_execution_target<R>(
        &self,
        thread_id: &ThreadId,
        apply: impl FnOnce(Option<&ash_protocol::SessionExecutionTarget>) -> R,
    ) -> Result<R, CoreError> {
        self.with_thread_snapshot(thread_id, |snapshot| {
            Ok(apply(snapshot.execution_target.as_ref()))
        })
        .await
    }

    /// Reads a visible history page without restoring execution state when the index is current.
    pub async fn read_thread_history(
        &self,
        thread_id: &ThreadId,
        window: &ash_thread_store::ThreadHistoryWindow,
    ) -> Result<ash_thread_store::ThreadHistoryPage, CoreError> {
        match self.store.read_history_page(thread_id, window).await {
            Ok(Some(page)) if page.transcript.is_some() => return Ok(page),
            Ok(_) => {}
            Err(ThreadStoreError::InvalidBatch(message)) => {
                return Err(CoreError::InvalidInput(message));
            }
            Err(error) => return Err(error.into()),
        }
        self.rebuild_thread_history_page(thread_id, window).await
    }

    async fn rebuild_thread_history_page(
        &self,
        thread_id: &ThreadId,
        window: &ash_thread_store::ThreadHistoryWindow,
    ) -> Result<ash_thread_store::ThreadHistoryPage, CoreError> {
        let (index, thread, has_older_turns, transcript) = self
            .with_thread_snapshot(thread_id, |snapshot| {
                let end = match window {
                    ash_thread_store::ThreadHistoryWindow::Latest { .. } => snapshot.turns.len(),
                    ash_thread_store::ThreadHistoryWindow::Before { turn_id, .. } => snapshot
                        .turns
                        .iter()
                        .position(|turn| &turn.turn_id == turn_id)
                        .ok_or_else(|| CoreError::InvalidInput("unknown history Turn".into()))?,
                };
                let limit = match window {
                    ash_thread_store::ThreadHistoryWindow::Latest { turn_limit }
                    | ash_thread_store::ThreadHistoryWindow::Before { turn_limit, .. } => {
                        turn_limit.get() as usize
                    }
                };
                let start = end.saturating_sub(limit);
                let index = snapshot.history_index(None, false, &BTreeSet::new());
                let thread = snapshot.public_history_thread(start..end);
                let transcript = snapshot.transcript_metadata(&thread);
                Ok((index, thread, start > 0, transcript))
            })
            .await?;
        self.store.backfill_history_index(&index).await?;
        Ok(ash_thread_store::ThreadHistoryPage {
            transcript: Some(transcript),
            thread,
            has_older_turns,
            pending_interactions: index.pending_interactions,
            agent_tree: Some(index.agent_tree),
        })
    }

    pub(crate) async fn read_session_history(
        &self,
        session_id: &SessionId,
        turn_limit: std::num::NonZeroU32,
    ) -> Result<core_api::SessionHistoryView, CoreError> {
        let window = ash_thread_store::ThreadHistoryWindow::Latest { turn_limit };
        let ids = self.store.list_session_thread_ids(session_id).await?;
        let mut threads = Vec::with_capacity(ids.len());
        let mut facts = Vec::with_capacity(ids.len());
        for id in ids {
            let page = match self.store.read_history_page(&id, &window).await? {
                Some(page) if page.agent_tree.is_some() && page.transcript.is_some() => page,
                // Older history indices need one repair under the journal sequence guard.
                _ => self.rebuild_thread_history_page(&id, &window).await?,
            };
            if page.thread.session_id != *session_id {
                return Err(CoreError::NotFound(session_id.to_string()));
            }
            let (Some(tree), Some(transcript)) = (page.agent_tree, page.transcript) else {
                return Err(CoreError::Journal(
                    "rebuilt Thread history has no metadata".into(),
                ));
            };
            facts.push(tree);
            threads.push(core_api::SessionThreadHistoryView {
                thread: page.thread,
                pending_interactions: page.pending_interactions,
                transcript,
            });
        }
        Ok(core_api::SessionHistoryView {
            threads,
            agent_tree: crate::multi_agent::assemble_agent_tree(facts),
        })
    }

    /// Reads one durable Item scoped to its Session and Turn, without loading a current index's other items.
    pub async fn read_history_item(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        ordinal: u32,
    ) -> Result<Option<ThreadItem>, CoreError> {
        if let Some(item) = self
            .store
            .read_history_item(session_id, thread_id, turn_id, ordinal)
            .await?
        {
            return Ok(item);
        }
        self.with_thread_snapshot(thread_id, |snapshot| {
            if snapshot.session_id != *session_id {
                return Ok(None);
            }
            Ok(snapshot
                .items
                .iter()
                .filter(|item| item.turn_id() == turn_id)
                .nth(ordinal as usize)
                .cloned())
        })
        .await
    }

    /// Admits transient extension data to the current Turn under the Thread commit lock.
    /// The callback must not re-enter Core. It must keep data in the supplied Turn's
    /// extension scope, which is removed when that Turn ends. This never starts work.
    pub async fn with_running_turn<R>(
        &self,
        thread_id: &ThreadId,
        accept: impl FnOnce(&SessionId, &TurnId) -> Result<R, CoreError>,
    ) -> Result<Option<R>, CoreError> {
        self.with_thread_snapshot(thread_id, |snapshot| {
            if snapshot.status == ThreadStatus::Archived {
                return Ok(None);
            }
            let Some(turn) = snapshot.turns.iter().rev().find(|turn| {
                matches!(
                    turn.status,
                    TurnStatus::Running
                        | TurnStatus::WaitingForApproval
                        | TurnStatus::WaitingForUserInput
                        | TurnStatus::WaitingForCapability
                )
            }) else {
                return Ok(None);
            };
            accept(&snapshot.session_id, &turn.turn_id).map(Some)
        })
        .await
    }

    /// Reads every durable Thread known to this authority.
    pub async fn list_threads(&self) -> Result<Vec<ThreadSnapshot>, CoreError> {
        let mut threads = Vec::new();
        for id in self.store.list_thread_ids().await? {
            threads.push(self.read_thread(&id).await?);
        }
        Ok(threads)
    }

    /// Reads lightweight durable Thread facts without loading full histories.
    pub async fn list_thread_catalog(&self) -> Result<Vec<ThreadCatalogRecord>, CoreError> {
        self.read_catalog(None).await
    }

    /// Checks for unfinished Turns without replaying settled Thread histories.
    pub async fn has_active_turns(&self) -> Result<bool, CoreError> {
        for record in self.list_thread_catalog().await? {
            // The recovery flag also covers Goals and Hooks. Inspect Turn state only for
            // candidates so an evicted Thread can still protect its active Turn.
            if !record.requires_startup_recovery {
                continue;
            }
            if self
                .with_thread_snapshot(&record.thread.thread_id, |snapshot| {
                    Ok(snapshot.has_active_turn())
                })
                .await?
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Reads bounded local activity without restoring Threads or loading conversation content.
    pub async fn recent_tool_calls(
        &self,
        query: &ash_thread_store::RecentToolCallsQuery,
    ) -> Result<ash_thread_store::RecentToolCalls, CoreError> {
        self.store
            .recent_tool_calls(query)
            .await
            .map_err(Into::into)
    }

    /// Reads one durable row per Session and repairs damaged list rows from Thread history.
    pub async fn list_sessions(&self) -> Result<Vec<Session>, CoreError> {
        self.read_sessions(|| self.store.list_sessions()).await
    }

    /// Reads a bounded catalog page and repairs damaged rows it encounters.
    pub(crate) async fn list_sessions_page(
        &self,
        query: &ash_thread_store::SessionCatalogQuery,
    ) -> Result<ash_thread_store::SessionCatalogPage, CoreError> {
        self.read_sessions(|| self.store.list_sessions_page(query))
            .await
    }

    /// Resolves saved Session identities using the index, without replay or catalog repair.
    pub async fn list_sessions_by_ids(&self, ids: &[SessionId]) -> Result<Vec<Session>, CoreError> {
        self.store
            .list_sessions_by_ids(ids)
            .await
            .map_err(Into::into)
    }

    pub async fn read_session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Option<Session>, CoreError> {
        self.read_sessions(|| self.store.read_session(session_id))
            .await
    }

    async fn read_sessions<T, F>(&self, read: impl Fn() -> F) -> Result<T, CoreError>
    where
        F: std::future::Future<Output = Result<T, ThreadStoreError>>,
    {
        loop {
            match read().await {
                Ok(value) => return Ok(value),
                Err(ThreadStoreError::SessionCatalogDamaged(id)) => {
                    self.read_catalog(Some(&id)).await?;
                    self.store.rebuild_session(&id).await?;
                }
                Err(error) => return Err(error.into()),
            }
        }
    }

    pub async fn session_thread_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadCatalogRecord>, CoreError> {
        self.read_catalog(Some(session_id)).await
    }

    async fn read_catalog(
        &self,
        session_id: Option<&SessionId>,
    ) -> Result<Vec<ThreadCatalogRecord>, CoreError> {
        loop {
            let result = match session_id {
                Some(id) => self.store.session_catalog(id).await,
                None => self.store.list_catalog().await,
            };
            match result {
                Ok(records) => return Ok(records),
                Err(ThreadStoreError::CatalogDamaged(thread_id)) => {
                    let record = self.thread_catalog_record(&thread_id).await?;
                    self.store.backfill_catalog(&record).await?;
                }
                Err(error) => return Err(error.into()),
            }
        }
    }

    /// Reads the histories currently loaded for execution, recovery, or mutation.
    pub fn list_loaded_threads(&self) -> Result<Vec<ThreadSnapshot>, CoreError> {
        self.loaded_threads.snapshots()
    }

    /// Builds a durable catalog record without retaining a cold Thread's history.
    pub async fn thread_catalog_record(
        &self,
        thread_id: &ThreadId,
    ) -> Result<ThreadCatalogRecord, CoreError> {
        self.with_thread_snapshot(thread_id, |snapshot| Ok(thread_catalog_record(&snapshot)))
            .await
    }

    /// Reads the Threads that currently share one Session tree identity.
    pub async fn list_session_threads(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadSnapshot>, CoreError> {
        let mut threads = Vec::new();
        for id in self.store.list_session_thread_ids(session_id).await? {
            threads.push(self.read_thread(&id).await?);
        }
        Ok(threads)
    }

    /// Interrupts every active Turn in a Session tree and archives each Thread.
    pub async fn archive_session_threads(
        &self,
        session_id: &SessionId,
        command_id: &CommandId,
        reason: ash_protocol::ThreadArchiveReason,
    ) -> Result<Vec<ThreadSnapshot>, CoreError> {
        let threads = self.list_session_threads(session_id).await?;
        if threads.is_empty() {
            return Err(CoreError::NotFound(session_id.to_string()));
        }
        for thread in threads {
            self.archive_session_thread(session_id, &thread.thread_id, command_id, reason)
                .await?;
        }
        self.list_session_threads(session_id).await
    }

    pub(crate) async fn archive_session_thread(
        &self,
        session_id: &SessionId,
        thread_id: &ThreadId,
        command_id: &CommandId,
        reason: ash_protocol::ThreadArchiveReason,
    ) -> Result<(), CoreError> {
        let interrupted = self
            .mutate_thread(thread_id, async |snapshot| {
                if &snapshot.session_id != session_id {
                    return Err(CoreError::InvalidInput(
                        "Thread is no longer in the source Session".into(),
                    ));
                }
                self.record_thread_archive(snapshot, reason, Some(command_id))
                    .await
            })
            .await?;
        // Leave running work and pending approvals intact if the journal rejected the archive.
        for turn_id in interrupted {
            self.finish_interrupted_turn(thread_id, &turn_id);
        }
        Ok(())
    }

    /// Permanently removes every durable Thread in one Session tree.
    ///
    /// Callers must archive the Session first so its terminal events are committed before the
    /// durable histories are removed.
    pub async fn delete_session_threads(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, CoreError> {
        let thread_ids = self
            .list_thread_catalog()
            .await?
            .into_iter()
            .filter(|record| &record.session_id == session_id)
            .map(|record| record.thread.thread_id)
            .collect::<Vec<_>>();
        if thread_ids.is_empty() {
            return Err(CoreError::NotFound(session_id.to_string()));
        }
        for thread_id in &thread_ids {
            self.execution_mailboxes.retire(thread_id)?;
        }
        let slots = thread_ids
            .iter()
            .map(|thread_id| self.loaded_threads.slot(thread_id))
            .collect::<Result<Vec<_>, _>>()?;
        let mut permits = Vec::with_capacity(slots.len());
        for slot in &slots {
            permits.push(slot.enter_mutation().await);
        }
        let _leases = thread_ids
            .iter()
            .map(|thread_id| self.acquire_writer_lease(thread_id))
            .collect::<Result<Vec<_>, _>>()?;
        let deleted = self.store.delete_session(session_id).await?;
        self.loaded_threads.forget(&deleted)?;
        let mut sources = self
            .checkpoint_sources
            .write()
            .map_err(|_| CoreError::Journal("checkpoint source lock poisoned".into()))?;
        for thread_id in &deleted {
            sources.remove(thread_id);
        }
        Ok(deleted)
    }

    /// Serializes host work with mutations of the Session's root Thread, including restore.
    /// The operation may read Thread state while holding the permit.
    pub async fn with_session_lifecycle<R>(
        &self,
        session_id: &SessionId,
        operation: impl AsyncFnOnce() -> Result<R, CoreError>,
    ) -> Result<R, CoreError> {
        let thread_id = ThreadId::new(session_id.as_str())
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        let slot = self.loaded_threads.slot(&thread_id)?;
        let _permit = slot.enter_mutation().await;
        let _lease = self.acquire_writer_lease(&thread_id)?;
        operation().await
    }

    /// Restores the Session's root conversation without restarting Turns or completed agents.
    pub async fn restore_session(
        &self,
        session_id: &SessionId,
    ) -> Result<ThreadSnapshot, CoreError> {
        let thread_id = ThreadId::new(session_id.as_str())
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        self.mutate_thread(&thread_id, async |snapshot| {
            if &snapshot.session_id != session_id {
                return Err(CoreError::InvalidInput(
                    "restore requires the Session root Thread".into(),
                ));
            }
            if snapshot.status == ash_protocol::ThreadStatus::Archived {
                self.record_batch(
                    snapshot,
                    vec![ThreadEvent::ThreadRestored {
                        thread_id: thread_id.clone(),
                    }],
                )
                .await?;
            }
            Ok(snapshot.clone())
        })
        .await
    }

    pub async fn move_thread_to_session(
        &self,
        thread_id: &ThreadId,
        source: &SessionId,
        destination: &SessionId,
        command_id: CommandId,
    ) -> Result<ThreadSnapshot, CoreError> {
        if source == destination {
            return Err(CoreError::InvalidInput(
                "Source and destination Sessions must differ".into(),
            ));
        }
        self.mutate_thread(thread_id, async |snapshot| {
            let command = ThreadCommand::MoveToSession {
                source_session_id: source.clone(),
                destination_session_id: destination.clone(),
            };
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|entry| entry.receipt.command_id == command_id)
            {
                return if existing.receipt.command == command && &snapshot.session_id == destination
                {
                    Ok(snapshot.clone())
                } else {
                    Err(CoreError::CommandConflict)
                };
            }
            if &snapshot.session_id != source {
                return Err(CoreError::InvalidInput(
                    "Thread is no longer in the source Session".into(),
                ));
            }
            self.execution_mailboxes.retire_idle(thread_id)?;
            let (next, batch) = self
                .project_batch(
                    Some(snapshot.clone()),
                    thread_id,
                    vec![ThreadEvent::ThreadMovedToSession {
                        thread_id: thread_id.clone(),
                        source_session_id: source.clone(),
                        destination_session_id: destination.clone(),
                    }],
                    BatchCommand::AtEvent {
                        index: 0,
                        receipt: ThreadCommandReceipt {
                            command_id,
                            command,
                        },
                    },
                )
                .await?;
            self.commit_batch(&batch).await?;
            *snapshot = next;
            Ok(snapshot.clone())
        })
        .await
    }

    /// Gives the host the current route while it prepares a directory change under the writer lease.
    pub async fn change_session_directory<Prepare, Activate>(
        &self,
        session_id: &SessionId,
        root: Option<&std::path::Path>,
        command_id: CommandId,
        mut prepare: impl FnMut(&ThreadId, Option<&ash_protocol::SessionExecutionTarget>) -> Prepare,
        mut activate: impl FnMut(&ThreadId, u64) -> Activate,
    ) -> Result<ThreadSnapshot, CoreError>
    where
        Prepare: Future<Output = Result<(), CoreError>>,
        Activate: Future<Output = Result<(), CoreError>>,
    {
        let thread_id = ThreadId::new(session_id.as_str())
            .map_err(|error| CoreError::InvalidInput(error.to_string()))?;
        let mut members = self.store.list_session_thread_ids(session_id).await?;
        if members.len() > 1 {
            members.sort_unstable();
            return self
                .bind_session_directory(session_id, &members, root, command_id, prepare, activate)
                .await;
        }
        self.mutate_thread(&thread_id, async |snapshot| {
            let root = root.map(std::path::Path::to_path_buf);
            let command = ThreadCommand::ChangeDirectory { root: root.clone() };
            let target = root
                .as_ref()
                .map(|root| ash_protocol::SessionExecutionTarget::Local { root: root.clone() });
            if let Some(existing) = snapshot
                .commands
                .iter()
                .find(|entry| entry.receipt.command_id == command_id)
            {
                return if existing.receipt.command == command && snapshot.execution_target == target
                {
                    activate(&thread_id, existing.response_sequence).await?;
                    Ok(snapshot.clone())
                } else {
                    Err(CoreError::CommandConflict)
                };
            }
            if ash_protocol::SessionSource::from_session_id(session_id).is_some()
                || self.store.list_session_thread_ids(session_id).await? != [thread_id.clone()]
                || !matches!(
                    self.store.execution_binding(&thread_id).await?,
                    ash_thread_store::ThreadExecutionBinding::Recorded
                )
            {
                return Err(CoreError::InvalidInput(
                    "Changing directories requires a single-conversation Session".into(),
                ));
            }
            self.execution_mailboxes.retire_idle(&thread_id)?;
            let (next, batch) = self
                .project_batch(
                    Some(snapshot.clone()),
                    &thread_id,
                    vec![ThreadEvent::ThreadDirectoryChanged {
                        thread_id: thread_id.clone(),
                        root,
                    }],
                    BatchCommand::AtEvent {
                        index: 0,
                        receipt: ThreadCommandReceipt {
                            command_id,
                            command,
                        },
                    },
                )
                .await?;
            prepare(&thread_id, snapshot.execution_target.as_ref()).await?;
            self.commit_batch(&batch).await?;
            *snapshot = next;
            activate(&thread_id, snapshot.sequence).await?;
            Ok(snapshot.clone())
        })
        .await
    }

    /// Switches the common execution route atomically. Worktrees belong to each Thread
    /// and source directory. The host reattaches them when switching back.
    async fn bind_session_directory<Prepare, Activate>(
        &self,
        session: &SessionId,
        members: &[ThreadId],
        directory: Option<&std::path::Path>,
        command_id: CommandId,
        mut prepare: impl FnMut(&ThreadId, Option<&ash_protocol::SessionExecutionTarget>) -> Prepare,
        mut activate: impl FnMut(&ThreadId, u64) -> Activate,
    ) -> Result<ThreadSnapshot, CoreError>
    where
        Prepare: Future<Output = Result<(), CoreError>>,
        Activate: Future<Output = Result<(), CoreError>>,
    {
        if ash_protocol::SessionSource::from_session_id(session).is_some()
            || !members.iter().any(|id| id.as_str() == session.as_str())
        {
            return Err(CoreError::InvalidInput(
                "Session cannot bind a directory".into(),
            ));
        }
        // All callers acquire the gates and cross-process leases in Thread ID order.
        let slots = members
            .iter()
            .map(|id| self.loaded_threads.slot(id))
            .collect::<Result<Vec<_>, _>>()?;
        let mut permits = Vec::with_capacity(slots.len());
        for slot in &slots {
            permits.push(slot.enter_mutation().await);
        }
        let _leases = members
            .iter()
            .map(|id| self.acquire_writer_lease(id))
            .collect::<Result<Vec<_>, _>>()?;
        let mut snapshots = Vec::with_capacity(members.len());
        for id in members {
            snapshots.push(self.read_thread(id).await?);
        }
        let target = directory.map(|root| ash_protocol::SessionExecutionTarget::Local {
            root: root.to_owned(),
        });
        let command = ThreadCommand::ChangeDirectory {
            root: directory.map(std::path::Path::to_path_buf),
        };
        let root = snapshots
            .iter()
            .find(|snapshot| snapshot.thread_id.as_str() == session.as_str())
            .expect("root is a member");
        if let Some(receipt) = root
            .commands
            .iter()
            .find(|entry| entry.receipt.command_id == command_id)
        {
            if receipt.receipt.command != command
                || snapshots.iter().any(|snapshot| {
                    snapshot.execution_target != target || &snapshot.session_id != session
                })
            {
                return Err(CoreError::CommandConflict);
            }
            for snapshot in &snapshots {
                if let Some(entry) = snapshot.commands.iter().find(|entry| {
                    entry.receipt.command_id == command_id && entry.receipt.command == command
                }) {
                    activate(&snapshot.thread_id, entry.response_sequence).await?;
                }
            }
            return Ok(root.clone());
        }
        let previous = root.execution_target.clone();
        let mut updates = Vec::with_capacity(members.len());
        for snapshot in snapshots {
            let id = snapshot.thread_id.clone();
            if &snapshot.session_id != session
                || snapshot.execution_target != previous
                || self.store.execution_binding(&id).await?
                    != ash_thread_store::ThreadExecutionBinding::Recorded
            {
                return Err(CoreError::InvalidInput(
                    "Conversations belong to different execution targets".into(),
                ));
            }
            self.execution_mailboxes.retire_idle(&id)?;
            let update = self
                .project_batch(
                    Some(snapshot),
                    &id,
                    vec![ThreadEvent::ThreadDirectoryChanged {
                        thread_id: id.clone(),
                        root: directory.map(std::path::Path::to_path_buf),
                    }],
                    BatchCommand::AtEvent {
                        index: 0,
                        receipt: ThreadCommandReceipt {
                            command_id: command_id.clone(),
                            command: command.clone(),
                        },
                    },
                )
                .await?;
            updates.push(update);
        }
        for id in members {
            prepare(id, previous.as_ref()).await?;
        }
        self.store
            .bind_session_directory(
                session,
                &updates
                    .iter()
                    .map(|(_, batch)| &batch.data)
                    .collect::<Vec<_>>(),
            )
            .await?;
        {
            let mut loaded = slots
                .iter()
                .map(|slot| {
                    slot.loaded
                        .lock()
                        .map_err(|_| CoreError::Journal("loaded Thread state lock poisoned".into()))
                })
                .collect::<Result<Vec<_>, _>>()?;
            for ((snapshot, batch), slot) in updates.iter().zip(&mut loaded) {
                if let Some(state) = slot.as_mut() {
                    state.snapshot = snapshot.clone();
                }
                for capture in &batch.captures {
                    capture.commit();
                }
            }
        }
        for slot in &slots {
            slot.activity.notify();
        }
        for (snapshot, _) in &updates {
            activate(&snapshot.thread_id, snapshot.sequence).await?;
        }
        Ok(updates
            .into_iter()
            .find(|(snapshot, _)| snapshot.thread_id.as_str() == session.as_str())
            .expect("root binding committed")
            .0)
    }

    pub async fn archive_thread(&self, thread_id: &ThreadId) -> Result<ThreadSnapshot, CoreError> {
        self.mutate_thread(thread_id, async |snapshot| {
            self.record_thread_archive(
                snapshot,
                ash_protocol::ThreadArchiveReason::Completed,
                None,
            )
            .await?;
            Ok(snapshot.clone())
        })
        .await
    }

    async fn record_thread_archive(
        &self,
        snapshot: &mut ThreadSnapshot,
        reason: ash_protocol::ThreadArchiveReason,
        interrupt_command: Option<&CommandId>,
    ) -> Result<Vec<TurnId>, CoreError> {
        if snapshot.status != ThreadStatus::Active {
            return Ok(Vec::new());
        }
        let thread_id = &snapshot.thread_id;
        let mut interrupted = Vec::new();
        let mut events = Vec::new();
        let mut receipts = BTreeMap::new();
        if let Some(command_id) = interrupt_command {
            for turn in snapshot.turns.iter().filter(|turn| turn.is_active()) {
                let turn_id = &turn.turn_id;
                if turn.status == TurnStatus::Cancelling {
                    // A previous process already recorded cancellation and its command receipt.
                    events.push(ThreadEvent::TurnInterrupted {
                        thread_id: thread_id.clone(),
                        turn_id: turn_id.clone(),
                        error: None,
                    });
                } else {
                    let index = append_turn_interruption(&mut events, thread_id, turn);
                    receipts.insert(
                        index,
                        ThreadCommandReceipt {
                            command_id: CommandId::new(format!(
                                "thread-archive/{command_id}/{thread_id}/{turn_id}"
                            ))
                            .map_err(|error| CoreError::InvalidInput(error.to_string()))?,
                            command: ThreadCommand::InterruptTurn {
                                turn_id: turn_id.clone(),
                            },
                        },
                    );
                }
                interrupted.push(turn_id.clone());
            }
        }
        // Publish one durable batch. Another writer cannot complete or start a Turn mid-archive.
        events.push(ThreadEvent::ThreadArchived {
            thread_id: thread_id.clone(),
            reason,
        });
        self.record_command_batch(snapshot, events, BatchCommand::AtEvents(receipts))
            .await?;
        Ok(interrupted)
    }

    pub async fn thread_updates_after(
        &self,
        thread_id: &ThreadId,
        sequence: u64,
    ) -> Result<Vec<ThreadUpdateEnvelope>, CoreError> {
        let binding = self
            .store
            .read_thread_binding(thread_id)
            .await?
            .ok_or_else(|| CoreError::NotFound(thread_id.to_string()))?;
        Self::replay_updates(thread_id, sequence, binding.session_id, |after, limit| {
            self.store.load_range(thread_id, after, limit)
        })
        .await
    }

    async fn replay_updates<
        F: Future<Output = Result<ash_thread_store::ThreadEventPage, ThreadStoreError>>,
    >(
        thread_id: &ThreadId,
        sequence: u64,
        session_id: SessionId,
        load: impl Fn(u64, usize) -> F,
    ) -> Result<Vec<ThreadUpdateEnvelope>, CoreError> {
        let first = load(sequence, 500).await?;
        let tail = first.current_sequence;
        let mut cursor = sequence;
        let mut events = first.events;
        let mut updates = Vec::new();
        loop {
            if events.is_empty() && cursor < tail {
                return Err(CoreError::Journal(
                    "Thread replay has a missing committed event".into(),
                ));
            }
            for event in events {
                if event.sequence != cursor + 1 {
                    return Err(CoreError::Journal("Thread replay is not contiguous".into()));
                }
                cursor = event.sequence;
                if matches!(event.event, ThreadEvent::RetiredTurnEvent { .. }) {
                    continue;
                }
                updates.push(ThreadUpdateEnvelope {
                    session_id: session_id.clone(),
                    thread_id: thread_id.clone(),
                    durable_sequence: cursor,
                    recorded_at_unix_ms: event.message_timestamp(),
                    stream_cursor: None,
                    update: ThreadUpdate::Committed { event: event.event },
                });
            }
            if cursor == tail {
                return Ok(updates);
            }
            let page = load(cursor, (tail - cursor).min(500) as usize).await?;
            if page.current_sequence < tail {
                return Err(CoreError::Journal(
                    "Thread history changed during replay".into(),
                ));
            }
            events = page.events;
        }
    }

    /// Replays one Thread's durable rollout and interrupts any Turn that was in progress when the
    /// previous process stopped. The recovery markers are appended before the restored projection
    /// becomes observable.
    pub async fn recover_thread(&self, thread_id: &ThreadId) -> Result<ThreadSnapshot, CoreError> {
        self.execution_mailboxes.retire_idle(thread_id)?;
        let slot = self.loaded_threads.slot(thread_id)?;
        let _permit = slot.enter_mutation().await;
        let _lease = self.acquire_writer_lease(thread_id)?;
        let mut snapshot = self.loaded_threads.load_snapshot(thread_id, None).await?;
        let mut recovery_events = Vec::new();
        for run in snapshot
            .hook_runs
            .iter()
            .filter(|run| run.status == ash_protocol::HookRunStatus::Running)
        {
            let mut interrupted = run.clone();
            interrupted.status = ash_protocol::HookRunStatus::Cancelled {
                reason: "Hook owner stopped before recording completion".into(),
            };
            interrupted.duration_ms = u64::try_from(self.timestamp()?.0)
                .unwrap_or(u64::MAX)
                .saturating_sub(run.started_at_unix_ms);
            recovery_events.push(ThreadEvent::HookRunUpdated {
                thread_id: thread_id.clone(),
                run: interrupted,
            });
        }
        for turn in snapshot.turns.clone() {
            if !turn.is_active() {
                continue;
            }
            if turn.status == crate::TurnStatus::Cancelling {
                // A durable cancellation wins over resumable Tool work from the previous process.
                recovery_events.push(ThreadEvent::TurnInterrupted {
                    thread_id: thread_id.clone(),
                    turn_id: turn.turn_id,
                    error: None,
                });
                continue;
            }
            // Recovery cannot resume work under an execution policy that no longer exists.
            if !turn.execution_restart_required
                && crate::tool_failure_streak::project_tool_failures(
                    &snapshot.items,
                    &turn.turn_id,
                )?
                .active()
                .is_some_and(|streak| {
                    streak.count >= crate::tool_failure_streak::TOOL_REPETITION_FAILURE_THRESHOLD
                })
            {
                recovery_events.push(ThreadEvent::TurnFailed {
                    thread_id: thread_id.clone(),
                    turn_id: turn.turn_id,
                    error: StableTurnError::tool_repetition(),
                });
                continue;
            }
            if turn.execution_restart_required
                || (!matches!(
                    turn.status,
                    crate::TurnStatus::WaitingForApproval
                        | crate::TurnStatus::WaitingForUserInput
                        | crate::TurnStatus::WaitingForCapability
                ) && (!snapshot.has_resumable_tool_continuation(&turn.turn_id)
                    || snapshot.only_pending_sleep(&turn.turn_id)))
            {
                append_turn_interruption(&mut recovery_events, thread_id, &turn);
            }
        }
        if !recovery_events.is_empty() {
            self.record_batch(&mut snapshot, recovery_events).await?;
        }
        *slot.state()? = Some(self.loaded_threads.install(snapshot.clone()));
        slot.activity.notify();
        Ok(snapshot)
    }

    async fn load_snapshot_at_sequence(
        &self,
        thread_id: &ThreadId,
        sequence: u64,
    ) -> Result<ThreadSnapshot, CoreError> {
        if sequence == 0 {
            return Err(CoreError::InvalidInput(
                "fork source sequence must be positive".into(),
            ));
        }
        self.loaded_threads
            .load_snapshot(thread_id, Some(sequence))
            .await
    }

    async fn transition_turn(
        &self,
        thread_id: &ThreadId,
        events: Vec<ThreadEvent>,
    ) -> Result<(), CoreError> {
        self.mutate_thread(thread_id, async |snapshot| {
            self.record_batch(snapshot, events).await
        })
        .await
    }

    async fn record_item(
        &self,
        thread_id: &ThreadId,
        turn_id: &TurnId,
        item: ThreadItem,
    ) -> Result<u64, CoreError> {
        self.mutate_thread(thread_id, async |snapshot| {
            self.record_batch(
                snapshot,
                vec![ThreadEvent::ItemCompleted {
                    checkpoint_after_sequence: None,
                    workspace_checkpoint: None,
                    thread_id: thread_id.clone(),
                    turn_id: turn_id.clone(),
                    item,
                }],
            )
            .await?;
            Ok(snapshot.sequence)
        })
        .await
    }

    async fn mutate_thread<R>(
        &self,
        thread_id: &ThreadId,
        mutation: impl AsyncFnOnce(&mut ThreadSnapshot) -> Result<R, CoreError>,
    ) -> Result<R, CoreError> {
        let slot = self.loaded_threads.slot(thread_id)?;
        let _permit = slot.enter_mutation().await;
        let _lease = self.acquire_writer_lease(thread_id)?;
        // Readers keep the last committed projection while the journal is being written.
        let cached = slot.state()?.as_ref().map(|state| state.snapshot.clone());
        let mut snapshot = match cached {
            Some(snapshot) => snapshot,
            None => self.loaded_threads.load_snapshot(thread_id, None).await?,
        };
        self.store
            .execution_binding(thread_id)
            .await?
            .apply(&mut snapshot.execution_target);
        let previous_sequence = snapshot.sequence;
        let result = mutation(&mut snapshot).await;
        let advanced = snapshot.sequence != previous_sequence;
        let mut loaded = slot.state()?;
        match loaded.as_mut() {
            Some(state) => state.snapshot = snapshot,
            None => *loaded = Some(self.loaded_threads.install(snapshot)),
        }
        drop(loaded);
        // Wake listeners only after the committed projection is visible to readers.
        if advanced {
            slot.activity.notify();
        }
        result
    }

    async fn with_loaded_thread<R>(
        &self,
        thread_id: &ThreadId,
        operation: impl FnOnce(&mut loaded_thread::LoadedThreadState) -> Result<R, CoreError>,
    ) -> Result<R, CoreError> {
        let slot = self.loaded_threads.slot(thread_id)?;
        let _permit = slot.enter_mutation().await;
        let binding = self.store.execution_binding(thread_id).await?;
        let cold = slot.state()?.is_none();
        if cold {
            let snapshot = self.loaded_threads.load_snapshot(thread_id, None).await?;
            *slot.state()? = Some(self.loaded_threads.install(snapshot));
        }
        let mut loaded = slot.state()?;
        let state = loaded
            .as_mut()
            .ok_or_else(|| CoreError::NotFound(thread_id.to_string()))?;
        binding.apply(&mut state.snapshot.execution_target);
        operation(state)
    }

    async fn record_batch(
        &self,
        snapshot: &mut ThreadSnapshot,
        events: Vec<ThreadEvent>,
    ) -> Result<(), CoreError> {
        self.record_command_batch(snapshot, events, BatchCommand::None)
            .await
    }

    async fn record_command_batch(
        &self,
        snapshot: &mut ThreadSnapshot,
        events: Vec<ThreadEvent>,
        command: BatchCommand,
    ) -> Result<(), CoreError> {
        let (next_snapshot, batch) = self
            .project_batch(Some(snapshot.clone()), &snapshot.thread_id, events, command)
            .await?;
        self.commit_batch(&batch).await?;
        *snapshot = next_snapshot;
        Ok(())
    }

    async fn project_batch(
        &self,
        snapshot: Option<ThreadSnapshot>,
        thread_id: &ThreadId,
        events: Vec<ThreadEvent>,
        command: BatchCommand,
    ) -> Result<
        (
            ThreadSnapshot,
            crate::message_checkpoint::PreparedThreadBatch,
        ),
        CoreError,
    > {
        self.project_batch_with_history(snapshot, thread_id, events, command, Vec::new())
            .await
    }

    async fn project_batch_with_history(
        &self,
        snapshot: Option<ThreadSnapshot>,
        thread_id: &ThreadId,
        events: Vec<ThreadEvent>,
        command: BatchCommand,
        history_prefixes: Vec<ash_history::HistoryPrefix>,
    ) -> Result<
        (
            ThreadSnapshot,
            crate::message_checkpoint::PreparedThreadBatch,
        ),
        CoreError,
    > {
        async {
            if events.is_empty() {
                return Err(CoreError::ThreadStore(ThreadStoreError::InvalidBatch(
                    "batch must contain at least one event".into(),
                )));
            }
            let expected_sequence = snapshot.as_ref().map_or(0, |snapshot| snapshot.sequence);
            let previous_turns = snapshot.as_ref().map(|snapshot| snapshot.turns.clone());
            let index_ready = !events
                .iter()
                .any(|event| matches!(event, ThreadEvent::ThreadHistoryMoved { .. }))
                && self.store.history_index_sequence(thread_id).await? == Some(expected_sequence);
            let changed_item_turns = events
                .iter()
                .filter_map(|event| match event {
                    ThreadEvent::ItemCompleted { turn_id, .. }
                    | ThreadEvent::ToolExecutionStarted { turn_id, .. } => Some(turn_id.clone()),
                    _ => None,
                })
                .collect::<BTreeSet<_>>();
            let input_time = if events.iter().any(|event| {
                matches!(
                    event,
                    ThreadEvent::ItemCompleted {
                        item: ThreadItem::UserMessage { .. },
                        ..
                    }
                )
            }) {
                self.sample_time_context()?
            } else {
                None
            };
            let mut reader =
                crate::history::HistoryReader::new(self.store.as_ref(), &history_prefixes);
            let mut projection = snapshot;
            let mut envelopes = Vec::with_capacity(events.len());
            let mut captures = Vec::<Box<dyn crate::CheckpointCapture>>::new();
            let batch_end = expected_sequence + events.len() as u64;
            let last_item_index = events
                .iter()
                .rposition(|event| matches!(event, ThreadEvent::ItemCompleted { .. }));
            for (index, mut event) in events.into_iter().enumerate() {
                // A send can finish preparation after another writer archived the Thread.
                // Check admission under the writer lease, without changing historical replay.
                if matches!(event, ThreadEvent::TurnAccepted { .. })
                    && projection
                        .as_ref()
                        .is_some_and(|thread| thread.status == ThreadStatus::Archived)
                {
                    return Err(CoreError::InvalidInput(
                        "Cannot start a Turn on an archived Thread".into(),
                    ));
                }
                let event_id = self.next_identifier("event");
                if let ThreadEvent::ItemCompleted {
                    turn_id,
                    item,
                    workspace_checkpoint,
                    checkpoint_after_sequence,
                    ..
                } = &mut event
                {
                    *checkpoint_after_sequence = Some(if last_item_index == Some(index) {
                        batch_end
                    } else {
                        expected_sequence + index as u64 + 1
                    });
                    if captures.is_empty() {
                        let source = self
                            .checkpoint_sources
                            .read()
                            .map_err(|_| {
                                CoreError::Journal("checkpoint source lock poisoned".into())
                            })?
                            .get(thread_id)
                            .cloned();
                        let capture: Box<dyn crate::CheckpointCapture> = match source {
                            Some(source) => {
                                source
                                    .upgrade()
                                    .ok_or_else(|| {
                                        CoreError::Journal("checkpoint source was disposed".into())
                                    })?
                                    .capture(thread_id, turn_id, item, &event_id)
                                    .await?
                            }
                            None => Box::new(crate::message_checkpoint::NoFilesCapture(
                                ash_protocol::WorkspaceCheckpoint::NoFiles,
                            )),
                        };
                        captures.push(capture);
                    }
                    *workspace_checkpoint = Some(captures[0].workspace().clone());
                }
                let recorded_at = self.timestamp()?.max(
                    projection
                        .as_ref()
                        .map_or(Timestamp(0), |snapshot| snapshot.recorded_at_floor),
                );
                let envelope = StoredEvent {
                    encoding: Default::default(),
                    time_context: if matches!(
                        &event,
                        ThreadEvent::ItemCompleted {
                            item: ThreadItem::UserMessage { .. },
                            ..
                        }
                    ) {
                        input_time.clone()
                    } else {
                        None
                    },
                    schema_version: CURRENT_STORED_EVENT_SCHEMA_VERSION,
                    event_id: EventId(event_id),
                    sequence: expected_sequence + index as u64 + 1,
                    thread_id: thread_id.clone(),
                    recorded_at,
                    command: match (&command, index) {
                        (BatchCommand::AtEvent { index, receipt }, event_index)
                            if index == &event_index =>
                        {
                            Some(receipt.clone())
                        }
                        (BatchCommand::AtEvents(receipts), event_index) => {
                            receipts.get(&event_index).cloned()
                        }
                        _ => None,
                    },
                    event,
                };
                projection = Some(reader.reduce(projection, &envelope).await?);
                envelopes.push(envelope);
            }
            let projection =
                projection.expect("a non-empty event batch always creates a projection");
            let catalog = thread_catalog_record(&projection);
            let history_index = projection.history_index(
                previous_turns.as_deref(),
                index_ready,
                &changed_item_turns,
            );
            Ok((
                projection,
                crate::message_checkpoint::PreparedThreadBatch {
                    captures,
                    data: ThreadEventBatch {
                        history_index: Some(history_index),
                        history_prefixes,
                        batch_id: self.next_identifier("batch"),
                        thread_id: thread_id.clone(),
                        expected_sequence,
                        events: envelopes,
                        catalog,
                    },
                },
            ))
        }
        .await
    }

    async fn commit_batch(
        &self,
        batch: &crate::message_checkpoint::PreparedThreadBatch,
    ) -> Result<AppendBatchResult, CoreError> {
        self.commit_batch_with_precondition(batch, None).await
    }

    async fn commit_batch_with_precondition(
        &self,
        batch: &crate::message_checkpoint::PreparedThreadBatch,
        precondition: Option<&ash_thread_store::ThreadEventPrecondition>,
    ) -> Result<AppendBatchResult, CoreError> {
        let extensions = {
            let registries = self
                .extensions
                .read()
                .map_err(|_| CoreError::Journal("extension registry lock poisoned".into()))?;
            registries
                .sessions
                .get(&batch.catalog.session_id)
                .unwrap_or(&registries.fallback)
                .clone()
        };
        let result = match precondition {
            Some(precondition) => self
                .store
                .append_batch_with_precondition(batch, precondition),
            None => self.store.append_batch(batch),
        }
        .await
        .map_err(CoreError::from)?;
        for capture in &batch.captures {
            capture.commit();
        }
        for stored in &batch.events {
            let context = ash_extension_api::ThreadContext {
                session_id: &batch.catalog.session_id,
                thread_id: &batch.thread_id,
                sequence: stored.sequence,
            };
            match &stored.event {
                ThreadEvent::ToolExecutionStarted {
                    turn_id,
                    tool_call_id,
                    action_digest,
                    policy_revision,
                    ..
                } => extensions.tool_changed(
                    context,
                    turn_id,
                    &ash_extension_api::ToolLifecycle::Started {
                        call_id: tool_call_id.clone(),
                        action_digest: action_digest.clone(),
                        policy_revision: policy_revision.clone(),
                    },
                ),
                ThreadEvent::ItemCompleted {
                    turn_id,
                    item:
                        ThreadItem::ToolResult {
                            tool_call_id,
                            is_error,
                            ..
                        },
                    ..
                } => extensions.tool_changed(
                    context,
                    turn_id,
                    &ash_extension_api::ToolLifecycle::Completed {
                        call_id: tool_call_id.clone(),
                        is_error: *is_error,
                    },
                ),
                _ => {}
            }
            use ash_extension_api::ThreadLifecycle;
            let lifecycle = match &stored.event {
                ThreadEvent::ThreadCreated { .. } => ThreadLifecycle::Created,
                ThreadEvent::ThreadArchived { .. } => ThreadLifecycle::Archived,
                ThreadEvent::ThreadRestored { .. } => ThreadLifecycle::Restored,
                ThreadEvent::TurnStarted { turn_id, .. } => {
                    ThreadLifecycle::TurnStarted(turn_id.clone())
                }
                ThreadEvent::TurnCompleted { turn_id, .. } => {
                    ThreadLifecycle::TurnCompleted(turn_id.clone())
                }
                ThreadEvent::TurnFailed { turn_id, .. } => {
                    ThreadLifecycle::TurnFailed(turn_id.clone())
                }
                ThreadEvent::TurnInterrupted { turn_id, .. } => {
                    ThreadLifecycle::TurnInterrupted(turn_id.clone())
                }
                _ => continue,
            };
            extensions.thread_changed(
                ash_extension_api::ThreadContext {
                    session_id: &batch.catalog.session_id,
                    thread_id: &batch.thread_id,
                    sequence: stored.sequence,
                },
                &lifecycle,
            );
        }
        Ok(result)
    }

    fn timestamp(&self) -> Result<Timestamp, CoreError> {
        Ok(Timestamp(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|error| CoreError::Journal(error.to_string()))?
                .as_millis(),
        ))
    }

    fn acquire_writer_lease(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<Box<dyn crate::LeaseGuard>>, CoreError> {
        self.writer_lease
            .as_ref()
            .map(|lease| lease.acquire(thread_id))
            .transpose()
    }

    pub(crate) fn next_identifier(&self, prefix: &str) -> String {
        let ordinal = self.next_id.fetch_add(1, Ordering::Relaxed);
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        format!("{prefix}_{timestamp:032x}_{ordinal:016x}")
    }
}

fn make_goal(
    thread_id: ThreadId,
    goal_id: String,
    objective: String,
    mut status: ThreadGoalStatus,
    token_budget: Option<u64>,
    tokens_used: u64,
) -> Result<ThreadGoal, CoreError> {
    if status.allows_usage_accounting() && token_budget.is_some_and(|budget| tokens_used >= budget)
    {
        status = ThreadGoalStatus::BudgetLimited;
    }
    let goal = ThreadGoal {
        thread_id,
        goal_id,
        objective,
        status,
        token_budget,
        tokens_used,
    };
    goal.validate().map_err(CoreError::InvalidInput)?;
    Ok(goal)
}

fn skill_is_within_ceiling(
    ceiling: Option<&[FrozenSkillActivation]>,
    activation: &FrozenSkillActivation,
) -> bool {
    ceiling.is_none_or(|ceiling| {
        ceiling.iter().any(|allowed| {
            allowed.id == activation.id
                && allowed.content_digest == activation.content_digest
                && allowed.catalog_generation == activation.catalog_generation
        })
    })
}

pub(crate) fn replay_host_activations(
    recorded: Option<&[FrozenSkillActivation]>,
    merged: &[FrozenSkillActivation],
) -> Vec<FrozenSkillActivation> {
    recorded
        .map(<[FrozenSkillActivation]>::to_vec)
        .unwrap_or_else(|| {
            merged
                .iter()
                .filter(|activation| activation.reason == SkillActivationReason::Automatic)
                .cloned()
                .collect()
        })
}

fn tool_content_preview(content: &[ContentPart]) -> String {
    content
        .iter()
        .map(|part| match part {
            ContentPart::Artifact { artifact } => std::borrow::Cow::Owned(artifact.model_text()),
            ContentPart::Text(text) => std::borrow::Cow::Borrowed(text.as_str()),
            ContentPart::ImageAttachment { .. } => std::borrow::Cow::Borrowed("[image]"),
            ContentPart::AudioAttachment { .. } | ContentPart::AudioUrl { .. } => {
                std::borrow::Cow::Borrowed("[audio]")
            }
            ContentPart::ImageUrl { .. } => std::borrow::Cow::Borrowed("[image]"),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn append_tool_repetition_reminder(text: &mut String, content: &mut Option<Vec<ContentPart>>) {
    if !text.trim().is_empty() {
        text.push_str("\n\n");
    }
    text.push_str(crate::tool_failure_streak::TOOL_REPETITION_REMINDER);
    if let Some(content) = content {
        content.push(ContentPart::Text(
            crate::tool_failure_streak::TOOL_REPETITION_REMINDER.into(),
        ));
    }
}

fn resolve_turn_advisor(
    advisor: Option<ash_protocol::AdvisorConfig>,
    model: Option<&ModelRef>,
    reasoning_effort: Option<ash_protocol::ReasoningEffort>,
) -> Result<Option<ash_protocol::AdvisorConfig>, CoreError> {
    if let Some(config) = &advisor {
        config
            .validate()
            .map_err(|message| CoreError::InvalidInput(message.into()))?;
    }
    Ok(advisor.and_then(|config| config.resolve_for_chat(model, reasoning_effort)))
}

fn validate_command_id(command_id: &CommandId) -> Result<(), CoreError> {
    if command_id.as_str().trim().is_empty() {
        Err(CoreError::InvalidInput(
            "command ID must be non-empty".into(),
        ))
    } else {
        Ok(())
    }
}

fn validate_thread_title(command_id: &CommandId, title: &str) -> Result<(), CoreError> {
    validate_command_id(command_id)?;
    if title.trim().is_empty() {
        return Err(CoreError::InvalidInput(
            "Thread title must be non-empty".into(),
        ));
    }
    Ok(())
}

/// Returns the index of the cancellation event that carries the command receipt.
fn append_turn_interruption(
    events: &mut Vec<ThreadEvent>,
    thread_id: &ThreadId,
    turn: &crate::TurnSnapshot,
) -> usize {
    if let Some(interaction) = &turn.pending_interaction {
        events.push(ThreadEvent::InteractionCancelled {
            thread_id: thread_id.clone(),
            turn_id: turn.turn_id.clone(),
            request_id: interaction.request_id.clone(),
            reason: InteractionCancelReason::TurnInterrupted,
        });
    }
    let index = events.len();
    events.push(ThreadEvent::TurnCancelling {
        thread_id: thread_id.clone(),
        turn_id: turn.turn_id.clone(),
    });
    events.push(ThreadEvent::TurnInterrupted {
        thread_id: thread_id.clone(),
        turn_id: turn.turn_id.clone(),
        error: None,
    });
    index
}

fn command_thread_id(prefix: &str, command_id: &CommandId) -> Result<ThreadId, CoreError> {
    ThreadId::new(format!("{prefix}:{}", command_id.as_str()))
        .map_err(|error| CoreError::InvalidInput(error.to_string()))
}

fn validate_policy_revision(policy_revision: &str) -> Result<(), CoreError> {
    if policy_revision.trim().is_empty() {
        Err(CoreError::InvalidInput(
            "Turn policy revision must be non-empty".into(),
        ))
    } else {
        Ok(())
    }
}

fn validate_request_id(request_id: &RequestId) -> Result<(), CoreError> {
    if request_id.as_str().trim().is_empty() {
        Err(CoreError::InvalidInput(
            "request ID must be non-empty".into(),
        ))
    } else {
        Ok(())
    }
}

fn resolution_command(request: &ResolveTurnInteractionRequest) -> ThreadCommand {
    match &request.response {
        AgentResponse::ToolResultReview { response } => ThreadCommand::ResolveToolResultReview {
            turn_id: request.turn_id.clone(),
            request_id: request.request_id.clone(),
            response: response.clone(),
        },
        AgentResponse::Approval { response } => ThreadCommand::ResolveApproval {
            turn_id: request.turn_id.clone(),
            request_id: request.request_id.clone(),
            response: response.clone(),
        },
        AgentResponse::Permissions { response } => ThreadCommand::ResolvePermissions {
            turn_id: request.turn_id.clone(),
            request_id: request.request_id.clone(),
            response: response.clone(),
        },
        AgentResponse::UserInput { response } => ThreadCommand::ResolveUserInput {
            turn_id: request.turn_id.clone(),
            request_id: request.request_id.clone(),
            response: response.clone(),
        },
        AgentResponse::DynamicTool { response } => ThreadCommand::ResolveDynamicTool {
            turn_id: request.turn_id.clone(),
            request_id: request.request_id.clone(),
            response: response.clone(),
        },
    }
}

fn validate_thread_expectation(
    expectation: SequenceExpectation,
    actual: u64,
) -> Result<(), CoreError> {
    match expectation {
        SequenceExpectation::Any => Ok(()),
        SequenceExpectation::Exact(expected) if expected == actual => Ok(()),
        SequenceExpectation::Exact(expected) => {
            Err(CoreError::ThreadStore(ThreadStoreError::SequenceConflict {
                expected,
                actual,
            }))
        }
    }
}

fn fork_origin(
    source_thread_id: &ThreadId,
    parent_sequence: u64,
    comparison: bool,
) -> ThreadOrigin {
    let parent_thread_id = source_thread_id.clone();
    if comparison {
        ThreadOrigin::Comparison {
            parent_thread_id,
            parent_sequence,
        }
    } else {
        ThreadOrigin::Fork {
            parent_thread_id,
            parent_sequence,
        }
    }
}

fn matching_created_thread(
    snapshot: &ThreadSnapshot,
    request: &CreateThreadRequest,
    access: SessionAccess,
) -> Result<ThreadSnapshot, CoreError> {
    if snapshot.session_id == request.session_id
        && snapshot.access == access
        && snapshot.agent_id == request.agent_id
        && snapshot.origin == request.origin
        && snapshot.thread_id == request.thread_id
        && snapshot.creation_title == request.title
        && snapshot.execution_target == request.execution_target
        && snapshot.agent.as_ref() == request.agent.as_ref()
    {
        Ok(snapshot.clone())
    } else {
        Err(CoreError::CommandConflict)
    }
}

fn thread_catalog_record(snapshot: &ThreadSnapshot) -> ThreadCatalogRecord {
    ThreadCatalogRecord {
        binding: agent_graph_store::ThreadBinding {
            agent_id: snapshot.agent_id.clone(),
            session_id: snapshot.session_id.clone(),
            thread_id: snapshot.thread_id.clone(),
            origin: snapshot.origin.clone(),
        },
        session_id: snapshot.session_id.clone(),
        access: snapshot.access,
        catalog_hidden: snapshot.catalog_hidden,
        preview: crate::thread_title::preview(snapshot),
        thread: SessionThread {
            origin: match &snapshot.origin {
                origin @ ThreadOrigin::SideChat {
                    presentation: Some(ash_protocol::SideChatPresentation::Inline),
                    ..
                } => Some(origin.clone()),
                _ => None,
            },
            recap: snapshot.recap.as_ref().map(|recap| recap.text.clone()),
            manager: None,
            thread_id: snapshot.thread_id.clone(),
            title: snapshot.title.clone(),
            created_at_unix_ms: snapshot.created_at_unix_ms,
            last_activity_at_unix_ms: Some(
                snapshot
                    .turns
                    .iter()
                    .map(|turn| turn.status_changed_at_unix_ms)
                    .max()
                    .unwrap_or(0)
                    .max(snapshot.created_at_unix_ms),
            ),
            completed_turn_duration_ms: snapshot.completed_turn_duration_ms(),
            active_turn_started_at_unix_ms: snapshot.active_turn_started_at_unix_ms(),
            usage: snapshot.usage.clone(),
            parent_thread_id: snapshot.parent_thread_id.clone(),
            forked_from_id: snapshot.forked_from_id.clone(),
            status: snapshot.status,
        },
        execution_target: snapshot.execution_target.clone(),
        directory_configured: snapshot.directory_configured,
        model: snapshot.turns.last().and_then(|turn| turn.model.clone()),
        resumable_model_providers: Some(crate::thread_reducer::resumable_model_providers(snapshot)),
        sequence: snapshot.sequence,
        manager: thread_manager_info(snapshot),
        archived_at_unix_ms: snapshot.archived_at_unix_ms,
        stopped: snapshot.archive_reason == Some(ash_protocol::ThreadArchiveReason::Stopped),
        requires_startup_recovery: thread_requires_startup_recovery(snapshot),
    }
}

fn thread_requires_startup_recovery(snapshot: &ThreadSnapshot) -> bool {
    snapshot
        .goal
        .as_ref()
        .is_some_and(|goal| goal.status.is_active())
        || snapshot
            .hook_runs
            .iter()
            .any(|run| run.status == ash_protocol::HookRunStatus::Running)
        || snapshot.has_active_turn()
}

fn thread_manager_info(snapshot: &ThreadSnapshot) -> SessionManagerInfo {
    if snapshot.status == ThreadStatus::Archived {
        let archived_at = snapshot
            .archived_at_unix_ms
            .unwrap_or(snapshot.created_at_unix_ms);
        let completed_at = latest_catalog_turn(snapshot, |_| true)
            .filter(|turn| turn.status == TurnStatus::Completed)
            .map(|turn| turn.status_changed_at_unix_ms)
            .unwrap_or(archived_at);
        return SessionManagerInfo {
            status: if snapshot.archive_reason == Some(ash_protocol::ThreadArchiveReason::Stopped) {
                SessionManagerStatus::Stopped
            } else {
                SessionManagerStatus::Completed
            },
            status_changed_at_unix_ms: if snapshot.archive_reason
                == Some(ash_protocol::ThreadArchiveReason::Stopped)
            {
                archived_at
            } else {
                completed_at
            },
            activity: None,
            summary: None,
            ready_result: None,
        };
    }
    if let Some(turn) = latest_catalog_turn(snapshot, |status| {
        matches!(
            status,
            TurnStatus::WaitingForApproval
                | TurnStatus::WaitingForUserInput
                | TurnStatus::WaitingForCapability
        )
    }) {
        return SessionManagerInfo {
            status: SessionManagerStatus::NeedsInput,
            status_changed_at_unix_ms: turn.status_changed_at_unix_ms,
            activity: turn.pending_interaction.as_ref().map(|interaction| {
                SessionManagerActivity::Question {
                    text: interaction_question(&interaction.request),
                }
            }),
            summary: None,
            ready_result: None,
        };
    }
    if let Some(turn) = latest_catalog_turn(snapshot, |status| {
        matches!(
            status,
            TurnStatus::Created | TurnStatus::Running | TurnStatus::Cancelling
        )
    }) {
        return SessionManagerInfo {
            status: SessionManagerStatus::Working,
            status_changed_at_unix_ms: turn.status_changed_at_unix_ms,
            activity: working_operation(snapshot, turn),
            summary: None,
            ready_result: if turn.status == TurnStatus::Running {
                turn.ready_result.clone()
            } else {
                None
            },
        };
    }
    let Some(turn) = latest_catalog_turn(snapshot, |_| true) else {
        return SessionManagerInfo {
            status: SessionManagerStatus::Idle,
            status_changed_at_unix_ms: snapshot.created_at_unix_ms,
            activity: None,
            summary: None,
            ready_result: None,
        };
    };
    let (status, activity) = match turn.status {
        TurnStatus::Failed => (
            SessionManagerStatus::Failed,
            turn.failure
                .as_ref()
                .map(|failure| SessionManagerActivity::Failure {
                    text: failure.message.clone(),
                }),
        ),
        TurnStatus::Interrupted => (SessionManagerStatus::Stopped, None),
        TurnStatus::Completed => (SessionManagerStatus::ReadyForReview, None),
        _ => (SessionManagerStatus::Idle, None),
    };
    SessionManagerInfo {
        status,
        status_changed_at_unix_ms: turn.status_changed_at_unix_ms,
        activity,
        summary: None,
        ready_result: None,
    }
}

fn latest_catalog_turn(
    snapshot: &ThreadSnapshot,
    accepts: impl Fn(TurnStatus) -> bool,
) -> Option<&crate::TurnSnapshot> {
    snapshot
        .turns
        .iter()
        .filter(|turn| accepts(turn.status))
        .max_by_key(|turn| turn.status_changed_at_unix_ms)
}

fn interaction_question(request: &AgentRequest) -> String {
    match request {
        AgentRequest::ToolResultReview { request } => request.review.reason.clone(),
        AgentRequest::Approval { request } => request.reason.clone(),
        AgentRequest::Permissions { request } => request.reason.clone(),
        AgentRequest::UserInput { request } => request
            .questions
            .first()
            .map(|question| question.question.clone())
            .unwrap_or_else(|| "Waiting for user input".into()),
        AgentRequest::DynamicTool { call } => format!("Run {}?", call.name),
    }
}

fn working_operation(
    snapshot: &ThreadSnapshot,
    turn: &crate::TurnSnapshot,
) -> Option<SessionManagerActivity> {
    let unresolved_tool = snapshot.pending_tool_calls(&turn.turn_id).find_map(|item| {
        if let ThreadItem::ToolCall { name, .. } = item {
            Some(format!("Running {name}"))
        } else {
            None
        }
    });
    let text = unresolved_tool.or_else(|| {
        turn.plan.as_ref().and_then(|plan| {
            plan.steps
                .iter()
                .find(|step| step.status == ash_protocol::PlanStepStatus::InProgress)
                .map(|step| step.step.clone())
        })
    })?;
    Some(SessionManagerActivity::Operation { text })
}

#[derive(Default)]
pub struct InMemoryThreadStore(Mutex<InMemoryThreadStoreState>);

#[derive(Default)]
struct InMemoryThreadStoreState {
    environment_ids: BTreeMap<SessionId, ash_environment_id::EnvironmentIdMap>,
    history_indices: BTreeMap<ThreadId, MemoryHistoryIndex>,
    checkpoint_cleanup: BTreeMap<String, ash_protocol::RepositoryCheckpoint>,
    prefixes: BTreeMap<String, ash_history::HistoryPrefix>,
    agents: BTreeMap<ash_protocol::AgentId, agent_graph_store::AgentRecord>,
    threads: BTreeMap<ThreadId, Vec<StoredEvent>>,
    usage: Vec<(SessionAccess, ModelUsageEvent)>,
    usage_labels: BTreeMap<SessionId, String>,
    usage_label_data: BTreeMap<String, ash_protocol::ModelUsageLabel>,
    usage_invocations: std::collections::BTreeSet<ash_protocol::ModelInvocationId>,
    next_usage_label: u64,
    catalog: BTreeMap<ThreadId, ThreadCatalogRecord>,
    batch_ids: BTreeSet<String>,
}

struct MemoryHistoryIndex {
    header: ash_thread_store::ThreadHistoryIndexUpdate,
    turns: BTreeMap<usize, ash_thread_store::ThreadHistoryTurn>,
}

fn update_memory_history_index(
    indices: &mut BTreeMap<ThreadId, MemoryHistoryIndex>,
    index: &ash_thread_store::ThreadHistoryIndexUpdate,
) {
    let header = ash_thread_store::ThreadHistoryIndexUpdate {
        thread: index.thread.clone(),
        turn_count: index.turn_count,
        pending_interactions: index.pending_interactions.clone(),
        agent_tree: index.agent_tree.clone(),
        voice_transcripts: index.voice_transcripts.clone(),
        turns: Vec::new(),
        mode: index.mode,
    };
    let current = indices
        .entry(index.thread.thread_id.clone())
        .or_insert_with(|| MemoryHistoryIndex {
            header: header.clone(),
            turns: BTreeMap::new(),
        });
    if index.mode == ash_thread_store::ThreadHistoryIndexMode::Replace {
        current.turns.clear();
    }
    for turn in &index.turns {
        current.turns.insert(turn.ordinal, turn.clone());
    }
    current.header = header;
}

impl InMemoryThreadStore {
    pub fn events(&self) -> Vec<StoredEvent> {
        self.0
            .lock()
            .expect("in-memory Thread store lock should not be poisoned")
            .threads
            .values()
            .flatten()
            .cloned()
            .collect()
    }
}

impl InMemoryThreadStoreState {
    fn record_usage(&mut self, access: SessionAccess, event: ModelUsageEvent) {
        if let Some(id) = &event.invocation_id
            && !self.usage_invocations.insert(id.clone())
        {
            return;
        }
        self.usage.push((access, event));
    }
}

#[async_trait::async_trait]
impl UsageStore for InMemoryThreadStore {
    async fn session_label(
        &self,
        session: &SessionId,
    ) -> Result<Option<ash_protocol::ModelUsageLabel>, UsageStoreError> {
        let state = self
            .0
            .lock()
            .map_err(|_| UsageStoreError("in-memory store lock poisoned".into()))?;
        Ok(state
            .usage_labels
            .get(session)
            .and_then(|id| state.usage_label_data.get(id))
            .cloned())
    }

    async fn clear_usage(&self) -> Result<u64, UsageStoreError> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| UsageStoreError("in-memory store lock poisoned".into()))?;
        let removed = state.usage.len() as u64;
        state.usage.clear();
        state.usage_invocations.clear();
        state
            .usage_label_data
            .retain(|_, label| label.deleted_at_unix_ms.is_none());
        Ok(removed)
    }

    async fn record_usage(
        &self,
        access: SessionAccess,
        event: ModelUsageEvent,
    ) -> Result<(), UsageStoreError> {
        self.0
            .lock()
            .map_err(|_| UsageStoreError("in-memory store lock poisoned".into()))?
            .record_usage(access, event);
        Ok(())
    }

    async fn visit_model_usage(
        &self,
        range: std::ops::Range<u64>,
        access: Option<SessionAccess>,
        visit: &mut (dyn FnMut(ModelUsageEvent) -> Result<(), UsageStoreError> + Send),
    ) -> Result<(), UsageStoreError> {
        let state = self
            .0
            .lock()
            .map_err(|_| UsageStoreError("in-memory store lock poisoned".into()))?;
        for (scope, event) in &state.usage {
            if access.is_none_or(|access| access == *scope)
                && range.contains(&event.completed_at_ms)
            {
                let mut event = event.clone();
                event.label = event
                    .label
                    .and_then(|label| state.usage_label_data.get(&label.id).cloned());
                visit(event)?;
            }
        }
        Ok(())
    }
}

#[async_trait::async_trait]
impl ThreadStore for InMemoryThreadStore {
    async fn environment_ids(
        &self,
        session_id: &SessionId,
        registered: &[ash_environment_id::RegisteredEnvironmentId],
    ) -> Result<Vec<ash_environment_id::EnvironmentIdPair>, ThreadStoreError> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let root = ThreadId::new(session_id.as_str())
            .map_err(|error| ThreadStoreError::Storage(error.to_string()))?;
        if state
            .catalog
            .get(&root)
            .is_none_or(|record| &record.session_id != session_id)
        {
            return Err(ThreadStoreError::Storage("Session does not exist".into()));
        }
        let ids = state.environment_ids.entry(session_id.clone()).or_default();
        Ok(registered
            .iter()
            .cloned()
            .map(|id| ids.get_or_assign(id))
            .collect())
    }

    async fn load_range(
        &self,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ash_thread_store::ThreadEventPage, ThreadStoreError> {
        if !(1..=500).contains(&limit) {
            return Err(ThreadStoreError::InvalidBatch(
                "event range limit must be 1..500".into(),
            ));
        }
        let state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let events = state
            .threads
            .get(thread_id)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let current_sequence = events.last().map_or(0, |event| event.sequence);
        if after > current_sequence {
            return Err(ThreadStoreError::InvalidBatch(
                "event cursor exceeds committed history".into(),
            ));
        }
        let start = after as usize;
        Ok(ash_thread_store::ThreadEventPage {
            events: events[start..(start + limit).min(events.len())].to_vec(),
            current_sequence,
        })
    }

    async fn history_index_sequence(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Option<u64>, ThreadStoreError> {
        let state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        Ok(state
            .history_indices
            .get(thread_id)
            .map(|index| index.header.thread.sequence))
    }

    async fn read_history_page(
        &self,
        thread_id: &ThreadId,
        window: &ash_thread_store::ThreadHistoryWindow,
    ) -> Result<Option<ash_thread_store::ThreadHistoryPage>, ThreadStoreError> {
        let state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let Some(index) = state.history_indices.get(thread_id) else {
            return Ok(None);
        };
        if state
            .threads
            .get(thread_id)
            .and_then(|events| events.last())
            .map(|event| event.sequence)
            != Some(index.header.thread.sequence)
        {
            return Ok(None);
        }
        let (end, limit) = match window {
            ash_thread_store::ThreadHistoryWindow::Latest { turn_limit } => {
                (index.header.turn_count, turn_limit.get() as usize)
            }
            ash_thread_store::ThreadHistoryWindow::Before {
                turn_id,
                turn_limit,
            } => (
                index
                    .turns
                    .iter()
                    .find(|(_, entry)| &entry.turn.turn_id == turn_id)
                    .map(|(ordinal, _)| *ordinal)
                    .ok_or_else(|| ThreadStoreError::InvalidBatch("unknown history Turn".into()))?,
                turn_limit.get() as usize,
            ),
        };
        let start = end.saturating_sub(limit);
        let mut thread = index.header.thread.clone();
        let mut transcript = core_api::ThreadTranscriptMetadata {
            voice_transcripts: index.header.voice_transcripts.clone(),
            message_times: BTreeMap::new(),
        };
        for (_, entry) in index.turns.range(start..end) {
            thread.turns.push(entry.turn.clone());
            transcript.message_times.extend(
                entry
                    .message_times
                    .iter()
                    .map(|(id, time)| (id.clone(), *time)),
            );
        }
        Ok(Some(ash_thread_store::ThreadHistoryPage {
            thread,
            has_older_turns: start > 0,
            pending_interactions: index.header.pending_interactions.clone(),
            agent_tree: Some(index.header.agent_tree.clone()),
            transcript: Some(transcript),
        }))
    }

    async fn backfill_history_index(
        &self,
        index: &ash_thread_store::ThreadHistoryIndexUpdate,
    ) -> Result<(), ThreadStoreError> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let actual = state
            .threads
            .get(&index.thread.thread_id)
            .and_then(|events| events.last())
            .map_or(0, |event| event.sequence);
        if actual != index.thread.sequence {
            return Err(ThreadStoreError::SequenceConflict {
                expected: index.thread.sequence,
                actual,
            });
        }
        update_memory_history_index(&mut state.history_indices, index);
        Ok(())
    }

    async fn recent_tool_calls(
        &self,
        query: &ash_thread_store::RecentToolCallsQuery,
    ) -> Result<ash_thread_store::RecentToolCalls, ThreadStoreError> {
        let state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let mut calls = Vec::new();
        for catalog in state.catalog.values() {
            if catalog.execution_target
                != Some(ash_protocol::SessionExecutionTarget::Local {
                    root: query.root.clone(),
                })
            {
                continue;
            }
            if let Some(events) = state.threads.get(&catalog.thread.thread_id) {
                let completed = events
                    .iter()
                    .filter(|event| event.recorded_at.0 <= u128::from(query.until_unix_ms))
                    .filter_map(|event| match &event.event {
                        ThreadEvent::ItemCompleted {
                            item:
                                ThreadItem::ToolResult {
                                    tool_call_id,
                                    turn_id,
                                    is_error: false,
                                    ..
                                },
                            ..
                        } => Some(((tool_call_id, turn_id), event.sequence)),
                        _ => None,
                    })
                    .collect::<BTreeMap<_, _>>();
                calls.extend(
                    events
                        .iter()
                        .filter(|event| {
                            event.recorded_at.0 >= u128::from(query.since_unix_ms)
                                && event.recorded_at.0 <= u128::from(query.until_unix_ms)
                        })
                        .filter_map(|event| {
                            ash_thread_store::RecentToolCall::from_event(&catalog.session_id, event)
                        })
                        .filter(|call| {
                            completed
                                .get(&(&call.tool_call_id, &call.turn_id))
                                .is_some_and(|sequence| *sequence > call.sequence)
                        }),
                );
            }
        }
        calls.sort_by(|left, right| {
            right
                .recorded_at_unix_ms
                .cmp(&left.recorded_at_unix_ms)
                .then_with(|| left.session_id.cmp(&right.session_id))
                .then_with(|| left.thread_id.cmp(&right.thread_id))
                .then_with(|| right.sequence.cmp(&left.sequence))
        });
        let sessions_available = calls
            .iter()
            .map(|call| &call.session_id)
            .collect::<BTreeSet<_>>()
            .len() as u64;
        let mut sessions = Vec::new();
        calls.retain(|call| {
            if sessions.contains(&call.session_id) {
                return true;
            }
            if sessions.len() == query.sessions as usize {
                return false;
            }
            sessions.push(call.session_id.clone());
            true
        });
        let commands_available = calls.len() as u64;
        let mut per_session = BTreeMap::<SessionId, u32>::new();
        let mut ranked = calls
            .into_iter()
            .filter_map(|call| {
                let rank = per_session.entry(call.session_id.clone()).or_default();
                *rank += 1;
                (*rank <= query.commands_per_session).then_some((*rank, call))
            })
            .collect::<Vec<_>>();
        ranked.sort_by_key(|(rank, call)| {
            (
                *rank,
                std::cmp::Reverse(call.recorded_at_unix_ms),
                call.session_id.clone(),
                call.thread_id.clone(),
                std::cmp::Reverse(call.sequence),
            )
        });
        let mut bytes = 0;
        let calls = ranked
            .into_iter()
            .take(ash_thread_store::MAX_RECENT_TOOL_CALLS)
            .take_while(|(_, call)| {
                bytes += call.arguments_json.len();
                bytes <= ash_thread_store::MAX_RECENT_ARGUMENT_TOTAL_BYTES
            })
            .map(|(_, call)| call)
            .collect();
        Ok(ash_thread_store::RecentToolCalls {
            calls,
            sessions_available,
            commands_available,
        })
    }

    async fn pending_checkpoint_cleanup(
        &self,
    ) -> Result<Vec<(String, ash_protocol::RepositoryCheckpoint)>, ThreadStoreError> {
        Ok(self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?
            .checkpoint_cleanup
            .iter()
            .map(|(key, point)| (key.clone(), point.clone()))
            .collect())
    }
    async fn acknowledge_checkpoint_cleanup(&self, key: &str) -> Result<(), ThreadStoreError> {
        self.0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?
            .checkpoint_cleanup
            .remove(key);
        Ok(())
    }
    async fn load_history_prefix(
        &self,
        reference: &ash_protocol::HistoryPrefixRef,
    ) -> Result<ash_history::HistoryPrefix, ThreadStoreError> {
        let state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let prefix = state
            .prefixes
            .get(reference.digest.as_str())
            .ok_or_else(|| ThreadStoreError::Storage("history prefix is missing".into()))?;
        prefix
            .validate(reference)
            .map_err(ThreadStoreError::Storage)?;
        Ok(prefix.clone())
    }

    async fn list_session_thread_ids(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, ThreadStoreError> {
        Ok(self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?
            .catalog
            .values()
            .filter(|record| &record.session_id == session_id)
            .map(|record| record.thread.thread_id.clone())
            .collect())
    }
    async fn list_thread_ids(&self) -> Result<Vec<ThreadId>, ThreadStoreError> {
        Ok(self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?
            .threads
            .keys()
            .cloned()
            .collect())
    }

    async fn load(&self, thread_id: &ThreadId) -> Result<Vec<StoredEvent>, ThreadStoreError> {
        Ok(self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?
            .threads
            .get(thread_id)
            .cloned()
            .unwrap_or_default())
    }

    async fn list_catalog(&self) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
        Ok(self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?
            .catalog
            .values()
            .cloned()
            .collect())
    }

    async fn list_sessions(&self) -> Result<Vec<Session>, ThreadStoreError> {
        let mut grouped = BTreeMap::<SessionId, Vec<ThreadCatalogRecord>>::new();
        for record in self.list_catalog().await? {
            grouped
                .entry(record.session_id.clone())
                .or_default()
                .push(record);
        }
        grouped
            .into_values()
            .filter(|records| !records.iter().any(|record| record.catalog_hidden))
            .map(session_from_catalog)
            .collect()
    }

    async fn read_session(
        &self,
        session_id: &SessionId,
    ) -> Result<Option<Session>, ThreadStoreError> {
        let records = self.session_catalog(session_id).await?;
        if records.is_empty() {
            Ok(None)
        } else {
            session_from_catalog(records).map(Some)
        }
    }

    async fn session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
        Ok(self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?
            .catalog
            .values()
            .filter(|record| &record.session_id == session_id)
            .cloned()
            .collect())
    }

    async fn backfill_catalog(&self, record: &ThreadCatalogRecord) -> Result<(), ThreadStoreError> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let actual = state
            .threads
            .get(&record.thread.thread_id)
            .and_then(|events| events.last())
            .map_or(0, |event| event.sequence);
        if actual != record.sequence || actual == 0 {
            return Err(ThreadStoreError::SequenceConflict {
                expected: record.sequence,
                actual,
            });
        }
        if state
            .catalog
            .get(&record.thread.thread_id)
            .is_some_and(|existing| existing.binding != record.binding)
        {
            return Err(ThreadStoreError::InvalidBatch(
                "Thread Agent identity and origin are immutable".into(),
            ));
        }
        state
            .agents
            .entry(record.binding.agent_id.clone())
            .or_insert_with(|| agent_graph_store::AgentRecord {
                agent_id: record.binding.agent_id.clone(),
                created_at_unix_ms: record.thread.created_at_unix_ms,
            });
        state
            .catalog
            .insert(record.thread.thread_id.clone(), record.clone());
        Ok(())
    }

    async fn rebuild_session(&self, _: &SessionId) -> Result<(), ThreadStoreError> {
        Ok(())
    }

    async fn delete_session(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadId>, ThreadStoreError> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let before = memory_checkpoints(&state)?;
        state.environment_ids.remove(session_id);
        if let Some(id) = state.usage_labels.remove(session_id)
            && let Some(label) = state.usage_label_data.get_mut(&id)
        {
            label.status = ash_protocol::ModelUsageSessionStatus::Deleted;
            label.deleted_at_unix_ms = Some(
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64,
            );
        }
        let thread_ids = state
            .catalog
            .iter()
            .filter(|(_, record)| &record.session_id == session_id)
            .map(|(thread_id, _)| thread_id.clone())
            .collect::<Vec<_>>();
        for thread_id in &thread_ids {
            state.catalog.remove(thread_id);
            state.threads.remove(thread_id);
            state.history_indices.remove(thread_id);
        }
        let mut retained = BTreeSet::new();
        let mut pending = state
            .threads
            .values()
            .flatten()
            .flat_map(|event| {
                event
                    .event
                    .history_prefixes()
                    .map(|prefix| prefix.digest.as_str().to_string())
            })
            .collect::<Vec<_>>();
        while let Some(digest) = pending.pop() {
            if !retained.insert(digest.clone()) {
                continue;
            }
            if let Some(prefix) = state.prefixes.get(&digest) {
                pending.extend(prefix.events.iter().flat_map(|event| {
                    event
                        .event
                        .history_prefixes()
                        .map(|prefix| prefix.digest.as_str().to_string())
                }));
            }
        }
        state.prefixes.retain(|digest, _| retained.contains(digest));
        let after = memory_checkpoints(&state)?;
        state.checkpoint_cleanup.extend(
            before
                .into_iter()
                .filter(|(key, _)| !after.contains_key(key)),
        );
        Ok(thread_ids)
    }

    async fn append_batch(
        &self,
        batch: &ThreadEventBatch,
    ) -> Result<AppendBatchResult, ThreadStoreError> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        if batch
            .events
            .iter()
            .any(|event| matches!(event.event, ThreadEvent::ThreadDirectoryChanged { .. }))
        {
            let mut members = state
                .catalog
                .values()
                .filter(|record| record.session_id == batch.catalog.session_id);
            if members
                .next()
                .is_none_or(|record| record.thread.thread_id != batch.thread_id)
                || members.next().is_some()
            {
                return Err(ThreadStoreError::InvalidBatch(
                    "Directory change requires a single-conversation Session".into(),
                ));
            }
        }
        let (result, staged) = state.prepare_batch(batch)?;
        state.apply_batch(batch, staged);
        Ok(result)
    }

    async fn bind_session_directory(
        &self,
        session: &SessionId,
        batches: &[&ThreadEventBatch],
    ) -> Result<(), ThreadStoreError> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| ThreadStoreError::Storage("in-memory store lock poisoned".into()))?;
        let members = state
            .catalog
            .values()
            .filter(|record| &record.session_id == session)
            .cloned()
            .collect::<Vec<_>>();
        ash_thread_store::validate_session_directory_binding(session, &members, batches)?;
        let mut identifiers = BTreeSet::new();
        let mut events = BTreeSet::new();
        let mut prepared = Vec::with_capacity(batches.len());
        for batch in batches {
            if !identifiers.insert(&batch.batch_id) || !events.insert(&batch.events[0].event_id.0) {
                return Err(ThreadStoreError::InvalidBatch(
                    "Duplicate directory binding batch".into(),
                ));
            }
            prepared.push(state.prepare_batch(batch)?.1);
        }
        for (batch, staged) in batches.iter().zip(prepared) {
            state.apply_batch(batch, staged);
        }
        Ok(())
    }
}

struct StagedBatch {
    prefixes: BTreeMap<String, ash_history::HistoryPrefix>,
    usage: Vec<ModelUsageEvent>,
}

impl InMemoryThreadStoreState {
    fn prepare_batch(
        &self,
        batch: &ThreadEventBatch,
    ) -> Result<(AppendBatchResult, StagedBatch), ThreadStoreError> {
        let staged = batch
            .history_prefixes
            .iter()
            .map(|prefix| {
                prefix
                    .reference()
                    .map(|reference| (reference.digest.as_str().to_string(), prefix.clone()))
                    .map_err(ThreadStoreError::Storage)
            })
            .collect::<Result<BTreeMap<_, _>, _>>()?;
        for event in batch.events.iter().chain(
            batch
                .history_prefixes
                .iter()
                .flat_map(|prefix| prefix.events.iter()),
        ) {
            for prefix in event.event.history_prefixes() {
                staged
                    .get(prefix.digest.as_str())
                    .or_else(|| self.prefixes.get(prefix.digest.as_str()))
                    .ok_or_else(|| ThreadStoreError::Storage("history prefix is missing".into()))?
                    .validate(prefix)
                    .map_err(ThreadStoreError::Storage)?;
            }
        }
        if batch.expected_sequence == 0
            && batch.thread_id.as_str() != batch.catalog.session_id.as_str()
        {
            let root = ThreadId::new(batch.catalog.session_id.as_str())
                .map_err(|e| ThreadStoreError::InvalidBatch(e.to_string()))?;
            ash_thread_store::validate_new_thread_directory(
                self.catalog.get(&root),
                &batch.catalog,
            )?;
        }
        if self.batch_ids.contains(&batch.batch_id) {
            return Err(ThreadStoreError::InvalidBatch(
                "batch ID already exists".into(),
            ));
        }
        if let Some(previous) = self.catalog.get(&batch.thread_id) {
            let mut expected = previous.binding.clone();
            if let [stored] = batch.events.as_slice()
                && let ThreadEvent::ThreadMovedToSession {
                    source_session_id,
                    destination_session_id,
                    ..
                } = &stored.event
                && source_session_id == &expected.session_id
            {
                let active_root = |session: &SessionId| {
                    self.catalog.values().find(|record| {
                        &record.session_id == session
                            && record.thread.thread_id.as_str() == session.as_str()
                            && record.thread.status == ash_protocol::ThreadStatus::Active
                    })
                };
                if ash_protocol::SessionSource::from_session_id(source_session_id).is_some()
                    || ash_protocol::SessionSource::from_session_id(destination_session_id)
                        .is_some()
                    || active_root(source_session_id).is_none()
                    || !active_root(destination_session_id)
                        .is_some_and(|root| root.execution_target == batch.catalog.execution_target)
                    || self.catalog.values().any(|record| {
                        &record.session_id == source_session_id
                            && record.binding.source_thread_id() == Some(&batch.thread_id)
                    })
                {
                    return Err(ThreadStoreError::InvalidBatch(
                        "Thread move requires two active Sessions with the same execution target"
                            .into(),
                    ));
                }
                expected.session_id = destination_session_id.clone();
            }
            if expected != batch.catalog.binding {
                return Err(ThreadStoreError::InvalidBatch(
                    "Thread Agent identity and origin are immutable".into(),
                ));
            }
        } else if let Some(source) = batch.catalog.binding.source_thread_id() {
            let source = self.catalog.get(source).ok_or_else(|| {
                ThreadStoreError::InvalidBatch("Thread origin does not exist".into())
            })?;
            ash_thread_store::validate_binding_source(&batch.catalog, source)?;
            if let ThreadOrigin::Replacement {
                source_thread_id, ..
            } = &batch.catalog.binding.origin
            {
                if self.catalog.values().any(|record| matches!(&record.binding.origin,
                    ThreadOrigin::Replacement { source_thread_id: replaced, .. } if replaced == source_thread_id)) {
                    return Err(ThreadStoreError::InvalidBatch("Thread already has a replacement".into()));
                }
            }
        }
        let actual_sequence = self
            .threads
            .get(&batch.thread_id)
            .and_then(|events| events.last())
            .map_or(0, |event| event.sequence);
        let result = validate_append_batch(batch, actual_sequence)?;
        if batch.events.iter().any(|event| {
            self.threads
                .values()
                .flatten()
                .any(|existing| existing.event_id == event.event_id)
        }) {
            return Err(ThreadStoreError::InvalidBatch(
                "event ID already exists".into(),
            ));
        }
        let usage = batch
            .events
            .iter()
            .filter_map(|stored| {
                ModelUsageEvent::from_conversation_event(&stored.event, stored.recorded_at.0)
                    .transpose()
            })
            .collect::<Result<_, _>>()
            .map_err(|error| ThreadStoreError::Storage(error.to_string()))?;
        Ok((
            result,
            StagedBatch {
                prefixes: staged,
                usage,
            },
        ))
    }

    fn apply_batch(&mut self, batch: &ThreadEventBatch, staged: StagedBatch) {
        if batch.expected_sequence == 0
            && batch.thread_id.as_str() == batch.catalog.session_id.as_str()
            && let Some(source) = batch.catalog.binding.source_thread_id()
            && let Some(parent) = self.catalog.get(source)
            && let Some(ids) = self.environment_ids.get(&parent.session_id).cloned()
        {
            self.environment_ids
                .insert(batch.catalog.session_id.clone(), ids);
        }
        self.threads
            .entry(batch.thread_id.clone())
            .or_default()
            .extend(batch.events.iter().cloned());
        self.agents
            .entry(batch.catalog.binding.agent_id.clone())
            .or_insert_with(|| agent_graph_store::AgentRecord {
                agent_id: batch.catalog.binding.agent_id.clone(),
                created_at_unix_ms: batch.catalog.thread.created_at_unix_ms,
            });
        self.catalog
            .insert(batch.thread_id.clone(), batch.catalog.clone());
        if let Some(index) = &batch.history_index {
            update_memory_history_index(&mut self.history_indices, index);
        }
        self.prefixes.extend(staged.prefixes);
        let session = &batch.catalog.session_id;
        let archived = self
            .catalog
            .values()
            .filter(|record| &record.session_id == session)
            .all(|record| record.thread.status == ash_protocol::ThreadStatus::Archived);
        let status = if archived {
            ash_protocol::ModelUsageSessionStatus::Archived
        } else {
            ash_protocol::ModelUsageSessionStatus::Active
        };
        let id = self.usage_labels.entry(session.clone()).or_insert_with(|| {
            self.next_usage_label += 1;
            format!("{:032x}", self.next_usage_label)
        });
        let label = self.usage_label_data.entry(id.clone()).or_insert_with(|| {
            ash_protocol::ModelUsageLabel {
                id: id.clone(),
                created_at_unix_ms: batch.catalog.thread.created_at_unix_ms,
                status,
                deleted_at_unix_ms: None,
            }
        });
        label.status = status;
        let label = label.clone();
        for mut event in staged.usage {
            event.label = Some(label.clone());
            self.record_usage(batch.catalog.access, event);
        }
        self.batch_ids.insert(batch.batch_id.clone());
    }
}

fn memory_checkpoints(
    state: &InMemoryThreadStoreState,
) -> Result<BTreeMap<String, ash_protocol::RepositoryCheckpoint>, ThreadStoreError> {
    state
        .threads
        .values()
        .flatten()
        .chain(state.prefixes.values().flat_map(|prefix| &prefix.events))
        .flat_map(|event| ash_history::repository_checkpoints(&event.event))
        .map(|point| {
            let json = serde_json::to_vec(point)
                .map_err(|error| ThreadStoreError::Storage(error.to_string()))?;
            Ok((
                ash_protocol::ContentDigest::sha256(&json)
                    .as_str()
                    .to_string(),
                point.clone(),
            ))
        })
        .collect()
}

#[async_trait::async_trait]
impl ash_thread_store::ThreadHistoryReader for ThreadController {
    async fn session_catalog(
        &self,
        session_id: &SessionId,
    ) -> Result<Vec<ThreadCatalogRecord>, ThreadStoreError> {
        self.store.session_catalog(session_id).await
    }
    async fn load(
        &self,
        thread_id: &ThreadId,
    ) -> Result<Vec<ash_history::StoredEvent>, ThreadStoreError> {
        self.store.load(thread_id).await
    }
    async fn load_range(
        &self,
        thread_id: &ThreadId,
        after: u64,
        limit: usize,
    ) -> Result<ash_thread_store::ThreadEventPage, ThreadStoreError> {
        self.store.load_range(thread_id, after, limit).await
    }
    async fn load_history_prefix(
        &self,
        prefix: &ash_protocol::HistoryPrefixRef,
    ) -> Result<ash_history::HistoryPrefix, ThreadStoreError> {
        self.store.load_history_prefix(prefix).await
    }
}

use std::collections::HashSet;
use std::sync::Arc;

use ash_action_policy::ActionReviewRequest;
use ash_action_policy::ApprovalRequest;
use ash_action_policy::ExecutionDecision;
use ash_action_policy::GrantId;
use ash_action_policy::ResolvedAction;
use ash_action_policy::SandboxCompatibility;
use ash_app_server_protocol::protocol::app_tools::ArtifactCanvasEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactDataEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactDocumentEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactInitialContent;
use ash_app_server_protocol::protocol::app_tools::ArtifactKind;
use ash_app_server_protocol::protocol::app_tools::ArtifactSheetEdit;
use ash_app_server_protocol::protocol::app_tools::ArtifactSheetRead;
use ash_app_server_protocol::protocol::app_tools::AshExtensionTarget;
use ash_app_server_protocol::protocol::app_tools::AshExtensionTemplate;
use ash_async_utils::CancellationToken;
use ash_core::ToolAuthorization;
use ash_core::ToolExecutionFacts;
use ash_core::ToolOutputSink;
use ash_core::ToolService;
use ash_protocol::ActionDigest;
use ash_protocol::ActionKind;
use ash_protocol::ActionPolicyRevision;
use ash_protocol::ActionProvenance;
use ash_protocol::ActionReviewPhase;
use ash_protocol::ActionSource;
use ash_protocol::Capability;
use ash_protocol::CapabilityKind;
use ash_protocol::CapabilitySet;
use ash_protocol::ModelRef;
use ash_protocol::ReasoningEffort;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::ToolCall;
use ash_protocol::ToolCallId;
use ash_protocol::ToolDefinition;
use ash_protocol::ToolExecutionOutput;
use ash_protocol::ToolName;
use ash_protocol::ToolSourceProvenance;
use ash_protocol::TurnId;
use core_api::ActionPolicyService;
use core_api::CoreError;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;

#[path = "tools/artifacts.rs"]
mod artifacts;
#[path = "tools/catalog.rs"]
mod catalog;
pub use artifacts::artifact_context;
pub use artifacts::artifact_tools;
pub use catalog::app_tool_catalog;
pub use catalog::is_artifact_tool;
pub use catalog::supports_window;

const MAX_SESSION_PAGE: u32 = 50;

fn default_session_limit() -> std::num::NonZeroU32 {
    std::num::NonZeroU32::new(20).unwrap()
}

const POLICY_REVISION: &str = "ash-app-tools-v1";

/// Durable caller identity supplied by Core; models cannot choose their authority or host binding.
#[derive(Clone, Debug)]
pub struct AppToolContext {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    pub call_id: ToolCallId,
}

/// Product composition delegates to existing business owners or the caller's exact UI connection.
pub type AppToolFuture<'a> =
    std::pin::Pin<Box<dyn Future<Output = Result<Value, CoreError>> + Send + 'a>>;

pub trait AppToolHost: Send + Sync {
    fn execute_async<'a>(
        &'a self,
        operation: AppToolOperation,
        context: &'a AppToolContext,
        cancellation: &'a CancellationToken,
    ) -> AppToolFuture<'a>;
}

/// The Task owner freezes this recipe before command authority is reviewed.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TaskRecipe {
    pub task_id: String,
    pub label: String,
    pub directory: String,
    pub revision: String,
    pub commands: Vec<TaskCommand>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct TaskCommand {
    pub command: String,
    pub cwd: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "tool", rename_all = "snake_case", deny_unknown_fields)]
pub enum AppToolOperation {
    AshExtensionCreate {
        directory: String,
        name: String,
        template: AshExtensionTemplate,
    },
    AshExtensionCheck {
        directory: String,
    },
    AshExtensionRun {
        directory: String,
        target: AshExtensionTarget,
    },
    CreateArtifact {
        kind: ArtifactKind,
        title: String,
        content: ArtifactInitialContent,
    },
    ReadBoundArtifact {
        object_id: Option<String>,
        sheet: Option<ArtifactSheetRead>,
    },
    SearchArtifactAssets {
        query: String,
        offset: u32,
    },
    ListDesignSystems {
        offset: u32,
    },
    DraftDesignSystem {
        name: String,
        tokens_json: String,
        guidance: String,
        sources: Vec<String>,
    },
    ReadBoundData {
        offset: u32,
    },
    EditBoundData {
        revision: String,
        edits: Vec<ArtifactDataEdit>,
    },
    EditBoundDocument {
        revision: String,
        edits: Vec<ArtifactDocumentEdit>,
    },
    EditBoundSheet {
        revision: String,
        edits: Vec<ArtifactSheetEdit>,
    },
    EditBoundCanvas {
        revision: String,
        edits: Vec<ArtifactCanvasEdit>,
    },
    ExportBoundCanvas {
        revision: String,
        filename: String,
        frame: Option<String>,
        scale: Option<f64>,
    },
    ReadAttemptComparison {},
    CompleteAttemptComparison {
        verdict_json: String,
    },
    GetComparisonModels {
        #[serde(default)]
        workspace_mode: ModelEvaluationWorkspace,
    },
    CreateModelComparison {
        #[serde(default)]
        workspace_mode: ModelEvaluationWorkspace,
        prompt: String,
        attempts: Vec<ModelEvaluationSelection>,
        judge: Option<ModelEvaluationSelection>,
        synthesizer: Option<ModelEvaluationSelection>,
    },
    ListModelComparisons {
        #[serde(default)]
        include_archived: bool,
        workspace: Option<String>,
        #[serde(default)]
        comparison_ids: Vec<String>,
        cursor: Option<String>,
    },
    ReadModelComparison {
        comparison_id: String,
    },
    CloudTest {
        os: Option<String>,
        device: Option<String>,
        command: Vec<String>,
    },
    CloudTestResult {
        job_id: Option<String>,
    },
    TasksList {
        directory: String,
    },
    TasksDescribe {
        directory: String,
        task_id: String,
        revision: String,
    },
    TasksRun {
        directory: String,
        task_id: String,
        revision: String,
    },
    TasksStatus {
        directory: String,
        run_id: String,
    },
    TasksOutput {
        directory: String,
        run_id: String,
        cursor: u64,
        max_characters: u32,
    },
    TasksCancel {
        directory: String,
        run_id: String,
    },
    ListThreads {
        #[serde(default)]
        archived: bool,
        cursor: Option<ash_protocol::SessionCatalogCursor>,
        #[serde(default = "default_session_limit")]
        limit: std::num::NonZeroU32,
    },
    ReadThread {
        session_id: SessionId,
        thread_id: ThreadId,
    },
    CreateThread {
        title: String,
    },
    ForkThread {
        session_id: SessionId,
        thread_id: ThreadId,
        title: String,
    },
    SetThreadArchived {
        session_id: SessionId,
        archived: bool,
    },
    ListProjects {},
    StartBackgroundTask {
        objective: String,
    },
    ProposeWorkflowTask {
        route: ash_protocol::WorkflowRoute,
        objective: String,
    },
    RecordPullRequestArtifact {
        host: String,
        owner: String,
        repository: String,
        number: u64,
    },
    AutomationList {},
    AutomationView {
        id: String,
    },
    AutomationSave {
        id: String,
        expected_revision: u64,
        definition: ash_protocol::AutomationDefinition,
        status: ash_protocol::AutomationStatus,
    },
    AutomationDelete {
        id: String,
        expected_revision: u64,
    },
    AutomationRun {
        id: String,
    },
    AutomationRuns {
        id: String,
    },
    AutomationStop {
        run_id: String,
    },
    OpenInAsh {
        target: OpenTarget,
    },
    NavigateToAshPage {
        session_id: SessionId,
        thread_id: ThreadId,
    },
    ListSidebarSections {},
    CreateSidebarSection {
        name: String,
    },
    RenameSidebarSection {
        section_id: String,
        name: String,
    },
    DeleteSidebarSection {
        section_id: String,
    },
    MoveThreadToSidebarSection {
        session_id: SessionId,
        section_id: Option<String>,
    },
    ReorderSection {
        section_id: String,
        session_ids: Vec<SessionId>,
    },
    CheckAppUpdate {},
    FireConfetti {},
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelEvaluationWorkspace {
    #[default]
    Worktree,
    Folderless,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ModelEvaluationSelection {
    pub source_id: String,
    pub agent: String,
    pub model: ModelRef,
    pub reasoning_effort: Option<ReasoningEffort>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum OpenTarget {
    File { path: String, line: Option<u32> },
    Browser { url: String },
    Terminal {},
    Review { original: String, modified: String },
}

pub struct AppToolService {
    host: Arc<dyn AppToolHost>,
}

impl AppToolService {
    async fn execute_admitted(
        &self,
        call: &ToolCall,
        authorization: &ToolAuthorization,
        cancellation: &CancellationToken,
        facts: &ToolExecutionFacts,
    ) -> Result<ToolExecutionOutput, CoreError> {
        cancellation
            .check()
            .map_err(|signal| CoreError::Cancelled(signal.reason().to_string()))?;
        let identity = facts.execution_identity().ok_or_else(|| {
            CoreError::Execution("application tools require a durable caller identity".into())
        })?;
        let context = AppToolContext {
            session_id: identity.session_id().clone(),
            thread_id: identity.thread_id().clone(),
            turn_id: identity.turn_id().clone(),
            call_id: call.id.clone(),
        };
        if requires_review(call.name.as_str())
            && matches!(
                authorization,
                ToolAuthorization::Sandboxed(_)
                    | ToolAuthorization::UnsandboxedGrant { .. }
                    | ToolAuthorization::ExecPolicyGranted(_)
            )
        {
            let message = match call.name.as_str() {
                "cloud_test" => "remote tests require reviewed execution authority",
                "tasks_run" => "workspace tasks require reviewed execution authority",
                "create_model_comparison" => {
                    "model comparisons require reviewed execution authority"
                }
                _ => "extension development requires reviewed execution authority",
            };
            return Err(CoreError::Policy(message.into()));
        }
        let operation = Self::operation(call)?;
        let is_asset_search = matches!(operation, AppToolOperation::SearchArtifactAssets { .. });
        let needs_instructions = matches!(
            operation,
            AppToolOperation::CreateArtifact { .. }
                | AppToolOperation::ReadBoundArtifact { .. }
                | AppToolOperation::ReadBoundData { .. }
        );
        let mut result = self
            .host
            .execute_async(operation, &context, cancellation)
            .await?;
        if is_asset_search {
            return artifacts::artifact_asset_output(result);
        }
        if needs_instructions {
            artifacts::add_instructions(&mut result)?;
        }
        serde_json::to_string(&result)
            .map(ToolExecutionOutput::Success)
            .map_err(|error| CoreError::Execution(error.to_string()))
    }

    pub fn new(host: Arc<dyn AppToolHost>) -> Self {
        Self { host }
    }

    fn operation(call: &ToolCall) -> Result<AppToolOperation, CoreError> {
        let mut arguments = call.arguments.as_object().cloned().ok_or_else(|| {
            CoreError::Policy("application tool arguments must be an object".into())
        })?;
        if arguments.contains_key("tool") {
            return Err(CoreError::Policy(
                "application tool identity is assigned by the host".into(),
            ));
        }
        arguments.insert("tool".into(), Value::String(call.name.to_string()));
        let operation: AppToolOperation = serde_json::from_value(Value::Object(arguments))
            .map_err(|error| {
                CoreError::Policy(format!("invalid {} arguments: {error}", call.name))
            })?;
        match &operation {
            AppToolOperation::AshExtensionCreate {
                directory, name, ..
            } => {
                validate_extension_directory(directory)?;
                if name.len() > 48
                    || !name.starts_with(|c: char| c.is_ascii_lowercase())
                    || !name.split('-').all(|part| {
                        !part.is_empty()
                            && part
                                .bytes()
                                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
                    })
                {
                    return Err(CoreError::Policy(
                        "invalid Ash extension project name".into(),
                    ));
                }
            }
            AppToolOperation::AshExtensionCheck { directory }
            | AppToolOperation::AshExtensionRun { directory, .. } => {
                validate_extension_directory(directory)?
            }
            AppToolOperation::CreateArtifact {
                kind,
                title,
                content,
            } => {
                bounded(title, 200)?;
                artifacts::validate_creation(*kind, content)?;
            }
            AppToolOperation::ReadBoundArtifact { object_id, sheet } => {
                if let Some(id) = object_id {
                    bounded(id, 128)?;
                }
                if let Some(page) = sheet {
                    if object_id.is_some() {
                        return Err(CoreError::InvalidInput(
                            "Use either object_id or sheet".into(),
                        ));
                    }
                    if let Some(range) = &page.range {
                        bounded(range, 32)?;
                    }
                    if let Some(revision) = &page.revision {
                        artifacts::validate_revision(revision)?;
                    }
                    if !matches!(page.limit, None | Some(1..=1000)) {
                        return Err(CoreError::InvalidInput(
                            "Expected a sheet limit from 1 to 1000".into(),
                        ));
                    }
                }
            }
            AppToolOperation::ReadBoundData { .. } | AppToolOperation::ListDesignSystems { .. } => {
            }
            AppToolOperation::DraftDesignSystem {
                name,
                tokens_json,
                guidance,
                sources,
            } => {
                bounded(name, 200)?;
                if tokens_json.len() > 512 * 1024
                    || guidance.encode_utf16().count() > 16_384
                    || sources.len() > 24
                    || sources.iter().any(|source| {
                        source.trim().is_empty()
                            || source.len() > 512
                            || source.contains(['\r', '\n'])
                    })
                    || serde_json::from_str::<Value>(tokens_json)
                        .ok()
                        .is_none_or(|tokens| tokens["version"].as_u64() != Some(1))
                {
                    return Err(CoreError::Policy("Invalid design system draft".into()));
                }
            }
            AppToolOperation::SearchArtifactAssets { query, .. } => {
                if query.chars().count() > 256 {
                    return Err(CoreError::Policy("Artifact asset query is too long".into()));
                }
            }
            AppToolOperation::EditBoundData { revision, edits } => {
                artifacts::validate(revision, edits)?
            }
            AppToolOperation::EditBoundDocument { revision, edits } => {
                artifacts::validate(revision, edits)?
            }
            AppToolOperation::EditBoundSheet { revision, edits } => {
                artifacts::validate(revision, edits)?
            }
            AppToolOperation::EditBoundCanvas { revision, edits } => {
                artifacts::validate(revision, edits)?
            }
            AppToolOperation::ExportBoundCanvas {
                revision,
                filename,
                frame,
                scale,
            } => {
                let archive = filename.ends_with(".ash");
                // The caller can only choose a leaf in the authorized worktree.
                if revision.len() != 64
                    || !revision.bytes().all(|b| b.is_ascii_hexdigit())
                    || filename.is_empty()
                    || filename.len() > 180
                    || filename.starts_with('.')
                    || filename.contains(['/', '\\', ':'])
                    || filename.chars().any(char::is_control)
                    || !archive && !filename.ends_with(".png")
                    || archive && (frame.is_some() || scale.is_some())
                    || frame
                        .as_deref()
                        .is_some_and(|id| id.is_empty() || id.len() > 128)
                    || scale.is_some_and(|v| !(0.1..=4.0).contains(&v))
                {
                    return Err(CoreError::Policy(
                        "Invalid canvas export target or revision".into(),
                    ));
                }
            }
            AppToolOperation::ProposeWorkflowTask { objective, .. }
            | AppToolOperation::StartBackgroundTask { objective } => bounded(objective, 4000)?,
            AppToolOperation::CloudTest {
                os,
                device,
                command,
            } => {
                if !matches!(os.as_deref(), None | Some("windows" | "macos" | "linux"))
                    || command.first().is_none_or(|arg| arg.trim().is_empty())
                    || command.len() > 256
                    || command.iter().any(|arg| arg.contains('\0'))
                    || call.arguments.to_string().len() > 32768
                {
                    return Err(CoreError::Policy(
                        "invalid remote test target or command".into(),
                    ));
                }
                if let Some(device) = device {
                    bounded(device, 256)?;
                    if device.chars().any(char::is_control) {
                        return Err(CoreError::Policy("invalid device name".into()));
                    }
                }
            }
            AppToolOperation::CloudTestResult { job_id } => {
                if let Some(job) = job_id
                    && !job.strip_prefix("cmd-").is_some_and(|s| {
                        s.len() == 32
                            && s.bytes()
                                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                    })
                {
                    return Err(CoreError::Policy("invalid remote test ID".into()));
                }
            }
            AppToolOperation::TasksList { directory }
            | AppToolOperation::TasksDescribe { directory, .. }
            | AppToolOperation::TasksRun { directory, .. }
            | AppToolOperation::TasksStatus { directory, .. }
            | AppToolOperation::TasksOutput { directory, .. }
            | AppToolOperation::TasksCancel { directory, .. } => {
                bounded(directory, 16_384)?;
                if let AppToolOperation::TasksDescribe {
                    task_id, revision, ..
                }
                | AppToolOperation::TasksRun {
                    task_id, revision, ..
                } = &operation
                {
                    bounded(task_id, 1024)?;
                    if revision.len() != 64
                        || !revision.bytes().all(|byte| byte.is_ascii_hexdigit())
                    {
                        return Err(CoreError::Policy("invalid task revision".into()));
                    }
                }
                if let AppToolOperation::TasksStatus { run_id, .. }
                | AppToolOperation::TasksOutput { run_id, .. }
                | AppToolOperation::TasksCancel { run_id, .. } = &operation
                {
                    bounded(run_id, 128)?;
                }
                if let AppToolOperation::TasksOutput {
                    cursor,
                    max_characters,
                    ..
                } = &operation
                {
                    if *cursor > 9_007_199_254_740_991 || !(1..=65_536).contains(max_characters) {
                        return Err(CoreError::Policy(
                            "invalid task output cursor or limit".into(),
                        ));
                    }
                }
            }
            AppToolOperation::CreateThread { title }
            | AppToolOperation::ForkThread { title, .. } => bounded(title, 256)?,
            AppToolOperation::CreateSidebarSection { name }
            | AppToolOperation::RenameSidebarSection { name, .. } => bounded(name, 128)?,
            AppToolOperation::OpenInAsh { target } => match target {
                OpenTarget::File { path, line } => {
                    bounded(path, 16_384)?;
                    if line.is_some_and(|line| line == 0) {
                        return Err(CoreError::Policy("file line must be positive".into()));
                    }
                }
                OpenTarget::Browser { url } => bounded(url, 16_384)?,
                OpenTarget::Review { original, modified } => {
                    bounded(original, 16_384)?;
                    bounded(modified, 16_384)?;
                }
                OpenTarget::Terminal {} => {}
            },
            AppToolOperation::ReorderSection { session_ids, .. } => {
                if session_ids.len() > 1_000 {
                    return Err(CoreError::Policy("section exceeds 1000 sessions".into()));
                }
                let mut seen = HashSet::new();
                if session_ids.iter().any(|id| !seen.insert(id)) {
                    return Err(CoreError::Policy(
                        "section contains duplicate sessions".into(),
                    ));
                }
            }
            AppToolOperation::RecordPullRequestArtifact {
                host,
                owner,
                repository,
                number,
            } => {
                bounded(host, 253)?;
                bounded(owner, 100)?;
                bounded(repository, 100)?;
                if !(1..=9_007_199_254_740_991).contains(number) {
                    return Err(CoreError::Policy("invalid pull request number".into()));
                }
            }
            AppToolOperation::CompleteAttemptComparison { verdict_json } => {
                bounded(verdict_json, 16_000)?
            }
            AppToolOperation::CreateModelComparison {
                prompt,
                attempts,
                judge,
                synthesizer,
                ..
            } => {
                bounded(prompt, 16_000)?;
                if !(2..=10).contains(&attempts.len()) || synthesizer.is_some() && judge.is_none() {
                    return Err(CoreError::Policy(
                        "use two to ten attempts and select a Judge before a Synthesizer".into(),
                    ));
                }
                for selection in attempts.iter().chain(judge).chain(synthesizer) {
                    bounded(&selection.source_id, 1024)?;
                    bounded(&selection.agent, 256)?;
                    bounded(selection.model.provider.as_str(), 256)?;
                    bounded(selection.model.model.as_str(), 1024)?;
                }
            }
            AppToolOperation::ListModelComparisons {
                workspace,
                comparison_ids,
                cursor,
                ..
            } => {
                if comparison_ids.len() > 100 {
                    return Err(CoreError::Policy(
                        "comparison filter exceeds 100 IDs".into(),
                    ));
                }
                for id in comparison_ids.iter().chain(cursor) {
                    bounded(id, 128)?;
                }
                if let Some(workspace) = workspace {
                    bounded(workspace, 16_384)?;
                }
            }
            AppToolOperation::ReadModelComparison { comparison_id } => bounded(comparison_id, 128)?,
            AppToolOperation::AutomationSave { id, definition, .. } => {
                bounded(id, 128)?;
                if let Some(condition) = &definition.condition
                    && !matches!(
                        condition,
                        ash_protocol::AutomationCondition::GitHubChecks {
                            artifact_id: None,
                            agent_merge: None,
                            ..
                        }
                    )
                {
                    return Err(CoreError::Policy(
                        "PR artifact Autopilot requires explicit user authorization".into(),
                    ));
                }
            }
            AppToolOperation::AutomationDelete {
                id,
                expected_revision,
            } => {
                bounded(id, 128)?;
                if *expected_revision == 0 {
                    return Err(CoreError::Policy(
                        "deletion requires the saved revision".into(),
                    ));
                }
            }
            AppToolOperation::AutomationView { id }
            | AppToolOperation::AutomationRuns { id }
            | AppToolOperation::AutomationRun { id } => bounded(id, 128)?,
            AppToolOperation::AutomationStop { run_id } => bounded(run_id, 256)?,
            AppToolOperation::ListThreads { limit, .. } => {
                if limit.get() > MAX_SESSION_PAGE {
                    return Err(CoreError::Policy(format!(
                        "limit must be at most {MAX_SESSION_PAGE}"
                    )));
                }
            }
            AppToolOperation::ReadAttemptComparison {}
            | AppToolOperation::GetComparisonModels { .. }
            | AppToolOperation::ReadThread { .. }
            | AppToolOperation::SetThreadArchived { .. }
            | AppToolOperation::ListProjects {}
            | AppToolOperation::AutomationList {}
            | AppToolOperation::NavigateToAshPage { .. }
            | AppToolOperation::ListSidebarSections {}
            | AppToolOperation::DeleteSidebarSection { .. }
            | AppToolOperation::MoveThreadToSidebarSection { .. }
            | AppToolOperation::CheckAppUpdate {}
            | AppToolOperation::FireConfetti {} => {}
        }
        Ok(operation)
    }
}

impl AppToolService {
    fn operation_review(&self, call: &ToolCall) -> Result<ActionReviewRequest, CoreError> {
        let operation = Self::operation(call)?;
        if call.name.as_str() == "tasks_run" {
            return Err(CoreError::Execution(
                "task execution requires durable caller facts".into(),
            ));
        }
        let canonical =
            serde_json::to_vec(&json!({ "tool": call.name, "arguments": call.arguments }))
                .map_err(|error| CoreError::Policy(error.to_string()))?;
        let summary = match operation {
            AppToolOperation::ExportBoundCanvas { filename, .. } => {
                format!("Create {filename} in the authorized project from the bound canvas")
            }
            AppToolOperation::CloudTest { .. } => format!(
                "Send tracked files with working changes and all new files that Git does not ignore through Ash Cloud and run a command as the authorized device user: {}",
                call.arguments
            ),
            AppToolOperation::AshExtensionCreate {
                directory,
                name,
                template,
            } => {
                format!("Create Ash extension {name} ({template:?}) in {directory}")
            }
            AppToolOperation::AshExtensionRun { directory, target } => {
                format!(
                    "Start Ash extension ({target:?}) in {directory}. Rust projects execute the workspace build task as the current user."
                )
            }
            AppToolOperation::CreateModelComparison {
                prompt,
                workspace_mode,
                attempts,
                judge,
                synthesizer,
            } => {
                let models = attempts
                    .iter()
                    .chain(&judge)
                    .chain(&synthesizer)
                    .map(|selection| {
                        format!(
                            "{} ({}/{})",
                            selection.agent, selection.model.provider, selection.model.model
                        )
                    })
                    .collect::<Vec<_>>()
                    .join(", ");
                let prompt = prompt.chars().take(600).collect::<String>();
                format!("Launch {workspace_mode:?} model comparison with {models}. Task: {prompt}")
            }
            _ => format!("Ash application operation {}", call.name),
        };
        Ok(ActionReviewRequest::new(
            ResolvedAction::new(
                ActionDigest::from_canonical_bytes(canonical),
                ActionKind::SystemOperation,
                summary,
                capabilities(call.name.as_str()),
            ),
            ActionProvenance::new(ActionSource::BuiltInTool, call.name.as_str()),
            SandboxCompatibility::NotApplicable {
                reason: "application operations use product-owned services and bound UI hosts"
                    .into(),
            },
            ActionPolicyRevision::new(POLICY_REVISION),
        ))
    }
}

impl ToolService for AppToolService {
    fn tool_set(&self, name: &ToolName) -> Option<&'static str> {
        catalog::capability(name.as_str()).map(|(_, set)| set)
    }

    fn tool_category(&self, name: &ToolName) -> Option<ash_protocol::ToolCategory> {
        catalog::capability(name.as_str()).map(|(category, _)| category)
    }

    fn definitions(&self) -> Vec<ToolDefinition> {
        catalog::definitions()
    }

    fn source_provenance(&self, _: &ToolName) -> Vec<ToolSourceProvenance> {
        vec![ToolSourceProvenance::Product {
            component: "ash-app-tools".into(),
        }]
    }

    fn prepare_with_facts<'a>(
        &'a self,
        call: &'a ToolCall,
        facts: &'a ToolExecutionFacts,
    ) -> ash_core::ToolServiceFuture<'a, ActionReviewRequest> {
        Box::pin(async move {
            let AppToolOperation::TasksRun {
                directory,
                task_id,
                revision,
            } = Self::operation(call)?
            else {
                return self.operation_review(call);
            };
            let identity = facts.execution_identity().ok_or_else(|| {
                CoreError::Execution("task execution requires durable caller identity".into())
            })?;
            let context = AppToolContext {
                session_id: identity.session_id().clone(),
                thread_id: identity.thread_id().clone(),
                turn_id: identity.turn_id().clone(),
                call_id: call.id.clone(),
            };
            let description: TaskRecipe = serde_json::from_value(
                self.host
                    .execute_async(
                        AppToolOperation::TasksDescribe {
                            directory,
                            task_id,
                            revision,
                        },
                        &context,
                        &ash_async_utils::CancellationSource::new().token(),
                    )
                    .await?,
            )
            .map_err(|error| CoreError::Execution(error.to_string()))?;
            let canonical = serde_json::to_vec(
                &json!({ "tool": call.name, "arguments": call.arguments, "recipe": description }),
            )
            .map_err(|error| CoreError::Policy(error.to_string()))?;
            Ok(ActionReviewRequest::new(
                ResolvedAction::new(
                    ActionDigest::from_canonical_bytes(canonical),
                    ActionKind::SystemOperation,
                    format!(
                        "Run this existing workspace task in the development terminal environment. Untrusted project configuration: {}",
                        serde_json::to_string(&description)
                            .map_err(|error| CoreError::Policy(error.to_string()))?
                    ),
                    capabilities(call.name.as_str()),
                ),
                ActionProvenance::new(ActionSource::BuiltInTool, call.name.as_str()),
                SandboxCompatibility::NotApplicable {
                    reason:
                        "configured IDE tasks use the existing development terminal execution owner"
                            .into(),
                },
                ActionPolicyRevision::new(POLICY_REVISION),
            ))
        })
    }

    fn execute_async<'a>(
        &'a self,
        call: &'a ToolCall,
        authorization: &'a ToolAuthorization,
        cancellation: &'a CancellationToken,
        facts: &'a ToolExecutionFacts,
        _interactions: std::sync::Arc<dyn ash_core::ToolInteractionService>,
        _sink: &'a mut dyn ToolOutputSink,
    ) -> ash_core::ToolServiceFuture<'a> {
        Box::pin(self.execute_admitted(call, authorization, cancellation, facts))
    }
}

pub struct AppToolPolicy;

impl ActionPolicyService for AppToolPolicy {
    fn revision(&self) -> String {
        POLICY_REVISION.into()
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
            let name = request.provenance().source_id();
            if request.action_policy_revision().as_str() != POLICY_REVISION
                || request.provenance().source() != &ActionSource::BuiltInTool
                || request.action().kind() != &ActionKind::SystemOperation
                || !matches!(request.phase(), ActionReviewPhase::Initial)
                || !matches!(
                    request.sandbox(),
                    SandboxCompatibility::NotApplicable { .. }
                )
                || catalog::capability(name).is_none()
                || request.action().required_capabilities() != &capabilities(name)
            {
                return Err(CoreError::Policy(
                    "application action does not match its registered authority".into(),
                ));
            }
            if requires_review(name) {
                return Ok(ExecutionDecision::AskUser(ApprovalRequest::new(
                    request.action().digest().clone(),
                    capabilities(name),
                    request.action().summary(),
                )));
            }
            Ok(ExecutionDecision::RunUnsandboxed {
                grant_id: GrantId::new(format!("ash-managed-app:{name}")),
            })
        })
    }
}

fn validate_extension_directory(directory: &str) -> Result<(), CoreError> {
    if !std::path::Path::new(directory).is_absolute() || directory.chars().any(char::is_control) {
        return Err(CoreError::Policy(
            "expected an absolute project directory".into(),
        ));
    }
    bounded(directory, 4096)
}

fn requires_review(name: &str) -> bool {
    matches!(
        name,
        "cloud_test"
            | "tasks_run"
            | "create_model_comparison"
            | "ash_extension_create"
            | "ash_extension_run"
    )
}

fn capabilities(name: &str) -> CapabilitySet {
    // These tools consume frozen Turn input and return Turn output. They need
    // no filesystem, configuration, or external mutation authority.
    if matches!(
        name,
        "read_attempt_comparison" | "complete_attempt_comparison"
    ) {
        return CapabilitySet::new([]);
    }
    CapabilitySet::new([Capability::new(
        match name {
            "cloud_test" | "tasks_run" | "ash_extension_run" => CapabilityKind::ProcessSpawn,
            "ash_extension_create" | "export_bound_canvas" => CapabilityKind::FileWrite,
            "ash_extension_check" => CapabilityKind::FileRead,
            _ => CapabilityKind::SystemConfiguration,
        },
        format!("ash-app:{name}"),
    )])
}

fn bounded(value: &str, limit: usize) -> Result<(), CoreError> {
    if value.trim().is_empty() || value.chars().count() > limit {
        return Err(CoreError::Policy(
            "application argument is empty or too long".into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "tool_tests.rs"]
mod tests;

use crate::JsonSchema;
use crate::TS;
use ash_protocol::ModelRef;
use ash_protocol::ReasoningEffort;
use ash_protocol::SessionId;
use ash_protocol::ThreadId;
use ash_protocol::TurnId;
use serde::Deserialize;
use serde::Serialize;

mod artifact_edits;

pub use artifact_edits::ArtifactAggregation;
pub use artifact_edits::ArtifactArithmetic;
pub use artifact_edits::ArtifactCalculation;
pub use artifact_edits::ArtifactCanvasBounds;
pub use artifact_edits::ArtifactCanvasEdit;
pub use artifact_edits::ArtifactCanvasFields;
pub use artifact_edits::ArtifactCanvasKeyframe;
pub use artifact_edits::ArtifactCanvasShape;
pub use artifact_edits::ArtifactComparison;
pub use artifact_edits::ArtifactDataEdit;
pub use artifact_edits::ArtifactDataFilter;
pub use artifact_edits::ArtifactDataQuery;
pub use artifact_edits::ArtifactDataWidget;
pub use artifact_edits::ArtifactDesignMeasurement;
pub use artifact_edits::ArtifactDesignProperty;
pub use artifact_edits::ArtifactDocumentEdit;
pub use artifact_edits::ArtifactInteractionAction;
pub use artifact_edits::ArtifactInteractionTransition;
pub use artifact_edits::ArtifactInteractionTrigger;
pub use artifact_edits::ArtifactSheetEdit;
pub use artifact_edits::ArtifactSlideEasing;
pub use artifact_edits::ArtifactSlideExitAction;
pub use artifact_edits::ArtifactSlideExitEffect;
pub use artifact_edits::ArtifactSort;
pub use artifact_edits::ArtifactTimeGrain;
pub use artifact_edits::ArtifactVisualType;

pub use ash_protocol::ArtifactKind;

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactInitialContent {
    /// Initial Markdown for Docs.
    Document { text: String },
    /// A rectangular block of string cells for Sheets.
    Sheet { rows: Vec<Vec<String>> },
    /// The initial source has id "source". Null queries and widgets select automatic layout.
    Data {
        rows: Vec<Vec<String>>,
        header: Option<bool>,
        queries: Option<Vec<ArtifactDataQuery>>,
        widgets: Option<Vec<ArtifactDataWidget>>,
    },
    /// Apply these edits to a new empty canvas.
    Canvas { edits: Vec<ArtifactCanvasEdit> },
    /// Only when the user explicitly requests a blank artifact.
    Blank {},
}

/// Read raw cells from the active worksheet. Use the returned next object to continue.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactSheetRead {
    /// Inclusive A1 cell or rectangle, for example B2:D20. Null selects the whole worksheet.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub range: Option<String>,
    /// Rows to skip within the selected range, starting at zero.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub offset: Option<u32>,
    /// Maximum rows per page (1 to 1000). Null uses 100.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub limit: Option<u32>,
    /// Null on the first read. Reuse the returned revision for a consistent snapshot.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub revision: Option<String>,
    /// Null initially. Copy from next when a wide row spans pages.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub column_offset: Option<u32>,
    /// Null initially. Copy from next when one cell spans pages.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text_offset: Option<u32>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ArtifactSheetPage {
    pub name: String,
    pub row_count: u32,
    pub column_count: u32,
    /// Actual A1 coordinates of the returned rectangle.
    pub range: String,
    /// A single cell fragment, measured in UTF-16 code units.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text_offset: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text_length: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next: Option<ArtifactSheetRead>,
}

/// Window-owned artifact state. Data reads also carry the dashboard page at the top level.
/// The app tool adds model instructions after receiving this result.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub enum ArtifactHostResult {
    Created {
        kind: ArtifactKind,
        artifact_id: String,
        title: String,
        saved: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        revision: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        read_only: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        too_large: Option<bool>,
    },
    Read {
        kind: ArtifactKind,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        revision: String,
        format: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        content: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        sheet: Option<ArtifactSheetPage>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        read_only: Option<bool>,
    },
    Edited {
        kind: ArtifactKind,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        title: Option<String>,
        saved: bool,
        revision: String,
    },
}

/// The originating connection can execute the application operations for this window.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppToolsCapability {
    pub version: u32,
    pub agents: bool,
    pub desktop: bool,
    /// Only the local Desktop Agent Window can redeem a checkout request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cloud_tests: Option<bool>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum AshExtensionTemplate {
    Rust,
    RustIde,
    Hybrid,
    Ide,
    Typescript,
    Agents,
    Both,
    Skill,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum AshExtensionTarget {
    Agents,
    Ide,
    Both,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppHostRequestParams {
    pub session_id: SessionId,
    pub thread_id: ThreadId,
    pub turn_id: TurnId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub artifact: Option<ash_protocol::ArtifactIntent>,
    pub operation: AppHostOperation,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ModelComparisonWorkspaceMode {
    Worktree,
    Folderless,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelComparisonSelection {
    pub source_id: String,
    pub agent: String,
    pub model: ModelRef,
    pub reasoning_effort: Option<ReasoningEffort>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum AppHostOperation {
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
        /// For Motion, inspect a scene or layer from the current film outline.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        object_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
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
    GetComparisonModels {
        workspace_mode: ModelComparisonWorkspaceMode,
    },
    CreateModelComparison {
        workspace_mode: ModelComparisonWorkspaceMode,
        prompt: String,
        attempts: Vec<ModelComparisonSelection>,
        judge: Option<ModelComparisonSelection>,
        synthesizer: Option<ModelComparisonSelection>,
    },
    ListModelComparisons {
        include_archived: bool,
        workspace: Option<String>,
        comparison_ids: Vec<String>,
        cursor: Option<String>,
    },
    ReadModelComparison {
        comparison_id: String,
    },
    CloudTest {
        ticket: String,
    },
    CloudTestResult {
        device_id: String,
        job_id: String,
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
        #[ts(type = "number")]
        cursor: u64,
        max_characters: u32,
    },
    TasksCancel {
        directory: String,
        run_id: String,
    },
    OpenFile {
        path: String,
        line: Option<u32>,
    },
    OpenBrowser {
        url: String,
    },
    OpenTerminal {},
    OpenReview {
        original: String,
        modified: String,
    },
    Navigate {
        session_id: SessionId,
        thread_id: ThreadId,
    },
    ListSections {},
    CreateSection {
        name: String,
    },
    RenameSection {
        section_id: String,
        name: String,
    },
    DeleteSection {
        section_id: String,
    },
    MoveSession {
        session_id: SessionId,
        section_id: Option<String>,
    },
    ReorderSection {
        section_id: String,
        session_ids: Vec<SessionId>,
    },
    CheckUpdate {},
    Confetti {},
}

/// Host results are bounded JSON text; tools keep the semantic result in their own contract.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AppHostResult {
    pub json: String,
    /// Host-only file baseline for writer handoff. The model sees only `json`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub artifact_file_revision: Option<String>,
}

#[cfg(test)]
#[path = "app_tools_tests.rs"]
mod tests;

use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactDocumentEdit {
    /// Append content in the format requested by the bound document, including any needed newlines.
    Append { text: String },
    /// Replace one exact occurrence from the document read at this revision.
    Replace { old: String, text: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactSheetEdit {
    /// Set a rectangular block of string values at a one-based row and column. Grows the sheet as needed.
    Cells {
        row: u32,
        column: u32,
        rows: Vec<Vec<String>>,
    },
    /// Remove consecutive rows starting at a one-based row.
    DeleteRows { row: u32, count: u32 },
    /// Remove consecutive columns starting at a one-based column.
    DeleteColumns { column: u32, count: u32 },
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactCanvasEdit {
    /// Add a shape with a fresh UUID. A null parent adds a root. A frame can be a slide or contain other shapes.
    Add {
        id: String,
        #[ts(optional = nullable)]
        parent: Option<String>,
        shape: ArtifactCanvasShape,
    },
    /// Modify fields of one existing object. Null fields retain the current value.
    Update {
        id: String,
        fields: ArtifactCanvasFields,
    },
    /// Bind an existing or newly added layer by system ID and exact token names from list_design_systems.
    BindDesign {
        id: String,
        system: String,
        /// A color variable name. Null preserves the fill.
        #[ts(optional = nullable)]
        color: Option<String>,
        /// A text style name for a text layer. Null preserves typography.
        #[ts(optional = nullable)]
        style: Option<String>,
        /// Theme name for this layer and its descendants. Null preserves inheritance.
        #[ts(optional = nullable)]
        mode: Option<String>,
        /// Name of a shadow style from the same system. Null preserves effects.
        #[ts(optional = nullable)]
        effect: Option<String>,
        /// One numeric property and its measurement token. Repeat this edit for other properties.
        #[ts(optional = nullable)]
        measurement: Option<ArtifactDesignMeasurement>,
    },
    /// Design only. Name a visible root frame and optionally set its Play starting point. Null keeps a field and an empty flow removes the starting point.
    Artboard {
        id: String,
        #[ts(optional = nullable)]
        name: Option<String>,
        #[ts(optional = nullable)]
        flow: Option<String>,
    },
    /// Design only. Add or replace one native Play rule on layer id. Supply a fresh rule UUID or the existing interaction ID to replace. Other rules remain intact.
    Interaction {
        id: String,
        rule: String,
        trigger: ArtifactInteractionTrigger,
        /// Only for a key trigger.
        #[ts(optional = nullable)]
        key: Option<String>,
        /// Only for a delay trigger, 1–60000 ms.
        #[ts(optional = nullable)]
        delay: Option<u32>,
        action: ArtifactInteractionAction,
        /// A visible root frame ID for navigate, overlay or swap. Null for back or close.
        #[ts(optional = nullable)]
        destination: Option<String>,
        /// Defaults to instant.
        #[ts(optional = nullable)]
        transition: Option<ArtifactInteractionTransition>,
        /// Transition length in milliseconds, 1–10000. Defaults to 300.
        #[ts(optional = nullable)]
        duration: Option<u32>,
    },
    /// Design only. Remove the rule with this interaction ID from layer id.
    RemoveInteraction { id: String, rule: String },
    /// Remove an existing object and its descendants.
    Remove { id: String },
    /// Set primary motion on an object. Supply duration, repeat and keyframes for new motion. Use slideExit for a later exit.
    Motion {
        id: String,
        #[ts(optional = nullable)]
        duration: Option<u32>,
        #[ts(optional = nullable)]
        repeat: Option<bool>,
        #[ts(optional = nullable)]
        keyframes: Option<Vec<ArtifactCanvasKeyframe>>,
    },
    /// Change only the later Slides exit (motion.out). Add requires an effect and an entrance. Update keeps omitted or null fields. Remove needs only the object ID and preserves the primary animation. Times are in milliseconds.
    SlideExit {
        id: String,
        action: ArtifactSlideExitAction,
        #[ts(optional = nullable)]
        effect: Option<ArtifactSlideExitEffect>,
        #[ts(optional = nullable)]
        duration: Option<u32>,
        #[ts(optional = nullable)]
        delay: Option<u32>,
        #[ts(optional = nullable)]
        easing: Option<ArtifactSlideEasing>,
        /// A step after the primary cue. Effects at the same step share a trigger.
        #[ts(optional = nullable)]
        step: Option<u32>,
        /// Start automatically after the previous step instead of on a click.
        #[ts(optional = nullable)]
        after: Option<bool>,
    },
    /// Remove all motion from an existing object, including its later exit.
    ClearMotion { id: String },
    /// Turn a Motion root frame into a scene or adjust it. Duration in milliseconds is required for a new scene. Position is one-based. An empty caption clears it.
    Scene {
        id: String,
        #[ts(optional = nullable)]
        name: Option<String>,
        #[ts(optional = nullable)]
        duration: Option<u32>,
        #[ts(optional = nullable)]
        position: Option<u32>,
        #[ts(optional = nullable)]
        caption: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactInteractionTrigger {
    Click,
    Hover,
    Press,
    Drag,
    Enter,
    Leave,
    Down,
    Up,
    Key,
    Delay,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactInteractionAction {
    Navigate,
    Overlay,
    Swap,
    Back,
    Close,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactInteractionTransition {
    Instant,
    Dissolve,
    Smart,
    MoveIn,
    MoveOut,
    Push,
    SlideIn,
    SlideOut,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ArtifactDesignMeasurement {
    pub property: ArtifactDesignProperty,
    pub token: String,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactDesignProperty {
    Width,
    Height,
    MinWidth,
    MinHeight,
    MaxWidth,
    MaxHeight,
    FontSize,
    LineHeight,
    LetterSpacing,
    StrokeWidth,
    Gap,
    CrossGap,
    PaddingTop,
    PaddingRight,
    PaddingBottom,
    PaddingLeft,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactSlideExitAction {
    Add,
    Update,
    Remove,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactSlideExitEffect {
    Fade,
    Rise,
    Drop,
    Left,
    Right,
    Grow,
    Pop,
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "kebab-case")]
pub enum ArtifactSlideEasing {
    Default,
    Linear,
    Ease,
    EaseIn,
    EaseOut,
    EaseInOut,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactCanvasShape {
    /// Original image from search_artifact_assets for this artifact turn. Use the returned id as asset.
    LibraryImage {
        bounds: ArtifactCanvasBounds,
        asset: String,
    },
    Rectangle {
        bounds: ArtifactCanvasBounds,
        fill: String,
    },
    Ellipse {
        bounds: ArtifactCanvasBounds,
        fill: String,
    },
    Frame {
        bounds: ArtifactCanvasBounds,
        fill: String,
        clip: bool,
    },
    Text {
        bounds: ArtifactCanvasBounds,
        fill: String,
        text: String,
        font: f64,
    },
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ArtifactCanvasBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ArtifactCanvasFields {
    #[ts(optional = nullable)]
    pub x: Option<f64>,
    #[ts(optional = nullable)]
    pub y: Option<f64>,
    #[ts(optional = nullable)]
    pub width: Option<f64>,
    #[ts(optional = nullable)]
    pub height: Option<f64>,
    #[ts(optional = nullable)]
    pub rotation: Option<f64>,
    #[ts(optional = nullable)]
    pub fill: Option<String>,
    #[ts(optional = nullable)]
    pub text: Option<String>,
    #[ts(optional = nullable)]
    pub font: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ArtifactCanvasKeyframe {
    pub offset: f64,
    pub x: f64,
    pub y: f64,
    pub rotation: f64,
    pub opacity: f64,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactVisualType {
    Metric,
    Bar,
    Line,
    Table,
    Text,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactAggregation {
    Sum,
    Average,
    Min,
    Max,
    Count,
    Distinct,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactTimeGrain {
    Day,
    Week,
    Month,
    Quarter,
    Year,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactComparison {
    Share,
    Previous,
    YearAgo,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactSort {
    Ascending,
    Descending,
    Label,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum ArtifactArithmetic {
    Add,
    Subtract,
    Multiply,
    Divide,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactDataFilter {
    /// Match any of these literal values. Separate filters are combined with AND.
    In { column: u32, values: Vec<String> },
    /// Inclusive ISO calendar dates.
    DateRange {
        column: u32,
        from: String,
        to: String,
    },
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct ArtifactCalculation {
    pub operator: ArtifactArithmetic,
    pub operand: u32,
}

/// One-based columns. A null group produces one scalar. Series splits groups by a second dimension.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactDataQuery {
    pub id: String,
    pub source_id: String,
    pub field: u32,
    pub aggregate: ArtifactAggregation,
    pub group: Option<u32>,
    pub series: Option<u32>,
    pub grain: Option<ArtifactTimeGrain>,
    pub filters: Vec<ArtifactDataFilter>,
    pub calculation: Option<ArtifactCalculation>,
    pub comparison: Option<ArtifactComparison>,
    pub sort: Option<ArtifactSort>,
    pub limit: Option<u32>,
}

/// Chart and table widgets reference a grouped query, metrics a scalar. Text has no query.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArtifactDataWidget {
    pub id: String,
    pub r#type: ArtifactVisualType,
    pub query_id: Option<String>,
    pub title: Option<String>,
}

/// Ordered changes to the bound Data artifact. Only the host can attach a file.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactDataEdit {
    /// Complete ordered widget list and all queries. Preserve unrelated items.
    SetDashboard {
        queries: Vec<ArtifactDataQuery>,
        widgets: Vec<ArtifactDataWidget>,
    },
    /// Replace dashboard controls for the active source. An empty list clears them.
    SetFilters {
        filters: Vec<ArtifactDataFilter>,
    },
    SetHeader {
        header: bool,
    },
    SelectSource {
        id: String,
    },
    /// Add a named snapshot and activate it.
    AddSource {
        id: String,
        name: String,
        rows: Vec<Vec<String>>,
    },
    /// Re-read the active linked file after user confirmation. Submit alone.
    Refresh {},
}

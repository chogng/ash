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
    /// One operation advertised by the connected plugin. Input is a JSON object encoded as a string.
    Provider { name: String, input: String },
}

#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactTableEdit {
    /// Set a rectangular block of string values at a one-based row and column. Grows the table as needed.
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
        parent: Option<String>,
        shape: ArtifactCanvasShape,
    },
    /// Modify fields of one existing object. Null fields retain the current value.
    Update {
        id: String,
        fields: ArtifactCanvasFields,
    },
    /// Remove an existing object and its descendants.
    Remove { id: String },
    /// Set motion on an object or modify selected motion fields. Supply duration, repeat and keyframes for new motion.
    Motion {
        id: String,
        duration: Option<u32>,
        repeat: Option<bool>,
        keyframes: Option<Vec<ArtifactCanvasKeyframe>>,
    },
    /// Remove motion from an existing object.
    ClearMotion { id: String },
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum ArtifactCanvasShape {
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
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub rotation: Option<f64>,
    pub fill: Option<String>,
    pub text: Option<String>,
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

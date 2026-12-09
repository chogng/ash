use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

pub use ash_pdf::PdfAnnotationEdit;
use ash_pdf::PdfHistoryRaster;
use ash_pdf::PdfOutlineEntry;
pub use ash_pdf::PdfPage;
use ash_pdf::PdfRasterRegion;

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfOutlineParams {
    #[schemars(length(min = 1, max = 128))]
    pub document_id: String,
    #[schemars(length(min = 1, max = 128))]
    pub operation_id: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfOutlineResult {
    pub entries: Vec<PdfOutlineEntry>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfOpenParams {
    #[schemars(length(min = 1, max = 128))]
    pub document_id: String,
    #[schemars(range(min = 1, max = 67108864))]
    pub size: usize,
}

/// Imports an immutable binary resource owned by this connection.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfOpenResourceParams {
    #[schemars(length(min = 1, max = 128))]
    pub document_id: String,
    pub resource_id: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfOpenResourceResult {
    /// False when the snapshot belongs to a routed execution target; it remains available to read.
    pub opened: bool,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfAppendParams {
    pub document_id: String,
    pub offset: usize,
    #[schemars(length(min = 1, max = 262144))]
    pub data_base64: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfAppendResult {
    pub next_offset: usize,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfPageParams {
    pub document_id: String,
    pub revision: u32,
    #[schemars(range(min = 1))]
    pub page: u32,
    #[schemars(range(min = 256, max = 2048))]
    pub dimension: u32,
    pub edit: Option<PdfAnnotationEdit>,
    /// Return the edited annotation's pixels and their location in the displayed page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub clip_to_edit: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history_raster: Option<PdfHistoryRaster>,
}

/// Renders a read-only page without taking ownership of the document lifetime.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfRenderPageParams {
    pub document_id: String,
    pub revision: u32,
    #[schemars(range(min = 1))]
    pub page: u32,
    #[schemars(range(min = 256, max = ash_pdf::MAX_PDF_REGION_DIMENSION))]
    pub dimension: u32,
    /// Whole-page previews need the raster and page dimensions without glyphs or annotation metadata.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub raster_only: Option<bool>,
    /// A region returns image metadata without extracting text or annotations again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub region: Option<PdfRasterRegion>,
    /// Request a local RGBA artifact for a clipped render or a raster-only preview.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub local_raster: Option<bool>,
    #[schemars(length(min = 1, max = 128))]
    pub operation_id: String,
}

/// Prepares a local RGBA raster concurrently with ordinary page reads.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfPrefetchRegionParams {
    pub document_id: String,
    pub revision: u32,
    #[schemars(range(min = 1))]
    pub page: u32,
    #[schemars(range(min = 256, max = ash_pdf::MAX_PDF_REGION_DIMENSION))]
    pub dimension: u32,
    /// Omit for a whole-page preview. Its raster is capped at 4096 per edge and 5 Mi pixels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub region: Option<PdfRasterRegion>,
    #[schemars(length(min = 1, max = 128))]
    pub operation_id: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfCancelRenderParams {
    #[schemars(length(min = 1, max = 128))]
    pub operation_id: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfReadParams {
    pub document_id: String,
    pub revision: u32,
    pub image: bool,
    pub image_sha256: Option<String>,
    pub offset: usize,
    #[schemars(range(min = 1, max = 196608))]
    pub max_bytes: usize,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfReadResult {
    pub data_base64: String,
    pub eof: bool,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfCloseParams {
    pub document_id: String,
}

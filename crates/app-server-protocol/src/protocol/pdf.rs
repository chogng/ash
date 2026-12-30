use crate::JsonSchema;
use crate::TS;
use serde::Deserialize;
use serde::Serialize;

pub use ash_pdf::PdfAnnotationEdit;
use ash_pdf::PdfHistoryRaster;
use ash_pdf::PdfOutlineEntry;
pub use ash_pdf::PdfPage;
use ash_pdf::PdfRasterRegion;
use ash_pdf::PdfSearchRequest;

/// The reader can reference only snapshots already opened on this connection.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfProcessParams {
    pub operation_id: String,
    pub document_id: String,
    pub revision: u32,
    #[schemars(length(max = 31))]
    pub additional: Vec<PdfSource>,
    pub operation: PdfProcessOperation,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfSource {
    pub document_id: String,
    pub revision: u32,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum PdfProcessOperation {
    Organize {
        pages: Vec<PdfPlanPage>,
        attachments: PdfAttachmentPolicy,
    },
    Compare {
        offset: u32,
    },
    FormFields {
        offset: u32,
    },
    FillForm {
        fields: Vec<PdfFormValue>,
    },
    MakeSearchable {
        pages: Vec<u32>,
        language: PdfOcrLanguage,
        include_mixed: bool,
    },
    Compress {
        target_bytes: u32,
        allow_lossy: bool,
    },
    Crop {
        pages: Vec<u32>,
        /// None detects margins on each selected page. Manual bounds use displayed fractions.
        bounds: Option<ash_pdf::PdfRect>,
        padding: u32,
    },
    Redact {
        regions: Vec<PdfRedactionRegion>,
    },
    InspectPrivacy,
    Sanitize {
        remove: Vec<PdfCleanupItem>,
    },
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfRedactionRegion {
    pub page: u32,
    pub bounds: ash_pdf::PdfRect,
}

#[derive(
    Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Deserialize, JsonSchema, Serialize, TS,
)]
#[serde(rename_all = "camelCase")]
pub enum PdfCleanupItem {
    Metadata,
    Attachments,
    Actions,
    Links,
    Annotations,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PdfAttachmentPolicy {
    Preserve,
    Omit,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
pub enum PdfOcrLanguage {
    #[serde(rename = "eng")]
    English,
    #[serde(rename = "chi_sim")]
    SimplifiedChinese,
    #[serde(rename = "chi_sim+eng")]
    Bilingual,
}

/// Source and physical page numbers are one-based. Blank dimensions are in points.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum PdfPlanPage {
    Page {
        source: u32,
        page: u32,
        rotation: u32,
    },
    Blank {
        width: u32,
        height: u32,
    },
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfFormValue {
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfFormOption {
    pub label: String,
    pub value: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfFieldLocation {
    pub page: u32,
    pub bounds: ash_pdf::PdfRect,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfFormField {
    pub name: String,
    pub label: String,
    pub kind: String,
    pub value: String,
    pub multiline: bool,
    pub required: bool,
    #[serde(alias = "max_length")]
    pub max_length: u32,
    pub options: Vec<PdfFormOption>,
    pub locations: Vec<PdfFieldLocation>,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfTextDifference {
    pub before: String,
    pub after: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfPageDifference {
    #[serde(alias = "before_page")]
    pub before_page: Option<u32>,
    #[serde(alias = "after_page")]
    pub after_page: Option<u32>,
    #[serde(alias = "text_changed")]
    pub text_changed: bool,
    #[serde(alias = "visual_changed")]
    pub visual_changed: bool,
    #[serde(alias = "size_changed")]
    pub size_changed: bool,
    #[serde(alias = "changed_pixels")]
    pub changed_pixels: u32,
    pub regions: Vec<ash_pdf::PdfRect>,
    #[serde(alias = "text_edits")]
    pub text_edits: Vec<PdfTextDifference>,
    #[serde(alias = "detail_truncated")]
    pub detail_truncated: bool,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfOcrPage {
    pub page: u32,
    pub words: u32,
    pub confidence: f64,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfSkippedPage {
    pub page: u32,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfSkippedField {
    pub name: String,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfPrivacyCounts {
    pub metadata: u32,
    pub attachments: u32,
    pub actions: u32,
    pub links: u32,
    pub annotations: u32,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfCleanupReport {
    pub before: PdfPrivacyCounts,
    pub after: PdfPrivacyCounts,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfCompressionReport {
    #[serde(alias = "input_bytes")]
    pub input_bytes: u32,
    #[serde(alias = "output_bytes")]
    pub output_bytes: u32,
    #[serde(alias = "target_bytes")]
    pub target_bytes: u32,
    pub attempts: u32,
    pub images: u32,
    pub lossy: bool,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfCropReport {
    pub selected: u32,
    pub changed: u32,
    pub blank: Vec<u32>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfRedactionReport {
    pub regions: u32,
    pub pages: Vec<u32>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PdfCopyVerification {
    pub warnings: Vec<String>,
    #[serde(default, alias = "ocr_pages")]
    pub ocr_pages: Vec<PdfOcrPage>,
    #[serde(default, alias = "skipped_pages")]
    pub skipped_pages: Vec<PdfSkippedPage>,
    #[serde(default, alias = "filled_fields")]
    pub filled_fields: Vec<String>,
    #[serde(default, alias = "skipped_fields")]
    pub skipped_fields: Vec<PdfSkippedField>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compression: Option<PdfCompressionReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub crop: Option<PdfCropReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub redaction: Option<PdfRedactionReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cleanup: Option<PdfCleanupReport>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PdfProcessResult {
    Unavailable,
    Privacy {
        privacy: PdfPrivacyCounts,
        #[serde(alias = "page_operations_blocked_by")]
        blocked_by: Vec<String>,
    },
    Rejected {
        message: String,
    },
    /// A temporary snapshot to read in chunks and then close. The original stays open.
    Copy {
        document_id: String,
        bytes: usize,
        sha256: String,
        page_count: u32,
        verification: PdfCopyVerification,
    },
    Fields {
        #[serde(alias = "field_count")]
        field_count: u32,
        fields: Vec<PdfFormField>,
        #[serde(alias = "blocked_by")]
        blocked_by: Vec<String>,
        #[serde(alias = "next_offset")]
        next_offset: Option<u32>,
    },
    Comparison {
        added: u32,
        removed: u32,
        changed: u32,
        unchanged: u32,
        changes: Vec<PdfPageDifference>,
        warnings: Vec<String>,
        #[serde(alias = "next_offset")]
        next_offset: Option<u32>,
    },
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfSearchParams {
    #[schemars(length(min = 1, max = 128))]
    pub document_id: String,
    #[schemars(length(min = 1, max = 128))]
    pub operation_id: String,
    pub revision: u32,
    pub search: PdfSearchRequest,
}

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

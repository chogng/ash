//! aspdf domain values shared by native processing and the application protocol.

use schemars::JsonSchema;
use serde::Deserialize;
use serde::Serialize;
use ts_rs::TS;

/// Maximum coordinate space for a clipped raster. The allocated bitmap is bounded separately.
pub const MAX_PDF_REGION_DIMENSION: u32 = 262_144;
pub const MAX_PDF_REGION_EDGE: u32 = 2048;
const MAX_PDF_REGION_ORIGIN: u32 = MAX_PDF_REGION_DIMENSION - 1;

/// Selects whether an Agent needs visual evidence or text and annotations only.
#[derive(Clone, Copy, Deserialize, Serialize)]
pub enum PdfOutput {
    Text,
    Image,
}

/// Page-relative coordinates in the displayed page, with the origin at the top left.
#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfRect {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

/// A clip in the displayed page's pixel grid at the requested render dimension.
#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfRasterRegion {
    #[schemars(range(max = MAX_PDF_REGION_ORIGIN))]
    pub x: u32,
    #[schemars(range(max = MAX_PDF_REGION_ORIGIN))]
    pub y: u32,
    #[schemars(range(min = 1, max = MAX_PDF_REGION_EDGE))]
    pub width: u32,
    #[schemars(range(min = 1, max = MAX_PDF_REGION_EDGE))]
    pub height: u32,
}

/// History replay mutates the native snapshot without painting intermediate states.
#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum PdfHistoryRaster {
    Undo,
    Replay,
    Region { region: PdfRasterRegion },
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfPoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfCharacter {
    pub text: String,
    pub bounds: PdfRect,
    /// Character origin along the displayed page's vertical axis.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub baseline: Option<f32>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfAnnotation {
    /// Index is valid only for this page and document revision.
    pub index: u32,
    pub kind: String,
    pub contents: String,
    pub author: String,
    pub bounds: PdfRect,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfOutlineEntry {
    pub title: String,
    pub target: Option<PdfOutlineTarget>,
    pub children: Vec<PdfOutlineEntry>,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfOutlineTarget {
    #[schemars(range(min = 1))]
    pub page: u32,
    /// Vertical position in the displayed page, from its top to its bottom.
    #[schemars(range(min = 0, max = 1))]
    pub top: Option<f32>,
}

/// Continuation in the original page text, before whitespace normalization.
#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfSearchCursor {
    #[schemars(range(min = 1))]
    pub page: u32,
    /// Zero-based UTF-16 offset in this physical page.
    #[schemars(range(max = 120000))]
    pub offset: u32,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfSearchRequest {
    #[schemars(length(min = 1, max = 512))]
    pub query: String,
    pub match_case: bool,
    pub whole_word: bool,
    pub is_regex: bool,
    pub cursor: PdfSearchCursor,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfSearchMatch {
    pub page: u32,
    /// Half-open UTF-16 range in the saved or working page's original text.
    pub start: u32,
    pub end: u32,
    pub excerpt: String,
    /// Individual line fragments in displayed page coordinates.
    pub bounds: Vec<PdfRect>,
    pub bounds_truncated: bool,
}

/// A bounded search over one immutable document revision, with no raster output.
#[derive(Clone, Debug, Deserialize, JsonSchema, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfSearchResult {
    pub sha256: String,
    pub page_count: u32,
    pub matches: Vec<PdfSearchMatch>,
    pub next: Option<PdfSearchCursor>,
    pub truncated_pages: Vec<u32>,
    pub empty_pages: Vec<u32>,
    /// A large image and very little native text, such as a header over a scan.
    #[serde(default)]
    pub sparse_image_pages: Vec<u32>,
    pub invalid_pattern: bool,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum PdfAnnotationEdit {
    Highlight { bounds: PdfRect, contents: String },
    Note { bounds: PdfRect, contents: String },
    Text { bounds: PdfRect, contents: String },
    Ink { points: Vec<PdfPoint> },
    Update { index: u32, contents: String },
    Delete { index: u32 },
}

/// A full rewrite could invalidate a signature or remove document protection.
#[derive(Clone, Copy, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub enum PdfAnnotationRestriction {
    Signed,
    Protected,
}

#[derive(Clone, Debug, Deserialize, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PdfPage {
    pub revision: u32,
    pub sha256: String,
    pub page_count: u32,
    pub page: u32,
    pub width: u32,
    pub height: u32,
    pub width_points: f32,
    pub height_points: f32,
    pub text: String,
    pub text_truncated: bool,
    /// A large image coexists with sparse native text. This hint does not run OCR.
    #[serde(default)]
    pub sparse_image: bool,
    pub characters: Vec<PdfCharacter>,
    pub annotations: Vec<PdfAnnotation>,
    pub annotations_truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub annotation_restriction: Option<PdfAnnotationRestriction>,
    /// A clipped edit image is placed at this offset in the full page raster.
    /// Text and character geometry are omitted for edits; they belong to the existing base page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub image_region: Option<PdfRasterRegion>,
    pub image_size: usize,
    /// Digest used by PNG range reads. Empty for a leased local raster.
    pub image_sha256: String,
    /// Bearer reference to a local RGBA artifact, issued by the document host.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub local_raster: Option<String>,
    pub file_size: usize,
}

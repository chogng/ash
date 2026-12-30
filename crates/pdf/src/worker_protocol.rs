//! Private wire contract for the native PDF worker and its host.

use crate::PdfAnnotationEdit;
use crate::PdfOutlineEntry;
use crate::PdfOutput;
use crate::PdfPage;
use crate::PdfRasterRegion;
use crate::PdfSearchRequest;
use crate::PdfSearchResult;
use serde::Deserialize;
use serde::Serialize;

pub const MAX_RGBA_PAGE_EDGE: u32 = 4096;
pub const MAX_RGBA_PAGE_PIXELS: u32 = 5 * 1024 * 1024;

pub const EXECUTABLE: &str = if cfg!(windows) {
    "ash-pdf-worker.exe"
} else {
    "ash-pdf-worker"
};
/// A worker checks this version before reading document requests from stdin.
pub const PROTOCOL_ARGUMENT: &str = "--pdf-worker-protocol=3";
/// Installed PDF file tools use the page and search contract that predates document info.
pub const FILE_TOOL_ARGUMENT: &str = "--pdf-worker-protocol=2";

pub fn pdfium_resource() -> std::path::PathBuf {
    std::path::Path::new("pdfium").join(format!(
        "{}pdfium{}",
        std::env::consts::DLL_PREFIX,
        std::env::consts::DLL_SUFFIX
    ))
}

#[derive(Deserialize, Serialize)]
pub struct EngineRequest {
    pub source: std::path::PathBuf,
    pub source_sha256: Option<String>,
    pub operation: EngineOperation,
}

#[derive(Deserialize, Serialize)]
pub enum EngineOperation {
    Page(PageRequest),
    Info,
    Outline,
    Search(PdfSearchRequest),
}

impl EngineOperation {
    pub fn modifies_document(&self) -> bool {
        matches!(self, Self::Page(request) if request.modified.is_some())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub enum RasterArea {
    Page,
    PageImage,
    RgbaPageImage,
    Tile(PdfRasterRegion),
    RgbaTile(PdfRasterRegion),
    EditedAnnotation,
    PreviousAnnotation,
    ReplayEdit,
    AnnotationRegion(PdfRasterRegion),
}

#[derive(Deserialize, Serialize)]
pub struct PageRequest {
    pub image: std::path::PathBuf,
    pub modified: Option<std::path::PathBuf>,
    pub page: u32,
    pub dimension: u32,
    pub area: RasterArea,
    pub output: PdfOutput,
    pub edit: Option<PdfAnnotationEdit>,
}

#[derive(Deserialize, Serialize)]
pub enum EngineResult {
    Page(PdfPage),
    Info(PdfDocumentInfo),
    Outline(Vec<PdfOutlineEntry>),
    Search(PdfSearchResult),
}

#[derive(Deserialize, Serialize)]
pub struct PdfDocumentInfo {
    pub title: Option<String>,
    pub page_count: u32,
}

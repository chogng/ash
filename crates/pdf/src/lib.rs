//! aspdf's native PDF domain. PDFium is loaded only in an expendable helper process.

mod annotations;
mod engine;
mod service;
mod worker;

pub use ash_pdf_contract::PdfAnnotation;
pub use ash_pdf_contract::PdfAnnotationEdit;
pub use ash_pdf_contract::PdfCharacter;
pub use ash_pdf_contract::PdfHistoryRaster;
pub use ash_pdf_contract::PdfOutlineEntry;
pub use ash_pdf_contract::PdfPage;
pub use ash_pdf_contract::PdfPoint;
pub use ash_pdf_contract::PdfRasterRegion;
pub use ash_pdf_contract::PdfRect;
pub use service::PdfService;

use serde::Deserialize;
use serde::Serialize;

pub const WORKER_ARGUMENT: &str = "--ash-pdf-worker";
pub const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_CHUNK_BYTES: usize = 192 * 1024;

#[derive(Debug)]
pub enum PdfError {
    Invalid,
    NotFound,
    Conflict,
    Capacity,
    Cancelled,
    Failed(String),
}

impl std::fmt::Display for PdfError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Failed(message) => f.write_str(message),
            error => write!(f, "PDF operation failed: {error:?}"),
        }
    }
}

impl std::error::Error for PdfError {}

/// Selects whether an Agent needs visual evidence or text and annotations only.
#[derive(Clone, Copy, Deserialize, Serialize)]
pub enum PdfOutput {
    Text,
    Image,
}

#[derive(Deserialize, Serialize)]
struct EngineRequest {
    source: std::path::PathBuf,
    source_sha256: Option<String>,
    operation: EngineOperation,
}

#[derive(Deserialize, Serialize)]
enum EngineOperation {
    Page(PageRequest),
    Outline,
}

impl EngineOperation {
    fn modifies_document(&self) -> bool {
        matches!(self, Self::Page(request) if request.modified.is_some())
    }
}

/// Selects the pixels and metadata needed by a read-only render.
pub enum PdfRenderTarget {
    Page,
    PageImage,
    Tile(PdfRasterRegion),
}

impl PdfRenderTarget {
    pub fn from_request(region: Option<PdfRasterRegion>, raster_only: bool) -> Self {
        match region {
            Some(region) => Self::Tile(region),
            None if raster_only => Self::PageImage,
            None => Self::Page,
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
enum RasterArea {
    Page,
    PageImage,
    Tile(PdfRasterRegion),
    EditedAnnotation,
    PreviousAnnotation,
    ReplayEdit,
    AnnotationRegion(PdfRasterRegion),
}

#[derive(Deserialize, Serialize)]
struct PageRequest {
    image: std::path::PathBuf,
    modified: Option<std::path::PathBuf>,
    page: u32,
    dimension: u32,
    area: RasterArea,
    output: PdfOutput,
    edit: Option<PdfAnnotationEdit>,
}

#[derive(Deserialize, Serialize)]
enum EngineResult {
    Page(PdfPage),
    Outline(Vec<PdfOutlineEntry>),
}

/// Keeps one PDFium document in an expendable helper. The parent owns timeouts,
/// cancellation and the private directory; binary artifacts never cross JSON pipes.
pub fn run_worker() -> Result<(), String> {
    engine::serve()
}

#[cfg(test)]
#[path = "pdf_tests.rs"]
mod tests;

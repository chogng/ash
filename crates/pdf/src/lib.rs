//! PDF domain types and the optional host-side document service.

#[cfg(feature = "runtime")]
mod service;
mod types;
#[cfg(feature = "runtime")]
mod worker;

#[doc(hidden)]
pub mod worker_protocol;

#[cfg(feature = "runtime")]
pub use service::MAX_CHUNK_BYTES;
#[cfg(feature = "runtime")]
pub use service::PdfError;
#[cfg(feature = "runtime")]
pub use service::PdfRenderTarget;
#[cfg(feature = "runtime")]
pub use service::PdfRevision;
#[cfg(feature = "runtime")]
pub use service::PdfService;
pub use types::MAX_PDF_REGION_DIMENSION;
pub use types::MAX_PDF_REGION_EDGE;
pub use types::PdfAnnotation;
pub use types::PdfAnnotationEdit;
pub use types::PdfAnnotationRestriction;
pub use types::PdfCharacter;
pub use types::PdfHistoryRaster;
pub use types::PdfOutlineEntry;
pub use types::PdfOutlineTarget;
pub use types::PdfOutput;
pub use types::PdfPage;
pub use types::PdfPoint;
pub use types::PdfRasterRegion;
pub use types::PdfRect;
pub use types::PdfSearchCursor;
pub use types::PdfSearchMatch;
pub use types::PdfSearchRequest;
pub use types::PdfSearchResult;
pub use worker_protocol::PdfDocumentInfo;

pub const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;

#[cfg(all(test, feature = "runtime"))]
#[path = "service_tests.rs"]
mod tests;

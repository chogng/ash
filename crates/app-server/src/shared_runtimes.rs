//! Product-owned worker entry points. A package can select a runtime by ID only.
use std::path::PathBuf;

pub(crate) fn resolve(name: &str) -> Option<PathBuf> {
    [ash_pdf::PdfService::shared_runtime]
        .into_iter()
        .filter_map(|provider| provider())
        .find_map(|(id, path)| (name == id).then_some(path))
}

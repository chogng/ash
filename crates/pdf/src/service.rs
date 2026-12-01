use crate::EngineOperation;
use crate::EngineRequest;
use crate::EngineResult;
use crate::MAX_CHUNK_BYTES;
use crate::MAX_FILE_BYTES;
use crate::PageRequest;
use crate::PdfAnnotationEdit;
use crate::PdfError;
use crate::PdfHistoryRaster;
use crate::PdfOutlineEntry;
use crate::PdfOutput;
use crate::PdfPage;
use crate::PdfRasterRegion;
use crate::PdfRenderTarget;
use crate::RasterArea;
use crate::worker;
use ash_pdf_contract::MAX_PDF_REGION_DIMENSION;
use ash_pdf_contract::MAX_PDF_REGION_EDGE;
use std::collections::BTreeMap;
use std::collections::VecDeque;
use std::fs::File;
use std::fs::OpenOptions;
use std::io::Read;
use std::io::Seek;
use std::io::SeekFrom;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

/// Owns bounded, connection-local PDF working snapshots. Only authorized bytes enter;
/// source paths and exports stay private to this domain. Project enumeration never
/// opens PDFium documents. Native documents and page caches are both independently bounded.
pub struct PdfService {
    executable: PathBuf,
    documents: Mutex<BTreeMap<(u64, String), Arc<Document>>>,
}

struct Document {
    expected: usize,
    cancelled: AtomicBool,
    state: Mutex<DocumentState>,
}

struct DocumentState {
    // Drop the worker before its backing files, including on Windows.
    worker: worker::Handle,
    directory: tempfile::TempDir,
    source: PathBuf,
    source_sha256: Option<String>,
    // Retain one immutable predecessor on disk so undoing the most recent edit
    // restores even an imported appearance without uploading or replaying the PDF.
    previous: Option<PreviousAnnotation>,
    uploaded: usize,
    revision: u32,
    sequence: u64,
    pages: VecDeque<CachedPage>,
}

struct PreviousAnnotation {
    source: PathBuf,
    sha256: Option<String>,
    page: u32,
    dimension: u32,
    region: PdfRasterRegion,
}

struct CachedPage {
    // Edit clips are retrieved by image digest. Page and tile reads have independent cache keys.
    dimension: u32,
    area: RasterArea,
    metadata: PdfPage,
    image: PathBuf,
}

impl DocumentState {
    fn new() -> Result<Self, PdfError> {
        let directory = tempfile::Builder::new()
            .prefix("ash-pdf-")
            .tempdir()
            .map_err(failed)?;
        let source = directory.path().join("source-0.pdf");
        File::create(&source).map_err(failed)?;
        Ok(Self {
            worker: worker::handle()?,
            directory,
            source,
            source_sha256: None,
            previous: None,
            uploaded: 0,
            revision: 0,
            sequence: 0,
            pages: VecDeque::new(),
        })
    }
}

impl Drop for DocumentState {
    fn drop(&mut self) {
        worker::release(&self.worker);
    }
}

impl PdfService {
    pub fn is_available(&self) -> bool {
        crate::engine::library_path().is_ok()
    }

    pub fn new(executable: PathBuf) -> Self {
        Self {
            executable,
            documents: Mutex::default(),
        }
    }

    pub fn open(&self, owner: u64, id: &str, size: usize) -> Result<(), PdfError> {
        self.register_document(owner, id, size).map(|_| ())
    }

    fn register_document(
        &self,
        owner: u64,
        id: &str,
        size: usize,
    ) -> Result<Arc<Document>, PdfError> {
        if id.is_empty() || id.len() > 128 || !(1..=MAX_FILE_BYTES).contains(&size) {
            return Err(PdfError::Invalid);
        }
        let mut documents = self.documents.lock().map_err(failed)?;
        if documents.contains_key(&(owner, id.into())) {
            return Err(PdfError::Conflict);
        }
        if documents.len() >= 16 {
            return Err(PdfError::Capacity);
        }
        let own: Vec<_> = documents
            .iter()
            .filter(|((candidate, _), _)| *candidate == owner)
            .collect();
        if own.len() >= 8
            || own
                .iter()
                .map(|(_, document)| document.expected)
                .sum::<usize>()
                + size
                > 256 * 1024 * 1024
        {
            return Err(PdfError::Capacity);
        }
        let document = Arc::new(Document {
            expected: size,
            cancelled: AtomicBool::new(false),
            state: Mutex::new(DocumentState::new()?),
        });
        documents.insert((owner, id.into()), Arc::clone(&document));
        Ok(document)
    }

    pub fn append(
        &self,
        owner: u64,
        id: &str,
        offset: usize,
        bytes: &[u8],
    ) -> Result<usize, PdfError> {
        let document = self.document(owner, id)?;
        let mut state = document.state.lock().map_err(failed)?;
        if document.cancelled.load(Ordering::Acquire) {
            return Err(PdfError::Cancelled);
        }
        if bytes.is_empty()
            || bytes.len() > MAX_CHUNK_BYTES
            || state.uploaded != offset
            || offset + bytes.len() > document.expected
            || state.revision != 0
        {
            return Err(PdfError::Invalid);
        }
        OpenOptions::new()
            .append(true)
            .open(&state.source)
            .map_err(failed)?
            .write_all(bytes)
            .map_err(failed)?;
        state.uploaded += bytes.len();
        Ok(state.uploaded)
    }

    /// Imports an authorized snapshot without sending its bytes through the renderer.
    pub fn open_from_reader(
        &self,
        owner: u64,
        id: &str,
        size: usize,
        reader: impl Read,
    ) -> Result<(), PdfError> {
        let document = self.register_document(owner, id, size)?;
        let result = (|| {
            let mut state = document.state.lock().map_err(failed)?;
            if document.cancelled.load(Ordering::Acquire) {
                return Err(PdfError::Cancelled);
            }
            let mut output = File::options()
                .write(true)
                .open(&state.source)
                .map_err(failed)?;
            let copied =
                std::io::copy(&mut reader.take(size as u64 + 1), &mut output).map_err(failed)?;
            if copied != size as u64 {
                return Err(PdfError::Invalid);
            }
            if document.cancelled.load(Ordering::Acquire) {
                return Err(PdfError::Cancelled);
            }
            state.uploaded = size;
            Ok(())
        })();
        if result.is_err() {
            document.cancelled.store(true, Ordering::Release);
            if let Ok(mut documents) = self.documents.lock() {
                let key = (owner, id.into());
                if documents
                    .get(&key)
                    .is_some_and(|entry| Arc::ptr_eq(entry, &document))
                {
                    documents.remove(&key);
                }
            }
        }
        result
    }

    pub fn page(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        page: u32,
        dimension: u32,
        edit: Option<PdfAnnotationEdit>,
    ) -> Result<PdfPage, PdfError> {
        self.page_with_cancellation(
            owner,
            id,
            revision,
            (page, dimension, RasterArea::Page),
            edit,
            &|| false,
        )
    }

    /// Returns the page's annotations and the updated pixels within the edited annotation bounds.
    pub fn edit_annotation(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        page: u32,
        dimension: u32,
        edit: PdfAnnotationEdit,
    ) -> Result<PdfPage, PdfError> {
        self.page_with_cancellation(
            owner,
            id,
            revision,
            (page, dimension, RasterArea::EditedAnnotation),
            Some(edit),
            &|| false,
        )
    }

    pub fn history_page(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        (page, dimension): (u32, u32),
        history: PdfHistoryRaster,
        edit: Option<PdfAnnotationEdit>,
    ) -> Result<PdfPage, PdfError> {
        let area = match (history, &edit) {
            (PdfHistoryRaster::Undo, None) => RasterArea::PreviousAnnotation,
            (PdfHistoryRaster::Replay, Some(_)) => RasterArea::ReplayEdit,
            (PdfHistoryRaster::Region { region }, None) => RasterArea::AnnotationRegion(region),
            _ => return Err(PdfError::Invalid),
        };
        self.page_with_cancellation(owner, id, revision, (page, dimension, area), edit, &|| {
            false
        })
    }

    pub fn render_page(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        page: u32,
        (dimension, target): (u32, PdfRenderTarget),
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PdfPage, PdfError> {
        self.page_with_cancellation(
            owner,
            id,
            revision,
            (
                page,
                dimension,
                match target {
                    PdfRenderTarget::Page => RasterArea::Page,
                    PdfRenderTarget::PageImage => RasterArea::PageImage,
                    PdfRenderTarget::Tile(region) => RasterArea::Tile(region),
                },
            ),
            None,
            cancelled,
        )
    }

    pub fn outline(
        &self,
        owner: u64,
        id: &str,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<PdfOutlineEntry>, PdfError> {
        let document = self.document(owner, id)?;
        let state = document.state.lock().map_err(failed)?;
        let cancelled = || cancelled() || document.cancelled.load(Ordering::Acquire);
        if state.uploaded != document.expected {
            return Err(PdfError::Invalid);
        }
        let request = EngineRequest {
            source: state.source.clone(),
            source_sha256: state.source_sha256.clone(),
            operation: EngineOperation::Outline,
        };
        let result = worker::run(&state.worker, &self.executable, &request, &cancelled)?;
        if cancelled() {
            return Err(PdfError::Cancelled);
        }
        match result {
            EngineResult::Outline(entries) => Ok(entries),
            EngineResult::Page(_) => Err(PdfError::Failed("Invalid PDF worker outline".into())),
        }
    }

    fn page_with_cancellation(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        (page, dimension, area): (u32, u32, RasterArea),
        edit: Option<PdfAnnotationEdit>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PdfPage, PdfError> {
        if cancelled() {
            return Err(PdfError::Cancelled);
        }
        let document = self.document(owner, id)?;
        let mut state = document.state.lock().map_err(failed)?;
        let cancelled = || cancelled() || document.cancelled.load(Ordering::Acquire);
        if state.revision != revision {
            return Err(PdfError::Conflict);
        }
        let maximum = if matches!(area, RasterArea::Tile(_)) {
            MAX_PDF_REGION_DIMENSION
        } else {
            2048
        };
        if page == 0 || !(256..=maximum).contains(&dimension) || state.uploaded != document.expected
        {
            return Err(PdfError::Invalid);
        }
        if let RasterArea::Tile(region) | RasterArea::AnnotationRegion(region) = area
            && (!(1..=MAX_PDF_REGION_EDGE).contains(&region.width)
                || !(1..=MAX_PDF_REGION_EDGE).contains(&region.height)
                || region.x.saturating_add(region.width) > dimension
                || region.y.saturating_add(region.height) > dimension)
        {
            return Err(PdfError::Invalid);
        }
        if cancelled() {
            return Err(PdfError::Cancelled);
        }
        if edit.is_none() && area != RasterArea::PreviousAnnotation {
            if let Some(index) = state.pages.iter().position(|cached| {
                cached.metadata.page == page && cached.dimension == dimension && cached.area == area
            }) {
                let cached = state.pages.remove(index).ok_or(PdfError::NotFound)?;
                let result = cached.metadata.clone();
                state.pages.push_back(cached);
                return Ok(result);
            }
        }
        self.perform(
            &mut state,
            (page, dimension, area),
            PdfOutput::Image,
            edit,
            &cancelled,
        )
    }

    fn perform(
        &self,
        state: &mut DocumentState,
        (page, dimension, area): (u32, u32, RasterArea),
        output: PdfOutput,
        edit: Option<PdfAnnotationEdit>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PdfPage, PdfError> {
        state.sequence = state.sequence.checked_add(1).ok_or(PdfError::Capacity)?;
        let image = state
            .directory
            .path()
            .join(format!("page-{}.png", state.sequence));
        let modified = edit.as_ref().map(|_| {
            state
                .directory
                .path()
                .join(format!("source-{}.pdf", state.sequence))
        });
        let restoring = area == RasterArea::PreviousAnnotation;
        let (source, digest, paint_area) = if restoring {
            let previous = state
                .previous
                .as_ref()
                .filter(|previous| previous.page == page && previous.dimension == dimension)
                .ok_or(PdfError::Conflict)?;
            worker::release(&state.worker);
            (
                &previous.source,
                &previous.sha256,
                RasterArea::AnnotationRegion(previous.region),
            )
        } else {
            (&state.source, &state.source_sha256, area)
        };
        let request = EngineRequest {
            source: source.clone(),
            source_sha256: digest.clone(),
            operation: EngineOperation::Page(PageRequest {
                image: image.clone(),
                modified: modified.clone(),
                page,
                dimension,
                area: paint_area,
                output,
                edit,
            }),
        };
        let result = worker::run(&state.worker, &self.executable, &request, cancelled);
        // Failed edits may have changed native memory. Discard that helper and all
        // uncommitted artifacts; reopening always uses the last committed snapshot.
        let mut metadata = match result {
            Ok(EngineResult::Page(page)) if !cancelled() => page,
            other => {
                worker::release(&state.worker);
                let _ = std::fs::remove_file(&image);
                if let Some(path) = modified {
                    let _ = std::fs::remove_file(path);
                }
                return Err(match other {
                    Err(error) => error,
                    Ok(_) if cancelled() => PdfError::Cancelled,
                    Ok(_) => PdfError::Failed("Invalid PDF worker page".into()),
                });
            }
        };
        if restoring || modified.is_some() {
            // Each helper owns its open source file. Release it before switching
            // files, even if validation of the new artifacts subsequently fails.
            worker::release(&state.worker);
        }
        let image_size = if matches!(output, PdfOutput::Image) && area != RasterArea::ReplayEdit {
            std::fs::metadata(&image).map_err(failed)?.len() as usize
        } else {
            0
        };
        if image_size != metadata.image_size || image_size > 16 * 1024 * 1024 {
            worker::release(&state.worker);
            return Err(PdfError::Failed("Invalid PDF worker image".into()));
        }
        let replacement = if restoring {
            state
                .previous
                .as_ref()
                .map(|previous| previous.source.clone())
        } else {
            modified
        };
        if let Some(path) = replacement {
            let size = std::fs::metadata(&path).map_err(failed)?.len() as usize;
            if size != metadata.file_size || size > MAX_FILE_BYTES {
                return Err(PdfError::Failed("Invalid PDF worker document".into()));
            }
            let revision = state.revision.checked_add(1).ok_or(PdfError::Capacity)?;
            if let Some(previous) = state.previous.take()
                && !restoring
            {
                let _ = std::fs::remove_file(previous.source);
            }
            let old_source = std::mem::replace(&mut state.source, path);
            if let Some(region) = metadata.image_region
                && !restoring
            {
                state.previous = Some(PreviousAnnotation {
                    source: old_source,
                    sha256: state.source_sha256.take(),
                    page,
                    dimension,
                    region,
                });
            } else {
                let _ = std::fs::remove_file(old_source);
            }
            state.revision = revision;
            state.pages.retain_mut(|cached| {
                if cached.metadata.page == page {
                    let _ = std::fs::remove_file(&cached.image);
                    return false;
                }
                // Annotation edits leave other pages' pixels and geometry intact.
                cached.metadata.revision = revision;
                cached.metadata.sha256.clone_from(&metadata.sha256);
                cached.metadata.file_size = size;
                true
            });
        }
        // Each revision owns a private immutable source. Its digest survives PDFium
        // helper eviction and advances only after the modified file is committed.
        state.source_sha256 = Some(metadata.sha256.clone());
        metadata.revision = state.revision;
        if matches!(output, PdfOutput::Image) && area != RasterArea::ReplayEdit {
            state.pages.push_back(CachedPage {
                dimension,
                area,
                metadata: metadata.clone(),
                image,
            });
            // Two rendered pages per open document; PNG bytes remain on disk. Never
            // retain a bitmap or DOM layer for each page of a thousand-page document.
            while state.pages.len() > 2 {
                if let Some(cached) = state.pages.pop_front() {
                    let _ = std::fs::remove_file(cached.image);
                }
            }
        }
        Ok(metadata)
    }

    /// Reads bounded chunks without reconstructing the complete source or PNG in memory.
    pub fn read(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        image: bool,
        image_sha256: Option<&str>,
        offset: usize,
        maximum: usize,
    ) -> Result<(Vec<u8>, bool), PdfError> {
        if !(1..=MAX_CHUNK_BYTES).contains(&maximum) {
            return Err(PdfError::Invalid);
        }
        let document = self.document(owner, id)?;
        let state = document.state.lock().map_err(failed)?;
        if document.cancelled.load(Ordering::Acquire) {
            return Err(PdfError::Cancelled);
        }
        if state.revision != revision {
            return Err(PdfError::Conflict);
        }
        let path = if image {
            &state
                .pages
                .iter()
                .find(|page| Some(page.metadata.image_sha256.as_str()) == image_sha256)
                .ok_or(PdfError::Conflict)?
                .image
        } else {
            &state.source
        };
        let mut file = File::open(path).map_err(failed)?;
        let length = file.metadata().map_err(failed)?.len() as usize;
        if offset > length {
            return Err(PdfError::Invalid);
        }
        file.seek(SeekFrom::Start(offset as u64)).map_err(failed)?;
        let mut bytes = vec![0; maximum.min(length - offset)];
        file.read_exact(&mut bytes).map_err(failed)?;
        let eof = offset + bytes.len() == length;
        Ok((bytes, eof))
    }

    /// Cancellation is published before waiting for the state lock or helper shutdown.
    pub fn close(&self, owner: u64, id: &str) {
        let document = self
            .documents
            .lock()
            .ok()
            .and_then(|mut documents| documents.remove(&(owner, id.into())));
        if let Some(document) = document {
            document.cancelled.store(true, Ordering::Release);
        }
    }

    pub fn close_owner(&self, owner: u64) {
        let removed = if let Ok(mut documents) = self.documents.lock() {
            let keys: Vec<_> = documents
                .keys()
                .filter(|(candidate, _)| *candidate == owner)
                .cloned()
                .collect();
            keys.into_iter()
                .filter_map(|key| documents.remove(&key))
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        for document in &removed {
            document.cancelled.store(true, Ordering::Release);
        }
    }

    fn document(&self, owner: u64, id: &str) -> Result<Arc<Document>, PdfError> {
        self.documents
            .lock()
            .map_err(failed)?
            .get(&(owner, id.into()))
            .cloned()
            .ok_or(PdfError::NotFound)
    }

    /// Processes an authorized saved snapshot. Text-only Agent reads skip rasterization,
    /// PNG encoding and character positioning while retaining text and annotation evidence.
    pub fn process(
        &self,
        bytes: &[u8],
        page: u32,
        output: PdfOutput,
        edit: Option<PdfAnnotationEdit>,
        cancelled: impl Fn() -> bool,
    ) -> Result<(PdfPage, Vec<u8>, Option<Vec<u8>>), PdfError> {
        if bytes.is_empty() || bytes.len() > MAX_FILE_BYTES {
            return Err(PdfError::Invalid);
        }
        if cancelled() {
            return Err(PdfError::Cancelled);
        }
        let mut state = DocumentState::new()?;
        std::fs::write(&state.source, bytes).map_err(failed)?;
        let modified = edit.is_some();
        let metadata = self.perform(
            &mut state,
            (page, 1600, RasterArea::Page),
            output,
            edit,
            &cancelled,
        )?;
        let image = state
            .pages
            .back()
            .map(|page| std::fs::read(&page.image).map_err(failed))
            .transpose()?
            .unwrap_or_default();
        let bytes = if modified {
            Some(std::fs::read(&state.source).map_err(failed)?)
        } else {
            None
        };
        Ok((metadata, image, bytes))
    }
}

impl Drop for PdfService {
    fn drop(&mut self) {
        if let Ok(documents) = self.documents.get_mut() {
            for document in documents.values() {
                document.cancelled.store(true, Ordering::Release);
            }
        }
    }
}

fn failed(error: impl std::fmt::Display) -> PdfError {
    PdfError::Failed(error.to_string())
}

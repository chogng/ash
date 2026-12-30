use crate::MAX_FILE_BYTES;
use crate::MAX_PDF_REGION_DIMENSION;
use crate::MAX_PDF_REGION_EDGE;
use crate::PdfAnnotationEdit;
use crate::PdfDocumentInfo;
use crate::PdfHistoryRaster;
use crate::PdfOutlineEntry;
use crate::PdfOutput;
use crate::PdfPage;
use crate::PdfRasterRegion;
use crate::PdfSearchRequest;
use crate::PdfSearchResult;
use crate::worker;
use crate::worker_protocol::EngineOperation;
use crate::worker_protocol::EngineRequest;
use crate::worker_protocol::EngineResult;
use crate::worker_protocol::MAX_RGBA_PAGE_EDGE;
use crate::worker_protocol::MAX_RGBA_PAGE_PIXELS;
use crate::worker_protocol::PageRequest;
use crate::worker_protocol::RasterArea;
use ash_install_context::InstallContext;
use ash_install_context::InstallMethod;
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
use std::sync::RwLock;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;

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

/// Selects the pixels and metadata needed by a read-only render.
pub enum PdfRenderTarget {
    Page,
    PageImage,
    RgbaPageImage,
    LocalPagePreview,
    Tile(PdfRasterRegion),
    RgbaTile(PdfRasterRegion),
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

/// Owns bounded, connection-local PDF working snapshots. Only authorized bytes enter;
/// source paths and exports stay private to this domain. Project enumeration never
/// opens PDFium documents. Native documents and page caches are both independently bounded.
pub struct PdfService {
    executable: PathBuf,
    development_runtime: Option<PathBuf>,
    documents: Mutex<BTreeMap<(u64, String), Arc<Document>>>,
}

struct Document {
    expected: usize,
    cancelled: AtomicBool,
    /// Pins the source path while a raster worker runs outside the state lock.
    source_lease: RwLock<()>,
    state: Mutex<DocumentState>,
}

/// A revision guard remains tied to the original document even if its ID is reused.
pub struct PdfRevision {
    document: Arc<Document>,
    revision: u32,
}

impl PdfRevision {
    pub fn check(&self) -> Result<(), PdfError> {
        let state = self.document.state.lock().map_err(failed)?;
        if self.document.cancelled.load(Ordering::Acquire) {
            return Err(PdfError::Cancelled);
        }
        if state.revision != self.revision {
            return Err(PdfError::Conflict);
        }
        Ok(())
    }
}

struct DocumentState {
    // Drop the worker before its backing files, including on Windows.
    worker: worker::Handle,
    raster_worker: worker::Handle,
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
        // The desktop reader accepts an opaque reference to this directory.
        let mut nonce = [0; 16];
        getrandom::getrandom(&mut nonce).map_err(failed)?;
        let prefix = format!("ash-pdf-{:032x}", u128::from_ne_bytes(nonce));
        let directory = tempfile::Builder::new()
            .prefix(&prefix)
            .rand_bytes(0)
            .tempdir()
            .map_err(failed)?;
        let source = directory.path().join("source-0.pdf");
        File::create(&source).map_err(failed)?;
        Ok(Self {
            worker: worker::handle()?,
            raster_worker: worker::handle()?,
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

    fn check_render(
        &self,
        expected: usize,
        revision: u32,
        page: u32,
        dimension: u32,
        area: RasterArea,
    ) -> Result<(), PdfError> {
        if self.revision != revision {
            return Err(PdfError::Conflict);
        }
        let maximum = match area {
            RasterArea::Tile(_) | RasterArea::RgbaTile(_) => MAX_PDF_REGION_DIMENSION,
            RasterArea::RgbaPageImage => MAX_RGBA_PAGE_EDGE,
            _ => 2048,
        };
        if page == 0 || !(256..=maximum).contains(&dimension) || self.uploaded != expected {
            return Err(PdfError::Invalid);
        }
        if let RasterArea::Tile(region)
        | RasterArea::RgbaTile(region)
        | RasterArea::AnnotationRegion(region) = area
            && (!(1..=MAX_PDF_REGION_EDGE).contains(&region.width)
                || !(1..=MAX_PDF_REGION_EDGE).contains(&region.height)
                || region.x.saturating_add(region.width) > dimension
                || region.y.saturating_add(region.height) > dimension)
        {
            return Err(PdfError::Invalid);
        }
        Ok(())
    }

    fn cached_page(&mut self, page: u32, dimension: u32, area: RasterArea) -> Option<PdfPage> {
        let index = self.pages.iter().position(|cached| {
            cached.metadata.page == page && cached.dimension == dimension && cached.area == area
        })?;
        let cached = self.pages.remove(index)?;
        let metadata = cached.metadata.clone();
        self.pages.push_back(cached);
        Some(metadata)
    }

    fn page_image(&self, metadata: &PdfPage) -> Result<Vec<u8>, PdfError> {
        if metadata.image_size == 0 {
            return Ok(Vec::new());
        }
        let page = self
            .pages
            .back()
            .filter(|entry| entry.metadata.image_sha256 == metadata.image_sha256)
            .ok_or(PdfError::NotFound)?;
        std::fs::read(&page.image).map_err(failed)
    }

    fn next_image(&mut self, area: RasterArea) -> Result<PathBuf, PdfError> {
        self.sequence = self.sequence.checked_add(1).ok_or(PdfError::Capacity)?;
        let extension = if matches!(area, RasterArea::RgbaTile(_) | RasterArea::RgbaPageImage) {
            "rgba"
        } else {
            "png"
        };
        Ok(self
            .directory
            .path()
            .join(format!("page-{}.{extension}", self.sequence)))
    }

    fn validate_raster(
        &self,
        image: &std::path::Path,
        metadata: &mut PdfPage,
        area: RasterArea,
        sequence: u64,
    ) -> Result<(), PdfError> {
        let size = std::fs::metadata(image).map_err(failed)?.len() as usize;
        let maximum = if area == RasterArea::RgbaPageImage {
            (MAX_RGBA_PAGE_PIXELS * 4) as usize
        } else {
            16 * 1024 * 1024
        };
        if size != metadata.image_size || size > maximum {
            return Err(PdfError::Failed("Invalid PDF worker image".into()));
        }
        metadata.local_raster = None;
        if matches!(area, RasterArea::RgbaTile(_) | RasterArea::RgbaPageImage) {
            let (width, height, edge) = match area {
                RasterArea::RgbaTile(region) => (region.width, region.height, MAX_PDF_REGION_EDGE),
                _ => (metadata.width, metadata.height, MAX_RGBA_PAGE_EDGE),
            };
            if !(1..=edge).contains(&width)
                || !(1..=edge).contains(&height)
                || width * height > MAX_RGBA_PAGE_PIXELS
                || size != (width * height * 4) as usize
            {
                return Err(PdfError::Failed(
                    "Invalid PDF worker raster dimensions".into(),
                ));
            }
            let directory = self
                .directory
                .path()
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_prefix("ash-pdf-"))
                .ok_or(PdfError::Invalid)?;
            metadata.local_raster = Some(format!("{directory}.{sequence}"));
        }
        Ok(())
    }

    fn remember_page(
        &mut self,
        dimension: u32,
        area: RasterArea,
        metadata: &PdfPage,
        image: PathBuf,
    ) {
        let rgba = metadata.local_raster.is_some();
        // A thumbnail completing during a crop's IPC read must leave that crop
        // available. Each encoding owns two entries within the document cache.
        let same_encoding = |cached: &CachedPage| cached.metadata.local_raster.is_some() == rgba;
        if self
            .pages
            .iter()
            .filter(|cached| same_encoding(cached))
            .count()
            >= 2
            && let Some(index) = self.pages.iter().position(same_encoding)
            && let Some(cached) = self.pages.remove(index)
        {
            let _ = std::fs::remove_file(cached.image);
        }
        self.pages.push_back(CachedPage {
            dimension,
            area,
            metadata: metadata.clone(),
            image,
        });
    }
}

impl Drop for DocumentState {
    fn drop(&mut self) {
        worker::release(&self.worker);
        worker::release(&self.raster_worker);
    }
}

impl PdfService {
    /// Expose only the installed, compatible worker alongside its shared runtime.
    pub fn shared_runtime() -> Option<(&'static str, PathBuf)> {
        let service = Self::installed();
        service
            .is_available()
            .then(|| ("pdfium", service.executable.clone()))
    }

    pub fn is_available(&self) -> bool {
        let context = InstallContext::current();
        let resource = crate::worker_protocol::pdfium_resource();
        self.executable.is_file()
            && if context.package_layout().is_some() {
                context.bundled_resource(resource).is_some()
            } else {
                option_env!("ASH_PDFIUM_LIBRARY_DIR").is_some_and(|directory| {
                    std::path::Path::new(directory)
                        .join(resource.file_name().expect("PDFium has a filename"))
                        .is_file()
                })
            }
    }

    /// Resolves the PDF worker from the same runtime as the serving App Server.
    pub fn installed() -> Self {
        let context = InstallContext::current();
        let name = crate::worker_protocol::EXECUTABLE;
        let executable = if let Some(layout) = context.package_layout() {
            layout.binary_directory().join(name)
        } else {
            std::env::current_exe()
                .map(|path| path.with_file_name(name))
                .unwrap_or_default()
        };
        let mut service = Self::new(executable);
        if context.method() == InstallMethod::Development {
            service.development_runtime = context
                .package_layout()
                .map(|layout| layout.package_directory().to_owned());
        }
        service
    }

    pub fn new(executable: PathBuf) -> Self {
        Self {
            executable,
            development_runtime: None,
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
            source_lease: RwLock::new(()),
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

    /// Copy an uploaded revision without handing the backing path to a consumer.
    pub fn snapshot(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        limit: usize,
    ) -> Result<(PdfRevision, Vec<u8>), PdfError> {
        let document = self.document(owner, id)?;
        let state = document.state.lock().map_err(failed)?;
        if document.cancelled.load(Ordering::Acquire) {
            return Err(PdfError::Cancelled);
        }
        if state.revision != revision {
            return Err(PdfError::Conflict);
        }
        if state.uploaded != document.expected {
            return Err(PdfError::Invalid);
        }
        let mut source = File::open(&state.source).map_err(failed)?;
        if source.metadata().map_err(failed)?.len() > limit.min(MAX_FILE_BYTES) as u64 {
            return Err(PdfError::Capacity);
        }
        let mut bytes = Vec::new();
        source.read_to_end(&mut bytes).map_err(failed)?;
        drop(state);
        Ok((PdfRevision { document, revision }, bytes))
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

    /// Reads one page from an existing snapshot. Text-only reads skip rasterization.
    /// Copy the optional PNG under the same lock so other readers cannot evict it.
    pub fn read_page(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        page: u32,
        output: PdfOutput,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(PdfPage, Vec<u8>), PdfError> {
        let document = self.document(owner, id)?;
        let cancelled = || cancelled() || document.cancelled.load(Ordering::Acquire);
        let mut state = document.state.lock().map_err(failed)?;
        let dimension = 1600;
        let area = RasterArea::Page;
        state.check_render(document.expected, revision, page, dimension, area)?;
        if cancelled() {
            return Err(PdfError::Cancelled);
        }
        let metadata = if matches!(output, PdfOutput::Image)
            && let Some(metadata) = state.cached_page(page, dimension, area)
        {
            metadata
        } else {
            self.perform(
                &mut state,
                (page, dimension, area),
                output,
                None,
                &cancelled,
            )?
        };
        let image = state.page_image(&metadata)?;
        Ok((metadata, image))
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
        let background = matches!(
            target,
            PdfRenderTarget::RgbaPageImage | PdfRenderTarget::RgbaTile(_)
        );
        let area = match target {
            PdfRenderTarget::Page => RasterArea::Page,
            PdfRenderTarget::PageImage => RasterArea::PageImage,
            PdfRenderTarget::RgbaPageImage | PdfRenderTarget::LocalPagePreview => {
                RasterArea::RgbaPageImage
            }
            PdfRenderTarget::Tile(region) => RasterArea::Tile(region),
            PdfRenderTarget::RgbaTile(region) => RasterArea::RgbaTile(region),
        };
        if matches!(
            area,
            RasterArea::PageImage | RasterArea::RgbaPageImage | RasterArea::RgbaTile(_)
        ) {
            let document = self.document(owner, id)?;
            return self.render_snapshot(
                &document,
                revision,
                (page, dimension, area),
                background,
                cancelled,
            );
        }
        self.page_with_cancellation(
            owner,
            id,
            revision,
            (page, dimension, area),
            None,
            cancelled,
        )
    }

    fn render_snapshot(
        &self,
        document: &Document,
        revision: u32,
        (page, dimension, area): (u32, u32, RasterArea),
        background: bool,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PdfPage, PdfError> {
        let _source = document.source_lease.read().map_err(failed)?;
        let cancelled = || cancelled() || document.cancelled.load(Ordering::Acquire);
        let (request, image, sequence, primary, secondary) = {
            let mut state = document.state.lock().map_err(failed)?;
            state.check_render(document.expected, revision, page, dimension, area)?;
            if cancelled() {
                return Err(PdfError::Cancelled);
            }
            if let Some(page) = state.cached_page(page, dimension, area) {
                return Ok(page);
            }
            let image = state.next_image(area)?;
            let request = EngineRequest {
                source: state.source.clone(),
                source_sha256: state.source_sha256.clone(),
                operation: EngineOperation::Page(PageRequest {
                    image: image.clone(),
                    modified: None,
                    page,
                    dimension,
                    area,
                    output: PdfOutput::Image,
                    edit: None,
                }),
            };
            let secondary = background.then(|| state.raster_worker.clone());
            (
                request,
                image,
                state.sequence,
                state.worker.clone(),
                secondary,
            )
        };
        let run = |handle| {
            worker::run(
                handle,
                &self.executable,
                self.development_runtime.as_deref(),
                &request,
                &cancelled,
            )
        };
        let result = run(secondary.as_ref().unwrap_or(&primary));
        let result = match result {
            Err(PdfError::Capacity) if secondary.is_some() => run(&primary),
            result => result,
        };
        let result = (|| {
            let EngineResult::Page(mut metadata) = result? else {
                return Err(PdfError::Failed("Invalid PDF worker page".into()));
            };
            let mut state = document.state.lock().map_err(failed)?;
            if cancelled() {
                return Err(PdfError::Cancelled);
            }
            state.validate_raster(&image, &mut metadata, area, sequence)?;
            state.source_sha256 = Some(metadata.sha256.clone());
            metadata.revision = revision;
            state.remember_page(dimension, area, &metadata, image.clone());
            Ok(metadata)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(image);
        }
        result
    }

    pub fn document_info(
        &self,
        owner: u64,
        id: &str,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PdfDocumentInfo, PdfError> {
        let EngineResult::Info(info) =
            self.query(owner, id, None, EngineOperation::Info, cancelled)?
        else {
            return Err(PdfError::Failed("Invalid PDF worker metadata".into()));
        };
        Ok(info)
    }

    pub fn outline(
        &self,
        owner: u64,
        id: &str,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<PdfOutlineEntry>, PdfError> {
        match self.query(owner, id, None, EngineOperation::Outline, cancelled)? {
            EngineResult::Outline(entries) => Ok(entries),
            _ => Err(PdfError::Failed("Invalid PDF worker outline".into())),
        }
    }

    /// Read one bounded batch. Each request rechecks the revision and gives page turns
    /// and edits an opportunity to run before the caller requests the next batch.
    pub fn search(
        &self,
        owner: u64,
        id: &str,
        revision: u32,
        request: PdfSearchRequest,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PdfSearchResult, PdfError> {
        if request.cursor.page == 0
            || request.cursor.offset > 120_000
            || !(1..=512).contains(&request.query.chars().count())
        {
            return Err(PdfError::Invalid);
        }
        match self.query(
            owner,
            id,
            Some(revision),
            EngineOperation::Search(request),
            cancelled,
        )? {
            EngineResult::Search(result) => Ok(result),
            _ => Err(PdfError::Failed("Invalid PDF worker search result".into())),
        }
    }

    fn query(
        &self,
        owner: u64,
        id: &str,
        revision: Option<u32>,
        operation: EngineOperation,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<EngineResult, PdfError> {
        let document = self.document(owner, id)?;
        let state = document.state.lock().map_err(failed)?;
        let cancelled = || cancelled() || document.cancelled.load(Ordering::Acquire);
        if state.uploaded != document.expected {
            return Err(PdfError::Invalid);
        }
        if revision.is_some_and(|r| r != state.revision) {
            return Err(PdfError::Conflict);
        }
        let request = EngineRequest {
            source: state.source.clone(),
            source_sha256: state.source_sha256.clone(),
            operation,
        };
        let result = worker::run(
            &state.worker,
            &self.executable,
            self.development_runtime.as_deref(),
            &request,
            &cancelled,
        )?;
        if cancelled() {
            return Err(PdfError::Cancelled);
        }
        Ok(result)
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
        let _mutation = if edit.is_some() || area == RasterArea::PreviousAnnotation {
            Some(document.source_lease.write().map_err(failed)?)
        } else {
            None
        };
        let mut state = document.state.lock().map_err(failed)?;
        let cancelled = || cancelled() || document.cancelled.load(Ordering::Acquire);
        state.check_render(document.expected, revision, page, dimension, area)?;
        if cancelled() {
            return Err(PdfError::Cancelled);
        }
        if edit.is_none()
            && area != RasterArea::PreviousAnnotation
            && let Some(metadata) = state.cached_page(page, dimension, area)
        {
            return Ok(metadata);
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
        let image = state.next_image(area)?;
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
        let result = worker::run(
            &state.worker,
            &self.executable,
            self.development_runtime.as_deref(),
            &request,
            cancelled,
        );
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
            worker::release(&state.raster_worker);
        }
        let has_image = matches!(output, PdfOutput::Image) && area != RasterArea::ReplayEdit;
        metadata.local_raster = None;
        if has_image {
            if let Err(error) = state.validate_raster(&image, &mut metadata, area, state.sequence) {
                worker::release(&state.worker);
                let _ = std::fs::remove_file(&image);
                return Err(error);
            }
        } else if metadata.image_size != 0 {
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
        if has_image {
            state.remember_page(dimension, area, &metadata, image);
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
                .find(|page| {
                    page.metadata.local_raster.is_none()
                        && Some(page.metadata.image_sha256.as_str()) == image_sha256
                })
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
        let image = state.page_image(&metadata)?;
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

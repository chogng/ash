use ash_pdf::MAX_FILE_BYTES;
use ash_pdf::MAX_PDF_REGION_DIMENSION;
use ash_pdf::MAX_PDF_REGION_EDGE;
use ash_pdf::PdfAnnotation;
use ash_pdf::PdfAnnotationEdit;
use ash_pdf::PdfAnnotationRestriction;
use ash_pdf::PdfCharacter;
use ash_pdf::PdfDocumentInfo;
use ash_pdf::PdfOutlineEntry;
use ash_pdf::PdfOutlineTarget;
use ash_pdf::PdfOutput;
use ash_pdf::PdfPage;
use ash_pdf::PdfRasterRegion;
use ash_pdf::PdfRect;
use ash_pdf::worker_protocol::EngineOperation;
use ash_pdf::worker_protocol::EngineRequest;
use ash_pdf::worker_protocol::EngineResult;
use ash_pdf::worker_protocol::MAX_RGBA_PAGE_EDGE;
use ash_pdf::worker_protocol::MAX_RGBA_PAGE_PIXELS;
use ash_pdf::worker_protocol::PageRequest;
use ash_pdf::worker_protocol::RasterArea;
use image::ExtendedColorType;
use image::ImageEncoder;
use image::codecs::png::CompressionType;
use image::codecs::png::FilterType;
use image::codecs::png::PngEncoder;
use pdfium_render::prelude::*;
use sha2::Digest;
use sha2::Sha256;
use std::collections::HashSet;
use std::fs::File;
use std::io::BufRead;
use std::io::BufWriter;
use std::io::Write;
use std::path::Path;

const MAX_PAGE_IMAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_TEXT_CHARS: usize = 60_000;

#[path = "search.rs"]
mod search;

pub(super) fn library_path() -> Result<std::path::PathBuf, String> {
    let resource = ash_pdf::worker_protocol::pdfium_resource();
    let context = ash_install_context::InstallContext::current();
    if let Some(path) = context.bundled_resource(&resource) {
        return Ok(path);
    }
    if context.package_layout().is_none() {
        if let Some(directory) = option_env!("ASH_PDFIUM_LIBRARY_DIR") {
            let path = std::path::Path::new(directory)
                .join(resource.file_name().expect("PDFium has a filename"));
            if path.is_file() {
                return Ok(path);
            }
        }
    }
    Err("aspdf's bundled PDFium library is unavailable".into())
}

pub(super) fn serve(document_info: bool) -> Result<(), String> {
    let mut input = std::io::BufReader::new(std::io::stdin());
    let first = read_request(&mut input)?.ok_or("Missing PDF operation")?;
    let pdfium = bind()?;
    let metadata = std::fs::metadata(&first.source).map_err(|error| error.to_string())?;
    if metadata.len() == 0 || metadata.len() > MAX_FILE_BYTES as u64 {
        return Err("Invalid PDF size".into());
    }
    let document = pdfium
        .load_pdf_from_file(&first.source, None)
        .map_err(pdf_error)?;
    let sha256 = if let Some(digest) = &first.source_sha256 {
        if digest.len() != 64
            || !digest
                .bytes()
                .all(|byte| byte.is_ascii_digit() || matches!(byte, b'a'..=b'f'))
        {
            return Err("Invalid PDF source digest".into());
        }
        digest.clone()
    } else {
        let mut file = File::open(&first.source).map_err(|error| error.to_string())?;
        let mut hash = Sha256::new();
        std::io::copy(&mut file, &mut hash).map_err(|error| error.to_string())?;
        format!("{:x}", hash.finalize())
    };
    let file_size = metadata.len() as usize;
    let mut tile_page = None;
    let text_layer = crate::text_layer::TextLayer::new(&pdfium);
    let mut index = search::Index::default();
    let mut request = Some(first);
    while let Some(next) = request {
        let modified = next.operation.modifies_document();
        let result = match next.operation {
            EngineOperation::Page(page) => execute(
                &document,
                &text_layer,
                &mut tile_page,
                page,
                &sha256,
                file_size,
            )
            .map(EngineResult::Page),
            EngineOperation::Info if !document_info => {
                Err("Document info requires PDF worker protocol 3".into())
            }
            EngineOperation::Info => Ok(EngineResult::Info(PdfDocumentInfo {
                title: document_title(&document),
                page_count: document.pages().len() as u32,
            })),
            EngineOperation::Outline => Ok(EngineResult::Outline(read_outline(&document))),
            EngineOperation::Search(request) => index
                .search(&document, request, &sha256)
                .map(EngineResult::Search),
        };
        let success = result.is_ok();
        let mut output = std::io::stdout().lock();
        serde_json::to_writer(&mut output, &result).map_err(|error| error.to_string())?;
        output.write_all(b"\n").map_err(|error| error.to_string())?;
        output.flush().map_err(|error| error.to_string())?;
        // After an edit, the service commits the file and releases this helper.
        if !success || modified {
            break;
        }
        request = read_request(&mut input)?;
    }
    Ok(())
}

fn document_title(document: &PdfDocument<'_>) -> Option<String> {
    if let Some(tag) = document.metadata().get(PdfDocumentMetadataTagType::Title) {
        let title = tag.value().trim();
        if !title.is_empty() && !title.eq_ignore_ascii_case("untitled") {
            return Some(title.chars().take(256).collect());
        }
    }
    // Some publishers leave the metadata blank and put running headers before
    // the title. Use a distinct, contiguous large heading, never the first line.
    let page = document.pages().get(0).ok()?;
    let text = page.text().ok()?;
    let mut lines = Vec::new();
    let mut line = String::new();
    let mut sizes = Vec::new();
    let chars = text.chars();
    let heading = chars.iter().take(2048).filter_map(|character| {
        let c = character.unicode_char()?;
        let size = c
            .is_alphanumeric()
            .then(|| character.scaled_font_size().value);
        Some((c, size))
    });
    // PDFium does not guarantee a closing newline for the last line of a page.
    for (c, size) in heading.chain(std::iter::once(('\n', None))) {
        if matches!(c, '\n' | '\r') {
            if !sizes.is_empty() {
                let middle = sizes.len() / 2;
                let size = *sizes.select_nth_unstable_by(middle, f32::total_cmp).1;
                lines.push((line.trim().to_owned(), size));
                if lines.len() == 16 {
                    break;
                }
            }
            line.clear();
            sizes.clear();
        } else if !c.is_control() {
            line.push(c);
            if let Some(size) = size {
                sizes.push(size);
            }
        }
    }
    let largest = lines.iter().map(|(_, s)| *s).reduce(f32::max)?;
    if !lines.iter().any(|(_, s)| *s > 0.0 && *s < largest * 0.9) {
        return None;
    }
    let title = lines
        .iter()
        .skip_while(|(_, s)| *s < largest * 0.96)
        .take_while(|(_, s)| *s >= largest * 0.96)
        .take(4)
        .map(|(s, _)| s.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    title
        .chars()
        .any(char::is_alphabetic)
        .then(|| title.chars().take(256).collect())
}

fn read_request(input: &mut impl BufRead) -> Result<Option<EngineRequest>, String> {
    use std::io::Read;
    let mut bytes = Vec::new();
    input
        .take(64 * 1024)
        .read_until(b'\n', &mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.is_empty() {
        return Ok(None);
    }
    if bytes.last() != Some(&b'\n') {
        return Err("PDF operation exceeds input budget".into());
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|error| error.to_string())
}

pub(super) fn bind() -> Result<Pdfium, String> {
    match Pdfium::bind_to_library(library_path()?) {
        Ok(bindings) => Ok(Pdfium::new(bindings)),
        // Serialized unit tests share the process-global binding.
        Err(PdfiumError::PdfiumLibraryBindingsAlreadyInitialized) => Ok(Pdfium::default()),
        Err(error) => Err(pdf_error(error)),
    }
}

fn read_outline(document: &PdfDocument<'_>) -> Vec<PdfOutlineEntry> {
    read_outline_level(
        document,
        document.bookmarks().root(),
        &mut HashSet::new(),
        0,
    )
}

fn read_outline_level<'a>(
    document: &PdfDocument<'_>,
    mut bookmark: Option<PdfBookmark<'a>>,
    seen: &mut HashSet<PdfBookmark<'a>>,
    depth: usize,
) -> Vec<PdfOutlineEntry> {
    // Bound traversal and the worker reply even if the file contains cycles or huge titles.
    const MAX_DEPTH: usize = 32;
    const MAX_BOOKMARKS: usize = 2048;
    let mut entries = Vec::new();
    while let Some(item) = bookmark {
        if depth == MAX_DEPTH || seen.len() == MAX_BOOKMARKS || !seen.insert(item.clone()) {
            break;
        }
        let children = read_outline_level(document, item.first_child(), seen, depth + 1);
        let title: String = item
            .title()
            .unwrap_or_default()
            .chars()
            .filter(|character| !character.is_control())
            .take(256)
            .collect();
        let title = title.trim();
        if title.is_empty() {
            entries.extend(children);
        } else {
            let target = item
                .destination()
                .and_then(|destination| outline_target(document, &destination))
                .or_else(|| {
                    let action = item.action()?;
                    let destination = action.as_local_destination_action()?.destination().ok()?;
                    outline_target(document, &destination)
                });
            if target.is_some() || !children.is_empty() {
                entries.push(PdfOutlineEntry {
                    title: title.into(),
                    target,
                    children,
                });
            }
        }
        bookmark = item.next_sibling();
    }
    entries
}

fn outline_target(
    document: &PdfDocument<'_>,
    destination: &PdfDestination<'_>,
) -> Option<PdfOutlineTarget> {
    let index = destination.page_index().ok()?;
    if !(0..document.pages().len()).contains(&index) {
        return None;
    }
    let top = destination
        .view_settings()
        .ok()
        .and_then(|settings| outline_top(document, index, settings));
    Some(PdfOutlineTarget {
        page: index as u32 + 1,
        top,
    })
}

fn outline_top(
    document: &PdfDocument<'_>,
    index: PdfPageIndex,
    settings: PdfDestinationViewSettings,
) -> Option<f32> {
    use PdfDestinationViewSettings::*;
    let (x, y, other_corner) = match settings {
        SpecificCoordinatesAndZoom(x, y, _) if x.is_some() || y.is_some() => (x, y, None),
        FitPageHorizontallyToWindow(Some(y)) | FitBoundsHorizontallyToWindow(Some(y)) => {
            (None, Some(y), None)
        }
        FitPageVerticallyToWindow(Some(x)) | FitBoundsVerticallyToWindow(Some(x)) => {
            (Some(x), None, None)
        }
        FitPageToRectangle(rect) => (
            Some(rect.left()),
            Some(rect.top()),
            Some((rect.right(), rect.bottom())),
        ),
        _ => return None,
    };
    // Match the page raster's coordinate system, including CropBox and rotation.
    let page = document.pages().get(index).ok()?;
    let width_points = page.width().value;
    let height_points = page.height().value;
    let scale = 2048.0 / width_points.max(height_points);
    let width = (width_points * scale).round().max(1.0) as i32;
    let height = (height_points * scale).round().max(1.0) as i32;
    let config = PdfRenderConfig::new().set_fixed_size(width, height);
    let (left, top) = page.pixels_to_points(0, 0, &config).ok()?;
    let pixel_y = |x: PdfPoints, y: PdfPoints| {
        if !x.value.is_finite() || !y.value.is_finite() {
            return None;
        }
        page.points_to_pixels(x, y, &config).ok().map(|(_, y)| y)
    };
    let y = pixel_y(x.unwrap_or(left), y.unwrap_or(top))?;
    let y = other_corner
        .and_then(|(x, y)| pixel_y(x, y))
        .map_or(y, |other| y.min(other));
    Some((y as f32 / height as f32).clamp(0.0, 1.0))
}

/// PDFium caches decoded scan images on the page handle. Keep one handle for
/// neighboring tiles on the same pixel grid, within the host's worker budget.
pub(super) struct TilePage<'a> {
    number: u32,
    dimension: u32,
    handle: pdfium_render::prelude::PdfPage<'a>,
}

pub(super) fn execute<'a>(
    document: &PdfDocument<'a>,
    text_layer: &crate::text_layer::TextLayer<'_>,
    tile_page: &mut Option<TilePage<'a>>,
    request: PageRequest,
    sha256: &str,
    file_size: usize,
) -> Result<PdfPage, String> {
    let tiled = matches!(request.area, RasterArea::Tile(_) | RasterArea::RgbaTile(_));
    let maximum = match request.area {
        RasterArea::Tile(_) | RasterArea::RgbaTile(_) => MAX_PDF_REGION_DIMENSION,
        RasterArea::RgbaPageImage => MAX_RGBA_PAGE_EDGE,
        _ => 2048,
    };
    let edit_bounds = matches!(
        request.area,
        RasterArea::EditedAnnotation | RasterArea::ReplayEdit
    );
    if request.page == 0
        || !(256..=maximum).contains(&request.dimension)
        || request.edit.is_some() != request.modified.is_some()
        || request.area == RasterArea::PreviousAnnotation
        || (matches!(
            request.area,
            RasterArea::PageImage | RasterArea::RgbaPageImage
        ) && (request.edit.is_some() || !matches!(request.output, PdfOutput::Image)))
        || (edit_bounds && (request.edit.is_none() || !matches!(request.output, PdfOutput::Image)))
    {
        return Err("Invalid PDF operation".into());
    }
    let page_index = i32::try_from(request.page - 1).map_err(|_| "Page is outside this PDF")?;
    let annotation_restriction = if !document.signatures().is_empty() {
        Some(PdfAnnotationRestriction::Signed)
    } else if !matches!(
        document.permissions().security_handler_revision(),
        Ok(PdfSecurityHandlerRevision::Unprotected)
    ) {
        Some(PdfAnnotationRestriction::Protected)
    } else {
        None
    };
    if request.edit.is_some()
        && let Some(reason) = annotation_restriction
    {
        return Err(match reason {
            PdfAnnotationRestriction::Signed => "Signed PDFs cannot be annotated",
            PdfAnnotationRestriction::Protected => "Protected PDFs cannot be annotated",
        }
        .into());
    }
    let cached = if tiled {
        tile_page
            .take()
            .filter(|cached| cached.number == request.page && cached.dimension == request.dimension)
    } else {
        if request.edit.is_some() {
            *tile_page = None;
        }
        None
    };
    let page = match cached {
        Some(cached) => cached.handle,
        None => document.pages().get(page_index).map_err(pdf_error)?,
    };
    let width_points = page.width().value;
    let height_points = page.height().value;
    let raster_size = |dimension| {
        let scale = f64::from(dimension) / f64::from(width_points.max(height_points));
        let width = (f64::from(width_points) * scale).round().max(1.0) as u32;
        let height = (f64::from(height_points) * scale).round().max(1.0) as u32;
        (width, height)
    };
    let (mut width, mut height) = raster_size(request.dimension);
    let initial_pixels = u64::from(width) * u64::from(height);
    if request.area == RasterArea::RgbaPageImage && initial_pixels > u64::from(MAX_RGBA_PAGE_PIXELS)
    {
        // Constrain area rather than the long edge of a portrait or landscape scan.
        let ratio = f64::from(MAX_RGBA_PAGE_PIXELS) / initial_pixels as f64;
        let mut dimension = (f64::from(request.dimension) * ratio.sqrt()) as u32;
        (width, height) = raster_size(dimension);
        // Rounding either edge up can still exceed the artifact budget.
        while u64::from(width) * u64::from(height) > u64::from(MAX_RGBA_PAGE_PIXELS) {
            dimension -= 1;
            (width, height) = raster_size(dimension);
        }
    }
    if let RasterArea::Tile(region)
    | RasterArea::RgbaTile(region)
    | RasterArea::AnnotationRegion(region) = request.area
        && (!matches!(request.output, PdfOutput::Image)
            || request.edit.is_some()
            || !(1..=MAX_PDF_REGION_EDGE).contains(&region.width)
            || !(1..=MAX_PDF_REGION_EDGE).contains(&region.height)
            || region.x.saturating_add(region.width) > width
            || region.y.saturating_add(region.height) > height)
    {
        return Err("Invalid PDF raster region".into());
    }
    let raster_region = match request.area {
        RasterArea::Tile(region) | RasterArea::RgbaTile(region) => Some(region),
        RasterArea::PageImage | RasterArea::RgbaPageImage => Some(PdfRasterRegion {
            x: 0,
            y: 0,
            width,
            height,
        }),
        _ => None,
    };
    if let Some(region) = raster_region {
        // Offset the entire page in a region-sized buffer. This also aligns form
        // fields and annotations, which PDFium's matrix renderer cannot do together.
        let config = PdfRenderConfig::new()
            .set_fixed_size(width as i32, height as i32)
            .set_origin(-(region.x as i32), -(region.y as i32))
            .limit_render_image_cache_size(true)
            .render_annotations(true);
        let encoding = if matches!(
            request.area,
            RasterArea::RgbaTile(_) | RasterArea::RgbaPageImage
        ) {
            RasterEncoding::Rgba
        } else {
            RasterEncoding::Png
        };
        let (image_size, image_sha256) = write_raster(
            &page,
            config,
            region.width as i32,
            region.height as i32,
            &request.image,
            encoding,
        )?;
        if tiled {
            *tile_page = Some(TilePage {
                number: request.page,
                dimension: request.dimension,
                handle: page,
            });
        }
        return Ok(PdfPage {
            revision: 0,
            sha256: sha256.into(),
            page_count: document.pages().len() as u32,
            page: request.page,
            width: region.width,
            height: region.height,
            width_points,
            height_points,
            text: String::new(),
            text_truncated: false,
            sparse_image: false,
            characters: Vec::new(),
            annotations: Vec::new(),
            annotations_truncated: false,
            annotation_restriction,
            image_region: None,
            image_size,
            image_sha256,
            local_raster: None,
            file_size,
        });
    }
    let reopened_pdfium;
    let reopened;
    let mut page = page;
    let width = width as i32;
    let height = height as i32;
    let config = PdfRenderConfig::new()
        .set_fixed_size(width, height)
        .limit_render_image_cache_size(true)
        .render_annotations(true);
    let mut image_region = match request.area {
        RasterArea::AnnotationRegion(region) => Some(region),
        _ => None,
    };
    let mut saved = None;
    let mut expected_count = None;
    if let Some(edit) = &request.edit {
        // A deleted annotation has no bounds after the mutation. Inserts and updates
        // use the persisted appearance, including stroke caps and rotated text boxes.
        if edit_bounds && let PdfAnnotationEdit::Delete { index } = edit {
            image_region = Some(annotation_region(
                &page,
                *index as usize,
                &config,
                width,
                height,
            )?);
        }
        let rotation = match page.rotation().map_err(pdf_error)? {
            PdfPageRenderRotation::None => 0,
            PdfPageRenderRotation::Degrees90 => 90,
            PdfPageRenderRotation::Degrees180 => 180,
            PdfPageRenderRotation::Degrees270 => 270,
        };
        let extended = match edit {
            PdfAnnotationEdit::Ink { points } => {
                if !(2..=1024).contains(&points.len())
                    || points.iter().any(|point| {
                        !point.x.is_finite()
                            || !point.y.is_finite()
                            || !(0.0..=1.0).contains(&point.x)
                            || !(0.0..=1.0).contains(&point.y)
                    })
                {
                    return Err("Invalid ink stroke".into());
                }
                let points = points
                    .iter()
                    .map(|point| {
                        page.pixels_to_points(
                            (point.x * width as f32).round() as i32,
                            (point.y * height as f32).round() as i32,
                            &config,
                        )
                        .map(|(x, y)| (x.value, y.value))
                        .map_err(pdf_error)
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                Some(crate::annotations::Edit::Ink { points })
            }
            PdfAnnotationEdit::Text { bounds, contents } => {
                validate_contents(contents)?;
                let rect = annotation_rect(&page, &config, width, height, bounds)?;
                Some(crate::annotations::Edit::Text {
                    rect: [
                        rect.left().value,
                        rect.bottom().value,
                        rect.right().value,
                        rect.top().value,
                    ],
                    contents,
                    rotation,
                })
            }
            PdfAnnotationEdit::Update { index, contents }
                if page
                    .annotations()
                    .get(*index as usize)
                    .map_err(pdf_error)?
                    .annotation_type()
                    == PdfPageAnnotationType::FreeText =>
            {
                validate_contents(contents)?;
                Some(crate::annotations::Edit::UpdateText {
                    index: *index as usize,
                    contents,
                    rotation,
                })
            }
            PdfAnnotationEdit::Update { .. }
            | PdfAnnotationEdit::Delete { .. }
            | PdfAnnotationEdit::Highlight { .. }
            | PdfAnnotationEdit::Note { .. } => None,
        };
        let path = request
            .modified
            .as_ref()
            .ok_or("Missing modified PDF path")?;
        let count = page.annotations().len();
        expected_count = match edit {
            PdfAnnotationEdit::Delete { .. } => count.checked_sub(1),
            PdfAnnotationEdit::Update { .. } => Some(count),
            _ => count.checked_add(1),
        };
        if let Some(edit) = extended {
            let mut output = ArtifactWriter::new(path, MAX_FILE_BYTES)?;
            crate::annotations::apply(
                &document.save_to_bytes().map_err(pdf_error)?,
                request.page,
                edit,
                &mut output,
            )?;
            saved = Some(output.finish()?);
            reopened_pdfium = Pdfium::default();
            reopened = reopened_pdfium
                .load_pdf_from_file(path, None)
                .map_err(pdf_error)?;
            page = reopened.pages().get(page_index).map_err(pdf_error)?;
            verify_edit(document, &reopened, &page, expected_count)?;
        } else {
            apply_edit(&mut page, &config, width, height, edit)?;
        }
        if edit_bounds && image_region.is_none() {
            let index = match edit {
                PdfAnnotationEdit::Update { index, .. } => *index as usize,
                _ => page
                    .annotations()
                    .len()
                    .checked_sub(1)
                    .ok_or("Missing edited annotation")?,
            };
            image_region = Some(annotation_region(&page, index, &config, width, height)?);
        }
    }
    let include_geometry = matches!(request.output, PdfOutput::Image);
    let mut all = String::new();
    let mut characters = Vec::new();
    let mut text_truncated = false;
    if image_region.is_none() {
        let transform = include_geometry
            .then(|| TextPageTransform::new(&page, &config, width, height))
            .transpose()?;
        'extract: loop {
            let replacement = text_layer.page(page_index);
            let text = match replacement.as_ref().and_then(|p| p.text().ok()) {
                Some(text) => text,
                None => page.text().map_err(pdf_error)?,
            };
            for (index, character) in text.chars().iter().take(MAX_TEXT_CHARS).enumerate() {
                let Some(value) = character.unicode_char() else {
                    continue;
                };
                if text_layer.recover(document, &character, value) {
                    // Never combine offsets or characters from different layers.
                    all.clear();
                    characters.clear();
                    continue 'extract;
                }
                all.push(value);
                if let Some(transform) = &transform
                    && index < 20_000
                    && let Ok(bounds) = character.tight_bounds()
                {
                    characters.push(PdfCharacter {
                        text: value.to_string(),
                        bounds: transform.rect(bounds),
                        baseline: character
                            .origin()
                            .ok()
                            .map(|(x, y)| transform.point(x, y).1),
                    });
                }
            }
            text_truncated =
                text.len() > MAX_TEXT_CHARS as i32 || include_geometry && text.len() > 20_000;
            break;
        }
    }
    let annotations = page
        .annotations()
        .iter()
        .take(2_000)
        .enumerate()
        .map(|(index, annotation)| {
            Ok(PdfAnnotation {
                index: index as u32,
                kind: format!("{:?}", annotation.annotation_type()),
                contents: annotation
                    .contents()
                    .unwrap_or_default()
                    .chars()
                    .take(8192)
                    .collect(),
                author: annotation
                    .creator()
                    .unwrap_or_default()
                    .chars()
                    .take(512)
                    .collect(),
                bounds: displayed_rect(
                    &page,
                    &config,
                    width,
                    height,
                    annotation.bounds().map_err(pdf_error)?,
                )?,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let (image_size, image_sha256) = if request.area == RasterArea::ReplayEdit {
        (0, format!("{:x}", Sha256::digest([])))
    } else if let Some(region) = image_region {
        write_raster(
            &page,
            config.set_origin(-(region.x as i32), -(region.y as i32)),
            region.width as i32,
            region.height as i32,
            &request.image,
            RasterEncoding::Png,
        )?
    } else if include_geometry {
        write_raster(
            &page,
            config,
            width,
            height,
            &request.image,
            RasterEncoding::Png,
        )?
    } else {
        (0, format!("{:x}", Sha256::digest([])))
    };
    let (file_size, sha256) = if let Some(saved) = saved {
        saved
    } else if let Some(path) = &request.modified {
        // PDFium finalizes note appearances during rendering. Persist them before
        // verifying the staged file so undo and replay use the same bounds.
        let mut output = ArtifactWriter::new(path, MAX_FILE_BYTES)?;
        document.save_to_writer(&mut output).map_err(pdf_error)?;
        let saved = output.finish()?;
        let pdfium = Pdfium::default();
        let verified = pdfium.load_pdf_from_file(path, None).map_err(pdf_error)?;
        let edited = verified.pages().get(page_index).map_err(pdf_error)?;
        verify_edit(document, &verified, &edited, expected_count)?;
        saved
    } else {
        (file_size, sha256.into())
    };
    let result = PdfPage {
        revision: 0,
        sha256,
        page_count: document.pages().len() as u32,
        page: request.page,
        width: width as u32,
        height: height as u32,
        width_points,
        height_points,
        sparse_image: !text_truncated && sparse_text_over_image(&page, &all),
        text: all,
        text_truncated,
        characters,
        annotations,
        annotations_truncated: page.annotations().len() > 2_000,
        annotation_restriction,
        image_region,
        image_size,
        image_sha256,
        local_raster: None,
        file_size,
    };
    Ok(result)
}

fn verify_edit(
    original: &PdfDocument<'_>,
    saved: &PdfDocument<'_>,
    page: &pdfium_render::prelude::PdfPage<'_>,
    expected_count: Option<usize>,
) -> Result<(), String> {
    if saved.pages().len() != original.pages().len()
        || saved.attachments().len() != original.attachments().len()
        || Some(page.annotations().len()) != expected_count
    {
        return Err("PDF annotation output did not pass verification".into());
    }
    Ok(())
}

enum RasterEncoding {
    Png,
    Rgba,
}

fn write_raster(
    page: &pdfium_render::prelude::PdfPage<'_>,
    config: PdfRenderConfig,
    width: i32,
    height: i32,
    path: &Path,
    encoding: RasterEncoding,
) -> Result<(usize, String), String> {
    // BGRA has no row padding. PDFium writes RGBA with reversed byte order.
    let mut pixels = vec![0; width as usize * height as usize * 4];
    {
        let mut bitmap = PdfBitmap::from_bytes(width, height, PdfBitmapFormat::BGRA, &mut pixels)
            .map_err(pdf_error)?;
        let config = config.set_reverse_byte_order(true);
        page.render_into_bitmap_with_config(&mut bitmap, &config)
            .map_err(pdf_error)?;
    }
    if matches!(encoding, RasterEncoding::Rgba) {
        // The local host leases this bounded tile by its opaque reference.
        // Only PNGs read with pdf/read need a content digest.
        std::fs::write(path, &pixels).map_err(|error| error.to_string())?;
        return Ok((pixels.len(), String::new()));
    }
    // Opaque pixels do not need an alpha channel, and equal RGB channels can
    // use grayscale without altering the decoded colors.
    let color = compact_opaque_raster(&mut pixels);
    let mut output = ArtifactWriter::new(path, MAX_PAGE_IMAGE_BYTES)?;
    // A fixed filter avoids scoring several filters for every row of the preview.
    PngEncoder::new_with_quality(&mut output, CompressionType::Fast, FilterType::Up)
        .write_image(&pixels, width as u32, height as u32, color)
        .map_err(|error| error.to_string())?;
    output.finish()
}

fn compact_opaque_raster(pixels: &mut Vec<u8>) -> ExtendedColorType {
    let mut grayscale = true;
    for [red, green, blue, alpha] in pixels.as_chunks::<4>().0 {
        if *alpha != u8::MAX {
            return ExtendedColorType::Rgba8;
        }
        grayscale &= red == green && green == blue;
    }
    let channels = if grayscale { 1 } else { 3 };
    let pixel_count = pixels.len() / 4;
    for index in 0..pixel_count {
        let start = index * 4;
        pixels.copy_within(start..start + channels, index * channels);
    }
    pixels.truncate(pixel_count * channels);
    if grayscale {
        ExtendedColorType::L8
    } else {
        ExtendedColorType::Rgb8
    }
}

/// Writes worker artifacts within their disk budget and hashes them as they are written.
struct ArtifactWriter {
    file: BufWriter<File>,
    hash: Sha256,
    size: usize,
    limit: usize,
}

impl ArtifactWriter {
    fn new(path: &Path, limit: usize) -> Result<Self, String> {
        Ok(Self {
            file: BufWriter::new(File::create(path).map_err(|error| error.to_string())?),
            hash: Sha256::new(),
            size: 0,
            limit,
        })
    }

    fn finish(mut self) -> Result<(usize, String), String> {
        self.flush().map_err(|error| error.to_string())?;
        Ok((self.size, format!("{:x}", self.hash.finalize())))
    }
}

impl Write for ArtifactWriter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > self.limit - self.size {
            return Err(std::io::Error::other("PDF artifact exceeds its size limit"));
        }
        let written = self.file.write(bytes)?;
        self.hash.update(&bytes[..written]);
        self.size += written;
        Ok(written)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}

/// Convert the native appearance bounds at the same scale and rotation as the raster.
fn annotation_region(
    page: &pdfium_render::prelude::PdfPage<'_>,
    index: usize,
    config: &PdfRenderConfig,
    width: i32,
    height: i32,
) -> Result<PdfRasterRegion, String> {
    let rect = page
        .annotations()
        .get(index)
        .map_err(pdf_error)?
        .bounds()
        .map_err(pdf_error)?;
    let (x1, y1) = page
        .points_to_pixels(rect.left(), rect.bottom(), config)
        .map_err(pdf_error)?;
    let (x2, y2) = page
        .points_to_pixels(rect.right(), rect.top(), config)
        .map_err(pdf_error)?;
    // Include antialiasing at the edges and clamp imported marks to the visible page.
    let axis = |a: i32, b: i32, extent: i32| {
        let start = a.min(b).saturating_sub(2).clamp(0, extent - 1);
        let end = a.max(b).saturating_add(2).clamp(start + 1, extent);
        (start as u32, (end - start) as u32)
    };
    let (x, width) = axis(x1, x2, width);
    let (y, height) = axis(y1, y2, height);
    Ok(PdfRasterRegion {
        x,
        y,
        width,
        height,
    })
}

/// A page number or heading is not evidence that a scanned body is searchable.
/// Estimate the union of visible image bounds on a fixed grid without reading
/// pixels. Inspect only sparse pages and bound the work on object-heavy pages.
fn sparse_text_over_image(page: &pdfium_render::prelude::PdfPage<'_>, text: &str) -> bool {
    let count = text
        .chars()
        .filter(|c| !c.is_whitespace())
        .take(121)
        .count();
    if !(1..=120).contains(&count) {
        return false;
    }
    let mut images = Vec::new();
    let mut invisible = Vec::new();
    for object in page.objects().iter().take(256) {
        if let Some(image) = object.as_image_object()
            && let Ok(bounds) = image.bounds()
        {
            images.push(bounds.to_rect());
        } else if let Some(text) = object.as_text_object()
            && text.render_mode() == PdfPageTextRenderMode::Invisible
            && let Ok(bounds) = text.bounds()
        {
            invisible.push(bounds.to_rect());
        }
    }
    if images.is_empty() {
        return false;
    }
    let config = PdfRenderConfig::new().set_fixed_size(1600, 1600);
    let Ok(transform) = TextPageTransform::new(page, &config, 1600, 1600) else {
        return false;
    };
    const GRID: usize = 16;
    let mut rows = [0u32; GRID];
    let edge = |v: f32| (v.clamp(0.0, 1.0) * GRID as f32).round() as usize;
    for image in images {
        let rect = transform.rect(image);
        let left = edge(rect.x);
        let right = edge(rect.x + rect.width);
        if right <= left {
            continue;
        }
        let columns = (1u32 << right) - (1u32 << left);
        for row in rows
            .iter_mut()
            .take(edge(rect.y + rect.height))
            .skip(edge(rect.y))
        {
            *row |= columns;
        }
    }
    let covered = rows.iter().map(|row| row.count_ones()).sum::<u32>();
    if (covered as usize) * 100 < 60 * GRID * GRID {
        return false;
    }
    // A short, already searchable scan also has sparse text. Only suppress the
    // hint for an invisible text layer over the image, not a header outside it.
    !invisible.into_iter().any(|bounds| {
        let rect = transform.rect(bounds);
        let x = rect.x + rect.width * 0.5;
        let y = rect.y + rect.height * 0.5;
        rect.width > 0.0
            && rect.height > 0.0
            && (0.0..1.0).contains(&x)
            && (0.0..1.0).contains(&y)
            && rows[(y * GRID as f32) as usize] & (1 << (x * GRID as f32) as usize) != 0
    })
}

struct TextPageTransform {
    origin: (f32, f32),
    x_axis: (f32, f32),
    y_axis: (f32, f32),
}

impl TextPageTransform {
    fn new(
        page: &pdfium_render::prelude::PdfPage<'_>,
        config: &PdfRenderConfig,
        width: i32,
        height: i32,
    ) -> Result<Self, String> {
        // Invert the raster's coordinate transform without rounding each glyph to a pixel.
        // PDFium accounts for the page rotation and crop box in these three points.
        let origin = page.pixels_to_points(0, 0, config).map_err(pdf_error)?;
        let horizontal = page.pixels_to_points(width, 0, config).map_err(pdf_error)?;
        let vertical = page
            .pixels_to_points(0, height, config)
            .map_err(pdf_error)?;
        let axis = |target: (PdfPoints, PdfPoints)| {
            let x = target.0.value - origin.0.value;
            let y = target.1.value - origin.1.value;
            let length_squared = x * x + y * y;
            (x / length_squared, y / length_squared)
        };
        Ok(Self {
            origin: (origin.0.value, origin.1.value),
            x_axis: axis(horizontal),
            y_axis: axis(vertical),
        })
    }

    fn point(&self, x: PdfPoints, y: PdfPoints) -> (f32, f32) {
        let x = x.value - self.origin.0;
        let y = y.value - self.origin.1;
        (
            x * self.x_axis.0 + y * self.x_axis.1,
            x * self.y_axis.0 + y * self.y_axis.1,
        )
    }

    fn rect(&self, rect: pdfium_render::prelude::PdfRect) -> PdfRect {
        // Opposite corners enclose the rectangle after a quarter-turn rotation.
        let (left, bottom) = self.point(rect.left(), rect.bottom());
        let (right, top) = self.point(rect.right(), rect.top());
        PdfRect {
            x: left.min(right),
            y: bottom.min(top),
            width: (right - left).abs(),
            height: (top - bottom).abs(),
        }
    }
}

fn displayed_rect(
    page: &pdfium_render::prelude::PdfPage<'_>,
    config: &PdfRenderConfig,
    width: i32,
    height: i32,
    rect: pdfium_render::prelude::PdfRect,
) -> Result<PdfRect, String> {
    // The page-to-bitmap transform only scales and rotates by right angles.
    // Opposite corners still enclose the rectangle after rotation.
    let (left, bottom) = page
        .points_to_pixels(rect.left(), rect.bottom(), config)
        .map_err(pdf_error)?;
    let (right, top) = page
        .points_to_pixels(rect.right(), rect.top(), config)
        .map_err(pdf_error)?;
    let width = width as f32;
    let height = height as f32;
    let x = left.min(right) as f32 / width;
    let y = bottom.min(top) as f32 / height;
    Ok(PdfRect {
        x,
        y,
        width: left.max(right) as f32 / width - x,
        height: bottom.max(top) as f32 / height - y,
    })
}

fn apply_edit(
    page: &mut pdfium_render::prelude::PdfPage<'_>,
    config: &PdfRenderConfig,
    width: i32,
    height: i32,
    edit: &PdfAnnotationEdit,
) -> Result<(), String> {
    match edit {
        PdfAnnotationEdit::Highlight { bounds, contents }
        | PdfAnnotationEdit::Note { bounds, contents } => {
            validate_contents(contents)?;
            let rect = annotation_rect(page, config, width, height, bounds)?;
            match edit {
                PdfAnnotationEdit::Highlight { .. } => {
                    let mut annotation = page
                        .annotations_mut()
                        .create_highlight_annotation()
                        .map_err(pdf_error)?;
                    annotation.set_bounds(rect).map_err(pdf_error)?;
                    // PDFium reads text markup quads as two rows, from top left to bottom right.
                    let quad = PdfQuadPoints::new(
                        rect.left(),
                        rect.top(),
                        rect.right(),
                        rect.top(),
                        rect.left(),
                        rect.bottom(),
                        rect.right(),
                        rect.bottom(),
                    );
                    annotation
                        .attachment_points_mut()
                        .create_attachment_point_at_end(quad)
                        .map_err(pdf_error)?;
                    annotation
                        .set_stroke_color(PdfColor::new(255, 210, 40, 128))
                        .map_err(pdf_error)?;
                    annotation.set_contents(contents).map_err(pdf_error)?;
                    annotation.set_creator("aspdf").map_err(pdf_error)?;
                }
                PdfAnnotationEdit::Note { .. } => {
                    let mut annotation = page
                        .annotations_mut()
                        .create_text_annotation(contents)
                        .map_err(pdf_error)?;
                    annotation.set_bounds(rect).map_err(pdf_error)?;
                    annotation.set_creator("aspdf").map_err(pdf_error)?;
                }
                PdfAnnotationEdit::Text { .. }
                | PdfAnnotationEdit::Ink { .. }
                | PdfAnnotationEdit::Update { .. }
                | PdfAnnotationEdit::Delete { .. } => {
                    unreachable!()
                }
            }
        }
        PdfAnnotationEdit::Ink { .. } | PdfAnnotationEdit::Text { .. } => {
            unreachable!("Dictionary edits are applied before rendering")
        }
        PdfAnnotationEdit::Update { index, contents } => {
            validate_contents(contents)?;
            page.annotations()
                .get(*index as usize)
                .map_err(pdf_error)?
                .set_contents(contents)
                .map_err(pdf_error)?;
        }
        PdfAnnotationEdit::Delete { index } => {
            let annotations = page.annotations_mut();
            let annotation = annotations.get(*index as usize).map_err(pdf_error)?;
            annotations
                .delete_annotation(annotation)
                .map_err(pdf_error)?;
        }
    }
    Ok(())
}

fn validate_contents(contents: &str) -> Result<(), String> {
    if contents.len() > 8192 || contents.contains('\0') {
        return Err("Invalid annotation contents".into());
    }
    Ok(())
}

fn pdf_error(error: PdfiumError) -> String {
    error.to_string()
}

fn annotation_rect(
    page: &pdfium_render::prelude::PdfPage<'_>,
    config: &PdfRenderConfig,
    width: i32,
    height: i32,
    bounds: &PdfRect,
) -> Result<pdfium_render::prelude::PdfRect, String> {
    if ![bounds.x, bounds.y, bounds.width, bounds.height]
        .into_iter()
        .all(f32::is_finite)
        || bounds.x < 0.0
        || bounds.y < 0.0
        || bounds.width <= 0.0
        || bounds.height <= 0.0
        || bounds.x + bounds.width > 1.001
        || bounds.y + bounds.height > 1.001
    {
        return Err("Annotation bounds must be inside the page".into());
    }
    let mut xs = Vec::new();
    let mut ys = Vec::new();
    for (x, y) in [
        (bounds.x, bounds.y),
        (bounds.x + bounds.width, bounds.y),
        (bounds.x, bounds.y + bounds.height),
        (bounds.x + bounds.width, bounds.y + bounds.height),
    ] {
        let (x, y) = page
            .pixels_to_points(
                (x * width as f32).round() as i32,
                (y * height as f32).round() as i32,
                config,
            )
            .map_err(pdf_error)?;
        xs.push(x.value);
        ys.push(y.value);
    }
    let rect = pdfium_render::prelude::PdfRect::new_from_values(
        ys.iter().copied().fold(f32::INFINITY, f32::min),
        xs.iter().copied().fold(f32::INFINITY, f32::min),
        ys.into_iter().fold(f32::NEG_INFINITY, f32::max),
        xs.into_iter().fold(f32::NEG_INFINITY, f32::max),
    );
    Ok(rect)
}

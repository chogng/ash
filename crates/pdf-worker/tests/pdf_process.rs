//! Real helper-process acceptance and a native service fixture for the browser integration.
use ash_pdf::PdfRenderTarget;
use ash_pdf::PdfService;
use serde_json::Value;
use serde_json::json;
use std::io::BufRead;
use std::io::Write;

#[path = "support/reader.rs"]
mod reader;
mod support;

fn main() {
    match std::env::args().nth(1).as_deref() {
        Some("--fixture") => serve(),
        _ => {
            let service = PdfService::new(env!("CARGO_BIN_EXE_ash-pdf-worker").into());
            service.open(1, "malformed", 4).unwrap();
            service.append(1, "malformed", 0, b"nope").unwrap();
            assert!(service.page(1, "malformed", 0, 1, 800, None).is_err());
            service.close_owner(1);
            assert!(service.page(1, "malformed", 0, 1, 800, None).is_err());
            file_tool_protocol();
            title_and_scan_acceptance(&service);
            real_document_acceptance(&service);
            println!("aspdf helper rejects malformed input and releases connection resources");
        }
    }
}

fn file_tool_protocol() {
    use std::process::{Command, Stdio};

    let directory = tempfile::tempdir().unwrap();
    let source = directory.path().join("file-tool.pdf");
    std::fs::write(&source, support::fixture(0)).unwrap();
    let binary = env!("CARGO_BIN_EXE_ash-pdf-worker");
    let mut child = Command::new(binary)
        .arg("--pdf-worker-protocol=2")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    {
        let mut input = child.stdin.take().unwrap();
        for operation in [
            json!({"Page": {"image": directory.path().join("page.png"), "page": 1,
                "dimension": 256, "area": "Page", "output": "Text"}}),
            json!({"Search": {"query": "review", "matchCase": false, "wholeWord": false,
                "isRegex": false, "cursor": {"page": 1, "offset": 0}}}),
            json!("Info"),
        ] {
            writeln!(input, "{}", json!({"source":source,"operation":operation})).unwrap();
        }
    }
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let responses: Vec<Value> = output
        .stdout
        .as_slice()
        .lines()
        .map(|line| serde_json::from_str(&line.unwrap()).unwrap())
        .collect();
    assert_eq!(responses.len(), 3);
    assert_eq!(responses[0]["Ok"]["Page"]["pageCount"], 1);
    assert_eq!(responses[1]["Ok"]["Search"]["matches"][0]["page"], 1);
    assert!(responses[2]["Err"].is_string());
    for args in [
        vec!["--pdf-worker-protocol=99"],
        vec!["--pdf-worker-protocol=2", "extra"],
    ] {
        let invalid = Command::new(binary).args(args).output().unwrap();
        assert!(!invalid.status.success());
        assert!(
            String::from_utf8_lossy(&invalid.stderr).contains("Unsupported PDF worker protocol")
        );
    }
}

fn serve() {
    let service = PdfService::new(env!("CARGO_BIN_EXE_ash-pdf-worker").into());
    for line in std::io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let result = reader::dispatch(&service, &request);
        let reply = match result {
            Ok(result) => json!({ "id": request["id"], "result": result }),
            Err(error) => json!({ "id": request["id"], "error": error }),
        };
        println!("{reply}");
        std::io::stdout().flush().unwrap();
    }
}

fn title_and_scan_acceptance(service: &PdfService) {
    use ash_pdf::PdfOutput;
    use lopdf::Object;
    use lopdf::dictionary;

    let mut document = lopdf::Document::load_mem(&support::fixture(0)).unwrap();
    let page_id = *document.get_pages().get(&1).unwrap();
    let content = b"BT /F1 8 Tf 20 380 Td (Proceedings of the meeting) Tj
        /F1 18 Tf 0 -46 Td (A two-line) Tj 0 -24 Td (paper title) Tj
        /F1 10 Tf 0 -200 Td (Page one) Tj ET";
    document
        .change_page_content(page_id, content.to_vec())
        .unwrap();
    let check = |document: &mut lopdf::Document, expected: &str| {
        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        service
            .open_from_reader(3, "paper", bytes.len(), bytes.as_slice())
            .unwrap();
        let info = service.document_info(3, "paper", &|| false).unwrap();
        assert_eq!(info.title.as_deref(), Some(expected));
        service.close(3, "paper");
    };
    check(&mut document, "A two-line paper title");
    let info =
        document.add_object(dictionary! {"Title" => Object::string_literal("Publisher title")});
    document.trailer.set("Info", info);
    check(&mut document, "Publisher title");

    let scan = b"q 160 0 0 160 10 10 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /AHx ID FF000000FF000000FF00FFFF> EI Q";
    document
        .change_page_content(page_id, scan.to_vec())
        .unwrap();
    let mut bytes = Vec::new();
    document.save_to(&mut bytes).unwrap();
    service
        .open_from_reader(3, "scan", bytes.len(), bytes.as_slice())
        .unwrap();
    let (page, png) = service
        .read_page(3, "scan", 0, 1, PdfOutput::Image, &|| false)
        .unwrap();
    assert!(page.text.is_empty());
    let image = image::load_from_memory(&png).unwrap().into_rgb8();
    assert!(image.pixels().any(|p| p[0] > 200 && p[1] < 40 && p[2] < 40));
    service.close_owner(3);
}

fn real_document_acceptance(service: &PdfService) {
    use ash_pdf::PdfAnnotationEdit;
    use ash_pdf::PdfOutput;
    use sha2::Digest;
    let source = support::fixture(90);
    let original_digest = format!("{:x}", sha2::Sha256::digest(&source));
    let mut original = None;
    // Three open documents exceed the two-helper pool; revisit each after eviction.
    for id in ["first", "second", "third"] {
        service.open(2, id, source.len()).unwrap();
        service.append(2, id, 0, &source).unwrap();
        original = Some(service.page(2, id, 0, 1, 800, None).unwrap());
    }
    let info = service.document_info(2, "first", &|| false).unwrap();
    assert_eq!(info.page_count, 1);
    assert!(info.title.is_none());
    let (text, bytes) = service
        .read_page(2, "first", 0, 1, PdfOutput::Text, &|| false)
        .unwrap();
    assert!(text.text.contains("aspdf native review") && bytes.is_empty());
    let (image, bytes) = service
        .read_page(2, "first", 0, 1, PdfOutput::Image, &|| false)
        .unwrap();
    assert_eq!(text.sha256, image.sha256);
    assert!(bytes.starts_with(b"\x89PNG") && bytes.len() == image.image_size);
    let (_, cached) = service
        .read_page(2, "first", 0, 1, PdfOutput::Image, &|| false)
        .unwrap();
    assert_eq!(bytes, cached);
    let checks = std::cell::Cell::new(0);
    let cancelled = service.render_page(2, "third", 0, 1, (1024, PdfRenderTarget::Page), &|| {
        checks.set(checks.get() + 1);
        checks.get() >= 4
    });
    assert!(matches!(cancelled, Err(ash_pdf::PdfError::Cancelled)));
    assert_eq!(
        service
            .render_page(2, "third", 0, 1, (1024, PdfRenderTarget::Page), &|| false)
            .unwrap()
            .page,
        1
    );
    for id in ["first", "second", "third", "first"] {
        let page = service.page(2, id, 0, 1, 512, None).unwrap();
        assert_eq!(page.sha256, original_digest);
        assert!(page.text.contains("aspdf native review"));
        let (image, eof) = service
            .read(
                2,
                id,
                0,
                true,
                Some(&page.image_sha256),
                0,
                ash_pdf::MAX_CHUNK_BYTES,
            )
            .unwrap();
        assert!(eof && image.starts_with(b"\x89PNG"));
        assert_eq!(
            service.page(2, id, 0, 1, 512, None).unwrap().image_sha256,
            page.image_sha256
        );
    }
    let full = service.page(2, "first", 0, 1, 512, None).unwrap();
    let query = ash_pdf::PdfSearchRequest {
        query: "ASPDF native".to_owned(),
        whole_word: true,
        match_case: false,
        is_regex: false,
        cursor: ash_pdf::PdfSearchCursor { page: 1, offset: 0 },
    };
    let batch = service
        .search(2, "first", 0, query.clone(), &|| false)
        .unwrap();
    assert_eq!(batch.sha256, original_digest);
    assert_eq!(batch.matches.len(), 1);
    let hit = &batch.matches[0];
    assert_eq!((hit.page, hit.start, hit.end), (1, 0, 12));
    assert_eq!(hit.bounds.len(), 1);
    assert!(hit.excerpt.contains("aspdf native review"));
    for c in &full.characters[..12] {
        if c.text.trim().is_empty() {
            continue;
        }
        let r = &hit.bounds[0];
        let x = c.bounds.x + c.bounds.width / 2.0;
        let y = c.bounds.y + c.bounds.height / 2.0;
        assert!(r.x <= x && x <= r.x + r.width && r.y <= y && y <= r.y + r.height);
    }
    assert!(matches!(
        service.search(1, "first", 0, query.clone(), &|| false),
        Err(ash_pdf::PdfError::NotFound)
    ));
    assert!(matches!(
        service.search(2, "first", 1, query.clone(), &|| false),
        Err(ash_pdf::PdfError::Conflict)
    ));
    assert!(matches!(
        service.search(2, "first", 0, query.clone(), &|| true),
        Err(ash_pdf::PdfError::Cancelled)
    ));
    let mut invalid = query.clone();
    invalid.is_regex = true;
    invalid.query = "(".to_owned();
    assert!(
        service
            .search(2, "first", 0, invalid, &|| false)
            .unwrap()
            .invalid_pattern
    );
    let glyph = &full.characters[0].bounds;
    let glyph_x = (glyph.x * full.width as f32) as u32;
    let glyph_y = (glyph.y * full.height as f32) as u32;
    let region = ash_pdf::PdfRasterRegion {
        x: glyph_x.saturating_sub(24).min(full.width - 128),
        y: glyph_y.saturating_sub(24).min(full.height - 128),
        width: 128,
        height: 128,
    };
    let cropped = service
        .render_page(
            2,
            "first",
            0,
            1,
            (512, PdfRenderTarget::Tile(region)),
            &|| false,
        )
        .unwrap();
    assert!(cropped.characters.is_empty() && cropped.annotations.is_empty());
    let pixels = |page: &ash_pdf::PdfPage| {
        let (image, eof) = service
            .read(
                2,
                "first",
                page.revision,
                true,
                Some(&page.image_sha256),
                0,
                ash_pdf::MAX_CHUNK_BYTES,
            )
            .unwrap();
        assert!(eof);
        image::load_from_memory(&image).unwrap().to_rgba8()
    };
    let full = pixels(&full);
    let cropped = pixels(&cropped);
    let expected =
        image::imageops::crop_imm(&full, region.x, region.y, region.width, region.height)
            .to_image();
    assert!(
        expected
            .pixels()
            .any(|pixel| pixel.0[..3] != [255, 255, 255])
    );
    assert_eq!(cropped.dimensions(), expected.dimensions());
    assert!(
        cropped == expected,
        "region differs from the corresponding full-page pixels"
    );
    let local = service
        .render_page(
            2,
            "first",
            0,
            1,
            (512, PdfRenderTarget::RgbaTile(region)),
            &|| false,
        )
        .unwrap();
    let (directory, sequence) = local
        .local_raster
        .as_deref()
        .unwrap()
        .split_once('.')
        .unwrap();
    let local_path = std::env::temp_dir()
        .join(format!("ash-pdf-{directory}"))
        .join(format!("page-{sequence}.rgba"));
    assert_eq!(std::fs::read(&local_path).unwrap(), expected.into_raw());
    assert!(matches!(
        service.read(2, "first", 0, true, Some(&local.image_sha256), 0, 4),
        Err(ash_pdf::PdfError::Conflict)
    ));
    assert_eq!(
        local.local_raster,
        service
            .render_page(
                2,
                "first",
                0,
                1,
                (512, PdfRenderTarget::RgbaTile(region)),
                &|| false
            )
            .unwrap()
            .local_raster,
    );
    // Read a new region on the same raster grid while a PNG preview is
    // being prepared. Each worker must keep its own artifact available.
    let strip = ash_pdf::PdfRasterRegion {
        y: region.y + 32,
        height: 16,
        ..region
    };
    let page = service.page(2, "first", 0, 1, 512, None).unwrap();
    let (strip_page, preview) = std::thread::scope(|scope| {
        let strip_render = scope.spawn(|| {
            service
                .render_page(
                    2,
                    "first",
                    0,
                    1,
                    (512, PdfRenderTarget::RgbaTile(strip)),
                    &|| false,
                )
                .unwrap()
        });
        let preview = service
            .render_page(2, "first", 0, 1, (512, PdfRenderTarget::PageImage), &|| {
                false
            })
            .unwrap();
        (strip_render.join().unwrap(), preview)
    });
    let (strip_directory, strip_sequence) = strip_page
        .local_raster
        .as_deref()
        .unwrap()
        .split_once('.')
        .unwrap();
    assert_eq!(strip_directory, directory);
    assert_eq!(
        std::fs::read(local_path.with_file_name(format!("page-{strip_sequence}.rgba"))).unwrap(),
        image::imageops::crop_imm(&full, strip.x, strip.y, strip.width, strip.height)
            .to_image()
            .into_raw(),
    );
    assert!(
        preview.text.is_empty() && preview.characters.is_empty() && preview.annotations.is_empty()
    );
    assert_eq!(
        (preview.width_points, preview.height_points),
        (page.width_points, page.height_points)
    );
    assert_eq!(pixels(&preview), full);
    assert!(local_path.exists(), "PNG work must keep a ready local crop");
    for dimension in [516, 520] {
        service
            .render_page(
                2,
                "first",
                0,
                1,
                (dimension, PdfRenderTarget::RgbaTile(region)),
                &|| false,
            )
            .unwrap();
    }
    assert!(
        !local_path.exists(),
        "an evicted raster must release its artifact"
    );
    let whole = service
        .render_page(
            2,
            "first",
            0,
            1,
            (512, PdfRenderTarget::RgbaPageImage),
            &|| false,
        )
        .unwrap();
    let (whole_directory, whole_sequence) = whole
        .local_raster
        .as_deref()
        .unwrap()
        .split_once('.')
        .unwrap();
    assert_eq!(whole_directory, directory);
    assert!(whole.characters.is_empty() && whole.annotations.is_empty());
    assert_eq!((whole.width, whole.height), full.dimensions());
    assert_eq!(
        std::fs::read(local_path.with_file_name(format!("page-{whole_sequence}.rgba"))).unwrap(),
        full.as_raw().as_slice(),
    );
    let bounded = service
        .render_page(
            2,
            "first",
            0,
            1,
            (4096, PdfRenderTarget::RgbaPageImage),
            &|| false,
        )
        .unwrap();
    assert!(bounded.width.max(bounded.height) > 2048);
    assert!(bounded.image_size <= (ash_pdf::worker_protocol::MAX_RGBA_PAGE_PIXELS * 4) as usize);
    assert_eq!(
        bounded.image_size,
        (bounded.width * bounded.height * 4) as usize
    );
    // A pixel-only hit at the same dimension must never replace a selectable page.
    let page = service.page(2, "first", 0, 1, 512, None).unwrap();
    let glyph = &page.characters[0].bounds;
    let dimension = 65_536;
    let scale = dimension as f32 / page.width_points.max(page.height_points);
    let x = ((glyph.x + glyph.width / 2.0) * page.width_points * scale) as u32;
    let y = ((glyph.y + glyph.height / 2.0) * page.height_points * scale) as u32;
    let region = ash_pdf::PdfRasterRegion {
        x: x - 1024,
        y: y - 1024,
        width: 2048,
        height: 2048,
    };
    assert!(region.x > 32_767 || region.y > 32_767);
    let detail = service
        .render_page(
            2,
            "first",
            0,
            1,
            (dimension, PdfRenderTarget::Tile(region)),
            &|| false,
        )
        .unwrap();
    let detail = pixels(&detail);
    assert_eq!(detail.dimensions(), (2048, 2048));
    assert!(detail.pixels().any(|pixel| pixel.0[..3] != [255, 255, 255]));
    let original = original.unwrap();
    let edited = service
        .page(
            2,
            "first",
            0,
            1,
            800,
            Some(PdfAnnotationEdit::Note {
                bounds: ash_pdf::PdfRect {
                    x: 0.1,
                    y: 0.2,
                    width: 0.1,
                    height: 0.1,
                },
                contents: "retained after eviction".into(),
            }),
        )
        .unwrap();
    assert_eq!(edited.revision, 1);
    assert_ne!(edited.sha256, original.sha256);
    assert!(
        service
            .page(
                2,
                "first",
                1,
                1,
                800,
                Some(PdfAnnotationEdit::Delete { index: 100 })
            )
            .is_err()
    );
    let reopened = service.page(2, "first", 1, 1, 512, None).unwrap();
    let (bytes, eof) = service
        .read(2, "first", 1, false, None, 0, ash_pdf::MAX_CHUNK_BYTES)
        .unwrap();
    assert!(eof);
    assert_eq!(
        reopened.sha256,
        format!("{:x}", sha2::Sha256::digest(&bytes))
    );
    assert_eq!(reopened.annotations[0].contents, "retained after eviction");
    let erased = service
        .edit_annotation(
            2,
            "first",
            1,
            1,
            512,
            PdfAnnotationEdit::Delete { index: 0 },
        )
        .unwrap();
    assert_eq!(erased.revision, 2);
    assert!(matches!(
        service.search(2, "first", 0, query.clone(), &|| false),
        Err(ash_pdf::PdfError::Conflict)
    ));
    assert_eq!(
        service
            .search(2, "first", 2, query, &|| false)
            .unwrap()
            .sha256,
        erased.sha256
    );
    assert!(erased.annotations.is_empty());
    let clip = erased.image_region.unwrap();
    assert_eq!(
        pixels(&erased),
        image::imageops::crop_imm(&full, clip.x, clip.y, clip.width, clip.height).to_image(),
        "clipped edits restore the original PDF pixels"
    );
    let undo = ash_pdf::PdfHistoryRaster::Undo;
    // An unrelated read or an invalid undo must not consume the predecessor.
    service.page(2, "first", 2, 1, 256, None).unwrap();
    assert!(
        service
            .history_page(2, "first", 2, (1, 256), undo, None)
            .is_err()
    );
    let restored = service
        .history_page(2, "first", 2, (1, 512), undo, None)
        .unwrap();
    assert_eq!(restored.revision, 3);
    assert_eq!(restored.sha256, reopened.sha256);
    assert_eq!(restored.image_region, Some(clip));
    assert_eq!(restored.annotations, reopened.annotations);
    assert!(restored.characters.is_empty());
    assert_eq!(
        service
            .read(2, "first", 3, false, None, 0, ash_pdf::MAX_CHUNK_BYTES)
            .unwrap()
            .0,
        bytes
    );
    assert!(
        service
            .history_page(2, "first", 3, (1, 512), undo, None)
            .is_err()
    );
    let replayed = service
        .history_page(
            2,
            "first",
            3,
            (1, 512),
            ash_pdf::PdfHistoryRaster::Replay,
            Some(PdfAnnotationEdit::Delete { index: 0 }),
        )
        .unwrap();
    assert_eq!(replayed.image_size, 0);
    assert_eq!(replayed.image_region, Some(clip));
    assert!(replayed.characters.is_empty());
    let final_clip = service
        .history_page(
            2,
            "first",
            4,
            (1, 512),
            ash_pdf::PdfHistoryRaster::Region { region: clip },
            None,
        )
        .unwrap();
    assert_eq!(
        pixels(&final_clip),
        image::imageops::crop_imm(&full, clip.x, clip.y, clip.width, clip.height).to_image()
    );
    service.close_owner(2);
    let (text, image, modified) = service
        .process(&source, 1, PdfOutput::Text, None, || false)
        .unwrap();
    assert!(text.text.contains("aspdf native review") && image.is_empty() && modified.is_none());
    assert!(text.characters.is_empty());
    assert_eq!(text.image_size, 0);
    assert!(matches!(
        service.process(&source, 1, PdfOutput::Image, None, || true),
        Err(ash_pdf::PdfError::Cancelled)
    ));
}

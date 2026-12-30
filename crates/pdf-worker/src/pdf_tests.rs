use super::engine;
use ash_pdf::PdfAnnotationEdit;
use ash_pdf::PdfAnnotationRestriction;
use ash_pdf::PdfOutput;
use ash_pdf::PdfPage;
use ash_pdf::PdfPoint;
use ash_pdf::PdfRect;
use ash_pdf::worker_protocol::PageRequest;
use ash_pdf::worker_protocol::RasterArea;

#[path = "../tests/support/mod.rs"]
mod support;
use support::fixture;

struct TestResult {
    page: PdfPage,
    image: Vec<u8>,
    modified: Option<Vec<u8>>,
}

fn execute(bytes: &[u8], edit: Option<PdfAnnotationEdit>) -> TestResult {
    execute_in_area(bytes, edit, RasterArea::Page)
}

fn execute_in_area(bytes: &[u8], edit: Option<PdfAnnotationEdit>, area: RasterArea) -> TestResult {
    try_execute(bytes, edit, area).unwrap()
}

fn try_execute(
    bytes: &[u8],
    edit: Option<PdfAnnotationEdit>,
    area: RasterArea,
) -> Result<TestResult, String> {
    static NATIVE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = NATIVE.lock().unwrap();
    let directory = tempfile::tempdir().unwrap();
    let image = directory.path().join("page.png");
    let modified = edit.as_ref().map(|_| directory.path().join("modified.pdf"));
    let pdfium = engine::bind().unwrap();
    let document = pdfium.load_pdf_from_byte_slice(bytes, None).unwrap();
    let result = engine::execute(
        &document,
        &super::text_layer::TextLayer::new(&pdfium),
        &mut None,
        PageRequest {
            image: image.clone(),
            modified: modified.clone(),
            page: 1,
            dimension: 800,
            area,
            output: PdfOutput::Image,
            edit,
        },
        "test-source",
        bytes.len(),
    )?;
    Ok(TestResult {
        page: result,
        image: std::fs::read(image).unwrap(),
        modified: modified.map(|path| std::fs::read(path).unwrap()),
    })
}

#[test]
fn signed_documents_are_readable_but_never_rewritten() {
    use lopdf::dictionary;
    let mut pdf = lopdf::Document::load_mem(&fixture(0)).unwrap();
    let signature = pdf.add_object(dictionary! {
        "Type" => "Sig",
        "Contents" => lopdf::Object::string_literal("fixture"),
        "ByteRange" => vec![0.into(), 10.into(), 20.into(), 30.into()],
    });
    let field = pdf.add_object(dictionary! { "FT" => "Sig", "V" => signature });
    let form = pdf.add_object(dictionary! { "Fields" => vec![field.into()], "SigFlags" => 3 });
    pdf.catalog_mut().unwrap().set("AcroForm", form);
    let mut bytes = Vec::new();
    pdf.save_to(&mut bytes).unwrap();
    let page = execute(&bytes, None).page;
    assert_eq!(
        page.annotation_restriction,
        Some(PdfAnnotationRestriction::Signed)
    );
    assert!(page.text.contains("aspdf"));
    let edit = PdfAnnotationEdit::Note {
        bounds: PdfRect {
            x: 0.2,
            y: 0.2,
            width: 0.1,
            height: 0.1,
        },
        contents: "Review".into(),
    };
    assert!(matches!(try_execute(&bytes, Some(edit), RasterArea::Page),
        Err(error) if error.contains("Signed")));
}

#[test]
fn reads_text_and_renders_real_pdf_pixels() {
    let result = execute(&fixture(0), None);
    assert!(result.page.text.contains("aspdf native review"));
    assert!(!result.page.characters.is_empty());
    assert_eq!(result.page.page_count, 1);
    let png = result.image;
    let image = image::load_from_memory(&png).unwrap().to_rgb8();
    assert!(
        image
            .pixels()
            .any(|pixel| pixel.0.iter().any(|channel| *channel < 100))
    );
}

#[test]
fn standard_annotations_round_trip_and_use_rotated_page_coordinates() {
    for rotation in [0, 90, 180, 270] {
        let bounds = PdfRect {
            x: 0.15,
            y: 0.25,
            width: 0.25,
            height: 0.1,
        };
        let highlight = execute(
            &fixture(rotation),
            Some(PdfAnnotationEdit::Highlight {
                bounds: bounds.clone(),
                contents: "Check the evidence".into(),
            }),
        );
        let bytes = highlight.modified.unwrap();
        let reopened = execute(&bytes, None);
        for (stage, png) in [("edited", &highlight.image), ("reopened", &reopened.image)] {
            let raster = image::load_from_memory(png).unwrap().to_rgb8();
            for (dx, dy) in [(0.2, 0.2), (0.8, 0.2), (0.2, 0.8), (0.8, 0.8)] {
                let x = ((bounds.x + dx * bounds.width) * raster.width() as f32) as u32;
                let y = ((bounds.y + dy * bounds.height) * raster.height() as f32) as u32;
                let [r, g, b] = raster.get_pixel(x, y).0;
                assert!(
                    r > 200 && g > 150 && b.saturating_add(40) < g,
                    "{stage} highlight at rotation {rotation}, ({dx}, {dy}): {r}, {g}, {b}"
                );
            }
        }
        let annotation = &reopened.page.annotations[0];
        assert_eq!(annotation.kind, "Highlight");
        assert_eq!(annotation.contents, "Check the evidence");
        assert!(
            (annotation.bounds.x - bounds.x).abs() < 0.02,
            "rotation={rotation}"
        );
        assert!(
            (annotation.bounds.y - bounds.y).abs() < 0.02,
            "rotation={rotation}"
        );
        let updated = execute(
            &bytes,
            Some(PdfAnnotationEdit::Update {
                index: 0,
                contents: "Reviewed".into(),
            }),
        );
        let bytes = updated.modified.unwrap();
        assert_eq!(
            execute(&bytes, None).page.annotations[0].contents,
            "Reviewed"
        );
        let deleted = execute(&bytes, Some(PdfAnnotationEdit::Delete { index: 0 }));
        assert!(
            execute(&deleted.modified.unwrap(), None)
                .page
                .annotations
                .is_empty()
        );
        let note = execute(
            &bytes,
            Some(PdfAnnotationEdit::Note {
                bounds,
                contents: "Reviewer note".into(),
            }),
        );
        assert!(
            execute(&note.modified.unwrap(), None)
                .page
                .annotations
                .iter()
                .any(|annotation| annotation.contents == "Reviewer note")
        );
    }
}

#[test]
fn ink_and_text_render_and_round_trip_without_changing_page_content() {
    for rotation in [0, 90, 180, 270] {
        let source = fixture(rotation);
        let original = execute(&source, None);
        for (edit, kind) in [
            (
                PdfAnnotationEdit::Ink {
                    points: vec![
                        PdfPoint { x: 0.15, y: 0.2 },
                        PdfPoint { x: 0.3, y: 0.25 },
                        PdfPoint { x: 0.4, y: 0.2 },
                    ],
                },
                "Ink",
            ),
            (
                PdfAnnotationEdit::Text {
                    bounds: PdfRect {
                        x: 0.15,
                        y: 0.2,
                        width: 0.35,
                        height: 0.16,
                    },
                    contents: "Review text".into(),
                },
                "FreeText",
            ),
        ] {
            let edited = execute(&source, Some(edit));
            let bytes = edited.modified.unwrap();
            let reopened = execute(&bytes, None);
            assert_eq!(reopened.page.annotations.len(), 1);
            assert_eq!(reopened.page.annotations[0].kind, kind);
            assert!(
                reopened.image != original.image,
                "{kind} must be visible at rotation {rotation}"
            );
            assert!(
                (reopened.page.annotations[0].bounds.x - 0.15).abs() < 0.03,
                "{kind} bounds at rotation {rotation}"
            );
            if kind == "FreeText" {
                let updated = execute(
                    &bytes,
                    Some(PdfAnnotationEdit::Update {
                        index: 0,
                        contents: "Updated 文本批注".into(),
                    }),
                );
                let updated = execute(&updated.modified.unwrap(), None);
                assert_eq!(updated.page.annotations[0].contents, "Updated 文本批注");
                assert!(
                    updated.image != reopened.image,
                    "Updated text must change the saved appearance"
                );
            }
            let erased = execute(&bytes, Some(PdfAnnotationEdit::Delete { index: 0 }));
            let reopened = execute(&erased.modified.unwrap(), None);
            assert!(reopened.page.annotations.is_empty());
            assert!(
                reopened.image == original.image,
                "Erasing {kind} must retain original pixels"
            );
        }
    }
}

#[test]
fn annotation_patches_match_saved_appearances_in_all_rotations() {
    for rotation in [0, 90, 180, 270] {
        let mut source = fixture(rotation);
        let mut composite = image::load_from_memory(&execute(&source, None).image)
            .unwrap()
            .to_rgb8();
        let bounds = PdfRect {
            x: 0.0,
            y: 0.18,
            width: 0.38,
            height: 0.17,
        };
        for edit in [
            PdfAnnotationEdit::Highlight {
                bounds: bounds.clone(),
                contents: "Highlighted".into(),
            },
            PdfAnnotationEdit::Ink {
                points: vec![PdfPoint { x: 0.0, y: 0.16 }, PdfPoint { x: 0.4, y: 0.29 }],
            },
            PdfAnnotationEdit::Text {
                bounds,
                contents: "Review 文本".into(),
            },
            PdfAnnotationEdit::Update {
                index: 2,
                contents: "A".into(),
            },
            PdfAnnotationEdit::Delete { index: 1 },
        ] {
            let step = format!("{edit:?}");
            let result = execute_in_area(&source, Some(edit), RasterArea::EditedAnnotation);
            assert!(result.page.text.is_empty() && result.page.characters.is_empty());
            let region = result.page.image_region.unwrap();
            let patch = image::load_from_memory(&result.image).unwrap().to_rgb8();
            assert_eq!(patch.dimensions(), (region.width, region.height));
            assert!(region.width < result.page.width / 2 && region.height < result.page.height / 2);
            let previous = image::imageops::crop_imm(
                &composite,
                region.x,
                region.y,
                region.width,
                region.height,
            );
            assert!(patch != previous.to_image(), "edit has no visible effect");
            image::imageops::replace(
                &mut composite,
                &patch,
                i64::from(region.x),
                i64::from(region.y),
            );
            source = result.modified.unwrap();
            let saved = execute(&source, None);
            assert_eq!(result.page.annotations, saved.page.annotations);
            let expected = image::load_from_memory(&saved.image).unwrap().to_rgb8();
            let difference = composite
                .as_raw()
                .iter()
                .zip(expected.as_raw())
                .map(|(a, b)| a.abs_diff(*b))
                .max()
                .unwrap();
            // PDFium may round the antialiased edges of overlapping appearances differently
            // when the raster origin moves. Compare the entire composited page.
            assert!(
                difference <= 2,
                "rotation {rotation}, {step}: max channel difference {difference}"
            );
        }
    }
}

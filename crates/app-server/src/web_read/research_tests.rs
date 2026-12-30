use super::*;
use std::io::Cursor;

#[path = "../../../pdf-worker/tests/support/mod.rs"]
mod support;

const PAPER: &str = "https://papers.example.org/reference.pdf";
const FILE: &str = "https://commons.wikimedia.org/wiki/File:Example.png";
const THUMBNAIL: &str =
    "https://thumb.wikimedia.org/wikipedia/commons/thumb/a/ab/Example.png/500px-Example.png";

pub(super) fn reply(url: &str) -> HttpResponse {
    let parsed = Url::parse(url).unwrap();
    let data = match parsed.domain().unwrap() {
        "api.crossref.org" => json!({
            "status":"ok","message":{"total-results":1,"items":[{
                "DOI":"10.1000/review","title":["Example paper"],
                "link":[{"content-type":"application/pdf","URL":PAPER}]
            }]}
        }),
        "commons.wikimedia.org" => json!({
            "query":{"pages":[{"index":1,"title":"File:Example.png","imageinfo":[{
                "url":"https://upload.wikimedia.org/wikipedia/commons/a/ab/Example.png",
                "thumburl": THUMBNAIL,"mime":"image/png","descriptionurl":FILE
            }]}]}
        }),
        "thumb.wikimedia.org" => {
            assert_eq!(url, THUMBNAIL);
            let mut image = Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(16, 16)
                .write_to(&mut image, image::ImageFormat::Png)
                .unwrap();
            return HttpResponse::new(
                200,
                vec![HttpHeader::new("content-type", "image/png")],
                image.into_inner(),
            );
        }
        "papers.example.org" => {
            assert_eq!(url, PAPER);
            return HttpResponse::new(
                200,
                vec![HttpHeader::new("content-type", "application/octet-stream")],
                support::fixture(0),
            );
        }
        other => panic!("unexpected request to {other}"),
    };
    HttpResponse::new(
        200,
        vec![HttpHeader::new("content-type", "application/json")],
        data.to_string().into_bytes(),
    )
}

enum Scenario {
    Preview,
    DeclinePreview,
    TextOnlyPreview(Option<usize>),
    Paper,
    TextOnlyPaper,
}

impl core_api::ModelService for Scenario {
    fn tool_image_support(&self) -> CapabilitySupport {
        match self {
            Self::TextOnlyPreview(_) | Self::TextOnlyPaper => CapabilitySupport::Unsupported,
            Self::Preview | Self::Paper => CapabilitySupport::Supported,
            Self::DeclinePreview => CapabilitySupport::Unknown,
        }
    }

    fn execute_async<'a>(
        &'a self,
        _: core_api::ModelSelection<'a>,
        request: &'a ModelRequest,
        _: &'a CancellationToken,
        _: Option<&'a mut dyn core_api::ModelStreamSink>,
    ) -> core_api::ModelFuture<'a> {
        Box::pin(async move {
            for name in [read::NAME, search::IMAGES, search::LITERATURE] {
                assert_eq!(
                    request
                        .tools
                        .iter()
                        .filter(|t| t.name.as_str() == name)
                        .count(),
                    1
                );
            }
            let call = |name, id, args| {
                ResponseItem::ToolCall(ToolCall {
                    name: ToolName::new(name).unwrap(),
                    id: ToolCallId::new(id).unwrap(),
                    arguments: args,
                })
            };
            let last = request.input.iter().rev().find_map(|item| match item {
                InputItem::ToolResult(result) => Some(result),
                _ => None,
            });
            let output = if let Some(result) = last {
                assert!(!result.is_error, "{:?}", result.content.first());
                let ContentPart::Text(text) = &result.content[0] else {
                    panic!("missing evidence")
                };
                let data: Value = serde_json::from_str(text).unwrap();
                match result.call_id.as_str() {
                    "images" => {
                        let first = &data["results"][0];
                        assert_eq!(first["url"], FILE);
                        if matches!(self, Self::Preview) {
                            assert_eq!(first["preview_index"], 1);
                            assert!(
                                matches!(&result.content[1],ContentPart::ImageUrl{url,..} if url.starts_with("data:image/"))
                            );
                        } else if let Self::TextOnlyPreview(requested) = self {
                            assert_eq!(result.content.len(), 1);
                            assert_eq!(first["thumbnail_url"], THUMBNAIL);
                            assert!(first.get("preview_index").is_none());
                            assert!(first.get("preview_error").is_none());
                            assert_eq!(data["previews_omitted"].is_string(), *requested != Some(0));
                            assert!(data["verification"].as_str().unwrap().contains("web_read"));
                        } else {
                            assert_eq!(result.content.len(), 1);
                            assert!(first["preview_error"].is_string());
                        }
                        ResponseItem::Text(format!("[Source]({FILE})"))
                    }
                    "search" => {
                        let first = &data["results"][0];
                        assert_eq!(first["pdf_url"], PAPER);
                        assert!(data["verification"].as_str().unwrap().contains("pdf_url"));
                        call(
                            read::NAME,
                            "read",
                            json!({"url":first["pdf_url"],"find":"native review","screenshot":matches!(self,Self::TextOnlyPaper)}),
                        )
                    }
                    "read" => {
                        assert_eq!(data["match_line"], 1);
                        assert_eq!(data["citation"]["title"], "Example paper");
                        assert_eq!(data["citation"]["url"], format!("{PAPER}#page=1"));
                        assert_eq!(data["page_count"], 1);
                        if matches!(self, Self::TextOnlyPaper) {
                            assert_eq!(result.content.len(), 1);
                            assert!(data["screenshot_omitted"].is_string());
                            assert!(data.get("screenshot").is_none());
                        }
                        call(
                            read::NAME,
                            "render",
                            json!({"ref_id":data["ref_id"],"page":1,"screenshot":true}),
                        )
                    }
                    "render" => {
                        if matches!(self, Self::TextOnlyPaper) {
                            assert_eq!(result.content.len(), 1);
                            assert!(data["screenshot_omitted"].is_string());
                            assert!(data.get("screenshot").is_none());
                            assert!(
                                data["lines"]
                                    .as_array()
                                    .is_some_and(|lines| !lines.is_empty())
                            );
                        } else {
                            assert!(
                                matches!(&result.content[1],ContentPart::ImageUrl{url,..} if url.starts_with("data:image/png;base64,iVBOR"))
                            );
                            assert_eq!(data["screenshot"]["height"], 1600);
                        }
                        let source = data["citation"]["url"].as_str().unwrap();
                        ResponseItem::Text(format!("[Source]({source})"))
                    }
                    other => panic!("unexpected result {other}"),
                }
            } else {
                match self {
                    Self::Paper | Self::TextOnlyPaper => call(
                        search::LITERATURE,
                        "search",
                        json!({"source":"crossref","query":"example"}),
                    ),
                    Self::Preview | Self::DeclinePreview => {
                        call(search::IMAGES, "images", json!({"query":"sample"}))
                    }
                    Self::TextOnlyPreview(previews) => {
                        let mut args = json!({"query":"sample"});
                        if let Some(n) = previews {
                            args["previews"] = json!(n);
                        }
                        call(search::IMAGES, "images", args)
                    }
                }
            };
            Ok(ModelResponse {
                output: vec![output],
                usage: None,
                billing: None,
                stop_reason: ash_protocol::StopReason::Completed,
            })
        })
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn text_only_search_skips_preview_approval_and_download() {
    for previews in [None, Some(3), Some(0)] {
        let client = Arc::new(Pages::default());
        let result = run_turn(
            Arc::new(Reader::new(client.clone())),
            &client,
            Arc::new(Scenario::TextOnlyPreview(previews)),
            &["commons.wikimedia.org"],
            true,
        )
        .await;
        assert_eq!(client.0.lock().unwrap().len(), 1);
        assert!(result.contains(&format!("[Source]({FILE})")));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn image_previews_need_separate_approval_and_keep_metadata_on_decline() {
    for allow in [false, true] {
        let client = Arc::new(Pages::default());
        let reader = Arc::new(Reader::new(client.clone()));
        let scenario = if allow {
            Scenario::Preview
        } else {
            Scenario::DeclinePreview
        };
        let result = run_turn(
            reader,
            &client,
            Arc::new(scenario),
            &["commons.wikimedia.org", "thumb.wikimedia.org"],
            allow,
        )
        .await;
        assert!(result.contains(&format!("[Source]({FILE})")));
        assert_eq!(client.0.lock().unwrap().len(), if allow { 2 } else { 1 });
    }
}

pub(super) fn worker_service() -> Arc<ash_pdf::PdfService> {
    let exe = std::env::current_exe().unwrap();
    let worker = exe
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join(ash_pdf::worker_protocol::EXECUTABLE);
    let service = Arc::new(ash_pdf::PdfService::new(worker));
    assert!(service.is_available());
    service
}

#[test]
#[ignore = "requires a built ash-pdf-worker and the matching PDFium runtime"]
fn graphics_only_pdf_has_no_citable_evidence_on_a_text_connection() {
    let cancel = ash_async_utils::CancellationSource::new();
    let document = pdf::Pdf::open(
        worker_service(),
        Url::parse(PAPER).unwrap(),
        &support::fixture_with_stream(0, "0 0 1 rg 10 20 100 100 re f"),
        &cancel.token(),
    )
    .unwrap();
    for screenshot in [false, true] {
        let read = Read::parse(&json!({"url":PAPER, "screenshot":screenshot})).unwrap();
        let ToolExecutionOutput::Success(text) = document
            .excerpt(
                "page_test",
                &read,
                None,
                CapabilitySupport::Unsupported,
                &cancel.token(),
            )
            .unwrap()
        else {
            panic!("unexpected visual output")
        };
        let data: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(data["total_lines"], 0);
        assert!(data["citation"].is_null());
        assert!(
            data["note"]
                .as_str()
                .unwrap()
                .contains("No extractable text")
        );
        assert_eq!(data["screenshot_omitted"].is_string(), screenshot);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "requires a built ash-pdf-worker and the matching PDFium runtime"]
async fn paper_search_to_pdf_text_and_screenshot_uses_one_turn_snapshot() {
    for scenario in [Scenario::Paper, Scenario::TextOnlyPaper] {
        let client = Arc::new(Pages::default());
        let mut reader = Reader::new(client.clone());
        reader.pdf = worker_service();
        let result = run_turn(
            Arc::new(reader),
            &client,
            Arc::new(scenario),
            &["api.crossref.org", "papers.example.org"],
            true,
        )
        .await;
        assert_eq!(client.0.lock().unwrap().len(), 2);
        assert!(result.contains(&format!("[Source]({PAPER}#page=1)")));
    }
}

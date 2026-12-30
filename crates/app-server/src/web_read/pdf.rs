//! Immutable, turn-owned PDF documents. The native worker never receives a URL.
use std::sync::Arc;

use ash_async_utils::CancellationToken;
use ash_pdf::PdfError;
use ash_pdf::PdfOutput;
use ash_pdf::PdfPage;
use ash_pdf::PdfService;
use ash_protocol::CapabilitySupport;
use ash_protocol::ContentPart;
use ash_protocol::ImageDetail;
use ash_protocol::ToolExecutionOutput;
use ash_web_search_extension::read::Read;
use ash_web_search_extension::read::Snapshot;
use core_api::CoreError;
use serde_json::json;
use url::Url;

const SEARCH_WINDOW: u32 = 16;
// The web reader owns its own service. All web snapshots share one bounded quota.
const OWNER: u64 = 0;

pub(super) struct Pdf {
    service: Arc<PdfService>,
    id: String,
    pub(super) url: Url,
    pub(super) title: String,
    count: u32,
}

impl Drop for Pdf {
    fn drop(&mut self) {
        self.service.close(OWNER, &self.id);
    }
}

fn failed(error: PdfError) -> CoreError {
    match error {
        PdfError::Cancelled => CoreError::Cancelled("PDF read cancelled".into()),
        PdfError::Capacity => CoreError::Execution("PDF snapshot capacity reached".into()),
        PdfError::Invalid | PdfError::Failed(_) | PdfError::NotFound | PdfError::Conflict => {
            CoreError::Execution(
                "Cannot read this PDF. It may be damaged, encrypted or unsupported.".into(),
            )
        }
    }
}

impl Pdf {
    pub(super) fn open(
        service: Arc<PdfService>,
        url: Url,
        bytes: &[u8],
        cancel: &CancellationToken,
    ) -> Result<Self, CoreError> {
        if !service.is_available() {
            return Err(CoreError::Execution(
                "The PDF worker or PDFium is unavailable in this installation.".into(),
            ));
        }
        let id = super::new_id()?;
        service
            .open_from_reader(OWNER, &id, bytes.len(), bytes)
            .map_err(failed)?;
        let info = match service.document_info(OWNER, &id, &|| cancel.is_cancelled()) {
            Ok(info) if info.page_count > 0 => info,
            result => {
                service.close(OWNER, &id);
                return Err(failed(result.err().unwrap_or(PdfError::Invalid)));
            }
        };
        let title = info
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| url.path_segments()?.next_back().filter(|s| !s.is_empty()))
            .unwrap_or("PDF document")
            .chars()
            .filter(|c| !c.is_control())
            .take(256)
            .collect();
        Ok(Self {
            service,
            id,
            url,
            title,
            count: info.page_count,
        })
    }

    fn page(
        &self,
        number: u32,
        output: PdfOutput,
        cancel: &CancellationToken,
    ) -> Result<(PdfPage, Vec<u8>), CoreError> {
        self.service
            .read_page(OWNER, &self.id, 0, number, output, &|| {
                cancel.is_cancelled()
            })
            .map_err(failed)
    }

    pub(super) fn excerpt(
        &self,
        id: &str,
        read: &Read,
        fragment: Option<&str>,
        image_input: CapabilitySupport,
        cancel: &CancellationToken,
    ) -> Result<ToolExecutionOutput, CoreError> {
        let first = read.pdf_start(fragment).map_err(CoreError::Execution)?;
        let count = self.count;
        if first > count {
            return Err(CoreError::Execution(format!(
                "Page {first} is outside this PDF (1–{count}). Reuse ref_id {id}."
            )));
        }
        let last = if read.is_search() {
            first.saturating_add(SEARCH_WINDOW - 1).min(count)
        } else {
            first
        };
        let mut truncated = false;
        let screenshot = read.screenshot && image_input != CapabilitySupport::Unsupported;
        let render = screenshot && !read.is_search();
        for number in first..=last {
            cancel
                .check()
                .map_err(|s| CoreError::Cancelled(s.to_string()))?;
            let output = if render {
                PdfOutput::Image
            } else {
                PdfOutput::Text
            };
            let (page, mut image) = self.page(number, output, cancel)?;
            truncated |= page.text_truncated;
            let text = Snapshot::pdf_page(self.url.clone(), &self.title, number, page.text)
                .map_err(CoreError::Execution)?;
            let mut result = text
                .pdf_excerpt(id, read, first == number)
                .map_err(CoreError::Execution)?;
            if read.is_search() {
                let found = !result["match_line"].is_null();
                if !found && number < last {
                    continue;
                }
                result["searched_pages"] = json!({"first":first,"last":number});
                if found && screenshot {
                    image = self.page(number, PdfOutput::Image, cancel)?.1;
                }
            }
            result["page"] = json!(number);
            result["page_count"] = json!(count);
            if !result["citation"].is_null() {
                result["citation"]["page"] = json!(number);
            } else {
                result["note"] = json!("No match in the extracted text of the searched pages.");
            }
            result["next_page"] = json!((number < count).then(|| number + 1));
            result["text_truncated"] = json!(truncated);
            if read.screenshot && !screenshot {
                result["screenshot_omitted"] = json!(super::IMAGE_OMISSION);
            }
            if result["total_lines"] == 0 && !read.is_search() {
                result["note"] = if image_input == CapabilitySupport::Unsupported {
                    result["citation"] = serde_json::Value::Null;
                    json!(
                        "No extractable text on this page. Inspect it with a connection that accepts tool images."
                    )
                } else if screenshot {
                    json!("No extractable text on this page. Inspect the attached screenshot.")
                } else {
                    json!(
                        "No extractable text on this page. Use screenshot to inspect it visually."
                    )
                };
            }
            if image.is_empty() {
                return Ok(ToolExecutionOutput::Success(result.to_string()));
            }
            result["screenshot"] =
                json!({"width":page.width, "height":page.height, "mime_type":"image/png"});
            return Ok(ToolExecutionOutput::SuccessContent(vec![
                ContentPart::Text(result.to_string()),
                ContentPart::ImageUrl {
                    url: ash_utils_image::data_url_from_bytes("image/png", &image),
                    detail: ImageDetail::High,
                },
            ]));
        }
        unreachable!("validated nonempty PDF page range")
    }
}

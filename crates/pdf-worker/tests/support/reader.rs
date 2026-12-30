//! Native fixture requests shared by the standalone reader and installed-extension harnesses.
use ash_pdf::PdfRenderTarget;
use ash_pdf::PdfService;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;
use serde_json::json;

pub fn dispatch(service: &PdfService, request: &Value) -> Result<Value, String> {
    let params = &request["params"];
    if request["method"] == "pdf/cancelRender" {
        return Ok(Value::Null);
    }
    let id = params["documentId"].as_str().ok_or("Missing document ID")?;
    let number = |key: &str| {
        params[key]
            .as_u64()
            .map(|value| value as usize)
            .ok_or_else(|| key.to_string())
    };
    let fail = |error: ash_pdf::PdfError| error.to_string();
    match request["method"].as_str().ok_or("Missing method")? {
        "pdf/process" => {
            let bytes = STANDARD
                .decode(params["dataBase64"].as_str().ok_or("Missing bytes")?)
                .map_err(|error| error.to_string())?;
            let output = match params["output"].as_str() {
                Some("text") => ash_pdf::PdfOutput::Text,
                Some("image") => ash_pdf::PdfOutput::Image,
                _ => return Err("Missing PDF output mode".into()),
            };
            let (page, image, modified) = service
                .process(&bytes, number("page")? as u32, output, None, || false)
                .map_err(fail)?;
            Ok(json!({ "page": page, "imageBytes": image.len(), "modified": modified.is_some() }))
        }
        "pdf/open" => {
            service.open(1, id, number("size")?).map_err(fail)?;
            Ok(Value::Null)
        }
        "pdf/append" => {
            let bytes = STANDARD
                .decode(params["dataBase64"].as_str().ok_or("Missing bytes")?)
                .map_err(|error| error.to_string())?;
            Ok(
                json!({ "nextOffset": service.append(1, id, number("offset")?, &bytes).map_err(fail)? }),
            )
        }
        "pdf/page" => {
            let edit = serde_json::from_value(params["edit"].clone())
                .map_err(|error| error.to_string())?;
            let revision = number("revision")? as u32;
            let page = number("page")? as u32;
            let dimension = number("dimension")? as u32;
            let history = serde_json::from_value(params["historyRaster"].clone())
                .map_err(|e| e.to_string())?;
            let page = match (
                edit,
                params["clipToEdit"].as_bool().unwrap_or(false),
                history,
            ) {
                (edit, false, Some(history)) => {
                    service.history_page(1, id, revision, (page, dimension), history, edit)
                }
                (Some(edit), true, None) => {
                    service.edit_annotation(1, id, revision, page, dimension, edit)
                }
                (_, true, _) => return Err("Missing annotation edit".into()),
                (edit, false, None) => service.page(1, id, revision, page, dimension, edit),
            }
            .map_err(fail)?;
            serde_json::to_value(page).map_err(|error| error.to_string())
        }
        method @ ("pdf/renderPage" | "pdf/prefetchRegion") => {
            let region: Option<ash_pdf::PdfRasterRegion> =
                serde_json::from_value(params["region"].clone())
                    .map_err(|error| error.to_string())?;
            let target = if method == "pdf/prefetchRegion" {
                region.map_or(PdfRenderTarget::RgbaPageImage, PdfRenderTarget::RgbaTile)
            } else if params["localRaster"].as_bool() == Some(true) {
                region.map_or(PdfRenderTarget::LocalPagePreview, PdfRenderTarget::RgbaTile)
            } else {
                PdfRenderTarget::from_request(
                    region,
                    params["rasterOnly"].as_bool().unwrap_or(false),
                )
            };
            let page = service
                .render_page(
                    1,
                    id,
                    number("revision")? as u32,
                    number("page")? as u32,
                    (number("dimension")? as u32, target),
                    &|| false,
                )
                .map_err(fail)?;
            serde_json::to_value(page).map_err(|error| error.to_string())
        }
        "pdf/outline" => Ok(json!({ "entries": service.outline(1, id, &|| false).map_err(fail)? })),
        "pdf/search" => {
            let search =
                serde_json::from_value(params["search"].clone()).map_err(|e| e.to_string())?;
            let batch = service
                .search(1, id, number("revision")? as u32, search, &|| false)
                .map_err(fail)?;
            Ok(json!(batch))
        }
        "pdf/read" => {
            let (bytes, eof) = service
                .read(
                    1,
                    id,
                    number("revision")? as u32,
                    params["image"].as_bool().ok_or("Missing image flag")?,
                    params["imageSha256"].as_str(),
                    number("offset")?,
                    number("maxBytes")?,
                )
                .map_err(fail)?;
            Ok(json!({ "dataBase64": STANDARD.encode(bytes), "eof": eof }))
        }
        "pdf/close" => {
            service.close(1, id);
            Ok(Value::Null)
        }
        _ => Err("Unknown fixture method".into()),
    }
}

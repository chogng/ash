use super::ConnectionState;
use super::RpcError;
use super::decode;
use super::resources_processor::resource_rpc_error;
use super::result;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::pdf::*;
use ash_async_utils::CancellationToken;
use ash_pdf::PdfError;
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::Value;

impl super::AppServer {
    pub(super) async fn pdf_process(
        &self,
        connection: &ConnectionState,
        value: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        if !connection.allows_local_media() {
            return Err(error(PdfError::Invalid));
        }
        let params: PdfProcessParams = decode(value)?;
        let Some(runtime) = self.local_tool_runtime() else {
            return result(&PdfProcessResult::Unavailable);
        };
        let reply = crate::tool_composition::pdf_editor::process(
            &self.pdf,
            connection.connection_id,
            params,
            || runtime.plugin_tools(),
            cancellation,
        )
        .await
        .map_err(error)?;
        result(&reply)
    }

    pub(super) fn pdf_open(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: PdfOpenParams = decode(value)?;
        self.pdf
            .open(connection.connection_id, &params.document_id, params.size)
            .map_err(error)?;
        result(&())
    }

    pub(super) fn pdf_append(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: PdfAppendParams = decode(value)?;
        if params.data_base64.len() > ash_pdf::MAX_CHUNK_BYTES * 4 / 3 {
            return Err(error(PdfError::Invalid));
        }
        let bytes = STANDARD
            .decode(params.data_base64)
            .map_err(|_| error(PdfError::Invalid))?;
        let next_offset = self
            .pdf
            .append(
                connection.connection_id,
                &params.document_id,
                params.offset,
                &bytes,
            )
            .map_err(error)?;
        result(&PdfAppendResult { next_offset })
    }

    pub(super) fn pdf_open_resource(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: PdfOpenResourceParams = decode(value)?;
        let owner = connection.connection_id;
        let (size, reader) = self
            .resources
            .lock()
            .map_err(|_| RpcError::new(-32000, AppServerErrorName::ServerOverloaded))?
            .take_reader(owner, &params.resource_id)
            .map_err(resource_rpc_error)?;
        self.pdf
            .open_from_reader(owner, &params.document_id, size, reader)
            .map_err(error)?;
        result(&PdfOpenResourceResult { opened: true })
    }

    pub(super) fn pdf_page(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: PdfPageParams = decode(value)?;
        let owner = connection.connection_id;
        let page = match (
            params.edit,
            params.clip_to_edit.unwrap_or(false),
            params.history_raster,
        ) {
            (edit, false, Some(history)) => self.pdf.history_page(
                owner,
                &params.document_id,
                params.revision,
                (params.page, params.dimension),
                history,
                edit,
            ),
            (Some(edit), true, None) => self.pdf.edit_annotation(
                owner,
                &params.document_id,
                params.revision,
                params.page,
                params.dimension,
                edit,
            ),
            (_, true, _) => Err(PdfError::Invalid),
            (edit, false, None) => self.pdf.page(
                owner,
                &params.document_id,
                params.revision,
                params.page,
                params.dimension,
                edit,
            ),
        }
        .map_err(error)?;
        result(&page)
    }

    pub(super) fn pdf_render_page(
        &self,
        connection: &ConnectionState,
        value: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: PdfRenderPageParams = decode(value)?;
        let target = if params.local_raster == Some(true) {
            if !connection.allows_local_media() {
                return Err(error(PdfError::Invalid));
            }
            match params.region {
                Some(region) => ash_pdf::PdfRenderTarget::RgbaTile(region),
                None if params.raster_only == Some(true) => {
                    ash_pdf::PdfRenderTarget::LocalPagePreview
                }
                _ => return Err(error(PdfError::Invalid)),
            }
        } else {
            ash_pdf::PdfRenderTarget::from_request(
                params.region,
                params.raster_only.unwrap_or(false),
            )
        };
        let page = self
            .pdf
            .render_page(
                connection.connection_id,
                &params.document_id,
                params.revision,
                params.page,
                (params.dimension, target),
                &|| cancellation.is_cancelled(),
            )
            .map_err(error)?;
        result(&page)
    }

    pub(super) fn pdf_outline(
        &self,
        connection: &ConnectionState,
        value: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: PdfOutlineParams = decode(value)?;
        let entries = self
            .pdf
            .outline(connection.connection_id, &params.document_id, &|| {
                cancellation.is_cancelled()
            })
            .map_err(error)?;
        result(&PdfOutlineResult { entries })
    }

    pub(super) fn pdf_search(
        &self,
        connection: &ConnectionState,
        value: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: PdfSearchParams = decode(value)?;
        let batch = self
            .pdf
            .search(
                connection.connection_id,
                &params.document_id,
                params.revision,
                params.search,
                &|| cancellation.is_cancelled(),
            )
            .map_err(error)?;
        result(&batch)
    }

    pub(super) fn pdf_prefetch_region(
        &self,
        connection: &ConnectionState,
        value: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: PdfPrefetchRegionParams = decode(value)?;
        if !connection.allows_local_media() {
            return Err(error(PdfError::Invalid));
        }
        let page = self
            .pdf
            .render_page(
                connection.connection_id,
                &params.document_id,
                params.revision,
                params.page,
                (
                    params.dimension,
                    params.region.map_or(
                        ash_pdf::PdfRenderTarget::RgbaPageImage,
                        ash_pdf::PdfRenderTarget::RgbaTile,
                    ),
                ),
                &|| cancellation.is_cancelled(),
            )
            .map_err(error)?;
        result(&page)
    }

    pub(super) fn pdf_cancel_render(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: PdfCancelRenderParams = decode(value)?;
        if !(1..=128).contains(&params.operation_id.chars().count()) {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        self.request_cancellations
            .cancel_operation(connection.connection_id, params.operation_id);
        self.request_scheduler.cancel_waiting_requests();
        result(&())
    }

    pub(super) fn pdf_read(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: PdfReadParams = decode(value)?;
        let (bytes, eof) = self
            .pdf
            .read(
                connection.connection_id,
                &params.document_id,
                params.revision,
                params.image,
                params.image_sha256.as_deref(),
                params.offset,
                params.max_bytes,
            )
            .map_err(error)?;
        result(&PdfReadResult {
            data_base64: STANDARD.encode(bytes),
            eof,
        })
    }

    pub(super) fn pdf_close(
        &self,
        connection: &ConnectionState,
        value: &Value,
    ) -> Result<Value, RpcError> {
        let params: PdfCloseParams = decode(value)?;
        self.pdf
            .close(connection.connection_id, &params.document_id);
        result(&())
    }
}

fn error(error: PdfError) -> RpcError {
    let name = match error {
        PdfError::Invalid => AppServerErrorName::PdfInvalid,
        PdfError::NotFound => AppServerErrorName::PdfNotFound,
        PdfError::Conflict => AppServerErrorName::PdfConflict,
        PdfError::Capacity => AppServerErrorName::PdfCapacity,
        PdfError::Cancelled => AppServerErrorName::PdfCancelled,
        PdfError::Failed(_) => AppServerErrorName::PdfOperationFailed,
    };
    RpcError::new(-32170, name)
}

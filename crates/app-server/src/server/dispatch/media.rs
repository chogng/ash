use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum MediaMethod {
    Sync(MediaSyncMethod),
    Async(MediaAsyncMethod),
}

pub(super) enum MediaSyncMethod {
    AssetImportStart,
    AssetImportWrite,
    AssetImportCancel,
    PdfOpen,
    PdfOpenResource,
    PdfAppend,
    PdfPage,
    PdfRenderPage,
    PdfPrefetchRegion,
    PdfOutline,
    PdfSearch,
    PdfCancelRender,
    PdfRead,
    PdfClose,
    ResourceMetadata,
    ResourceRead,
    ResourceRelease,
    AttachmentUploadStart,
    DictationAudio,
    DictationModelRead,
    DictationModelList,
    AttachmentUploadWrite,
    AttachmentUploadFinish,
    AttachmentUploadCancel,
}

pub(super) enum MediaAsyncMethod {
    PdfProcess,
    AssetCatalog,
    AssetCatalogUpdate,
    AssetCollectionCreate,
    AssetCollectionDelete,
    AssetImportFinish,
    AssetVersion,
    AssetRead,
    VoiceStart,
    VoiceOperation(ClientMethod),
    ToolAppList,
    ToolAppCall,
    ToolAppResourceOpen,
    ToolAppCancel,
    ToolResourceOpen,
    ToolResourceCancel,
    AttachmentResourceOpen,
    DictationStart,
    DictationCleanup,
    DictationOptions,
    DictationStop,
    DictationCancel,
    DictationModelStart,
    DictationModelStop,
    DictationModelCancel,
    DictationModelDelete,
    AttachmentImportRemote,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: MediaMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        MediaMethod::Sync(method) => DispatchFuture::ready(dispatch_sync(
            server,
            method,
            connection,
            request,
            cancellation,
        )),
        MediaMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
            server,
            method,
            connection,
            request,
            cancellation,
        ))),
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: MediaSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
) -> Result<Value, RpcError> {
    match method {
        MediaSyncMethod::AssetImportStart => server
            .asset_processor
            .asset_import_start(connection, &request.params),
        MediaSyncMethod::AssetImportWrite => server
            .asset_processor
            .asset_import_write(connection, &request.params),
        MediaSyncMethod::AssetImportCancel => server
            .asset_processor
            .asset_import_cancel(connection, &request.params),
        MediaSyncMethod::PdfOpen => server.pdf_open(connection, &request.params),
        MediaSyncMethod::PdfOpenResource => server.pdf_open_resource(connection, &request.params),
        MediaSyncMethod::PdfAppend => server.pdf_append(connection, &request.params),
        MediaSyncMethod::PdfPage => server.pdf_page(connection, &request.params),
        MediaSyncMethod::PdfRenderPage => {
            server.pdf_render_page(connection, &request.params, cancellation)
        }
        MediaSyncMethod::PdfPrefetchRegion => {
            server.pdf_prefetch_region(connection, &request.params, cancellation)
        }
        MediaSyncMethod::PdfOutline => {
            server.pdf_outline(connection, &request.params, cancellation)
        }
        MediaSyncMethod::PdfSearch => server.pdf_search(connection, &request.params, cancellation),
        MediaSyncMethod::PdfCancelRender => server.pdf_cancel_render(connection, &request.params),
        MediaSyncMethod::PdfRead => server.pdf_read(connection, &request.params),
        MediaSyncMethod::PdfClose => server.pdf_close(connection, &request.params),
        MediaSyncMethod::ResourceMetadata => server
            .resources_processor()
            .resource_metadata(connection, &request.params),
        MediaSyncMethod::ResourceRead => server
            .resources_processor()
            .resource_read(connection, &request.params),
        MediaSyncMethod::ResourceRelease => server
            .resources_processor()
            .resource_release(connection, &request.params),
        MediaSyncMethod::AttachmentUploadStart => server
            .attachment_processor()
            .attachment_upload_start(connection, &request.params),
        MediaSyncMethod::DictationAudio => server
            .dictation_processor()
            .dictation_audio(connection, &request.params),
        MediaSyncMethod::DictationModelRead => server
            .dictation_processor()
            .dictation_model_read(connection, &request.params),
        MediaSyncMethod::DictationModelList => server
            .dictation_processor()
            .dictation_model_list(connection),
        MediaSyncMethod::AttachmentUploadWrite => server
            .attachment_processor()
            .attachment_upload_write(connection, &request.params),
        MediaSyncMethod::AttachmentUploadFinish => server
            .attachment_processor()
            .attachment_upload_finish(connection, &request.params),
        MediaSyncMethod::AttachmentUploadCancel => server
            .attachment_processor()
            .attachment_upload_cancel(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: MediaAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
) -> Result<Reply<'r>, RpcError> {
    match method {
        MediaAsyncMethod::PdfProcess => {
            server
                .pdf_process(connection, &request.params, cancellation)
                .await
        }
        MediaAsyncMethod::AssetCatalog => {
            server.asset_processor.asset_catalog(&request.params).await
        }
        MediaAsyncMethod::AssetCatalogUpdate => {
            server
                .asset_processor
                .asset_catalog_update(&request.params)
                .await
        }
        MediaAsyncMethod::AssetCollectionCreate => {
            server
                .asset_processor
                .asset_collection_create(&request.params)
                .await
        }
        MediaAsyncMethod::AssetCollectionDelete => {
            server
                .asset_processor
                .asset_collection_delete(&request.params)
                .await
        }
        MediaAsyncMethod::AssetImportFinish => {
            server
                .asset_processor
                .asset_import_finish(connection, &request.params)
                .await
        }
        MediaAsyncMethod::AssetVersion => {
            server.asset_processor.asset_version(&request.params).await
        }
        MediaAsyncMethod::AssetRead => server.asset_processor.asset_read(&request.params).await,
        MediaAsyncMethod::VoiceStart => {
            server
                .voice_processor()
                .voice_start(connection, &request.params, cancellation)
                .await
        }
        MediaAsyncMethod::VoiceOperation(method) => {
            server
                .voice_processor()
                .voice_operation(connection, method, &request.params)
                .await
        }
        MediaAsyncMethod::ToolAppList => {
            server.mcp_processor().tool_app_list(&request.params).await
        }
        MediaAsyncMethod::ToolAppCall => {
            Box::pin(server.mcp_processor().tool_app_call(
                connection,
                &request.params,
                cancellation,
            ))
            .await
        }
        MediaAsyncMethod::ToolAppResourceOpen => {
            server
                .mcp_processor()
                .tool_app_resource_open(connection, &request.params, cancellation)
                .await
        }
        MediaAsyncMethod::ToolAppCancel => {
            server
                .mcp_processor()
                .tool_resource_cancel(connection, &request.params)
                .await
        }
        MediaAsyncMethod::ToolResourceOpen => {
            server
                .mcp_processor()
                .tool_resource_open(connection, &request.params, cancellation)
                .await
        }
        MediaAsyncMethod::ToolResourceCancel => {
            server
                .mcp_processor()
                .tool_resource_cancel(connection, &request.params)
                .await
        }
        MediaAsyncMethod::AttachmentResourceOpen => {
            server
                .attachment_processor()
                .attachment_resource_open(connection, &request.params)
                .await
        }
        MediaAsyncMethod::DictationStart => {
            server
                .dictation_processor()
                .dictation_start(connection, &request.params)
                .await
        }
        MediaAsyncMethod::DictationCleanup => {
            server
                .dictation_processor()
                .dictation_cleanup(
                    connection,
                    &request.params,
                    server.model.as_ref(),
                    cancellation,
                )
                .await
        }
        MediaAsyncMethod::DictationOptions => {
            server
                .dictation_processor()
                .dictation_options(connection, &request.params)
                .await
        }
        MediaAsyncMethod::DictationStop => {
            server
                .dictation_processor()
                .dictation_stop(connection, &request.params)
                .await
        }
        MediaAsyncMethod::DictationCancel => {
            server
                .dictation_processor()
                .dictation_cancel(connection, &request.params)
                .await
        }
        MediaAsyncMethod::DictationModelStart => {
            server
                .dictation_processor()
                .dictation_model_start(connection, &request.params)
                .await
        }
        MediaAsyncMethod::DictationModelStop => {
            server
                .dictation_processor()
                .dictation_model_stop(connection, &request.params)
                .await
        }
        MediaAsyncMethod::DictationModelCancel => {
            server
                .dictation_processor()
                .dictation_model_cancel(connection, &request.params)
                .await
        }
        MediaAsyncMethod::DictationModelDelete => {
            server
                .dictation_processor()
                .dictation_model_delete(connection, &request.params)
                .await
        }
        MediaAsyncMethod::AttachmentImportRemote => {
            server
                .attachment_processor()
                .attachment_import_remote(&request.params, cancellation)
                .await
        }
    }
    .map(Reply::Value)
}

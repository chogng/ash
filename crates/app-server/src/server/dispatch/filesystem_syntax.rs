use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RequestTiming;
use super::super::RpcError;
use super::super::decode;
use super::super::request_dispatch;
use super::super::request_dispatch::Reply;
use super::super::result;
use super::DispatchFuture;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum FilesystemSyntaxMethod {
    Sync(FilesystemSyntaxSyncMethod),
    Async(FilesystemSyntaxAsyncMethod),
}

pub(super) enum FilesystemSyntaxSyncMethod {
    TextDocumentConfirmRename,
    ArtifactClaimWrite,
    ArtifactReleaseWrite,
    ArtifactCatalogRemoveDocument,
    FsCancelBinaryRead,
    DiffCompute,
    SyntaxOpen,
    SyntaxOpenShared,
    SyntaxQuery,
    SyntaxCancel,
    SyntaxUpdate,
    SyntaxAnalyze,
    SyntaxSelectionRanges,
    SyntaxClose,
    FsCancelElevatedWrite,
    FsUploadWrite,
    FsUploadCancel,
}

pub(super) enum FilesystemSyntaxAsyncMethod {
    FsGetMetadata,
    FsResolvePath,
    FsReadPathCaseSensitivity,
    FsReadDirectory,
    FsReadFile,
    ArtifactArchive,
    CanvasGrant,
    ArtifactCatalogRegister,
    ArtifactCatalogList,
    BackupWorkspaces,
    BackupList,
    BackupListPage,
    BackupRead,
    BackupWrite,
    BackupMove,
    BackupDiscard,
    FsReadBinaryFile,
    IdeRequest,
    FsWriteFile,
    FsWriteFileElevated,
    FsWriteBinaryFile,
    FsUploadStart,
    FsUploadFinish,
    FsCreateFile,
    FsCreateDirectory,
    FsCopy,
    FsPasteSystemFiles,
    FsRename,
    FsDelete,
    FsDeleteFileIfUnchanged,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: FilesystemSyntaxMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    timing: RequestTiming,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        FilesystemSyntaxMethod::Sync(method) => DispatchFuture::ready(dispatch_sync(
            server,
            method,
            connection,
            request,
            cancellation,
            timing,
        )),
        FilesystemSyntaxMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
            server,
            method,
            connection,
            request,
            cancellation,
            read_batch,
        ))),
    }
}

#[inline(never)]
fn dispatch_sync(
    server: &AppServer,
    method: FilesystemSyntaxSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
    timing: RequestTiming,
) -> Result<Value, RpcError> {
    match method {
        FilesystemSyntaxSyncMethod::TextDocumentConfirmRename => {
            let params: ash_app_server_protocol::protocol::text_document::TextDocumentConfirmRenameParams =
                decode(&request.params)?;
            server
                .text_document_host
                .confirm_rename(connection.connection_id, &params.access)
                .map_err(|error| {
                    RpcError::with_details(
                        -32044,
                        AppServerErrorName::FileSystemPermissionDenied,
                        error.to_string(),
                    )
                })?;
            result(&())
        }
        FilesystemSyntaxSyncMethod::ArtifactClaimWrite => server
            .artifact_catalog_processor
            .claim_write(connection, &request.params),
        FilesystemSyntaxSyncMethod::ArtifactReleaseWrite => server
            .artifact_catalog_processor
            .release_write(connection, &request.params),
        FilesystemSyntaxSyncMethod::ArtifactCatalogRemoveDocument => server
            .artifact_catalog_processor
            .remove_document(connection.authority, &request.params, &server.updates),
        FilesystemSyntaxSyncMethod::FsCancelBinaryRead => server
            .fs_processor()
            .fs_cancel_binary_read(connection, &request.params),
        FilesystemSyntaxSyncMethod::DiffCompute => {
            server.diff_processor.diff_compute(&request.params)
        }
        FilesystemSyntaxSyncMethod::SyntaxOpen => server
            .syntax_processor
            .syntax_open(connection, &request.params),
        FilesystemSyntaxSyncMethod::SyntaxOpenShared => server
            .syntax_processor
            .syntax_open_shared(connection, &request.params),
        FilesystemSyntaxSyncMethod::SyntaxQuery => {
            {
                let query = || {
                    server.syntax_processor.syntax_query_at(
                        connection,
                        &request.params,
                        cancellation,
                        timing,
                    )
                };
                // A cold structure traversal can occupy a runtime thread for
                // hundreds of milliseconds. Let Tokio service input meanwhile.
                if request.params.get("kind").and_then(Value::as_str) == Some("facts")
                    && tokio::runtime::Handle::current().runtime_flavor()
                        == tokio::runtime::RuntimeFlavor::MultiThread
                {
                    tokio::task::block_in_place(query)
                } else {
                    query()
                }
            }
        }
        FilesystemSyntaxSyncMethod::SyntaxCancel => server
            .syntax_processor
            .syntax_cancel(connection, &request.params),
        FilesystemSyntaxSyncMethod::SyntaxUpdate => server
            .syntax_processor
            .syntax_update(connection, &request.params),
        FilesystemSyntaxSyncMethod::SyntaxAnalyze => server
            .syntax_processor
            .syntax_analyze(connection, &request.params),
        FilesystemSyntaxSyncMethod::SyntaxSelectionRanges => server
            .syntax_processor
            .syntax_selection_ranges(connection, &request.params),
        FilesystemSyntaxSyncMethod::SyntaxClose => server
            .syntax_processor
            .syntax_close(connection, &request.params),
        FilesystemSyntaxSyncMethod::FsCancelElevatedWrite => server
            .fs_processor()
            .fs_cancel_elevated_write(connection, &request.params),
        FilesystemSyntaxSyncMethod::FsUploadWrite => server
            .fs_processor()
            .fs_upload_write(connection, &request.params),
        FilesystemSyntaxSyncMethod::FsUploadCancel => server
            .fs_processor()
            .fs_upload_cancel(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'f, 'r>(
    server: &'f AppServer,
    method: FilesystemSyntaxAsyncMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
) -> Result<Reply<'r>, RpcError>
where
    'r: 'f,
{
    match method {
        FilesystemSyntaxAsyncMethod::FsGetMetadata => {
            server.fs_processor().fs_get_metadata(&request.params).await
        }
        FilesystemSyntaxAsyncMethod::FsResolvePath => {
            server.fs_processor().fs_resolve_path(&request.params).await
        }
        FilesystemSyntaxAsyncMethod::FsReadPathCaseSensitivity => {
            server
                .fs_processor()
                .fs_read_path_case_sensitivity(&request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsReadDirectory => {
            server
                .fs_processor()
                .fs_read_directory(&request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsReadFile => {
            server
                .fs_processor()
                .fs_read_file(connection.connection_id, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::ArtifactArchive => {
            server
                .artifact_catalog_processor
                .archive(connection, &request.params, &server.resources, cancellation)
                .await
        }
        FilesystemSyntaxAsyncMethod::CanvasGrant => {
            let canvas = server.canvas.as_ref().ok_or_else(|| {
                RpcError::new(-32002, AppServerErrorName::ArtifactCatalogUnavailable)
            })?;
            canvas.grant(connection, decode(&request.params)?).await?;
            result(&())
        }
        FilesystemSyntaxAsyncMethod::ArtifactCatalogRegister => {
            server
                .artifact_catalog_processor
                .register(connection.authority, &request.params, &server.updates)
                .await
        }
        FilesystemSyntaxAsyncMethod::ArtifactCatalogList => {
            connection
                .artifact_reads
                .read(read_batch, &request.params, async || {
                    server
                        .artifact_catalog_processor
                        .list(connection.authority, &request.params)
                        .await
                })
                .await
        }
        FilesystemSyntaxAsyncMethod::BackupWorkspaces => {
            server
                .backup_processor
                .workspaces(connection.authority, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::BackupList => {
            server
                .backup_processor
                .list(connection.authority, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::BackupListPage => {
            server
                .backup_processor
                .list_page(connection.authority, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::BackupRead => {
            server
                .backup_processor
                .read(connection.authority, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::BackupWrite => {
            server
                .backup_processor
                .write(connection.authority, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::BackupMove => {
            server
                .backup_processor
                .move_records(connection.authority, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::BackupDiscard => {
            server
                .backup_processor
                .discard(connection.authority, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsReadBinaryFile => {
            server
                .fs_processor()
                .fs_read_binary_file(connection, &request.params, cancellation)
                .await
        }
        FilesystemSyntaxAsyncMethod::IdeRequest => {
            server
                .ide_processor()
                .ide_request(connection, &request.params, cancellation)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsWriteFile => {
            server
                .fs_processor()
                .fs_write_file(connection, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsWriteFileElevated => {
            server
                .fs_processor()
                .fs_write_file_elevated(connection, &request.params, cancellation)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsWriteBinaryFile => {
            server
                .fs_processor()
                .fs_write_binary_file(connection, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsUploadStart => {
            server
                .fs_processor()
                .fs_upload_start(connection, &request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsUploadFinish => {
            server
                .fs_processor()
                .fs_upload_finish(connection, &request.params, cancellation)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsCreateFile => {
            server.fs_processor().fs_create_file(&request.params).await
        }
        FilesystemSyntaxAsyncMethod::FsCreateDirectory => {
            server
                .fs_processor()
                .fs_create_directory(&request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsCopy => server.fs_processor().fs_copy(&request.params).await,
        FilesystemSyntaxAsyncMethod::FsPasteSystemFiles => {
            server
                .fs_processor()
                .fs_paste_system_files(&request.params)
                .await
        }
        FilesystemSyntaxAsyncMethod::FsRename => {
            server.fs_processor().fs_rename(&request.params).await
        }
        FilesystemSyntaxAsyncMethod::FsDelete => {
            server.fs_processor().fs_delete(&request.params).await
        }
        FilesystemSyntaxAsyncMethod::FsDeleteFileIfUnchanged => {
            server
                .fs_processor()
                .fs_delete_file_if_unchanged(&request.params)
                .await
        }
    }
    .map(Reply::Value)
}

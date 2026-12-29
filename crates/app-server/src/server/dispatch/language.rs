use super::super::AppServer;
use super::super::ConnectionState;
use super::super::RpcError;
use super::super::request_dispatch::Reply;
use super::DispatchFuture;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

pub(super) enum LanguageMethod {
    Sync(LanguageSyncMethod),
    Async(LanguageAsyncMethod),
}

pub(super) enum LanguageSyncMethod {
    LanguageCancel,
}

pub(super) enum LanguageAsyncMethod {
    LanguageSynchronize,
    LanguageSynchronizeEdits,
    LanguageSave,
    LanguageClose,
    LanguageHover,
    LanguageCompletions,
    LanguageResolveCompletion,
    LanguageExecuteCommand,
    LanguageDocumentDiagnostics,
    LanguageDirectoryDiagnostics,
    LanguageDocumentFormatting,
    LanguageRangeFormatting,
    LanguageOnTypeFormatting,
    LanguageSignatureHelp,
    LanguageInlayHints,
    LanguageLinkedEditingRanges,
    LanguageSemanticTokens,
    LanguageDocumentSymbols,
    LanguageCodeLenses,
    LanguageResolveCodeLens,
    LanguageDocumentLinks,
    LanguageResolveDocumentLink,
    LanguageDocumentColors,
    LanguageColorPresentations,
    LanguageFoldingRanges,
    LanguageLocations,
    LanguageHierarchy,
    LanguageDirectorySymbols,
    LanguagePrepareRename,
    LanguageRename,
    LanguageCodeActions,
    LanguageResolveCodeAction,
}

#[inline(never)]
pub(super) fn dispatch<'f, 'r>(
    server: &'f AppServer,
    method: LanguageMethod,
    connection: &'f mut ConnectionState,
    request: &'f JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
) -> DispatchFuture<'f, 'r>
where
    'r: 'f,
{
    match method {
        LanguageMethod::Sync(method) => {
            DispatchFuture::ready(dispatch_sync(server, method, connection, request))
        }
        LanguageMethod::Async(method) => DispatchFuture::Pending(Box::pin(dispatch_async(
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
    method: LanguageSyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
) -> Result<Value, RpcError> {
    match method {
        LanguageSyncMethod::LanguageCancel => server
            .language_processor(connection.connection_id)
            .language_cancel(connection, &request.params),
    }
}

#[inline(never)]
async fn dispatch_async<'r>(
    server: &AppServer,
    method: LanguageAsyncMethod,
    connection: &mut ConnectionState,
    request: &JsonRpcRequest<Value>,
    cancellation: &CancellationToken,
) -> Result<Reply<'r>, RpcError> {
    match method {
        LanguageAsyncMethod::LanguageSynchronize => {
            server
                .language_processor(connection.connection_id)
                .language_synchronize(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageSynchronizeEdits => {
            server
                .language_processor(connection.connection_id)
                .language_synchronize_edits(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageSave => {
            server
                .language_processor(connection.connection_id)
                .language_save(&request.params)
                .await
        }
        LanguageAsyncMethod::LanguageClose => {
            server
                .language_processor(connection.connection_id)
                .language_close(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageHover => {
            server
                .language_processor(connection.connection_id)
                .language_hover(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageCompletions => {
            server
                .language_processor(connection.connection_id)
                .language_completions(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageResolveCompletion => {
            server
                .language_processor(connection.connection_id)
                .language_resolve_completion(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageExecuteCommand => {
            server
                .language_processor(connection.connection_id)
                .language_execute_command(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageDocumentDiagnostics => {
            server
                .language_processor(connection.connection_id)
                .language_document_diagnostics(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageDirectoryDiagnostics => {
            server
                .language_processor(connection.connection_id)
                .language_directory_diagnostics(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageDocumentFormatting => {
            server
                .language_processor(connection.connection_id)
                .language_document_formatting(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageRangeFormatting => {
            server
                .language_processor(connection.connection_id)
                .language_range_formatting(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageOnTypeFormatting => {
            server
                .language_processor(connection.connection_id)
                .language_on_type_formatting(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageSignatureHelp => {
            server
                .language_processor(connection.connection_id)
                .language_signature_help(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageInlayHints => {
            server
                .language_processor(connection.connection_id)
                .language_inlay_hints(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageLinkedEditingRanges => {
            server
                .language_processor(connection.connection_id)
                .language_linked_editing_ranges(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageSemanticTokens => {
            server
                .language_processor(connection.connection_id)
                .language_semantic_tokens(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageDocumentSymbols => {
            server
                .language_document_processor(connection.connection_id)
                .language_document_symbols(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageCodeLenses => {
            server
                .language_document_processor(connection.connection_id)
                .language_code_lenses(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageResolveCodeLens => {
            server
                .language_document_processor(connection.connection_id)
                .language_resolve_code_lens(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageDocumentLinks => {
            server
                .language_document_processor(connection.connection_id)
                .language_document_links(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageResolveDocumentLink => {
            server
                .language_document_processor(connection.connection_id)
                .language_resolve_document_link(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageDocumentColors => {
            server
                .language_document_processor(connection.connection_id)
                .language_document_colors(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageColorPresentations => {
            server
                .language_document_processor(connection.connection_id)
                .language_color_presentations(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageFoldingRanges => {
            server
                .language_document_processor(connection.connection_id)
                .language_folding_ranges(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageLocations => {
            server
                .language_processor(connection.connection_id)
                .language_locations(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageHierarchy => {
            server
                .language_processor(connection.connection_id)
                .language_hierarchy(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageDirectorySymbols => {
            server
                .language_processor(connection.connection_id)
                .language_directory_symbols(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguagePrepareRename => {
            server
                .language_processor(connection.connection_id)
                .language_prepare_rename(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageRename => {
            server
                .language_processor(connection.connection_id)
                .language_rename(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageCodeActions => {
            server
                .language_processor(connection.connection_id)
                .language_code_actions(&request.params, cancellation)
                .await
        }
        LanguageAsyncMethod::LanguageResolveCodeAction => {
            server
                .language_processor(connection.connection_id)
                .language_resolve_code_action(&request.params, cancellation)
                .await
        }
    }
    .map(Reply::Value)
}

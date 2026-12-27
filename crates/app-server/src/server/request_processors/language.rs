use std::collections::HashMap;
use std::path::Path;

use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::fs::FsDeleteMode;
use ash_app_server_protocol::protocol::fs::FsExistingTargetBehavior;
use ash_app_server_protocol::protocol::fs::FsMissingTargetBehavior;
use ash_app_server_protocol::protocol::language::LanguageCancelParams;
use ash_app_server_protocol::protocol::language::LanguageCancelResult;
use ash_app_server_protocol::protocol::language::LanguageCloseParams;
use ash_app_server_protocol::protocol::language::LanguageCodeActionDiagnosticDto;
use ash_app_server_protocol::protocol::language::LanguageCodeActionDto;
use ash_app_server_protocol::protocol::language::LanguageCodeActionsParams;
use ash_app_server_protocol::protocol::language::LanguageCodeActionsResult;
use ash_app_server_protocol::protocol::language::LanguageCompletionDetailsResult;
use ash_app_server_protocol::protocol::language::LanguageCompletionInsertTextFormatDto;
use ash_app_server_protocol::protocol::language::LanguageCompletionItemDto;
use ash_app_server_protocol::protocol::language::LanguageCompletionItemKindDto;
use ash_app_server_protocol::protocol::language::LanguageCompletionTriggerKindDto;
use ash_app_server_protocol::protocol::language::LanguageCompletionsParams;
use ash_app_server_protocol::protocol::language::LanguageCompletionsResult;
use ash_app_server_protocol::protocol::language::LanguageDiagnosticReportKindDto;
use ash_app_server_protocol::protocol::language::LanguageDiagnosticSeverityDto;
use ash_app_server_protocol::protocol::language::LanguageDirectoryDiagnosticSnapshotDto;
use ash_app_server_protocol::protocol::language::LanguageDirectoryDiagnosticsParams;
use ash_app_server_protocol::protocol::language::LanguageDirectoryDiagnosticsResult;
use ash_app_server_protocol::protocol::language::LanguageDirectoryEditDto;
use ash_app_server_protocol::protocol::language::LanguageDirectoryEditEntryDto;
use ash_app_server_protocol::protocol::language::LanguageDirectorySymbolDto;
use ash_app_server_protocol::protocol::language::LanguageDirectorySymbolsParams;
use ash_app_server_protocol::protocol::language::LanguageDirectorySymbolsResult;
use ash_app_server_protocol::protocol::language::LanguageDocumentDiagnosticsParams;
use ash_app_server_protocol::protocol::language::LanguageDocumentDiagnosticsResult;
use ash_app_server_protocol::protocol::language::LanguageDocumentFormattingParams;
use ash_app_server_protocol::protocol::language::LanguageExecuteCommandParams;
use ash_app_server_protocol::protocol::language::LanguageFormattingOptionsDto;
use ash_app_server_protocol::protocol::language::LanguageFormattingResult;
use ash_app_server_protocol::protocol::language::LanguageHierarchyEntryDto;
use ash_app_server_protocol::protocol::language::LanguageHierarchyItemDto;
use ash_app_server_protocol::protocol::language::LanguageHierarchyKindDto;
use ash_app_server_protocol::protocol::language::LanguageHierarchyParams;
use ash_app_server_protocol::protocol::language::LanguageHierarchyResultDto;
use ash_app_server_protocol::protocol::language::LanguageHoverContentFormatDto;
use ash_app_server_protocol::protocol::language::LanguageHoverParams;
use ash_app_server_protocol::protocol::language::LanguageHoverResult;
use ash_app_server_protocol::protocol::language::LanguageInlayHintDto;
use ash_app_server_protocol::protocol::language::LanguageInlayHintKindDto;
use ash_app_server_protocol::protocol::language::LanguageInlayHintsParams;
use ash_app_server_protocol::protocol::language::LanguageInlayHintsResult;
use ash_app_server_protocol::protocol::language::LanguageLinkedEditingRangesParams;
use ash_app_server_protocol::protocol::language::LanguageLinkedEditingRangesResult;
use ash_app_server_protocol::protocol::language::LanguageLocationDto;
use ash_app_server_protocol::protocol::language::LanguageLocationKindDto;
use ash_app_server_protocol::protocol::language::LanguageLocationsParams;
use ash_app_server_protocol::protocol::language::LanguageLocationsResult;
use ash_app_server_protocol::protocol::language::LanguageOnTypeFormattingParams;
use ash_app_server_protocol::protocol::language::LanguageOperationParams;
use ash_app_server_protocol::protocol::language::LanguageParameterInformationDto;
use ash_app_server_protocol::protocol::language::LanguagePositionDto;
use ash_app_server_protocol::protocol::language::LanguagePrepareRenameParams;
use ash_app_server_protocol::protocol::language::LanguagePrepareRenameResult;
use ash_app_server_protocol::protocol::language::LanguageRangeDto;
use ash_app_server_protocol::protocol::language::LanguageRangeFormattingParams;
use ash_app_server_protocol::protocol::language::LanguageRenameParams;
use ash_app_server_protocol::protocol::language::LanguageRenamePreparationDto;
use ash_app_server_protocol::protocol::language::LanguageResolveCodeActionParams;
use ash_app_server_protocol::protocol::language::LanguageResolveCompletionParams;
use ash_app_server_protocol::protocol::language::LanguageSemanticTokenDto;
use ash_app_server_protocol::protocol::language::LanguageSemanticTokensParams;
use ash_app_server_protocol::protocol::language::LanguageSemanticTokensResult;
use ash_app_server_protocol::protocol::language::LanguageServerControlActionDto;
use ash_app_server_protocol::protocol::language::LanguageServerControlParams;
use ash_app_server_protocol::protocol::language::LanguageServerDescriptorDto;
use ash_app_server_protocol::protocol::language::LanguageServerInventoryScope;
use ash_app_server_protocol::protocol::language::LanguageServersParams;
use ash_app_server_protocol::protocol::language::LanguageServersResult;
use ash_app_server_protocol::protocol::language::LanguageSignatureHelpParams;
use ash_app_server_protocol::protocol::language::LanguageSignatureHelpResult;
use ash_app_server_protocol::protocol::language::LanguageSignatureHelpTriggerKindDto;
use ash_app_server_protocol::protocol::language::LanguageSignatureInformationDto;
use ash_app_server_protocol::protocol::language::LanguageSynchronizeParams;
use ash_app_server_protocol::protocol::language::LanguageTextDocumentEditDto;
use ash_app_server_protocol::protocol::language::LanguageTextEditDto;
use ash_async_utils::CancellationToken;
use ash_lsp_manager::DocumentCoordinates;
use ash_lsp_manager::LanguageCodeAction;
use ash_lsp_manager::LanguageCommand;
use ash_lsp_manager::LanguageCompletionInsertTextFormat;
use ash_lsp_manager::LanguageCompletionItem;
use ash_lsp_manager::LanguageCompletionItemKind;
use ash_lsp_manager::LanguageCompletionTrigger;
use ash_lsp_manager::LanguageDeleteMode;
use ash_lsp_manager::LanguageDiagnostic;
use ash_lsp_manager::LanguageDiagnosticSeverity;
use ash_lsp_manager::LanguageDocumentPosition;
use ash_lsp_manager::LanguageDocumentRevision;
use ash_lsp_manager::LanguageEdit;
use ash_lsp_manager::LanguageEditEntry;
use ash_lsp_manager::LanguageExistingTargetBehavior;
use ash_lsp_manager::LanguageFormattingOptions;
use ash_lsp_manager::LanguageHierarchyEntry;
use ash_lsp_manager::LanguageHierarchyItem;
use ash_lsp_manager::LanguageHoverContent;
use ash_lsp_manager::LanguageInlayHintKind;
use ash_lsp_manager::LanguageLocationPosition;
use ash_lsp_manager::LanguageLocationRange;
use ash_lsp_manager::LanguageLocationTarget;
use ash_lsp_manager::LanguageMissingTargetBehavior;
use ash_lsp_manager::LanguagePositionEncoding;
use ash_lsp_manager::LanguagePulledDiagnosticReport;
use ash_lsp_manager::LanguageSignatureHelpTrigger;
use ash_lsp_manager::LanguageTextRange;
use ash_lsp_manager::LspDocumentSnapshot;
use ash_lsp_manager::LspManagerRequestResult;
use serde_json::Value;

use super::RpcError;
use super::decode;
use super::language_runtime::LanguageDocumentSnapshots;
use super::result;
use language_text::target_text;

#[path = "language_text.rs"]
mod language_text;

enum FormattingRequest {
    Document,
    Range(LanguageTextRange),
    OnType {
        position: LanguageDocumentPosition,
        character: String,
    },
}

pub(super) fn diagnostic_to_dto(
    coordinates: &mut DocumentCoordinates<'_>,
    diagnostic: LanguageDiagnostic,
) -> Option<ash_app_server_protocol::protocol::language::LanguageCodeActionDiagnosticDto> {
    Some(
        ash_app_server_protocol::protocol::language::LanguageCodeActionDiagnosticDto {
            range: indexed_range_to_utf16(coordinates, diagnostic.range.byte_range())?,
            severity: diagnostic_severity_to_dto(diagnostic.severity),
            message: diagnostic.message,
            code: diagnostic.code.map(Value::String),
            source: diagnostic.source,
        },
    )
}

fn diagnostic_severity_to_dto(
    severity: LanguageDiagnosticSeverity,
) -> LanguageDiagnosticSeverityDto {
    match severity {
        LanguageDiagnosticSeverity::Error => LanguageDiagnosticSeverityDto::Error,
        LanguageDiagnosticSeverity::Warning => LanguageDiagnosticSeverityDto::Warning,
        LanguageDiagnosticSeverity::Information => LanguageDiagnosticSeverityDto::Information,
        LanguageDiagnosticSeverity::Hint => LanguageDiagnosticSeverityDto::Hint,
    }
}

/// Coordinates the existing owners needed by the language adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait LanguageRequestProcessorContext: Send + Sync {
    async fn file_system_service_for(
        &self,
        dir_id: Option<&str>,
    ) -> Result<std::sync::Arc<dyn ash_file_system::FileSystem>, super::RpcError>;
    async fn language_dir_root_for(
        &self,
        dir_id: Option<&str>,
        session_directory: Option<
            &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        >,
    ) -> Result<ash_file_access::Dir, super::RpcError>;
}

pub(super) struct LanguageRequestProcessor<'ctx, C: LanguageRequestProcessorContext + ?Sized> {
    context: &'ctx C,
    connection_id: u64,
    config: &'ctx Option<super::Arc<super::ConfigStore>>,
    language: &'ctx super::Arc<super::Mutex<super::language_runtime::AppServerLanguageRuntime>>,
    extensions: &'ctx super::Mutex<super::ExtensionPackages>,
    editor_extension_policy: &'ctx Option<super::Arc<ash_core_plugins::EditorExtensionPolicy>>,
    request_cancellations: &'ctx super::RequestCancellationRegistry,
    request_scheduler: &'ctx super::RequestScheduler,
}

impl<'ctx, C: LanguageRequestProcessorContext + ?Sized> LanguageRequestProcessor<'ctx, C> {
    pub(super) fn new(
        context: &'ctx C,
        connection_id: u64,
        config: &'ctx Option<super::Arc<super::ConfigStore>>,
        language: &'ctx super::Arc<super::Mutex<super::language_runtime::AppServerLanguageRuntime>>,
        extensions: &'ctx super::Mutex<super::ExtensionPackages>,
        editor_extension_policy: &'ctx Option<super::Arc<ash_core_plugins::EditorExtensionPolicy>>,
        request_cancellations: &'ctx super::RequestCancellationRegistry,
        request_scheduler: &'ctx super::RequestScheduler,
    ) -> Self {
        Self {
            context,
            connection_id,
            config,
            language,
            extensions,
            editor_extension_policy,
            request_cancellations,
            request_scheduler,
        }
    }
}

impl<'ctx, C: LanguageRequestProcessorContext + ?Sized> LanguageRequestProcessor<'ctx, C> {
    pub(super) fn connection_closed(&self) {
        if let Ok(mut runtime) = self.language.lock() {
            runtime.close_connection(self.connection_id);
        }
    }

    async fn runtime(
        &self,
    ) -> Result<
        (
            super::language_runtime::LanguageRuntimeGuard,
            ash_config::ResolvedConfigSnapshot,
        ),
        RpcError,
    > {
        let store = self
            .config
            .as_ref()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        // Reconcile external edits without holding the registry lock. A newer
        // configuration may commit before this request acquires the registry.
        store
            .read_snapshot_async()
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let (pending, configuration) = {
            let snapshot = self
                .extensions
                .lock()
                .map_err(|_| language_error(AppServerErrorName::ServerOverloaded))?
                .list(ash_external_ext::packages::ExtensionPackagesReload::Cached);
            let mut runtime = self
                .language
                .lock()
                .map_err(|_| language_error(AppServerErrorName::ServerOverloaded))?;
            let configuration = store.committed_snapshot();
            runtime.reconcile_configuration(&configuration.values.language_servers);
            runtime
                .reconcile_extensions(&snapshot, self.editor_extension_policy.as_deref())
                .map_err(|error| {
                    log::error!("language extension discovery failed: {error}");
                    language_error(AppServerErrorName::LanguageServiceUnavailable)
                })?;
            (
                super::language_runtime::LanguageRuntimeGuard::acquire(runtime, self.connection_id),
                configuration,
            )
        };
        Ok((pending.await, configuration))
    }

    pub(super) fn language_cancel(
        &self,
        connection: &super::ConnectionState,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let params: LanguageCancelParams = decode(params)?;
        validate_operation_id(&params.operation_id)?;
        let status = self
            .request_cancellations
            .cancel_operation(connection.connection_id, params.operation_id);
        self.request_scheduler.cancel_waiting_requests();
        use super::request_serialization::RequestCancelStatus;
        use ash_app_server_protocol::protocol::language::LanguageCancelStatusDto;
        let status = match status {
            RequestCancelStatus::Requested => LanguageCancelStatusDto::Requested,
            RequestCancelStatus::AlreadyRequested => LanguageCancelStatusDto::AlreadyRequested,
            RequestCancelStatus::Completed => LanguageCancelStatusDto::Completed,
        };
        result(&LanguageCancelResult { status })
    }

    pub(super) async fn language_servers(&self, params: &Value) -> Result<Value, RpcError> {
        let params: LanguageServersParams = decode(params)?;
        if params.inventory == Some(LanguageServerInventoryScope::Profile) {
            if params.dir_id.is_some()
                || params.session_directory.is_some()
                || params.settings.is_some()
            {
                return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
            }
            let (runtime, snapshot) = self.runtime().await?;
            return result(&LanguageServersResult {
                servers: Vec::new(),
                inventory: Some(runtime.inventory(None, &snapshot.values.language_servers)),
            });
        }
        if let Some(settings) = &params.settings
            && (settings.len() > 128
                || settings.keys().any(|key| key.is_empty() || key.len() > 256)
                || serde_json::to_vec(settings).map_or(true, |value| value.len() > 256 * 1024))
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let dir = self
            .context
            .language_dir_root_for(params.dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let (mut runtime, snapshot) = self.runtime().await?;
        let inventory = params.inventory.map(|_| {
            runtime.inventory(
                Some(dir.canonical_path()),
                &snapshot.values.language_servers,
            )
        });
        if !runtime.directory_enabled(dir.canonical_path(), &snapshot.values.language_servers) {
            return result(&LanguageServersResult {
                inventory,
                servers: Vec::new(),
            });
        }
        if let Some(settings) = params.settings {
            runtime.configure_workspace_settings(dir.canonical_path(), settings);
        }
        let definitions = runtime
            .definitions(dir.canonical_path(), &snapshot.values.language_servers)
            .map_err(|_| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let states = runtime.server_states(dir.canonical_path());
        let mut servers: Vec<_> = definitions
            .iter()
            .map(|definition| LanguageServerDescriptorDto {
                id: definition.name().as_str().to_owned(),
                language_ids: definition.language_ids().map(str::to_owned).collect(),
                state: states
                    .get(definition.name().as_str())
                    .map(super::language_runtime::language_server_state_to_dto),
            })
            .collect();
        servers.extend(
            runtime
                .acquisitions(
                    &runtime.project_configuration(
                        dir.canonical_path(),
                        &snapshot.values.language_servers,
                    ),
                )
                .map(|server| LanguageServerDescriptorDto {
                    id: server.id.clone(),
                    language_ids: server.languages.clone(),
                    state: states
                        .get(&server.id)
                        .map(super::language_runtime::language_server_state_to_dto),
                }),
        );
        servers.sort_by(|left, right| left.id.cmp(&right.id));
        servers.dedup_by(|left, right| left.id == right.id);
        result(&LanguageServersResult { servers, inventory })
    }

    pub(super) async fn language_server_control(&self, params: &Value) -> Result<Value, RpcError> {
        let params: LanguageServerControlParams = decode(params)?;
        if params
            .server_id
            .as_ref()
            .is_some_and(|id| id.is_empty() || id.len() > 128)
        {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let dir = self
            .context
            .language_dir_root_for(params.dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let (mut runtime, snapshot) = self.runtime().await?;
        if !runtime.directory_enabled(dir.canonical_path(), &snapshot.values.language_servers) {
            return result(&());
        }
        let definitions = runtime
            .definitions(dir.canonical_path(), &snapshot.values.language_servers)
            .map_err(|_| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let languages: std::collections::BTreeMap<_, _> = definitions
            .iter()
            .map(|definition| {
                (
                    definition.name().as_str().to_owned(),
                    definition
                        .language_ids()
                        .next()
                        .unwrap_or_default()
                        .to_owned(),
                )
            })
            .chain(
                runtime
                    .acquisitions(&runtime.project_configuration(
                        dir.canonical_path(),
                        &snapshot.values.language_servers,
                    ))
                    .map(|server| (server.id.clone(), server.languages[0].clone())),
            )
            .collect();
        let target = params
            .server_id
            .as_ref()
            .map(|id| {
                languages
                    .get(id)
                    .map(|language| (id.as_str(), language.as_str()))
                    .ok_or_else(|| RpcError::new(-32602, AppServerErrorName::InvalidParams))
            })
            .transpose()?;
        let action = match params.action {
            LanguageServerControlActionDto::Restart => {
                ash_lsp_manager::LanguageServerControl::Restart
            }
            LanguageServerControlActionDto::Stop => ash_lsp_manager::LanguageServerControl::Stop,
            LanguageServerControlActionDto::Resume => {
                ash_lsp_manager::LanguageServerControl::Resume
            }
            LanguageServerControlActionDto::Suspend => {
                ash_lsp_manager::LanguageServerControl::Suspend
            }
        };
        runtime
            .control_servers(
                dir.canonical_path(),
                params.dir_id.as_deref(),
                snapshot.generation.get(),
                &snapshot.values.language_servers,
                target,
                action,
            )
            .await
            .map_err(|error| {
                log::error!("language server control failed: {error}");
                language_error(AppServerErrorName::LanguageRequestFailed)
            })?;
        result(&())
    }

    pub(super) async fn language_synchronize(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageSynchronizeParams = decode(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let _runtime = self
            .prepare_document_runtime_for(
                &dir,
                &source_path,
                &params.document,
                cancellation,
                super::language_runtime::LanguageDocumentPurpose::Synchronization,
            )
            .await?;
        result(&())
    }

    pub(super) async fn language_synchronize_edits(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        use ash_app_server_protocol::protocol::language::{
            LanguageSynchronizeEditsParams, LanguageSynchronizeEditsResult,
        };
        let params: LanguageSynchronizeEditsParams = decode(params)?;
        if params.revision <= params.base_revision || !(1..=256).contains(&params.edits.len()) {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        language_text::validate_edit_size(&params.edits)?;
        let dir = self
            .context
            .language_dir_root_for(params.dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let source_path = dir
            .resolve_existing(&params.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let (mut runtime, snapshot) = self.runtime().await?;
        if cancellation.is_cancelled() {
            return Err(language_error(AppServerErrorName::RequestCancelled));
        }
        // The connection guard serializes lookup, validation and publication.
        // Never reconstruct a missing dirty baseline from the file on disk.
        let base = runtime.synchronized_document(dir.canonical_path(), &source_path);
        let Some(base) = base.filter(|base| {
            base.revision().value() == params.base_revision
                && base.language_id() == ash_language::canonical_language_id(&params.language_id)
        }) else {
            return result(&LanguageSynchronizeEditsResult { applied: false });
        };
        let Some(document) = language_text::apply_document_edits(
            &base,
            LanguageDocumentRevision::new(params.revision),
            params.edits,
        ) else {
            return result(&LanguageSynchronizeEditsResult { applied: false });
        };
        runtime
            .synchronize_document(
                dir.canonical_path(),
                params.dir_id.as_deref(),
                snapshot.generation.get(),
                &snapshot.values.language_servers,
                &params.path,
                document,
                super::language_runtime::LanguageDocumentPurpose::Synchronization,
            )
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        result(&LanguageSynchronizeEditsResult { applied: true })
    }

    pub(super) async fn language_save(&self, params: &Value) -> Result<Value, RpcError> {
        let params: ash_app_server_protocol::protocol::language::LanguageSaveParams =
            decode(params)?;
        language_text::validate_text_size(params.text.len())?;
        let dir = self
            .context
            .language_dir_root_for(params.dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let path = dir
            .resolve_existing(&params.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        self.runtime()
            .await?
            .0
            .save_document(dir.canonical_path(), &path, params.text)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        result(&())
    }

    pub(super) async fn language_close(
        &self,
        params: &Value,
        _cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageCloseParams = decode(params)?;
        let dir = self
            .context
            .language_dir_root_for(params.dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let source_path = dir
            .resolve_for_write(&params.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        self.runtime()
            .await?
            .0
            .close_document(dir.canonical_path(), &source_path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        result(&())
    }

    pub(super) async fn language_document_diagnostics(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageDocumentDiagnosticsParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, &params.document, cancellation)
            .await?;
        let request_id = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?
            .request_document_diagnostics(&source_path, revision)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let (kind, diagnostics) = match runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?
        {
            LspManagerRequestResult::PulledDiagnostics(result) => match result.report {
                LanguagePulledDiagnosticReport::Full(diagnostics) => {
                    (LanguageDiagnosticReportKindDto::Full, diagnostics)
                }
                LanguagePulledDiagnosticReport::Unchanged => {
                    (LanguageDiagnosticReportKindDto::Unchanged, Vec::new())
                }
            },
            LspManagerRequestResult::RequestFailed { .. } => {
                return Err(language_error(AppServerErrorName::LanguageRequestFailed));
            }
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let mut coordinates = DocumentCoordinates::new(&params.document.text);
        result(&LanguageDocumentDiagnosticsResult {
            revision: params.document.revision,
            kind,
            diagnostics: diagnostics
                .into_iter()
                .filter_map(|diagnostic| diagnostic_to_dto(&mut coordinates, diagnostic))
                .collect(),
        })
    }

    pub(super) async fn language_directory_diagnostics(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageDirectoryDiagnosticsParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(params.dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let language_id = ash_language::canonical_language_id(&params.language_id);
        let (mut runtime, _) = self.runtime().await?;
        let Some(request_id) = runtime
            .request_workspace_diagnostics(dir.canonical_path(), language_id)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?
        else {
            return result(&LanguageDirectoryDiagnosticsResult {
                supported: false,
                snapshots: Vec::new(),
            });
        };
        let documents = runtime.document_snapshots();
        let response = match runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?
        {
            LspManagerRequestResult::DirectoryDiagnostics(response) => response,
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        if !response.supported {
            return result(&LanguageDirectoryDiagnosticsResult {
                supported: false,
                snapshots: Vec::new(),
            });
        }
        let file_system = self
            .context
            .file_system_service_for(params.dir_id.as_deref())
            .await?;
        let mut grouped = std::collections::BTreeMap::new();
        for diagnostic in response.diagnostics {
            let Some(relative) = dir
                .strip_canonical_prefix(&diagnostic.path)
                .ok()
                .map(Path::to_path_buf)
            else {
                continue;
            };
            let Some(text) = target_text(
                &documents,
                file_system.as_ref(),
                &diagnostic.path,
                &relative,
            ) else {
                continue;
            };
            let Some(range) = utf16_range(&text, diagnostic.range, diagnostic.encoding) else {
                continue;
            };
            grouped.entry(relative).or_insert_with(Vec::new).push(
                LanguageCodeActionDiagnosticDto {
                    range,
                    severity: diagnostic_severity_to_dto(diagnostic.severity),
                    message: diagnostic.message,
                    code: diagnostic.code.map(Value::String),
                    source: diagnostic.source,
                },
            );
        }
        result(&LanguageDirectoryDiagnosticsResult {
            supported: true,
            snapshots: grouped
                .into_iter()
                .map(
                    |(path, diagnostics)| LanguageDirectoryDiagnosticSnapshotDto {
                        path,
                        diagnostics,
                    },
                )
                .collect(),
        })
    }

    async fn prepare_position_request(
        &self,
        document: &ash_app_server_protocol::protocol::language::LanguageDocumentDto,
        position: LanguagePositionDto,
        cancellation: &CancellationToken,
    ) -> Result<
        (
            ash_file_access::Dir,
            std::path::PathBuf,
            LanguageDocumentRevision,
            LanguageDocumentPosition,
            super::language_runtime::LanguageRuntimeGuard,
        ),
        RpcError,
    > {
        let dir = self
            .context
            .language_dir_root_for(
                document.dir_id.as_deref(),
                document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(document.revision);
        let position = utf8_position(&document.text, position)
            .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, document, cancellation)
            .await?;
        Ok((dir, source_path, revision, position, runtime))
    }

    pub(super) async fn prepare_document_runtime(
        &self,
        dir: &ash_file_access::Dir,
        source_path: &Path,
        document: &ash_app_server_protocol::protocol::language::LanguageDocumentDto,
        cancellation: &CancellationToken,
    ) -> Result<super::language_runtime::LanguageRuntimeGuard, RpcError> {
        self.prepare_document_runtime_for(
            dir,
            source_path,
            document,
            cancellation,
            super::language_runtime::LanguageDocumentPurpose::SemanticRequest,
        )
        .await
    }

    async fn prepare_document_runtime_for(
        &self,
        dir: &ash_file_access::Dir,
        source_path: &Path,
        document: &ash_app_server_protocol::protocol::language::LanguageDocumentDto,
        cancellation: &CancellationToken,
        purpose: super::language_runtime::LanguageDocumentPurpose,
    ) -> Result<super::language_runtime::LanguageRuntimeGuard, RpcError> {
        if cancellation.is_cancelled() {
            return Err(language_error(AppServerErrorName::RequestCancelled));
        }
        let revision = LanguageDocumentRevision::new(document.revision);
        let service_document = LspDocumentSnapshot::new(
            source_path,
            ash_language::canonical_language_id(&document.language_id),
            revision,
            &document.text,
        )
        .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let (mut runtime, snapshot) = self.runtime().await?;
        runtime
            .synchronize_document(
                dir.canonical_path(),
                document.dir_id.as_deref(),
                snapshot.generation.get(),
                &snapshot.values.language_servers,
                &document.path,
                service_document,
                purpose,
            )
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        Ok(runtime)
    }

    pub(super) async fn language_hover(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageHoverParams = decode_language_operation(params)?;
        let (_, source_path, revision, position, runtime) = self
            .prepare_position_request(&params.document, params.position, cancellation)
            .await?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_hover(&source_path, revision, position)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let (contents, content_format, range) = match event {
            LspManagerRequestResult::Hover(hover) => {
                let (contents, format) = match hover.contents {
                    LanguageHoverContent::PlainText(value) => {
                        (value, LanguageHoverContentFormatDto::PlainText)
                    }
                    LanguageHoverContent::Markdown(value) => {
                        (value, LanguageHoverContentFormatDto::Markdown)
                    }
                };
                let range = hover.range.and_then(|range| {
                    byte_range_to_utf16(&params.document.text, range.byte_range())
                });
                (Some(contents), Some(format), range)
            }
            LspManagerRequestResult::RequestFailed { .. } => (None, None, None),
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        result(&LanguageHoverResult {
            revision: params.document.revision,
            contents,
            content_format,
            range,
        })
    }

    pub(super) async fn language_resolve_completion(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageResolveCompletionParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, &params.document, cancellation)
            .await?;
        let request_id = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?
            .request_resolve_completion(&source_path, revision, params.provider_data)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let details = match runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?
        {
            LspManagerRequestResult::CompletionDetails(details) => details,
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        result(&LanguageCompletionDetailsResult {
            revision: details.revision.value(),
            detail: details.detail,
            documentation: details.documentation,
        })
    }

    pub(super) async fn language_execute_command(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageExecuteCommandParams = decode(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, &params.document, cancellation)
            .await?;
        let request_id = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?
            .request_execute_command(
                &source_path,
                revision,
                LanguageCommand {
                    id: params.command.id,
                    title: params.command.title,
                    arguments: params.command.arguments,
                },
            )
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        match runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?
        {
            LspManagerRequestResult::CommandResult(_) => result(&()),
            _ => Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        }
    }

    pub(super) async fn language_completions(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageCompletionsParams = decode_language_operation(params)?;
        let (_, source_path, revision, position, runtime) = self
            .prepare_position_request(&params.document, params.position, cancellation)
            .await?;
        let trigger = completion_trigger(params.trigger_kind, params.trigger_character.as_deref())?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_completions(&source_path, revision, position, trigger)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let completions = match event {
            LspManagerRequestResult::Completions(completions) => completions,
            LspManagerRequestResult::RequestFailed { .. } => {
                return result(&LanguageCompletionsResult {
                    revision: params.document.revision,
                    is_incomplete: false,
                    can_resolve: false,
                    items: Vec::new(),
                });
            }
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let items = completions
            .items
            .into_iter()
            .filter_map(|item| completion_item_to_dto(&params.document.text, item))
            .collect();
        result(&LanguageCompletionsResult {
            revision: params.document.revision,
            is_incomplete: completions.is_incomplete,
            can_resolve: completions.can_resolve,
            items,
        })
    }

    pub(super) async fn language_document_formatting(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageDocumentFormattingParams = decode_language_operation(params)?;
        self.language_formatting(
            &params.document,
            FormattingRequest::Document,
            params.options,
            cancellation,
        )
        .await
    }

    pub(super) async fn language_range_formatting(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageRangeFormattingParams = decode_language_operation(params)?;
        let range = utf8_byte_range(&params.document.text, params.range)
            .map(LanguageTextRange::new)
            .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?;
        self.language_formatting(
            &params.document,
            FormattingRequest::Range(range),
            params.options,
            cancellation,
        )
        .await
    }

    pub(super) async fn language_on_type_formatting(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageOnTypeFormattingParams = decode_language_operation(params)?;
        if params.character.chars().count() != 1 || params.character.contains('\0') {
            return Err(language_error(AppServerErrorName::LanguageRequestFailed));
        }
        let position = utf8_position(&params.document.text, params.position)
            .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?;
        self.language_formatting(
            &params.document,
            FormattingRequest::OnType {
                position,
                character: params.character,
            },
            params.options,
            cancellation,
        )
        .await
    }

    async fn language_formatting(
        &self,
        document: &ash_app_server_protocol::protocol::language::LanguageDocumentDto,
        request: FormattingRequest,
        options: LanguageFormattingOptionsDto,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let dir = self
            .context
            .language_dir_root_for(
                document.dir_id.as_deref(),
                document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(document.revision);
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, document, cancellation)
            .await?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let options = LanguageFormattingOptions {
            tab_size: options.tab_size,
            insert_spaces: options.insert_spaces,
            trim_trailing_whitespace: options.trim_trailing_whitespace,
        };
        let request_id = match request {
            FormattingRequest::Range(range) => {
                service.request_range_formatting(&source_path, revision, range, options)
            }
            FormattingRequest::Document => {
                service.request_document_formatting(&source_path, revision, options)
            }
            FormattingRequest::OnType {
                position,
                character,
            } => service.request_on_type_formatting(
                &source_path,
                revision,
                position,
                character,
                options,
            ),
        }
        .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let edits = match event {
            LspManagerRequestResult::FormattingEdits(result) => result.edits,
            LspManagerRequestResult::RequestFailed { .. } => Vec::new(),
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let mut coordinates = DocumentCoordinates::new(&document.text);
        let edits = edits
            .into_iter()
            .map(|edit| {
                Ok(LanguageTextEditDto {
                    range: indexed_range_to_utf16(&mut coordinates, edit.range.byte_range())
                        .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?,
                    new_text: edit.new_text,
                })
            })
            .collect::<Result<Vec<_>, RpcError>>()?;
        result(&LanguageFormattingResult {
            revision: document.revision,
            edits,
        })
    }

    pub(super) async fn language_signature_help(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageSignatureHelpParams = decode_language_operation(params)?;
        let (_, source_path, revision, position, runtime) = self
            .prepare_position_request(&params.document, params.position, cancellation)
            .await?;
        let trigger = match (params.trigger_kind, params.trigger_character) {
            (LanguageSignatureHelpTriggerKindDto::Invoke, None) => {
                LanguageSignatureHelpTrigger::Invoked
            }
            (LanguageSignatureHelpTriggerKindDto::ContentChange, None) => {
                LanguageSignatureHelpTrigger::ContentChange
            }
            (LanguageSignatureHelpTriggerKindDto::TriggerCharacter, Some(character))
                if completion_character(&character) =>
            {
                LanguageSignatureHelpTrigger::TriggerCharacter(character)
            }
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_signature_help(
                &source_path,
                revision,
                position,
                trigger,
                params.is_retrigger,
            )
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let help = match event {
            LspManagerRequestResult::SignatureHelp(help) => Some(help),
            LspManagerRequestResult::RequestFailed { .. } => None,
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let (signatures, active_signature) = help.map_or_else(
            || (Vec::new(), None),
            |help| {
                let signatures = help
                    .signatures
                    .into_iter()
                    .map(|signature| LanguageSignatureInformationDto {
                        label: signature.label,
                        documentation: signature.documentation,
                        parameters: signature
                            .parameters
                            .into_iter()
                            .map(|parameter| LanguageParameterInformationDto {
                                label: parameter.label,
                                documentation: parameter.documentation,
                            })
                            .collect(),
                        active_parameter: signature.active_parameter,
                    })
                    .collect();
                (signatures, help.active_signature)
            },
        );
        result(&LanguageSignatureHelpResult {
            revision: params.document.revision,
            signatures,
            active_signature,
        })
    }

    pub(super) async fn language_inlay_hints(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageInlayHintsParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let range = utf8_byte_range(&params.document.text, params.range)
            .map(LanguageTextRange::new)
            .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, &params.document, cancellation)
            .await?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_inlay_hints(&source_path, revision, range)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let hints = match event {
            LspManagerRequestResult::InlayHints(result) => result.hints,
            LspManagerRequestResult::RequestFailed { .. } => Vec::new(),
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let hints = hints
            .into_iter()
            .map(|hint| {
                let position = byte_range_to_utf16(
                    &params.document.text,
                    absolute_byte_offset(&params.document.text, hint.position)
                        .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?
                        ..absolute_byte_offset(&params.document.text, hint.position).ok_or_else(
                            || language_error(AppServerErrorName::LanguageRequestFailed),
                        )?,
                )
                .map(|range| range.start)
                .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?;
                Ok(LanguageInlayHintDto {
                    position,
                    label: hint.label,
                    kind: match hint.kind {
                        LanguageInlayHintKind::Type => LanguageInlayHintKindDto::Type,
                        LanguageInlayHintKind::Parameter => LanguageInlayHintKindDto::Parameter,
                        LanguageInlayHintKind::Other => LanguageInlayHintKindDto::Other,
                    },
                    tooltip: hint.tooltip,
                    padding_left: hint.padding_left,
                    padding_right: hint.padding_right,
                })
            })
            .collect::<Result<Vec<_>, RpcError>>()?;
        result(&LanguageInlayHintsResult {
            revision: params.document.revision,
            hints,
        })
    }

    pub(super) async fn language_linked_editing_ranges(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageLinkedEditingRangesParams = decode_language_operation(params)?;
        let (_, source_path, revision, position, runtime) = self
            .prepare_position_request(&params.document, params.position, cancellation)
            .await?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_linked_editing_ranges(&source_path, revision, position)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let (ranges, word_pattern) = match event {
            LspManagerRequestResult::LinkedEditingRanges(result) => {
                let ranges = result
                    .ranges
                    .into_iter()
                    .map(|range| {
                        byte_range_to_utf16(&params.document.text, range.byte_range()).ok_or_else(
                            || language_error(AppServerErrorName::LanguageRequestFailed),
                        )
                    })
                    .collect::<Result<Vec<_>, RpcError>>()?;
                (ranges, result.word_pattern)
            }
            LspManagerRequestResult::RequestFailed { .. } => (Vec::new(), None),
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        result(&LanguageLinkedEditingRangesResult {
            revision: params.document.revision,
            ranges,
            word_pattern,
        })
    }

    pub(super) async fn language_semantic_tokens(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageSemanticTokensParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, &params.document, cancellation)
            .await?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_semantic_tokens(&source_path, revision)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let (result_id, tokens) = match event {
            LspManagerRequestResult::SemanticTokens(result) => (result.result_id, result.tokens),
            LspManagerRequestResult::RequestFailed { .. } => (None, Vec::new()),
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let mut coordinates = DocumentCoordinates::new(&params.document.text);
        let tokens = tokens
            .into_iter()
            .map(|token| {
                Ok(LanguageSemanticTokenDto {
                    range: indexed_range_to_utf16(&mut coordinates, token.range.byte_range())
                        .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?,
                    token_type: token.token_type,
                    modifiers: token.modifiers,
                })
            })
            .collect::<Result<Vec<_>, RpcError>>()?;
        result(&LanguageSemanticTokensResult {
            revision: params.document.revision,
            result_id,
            tokens,
        })
    }

    pub(super) async fn language_locations(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageLocationsParams = decode_language_operation(params)?;
        let shared = params.use_synchronized_document == Some(true);
        if shared && !params.document.text.is_empty() {
            return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
        }
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let language = ash_language::canonical_language_id(&params.document.language_id);
        let (mut runtime, snapshot) = self.runtime().await?;
        let document = if shared {
            runtime
                .synchronized_document(dir.canonical_path(), &source_path)
                .filter(|doc| doc.revision() == revision && doc.language_id() == language)
                .ok_or_else(|| language_error(AppServerErrorName::RevisionConflict))?
        } else {
            LspDocumentSnapshot::new(&source_path, language, revision, params.document.text)
                .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?
        };
        let position = utf8_position(document.text(), params.position)
            .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?;
        runtime
            .synchronize_document(
                dir.canonical_path(),
                params.document.dir_id.as_deref(),
                snapshot.generation.get(),
                &snapshot.values.language_servers,
                &params.document.path,
                document.clone(),
                super::language_runtime::LanguageDocumentPurpose::SemanticRequest,
            )
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = match params.kind {
            LanguageLocationKindDto::Declaration => {
                service.request_declaration(&source_path, revision, position)
            }
            LanguageLocationKindDto::Definition => {
                service.request_definition(&source_path, revision, position)
            }
            LanguageLocationKindDto::Implementation => {
                service.request_implementation(&source_path, revision, position)
            }
            LanguageLocationKindDto::TypeDefinition => {
                service.request_type_definition(&source_path, revision, position)
            }
            LanguageLocationKindDto::References => service.request_references(
                &source_path,
                revision,
                position,
                params.include_declaration,
            ),
        }
        .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let documents = runtime.document_snapshots();
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let locations = match event {
            LspManagerRequestResult::Locations(locations) => locations,
            LspManagerRequestResult::RequestFailed { .. } => {
                return Err(language_error(AppServerErrorName::LanguageRequestFailed));
            }
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let file_system = self
            .context
            .file_system_service_for(params.document.dir_id.as_deref())
            .await?;
        let projected = locations
            .targets
            .into_iter()
            .filter_map(|target| {
                let relative = dir.strip_canonical_prefix(&target.path).ok()?.to_path_buf();
                let text = dir_text(
                    &source_path,
                    document.text(),
                    &documents,
                    file_system.as_ref(),
                    &target.path,
                    &relative,
                )?;
                target_location(&relative, &text, target)
            })
            .collect();
        result(&LanguageLocationsResult {
            revision: params.document.revision,
            locations: projected,
        })
    }

    pub(super) async fn language_hierarchy(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageHierarchyParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let position = params
            .position
            .map(|position| {
                utf8_position(&params.document.text, position)
                    .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))
            })
            .transpose()?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let document = LspDocumentSnapshot::new(
            &source_path,
            ash_language::canonical_language_id(&params.document.language_id),
            revision,
            &params.document.text,
        )
        .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let item = params
            .item
            .map(|item| hierarchy_item_from_dto(&dir, item))
            .transpose()?;
        let (mut runtime, snapshot) = self.runtime().await?;
        runtime
            .synchronize_document(
                dir.canonical_path(),
                params.document.dir_id.as_deref(),
                snapshot.generation.get(),
                &snapshot.values.language_servers,
                &params.document.path,
                document,
                super::language_runtime::LanguageDocumentPurpose::SemanticRequest,
            )
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = match (params.kind, position, item) {
            (LanguageHierarchyKindDto::PrepareCall, Some(position), None) => {
                service.request_prepare_call_hierarchy(&source_path, revision, position)
            }
            (LanguageHierarchyKindDto::IncomingCalls, None, Some(item)) => {
                service.request_incoming_calls(&source_path, revision, item)
            }
            (LanguageHierarchyKindDto::OutgoingCalls, None, Some(item)) => {
                service.request_outgoing_calls(&source_path, revision, item)
            }
            (LanguageHierarchyKindDto::PrepareType, Some(position), None) => {
                service.request_prepare_type_hierarchy(&source_path, revision, position)
            }
            (LanguageHierarchyKindDto::Supertypes, None, Some(item)) => {
                service.request_supertypes(&source_path, revision, item)
            }
            (LanguageHierarchyKindDto::Subtypes, None, Some(item)) => {
                service.request_subtypes(&source_path, revision, item)
            }
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        }
        .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let documents = runtime.document_snapshots();
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let hierarchy = match event {
            LspManagerRequestResult::Hierarchy(hierarchy) => hierarchy,
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let file_system = self
            .context
            .file_system_service_for(params.document.dir_id.as_deref())
            .await?;
        let entries = hierarchy
            .entries
            .into_iter()
            .filter_map(|entry| {
                hierarchy_entry_to_dto(
                    dir.canonical_path(),
                    &source_path,
                    &params.document.text,
                    &documents,
                    file_system.as_ref(),
                    entry,
                )
            })
            .collect();
        result(&LanguageHierarchyResultDto {
            revision: params.document.revision,
            entries,
        })
    }

    pub(super) async fn language_directory_symbols(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageDirectorySymbolsParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(params.dir_id.as_deref(), params.session_directory.as_ref())
            .await?;
        let language_id = ash_language::canonical_language_id(&params.language_id);
        let (mut runtime, snapshot) = self.runtime().await?;
        let service = runtime
            .ensure(
                dir.canonical_path(),
                params.dir_id.as_deref(),
                snapshot.generation.get(),
                &snapshot.values.language_servers,
                language_id,
                super::language_runtime::LanguageDocumentPurpose::SemanticRequest,
            )
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_workspace_symbols(language_id, &params.query)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let documents = runtime.document_snapshots();
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let response = match event {
            LspManagerRequestResult::WorkspaceSymbols(response) => response,
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let file_system = self
            .context
            .file_system_service_for(params.dir_id.as_deref())
            .await?;
        let symbols = response
            .symbols
            .into_iter()
            .filter_map(|symbol| {
                let relative = dir.strip_canonical_prefix(&symbol.path).ok()?.to_path_buf();
                let text = target_text(&documents, file_system.as_ref(), &symbol.path, &relative)?;
                Some(LanguageDirectorySymbolDto {
                    name: symbol.name,
                    symbol_kind: symbol.symbol_kind,
                    container_name: symbol.container_name,
                    path: relative,
                    range: utf16_range(&text, symbol.range, symbol.encoding)?,
                })
            })
            .collect();
        result(&LanguageDirectorySymbolsResult { symbols })
    }

    pub(super) async fn language_prepare_rename(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguagePrepareRenameParams = decode_language_operation(params)?;
        let (dir, source_path, revision, position, runtime) = self
            .prepare_position_request(&params.document, params.position, cancellation)
            .await?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_prepare_rename(&source_path, revision, position)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let preparation = match event {
            LspManagerRequestResult::RenamePreparation(preparation) => preparation,
            LspManagerRequestResult::RequestFailed { .. } => {
                return result(&LanguagePrepareRenameResult { preparation: None });
            }
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let range = preparation
            .range
            .and_then(|range| byte_range_to_utf16(&params.document.text, range.byte_range()));
        let preparation = range.map(|range| LanguageRenamePreparationDto {
            range,
            placeholder: preparation.placeholder.unwrap_or_else(|| {
                text_for_utf16_range(&params.document.text, range).unwrap_or_default()
            }),
        });
        let _ = dir;
        result(&LanguagePrepareRenameResult { preparation })
    }

    pub(super) async fn language_rename(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageRenameParams = decode_language_operation(params)?;
        let (dir, source_path, revision, position, runtime) = self
            .prepare_position_request(&params.document, params.position, cancellation)
            .await?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_rename(&source_path, revision, position, params.new_name)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let documents = runtime.document_snapshots();
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let edit = match event {
            LspManagerRequestResult::WorkspaceEdit(result) => result.edit,
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        result(&directory_edit_to_dto(
            &dir,
            &source_path,
            &params.document.text,
            &documents,
            self.context
                .file_system_service_for(params.document.dir_id.as_deref())
                .await?
                .as_ref(),
            edit,
        )?)
    }

    pub(super) async fn language_code_actions(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageCodeActionsParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, &params.document, cancellation)
            .await?;
        let diagnostics = params
            .diagnostics
            .into_iter()
            .filter_map(|diagnostic| {
                Some(LanguageDiagnostic {
                    range: LanguageTextRange::new(utf8_byte_range(
                        &params.document.text,
                        diagnostic.range,
                    )?),
                    severity: match diagnostic.severity {
                        LanguageDiagnosticSeverityDto::Error => LanguageDiagnosticSeverity::Error,
                        LanguageDiagnosticSeverityDto::Warning => {
                            LanguageDiagnosticSeverity::Warning
                        }
                        LanguageDiagnosticSeverityDto::Information => {
                            LanguageDiagnosticSeverity::Information
                        }
                        LanguageDiagnosticSeverityDto::Hint => LanguageDiagnosticSeverity::Hint,
                    },
                    message: diagnostic.message,
                    source: diagnostic.source,
                    code: diagnostic.code.map(|code| {
                        code.as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| code.to_string())
                    }),
                })
            })
            .collect();
        let range = service_range(params.range);
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_code_actions(&source_path, revision, range, diagnostics, params.only)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let documents = runtime.document_snapshots();
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let actions = match event {
            LspManagerRequestResult::CodeActions(actions) => actions.actions,
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        let file_system = self
            .context
            .file_system_service_for(params.document.dir_id.as_deref())
            .await?;
        result(&LanguageCodeActionsResult {
            actions: actions
                .into_iter()
                .filter_map(|action| {
                    code_action_to_dto(
                        &dir,
                        &source_path,
                        &params.document.text,
                        &documents,
                        file_system.as_ref(),
                        action,
                    )
                    .ok()
                })
                .collect(),
        })
    }

    pub(super) async fn language_resolve_code_action(
        &self,
        params: &Value,
        cancellation: &CancellationToken,
    ) -> Result<Value, RpcError> {
        let params: LanguageResolveCodeActionParams = decode_language_operation(params)?;
        let dir = self
            .context
            .language_dir_root_for(
                params.document.dir_id.as_deref(),
                params.document.session_directory.as_ref(),
            )
            .await?;
        let source_path = dir
            .resolve_existing(&params.document.path)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let revision = LanguageDocumentRevision::new(params.document.revision);
        let runtime = self
            .prepare_document_runtime(&dir, &source_path, &params.document, cancellation)
            .await?;
        let service = runtime
            .manager()
            .ok_or_else(|| language_error(AppServerErrorName::LanguageServiceUnavailable))?;
        let request_id = service
            .request_resolve_code_action(&source_path, revision, params.provider_data)
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let documents = runtime.document_snapshots();
        let event = runtime
            .wait_for_request(request_id, cancellation)
            .await
            .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
        let action = match event {
            LspManagerRequestResult::CodeActions(actions) => actions
                .actions
                .into_iter()
                .next()
                .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?,
            _ => return Err(language_error(AppServerErrorName::LanguageRequestFailed)),
        };
        result(&code_action_to_dto(
            &dir,
            &source_path,
            &params.document.text,
            &documents,
            self.context
                .file_system_service_for(params.document.dir_id.as_deref())
                .await?
                .as_ref(),
            action,
        )?)
    }
}

fn completion_item_to_dto(
    text: &str,
    item: LanguageCompletionItem,
) -> Option<LanguageCompletionItemDto> {
    let edit = item.edit?;
    Some(LanguageCompletionItemDto {
        label: item.label,
        kind: match item.kind {
            LanguageCompletionItemKind::Text => LanguageCompletionItemKindDto::Text,
            LanguageCompletionItemKind::Method => LanguageCompletionItemKindDto::Method,
            LanguageCompletionItemKind::Function => LanguageCompletionItemKindDto::Function,
            LanguageCompletionItemKind::Constructor => LanguageCompletionItemKindDto::Constructor,
            LanguageCompletionItemKind::Field => LanguageCompletionItemKindDto::Field,
            LanguageCompletionItemKind::Variable => LanguageCompletionItemKindDto::Variable,
            LanguageCompletionItemKind::Class => LanguageCompletionItemKindDto::Class,
            LanguageCompletionItemKind::Interface => LanguageCompletionItemKindDto::Interface,
            LanguageCompletionItemKind::Module => LanguageCompletionItemKindDto::Module,
            LanguageCompletionItemKind::Property => LanguageCompletionItemKindDto::Property,
            LanguageCompletionItemKind::Unit => LanguageCompletionItemKindDto::Unit,
            LanguageCompletionItemKind::Value => LanguageCompletionItemKindDto::Value,
            LanguageCompletionItemKind::Enum => LanguageCompletionItemKindDto::Enum,
            LanguageCompletionItemKind::Keyword => LanguageCompletionItemKindDto::Keyword,
            LanguageCompletionItemKind::Snippet => LanguageCompletionItemKindDto::Snippet,
            LanguageCompletionItemKind::File => LanguageCompletionItemKindDto::File,
            LanguageCompletionItemKind::Folder => LanguageCompletionItemKindDto::Folder,
            LanguageCompletionItemKind::Reference => LanguageCompletionItemKindDto::Reference,
            LanguageCompletionItemKind::TypeParameter => {
                LanguageCompletionItemKindDto::TypeParameter
            }
        },
        detail: item.detail,
        documentation: item.documentation,
        filter_text: item.filter_text,
        sort_text: item.sort_text,
        preselect: item.preselect,
        commit_characters: item.commit_characters,
        insert_text_format: match item.insert_text_format {
            LanguageCompletionInsertTextFormat::PlainText => {
                LanguageCompletionInsertTextFormatDto::PlainText
            }
            LanguageCompletionInsertTextFormat::Snippet => {
                LanguageCompletionInsertTextFormatDto::Snippet
            }
        },
        range: byte_range_to_utf16(text, edit.range.byte_range())?,
        insert_text: edit.new_text,
        additional_text_edits: item
            .additional_text_edits
            .into_iter()
            .filter_map(|edit| {
                Some(LanguageTextEditDto {
                    range: byte_range_to_utf16(text, edit.range.byte_range())?,
                    new_text: edit.new_text,
                })
            })
            .collect(),
        command: item.command.map(|command| {
            ash_app_server_protocol::protocol::language::LanguageCommandDto {
                id: command.id,
                title: command.title,
                arguments: command.arguments,
            }
        }),
        provider_data: Some(item.provider_data),
    })
}

fn completion_trigger(
    kind: LanguageCompletionTriggerKindDto,
    character: Option<&str>,
) -> Result<LanguageCompletionTrigger, RpcError> {
    match (kind, character) {
        (LanguageCompletionTriggerKindDto::Invoke, None) => Ok(LanguageCompletionTrigger::Invoked),
        (LanguageCompletionTriggerKindDto::TriggerCharacter, Some(character))
            if completion_character(character) =>
        {
            Ok(LanguageCompletionTrigger::TriggerCharacter(
                character.to_owned(),
            ))
        }
        (LanguageCompletionTriggerKindDto::IncompleteRefresh, None) => {
            Ok(LanguageCompletionTrigger::IncompleteRefresh)
        }
        _ => Err(language_error(AppServerErrorName::LanguageRequestFailed)),
    }
}

fn completion_character(value: &str) -> bool {
    value != "\n" && value != "\r" && value.chars().count() == 1
}

fn hierarchy_item_from_dto(
    dir: &ash_file_access::Dir,
    item: LanguageHierarchyItemDto,
) -> Result<LanguageHierarchyItem, RpcError> {
    let path = dir
        .resolve_existing(&item.path)
        .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))?;
    Ok(LanguageHierarchyItem {
        name: item.name,
        symbol_kind: item.symbol_kind,
        detail: item.detail,
        path,
        range: service_range(item.range),
        selection_range: service_range(item.selection_range),
        encoding: LanguagePositionEncoding::Utf16,
        data: item.data,
    })
}

fn hierarchy_entry_to_dto(
    dir: &Path,
    source_path: &Path,
    source_text: &str,
    documents: &LanguageDocumentSnapshots,
    file_system: &dyn ash_file_system::FileSystem,
    entry: LanguageHierarchyEntry,
) -> Option<LanguageHierarchyEntryDto> {
    let item_relative = entry.item.path.strip_prefix(dir).ok()?.to_path_buf();
    let item_text = dir_text(
        source_path,
        source_text,
        documents,
        file_system,
        &entry.item.path,
        &item_relative,
    )?;
    let from_path = entry.from_path.as_ref();
    let (from_relative, from_text) = match from_path {
        Some(path) => {
            let relative = path.strip_prefix(dir).ok()?.to_path_buf();
            let text = dir_text(
                source_path,
                source_text,
                documents,
                file_system,
                path,
                &relative,
            )?;
            (Some(relative), Some(text))
        }
        None => (None, None),
    };
    let from_ranges = entry
        .from_ranges
        .into_iter()
        .map(|range| utf16_range(from_text.as_deref()?, range, entry.item.encoding))
        .collect::<Option<Vec<_>>>()?;
    Some(LanguageHierarchyEntryDto {
        item: LanguageHierarchyItemDto {
            name: entry.item.name,
            symbol_kind: entry.item.symbol_kind,
            detail: entry.item.detail,
            path: item_relative,
            range: utf16_range(&item_text, entry.item.range, entry.item.encoding)?,
            selection_range: utf16_range(
                &item_text,
                entry.item.selection_range,
                entry.item.encoding,
            )?,
            data: entry.item.data,
        },
        from_path: from_relative,
        from_ranges,
    })
}

fn dir_text(
    source_path: &Path,
    source_text: &str,
    documents: &LanguageDocumentSnapshots,
    file_system: &dyn ash_file_system::FileSystem,
    absolute: &Path,
    relative: &Path,
) -> Option<String> {
    if absolute == source_path {
        Some(source_text.to_owned())
    } else {
        target_text(documents, file_system, absolute, relative)
    }
}

fn service_range(range: LanguageRangeDto) -> LanguageLocationRange {
    LanguageLocationRange {
        start: LanguageLocationPosition {
            row: range.start.line_index,
            character: range.start.column_index,
        },
        end: LanguageLocationPosition {
            row: range.end.line_index,
            character: range.end.column_index,
        },
    }
}

fn directory_edit_to_dto(
    dir: &ash_file_access::Dir,
    source_path: &Path,
    source_text: &str,
    documents: &LanguageDocumentSnapshots,
    file_system: &dyn ash_file_system::FileSystem,
    edit: LanguageEdit,
) -> Result<LanguageDirectoryEditDto, RpcError> {
    let mut entries = Vec::with_capacity(edit.entries.len());
    let mut virtual_text = HashMap::<std::path::PathBuf, Option<String>>::new();
    virtual_text.insert(source_path.to_path_buf(), Some(source_text.to_owned()));
    for entry in edit.entries {
        let entry = match entry {
            LanguageEditEntry::TextDocument(document) => {
                let relative = relative_path(dir, &document.path)?;
                let text = virtual_dir_text(
                    &mut virtual_text,
                    source_path,
                    source_text,
                    documents,
                    file_system,
                    &document.path,
                    &relative,
                )
                .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?;
                let edits = document
                    .edits
                    .into_iter()
                    .map(|text_edit| {
                        Ok(LanguageTextEditDto {
                            range: utf16_range(&text, text_edit.range, edit.encoding).ok_or_else(
                                || language_error(AppServerErrorName::LanguageRequestFailed),
                            )?,
                            new_text: text_edit.new_text,
                        })
                    })
                    .collect::<Result<Vec<_>, RpcError>>()?;
                let next_text = apply_utf16_text_edits(&text, &edits)
                    .ok_or_else(|| language_error(AppServerErrorName::LanguageRequestFailed))?;
                virtual_text.insert(document.path.clone(), Some(next_text));
                LanguageDirectoryEditEntryDto::TextDocument {
                    document: LanguageTextDocumentEditDto {
                        path: relative,
                        expected_text: text,
                        edits,
                    },
                }
            }
            LanguageEditEntry::Create { path, existing } => {
                let relative = relative_path(dir, &path)?;
                let current = virtual_dir_text(
                    &mut virtual_text,
                    source_path,
                    source_text,
                    documents,
                    file_system,
                    &path,
                    &relative,
                );
                if existing != LanguageExistingTargetBehavior::Ignore || current.is_none() {
                    virtual_text.insert(path.clone(), Some(String::new()));
                }
                LanguageDirectoryEditEntryDto::Create {
                    path: relative,
                    existing: existing_target_behavior(existing),
                }
            }
            LanguageEditEntry::Rename {
                source,
                target,
                existing,
            } => {
                let source_relative = relative_path(dir, &source)?;
                let target_relative = relative_path(dir, &target)?;
                let source_content = virtual_dir_text(
                    &mut virtual_text,
                    source_path,
                    source_text,
                    documents,
                    file_system,
                    &source,
                    &source_relative,
                );
                let target_content = virtual_dir_text(
                    &mut virtual_text,
                    source_path,
                    source_text,
                    documents,
                    file_system,
                    &target,
                    &target_relative,
                );
                if existing != LanguageExistingTargetBehavior::Ignore || target_content.is_none() {
                    virtual_text.insert(source.clone(), None);
                    virtual_text.insert(target.clone(), source_content);
                }
                LanguageDirectoryEditEntryDto::Rename {
                    source: source_relative,
                    target: target_relative,
                    existing: existing_target_behavior(existing),
                }
            }
            LanguageEditEntry::Delete {
                path,
                missing,
                mode,
            } => {
                virtual_text.insert(path.clone(), None);
                LanguageDirectoryEditEntryDto::Delete {
                    path: relative_path(dir, &path)?,
                    missing: match missing {
                        LanguageMissingTargetBehavior::Error => FsMissingTargetBehavior::Error,
                        LanguageMissingTargetBehavior::Ignore => FsMissingTargetBehavior::Ignore,
                    },
                    mode: match mode {
                        LanguageDeleteMode::FileOrEmptyDirectory => {
                            FsDeleteMode::FileOrEmptyDirectory
                        }
                        LanguageDeleteMode::Recursive => FsDeleteMode::Recursive,
                    },
                }
            }
        };
        entries.push(entry);
    }
    Ok(LanguageDirectoryEditDto { entries })
}

fn virtual_dir_text(
    states: &mut HashMap<std::path::PathBuf, Option<String>>,
    source_path: &Path,
    source_text: &str,
    documents: &LanguageDocumentSnapshots,
    file_system: &dyn ash_file_system::FileSystem,
    absolute: &Path,
    relative: &Path,
) -> Option<String> {
    if let Some(state) = states.get(absolute) {
        return state.clone();
    }
    let text = dir_text(
        source_path,
        source_text,
        documents,
        file_system,
        absolute,
        relative,
    );
    states.insert(absolute.to_path_buf(), text.clone());
    text
}

fn apply_utf16_text_edits(text: &str, edits: &[LanguageTextEditDto]) -> Option<String> {
    let mut projected = edits
        .iter()
        .map(|edit| Some((utf8_byte_range(text, edit.range)?, edit.new_text.as_str())))
        .collect::<Option<Vec<_>>>()?;
    projected.sort_by(|left, right| {
        right
            .0
            .start
            .cmp(&left.0.start)
            .then_with(|| right.0.end.cmp(&left.0.end))
    });
    let mut previous_start = text.len();
    let mut result = text.to_owned();
    for (range, replacement) in projected {
        if range.end > previous_start {
            return None;
        }
        result.replace_range(range.clone(), replacement);
        previous_start = range.start;
    }
    Some(result)
}

fn relative_path(dir: &ash_file_access::Dir, path: &Path) -> Result<std::path::PathBuf, RpcError> {
    dir.strip_canonical_prefix(path)
        .map(Path::to_path_buf)
        .map_err(|_| language_error(AppServerErrorName::LanguageRequestFailed))
}

fn existing_target_behavior(value: LanguageExistingTargetBehavior) -> FsExistingTargetBehavior {
    match value {
        LanguageExistingTargetBehavior::Error => FsExistingTargetBehavior::Error,
        LanguageExistingTargetBehavior::Overwrite => FsExistingTargetBehavior::Overwrite,
        LanguageExistingTargetBehavior::Ignore => FsExistingTargetBehavior::Ignore,
    }
}

fn code_action_to_dto(
    dir: &ash_file_access::Dir,
    source_path: &Path,
    source_text: &str,
    documents: &LanguageDocumentSnapshots,
    file_system: &dyn ash_file_system::FileSystem,
    action: LanguageCodeAction,
) -> Result<LanguageCodeActionDto, RpcError> {
    Ok(LanguageCodeActionDto {
        title: action.title,
        kind: action.kind,
        is_preferred: action.is_preferred,
        disabled_reason: action.disabled_reason,
        edit: action
            .edit
            .map(|edit| {
                directory_edit_to_dto(dir, source_path, source_text, documents, file_system, edit)
            })
            .transpose()?,
        provider_data: action.provider_data,
    })
}

pub(super) fn utf8_byte_range(
    text: &str,
    range: LanguageRangeDto,
) -> Option<std::ops::Range<usize>> {
    let start = utf8_position(text, range.start)?;
    let end = utf8_position(text, range.end)?;
    let start = absolute_byte_offset(text, start)?;
    let end = absolute_byte_offset(text, end)?;
    (start <= end).then_some(start..end)
}

fn absolute_byte_offset(text: &str, position: LanguageDocumentPosition) -> Option<usize> {
    let mut offset = 0usize;
    for (index, line) in text.split('\n').enumerate() {
        if index == usize::try_from(position.row).ok()? {
            return Some(offset + usize::try_from(position.byte_offset).ok()?);
        }
        offset += line.len() + 1;
    }
    None
}

pub(super) fn indexed_range_to_utf16(
    coordinates: &mut DocumentCoordinates<'_>,
    range: std::ops::Range<usize>,
) -> Option<LanguageRangeDto> {
    let mut point = |offset| {
        let position = coordinates.utf16_position(offset)?;
        Some(LanguagePositionDto {
            line_index: position.row,
            column_index: position.character,
        })
    };
    Some(LanguageRangeDto {
        start: point(range.start)?,
        end: point(range.end)?,
    })
}

pub(super) fn byte_range_to_utf16(
    text: &str,
    range: std::ops::Range<usize>,
) -> Option<LanguageRangeDto> {
    Some(LanguageRangeDto {
        start: byte_offset_to_utf16(text, range.start)?,
        end: byte_offset_to_utf16(text, range.end)?,
    })
}

fn byte_offset_to_utf16(text: &str, offset: usize) -> Option<LanguagePositionDto> {
    if offset > text.len() || !text.is_char_boundary(offset) {
        return None;
    }
    let prefix = &text[..offset];
    let line_index = u32::try_from(prefix.bytes().filter(|byte| *byte == b'\n').count()).ok()?;
    let line_start = prefix.rfind('\n').map_or(0, |index| index + 1);
    let column_index = u32::try_from(text[line_start..offset].encode_utf16().count()).ok()?;
    Some(LanguagePositionDto {
        line_index,
        column_index,
    })
}

fn text_for_utf16_range(text: &str, range: LanguageRangeDto) -> Option<String> {
    let bytes = utf8_byte_range(text, range)?;
    Some(text[bytes].to_owned())
}

fn target_location(
    relative: &Path,
    text: &str,
    target: LanguageLocationTarget,
) -> Option<LanguageLocationDto> {
    Some(LanguageLocationDto {
        path: relative.to_path_buf(),
        range: utf16_range(text, target.range, target.encoding)?,
        selection_range: utf16_range(text, target.selection_range, target.encoding)?,
    })
}

fn utf8_position(text: &str, position: LanguagePositionDto) -> Option<LanguageDocumentPosition> {
    let line = source_line(text, position.line_index)?;
    let utf16_column = usize::try_from(position.column_index).ok()?;
    let mut utf16 = 0usize;
    let mut byte_offset = 0usize;
    for character in line.chars() {
        if utf16 == utf16_column {
            return Some(LanguageDocumentPosition::new(
                position.line_index,
                u32::try_from(byte_offset).ok()?,
            ));
        }
        let width = character.len_utf16();
        if utf16 + width > utf16_column {
            return None;
        }
        utf16 += width;
        byte_offset += character.len_utf8();
    }
    if utf16 != utf16_column {
        return None;
    }
    Some(LanguageDocumentPosition::new(
        position.line_index,
        u32::try_from(byte_offset).ok()?,
    ))
}

fn utf16_range(
    text: &str,
    range: LanguageLocationRange,
    encoding: LanguagePositionEncoding,
) -> Option<LanguageRangeDto> {
    Some(LanguageRangeDto {
        start: utf16_target_position(text, range.start, encoding)?,
        end: utf16_target_position(text, range.end, encoding)?,
    })
}

fn utf16_target_position(
    text: &str,
    position: LanguageLocationPosition,
    encoding: LanguagePositionEncoding,
) -> Option<LanguagePositionDto> {
    let line = source_line(text, position.row)?;
    let column_index = match encoding {
        LanguagePositionEncoding::Utf16 => position.character,
        LanguagePositionEncoding::Utf8 => {
            let byte_offset = usize::try_from(position.character).ok()?;
            if byte_offset > line.len() || !line.is_char_boundary(byte_offset) {
                return None;
            }
            u32::try_from(line[..byte_offset].encode_utf16().count()).ok()?
        }
    };
    Some(LanguagePositionDto {
        line_index: position.row,
        column_index,
    })
}

fn source_line(text: &str, requested: u32) -> Option<&str> {
    let line = text.split('\n').nth(usize::try_from(requested).ok()?)?;
    Some(line.strip_suffix('\r').unwrap_or(line))
}

pub(super) fn decode_language_operation<P: for<'a> serde::Deserialize<'a>>(
    params: &Value,
) -> Result<P, RpcError> {
    let operation: LanguageOperationParams<P> = decode(params)?;
    validate_operation_id(&operation.operation_id)?;
    Ok(operation.request)
}

fn validate_operation_id(operation_id: &str) -> Result<(), RpcError> {
    let length = operation_id.chars().count();
    if length == 0 || length > 128 {
        return Err(RpcError::new(-32602, AppServerErrorName::InvalidParams));
    }
    Ok(())
}

pub(super) fn language_error(name: AppServerErrorName) -> RpcError {
    RpcError::new(-32072, name)
}

#[cfg(test)]
#[path = "../language_operations_tests.rs"]
mod tests;

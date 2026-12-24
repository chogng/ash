use super::RpcError;
use super::decode;
use super::result;
use ash_app_server_protocol::protocol::environment::SessionDirSelector;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::instructions::InstructionDiagnosticDto;
use ash_app_server_protocol::protocol::instructions::InstructionImportItem;
use ash_app_server_protocol::protocol::instructions::InstructionImportParams;
use ash_app_server_protocol::protocol::instructions::InstructionImportPreviewParams;
use ash_app_server_protocol::protocol::instructions::InstructionImportPreviewResult;
use ash_app_server_protocol::protocol::instructions::InstructionImportResult;
use ash_app_server_protocol::protocol::instructions::InstructionImportSource;
use ash_app_server_protocol::protocol::instructions::InstructionImportStatus;
use ash_app_server_protocol::protocol::instructions::InstructionScopeDto;
use ash_file_access::Permission;
use ash_instruction_import::ExternalAgent;
use ash_instruction_import::ImportItem;
use ash_instruction_import::ImportScope;
use ash_instruction_import::ImportStatus;
use ash_instruction_import::InstructionImport;
use ash_instruction_import::ReviewOutcome;
use serde_json::Value;

/// Coordinates the existing owners needed by the instruction import adapter.
/// This contract deliberately exposes no server object or unrestricted service registry.
pub(super) trait InstructionImportRequestProcessorContext: Send + Sync {
    async fn file_system_service_for_session_directory(
        &self,
        selector: &ash_app_server_protocol::protocol::environment::SessionDirSelector,
        permission: ash_file_access::Permission,
    ) -> Result<std::sync::Arc<dyn ash_file_system::FileSystem>, super::RpcError>;
    async fn session_dir_authorization(
        &self,
        session_id: &ash_protocol::SessionId,
        root: &std::path::Path,
        permission: ash_file_access::Permission,
    ) -> Result<ash_file_access::Authorization, super::RpcError>;
}

pub(super) struct InstructionImportRequestProcessor<
    'ctx,
    C: InstructionImportRequestProcessorContext + ?Sized,
> {
    context: &'ctx C,
    home: &'ctx Option<super::Arc<ash_home::AshHome>>,
}

impl<'ctx, C: InstructionImportRequestProcessorContext + ?Sized>
    InstructionImportRequestProcessor<'ctx, C>
{
    pub(super) fn new(context: &'ctx C, home: &'ctx Option<super::Arc<ash_home::AshHome>>) -> Self {
        Self { context, home }
    }
}

impl<'ctx, C: InstructionImportRequestProcessorContext + ?Sized>
    InstructionImportRequestProcessor<'ctx, C>
{
    pub(super) async fn instruction_import_preview(
        &self,
        params: &Value,
    ) -> Result<Value, RpcError> {
        let preview = self
            .prepare_instruction_import(decode(params)?)
            .await?
            .into_preview();
        result(&InstructionImportPreviewResult {
            digest: preview.digest,
            target_directory: preview.target_directory,
            items: preview.items.into_iter().map(import_item).collect(),
            diagnostics: preview
                .diagnostics
                .into_iter()
                .map(|d| InstructionDiagnosticDto {
                    path: d.path,
                    message: d.message,
                })
                .collect(),
        })
    }

    async fn prepare_instruction_import(
        &self,
        params: InstructionImportPreviewParams,
    ) -> Result<InstructionImport, RpcError> {
        if params.sources.len() > ash_instruction_import::MAX_IMPORT_ITEMS {
            return Err(invalid());
        }
        let authorization = self
            .context
            .session_dir_authorization(
                &params.directory.session_id,
                &params.directory.path,
                Permission::ReadFiles,
            )
            .await?;
        let _source_browsing = self
            .context
            .file_system_service_for_session_directory(&params.directory, Permission::BrowseFiles)
            .await?;
        let target_directory = match params.scope {
            InstructionScopeDto::Directory => params.directory.clone(),
            InstructionScopeDto::User => SessionDirSelector {
                session_id: params.directory.session_id.clone(),
                path: self.home.as_ref().ok_or_else(invalid)?.root().to_path_buf(),
            },
        };
        let target_authorization = self
            .context
            .session_dir_authorization(
                &target_directory.session_id,
                &target_directory.path,
                Permission::ReadFiles,
            )
            .await?;
        let browsing = self
            .context
            .file_system_service_for_session_directory(&target_directory, Permission::BrowseFiles)
            .await?;
        let files = self
            .context
            .file_system_service_for_session_directory(&target_directory, Permission::ReadFiles)
            .await?;
        InstructionImport::prepare(
            match params.scope {
                InstructionScopeDto::Directory => ImportScope::Project,
                InstructionScopeDto::User => ImportScope::User,
            },
            match params.source {
                InstructionImportSource::Claude => ExternalAgent::Claude,
                InstructionImportSource::Codex => ExternalAgent::Codex,
                InstructionImportSource::Copilot => ExternalAgent::Copilot,
                InstructionImportSource::Cursor => ExternalAgent::Cursor,
            },
            &params.sources,
            &authorization,
            target_authorization.dir(),
            files.as_ref(),
            browsing.as_ref(),
        )
        .map_err(|_| invalid())
    }

    pub(super) async fn instruction_import(&self, params: &Value) -> Result<Value, RpcError> {
        let params: InstructionImportParams = decode(params)?;
        let import = self
            .prepare_instruction_import(InstructionImportPreviewParams {
                scope: params.scope,
                source: params.source,
                directory: params.directory.clone(),
                sources: params.sources,
            })
            .await?;
        let items = match import
            .review(&params.digest)
            .map_err(|_| RpcError::new(-32042, AppServerErrorName::FileSystemRevisionConflict))?
        {
            ReviewOutcome::Blocked(items) => items,
            ReviewOutcome::Ready(reviewed) => {
                let files = self
                    .context
                    .file_system_service_for_session_directory(
                        &SessionDirSelector {
                            session_id: params.directory.session_id,
                            path: reviewed.target_directory().to_owned(),
                        },
                        Permission::WriteFiles,
                    )
                    .await?;
                reviewed.publish(files.as_ref())
            }
        };
        result(&InstructionImportResult {
            items: items.into_iter().map(import_item).collect(),
        })
    }
}

fn import_item(item: ImportItem) -> InstructionImportItem {
    InstructionImportItem {
        source: item.source,
        target: item.target,
        content: item.content,
        message: item.message,
        status: match item.status {
            ImportStatus::Ready => InstructionImportStatus::Ready,
            ImportStatus::Unchanged => InstructionImportStatus::Unchanged,
            ImportStatus::Conflict => InstructionImportStatus::Conflict,
            ImportStatus::Unsupported => InstructionImportStatus::Unsupported,
            ImportStatus::Imported => InstructionImportStatus::Imported,
            ImportStatus::Failed => InstructionImportStatus::Failed,
        },
    }
}

fn invalid() -> RpcError {
    RpcError::new(-32602, AppServerErrorName::InvalidParams)
}

#[cfg(test)]
#[path = "../instruction_import_tests.rs"]
mod tests;

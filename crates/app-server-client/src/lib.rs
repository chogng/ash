//! Reusable typed app-server client boundary and contract-test entry point.

mod infrastructure;
pub use infrastructure::McpOAuthCompleteRequest;
mod memories;
mod memory;
pub use memory::MemoryRecording;

#[cfg(feature = "in-process")]
mod in_process;
mod notification;
mod session;
mod trace;

use ash_app_server_protocol::protocol::account::AccountLoginCancelParams;
use ash_app_server_protocol::protocol::account::AccountLoginCancelResult;
use ash_app_server_protocol::protocol::account::AccountLoginStartParams;
use ash_app_server_protocol::protocol::account::AccountLoginStartResult;
use ash_app_server_protocol::protocol::account::AccountLogoutParams;
use ash_app_server_protocol::protocol::account::AccountLogoutResult;
use ash_app_server_protocol::protocol::account::AccountRateLimitsReadParams;
use ash_app_server_protocol::protocol::account::AccountRateLimitsReadResult;
use ash_app_server_protocol::protocol::account::AccountReadResult;
use ash_app_server_protocol::protocol::attachments::AttachmentImportRemoteParams;
use ash_app_server_protocol::protocol::attachments::AttachmentMaterializeResult;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadCancelParams;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadFinishParams;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadStartParams;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadStartResult;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadWriteParams;
use ash_app_server_protocol::protocol::attachments::AttachmentUploadWriteResult;
use ash_app_server_protocol::protocol::common::EmptyParams;
use ash_app_server_protocol::protocol::config::DirectoryGrantsReadParams;
use ash_app_server_protocol::protocol::config::DirectoryGrantsReadResult;
use ash_app_server_protocol::protocol::config::{
    ConfigCommandResult, ConfigReadResult, ConfigUpdateParams, HookRemoveParams,
    HookSetEnablementParams, HookUpsertParams, LanguageServerConfigureParams,
    LanguageServerRemoveParams, McpServerRemoveParams, McpServerSetEnablementParams,
    McpServerUpsertParams, ProviderConfigureParams, ProviderRemoveParams, SkillSourceAddParams,
    SkillSourceRemoveParams, SkillSourceSetEnablementParams,
};
use ash_app_server_protocol::protocol::connectors::ConnectorCommandResultDto;
use ash_app_server_protocol::protocol::connectors::ConnectorCredentialCleanupDto;
use ash_app_server_protocol::protocol::connectors::ConnectorCredentialCleanupParams;
use ash_app_server_protocol::protocol::connectors::ConnectorDeviceOAuthPollParams;
use ash_app_server_protocol::protocol::connectors::ConnectorDeviceOAuthPollResult;
use ash_app_server_protocol::protocol::connectors::ConnectorDeviceOAuthStartParams;
use ash_app_server_protocol::protocol::connectors::ConnectorDeviceOAuthStartResult;
use ash_app_server_protocol::protocol::connectors::ConnectorDisconnectParams;
use ash_app_server_protocol::protocol::connectors::ConnectorDisconnectResultDto;
use ash_app_server_protocol::protocol::connectors::ConnectorListResult;
use ash_app_server_protocol::protocol::connectors::ConnectorOAuthCancelParams;
use ash_app_server_protocol::protocol::connectors::ConnectorOAuthRefreshParams;
use ash_app_server_protocol::protocol::connectors::ConnectorOAuthStartParams;
use ash_app_server_protocol::protocol::connectors::ConnectorOAuthStartResult;
use ash_app_server_protocol::protocol::connectors::ConnectorSetEnabledParams;
use ash_app_server_protocol::protocol::dictation::DictationBackend;
use ash_app_server_protocol::protocol::dictation::DictationModelParams;
use ash_app_server_protocol::protocol::dictation::DictationModelStartParams;
use ash_app_server_protocol::protocol::dictation::DictationModelStatus;
use ash_app_server_protocol::protocol::dictation::DictationResourceParams;
use ash_app_server_protocol::protocol::dictation::DictationStartParams;
use ash_app_server_protocol::protocol::dictation::DictationStopResult;
use ash_app_server_protocol::protocol::diff::DiffComputeParams;
use ash_app_server_protocol::protocol::diff::DiffComputeResult;
use ash_app_server_protocol::protocol::environment::{
    EnvDirsSetParams, EnvDirsSetResult, SessionDirAddParams, SessionDirAddResult,
    SessionDirListParams, SessionDirListResult, SessionDirMoveParams, SessionDirMoveResult,
    SessionDirMutationResult, SessionDirRemoveParams, SessionDirectoryGrantSetParams,
};
use ash_app_server_protocol::protocol::error::AppServerErrorData;
use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsAcquireCapabilityParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsAcquiredCapabilityDto;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsArtifactHandleDto;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsDownloadParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsGetParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsInstallParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsInstalledPackageDto;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsListInstalledResult;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsOpenResourceParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsPackageDetailsDto;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsReleaseCapabilityParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsResourceContentDto;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsSearchParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsSearchResult;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsUninstallParams;
use ash_app_server_protocol::protocol::extension_packages::ExtensionsUpdateParams;
use ash_app_server_protocol::protocol::fs::{
    FsGetMetadataParams, FsGetMetadataResult, FsReadBinaryFileParams, FsReadBinaryFileResult,
    FsReadDirectoryParams, FsReadDirectoryResult, FsReadFileParams, FsReadFileResult,
    FsResolvePathParams, FsResolvePathResult, FsWriteFileParams, FsWriteFileResult,
};
use ash_app_server_protocol::protocol::git::GitStatusResult;
use ash_app_server_protocol::protocol::git::{
    GitBranchCreateParams, GitBranchDeleteParams, GitBranchListResult, GitBranchSwitchParams,
    GitCommitParams, GitCommitResult, GitOperationResult, GitPathsParams, GitRepositoriesResult,
    GitRepositoryParams, GitTextDiffResult, GitWorktreeCreateParams, GitWorktreeCreateResult,
    GitWorktreeDeleteParams, GitWorktreeListParams, GitWorktreeListResult,
    GitWorktreeResolveParams, GitWorktreeResolveResult,
};
use ash_app_server_protocol::protocol::initialize::{InitializeParams, InitializeResult};
use ash_app_server_protocol::protocol::language::LanguageCloseParams;
use ash_app_server_protocol::protocol::language::LanguageCompletionsParams;
use ash_app_server_protocol::protocol::language::LanguageCompletionsResult;
use ash_app_server_protocol::protocol::language::LanguageHoverParams;
use ash_app_server_protocol::protocol::language::LanguageHoverResult;
use ash_app_server_protocol::protocol::language::LanguageLocationsParams;
use ash_app_server_protocol::protocol::language::LanguageLocationsResult;
use ash_app_server_protocol::protocol::language::LanguageServersParams;
use ash_app_server_protocol::protocol::language::LanguageServersResult;
use ash_app_server_protocol::protocol::language::LanguageSynchronizeParams;
use ash_app_server_protocol::protocol::model::ModelListResult;
use ash_app_server_protocol::protocol::plugins::PluginCommandResultDto;
use ash_app_server_protocol::protocol::plugins::PluginListResult;
use ash_app_server_protocol::protocol::plugins::PluginPackageCommandParams;
use ash_app_server_protocol::protocol::projects::ProjectCreateParams;
use ash_app_server_protocol::protocol::projects::ProjectListParams;
use ash_app_server_protocol::protocol::projects::ProjectListResult;
use ash_app_server_protocol::protocol::projects::ProjectMutationResult;
use ash_app_server_protocol::protocol::projects::ProjectReadParams;
use ash_app_server_protocol::protocol::projects::ProjectReadResult;
use ash_app_server_protocol::protocol::projects::ProjectRootAddParams;
use ash_app_server_protocol::protocol::projects::ProjectSessionMutationParams;
use ash_app_server_protocol::protocol::provider::{ProviderApiKeySetResult, ProviderListResult};
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::protocol::resources::{
    ResourceMetadataParams, ResourceMetadataResult, ResourceReadParams, ResourceReadResult,
    ResourceReleaseParams,
};
use ash_app_server_protocol::protocol::search::{
    ContentSearchCancelParams, ContentSearchReadParams, ContentSearchReadResult,
    ContentSearchStartParams, ContentSearchStartResult,
};
use ash_app_server_protocol::protocol::secrets::SecretStorageMode;
use ash_app_server_protocol::protocol::secrets::SecretStorageModeSetParams;
use ash_app_server_protocol::protocol::secrets::SecretStorageStatusResult;
use ash_app_server_protocol::protocol::session::{
    SessionCreateParams, SessionListResult, SessionReadParams, SessionRequestParams,
    SessionRequestResult, SessionResult, SessionSubscribeParams, SessionSubscribeResult,
    SessionThreadReadParams, SessionThreadReadResult, SessionThreadSubscribeParams,
    SessionThreadSubscribeResult, SessionThreadUnsubscribeParams, SessionUnsubscribeParams,
};
use ash_app_server_protocol::protocol::skills::{
    SkillListParams, SkillListResult, SkillResourceOpenParams, SkillResourceOpenResult,
    SkillSetEnablementParams,
};
use ash_app_server_protocol::protocol::syntax::SyntaxAnalyzeParams;
use ash_app_server_protocol::protocol::syntax::SyntaxAnalyzeResult;
use ash_app_server_protocol::protocol::syntax::SyntaxCloseParams;
use ash_app_server_protocol::protocol::syntax::SyntaxOpenParams;
use ash_app_server_protocol::protocol::syntax::SyntaxUpdateParams;
use ash_app_server_protocol::protocol::terminal::TerminalAttachParams;
use ash_app_server_protocol::protocol::terminal::TerminalAttachResult;
use ash_app_server_protocol::protocol::terminal::TerminalCloseParams;
use ash_app_server_protocol::protocol::terminal::TerminalCreateInSessionDirectoryParams;
use ash_app_server_protocol::protocol::terminal::TerminalCreateParams;
use ash_app_server_protocol::protocol::terminal::TerminalCreateResult;
use ash_app_server_protocol::protocol::terminal::TerminalProfileListResult;
use ash_app_server_protocol::protocol::terminal::TerminalReadParams;
use ash_app_server_protocol::protocol::terminal::TerminalReadResult;
use ash_app_server_protocol::protocol::terminal::TerminalResizeParams;
use ash_app_server_protocol::protocol::terminal::TerminalWriteParams;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesCommitParams;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesListParams;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesListResult;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesMutationParams;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesMutationResult;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesReadFileParams;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesReadFileResult;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesReadParams;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesReadResult;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesSummaryFileParams;
use ash_app_server_protocol::protocol::turn_changes::TurnChangesSummaryResult;
use ash_app_server_protocol::rpc::{JsonRpcId, JsonRpcRequest, JsonRpcResponse};
use serde::Serialize;
use serde::Serializer;
use serde::ser::SerializeStruct;
use serde_json::Value;
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use zeroize::Zeroize;
use zeroize::Zeroizing;

#[cfg(feature = "in-process")]
pub use ash_app_server::LocalConnectorRuntime;
#[cfg(feature = "in-process")]
pub use ash_app_server::SessionStateMode;
#[cfg(feature = "in-process")]
pub use in_process::{
    InProcessAppServer, InProcessClientOptions, InProcessTransport, open_in_process_app_server,
    start_in_process_client,
};
pub use notification::ServerNotification;
pub use session::{
    AppServerEvent, AppServerEvents, AppServerRequestHandle, AppServerSession,
    ConnectionCloseReason, ShutdownError, StdioAppServerCommand, TakeEventsError,
};

/// Exchanges one complete JSON-RPC request with a connected app-server transport.
///
/// Implementations must preserve request/response pairing for a single connection and must not
/// return notifications as if they were responses to this client call. Implementations buffer
/// causally emitted notifications until `drain_notifications` is called.
pub trait JsonRpcTransport: Send {
    fn round_trip(
        &mut self,
        request: &str,
    ) -> impl Future<Output = Result<String, ClientError>> + Send;

    fn drain_notifications(&mut self) -> Result<Vec<String>, ClientError> {
        Ok(Vec::new())
    }
}

pub struct AppServerClient<T> {
    transport: T,
    next_request_id: Arc<AtomicU64>,
    initialization: Arc<OnceLock<InitializeResult>>,
}

/// Client-owned API-token request whose secret and encoded wire buffer are cleared after one call.
pub struct ConnectorApiTokenConnectRequest {
    pub command_id: String,
    pub expected_generation: u64,
    pub connector_id: String,
    pub connection_generation: u64,
    pub account_id: String,
    pub account_display_name: String,
    api_token: Zeroizing<String>,
}

/// Client-owned provider API-key request whose secret and encoded wire buffer are cleared.
pub struct ProviderApiKeySetRequest {
    pub connection: String,
    api_key: Zeroizing<String>,
}

impl ProviderApiKeySetRequest {
    pub fn new(connection: String, api_key: String) -> Self {
        Self {
            connection,
            api_key: Zeroizing::new(api_key),
        }
    }
}

impl fmt::Debug for ProviderApiKeySetRequest {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ProviderApiKeySetRequest")
            .field("connection", &self.connection)
            .field("api_key", &"[REDACTED]")
            .finish()
    }
}

impl Serialize for ProviderApiKeySetRequest {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut request = serializer.serialize_struct("ProviderApiKeySetRequest", 2)?;
        request.serialize_field("connection", &self.connection)?;
        request.serialize_field("apiKey", self.api_key.as_str())?;
        request.end()
    }
}

impl ConnectorApiTokenConnectRequest {
    pub fn new(
        command_id: String,
        expected_generation: u64,
        connector_id: String,
        connection_generation: u64,
        account_id: String,
        account_display_name: String,
        api_token: String,
    ) -> Self {
        Self {
            command_id,
            expected_generation,
            connector_id,
            connection_generation,
            account_id,
            account_display_name,
            api_token: Zeroizing::new(api_token),
        }
    }
}

impl fmt::Debug for ConnectorApiTokenConnectRequest {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ConnectorApiTokenConnectRequest")
            .field("command_id", &self.command_id)
            .field("expected_generation", &self.expected_generation)
            .field("connector_id", &self.connector_id)
            .field("connection_generation", &self.connection_generation)
            .field("account_id", &self.account_id)
            .field("account_display_name", &self.account_display_name)
            .field("api_token", &"[REDACTED]")
            .finish()
    }
}

impl Serialize for ConnectorApiTokenConnectRequest {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut request = serializer.serialize_struct("ConnectorApiTokenConnectRequest", 7)?;
        request.serialize_field("commandId", &self.command_id)?;
        request.serialize_field("expectedGeneration", &self.expected_generation)?;
        request.serialize_field("connectorId", &self.connector_id)?;
        request.serialize_field("connectionGeneration", &self.connection_generation)?;
        request.serialize_field("accountId", &self.account_id)?;
        request.serialize_field("accountDisplayName", &self.account_display_name)?;
        request.serialize_field("apiToken", self.api_token.as_str())?;
        request.end()
    }
}

/// Client-owned OAuth callback whose state, code, and encoded wire buffer are one-shot.
pub struct ConnectorOAuthCompleteRequest {
    pub flow_id: String,
    pub issuer: Option<String>,
    state: Zeroizing<String>,
    authorization_code: Zeroizing<String>,
}

impl ConnectorOAuthCompleteRequest {
    pub fn new(flow_id: String, state: String, authorization_code: String) -> Self {
        Self {
            flow_id,
            issuer: None,
            state: Zeroizing::new(state),
            authorization_code: Zeroizing::new(authorization_code),
        }
    }
}

impl fmt::Debug for ConnectorOAuthCompleteRequest {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("ConnectorOAuthCompleteRequest")
            .field("flow_id", &self.flow_id)
            .field("state", &"[REDACTED]")
            .field("authorization_code", &"[REDACTED]")
            .finish()
    }
}

impl Serialize for ConnectorOAuthCompleteRequest {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut request = serializer.serialize_struct(
            "ConnectorOAuthCompleteRequest",
            3 + usize::from(self.issuer.is_some()),
        )?;
        if let Some(issuer) = &self.issuer {
            request.serialize_field("issuer", issuer)?;
        }
        request.serialize_field("flowId", &self.flow_id)?;
        request.serialize_field("state", self.state.as_str())?;
        request.serialize_field("authorizationCode", self.authorization_code.as_str())?;
        request.end()
    }
}

impl<T: Clone> Clone for AppServerClient<T> {
    fn clone(&self) -> Self {
        Self {
            transport: self.transport.clone(),
            next_request_id: Arc::clone(&self.next_request_id),
            initialization: Arc::clone(&self.initialization),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ClientError {
    Transport(String),
    Protocol(String),
    /// The server is retiring its current generation; a later connection may succeed.
    ServerShuttingDown,
    Server {
        code: i64,
        message: String,
    },
}

impl<T: JsonRpcTransport> AppServerClient<T> {
    pub fn new(transport: T) -> Self {
        Self {
            transport,
            next_request_id: Arc::new(AtomicU64::new(1)),
            initialization: Arc::new(OnceLock::new()),
        }
    }

    pub async fn initialize(
        &mut self,
        params: InitializeParams,
    ) -> Result<InitializeResult, ClientError> {
        let initialization: InitializeResult = self.call(ClientMethod::Initialize, params).await?;
        self.initialization
            .set(initialization.clone())
            .map_err(|_| {
                ClientError::Protocol("App Server client is already initialized".into())
            })?;
        Ok(initialization)
    }

    /// Returns the immutable server snapshot captured by the successful initialize handshake.
    pub fn initialization(&self) -> Result<&InitializeResult, ClientError> {
        self.initialization.get().ok_or_else(|| {
            ClientError::Protocol(
                "App Server client has not completed the initialize handshake".into(),
            )
        })
    }

    pub async fn set_env_dirs(
        &mut self,
        params: EnvDirsSetParams,
    ) -> Result<EnvDirsSetResult, ClientError> {
        self.call(ClientMethod::EnvDirsSet, params).await
    }

    pub async fn list_session_dirs(
        &mut self,
        params: SessionDirListParams,
    ) -> Result<SessionDirListResult, ClientError> {
        self.call(ClientMethod::SessionDirList, params).await
    }

    pub async fn add_session_dir(
        &mut self,
        params: SessionDirAddParams,
    ) -> Result<SessionDirAddResult, ClientError> {
        self.call(ClientMethod::SessionDirAdd, params).await
    }

    pub async fn move_session_dir(
        &mut self,
        params: SessionDirMoveParams,
    ) -> Result<SessionDirMoveResult, ClientError> {
        self.call(ClientMethod::SessionDirMove, params).await
    }

    pub async fn remove_session_dir(
        &mut self,
        params: SessionDirRemoveParams,
    ) -> Result<SessionDirMutationResult, ClientError> {
        self.call(ClientMethod::SessionDirRemove, params).await
    }

    pub async fn set_session_directory_grant(
        &mut self,
        params: SessionDirectoryGrantSetParams,
    ) -> Result<SessionDirMutationResult, ClientError> {
        self.call(ClientMethod::SessionDirectoryGrantSet, params)
            .await
    }

    /// Lists enabled, resolved language servers without starting their processes.
    pub async fn list_language_servers(
        &mut self,
        params: LanguageServersParams,
    ) -> Result<LanguageServersResult, ClientError> {
        self.call(ClientMethod::LanguageServers, params).await
    }

    /// Synchronizes one authoritative editor snapshot with the App Server language runtime.
    pub async fn synchronize_language_document(
        &mut self,
        params: LanguageSynchronizeParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::LanguageSynchronize, params).await
    }

    /// Releases one document from the App Server language runtime.
    pub async fn close_language_document(
        &mut self,
        params: LanguageCloseParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::LanguageClose, params).await
    }

    /// Requests hover content for one exact synchronized document revision.
    pub async fn language_hover(
        &mut self,
        params: LanguageHoverParams,
    ) -> Result<LanguageHoverResult, ClientError> {
        self.call(ClientMethod::LanguageHover, params).await
    }

    /// Requests completion candidates for one exact synchronized document revision.
    pub async fn language_completions(
        &mut self,
        params: LanguageCompletionsParams,
    ) -> Result<LanguageCompletionsResult, ClientError> {
        self.call(ClientMethod::LanguageCompletions, params).await
    }

    /// Requests cross-file locations from the App Server language runtime.
    pub async fn language_locations(
        &mut self,
        params: LanguageLocationsParams,
    ) -> Result<LanguageLocationsResult, ClientError> {
        self.call(ClientMethod::LanguageLocations, params).await
    }

    pub async fn resolve_file_path(
        &mut self,
        params: FsResolvePathParams,
    ) -> Result<FsResolvePathResult, ClientError> {
        self.call(ClientMethod::FsResolvePath, params).await
    }

    pub async fn read_directory(
        &mut self,
        params: FsReadDirectoryParams,
    ) -> Result<FsReadDirectoryResult, ClientError> {
        self.call(ClientMethod::FsReadDirectory, params).await
    }

    pub async fn get_file_metadata(
        &mut self,
        params: FsGetMetadataParams,
    ) -> Result<FsGetMetadataResult, ClientError> {
        self.call(ClientMethod::FsGetMetadata, params).await
    }

    pub async fn read_file(
        &mut self,
        params: FsReadFileParams,
    ) -> Result<FsReadFileResult, ClientError> {
        self.call(ClientMethod::FsReadFile, params).await
    }

    pub async fn read_binary_file(
        &mut self,
        params: FsReadBinaryFileParams,
    ) -> Result<FsReadBinaryFileResult, ClientError> {
        self.call(ClientMethod::FsReadBinaryFile, params).await
    }

    pub async fn write_file(
        &mut self,
        params: FsWriteFileParams,
    ) -> Result<FsWriteFileResult, ClientError> {
        self.call(ClientMethod::FsWriteFile, params).await
    }

    /// Lists the trusted shell profiles exposed by this App Server connection.
    pub async fn terminal_profile_list(
        &mut self,
    ) -> Result<TerminalProfileListResult, ClientError> {
        self.call(ClientMethod::TerminalProfileList, EmptyParams {})
            .await
    }

    /// Creates one App Server-owned interactive terminal at the current directory.
    pub async fn terminal_create(
        &mut self,
        params: TerminalCreateParams,
    ) -> Result<TerminalCreateResult, ClientError> {
        self.call(ClientMethod::TerminalCreate, params).await
    }

    /// Creates an interactive terminal at one session-authorized directory.
    pub async fn terminal_create_in_session_directory(
        &mut self,
        params: TerminalCreateInSessionDirectoryParams,
    ) -> Result<TerminalCreateResult, ClientError> {
        self.call(ClientMethod::TerminalCreateInSessionDirectory, params)
            .await
    }

    /// Reattaches a reconnectable terminal and returns its rotated recovery lease.
    pub async fn terminal_attach(
        &mut self,
        params: TerminalAttachParams,
    ) -> Result<TerminalAttachResult, ClientError> {
        self.call(ClientMethod::TerminalAttach, params).await
    }

    /// Writes one bounded UTF-8 input batch to an App Server-owned terminal.
    pub async fn terminal_write(&mut self, params: TerminalWriteParams) -> Result<(), ClientError> {
        self.call(ClientMethod::TerminalWrite, params).await
    }

    /// Resizes an App Server-owned terminal.
    pub async fn terminal_resize(
        &mut self,
        params: TerminalResizeParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::TerminalResize, params).await
    }

    /// Reads terminal output after the caller's last observed output and command sequences.
    pub async fn terminal_read(
        &mut self,
        params: TerminalReadParams,
    ) -> Result<TerminalReadResult, ClientError> {
        self.call(ClientMethod::TerminalRead, params).await
    }

    /// Closes an App Server-owned terminal.
    pub async fn terminal_close(&mut self, params: TerminalCloseParams) -> Result<(), ClientError> {
        self.call(ClientMethod::TerminalClose, params).await
    }

    pub async fn git_text_diff(&mut self) -> Result<GitTextDiffResult, ClientError> {
        self.call(ClientMethod::GitTextDiff, GitRepositoryParams::default())
            .await
    }

    pub async fn configure_issues(
        &mut self,
        params: ash_app_server_protocol::protocol::issues::IssueConfigureParams,
    ) -> Result<ash_app_server_protocol::protocol::config::ConfigCommandResult, ClientError> {
        self.call(ClientMethod::IssueConfigure, params).await
    }

    pub async fn list_issues(
        &mut self,
        params: ash_app_server_protocol::protocol::issues::IssueListParams,
    ) -> Result<ash_app_server_protocol::protocol::issues::IssueListResult, ClientError> {
        self.call(ClientMethod::IssueList, params).await
    }

    pub async fn read_issue(
        &mut self,
        params: ash_app_server_protocol::protocol::issues::IssueReadParams,
    ) -> Result<ash_app_server_protocol::protocol::issues::IssueReadResult, ClientError> {
        self.call(ClientMethod::IssueRead, params).await
    }

    pub async fn git_status(&mut self) -> Result<GitStatusResult, ClientError> {
        self.call(ClientMethod::GitStatus, GitRepositoryParams::default())
            .await
    }

    pub async fn git_repositories(&mut self) -> Result<GitRepositoriesResult, ClientError> {
        self.call(ClientMethod::GitRepositories, EmptyParams {})
            .await
    }

    pub async fn compute_diff(
        &mut self,
        params: DiffComputeParams,
    ) -> Result<DiffComputeResult, ClientError> {
        self.call(ClientMethod::DiffCompute, params).await
    }

    pub async fn analyze_syntax(
        &mut self,
        params: SyntaxAnalyzeParams,
    ) -> Result<SyntaxAnalyzeResult, ClientError> {
        self.call(ClientMethod::SyntaxAnalyze, params).await
    }

    pub async fn open_syntax(&mut self, params: SyntaxOpenParams) -> Result<(), ClientError> {
        self.call(ClientMethod::SyntaxOpen, params).await
    }

    pub async fn update_syntax(&mut self, params: SyntaxUpdateParams) -> Result<(), ClientError> {
        self.call(ClientMethod::SyntaxUpdate, params).await
    }

    pub async fn close_syntax(&mut self, params: SyntaxCloseParams) -> Result<(), ClientError> {
        self.call(ClientMethod::SyntaxClose, params).await
    }

    pub async fn list_git_branches(&mut self) -> Result<GitBranchListResult, ClientError> {
        self.call(ClientMethod::GitBranchList, GitRepositoryParams::default())
            .await
    }

    pub async fn switch_git_branch(
        &mut self,
        params: GitBranchSwitchParams,
    ) -> Result<GitOperationResult, ClientError> {
        self.call(ClientMethod::GitBranchSwitch, params).await
    }

    pub async fn create_git_branch(
        &mut self,
        params: GitBranchCreateParams,
    ) -> Result<GitBranchListResult, ClientError> {
        self.call(ClientMethod::GitBranchCreate, params).await
    }

    pub async fn delete_git_branch(
        &mut self,
        params: GitBranchDeleteParams,
    ) -> Result<GitBranchListResult, ClientError> {
        self.call(ClientMethod::GitBranchDelete, params).await
    }

    pub async fn create_git_worktree(
        &mut self,
        params: GitWorktreeCreateParams,
    ) -> Result<GitWorktreeCreateResult, ClientError> {
        self.call(ClientMethod::GitWorktreeCreate, params).await
    }

    pub async fn delete_git_worktree(
        &mut self,
        params: GitWorktreeDeleteParams,
    ) -> Result<GitWorktreeListResult, ClientError> {
        self.call(ClientMethod::GitWorktreeDelete, params).await
    }

    pub async fn list_git_worktrees(&mut self) -> Result<GitWorktreeListResult, ClientError> {
        self.call(
            ClientMethod::GitWorktreeList,
            GitWorktreeListParams::default(),
        )
        .await
    }

    pub async fn resolve_git_worktree(
        &mut self,
        params: GitWorktreeResolveParams,
    ) -> Result<GitWorktreeResolveResult, ClientError> {
        self.call(ClientMethod::GitWorktreeResolve, params).await
    }

    pub async fn list_projects(&mut self) -> Result<ProjectListResult, ClientError> {
        self.call(ClientMethod::ProjectList, ProjectListParams::default())
            .await
    }

    pub async fn read_directory_grants(
        &mut self,
        params: DirectoryGrantsReadParams,
    ) -> Result<DirectoryGrantsReadResult, ClientError> {
        self.call(ClientMethod::DirectoryGrantsRead, params).await
    }

    pub async fn read_project(
        &mut self,
        params: ProjectReadParams,
    ) -> Result<ProjectReadResult, ClientError> {
        self.call(ClientMethod::ProjectRead, params).await
    }

    pub async fn create_project(
        &mut self,
        params: ProjectCreateParams,
    ) -> Result<ProjectMutationResult, ClientError> {
        self.call(ClientMethod::ProjectCreate, params).await
    }

    pub async fn add_project_root(
        &mut self,
        params: ProjectRootAddParams,
    ) -> Result<ProjectMutationResult, ClientError> {
        self.call(ClientMethod::ProjectRootAdd, params).await
    }

    pub async fn link_project_session(
        &mut self,
        params: ProjectSessionMutationParams,
    ) -> Result<ProjectMutationResult, ClientError> {
        self.call(ClientMethod::ProjectSessionLink, params).await
    }

    pub async fn stage_git_paths(
        &mut self,
        params: GitPathsParams,
    ) -> Result<GitOperationResult, ClientError> {
        self.call(ClientMethod::GitStage, params).await
    }

    pub async fn unstage_git_paths(
        &mut self,
        params: GitPathsParams,
    ) -> Result<GitOperationResult, ClientError> {
        self.call(ClientMethod::GitUnstage, params).await
    }

    pub async fn discard_git_paths(
        &mut self,
        params: GitPathsParams,
    ) -> Result<GitOperationResult, ClientError> {
        self.call(ClientMethod::GitDiscardWorktree, params).await
    }

    pub async fn commit_git(
        &mut self,
        params: GitCommitParams,
    ) -> Result<GitCommitResult, ClientError> {
        self.call(ClientMethod::GitCommit, params).await
    }

    pub async fn push_git(&mut self) -> Result<GitOperationResult, ClientError> {
        self.call(ClientMethod::GitPush, GitRepositoryParams::default())
            .await
    }

    pub async fn list_turn_changes(
        &mut self,
        params: TurnChangesListParams,
    ) -> Result<TurnChangesListResult, ClientError> {
        self.call(ClientMethod::TurnChangesList, params).await
    }

    pub async fn summarize_thread_changes(
        &mut self,
        params: TurnChangesListParams,
    ) -> Result<TurnChangesSummaryResult, ClientError> {
        self.call(ClientMethod::TurnChangesSummary, params).await
    }

    pub async fn read_thread_change_file(
        &mut self,
        params: TurnChangesSummaryFileParams,
    ) -> Result<TurnChangesReadFileResult, ClientError> {
        self.call(ClientMethod::TurnChangesSummaryFile, params)
            .await
    }

    pub async fn read_turn_changes(
        &mut self,
        params: TurnChangesReadParams,
    ) -> Result<TurnChangesReadResult, ClientError> {
        self.call(ClientMethod::TurnChangesRead, params).await
    }

    pub async fn read_turn_changes_file(
        &mut self,
        params: TurnChangesReadFileParams,
    ) -> Result<TurnChangesReadFileResult, ClientError> {
        self.call(ClientMethod::TurnChangesReadFile, params).await
    }

    pub async fn generate_turn_commit_message(
        &mut self,
        params: TurnChangesMutationParams,
    ) -> Result<TurnChangesMutationResult, ClientError> {
        self.call(ClientMethod::TurnChangesGenerateMessage, params)
            .await
    }

    pub async fn commit_turn_changes(
        &mut self,
        params: TurnChangesCommitParams,
    ) -> Result<TurnChangesMutationResult, ClientError> {
        self.call(ClientMethod::TurnChangesCommit, params).await
    }

    pub async fn create_session(
        &mut self,
        params: SessionCreateParams,
    ) -> Result<SessionResult, ClientError> {
        self.call(ClientMethod::SessionCreate, params).await
    }

    pub async fn read_session(
        &mut self,
        params: SessionReadParams,
    ) -> Result<SessionResult, ClientError> {
        self.call(ClientMethod::SessionRead, params).await
    }

    /// Reads durable trace pages using independent cursors for each Thread.
    pub async fn read_session_trace(
        &mut self,
        params: ash_app_server_protocol::protocol::session::SessionTraceReadParams,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionTraceReadResult, ClientError>
    {
        self.call(ClientMethod::SessionTraceRead, params).await
    }

    pub async fn read_trace_diagnostics(
        &mut self,
        params: ash_app_server_protocol::protocol::session::SessionTraceDiagnosticsReadParams,
    ) -> Result<
        ash_app_server_protocol::protocol::session::SessionTraceDiagnosticsReadResult,
        ClientError,
    > {
        self.call(ClientMethod::SessionTraceDiagnosticsRead, params)
            .await
    }

    pub async fn read_trace_payload(
        &mut self,
        params: ash_app_server_protocol::protocol::session::SessionTracePayloadReadParams,
    ) -> Result<
        ash_app_server_protocol::protocol::session::SessionTracePayloadReadResult,
        ClientError,
    > {
        self.call(ClientMethod::SessionTracePayloadRead, params)
            .await
    }

    pub async fn read_trace_graph(
        &mut self,
        params: ash_app_server_protocol::protocol::session::SessionReadParams,
    ) -> Result<ash_app_server_protocol::protocol::session::SessionTraceGraphReadResult, ClientError>
    {
        self.call(ClientMethod::SessionTraceGraphRead, params).await
    }

    pub async fn read_voice_history(
        &mut self,
        query: ash_protocol::VoiceHistoryQuery,
    ) -> Result<ash_protocol::VoiceHistoryPage, ClientError> {
        self.call(ClientMethod::VoiceHistoryRead, query).await
    }

    pub async fn list_sessions_filtered(
        &mut self,
        params: ash_app_server_protocol::protocol::session::SessionListParams,
    ) -> Result<SessionListResult, ClientError> {
        self.call(ClientMethod::SessionList, params).await
    }

    pub async fn list_sessions(&mut self) -> Result<SessionListResult, ClientError> {
        self.call(ClientMethod::SessionList, EmptyParams {}).await
    }

    pub async fn subscribe_session(
        &mut self,
        params: SessionSubscribeParams,
    ) -> Result<SessionSubscribeResult, ClientError> {
        self.call(ClientMethod::SessionSubscribe, params).await
    }

    pub async fn read_approval_environment(
        &mut self,
        params: ash_app_server_protocol::protocol::approval_environment::ApprovalEnvironmentReadParams,
    ) -> Result<
        ash_app_server_protocol::protocol::approval_environment::ApprovalEnvironmentReadResult,
        ClientError,
    > {
        self.call(ClientMethod::ApprovalEnvironmentRead, params)
            .await
    }

    pub async fn scan_approval_environment(
        &mut self,
        params: ash_app_server_protocol::protocol::approval_environment::ApprovalEnvironmentScanParams,
    ) -> Result<
        ash_app_server_protocol::protocol::approval_environment::ApprovalEnvironmentScanResult,
        ClientError,
    > {
        self.call(ClientMethod::ApprovalEnvironmentScan, params)
            .await
    }

    pub async fn save_approval_environment(
        &mut self,
        params: ash_app_server_protocol::protocol::approval_environment::ApprovalEnvironmentSaveParams,
    ) -> Result<
        ash_app_server_protocol::protocol::approval_environment::ApprovalEnvironmentReadResult,
        ClientError,
    > {
        self.call(ClientMethod::ApprovalEnvironmentSave, params)
            .await
    }

    /// Discovers and explicitly attaches this client to a live editor window.
    pub async fn request_ide(
        &mut self,
        params: ash_app_server_protocol::protocol::ide::IdeRequest,
    ) -> Result<ash_app_server_protocol::protocol::ide::IdeResult, ClientError> {
        self.call(ClientMethod::IdeRequest, params).await
    }

    /// Sends the canonical typed mutation request scoped to one product Session.
    pub async fn request_session(
        &mut self,
        params: SessionRequestParams,
    ) -> Result<SessionRequestResult, ClientError> {
        self.call(ClientMethod::SessionRequest, params).await
    }

    pub async fn unsubscribe_session(
        &mut self,
        params: SessionUnsubscribeParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::SessionUnsubscribe, params).await
    }

    pub async fn message_checkpoints(
        &mut self,
        params: ash_app_server_protocol::protocol::session::MessageCheckpointsParams,
    ) -> Result<ash_app_server_protocol::protocol::session::MessageCheckpointsResult, ClientError>
    {
        self.call(ClientMethod::MessageCheckpoints, params).await
    }

    pub async fn read_session_thread(
        &mut self,
        params: SessionThreadReadParams,
    ) -> Result<SessionThreadReadResult, ClientError> {
        self.call(ClientMethod::SessionThreadRead, params).await
    }

    pub async fn read_context(
        &mut self,
        params: ash_app_server_protocol::protocol::model::ContextReadParams,
    ) -> Result<ash_app_server_protocol::protocol::model::ContextReadResult, ClientError> {
        self.call(ClientMethod::ContextRead, params).await
    }

    pub async fn subscribe_session_thread(
        &mut self,
        params: SessionThreadSubscribeParams,
    ) -> Result<SessionThreadSubscribeResult, ClientError> {
        self.call(ClientMethod::SessionThreadSubscribe, params)
            .await
    }

    pub async fn unsubscribe_session_thread(
        &mut self,
        params: SessionThreadUnsubscribeParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::SessionThreadUnsubscribe, params)
            .await
    }

    /// Reads redacted provider accounts without exposing credentials to the client.
    pub async fn read_accounts(&mut self) -> Result<AccountReadResult, ClientError> {
        self.call(ClientMethod::AccountRead, EmptyParams {}).await
    }

    /// Reads current quota for the selected provider account.
    pub async fn read_account_rate_limits(
        &mut self,
        params: AccountRateLimitsReadParams,
    ) -> Result<AccountRateLimitsReadResult, ClientError> {
        self.call(ClientMethod::AccountRateLimitsRead, params).await
    }

    /// Starts the provider-owned interactive sign-in flow.
    pub async fn start_account_login(
        &mut self,
        params: AccountLoginStartParams,
    ) -> Result<AccountLoginStartResult, ClientError> {
        self.call(ClientMethod::AccountLoginStart, params).await
    }

    /// Cancels a pending sign-in by its backend-issued identity.
    pub async fn cancel_account_login(
        &mut self,
        params: AccountLoginCancelParams,
    ) -> Result<AccountLoginCancelResult, ClientError> {
        self.call(ClientMethod::AccountLoginCancel, params).await
    }

    /// Removes only the selected provider's credentials from the Ash profile.
    pub async fn logout_account(
        &mut self,
        params: AccountLogoutParams,
    ) -> Result<AccountLogoutResult, ClientError> {
        self.call(ClientMethod::AccountLogout, params).await
    }

    pub async fn read_config(&mut self) -> Result<ConfigReadResult, ClientError> {
        self.call(ClientMethod::ConfigRead, EmptyParams {}).await
    }

    pub async fn list_connectors(&mut self) -> Result<ConnectorListResult, ClientError> {
        self.call(ClientMethod::ConnectorList, EmptyParams {}).await
    }

    pub async fn connect_connector_api_token(
        &mut self,
        params: ConnectorApiTokenConnectRequest,
    ) -> Result<ConnectorCommandResultDto, ClientError> {
        self.call_secret(ClientMethod::ConnectorApiTokenConnect, params)
            .await
    }

    pub async fn start_connector_oauth(
        &mut self,
        params: ConnectorOAuthStartParams,
    ) -> Result<ConnectorOAuthStartResult, ClientError> {
        self.call(ClientMethod::ConnectorOAuthStart, params).await
    }

    pub async fn complete_connector_oauth(
        &mut self,
        params: ConnectorOAuthCompleteRequest,
    ) -> Result<ConnectorCommandResultDto, ClientError> {
        self.call_secret(ClientMethod::ConnectorOAuthComplete, params)
            .await
    }

    pub async fn cancel_connector_oauth(
        &mut self,
        params: ConnectorOAuthCancelParams,
    ) -> Result<ConnectorCommandResultDto, ClientError> {
        self.call(ClientMethod::ConnectorOAuthCancel, params).await
    }

    pub async fn start_connector_device_oauth(
        &mut self,
        params: ConnectorDeviceOAuthStartParams,
    ) -> Result<ConnectorDeviceOAuthStartResult, ClientError> {
        self.call(ClientMethod::ConnectorDeviceOAuthStart, params)
            .await
    }

    pub async fn poll_connector_device_oauth(
        &mut self,
        params: ConnectorDeviceOAuthPollParams,
    ) -> Result<ConnectorDeviceOAuthPollResult, ClientError> {
        self.call(ClientMethod::ConnectorDeviceOAuthPoll, params)
            .await
    }

    pub async fn cancel_connector_device_oauth(
        &mut self,
        params: ConnectorOAuthCancelParams,
    ) -> Result<ConnectorCommandResultDto, ClientError> {
        self.call(ClientMethod::ConnectorDeviceOAuthCancel, params)
            .await
    }

    pub async fn refresh_connector_oauth(
        &mut self,
        params: ConnectorOAuthRefreshParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::ConnectorOAuthRefresh, params).await
    }

    pub async fn revoke_connector_oauth(
        &mut self,
        params: ConnectorDisconnectParams,
    ) -> Result<ConnectorDisconnectResultDto, ClientError> {
        self.call(ClientMethod::ConnectorOAuthRevoke, params).await
    }

    pub async fn set_connector_enabled(
        &mut self,
        params: ConnectorSetEnabledParams,
    ) -> Result<ConnectorCommandResultDto, ClientError> {
        self.call(ClientMethod::ConnectorSetEnabled, params).await
    }

    pub async fn disconnect_connector(
        &mut self,
        params: ConnectorDisconnectParams,
    ) -> Result<ConnectorDisconnectResultDto, ClientError> {
        self.call(ClientMethod::ConnectorDisconnect, params).await
    }

    pub async fn retry_connector_credential_cleanup(
        &mut self,
        params: ConnectorCredentialCleanupParams,
    ) -> Result<ConnectorCredentialCleanupDto, ClientError> {
        self.call(ClientMethod::ConnectorCredentialCleanupRetry, params)
            .await
    }

    pub async fn search_extension_packages(
        &mut self,
        params: ExtensionsSearchParams,
    ) -> Result<ExtensionsSearchResult, ClientError> {
        self.call(ClientMethod::ExtensionsSearch, params).await
    }

    pub async fn get_extension_package(
        &mut self,
        params: ExtensionsGetParams,
    ) -> Result<ExtensionsPackageDetailsDto, ClientError> {
        self.call(ClientMethod::ExtensionsGet, params).await
    }

    pub async fn download_extension_package(
        &mut self,
        params: ExtensionsDownloadParams,
    ) -> Result<ExtensionsArtifactHandleDto, ClientError> {
        self.call(ClientMethod::ExtensionsDownload, params).await
    }

    pub async fn install_extension_package(
        &mut self,
        params: ExtensionsInstallParams,
    ) -> Result<ExtensionsInstalledPackageDto, ClientError> {
        self.call(ClientMethod::ExtensionsInstall, params).await
    }

    pub async fn update_extension_package(
        &mut self,
        params: ExtensionsUpdateParams,
    ) -> Result<ExtensionsInstalledPackageDto, ClientError> {
        self.call(ClientMethod::ExtensionsUpdate, params).await
    }

    pub async fn uninstall_extension_package(
        &mut self,
        params: ExtensionsUninstallParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::ExtensionsUninstall, params).await
    }

    pub async fn list_installed_extension_packages(
        &mut self,
    ) -> Result<ExtensionsListInstalledResult, ClientError> {
        self.call(ClientMethod::ExtensionsListInstalled, EmptyParams {})
            .await
    }

    pub async fn acquire_extension_capability(
        &mut self,
        params: ExtensionsAcquireCapabilityParams,
    ) -> Result<ExtensionsAcquiredCapabilityDto, ClientError> {
        self.call(ClientMethod::ExtensionsAcquireCapability, params)
            .await
    }

    pub async fn release_extension_capability(
        &mut self,
        params: ExtensionsReleaseCapabilityParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::ExtensionsReleaseCapability, params)
            .await
    }

    pub async fn open_extension_resource(
        &mut self,
        params: ExtensionsOpenResourceParams,
    ) -> Result<ExtensionsResourceContentDto, ClientError> {
        self.call(ClientMethod::ExtensionsOpenResource, params)
            .await
    }

    pub async fn list_plugins(&mut self) -> Result<PluginListResult, ClientError> {
        self.call(ClientMethod::PluginList, EmptyParams {}).await
    }

    pub async fn enable_plugin(
        &mut self,
        params: PluginPackageCommandParams,
    ) -> Result<PluginCommandResultDto, ClientError> {
        self.call(ClientMethod::PluginEnable, params).await
    }

    pub async fn disable_plugin(
        &mut self,
        params: PluginPackageCommandParams,
    ) -> Result<PluginCommandResultDto, ClientError> {
        self.call(ClientMethod::PluginDisable, params).await
    }

    pub async fn grant_plugin(
        &mut self,
        params: PluginPackageCommandParams,
    ) -> Result<PluginCommandResultDto, ClientError> {
        self.call(ClientMethod::PluginGrant, params).await
    }

    pub async fn revoke_plugin_grant(
        &mut self,
        params: PluginPackageCommandParams,
    ) -> Result<PluginCommandResultDto, ClientError> {
        self.call(ClientMethod::PluginRevokeGrant, params).await
    }

    pub async fn uninstall_plugin(
        &mut self,
        params: PluginPackageCommandParams,
    ) -> Result<PluginCommandResultDto, ClientError> {
        self.call(ClientMethod::PluginUninstall, params).await
    }

    pub async fn update_model_preferences(
        &mut self,
        params: ash_app_server_protocol::protocol::model::ModelPreferencesUpdateParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::ModelPreferencesUpdate, params)
            .await
    }

    pub async fn list_models(&mut self) -> Result<ModelListResult, ClientError> {
        self.call(
            ClientMethod::ModelList,
            ash_app_server_protocol::protocol::model::ModelListParams::default(),
        )
        .await
    }

    pub async fn model_availability(
        &mut self,
        params: ash_app_server_protocol::protocol::model::ModelAvailabilityParams,
    ) -> Result<ash_app_server_protocol::protocol::model::ModelAvailabilityResult, ClientError>
    {
        self.call(ClientMethod::ModelAvailability, params).await
    }

    pub async fn list_provider_models(
        &mut self,
        provider: String,
    ) -> Result<ash_app_server_protocol::protocol::provider::ProviderModelsListResult, ClientError>
    {
        self.call(
            ClientMethod::ProviderModelsList,
            ash_app_server_protocol::protocol::provider::ProviderModelsListParams {
                connection: provider,
            },
        )
        .await
    }

    pub async fn list_providers(&mut self) -> Result<ProviderListResult, ClientError> {
        self.call(ClientMethod::ProviderList, EmptyParams {}).await
    }

    pub async fn read_secret_storage_status(
        &mut self,
    ) -> Result<SecretStorageStatusResult, ClientError> {
        self.call(ClientMethod::SecretsStatus, EmptyParams {}).await
    }

    pub async fn authorize_secret_storage(
        &mut self,
    ) -> Result<SecretStorageStatusResult, ClientError> {
        self.call(ClientMethod::SecretsAuthorize, EmptyParams {})
            .await
    }

    pub async fn set_secret_storage_mode(
        &mut self,
        mode: SecretStorageMode,
    ) -> Result<SecretStorageStatusResult, ClientError> {
        self.call(
            ClientMethod::SecretsStorageModeSet,
            SecretStorageModeSetParams { mode },
        )
        .await
    }

    pub async fn set_provider_api_key(
        &mut self,
        params: ProviderApiKeySetRequest,
    ) -> Result<ProviderApiKeySetResult, ClientError> {
        self.call_secret(ClientMethod::ProviderApiKeySet, params)
            .await
    }

    pub async fn update_config(
        &mut self,
        params: ConfigUpdateParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::ConfigUpdate, params).await
    }

    pub async fn configure_language_server(
        &mut self,
        params: LanguageServerConfigureParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::LanguageServerConfigure, params)
            .await
    }

    pub async fn remove_language_server_configuration(
        &mut self,
        params: LanguageServerRemoveParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::LanguageServerRemove, params).await
    }

    pub async fn configure_provider(
        &mut self,
        params: ProviderConfigureParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::ProviderConfigure, params).await
    }

    /// Lists configured service dependencies and their selected routes without HTTP probes.
    pub async fn read_network(
        &mut self,
    ) -> Result<ash_app_server_protocol::protocol::diagnostics::NetworkReadResult, ClientError>
    {
        self.call(ClientMethod::NetworkRead, &EmptyParams {}).await
    }

    /// Checks HTTP reachability and account usage through the server's production clients.
    pub async fn run_network_diagnostics(
        &mut self,
    ) -> Result<
        ash_app_server_protocol::protocol::diagnostics::NetworkDiagnosticsRunResult,
        ClientError,
    > {
        self.call(ClientMethod::NetworkDiagnosticsRun, &EmptyParams {})
            .await
    }

    /// Probes the current form without saving it. Secret serialization is outbound-only.
    pub async fn probe_provider(
        &mut self,
        config: ash_app_server_protocol::protocol::config::ProviderConfigDto,
        api_key: Option<String>,
        model: Option<String>,
    ) -> Result<ash_app_server_protocol::protocol::provider::ProviderProbeResult, ClientError> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Probe<'a> {
            config: ash_app_server_protocol::protocol::config::ProviderConfigDto,
            api_key: Option<&'a str>,
            model: Option<String>,
        }
        let key = api_key.map(zeroize::Zeroizing::new);
        self.call_secret(
            ClientMethod::ProviderProbe,
            Probe {
                config,
                api_key: key.as_ref().map(|key| key.as_str()),
                model,
            },
        )
        .await
    }

    pub async fn remove_provider(
        &mut self,
        params: ProviderRemoveParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::ProviderRemove, params).await
    }

    pub async fn upsert_mcp_server(
        &mut self,
        params: McpServerUpsertParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::McpServerUpsert, params).await
    }

    pub async fn remove_mcp_server(
        &mut self,
        params: McpServerRemoveParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::McpServerRemove, params).await
    }

    pub async fn set_mcp_server_enablement(
        &mut self,
        params: McpServerSetEnablementParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::McpServerSetEnablement, params)
            .await
    }

    pub async fn list_hooks(
        &mut self,
        params: ash_app_server_protocol::protocol::config::HookListParams,
    ) -> Result<ash_app_server_protocol::protocol::config::HookListResult, ClientError> {
        self.call(ClientMethod::HookList, params).await
    }

    pub async fn upsert_hook(
        &mut self,
        params: HookUpsertParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::HookUpsert, params).await
    }

    pub async fn remove_hook(
        &mut self,
        params: HookRemoveParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::HookRemove, params).await
    }

    pub async fn set_hook_enablement(
        &mut self,
        params: HookSetEnablementParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::HookSetEnablement, params).await
    }

    pub async fn add_skill_source(
        &mut self,
        params: SkillSourceAddParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::SkillSourceAdd, params).await
    }

    pub async fn remove_skill_source(
        &mut self,
        params: SkillSourceRemoveParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::SkillSourceRemove, params).await
    }

    pub async fn set_skill_source_enablement(
        &mut self,
        params: SkillSourceSetEnablementParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::SkillSourceSetEnablement, params)
            .await
    }

    pub async fn list_skills(
        &mut self,
        params: SkillListParams,
    ) -> Result<SkillListResult, ClientError> {
        self.call(ClientMethod::SkillList, params).await
    }

    pub async fn set_skill_enablement(
        &mut self,
        params: SkillSetEnablementParams,
    ) -> Result<ConfigCommandResult, ClientError> {
        self.call(ClientMethod::SkillSetEnablement, params).await
    }

    pub async fn open_skill_resource(
        &mut self,
        params: SkillResourceOpenParams,
    ) -> Result<SkillResourceOpenResult, ClientError> {
        self.call(ClientMethod::SkillResourceOpen, params).await
    }

    pub async fn start_memory_diagnostics(
        &mut self,
        params: ash_memory_diagnostics::MemoryStart,
    ) -> Result<ash_memory_diagnostics::MemoryReport, ClientError> {
        self.call(ClientMethod::MemoryDiagnosticsStart, params)
            .await
    }

    pub async fn read_memory_diagnostics(
        &mut self,
        params: ash_app_server_protocol::protocol::memory_diagnostics::MemoryDiagnosticsSessionParams,
    ) -> Result<ash_memory_diagnostics::MemoryReport, ClientError> {
        self.call(ClientMethod::MemoryDiagnosticsRead, params).await
    }

    pub async fn stop_memory_diagnostics(
        &mut self,
        params: ash_app_server_protocol::protocol::memory_diagnostics::MemoryDiagnosticsSessionParams,
    ) -> Result<ash_memory_diagnostics::MemoryReport, ClientError> {
        self.call(ClientMethod::MemoryDiagnosticsStop, params).await
    }

    pub async fn submit_memory_diagnostics(
        &mut self,
        params: ash_memory_diagnostics::MemoryEvidence,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::MemoryDiagnosticsSubmit, params)
            .await
    }

    pub async fn export_memory_diagnostics(
        &mut self,
        params: ash_app_server_protocol::protocol::memory_diagnostics::MemoryDiagnosticsSessionParams,
    ) -> Result<ResourceMetadataResult, ClientError> {
        self.call(ClientMethod::MemoryDiagnosticsExport, params)
            .await
    }

    pub async fn export_memory_bytes(&mut self, session_id: String) -> Result<Vec<u8>, String> {
        use base64::Engine;
        let metadata = self
            .export_memory_diagnostics(
                ash_app_server_protocol::protocol::memory_diagnostics::MemoryDiagnosticsSessionParams {
                    session_id,
                },
            ).await
            .map_err(|error| error.to_string())?;
        let result = async {
            let mut bytes = Vec::new();
            while bytes.len() < metadata.size {
                let chunk = self
                    .read_resource(ResourceReadParams {
                        resource_id: metadata.resource_id.clone(),
                        offset: bytes.len(),
                        max_bytes: 262144,
                    })
                    .await
                    .map_err(|error| error.to_string())?;
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(chunk.data_base64)
                    .map_err(|error| error.to_string())?;
                if decoded.is_empty()
                    || decoded.len() != chunk.decoded_length
                    || bytes.len() + decoded.len() > metadata.size
                {
                    return Err("invalid diagnostic report chunk".into());
                }
                bytes.extend(decoded);
            }
            Ok(bytes)
        }
        .await;
        let released = self
            .release_resource(ResourceReleaseParams {
                resource_id: metadata.resource_id,
            })
            .await
            .map_err(|error| error.to_string());
        match (result, released) {
            (Ok(bytes), Ok(())) => Ok(bytes),
            (Err(error), _) | (_, Err(error)) => Err(error),
        }
    }

    pub async fn resource_metadata(
        &mut self,
        params: ResourceMetadataParams,
    ) -> Result<ResourceMetadataResult, ClientError> {
        self.call(ClientMethod::ResourceMetadata, params).await
    }

    pub async fn read_resource(
        &mut self,
        params: ResourceReadParams,
    ) -> Result<ResourceReadResult, ClientError> {
        self.call(ClientMethod::ResourceRead, params).await
    }

    pub async fn release_resource(
        &mut self,
        params: ResourceReleaseParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::ResourceRelease, params).await
    }

    pub async fn start_attachment_upload(
        &mut self,
        params: AttachmentUploadStartParams,
    ) -> Result<AttachmentUploadStartResult, ClientError> {
        self.call(ClientMethod::AttachmentUploadStart, params).await
    }

    pub async fn write_attachment_upload(
        &mut self,
        params: AttachmentUploadWriteParams,
    ) -> Result<AttachmentUploadWriteResult, ClientError> {
        self.call(ClientMethod::AttachmentUploadWrite, params).await
    }

    pub async fn finish_attachment_upload(
        &mut self,
        params: AttachmentUploadFinishParams,
    ) -> Result<AttachmentMaterializeResult, ClientError> {
        self.call(ClientMethod::AttachmentUploadFinish, params)
            .await
    }

    pub async fn cancel_attachment_upload(
        &mut self,
        params: AttachmentUploadCancelParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::AttachmentUploadCancel, params)
            .await
    }

    pub async fn import_remote_attachment(
        &mut self,
        params: AttachmentImportRemoteParams,
    ) -> Result<AttachmentMaterializeResult, ClientError> {
        self.call(ClientMethod::AttachmentImportRemote, params)
            .await
    }

    pub async fn start_content_search(
        &mut self,
        params: ContentSearchStartParams,
    ) -> Result<ContentSearchStartResult, ClientError> {
        self.call(ClientMethod::ContentSearchStart, params).await
    }

    pub async fn read_content_search(
        &mut self,
        params: ContentSearchReadParams,
    ) -> Result<ContentSearchReadResult, ClientError> {
        self.call(ClientMethod::ContentSearchRead, params).await
    }

    pub async fn cancel_content_search(
        &mut self,
        params: ContentSearchCancelParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::ContentSearchCancel, params).await
    }

    pub fn drain_notifications(&mut self) -> Result<Vec<ServerNotification>, ClientError> {
        self.transport
            .drain_notifications()?
            .into_iter()
            .map(|raw| notification::decode(&raw))
            .collect()
    }

    pub async fn start_dictation(
        &mut self,
        resource_id: String,
        backend: DictationBackend,
    ) -> Result<(), ClientError> {
        self.call(
            ClientMethod::DictationStart,
            DictationStartParams {
                resource_id,
                backend,
                language: None,
                input_device: None,
                audio_input: None,
            },
        )
        .await
    }

    pub async fn stop_dictation(
        &mut self,
        resource_id: String,
    ) -> Result<DictationStopResult, ClientError> {
        self.call(
            ClientMethod::DictationStop,
            DictationResourceParams { resource_id },
        )
        .await
    }

    /// Cancels dictation and discards its final transcript. If a stop request is already
    /// running, wait for that response as well to confirm capture has been released.
    pub async fn cancel_dictation(&mut self, resource_id: String) -> Result<(), ClientError> {
        self.call(
            ClientMethod::DictationCancel,
            DictationResourceParams { resource_id },
        )
        .await
    }

    pub async fn read_dictation_model(
        &mut self,
        model_id: String,
    ) -> Result<DictationModelStatus, ClientError> {
        self.call(
            ClientMethod::DictationModelRead,
            DictationModelParams { model_id },
        )
        .await
    }

    /// Returns after acceptance; progress and the terminal outcome arrive on this connection.
    pub async fn start_dictation_model(
        &mut self,
        params: DictationModelStartParams,
    ) -> Result<(), ClientError> {
        self.call(ClientMethod::DictationModelStart, params).await
    }

    /// Returns only after the model worker has stopped and released its installation lock.
    pub async fn stop_dictation_model(&mut self, resource_id: String) -> Result<(), ClientError> {
        self.call(
            ClientMethod::DictationModelStop,
            DictationResourceParams { resource_id },
        )
        .await
    }

    pub fn into_transport(self) -> T {
        self.transport
    }

    async fn call<P: serde::Serialize, R: for<'a> serde::Deserialize<'a>>(
        &mut self,
        method: ClientMethod,
        params: P,
    ) -> Result<R, ClientError> {
        let request_id = self.next_request_id.fetch_add(1, Ordering::Relaxed);
        let params = serde_json::to_value(params)
            .map_err(|error| ClientError::Protocol(error.to_string()))?;
        let request = JsonRpcRequest::new(
            JsonRpcId::Number(request_id),
            method.as_str().into(),
            params,
        );
        let encoded_request = serde_json::to_string(&request)
            .map_err(|error| ClientError::Protocol(error.to_string()))?;
        let raw_response = self.transport.round_trip(&encoded_request).await?;
        let response: JsonRpcResponse<Value, Value> = serde_json::from_str(&raw_response)
            .map_err(|error| ClientError::Protocol(error.to_string()))?;
        let response_id = match &response {
            JsonRpcResponse::Success(response) => &response.id,
            JsonRpcResponse::Failure(response) => &response.id,
        };
        if response_id != &JsonRpcId::Number(request_id) {
            return Err(ClientError::Protocol(
                "response id did not match request".into(),
            ));
        }
        match response {
            JsonRpcResponse::Success(response) => serde_json::from_value(response.result)
                .map_err(|error| ClientError::Protocol(error.to_string())),
            JsonRpcResponse::Failure(response) => Err(server_error(&response.error)),
        }
    }

    async fn call_secret<P: Serialize, R: for<'a> serde::Deserialize<'a>>(
        &mut self,
        method: ClientMethod,
        params: P,
    ) -> Result<R, ClientError> {
        let request_id = self.next_request_id.fetch_add(1, Ordering::Relaxed);
        let request = JsonRpcRequest::new(
            JsonRpcId::Number(request_id),
            method.as_str().into(),
            params,
        );
        let mut encoded_request = Zeroizing::new(
            serde_json::to_string(&request)
                .map_err(|error| ClientError::Protocol(error.to_string()))?,
        );
        let raw_response = self.transport.round_trip(encoded_request.as_str()).await?;
        encoded_request.zeroize();
        decode_call_response(request_id, &raw_response)
    }
}

fn decode_call_response<R: for<'a> serde::Deserialize<'a>>(
    request_id: u64,
    raw_response: &str,
) -> Result<R, ClientError> {
    let response: JsonRpcResponse<Value, Value> = serde_json::from_str(raw_response)
        .map_err(|error| ClientError::Protocol(error.to_string()))?;
    let response_id = match &response {
        JsonRpcResponse::Success(response) => &response.id,
        JsonRpcResponse::Failure(response) => &response.id,
    };
    if response_id != &JsonRpcId::Number(request_id) {
        return Err(ClientError::Protocol(
            "response id did not match request".into(),
        ));
    }
    match response {
        JsonRpcResponse::Success(response) => serde_json::from_value(response.result)
            .map_err(|error| ClientError::Protocol(error.to_string())),
        JsonRpcResponse::Failure(response) => Err(server_error(&response.error)),
    }
}

fn server_error(error: &Value) -> ClientError {
    let is_stopping = error
        .get("data")
        .and_then(|data| serde_json::from_value::<AppServerErrorData>(data.clone()).ok())
        .is_some_and(|data| data.kind == AppServerErrorName::ServerShuttingDown);
    if error.get("code").and_then(Value::as_i64) == Some(-32600) && is_stopping {
        return ClientError::ServerShuttingDown;
    }
    ClientError::Server {
        code: error.get("code").and_then(Value::as_i64).unwrap_or(-32000),
        message: error
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("unknown error")
            .into(),
    }
}

impl fmt::Display for ClientError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Transport(message) => write!(formatter, "transport error: {message}"),
            Self::Protocol(message) => write!(formatter, "protocol error: {message}"),
            Self::ServerShuttingDown => formatter.write_str("Local App Server daemon is stopping"),
            Self::Server { code, message } => {
                write!(formatter, "server error {code}: {message}")
            }
        }
    }
}

impl std::error::Error for ClientError {}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;

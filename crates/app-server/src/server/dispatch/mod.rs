use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::Context;
use std::task::Poll;

use ash_app_server_protocol::protocol::error::AppServerErrorName;
use ash_app_server_protocol::protocol::initialize::TransportHelloResult;
use ash_app_server_protocol::protocol::registry::ClientMethod;
use ash_app_server_protocol::protocol::registry::client_method;
use ash_app_server_protocol::rpc::JsonRpcRequest;
use ash_async_utils::CancellationToken;
use serde_json::Value;

use super::AppServer;
use super::ConnectionState;
use super::RequestTiming;
use super::RpcError;
use super::decode;
use super::git_runtime;
use super::request_dispatch;
use super::request_dispatch::Reply;
use super::result;

mod config_accounts;
mod connectors_mcp;
mod debug_testing;
mod extensions;
mod filesystem_syntax;
mod git_read;
mod git_write;
mod language;
mod media;
mod memories_symphony;
mod projects_workflows;
mod search_terminal;
mod sessions;
mod turns_runtime;
mod workspace_collab;

use config_accounts::ConfigAccountsAsyncMethod;
use config_accounts::ConfigAccountsMethod;
use config_accounts::ConfigAccountsSyncMethod;
use connectors_mcp::ConnectorsMcpAsyncMethod;
use connectors_mcp::ConnectorsMcpMethod;
use connectors_mcp::ConnectorsMcpSyncMethod;
use debug_testing::DebugTestingAsyncMethod;
use debug_testing::DebugTestingMethod;
use debug_testing::DebugTestingSyncMethod;
use extensions::ExtensionsAsyncMethod;
use extensions::ExtensionsMethod;
use extensions::ExtensionsSyncMethod;
use filesystem_syntax::FilesystemSyntaxAsyncMethod;
use filesystem_syntax::FilesystemSyntaxMethod;
use filesystem_syntax::FilesystemSyntaxSyncMethod;
use git_read::GitReadAsyncMethod;
use git_read::GitReadMethod;
use git_read::GitReadSyncMethod;
use git_write::GitWriteAsyncMethod;
use git_write::GitWriteMethod;
use git_write::GitWriteSyncMethod;
use language::LanguageAsyncMethod;
use language::LanguageMethod;
use language::LanguageSyncMethod;
use media::MediaAsyncMethod;
use media::MediaMethod;
use media::MediaSyncMethod;
use memories_symphony::MemoriesSymphonyAsyncMethod;
use memories_symphony::MemoriesSymphonyMethod;
use memories_symphony::MemoriesSymphonySyncMethod;
use projects_workflows::ProjectsWorkflowsAsyncMethod;
use projects_workflows::ProjectsWorkflowsMethod;
use projects_workflows::ProjectsWorkflowsSyncMethod;
use search_terminal::SearchTerminalAsyncMethod;
use search_terminal::SearchTerminalMethod;
use search_terminal::SearchTerminalSyncMethod;
use sessions::SessionsAsyncMethod;
use sessions::SessionsMethod;
use sessions::SessionsSyncMethod;
use turns_runtime::TurnsRuntimeAsyncMethod;
use turns_runtime::TurnsRuntimeMethod;
use turns_runtime::TurnsRuntimeSyncMethod;
use workspace_collab::WorkspaceCollabAsyncMethod;
use workspace_collab::WorkspaceCollabMethod;
use workspace_collab::WorkspaceCollabSyncMethod;

/// Compact request dispatch future that executes synchronous handlers inline
/// and isolates each asynchronous domain in its own compilation unit.
pub(super) enum DispatchFuture<'f, 'r> {
    Ready(Option<Result<Reply<'r>, RpcError>>),
    Pending(Pin<Box<dyn Future<Output = Result<Reply<'r>, RpcError>> + Send + 'f>>),
}

impl<'f, 'r> DispatchFuture<'f, 'r> {
    pub(super) fn ready(response: Result<Value, RpcError>) -> Self {
        Self::Ready(Some(response.map(Reply::Value)))
    }
}

impl<'f, 'r> Future for DispatchFuture<'f, 'r> {
    type Output = Result<Reply<'r>, RpcError>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        match self.get_mut() {
            Self::Ready(result) => Poll::Ready(
                result
                    .take()
                    .expect("DispatchFuture polled after completion"),
            ),
            Self::Pending(future) => future.as_mut().poll(cx),
        }
    }
}

enum ClientRoute {
    TransportHello,
    Initialize,
    Domain(DomainRoute),
}

enum DomainRoute {
    WorkspaceCollab(WorkspaceCollabMethod),
    Sessions(SessionsMethod),
    TurnsRuntime(TurnsRuntimeMethod),
    ProjectsWorkflows(ProjectsWorkflowsMethod),
    MemoriesSymphony(MemoriesSymphonyMethod),
    ConfigAccounts(ConfigAccountsMethod),
    ConnectorsMcp(ConnectorsMcpMethod),
    Extensions(ExtensionsMethod),
    Media(MediaMethod),
    FilesystemSyntax(FilesystemSyntaxMethod),
    Language(LanguageMethod),
    GitRead(GitReadMethod),
    GitWrite(GitWriteMethod),
    SearchTerminal(SearchTerminalMethod),
    DebugTesting(DebugTestingMethod),
}

fn route_client_method(method: ClientMethod) -> ClientRoute {
    match method {
        ClientMethod::TransportHello => ClientRoute::TransportHello,
        ClientMethod::Initialize => ClientRoute::Initialize,
        ClientMethod::StorageWorktreeConfigure => {
            ClientRoute::Domain(DomainRoute::WorkspaceCollab(WorkspaceCollabMethod::Sync(
                WorkspaceCollabSyncMethod::StorageWorktreeConfigure,
            )))
        }
        ClientMethod::BrowserConfigure => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::BrowserConfigure),
        )),
        ClientMethod::BrowserFaviconCancel => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::BrowserFaviconCancel),
        )),
        ClientMethod::RoomStatus => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::RoomStatus),
        )),
        ClientMethod::RoomOpen => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::RoomOpen),
        )),
        ClientMethod::RoomSubmit => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::RoomSubmit),
        )),
        ClientMethod::RoomPresencePublish => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::RoomPresencePublish),
        )),
        ClientMethod::RoomPresenceRead => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::RoomPresenceRead),
        )),
        ClientMethod::GitHubCancel => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::GitHubCancel),
        )),
        ClientMethod::IssueReporterRead => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Sync(WorkspaceCollabSyncMethod::IssueReporterRead),
        )),
        ClientMethod::IssueReporterSearchCancel => {
            ClientRoute::Domain(DomainRoute::WorkspaceCollab(WorkspaceCollabMethod::Sync(
                WorkspaceCollabSyncMethod::IssueReporterSearchCancel,
            )))
        }
        ClientMethod::StorageOverview => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::StorageOverview),
        )),
        ClientMethod::StorageWorktrees => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::StorageWorktrees),
        )),
        ClientMethod::StorageRetainedDirectories => {
            ClientRoute::Domain(DomainRoute::WorkspaceCollab(WorkspaceCollabMethod::Async(
                WorkspaceCollabAsyncMethod::StorageRetainedDirectories,
            )))
        }
        ClientMethod::StorageDiscardDirectory => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::StorageDiscardDirectory),
        )),
        ClientMethod::StorageWorktreeCleanup => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::StorageWorktreeCleanup),
        )),
        ClientMethod::BrowserTcpOpen
        | ClientMethod::BrowserTcpRead
        | ClientMethod::BrowserTcpWrite
        | ClientMethod::BrowserTcpClose => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::BrowserTcp(method)),
        )),
        ClientMethod::BrowserNetworkAuthorize => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::BrowserNetworkAuthorize),
        )),
        ClientMethod::BrowserFaviconRead => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::BrowserFaviconRead),
        )),
        ClientMethod::BrowserSharingSet => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::BrowserSharingSet),
        )),
        ClientMethod::EnvDirRead => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::EnvDirRead),
        )),
        ClientMethod::EnvDirsSet => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::EnvDirsSet),
        )),
        ClientMethod::DirectoryGrantsRead => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::DirectoryGrantsRead),
        )),
        ClientMethod::DirectoryGrantsList => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::DirectoryGrantsList),
        )),
        ClientMethod::DirectoryGrantsSet => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::DirectoryGrantsSet),
        )),
        ClientMethod::DirectoryGrantsForget => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::DirectoryGrantsForget),
        )),
        ClientMethod::CallStart
        | ClientMethod::CallRead
        | ClientMethod::CallScreenSources
        | ClientMethod::CallScreenFrames
        | ClientMethod::CallControl
        | ClientMethod::CallLeave
        | ClientMethod::CallEnd
        | ClientMethod::MeetingControl
        | ClientMethod::CallDocument
        | ClientMethod::CallInvite
        | ClientMethod::CallRemove
        | ClientMethod::CallRole => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::Call(method)),
        )),
        ClientMethod::MeetingAsk
        | ClientMethod::MeetingSummarize
        | ClientMethod::MeetingLocalAsk
        | ClientMethod::MeetingLocalSummarize => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::MeetingGenerate(method)),
        )),
        ClientMethod::ChannelConnect
        | ClientMethod::ChannelRead
        | ClientMethod::ChannelEdit
        | ClientMethod::ChannelInvite
        | ClientMethod::ChannelSignInKey
        | ClientMethod::ChannelDisconnect
        | ClientMethod::MeetingAssign
        | ClientMethod::MeetingHistory
        | ClientMethod::ChannelMessages
        | ClientMethod::ChannelNotes
        | ClientMethod::ChannelCall => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::Channel(method)),
        )),
        ClientMethod::GitHubSandbox => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::GitHubSandbox),
        )),
        ClientMethod::GitHubNotificationsList
        | ClientMethod::GitHubManagedSettings
        | ClientMethod::GitHubNotificationRead
        | ClientMethod::GitHubNotificationsRead
        | ClientMethod::GitHubForkCreate
        | ClientMethod::GitHubReviewersRead
        | ClientMethod::GitHubReviewersChange
        | ClientMethod::GitHubReviewCommentEdit
        | ClientMethod::GitHubReviewCommentDelete
        | ClientMethod::GitHubCommitRead
        | ClientMethod::GitHubRepositorySearch
        | ClientMethod::GitHubRepositoryCreate
        | ClientMethod::GitHubRepositoryBranches
        | ClientMethod::GitHubBranchProtection
        | ClientMethod::GitHubShareLink
        | ClientMethod::GitHubRepositoryRead
        | ClientMethod::GitHubIssueList
        | ClientMethod::GitHubIssueRead
        | ClientMethod::GitHubIssueCreate
        | ClientMethod::GitHubIssueUpdate
        | ClientMethod::GitHubCommentList
        | ClientMethod::GitHubCommentCreate
        | ClientMethod::GitHubCommentUpdate
        | ClientMethod::GitHubCommentDelete
        | ClientMethod::GitHubPullRequestList
        | ClientMethod::GitHubPullRequestRead
        | ClientMethod::GitHubPullRequestCreate
        | ClientMethod::GitHubPullRequestUpdate
        | ClientMethod::GitHubPullRequestFiles
        | ClientMethod::GitHubPullRequestReviews
        | ClientMethod::GitHubPullRequestDiff
        | ClientMethod::GitHubRepositoryTree
        | ClientMethod::GitHubRepositoryBlob
        | ClientMethod::GitHubFileRead
        | ClientMethod::GitHubReviewThreads
        | ClientMethod::GitHubReviewThreadRead
        | ClientMethod::GitHubReviewThreadReply
        | ClientMethod::GitHubReviewThreadResolve
        | ClientMethod::GitHubPullRequestReview
        | ClientMethod::GitHubPullRequestMerge
        | ClientMethod::GitHubPullRequestAutoMerge
        | ClientMethod::GitHubPullRequestMarkReady
        | ClientMethod::GitHubPullRequestDisableAutoMerge
        | ClientMethod::GitHubCheckDetails
        | ClientMethod::GitHubCheckLog
        | ClientMethod::GitHubCheckRerun
        | ClientMethod::GitHubChecks
        | ClientMethod::GitHubPullRequestChecks
        | ClientMethod::GitHubLabelsList
        | ClientMethod::GitHubLabelCreate
        | ClientMethod::GitHubLabelUpdate
        | ClientMethod::GitHubAssigneesList => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::GitHub(method)),
        )),
        ClientMethod::GitHubAccountList | ClientMethod::GitHubAccountConnect => {
            ClientRoute::Domain(DomainRoute::WorkspaceCollab(WorkspaceCollabMethod::Async(
                WorkspaceCollabAsyncMethod::GitHubAccount(method),
            )))
        }
        ClientMethod::GitHubSessionPullRequests
        | ClientMethod::GitHubSessionPullRequestAttach
        | ClientMethod::GitHubSessionPullRequestDetach
        | ClientMethod::GitHubSessionIssues
        | ClientMethod::GitHubSessionIssueAttach
        | ClientMethod::GitHubSessionIssueDetach => {
            ClientRoute::Domain(DomainRoute::WorkspaceCollab(WorkspaceCollabMethod::Async(
                WorkspaceCollabAsyncMethod::GitHubSession(method),
            )))
        }
        ClientMethod::IssueConfigure => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::IssueConfigure),
        )),
        ClientMethod::IssueList | ClientMethod::IssueRead => {
            ClientRoute::Domain(DomainRoute::WorkspaceCollab(WorkspaceCollabMethod::Async(
                WorkspaceCollabAsyncMethod::Issue(method),
            )))
        }
        ClientMethod::IssueReporterSearch => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::IssueReporterSearch),
        )),
        ClientMethod::IssueReporterSubmit => ClientRoute::Domain(DomainRoute::WorkspaceCollab(
            WorkspaceCollabMethod::Async(WorkspaceCollabAsyncMethod::IssueReporterSubmit),
        )),
        ClientMethod::SessionEnvironmentProfileSave => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::SessionEnvironmentProfileSave),
        )),
        ClientMethod::SessionEnvironmentProfileRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::SessionEnvironmentProfileRead),
        )),
        ClientMethod::SessionRuntimeCancel => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::SessionRuntimeCancel),
        )),
        ClientMethod::WireLogStart => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::WireLogStart),
        )),
        ClientMethod::WireLogStop => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::WireLogStop),
        )),
        ClientMethod::WireLogRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::WireLogRead),
        )),
        ClientMethod::AgentRoleList => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::AgentRoleList),
        )),
        ClientMethod::AgentRoleCatalog => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::AgentRoleCatalog),
        )),
        ClientMethod::AgentRoleUserCreate => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::AgentRoleUserCreate),
        )),
        ClientMethod::AgentRoleUserUpdate => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::AgentRoleUserUpdate),
        )),
        ClientMethod::AgentCapabilitiesRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::AgentCapabilitiesRead),
        )),
        ClientMethod::SessionCatalogUnsubscribe => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Sync(SessionsSyncMethod::SessionCatalogUnsubscribe),
        )),
        ClientMethod::SessionDirMove => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionDirMove),
        )),
        ClientMethod::SessionDirList => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionDirList),
        )),
        ClientMethod::SessionDirAdd => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionDirAdd),
        )),
        ClientMethod::SessionDirRemove => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionDirRemove),
        )),
        ClientMethod::SessionDirectoryGrantSet => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionDirectoryGrantSet),
        )),
        ClientMethod::SessionCreate => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionCreate),
        )),
        ClientMethod::SessionRuntimeInvoke => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionRuntimeInvoke),
        )),
        ClientMethod::SessionRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionRead),
        )),
        ClientMethod::SessionTraceRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionTraceRead),
        )),
        ClientMethod::SessionDebugLogsCollect => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionDebugLogsCollect),
        )),
        ClientMethod::SessionTraceDiagnosticsRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionTraceDiagnosticsRead),
        )),
        ClientMethod::SessionTracePayloadRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionTracePayloadRead),
        )),
        ClientMethod::SessionTraceGraphRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionTraceGraphRead),
        )),
        ClientMethod::SessionCatalogRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionCatalogRead),
        )),
        ClientMethod::MessageCheckpoints => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::MessageCheckpoints),
        )),
        ClientMethod::VoiceHistoryRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::VoiceHistoryRead),
        )),
        ClientMethod::ThreadHistoryState => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::ThreadHistoryState),
        )),
        ClientMethod::AgentRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::AgentRead),
        )),
        ClientMethod::AgentRoleUserDelete => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::AgentRoleUserDelete),
        )),
        ClientMethod::AgentToolsRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::AgentToolsRead),
        )),
        ClientMethod::SessionUsageBySession => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionUsageBySession),
        )),
        ClientMethod::SessionUsageClear => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionUsageClear),
        )),
        ClientMethod::SessionUsage => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionUsage),
        )),
        ClientMethod::SessionList => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionList),
        )),
        ClientMethod::SessionCatalogSubscribe => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionCatalogSubscribe),
        )),
        ClientMethod::SessionSubscribe => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionSubscribe),
        )),
        ClientMethod::SessionActivityTitle => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionActivityTitle),
        )),
        ClientMethod::SessionRequest => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionRequest),
        )),
        ClientMethod::SessionUnsubscribe => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionUnsubscribe),
        )),
        ClientMethod::ContextRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::ContextRead),
        )),
        ClientMethod::SessionThreadRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionThreadRead),
        )),
        ClientMethod::ToolResultTextRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::ToolResultTextRead),
        )),
        ClientMethod::ThreadGoalGet => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::ThreadGoalGet),
        )),
        ClientMethod::ThreadGoalSet => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::ThreadGoalSet),
        )),
        ClientMethod::ThreadGoalClear => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::ThreadGoalClear),
        )),
        ClientMethod::SessionThreadSubscribe => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionThreadSubscribe),
        )),
        ClientMethod::SessionThreadUnsubscribe => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionThreadUnsubscribe),
        )),
        ClientMethod::SessionMcpServersRead => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionMcpServersRead),
        )),
        ClientMethod::SessionMcpServerEnablementSet => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::SessionMcpServerEnablementSet),
        )),
        ClientMethod::AgentToolsList => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::AgentToolsList),
        )),
        ClientMethod::AgentToolsUpdate => ClientRoute::Domain(DomainRoute::Sessions(
            SessionsMethod::Async(SessionsAsyncMethod::AgentToolsUpdate),
        )),
        ClientMethod::SpeechInstructionsRead => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Sync(TurnsRuntimeSyncMethod::SpeechInstructionsRead),
        )),
        ClientMethod::SpeechInstructionsWrite => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Sync(TurnsRuntimeSyncMethod::SpeechInstructionsWrite),
        )),
        ClientMethod::DiagnosticsRead => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Sync(TurnsRuntimeSyncMethod::DiagnosticsRead),
        )),
        ClientMethod::FeedbackPrepare => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Sync(TurnsRuntimeSyncMethod::FeedbackPrepare),
        )),
        ClientMethod::TurnChangesList => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesList),
        )),
        ClientMethod::TurnChangesSummary => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesSummary),
        )),
        ClientMethod::TurnChangesSummaryFile => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesSummaryFile),
        )),
        ClientMethod::TurnChangesRead => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesRead),
        )),
        ClientMethod::TurnChangesReadFile => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesReadFile),
        )),
        ClientMethod::TurnChangesGenerateMessage => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesGenerateMessage),
        )),
        ClientMethod::TurnChangesUpdateDraft => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesUpdateDraft),
        )),
        ClientMethod::TurnChangesPrepareCommit => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesPrepareCommit),
        )),
        ClientMethod::TurnChangesReadCommit => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesReadCommit),
        )),
        ClientMethod::TurnChangesReadCommitFile => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesReadCommitFile),
        )),
        ClientMethod::TurnChangesCommit => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesCommit),
        )),
        ClientMethod::TurnChangesDiscardThread => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::TurnChangesDiscardThread),
        )),
        ClientMethod::WebSearchTake => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::WebSearchTake),
        )),
        ClientMethod::ExtensionItems => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::ExtensionItems),
        )),
        ClientMethod::QueueEdit => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::QueueEdit),
        )),
        ClientMethod::QueueEnqueue => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::QueueEnqueue),
        )),
        ClientMethod::QueueList => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::QueueList),
        )),
        ClientMethod::QueueCancel => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::QueueCancel),
        )),
        ClientMethod::TaskSnapshotInfo | ClientMethod::TaskReceive | ClientMethod::TaskRead => {
            ClientRoute::Domain(DomainRoute::TurnsRuntime(TurnsRuntimeMethod::Async(
                TurnsRuntimeAsyncMethod::Task(method),
            )))
        }
        ClientMethod::NetworkRead => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::NetworkRead),
        )),
        ClientMethod::NetworkHttpConfigure => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::NetworkHttpConfigure),
        )),
        ClientMethod::NetworkDiagnosticsRun => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::NetworkDiagnosticsRun),
        )),
        ClientMethod::FeedbackUpload => ClientRoute::Domain(DomainRoute::TurnsRuntime(
            TurnsRuntimeMethod::Async(TurnsRuntimeAsyncMethod::FeedbackUpload),
        )),
        ClientMethod::ProjectConversationMembership => {
            ClientRoute::Domain(DomainRoute::TurnsRuntime(TurnsRuntimeMethod::Async(
                TurnsRuntimeAsyncMethod::ProjectConversationMembership,
            )))
        }
        ClientMethod::AutomationPreview => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Sync(ProjectsWorkflowsSyncMethod::AutomationPreview),
        )),
        ClientMethod::ProjectList => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectList),
        )),
        ClientMethod::AutomationList => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::AutomationList),
        )),
        ClientMethod::AutomationWrite => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::AutomationWrite),
        )),
        ClientMethod::AutomationDelete => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::AutomationDelete),
        )),
        ClientMethod::AutomationRun => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::AutomationRun),
        )),
        ClientMethod::AutomationRunRead => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::AutomationRunRead),
        )),
        ClientMethod::AutomationRuns => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::AutomationRuns),
        )),
        ClientMethod::AutomationStop => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::AutomationStop),
        )),
        ClientMethod::ProjectRead => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectRead),
        )),
        ClientMethod::ProjectCreate => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectCreate),
        )),
        ClientMethod::ProjectDetailsUpdate => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectDetailsUpdate),
        )),
        ClientMethod::ProjectTeamEnsure => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectTeamEnsure),
        )),
        ClientMethod::ProjectBotRemove => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectBotRemove),
        )),
        ClientMethod::ProjectAppearanceUpdate => ClientRoute::Domain(
            DomainRoute::ProjectsWorkflows(ProjectsWorkflowsMethod::Async(
                ProjectsWorkflowsAsyncMethod::ProjectAppearanceUpdate,
            )),
        ),
        ClientMethod::ProjectRootAdd => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectRootAdd),
        )),
        ClientMethod::ProjectRootUpdate => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectRootUpdate),
        )),
        ClientMethod::ProjectRootRemove => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectRootRemove),
        )),
        ClientMethod::ProjectSessionLink => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectSessionLink),
        )),
        ClientMethod::ProjectSessionUnlink => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectSessionUnlink),
        )),
        ClientMethod::ProjectArchive => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectArchive),
        )),
        ClientMethod::ProjectRestore => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectRestore),
        )),
        ClientMethod::ProjectDelete => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::ProjectDelete),
        )),
        ClientMethod::WorkflowStep => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::WorkflowStep),
        )),
        ClientMethod::WorkflowDispatch => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::WorkflowDispatch),
        )),
        ClientMethod::WorkflowActivity => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::WorkflowActivity),
        )),
        ClientMethod::WorkflowDismiss => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::WorkflowDismiss),
        )),
        ClientMethod::WorkflowList => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::WorkflowList),
        )),
        ClientMethod::WorkflowWrite => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::WorkflowWrite),
        )),
        ClientMethod::TeamList => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamList),
        )),
        ClientMethod::TeamRead => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamRead),
        )),
        ClientMethod::TeamCommand => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamCommand),
        )),
        ClientMethod::TeamRunStart => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamRunStart),
        )),
        ClientMethod::TeamRunAttach => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamRunAttach),
        )),
        ClientMethod::TeamRunRead => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamRunRead),
        )),
        ClientMethod::TeamRunList => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamRunList),
        )),
        ClientMethod::TeamMessagePost => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamMessagePost),
        )),
        ClientMethod::TeamMessageList => ClientRoute::Domain(DomainRoute::ProjectsWorkflows(
            ProjectsWorkflowsMethod::Async(ProjectsWorkflowsAsyncMethod::TeamMessageList),
        )),
        ClientMethod::ProjectHookSetEnablement => ClientRoute::Domain(
            DomainRoute::ProjectsWorkflows(ProjectsWorkflowsMethod::Async(
                ProjectsWorkflowsAsyncMethod::ProjectHookSetEnablement,
            )),
        ),
        ClientMethod::ProjectHookEventSetEnablement => ClientRoute::Domain(
            DomainRoute::ProjectsWorkflows(ProjectsWorkflowsMethod::Async(
                ProjectsWorkflowsAsyncMethod::ProjectHookEventSetEnablement,
            )),
        ),
        ClientMethod::MemoryDiagnosticsStart => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::MemoryDiagnosticsStart),
        )),
        ClientMethod::MemoryDiagnosticsRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::MemoryDiagnosticsRead),
        )),
        ClientMethod::MemoryDiagnosticsStop => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::MemoryDiagnosticsStop),
        )),
        ClientMethod::MemoryDiagnosticsSubmit => {
            ClientRoute::Domain(DomainRoute::MemoriesSymphony(MemoriesSymphonyMethod::Sync(
                MemoriesSymphonySyncMethod::MemoryDiagnosticsSubmit,
            )))
        }
        ClientMethod::MemoryDiagnosticsExport => {
            ClientRoute::Domain(DomainRoute::MemoriesSymphony(MemoriesSymphonyMethod::Sync(
                MemoriesSymphonySyncMethod::MemoryDiagnosticsExport,
            )))
        }
        ClientMethod::SymphonyControl => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::SymphonyControl),
        )),
        ClientMethod::SymphonyEnable => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::SymphonyEnable),
        )),
        ClientMethod::SymphonyPull => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::SymphonyPull),
        )),
        ClientMethod::SymphonyProjectList => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::SymphonyProjectList),
        )),
        ClientMethod::SymphonyProjectRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::SymphonyProjectRead),
        )),
        ClientMethod::SymphonyProjectDelete => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Sync(MemoriesSymphonySyncMethod::SymphonyProjectDelete),
        )),
        ClientMethod::LearningFeedback => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::LearningFeedback),
        )),
        ClientMethod::LearningRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::LearningRead),
        )),
        ClientMethod::LearningWrite => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::LearningWrite),
        )),
        ClientMethod::MemoryCitationRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryCitationRead),
        )),
        ClientMethod::MemoryPolicyRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryPolicyRead),
        )),
        ClientMethod::MemoryPolicyUpdate => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryPolicyUpdate),
        )),
        ClientMethod::MemoryScopes => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryScopes),
        )),
        ClientMethod::MemoryUpdate => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryUpdate),
        )),
        ClientMethod::MemoryAdd => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryAdd),
        )),
        ClientMethod::MemoryList => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryList),
        )),
        ClientMethod::MemoryRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryRead),
        )),
        ClientMethod::MemorySearch => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemorySearch),
        )),
        ClientMethod::MemoryDelete => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MemoryDelete),
        )),
        ClientMethod::SymphonyRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::SymphonyRead),
        )),
        ClientMethod::SymphonySubmit => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::SymphonySubmit),
        )),
        ClientMethod::SymphonyPublish => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::SymphonyPublish),
        )),
        ClientMethod::SymphonyIssueRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::SymphonyIssueRead),
        )),
        ClientMethod::SymphonyIssueUpdate => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::SymphonyIssueUpdate),
        )),
        ClientMethod::SymphonyIssueSettingsUpdate => ClientRoute::Domain(
            DomainRoute::MemoriesSymphony(MemoriesSymphonyMethod::Async(
                MemoriesSymphonyAsyncMethod::SymphonyIssueSettingsUpdate,
            )),
        ),
        ClientMethod::SymphonyMessages => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::SymphonyMessages),
        )),
        ClientMethod::SymphonyProjectCreate => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::SymphonyProjectCreate),
        )),
        ClientMethod::SymphonyProjectUpdate => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::SymphonyProjectUpdate),
        )),
        ClientMethod::SymphonyProjectTeamEnsure => ClientRoute::Domain(
            DomainRoute::MemoriesSymphony(MemoriesSymphonyMethod::Async(
                MemoriesSymphonyAsyncMethod::SymphonyProjectTeamEnsure,
            )),
        ),
        ClientMethod::SymphonyProjectBotRemove => ClientRoute::Domain(
            DomainRoute::MemoriesSymphony(MemoriesSymphonyMethod::Async(
                MemoriesSymphonyAsyncMethod::SymphonyProjectBotRemove,
            )),
        ),
        ClientMethod::MessageHistoryAppend => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MessageHistoryAppend),
        )),
        ClientMethod::MessageHistoryRead => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MessageHistoryRead),
        )),
        ClientMethod::MessageHistoryClear => ClientRoute::Domain(DomainRoute::MemoriesSymphony(
            MemoriesSymphonyMethod::Async(MemoriesSymphonyAsyncMethod::MessageHistoryClear),
        )),
        ClientMethod::ApprovalEnvironmentCancel => {
            ClientRoute::Domain(DomainRoute::ConfigAccounts(ConfigAccountsMethod::Sync(
                ConfigAccountsSyncMethod::ApprovalEnvironmentCancel,
            )))
        }
        ClientMethod::SecretsStatus => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Sync(ConfigAccountsSyncMethod::SecretsStatus),
        )),
        ClientMethod::ProviderApiKeySet => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Sync(ConfigAccountsSyncMethod::ProviderApiKeySet),
        )),
        ClientMethod::ProviderApiKeyRemove => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Sync(ConfigAccountsSyncMethod::ProviderApiKeyRemove),
        )),
        ClientMethod::ConfigRead => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ConfigRead),
        )),
        ClientMethod::ApprovalEnvironmentRead => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ApprovalEnvironmentRead),
        )),
        ClientMethod::ApprovalEnvironmentScan => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ApprovalEnvironmentScan),
        )),
        ClientMethod::ApprovalEnvironmentSave => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ApprovalEnvironmentSave),
        )),
        ClientMethod::AccountRead => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::AccountRead),
        )),
        ClientMethod::AccountRateLimitsRead => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::AccountRateLimitsRead),
        )),
        ClientMethod::AccountLoginStart => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::AccountLoginStart),
        )),
        ClientMethod::AccountLoginCancel => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::AccountLoginCancel),
        )),
        ClientMethod::AccountLogout => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::AccountLogout),
        )),
        ClientMethod::ModelList => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ModelList),
        )),
        ClientMethod::ModelAvailability => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ModelAvailability),
        )),
        ClientMethod::ModelPreferencesUpdate => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ModelPreferencesUpdate),
        )),
        ClientMethod::ProviderModelsList => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ProviderModelsList),
        )),
        ClientMethod::ProviderProbe => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ProviderProbe),
        )),
        ClientMethod::ProviderList => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ProviderList),
        )),
        ClientMethod::ProviderSubscriptionQuotaRead => {
            ClientRoute::Domain(DomainRoute::ConfigAccounts(ConfigAccountsMethod::Async(
                ConfigAccountsAsyncMethod::ProviderSubscriptionQuotaRead,
            )))
        }
        ClientMethod::ProviderSubscriptionReuseSet => {
            ClientRoute::Domain(DomainRoute::ConfigAccounts(ConfigAccountsMethod::Async(
                ConfigAccountsAsyncMethod::ProviderSubscriptionReuseSet,
            )))
        }
        ClientMethod::SecretsAuthorize => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::SecretsAuthorize),
        )),
        ClientMethod::SecretsStorageModeSet => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::SecretsStorageModeSet),
        )),
        ClientMethod::ConfigUpdate => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ConfigUpdate),
        )),
        ClientMethod::ExecPolicyRuleUpsert => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ExecPolicyRuleUpsert),
        )),
        ClientMethod::ExecPolicyRuleRemove => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ExecPolicyRuleRemove),
        )),
        ClientMethod::SettingsSearch => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::SettingsSearch),
        )),
        ClientMethod::ToolSearchConfigure => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ToolSearchConfigure),
        )),
        ClientMethod::CommitMessageAuthorize => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::CommitMessageAuthorize),
        )),
        ClientMethod::CommitMessageRevoke => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::CommitMessageRevoke),
        )),
        ClientMethod::LanguageServerConfigure => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::LanguageServerConfigure),
        )),
        ClientMethod::LanguageServerSetEnabled => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::LanguageServerSetEnabled),
        )),
        ClientMethod::LanguageServerRemove => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::LanguageServerRemove),
        )),
        ClientMethod::ProviderConfigure => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ProviderConfigure),
        )),
        ClientMethod::ProviderRemove => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::ProviderRemove),
        )),
        ClientMethod::LanguageServers => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::LanguageServers),
        )),
        ClientMethod::LanguageServerControl => ClientRoute::Domain(DomainRoute::ConfigAccounts(
            ConfigAccountsMethod::Async(ConfigAccountsAsyncMethod::LanguageServerControl),
        )),
        ClientMethod::ConnectorApiTokenConnect => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::ConnectorApiTokenConnect),
        )),
        ClientMethod::ConnectorOAuthCancel => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::ConnectorOAuthCancel),
        )),
        ClientMethod::ConnectorDeviceOAuthCancel => {
            ClientRoute::Domain(DomainRoute::ConnectorsMcp(ConnectorsMcpMethod::Sync(
                ConnectorsMcpSyncMethod::ConnectorDeviceOAuthCancel,
            )))
        }
        ClientMethod::ConnectorSetEnabled => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::ConnectorSetEnabled),
        )),
        ClientMethod::ConnectorDisconnect => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::ConnectorDisconnect),
        )),
        ClientMethod::ConnectorCredentialCleanupRetry => {
            ClientRoute::Domain(DomainRoute::ConnectorsMcp(ConnectorsMcpMethod::Sync(
                ConnectorsMcpSyncMethod::ConnectorCredentialCleanupRetry,
            )))
        }
        ClientMethod::McpOAuthCancel => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::McpOAuthCancel),
        )),
        ClientMethod::InstructionList => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::InstructionList),
        )),
        ClientMethod::SkillList => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::SkillList),
        )),
        ClientMethod::SkillSetEnablement => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::SkillSetEnablement),
        )),
        ClientMethod::SkillResourceOpen => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Sync(ConnectorsMcpSyncMethod::SkillResourceOpen),
        )),
        ClientMethod::ConnectorList => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::ConnectorList),
        )),
        ClientMethod::ConnectorOAuthStart => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::ConnectorOAuthStart),
        )),
        ClientMethod::ConnectorOAuthComplete => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::ConnectorOAuthComplete),
        )),
        ClientMethod::ConnectorDeviceOAuthStart => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::ConnectorDeviceOAuthStart),
        )),
        ClientMethod::ConnectorDeviceOAuthPoll => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::ConnectorDeviceOAuthPoll),
        )),
        ClientMethod::ConnectorOAuthRefresh => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::ConnectorOAuthRefresh),
        )),
        ClientMethod::ConnectorOAuthRevoke => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::ConnectorOAuthRevoke),
        )),
        ClientMethod::McpServerUpsert => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpServerUpsert),
        )),
        ClientMethod::McpServerRemove => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpServerRemove),
        )),
        ClientMethod::McpServerSetEnablement => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpServerSetEnablement),
        )),
        ClientMethod::McpChatProvider => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpChatProvider),
        )),
        ClientMethod::McpServerStatus => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpServerStatus),
        )),
        ClientMethod::McpServerConnect => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpServerConnect),
        )),
        ClientMethod::McpServerDisconnect => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpServerDisconnect),
        )),
        ClientMethod::McpOAuthStart => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpOAuthStart),
        )),
        ClientMethod::McpOAuthComplete => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpOAuthComplete),
        )),
        ClientMethod::McpOAuthLogout => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpOAuthLogout),
        )),
        ClientMethod::McpOAuthRefresh => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpOAuthRefresh),
        )),
        ClientMethod::McpOAuthRevoke => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::McpOAuthRevoke),
        )),
        ClientMethod::SkillSourceAdd => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::SkillSourceAdd),
        )),
        ClientMethod::SkillSourceRemove => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::SkillSourceRemove),
        )),
        ClientMethod::SkillSourceSetEnablement => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::SkillSourceSetEnablement),
        )),
        ClientMethod::HookList => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::HookList),
        )),
        ClientMethod::HookUpsert => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::HookUpsert),
        )),
        ClientMethod::HookRemove => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::HookRemove),
        )),
        ClientMethod::HookSetEnablement => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::HookSetEnablement),
        )),
        ClientMethod::HookEventSetEnablement => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::HookEventSetEnablement),
        )),
        ClientMethod::InstructionImportPreview => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::InstructionImportPreview),
        )),
        ClientMethod::InstructionImport => ClientRoute::Domain(DomainRoute::ConnectorsMcp(
            ConnectorsMcpMethod::Async(ConnectorsMcpAsyncMethod::InstructionImport),
        )),
        ClientMethod::PluginList => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::PluginList),
        )),
        ClientMethod::PluginInstallLocal => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::PluginInstallLocal),
        )),
        ClientMethod::PluginInstallArchive | ClientMethod::PluginExportArchive => {
            ClientRoute::Domain(DomainRoute::Extensions(ExtensionsMethod::Sync(
                ExtensionsSyncMethod::PluginArchive(method),
            )))
        }
        ClientMethod::ExtensionsSources => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsSources),
        )),
        ClientMethod::ExtensionsUpdates => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsUpdates),
        )),
        ClientMethod::ExtensionsSetUpdatePolicy | ClientMethod::ExtensionsCheckUpdates => {
            ClientRoute::Domain(DomainRoute::Extensions(ExtensionsMethod::Sync(
                ExtensionsSyncMethod::ExtensionsUpdateControl(method),
            )))
        }
        ClientMethod::ExtensionsAddSource | ClientMethod::ExtensionsSetSourceEnabled => {
            ClientRoute::Domain(DomainRoute::Extensions(ExtensionsMethod::Sync(
                ExtensionsSyncMethod::ExtensionsSourceMutation(method),
            )))
        }
        ClientMethod::ExtensionsRecommendationEnvironment => {
            ClientRoute::Domain(DomainRoute::Extensions(ExtensionsMethod::Sync(
                ExtensionsSyncMethod::ExtensionsRecommendationEnvironment,
            )))
        }
        ClientMethod::ExtensionsLookup => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsLookup),
        )),
        ClientMethod::ExtensionsSearch => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsSearch),
        )),
        ClientMethod::ExtensionsSearchPage => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsSearchPage),
        )),
        ClientMethod::ExtensionsIcon => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsIcon),
        )),
        ClientMethod::ExtensionsGet => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsGet),
        )),
        ClientMethod::ExtensionsDownload => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsDownload),
        )),
        ClientMethod::ExtensionsInstall => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsInstall),
        )),
        ClientMethod::ExtensionsUpdate => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsUpdate),
        )),
        ClientMethod::ExtensionsUninstall => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsUninstall),
        )),
        ClientMethod::ExtensionsListInstalled => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsListInstalled),
        )),
        ClientMethod::ExtensionsAcquireCapability => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsAcquireCapability),
        )),
        ClientMethod::ExtensionsBuiltInProviders | ClientMethod::ExtensionsToolDetails => {
            ClientRoute::Domain(DomainRoute::Extensions(ExtensionsMethod::Sync(
                ExtensionsSyncMethod::ExtensionsProviderInspection(method),
            )))
        }
        ClientMethod::ExtensionsSetToolPermission => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsSetToolPermission),
        )),
        ClientMethod::ExtensionsReleaseCapability => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsReleaseCapability),
        )),
        ClientMethod::ExtensionsOpenResource => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionsOpenResource),
        )),
        ClientMethod::PluginEnable => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::PluginEnable),
        )),
        ClientMethod::PluginDisable => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::PluginDisable),
        )),
        ClientMethod::PluginGrant => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::PluginGrant),
        )),
        ClientMethod::PluginRevokeGrant => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::PluginRevokeGrant),
        )),
        ClientMethod::PluginUninstall => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::PluginUninstall),
        )),
        ClientMethod::ExtensionList => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionList),
        )),
        ClientMethod::ExtensionResourceOpen => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionResourceOpen),
        )),
        ClientMethod::ExtensionColorThemeRead => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionColorThemeRead),
        )),
        ClientMethod::ExtensionHostList => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionHostList),
        )),
        ClientMethod::ExtensionHostInvokeRead => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionHostInvokeRead),
        )),
        ClientMethod::ExtensionHostInvokeCancel => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Sync(ExtensionsSyncMethod::ExtensionHostInvokeCancel),
        )),
        ClientMethod::ExtensionsEditorExtensions
        | ClientMethod::ExtensionsSetEditorExtensionPolicy => {
            ClientRoute::Domain(DomainRoute::Extensions(ExtensionsMethod::Async(
                ExtensionsAsyncMethod::ExtensionsEditorExtension(method),
            )))
        }
        ClientMethod::ExtensionsSetBuiltInProviderEnablement => {
            ClientRoute::Domain(DomainRoute::Extensions(ExtensionsMethod::Async(
                ExtensionsAsyncMethod::ExtensionsSetBuiltInProviderEnablement,
            )))
        }
        ClientMethod::PluginRequestUpsert => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Async(ExtensionsAsyncMethod::PluginRequestUpsert),
        )),
        ClientMethod::PluginRequestRemove => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Async(ExtensionsAsyncMethod::PluginRequestRemove),
        )),
        ClientMethod::PluginRequestSetEnablement => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Async(ExtensionsAsyncMethod::PluginRequestSetEnablement),
        )),
        ClientMethod::ExtensionHostActivate => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Async(ExtensionsAsyncMethod::ExtensionHostActivate),
        )),
        ClientMethod::ExtensionHostStart => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Async(ExtensionsAsyncMethod::ExtensionHostStart),
        )),
        ClientMethod::ExtensionHostReconcile => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Async(ExtensionsAsyncMethod::ExtensionHostReconcile),
        )),
        ClientMethod::ExtensionHostInvokeStart => ClientRoute::Domain(DomainRoute::Extensions(
            ExtensionsMethod::Async(ExtensionsAsyncMethod::ExtensionHostInvokeStart),
        )),
        ClientMethod::AssetImportStart => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::AssetImportStart),
        )),
        ClientMethod::AssetImportWrite => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::AssetImportWrite),
        )),
        ClientMethod::AssetImportCancel => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::AssetImportCancel),
        )),
        ClientMethod::PdfOpen => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::PdfOpen,
        ))),
        ClientMethod::PdfOpenResource => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::PdfOpenResource),
        )),
        ClientMethod::PdfAppend => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::PdfAppend,
        ))),
        ClientMethod::PdfPage => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::PdfPage,
        ))),
        ClientMethod::PdfRenderPage => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::PdfRenderPage,
        ))),
        ClientMethod::PdfPrefetchRegion => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::PdfPrefetchRegion),
        )),
        ClientMethod::PdfOutline => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::PdfOutline,
        ))),
        ClientMethod::PdfProcess => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::PdfProcess,
        ))),
        ClientMethod::PdfSearch => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::PdfSearch,
        ))),
        ClientMethod::PdfCancelRender => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::PdfCancelRender),
        )),
        ClientMethod::PdfRead => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::PdfRead,
        ))),
        ClientMethod::PdfClose => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::PdfClose,
        ))),
        ClientMethod::ResourceMetadata => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::ResourceMetadata),
        )),
        ClientMethod::ResourceRead => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::ResourceRead,
        ))),
        ClientMethod::ResourceRelease => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::ResourceRelease),
        )),
        ClientMethod::AttachmentUploadStart => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::AttachmentUploadStart),
        )),
        ClientMethod::DictationAudio => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Sync(
            MediaSyncMethod::DictationAudio,
        ))),
        ClientMethod::DictationModelRead => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::DictationModelRead),
        )),
        ClientMethod::DictationModelList => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::DictationModelList),
        )),
        ClientMethod::AttachmentUploadWrite => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::AttachmentUploadWrite),
        )),
        ClientMethod::AttachmentUploadFinish => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::AttachmentUploadFinish),
        )),
        ClientMethod::AttachmentUploadCancel => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Sync(MediaSyncMethod::AttachmentUploadCancel),
        )),
        ClientMethod::AssetCatalog => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::AssetCatalog,
        ))),
        ClientMethod::AssetCatalogUpdate => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::AssetCatalogUpdate),
        )),
        ClientMethod::AssetCollectionCreate => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::AssetCollectionCreate),
        )),
        ClientMethod::AssetCollectionDelete => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::AssetCollectionDelete),
        )),
        ClientMethod::AssetImportFinish => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::AssetImportFinish),
        )),
        ClientMethod::AssetVersion => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::AssetVersion,
        ))),
        ClientMethod::AssetRead => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::AssetRead,
        ))),
        ClientMethod::VoiceStart => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::VoiceStart,
        ))),
        ClientMethod::VoiceStartCancel
        | ClientMethod::VoiceRead
        | ClientMethod::VoiceInput
        | ClientMethod::VoiceStop
        | ClientMethod::VoiceInterrupt
        | ClientMethod::VoiceRejectDelegation
        | ClientMethod::VoiceOptions => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::VoiceOperation(method)),
        )),
        ClientMethod::ToolAppList => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::ToolAppList,
        ))),
        ClientMethod::ToolAppCall => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::ToolAppCall,
        ))),
        ClientMethod::ToolAppResourceOpen => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::ToolAppResourceOpen),
        )),
        ClientMethod::ToolAppCancel => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::ToolAppCancel,
        ))),
        ClientMethod::ToolResourceOpen => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::ToolResourceOpen),
        )),
        ClientMethod::ToolResourceCancel => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::ToolResourceCancel),
        )),
        ClientMethod::AttachmentResourceOpen => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::AttachmentResourceOpen),
        )),
        ClientMethod::DictationStart => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::DictationStart),
        )),
        ClientMethod::DictationCleanup => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::DictationCleanup),
        )),
        ClientMethod::DictationOptions => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::DictationOptions),
        )),
        ClientMethod::DictationStop => ClientRoute::Domain(DomainRoute::Media(MediaMethod::Async(
            MediaAsyncMethod::DictationStop,
        ))),
        ClientMethod::DictationCancel => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::DictationCancel),
        )),
        ClientMethod::DictationModelStart => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::DictationModelStart),
        )),
        ClientMethod::DictationModelStop => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::DictationModelStop),
        )),
        ClientMethod::DictationModelCancel => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::DictationModelCancel),
        )),
        ClientMethod::DictationModelDelete => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::DictationModelDelete),
        )),
        ClientMethod::AttachmentImportRemote => ClientRoute::Domain(DomainRoute::Media(
            MediaMethod::Async(MediaAsyncMethod::AttachmentImportRemote),
        )),
        ClientMethod::TextDocumentConfirmRename => {
            ClientRoute::Domain(DomainRoute::FilesystemSyntax(FilesystemSyntaxMethod::Sync(
                FilesystemSyntaxSyncMethod::TextDocumentConfirmRename,
            )))
        }
        ClientMethod::ArtifactClaimWrite => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::ArtifactClaimWrite),
        )),
        ClientMethod::ArtifactReleaseWrite => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::ArtifactReleaseWrite),
        )),
        ClientMethod::ArtifactCatalogRemoveDocument => {
            ClientRoute::Domain(DomainRoute::FilesystemSyntax(FilesystemSyntaxMethod::Sync(
                FilesystemSyntaxSyncMethod::ArtifactCatalogRemoveDocument,
            )))
        }
        ClientMethod::FsCancelBinaryRead => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::FsCancelBinaryRead),
        )),
        ClientMethod::DiffCompute => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::DiffCompute),
        )),
        ClientMethod::SyntaxOpen => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::SyntaxOpen),
        )),
        ClientMethod::SyntaxOpenShared => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::SyntaxOpenShared),
        )),
        ClientMethod::SyntaxQuery => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::SyntaxQuery),
        )),
        ClientMethod::SyntaxCancel => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::SyntaxCancel),
        )),
        ClientMethod::SyntaxUpdate => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::SyntaxUpdate),
        )),
        ClientMethod::SyntaxAnalyze => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::SyntaxAnalyze),
        )),
        ClientMethod::SyntaxSelectionRanges => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::SyntaxSelectionRanges),
        )),
        ClientMethod::SyntaxClose => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::SyntaxClose),
        )),
        ClientMethod::FsCancelElevatedWrite => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::FsCancelElevatedWrite),
        )),
        ClientMethod::FsUploadWrite => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::FsUploadWrite),
        )),
        ClientMethod::FsUploadCancel => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Sync(FilesystemSyntaxSyncMethod::FsUploadCancel),
        )),
        ClientMethod::FsGetMetadata => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsGetMetadata),
        )),
        ClientMethod::FsResolvePath => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsResolvePath),
        )),
        ClientMethod::FsReadPathCaseSensitivity => ClientRoute::Domain(
            DomainRoute::FilesystemSyntax(FilesystemSyntaxMethod::Async(
                FilesystemSyntaxAsyncMethod::FsReadPathCaseSensitivity,
            )),
        ),
        ClientMethod::FsReadDirectory => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsReadDirectory),
        )),
        ClientMethod::FsReadFile => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsReadFile),
        )),
        ClientMethod::ArtifactArchive => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::ArtifactArchive),
        )),
        ClientMethod::CanvasGrant => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::CanvasGrant),
        )),
        ClientMethod::ArtifactCatalogRegister => {
            ClientRoute::Domain(DomainRoute::FilesystemSyntax(
                FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::ArtifactCatalogRegister),
            ))
        }
        ClientMethod::ArtifactCatalogList => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::ArtifactCatalogList),
        )),
        ClientMethod::BackupWorkspaces => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::BackupWorkspaces),
        )),
        ClientMethod::BackupList => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::BackupList),
        )),
        ClientMethod::BackupListPage => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::BackupListPage),
        )),
        ClientMethod::BackupRead => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::BackupRead),
        )),
        ClientMethod::BackupWrite => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::BackupWrite),
        )),
        ClientMethod::BackupMove => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::BackupMove),
        )),
        ClientMethod::BackupDiscard => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::BackupDiscard),
        )),
        ClientMethod::FsReadBinaryFile => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsReadBinaryFile),
        )),
        ClientMethod::IdeRequest => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::IdeRequest),
        )),
        ClientMethod::FsWriteFile => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsWriteFile),
        )),
        ClientMethod::FsWriteFileElevated => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsWriteFileElevated),
        )),
        ClientMethod::FsWriteBinaryFile => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsWriteBinaryFile),
        )),
        ClientMethod::FsUploadStart => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsUploadStart),
        )),
        ClientMethod::FsUploadFinish => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsUploadFinish),
        )),
        ClientMethod::FsCreateFile => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsCreateFile),
        )),
        ClientMethod::FsCreateDirectory => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsCreateDirectory),
        )),
        ClientMethod::FsCopy => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsCopy),
        )),
        ClientMethod::FsPasteSystemFiles => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsPasteSystemFiles),
        )),
        ClientMethod::FsRename => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsRename),
        )),
        ClientMethod::FsDelete => ClientRoute::Domain(DomainRoute::FilesystemSyntax(
            FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsDelete),
        )),
        ClientMethod::FsDeleteFileIfUnchanged => {
            ClientRoute::Domain(DomainRoute::FilesystemSyntax(
                FilesystemSyntaxMethod::Async(FilesystemSyntaxAsyncMethod::FsDeleteFileIfUnchanged),
            ))
        }
        ClientMethod::LanguageCancel => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Sync(LanguageSyncMethod::LanguageCancel),
        )),
        ClientMethod::LanguageSynchronize => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageSynchronize),
        )),
        ClientMethod::LanguageSynchronizeEdits => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageSynchronizeEdits),
        )),
        ClientMethod::LanguageSave => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageSave),
        )),
        ClientMethod::LanguageClose => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageClose),
        )),
        ClientMethod::LanguageHover => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageHover),
        )),
        ClientMethod::LanguageCompletions => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageCompletions),
        )),
        ClientMethod::LanguageResolveCompletion => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageResolveCompletion),
        )),
        ClientMethod::LanguageExecuteCommand => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageExecuteCommand),
        )),
        ClientMethod::LanguageDocumentDiagnostics => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageDocumentDiagnostics),
        )),
        ClientMethod::LanguageDirectoryDiagnostics => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageDirectoryDiagnostics),
        )),
        ClientMethod::LanguageDocumentFormatting => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageDocumentFormatting),
        )),
        ClientMethod::LanguageRangeFormatting => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageRangeFormatting),
        )),
        ClientMethod::LanguageOnTypeFormatting => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageOnTypeFormatting),
        )),
        ClientMethod::LanguageSignatureHelp => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageSignatureHelp),
        )),
        ClientMethod::LanguageInlayHints => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageInlayHints),
        )),
        ClientMethod::LanguageLinkedEditingRanges => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageLinkedEditingRanges),
        )),
        ClientMethod::LanguageSemanticTokens => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageSemanticTokens),
        )),
        ClientMethod::LanguageDocumentSymbols => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageDocumentSymbols),
        )),
        ClientMethod::LanguageCodeLenses => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageCodeLenses),
        )),
        ClientMethod::LanguageResolveCodeLens => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageResolveCodeLens),
        )),
        ClientMethod::LanguageDocumentLinks => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageDocumentLinks),
        )),
        ClientMethod::LanguageResolveDocumentLink => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageResolveDocumentLink),
        )),
        ClientMethod::LanguageDocumentColors => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageDocumentColors),
        )),
        ClientMethod::LanguageColorPresentations => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageColorPresentations),
        )),
        ClientMethod::LanguageFoldingRanges => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageFoldingRanges),
        )),
        ClientMethod::LanguageLocations => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageLocations),
        )),
        ClientMethod::LanguageHierarchy => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageHierarchy),
        )),
        ClientMethod::LanguageDirectorySymbols => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageDirectorySymbols),
        )),
        ClientMethod::LanguagePrepareRename => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguagePrepareRename),
        )),
        ClientMethod::LanguageRename => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageRename),
        )),
        ClientMethod::LanguageCodeActions => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageCodeActions),
        )),
        ClientMethod::LanguageResolveCodeAction => ClientRoute::Domain(DomainRoute::Language(
            LanguageMethod::Async(LanguageAsyncMethod::LanguageResolveCodeAction),
        )),
        ClientMethod::GitCheckIgnoreCancel => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Sync(GitReadSyncMethod::GitCheckIgnoreCancel),
        )),
        ClientMethod::GitCatalog => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitCatalog),
        )),
        ClientMethod::GitIndexDiff => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitIndexDiff),
        )),
        ClientMethod::GitRepositoryContexts => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitRepositoryContexts),
        )),
        ClientMethod::GitSessionComparison => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitSessionComparison),
        )),
        ClientMethod::GitRepositories => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitRepositories),
        )),
        ClientMethod::GitStatus => ClientRoute::Domain(DomainRoute::GitRead(GitReadMethod::Async(
            GitReadAsyncMethod::GitStatus,
        ))),
        ClientMethod::GitTransport => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitTransport),
        )),
        ClientMethod::GitVersion => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitVersion),
        )),
        ClientMethod::GitBlame => ClientRoute::Domain(DomainRoute::GitRead(GitReadMethod::Async(
            GitReadAsyncMethod::GitBlame,
        ))),
        ClientMethod::GitFileHistory => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitFileHistory),
        )),
        ClientMethod::GitCheckIgnore => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitCheckIgnore),
        )),
        ClientMethod::GitChangesSummary => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitChangesSummary),
        )),
        ClientMethod::GitTextDiff => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitTextDiff),
        )),
        ClientMethod::GitBranchList => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitBranchList),
        )),
        ClientMethod::GitHistory => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitHistory),
        )),
        ClientMethod::GitHistoryRefs => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitHistoryRefs),
        )),
        ClientMethod::GitGraph => ClientRoute::Domain(DomainRoute::GitRead(GitReadMethod::Async(
            GitReadAsyncMethod::GitGraph,
        ))),
        ClientMethod::GitCommitChanges => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitCommitChanges),
        )),
        ClientMethod::GitCompareChanges => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitCompareChanges),
        )),
        ClientMethod::GitCommitMessage => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitCommitMessage),
        )),
        ClientMethod::GitCommitDetails => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitCommitDetails),
        )),
        ClientMethod::GitCommitFile => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitCommitFile),
        )),
        ClientMethod::GitChangeFile => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitChangeFile),
        )),
        ClientMethod::GitChangeFiles => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitChangeFiles),
        )),
        ClientMethod::GitConflictFile => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitConflictFile),
        )),
        ClientMethod::GitWorktreeList => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitWorktreeList),
        )),
        ClientMethod::GitWorktreeResolve => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitWorktreeResolve),
        )),
        ClientMethod::GitAIContribution => ClientRoute::Domain(DomainRoute::GitRead(
            GitReadMethod::Async(GitReadAsyncMethod::GitAIContribution),
        )),
        ClientMethod::GitCloneCancel => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Sync(GitWriteSyncMethod::GitCloneCancel),
        )),
        ClientMethod::GitTransportCancel => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Sync(GitWriteSyncMethod::GitTransportCancel),
        )),
        ClientMethod::GitInit => ClientRoute::Domain(DomainRoute::GitWrite(GitWriteMethod::Async(
            GitWriteAsyncMethod::GitInit,
        ))),
        ClientMethod::GitCommand => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitCommand),
        )),
        ClientMethod::GitIndexEdit => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitIndexEdit),
        )),
        ClientMethod::GitWorktreeChanges => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitWorktreeChanges),
        )),
        ClientMethod::GitClone => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitClone),
        )),
        ClientMethod::GitCloneTo => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitCloneTo),
        )),
        ClientMethod::GitStagedCommitPreview => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitStagedCommitPreview),
        )),
        ClientMethod::GitPullPreflight => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitPullPreflight),
        )),
        ClientMethod::GitCompleteConflict => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitCompleteConflict),
        )),
        ClientMethod::GitBranchSwitch => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitBranchSwitch),
        )),
        ClientMethod::GitBranchCreate => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitBranchCreate),
        )),
        ClientMethod::GitBranchDelete => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitBranchDelete),
        )),
        ClientMethod::GitWorktreeCreate => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitWorktreeCreate),
        )),
        ClientMethod::GitWorktreeDelete => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitWorktreeDelete),
        )),
        ClientMethod::GitWorktreeWatch => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitWorktreeWatch),
        )),
        ClientMethod::GitWorktreeUnwatch => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitWorktreeUnwatch),
        )),
        ClientMethod::GitStage => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitStage),
        )),
        ClientMethod::GitUnstage => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitUnstage),
        )),
        ClientMethod::GitReviewRemoval => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitReviewRemoval),
        )),
        ClientMethod::GitRemoveFiles => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitRemoveFiles),
        )),
        ClientMethod::GitDiscardWorktree => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitDiscardWorktree),
        )),
        ClientMethod::GitCommit => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitCommit),
        )),
        ClientMethod::GitFetch => ClientRoute::Domain(DomainRoute::GitWrite(
            GitWriteMethod::Async(GitWriteAsyncMethod::GitFetch),
        )),
        ClientMethod::GitPull => ClientRoute::Domain(DomainRoute::GitWrite(GitWriteMethod::Async(
            GitWriteAsyncMethod::GitPull,
        ))),
        ClientMethod::GitPush => ClientRoute::Domain(DomainRoute::GitWrite(GitWriteMethod::Async(
            GitWriteAsyncMethod::GitPush,
        ))),
        ClientMethod::InputCompletionsCancel
        | ClientMethod::DictationCleanupCancel
        | ClientMethod::MeetingAskCancel
        | ClientMethod::MeetingSummarizeCancel
        | ClientMethod::MeetingLocalAskCancel
        | ClientMethod::MeetingLocalSummarizeCancel => {
            ClientRoute::Domain(DomainRoute::SearchTerminal(SearchTerminalMethod::Sync(
                SearchTerminalSyncMethod::CancelOperation,
            )))
        }
        ClientMethod::FileFuzzyCancel => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Sync(SearchTerminalSyncMethod::FileFuzzyCancel),
        )),
        ClientMethod::FileGlobCancel => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Sync(SearchTerminalSyncMethod::FileGlobCancel),
        )),
        ClientMethod::GrepIndexStatus => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Sync(SearchTerminalSyncMethod::GrepIndexStatus),
        )),
        ClientMethod::GrepIndexRebuild => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Sync(SearchTerminalSyncMethod::GrepIndexRebuild),
        )),
        ClientMethod::TerminalCommandSession => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Sync(SearchTerminalSyncMethod::TerminalCommandSession),
        )),
        ClientMethod::TerminalBackgroundShells => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Sync(SearchTerminalSyncMethod::TerminalBackgroundShells),
        )),
        ClientMethod::TerminalBackgroundShellStop => {
            ClientRoute::Domain(DomainRoute::SearchTerminal(SearchTerminalMethod::Sync(
                SearchTerminalSyncMethod::TerminalBackgroundShellStop,
            )))
        }
        ClientMethod::FileGlob => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::FileGlob),
        )),
        ClientMethod::FileFuzzy => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::FileFuzzy),
        )),
        ClientMethod::InputCompletions => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::InputCompletions),
        )),
        ClientMethod::ContentSearchStart => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::ContentSearchStart),
        )),
        ClientMethod::ContentSearchRead => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::ContentSearchRead),
        )),
        ClientMethod::ContentSearchCancel => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::ContentSearchCancel),
        )),
        ClientMethod::GrepIndexDisableAndDelete => {
            ClientRoute::Domain(DomainRoute::SearchTerminal(SearchTerminalMethod::Async(
                SearchTerminalAsyncMethod::GrepIndexDisableAndDelete,
            )))
        }
        ClientMethod::TerminalProfileList => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalProfileList),
        )),
        ClientMethod::TerminalProfileResolve => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalProfileResolve),
        )),
        ClientMethod::TerminalEnvironmentRead => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalEnvironmentRead),
        )),
        ClientMethod::TerminalCreate => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalCreate),
        )),
        ClientMethod::TerminalCreateInSessionDirectory => {
            ClientRoute::Domain(DomainRoute::SearchTerminal(SearchTerminalMethod::Async(
                SearchTerminalAsyncMethod::TerminalCreateInSessionDirectory,
            )))
        }
        ClientMethod::TerminalDetach => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalDetach),
        )),
        ClientMethod::TerminalAttach => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalAttach),
        )),
        ClientMethod::TerminalWrite => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalWrite),
        )),
        ClientMethod::TerminalWriteBinary => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalWriteBinary),
        )),
        ClientMethod::TerminalProcessInfo => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalProcessInfo),
        )),
        ClientMethod::TerminalSendSignal => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalSendSignal),
        )),
        ClientMethod::TerminalSetAutoReplies => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalSetAutoReplies),
        )),
        ClientMethod::TerminalResize => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalResize),
        )),
        ClientMethod::TerminalRead => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalRead),
        )),
        ClientMethod::TerminalClose => ClientRoute::Domain(DomainRoute::SearchTerminal(
            SearchTerminalMethod::Async(SearchTerminalAsyncMethod::TerminalClose),
        )),
        ClientMethod::TestingDiscover => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::TestingDiscover),
        )),
        ClientMethod::TestingRun => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::TestingRun),
        )),
        ClientMethod::TestingPrepareDebug => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::TestingPrepareDebug),
        )),
        ClientMethod::TestingRead => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::TestingRead),
        )),
        ClientMethod::TestingCancel => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::TestingCancel),
        )),
        ClientMethod::TestingRelease => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::TestingRelease),
        )),
        ClientMethod::DebugWorkspaceRead => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::DebugWorkspaceRead),
        )),
        ClientMethod::DebugWorkspaceWrite => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::DebugWorkspaceWrite),
        )),
        ClientMethod::DebugSessionPrepare => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::DebugSessionPrepare),
        )),
        ClientMethod::DebugSessionReserve => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::DebugSessionReserve),
        )),
        ClientMethod::DebugSessionLifecycle => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::DebugSessionLifecycle),
        )),
        ClientMethod::DebugConsole => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Sync(DebugTestingSyncMethod::DebugConsole),
        )),
        ClientMethod::DebugAdapterStart => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugAdapterStart),
        )),
        ClientMethod::DebugBreakpointsSet => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugBreakpointsSet),
        )),
        ClientMethod::DebugBreakpointsRead => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugBreakpointsRead),
        )),
        ClientMethod::DebugInspectionStart => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugInspectionStart),
        )),
        ClientMethod::DebugInspectionRead => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugInspectionRead),
        )),
        ClientMethod::DebugSessionInitialize => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugSessionInitialize),
        )),
        ClientMethod::DebugExceptionsSet => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugExceptionsSet),
        )),
        ClientMethod::DebugSessionConfigure => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugSessionConfigure),
        )),
        ClientMethod::DebugSessionRequest => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugSessionRequest),
        )),
        ClientMethod::DebugSessionResponse => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugSessionResponse),
        )),
        ClientMethod::DebugSessionInput => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugSessionInput),
        )),
        ClientMethod::DebugAdapterSend => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugAdapterSend),
        )),
        ClientMethod::DebugAdapterRead => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugAdapterRead),
        )),
        ClientMethod::DebugAdapterClose => ClientRoute::Domain(DomainRoute::DebugTesting(
            DebugTestingMethod::Async(DebugTestingAsyncMethod::DebugAdapterClose),
        )),
    }
}

struct DispatchContext<'f, 'r> {
    connection: &'f mut ConnectionState,
    request: &'f mut JsonRpcRequest<Value>,
    cancellation: &'f CancellationToken,
    admitted_git_runtime: Option<&'f Arc<git_runtime::GitRuntime>>,
    timing: RequestTiming,
    read_batch: Option<&'r request_dispatch::ReadBatch>,
}

impl AppServer {
    pub(super) fn dispatch_request<'f, 'r>(
        &'f self,
        connection: &'f mut ConnectionState,
        request: &'f mut JsonRpcRequest<Value>,
        cancellation: &'f CancellationToken,
        admitted_git_runtime: Option<&'f Arc<git_runtime::GitRuntime>>,
        timing: RequestTiming,
        read_batch: Option<&'r request_dispatch::ReadBatch>,
    ) -> DispatchFuture<'f, 'r>
    where
        'r: 'f,
    {
        let domain = match client_method(&request.method).map(route_client_method) {
            Some(ClientRoute::TransportHello) => {
                return DispatchFuture::ready(
                    decode::<()>(&request.params)
                        .and_then(|()| result(&TransportHelloResult::current())),
                );
            }
            Some(ClientRoute::Initialize) => {
                return DispatchFuture::ready(self.initialize(connection, &request.params));
            }
            Some(ClientRoute::Domain(domain)) => Some(domain),
            None => None,
        };
        if !connection.is_initialized() {
            return DispatchFuture::ready(Err(RpcError::new(
                -32001,
                AppServerErrorName::NotInitialized,
            )));
        }
        let needs_workspace_access_check = connection.workspace_sessions_only();
        let needs_language_text = request.method.starts_with("language/")
            && request.params.get("syntaxDocumentId").is_some();
        let context = DispatchContext {
            connection,
            request,
            cancellation,
            admitted_git_runtime,
            timing,
            read_batch,
        };
        if needs_workspace_access_check || needs_language_text {
            return DispatchFuture::Pending(Box::pin(self.dispatch_with_prechecks(
                domain,
                needs_workspace_access_check,
                needs_language_text,
                context,
            )));
        }
        match domain {
            Some(domain) => self.dispatch_domain(domain, context),
            None => DispatchFuture::ready(Err(RpcError::new(
                -32601,
                AppServerErrorName::MethodNotFound,
            ))),
        }
    }

    #[inline(never)]
    async fn dispatch_with_prechecks<'f, 'r>(
        &'f self,
        domain: Option<DomainRoute>,
        needs_workspace_access_check: bool,
        needs_language_text: bool,
        context: DispatchContext<'f, 'r>,
    ) -> Result<Reply<'r>, RpcError>
    where
        'r: 'f,
    {
        if needs_workspace_access_check {
            self.check_workspace_session_access(&context.request.params)
                .await?;
        }
        if needs_language_text {
            self.syntax_processor
                .resolve_language_text(
                    context.connection,
                    &mut context.request.params,
                    context.cancellation,
                )
                .await?;
        }
        match domain {
            Some(domain) => self.dispatch_domain(domain, context).await,
            None => Err(RpcError::new(-32601, AppServerErrorName::MethodNotFound)),
        }
    }

    #[inline(never)]
    fn dispatch_domain<'f, 'r>(
        &'f self,
        domain: DomainRoute,
        context: DispatchContext<'f, 'r>,
    ) -> DispatchFuture<'f, 'r>
    where
        'r: 'f,
    {
        match domain {
            DomainRoute::WorkspaceCollab(method) => workspace_collab::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
            ),
            DomainRoute::Sessions(method) => sessions::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
            ),
            DomainRoute::TurnsRuntime(method) => turns_runtime::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
            ),
            DomainRoute::ProjectsWorkflows(method) => projects_workflows::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
                context.read_batch,
            ),
            DomainRoute::MemoriesSymphony(method) => memories_symphony::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
            ),
            DomainRoute::ConfigAccounts(method) => config_accounts::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
                context.read_batch,
            ),
            DomainRoute::ConnectorsMcp(method) => {
                connectors_mcp::dispatch(self, method, context.connection, context.request)
            }
            DomainRoute::Extensions(method) => {
                extensions::dispatch(self, method, context.connection, context.request)
            }
            DomainRoute::Media(method) => media::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
            ),
            DomainRoute::FilesystemSyntax(method) => filesystem_syntax::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
                context.timing,
                context.read_batch,
            ),
            DomainRoute::Language(method) => language::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
            ),
            DomainRoute::GitRead(method) => git_read::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
                context.admitted_git_runtime,
            ),
            DomainRoute::GitWrite(method) => git_write::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
                context.admitted_git_runtime,
            ),
            DomainRoute::SearchTerminal(method) => search_terminal::dispatch(
                self,
                method,
                context.connection,
                context.request,
                context.cancellation,
                context.read_batch,
            ),
            DomainRoute::DebugTesting(method) => {
                debug_testing::dispatch(self, method, context.connection, context.request)
            }
        }
    }
}

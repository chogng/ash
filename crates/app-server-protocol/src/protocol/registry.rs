#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountCreditBalanceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLoginCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLoginCancelResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLoginCancelStatusDto;
use crate::protocol::account::AccountLoginCompleted;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLoginCompletionStatusDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLoginFailureDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLoginMethodDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLoginStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLoginStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLogoutParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLogoutResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountLogoutStatusDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountRateLimitDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountRateLimitWindowDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountRateLimitsReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountRateLimitsReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountStatusDto;
use crate::protocol::account::AccountUpdated;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::AccountXaiUsageDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::account::GitHubAccessDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentCapabilitiesReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentRoleCatalogResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentRoleEntry;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentRoleListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentRoleUserCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentRoleUserDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentRoleUserUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentThread;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentToolCapabilityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentToolSourceGroupDto;
use crate::protocol::agent::AgentToolsChangedParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentToolsReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::AgentToolsReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::SandboxDiagnosticDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::SandboxNetworkModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::SandboxReadinessDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::ToolAuthorityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::ToolExposureDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::agent::ToolSourceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::approval_environment::ApprovalEnvironmentCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::approval_environment::ApprovalEnvironmentReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::approval_environment::ApprovalEnvironmentReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::approval_environment::ApprovalEnvironmentSaveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::approval_environment::ApprovalEnvironmentScanParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::approval_environment::ApprovalEnvironmentScanResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::approval_environment::ApprovalEnvironmentScope;
use crate::protocol::artifact_catalog::ArtifactCatalogChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactCatalogListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactCatalogListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactCatalogRegisterParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactCatalogRegisterResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactCatalogRemoveDocumentParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactCatalogRemoveDocumentResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactClaimWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactClaimWriteResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactRegistrationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactReleaseWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactResourceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::ArtifactSourceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::artifact_catalog::{
    ArtifactArchiveParams, ArtifactArchivePart, ArtifactArchiveResult, CanvasAssetSource,
    CanvasGrantAsset, CanvasGrantParams, CanvasGrantTarget, CanvasLibraryChange,
};
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetCatalogEntry;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetCatalogParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetCatalogResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetCatalogUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetCollection;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetCollectionDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetImageType;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetImportParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetImportStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetImportStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetImportWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetImportWriteResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetVersionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetVersionResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentImportRemoteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentMaterializeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentResourceOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupContentDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupDiscardParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupListPageParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupListPageResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupMoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupMoveResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupRecordDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupRevisionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupWorkspaceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupWorkspacesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupWorkspacesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::backup::BackupWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::TextDocumentsCapability;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugBreakpointDefinition;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugConsoleParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugDataBreakpoint;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugFunctionBreakpoint;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionLifecycleParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionPrepareParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSourceBreakpoint;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugWorkspaceEdit;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugWorkspaceReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugWorkspaceResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugWorkspaceSnapshot;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugWorkspaceState;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugWorkspaceStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugWorkspaceWriteParams;
use crate::protocol::extension_host::ExtensionClientRequestParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsAddSourceParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsAvailableUpdateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSetSourceEnabledParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSetUpdatePolicyParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSourcesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsUpdatePolicyDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsUpdatesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::{ExtensionRegistryKindDto, ExtensionsSourceDto};
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitAIContributionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitAIContributionResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitAIEditorEvidenceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitInteractionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRemovalEntryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRemovalFileDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRemovalModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRemovalReviewResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRemoveFilesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::message_history::MessageHistoryAppendParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::message_history::MessageHistoryEntry;
#[cfg(any(test, feature = "export"))]
use crate::protocol::message_history::MessageHistoryKind;
#[cfg(any(test, feature = "export"))]
use crate::protocol::message_history::MessageHistoryPage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::message_history::MessageHistoryReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfAppendParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfAppendResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfAttachmentPolicy;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfCancelRenderParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfCleanupItem;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfCleanupReport;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfCloseParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfCompressionReport;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfCopyVerification;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfCropReport;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfFieldLocation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfFormField;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfFormOption;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfFormValue;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfOcrLanguage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfOcrPage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfOpenResourceParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfOpenResourceResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfOutlineParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfOutlineResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfPageDifference;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfPageParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfPlanPage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfPrefetchRegionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfPrivacyCounts;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfProcessOperation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfProcessParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfProcessResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfRedactionRegion;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfRedactionReport;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfRenderPageParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfSearchParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfSkippedField;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfSkippedPage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfSource;
#[cfg(any(test, feature = "export"))]
use crate::protocol::pdf::PdfTextDifference;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionCatalogPageParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionListParams;
#[cfg(any(test, feature = "export"))]
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyControlParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyEnableParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyIssueEditor;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyIssueReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyIssueSettingsUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyIssueUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyMessagesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectBotRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectChange;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectMutationDisposition;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectMutationResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectTeamEnsureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyProjectUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyPublishParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonyPullParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::symphony::SymphonySubmitParams;
use crate::protocol::text_document::TextDocumentApplyParams;
use crate::protocol::text_document::TextDocumentApplyRenameParams;
use crate::protocol::text_document::TextDocumentApplyResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::text_document::TextDocumentChangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::text_document::TextDocumentConfirmRenameParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::text_document::TextDocumentContentDto;
use crate::protocol::text_document::TextDocumentListParams;
use crate::protocol::text_document::TextDocumentListResult;
use crate::protocol::text_document::TextDocumentPrepareRenameParams;
use crate::protocol::text_document::TextDocumentPrepareRenameResult;
use crate::protocol::text_document::TextDocumentReadParams;
use crate::protocol::text_document::TextDocumentReadResult;
use crate::protocol::text_document::TextDocumentReferencesResult;
use crate::protocol::text_document::TextDocumentReleaseParams;
use crate::protocol::text_document::TextDocumentSymbolParams;
use crate::protocol::text_document::TextDocumentTurnFinished;
#[cfg(any(test, feature = "export"))]
use crate::protocol::text_document::TextDocumentTurnOutcome;
#[cfg(any(test, feature = "export"))]
use ash_debug_contract::DebugConsoleEntry;
#[cfg(any(test, feature = "export"))]
use ash_debug_contract::DebugConsoleEntryKind;
#[cfg(any(test, feature = "export"))]
use ash_debug_contract::DebugConsoleSnapshot;
#[cfg(any(test, feature = "export"))]
use ash_debug_contract::DebugExceptionsSnapshot;
#[cfg(any(test, feature = "export"))]
use ash_debug_contract::DebugSessionAction;
#[cfg(any(test, feature = "export"))]
use ash_debug_contract::DebugSessionAdmission;
#[cfg(any(test, feature = "export"))]
use ash_debug_contract::DebugSessionRelation;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfAnnotation;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfAnnotationEdit;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfAnnotationRestriction;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfCharacter;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfHistoryRaster;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfOutlineEntry;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfOutlineTarget;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfPage;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfPoint;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfRasterRegion;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfRect;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfSearchCursor;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfSearchMatch;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfSearchRequest;
#[cfg(any(test, feature = "export"))]
use ash_pdf::PdfSearchResult;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonyControl;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonyConversation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonyMessage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonyMessageRole;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonyMessages;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonySnapshot;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonyTaskStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonyWorkflow;
#[cfg(any(test, feature = "export"))]
use ash_protocol::VoiceHistoryCoverage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::VoiceHistoryEntry;
#[cfg(any(test, feature = "export"))]
use ash_protocol::VoiceHistoryFilter;
#[cfg(any(test, feature = "export"))]
use ash_protocol::VoiceHistoryPage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::VoiceHistoryQuery;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionClientOperation;
use external_ext_protocol::ExtensionClientResult;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionCommandMenu;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionConfigurationTarget;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionDebugSessionOptions;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionDiagnostic;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionDiagnosticEntry;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionDiagnosticSeverity;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionDocumentEdit;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionDocumentSnapshot;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionHostInitialization;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionLocalization;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionMessageSeverity;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionProgressOptions;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionQuickPickItem;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionStatusBarAlignment;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionStatusBarCommand;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionStatusBarEntry;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionTextEdit;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionTextPosition;
#[cfg(any(test, feature = "export"))]
use external_ext_protocol::ExtensionWorkspaceFolder;
#[cfg(any(test, feature = "export"))]
use guardian_environment::CommandEvidence;
#[cfg(any(test, feature = "export"))]
use guardian_environment::CommandSource;
#[cfg(any(test, feature = "export"))]
use guardian_environment::EntryInput;
#[cfg(any(test, feature = "export"))]
use guardian_environment::EntryKind;
#[cfg(any(test, feature = "export"))]
use guardian_environment::EnvironmentDraft;
#[cfg(any(test, feature = "export"))]
use guardian_environment::EnvironmentEntry;
#[cfg(any(test, feature = "export"))]
use guardian_environment::EnvironmentProfile;
#[cfg(any(test, feature = "export"))]
use guardian_environment::EnvironmentSource;
#[cfg(any(test, feature = "export"))]
use guardian_environment::HistoryCoverage;
#[cfg(any(test, feature = "export"))]
use guardian_environment::HistoryScanOptions;
#[cfg(any(test, feature = "export"))]
use guardian_environment::ScanOptions;
#[cfg(any(test, feature = "export"))]
use guardian_environment::SourceKind;

#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::assets::AssetReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentUploadCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentUploadFinishParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentUploadStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentUploadStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentUploadWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::attachments::AttachmentUploadWriteResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationPreviewParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationPreviewResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationRunParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationRunReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationRunsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationRunsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationStopParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::automation::AutomationWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserBinaryPayload;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserCanvasDefinition;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserCanvasDefinitionId;
use crate::protocol::browser::BrowserCanvasListParams;
use crate::protocol::browser::BrowserCanvasListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserCanvasPresentation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserCdpOperationDto;
use crate::protocol::browser::BrowserCloseParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserConfigureParams;
use crate::protocol::browser::BrowserCreateParams;
use crate::protocol::browser::BrowserCreateResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserElementTargetDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserFaviconCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserFaviconReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserFaviconReadResult;
use crate::protocol::browser::BrowserListParams;
use crate::protocol::browser::BrowserListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserNetworkAuthorizeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserNetworkAuthorizeResult;
use crate::protocol::browser::BrowserObserveParams;
use crate::protocol::browser::BrowserObserveResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserPageSummary;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserPerformActionDto;
use crate::protocol::browser::BrowserPerformParams;
use crate::protocol::browser::BrowserPerformResult;
use crate::protocol::browser::BrowserSharingSetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserTcpOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserTcpParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserTcpReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserTcpWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserTcpWriteResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserTextInputTargetDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::browser::BrowserUploadFile;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallControlParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallDeployment;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallDocument;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallDocumentChange;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallDocumentParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallEndParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallInvitation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallInviteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallMemberParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallResourceParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallRoleParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallScreenChannel;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallScreenFrame;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallScreenFrames;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallScreenSource;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallScreenSources;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::CallStartParams;
use crate::protocol::call::CallStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::call::ScreenTarget;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::Channel;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelChange;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelConnectParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelConnection;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelEditParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelInvitation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelInviteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelMember;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelMessage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelMessageAction;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelMessagePage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelMessagesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelResourceAccess;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelResourceParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelRole;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::ChannelSnapshot;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::LocalMeetingQuestionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::LocalMeetingSummaryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingAction;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingAnswer;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingAssignment;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingAssignmentChange;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingAssignmentParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingAssignments;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingGap;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingHistoryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingInfo;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingMinutes;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingMinutesLanguage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingMinutesOptions;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingMinutesTemplate;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingNote;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingNoteKind;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingPage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingPermission;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingPermissions;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingPurpose;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingQuestionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingSegment;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingState;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::MeetingSummaryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomOpenResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomPresence;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomPresenceParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomPresenceReadParams;
use crate::protocol::collaboration::RoomPresenceSnapshot;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomSnapshot;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomStatusParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomSubmitParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::collaboration::RoomSubmitResult;
use crate::protocol::collaboration::RoomUpdate;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::AgentInteractionCapability;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::BrowserCapability;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::ClientCapabilities;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::ClientInfo;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::CommandId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::DirectoryGrantsHostCapability;
use crate::protocol::common::EmptyParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::ItemId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::RequestId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::SchemaHash;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::ServerInfo;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::ServerOperatingSystem;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::SessionId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::StreamInstanceId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::ThreadId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::ToolCallId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::ToolName;
#[cfg(any(test, feature = "export"))]
use crate::protocol::common::TurnId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::AgentToolInfo;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::AgentToolOperation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::AgentToolState;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::AgentToolsListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::AgentToolsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::AgentToolsUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ApprovalReviewModelSelectionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::CommandFileAccessDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::CommandNetworkAccessDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::CommitMessageAuthorizeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::CommitMessageRevokeParams;
use crate::protocol::config::ConfigChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ConfigCommandDispositionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ConfigCommandResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ConfigReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ConfigUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::CustomProviderConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::CustomProviderProtocolDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::DirectoryGrantsEntryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::DirectoryGrantsForgetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::DirectoryGrantsListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::DirectoryGrantsReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::DirectoryGrantsReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::DirectoryGrantsSetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicyActionKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicyEffectDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicyHostMatcherDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicyRuleDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicyRuleRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicyRuleUpsertParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicyScopeMatcherDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicySelectorDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecPolicyTokenDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ExecutionConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::FrontendConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::GitAutoFetchModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::GitConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::GrepBackendDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookActionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookEnablementDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookEventDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookEventSetEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookMatcherDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookSetEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookSourceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::HookUpsertParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::LanguageServerConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::LanguageServerConfigureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::LanguageServerEnablementScope;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::LanguageServerModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::LanguageServerRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::LanguageServerSetEnabledParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::McpCredentialBindingDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::McpServerConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::McpServerEnablementDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::McpServerRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::McpServerSetEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::McpServerUpsertParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::McpTransportDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ModelContextConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ModelRefDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::PluginRequestDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::PluginRequestEnablementDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::PluginRequestRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::PluginRequestSetEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::PluginRequestUpsertParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ProjectHookEventSetEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ProjectHookSetEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ProviderConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ProviderConfigureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ProviderRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::SettingsSearchDocument;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::SettingsSearchParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::SettingsSearchResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::SkillSourceAddParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::SkillSourceConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::SkillSourceEnablementDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::SkillSourceRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::SkillSourceSetEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::TaskModelSelectionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::TimeContextConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ToolSearchConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ToolSearchConfigureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ToolSearchEmbeddingStatusDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::ToolSearchModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::TraceConfigDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::config::TraceRecordingStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorAccountDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorApiTokenConnectParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorAvailableActionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorCommandDispositionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorCommandResultDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorConnectionStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorCredentialCleanupDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorCredentialCleanupParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorDeviceOAuthPollParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorDeviceOAuthPollResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorDeviceOAuthStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorDeviceOAuthStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorDisconnectParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorDisconnectResultDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorOAuthCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorOAuthCompleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorOAuthMethodDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorOAuthRefreshParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorOAuthStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorOAuthStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorPackageIssueDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorSecretDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::connectors::ConnectorSetEnabledParams;
use crate::protocol::connectors::ConnectorsChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugAdapterCloseParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugAdapterConnectionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugAdapterMessageDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugAdapterReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugAdapterReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugAdapterSendParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugAdapterStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugAdapterStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugBreakpointBinding;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugBreakpointIntent;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugBreakpointLocation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugBreakpointUnsupported;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugBreakpointsSetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugBreakpointsSnapshot;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugDataAccess;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugExceptionFilterDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugExceptionsSetResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugExecutionStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugInitializationPhaseDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugInspection;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugInspectionReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugInspectionResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugInspectionStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugInspectionStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugInspectionValue;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugLaunchRequestDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugMessageDirectionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugScopeVariables;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionCapabilitiesDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionConfigureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionInitializeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionInputParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionRequestParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionRequestResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionResponseParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionResponseResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSessionSnapshotDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugSourceAddress;
#[cfg(any(test, feature = "export"))]
use crate::protocol::debug::DebugWatchValue;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::AgentHostDebugLogFile;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::AgentHostDebugLogsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::AgentHostDebugLogsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::FeedbackPrepareParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::FeedbackUploadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::HttpCompatibilityModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkCheckDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkCheckOutcomeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkDiagnosticsRunResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkFailureDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkHttpConfigureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkPurposeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkRouteDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::NetworkTargetDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationAudioInput;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationAudioParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationBackend;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationCleanupParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationCleanupResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationCloudProvider;
use crate::protocol::dictation::DictationEnded;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationInputDevice;
use crate::protocol::dictation::DictationModelChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationModelList;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationModelOperation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationModelParams;
use crate::protocol::dictation::DictationModelProgress;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationModelStage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationModelStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationModelStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationOptions;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationOptionsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationResourceParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::dictation::DictationStopResult;
use crate::protocol::dictation::DictationTranscript;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diff::DiffComputeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diff::DiffComputeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diff::DiffComputeRowDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diff::DiffHunkDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diff::DiffRangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diff::DiffRowKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::DirContributionsDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::DirGrantDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::EnvDirDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::EnvDirReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::EnvDirSetEntry;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::EnvDirsSetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::EnvDirsSetResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::PermissionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirAddParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirAddResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirMoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirMoveResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirMutationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirMutationResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirSelector;
#[cfg(any(test, feature = "export"))]
use crate::protocol::environment::SessionDirectoryGrantSetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::error::AppServerError;
#[cfg(any(test, feature = "export"))]
use crate::protocol::error::AppServerErrorData;
#[cfg(any(test, feature = "export"))]
use crate::protocol::error::AppServerErrorName;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostActivateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostActivationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostActivationEventDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostCancellationReasonDto;
use crate::protocol::extension_host::ExtensionHostChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostCommandContributionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostDebugActivationPhaseDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostExtensionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostExternalUriSchemeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostFailureCodeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostFailureDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostInvokeCancelDispositionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostInvokeCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostInvokeCancelResult;
use crate::protocol::extension_host::ExtensionHostInvokeCompleted;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostInvokeReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostInvokeReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostInvokeStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostInvokeStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostLanguageProviderOperationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostLifecycleDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostOutputChannelKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostOutputEventDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostOutputOperationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostOutputSeverityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostReconcileModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostReconcileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostRegistrationDescriptorDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostRegistrationKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostSnapshotDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_host::ExtensionHostStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_items::ExtensionItemsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_items::ExtensionItemsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_items::GroundedWebAnswer;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_items::WebSearchTakeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_items::WebSearchTakeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionCatalogReloadDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionColorThemeReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionColorThemeSourceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionDiagnosticCodeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionDiagnosticDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionRendererClientDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionResourceOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionResourceOpenResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionRuntimeBindingDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extensions::ExtensionSourceKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsCancelBinaryReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsCancelElevatedWriteParams;
use crate::protocol::fs::FsChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsCopyParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsCreateDirectoryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsCreateFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsDeleteFileIfUnchangedParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsDeleteFileIfUnchangedResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsDeleteMode;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsDirectoryTarget;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsExistingTargetBehavior;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsFileType;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsFileWriteMode;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsFileWriteOptions;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsGetMetadataParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsGetMetadataResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsMissingTargetBehavior;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsPasteSystemFilesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsPathCaseSensitivity;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsPathCaseSensitivityScope;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadBinaryFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadBinaryFileResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadDirectoryEntry;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadDirectoryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadDirectoryResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadFileResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadPathCaseSensitivityParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsReadPathCaseSensitivityResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsRenameParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsResolvePathParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsResolvePathResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsUploadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsUploadStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsUploadWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsWriteBinaryFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsWriteFileElevatedParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsWriteFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::fs::FsWriteFileResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitBlameParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitBlameResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitBranchCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitBranchDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitBranchDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitBranchListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitBranchSwitchParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCatalogResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitChangeFileComparisonDto;
use crate::protocol::git::GitChangeFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitChangeFileResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitChangeFilesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitChangeFilesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitChangeStatusDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitChangesSummaryResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCheckIgnoreCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCheckIgnoreCancelResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCheckIgnoreCancelStatusDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCheckIgnoreParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCheckIgnoreResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitClientOptionsDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCloneCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCloneCancelResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCloneParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCloneResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCloneToParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommandDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommandOutcomeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommandParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommandResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitChangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitChangesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitChangesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitDetailsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitFileContentDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitFileResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitHooksDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitIdentityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitMessageResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitScopeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitSigningDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitSignoffDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitStatisticsDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCommitSummaryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCompareChangesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCompareChangesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitComparisonModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitCompleteConflictParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitConflictFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitConflictFileResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitConflictResolutionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitDiffStatisticsDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitDiscoveryFolderDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitDiscoveryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitEmptyCommitPolicyDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitFetchModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitFetchParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitFileHistoryItemDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitFileHistoryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitFileHistoryResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitGraphParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitGraphResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitHeadDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitHistoryRefsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitHistoryResult;
use crate::protocol::git::GitIgnoreChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitIndexDiffResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitIndexEditParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitIndexHunkDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitIndexSelectionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitInitParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitInstallationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitIntegrationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitIntegrationStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitNamedRefDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitOperationResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitPathsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitPullModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitPullParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitPullPreflightResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitPushModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitReferenceCommitDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitReferenceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitReferenceKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRemoteDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRemoteProviderDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRepositoriesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRepositoryChangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRepositoryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRepositoryIdentityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitRepositoryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitStagedCommitPreviewResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitStashDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitStashModeDto;
use crate::protocol::git::GitStatusChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitStatusResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitSubmoduleStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTextDiffDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTextDiffParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTextDiffProjectionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTextDiffResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTransportOperationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTransportOptionsDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTransportOutcomeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTransportParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitTransportResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitUpstreamDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitVersionResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeCreateResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeDeleteMode;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeResolveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeResolveResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::git::GitWorktreeStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::goal::ThreadGoalClearParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::goal::ThreadGoalClearResponse;
use crate::protocol::goal::ThreadGoalClearedNotification;
#[cfg(any(test, feature = "export"))]
use crate::protocol::goal::ThreadGoalGetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::goal::ThreadGoalGetResponse;
#[cfg(any(test, feature = "export"))]
use crate::protocol::goal::ThreadGoalSetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::goal::ThreadGoalSetResponse;
use crate::protocol::goal::ThreadGoalUpdatedNotification;
#[cfg(any(test, feature = "export"))]
use crate::protocol::initialize::CapabilityContract;
#[cfg(any(test, feature = "export"))]
use crate::protocol::initialize::InitializeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::initialize::InitializeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::initialize::ProtocolVersion;
#[cfg(any(test, feature = "export"))]
use crate::protocol::initialize::ServerCapabilities;
#[cfg(any(test, feature = "export"))]
use crate::protocol::initialize::TransportHelloResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionDiagnosticDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionImportItem;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionImportParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionImportPreviewParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionImportPreviewResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionImportResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionImportSource;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionImportStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionLoadDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::instructions::InstructionScopeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issues::IssueComment;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issues::IssueConfigureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issues::IssueListParams;

#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubAccount;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubAccountConnectParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubAccountListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubAccountsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubBranchProtectionResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCommentCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCommentDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCommentListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCommentUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubFileContent;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubFileReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubForkCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubForkResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubIssue;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubIssueCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubIssueListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubIssueListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubIssueUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubManagedSettingsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubManagedSettingsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubNotificationReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubNotificationsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubNotificationsReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubNotificationsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubNumberParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPageParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequest;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRemoteRepository;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryBlobParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryBlobResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryBranchesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryBranchesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositorySearchParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositorySearchResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryTreeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryTreeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRequestedReviewers;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewComment;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewCommentDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewCommentEditParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewCommentsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewDiffParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewDiffResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewThreadReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewThreadReplyParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewThreadResolveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewThreadsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewThreadsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubReviewersChangeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubSandboxParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubSandboxResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubSessionIssueParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubSessionIssuesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubSessionIssuesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubSessionPullRequestParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubSessionPullRequestsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubSessionPullRequestsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubShareLinkParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubShareLinkResult;

#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCheckDetailsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCheckDetailsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCheckLogResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCheckParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubChecksParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCommit;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCommitParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubMergeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestFilesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestLifecycleParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestMergeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestReview;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestReviewParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestReviewsResult;

#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubAssigneesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubCancelResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubChecksResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubLabel;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubLabelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubLabelsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestChecksParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubPullRequestChecksResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::github::GitHubRepositoryResult;

#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::WireLogDirection;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::WireLogFrame;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::WireLogFrameKind;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::WireLogPage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::WireLogParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::diagnostics::WireLogReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsAcquireCapabilityParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsAcquiredCapabilityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsActivationSpecDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsArtifactHandleDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsAvailableCapabilityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsBuiltInProviderDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsBuiltInProviderEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsBuiltInProvidersResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsCapabilityDescriptorDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsCapabilityKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsCapabilityLeaseDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsCapabilityRefDto;
use crate::protocol::extension_packages::ExtensionsChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsConnectorActivationSpecDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsDeveloperDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsDownloadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsEditorExecutionKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsEditorExtensionPolicyActionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsEditorExtensionPolicyDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsEditorExtensionPolicyParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsEditorExtensionsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsExecutableActivationSpecDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsExecutableRuntimeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsGetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsIconParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsInstallParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsInstallationStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsInstalledPackageDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsLanguageActivationSpecDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsListInstalledResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsLocalizationActivationSpecDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsLookupParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsMcpActivationSpecDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsMcpPreviewDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsMcpTransportDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsOpenResourceParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsPackageDetailsDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsPackageRefDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsPackageSourceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsPackageSummaryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsProviderToolDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsRecommendationEnvironmentResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsRecommendationPlatformDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsReleaseCapabilityParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsResourceContentDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsResourceRefDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSearchPageParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSearchPageResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSearchParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSearchResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSetToolPermissionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsSkillActivationSpecDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsThemeActivationSpecDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsToolDetailsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsToolDetailsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsToolPermission;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsUiTargetDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsUninstallModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsUninstallParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsUpstreamReferenceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::extension_packages::ExtensionsUpstreamRegistryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::input_completions::InputCompletionsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::input_completions::InputCompletionsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issue_reporter::IssueReporterCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issue_reporter::IssueReporterCancelResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issue_reporter::IssueReporterContext;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issue_reporter::IssueReporterIssue;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issue_reporter::IssueReporterSearchParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issue_reporter::IssueReporterSearchResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issue_reporter::IssueReporterSubmitParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issues::IssueListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issues::IssueReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::issues::IssueReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCancelResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCancelStatusDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCloseParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCodeActionDiagnosticDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCodeActionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCodeActionsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCodeActionsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCodeLensDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCodeLensesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageColorDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageColorPresentationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageColorPresentationsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageColorPresentationsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCommandDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCompletionDetailsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCompletionInsertTextFormatDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCompletionItemDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCompletionItemKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCompletionTriggerKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCompletionsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageCompletionsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDiagnosticReportKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDiagnosticSeverityDto;
use crate::protocol::language::LanguageDiagnosticsNotification;
use crate::protocol::language::LanguageDiagnosticsRefreshNotification;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDirectoryDiagnosticSnapshotDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDirectoryDiagnosticsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDirectoryDiagnosticsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDirectoryEditDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDirectoryEditEntryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDirectorySymbolDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDirectorySymbolsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDirectorySymbolsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentColorDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentColorsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentDiagnosticsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentDiagnosticsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentEditDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentFeaturesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentFormattingParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentLinkDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentLinksResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentSymbolDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageDocumentSymbolsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageExecuteCommandParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageFoldingRangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageFoldingRangeKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageFoldingRangesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageFoldingRangesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageFoldingSplice;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageFormattingOptionsDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageFormattingResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageHierarchyEntryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageHierarchyItemDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageHierarchyKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageHierarchyParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageHierarchyResultDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageHoverContentFormatDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageHoverParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageHoverResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageInlayHintDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageInlayHintKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageInlayHintsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageInlayHintsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageLinkedEditingRangesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageLinkedEditingRangesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageLocationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageLocationKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageLocationsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageLocationsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageOnTypeFormattingParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageOperationParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageParameterInformationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguagePositionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguagePrepareRenameParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguagePrepareRenameResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageRangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageRangeFormattingParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageRenameParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageRenamePreparationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageResolveCodeActionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageResolveCodeLensParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageResolveCompletionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageResolveDocumentLinkParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSaveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSemanticTokenDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSemanticTokensParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSemanticTokensResult;
use crate::protocol::language::LanguageServerCapabilitiesNotification;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerControlActionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerControlParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerDescriptorDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerFeatureDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerInventoryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerInventoryEntryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerInventoryScope;
use crate::protocol::language::LanguageServerMessageNotification;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerMessageSeverityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerMessageSourceDto;
use crate::protocol::language::LanguageServerProgressNotification;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerSourceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServerStateDto;
use crate::protocol::language::LanguageServerStateNotification;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServersParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageServersResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSignatureHelpParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSignatureHelpResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSignatureHelpTriggerKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSignatureInformationDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSynchronizeEditsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSynchronizeEditsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageSynchronizeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageTextDocumentEditDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::language::LanguageTextEditDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpChatProviderParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpChatProviderResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpOAuthCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpOAuthCompleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpOAuthMutationParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpOAuthMutationResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpOAuthStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpOAuthStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpSecretDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpServerRuntimeIntentDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpServerRuntimeIntentParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpServerRuntimeIntentResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpServerRuntimeStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpServerStatusDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::McpServerStatusResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::SessionMcpServerEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::SessionMcpServersParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::SessionMcpServersResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolAppCallParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolAppCallResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolAppListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolAppListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolAppResourceOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolResourceCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolResourceEncoding;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolResourceOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::mcp::ToolResourceOpenResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryAddParams;
use crate::protocol::memory::MemoryChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryCitationReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryPolicyReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryPolicyUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryScopeDescriptor;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryScopesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryScopesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemorySearchParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory::MemoryUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::memory_diagnostics::MemoryDiagnosticsSessionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ContextReadDetail;
use crate::protocol::model::ContextReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ContextReadResult;
use crate::protocol::model::ContextReadScope;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ContextToolDefinition;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelAvailabilityParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelAvailabilityResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelCatalogEntry;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelCatalogIssue;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelCatalogScope;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelCatalogSource;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelCatalogStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelExecutionAvailability;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::model::ModelPreferencesUpdateParams;
use crate::protocol::notification::ThreadTranscriptTextAppend;
use crate::protocol::notification::ThreadTranscriptUpdateEnvelope;
use crate::protocol::notification::ThreadUpdateEnvelope;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginCommandDispositionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginCommandResultDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginDirectoryAccessDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginExportArchiveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginExportArchiveResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginInstallArchiveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginInstallArchiveResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginInstallLocalParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginInstallLocalResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginMcpServerDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginPackageCommandParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginPackageDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::plugins::PluginPermissionDto;
use crate::protocol::plugins::PluginsChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectAppearanceFieldDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectAppearanceUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectBotRemoveParams;
use crate::protocol::projects::ProjectChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectCommandDispositionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectConversationMembership;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectConversationMembershipParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectDetailsUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectLifecycleParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectMaterialDto;
#[cfg(any(test, feature = "export"))]
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectMutationResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectRootAddParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectRootDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectRootRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectRootUpdateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectScopeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectSessionMutationParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectStatusDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectSummaryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::projects::ProjectTeamEnsureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderApiKeyDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderApiKeyPolicyDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderApiKeyRemoveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderApiKeySetParams;
use crate::protocol::provider::ProviderApiKeySetResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderCatalogEntryDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderConnectionSelectionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderModelsAuthorityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderModelsListFailureCodeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderModelsListFailureDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderModelsListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderModelsListResult;
use crate::protocol::provider::ProviderModelsUpdated;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderMonthlyUsageDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderProbeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderProbeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderSubscriptionQuotaReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderSubscriptionQuotaReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::provider::ProviderSubscriptionRenewal;
use crate::protocol::provider::ProviderSubscriptionReuse;
#[cfg(any(test, feature = "export"))]
use crate::protocol::queue::QueueCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::queue::QueueChangeTarget;
use crate::protocol::queue::QueueChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::queue::QueueEditAction;
#[cfg(any(test, feature = "export"))]
use crate::protocol::queue::QueueEditParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::queue::QueueEnqueueParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::queue::QueueListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::queue::QueueListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::resources::ResourceMetadataParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::resources::ResourceMetadataResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::resources::ResourceReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::resources::ResourceReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::resources::ResourceReleaseParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchCaseSensitivity;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchFreshness;
#[cfg(any(feature = "export", test))]
use crate::protocol::search::ContentSearchIndexStats;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchMatch;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchMatchRange;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchPatternKind;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchStartParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::ContentSearchStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::FileFuzzyMatch;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::FileFuzzyParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::FileFuzzyResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::FileGlobCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::FileGlobParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::FileGlobResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::FileGlobTarget;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::GrepIndexDisableAndDeleteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::GrepIndexDisableAndDeleteResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::GrepIndexStatusResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::search::LocalIndexClearOutcomeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::secrets::SecretStorageMode;
#[cfg(any(test, feature = "export"))]
use crate::protocol::secrets::SecretStorageModeSetParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::secrets::SecretStorageStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::secrets::SecretStorageStatusResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::secrets::SecretStorageType;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::ActivityTitleParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::ActivityTitleResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::AdvisorConfigureResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::ComparisonForkParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::InlineQuestionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::MessageCheckpointsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::MessageCheckpointsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::RewriteCommandInterpretation;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionCatalogReadResult;
use crate::protocol::session::SessionChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionCreateParams;
use crate::protocol::session::SessionDeleted;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionEnvironmentProfileReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionEnvironmentProfileReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionEnvironmentProfileSaveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionEnvironmentVariables;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionRequest;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionRequestParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionRequestResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionResourceStop;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionRewriteResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionRuntimeCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionRuntimeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionStartTurnParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionSubscribeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionSubscribeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionThreadProjection;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionThreadReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionThreadReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionThreadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionThreadSubscribeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionThreadSubscribeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionThreadUnsubscribeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionTraceDiagnosticsReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionTraceDiagnosticsReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionTraceGraphReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionTracePayloadReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionTracePayloadReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionTraceReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionTraceReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionUnsubscribeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionUsageBySessionResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionUsageClearResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionUsageParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionUsageResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::SessionWorktreeStart;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::ThreadHistoryBoundary;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::ThreadSnapshotHistory;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::ToolResultPreview;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::ToolResultTextReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::session::ToolResultTextReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillCatalogReloadDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillCompatibilityDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillDiagnosticCodeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillDiagnosticDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillEnablementDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillResourceKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillResourceOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillResourceOpenResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillSetEnablementParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::skills::SkillSourceKindDto;
use crate::protocol::skills::SkillsChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::slash_commands::SlashCommandArgumentModeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::slash_commands::SlashCommandDefinition;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxAnalyzeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxAnalyzeResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxBracketDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxCaptureDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxCloseParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxDiagnosticDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxDiagnosticKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxDiagnosticsSpliceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxEditDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxFactsDeltaDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxFoldingRangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxFoldsSpliceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxLanguageDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxLineRangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxOpenParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxPositionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxQueryKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxQueryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxQueryResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxQueryTimingDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxRangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxRowDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxSelectionRangeDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxSelectionRangesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxSelectionRangesResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxSymbolDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxSymbolKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxSymbolsSpliceDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxTokenDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxTokenKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::syntax::SyntaxUpdateParams;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelCatalogFreshness;

use crate::protocol::session::AgentRequestWithdrawn;
#[cfg(any(test, feature = "export"))]
use crate::protocol::speech::SpeechInstructionKind;
#[cfg(any(test, feature = "export"))]
use crate::protocol::speech::SpeechInstructionsDocument;
#[cfg(any(test, feature = "export"))]
use crate::protocol::speech::SpeechInstructionsReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::speech::SpeechInstructionsWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::speech::SpeechInstructionsWriteResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::storage::StorageOverview;
#[cfg(any(test, feature = "export"))]
use crate::protocol::storage::StorageOverviewParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::storage::StorageWorktree;
#[cfg(any(test, feature = "export"))]
use crate::protocol::storage::StorageWorktreeCleanupParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::storage::StorageWorktreeConfigureParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::storage::StorageWorktrees;
#[cfg(any(test, feature = "export"))]
use crate::protocol::storage::WorktreePreferencesDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::storage::{
    DirectoryRetentionReason, ManagedWorktreeDto, RetainedDirectory, StorageDiscardDirectoryParams,
    StorageRetainedDirectories, StorageRetainedDirectoriesParams,
};
#[cfg(any(test, feature = "export"))]
use crate::protocol::task_delivery::CodeSnapshot;
#[cfg(any(test, feature = "export"))]
use crate::protocol::task_delivery::SnapshotInfo;
#[cfg(any(test, feature = "export"))]
use crate::protocol::task_delivery::SourceTask;
#[cfg(any(test, feature = "export"))]
use crate::protocol::task_delivery::TaskPackage;
#[cfg(any(test, feature = "export"))]
use crate::protocol::task_delivery::TaskReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::task_delivery::TaskReceipt;
#[cfg(any(test, feature = "export"))]
use crate::protocol::task_delivery::TaskReport;
#[cfg(any(test, feature = "export"))]
use crate::protocol::teams::*;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalArguments;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalAttachParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalAttachResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalAutoReply;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalBackgroundShell;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalBackgroundShellOutput;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalBackgroundShellStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalBackgroundShellStopParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalBackgroundShellStopResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalBackgroundShellsParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalBackgroundShellsResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCloseParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCommandSessionAction;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCommandSessionParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCommandSessionResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCommandStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCommandStatusEvent;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCreateInSessionDirectoryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCreateParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCreateResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalCwd;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalEnvironmentReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalEnvironmentReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalExecution;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalLifecycle;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalOutputChunk;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProcessInfo;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProcessInfoParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProcessLaunch;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProcessReady;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProfile;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProfileListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProfileListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProfileResolveParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProfileResolveResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalProfileSelection;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalReconnectLease;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalResizeParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalSendSignalParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalSetAutoRepliesParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalShellIntegration;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalShellIntegrationEvent;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalShellType;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalSignal;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalWriteBinaryParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::terminal::TerminalWriteParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingDebugLaunch;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingDiscoverParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingItem;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingOperationKind;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingOperationParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingOperationStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingPrepareDebugParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingRunParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingSnapshot;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingSource;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingState;
#[cfg(any(test, feature = "export"))]
use crate::protocol::testing::TestingTargetKind;
use crate::protocol::testing::TestingUpdate;
#[cfg(any(test, feature = "export"))]
use crate::protocol::transcript::ThreadTranscriptChange;
#[cfg(any(test, feature = "export"))]
use crate::protocol::transcript::ThreadTranscriptEntry;
#[cfg(any(test, feature = "export"))]
use crate::protocol::transcript::ThreadTranscriptSnapshot;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn::InputItem;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn::TurnInteractionResolveResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn::TurnInterruptResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn::TurnStartResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn::TurnSteerResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::ChangeSetId;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::ThreadDirBinding;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::ThreadWorktreeRepositoryBindingDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeCaptureStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeCommitStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeFileDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeFileKindDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeFileStatisticsDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeMessageStateDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeSelectionDto;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeSetSummary;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangeTerminalStateDto;
use crate::protocol::turn_changes::TurnChangesChanged;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesCommitParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesDiscardThreadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesListParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesListResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesMutationParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesMutationResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesPrepareCommitParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesPrepareCommitResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesReadCommitFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesReadCommitParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesReadFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesReadFileResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesReadParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesReadResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesRepositorySummary;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesSummaryFileParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesSummaryResult;
#[cfg(any(test, feature = "export"))]
use crate::protocol::turn_changes::TurnChangesUpdateDraftParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceConnectionChoice;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceConnectionState;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceControlParams;
use crate::protocol::voice::VoiceDelegationRequest;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceInputControl;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceInputMode;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceInputParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceModelChoice;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceOptions;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceRejectDelegationParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceResourceParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceStartCancelParams;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceStartParams;
use crate::protocol::voice::VoiceStatus;
#[cfg(any(test, feature = "export"))]
use crate::protocol::voice::VoiceTaskLabels;
#[cfg(any(test, feature = "export"))]
use crate::protocol::workflows::*;
#[cfg(any(test, feature = "export"))]
use analytics::UsageEvent;
#[cfg(any(test, feature = "export"))]
use analytics::UsageSnapshot;
#[cfg(any(test, feature = "export"))]
use ash_environment::EnvironmentId;
#[cfg(any(test, feature = "export"))]
use ash_file_access::DirId;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryEvidence;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryFinding;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryMetric;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryMetricKind;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryObservation;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryOrigin;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryPhase;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryProduct;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryReport;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryRole;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemorySample;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryStart;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryStatus;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryTargetReport;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryTrend;
#[cfg(any(test, feature = "export"))]
use ash_memory_diagnostics_contract::MemoryUnavailable;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ActionApprovalCapability;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ActionApprovalCapabilityKind;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ActionApprovalCommand;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ActionApprovalDecision;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ActionApprovalRequest;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ActionApprovalResponse;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ActionApprovalRiskAssessment;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AdvisorConfig;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AdvisorSelection;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentCapabilityScope;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentContextContent;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentContextMode;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentContextSeed;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentContextSource;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentDefinitionSelectionReason;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentInteractionKind;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentJoin;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentJoinId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentJoinPolicy;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentJoinStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentMaterializedContext;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentMessage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentMessageContent;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentMessageId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentMessageProvenance;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentRequest;
use ash_protocol::AgentRequestEnvelope;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentResponse;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentRoleSnapshot;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentRoleSource;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentTreeExecutionStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentTreeNodeProjection;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentTreeProjection;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AgentTreeWaitingReason;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ApprovalMode;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AttachmentRef;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AudioAttachmentRef;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AudioMediaType;
#[cfg(any(test, feature = "export"))]
use ash_protocol::Automation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AutomationDateRange;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AutomationDefinition;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AutomationEvent;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AutomationRun;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AutomationRunStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AutomationSchedule;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AutomationSession;
#[cfg(any(test, feature = "export"))]
use ash_protocol::AutomationStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::CapabilitySupport;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContentDigest;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContentPart;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContextCheckpoint;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContextCheckpointId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContextCheckpointVerification;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContextCompactionPolicy;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContextSeedDigest;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContextSourceDigest;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ContextSourceRange;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DelegatedPolicyCeiling;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DelegatedTask;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DelegationArtifactRef;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DelegationId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DelegationResult;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DelegationResultDigest;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DelegationResultStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DirectoryCapability;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DynamicToolCall;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DynamicToolOutput;
#[cfg(any(test, feature = "export"))]
use ash_protocol::DynamicToolResponse;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ForkedAgentContext;
#[cfg(any(test, feature = "export"))]
use ash_protocol::FrozenAgentDefinitionRef;
#[cfg(any(test, feature = "export"))]
use ash_protocol::FrozenSkillActivation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::HistoryPrefixRef;
#[cfg(any(test, feature = "export"))]
use ash_protocol::HookEvent;
#[cfg(any(test, feature = "export"))]
use ash_protocol::HookRunRecord;
#[cfg(any(test, feature = "export"))]
use ash_protocol::HookRunStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ImageAttachmentRef;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ImageDetail;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ImageMediaType;
#[cfg(any(test, feature = "export"))]
use ash_protocol::InteractionCancelReason;
#[cfg(any(test, feature = "export"))]
use ash_protocol::InteractionDeadline;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ItemDelta;
#[cfg(any(test, feature = "export"))]
use ash_protocol::LocalAttachment;
#[cfg(any(test, feature = "export"))]
use ash_protocol::LocalAttachmentKind;
#[cfg(any(test, feature = "export"))]
use ash_protocol::McpAppResourceCsp;
#[cfg(any(test, feature = "export"))]
use ash_protocol::MessageBoundary;
#[cfg(any(test, feature = "export"))]
use ash_protocol::MessageCheckpoint;
#[cfg(any(test, feature = "export"))]
use ash_protocol::MessagePhase;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelAcceleration;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelAccelerationOption;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelAccess;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelBillingEvidence;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelBillingRecord;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelBillingScope;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelCapabilities;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelConnectionId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelContextAllocation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelContextBaseline;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelContextCategory;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelContextCategoryUsage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelContextInspection;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelContextSourceUsage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelContextUsage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelContextUsageSource;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelCostLineItem;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelInputEstimate;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelInputModality;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelInvocationId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelInvocationOutcome;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelInvocationRecord;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelInvocationTiming;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelMetadataQuality;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelMoneyAmount;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelOutputTransport;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelReasoningEffortOption;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelReasoningSummary;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelReferenceCostReason;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelReferenceCostRecord;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelReferenceCostSummary;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelRetirement;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelServiceTier;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelSessionUsage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelSettings;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelSpeed;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelTokenPricing;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelToolOutputLimit;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelUsage;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelUsageGroup;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelUsageLabel;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelUsagePurpose;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelUsageSessionStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelUsageSummary;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelUsageTotal;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ModelVerbosity;
#[cfg(any(test, feature = "export"))]
use ash_protocol::PendingInteraction;
#[cfg(any(test, feature = "export"))]
use ash_protocol::PermissionGrantDuration;
#[cfg(any(test, feature = "export"))]
use ash_protocol::PermissionRequest;
#[cfg(any(test, feature = "export"))]
use ash_protocol::PermissionResponse;
#[cfg(any(test, feature = "export"))]
use ash_protocol::Personality;
#[cfg(any(test, feature = "export"))]
use ash_protocol::PlanReview;
#[cfg(any(test, feature = "export"))]
use ash_protocol::PlanStep;
#[cfg(any(test, feature = "export"))]
use ash_protocol::PlanStepStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::PlanUpdate;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ProcessExecutionOutput;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ProcessExitStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ProjectId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::RatedModelCost;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ReasoningEffort;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ReasoningReplayContext;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ReasoningState;
#[cfg(any(test, feature = "export"))]
use ash_protocol::RepositoryCheckpoint;
#[cfg(any(test, feature = "export"))]
use ash_protocol::RequestUserInput;
#[cfg(any(test, feature = "export"))]
use ash_protocol::RequestUserInputResponse;
#[cfg(any(test, feature = "export"))]
use ash_protocol::RequestedDirectoryGrant;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ResponseCitation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ReviewTarget;
#[cfg(any(test, feature = "export"))]
use ash_protocol::RiskLevel;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SandboxDenialOutput;
#[cfg(any(test, feature = "export"))]
use ash_protocol::Session;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionAccess;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionExecutionTarget;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionManagerActivity;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionManagerInfo;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionManagerStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionRuntimeRequest;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionRuntimeResult;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionSource;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SessionThread;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SideChatPresentation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SkillActivationReason;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SkillId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SkillName;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SkillRef;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SkillSourceId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SkillVersionSelector;
#[cfg(any(test, feature = "export"))]
use ash_protocol::StableTurnError;
#[cfg(any(test, feature = "export"))]
use ash_protocol::StableTurnErrorCode;
#[cfg(any(test, feature = "export"))]
use ash_protocol::StopReason;
#[cfg(any(test, feature = "export"))]
use ash_protocol::StreamCursor;
#[cfg(any(test, feature = "export"))]
use ash_protocol::SymphonyProjectId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TeamId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TeamRunId;
#[cfg(any(test, feature = "export"))]
use ash_protocol::Thread;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadArchiveReason;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadEvent;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadGoal;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadGoalStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadHistoryState;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadItem;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadOrigin;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadSequenceRange;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadTitleSource;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ThreadUpdate;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TimeContext;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TimeContextMode;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TimeZoneOrigin;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolActivity;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolCallBinding;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolCallCaller;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolCategory;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolConfirmationPresentation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolExecutionAuthority;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolMode;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolModifiedFile;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolOutputArtifact;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolOutputArtifactData;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolOutputArtifactSource;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolOutputStream;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolProductProfile;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolProductStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolProfileSnapshot;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolReplaySafety;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolResultPresentation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolResultReview;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolResultReviewDecision;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolResultReviewRequest;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolResultReviewResponse;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolScope;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolSetDefinition;
#[cfg(any(test, feature = "export"))]
use ash_protocol::ToolSourceProvenance;
#[cfg(any(test, feature = "export"))]
use ash_protocol::Turn;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnExecutionBinding;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnInstructions;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnInteraction;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnKind;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnLoopAction;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnLoopDecision;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnLoopReason;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnSkillLoad;
#[cfg(any(test, feature = "export"))]
use ash_protocol::TurnStatus;
#[cfg(any(test, feature = "export"))]
use ash_protocol::UnixMillis;
#[cfg(any(test, feature = "export"))]
use ash_protocol::UserGoalChange;
#[cfg(any(test, feature = "export"))]
use ash_protocol::UserInput;
#[cfg(any(test, feature = "export"))]
use ash_protocol::UserInputAnswer;
#[cfg(any(test, feature = "export"))]
use ash_protocol::UserInputOption;
#[cfg(any(test, feature = "export"))]
use ash_protocol::UserInputPreview;
#[cfg(any(test, feature = "export"))]
use ash_protocol::UserInputQuestion;
#[cfg(any(test, feature = "export"))]
use ash_protocol::UserInputValidation;
#[cfg(any(test, feature = "export"))]
use ash_protocol::VoiceTranscript;
#[cfg(any(test, feature = "export"))]
use ash_protocol::VoiceTranscriptSpeaker;
#[cfg(any(test, feature = "export"))]
use ash_protocol::WorkspaceCheckpoint;
#[cfg(any(test, feature = "export"))]
use ash_protocol::{AgentMergeBehavior, AgentMergePolicy, AutomationCondition};
#[cfg(any(test, feature = "export"))]
use ash_protocol::{
    WorkflowActionsEvidence, WorkflowActionsPolicy, WorkflowCheckState, WorkflowDefinition,
    WorkflowDestination, WorkflowDispatch, WorkflowEvidence, WorkflowId, WorkflowIntervention,
    WorkflowMergePolicy, WorkflowPrEvidence, WorkflowPrState, WorkflowProposal, WorkflowRecord,
    WorkflowRepairPolicy, WorkflowReportCheck, WorkflowReportFile, WorkflowRoute, WorkflowStepRule,
    WorkflowTarget, WorkflowTeam, WorkflowVerification,
};
#[cfg(any(test, feature = "export"))]
use ash_utils_path_uri::PathUri;
#[cfg(any(test, feature = "export"))]
use build_info::BuildInfo;
#[cfg(any(test, feature = "export"))]
use call::CallConnection;
#[cfg(any(test, feature = "export"))]
use call::CallControl;
#[cfg(any(test, feature = "export"))]
use call::CallMember;
#[cfg(any(test, feature = "export"))]
use call::CallParticipant;
#[cfg(any(test, feature = "export"))]
use call::CallRole;
#[cfg(any(test, feature = "export"))]
use call::CallSnapshot;
#[cfg(any(test, feature = "export"))]
use call::MediaState;
#[cfg(any(test, feature = "export"))]
use diagnostics::Activity;
#[cfg(any(test, feature = "export"))]
use diagnostics::ActivitySummary;
#[cfg(any(test, feature = "export"))]
use diagnostics::DiagnosticSnapshot;
#[cfg(any(test, feature = "export"))]
use diagnostics::MetricDistribution;
#[cfg(any(test, feature = "export"))]
use diagnostics::MetricKind;
#[cfg(any(test, feature = "export"))]
use diagnostics::MetricSeries;
#[cfg(any(test, feature = "export"))]
use diagnostics::Observation;
#[cfg(any(test, feature = "export"))]
use diagnostics::Outcome;
#[cfg(any(test, feature = "export"))]
use extension_items::ExtensionItem;
#[cfg(any(test, feature = "export"))]
use extension_items::ExtensionItemContent;
#[cfg(any(test, feature = "export"))]
use extension_items::ExtensionItemStatus;
#[cfg(any(test, feature = "export"))]
use extension_items::SearchSource;
#[cfg(any(test, feature = "export"))]
use features::Feature;
#[cfg(any(test, feature = "export"))]
use features::FeatureSource;
#[cfg(any(test, feature = "export"))]
use features::FeatureStage;
#[cfg(any(test, feature = "export"))]
use features::FeatureState;
#[cfg(any(test, feature = "export"))]
use feedback_contract::PreparedFeedback;
#[cfg(any(test, feature = "export"))]
use queue::QueueDelivery;
#[cfg(any(test, feature = "export"))]
use queue::QueueInput;
#[cfg(any(test, feature = "export"))]
use queue::QueueMove;
#[cfg(any(test, feature = "export"))]
use queue::QueueStatus;
#[cfg(any(test, feature = "export"))]
use queue::QueuedMessage;
#[cfg(any(test, feature = "export"))]
use response_debug_context::AuthHeader;
#[cfg(any(test, feature = "export"))]
use response_debug_context::AuthRecovery;
#[cfg(any(test, feature = "export"))]
use response_debug_context::DiagnosticOutcome;
#[cfg(any(test, feature = "export"))]
use response_debug_context::RequestAttempt;
#[cfg(any(test, feature = "export"))]
use response_debug_context::RequestOutcome;
#[cfg(any(test, feature = "export"))]
use response_debug_context::ResponseDebugContext;
#[cfg(any(test, feature = "export"))]
use response_debug_context::ResponseDiagnostic;
#[cfg(any(test, feature = "export"))]
use response_debug_context::ResponseOperation;
#[cfg(any(test, feature = "export"))]
use schemars::JsonSchema;
#[cfg(any(test, feature = "export"))]
use ts_rs::Config;
#[cfg(any(test, feature = "export"))]
use ts_rs::TS;

/// Selects whether equal scheduling keys exclude or share execution.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SerializationAccess {
    /// Runs alone for its scheduling key.
    Exclusive,
    /// May run with adjacent readers for its scheduling key.
    SharedRead,
}

/// Runtime serialization scope resolved from one typed client-method definition.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ClientRequestSerializationScope {
    /// Coordinates App Server-wide state.
    Global { access: SerializationAccess },
    /// Selects a Git repository; the backend resolves aliases and worktrees to its common directory.
    Repository {
        repository_id: Option<String>,
        access: SerializationAccess,
    },
    HostedAccount {
        account_id: String,
        access: SerializationAccess,
    },
    HostedRepository {
        host: String,
        owner: String,
        name: String,
        access: SerializationAccess,
    },
    /// Coordinates one durable Session aggregate across connections.
    Session {
        session_id: String,
        access: SerializationAccess,
    },
    /// Coordinates one resource namespace owned by the accepting connection.
    ConnectionResource {
        namespace: &'static str,
        resource_id: String,
        access: SerializationAccess,
    },
}

/// Static serialization declaration stored beside a client method's protocol types.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SerializationScopeDefinition {
    None,
    GlobalExclusive,
    GlobalSharedRead,
    RepositoryExclusive,
    RepositorySharedRead,
    RepositoryChangeFile,
    HostedAccountExclusive,
    HostedAccountSharedRead,
    HostedRepositoryExclusive,
    HostedRepositorySharedRead,
    SessionExclusive,
    SessionSharedRead,
    ContextSharedRead,
    ResourceExclusive(&'static str),
    ConnectionExclusive(&'static str),
}

/// Declares whether a request carries a stable identity for domain cancellation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CancellationDefinition {
    None,
    OperationId(&'static str),
    /// Once dispatch starts, the domain reports confirmed effects or an uncertain submission.
    OperationIdPreserveOutcome(&'static str),
    /// Older clients can omit the identity. A successful response may return
    /// a resource that the client must release even if cancellation raced it.
    OptionalOperationIdPreserveOutcome(&'static str),
}

#[derive(Clone, Copy)]
pub struct ClientMethodDefinition {
    pub kind: ClientMethod,
    pub method: &'static str,
    pub serialization: SerializationScopeDefinition,
    pub cancellation: CancellationDefinition,
    #[cfg(any(test, feature = "export"))]
    params_type: fn(&Config) -> String,
    #[cfg(any(test, feature = "export"))]
    result_type: fn(&Config) -> String,
}

impl ClientMethodDefinition {
    #[cfg(any(test, feature = "export"))]
    pub fn params_type(&self) -> String {
        (self.params_type)(&Config::default())
    }

    #[cfg(any(test, feature = "export"))]
    pub fn result_type(&self) -> String {
        (self.result_type)(&Config::default())
    }

    /// Resolves the client-generated operation identity declared by this method.
    pub fn cancellation_operation_id(
        &self,
        params: &serde_json::Value,
    ) -> Result<Option<String>, CancellationScopeResolutionError> {
        let (parameter, optional) = match self.cancellation {
            CancellationDefinition::None => return Ok(None),
            CancellationDefinition::OperationId(parameter)
            | CancellationDefinition::OperationIdPreserveOutcome(parameter) => (parameter, false),
            CancellationDefinition::OptionalOperationIdPreserveOutcome(parameter) => {
                (parameter, true)
            }
        };
        let field = params.as_object().and_then(|params| params.get(parameter));
        if optional && field.is_none() {
            return Ok(None);
        }
        let operation_id = field
            .and_then(serde_json::Value::as_str)
            .filter(|operation_id| {
                let length = operation_id.chars().count();
                length > 0 && length <= 128
            })
            .ok_or(CancellationScopeResolutionError)?;
        Ok(Some(operation_id.to_owned()))
    }

    /// Resolves this method's scheduling key from its wire parameters.
    ///
    /// Implementations enqueue equal keys together. Exclusive requests run FIFO, while adjacent
    /// shared reads may run concurrently. Connection resources are additionally namespaced by the
    /// accepting connection in the App Server runtime.
    pub fn serialization_scope(
        &self,
        params: &serde_json::Value,
    ) -> Result<Option<ClientRequestSerializationScope>, SerializationScopeResolutionError> {
        let scope = match self.serialization {
            SerializationScopeDefinition::None => None,
            SerializationScopeDefinition::GlobalExclusive => {
                Some(ClientRequestSerializationScope::Global {
                    access: SerializationAccess::Exclusive,
                })
            }
            SerializationScopeDefinition::GlobalSharedRead => {
                Some(ClientRequestSerializationScope::Global {
                    access: SerializationAccess::SharedRead,
                })
            }
            SerializationScopeDefinition::ContextSharedRead => {
                let params: ContextReadParams = serde_json::from_value(params.clone())
                    .map_err(|_| SerializationScopeResolutionError)?;
                Some(match params.scope {
                    ContextReadScope::Environment => ClientRequestSerializationScope::Global {
                        access: SerializationAccess::SharedRead,
                    },
                    ContextReadScope::Thread { session_id, .. } => {
                        ClientRequestSerializationScope::Session {
                            session_id: session_id.to_string(),
                            access: SerializationAccess::SharedRead,
                        }
                    }
                })
            }
            SerializationScopeDefinition::RepositoryChangeFile => {
                let params: GitChangeFileParams = serde_json::from_value(params.clone())
                    .map_err(|_| SerializationScopeResolutionError)?;
                if params.repository_id.as_ref().is_some_and(String::is_empty) {
                    return Err(SerializationScopeResolutionError);
                }
                Some(ClientRequestSerializationScope::Repository {
                    repository_id: params.repository_id,
                    // The repository owner orders rename lookups against watcher publication.
                    // Other observations (including diff statistics) can run concurrently.
                    access: SerializationAccess::SharedRead,
                })
            }
            SerializationScopeDefinition::RepositoryExclusive
            | SerializationScopeDefinition::RepositorySharedRead => {
                let params = params
                    .as_object()
                    .ok_or(SerializationScopeResolutionError)?;
                let repository_id = match params.get("repositoryId") {
                    None | Some(serde_json::Value::Null) => None,
                    Some(serde_json::Value::String(id)) if !id.is_empty() => Some(id.clone()),
                    _ => return Err(SerializationScopeResolutionError),
                };
                Some(ClientRequestSerializationScope::Repository {
                    repository_id,
                    access: if self.serialization
                        == SerializationScopeDefinition::RepositoryExclusive
                    {
                        SerializationAccess::Exclusive
                    } else {
                        SerializationAccess::SharedRead
                    },
                })
            }

            SerializationScopeDefinition::HostedAccountExclusive
            | SerializationScopeDefinition::HostedAccountSharedRead => {
                Some(ClientRequestSerializationScope::HostedAccount {
                    account_id: serialization_parameter(params, "accountId")?,
                    access: if self.serialization
                        == SerializationScopeDefinition::HostedAccountExclusive
                    {
                        SerializationAccess::Exclusive
                    } else {
                        SerializationAccess::SharedRead
                    },
                })
            }
            SerializationScopeDefinition::HostedRepositoryExclusive
            | SerializationScopeDefinition::HostedRepositorySharedRead => {
                let repository: crate::protocol::issues::IssueRepository = serde_json::from_value(
                    params
                        .get("repository")
                        .cloned()
                        .ok_or(SerializationScopeResolutionError)?,
                )
                .map_err(|_| SerializationScopeResolutionError)?;
                if repository.host.is_empty()
                    || repository.owner.is_empty()
                    || repository.name.is_empty()
                {
                    return Err(SerializationScopeResolutionError);
                }
                Some(ClientRequestSerializationScope::HostedRepository {
                    host: repository.host.to_ascii_lowercase(),
                    owner: repository.owner.to_ascii_lowercase(),
                    name: repository.name.to_ascii_lowercase(),
                    access: if self.serialization
                        == SerializationScopeDefinition::HostedRepositoryExclusive
                    {
                        SerializationAccess::Exclusive
                    } else {
                        SerializationAccess::SharedRead
                    },
                })
            }
            SerializationScopeDefinition::SessionExclusive => {
                Some(ClientRequestSerializationScope::Session {
                    session_id: serialization_parameter(params, "sessionId")?,
                    access: SerializationAccess::Exclusive,
                })
            }
            SerializationScopeDefinition::SessionSharedRead => {
                Some(ClientRequestSerializationScope::Session {
                    session_id: serialization_parameter(params, "sessionId")?,
                    access: SerializationAccess::SharedRead,
                })
            }
            SerializationScopeDefinition::ResourceExclusive(parameter) => {
                Some(ClientRequestSerializationScope::ConnectionResource {
                    // Facts consume an acknowledged revision. Keep their own FIFO
                    // without holding the text/viewport resource during traversal.
                    namespace: if self.kind == ClientMethod::SyntaxQuery
                        && params.get("kind").and_then(serde_json::Value::as_str) == Some("facts")
                    {
                        "syntax/facts"
                    } else {
                        parameter
                    },
                    resource_id: serialization_parameter(params, parameter)?,
                    access: SerializationAccess::Exclusive,
                })
            }
            SerializationScopeDefinition::ConnectionExclusive(namespace) => {
                Some(ClientRequestSerializationScope::ConnectionResource {
                    namespace,
                    resource_id: String::new(),
                    access: SerializationAccess::Exclusive,
                })
            }
        };
        Ok(scope)
    }
}

/// Returned when request parameters omit the key declared by their method metadata.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SerializationScopeResolutionError;

impl std::fmt::Display for SerializationScopeResolutionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("request parameters do not contain the declared serialization key")
    }
}

impl std::error::Error for SerializationScopeResolutionError {}

/// Returned when cancellable request parameters omit or invalidate their operation identity.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CancellationScopeResolutionError;

impl std::fmt::Display for CancellationScopeResolutionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("request parameters do not contain a valid cancellation operation ID")
    }
}

impl std::error::Error for CancellationScopeResolutionError {}

fn serialization_parameter(
    params: &serde_json::Value,
    parameter: &'static str,
) -> Result<String, SerializationScopeResolutionError> {
    let value = params
        .as_object()
        .and_then(|params| params.get(parameter))
        .ok_or(SerializationScopeResolutionError)?;
    if let Some(value) = value.as_str() {
        return Ok(value.to_string());
    }
    serde_json::to_string(value).map_err(|_| SerializationScopeResolutionError)
}

#[derive(Clone, Copy)]
pub struct HostMethodDefinition {
    pub kind: HostMethod,
    pub method: &'static str,
    #[cfg(any(test, feature = "export"))]
    params_type: fn(&Config) -> String,
    #[cfg(any(test, feature = "export"))]
    result_type: fn(&Config) -> String,
}

impl HostMethodDefinition {
    #[cfg(any(test, feature = "export"))]
    pub fn params_type(&self) -> String {
        (self.params_type)(&Config::default())
    }

    #[cfg(any(test, feature = "export"))]
    pub fn result_type(&self) -> String {
        (self.result_type)(&Config::default())
    }
}

#[derive(Clone, Copy)]
pub struct ServerNotificationDefinition {
    pub kind: ServerNotificationMethod,
    pub method: &'static str,
    #[cfg(any(test, feature = "export"))]
    params_type: fn(&Config) -> String,
}

impl ServerNotificationDefinition {
    #[cfg(any(test, feature = "export"))]
    pub fn params_type(&self) -> String {
        (self.params_type)(&Config::default())
    }
}

#[cfg(any(test, feature = "export"))]
#[derive(Clone, Copy)]
pub(crate) struct TypeScriptBinding {
    declaration: fn(&Config) -> String,
    dependencies: fn(&Config) -> Vec<ts_rs::Dependency>,
    identifier: fn(&Config) -> String,
}

#[cfg(any(test, feature = "export"))]
impl TypeScriptBinding {
    pub(crate) fn declaration(&self) -> String {
        (self.declaration)(&Config::default())
    }

    pub(crate) fn dependencies(&self) -> Vec<String> {
        (self.dependencies)(&Config::default())
            .into_iter()
            .map(|dependency| dependency.ts_name)
            .collect()
    }

    pub(crate) fn identifier(&self) -> String {
        (self.identifier)(&Config::default())
    }
}

#[cfg(any(test, feature = "export"))]
type VariantSchema = (
    &'static str,
    fn(&mut schemars::SchemaGenerator) -> schemars::Schema,
);

// Keep object construction out of the hundreds of registered method instantiations.
// The payload schema functions retain their concrete types; this loop is compiled once.
#[cfg(any(test, feature = "export"))]
#[inline(never)]
fn method_schema(
    generator: &mut schemars::SchemaGenerator,
    content: &str,
    variants: &[VariantSchema],
) -> schemars::Schema {
    let variants = variants
        .iter()
        .map(|(method, payload)| {
            let payload = payload(generator);
            schemars::json_schema!({
                "type": "object",
                "properties": {
                    "method": { "type": "string", "const": method },
                    content: payload,
                },
                "required": ["method", content],
            })
        })
        .collect::<Vec<_>>();
    schemars::json_schema!({ "oneOf": variants })
}

macro_rules! method_schema_type {
    ($name:ident, $content:literal, { $($method:literal => $payload:ty,)+ }) => {
#[cfg(any(test, feature = "export"))]
        pub(crate) struct $name;

#[cfg(any(test, feature = "export"))]
        impl JsonSchema for $name {
            fn schema_name() -> std::borrow::Cow<'static, str> {
                std::borrow::Cow::Borrowed(stringify!($name))
            }

            fn schema_id() -> std::borrow::Cow<'static, str> {
                std::borrow::Cow::Borrowed(concat!(module_path!(), "::", stringify!($name)))
            }

            fn json_schema(generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
                method_schema(generator, $content, &[
                    $(($method, schemars::SchemaGenerator::subschema_for::<$payload>),)+
                ])
            }
        }
    };
}

macro_rules! client_methods {
    (
        $(
            $variant:ident => $method:literal {
                params: $params:ty,
                response: $response:ty,
                serialization: $serialization:ident $(($serialization_key:literal))?,
                $(cancellation: $cancellation_parameter:literal $(=> $cancellation_outcome:ident)?,)?
            }
        ),+ $(,)?
    ) => {
        #[derive(Clone, Copy, Debug, Eq, PartialEq)]
        pub enum ClientMethod {
            $($variant,)+
        }

        impl ClientMethod {
            pub fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $method,)+
                }
            }
        }

        pub fn client_method(method: &str) -> Option<ClientMethod> {
            match method {
                $($method => Some(ClientMethod::$variant),)+
                _ => None,
            }
        }

        pub const CLIENT_METHODS: &[ClientMethodDefinition] = &[
            $(
                ClientMethodDefinition {
                    kind: ClientMethod::$variant,
                    method: $method,
                    serialization: SerializationScopeDefinition::$serialization$(($serialization_key))?,
                    cancellation: cancellation_definition!($($cancellation_parameter $(, $cancellation_outcome)?)?),
                    #[cfg(any(test, feature = "export"))]
                    params_type: <$params as TS>::name,
                    #[cfg(any(test, feature = "export"))]
                    result_type: <$response as TS>::name,
                },
            )+
        ];

        method_schema_type!(ClientRequestSchema, "params", { $($method => $params,)+ });
        method_schema_type!(ClientResultSchema, "result", { $($method => Box<$response>,)+ });
    };
}

macro_rules! cancellation_definition {
    ($parameter:literal, OptionalPreserveOutcome) => {
        CancellationDefinition::OptionalOperationIdPreserveOutcome($parameter)
    };
    ($parameter:literal, PreserveOutcome) => {
        CancellationDefinition::OperationIdPreserveOutcome($parameter)
    };
    () => {
        CancellationDefinition::None
    };
    ($parameter:literal) => {
        CancellationDefinition::OperationId($parameter)
    };
}

client_methods! {
    TaskSnapshotInfo => "task/snapshotInfo" { params: EmptyParams, response: SnapshotInfo, serialization: GlobalSharedRead, },
    TaskReceive => "task/receive" { params: TaskPackage, response: TaskReceipt, serialization: GlobalExclusive, },
    TaskRead => "task/read" { params: TaskReadParams, response: TaskReport, serialization: GlobalSharedRead, },
    QueueEdit => "queue/edit" { params: QueueEditParams, response: QueuedMessage, serialization: None, },
    WebSearchTake => "extension/webSearch/take" { params: WebSearchTakeParams, response: WebSearchTakeResult, serialization: None, },
    ExtensionItems => "extension/items/list" { params: ExtensionItemsParams, response: ExtensionItemsResult, serialization: None, },
    QueueEnqueue => "queue/enqueue" {
        params: QueueEnqueueParams, response: QueuedMessage, serialization: None,
    },
    QueueList => "queue/list" {
        params: QueueListParams, response: QueueListResult, serialization: None,
    },
    QueueCancel => "queue/cancel" {
        params: QueueCancelParams, response: QueuedMessage, serialization: None,
    },
    NetworkHttpConfigure => "network/http/configure" {
        params: NetworkHttpConfigureParams, response: ConfigCommandResult, serialization: GlobalExclusive,
    },
    NetworkRead => "network/read" {
        params: EmptyParams, response: NetworkReadResult, serialization: GlobalSharedRead,
    },
    NetworkDiagnosticsRun => "network/diagnostics/run" {
        params: EmptyParams, response: NetworkDiagnosticsRunResult, serialization: None,
    },
    DiagnosticsRead => "diagnostics/read" {
        params: EmptyParams, response: DiagnosticSnapshot, serialization: None,
    },
    FeedbackPrepare => "feedback/prepare" {
        params: FeedbackPrepareParams, response: PreparedFeedback, serialization: ConnectionExclusive("feedback"),
    },
    FeedbackUpload => "feedback/upload" {
        params: FeedbackUploadParams, response: (), serialization: ConnectionExclusive("feedback"), cancellation: "operationId",
    },
    MemoryDiagnosticsStart => "memoryDiagnostics/start" {
        params: MemoryStart, response: MemoryReport, serialization: ConnectionExclusive("memory"),
    },
    MemoryDiagnosticsRead => "memoryDiagnostics/read" {
        params: MemoryDiagnosticsSessionParams, response: MemoryReport, serialization: ConnectionExclusive("memory"),
    },
    MemoryDiagnosticsStop => "memoryDiagnostics/stop" {
        params: MemoryDiagnosticsSessionParams, response: MemoryReport, serialization: ConnectionExclusive("memory"),
    },
    MemoryDiagnosticsSubmit => "memoryDiagnostics/submit" {
        params: MemoryEvidence, response: (), serialization: ConnectionExclusive("memory"),
    },
    MemoryDiagnosticsExport => "memoryDiagnostics/export" {
        params: MemoryDiagnosticsSessionParams, response: ResourceMetadataResult, serialization: ConnectionExclusive("memory"),
    },
    LearningFeedback => "learning/feedback" {
        params: ash_learning::LearningFeedbackParams, response: EmptyParams, serialization: GlobalExclusive,
    },
    LearningRead => "learning/read" {
        params: ash_learning::LearningReadParams, response: ash_learning::LearningView, serialization: None,
    },
    LearningWrite => "learning/write" {
        params: ash_learning::LearningWriteParams, response: ash_learning::LearningReceipt, serialization: GlobalExclusive,
    },
    MemoryCitationRead => "memory/citation/read" {
        params: MemoryCitationReadParams, response: memories::MemoryCitationResult, serialization: None,
    },
    MemoryPolicyRead => "memory/policy/read" {
        params: MemoryPolicyReadParams, response: memories::MemoryPolicy, serialization: None,
    },
    MemoryPolicyUpdate => "memory/policy/update" {
        params: MemoryPolicyUpdateParams, response: memories::MemoryPolicyMutationResult, serialization: GlobalExclusive,
    },
    MemoryScopes => "memory/scopes" {
        params: MemoryScopesParams, response: MemoryScopesResult, serialization: None,
    },
    MemoryUpdate => "memory/update" {
        params: MemoryUpdateParams, response: memories::MemoryMutationResult, serialization: GlobalExclusive,
    },
    MemoryAdd => "memory/add" {
        params: MemoryAddParams, response: memories::MemoryMutationResult, serialization: GlobalExclusive,
    },
    MemoryList => "memory/list" {
        params: MemoryListParams, response: memories::MemoryListPage, serialization: None,
    },
    MemoryRead => "memory/read" {
        params: MemoryReadParams, response: memories::Memory, serialization: None,
    },
    MemorySearch => "memory/search" {
        params: MemorySearchParams, response: memories::MemorySearchPage, serialization: None,
    },
    MemoryDelete => "memory/delete" {
        params: MemoryDeleteParams, response: memories::MemoryDeleteResult, serialization: GlobalExclusive,
    },

    SymphonyRead => "symphony/read" { params: EmptyParams, response: SymphonySnapshot, serialization: None, },
    SymphonySubmit => "symphony/submit" { params: SymphonySubmitParams, response: SymphonyConversation, serialization: None, },
    SymphonyPublish => "symphony/publish" { params: SymphonyPublishParams, response: SymphonyConversation, serialization: None, },
    SymphonyIssueRead => "symphony/issue/read" { params: SymphonyIssueReadParams, response: SymphonyIssueEditor, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    SymphonyIssueUpdate => "symphony/issue/update" { params: SymphonyIssueUpdateParams, response: (), serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    SymphonyControl => "symphony/control" { params: SymphonyControlParams, response: (), serialization: None, },
    SymphonyIssueSettingsUpdate => "symphony/issueSettings/update" { params: SymphonyIssueSettingsUpdateParams, response: (), serialization: GlobalExclusive, },
    SymphonyEnable => "symphony/enable" { params: SymphonyEnableParams, response: (), serialization: None, },
    SymphonyPull => "symphony/pull" { params: SymphonyPullParams, response: (), serialization: None, },
    SymphonyMessages => "symphony/messages" { params: SymphonyMessagesParams, response: SymphonyMessages, serialization: None, },
    SymphonyProjectList => "symphony/project/list" { params: SymphonyProjectListParams, response: SymphonyProjectListResult, serialization: GlobalSharedRead, },
    SymphonyProjectRead => "symphony/project/read" { params: SymphonyProjectReadParams, response: SymphonyProjectDto, serialization: GlobalSharedRead, },
    SymphonyProjectCreate => "symphony/project/create" { params: SymphonyProjectCreateParams, response: SymphonyProjectMutationResult, serialization: GlobalExclusive, },
    SymphonyProjectUpdate => "symphony/project/update" { params: SymphonyProjectUpdateParams, response: SymphonyProjectMutationResult, serialization: GlobalExclusive, },
    SymphonyProjectDelete => "symphony/project/delete" { params: SymphonyProjectDeleteParams, response: SymphonyProjectMutationResult, serialization: GlobalExclusive, },
    SymphonyProjectTeamEnsure => "symphony/project/team/ensure" { params: SymphonyProjectTeamEnsureParams, response: SymphonyProjectMutationResult, serialization: GlobalExclusive, },
    SymphonyProjectBotRemove => "symphony/project/bots/remove" { params: SymphonyProjectBotRemoveParams, response: (), serialization: GlobalExclusive, },
    MessageHistoryAppend => "messageHistory/append" {
        params: MessageHistoryAppendParams, response: MessageHistoryEntry, serialization: GlobalExclusive,
    },
    MessageHistoryRead => "messageHistory/read" {
        params: MessageHistoryReadParams, response: MessageHistoryPage, serialization: GlobalSharedRead,
    },
    MessageHistoryClear => "messageHistory/clear" {
        params: EmptyParams, response: (), serialization: GlobalExclusive,
    },
    AutomationList => "automation/list" {
        params: AutomationListParams, response: AutomationListResult, serialization: None,
    },
    AutomationPreview => "automation/preview" {
        params: AutomationPreviewParams, response: AutomationPreviewResult, serialization: None,
    },
    AutomationWrite => "automation/write" {
        params: AutomationWriteParams, response: Automation, serialization: None,
    },
    AutomationDelete => "automation/delete" {
        params: AutomationDeleteParams, response: (), serialization: None,
    },
    AutomationRun => "automation/run" {
        params: AutomationRunParams, response: AutomationRun, serialization: None,
    },
    AutomationRunRead => "automation/run/read" {
        params: AutomationRunReadParams, response: AutomationRun, serialization: None,
    },
    AutomationRuns => "automation/runs" {
        params: AutomationRunsParams, response: AutomationRunsResult, serialization: None,
    },
    AutomationStop => "automation/stop" {
        params: AutomationStopParams, response: AutomationRun, serialization: None,
    },
    TransportHello => "transport/hello" {
        params: (), response: TransportHelloResult, serialization: None,
    },
    Initialize => "initialize" {
        params: InitializeParams,
        response: InitializeResult,
        // Capability negotiation belongs to one connection; domain mutations must not gate it.
        serialization: ConnectionExclusive("initialize"),
    },
    BrowserTcpOpen => "browser/tcp/open" { params: BrowserTcpOpenParams, response: (), serialization: None, },
    BrowserTcpRead => "browser/tcp/read" { params: BrowserTcpParams, response: BrowserTcpReadResult, serialization: None, },
    BrowserTcpWrite => "browser/tcp/write" { params: BrowserTcpWriteParams, response: BrowserTcpWriteResult, serialization: None, },
    BrowserTcpClose => "browser/tcp/close" { params: BrowserTcpParams, response: (), serialization: None, },
    BrowserFaviconRead => "browser/favicon/read" {
        params: BrowserFaviconReadParams, response: BrowserFaviconReadResult, serialization: ResourceExclusive("url"),
        cancellation: "operationId",
    },
    BrowserFaviconCancel => "browser/favicon/cancel" {
        params: BrowserFaviconCancelParams, response: (), serialization: None,
    },
    BrowserConfigure => "browser/configure" {
        params: BrowserConfigureParams,
        response: (),
        serialization: ConnectionExclusive("browserSharing"),
    },
    BrowserSharingSet => "browser/sharing/set" {
        params: BrowserSharingSetParams,
        response: (),
        serialization: ConnectionExclusive("browserSharing"),
    },
    BrowserNetworkAuthorize => "browser/network/authorize" {
        params: BrowserNetworkAuthorizeParams,
        response: BrowserNetworkAuthorizeResult,
        // Chromium must be able to ask while its originating tool awaits the host response.
        serialization: None,
    },
    EnvDirRead => "env/dir/read" {
        params: EnvDirReadParams,
        response: EnvDirDto,
        serialization: GlobalSharedRead,
    },
    EnvDirsSet => "env/dirs/set" {
        params: EnvDirsSetParams,
        response: EnvDirsSetResult,
        serialization: GlobalExclusive,
    },
    SessionDirList => "session/dirs/list" {
        params: SessionDirListParams,
        response: SessionDirListResult,
        serialization: SessionSharedRead,
    },
    SessionDirAdd => "session/dirs/add" {
        params: SessionDirAddParams,
        response: SessionDirAddResult,
        serialization: SessionExclusive,
    },
    SessionDirMove => "session/dirs/move" {
        params: SessionDirMoveParams,
        response: SessionDirMoveResult,
        serialization: SessionExclusive,
    },
    SessionDirRemove => "session/dirs/remove" {
        params: SessionDirRemoveParams,
        response: SessionDirMutationResult,
        serialization: SessionExclusive,
    },
    SessionDirectoryGrantSet => "session/directoryGrants/set" {
        params: SessionDirectoryGrantSetParams,
        response: SessionDirMutationResult,
        serialization: SessionExclusive,
    },
    DirectoryGrantsRead => "config/directoryGrants/read" {
        params: DirectoryGrantsReadParams,
        response: DirectoryGrantsReadResult,
        serialization: GlobalSharedRead,
    },
    DirectoryGrantsList => "config/directoryGrants/list" {
        params: EmptyParams,
        response: DirectoryGrantsListResult,
        serialization: GlobalSharedRead,
    },
    DirectoryGrantsSet => "config/directoryGrants/set" {
        params: DirectoryGrantsSetParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    DirectoryGrantsForget => "config/directoryGrants/forget" {
        params: DirectoryGrantsForgetParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    VoiceOptions => "voice/options" { params: EmptyParams, response: VoiceOptions, serialization: GlobalSharedRead, },
    SpeechInstructionsRead => "speech/instructions/read" { params: SpeechInstructionsReadParams, response: SpeechInstructionsDocument, serialization: GlobalSharedRead, },
    SpeechInstructionsWrite => "speech/instructions/write" { params: SpeechInstructionsWriteParams, response: SpeechInstructionsWriteResult, serialization: GlobalExclusive, },
    StorageOverview => "storage/overview" { params: StorageOverviewParams, response: StorageOverview, serialization: None, },
    StorageWorktrees => "storage/worktree/list" { params: EmptyParams, response: StorageWorktrees, serialization: GlobalSharedRead, },
    StorageRetainedDirectories => "storage/worktree/retained" { params: StorageRetainedDirectoriesParams, response: StorageRetainedDirectories, serialization: GlobalSharedRead, },
    StorageDiscardDirectory => "storage/worktree/discardRetained" { params: StorageDiscardDirectoryParams, response: (), serialization: GlobalExclusive, },
    StorageWorktreeConfigure => "storage/worktree/configure" { params: StorageWorktreeConfigureParams, response: (), serialization: GlobalExclusive, },
    StorageWorktreeCleanup => "storage/worktree/cleanup" { params: StorageWorktreeCleanupParams, response: (), serialization: SessionExclusive, },
    VoiceStart => "voice/start" { params: VoiceStartParams, response: VoiceStatus, serialization: ConnectionExclusive("voice"), cancellation: "operationId" => PreserveOutcome, },
    VoiceStartCancel => "voice/start/cancel" { params: VoiceStartCancelParams, response: (), serialization: None, },
    VoiceRead => "voice/read" { params: VoiceResourceParams, response: VoiceStatus, serialization: ConnectionExclusive("voice"), },
    VoiceInput => "voice/input" { params: VoiceInputParams, response: VoiceStatus, serialization: None, },
    VoiceStop => "voice/stop" { params: VoiceControlParams, response: VoiceStatus, serialization: None, },
    VoiceInterrupt => "voice/interrupt" { params: VoiceControlParams, response: VoiceStatus, serialization: None, },
    VoiceRejectDelegation => "voice/delegation/reject" { params: VoiceRejectDelegationParams, response: (), serialization: None, },
    CallStart => "call/start" {
        params: CallStartParams,
        response: CallStatus,
        serialization: ConnectionExclusive("call"),
    },
    CallRead => "call/read" {
        params: CallResourceParams,
        response: CallStatus,
        serialization: ConnectionExclusive("call"),
    },
    CallScreenSources => "call/screenSources" {
        params: CallResourceParams,
        response: CallScreenSources,
        serialization: ConnectionExclusive("call"),
    },
    CallScreenFrames => "call/screenFrames" {
        params: CallResourceParams,
        response: CallScreenFrames,
        serialization: ConnectionExclusive("call"),
    },
    CallControl => "call/control" {
        params: CallControlParams,
        response: CallStatus,
        serialization: ConnectionExclusive("call"),
    },
    CallLeave => "call/leave" {
        params: CallResourceParams,
        response: CallStatus,
        serialization: ConnectionExclusive("call"),
    },
    CallEnd => "call/end" {
        params: CallEndParams,
        response: CallStatus,
        serialization: ConnectionExclusive("call"),
    },
    CallDocument => "call/document" {
        params: CallDocumentParams,
        response: CallStatus,
        serialization: ConnectionExclusive("call"),
    },
    CallInvite => "call/invite" {
        params: CallInviteParams,
        response: CallInvitation,
        serialization: ConnectionExclusive("call"),
    },
    CallRemove => "call/remove" {
        params: CallMemberParams,
        response: CallStatus,
        serialization: ConnectionExclusive("call"),
    },
    CallRole => "call/role" {
        params: CallRoleParams,
        response: CallStatus,
        serialization: ConnectionExclusive("call"),
    },
    ChannelConnect => "channels/connect" { params: ChannelConnectParams, response: ChannelConnection, serialization: None, },
    ChannelRead => "channels/read" { params: EmptyParams, response: Option<ChannelConnection>, serialization: None, },
    ChannelEdit => "channels/edit" { params: ChannelEditParams, response: ChannelConnection, serialization: None, },
    ChannelInvite => "channels/invite" { params: ChannelInviteParams, response: ChannelInvitation, serialization: None, },
    ChannelSignInKey => "channels/signInKey" { params: EmptyParams, response: ChannelInvitation, serialization: None, },
    MeetingControl => "meeting/control" { params: MeetingParams, response: MeetingPage, serialization: ConnectionExclusive("meeting"), },
    MeetingAssign => "meeting/assign" {
        params: MeetingAssignmentParams,
        response: MeetingAssignments,
        serialization: ConnectionExclusive("meeting"),
    },
    MeetingAsk => "meeting/ask" {
        params: MeetingQuestionParams,
        response: MeetingAnswer,
        serialization: None,
        cancellation: "operationId",
    },
    MeetingAskCancel => "meeting/ask/cancel" {
        params: FileGlobCancelParams,
        response: (),
        serialization: None,
    },
    MeetingSummarize => "meeting/summarize" {
        params: MeetingSummaryParams,
        response: MeetingMinutes,
        serialization: None,
        cancellation: "operationId",
    },
    MeetingSummarizeCancel => "meeting/summarize/cancel" {
        params: FileGlobCancelParams,
        response: (),
        serialization: None,
    },
    MeetingLocalAsk => "meeting/local/ask" {
        params: LocalMeetingQuestionParams,
        response: MeetingAnswer,
        serialization: None,
        cancellation: "operationId",
    },
    MeetingLocalAskCancel => "meeting/local/ask/cancel" {
        params: FileGlobCancelParams,
        response: (),
        serialization: None,
    },
    MeetingLocalSummarize => "meeting/local/summarize" {
        params: LocalMeetingSummaryParams,
        response: MeetingMinutes,
        serialization: None,
        cancellation: "operationId",
    },
    MeetingLocalSummarizeCancel => "meeting/local/summarize/cancel" {
        params: FileGlobCancelParams,
        response: (),
        serialization: None,
    },
    MeetingHistory => "meeting/history" { params: MeetingHistoryParams, response: MeetingPage, serialization: None, },
    ChannelMessages => "channels/messages" { params: ChannelMessagesParams, response: ChannelMessagePage, serialization: None, },
    ChannelNotes => "channels/notes" { params: ChannelResourceParams, response: ChannelResourceAccess, serialization: None, },
    ChannelCall => "channels/call" { params: ChannelResourceParams, response: ChannelResourceAccess, serialization: None, },
    ChannelDisconnect => "channels/disconnect" { params: EmptyParams, response: (), serialization: None, },
    RoomStatus => "document/collaboration/status" { params: RoomStatusParams, response: RoomStatus, serialization: GlobalExclusive, },
    RoomOpen => "document/collaboration/open" {
        params: RoomOpenParams,
        response: RoomOpenResult,
        serialization: GlobalExclusive,
    },
    RoomSubmit => "document/collaboration/submit" {
        params: RoomSubmitParams,
        response: RoomSubmitResult,
        serialization: GlobalExclusive,
    },
    RoomPresencePublish => "document/collaboration/presence/publish" {
        params: RoomPresenceParams,
        response: RoomPresenceSnapshot,
        serialization: GlobalExclusive,
    },
    RoomPresenceRead => "document/collaboration/presence/read" {
        params: RoomPresenceReadParams,
        response: RoomPresenceSnapshot,
        serialization: GlobalSharedRead,
    },
    SessionEnvironmentProfileRead => "session/environmentProfile/read" {
        params: SessionEnvironmentProfileReadParams,
        response: SessionEnvironmentProfileReadResult,
        serialization: GlobalSharedRead,
    },
    SessionEnvironmentProfileSave => "session/environmentProfile/save" {
        params: SessionEnvironmentProfileSaveParams,
        response: (),
        serialization: GlobalExclusive,
    },
    SessionCreate => "session/create" {
        params: SessionCreateParams,
        response: SessionResult,
        serialization: GlobalExclusive,
    },
    SessionRuntimeInvoke => "session/runtime/invoke" {
        params: SessionRuntimeParams,
        response: SessionRuntimeResult,
        serialization: None,
        cancellation: "operationId",
    },
    SessionRuntimeCancel => "session/runtime/cancel" {
        params: SessionRuntimeCancelParams,
        response: (),
        serialization: None,
    },
    AgentRead => "agent/read" {
        params: AgentReadParams,
        response: AgentReadResult,
        serialization: GlobalSharedRead,
    },
    AgentRoleList => "agent/roles/list" {
        params: EmptyParams,
        response: AgentRoleListResult,
        serialization: GlobalSharedRead,
    },
    AgentRoleCatalog => "agent/roles/catalog" {
        params: EmptyParams,
        response: AgentRoleCatalogResult,
        serialization: GlobalSharedRead,
    },
    AgentRoleUserCreate => "agent/roles/createUser" {
        params: AgentRoleUserCreateParams,
        response: (),
        serialization: GlobalExclusive,
    },
    AgentRoleUserUpdate => "agent/roles/updateUser" {
        params: AgentRoleUserUpdateParams,
        response: (),
        serialization: GlobalExclusive,
    },
    AgentRoleUserDelete => "agent/roles/deleteUser" {
        params: AgentRoleUserDeleteParams,
        response: (),
        serialization: GlobalExclusive,
    },
    AgentCapabilitiesRead => "agent/capabilities/read" {
        params: EmptyParams,
        response: AgentCapabilitiesReadResult,
        serialization: GlobalSharedRead,
    },
    AgentToolsRead => "agent/tools/read" {
        params: AgentToolsReadParams,
        response: AgentToolsReadResult,
        serialization: GlobalSharedRead,
    },
    SessionRead => "session/read" {
        params: SessionReadParams,
        response: SessionResult,
        serialization: SessionSharedRead,
    },
    WireLogStart => "diagnostics/wireLog/start" {
        params: WireLogParams, response: (), serialization: None,
    },
    WireLogStop => "diagnostics/wireLog/stop" {
        params: WireLogParams, response: (), serialization: None,
    },
    WireLogRead => "diagnostics/wireLog/read" {
        params: WireLogReadParams, response: WireLogPage, serialization: None,
    },
    SessionTraceRead => "session/trace/read" {
        params: SessionTraceReadParams,
        response: SessionTraceReadResult,
        serialization: SessionSharedRead,
    },
    SessionDebugLogsCollect => "session/debugLogs/collect" {
        params: AgentHostDebugLogsParams,
        response: AgentHostDebugLogsResult,
        serialization: SessionSharedRead,
    },
    SessionTraceDiagnosticsRead => "session/trace/diagnostics/read" {
        params: SessionTraceDiagnosticsReadParams,
        response: SessionTraceDiagnosticsReadResult,
        serialization: SessionSharedRead,
    },
    SessionTracePayloadRead => "session/trace/payload/read" {
        params: SessionTracePayloadReadParams,
        response: SessionTracePayloadReadResult,
        serialization: SessionSharedRead,
    },
    SessionTraceGraphRead => "session/trace/graph/read" {
        params: SessionReadParams,
        response: SessionTraceGraphReadResult,
        serialization: SessionSharedRead,
    },
    SessionCatalogRead => "session/catalog/read" {
        params: SessionReadParams,
        response: SessionCatalogReadResult,
        serialization: SessionSharedRead,
    },
    MessageCheckpoints => "session/thread/checkpoints" {
        params: MessageCheckpointsParams,
        response: MessageCheckpointsResult,
        serialization: SessionSharedRead,
    },
    VoiceHistoryRead => "session/thread/voice/history" {
        params: VoiceHistoryQuery,
        response: VoiceHistoryPage,
        serialization: SessionSharedRead,
    },
    ThreadHistoryState => "session/thread/history" {
        params: MessageCheckpointsParams,
        response: ThreadHistoryState,
        serialization: SessionSharedRead,
    },
    SessionUsage => "session/usage" {
        params: SessionUsageParams,
        response: SessionUsageResult,
        serialization: GlobalSharedRead,
    },
    SessionUsageBySession => "session/usage/bySession" {
        params: SessionUsageParams,
        response: SessionUsageBySessionResult,
        serialization: GlobalSharedRead,
    },
    SessionUsageClear => "session/usage/clear" {
        params: EmptyParams,
        response: SessionUsageClearResult,
        serialization: GlobalExclusive,
    },
    SessionList => "session/list" {
        params: SessionListParams,
        response: SessionListResult,
        serialization: GlobalSharedRead,
    },
    SessionCatalogSubscribe => "session/catalog/subscribe" {
        params: SessionListParams,
        response: SessionListResult,
        serialization: GlobalSharedRead,
    },
    SessionCatalogUnsubscribe => "session/catalog/unsubscribe" {
        params: EmptyParams,
        response: (),
        serialization: None,
    },
    SessionSubscribe => "session/subscribe" {
        params: SessionSubscribeParams,
        response: SessionSubscribeResult,
        serialization: SessionSharedRead,
    },
    IdeRequest => "ide/request" { params: crate::protocol::ide::IdeRequest, response: crate::protocol::ide::IdeResult, serialization: ConnectionExclusive("ide"), },
    SessionActivityTitle => "session/activityTitle" {
        params: ActivityTitleParams,
        response: Option<ActivityTitleResult>,
        serialization: None,
    },
    SessionRequest => "session/request" {
        params: SessionRequestParams,
        response: SessionRequestResult,
        serialization: SessionExclusive,
    },
    SessionUnsubscribe => "session/unsubscribe" {
        params: SessionUnsubscribeParams,
        response: (),
        serialization: None,
    },
    ContextRead => "context/read" {
        params: ContextReadParams,
        response: ContextReadResult,
        serialization: ContextSharedRead,
    },
    SessionThreadRead => "session/thread/read" {
        params: SessionThreadReadParams,
        response: SessionThreadReadResult,
        serialization: SessionSharedRead,
    },
    ToolResultTextRead => "session/thread/toolResult/text/read" {
        params: ToolResultTextReadParams,
        response: ToolResultTextReadResult,
        serialization: SessionSharedRead,
    },
    ThreadGoalGet => "thread/goal/get" {
        params: ThreadGoalGetParams,
        response: ThreadGoalGetResponse,
        serialization: GlobalSharedRead,
    },
    ThreadGoalSet => "thread/goal/set" {
        params: ThreadGoalSetParams,
        response: ThreadGoalSetResponse,
        serialization: GlobalExclusive,
    },
    ThreadGoalClear => "thread/goal/clear" {
        params: ThreadGoalClearParams,
        response: ThreadGoalClearResponse,
        serialization: GlobalExclusive,
    },
    TurnChangesList => "turnChanges/list" {
        params: TurnChangesListParams,
        response: TurnChangesListResult,
        serialization: SessionSharedRead,
    },
    TurnChangesSummary => "turnChanges/summary" {
        params: TurnChangesListParams,
        response: TurnChangesSummaryResult,
        serialization: SessionSharedRead,
    },
    TurnChangesSummaryFile => "turnChanges/summaryFile" {
        params: TurnChangesSummaryFileParams,
        response: TurnChangesReadFileResult,
        serialization: SessionSharedRead,
    },
    TurnChangesRead => "turnChanges/read" {
        params: TurnChangesReadParams,
        response: TurnChangesReadResult,
        serialization: SessionSharedRead,
    },
    TurnChangesReadFile => "turnChanges/readFile" {
        params: TurnChangesReadFileParams,
        response: TurnChangesReadFileResult,
        serialization: SessionSharedRead,
    },
    TurnChangesGenerateMessage => "turnChanges/generateMessage" {
        params: TurnChangesMutationParams,
        response: TurnChangesMutationResult,
        serialization: SessionExclusive,
    },
    TurnChangesUpdateDraft => "turnChanges/updateDraft" {
        params: TurnChangesUpdateDraftParams,
        response: TurnChangesMutationResult,
        serialization: SessionExclusive,
    },
    TurnChangesPrepareCommit => "turnChanges/prepareCommit" {
        params: TurnChangesPrepareCommitParams,
        response: TurnChangesPrepareCommitResult,
        serialization: SessionExclusive,
    },
    TurnChangesReadCommit => "turnChanges/readCommit" {
        params: TurnChangesReadCommitParams,
        response: TurnChangesPrepareCommitResult,
        serialization: SessionSharedRead,
    },
    TurnChangesReadCommitFile => "turnChanges/readCommitFile" {
        params: TurnChangesReadCommitFileParams,
        response: TurnChangesReadFileResult,
        serialization: SessionSharedRead,
    },
    TurnChangesCommit => "turnChanges/commit" {
        params: TurnChangesCommitParams,
        response: TurnChangesMutationResult,
        serialization: SessionExclusive,
    },
    TurnChangesDiscardThread => "turnChanges/discardThread" {
        params: TurnChangesDiscardThreadParams,
        response: TurnChangesMutationResult,
        serialization: SessionExclusive,
    },
    ProjectList => "project/list" {
        params: ProjectListParams,
        response: ProjectListResult,
        serialization: GlobalSharedRead,
    },
    ProjectRead => "project/read" {
        params: ProjectReadParams,
        response: ProjectReadResult,
        serialization: GlobalSharedRead,
    },
    ProjectCreate => "project/create" {
        params: ProjectCreateParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectDetailsUpdate => "project/details/update" {
        params: ProjectDetailsUpdateParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectTeamEnsure => "project/team/ensure" {
        params: ProjectTeamEnsureParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectBotRemove => "project/bots/remove" {
        params: ProjectBotRemoveParams,
        response: (),
        serialization: GlobalExclusive,
    },
    ProjectAppearanceUpdate => "project/appearance/update" {
        params: ProjectAppearanceUpdateParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectRootAdd => "project/root/add" {
        params: ProjectRootAddParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectRootUpdate => "project/root/update" {
        params: ProjectRootUpdateParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectRootRemove => "project/root/remove" {
        params: ProjectRootRemoveParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectSessionLink => "project/session/link" {
        params: ProjectSessionMutationParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectSessionUnlink => "project/session/unlink" {
        params: ProjectSessionMutationParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectConversationMembership => "project/conversation/membership" {
        params: ProjectConversationMembershipParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectArchive => "project/archive" {
        params: ProjectLifecycleParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectRestore => "project/restore" {
        params: ProjectLifecycleParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    ProjectDelete => "project/delete" {
        params: ProjectLifecycleParams,
        response: ProjectMutationResult,
        serialization: GlobalExclusive,
    },
    WorkflowStep => "workflow/step" {
        params: WorkflowStepParams,
        response: EmptyParams,
        serialization: GlobalExclusive,
    },
    WorkflowActivity => "workflow/activity" {
        params: WorkflowActivityParams,
        response: WorkflowActivityResult,
        serialization: GlobalSharedRead,
    },
    WorkflowDismiss => "workflow/dismiss" {
        params: WorkflowDismissParams,
        response: EmptyParams,
        serialization: GlobalExclusive,
    },
    WorkflowDispatch => "workflow/dispatch" {
        params: WorkflowDispatch,
        response: WorkflowTarget,
        serialization: GlobalExclusive,
    },
    WorkflowList => "workflow/list" {
        params: EmptyParams,
        response: WorkflowListResult,
        serialization: GlobalSharedRead,
    },
    WorkflowWrite => "workflow/write" {
        params: WorkflowWriteParams,
        response: WorkflowRecord,
        serialization: GlobalExclusive,
    },
    TeamList => "team/list" {
        params: TeamListParams,
        response: TeamListResult,
        serialization: GlobalSharedRead,
    },
    TeamRead => "team/read" {
        params: TeamReadParams,
        response: TeamReadResult,
        serialization: GlobalSharedRead,
    },
    TeamCommand => "team/command" {
        params: TeamCommandParams,
        response: TeamCommandResult,
        serialization: GlobalExclusive,
    },
    TeamRunStart => "team/run/start" {
        params: TeamRunStartParams,
        response: TeamRunStartResult,
        serialization: GlobalExclusive,
    },
    TeamRunAttach => "team/run/attach" {
        params: TeamRunAttachParams,
        response: TeamRunStartResult,
        serialization: GlobalExclusive,
    },
    TeamRunRead => "team/run/read" {
        params: TeamRunReadParams,
        response: TeamRunReadResult,
        serialization: GlobalSharedRead,
    },
    TeamRunList => "team/run/list" {
        params: TeamRunListParams,
        response: TeamRunListResult,
        serialization: GlobalSharedRead,
    },
    TeamMessagePost => "team/message/post" {
        params: TeamMessagePostParams,
        response: TeamMessagePostResult,
        serialization: GlobalExclusive,
    },
    TeamMessageList => "team/message/list" {
        params: TeamMessageListParams,
        response: TeamMessageListResult,
        serialization: GlobalSharedRead,
    },
    SessionThreadSubscribe => "session/thread/subscribe" {
        params: SessionThreadSubscribeParams,
        response: SessionThreadSubscribeResult,
        serialization: SessionSharedRead,
    },
    SessionThreadUnsubscribe => "session/thread/unsubscribe" {
        params: SessionThreadUnsubscribeParams,
        response: (),
        serialization: None,
    },
    ApprovalEnvironmentRead => "approval/environment/read" {
        params: ApprovalEnvironmentReadParams, response: ApprovalEnvironmentReadResult, serialization: None,
    },
    ApprovalEnvironmentScan => "approval/environment/scan" {
        params: ApprovalEnvironmentScanParams, response: ApprovalEnvironmentScanResult, serialization: None, cancellation: "operationId",
    },
    ApprovalEnvironmentSave => "approval/environment/save" {
        params: ApprovalEnvironmentSaveParams, response: ApprovalEnvironmentReadResult, serialization: None,
    },
    ApprovalEnvironmentCancel => "approval/environment/cancel" {
        params: ApprovalEnvironmentCancelParams, response: (), serialization: None,
    },
    ConfigRead => "config/read" {
        params: EmptyParams,
        response: ConfigReadResult,
        serialization: GlobalSharedRead,
    },
    McpChatProvider => "mcp/chatProvider" {
        params: McpChatProviderParams,
        response: McpChatProviderResult,
        serialization: GlobalSharedRead,
    },
    McpServerStatus => "mcp/server/status" {
        params: EmptyParams,
        response: McpServerStatusResult,
        serialization: GlobalSharedRead,
    },
    SessionMcpServersRead => "mcp/session/servers/read" {
        params: SessionMcpServersParams,
        response: SessionMcpServersResult,
        serialization: GlobalSharedRead,
    },
    SessionMcpServerEnablementSet => "mcp/session/server/enablement/set" {
        params: SessionMcpServerEnablementParams,
        response: SessionMcpServersResult,
        serialization: GlobalExclusive,
    },
    McpServerConnect => "mcp/server/connect" {
        params: McpServerRuntimeIntentParams,
        response: McpServerRuntimeIntentResult,
        serialization: GlobalExclusive,
    },
    McpServerDisconnect => "mcp/server/disconnect" {
        params: McpServerRuntimeIntentParams,
        response: McpServerRuntimeIntentResult,
        serialization: GlobalExclusive,
    },
    McpOAuthStart => "mcp/oauth/start" {
        params: McpOAuthStartParams,
        response: McpOAuthStartResult,
        serialization: GlobalExclusive,
    },
    McpOAuthComplete => "mcp/oauth/complete" {
        params: McpOAuthCompleteParams,
        response: McpOAuthMutationResult,
        serialization: GlobalExclusive,
    },
    McpOAuthCancel => "mcp/oauth/cancel" {
        params: McpOAuthCancelParams,
        response: (),
        serialization: None,
    },
    McpOAuthLogout => "mcp/oauth/logout" {
        params: McpOAuthMutationParams,
        response: McpOAuthMutationResult,
        serialization: GlobalExclusive,
    },
    McpOAuthRefresh => "mcp/oauth/refresh" {
        params: McpOAuthMutationParams,
        response: McpOAuthMutationResult,
        serialization: GlobalExclusive,
    },
    McpOAuthRevoke => "mcp/oauth/revoke" {
        params: McpOAuthMutationParams,
        response: McpOAuthMutationResult,
        serialization: GlobalExclusive,
    },
    ConnectorList => "connector/list" {
        params: EmptyParams,
        response: ConnectorListResult,
        serialization: GlobalSharedRead,
    },
    ConnectorApiTokenConnect => "connector/connect/apiToken" {
        params: ConnectorApiTokenConnectParams,
        response: ConnectorCommandResultDto,
        serialization: GlobalExclusive,
    },
    ConnectorOAuthStart => "connector/connect/oauth/start" {
        params: ConnectorOAuthStartParams,
        response: ConnectorOAuthStartResult,
        serialization: GlobalExclusive,
    },
    ConnectorOAuthComplete => "connector/connect/oauth/complete" {
        params: ConnectorOAuthCompleteParams,
        response: ConnectorCommandResultDto,
        serialization: GlobalExclusive,
    },
    ConnectorOAuthCancel => "connector/connect/oauth/cancel" {
        params: ConnectorOAuthCancelParams,
        response: ConnectorCommandResultDto,
        serialization: GlobalExclusive,
    },
    ConnectorDeviceOAuthStart => "connector/connect/oauth/device/start" {
        params: ConnectorDeviceOAuthStartParams,
        response: ConnectorDeviceOAuthStartResult,
        serialization: GlobalExclusive,
    },
    ConnectorDeviceOAuthPoll => "connector/connect/oauth/device/poll" {
        params: ConnectorDeviceOAuthPollParams,
        response: ConnectorDeviceOAuthPollResult,
        serialization: GlobalExclusive,
    },
    ConnectorDeviceOAuthCancel => "connector/connect/oauth/device/cancel" {
        params: ConnectorOAuthCancelParams,
        response: ConnectorCommandResultDto,
        serialization: GlobalExclusive,
    },
    ConnectorOAuthRefresh => "connector/oauth/refresh" {
        params: ConnectorOAuthRefreshParams,
        response: (),
        serialization: GlobalExclusive,
    },
    ConnectorOAuthRevoke => "connector/oauth/revoke" {
        params: ConnectorDisconnectParams,
        response: ConnectorDisconnectResultDto,
        serialization: GlobalExclusive,
    },
    ConnectorSetEnabled => "connector/enablement/set" {
        params: ConnectorSetEnabledParams,
        response: ConnectorCommandResultDto,
        serialization: GlobalExclusive,
    },
    ConnectorDisconnect => "connector/disconnect" {
        params: ConnectorDisconnectParams,
        response: ConnectorDisconnectResultDto,
        serialization: GlobalExclusive,
    },
    ConnectorCredentialCleanupRetry => "connector/credential/cleanup" {
        params: ConnectorCredentialCleanupParams,
        response: ConnectorCredentialCleanupDto,
        serialization: GlobalExclusive,
    },
    PluginList => "plugin/list" {
        params: EmptyParams,
        response: PluginListResult,
        serialization: GlobalSharedRead,
    },
    PluginInstallLocal => "plugin/installLocal" {
        params: PluginInstallLocalParams,
        response: PluginInstallLocalResult,
        serialization: GlobalExclusive,
    },
    PluginInstallArchive => "plugin/installArchive" {
        params: PluginInstallArchiveParams,
        response: PluginInstallArchiveResult,
        serialization: GlobalExclusive,
    },
    PluginExportArchive => "plugin/exportArchive" {
        params: PluginExportArchiveParams,
        response: PluginExportArchiveResult,
        serialization: GlobalSharedRead,
    },
    ExtensionsSources => "extensions/sources/list" {
        params: EmptyParams,
        response: ExtensionsSourcesResult,
        serialization: None,
    },
    ExtensionsUpdates => "extensions/updates/read" {
        params: EmptyParams,
        response: ExtensionsUpdatesResult,
        serialization: None,
    },
    ExtensionsSetUpdatePolicy => "extensions/updates/setPolicy" {
        params: ExtensionsSetUpdatePolicyParams,
        response: ExtensionsUpdatesResult,
        serialization: GlobalExclusive,
    },
    ExtensionsCheckUpdates => "extensions/updates/check" {
        params: EmptyParams,
        response: ExtensionsUpdatesResult,
        serialization: None,
    },
    ExtensionsAddSource => "extensions/sources/add" {
        params: ExtensionsAddSourceParams,
        response: ExtensionsSourcesResult,
        serialization: GlobalExclusive,
    },
    ExtensionsSetSourceEnabled => "extensions/sources/setEnabled" {
        params: ExtensionsSetSourceEnabledParams,
        response: ExtensionsSourcesResult,
        serialization: GlobalExclusive,
    },
    ExtensionsLookup => "extensions/lookup" {
        params: ExtensionsLookupParams,
        response: ExtensionsSearchResult,
        serialization: None,
    },
    ExtensionsSearchPage => "extensions/searchPage" {
        params: ExtensionsSearchPageParams,
        response: ExtensionsSearchPageResult,
        serialization: None,
    },
    ExtensionsRecommendationEnvironment => "extensions/recommendations/environment" {
        params: EmptyParams,
        response: ExtensionsRecommendationEnvironmentResult,
        serialization: None,
    },
    ExtensionsSearch => "extensions/search" {
        params: ExtensionsSearchParams,
        response: ExtensionsSearchResult,
        // Catalog queries do not read local configuration or installation state.
        serialization: None,
    },
    ExtensionsIcon => "extensions/icon" {
        params: ExtensionsIconParams,
        response: Option<ExtensionsResourceContentDto>,
        serialization: None,
    },
    ExtensionsGet => "extensions/get" {
        params: ExtensionsGetParams,
        response: ExtensionsPackageDetailsDto,
        serialization: None,
    },
    ExtensionsDownload => "extensions/download" {
        params: ExtensionsDownloadParams,
        response: ExtensionsArtifactHandleDto,
        serialization: GlobalExclusive,
    },
    ExtensionsInstall => "extensions/install" {
        params: ExtensionsInstallParams,
        response: ExtensionsInstalledPackageDto,
        serialization: GlobalExclusive,
    },
    ExtensionsUpdate => "extensions/update" {
        params: ExtensionsUpdateParams,
        response: ExtensionsInstalledPackageDto,
        serialization: GlobalExclusive,
    },
    ExtensionsUninstall => "extensions/uninstall" {
        params: ExtensionsUninstallParams,
        response: (),
        serialization: GlobalExclusive,
    },
    ExtensionsListInstalled => "extensions/listInstalled" {
        params: EmptyParams,
        response: ExtensionsListInstalledResult,
        serialization: GlobalSharedRead,
    },
    ExtensionsEditorExtensions => "extensions/editorExtensions" {
        params: EmptyParams,
        response: ExtensionsEditorExtensionsResult,
        serialization: GlobalSharedRead,
    },
    ExtensionsSetEditorExtensionPolicy => "extensions/setEditorExtensionPolicy" {
        params: ExtensionsEditorExtensionPolicyParams,
        response: ExtensionsEditorExtensionsResult,
        serialization: GlobalExclusive,
    },
    ExtensionsAcquireCapability => "extensions/acquireCapability" {
        params: ExtensionsAcquireCapabilityParams,
        response: ExtensionsAcquiredCapabilityDto,
        serialization: GlobalExclusive,
    },
    ExtensionsBuiltInProviders => "extensions/builtInProviders" {
        params: EmptyParams,
        response: ExtensionsBuiltInProvidersResult,
        serialization: GlobalSharedRead,
    },
    ExtensionsSetBuiltInProviderEnablement => "extensions/setBuiltInProviderEnablement" {
        params: ExtensionsBuiltInProviderEnablementParams,
        response: ExtensionsBuiltInProvidersResult,
        serialization: GlobalExclusive,
    },
    ExtensionsToolDetails => "extensions/toolDetails" {
        params: ExtensionsToolDetailsParams,
        response: ExtensionsToolDetailsResult,
        serialization: GlobalSharedRead,
    },
    ExtensionsSetToolPermission => "extensions/setToolPermission" {
        params: ExtensionsSetToolPermissionParams,
        response: ExtensionsBuiltInProvidersResult,
        serialization: GlobalExclusive,
    },
    ExtensionsReleaseCapability => "extensions/releaseCapability" {
        params: ExtensionsReleaseCapabilityParams,
        response: (),
        serialization: GlobalExclusive,
    },
    ExtensionsOpenResource => "extensions/openResource" {
        params: ExtensionsOpenResourceParams,
        response: ExtensionsResourceContentDto,
        serialization: GlobalSharedRead,
    },
    PluginEnable => "plugin/enable" {
        params: PluginPackageCommandParams,
        response: PluginCommandResultDto,
        serialization: GlobalExclusive,
    },
    PluginDisable => "plugin/disable" {
        params: PluginPackageCommandParams,
        response: PluginCommandResultDto,
        serialization: GlobalExclusive,
    },
    PluginGrant => "plugin/grant" {
        params: PluginPackageCommandParams,
        response: PluginCommandResultDto,
        serialization: GlobalExclusive,
    },
    PluginRevokeGrant => "plugin/revokeGrant" {
        params: PluginPackageCommandParams,
        response: PluginCommandResultDto,
        serialization: GlobalExclusive,
    },
    PluginUninstall => "plugin/uninstall" {
        params: PluginPackageCommandParams,
        response: PluginCommandResultDto,
        serialization: GlobalExclusive,
    },
    ModelList => "model/list" {
        params: ModelListParams,
        response: ModelListResult,
        serialization: GlobalSharedRead,
    },
    ModelAvailability => "model/availability" {
        params: ModelAvailabilityParams,
        response: ModelAvailabilityResult,
        serialization: GlobalSharedRead,
    },
    ModelPreferencesUpdate => "model/preferences/update" {
        params: ModelPreferencesUpdateParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    ProviderList => "provider/list" {
        params: EmptyParams,
        response: ProviderListResult,
        serialization: GlobalSharedRead,
    },
    ProviderSubscriptionQuotaRead => "provider/subscriptionQuota/read" {
        params: ProviderSubscriptionQuotaReadParams,
        response: ProviderSubscriptionQuotaReadResult,
        serialization: None,
    },
    ProviderSubscriptionReuseSet => "provider/subscriptionReuse/set" {
        params: ProviderSubscriptionReuse,
        response: ProviderSubscriptionReuse,
        serialization: GlobalExclusive,
    },
    SecretsStatus => "secrets/status" {
        params: EmptyParams,
        response: SecretStorageStatusResult,
        serialization: GlobalExclusive,
    },
    SecretsAuthorize => "secrets/authorize" {
        params: EmptyParams,
        response: SecretStorageStatusResult,
        serialization: GlobalExclusive,
    },
    SecretsStorageModeSet => "secrets/storageMode/set" {
        params: SecretStorageModeSetParams,
        response: SecretStorageStatusResult,
        serialization: GlobalExclusive,
    },
    ProviderProbe => "provider/probe" {
        params: ProviderProbeParams,
        response: ProviderProbeResult,
        serialization: GlobalSharedRead,
    },
    ProviderModelsList => "provider/models/list" {
        params: ProviderModelsListParams,
        response: ProviderModelsListResult,
        serialization: GlobalSharedRead,
    },
    ProviderApiKeySet => "provider/apiKey/set" {
        params: ProviderApiKeySetParams,
        response: ProviderApiKeySetResult,
        serialization: GlobalExclusive,
    },
    ProviderApiKeyRemove => "provider/apiKey/remove" {
        params: ProviderApiKeyRemoveParams,
        response: ProviderApiKeySetResult,
        serialization: GlobalExclusive,
    },
    AccountRead => "account/read" {
        params: EmptyParams,
        response: AccountReadResult,
        serialization: None,
    },
    AccountRateLimitsRead => "account/rateLimits/read" {
        params: AccountRateLimitsReadParams,
        response: AccountRateLimitsReadResult,
        serialization: None,
    },
    AccountLoginStart => "account/login/start" {
        params: AccountLoginStartParams,
        response: AccountLoginStartResult,
        serialization: GlobalExclusive,
    },
    AccountLoginCancel => "account/login/cancel" {
        params: AccountLoginCancelParams,
        response: AccountLoginCancelResult,
        serialization: GlobalExclusive,
    },
    AccountLogout => "account/logout" {
        params: AccountLogoutParams,
        response: AccountLogoutResult,
        serialization: GlobalExclusive,
    },
    ConfigUpdate => "config/update" {
        params: ConfigUpdateParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    ExecPolicyRuleUpsert => "execPolicy/rule/upsert" {
        params: ExecPolicyRuleUpsertParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    ExecPolicyRuleRemove => "execPolicy/rule/remove" {
        params: ExecPolicyRuleRemoveParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    SettingsSearch => "settings/search" {
        params: SettingsSearchParams,
        response: SettingsSearchResult,
        serialization: None,
    },
    ToolSearchConfigure => "toolSearch/configure" {
        params: ToolSearchConfigureParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    CommitMessageAuthorize => "commitMessage/authorize" {
        params: CommitMessageAuthorizeParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    CommitMessageRevoke => "commitMessage/revoke" {
        params: CommitMessageRevokeParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    LanguageServerConfigure => "languageServer/configure" {
        params: LanguageServerConfigureParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    LanguageServerSetEnabled => "languageServer/setEnabled" {
        params: LanguageServerSetEnabledParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    LanguageServerRemove => "languageServer/remove" {
        params: LanguageServerRemoveParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    ProviderConfigure => "provider/configure" {
        params: ProviderConfigureParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    ProviderRemove => "provider/remove" {
        params: ProviderRemoveParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    McpServerUpsert => "mcp/server/upsert" {
        params: McpServerUpsertParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    McpServerRemove => "mcp/server/remove" {
        params: McpServerRemoveParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    McpServerSetEnablement => "mcp/server/enablement/set" {
        params: McpServerSetEnablementParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    SkillSourceAdd => "skill/source/add" {
        params: SkillSourceAddParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    SkillSourceRemove => "skill/source/remove" {
        params: SkillSourceRemoveParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    SkillSourceSetEnablement => "skill/source/enablement/set" {
        params: SkillSourceSetEnablementParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    PluginRequestUpsert => "plugin/request/upsert" {
        params: PluginRequestUpsertParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    PluginRequestRemove => "plugin/request/remove" {
        params: PluginRequestRemoveParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    PluginRequestSetEnablement => "plugin/request/enablement/set" {
        params: PluginRequestSetEnablementParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    AgentToolsList => "agentTools/list" {
        params: AgentToolsListParams,
        response: AgentToolsResult,
        serialization: GlobalSharedRead,
    },
    AgentToolsUpdate => "agentTools/update" {
        params: AgentToolsUpdateParams,
        response: AgentToolsResult,
        serialization: ResourceExclusive("runtime"),
    },
    HookList => "hook/list" {
        params: HookListParams,
        response: HookListResult,
        serialization: GlobalSharedRead,
    },
    HookUpsert => "hook/upsert" {
        params: HookUpsertParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    HookRemove => "hook/remove" {
        params: HookRemoveParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    HookSetEnablement => "hook/enablement/set" {
        params: HookSetEnablementParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    ProjectHookSetEnablement => "hook/project/enablement/set" {
        params: ProjectHookSetEnablementParams,
        response: (),
        serialization: SessionExclusive,
    },
    HookEventSetEnablement => "hook/event/enablement/set" {
        params: HookEventSetEnablementParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    ProjectHookEventSetEnablement => "hook/project/event/enablement/set" {
        params: ProjectHookEventSetEnablementParams,
        response: (),
        serialization: SessionExclusive,
    },
    InstructionImportPreview => "instructions/importPreview" {
        params: InstructionImportPreviewParams,
        response: InstructionImportPreviewResult,
        serialization: GlobalSharedRead,
    },
    InstructionImport => "instructions/import" {
        params: InstructionImportParams,
        response: InstructionImportResult,
        serialization: GlobalExclusive,
    },
    InstructionList => "instructions/list" {
        params: InstructionListParams,
        response: InstructionListResult,
        serialization: GlobalSharedRead,
    },
    SkillList => "skills/list" {
        params: SkillListParams,
        response: SkillListResult,
        serialization: GlobalSharedRead,
    },
    SkillSetEnablement => "skill/enablement/set" {
        params: SkillSetEnablementParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    SkillResourceOpen => "skill/resource/open" {
        params: SkillResourceOpenParams,
        response: SkillResourceOpenResult,
        serialization: ResourceExclusive("skillId"),
    },
    ExtensionList => "extensions/list" {
        params: ExtensionListParams,
        response: ExtensionListResult,
        // The extension catalog owns its snapshot lock. A cold scan must not delay
        // independent operations such as binding the window's authorized file routes.
        serialization: None,
    },
    ExtensionResourceOpen => "extensions/resource/open" {
        params: ExtensionResourceOpenParams,
        response: ExtensionResourceOpenResult,
        serialization: ResourceExclusive("extensionId"),
    },
    ExtensionColorThemeRead => "extensions/colorTheme/read" {
        params: ExtensionResourceOpenParams,
        response: ExtensionColorThemeReadResult,
        serialization: ResourceExclusive("extensionId"),
    },
    ExtensionHostStart => "extensionHost/start" {
        params: ExtensionHostStartParams,
        response: ExtensionHostSnapshotDto,
        serialization: GlobalExclusive,
    },
    ExtensionHostList => "extensionHost/list" {
        params: EmptyParams,
        response: ExtensionHostSnapshotDto,
        serialization: GlobalSharedRead,
    },
    ExtensionHostActivate => "extensionHost/activate" {
        params: ExtensionHostActivateParams,
        response: ExtensionHostSnapshotDto,
        serialization: None,
    },
    ExtensionHostReconcile => "extensionHost/reconcile" {
        params: ExtensionHostReconcileParams,
        response: ExtensionHostSnapshotDto,
        serialization: GlobalExclusive,
    },
    ExtensionHostInvokeStart => "extensionHost/invoke/start" {
        params: ExtensionHostInvokeStartParams,
        response: ExtensionHostInvokeStartResult,
        serialization: None,
    },
    ExtensionHostInvokeRead => "extensionHost/invoke/read" {
        params: ExtensionHostInvokeReadParams,
        response: ExtensionHostInvokeReadResult,
        serialization: None,
    },
    ExtensionHostInvokeCancel => "extensionHost/invoke/cancel" {
        params: ExtensionHostInvokeCancelParams,
        response: ExtensionHostInvokeCancelResult,
        serialization: None,
    },
    AssetCatalog => "asset/catalog" {
        params: AssetCatalogParams, response: AssetCatalogResult, serialization: GlobalExclusive,
    },
    PdfOpen => "pdf/open" {
        params: PdfOpenParams, response: (), serialization: ResourceExclusive("documentId"),
    },
    PdfOpenResource => "pdf/openResource" {
        params: PdfOpenResourceParams, response: PdfOpenResourceResult, serialization: ResourceExclusive("documentId"),
    },
    PdfAppend => "pdf/append" {
        params: PdfAppendParams, response: PdfAppendResult, serialization: ResourceExclusive("documentId"),
    },
    PdfPage => "pdf/page" {
        params: PdfPageParams, response: PdfPage, serialization: ResourceExclusive("documentId"),
    },
    PdfRenderPage => "pdf/renderPage" {
        params: PdfRenderPageParams, response: PdfPage, serialization: ResourceExclusive("documentId"),
        cancellation: "operationId",
    },
    PdfPrefetchRegion => "pdf/prefetchRegion" {
        params: PdfPrefetchRegionParams, response: PdfPage, serialization: None,
        cancellation: "operationId",
    },
    PdfOutline => "pdf/outline" {
        params: PdfOutlineParams, response: PdfOutlineResult, serialization: ResourceExclusive("documentId"),
        cancellation: "operationId",
    },
    PdfProcess => "pdf/process" {
        params: PdfProcessParams, response: PdfProcessResult, serialization: None,
        cancellation: "operationId" => PreserveOutcome,
    },
    PdfSearch => "pdf/search" {
        params: PdfSearchParams, response: PdfSearchResult, serialization: ResourceExclusive("documentId"),
        cancellation: "operationId",
    },
    PdfCancelRender => "pdf/cancelRender" {
        params: PdfCancelRenderParams, response: (), serialization: None,
    },
    PdfRead => "pdf/read" {
        params: PdfReadParams, response: PdfReadResult, serialization: ResourceExclusive("documentId"),
    },
    PdfClose => "pdf/close" {
        params: PdfCloseParams, response: (), serialization: None,
    },
    AssetCatalogUpdate => "asset/catalog/update" {
        params: AssetCatalogUpdateParams, response: (), serialization: GlobalExclusive,
    },
    AssetCollectionCreate => "asset/collection/create" {
        params: AssetCollection, response: (), serialization: GlobalExclusive,
    },
    AssetCollectionDelete => "asset/collection/delete" {
        params: AssetCollectionDeleteParams, response: (), serialization: GlobalExclusive,
    },
    AssetImportStart => "asset/import/start" {
        params: AssetImportStartParams, response: AssetImportStartResult, serialization: ResourceExclusive("versionId"),
    },
    AssetImportWrite => "asset/import/write" {
        params: AssetImportWriteParams, response: AssetImportWriteResult, serialization: ResourceExclusive("versionId"),
    },
    AssetImportFinish => "asset/import/finish" {
        params: AssetImportParams, response: AssetVersionResult, serialization: ResourceExclusive("versionId"),
    },
    AssetImportCancel => "asset/import/cancel" {
        params: AssetImportParams, response: (), serialization: ResourceExclusive("versionId"),
    },
    AssetVersion => "asset/version" {
        params: AssetVersionParams, response: AssetVersionResult, serialization: ResourceExclusive("versionId"),
    },
    AssetRead => "asset/read" {
        params: AssetReadParams, response: AssetReadResult, serialization: ResourceExclusive("versionId"),
    },
    ResourceMetadata => "resource/metadata" {
        params: ResourceMetadataParams,
        response: ResourceMetadataResult,
        serialization: ResourceExclusive("resourceId"),
    },
    ResourceRead => "resource/read" {
        params: ResourceReadParams,
        response: ResourceReadResult,
        serialization: ResourceExclusive("resourceId"),
    },
    ResourceRelease => "resource/release" {
        params: ResourceReleaseParams,
        response: (),
        serialization: ResourceExclusive("resourceId"),
    },
    ToolAppList => "tool/app/list" {
        params: ToolAppListParams, response: ToolAppListResult, serialization: SessionSharedRead,
    },
    ToolAppCall => "tool/app/call" {
        params: ToolAppCallParams, response: ToolAppCallResult,
        serialization: None,
        cancellation: "operationId" => PreserveOutcome,
    },
    ToolAppCancel => "tool/app/cancel" {
        params: ToolResourceCancelParams, response: (), serialization: None,
    },
    ToolAppResourceOpen => "tool/app/resource/open" {
        params: ToolAppResourceOpenParams, response: ToolResourceOpenResult,
        serialization: None,
        cancellation: "operationId",
    },
    ToolResourceOpen => "tool/resource/open" {
        params: ToolResourceOpenParams,
        response: ToolResourceOpenResult,
        serialization: SessionSharedRead,
        cancellation: "operationId",
    },
    ToolResourceCancel => "tool/resource/cancel" {
        params: ToolResourceCancelParams,
        response: (),
        serialization: None,
    },
    AttachmentResourceOpen => "attachment/resource/open" {
        params: AttachmentResourceOpenParams,
        response: ResourceMetadataResult,
        serialization: SessionSharedRead,
    },
    AttachmentUploadStart => "attachment/upload/start" {
        params: AttachmentUploadStartParams,
        response: AttachmentUploadStartResult,
        serialization: ConnectionExclusive("attachmentIngress"),
    },
    AttachmentUploadWrite => "attachment/upload/write" {
        params: AttachmentUploadWriteParams,
        response: AttachmentUploadWriteResult,
        serialization: ResourceExclusive("uploadId"),
    },
    AttachmentUploadFinish => "attachment/upload/finish" {
        params: AttachmentUploadFinishParams,
        response: AttachmentMaterializeResult,
        serialization: ResourceExclusive("uploadId"),
    },
    AttachmentUploadCancel => "attachment/upload/cancel" {
        params: AttachmentUploadCancelParams,
        response: (),
        serialization: ResourceExclusive("uploadId"),
    },
    AttachmentImportRemote => "attachment/importRemote" {
        params: AttachmentImportRemoteParams,
        response: AttachmentMaterializeResult,
        serialization: ConnectionExclusive("attachmentIngress"),
    },
    DictationStart => "dictation/start" {
        params: DictationStartParams,
        response: (),
        serialization: ConnectionExclusive("dictation"),
    },
    DictationAudio => "dictation/audio" {
        params: DictationAudioParams,
        response: (),
        serialization: ConnectionExclusive("dictation"),
    },
    DictationCleanup => "dictation/cleanup" {
        params: DictationCleanupParams,
        response: DictationCleanupResult,
        serialization: None,
        cancellation: "operationId",
    },
    DictationCleanupCancel => "dictation/cleanup/cancel" {
        params: FileGlobCancelParams,
        response: (),
        serialization: None,
    },
    DictationOptions => "dictation/options" {
        params: DictationOptionsParams,
        response: DictationOptions,
        serialization: GlobalSharedRead,
    },
    DictationStop => "dictation/stop" {
        params: DictationResourceParams,
        response: DictationStopResult,
        serialization: ConnectionExclusive("dictation"),
    },
    DictationCancel => "dictation/cancel" {
        params: DictationResourceParams,
        response: (),
        serialization: None,
    },
    DictationModelRead => "dictation/model/read" {
        params: DictationModelParams,
        response: DictationModelStatus,
        serialization: GlobalSharedRead,
    },
    DictationModelList => "dictation/model/list" {
        params: (),
        response: DictationModelList,
        serialization: GlobalSharedRead,
    },
    DictationModelCancel => "dictation/model/cancel" {
        params: DictationModelParams,
        response: (),
        serialization: GlobalExclusive,
    },
    DictationModelDelete => "dictation/model/delete" {
        params: DictationModelParams,
        response: (),
        serialization: GlobalExclusive,
    },
    DictationModelStart => "dictation/model/start" {
        params: DictationModelStartParams,
        response: (),
        serialization: ConnectionExclusive("dictationModel"),
    },
    DictationModelStop => "dictation/model/stop" {
        params: DictationResourceParams,
        response: (),
        serialization: ConnectionExclusive("dictationModel"),
    },
    FsResolvePath => "fs/resolvePath" {
        params: FsResolvePathParams,
        response: FsResolvePathResult,
        serialization: GlobalSharedRead,
    },
    FsGetMetadata => "fs/getMetadata" {
        params: FsGetMetadataParams,
        response: FsGetMetadataResult,
        serialization: GlobalSharedRead,
    },
    FsReadPathCaseSensitivity => "fs/readPathCaseSensitivity" {
        params: FsReadPathCaseSensitivityParams,
        response: FsReadPathCaseSensitivityResult,
        serialization: GlobalSharedRead,
    },
    FsReadDirectory => "fs/readDirectory" {
        params: FsReadDirectoryParams,
        response: FsReadDirectoryResult,
        serialization: GlobalSharedRead,
    },
    FsReadFile => "fs/readFile" {
        params: FsReadFileParams,
        response: FsReadFileResult,
        serialization: GlobalSharedRead,
    },
    TextDocumentConfirmRename => "textDocument/confirmRename" {
        params: TextDocumentConfirmRenameParams,
        response: (),
        serialization: None,
    },
    BackupWorkspaces => "backup/workspaces" { params: BackupWorkspacesParams, response: BackupWorkspacesResult, serialization: None, },
    BackupList => "backup/list" { params: BackupListParams, response: BackupListResult, serialization: None, },
    BackupListPage => "backup/listPage" { params: BackupListPageParams, response: BackupListPageResult, serialization: None, },
    BackupRead => "backup/read" { params: BackupReadParams, response: BackupReadResult, serialization: None, },
    BackupWrite => "backup/write" { params: BackupWriteParams, response: BackupRecordDto, serialization: None, },
    BackupMove => "backup/move" { params: BackupMoveParams, response: BackupMoveResult, serialization: None, },
    BackupDiscard => "backup/discard" { params: BackupDiscardParams, response: (), serialization: None, },
    // The owning SQLite transaction serializes registration across connections and processes.
    ArtifactCatalogRegister => "artifactCatalog/register" { params: ArtifactCatalogRegisterParams, response: ArtifactCatalogRegisterResult, serialization: None, },
    ArtifactArchive => "artifactCatalog/archive" {
        params: ArtifactArchiveParams,
        response: ArtifactArchiveResult,
        serialization: ResourceExclusive("jobId"),
    },
    CanvasGrant => "artifactCatalog/canvasGrant" { params: CanvasGrantParams, response: (), serialization: None, },
    ArtifactClaimWrite => "artifactCatalog/claimWrite" { params: ArtifactClaimWriteParams, response: ArtifactClaimWriteResult, serialization: None, },
    ArtifactReleaseWrite => "artifactCatalog/releaseWrite" { params: ArtifactReleaseWriteParams, response: (), serialization: None, },
    ArtifactCatalogRemoveDocument => "artifactCatalog/removeDocument" { params: ArtifactCatalogRemoveDocumentParams, response: ArtifactCatalogRemoveDocumentResult, serialization: None, },
    ArtifactCatalogList => "artifactCatalog/list" { params: ArtifactCatalogListParams, response: ArtifactCatalogListResult, serialization: None, },
    FsReadBinaryFile => "fs/readBinaryFile" {
        params: FsReadBinaryFileParams,
        response: FsReadBinaryFileResult,
        serialization: GlobalSharedRead,
        cancellation: "operationId" => OptionalPreserveOutcome,
    },
    FsCancelBinaryRead => "fs/readBinaryFile/cancel" {
        params: FsCancelBinaryReadParams, response: (), serialization: None,
    },
    DiffCompute => "diff/compute" {
        params: DiffComputeParams,
        response: DiffComputeResult,
        serialization: GlobalSharedRead,
    },
    SyntaxOpen => "syntax/open" {
        params: SyntaxOpenParams,
        response: (),
        serialization: ResourceExclusive("documentId"),
    },
    SyntaxOpenShared => "syntax/openShared" {
        params: SyntaxOpenParams,
        response: (),
        serialization: ResourceExclusive("documentId"),
    },
    SyntaxQuery => "syntax/query" {
        params: SyntaxQueryParams,
        response: SyntaxQueryResult,
        serialization: ResourceExclusive("documentId"),
        cancellation: "operationId",
    },
    SyntaxCancel => "syntax/cancel" {
        params: SyntaxCancelParams,
        response: (),
        serialization: None,
    },
    SyntaxUpdate => "syntax/update" {
        params: SyntaxUpdateParams,
        response: (),
        serialization: ResourceExclusive("documentId"),
    },
    SyntaxAnalyze => "syntax/analyze" {
        params: SyntaxAnalyzeParams,
        response: SyntaxAnalyzeResult,
        serialization: ResourceExclusive("documentId"),
    },
    SyntaxSelectionRanges => "syntax/selectionRanges" {
        params: SyntaxSelectionRangesParams,
        response: SyntaxSelectionRangesResult,
        serialization: ResourceExclusive("documentId"),
    },
    SyntaxClose => "syntax/close" {
        params: SyntaxCloseParams,
        response: (),
        serialization: ResourceExclusive("documentId"),
    },
    // LSP owns connection-local mutations and request result routing. Holding a profile-wide
    // read permit across server I/O would prevent configuration and revocation from cancelling it.
    LanguageServers => "language/servers" {
        params: LanguageServersParams,
        response: LanguageServersResult,
        serialization: None,
    },
    LanguageServerControl => "language/serverControl" {
        params: LanguageServerControlParams,
        response: (),
        serialization: None,
    },
    LanguageSynchronize => "language/synchronize" {
        params: LanguageSynchronizeParams,
        response: (),
        serialization: None,
    },
    LanguageSynchronizeEdits => "language/synchronizeEdits" {
        params: LanguageSynchronizeEditsParams,
        response: LanguageSynchronizeEditsResult,
        serialization: None,
    },
    LanguageSave => "language/save" {
        params: LanguageSaveParams,
        response: (),
        serialization: None,
    },
    LanguageClose => "language/close" {
        params: LanguageCloseParams,
        response: (),
        serialization: None,
    },
    LanguageCancel => "language/cancel" {
        params: LanguageCancelParams,
        response: LanguageCancelResult,
        // Cancellation owns only its registry and must reach operations waiting for global state.
        serialization: None,
    },
    LanguageHover => "language/hover" {
        params: LanguageOperationParams<LanguageHoverParams>,
        response: LanguageHoverResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageCompletions => "language/completions" {
        params: LanguageOperationParams<LanguageCompletionsParams>,
        response: LanguageCompletionsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageResolveCompletion => "language/resolveCompletion" {
        params: LanguageOperationParams<LanguageResolveCompletionParams>,
        response: LanguageCompletionDetailsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageExecuteCommand => "language/executeCommand" {
        params: LanguageExecuteCommandParams,
        response: (),
        serialization: None,
    },
    LanguageDocumentDiagnostics => "language/documentDiagnostics" {
        params: LanguageOperationParams<LanguageDocumentDiagnosticsParams>,
        response: LanguageDocumentDiagnosticsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageDirectoryDiagnostics => "language/directoryDiagnostics" {
        params: LanguageOperationParams<LanguageDirectoryDiagnosticsParams>,
        response: LanguageDirectoryDiagnosticsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageLocations => "language/locations" {
        params: LanguageOperationParams<LanguageLocationsParams>,
        response: LanguageLocationsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageHierarchy => "language/hierarchy" {
        params: LanguageOperationParams<LanguageHierarchyParams>,
        response: LanguageHierarchyResultDto,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageDirectorySymbols => "language/directorySymbols" {
        params: LanguageOperationParams<LanguageDirectorySymbolsParams>,
        response: LanguageDirectorySymbolsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguagePrepareRename => "language/prepareRename" {
        params: LanguageOperationParams<LanguagePrepareRenameParams>,
        response: LanguagePrepareRenameResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageRename => "language/rename" {
        params: LanguageOperationParams<LanguageRenameParams>,
        response: LanguageDirectoryEditDto,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageCodeActions => "language/codeActions" {
        params: LanguageOperationParams<LanguageCodeActionsParams>,
        response: LanguageCodeActionsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageResolveCodeAction => "language/resolveCodeAction" {
        params: LanguageOperationParams<LanguageResolveCodeActionParams>,
        response: LanguageCodeActionDto,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageDocumentFormatting => "language/formatDocument" {
        params: LanguageOperationParams<LanguageDocumentFormattingParams>,
        response: LanguageFormattingResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageRangeFormatting => "language/formatRange" {
        params: LanguageOperationParams<LanguageRangeFormattingParams>,
        response: LanguageFormattingResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageOnTypeFormatting => "language/formatOnType" {
        params: LanguageOperationParams<LanguageOnTypeFormattingParams>,
        response: LanguageFormattingResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageSignatureHelp => "language/signatureHelp" {
        params: LanguageOperationParams<LanguageSignatureHelpParams>,
        response: LanguageSignatureHelpResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageInlayHints => "language/inlayHints" {
        params: LanguageOperationParams<LanguageInlayHintsParams>,
        response: LanguageInlayHintsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageLinkedEditingRanges => "language/linkedEditingRanges" {
        params: LanguageOperationParams<LanguageLinkedEditingRangesParams>,
        response: LanguageLinkedEditingRangesResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageSemanticTokens => "language/semanticTokens" {
        params: LanguageOperationParams<LanguageSemanticTokensParams>,
        response: LanguageSemanticTokensResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageDocumentSymbols => "language/documentSymbols" {
        params: LanguageOperationParams<LanguageDocumentFeaturesParams>,
        response: LanguageDocumentSymbolsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageCodeLenses => "language/codeLenses" {
        params: LanguageOperationParams<LanguageDocumentFeaturesParams>,
        response: LanguageCodeLensesResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageResolveCodeLens => "language/resolveCodeLens" {
        params: LanguageOperationParams<LanguageResolveCodeLensParams>,
        response: LanguageCodeLensesResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageDocumentLinks => "language/documentLinks" {
        params: LanguageOperationParams<LanguageDocumentFeaturesParams>,
        response: LanguageDocumentLinksResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageResolveDocumentLink => "language/resolveDocumentLink" {
        params: LanguageOperationParams<LanguageResolveDocumentLinkParams>,
        response: LanguageDocumentLinksResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageDocumentColors => "language/documentColors" {
        params: LanguageOperationParams<LanguageDocumentFeaturesParams>,
        response: LanguageDocumentColorsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageColorPresentations => "language/colorPresentations" {
        params: LanguageOperationParams<LanguageColorPresentationsParams>,
        response: LanguageColorPresentationsResult,
        serialization: None,
        cancellation: "operationId",
    },
    LanguageFoldingRanges => "language/foldingRanges" {
        params: LanguageOperationParams<LanguageFoldingRangesParams>,
        response: LanguageFoldingRangesResult,
        serialization: None,
        cancellation: "operationId",
    },
    FsWriteFile => "fs/writeFile" {
        params: FsWriteFileParams,
        response: FsWriteFileResult,
        serialization: GlobalExclusive,
    },
    FsWriteFileElevated => "fs/writeFileElevated" {
        params: FsWriteFileElevatedParams,
        response: FsWriteFileResult,
        // The filesystem owner locks only final publication; OS authorization must not hold global admission.
        serialization: None,
        cancellation: "operationId" => PreserveOutcome,
    },
    FsCancelElevatedWrite => "fs/writeFileElevated/cancel" {
        params: FsCancelElevatedWriteParams,
        response: (),
        serialization: None,
    },
    FsWriteBinaryFile => "fs/writeBinaryFile" {
        params: FsWriteBinaryFileParams,
        response: FsWriteFileResult,
        serialization: GlobalExclusive,
    },
    FsUploadStart => "fs/upload/start" {
        params: FsUploadStartParams, response: (), serialization: ResourceExclusive("uploadId"),
    },
    FsUploadWrite => "fs/upload/write" {
        params: FsUploadWriteParams, response: (), serialization: ResourceExclusive("uploadId"),
    },
    FsUploadFinish => "fs/upload/finish" {
        params: FsUploadParams, response: FsGetMetadataResult, serialization: ResourceExclusive("uploadId"),
        cancellation: "uploadId" => PreserveOutcome,
    },
    FsUploadCancel => "fs/upload/cancel" {
        params: FsUploadParams, response: (), serialization: None,
    },
    FsCreateFile => "fs/createFile" {
        params: FsCreateFileParams,
        response: FsGetMetadataResult,
        serialization: GlobalExclusive,
    },
    FsCreateDirectory => "fs/createDirectory" {
        params: FsCreateDirectoryParams,
        response: FsGetMetadataResult,
        serialization: GlobalExclusive,
    },
    FsCopy => "fs/copy" {
        params: FsCopyParams,
        response: (),
        serialization: GlobalExclusive,
    },
    FsPasteSystemFiles => "fs/pasteSystemFiles" {
        params: FsPasteSystemFilesParams,
        response: bool,
        serialization: GlobalExclusive,
    },
    FsRename => "fs/rename" {
        params: FsRenameParams,
        response: (),
        serialization: GlobalExclusive,
    },
    FsDelete => "fs/delete" {
        params: FsDeleteParams,
        response: (),
        serialization: GlobalExclusive,
    },
    FsDeleteFileIfUnchanged => "fs/deleteFileIfUnchanged" {
        params: FsDeleteFileIfUnchangedParams,
        response: FsDeleteFileIfUnchangedResult,
        serialization: GlobalExclusive,
    },
    IssueConfigure => "issue/configure" {
        params: IssueConfigureParams,
        response: ConfigCommandResult,
        serialization: GlobalExclusive,
    },
    IssueList => "issue/list" {
        params: IssueListParams,
        response: IssueListResult,
        serialization: None,
        cancellation: "operationId",
    },
    IssueRead => "issue/read" {
        params: IssueReadParams,
        response: IssueReadResult,
        serialization: None,
        cancellation: "operationId",
    },
    GitHubNotificationsList => "github/notifications/list" { params: GitHubNotificationsParams, response: GitHubNotificationsResult, serialization: HostedAccountSharedRead, cancellation: "operationId", },
    GitHubNotificationRead => "github/notifications/read" { params: GitHubNotificationReadParams, response: (), serialization: HostedAccountExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubNotificationsRead => "github/notifications/readAll" { params: GitHubNotificationsReadParams, response: (), serialization: HostedAccountExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubForkCreate => "github/repository/fork" { params: GitHubForkCreateParams, response: GitHubForkResult, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubAccountList => "github/account/list" { params: GitHubAccountListParams, response: GitHubAccountsResult, serialization: None, cancellation: "operationId", },
    GitHubSandbox => "github/sandbox" { params: GitHubSandboxParams, response: GitHubSandboxResult, serialization: HostedAccountExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubRepositorySearch => "github/repository/search" { params: GitHubRepositorySearchParams, response: GitHubRepositorySearchResult, serialization: HostedAccountSharedRead, cancellation: "operationId", },
    GitHubRepositoryCreate => "github/repository/create" { params: GitHubRepositoryCreateParams, response: GitHubRemoteRepository, serialization: HostedAccountExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubRepositoryBranches => "github/repository/branches" { params: GitHubRepositoryBranchesParams, response: GitHubRepositoryBranchesResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubBranchProtection => "github/repository/branchProtection" { params: GitHubRepositoryParams, response: GitHubBranchProtectionResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubShareLink => "github/share/link" { params: GitHubShareLinkParams, response: GitHubShareLinkResult, serialization: None, cancellation: "operationId", },
    GitHubManagedSettings => "github/account/managedSettings" { params: GitHubManagedSettingsParams, response: GitHubManagedSettingsResult, serialization: HostedAccountSharedRead, cancellation: "operationId", },
    GitHubSessionPullRequests => "github/session/pullRequests" { params: GitHubSessionPullRequestsParams, response: GitHubSessionPullRequestsResult, serialization: SessionExclusive, },
    GitHubSessionPullRequestAttach => "github/session/pullRequest/attach" { params: GitHubSessionPullRequestParams, response: (), serialization: SessionExclusive, },
    GitHubSessionPullRequestDetach => "github/session/pullRequest/detach" { params: GitHubSessionPullRequestParams, response: (), serialization: SessionExclusive, },
    GitHubSessionIssues => "github/session/issues" { params: GitHubSessionIssuesParams, response: GitHubSessionIssuesResult, serialization: SessionExclusive, },
    GitHubSessionIssueAttach => "github/session/issue/attach" { params: GitHubSessionIssueParams, response: (), serialization: SessionExclusive, },
    GitHubSessionIssueDetach => "github/session/issue/detach" { params: GitHubSessionIssueParams, response: (), serialization: SessionExclusive, },
    GitHubAccountConnect => "github/account/connect" { params: GitHubAccountConnectParams, response: GitHubAccount, serialization: GlobalExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubReviewCommentEdit => "github/pullRequest/comment/update" { params: GitHubReviewCommentEditParams, response: GitHubReviewComment, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubReviewCommentDelete => "github/pullRequest/comment/delete" { params: GitHubReviewCommentDeleteParams, response: (), serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubReviewersRead => "github/pullRequest/reviewers" { params: GitHubNumberParams, response: GitHubRequestedReviewers, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubReviewersChange => "github/pullRequest/reviewers/change" { params: GitHubReviewersChangeParams, response: GitHubRequestedReviewers, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubRepositoryRead => "github/repository/read" { params: GitHubRepositoryParams, response: GitHubRepositoryResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubCommitRead => "github/commit/read" { params: GitHubCommitParams, response: GitHubCommit, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubIssueList => "github/issue/list" { params: GitHubIssueListParams, response: GitHubIssueListResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubIssueRead => "github/issue/read" { params: GitHubNumberParams, response: IssueReadResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubIssueCreate => "github/issue/create" { params: GitHubIssueCreateParams, response: GitHubIssue, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubIssueUpdate => "github/issue/update" { params: GitHubIssueUpdateParams, response: GitHubIssue, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubCommentList => "github/comment/list" { params: GitHubPageParams, response: GitHubCommentListResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubCommentCreate => "github/comment/create" { params: GitHubCommentCreateParams, response: IssueComment, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubCommentUpdate => "github/comment/update" { params: GitHubCommentUpdateParams, response: IssueComment, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubCommentDelete => "github/comment/delete" { params: GitHubCommentDeleteParams, response: (), serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubPullRequestList => "github/pullRequest/list" { params: GitHubPullRequestListParams, response: GitHubPullRequestListResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubPullRequestRead => "github/pullRequest/read" { params: GitHubNumberParams, response: GitHubPullRequest, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubPullRequestCreate => "github/pullRequest/create" { params: GitHubPullRequestCreateParams, response: GitHubPullRequest, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubPullRequestUpdate => "github/pullRequest/update" { params: GitHubPullRequestUpdateParams, response: GitHubPullRequest, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubPullRequestFiles => "github/pullRequest/files" { params: GitHubPageParams, response: GitHubPullRequestFilesResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubPullRequestReviews => "github/pullRequest/reviews" { params: GitHubPageParams, response: GitHubPullRequestReviewsResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubPullRequestDiff => "github/pullRequest/diff" { params: GitHubReviewDiffParams, response: GitHubReviewDiffResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubRepositoryTree => "github/repository/tree" { params: GitHubRepositoryTreeParams, response: GitHubRepositoryTreeResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubRepositoryBlob => "github/repository/blob" { params: GitHubRepositoryBlobParams, response: GitHubRepositoryBlobResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubFileRead => "github/file/read" { params: GitHubFileReadParams, response: GitHubFileContent, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubReviewThreads => "github/pullRequest/threads" { params: GitHubReviewThreadsParams, response: GitHubReviewThreadsResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubReviewThreadRead => "github/pullRequest/thread/read" { params: GitHubReviewThreadReadParams, response: GitHubReviewCommentsResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubReviewThreadReply => "github/pullRequest/thread/reply" { params: GitHubReviewThreadReplyParams, response: GitHubReviewComment, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubReviewThreadResolve => "github/pullRequest/thread/resolve" { params: GitHubReviewThreadResolveParams, response: (), serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubPullRequestReview => "github/pullRequest/review" { params: GitHubPullRequestReviewParams, response: GitHubPullRequestReview, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubPullRequestMerge => "github/pullRequest/merge" { params: GitHubPullRequestMergeParams, response: GitHubMergeResult, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubPullRequestAutoMerge => "github/pullRequest/autoMerge" { params: GitHubPullRequestMergeParams, response: (), serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubPullRequestMarkReady => "github/pullRequest/markReady" { params: GitHubPullRequestLifecycleParams, response: (), serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubPullRequestDisableAutoMerge => "github/pullRequest/disableAutoMerge" { params: GitHubPullRequestLifecycleParams, response: (), serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubCheckDetails => "github/check/details" { params: GitHubCheckDetailsParams, response: GitHubCheckDetailsResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubCheckLog => "github/check/log" { params: GitHubCheckParams, response: GitHubCheckLogResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubCheckRerun => "github/check/rerun" { params: GitHubCheckParams, response: (), serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubChecks => "github/checks" { params: GitHubChecksParams, response: GitHubChecksResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubPullRequestChecks => "github/pullRequest/checks" { params: GitHubPullRequestChecksParams, response: GitHubPullRequestChecksResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubLabelsList => "github/labels/list" { params: GitHubRepositoryParams, response: GitHubLabelsResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubLabelCreate => "github/label/create" { params: GitHubLabelParams, response: GitHubLabel, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubLabelUpdate => "github/label/update" { params: GitHubLabelParams, response: GitHubLabel, serialization: HostedRepositoryExclusive, cancellation: "operationId" => PreserveOutcome, },
    GitHubAssigneesList => "github/assignees/list" { params: GitHubRepositoryParams, response: GitHubAssigneesResult, serialization: HostedRepositorySharedRead, cancellation: "operationId", },
    GitHubCancel => "github/cancel" { params: GitHubCancelParams, response: GitHubCancelResult, serialization: None, },
    IssueReporterRead => "issueReporter/read" { params: EmptyParams, response: IssueReporterContext, serialization: None, },
    IssueReporterSearch => "issueReporter/search" { params: IssueReporterSearchParams, response: IssueReporterSearchResult, serialization: None, cancellation: "operationId", },
    IssueReporterSearchCancel => "issueReporter/search/cancel" { params: IssueReporterCancelParams, response: IssueReporterCancelResult, serialization: None, },
    IssueReporterSubmit => "issueReporter/submit" { params: IssueReporterSubmitParams, response: IssueReporterIssue, serialization: None, },
    GitInit => "git/init" { params: GitInitParams, response: GitRepositoriesResult, serialization: GlobalExclusive, },
    GitCatalog => "git/catalog" { params: GitRepositoryParams, response: GitCatalogResult, serialization: RepositoryExclusive, },
    GitCommand => "git/command" { params: GitCommandParams, response: GitCommandResult, serialization: RepositoryExclusive, },
    GitIndexDiff => "git/indexDiff" { params: GitChangeFileParams, response: GitIndexDiffResult, serialization: RepositoryExclusive, },
    GitIndexEdit => "git/indexEdit" { params: GitIndexEditParams, response: GitOperationResult, serialization: RepositoryExclusive, },
    GitRepositoryContexts => "git/repositoryContexts" {
        params: crate::protocol::git::GitRepositoryContextsParams,
        response: crate::protocol::git::GitRepositoryContextsResult,
        serialization: None,
    },
    GitSessionComparison => "git/sessionComparison" {
        params: crate::protocol::git::GitSessionComparisonParams,
        response: crate::protocol::git::GitSessionComparisonResult,
        serialization: None,
    },
    GitWorktreeChanges => "git/worktree/changes" {
        params: crate::protocol::git::GitWorktreeChangesParams,
        response: crate::protocol::git::GitWorktreeChangesResult,
        serialization: None,
    },
    GitRepositories => "git/repositories" {
        params: GitDiscoveryParams,
        response: GitRepositoriesResult,
        serialization: ConnectionExclusive("gitDiscovery"),
    },
    GitClone => "git/clone" {
        params: GitCloneParams,
        response: GitCloneResult,
        serialization: None,
    },
    GitCloneTo => "git/cloneTo" {
        params: GitCloneToParams,
        response: GitCloneResult,
        serialization: None,
        cancellation: "operationId",
    },
    GitCloneCancel => "git/cloneTo/cancel" {
        params: GitCloneCancelParams,
        response: GitCloneCancelResult,
        serialization: None,
    },
    // Stateful reads update status caches or graph cursors and use the Git operation lock too.
    // Admit them before execution so workers never queue behind another RPC holding that lock.
    GitTransport => "git/transport" { params: GitTransportParams, response: GitTransportResult, serialization: RepositoryExclusive, cancellation: "operationId", },
    GitTransportCancel => "git/transport/cancel" { params: GitCheckIgnoreCancelParams, response: GitCheckIgnoreCancelResult, serialization: None, },
    GitVersion => "git/version" { params: GitRepositoryParams, response: GitVersionResult, serialization: None, },
    GitPullPreflight => "git/pullPreflight" { params: GitRepositoryParams, response: GitPullPreflightResult, serialization: RepositoryExclusive, },
    GitBlame => "git/blame" { params: GitBlameParams, response: GitBlameResult, serialization: RepositoryExclusive, },
    GitFileHistory => "git/fileHistory" { params: GitFileHistoryParams, response: GitFileHistoryResult, serialization: RepositoryExclusive, },
    GitStatus => "git/status" {
        params: GitRepositoryParams,
        response: GitStatusResult,
        serialization: RepositoryExclusive,
    },
    GitStagedCommitPreview => "git/stagedCommitPreview" {
        params: GitRepositoryParams,
        response: GitStagedCommitPreviewResult,
        serialization: RepositoryExclusive,
    },
    // Ignore queries read the index and rules. Keep them ordered with repository writes.
    GitCheckIgnore => "git/checkIgnore" {
        params: GitCheckIgnoreParams,
        response: GitCheckIgnoreResult,
        serialization: RepositorySharedRead,
        cancellation: "operationId",
    },
    GitCheckIgnoreCancel => "git/checkIgnore/cancel" {
        params: GitCheckIgnoreCancelParams,
        response: GitCheckIgnoreCancelResult,
        serialization: None,
    },
    GitChangesSummary => "git/changesSummary" {
        params: GitRepositoryParams,
        response: GitChangesSummaryResult,
        serialization: RepositorySharedRead,
    },
    GitTextDiff => "git/textDiff" {
        params: GitTextDiffParams,
        response: GitTextDiffResult,
        serialization: RepositoryExclusive,
    },
    GitBranchList => "git/branch/list" {
        params: GitRepositoryParams,
        response: GitBranchListResult,
        serialization: RepositoryExclusive,
    },
    GitHistory => "git/history" {
        params: GitRepositoryParams,
        response: GitHistoryResult,
        serialization: RepositoryExclusive,
    },
    GitHistoryRefs => "git/history/refs" {
        params: GitRepositoryParams,
        response: GitHistoryRefsResult,
        serialization: RepositoryExclusive,
    },
    GitGraph => "git/graph" {
        params: GitGraphParams,
        response: GitGraphResult,
        serialization: RepositoryExclusive,
    },
    // Resolved history objects do not publish worktree/index state and must not
    // wait behind network operations such as fetch. The owner checks read access.
    GitCommitChanges => "git/commitChanges" {
        params: GitCommitChangesParams,
        response: GitCommitChangesResult,
        serialization: None,
    },
    GitCompareChanges => "git/compareChanges" {
        params: GitCompareChangesParams,
        response: GitCompareChangesResult,
        serialization: None,
    },
    GitCommitMessage => "git/commitMessage" {
        params: GitCommitChangesParams,
        response: GitCommitMessageResult,
        serialization: None,
    },
    GitCommitDetails => "git/commitDetails" {
        params: GitCommitChangesParams,
        response: GitCommitDetailsResult,
        serialization: None,
    },
    GitCommitFile => "git/commitFile" {
        params: GitCommitFileParams,
        response: GitCommitFileResult,
        serialization: None,
    },
    GitChangeFile => "git/changeFile" {
        params: GitChangeFileParams,
        response: GitChangeFileResult,
        serialization: RepositoryChangeFile,
    },
    GitChangeFiles => "git/changeFiles" {
        params: GitChangeFilesParams,
        response: GitChangeFilesResult,
        serialization: RepositoryExclusive,
    },
    GitConflictFile => "git/conflictFile" {
        params: GitConflictFileParams,
        response: GitConflictFileResult,
        serialization: RepositoryExclusive,
    },
    GitCompleteConflict => "git/completeConflict" {
        params: GitCompleteConflictParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    GitBranchSwitch => "git/branch/switch" {
        params: GitBranchSwitchParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    GitBranchCreate => "git/branch/create" {
        params: GitBranchCreateParams,
        response: GitBranchListResult,
        serialization: RepositoryExclusive,
    },
    GitBranchDelete => "git/branch/delete" {
        params: GitBranchDeleteParams,
        response: GitBranchListResult,
        serialization: RepositoryExclusive,
    },
    GitWorktreeCreate => "git/worktree/create" {
        params: GitWorktreeCreateParams,
        response: GitWorktreeCreateResult,
        serialization: RepositoryExclusive,
    },
    GitWorktreeDelete => "git/worktree/delete" {
        params: GitWorktreeDeleteParams,
        response: GitWorktreeListResult,
        serialization: RepositoryExclusive,
    },
    GitWorktreeList => "git/worktree/list" {
        params: GitWorktreeListParams,
        response: GitWorktreeListResult,
        serialization: RepositoryExclusive,
    },
    GitWorktreeWatch => "git/worktree/watch" {
        params: crate::protocol::git::GitWorktreeWatchParams,
        response: (),
        serialization: ConnectionExclusive("gitWorktreeWatch"),
    },
    GitWorktreeUnwatch => "git/worktree/unwatch" {
        params: crate::protocol::git::GitWorktreeUnwatchParams,
        response: (),
        serialization: ConnectionExclusive("gitWorktreeWatch"),
    },
    GitWorktreeResolve => "git/worktree/resolve" {
        params: GitWorktreeResolveParams,
        response: GitWorktreeResolveResult,
        serialization: RepositoryExclusive,
    },
    GitStage => "git/stage" {
        params: GitPathsParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    GitUnstage => "git/unstage" {
        params: GitPathsParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    GitAIContribution => "git/aiContribution" {
        params: GitAIContributionParams,
        response: GitAIContributionResult,
        serialization: RepositoryExclusive,
    },
    GitReviewRemoval => "git/reviewRemoval" {
        params: GitPathsParams,
        response: GitRemovalReviewResult,
        serialization: RepositoryExclusive,
    },
    GitRemoveFiles => "git/removeFiles" {
        params: GitRemoveFilesParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    GitDiscardWorktree => "git/discardWorktree" {
        params: GitPathsParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    GitCommit => "git/commit" {
        params: GitCommitParams,
        response: GitCommitResult,
        serialization: RepositoryExclusive,
    },
    GitFetch => "git/fetch" {
        params: GitFetchParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    GitPull => "git/pull" {
        params: GitPullParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    GitPush => "git/push" {
        params: GitRepositoryParams,
        response: GitOperationResult,
        serialization: RepositoryExclusive,
    },
    FileGlob => "file/search/glob" {
        params: FileGlobParams,
        response: FileGlobResult,
        serialization: None,
        cancellation: "operationId",
    },
    FileFuzzy => "file/search/fuzzy" {
        params: FileFuzzyParams,
        response: FileFuzzyResult,
        serialization: None,
        cancellation: "operationId",
    },
    FileFuzzyCancel => "file/search/fuzzy/cancel" {
        params: FileGlobCancelParams,
        response: (),
        serialization: None,
    },
    InputCompletions => "chat/input/completions" {
        params: InputCompletionsParams,
        response: InputCompletionsResult,
        serialization: None,
        cancellation: "operationId",
    },
    InputCompletionsCancel => "chat/input/completions/cancel" {
        params: FileGlobCancelParams,
        response: (),
        serialization: None,
    },
    FileGlobCancel => "file/search/glob/cancel" {
        params: FileGlobCancelParams,
        response: (),
        serialization: None,
    },
    ContentSearchStart => "grep/search/start" {
        params: ContentSearchStartParams,
        response: ContentSearchStartResult,
        serialization: None,
    },
    ContentSearchRead => "grep/search/read" {
        params: ContentSearchReadParams,
        response: ContentSearchReadResult,
        serialization: None,
    },
    ContentSearchCancel => "grep/search/cancel" {
        params: ContentSearchCancelParams,
        response: (),
        serialization: None,
    },
    GrepIndexStatus => "grep/index/status" {
        params: EmptyParams,
        response: GrepIndexStatusResult,
        serialization: GlobalSharedRead,
    },
    GrepIndexRebuild => "grep/index/rebuild" {
        params: EmptyParams,
        response: GrepIndexStatusResult,
        serialization: None,
    },
    GrepIndexDisableAndDelete => "grep/index/disableAndDelete" {
        params: GrepIndexDisableAndDeleteParams,
        response: GrepIndexDisableAndDeleteResult,
        serialization: GlobalExclusive,
    },
    TerminalProfileList => "terminal/profile/list" {
        params: TerminalProfileListParams,
        response: TerminalProfileListResult,
        serialization: GlobalSharedRead,
    },
    TerminalProfileResolve => "terminal/profile/resolve" {
        params: TerminalProfileResolveParams,
        response: TerminalProfileResolveResult,
        serialization: GlobalSharedRead,
    },
    TerminalEnvironmentRead => "terminal/environment/read" {
        params: TerminalEnvironmentReadParams,
        response: TerminalEnvironmentReadResult,
        serialization: GlobalSharedRead,
    },
    TerminalCreate => "terminal/create" {
        params: TerminalCreateParams,
        response: TerminalCreateResult,
        serialization: None,
    },
    TerminalCreateInSessionDirectory => "terminal/createInSessionDirectory" {
        params: TerminalCreateInSessionDirectoryParams,
        response: TerminalCreateResult,
        serialization: SessionExclusive,
    },
    TerminalDetach => "terminal/detach" {
        params: TerminalCloseParams,
        response: TerminalReconnectLease,
        serialization: None,
    },
    TerminalAttach => "terminal/attach" {
        params: TerminalAttachParams,
        response: TerminalAttachResult,
        serialization: None,
    },
    TerminalCommandSession => "terminal/commandSession" {
        params: TerminalCommandSessionParams,
        response: TerminalCommandSessionResult,
        serialization: None,
    },
    TerminalBackgroundShells => "terminal/backgroundShells" {
        params: TerminalBackgroundShellsParams,
        response: TerminalBackgroundShellsResult,
        serialization: None,
    },
    TerminalBackgroundShellStop => "terminal/backgroundShell/stop" {
        params: TerminalBackgroundShellStopParams,
        response: TerminalBackgroundShellStopResult,
        serialization: None,
    },
    TerminalWrite => "terminal/write" {
        params: TerminalWriteParams,
        response: (),
        serialization: None,
    },
    TerminalWriteBinary => "terminal/writeBinary" {
        params: TerminalWriteBinaryParams,
        response: (),
        serialization: None,
    },
    TerminalProcessInfo => "terminal/processInfo" {
        params: TerminalProcessInfoParams,
        response: TerminalProcessInfo,
        serialization: None,
    },
    TerminalSendSignal => "terminal/sendSignal" {
        params: TerminalSendSignalParams,
        response: (),
        serialization: None,
    },
    TerminalSetAutoReplies => "terminal/setAutoReplies" {
        params: TerminalSetAutoRepliesParams,
        response: (),
        serialization: None,
    },
    TerminalResize => "terminal/resize" {
        params: TerminalResizeParams,
        response: (),
        serialization: None,
    },
    TerminalRead => "terminal/read" {
        params: TerminalReadParams,
        response: TerminalReadResult,
        serialization: None,
    },
    TerminalClose => "terminal/close" {
        params: TerminalCloseParams,
        response: (),
        serialization: None,
    },
    TestingDiscover => "testing/discover" {
        params: TestingDiscoverParams,
        response: (),
        serialization: None,
    },
    TestingRun => "testing/run" {
        params: TestingRunParams,
        response: (),
        serialization: None,
    },
    TestingPrepareDebug => "testing/prepareDebug" {
        params: TestingPrepareDebugParams,
        response: (),
        serialization: None,
    },
    TestingRead => "testing/read" {
        params: TestingOperationParams,
        response: TestingSnapshot,
        serialization: None,
    },
    TestingCancel => "testing/cancel" {
        params: TestingOperationParams,
        response: TestingSnapshot,
        serialization: None,
    },
    TestingRelease => "testing/release" {
        params: TestingOperationParams,
        response: (),
        serialization: None,
    },
    DebugAdapterStart => "debug/adapter/start" {
        params: DebugAdapterStartParams,
        response: DebugAdapterStartResult,
        serialization: None,
    },
    DebugAdapterSend => "debug/adapter/send" {
        params: DebugAdapterSendParams,
        response: (),
        serialization: None,
    },
    DebugAdapterRead => "debug/adapter/read" {
        params: DebugAdapterReadParams,
        response: DebugAdapterReadResult,
        serialization: None,
    },
    DebugWorkspaceRead => "debug/workspace/read" {
        params: DebugWorkspaceReadParams,
        response: DebugWorkspaceResult,
        serialization: None,
    },
    DebugWorkspaceWrite => "debug/workspace/write" {
        params: DebugWorkspaceWriteParams,
        response: DebugWorkspaceResult,
        serialization: None,
    },
    DebugBreakpointsSet => "debug/session/breakpoints/set" {
        params: DebugBreakpointsSetParams,
        response: (),
        serialization: None,
    },
    DebugBreakpointsRead => "debug/session/breakpoints/read" {
        params: DebugAdapterCloseParams,
        response: DebugBreakpointsSnapshot,
        serialization: None,
    },
    DebugInspectionStart => "debug/session/inspection/start" {
        params: DebugInspectionStartParams,
        response: DebugInspectionStartResult,
        serialization: None,
    },
    DebugInspectionRead => "debug/session/inspection/read" {
        params: DebugInspectionReadParams,
        response: DebugInspectionResult,
        serialization: None,
    },
    DebugSessionPrepare => "debug/session/prepare" {
        params: DebugSessionPrepareParams,
        response: DebugSessionRelation,
        serialization: None,
    },
    DebugSessionReserve => "debug/session/reserve" {
        params: DebugSessionAdmission,
        response: DebugSessionRelation,
        serialization: None,
    },
    DebugSessionLifecycle => "debug/session/lifecycle" {
        params: DebugSessionLifecycleParams,
        response: DebugSessionRelation,
        serialization: None,
    },
    DebugConsole => "debug/session/console" {
        params: DebugConsoleParams,
        response: DebugConsoleSnapshot,
        serialization: None,
    },
    DebugSessionInitialize => "debug/session/initialize" {
        params: DebugSessionInitializeParams,
        response: (),
        serialization: None,
    },
    DebugExceptionsSet => "debug/session/exceptions/set" {
        params: DebugSessionConfigureParams,
        response: DebugExceptionsSetResult,
        serialization: None,
    },
    DebugSessionConfigure => "debug/session/configure" {
        params: DebugSessionConfigureParams,
        response: (),
        serialization: None,
    },
    DebugSessionRequest => "debug/session/request" {
        params: DebugSessionRequestParams,
        response: DebugSessionRequestResult,
        serialization: None,
    },
    DebugSessionResponse => "debug/session/response" {
        params: DebugSessionResponseParams,
        response: DebugSessionResponseResult,
        serialization: None,
    },
    DebugSessionInput => "debug/session/input" {
        params: DebugSessionInputParams,
        response: (),
        serialization: None,
    },
    DebugAdapterClose => "debug/adapter/close" {
        params: DebugAdapterCloseParams,
        response: (),
        serialization: None,
    },
}

/// Returns the canonical protocol metadata for an exact client method name.
pub fn client_method_definition(method: &str) -> Option<&'static ClientMethodDefinition> {
    CLIENT_METHODS
        .iter()
        .find(|definition| definition.method == method)
}

mod host_request_private {
    pub trait Sealed {}
}

/// A server-to-host request whose parameter and response types come from the protocol registry.
pub trait HostRequest: host_request_private::Sealed {
    const METHOD: HostMethod;
    type Params: serde::Serialize;
    type Response: serde::de::DeserializeOwned;
}

macro_rules! host_methods {
    (
        $(
            $variant:ident => $method:literal {
                params: $params:ty,
                response: $response:ty,
            }
        ),+ $(,)?
    ) => {
        #[derive(Clone, Copy, Debug, Eq, PartialEq)]
        pub enum HostMethod {
            $($variant,)+
        }

        pub mod host_requests {
            $(pub struct $variant;)+
        }

        $(
            impl host_request_private::Sealed for host_requests::$variant {}

            impl HostRequest for host_requests::$variant {
                const METHOD: HostMethod = HostMethod::$variant;
                type Params = $params;
                type Response = $response;
            }
        )+

        impl HostMethod {
            pub fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $method,)+
                }
            }
        }

        pub fn host_method(method: &str) -> Option<HostMethod> {
            match method {
                $($method => Some(HostMethod::$variant),)+
                _ => None,
            }
        }

        pub const HOST_METHODS: &[HostMethodDefinition] = &[
            $(
                HostMethodDefinition {
                    kind: HostMethod::$variant,
                    method: $method,
                    #[cfg(any(test, feature = "export"))]
                    params_type: <$params as TS>::name,
                    #[cfg(any(test, feature = "export"))]
                    result_type: <$response as TS>::name,
                },
            )+
        ];

        method_schema_type!(HostRequestSchema, "params", { $($method => $params,)+ });
        method_schema_type!(HostResultSchema, "result", { $($method => Box<$response>,)+ });
    };
}

host_methods! {
    IdeHostRequest => "ide/hostRequest" { params: crate::protocol::ide::IdeHostRequest, response: crate::protocol::ide::IdeHostResult, },
    ArtifactStorageRequest => "artifactStorage/request" { params: crate::protocol::artifact_catalog::ArtifactStorageRequestParams, response: crate::protocol::artifact_catalog::ArtifactStorageResult, },
    ArtifactStorageRelease => "artifactStorage/release" { params: crate::protocol::artifact_catalog::ArtifactReleaseWriteParams, response: (), },
    AppHostRequest => "app/request" { params: crate::protocol::app_tools::AppHostRequestParams, response: crate::protocol::app_tools::AppHostResult, },
    ExtensionClientRequest => "extensionClient/request" { params: ExtensionClientRequestParams, response: ExtensionClientResult, },
    TextDocumentList => "textDocument/list" { params: TextDocumentListParams, response: TextDocumentListResult, },
    HostResourceRead => "hostResource/read" { params: crate::protocol::host_resource::HostResourceReadParams, response: crate::protocol::host_resource::HostResourceReadResult, },
    HostResourceRelease => "hostResource/release" { params: crate::protocol::host_resource::HostResourceReleaseParams, response: (), },
    TextDocumentRead => "textDocument/read" { params: TextDocumentReadParams, response: TextDocumentReadResult, },
    TextDocumentReferences => "textDocument/references" { params: TextDocumentSymbolParams, response: TextDocumentReferencesResult, },
    TextDocumentPrepareRename => "textDocument/prepareRename" { params: TextDocumentPrepareRenameParams, response: TextDocumentPrepareRenameResult, },
    TextDocumentApplyRename => "textDocument/applyRename" { params: TextDocumentApplyRenameParams, response: TextDocumentApplyResult, },
    TextDocumentApply => "textDocument/apply" { params: TextDocumentApplyParams, response: TextDocumentApplyResult, },
    TextDocumentRelease => "textDocument/release" { params: TextDocumentReleaseParams, response: (), },
    BrowserList => "browser/list" { params: BrowserListParams, response: BrowserListResult, },
    BrowserCanvasList => "browser/canvases/list" { params: BrowserCanvasListParams, response: BrowserCanvasListResult, },
    BrowserCreate => "browser/create" {
        params: BrowserCreateParams,
        response: BrowserCreateResult,
    },
    BrowserSharingSet => "browser/sharing/set" {
        params: BrowserSharingSetParams,
        response: (),
    },
    BrowserObserve => "browser/observe" {
        params: BrowserObserveParams,
        response: BrowserObserveResult,
    },
    BrowserPerform => "browser/perform" {
        params: BrowserPerformParams,
        response: BrowserPerformResult,
    },
    BrowserClose => "browser/close" {
        params: BrowserCloseParams,
        response: (),
    },
}

macro_rules! server_notifications {
    (
        $(
            $variant:ident => $method:literal {
                params: $params:ty,
                $(storage: $storage:ident,)?
            }
        ),+ $(,)?
    ) => {
        #[derive(Clone, Copy, Debug, Eq, PartialEq)]
        pub enum ServerNotificationMethod {
            $($variant,)+
        }

        impl ServerNotificationMethod {
            pub fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $method,)+
                }
            }
        }

        pub fn server_notification_method(method: &str) -> Option<ServerNotificationMethod> {
            match method {
                $($method => Some(ServerNotificationMethod::$variant),)+
                _ => None,
            }
        }

        /// A typed App Server notification decoded from the external wire contract.
        ///
        /// Consumers should project only the capabilities they own and retain a fallback arm.
        /// Adding a protocol notification is intentionally exhaustive only inside this crate.
        #[non_exhaustive]
        #[derive(Clone, Debug, Eq, PartialEq)]
        pub enum ServerNotification {
            $(
                $variant(notification_storage_type!($params $(, $storage)?)),
            )+
            Unknown {
                method: String,
                params: serde_json::Value,
            },
        }

        /// Decodes one registered notification payload while preserving unknown methods.
        pub fn decode_server_notification(
            method: String,
            params: serde_json::Value,
        ) -> Result<ServerNotification, serde_json::Error> {
            match server_notification_method(&method) {
                $(
                    Some(ServerNotificationMethod::$variant) => {
                        serde_json::from_value::<$params>(params).map(|payload| {
                            ServerNotification::$variant(notification_storage!(
                                payload $(, $storage)?
                            ))
                        })
                    }
                )+
                None => Ok(ServerNotification::Unknown { method, params }),
            }
        }

        pub const SERVER_NOTIFICATIONS: &[ServerNotificationDefinition] = &[
            $(
                ServerNotificationDefinition {
                    kind: ServerNotificationMethod::$variant,
                    method: $method,
                    #[cfg(any(test, feature = "export"))]
                    params_type: <$params as TS>::name,
                },
            )+
        ];

        method_schema_type!(ServerNotificationSchema, "params", { $($method => $params,)+ });
    };
}

macro_rules! notification_storage_type {
    ($params:ty) => {
        $params
    };
    ($params:ty, boxed) => {
        Box<$params>
    };
}

macro_rules! notification_storage {
    ($payload:expr) => {
        $payload
    };
    ($payload:expr, boxed) => {
        Box::new($payload)
    };
}

server_notifications! {
    CancelHostRequest => "$/cancelRequest" { params: crate::protocol::common::HostRequestCancelParams, },
    TextDocumentTurnFinished => "textDocument/turnFinished" { params: TextDocumentTurnFinished, },
    TestingUpdated => "testing/updated" {
        params: TestingUpdate,
    },
    AccountLoginCompleted => "account/login/completed" {
        params: AccountLoginCompleted,
    },
    AccountUpdated => "account/updated" {
        params: AccountUpdated,
    },
    ProviderApiKeyChanged => "provider/apiKey/changed" {
        params: ProviderApiKeySetResult,
    },
    ProviderModelsUpdated => "provider/models/updated" {
        params: ProviderModelsUpdated,
    },
    ProviderSubscriptionReuseChanged => "provider/subscriptionReuse/changed" {
        params: ProviderSubscriptionReuse,
    },
    AgentRequest => "agent/request" {
        params: AgentRequestEnvelope,
    },
    AgentRequestWithdrawn => "agent/request/withdrawn" {
        params: AgentRequestWithdrawn,
    },
    SessionChanged => "session/changed" {
        params: SessionChanged,
    },
    SessionDeleted => "session/deleted" {
        params: SessionDeleted,
    },
    VoiceChanged => "voice/changed" { params: VoiceStatus, },
    VoiceDelegation => "voice/delegation" { params: VoiceDelegationRequest, },
    CallChanged => "call/changed" { params: CallStatus, },
    DictationTranscript => "dictation/transcript" { params: DictationTranscript, },
    DictationEnded => "dictation/ended" { params: DictationEnded, },
    DictationModelProgress => "dictation/model/progress" { params: DictationModelProgress, },
    DictationModelChanged => "dictation/model/changed" { params: DictationModelChanged, },
    RoomUpdate => "document/collaboration/update" {
        params: RoomUpdate,
    },
    RoomPresence => "document/collaboration/presence" {
        params: RoomPresenceSnapshot,
    },
    SessionThreadUpdate => "session/thread/update" {
        params: ThreadUpdateEnvelope,
        storage: boxed,
    },
    SessionThreadTranscriptTextAppend => "session/thread/transcript/textAppend" {
        params: ThreadTranscriptTextAppend,
    },
    SessionThreadTranscriptUpdate => "session/thread/transcript/update" {
        params: ThreadTranscriptUpdateEnvelope,
    },
    ThreadGoalUpdated => "thread/goal/updated" {
        params: ThreadGoalUpdatedNotification,
    },
    ThreadGoalCleared => "thread/goal/cleared" {
        params: ThreadGoalClearedNotification,
    },
    ConfigChanged => "config/changed" {
        params: ConfigChanged,
    },
    ProjectHooksChanged => "hook/project/changed" {
        params: EmptyParams,
    },
    ConnectorsChanged => "connector/changed" {
        params: ConnectorsChanged,
    },
    PluginsChanged => "plugin/changed" {
        params: PluginsChanged,
    },
    ExtensionsChanged => "extensions/changed" {
        params: ExtensionsChanged,
    },
    SkillsChanged => "skills/changed" {
        params: SkillsChanged,
    },
    ExtensionHostChanged => "extensionHost/changed" {
        params: ExtensionHostChanged,
    },
    ExtensionHostInvokeCompleted => "extensionHost/invoke/completed" {
        params: ExtensionHostInvokeCompleted,
    },
    GitStatusChanged => "git/statusChanged" {
        params: GitStatusChanged,
    },
    GitIgnoreChanged => "git/ignoreChanged" {
        params: GitIgnoreChanged,
    },
    GitRepositoriesChanged => "git/repositoriesChanged" {
        params: EmptyParams,
    },
    GitWorktreeChanged => "git/worktree/changed" {
        params: crate::protocol::git::GitWorktreeChanged,
    },
    TurnChangesChanged => "turnChanges/changed" {
        params: TurnChangesChanged,
    },
    ArtifactCatalogChanged => "artifactCatalog/changed" {
        params: ArtifactCatalogChanged,
    },
    ProjectChanged => "project/changed" {
        params: ProjectChanged,
    },
    LearningChanged => "learning/changed" { params: EmptyParams, },
    MemoryChanged => "memory/changed" {
        params: MemoryChanged,
    },
    // Invalidation after the connection's environment tool catalog has been replaced.
    // Clients reread their tool snapshots; this carries no catalog or tool state.
    AgentToolsChanged => "agent/tools/changed" { params: AgentToolsChangedParams, },
    QueueChanged => "queue/changed" { params: QueueChanged, },
    WorkflowChanged => "workflow/changed" { params: EmptyParams, },
    SymphonyChanged => "symphony/changed" { params: EmptyParams, },
    StorageChanged => "storage/changed" { params: EmptyParams, },
    AutomationChanged => "automation/changed" {
        params: EmptyParams,
    },
    FsChanged => "fs/changed" {
        params: FsChanged,
    },
    LanguageDirectoryDiagnostics => "language/diagnostics" {
        params: LanguageDiagnosticsNotification,
    },
    LanguageDiagnosticsRefresh => "language/diagnosticsRefresh" {
        params: LanguageDiagnosticsRefreshNotification,
    },
    LanguageServerCapabilities => "language/serverCapabilities" {
        params: LanguageServerCapabilitiesNotification,
    },
    LanguageServerMessage => "language/serverMessage" {
        params: LanguageServerMessageNotification,
    },
    LanguageServerProgress => "language/serverProgress" {
        params: LanguageServerProgressNotification,
    },
    LanguageServerState => "language/serverState" {
        params: LanguageServerStateNotification,
    },
}

macro_rules! typescript_bindings {
    ($($type:ty),+ $(,)?) => {
#[cfg(any(test, feature = "export"))]
        pub(crate) const TYPESCRIPT_BINDINGS: &[TypeScriptBinding] = &[
            $(
                TypeScriptBinding {
                    declaration: <$type as TS>::decl,
                    dependencies: <$type as TS>::dependencies,
                    identifier: <$type as TS>::ident,
                },
            )+
        ];
    };
}

typescript_bindings! {
    serde_json::Value,
    ash_protocol::TaskExecution,
    ash_protocol::WorkbenchWindow,
    ash_protocol::CommandInterpretation,
    ash_protocol::AgentConfiguration,
    ash_protocol::AgentRoleSelection,
    ash_protocol::InstructionText,
    ash_protocol::ModelInstructionSelection,
    ash_protocol::ModelInstructionMessages,
    ash_protocol::PersistentTurnBudget,
    ash_protocol::ModelRoutingMode,
    crate::protocol::issues::IssueConfigDto,
    crate::protocol::issues::IssueConfigureParams,
    crate::protocol::issues::IssueRepository,
    crate::protocol::issues::IssueSummary,
    crate::protocol::issues::IssueState,
    crate::protocol::issues::IssueListMode,
    crate::protocol::issues::IssueListParams,
    crate::protocol::issues::IssueListResult,
    crate::protocol::issues::IssueReadParams,
    crate::protocol::issues::IssueReadResult,
    crate::protocol::issues::IssueComment,
    crate::protocol::github::GitHubReviewDiffParams,
    crate::protocol::github::GitHubReviewDiffResult,
    crate::protocol::github::GitHubFileReadParams,
    crate::protocol::github::GitHubRepositoryTreeParams,
    crate::protocol::github::GitHubRepositoryTreeResult,
    crate::protocol::github::GitHubRepositoryTreeEntry,
    crate::protocol::github::GitHubRepositoryEntryKind,
    crate::protocol::github::GitHubRepositoryBlobParams,
    crate::protocol::github::GitHubRepositoryBlobResult,
    crate::protocol::github::GitHubFileContent,
    crate::protocol::github::GitHubReviewThreadsParams,
    crate::protocol::github::GitHubReviewThreadReadParams,
    crate::protocol::github::GitHubReviewThreadReplyParams,
    crate::protocol::github::GitHubReviewThreadResolveParams,
    crate::protocol::github::GitHubReviewComment,
    crate::protocol::github::GitHubReviewCommentsResult,
    crate::protocol::github::GitHubReviewThread,
    crate::protocol::github::GitHubReviewThreadsResult,
    crate::protocol::github::GitHubDiffSide,
    crate::protocol::github::GitHubReviewThreadState,
    crate::protocol::github::GitHubReviewCommentInput,
    crate::protocol::github::GitHubMergeMethod,
    crate::protocol::github::GitHubReviewEvent,
    crate::protocol::github::GitHubCancelStatus,
    crate::protocol::github::GitHubNotificationsParams,
    crate::protocol::github::GitHubNotificationReadParams,
    crate::protocol::github::GitHubNotificationsReadParams,
    crate::protocol::github::GitHubNotification,
    crate::protocol::github::GitHubNotificationsResult,
    crate::protocol::github::GitHubForkCreateParams,
    crate::protocol::github::GitHubForkResult,
    crate::protocol::github::GitHubNotificationFilter,
    crate::protocol::github::GitHubForkBranches,
    crate::protocol::github::GitHubAccount,
    crate::protocol::github::GitHubAccountsResult,
    crate::protocol::github::GitHubAccountConnectParams,
    crate::protocol::github::GitHubAccountListParams,
    crate::protocol::github::GitHubRepositoryVisibility,
    crate::protocol::github::GitHubShareReferenceKind,
    crate::protocol::github::GitHubShareTarget,
    crate::protocol::github::GitHubSandboxAction,
    crate::protocol::github::GitHubSandboxParams,
    crate::protocol::github::GitHubSandboxPort,
    crate::protocol::github::GitHubSandboxResult,
    crate::protocol::github::GitHubRepositorySearchParams,
    crate::protocol::github::GitHubRepositoryCreateParams,
    crate::protocol::github::GitHubRemoteRepository,
    crate::protocol::github::GitHubRepositorySearchResult,
    crate::protocol::github::GitHubRepositoryBranchesParams,
    crate::protocol::github::GitHubRepositoryBranch,
    crate::protocol::github::GitHubRepositoryBranchesResult,
    crate::protocol::github::GitHubBranchProtectionRule,
    crate::protocol::github::GitHubBranchProtectionResult,
    crate::protocol::github::GitHubSharePathKind,
    crate::protocol::github::GitHubShareLines,
    crate::protocol::github::GitHubShareLinkParams,
    crate::protocol::github::GitHubShareLinkResult,
    crate::protocol::github::GitHubManagedSettingsParams,
    crate::protocol::github::GitHubManagedSettingsReadMode,
    crate::protocol::github::GitHubManagedSettingsFailure,
    crate::protocol::github::GitHubManagedSettingsRefresh,
    crate::protocol::github::GitHubManagedSettingsResult,
    crate::protocol::github::GitHubPullRequestArtifactOrigin,
    crate::protocol::github::GitHubArtifactActionContext,
    crate::protocol::github::GitHubArtifactActionRecord,
    crate::protocol::github::GitHubPullRequestReference,
    crate::protocol::github::GitHubSessionPullRequestsParams,
    crate::protocol::github::GitHubIssueReference,
    crate::protocol::github::GitHubSessionIssuesParams,
    crate::protocol::github::GitHubSessionPullRequestParams,
    crate::protocol::github::GitHubSessionIssueParams,
    crate::protocol::github::GitHubSessionPullRequestsResult,
    crate::protocol::github::GitHubSessionIssuesResult,
    crate::protocol::github::GitHubReviewCommentEditParams,
    crate::protocol::github::GitHubReviewCommentDeleteParams,
    crate::protocol::github::GitHubReviewerChange,
    crate::protocol::github::GitHubReviewersChangeParams,
    crate::protocol::github::GitHubRequestedReviewers,
    crate::protocol::github::GitHubRepositoryParams,
    crate::protocol::github::GitHubNumberParams,
    crate::protocol::github::GitHubPageParams,
    crate::protocol::github::GitHubIssueListParams,
    crate::protocol::github::GitHubIssueListResult,
    crate::protocol::github::GitHubIssueCreateParams,
    crate::protocol::github::GitHubIssueUpdateParams,
    crate::protocol::github::GitHubIssue,
    crate::protocol::github::GitHubCommentListResult,
    crate::protocol::github::GitHubCommentCreateParams,
    crate::protocol::github::GitHubCommentUpdateParams,
    crate::protocol::github::GitHubCommentDeleteParams,
    crate::protocol::github::GitHubPullRequestListParams,
    crate::protocol::github::GitHubPullRequest,
    crate::protocol::github::GitHubPullRequestListResult,
    crate::protocol::github::GitHubPullRequestCreateParams,
    crate::protocol::github::GitHubPullRequestUpdateParams,
    crate::protocol::github::GitHubPullRequestFile,
    crate::protocol::github::GitHubPullRequestFilesResult,
    crate::protocol::github::GitHubPullRequestReview,
    crate::protocol::github::GitHubPullRequestReviewsResult,
    crate::protocol::github::GitHubPullRequestReviewParams,
    crate::protocol::github::GitHubPullRequestLifecycleParams,
    crate::protocol::github::GitHubPullRequestMergeParams,
    crate::protocol::github::GitHubMergeResult,
    crate::protocol::github::GitHubChecksParams,
    crate::protocol::github::GitHubCheckParams,
    crate::protocol::github::GitHubCheckDetailsParams,
    crate::protocol::github::GitHubCheckDetailsResult,
    crate::protocol::github::GitHubCheckAnnotation,
    crate::protocol::github::GitHubCheckLogResult,
    crate::protocol::github::GitHubCommitParams,
    crate::protocol::github::GitHubCommit,
    crate::protocol::github::GitHubCommitStatus,
    crate::protocol::github::GitHubCheckRun,
    crate::protocol::github::GitHubChecksResult,
    crate::protocol::github::GitHubPullRequestChecksParams,
    crate::protocol::github::GitHubPullRequestChecksResult,
    crate::protocol::github::GitHubPullRequestChecksStatus,
    crate::protocol::github::GitHubRepositoryResult,
    crate::protocol::github::GitHubLabel,
    crate::protocol::github::GitHubLabelsResult,
    crate::protocol::github::GitHubLabelParams,
    crate::protocol::github::GitHubAssigneesResult,
    crate::protocol::github::GitHubCancelParams,
    crate::protocol::github::GitHubCancelResult,

    crate::protocol::issue_reporter::IssueReporterContext,
    crate::protocol::issue_reporter::IssueReporterSearchParams,
    crate::protocol::issue_reporter::IssueReporterSearchResult,
    crate::protocol::issue_reporter::IssueReporterIssue,
    crate::protocol::issue_reporter::IssueReporterSubmitParams,
    crate::protocol::issue_reporter::IssueReporterCancelParams,
    crate::protocol::issue_reporter::IssueReporterCancelResult,
    crate::protocol::issue_reporter::IssueReporterCancelStatus,
    AccountDto,
    BackupContentDto,
    BackupDiscardParams,
    BackupListParams,
    BackupListPageParams,
    BackupListPageResult,
    BackupReadParams,
    BackupReadResult,
    BackupListResult,
    BackupRecordDto,
    BackupWorkspaceDto,
    BackupWorkspacesParams,
    BackupWorkspacesResult,
    BackupWriteParams,
    BackupMoveParams,
    BackupMoveResult,
    BackupRevisionDto,
    ArtifactSourceDto,
    ArtifactArchiveParams,
    ArtifactArchiveResult,
    ArtifactArchivePart,
    CanvasGrantParams,
    CanvasGrantTarget,
    CanvasLibraryChange,
    CanvasAssetSource,
    CanvasGrantAsset,
    ArtifactClaimWriteParams,
    ArtifactClaimWriteResult,
    crate::protocol::artifact_catalog::ArtifactStorageAction,
    crate::protocol::artifact_catalog::ArtifactStorageRequestParams,
    crate::protocol::artifact_catalog::ArtifactStorageResult,
    ArtifactReleaseWriteParams,
    ArtifactRegistrationDto,
    ArtifactResourceDto,
    ArtifactCatalogRegisterParams,
    ArtifactCatalogRemoveDocumentParams,
    ArtifactCatalogRegisterResult,
    ArtifactCatalogRemoveDocumentResult,
    ArtifactCatalogListParams,
    ArtifactCatalogListResult,
    ArtifactCatalogChanged,
    AccountLoginCancelParams,
    AccountLoginCancelResult,
    AccountLoginCancelStatusDto,
    AccountLoginCompleted,
    AccountLoginCompletionStatusDto,
    AccountLoginFailureDto,
    AccountLoginMethodDto,
    GitHubAccessDto,
    AccountLoginStartParams,
    AccountLoginStartResult,
    AccountLogoutResult,
    AccountLogoutParams,
    AccountLogoutStatusDto,
    AccountReadResult,
    AccountRateLimitsReadParams,
    AccountRateLimitsReadResult,
    AccountXaiUsageDto,
    AccountRateLimitDto,
    AccountRateLimitWindowDto,
    AccountCreditBalanceDto,
    AccountStatusDto,
    AccountUpdated,
    ThreadId,
    SessionId,
    CommandId,
    RequestId,
    StreamInstanceId,
    ItemId,
    ToolCallId,
    ToolName,
    DirId,
    EnvironmentId,
    ProjectId,
    TeamId,
    TeamRunId,
    ConnectorAccountDto,
    ConnectorAvailableActionDto,
    ConnectorOAuthMethodDto,
    ConnectorConnectionStateDto,
    ConnectorDto,
    ConnectorPackageIssueDto,
    ConnectorListResult,
    ConnectorSecretDto,
    ConnectorApiTokenConnectParams,
    ConnectorOAuthStartParams,
    ConnectorOAuthStartResult,
    ConnectorOAuthCompleteParams,
    ConnectorOAuthCancelParams,
    ConnectorDeviceOAuthStartParams,
    ConnectorDeviceOAuthStartResult,
    ConnectorDeviceOAuthPollParams,
    ConnectorDeviceOAuthPollResult,
    ConnectorOAuthRefreshParams,
    ConnectorDisconnectParams,
    ConnectorSetEnabledParams,
    ConnectorCommandDispositionDto,
    ConnectorCommandResultDto,
    ConnectorCredentialCleanupDto,
    ConnectorCredentialCleanupParams,
    ConnectorDisconnectResultDto,
    ConnectorsChanged,
    McpSecretDto,
    McpOAuthStartParams,
    ToolResourceOpenParams,
    ToolResourceOpenResult,
    ToolResourceEncoding,
    ToolAppResourceOpenParams,
    ToolAppCallParams,
    ToolAppListParams,
    ToolAppListResult,
    ToolAppCallResult,
    ToolResourceCancelParams,
    McpOAuthStartResult,
    McpOAuthCompleteParams,
    McpOAuthCancelParams,
    McpOAuthMutationParams,
    McpOAuthMutationResult,
    McpServerRuntimeIntentDto,
    McpServerRuntimeIntentParams,
    McpServerRuntimeIntentResult,
    McpServerRuntimeStateDto,
    McpServerStatusDto,
    McpServerStatusResult,
    McpChatProviderParams,
    McpChatProviderResult,
    SessionMcpServersParams,
    SessionMcpServerEnablementParams,
    SessionMcpServersResult,
    ExtensionsPackageRefDto,
    ExtensionsArtifactHandleDto,
    ExtensionsCapabilityRefDto,
    ExtensionsResourceRefDto,
    ExtensionsCapabilityKindDto,
    ExtensionsCapabilityDescriptorDto,
    ExtensionsAvailableCapabilityDto,
    ExtensionsPackageSummaryDto,
    ExtensionsSearchParams,
    ExtensionsSearchResult,
    ExtensionsRecommendationEnvironmentResult,
    ExtensionsRecommendationPlatformDto,
    ExtensionsLookupParams,
    ExtensionsSearchPageParams,
    ExtensionsSearchPageResult,
    ExtensionsSourcesResult,
    ExtensionsUpdatesResult,
    ExtensionsSetUpdatePolicyParams,
    ExtensionsUpdatePolicyDto,
    ExtensionsAvailableUpdateDto,
    ExtensionsSourceDto,
    ExtensionRegistryKindDto,
    ExtensionsAddSourceParams,
    ExtensionsSetSourceEnabledParams,
    ExtensionsGetParams,
    ExtensionsIconParams,
    ExtensionsDeveloperDto,
    ExtensionsPackageDetailsDto,
    ExtensionsPackageSourceDto,
    ExtensionsUiTargetDto,
    ExtensionsUpstreamRegistryDto,
    ExtensionsUpstreamReferenceDto,
    ExtensionsDownloadParams,
    ExtensionsInstallParams,
    ExtensionsUpdateParams,
    ExtensionsInstallationStateDto,
    ExtensionsInstalledPackageDto,
    ExtensionsListInstalledResult,
    ExtensionsEditorExtensionPolicyActionDto,
    ExtensionsEditorExtensionPolicyParams,
    ExtensionsEditorExtensionPolicyDto,
    ExtensionsEditorExecutionKindDto,
    ExtensionsEditorExtensionsResult,
    ExtensionsBuiltInProviderDto,
    ExtensionsBuiltInProviderEnablementParams,
    ExtensionsBuiltInProvidersResult,
    ExtensionsToolDetailsParams,
    ExtensionsToolDetailsResult,
    ExtensionsToolPermission,
    ExtensionsSetToolPermissionParams,
    ExtensionsProviderToolDto,
    ExtensionsChanged,
    ExtensionsUninstallModeDto,
    ExtensionsUninstallParams,
    ExtensionsAcquireCapabilityParams,
    ExtensionsCapabilityLeaseDto,
    ExtensionsActivationSpecDto,
    ExtensionsSkillActivationSpecDto,
    ExtensionsThemeActivationSpecDto,
    ExtensionsMcpActivationSpecDto,
    ExtensionsMcpPreviewDto,
    ExtensionsMcpTransportDto,
    ExtensionsConnectorActivationSpecDto,
    ExtensionsLanguageActivationSpecDto,
    ExtensionsLocalizationActivationSpecDto,
    ExtensionsExecutableRuntimeDto,
    ExtensionsExecutableActivationSpecDto,
    ExtensionsAcquiredCapabilityDto,
    ExtensionsReleaseCapabilityParams,
    ExtensionsOpenResourceParams,
    ExtensionsResourceContentDto,
    PluginMcpServerDto,
    PluginPackageDto,
    PluginPermissionDto,
    PluginDirectoryAccessDto,
    PluginExportArchiveParams,
    PluginExportArchiveResult,
    PluginInstallArchiveParams,
    PluginInstallArchiveResult,
    PluginInstallLocalParams,
    PluginInstallLocalResult,
    PluginListResult,
    PluginPackageCommandParams,
    PluginCommandDispositionDto,
    PluginCommandResultDto,
    PluginsChanged,
    TurnId,
    DelegationId,
    AgentJoinId,
    AgentMessageId,
    SchemaHash,
    ClientInfo,
    AgentInteractionCapability,
    BrowserCapability,
    BrowserTcpParams,
    BrowserFaviconCancelParams,
    BrowserFaviconReadParams,
    BrowserFaviconReadResult,
    BrowserTcpOpenParams,
    BrowserTcpWriteParams,
    BrowserTcpReadResult,
    BrowserTcpWriteResult,
    BrowserConfigureParams,
    BrowserCdpOperationDto,
    DirectoryGrantsHostCapability,
    BrowserBinaryPayload,
    BrowserCloseParams,
    BrowserListParams,
    BrowserListResult,
    BrowserPageSummary,
    BrowserCreateParams,
    BrowserCanvasPresentation,
    BrowserCanvasDefinition,
    BrowserCanvasDefinitionId,
    BrowserCanvasListParams,
    BrowserCanvasListResult,
    BrowserNetworkAuthorizeParams,
    BrowserNetworkAuthorizeResult,
    BrowserSharingSetParams,
    BrowserCreateResult,
    BrowserElementTargetDto,
    BrowserObserveParams,
    BrowserObserveResult,
    BrowserPerformActionDto,
    BrowserPerformParams,
    BrowserUploadFile,
    BrowserPerformResult,
    BrowserTextInputTargetDto,
    ClientCapabilities,
    crate::protocol::common::HostRequestCancelParams,
    crate::protocol::ide::IdeWindow,
    crate::protocol::ide::IdeOrigin,
    crate::protocol::ide::IdeRequest,
    crate::protocol::ide::IdeResult,
    crate::protocol::ide::IdeContext,
    crate::protocol::ide::IdeActiveFile,
    crate::protocol::ide::IdeSelection,
    crate::protocol::ide::IdeHostRequest,
    crate::protocol::ide::IdeHostResult,
    crate::protocol::app_tools::AppToolsCapability,
    crate::protocol::app_tools::AppHostRequestParams,
    crate::protocol::app_tools::AppHostOperation,
    crate::protocol::app_tools::AshExtensionTarget,
    crate::protocol::app_tools::AshExtensionTemplate,
    crate::protocol::app_tools::ArtifactCanvasEdit,
    crate::protocol::app_tools::ArtifactCanvasBounds,
    crate::protocol::app_tools::ArtifactCanvasFields,
    crate::protocol::app_tools::ArtifactCanvasKeyframe,
    crate::protocol::app_tools::ArtifactCanvasShape,
    crate::protocol::app_tools::ArtifactDesignMeasurement,
    crate::protocol::app_tools::ArtifactDesignProperty,
    crate::protocol::app_tools::ArtifactInteractionAction,
    crate::protocol::app_tools::ArtifactInteractionTransition,
    crate::protocol::app_tools::ArtifactInteractionTrigger,
    crate::protocol::app_tools::ArtifactDataEdit,
    crate::protocol::app_tools::ArtifactDataQuery,
    crate::protocol::app_tools::ArtifactDataWidget,
    crate::protocol::app_tools::ArtifactDataFilter,
    crate::protocol::app_tools::ArtifactCalculation,
    crate::protocol::app_tools::ArtifactTimeGrain,
    crate::protocol::app_tools::ArtifactComparison,
    crate::protocol::app_tools::ArtifactSort,
    crate::protocol::app_tools::ArtifactArithmetic,
    crate::protocol::app_tools::ArtifactVisualType,
    crate::protocol::app_tools::ArtifactAggregation,
    crate::protocol::app_tools::ArtifactDocumentEdit,
    crate::protocol::app_tools::ArtifactInitialContent,
    crate::protocol::app_tools::ArtifactHostResult,
    ash_protocol::ArtifactIntent,
    ash_protocol::ArtifactKind,
    ash_protocol::ArtifactOrigin,
    ash_protocol::RequestedToolScope,
    crate::protocol::app_tools::ArtifactSheetEdit,
    crate::protocol::app_tools::ArtifactSheetPage,
    crate::protocol::app_tools::ArtifactSheetRead,
    crate::protocol::app_tools::ArtifactSlideEasing,
    crate::protocol::app_tools::ArtifactSlideExitAction,
    crate::protocol::app_tools::ArtifactSlideExitEffect,
    crate::protocol::app_tools::ModelComparisonWorkspaceMode,
    crate::protocol::app_tools::ModelComparisonSelection,
    crate::protocol::app_tools::AppHostResult,
    TextDocumentsCapability,
    ExtensionClientOperation,
    ExtensionQuickPickItem,
    ExtensionProgressOptions,
    external_ext_protocol::services::CoreServiceRequest,
    external_ext_protocol::services::CoreServiceResponse,
    external_ext_protocol::services::CoreHttpMethod,
    ExtensionStatusBarEntry,
    ExtensionCommandMenu,
    ExtensionStatusBarAlignment,
    ExtensionStatusBarCommand,
    ExtensionDiagnostic,
    ExtensionDiagnosticEntry,
    ExtensionDiagnosticSeverity,
    ExtensionClientRequestParams,
    ExtensionClientResult,
    ExtensionHostInitialization,
    ExtensionLocalization,
    ExtensionWorkspaceFolder,
    ExtensionConfigurationTarget,
    ExtensionDebugSessionOptions,
    ExtensionDocumentEdit,
    ExtensionDocumentSnapshot,
    ExtensionMessageSeverity,
    ExtensionTextEdit,
    ExtensionTextPosition,
    TextDocumentListParams,
    TextDocumentListResult,
    TextDocumentContentDto,
    crate::protocol::host_resource::HostResourceRef,
    crate::protocol::host_resource::HostResourceReadParams,
    crate::protocol::host_resource::HostResourceReadResult,
    crate::protocol::host_resource::HostResourceReleaseParams,
    TextDocumentReadParams,
    crate::protocol::text_document::TextDocumentReadMode,
    TextDocumentReadResult,
    TextDocumentSymbolParams,
    TextDocumentReferencesResult,
    TextDocumentPrepareRenameParams,
    TextDocumentPrepareRenameResult,
    TextDocumentApplyRenameParams,
    TextDocumentConfirmRenameParams,
    TextDocumentApplyParams,
    TextDocumentTurnFinished,
    TextDocumentTurnOutcome,
    TextDocumentApplyResult,
    TextDocumentChangeDto,
    TextDocumentReleaseParams,
    ServerInfo,
    ServerOperatingSystem,
    SpeechInstructionKind,
    SpeechInstructionsReadParams,
    SpeechInstructionsDocument,
    SpeechInstructionsWriteParams,
    SpeechInstructionsWriteResult,
    StorageOverview,
    StorageOverviewParams,
    StorageWorktrees,
    ManagedWorktreeDto,
    StorageRetainedDirectoriesParams,
    StorageRetainedDirectories,
    RetainedDirectory,
    DirectoryRetentionReason,
    StorageDiscardDirectoryParams,
    StorageWorktreeConfigureParams,
    WorktreePreferencesDto,
    StorageWorktree,
    StorageWorktreeCleanupParams,
    VoiceStartParams,
    VoiceHistoryQuery,
    VoiceHistoryCoverage,
    VoiceHistoryEntry,
    VoiceHistoryFilter,
    VoiceHistoryPage,
    VoiceInputControl,
    VoiceInputMode,
    VoiceInputParams,
    VoiceStartCancelParams,
    VoiceResourceParams,
    VoiceControlParams,
    VoiceRejectDelegationParams,
    VoiceStatus,
    VoiceOptions,
    VoiceConnectionChoice,
    VoiceModelChoice,
    VoiceDelegationRequest,
    VoiceTaskLabels,
    VoiceConnectionState,
    CallStartParams,
    CallResourceParams,
    CallControlParams,
    CallInviteParams,
    CallDocumentParams,
    CallDocument,
    CallDocumentChange,
    CallEndParams,
    CallInvitation,
    CallMemberParams,
    CallRoleParams,
    CallStatus,
    DictationResourceParams,
    DictationStartParams,
    DictationAudioParams,
    DictationOptions,
    DictationCleanupParams,
    DictationCleanupResult,
    DictationOptionsParams,
    DictationInputDevice,
    DictationBackend,
    DictationAudioInput,
    DictationCloudProvider,
    DictationTranscript,
    DictationEnded,
    DictationStopResult,
    DictationModelParams,
    DictationModelStatus,
    DictationModelOperation,
    DictationModelStartParams,
    DictationModelStage,
    DictationModelProgress,
    DictationModelChanged,
    DictationModelList,
    CallScreenSource,
    CallScreenSources,
    CallScreenChannel,
    CallScreenFrame,
    CallScreenFrames,
    ScreenTarget,
    CallDeployment,
    CallConnection,
    CallControl,
    CallParticipant,
    CallRole,
    CallSnapshot,
    CallMember,
    Channel,
    ChannelRole,
    ChannelMember,
    ChannelSnapshot,
    ChannelChange,
    ChannelConnectParams,
    ChannelConnection,
    ChannelEditParams,
    ChannelInviteParams,
    ChannelInvitation,
    MeetingAction,
    MeetingGap,
    MeetingNoteKind,
    MeetingNote,
    MeetingMinutes,
    MeetingMinutesLanguage,
    MeetingMinutesOptions,
    MeetingMinutesTemplate,
    MeetingSummaryParams,
    MeetingQuestionParams,
    LocalMeetingSummaryParams,
    LocalMeetingQuestionParams,
    MeetingAnswer,
    MeetingAssignment,
    MeetingAssignments,
    MeetingAssignmentChange,
    MeetingAssignmentParams,
    MeetingState,
    MeetingParams,
    MeetingHistoryParams,
    MeetingSegment,
    MeetingInfo,
    MeetingPermission,
    MeetingPermissions,
    MeetingPurpose,
    MeetingPage,
    ChannelMessagesParams,
    ChannelMessageAction,
    ChannelMessage,
    ChannelMessagePage,
    ChannelResourceParams,
    ChannelResourceAccess,
    MediaState,
    RoomOpenParams,
    RoomStatus,
    RoomStatusParams,
    RoomSnapshot,
    RoomOpenResult,
    RoomPresence,
    RoomPresenceParams,
    RoomPresenceReadParams,
    RoomPresenceSnapshot,
    RoomUpdate,
    RoomSubmitParams,
    RoomSubmitResult,
    ModelRefDto,
    TaskModelSelectionDto,
    ApprovalReviewModelSelectionDto,
    GrepBackendDto,
    GitAutoFetchModeDto,
    GitConfigDto,
    ModelContextConfigDto,
    CustomProviderConfigDto,
    CustomProviderProtocolDto,
    ProviderConfigDto,
    McpCredentialBindingDto,
    McpServerEnablementDto,
    McpTransportDto,
    McpServerConfigDto,
    SkillSourceEnablementDto,
    SkillSourceConfigDto,
    PluginRequestEnablementDto,
    PluginRequestDto,
    HookEventDto,
    HookEnablementDto,
    HookMatcherDto,
    AgentToolsListParams,
    AgentToolsUpdateParams,
    AgentToolState,
    AgentToolOperation,
    AgentToolInfo,
    AgentToolsResult,
    ash_protocol::HookRecipe,
    ash_protocol::ToolRuntime,
    HookActionDto,
    HookConfigDto,
    ash_protocol::BuiltinHook,
    ash_protocol::ClaudePreToolUseHook,
    LanguageServerModeDto,
    LanguageServerConfigDto,
    FrontendConfigDto,
    ConfigReadResult,
    ExecutionConfigDto,
    CommandFileAccessDto,
    CommandNetworkAccessDto,
    TraceConfigDto,
    TraceRecordingStateDto,
    TimeContextConfigDto,
    TimeContext,
    TimeContextMode,
    TimeZoneOrigin,
    ConfigChanged,
    ConfigCommandDispositionDto,
    ConfigCommandResult,
    ConfigUpdateParams,
    ExecPolicyActionKindDto,
    ExecPolicyTokenDto,
    ExecPolicyHostMatcherDto,
    ExecPolicyScopeMatcherDto,
    ExecPolicySelectorDto,
    ExecPolicyEffectDto,
    ExecPolicyRuleDto,
    ExecPolicyRuleUpsertParams,
    ExecPolicyRuleRemoveParams,
    ToolSearchModeDto,
    ToolSearchEmbeddingStatusDto,
    ToolSearchConfigDto,
    SettingsSearchDocument,
    SettingsSearchParams,
    SettingsSearchResult,
    ToolSearchConfigureParams,
    CommitMessageAuthorizeParams,
    CommitMessageRevokeParams,
    LanguageServerConfigureParams,
    LanguageServerRemoveParams,
    LanguageServerSetEnabledParams,
    LanguageServerEnablementScope,
    ProviderConfigureParams,
    ProviderRemoveParams,
    McpServerUpsertParams,
    McpServerRemoveParams,
    McpServerSetEnablementParams,
    SkillSourceAddParams,
    SkillSourceRemoveParams,
    SkillSourceSetEnablementParams,
    PluginRequestUpsertParams,
    PluginRequestRemoveParams,
    PluginRequestSetEnablementParams,
    HookListParams,
    HookListResult,
    HookSourceDto,
    HookUpsertParams,
    HookRemoveParams,
    HookSetEnablementParams,
    crate::protocol::config::HookEnablementTarget,
    ProjectHookSetEnablementParams,
    HookEventSetEnablementParams,
    ProjectHookEventSetEnablementParams,
    SkillName,
    SkillSourceId,
    SkillId,
    ContentDigest,
    DelegatedTask,
    AgentDefinitionSelectionReason,
    FrozenAgentDefinitionRef,
    AgentRoleSource,
    AgentRoleEntry,
    AgentRoleListResult,
    AgentRoleCatalogResult,
    AgentRoleUserCreateParams,
    AgentRoleUserUpdateParams,
    AgentRoleUserDeleteParams,
    crate::protocol::agent::AgentRoleDefinition,
    crate::protocol::agent::AgentRoleLaunch,
    AgentCapabilitiesReadResult,
    AgentToolsChangedParams,
    AgentToolsReadParams,
    crate::protocol::agent::AgentToolsTurnContext,
    AgentToolsReadResult,
    crate::protocol::agent::SandboxPolicyDto,
    crate::protocol::agent::SandboxHostReadDto,
    ash_protocol::SandboxMode,
    SandboxDiagnosticDto,
    SandboxNetworkModeDto,
    SandboxReadinessDto,
    AgentToolCapabilityDto,
    AgentToolSourceGroupDto,
    ToolAuthorityDto,
    ToolExposureDto,
    ToolSourceDto,
    AgentRoleSnapshot,
    AgentTreeExecutionStatus,
    AgentTreeWaitingReason,
    AgentTreeNodeProjection,
    AgentTreeProjection,
    AgentContextSource,
    AgentContextContent,
    AgentMaterializedContext,
    ForkedAgentContext,
    AgentContextMode,
    DelegatedPolicyCeiling,
    AgentCapabilityScope,
    ContextSeedDigest,
    AgentContextSeed,
    ThreadSequenceRange,
    DelegationResultStatus,
    DelegationArtifactRef,
    DelegationResultDigest,
    DelegationResult,
    AgentMessageProvenance,
    AgentMessageContent,
    AgentMessage,
    AgentJoinPolicy,
    AgentJoinStatus,
    AgentJoin,
    SkillVersionSelector,
    SkillRef,
    ApprovalEnvironmentScope,
    ApprovalEnvironmentReadParams,
    ApprovalEnvironmentReadResult,
    ApprovalEnvironmentScanResult,
    ApprovalEnvironmentScanParams,
    ApprovalEnvironmentSaveParams,
    ApprovalEnvironmentCancelParams,
    EnvironmentProfile,
    EnvironmentDraft,
    EnvironmentEntry,
    EnvironmentSource,
    CommandSource,
    CommandEvidence,
    HistoryScanOptions,
    HistoryCoverage,
    EntryInput,
    EntryKind,
    SourceKind,
    ScanOptions,
    SkillActivationReason,
    FrozenSkillActivation,
    SkillCatalogReloadDto,
    SkillEnablementDto,
    SkillSourceKindDto,
    SkillCompatibilityDto,
    SkillDto,
    SkillDiagnosticCodeDto,
    SkillDiagnosticDto,
    InstructionImportPreviewParams,
    InstructionImportPreviewResult,
    InstructionImportParams,
    InstructionImportResult,
    InstructionImportItem,
    InstructionImportStatus,
    InstructionImportSource,
    InstructionListParams,
    InstructionListResult,
    InstructionDto,
    InstructionDiagnosticDto,
    InstructionScopeDto,
    InstructionLoadDto,
    SkillListParams,
    SkillListResult,
    SkillResourceKindDto,
    SkillResourceOpenParams,
    SkillResourceOpenResult,
    SkillSetEnablementParams,
    SkillsChanged,
    ExtensionCatalogReloadDto,
    ExtensionSourceKindDto,
    ExtensionDiagnosticCodeDto,
    ExtensionDto,
    ExtensionRendererClientDto,
    ExtensionRuntimeBindingDto,
    ExtensionDiagnosticDto,
    ExtensionListParams,
    ExtensionListResult,
    ExtensionResourceOpenParams,
    ExtensionResourceOpenResult,
    ExtensionColorThemeReadResult,
    ExtensionColorThemeSourceDto,
    ExtensionHostReconcileModeDto,
    ExtensionHostReconcileParams,
    ExtensionHostStartParams,
    ExtensionHostActivateParams,
    ExtensionHostActivationEventDto,
    ExtensionHostDebugActivationPhaseDto,
    ExtensionHostActivationDto,
    ExtensionHostCommandContributionDto,
    ExtensionHostSnapshotDto,
    ExtensionHostExtensionDto,
    ExtensionHostLifecycleDto,
    ExtensionHostOutputEventDto,
    ExtensionHostOutputOperationDto,
    ExtensionHostOutputChannelKindDto,
    ExtensionHostOutputSeverityDto,
    ExtensionHostFailureCodeDto,
    ExtensionHostFailureDto,
    ExtensionHostRegistrationDescriptorDto,
    ExtensionHostRegistrationKindDto,
    ExtensionHostExternalUriSchemeDto,
    ExtensionHostLanguageProviderOperationDto,
    ExtensionHostInvokeStartParams,
    ExtensionHostInvokeStartResult,
    ExtensionHostInvokeCompleted,
    ExtensionHostInvokeReadParams,
    ExtensionHostInvokeReadResult,
    ExtensionHostInvokeCancelParams,
    ExtensionHostInvokeCancelResult,
    ExtensionHostInvokeCancelDispositionDto,
    ExtensionHostCancellationReasonDto,
    ExtensionHostChanged,
    SlashCommandArgumentModeDto,
    SlashCommandDefinition,
    ProtocolVersion,
    CapabilityContract,
    ServerCapabilities,
    crate::protocol::input_completions::InputCompletionsCapability,
    crate::protocol::input_completions::InputCompletionsParams,
    crate::protocol::input_completions::InputCompletionsResult,
    crate::protocol::input_completions::InputCompletionValue,
    crate::protocol::input_completions::InputCompletionItem,
    InitializeParams,
    InitializeResult,
    TransportHelloResult,
    DirGrantDto,
    EnvDirDto,
    EnvDirReadParams,
    EnvDirSetEntry,
    EnvDirsSetParams,
    EnvDirsSetResult,
    SessionDirSelector,
    SessionDirDto,
    DirContributionsDto,
    SessionDirListParams,
    SessionDirListResult,
    SessionDirAddParams,
    SessionDirRemoveParams,
    SessionDirMutationDto,
    SessionDirAddResult,
    SessionDirMoveParams,
    SessionDirMoveResult,
    SessionDirMutationResult,
    PermissionDto,
    SessionDirectoryGrantSetParams,
    DirectoryGrantsReadParams,
    DirectoryGrantsReadResult,
    DirectoryGrantsEntryDto,
    DirectoryGrantsListResult,
    DirectoryGrantsSetParams,
    DirectoryGrantsForgetParams,
    SessionStatus,
    SessionSource,
    SessionAccess,
    SessionManagerStatus,
    SessionManagerActivity,
    SessionManagerInfo,
    ash_protocol::SessionReadyResult,
    ThreadOrigin,
    SideChatPresentation,
    SessionThread,
    Session,
    SessionExecutionTarget,
    ApprovalMode,
    SessionCreateParams,
    ComparisonForkParams,
    SessionEnvironmentVariables,
    SessionWorktreeStart,
    SessionEnvironmentProfileReadParams,
    SessionEnvironmentProfileReadResult,
    SessionEnvironmentProfileSaveParams,
    SessionRuntimeParams,
    SessionRuntimeCancelParams,
    SessionRuntimeResult,
    SessionRuntimeRequest,
    SessionReadParams,
    ActivityTitleParams,
    ActivityTitleResult,
    WireLogParams,
    WireLogReadParams,
    WireLogPage,
    WireLogDirection,
    WireLogFrameKind,
    WireLogFrame,
    SessionTraceReadParams,
    SessionTraceReadResult,
    AgentHostDebugLogsResult,
    AgentHostDebugLogsParams,
    AgentHostDebugLogFile,
    SessionTraceDiagnosticsReadParams,
    SessionTraceDiagnosticsReadResult,
    SessionTracePayloadReadParams,
    SessionTracePayloadReadResult,
    SessionTraceGraphReadResult,
    MessageCheckpointsParams,
    MessageCheckpointsResult,
    ash_protocol::HistoryDirection,
    ash_protocol::ThreadHistoryCheckpoint,
    ThreadHistoryState,
    MessageCheckpoint,
    MessageBoundary,
    WorkspaceCheckpoint,
    RepositoryCheckpoint,
    HistoryPrefixRef,
    AgentId,
    AgentReadParams,
    AgentReadResult,
    AgentThread,
    SessionSubscribeParams,
    SessionUnsubscribeParams,
    SessionChanged,
    SessionCatalogReadResult,
    SessionDeleted,
    RewriteCommandInterpretation,
    SessionRequest,
    SessionRequestParams,
    SessionStartTurnParams,
    InlineQuestionParams,
    SessionRequestResult,
    AdvisorConfig,
    AdvisorSelection,
    AdvisorConfigureResult,
    ContextReadDetail,
    ContextToolDefinition,
    ContextReadParams,
    ContextReadResult,
    ContextReadScope,
    ModelContextInspection,
    ContextCompactionPolicy,
    ModelContextCategory,
    ModelContextCategoryUsage,
    ModelContextSourceUsage,
    ModelContextAllocation,
    SessionThreadReadParams,
    SessionThreadReadResult,
    SessionThreadSubscribeParams,
    SessionThreadSubscribeResult,
    SessionThreadUnsubscribeParams,
    SessionResourceStop,
    SessionResult,
    SessionListResult,
    SessionListParams,
    SessionUsageParams,
    SessionUsageResult,
    SessionUsageBySessionResult,
    SessionUsageClearResult,
    SessionCatalogPageParams,
    ash_protocol::SessionCatalogCursor,
    SessionSubscribeResult,
    SessionThreadProjection,
    SessionThreadResult,
    SessionRewriteResult,
    ThreadGoalStatus,
    UserGoalChange,
    ThreadGoal,
    ThreadGoalSetParams,
    ThreadGoalSetResponse,
    ThreadGoalGetParams,
    ThreadGoalGetResponse,
    ThreadGoalClearParams,
    ThreadGoalClearResponse,
    ThreadGoalUpdatedNotification,
    ThreadGoalClearedNotification,
    ThreadSnapshotHistory,
    ToolResultPreview,
    ToolResultTextReadParams,
    ToolResultTextReadResult,
    ThreadHistoryBoundary,
    CapabilitySupport,
    ModelAccess,
    ModelOutputTransport,
    ModelCapabilities,
    ModelSettings,
    ModelInputModality,
    ModelVerbosity,
    ModelReasoningSummary,
    ModelServiceTier,
    ModelSpeed,
    ModelAcceleration,
    ModelAccelerationOption,
    ModelRetirement,
    ModelMetadataQuality,
    ModelTokenPricing,
    ModelToolOutputLimit,
    ReasoningEffort,
    ModelReasoningEffortOption,
    ReasoningState,
    ReasoningReplayContext,
    Personality,
    ModelCatalogEntry,
    ModelCatalogSource,
    ModelCatalogStatus,
    ModelCatalogIssue,
    ModelCatalogFreshness,
    ModelListParams,
    ModelAvailabilityParams,
    ModelAvailabilityResult,
    ModelExecutionAvailability,
    ModelCatalogScope,
    ModelListResult,
    ModelPreferencesUpdateParams,
    ProviderApiKeyDto,
    ProviderApiKeyPolicyDto,
    ProviderApiKeySetParams,
    ProviderApiKeyRemoveParams,
    ProviderApiKeySetResult,
    ProviderProbeParams,
    ProviderProbeResult,
    ProviderModelsListParams,
    ProviderModelsListFailureCodeDto,
    ProviderModelsListFailureDto,
    ProviderModelsListResult,
    ProviderModelsUpdated,
    ProviderModelsAuthorityDto,
    ProviderCatalogEntryDto,
    ProviderConnectionSelectionDto,
    ProviderListResult,
    ProviderSubscriptionQuotaReadParams,
    ProviderSubscriptionQuotaReadResult,
    ProviderMonthlyUsageDto,
    ProviderSubscriptionRenewal,
    ProviderSubscriptionReuse,
    SecretStorageStatus,
    SecretStorageStatusResult,
    SecretStorageType,
    SecretStorageMode,
    SecretStorageModeSetParams,
    StableTurnErrorCode,
    StableTurnError,
    ThreadStatus,
    ThreadTitleSource,
    ThreadArchiveReason,
    TurnStatus,
    MessagePhase,
    StopReason,
    TurnLoopAction,
    TurnLoopDecision,
    TurnLoopReason,
    ActionApprovalCapabilityKind,
    ActionApprovalCapability,
    DirectoryCapability,
    PermissionGrantDuration,
    RequestedDirectoryGrant,
    PermissionRequest,
    PermissionResponse,
    ActionApprovalRequest,
    ActionApprovalCommand,
    ActionApprovalDecision,
    ActionApprovalResponse,
    ActionApprovalRiskAssessment,
    ToolResultReview,
    ToolResultReviewDecision,
    ToolResultReviewRequest,
    ToolResultReviewResponse,
    RiskLevel,
    AgentInteractionKind,
    AgentRequest,
    AgentRequestEnvelope,
    AgentRequestWithdrawn,
    AgentResponse,
    TurnInteraction,
    PendingInteraction,
    InteractionDeadline,
    InteractionCancelReason,
    PlanReview,
    RequestUserInput,
    RequestUserInputResponse,
    UserInputQuestion,
    UserInputValidation,
    UserInputOption,
    UserInputPreview,
    UserInputAnswer,
    DynamicToolCall,
    DynamicToolResponse,
    DynamicToolOutput,
    ResponseCitation,
    ThreadItem,
    ToolActivity,
    ToolConfirmationPresentation,
    ToolModifiedFile,
    ToolCallBinding,
    ToolSourceProvenance,
    ToolCallCaller,
    ContentPart,
    ImageAttachmentRef,
    AttachmentRef,
    AudioAttachmentRef,
    AudioMediaType,
    ImageMediaType,
    ImageDetail,
    ModelContextUsageSource,
    ModelContextUsage,
    ModelInputEstimate,
    ModelUsage,
    ModelUsageTotal,
    ModelUsageGroup,
    ModelContextBaseline,
    ModelSessionUsage,
    ModelUsageLabel,
    ModelUsageSessionStatus,
    ModelUsagePurpose,
    ModelUsageSummary,
    ModelBillingEvidence,
    ModelBillingRecord,
    ModelBillingScope,
    ModelCostLineItem,
    ModelId,
    ash_protocol::ProviderId,
    ModelInvocationId,
    ModelInvocationOutcome,
    ModelInvocationRecord,
    ModelInvocationTiming,
    ModelMoneyAmount,
    ModelReferenceCostReason,
    ModelReferenceCostRecord,
    ModelReferenceCostSummary,
    RatedModelCost,
    ToolMode,
    ToolCategory,
    ToolProfileSnapshot,
    ToolScope,
    ToolSetDefinition,
    ToolProductProfile,
    ToolProductStatus,
    ReviewTarget,
    TurnKind,
    TurnInstructions,
    ash_protocol::TurnModelRouting,
    Turn,
    TurnSkillLoad,
    Thread,
    ToolExecutionAuthority,
    ToolOutputArtifact,
    ToolResultPresentation,
    ToolOutputArtifactData,
    ToolOutputArtifactSource,
    McpAppResourceCsp,
    VoiceTranscript,
    ModelConnectionId,
    VoiceTranscriptSpeaker,
    ToolOutputStream,
    ProcessExitStatus,
    ProcessExecutionOutput,
    ToolReplaySafety,
    SandboxDenialOutput,
    ContextCheckpointId,
    ContextSourceRange,
    ContextSourceDigest,
    ContextCheckpointVerification,
    ContextCheckpoint,
    TurnExecutionBinding,
    ThreadEvent,
    HookEvent,
    HookRunRecord,
    HookRunStatus,
    PlanStepStatus,
    PlanStep,
    PlanUpdate,
    StreamCursor,
    ItemDelta,
    ThreadUpdate,
    ThreadUpdateEnvelope,
    ThreadTranscriptEntry,
    ThreadTranscriptSnapshot,
    ThreadTranscriptChange,
    ThreadTranscriptTextAppend,
    ThreadTranscriptUpdateEnvelope,
    InputItem,
    TurnStartResult,
    TurnSteerResult,
    TurnInterruptResult,
    TurnInteractionResolveResult,
    ChangeSetId,
    TurnChangeCaptureStateDto,
    TurnChangeMessageStateDto,
    TurnChangeCommitStateDto,
    TurnChangeTerminalStateDto,
    TurnChangeFileKindDto,
    TurnChangeFileDto,
    TurnChangeFileStatisticsDto,
    ThreadDirBinding,
    ThreadWorktreeRepositoryBindingDto,
    TurnChangeSetSummary,
    TurnChangesListParams,
    TurnChangesListResult,
    TurnChangesSummaryResult,
    TurnChangesRepositorySummary,
    TurnChangesSummaryFileParams,
    TurnChangesReadParams,
    TurnChangesReadResult,
    TurnChangesReadFileParams,
    TurnChangesReadFileResult,
    TurnChangesMutationParams,
    TurnChangesUpdateDraftParams,
    TurnChangesCommitParams,
    TurnChangeSelectionDto,
    TurnChangesPrepareCommitParams,
    TurnChangesPrepareCommitResult,
    TurnChangesReadCommitFileParams,
    TurnChangesReadCommitParams,
    TurnChangesDiscardThreadParams,
    TurnChangesMutationResult,
    TurnChangesChanged,
    ProjectStatusDto,
    ProjectScopeDto,
    UnixMillis,
    ash_protocol::SymphonyDisplayOptions,
    ash_protocol::SymphonyDisplayProperty,
    ash_protocol::SymphonyGrouping,
    ash_protocol::SymphonyLayout,
    ash_protocol::SymphonyOrdering,
    SymphonyProjectBotRemoveParams,
    SymphonyProjectChange,
    SymphonyProjectCreateParams,
    SymphonyProjectDeleteParams,
    SymphonyProjectDto,
    SymphonyProjectId,
    SymphonyProjectListParams,
    SymphonyProjectListResult,
    SymphonyProjectMutationDisposition,
    SymphonyProjectMutationResult,
    SymphonyProjectReadParams,
    SymphonyProjectTeamEnsureParams,
    SymphonyProjectUpdateParams,
    SymphonySubmitParams,
    SymphonyPublishParams,
    SymphonyControlParams,
    SymphonyEnableParams,
    SymphonyIssueEditor,
    SymphonyIssueReadParams,
    SymphonyIssueUpdateParams,
    SymphonyIssueSettingsUpdateParams,
    ash_protocol::SymphonyIssueSettingChange,
    ash_protocol::SymphonyIssueSettings,
    SymphonyPullParams,
    SymphonyMessagesParams,
    SymphonySnapshot,
    SymphonyWorkflow,
    SymphonyConversation,
    ash_protocol::SymphonyBoardStage,
    ash_protocol::SymphonySubmitMode,
    ash_protocol::SymphonyTemplate,
    ash_protocol::SymphonyAutomation,
    SymphonyTaskStatus,
    SymphonyControl,
    SymphonyMessage,
    SymphonyMessageRole,
    SymphonyMessages,
    Automation,
    AutomationDefinition,
    AgentMergeBehavior,
    AgentMergePolicy,
    AutomationCondition,
    AutomationEvent,
    AutomationDateRange,
    AutomationSchedule,
    AutomationSession,
    AutomationStatus,
    AutomationRun,
    AutomationRunStatus,
    ExtensionItemsParams,
    ExtensionItemsResult,
    GroundedWebAnswer,
    WebSearchTakeParams,
    WebSearchTakeResult,
    ExtensionItem,
    ExtensionItemStatus,
    ExtensionItemContent,
    SearchSource,
    QueueEditParams,
    QueueEditAction,
    QueueDelivery,
    QueueMove,
    QueueEnqueueParams,
    QueueListParams,
    QueueCancelParams,
    QueueChangeTarget,
    QueueChanged,
    QueueListResult,
    QueueInput,
    CodeSnapshot,
    SnapshotInfo,
    SourceTask,
    TaskPackage,
    TaskReadParams,
    TaskReceipt,
    TaskReport,
    LocalAttachment,
    LocalAttachmentKind,
    UserInput,
    QueuedMessage,
    QueueStatus,
    NetworkReadResult,
    NetworkHttpConfigureParams,
    HttpCompatibilityModeDto,
    NetworkDiagnosticsRunResult,
    NetworkTargetDto,
    NetworkPurposeDto,
    NetworkRouteDto,
    NetworkCheckDto,
    NetworkCheckOutcomeDto,
    NetworkFailureDto,
    FeedbackPrepareParams,
    FeedbackUploadParams,
    DiagnosticSnapshot,
    MetricSeries,
    MetricKind,
    MetricDistribution,
    AuthHeader,
    AuthRecovery,
    DiagnosticOutcome,
    RequestAttempt,
    RequestOutcome,
    ResponseDebugContext,
    ResponseDiagnostic,
    ResponseOperation,
    Activity,
    ActivitySummary,
    Observation,
    Outcome,
    UsageSnapshot,
    UsageEvent,
    PreparedFeedback,
    BuildInfo,
    Feature,
    FeatureState,
    FeatureStage,
    FeatureSource,
    MemoryDiagnosticsSessionParams,
    ash_learning::LearningMode,
    ash_learning::LearningSpace,
    ash_learning::LearningProject,
    ash_learning::LearningPolicy,
    ash_learning::LearningKind,
    ash_learning::LearningStatus,
    ash_learning::LearningOwner,
    ash_learning::LearningSource,
    ash_learning::LearningCheck,
    ash_learning::LearningEvaluation,
    ash_learning::LearningSummary,
    ash_learning::LearningOriginKind,
    ash_learning::LearningOrigin,
    ash_learning::LearningContent,
    ash_learning::LearningPage,
    ash_learning::LearningActivity,
    ash_learning::LearningOutcome,
    ash_learning::LearningImpact,
    ash_learning::LearningMetrics,
    ash_learning::LearningReadParams,
    ash_learning::LearningConnection,
    ash_learning::LearningView,
    ash_learning::LearningAction,
    ash_learning::LearningVote,
    ash_learning::LearningWriteParams,
    ash_learning::LearningFeedbackParams,
    ash_learning::LearningReceipt,
    MemoryAddParams,
    MemoryUpdateParams,
    MemoryScopesParams,
    MemoryScopesResult,
    MemoryScopeDescriptor,
    MemoryCitationReadParams,
    MemoryPolicyReadParams,
    MemoryPolicyUpdateParams,
    memories::MemoryCitation,
    memories::MemoryCitationResult,
    memories::MemoryReadMode,
    memories::MemoryWriteMode,
    memories::MemoryPolicy,
    memories::MemoryPolicyMutationResult,
    MemoryListParams,
    MemoryReadParams,
    MemorySearchParams,
    MemoryDeleteParams,
    MemoryChanged,
    memories::MemoryId,
    memories::MemoryScope,
    memories::MemorySource,
    memories::MemoryTurnSource,
    memories::MemoryNamespace,
    memories::Memory,
    memories::MemorySummary,
    memories::MemoryListPage,
    memories::MemorySearchMatch,
    memories::MemorySearchPage,
    memories::MemoryMutationDisposition,
    memories::MemoryMutationResult,
    memories::MemoryDeleteResult,
    MemoryProduct,
    MemoryStart,
    MemoryRole,
    MemoryOrigin,
    MemoryPhase,
    MemoryMetricKind,
    MemoryUnavailable,
    MemoryMetric,
    MemoryObservation,
    MemoryEvidence,
    MemoryStatus,
    MemoryFinding,
    MemorySample,
    MemoryTrend,
    MemoryTargetReport,
    MemoryReport,
    MessageHistoryKind,
    MessageHistoryAppendParams,
    MessageHistoryEntry,
    MessageHistoryReadParams,
    MessageHistoryPage,
    AutomationListParams,
    AutomationListResult,
    AutomationPreviewParams,
    AutomationPreviewResult,
    AutomationWriteParams,
    AutomationDeleteParams,
    AutomationRunParams,
    AutomationRunReadParams,
    AutomationRunsParams,
    AutomationRunsResult,
    AutomationStopParams,
    PathUri,
    ProjectRootDto,
    ProjectMaterialDto,
    ProjectDto,
    ProjectSummaryDto,
    ProjectListParams,
    ProjectListResult,
    ProjectReadParams,
    ProjectReadResult,
    ProjectCreateParams,
    ProjectDetailsUpdateParams,
    ProjectTeamEnsureParams,
    ProjectBotRemoveParams,
    ProjectAppearanceFieldDto,
    ProjectAppearanceUpdateParams,
    ProjectRootAddParams,
    ProjectRootUpdateParams,
    ProjectRootRemoveParams,
    ProjectSessionMutationParams,
    ProjectConversationMembership,
    ProjectConversationMembershipParams,
    ProjectLifecycleParams,
    ProjectCommandDispositionDto,
    ProjectMutationResult,
    ProjectChanged,
    TeamMemberDto,
    TeamStatusDto,
    TeamDto,
    TeamCommandDto,
    WorkflowId,
    WorkflowTarget,
    WorkflowDefinition,
    WorkflowRecord,
    WorkflowWriteParams,
    WorkflowListResult,
    WorkflowProposal,
    WorkflowTeam,
    WorkflowRoute,
    WorkflowDispatch,
    WorkflowDestination,
    WorkflowReport,
    WorkflowStepRule,
    WorkflowReportFile,
    WorkflowReportCheck,
    WorkflowActionsPolicy,
    WorkflowActionsEvidence,
    WorkflowPrState,
    WorkflowPrEvidence,
    WorkflowMergePolicy,
    WorkflowRepairPolicy,
    WorkflowIntervention,
    WorkflowCheckState,
    WorkflowVerification,
    WorkflowEvidence,
    WorkflowStepParams,
    WorkflowStepAction,
    WorkflowStepStatus,
    WorkflowStepView,
    WorkflowActivityResult,
    WorkflowDismissParams,
    WorkflowActivityParams,
    TeamListParams,
    TeamListResult,
    TeamReadParams,
    TeamReadResult,
    TeamCommandParams,
    TeamCommandResult,
    TeamRunDto,
    TeamRunStartParams,
    TeamRunStartResult,
    TeamRunAttachParams,
    TeamRunReadParams,
    TeamRunReadResult,
    TeamRunListParams,
    TeamRunListResult,
    TeamMessageDto,
    TeamMessagePostParams,
    TeamMessagePostResult,
    TeamMessageListParams,
    TeamMessageListResult,
    AssetCatalogParams,
    AssetCatalogEntry,
    AssetCollection,
    AssetCatalogResult,
    AssetCatalogUpdateParams,
    AssetCollectionDeleteParams,
    AssetImportStartParams,
    AssetImportStartResult,
    AssetImportWriteParams,
    AssetImportWriteResult,
    AssetImportParams,
    AssetVersionParams,
    AssetVersionResult,
    AssetImageType,
    PdfOpenParams,
    PdfOpenResourceParams,
    PdfOpenResourceResult,
    PdfAppendParams,
    PdfAppendResult,
    PdfCancelRenderParams,
    PdfOutlineEntry,
    PdfOutlineParams,
    PdfOutlineResult,
    PdfOutlineTarget,
    PdfAttachmentPolicy,
    PdfCopyVerification,
    PdfCleanupItem,
    PdfCleanupReport,
    PdfCompressionReport,
    PdfCropReport,
    PdfPrivacyCounts,
    PdfRedactionRegion,
    PdfRedactionReport,
    PdfFieldLocation,
    PdfFormField,
    PdfFormOption,
    PdfFormValue,
    PdfOcrLanguage,
    PdfOcrPage,
    PdfPageDifference,
    PdfPlanPage,
    PdfProcessOperation,
    PdfProcessParams,
    PdfProcessResult,
    PdfSkippedField,
    PdfSkippedPage,
    PdfSource,
    PdfTextDifference,
    PdfSearchCursor,
    PdfSearchMatch,
    PdfSearchParams,
    PdfSearchRequest,
    PdfSearchResult,
    PdfHistoryRaster,
    PdfRasterRegion,
    PdfPageParams,
    PdfPrefetchRegionParams,
    PdfReadParams,
    PdfReadResult,
    PdfRenderPageParams,
    PdfCloseParams,
    PdfPage,
    PdfRect,
    PdfPoint,
    PdfCharacter,
    PdfAnnotation,
    PdfAnnotationEdit,
    PdfAnnotationRestriction,
    AssetReadParams,
    AssetReadResult,
    ResourceMetadataParams,
    ResourceMetadataResult,
    ResourceReadParams,
    ResourceReadResult,
    ResourceReleaseParams,
    AttachmentUploadStartParams,
    AttachmentUploadStartResult,
    AttachmentUploadWriteParams,
    AttachmentUploadWriteResult,
    AttachmentUploadFinishParams,
    AttachmentUploadCancelParams,
    AttachmentImportRemoteParams,
    AttachmentResourceOpenParams,
    AttachmentMaterializeResult,
    FsFileType,
    FsFileWriteMode,
    FsFileWriteOptions,
    FsGetMetadataParams,
    FsGetMetadataResult,
    FsPathCaseSensitivity,
    FsPathCaseSensitivityScope,
    FsResolvePathParams,
    FsResolvePathResult,
    FsDirectoryTarget,
    FsReadPathCaseSensitivityParams,
    FsReadPathCaseSensitivityResult,
    FsReadDirectoryParams,
    FsReadDirectoryEntry,
    FsReadDirectoryResult,
    FsReadBinaryFileParams,
    FsCancelBinaryReadParams,
    FsReadBinaryFileResult,
    FsReadFileParams,
    FsReadFileResult,
    DiffComputeParams,
    DiffRowKindDto,
    DiffRangeDto,
    DiffComputeRowDto,
    DiffHunkDto,
    DiffComputeResult,
    SyntaxLanguageDto,
    SyntaxOpenParams,
    SyntaxEditDto,
    SyntaxUpdateParams,
    SyntaxPositionDto,
    SyntaxRangeDto,
    SyntaxTokenKindDto,
    SyntaxTokenDto,
    SyntaxFoldingRangeDto,
    SyntaxSelectionRangeDto,
    SyntaxSelectionRangesParams,
    SyntaxSelectionRangesResult,
    SyntaxSymbolKindDto,
    SyntaxSymbolDto,
    SyntaxDiagnosticKindDto,
    SyntaxDiagnosticDto,
    SyntaxAnalyzeParams,
    SyntaxCloseParams,
    SyntaxAnalyzeResult,
    SyntaxQueryKindDto,
    SyntaxLineRangeDto,
    SyntaxQueryParams,
    SyntaxCancelParams,
    SyntaxCaptureDto,
    SyntaxRowDto,
    SyntaxFactsDeltaDto,
    SyntaxSymbolsSpliceDto,
    SyntaxFoldsSpliceDto,
    SyntaxDiagnosticsSpliceDto,
    SyntaxBracketDto,
    SyntaxQueryTimingDto,
    SyntaxQueryResult,
    LanguageLocationKindDto,
    LanguagePositionDto,
    LanguageRangeDto,
    LanguageDocumentDto,
    LanguageServersParams,
    LanguageServersResult,
    LanguageServerDescriptorDto,
    LanguageServerSourceDto,
    LanguageServerInventoryScope,
    LanguageServerInventoryEntryDto,
    LanguageServerInventoryDto,
    LanguageServerControlParams,
    LanguageServerControlActionDto,
    LanguageDocumentEditDto,
    LanguageSynchronizeEditsParams,
    LanguageSynchronizeEditsResult,
    LanguageSynchronizeParams,
    LanguageCloseParams,
    LanguageSaveParams,
    LanguageServerCapabilitiesNotification,
    LanguageDiagnosticsRefreshNotification,
    LanguageServerFeatureDto,
    LanguageOperationParams<()>,
    LanguageCancelParams,
    LanguageCancelStatusDto,
    LanguageCancelResult,
    LanguageHoverContentFormatDto,
    LanguageHoverParams,
    LanguageHoverResult,
    LanguageCompletionTriggerKindDto,
    LanguageCompletionsParams,
    LanguageCompletionItemKindDto,
    LanguageCompletionInsertTextFormatDto,
    LanguageCompletionItemDto,
    LanguageResolveCompletionParams,
    LanguageCompletionDetailsResult,
    LanguageExecuteCommandParams,
    LanguageCompletionsResult,
    LanguageDocumentDiagnosticsParams,
    LanguageDiagnosticReportKindDto,
    LanguageDocumentDiagnosticsResult,
    LanguageDirectoryDiagnosticsParams,
    LanguageDirectoryDiagnosticSnapshotDto,
    LanguageDirectoryDiagnosticsResult,
    LanguageFormattingOptionsDto,
    LanguageDocumentFormattingParams,
    LanguageRangeFormattingParams,
    LanguageOnTypeFormattingParams,
    LanguageFormattingResult,
    LanguageSignatureHelpTriggerKindDto,
    LanguageSignatureHelpParams,
    LanguageParameterInformationDto,
    LanguageSignatureInformationDto,
    LanguageSignatureHelpResult,
    LanguageInlayHintsParams,
    LanguageInlayHintKindDto,
    LanguageInlayHintDto,
    LanguageInlayHintsResult,
    LanguageLinkedEditingRangesParams,
    LanguageLinkedEditingRangesResult,
    LanguageSemanticTokensParams,
    LanguageSemanticTokenDto,
    LanguageSemanticTokensResult,
    LanguageDocumentFeaturesParams,
    LanguageDocumentSymbolDto,
    LanguageDocumentSymbolsResult,
    LanguageCommandDto,
    LanguageCodeLensDto,
    LanguageCodeLensesResult,
    LanguageResolveCodeLensParams,
    LanguageDocumentLinkDto,
    LanguageDocumentLinksResult,
    LanguageResolveDocumentLinkParams,
    LanguageColorDto,
    LanguageDocumentColorDto,
    LanguageDocumentColorsResult,
    LanguageColorPresentationsParams,
    LanguageColorPresentationDto,
    LanguageColorPresentationsResult,
    LanguageFoldingRangeKindDto,
    LanguageFoldingRangeDto,
    LanguageFoldingRangesParams,
    LanguageFoldingRangesResult,
    LanguageFoldingSplice,
    LanguageLocationsParams,
    LanguageLocationDto,
    LanguageLocationsResult,
    LanguageHierarchyKindDto,
    LanguageHierarchyItemDto,
    LanguageHierarchyParams,
    LanguageHierarchyEntryDto,
    LanguageHierarchyResultDto,
    LanguageDirectorySymbolsParams,
    LanguageDirectorySymbolDto,
    LanguageDirectorySymbolsResult,
    LanguagePrepareRenameParams,
    LanguageRenamePreparationDto,
    LanguagePrepareRenameResult,
    LanguageRenameParams,
    LanguageTextEditDto,
    LanguageTextDocumentEditDto,
    LanguageDirectoryEditDto,
    LanguageDirectoryEditEntryDto,
    LanguageDiagnosticSeverityDto,
    LanguageCodeActionDiagnosticDto,
    LanguageDiagnosticsNotification,
    LanguageServerMessageSeverityDto,
    LanguageServerMessageSourceDto,
    LanguageServerMessageNotification,
    LanguageServerProgressNotification,
    LanguageServerStateDto,
    LanguageServerStateNotification,
    LanguageCodeActionsParams,
    LanguageCodeActionDto,
    LanguageCodeActionsResult,
    LanguageResolveCodeActionParams,
    FsWriteFileParams,
    FsWriteFileElevatedParams,
    FsCancelElevatedWriteParams,
    FsWriteBinaryFileParams,
    FsUploadParams,
    FsUploadStartParams,
    FsUploadWriteParams,
    FsWriteFileResult,
    FsExistingTargetBehavior,
    FsMissingTargetBehavior,
    FsDeleteMode,
    FsCreateFileParams,
    FsCreateDirectoryParams,
    FsCopyParams,
    FsPasteSystemFilesParams,
    FsRenameParams,
    FsDeleteParams,
    FsDeleteFileIfUnchangedParams,
    FsDeleteFileIfUnchangedResult,
    FsChanged,
    GitIntegrationDto,
    GitIntegrationStateDto,
    GitCommitScopeDto,
    GitCommitModeDto,
    GitCommitSignoffDto,
    GitCommitSigningDto,
    GitCommitHooksDto,
    GitCommitIdentityDto,
    GitEmptyCommitPolicyDto,
    GitStashModeDto,
    GitCommandDto,
    GitCommandParams,
    GitCommandOutcomeDto,
    GitCommandResult,
    GitNamedRefDto,
    GitStashDto,
    GitCatalogResult,
    GitInitParams,
    GitIndexSelectionDto,
    GitIndexEditParams,
    GitIndexHunkDto,
    GitIndexDiffResult,
    GitChangeStatusDto,
    GitUpstreamDto,
    GitHeadDto,
    GitSubmoduleStateDto,
    GitTransportParams,
    GitTransportOperationDto,
    GitTransportResult,
    GitTransportOutcomeDto,
    GitVersionResult,
    GitInstallationDto,
    GitPullPreflightResult,
    GitBlameParams,
    GitClientOptionsDto,
    GitInteractionDto,
    GitDiscoveryParams,
    GitDiscoveryFolderDto,
    GitBlameResult,
    GitFileHistoryParams,
    GitFileHistoryResult,
    GitFileHistoryItemDto,
    GitRepositoryParams,
    GitCloneParams,
    GitCloneResult,
    GitCloneToParams,
    GitCloneCancelParams,
    GitCloneCancelResult,
    GitFetchModeDto,
    GitFetchParams,
    GitTransportOptionsDto,
    GitPushModeDto,
    GitPullModeDto,
    GitPullParams,
    GitRepositoryDto,
    crate::protocol::git::GitRepositoryContextsParams,
    crate::protocol::git::GitRepositoryContextDto,
    crate::protocol::git::GitRepositoryContextsResult,
    crate::protocol::git::GitSessionComparisonParams,
    crate::protocol::git::GitSessionComparisonDto,
    crate::protocol::git::GitSessionComparisonResult,
    crate::protocol::git::GitSessionComparisonFileDto,
    crate::protocol::git::GitComparisonTargetDto,
    crate::protocol::git::GitComparisonEditDto,
    crate::protocol::git::GitComparisonOmissionDto,
    crate::protocol::git::GitWorktreeChangesParams,
    crate::protocol::git::GitWorktreeChangesQuery,
    crate::protocol::git::GitWorktreeChangesResult,
    crate::protocol::git::GitWorktreeIdentityDto,
    GitRepositoriesResult,
    GitRepositoryChangeDto,
    GitStatusResult,
    GitStagedCommitPreviewResult,
    GitCheckIgnoreParams,
    GitCheckIgnoreCancelParams,
    GitCheckIgnoreCancelResult,
    GitCheckIgnoreCancelStatusDto,
    GitIgnoreChanged,
    GitCheckIgnoreResult,
    GitStatusChanged,
    GitBranchDto,
    GitBranchCreateParams,
    GitBranchDeleteParams,
    GitWorktreeCreateParams,
    GitWorktreeDeleteParams,
    GitWorktreeDeleteMode,
    GitWorktreeCreateResult,
    GitWorktreeDto,
    GitWorktreeStateDto,
    GitWorktreeListParams,
    GitWorktreeListResult,
    crate::protocol::git::GitWorktreeWatchParams,
    crate::protocol::git::GitWorktreeUnwatchParams,
    crate::protocol::git::GitWorktreeChanged,
    GitWorktreeResolveParams,
    GitWorktreeResolveResult,
    GitBranchListResult,
    GitCommitSummaryDto,
    GitHistoryRefsResult,
    GitHistoryResult,
    GitRemoteProviderDto,
    GitRepositoryIdentityDto,
    GitRemoteDto,
    GitReferenceKindDto,
    GitReferenceCommitDto,
    GitReferenceDto,
    GitGraphParams,
    GitGraphResult,
    GitCommitChangesParams,
    GitCompareChangesParams,
    GitCompareChangesResult,
    GitComparisonModeDto,
    GitCommitMessageResult,
    GitCommitDetailsResult,
    GitCommitStatisticsDto,
    GitCommitChangeDto,
    GitCommitChangesResult,
    GitCommitFileParams,
    GitCommitFileContentDto,
    GitCommitFileResult,
    GitChangeFileComparisonDto,
    GitChangeFileParams,
    GitChangeFileResult,
    GitChangeFilesParams,
    GitChangeFilesResult,
    GitConflictFileParams,
    GitConflictFileResult,
    GitConflictResolutionDto,
    GitCompleteConflictParams,
    GitBranchSwitchParams,
    GitTextDiffDto,
    GitTextDiffParams,
    GitTextDiffProjectionDto,
    GitDiffStatisticsDto,
    GitTextDiffResult,
    GitChangesSummaryResult,
    GitAIEditorEvidenceDto,
    GitAIContributionParams,
    GitAIContributionResult,
    GitRemovalFileDto,
    GitRemovalEntryDto,
    GitRemovalReviewResult,
    GitRemovalModeDto,
    GitRemoveFilesParams,
    GitPathsParams,
    GitCommitParams,
    GitOperationResult,
    GitCommitResult,
    FileGlobParams,
    FileFuzzyParams,
    FileFuzzyResult,
    FileFuzzyMatch,
    FileGlobResult,
    FileGlobTarget,
    FileGlobCancelParams,
    ContentSearchPatternKind,
    ContentSearchCaseSensitivity,
    ContentSearchFreshness,
    ContentSearchStartParams,
    ContentSearchStartResult,
    ContentSearchReadParams,
    ContentSearchMatchRange,
    ContentSearchMatch,
    ContentSearchIndexStats,
    ContentSearchReadResult,
    ContentSearchCancelParams,
    GrepIndexStatusResult,
    GrepIndexDisableAndDeleteParams,
    GrepIndexDisableAndDeleteResult,
    LocalIndexClearOutcomeDto,
    TerminalProfile,
    TerminalProfileListParams,
    TerminalProfileListResult,
    TerminalProfileResolveParams,
    TerminalProfileResolveResult,
    TerminalEnvironmentReadParams,
    TerminalEnvironmentReadResult,
    TerminalArguments,
    TerminalProfileSelection,
    TerminalLifecycle,
    TerminalExecution,
    TerminalCreateParams,
    TerminalCreateInSessionDirectoryParams,
    TerminalCreateResult,
    TerminalReconnectLease,
    TerminalAttachParams,
    TerminalAttachResult,
    TerminalCommandSessionParams,
    TerminalCommandSessionAction,
    TerminalCommandSessionResult,
    TerminalBackgroundShell,
    TerminalBackgroundShellOutput,
    TerminalBackgroundShellStatus,
    TerminalBackgroundShellStopParams,
    TerminalBackgroundShellStopResult,
    TerminalBackgroundShellsParams,
    TerminalBackgroundShellsResult,
    TerminalWriteParams,
    TerminalWriteBinaryParams,
    TerminalProcessReady,
    TerminalProcessLaunch,
    TerminalProcessInfo,
    TerminalProcessInfoParams,
    TerminalSignal,
    TerminalSendSignalParams,
    TerminalAutoReply,
    TerminalSetAutoRepliesParams,
    TerminalResizeParams,
    TerminalReadParams,
    TerminalOutputChunk,
    TerminalCommandStatus,
    TerminalCommandStatusEvent,
    TerminalReadResult,
    TerminalCwd,
    TerminalShellIntegration,
    TerminalShellIntegrationEvent,
    TerminalShellType,
    TerminalCloseParams,
    TestingDiscoverParams,
    TestingPrepareDebugParams,
    TestingDebugLaunch,
    TestingSource,
    TestingRunParams,
    TestingOperationParams,
    TestingTargetKind,
    TestingItem,
    TestingState,
    TestingResult,
    TestingOperationKind,
    TestingOperationStatus,
    TestingSnapshot,
    TestingUpdate,
    DebugWorkspaceState,
    DebugWorkspaceEdit,
    DebugWorkspaceSnapshot,
    DebugWorkspaceStatus,
    DebugWorkspaceResult,
    DebugBreakpointDefinition,
    DebugSourceBreakpoint,
    DebugFunctionBreakpoint,
    DebugDataBreakpoint,
    DebugWorkspaceReadParams,
    DebugWorkspaceWriteParams,
    DebugBreakpointsSetParams,
    DebugInspectionStartParams,
    DebugInspectionStartResult,
    DebugInspectionReadParams,
    DebugSourceAddress,
    DebugBreakpointLocation,
    DebugDataAccess,
    DebugBreakpointIntent,
    DebugBreakpointUnsupported,
    DebugBreakpointBinding,
    DebugBreakpointsSnapshot,
    DebugInspection,
    DebugWatchValue,
    DebugScopeVariables,
    DebugInspectionValue,
    DebugInspectionResult,
    DebugSessionInitializeParams,
    DebugSessionLifecycleParams,
    DebugConsoleParams,
    DebugSessionAdmission,
    DebugSessionPrepareParams,
    DebugSessionRelation,
    DebugConsoleSnapshot,
    DebugConsoleEntry,
    DebugConsoleEntryKind,
    DebugExceptionsSnapshot,
    DebugSessionAction,
    DebugSessionConfigureParams,
    DebugExceptionsSetResult,
    DebugLaunchRequestDto,
    DebugExecutionStateDto,
    DebugInitializationPhaseDto,
    DebugSessionSnapshotDto,
    DebugSessionCapabilitiesDto,
    DebugExceptionFilterDto,
    DebugAdapterConnectionDto,
    DebugAdapterStartParams,
    DebugAdapterStartResult,
    DebugAdapterSendParams,
    DebugAdapterReadParams,
    DebugAdapterMessageDto,
    DebugAdapterReadResult,
    DebugMessageDirectionDto,
    DebugSessionRequestParams,
    DebugSessionRequestResult,
    DebugSessionResponseParams,
    DebugSessionResponseResult,
    DebugSessionInputParams,
    DebugAdapterCloseParams,
    AppServerErrorName,
    AppServerErrorData,
    AppServerError,
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;

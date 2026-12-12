import '../services/editor/browser/editorResolverService.js';
import { ICollabService } from '../services/collab/common/collabService.js';
import { CollabService } from '../services/collab/browser/collabService.js';
import { AppServerCollabService } from '../services/collab/browser/appServerCollabService.js';
import { BufferCollabService } from '../services/collab/browser/bufferCollabService.js';
import { IBufferCollabService } from '../services/collab/common/bufferCollabService.js';
import { ISymphonyBackendService } from '../../platform/symphony/common/symphonyService.js';
import { IRemoteAgentHostService, NullRemoteAgentHostService } from '../../platform/agentHost/common/remoteAgentHostService.js';
import { ILanguageServerStatusService } from '../services/language/common/languageServerStatusService.js';
import { IProjectService } from '../../platform/projects/common/projectService.js';
import { readDefaultLogLevels, DefaultLogLevelsService, IDefaultLogLevelsService } from '../services/log/common/defaultLogLevels.js';
import '../services/configuration/common/jsonEditingService.js';
import { IWorkspaceEditingService, WorkspaceTransitionCommittedError } from '../services/workspaces/common/workspaceEditing.js';
import { IBrowserPasswordService, UnavailableBrowserPasswordService } from '../../platform/browserView/common/browserPasswordService.js';
import { IChannelService } from '../../platform/collab/common/channelService.js';
import { TreeSitterLibraryService, TreeSitterSyntaxProviders, createTreeSitterSyntaxSession } from '../services/treeSitter/browser/treeSitterLibraryService.js';
import { ITreeSitterLibraryService } from '../../editor/common/services/treeSitter/treeSitterLibraryService.js';
import { CodeHighlightingService, createCodeHighlightingProvider, ICodeHighlightingService } from '../services/codeHighlighting/browser/codeHighlightingService.js';
import { UserSettings } from '../../platform/configuration/common/configurationModels.js';
import { extUriBiasedIgnorePathCase } from '../../base/common/resources.js';
import { NullLoggerService } from '../../platform/log/common/log.js';
import type { IConfigurationModel } from '../../platform/configuration/common/configuration.js';
import { ISecretStorageStatusService, ISecretStorageService, BaseSecretStorageService } from '../../platform/secrets/common/secrets.js';
import { IPolicyService, NullPolicyService } from '../../platform/policy/common/policy.js';
import { MultiplexPolicyService } from '../../platform/policy/common/multiplexPolicyService.js';
import { AccountPolicyService, IAccountPolicyService } from '../services/policies/common/accountPolicyService.js';
import { IMessageHistoryService } from '../../platform/messageHistory/common/messageHistory.js';
import { GlobalExtensionEnablementService } from '../../platform/extensionManagement/common/extensionEnablementService.js';
import { IGlobalExtensionEnablementService } from '../../platform/extensionManagement/common/extensionManagement.js';
import { IExtensionBackendApi } from '../../platform/extensions/common/extensionBackendApi.js';
import { IExtensionApi } from '../../platform/extensions/common/extensionApi.js';
import { ISearchService } from '../services/search/common/search.js';
import { SearchService } from '../services/search/common/searchService.js';
import { IAgentExecutionSettingsService } from '../../platform/agentHost/common/agentExecutionSettingsService.js';
import { IPromptsService } from '../contrib/chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../contrib/chat/common/promptSyntax/service/promptsServiceImpl.js';
import { IInstructionService } from '../../platform/instructions/common/instructionService.js';
import { IFileSearchService } from '../../platform/search/common/fileSearch.js';
import { BrowserFileSearchService } from '../../platform/search/browser/browserFileSearchService.js';
import { AppServerAvailableContext } from '../common/contextkeys.js';
import { IWorkbenchEnvironmentService } from '../services/environment/common/environmentService.js';
import { localize } from '../../nls.js';
import { Schemas } from '../../base/common/network.js';
import { getMediaMime, getMediaOrTextMime } from '../../base/common/mime.js';
import { extname } from '../../base/common/path.js';
import { CODE_EDITOR_ID } from '../common/editor/codeEditorId.js';
import { isEditorPaneWithSelection, isResourceDiffEditorInput, type IResourceEditorInput } from '../common/editor.js';
import { associatedEditorId, EditorAssociationsConfiguration } from '../services/editor/common/editorConfiguration.js';
import type { IFileSystemProvider } from '../../platform/files/common/files.js';
import { IUserDataProfileService } from '../services/userDataProfile/common/userDataProfile.js';
import { UserDataProfileService } from '../services/userDataProfile/browser/userDataProfileService.js';
import { IKeybindingEditingService, KeybindingsEditingService } from '../services/keybinding/common/keybindingEditing.js';
import { PaneCompositePart } from './parts/paneCompositePart.js';
import { ITextResourcePropertiesService } from '../../editor/common/services/textResourceConfiguration.js';
import '../services/textresourceProperties/common/textResourcePropertiesService.js';
import { IModelService } from '../../editor/common/services/model.js';
import { ModelService } from '../../editor/common/services/modelService.js';
import { IAssetService } from '../../platform/assets/common/assetService.js';
import { INetworkDiagnosticsService } from '../../platform/networkDiagnostics/common/networkDiagnosticsService.js';
import { IAgentHostInputCompletionService, IAgentThreadService, IAgentTurnService, IAgentSessionService, IAgentConnection } from '../../platform/agentHost/common/agentService.js';
import { IAgentModelsService } from '../../platform/models/common/agentModels.js';
import { ITurnChangesApi } from '../../platform/agentHost/common/agentTurnChanges.js';
import { IAppServerApi as AppServerApiId, IServerEventApi as ServerEventApiId } from '../../platform/agentHost/common/appServerApi.js';
import { ILanguageModelsService, LanguageModelsService } from '../contrib/chat/common/languageModels.js';
import { ILanguageModelsConfigurationService } from '../contrib/chat/common/languageModelsConfiguration.js';
import { ChatModelPreferences, LanguageModelsConfigurationService } from '../contrib/chat/browser/languageModelsConfigurationService.js';
import { IAgentVoiceService } from '../../platform/agentHost/common/agentService.js';
import { IVoiceCodeTranscriptionBackendService } from '../../platform/dictation/common/dictation.js';
import { ExtensionColorThemeService } from '../services/extensions/browser/extensionColorThemeService.js';
import { IWorkbenchThemeService } from '../services/themes/common/workbenchThemeService.js';
import { IHostColorSchemeService, type IHostColorSchemeService as HostColorSchemeService } from '../services/themes/common/hostColorSchemeService.js';
import { BrowserHostColorSchemeService } from '../services/themes/browser/browserHostColorSchemeService.js';
import { getActivityHoverPosition } from './parts/compositeBarActions.js';
import { IAppServerHookApi, IAppServerSkillApi } from '../../platform/agentHost/common/appServerApi.js';
import { ILanguageServerService } from '../../platform/language/common/languageServerService.js';
import '../../editor/common/services/languageFeatureDebounce.js';
import { IInlineCompletionsService, InlineCompletionsService } from '../../editor/browser/services/inlineCompletionsService.js';
import { ICallService } from '../../platform/call/common/callService.js';
import { MarkerDecorationsService } from '../../editor/common/services/markerDecorationsService.js';
import { FontMeasurements } from '../../editor/browser/config/fontMeasurements.js';
import { createBareFontInfoFromRawSettings } from '../../editor/common/config/fontInfoFromSettings.js';
import { type IEditorOptions } from '../../editor/common/config/editorOptions.js';
import { IMarkerDecorationsService } from '../../editor/common/services/markerDecorations.js';
import { IApprovalEnvironmentService } from '../../platform/approvalEnvironment/common/approvalEnvironmentService.js';
import { IMemoriesService } from '../../platform/memories/common/memoriesService.js';
import { IMemoryDiagnosticsService } from '../../platform/memory/common/memoryDiagnosticsService.js';
import './style.js';
import { disposableWindowTimeout } from '../../base/browser/scheduler.js';
import { getWindow, runWhenWindowIdle } from '../../base/browser/dom.js';
import { TextFileSaveErrorHandler } from '../contrib/files/browser/editors/textFileSaveErrorHandler.js';
import { mainWindow } from '../../base/browser/window.js';
import { PixelRatio } from '../../base/browser/pixelRatio.js';
import {
	type IDisposable,
	Disposable,
	DisposableStore,
	MutableDisposable,
	toDisposable,
} from '../../base/common/lifecycle.js';
import { CancellationError, getErrorMessage, isCancellationError, onUnexpectedError, setUnexpectedErrorHandler } from '../../base/common/errors.js';
import { DeferredPromise, raceCancellationError } from '../../base/common/async.js';
import { assertDefined } from '../../base/common/types.js';
import { URI } from '../../base/common/uri.js';
import { AccessibilityService } from '../../platform/accessibility/browser/accessibilityService.js';
import { IAccessibilityService } from '../../platform/accessibility/common/accessibility.js';
import { ILoggerService, ILogService } from '../../platform/log/common/log.js';
import type { LogService } from '../../platform/log/common/logServiceImpl.js';
import { ILifecycleService, LifecyclePhase, type ShutdownReason } from '../services/lifecycle/common/lifecycle.js';
import { IDebugAdapterProcessService } from '../../platform/debug/common/debugAdapterProcessService.js';
import { ITestExecutionService } from '../../platform/testing/common/testExecutionService.js';
import { IExtensionHostApi } from '../../platform/extensions/common/extensionHostApi.js';
import { WebWorkerExtensionHost } from '../services/extensions/browser/webWorkerExtensionHost.js';
import { withEnabledBuiltInExtensions } from '../../platform/extensions/browser/extensionApi.js';
import { isAcademyExtension } from '../contrib/extensions/common/academyExtension.js';
import { IExtensionResourceLoaderService } from '../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { ITelemetryService } from '../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../platform/telemetry/common/telemetryUtils.js';
import { ISyntaxApi } from '../../platform/syntax/common/syntaxApi.js';
import { type IWorkbenchHost } from './rendererApi.js';
import { AgentHostConnectionsService } from '../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IAgentHostConnectionsService } from '../../platform/agentHost/common/agentHostConnectionsService.js';
import { ILocalTranscriptionService, ILocalTranscriptionModelService } from '../../platform/localTranscription/common/localTranscription.js';
import { NullLocalTranscriptionService } from '../services/localTranscription/browser/localTranscriptionService.js';
import { IAgentCapabilitiesService } from '../../platform/agentCapabilities/common/agentCapabilitiesService.js';
import { IAgentToolCatalogApi } from '../../platform/agentHost/common/agentToolCatalogApi.js';
import { IMcpServerStatusService } from '../../platform/mcp/common/mcpServerStatusService.js';
import { IMcpServerManagementService } from '../../platform/mcp/common/mcpServerManagementService.js';
import { ITraceSettingsService } from '../../platform/trace/common/traceSettingsService.js';
import { IRemoteConnectionApi, IRemoteConnectionService, RemoteConnectionService } from '../../platform/remote/common/remoteConnectionService.js';
import { UnavailableRemoteConnectionApi } from '../../platform/remote/common/remoteConnectionService.js';
import type {
	INativeHostApi,
} from '../../platform/native/common/nativeHost.js';
import { MenuId } from '../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../platform/storage/common/storage.js';
import '../../platform/layout/browser/zIndexRegistry.js';
import { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import { type IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { getSingletonServiceDescriptors, InstantiationType } from '../../platform/instantiation/common/extensions.js';
import { IEmbedderTerminalService, type IEmbedderTerminalOptions } from '../services/terminal/common/embedderTerminalService.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { NotificationService } from '../services/notification/common/notificationService.js';
import { IAccessibleViewService, AccessibilityVerbositySettingId } from '../../platform/accessibility/browser/accessibleView.js';
import './media/notifications.css';
import { INotificationsCenter, NotificationsCenter } from './parts/notifications/notificationsCenter.js';
import { NotificationActionRunner } from './parts/notifications/notificationsCommands.js';
import { INotificationService } from '../../platform/notification/common/notification.js';
import { ProgressService } from '../services/progress/browser/progressService.js';
import { IProgressService } from '../../platform/progress/common/progress.js';
import { StatusbarHeight } from './parts/workbenchPartDimensions.js';
import { IMarkerService } from '../../platform/markers/common/markers.js';
import { MarkerService } from '../../platform/markers/common/markerService.js';
import type { IKeyboardLayoutProvider } from '../../platform/keyboardLayout/common/keyboardLayout.js';
import { BrowserDialogHandler } from './parts/dialogs/dialogHandler.js';
import {
	IDialogService,
	IFileDialogService,
	type IDialogHandler,
} from '../../platform/dialogs/common/dialogs.js';
import {
	AgentHostFileSystemProvider,
} from '../../platform/agentHost/common/agentHostFileSystemProvider.js';
import { AgentHostFileSystemService, IAgentHostFileSystemService } from '../services/agentHost/common/agentHostFileSystemService.js';
import { FileService } from '../../platform/files/common/fileService.js';
import { IQuickInputService } from '../../platform/quickinput/common/quickInput.js';
import type { HTMLFileSystemProvider } from '../../platform/files/browser/htmlFileSystemProvider.js';
import { ISystemFileTransferService } from '../../platform/files/common/systemFileTransferService.js';
import {
	FileNotFoundError,
	IFileService,
} from '../../platform/files/common/files.js';
import { DecorationsService } from '../services/decorations/browser/decorationsService.js';
import { IDecorationsService } from '../services/decorations/common/decorations.js';
import {
	IThemeService,
} from '../../platform/theme/common/themeService.js';
import { getWorkspaceFolderSessionDirectory, type IWorkspace, IWorkspaceContextService, WorkbenchState, workbenchStateFromWorkspace } from '../../platform/workspace/common/workspace.js';
import { ActivityBarPosition, WorkbenchConfiguration, type SideBarLocation, type WorkbenchLayoutStyle } from '../common/configuration.js';
import {
	type WorkbenchContributionHost,
	WorkbenchContributionsRegistry,
} from '../common/contributions.js';
import { measureWorkbenchContributions } from '../services/timer/browser/timerService.js';
import {
	IDialogsModel,
	IWorkbenchDialogHandler,
} from '../common/dialogs.js';
import { INativeHostService } from '../common/services.js';
import { FileDialogService } from '../services/dialogs/electron-browser/fileDialogService.js';
import { FileDialogService as BrowserFileDialogService } from '../services/dialogs/browser/fileDialogService.js';
import { IUserThemeService, type IUserThemeService as IUserThemeServiceContract, UnavailableUserThemeService } from '../common/userThemes.js';
import {
	ViewContainerLocation,
	ViewsRegistry,
	type IView,
} from '../common/views.js';
import { IStatusbarService } from '../services/statusbar/browser/statusbar.js';
import type { IWebWorkspaceClient } from '../services/workspaces/browser/appServerWebWorkspaceClient.js';
import { IHostService } from '../services/host/browser/host.js';
import { BrowserHostService } from '../services/host/browser/browserHostService.js';
import { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';
import { IViewDescriptorService } from '../common/views.js';
import { ViewDescriptorService } from '../services/views/browser/viewDescriptorService.js';
import { ViewDragAndDropController } from './dnd.js';
import { IViewsService } from '../services/views/common/viewsService.js';
import { ViewsService } from '../services/views/browser/viewsService.js';
import {
	WorkspaceService,
} from '../services/configuration/browser/configurationService.js';
import type { DialogService } from '../services/dialogs/common/dialogService.js';
import { WorkbenchContextKeysHandler } from './contextkeys.js';
import { WorkbenchThemeService } from '../services/themes/browser/workbenchThemeService.js';
import { IResourceIconRenderer, IResourceLabelService, ResourceLabelService } from './labels.js';
import { ILabelService } from '../../platform/label/common/label.js';
import '../services/label/common/labelService.js';
import { WorkbenchLayout, type WorkbenchDefaultLayout } from './layout.js';
import { IWorkbenchLayoutService, type WorkbenchPartId } from '../services/layout/browser/layoutService.js';
import type { BrowserStorageServiceOptions } from '../services/storage/browser/storageService.js';
import { SystemOutputService } from '../services/output/browser/systemOutputService.js';
import { IContentSearchService, IContentSearchConfigurationService } from '../../platform/search/common/search.js';
import { BrowserContentSearchService, FileContentSearchService } from '../../platform/search/browser/searchService.js';
import type { Part } from './part.js';
import { AuxiliaryBarPart } from './parts/auxiliarybar/auxiliaryBarPart.js';
import { ChatHostPart } from './parts/chat/chatHostPart.js';
import { EditorContextKeyController } from './parts/editor/editorContextKeys.js';
import { EditorOpenSupersededError, EditorPart, IEditorPart, type IEditorPartOptions } from './parts/editor/editorPart.js';
import { BreadcrumbsFilePicker, BreadcrumbsSymbolPicker } from './parts/editor/breadcrumbsPicker.js';
import { BreadcrumbsService, IBreadcrumbsService } from './parts/editor/breadcrumbs.js';
import { EditorWorkingCopyFileOperations } from './parts/editor/editorWorkingCopyFileOperations.js';
import { EditorParts, IEditorPartsService } from './parts/editor/editorParts.js';
import { HistoryService } from '../services/history/browser/historyService.js';
import { IHistoryService } from '../services/history/common/history.js';
import { EditorPanes } from './editor.js';
import { PanelPart } from './parts/panel/panelPart.js';
import { SidebarPart } from './parts/sidebar/sidebarPart.js';
import { ActivitybarPart } from './parts/activitybar/activitybarPart.js';
import { GlobalCompositeBar } from './parts/globalCompositeBar.js';
import { StatusbarPart, StatusbarService } from './parts/statusbar/statusbarPart.js';
import { BannerPart } from './parts/banner/bannerPart.js';
import { IBannerService } from '../services/banner/browser/bannerService.js';
import {
	BrowserTitlebarPart,
	type BrowserTitleService,
} from './parts/titlebar/titlebarPart.js';
import { PaneCompositePartService } from './parts/paneCompositePartService.js';
import { IPaneCompositePartService } from '../services/panecomposite/browser/panecomposite.js';
import { WorkbenchWindow } from './window.js';
import { BrowserAuxiliaryWindowService, IAuxiliaryWindowService } from '../services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import { ITerminalProcessService } from '../../platform/terminal/common/terminal.js';
import { ITextFileService } from '../services/textfile/common/textfiles.js';
import { TextFileService } from '../services/textfile/browser/textFileService.js';
import { Event } from '../../base/common/event.js';
import { AppServerExtensionService, type AppServerExtensionServiceOptions } from '../services/extensions/browser/appServerExtensionService.js';
import { IExtensionService } from '../services/extensions/common/extensionService.js';
import { AppServerRemoteAgentService } from '../services/remote/browser/appServerRemoteAgentService.js';
import { IAppServerRemoteAgentService } from '../services/remote/common/appServerRemoteAgentService.js';
import { ILanguageFeaturesService } from '../../editor/common/services/languageFeatures.js';
import { ICodeEditorService } from '../../editor/browser/services/codeEditorService.js';
import { CodeEditorService } from '../services/editor/browser/codeEditorService.js';
import { LanguageFeaturesService } from '../../editor/common/services/languageFeaturesService.js';
import { ILanguageService } from '../../editor/common/languages/language.js';
import { LanguageService } from '../../editor/common/services/languageService.js';
import { ILanguageConfigurationService } from '../../editor/common/languages/languageConfigurationRegistry.js';
import { ChatService } from '../services/chat/browser/chatService.js';
import { IChatService } from '../services/chat/common/chatService.js';
import { ICodebaseService } from '../../platform/codebase/common/codebaseService.js';
import { AppServerCodebaseService } from '../services/codebase/browser/appServerCodebaseService.js';
import { IToolSearchService } from '../../platform/toolSearch/common/toolSearchService.js';
import { IKeyboardLayoutService } from '../../platform/keyboardLayout/common/keyboardLayout.js';
import { IWorkspaceTrustApi, IWorkspaceTrustManagementService } from '../../platform/workspace/common/workspaceTrust.js';
import { WorkspaceTrustManagementService } from '../services/workspaces/common/workspaceTrust.js';
import { IConnectorService } from '../../platform/connectors/common/connectorService.js';
import { AppServerConnectorService } from '../services/connectors/browser/appServerConnectorService.js';
import { IAccountService } from '../../platform/accounts/common/accountService.js';
import { AppServerAccountService } from '../services/accounts/browser/appServerAccountService.js';
import { IIssueReporterService } from '../../platform/issue/common/issue.js';
import { IGitHubService } from '../../platform/github/common/githubService.js';
import { GitHubConnectionService } from '../services/accounts/browser/gitHubConnectionService.js';
import { IGitHubConnectionService } from '../services/accounts/common/gitHubConnectionService.js';
import { IPluginManagementService } from '../../platform/extensionManagement/common/pluginManagementService.js';
import { ILocalGitService } from '../../platform/git/common/localGitService.js';
import { AppServerPluginManagementService } from '../services/extensionManagement/browser/appServerPluginManagementService.js';
import { IExtensionManagementService } from '../../platform/extensionManagement/common/extensionManagementService.js';
import { AppServerExtensionManagementService } from '../services/extensionManagement/browser/appServerExtensionManagementService.js';
import { WebLanguagePacksService } from '../../platform/languagePacks/browser/languagePacks.js';
import { ILanguagePackService } from '../../platform/languagePacks/common/languagePacks.js';
import { ILocaleService } from '../services/localization/common/locale.js';
import { WorkbenchLocaleService } from '../services/localization/browser/localeService.js';
import { ILocalizationService } from '../services/localization/common/localizationService.js';
import { WorkbenchLocalizationService } from '../services/localization/browser/workbenchLocalizationService.js';
import { builtinLanguagePackSources, preinstalledLanguagePacks } from '../../../../.build/desktop/localization/localizationCatalogLoader.js';
import { AppServerToolSearchService } from '../services/toolSearch/browser/appServerToolSearchService.js';
import { ICodebaseSymbolsApi } from '../../platform/codebaseSymbols/common/codebaseSymbolsApi.js';
import { AccessibleViewInformationService, IAccessibleViewInformationService } from '../services/accessibility/common/accessibleViewInformationService.js';
import { NativeAccessibilityService } from '../services/accessibility/electron-browser/accessibilityService.js';
import { IUntitledTextEditorService, UntitledTextEditorService } from '../services/untitled/common/untitledTextEditorService.js';
import { UntitledTextEditorInput } from '../services/untitled/common/untitledTextEditorInput.js';
import { BrowserWorkingCopyService } from '../services/workingCopy/browser/browserWorkingCopyService.js';
import { ITitleService } from '../services/title/browser/titleService.js';
import { IWorkingCopyService } from '../services/workingCopy/common/workingCopyService.js';
import '../services/workingCopy/common/workingCopyFileService.js';
import { IWorkingCopyEditorService } from '../services/workingCopy/common/workingCopyEditorService.js';
import { IWorkingCopyBackupRestorer, matchesWorkingCopyBackup } from '../services/workingCopy/common/workingCopyBackupTracker.js';
import { IActivityService } from '../services/activity/common/activity.js';
import { ActivityService } from '../services/activity/browser/activityService.js';
import { WorkingCopyBackupTracker } from '../services/workingCopy/browser/workingCopyBackupTracker.js';
import { TEXT_FILE_WORKING_COPY_TYPE_ID } from '../services/workingCopy/common/workingCopy.js';
import { IWorkingCopyBackupService, workingCopyBackupKey, type WorkingCopyBackup } from '../services/workingCopy/common/workingCopyBackupService.js';
import { IFileTextModelService, ITextModelResourceService } from '../services/textmodelResolver/common/textModelResourceService.js';
import { IDocumentEditorTextModelService } from '../services/documentEditor/common/documentTypes.js';
import { DocumentEditorTextModelService } from '../services/documentEditor/browser/documentEditorTextModelService.js';
import { ITextModelService } from '../../editor/common/services/resolverService.js';
import { TextModelResolverService } from '../services/textmodelResolver/common/textModelResolverService.js';
import { IBulkEditService } from '../../editor/browser/services/bulkEditService.js';
import { getBrowserTextModelService } from '../services/textmodelResolver/browser/browserTextModelService.js';
import { getBrowserTextResourceStore } from '../contrib/codeEditor/browser/browserTextResourceStore.js';
import { ILanguageServerLifecycleService } from '../services/language/common/languageServerLifecycleService.js';
import { AppServerLanguageLifecycleService } from '../services/language/browser/appServerLanguageLifecycleService.js';
import { AppServerLanguageProviders } from '../services/language/browser/appServerLanguageProviders.js';
import { DiffService } from '../services/diff/browser/diffService.js';
import { IDiffService } from '../services/diff/common/diffService.js';
import { AppServerLanguageDiagnosticsService } from '../services/language/browser/appServerLanguageDiagnosticsService.js';
import { AppServerCodeIntelligenceDocumentService } from '../services/codeIntelligence/browser/appServerCodeIntelligenceDocumentService.js';
import { ICodeIntelligenceDocumentService } from '../services/codeIntelligence/common/codeIntelligenceDocumentService.js';
import { AppServerLanguageServerStatusService } from '../services/language/browser/appServerLanguageServerStatusService.js';
import { ILanguageDiagnosticsService } from '../services/language/common/languageDiagnosticsService.js';
import { LanguageDiagnosticsMarkerBridge } from '../services/language/browser/languageDiagnosticsMarkerBridge.js';
import { IOutputService } from '../services/output/common/output.js';
import { IWorkbenchHostService } from '../services/host/common/workbenchHostService.js';
import { BrowserEditorService } from '../services/editor/browser/browserEditorService.js';
import { IEditorService, type EditorOpenOptions, type EditorOpenTarget } from '../services/editor/common/editorService.js';
import type { StartupEditorRestoration, StartupEditorViewState } from '../services/editor/common/editorWorkingSet.js';
import { IUriIdentityService } from '../../platform/uriIdentity/common/uriIdentity.js';
import { TextEditorSelectionSource } from '../../platform/editor/common/editor.js';
import { IEditorGroupsService, type IEditorGroupsContainer } from '../services/editor/common/editorGroupsService.js';
import { startExtensionHost } from '../api/browser/extensionHost.contribution.js';
import { ISnippetsService } from '../contrib/snippets/browser/snippets.js';
import { ITerminalProfileService } from '../contrib/terminal/common/terminal.js';
import { setHoverDelegate } from '../../base/browser/ui/hover/hoverDelegate.js';
import { IMenuService } from '../../platform/actions/common/actions.js';
import { MenuService } from '../../platform/actions/common/menuService.js';
import { ICommandService } from '../../platform/commands/common/commands.js';
import { IContextKeyService, ContextKeyService } from '../../platform/contextkey/browser/contextKeyService.js';
import { IContextMenuService, IContextViewService } from '../../platform/contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../platform/contextview/browser/contextViewService.js';
import { HoverService, IHoverService } from '../../platform/hover/browser/hoverService.js';
import { IKeybindingService } from '../../platform/keybinding/common/keybinding.js';
import { IUserKeyboardLayoutService, UnavailableUserKeyboardLayoutService } from '../../platform/keyboardLayout/common/userKeyboardLayout.js';
import { IOpenerService } from '../../platform/opener/common/opener.js';
import { IMarkdownRendererService } from '../../platform/markdown/browser/markdownRenderer.js';
import { EditorMarkdownCodeBlockRenderer } from '../../editor/browser/widget/markdownRenderer/browser/editorMarkdownCodeBlockRenderer.js';
import { OpenerService } from '../../editor/browser/services/openerService.js';
import { IURLService } from '../../platform/url/common/url.js';
import { CommandService } from '../services/commands/common/commandService.js';
import { BrowserKeyboardLayoutService } from '../services/keybinding/browser/keyboardLayoutService.js';
import { WorkbenchKeybindingService } from '../services/keybinding/browser/keybindingService.js';
import { IKeyboardShortcutTroubleshootingService } from '../services/keybinding/common/keyboardShortcutTroubleshooting.js';
import { IPreferencesService } from '../services/preferences/common/preferences.js';
import { PreferencesService } from '../services/preferences/browser/preferencesService.js';
import '../services/quickinput/browser/quickInputService.js';
import type { IUserKeyboardLayoutApi } from '../../platform/keyboardLayout/common/userKeyboardLayout.js';
import { BrowserClipboardService } from '../services/clipboard/browser/clipboardService.js';
import { IClipboardService } from '../../platform/clipboard/common/clipboardService.js';

/** Capabilities that are attached when the host connection has been initialized. */
export interface IWorkbenchStartupHost {
	readonly api: IWorkbenchHost;
	readonly workspace?: IWorkspace;
	readonly workspaceDirectoriesReady?: Promise<void>;
	readonly createWorkingCopyBackupService: (services: IInstantiationService, workspaceId: string) => IWorkingCopyBackupService;
	readonly createTextDocumentHost?: (services: IInstantiationService) => IDisposable;
	readonly createBrowserHost?: (services: IInstantiationService) => IDisposable;
}

/** Host-specific inputs required to construct a workbench. */
export interface IStartWorkbenchOptions {
	/** Host-owned services are borrowed by this window's container before consumers are created. */
	readonly serviceCollection?: ServiceCollection;
	readonly productName: string;
	readonly environmentService: IWorkbenchEnvironmentService;
	readonly defaultLayout?: WorkbenchDefaultLayout;
	/** An embedded host may initialize only the contributions used by its UI. */
	readonly contributionIds?: readonly string[];
	/** Host-specific presentations share the registered views' identity, commands and layout. */
	readonly viewConstructors?: ReadonlyMap<string, SyncDescriptor<IView>>;
	readonly host: IWorkbenchStartupHost | Promise<IWorkbenchStartupHost>;
	/** Optional host-owned execution boundary; declarative extension assets remain available. */
	readonly extensionHost?: IExtensionHostApi;
	readonly browserFileSystemProvider?: HTMLFileSystemProvider;
	/** Ephemeral hosts may supply workspace storage without OS file access. */
	readonly workspaceFileSystemProvider?: IFileSystemProvider & IDisposable;
	readonly webWorkspaceClient?: IWebWorkspaceClient;
	readonly container: HTMLElement;
	readonly workspace: IWorkspace;
	/** The host selects its implementation; the Workbench supplies initialized window services. */
	readonly createLifecycleService: (services: IInstantiationService) => ILifecycleService & IDisposable;
	readonly createURLService: (services: InstantiationService) => IURLService & IDisposable;
	readonly createWindow?: (services: IInstantiationService) => IDisposable;
	/** Settles once the host has delivered its queued launch requests. */
	readonly startupFileRequestsReady?: Promise<void>;
	readonly createStorageService: (options: BrowserStorageServiceOptions) => Promise<IStorageService & IDisposable & { switchWorkspace(workspaceId: string): void | Promise<void>; }>;
	readonly createLogService: () => LogService;
	readonly initialConfiguration?: IConfigurationModel;
	readonly createUserDataFileSystemProvider: () => Promise<IFileSystemProvider & IDisposable>;
	readonly keyboardLayoutProvider?: IKeyboardLayoutProvider;
	readonly userKeyboardLayoutApi?: IUserKeyboardLayoutApi;
	readonly nativeHostApi?: INativeHostApi;
	readonly createHostColorSchemeService?: (services: IInstantiationService) => HostColorSchemeService & IDisposable;
	readonly clipboardService?: IClipboardService;
	readonly dialogHandler?: IDialogHandler;
	readonly userThemeService?: IUserThemeServiceContract;
	readonly createContextMenuService: (services: IInstantiationService) => IContextMenuService & IDisposable;
	readonly createAuxiliaryWindowService?: (ownerWindow: Window, root: HTMLElement, services: IInstantiationService) => IAuxiliaryWindowService;
	readonly createTitleService: (container: HTMLElement, productName: string, editorGroupsContainer: IEditorGroupsContainer, services: IInstantiationService) => BrowserTitleService;
}

interface WorkbenchFoundation {
	readonly lifetime: DisposableStore;
	readonly storage: Awaited<ReturnType<IStartWorkbenchOptions['createStorageService']>>;
	readonly logger: LogService;
	readonly files: FileService;
	readonly userProfile: UserDataProfileService;
	readonly workspace: WorkspaceService;
	readonly language: LanguageService;
	readonly colors: HostColorSchemeService;
	readonly theme: WorkbenchThemeService;
}

/** Starts the browser workbench and binds its commands to the initial UI. */
export async function startWorkbench({
	serviceCollection,
	productName,
	environmentService,
	defaultLayout,
	contributionIds,
	viewConstructors,
	host,
	extensionHost,
	browserFileSystemProvider,
	workspaceFileSystemProvider,
	webWorkspaceClient,
	container,
	workspace,
	createLifecycleService,
	createURLService,
	createWindow,
	startupFileRequestsReady,
	createStorageService,
	createLogService,
	initialConfiguration,
	createUserDataFileSystemProvider,
	keyboardLayoutProvider,
	userKeyboardLayoutApi,
	nativeHostApi,
	createHostColorSchemeService,
	clipboardService,
	dialogHandler,
	userThemeService,
	createContextMenuService,
	createTitleService,
	createAuxiliaryWindowService,
}: IStartWorkbenchOptions): Promise<Workbench> {
	const lifetime = new DisposableStore();
	const logger = lifetime.add(createLogService());
	// Dispose the local theme listeners before retiring the extension theme registrations.
	const extensionThemes = lifetime.add(new MutableDisposable<ExtensionColorThemeService>());
	const editorRestoration = new DeferredPromise<void>();
	const startupThemePreferences = new DeferredPromise<readonly string[]>();
	const startupThemeApplied = new DeferredPromise<void>();
	const hostReady = Promise.resolve(host).then(connection => {
		if (lifetime.isDisposed) throw new CancellationError();
		const { api } = connection;
		const themes = extensionThemes.value = new ExtensionColorThemeService(api.extensions, api.events);
		performance.mark('ash.workbench.themes-start');
		const themesReady = themes.start({
			preferences: startupThemePreferences.p,
			loadRemainingAfter: Promise.all([editorRestoration.p, startupThemeApplied.p]).then(() => undefined),
		}).then(() => { performance.mark('ash.workbench.themes-ready'); });
		void themesReady.catch(error => logger.error('startup', 'Extension color theme startup failed', error));
		return { connection, themes, themesReady };
	});
	void hostReady.catch(() => undefined);
	let wasInert: boolean | undefined;
	try {
		const ownerWindow = container.ownerDocument.defaultView;
		if (!ownerWindow) { throw new Error('Workbench requires an owner window'); }
		performance.mark('ash.workbench.profile-start');
		const storage = lifetime.add(await createStorageService({ ownerWindow, workspaceId: workspace.id }));
		const userDataFiles = lifetime.add(await createUserDataFileSystemProvider());
		const files = lifetime.add(new FileService());
		lifetime.add(files.registerProvider(Schemas.vscodeUserData, userDataFiles));
		const userProfile = new UserDataProfileService();
		const settingsReady = initialConfiguration ? Promise.resolve(initialConfiguration) : readInitialUserConfiguration(files, userProfile);
		const [settings, levels] = await Promise.all([settingsReady, readDefaultLogLevels(files, environmentService, logger)]);
		logger.setLevel(levels.default);
		serviceCollection ??= new ServiceCollection();
		serviceCollection.set(IDefaultLogLevelsService, new SyncDescriptor(DefaultLogLevelsService, [levels]));
		// These instances keep the same ownership when workspace capabilities are attached.
		using profileServices = new InstantiationService(new ServiceCollection(
			[IFileService, files],
			[ILogService, logger],
			[IUserDataProfileService, userProfile],
			[ITelemetryService, NullTelemetryService],
		));
		const workspaceContext = lifetime.add(profileServices.createInstance(WorkspaceService, { workspace, initialConfiguration: settings }));
		profileServices.registerInstance(IConfigurationService, workspaceContext);
		const language = lifetime.add(new LanguageService());
		profileServices.registerInstance(ILanguageService, language);
		if (nativeHostApi) {
			if (!createHostColorSchemeService) throw new Error('Desktop Workbench requires its system appearance service');
			profileServices.registerInstance(INativeHostService, nativeHostApi);
		}
		const colors = lifetime.add(createHostColorSchemeService ? createHostColorSchemeService(profileServices) : new BrowserHostColorSchemeService(ownerWindow));
		profileServices.registerInstance(IHostColorSchemeService, colors);
		const theme = lifetime.add(profileServices.createInstance(WorkbenchThemeService, container));
		theme.initialize();
		void startupThemePreferences.complete(theme.getColorThemePreferences());
		restoreWorkbenchFontInfo(ownerWindow, storage, workspaceContext, logger);
		const foundation: WorkbenchFoundation = { lifetime, storage, logger, files, userProfile, workspace: workspaceContext, language, colors, theme };
		performance.mark('ash.workbench.profile-ready');

		const { connection, themes, themesReady } = await hostReady;
		if (connection.workspace) {
			if (connection.workspace.id !== workspace.id) await storage.switchWorkspace(connection.workspace.id);
			workspaceContext.updateWorkspace(connection.workspace);
		}
		wasInert = container.inert;
		container.inert = true;
		return new Workbench(
			productName,
			defaultLayout,
			connection.api,
			extensionHost,
			container,
			foundation,
			createLifecycleService,
			keyboardLayoutProvider,
			userKeyboardLayoutApi,
			nativeHostApi,
			clipboardService,
			dialogHandler,
			userThemeService,
			createContextMenuService,
			createTitleService,
			createAuxiliaryWindowService,
			browserFileSystemProvider,
			workspaceFileSystemProvider,
			webWorkspaceClient,
			themes,
			themesReady,
			startupThemeApplied,
			editorRestoration,
			connection.createWorkingCopyBackupService,
			createWindow,
			connection.createTextDocumentHost,
			connection.createBrowserHost,
			createURLService,
			environmentService,
			serviceCollection,
			contributionIds,
			viewConstructors,
			connection.workspaceDirectoriesReady,
			startupFileRequestsReady,
		);
	} catch (error) {
		void startupThemePreferences.complete([]);
		void startupThemeApplied.complete();
		void editorRestoration.complete();
		logger.error('startup', 'Workbench startup failed', error);
		lifetime.dispose();
		throw error;
	} finally {
		if (wasInert !== undefined) container.inert = wasInert;
	}
}

async function readInitialUserConfiguration(files: IFileService, profile: UserDataProfileService): Promise<IConfigurationModel> {
	using settings = new UserSettings(profile.currentProfile.settingsResource, {}, extUriBiasedIgnorePathCase, files, new NullLoggerService());
	return (await settings.loadConfiguration()).toJSON();
}

function restoreWorkbenchFontInfo(ownerWindow: Window, storage: IStorageService, configuration: IConfigurationService, logger: ILogService): void {
	const saved = storage.get('editorFontInfo', StorageScope.APPLICATION);
	if (saved !== undefined) {
		try {
			const entries: unknown = JSON.parse(saved);
			if (!Array.isArray(entries)) throw new TypeError('Saved editor font information must be an array');
			FontMeasurements.restoreFontInfo(ownerWindow, entries);
		} catch (error) {
			storage.remove('editorFontInfo', StorageScope.APPLICATION);
			logger.warn('editor', 'Discarded invalid saved font information', error);
		}
	}
	FontMeasurements.readFontInfo(ownerWindow, createBareFontInfoFromRawSettings(
		configuration.getValue<IEditorOptions>('editor'), PixelRatio.getInstance(ownerWindow).value,
	));
}

/** Owns the renderer workbench, its parts, commands, and runtime layout. */
export class Workbench extends Disposable {
	public readonly window: {
		createTerminal(options: IEmbedderTerminalOptions): Promise<void>;
	};
	/** Resolves after dirty working copies are restored and AfterRestored contributions are active. */
	readonly whenRestored: Promise<void>;
	private readonly workspaceContext: WorkspaceService;
	private readonly configurationService: IConfigurationService;
	private readonly storage: IStorageService & { switchWorkspace(workspaceId: string): void | Promise<void>; };
	private readonly editor: IEditorPartsService;
	private readonly untitledTextEditorService: IUntitledTextEditorService;
	private readonly workbenchLayout: WorkbenchLayout;
	private readonly workingCopyBackups: IWorkingCopyBackupService;
	private readonly workingCopyBackupRestorer: IWorkingCopyBackupRestorer;
	private readonly workingCopyBackupTracker: WorkingCopyBackupTracker;
	private readonly workbenchWindow: WorkbenchWindow;
	private readonly logService: ILogService;
	private readonly lifecycleService: ILifecycleService;
	private readonly contributions: WorkbenchContributionHost;
	private readonly ownerWindow: Window;
	private restoreActiveViewContainers: (() => Promise<void>) | undefined;
	private workspaceSwitchQueue: Promise<void> = Promise.resolve();
	private previousUnexpectedError: { message: string | undefined; time: number; } = { message: undefined, time: 0 };

	constructor(
		productName: string,
		defaultLayout: WorkbenchDefaultLayout | undefined,
		api: IWorkbenchHost,
		extensionHost: IExtensionHostApi | undefined,
		workbenchRoot: HTMLElement,
		foundation: WorkbenchFoundation,
		createLifecycleService: (services: IInstantiationService) => ILifecycleService & IDisposable,
		keyboardLayoutProvider: IKeyboardLayoutProvider | undefined,
		userKeyboardLayoutApi: IUserKeyboardLayoutApi | undefined,
		nativeHostApi: INativeHostApi | undefined,
		clipboardService: IClipboardService | undefined,
		dialogHandler: IDialogHandler | undefined,
		userThemeService: IUserThemeServiceContract | undefined,
		createContextMenuService: (services: IInstantiationService) => IContextMenuService & IDisposable,
		createTitleService: IStartWorkbenchOptions['createTitleService'],
		createAuxiliaryWindowService: IStartWorkbenchOptions['createAuxiliaryWindowService'],
		browserFileSystemProvider: HTMLFileSystemProvider | undefined,
		workspaceFileSystemProvider: (IFileSystemProvider & IDisposable) | undefined,
		webWorkspaceClient: IWebWorkspaceClient | undefined,
		themes: ExtensionColorThemeService,
		themesReady: Promise<void>,
		startupThemeApplied: DeferredPromise<void>,
		editorRestoration: DeferredPromise<void>,
		createWorkingCopyBackupService: IWorkbenchStartupHost['createWorkingCopyBackupService'],
		createWindow: ((services: IInstantiationService) => IDisposable) | undefined,
		createTextDocumentHost: IWorkbenchStartupHost['createTextDocumentHost'],
		createBrowserHost: IWorkbenchStartupHost['createBrowserHost'],
		createURLService: IStartWorkbenchOptions['createURLService'],
		environmentService: IWorkbenchEnvironmentService,
		serviceCollection = new ServiceCollection(),
		contributionIds?: readonly string[],
		viewConstructors?: IStartWorkbenchOptions['viewConstructors'],
		workspaceDirectoriesReady = Promise.resolve(),
		startupFileRequestsReady = Promise.resolve(),
	) {
		super();
		performance.mark('ash.workbench.constructor-start');
		const { lifetime, storage, logger: logService, files: fileService, userProfile, workspace: workspaceContext, language: languageService, colors: hostColors, theme: themeService } = foundation;
		this._register(lifetime);
		const workspace = workspaceContext.getWorkspace();
		this._register(toDisposable(() => {
			void startupThemeApplied.complete();
			void editorRestoration.complete();
		}));
		if (clipboardService) {
			serviceCollection.set(IClipboardService, clipboardService);
		}
		if (!nativeHostApi && !serviceCollection.has(IHostService)) {
			serviceCollection.set(IHostService, new SyncDescriptor(BrowserHostService, [{
				workspaceProvider: browserFileSystemProvider ? {
					kind: 'local', provider: browserFileSystemProvider, updateWorkspace: async (next: IWorkspace, preserveEditors = false) => {
						services.get(IWorkspaceEditingService).validateFolders(next.folders.map(folder => folder.uri));
						await this.updateWorkspace(next, preserveEditors);
					},
				} : webWorkspaceClient ? {
					kind: 'server', client: webWorkspaceClient,
					validateFolders: (folders: readonly URI[]) => services.get(IWorkspaceEditingService).validateFolders(folders),
					updateWorkspace: async (next: IWorkspace, preserveEditors = false) => {
						services.get(IWorkspaceEditingService).validateFolders(next.folders.map(folder => folder.uri));
						try { await this.updateWorkspace(next, preserveEditors); }
						catch (error) {
							const current = this.workspaceContext.getWorkspace();
							if (current.id === next.id && current.configuration?.toString() === next.configuration?.toString()
								&& current.folders.length === next.folders.length
								&& current.folders.every((folder, index) => folder.id === next.folders[index]!.id && folder.uri.toString() === next.folders[index]!.uri.toString())) {
								throw new WorkspaceTransitionCommittedError(localize('workspace.committedRecovery', 'The workspace changed. Some window state still needs to be restored.'), error);
							}
							throw error;
						}
					},
					prepareSwitch: async () => {
						await this.workingCopyBackupTracker.flush();
						if (!await this.editor.closeAllEditors({ reason: 'reset' })) return false;
						await this.workingCopyBackupTracker.flush();
						await this.storage.flush(WillSaveStateReason.WORKSPACE_CHANGE);
						return true;
					},
				} : undefined,
			}], true));
		}
		for (const [id, descriptor] of getSingletonServiceDescriptors()) {
			if (!serviceCollection.has(id)) { serviceCollection.set(id, descriptor); }
		}
		const hostPolicies = new ServiceCollection(...[...serviceCollection.entries()].filter(([id]) => id === IPolicyService));
		const windowServices = new ServiceCollection(...[...serviceCollection.entries()].filter(([id]) => id !== IPolicyService));
		const hostServices = this._register(new InstantiationService(hostPolicies));
		const services = this._register(hostServices.createChild(windowServices));
		services.registerInstance(IStorageService, storage);
		if (!services.has(ISecretStorageService)) services.registerInstance(ISecretStorageService, this._register(new BaseSecretStorageService()));
		const extensionManagementService = this._register(new AppServerExtensionManagementService(api.extensionManagement, api.events));
		services.registerInstance(IExtensionManagementService, extensionManagementService);
		const enablement = this._register(services.createInstance(GlobalExtensionEnablementService));
		services.registerInstance(IGlobalExtensionEnablementService, enablement);
		// PDF reading belongs to the Agents Window, including installed packages and Chat previews.
		const enabledExtensions = withEnabledBuiltInExtensions(api.extensions, enablement, extensionManagementService, extension => extension.id !== 'ash.pdf-viewer' && !isAcademyExtension(extension.id));
		services.registerInstance(IWorkbenchEnvironmentService, environmentService);
		const embedderTerminals = services.get(IEmbedderTerminalService);
		this.window = {
			createTerminal: async options => {
				this.assertNotDisposed();
				embedderTerminals.createTerminal(options);
			},
		};
		// Editor contributions can resolve data-channel enablement while Parts are being constructed.
		const contextKeys = this._register(new ContextKeyService());
		services.registerInstance(IContextKeyService, contextKeys);
		const instantiationService = services;
		this.logService = logService;
		this.registerErrorHandler(logService);
		services.registerInstance(ILogService, logService);
		if (!services.has(ILoggerService)) services.registerInstance(ILoggerService, logService);
		Object.assign(services.get(IWorkbenchEnvironmentService), { userHome: api.localUserHome, userRoamingDataHome: api.userDataHome });
		services.registerInstance(IAgentConnection, api);
		services.registerInstance(ISymphonyBackendService, api.symphony);
		services.registerInstance(IRemoteAgentHostService, api.agentHosts ?? new NullRemoteAgentHostService());
		services.registerSingleton(IAgentHostConnectionsService, () => services.createInstance(AgentHostConnectionsService));
		services.registerInstance(IMessageHistoryService, api.messageHistory);
		services.registerInstance(IExtensionResourceLoaderService, enabledExtensions.resources);
		services.registerInstance(IExtensionApi, enabledExtensions);
		services.registerInstance(IExtensionBackendApi, api.extensionBackend);
		services.registerInstance(IUserDataProfileService, userProfile);
		services.registerInstance(IFileService, fileService);
		const configuration = workspaceContext;
		this.configurationService = configuration;
		services.registerInstance(IConfigurationService, configuration);
		this.workspaceContext = workspaceContext;
		services.registerInstance(IWorkspaceContextService, workspaceContext);
		const lifecycleService = this.lifecycleService = this._register(createLifecycleService(services));
		services.registerInstance(ILifecycleService, lifecycleService);

		AppServerAvailableContext.bindTo(contextKeys).set(api.appServer.isAvailable);
		services.registerInstance(IVoiceCodeTranscriptionBackendService, api.dictation);
		services.registerInstance(IAgentVoiceService, api.agentVoice);
		const localTranscription = api.localTranscription ?? this._register(new NullLocalTranscriptionService());
		services.registerInstance(ILocalTranscriptionService, localTranscription);
		services.registerInstance(ILocalTranscriptionModelService, api.localTranscriptionModels ?? (localTranscription instanceof NullLocalTranscriptionService ? localTranscription : this._register(new NullLocalTranscriptionService())));
		services.registerInstance(IAgentCapabilitiesService, api.agentCapabilities);
		services.registerInstance(IAgentToolCatalogApi, api.agentToolCatalog);
		services.registerInstance(IMcpServerStatusService, api.mcpServerStatus);
		services.registerInstance(IMcpServerManagementService, api.mcpServerManagement);
		services.registerInstance(ITraceSettingsService, api.traceSettings);
		services.registerInstance(IAgentExecutionSettingsService, api.executionSettings);
		services.registerInstance(INetworkDiagnosticsService, api.networkDiagnostics);
		services.registerInstance(IContentSearchConfigurationService, api.contentSearchConfiguration);
		services.registerInstance(IAppServerHookApi, api.hooks);
		const commandService = this._register(new CommandService(services));
		services.registerInstance(ICommandService, commandService);
		services.registerInstance(ITelemetryService, NullTelemetryService);
		services.registerInstance(ICodebaseSymbolsApi, api.codebaseSymbols);
		services.registerInstance(ISyntaxApi, api.syntax);
		services.registerInstance(IDebugAdapterProcessService, api.debugAdapter);
		services.registerInstance(IAssetService, api.assets);
		services.registerInstance(IProjectService, api.projects);
		services.registerInstance(ITestExecutionService, api.testing);
		services.registerInstance(IApprovalEnvironmentService, api.approvalEnvironment);
		if (api.memories) { services.registerInstance(IMemoriesService, api.memories); }
		if (api.memoryDiagnostics) { services.registerInstance(IMemoryDiagnosticsService, api.memoryDiagnostics); }
		if (api.channels) services.registerInstance(IChannelService, api.channels);
		if (api.calls) { services.registerInstance(ICallService, api.calls); }
		if (!services.has(IBrowserPasswordService)) { services.registerInstance(IBrowserPasswordService, UnavailableBrowserPasswordService); }
		services.registerInstance(AppServerApiId, api.appServer);
		const remoteAgentService = this._register(services.createInstance(AppServerRemoteAgentService, { remoteApi: api.remote }));
		services.registerInstance(IAppServerRemoteAgentService, remoteAgentService);
		services.registerInstance(IRemoteConnectionApi, api.remoteConnections ?? UnavailableRemoteConnectionApi);
		services.registerSingleton(IRemoteConnectionService, () => services.createInstance(RemoteConnectionService));
		services.registerSingleton(ICollabService, () => services.createInstance(CollabService, new AppServerCollabService(api.collab, api.events)));
		services.registerSingleton(IBufferCollabService, () => services.createInstance(BufferCollabService));
		const dialogService = services.get(IDialogService) as DialogService;
		services.registerInstance(IDialogsModel, dialogService.model);
		if (nativeHostApi) {
			services.registerInstance(INativeHostService, nativeHostApi);
			services.registerSingleton(IFileDialogService, () => services.createInstance(FileDialogService));
		}
		if (browserFileSystemProvider) this._register(browserFileSystemProvider);
		if (browserFileSystemProvider) {
			services.registerInstance(IFileDialogService, services.createInstance(BrowserFileDialogService, {
				kind: 'local',
				provider: browserFileSystemProvider,
				pickDirectory: (startIn: FileSystemDirectoryHandle | undefined) => (window as unknown as { showDirectoryPicker: (options?: { startIn?: FileSystemDirectoryHandle; }) => Promise<FileSystemDirectoryHandle>; }).showDirectoryPicker(startIn ? { startIn } : undefined),
				quickInput: () => services.get(IQuickInputService),
				fileService: () => services.get(IFileService),
				workspaceRoot: () => services.get(IWorkspaceContextService).getWorkspace().folders[0]?.uri,
			}, () => services.get(IDialogService)));
		} else if (webWorkspaceClient) {
			services.registerInstance(IFileDialogService, services.createInstance(BrowserFileDialogService, {
				kind: 'server',
				client: webWorkspaceClient,
				quickInput: () => services.get(IQuickInputService),
				fileService: () => services.get(IFileService),
				workspaceRoot: () => services.get(IWorkspaceContextService).getWorkspace().folders[0]?.uri,
			}, () => services.get(IDialogService)));
		}
		const labelService = services.get(ILabelService);
		services.registerInstance(IDecorationsService, this._register(services.createInstance(DecorationsService, workbenchRoot.ownerDocument)));
		services.registerInstance(ServerEventApiId, api.events);
		services.registerInstance(IWorkspaceTrustApi, api.workspaceTrust);
		const workspaceTrustService = this._register(services.createInstance(WorkspaceTrustManagementService));
		services.registerInstance(IWorkspaceTrustManagementService, workspaceTrustService);
		// Hosts can disable executable extensions while keeping declarative assets.
		// Otherwise browser packages execute in Workers and server packages keep their process host.
		services.registerInstance(IExtensionHostApi, extensionHost ?? this._register(services.createInstance(WebWorkerExtensionHost, enabledExtensions, api.extensionHost)));
		const workspaceFileService = new AgentHostFileSystemProvider({
			configurationFiles: api.workspaceConfigurationFiles,
			configuration: () => workspaceContext.getWorkspace().configuration,
			api: api.fs,
			resourceApi: api.resource,
			directories: () => workspaceContext.getWorkspace().folders.map(folder => {
				const session = getWorkspaceFolderSessionDirectory(folder);
				return { uri: folder.uri, target: session ? { type: 'session', ...session } : { type: 'environment', dirId: folder.id } };
			}),
			isConnectionReady: () => !api.appServer.recovery || api.appServer.recovery.status === 'idle',
			onDidChange: listener => {
				const subscriptions = new DisposableStore();
				const recovery = api.appServer.recovery;
				if (recovery) subscriptions.add(recovery.onDidChange(() => {
					// Directory authorization can recover without replacing the file connection.
					if (recovery.status === 'idle') listener({ type: 'rescanRequired' });
				}));
				return subscriptions;
			},
		});
		this._register(workspaceFileService);
		if (workspaceFileSystemProvider) this._register(workspaceFileSystemProvider);
		const agentHostFiles = this._register(services.createInstance(AgentHostFileSystemService, workspaceFileService, workspaceFileSystemProvider ?? browserFileSystemProvider));
		services.registerInstance(IAgentHostFileSystemService, agentHostFiles);
		services.registerInstance(ISystemFileTransferService, workspaceFileService);
		const languagePackService = this._register(services.createInstance(WebLanguagePacksService, builtinLanguagePackSources, preinstalledLanguagePacks));
		services.registerInstance(ILanguagePackService, languagePackService);
		const textFileService = this._register(services.createInstance(TextFileService));
		themes.watchSourceSaves(textFileService);
		services.registerInstance(ITextFileService, textFileService);
		const workingCopyService = this._register(services.createInstance(BrowserWorkingCopyService));
		services.registerInstance(IWorkingCopyService, workingCopyService);
		const documentTextModelService = this._register(services.createInstance(DocumentEditorTextModelService));
		services.registerInstance(IDocumentEditorTextModelService, documentTextModelService);
		const untitledTextEditorService = this._register(services.createInstance(UntitledTextEditorService));
		this.untitledTextEditorService = untitledTextEditorService;
		services.registerInstance(IUntitledTextEditorService, untitledTextEditorService);
		const workingCopyBackups = this._register(createWorkingCopyBackupService(services, workspace.id));
		this.workingCopyBackups = workingCopyBackups;
		services.registerInstance(IWorkingCopyBackupService, workingCopyBackups);
		this.workingCopyBackupRestorer = services.get(IWorkingCopyBackupRestorer);
		services.registerInstance(ILanguageService, languageService);
		const languageConfigurationService = services.get(ILanguageConfigurationService);
		const languageFeaturesService = this._register(new LanguageFeaturesService());
		services.registerInstance(ILanguageFeaturesService, languageFeaturesService);
		services.registerSingleton(IModelService, () => new ModelService(configuration, services.get(ITextResourcePropertiesService), languageService, languageFeaturesService, languageConfigurationService));
		// Markdown and opener services receive this before EditorParts exists;
		// defer construction until an editor operation needs the completed Parts.
		services.registerSingleton(ICodeEditorService, () => services.createInstance(CodeEditorService), { instantiation: InstantiationType.Delayed });
		services.registerSingleton(IInlineCompletionsService, () => services.createInstance(InlineCompletionsService));
		const treeSitterLibrary = this._register(services.createInstance(TreeSitterLibraryService));
		services.registerInstance(ITreeSitterLibraryService, treeSitterLibrary);
		this._register(new TreeSitterSyntaxProviders(languageFeaturesService, treeSitterLibrary));
		services.registerSingleton(ICodeHighlightingService, () => services.createInstance(CodeHighlightingService));
		const textResourceStore = getBrowserTextResourceStore(textFileService);
		const textModelService = this._register(getBrowserTextModelService(textResourceStore, services, {
			languageService,
			languageConfigurationService,
			languageFeaturesService,
			createSyntaxSession: model => createTreeSitterSyntaxSession(model, configuration, treeSitterLibrary, themeService),
			onDidChangeSyntaxBackend: Event.any(
				treeSitterLibrary.onDidChange,
				// Models subscribe after the window's theme service has been initialized.
				(listener, thisArgs, disposables) => themeService.onDidColorThemeChange(() => listener.call(thisArgs, undefined), undefined, disposables),
				(listener, thisArgs, disposables) => configuration.onDidChangeConfiguration(event => {
					if (event.affectsConfiguration('editor.experimental.treeSitterTelemetry')) listener.call(thisArgs, undefined);
				}, undefined, disposables),
			),
		}));
		services.registerInstance(ITextModelResourceService, textModelService);
		services.registerInstance(IFileTextModelService, textModelService);
		services.registerSingleton(IKeybindingEditingService, () => services.createInstance(KeybindingsEditingService));
		services.registerSingleton(ITextModelService, () => services.createInstance(TextModelResolverService));
		const bulkEditService = services.get(IBulkEditService);
		// Only the desktop host may inspect directory grants. Web language requests
		// are authorized by the server for the authenticated workspace.
		const checkWorkspaceTrust = !!nativeHostApi;
		services.registerInstance(ILanguageServerService, api.languageServers);
		services.registerSingleton(ILanguageServerLifecycleService, () => services.createInstance(AppServerLanguageLifecycleService));
		const languageLifecycle = api.appServer.isAvailable ? services.get(ILanguageServerLifecycleService) : undefined;
		const diffService = services.createInstance(DiffService);
		services.registerInstance(IDiffService, diffService);
		services.registerSingleton(ICodeIntelligenceDocumentService, () => new AppServerCodeIntelligenceDocumentService(api.codebaseSymbols));
		// Disconnected hosts render local syntax without backend document synchronization.
		const createDiagnostics = () => services.createInstance(AppServerLanguageDiagnosticsService, api.language, services.get(ICodeIntelligenceDocumentService), checkWorkspaceTrust);
		const languageDiagnosticsService = api.appServer.isAvailable ? this._register(createDiagnostics()) : undefined;
		if (languageDiagnosticsService) services.registerInstance(ILanguageDiagnosticsService, languageDiagnosticsService);
		else services.registerSingleton(ILanguageDiagnosticsService, createDiagnostics);
		const languageProviders = api.appServer.isAvailable ? this._register(services.createInstance(AppServerLanguageProviders, api.language, { checkWorkspaceTrust })) : undefined;
		const markerService = this._register(new MarkerService());
		services.registerInstance(IMarkerService, markerService);
		services.registerSingleton(IMarkerDecorationsService, () => services.createInstance(MarkerDecorationsService));
		if (languageDiagnosticsService) this._register(new LanguageDiagnosticsMarkerBridge(languageDiagnosticsService, markerService));
		const extensionService = this._register(services.createInstance(AppServerExtensionService, {
			api: enabledExtensions, eventApi: api.events, languageService, languageConfigurationService,
			loadStartupAssetsAfter: editorRestoration.p,
			replaceTreeSitterGrammars: grammars => treeSitterLibrary.replaceExtensionGrammars(grammars),
		} satisfies AppServerExtensionServiceOptions));
		services.registerInstance(IExtensionService, extensionService);
		services.get(ISnippetsService);
		const extensionReady = extensionService.start();
		const editorDeclarationsReady = extensionService.whenEditorContributionsReady();
		void extensionReady.catch(error => logService.error('extensions', 'Declarative extension activation failed', error));
		services.registerInstance(IFileSearchService, api.appServer.isAvailable ? api.fileSearch : this._register(services.createInstance(BrowserFileSearchService)));
		services.registerInstance(
			IContentSearchService,
			api.appServer.isAvailable ? new BrowserContentSearchService(api.contentSearch) : new FileContentSearchService(fileService),
		);
		services.registerInstance(ISearchService, this._register(services.createInstance(SearchService)));
		services.registerInstance(ITerminalProcessService, api.terminal);
		services.registerInstance(ICodebaseService, new AppServerCodebaseService(api.codebase));
		services.registerInstance(IConnectorService, this._register(new AppServerConnectorService(api.connectors, api.events)));
		services.registerInstance(IAccountService, this._register(new AppServerAccountService(api.accounts, api.events)));
		services.registerInstance(IIssueReporterService, api.issueReporter);
		services.registerInstance(IGitHubService, api.github);
		services.registerInstance(ILocalGitService, api.localGit);
		services.registerInstance(IPluginManagementService, this._register(services.createInstance(AppServerPluginManagementService, api.plugins, api.events)));
		services.registerInstance(IAppServerSkillApi, api.skills);
		services.registerSingleton(IPromptsService, () => services.createInstance(PromptsService));
		services.registerInstance(IInstructionService, api.instructions);
		services.registerInstance(IToolSearchService, new AppServerToolSearchService(api.toolSearch));
		const workbenchState = workspaceContext.getWorkbenchState();
		const workbenchWindow = this._register(services.createInstance(WorkbenchWindow, {
			root: workbenchRoot,
			workbenchState,
		}));
		services.registerInstance(IWorkbenchHostService, workbenchWindow);
		const ownerDocument = workbenchWindow.ownerDocument;

		const localizationService = this._register(new WorkbenchLocalizationService());
		services.registerInstance(ILocalizationService, localizationService);
		const ownerWindow = ownerDocument.defaultView;
		if (!ownerWindow) {
			throw new Error('Workbench requires an owner window');
		}
		this.ownerWindow = ownerWindow;
		const feedbackHost = ownerDocument.createElement('div');
		feedbackHost.className = 'ash-feedback-host';
		feedbackHost.style.setProperty('--ash-feedback-statusbar-height', `${StatusbarHeight}px`);
		workbenchRoot.append(feedbackHost);
		this._register(toDisposable(() => feedbackHost.remove()));
		const notificationService = this._register(services.createInstance(NotificationService));
		services.registerInstance(INotificationService, notificationService);
		const statusbarService = this._register(new StatusbarService());
		services.registerInstance(IStatusbarService, statusbarService);
		services.registerSingleton(IProgressService, () => services.createInstance(ProgressService), { instantiation: InstantiationType.Delayed });
		if (!services.has(IClipboardService)) {
			services.registerSingleton(IClipboardService, () => services.createInstance(BrowserClipboardService), { instantiation: InstantiationType.Delayed });
		}
		const workingCopyBackupTracker = this._register(new WorkingCopyBackupTracker(workingCopyService, workingCopyBackups, ownerWindow, undefined, resource => textModelService.hasPendingSaveRecovery(resource)));
		this.workingCopyBackupTracker = workingCopyBackupTracker;
		this._register(textModelService.addSaveCompletionParticipant({ prepare: (model, signal, recovery) => workingCopyBackupTracker.prepareSave(model, signal, recovery) }));
		if (!nativeHostApi) {
			const onBeforeUnload = (event: BeforeUnloadEvent) => {
				if (!textModelService.hasPendingSaveRecovery()) return;
				event.preventDefault();
				event.returnValue = '';
			};
			ownerWindow.addEventListener('beforeunload', onBeforeUnload);
			this._register(toDisposable(() => ownerWindow.removeEventListener('beforeunload', onBeforeUnload)));
		}
		this.workbenchWindow = workbenchWindow;
		this.storage = storage;
		services.registerInstance(ILocaleService, this._register(services.createInstance(WorkbenchLocaleService)));
		services.registerInstance(IHostColorSchemeService, hostColors);
		services.registerInstance(IThemeService, themeService);
		services.registerInstance(IWorkbenchThemeService, themeService);
		this._register(languageFeaturesService.syntaxProvider.register(createCodeHighlightingProvider(services.get(ICodeHighlightingService))));
		const auxiliaryWindows = this._register(createAuxiliaryWindowService ? createAuxiliaryWindowService(ownerWindow, workbenchRoot, services) : services.createInstance(BrowserAuxiliaryWindowService, ownerWindow, workbenchRoot));
		services.registerInstance(IAuxiliaryWindowService, auxiliaryWindows);
		const chatAvailable = ViewsRegistry.getDefaultViewContainer(ViewContainerLocation.Chat) !== undefined;
		const layoutService = this._register(services.createInstance(WorkbenchLayout, workbenchRoot, {
			workbenchState,
			defaultLayout,
			chatAvailable,
			focus: () => this.editor.focus(),
		}));
		this.workbenchLayout = layoutService;
		services.registerInstance(IWorkbenchLayoutService, layoutService);
		services.registerInstance(IAgentModelsService, api.model);
		services.registerInstance(ISecretStorageStatusService, api.secretStorage);
		services.registerInstance(IAgentHostInputCompletionService, api.completions);
		services.registerInstance(IAgentSessionService, api.session);
		services.registerInstance(IAgentThreadService, api.thread);
		services.registerInstance(IAgentTurnService, api.turn);
		services.registerInstance(ITurnChangesApi, api.turnChanges);
		if (!services.has(IChatService)) services.registerSingleton(IChatService, () => services.createInstance(ChatService));
		services.registerInstance(ILanguageModelsConfigurationService, this._register(services.createInstance(LanguageModelsConfigurationService, ChatModelPreferences)));
		services.registerInstance(ILanguageModelsService, this._register(services.createInstance(LanguageModelsService)));
		const saveFontInfo = (): void => {
			const entries = FontMeasurements.serializeFontInfo(ownerWindow);
			if (entries !== undefined) {
				storage.store('editorFontInfo', JSON.stringify(entries), StorageScope.APPLICATION, StorageTarget.MACHINE);
			}
		};
		this._register(storage.onWillSaveState(() => {
			if (!lifecycleService.willShutdown) saveFontInfo();
		}));
		this._register(toDisposable(() => {
			if (!lifecycleService.willShutdown) saveFontInfo();
		}));
		this._register(lifecycleService.onBeforeShutdown(event => {
			// Page teardown clears font caches before async shutdown joins complete.
			saveFontInfo();
			event.veto(textModelService.waitForSaveRecovery().then(() => false), 'text save recovery');
			if (event.reason === 'load') event.veto(editorParts.confirmCloseAllEditors().then(confirmed => !confirmed), 'workspace editor changes');
			event.veto(workingCopyBackupTracker.flush().then(() => false), 'working-copy backup flush');
		}));
		this._register(lifecycleService.onBeforeShutdownError(event => {
			// pagehide forcibly disposes even before final joins; keep the previous valid backup through editor teardown.
			if (event.reason === 'pageHide') workingCopyBackupTracker.completeShutdown();
		}));
		this._register(lifecycleService.onWillShutdown(event => {
			// UI state is best effort; unsaved content has its own required backup join below.
			event.join(storage.flush(WillSaveStateReason.SHUTDOWN).catch(error => logService.error('storage', 'Could not save Workbench state during shutdown', error)), 'Workbench storage flush');
			event.join(() => workingCopyBackupTracker.shutdown(), 'Working-copy backup drain', () => workingCopyBackupTracker.isShutdownCurrent);
		}));
		this._register(lifecycleService.onDidShutdown(() => workingCopyBackupTracker.completeShutdown()));
		this._register(lifecycleService.onDidShutdownError(reason => {
			// pagehide hosts dispose even on failure; resuming there would race a closing database.
			if (reason !== 'pageHide') workingCopyBackupTracker.cancelShutdown();
		}));
		const outputService = services.get(IOutputService);
		services.get(IDefaultLogLevelsService);
		const systemOutputService = this._register(new SystemOutputService(outputService, api.appServer, logService, services.get(ILoggerService).files));
		this._register(logService.registerSink(systemOutputService, true));
		services.registerInstance(IAccessibleViewInformationService, this._register(new AccessibleViewInformationService(storage)));
		services.registerInstance(IUserThemeService, userThemeService ?? UnavailableUserThemeService);
		services.registerInstance(IResourceIconRenderer, themeService);
		services.registerInstance(IResourceLabelService, services.createInstance(ResourceLabelService));
		services.registerInstance(
			IWorkbenchDialogHandler,
			dialogHandler ?? new BrowserDialogHandler(workbenchRoot),
		);
		services.registerSingleton(IOpenerService, () => {
			const openerService = services.createInstance(OpenerService);
			if (nativeHostApi) {
				openerService.setDefaultExternalOpener({ openExternal: href => nativeHostApi.openExternal(href) });
			}
			return openerService;
		});
		services.registerSingleton(IURLService, () => createURLService(services));
		const userKeyboardLayoutService = userKeyboardLayoutApi ?? UnavailableUserKeyboardLayoutService;
		services.registerInstance(IUserKeyboardLayoutService, userKeyboardLayoutService);
		const notificationActionRunner = this._register(services.createInstance(NotificationActionRunner));
		const keyboardLayoutService = this._register(new BrowserKeyboardLayoutService({
			navigator: ownerWindow.navigator,
			configurationService: configuration,
			layoutProvider: keyboardLayoutProvider,
			userLayoutProvider: userKeyboardLayoutService,
		}));
		services.registerInstance(IKeyboardLayoutService, keyboardLayoutService);
		const keybindings = this._register(services.createInstance(WorkbenchKeybindingService, {
			ownerDocument: workbenchRoot.ownerDocument,
			commandService,
			contextKeyService: contextKeys,
			keyboardLayoutService,
			statusbarService,
		}));
		services.registerInstance(IKeybindingService, keybindings);
		const keybindingsReady = keybindings.initialize().catch(error => { notificationService.warn(localize({ bundle: 'ash', key: 'keybindings.invalid' }, 'Could not load keybindings.json: {0}', getErrorMessage(error))); });
		services.registerInstance(IKeyboardShortcutTroubleshootingService, keybindings);
		const menus = new MenuService(commandService, contextKeys);
		services.registerInstance(IMenuService, menus);
		const contextViews = this._register(new BrowserContextViewService(layoutService.activeContainer, layoutService));
		services.registerInstance(IContextViewService, contextViews);
		services.registerSingleton(IPreferencesService, () => services.createInstance(PreferencesService));
		const contextMenus = this._register(createContextMenuService(services));
		services.registerInstance(IContextMenuService, contextMenus);
		const hoverService = this._register(new HoverService(configuration, contextViews, contextMenus));
		services.registerInstance(IHoverService, hoverService);
		this._register(setHoverDelegate(hoverService));
		const systemPolicies = hostServices.has(IPolicyService) ? hostServices.get(IPolicyService) : new NullPolicyService();
		const accountPolicies = this._register(services.createInstance(AccountPolicyService));
		services.registerInstance(IAccountPolicyService, accountPolicies);
		const policies = this._register(new MultiplexPolicyService([systemPolicies, accountPolicies]));
		services.registerInstance(IPolicyService, policies);
		// Language-server initialization consumes extension-contributed defaults too.
		// Starting earlier can launch expensive server work with upstream defaults.
		const workspaceConfigurationReady = workspaceDirectoriesReady.then(() => {
			if (!this.isDisposed) return configuration.initialize(fileService, policies, workingCopyService);
		});
		void Promise.all([workspaceConfigurationReady, extensionReady]).then(() => {
			if (this.isDisposed) return;
			languageLifecycle?.start();
			languageProviders?.start();
			languageDiagnosticsService?.start();
		}).catch(error => logService.error('startup', 'Language service startup failed', error));
		void Promise.all([workspaceConfigurationReady, themesReady]).then(async () => {
			if (!this.isDisposed) await themes.ensureStartupTheme(themeService.getColorThemePreferences());
		}).catch(error => logService.error('startup', 'Workspace color theme startup failed', error))
			.finally(() => startupThemeApplied.complete());
		// Language-specific defaults can affect save participants even for models
		// opened before their language declaration arrives.
		const saveConfigurationReady = Promise.allSettled([workspaceConfigurationReady, editorDeclarationsReady]);
		this._register(textModelService.addSaveParticipant({
			participate: async (_model, _reason, signal) => { await raceCancellationError(saveConfigurationReady, signal); },
		}));
		const accessibilityService = this._register(nativeHostApi
			? services.createInstance(NativeAccessibilityService, workbenchRoot)
			: new AccessibilityService({
				root: workbenchRoot,
				contextKeyService: contextKeys,
				configurationService: configuration,
			}));
		services.registerInstance(IAccessibilityService, accessibilityService);
		services.registerSingleton(ILanguageServerStatusService, () => services.createInstance(AppServerLanguageServerStatusService));
		const notificationsCenter = this._register(services.createInstance(NotificationsCenter, workbenchRoot, notificationService.model, feedbackHost, notificationActionRunner, statusbarService, () => services.get(IAccessibleViewService).getOpenAriaHint(AccessibilityVerbositySettingId.Notifications)));
		services.registerInstance(INotificationsCenter, notificationsCenter);
		services.registerInstance(IGitHubConnectionService, this._register(services.createInstance(GitHubConnectionService)));
		const viewContainerLocationsKey = 'workbench.viewContainerLocations';
		const readViewContainerLocations = (): Record<string, ViewContainerLocation> => {
			const saved = storage.get(viewContainerLocationsKey, StorageScope.PROFILE);
			if (saved === undefined) return {};
			const parsed: unknown = JSON.parse(saved);
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.entries(parsed).some(([id, location]) => !id || !Object.values(ViewContainerLocation).includes(location as ViewContainerLocation))) {
				throw new TypeError(localize('workbench.invalidViewContainerLocations', 'Saved view container locations are invalid.'));
			}
			return parsed as Record<string, ViewContainerLocation>;
		};
		const viewDescriptors = this._register(services.createInstance(ViewDescriptorService, { viewConstructors, viewContainerLocations: readViewContainerLocations() }));
		let restoringViewContainerLocations = false;
		this._register(viewDescriptors.onDidChangeContainerLocation(({ viewContainer, to }) => {
			if (restoringViewContainerLocations) return;
			const saved = readViewContainerLocations();
			if (to === viewDescriptors.getDefaultViewContainerLocation(viewContainer)) delete saved[viewContainer.id];
			else saved[viewContainer.id] = to;
			storage.store(viewContainerLocationsKey, JSON.stringify(saved), StorageScope.PROFILE, StorageTarget.USER);
		}));
		this._register(storage.onDidChangeValue(event => {
			if (!event.external || event.scope !== StorageScope.PROFILE || event.key !== viewContainerLocationsKey) return;
			const saved = readViewContainerLocations();
			restoringViewContainerLocations = true;
			try {
				for (const container of viewDescriptors.viewContainers) {
					viewDescriptors.moveViewContainerToLocation(container, saved[container.id] ?? viewDescriptors.getDefaultViewContainerLocation(container)!);
				}
			} finally {
				restoringViewContainerLocations = false;
			}
		}));
		services.registerInstance(IViewDescriptorService, viewDescriptors);
		services.registerSingleton(IActivityService, () => services.createInstance(ActivityService));
		const contributions = this._register(
			WorkbenchContributionsRegistry.createHost(services, undefined, contributionIds, measureWorkbenchContributions(ownerWindow.performance)),
		);
		this.contributions = contributions;

		const sidebar = this._register(services.createInstance(SidebarPart, workbenchRoot, {
			openComposite: (id: string, preserveFocus?: boolean) => services.invokeFunction(accessor => {
				const panes = accessor.get(IPaneCompositePartService);
				if (panes.getActivePaneComposite(ViewContainerLocation.Sidebar)?.getId() === id) {
					panes.hideActivePaneComposite(ViewContainerLocation.Sidebar);
					return Promise.resolve(null);
				}
				return accessor.get(IViewsService).openViewContainer(id, !preserveFocus);
			}),
			activityHoverOptions: {
				// Read at display time so a pending hover follows the current host placement.
				position: () => getActivityHoverPosition(
					configuration.getValue<ActivityBarPosition>(WorkbenchConfiguration.activityBarLocation),
					configuration.getValue<SideBarLocation>(WorkbenchConfiguration.sideBarLocation),
				),
			},
			viewDescriptorService: viewDescriptors,
			compositeBarContextMenuProvider: contextMenus,
			contextKeyService: contextKeys,
			localizationService,
			ariaLabelKey: { bundle: 'ash.regions', key: 'primarySidebar' },
			viewsAriaLabelKey: { bundle: 'ash.regions', key: 'primarySidebarViews' },
			titleActions: {
				contextMenuProvider: contextMenus,
				menuId: MenuId.SidebarTitle,
				primaryGroup: 'navigation',
			},
		}));
		const globalCompositeBar = this._register(services.createInstance(GlobalCompositeBar, workbenchRoot));
		const activitybar = this._register(services.createInstance(ActivitybarPart, workbenchRoot, sidebar.compositeBar, globalCompositeBar));
		const initialActivityBarLocation = configuration.getValue<ActivityBarPosition>(WorkbenchConfiguration.activityBarLocation);
		sidebar.setActivityBarLocation(initialActivityBarLocation);
		sidebar.domNode.classList.toggle('sidebar-right', configuration.getValue(WorkbenchConfiguration.sideBarLocation) === 'right');
		const agentSidebar = this._register(services.createInstance(SidebarPart, workbenchRoot, {
			openComposite: (id: string, preserveFocus?: boolean) => services.invokeFunction(accessor => accessor.get(IViewsService).openViewContainer(id, !preserveFocus)),
			viewDescriptorService: viewDescriptors,
			contextKeyService: contextKeys,
			localizationService,
			id: 'agentSidebar',
			location: ViewContainerLocation.AgentSidebar,
			ariaLabel: 'Agent sidebar',
			ariaLabelKey: { bundle: 'ash.regions', key: 'agentSidebar' },
			viewsAriaLabel: 'Agent sidebar views',
			viewsAriaLabelKey: { bundle: 'ash.regions', key: 'agentSidebarViews' },
			compositeBarContainerFilter: () => false,
			titleActions: {
				contextMenuProvider: contextMenus,
				menuId: MenuId.AgentSidebarTitle,
			},
		}));
		const breadcrumbsService = new BreadcrumbsService();
		services.registerInstance(IBreadcrumbsService, breadcrumbsService);
		const editorOptions: IEditorPartOptions = {
			prepareRestoredInput: (input, paneId, signal) => {
				if (paneId !== CODE_EDITOR_ID || !untitledTextEditorService.isUntitled(input.resource) || input.readOnly || textModelService.getModel(input.resource)) return;
				return raceCancellationError(workingCopyBackups.resolve(input.resource, TEXT_FILE_WORKING_COPY_TYPE_ID), signal).then(backup => {
					if (backup?.kind !== 'text') return undefined;
					// Seed the shared model before the pane can mark its serialized template text dirty.
					return textModelService.acquire({
						resource: input.resource,
						initialText: backup.content,
						languageId: input.languageId ?? backup.languageId,
						contentType: input.contentType ?? backup.contentType,
						encoding: input.encoding,
					}, signal, { waitForSyntax: false });
				});
			},
			beforeCloseEditor: async resource => {
				try { await textModelService.waitForSaveRecovery(resource); return true; }
				catch (error) {
					await services.createInstance(TextFileSaveErrorHandler).onSaveError(error, resource);
					return false;
				}
			},
			breadcrumbsService,
			languageFeaturesService,
			showBreadcrumbSymbolPicker: (symbols, selected, reveal) => {
				const picker = instantiationService.createInstance(BreadcrumbsSymbolPicker, symbols, selected, reveal);
				picker.show();
			},
			configurationService: configuration,
			contextKeyService: contextKeys,
			keybindingService: keybindings,
			keyboardLayoutService: services.get(IKeyboardLayoutService),
			fileService,
			textFileService,
			languageResolver: languageService,
			diffService,
			accessibilityService,
			languageDiagnosticsService,
			collabApi: api.collab,
			serverEvents: api.events,
			workingCopyService,
			replaceEditorResource: (source, input, replacement) => editorParts.replaceEditorResource(source, input, replacement),
			dialogService,
			fileDialogService: services.getOptional(IFileDialogService),
			bulkEditService,
			saveAsResource: nativeHostApi || browserFileSystemProvider || webWorkspaceClient && workspace.folders.length > 0
				? defaultName => services.get(IFileDialogService).pickFileToSave(URI.file(`/${defaultName}`))
				: undefined,
			titleActions: {
				menuService: menus,
				contextMenuProvider: contextMenus,
			},
			showBreadcrumbPicker: (element, openFile) => {
				const picker = instantiationService.createInstance(BreadcrumbsFilePicker, element, openFile);
				void picker.show().catch(error => {
					picker.dispose();
					console.error('Could not show breadcrumb files', error);
				});
			},
		};
		const editor = this._register(instantiationService.createInstance(EditorPart, workbenchRoot, {
			...editorOptions,
			revealOnOpen: () => {
				if (editorRestoration.isSettled) layoutService.setEditorHiddenByChat(false);
			},
		}));
		if (nativeHostApi) {
			this._register(editor.onDidChangeModalVisibility(visible => {
				void nativeHostApi.setWindowDimmed(visible).catch(error => console.error('Failed to update window controls', error));
			}));
		}
		const editorParts = this._register(services.createInstance(EditorParts, editor, auxiliaryWindows, (container: HTMLElement) => {
			const resources = new DisposableStore();
			let part: EditorPart | undefined;
			try {
				const contextKeyService = resources.add(contextKeys.createScoped(container));
				const editorPart = part = instantiationService.createInstance(EditorPart, container, {
					...editorOptions,
					contextKeyService,
				});
				const windowServices = resources.add(services.createChild());
				windowServices.registerSingleton(IEditorService, () => new BrowserEditorService(editorPart));
				windowServices.registerInstance(IContextKeyService, contextKeyService);
				const titlebar = services.get(ITitleService).createAuxiliaryTitlebarPart(container, editorPart, windowServices);
				return {
					part: editorPart,
					titlebar,
					resources: [resources],
				};
			} catch (error) {
				part?.dispose();
				resources.dispose();
				throw error;
			}
		}, accessibilityService, storage));
		services.registerInstance(IEditorPartsService, editorParts);
		services.registerInstance(IEditorGroupsService, editorParts);
		this._register(new EditorContextKeyController(contextKeys, editorParts, EditorPanes, languageService));
		services.registerInstance(IEditorPart, editorParts);
		this._register(instantiationService.createInstance(EditorWorkingCopyFileOperations, workingCopyBackupTracker));
		const historyService = this._register(instantiationService.createInstance(HistoryService));
		services.registerInstance(IHistoryService, historyService);
		let editorProvidersPending = true;
		let extensionHostReady: Promise<void>;
		const editorProvidersReady = editorDeclarationsReady.then(async () => {
			if (extensionService.hasExecutableEditorDeclarations) await extensionHostReady;
		}).catch(() => { /* Declarative startup already reports the failure. */ })
			.finally(() => { editorProvidersPending = false; });
		const prepareUserOpen = (input: IResourceEditorInput, options: EditorOpenOptions): string | Promise<void> | undefined => {
			if (!editorProvidersPending) return undefined;
			const preferred = options.preferredEditorId ?? input.editorId;
			if (preferred === CODE_EDITOR_ID) return undefined;
			const path = input.resource.path;
			// Keep the early path conservative. Other formats and explicit associations
			// use the existing editor registry once their contributions are available.
			if (!preferred && input.resource.scheme === Schemas.file && input.contentType === undefined && !isResourceDiffEditorInput(input)
				&& !associatedEditorId(path, configuration.getValue(EditorAssociationsConfiguration))
				&& !getMediaMime(path)
				&& (getMediaOrTextMime(path) !== undefined || /^\.(?:[cm]?[jt]s|[jt]sx|rs|py|go|java|kt|swift|c|cc|cpp|h|hpp|sh|ps1|rb|php|toml|ya?ml)$/u.test(extname(path).toLowerCase()))) {
				return CODE_EDITOR_ID;
			}
			return editorProvidersReady;
		};
		const targetLayoutReady = new DeferredPromise<void>();
		this._register(toDisposable(() => { void targetLayoutReady.complete(); }));
		const ownedStartupResources = new Set<string>();
		const ownedStartupBackups = new Set<string>();
		let openedStartupEditor = false;
		let startupOpen = Promise.resolve();
		let restoreTargetState: StartupEditorViewState | undefined;
		const uriIdentity = services.get(IUriIdentityService);
		const openStartupEditor = (input: IResourceEditorInput, options: EditorOpenOptions, target?: EditorOpenTarget): Promise<boolean> => {
			if (editorRestoration.isSettled || options.inactive || target === 'modalGroup' || isResourceDiffEditorInput(input)
				|| (input.resource.scheme !== Schemas.file && input.resource.scheme !== Schemas.ashRemote)) {
				return Promise.resolve(false);
			}
			const opening = startupOpen.then(async () => {
				await targetLayoutReady.p;
				if (this.isDisposed || workspaceContext.getWorkspace().id !== workspace.id) throw new CancellationError();
				if (editorRestoration.isSettled) return false;
				const openingWorkspace = workspaceContext.getWorkspace();
				const resource = await uriIdentity.resolveCanonicalUri(input.resource);
				const key = resource.toString();
				const owned = ownedStartupResources.has(key);
				let backup: WorkingCopyBackup | undefined;
				ownedStartupResources.add(key);
				try {
					if (!owned) {
						const preferredEditor = options.preferredEditorId ?? input.editorId;
						backup = await workingCopyBackups.resolve(resource, preferredEditor === CODE_EDITOR_ID ? TEXT_FILE_WORKING_COPY_TYPE_ID : undefined);
					}
					if (backup) ownedStartupBackups.add(workingCopyBackupKey(backup.resource, backup.typeId));
				} catch (error) {
					if (!owned) ownedStartupResources.delete(key);
					if (isCancellationError(error)) throw error;
					logService.error('workingCopy', 'Could not resolve the startup file backup', error);
					return false;
				}
				try {
					const request = backup ? {
						...(input.toUntyped?.() ?? input),
						languageId: input.languageId ?? backup.languageId,
						contentType: input.contentType ?? backup.contentType,
					} : input;
					const preferred = prepareUserOpen(request, options);
					if (typeof preferred === 'string') options = { ...options, preferredEditorId: preferred };
					else if (preferred) await preferred;
					if (this.isDisposed || workspaceContext.getWorkspace() !== openingWorkspace) throw new CancellationError();
					const openOptions = backup ? { ...options, ignoreError: true } : options;
					let pane;
					try {
						pane = await editorParts.openEditor(request, openOptions, target);
					} catch (error) {
						if (!backup || !(error instanceof FileNotFoundError)) throw error;
						pane = await editorParts.openEditor({ ...request, initialText: '' }, openOptions, target);
					}
					if (backup) {
						const copy = pane.workingCopy;
						if (!copy || !matchesWorkingCopyBackup(backup, copy)) {
							ownedStartupBackups.delete(workingCopyBackupKey(backup.resource, backup.typeId));
							if (!owned) ownedStartupResources.delete(key);
							return false;
						}
						await this.workingCopyBackupRestorer.restoreWorkingCopy(backup, copy, () => !this.isDisposed);
					}
					if (!owned) restoreTargetState?.(pane, pane.group?.activeInput ?? request);
					if (options.selection) {
						if (isEditorPaneWithSelection(pane)) pane.restoreSelection(options.selection, options.selectionSource ?? TextEditorSelectionSource.NAVIGATION);
						else pane.revealRange?.(options.selection);
					}
					openedStartupEditor = true;
					performance.mark('ash.workbench.startup-target-ready');
					return true;
				} catch (error) {
					if (backup) ownedStartupBackups.delete(workingCopyBackupKey(backup.resource, backup.typeId));
					if (!owned) ownedStartupResources.delete(key);
					throw error;
				}
			});
			startupOpen = opening.then(() => undefined, () => undefined);
			return opening;
		};
		let backgroundStart: Promise<void> | undefined;
		const startupEditors: StartupEditorRestoration = {
			waitForOpen: async () => {
				for (; ;) {
					const pending = startupOpen;
					await pending;
					if (pending === startupOpen) return;
				}
			},
			beforeEditors: restore => backgroundStart ??= (async () => {
				restoreTargetState = restore;
				void targetLayoutReady.complete();
				await Promise.allSettled([startupFileRequestsReady]);
				await startupEditors.waitForOpen();
				if (!openedStartupEditor || this.isDisposed) return;
				using idle = new DisposableStore();
				this._register(idle);
				await new Promise<void>(resolve => {
					idle.add(toDisposable(resolve));
					idle.add(runWhenWindowIdle(this.ownerWindow, () => resolve(), 100));
				});
				this._store.delete(idle);
			})(),
			hasOpened: () => openedStartupEditor,
			ownsResource: key => ownedStartupResources.has(key),
		};
		const editorService = this._register(new BrowserEditorService(editorParts, editorRestoration.p, prepareUserOpen, openStartupEditor));
		void editorRestoration.p.then(() => {
			ownedStartupResources.clear();
			ownedStartupBackups.clear();
			restoreTargetState = undefined;
		});
		services.registerInstance(IEditorService, editorService);
		// Document hosts resolve Chat editing signals and IDE context from the window's accessibility and editor services.
		if (createTextDocumentHost) { this._register(createTextDocumentHost(services)); }
		if (createBrowserHost) { this._register(createBrowserHost(services)); }
		// Markdown rendering resolves the code editor service, which depends on the registered editor parts.
		services.get(IMarkdownRendererService).setDefaultCodeBlockRenderer(services.createInstance(EditorMarkdownCodeBlockRenderer));
		// The URL opener requires the completed editor service graph before the window announces readiness.
		services.get(IURLService);
		// Commands follow focus across windows; each window title follows only that window's EditorPart.
		const titleService = this._register(createTitleService(workbenchRoot, productName, editor, services));
		services.registerInstance(ITitleService, titleService);
		const titlebar = titleService.getPart(workbenchRoot);
		if (!(titlebar instanceof BrowserTitlebarPart)) throw new Error('The Workbench requires an editor titlebar');
		if (initialActivityBarLocation === ActivityBarPosition.TOP || initialActivityBarLocation === ActivityBarPosition.BOTTOM) {
			titlebar.setActivityActions({ bar: globalCompositeBar, showContextMenu: event => activitybar.showContextMenu(event) });
		}
		const panel = this._register(services.createInstance(PanelPart, workbenchRoot));
		this.editor = editorParts;
		this._register(services.get(IWorkingCopyEditorService).registerHandler({
			handles: () => true,
			createEditor: backup => {
				const textFile = backup.typeId === TEXT_FILE_WORKING_COPY_TYPE_ID;
				const untitled = backup.kind === 'text' && (textFile || !backup.typeId) ? this.untitledTextEditorService.get(backup.resource) : undefined;
				return untitled ? new UntitledTextEditorInput(untitled) : {
					resource: backup.resource,
					...(textFile ? { editorId: CODE_EDITOR_ID } : {}),
					languageId: backup.languageId,
					contentType: backup.contentType,
					label: backup.label,
				};
			},
		}));
		const auxiliarybar = this._register(services.createInstance(AuxiliaryBarPart, workbenchRoot));
		const statusbar = this._register(services.createInstance(StatusbarPart, workbenchRoot));
		const banner = this._register(services.createInstance(BannerPart, workbenchRoot, (visible: boolean) => {
			if (visible) layoutService.showPart('banner');
			else layoutService.hidePart('banner');
		}));
		services.registerInstance(IBannerService, banner);
		const parts = new Map<WorkbenchPartId, Part>([
			['titlebar', titlebar],
			['banner', banner],
			['statusbar', statusbar],
			['activitybar', activitybar],
			['sidebar', sidebar],
			['auxiliarybar', auxiliarybar],
			['agentSidebar', agentSidebar],
			['editor', editor],
			['panel', panel],
		]);
		const paneParts = new Map<ViewContainerLocation, PaneCompositePart>([
			[ViewContainerLocation.Sidebar, sidebar],
			[ViewContainerLocation.Panel, panel],
			[ViewContainerLocation.AuxiliaryBar, auxiliarybar],
			[ViewContainerLocation.AgentSidebar, agentSidebar],
		]);
		if (chatAvailable) {
			const content = this._register(services.createInstance(PaneCompositePart, workbenchRoot, {
				openComposite: (id: string, preserveFocus?: boolean) => services.invokeFunction(accessor => accessor.get(IViewsService).openViewContainer(id, !preserveFocus)),
				viewDescriptorService: viewDescriptors,
				localizationService,
				id: 'chat-content',
				location: ViewContainerLocation.Chat,
				ariaLabel: 'Chat',
				ariaLabelKey: { bundle: 'ash.views', key: 'chat' },
				viewsAriaLabel: 'Chat',
				viewsAriaLabelKey: { bundle: 'ash.views', key: 'chat' },
				compositeBarVisible: false,
				titleActions: { contextMenuProvider: contextMenus, menuId: MenuId.ChatHostTitle },
			}));
			// Dispose the host first so it can detach its borrowed content.
			const chat = this._register(services.createInstance(ChatHostPart, workbenchRoot));
			content.domNode.removeAttribute('aria-label');
			chat.setContent(content, () => {
				const active = content.activeCompositeId;
				if (active) content.getComposite(active)?.focus();
			});
			parts.set('chat', chat);
			paneParts.set(ViewContainerLocation.Chat, content);
		}
		const layout = layoutService;
		layout.createParts(parts);
		this._register(configuration.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(WorkbenchConfiguration.layoutStyle)) {
				const style = configuration.getValue<WorkbenchLayoutStyle>(WorkbenchConfiguration.layoutStyle);
				activitybar.setLayoutStyle(style);
			}
			if (event.affectsConfiguration(WorkbenchConfiguration.activityBarCompact)) activitybar.setCompact(configuration.getValue<boolean>(WorkbenchConfiguration.activityBarCompact));
			if (event.affectsConfiguration(WorkbenchConfiguration.activityBarLocation)) {
				const location = configuration.getValue<ActivityBarPosition>(WorkbenchConfiguration.activityBarLocation);
				sidebar.setActivityBarLocation(location);
				if (location === ActivityBarPosition.TOP || location === ActivityBarPosition.BOTTOM) {
					titlebar.setActivityActions({ bar: globalCompositeBar, showContextMenu: event => activitybar.showContextMenu(event) });
				} else {
					activitybar.hostCompositeBar();
					activitybar.hostGlobalActions();
					titlebar.setActivityActions(undefined);
				}
			}
			if (event.affectsConfiguration(WorkbenchConfiguration.sideBarLocation)) {
				const location = configuration.getValue<SideBarLocation>(WorkbenchConfiguration.sideBarLocation);
				activitybar.setSideBarLocation(location);
				sidebar.domNode.classList.toggle('sidebar-right', location === 'right');
			}
		}));
		activitybar.setSidebarVisible(layout.isPartVisible('sidebar'));
		this._register(layout.onDidChangePartVisibility(({ partId, visible }) => {
			if (partId === 'sidebar') activitybar.setSidebarVisible(visible);
		}));
		this._register(new WorkbenchContextKeysHandler(contextKeys, workspaceContext, editorParts, editorService, layout, workingCopyService, nativeHostApi !== undefined || webWorkspaceClient !== undefined, browserFileSystemProvider !== undefined, services.get(IWorkbenchEnvironmentService)));
		this._register(storage.onWillSaveState(() => {
			const empty = viewDescriptors.getViewContainers(ViewContainerLocation.AuxiliaryBar).every(container =>
				viewDescriptors.getViewContainerModel(container.id).activeViewDescriptors.length === 0);
			storage.store('workbench.layout.auxiliarybar.empty', empty, StorageScope.PROFILE, StorageTarget.MACHINE);
		}));
		const panes = this._register(instantiationService.createInstance(PaneCompositePartService, paneParts));
		services.registerInstance(IPaneCompositePartService, panes);
		const views = this._register(instantiationService.createInstance(ViewsService));
		services.registerInstance(IViewsService, views);
		this._register(viewDescriptors.onDidChangeContainerLocation(({ from }) => {
			if (from === ViewContainerLocation.Chat && viewDescriptors.getViewContainers(from).length === 0) {
				layout.hidePart('chat');
			}
		}));
		if (api.appServer.isAvailable) services.get(ILanguageServerStatusService);
		this._register(services.createInstance(ViewDragAndDropController, workbenchRoot));
		// Publish terminal profile defaults before activating executable extensions.
		services.get(ITerminalProfileService);
		extensionHostReady = startExtensionHost(services, this._store);
		performance.mark('ash.workbench.services-ready');
		const deferredPaneLocations = new Map<WorkbenchPartId, ViewContainerLocation>();
		this._register(layout.onDidChangePartVisibility(({ partId, visible }) => {
			const location = deferredPaneLocations.get(partId);
			if (!visible || location === undefined) return;
			deferredPaneLocations.delete(partId);
			// Layout commands can reveal a Part directly. Explicit view commands already opened it.
			if (!panes.getActivePaneComposite(location)) {
				void panes.openPaneComposite(undefined, location).catch(onUnexpectedError);
			}
		}));
		// Workspace switches reuse this operation; startup marks describe only its first run.
		let isStartupRestoration = true;
		this.restoreActiveViewContainers = async () => {
			const isStartup = isStartupRestoration;
			isStartupRestoration = false;
			deferredPaneLocations.clear();
			const openings: Promise<unknown>[] = [];
			for (const [location, part] of paneParts) {
				const partId = panes.getPartId(location);
				const visible = layout.isPartVisible(partId);
				if (location === ViewContainerLocation.AgentSidebar && !visible) { continue; }
				// Navigation from the live shell takes precedence over saved view state.
				const active = isStartup ? panes.getActivePaneComposite(location) : undefined;
				const auxiliary = location === ViewContainerLocation.AuxiliaryBar;
				// Older workspaces can retain a visible secondary bar after Chat moved out.
				const containerId = active?.id ?? part.getCompositeIdToRestore({ requireActiveViews: auxiliary });
				if (isStartup && (!visible || !containerId)) deferredPaneLocations.set(partId, location);
				if (!containerId) {
					layout.hidePart(partId);
					continue;
				}
				if (isStartup && !visible) continue;
				if (active) continue;
				// Restore retained content without changing the saved visibility of its region.
				if (isStartup) {
					if (location === ViewContainerLocation.Sidebar) { performance.mark('ash.workbench.sidebar-restore-start'); }
					if (location === ViewContainerLocation.Panel) { performance.mark('ash.workbench.panel-restore-start'); }
					if (location === ViewContainerLocation.AuxiliaryBar) { performance.mark('ash.workbench.auxiliary-restore-start'); }
				}
				openings.push(panes.openPaneComposite(containerId, location, false, { reveal: false }));
			}
			await Promise.all(openings);
			if (isStartup) { performance.mark('ash.workbench.views-restored'); }
		};
		// The shell can use its bootstrap colors while extension themes load.
		const shellReady = Promise.resolve().then(() => {
			if (this.isDisposed) return;
			contributions.start(lifecycleService);
			performance.mark('ash.workbench.shell-ready');
			const restoresMaximizedLayout = layout.isAuxiliaryBarMaximized();
			lifecycleService.phase = LifecyclePhase.Ready;
			layoutService.layout();
			return restoresMaximizedLayout;
		});
		const paneRestoration = shellReady.then(async restoresMaximizedLayout => {
			if (!restoresMaximizedLayout) {
				await editorRestoration.p;
				if (this.isDisposed || !isStartupRestoration) return;
				// A pane can do synchronous construction while a file read is in flight.
				// Let queued opens finish, with a bound for slow or unavailable editors.
				using idle = new DisposableStore();
				await new Promise<void>(resolve => {
					this._register(idle);
					idle.add(disposableWindowTimeout(this.ownerWindow, resolve, 350));
					idle.add(toDisposable(resolve));
					void editorService.whenPendingOpensFinish().then(() => {
						if (!idle.isDisposed) idle.add(runWhenWindowIdle(this.ownerWindow, () => resolve()));
					});
				});
				this._store.delete(idle);
			}
			if (!this.isDisposed && isStartupRestoration) await this.restoreActiveViewContainers!();
		});
		// A maximized view owns editor visibility and must finish its layout first.
		const editorLayoutReady = shellReady.then(restoresMaximizedLayout => restoresMaximizedLayout ? paneRestoration : undefined);
		this.whenRestored = this.completeStartupRestoration([keybindingsReady, workspaceConfigurationReady, editorLayoutReady], paneRestoration, workingCopyBackups, editorParts, editorProvidersReady, editorRestoration, saveFontInfo, startupEditors, ownedStartupBackups);
		if (createWindow) {
			this._register(createWindow(services));
		}
		void lifecycleService.when(LifecyclePhase.Restored).then(() => {
			if (this.isDisposed) return;
			this._register(disposableWindowTimeout(this.ownerWindow, () => {
				lifecycleService.phase = LifecyclePhase.Eventually;
			}, 2_000));
		});
		performance.mark('ash.workbench.constructor-done');
	}

	private registerErrorHandler(logService: ILogService): void {
		mainWindow.addEventListener('unhandledrejection', event => {
			onUnexpectedError(event.reason);
			event.preventDefault();
		});
		setUnexpectedErrorHandler(error => this.handleUnexpectedError(error, logService));
	}

	private handleUnexpectedError(error: unknown, logService: ILogService): void {
		const message = error instanceof Error ? error.stack || error.message : getErrorMessage(error);
		if (!message) return;

		const now = Date.now();
		if (message === this.previousUnexpectedError.message && now - this.previousUnexpectedError.time <= 1_000) return;
		this.previousUnexpectedError = { message, time: now };
		logService.error('runtime', message);
	}

	shutdown(reason: ShutdownReason): Promise<void> {
		return this.lifecycleService.shutdown(reason);
	}

	private async completeStartupRestoration(editorPrerequisites: readonly Promise<void>[], paneRestoration: Promise<void>, backups: IWorkingCopyBackupService, editorParts: IEditorPartsService, otherEditorsReady: Promise<void>, editorRestoration: DeferredPromise<void>, saveFontInfo: () => void, startup: StartupEditorRestoration, ownedBackups: ReadonlySet<string>): Promise<void> {
		const panesSettled = Promise.allSettled([paneRestoration]);
		try {
			await Promise.allSettled(editorPrerequisites);
			if (this.isDisposed) return;
			await this.restoreEditorParts(editorParts, otherEditorsReady, startup);
			if (this.isDisposed) return;
			await startup.beforeEditors();
			await this.restoreWorkingCopyBackups(backups, otherEditorsReady, startup, ownedBackups);
			await startup.waitForOpen();
			performance.mark('ash.workbench.editor-ready');
		} finally {
			void editorRestoration.complete();
		}
		await panesSettled;
		if (this.isDisposed) return;
		// Persist the fonts used by restored editors before navigation can disconnect this document.
		saveFontInfo();
		this.lifecycleService.phase = LifecyclePhase.Restored;
		performance.mark('ash.workbench.restored');
		this.logService.trace('lifecycle', 'Workbench restored');
	}

	private async restoreEditorParts(editorParts: IEditorPartsService, otherEditorsReady?: Promise<void>, startup?: StartupEditorRestoration): Promise<void> {
		try {
			await editorParts.restoreSavedState(this.workbenchLayout.shouldRestoreEditors(), otherEditorsReady, startup);
		} catch (error) {
			this.logService.error('editor', 'Failed to restore saved editor parts', error);
		}
	}

	private async restoreWorkingCopyBackups(backups: IWorkingCopyBackupService, otherEditorsReady?: Promise<void>, startup?: StartupEditorRestoration, ownedBackups?: ReadonlySet<string>): Promise<void> {
		let pending: readonly WorkingCopyBackup[];
		try { pending = await backups.list(ownedBackups); }
		catch (error) { this.logService.error('workingCopy', 'Failed to list working-copy backups', error); return; }
		if (otherEditorsReady && pending.some(backup => !this.untitledTextEditorService.isUntitled(backup.resource))) {
			await otherEditorsReady;
			if (this.isDisposed) return;
		}
		for (const backup of pending) {
			if (backup.kind === 'text' && (!backup.typeId || backup.typeId === TEXT_FILE_WORKING_COPY_TYPE_ID) && this.untitledTextEditorService.isUntitled(backup.resource) && !this.workingCopyBackupRestorer.findWorkingCopy(backup)) {
				this.untitledTextEditorService.create({ untitledResource: backup.resource, initialValue: backup.content, languageId: backup.languageId, label: backup.label });
			}
		}
		for (const backup of pending) {
			if (startup) await startup.waitForOpen();
			if (this.isDisposed || ownedBackups?.has(workingCopyBackupKey(backup.resource, backup.typeId))) continue;
			for (; ;) {
				try {
					const options: EditorOpenOptions = startup?.hasOpened() ? { inactive: true, preserveFocus: true, pinned: true } : {};
					await this.workingCopyBackupRestorer.restoreBackup(backup, {
						canRestore: () => !this.isDisposed && !ownedBackups?.has(workingCopyBackupKey(backup.resource, backup.typeId)),
						openEditor: async input => {
							let pane;
							try {
								pane = await this.editor.openEditor(input, options);
							} catch (error) {
								if (input instanceof UntitledTextEditorInput || isCancellationError(error)) throw error;
								pane = await this.editor.openEditor({ ...input, initialText: '' }, options);
							}
							const copy = pane.workingCopy;
							if (!copy || !matchesWorkingCopyBackup(backup, copy)) throw new Error('Restored editor does not support ' + backup.kind + ' backups');
							return copy;
						},
					});
				} catch (error) {
					if (startup && error instanceof EditorOpenSupersededError) {
						await startup.waitForOpen();
						if (!this.isDisposed && !ownedBackups?.has(workingCopyBackupKey(backup.resource, backup.typeId))) continue;
						break;
					}
					this.logService.error('workingCopy', `Failed to restore working-copy backup '${backup.resource.toString()}'`, error);
				}
				break;
			}
		}
	}

	/** Applies a host-authoritative workspace replacement without rebuilding the Workbench. */
	updateWorkspace(workspace: IWorkspace, preserveEditors = false): Promise<void> {
		const switching = this.workspaceSwitchQueue.then(() => this.doUpdateWorkspace(workspace, preserveEditors));
		this.workspaceSwitchQueue = switching.then(() => undefined, () => undefined);
		return switching;
	}

	private async doUpdateWorkspace(workspace: IWorkspace, preserveEditors: boolean): Promise<void> {
		if (this.workspaceContext.getWorkspace().id === workspace.id) {
			// A folders edit keeps editor models, dirty buffers and the window's storage scope.
			this.workspaceContext.updateWorkspace(workspace);
			return;
		}
		if (workspace.configuration && preserveEditors) {
			const restoreLayout = this.workspaceContext.getWorkbenchState() === WorkbenchState.EMPTY;
			// Entering/saving a workspace from this live window changes its storage
			// identity, while open editors and unsaved buffers belong to the user.
			try {
				await this.workingCopyBackupTracker.shutdown();
				await this.workingCopyBackups.moveBackups?.({ id: workspace.id, folders: workspace.folders.map(folder => folder.uri), configuration: workspace.configuration, remoteAuthority: workspace.remoteAuthority });
				await this.storage.flush(WillSaveStateReason.WORKSPACE_CHANGE);
				using editorStatePause = this.editor.pauseStatePersistence();
				await this.storage.switchWorkspace(workspace.id);
				this.workingCopyBackups.switchWorkspace(workspace.id);
				this.workspaceContext.updateWorkspace(workspace);
				this.workbenchWindow.setWorkbenchState(workbenchStateFromWorkspace(workspace));
			} finally {
				this.workingCopyBackupTracker.cancelShutdown();
			}
			await this.workingCopyBackupTracker.flush();
			if (restoreLayout) {
				this.workbenchLayout.restoreWorkspaceState(workbenchStateFromWorkspace(workspace));
				await this.restoreActiveViewContainers?.();
			}
			return;
		}
		await this.workingCopyBackupTracker.flush();
		await this.storage.flush(WillSaveStateReason.WORKSPACE_CHANGE);
		using editorStatePause = this.editor.pauseStatePersistence();
		if (!await this.editor.closeAllEditors({ reason: 'reset' })) throw new CancellationError('Workspace switch was cancelled');
		await this.workingCopyBackupTracker.flush();
		this.untitledTextEditorService.reset();
		this.workingCopyBackups.switchWorkspace(workspace.id);
		await this.storage.switchWorkspace(workspace.id);
		const nextWorkbenchState = workbenchStateFromWorkspace(workspace);
		this.workbenchWindow.setWorkbenchState(nextWorkbenchState);
		this.workspaceContext.updateWorkspace(workspace);
		this.workbenchLayout.restoreWorkspaceState(nextWorkbenchState);
		await this.restoreActiveViewContainers?.();
		await this.restoreEditorParts(this.editor);
		await this.restoreWorkingCopyBackups(this.workingCopyBackups);
		await this.contributions.workspaceRestored();
	}
}

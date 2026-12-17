import '../../workbench/services/editor/browser/editorResolverService.js';
import { IsNewChatSessionContext } from '../../workbench/contrib/sessions/common/contextkeys.js';
import { IArtifactAutoSaveService } from '../services/artifactAutoSave/common/artifactAutoSaveService.js';
import { IBackupService } from '../../platform/backup/common/backup.js';
import { IWorkingCopyBackupService } from '../../workbench/services/workingCopy/common/workingCopyBackupService.js';
import { WorkingCopyBackupService } from '../../workbench/services/workingCopy/browser/workingCopyBackupService.js';
import { IndexedDbWorkingCopyBackupService } from '../../workbench/services/workingCopy/browser/indexedDbWorkingCopyBackupService.js';
import { IBufferCollabService } from '../../workbench/services/collab/common/bufferCollabService.js';
import { BufferCollabService } from '../../workbench/services/collab/browser/bufferCollabService.js';
import { ICollabService } from '../../workbench/services/collab/common/collabService.js';
import { CollabService } from '../../workbench/services/collab/browser/collabService.js';
import { AppServerCollabService } from '../../workbench/services/collab/browser/appServerCollabService.js';
import { IDiffEditorCommandsService } from '../../workbench/browser/parts/editor/diffEditorCommandsService.js';
import { SessionsDiffEditorCommandsService } from '../contrib/editor/browser/diffEditor.sessions.contribution.js';
import { createSessionsEditorEmptyState, registerAddFileAsContextAction } from '../contrib/editor/browser/editor.contribution.js';
import { ISessionSectionOrderService, SessionSectionOrderService } from '../../workbench/services/sessions/browser/sessionSectionOrderService.js';
import { ISessionsListModelService, SessionsListModelService } from '../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISymphonyBackendService } from '../../platform/symphony/common/symphonyService.js';
import { IRemoteAgentHostService, NullRemoteAgentHostService } from '../../platform/agentHost/common/remoteAgentHostService.js';
import { bindSashFeedbackPresentation } from '../../base/browser/ui/sash/sash.js';
import { IAgentSessionActionsService, IAgentSessionsService } from '../../workbench/contrib/chat/browser/agentSessions/agentSessionsService.js';
import { SessionActionsService } from './sessionActionsService.js';
import { IChatListCatalog } from '../contrib/chat/browser/chatListModel.js';
import { ChatHistoryModel } from './chatHistoryModel.js';
import { Menus, SessionActivityBarVisibleContext } from './menus.js';
import { Lxicon } from '../../base/common/lxicons.js';
import { StatusbarService } from '../../workbench/browser/parts/statusbar/statusbarPart.js';
import { ILanguageServerStatusService } from '../../workbench/services/language/common/languageServerStatusService.js';
import { IProjectService } from '../../platform/projects/common/projectService.js';
import { SessionsAgentSessionService } from './agentHost/sessionsAgentSessionService.js';
import type { Position } from '../../workbench/services/layout/browser/layoutService.js';
import { SessionConversationLinks } from './agentHost/sessionConversationLinks.js';
import { SessionsAgentThreadService } from './agentHost/sessionsAgentThreadService.js';
import { SessionsSearchService } from '../../workbench/contrib/sessions/providers/agentHost/browser/sessionsSearchService.js';
import { SessionFileSystemContribution } from '../contrib/providers/agentHost/browser/sessionFileSystemContribution.js';
import { hasDevelopmentPermissions } from '../../platform/workspace/common/workspaceTrust.js';
import { canOpenThreadInCode, isInlineFollowUp, sessionIdentity, sessionWorkspaceUri, type IUntitledChatSession } from '../../workbench/services/sessions/common/session.js';
import type { SessionWorkspaceSelection } from '../../workbench/services/sessions/common/workspaceSelection.js';
import { ISessionFolderAuthorizationService } from '../services/workspace/common/sessionFolderAuthorizationService.js';
import { ISessionProviderScopeService, ISessionPrimaryProviderServices, SessionProviderScopeService, SessionProviderServices, captureInstructionImports, type ISessionProviderScope } from '../../workbench/contrib/sessions/providers/agentHost/browser/sessionProviderScopeService.js';
import { SessionsChatService } from '../../workbench/contrib/sessions/providers/agentHost/browser/sessionsChatService.js';
import { SessionsLanguageModelsService } from './agentHost/sessionsLanguageModelsService.js';
import { SessionsPromptsService } from './agentHost/sessionsPromptsService.js';
import { SessionsExecutionSettingsService } from './agentHost/sessionsExecutionSettingsService.js';
import { IDefaultLogLevelsService } from '../../workbench/services/log/common/defaultLogLevels.js';
import { IBrowserPasswordService, UnavailableBrowserPasswordService } from '../../platform/browserView/common/browserPasswordService.js';
import { IDocumentEditorTextModelService } from '../../workbench/services/documentEditor/common/documentTypes.js';
import { DocumentEditorTextModelService } from '../../workbench/services/documentEditor/browser/documentEditorTextModelService.js';
import { IChannelService } from '../../platform/collab/common/channelService.js';
import { IActivityService } from '../../workbench/services/activity/common/activity.js';
import { ActivityService } from '../../workbench/services/activity/browser/activityService.js';
import { ProgressService } from '../../workbench/services/progress/browser/progressService.js';
import { IProgressService } from '../../platform/progress/common/progress.js';
import { IRemoteConnectionApi, IRemoteConnectionService, RemoteConnectionService, UnavailableRemoteConnectionApi } from '../../platform/remote/common/remoteConnectionService.js';
import { IDebugAdapterProcessService } from '../../platform/debug/common/debugAdapterProcessService.js';
import { ITestExecutionService } from '../../platform/testing/common/testExecutionService.js';
import { SystemOutputService } from '../../workbench/services/output/browser/systemOutputService.js';
import { AppServerLanguageServerStatusService } from '../../workbench/services/language/browser/appServerLanguageServerStatusService.js';
import { AppServerLanguageDiagnosticsService } from '../../workbench/services/language/browser/appServerLanguageDiagnosticsService.js';
import { ILanguageServerLifecycleService } from '../../workbench/services/language/common/languageServerLifecycleService.js';
import { AppServerLanguageLifecycleService } from '../../workbench/services/language/browser/appServerLanguageLifecycleService.js';
import { AppServerLanguageProviders } from '../../workbench/services/language/browser/appServerLanguageProviders.js';
import { ILanguageDiagnosticsService } from '../../workbench/services/language/common/languageDiagnosticsService.js';
import { LanguageDiagnosticsMarkerBridge } from '../../workbench/services/language/browser/languageDiagnosticsMarkerBridge.js';
import { IOutputService } from '../../workbench/services/output/common/output.js';
import { IStatusbarService } from '../../workbench/services/statusbar/browser/statusbar.js';
import type { IConfigurationModel } from '../../platform/configuration/common/configuration.js';
import { BaseSecretStorageService, ISecretStorageService, ISecretStorageStatusService } from '../../platform/secrets/common/secrets.js';
import { ICallService } from '../../platform/call/common/callService.js';
import { IAgentVoiceService, IAgentConnection } from '../../platform/agentHost/common/agentService.js';
import { BrowserAuxiliaryWindowService, IAuxiliaryWindowService } from '../../workbench/services/auxiliaryWindow/browser/auxiliaryWindowService.js';
import '../../editor/common/services/languageFeatureDebounce.js';
import { IInlineCompletionsService, InlineCompletionsService } from '../../editor/browser/services/inlineCompletionsService.js';
import { IMarkerDecorationsService } from '../../editor/common/services/markerDecorations.js';
import { MarkerDecorationsService } from '../../editor/common/services/markerDecorationsService.js';
import { ILanguageServerService } from '../../platform/language/common/languageServerService.js';
import { INetworkDiagnosticsService } from '../../platform/networkDiagnostics/common/networkDiagnosticsService.js';
import { IMessageHistoryService } from '../../platform/messageHistory/common/messageHistory.js';
import { GlobalExtensionEnablementService } from '../../platform/extensionManagement/common/extensionEnablementService.js';
import { IGlobalExtensionEnablementService } from '../../platform/extensionManagement/common/extensionManagement.js';
import { withEnabledBuiltInExtensions } from '../../platform/extensions/browser/extensionApi.js';
import { WebWorkerExtensionHost } from '../../workbench/services/extensions/browser/webWorkerExtensionHost.js';
import { IExtensionBackendApi } from '../../platform/extensions/common/extensionBackendApi.js';
import { IExtensionApi } from '../../platform/extensions/common/extensionApi.js';
import { IContentSearchService, IContentSearchConfigurationService } from '../../platform/search/common/search.js';
import { ICodebaseService } from '../../platform/codebase/common/codebaseService.js';
import { AppServerCodebaseService } from '../../workbench/services/codebase/browser/appServerCodebaseService.js';
import { FileContentSearchService } from '../../platform/search/browser/searchService.js';
import { ISearchService } from '../../workbench/services/search/common/search.js';
import { SearchService } from '../../workbench/services/search/common/searchService.js';
import { IAgentExecutionSettingsService } from '../../platform/agentHost/common/agentExecutionSettingsService.js';
import { ChatContextKeys } from '../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IChatEditingService } from '../../workbench/contrib/chat/common/editing/chatEditingService.js';
import { IUriIdentityService } from '../../platform/uriIdentity/common/uriIdentity.js';
import { IPromptsService } from '../../workbench/contrib/chat/common/promptSyntax/service/promptsService.js';
import { PromptsService } from '../../workbench/contrib/chat/common/promptSyntax/service/promptsServiceImpl.js';
import { IWorkspaceTrustApi, IWorkspaceTrustManagementService } from '../../platform/workspace/common/workspaceTrust.js';
import { WorkspaceTrustManagementService } from '../../workbench/services/workspaces/common/workspaceTrust.js';
import { IAgentCapabilitiesService } from '../../platform/agentCapabilities/common/agentCapabilitiesService.js';
import { IAgentToolCatalogApi } from '../../platform/agentHost/common/agentToolCatalogApi.js';
import { IMcpServerStatusService } from '../../platform/mcp/common/mcpServerStatusService.js';
import { IMcpServerManagementService } from '../../platform/mcp/common/mcpServerManagementService.js';
import { IMemoriesService } from '../../platform/memories/common/memoriesService.js';
import { IProjectDialogService, ProjectDialogService } from '../contrib/projects/browser/projectDialogService.js';
import { IConnectorService } from '../../platform/connectors/common/connectorService.js';
import { AppServerConnectorService } from '../../workbench/services/connectors/browser/appServerConnectorService.js';
import { IInstructionService } from '../../platform/instructions/common/instructionService.js';
import { SessionComparisonControls } from '../contrib/chat/browser/agentHostDelegation.js';
import { SessionsWindowUsageService } from '../services/sessions/browser/sessionsWindowUsageService.js';
import { ISessionGroupsService, SessionGroupsService } from '../../workbench/contrib/sessions/browser/sessionGroupsService.js';
import { IFileSearchService } from '../../platform/search/common/fileSearch.js';
import { BrowserFileSearchService } from '../../platform/search/browser/browserFileSearchService.js';
import { Schemas } from '../../base/common/network.js';
import type { IFileSystemProvider } from '../../platform/files/common/files.js';
import { IUserDataProfileService } from '../../workbench/services/userDataProfile/common/userDataProfile.js';
import { UserDataProfileService } from '../../workbench/services/userDataProfile/browser/userDataProfileService.js';
import { IKeybindingEditingService, KeybindingsEditingService } from '../../workbench/services/keybinding/common/keybindingEditing.js';
import { ITextModelService } from '../../editor/common/services/resolverService.js';
import { TextModelResolverService } from '../../workbench/services/textmodelResolver/common/textModelResolverService.js';
import { ServiceCollection } from '../../platform/instantiation/common/serviceCollection.js';
import { getSingletonServiceDescriptors, InstantiationType } from '../../platform/instantiation/common/extensions.js';
import { SyncDescriptor } from '../../platform/instantiation/common/descriptors.js';
import { ExtensionUiTarget } from '../../platform/extensionManagement/common/extensionManagementService.js';
import { IExtensionRecommendationsService } from '../../workbench/services/extensionRecommendations/common/extensionRecommendations.js';
import { ExtensionRecommendationsService } from '../../workbench/contrib/extensions/browser/extensionRecommendationsService.js';
import { IAssetService } from '../../platform/assets/common/assetService.js';
import { IPdfService } from '../../platform/pdf/common/pdfService.js';
import { IApprovalEnvironmentService } from '../../platform/approvalEnvironment/common/approvalEnvironmentService.js';
import { IAgentHostInputCompletionService, IAgentSessionService, IAgentThreadService, IAgentTurnService } from '../../platform/agentHost/common/agentService.js';
import { IAgentModelsService } from '../../platform/models/common/agentModels.js';
import { ITurnChangesApi } from '../../platform/agentHost/common/agentTurnChanges.js';
import { AppServerAvailableContext, AuxiliaryBarVisibleContext, EditorAreaVisibleContext, IsSessionsWindowContext, SessionsCodeEditorContext, SideBarVisibleContext, WorkspaceFolderCountContext } from '../../workbench/common/contextkeys.js';
import { EditorPanes } from '../../workbench/browser/editor.js';
import { EditorContextKeyController } from '../../workbench/browser/parts/editor/editorContextKeys.js';
import { WorkbenchEditorContextKeysHandler } from '../../workbench/browser/contextkeys.js';
import { IsDevelopmentContext } from '../../platform/contextkey/common/contextkeys.js';
import { IWorkbenchEnvironmentService } from '../../workbench/services/environment/common/environmentService.js';
import '../../workbench/browser/parts/editor/editorActions.js';
import '../../workbench/browser/parts/editor/editorCommands.js';
import { IAppServerApi as AppServerApiId, IServerEventApi as ServerEventApiId } from '../../platform/agentHost/common/appServerApi.js';
import { ILanguageModelsService, LanguageModelsService } from '../../workbench/contrib/chat/common/languageModels.js';
import { ILanguageModelsConfigurationService } from '../../workbench/contrib/chat/common/languageModelsConfiguration.js';
import { ChatModelPreferences, LanguageModelsConfigurationService } from '../../workbench/contrib/chat/browser/languageModelsConfigurationService.js';
import { WebLanguagePacksService } from '../../platform/languagePacks/browser/languagePacks.js';
import { ILanguagePackService } from '../../platform/languagePacks/common/languagePacks.js';
import { ILocaleService } from '../../workbench/services/localization/common/locale.js';
import { WorkbenchLocaleService } from '../../workbench/services/localization/browser/localeService.js';
import { ILocalizationService } from '../../workbench/services/localization/common/localizationService.js';
import { WorkbenchLocalizationService } from '../../workbench/services/localization/browser/workbenchLocalizationService.js';
import { builtinLanguagePackSources, preinstalledLanguagePacks } from '../../../../.build/desktop/localization/localizationCatalogLoader.js';
import { IAppServerHookApi, IAppServerSkillApi } from '../../platform/agentHost/common/appServerApi.js';
import { IExtensionManagementService, OPEN_EXTENSIONS_COMMAND_ID, OPEN_INSTALLED_EXTENSIONS_COMMAND_ID, validateExtensionsOpenOptions, type ExtensionsOpenOptions } from '../../platform/extensionManagement/common/extensionManagementService.js';
import { registerExtensionManagementActions } from '../../workbench/contrib/extensions/browser/extensionsActions.js';
import { AppServerExtensionManagementService } from '../../workbench/services/extensionManagement/browser/appServerExtensionManagementService.js';
import { IPluginManagementService } from '../../platform/extensionManagement/common/pluginManagementService.js';
import { ILocalGitService } from '../../platform/git/common/localGitService.js';
import { AppServerPluginManagementService } from '../../workbench/services/extensionManagement/browser/appServerPluginManagementService.js';
import { IAppServerRemoteAgentService } from '../../workbench/services/remote/common/appServerRemoteAgentService.js';
import { AppServerRemoteAgentService } from '../../workbench/services/remote/browser/appServerRemoteAgentService.js';
import { autorun, derived, observableFromEvent, observableSignalFromEvent } from '../../base/common/observable.js';
import { CustomViewGridPart } from './parts/customViewGridPart.js';
import { CustomViewService } from '../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../workbench/contrib/sessions/browser/customView.js';
import { ICustomViewGridPartService } from '../services/customView/browser/customViewGridPartService.js';
import { ISessionsProvidersService } from '../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import '../../workbench/contrib/sessions/browser/sessionsCoreServices.registration.js';
import { IChatSessionNavigationService } from '../../workbench/services/chat/common/chatSessionNavigationService.js';
import { IAutomationDialogService } from '../../workbench/contrib/chat/common/automations/automationDialogService.js';
import '../../workbench/contrib/quickaccess/browser/quickAccess.contribution.js';
import { IVoiceCodeTranscriptionBackendService } from '../../platform/dictation/common/dictation.js';
import '../../workbench/browser/style.js';
import './media/style.css';
import './media/workbench.css';
import './media/notifications.css';
import { registerSessionSelectionActions, SHOW_SESSIONS_PICKER_COMMAND_ID } from '../contrib/sessions/browser/sessionsActions.js';
import './actions/sessionsChatActions.js';
import { NEW_SESSION_ACTION_ID } from '../../workbench/contrib/sessions/common/chatConstants.js';
import './activityBarAccessibility.js';
import '../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { NotificationActionRunner } from '../../workbench/browser/parts/notifications/notificationsCommands.js';
import '../../workbench/contrib/accessibility/browser/accessibleViewActions.js';
import { addDisposableListener, h, type IDimension } from '../../base/browser/dom.js';
import { isModifierKey } from '../../base/browser/keyboardEvent.js';
import { canceled, errorHandler, getErrorMessage, onUnexpectedError, setUnexpectedErrorHandler } from '../../base/common/errors.js';
import { DeferredPromise } from '../../base/common/async.js';
import { mainWindow } from '../../base/browser/window.js';
import { Event } from '../../base/common/event.js';
import { SessionsViewRegistry } from '../common/views.js';
import { ViewContainerLocation } from '../../workbench/common/views.js';
import { ArtifactCanvasEditorService, IArtifactCanvasEditorService } from '../contrib/artifact/browser/artifactCanvasEditorService.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, toDisposable, type IDisposable } from '../../base/common/lifecycle.js';
import { ILanguageService } from '../../editor/common/languages/language.js';
import { LanguageService } from '../../editor/common/services/languageService.js';
import { localize, localize2 } from '../../nls.js';
import { BrowserViewUri } from '../../platform/browserView/common/browserViewUri.js';
import { IBrowserViewWorkbenchService } from '../../workbench/contrib/browserView/common/browserView.js';
import { IQuickInputService } from '../../platform/quickinput/common/quickInput.js';
import { MenusRegistry, MenuId } from '../../platform/actions/common/actions.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType, AccessibilityVerbositySettingId, IAccessibleViewService } from '../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry } from '../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IConfigurationService } from '../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../platform/contextkey/common/contextkey.js';
import { refineServiceDecorator, type IInstantiationService } from '../../platform/instantiation/common/instantiation.js';
import { InstantiationService } from '../../platform/instantiation/common/instantiationService.js';
import { ILocalTranscriptionService, ILocalTranscriptionModelService } from '../../platform/localTranscription/common/localTranscription.js';
import { NullLocalTranscriptionService } from '../../workbench/services/localTranscription/browser/localTranscriptionService.js';
import { ICodeEditorService } from '../../editor/browser/services/codeEditorService.js';
import { StandaloneCodeEditorService } from '../../editor/standalone/browser/standaloneCodeEditorService.js';
import { ILanguageConfigurationService } from '../../editor/common/languages/languageConfigurationRegistry.js';
import { ILanguageFeaturesService } from '../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../editor/common/services/languageFeaturesService.js';
import { IModelService } from '../../editor/common/services/model.js';
import { ModelService } from '../../editor/common/services/modelService.js';
import { ITextResourcePropertiesService } from '../../editor/common/services/textResourceConfiguration.js';
import '../../workbench/services/textresourceProperties/common/textResourcePropertiesService.js';
import { NativeChatPaneFactory } from '../contrib/chat/browser/nativeChatPaneFactory.js';
import { ISessionsConversationService } from '../services/sessions/common/sessionsConversation.js';
import { ChatTipService, IChatTipService } from '../../workbench/contrib/chat/browser/chatTipService.js';
import { ChatConversationPageContext, ConversationCoveredContext, SessionBrowserTabsAvailableContext, AgentWindowModeContext, SessionsPartHiddenContext } from '../common/contextkeys.js';
import { NEW_BROWSER_TAB_COMMAND_ID } from '../contrib/editor/browser/addTabActions.js';
import { openChatBrowserTab } from '../contrib/browserView/browser/chatBrowserView.js';
import { chatDraftStorageKey, hasNewChatDraftState } from '../../workbench/contrib/sessions/common/newChatDraftState.js';
import { IAccessibilityService } from '../../platform/accessibility/common/accessibility.js';
import { AccessibilityService } from '../../platform/accessibility/browser/accessibilityService.js';
import { NativeAccessibilityService } from '../../workbench/services/accessibility/electron-browser/accessibilityService.js';
import { ILoggerService, ILogService } from '../../platform/log/common/log.js';
import { WorkbenchContributionsRegistry, type WorkbenchContributionHost } from '../../workbench/common/contributions.js';
import { measureWorkbenchContributions } from '../../workbench/services/timer/browser/timerService.js';
import type { LogService } from '../../platform/log/common/logServiceImpl.js';
import type { Constructor } from '../../platform/instantiation/common/descriptors.js';
import type { SessionsPartId } from './layoutPolicy.js';
import { ILayoutService } from '../../platform/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase, type ShutdownReason } from '../../workbench/services/lifecycle/common/lifecycle.js';
import { NotificationService } from '../../workbench/services/notification/common/notificationService.js';
import { INotificationsCenter, NotificationsCenter } from '../../workbench/browser/parts/notifications/notificationsCenter.js';
import { INotificationService } from '../../platform/notification/common/notification.js';
import { type IWorkbenchHost } from '../../workbench/browser/rendererApi.js';
import { AgentHostConnectionsService } from '../../platform/agentHost/browser/agentHostConnectionsService.js';
import { IAgentHostConnectionsService } from '../../platform/agentHost/common/agentHostConnectionsService.js';
import { IExtensionResourceLoaderService } from '../../platform/extensionResourceLoader/common/extensionResourceLoader.js';
import { ITraceSettingsService } from '../../platform/trace/common/traceSettingsService.js';
import type { INativeHostApi } from '../../platform/native/common/nativeHost.js';
import type { AgentsWindowHandoff } from '../../platform/window/common/window.js';
import { IStorageService, WillSaveStateReason, StorageScope } from '../../platform/storage/common/storage.js';
import { IThemeService } from '../../platform/theme/common/themeService.js';
import { WorkbenchState, IWorkspaceContextService, type IWorkspace } from '../../platform/workspace/common/workspace.js';
import { ISessionsWorkspaceContextService } from '../services/workspace/browser/workspaceContextService.js';
import { IMarkerService } from '../../platform/markers/common/markers.js';
import { MarkerService } from '../../platform/markers/common/markerService.js';
import { GitHubService as SessionsGitHubService, IGitHubService as ISessionsGitHubService } from '../../workbench/contrib/sessions/browser/github/githubService.js';
import { ArtifactIntegrationRegistry, IArtifactIntegrationRegistry } from '../../platform/artifactIntegrations/common/artifactIntegrationRegistry.js';
import { ArtifactIntegrationService, IArtifactIntegrationService } from '../../platform/artifactIntegrations/common/artifactIntegrationService.js';
import { SessionFileService } from '../contrib/providers/agentHost/browser/sessionFileService.js';
import { AgentHostFileSystemService, IAgentHostFileSystemService } from '../../workbench/services/agentHost/common/agentHostFileSystemService.js';
import { IFileService } from '../../platform/files/common/files.js';
import { ISystemFileTransferService } from '../../platform/files/common/systemFileTransferService.js';
import { IClipboardService } from '../../platform/clipboard/common/clipboardService.js';
import { IDialogService, IFileDialogService } from '../../platform/dialogs/common/dialogs.js';
import { FileService } from '../../platform/files/common/fileService.js';
import type { DialogService } from '../../workbench/services/dialogs/common/dialogService.js';
import { IDialogsModel } from '../../workbench/common/dialogs.js';
import { BrowserDialogHandler } from '../../workbench/browser/parts/dialogs/dialogHandler.js';
import { DialogHandlerContribution } from '../../workbench/browser/parts/dialogs/dialog.web.contribution.js';
import '../../workbench/services/label/common/labelService.js';
import { IResourceIconRenderer, IResourceLabelService, ResourceLabelService } from '../../workbench/browser/labels.js';
import { IDecorationsService } from '../../workbench/services/decorations/common/decorations.js';
import { DecorationsService } from '../../workbench/services/decorations/browser/decorationsService.js';
import { ITextFileService } from '../../workbench/services/textfile/common/textfiles.js';
import { TextFileService } from '../../workbench/services/textfile/browser/textFileService.js';
import { IWorkingCopyService } from '../../workbench/services/workingCopy/common/workingCopyService.js';
import '../../workbench/services/workingCopy/common/workingCopyFileService.js';
import { BrowserWorkingCopyService } from '../../workbench/services/workingCopy/browser/browserWorkingCopyService.js';
import { IUntitledTextEditorService, UntitledTextEditorService } from '../../workbench/services/untitled/common/untitledTextEditorService.js';
import { TextFileEditorTracker } from '../../workbench/contrib/files/browser/editors/textFileEditorTracker.js';
import { ITextModelResourceService, IFileTextModelService } from '../../workbench/services/textmodelResolver/common/textModelResourceService.js';
import { getBrowserTextModelService } from '../../workbench/services/textmodelResolver/browser/browserTextModelService.js';
import { getBrowserTextResourceStore } from '../../workbench/contrib/codeEditor/browser/browserTextResourceStore.js';
import { ISyntaxApi } from '../../platform/syntax/common/syntaxApi.js';
import { CodeHighlightingService, createCodeHighlightingProvider, ICodeHighlightingService } from '../../workbench/services/codeHighlighting/browser/codeHighlightingService.js';
import { AppServerExtensionService } from '../../workbench/services/extensions/browser/appServerExtensionService.js';
import { IExtensionService } from '../../workbench/services/extensions/common/extensionService.js';
import { DiffService } from '../../workbench/services/diff/browser/diffService.js';
import { IDiffService } from '../../workbench/services/diff/common/diffService.js';
import { IEditorPart } from '../../workbench/browser/parts/editor/editorPart.js';
import { EditorParts } from './parts/editorParts.js';
import { type IEditorPartOptions } from '../../workbench/browser/parts/editor/editorPart.js';
import { IEditorPartsService } from '../../workbench/browser/parts/editor/editorParts.js';
import { IChatWindowService } from '../../workbench/contrib/chatWindow/browser/chatWindow.js';
import { ChatWindowService } from '../../workbench/contrib/chatWindow/browser/chatWindowService.js';
import { AgentWindowService } from '../contrib/agentWindow/browser/agentWindowService.js';
import { URI } from '../../base/common/uri.js';
import { SessionsEditorService } from './sessionsEditorService.js';
import { isImageResource } from '../../workbench/contrib/mediaPreview/common/mediaPreview.js';
import { IEditorService } from '../../workbench/services/editor/common/editorService.js';
import { IEditorGroupsService } from '../../workbench/services/editor/common/editorGroupsService.js';
import { IHistoryService } from '../../workbench/services/history/common/history.js';
import { HistoryService } from '../../workbench/services/history/browser/historyService.js';
import { IViewDescriptorService } from '../../workbench/common/views.js';
import { ViewDescriptorService } from '../../workbench/services/views/browser/viewDescriptorService.js';
import { IViewsService } from '../../workbench/services/views/common/viewsService.js';
import { ViewsService } from '../../workbench/services/views/browser/viewsService.js';
import { SessionWorkspaceFolderPicker } from '../../workbench/contrib/sessions/browser/chat/sessionWorkspacePicker.js';
import { IDevContainerAgentHostService } from '../../workbench/contrib/sessions/common/devContainerAgentHostService.js';
import { DevContainerAgentHostService } from '../../workbench/contrib/sessions/providers/remoteAgentHost/browser/devContainerAgentHostService.js';
import { logSessionsInteraction } from '../../workbench/contrib/sessions/common/sessionsTelemetry.js';
import '../../workbench/services/workspaces/browser/workspacesService.js';
import type { Part } from '../../workbench/browser/part.js';
import { setHoverDelegate } from '../../base/browser/ui/hover/hoverDelegate.js';
import { IMenuService } from '../../platform/actions/common/actions.js';
import { MenuService } from '../../platform/actions/common/menuService.js';
import { CommandsRegistry, ICommandService } from '../../platform/commands/common/commands.js';
import { IContextKeyService, ContextKeyService } from '../../platform/contextkey/browser/contextKeyService.js';
import { IExtensionHostApi } from '../../platform/extensions/common/extensionHostApi.js';
import { ITelemetryService } from '../../platform/telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../platform/telemetry/common/telemetryUtils.js';
import { IContextMenuService, IContextViewService } from '../../platform/contextview/browser/contextView.js';
import { BrowserContextViewService } from '../../platform/contextview/browser/contextViewService.js';
import { HoverService, IHoverService } from '../../platform/hover/browser/hoverService.js';
import { IKeybindingService } from '../../platform/keybinding/common/keybinding.js';
import { IKeyboardLayoutService, type IKeyboardLayoutProvider } from '../../platform/keyboardLayout/common/keyboardLayout.js';
import { IUserKeyboardLayoutService, UnavailableUserKeyboardLayoutService, type IUserKeyboardLayoutApi } from '../../platform/keyboardLayout/common/userKeyboardLayout.js';
import { IOpenerService } from '../../platform/opener/common/opener.js';
import { IMarkdownRendererService } from '../../platform/markdown/browser/markdownRenderer.js';
import { EditorMarkdownCodeBlockRenderer } from '../../editor/browser/widget/markdownRenderer/browser/editorMarkdownCodeBlockRenderer.js';
import '../../workbench/contrib/externalUriOpener/common/externalUriOpener.contribution.js';
import { OpenerService } from '../../editor/browser/services/openerService.js';
import { CommandService } from '../../workbench/services/commands/common/commandService.js';
import { BrowserKeyboardLayoutService } from '../../workbench/services/keybinding/browser/keyboardLayoutService.js';
import { WorkbenchKeybindingService } from '../../workbench/services/keybinding/browser/keybindingService.js';
import { IKeyboardShortcutTroubleshootingService } from '../../workbench/services/keybinding/common/keyboardShortcutTroubleshooting.js';
import { IPreferencesService } from '../../workbench/services/preferences/common/preferences.js';
import { PreferencesService } from '../../workbench/services/preferences/browser/preferencesService.js';
import '../../workbench/services/quickinput/browser/quickInputService.js';
import { WorkbenchWindow } from '../../workbench/browser/window.js';
import { IAccountService } from '../../platform/accounts/common/accountService.js';
import { IIssueReporterService } from '../../platform/issue/common/issue.js';
import { IIssueFormService } from '../../workbench/contrib/issue/common/issue.js';
import { IssueFormService } from '../../workbench/contrib/issue/browser/issueFormService.js';
import { IGitHubService } from '../../platform/github/common/githubService.js';
import { GitHubConnectionService } from '../../workbench/services/accounts/browser/gitHubConnectionService.js';
import { IGitHubConnectionService } from '../../workbench/services/accounts/common/gitHubConnectionService.js';
import { BrowserClipboardService } from '../../workbench/services/clipboard/browser/clipboardService.js';
import { INativeHostService } from '../../workbench/common/services.js';
import { IActionViewItemService } from '../../platform/actions/browser/actionViewItemService.js';
import { ChatService } from '../../workbench/services/chat/browser/chatService.js';
import { AppServerAccountService } from '../../workbench/services/accounts/browser/appServerAccountService.js';
import { IChatService } from '../../workbench/services/chat/common/chatService.js';
import { ConfigurationService } from '../services/configuration/browser/configurationService.js';
import { IPolicyService, NullPolicyService } from '../../platform/policy/common/policy.js';
import { MultiplexPolicyService } from '../../platform/policy/common/multiplexPolicyService.js';
import { AccountPolicyService, IAccountPolicyService } from '../../workbench/services/policies/common/accountPolicyService.js';
import type { ExtensionColorThemeService } from '../../workbench/services/extensions/browser/extensionColorThemeService.js';
import type { BrowserStorageServiceOptions } from '../../workbench/services/storage/browser/storageService.js';
import { IWorkbenchHostService } from '../../workbench/services/host/common/workbenchHostService.js';
import { WorkbenchThemeService } from '../../workbench/services/themes/browser/workbenchThemeService.js';
import { FileIconThemeData } from '../../workbench/services/themes/browser/fileIconThemeData.js';
import { IHostColorSchemeService } from '../../workbench/services/themes/common/hostColorSchemeService.js';
import { AppServerSessionsProvider, type AppServerSessionsProviderHost } from '../../workbench/contrib/sessions/providers/agentHost/browser/appServerSessionsProvider.js';
import { AppServerTeamsProvider } from '../contrib/providers/agentHost/browser/appServerTeamsProvider.js';
import { TeamsManagementService } from '../services/teams/browser/teamsManagementService.js';
import { ITeamsManagementService } from '../../workbench/services/teams/common/teamsManagement.js';
import { SessionsAccountMenu } from '../contrib/accounts/browser/sessionsAccountMenu.js';
import { SubscriptionLogout } from '../contrib/accounts/browser/subscriptionLogout.js';
import { ISessionsPreferences, SessionsPreferences } from '../contrib/preferences/browser/sessionsPreferences.js';
import { registerWorktreeStorageSuggestion } from '../contrib/sessions/browser/worktreeStorageSuggestion.js';
import { WorktreeCleanupAction } from '../contrib/sessions/browser/worktreeCleanupAction.js';
import { IProfileStorageService } from '../../platform/storage/common/profileStorageService.js';
import type { SessionsProfile } from '../common/sessionsProfile.js';
import { RETURN_TO_WORKBENCH_COMMAND_ID } from '../common/windowNavigation.js';
import { OPEN_ASH_WINDOW_COMMAND_ID } from '../common/sessionCommands.js';
import { SessionsConfiguration, type SessionsBackgroundColor } from '../common/configuration.js';
import { getSessionsWindowColorOverrides } from '../common/theme.js';
import { SessionsManagementService } from '../../workbench/contrib/sessions/browser/sessionsManagementService.js';
import { ISessionsManagementService } from '../../workbench/contrib/sessions/common/sessionsManagement.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { ISessionsService } from '../../workbench/contrib/sessions/browser/sessionsService.js';
import { SessionsService } from '../services/sessions/browser/sessionsService.js';
import { AGENT_WINDOW_MODE_STORAGE_KEY, IAgentWindowService, type AgentWindowMode } from '../services/agentWindow/common/agentWindowService.js';
import { sessionDraftInputId, SHOW_ASH_CHAT_COMMAND, SHOW_CHAT_WORKSPACE_COMMAND } from '../common/chatWorkspace.js';
import { isRecord } from '../../base/common/types.js';
import { handoffArtifactToCodeCommand, openLinkedArtifactCommand } from '../contrib/artifact/common/artifactWorkspace.js';
import { IArtifactPins } from '../contrib/artifact/browser/artifactPins.js';
import { isArtifactLink } from '../../platform/artifactIntegrations/common/artifactLink.js';
import { ChatAIDisabledSettingId } from '../../platform/chat/common/chatSettings.js';
import { registerSessionsTerminalContribution } from '../contrib/terminal/browser/sessionsTerminalContribution.js';
import { ITerminalProcessService } from '../../platform/terminal/common/terminal.js';
import { ISessionEditorWorkingSetService } from '../services/editorWorkingSet/common/sessionEditorWorkingSetService.js';
import { restoreLegacyCodeBrowserEditors } from '../contrib/browserView/browser/sessionBrowserView.js';
import { registerSideChatAction } from '../contrib/chat/browser/sideChatActions.js';
import { installWorkbenchServiceContributions } from '../../workbench/browser/workbenchServiceContributions.js';
import { startExtensionHost } from '../../workbench/api/browser/extensionHost.contribution.js';
import { ISnippetsService } from '../../workbench/contrib/snippets/browser/snippets.js';
import { ITerminalProfileService } from '../../workbench/contrib/terminal/common/terminal.js';
import { AuxiliaryBarPart } from './parts/auxiliaryBarPart.js';
import { disposableWindowTimeout } from '../../base/browser/scheduler.js';
import { ActivityBar } from './parts/activitybar/activityBarPart.js';
import { SessionActivityBar } from './parts/sessionActivityBar.js';
import type { PaneCompositePart } from '../../workbench/browser/parts/paneCompositePart.js';
import { PaneCompositePartService } from '../../workbench/browser/parts/paneCompositePartService.js';
import { IPaneCompositePartService } from '../../workbench/services/panecomposite/browser/panecomposite.js';
import { SessionsPart } from '../../workbench/browser/parts/sessions/sessionsPart.js';
import type { ISessionsPartContentHost } from '../../workbench/browser/parts/sessions/sessionsPartContent.js';
import { SessionsGridContent, type SessionsGridContentOptions } from './parts/sessionsGridContent.js';
import { SidebarPart } from './parts/sidebarPart.js';
import { registerSessionsNavigation } from '../contrib/sessions/browser/views/sessionsView.js';
import { ITitleService } from '../../workbench/services/title/browser/titleService.js';
import { getSessionsTitlebarPart, type TitlebarPart } from './parts/titlebarPart.js';

export interface IWorkbenchOptions {
	readonly initialAgentWindowMode?: AgentWindowMode;
	/** Host-owned services are borrowed before this window creates its consumers. */
	readonly serviceCollection?: ServiceCollection;
	readonly createAppToolsHost?: (services: IInstantiationService) => IDisposable;
	readonly createTextDocumentHost?: (services: IInstantiationService) => IDisposable;
	readonly createIdeHost?: (services: IInstantiationService) => IDisposable;
	readonly createBrowserHost?: (services: IInstantiationService) => IDisposable;
	readonly contributionIds: readonly string[];
	readonly profile: SessionsProfile;
	readonly api: IWorkbenchHost;
	readonly workspaceSelection: () => SessionWorkspaceSelection;
	readonly workspace: () => IWorkspace;
	readonly bindLocalWorkspaceFolder?: ISessionsWorkspaceContextService['bindLocalWorkspaceFolder'];
	readonly initialWorkspaceReady?: Promise<void>;
	readonly browserFileSystemProvider?: IFileSystemProvider;
	/** Host-owned extension execution; embedders can supply a disconnected implementation. */
	readonly extensionHost?: IExtensionHostApi;
	readonly createFileDialogService: (services: IInstantiationService) => IFileDialogService;
	readonly createLifecycleService: (services: IInstantiationService) => ILifecycleService & IDisposable;
	readonly createStorageService: (options: BrowserStorageServiceOptions) => Promise<IStorageService & IDisposable>;
	readonly createLogService: () => LogService;
	readonly nativeHostApi?: INativeHostApi;
	readonly openArtifactLinkInHost?: (resource: URI) => Promise<boolean>;
	readonly createAuxiliaryWindowService?: (opener: Window, root: HTMLElement, services: IInstantiationService) => IAuxiliaryWindowService;
	readonly keyboardLayoutProvider?: IKeyboardLayoutProvider;
	readonly userKeyboardLayoutApi?: IUserKeyboardLayoutApi;
	readonly returnToWorkbench: () => void;
	readonly openIdeExtensions: (options: ExtensionsOpenOptions) => void | Promise<void>;
	readonly initialConfiguration?: IConfigurationModel;
	readonly createUserDataFileSystemProvider: () => Promise<IFileSystemProvider & IDisposable>;
	readonly createContextMenuService: (services: IInstantiationService) => IContextMenuService & IDisposable;
	readonly createHostColorSchemeService: (services: IInstantiationService) => IHostColorSchemeService & IDisposable;
	readonly registerTitleService: (container: HTMLElement, productName: string, services: InstantiationService) => void;
	readonly container: HTMLElement;
}

/** Owns the dedicated Sessions window's services, Parts, layout, and disposal. */
export abstract class Workbench extends Disposable {
	private _domNode!: HTMLElement;
	get domNode(): HTMLElement { return this._domNode; }
	private _configurationService!: ConfigurationService;
	get configurationService(): ConfigurationService { return this._configurationService; }
	private _themeService!: WorkbenchThemeService;
	get themeService(): WorkbenchThemeService { return this._themeService; }
	private layoutService!: IAgentWorkbenchLayoutService & IDisposable;
	private lifecycleService!: ILifecycleService;
	private sessionsView!: SessionsService;
	private sessionsPart!: SessionsPart<SessionsGridContent>;
	private showConversation!: (mode?: AgentWindowMode) => Promise<void>;
	private openAshChat!: (sessionId: string, threadId: string) => Promise<void>;
	private openLinkedArtifact!: (resource: string) => Promise<boolean>;
	private _whenRestored!: Promise<void>;
	/** Saved session layouts are restored before the host completes startup. */
	get whenRestored(): Promise<void> { return this._whenRestored; }

	protected constructor(
		private readonly workspaceSelection: () => SessionWorkspaceSelection,
		private readonly logService: LogService,
	) {
		super();
	}

	/** Runs once through the window factory before the host receives this Workbench. */
	protected startup(
		layoutConstructor: Constructor<IAgentWorkbenchLayoutService & IDisposable>,
		options: IWorkbenchOptions,
		themes: ExtensionColorThemeService,
		storage: IStorageService & IDisposable,
		userDataFiles: IFileSystemProvider & IDisposable,
	): void {
		this._register(themes);
		const ownerWindow = options.container.ownerDocument.defaultView;
		if (!ownerWindow) throw new Error('Sessions renderer requires an owner window');
		const editorRestoration = new DeferredPromise<void>();
		this._register(toDisposable(() => { void editorRestoration.complete(); }));

		const {
			services, configurationService, themeService, view, lifecycleService, providerId,
			workspaceProjectionReady, editorDeclarationsReady, serviceContributionReady, languageDiagnosticsService,
		} = this.initServices(options, themes, storage, this.logService, userDataFiles, ownerWindow, editorRestoration.p);
		this._configurationService = configurationService;
		this._themeService = themeService;
		this.sessionsView = view;
		this.lifecycleService = lifecycleService;

		this._domNode = this.createWorkbenchRoot(options.container, ownerWindow);
		const { layout, keybindingsReady } = this.registerWindowServices(services, options, layoutConstructor, ownerWindow);
		this.layoutService = layout;

		const preferences = this.registerPreferences(services, options.openIdeExtensions);
		const accountMenu = services.createInstance(SessionsAccountMenu);
		this._register(services.createInstance(SubscriptionLogout));
		const { titlebar, sidebar } = this.createNavigationParts(services, options);
		const notifications = services.get(INotificationService);
		this.registerConversationCommands(services);
		const commandService = services.get(ICommandService);
		this.openAshChat = async (sessionId, threadId) => {
			const catalog = services.get(ISessionsManagementService);
			const session = await catalog.readCatalog(sessionId);
			if (session?.kind !== 'chat' || session.backendSessionId !== undefined || session.status !== 'active'
				|| !session.chats.some(thread => thread.threadId === threadId && thread.status === 'active')) {
				throw new Error(localize('chat.sessionLink.missing', 'This chat is unavailable on this connection.'));
			}
			await catalog.prepareThread(sessionId, threadId);
			this.sessionsView.selectChatThread(sessionId, threadId);
			await commandService.executeCommand(SHOW_ASH_CHAT_COMMAND);
		};
		const contextKeys = services.get(IContextKeyService);
		this.showConversation = (mode = contextKeys.getValue<AgentWindowMode>(AgentWindowModeContext.key)) => mode === 'code'
			? commandService.executeCommand('sessions.open.code', 'conversation')
			: services.get(IAgentWindowService).open('chat');
		this.openLinkedArtifact = resource => commandService.executeCommand<boolean>(openLinkedArtifactCommand, resource);

		this.createActivityBar(services, sidebar, accountMenu, !!options.api.agentHosts);

		this.sessionsPart = this.createSessionsPart(services);
		this.registerConversationNavigation(services, providerId);
		const editor = this.createEditorParts(services, titlebar, languageDiagnosticsService);
		const browsers = this.registerEditorServices(services, options, editor, preferences, ownerWindow);
		const { auxiliarybar, customViewPart } = this.createViewParts(services, options, sidebar, serviceContributionReady);

		this.createWorkbenchLayout(services, editor, { titlebar, sidebar, auxiliarybar, customview: customViewPart });
		if (browsers) this.registerBrowserTool(services, editor, browsers);
		this.registerWorkbenchListeners(services, editor, titlebar, customViewPart);

		const { contributions, terminalContribution } = this.startContributions(services, options, editor);
		this.layoutService.layout();
		ownerWindow.performance.mark('ash.sessions.shell-ready');
		this._whenRestored = this.restore(services, options, editor, {
			contributions, terminalContribution, workspaceProjectionReady,
			hasBrowser: !!browsers,
			ready: [keybindingsReady, editorDeclarationsReady, ...serviceContributionReady, options.initialWorkspaceReady],
		});
		const releaseExtensionAssets = (): Promise<void> => editorRestoration.complete();
		void this._whenRestored.then(releaseExtensionAssets, releaseExtensionAssets);
	}

	async acceptHandoff(options: AgentsWindowHandoff): Promise<void> {
		await this.whenRestored;
		if (options.artifact) {
			if (!await this.openLinkedArtifact(options.artifact)) throw new Error(localize({ bundle: 'ash.artifacts', key: 'linkWorkspace' }, 'The artifact’s original workspace is unavailable.'));
			return;
		}
		if (options.conversation && options.mode === 'chat') return this.openAshChat(options.conversation.sessionId, options.conversation.threadId);
		if (!options.conversation && !options.draft) {
			if (options.mode) await this.showConversation(options.mode);
			return;
		}
		await this.showConversation('code');
		if (options.conversation) {
			await this.sessionsView.openThread(options.conversation.sessionId, options.conversation.threadId);
			const selected = this.sessionsView.activeSelection;
			if (selected?.kind !== 'session' || selected.active.session.sessionId !== options.conversation.sessionId || selected.active.threadId !== options.conversation.threadId) throw canceled();
		} else if (options.draft) {
			const selected = this.sessionsView.activeSelection;
			const workspace = this.workspaceSelection();
			if (selected?.kind !== 'untitled' || !sameWorkspace(selected.session.workspace, workspace)) {
				this.sessionsView.openNewSession(undefined, { workspace });
			}
		}
		await this.showConversation('code');
		if (options.conversation?.handoffId) {
			// The receiver must be able to render a pending interaction before acknowledging.
			if (await this.sessionsPart.content.didActiveCodeHistoryFail()) throw canceled();
			const selected = this.sessionsView.activeSelection;
			if (selected?.kind !== 'session' || selected.active.session.sessionId !== options.conversation.sessionId || selected.active.threadId !== options.conversation.threadId) throw canceled();
		}
		if (options.draft) this.sessionsPart.content.restoreDraft(options.draft);
	}

	shutdown(reason: ShutdownReason): Promise<void> {
		return this.lifecycleService.shutdown(reason);
	}

	//#region Service registration

	private initServices(
		options: IWorkbenchOptions,
		themes: ExtensionColorThemeService,
		storage: IStorageService & IDisposable,
		logger: LogService,
		userDataFileSystemProvider: IFileSystemProvider & IDisposable,
		ownerWindow: Window,
		loadStartupAssetsAfter: Promise<void>,
	): {
		services: InstantiationService;
		configurationService: ConfigurationService;
		themeService: WorkbenchThemeService;
		view: SessionsService;
		lifecycleService: ILifecycleService;
		providerId: string;
		workspaceProjectionReady: DeferredPromise<void>;
		editorDeclarationsReady: Promise<void>;
		serviceContributionReady: Promise<void>[];
		languageDiagnosticsService: ILanguageDiagnosticsService | undefined;
	} {
		const serviceCollection = options.serviceCollection ?? new ServiceCollection();
		if (!serviceCollection.has(IExtensionRecommendationsService)) {
			serviceCollection.set(IExtensionRecommendationsService, new SyncDescriptor(ExtensionRecommendationsService, [ExtensionUiTarget.Agents], true));
		}
		// Load service descriptions before consumers so shared dependencies resolve in this window's scope.
		for (const [id, descriptor] of getSingletonServiceDescriptors()) {
			if (id !== IAgentWindowService && !serviceCollection.has(id)) { serviceCollection.set(id, descriptor); }
		}
		const hostPolicies = new ServiceCollection(...[...serviceCollection.entries()].filter(([id]) => id === IPolicyService));
		const windowServices = new ServiceCollection(...[...serviceCollection.entries()].filter(([id]) => id !== IPolicyService));
		if (options.nativeHostApi) {
			const savedMode = storage.get(AGENT_WINDOW_MODE_STORAGE_KEY, StorageScope.WORKSPACE);
			const legacyMode = options.initialAgentWindowMode ?? (savedMode === 'code' ? 'code' : 'chat');
			windowServices.set(ICustomViewService, new SyncDescriptor(CustomViewService, [legacyMode], true));
			windowServices.set(IChatWindowService, new SyncDescriptor(ChatWindowService, ['chat'], true));
		}
		windowServices.set(IDiffEditorCommandsService, new SyncDescriptor(SessionsDiffEditorCommandsService, [], true));
		// The scope's services can persist state while disposing; borrowed storage must outlive them.
		this._register(storage);
		const hostServices = this._register(new InstantiationService(hostPolicies));
		const services = this._register(hostServices.createChild(windowServices));
		services.registerInstance(ILogService, this._register(logger));
		if (!services.has(ILoggerService)) services.registerInstance(ILoggerService, logger);
		const fileService = this._register(services.createInstance(FileService));
		this._register(userDataFileSystemProvider);
		this._register(fileService.registerProvider(Schemas.vscodeUserData, userDataFileSystemProvider));
		services.registerInstance(IUserDataProfileService, new UserDataProfileService());
		services.registerInstance(IFileService, fileService);
		const workspaceProjectionReady = new DeferredPromise<void>();
		void workspaceProjectionReady.p.catch(() => undefined);
		this._register(toDisposable(() => { void workspaceProjectionReady.complete(); }));
		const configurationService = this._register(services.createInstance(ConfigurationService, {
			initialConfiguration: options.initialConfiguration, workspace: options.workspace(), initialWorkspaceReady: workspaceProjectionReady.p,
		}));
		services.registerInstance(IStorageService, storage);
		const extensionManagementService = this._register(new AppServerExtensionManagementService(options.api.extensionManagement, options.api.events));
		services.registerInstance(IExtensionManagementService, extensionManagementService);
		services.registerInstance(ILocalGitService, options.api.localGit);
		const enablement = this._register(services.createInstance(GlobalExtensionEnablementService));
		services.registerInstance(IGlobalExtensionEnablementService, enablement);
		const enabledExtensions = withEnabledBuiltInExtensions(options.api.extensions, enablement, extensionManagementService, extension => extension.id !== 'ash.theme-seti');
		const commandService = this._register(new CommandService(services));
		services.registerInstance(ICommandService, commandService);
		const themeService = this.registerHostServices(services, options, configurationService, enabledExtensions, ownerWindow);
		const primary = this.registerPrimarySessionServices(services, options, configurationService);
		const systemPolicies = hostServices.has(IPolicyService) ? hostServices.get(IPolicyService) : new NullPolicyService();
		const serviceContributionReady: Promise<void>[] = [];
		const { editorDeclarationsReady, extensionAssetsReady } = this.registerWorkspaceServices(services, options, themes, themeService, primary.files, loadStartupAssetsAfter);
		const { languageDiagnosticsService, configurationReady } = this.registerProviderRouting(
			services, options, configurationService, primary, systemPolicies, editorDeclarationsReady, extensionAssetsReady,
		);
		serviceContributionReady.push(configurationReady);
		services.registerInstance(IArtifactIntegrationRegistry, this._register(new ArtifactIntegrationRegistry()));
		services.registerInstance(IArtifactIntegrationService, this._register(services.createInstance(ArtifactIntegrationService)));
		const sessionGitHub = this._register(services.createInstance(SessionsGitHubService));
		services.registerInstance(ISessionsGitHubService, sessionGitHub);
		sessionGitHub.initialize();
		services.registerInstance(IChatTipService, this._register(services.createInstance(ChatTipService)));
		const lifecycleService = this._register(options.createLifecycleService(services));
		services.registerInstance(ILifecycleService, lifecycleService);
		services.registerInstance(IExtensionHostApi, options.extensionHost ?? this._register(services.createInstance(WebWorkerExtensionHost, enabledExtensions, options.api.extensionHost)));
		this._register(lifecycleService.onWillShutdown(event => {
			event.join(storage.flush(WillSaveStateReason.SHUTDOWN).catch(error => logger.error('storage', 'Could not save Sessions state during shutdown', error)), 'Sessions storage flush');
		}));
		return {
			services, configurationService, themeService, view: primary.view, lifecycleService, providerId: primary.providerId,
			workspaceProjectionReady, editorDeclarationsReady, serviceContributionReady, languageDiagnosticsService,
		};
	}

	private registerHostServices(
		services: InstantiationService,
		options: IWorkbenchOptions,
		configurationService: ConfigurationService,
		enabledExtensions: IExtensionApi,
		ownerWindow: Window,
	): WorkbenchThemeService {
		services.registerInstance(IAssetService, options.api.assets);
		services.registerInstance(IPdfService, options.api.pdf ?? {
			open: async () => { throw new Error(localize('sessions.pdfPreview.unavailable', 'Connect to Ash to open PDFs with aspdf.')); },
		});
		services.registerInstance(IProjectService, options.api.projects);
		services.registerInstance(INetworkDiagnosticsService, options.api.networkDiagnostics);
		services.registerInstance(IContentSearchConfigurationService, options.api.contentSearchConfiguration);
		services.registerInstance(ICodebaseService, new AppServerCodebaseService(options.api.codebase));
		if (!services.has(ITelemetryService)) { services.registerInstance(ITelemetryService, NullTelemetryService); }
		services.registerInstance(IApprovalEnvironmentService, options.api.approvalEnvironment);
		services.registerInstance(IVoiceCodeTranscriptionBackendService, options.api.dictation);
		services.registerInstance(IAgentVoiceService, options.api.agentVoice);
		if (options.api.channels) services.registerInstance(IChannelService, options.api.channels);
		if (options.api.calls) services.registerInstance(ICallService, options.api.calls);
		const localTranscription = options.api.localTranscription ?? this._register(new NullLocalTranscriptionService());
		services.registerInstance(ILocalTranscriptionService, localTranscription);
		services.registerInstance(ILocalTranscriptionModelService, options.api.localTranscriptionModels ?? (localTranscription instanceof NullLocalTranscriptionService ? localTranscription : this._register(new NullLocalTranscriptionService())));
		services.registerInstance(IConfigurationService, configurationService);
		const languagePacks = this._register(services.createInstance(WebLanguagePacksService, builtinLanguagePackSources, preinstalledLanguagePacks));
		services.registerInstance(ILanguagePackService, languagePacks);
		if (options.nativeHostApi) services.registerInstance(INativeHostService, options.nativeHostApi);
		const languageService = this._register(new LanguageService());
		services.registerInstance(ILanguageService, languageService);
		services.registerInstance(ILanguageFeaturesService, this._register(new LanguageFeaturesService()));
		// Shared inspectors create transient models; this window owns their registry and shutdown.
		services.registerSingleton(IModelService, () => new ModelService(configurationService, services.get(ITextResourcePropertiesService), languageService, services.get(ILanguageFeaturesService), services.get(ILanguageConfigurationService)));
		services.registerInstance(ICodeEditorService, this._register(new StandaloneCodeEditorService()));
		services.registerSingleton(IInlineCompletionsService, () => services.createInstance(InlineCompletionsService));
		services.registerSingleton(IMarkerDecorationsService, () => services.createInstance(MarkerDecorationsService));
		// Window errors must terminate at the host logger. The default handler rethrows,
		// which sends the growing error message back through WorkbenchWindow indefinitely.
		const previousErrorHandler = errorHandler.getUnexpectedErrorHandler();
		const logger = this.logService;
		const handleError = (error: unknown): void => {
			const message = error instanceof Error ? error.stack || error.message : getErrorMessage(error);
			if (message) logger.error('runtime', message);
		};
		setUnexpectedErrorHandler(handleError);
		this._register(toDisposable(() => {
			if (errorHandler.getUnexpectedErrorHandler() === handleError) setUnexpectedErrorHandler(previousErrorHandler);
		}));
		if (ownerWindow === mainWindow) {
			this._register(addDisposableListener<PromiseRejectionEvent>(ownerWindow, 'unhandledrejection', event => {
				onUnexpectedError(event.reason);
				event.preventDefault();
			}));
		}
		services.registerInstance(IHostColorSchemeService, this._register(options.createHostColorSchemeService(services)));
		const themeService = this._register(services.createInstance(WorkbenchThemeService, options.container));
		services.registerInstance(IThemeService, themeService);
		themeService.initialize({
			colorOverrides: {
				settings: [SessionsConfiguration.backgroundColor],
				resolve: theme => getSessionsWindowColorOverrides(theme, configurationService.getValue<SessionsBackgroundColor>(SessionsConfiguration.backgroundColor)),
			},
			fileIconTheme: FileIconThemeData.createBuiltin(),
		});
		services.registerInstance(IAuxiliaryWindowService, this._register(options.createAuxiliaryWindowService ? options.createAuxiliaryWindowService(ownerWindow, options.container, services) : services.createInstance(BrowserAuxiliaryWindowService, ownerWindow, options.container)));
		const workbenchWindow = this._register(services.createInstance(WorkbenchWindow, {
			root: options.container,
			workbenchState: WorkbenchState.EMPTY,
		}));
		services.registerInstance(IWorkbenchHostService, workbenchWindow);
		if (!services.has(IBrowserPasswordService)) { services.registerInstance(IBrowserPasswordService, UnavailableBrowserPasswordService); }
		services.registerInstance(AppServerApiId, options.api.appServer);
		Object.assign(services.get(IWorkbenchEnvironmentService), { userHome: options.api.localUserHome, userRoamingDataHome: options.api.userDataHome });
		services.registerInstance(IAgentConnection, options.api);
		services.registerInstance(ISymphonyBackendService, options.api.symphony);
		services.registerInstance(IRemoteAgentHostService, options.api.agentHosts ?? new NullRemoteAgentHostService());
		services.registerSingleton(IAgentHostConnectionsService, () => services.createInstance(AgentHostConnectionsService));
		services.registerInstance(IMessageHistoryService, options.api.messageHistory);
		services.registerInstance(IExtensionResourceLoaderService, enabledExtensions.resources);
		services.registerInstance(IExtensionApi, enabledExtensions);
		services.registerInstance(IExtensionBackendApi, options.api.extensionBackend);
		services.registerInstance(IDebugAdapterProcessService, options.api.debugAdapter);
		services.registerInstance(ITestExecutionService, options.api.testing);
		services.registerInstance(IRemoteConnectionApi, options.api.remoteConnections ?? UnavailableRemoteConnectionApi);
		services.registerSingleton(IRemoteConnectionService, () => services.createInstance(RemoteConnectionService));
		return themeService;
	}

	private registerPrimarySessionServices(
		services: InstantiationService,
		options: IWorkbenchOptions,
		configurationService: ConfigurationService,
	): {
		primaryHostServices: InstantiationService;
		providerId: string;
		view: SessionsService;
		chat: ChatService;
		files: SessionFileService;
	} {
		const primaryHostServices = this._register(services.createChild());
		services.registerInstance(IAgentModelsService, options.api.model);
		services.registerInstance(ISecretStorageStatusService, options.api.secretStorage);
		if (!services.has(ISecretStorageService)) services.registerInstance(ISecretStorageService, this._register(new BaseSecretStorageService()));
		primaryHostServices.registerInstance(IAgentExecutionSettingsService, options.api.executionSettings);
		primaryHostServices.registerInstance(IAgentSessionService, options.api.session);
		services.registerSingleton(IDevContainerAgentHostService, () => primaryHostServices.createInstance(DevContainerAgentHostService));
		primaryHostServices.registerInstance(IAgentThreadService, options.api.thread);
		services.registerInstance(IAgentTurnService, options.api.turn);
		services.registerInstance(ITurnChangesApi, options.api.turnChanges);
		services.registerInstance(ServerEventApiId, options.api.events);
		services.registerInstance(IAppServerSkillApi, options.api.skills);
		primaryHostServices.registerSingleton(IPromptsService, () => primaryHostServices.createInstance(PromptsService));
		if (!services.has(ISessionFolderAuthorizationService)) {
			services.registerInstance(ISessionFolderAuthorizationService, { isTrusted: async () => true, authorize: async () => true });
		}
		const folderAuthorization = services.get(ISessionFolderAuthorizationService);
		const provider = this._register(primaryHostServices.createInstance(AppServerSessionsProvider, {
			workspace: options.workspaceSelection,
			isWorkspaceTrusted: async target => {
				if (target.type === 'local') return folderAuthorization.isTrusted(target.root);
				const directory = await options.api.workspaceTrust.readDirectory(target.root);
				return hasDevelopmentPermissions(directory.permissions ?? directory.inheritedWorkspacePermissions);
			},
			authorizeWorkspace: (target, signal, onTrustDeclined) => folderAuthorization.authorize([target.root], signal, {
				host: target.type === 'ssh' ? { api: options.api, label: target.host }
					: target.type === 'remote' ? { api: options.api, label: target.authority } : undefined,
				onTrustDeclined,
			}),
			selectWorkspace: async folders => {
				using selection = services.createInstance(SessionWorkspaceFolderPicker);
				return await selection.pick(folders);
			},
		} satisfies AppServerSessionsProviderHost));
		this._register(services.get(ISessionsProvidersService).registerProvider(provider));
		const teams = new TeamsManagementService(new AppServerTeamsProvider(options.api.teams));
		services.registerInstance(ITeamsManagementService, teams);
		const sessions = this._register(services.createInstance(SessionsManagementService, provider.id));
		services.registerInstance(ISessionsManagementService, sessions);
		services.registerSingleton(IAgentSessionActionsService, () => services.createInstance(SessionActionsService, services.get(IChatListCatalog)));
		const view = this._register(services.createInstance(SessionsService, options.nativeHostApi ? 'code' : undefined));
		const windowUsage = services.createInstance(SessionsWindowUsageService);
		this.logService.trace('sessions.navigation', 'Sessions window started', { count: windowUsage.windowOpenCount, hadPriorWindowOpen: windowUsage.hadPriorWindowOpen });
		this._register(view.onDidFinishThreadOpen(result => this.logService.trace('sessions.navigation', 'Thread open finished', result)));
		const chat = this._register(primaryHostServices.createInstance(ChatService));
		services.registerInstance(ISessionsService, view);
		services.registerInstance(ISessionGroupsService, this._register(services.createInstance(SessionGroupsService)));
		services.registerSingleton(ISessionSectionOrderService, () => services.createInstance(SessionSectionOrderService));
		services.registerSingleton(ISessionsListModelService, () => services.createInstance(SessionsListModelService));
		services.registerSingleton(IAgentSessionsService, () => services.createInstance(ChatHistoryModel, view));
		services.registerInstance(ISessionsWorkspaceContextService, {
			getHostWorkspace: options.workspace,
			bindLocalWorkspaceFolder: options.bindLocalWorkspaceFolder,
			updateWorkspace: (next, resolvedWorkspace) => configurationService.updateWorkspace(next, resolvedWorkspace),
		});
		services.registerInstance(IWorkspaceContextService, configurationService);
		services.registerInstance(IMarkerService, this._register(new MarkerService()));
		const files = this._register(services.createInstance(SessionFileService, options.api, () => [
			...options.workspace().folders.map(folder => ({ uri: folder.uri, target: { type: 'environment' as const, dirId: folder.id } })),
			...sessions.sessions.filter(session => (session.providerId ?? provider.id) === provider.id)
				.flatMap(session => [session.workspace, ...session.chats.map(chat => chat.workspace), ...session.fileFolders ?? []]
					.flatMap(workspace => workspace ? [{
						uri: sessionWorkspaceUri(workspace),
						target: { type: 'session' as const, sessionId: session.backendSessionId ?? session.sessionId, path: workspace.root },
					}] : [])),
		]));
		const agentHostFiles = this._register(services.createInstance(AgentHostFileSystemService, files, options.browserFileSystemProvider));
		services.registerInstance(IAgentHostFileSystemService, agentHostFiles);
		return { primaryHostServices, providerId: provider.id, view, chat, files };
	}

	private registerWorkspaceServices(
		services: InstantiationService,
		options: IWorkbenchOptions,
		themes: ExtensionColorThemeService,
		themeService: WorkbenchThemeService,
		files: SessionFileService,
		loadStartupAssetsAfter: Promise<void>,
	): { editorDeclarationsReady: Promise<void>; extensionAssetsReady: Promise<void>; } {
		const configurationService = services.get(IConfigurationService);
		const fileService = services.get(IFileService);
		const languageService = services.get(ILanguageService);
		const enabledExtensions = services.get(IExtensionApi);
		const ownerDocument = options.container.ownerDocument;
		services.registerInstance(IPluginManagementService, this._register(services.createInstance(AppServerPluginManagementService, options.api.plugins, options.api.events)));
		if (!options.api.appServer.isAvailable) services.registerInstance(IFileSearchService, this._register(services.createInstance(BrowserFileSearchService)));
		services.registerInstance(ISystemFileTransferService, files);
		services.registerInstance(IResourceIconRenderer, themeService);
		services.registerInstance(IDecorationsService, this._register(services.createInstance(DecorationsService, ownerDocument)));
		services.registerSingleton(IResourceLabelService, () => services.createInstance(ResourceLabelService));
		services.registerSingleton(IUntitledTextEditorService, () => services.createInstance(UntitledTextEditorService));
		if (!services.has(IClipboardService)) services.registerSingleton(IClipboardService, () => services.createInstance(BrowserClipboardService), { instantiation: InstantiationType.Delayed });
		const textFiles = this._register(services.createInstance(TextFileService));
		themes.watchSourceSaves(textFiles);
		services.registerInstance(ITextFileService, textFiles);
		const workingCopies = this._register(services.createInstance(BrowserWorkingCopyService));
		services.registerInstance(IWorkingCopyService, workingCopies);
		// Docs is profile-owned and remains open across conversation workspace changes.
		if (options.api.backup) services.registerInstance(IBackupService, options.api.backup);
		if (!services.has(IWorkingCopyBackupService)) {
			const docsBackupScope = { id: 'sessions-docs', folders: [] };
			const docsBackups = options.api.backup
				? services.createInstance(WorkingCopyBackupService, docsBackupScope)
				: new IndexedDbWorkingCopyBackupService(docsBackupScope.id);
			services.registerInstance(IWorkingCopyBackupService, this._register(docsBackups));
		}
		services.registerInstance(IDocumentEditorTextModelService, this._register(services.createInstance(DocumentEditorTextModelService)));
		services.registerInstance(ISyntaxApi, options.api.syntax);
		services.registerSingleton(ICodeHighlightingService, () => services.createInstance(CodeHighlightingService));
		const languageFeatures = services.get(ILanguageFeaturesService);
		this._register(languageFeatures.syntaxProvider.register(createCodeHighlightingProvider(services.get(ICodeHighlightingService))));
		const extensionService = this._register(services.createInstance(AppServerExtensionService, {
			api: enabledExtensions, eventApi: options.api.events, languageService, languageConfigurationService: services.get(ILanguageConfigurationService), loadStartupAssetsAfter,
		}));
		services.registerInstance(IExtensionService, extensionService);
		services.get(ISnippetsService);
		const extensionAssetsReady = extensionService.start();
		void extensionAssetsReady.catch(error => this.logService.error('extensions', 'Declarative extension activation failed', error));
		const textModels = this._register(getBrowserTextModelService(getBrowserTextResourceStore(textFiles), services, {
			languageService,
			languageConfigurationService: services.get(ILanguageConfigurationService),
			languageFeaturesService: languageFeatures,
			onDidChangeLanguageSupport: Event.map(themeService.onDidColorThemeChange, () => undefined),
		}));
		services.registerInstance(ITextModelResourceService, textModels);
		services.registerSingleton(ICollabService, () => services.createInstance(CollabService, new AppServerCollabService(options.api.collab, options.api.events)));
		services.registerSingleton(IBufferCollabService, () => services.createInstance(BufferCollabService));
		services.registerInstance(IFileTextModelService, textModels);
		if (!options.api.appServer.isAvailable) services.registerInstance(IContentSearchService, new FileContentSearchService(fileService));
		services.registerSingleton(IKeybindingEditingService, () => services.createInstance(KeybindingsEditingService));
		services.registerSingleton(ITextModelService, () => services.createInstance(TextModelResolverService));
		// Editor providers need verified declarations during restore. Language assets
		// and unused icon themes can load once the saved window has been restored.
		return { editorDeclarationsReady: extensionService.whenEditorContributionsReady(), extensionAssetsReady };
	}

	private registerProviderRouting(
		services: InstantiationService,
		options: IWorkbenchOptions,
		configurationService: ConfigurationService,
		primary: { primaryHostServices: InstantiationService; providerId: string; chat: ChatService; },
		systemPolicies: IPolicyService,
		editorDeclarationsReady: Promise<void>,
		extensionAssetsReady: Promise<void>,
	): { languageDiagnosticsService: ILanguageDiagnosticsService | undefined; configurationReady: Promise<void>; } {
		const { primaryHostServices, providerId, chat } = primary;
		const fileService = services.get(IFileService);
		const workingCopies = services.get(IWorkingCopyService);
		primaryHostServices.registerInstance(IChatService, chat);
		const accountService = this._register(new AppServerAccountService(options.api.accounts, options.api.events));
		services.registerInstance(IAccountService, accountService);
		services.registerInstance(IIssueReporterService, options.api.issueReporter);
		services.registerSingleton(IIssueFormService, () => services.createInstance(IssueFormService));
		services.registerInstance(ILanguageModelsConfigurationService, this._register(services.createInstance(LanguageModelsConfigurationService, ChatModelPreferences)));
		primaryHostServices.registerInstance(ILanguageModelsService, this._register(primaryHostServices.createInstance(LanguageModelsService)));
		services.registerInstance(IAgentCapabilitiesService, options.api.agentCapabilities);
		services.registerInstance(IAgentToolCatalogApi, options.api.agentToolCatalog);
		services.registerInstance(IMcpServerStatusService, options.api.mcpServerStatus);
		services.registerInstance(IMcpServerManagementService, options.api.mcpServerManagement);
		const memories = options.api.memories;
		if (memories) { services.registerInstance(IMemoriesService, memories); }
		services.registerSingleton(IProjectDialogService, () => services.createInstance(ProjectDialogService,
			memories ? { records: memories, readEnabled: async () => (await memories.readModelMemoryEnabled()).chat } : undefined), { instantiation: InstantiationType.Delayed });
		services.registerInstance(IConnectorService, this._register(new AppServerConnectorService(options.api.connectors, options.api.events)));
		services.registerInstance(IWorkspaceTrustApi, options.api.workspaceTrust);
		services.registerInstance(IWorkspaceTrustManagementService, this._register(services.createInstance(WorkspaceTrustManagementService)));
		const checkWorkspaceTrust = !!options.nativeHostApi;
		services.registerInstance(ILanguageServerService, options.api.languageServers);
		services.registerSingleton(ILanguageServerLifecycleService, () => services.createInstance(AppServerLanguageLifecycleService));
		const languageLifecycle = options.api.appServer.isAvailable ? services.get(ILanguageServerLifecycleService) : undefined;
		// A disconnected preview needs local syntax, not server diagnostics or model sync.
		const createDiagnostics = () => services.createInstance(AppServerLanguageDiagnosticsService, options.api.language, undefined, checkWorkspaceTrust);
		const languageDiagnosticsService = options.api.appServer.isAvailable ? this._register(createDiagnostics()) : undefined;
		if (languageDiagnosticsService) {
			services.registerInstance(ILanguageDiagnosticsService, languageDiagnosticsService);
			this._register(new LanguageDiagnosticsMarkerBridge(languageDiagnosticsService, services.get(IMarkerService)));
		} else services.registerSingleton(ILanguageDiagnosticsService, createDiagnostics);
		const languageProviders = options.api.appServer.isAvailable ? this._register(services.createInstance(AppServerLanguageProviders, options.api.language, { checkWorkspaceTrust })) : undefined;
		services.registerInstance(IAppServerHookApi, options.api.hooks);
		services.registerInstance(ISessionPrimaryProviderServices, this._register(primaryHostServices.createInstance(SessionProviderServices)));
		const providerScopes = this._register(services.createInstance(SessionProviderScopeService, providerId,
			(scope: ISessionProviderScope) => search.forScope(scope)));
		services.registerInstance(ISessionProviderScopeService, providerScopes);
		const search = services.createInstance(SessionsSearchService, providerId, options.workspace);
		services.registerInstance(IInstructionService, { ...options.api.instructions, captureImports: sessionId => captureInstructionImports(providerScopes.getScope(sessionId), sessionId) });
		this._register(services.createInstance(SessionFileSystemContribution, providerId));
		if (options.api.appServer.isAvailable) {
			services.registerInstance(IFileSearchService, search);
			services.registerInstance(IAgentHostInputCompletionService, search);
			services.registerInstance(IContentSearchService, search);
		} else {
			services.registerInstance(IAgentHostInputCompletionService, options.api.completions);
		}
		const routedChat = this._register(services.createInstance(SessionsChatService));
		services.registerInstance(IChatService, routedChat);
		services.registerInstance(IAgentThreadService, this._register(services.createInstance(SessionsAgentThreadService)));
		services.registerInstance(IAgentSessionService, this._register(services.createInstance(SessionsAgentSessionService)));
		services.registerInstance(ISearchService, this._register(services.createInstance(SearchService)));
		services.registerInstance(ILanguageModelsService, this._register(services.createInstance(SessionsLanguageModelsService)));
		services.registerInstance(IPromptsService, this._register(services.createInstance(SessionsPromptsService)));
		services.registerInstance(IAgentExecutionSettingsService, this._register(services.createInstance(SessionsExecutionSettingsService)));
		services.registerInstance(ITraceSettingsService, options.api.traceSettings);
		const localization = this._register(new WorkbenchLocalizationService());
		services.registerInstance(ILocalizationService, localization);
		services.registerInstance(IAppServerRemoteAgentService, this._register(services.createInstance(AppServerRemoteAgentService, { remoteApi: options.api.remote })));
		services.registerInstance(IGitHubService, options.api.github);
		const accountPolicies = this._register(services.createInstance(AccountPolicyService));
		services.registerInstance(IAccountPolicyService, accountPolicies);
		const policies = this._register(new MultiplexPolicyService([systemPolicies, accountPolicies]));
		services.registerInstance(IPolicyService, policies);
		// Match Code startup: server initialization needs the extension defaults as
		// well as the profile and workspace settings, before any background pull.
		const configurationReady = Promise.all([configurationService.initialize(fileService, policies, workingCopies), editorDeclarationsReady]).then(() => undefined);
		void Promise.all([configurationReady, extensionAssetsReady]).then(() => {
			if (this.isDisposed) return;
			languageLifecycle?.start();
			languageProviders?.start();
			languageDiagnosticsService?.start();
		}).catch(error => this.logService.error('startup', 'Language service startup failed', error));
		return { languageDiagnosticsService, configurationReady };
	}

	private createWorkbenchRoot(container: HTMLElement, ownerWindow: Window): HTMLElement {
		container.replaceChildren();
		const domNode = h(container.ownerDocument, 'main');
		domNode.className = 'ash-sessions-window ash-code-sessions-window modern-ui-tabs restoring-entry';
		const updateFocus = () => domNode.classList.toggle('window-inactive', !container.ownerDocument.hasFocus());
		updateFocus();
		this._register(addDisposableListener(ownerWindow, 'focus', updateFocus));
		this._register(addDisposableListener(ownerWindow, 'blur', updateFocus));
		// Async pane focus can inherit the previous element's :focus-visible state.
		this._register(addDisposableListener(domNode, 'pointerdown', () => domNode.toggleAttribute('data-pointer-input', true), true));
		this._register(addDisposableListener(domNode, 'keydown', event => {
			if (!event.isComposing && !isModifierKey(event)) domNode.removeAttribute('data-pointer-input');
		}, true));
		const applyFonts = () => {
			domNode.dataset.interfaceFont = this.configurationService.getValue<string>(SessionsConfiguration.interfaceFontFamily);
			domNode.dataset.pageTitleFont = this.configurationService.getValue<string>(SessionsConfiguration.pageTitleFontFamily);
		};
		applyFonts();
		this._register(this.configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(SessionsConfiguration.interfaceFontFamily) || event.affectsConfiguration(SessionsConfiguration.pageTitleFontFamily)) applyFonts();
		}));
		this._register(bindSashFeedbackPresentation(domNode, 'handle'));
		domNode.setAttribute('aria-busy', 'true');
		container.append(domNode);
		this._register(toDisposable(() => domNode.remove()));
		return domNode;
	}

	private registerWindowServices(
		services: InstantiationService,
		options: IWorkbenchOptions,
		layoutConstructor: Constructor<IAgentWorkbenchLayoutService & IDisposable>,
		ownerWindow: Window,
	): { layout: IAgentWorkbenchLayoutService & IDisposable; keybindingsReady: Promise<void>; } {
		const logger = this.logService;
		const configurationService = this.configurationService;
		const commandService = services.get(ICommandService);
		const workspace = services.get(IWorkspaceContextService);
		const ownerDocument = this.domNode.ownerDocument;
		const dialogs = services.get(IDialogService) as DialogService;
		services.registerInstance(IDialogsModel, dialogs.model);
		const output = services.get(IOutputService);
		services.get(IDefaultLogLevelsService);
		const systemOutput = this._register(new SystemOutputService(output, options.api.appServer, logger, services.get(ILoggerService).files));
		this._register(logger.registerSink(systemOutput, true));
		if (!services.has(IStatusbarService)) services.registerInstance(IStatusbarService, this._register(new StatusbarService()));
		this._register(new DialogHandlerContribution(dialogs.model, new BrowserDialogHandler(this.domNode, { confirmationLayout: 'form' })));

		const contextKeys = this._register(new ContextKeyService());
		services.registerInstance(IContextKeyService, contextKeys);
		if (options.initialAgentWindowMode) AgentWindowModeContext.bindTo(contextKeys).set(options.initialAgentWindowMode);
		const layout = this._register(services.createInstance(layoutConstructor, this.domNode, {
			focus: () => this.sessionsPart?.focus(),
			auxiliaryWindows: services.get(IAuxiliaryWindowService),
			legacyWindowMode: options.nativeHostApi
				? options.initialAgentWindowMode ?? (services.get(IStorageService).get(AGENT_WINDOW_MODE_STORAGE_KEY, StorageScope.WORKSPACE) === 'code' ? 'code' : 'chat')
				: undefined,
		}));
		services.registerInstance(IAgentWorkbenchLayoutService, layout);
		const notificationService = this._register(services.createInstance(NotificationService));
		services.registerInstance(INotificationService, notificationService);
		const feedbackHost = h(ownerDocument, 'div');
		feedbackHost.className = 'ash-feedback-host';
		services.registerSingleton(IProgressService, () => services.createInstance(ProgressService), { instantiation: InstantiationType.Delayed });
		this.domNode.append(feedbackHost);
		this._register(toDisposable(() => feedbackHost.remove()));
		const openerService = this._register(services.createInstance(OpenerService));
		this._register(openerService.registerOpener({
			open: async target => {
				const resource = typeof target === 'string' ? URI.parse(target) : target;
				if (!isArtifactLink(resource)) return false;
				const handled = options.openArtifactLinkInHost
					? await options.openArtifactLinkInHost(resource)
					: await this.openLinkedArtifact(resource.toString());
				if (handled) return true;
				throw new Error(localize({ bundle: 'ash.artifacts', key: 'linkWorkspace' }, 'The artifact’s original workspace is unavailable.'));
			},
		}));
		if (options.nativeHostApi) {
			openerService.setDefaultExternalOpener({ openExternal: options.nativeHostApi.openExternal.bind(options.nativeHostApi) });
		}
		services.registerInstance(IOpenerService, openerService);
		services.get(IMarkdownRendererService).setDefaultCodeBlockRenderer(services.createInstance(EditorMarkdownCodeBlockRenderer));
		const userKeyboardLayoutService = options.userKeyboardLayoutApi ?? UnavailableUserKeyboardLayoutService;
		services.registerInstance(IUserKeyboardLayoutService, userKeyboardLayoutService);
		this._register(CommandsRegistry.register(RETURN_TO_WORKBENCH_COMMAND_ID, () => {
			options.returnToWorkbench();
			logSessionsInteraction(services.get(ITelemetryService), 'openInVSCode');
		}));
		if (!options.nativeHostApi) {
			this._register(CommandsRegistry.register(OPEN_ASH_WINDOW_COMMAND_ID, () => options.returnToWorkbench()));
		}
		IsDevelopmentContext.bindTo(contextKeys).set(!services.get(IWorkbenchEnvironmentService).isBuilt);
		AppServerAvailableContext.bindTo(contextKeys).set(options.api.appServer.isAvailable);
		IsSessionsWindowContext.bindTo(contextKeys).set(true);
		ChatContextKeys.imagePreviewPresentation.bindTo(contextKeys).set('popup');
		// The command palette uses the window context. Each chat widget still supplies its own input context.
		const replyOnlyInput = ChatContextKeys.replyOnlyInput.bindTo(contextKeys);
		const updateMode = () => {
			const mode = contextKeys.getValue<AgentWindowMode>(AgentWindowModeContext.key) ?? 'chat';
			this.domNode.dataset.agentWindowMode = mode;
			replyOnlyInput.set(mode === 'chat');
			this.sessionsView.setAgentWindowMode(mode);
		};
		updateMode();
		this._register(toDisposable(() => replyOnlyInput.reset()));
		const workspaceFolderCount = WorkspaceFolderCountContext.bindTo(contextKeys);
		workspaceFolderCount.set(workspace.getWorkspace().folders.length);
		this._register(workspace.onDidChangeWorkspace(() => workspaceFolderCount.set(workspace.getWorkspace().folders.length)));
		const agentWindowModeKeys = new Set([AgentWindowModeContext.key]);
		this._register(contextKeys.onDidChangeContext(event => {
			if (event.affectsSome(agentWindowModeKeys)) updateMode();
		}));
		// Locale changes resolve the host, which uses this window's context keys.
		services.registerInstance(ILocaleService, this._register(services.createInstance(WorkbenchLocaleService)));
		services.registerInstance(IAccessibilityService, this._register(options.nativeHostApi
			? services.createInstance(NativeAccessibilityService, this.domNode)
			: new AccessibilityService({
				root: this.domNode,
				contextKeyService: contextKeys,
				configurationService,
			})));
		// Document hosts resolve Chat editing, whose signals use the window accessibility policy.
		if (options.createTextDocumentHost) { this._register(options.createTextDocumentHost(services)); }
		services.registerInstance(IGitHubConnectionService, this._register(services.createInstance(GitHubConnectionService)));
		const notificationActionRunner = this._register(services.createInstance(NotificationActionRunner));
		const keyboardLayoutService = this._register(new BrowserKeyboardLayoutService({
			navigator: ownerWindow.navigator,
			configurationService,
			layoutProvider: options.keyboardLayoutProvider,
			userLayoutProvider: userKeyboardLayoutService,
		}));
		services.registerInstance(IKeyboardLayoutService, keyboardLayoutService);
		const keybindings = this._register(services.createInstance(WorkbenchKeybindingService, {
			ownerDocument,
			commandService,
			contextKeyService: contextKeys,
			keyboardLayoutService,
		}));
		services.registerInstance(IKeybindingService, keybindings);
		const keybindingsReady = keybindings.initialize().catch(error => { notificationService.warn(localize({ bundle: 'ash', key: 'keybindings.invalid' }, 'Could not load keybindings.json: {0}', String(error))); });
		services.registerInstance(IKeyboardShortcutTroubleshootingService, keybindings);
		const menus = new MenuService(commandService, contextKeys);
		services.registerInstance(IMenuService, menus);
		const contextViews = this._register(new BrowserContextViewService(layout.activeContainer, layout, 'leading-with-trailing-check'));
		services.registerInstance(IContextViewService, contextViews);
		const contextMenus = this._register(options.createContextMenuService(services));
		services.registerInstance(IContextMenuService, contextMenus);
		const notificationsCenter = this._register(services.createInstance(NotificationsCenter, this.domNode, notificationService.model, feedbackHost, notificationActionRunner, undefined, () => services.get(IAccessibleViewService).getOpenAriaHint(AccessibilityVerbositySettingId.Notifications)));
		services.registerInstance(INotificationsCenter, notificationsCenter);
		services.registerInstance(IFileDialogService, options.createFileDialogService(services));
		const hoverService = this._register(new HoverService(configurationService, contextViews, contextMenus, {
			manageTitles: true,
			defaultTooltipDelay: 120,
			lookupKeybinding: (commandId, target) => keybindings.lookupKeybinding(commandId, contextKeys.getContextKeyService(target)),
		}));
		const auxiliaryHovers = this._register(new DisposableMap<number, DisposableStore>());
		this._register(services.get(IAuxiliaryWindowService).onDidOpenWindow(window => {
			const resources = auxiliaryHovers.set(window.id, new DisposableStore());
			resources.add(hoverService.registerWindow(window.container));
			resources.add(window.onDidClose(() => auxiliaryHovers.deleteAndDispose(window.id)));
		}));
		services.registerInstance(IHoverService, hoverService);
		this._register(setHoverDelegate(hoverService));
		services.get(IAccessibleViewService);
		services.registerSingleton(ILanguageServerStatusService, () => services.createInstance(AppServerLanguageServerStatusService));
		return { layout, keybindingsReady };
	}

	private registerPreferences(services: InstantiationService, openIdeExtensions: IWorkbenchOptions['openIdeExtensions']): SessionsPreferences {
		const commandService = services.get(ICommandService);
		this._register(registerExtensionManagementActions());
		const preferences = this._register(services.createInstance(SessionsPreferences, this.domNode, async () => {
			if (services.get(IContextKeyService).getValue(AgentWindowModeContext.key) === 'code') await commandService.executeCommand('sessions.open.code');
			// Code may start with only its tab strip. An explicit Preferences handoff needs visible editor content.
			this.layoutService.showPart('editor');
		}, () => services.get(IAgentWindowService).whenCustomViewReady()));
		services.registerInstance(ISessionsPreferences, preferences);
		this._register(this.lifecycleService.onBeforeShutdown(event => {
			event.veto(Promise.resolve(preferences.confirmClose()).then(confirmed => !confirmed), 'Sessions settings edits');
		}));
		if (services.has(IProfileStorageService)) {
			const contextKeys = services.get(IContextKeyService);
			this._register(registerWorktreeStorageSuggestion(
				services.get(ISessionsManagementService), services.get(IProfileStorageService), services.get(INotificationService),
				services.get(ISessionsListModelService), this.configurationService,
				async () => {
					if (contextKeys.getValue(AgentWindowModeContext.key) !== 'code') {
						await commandService.executeCommand('sessions.open.code');
					}
					await commandService.executeCommand(WorktreeCleanupAction.ID);
				},
			));
		}
		const openExtensions = async (options: ExtensionsOpenOptions): Promise<void> => {
			const filter = /^@(plugins|skills|connections|connectors)(?:\s+|$)/iu.exec(options.query ?? '');
			const section = filter?.[1]?.toLowerCase() ?? options.view ?? options.capabilityKind;
			const category = section === 'plugins' ? 'plugins'
				: section === 'skills' || section === 'skill' ? 'skills'
					: section === 'mcp' || section === 'connector' || section === 'connectors' || section === 'connections' ? 'connectors' : undefined;
			if (category && options.mode !== 'builtIn') {
				await commandService.executeCommand('sessions.open.customize', {
					category,
					collection: options.mode === 'browse' ? 'discover' : 'yours',
					query: filter ? options.query!.slice(filter[0].length) : options.query,
				});
			} else {
				await openIdeExtensions(options);
			}
		};
		this._register(CommandsRegistry.register(OPEN_INSTALLED_EXTENSIONS_COMMAND_ID, (_accessor, value: unknown) => {
			const options = validateExtensionsOpenOptions(value ?? {});
			const installed = { ...options, view: options.view ?? 'plugins', mode: 'installed' } as const;
			return options.query && !options.view ? openIdeExtensions(installed) : openExtensions(installed);
		}));
		this._register(CommandsRegistry.register(OPEN_EXTENSIONS_COMMAND_ID, (_accessor, value: unknown) => {
			return openExtensions(validateExtensionsOpenOptions(typeof value === 'string' ? { query: value.trim() } : value ?? {}));
		}));
		return preferences;
	}

	//#endregion

	//#region Part creation

	private createNavigationParts(
		services: InstantiationService,
		options: IWorkbenchOptions,
	): { titlebar: TitlebarPart; sidebar: SidebarPart; } {
		options.registerTitleService(this.domNode, options.profile.label, services);
		const titlebar = getSessionsTitlebarPart(services.get(ITitleService), this.domNode);
		const viewDescriptors = this._register(services.createInstance(ViewDescriptorService, { registry: SessionsViewRegistry }));
		services.registerInstance(IViewDescriptorService, viewDescriptors);
		services.registerSingleton(IActivityService, () => services.createInstance(ActivityService));
		services.registerSingleton(IArtifactCanvasEditorService, () => services.createInstance(ArtifactCanvasEditorService));
		this._register(registerSessionsNavigation());
		const sidebar = this._register(services.createInstance(SidebarPart, this.domNode));
		return { titlebar, sidebar };
	}

	private registerConversationCommands(services: InstantiationService): void {
		this._register(CommandsRegistry.register(handoffArtifactToCodeCommand, async (accessor, value) => {
			if (URI.isUri(value) && value.scheme === 'file' && !value.authority && value.path.startsWith('/') && !value.query && !value.fragment) {
				const context = accessor.get(IContextKeyService);
				const commands = accessor.get(ICommandService);
				const revision = this.sessionsView.navigationRevision;
				const mode = context.getValue(AgentWindowModeContext.key);
				const controller = new AbortController();
				using navigation = this.sessionsView.onDidChange(() => {
					if (this.sessionsView.navigationRevision !== revision) controller.abort();
				});
				using modes = context.onDidChangeContext(() => {
					if (context.getValue(AgentWindowModeContext.key) !== mode) controller.abort();
				});
				if (!context.getValue(AppServerAvailableContext.key) || this.configurationService.getValue<boolean>(ChatAIDisabledSettingId)) return;
				if (!await accessor.get(ISessionFolderAuthorizationService).authorize([value.fsPath], controller.signal) || this.isDisposed || controller.signal.aborted) return;
				await commands.executeCommand('sessions.open.code', 'conversation');
				if (this.isDisposed || context.getValue(AgentWindowModeContext.key) !== 'code') return;
				const workspace = services.get(IWorkspaceContextService);
				const matches = (folder: IWorkspace['folders'][number]) => services.get(IUriIdentityService).extUri.isEqual(folder.uri, value);
				if (!workspace.getWorkspace().folders.some(matches)) {
					this.sessionsView.openNewSession(undefined, { providerId: LOCAL_AGENT_HOST_PROVIDER_ID, workspace: { type: 'local', root: value.fsPath } });
				}
				const target = await workspace.getCompleteWorkspace?.() ?? workspace.getWorkspace();
				if (this.isDisposed || context.getValue(AgentWindowModeContext.key) !== 'code' || !target.folders.some(matches)) return;
				this.sessionsPart.focus();
				return true;
			}
			if (!value || typeof value !== 'object' || !('name' in value) || !('content' in value)
				|| typeof value.name !== 'string' || !value.name.trim() || typeof value.content !== 'string') {
				throw new TypeError('Invalid artifact attachment');
			}
			if (!accessor.get(IContextKeyService).getValue(AppServerAvailableContext.key)
				|| this.configurationService.getValue<boolean>(ChatAIDisabledSettingId) === true) return;
			const { name, content } = value;
			const commands = accessor.get(ICommandService);
			const management = accessor.get(ISessionsManagementService);
			const target = await management.resolveNewSessionTarget();
			if (this.isDisposed) return;
			await commands.executeCommand('sessions.open.code', 'conversation');
			if (this.isDisposed) return;
			this.sessionsView.openNewSession(undefined, target);
			this.sessionsPart.content.addContext({ id: 'artifact-handoff', name, kind: 'file', resolve: async () => ({ name, content }) });
			this.sessionsPart.focus();
		}));
		this._register(CommandsRegistry.register('sessions.design.buildWithAgent', async (accessor, value) => {
			if (!isRecord(value) || typeof value.content !== 'string') {
				throw new TypeError('Invalid Design request');
			}
			const { content } = value;
			await accessor.get(IAgentWindowService).setConversationVisible(true);
			if (this.isDisposed) return;
			this.sessionsPart.content.addContext({ id: 'design-source', name: 'design.html', kind: 'file', resolve: async () => ({ name: 'design.html', content }) });
			this.sessionsPart.content.appendToDraft(localize('sessions.design.agentRequest', 'Update the attached Design HTML and return a runnable preview.'));
			this.sessionsPart.focus();
		}));
		this._register(CommandsRegistry.register('sessions.addContextToAgent', async (_accessor, value) => {
			const context = value as { readonly id: string; readonly name: string; readonly content: string; };
			await services.get(IAgentWindowService).setConversationVisible(true);
			this.sessionsPart.content.addContext({ id: context.id, name: context.name, kind: 'file', resolve: async () => ({ name: context.name, content: context.content }) });
			this.sessionsPart.focus();
		}));
	}

	private createActivityBar(
		services: InstantiationService,
		sidebar: SidebarPart,
		accountMenu: SessionsAccountMenu,
		hasAgentHosts: boolean,
	): void {
		const configurationService = this.configurationService;
		const contextKeys = services.get(IContextKeyService);
		const accessibleViewService = services.get(IAccessibleViewService);
		const activitybar = this._register(services.createInstance(ActivityBar, sidebar.topActivityBarHost));
		this._register(accountMenu.registerActionViewItem(services.get(IActionViewItemService), event => activitybar.showContextMenu(event)));
		this._register(CommandsRegistry.register('sessions.customizeSidebar', () => activitybar.customize(this.domNode)));
		const layout = this.layoutService;
		const focusActivityBar = 'sessions.action.activityBar.focus';
		this._register(activitybar.registerRestoreOrderCommand());
		this._register(CommandsRegistry.register(focusActivityBar, () => {
			if (sidebar.domNode.contains(activitybar.domNode) && !layout.isPartVisible('sidebar')) layout.showPart('sidebar');
			activitybar.focus();
		}));
		this._register(MenusRegistry.appendMenuItem(MenuId.CommandPalette, {
			command: { id: focusActivityBar, get title() { return localize('sessions.activity.focus', 'Focus Activity Bar'); } },
		}));
		const activityBarContext = this._register(contextKeys.createScoped(activitybar.domNode));
		activityBarContext.createKey('sessionsActivityBarFocused', true);
		this._register(AccessibleViewRegistry.register({
			type: AccessibleViewType.Help,
			priority: 100,
			name: 'sessionsActivityBarHelp',
			when: ContextKeyExpr.has('sessionsActivityBarFocused'),
			getProvider: () => {
				const focused = activitybar.domNode.ownerDocument.activeElement as HTMLElement;
				return new AccessibleContentProvider(
					AccessibleViewProviderId.SessionsActivityBar,
					{ type: AccessibleViewType.Help },
<<<<<<< Updated upstream
					() => localize('sessions.activity.sidebarHelp', 'Use Focus Activity Bar in the Command Palette to reach sidebar navigation. New Chat and New Session open a draft. Use Accounts, Customize Sidebar to choose items for Chat and Code. Drag an item or press Alt+Up or Alt+Down to move it. Use Tab to reach its pin button. Escape closes the dialog.') + ' ' + localize('sessions.list.menuHelp', 'Use Tab to reach the change icon button on a saved chat. Hover or focus a chat to reveal More actions, or press Shift+F10. The menu offers pin, rename, archive, project and group actions, delete and open in new window. In the Copy submenu, copy a deep link, the chat as Markdown, or its working directory when available. Rename selects the current name for editing in the row. Press Enter to confirm or Escape to cancel. Choose Add to project for a chat or session outside a project. For one already in a project, choose Move to another project or Remove from project. Dragging a pinned chat to Recents unpins it and keeps its memberships. Organizing a chat preserves its draft and does not send a message. A separate Agent chat window keeps the same chat and draft. Return to main window or close it to bring the chat back; Keep window on top pins the desktop window above others.') + ' ' + localize('sessions.list.automationFilterHelp', 'Open More Chat Actions in Chat or More Sessions Actions in Code to find Group By, Sort By, and Show. The menu reads the current choices alongside their labels. Use Right Arrow to enter a submenu and Left Arrow to return. Sort By offers a sort field and direction. Show controls comparison groups and the chats or sessions created by tasks. Scheduled and Routines keep their run history when these items are hidden.') + ' ' + localize('sessions.list.groupAppearanceHelp', 'Focus a group title and press Shift+F10 to change its icon or color. Select Default in the picker to reset it. Choose Pin to move it to Pinned or Unpin to return it to Projects. On a project row, press Tab to reach More project actions. Choose Rename to change the name in the sidebar, or Edit to open the project form. In Chat, choose Project memory in the form to manage saved memories. Archive and Delete are available when supported. Archiving a local project also archives its active chats and Code sessions. Deleting a local project keeps chats, Code sessions and source files. Both actions ask for confirmation.') + ' ' + localize('sessions.list.workspaceProjectHelp', 'In the Chat or Code sidebar, focus a project row and press Tab past More project actions to reach New chat in this project or New session in this project. Press Enter to open the draft and focus the message input. Use Tab to reach Create project beside the Projects heading. In Code, use Add folder to choose source folders. If you leave the project name blank, it uses the first source folder’s name. Use Change project appearance next to the name to choose an icon and color. Escape closes the picker and returns focus to its button. Right-click a folder group in Recents or press Shift+F10 to copy its path. Use the Command Palette to run Link Unassigned Code Sessions to Folder Projects and review the sessions to link.') + ' ' + localize('sessions.search.navigationHelp', 'Use Search in the top navigation or Global Search in the title bar. With focus in the sidebar, press Control+F or Command+F to open Search. Search by name, draft, or linked pull request number. Use arrow keys to choose a result and Enter to open it. Escape closes Search and restores focus. In Code, open a draft and use More Sessions Actions in the title bar to manage it.') + ' ' + localize({ bundle: 'ash', key: 'windowMode.help' }, 'The title bar workspace mode control switches between Chat / Agents and Code in this window, retaining the current session and draft. The sidebar and Activity Bar actions follow the selected mode. The workspace mode control is hidden when the sidebar is collapsed. New Chat in Chat and New Session in Code open a draft in the selected mode. On pages with the mode control, select the current mode again to return to its chat or session. Use arrow keys, Home and End to focus a mode, then Enter or Space to switch pages. In narrow title bars, Back and Forward are available in the Go menu.') + ' ' + localize('sessions.activity.help', 'Sessions Activity Bar\nUse Tab and Shift+Tab to enter navigation and Accounts. Use arrow keys, Home and End to move between actions. Press Enter or Space to open the focused action. Drag items to reorder them, or use Move earlier and Move later in the context menu. Navigation order and pins are saved separately for Chat and Code. Restore Default Layout applies only to the selected mode. Chat and Code share local projects. The sidebar shows chats in Chat and sessions in Code. In a new Code chat, use the Run on menu to choose its host before sending. Use arrow keys and Enter to choose, or Escape to close the menu. Each draft keeps its chosen host when switching chats. Code custom group headings organize tasks; use Tab to reach a task and Enter to open it. Application tools can create, rename and remove groups without deleting tasks. Chats retain their history, unsent text and attachments when you switch pages. Each session restores its editor tabs. Toggle details, Hide editor and Show editor change the side panel. Use the side panel button at the right edge of the title bar to show or hide the current mode’s panel while keeping its tabs open. Chat and Code remember their panel visibility separately. Files opens the file tree in its editor group. Closing the last tab closes the side panel. Use arrow keys on separators to resize. Collab opens channels and calls on the right in Code. In Settings, choose Assistant and then Agents to manage roles and teams. Use Left and Right to move between its tabs, then Enter or Space to open a view. Projects and Artifacts are product pages selected from the Activity Bar. Projects retains its selected project. Materials are organized inside each project. Artifacts opens seven workspaces. Artifacts home returns to the mode list. Each workspace retains its document, selection and viewport. Code retains its own file and comparison tabs when you leave the page. Accounts opens Settings, Account, API Keys, Customize Sidebar, Open IDE and Shortcuts. On Desktop, Open IDE opens or focuses the IDE while keeping the Agents window and its unsent drafts open. Use arrow keys to move through the menu, Enter to choose an action and Escape to close it and return focus to Accounts.') + ' ' + localize('sessions.browser.tabsHelp', 'On Desktop, open a link in Chat to view it in a browser tab beside the chat. To open a blank browser tab, show the side panel and choose Browser from Add Tab.') + ' ' + localize('sessions.layout.partHelp', 'In Code, use Add Tab in the editor header to open Files, open Changes, or create a terminal tab in the current group. Press Enter to open the menu, use the arrow keys to choose an action, and press Escape to return to the button. In Chat and Code, when the side panel is open, use Maximize Side Panel at the right edge of the window title bar to hide the chat. Use Restore Side Panel Size in the same place to bring it back. When several tools are open, use Hide tool in a tool header to hide that tool and retain its tabs. Closing a tab leaves other tools open. Open Sources in a project to browse and open its files. Artifact page controls close the whole editor area and return focus to the chat.') + ' ' + localize('sessions.update.help', 'After an update finishes downloading, Restart to Update appears at the bottom of the sidebar. Tab to the button and press Enter or Space to install the update and restart.') + ' ' + localize('customize.activityHelp', 'Customize opens Discover. Filter by resource type or select Yours to manage installed resources and connections.') + ' ' + localize('automations.activityHelp', 'Scheduled brings together Chat and Code tasks and run history. Search tasks or filter by status in Yours. Templates and New task use the current window mode. Routines lets you create or edit Code plans, run them now, disable future runs, or open a result in its session.') + ' ' + localize('symphony.activityHelp', 'Symphony shows issues, Agent execution and linked pull requests on a task board.') + ' ' + localize('pinnedCanvas.activityHelp', 'Use Add Canvas to Sidebar from a Canvas tab menu or the Command Palette to keep a registered Canvas in navigation. Choose its sidebar item to open the full page without switching chats. Selecting an unavailable Canvas tries to reopen its saved instance. Its page header and sidebar context menu offer Go to Chat, Reconnect Canvas, Remove from Sidebar and Close Canvas. Removing a pin keeps its page in the chat. Up to five Canvases can be pinned.') + ' ' + localize('agentTrace.activityHelp', 'View Execution Trace opens saved execution from the session menu or Command Palette.') + (hasAgentHosts ? ' ' + localize({ bundle: 'ash.workbench', key: 'agentHosts.help' }, 'Use Agents: Manage Connected Hosts in the Command Palette to open Connections in Settings. Press Tab to reach the connection actions and Escape to return to the app.') : ''),
=======
					() => localize('sessions.activity.sidebarHelp', 'Use Focus Activity Bar in the Command Palette to reach sidebar navigation. New Chat and New Session open a draft. Press Shift+F10 on a navigation item and choose Customize Sidebar to select items for Chat and Code. Drag an item or press Alt+Up or Alt+Down to move it. Use Tab to reach its pin button. Escape closes the dialog.') + ' ' + localize('sessions.list.menuHelp', 'Use Tab to reach the change icon button on a saved chat. Hover or focus a chat to reveal More actions, or press Shift+F10. The menu offers pin, rename, archive, project and group actions, delete and open in new window. In the Copy submenu, copy a deep link, the chat as Markdown, or its working directory when available. Rename selects the current name for editing in the row. Press Enter to confirm or Escape to cancel. Choose Add to project for a chat or session outside a project. For one already in a project, choose Move to another project or Remove from project. Dragging a pinned chat to Recents unpins it and keeps its memberships. Organizing a chat preserves its draft and does not send a message. A separate Agent chat window keeps the same chat and draft. Return to main window or close it to bring the chat back; Keep window on top pins the desktop window above others.') + ' ' + localize('sessions.list.automationFilterHelp', 'Open More Chat Actions in Chat or More Sessions Actions in Code to find Group By, Sort By, and Show. The menu reads the current choices alongside their labels. Use Right Arrow to enter a submenu and Left Arrow to return. Sort By offers a sort field and direction. Show controls comparison groups and the chats or sessions created by tasks. Scheduled and Routines keep their run history when these items are hidden.') + ' ' + localize('sessions.list.groupAppearanceHelp', 'Focus a group title and press Shift+F10 to change its icon or color. Select Default in the picker to reset it. Choose Pin to move it to Pinned or Unpin to return it to Projects. On a project row, press Tab to reach More project actions. Choose Rename to change the name in the sidebar, or Edit to open the project form. In Chat, choose Project memory in the form to manage saved memories. Archive and Delete are available when supported. Archiving a local project also archives its active chats and Code sessions. Deleting a local project keeps chats, Code sessions and source files. Both actions ask for confirmation.') + ' ' + localize('sessions.list.workspaceProjectHelp', 'In the Chat or Code sidebar, focus a project row and press Tab past More project actions to reach New chat in this project or New session in this project. Press Enter to open the draft and focus the message input. Use Tab to reach Create project beside the Projects heading. In Code, use Add folder to choose source folders. If you leave the project name blank, it uses the first source folder’s name. Use Change project appearance next to the name to choose an icon and color. Escape closes the picker and returns focus to its button. Right-click a folder group in Recents or press Shift+F10 to copy its path. Use the Command Palette to run Link Unassigned Code Sessions to Folder Projects and review the sessions to link.') + ' ' + localize('sessions.search.navigationHelp', 'Use Search in the top navigation or Global Search in the title bar. With focus in the sidebar, press Control+F or Command+F to open Search. Search by name, draft, or linked pull request number. Use arrow keys to choose a result and Enter to open it. Escape closes Search and restores focus. In Code, open a draft and use More Sessions Actions in the title bar to manage it.') + ' ' + localize({ bundle: 'ash', key: 'windowMode.help' }, 'The title bar workspace mode control switches between Chat / Agents and Code in this window, retaining the current session and draft. The sidebar and Activity Bar actions follow the selected mode. The workspace mode control is hidden when the sidebar is collapsed. New Chat in Chat and New Session in Code open a draft in the selected mode. On pages with the mode control, select the current mode again to return to its chat or session. Use arrow keys, Home and End to focus a mode, then Enter or Space to switch pages. In narrow title bars, Back and Forward are available in the Go menu.') + ' ' + localize('sessions.activity.help', 'Sessions Activity Bar\nUse Tab and Shift+Tab to enter navigation and Accounts. Use arrow keys, Home and End to move between actions. Press Enter or Space to open the focused action. Drag items to reorder them, or use Move earlier and Move later in the context menu. Navigation order and pins are saved separately for Chat and Code. Restore Default Layout applies only to the selected mode. Chat and Code share local projects. The sidebar shows chats in Chat and sessions in Code. In a new Code chat, use the Run on menu to choose its host before sending. Use arrow keys and Enter to choose, or Escape to close the menu. Each draft keeps its chosen host when switching chats. Code custom group headings organize tasks; use Tab to reach a task and Enter to open it. Application tools can create, rename and remove groups without deleting tasks. Chats retain their history, unsent text and attachments when you switch pages. Each session restores its editor tabs. Toggle details, Hide editor and Show editor change the side panel. Use the side panel button at the right edge of the title bar to show or hide the current mode’s panel while keeping its tabs open. Chat and Code remember their panel visibility separately. Files opens the file tree in its editor group. Closing the last tab closes the side panel. Use arrow keys on separators to resize. Collab opens channels and calls on the right in Code. In Settings, choose Assistant and then Agents to manage roles and teams. Use Left and Right to move between its tabs, then Enter or Space to open a view. Projects and Artifacts are product pages selected from the Activity Bar. Projects retains its selected project. Materials are organized inside each project. Artifacts opens seven workspaces. Artifacts home returns to the mode list. Each workspace retains its document, selection and viewport. Code retains its own file and comparison tabs when you leave the page. Accounts opens Settings, Account, API Keys, Open IDE and Shortcuts. Choose Log out to select one or more subscription accounts. Use Tab to move between accounts, Space to check or uncheck them, then Log out to confirm. On Desktop, Open IDE opens or focuses the IDE while keeping the Agents window and its unsent drafts open. Use arrow keys to move through the menu, Enter to choose an action and Escape to close it and return focus to Accounts.') + ' ' + localize('sessions.browser.tabsHelp', 'On Desktop, open a link in Chat to view it in a browser tab beside the chat. To open a blank browser tab, show the side panel and choose Browser from Add Tab.') + ' ' + localize('sessions.layout.partHelp', 'In Code, use Add Tab in the editor header to open Files, open Changes, or create a terminal tab in the current group. Press Enter to open the menu, use the arrow keys to choose an action, and press Escape to return to the button. In Chat and Code, when the side panel is open, use Maximize Side Panel at the right edge of the window title bar to hide the chat. Use Restore Side Panel Size in the same place to bring it back. When several tools are open, use Hide tool in a tool header to hide that tool and retain its tabs. Closing a tab leaves other tools open. Open Sources in a project to browse and open its files. Artifact page controls close the whole editor area and return focus to the chat.') + ' ' + localize('sessions.update.help', 'After an update finishes downloading, Restart to Update appears at the bottom of the sidebar. Tab to the button and press Enter or Space to install the update and restart.') + ' ' + localize('customize.activityHelp', 'Customize opens Discover. Filter by resource type or select Yours to manage installed resources and connections.') + ' ' + localize('automations.activityHelp', 'Scheduled brings together Chat and Code tasks and run history. Filter by Chat or Code. New tasks use the current window mode. Routines lets you create or edit Code plans, run them now, pause future runs, or open a result in its session.') + ' ' + localize('symphony.activityHelp', 'Symphony shows issues, Agent execution and linked pull requests on a task board.') + ' ' + localize('pinnedCanvas.activityHelp', 'Use Add Canvas to Sidebar from a Canvas tab menu or the Command Palette to keep a registered Canvas in navigation. Choose its sidebar item to open the full page without switching chats. Selecting an unavailable Canvas tries to reopen its saved instance. Its page header and sidebar context menu offer Go to Chat, Reconnect Canvas, Remove from Sidebar and Close Canvas. Removing a pin keeps its page in the chat. Up to five Canvases can be pinned.') + ' ' + localize('agentTrace.activityHelp', 'View Execution Trace opens saved execution from the session menu or Command Palette.') + (hasAgentHosts ? ' ' + localize({ bundle: 'ash.workbench', key: 'agentHosts.help' }, 'Use Agents: Manage Connected Hosts in the Command Palette to open Connections in Settings. Press Tab to reach the connection actions and Escape to return to the app.') : ''),
>>>>>>> Stashed changes
					() => focused.focus(),
					AccessibilityVerbositySettingId.SessionsActivityBar,
				);
			},
		}));
		const updateActivityBarHelpHint = (): void => activitybar.updateHelpHint(accessibleViewService.getOpenAriaHint(AccessibilityVerbositySettingId.SessionsActivityBar));
		this._register(configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration(AccessibilityVerbositySettingId.SessionsActivityBar)) updateActivityBarHelpHint();
		}));
		updateActivityBarHelpHint();
	}

	private createSessionsPart(services: InstantiationService): SessionsPart<SessionsGridContent> {
		const layout = this.layoutService;
		const view = this.sessionsView;
		const storage = services.get(IStorageService);
		const conversationVisible = observableFromEvent(this, layout.onDidChangePartVisibility, () => layout.isPartVisible('sessions'));
		const draftChanged = observableSignalFromEvent(this, listener => storage.onDidChangeValue(event => {
			const active = view.activeSelection;
			if (active?.kind === 'untitled' && event.scope === StorageScope.WORKSPACE
				&& event.key === chatDraftStorageKey(sessionDraftInputId(active.session))) listener(event);
		}));
		const newDraftVisible = derived(reader => {
			const active = view.getSelection(reader).activeSelection;
			if (!conversationVisible.read(reader) || active?.kind !== 'untitled' || active.session.forkSource) return false;
			draftChanged.read(reader);
			return !hasNewChatDraftState(storage, sessionDraftInputId(active.session));
		});
		const nativeChat = this._register(services.createInstance(NativeChatPaneFactory));
		const contentOptions: SessionsGridContentOptions = {
			newDraftVisible,
			createComparisonControls: container => services.createInstance(SessionComparisonControls, container),
			createSessionActivityBar: (container, hasDesktopChatSource) => services.createInstance(
				SessionActivityBar,
				container,
				derived(reader => conversationVisible.read(reader) && !hasDesktopChatSource.read(reader)),
				() => this.sessionsPart?.focus(),
			),
			createChatPane: (container, panelId, selection) =>
				nativeChat.createPane(container, panelId, selection, () => {
					view.openNewSession();
				}),
			activateSelection: selection => view.activateSelection(selection),
			markVisibleThreadViewed: entry => view.markVisibleThreadViewed(entry),
			closeSelection: selection => {
				view.closeVisibleSelection(selection);
				this.sessionsPart?.focus();
			},
			createNewSession: () => {
				view.openNewSession();
			},
		};
		const sessionsPart = this._register(services.createInstance(
			SessionsPart<SessionsGridContent>,
			this.domNode,
			(host: ISessionsPartContentHost) => services.createInstance(SessionsGridContent, host, contentOptions),
		));
		services.registerInstance(ISessionsConversationService, sessionsPart.content);
		return sessionsPart;
	}

	private registerConversationNavigation(services: InstantiationService, primaryProviderId: string): void {
		const view = this.sessionsView;
		const layout = this.layoutService;
		const sessions = services.get(ISessionsManagementService);
		const commandService = services.get(ICommandService);
		const notificationService = services.get(INotificationService);
		const providerScopes = services.get(ISessionProviderScopeService);
		const sessionsPart = this.sessionsPart;
		const content = sessionsPart.content;
		view.setDraftRetention(id => content.isDraftMounted(id) || services.get(IChatWindowService).hasWindowsToRestore
			|| services.get(ISessionEditorWorkingSetService).hasDraftEditors(id));
		const contextKeys = services.get(IContextKeyService);
		const isCompactChat = () => CommandsRegistry.hasCommand(SHOW_CHAT_WORKSPACE_COMMAND)
			&& contextKeys.getValue(AgentWindowModeContext.key) === 'chat';
		const isAgentSessionVisible = () => layout.isPartVisible('sessions') && !content.hasDesktopChatSource.get();
		this._register(autorun(reader => {
			const { visibleSelections, activeSelection } = view.getSelection(reader);
			content.updateVisibleSessions(visibleSelections, activeSelection);
		}));
		const conversationLinks = services.createInstance(SessionConversationLinks, primaryProviderId);
		const focusConversation = (sessionId: string, threadId: string): void => {
			const selected = view.activeSelection;
			if (selected?.kind === 'session' && selected.active.session.sessionId === sessionId && selected.active.threadId === threadId) sessionsPart.focus();
		};
		services.registerInstance(IChatSessionNavigationService, {
			openToolResult: async (sourceSessionId, target, signal, options) => {
				const scope = providerScopes.getScope(sourceSessionId);
				const revision = view.navigationRevision;
				const connection = scope.services.host.appServer;
				const generation = connection.connectionGeneration;
				let retired = false;
				const listener = connection.onConnectionState(() => { retired = true; });
				const assertCurrent = (): void => {
					scope.assertCurrent();
					if (signal.aborted || retired || generation !== connection.connectionGeneration || revision !== view.navigationRevision) throw canceled();
				};
				try {
					assertCurrent();
					if (target.type === 'sessionTarget') {
						await scope.services.chat.readThread(target.sessionId, target.threadId);
						assertCurrent();
						const compactChat = isCompactChat();
						await view.openThread(scope.identity(target.sessionId), scope.identity(target.threadId), compactChat ? { reveal: 'code' } : options);
						if (!compactChat && !signal.aborted && !isAgentSessionVisible()) await this.showConversation();
					} else {
						const store = services.get(ISessionsProvidersService).getProvider(scope.providerId)?.automations;
						if (!store?.getAutomationByBackendId) throw new Error(localize('chat.tool.resultUnavailable', 'This result is unavailable on its originating host.'));
						await store.refresh();
						assertCurrent();
						const existing = store.getAutomationByBackendId(target.automationId);
						if (!existing) throw new Error(localize('chat.tool.resultUnavailable', 'This result is unavailable on its originating host.'));
						await services.get(IAutomationDialogService).showAutomationDialog({ existing });
					}
				} finally { listener.dispose(); }
			},
			createNewConversation: async options => {
				if (!options || isCompactChat()) {
					if (options?.providerId || options?.agent) return false;
					await commandService.executeCommand('sessions.newSession');
					return true;
				}
				// Select the Agent presentation before creating its mode-scoped draft.
				if (options?.focus) await commandService.executeCommand('sessions.open.code');
				const created = await commandService.executeCommand<IUntitledChatSession | undefined>(NEW_SESSION_ACTION_ID, options.providerId);
				if (!created) return false;
				if (options?.agent) sessions.setUntitledSessionAgent(created.untitledSessionId, options.agent);
				if (options?.focus) sessionsPart.focus();
				return true;
			},
			showConversationHistory: () => commandService.executeCommand(SHOW_SESSIONS_PICKER_COMMAND_ID),
			get revision() { return view.navigationRevision; },
			captureConnection: sessionId => conversationLinks.captureConnection(sessionId),
			prepareConversationLink: (sessionId, threadId) => conversationLinks.prepare(sessionId, threadId),
			prepareConversation: (sessionId, threadId) => conversationLinks.prepareConversation(sessionId, threadId),
			openConversationLink: async (address, options) => {
				const compactChat = isCompactChat();
				const { sessionId, threadId } = await conversationLinks.open(address, view, { ...options, reveal: compactChat ? 'code' : undefined });
				if (compactChat) return;
				const selected = view.activeSelection;
				if (selected?.kind !== 'session' || selected.active.session.sessionId !== sessionId || selected.active.threadId !== threadId) return;
				if (!isAgentSessionVisible()) await this.showConversation();
				focusConversation(sessionId, threadId);
			},
			getActiveConversation: () => {
				if (!isAgentSessionVisible()) return undefined;
				const selected = view.activeSelection;
				return selected?.kind === 'session' ? { sessionId: selected.active.session.sessionId, threadId: selected.active.threadId } : undefined;
			},
			getConversations: () => sessions.sessions.filter(session => session.status === 'active').flatMap(session => session.chats.filter(chat => chat.status === 'active' && !isInlineFollowUp(chat.origin)).map(chat => ({ providerId: session.providerId ?? primaryProviderId, kind: session.kind, sessionId: session.backendSessionId ?? session.sessionId, threadId: session.backendSessionId ? providerScopes.getScope(session.sessionId).backendIdentity(chat.threadId) : chat.threadId, title: chat.title ?? session.title }))),
			getConversationsForReference: options => sessions.sessions.filter(session => options?.includeArchived || session.status === 'active').flatMap(session =>
				session.chats.filter(chat => (options?.includeArchived || chat.status === 'active') && !isInlineFollowUp(chat.origin)).map(chat => ({
					providerId: session.providerId ?? primaryProviderId,
					providerLabel: session.providerLabel,
					sessionId: session.sessionId,
					threadId: chat.threadId,
					title: chat.title ?? session.title,
					updatedAt: chat.updatedAt?.getTime(),
				}))),
			appendToActiveDraft: text => {
				void this.showConversation().then(() => {
					content.appendToDraft(text);
					sessionsPart.focus();
				}).catch(error => notificationService.error(String(error)));
			},
			captureActiveDraft: () => isAgentSessionVisible() ? content.captureActiveDraft() : Promise.resolve(undefined),
			openConversation: async (sessionId, threadId, providerId) => {
				if (providerId !== undefined) {
					sessionId = sessionIdentity(providerId, sessionId, primaryProviderId);
					threadId = sessionIdentity(providerId, threadId, primaryProviderId);
				}
				if (isCompactChat() && !isAgentSessionVisible()) {
					const session = await sessions.readCatalog(sessionId);
					if (session?.kind === 'chat' && session.backendSessionId === undefined) await this.openAshChat(sessionId, threadId);
					else await view.openThread(sessionId, threadId, { reveal: 'code' });
					return;
				}
				// Visible Code and Chat panes keep their current composition and draft owner.
				if (!isAgentSessionVisible()) await this.showConversation();
				await view.openThread(sessionId, threadId);
				focusConversation(sessionId, threadId);
			},
			openSideConversation: async (sessionId, threadId) => {
				if (isCompactChat()) {
					const source = view.chatSelection.get();
					const revision = view.navigationRevision;
					await sessions.prepareThread(sessionId, threadId);
					if (!isCompactChat() || revision !== view.navigationRevision || view.chatSelection.get() !== source) throw canceled();
					const session = sessions.sessions.find(candidate => candidate.sessionId === sessionId);
					const thread = session?.chats.find(candidate => candidate.threadId === threadId);
					// Folderless Ash conversations only have a native Chat presentation.
					if (session?.kind === 'chat' && session.backendSessionId === undefined && thread && !canOpenThreadInCode(session, thread)) {
						view.selectChatThread(sessionId, threadId);
						await commandService.executeCommand(SHOW_ASH_CHAT_COMMAND);
						return;
					}
				}
				if (!isAgentSessionVisible()) await this.showConversation('code');
				await view.openThread(sessionId, threadId, { sideBySide: true });
				focusConversation(sessionId, threadId);
			},
			startVoiceConversation: () => content.startVoiceConversation(),
		});
	}

	private createEditorParts(
		services: InstantiationService,
		titlebar: TitlebarPart,
		languageDiagnosticsService: ILanguageDiagnosticsService | undefined,
	): EditorParts {
		const menus = services.get(IMenuService);
		const contextMenus = services.get(IContextMenuService);
		const diffService = services.createInstance(DiffService);
		services.registerInstance(IDiffService, diffService);
		const titlebarHeight = observableFromEvent(this, titlebar.onDidChangeConstraints, () => titlebar.minimumHeight);
		const fileDialogService = services.get(IFileDialogService);
		const artifactAutoSave = services.get(IArtifactAutoSaveService);
		const editorOptions: IEditorPartOptions = {
			createEmptyState: createSessionsEditorEmptyState,
			beforeCloseEditor: async resource => {
				try { await artifactAutoSave.flush(resource); return true; }
				catch { return false; }
			},
			headerRowHeight: titlebarHeight,
			paneToolbarHeight: titlebarHeight,
			configurationService: this.configurationService,
			modalContainer: this.domNode,
			keybindingService: services.get(IKeybindingService),
			keyboardLayoutService: services.get(IKeyboardLayoutService),
			fileService: services.get(IFileService),
			textFileService: services.get(ITextFileService),
			languageResolver: services.get(ILanguageService),
			languageFeaturesService: services.get(ILanguageFeaturesService),
			diffService,
			languageDiagnosticsService,
			workingCopyService: services.get(IWorkingCopyService),
			accessibilityService: services.get(IAccessibilityService),
			dialogService: services.get(IDialogService),
			fileDialogService,
			saveAsResource: defaultName => fileDialogService.pickFileToSave(URI.file(`/${defaultName}`)),
			replaceEditorResource: (source, input, replacement) => services.get(IAgentWindowService).replaceEditorResource(source.id, input, replacement),
			titleActions: { menuService: menus, contextMenuProvider: contextMenus },
		};
		return this._register(services.createInstance(EditorParts, this.domNode, editorOptions));
	}

	private registerEditorServices(
		services: InstantiationService,
		options: IWorkbenchOptions,
		editor: EditorParts,
		preferences: SessionsPreferences,
		ownerWindow: Window,
	): IBrowserViewWorkbenchService | undefined {
		const contextKeys = services.get(IContextKeyService);
		const fileService = services.get(IFileService);
		const openerService = services.get(IOpenerService);
		const editors = this._register(services.createInstance(SessionsEditorService, editor));
		services.registerInstance(IEditorPartsService, editor);
		services.registerInstance(IEditorPart, editor);
		services.registerInstance(IEditorGroupsService, editor);
		this._register(new EditorContextKeyController(contextKeys, editor, EditorPanes, services.get(ILanguageService)));
		services.registerInstance(IEditorService, editors);
		if (!services.has(IAgentWindowService)) {
			services.registerSingleton(IAgentWindowService, () => services.createInstance(AgentWindowService, options.initialAgentWindowMode));
		}
		this._register(openerService.registerOpener({
			open: async target => {
				const resource = typeof target === 'string' ? URI.parse(target) : target;
				if (!fileService.hasProvider(resource) || !isImageResource({ resource })) return false;
				await editors.openEditor({ resource });
				return true;
			},
		}));
		// The browser host resolves Workbench browsing, which borrows the window's editor services.
		if (!services.has(IBrowserViewWorkbenchService)) {
			services.registerInstance<IBrowserViewWorkbenchService | undefined>(IBrowserViewWorkbenchService, undefined);
		}
		const browsers: IBrowserViewWorkbenchService | undefined = services.get(IBrowserViewWorkbenchService);
		if (options.createIdeHost) this._register(options.createIdeHost(services));
		if (options.createBrowserHost) this._register(options.createBrowserHost(services));
		const workbenchPreferences = this._register(services.createInstance(PreferencesService));
		services.registerInstance(IPreferencesService, {
			openSettings: options => preferences.open(options),
			openUserSettings: async options => {
				if (await preferences.close()) await workbenchPreferences.openUserSettings(options);
			},
			openGlobalKeybindingSettings: (textual, options) => workbenchPreferences.openGlobalKeybindingSettings(textual, options),
		});
		this._register(new WorkbenchEditorContextKeysHandler(contextKeys, editor, editors));
		services.registerInstance(IHistoryService, this._register(services.createInstance(HistoryService)));
		this._register(services.createInstance(TextFileEditorTracker, ownerWindow));
		return browsers;
	}

	private createViewParts(
		services: InstantiationService,
		options: IWorkbenchOptions,
		sidebar: SidebarPart,
		serviceContributionReady: Promise<void>[],
	): { auxiliarybar: AuxiliaryBarPart; customViewPart: CustomViewGridPart; } {
		const auxiliarybar = this._register(services.createInstance(AuxiliaryBarPart, this.domNode, { id: 'auxiliarybar' }));
		services.registerInstance(ITerminalProcessService, options.api.terminal);
		const paneParts = new Map<ViewContainerLocation, PaneCompositePart>([
			[ViewContainerLocation.Sidebar, sidebar],
			[ViewContainerLocation.AuxiliaryBar, auxiliarybar],
		]);
		const panes = this._register(services.createInstance(PaneCompositePartService, paneParts));
		services.registerInstance(IPaneCompositePartService, panes);
		const views = this._register(services.createInstance(ViewsService));
		services.registerInstance(IViewsService, views);
		if (options.api.appServer.isAvailable) services.get(ILanguageServerStatusService);
		// Publish terminal profile defaults before activating executable extensions.
		services.get(ITerminalProfileService);
		serviceContributionReady.push(startExtensionHost(services, this._store));
		installWorkbenchServiceContributions({ container: services, register: value => this._register(value), blockRestorationUntil: operation => serviceContributionReady.push(operation) });
		const customViewPart = this._register(services.createInstance(CustomViewGridPart, this.domNode));
		services.registerInstance(ICustomViewGridPartService, customViewPart);
		return { auxiliarybar, customViewPart };
	}

	//#endregion

	//#region Layout and contributions

	private createWorkbenchLayout(
		services: InstantiationService,
		editor: EditorParts,
		{ titlebar, sidebar, auxiliarybar, customview }: { titlebar: TitlebarPart; sidebar: Part; auxiliarybar: Part; customview: Part; },
	): void {
		const layout = this.layoutService;
		const contextKeys = services.get(IContextKeyService);
		const parts = new Map<SessionsPartId, Part>([
			['titlebar', titlebar],
			['sidebar', sidebar],
			['sessions', this.sessionsPart],
			['editor', editor.area],
			['auxiliarybar', auxiliarybar],
			['customview', customview],
		]);
		layout.createWorkbenchLayout(parts, editor);
		this._register(bindSessionsLayoutContextKeys(layout, contextKeys));
		const auxiliaryBarVisible = AuxiliaryBarVisibleContext.bindTo(contextKeys);
		const editorAreaVisible = EditorAreaVisibleContext.bindTo(contextKeys);
		auxiliaryBarVisible.set(layout.isPartVisible('auxiliarybar'));
		editorAreaVisible.set(layout.isSidePaneVisible());
		this._register(layout.onDidChangePartVisibility(({ partId, visible }) => {
			if (partId === 'auxiliarybar') auxiliaryBarVisible.set(visible);
			if (partId === 'editor') editorAreaVisible.set(visible);
		}));
		this._register(toDisposable(() => {
			auxiliaryBarVisible.reset();
			editorAreaVisible.reset();
		}));
	}

	private registerBrowserTool(
		services: InstantiationService,
		editor: EditorParts,
		browsers: IBrowserViewWorkbenchService,
	): void {
		const contextKeys = services.get(IContextKeyService);
		const editors = services.get(IEditorService);
		const layout = services.get(ILayoutService) as IAgentWorkbenchLayoutService;
		const openBlankBrowser = () => browsers.createBrowserView({ initialUrl: 'about:blank', owner: { type: 'user' } });
		const browserVisible = contextKeys.createKey<boolean>('sessions.browserVisible', false);
		const updateBrowserContext = (): void => browserVisible.set(layout.isPartVisible('editor') && editors.visibleEditors.some(input => input.resource.scheme === BrowserViewUri.scheme));
		this._register(toDisposable(() => browserVisible.reset()));
		this._register(editor.onDidChangeEditors(updateBrowserContext));
		this._register(layout.onDidChangePartVisibility(updateBrowserContext));
		this._register(CommandsRegistry.register('ash.sessions.toggleBrowser', async () => {
			if (contextKeys.getValue(SessionsCodeEditorContext.key) !== true) return;
			if (!await editor.toggleToolEditors(input => input.resource.scheme === BrowserViewUri.scheme)) {
				await openBlankBrowser();
			}
			updateBrowserContext();
		}));
		this._register(CommandsRegistry.register(NEW_BROWSER_TAB_COMMAND_ID, async (_accessor, address?: unknown) => {
			const initialUrl = typeof address === 'string' ? address : 'about:blank';
			if (contextKeys.getValue(SessionsCodeEditorContext.key) === true) {
				await browsers.createBrowserView({ initialUrl, owner: { type: 'user' } }, undefined, { target: editor.resolveAddTabTarget(address) });
				return true;
			}
			if (contextKeys.getValue(ChatConversationPageContext.key) !== true) return false;
			return openChatBrowserTab(initialUrl, services.get(IAgentWindowService), browsers, editors);
		}));
		const browserTool = {
			command: {
				id: 'ash.sessions.toggleBrowser', title: localize2('sessions.cards.toggleBrowser', 'Toggle browser pane'),
				icon: Lxicon.browserExplore, toggled: ContextKeyExpr.equals('sessions.browserVisible', true),
			},
			when: SessionsCodeEditorContext.isEqualTo(true),
			group: 'navigation', order: 4.5,
		};
		const newBrowser = {
			id: NEW_BROWSER_TAB_COMMAND_ID,
			title: localize2({ bundle: 'ash.workbench', key: 'browser.newTabCommand' }, 'Browser: New Tab'),
			shortTitle: localize2({ bundle: 'ash.workbench', key: 'browser.title' }, 'Browser'),
			icon: Lxicon.browserExplore,
		};
		this._register(MenusRegistry.appendMenuItems([
			{ id: MenuId.CommandPalette, item: browserTool },
			{
				id: Menus.EditorAddTab,
				item: {
					...browserTool,
					command: newBrowser,
					when: ContextKeyExpr.or(browserTool.when, ContextKeyExpr.and(ChatConversationPageContext.isEqualTo(true), SessionBrowserTabsAvailableContext.isEqualTo(true))),
				},
			},
			{
				id: Menus.SessionActivityBar,
				item: {
					...browserTool,
					when: ContextKeyExpr.and(browserTool.when, SessionActivityBarVisibleContext.isEqualTo(true), ContextKeyExpr.not(IsNewChatSessionContext.key)),
				},
			},
		]));
	}

	private registerWorkbenchListeners(
		services: InstantiationService,
		editor: EditorParts,
		titlebar: TitlebarPart,
		customViewPart: CustomViewGridPart,
	): void {
		const layout = this.layoutService;
		const textModels = services.get(IFileTextModelService);
		const workingCopies = services.get(IWorkingCopyService);
		const customViews = services.get(ICustomViewService);
		// Capture focus before the layout observer covers any of the existing Parts.
		services.get(IAgentWindowService);
		this._register(autorun(reader => {
			const opening = customViews.activeCustomViewOpen.read(reader);
			const descriptor = opening?.descriptor;
			customViewPart.setView(descriptor?.ctor ? descriptor : undefined);
			layout.updateParts(() => {
				layout.setCustomViewVisible(!!opening, descriptor?.editorInput ? 'editor' : 'customView');
				titlebar.setWindowModeControlHidden(descriptor?.hideWindowModeControl === true);
			});
			if (opening?.source === 'explicit' && !opening.preserveFocus) customViewPart.focusActiveView();
		}));
		this._register(this.lifecycleService.onBeforeShutdown(event => {
			event.veto(textModels.waitForSaveRecovery().then(() => false), 'Sessions text save recovery');
			// Pending rejection decisions are captured by the review service's shutdown
			// join. Ordinary dirty files still require an explicit save/discard decision.
			const reviews = services.get(IChatEditingService).entries;
			const identity = services.get(IUriIdentityService).extUri;
			const recoverable = event.reason !== 'load' && workingCopies.getAll().filter(copy => copy.isDirty).every(copy =>
				copy.backupKind === 'text' && reviews.some(entry => entry.hasPendingSave && entry.resources.some(resource => identity.isEqual(resource, copy.resource))));
			if (!recoverable) event.veto(editor.confirmCloseAllEditors().then(confirmed => !confirmed), 'Sessions unsaved files');
		}));

	}

	private startContributions(
		services: InstantiationService,
		options: IWorkbenchOptions,
		editor: EditorParts,
	): { contributions: WorkbenchContributionHost; terminalContribution: ReturnType<typeof registerSessionsTerminalContribution> | undefined; } {
		const layout = this.layoutService;
		const contextKeys = services.get(IContextKeyService);
		const configurationService = this.configurationService;
		// Browser integration resolves editor and view services; install it after the window graph is complete.
		if (options.createAppToolsHost) this._register(options.createAppToolsHost(services));
		services.get(IArtifactPins);
		this._register(registerSessionSelectionActions(this.sessionsView, contextKeys, layout, configurationService, this.sessionsPart.content.hasDesktopChatSource));
		this._register(registerSideChatAction(editor, contextKeys));
		this._register(registerAddFileAsContextAction(this.sessionsPart.content));
		const terminalContribution = this._register(registerSessionsTerminalContribution(layout, contextKeys, editor));
		const timeline = this.domNode.ownerDocument.defaultView!.performance;
		const contributions = this._register(
			WorkbenchContributionsRegistry.createHost(services, undefined, options.contributionIds, measureWorkbenchContributions(timeline)),
		);
		contributions.start(this.lifecycleService);
		this.lifecycleService.phase = LifecyclePhase.Ready;
		return { contributions, terminalContribution };
	}

	//#endregion

	//#region Restoration

	private restore(
		services: InstantiationService,
		options: IWorkbenchOptions,
		editor: EditorParts,
		startup: {
			contributions: WorkbenchContributionHost;
			terminalContribution: ReturnType<typeof registerSessionsTerminalContribution> | undefined;

			workspaceProjectionReady: DeferredPromise<void>;
			hasBrowser: boolean;
			ready: readonly (Promise<void> | undefined)[];
		},
	): Promise<void> {
		const { contributions, terminalContribution, workspaceProjectionReady, hasBrowser, ready } = startup;
		const view = this.sessionsView;
		const storage = services.get(IStorageService);
		const sessions = services.get(ISessionsManagementService);
		const agentWindow = services.get(IAgentWindowService);
		// Stop layout persistence before Parts are released; the service scope otherwise outlives their editor grids.
		this._register(toDisposable(() => agentWindow.dispose()));
		// Configuration initialization above owns its first load and reports unavailable workspace settings.
		// Re-reading all workspace files here would turn a disconnected backend into a fatal startup error.
		const whenRestored = Promise.all(ready).then(async () => {
			if (!this.isDisposed && options.initialWorkspaceReady) this.configurationService.updateWorkspace(options.workspace());
			await this.restoreSession(agentWindow, contributions, () => {
				// Terminal editors can wait on PTY recovery during layout restore. Publish the
				// selected execution directory first, including when the catalog is still hydrating.
				const selection = view.activeSelection;
				if (selection?.kind === 'session') {
					const { session, threadId } = selection.active;
					if (session.chats.find(chat => chat.threadId === threadId)?.workspace === undefined) {
						workspaceProjectionReady.settleWith(sessions.prepareThread(session.sessionId, threadId));
						return;
					}
				}
				void workspaceProjectionReady.complete();
			});
			if (this.isDisposed) return;
			if (terminalContribution) await this.restoreEditorToolTabs(services, editor, terminalContribution, workspaceProjectionReady.p, hasBrowser);
			if (!this.isDisposed && options.nativeHostApi) {
				await services.get(IChatWindowService).restoreWindows();
			}
			if (!this.isDisposed) { this.domNode.ownerDocument.defaultView?.performance.mark('ash.sessions.restored'); }
		});
		void whenRestored.catch(error => workspaceProjectionReady.error(error));
		return whenRestored;
	}

	private async restoreEditorToolTabs(
		services: InstantiationService,
		editor: EditorParts,
		terminalContribution: ReturnType<typeof registerSessionsTerminalContribution>,
		workspaceProjectionReady: Promise<void>,
		hasBrowser: boolean,
	): Promise<void> {
		const notifications = services.get(INotificationService);
		const contextKeys = services.get(IContextKeyService);
		const appServer = services.get(AppServerApiId);
		using suppression = this.layoutService.suppressEditorPartAutoVisibility();
		const previousGroups = new Set(editor.groups.map(group => group.id));
		const previousActive = editor.activeGroup;
		try {
			if (hasBrowser) await restoreLegacyCodeBrowserEditors(editor, services.get(IStorageService));
			if (appServer.isAvailable && !this.isDisposed) {
				await services.invokeFunction(terminalContribution.startRestoringTabs, workspaceProjectionReady);
			}
			await services.get(ISessionEditorWorkingSetService).checkpoint();
		} catch (error) { notifications.error(getErrorMessage(error)); }
		if (!contextKeys.getValue(SessionsCodeEditorContext.key)) {
			for (const group of editor.groups) if (!previousGroups.has(group.id)) editor.setGroupVisible(group.id, false);
		}
		if (editor.groups.includes(previousActive)) editor.activateGroup(previousActive.id);
	}

	private async restoreSession(
		agentWindow: IAgentWindowService,
		contributions: WorkbenchContributionHost,

		publishWorkspaceReady: () => void,
	): Promise<void> {
		const view = this.sessionsView;
		if (this.isDisposed) return;
		await view.initialize();
		if (this.isDisposed) return;
		if (!view.activeSelection) view.openNewSession(undefined, { source: 'restore' });
		publishWorkspaceReady();
		await agentWindow.restore();
		if (this.isDisposed) return;
		this.lifecycleService.phase = LifecyclePhase.Restored;
		await contributions.workspaceRestored();
		if (this.isDisposed) return;
		this.domNode.setAttribute('aria-busy', 'false');
		this.logService.info('lifecycle', 'Agents restored');
		performance.mark('ash.sessions.views-restored');
		this._register(disposableWindowTimeout(this.domNode.ownerDocument.defaultView!, () => {
			this.lifecycleService.phase = LifecyclePhase.Eventually;
		}, 2_000));
	}

	//#endregion
}

/** Keeps command and menu context scoped to the window that owns the layout. */
export function bindSessionsLayoutContextKeys(layout: IAgentWorkbenchLayoutService, contextKeys: IContextKeyService): IDisposable {
	const disposables = new DisposableStore();
	const sidebarVisible = SideBarVisibleContext.bindTo(contextKeys);
	const covered = ConversationCoveredContext.bindTo(contextKeys);
	const sessionsHidden = SessionsPartHiddenContext.bindTo(contextKeys);
	const update = () => contextKeys.bufferChangeEvents(() => {
		sidebarVisible.set(layout.isPartVisible('sidebar'));
		const sessionsAvailable = layout.isPartAvailable('sessions');
		sessionsHidden.set(!sessionsAvailable);
		covered.set(contextKeys.getValue(SessionsCodeEditorContext.key) === true
			&& sessionsAvailable && !layout.isPartVisible('sessions') && layout.isPartVisible('editor'));
	});
	update();
	disposables.add(layout.onDidChangePartVisibility(update));
	disposables.add(layout.onDidLayoutMainContainer(update));
	const layoutModeKeys = new Set([SessionsCodeEditorContext.key]);
	disposables.add(contextKeys.onDidChangeContext(event => {
		if (event.affectsSome(layoutModeKeys)) update();
	}));
	disposables.add(toDisposable(() => contextKeys.bufferChangeEvents(() => {
		sidebarVisible.reset();
		covered.reset();
		sessionsHidden.reset();
	})));
	return disposables;
}

function sameWorkspace(first: SessionWorkspaceSelection, second: SessionWorkspaceSelection): boolean {
	if (first.type !== second.type) return false;
	if (first.type === 'current') return true;
	if (first.type === 'multiple' && second.type === 'multiple') return first.folders.length === second.folders.length && first.folders.every((folder, index) => folder.label === second.folders[index]?.label && sameWorkspace(folder.target, second.folders[index]!.target));
	if (first.type === 'local' && second.type === 'local') return first.root === second.root;
	if (first.type === 'provider' && second.type === 'provider') return first.providerId === second.providerId && first.workspace === second.workspace && first.root === second.root;
	return first.type === 'ssh' && second.type === 'ssh' && first.host === second.host && first.root === second.root;
}

export interface IAgentWorkbenchLayoutService extends ILayoutService {
	getSideBarPosition(): Position;
	createWorkbenchLayout(parts: ReadonlyMap<SessionsPartId, Part>, editorParts?: EditorParts): void;
	layout(dimension?: IDimension): void;
	readonly onDidChangePartVisibility: Event<SessionsPartVisibilityChangeEvent>;
	/** Determines which center absorbs window resizing; supporting Parts retain their user widths. */
	setPrimaryPart(partId: 'sessions' | 'editor'): void;
	setAuxiliaryBarDocked(docked: boolean): void;
	setCustomViewVisible(visible: boolean, host?: 'customView' | 'editor'): void;
	isPartVisible(partId: SessionsPartId): boolean;
	toggleSidebar(): void;
	isSidePaneVisible(): boolean;
	/** Toggles the active conversation's editor area and returns its effective visibility. */
	toggleSidePane(): boolean | Promise<boolean>;
	isPartAvailable(partId: SessionsPartId): boolean;
	isPartRequested(partId: 'sidebar' | 'editor' | 'auxiliarybar'): boolean;
	/** Keep programmatic editor changes from changing the EditorPart's visibility. Calls can nest. */
	suppressEditorPartAutoVisibility(): IDisposable;
	isEditorPartAutoVisibilitySuppressed(): boolean;
	setPartAvailable(partId: 'sessions' | 'sidebar' | 'auxiliarybar' | 'editor', available: boolean): void;
	updateParts(update: () => void): void;
	showPart(partId: SessionsPartId): void;
	hidePart(partId: SessionsPartId): void;
}

export const IAgentWorkbenchLayoutService = refineServiceDecorator<ILayoutService, IAgentWorkbenchLayoutService>(ILayoutService);

export interface SessionsPartVisibilityChangeEvent {
	readonly partId: SessionsPartId;
	readonly visible: boolean;
}
